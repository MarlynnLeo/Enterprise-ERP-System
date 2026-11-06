jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));

const Budget = require('../../src/services/business/BudgetAIService');
const { pool } = require('../../src/config/db');
const client = require('../../src/services/ai/UnifiedAIClient');
const settings = require('../../src/services/ai/AiSettingsService');
const captured = require('../fixtures/budget-comprehensive-captured-20261106.json');
const authorization = { permissions: ['finance:price:view'] };
const clone = (value) => JSON.parse(JSON.stringify(value));
const originalDetails = [
  { id: 2001, account_id: 1, account_code: '6604', account_name: '物流运输费', department_name: '采购部', budget_amount: 300, actual_used: 360 },
  { id: 2002, account_id: 2, account_code: '6603', account_name: '设备维修费', department_name: '生产部', budget_amount: 6000, actual_used: 300 },
  { id: 2003, account_id: 3, account_code: '6602', account_name: '办公费', department_name: '技术部', budget_amount: 200, actual_used: 80 },
  { id: 2004, account_id: 4, account_code: '6606', account_name: '检验费用', department_name: '品质部', budget_amount: 100, actual_used: 110 },
];
let details;
const report = (anomalies = [], metrics = []) => ({
  ...clone(captured), anomalies,
  sections: [{ title: '依据预算账簿分析', content: '原因待核实，措施为建议并保留业务审核。', key_metrics: metrics }],
});
const anomaly = (identity) => ({
  ...identity, severity: '警告', issue: '依据已过账账簿复核超支，具体原因待核实。', action: '建议业务负责人复核支出依据。',
});
const answer = (data) => client.createChatCompletion.mockResolvedValue({
  content: JSON.stringify(data), usage: {}, model: 'captured-response-offline-replay', provider: 'offline-fixture',
});
const run = () => Budget.generateComprehensiveReport(202, authorization);
const metric = (type, identity = {}, value = '模型值9999') => ({
  label: '模型显示名称', metric_type: type, value, status: '危险', ...identity,
});
const rowIdentity = { budget_detail_id: 2001, account_code: '6604', department: '采购部' };
const allMetrics = (result) => result.report.sections.flatMap((section) => section.key_metrics);

beforeEach(() => {
  jest.clearAllMocks();
  Budget._cache.clear();
  Budget._lastRequestTime = 0;
  details = clone(originalDetails);
  settings.getRuntimeConfig.mockResolvedValue({ syntheticAnalysisFingerprint: 'captured-fixture' });
  pool.execute.mockImplementation(async (sql) => {
    if (sql.includes('FROM budget_details bd')) return [details];
    if (sql.includes('FROM budgets WHERE id')) return [[{
      id: 202, budget_name: '全公司多部门综合预算报告', budget_year: 2026,
      start_date: '2026-01-01', end_date: '2026-12-31', total_amount: 6600,
    }]];
    throw new Error('Unexpected isolated budget query');
  });
});

test('captured actual model response replays with real identities and correct system percentages', async () => {
  answer(captured);
  const result = await run();
  expect(result.summary).toEqual({ total_budget: 6600, total_used: 850, overall_rate: 12.88, total_items: 4 });
  expect(result.report.anomalies.map((row) => [row.budget_detail_id, row.account_code, row.department]))
    .toEqual([[2001, '6604', '采购部'], [2004, '6606', '品质部'], [2002, '6603', '生产部']]);
  const metrics = allMetrics(result);
  expect(metrics).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: '物流运输费（采购部）执行率', value: '120%' }),
    expect.objectContaining({ label: '物流运输费（采购部）超支率', value: '20%' }),
    expect.objectContaining({ label: '检验费用（品质部）超支率', value: '10%' }),
    expect.objectContaining({ label: '超支明细占比', value: '50%' }),
    expect.objectContaining({ label: '超支金额合计', value: 70 }),
    expect.objectContaining({ label: '设备维修费（生产部）可用预算余额', value: 5700 }),
  ]));
  expect(metrics.some((item) => ['物流费超支幅度', '检验费超支幅度', '办公费健康度', '预算编制偏差度'].includes(item.label))).toBe(false);
});

test.each(['物流运输费', '6604-物流运输费（采购部）', '6604-物流运输费(采购部)', '物流运输费（采购部）'])(
  'known full identity and original plain-name format stay compatible: %s', async (account) => {
    answer(report([anomaly({ account })]));
    expect((await run()).report.anomalies[0]).toMatchObject({ budget_detail_id: 2001, account_code: '6604', account: '物流运输费' });
  }
);

test.each([
  '9999-物流运输费（采购部）', '6604-虚构名称（采购部）', '6604-物流费（采购部）',
  '6604-物流运输费（未知部门）', '6604-物流运输费',
])('invented or incomplete labels do not become valid budget rows: %s', async (account) => {
  answer(report([anomaly({ account })]));
  await expect(run()).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
  expect(Budget._cache.size).toBe(0);
});

