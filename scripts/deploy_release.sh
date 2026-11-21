#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Values are supplied by the local release orchestrator, never by the archive.
test "$TARGET" = '/opt/1panel/docker/compose/KACON-ERP'
test "$(readlink -f "$TARGET")" = "$TARGET"
[[ "$RELEASE_ID" =~ ^[a-f0-9]{12}-[a-f0-9]{12}$ ]]
[[ "$RUN_ID" =~ ^[a-f0-9-]{36}$ ]]
[[ "$ARCHIVE_SHA256" =~ ^[a-f0-9]{64}$ ]]
MAINTENANCE_MODE=${MAINTENANCE_MODE:-0}
[[ "$MAINTENANCE_MODE" =~ ^[01]$ ]]
if [ "$MAINTENANCE_MODE" -eq 1 ]; then test "$RELEASE_SCOPE" = all; fi
test -f "$TARGET/.env"
test -f "$TARGET/docker-compose.yml"
command -v flock >/dev/null
command -v rsync >/dev/null
command -v python3 >/dev/null
export COMPOSE_FILE="$TARGET/docker-compose.yml"
unset COMPOSE_PATH_SEPARATOR

RELEASE_TAG="release-$RELEASE_ID"
case "$RELEASE_SCOPE" in
  all) SELECTED_SERVICES=(backend frontend mobile); SOURCE_DIRECTORIES=(backend frontend mobile scripts) ;;
  frontend) SELECTED_SERVICES=(frontend); SOURCE_DIRECTORIES=(frontend scripts) ;;
  *) echo 'Unknown release scope.' >&2; exit 2 ;;
esac
INCOMING="$TARGET/.incoming-release-$RUN_ID"
BACKUP_DIR="$TARGET/.deploy-backups/$RUN_ID"
ROLLBACK_DIR="$TARGET/.rollback-release-$RUN_ID"
case "$ARCHIVE" in /tmp/kacon-erp-"$RELEASE_ID"-"$RUN_ID".tar.gz) ;; *) exit 2 ;; esac

# Acquire ownership before installing a cleanup trap. Failed concurrent runs
# cannot delete another run's archive, extraction directory or candidate tag.
exec 9>"$TARGET/.deploy.lock"
if ! flock -n 9; then
  rm -f -- "$ARCHIVE"
  echo 'Another ERP deployment is running; no live files were changed.' >&2
  exit 23
fi

SWITCH_STARTED=0
MAINTENANCE_STOP_STARTED=0
MIGRATION_STARTED=0
MIGRATION_APPLIED=0
BACKEND_STOPPED=0
export PHASE=validation
ROLLBACK_STATUS=not-needed

compose() {
  docker compose --project-directory "$TARGET" --env-file "$TARGET/.env" -f "$TARGET/docker-compose.yml" "$@"
}

stop_backend() {
  BACKEND_STOPPED=0
  compose stop --timeout 60 backend || return 1
  assert_backend_stopped || return 1
  BACKEND_STOPPED=1
}

assert_backend_stopped() {
  test "$(docker inspect --format '{{.State.Running}}' kacon-erp-backend-1)" = false
}

maintenance_backend_run() {
  # Direct Docker run cannot start the stopped Compose backend or its dependencies.
  docker run --rm --interactive=false --env-file "$BACKUP_DIR/backend-container.env" \
    --network "$BACKEND_NETWORK" --volumes-from kacon-erp-backend-1 \
    "kacon-erp-backend:$RELEASE_TAG" "$@" </dev/null
}

switch_containers() {
  BACKEND_STOPPED=0
  if [ "$RELEASE_SCOPE" = frontend ]; then
    compose up -d --no-deps --force-recreate frontend
  else
    compose up -d --force-recreate --remove-orphans
  fi
}

