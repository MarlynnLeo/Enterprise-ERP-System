jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({
  queryBom: jest.fn(),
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
jest.mock('../../src/controllers/business/quality/inspectionController', () => ({
  getIncomingInspections: jest.fn(),
  getProcessInspections: jest.fn(),
  getFinalInspections: jest.fn(),
}));
jest.mock('../../src/controllers/business/production/reportController', () => ({
  getReportDetail: jest.fn(),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const analysis = require('../../src/services/ai/AIBomAnalysisService');
const materialController = require('../../src/controllers/common/basedata/materialController');
const inspectionController = require('../../src/controllers/business/quality/inspectionController');
const reportController = require('../../src/controllers/business/production/reportController');
const { mapKeysToCamel } = require('../../src/utils/fieldMap');
const actor = { user: { id: 7 } };
const fallback = (tool, result) => Agent.renderBusinessResultFallback([{ tool, result }]);
const selectTool = (name, args = {}) => ({
  content: '',
  toolCalls: [
    { id: 'selected', type: 'function', function: { name, arguments: JSON.stringify(args) } },
  ],
});

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (data) => data
  );
});

test('a failed model summary preserves actual camelCase material stock and units', async () => {
  materialController.getAllMaterials.mockImplementation(async (_req, res) =>
    res.json({
      success: true,
      data: [
        mapKeysToCamel({
          code: 'PART',
          name: '零件',
          specs: 'S1',
          unit_name: '个',
          safety_stock: 5,
          stock_quantity: 42,
        }),
      ],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(selectTool('query_materials', { keyword: 'PART' }))
    .mockRejectedValueOnce(Object.assign(new Error('Summary unavailable'), { code: 'ETIMEDOUT' }));
  const result = await Agent.run({ userPrompt: '查询PART的安全库存与当前库存', request: actor });
  expect(result.toolResult.data[0]).toMatchObject({ safetyStock: 5, stockQuantity: 42 });
  expect(result.reply).toContain('| 个 | 5 | 42 |');
});

test.each([
  ['{"name":"query_materials","arguments":{"keyword":"PART"}}', []],
  ['```json\n{"tool":"query_materials","arguments":{"keyword":"PART"}}\n```', []],
  ['{"function_call":{"name":"query_materials","arguments":"{}"}}', []],
  ['{"tool_calls":[{"type":"function","function":{"name":"query_materials","arguments":"{}"}}]}', []],
  ['{"type":"function","function":{"name":"query_materials","arguments":"{}"}}', []],
  ['[{"name":"query_materials","arguments":{"keyword":"PART"}}]', []],
  ['查询结果。<｜DSML｜invoke name="query_materials">协议</｜DSML｜invoke>', []],
  ['查询结果。<tool_call>{"name":"query_materials"}</tool_call>', []],
  ['查询结果。<invoke name="query_materials"><parameter name="keyword">PART</parameter></invoke>', []],
  ['库存是 42 个。', selectTool('query_materials', { keyword: 'PART' }).toolCalls],
])('a query summary cannot return another tool plan: %s', async (content, toolCalls) => {
  materialController.getAllMaterials.mockImplementation(async (_req, res) =>
    res.json({
      success: true,
      data: [{ code: 'PART', name: '零件', specs: 'S1', unitName: '个', stockQuantity: 42 }],
      pagination: { total: 1, page: 1, pageSize: 8 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(selectTool('query_materials', { keyword: 'PART' }))
    .mockResolvedValueOnce({ content, toolCalls });

  const result = await Agent.run({ userPrompt: '查询 PART 的库存', request: actor });

  expect(result.reply).toBe(fallback('query_materials', result.toolResult));
  expect(result.toolResult.data[0]).toMatchObject({ code: 'PART', stockQuantity: 42 });
  expect(materialController.getAllMaterials).toHaveBeenCalledTimes(1);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
});

test.each([
  '{"name":"零件","stockQuantity":42}',
  '[{"code":"PART","stockQuantity":42}]',
  '原始业务数据：\n```json\n{"name":"零件","stockQuantity":42}\n```',
  '{"tool":"电动扳手","stockQuantity":42}',
  '{"name":"零件","description":"供应商原始字段 <parameter>","stockQuantity":42}',
  '原始业务数据：\n```json\n{"name":"零件","description":"供应商原始字段 <invoke>","stockQuantity":42}\n```',
])('a legitimate business JSON query summary is retained: %s', async (content) => {
  materialController.getAllMaterials.mockImplementation(async (_req, res) =>
    res.json({ success: true, data: [{ code: 'PART', name: '零件', stockQuantity: 42 }] })
  );
  client.createChatCompletion
    .mockResolvedValueOnce(selectTool('query_materials', { keyword: 'PART' }))
    .mockResolvedValueOnce({ content, toolCalls: [] });

  const result = await Agent.run({ userPrompt: '查询 PART 库存，返回原始 JSON', request: actor });

  expect(result.reply).toBe(content);
  expect(result.toolResult.data[0]).toMatchObject({ code: 'PART', stockQuantity: 42 });
  expect(materialController.getAllMaterials).toHaveBeenCalledTimes(1);
});

test('equipment summaries retain the responsible person', () => {
  expect(
    fallback('query_equipment', {
      success: true,
      data: [{ code: 'EQ-1', name: '设备', responsiblePerson: '王师傅' }],
    })
  ).toContain('王师傅');
});

test.each([
  [
    'query_purchase_requisitions',
    { id: 91, requisitionNumber: 'PR-91', requester: '审核员', quantity: 3, status: 'draft' },
    'PR-91',
  ],
  [
    'query_purchase_orders',
    { id: 91, orderNumber: 'PO-91', supplierName: '供货商', quantity: 3 },
    'PO-91',
  ],
  [
    'query_purchase_receipts',
    {
      id: 91,
      receiptNo: 'RC-91',
      materialName: '零件',
      qualifiedQuantity: 0,
      purchaseOrderNo: 'PO-91',
    },
    'RC-91',
  ],
  [
    'query_quality_inspections',
    {
      id: 91,
      inspectionNo: 'QI-91',
      materialName: '电线',
      qualifiedQuantity: 3,
      batchNumber: 'LOT-91',
      inspectionResult: '合格',
    },
    'QI-91',
  ],
  [
    'query_production_reporting',
    { id: 91, reportNo: 'RP-91', operatorName: '操作工', quantity: 3 },
    'RP-91',
  ],
])('%s summaries use business document numbers before database IDs', (tool, row, number) => {
  const reply = fallback(tool, { success: true, data: { list: [row] } });
  expect(reply).toContain(tool === 'query_purchase_orders' ? `| ${number} |` : `**${number}**`);
  expect(reply).not.toContain('**91**');
  for (const value of [
    row.supplierName,
    row.materialName,
    row.operatorName,
    row.purchaseOrderNo,
    row.batchNumber,
    row.inspectionResult,
  ]) {
    if (value) expect(reply).toContain(value);
  }
  if (row.qualifiedQuantity === 0) expect(reply).toContain('| 0 |');
});

test.each([
  [{ orderNo: 'PO-CURRENT', orderNumber: 'PO-ALIAS' }, 'PO-CURRENT'],
  [{ orderNumber: 'PO-LEGACY' }, 'PO-LEGACY'],
  [{}, '-'],
])('purchase order fallback uses business number fields without substituting a database ID: %j', (fields, number) => {
  const reply = fallback('query_purchase_orders', {
    success: true,
    data: { list: [{ id: 91, ...fields, supplierName: '供货商' }] },
  });

  expect(reply).toContain(`| ${number} | 供货商 |`);
  expect(reply).not.toContain('| 91 |');
  if (fields.orderNo && fields.orderNumber) expect(reply).not.toContain(fields.orderNumber);
});

test('masked sales totals and line prices remain masked in fallback replies', () => {
  const reply = fallback('query_sales_orders', {
    success: true,
    data: [
      {
        orderNo: 'SO-1',
        totalAmount: '***',
        status: 'confirmed',
        items: [{ materialCode: 'PART', quantity: 1, unitPrice: '***', amount: '***' }],
      },
    ],
  });
  expect(reply.match(/\| \*\*\* \|/g)).toHaveLength(2);
  expect(reply).toContain('| *** | *** |');
  expect(reply).not.toMatch(/NaN|Infinity|¥\*\*\*/);
});

test('numeric sales prices remain formatted while absent or invalid amounts stay absent', () => {
  const reply = fallback('query_sales_orders', {
    success: true,
    data: [
      {
        orderNo: 'SO-2',
        totalAmount: 1200.5,
        items: [
          { materialCode: 'PART-A', quantity: 1, unitPrice: 0, amount: 0 },
          { materialCode: 'PART-B', quantity: 1, unitPrice: null, amount: 'invalid' },
        ],
      },
    ],
  });
  expect(reply).toContain('¥1,200.50');
  expect(reply).toContain('| ¥0.00 | ¥0.00 |');
  expect(reply).toContain('| - | - |');
  expect(reply).not.toMatch(/NaN|Infinity/);
});

test('masked cost fields retain their masking and missing prices retain their status', () => {
  const reply = fallback('query_product_cost_analysis', {
    success: true,
    data: {
      knownMaterialCost: '***',
      complete: false,
      missingPriceCount: 1,
      items: [
        { materialCode: 'WIRE', quantity: 1, unit: '米', unitCost: '***', subtotal: '***' },
        { materialCode: 'PART', quantity: 1, unitCost: null, subtotal: null },
      ],
    },
  });
  expect(reply).toContain('***');
  expect(reply).toContain('未维护');
  expect(reply).not.toMatch(/NaN|Infinity/);
});

test('reverse usage counts BOMs and references separately and preserves meter units', () => {
  const reply = fallback('query_material_where_used', {
    success: true,
    data: {
      material: { code: 'WIRE', name: '电线' },
      productCount: 1,
      bomCount: 1,
      referenceCount: 2,
      directParents: [
        { productCode: 'PRODUCT', productName: '成品', version: 'V1', quantity: 1, unit: '米' },
        { productCode: 'PRODUCT', productName: '成品', version: 'V1', quantity: 2, unit: '米' },
      ],
    },
  });
  expect(reply).toContain('**1** 份当前有效已审核 BOM');
  expect(reply).toContain('**2** 处直接引用');
  expect(reply).toContain('1 米');
  expect(reply).toContain('2 米');
});

test('reverse usage totals remain true when returned references are truncated', () => {
  const reply = fallback('query_material_where_used', {
    success: true,
    data: {
      productCount: 9,
      bomCount: 9,
      referenceCount: 60,
      hasMore: true,
      directParents: [{ productCode: 'P1', bomId: 11, quantity: 1, unit: '米' }],
    },
  });
  expect(reply).toContain('**9** 份当前有效已审核 BOM');
  expect(reply).toContain('**60** 处直接引用');
});

test('failed or ambiguous summaries list distinct candidate codes instead of selecting one', async () => {
  const candidates = [
    { id: 1, code: 'PRODUCT-A', name: '成品甲', specs: '同型号' },
    { id: 2, code: 'PRODUCT-B', name: '成品乙', specs: '同型号' },
    { id: 1, code: 'PRODUCT-A', name: '成品甲', specs: '同型号' },
  ];
  analysis.queryBom.mockResolvedValue({
    success: false,
    code: 'AMBIGUOUS_MATERIAL',
    message: '请指定准确物料编码',
    candidates,
    hasMoreCandidates: true,
  });
  client.createChatCompletion
    .mockResolvedValueOnce(selectTool('query_product_bom_material', { productKeyword: '同型号' }))
    .mockRejectedValueOnce(new Error('Summary unavailable'));
  const result = await Agent.run({ userPrompt: '查询同型号BOM', request: actor });
  expect(result.reply).toContain('**PRODUCT-A**');
  expect(result.reply).toContain('**PRODUCT-B**');
  expect(result.reply.match(/\*\*PRODUCT-A\*\*/g)).toHaveLength(1);
  expect(result.reply).toContain('候选尚未全部返回');
  expect(result.toolResult).toMatchObject({ success: false, candidates });
});

test.each([
  ['incoming', 'getIncomingInspections'],
  ['process', 'getProcessInspections'],
  ['final', 'getFinalInspections'],
  [undefined, 'getIncomingInspections'],
])(
  'quality type %s queries and navigates to the matching inspection page',
  async (type, method) => {
    inspectionController[method].mockImplementation(async (_req, res) =>
      res.json({
        success: true,
        data: [{ inspectionNo: 'QI-91' }],
      })
    );
    const args = type ? { keyword: 'QI-91', type } : { keyword: 'QI-91' };
    const result = await Agent.executeTool('query_quality_inspections', args, actor);
    expect(result).toMatchObject({
      success: true,
      targetRoute: `/quality/${type || 'incoming'}`,
      inspectionType: type || 'incoming',
    });
    expect(inspectionController[method]).toHaveBeenCalledTimes(1);
    for (const [other, handler] of Object.entries(inspectionController)) {
      if (other !== method) expect(handler).not.toHaveBeenCalled();
    }
  }
);

test('invalid quality types and missing permissions cannot query another inspection page', async () => {
  expect(
    await Agent.executeTool('query_quality_inspections', { type: 'unknown' }, actor)
  ).toMatchObject({
    success: false,
    code: 'VALIDATION_ERROR',
  });
  permissions.getUserPermissions.mockResolvedValue([]);
  expect(
    await Agent.executeTool('query_quality_inspections', { type: 'final' }, actor)
  ).toMatchObject({
    success: false,
    code: 'FORBIDDEN',
  });
  for (const handler of Object.values(inspectionController)) expect(handler).not.toHaveBeenCalled();
});

test.each([
  ['过程检验', '/quality/process'],
  ['成品检验', '/quality/final'],
])('inspection navigation %s keeps the same view permission', async (pageName, targetRoute) => {
  permissions.getUserPermissions.mockResolvedValue(['quality:inspections:view']);
  expect(await Agent.executeTool('system_navigation', { pageName }, actor)).toMatchObject({
    success: true,
    targetRoute,
    executed: false,
  });
  permissions.getUserPermissions.mockResolvedValue([]);
  expect(await Agent.executeTool('system_navigation', { pageName }, actor)).toMatchObject({
    success: false,
    code: 'FORBIDDEN',
  });
});

test('read-only production reporting queries expose PC and mobile view routes', async () => {
  permissions.getUserPermissions.mockResolvedValue(['production:reports:view']);
  reportController.getReportDetail.mockImplementation(async (_req, res) =>
    res.json({
      success: true,
      data: [{ reportNo: 'RP-91' }],
    })
  );
  const result = await Agent.executeTool(
    'query_production_reporting',
    { taskId: 91, operator: '操作工' },
    actor
  );
  expect(result).toMatchObject({
    success: true,
    targetRoute: '/production/report',
    mobileTargetRoute: '/production/report/history',
  });
  expect(reportController.getReportDetail.mock.calls[0][0].query).toMatchObject({
    taskId: 91,
    operator: '操作工',
  });
});

test('read-only production reporting navigation exposes the mobile history route', async () => {
  permissions.getUserPermissions.mockResolvedValue(['production:reports:view']);
  expect(
    await Agent.executeTool('system_navigation', { pageName: '生产报工' }, actor)
  ).toMatchObject({
    success: true,
    targetRoute: '/production/report',
    mobileTargetRoute: '/production/report/history',
    executed: false,
  });
  permissions.getUserPermissions.mockResolvedValue(['production:reports:create']);
  expect(
    await Agent.executeTool('system_navigation', { pageName: '生产报工' }, actor)
  ).toMatchObject({
    success: false,
    code: 'FORBIDDEN',
  });
});
