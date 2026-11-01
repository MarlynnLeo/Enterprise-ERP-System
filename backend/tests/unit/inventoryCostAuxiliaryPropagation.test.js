/* global afterEach, beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/services/InventoryPostingService', () => ({ requireApprovedForTransaction: jest.fn() }));
jest.mock('../../src/events/EventBus', () => ({ on: jest.fn() }));
jest.mock('../../src/services/business/DLQService', () => ({ registerHandler: jest.fn() }));
jest.mock('../../src/services/external/FinanceIntegrationService', () => ({}));
jest.mock('../../src/services/business/SalesOrderStatusService', () => ({}));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { pool } = require('../../src/config/db');
const finance = require('../../src/models/finance');
const Posting = require('../../src/services/InventoryPostingService');
const Cost = require('../../src/services/business/InventoryCostService');
const subscriber = require('../../src/events/subscribers/FinanceSubscriber');
const { hashSnapshot } = require('../../src/utils/inventoryPostingSnapshot');
const { normalizeEntryItems, assertEntryAuxiliaries } = require('../../src/utils/finance/entryDataIntegrity');

function frozenLine(direction, supplierId) {
  const type = direction === 1 ? 'purchase_inbound' : 'purchase_return';
  const payload = { materialId: 7, locationId: 3, signedQuantity: direction * 2, unitCost: 10, totalValue: direction * 20, supplierId, transactionType: type, referenceType: type, referenceNo: 'PUR-7', transactionDate: '2026-10-23' };
  return { id: 71, posting_document_id: 70, material_id: 7, location_id: 3, signed_quantity: payload.signedQuantity, unit_cost: 10, total_value: payload.totalValue, posted_value: payload.totalValue, unit_name: '件', transaction_type: type, reference_type: type, reference_no: 'PUR-7', transaction_date: payload.transactionDate, payload_json: JSON.stringify(payload), snapshot_hash: hashSnapshot(payload) };
}

describe('inventory cost auxiliary source propagation', () => {
  let connection;
  beforeEach(() => {
    jest.clearAllMocks();
    connection = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), execute: jest.fn(async () => [[{ quantity: 2, total_value: 20 }]]), query: jest.fn(async (_sql, ids) => [ids.map(id => ({ id }))]) };
    pool.getConnection.mockResolvedValue(connection);
    Posting.requireApprovedForTransaction.mockResolvedValue({ id: 70, finance_approved_by: 60 });
    jest.spyOn(Cost, 'getMaterialInfo').mockResolvedValue({ code: 'M7', name: '物料', cost_price: 999, supplier_id: 999 });
    jest.spyOn(Cost, 'findExistingActiveGlEntry').mockResolvedValue(null);
    jest.spyOn(Cost, 'getCurrentPeriodId').mockResolvedValue(1);
    jest.spyOn(Cost, 'generateEntryNumber').mockResolvedValue('INV-77');
    jest.spyOn(Cost, 'getInventoryAccountId').mockResolvedValue(11);
    jest.spyOn(Cost, 'getSourceAccountId').mockResolvedValue(12);
    jest.spyOn(Cost, 'getCostAccountId').mockResolvedValue(13);
    finance.createEntry.mockImplementation(async (_entry, lines, conn) => {
      await assertEntryAuxiliaries(conn, normalizeEntryItems(lines), [{ id: 11, has_supplier: 1 }, { id: 12, has_supplier: 1 }, { id: 13, has_supplier: 1 }]);
      return 77;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  test.each([1, -1])('direction %s transfers the approved supplier and actual price to both GL lines', async direction => {
    await subscriber.replayInventoryPostingCosts({ id: 70, finance_approved_by: 60, lines: [frozenLine(direction, 44)] });
    const [, lines] = finance.createEntry.mock.calls[0];
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatchObject({ supplier_id: 44, quantity: 2, unit_name: '件', unit_price: 10 });
    expect(lines.reduce((sum, line) => sum + line.debit_amount, 0)).toBe(20);
    expect(lines.reduce((sum, line) => sum + line.credit_amount, 0)).toBe(20);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('a missing approved supplier cannot borrow the material default supplier', async () => {
    await expect(subscriber.replayInventoryPostingCosts({ id: 70, finance_approved_by: 60, lines: [frozenLine(1, null)] })).rejects.toThrow('供应商');
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('an altered frozen supplier payload is rejected before any GL or MAC write', async () => {
    const line = frozenLine(1, 44);
    line.payload_json = line.payload_json.replace('"supplierId":44', '"supplierId":45');
    await expect(subscriber.replayInventoryPostingCosts({ id: 70, lines: [line] })).rejects.toThrow('冻结快照');
    expect(finance.createEntry).not.toHaveBeenCalled();
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
});
