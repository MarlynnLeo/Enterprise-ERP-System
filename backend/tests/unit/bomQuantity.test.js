/* global describe, test, expect, jest */
jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));

const { parseBomQuantity } = require('../../src/utils/bomQuantity');

describe('BOM quantity parsing', () => {
  test.each([0, '0', '0.0000', ' 0.0000 '])(
    'preserves explicit legacy zero %p only when enabled',
    (value) => {
      expect(parseBomQuantity(value)).toBeNull();
      expect(parseBomQuantity(value, { allowZero: false })).toBeNull();
      expect(parseBomQuantity(value, { allowZero: true })).toBe(0);
    }
  );

  test.each([
    [1, 1],
    ['1', 1],
    [0.0001, 0.0001],
    ['2.5000', 2.5],
    [' 3.25 ', 3.25],
    ['1e2', 100],
    [99999999999, 99999999999],
    ['99999999999', 99999999999],
  ])('keeps positive quantity %p as %p', (value, expected) => {
    expect(parseBomQuantity(value)).toBe(expected);
    expect(parseBomQuantity(value, { allowZero: true })).toBe(expected);
  });

  test.each([
    null,
    undefined,
    '',
    ' ',
    '\t\n',
    false,
    true,
    [],
    [0],
    [1],
    {},
    { valueOf: () => 1 },
    -1,
    '-0.0001',
    NaN,
    Infinity,
    -Infinity,
    'NaN',
    'Infinity',
    '2 pieces',
    '1,000',
    100000000000,
    '100000000000',
  ])('rejects invalid quantity %p even when legacy zero is enabled', (value) => {
    expect(parseBomQuantity(value)).toBeNull();
    expect(parseBomQuantity(value, { allowZero: true })).toBeNull();
  });

  test.each(['false', 1, null])('requires a boolean zero compatibility flag: %p', (allowZero) => {
    expect(parseBomQuantity(0, { allowZero })).toBeNull();
  });
});
