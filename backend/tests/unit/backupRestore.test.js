const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { encryptFile } = require('../../src/utils/backupCrypto');
const {
  restoreBackup,
  restoreStatements,
  verifyRestoredObjects,
} = require('../../src/services/system/BackupRestoreService');

describe('offline backup recovery failures are concrete and leave no decrypted archive', () => {
  let directory, originalKey;
  const sql = [
    'SET FOREIGN_KEY_CHECKS=0;',
    'CREATE TABLE sample (id int);',
    'INSERT INTO sample VALUES (1);',
    'SET FOREIGN_KEY_CHECKS=1;',
  ].join('\n');
  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-backup-restore-'));
    originalKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY = '12'.repeat(32);
  });
  afterEach(() => {
    if (originalKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
    else process.env.BACKUP_ENCRYPTION_KEY = originalKey;
    const relative = path.relative(os.tmpdir(), directory);
    if (
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      !relative.startsWith('erp-backup-restore-')
    )
      throw new Error('Unsafe cleanup path');
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function archive(content, encrypted = true) {
    const plain = path.join(directory, 'sample.sql');
    fs.writeFileSync(plain, content);
    const file = encrypted ? plain + '.enc' : plain;
    if (encrypted) await encryptFile(plain, file);
    const checksum = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return { file, checksum, database: 'erp_test_restore', confirm: 'erp_test_restore' };
  }
  function expectNoPlainRecovery() {
    expect(fs.readdirSync(directory).filter((name) => name.startsWith('.restore_'))).toEqual([]);
  }

  test('cleans decrypted output when SQL preflight fails, without opening a database', async () => {
    const args = await archive('CREATE TABLE unfinished (id int');
    const connect = jest.fn();
    await expect(restoreBackup(args, connect)).rejects.toThrow('preflight');
    expect(connect).not.toHaveBeenCalled();
    expectNoPlainRecovery();
  });

  test('cleans decrypted output when database connection fails', async () => {
    const args = await archive(sql);
    const connect = jest.fn().mockRejectedValue(new Error('database offline'));
    await expect(restoreBackup(args, connect)).rejects.toThrow('database offline');
    expectNoPlainRecovery();
  });

  test('cleans unauthenticated plaintext when encrypted contents were tampered with', async () => {
    const args = await archive(sql);
    const content = fs.readFileSync(args.file);
    content[content.length - 1] ^= 1;
    fs.writeFileSync(args.file, content);
    args.checksum = crypto.createHash('sha256').update(content).digest('hex');
    const connect = jest.fn();
    await expect(restoreBackup(args, connect)).rejects.toThrow('authentication failed');
    expect(connect).not.toHaveBeenCalled();
    expectNoPlainRecovery();
  });

  test('refuses a database containing an old view even with no base tables', async () => {
    const args = await archive(sql);
    const connection = {
      query: jest.fn(async (statement) => {
        if (statement.startsWith('SELECT DATABASE()')) return [[{ database_name: args.database }]];
        if (statement.includes('information_schema.TABLES'))
          return [[{ object_name: 'old_view', object_type: 'VIEW' }]];
        if (statement.startsWith('SET ')) return [[]];
        return [[]];
      }),
      end: jest.fn().mockResolvedValue(),
    };
    await expect(restoreBackup(args, async () => connection)).rejects.toThrow('non-empty database');
    expect(
      connection.query.mock.calls.some(([statement]) => /^(CREATE|INSERT|DROP)/.test(statement))
    ).toBe(false);
    expect(connection.end).toHaveBeenCalledTimes(1);
    expectNoPlainRecovery();
  });

  test('rejects source database writes during preflight before making any connection', async () => {
    const args = await archive(sql.replace('INSERT INTO sample', 'INSERT INTO mes.sample'));
    const connect = jest.fn();
    await expect(restoreBackup(args, connect)).rejects.toThrow('outside the selected database');
    expect(connect).not.toHaveBeenCalled();
    expectNoPlainRecovery();
  });

  test('checks checksum before any decryption or connection', async () => {
    const args = await archive(sql);
    args.checksum = '0'.repeat(64);
    const connect = jest.fn();
    await expect(restoreBackup(args, connect)).rejects.toThrow('checksum mismatch');
    expect(connect).not.toHaveBeenCalled();
    expectNoPlainRecovery();
  });

  test('restores one complete routine query and disables scheduled events', async () => {
    const args = await archive(
      [
        'DELIMITER $$',
        "CREATE PROCEDURE p() BEGIN SELECT 'a;'; SELECT 'b;'; END$$",
        'CREATE EVENT e ON SCHEDULE EVERY 1 DAY ENABLE DO INSERT INTO sample VALUES (1)$$',
        'DELIMITER ;',
      ].join('\n'),
      false
    );
    const connection = { query: jest.fn().mockResolvedValue([[]]) };
    const count = await restoreStatements(connection, args.file, args.database);
    expect(count).toBe(2);
    expect(connection.query.mock.calls[0][0]).toContain("SELECT 'a;'; SELECT 'b;'; END");
    expect(connection.query.mock.calls[1][0]).toContain('DISABLE DO');
  });

  test('requires restored table row counts to match the consistent snapshot', async () => {
    const connection = {
      query: jest.fn(async (statement) => {
        if (statement.includes('information_schema.TABLES'))
          return [[{ object_name: 'sample', object_type: 'BASE TABLE' }]];
        if (statement.startsWith('SELECT COUNT(*)')) return [[{ row_count: 2 }]];
        return [[]];
      }),
    };
    const scan = {
      objectNames: {
        TABLE: ['sample'],
        VIEW: [],
        TRIGGER: [],
        FUNCTION: [],
        PROCEDURE: [],
        EVENT: [],
      },
      manifest: { objects: { TABLE: [{ name: 'sample', rows: 1 }] } },
    };
    await expect(verifyRestoredObjects(connection, scan)).rejects.toThrow(
      'row count differs for sample'
    );
  });
});
