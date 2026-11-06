jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({ execute: jest.fn() }));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({
  queryBomDetails: jest.fn(),
  queryBom: jest.fn(),
}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (value) => value),
}));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const bom = require('../../src/services/ai/AIBomAnalysisService');
const materials = require('../../src/controllers/common/basedata/materialController');
const request = { user: { id: 7, username: 'BOM流程测试员' } };
const product = { id: 17433, code: '105224371', name: '脚踏开关', specs: 'HRF-HD62YBW6 VVW' };
const context = {
  product,
  bomId: 5127,
  version: 'V1.1',
  approvalStatus: 'unapproved',
  sourceTool: 'clone_material_and_bom',
};
const sourceCodes = ['3001023021', '3001023022'];
const gray = {
  id: 11328,
  code: '3001023026',
  name: '灰色踏板',
  specs: 'HRF-M3',
  unit: '个',
  quantity: 2,
};
const args = {
  productKeyword: product.code,
  oldMaterialKeywords: sourceCodes,
  newMaterialKeyword: gray.code,
};
const call = (name, fields = {}) => ({
  id: `planned-${name}`,
  type: 'function',
  function: { name, arguments: JSON.stringify(fields) },
});
const planned = (...toolCalls) => ({ content: '', toolCalls });
const entries = (response) =>
  Array.isArray(response.toolResult)
    ? response.toolResult
    : [{ tool: response.toolUsed, result: response.toolResult }];
const receipt = () => ({
  success: true,
  executed: true,
  transactionCommitted: true,
  type: 'bom_material_replaced',
  operationId: '11111111-1111-4111-8111-111111111111',
  requiresUserAction: true,
  targetRoute: '/basedata/boms',
  message: '两项踏板已替换并保存为BOM草稿',
  data: {
    product,
    bomId: 5127,
    version: 'V1.1',
    status: 'draft',
    approvalStatus: 'unapproved',
    oldMaterials: sourceCodes.map((code, index) => ({
      code,
      name: index === 0 ? '踏板嫩蓝' : '踏板嫩黄',
      specs: 'HRF-M3',
      quantity: 1,
      unit: '个',
    })),
    newMaterial: gray,
    finalQuantity: 2,
    replacedCount: 2,
    mergedCount: 0,
    replacementGroups: [
      { remark: 'line:13', quantity: 1, unit: '个' },
      { remark: 'line:29', quantity: 1, unit: '个' },
    ],
  },
});
const summary = {
  content: '已将嫩蓝和嫩黄踏板换为灰色踏板，合计用量仍为2个；BOM 5127 已保存为待审核草稿。',
  toolCalls: [],
};
let events;

beforeEach(() => {
  jest.resetAllMocks();
  events = [];
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/services/DataScopeService').attachRequestScope.mockImplementation(
    async (value) => {
      value.authzScope = { type: 1 };
    }
  );
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (value) => value
  );
  bom.queryBomDetails.mockImplementation(async () => {
    events.push('read-bom');
    return {
      success: true,
      type: 'bom_details',
      data: {
        ...context,
        status: 1,
        bomStatus: 'draft',
        isDraft: true,
        totalItems: 53,
        items: sourceCodes.map((code, index) => ({
          id: index + 1,
          materialCode: code,
          materialName: index ? '踏板嫩黄' : '踏板嫩蓝',
          specs: 'HRF-M3',
          quantity: 1,
          baseQuantity: 1,
          unitQuantity: 1,
          unit: '个',
        })),
      },
    };
  });
  materials.getAllMaterials.mockImplementation(async (_req, res) => {
    events.push('read-materials');
    res.json({ success: true, data: [gray], pagination: { total: 1, page: 1, pageSize: 8 } });
  });
  mutations.execute.mockImplementation(async () => {
    events.push('write');
    return receipt();
  });
});

