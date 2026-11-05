const path = require('node:path');
const { spawnSync } = require('node:child_process');

const mobileRoot = path.resolve(__dirname, '../../mobile');
const contracts = [
  'tests/auth-session.test.js',
  'tests/api-storage-cleanup.test.js',
  'tests/api-session.test.js',
  'tests/socket-revocation.test.js',
  'tests/app-session-cache.test.js',
];

function main() {
  console.log('\n=== Mobile Auth Security Audit ===');
  // Execute the existing session contracts so refactoring storage cleanup cannot
  // hide regressions or create false findings based on the spelling of helpers.
  const vitestRoot = path.dirname(require.resolve('vitest/package.json', { paths: [mobileRoot] }));
  const result = spawnSync(
    process.execPath,
    [
      path.join(vitestRoot, 'vitest.mjs'),
      'run',
      '--config',
      'vitest.config.js',
      '--reporter=json',
      ...contracts,
    ],
    {
      cwd: mobileRoot,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 10 * 1024 * 1024,
    }
  );
  if (result.error) throw result.error;
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    if (result.stdout) process.stderr.write(result.stdout);
    throw new Error(`Mobile authentication contracts failed (${result.signal || result.status})`);
  }

  const report = JSON.parse(result.stdout);
  const incomplete = contracts.filter((file) => {
    const suite = report.testResults.find(
      (test) => path.resolve(test.name) === path.join(mobileRoot, file)
    );
    return (
      !suite ||
      !suite.assertionResults.length ||
      suite.assertionResults.some((test) => test.status !== 'passed')
    );
  });
  if (!report.success || incomplete.length) {
    throw new Error(
      `Mobile authentication contracts did not pass in full: ${incomplete.join(', ')}`
    );
  }
  console.log(`contract files checked: ${contracts.length}`);
  console.log(`tests passed: ${report.numPassedTests}`);
  console.log('Result: OK');
}

main();
