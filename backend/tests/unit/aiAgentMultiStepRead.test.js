jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({
  queryBom: jest.fn(),
  queryBomDetails: jest.fn(),
  whereUsed: jest.fn(),
  compareBoms: jest.fn(),
  checkBomStock: jest.fn(),
  productCost: jest.fn(),
}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));

const { pool } = require('../../src/config/db');
const materialService = require('../../src/services/materialService');
const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const analysis = require('../../src/services/ai/AIBomAnalysisService');
const materialController = require('../../src/controllers/common/basedata/materialController');

const actor = { user: { id: 7 } };
const toolCall = (id, name, args = {}) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (data) => data
  );
});

test('query_materials 暴露 materialType 与 hasBom 并透传过滤条件到查询服务', async () => {
  materialController.getAllMaterials.mockImplementation(async (req, res) =>
    res.json({
      success: true,
      data: [{ code: 'FG-001', name: '成品A', hasBom: 1 }],
      pagination: { total: 1, page: 1, pageSize: 8 },
      echoQuery: req.query,
    })
  );

  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [
        toolCall('call-1', 'query_materials', { materialType: '成品', hasBom: true, pageSize: 5 }),
      ],
    })
    .mockResolvedValueOnce({
      content: '已查到带启用BOM的成品物料 FG-001。',
      toolCalls: [],
    });

  const result = await Agent.run({ userPrompt: '查几个有BOM的成品物料', request: actor });

  const initialTools = client.createChatCompletion.mock.calls[0][0].tools;
  const queryMaterialsTool = initialTools.find((t) => t.function.name === 'query_materials');
  expect(queryMaterialsTool.function.parameters.properties).toMatchObject({
    materialType: { type: 'string' },
    hasBom: { type: 'boolean' },
  });
  expect(materialController.getAllMaterials.mock.calls[0][0].query).toMatchObject({
    search: '',
    materialType: 'finished_goods',
    hasBom: true,
    page: 1,
    pageSize: 5,
  });
  expect(result.reply).toBe('已查到带启用BOM的成品物料 FG-001。');

  pool.query.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]]);
  await materialService.getAllMaterials(1, 10, { material_type: 'finished_goods', has_bom: true });
  expect(pool.query.mock.calls[0][0]).toContain('m.material_type = ?');
  expect(pool.query.mock.calls[0][0]).toContain(
    'EXISTS (SELECT 1 FROM bom_masters bm WHERE bm.product_id = m.id AND bm.status = 1 AND bm.deleted_at IS NULL)'
  );
  expect(pool.query.mock.calls[0][1]).toEqual(['finished_goods']);

  pool.query.mockResolvedValueOnce([[{ total: 0 }]]).mockResolvedValueOnce([[]]);
  await materialService.getAllMaterials(1, 10, { hasBom: 'false' });
  expect(pool.query.mock.calls[2][0]).toContain(
    'NOT EXISTS (SELECT 1 FROM bom_masters bm WHERE bm.product_id = m.id AND bm.status = 1 AND bm.deleted_at IS NULL)'
  );
});

