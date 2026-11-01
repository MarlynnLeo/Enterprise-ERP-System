/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/softDelete', () => ({ softDelete: jest.fn().mockResolvedValue(1) }));
const { pool } = require('../../src/config/db');
const { softDelete } = require('../../src/utils/softDelete');
const { materialInput, paymentTerm, simpleInput } = require('../../src/services/masterDataInput');
const categories = require('../../src/services/categoryTreeWrites');
const locations = require('../../src/services/locationService');
const deleteMaterial = require('../../src/services/materialRecordDeletion');
const customers = require('../../src/services/customerService');
const suppliers = require('../../src/services/supplierService');
const materials = require('../../src/services/materialService');
const systemModel = require('../../src/models/system');
const productCategories = require('../../src/models/productCategory');
let connection;
beforeEach(() => {
  jest.resetAllMocks();
  softDelete.mockResolvedValue(1);
  connection = { query: jest.fn(), execute: jest.fn(), beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
  pool.getConnection.mockResolvedValue(connection);
  pool.execute.mockResolvedValue([[{ data_type: 'tinyint', column_type: 'tinyint' }]]);
});

describe('master record validation and persistence', () => {
  test('material writes cannot set primary keys or delete/audit metadata', () => {
    expect(materialInput({ code: ' M01 ', name: ' 螺栓 ', id: 99, deleted_at: '2026-01-01', created_by: 10, price: 0, status: 0 }, true))
      .toEqual({ code: 'M01', name: '螺栓', price: 0, status: 0 });
    expect(() => materialInput({ 'name` = 1': 'x' })).toThrow('非法字段');
  });
  test.each([-1, Infinity, NaN, true, 'broken'])('rejects invalid price %s', price => {
    expect(() => materialInput({ price })).toThrow();
  });
  test('zero terms and disabled status remain meaningful values', () => {
    expect(paymentTerm(0)).toBe(0);
    expect(simpleInput({ name: '甲', status: 'inactive' }, true).status).toBe(0);
    expect(() => paymentTerm(-1)).toThrow();
    expect(() => paymentTerm(1.5)).toThrow();
  });
  test('customer creation persists a zero day term', async () => {
    connection.query.mockResolvedValueOnce([[{ acquired: 1 }]]).mockResolvedValueOnce([{ insertId: 8 }]).mockResolvedValueOnce([[{ id: 8 }]]).mockResolvedValueOnce([[{ released: 1 }]]);
    await customers.createCustomer({ code: 'C8', name: '客户甲', payment_term_days: 0 });
    expect(connection.query.mock.calls[1][1].at(-1)).toBe(0);
  });
  test('supplier creation returns its generated code and persists zero terms', async () => {
    connection.query.mockResolvedValueOnce([[{ acquired: 1 }]]).mockResolvedValueOnce([[{ max_sequence: null }]]).mockResolvedValueOnce([{ insertId: 9 }]).mockResolvedValueOnce([[{ released: 1 }]]);
    const result = await suppliers.createSupplier({ code: '', name: '供应商甲', payment_term_days: 0 });
    expect(result.code).toMatch(/^GYS\d{7,}$/);
    expect(connection.query.mock.calls[2][1]).toContain(0);
  });
  test.each([['active', 1], ['inactive', 0]])('supplier import normalizes status %s before insert', async (status, expected) => {
    connection.query.mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ insertId: 21 }]);
    const result = await suppliers.importSuppliers([{ code: 'S21', name: '导入供应商', status }]);
    expect(result.successCount).toBe(1);
    expect(connection.query.mock.calls[1][1][6]).toBe(expected);
  });
  test('supplier import rejects invalid status without writing an empty or NaN status', async () => {
    connection.query.mockResolvedValueOnce([[]]);
    const result = await suppliers.importSuppliers([{ code: 'S21', name: '导入供应商', status: 'unknown' }]);
    expect(result.errorCount).toBe(1);
    expect(result.errors[0].error).toContain('启用状态无效');
    expect(connection.query).toHaveBeenCalledTimes(1);
  });
  test.each([['active', 1], ['inactive', 0]])('material status action normalizes status %s', async (status, expected) => {
    pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
    await materials.updateStatus(21, status);
    expect(pool.execute.mock.calls[0][1]).toEqual([expected, 21]);
  });
  test('material status action rejects invalid status before SQL', async () => {
    await expect(materials.updateStatus(21, 'unknown')).rejects.toMatchObject({ statusCode: 400 });
    expect(pool.execute).not.toHaveBeenCalled();
  });
  test('an independently referenced receivable prevents customer deletion', async () => {
    pool.query.mockResolvedValueOnce([[{ count: 0 }]]).mockResolvedValueOnce([[{ count: 1 }]]);
    await expect(customers.deleteCustomer(8)).rejects.toThrow('应收发票');
    expect(softDelete).not.toHaveBeenCalled();
  });
});

