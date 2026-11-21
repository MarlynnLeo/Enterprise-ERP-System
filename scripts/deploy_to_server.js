const { Client } = require('ssh2');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  RELEASE_ROOTS, createSourceSnapshot, createWorkingTreeRelease, verifyWorkingTreeSnapshot,
  cleanupSnapshot, assertForwardRelease, verifySnapshotArchive
} = require('./releaseSnapshot');

const PROJECT_DIR = path.resolve(__dirname, '..');
const REMOTE_PROJECT_DIR = '/opt/1panel/docker/compose/KACON-ERP';

function parseArguments(args) {
  const options = { ref: 'HEAD', explicitRef: false, dryRun: false, frontendOnly: false, maintenance: false };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--working-tree') options.workingTree = true;
    else if (argument === '--verify-only') options.verifyOnly = true;
    else if (argument === '--parent-ref' || argument.startsWith('--parent-ref=')) {
      options.parentRef = argument === '--parent-ref' ? args[++index] : argument.slice(13);
      if (!options.parentRef) throw new Error('--parent-ref requires the currently deployed commit.');
    }
    else if (argument === '--frontend-only') options.frontendOnly = true;
    else if (argument === '--maintenance') options.maintenance = true;
    else if (argument === '--ref' || argument.startsWith('--ref=')) {
      options.ref = argument === '--ref' ? args[++index] : argument.slice(6);
      if (!options.ref) throw new Error('--ref requires a Git commit or ref.');
      options.explicitRef = true;
    } else {
      throw new Error('Unsupported deployment option: ' + argument + '. Publish a reviewed Git commit with --ref=<commit>; dirty worktrees are never archived.');
    }
  }
  if (options.maintenance && options.frontendOnly) {
    throw new Error('--maintenance requires a full release; it cannot be combined with --frontend-only.');
  }
  if (options.workingTree && (options.explicitRef || options.frontendOnly)) {
    throw new Error('--working-tree publishes all three services and cannot be combined with --ref or --frontend-only.');
  }
  if (options.parentRef && (!options.workingTree || !options.dryRun)) {
    throw new Error('--parent-ref is only for an offline --working-tree --dry-run. Live publishing reads the server parent automatically.');
  }
  if (options.workingTree && options.dryRun && !options.parentRef) {
    throw new Error('Offline working-tree dry-run requires --parent-ref=<currently deployed commit>.');
  }
  if (options.verifyOnly && (!options.workingTree || options.dryRun || options.maintenance)) {
    throw new Error('--verify-only requires --working-tree and cannot be combined with --dry-run or --maintenance.');
  }
  return options;
}

function loadDeploymentEnvironment(projectDir = PROJECT_DIR) {
  const file = path.join(projectDir, '.env.deploy');
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

async function validateReleaseSource(sourceDir) {
  const menu = await import(pathToFileURL(path.join(PROJECT_DIR, 'frontend/scripts/validate-menu-implementation.mjs')).href);
  const columns = await import(pathToFileURL(path.join(PROJECT_DIR, 'frontend/scripts/validate-operation-column-system.mjs')).href);
  const results = [
    menu.validateMenuFiles(path.join(sourceDir, 'frontend')),
    columns.validateOperationColumnFiles(path.join(sourceDir, 'frontend'))
  ];
  const errors = results.flatMap((result) => result.errors);
  if (errors.length) throw new Error('Release source validation failed:\n' + errors.join('\n'));
}

function normalizeSshFingerprint(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('SHA256:')) {
    return Buffer.from(raw.slice(7), 'base64').toString('hex').toLowerCase();
  }
  return raw.replace(/:/g, '').toLowerCase();
}