test('多步只读查询支持连续调用物料、BOM明细与齐套分析，且续调轮次不提供写入工具', async () => {
  materialController.getAllMaterials.mockImplementation(async (_req, res) =>
    res.json({
      success: true,
      data: [
        {
          code: '100199007',
          name: '成品主机',
          specs: 'SPEC-7',
          materialType: 'finished_goods',
          hasBom: 1,
        },
      ],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  analysis.queryBomDetails.mockResolvedValue({
    success: true,
    type: 'bom_details',
    data: {
      product: { code: '100199007', name: '成品主机', specs: 'SPEC-7' },
      bomId: 77,
      version: 'V1.0',
      items: [{ materialCode: 'C-01', materialName: '主板', quantity: 1, unit: '套' }],
    },
  });
  analysis.checkBomStock.mockResolvedValue({
    success: true,
    data: {
      product: { code: '100199007', name: '成品主机' },
      planQuantity: 10,
      feasibleSets: 5,
      shortages: [{ materialCode: 'C-01', required: 10, stock: 5, shortage: 5 }],
    },
  });

  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [
        toolCall('r1', 'query_materials', { materialType: 'finished_goods', hasBom: true }),
      ],
    })
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [
        toolCall('r2-a', 'query_product_bom_details', { productKeyword: '100199007' }),
        toolCall('r2-b', 'check_bom_stock_feasibility', {
          productKeyword: '100199007',
          planQuantity: 10,
        }),
      ],
    })
    .mockResolvedValueOnce({
      content:
        '已查得成品 100199007 的 BOM 明细及 10 台齐套核对结果，当前可齐套 5 台，主板缺口 5 套。',
      toolCalls: [],
    });

  const result = await Agent.run({
    userPrompt: '找一个成品物料，查一下它的BOM明细和生产10台的齐套情况',
    request: actor,
  });

  expect(client.createChatCompletion).toHaveBeenCalledTimes(3);
  const round2Tools = client.createChatCompletion.mock.calls[1][0].tools.map(
    (t) => t.function.name
  );
  const round3Tools = client.createChatCompletion.mock.calls[2][0].tools.map(
    (t) => t.function.name
  );
  expect(round2Tools).toContain('query_product_bom_details');
  expect(round2Tools).toContain('check_bom_stock_feasibility');
  expect(round2Tools).not.toContain('create_material');
  expect(round2Tools).not.toContain('create_purchase_requisition');
  expect(round3Tools).not.toContain('create_material');

  expect(analysis.queryBomDetails).toHaveBeenCalledWith(
    expect.objectContaining({ productKeyword: '100199007' }),
    expect.anything()
  );
  expect(analysis.checkBomStock).toHaveBeenCalledWith(
    expect.objectContaining({ productKeyword: '100199007', planQuantity: 10 }),
    expect.anything()
  );
  expect(result.reply).toContain('当前可齐套 5 台');
  expect(result.toolUsed).toBe(
    'query_materials, query_product_bom_details, check_bom_stock_feasibility'
  );
  expect(result.toolResult).toHaveLength(3);
});

test('只读续调阶段模型尝试调用写入工具时不予执行并安全降级输出', async () => {
  materialController.getAllMaterials.mockImplementation(async (_req, res) =>
    res.json({
      success: true,
      data: [{ code: 'PART-1', name: '电阻', specs: '10K', unitName: '个', stockQuantity: 2 }],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );

  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [toolCall('r1', 'query_materials', { keyword: 'PART-1' })],
    })
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [
        toolCall('r2', 'create_purchase_requisition', { materialKeyword: 'PART-1', quantity: 10 }),
      ],
    });

  const result = await Agent.run({ userPrompt: '查一下 PART-1 库存', request: actor });

  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(result.reply).toBe(
    Agent.renderBusinessResultFallback([{ tool: 'query_materials', result: result.toolResult }])
  );
});

test('达到多轮上限后触发扁平化无工具收尾总结，且上一轮非权限错误被后续同工具成功纠正时保留AI回复', async () => {
  analysis.queryBomDetails
    .mockResolvedValueOnce({
      success: false,
      code: 'MATERIAL_NOT_FOUND',
      message: '未找到物料 WRONG',
    })
    .mockResolvedValueOnce({
      success: true,
      type: 'bom_details',
      data: {
        product: { code: '100199007', name: '成品主机' },
        bomId: 77,
        version: 'V1.0',
        items: [],
      },
    });
  analysis.checkBomStock.mockResolvedValue({
    success: true,
    data: { product: { code: '100199007', name: '成品主机' }, planQuantity: 10, feasibleSets: 10 },
  });
  analysis.productCost.mockResolvedValue({
    success: true,
    data: { product: { code: '100199007' }, totalCost: 120 },
  });

  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [toolCall('r1', 'query_product_bom_details', { productKeyword: 'WRONG' })],
    })
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [toolCall('r2', 'query_product_bom_details', { productKeyword: '100199007' })],
    })
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [
        toolCall('r3', 'check_bom_stock_feasibility', {
          productKeyword: '100199007',
          planQuantity: 10,
        }),
      ],
    })
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [toolCall('r4', 'query_product_cost_analysis', { productKeyword: '100199007' })],
    })
    .mockResolvedValueOnce({
      content: '已改查真实成品 100199007，可齐套 10 台，单位成本 120。',
      toolCalls: [],
    });

  const result = await Agent.run({
    userPrompt: '帮我查成品BOM、10台齐套和成本',
    request: actor,
  });

  expect(client.createChatCompletion).toHaveBeenCalledTimes(5);
  const forcedSummaryOptions = client.createChatCompletion.mock.calls[4][0];
  expect(forcedSummaryOptions.tools).toBeUndefined();
  expect(forcedSummaryOptions.messages.some((m) => Array.isArray(m.tool_calls))).toBe(false);
  expect(result.reply).toBe('已改查真实成品 100199007，可齐套 10 台，单位成本 120。');
});