record_state() {
  python3 - "$TARGET/.last-deployment.json" "$RELEASE_ID" "$1" "$PHASE" "$ROLLBACK_STATUS" "$EXPECTED_BUILD_ID" "$RUN_ID" "$RELEASE_SCOPE" "$MAINTENANCE_MODE" "$MIGRATION_STARTED" "$BACKEND_STOPPED" "$BACKUP_DIR" <<'PY'
import datetime, json, os, sys
target, build, status, phase, rollback, previous, run, scope, maintenance, migrated, stopped, recovery = sys.argv[1:]
temporary = target + '.tmp-' + run
with open(temporary, 'w') as output:
    json.dump(dict(buildId=build, previousBuildId=previous, status=status,
                   phase=phase, rollback=rollback, scope=scope,
                   maintenance=maintenance == '1', migrationStarted=migrated == '1',
                   backendStopped=stopped == '1',
                   recoveryPath=recovery if status == 'forward-recovery-required' else None,
                   updatedAt=datetime.datetime.now(datetime.timezone.utc).isoformat()), output, indent=2)
os.replace(temporary, target)
PY
}

sync_directory() {
  local source="$1" directory="$2"
  rsync -a --delete \
    --include='.env.example' --include='.env.*.example' \
    --exclude='.env' --exclude='.env.*' --exclude='node_modules' \
    --exclude='dist' --exclude='coverage' --exclude='logs' \
    --exclude='backups' --exclude='uploads' \
    "$source/$directory/" "$TARGET/$directory/"
}

verify_deployed_source() {
  python3 "$INCOMING/scripts/verify_release_source.py" \
    --source "$INCOMING" --target "$TARGET" \
    --expected-hash "$SOURCE_HASH" --scope "$RELEASE_SCOPE"
}

copy_root_files() {
  local source="$1" file
  for file in docker-compose.yml package.json package-lock.json .gitattributes .gitignore .prettierignore .prettierrc eslint.config.mjs README.md; do
    install -m 0644 "$source/$file" "$TARGET/$file" || return 1
  done
}

health_check() {
  local service="$1" cid health
  cid=$(compose ps -q "$service")
  test -n "$cid" || return 1
  for _ in $(seq 1 45); do
    health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid")
    [ "$health" = healthy ] && return 0
    [ "$health" = unhealthy ] && break
    sleep 2
  done
  echo "$service health check failed: $health" >&2
  return 1
}

rollback_release() {
  echo "Restoring the previous ERP release after failure in $PHASE." >&2
  mkdir -p "$ROLLBACK_DIR" || return 1
  tar -xzf "$BACKUP_DIR/source.tar.gz" -C "$ROLLBACK_DIR" || return 1
  for directory in "${SOURCE_DIRECTORIES[@]}"; do
    sync_directory "$ROLLBACK_DIR" "$directory" || return 1
  done
  copy_root_files "$ROLLBACK_DIR" || return 1
  install -m 0600 "$BACKUP_DIR/env" "$TARGET/.env" || return 1
  if [ -f "$BACKUP_DIR/manifest.json" ]; then
    install -m 0644 "$BACKUP_DIR/manifest.json" "$TARGET/.deployed-release.json" || return 1
  else
    rm -f -- "$TARGET/.deployed-release.json" || return 1
  fi
  docker tag "$OLD_FRONTEND_IMAGE" "$OLD_FRONTEND_REF" || return 1
  if [ "$RELEASE_SCOPE" = all ]; then
    docker tag "$OLD_BACKEND_IMAGE" "$OLD_BACKEND_REF" || return 1
    docker tag "$OLD_MOBILE_IMAGE" "$OLD_MOBILE_REF" || return 1
  fi
  switch_containers || return 1
  for service in backend frontend mobile redis; do health_check "$service" || return 1; done
}

