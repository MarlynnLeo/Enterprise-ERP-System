/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/codeGenerator', () => ({ CodeGenerators: { generateSalesQuotationCode: jest.fn() } }));

const { pool } = require('../../src/config/db');
const { CodeGenerators } = require('../../src/utils/codeGenerator');
const { createSalesQuotation } = require('../../src/controllers/business/sales/salesQuotationController');

const request = () => ({ user: { id: 7 }, body: {
  quotation: { customerId: 3, validityDate: '2026-11-25', status: 'accepted' },
  items: [{ productId: 2, quantity: 2, unitPrice: 10, taxPercent: 0 }],
} });
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const deadlock = () => Object.assign(new Error('Deadlock found when trying to get lock'), { code: 'ER_LOCK_DEADLOCK' });
function connection(id, writeError) {
  return {
    beginTransaction: jest.fn().mockResolvedValue(undefined),
    commit: jest.fn().mockResolvedValue(undefined), rollback: jest.fn().mockResolvedValue(undefined), release: jest.fn(),
    query: jest.fn(async sql => {
      if (sql.includes('FROM materials')) return [[{ id: 2, code: 'M2' }]];
      if (sql.includes('INSERT INTO sales_quotations')) return [{ insertId: id }];
      if (sql.includes('INSERT INTO sales_quotation_items')) {
        if (writeError) throw writeError;
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  CodeGenerators.generateSalesQuotationCode.mockResolvedValue('SQ-10');
});

describe('quotation creation transaction retry', () => {
  test('rolls back a header/detail deadlock and retries the whole document with a fresh connection', async () => {
    const aborted = connection(10, deadlock()), committed = connection(11), res = response();
    pool.getConnection.mockResolvedValueOnce(aborted).mockResolvedValueOnce(committed);
    await createSalesQuotation(request(), res);
    expect(aborted.beginTransaction).toHaveBeenCalledTimes(1);
    expect(aborted.rollback).toHaveBeenCalledTimes(1);
    expect(aborted.commit).not.toHaveBeenCalled();
    expect(aborted.release).toHaveBeenCalledTimes(1);
    expect(committed.beginTransaction).toHaveBeenCalledTimes(1);
    expect(committed.commit).toHaveBeenCalledTimes(1);
    expect(committed.rollback).not.toHaveBeenCalled();
    expect(committed.release).toHaveBeenCalledTimes(1);
    expect(CodeGenerators.generateSalesQuotationCode.mock.calls).toEqual([[aborted], [committed]]);
    expect(res.status.mock.calls).toEqual([[201]]);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[0][0]).toMatchObject({ success: true, data: { id: 11 } });
  });

  test('does not retry a validation failure or allocate a document number', async () => {
    const conn = connection(10), req = request(), res = response();
    delete req.body.items[0].unitPrice;
    pool.getConnection.mockResolvedValue(conn);
    await createSalesQuotation(req, res);
    expect(pool.getConnection).toHaveBeenCalledTimes(1);
    expect(CodeGenerators.generateSalesQuotationCode).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.release).toHaveBeenCalledTimes(1);
    expect(res.status.mock.calls).toEqual([[400]]);
    expect(res.json.mock.calls[0][0].success).toBe(false);
  });

  test('a persistent deadlock stops after three rolled-back attempts and reports failure once', async () => {
    const attempts = [1, 2, 3].map(id => connection(id, deadlock())), res = response();
    for (const conn of attempts) pool.getConnection.mockResolvedValueOnce(conn);
    await createSalesQuotation(request(), res);
    expect(pool.getConnection).toHaveBeenCalledTimes(3);
    attempts.forEach(conn => {
      expect(conn.rollback).toHaveBeenCalledTimes(1);
      expect(conn.commit).not.toHaveBeenCalled();
      expect(conn.release).toHaveBeenCalledTimes(1);
    });
    expect(res.status.mock.calls).toEqual([[500]]);
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[0][0].success).toBe(false);
  });
});
