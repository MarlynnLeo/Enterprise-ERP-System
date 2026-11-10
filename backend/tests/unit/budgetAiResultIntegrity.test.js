jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));

const { pool } = require('../../src/config/db');
const settings = require('../../src/services/ai/AiSettingsService');
const AI = require('../../src/services/business/BudgetAIService');
const authorization = { permissions: ['finance:budgets:view', 'finance:price:view'] };
const history = [2024, 2025, 2026].map((year, index) => ({
  account_id: 1, account_code: '6602', account_name: '办公费', year,
  total_debit: (index + 1) * 100, total_credit: 0,
}));
const detail = (id = 11, extra = {}) => ({
  id, account_id: 1, account_code: '6602', account_name: '办公费', department_name: '技术部',
  budget_amount: '100.00', actual_used: '125.00', execution_rate: '125.00', ...extra,
});
const budget = { id: 1, budget_name: '年度运营预算', budget_year: 2026, total_amount: '100.00',
  start_date: '2026-01-01', end_date: '2026-12-31', department_id: 5 };
const recommendation = (extra = {}) => ({
  overall_analysis: '根据历史实际支出制定预算，并保留业务审核。',
  recommendations: [{ account_code: '6602', recommended_budget: 220, confidence: '中', reasoning: '考虑支出趋势与管理目标' }],
  risk_warnings: [], optimization_tips: [], ...extra,
});
const anomaly = (extra = {}) => ({
  overall_assessment: '依据已过账账簿检查预算执行情况。', risk_score: 60,
  anomalies: [], management_advice: ['复核超预算项目'], ...extra,
});
const optimization = (extra = {}) => ({
  health_score: 60, health_level: '一般', overall_analysis: '按实际余额制定调配建议，提交业务审核。',
  adjustments: [], strategic_suggestions: [], ...extra,
});
const report = (extra = {}) => ({
  executive_summary: '预算总体情况需结合实际执行复核。', health_score: 60, health_level: '一般',
  sections: [{ title: '执行情况', content: '根据已过账数据分析。', key_metrics: [] }],
  anomalies: [], action_plan: [], outlook: '持续跟踪费用变化。', ...extra,
});
let model;
let details;
let headers;
beforeEach(() => {
  jest.clearAllMocks();
  AI._cache.clear();
  details = [detail()];
  headers = [budget];
  settings.getRuntimeConfig.mockResolvedValue({ provider: 'fixture', enabled: true, model: 'offline' });
  pool.execute.mockImplementation(async (sql, values) => {
    if (sql.includes('FROM gl_entry_items gei') && sql.includes('YEAR(ge.entry_date)')) return [history.map((row, index) => ({ ...row, year: values[0] + index }))];
    if (sql.includes('FROM budget_details bd')) return [details];
    if (sql.includes('FROM budgets WHERE id')) return [headers];
    throw new Error(`Unexpected fixture query: ${sql}`);
  });
  model = jest.spyOn(AI, 'callAI');
});
const answer = (value) => model.mockResolvedValue({ content: JSON.stringify(value), usage: {}, model: 'offline-fixture' });

test.each([2027, 2028, 2029])('recommendation %s uses real names, averages and growth rather than invented model facts', async (year) => {
  answer(recommendation({ recommendations: [{ account_code: ' 6602 ', account_name: '虚构科目',
    recommended_budget: 220, historical_avg: 9999, growth_rate: 999, confidence: '中' }] }));
  const result = await AI.generateBudgetRecommendation(year, 5, authorization);
  expect(result.recommendations[0]).toMatchObject({ account_code: '6602', account_name: '办公费',
    recommended_budget: 220, historical_avg: 200, growth_rate: 10 });
  expect(result.department_id).toBe(5);
  expect(result.total_recommended_budget).toBe(220);
  expect(pool.execute.mock.calls[0][1].at(-1)).toBe(5);
});

