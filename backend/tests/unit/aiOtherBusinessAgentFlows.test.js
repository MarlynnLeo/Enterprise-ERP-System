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
jest.mock('../../src/controllers/business/inventory/inventoryStockController', () => ({
  getStockList: jest.fn(),
}));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));
jest.mock('../../src/controllers/business/purchase/purchaseRequisitionController', () => ({
  getRequisitions: jest.fn(),
}));
jest.mock('../../src/controllers/business/production/reportController', () => ({
  getReportDetail: jest.fn(),
}));
jest.mock('../../src/controllers/business/finance/arController', () => ({
  getInvoices: jest.fn(),
}));
jest.mock('../../src/controllers/business/finance/apController', () => ({
  getInvoices: jest.fn(),
}));
jest.mock('../../src/controllers/business/sales/salesOrderController', () => ({
  getSalesOrders: jest.fn(),
}));
jest.mock('../../src/controllers/business/purchase/purchaseOrderController', () => ({
  getOrders: jest.fn(),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const stock = require('../../src/controllers/business/inventory/inventoryStockController');
const materials = require('../../src/controllers/common/basedata/materialController');
const requisitions = require('../../src/controllers/business/purchase/purchaseRequisitionController');
const reporting = require('../../src/controllers/business/production/reportController');
const receivables = require('../../src/controllers/business/finance/arController');
const payables = require('../../src/controllers/business/finance/apController');
const sales = require('../../src/controllers/business/sales/salesOrderController');
const purchase = require('../../src/controllers/business/purchase/purchaseOrderController');
const {
  isBusinessMutationCommand,
  hasUnverifiedBusinessWrite,
} = require('../../src/services/ai/aiBusinessExecutionFacts');
const actor = { user: { id: 7, username: '测试采购员' } };
const call = (name, args = {}, id = name) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const selected = (...toolCalls) => ({ content: '', toolCalls });
const created = (number = 'PR-TEST-001') => ({
  success: true,
  type: 'purchase_requisition_created',
  executed: true,
  operationId: 'test-operation',
  requiresUserAction: true,
  data: {
    requisitionId: 101,
    requisitionNumber: number,
    status: 'draft',
    requester: '测试采购员',
    items: [{ materialCode: 'TEST-WIRE', materialName: '测试线材', quantity: 15, unit: '米' }],
  },
  targetRoute: '/purchase/requisitions',
  targetName: '采购申请',
  message: '采购申请草稿已创建',
});

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (data) => data
  );
  require('../../src/services/DataScopeService').attachRequestScope.mockImplementation(
    async (request) => {
      request.authzScope = { departmentId: 8 };
    }
  );
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [
        {
          materialCode: 'TEST-WIRE',
          materialName: '测试线材',
          quantity: 5,
          availableQuantity: 5,
          unit: '米',
        },
      ],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  materials.getAllMaterials.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ code: 'TEST-WIRE', unitName: '米', status: 1 }],
      pagination: { total: 1, page: 1, pageSize: 100 },
    })
  );
  requisitions.getRequisitions.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ id: 101, requisitionNumber: 'PR-TEST-001', status: 'draft' }],
    })
  );
  sales.getSalesOrders.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: {
        list: [{ id: 33, orderNo: 'SO-TEST-001', status: 'in_production', items: [] }],
        total: 1,
        page: 1,
        pageSize: 8,
      },
    })
  );
  mutations.prepare.mockResolvedValue(created());
});

test('changing purchase filters to an approved status remains a query with a truthful empty result', async () => {
  purchase.getOrders.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: { list: [], total: 0, statistics: { total: 0, overdueCount: 0 } },
      pagination: { total: 0, page: 1, pageSize: 3 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(
        call('query_purchase_orders', {
          startDate: '2026-10-01',
          endDate: '2026-10-31',
          status: 'approved',
          pageSize: 3,
        })
      )
    )
    .mockResolvedValueOnce({
      content: '2026年10月下单且状态为已审核的采购订单共0张。',
      toolCalls: [],
    });
  const response = await Agent.run({
    userPrompt: '改查全部供应商2026年10月下单、已审核的采购订单，第一页每页3条',
    request: actor,
  });
  expect(response.toolUsed).toBe('query_purchase_orders');
  expect(response.toolResult.success).toBe(true);
  expect(response.reply).toContain('0张');
  expect(response.reply).not.toContain('本次尚未执行业务操作');
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('stock lookup continues into the explicitly requested purchase draft with the same deadline', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 15 }))
    )
    .mockResolvedValueOnce({
      content: '已创建采购申请 PR-TEST-001，状态为草稿，请按业务流程提交。',
      toolCalls: [],
    });
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，然后按20米的需求缺口创建采购申请',
    request: actor,
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).toHaveBeenCalledWith(
    'create_purchase_requisition',
    { materialKeyword: 'TEST-WIRE', quantity: 15 },
    expect.objectContaining({
      user: expect.objectContaining({ id: 7 }),
      authzScope: { departmentId: 8 },
    })
  );
  expect(response.toolResult[1].result).toMatchObject({
    executed: true,
    data: { status: 'draft' },
  });
  expect(response.reply).toContain('PR-TEST-001');
  expect(response.reply).toContain('草稿');
  const [initial, planning] = client.createChatCompletion.mock.calls.map(([options]) => options);
  expect(planning.tools.map(({ function: definition }) => definition.name)).toEqual([
    'create_purchase_requisition',
  ]);
  expect(
    initial.tools.some(
      ({ function: definition }) => definition.name === 'create_purchase_requisition'
    )
  ).toBe(false);
  expect(planning.deadline).toBe(initial.deadline);
  expect(planning.signal).toBe(initial.signal);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(3);
});

