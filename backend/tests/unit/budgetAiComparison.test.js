jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn(async () => ({ model: 'mock-config', enabled: true })) }));

const db = require('../../src/config/db');
const AI = require('../../src/services/business/BudgetAIService');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const authorization = { permissions: ['finance:budgets:view', 'finance:price:view'] };
const row = (id, year, amount, options = {}) => ({
  budget_id: id, budget_year: year, budget_name: '年度运营预算', budget_type: '年度预算',
  budget_department_id: id, start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  budget_status: '执行中', approval_status: '已通过', approved_at: `${year}-01-01 09:00:00`,
  account_id: 1, account_code: '6602', account_name: '办公费', budget_amount: String(amount), ...options,
});
const methods = [
  ['generateBudgetRecommendation', [2027, null]], ['detectAnomalies', [1]],
  ['optimizeBudgetAllocation', [1]], ['compareYearlyBudgets', [2025, 2026]],
  ['generateComprehensiveReport', [1]],
];

beforeEach(() => {
  jest.clearAllMocks();
  AI._cache.clear();
  jest.spyOn(AI, 'callAI').mockResolvedValue({ content: JSON.stringify({
    overall_comparison: '根据已审批年度预算和已过账金额对比，保持系统统计口径。',
    key_changes: [], trend_insights: [], recommendations: [],
  }), usage: {}, model: 'mock' });
});

test.each(methods)('%s rejects cached and uncached amounts before reading data or invoking a model', async (method, args) => {
  AI._cache.set('recommendation:2027:all', { timestamp: Date.now(), data: { overall_analysis: '预算1000' } });
  await expect(AI[method](...args, { permissions: ['finance:budgets:view'] })).rejects.toMatchObject({
    errorCode: 'FORBIDDEN', httpStatus: 403,
  });
  expect(db.pool.execute).not.toHaveBeenCalled();
  expect(AI.callAI).not.toHaveBeenCalled();
});

test('multiple budgets and departments add amounts and recompute a weighted rate from ledger totals', async () => {
  db.pool.execute.mockResolvedValueOnce([[
    row(1, 2025, 100), row(2, 2025, 200), row(3, 2026, 300), row(4, 2026, 400),
  ]]).mockResolvedValueOnce([[
    { budget_year: 2025, account_id: 1, actual_used: '125.00' },
    { budget_year: 2026, account_id: 1, actual_used: '420.00' },
  ]]);
  const result = await AI.compareYearlyBudgets(2025, 2026, authorization);
  expect(result.comparison_data).toEqual([{
    code: '6602', name: '办公费', y1_budget: 300, y1_used: 125, y1_rate: 41.67,
    y2_budget: 700, y2_used: 420, y2_rate: 60,
  }]);
  expect(result.summary).toMatchObject({ year1_total_budget: 300, year2_total_budget: 700, budget_change_rate: 133.33 });
  expect(db.pool.execute.mock.calls[1][0]).toMatch(/AND EXISTS\s*\(/);
  expect(db.pool.execute.mock.calls[1][0]).toContain("NOT IN ('profit_loss_transfer', 'year_end_transfer')");
  expect(db.pool.execute.mock.calls[1][1]).toEqual(['2025-01-01', '2026-12-31', 1, 2, 3, 4]);
  expect(AI.callAI.mock.calls[0][1]).toContain('实际支出按已过账账簿计一次');
});

test('latest approved version replaces its whole family while independent budgets remain', async () => {
  const department = { budget_department_id: 1 };
  db.pool.execute.mockResolvedValueOnce([[
    row(1, 2025, 100, department),
    row(2, 2025, 150, { ...department, approved_at: '2025-02-01 09:00:00' }),
    row(3, 2025, 999, { ...department, budget_status: '草稿', approved_at: '2025-03-01' }),
    row(4, 2025, 999, { ...department, approval_status: '已驳回' }),
    row(5, 2025, 999, { ...department, budget_type: '月度预算' }),
    row(6, 2025, 50, { ...department, budget_name: '专项扩建年度预算' }),
    row(7, 2026, 400, department),
  ]]).mockResolvedValueOnce([[{ budget_year: 2025, account_id: 1, actual_used: 100 }]]);
  const result = await AI.compareYearlyBudgets(2025, 2026, authorization);
  expect(result.comparison_data[0]).toMatchObject({ y1_budget: 200, y1_used: 100, y1_rate: 50, y2_budget: 400 });
  expect(db.pool.execute.mock.calls[1][1].slice(2)).toEqual([2, 6, 7]);
  expect(result.comparison_scope.effective_budget_count).toBe(3);
});

test('equal approval times use the larger ID and money additions retain decimal cents', async () => {
  const rows = [row(1, 2025, '0.10', { budget_department_id: 1 }), row(2, 2025, '0.20', { budget_department_id: 1 })];
  expect(AI._selectComparisonBudgetIds(rows)).toEqual([2]);
  expect(AI._aggregateYearComparison([rows[0], row(3, 2025, '0.20')], [], 2025, 2026)[0].y1_budget).toBe(0.3);
});

test('empty eligible scope does not invoke the model and returns the actual camelCase HTTP contract', async () => {
  db.pool.execute.mockResolvedValueOnce([[row(1, 2025, 100, { budget_status: '草稿' })]]);
  const result = await AI.compareYearlyBudgets(2025, 2026, authorization);
  let body;
  ResponseHandler.success({ status() { return this; }, json(value) { body = value; } }, result);
  expect(body.data).toMatchObject({ comparisonData: [], comparisonScope: { effectiveBudgetCount: 0 }, summary: { year1TotalBudget: 0 } });
  expect(db.pool.execute).toHaveBeenCalledTimes(1);
  expect(AI.callAI).not.toHaveBeenCalled();
});

test('cache fingerprint changes with a newly approved version or fresh ledger total', async () => {
  let version = 1;
  let spent = 50;
  db.pool.execute.mockImplementation(async sql => sql.includes('FROM budget_details bd\n')
    ? [[row(version, 2025, 100, { budget_department_id: 1 }), row(10, 2026, 200)]]
    : [[{ budget_year: 2025, account_id: 1, actual_used: spent }]]);
  await AI.compareYearlyBudgets(2025, 2026, authorization);
  await AI.compareYearlyBudgets(2025, 2026, authorization);
  expect(AI.callAI).toHaveBeenCalledTimes(1);
  version = 2;
  await AI.compareYearlyBudgets(2025, 2026, authorization);
  spent = 60;
  const result = await AI.compareYearlyBudgets(2025, 2026, authorization);
  expect(result.comparison_data[0].y1_used).toBe(60);
  expect(AI.callAI).toHaveBeenCalledTimes(3);
});

test('AI fallback uses the same verified aggregation and scope', async () => {
  db.pool.execute.mockResolvedValueOnce([[row(1, 2025, 100), row(2, 2025, 200)]])
    .mockResolvedValueOnce([[{ budget_year: 2025, account_id: 1, actual_used: 90 }]]);
  AI.callAI.mockRejectedValueOnce(new Error('provider unavailable'));
  const result = await AI.compareYearlyBudgets(2025, 2026, authorization);
  expect(result).toMatchObject({ fallback: true, summary: { year1_total_budget: 300, year1_total_used: 90 }, comparison_scope: { effective_budget_count: 2 } });
});

test.each([[2025, 2025], [NaN, 2026], [2025.5, 2026]])('invalid comparison years %s/%s fail before data reads', async (first, second) => {
  await expect(AI.compareYearlyBudgets(first, second, authorization)).rejects.toMatchObject({ httpStatus: 400 });
  expect(db.pool.execute).not.toHaveBeenCalled();
});
