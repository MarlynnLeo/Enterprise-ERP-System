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
const requisitions = require('../../src/controllers/business/purchase/purchaseRequisitionController');
const stockController = require('../../src/controllers/business/inventory/inventoryStockController');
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

function seedDetailedRequisition() {
  const firstLine = mockSandbox.database
    .prepare('SELECT id FROM purchase_requisition_items WHERE requisition_id=1801 ORDER BY id')
    .get();
  mockSandbox.database
    .prepare(
      'UPDATE purchase_requisition_items SET estimated_price=?,remarks=?,specification=?,unit=? WHERE id=?'
    )
    .run(2.5, '安装位置 A1', '历史线材规格', '', firstLine.id);
  mockSandbox.database.prepare('UPDATE materials SET supplier_id=NULL WHERE id=601').run();
  const insert = mockSandbox.database.prepare(
    `INSERT INTO purchase_requisition_items
     (id,requisition_id,material_id,material_code,material_name,specification,unit,unit_id,
      quantity,estimated_price,remarks)
     VALUES (?,1801,?,?,?,?,?,?,?,?,?)`
  );
  insert.run(
    18101,
    602,
    'AUD-WIRE-01',
    '测试线材',
    '另一位置历史规格',
    '米',
    2,
    4,
    3.2,
    '安装位置 B1'
  );
  insert.run(18102, 601, 'AUD-FG-01', '测试成品', '历史成品规格', '', 1, 6.25, 0, '安装位置 C1');
  insert.run(
    18103,
    null,
    'AUD-HISTORY',
    '历史保留物料',
    'HISTORY-1',
    '个',
    1,
    2.5,
    null,
    '安装位置 D1'
  );
  return [firstLine.id, 18101, 18102, 18103];
}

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
  [{ stockStatus: 'normal', search: 'AUD-' }, [5, 7]],
  [{ in_stock: true, search: 'AUD-' }, [5, 7]],
  [{ in_stock: false, search: 'AUD-' }, [-2, 0]],
  [{ materialCode: 'AUD-FG-01' }, [-2, 0]],
])(
  'native stock filters distinguish positive, zero and negative balances: %j',
  async (query, quantities) => {
    mockSandbox.database.prepare('UPDATE materials SET min_stock=0 WHERE id IN (601,602)').run();
    mockSandbox.database.prepare('DELETE FROM inventory_stock_balances').run();
    const insert = mockSandbox.database.prepare(
      'INSERT INTO inventory_stock_balances (material_id,location_id,quantity,batch_number,updated_at) VALUES (?,?,?,?,?)'
    );
    insert.run(602, 1, 5, 'AI-POSITIVE-1', '2026-11-10');
    insert.run(602, 2, 7, 'AI-POSITIVE-2', '2026-11-10');
    insert.run(601, 1, -2, 'AI-NEGATIVE', '2026-11-10');
    insert.run(601, 2, 0, 'AI-ZERO', '2026-11-10');
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await stockController.getStockList(
      { ...mockSandbox.actor, query: { ...query, limit: 100 } },
      res
    );
    const response = res.json.mock.calls[0][0];
    successful(response);
    expect(
      rows(response)
        .map((row) => row.quantity)
        .sort((a, b) => a - b)
    ).toEqual(quantities);
    expect(response.data.total).toBe(2);
  }
);

test.each([
  [1, 1],
  [2, 1],
  [3, 0],
])('an exact stock code excludes its prefix variant on page %s', async (page, count) => {
  mockSandbox.database.prepare('UPDATE materials SET code=? WHERE id=601').run('AUD-WIRE-01-OTHER');
  mockSandbox.database
    .prepare(
      'INSERT INTO inventory_stock_balances (material_id,location_id,quantity,batch_number,updated_at) VALUES (?,?,?,?,?)'
    )
    .run(601, 1, 99, 'AI-EXACT-VARIANT', '2026-11-10');
  const before = mockSandbox.snapshot();
  const response = await Agent.executeTool(
    'query_inventory_stock',
    { materialCode: 'AUD-WIRE-01', page, pageSize: 1 },
    mockSandbox.actor
  );
  successful(response);
  expect(rows(response)).toHaveLength(count);
  expect(rows(response).every((row) => row.materialCode === 'AUD-WIRE-01')).toBe(true);
  expect(response.pagination).toMatchObject({ total: 2, page, pageSize: 1 });
  expect(mockSandbox.snapshot()).toEqual(before);
});