test('inventory shortage quantity is verified even when the model requests the full demand', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 20 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，然后按20米需求缺口创建采购申请',
    request: actor,
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1].quantity).toBe(15);
  expect(response.toolResult.at(-1).args.quantity).toBe(15);
});

test('inventory shortage never creates a draft when the stock already satisfies the demand', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 10 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，需求3米，有缺口再创建采购申请',
    request: actor,
  });
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/未创建|无需创建/);
});

test('inventory shortage cannot create a different material than the verified stock target', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'OTHER-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，然后按20米需求缺口创建采购申请',
    request: actor,
  });
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.toolResult.at(-1).result.code).toBe('INVENTORY_TARGET_MISMATCH');
});

test('inventory shortage refreshes an incomplete page before calculating all returned locations', async () => {
  stock.getStockList.mockImplementation(async (request, response) => {
    const complete = Number(request.query.pageSize) === 100;
    response.json({
      success: true,
      data: complete
        ? Array.from({ length: 9 }, (_, locationId) => ({
            materialCode: 'TEST-WIRE',
            unit: '米',
            quantity: 1,
            locationId,
          }))
        : [{ materialCode: 'TEST-WIRE', unit: '米', quantity: 5, locationId: 0 }],
      pagination: { total: 9, page: 1, pageSize: complete ? 100 : 8 },
    });
  });
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 的全部库存，然后按20米需求缺口创建采购申请',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(2);
  expect(mutations.prepare.mock.calls[0][1].quantity).toBe(11);
  expect(response.toolResult.at(-1).args.quantity).toBe(11);
});

test('inventory shortage cannot create from a result that is still incomplete after the bounded refresh', async () => {
  stock.getStockList.mockImplementation(async (request, response) => {
    const pageSize = Number(request.query.pageSize);
    response.json({
      success: true,
      data: Array.from({ length: pageSize === 100 ? 100 : 8 }, (_, locationId) => ({
        materialCode: 'TEST-WIRE',
        unit: '米',
        quantity: 1,
        locationId,
      })),
      pagination: { total: 101, page: 1, pageSize },
    });
  });
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 12 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 的全部库存，然后按20米需求缺口创建采购申请',
    request: actor,
  });
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.toolResult.at(-1).result.code).toBe('INVENTORY_RESULT_INCOMPLETE');
});

test('a direct quantity after reading stock retains the requested purchase quantity', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 20 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，再直接创建采购申请，数量20米',
    request: actor,
  });
  expect(mutations.prepare.mock.calls[0][1].quantity).toBe(20);
  expect(response.toolResult.at(-1).args.quantity).toBe(20);
  expect(stock.getStockList).toHaveBeenCalledTimes(1);
});

test('an explicit purchase quantity after material lookup is not blocked by sufficient stock', async () => {
  materials.getAllMaterials.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ code: '3001023004', name: '灰色踏板', unitName: '个', stockQuantity: 1816 }],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  const receipt = created();
  receipt.data.items = [
    { materialCode: '3001023004', materialName: '灰色踏板', quantity: 12, unit: '个' },
  ];
  mutations.prepare.mockResolvedValue(receipt);
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_materials', { keyword: '3001023004' })))
    .mockResolvedValueOnce(
      selected(
        call('create_purchase_requisition', {
          materialKeyword: '3001023004',
          quantity: 12,
          remarks: 'AI流程隔离测试',
        })
      )
    )
    .mockResolvedValueOnce({
      content: '已创建采购申请 PR-TEST-001，数量12个，草稿保留业务审核。',
      toolCalls: [],
    });
  const response = await Agent.run({
    userPrompt: '给物料3001023004直接创建采购申请，数量12个，备注为AI流程隔离测试，请保留业务审核',
    request: actor,
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toEqual({
    materialKeyword: '3001023004',
    quantity: 12,
    remarks: 'AI流程隔离测试',
  });
  expect(stock.getStockList).not.toHaveBeenCalled();
  expect(response.toolResult.at(-1).result.data).toMatchObject({
    status: 'draft',
    items: [{ materialCode: '3001023004', quantity: 12, unit: '个' }],
  });
  const planning = client.createChatCompletion.mock.calls[1][0];
  expect(planning.messages.at(-1).content).not.toMatch(/无缺口不创建/);
  expect(planning.messages.at(-1).content).toContain('按用户指定的申购数量');
  expect(response.reply).not.toMatch(/允许无缺口创建|额外确认/);
});