test('the model reads the created draft, queries an applicable component, and performs one complete replacement', async () => {
  client.createChatCompletion
    .mockImplementationOnce(async () => {
      events.push('model');
      return planned(
        call('query_product_bom_details', { productKeyword: product.code, bomId: 5127 })
      );
    })
    .mockImplementationOnce(async () => {
      events.push('model');
      return planned(call('query_materials', { keyword: '灰色踏板' }));
    })
    .mockImplementationOnce(async () => {
      events.push('model');
      return planned(call('replace_bom_material', args));
    })
    .mockImplementationOnce(async () => {
      events.push('summary');
      return summary;
    });
  const response = await Agent.run({
    userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板',
    bomConversationContext: context,
    request,
  });
  expect(events).toEqual([
    'model',
    'read-bom',
    'model',
    'read-materials',
    'model',
    'write',
    'summary',
  ]);
  const initial = client.createChatCompletion.mock.calls[0][0];
  expect(
    initial.messages.some(
      (entry) =>
        entry.role === 'system' &&
        entry.content.includes(product.code) &&
        entry.content.includes(product.specs)
    )
  ).toBe(true);
  for (const [options] of client.createChatCompletion.mock.calls.slice(1, 3)) {
    expect(options.serviceName).toBe('ERP Agent BOM planning');
    expect(options.tools.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining([
        'query_product_bom_details',
        'query_materials',
        'replace_bom_material',
      ])
    );
  }
  expect(mutations.execute).toHaveBeenCalledTimes(1);
  expect(mutations.execute.mock.calls[0][1]).toEqual({ ...args, bomId: 5127 });
  expect(response.reply).toContain('嫩蓝和嫩黄');
  expect(entries(response)).toHaveLength(1);
  expect(response.toolUsed).toBe('replace_bom_material');
  expect(response.toolResult).toMatchObject({
    executed: true,
    data: { bomId: 5127, approvalStatus: 'unapproved', finalQuantity: 2 },
  });
});

test('an approved-only lookup failure can be corrected by the model before saving the draft', async () => {
  bom.queryBom.mockResolvedValue({
    success: false,
    code: 'NO_APPROVED_BOM',
    message: '该物料没有已审核的 BOM',
  });
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(call('query_product_bom_material', { productKeyword: product.code }))
    )
    .mockResolvedValueOnce(
      planned(call('query_product_bom_details', { productKeyword: product.code }))
    )
    .mockResolvedValueOnce(planned(call('query_materials', { keyword: '灰色踏板' })))
    .mockResolvedValueOnce(planned(call('replace_bom_material', args)))
    .mockResolvedValueOnce(summary);
  const response = await Agent.run({
    userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板',
    bomConversationContext: context,
    request,
  });
  expect(client.createChatCompletion).toHaveBeenCalledTimes(5);
  expect(
    client.createChatCompletion.mock.calls[1][0].messages.some(
      (entry) => entry.role === 'tool' && entry.content.includes('NO_APPROVED_BOM')
    )
  ).toBe(true);
  expect(response.reply).not.toContain('没有已审核');
  expect(response.toolResult.executed).toBe(true);
  expect(mutations.execute).toHaveBeenCalledTimes(1);
});

test('BOM editing can continue through more than one query round without the previous four-call restriction', async () => {
  const searchCalls = ['灰色', '灰色踏板', 'HRF-M3', gray.code].map((keyword) =>
    planned(call('query_materials', { keyword }))
  );
  client.createChatCompletion.mockResolvedValueOnce(
    planned(call('query_product_bom_details', { productKeyword: product.code }))
  );
  for (const value of searchCalls) client.createChatCompletion.mockResolvedValueOnce(value);
  client.createChatCompletion
    .mockResolvedValueOnce(planned(call('replace_bom_material', args)))
    .mockResolvedValueOnce(summary);
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(materials.getAllMaterials).toHaveBeenCalledTimes(4);
  expect(mutations.execute).toHaveBeenCalledTimes(1);
  expect(response.toolResult.executed).toBe(true);
});

