jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const settings = require('../../src/services/ai/AiSettingsService');
const AI = require('../../src/services/business/BudgetAIService');
const Precision = require('../../src/utils/precision');
const authorization = { permissions: ['finance:budgets:view', 'finance:price:view'] };
let database;
let model;
let config;
const completion = (data) => ({
  content: JSON.stringify({
    overall_analysis: '按历史实际支出与预算余额提供建议，交由业务审核。',
    recommendations: [{ account_code: '6602', recommended_budget: 100, confidence: '中' }],
    risk_score: 60,
    overall_assessment: '根据已过账账簿复核预算执行。',
    anomalies: [],
    health_score: 60,
    health_level: '一般',
    adjustments: [],
    executive_summary: '预算整体执行与预算明细一致，需持续跟踪费用变化。',
    sections: [{ title: '预算执行', content: '根据账簿金额复核执行情况。', key_metrics: [] }],
    action_plan: [],
    outlook: '按业务计划持续跟踪。',
    ...data,
  }),
  usage: {},
  model: 'fixture-model',
});
const ledger = (
  id,
  {
    year = 2026,
    amount,
    department = 5,
    type = 'expense',
    posted = 1,
    account = 1,
    credit = 0,
  } = {}
) => {
  database
    .prepare('INSERT INTO gl_entries VALUES (?, ?, ?, ?)')
    .run(id, `${year}-06-01`, type, posted);
  database
    .prepare(
      'INSERT INTO gl_entry_items (entry_id, account_id, cost_center_id, debit_amount, credit_amount) VALUES (?, ?, ?, ?, ?)'
    )
    .run(id, account, department === 5 ? 9 : 5, amount || 0, credit);
};

beforeEach(() => {
  jest.clearAllMocks();
  AI._cache.clear();
  database = new DatabaseSync(':memory:');
  database.function('YEAR', (value) => Number(String(value).slice(0, 4)));
  database.exec(`
    CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_date TEXT, document_type TEXT, is_posted INTEGER);
    CREATE TABLE gl_entry_items (entry_id INTEGER, account_id INTEGER, cost_center_id INTEGER, debit_amount REAL, credit_amount REAL, department_id INTEGER DEFAULT NULL);
    CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT, account_name TEXT, account_type TEXT, is_active INTEGER);
    CREATE TABLE cost_centers (id INTEGER PRIMARY KEY, department_id INTEGER);
    CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE budgets (id INTEGER PRIMARY KEY, budget_no TEXT, budget_name TEXT, budget_year INTEGER, budget_type TEXT, department_id INTEGER,
      start_date TEXT, end_date TEXT, total_amount REAL, used_amount REAL, remaining_amount REAL, status TEXT, approval_status TEXT,
      description TEXT, created_by INTEGER, approved_by INTEGER, approved_at TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE budget_details (id INTEGER PRIMARY KEY, budget_id INTEGER, account_id INTEGER, department_id INTEGER, budget_amount REAL, used_amount REAL, remaining_amount REAL);
    INSERT INTO cost_centers VALUES (5,7),(9,5);
    INSERT INTO departments VALUES (5,'技术部'),(7,'生产部');
    INSERT INTO gl_accounts VALUES (1,'6602','办公费','expense',1),(2,'6603','维修费','费用',1);
    INSERT INTO budgets VALUES (1,'B26','年度预算',2026,'年度预算',5,'2026-01-01','2026-12-31',100,0,100,'执行中','已通过','',1,1,'2026-01-01','2026-01-01','2026-01-01');
    INSERT INTO budget_details VALUES (11,1,1,5,100,0,100);
  `);
  // Production SQL executes over relational fixtures, including closing records,
  // cost-center ownership and correlated budget usage; no canned SQL totals.
  db.pool.execute.mockImplementation(async (sql, params = []) => [
    database.prepare(sql).all(...params),
  ]);
  config = {
    provider: 'fixture',
    model: 'fixture-A',
    enabled: true,
    maxTokens: 1000,
    apiKey: 'fixture-key',
  };
  settings.getRuntimeConfig.mockImplementation(async () => ({ ...config }));
  model = jest.spyOn(AI, 'callAI').mockResolvedValue(completion({}));
});
afterEach(() => database.close());

