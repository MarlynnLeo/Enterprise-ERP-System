const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RELEASE_ROOTS, fingerprintSource } = require('../releaseSnapshot');
const { createRemoteScript, shellQuote } = require('../deploy_to_server');

const bash = process.env.ERP_TEST_BASH || (process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash');
function resolvePython() {
  const candidates = process.env.ERP_TEST_PYTHON
    ? [process.env.ERP_TEST_PYTHON]
    : process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)'],
      { encoding: 'utf8', windowsHide: true, timeout: 10_000 });
    if (!probe.error && probe.status === 0) return candidate;
  }
  throw new Error('Release transaction tests require Python 3.9+. Set ERP_TEST_PYTHON to a working interpreter.');
}
const python = resolvePython();
const toPosix = (value) => {
  if (process.platform !== 'win32') return value;
  const result = spawnSync(bash, ['-c', 'cygpath -u "$1"', 'test', value], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

function exercise(scenario) {
  const frontendOnly = scenario.startsWith('frontend');
  const maintenance = scenario.startsWith('maintenance-');
  const failure = maintenance ? scenario.slice('maintenance-'.length) : scenario;
  const forwardRecovery = maintenance && ['migration', 'container', 'health', 'version'].includes(failure);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-transaction-test-'));
  try {
    const target = path.join(directory, 'target');
    const source = path.join(directory, 'source');
    const oldBuild = '111111111111-aaaaaaaaaaaa';
    const release = '222222222222-bbbbbbbbbbbb';
    const runId = crypto.randomUUID();
    const oldTag = 'release-' + oldBuild;
    let sourceHash = 'b'.repeat(64);
    const commit = '2'.repeat(40);
    const state = { oldBuild, containers: {}, images: {}, commands: [] };
    for (const service of ['backend', 'frontend', 'mobile']) {
      state.containers[service] = oldTag;
      state.images['kacon-erp-' + service + ':' + oldTag] = { id: 'sha256:old-' + service, labels: {} };
      if (scenario === 'retry') {
        state.images['kacon-erp-' + service + ':release-' + release] = {
          id: 'sha256:existing-' + service,
          buildId: release,
          labels: { 'ai.kacon.erp.source-sha256': sourceHash, 'org.opencontainers.image.revision': commit }
        };
      }
    }
    if (scenario === 'mixed-full') {
      const previousFrontendTag = 'release-333333333333-cccccccccccc';
      state.containers.frontend = previousFrontendTag;
      state.images['kacon-erp-frontend:' + previousFrontendTag] = { id: 'sha256:previous-frontend', labels: {} };
    }
    fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify(state));
    for (const root of [target, source]) {
      fs.mkdirSync(root);
      for (const name of RELEASE_ROOTS) {
        const file = path.join(root, name);
        if (['backend', 'frontend', 'mobile', 'scripts'].includes(name)) {
          fs.mkdirSync(file);
          fs.writeFileSync(path.join(file, 'marker'), root === target ? 'old' : 'new');
        } else fs.writeFileSync(file, root === target ? 'old' : 'new');
      }
    }
    for (const service of ['backend', 'frontend', 'mobile']) fs.writeFileSync(path.join(source, service, 'Dockerfile'), 'FROM test');
    fs.mkdirSync(path.join(source, 'frontend/src/components/layout'), { recursive: true });
    fs.mkdirSync(path.join(source, 'frontend/src/views'), { recursive: true });
    fs.writeFileSync(path.join(source, 'frontend/src/components/layout/SidebarMenu.vue'), '<ul data-sidebar-performance="2" />');
    fs.writeFileSync(path.join(source, 'frontend/src/views/Layout.vue'), '<sidebar-menu />');
    fs.copyFileSync(path.join(__dirname, '../verify_release_source.py'), path.join(source, 'scripts/verify_release_source.py'));
    for (const [root, value] of [[target, 'old'], [source, 'new']]) {
      fs.writeFileSync(path.join(root, 'frontend/.env.example'), value + '-example');
      fs.writeFileSync(path.join(root, 'frontend/.env.production.example'), value + '-production-example');
    }
    fs.writeFileSync(path.join(target, 'frontend/.env'), 'runtime-secret');
    fs.writeFileSync(path.join(target, 'frontend/.env.production'), 'runtime-production-secret');
    fs.mkdirSync(path.join(target, 'frontend/obsolete'), { recursive: true });
    fs.writeFileSync(path.join(target, 'frontend/obsolete/removed.js'), 'old-source');
    sourceHash = fingerprintSource(source).sourceHash;
    if (scenario === 'source-hash') sourceHash = 'f'.repeat(64);
    for (const image of Object.values(state.images)) {
      if (image.buildId === release) image.labels['ai.kacon.erp.source-sha256'] = sourceHash;
    }
    fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify(state));
    fs.writeFileSync(path.join(target, '.env'), 'ERP_RELEASE_TAG=' + oldTag + '\nKEEP=test\n');
    if (scenario === 'mixed-full') {
      fs.appendFileSync(path.join(target, '.env'), 'ERP_FRONTEND_RELEASE_TAG=' + state.containers.frontend + '\n');
    }
    fs.writeFileSync(path.join(target, '.deployed-release.json'), JSON.stringify({ buildId: scenario === 'stale' ? 'changed-release' : oldBuild }));

    const archive = path.join(directory, 'kacon-erp-' + release + '-' + runId + '.tar.gz');
    const tar = spawnSync('tar', ['-czf', archive, '-C', source, ...RELEASE_ROOTS], { encoding: 'utf8', windowsHide: true });
    assert.equal(tar.status, 0, tar.stderr);
    const archiveSha256 = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (scenario === 'tampered') fs.appendFileSync(archive, 'changed');
    const posixTarget = toPosix(target);
    const posixDirectory = toPosix(directory);
    const fixture = toPosix(path.join(__dirname, 'fixtures/deploy-command.py'));
    const prefix = [
      'python3() { command ' + shellQuote(python) + ' "$@" | tr -d "\\r"; }',
      ...['docker', 'rsync', 'curl', 'flock'].map((command) => command + '() { python3 ' + shellQuote(fixture) + ' ' + command + ' "$@"; }')
    ].join('\n') + '\n';
    const script = prefix + createRemoteScript({ buildId: release, sourceHash, commit, archiveSha256, performanceContract: 2,
      services: frontendOnly ? ['frontend'] : ['backend', 'frontend', 'mobile'], maintenance },
      { buildId: oldBuild }, runId, '/tmp/kacon-erp-' + release + '-' + runId + '.tar.gz')
      .replaceAll('/opt/1panel/docker/compose/KACON-ERP', posixTarget)
      .replaceAll('/tmp/kacon-erp-', posixDirectory + '/kacon-erp-');
    const result = spawnSync(bash, [process.env.ERP_TEST_TRACE ? '-sex' : '-se'], {
      input: script, encoding: 'utf8', windowsHide: true, timeout: 60_000,
      env: { ...process.env, ERP_TEST_DIRECTORY: directory, ERP_TEST_POSIX_TARGET: posixTarget,
        ERP_TEST_BASH: bash,
        MSYS2_ENV_CONV_EXCL: 'ERP_TEST_POSIX_TARGET',
        ERP_TEST_SCENARIO: scenario, ERP_TEST_RELEASE: release }
    });
    assert.ifError(result.error);
    const finalState = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
    const successful = ['success', 'retry', 'frontend', 'mixed-full', 'maintenance-success'].includes(scenario);
    assert.equal(result.status === 0, successful, result.stderr + '\n' + result.stdout);
    assert.equal(fs.readFileSync(path.join(target, 'frontend/marker'), 'utf8'), successful || forwardRecovery ? 'new' : 'old', result.stderr);
    for (const service of ['backend', 'frontend', 'mobile']) {
      const changed = (successful && (!frontendOnly || service === 'frontend')) ||
        (forwardRecovery && (['health', 'version'].includes(failure) || (failure === 'container' && service === 'backend')));
      assert.equal(finalState.containers[service], changed ? 'release-' + release : oldTag, result.stderr);
    }
    assert.match(fs.readFileSync(path.join(target, '.env'), 'utf8'), /KEEP=test/);
    assert.equal(fs.readFileSync(path.join(target, 'frontend/.env'), 'utf8'), 'runtime-secret');
    assert.equal(fs.readFileSync(path.join(target, 'frontend/.env.production'), 'utf8'), 'runtime-production-secret');
    assert.equal(fs.readFileSync(path.join(target, 'frontend/.env.example'), 'utf8'), (successful || forwardRecovery ? 'new' : 'old') + '-example');
    assert.equal(fs.readFileSync(path.join(target, 'frontend/.env.production.example'), 'utf8'), (successful || forwardRecovery ? 'new' : 'old') + '-production-example');
    assert.equal(fs.existsSync(path.join(target, 'frontend/obsolete/removed.js')), !successful && !forwardRecovery,
      'deleted source must disappear on deployment and return on rollback');
    if (maintenance) {
      const status = JSON.parse(fs.readFileSync(path.join(target, '.last-deployment.json'), 'utf8'));
      const migrationIndex = finalState.commands.findIndex((args) => args[0] === 'run' && args.includes('npm'));
      const stopIndex = finalState.commands.findIndex((args) => args[0] === 'compose' && args.includes('stop'));
      assert.equal(status.maintenance, true);
      if (successful || forwardRecovery) {
        const preflightIndex = finalState.commands.findIndex((args) => args[0] === 'run' && args.includes('--env-file') && args.includes('node'));
        assert.ok(preflightIndex >= 0 && stopIndex > preflightIndex && migrationIndex > stopIndex,
          'maintenance must finish preflight, stop backend, then start migration');
        assert.deepEqual(finalState.migrationBackendStopped, [true]);
        assert.equal(status.migrationStarted, true);
        assert.equal(finalState.commands.some((args) => args[0] === 'compose' && args.includes('run')), false,
          'maintenance must use isolated Docker runs that cannot restart the Compose backend');
      } else {
        assert.equal(migrationIndex, -1, 'pre-migration failures cannot execute migrations');
        assert.equal(status.migrationStarted, false);
        if (failure === 'missing-migrations') {
          assert.equal(stopIndex, -1, 'failed preflight must not stop the live backend');
          assert.equal(status.rollback, 'not-needed');
        } else {
          assert.equal(status.rollback, 'completed', 'failures before migration can safely restore the old release');
          assert.equal(finalState.running.backend, true);
        }
      }
      if (forwardRecovery) {
        const recoveryPath = path.join(target, '.deploy-backups', runId);
        assert.equal(status.status, 'forward-recovery-required');
        assert.equal(status.rollback, 'disabled-after-migration');
        assert.equal(status.backendStopped, true);
        assert.equal(finalState.running.backend, false, 'failed maintenance release must leave backend stopped');
        assert.equal(finalState.stopCount, 2, 'backend must also stop after post-migration failures');
        assert.equal(JSON.parse(fs.readFileSync(path.join(target, '.deployed-release.json'))).buildId, oldBuild);
        assert.match(fs.readFileSync(path.join(target, '.env'), 'utf8'), new RegExp('ERP_RELEASE_TAG=release-' + release));
        assert.equal(fs.readFileSync(path.join(recoveryPath, 'candidate-env'), 'utf8'), fs.readFileSync(path.join(target, '.env'), 'utf8'));
        assert.equal(JSON.parse(fs.readFileSync(path.join(recoveryPath, 'candidate-manifest.json'))).buildId, release);
        assert.ok(fs.existsSync(path.join(recoveryPath, 'source.tar.gz')));
        assert.ok(fs.existsSync(path.join(recoveryPath, 'env')));
        assert.ok(fs.existsSync(path.join(target, '.incoming-release-' + runId)));
        assert.ok(fs.existsSync(archive));
        assert.equal(finalState.syncedDirectories.length, 4, 'forward recovery must not restore old source');
        assert.equal(finalState.commands.some((args) => args[0] === 'tag' && args[1].startsWith('sha256:old-')), false);
        assert.equal(finalState.commands.filter((args) => args[0] === 'compose' && args.includes('up')).length,
          failure === 'migration' ? 0 : 1, 'forward recovery must not start old containers');
        for (const service of ['backend', 'frontend', 'mobile']) {
          assert.equal(finalState.images['kacon-erp-' + service + ':release-' + release].id, 'sha256:new-' + service,
            'immutable new release images must survive recovery cleanup');
          assert.equal(fs.readFileSync(path.join(target, service, 'marker'), 'utf8'), 'new');
        }
      } else if (successful) {
        assert.equal(status.status, 'succeeded');
        assert.equal(status.backendStopped, false);
        assert.equal(finalState.stopCount, 1);
        assert.equal(finalState.running.backend, true);
        assert.equal(fs.existsSync(path.join(target, '.deploy-backups', runId)), false);
      }
    }
    if (frontendOnly) {
      for (const service of ['backend', 'mobile']) {
        assert.equal(fs.readFileSync(path.join(target, service, 'marker'), 'utf8'), 'old');
      }
      assert.equal(finalState.commands.some((args) => args[0] === 'compose' && args.includes('run')), false);
      assert.ok(finalState.commands.filter((args) => args[0] === 'compose' && args.includes('up'))
        .every((args) => args.includes('--no-deps') && args.at(-1) === 'frontend'));
    }
    if (['migration', 'container', 'health', 'version', 'mobile-version', 'frontend-health',
      'source-missing', 'source-corrupt', 'source-extra', 'source-omit-example', 'late-source-corrupt', 'api-health', 'mobile-api-health'].includes(scenario)) {
      const status = JSON.parse(fs.readFileSync(path.join(target, '.last-deployment.json'), 'utf8'));
      assert.equal(status.status, 'failed', result.stderr);
      assert.equal(status.rollback, 'completed', result.stderr);
      assert.equal(JSON.parse(fs.readFileSync(path.join(target, '.deployed-release.json'))).buildId, oldBuild);
      assert.ok(fs.existsSync(path.join(target, '.deploy-backups', runId, 'env')));
      assert.equal(fs.existsSync(path.join(target, 'frontend/src')), false);
      if (scenario === 'mobile-version') assert.equal(status.phase, 'version-verification');
      if (scenario.startsWith('source-') || scenario === 'late-source-corrupt') assert.equal(status.phase, 'source-verification');
      if (scenario.startsWith('source-')) {
        assert.equal(finalState.commands.some((args) => args[0] === 'compose' && args.includes('run') && args.includes('migrate')), false,
          'a source mismatch must fail before migration');
      }
    }
    if (scenario === 'mobile-candidate-version') {
      const status = JSON.parse(fs.readFileSync(path.join(target, '.last-deployment.json')));
      assert.equal(status.phase, 'candidate-validation');
      assert.equal(status.rollback, 'not-needed');
      assert.equal(JSON.parse(fs.readFileSync(path.join(target, '.deployed-release.json'))).buildId, oldBuild);
      assert.equal(finalState.commands.some((args) => args[0] === 'compose' && args.includes('up')), false);
    }
    if (['candidate-public-permissions', 'frontend-candidate-public-permissions'].includes(scenario)) {
      const status = JSON.parse(fs.readFileSync(path.join(target, '.last-deployment.json')));
      assert.equal(status.status, 'failed');
      assert.equal(status.phase, 'candidate-validation');
      assert.equal(status.rollback, 'not-needed');
      assert.equal(JSON.parse(fs.readFileSync(path.join(target, '.deployed-release.json'))).buildId, oldBuild);
      assert.deepEqual(finalState.syncedDirectories || [], [], 'unreadable candidates must not replace source files');
      assert.equal(finalState.commands.some((args) => args[0] === 'compose' && (args.includes('up') || args.includes('run'))), false,
        'unreadable candidates must not switch containers or run database migrations');
      assert.equal(fs.readFileSync(path.join(target, '.env'), 'utf8'), 'ERP_RELEASE_TAG=' + oldTag + '\nKEEP=test\n');
      for (const name of RELEASE_ROOTS) {
        const file = path.join(target, name);
        assert.equal(fs.readFileSync(fs.statSync(file).isDirectory() ? path.join(file, 'marker') : file, 'utf8'), 'old');
      }
      const denied = scenario.startsWith('frontend') ? 'silver-moon.png' : 'rainbow-star.png';
      assert.ok(finalState.publicValidations[0].reads.some((file) => file.endsWith('/avatar-frames/' + denied)));
      assert.notEqual(finalState.publicValidations[0].status, 0);
    }
    for (const validation of finalState.publicValidations || []) {
      assert.equal(validation.user, 'nginx', 'candidate reads must run as the Nginx worker, not root');
    }
    if (scenario === 'retry') assert.equal(finalState.commands.some((args) => args[0] === 'build'), false);
    if (scenario === 'build') {
      assert.equal(JSON.parse(fs.readFileSync(path.join(target, '.last-deployment.json'))).phase, 'build-frontend', result.stderr);
    }
    if (scenario === 'missing-migrations') {
      const status = JSON.parse(fs.readFileSync(path.join(target, '.last-deployment.json')));
      assert.equal(status.phase, 'migration-preflight');
      assert.equal(status.rollback, 'not-needed');
      assert.equal(finalState.commands.some((args) => args[0] === 'compose' && args.includes('up')), false);
    }
    if (scenario === 'stale') assert.equal(result.status, 25, result.stderr);
    if (scenario === 'locked') assert.equal(result.status, 23, result.stderr);
    if (['stale', 'tampered', 'locked', 'source-hash'].includes(scenario)) assert.equal(finalState.commands.some((args) => args[0] === 'build'), false);
    if (successful) {
      assert.equal(finalState.publicValidations?.length, 1);
      const validation = finalState.publicValidations[0];
      assert.equal(validation.status, 0);
      for (const filename of ['version.json', 'avatar-frames/rainbow-star.png', 'avatar-frames/silver-moon.png', 'default-avatar.webp', 'favicon.svg', 'assets/app.js']) {
        assert.ok(validation.reads.includes('./candidate-static/' + filename), 'candidate readability was not checked: ' + filename);
      }
      assert.deepEqual(finalState.requests, frontendOnly
        ? ['http://127.0.0.1:18081/version.json', 'http://127.0.0.1:18081/api/health', 'http://127.0.0.1:18082/api/health']
        : ['http://127.0.0.1:18081/version.json', 'http://127.0.0.1:18082/version.json',
          'http://127.0.0.1:18081/api/health', 'http://127.0.0.1:18082/api/health']);
      const manifest = JSON.parse(fs.readFileSync(path.join(target, '.deployed-release.json')));
      assert.equal(manifest.buildId, release);
      assert.equal(manifest.sourceHash, sourceHash);
      for (const service of ['backend', 'frontend', 'mobile']) {
        assert.equal(manifest.serviceImages[service].image, 'kacon-erp-' + service + ':' + finalState.containers[service]);
        assert.equal(manifest.serviceImages[service].imageId, imageId(finalState, service));
      }
    }
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('erp-transaction-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function imageId(state, service) {
  return state.images['kacon-erp-' + service + ':' + state.containers[service]].id;
}

for (const scenario of ['success', 'retry', 'build', 'migration', 'container', 'health', 'version', 'mobile-version', 'mobile-candidate-version', 'candidate-public-permissions', 'frontend-candidate-public-permissions', 'stale', 'tampered', 'locked', 'missing-migrations', 'frontend', 'frontend-health', 'mixed-full',
  'source-hash', 'source-missing', 'source-corrupt', 'source-extra', 'source-omit-example', 'late-source-corrupt', 'api-health', 'mobile-api-health',
  'maintenance-success', 'maintenance-missing-migrations', 'maintenance-stop-failure', 'maintenance-config',
  'maintenance-migration', 'maintenance-container', 'maintenance-health', 'maintenance-version']) {
  test('release transaction: ' + scenario, { timeout: 70_000 }, () => exercise(scenario));
}

test('source verifier: standalone check and rollback list preserve examples but exclude runtime data', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-source-verifier-test-'));
  try {
    fs.mkdirSync(path.join(directory, 'frontend'));
    fs.writeFileSync(path.join(directory, 'frontend/指标.js'), 'exact bytes\r\n');
    fs.writeFileSync(path.join(directory, 'frontend/.env.production.example'), 'EXAMPLE=value');
    const expected = fingerprintSource(directory, ['frontend']);
    fs.writeFileSync(path.join(directory, 'frontend/.env.production'), 'PRIVATE=value');
    fs.mkdirSync(path.join(directory, 'frontend/dist'));
    fs.writeFileSync(path.join(directory, 'frontend/dist/asset.js'), 'runtime');
    const common = [path.join(__dirname, '../verify_release_source.py'), '--target', directory, '--roots-json', '["frontend"]'];
    const verify = spawnSync(python, [...common, '--expected-hash', expected.sourceHash, '--expected-files', String(expected.fileCount)], { encoding: 'utf8', windowsHide: true });
    assert.equal(verify.status, 0, verify.stderr);
    assert.deepEqual(JSON.parse(verify.stdout), {
      success: true, sourceHash: expected.sourceHash, fileCount: 2, scope: 'all', verifiedFiles: 2,
      selectedSourceHash: expected.sourceHash, targetVerified: true,
    });
    const list = spawnSync(python, [...common, '--list-files0'], { encoding: 'utf8', windowsHide: true });
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual(list.stdout.split('\0').filter(Boolean), ['frontend', 'frontend/.env.production.example', 'frontend/指标.js']);
    fs.writeFileSync(path.join(directory, 'frontend/.env.production.example'), 'changed-example');
    const drift = spawnSync(python, [...common, '--expected-hash', expected.sourceHash], { encoding: 'utf8', windowsHide: true });
    assert.equal(drift.status, 1);
    assert.match(drift.stderr, /fingerprint mismatch/);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('erp-source-verifier-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('source verifier: rejects unsafe roots and runtime files inside an immutable archive', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-source-verifier-test-'));
  try {
    fs.mkdirSync(path.join(directory, 'frontend'));
    fs.writeFileSync(path.join(directory, 'frontend/.env'), 'PRIVATE=value');
    const script = path.join(__dirname, '../verify_release_source.py');
    const forbidden = spawnSync(python, [script, '--source', directory, '--roots-json', '["frontend"]', '--expected-hash', '0'.repeat(64)], { encoding: 'utf8', windowsHide: true });
    assert.equal(forbidden.status, 1);
    assert.match(forbidden.stderr, /runtime environment data/);
    const escape = spawnSync(python, [script, '--target', directory, '--roots-json', '["../escape"]', '--list-files0'], { encoding: 'utf8', windowsHide: true });
    assert.equal(escape.status, 1);
    assert.match(escape.stderr, /stay inside/);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('erp-source-verifier-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
