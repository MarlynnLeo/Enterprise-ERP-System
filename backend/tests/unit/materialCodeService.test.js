jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
const { pool } = require('../../src/config/db');
const { getNextSequence, nextCategoryCode } = require('../../src/services/materialCodeService');

beforeEach(() => jest.resetAllMocks());

test('category sequence uses all owned codes, ignores nonnumeric suffixes and never writes', async () => {
  pool.query.mockResolvedValueOnce([
    [{ code: '100302ABC' }, { code: '100302005' }, { code: '100302003' }],
  ]);
  expect(await getNextSequence('100302')).toBe(6);
  expect(pool.query).toHaveBeenCalledWith(expect.not.stringContaining('deleted_at'), [
    '100302%',
    9,
  ]);
  expect(pool.query.mock.calls.every(([sql]) => /^SELECT/i.test(sql))).toBe(true);
});

test.each([null, {}, '', 'A%', 'A_', 'A\\', 'A'.repeat(48)])(
  'invalid code prefixes fail before SQL: %p',
  async (prefix) => {
    await expect(getNextSequence(prefix)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(pool.query).not.toHaveBeenCalled();
  }
);

test('exhausted category numbers fail explicitly instead of wrapping or repeating the first four-digit code', async () => {
  pool.query.mockResolvedValueOnce([[{ code: '100302999' }]]);
  await expect(getNextSequence('100302')).rejects.toMatchObject({
    code: 'MATERIAL_CODE_EXHAUSTED',
  });
});

test('allocation uses the caller transaction and locks the category and current code range', async () => {
  const connection = {
    query: jest
      .fn()
      .mockResolvedValueOnce([[{ id: 126, code: '100302' }]])
      .mockResolvedValueOnce([[{ code: '100302004' }]]),
  };
  expect(await nextCategoryCode(126, '100302', connection)).toBe('100302005');
  expect(connection.query.mock.calls.every(([sql]) => sql.includes('FOR UPDATE'))).toBe(true);
  expect(pool.query).not.toHaveBeenCalled();
});

test('a changed category cannot allocate from the preview prefix or a shared pool', async () => {
  const connection = { query: jest.fn().mockResolvedValueOnce([[{ id: 126, code: '100303' }]]) };
  await expect(nextCategoryCode(126, '100302', connection)).rejects.toMatchObject({
    code: 'OPERATION_TARGET_CHANGED',
  });
  expect(connection.query).toHaveBeenCalledTimes(1);
  await expect(nextCategoryCode(126, '100302', pool)).rejects.toThrow('事务');
});