test('captured yuan amounts cannot become ten-thousand-yuan claims in recommendation prose', async () => {
  pool.execute.mockResolvedValue([[{ account_id: 1, account_code: '5401', account_name: '主营业务成本', year: 2026, total_debit: 221.08, total_credit: 0 }]]);
  answer(recommendation({
    overall_analysis: '2026年主营业务成本221.08万元，建议预算232.13万元。',
    recommendations: [{ account_code: '5401', recommended_budget: 232.13, confidence: '低', reasoning: '建议在221.08万元基数上编制232.13万元预算，待审核。' }],
  }));
  const result = await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(result).toMatchObject({ total_recommended_budget: 232.13, amount_unit: '元' });
  expect(result.overall_analysis).toBe('2026年主营业务成本221.08元，建议预算232.13元。');
  expect(result.recommendations[0].reasoning).not.toContain('万元');
  expect(result.data_source).toContain('实际覆盖1个年度');
  expect(result.analysis_period).toBe('2024-2026');
});

test('correctly scaled ten-thousand-yuan wording retains the verified money value', () => {
  expect(AI._recommendationMoneyText('建议0.023213万元。', new Set([232.13]))).toBe('建议232.13元。');
});

test('money in recommendation prose that matches neither source nor proposal is rejected', () => {
  expect(() => AI._recommendationMoneyText('已使用120万元。', new Set([221.08, 232.13]))).toThrow('金额无法对应');
});

