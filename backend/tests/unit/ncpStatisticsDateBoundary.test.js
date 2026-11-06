let mockSandbox;
jest.mock('../../src/config/db', () => ({
  pool: {
    query: (...args) => mockSandbox.pool.query(...args),
    execute: (...args) => mockSandbox.pool.execute(...args),
    getConnection: jest.fn(() => { throw new Error('Statistics must remain read-only'); }),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({}));
jest.mock('../../src/utils/softDelete', () => ({ softDelete: jest.fn() }));
jest.mock('../../src/utils/userUtils', () => ({ resolveActorLabel: jest.fn() }));

const { createAiOtherBusinessSandbox } = require('../helpers/aiOtherBusinessSandbox');
const NonconformingProduct = require('../../src/models/nonconformingProduct');

// The expected record IDs are explicit below so date filtering is checked by
// actual SQL, independently of any JS implementation of date comparisons.
const fixtureRows = [
  { id: 2501, created_at: '2026-11-04 23:59:59', status: 'pending', disposition: 'return', quantity: 1, handling_cost: 10 },
  { id: 2502, created_at: '2026-11-05 00:00:00', status: 'pending', disposition: 'rework', quantity: 2, handling_cost: 20 },
  { id: 2503, created_at: '2026-11-05 12:00:00', status: 'processing', disposition: 'scrap', quantity: 3, handling_cost: 30 },
  { id: 2504, created_at: '2026-11-05 23:59:59', status: 'completed', disposition: 'return', quantity: 4, handling_cost: 40 },
  { id: 2505, created_at: '2026-11-06 00:00:00', status: 'closed', disposition: 'scrap', quantity: 5, handling_cost: 50 },
  { id: 2506, created_at: '2026-11-06 12:00:00', status: 'pending', disposition: 'rework', quantity: 6, handling_cost: 60 },
  { id: 2507, created_at: '2026-11-06 23:59:59.999999', status: 'processing', disposition: 'return', quantity: 7, handling_cost: 70 },
  { id: 2508, created_at: '2026-11-07 00:00:00', status: 'completed', disposition: 'rework', quantity: 8, handling_cost: 80 },
  { id: 2509, created_at: '2026-11-06 23:59:59', status: 'pending', disposition: 'scrap', quantity: 99, handling_cost: 990, deleted_at: '2026-11-07 10:00:00' },
];

function insertRows(rows) {
  const statement = mockSandbox.database.prepare(
    'INSERT INTO nonconforming_products (id,ncp_no,created_at,status,disposition,quantity,handling_cost,deleted_at) VALUES (?,?,?,?,?,?,?,?)'
  );
  for (const row of rows) statement.run(
    row.id, 'NCP-DATE-' + row.id, row.created_at, row.status, row.disposition,
    row.quantity, row.handling_cost, row.deleted_at || null
  );
}

function expectedStatistics(ids) {
  const rows = fixtureRows.filter((row) => ids.includes(row.id));
  const count = (field, value) => rows.length ? rows.filter((row) => row[field] === value).length : null;
  return {
    total: rows.length,
    pending_count: count('status', 'pending'),
    processing_count: count('status', 'processing'),
    completed_count: count('status', 'completed'),
    closed_count: count('status', 'closed'),
    return_count: count('disposition', 'return'),
    rework_count: count('disposition', 'rework'),
    scrap_count: count('disposition', 'scrap'),
    total_quantity: rows.length ? rows.reduce((sum, row) => sum + row.quantity, 0) : null,
    total_cost: rows.length ? rows.reduce((sum, row) => sum + row.handling_cost, 0) : null,
  };
}

beforeEach(() => {
  mockSandbox = createAiOtherBusinessSandbox();
  const columns = mockSandbox.database.prepare('PRAGMA table_info(nonconforming_products)').all();
  if (!columns.some((column) => column.name === 'handling_cost')) {
    mockSandbox.database.exec('ALTER TABLE nonconforming_products ADD COLUMN handling_cost REAL');
  }
  mockSandbox.database.exec('DELETE FROM nonconforming_products');
  insertRows(fixtureRows);
});

afterEach(async () => {
  await mockSandbox.close();
});

test.each([
  ['no dates', {}, [2501, 2502, 2503, 2504, 2505, 2506, 2507, 2508]],
  ['start date only', { startDate: '2026-11-06' }, [2505, 2506, 2507, 2508]],
  ['end date only', { endDate: '2026-11-05' }, [2501, 2502, 2503, 2504]],
  ['both dates', { startDate: '2026-11-05', endDate: '2026-11-06' }, [2502, 2503, 2504, 2505, 2506, 2507]],
  ['same start and end day', { startDate: '2026-11-06', endDate: '2026-11-06' }, [2505, 2506, 2507]],
  ['end date includes final-day fractions', { endDate: '2026-11-06' }, [2501, 2502, 2503, 2504, 2505, 2506, 2507]],
  ['next day begins at midnight', { startDate: '2026-11-07', endDate: '2026-11-07' }, [2508]],
  ['no matching records', { startDate: '2026-11-08' }, []],
])('NCP statistics aggregates the correct dates and quantities: %s', async (_name, params, ids) => {
  const before = mockSandbox.snapshot();
  const result = await NonconformingProduct.getStatistics(params);
  expect(result).toEqual(expectedStatistics(ids));
  expect(mockSandbox.snapshot()).toEqual(before);
});

test('23:59 and fractional seconds remain in the end day, next-day midnight and deleted rows stay out', async () => {
  mockSandbox.database.exec('DELETE FROM nonconforming_products');
  insertRows([
    { id: 2601, created_at: '2026-11-06 23:59:00', status: 'pending', disposition: 'return', quantity: 10, handling_cost: 1000 },
    { id: 2602, created_at: '2026-11-06 23:59:59.999999', status: 'completed', disposition: 'rework', quantity: 20, handling_cost: 2000 },
    { id: 2603, created_at: '2026-11-07 00:00:00', status: 'processing', disposition: 'scrap', quantity: 40, handling_cost: 4000 },
    { id: 2604, created_at: '2026-11-06 23:59:59', status: 'closed', disposition: 'scrap', quantity: 80, handling_cost: 8000, deleted_at: '2026-11-07 01:00:00' },
  ]);
  const before = mockSandbox.snapshot();
  const result = await NonconformingProduct.getStatistics({ endDate: '2026-11-06' });
  expect(result).toEqual({
    total: 2, pending_count: 1, processing_count: 0, completed_count: 1, closed_count: 0,
    return_count: 1, rework_count: 1, scrap_count: 0, total_quantity: 30, total_cost: 3000,
  });
  expect(mockSandbox.snapshot()).toEqual(before);
});

test.each([
  [{ startDate: '2026-11-06' }, [2505, 2506, 2507, 2508]],
  [{ endDate: '2026-11-05' }, [2501, 2502, 2503, 2504]],
  [{ startDate: '2026-11-05', endDate: '2026-11-06' }, [2502, 2503, 2504, 2505, 2506, 2507]],
])('statistics and the actual list share the same date range: %j', async (params, ids) => {
  const before = mockSandbox.snapshot();
  const statistics = await NonconformingProduct.getStatistics(params);
  const list = await NonconformingProduct.getList({ ...params, pageSize: 100 });
  expect(list.items.map((row) => row.id).sort((left, right) => left - right)).toEqual(ids);
  expect(list.total).toBe(ids.length);
  expect(statistics.total).toBe(list.total);
  expect(statistics.total_quantity).toBe(list.items.reduce((sum, row) => sum + row.quantity, 0));
  expect(statistics.total_cost).toBe(list.items.reduce((sum, row) => sum + row.handling_cost, 0));
  expect(mockSandbox.snapshot()).toEqual(before);
});