test('inventory shortage replaces an incorrect model remark with the verified calculation', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(
        call('create_purchase_requisition', {
          materialKeyword: 'TEST-WIRE',
          quantity: 20,
          remarks: '缺口20米',
        })
      )
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({
    quantity: 15,
    remarks: expect.stringContaining('缺口15米'),
  });
  expect(response.reply).toContain('请购缺口15米');
  expect(response.reply).not.toContain('缺口20米');
});

test('inventory shortage verifies an empty stock page against actual material data before creating', async () => {
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [],
      pagination: { total: 0, page: 1, pageSize: 8 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 1 }))
    );
  const response = await Agent.run({
    userPrompt: '查询物料编码 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(materials.getAllMaterials).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1].quantity).toBe(20);
  expect(response.toolResult).toHaveLength(3);
  const planning = client.createChatCompletion.mock.calls[1][0];
  const assistant = planning.messages.find(
    (message) => message.role === 'assistant' && message.tool_calls
  );
  expect(assistant.tool_calls.map((item) => item.id)).toEqual(
    planning.messages
      .filter((message) => message.role === 'tool')
      .map((message) => message.tool_call_id)
  );
  expect(planning.deadline).toBe(client.createChatCompletion.mock.calls[0][0].deadline);
  expect(response.reply).toContain('授权查询范围没有库存余额记录');
});

test.each([{ data: [] }, { data: [{ code: 'TEST-WIRE-OTHER', unitName: '米', status: 1 }] }])(
  'inventory shortage cannot infer zero stock for missing or prefix-only material data: $data',
  async ({ data }) => {
    stock.getStockList.mockImplementation(async (_request, response) =>
      response.json({
        success: true,
        data: [],
        pagination: { total: 0, page: 1, pageSize: 8 },
      })
    );
    materials.getAllMaterials.mockImplementation(async (_request, response) =>
      response.json({
        success: true,
        data,
        pagination: { total: data.length, page: 1, pageSize: 100 },
      })
    );
    client.createChatCompletion.mockResolvedValueOnce(
      selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' }))
    );
    const response = await Agent.run({
      userPrompt: '查询物料编码 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
      request: actor,
    });
    expect(mutations.prepare).not.toHaveBeenCalled();
    expect(response.toolResult.at(-1).result).toMatchObject({
      code: 'INVENTORY_TARGET_MISMATCH',
      executed: false,
    });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  }
);

