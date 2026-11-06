jest.mock('../../src/config/db', () => ({ getConnection: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const controller = require('../../src/controllers/business/finance/pricingController');

let database;
beforeEach(() => {
  database = new DatabaseSync(':memory:');
  database.function('CURDATE', () => '2026-10-25');
  database.exec(`
    CREATE TABLE materials(id INTEGER PRIMARY KEY,code TEXT,name TEXT,specs TEXT,price NUMERIC,cost_price NUMERIC,deleted_at TEXT,status INTEGER DEFAULT 1);
    CREATE TABLE product_pricing(id INTEGER PRIMARY KEY,product_id INTEGER,is_active INTEGER,cost_price NUMERIC,suggested_price NUMERIC,profit_margin NUMERIC,effective_date TEXT,created_at TEXT,created_by INTEGER);
    CREATE TABLE users(id INTEGER,real_name TEXT,username TEXT);
    CREATE TABLE standard_costs(id INTEGER,material_id INTEGER,standard_price NUMERIC,is_active INTEGER,effective_date TEXT,expiry_date TEXT);
    CREATE TABLE bom_masters(id INTEGER,product_id INTEGER,status INTEGER,deleted_at TEXT,approved_by INTEGER,version INTEGER,
      approved_at TEXT,remark TEXT,created_at TEXT,created_by TEXT,updated_at TEXT,updated_by TEXT,attachment TEXT);
    CREATE TABLE product_pricing_strategies(pricing_id INTEGER,field_id INTEGER,field_value NUMERIC);
    CREATE TABLE pricing_strategy_fields(id INTEGER,field_name TEXT,field_label TEXT,field_type TEXT,unit TEXT,sort_order INTEGER);
    INSERT INTO materials(id,code,name,specs,price,cost_price,deleted_at) VALUES(1,'A','unchanged','',200,100,NULL),(2,'B','changed first','',200,120,NULL),
      (3,'C','unchanged second','',200,100,NULL),(4,'D','changed second','',200,110,NULL),
      (5,'E','deleted changed','',200,140,'2026-10-01');
    INSERT INTO product_pricing(id,product_id,is_active,cost_price,suggested_price,profit_margin)
      SELECT id,id,1,100,200,100 FROM materials;
  `);
  db.getConnection.mockResolvedValue({
    query: async (sql, params = []) => {
      let index = 0;
      const values = [];
      const statement = sql.replace(/\?/g, () => {
        const value = params[index++];
        if (Array.isArray(value)) {
          values.push(...value);
          return value.map(() => '?').join(',');
        }
        values.push(value);
        return '?';
      });
      return [database.prepare(statement).all(...values)];
    },
    release: jest.fn(),
  });
});
afterEach(() => database.close());
async function list(query = {}) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.getPricingList({ query }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.json.mock.calls[0][0].data;
}

test('cost variance is filtered over all records before paging and keeps the complete total', async () => {
  const first = await list({
    filterType: 'cost_variance',
    page: 1,
    pageSize: 1,
    costVarianceThreshold: 5,
  });
  const second = await list({
    filterType: 'cost_variance',
    page: 2,
    pageSize: 1,
    costVarianceThreshold: 5,
  });
  const beyond = await list({
    filterType: 'cost_variance',
    page: 3,
    pageSize: 1,
    costVarianceThreshold: 5,
  });
  expect(first.list.map((row) => row.productId)).toEqual([2]);
  expect(second.list.map((row) => row.productId)).toEqual([4]);
  expect(beyond.list).toEqual([]);
  expect([first.total, second.total, beyond.total]).toEqual([2, 2, 2]);
});
test('list uses purchase cost without a BOM, and soft-deleted products stay excluded', async () => {
  const result = await list();
  expect(result.total).toBe(4);
  expect(result.list.find((row) => row.productId === 2)).toMatchObject({
    latestBomCost: 120,
    costVariancePercent: 20,
  });
  expect(result.list.some((row) => row.productId === 5)).toBe(false);
});
test('the chosen threshold and search constrain the complete cost variance result', async () => {
  const result = await list({
    filterType: 'cost_variance',
    costVarianceThreshold: 15,
    search: 'changed',
  });
  expect(result.total).toBe(1);
  expect(result.list.map((row) => row.productId)).toEqual([2]);
});
