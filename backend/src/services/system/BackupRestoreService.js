'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');
const { isEncryptedBackup, decryptFile } = require('../../utils/backupCrypto');
const {
  readBackupStatements,
  scanBackupSql,
  assertStatementScope,
  createObject,
  disableEventSql,
  quoteIdentifier,
  lexSql,
  OBJECT_KINDS,
} = require('../../utils/backupSql');

async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function expectedChecksum(filePath, explicitChecksum) {
  if (explicitChecksum) return String(explicitChecksum).trim().toLowerCase();
  const sidecar = await fs.promises.readFile(filePath + '.sha256', 'utf8');
  return sidecar.trim().split(/\s+/)[0].toLowerCase();
}

function updateSqlMode(sql, current) {
  const tokens = lexSql(sql, { noBackslashEscapes: current });
  const word = (token) => (token?.type === 'word' ? token.value.toUpperCase() : '');
  const mode = tokens.findIndex((token) => word(token) === 'SQL_MODE');
  return word(tokens[0]) === 'SET' && mode >= 0 && tokens[mode + 2]?.type === 'string'
    ? /(?:^|,)NO_BACKSLASH_ESCAPES(?:,|$)/i.test(tokens[mode + 2].value)
    : current;
}

async function inspectBackup(filePath, { database } = {}) {
  const scan = await scanBackupSql(filePath);
  if (
    !scan.hasForeignKeyOff ||
    !scan.hasForeignKeyOn ||
    scan.tableCount === 0 ||
    scan.hasInvalidStatement ||
    scan.hasUnterminatedStatement ||
    !scan.manifestMatches
  ) {
    throw new Error('Backup preflight failed: incomplete SQL, restore guards or object manifest');
  }
  if (!scan.restoreGuardsInOrder)
    throw new Error('Backup preflight failed: restore guards are out of order');
  if (database) {
    let mode = false;
    for await (const sql of readBackupStatements(filePath)) {
      assertStatementScope(sql, database, { noBackslashEscapes: mode });
      mode = updateSqlMode(sql, mode);
    }
  }
  return scan;
}

async function restoreStatements(connection, filePath, database) {
  let statementCount = 0;
  let mode = false;
  for await (const sql of readBackupStatements(filePath)) {
    const options = { noBackslashEscapes: mode };
    assertStatementScope(sql, database, options);
    const object = createObject(sql, options);
    // Events retain their original status in the manifest, and stay disabled
    // after recovery. Data checks never activate scheduled external jobs.
    const statement = object?.kind === 'EVENT' ? disableEventSql(sql, options) : sql;
    try {
      await connection.query(statement);
    } catch (error) {
      throw new Error(
        'Statement ' +
          (statementCount + 1) +
          ' failed for ' +
          (object?.name || 'database data') +
          ': ' +
          error.message,
        { cause: error }
      );
    }
    mode = updateSqlMode(sql, mode);
    statementCount += 1;
  }
  return statementCount;
}

async function readTargetObjects(connection) {
  const [tables] = await connection.query(
    'SELECT TABLE_NAME AS object_name, TABLE_TYPE AS object_type ' +
      'FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME'
  );
  const [triggers] = await connection.query(
    'SELECT TRIGGER_NAME AS object_name FROM information_schema.TRIGGERS ' +
      'WHERE TRIGGER_SCHEMA = DATABASE() ORDER BY TRIGGER_NAME'
  );
  const [routines] = await connection.query(
    'SELECT ROUTINE_NAME AS object_name, ROUTINE_TYPE AS object_type ' +
      'FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = DATABASE() ORDER BY ROUTINE_TYPE, ROUTINE_NAME'
  );
  const [events] = await connection.query(
    'SELECT EVENT_NAME AS object_name, STATUS AS status FROM information_schema.EVENTS ' +
      'WHERE EVENT_SCHEMA = DATABASE() ORDER BY EVENT_NAME'
  );
  return {
    TABLE: tables.filter((row) => row.object_type === 'BASE TABLE'),
    VIEW: tables.filter((row) => row.object_type === 'VIEW'),
    TRIGGER: triggers,
    FUNCTION: routines.filter((row) => row.object_type === 'FUNCTION'),
    PROCEDURE: routines.filter((row) => row.object_type === 'PROCEDURE'),
    EVENT: events,
  };
}