test('inventory shortage refresh rechecks permissions after the first stock read', async () => {
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ materialCode: 'TEST-WIRE', unit: '米', quantity: 1 }],
      pagination: { total: 9, page: 1, pageSize: 8 },
    })
  );
  permissions.getUserPermissions
    .mockResolvedValueOnce(['*'])
    .mockResolvedValueOnce(['*'])
    .mockResolvedValueOnce(['*'])
    .mockResolvedValue(['purchase:requisitions:create']);
  client.createChatCompletion.mockResolvedValueOnce(
    selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' }))
  );
  const response = await Agent.run({
    userPrompt: '查询物料编码 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.toolResult.at(-1).result.code).toBe('FORBIDDEN');
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test('inventory shortage cancellation during a refresh prevents planning and writing', async () => {
  const controller = new AbortController();
  let reads = 0;
  stock.getStockList.mockImplementation(async (_request, response) => {
    reads += 1;
    if (reads === 2)
      controller.abort(Object.assign(new Error('请求已取消'), { code: 'AI_REQUEST_ABORTED' }));
    response.json({
      success: true,
      data: [{ materialCode: 'TEST-WIRE', unit: '米', quantity: 1 }],
      pagination: { total: reads === 1 ? 9 : 1, page: 1, pageSize: reads === 1 ? 8 : 100 },
    });
  });
  client.createChatCompletion.mockResolvedValueOnce(
    selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' }))
  );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
    signal: controller.signal,
  });
  expect(response.toolResult.at(-1).result).toMatchObject({ code: 'ABORT_ERR', executed: false });
  expect(response.reply).toContain('已取消');
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test('inventory shortage refresh reserves a write within the same four-tool budget', async () => {
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ materialCode: 'TEST-WIRE', unit: '米', quantity: 1 }],
      pagination: { total: 9, page: 1, pageSize: 8 },
    })
  );
  client.createChatCompletion.mockResolvedValueOnce(
    selected(
      call('query_inventory_stock', { keyword: 'TEST-WIRE' }),
      call('query_purchase_requisitions', { keyword: 'PR-TEST-001' }),
      call('system_navigation', { pageName: '采购申请' })
    )
  );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请，再看现有草稿',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(1);
  expect(response.toolResult).toHaveLength(4);
  expect(response.toolResult.at(-1).result.code).toBe('INVENTORY_RESULT_INCOMPLETE');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('inventory shortage does not treat a filtered empty stock page as zero total stock', async () => {
  stock.getStockList.mockImplementation(async (request, response) =>
    response.json({
      success: true,
      data: request.query.stockStatus
        ? []
        : [{ materialCode: 'TEST-WIRE', unit: '米', quantity: 5 }],
      pagination: {
        total: request.query.stockStatus ? 0 : 1,
        page: 1,
        pageSize: request.query.pageSize,
      },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(call('query_inventory_stock', { keyword: 'TEST-WIRE', stockStatus: 'low' }))
    )
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 20 }))
    );
  const response = await Agent.run({
    userPrompt: '查询物料编码 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(2);
  expect(materials.getAllMaterials).not.toHaveBeenCalled();
  expect(response.toolResult.at(-1).args.quantity).toBe(15);
});

test('zero inventory shortage retains a separately authorized deletion', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('delete_purchase_requisition', { requisitionNumber: 'PR-TEST-001' }))
    );
  mutations.prepare.mockResolvedValue({
    success: true,
    executed: true,
    type: 'purchase_requisition_deleted',
    data: { requisitionNumber: 'PR-TEST-001' },
    message: '采购申请草稿已删除',
  });
  const response = await Agent.run({
    userPrompt:
      '查询 TEST-WIRE 库存，需求3米，有缺口再创建采购申请，并删除采购申请草稿 PR-TEST-001',
    request: actor,
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][0]).toBe('delete_purchase_requisition');
  expect(
    client.createChatCompletion.mock.calls[1][0].tools.map(
      ({ function: definition }) => definition.name
    )
  ).toEqual(['delete_purchase_requisition']);
  expect(response.reply).toContain('未创建请购草稿');
  expect(response.reply).toContain('已删除');
});

test('inventory shortage rejects a model-selected stock target absent from the original request', async () => {
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ materialCode: 'OTHER-WIRE', unit: '米', quantity: 5 }],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'OTHER-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'OTHER-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(response.toolResult.at(-1).result.code).toBe('INVENTORY_TARGET_MISMATCH');
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test('inventory shortage for all warehouses removes an unrequested model location filter', async () => {
  stock.getStockList.mockImplementation(async (request, response) =>
    response.json({
      success: true,
      data: [
        {
          materialCode: 'TEST-WIRE',
          unit: '米',
          quantity: 5,
          locationId: 2,
          locationName: '原料仓',
        },
        ...(request.query.locationId
          ? []
          : [
              {
                materialCode: 'TEST-WIRE',
                unit: '米',
                quantity: 2,
                locationId: 3,
                locationName: '备用仓',
              },
            ]),
      ],
      pagination: {
        total: request.query.locationId ? 1 : 2,
        page: 1,
        pageSize: request.query.pageSize,
      },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(call('query_inventory_stock', { keyword: 'TEST-WIRE', locationId: 2 }))
    )
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 的全部仓库库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(2);
  expect(stock.getStockList.mock.calls[1][0].query.locationId).toBeUndefined();
  expect(response.toolResult.at(-1).args.quantity).toBe(13);
});

test('an explicitly negated shortage calculation retains a direct purchase quantity', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 20 }))
    );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，不要按缺口，直接创建采购申请20米',
    request: actor,
  });
  expect(mutations.prepare.mock.calls[0][1].quantity).toBe(20);
  expect(response.toolResult.at(-1).args.quantity).toBe(20);
});