test.each([
  { oldMaterialKeywords: [] },
  { oldMaterialKeywords: [1] },
  { oldMaterialKeywords: [' '] },
  { oldMaterialKeywords: [sourceCodes[0], sourceCodes[0]] },
  { oldMaterialKeywords: Array.from({ length: 21 }, (_, index) => `C${index}`) },
  { oldMaterialKeyword: sourceCodes[0], oldMaterialKeywords: [sourceCodes[1]] },
  { oldMaterialKeywords: sourceCodes, allOccurrences: 'true' },
])(
  'invalid or conflicting replacement sources fail before any business execution (%#)',
  async (invalid) => {
    const response = await Agent.executeTool(
      'replace_bom_material',
      { productKeyword: product.code, newMaterialKeyword: gray.code, ...invalid },
      request
    );
    expect(response).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(mutations.execute).not.toHaveBeenCalled();
  }
);

test('a scalar source and explicit all-occurrences flag preserve their canonical tool arguments', async () => {
  const fields = {
    productCode: product.code,
    oldMaterial: gray.code,
    newMaterial: sourceCodes[0],
    all_occurrences: true,
  };
  const response = await Agent.executeTool('replace_bom_material', fields, {
    ...request,
    userPrompt: '灰色踏板的所有位置都换成嫩蓝踏板',
  });
  expect(response.executed).toBe(true);
  expect(mutations.execute.mock.calls[0][1]).toEqual({
    productKeyword: product.code,
    oldMaterialKeyword: gray.code,
    newMaterialKeyword: sourceCodes[0],
    allOccurrences: true,
  });
});

test('unconfirmed first mutation stops later calls and preserves the original operation identity', async () => {
  mutations.execute.mockResolvedValueOnce({
    success: false,
    executed: false,
    operationId: '11111111-1111-4111-8111-111111111111',
    transactionCommitted: null,
    code: 'COMMIT_UNKNOWN',
    message: '操作结果暂未确认',
  });
  client.createChatCompletion.mockResolvedValueOnce(
    planned(
      call('replace_bom_material', args),
      call('add_bom_material', {
        productKeyword: product.code,
        materialKeyword: gray.code,
        quantity: 1,
      })
    )
  );
  const response = await Agent.run({
    userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板，并在BOM添加一个灰色踏板',
    request,
  });
  expect(mutations.execute).toHaveBeenCalledTimes(1);
  expect(entries(response)[0].result).toMatchObject({
    operationId: '11111111-1111-4111-8111-111111111111',
    transactionCommitted: null,
  });
  expect(entries(response)[1].result).toMatchObject({
    code: 'PREVIOUS_OPERATION_UNKNOWN',
    executed: false,
  });
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test('a later authorization infrastructure exception cannot erase an already committed BOM receipt', async () => {
  permissions.getUserPermissions
    .mockReset()
    .mockResolvedValueOnce(['*'])
    .mockResolvedValueOnce(['*'])
    .mockRejectedValueOnce(
      Object.assign(new Error('permission database unavailable'), {
        code: 'PERMISSION_STORE_UNAVAILABLE',
      })
    );
  client.createChatCompletion.mockResolvedValueOnce(
    planned(call('replace_bom_material', args), call('query_materials', { keyword: '灰色踏板' }))
  );
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(entries(response)[0].result).toMatchObject({
    success: true,
    executed: true,
    data: { bomId: 5127 },
  });
  expect(entries(response)[1].result).toMatchObject({
    success: false,
    executed: false,
    code: 'PERMISSION_STORE_UNAVAILABLE',
  });
  expect(response.reply).toContain('草稿');
  expect(mutations.execute).toHaveBeenCalledTimes(1);
});

test('revoking edit permission after the draft lookup prevents the following write', async () => {
  permissions.getUserPermissions
    .mockReset()
    .mockResolvedValueOnce(['*'])
    .mockResolvedValueOnce(['*'])
    .mockResolvedValue(['basedata:boms:view']);
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(call('query_product_bom_details', { productKeyword: product.code }))
    )
    .mockResolvedValueOnce(planned(call('replace_bom_material', args)))
    .mockResolvedValueOnce({ content: '当前账号没有修改BOM的权限。', toolCalls: [] });
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(mutations.execute).not.toHaveBeenCalled();
  expect(entries(response).some((entry) => entry.result?.code === 'FORBIDDEN')).toBe(true);
  expect(response.reply).toContain('尚未保存');
});

test('a committed replacement still returns all real source codes when the summary model fails', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planned(call('replace_bom_material', args)))
    .mockRejectedValueOnce(
      Object.assign(new Error('model transport failure'), { code: 'UPSTREAM_NETWORK_ERROR' })
    );
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  for (const code of [...sourceCodes, gray.code]) expect(response.reply).toContain(code);
  expect(response.reply).toContain('2 个');
  expect(response.reply).toContain('草稿待审核');
  expect(response.toolResult.executed).toBe(true);
});

