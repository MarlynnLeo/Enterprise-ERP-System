/**
 * Normalize all users to the temporarily mandatory classic theme.
 *
 * node backend/scripts/enforce-classic-user-themes.js             (dry run)
 * node backend/scripts/enforce-classic-user-themes.js --apply
 * node backend/scripts/enforce-classic-user-themes.js --apply --backup <file>
 *
 * Reads backend/.env directly and opens mysql2 without importing app/db startup.
 * No migrations are run. --apply backs up original theme JSON before updating.
 */
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { normalizeThemeSettings } = require('../src/config/themeConfig');

const SELECT_THEMES = 'SELECT id, CAST(theme_settings AS CHAR) AS theme_settings FROM users ORDER BY id';

function parseArguments(args) {
  const options = { apply: false, backupFile: null, help: false };
  let dryRun = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--backup' && args[index + 1] && !args[index + 1].startsWith('--')) {
      options.backupFile = path.resolve(args[++index]);
    } else throw new Error(`未知或缺少参数: ${arg}`);
  }
  if (options.apply && dryRun) throw new Error('--apply 与 --dry-run 不可同时使用');
  return options;
}

function isCanonicalTheme(raw, target) {
  try {
    const stored = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return stored && typeof stored === 'object' && !Array.isArray(stored) &&
      Object.keys(stored).length === Object.keys(target).length &&
      Object.entries(target).every(([key, value]) => Object.hasOwn(stored, key) && stored[key] === value);
  } catch {
    return false;
  }
}

function buildPlan(rows) {
  return rows.map(row => {
    const target = normalizeThemeSettings(row.theme_settings);
    return { id: row.id, original: row.theme_settings, target, changed: !isCanonicalTheme(row.theme_settings, target) };
  });
}

async function writeBackup(file, payload) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function enforceClassicThemes(connection, { apply = false, backupFile, database = '' } = {}, backupWriter = writeBackup) {
  let transactionOpen = false;
  try {
    if (apply) {
      await connection.beginTransaction();
      transactionOpen = true;
    }
    const [rows] = await connection.query(`${SELECT_THEMES}${apply ? ' FOR UPDATE' : ''}`);
    const plan = buildPlan(rows);
    const changes = plan.filter(row => row.changed);
    const report = { mode: apply ? 'apply' : 'dry-run', totalUsers: plan.length, alreadyClassic: plan.length - changes.length,
      usersToUpdate: changes.length, updatedUsers: 0, verifiedUsers: 0, backupFile: null };
    if (!apply) return report;

    if (changes.length) {
      const destination = backupFile || path.resolve(__dirname, '../backups/classic-theme',
        `user-themes-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`);
      await backupWriter(destination, {
        schemaVersion: 1, createdAt: new Date().toISOString(), database,
        users: plan.map(row => ({ id: row.id, theme_settings: row.original })),
      });
      report.backupFile = destination;
      for (const row of changes) {
        // Preserve the automatic updated_at column: only theme settings change.
        const [result] = await connection.execute('UPDATE users SET theme_settings = ?, updated_at = updated_at WHERE id = ?',
          [JSON.stringify(row.target), row.id]);
        if (result.affectedRows !== 1) throw new Error(`主题更新计数异常，用户 ID ${row.id}`);
        report.updatedUsers++;
      }
    }

    const [verifiedRows] = await connection.query(SELECT_THEMES);
    const targets = new Map(plan.map(row => [String(row.id), row.target]));
    if (verifiedRows.length !== plan.length || verifiedRows.some(row => !targets.has(String(row.id)) ||
      !isCanonicalTheme(row.theme_settings, targets.get(String(row.id))))) {
      throw new Error('主题更新后校验失败，事务将回滚');
    }
    report.verifiedUsers = verifiedRows.length;
    await connection.commit();
    transactionOpen = false;
    return report;
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    throw error;
  }
}

async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  if (options.help) {
    console.log('Usage: node backend/scripts/enforce-classic-user-themes.js [--dry-run | --apply] [--backup <file>]');
    return;
  }
  const environment = require('dotenv').parse(await fs.readFile(path.resolve(__dirname, '../.env')));
  const missing = ['DB_HOST', 'DB_USER', 'DB_NAME'].filter(key => !environment[key]);
  if (missing.length) throw new Error(`backend/.env 缺少数据库配置: ${missing.join(', ')}`);
  const port = Number(environment.DB_PORT || 3306);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('DB_PORT 无效');
  const connection = await require('mysql2/promise').createConnection({
    host: environment.DB_HOST, port, user: environment.DB_USER,
    password: environment.DB_PASSWORD || '', database: environment.DB_NAME,
    charset: 'utf8mb4', supportBigNumbers: true, bigNumberStrings: true,
    multipleStatements: false, connectTimeout: 20000,
  });
  try {
    const report = await enforceClassicThemes(connection, { ...options, database: environment.DB_NAME });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { parseArguments, isCanonicalTheme, buildPlan, enforceClassicThemes, main };