test('inventory shortage returns a failed receipt for a non-string model target', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 123, quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(response.toolResult.at(-1).result).toMatchObject({
    code: 'INVENTORY_TARGET_MISMATCH',
    executed: false,
  });
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('inventory shortage preserves an explicit user remark while correcting the model quantity', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(
        call('create_purchase_requisition', {
          materialKeyword: 'TEST-WIRE',
          quantity: 20,
          remarks: '紧急生产，缺口20米',
        })
      )
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请，备注“紧急生产”',
    request: actor,
  });
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({ quantity: 15, remarks: '紧急生产' });
  expect(response.reply).toContain('请购缺口15米');
});

test('inventory shortage rejects a fuzzy result with no exact requested identity', async () => {
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [
        {
          materialCode: 'OTHER-WIRE',
          materialName: 'TEST-WIRE系列另一种线材',
          unit: '米',
          quantity: 5,
        },
      ],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'OTHER-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(response.toolResult.at(-1).result.code).toBe('INVENTORY_TARGET_MISMATCH');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('inventory shortage respects all-stock wording and a negated single warehouse name', async () => {
  stock.getStockList.mockImplementation(async (request, response) =>
    response.json({
      success: true,
      data: [
        {
          materialCode: 'TEST-WIRE',
          unit: '米',
          quantity: 5,
          locationId: 2,
          locationName: '成品库',
        },
        ...(request.query.locationId
          ? []
          : [
              {
                materialCode: 'TEST-WIRE',
                unit: '米',
                quantity: 2,
                locationId: 3,
                locationName: '原料仓',
              },
            ]),
      ],
      pagination: {
        total: request.query.locationId ? 1 : 2,
        page: 1,
        pageSize: request.query.pageSize,
      },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(call('query_inventory_stock', { keyword: 'TEST-WIRE', locationId: 2 }))
    )
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 的全部库存，不要只算成品库，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(2);
  expect(response.toolResult.at(-1).args.quantity).toBe(13);
});

test('inventory shortage retains a warehouse ID explicitly requested by the user', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(call('query_inventory_stock', { keyword: 'TEST-WIRE', locationId: 2 }))
    )
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 20 }))
    );
  const response = await Agent.run({
    userPrompt: '查询 TEST-WIRE 在仓库ID为2的库存，需求20米，按缺口创建采购申请',
    request: actor,
  });
  expect(stock.getStockList).toHaveBeenCalledTimes(1);
  expect(response.toolResult.at(-1).args.quantity).toBe(15);
});

test('two material lookups and two purchase drafts stay within the four operation bound', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(
        call('query_inventory_stock', { keyword: 'TEST-WIRE' }, 'wire'),
        call('query_inventory_stock', { keyword: 'TEST-SHELL' }, 'shell')
      )
    )
    .mockResolvedValueOnce(
      selected(
        call(
          'create_purchase_requisition',
          { materialKeyword: 'TEST-WIRE', quantity: 15 },
          'buy-wire'
        ),
        call(
          'create_purchase_requisition',
          { materialKeyword: 'TEST-SHELL', quantity: 3 },
          'buy-shell'
        )
      )
    );
  mutations.prepare
    .mockResolvedValueOnce(created('PR-WIRE'))
    .mockResolvedValueOnce(created('PR-SHELL'));
  const response = await Agent.run({
    userPrompt: '先查 TEST-WIRE 和 TEST-SHELL 库存，然后分别创建采购申请，线材15米，外壳3个',
    request: actor,
  });
  expect(response.toolResult).toHaveLength(4);
  expect(mutations.prepare).toHaveBeenCalledTimes(2);
  expect(response.reply).toContain('PR-WIRE');
  expect(response.reply).toContain('PR-SHELL');
});

test('looking up a requested draft can continue into its deletion', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(call('query_purchase_requisitions', { keyword: 'PR-TEST-001' }))
    )
    .mockResolvedValueOnce(
      selected(call('delete_purchase_requisition', { requisitionNumber: 'PR-TEST-001' }))
    );
  mutations.prepare.mockResolvedValue({
    success: true,
    executed: true,
    type: 'purchase_requisition_deleted',
    data: { requisitionNumber: 'PR-TEST-001' },
    message: '采购申请草稿已删除',
  });
  const response = await Agent.run({
    userPrompt: '先查采购申请 PR-TEST-001，再删除这个草稿',
    request: actor,
  });
  expect(mutations.prepare).toHaveBeenCalledWith(
    'delete_purchase_requisition',
    { requisitionNumber: 'PR-TEST-001' },
    expect.anything()
  );
  expect(response.reply).toContain('删除');
});

