/* global afterEach, beforeEach, describe, expect, jest, test */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PassThrough } = require('stream');
const ExcelJS = require('exceljs');

describe('Phase 3 hardening: streaming Excel export, keyset backup & backup alerts', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.resetModules();
  });

  test('ExcelHelper.streamExport writes readable sanitized xlsx and enforces maxRows cap', async () => {
    const ExcelHelper = require('../../src/utils/excelHelper');
    const chunks = [];
    const stream = new PassThrough();
    stream.on('data', (chunk) => chunks.push(chunk));

    const columns = [
      { header: '编码', key: 'code', width: 15 },
      { header: '名称', key: 'name', width: 25 },
      { header: '数量', key: 'qty', width: 12 },
    ];
    const rows = [
      { code: 'M-01', name: '=CMD("calc")', qty: -12.5 },
      { code: 'M-02', name: '普通物料', qty: 100 },
    ];

    await ExcelHelper.streamExport(stream, rows, columns, '测试流式Sheet', { maxRows: 10 });
    const buffer = Buffer.concat(chunks);
    const loaded = await new ExcelJS.Workbook().xlsx.load(buffer);
    const sheet = loaded.getWorksheet('测试流式Sheet');
    expect(sheet.rowCount).toBe(3);
    expect(sheet.getRow(2).getCell(2).value).toBe("'=CMD(\"calc\")");
    expect(sheet.getRow(2).getCell(3).value).toBe(-12.5);
    expect(sheet.getRow(3).getCell(2).value).toBe('普通物料');

    await expect(
      ExcelHelper.streamExport(new PassThrough(), [{ a: 1 }, { a: 2 }], [{ header: 'A', key: 'a' }], 'S', {
        maxRows: 1,
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  test('BackupService dumpTable switches to keyset pagination after batch 1 for single-PK tables', async () => {
    jest.resetModules();
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-backup-keyset-'));
    const savedEnv = {
      BACKUP_DIR: process.env.BACKUP_DIR,
      BACKUP_ENCRYPTION_MODE: process.env.BACKUP_ENCRYPTION_MODE,
    };
    process.env.BACKUP_DIR = directory;
    process.env.BACKUP_ENCRYPTION_MODE = 'disabled';

    try {
      const batchOne = Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 }));
      const batchTwo = Array.from({ length: 50 }, (_, i) => ({ id: 1001 + i }));
      let batchCalls = 0;

      const connection = {
        query: jest.fn(async (sql) => {
          if (/^(SET TRANSACTION|START TRANSACTION|SELECT 1)/.test(sql)) return [[]];
          if (sql.startsWith('SELECT DATABASE()')) {
            return [[{ database_name: 'erp_test_backup', sql_mode: '', time_zone: '+08:00' }]];
          }
          if (sql.includes('information_schema.SCHEMATA')) {
            return [[{ charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' }]];
          }
          if (/information_schema\.(VIEWS|TRIGGERS|ROUTINES|EVENTS)/.test(sql)) return [[]];
          if (sql.includes('information_schema.TABLES')) return [[{ table_name: 'items', engine: 'InnoDB' }]];
          if (sql.startsWith('SHOW CREATE')) return [[{ 'Create Table': 'CREATE TABLE `items` (`id` INT PRIMARY KEY)' }]];
          if (sql.startsWith('SHOW FULL')) return [[{ Field: 'id', Extra: '' }]];
          if (sql.startsWith('SHOW INDEX')) return [[{ Seq_in_index: 1, Column_name: 'id' }]];
          if (sql.startsWith('SELECT `id` FROM `items`')) {
            batchCalls += 1;
            return [batchCalls === 1 ? batchOne : batchTwo];
          }
          throw new Error('Unexpected query: ' + sql);
        }),
        commit: jest.fn(async () => {}),
        rollback: jest.fn(async () => {}),
        release: jest.fn(),
      };
      const pool = {
        getConnection: jest.fn(async () => connection),
        query: jest.fn(async (sql) => {
          if (/^\s*(CREATE TABLE|INSERT INTO|DELETE FROM)/.test(sql)) return [{ affectedRows: 1 }];
          if (sql.includes('FROM system_backups')) return [[]];
          throw new Error('Unexpected pool query: ' + sql);
        }),
      };

      jest.doMock('../../src/config/db', () => ({ pool }));
      const BackupService = require('../../src/services/system/BackupService');
      const result = await BackupService.createBackup(1);

      expect(result.object_counts.table).toBe(1);
      const selectCalls = connection.query.mock.calls.filter(([sql]) =>
        sql.startsWith('SELECT `id` FROM `items`')
      );
      expect(selectCalls).toHaveLength(2);
      expect(selectCalls[0][0]).toBe('SELECT `id` FROM `items` ORDER BY `id` LIMIT 1000 OFFSET 0');
      expect(selectCalls[1][0]).toBe(
        'SELECT `id` FROM `items` WHERE `id` > ? ORDER BY `id` LIMIT 1000'
      );
      expect(selectCalls[1][1]).toEqual([1000]);
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(directory, { recursive: true, force: true });
      jest.dontMock('../../src/config/db');
    }
  });

  test('BackupSchemaObjects includes SHOW_ROUTINE hint when routine definition is empty', async () => {
    const { captureSchemaObjects } = require('../../src/services/system/BackupSchemaObjects');
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('SELECT DATABASE()')) {
          return [[{ database_name: 'mes', sql_mode: '', time_zone: '+08:00' }]];
        }
        if (sql.includes('information_schema.ROUTINES')) {
          return [[{ object_name: 'fn_calc', object_type: 'FUNCTION' }]];
        }
        if (/information_schema\.(VIEWS|VIEW_TABLE_USAGE|TRIGGERS|EVENTS)/.test(sql)) return [[]];
        if (sql.startsWith('SHOW CREATE FUNCTION')) return [[{ 'Create Function': null }]];
        return [[]];
      }),
    };

    await expect(captureSchemaObjects(connection)).rejects.toThrow('SHOW_ROUTINE');
  });

  test('ScheduledTaskService routes backup failure alerts to SYSTEM_BACKUP_FAILED and super-admins', async () => {
    jest.resetModules();
    const emitAsync = jest.fn().mockResolvedValue(undefined);
    const notifyUsers = jest.fn().mockResolvedValue({ created: 2 });
    const poolQuery = jest.fn().mockResolvedValue([[{ id: 1 }, { id: 9 }]]);

    jest.doMock('../../src/events/EventBus', () => ({ emitAsync }));
    jest.doMock('../../src/services/NotificationService', () => ({
      notifyUsers,
      invalidateUnreadCache: jest.fn(),
    }));
    jest.doMock('../../src/config/db', () => ({ pool: { query: poolQuery, execute: jest.fn() } }));
    jest.doMock('../../src/utils/logger', () => ({
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    }));

    const { EVENT_TYPES, getEvent } = require('../../src/events/NotificationEventRegistry');
    expect(getEvent('SYSTEM_BACKUP_FAILED')).toMatchObject({
      responsibility_code: 'system',
      default_link: '/system/backup',
    });

    const ScheduledTaskService = require('../../src/services/business/ScheduledTaskService');
    await ScheduledTaskService.sendSystemBackupFailureNotification('每日数据库自动备份失败', 'disk full');

    expect(emitAsync).toHaveBeenCalledTimes(1);
    expect(emitAsync.mock.calls[0][0]).toBe(EVENT_TYPES.SYSTEM_BACKUP_FAILED);
    expect(emitAsync.mock.calls[0][0]).not.toBe(EVENT_TYPES.FINANCE_AUTOMATION_FAILED);
    expect(notifyUsers).toHaveBeenCalledWith(
      [1, 9],
      expect.objectContaining({
        type: 'system',
        title: '每日数据库自动备份失败',
        content: 'disk full',
        link: '/system/backup',
        priority: 2,
      }),
      { dedupeBySource: true }
    );
  });
});

describe('notificationController.getUnreadCount returns count and pendingApprovals', () => {
  beforeEach(() => {
    jest.resetModules();
  });

  test('aggregates unread notifications and pending workflow approvals in one response', async () => {
    const dbQuery = jest.fn().mockResolvedValueOnce({ rows: [{ count: 4 }] });
    const getMyPendingCount = jest.fn().mockResolvedValueOnce(7);

    jest.doMock('../../src/config/db', () => ({ query: dbQuery, pool: { query: jest.fn() } }));
    jest.doMock('../../src/services/business/WorkflowService', () => ({ getMyPendingCount }));
    jest.doMock('../../src/utils/logger', () => ({
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    }));

    const notificationController = require('../../src/controllers/system/notificationController');
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };

    await notificationController.getUnreadCount({ user: { id: 42 } }, res);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: { count: 4, pendingApprovals: 7 },
      })
    );
  });
});