finish() {
  local code=$?
  local forward_recovery=0
  trap - EXIT
  set +e
  if [ "$code" -ne 0 ] && [ "$MIGRATION_STARTED" -eq 1 ] && { [ "$MAINTENANCE_MODE" -eq 1 ] || [ "$MIGRATION_APPLIED" -eq 1 ]; }; then
    forward_recovery=1
    ROLLBACK_STATUS=disabled-after-migration
    if ! stop_backend; then
      echo 'Cannot confirm backend is stopped; stop it manually before attempting forward recovery.' >&2
    fi
    record_state forward-recovery-required
    echo "Deployment failed after database migrations changed state. Do not start the previous backend image." >&2
    echo "Forward recovery is required for $RELEASE_ID; candidate source, environment, images and recovery files are retained at $TARGET, $INCOMING and $BACKUP_DIR." >&2
  elif [ "$code" -ne 0 ] && { [ "$SWITCH_STARTED" -eq 1 ] || [ "$MAINTENANCE_STOP_STARTED" -eq 1 ]; }; then
    if rollback_release; then
      ROLLBACK_STATUS=completed
      echo "Previous release restored. Failure details: $TARGET/.last-deployment.json" >&2
    else
      ROLLBACK_STATUS=failed
      echo "Rollback needs attention. Recovery files retained at $BACKUP_DIR" >&2
    fi
  fi
  if [ "$code" -ne 0 ] && [ "$forward_recovery" -eq 0 ]; then record_state failed; fi
  # These paths were built only from a checked canonical target and UUID.
  if [ "$forward_recovery" -eq 0 ]; then
    rm -rf -- "$INCOMING" "$ROLLBACK_DIR"
    rm -f -- "$ARCHIVE"
    for service in backend frontend mobile; do
      docker image rm "kacon-erp-$service:candidate-$RUN_ID" >/dev/null 2>&1 || true
    done
  fi
  if [ "$code" -eq 0 ]; then
    # 发布成功后同时清理本次及历次失败遗留的临时备份目录（含历史明文 .env 备份）
    rm -rf -- "$BACKUP_DIR"
    find "$TARGET/.deploy-backups" -mindepth 1 -maxdepth 1 -type d -exec rm -rf -- {} + 2>/dev/null || true
  elif [ "$forward_recovery" -eq 0 ]; then
    # 非前向恢复失败时无需保留候选/容器环境变量副本；保留 mode 0600 的 rollback env 供排障
    rm -f -- "$BACKUP_DIR/candidate-env" "$BACKUP_DIR/backend-container.env"
  fi
  exit "$code"
}
trap finish EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Compare under the same lock used by every source/image switch. A deployment
# prepared against a previous server state must never overwrite a newer one.
CURRENT_BUILD_ID=$(python3 - "$TARGET/.deployed-release.json" <<'PY'
import json, os, sys
print(json.load(open(sys.argv[1])).get('buildId', '') if os.path.isfile(sys.argv[1]) else '')
PY
)
if [ "$CURRENT_BUILD_ID" != "$EXPECTED_BUILD_ID" ]; then
  echo "Server release changed since preflight ($EXPECTED_BUILD_ID -> $CURRENT_BUILD_ID); refusing stale deployment." >&2
  exit 25
fi

for cid in $(docker ps -aq --filter name=kacon-erp); do
  working_dir=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$cid")
  config_file=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$cid")
  test "$working_dir" = "$TARGET"
  test "$config_file" = "$TARGET/docker-compose.yml"
done
printf '%s  %s\n' "$ARCHIVE_SHA256" "$ARCHIVE" | sha256sum --check --status -
mkdir -p "$INCOMING" "$BACKUP_DIR"
tar -xzf "$ARCHIVE" -C "$INCOMING"
python3 "$INCOMING/scripts/verify_release_source.py" \
  --source "$INCOMING" --expected-hash "$SOURCE_HASH"

test -f "$INCOMING/backend/Dockerfile"
test -f "$INCOMING/frontend/Dockerfile"
test -f "$INCOMING/mobile/Dockerfile"
grep -q 'data-sidebar-performance="2"' "$INCOMING/frontend/src/components/layout/SidebarMenu.vue"
if grep -Eq '^[[:space:]]+build:' "$INCOMING/docker-compose.yml"; then
  echo 'Production Compose must reference immutable release images.' >&2
  exit 22
fi
if grep -Eq '<el-(menu|sub-menu|menu-item)([[:space:]>]|-)|default-openeds|collapse-transition' \
  "$INCOMING/frontend/src/components/layout/SidebarMenu.vue" "$INCOMING/frontend/src/views/Layout.vue"; then
  echo 'The archive contains the old sidebar implementation.' >&2
  exit 20
fi

