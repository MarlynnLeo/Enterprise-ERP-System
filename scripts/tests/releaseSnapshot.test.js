const { afterEach, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSourceSnapshot, cleanupSnapshot, fingerprintSource, assertForwardRelease, verifySnapshotArchive, createWorkingTreeRelease, verifyWorkingTreeSnapshot } = require('../releaseSnapshot');
const { parseArguments } = require('../deploy_to_server');

let directory;
let snapshots;
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const commitFile = (text) => {
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), text);
  git('add', '.');
  git('commit', '-qm', text);
  return git('rev-parse', 'HEAD');
};
const snapshot = (options = {}) => {
  const result = createSourceSnapshot({ projectDir: directory, roots: ['frontend'], ...options });
  snapshots.push(result);
  return result;
};
const workingSnapshot = (options = {}) => {
  const result = createWorkingTreeRelease({
    projectDir: directory, roots: ['frontend'], parentRef: git('rev-parse', 'HEAD'), ...options
  });
  snapshots.push(result);
  return result;
};

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-release-test-'));
  snapshots = [];
  git('init', '-q');
  git('config', 'user.name', 'Release test');
  git('config', 'user.email', 'release-test@example.invalid');
  git('config', 'core.autocrlf', 'false');
  fs.mkdirSync(path.join(directory, 'frontend'));
  commitFile('first');
});
afterEach(() => {
  snapshots.forEach(cleanupSnapshot);
  assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
  assert.ok(path.basename(directory).startsWith('erp-release-test-'));
  fs.rmSync(directory, { recursive: true, force: true });
});

test('a committed snapshot stays identical while the working tree changes', () => {
  const first = snapshot();
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'unfinished change');
  fs.writeFileSync(path.join(directory, 'frontend/untracked.js'), 'not released');
  assert.throws(() => snapshot(), /uncommitted/);
  const second = snapshot({ explicitRef: true });
  assert.equal(second.descriptor.buildId, first.descriptor.buildId);
  assert.equal(second.descriptor.sourceHash, first.descriptor.sourceHash);
  assert.equal(second.descriptor.excludedWorkingTreeChanges, 2);
  assert.equal(fs.readFileSync(path.join(second.sourceDir, 'frontend/source.js'), 'utf8'), 'first');
  assert.equal(fs.existsSync(path.join(second.sourceDir, 'frontend/untracked.js')), false);
  verifySnapshotArchive(second);
});

test('Unicode asset filenames and source fingerprints survive archive extraction', () => {
  const assetDirectory = path.join('backend', 'assets', 'quality-templates');
  const assetNames = ['抽样检验标准.docx', '首件检验记录表.xlsx'];
  const contents = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff]);
  fs.mkdirSync(path.join(directory, assetDirectory), { recursive: true });
  for (const name of assetNames) {
    fs.writeFileSync(path.join(directory, assetDirectory, name), contents);
  }
  git('add', '.');
  git('commit', '-qm', 'Unicode quality templates');

  const roots = ['frontend', 'backend'];
  const expected = fingerprintSource(directory, roots);
  const release = snapshot({ roots });
  assert.deepEqual(fs.readdirSync(path.join(release.sourceDir, assetDirectory)).sort(), assetNames.sort());
  for (const name of assetNames) {
    assert.deepEqual(fs.readFileSync(path.join(release.sourceDir, assetDirectory, name)), contents);
  }
  assert.equal(release.descriptor.sourceHash, expected.sourceHash);
  assert.equal(release.descriptor.fileCount, expected.fileCount);
});

test('archive changes are detected before upload', () => {
  const release = snapshot();
  fs.appendFileSync(release.archivePath, 'tampered');
  assert.throws(() => verifySnapshotArchive(release), /archive changed/);
});

