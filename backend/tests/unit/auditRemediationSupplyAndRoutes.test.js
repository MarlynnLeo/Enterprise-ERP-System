/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  pool: {
    query: jest.fn(),
    execute: jest.fn(),
    getConnection: jest.fn(),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, _res, next) => {
    req.user = { id: 18, username: 'operator', role: 'operator' };
    next();
  },
}));
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  attachRequestScope: jest.fn((_req, _res, next) => (typeof next === 'function' ? next() : undefined)),
  getRequestScope: jest.fn(async () => ({ type: 1 })),
  isAllScope: jest.fn(() => true),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
  assertAccess: jest.fn(async () => true),
  denyUnlessAccess: jest.fn(async () => true),
}));
jest.mock('../../src/services/BusinessTypeService', () => ({
  getAllTypes: jest.fn(),
  getTypesByCategory: jest.fn(),
  getTypesByGroup: jest.fn(),
  isValidCode: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const db = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const BusinessTypeService = require('../../src/services/BusinessTypeService');
const inventoryLedgerController = require('../../src/controllers/business/inventory/inventoryLedgerController');
const batchTraceabilityController = require('../../src/controllers/business/traceability/batchTraceabilityController');
const purchaseReturnController = require('../../src/controllers/business/purchase/purchaseReturnController');
const purchaseRequisitionController = require('../../src/controllers/business/purchase/purchaseRequisitionController');

function createProductionApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/production', require('../../src/routes/production'));
  return app;
}

describe('Supply ledger filters and production report operator routes', () => {
  let mockConn;

  beforeEach(() => {
    jest.clearAllMocks();
    PermissionService.getUserPermissions.mockResolvedValue(['production:reports:create']);
    mockConn = {
      query: jest.fn().mockResolvedValue([[{ total: 0 }]]),
      execute: jest.fn().mockResolvedValue([[{ total: 0 }]]),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(mockConn);
    db.pool.query.mockResolvedValue([[{ count: 0, total: 0 }]]);
    db.pool.execute.mockResolvedValue([[{ total: 0, totalCount: 0, totalQuantity: 0 }]]);
    const types = [
      { code: 'purchase_in', category: 'in' },
      { code: 'sales_out', category: 'out' },
      { code: 'warehouse_transfer', category: 'transfer' },
      { code: 'check_adjust', category: 'adjust' },
    ];
    BusinessTypeService.getAllTypes.mockResolvedValue(types);
    BusinessTypeService.getTypesByCategory.mockImplementation(async (cat) =>
      types.filter((t) => t.category === cat)
    );
    BusinessTypeService.getTypesByGroup.mockResolvedValue(types);
    BusinessTypeService.isValidCode.mockResolvedValue(true);
  });

  test('inventoryLedgerController resolves category aliases (inbound, outbound, transfer, check) consistently', async () => {
    for (const alias of ['inbound', 'outbound', 'transfer', 'check']) {
      mockConn.query.mockClear();
      db.pool.execute.mockClear();
      const req = { query: { transactionType: alias, page: '1', pageSize: '10' }, user: { id: 1 } };
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

      await inventoryLedgerController.getTransactionList(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      const calls = [...mockConn.query.mock.calls, ...db.pool.execute.mock.calls];
      expect(calls.some(([sql]) => /transaction_type IN \(/i.test(sql))).toBe(true);
    }
  });

  test('production:reports:create grants read access to task, process, and task report stats/processes routes without granting delete', async () => {
    db.pool.query.mockImplementation(async (sql) => {
      if (/COUNT\(\*\)/i.test(sql)) return [[{ total: 0 }]];
      return [[]];
    });
    const app = createProductionApp();

    for (const path of [
      '/api/production/tasks',
      '/api/production/processes',
      '/api/production/reports/task/1/stats',
      '/api/production/reports/task/1/processes',
    ]) {
      const res = await request(app).get(path);
      expect(res.status).not.toBe(403);
    }

    const forbiddenWrite = await request(app).delete('/api/production/processes/1');
    expect(forbiddenWrite.status).toBe(403);
  });

  test('batchTraceabilityController.getLatestBatches supports paginated keyword/type filtering while preserving limit array contract', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ material_code: 'M-1', batch_number: 'B-100', type: 'material' }] });
    const legacyRes = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await batchTraceabilityController.getLatestBatches({ query: { limit: '5' }, user: { id: 1 } }, legacyRes);
    expect(legacyRes.status).toHaveBeenCalledWith(200);
    expect(legacyRes.json.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ batchNumber: 'B-100', materialCode: 'M-1' }),
    ]);

    db.query.mockReset();
    db.query
      .mockResolvedValueOnce({ rows: [{ total: 12 }] })
      .mockResolvedValueOnce({ rows: [{ material_code: 'M-2', batch_number: 'B-200', type: 'material' }] });
    const pagedRes = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await batchTraceabilityController.getLatestBatches(
      { query: { keyword: 'B-200', type: 'material', page: '2', pageSize: '5' }, user: { id: 1 } },
      pagedRes
    );
    expect(pagedRes.status).toHaveBeenCalledWith(200);
    expect(pagedRes.json.mock.calls[0][0]).toMatchObject({
      success: true,
      data: {
        list: [expect.objectContaining({ batchNumber: 'B-200', materialCode: 'M-2' })],
        total: 12,
        page: 2,
        pageSize: 5,
      },
    });
    expect(db.query.mock.calls[0][0]).toMatch(/COUNT\(\*\)/i);
  });

  test('purchaseReturnController.getReturns filters keyword across return_no and supplier name in both list and count queries', async () => {
    db.pool.query
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ total_count: 0 }]]);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await purchaseReturnController.getReturns({ query: { keyword: 'SUP', page: '1', pageSize: '10' }, user: { id: 1 } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(db.pool.query).toHaveBeenCalledTimes(2);
    for (const [sql, params] of db.pool.query.mock.calls) {
      expect(sql).toContain('LEFT JOIN suppliers s');
      expect(sql).toContain('r.return_no LIKE ? OR s.name LIKE ?');
      expect(params).toEqual(expect.arrayContaining(['%SUP%', '%SUP%']));
    }
  });

  test('purchaseRequisitionController.getRequisitions filters keyword across requester username and real_name', async () => {
    db.pool.execute
      .mockResolvedValueOnce([[{ total: 0 }]])
      .mockResolvedValueOnce([[]]);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await purchaseRequisitionController.getRequisitions({ query: { keyword: 'Alice', page: '1', pageSize: '10' }, user: { id: 1 } }, res);

    expect(res.status).toHaveBeenCalledWith(200);
    for (const [sql, params] of db.pool.execute.mock.calls.slice(0, 2)) {
      expect(sql).toContain('r.requester LIKE ? OR u.real_name LIKE ?');
      expect(params).toEqual(expect.arrayContaining(['%Alice%', '%Alice%']));
    }
  });
});