OLD_BACKEND_IMAGE=$(docker inspect --format '{{.Image}}' kacon-erp-backend-1)
OLD_FRONTEND_IMAGE=$(docker inspect --format '{{.Image}}' kacon-erp-frontend-1)
OLD_MOBILE_IMAGE=$(docker inspect --format '{{.Image}}' kacon-erp-mobile-1)
OLD_BACKEND_REF=$(docker inspect --format '{{.Config.Image}}' kacon-erp-backend-1)
OLD_FRONTEND_REF=$(docker inspect --format '{{.Config.Image}}' kacon-erp-frontend-1)
OLD_MOBILE_REF=$(docker inspect --format '{{.Config.Image}}' kacon-erp-mobile-1)
COMPOSE_IMAGES=$(compose config --images)
for running_image in "$OLD_BACKEND_REF" "$OLD_FRONTEND_REF" "$OLD_MOBILE_REF"; do
  printf '%s\n' "$COMPOSE_IMAGES" | grep -Fx -- "$running_image" >/dev/null
done

build_image() {
  local service="$1" image="kacon-erp-$1:$RELEASE_TAG" candidate="kacon-erp-$1:candidate-$RUN_ID"
  PHASE="build-$service"
  record_state running
  if docker image inspect "$image" >/dev/null 2>&1; then
    # Reuse immutable images on retry. --pull must never retag the same release
    # with different base-image bytes.
    test "$(docker image inspect --format '{{index .Config.Labels "ai.kacon.erp.source-sha256"}}' "$image")" = "$SOURCE_HASH"
    test "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$GIT_COMMIT"
    docker tag "$image" "$candidate"
  elif [ "$service" = frontend ] || [ "$service" = mobile ]; then
    docker build --pull --build-arg APP_BUILD_ID="$RELEASE_ID" \
      --label "org.opencontainers.image.revision=$GIT_COMMIT" \
      --label "ai.kacon.erp.source-sha256=$SOURCE_HASH" \
      --label "ai.kacon.erp.build-id=$RELEASE_ID" \
      -t "$candidate" "$INCOMING/$service"
  else
    docker build --pull \
      --label "org.opencontainers.image.revision=$GIT_COMMIT" \
      --label "ai.kacon.erp.source-sha256=$SOURCE_HASH" \
      --label "ai.kacon.erp.build-id=$RELEASE_ID" \
      -t "$candidate" "$INCOMING/$service"
  fi
}
for service in "${SELECTED_SERVICES[@]}"; do build_image "$service"; done

PHASE=candidate-validation
record_state running
docker run --rm --user nginx --entrypoint /bin/sh "kacon-erp-frontend:candidate-$RUN_ID" -c '
  set -eu
  test -r /usr/share/nginx/html/version.json
  test -r /usr/share/nginx/html/avatar-frames/rainbow-star.png
  test -r /usr/share/nginx/html/default-avatar.webp
  test -r /usr/share/nginx/html/favicon.svg
  asset_list=$(find /usr/share/nginx/html -type f)
  printf "%s\n" "$asset_list" | while IFS= read -r asset; do
    test -r "$asset" || { echo "Static asset is unreadable by nginx: $asset" >&2; exit 1; }
  done
  grep -R -l -a "data-sidebar-performance" /usr/share/nginx/html/assets >/dev/null
  ! grep -R -l -a "default-openeds" /usr/share/nginx/html/assets >/dev/null
'
docker run --rm --entrypoint cat "kacon-erp-frontend:candidate-$RUN_ID" /usr/share/nginx/html/version.json |
  python3 -c 'import json,sys; v=json.load(sys.stdin); assert v["buildId"]==sys.argv[1] and v["performanceContract"]==2' "$RELEASE_ID"
if [ "$RELEASE_SCOPE" != frontend ]; then
  docker run --rm --entrypoint cat "kacon-erp-mobile:candidate-$RUN_ID" /usr/share/nginx/html/version.json |
    python3 -c 'import json,sys; assert json.load(sys.stdin)["buildId"]==sys.argv[1]' "$RELEASE_ID"
