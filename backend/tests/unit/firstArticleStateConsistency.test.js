jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
const QualityInspection = require('../../src/models/qualityInspection');

const current = (overrides = {}) => ({
  id: 7, inspection_type: 'first_article', status: 'pending', quantity: 1,
  is_full_inspection: 1, is_aql: 0, sample_quantity: 1,
  first_article_result: 'pending', production_can_continue: 0, ...overrides,
});
const connectionFor = inspection => ({
  query: jest.fn(async sql => {
    if (sql.includes('FROM quality_inspections')) return [[inspection]];
    if (sql.includes('FROM quality_inspection_items')) return [[{ id: 8, item_name: '外观', type: 'visual', standard: '无损伤', result: 'passed', actual_value: '完好' }]];
    return [[]];
  }),
  execute: jest.fn(async () => [{ affectedRows: 1 }]),
});

test('generic first article completion keeps the visible result and release status consistent', async () => {
  const connection = connectionFor(current());
  const result = await QualityInspection.updateInspection(7, {
    status: 'passed', qualified_quantity: 1, unqualified_quantity: 0,
  }, connection);
  expect(result).toMatchObject({ status: 'passed', first_article_result: 'passed', production_can_continue: 1 });
  const [sql, values] = connection.execute.mock.calls.find(([query]) => query.includes('UPDATE quality_inspections'));
  const fields = [...sql.matchAll(/(\w+) = \?/g)].map(match => match[1]);
  const written = Object.fromEntries(fields.map((field, index) => [field, values[index]]));
  expect(written).toMatchObject({ status: 'passed', first_article_result: 'passed', production_can_continue: 1 });
});

test.each([
  { status: 'pending', first_article_result: 'passed' },
  { status: 'failed', production_can_continue: 1 },
  { status: 'partial', production_can_continue: 1 },
])('rejects contradictory first article result or an unaudited conditional release: %j', async data => {
  const connection = connectionFor(current());
  await expect(QualityInspection.updateInspection(7, data, connection)).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  expect(connection.execute).not.toHaveBeenCalled();
});

test('inspection detail includes the actual patrol count used to enable judging', async () => {
  const db = require('../../src/config/db');
  const connection = connectionFor(current({ inspection_type: 'process', punch_count: 2 }));
  connection.release = jest.fn();
  db.pool.getConnection.mockResolvedValue(connection);
  const detail = await QualityInspection.getInspectionById(7);
  expect(detail.punch_count).toBe(2);
  expect(connection.query.mock.calls[0][0]).toContain('FROM process_inspection_punch_records');
});