test.each([{ account_code: '6604' }, { account: '物流运输费' }])(
  'a repeated code/name across departments requires a unique identity: %j', async (identity) => {
    details.push({ ...details[0], id: 2010, department_name: '生产部', budget_amount: 200, actual_used: 20 });
    answer(report([anomaly(identity)]));
    await expect(run()).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
  }
);

test.each([
  [{ account: '6604-物流运输费（采购部）' }, 2001],
  [{ account: '6604-物流运输费（生产部）' }, 2010],
])('the complete department label uniquely selects its actual row: %j', async (identity, expectedId) => {
  details.push({ ...details[0], id: 2010, department_name: '生产部', budget_amount: 200, actual_used: 20 });
  answer(report([anomaly(identity)]));
  expect((await run()).report.anomalies[0].budget_detail_id).toBe(expectedId);
});

test.each([
  { ...rowIdentity, account_code: '9999' },
  { ...rowIdentity, department: '生产部' },
  { ...rowIdentity, account: '6604-物流运输费（生产部）' },
  { ...rowIdentity, account_name: '虚构名称' },
])('an explicit ID does not override conflicting supplied identity fields: %j', async (identity) => {
  answer(report([anomaly(identity)]));
  await expect(run()).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('typed financial metrics recompute values and labels from facts rather than model claims', async () => {
  answer(report([], [
    metric('total_budget'), metric('total_used'), metric('overall_execution_rate'),
    metric('total_overspend_amount'), metric('overspend_item_rate'),
    metric('budget_amount', rowIdentity), metric('used_amount', rowIdentity),
    metric('remaining_amount', rowIdentity), metric('execution_rate', rowIdentity),
    metric('overspend_rate', rowIdentity), metric('overspend_amount', rowIdentity), metric('budget_share', rowIdentity),
  ]));
  expect(allMetrics(await run()).map((item) => [item.label, item.value])).toEqual([
    ['预算总额', 6600], ['已使用金额', 850], ['整体执行率', '12.88%'],
    ['超支金额合计', 70], ['超支明细占比', '50%'],
    ['物流运输费（采购部）预算金额', 300], ['物流运输费（采购部）已使用金额', 360],
    ['物流运输费（采购部）可用预算余额', -60], ['物流运输费（采购部）执行率', '120%'],
    ['物流运输费（采购部）超支率', '20%'], ['物流运输费（采购部）超支金额', 60],
    ['物流运输费（采购部）预算金额占比', '4.55%'],
  ]);
});

test('full legacy metric identity with an explicit metric suffix is recalculated exactly', async () => {
  answer(report([], [
    { label: '6604-物流运输费（采购部）超支幅度', value: '120%', status: '危险' },
    { label: '物流运输费（采购部）执行率', value: '999%', status: '危险' },
  ]));
  expect(allMetrics(await run())).toEqual([
    { label: '物流运输费（采购部）超支率', value: '20%', status: '警告' },
    { label: '物流运输费（采购部）执行率', value: '120%', status: '警告' },
  ]);
});

test('zero budgets use explicit nonapplicable percentages and real no-budget expenditure', async () => {
  details[0].budget_amount = 0;
  details[0].actual_used = 20;
  answer(report([], [metric('execution_rate', rowIdentity), metric('overspend_rate', rowIdentity)]));
  expect(allMetrics(await run()).map((item) => item.value)).toEqual(['不适用（零预算）', '不适用（零预算）']);
});

test.each([
  metric('cash_idle', rowIdentity),
  metric('overspend_rate', { account_code: '9999', department: '采购部' }),
  metric('total_budget', rowIdentity),
])('unknown types, fabricated metric identity and falsely scoped totals are rejected: %j', async (value) => {
  answer(report([], [value]));
  await expect(run()).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('same-code metrics across departments cannot use a code-only shortcut', async () => {
  details.push({ ...details[0], id: 2010, department_name: '生产部', budget_amount: 200, actual_used: 20 });
  answer(report([], [metric('overspend_rate', { account_code: '6604' })]));
  await expect(run()).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test.each([null, {}, []])('malformed numeric metric values fail with a stable error: %j', async (value) => {
  answer(report([], [metric('overspend_rate', rowIdentity, value)]));
  await expect(run()).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('the real service forwards explicit identity, mathematical and unimplemented-advice instructions', async () => {
  answer(report());
  await run();
  const prompt = client.createChatCompletion.mock.calls[0][0].messages[0].content;
  for (const text of ['budget_detail_id', 'account_code', 'department', 'metric_type',
    '执行率=已使用金额/预算金额×100%', '超支率=max(已使用金额-预算金额,0)/预算金额×100%',
    '待核实假设', '措施必须称为建议', '不得宣称已调账', '不得编造业务量', '同科目不同部门是不同明细']) {
    expect(prompt).toContain(text);
  }
});