fi
if [ "$RELEASE_SCOPE" = all ]; then
  docker run --rm --entrypoint node "kacon-erp-backend:candidate-$RUN_ID" -e "require('fs').accessSync('/app/src/index.js')"
  docker run --rm --entrypoint /bin/sh "kacon-erp-mobile:candidate-$RUN_ID" -c 'test -f /usr/share/nginx/html/index.html'
fi

for service in "${SELECTED_SERVICES[@]}"; do
  image="kacon-erp-$service:$RELEASE_TAG"
  candidate="kacon-erp-$service:candidate-$RUN_ID"
  if docker image inspect "$image" >/dev/null 2>&1; then
    test "$(docker image inspect --format '{{.Id}}' "$image")" = "$(docker image inspect --format '{{.Id}}' "$candidate")"
  else
    docker tag "$candidate" "$image"
  fi
done

# Validate the candidate against the current database before any live write.
# A database migrated by other ongoing work must not trigger a container
# restart or be silently downgraded by this release.
PENDING_MIGRATIONS=0
if [ "$RELEASE_SCOPE" = all ]; then
  PHASE=migration-preflight
  record_state running
  preflight_output=""
  if [ "$MAINTENANCE_MODE" -eq 1 ]; then
    # Use the backend's resolved runtime environment, including Compose defaults,
    # without printing credentials or letting Compose start existing services.
    BACKEND_NETWORK=$(docker inspect kacon-erp-backend-1 | python3 -c '
import json, sys
container = json.load(sys.stdin)[0]
networks = container["NetworkSettings"]["Networks"]
assert len(networks) == 1, "Maintenance deployment requires one backend network"
environment = container["Config"]["Env"]
assert all("\n" not in value and "\r" not in value for value in environment), "Multiline container environment is unsupported"
with open(sys.argv[1], "x") as output:
    output.write("\n".join(environment) + "\n")
print(next(iter(networks)))
' "$BACKUP_DIR/backend-container.env")
    preflight_output=$(maintenance_backend_run node -e '
      const knex = require("knex")(require("./knexfile")["production"]);
      knex.migrate.list().then(([, pending]) => {
        console.log("PENDING_MIGRATIONS=" + (Array.isArray(pending) ? pending.length : 0));
        return knex.destroy();
      }).catch(async error => {
        console.error(error.message); await knex.destroy(); process.exitCode = 1;
      });
    ')
  else
    preflight_output=$(ERP_RELEASE_TAG="$RELEASE_TAG" compose run -T --interactive=false --rm --no-deps backend node -e '
    const knex = require("knex")(require("./knexfile")["production"]);
    knex.migrate.list().then(([, pending]) => {
      console.log("PENDING_MIGRATIONS=" + (Array.isArray(pending) ? pending.length : 0));
      return knex.destroy();
    }).catch(async error => {
      console.error(error.message); await knex.destroy(); process.exitCode = 1;
    });
  ' </dev/null)
  fi
  if printf '%s\n' "$preflight_output" | grep -Eq '^PENDING_MIGRATIONS=[0-9]+$'; then
    PENDING_MIGRATIONS=$(printf '%s\n' "$preflight_output" | grep -E '^PENDING_MIGRATIONS=[0-9]+$' | tail -n 1 | cut -d= -f2)
  fi
fi

PHASE=backup
record_state running
# Build an exact source-only list: examples are versioned source, whereas real
# environment files and runtime directories stay outside the rollback archive.
python3 "$INCOMING/scripts/verify_release_source.py" \
  --target "$TARGET" --scope "$RELEASE_SCOPE" --list-files0 |
  tar -czf "$BACKUP_DIR/source.tar.gz" -C "$TARGET" --null --no-recursion -T -
install -m 0600 "$TARGET/.env" "$BACKUP_DIR/env"
if [ -f "$TARGET/.deployed-release.json" ]; then
  install -m 0644 "$TARGET/.deployed-release.json" "$BACKUP_DIR/manifest.json"
fi

if [ "$MAINTENANCE_MODE" -eq 1 ]; then
  PHASE=maintenance-stop
  MAINTENANCE_STOP_STARTED=1
  record_state running
  stop_backend
fi

# All failures from the first live write through health/version verification
# restore source, .env, manifest and the exact previously running image IDs.
PHASE=source-switch
SWITCH_STARTED=1
record_state running
for directory in "${SOURCE_DIRECTORIES[@]}"; do sync_directory "$INCOMING" "$directory"; done
copy_root_files "$INCOMING"
PHASE=source-verification
record_state running
verify_deployed_source
python3 - "$TARGET/.env" "$RELEASE_TAG" "$RUN_ID" "$RELEASE_SCOPE" <<'PY'
import os, sys
target, tag, run, scope = sys.argv[1:]
keys = ['ERP_FRONTEND_RELEASE_TAG='] + (['ERP_RELEASE_TAG='] if scope == 'all' else [])
lines = [line for line in open(target).read().splitlines() if not any(line.startswith(key) for key in keys)]
temporary = target + '.release-' + run
with open(temporary, 'w') as output:
    output.write('\n'.join(lines + [key + tag for key in keys]) + '\n')
os.chmod(temporary, 0o600)
os.replace(temporary, target)
PY

cd "$TARGET"
compose config --quiet
if [ "$RELEASE_SCOPE" = all ]; then
  PHASE=migration
  install -m 0600 "$TARGET/.env" "$BACKUP_DIR/candidate-env"
  printf '%s' "$MANIFEST_BASE64" | base64 --decode > "$BACKUP_DIR/candidate-manifest.json"
  if [ "$MAINTENANCE_MODE" -eq 1 ]; then
    assert_backend_stopped
  fi
  if [ "$PENDING_MIGRATIONS" -gt 0 ] && [ "${SKIP_PRE_MIGRATION_BACKUP:-0}" != "1" ]; then
    PHASE=pre-migration-backup
    record_state running
    echo "Detected $PENDING_MIGRATIONS pending database migration(s); creating encrypted pre-migration backup..."
    if [ "$MAINTENANCE_MODE" -eq 1 ]; then
      maintenance_backend_run node -e '
        const BackupService = require("./src/services/system/BackupService");
        const { closeDatabaseResources } = require("./src/config/db");
        BackupService.createBackup(null)
          .then(res => { console.log("Pre-migration backup created:", res.filename); return closeDatabaseResources(); })
          .catch(async err => { console.error(err.message); await closeDatabaseResources(); process.exitCode = 1; });
      '
    else
      compose run -T --interactive=false --rm --no-deps backend node -e '
        const BackupService = require("./src/services/system/BackupService");
        const { closeDatabaseResources } = require("./src/config/db");
        BackupService.createBackup(null)
          .then(res => { console.log("Pre-migration backup created:", res.filename); return closeDatabaseResources(); })
          .catch(async err => { console.error(err.message); await closeDatabaseResources(); process.exitCode = 1; });
      ' </dev/null
    fi
  fi
  PHASE=migration
  MIGRATION_STARTED=1
  record_state running
  # The orchestrator streams this script over SSH stdin. Never let the one-off
  # container consume the remaining deployment commands or request a TTY.
  if [ "$MAINTENANCE_MODE" -eq 1 ]; then
    maintenance_backend_run npm run migrate
    assert_backend_stopped
  else
    migrate_output=""
    if migrate_output=$(compose run -T --interactive=false --rm --no-deps backend npm run migrate </dev/null 2>&1); then
      if [ -n "$migrate_output" ]; then printf '%s\n' "$migrate_output"; fi
      if printf '%s\n' "$migrate_output" | grep -Eq 'Batch [0-9]+ run: [1-9][0-9]* migrations?'; then
        MIGRATION_APPLIED=1
      fi
    else
      migrate_code=$?
      if [ -n "$migrate_output" ]; then printf '%s\n' "$migrate_output" >&2; fi
      if printf '%s\n' "$migrate_output" | grep -Eiq 'Batch [0-9]+|migration.*failed|migrating|20[0-9]{12}_'; then
        MIGRATION_APPLIED=1
      fi
      exit "$migrate_code"
    fi
  fi
fi
PHASE=container-switch
record_state running
switch_containers
PHASE=health-verification
record_state running
for service in backend frontend mobile redis; do health_check "$service"; done

PHASE=version-verification
record_state running
curl -fsS --max-time 10 http://127.0.0.1:18081/version.json |
  python3 -c 'import json,sys; v=json.load(sys.stdin); assert v["buildId"]==sys.argv[1] and v["performanceContract"]==2' "$RELEASE_ID"
if [ "$RELEASE_SCOPE" != frontend ]; then
  curl -fsS --max-time 10 http://127.0.0.1:18082/version.json |
    python3 -c 'import json,sys; assert json.load(sys.stdin)["buildId"]==sys.argv[1]' "$RELEASE_ID"
fi
for port in 18081 18082; do
  curl -fsS --max-time 10 "http://127.0.0.1:$port/api/health" |
    python3 -c 'import json,sys; assert json.load(sys.stdin)["status"]=="healthy"'
done
PHASE=source-verification
record_state running
verify_deployed_source
PHASE=version-verification
for service in backend frontend mobile; do
  cid=$(compose ps -q "$service")
  expected_ref="kacon-erp-$service:$RELEASE_TAG"
  if [ "$RELEASE_SCOPE" = frontend ]; then
    case "$service" in
      backend) expected_ref="$OLD_BACKEND_REF" ;;
      mobile) expected_ref="$OLD_MOBILE_REF" ;;
    esac
  fi
  actual_ref=$(docker inspect --format '{{.Config.Image}}' "$cid")
  actual_id=$(docker inspect --format '{{.Image}}' "$cid")
  test "$actual_ref" = "$expected_ref"
  test "$actual_id" = "$(docker image inspect --format '{{.Id}}' "$expected_ref")"
  if [ "$RELEASE_SCOPE" = frontend ]; then
    case "$service" in
      backend) test "$actual_id" = "$OLD_BACKEND_IMAGE" ;;
      mobile) test "$actual_id" = "$OLD_MOBILE_IMAGE" ;;
    esac
  fi
  printf '%s\t%s\t%s\n' "$service" "$actual_ref" "$actual_id" >> "$BACKUP_DIR/service-images.tsv"
