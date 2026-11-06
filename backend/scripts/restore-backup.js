#!/usr/bin/env node
'use strict';

/**
 * Offline recovery for BackupService archives. The confirmed target must
 * already exist and contain no tables, views, routines, triggers or events.
 */
require('dotenv').config();
const { restoreBackup } = require('../src/services/system/BackupRestoreService');

function parseArguments(argv) {
  const args = {};
  for (const token of argv) {
    if (token === '--help' || token === '-h') args.help = true;
    else if (token.startsWith('--') && token.includes('=')) {
      const separator = token.indexOf('=');
      args[token.slice(2, separator)] = token.slice(separator + 1);
    }
  }
  return args;
}

function usage() {
  return [
    'Usage:',
    '  npm run restore:offline -- --file=/path/backup.sql[.enc] --database=erp_restore --confirm=erp_restore',
    '',
    'Requirements:',
    '  - The target database must already exist and be empty, including auxiliary objects.',
    '  - New archives require the same database character set and collation.',
    '  - backup.sql[.enc].sha256 must exist, or pass --checksum=<64 hex characters>.',
    '  - DB_HOST, DB_PORT, DB_USER and DB_PASSWORD must be configured.',
    '  - Restored scheduled events remain disabled.',
  ].join('\n');
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArguments(argv);
  if (args.help) {
    console.log(usage());
    return;
  }
  console.log(JSON.stringify(await restoreBackup(args), null, 2));
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Restore failed: ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseArguments, usage, main };
