/**
 * 全局数据年度作用域中间件与日期范围辅助工具
 *
 * 设计目标：
 * 1. 客户端（电脑端/手机端）默认在请求头携带 X-Data-Year（默认当年，如 2026；支持切换往年或 all）。
 * 2. 仅对显式白名单内的「业务单据/流水/统计/日志」GET 接口生效，绝不影响：
 *    - 主数据档案（物料、BOM、客户、供应商、员工、用户、科目、设备台账等）
 *    - 存量状态（实时库存、批次余额、低库存预警）
 *    - 单据详情（/:id）与跨年选择下拉（/options、/unpaid、/overdue、/my/pending 等）
 *    - 未携带 X-Data-Year 的自动化测试、脚本或第三方调用（向后 100% 兼容）
 * 3. 若调用方已在 query 中显式传入日期/期间/年度条件，优先尊重页面显式筛选，绝不覆盖。
 * 4. 所有日期条件均使用 B-Tree 索引友好的范围比较（>= / <= / <），禁止使用 YEAR(col) 函数导致索引失效。
 */

const MIN_DATA_YEAR = 2000;
const MAX_DATA_YEAR = 2100;

const EXPLICIT_TIME_QUERY_KEYS = Object.freeze([
  'startDate',
  'endDate',
  'start_date',
  'end_date',
  'date',
  'dateFrom',
  'dateTo',
  'year',
  'fiscalYear',
  'fiscal_year',
  'budgetYear',
  'budget_year',
  'periodId',
  'period_id',
  'period',
  'month',
  'salaryMonth',
  'salary_month',
  'reportDate',
  'asOfDate',
  'compareDate',
  'allYears',
]);

/**
 * 业务单据/流水/统计白名单（归一化路径：去掉前导 /api 与尾随 /）
 * mode 说明：
 * - 'camel'      -> 注入 startDate / endDate
 * - 'snake'      -> 注入 start_date / end_date
 * - 'both'       -> 同时注入 startDate / endDate 与 start_date / end_date
 * - 'budgetYear' -> 注入 budgetYear / budget_year
 */
