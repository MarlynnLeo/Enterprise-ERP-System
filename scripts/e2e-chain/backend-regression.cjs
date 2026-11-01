'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DATABASE, requireBackend, evidenceDir } = require('./config.cjs');

assert.match(DATABASE, /_regression$/, 'Run the full backend suite in its own regression database');
const fixture = JSON.parse(fs.readFileSync(path.join(evidenceDir, 'fixture.private.json'), 'utf8'));
assert.equal(fixture.database, DATABASE);
const actor = fixture.actors.business;
const child = spawn(process.execPath, [requireBackend.resolve('jest/bin/jest'), '--runInBand', ...process.argv.slice(2)], {
  cwd: path.resolve(__dirname, '../../backend'),
  windowsHide: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'test', DB_NAME: DATABASE, TEST_DB_NAME: DATABASE,
    TEST_ADMIN_USERNAME: actor.username, TEST_ADMIN_PASSWORD: actor.password,
    RUN_LIVE_UAT: '1', RUN_LIVE_WORKFLOW_UAT: '1',
    DISABLE_CRON: 'true', DISABLE_DLQ_RETRY: 'true', REDIS_ENABLED: 'false', ENABLE_RATE_LIMIT: 'false',
    LOG_CONSOLE: 'false', LOG_DIR: path.join(evidenceDir, 'backend-application'),
  },
});
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
