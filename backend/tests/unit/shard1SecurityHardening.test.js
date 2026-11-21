/* global beforeEach, describe, expect, jest, test */

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-jwt-secret-key-minimum-32-bytes!';
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || 'unit-test-jwt-refresh-secret-min-32-bytes!';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');

const mockPool = {
  execute: jest.fn(),
  query: jest.fn(),
  getConnection: jest.fn(),
  end: jest.fn(),
};

jest.mock('../../src/config/db', () => ({
  pool: mockPool,
  getConnection: jest.fn(() => mockPool.getConnection()),
  query: jest.fn(),
}));

jest.mock('../../src/config/redisClient', () => ({
  getRedisClient: jest.fn().mockResolvedValue(null),
  closeRedis: jest.fn(),
}));

jest.mock('../../src/utils/sessionRevocation', () => ({
  revokeUserSockets: jest.fn(),
  disconnectUserSessions: jest.fn(),
  revokeRoleSessionsInTransaction: jest.fn(),
}));

const { getRedisClient } = require('../../src/config/redisClient');
const { revokeUserSockets } = require('../../src/utils/sessionRevocation');
const AccountLockService = require('../../src/services/system/AccountLockService');
const RefreshTokenService = require('../../src/services/auth/RefreshTokenService');
const authController = require('../../src/controllers/auth/authController');
const AuthService = require('../../src/services/auth/AuthService');
const PasswordSecurity = require('../../src/utils/passwordSecurity');
const technicalCommunicationController = require('../../src/controllers/system/technicalCommunicationController');
const FileAccessService = require('../../src/services/FileAccessService');
const systemModel = require('../../src/models/system');
const PermissionService = require('../../src/services/PermissionService');
const PermissionChangeService = require('../../src/services/PermissionChangeService');
const ExcelHelper = require('../../src/utils/excelHelper');
const DBManager = require('../../src/utils/dbManager');
const traceIdMiddleware = require('../../src/middleware/traceId');
const { createValidateIdParam, validateIdParam } = require('../../src/middleware/validateInput');
const { readCurrentMigrations } = require('../../scripts/verify-migration-integrity');
const { repairInventoryLedgerCosts } = require('../../scripts/repair-inventory-ledger-costs');

function createRes() {
  const res = {
    headers: {},
    setHeader: jest.fn((k, v) => {
      res.headers[k] = v;
    }),
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    cookie: jest.fn().mockReturnThis(),
    clearCookie: jest.fn().mockReturnThis(),
  };
  return res;
}