test.each([
  ['unknown expense account', [{ account_code: '9999', recommended_budget: 100 }]],
  ['unseen income account', [{ account_code: '6001', recommended_budget: 100 }]],
  ['missing account', [{ recommended_budget: 100 }]],
  ['object account', [{ account_code: {}, recommended_budget: 100 }]],
  ['duplicated account', [{ account_code: '6602', recommended_budget: 100 }, { account_code: '6602', recommended_budget: 200 }]],
  ['zero budget', [{ account_code: '6602', recommended_budget: 0 }]],
  ['sub-cent budget rounding to zero', [{ account_code: '6602', recommended_budget: 0.001 }]],
  ['missing recommendations', undefined], ['empty recommendations', []],
])('recommendation rejects %s before caching or offering draft creation', async (_label, rows) => {
  answer(recommendation({ recommendations: rows }));
  await expect(AI.generateBudgetRecommendation(2027, null, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT', httpStatus: 502 });
  expect(AI._cache.size).toBe(0);
});

test('no historical data skips the provider and explains unavailable recommendations', async () => {
  pool.execute.mockResolvedValue([[]]);
  const result = await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(result).toMatchObject({ recommendations: [], ai_model: null, data_source: '无可用数据' });
  expect(result.ai_summary).toContain('没有找到历史支出数据');
  expect(model).not.toHaveBeenCalled();
});

test.each([-1, 101, 150, 10.5, '80', true, null])('risk score %j is rejected with a structured provider-result error', async (score) => {
  answer(anomaly({ risk_score: score }));
  await expect(AI.detectAnomalies(1, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT', httpStatus: 502 });
  expect(AI._cache.size).toBe(0);
});

test('the real overspend cannot disappear when the model reports no anomalies', async () => {
  answer(anomaly());
  const result = await AI.detectAnomalies(1, authorization);
  expect(result.anomalies).toEqual([expect.objectContaining({ budget_detail_id: 11, account_code: '6602',
    budget_amount: 100, used_amount: 125, execution_rate: 125, severity: '严重', type: '超支' })]);
  expect(result.summary).toEqual({ total: 1, critical: 1, warning: 0, info: 0 });
});

test('anomaly money and identity are reconciled against the actual budget row', async () => {
  answer(anomaly({ anomalies: [{ budget_detail_id: 11, account_code: 'wrong', account_name: '虚构名称',
    department: '虚构部门', budget_amount: 9999, used_amount: 0, execution_rate: 0,
    severity: '提示', type: '偏低', diagnosis: '模型给出待验证原因', suggestion: '财务复核' }] }));
  const result = await AI.detectAnomalies(1, authorization);
  expect(result.anomalies[0]).toMatchObject({ budget_detail_id: 11, account_code: '6602', account_name: '办公费',
    department: '技术部', budget_amount: 100, used_amount: 125, execution_rate: 125, severity: '严重', type: '超支' });
});

test.each([
  ['unknown account', [{ account_code: '9999', severity: '严重', type: '超支', diagnosis: '原因', suggestion: '复核' }]],
  ['object instead of list', {}],
  ['numeric diagnosis', [{ account_code: '6602', severity: '严重', type: '超支', diagnosis: 42, suggestion: '复核' }]],
])('anomaly rejects %s without reporting successful scans', async (_name, values) => {
  answer(anomaly({ anomalies: values }));
  await expect(AI.detectAnomalies(1, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('same account across departments must be uniquely matched by detail ID or department', async () => {
  details.push(detail(12, { department_name: '生产部' }));
  answer(anomaly({ anomalies: [{ account_code: '6602', severity: '严重', type: '超支', diagnosis: '原因', suggestion: '复核' }] }));
  await expect(AI.detectAnomalies(1, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('zero-budget spending, low execution and normal rows are distinguished without infinite rates', async () => {
  details = [detail(11, { budget_amount: '0', actual_used: '20', execution_rate: 0 }),
    detail(12, { account_code: '6603', account_name: '维修费', budget_amount: '6000', actual_used: '100', execution_rate: 1.67 }),
    detail(13, { account_code: '6604', account_name: '运输费', budget_amount: '100', actual_used: '50', execution_rate: 50 })];
  answer(anomaly());
  const result = await AI.detectAnomalies(1, authorization);
  expect(result.anomalies.map((item) => [item.budget_detail_id, item.severity, item.type])).toEqual([[11, '严重', '超支'], [12, '警告', '偏低']]);
  expect(Number.isFinite(result.statistics.mean_execution_rate)).toBe(true);
});

test.each(['detectAnomalies', 'optimizeBudgetAllocation', 'generateComprehensiveReport'])('%s rejects nonexistent budgets instead of reporting an empty successful result', async (method) => {
  details = []; headers = [];
  await expect(AI[method](9000, authorization)).rejects.toMatchObject({ errorCode: 'NOT_FOUND', httpStatus: 404 });
  expect(model).not.toHaveBeenCalled();
});

test.each([0, -1, NaN, 1.1, '1junk'])('invalid budget ID %j is rejected before reading financial data', async (id) => {
  await expect(AI.detectAnomalies(id, authorization)).rejects.toMatchObject({ errorCode: 'VALIDATION_ERROR', httpStatus: 400 });
  expect(pool.execute).not.toHaveBeenCalled();
});

test.each([
  ['negative health', { health_score: -1 }], ['overrange health', { health_score: 101 }],
  ['empty analysis', { overall_analysis: ' ' }], ['invalid suggestions', { strategic_suggestions: [42] }],
])('optimization rejects %s', async (_label, extra) => {
  answer(optimization(extra));
  await expect(AI.optimizeBudgetAllocation(1, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('balanced real transfers remain valid while fabricated distribution amounts are not exposed', async () => {
  details = [detail(11, { actual_used: 50, execution_rate: 50 }), detail(12, { account_code: '6603', account_name: '维修费', actual_used: 125 })];
  answer(optimization({ distribution: { tight: { count: 999, total_shortfall: 99999 } },
    adjustments: [{ budget_detail_id: 11, suggested_amount: -50 }, { budget_detail_id: 12, suggested_amount: 50 }] }));
  const result = await AI.optimizeBudgetAllocation(1, authorization);
  expect(result.transferable_amount).toBe(50);
  expect(result.shortfall_amount).toBe(50);
  expect(result.distribution.tight.count).toBe(1);
  expect(result.distribution.tight.total_shortfall).toBe(25);
  expect(result.summary.total_used).toBe(175);
});

test.each([{}, { executive_summary: '' }, report({ sections: [] }), report({ sections: [{ title: '章节', content: {} }] }),
  report({ health_score: 101 }), report({ action_plan: [42] })])('incomplete comprehensive report %j is rejected and not cached', async (value) => {
  answer(value);
  await expect(AI.generateComprehensiveReport(1, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT', httpStatus: 502 });
  expect(AI._cache.size).toBe(0);
});

test('complete comprehensive report preserves verified totals and adds the real missing overspend', async () => {
  answer(report());
  const result = await AI.generateComprehensiveReport(1, authorization);
  expect(result.summary).toMatchObject({ total_budget: 100, total_used: 125, overall_rate: 125, total_items: 1 });
  expect(result.report.anomalies).toEqual([expect.objectContaining({ account: '办公费', severity: '严重' })]);
});

test.each(['', 'not-json', '[]', 'null'])('unparseable provider response %j produces a stable result error', async (value) => {
  model.mockResolvedValue({ content: value, usage: {}, model: 'offline' });
  await expect(AI.detectAnomalies(1, authorization)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT', httpStatus: 502 });
});
