"""Isolated command doubles for the release transaction tests; never calls Docker."""
import fnmatch
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
from urllib.parse import urlparse

root = Path(os.environ['ERP_TEST_DIRECTORY']).resolve()
target = root / 'target'
state_file = root / 'state.json'
state = json.loads(state_file.read_text())
mode, *args = sys.argv[1:]
scenario = os.environ.get('ERP_TEST_SCENARIO', '')
maintenance = scenario.startswith('maintenance-')
if maintenance:
    scenario = scenario.removeprefix('maintenance-')
release = os.environ['ERP_TEST_RELEASE']
new_tag = 'release-' + release
services = ['backend', 'frontend', 'mobile']
running = state.setdefault('running', {})
for service in services + ['redis']:
    running.setdefault(service, True)


def save():
    state_file.write_text(json.dumps(state))


def image(ref):
    return state['images'].get(ref) or next((v for v in state['images'].values() if v['id'] == ref), None)


def selected_tag(service='backend'):
    values = dict(line.split('=', 1) for line in (target / '.env').read_text().splitlines() if '=' in line)
    default = os.environ.get('ERP_RELEASE_TAG') or values['ERP_RELEASE_TAG']
    return (os.environ.get('ERP_FRONTEND_RELEASE_TAG') or values.get('ERP_FRONTEND_RELEASE_TAG') or default) if service == 'frontend' else default


def output(value):
    print(value)


def assert_maintenance_migration():
    deployment = json.loads((target / '.last-deployment.json').read_text())
    backend_stopped = not running['backend']
    state.setdefault('migrationBackendStopped', []).append(backend_stopped)
    save()
    assert backend_stopped, 'maintenance migration must run with backend stopped'
    assert deployment['maintenance'] is True, deployment
    assert deployment['migrationStarted'] is True, deployment


if mode == 'flock':
    sys.exit(1 if scenario == 'locked' else 0)

if mode == 'rsync':
    source, destination = [Path(v).resolve() for v in args[-2:]]
    assert source.is_relative_to(root) and destination.is_relative_to(root)
    state.setdefault('syncedDirectories', []).append(str(destination))
    save()
    filters = [(v.startswith('--exclude='), v.split('=', 1)[1]) for v in args if v.startswith(('--exclude=', '--include='))]

    def excluded(name):
        return next((exclude for exclude, pattern in filters if fnmatch.fnmatch(name, pattern)), False)

    def sync_tree(origin, current):
        current.mkdir(exist_ok=True)
        for item in list(current.iterdir()):
            if not excluded(item.name) and not (origin / item.name).exists():
                shutil.rmtree(item) if item.is_dir() else item.unlink()
        for item in origin.iterdir():
            if excluded(item.name):
                continue
            other = current / item.name
            if item.is_dir():
                sync_tree(item, other)
            else:
                shutil.copy2(item, other)

    sync_tree(source, destination)
    if source.name == 'frontend' and '.incoming-release-' in str(source.parent):
        if scenario == 'source-missing':
            (destination / 'marker').unlink()
        elif scenario == 'source-corrupt':
            (destination / 'marker').write_text('corrupt')
        elif scenario == 'source-extra':
            (destination / 'extra.js').write_text('extra')
        elif scenario == 'source-omit-example':
            (destination / '.env.example').write_text('old-example')
    sys.exit(0)

if mode == 'curl':
    url = args[-1]
    port = urlparse(url).port
    assert port in [18081, 18082], url
    service = 'mobile' if port == 18082 else 'frontend'
    state.setdefault('requests', []).append(url)
    save()
    if urlparse(url).path == '/api/health':
        if scenario == 'late-source-corrupt' and service == 'mobile':
            (target / 'frontend/marker').write_text('changed-after-migration')
        unhealthy = (scenario == 'api-health' and service == 'frontend') or (scenario == 'mobile-api-health' and service == 'mobile')
        output(json.dumps(dict(status='unhealthy' if unhealthy else 'healthy')))
        sys.exit(0)
    current = image('kacon-erp-' + service + ':' + state['containers'][service]).get('buildId', state['oldBuild'])
    if current == release and ((scenario == 'version' and service == 'frontend') or
                               (scenario == 'mobile-version' and service == 'mobile')):
        current = 'wrong-version'
    version = dict(buildId=current)
    if service == 'frontend':
        version['performanceContract'] = 2
    output(json.dumps(version))
    sys.exit(0)