test('an excessive initial BOM plan never pretends a query was completed', async () => {
  client.createChatCompletion.mockResolvedValueOnce(
    planned(...Array.from({ length: 11 }, () => call('query_materials', { keyword: '灰色踏板' })))
  );
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(response.reply).toContain('尚未执行');
  expect(response.reply).not.toContain('已为您查询完成');
  expect(materials.getAllMaterials).not.toHaveBeenCalled();
  expect(mutations.execute).not.toHaveBeenCalled();
});

test('cancelling a later BOM lookup retains the completed draft read and blocks the pending write', async () => {
  const controller = new AbortController();
  let enterLookup;
  const entered = new Promise((resolve) => {
    enterLookup = resolve;
  });
  materials.getAllMaterials.mockImplementation(async () => {
    enterLookup();
    return new Promise(() => {});
  });
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(call('query_product_bom_details', { productKeyword: product.code }))
    )
    .mockResolvedValueOnce(
      planned(call('query_materials', { keyword: '灰色踏板' }), call('replace_bom_material', args))
    );
  const work = Agent.run({
    userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板',
    request,
    signal: controller.signal,
  });
  await entered;
  controller.abort('cancel');
  const response = await work;
  expect(entries(response)[0].result).toMatchObject({ success: true, type: 'bom_details' });
  for (const entry of entries(response).slice(1))
    expect(entry.result).toMatchObject({ executed: false, code: 'ABORT_ERR' });
  expect(mutations.execute).not.toHaveBeenCalled();
});

test('a newly created concurrent draft cannot redirect a write that omitted the BOM ID after a successful detail read', async () => {
  const { resolveProductWithBom } = require('../../src/services/ai/AIMutationTargets');
  const storedProduct = { ...product, status: 1, unit_id: 2, unit_name: '个', bom_count: 1 };
  const storedBoms = [
    { id: 5127, product_id: product.id, status: 1, approved_by: null, version: 'V1.1' },
  ];
  const connection = {
    query: jest.fn(async (sql, parameters) => {
      if (sql.includes('FROM materials m')) return [[storedProduct]];
      if (sql.includes('FROM bom_masters')) {
        const pinned = sql.includes('WHERE id = ?');
        const selected = pinned
          ? storedBoms.find(
              (item) => item.id === parameters[0] && item.product_id === parameters[1]
            )
          : [...storedBoms].sort((a, b) => b.id - a.id)[0];
        return [selected ? [selected] : []];
      }
      throw new Error('Unexpected target lookup');
    }),
  };
  mutations.execute.mockImplementation(async (_tool, submitted) => {
    const target = await resolveProductWithBom(
      submitted.productKeyword,
      connection,
      false,
      submitted.bomId
    );
    const result = receipt();
    result.data.bomId = target.bomId;
    result.data.version = target.bom.version;
    return result;
  });
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(call('query_product_bom_details', { productKeyword: product.code }))
    )
    .mockImplementationOnce(async () => {
      storedBoms.push({
        id: 5130,
        product_id: product.id,
        status: 1,
        approved_by: null,
        version: 'V1.2',
      });
      return planned(call('replace_bom_material', args));
    })
    .mockResolvedValueOnce(summary);

  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(mutations.execute.mock.calls[0][1]).toEqual({ ...args, bomId: 5127 });
  expect(response.toolResult).toMatchObject({
    success: true,
    executed: true,
    transactionCommitted: true,
    data: { bomId: 5127, version: 'V1.1', approvalStatus: 'unapproved' },
  });
  expect(
    connection.query.mock.calls.some(
      ([sql, parameters]) => sql.includes('WHERE id = ?') && parameters[0] === 5127
    )
  ).toBe(true);
  expect((await resolveProductWithBom(product.code, connection)).bomId).toBe(5130);
});

