jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/utils/softDelete', () => ({ softDelete: jest.fn() }));

describe.each([
  ['legacy enum', { data_type: 'enum', column_type: "enum('active','inactive')" }, 'active', 'inactive'],
  ['baseline tinyint', { data_type: 'tinyint', column_type: 'tinyint' }, 1, 0],
])('customer enabled status with %s storage', (_name, column, active, inactive) => {
  let pool, customerService;
  beforeEach(() => {
    jest.resetModules();
    ({ pool } = require('../../src/config/db'));
    pool.execute.mockResolvedValue([[column]]);
    customerService = require('../../src/services/customerService');
    pool.getConnection.mockResolvedValue({
      beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), destroy: jest.fn(),
      query: jest.fn((sql, params) => sql.includes('GET_LOCK') ? Promise.resolve([[{ acquired: 1 }]]) : sql.includes('RELEASE_LOCK') ? Promise.resolve([[{ released: 1 }]]) : pool.query(sql, params)),
    });
  });

  it.each(['active', '1', 1, true])('queries enabled input %s using the actual column contract', async status => {
    pool.query.mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([[{ id: 4, status: active }]]);
    const result = await customerService.getAllCustomers(1, 10, { status });
    expect(pool.query.mock.calls.map(call => call[1])).toEqual([[active], [active]]);
    expect(result.items).toEqual([{ id: 4, status: 1 }]);
  });

  it.each(['inactive', '0', 0, false])('queries disabled input %s without relying on enum index 0', async status => {
    pool.query.mockResolvedValueOnce([[{ total: 1 }]]).mockResolvedValueOnce([[{ id: 4, status: inactive }]]);
    const result = await customerService.getAllCustomers(1, 10, { status });
    expect(pool.query.mock.calls.map(call => call[1])).toEqual([[inactive], [inactive]]);
    expect(result.items).toEqual([{ id: 4, status: 0 }]);
  });

  it.each([['active', 1], ['inactive', 0], [1, 1], [0, 0], ['1', 1], ['0', 0]])('creates status %s and returns numeric status %s', async (status, expected) => {
    const stored = expected ? active : inactive;
    pool.query.mockResolvedValueOnce([{ insertId: 4 }]).mockResolvedValueOnce([[{ id: 4, status: stored }]]);
    const result = await customerService.createCustomer({ code: 'CUSTOMER-4', name: 'Test customer', status });
    expect(pool.query.mock.calls[0][1][7]).toBe(stored);
    expect(result.status).toBe(expected);
  });

  it('defaults a new customer to enabled in both schemas', async () => {
    pool.query.mockResolvedValueOnce([{ insertId: 4 }]).mockResolvedValueOnce([[{ id: 4, status: active }]]);
    expect(await customerService.createCustomer({ code: 'CUSTOMER-4', name: 'Test customer' })).toEqual({ id: 4, status: 1 });
    expect(pool.query.mock.calls[0][1][7]).toBe(active);
  });

  it.each([['active', 1], ['inactive', 0]])('updates %s without changing other customer fields', async (status, expected) => {
    const stored = expected ? active : inactive;
    pool.query.mockResolvedValueOnce([[{ id: 4, status: active }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ id: 4, status: stored }]]);
    expect((await customerService.updateCustomer(4, { status })).status).toBe(expected);
    expect(pool.query.mock.calls[1][1]).toEqual([stored, 4]);
  });

  it('normalizes detail and unchanged update responses to numeric status', async () => {
    pool.query.mockResolvedValue([[{ id: 4, status: inactive }]]);
    expect(await customerService.getCustomerById(4)).toEqual({ id: 4, status: 0 });
    expect(await customerService.updateCustomer(4, {})).toEqual({ id: 4, status: 0 });
  });

  it('counts active and inactive records using their actual persisted values', async () => {
    pool.query.mockResolvedValueOnce([[{ total: 2, active: 1, inactive: 1 }]]);
    expect(await customerService.getCustomerStats()).toEqual({ total: 2, active: 1, inactive: 1 });
    expect(pool.query.mock.calls[0][1]).toEqual([active, inactive]);
  });

  it('shares one metadata lookup across concurrent requests', async () => {
    pool.query.mockResolvedValue([[{ total: 1, active: 1, inactive: 0 }]]);
    await Promise.all([customerService.getCustomerStats(), customerService.getCustomerStats()]);
    expect(pool.execute).toHaveBeenCalledTimes(1);
  });

  it('retries metadata after a transient failure without caching the rejection', async () => {
    pool.execute.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValueOnce([[column]]);
    await expect(customerService.getCustomerStats()).rejects.toThrow('connection reset');
    pool.query.mockResolvedValueOnce([[{ total: 1, active: 1, inactive: 0 }]]);
    await expect(customerService.getCustomerStats()).resolves.toHaveProperty('active', 1);
    expect(pool.execute).toHaveBeenCalledTimes(2);
  });

  it('rejects unknown storage definitions before writing customer records', async () => {
    pool.execute.mockResolvedValue([[{ data_type: 'enum', column_type: "enum('open','closed')" }]]);
    await expect(customerService.createCustomer({ name: 'Unknown schema' })).rejects.toThrow('客户状态字段类型不受支持');
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
});