const recommendationPrompt = () => model.mock.calls.at(-1)[1];

test('F1 closing expense credits cannot erase real historical spending before or after closing', async () => {
  ledger(1, { year: 2025, amount: 100 });
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(recommendationPrompt()).toContain('"2025": 100');
  ledger(2, { year: 2025, amount: 0, credit: 100, type: 'profit_loss_transfer' });
  ledger(3, { year: 2025, amount: 0, credit: 100, type: 'year_end_transfer' });
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(recommendationPrompt()).toContain('"2025": 100');
  expect(model).toHaveBeenCalledTimes(1);
});

test('F1 ordinary refunds retain their signed meaning and unposted entries do not count', async () => {
  ledger(1, { year: 2025, amount: 100 });
  ledger(2, { year: 2025, credit: 105, type: 'adjustment' });
  ledger(3, { year: 2025, amount: 999, posted: 0 });
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(recommendationPrompt()).toContain('"2025": -5');
});

test('F2 department 5 receives only 10, not the unrelated cost center 5 owned by department 7', async () => {
  ledger(1, { year: 2025, amount: 10, department: 5 });
  ledger(2, { year: 2025, amount: 100, department: 7 });
  await AI.generateBudgetRecommendation(2027, 5, authorization);
  expect(recommendationPrompt()).toContain('"2025": 10');
  expect(db.pool.execute.mock.calls[0][1]).toEqual([2024, 2027, 5]);
});

test('F3 recommendations refresh when historical ledger data or runtime config changes', async () => {
  ledger(1, { year: 2025, amount: 100 });
  await AI.generateBudgetRecommendation(2027, null, authorization);
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(model).toHaveBeenCalledTimes(1);
  ledger(2, { year: 2025, amount: 20 });
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(recommendationPrompt()).toContain('"2025": 120');
  config.model = 'fixture-B';
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(model).toHaveBeenCalledTimes(3);
});

test('F3 a runtime configuration edit during generation prevents caching under the old configuration', async () => {
  ledger(1, { year: 2025, amount: 100 });
  model.mockImplementationOnce(async () => {
    config.model = 'fixture-B';
    return completion({});
  });
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(AI._cache.size).toBe(0);
  await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(model).toHaveBeenCalledTimes(2);
});

test.each([
  ['detectAnomalies', (result) => result.statistics.mean_execution_rate],
  ['optimizeBudgetAllocation', (result) => result.summary.overall_rate],
  ['generateComprehensiveReport', (result) => result.summary.overall_rate],
])(
  'F3 %s cache rechecks postings, budget edits, metadata and runtime configuration',
  async (method, rate) => {
    ledger(1, { amount: 50 });
    const first = await AI[method](1, authorization);
    const cached = await AI[method](1, authorization);
    expect(cached).toBe(first);
    expect(rate(first)).toBe(50);
    expect(model).toHaveBeenCalledTimes(1);
    ledger(2, { amount: 70 });
    const posted = await AI[method](1, authorization);
    expect(rate(posted)).toBe(120);
    database.exec('UPDATE budget_details SET budget_amount=200 WHERE id=11');
    const revised = await AI[method](1, authorization);
    expect(rate(revised)).toBe(60);
    database.exec("UPDATE budgets SET budget_name='修订年度预算'");
    const renamed = await AI[method](1, authorization);
    expect(renamed.budget_name).toBe('修订年度预算');
    config.maxTokens = 2000;
    await AI[method](1, authorization);
    config.apiKey = 'replacement-fixture-key';
    await AI[method](1, authorization);
    expect(model).toHaveBeenCalledTimes(6);
    expect([...AI._cache.keys()].join(' ')).not.toContain('replacement-fixture-key');
  }
);

test('F4 total 999 from the model is reconciled to the true line sum 100', async () => {
  ledger(1, { year: 2025, amount: 100 });
  model.mockResolvedValueOnce(
    completion({
      total_recommended_budget: 999,
      recommendations: [{ account_code: '6602', recommended_budget: 100 }],
    })
  );
  const result = await AI.generateBudgetRecommendation(2027, null, authorization);
  expect(result.total_recommended_budget).toBe(100);
  expect(result.recommendations[0].account_name).toBe('办公费');
});