test('older and divergent commits cannot replace the running release', () => {
  const old = git('rev-parse', 'HEAD');
  const current = commitFile('second');
  assertForwardRelease(directory, { commit: old.slice(0, 12) }, { commit: current });
  assertForwardRelease(directory, { commit: current }, { commit: current });
  assert.throws(() => assertForwardRelease(directory, { commit: current }, { commit: old }), /older or divergent/);
  git('checkout', '-qb', 'different', old);
  const divergent = commitFile('different change');
  assert.throws(() => assertForwardRelease(directory, { commit: current }, { commit: divergent }), /older or divergent/);
});

test('credentials accidentally committed to Git stop snapshot creation', () => {
  fs.writeFileSync(path.join(directory, 'frontend/.env'), 'SECRET=test-only');
  git('add', '.');
  git('commit', '-qm', 'bad env');
  assert.throws(() => snapshot(), /credentials must not be committed/);
});

test('cleanup refuses a directory that is not an owned release snapshot', () => {
  assert.throws(() => cleanupSnapshot({ temporaryDir: directory }), /unexpected snapshot directory/);
  assert.ok(fs.existsSync(directory));
});

test('release options require an explicit commit to exclude working changes', () => {
  assert.deepEqual(parseArguments(['--dry-run', '--ref=HEAD']), { ref: 'HEAD', explicitRef: true, dryRun: true, frontendOnly: false, maintenance: false });
  assert.equal(parseArguments(['--frontend-only', '--ref=HEAD']).frontendOnly, true);
  assert.equal(parseArguments(['--ref', 'main']).ref, 'main');
  assert.throws(() => parseArguments(['--ref']), /requires/);
  assert.throws(() => parseArguments(['--allow-dirty']), /dirty worktrees are never archived/);
});

test('maintenance mode is explicit and requires the backend in the release', () => {
  assert.equal(parseArguments([]).maintenance, false);
  assert.equal(parseArguments(['--maintenance', '--dry-run', '--ref=HEAD']).maintenance, true);
  assert.throws(() => parseArguments(['--maintenance', '--frontend-only']), /requires a full release/);
  assert.throws(() => parseArguments(['--frontend-only', '--maintenance']), /requires a full release/);
});

test('current source sealing includes unstaged files, new Unicode assets and deletions without changing user Git state', () => {
  const parent = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'staged user version');
  git('add', 'frontend/source.js');
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'latest working version');
  fs.writeFileSync(path.join(directory, 'frontend/新物料.js'), 'new source');
  const before = {
    head: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'),
    index: fs.readFileSync(path.join(directory, '.git/index'))
  };
  const release = workingSnapshot({ parentRef: parent });
  assert.equal(fs.readFileSync(path.join(release.sourceDir, 'frontend/source.js'), 'utf8'), 'latest working version');
  assert.equal(fs.readFileSync(path.join(release.sourceDir, 'frontend/新物料.js'), 'utf8'), 'new source');
  assert.equal(release.descriptor.sourceMode, 'working-tree');
  assert.equal(release.descriptor.parentCommit, parent);
  assert.equal(release.descriptor.excludedWorkingTreeChanges, 0);
  assert.deepEqual(release.descriptor.workingTreeChanges, [
    { status: 'M', path: 'frontend/source.js' }, { status: 'A', path: 'frontend/新物料.js' }
  ]);
  assertForwardRelease(directory, { commit: parent }, release.descriptor);
  assert.equal(git('show', ':frontend/source.js'), 'staged user version');
  assert.equal(git('rev-parse', 'HEAD'), before.head);
  assert.equal(git('branch', '--show-current'), before.branch);
  assert.deepEqual(fs.readFileSync(path.join(directory, '.git/index')), before.index);
  verifyWorkingTreeSnapshot(release);

  fs.unlinkSync(path.join(directory, 'frontend/source.js'));
  assert.throws(() => verifyWorkingTreeSnapshot(release), /Working tree changed/);
  const next = workingSnapshot({ parentRef: release.descriptor.commit });
  assert.equal(fs.existsSync(path.join(next.sourceDir, 'frontend/source.js')), false);
  assert.deepEqual(next.descriptor.workingTreeChanges, [{ status: 'D', path: 'frontend/source.js' }]);
});

