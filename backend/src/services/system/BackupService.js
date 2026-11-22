const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mysql = require('mysql2');
const { once } = require('events');
const { finished } = require('stream/promises');
const { pool } = require('../../config/db');
const { MANIFEST_PREFIX, scanBackupSql } = require('../../utils/backupSql');
const {
  captureSchemaObjects,
  writeSchemaObjects,
  buildBackupManifest,
} = require('./BackupSchemaObjects');
const {
  getEncryptionMode,
  isEncryptedBackup,
  encryptFile,
  decryptFile,
} = require('../../utils/backupCrypto');

const BACKUP_DIR = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '../../../backups'));
const BACKUP_RETENTION_DAYS = Math.max(
  1,
  Number.parseInt(process.env.BACKUP_RETENTION_DAYS, 10) || 30
);
const BACKUP_RETENTION_COUNT = Math.max(
  1,
  Number.parseInt(process.env.BACKUP_RETENTION_COUNT, 10) || 30
);

function quoteIdentifier(identifier) {
  return `\`${String(identifier).replace(/`/g, '``')}\``;
}

function formatSqlValue(value) {
  if (value === null || value === undefined) return 'NULL';
  if (Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`;
  if (value instanceof Date) {
    return mysql.escape(value.toISOString().slice(0, 19).replace('T', ' '));
  }
  if (typeof value === 'object') return mysql.escape(JSON.stringify(value));
  return mysql.escape(value);
}

async function ensureBackupTable() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS system_backups (
      id INT AUTO_INCREMENT PRIMARY KEY,
      filename VARCHAR(255) NOT NULL UNIQUE,
      file_path VARCHAR(1000) NOT NULL,
      file_size BIGINT NOT NULL DEFAULT 0,
      checksum VARCHAR(64),
      status ENUM('success','failed') NOT NULL DEFAULT 'success',
      encrypted TINYINT(1) NOT NULL DEFAULT 0,
      encryption_algorithm VARCHAR(32) NULL,
      message TEXT,
      created_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_created_at (created_at),
      INDEX idx_status (status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统数据库备份记录'
  `);
}

async function writeLine(stream, line = '') {
  if (stream.errored) throw stream.errored;
  if (!stream.write(`${line}\n`)) await once(stream, 'drain');
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const readStream = fs.createReadStream(filePath);
    readStream.on('data', (chunk) => hash.update(chunk));
    readStream.on('end', () => resolve(hash.digest('hex')));
    readStream.on('error', reject);
  });
}

async function dumpTable(connection, stream, tableName) {
  const quotedTable = quoteIdentifier(tableName);
  const [[createRow]] = await connection.query(`SHOW CREATE TABLE ${quotedTable}`);
  const createSql = createRow['Create Table'];
  const [columnDefinitions] = await connection.query(`SHOW FULL COLUMNS FROM ${quotedTable}`);
  const columns = columnDefinitions
    .filter((column) => !/GENERATED/i.test(String(column.Extra || '')))
    .map((column) => column.Field);
  const quotedColumns = columns.map(quoteIdentifier).join(', ');
  const [indexes] = await connection.query(
    `SHOW INDEX FROM ${quotedTable} WHERE Key_name = 'PRIMARY'`
  );
  const primary = indexes
    .sort((a, b) => a.Seq_in_index - b.Seq_in_index)
    .map((index) => index.Column_name);
  const orderBy = (primary.length ? primary : columns).map(quoteIdentifier).join(', ');

  await writeLine(stream, `DROP TABLE IF EXISTS ${quotedTable};`);
  await writeLine(stream, `${createSql};`);
  await writeLine(stream);

  // Generated columns are recreated by DDL and must not be present in INSERT statements.
  // 游标优先分页：单主键大表走主键 keyset（避免大 OFFSET 退化），复合/无主键回退 OFFSET
  const FETCH_SIZE = 1000;
  const INSERT_BATCH = 200;
  const singlePkColumn = primary.length === 1 ? primary[0] : null;
  const quotedSinglePk = singlePkColumn ? quoteIdentifier(singlePkColumn) : null;
  let offset = 0;
  let lastPkCursor;
  let useKeysetCursor = false;

  while (true) {
    const [batch] = useKeysetCursor
      ? await connection.query(
          `SELECT ${quotedColumns} FROM ${quotedTable} WHERE ${quotedSinglePk} > ? ORDER BY ${orderBy} LIMIT ${FETCH_SIZE}`,
          [lastPkCursor]
        )
      : await connection.query(
          `SELECT ${quotedColumns} FROM ${quotedTable} ORDER BY ${orderBy} LIMIT ${FETCH_SIZE} OFFSET ${offset}`
        );

    if (batch.length === 0) {
      // 首批即为空 → 空表
      if (offset === 0) await writeLine(stream);
      break;
    }

    // 按 INSERT_BATCH 分组写入 INSERT 语句
    for (let i = 0; i < batch.length; i += INSERT_BATCH) {
      const slice = batch.slice(i, i + INSERT_BATCH);
      const values = slice.map((row) => {
        const rowValues = columns.map((column) => formatSqlValue(row[column])).join(', ');
        return `(${rowValues})`;
      });
      await writeLine(stream, `INSERT INTO ${quotedTable} (${quotedColumns}) VALUES`);
      await writeLine(stream, `${values.join(',\n')};`);
    }

    offset += batch.length;
    if (batch.length < FETCH_SIZE) break; // 最后一批
    if (singlePkColumn) {
      const candidateCursor = batch[batch.length - 1]?.[singlePkColumn];
      if (candidateCursor !== undefined && candidateCursor !== null) {
        lastPkCursor = candidateCursor;
        useKeysetCursor = true;
      } else {
        useKeysetCursor = false;
      }
    }
  }

  await writeLine(stream);
  return { name: tableName, rows: offset };
}