function connectionOptions() {
  const options = {
    host: process.env.DEPLOY_SERVER_HOST,
    port: Number(process.env.DEPLOY_SERVER_PORT || 22),
    username: process.env.DEPLOY_SERVER_USER,
    readyTimeout: 30_000,
    keepaliveInterval: 10_000
  };
  const expectedFingerprint = normalizeSshFingerprint(process.env.DEPLOY_SSH_HOST_FINGERPRINT);
  if (expectedFingerprint) {
    options.hostHash = 'sha256';
    options.hostVerifier = (hashedKey) => {
      const actual = normalizeSshFingerprint(hashedKey);
      return Boolean(actual) && actual === expectedFingerprint;
    };
  }
  const keyPath = process.env.DEPLOY_SSH_KEY_PATH;
  const privateKey = process.env.DEPLOY_SSH_PRIVATE_KEY || (keyPath && fs.readFileSync(keyPath, 'utf8'));
  if (privateKey) options.privateKey = privateKey;
  else options.password = process.env.DEPLOY_SERVER_PASSWORD;
  if (!options.host || !options.username || (!options.privateKey && !options.password)) {
    throw new Error('Set DEPLOY_SERVER_HOST, DEPLOY_SERVER_USER and DEPLOY_SSH_KEY_PATH, DEPLOY_SSH_PRIVATE_KEY or DEPLOY_SERVER_PASSWORD.');
  }
  return options;
}

function connect(options) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    conn.on('ready', () => resolve(conn));
    conn.on('error', reject);
    conn.connect(options);
  });
}

function uploadFile(conn, localPath, remotePath) {
  return new Promise((resolve, reject) => {
    conn.sftp((error, sftp) => {
      if (error) return reject(error);
      sftp.fastPut(localPath, remotePath, (uploadError) => {
        sftp.end();
        if (uploadError) reject(uploadError);
        else resolve();
      });
    });
  });
}

function executeRemote(conn, command, { capture = false, input } = {}) {
  return new Promise((resolve, reject) => {
    conn.exec(command, (error, stream) => {
      if (error) return reject(error);
      let output = '';
      let errorOutput = '';
      stream.on('data', (data) => {
        if (capture) output += data.toString();
        else process.stdout.write(data);
      });
      stream.stderr.on('data', (data) => {
        if (capture) errorOutput += data.toString();
        else process.stderr.write(data);
      });
      stream.on('error', reject);
      stream.on('close', (code) => {
        if (code === 0) resolve(output);
        else reject(new Error('Remote release failed with exit code ' + code + (errorOutput ? ': ' + errorOutput.trim() : '')));
      });
      if (input !== undefined) stream.end(input);
    });
  });
}

const shellQuote = (value) => "'" + String(value).replace(/'/g, "'\"'\"'") + "'";

function createRemoteVerificationScript(descriptor) {
  const sourceVerifier = fs.readFileSync(path.join(__dirname, 'verify_release_source.py'), 'utf8');
  const encoded = Buffer.from(JSON.stringify({ buildId: descriptor.buildId, commit: descriptor.commit,
    sourceHash: descriptor.sourceHash, target: REMOTE_PROJECT_DIR })).toString('base64');
  return 'set -euo pipefail\npython3 - --target ' + shellQuote(REMOTE_PROJECT_DIR) +
    ' --expected-hash ' + shellQuote(descriptor.sourceHash) + ' --expected-files ' + descriptor.fileCount +
    ' --roots-json ' + shellQuote(JSON.stringify(RELEASE_ROOTS)) + " <<'PY_RELEASE_SOURCE_READ_ONLY'\n" +
    sourceVerifier + '\nPY_RELEASE_SOURCE_READ_ONLY\n' +
    "python3 - <<'PY_RELEASE_RUNTIME_READ_ONLY'\n" + `import base64,json,subprocess,urllib.request
expected=json.loads(base64.b64decode('${encoded}'))
with open(expected['target']+'/.deployed-release.json') as handle:
    manifest=json.load(handle)
for key in ['buildId','commit','sourceHash']:
    assert manifest[key]==expected[key], 'Deployed manifest changed: '+key
for service in ['backend','frontend','mobile','redis']:
    cid=subprocess.check_output(['docker','compose','-p','kacon-erp','ps','-q',service],cwd=expected['target'],text=True).strip()
    container=json.loads(subprocess.check_output(['docker','inspect',cid],text=True))[0]
    assert container['State']['Running'] and container['State']['Health']['Status']=='healthy', service+' is not healthy'
    if service!='redis':
        labels=container['Config']['Labels']
        assert labels['ai.kacon.erp.build-id']==expected['buildId'], service+' build mismatch'
        assert labels['ai.kacon.erp.source-sha256']==expected['sourceHash'], service+' source mismatch'
for port in [18081,18082]:
    with urllib.request.urlopen('http://127.0.0.1:'+str(port)+'/version.json',timeout=10) as response:
        assert json.load(response)['buildId']==expected['buildId'], 'Entry version mismatch'
    with urllib.request.urlopen('http://127.0.0.1:'+str(port)+'/api/health',timeout=10) as response:
        assert json.load(response)['status']=='healthy', 'Entry API unhealthy'
print(json.dumps({'verified':True,'buildId':expected['buildId'],'sourceHash':expected['sourceHash'],'services':3,'apiEntries':2}))
` + '\nPY_RELEASE_RUNTIME_READ_ONLY\n';
}

