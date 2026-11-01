jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/services/system/SystemConfigService', () => ({ get: jest.fn(async (_key, fallback) => fallback) }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
const { pool } = require('../../src/config/db');
const generator = require('../../src/services/business/CodeGeneratorService');
const service = require('../../src/services/finance/ThreeWayMatchService');
let connection;
beforeEach(() => {
  jest.clearAllMocks(); generator.nextCode.mockReset();
  connection = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    execute: jest.fn().mockResolvedValueOnce([[{ id: 1, receipt_no: 'RCV1', order_id: 2, supplier_id: 3 }]])
      .mockResolvedValueOnce([[{ id: 1, material_id: 1, material_code: 'M1', po_item_id: 7, po_qty: 10, po_price: 5, qualified_quantity: 10, price: 5 }]])
      .mockResolvedValue([{ insertId: 8, affectedRows: 1 }]) };
  pool.getConnection.mockResolvedValue(connection);
});
test.each([
  Object.assign(new Error('编码规则未配置: ap_match'), { statusCode: 400 }),
  Object.assign(new Error('编码规则已停用: ap_match'), { statusCode: 409 }),
  Object.assign(new Error('编号规则配置无效'), { statusCode: 400 }),
  Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK', errno: 1213 }),
])('numbering failure aborts the entire three-way match: %s', async failure => {
  generator.nextCode.mockRejectedValueOnce(failure);
  await expect(service.createFromReceipt(1)).rejects.toBe(failure);
  expect(generator.nextCode).toHaveBeenCalledWith('ap_match', connection);
  expect(connection.execute.mock.calls.every(([sql]) => /^\s*SELECT/.test(sql))).toBe(true);
  expect(connection.commit).not.toHaveBeenCalled(); expect(connection.rollback).toHaveBeenCalledTimes(1); expect(connection.release).toHaveBeenCalledTimes(1);
});
test('a valid allocated number is written inside the caller transaction', async () => {
  generator.nextCode.mockResolvedValueOnce('APM261025001');
  jest.spyOn(service, 'getById').mockResolvedValueOnce({ id: 8, matchNo: 'APM261025001' });
  await expect(service.createFromReceipt(1)).resolves.toMatchObject({ id: 8 });
  const insert = connection.execute.mock.calls.find(([sql]) => /INSERT INTO ap_match_headers/.test(sql));
  expect(insert[1][0]).toBe('APM261025001'); expect(connection.commit).toHaveBeenCalledTimes(1); expect(connection.rollback).not.toHaveBeenCalled();
});
