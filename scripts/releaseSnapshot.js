const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RELEASE_ROOTS = [
  'docker-compose.yml', 'package.json', 'package-lock.json', '.gitattributes',
  '.gitignore', '.prettierignore', '.prettierrc', 'eslint.config.mjs', 'README.md',
  'backend', 'frontend', 'mobile', 'scripts'
];
const RUNTIME_DIRECTORIES = new Set(['.git', 'node_modules', 'dist', 'coverage', 'logs', 'backups', 'uploads']);

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  });
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message || result.stderr || result.stdout}`.trim());
  }
  return String(result.stdout || '').trim();
}

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fingerprintSource(directory, roots = RELEASE_ROOTS) {
  const files = [];
  const visit = (relative) => {
    const absolute = path.join(directory, relative);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) throw new Error(`Release source cannot contain a symlink: ${relative}`);
    if (stat.isDirectory()) {
      if (RUNTIME_DIRECTORIES.has(path.basename(relative))) {
        throw new Error(`Runtime directory is tracked in the release: ${relative}`);
      }
      for (const name of fs.readdirSync(absolute)) visit(path.join(relative, name));
    } else if (stat.isFile()) {
      const name = path.basename(relative);
      if ((name === '.env' || name.startsWith('.env.')) && !name.endsWith('.example')) {
        throw new Error(`Environment credentials must not be committed: ${relative}`);
      }
      files.push(relative.split(path.sep).join('/'));
    }
  };
  roots.forEach(visit);
  files.sort();
  const fingerprint = crypto.createHash('sha256');
  for (const relative of files) {
    fingerprint.update(relative + '\0' + hashFile(path.join(directory, relative)) + '\n');
  }
  return { sourceHash: fingerprint.digest('hex'), fileCount: files.length };
}

function cleanupSnapshot(snapshot) {
  if (!snapshot?.temporaryDir) return;
  const target = path.resolve(snapshot.temporaryDir);
  const parent = path.resolve(snapshot.tempRoot || os.tmpdir());
  if (path.dirname(target) !== parent || !path.basename(target).startsWith('kacon-erp-release-')) {
    throw new Error(`Refusing to remove an unexpected snapshot directory: ${target}`);
  }
  fs.rmSync(target, { recursive: true, force: true });
}

function createSourceSnapshot({ projectDir, ref = 'HEAD', explicitRef = false, roots = RELEASE_ROOTS, tempRoot = os.tmpdir() }) {
  const dirtyFiles = run('git', ['status', '--porcelain=v1', '--untracked-files=all', '--', ...roots], projectDir)
    .split('\n').filter(Boolean);
  if (dirtyFiles.length && !explicitRef) {
    throw new Error('Release source has uncommitted changes. Commit the intended release first, or use --ref=<commit> to publish only that reviewed Git commit.');
  }
  const commit = run('git', ['rev-parse', '--verify', ref + '^{commit}'], projectDir);
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('A release must resolve to a Git commit.');
  const snapshot = { tempRoot, temporaryDir: fs.mkdtempSync(path.join(tempRoot, 'kacon-erp-release-')) };
  try {
    snapshot.archivePath = path.join(snapshot.temporaryDir, 'source.tar.gz');
    snapshot.sourceDir = path.join(snapshot.temporaryDir, 'source');
    fs.mkdirSync(snapshot.sourceDir);
    run('git', ['archive', '--format=tar.gz', '--output=' + snapshot.archivePath, commit, '--', ...roots], projectDir);
    // Git writes UTF-8 paths; Windows bsdtar otherwise decodes headers using the local code page.
    const tarOptions = process.platform === 'win32' ? ['--options', 'hdrcharset=UTF-8'] : [];
    run('tar', [...tarOptions, '-xzf', snapshot.archivePath, '-C', snapshot.sourceDir], projectDir);
    const { sourceHash, fileCount } = fingerprintSource(snapshot.sourceDir, roots);
    snapshot.descriptor = {
      buildId: commit.slice(0, 12) + '-' + sourceHash.slice(0, 12),
      commit,
      gitTree: run('git', ['rev-parse', commit + '^{tree}'], projectDir),
      sourceHash,
      archiveSha256: hashFile(snapshot.archivePath),
      fileCount,
      dirtyFiles: [],
      excludedWorkingTreeChanges: dirtyFiles.length,
      performanceContract: 2
    };
    return snapshot;
  } catch (error) {
    cleanupSnapshot(snapshot);
    throw error;
  }
}

function assertForwardRelease(projectDir, deployed, candidate) {
  if (!deployed?.commit) return;
  if (!/^[a-f0-9]{7,40}$/.test(deployed.commit)) {
    throw new Error('The running release has no verifiable Git commit; reconcile its manifest before publishing.');
  }
  const result = spawnSync('git', ['merge-base', '--is-ancestor', deployed.commit, candidate.commit], {
    cwd: projectDir, encoding: 'utf8', windowsHide: true
  });
  if (result.status !== 0) {
    throw new Error(`Refusing an older or divergent release: running ${deployed.commit}, candidate ${candidate.commit}. Fetch and integrate the running commit first.`);
  }
}

function verifySnapshotArchive(snapshot) {
  if (hashFile(snapshot.archivePath) !== snapshot.descriptor.archiveSha256) {
    throw new Error('Release archive changed after its source fingerprint was calculated.');
  }
}

function releaseGit(projectDir, args, { indexPath, input, allowMissing = false } = {}) {
  const result = spawnSync('git', ['--literal-pathspecs', ...args], {
    cwd: projectDir,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', ...(indexPath ? { GIT_INDEX_FILE: indexPath } : {}) },
    encoding: 'utf8', windowsHide: true, input, maxBuffer: 64 * 1024 * 1024
  });
  if (allowMissing && result.status === 1) return null;
  if (result.status !== 0) throw new Error(`Git ${args[0]} failed: ${result.error?.message || result.stderr || result.stdout}`.trim());
  return result.stdout;
}

function forbiddenReleasePath(relative) {
  const parts = relative.replace(/\\/g, '/').split('/');
  const name = parts.at(-1);
  return parts.some((part) => RUNTIME_DIRECTORIES.has(part)) ||
    ((name === '.env' || name.startsWith('.env.')) && !name.endsWith('.example'));
}

function releasePath(projectDir, relative) {
  const absolute = path.resolve(projectDir, relative);
  if (!relative || path.isAbsolute(relative) || absolute === projectDir || !absolute.startsWith(projectDir + path.sep)) {
    throw new Error(`Release path must stay inside the project: ${relative}`);
  }
  return absolute;
}

function assertSourceParents(projectDir, relative) {
  const parts = relative.replace(/\\/g, '/').split('/');
  for (let count = 1; count < parts.length; count++) {
    const parent = releasePath(projectDir, parts.slice(0, count).join('/'));
    if (fs.existsSync(parent) && fs.lstatSync(parent).isSymbolicLink()) {
      throw new Error(`Release source cannot traverse a symlink: ${relative}`);
    }
  }
}

function gitUserState(projectDir) {
  const indexPath = path.resolve(projectDir, releaseGit(projectDir, ['rev-parse', '--git-path', 'index']).trim());
  return {
    head: releaseGit(projectDir, ['rev-parse', 'HEAD']).trim(),
    branch: releaseGit(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(),
    indexPath,
    indexSha256: fs.existsSync(indexPath) ? hashFile(indexPath) : null
  };
}

function assertGitUserState(projectDir, expected) {
  if (JSON.stringify(gitUserState(projectDir)) !== JSON.stringify(expected)) {
    throw new Error('The user branch, HEAD or staging index changed while the release was being sealed. Retry after concurrent Git work finishes.');
  }
}

function workingTreeFiles(projectDir, roots, indexPath) {
  const list = (args, temporary = true) => releaseGit(projectDir, args, temporary ? { indexPath } : {})
    .split('\0').filter(Boolean);
  const inherited = list(['ls-files', '--cached', '-z', '--', ...roots]);
  const userTracked = list(['ls-files', '--cached', '-z', '--', ...roots], false);
  const untracked = list(['ls-files', '--others', '--exclude-standard', '-z', '--', ...roots]);
  const excluded = [];
  const files = [];
  for (const relative of [...new Set([...inherited, ...userTracked, ...untracked])].sort()) {
    if (forbiddenReleasePath(relative)) {
      excluded.push(relative);
      continue;
    }
    const absolute = releasePath(projectDir, relative);
    assertSourceParents(projectDir, relative);
    let stat;
    try { stat = fs.lstatSync(absolute); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Release source must be a regular file, not a symlink or submodule: ${relative}`);
    files.push({ path: relative, sha256: hashFile(absolute), executable: Boolean(stat.mode & 0o111) });
  }
  const hash = crypto.createHash('sha256');
  for (const file of files) hash.update(`${file.path}\0${file.sha256}\0${Number(file.executable)}\n`);
  return { files, excluded, sourceHash: hash.digest('hex'), inherited };
}