assert mode == 'docker'
state['commands'].append(args)
save()

if args[0] == 'ps':
    output('\n'.join('kacon-erp-' + service + '-1' for service in services + ['redis']))
elif args[0] == 'inspect':
    if '--format' not in args:
        assert args == ['inspect', 'kacon-erp-backend-1']
        output(json.dumps([dict(Config=dict(Env=['NODE_ENV=production', 'DB_HOST=fixture-db']),
                                NetworkSettings=dict(Networks={'fixture-network': {}}))]))
        sys.exit(0)
    fmt, container = args[2], args[3]
    service = container.removeprefix('kacon-erp-').removesuffix('-1')
    tag = state['containers'].get(service, 'redis')
    if 'working_dir' in fmt:
        output(os.environ['ERP_TEST_POSIX_TARGET'])
    elif 'config_files' in fmt:
        output(os.environ['ERP_TEST_POSIX_TARGET'] + '/docker-compose.yml')
    elif fmt == '{{.State.Running}}':
        output('true' if running[service] else 'false')
    elif 'State.Health' in fmt:
        output('exited' if not running[service] else
               'unhealthy' if scenario in ['health', 'frontend-health'] and tag == new_tag else 'healthy')
    elif fmt == '{{.Config.Image}}':
        output('kacon-erp-' + service + ':' + tag)
    elif fmt == '{{.Image}}':
        output(image('kacon-erp-' + service + ':' + tag)['id'])
    else:
        raise AssertionError(fmt)
elif args[:2] == ['image', 'inspect']:
    found = image(args[-1])
    if not found:
        sys.exit(1)
    if '--format' in args:
        fmt = args[args.index('--format') + 1]
        if fmt == '{{.Id}}':
            output(found['id'])
        else:
            output(found['labels'][fmt.split('"')[1]])
elif args[:2] == ['image', 'ls']:
    repo = args[-1] if args and not args[-1].startswith('-') else ''
    for ref in list(state['images'].keys()):
        if not repo or ref.startswith(repo + ':'):
            output(ref)
elif args[:2] == ['image', 'rm']:
    state['images'].pop(args[-1], None)
    save()
elif args[0] == 'build':
    tag = args[args.index('-t') + 1]
    service = tag.split(':')[0].removeprefix('kacon-erp-')
    if scenario == 'build' and service == 'frontend':
        sys.exit(1)
    labels = dict(args[i + 1].split('=', 1) for i, v in enumerate(args) if v == '--label')
    build_args = dict(args[i + 1].split('=', 1) for i, v in enumerate(args) if v == '--build-arg')
    state['images'][tag] = dict(id='sha256:new-' + service, labels=labels,
                              buildId=build_args.get('APP_BUILD_ID', 'unspecified-build'))
    if service == 'frontend':
        unreadable = {
            'candidate-public-permissions': 'avatar-frames/rainbow-star.png',
            'frontend-candidate-public-permissions': 'avatar-frames/silver-moon.png',
        }.get(scenario)
        state['images'][tag]['publicFileModes'] = {unreadable: 0o600} if unreadable else {}
    save()
elif args[0] == 'tag':
    found = image(args[1])
    assert found is not None, args[1]
    state['images'][args[2]] = found
    save()