class BackupService {
  async pruneBackups() {
    await ensureBackupTable();
    const [rows] = await pool.query(
      `SELECT id, filename, file_path, created_at
       FROM system_backups
       WHERE status = 'success'
       ORDER BY created_at DESC, id DESC`
    );
    const cutoff = Date.now() - BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const expired = rows.filter(
      (row, index) => index >= BACKUP_RETENTION_COUNT || new Date(row.created_at).getTime() < cutoff
    );
    let deleted = 0;

    for (const backup of expired) {
      const resolvedPath = path.resolve(backup.file_path);
      const relativePath = path.relative(BACKUP_DIR, resolvedPath);
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) continue;

      for (const target of [resolvedPath, `${resolvedPath}.sha256`]) {
        try {
          await fs.promises.unlink(target);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      await pool.query('DELETE FROM system_backups WHERE id = ?', [backup.id]);
      deleted += 1;
    }

    await pool.query(
      `DELETE FROM system_backups
       WHERE status = 'failed' AND created_at < DATE_SUB(NOW(), INTERVAL ? DAY)`,
      [BACKUP_RETENTION_DAYS]
    );
    return {
      deleted,
      retention_days: BACKUP_RETENTION_DAYS,
      retention_count: BACKUP_RETENTION_COUNT,
    };
  }

  async createBackup(createdBy) {
    await ensureBackupTable();
    await fs.promises.mkdir(BACKUP_DIR, { recursive: true });

    const timestamp =
      new Date().toISOString().replace(/\D/g, '').slice(0, 17) +
      '_' +
      crypto.randomBytes(6).toString('hex');
    const encryptionMode = getEncryptionMode();
    if (process.env.NODE_ENV === 'production' && encryptionMode !== 'required') {
      throw new Error('Production backups must use BACKUP_ENCRYPTION_MODE=required');
    }
    const encrypted = encryptionMode !== 'disabled';
    const plainFilename = `backup_${timestamp}.sql`;
    const filename = encrypted ? `${plainFilename}.enc` : plainFilename;
    const plainPath = path.join(BACKUP_DIR, `${plainFilename}.tmp`);
    const filePath = path.join(BACKUP_DIR, filename);
    const checksumPath = `${filePath}.sha256`;
    const stream = fs.createWriteStream(plainPath, { encoding: 'utf8', mode: 0o600 });
    const streamFinished = finished(stream);
    let manifest;
    // Observe early write failures while the database snapshot is still being read.
    streamFinished.catch(() => {});

    try {
      await writeLine(stream, '-- ERP database backup');
      await writeLine(stream, `-- Created at: ${new Date().toISOString()}`);
      await writeLine(stream, 'SET FOREIGN_KEY_CHECKS=0;');
      await writeLine(stream, 'SET @ERP_BACKUP_SQL_MODE=@@SESSION.sql_mode;');
      await writeLine(stream, 'SET @ERP_BACKUP_TIME_ZONE=@@SESSION.time_zone;');
      await writeLine(
        stream,
        'SET @ERP_BACKUP_COLLATION_CONNECTION=@@SESSION.collation_connection;'
      );
      await writeLine(stream, 'SET NAMES utf8mb4;');
      await writeLine(stream, "SET SESSION SQL_MODE='NO_AUTO_VALUE_ON_ZERO';");
      await writeLine(stream);

      const connection = await pool.getConnection();
      try {
        await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
        const [tables] = await connection.query(
          `SELECT TABLE_NAME AS table_name, ENGINE AS engine
             FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
            ORDER BY TABLE_NAME`
        );
        if (tables.some((table) => String(table.engine).toUpperCase() !== 'INNODB')) {
          throw new Error('在线一致性备份只支持 InnoDB 表，请先处理非事务表');
        }
        // Keep metadata locks until the entire snapshot is read, so concurrent
        // DDL cannot change the schema of a table between its DDL and data dump.
        for (const table of tables) {
          await connection.query(`SELECT 1 FROM ${quoteIdentifier(table.table_name)} LIMIT 0`);
        }
        const schemaSnapshot = await captureSchemaObjects(connection, { lockViews: true });
        if (
          JSON.stringify(schemaSnapshot.tableNames) !==
          JSON.stringify(tables.map((table) => table.table_name))
        ) {
          throw new Error('Database tables changed during backup; please retry');
        }
        await writeLine(
          stream,
          'SET SESSION time_zone=' + mysql.escape(schemaSnapshot.timeZone) + ';'
        );
        const tableManifest = [];
        for (const table of tables)
          tableManifest.push(await dumpTable(connection, stream, table.table_name));
        const currentSchema = await captureSchemaObjects(connection);
        if (currentSchema.fingerprint !== schemaSnapshot.fingerprint) {
          throw new Error('Database objects changed during backup; please retry');
        }
        await writeSchemaObjects(stream, schemaSnapshot, writeLine);
        manifest = buildBackupManifest(schemaSnapshot, tableManifest);
        await writeLine(stream, MANIFEST_PREFIX + JSON.stringify(manifest));
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }

      await writeLine(stream, 'SET SESSION SQL_MODE=@ERP_BACKUP_SQL_MODE;');
      await writeLine(stream, 'SET SESSION time_zone=@ERP_BACKUP_TIME_ZONE;');
      await writeLine(stream, 'SET SESSION collation_connection=@ERP_BACKUP_COLLATION_CONNECTION;');
      await writeLine(stream, 'SET FOREIGN_KEY_CHECKS=1;');
      stream.end();
      await streamFinished;

      if (encrypted) {
        await encryptFile(plainPath, filePath);
        await fs.promises.unlink(plainPath);
      } else {
        await fs.promises.rename(plainPath, filePath);
      }

      // 流式计算文件哈希，避免大文件一次性读入内存
      const stats = await fs.promises.stat(filePath);
      const fileSize = stats.size;
      const checksum = await sha256File(filePath);
      await fs.promises.writeFile(checksumPath, `${checksum}  ${filename}\n`, {
        encoding: 'utf8',
        flag: 'wx',
      });

      await pool.query(
        `INSERT INTO system_backups
           (filename, file_path, file_size, checksum, status, encrypted, encryption_algorithm, created_by)
         VALUES (?, ?, ?, ?, 'success', ?, ?, ?)`,
        [
          filename,
          filePath,
          fileSize,
          checksum,
          encrypted ? 1 : 0,
          encrypted ? 'aes-256-gcm' : null,
          createdBy || null,
        ]
      );

      let retention;
      try {
        retention = await this.pruneBackups();
      } catch (error) {
        retention = { warning: error.message };
      }

      return {
        filename,
        file_size: fileSize,
        checksum,
        encrypted,
        encryption_algorithm: encrypted ? 'aes-256-gcm' : null,
        format_version: manifest.formatVersion,
        object_counts: Object.fromEntries(
          Object.entries(manifest.objects).map(([kind, objects]) => [
            kind.toLowerCase(),
            objects.length,
          ])
        ),
        retention,
      };
    } catch (error) {
      stream.destroy();
      await streamFinished.catch(() => {});
      for (const target of [plainPath, filePath, checksumPath]) {
        try {
          await fs.promises.unlink(target);
        } catch {
          // ignore cleanup errors
        }
      }
      await pool.query(
        `INSERT INTO system_backups
           (filename, file_path, file_size, status, encrypted, encryption_algorithm, message, created_by)
         VALUES (?, ?, 0, 'failed', ?, ?, ?, ?)`,
        [
          filename,
          filePath,
          encrypted ? 1 : 0,
          encrypted ? 'aes-256-gcm' : null,
          error.message,
          createdBy || null,
        ]
      );
      throw error;
    }
  }

  async listBackups() {
    await ensureBackupTable();
    const [rows] = await pool.query(
      `SELECT id, filename, file_size, checksum, status, encrypted, encryption_algorithm, message, created_by, created_at
       FROM system_backups
       ORDER BY created_at DESC
       LIMIT 50`
    );
    return rows;
  }

  async getBackupFile(filename) {
    await ensureBackupTable();
    const safeFilename = path.basename(filename);
    if (safeFilename !== filename) {
      throw new Error('invalid backup filename');
    }

    const [[backup]] = await pool.query(
      'SELECT id, filename, file_path, file_size, checksum, status, encrypted, encryption_algorithm, message, created_by, created_at FROM system_backups WHERE filename = ? AND status = "success" LIMIT 1',
      [safeFilename]
    );
    if (!backup) {
      throw new Error('NOT_FOUND: backup not found');
    }

    const resolvedPath = path.resolve(backup.file_path);
    const relativePath = path.relative(BACKUP_DIR, resolvedPath);
    if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      throw new Error('invalid backup path');
    }

    await fs.promises.access(resolvedPath, fs.constants.R_OK);
    return { ...backup, file_path: resolvedPath };
  }