async function verifyRestoredObjects(connection, scan) {
  const objects = await readTargetObjects(connection);
  for (const kind of OBJECT_KINDS) {
    const expected = scan.objectNames[kind];
    const actual = objects[kind].map((row) => row.object_name);
    if (expected.length !== actual.length || expected.some((name) => !actual.includes(name))) {
      throw new Error('Restore validation failed: ' + kind + ' objects differ from backup');
    }
  }
  if (objects.EVENT.some((event) => event.status !== 'DISABLED')) {
    throw new Error('Restore validation failed: scheduled events must remain disabled');
  }
  if (scan.manifest) {
    for (const table of scan.manifest.objects.TABLE) {
      const [[row]] = await connection.query(
        'SELECT COUNT(*) AS row_count FROM ' + quoteIdentifier(table.name)
      );
      if (String(row.row_count) !== String(table.rows)) {
        throw new Error('Restore validation failed: row count differs for ' + table.name);
      }
    }
  }
  return Object.fromEntries(OBJECT_KINDS.map((kind) => [kind.toLowerCase(), objects[kind].length]));
}

async function restoreBackup(args, connectionFactory = mysql.createConnection) {
  const filePath = path.resolve(args.file || '');
  const database = String(args.database || '');
  if (!args.file || !database || args.confirm !== database) {
    throw new Error('Missing required arguments or confirmation mismatch');
  }
  if (
    !/^[A-Za-z0-9_]+$/.test(database) ||
    ['mysql', 'sys', 'information_schema', 'performance_schema'].includes(database.toLowerCase())
  ) {
    throw new Error('Invalid target database name');
  }
  if (!/\.sql(?:\.enc)?$/i.test(filePath))
    throw new Error('Backup file must use the .sql or .sql.enc extension');
  await fs.promises.access(filePath, fs.constants.R_OK);
  const expected = await expectedChecksum(filePath, args.checksum);
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Invalid SHA-256 checksum');
  const actual = await sha256File(filePath);
  if (actual !== expected) throw new Error('Backup checksum mismatch');

  let temporaryPlainPath = null;
  let connection;
  try {
    let restorePath = filePath;
    if (await isEncryptedBackup(filePath)) {
      temporaryPlainPath = path.join(
        path.dirname(filePath),
        '.restore_' + crypto.randomUUID() + '.sql'
      );
      await decryptFile(filePath, temporaryPlainPath);
      restorePath = temporaryPlainPath;
    }
    const scan = await inspectBackup(restorePath, { database });
    connection = await connectionFactory({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database,
      charset: 'utf8mb4',
      multipleStatements: false,
    });
    const [[selected]] = await connection.query('SELECT DATABASE() AS database_name');
    if (selected?.database_name !== database)
      throw new Error('Restore connection selected an unexpected database');
    const before = await readTargetObjects(connection);
    if (OBJECT_KINDS.some((kind) => before[kind].length > 0)) {
      throw new Error('Refusing to restore into non-empty database ' + database);
    }
    if (scan.manifest?.schemaCharset && scan.manifest?.schemaCollation) {
      const [[schema]] = await connection.query(
        'SELECT DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation ' +
          'FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()'
      );
      if (
        schema?.charset !== scan.manifest.schemaCharset ||
        schema?.collation !== scan.manifest.schemaCollation
      ) {
        throw new Error('Restore target character set or collation differs from backup');
      }
    }
    const statements = await restoreStatements(connection, restorePath, database);
    const objects = await verifyRestoredObjects(connection, scan);
    return {
      restored: true,
      database,
      checksum: actual,
      statements,
      tables: objects.table,
      format_version: scan.manifest?.formatVersion || 1,
      object_counts: objects,
      events_disabled: objects.event,
      verified_table_rows: scan.manifest?.objects.TABLE.length || 0,
    };
  } finally {
    try {
      if (connection) {
        try {
          await connection.query('SET FOREIGN_KEY_CHECKS=1');
        } finally {
          await connection.end();
        }
      }
    } finally {
      if (temporaryPlainPath) await fs.promises.unlink(temporaryPlainPath).catch(() => {});
    }
  }
}

module.exports = {
  restoreBackup,
  inspectBackup,
  restoreStatements,
  readTargetObjects,
  verifyRestoredObjects,
};
