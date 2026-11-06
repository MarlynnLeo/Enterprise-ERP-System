let mockSandbox;
jest.mock('../../src/config/db', () => ({
  getConnection: (...args) => mockSandbox.pool.getConnection(...args),
  pool: {
    query: (...args) => mockSandbox.pool.query(...args),
    execute: (...args) => mockSandbox.pool.execute(...args),
    getConnection: (...args) => mockSandbox.pool.getConnection(...args),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(async (id) => mockSandbox.permissions.get(Number(id)) || []),
  getUserRolePermissions: jest.fn(async (id) => mockSandbox.permissions.get(Number(id)) || []),
  isAdmin: jest.fn(async () => false),
}));
jest.mock('../../src/services/system/AuditLogService', () => ({
  log: (...args) => mockSandbox.recordAudit(...args),
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));

const { createAiOtherBusinessSandbox } = require('../helpers/aiOtherBusinessSandbox');
const Agent = require('../../src/services/ai/AIAgentService');
const DataScope = require('../../src/services/DataScopeService');
const { selfScope } = require('../helpers/aiMaterialSandbox');
const { logger } = require('../../src/utils/logger');
const client = require('../../src/services/ai/UnifiedAIClient');
const rows = (response) =>
  Array.isArray(response.data) ? response.data : response.data?.items || response.data?.list || [];
const total = (response) => response.pagination?.total ?? response.data?.total;
const successful = (response) => {
  if (!response.success)
    throw new Error(
      JSON.stringify({
        response,
        errors: logger.error.mock.calls.map((args) =>
          args.map((value) =>
            value && typeof value.message === 'string'
              ? { message: value.message, code: value.code }
              : value
          )
        ),
      })
    );
};

beforeEach(() => {
  jest.clearAllMocks();
  mockSandbox = createAiOtherBusinessSandbox();
  jest
    .spyOn(DataScope, 'getUserDataScope')
    .mockImplementation(async (id) => ({ ...mockSandbox.scopes.get(Number(id)) }));
  jest
    .spyOn(DataScope, 'loadUserDataScope')
    .mockImplementation(async (id) => ({ ...mockSandbox.scopes.get(Number(id)) }));
});
afterEach(async () => {
  await mockSandbox.close();
  jest.restoreAllMocks();
});

test.each([
  ['query_inventory_stock', { keyword: 'AUD-WIRE-01' }, 2],
  ['query_production_tasks', { keyword: 'TASK-AUD-01' }, 1],
  ['query_production_plans', { keyword: 'PP-AUD-01' }, 1],
  ['query_production_reporting', { keyword: 'REPORT-AUD-01' }, 1],
  ['query_equipment', { keyword: 'EQ-AUD-01' }, 1],
  ['query_sales_orders', { keyword: 'SO-AUD-01' }, 1],
  ['query_purchase_orders', { keyword: 'PO-AUD-01' }, 1],
  ['query_purchase_requisitions', { keyword: 'PR-AUD-DRAFT' }, 1],
  ['query_purchase_receipts', { keyword: 'RC-AUD-01' }, 1],
  ['query_quality_records', { keyword: 'IQC-AUD-01' }, 1],
  ['query_quality_inspections', { keyword: 'IPQC-AUD-01', type: 'process' }, 1],
  ['query_quality_inspections', { keyword: 'FQC-AUD-01', type: 'final' }, 1],
  ['query_nonconforming_actions', { keyword: 'NCP-AUD-01' }, 1],
])(
  'an actual scoped SQL query returns its selected business object: %s',
  async (name, args, count) => {
    const before = mockSandbox.snapshot();
    const response = await Agent.executeTool(name, args, mockSandbox.actor);
    successful(response);
    expect(rows(response)).toHaveLength(count);
    expect(total(response)).toBe(count);
    expect(mockSandbox.snapshot()).toEqual(before);
    expect(client.createChatCompletion).not.toHaveBeenCalled();
  }
);

test('finance invoices keep scoped invoice amounts and each page instead of company totals', async () => {
  const response = await Agent.executeTool(
    'query_finance_overview',
    { keyword: 'AUD', page: 2, pageSize: 1 },
    mockSandbox.actor
  );
  successful(response);
  const { receivables, payables } = response.data;
  for (const invoicePage of [receivables, payables]) {
    expect(invoicePage.pagination).toMatchObject({ total: 3, page: 2, pageSize: 1 });
    expect(rows(invoicePage)).toHaveLength(1);
    expect(rows(invoicePage)[0]).toMatchObject({ totalAmount: 40, balanceAmount: 30 });
  }
});

test.each([
  ['query_production_tasks', { keyword: 'TASK-AUD' }],
  ['query_purchase_orders', { keyword: 'PO-AUD' }],
  ['query_purchase_receipts', { keyword: 'RC-AUD' }],
  ['query_quality_records', { keyword: 'IQC-AUD' }],
])('a later page uses the same filter and preserves its real total: %s', async (name, args) => {
  const response = await Agent.executeTool(
    name,
    { ...args, page: 2, pageSize: 1 },
    mockSandbox.actor
  );
  expect(response).toMatchObject({ success: true });
  expect(rows(response)).toHaveLength(1);
  expect(total(response)).toBe(3);
  expect(response.note).toContain('第2页');
});

test.each([
  ['query_sales_orders', { keyword: 'SO-AUD' }],
  ['query_nonconforming_actions', { keyword: 'NCP-AUD' }],
])('an empty later page does not erase the filtered total: %s', async (name, args) => {
  const response = await Agent.executeTool(
    name,
    { ...args, page: 4, pageSize: 1 },
    mockSandbox.actor
  );
  expect(response).toMatchObject({ success: true });
  expect(rows(response)).toHaveLength(0);
  expect(total(response)).toBe(3);
});

test.each([
  ['query_sales_orders', { keyword: 'SO-AUD' }],
  ['query_nonconforming_actions', { keyword: 'NCP-AUD' }],
])('a date range includes business records throughout the final day: %s', async (name, args) => {
  const response = await Agent.executeTool(
    name,
    { ...args, startDate: '2026-11-05', endDate: '2026-11-06' },
    mockSandbox.actor
  );
  expect(response).toMatchObject({ success: true });
  expect(rows(response)).toHaveLength(3);
  expect(total(response)).toBe(3);
});

test.each([
  [{ startDate: '2026-11-06' }, ['IQC-AUD-02', 'IQC-AUD-03']],
  [{ endDate: '2026-11-05' }, ['IQC-AUD-01']],
])('quality applies a single date bound to both list and count: %j', async (filter, codes) => {
  const response = await Agent.executeTool(
    'query_quality_records',
    { keyword: 'IQC-AUD', ...filter },
    mockSandbox.actor
  );
  expect(response).toMatchObject({ success: true });
  expect(
    rows(response)
      .map((row) => row.inspectionNo)
      .sort()
  ).toEqual(codes);
  expect(total(response)).toBe(codes.length);
});

test('the current workshop limits tasks and reporting even when role scope is ALL', async () => {
  mockSandbox.database.exec('UPDATE users SET department_id=10 WHERE id=7');
  for (const name of ['query_production_tasks', 'query_production_reporting']) {
    const response = await Agent.executeTool(name, {}, mockSandbox.actor);
    expect(response).toMatchObject({ success: true });
    expect(rows(response)).toHaveLength(2);
    expect(
      rows(response).some((row) => row.code === 'TASK-AUD-02' || row.taskCode === 'TASK-AUD-02')
    ).toBe(false);
  }
  const response = await Agent.executeTool(
    'query_production_reporting',
    { taskId: 1202 },
    mockSandbox.actor
  );
  expect(response).toMatchObject({ success: false, code: 'FORBIDDEN' });
});

test('personal owner scope limits quality and production plans', async () => {
  mockSandbox.scopes.set(7, selfScope(7));
  for (const name of ['query_quality_records', 'query_production_plans']) {
    const response = await Agent.executeTool(name, {}, mockSandbox.actor);
    expect(response).toMatchObject({ success: true });
    expect(rows(response)).toHaveLength(2);
  }
});

test('a stock-only viewer receives quantities without prices or total money', async () => {
  mockSandbox.permissions.set(7, ['inventory:stock:view']);
  const response = await Agent.executeTool(
    'query_inventory_stock',
    { keyword: 'AUD-WIRE-01' },
    mockSandbox.actor
  );
  expect(response).toMatchObject({ success: true });
  for (const row of rows(response)) {
    expect(row.quantity).toBeGreaterThan(0);
    expect(row.unitPrice).toBe('***');
    expect(row.totalAmount).toBe('***');
  }
});

test('an account without the business permission does not run any list SQL', async () => {
  mockSandbox.permissions.set(7, []);
  const before = mockSandbox.capturedQueries.length;
  expect(await Agent.executeTool('query_sales_orders', {}, mockSandbox.actor)).toMatchObject({
    success: false,
    code: 'FORBIDDEN',
  });
  expect(mockSandbox.capturedQueries).toHaveLength(before);
});
