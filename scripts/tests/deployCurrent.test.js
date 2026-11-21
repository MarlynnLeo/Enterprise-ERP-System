const { test } = require('node:test');
const assert = require('node:assert/strict');
const { main, parseArguments, connectionOptions } = require('../deploy_to_server');

function fixture({ changed = true } = {}) {
  const events = [];
  const deployed = { commit: 'a'.repeat(40), buildId: 'a'.repeat(12) + '-' + 'b'.repeat(12), sourceHash: 'b'.repeat(64) };
  const descriptor = { ...deployed, fileCount: 12, sourceMode: 'working-tree',
    ...(changed ? { commit: 'c'.repeat(40), buildId: 'c'.repeat(12) + '-' + 'd'.repeat(12), sourceHash: 'd'.repeat(64) } : {}),
    workingTreeChanges: changed ? [{ status: 'M', path: 'backend/src/new-feature.js' }] : [] };
  const snapshot = { descriptor, sourceDir: '/snapshot/source', archivePath: '/snapshot/source.tar.gz' };
  const runtime = {
    projectDir: '/test-project',
    loadDeploymentEnvironment: () => events.push('environment'),
    connectionOptions: () => ({ test: true }),
    connect: async () => { events.push('connect'); return { end: () => events.push('end') }; },
    executeRemote: async (_conn, _command, options) => {
      if (options.capture) { events.push('read-server-parent'); return JSON.stringify(deployed); }
      events.push(options.input);
    },
    createWorkingTreeRelease: ({ parentRef }) => {
      events.push('seal-working-tree');
      assert.equal(parentRef, deployed.commit);
      return snapshot;
    },
    createSourceSnapshot: () => { throw new Error('Must not publish stale HEAD'); },
    validateReleaseSource: async () => events.push('validate'),
    assertForwardRelease: (_project, actual, candidate) => {
      assert.equal(actual.commit, deployed.commit);
      assert.equal(candidate.commit, descriptor.commit);
      events.push('forward-check');
    },
    verifyWorkingTreeSnapshot: () => events.push('verify-workspace'),
    verifySnapshotArchive: () => events.push('verify-archive'),
    uploadFile: async () => events.push('upload'),
    createRemoteScript: () => 'deploy-transaction',
    createRemoteVerificationScript: () => 'verify-source-and-runtime',
    cleanupSnapshot: value => { assert.equal(value, snapshot); events.push('cleanup'); }
  };
  return { events, deployed, descriptor, runtime };
}

test('current-source publishing reads the server parent before sealing and verifies both sides', async () => {
  const state = fixture();
  const result = await main(['--working-tree'], state.runtime);
  assert.equal(result.commit, state.descriptor.commit);
  for (const [before, after] of [
    ['read-server-parent', 'seal-working-tree'], ['validate', 'upload'],
    ['forward-check', 'upload'], ['upload', 'deploy-transaction'],
    ['deploy-transaction', 'verify-source-and-runtime']
  ]) assert.ok(state.events.indexOf(before) < state.events.indexOf(after), before + ' before ' + after);
  assert.equal(state.events.filter(value => value === 'verify-workspace').length, 4);
  assert.deepEqual(state.events.slice(-3), ['verify-workspace', 'end', 'cleanup']);
});

test('an offline working-tree dry-run never reads deployment credentials or connects', async () => {
  const state = fixture();
  state.runtime.loadDeploymentEnvironment = state.runtime.connectionOptions = state.runtime.connect = () => {
    throw new Error('Offline dry-run accessed server configuration');
  };
  await main(['--working-tree', '--dry-run', '--parent-ref=' + state.deployed.commit], state.runtime);
  assert.equal(state.events.includes('upload'), false);
  assert.equal(state.events.includes('deploy-transaction'), false);
});

test('verify-only detects unpublished source without uploading or running a deployment', async () => {
  const state = fixture();
  await assert.rejects(main(['--working-tree', '--verify-only'], state.runtime), /deploy:latest[\s\S]*backend\/src\/new-feature/);
  assert.equal(state.events.includes('upload'), false);
  assert.equal(state.events.includes('deploy-transaction'), false);
  assert.deepEqual(state.events.slice(-2), ['end', 'cleanup']);
});

test('verify-only checks the actual server source and services for an unchanged workspace', async () => {
  const state = fixture({ changed: false });
  await main(['--working-tree', '--verify-only'], state.runtime);
  assert.equal(state.events.includes('upload'), false);
  assert.equal(state.events.includes('deploy-transaction'), false);
  assert.equal(state.events.includes('verify-source-and-runtime'), true);
});

test('source changes during upload stop the transaction before the server switches', async () => {
  const state = fixture();
  let checks = 0;
  state.runtime.verifyWorkingTreeSnapshot = () => {
    if (++checks === 3) throw new Error('Workspace changed after sealing');
  };
  await assert.rejects(main(['--working-tree'], state.runtime), /Workspace changed/);
  assert.equal(state.events.includes('upload'), true);
  assert.equal(state.events.includes('deploy-transaction'), false);
  assert.deepEqual(state.events.slice(-2), ['end', 'cleanup']);
});

test('source changes during deployment prevent a claim that the latest workspace is live', async () => {
  const state = fixture();
  let checks = 0;
  state.runtime.verifyWorkingTreeSnapshot = () => {
    if (++checks === 4) throw new Error('Workspace changed after sealing');
  };
  await assert.rejects(main(['--working-tree'], state.runtime), /Workspace changed/);
  assert.equal(state.events.includes('deploy-transaction'), true);
  assert.equal(state.events.includes('verify-source-and-runtime'), true);
});

test('server verification failure is reported instead of returning a successful release', async () => {
  const state = fixture({ changed: false });
  const execute = state.runtime.executeRemote;
  state.runtime.executeRemote = (...args) => {
    if (args[2].input === 'verify-source-and-runtime') throw new Error('Server source mismatch');
    return execute(...args);
  };
  await assert.rejects(main(['--working-tree'], state.runtime), /Server source mismatch/);
  assert.deepEqual(state.events.slice(-2), ['end', 'cleanup']);
});

test('current-source options cannot select a stale parent or partial service set', () => {
  assert.equal(parseArguments(['--working-tree']).workingTree, true);
  assert.equal(parseArguments(['--working-tree', '--verify-only']).verifyOnly, true);
  for (const args of [
    ['--working-tree', '--ref=HEAD'], ['--working-tree', '--frontend-only'],
    ['--working-tree', '--dry-run'], ['--parent-ref=HEAD'],
    ['--working-tree', '--parent-ref=HEAD'], ['--verify-only'],
    ['--working-tree', '--verify-only', '--maintenance']
  ]) assert.throws(() => parseArguments(args));
});

test('connectionOptions pins SSH host fingerprint when DEPLOY_SSH_HOST_FINGERPRINT is configured', () => {
  const saved = { ...process.env };
  try {
    process.env.DEPLOY_SERVER_HOST = '192.168.1.251';
    process.env.DEPLOY_SERVER_USER = 'deployer';
    process.env.DEPLOY_SERVER_PASSWORD = 'test-only-password';
    const rawHashHex = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.DEPLOY_SSH_HOST_FINGERPRINT = 'SHA256:' + Buffer.from(rawHashHex, 'hex').toString('base64').replace(/=+$/, '');
    const opts = connectionOptions();
    assert.equal(opts.hostHash, 'sha256');
    assert.equal(typeof opts.hostVerifier, 'function');
    assert.equal(opts.hostVerifier(rawHashHex), true);
    assert.equal(opts.hostVerifier('f'.repeat(64)), false);
  } finally {
    process.env = saved;
  }
});