const DATA_YEAR_ROUTE_MODES = new Map([
  // ==================== 采购管理 ====================
  ['/purchase/requisitions', 'camel'],
  ['/purchase/orders', 'camel'],
  ['/purchase/orders/statistics', 'camel'],
  ['/purchase/orders-statistics', 'camel'],
  ['/purchase/statistics', 'camel'],
  ['/purchase/receipts', 'camel'],
  ['/purchase/receipts-statistics', 'camel'],
  ['/purchase/receipts/history-items', 'camel'],
  ['/purchase/returns', 'camel'],
  ['/purchase/returns-statistics', 'camel'],
  ['/purchase/outsourced-processings', 'both'],
  ['/purchase/outsourced-receipts', 'both'],

  // ==================== 销售管理 ====================
  ['/sales/quotations', 'camel'],
  ['/sales/quotations/statistics', 'camel'],
  ['/sales/orders', 'camel'],
  ['/sales/orders/statistics', 'camel'],
  ['/sales/outbound', 'camel'],
  ['/sales/outbound/statistics', 'camel'],
  ['/sales/returns', 'camel'],
  ['/sales/exchanges', 'camel'],
  ['/sales/packing-lists', 'both'],
  ['/sales/packing-lists-statistics', 'camel'],
  ['/sales/statistics', 'camel'],
  ['/sales/delivery-stats', 'camel'],
  ['/sales/delivery-stats/overview', 'camel'],

  // ==================== 库存单据与流水（不含实时库存余额 /stock） ====================
  ['/inventory/inbound', 'camel'],
  ['/inventory/inbound/statistics', 'camel'],
  ['/inventory/outbound', 'camel'],
  ['/inventory/transfer', 'both'],
  ['/inventory/transfer/statistics', 'both'],
  ['/inventory/check', 'both'],
  ['/inventory/check/statistics', 'both'],
  ['/inventory/ledger', 'camel'],
  ['/inventory/transactions', 'both'],
  ['/inventory/transactions/stats', 'both'],
  ['/inventory/report', 'both'],
  ['/inventory/movements', 'both'],
  ['/inventory/manual-transactions', 'both'],

  // ==================== 生产管理 ====================
  ['/production/plans', 'both'],
  ['/production/tasks', 'both'],
  ['/production/dashboard/statistics', 'camel'],
  ['/production/reports/summary', 'camel'],
  ['/production/reports/detail', 'camel'],
  ['/production/reports/statistics', 'camel'],

  // ==================== 质量管理 ====================
  ['/quality/inspections/incoming', 'camel'],
  ['/quality/inspections/incoming/stats', 'camel'],
  ['/quality/inspections/process', 'camel'],
  ['/quality/inspections/process/stats', 'camel'],
  ['/quality/process-inspection/punch/list', 'camel'],
  ['/quality/inspections/final', 'camel'],
  ['/quality/inspections/final/stats', 'camel'],
  ['/quality/inspections/first-article', 'camel'],
  ['/quality/inspections/first-article/stats', 'camel'],
  ['/quality/nonconforming-products', 'both'],
  ['/quality/nonconforming-products/statistics', 'both'],
  ['/quality/rework-tasks', 'camel'],
  ['/quality/rework-tasks/statistics', 'camel'],
  ['/quality/scrap-records', 'camel'],
  ['/quality/scrap-records/statistics', 'camel'],
  ['/quality/replacement-orders', 'camel'],
  ['/quality/replacement-orders/statistics', 'camel'],
  ['/quality/eight-d-reports', 'camel'],
  ['/quality/eight-d-reports/statistics', 'camel'],
  ['/quality/statistics/overview', 'camel'],
  ['/quality/statistics/disposition', 'camel'],
  ['/quality/statistics/trend', 'camel'],
  ['/quality/statistics/supplier', 'camel'],
  ['/quality/statistics/material', 'camel'],
  ['/quality/statistics/cost', 'camel'],

  // ==================== 财务单据与流水（不含科目/资产台账/未付待选列表） ====================
  ['/finance/entries', 'both'],
  ['/finance/ap/invoices', 'both'],
  ['/finance/ap/payments', 'both'],
  ['/finance/ap/payment-approvals', 'both'],
  ['/finance/ar/invoices', 'both'],
  ['/finance/ar/receipts', 'both'],
  ['/finance/expenses', 'camel'],
  ['/finance/expenses/stats', 'camel'],
  ['/finance/bank-transactions', 'camel'],
  ['/finance/cash-transactions', 'camel'],
  ['/finance/cash-transactions/stats', 'camel'],
  ['/finance/tax/invoices', 'both'],
  ['/finance/tax/returns', 'both'],
  ['/finance/inventory-postings', 'camel'],
  ['/finance/budgets', 'budgetYear'],
  ['/finance/reports/dashboard', 'camel'],
  ['/finance/reports/ratio-analysis', 'camel'],
  ['/finance/reports/trend-analysis', 'camel'],
  ['/finance/ap/settlement-dashboard', 'camel'],
  ['/finance/ar/settlement-dashboard', 'camel'],
  ['/finance/profitability/summary', 'camel'],
  ['/finance/profitability/products', 'camel'],
  ['/finance/profitability/customers', 'camel'],
  ['/finance/profitability/trend', 'camel'],
  ['/finance/cost-ledger', 'camel'],
  ['/finance/cost-ledger/summary/product', 'camel'],
  ['/finance/cost-ledger/summary/cost_center', 'camel'],
  ['/finance/cost-ledger/summary/month', 'camel'],
  ['/finance/cost-ledger/summary/task', 'camel'],
  ['/finance/cost-ledger/trend', 'camel'],
  ['/finance/cost-centers/report', 'camel'],
  ['/finance/cost-centers/efficiency-variance', 'camel'],
  ['/finance/cost/trend', 'camel'],
  ['/finance/cost/statistics', 'camel'],
  ['/finance/cost/composition', 'camel'],
  ['/finance/automation/history', 'camel'],
  ['/finance/gl/trial-balance', 'camel'],

  // ==================== 人事与系统操作日志 ====================
  ['/hr/leave', 'camel'],
  ['/hr/overtime', 'camel'],
  ['/hr/attendance', 'camel'],
  ['/hr/salary', 'camel'],
  ['/user-activities', 'camel'],
  ['/user-activities/statistics', 'camel'],
  ['/system/logs', 'camel'],
]);