elif args[0] == 'run':
    if '--env-file' in args:
        assert maintenance
        assert '--rm' in args and '--interactive=false' in args
        assert args[args.index('--network') + 1] == 'fixture-network'
        assert args[args.index('--volumes-from') + 1] == 'kacon-erp-backend-1'
        env_file = Path(args[args.index('--env-file') + 1]).resolve()
        assert env_file.name == 'backend-container.env'
        assert env_file.parent.parent == target / '.deploy-backups'
        assert env_file.read_text().splitlines() == ['NODE_ENV=production', 'DB_HOST=fixture-db']
        ref = 'kacon-erp-backend:' + new_tag
        assert ref in args and image(ref) is not None
        command = args[args.index(ref) + 1:]
        assert sys.stdin.read() == ''
        if command[:2] == ['node', '-e']:
            if scenario == 'missing-migrations':
                sys.exit(1)
        else:
            assert command == ['npm', 'run', 'migrate'], command
            assert_maintenance_migration()
            if scenario == 'migration':
                sys.exit(1)
        sys.exit(0)
    entrypoint_index = args.index('--entrypoint')
    ref = args[entrypoint_index + 2]
    found = image(ref)
    assert found is not None, ref
    entrypoint = args[entrypoint_index + 1].replace('\\', '/').rsplit('/', 1)[-1]
    if entrypoint in ['sh', 'sh.exe'] and ref.startswith('kacon-erp-frontend:'):
        user = args[args.index('--user') + 1] if '--user' in args else 'root'
        static_root = root / 'candidate-static'
        contents = {
            'version.json': json.dumps(dict(buildId=found['buildId'], performanceContract=2)),
            'assets/app.js': 'data-sidebar-performance',
            'avatar-frames/rainbow-star.png': 'fixture rainbow image',
            'avatar-frames/silver-moon.png': 'fixture secondary image',
            'default-avatar.webp': 'fixture default avatar',
            'favicon.svg': '<svg />',
        }
        for filename, content in contents.items():
            file = static_root / filename
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(content)
        denied = [
            './candidate-static/' + filename
            for filename, mode in found.get('publicFileModes', {}).items()
            if user not in ['root', '0'] and not mode & 0o004
        ]
        read_log = root / 'candidate-read-checks.log'
        read_log.write_text('')
        # Run the real validation shell and its find/loop control flow. Only
        # the read-permission predicate is doubled: Windows/root tests cannot
        # impersonate the Linux nginx worker against root-owned mode-0600 files.
        guard = '''test() {
  if [ "$#" -eq 2 ] && [ "$1" = -r ]; then
    printf '%s\\n' "$2" >> candidate-read-checks.log
'''
        if denied:
            guard += '    case "$2" in ' + '|'.join(shlex.quote(file) for file in denied) + ') return 1;; esac\n'
        guard += '''  fi
  builtin test "$@"
}
'''
        script = args[args.index('-c') + 1].replace('/usr/share/nginx/html', './candidate-static')
        result = subprocess.run([os.environ['ERP_TEST_BASH'], '-se'], input=guard + script,
                                text=True, cwd=root, check=False)
        state.setdefault('publicValidations', []).append(dict(
            user=user, reads=read_log.read_text().splitlines(), status=result.returncode))
        save()
        sys.exit(result.returncode)
    if args[entrypoint_index + 1] == 'cat':
        current = found['buildId']
        mobile = ref.startswith('kacon-erp-mobile:')
        if mobile and scenario == 'mobile-candidate-version':
            current = 'wrong-version'
        version = dict(buildId=current)
        if not mobile:
            version['performanceContract'] = 2
        output(json.dumps(version))
elif args[0] == 'compose':
    command = next(value for value in args if value in ['config', 'run', 'up', 'ps', 'stop'])
    if command == 'config' and '--images' in args:
        output('\n'.join('kacon-erp-' + service + ':' + selected_tag(service) for service in services))
    if command == 'config' and '--quiet' in args and scenario == 'config' and selected_tag() == new_tag:
        sys.exit(1)
    if command == 'run':
        assert '-T' in args and '--interactive=false' in args
        # A release is streamed over stdin; migrations must see EOF, never
        # the shell commands that switch containers and verify the release.
        assert sys.stdin.read() == ''
        if scenario == 'missing-migrations' and 'node' in args:
            sys.exit(1)
        if maintenance and 'npm' in args and 'migrate' in args:
            assert_maintenance_migration()
    if command == 'run' and 'npm' in args and scenario == 'migration' and selected_tag() == new_tag:
        sys.exit(1)
    if command == 'stop':
        assert args[args.index('stop') + 1:] == ['--timeout', '60', 'backend']
        state['stopCount'] = state.get('stopCount', 0) + 1
        if scenario == 'stop-failure' and state['stopCount'] == 1:
            save()
            sys.exit(1)
        running['backend'] = False
        save()
    if command == 'up':
        tag = selected_tag()
        if scenario == 'container' and tag == new_tag:
            state['containers']['backend'] = tag
            running['backend'] = True
            save()
            sys.exit(1)
        affected = ['frontend'] if '--no-deps' in args else services
        for service in affected:
            state['containers'][service] = selected_tag(service)
            running[service] = True
        save()
    if command == 'ps' and '-q' in args and running[args[-1]]:
        output('kacon-erp-' + args[-1] + '-1')
else:
    raise AssertionError(args)