test.each([
  '已创建采购申请 PR-FAKE-999。',
  '采购申请创建成功，单号 PR-FAKE-999。',
  '已为你生成了请购单 PR-FAKE-999。',
  '已提交采购订单 PR-FAKE-999。',
  '库存出库已完成，单号 PR-FAKE-999。',
  'Successfully created purchase requisition PR-FAKE-999.',
  '已按你的要求创建采购申请 PR-FAKE-999。',
  '已将采购申请保存成功，单号 PR-FAKE-999。',
  '成功创建了采购申请 PR-FAKE-999。',
  '采购申请创建好了，单号 PR-FAKE-999。',
  'Purchase requisition PR-FAKE-999 created successfully.',
])('a query summary cannot replace real receipts with a fabricated write: %s', async (content) => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce({ content, toolCalls: [] });
  const response = await Agent.run({ userPrompt: '查一下 TEST-WIRE 库存', request: actor });
  expect(response.reply).not.toContain('PR-FAKE-999');
  expect(response.reply).toContain('TEST-WIRE');
  expect(response.toolResult).toMatchObject({ success: true });
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a tool-free write claim is reported as unexecuted and never becomes business data', async () => {
  client.createChatCompletion.mockResolvedValue({
    content: '已创建采购申请 PR-FAKE-999。',
    toolCalls: [],
  });
  const response = await Agent.run({
    userPrompt: '帮我创建采购申请，TEST-WIRE 15米',
    request: actor,
  });
  expect(response.reply).not.toContain('PR-FAKE-999');
  expect(response.reply).toMatch(/尚未|未完成|未创建/);
  expect(response.toolUsed).toBeNull();
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a model cannot write a guessed shortage before the requested stock verification', async () => {
  client.createChatCompletion.mockResolvedValue(
    selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 20 }))
  );
  const response = await Agent.run({
    userPrompt: '先查询 TEST-WIRE 库存，然后按20米需求缺口创建采购申请',
    request: actor,
  });
  expect(response.toolResult).toMatchObject({
    success: false,
    code: 'INVENTORY_READ_REQUIRED',
    executed: false,
  });
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('read requests offer no writes and retain an ordinary truthful explanation', async () => {
  client.createChatCompletion.mockResolvedValue({
    content: '采购申请先保存草稿，再在业务页面提交审核。',
    toolCalls: [],
  });
  const response = await Agent.run({ userPrompt: '采购申请如何审核？', request: actor });
  expect(response.reply).toBe('采购申请先保存草稿，再在业务页面提交审核。');
  expect(
    client.createChatCompletion.mock.calls[0][0].tools.some(
      ({ function: definition }) => Agent.TOOLS[definition.name].mutation
    )
  ).toBe(false);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('an unsupported sales write gives a truthful business handoff', async () => {
  client.createChatCompletion.mockResolvedValue(
    selected(call('system_navigation', { pageName: '销售订单' }))
  );
  const response = await Agent.run({
    userPrompt: '帮我创建销售订单，TEST-FG 10个',
    request: actor,
  });
  expect(response.toolResult).toMatchObject({
    type: 'navigation',
    executed: false,
    requiresUserAction: true,
  });
  expect(response.reply).toMatch(/尚未执行|未执行/);
  expect(response.reply).toContain('/sales/orders');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each([
  '帮我取消销售订单SO-TEST-001',
  '关闭销售订单SO-TEST-001',
  '幫我取消銷售訂單SO-TEST-001',
  'Cancel sales order SO-TEST-001',
])(
  'a sales state-change request continues from its read to real navigation: %s',
  async (userPrompt) => {
    client.createChatCompletion
      .mockResolvedValueOnce(selected(call('query_sales_orders', { keyword: 'SO-TEST-001' })))
      .mockResolvedValueOnce(selected(call('system_navigation', { pageName: '销售订单' })));
    const response = await Agent.run({ userPrompt, request: actor });
    expect(response.toolResult).toEqual([
      expect.objectContaining({
        tool: 'query_sales_orders',
        result: expect.objectContaining({ success: true }),
      }),
      expect.objectContaining({
        tool: 'system_navigation',
        result: expect.objectContaining({
          success: true,
          type: 'navigation',
          targetRoute: '/sales/orders',
          executed: false,
          requiresUserAction: true,
        }),
      }),
    ]);
    expect(response.reply).toMatch(/尚未执行|未执行/);
    expect(response.reply).toContain('/sales/orders');
    expect(mutations.prepare).not.toHaveBeenCalled();
    expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
    const [initial, navigationPlan] = client.createChatCompletion.mock.calls.map(
      ([options]) => options
    );
    expect(navigationPlan.tools.map(({ function: definition }) => definition.name)).toEqual([
      'system_navigation',
    ]);
    expect(navigationPlan.deadline).toBe(initial.deadline);
    expect(navigationPlan.signal).toBe(initial.signal);
  }
);

test('navigation permission is checked again after a sales lookup', async () => {
  permissions.getUserPermissions
    .mockResolvedValueOnce(['*'])
    .mockResolvedValueOnce(['*'])
    .mockResolvedValue([]);
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_sales_orders', { keyword: 'SO-TEST-001' })))
    .mockResolvedValueOnce(selected(call('system_navigation', { pageName: '销售订单' })));
  const response = await Agent.run({ userPrompt: '帮我取消销售订单SO-TEST-001', request: actor });
  expect(response.toolResult[1].result).toMatchObject({ success: false, code: 'FORBIDDEN' });
  expect(response.reply).toMatch(/权限/);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a tool-free cancellation claim is replaced by the actual navigation receipt', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce({ content: '已取消销售订单SO-FAKE-999。', toolCalls: [] })
    .mockResolvedValueOnce(selected(call('system_navigation', { pageName: '销售订单' })));
  const response = await Agent.run({ userPrompt: '帮我取消销售订单SO-TEST-001', request: actor });
  expect(response.toolResult).toMatchObject({
    type: 'navigation',
    executed: false,
    requiresUserAction: true,
  });
  expect(response.reply).not.toContain('SO-FAKE-999');
  expect(response.reply).toMatch(/未执行/);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a navigation-only continuation cannot substitute a purchase write', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_sales_orders', { keyword: 'SO-TEST-001' })))
    .mockResolvedValueOnce(
      selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 15 }))
    );
  const response = await Agent.run({ userPrompt: '帮我取消销售订单SO-TEST-001', request: actor });
  expect(response.reply).toMatch(/尚未执行|未执行/);
  expect(response.toolUsed).toBe('query_sales_orders');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each([
  '不要取消销售订单SO-TEST-001',
  '请别关闭销售订单SO-TEST-001',
  '销售订单如何取消？',
  '查一下已取消的销售订单',
  '你好',
])(
  'a negation, question, query or greeting does not initiate a new handoff: %s',
  async (userPrompt) => {
    const content = '可以按实际业务流程核对，当前未执行修改。';
    client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });
    const response = await Agent.run({ userPrompt, request: actor });
    expect(response.reply).toBe(content);
    expect(isBusinessMutationCommand(userPrompt)).toBe(false);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);