async function readDeployedRelease(conn, execute = executeRemote) {
  const manifestPath = shellQuote(REMOTE_PROJECT_DIR + '/.deployed-release.json');
  const existing = await execute(conn, 'if [ -f ' + manifestPath + ' ]; then cat ' + manifestPath + '; else printf null; fi', { capture: true });
  return JSON.parse(existing);
}

function createRemoteScript(descriptor, deployed, runId, remoteArchive) {
  const manifest = {
    ...descriptor,
    services: descriptor.services || ['backend', 'frontend', 'mobile'],
    previousBuildId: deployed?.buildId || null,
    deployedAt: new Date().toISOString()
  };
  const environment = {
    TARGET: REMOTE_PROJECT_DIR,
    ARCHIVE: remoteArchive,
    RELEASE_ID: descriptor.buildId,
    RELEASE_SCOPE: descriptor.services?.join(',') === 'frontend' ? 'frontend' : 'all',
    MAINTENANCE_MODE: descriptor.maintenance ? '1' : '0',
    SOURCE_HASH: descriptor.sourceHash,
    GIT_COMMIT: descriptor.commit,
    ARCHIVE_SHA256: descriptor.archiveSha256,
    EXPECTED_BUILD_ID: deployed?.buildId || '',
    RUN_ID: runId,
    MANIFEST_BASE64: Buffer.from(JSON.stringify(manifest, null, 2)).toString('base64')
  };
  return Object.entries(environment).map(([key, value]) => 'export ' + key + '=' + shellQuote(value)).join('\n') +
    '\n' + fs.readFileSync(path.join(__dirname, 'deploy_release.sh'), 'utf8');
}