describe('Shard 1 security hardening controls', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    AccountLockService._clearMemoryStoreForTests();
    RefreshTokenService._clearGraceCacheForTests();
    getRedisClient.mockResolvedValue(null);
  });

  test('AccountLockService protects super-admin from global lockout DoS and uses non-blocking SCAN', async () => {
    const conn = {
      beginTransaction: jest.fn().mockResolvedValue(),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      execute: jest.fn().mockResolvedValue([
        [
          {
            id: 1,
            username: 'admin',
            failed_login_attempts: 0,
            locked_until: null,
            is_super_admin: 1,
            login_locked: 0,
            remaining_lock_seconds: 0,
          },
        ],
      ]),
    };
    mockPool.getConnection.mockResolvedValue(conn);
    mockPool.execute.mockResolvedValue([
      [
        {
          id: 1,
          username: 'admin',
          failed_login_attempts: 0,
          locked_until: null,
          is_super_admin: 1,
          login_locked: 0,
          remaining_lock_seconds: 0,
        },
      ],
    ]);

    for (let i = 0; i < 5; i += 1) {
      await AccountLockService.recordFailedAttempt('admin', '203.0.113.99');
    }

    // Offending IP is locked, but legitimate office IP remains unlocked
    await expect(AccountLockService.isLocked('admin', '203.0.113.99')).resolves.toMatchObject({
      locked: true,
    });
    await expect(AccountLockService.isLocked('admin', '192.168.1.10')).resolves.toMatchObject({
      locked: false,
    });

    // getLockedAccounts uses scanIterator instead of blocking KEYS
    const keysMock = jest.fn();
    getRedisClient.mockResolvedValue({
      isOpen: true,
      keys: keysMock,
      async *scanIterator() {
        yield ['acc_lock:ghost_user'];
      },
      get: jest
        .fn()
        .mockResolvedValue(
          JSON.stringify({
            username: 'ghost_user',
            failedCount: 5,
            lockedUntil: Date.now() + 60000,
          })
        ),
    });
    mockPool.execute.mockResolvedValueOnce([[]]);
    const list = await AccountLockService.getLockedAccounts();
    expect(keysMock).not.toHaveBeenCalled();
    expect(list).toEqual(
      expect.arrayContaining([expect.objectContaining({ username: 'ghost_user', source: 'redis' })])
    );
  });

  test('RefreshTokenService reuse circuit-breaker and authController logout revoke user sockets', async () => {
    const conn = {
      beginTransaction: jest.fn().mockResolvedValue(),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      execute: jest
        .fn()
        .mockResolvedValueOnce([{ affectedRows: 0 }])
        .mockResolvedValueOnce([
          [{ used_at: new Date(Date.now() - 120000), replaced_by_jti: 'jti-2', revoked_at: null }],
        ])
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };
    mockPool.getConnection.mockResolvedValueOnce(conn);

    await expect(
      RefreshTokenService.rotate({
        userId: 7,
        oldJti: 'jti-1',
        oldFamilyId: 'fam-1',
        oldToken: 'stolen-old-token',
        newJti: 'jti-3',
        newFamilyId: 'fam-1',
        newToken: 'new-token',
        newAccessToken: 'new-access',
        expiresAt: new Date(Date.now() + 3600000),
      })
    ).rejects.toMatchObject({ code: 'REFRESH_TOKEN_REUSED' });
    expect(revokeUserSockets).toHaveBeenCalledWith(7, 'refresh_token_reuse');

    revokeUserSockets.mockClear();
    jest.spyOn(AuthService, 'incrementTokenVersion').mockResolvedValueOnce();
    jest.spyOn(RefreshTokenService, 'revokeUserTokens').mockResolvedValueOnce();
    const res = createRes();
    await authController.logout({ user: { id: 9, username: 'u9' }, headers: {} }, res);
    expect(revokeUserSockets).toHaveBeenCalledWith(9, 'user_logout');
  });

  test('authController.changePassword enforces 8..72 UTF-8 byte & complexity policy', async () => {
    const resShort = createRes();
    await authController.changePassword(
      { user: { id: 7 }, body: { currentPassword: 'old', newPassword: '123' } },
      resShort
    );
    expect(resShort.status).toHaveBeenCalledWith(400);

    const resWeak = createRes();
    await authController.changePassword(
      { user: { id: 7 }, body: { currentPassword: 'old', newPassword: '123456' } },
      resWeak
    );
    expect(resWeak.status).toHaveBeenCalledWith(400);

    const resTooLong = createRes();
    await authController.changePassword(
      { user: { id: 7 }, body: { currentPassword: 'old', newPassword: '中'.repeat(25) } },
      resTooLong
    );
    expect(resTooLong.status).toHaveBeenCalledWith(400);

    jest.spyOn(AuthService, 'getUserPasswordHash').mockResolvedValueOnce('stored-hash');
    jest.spyOn(PasswordSecurity, 'verifyPassword').mockResolvedValueOnce(true);
    jest.spyOn(PasswordSecurity, 'hashPassword').mockResolvedValueOnce('new-hash');
    jest.spyOn(AuthService, 'updatePassword').mockResolvedValueOnce(true);
    const resValid = createRes();
    await authController.changePassword(
      { user: { id: 7 }, body: { currentPassword: 'old', newPassword: 'Kacon2026!' }, headers: {} },
      resValid
    );
    expect(resValid.status).toHaveBeenCalledWith(200);
  });

  test('technicalCommunicationController.deleteComment blocks deleting comments on invisible private posts', async () => {
    mockPool.query.mockResolvedValueOnce([[{ id: 50, communication_id: 10 }]]);
    jest.spyOn(FileAccessService, 'assertBusinessObjectAccess').mockResolvedValueOnce(false);

    const res = createRes();
    await technicalCommunicationController.deleteComment(
      {
        params: { commentId: '50' },
        user: { id: 7 },
        userPermissions: ['system:tech-comm:delete'],
      },
      res
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(mockPool.query).toHaveBeenCalledTimes(1);
  });

  test('systemModel protects production root department 10005 and refreshes caches on reparenting', async () => {
    const conn = {
      beginTransaction: jest.fn().mockResolvedValue(),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      execute: jest.fn(),
    };
    mockPool.getConnection.mockResolvedValue(conn);

    // Block deleting 10005
    conn.execute.mockResolvedValueOnce([[{ id: 5, name: '生产部', code: '10005' }]]);
    await expect(systemModel.deleteDepartment(5)).rejects.toThrow(/BLOCK_DELETE:.*10005/);

    // Block renaming 10005
    conn.execute.mockResolvedValueOnce([
      [{ id: 5, name: '生产部', code: '10005', parent_id: null, status: 1 }],
    ]);
    await expect(
      systemModel.updateDepartment(5, { name: '制造中心', code: '10005', parent_id: null })
    ).rejects.toThrow(/10005/);

    // Reparenting sub-department clears user permission caches and logs change
    conn.execute
      .mockResolvedValueOnce([[{ id: 25, name: '车间A', code: 'WS-A', parent_id: 5, status: 1 }]])
      .mockResolvedValueOnce([[{ id: 10, parent_id: null }]]) // parent lookup
      .mockResolvedValueOnce([[]]) // sameCode
      .mockResolvedValueOnce([[]]) // sameName
      .mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE
    mockPool.execute
      .mockResolvedValueOnce([
        [
          { id: 25, parent_id: 10 },
          { id: 251, parent_id: 25 },
        ],
      ])
      .mockResolvedValueOnce([[{ id: 77 }, { id: 88 }]]);
    const clearCacheSpy = jest
      .spyOn(PermissionService, 'clearUserPermissionsCache')
      .mockResolvedValue();
    const logChangeSpy = jest.spyOn(PermissionChangeService, 'logChange').mockResolvedValue();

    await expect(
      systemModel.updateDepartment(25, { name: '车间A', code: 'WS-A', parent_id: 10, status: 1 })
    ).resolves.toBe(true);
    expect(clearCacheSpy).toHaveBeenCalledWith(77);
    expect(clearCacheSpy).toHaveBeenCalledWith(88);
    expect(logChangeSpy).toHaveBeenCalled();
  });

  test('ExcelHelper escapes formula injection, preserves negative numbers, extracts richText/formula, and caps rows', async () => {
    expect(ExcelHelper.sanitizeSpreadsheetValue('=CMD()')).toBe("'=CMD()");
    expect(ExcelHelper.sanitizeSpreadsheetValue('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(ExcelHelper.sanitizeSpreadsheetValue('-1250.50')).toBe('-1250.50');
    expect(ExcelHelper.sanitizeSpreadsheetValue(-99.5)).toBe(-99.5);

    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Import');
    ws.addRow(['编码', '名称', '数量']);
    ws.addRow([
      'M-001',
      { richText: [{ text: '精密' }, { text: '支架' }] },
      { formula: 'SUM(10,5)', result: 15 },
    ]);
    ws.addRow(['M-002', '第二行', 20]);
    const buf = await wb.xlsx.writeBuffer();

    const parsed = await ExcelHelper.readExcel(buf, 0);
    expect(parsed[0]).toEqual({ 编码: 'M-001', 名称: '精密支架', 数量: 15 });

    await expect(ExcelHelper.readExcel(buf, 0, { maxRows: 1 })).rejects.toThrow(/超过最大限制/);
  });

  test('DBManager validates SQL identifiers and rejects empty WHERE clauses', async () => {
    await expect(DBManager.insert('users; DROP TABLE users', { name: 'a' })).rejects.toThrow(
      /标识符/
    );
    await expect(DBManager.update('users', { status: 0 }, {})).rejects.toThrow(/WHERE 条件/);
    await expect(DBManager.delete('users', {})).rejects.toThrow(/WHERE 条件/);
  });

  test('traceIdMiddleware rejects malformed x-trace-id headers and validateIdParam accepts userId', async () => {
    const reqBad = { headers: { 'x-trace-id': 'bad\r\nheader-injection' } };
    const resBad = createRes();
    traceIdMiddleware(reqBad, resBad, jest.fn());
    expect(reqBad.traceId).toMatch(/^[0-9a-f-]{36}$/i);

    const reqGood = { headers: { 'x-trace-id': 'gw-trace_2026.01' } };
    const resGood = createRes();
    traceIdMiddleware(reqGood, resGood, jest.fn());
    expect(reqGood.traceId).toBe('gw-trace_2026.01');

    const next = jest.fn();
    validateIdParam({ params: { userId: '42' } }, createRes(), next);
    expect(next).toHaveBeenCalledTimes(1);

    const diagnoseValidator = createValidateIdParam('userId');
    const badRes = createRes();
    diagnoseValidator({ params: { userId: 'abc' } }, badRes, jest.fn());
    expect(badRes.status).toHaveBeenCalledWith(400);
  });

  test('health /ready and /live probes omit internal component details and process uptime', async () => {
    const healthCheckService = require('../../src/services/HealthCheckService');
    jest.spyOn(healthCheckService, 'checkDatabase').mockResolvedValueOnce({ status: 'unhealthy' });
    jest.spyOn(healthCheckService, 'checkCache').mockResolvedValueOnce({ status: 'healthy' });

    const healthRouter = require('../../src/routes/health');
    const app = express();
    app.use('/api/health', healthRouter);

    const readyRes = await request(app).get('/api/health/ready');
    expect(readyRes.status).toBe(503);
    expect(readyRes.body.details).toBeUndefined();
    expect(readyRes.body.status).toBe('not_ready');

    const liveRes = await request(app).get('/api/health/live');
    expect(liveRes.status).toBe(200);
    expect(liveRes.body.uptime).toBeUndefined();
    expect(liveRes.body.status).toBe('alive');
  });

  test('verify-migration-integrity rejects non-standard .js files and repair script defaults to dry-run', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-mig-verify-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'rogue_script.js'), 'exports.up = async () => {};');
      expect(() => readCurrentMigrations(tmpDir)).toThrow(/Non-standard migration filenames/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const conn = {
      beginTransaction: jest.fn().mockResolvedValue(),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([[{ material_id: 10 }]])
        .mockResolvedValueOnce([[{ count: 2 }]])
        .mockResolvedValueOnce([[{ count: 5 }]]),
    };
    mockPool.getConnection.mockResolvedValueOnce(conn);

    const dryRunResult = await repairInventoryLedgerCosts({ apply: false, closePool: false });
    expect(dryRunResult).toEqual({
      dryRun: true,
      candidateRows: 5,
      materialsCount: 1,
      lockedSkipped: 2,
    });
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.query.mock.calls.some(([sql]) => /UPDATE\s+inventory_ledger/i.test(sql))).toBe(
      false
    );
  });

  test('unifiedFileUpload cleans all sibling temp files on batch magic failure and sanitizes multipart body', async () => {
    const {
      createFileUploadMiddleware,
      STORAGE_STRATEGIES,
    } = require('../../src/middleware/unifiedFileUpload');
    const tempUploadRel = `uploads/test-shard1-${Date.now()}`;
    const tempUploadAbs = path.join(process.cwd(), tempUploadRel);

    const mw = createFileUploadMiddleware({
      allowedTypes: ['IMAGE', 'DOCUMENT'],
      allowMultiple: true,
      maxFiles: 3,
      storage: STORAGE_STRATEGIES.DISK,
      destination: tempUploadRel,
      fieldName: 'files',
    });

    const app = express();
    app.post('/upload-batch', mw, (req, res) => {
      res.json({ ok: true, body: req.body, count: req.files?.length || 0 });
    });
    app.use((err, _req, res, _next) => {
      res.status(err.statusCode || 400).json({ ok: false, message: err.message });
    });

    const validPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64'
    );
    const forgedPdf = Buffer.from('not-a-real-pdf-header');

    try {
      // 1st file is valid PNG, 2nd file is forged PDF -> both temp files must be unlinked!
      const badBatch = await request(app)
        .post('/upload-batch')
        .attach('files', validPng, { filename: 'good.png', contentType: 'image/png' })
        .attach('files', forgedPdf, { filename: 'forged.pdf', contentType: 'text/plain' });

      expect(badBatch.status).toBe(400);
      if (fs.existsSync(tempUploadAbs)) {
        expect(fs.readdirSync(tempUploadAbs)).toHaveLength(0);
      }

      // Valid upload with normal field sanitizes HTML and blocks XSS in multipart body
      const xssBatch = await request(app)
        .post('/upload-batch')
        .field('remark', '<script>alert(1)</script>')
        .attach('files', validPng, { filename: 'good.png', contentType: 'image/png' });
      expect(xssBatch.status).toBe(400);
      if (fs.existsSync(tempUploadAbs)) {
        expect(fs.readdirSync(tempUploadAbs)).toHaveLength(0);
      }

      const cleanBatch = await request(app)
        .post('/upload-batch')
        .field('title', '<b>Safe Escaped</b>')
        .attach('files', validPng, { filename: 'good.png', contentType: 'image/png' });
      expect(cleanBatch.status).toBe(200);
      expect(cleanBatch.body.body.title).toContain('&lt;b&gt;');
    } finally {
      fs.rmSync(tempUploadAbs, { recursive: true, force: true });
    }
  });
});