test.each([
  '已为你取消销售订单SO-TEST-001。',
  '已关闭销售订单SO-TEST-001。',
  'Sales order SO-TEST-001 cancelled successfully.',
])('an unsupported cancellation completion is not treated as a query fact: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(true);
});

test.each([
  '销售订单当前状态为已取消。',
  '销售订单当前显示为已关闭状态。',
  '| 销售订单 | 状态 |\n|---|---|\n| SO-TEST-001 | 已取消 |',
])('existing cancellation state is still a descriptive query fact: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(false);
});

test('a failed stock read stops purchase planning and retains its error', async () => {
  stock.getStockList.mockImplementation(async (_request, response) =>
    response.status(403).json({
      success: false,
      code: 'FORBIDDEN',
      message: '不能读取该库存范围',
    })
  );
  client.createChatCompletion.mockResolvedValue(
    selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' }))
  );
  const response = await Agent.run({ userPrompt: '查询库存后按缺口创建采购申请', request: actor });
  expect(response.reply).toContain('不能读取该库存范围');
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('revoked write permissions after a successful read prevent a purchase operation', async () => {
  permissions.getUserPermissions
    .mockResolvedValueOnce(['*'])
    .mockResolvedValueOnce(['*'])
    .mockResolvedValue([]);
  client.createChatCompletion.mockResolvedValue(
    selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' }))
  );
  const response = await Agent.run({
    userPrompt: '查库存然后创建采购申请 TEST-WIRE 15米',
    request: actor,
  });
  expect(response.reply).toContain('权限');
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test('purchase planning cannot substitute an unrequested BOM change', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce(
      selected(
        call('delete_bom_material', {
          productKeyword: 'TEST-FG',
          targetMaterialKeyword: 'TEST-WIRE',
        })
      )
    );
  const response = await Agent.run({
    userPrompt: '查库存然后创建采购申请 TEST-WIRE 15米',
    request: actor,
  });
  expect(response.reply).toMatch(/范围|未完成/);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('planning failure retains the stock facts and does not claim a purchase exists', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockRejectedValueOnce(
      Object.assign(new Error('Model unavailable'), { code: 'AI_SERVICE_UNAVAILABLE' })
    );
  const response = await Agent.run({
    userPrompt: '查库存然后创建采购申请 TEST-WIRE 15米',
    request: actor,
  });
  expect(response.reply).toContain('TEST-WIRE');
  expect(response.reply).toMatch(/尚未|未完成/);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a no-deficit decision preserves the read receipt without making a draft', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_inventory_stock', { keyword: 'TEST-WIRE' })))
    .mockResolvedValueOnce({
      content: '需求为3米，可用库存5米，暂无缺口，无需创建采购申请。',
      toolCalls: [],
    });
  const response = await Agent.run({
    userPrompt: '查 TEST-WIRE 库存，需求3米，有缺口再创建采购申请',
    request: actor,
  });
  expect(response.reply).toContain('5');
  expect(response.reply).toMatch(/未|无需/);
  expect(response.toolResult).toMatchObject({ success: true });
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('four completed reads leave a bounded, explicitly unexecuted follow-up', async () => {
  client.createChatCompletion.mockResolvedValue(
    selected(
      ...[1, 2, 3, 4].map((id) =>
        call('query_inventory_stock', { keyword: `TEST-${id}` }, `read-${id}`)
      )
    )
  );
  const response = await Agent.run({
    userPrompt: '查四种物料库存，然后分别创建采购申请',
    request: actor,
  });
  expect(response.toolResult).toHaveLength(4);
  expect(response.reply).toMatch(/未完成|尚未|未执行/);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a pending commit result remains recoverable without a second model summary', async () => {
  client.createChatCompletion.mockResolvedValue(
    selected(call('create_purchase_requisition', { materialKeyword: 'TEST-WIRE', quantity: 15 }))
  );
  mutations.prepare.mockRejectedValue(
    Object.assign(new Error('Commit uncertain'), {
      code: 'OPERATION_FAILED',
      operationId: 'pending-operation',
      transactionCommitted: null,
    })
  );
  const response = await Agent.run({ userPrompt: '创建采购申请 TEST-WIRE 15米', request: actor });
  expect(response.toolResult).toMatchObject({
    success: false,
    operationId: 'pending-operation',
    transactionCommitted: null,
  });
  expect(response.reply).toMatch(/核对|确认|核实/);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test('report queries use the requested page, operator, task and date window', async () => {
  reporting.getReportDetail.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: { list: [{ reportNo: 'REPORT-PAGE-2', defectiveQuantity: 2, actualHours: 1.5 }] },
      pagination: { total: 12, page: 2, pageSize: 4 },
    })
  );
  const response = await Agent.executeTool(
    'query_production_reporting',
    {
      operator: '测试操作工',
      taskId: 19,
      page: 2,
      pageSize: 4,
      startDate: '2026-11-01',
      endDate: '2026-11-06',
    },
    actor
  );
  expect(reporting.getReportDetail.mock.calls[0][0].query).toMatchObject({
    page: 2,
    pageSize: 4,
    operator: '测试操作工',
    taskId: 19,
    startDate: '2026-11-01',
    endDate: '2026-11-06',
  });
  expect(response).toMatchObject({ success: true, pagination: { page: 2, total: 12 } });
  expect(response.note).toContain('第2页');
});

test.each([
  { page: 0 },
  { page: 1.5 },
  { pageSize: 101 },
  { startDate: '2026-02-30' },
  { startDate: '2026-11-06', endDate: '2026-11-01' },
])('invalid reporting filters stop before business access: %j', async (args) => {
  const response = await Agent.executeTool('query_production_reporting', args, actor);
  expect(response).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  expect(reporting.getReportDetail).not.toHaveBeenCalled();
});

test('finance overview preserves each invoice page and its filters without inventing totals', async () => {
  receivables.getInvoices.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ invoiceNo: 'AR-2', amount: 40 }],
      pagination: { total: 9, page: 2, pageSize: 4 },
    })
  );
  payables.getInvoices.mockImplementation(async (_request, response) =>
    response.json({
      success: true,
      data: [{ invoiceNo: 'AP-2', amount: 30 }],
      pagination: { total: 7, page: 2, pageSize: 4 },
    })
  );
  const response = await Agent.executeTool(
    'query_finance_overview',
    { keyword: 'TEST-PARTNER', page: 2, pageSize: 4 },
    actor
  );
  expect(response).toMatchObject({
    success: true,
    data: {
      receivables: { pagination: { total: 9, page: 2 } },
      payables: { pagination: { total: 7, page: 2 } },
    },
  });
  for (const controller of [receivables, payables]) {
    expect(controller.getInvoices.mock.calls[0][0].query).toMatchObject({
      keyword: 'TEST-PARTNER',
      page: 2,
      pageSize: 4,
      limit: 4,
    });
  }
  const reply = Agent.renderBusinessResultFallback([
    { tool: 'query_finance_overview', result: response },
  ]);
  expect(reply).toContain('当前页记录数');
  expect(reply).not.toMatch(/全公司|总额/);
});
