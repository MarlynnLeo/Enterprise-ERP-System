'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const migrationsDir = path.resolve(__dirname, '..', 'migrations');
const manifestPath = path.join(migrationsDir, 'checksums.json');
const writeMode = process.argv.includes('--write');

function checksum(filePath) {
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

const STANDARD_MIGRATION_NAME = /^\d{14}_[A-Za-z0-9_-]+\.js$/;
const JS_FILE_EXTENSION = /\.(?:js|cjs|mjs)$/i;

function readCurrentMigrations(targetMigrationsDir = migrationsDir) {
  const entries = fs.readdirSync(targetMigrationsDir, { withFileTypes: true });
  const invalidFiles = entries
    .filter((entry) => entry.isFile() && JS_FILE_EXTENSION.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => !STANDARD_MIGRATION_NAME.test(name))
    .sort();

  if (invalidFiles.length > 0) {
    throw new Error(
      `Migration integrity check failed:\n- Non-standard migration filenames in migrations/: ${invalidFiles.join(', ')} (expected YYYYMMDDHHMMSS_name.js)`
    );
  }

  return Object.fromEntries(
    entries
      .filter((entry) => entry.isFile() && STANDARD_MIGRATION_NAME.test(entry.name))
      .map((entry) => entry.name)
      .sort()
      .map((name) => [name, checksum(path.join(targetMigrationsDir, name))])
  );
}

function verifyMigrations({
  targetMigrationsDir = migrationsDir,
  targetManifestPath = targetMigrationsDir === migrationsDir
    ? manifestPath
    : path.join(targetMigrationsDir, 'checksums.json'),
  write = false,
} = {}) {
  const current = readCurrentMigrations(targetMigrationsDir);

  if (write) {
    fs.writeFileSync(targetManifestPath, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    console.log(`Wrote checksums for ${Object.keys(current).length} migrations.`);
    return current;
  }

  if (!fs.existsSync(targetManifestPath)) {
    throw new Error('Migration checksum manifest is missing. Run npm run migrations:manifest.');
  }

  const expected = JSON.parse(fs.readFileSync(targetManifestPath, 'utf8'));
  const missing = Object.keys(expected).filter((name) => !current[name]);
  const unregistered = Object.keys(current).filter((name) => !expected[name]);
  const changed = Object.keys(expected).filter(
    (name) => current[name] && current[name] !== expected[name]
  );

  if (missing.length || unregistered.length || changed.length) {
    const details = [
      missing.length ? `Missing migration files: ${missing.join(', ')}` : '',
      unregistered.length
        ? `Unregistered migration files: ${unregistered.join(', ')} (regenerate the manifest intentionally)`
        : '',
      changed.length
        ? `Modified immutable migrations: ${changed.join(', ')} (create a forward migration instead)`
        : '',
    ].filter(Boolean);
    throw new Error(`Migration integrity check failed:\n- ${details.join('\n- ')}`);
  }

  console.log(`Migration integrity verified: ${Object.keys(current).length} files.`);
  return current;
}

if (require.main === module) {
  verifyMigrations({ write: writeMode });
  if (writeMode) {
    process.exit(0);
  }
}

module.exports = {
  STANDARD_MIGRATION_NAME,
  readCurrentMigrations,
  verifyMigrations,
};
