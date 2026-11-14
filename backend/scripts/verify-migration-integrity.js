'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migrations');

function checksum(filePath) {
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function readCurrentMigrations(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  return Object.fromEntries(
    fs
      .readdirSync(migrationsDir)
      .filter((name) => /^\d{14}_.+\.js$/.test(name))
      .sort()
      .map((name) => [name, checksum(path.join(migrationsDir, name))])
  );
}

// Grandfather existing historical duplicate timestamp prefixes so immutable checksums
// remain intact while forbidding any new timestamp collisions going forward.
const LEGACY_DUPLICATE_PREFIX_COUNTS = Object.freeze({
  '20260312000007': 2,
  '20260505000005': 2,
  '20260506000001': 3,
  '20260506000004': 2,
  '20260520000001': 2,
  '20260521000002': 2,
  '20260608000002': 2,
  '20260927000006': 2,
  '20261012000002': 2,
});

function findDuplicatePrefixCollisions(filenames) {
  const byPrefix = new Map();
  for (const name of filenames) {
    const prefix = String(name).slice(0, 14);
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix).push(name);
  }
  const collisions = [];
  for (const [prefix, files] of byPrefix.entries()) {
    const allowedCount = LEGACY_DUPLICATE_PREFIX_COUNTS[prefix] || 1;
    if (files.length > allowedCount) {
      collisions.push(`${prefix} (${files.length} > allowed ${allowedCount}: ${files.join(', ')})`);
    }
  }
  return collisions;
}

function runCli({ migrationsDir = DEFAULT_MIGRATIONS_DIR, writeMode = false } = {}) {
  const manifestPath = path.join(migrationsDir, 'checksums.json');
  const current = readCurrentMigrations(migrationsDir);

  if (writeMode) {
    const collisions = findDuplicatePrefixCollisions(Object.keys(current));
    if (collisions.length) {
      throw new Error(
        `New duplicate migration timestamp prefixes found:\n- ${collisions.join('\n- ')}`
      );
    }
    fs.writeFileSync(manifestPath, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    console.log(`Wrote checksums for ${Object.keys(current).length} migrations.`);
    return;
  }

  if (!fs.existsSync(manifestPath)) {
    throw new Error('Migration checksum manifest is missing. Run npm run migrations:manifest.');
  }

  const expected = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const missing = Object.keys(expected).filter((name) => !current[name]);
  const unregistered = Object.keys(current).filter((name) => !expected[name]);
  const changed = Object.keys(expected).filter(
    (name) => current[name] && current[name] !== expected[name]
  );
  const prefixCollisions = findDuplicatePrefixCollisions(Object.keys(current));

  if (missing.length || unregistered.length || changed.length || prefixCollisions.length) {
    const details = [
      missing.length ? `Missing migration files: ${missing.join(', ')}` : '',
      unregistered.length
        ? `Unregistered migration files: ${unregistered.join(', ')} (regenerate the manifest intentionally)`
        : '',
      changed.length
        ? `Modified immutable migrations: ${changed.join(', ')} (create a forward migration instead)`
        : '',
      prefixCollisions.length
        ? `Duplicate migration timestamp prefixes: ${prefixCollisions.join('; ')}`
        : '',
    ].filter(Boolean);
    throw new Error(`Migration integrity check failed:\n- ${details.join('\n- ')}`);
  }

  console.log(`Migration integrity verified: ${Object.keys(current).length} files.`);
}

if (require.main === module) {
  runCli({ writeMode: process.argv.includes('--write') });
}

module.exports = {
  LEGACY_DUPLICATE_PREFIX_COUNTS,
  findDuplicatePrefixCollisions,
  checksum,
  readCurrentMigrations,
  runCli,
};