test('working-tree releases preserve published ignored source and explicitly tracked ignored source', () => {
  fs.writeFileSync(path.join(directory, 'frontend/maintenance.js'), 'published maintenance');
  git('add', '.');
  git('commit', '-qm', 'published helper');
  const parent = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(directory, 'frontend/.gitignore'), '*.js\n');
  fs.writeFileSync(path.join(directory, 'frontend/maintenance.js'), 'latest maintenance');
  fs.writeFileSync(path.join(directory, 'frontend/intentional.js'), 'explicitly tracked');
  git('add', '-f', 'frontend/intentional.js');
  fs.writeFileSync(path.join(directory, 'frontend/scratch.js'), 'not published');
  const release = workingSnapshot({ parentRef: parent });
  assert.equal(fs.readFileSync(path.join(release.sourceDir, 'frontend/maintenance.js'), 'utf8'), 'latest maintenance');
  assert.equal(fs.readFileSync(path.join(release.sourceDir, 'frontend/intentional.js'), 'utf8'), 'explicitly tracked');
  assert.equal(fs.existsSync(path.join(release.sourceDir, 'frontend/scratch.js')), false);
  fs.writeFileSync(path.join(directory, 'frontend/scratch.js'), 'still not published');
  verifyWorkingTreeSnapshot(release);
});

test('working-tree releases never stage local environment files or runtime directories', () => {
  const protectedFiles = ['.env', '.env.production', 'node_modules/vendor.js', 'dist/app.js', 'logs/runtime.log', 'uploads/customer.bin', 'backups/database.sql'];
  for (const relative of protectedFiles) {
    const absolute = path.join(directory, 'frontend', relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, 'not-for-release');
  }
  // Even a mistaken user staging action must not publish credentials.
  git('add', 'frontend/.env');
  fs.writeFileSync(path.join(directory, 'frontend/.env.example'), 'API_URL=https://example.invalid');
  const index = fs.readFileSync(path.join(directory, '.git/index'));
  const release = workingSnapshot();
  for (const relative of protectedFiles) assert.equal(fs.existsSync(path.join(release.sourceDir, 'frontend', relative)), false, relative);
  assert.equal(fs.existsSync(path.join(release.sourceDir, 'frontend/.env.example')), true);
  assert.deepEqual(fs.readFileSync(path.join(directory, '.git/index')), index);
  assert.equal(release.descriptor.excludedLocalPaths.length, protectedFiles.length);
});

test('current source verification detects new, modified and deleted application files after sealing', () => {
  const release = workingSnapshot();
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'changed after validation');
  assert.throws(() => verifyWorkingTreeSnapshot(release), /Working tree changed/);
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'first');
  verifyWorkingTreeSnapshot(release);
  fs.writeFileSync(path.join(directory, 'frontend/new.js'), 'new after validation');
  assert.throws(() => verifyWorkingTreeSnapshot(release), /Working tree changed/);
  fs.unlinkSync(path.join(directory, 'frontend/new.js'));
  fs.unlinkSync(path.join(directory, 'frontend/source.js'));
  assert.throws(() => verifyWorkingTreeSnapshot(release), /Working tree changed/);
});

test('sealing uses the running release as parent even when main is older and does not resurrect removed files', () => {
  const old = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(directory, 'frontend/removed.js'), 'old removed source');
  git('add', '.');
  git('commit', '-qm', 'old main includes removed source');
  const userHead = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'published');
  git('rm', 'frontend/removed.js');
  const running = commitFile('published source');
  git('checkout', '--detach', userHead);
  fs.unlinkSync(path.join(directory, 'frontend/removed.js'));
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'current local source');
  const release = workingSnapshot({ parentRef: running });
  assert.equal(git('rev-parse', `${release.descriptor.commit}^`), running);
  assert.equal(git('rev-parse', 'HEAD'), userHead);
  assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  assert.equal(fs.existsSync(path.join(release.sourceDir, 'frontend/removed.js')), false);
  assertForwardRelease(directory, { commit: running }, release.descriptor);
  assert.throws(() => assertForwardRelease(directory, { commit: running }, { commit: old }), /older or divergent/);
});