done

python3 - "$TARGET/.deployed-release.json.tmp-$RUN_ID" "$BACKUP_DIR/service-images.tsv" "$MANIFEST_BASE64" <<'PY'
import base64, json, sys
target, images, encoded = sys.argv[1:]
manifest = json.loads(base64.b64decode(encoded))
manifest['serviceImages'] = {}
for line in open(images):
    service, image, image_id = line.strip().split('\t')
    manifest['serviceImages'][service] = dict(image=image, imageId=image_id)
with open(target, 'w') as output:
    json.dump(manifest, output, indent=2)
PY
chmod 644 "$TARGET/.deployed-release.json.tmp-$RUN_ID"
mv -- "$TARGET/.deployed-release.json.tmp-$RUN_ID" "$TARGET/.deployed-release.json"
PHASE=complete
record_state succeeded
SWITCH_STARTED=0

# 发布成功后自动清理陈旧 release-* 历史镜像（保留当前运行镜像、上一版本镜像及最近 3 个发布镜像）
prune_old_release_images() {
  local keep_count="${KEEP_RELEASE_IMAGES:-3}"
  local service old_ref current_ref idx ref
  for service in backend frontend mobile; do
    current_ref="kacon-erp-$service:$RELEASE_TAG"
    case "$service" in
      backend) old_ref="$OLD_BACKEND_REF" ;;
      frontend) old_ref="$OLD_FRONTEND_REF" ;;
      mobile) old_ref="$OLD_MOBILE_REF" ;;
    esac
    idx=0
    while IFS= read -r ref; do
      [ -n "$ref" ] || continue
      case "$ref" in
        "kacon-erp-$service:release-"*) ;;
        *) continue ;;
      esac
      idx=$((idx + 1))
      if [ "$ref" = "$current_ref" ] || [ "$ref" = "$old_ref" ] || [ "$idx" -le "$keep_count" ]; then
        continue
      fi
      docker image rm "$ref" >/dev/null 2>&1 || true
    done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' "kacon-erp-$service" 2>/dev/null || true)
  done
}
prune_old_release_images || true

compose ps
echo "Deployed and verified ERP release: $RELEASE_ID"