function parseDataYear(raw) {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim().toLowerCase();
  if (!text || text === 'all') return null;
  if (!/^\d{4}$/.test(text)) return null;
  const year = Number.parseInt(text, 10);
  if (!Number.isInteger(year) || year < MIN_DATA_YEAR || year > MAX_DATA_YEAR) {
    return null;
  }
  return year;
}

function buildDataYearBounds(year) {
  const safeYear = parseDataYear(year);
  if (!safeYear) return null;
  return Object.freeze({
    year: safeYear,
    startDate: `${safeYear}-01-01`,
    endDate: `${safeYear}-12-31`,
    nextYearStart: `${safeYear + 1}-01-01`,
    startDateTime: `${safeYear}-01-01 00:00:00`,
    endDateTime: `${safeYear + 1}-01-01 00:00:00`,
    startMonth: `${safeYear}-01`,
    endMonth: `${safeYear}-12`,
  });
}

function normalizeScopePath(rawPath) {
  const pathOnly = String(rawPath || '').split('?')[0];
  let normalized = pathOnly.replace(/\/{2,}/g, '/');
  if (normalized.startsWith('/api/')) {
    normalized = normalized.slice(4);
  } else if (normalized === '/api') {
    normalized = '/';
  }
  if (normalized.length > 1 && normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

function hasExplicitTimeFilter(query = {}) {
  if (!query || typeof query !== 'object') return false;
  return EXPLICIT_TIME_QUERY_KEYS.some((key) => {
    const val = query[key];
    return val !== undefined && val !== null && String(val).trim() !== '';
  });
}

function isValidIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/**
 * 构建索引友好的日期范围 SQL 片段
 * - DATE 列：col >= ? AND col <= ?
 * - DATETIME/TIMESTAMP 列：col >= ? AND col < DATE_ADD(?, INTERVAL 1 DAY)
 */
function buildDateRangeSql(column, startDate, endDate, { isDateTime = false } = {}) {
  const clauses = [];
  const params = [];
  const start = typeof startDate === 'string' ? startDate.trim() : '';
  const end = typeof endDate === 'string' ? endDate.trim() : '';

  if (start) {
    clauses.push(`${column} >= ?`);
    params.push(isDateTime && isValidIsoDate(start) ? `${start} 00:00:00` : start);
  }
  if (end) {
    if (isDateTime && isValidIsoDate(end)) {
      clauses.push(`${column} < DATE_ADD(?, INTERVAL 1 DAY)`);
      params.push(end);
    } else {
      clauses.push(`${column} <= ?`);
      params.push(end);
    }
  }

  return {
    sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '',
    params,
  };
}

function dataYearScopeMiddleware(req, res, next) {
  const rawHeader = req.headers?.['x-data-year'];
  const rawQuery = req.query?.dataYear;
  const rawValue = rawQuery !== undefined && rawQuery !== '' ? rawQuery : rawHeader;
  const bounds = buildDataYearBounds(rawValue);

  req.dataYear = bounds;
  req.dataYearApplied = false;

  if (req.method !== 'GET' || !bounds) {
    return next();
  }

  const normalizedPath = normalizeScopePath(req.path || req.originalUrl);
  const mode = DATA_YEAR_ROUTE_MODES.get(normalizedPath);
  if (!mode || hasExplicitTimeFilter(req.query)) {
    return next();
  }

  req.query = req.query || {};
  if (mode === 'camel') {
    req.query.startDate = bounds.startDate;
    req.query.endDate = bounds.endDate;
  } else if (mode === 'snake') {
    req.query.start_date = bounds.startDate;
    req.query.end_date = bounds.endDate;
  } else if (mode === 'both') {
    req.query.startDate = bounds.startDate;
    req.query.endDate = bounds.endDate;
    req.query.start_date = bounds.startDate;
    req.query.end_date = bounds.endDate;
  } else if (mode === 'budgetYear') {
    req.query.budgetYear = String(bounds.year);
    req.query.budget_year = String(bounds.year);
  }

  req.dataYearApplied = true;
  res.setHeader('X-Applied-Data-Year', String(bounds.year));
  return next();
}

module.exports = {
  MIN_DATA_YEAR,
  MAX_DATA_YEAR,
  EXPLICIT_TIME_QUERY_KEYS,
  DATA_YEAR_ROUTE_MODES,
  parseDataYear,
  buildDataYearBounds,
  normalizeScopePath,
  hasExplicitTimeFilter,
  buildDateRangeSql,
  dataYearScopeMiddleware,
};