async function main(args = process.argv.slice(2), overrides = {}) {
  const options = parseArguments(args);
  const runtime = { projectDir: PROJECT_DIR, createSourceSnapshot, createWorkingTreeRelease,
    verifyWorkingTreeSnapshot, cleanupSnapshot, assertForwardRelease, verifySnapshotArchive,
    validateReleaseSource, loadDeploymentEnvironment, connectionOptions, connect, executeRemote,
    uploadFile, createRemoteScript, createRemoteVerificationScript, ...overrides };
  // Dry-run works without production credentials and never connects remotely.
  if (!options.dryRun) runtime.loadDeploymentEnvironment(runtime.projectDir);
  const sshOptions = options.dryRun ? null : runtime.connectionOptions();
  let snapshot;
  let conn;
  let deployed;
  try {
    if (options.workingTree && !options.dryRun) {
      conn = await runtime.connect(sshOptions);
      deployed = await readDeployedRelease(conn, runtime.executeRemote);
      if (!deployed?.commit) throw new Error('Working-tree publishing requires an existing verifiable server release; bootstrap with --ref first.');
    }
    snapshot = options.workingTree
      ? runtime.createWorkingTreeRelease({ projectDir: runtime.projectDir, parentRef: options.parentRef || deployed.commit })
      : runtime.createSourceSnapshot({ projectDir: runtime.projectDir, ...options });
    await runtime.validateReleaseSource(snapshot.sourceDir);
    const descriptor = snapshot.descriptor;
    descriptor.services = options.frontendOnly ? ['frontend'] : ['backend', 'frontend', 'mobile'];
    descriptor.maintenance = options.maintenance;
    console.log('Release: ' + descriptor.buildId);
    console.log('Services: ' + descriptor.services.join(', '));
    if (options.maintenance) {
      console.log('Maintenance mode: stop backend before migration; failures after migration starts require forward recovery.');
    }
    console.log('Git commit: ' + descriptor.commit);
    console.log('Verified source files: ' + descriptor.fileCount);
    if (options.workingTree) {
      console.log('Source: complete current working tree, including uncommitted application changes.');
      console.log('Changes from running release: ' + descriptor.workingTreeChanges.length);
      runtime.verifyWorkingTreeSnapshot(snapshot);
    } else if (descriptor.excludedWorkingTreeChanges) {
      console.log('Publishing the selected commit only; excluding ' + descriptor.excludedWorkingTreeChanges + ' uncommitted working-tree changes.');
    }
    if (options.dryRun) {
      console.log('Archive SHA-256: ' + descriptor.archiveSha256);
      return descriptor;
    }

    if (!conn) {
      conn = await runtime.connect(sshOptions);
      deployed = await readDeployedRelease(conn, runtime.executeRemote);
    }
    runtime.assertForwardRelease(runtime.projectDir, deployed, descriptor);
    if (options.verifyOnly) {
      if (descriptor.sourceHash !== deployed.sourceHash || descriptor.workingTreeChanges.length) {
        const paths = descriptor.workingTreeChanges.map(change => typeof change === 'string' ? change : change.path);
        throw new Error('Local application source differs from the server. Run npm run deploy:latest.\n' + paths.join('\n'));
      }
      await runtime.executeRemote(conn, 'bash -se', { input: runtime.createRemoteVerificationScript(descriptor) });
      runtime.verifyWorkingTreeSnapshot(snapshot);
      console.log('Verified: current local source, server source and all three services are identical.');
      return descriptor;
    }
    const runId = crypto.randomUUID();
    const remoteArchive = '/tmp/kacon-erp-' + descriptor.buildId + '-' + runId + '.tar.gz';
    runtime.verifySnapshotArchive(snapshot);
    if (options.workingTree) runtime.verifyWorkingTreeSnapshot(snapshot);
    console.log('Current server release: ' + (deployed?.buildId || 'none'));
    console.log('Remote target: ' + REMOTE_PROJECT_DIR);
    await runtime.uploadFile(conn, snapshot.archivePath, remoteArchive);
    if (options.workingTree) runtime.verifyWorkingTreeSnapshot(snapshot);
    // Input is supplied over stdin, so script text and metadata never need a
    // command-string re-interpretation by the local PowerShell session.
    await runtime.executeRemote(conn, 'bash -se', { input: runtime.createRemoteScript(descriptor, deployed, runId, remoteArchive) });
    if (options.workingTree) {
      await runtime.executeRemote(conn, 'bash -se', { input: runtime.createRemoteVerificationScript(descriptor) });
      runtime.verifyWorkingTreeSnapshot(snapshot);
      console.log('Verified: current local source, server source and all three services are identical.');
    }
    return descriptor;
  } finally {
    conn?.end();
    runtime.cleanupSnapshot(snapshot);
  }
}

module.exports = { parseArguments, connectionOptions, normalizeSshFingerprint, createRemoteScript, createRemoteVerificationScript, loadDeploymentEnvironment, shellQuote, main };
if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  });
}
