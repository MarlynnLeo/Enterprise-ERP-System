import { describe, expect, test } from 'vitest';
import { formatAmount, formatDate, formatDisplayDate, maskBankAccount } from '@/utils/format';
import { compareQuantities, parseQuantity } from '@/utils/helpers/quantity';

describe('financial and quantity formatting', () => {
  test('formats monetary values without losing precision', () => {
    expect(formatAmount('1234567.8')).toBe('1,234,567.80');
    expect(formatAmount(null)).toBe('-');
  });

  test('masks bank accounts and rejects invalid dates', () => {
    expect(maskBankAccount('6222 1234 5678 9012')).toBe('6222********9012');
    expect(formatDate('not-a-date')).toBe('');
  });

  test('preserves calendar dates across browser time zones and rejects invalid days', () => {
    expect(formatDate('2026-11-05')).toBe('2026-11-05');
    expect(formatDate('2024-02-29')).toBe('2024-02-29');
    expect(formatDate('2026-02-29')).toBe('');
    expect(formatDate('2026-02-30')).toBe('');
  });

  test('retains finance display labels and formats actual instants in local time', () => {
    expect(formatDisplayDate(null)).toBe('-');
    expect(formatDisplayDate('not-a-date')).toBe('not-a-date');
    expect(formatDisplayDate('2026-11-05')).toBe('2026-11-05');
    const instant = new Date(2026, 10, 5, 12, 0, 0);
    expect(formatDate(instant)).toBe('2026-11-05');
    expect(formatDate(instant.toISOString())).toBe('2026-11-05');
  });

  test('retains malformed external date values without throwing during display', () => {
    const date = { toString: 'bad' };
    expect(formatDisplayDate(date)).toBe(date);
  });

  test('normalizes quantities and compares decimal values safely', () => {
    expect(parseQuantity('1,234.50')).toBe(1234.5);
    expect(compareQuantities(0.1 + 0.2, 0.3, '==')).toBe(true);
  });
});
