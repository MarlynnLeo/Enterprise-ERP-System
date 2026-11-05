import { formatAmount } from '@/utils/format';

const AMOUNT_FIELDS = Object.freeze([
  'totalAmount',
  'currentAmount',
  'within30Days',
  'within60Days',
  'within90Days',
  'over90Days',
]);
const OVERDUE_FIELDS = AMOUNT_FIELDS.slice(2);

function amount(value) {
  if (value === undefined || value === null || value === '') return 0;
  const number = ['number', 'string'].includes(typeof value) ? Number(value) : NaN;
  if (!Number.isFinite(number)) throw new Error('账龄报表包含无效金额');
  return number;
}

// MySQL DECIMAL values can arrive as strings. Normalize them once before any
// table, chart, export or print calculation uses the report.
export function normalizeAgingRows(rows) {
  return rows.map((row) => ({
    ...row,
    ...Object.fromEntries(AMOUNT_FIELDS.map((field) => [field, amount(row[field])])),
  }));
}

export function getAgingTotals(rows) {
  return Object.fromEntries(
    AMOUNT_FIELDS.map((field) => [
      field,
      rows.reduce((total, row) => total + amount(row[field]), 0),
    ])
  );
}

export const getOverdueAmount = (row) =>
  OVERDUE_FIELDS.reduce((total, field) => total + amount(row[field]), 0);

export function calculateOverduePercentage(row) {
  const total = amount(row.totalAmount);
  return `${(total === 0 ? 0 : (getOverdueAmount(row) / total) * 100).toFixed(2)}%`;
}

export function getAgingSummaries({ columns, data }) {
  const totals = getAgingTotals(data);
  return columns.map((column, index) => {
    if (index === 0) return '总计';
    if (!data.length) return '';
    if (AMOUNT_FIELDS.includes(column.property)) return formatAmount(totals[column.property]);
    if (column.property === 'overduePercentage') return calculateOverduePercentage(totals);
    return '';
  });
}
