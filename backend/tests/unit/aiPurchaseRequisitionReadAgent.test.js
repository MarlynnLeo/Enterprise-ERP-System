// Exercise the normal agent boundary with stubbed models and controller responses.
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({
  execute: jest.fn(),
  prepare: jest.fn(),
}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));
jest.mock('../../src/controllers/business/purchase/purchaseRequisitionController', () => ({
  getRequisitions: jest.fn(),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const scopes = require('../../src/services/DataScopeService');
const requisitions = require('../../src/controllers/business/purchase/purchaseRequisitionController');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const { desensitizeDataForUser } = require('../../src/utils/desensitizer');
const actor = { user: { id: 7, username: '采购查询测试员' } };
const line = {
  id: 91,
  materialId: 602,
  materialCode: 'AUD-WIRE-01',
  quantity: 13,
  orderedQuantity: 0,
};
const page = (records) => ({
  success: true,
  data: {
    items: records,
    total: 2,
    page: 1,
    pageSize: 20,
    totalPages: 1,
    statistics: { total: 2, draftCount: 1, submittedCount: 1, completedCount: 0 },
  },
});
const respond = (body) =>
  requisitions.getRequisitions.mockImplementation(async (_req, res) => res.json(body));

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue(['purchase:requisitions:view']);
  scopes.attachRequestScope.mockImplementation(async (request) => {
    request.authzScope = { departmentId: 8 };
  });
  desensitizeDataForUser.mockImplementation(async (data) => data);
});

test('complete requisition lines reach the summary once when duplicate aliases exceed the result limit', async () => {
  const details = Array.from({ length: 40 }, (_, index) => ({
    id: 90001 + index,
    materialId: 602,
    materialCode: 'AUD-WIRE-01',
    materialName: '测试请购物料'.repeat(40),
    specification: 'DETAIL-SPEC '.repeat(18),
    unit: '米',
    unitId: 2,
    quantity: 120.5 + index,
    orderedQuantity: 0,
    estimatedPrice: 10.25 + index,
    supplierId: 1,
    supplierName: '测试供应商',
    remarks: `安装位置 ${index + 1}：${'完整保留行备注'.repeat(35)}`,
  }));
  // Key order differs, while every line and field is identical.
  const alias = details.map((item) => Object.fromEntries(Object.entries(item).reverse()));
  const original = page([
    { id: 1801, requisitionNo: 'PR261108001', status: 'draft', items: details, materials: alias },
  ]);
  expect(JSON.stringify(original).length).toBeGreaterThan(48000);
  respond(original);
  const summary = 'PR261108001草稿共40条明细，数量、备注和估价如下。';
  let modelResult;
  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [
        {
          id: 'requisition-read',
          type: 'function',
          function: {
            name: 'query_purchase_requisitions',
            arguments: JSON.stringify({ keyword: 'PR261108001', pageSize: 20 }),
          },
        },
      ],
    })
    .mockImplementationOnce(async ({ messages }) => {
      modelResult = JSON.parse(messages.find((message) => message.role === 'tool').content);
      return { content: summary, toolCalls: [] };
    });

  const response = await Agent.run({
    userPrompt: '查看刚才创建的采购申请草稿的完整明细',
    request: actor,
  });

  expect(response.toolResult).toMatchObject({
    success: true,
    type: 'purchase_requisitions',
    pagination: { total: 2, page: 1, pageSize: 20 },
  });
  expect(requisitions.getRequisitions.mock.calls[0][0]).toMatchObject({
    authzScope: { departmentId: 8 },
    query: { keyword: 'PR261108001', page: 1, pageSize: 20 },
  });
  const [record] = modelResult.data.items;
  expect(record.id).toBe(1801);
  expect(record.items).toEqual(details);
  expect(record).not.toHaveProperty('materials');
  expect(modelResult.data.statistics).toEqual(original.data.statistics);
  expect(modelResult.pagination.total).toBe(2);
  expect(JSON.stringify(modelResult).length).toBeLessThan(48000);
  expect(JSON.stringify(modelResult).match(/"materialCode":"AUD-WIRE-01"/g)).toHaveLength(40);
  expect(original.data.items[0].materials).toEqual(alias);
  expect(response.reply).toBe(summary);
  expect(response.reply).not.toMatch(/业务操作未完成|结果过多/u);
  const toolDescription = client.createChatCompletion.mock.calls[0][0].tools.find(
    (tool) => tool.function.name === 'query_purchase_requisitions'
  ).function.description;
  expect(toolDescription).toMatch(/准确申请单号|整单所有明细/u);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each([
  ['materials alone', { materials: [line] }],
  ['different quantities', { items: [line], materials: [{ ...line, quantity: 14 }] }],
  ['an additional material line', { items: [line], materials: [line, { ...line, id: 92 }] }],
  [
    'different line order',
    { items: [line, { ...line, id: 92 }], materials: [{ ...line, id: 92 }, line] },
  ],
])('requisition adaptation preserves %s without removing details', async (_label, details) => {
  const record = { id: 1801, requisitionNo: 'PR-AUD-001', ...details };
  respond(page([record]));
  const result = await Agent.executeTool('query_purchase_requisitions', {}, actor);
  expect(result.success).toBe(true);
  expect(result.data.items).toEqual([record]);
  expect(result.pagination.total).toBe(2);
  expect(client.createChatCompletion).not.toHaveBeenCalled();
});

test('different original estimates keep both aliases even when price masking makes them equal', async () => {
  respond(
    page([
      {
        id: 1801,
        items: [{ ...line, estimatedPrice: 2.5 }],
        materials: [{ ...line, estimatedPrice: 4 }],
      },
    ])
  );
  desensitizeDataForUser.mockImplementation(async (data) => {
    for (const record of data.items) {
      for (const details of [record.items, record.materials]) {
        for (const item of details) item.estimatedPrice = '***';
      }
    }
    return data;
  });
  const result = await Agent.executeTool('query_purchase_requisitions', {}, actor);
  expect(result.success).toBe(true);
  expect(result.data.items[0].items).toEqual([{ ...line, estimatedPrice: '***' }]);
  expect(result.data.items[0].materials).toEqual([{ ...line, estimatedPrice: '***' }]);
});

test('an array-shaped requisition page keeps complete lines and its server pagination', async () => {
  respond({
    success: true,
    data: [{ id: 1801, items: [line], materials: [{ ...line }] }],
    pagination: { total: 2, page: 2, pageSize: 1 },
  });
  const result = await Agent.executeTool('query_purchase_requisitions', { page: 2 }, actor);
  expect(result).toMatchObject({
    success: true,
    data: [{ id: 1801, items: [line] }],
    pagination: { total: 2, page: 2, pageSize: 1, totalPages: 2 },
  });
  expect(result.data[0]).not.toHaveProperty('materials');
});