test('unchanged current source reuses the running commit and keeps the same build identity', () => {
  const parent = git('rev-parse', 'HEAD');
  const expected = snapshot();
  const release = workingSnapshot({ parentRef: parent });
  assert.equal(release.descriptor.commit, parent);
  assert.equal(release.descriptor.buildId, expected.descriptor.buildId);
  assert.deepEqual(release.descriptor.workingTreeChanges, []);
  assert.equal(git('rev-parse', release.descriptor.releaseRef), parent);
});

test('working-tree capture requires a valid local parent and complete release roots', () => {
  assert.throws(() => workingSnapshot({ parentRef: '' }), /parentRef/);
  assert.throws(() => workingSnapshot({ parentRef: 'nonexistent-ref' }), /Git rev-parse failed/);
  assert.throws(() => workingSnapshot({ roots: ['missing'] }), /Required release root/);
  assert.throws(() => workingSnapshot({ roots: ['../outside'] }), /must stay inside/);
});

test('a parent release containing runtime data is rejected before another archive is produced', () => {
  fs.writeFileSync(path.join(directory, 'frontend/.env'), 'already-mistakenly-committed');
  git('add', '.');
  git('commit', '-qm', 'bad parent');
  assert.throws(() => workingSnapshot(), /tracks environment credentials or runtime data/);
});

test('Git line-ending normalization does not make an unchanged Windows source look stale', () => {
  fs.writeFileSync(path.join(directory, 'frontend/.gitattributes'), '*.js text eol=lf\n');
  fs.writeFileSync(path.join(directory, 'frontend/source.js'), 'one\r\ntwo\r\n');
  const release = workingSnapshot();
  assert.equal(fs.readFileSync(path.join(release.sourceDir, 'frontend/source.js'), 'utf8'), 'one\ntwo\n');
  assert.equal(fs.readFileSync(path.join(directory, 'frontend/source.js'), 'utf8'), 'one\r\ntwo\r\n');
  verifyWorkingTreeSnapshot(release);
});

test('source changes during Git staging stop the release before a commit reference is published', () => {
  const sourcePath = path.join(directory, 'frontend/source.js');
  const filterPath = path.join(directory, 'mutating-filter.cjs');
  fs.writeFileSync(filterPath, `const fs=require('fs');const input=fs.readFileSync(0);fs.writeFileSync(${JSON.stringify(sourcePath)},'changed during capture');process.stdout.write(input);`);
  const quote = (value) => '"' + value.replace(/\\/g, '/') + '"';
  git('config', 'filter.release-race.clean', `${quote(process.execPath)} ${quote(filterPath)}`);
  git('config', 'filter.release-race.required', 'true');
  fs.writeFileSync(path.join(directory, 'frontend/.gitattributes'), 'source.js filter=release-race\n');
  const index = fs.readFileSync(path.join(directory, '.git/index'));
  const head = git('rev-parse', 'HEAD');
  assert.throws(() => workingSnapshot(), /Working tree changed/);
  assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/releases/'), '');
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.deepEqual(fs.readFileSync(path.join(directory, '.git/index')), index);
});

test('tracked source cannot be read through a directory symlink or junction', () => {
  const nested = path.join(directory, 'frontend/nested');
  const target = path.join(directory, 'source-backup');
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, 'module.js'), 'tracked source');
  git('add', '.');
  git('commit', '-qm', 'nested module');
  for (const candidate of [nested, target]) assert.ok(candidate.startsWith(directory + path.sep));
  fs.renameSync(nested, target);
  fs.symlinkSync(target, nested, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => workingSnapshot(), /symlink/);
});