test('an absent exact stock code stays empty while a keyword still supports prefix searches', async () => {
  const missing = await Agent.executeTool(
    'query_inventory_stock',
    { materialCode: 'AUD-WIRE-01-MISSING' },
    mockSandbox.actor
  );
  successful(missing);
  expect(rows(missing)).toEqual([]);
  expect(missing.pagination.total).toBe(0);
  const prefix = await Agent.executeTool(
    'query_inventory_stock',
    { keyword: 'AUD-WIRE', pageSize: 100 },
    mockSandbox.actor
  );
  successful(prefix);
  expect(rows(prefix)).toHaveLength(2);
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

test.each([
  [2, [1801]],
  [3, []],
])(
  'requisition page %s preserves the real two-document total and statistics',
  async (page, ids) => {
    const before = mockSandbox.snapshot();
    const response = await Agent.executeTool(
      'query_purchase_requisitions',
      { keyword: 'PR-AUD', page, pageSize: 1 },
      mockSandbox.actor
    );
    successful(response);
    expect(rows(response).map((row) => row.id)).toEqual(ids);
    expect(response.pagination).toMatchObject({ total: 2, page, pageSize: 1, totalPages: 2 });
    expect(response.data.statistics).toEqual({
      total: 2,
      draftCount: 1,
      submittedCount: 1,
      completedCount: 0,
    });
    expect(response.note).toContain(`第${page}页`);
    expect(mockSandbox.snapshot()).toEqual(before);
    expect(client.createChatCompletion).not.toHaveBeenCalled();
  }
);

test('a requisition query keeps every detail line and uses the same real fields as its normal detail', async () => {
  const lineIds = seedDetailedRequisition();
  mockSandbox.permissions.set(7, ['purchase:requisitions:view', 'purchase:price:view']);
  const before = mockSandbox.snapshot();
  const response = await Agent.executeTool(
    'query_purchase_requisitions',
    { keyword: 'PR-AUD-DRAFT', pageSize: 1 },
    mockSandbox.actor
  );
  successful(response);
  const [record] = rows(response);
  expect(record).toMatchObject({
    id: 1801,
    requisitionNo: 'PR-AUD-DRAFT',
    materialsCount: 4,
    totalAmount: 45.3,
    isFullyOrdered: false,
    isPartiallyOrdered: false,
  });
  expect(record).not.toHaveProperty('materials');
  expect(record.items.map((item) => item.id)).toEqual(lineIds);
  expect(record.items.every((item) => item.orderedQuantity === 0)).toBe(true);
  expect(record.items.slice(0, 2)).toEqual([
    expect.objectContaining({
      materialId: 602,
      materialCode: 'AUD-WIRE-01',
      specification: 'AUD-WIRE-4C',
      unit: '米',
      quantity: 13,
      estimatedPrice: 2.5,
      supplierId: 1,
      supplierName: '测试供应商',
      remarks: '安装位置 A1',
    }),
    expect.objectContaining({
      materialId: 602,
      materialCode: 'AUD-WIRE-01',
      quantity: 4,
      estimatedPrice: 3.2,
      supplierId: 1,
      supplierName: '测试供应商',
      remarks: '安装位置 B1',
    }),
  ]);
  expect(record.items[2]).toMatchObject({
    quantity: 6.25,
    estimatedPrice: 0,
    specification: 'AUD-FINISHED',
    unit: '个',
    supplierId: null,
    supplierName: '暂无设置供应商',
    remarks: '安装位置 C1',
  });
  expect(record.items[3]).toMatchObject({
    materialId: null,
    materialCode: 'AUD-HISTORY',
    specification: 'HISTORY-1',
    quantity: 2.5,
    estimatedPrice: null,
    remarks: '安装位置 D1',
  });
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await requisitions.getRequisition(
    { ...mockSandbox.actor, params: { id: 1801 }, userPermissions: mockSandbox.permissions.get(7) },
    res
  );
  const normalDetail = res.json.mock.calls[0][0];
  expect(normalDetail.success).toBe(true);
  expect(record.items).toEqual(normalDetail.data.items);
  expect(normalDetail.data.materials).toEqual(normalDetail.data.items);
  expect(mockSandbox.snapshot()).toEqual(before);
  expect(client.createChatCompletion).not.toHaveBeenCalled();
});

test('requisition-only permission keeps every quantity, remark and supplier while masking estimates', async () => {
  const lineIds = seedDetailedRequisition();
  mockSandbox.permissions.set(7, ['purchase:requisitions:view']);
  const before = mockSandbox.snapshot();
  const response = await Agent.executeTool(
    'query_purchase_requisitions',
    { keyword: 'PR-AUD-DRAFT' },
    mockSandbox.actor
  );
  successful(response);
  const [record] = rows(response);
  expect(record.totalAmount).toBe('***');
  expect(record.items.map((item) => item.id)).toEqual(lineIds);
  expect(record.items.map((item) => item.quantity)).toEqual([13, 4, 6.25, 2.5]);
  expect(record.items.map((item) => item.remarks)).toEqual([
    '安装位置 A1',
    '安装位置 B1',
    '安装位置 C1',
    '安装位置 D1',
  ]);
  expect(record.items.every((item) => item.estimatedPrice === '***')).toBe(true);
  expect(record.items.every((item) => item.orderedQuantity === 0)).toBe(true);
  expect(record.items[0]).toMatchObject({ supplierId: 1, supplierName: '测试供应商' });
  expect(record.items[2]).toMatchObject({ supplierId: null, supplierName: '暂无设置供应商' });
  expect(record).not.toHaveProperty('materials');
  expect(response.pagination.total).toBe(1);
  expect(mockSandbox.snapshot()).toEqual(before);
  expect(client.createChatCompletion).not.toHaveBeenCalled();
});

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

test.each(['query_sales_orders', 'query_purchase_requisitions'])(
  'an account without the business permission does not run any list SQL: %s',
  async (name) => {
    mockSandbox.permissions.set(7, []);
    const before = mockSandbox.capturedQueries.length;
    expect(await Agent.executeTool(name, {}, mockSandbox.actor)).toMatchObject({
      success: false,
      code: 'FORBIDDEN',
    });
    expect(mockSandbox.capturedQueries).toHaveLength(before);
  }
);