describe('classification transactions', () => {
  const tree = [{ id: 1, parent_id: 0, level: 1 }, { id: 2, parent_id: 1, level: 2 }, { id: 3, parent_id: 2, level: 3 }];
  test('rejects assigning a descendant as the parent before writing', async () => {
    connection.query.mockResolvedValueOnce([tree]);
    await expect(categories.update(1, { parent_id: 3 })).rejects.toThrow('下级');
    expect(connection.query).toHaveBeenCalledTimes(1);
    expect(connection.query.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });
  test('rejects a nonexistent parent on creation', async () => {
    connection.query.mockResolvedValueOnce([tree]);
    await expect(categories.create({ name: '新分类', code: 'C4', parent_id: 99 })).rejects.toThrow('上级分类不存在');
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });
  test('moving a branch updates the levels of every descendant in the transaction', async () => {
    connection.query.mockResolvedValueOnce([tree]).mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[{ id: 2, level: 1 }]]);
    expect(await categories.update(2, { parent_id: 0 })).toEqual({ id: 2, level: 1 });
    expect(connection.query.mock.calls[2]).toEqual([expect.stringContaining('SET level = ?'), [2, 3]]);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
  test('material product-category references prevent deletion', async () => {
    connection.query.mockResolvedValueOnce([[tree[2]]]).mockResolvedValueOnce([[{ count: 1 }]]);
    await expect(categories.remove(3)).rejects.toThrow('关联的物料');
    expect(connection.query.mock.calls[1][0]).toContain('product_category_id = ?');
    expect(softDelete).not.toHaveBeenCalled();
  });
  test('the product-category route maps camel parentId and cannot bypass the same cycle check', async () => {
    connection.query.mockResolvedValueOnce([tree]);
    await expect(productCategories.updateProductCategory(1, { name: '分类甲', code: 'A', parentId: 3 })).rejects.toThrow('下级');
    expect(connection.query).toHaveBeenCalledTimes(1);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(pool.query).not.toHaveBeenCalled();
  });
  test('the product-category delete route checks product_category_id references', async () => {
    connection.query.mockResolvedValueOnce([[tree[2]]]).mockResolvedValueOnce([[{ count: 1 }]]);
    await expect(productCategories.deleteProductCategory(3)).rejects.toThrow('关联的物料');
    expect(connection.query.mock.calls[1][0]).toContain('category_id = ? OR product_category_id = ?');
    expect(softDelete).not.toHaveBeenCalled();
  });
  test('the product-category creation route derives levels from the locked parent', async () => {
    connection.query.mockResolvedValueOnce([tree]).mockResolvedValueOnce([{ insertId: 4 }]);
    expect(await productCategories.createProductCategory({ name: '子分类', code: 'A4', parentId: 3 })).toEqual(expect.objectContaining({ id: 4, parent_id: 3, level: 4 }));
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
});

describe('historical traceability and department detail', () => {
  test('inventory history prevents deleting an apparently empty location', async () => {
    connection.query.mockResolvedValueOnce([[{ id: 8 }]]).mockResolvedValueOnce([[{ ledger_count: 1, child_count: 0 }]]);
    await expect(locations.deleteLocation(8)).rejects.toThrow('库存记录');
    expect(connection.query.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(softDelete).not.toHaveBeenCalled();
  });
  test('sales references prevent deleting a material without inventory or BOM', async () => {
    connection.query.mockImplementation(async sql => sql.startsWith('SELECT id FROM materials') ? [[{ id: 8 }]] : [[{ count: sql.includes('sales_order_items') ? 1 : 0 }]]);
    await expect(deleteMaterial(8)).rejects.toThrow('销售订单');
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(softDelete).not.toHaveBeenCalled();
  });
  test('department detail returns the same active-user count contract as its list', async () => {
    pool.execute.mockResolvedValueOnce([[{ id: 8, user_count: 3, parent_name: '总部' }]]);
    expect(await systemModel.getDepartmentById(8)).toEqual(expect.objectContaining({ id: 8, user_count: 3, parent_name: '总部' }));
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toMatch(/COUNT\(DISTINCT eu.id\).*eu.department_id = d.id AND eu.status = 1/);
    expect(sql).toContain('LEFT JOIN departments p');
    expect(params).toEqual([8]);
  });
});