test('the exact uniquely resolved query keyword can pin a normalized write without choosing its replacement candidate', async () => {
  const keyword = 'HRF-HD62YBW6';
  client.createChatCompletion
    .mockResolvedValueOnce(planned(call('query_product_bom_details', { productKeyword: keyword })))
    .mockResolvedValueOnce(
      planned(
        call('replace_bom_material', {
          product_code: keyword,
          oldMaterialKeywords: sourceCodes,
          newMaterialKeyword: gray.code,
        })
      )
    )
    .mockResolvedValueOnce(summary);
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(mutations.execute.mock.calls[0][1]).toEqual({
    ...args,
    productKeyword: keyword,
    bomId: 5127,
  });
  expect(response.toolResult.executed).toBe(true);
});

test('an explicit model BOM ID alias is preserved for the normal tool validation path', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(call('query_product_bom_details', { productKeyword: product.code }))
    )
    .mockResolvedValueOnce(planned(call('replace_bom_material', { ...args, bom_id: 5130 })))
    .mockResolvedValueOnce(summary);
  mutations.execute.mockImplementation(async (_tool, submitted) => {
    const result = receipt();
    result.data.bomId = submitted.bomId;
    return result;
  });
  const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
  expect(mutations.execute.mock.calls[0][1]).toEqual({ ...args, bomId: 5130 });
  expect(response.toolResult.data.bomId).toBe(5130);
});

test('an explicit different product does not inherit the previous detail read BOM ID', async () => {
  const other = { ...product, id: 17434, code: '105224372', specs: 'OTHER-MODEL' };
  const submitted = { ...args, productKeyword: other.code };
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(call('query_product_bom_details', { productKeyword: product.code }))
    )
    .mockResolvedValueOnce(planned(call('replace_bom_material', submitted)))
    .mockResolvedValueOnce({
      ...summary,
      content: '另一个成品的踏板已替换，并保存为待审核BOM草稿。',
    });
  mutations.execute.mockImplementation(async () => {
    const result = receipt();
    result.data.product = other;
    result.data.bomId = 5130;
    return result;
  });
  const response = await Agent.run({
    userPrompt: '把105224372的嫩黄和嫩蓝踏板换成灰色的踏板',
    request,
  });
  expect(mutations.execute.mock.calls[0][1]).toEqual(submitted);
  expect(mutations.execute.mock.calls[0][1]).not.toHaveProperty('bomId');
  expect(response.toolResult.data.product.code).toBe(other.code);
});

test('failed, restricted or multiple-product reads never provide a default BOM pin', async () => {
  const untrusted = [
    { success: false, code: 'QUERY_FAILED', message: '查询未完成' },
    { success: true, type: 'bom_details', restricted: true, data: { ...context } },
    {
      success: true,
      type: 'bom_details',
      data: {
        ...context,
        products: [product, { ...product, id: 17434, code: '105224372' }],
      },
    },
  ];
  for (const result of untrusted) {
    client.createChatCompletion.mockReset();
    mutations.execute.mockClear();
    bom.queryBomDetails.mockResolvedValueOnce(result);
    client.createChatCompletion
      .mockResolvedValueOnce(
        planned(call('query_product_bom_details', { productKeyword: product.code }))
      )
      .mockResolvedValueOnce(planned(call('replace_bom_material', args)))
      .mockResolvedValueOnce(summary);
    const response = await Agent.run({ userPrompt: '嫩黄和嫩蓝的踏板换成灰色的踏板', request });
    expect(mutations.execute).toHaveBeenCalledTimes(1);
    expect(mutations.execute.mock.calls[0][1]).toEqual(args);
    expect(mutations.execute.mock.calls[0][1]).not.toHaveProperty('bomId');
    expect(response.toolResult.executed).toBe(true);
  }
});
