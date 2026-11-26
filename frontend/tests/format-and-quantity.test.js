import { describe, expect, test, vi } from 'vitest';
import { formatAmount, formatDate, formatDisplayDate, formatNumber, formatNumberRaw, maskBankAccount } from '@/utils/format';
import { formatCurrency } from '@/utils/helpers/formatters';
import { formatDate as formatHelperDate, getTimeRange } from '@/utils/helpers/dateUtils';
import {
  calculatePurchaseRequestQuantity,
  compareQuantities,
  parseQuantity
} from '@/utils/helpers/quantity';

describe('financial and quantity formatting', () => {
  test('formats monetary values without losing precision and preserves masked price ***', () => {
    expect(formatAmount('1234567.8')).toBe('1,234,567.80');
    expect(formatNumberRaw('1234.5')).toBe('1,234.50');
    expect(formatNumber('12345.67')).toBe('1.23万');
    expect(formatNumber('370.5')).toBe('370.50');
    expect(formatAmount(null)).toBe('-');
    expect(formatAmount('***')).toBe('***');
    expect(formatNumber('***')).toBe('***');
    expect(formatCurrency('***')).toBe('***');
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
    expect(compareQuantities(0, 0.004, '<')).toBe(true);
    expect(compareQuantities(0.3, 0.1 + 0.2, '<')).toBe(false);
    expect(compareQuantities(0.6000000000000001, 0.6, '==')).toBe(true);
  });

  test('computes purchase request quantities without floating-point drift and within 2 decimals', () => {
    expect(calculatePurchaseRequestQuantity({ requiredQty: 9390.6, stockQty: 6501, minStock: 0 })).toBe(2889.6);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 339.66, stockQty: 300, minStock: 0 })).toBe(39.66);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 1.2, stockQty: 1.1, minStock: 1.3 })).toBe(0.2);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 10, stockQty: 8.12, minStock: 10.3 })).toBe(2.18);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 0.083333, stockQty: 0, minStock: 0 })).toBe(0.09);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 0.004, stockQty: 0, minStock: 0 })).toBe(0.01);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 0.6000000000000001, stockQty: 0.6, minStock: 0 })).toBe(0);
    expect(calculatePurchaseRequestQuantity({ requiredQty: 99999999.99, stockQty: 0, minStock: 0 })).toBe(99999999.99);
  });

  test('parses YYYY-MM-DD in local calendar time and starts natural week on Monday even on Sunday', () => {
    expect(formatHelperDate('2026-11-05')).toBe('2026-11-05');
    expect(formatHelperDate('2026-02-29')).toBe('-');
    vi.useFakeTimers();
    try {
      // 2026-11-08 is a Sunday
      vi.setSystemTime(new Date(2026, 10, 8, 15, 30, 0));
      const { start, end } = getTimeRange('week');
      expect(formatHelperDate(start)).toBe('2026-11-02');
      expect(formatHelperDate(end)).toBe('2026-11-08');
    } finally {
      vi.useRealTimers();
    }
  });
});
