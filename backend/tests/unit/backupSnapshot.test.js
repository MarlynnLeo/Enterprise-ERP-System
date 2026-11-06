const fs = require('fs');
const os = require('os');
const path = require('path');

describe('BackupService consistent snapshot', () => {
  let directory, savedEnv, connection, pool, service;
  beforeEach(() => {
    jest.resetModules();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-backup-snapshot-'));
    savedEnv = { BACKUP_DIR: process.env.BACKUP_DIR, BACKUP_ENCRYPTION_MODE: process.env.BACKUP_ENCRYPTION_MODE };
    process.env.BACKUP_DIR = directory;
    process.env.BACKUP_ENCRYPTION_MODE = 'disabled';
    connection = {
      query: jest.fn(async sql => {
        if (/^(SET TRANSACTION|START TRANSACTION|SELECT 1)/.test(sql)) return [[]];
        if (sql.startsWith('SELECT DATABASE()')) return [[{ database_name: 'erp_test_backup', sql_mode: '', time_zone: '+08:00' }]];
        if (sql.includes('information_schema.SCHEMATA')) return [[{ charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' }]];
        if (/information_schema\.(VIEWS|TRIGGERS|ROUTINES|EVENTS)/.test(sql)) return [[]];
        if (sql.includes('information_schema.TABLES')) return [[{ table_name: 'sample', engine: 'InnoDB' }]];
        if (sql.startsWith('SHOW CREATE')) return [[{ 'Create Table': 'CREATE TABLE `sample` (`id` INT PRIMARY KEY)' }]];
        if (sql.startsWith('SHOW FULL')) return [[{ Field: 'id', Extra: '' }]];
        if (sql.startsWith('SHOW INDEX')) return [[{ Seq_in_index: 1, Column_name: 'id' }]];
        if (sql.startsWith('SELECT `id`')) return [[{ id: 1 }]];
        throw new Error('Unexpected query: ' + sql);
      }),
      commit: jest.fn(async () => {}), rollback: jest.fn(async () => {}), release: jest.fn(),
    };
    pool = {
      getConnection: jest.fn(async () => connection),
      query: jest.fn(async sql => {
        if (/^\s*(CREATE TABLE|INSERT INTO|DELETE FROM)/.test(sql)) return [{ affectedRows: 1 }];
        if (sql.includes('FROM system_backups')) return [[]];
        throw new Error('Snapshot escaped onto pool: ' + sql);
      }),
    };
    jest.doMock('../../src/config/db', () => ({ pool }));
    service = require('../../src/services/system/BackupService');
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    const relative = path.relative(os.tmpdir(), directory);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !relative.startsWith('erp-backup-snapshot-')) throw new Error('Unsafe cleanup path');
    fs.rmSync(directory, { recursive: true, force: true });
    jest.dontMock('../../src/config/db');
  });

  test('reads schema and rows on one read-only repeatable-read connection', async () => {
    const result = await service.createBackup(7);
    expect(connection.query.mock.calls.slice(0, 2).map(([sql]) => sql)).toEqual([
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
      'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY',
    ]);
    expect(connection.query).toHaveBeenCalledWith('SELECT 1 FROM `sample` LIMIT 0');
    expect(connection.query).toHaveBeenCalledWith('SELECT `id` FROM `sample` ORDER BY `id` LIMIT 1000 OFFSET 0');
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    const sql = fs.readFileSync(path.join(directory, result.filename), 'utf8');
    expect(sql).toContain('INSERT INTO `sample` (`id`) VALUES\n(1);');
    expect(fs.existsSync(path.join(directory, result.filename + '.sha256'))).toBe(true);
    expect(result.object_counts).toEqual({ table: 1, view: 0, trigger: 0, procedure: 0, function: 0, event: 0 });
    const { scanBackupSql } = require('../../src/utils/backupSql');
    const scan = await scanBackupSql(path.join(directory, result.filename));
    expect(scan.manifestMatches).toBe(true);
    expect(scan.manifest.objects.TABLE).toEqual([{ name: 'sample', rows: 1 }]);
  });

  test.each(['query failure', 'nontransactional table'])('%s rolls back and removes partial files', async reason => {
    const query = connection.query.getMockImplementation();
    connection.query.mockImplementation(async sql => {
      if (reason === 'query failure' && sql.startsWith('SELECT `id`')) throw new Error('read failed');
      if (reason === 'nontransactional table' && sql.includes('information_schema.TABLES')) return [[{ table_name: 'sample', engine: 'MyISAM' }]];
      return query(sql);
    });
    await expect(service.createBackup(7)).rejects.toThrow(reason === 'query failure' ? 'read failed' : 'InnoDB');
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(directory)).toEqual([]);
  });

  function addAuxiliaryObjects({ changed = false } = {}) {
    const query = connection.query.getMockImplementation();
    let viewReads = 0;
    connection.query.mockImplementation(async sql => {
      if (sql.includes('information_schema.VIEWS')) return [[{ object_name: 'sample_view' }]];
      if (sql.includes('information_schema.VIEW_TABLE_USAGE')) return [[{ view_name: 'sample_view', table_name: 'sample', table_schema: 'erp_test_backup' }]];
      if (sql.includes('information_schema.TRIGGERS')) return [[{ object_name: 'sample_guard', table_name: 'sample', action_order: 1 }]];
      if (sql.includes('information_schema.ROUTINES')) return [[{ object_name: 'sample_f', object_type: 'FUNCTION' }, { object_name: 'sample_p', object_type: 'PROCEDURE' }]];
      if (sql.includes('information_schema.EVENTS')) return [[{ object_name: 'sample_e', source_status: 'ENABLED' }]];
      if (sql.startsWith('SHOW CREATE VIEW')) {
        viewReads += 1;
        return [[{ 'Create View': 'CREATE VIEW erp_test_backup.sample_view AS SELECT ' + (changed && viewReads > 1 ? 'id + 1 AS id' : 'id') + ' FROM erp_test_backup.sample' }]];
      }
      if (sql.startsWith('SHOW CREATE TRIGGER')) return [[{ 'SQL Original Statement': 'CREATE TRIGGER sample_guard BEFORE UPDATE ON erp_test_backup.sample FOR EACH ROW BEGIN SET NEW.id=OLD.id; END', sql_mode: '' }]];
      if (sql.startsWith('SHOW CREATE FUNCTION')) return [[{ 'Create Function': 'CREATE FUNCTION sample_f() RETURNS INT DETERMINISTIC RETURN 1', sql_mode: '' }]];
      if (sql.startsWith('SHOW CREATE PROCEDURE')) return [[{ 'Create Procedure': 'CREATE PROCEDURE sample_p() BEGIN SELECT sample_f(); SELECT 2; END', sql_mode: '' }]];
      if (sql.startsWith('SHOW CREATE EVENT')) return [[{ 'Create Event': 'CREATE EVENT sample_e ON SCHEDULE EVERY 1 DAY ENABLE DO INSERT INTO sample VALUES (2)', sql_mode: '' }]];
      return query(sql);
    });
  }

  test('captures views, guarded inventory-style triggers, routines and disabled events with exact table rows', async () => {
    addAuxiliaryObjects();
    const result = await service.createBackup(7);
    expect(result.object_counts).toEqual({ table: 1, view: 1, trigger: 1, function: 1, procedure: 1, event: 1 });
    const sql = fs.readFileSync(path.join(directory, result.filename), 'utf8');
    expect(sql.indexOf('INSERT INTO ')).toBeLessThan(sql.indexOf('CREATE TRIGGER'));
    expect(sql.indexOf('CREATE FUNCTION')).toBeLessThan(sql.indexOf('CREATE VIEW'));
    expect(sql).toContain('EVERY 1 DAY DISABLE DO');
    expect(sql).not.toContain('erp_test_backup.sample');
    const { scanBackupSql } = require('../../src/utils/backupSql');
    const scan = await scanBackupSql(path.join(directory, result.filename));
    expect(scan.hasInvalidStatement).toBe(false);
    expect(scan.manifestMatches).toBe(true);
    expect(scan.manifest.objects.EVENT[0]).toMatchObject({ name: 'sample_e', sourceStatus: 'ENABLED', restoredStatus: 'DISABLED' });
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('detects an auxiliary schema change and removes an inconsistent archive', async () => {
    addAuxiliaryObjects({ changed: true });
    await expect(service.createBackup(7)).rejects.toThrow('objects changed');
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(fs.readdirSync(directory)).toEqual([]);
  });
});
