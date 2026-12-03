jest.mock('../../src/config/db', () => ({
  getConnection: jest.fn(),
  pool: {
    execute: jest.fn(),
    query: jest.fn(),
  },
}));

jest.mock('../../src/services/business/OutboundPostingGroupService', () => ({
  assertWritable: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../src/services/business/DomainEventService', () => ({
  enqueue: jest.fn().mockResolvedValue(701),
  dispatchSoon: jest.fn(),
}));

const InventoryService = require('../../src/services/InventoryService');
const InventoryPostingService = require('../../src/services/InventoryPostingService');
const {
  isMissingPostingTableError,
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
  operationalMaterialStockSubquery,
  operationalLedgerUnionSubquery,
} = require('../../src/utils/operationalStockSql');

describe('operationalStockSql SSOT helpers', () => {
  test('builds location, material, and ledger union SQL including pending movements', () => {
    const locSql = operationalLocationStockSubquery({
      includePending: true,
      withUpdatedAt: true,
      havingClause: 'HAVING SUM(quantity) > 0',
    });
    expect(locSql).toContain("d.finance_status = 'pending'");
    expect(locSql).toContain("d.posting_kind = 'movement'");
    expect(locSql).toContain('l.posted_quantity IS NULL');
    expect(locSql).toContain('MAX(updated_at) AS last_updated');

    const matSql = operationalMaterialStockSubquery({
      includePending: true,
      respectMaterialLocation: true,
    });
    expect(matSql).toContain('mat.location_id IS NULL OR op_mat_loc.location_id = mat.location_id');

    const ledgerSql = operationalLedgerUnionSubquery({ includePending: true });
    expect(ledgerSql).toContain('FROM inventory_ledger');
    expect(ledgerSql).toContain("d.finance_status = 'pending'");
  });

  test('falls back to formal-only SQL only when posting tables do not exist', async () => {
    const missingErr = Object.assign(new Error('no such table: inventory_posting_lines'), {
      code: 'SQLITE_ERROR',
    });
    expect(isMissingPostingTableError(missingErr)).toBe(true);

    const executor = {
      execute: jest
        .fn()
        .mockRejectedValueOnce(missingErr)
        .mockResolvedValueOnce([[{ quantity: 42 }]]),
    };
    const [rows] = await executeWithOperationalFallback(executor, (includePending) => ({
      sql: includePending ? 'SELECT PENDING' : 'SELECT FORMAL',
      params: [1],
    }));

    expect(executor.execute).toHaveBeenNthCalledWith(1, 'SELECT PENDING', [1]);
    expect(executor.execute).toHaveBeenNthCalledWith(2, 'SELECT FORMAL', [1]);
    expect(rows).toEqual([{ quantity: 42 }]);
  });

  test('propagates real database errors instead of swallowing them', async () => {
    const permErr = Object.assign(new Error('SELECT command denied'), {
      code: 'ER_TABLEACCESS_DENIED_ERROR',
    });
    expect(isMissingPostingTableError(permErr)).toBe(false);

    const executor = { execute: jest.fn().mockRejectedValueOnce(permErr) };
    await expect(
      executeWithOperationalFallback(executor, () => ({ sql: 'SELECT PENDING', params: [] }))
    ).rejects.toBe(permErr);
    expect(executor.execute).toHaveBeenCalledTimes(1);
  });
});

describe('InventoryPostingService month-end batchApprove and reject operational guards', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  test('batchApprove retries out-of-order outbound postings after inbound postings succeed in earlier pass', async () => {
    const actor = { id: 9, label: '财务' };
    const approved = new Set();
    const approveSpy = jest
      .spyOn(InventoryPostingService, 'approve')
      .mockImplementation(async (id) => {
        if (id === 200 && !approved.has(199)) {
          const err = new Error('物料库存不足');
          err.code = 'INSUFFICIENT_STOCK';
          throw err;
        }
        approved.add(id);
        return { documentId: id, financeStatus: 'approved' };
      });

    // 列表常见新到旧顺序：先传出库 200，再传入库 199
    const summary = await InventoryPostingService.batchApprove([200, 199], actor);

    expect(approveSpy.mock.calls.map(([id]) => id)).toEqual([200, 199, 200]);
    expect(summary).toEqual({
      totalCount: 2,
      successCount: 2,
      failureCount: 0,
      results: [
        { id: 200, success: true, result: { documentId: 200, financeStatus: 'approved' } },
        { id: 199, success: true, result: { documentId: 199, financeStatus: 'approved' } },
      ],
    });
  });

  test('batchApprove stops retrying when no progress can resolve a real stock shortage', async () => {
    const actor = { id: 9, label: '财务' };
    const approveSpy = jest.spyOn(InventoryPostingService, 'approve').mockImplementation(async (id) => {
      const err = new Error(`单据 ${id} 库存不足`);
      err.code = 'INSUFFICIENT_STOCK';
      throw err;
    });

    const summary = await InventoryPostingService.batchApprove([301, 302], actor);

    expect(approveSpy).toHaveBeenCalledTimes(2);
    expect(summary.successCount).toBe(0);
    expect(summary.failureCount).toBe(2);
    expect(summary.results.map((r) => r.code)).toEqual(['INSUFFICIENT_STOCK', 'INSUFFICIENT_STOCK']);
  });

  test('reject blocks rejecting a pending inbound posting when downstream movements have consumed its stock', async () => {
    const conn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest
        .fn()
        // 1. positiveLines query
        .mockResolvedValueOnce([
          [{ material_id: 16563, location_id: 1, batch_number: 'G024-261202001', signed_quantity: 1000 }],
        ]),
    };
    jest.spyOn(InventoryPostingService, '_lockDocumentForAction').mockResolvedValue({
      id: 12415,
      posting_kind: 'movement',
      finance_status: 'pending',
      business_approved_by_id: 2,
      business_approved_by: '王晓敏',
    });
    // Operational stock is only 600 because 400 was already issued before finance review
    jest.spyOn(InventoryService, 'getCurrentStock').mockResolvedValue(600);

    await expect(
      InventoryPostingService.reject(12415, { id: 9, label: '财务' }, '价格有误', conn)
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'POSTING_IN_USE',
    });
  });

  test('reject succeeds when pending inbound stock is still completely unused', async () => {
    const conn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest
        .fn()
        // positiveLines
        .mockResolvedValueOnce([
          [{ material_id: 16563, location_id: 1, batch_number: 'G024-261202001', signed_quantity: 1000 }],
        ])
        // ledgerBatchRow
        .mockResolvedValueOnce([[{ qty: 0 }]])
        // pendingBatchRow
        .mockResolvedValueOnce([[{ qty: 1000 }]])
        // UPDATE inventory_posting_documents
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        // INSERT inventory_posting_events
        .mockResolvedValueOnce([{ insertId: 1 }]),
    };
    jest.spyOn(InventoryPostingService, '_lockDocumentForAction').mockResolvedValue({
      id: 12415,
      posting_kind: 'movement',
      finance_status: 'pending',
      business_approved_by_id: 2,
      business_approved_by: '王晓敏',
    });
    jest.spyOn(InventoryService, 'getCurrentStock').mockResolvedValue(1000);

    const res = await InventoryPostingService.reject(
      12415,
      { id: 9, label: '财务' },
      '数量录入有误',
      conn
    );

    expect(res).toEqual({ documentId: 12415, financeStatus: 'rejected' });
  });
});