  async verifyBackup(filename) {
    const backup = await this.getBackupFile(filename);
    const stats = await fs.promises.stat(backup.file_path);
    const checksum = await sha256File(backup.file_path);
    let scanPath = backup.file_path;
    let temporaryPlainPath = null;
    const encrypted =
      Boolean(Number(backup.encrypted)) || (await isEncryptedBackup(backup.file_path));
    if (encrypted) {
      temporaryPlainPath = path.join(BACKUP_DIR, `.verify_${crypto.randomUUID()}.sql`);
      try {
        await decryptFile(backup.file_path, temporaryPlainPath);
        scanPath = temporaryPlainPath;
      } catch (error) {
        await fs.promises.unlink(temporaryPlainPath).catch(() => {});
        return {
          filename: backup.filename,
          file_size: stats.size,
          checksum,
          valid: false,
          checks: [{ name: 'encrypted_backup_authentication', ok: false, error: error.message }],
        };
      }
    }
    let sqlScan;
    try {
      sqlScan = await scanBackupSql(scanPath);
    } finally {
      if (temporaryPlainPath) await fs.promises.unlink(temporaryPlainPath).catch(() => {});
    }

    const checks = [
      {
        name: 'encrypted_backup_required_in_production',
        ok: process.env.NODE_ENV !== 'production' || encrypted,
      },
      {
        name: 'file_size_matches_record',
        ok: Number(stats.size) === Number(backup.file_size),
        expected: Number(backup.file_size),
        actual: Number(stats.size),
      },
      {
        name: 'checksum_matches_record',
        ok: !backup.checksum || checksum === backup.checksum,
        expected: backup.checksum || null,
        actual: checksum,
      },
      {
        name: 'foreign_key_checks_disabled_before_restore',
        ok: sqlScan.hasForeignKeyOff && sqlScan.restoreGuardsInOrder,
      },
      {
        name: 'foreign_key_checks_reenabled_after_restore',
        ok: sqlScan.hasForeignKeyOn && sqlScan.restoreGuardsInOrder,
      },
      {
        name: 'contains_table_definitions',
        ok: sqlScan.tableCount > 0,
        actual: sqlScan.tableCount,
      },
      {
        name: 'statements_are_complete',
        ok: !sqlScan.hasUnterminatedStatement,
      },
      {
        name: 'statements_are_balanced',
        ok: !sqlScan.hasInvalidStatement,
      },
      {
        name: 'database_object_manifest_matches_sql',
        ok: sqlScan.manifestMatches,
      },
    ];

    return {
      filename: backup.filename,
      file_size: stats.size,
      checksum,
      statement_count: sqlScan.statementCount,
      table_count: sqlScan.tableCount,
      insert_count: sqlScan.insertCount,
      format_version: sqlScan.manifest?.formatVersion || 1,
      coverage: sqlScan.manifest ? 'schema_data_and_objects' : 'legacy_tables_only',
      object_counts: Object.fromEntries(
        Object.entries(sqlScan.objectNames).map(([kind, objects]) => [
          kind.toLowerCase(),
          objects.length,
        ])
      ),
      valid: checks.every((check) => check.ok),
      checks,
    };
  }
}

module.exports = new BackupService();
