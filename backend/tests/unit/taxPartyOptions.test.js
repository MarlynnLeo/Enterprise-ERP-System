jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
const { pool } = require('../../src/config/db');
const { getPartyOptions } = require('../../src/controllers/business/finance/taxPartyOptionsController');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
beforeEach(() => jest.clearAllMocks());

test.each([['进项', 'suppliers'], ['销项', 'customers']])('%s searches active %s with bound keyword and stable pagination', async (invoiceType, table) => {
  pool.query.mockResolvedValueOnce([[{ total: 23 }]]).mockResolvedValueOnce([[{
    id: 3, code: 'P-3', name: '往来单位', bank_number: 'private', contact_phone: 'private', credit_limit: 999,
  }]]);
  const res = response();
  await getPartyOptions({ query: { invoiceType, keyword: "A' OR 1=1", page: '2', limit: '10' } }, res);
  expect(pool.query).toHaveBeenNthCalledWith(2,
    expect.stringContaining(`FROM ${table} WHERE deleted_at IS NULL AND status = 1`), ["%A' OR 1=1%", "%A' OR 1=1%"]);
  expect(pool.query.mock.calls[1][0]).toContain('LIMIT 10 OFFSET 10');
  expect(res.json.mock.calls[0][0].data.list).toEqual([{ id: 3, code: 'P-3', name: '往来单位', taxNumber: null }]);
  expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain('private');
});
test.each([{ invoiceType: 'invalid' }, { invoiceType: ['进项'] }, { invoiceType: '进项', keyword: {} }])('rejects invalid options %j before DB access', async query => {
  const res = response();
  await getPartyOptions({ query }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(pool.query).not.toHaveBeenCalled();
});
test('lookup failure returns an error so the form can retry', async () => {
  pool.query.mockRejectedValueOnce(new Error('offline'));
  const res = response();
  await getPartyOptions({ query: { invoiceType: '销项' } }, res);
  expect(res.status).toHaveBeenCalledWith(500);
});
