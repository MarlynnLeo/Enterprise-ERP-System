const { normalizeId, safeParseId } = require('../../src/utils/safeParseId');

describe('request ID normalization', () => {
  test.each([
    [1, 1],
    ['7', 7],
    [' 007 ', 7],
    ['8e1', 80],
    [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  ])('uses the complete value %p as ID %p', (value, expected) => {
    expect(normalizeId(value)).toBe(expected);
    expect(safeParseId(value)).toBe(expected);
  });

  test.each([
    '8junk',
    '1.9',
    1.9,
    '1e-1',
    Number.MAX_SAFE_INTEGER + 1,
    '9007199254740993',
    Infinity,
    NaN,
    0,
    -1,
    '',
    ' ',
    null,
    undefined,
    true,
    [7],
    { valueOf: () => 7 },
  ])('rejects invalid ID %p without truncating it', (value) => {
    expect(normalizeId(value)).toBeNull();
    expect(() => safeParseId(value, '生产任务')).toThrow(
      expect.objectContaining({
        message: '生产任务参数无效',
        statusCode: 400,
        code: 'VALIDATION_ERROR',
      })
    );
  });
});