function assertSameWorkingTree(expected, actual) {
  if (actual.sourceHash !== expected.sourceHash || actual.files.length !== expected.files.length) {
    throw new Error('Working tree changed after the release source was captured. Seal and validate the current source again before publishing.');
  }
}

// Unlike --ref, this deliberately publishes current local application files,
// including unstaged and new source files. All staging is isolated from the
// user's index, and the running server commit remains the release ancestor.
function createWorkingTreeRelease({ projectDir, parentRef, roots = RELEASE_ROOTS, tempRoot = os.tmpdir(), message = 'chore(release): publish current working tree' }) {
  projectDir = path.resolve(projectDir);
  tempRoot = path.resolve(tempRoot);
  if (!parentRef) throw new Error('A verified parentRef from the running server is required for a working-tree release.');
  for (const root of roots) {
    const absolute = releasePath(projectDir, root);
    if (forbiddenReleasePath(root) || !fs.existsSync(absolute) || fs.lstatSync(absolute).isSymbolicLink()) {
      throw new Error(`Required release root is missing or unsafe: ${root}`);
    }
  }
  const parentCommit = releaseGit(projectDir, ['rev-parse', '--verify', `${parentRef}^{commit}`]).trim();
  if (!/^[a-f0-9]{40}$/.test(parentCommit)) throw new Error('The running release parent must resolve to a local Git commit.');
  const userState = gitUserState(projectDir);
  const staging = { tempRoot, temporaryDir: fs.mkdtempSync(path.join(tempRoot, 'kacon-erp-release-worktree-')) };
  const indexPath = path.join(staging.temporaryDir, 'index');
  let snapshot;
  try {
    releaseGit(projectDir, ['read-tree', parentCommit], { indexPath });
    const before = workingTreeFiles(projectDir, roots, indexPath);
    if (before.inherited.some(forbiddenReleasePath)) {
      throw new Error('The running release tracks environment credentials or runtime data; reconcile that release before publishing.');
    }
    // Explicit paths include previously published ignored source and new files
    // deliberately tracked by the user. Untracked ignored files stay excluded.
    const stagePaths = [...new Set([...before.inherited, ...before.files.map((file) => file.path)])].sort();
    if (!stagePaths.length) throw new Error('No application source files were found for this release.');
    releaseGit(projectDir, ['add', '--all', '--force', '--pathspec-from-file=-', '--pathspec-file-nul'], {
      indexPath, input: stagePaths.join('\0') + '\0'
    });
    assertSameWorkingTree(before, workingTreeFiles(projectDir, roots, indexPath));
    const tree = releaseGit(projectDir, ['write-tree'], { indexPath }).trim();
    const delta = releaseGit(projectDir, ['diff', '--cached', '--name-status', '--no-renames', '-z', parentCommit, '--', ...roots], { indexPath }).split('\0').filter(Boolean);
    const workingTreeChanges = [];
    for (let index = 0; index < delta.length; index += 2) workingTreeChanges.push({ status: delta[index], path: delta[index + 1] });
    const parentTree = releaseGit(projectDir, ['rev-parse', `${parentCommit}^{tree}`]).trim();
    const commit = tree === parentTree ? parentCommit : releaseGit(projectDir, [
      '-c', 'user.name=ERP Release', '-c', 'user.email=erp-release@localhost',
      'commit-tree', tree, '-p', parentCommit, '-m', message
    ]).trim();
    snapshot = createSourceSnapshot({ projectDir, ref: commit, explicitRef: true, roots, tempRoot });
    const sealedIndexPath = path.join(snapshot.temporaryDir, 'working-tree.index');
    fs.copyFileSync(indexPath, sealedIndexPath);
    snapshot.workingTree = { projectDir, roots: [...roots], indexPath: sealedIndexPath, files: before.files, sourceHash: before.sourceHash };
    verifyWorkingTreeSnapshot(snapshot);
    assertGitUserState(projectDir, userState);
    const releaseRef = `refs/releases/current-worktree-${commit.slice(0, 12)}`;
    const existing = releaseGit(projectDir, ['rev-parse', '--verify', '--quiet', releaseRef], { allowMissing: true });
    if (existing !== null && existing.trim() !== commit) throw new Error('The generated release reference already identifies a different commit.');
    if (existing === null) releaseGit(projectDir, ['update-ref', releaseRef, commit, '0000000000000000000000000000000000000000']);
    snapshot.descriptor = {
      ...snapshot.descriptor,
      sourceMode: 'working-tree', parentCommit, releaseRef,
      workingTreeSourceHash: before.sourceHash,
      workingTreeChanges,
      excludedWorkingTreeChanges: 0,
      excludedLocalPaths: before.excluded,
      userGitStatePreserved: true
    };
    assertGitUserState(projectDir, userState);
    return snapshot;
  } catch (error) {
    cleanupSnapshot(snapshot);
    throw error;
  } finally {
    cleanupSnapshot(staging);
  }
}

function verifyWorkingTreeSnapshot(snapshot) {
  if (!snapshot?.workingTree) throw new Error('A working-tree release snapshot is required for source consistency verification.');
  const { projectDir, roots, indexPath, files, sourceHash } = snapshot.workingTree;
  verifySnapshotArchive(snapshot);
  assertSameWorkingTree({ files, sourceHash }, workingTreeFiles(projectDir, roots, indexPath));
}

module.exports = {
  RELEASE_ROOTS, createSourceSnapshot, cleanupSnapshot, fingerprintSource,
  assertForwardRelease, verifySnapshotArchive, createWorkingTreeRelease, verifyWorkingTreeSnapshot
};
