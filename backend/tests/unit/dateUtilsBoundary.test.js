const { toLocalDateString, addDaysToDateString } = require('../../src/utils/dateUtils');

describe('business date boundaries', () => {
  test.each(['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-01', '2026-11-00', '2026-11-31'])('rejects impossible date %s instead of moving it into another period', value => {
    expect(() => toLocalDateString(value)).toThrow(expect.objectContaining({ statusCode: 400, code: 'VALIDATION_ERROR' }));
    expect(() => addDaysToDateString(value, 1)).toThrow();
  });

  test.each(['2024-02-29', '2026-11-04', '0099-11-04'])('preserves the selected date %s', value => {
    expect(toLocalDateString(value)).toBe(value);
  });

  test('advances valid dates across a year boundary and preserves ISO business dates', () => {
    expect(addDaysToDateString('2026-12-31', 1)).toBe('2027-01-01');
    expect(toLocalDateString('2026-11-04T00:00:00.000Z')).toBe('2026-11-04');
  });
});