test.each([null, '', 'abc', '0x64', true, -1, -0.001, '1e400', Number.MAX_VALUE])(
  'F4 invalid recommendation amount %j is rejected and never cached',
  async (value) => {
    ledger(1, { year: 2025, amount: 100 });
    model.mockResolvedValueOnce(
      completion({ recommendations: [{ account_code: '6602', recommended_budget: value }] })
    );
    await expect(AI.generateBudgetRecommendation(2027, null, authorization)).rejects.toMatchObject({
      errorCode: 'INVALID_AI_RESULT',
      httpStatus: 502,
    });
    expect(AI._cache.size).toBe(0);
  }
);

const adjustment = (id, amount, extra = {}) => ({
  budget_detail_id: id,
  suggested_amount: amount,
  ...extra,
});
const allocation = async (items) => {
  database.exec('INSERT INTO budget_details VALUES (12,1,2,5,100,0,100)');
  model.mockResolvedValueOnce(completion({ adjustments: items }));
  return AI.optimizeBudgetAllocation(1, authorization);
};

test.each([
  ['unfunded incoming 200 from outgoing 100', [adjustment(11, -100), adjustment(12, 200)]],
  ['outgoing exceeds the available 100', [adjustment(11, -200), adjustment(12, 200)]],
  [
    'repeated outgoing rows exceed the shared available balance',
    [adjustment(11, -60), adjustment(11, -60), adjustment(12, 120)],
  ],
  ['unknown budget detail', [adjustment(999, -100), adjustment(12, 100)]],
  [
    'direction contradicts the amount',
    [adjustment(11, -100), adjustment(12, 100, { direction: '调出' })],
  ],
  ['nonfinite amount', [adjustment(11, '-Infinity'), adjustment(12, 100)]],
])('F4 %s is rejected before displaying transfers', async (_name, items) => {
  await expect(allocation(items)).rejects.toMatchObject({
    errorCode: 'INVALID_AI_RESULT',
    httpStatus: 502,
  });
  expect(AI._cache.size).toBe(0);
});

test('F4 the posted amount reduces available outgoing funds', async () => {
  ledger(1, { amount: 70 });
  await expect(allocation([adjustment(11, -31), adjustment(12, 31)])).rejects.toThrow(
    '超过可调余额'
  );
});

test('F4 refunds cannot make a transfer reduce the source budget below zero', async () => {
  ledger(1, { credit: 50, type: 'adjustment' });
  await expect(allocation([adjustment(11, -101), adjustment(12, 101)])).rejects.toThrow(
    '超过可调余额'
  );
});

test('F4 valid allocation retains verified account identity and real budget numbers', async () => {
  ledger(1, { amount: 25 });
  const result = await allocation([
    adjustment(11, -75, { account_name: '虚构名称', current_budget: 999 }),
    adjustment(12, 75),
  ]);
  expect(result.adjustments[0]).toMatchObject({
    account_code: '6602',
    account_name: '办公费',
    current_budget: 100,
    execution_rate: 25,
    department: '技术部',
  });
  expect(result.transferable_amount).toBe(75);
  expect(result.shortfall_amount).toBe(75);
  expect(Precision.sumRound2(...result.sankey_data.links.map((link) => link.value))).toBe(75);
});

test('F4 decimal-cent Sankey flow reconciles every source and target without rounding money away', () => {
  const diagram = AI._buildSankeyData([
    { account_name: '来源甲', suggested_amount: -0.1 },
    { account_name: '来源乙', suggested_amount: -0.2 },
    { account_name: '用途甲', suggested_amount: 0.17 },
    { account_name: '用途乙', suggested_amount: 0.13 },
  ]);
  for (const [name, expected, side] of [
    ['来源甲(调出)', 0.1, 'source'],
    ['来源乙(调出)', 0.2, 'source'],
    ['用途甲(调入)', 0.17, 'target'],
    ['用途乙(调入)', 0.13, 'target'],
  ]) {
    expect(
      Precision.sumRound2(
        ...diagram.links.filter((link) => link[side] === name).map((link) => link.value)
      )
    ).toBe(expected);
  }
  expect(() =>
    AI._buildSankeyData([
      { account_name: '来源', suggested_amount: -100 },
      { account_name: '用途', suggested_amount: 200 },
    ])
  ).toThrow('资金不平衡');
});
