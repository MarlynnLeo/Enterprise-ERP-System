const { toLocalDateString } = require('../../utils/dateUtils');

async function getOpenAccountingPeriodId(connection, accountingDate = null) {
  const params = [];
  let sql = 'SELECT id FROM gl_periods WHERE is_closed = false';

  if (accountingDate) {
    sql += ' AND start_date <= ? AND end_date >= ?';
    params.push(accountingDate, accountingDate);
  }

  sql += ' ORDER BY start_date DESC LIMIT 1';

  const [periods] = await connection.execute(sql, params);

  if (periods.length === 0) {
    throw new Error(
      accountingDate
        ? `No open accounting period found for ${accountingDate}`
        : 'No open accounting period found'
    );
  }

  return periods[0].id;
}

function requirePositiveInteger(value, fieldName) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || String(value).trim() !== String(parsed)) {
    throw new Error(`${fieldName} must be a positive integer`);
  }
  return parsed;
}

function normalizeDepreciationMonth(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})(?:-\d{2})?$/);
  if (!match) {
    throw new Error('折旧日期格式不正确，请使用YYYY-MM或YYYY-MM-DD格式');
  }
  return `${match[1]}-${match[2]}`;
}

function toLocalMonthString(value) {
  return toLocalDateString(value).slice(0, 7);
}

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

const DISPOSED_ASSET_STATUSES = new Set([
  '报废',
  '已处置',
  '已出售',
  '已转让',
  '已捐赠',
  'disposed',
  'sold',
  'transferred',
  'donated',
]);

const IMPAIRABLE_ASSET_STATUSES = new Set(['在用', '闲置', 'in_use', 'idle']);

function calculateAssetNetBookValue(asset) {
  const acquisitionCost = Number(asset.acquisition_cost) || 0;
  const accumulatedDepreciation = Number(asset.accumulated_depreciation) || 0;
  const impairmentAmount = Number(asset.impairment_amount) || 0;
  return roundMoney(Math.max(0, acquisitionCost - accumulatedDepreciation - impairmentAmount));
}

function isDisposedAsset(asset) {
  return DISPOSED_ASSET_STATUSES.has(String(asset?.status || '').trim());
}

function ensureAssetApprovedForFinanceAction(asset, actionName) {
  if (asset.audit_status !== 'approved') {
    throw new Error(`${actionName}失败：资产必须先审核通过`);
  }
}

function ensureAssetNotDisposed(asset, actionName) {
  if (isDisposedAsset(asset)) {
    throw new Error(`${actionName}失败：资产已处置，不能重复操作`);
  }
}

function ensureAssetReadyForFinanceAction(asset, actionName) {
  ensureAssetApprovedForFinanceAction(asset, actionName);
  ensureAssetNotDisposed(asset, actionName);
}

function hasPositiveAmount(item) {
  return roundMoney(item.debit_amount) > 0 || roundMoney(item.credit_amount) > 0;
}

module.exports = {
  getOpenAccountingPeriodId,
  requirePositiveInteger,
  normalizeDepreciationMonth,
  toLocalMonthString,
  roundMoney,
  DISPOSED_ASSET_STATUSES,
  IMPAIRABLE_ASSET_STATUSES,
  calculateAssetNetBookValue,
  isDisposedAsset,
  ensureAssetApprovedForFinanceAction,
  ensureAssetNotDisposed,
  ensureAssetReadyForFinanceAction,
  hasPositiveAmount,
};
