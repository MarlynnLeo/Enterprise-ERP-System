// Keep the model planner and summary boundary real while isolating HTTP, database
// access and business writes. The controller contract is checked separately by
// the purchase SQL tests; these cases verify how the agent consumes that page.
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
jest.mock('../../src/controllers/business/purchase/purchaseOrderController', () => ({
  getOrders: jest.fn(),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const scopes = require('../../src/services/DataScopeService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const orders = require('../../src/controllers/business/purchase/purchaseOrderController');
const { desensitizeDataForUser } = require('../../src/utils/desensitizer');
const { hasUnverifiedBusinessWrite } = require('../../src/services/ai/aiBusinessExecutionFacts');
const actor = { user: { id: 7, username: '采购查询测试员' } };
const prompt = '查询一下 采购订单，有没有逾期的';
// Full response captured from the configured API model on 2026-11-07.
// Keep its headings, phase table and pagination notes in this regression.
const observedLiveSummary = [
  '## 采购订单逾期核对结果',
  '',
  '截至 **2026-11-07**，当前账号可见范围内共有 **11,388 张逾期未完成采购订单**，订单金额合计 **52,243,466.08 元**。',
  '',
  '统计口径为：预计到货日期早于 2026-11-07，且订单未完成、未取消；当天到货不计入逾期。',
  '',
  '### 逾期分类',
  '',
  '| 分类 | 数量 | 说明 |',
  '|---|---:|---|',
  '| 逾期未完成订单合计 | 11,388 张 | 已纳入逾期统计 |',
  '| 未交足 | 11,386 张 | 仍有待交货数量 |',
  '| 已交足待检验/入库 | 2 张 | 货已交足，但订单尚未关闭 |',
  '| 履约状态不明 | 0 张 | 无 |',
  '| 未设置交期 | 16,728 张 | 其中未完成 16,726 张，无法判断是否逾期，未计入上述逾期数 |',
  '',
  '> 未设置交期的订单不能视为按期完成，需要补充预计到货日期后再纳入逾期判断。',
  '',
  '### 逾期订单示例（当前页前 10 条，按逾期天数排序）',
  '',
  '| 序号 | 订单号 | 供应商 | 下单日期 | 预计到货日期 | 逾期天数 | 物料行数/待交行数 | 订单金额（元） | 履约阶段 |',
  '|---:|---|---|---|---|---:|---:|---:|---|',
  '| 1 | NG-G2410260009 | 乐清市七彩印务厂 | 2024-10-26 | 2000-01-01 | 9,807 | 1/1 | 360.00 | 待交货 |',
  '| 2 | NG-G2509120004 | 温州金宏电器有限公司 | 2025-09-12 | 2002-10-07 | 8,797 | 1/1 | 12,924.00 | 待交货 |',
  '| 3 | NG-G2112230014 | 乐清市申和达机械厂 | 2021-12-23 | 2021-03-23 | 2,055 | 3/3 | 5,590.00 | 待交货 |',
  '| 4 | NG-G2506200001 | 温州市赛迪汽配有限公司 | 2025-06-20 | 2021-04-06 | 2,041 | 1/1 | 62.00 | 待交货 |',
  '| 5 | NG-G2506170023 | 乐清市巨力弹簧厂 | 2025-06-17 | 2021-04-06 | 2,041 | 1/1 | 1,025.00 | 待交货 |',
  '| 6 | NG-G2411300007 | 浙江传福电器有限公司（双欣） | 2024-11-30 | 2021-04-06 | 2,041 | 2/2 | 750.00 | 待交货 |',
  '| 7 | NG-G2411020005 | 浙江传福电器有限公司（双欣） | 2024-11-02 | 2021-04-06 | 2,041 | 1/1 | 2,700.00 | 待交货 |',
  '| 8 | NG-G2409180001 | 浙江传福电器有限公司（双欣） | 2024-09-18 | 2021-04-06 | 2,041 | 1/1 | 3,000.00 | 待交货 |',
  '| 9 | NG-G2408210009 | 浙江传福电器有限公司（双欣） | 2024-08-21 | 2021-04-06 | 2,041 | 1/1 | 630.00 | 待交货 |',
  '| 10 | NG-G2408080004 | 乐清市鼎强五金有限公司 | 2024-08-08 | 2021-04-06 | 2,041 | 1/1 | 2,520.00 | 待交货 |',
  '',
  '当前页仅展示 50 张，逾期订单共 228 页，上述表格不代表逾期总数。',
  '',
  '### 需要关注的数据情况',
  '',
  '部分订单的预计到货日期为 **2000-01-01、2002-10-07、2021-04-06** 等明显偏早的日期，导致逾期天数异常大。建议优先核对这些订单的交期字段是否为历史占位或录入错误，再决定催交、调整交期或关闭订单。',
].join('\n');
// Second real API response: its status paragraph recommends checking warehouse
// progress without claiming that the current request executed a warehouse write.
const latestObservedLiveSummary = [
  '## 采购订单逾期核对结果',
  '',
  '核对截止日期：2026-11-07（按预计到货日期早于该日期，且订单未完成、未取消判定；当天到货不计逾期）',
  '',
  '### 一、总体情况',
  '',
  '| 统计项 | 数量 |',
  '|---|---|',
  '| 当前筛选及账号可见范围内订单总数 | 28,122 张 |',
  '| 逾期未完成订单 | 11,388 张 |',
  '| 其中：未交足（仍在待交付阶段） | 11,386 张 |',
  '| 其中：已交足但未关闭（待检验/入库等后续处理） | 2 张 |',
  '| 其中：交付状态不明 | 0 张 |',
  '| 逾期订单金额合计 | 52,243,466.08 |',
  '| 未设置预计交期、无法判断是否逾期 | 16,728 张（其中未完成 16,726 张） |',
  '',
  '结论：存在逾期采购订单，共 11,388 张，且几乎全部属于“未交足”状态，交付风险集中在未到货部分。另有 16,728 张订单未维护预计交期，无法纳入逾期判断，不能视为按期完成，建议补齐交期后再评估。',
  '',
  '### 二、明细说明',
  '',
  '逾期明细共 11,388 条、228 页，以下为第 1 页部分记录（仅示例，不代表逾期总数）：',
  '',
  '| 序号 | 采购订单号 | 下单日期 | 供应商 | 预计到货日期 | 逾期天数 | 订单金额 | 交付状态 |',
  '|---|---|---|---|---|---|---|---|',
  '| 1 | NG-G2410260009 | 2024-10-26 | 乐清市七彩印务厂 | 2000-01-01 | 9807 | 360.00 | 未交足 |',
  '| 2 | NG-G2509120004 | 2025-09-12 | 温州金宏电器有限公司 | 2002-10-07 | 8797 | 12,924.00 | 未交足 |',
  '| 3 | NG-G2112230014 | 2021-12-23 | 乐清市申和达机械厂 | 2021-03-23 | 2055 | 5,590.00 | 未交足 |',
  '| 4 | NG-G2506200001 | 2025-06-20 | 温州市赛迪汽配有限公司 | 2021-04-06 | 2041 | 62.00 | 未交足 |',
  '| 5 | NG-G2506170023 | 2025-06-17 | 乐清市巨力弹簧厂 | 2021-04-06 | 2041 | 1,025.00 | 未交足 |',
  '| 6 | NG-G2411300007 | 2024-11-30 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 750.00 | 未交足 |',
  '| 7 | NG-G2411020005 | 2024-11-02 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 2,700.00 | 未交足 |',
  '| 8 | NG-G2409180001 | 2024-09-18 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 3,000.00 | 未交足 |',
  '| 9 | NG-G2408210009 | 2024-08-21 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 630.00 | 未交足 |',
  '| 10 | NG-G2408080004 | 2024-08-08 | 乐清市鼎强五金有限公司 | 2021-04-06 | 2041 | 2,520.00 | 未交足 |',
  '',
  '### 三、需要关注的数据问题',
  '',
  '1. 大量订单的预计到货日期集中在 2021-04-06，另有 2000-01-01、2002-10-07 等明显异常日期，导致逾期天数出现 2041 天、9807 天等极端值。这类记录更可能是交期字段录入或历史迁移异常，建议先核对交期真实性，再作为催货依据。',
  '2. 未设置交期的 16,728 张订单无法判断是否逾期，建议优先补齐预计到货日期，否则逾期统计会长期失真。',
  '3. 已交足但未关闭的 2 张订单，需确认是否卡在检验或入库环节，及时推进关闭。',
  '',
  '如需按供应商、物料或逾期天数区间进一步筛选，或导出完整逾期清单，请告知具体条件。',
].join('\n');
// Full page-two response captured from the same configured API model.
const observedPageTwoSummary = [
  '## 逾期采购订单查询结果（第 2 页，每页 8 张）',
  '',
  '**核对日期：2026-11-07**',
  '',
  '### 一、逾期总体情况',
  '',
  '| 统计项 | 数量 |',
  '|---|---|',
  '| 当前筛选范围内订单总数 | 28,122 张 |',
  '| 逾期未完成订单 | 11,388 张 |',
  '| 其中：未交足（待交付） | 11,386 张 |',
  '| 其中：已交足但待检验/入库未关闭 | 2 张 |',
  '| 其中：履约情况不明 | 0 张 |',
  '| 逾期订单金额合计 | 52,243,466.08 |',
  '| 未设置预计交期订单（无法判断是否逾期） | 16,728 张（其中未完成 16,726 张） |',
  '',
  '说明：逾期判定标准为预计到货日期早于 2026-11-07，且订单未完成、未取消；当日到货不计逾期。未设置交期的订单无法判断是否逾期，不计入上述 11,388 张逾期订单，也不能视为按期完成。以上统计覆盖当前筛选及账号可见范围内的全部订单，下表仅为第 2 页明细。',
  '',
  '### 二、第 2 页明细（共 11,388 张，1,424 页）',
  '',
  '| 序号 | 订单号 | 下单日期 | 供应商 | 预计到货日期 | 逾期天数 | 订单金额 | 物料项数 | 待交项数 | 履约阶段 |',
  '|---|---|---|---|---|---|---|---|---|---|',
  '| 1 | NG-G2408210009 | 2024-08-21 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 630.00 | 1 | 1 | 待交付 |',
  '| 2 | NG-G2408080004 | 2024-08-08 | 乐清市鼎强五金有限公司 | 2021-04-06 | 2041 | 2,520.00 | 1 | 1 | 待交付 |',
  '| 3 | NG-G2408060009 | 2024-08-06 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 630.00 | 1 | 1 | 待交付 |',
  '| 4 | NG-G2408050002 | 2024-08-05 | 乐清市巨力弹簧厂 | 2021-04-06 | 2041 | 2,050.00 | 1 | 1 | 待交付 |',
  '| 5 | NG-G2407250005 | 2024-07-25 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 1,300.00 | 1 | 1 | 待交付 |',
  '| 6 | NG-G2407250004 | 2024-07-25 | 浙江传福电器有限公司（双欣） | 2021-04-06 | 2041 | 2,160.00 | 1 | 1 | 待交付 |',
  '| 7 | NG-G2407030005 | 2024-07-03 | 乐清市钰圣防爆电气有限公司 | 2021-04-06 | 2041 | 800.00 | 1 | 1 | 待交付 |',
  '| 8 | NG-G2407020003 | 2024-07-02 | 外购物品 | 2021-04-06 | 2041 | 270.00 | 3 | 3 | 待交付 |',
  '',
  '本页 8 张订单均为已审核状态，且全部存在未交付物料，逾期天数均为 2041 天，预计到货日期集中在 2021-04-06，属于交期严重滞后的历史订单，建议优先核实是否仍需履约或应作关闭处理。',
].join('\n');
const rows = (result) =>
  Array.isArray(result.data) ? result.data : result.data?.list || result.data?.items || [];
const statistics = (result) => result.statistics || result.data?.statistics;
const call = (args) => ({
  id: 'purchase-overdue-query',
  type: 'function',
  function: { name: 'query_purchase_orders', arguments: JSON.stringify(args) },
});
const header = (number = 'PO-AUD-001') => ({
  id: 101,
  orderNo: number,
  supplierName: '测试供应商',
  status: 'partial_received',
  orderDate: '2026-10-01',
  expectedDeliveryDate: '2026-10-31',
  effectiveDeliveryDate: '2026-10-31',
  overdueDays: 7,
  fulfillmentStage: 'pending_delivery',
  itemCount: 40,
  totalAmount: 100,
});
const page = (list, { total = list.length, pageNumber = 1, pageSize = 8, stats = {} } = {}) => ({
  success: true,
  data: {
    list,
    // Existing business pages consume both aliases; the agent should serialize
    // each order once without losing the server's filtered count.
    items: list,
    total,
    page: pageNumber,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
    statistics: { total, overdueCount: total, ...stats },
  },
});
let events;
let modelResult;

function plan(args, content = '当前权限范围内存在逾期采购订单，以下为本页明细。') {
  client.createChatCompletion
    .mockImplementationOnce(async () => {
      events.push('model-planner');
      return { content: '', toolCalls: [call(args)] };
    })
    .mockImplementationOnce(async ({ messages }) => {
      events.push('model-summary');
      modelResult = JSON.parse(messages.find((message) => message.role === 'tool').content);
      return { content, toolCalls: [] };
    });
}

function respond(body) {
  orders.getOrders.mockImplementation(async (_request, response) => {
    events.push('business-query');
    return response.json(body);
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  events = [];
  modelResult = null;
  permissions.getUserPermissions.mockResolvedValue(['purchase:orders:view']);
  scopes.attachRequestScope.mockImplementation(async (request) => {
    request.authzScope = { departmentId: 8 };
  });
  desensitizeDataForUser.mockImplementation(async (data) => data);
});

test('the API model can request overdue orders and receives the same filtered total for its answer', async () => {
  respond(
    page([header()], {
      total: 241,
      stats: {
        overdueCount: 241,
        pendingDeliveryOverdueCount: 229,
        receivedButOpenOverdueCount: 12,
        missingDeliveryDateCount: 0,
      },
    })
  );
  plan(
    { overdue: true, asOfDate: '2026-11-07' },
    '截至2026-11-07，当前权限内共有241张逾期采购订单。'
  );

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  const offered = client.createChatCompletion.mock.calls[0][0].tools.find(
    (tool) => tool.function.name === 'query_purchase_orders'
  ).function.parameters.properties;
  expect(offered.overdue).toMatchObject({ type: 'boolean' });
  expect(offered.asOfDate).toMatchObject({ type: 'string', format: 'date' });
  expect(events).toEqual(['model-planner', 'business-query', 'model-summary']);
  expect(orders.getOrders.mock.calls[0][0]).toMatchObject({
    user: { id: 7 },
    authzScope: { departmentId: 8 },
    query: { overdue: true, asOfDate: '2026-11-07', view: 'summary', page: 1, pageSize: 8 },
  });
  expect(response.toolResult).toMatchObject({
    success: true,
    pagination: { total: 241, page: 1, pageSize: 8 },
  });
  expect(statistics(response.toolResult)).toMatchObject({
    overdueCount: 241,
    pendingDeliveryOverdueCount: 229,
    receivedButOpenOverdueCount: 12,
  });
  expect(statistics(modelResult)).toEqual(statistics(response.toolResult));
  expect(modelResult.pagination.total).toBe(241);
  expect(response.reply).toBe('截至2026-11-07，当前权限内共有241张逾期采购订单。');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('duplicate list/items aliases are removed before sending the page to the summary model', async () => {
  respond(page([header('PO-ONCE-001'), header('PO-ONCE-002')], { total: 250 }));
  plan({ overdue: true, asOfDate: '2026-11-07' });

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.toolResult.success).toBe(true);
  expect(rows(response.toolResult).map((row) => row.orderNo)).toEqual([
    'PO-ONCE-001',
    'PO-ONCE-002',
  ]);
  expect(response.toolResult.pagination.total).toBe(250);
  const payload = JSON.stringify(modelResult);
  expect(payload.match(/"orderNo":"PO-ONCE-001"/g)).toHaveLength(1);
  expect(payload.match(/"orderNo":"PO-ONCE-002"/g)).toHaveLength(1);
});

test('a large order population uses a light header page instead of loading every material line', async () => {
  const compact = Array.from({ length: 8 }, (_, index) => ({
    ...header(`PO-LARGE-${index + 1}`),
    id: index + 1,
    itemCount: 10000,
  }));
  const full = compact.map((order) => ({
    ...order,
    items: Array.from({ length: 40 }, (_, index) => ({
      materialCode: `PART-${index + 1}`,
      materialName: '测试物料'.repeat(25),
      specification: 'TEST-SPECIFICATION '.repeat(20),
      quantity: 10,
      receivedQuantity: 3,
      unitName: '个',
    })),
  }));
  expect(JSON.stringify(page(full, { total: 93000 })).length).toBeGreaterThan(48000);
  orders.getOrders.mockImplementation(async (request, response) => {
    events.push('business-query');
    return response.json(page(request.query.view === 'summary' ? compact : full, { total: 93000 }));
  });
  plan({ overdue: true, asOfDate: '2026-11-07' });

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.toolResult).toMatchObject({
    success: true,
    pagination: { total: 93000, pageSize: 8 },
  });
  expect(rows(response.toolResult)).toHaveLength(8);
  expect(modelResult.pagination.total).toBe(93000);
  expect(JSON.stringify(modelResult).length).toBeLessThan(48000);
  expect(response.reply).not.toMatch(/结果过多|缩小查询条件|业务操作未完成/u);
  expect(events).toEqual(['model-planner', 'business-query', 'model-summary']);
});

test('zero known overdue orders still preserve missing delivery dates for the model to explain', async () => {
  respond(
    page([], {
      total: 0,
      stats: {
        overdueCount: 0,
        missingDeliveryDateCount: 19,
        pendingDeliveryOverdueCount: 0,
        receivedButOpenOverdueCount: 0,
      },
    })
  );
  const content =
    '截至2026-11-07，未发现有效交期已逾期的采购订单；另有19张未完成订单未维护交期，无法判断是否逾期。';
  plan({ overdue: true, asOfDate: '2026-11-07' }, content);

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.toolResult.success).toBe(true);
  expect(modelResult.pagination.total).toBe(0);
  expect(statistics(modelResult)).toMatchObject({ overdueCount: 0, missingDeliveryDateCount: 19 });
  expect(response.reply).toBe(content);
});

test('a failed summary on an empty later page preserves the real count instead of claiming no overdue orders', async () => {
  respond(
    page([], {
      total: 237,
      pageNumber: 31,
      stats: { overdueCount: 237, missingDeliveryDateCount: 0 },
    })
  );
  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [call({ overdue: true, asOfDate: '2026-11-07', page: 31 })],
    })
    .mockRejectedValueOnce(Object.assign(new Error('summary unavailable'), { code: 'ETIMEDOUT' }));

  const response = await Agent.run({ userPrompt: '逾期采购订单的第31页', request: actor });

  expect(response.toolResult).toMatchObject({
    success: true,
    pagination: { total: 237, page: 31 },
  });
  expect(response.reply).toContain('237');
  expect(response.reply).toMatch(/31|当前页|本页/u);
  expect(response.reply).not.toMatch(/未发现逾期|没有逾期|业务操作未完成|结果过多/u);
});

test('summary fallback reports orders without delivery dates as unknown instead of treating all orders as on time', async () => {
  respond(page([], { total: 0, stats: { overdueCount: 0, missingDeliveryDateCount: 19 } }));
  client.createChatCompletion
    .mockResolvedValueOnce({
      content: '',
      toolCalls: [call({ overdue: true, asOfDate: '2026-11-07' })],
    })
    .mockRejectedValueOnce(Object.assign(new Error('summary unavailable'), { code: 'ETIMEDOUT' }));

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.toolResult.success).toBe(true);
  expect(response.reply).toContain('19');
  expect(response.reply).toMatch(/交期|交货|交付/u);
  expect(response.reply).toMatch(/无法|不能|未维护|缺少|待维护|未填/u);
  expect(response.reply).not.toMatch(/所有订单.*(?:未逾期|正常)|业务操作未完成/u);
});

test('an ordinary purchase search is not silently converted into an overdue-only filter', async () => {
  const order = {
    ...header(),
    overdueDays: 0,
    expectedDeliveryDate: '2026-12-01',
    effectiveDeliveryDate: '2026-12-01',
  };
  respond(page([order], { total: 12, stats: { overdueCount: 0 } }));
  plan({ keyword: '测试供应商', page: 2 }, '查询完成，以下为测试供应商采购订单的第二页。');

  const response = await Agent.run({
    userPrompt: '查询测试供应商的采购订单第二页',
    request: actor,
  });

  const query = orders.getOrders.mock.calls[0][0].query;
  expect(query).toMatchObject({ keyword: '测试供应商', page: 2, view: 'summary' });
  expect(query.overdue).not.toBe(true);
  expect(response.toolResult.success).toBe(true);
  expect(response.reply).not.toMatch(/结果过多|业务操作未完成/u);
});

test('query permission is enforced even if a model requests an unoffered purchase tool', async () => {
  permissions.getUserPermissions.mockResolvedValue([]);
  plan({ overdue: true, asOfDate: '2026-11-07' });

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(client.createChatCompletion.mock.calls[0][0].tools).not.toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        function: expect.objectContaining({ name: 'query_purchase_orders' }),
      }),
    ])
  );
  expect(response.toolResult).toMatchObject({ success: false, code: 'FORBIDDEN' });
  expect(orders.getOrders).not.toHaveBeenCalled();
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('scoped statistics are desensitized together with headers before reaching the summary model', async () => {
  respond(page([header()], { stats: { totalAmount: 765432.12 } }));
  desensitizeDataForUser.mockImplementation(async (data) => {
    const masked = structuredClone(data);
    const mask = (value) => {
      if (!value || typeof value !== 'object') return;
      if (Object.hasOwn(value, 'totalAmount')) value.totalAmount = '***';
      Object.values(value).forEach((child) => {
        if (Array.isArray(child)) child.forEach(mask);
        else mask(child);
      });
    };
    if (Array.isArray(masked)) masked.forEach(mask);
    else mask(masked);
    return masked;
  });
  plan({ overdue: true, asOfDate: '2026-11-07' });

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(rows(response.toolResult)[0].totalAmount).toBe('***');
  expect(statistics(response.toolResult).totalAmount).toBe('***');
  expect(statistics(modelResult).totalAmount).toBe('***');
  expect(JSON.stringify(modelResult)).not.toContain('765432.12');
});

test.each([
  '截至2026-11-07，未发现有效交期已逾期的采购订单；另有19张未完成订单未维护交期，无法判断是否逾期。',
  '采购订单已逾期，但尚未完成；交期尚未维护。',
  '采购订单已逾期，但未能完成检验和入库。',
  '采购订单已逾期，无法完成入库，尚未审核成功。',
  '采购订单已逾期，并未成功创建新的付款单。',
  '采购订单尚未**生成成功**，也未提交审核。',
  'The purchase order was not successfully created.',
  'The purchase order was never created successfully.',
])('negated completion describes outstanding work, not a new write: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(false);
});

test.each([
  '采购订单PO-001已新增。',
  '采购订单已审批。',
  '已生成采购订单PO-001。',
  '采购订单已更新交期，未完成入库。',
  '采购订单已逾期但未完成；已新增采购订单PO-001。',
  '采购订单尚未生成成功；现在已提交采购申请。',
  'The purchase order was not successfully created, but a new purchase order has been created.',
  '已生成了**采购订单**，但尚未完成入库。',
])('a negative statement cannot hide a later actual completion claim: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(true);
});

test.each(['已新增采购订单PO-FAKE-01。', '采购订单已审批。', '已生成采购订单PO-FAKE-01。'])(
  'a query-only model summary cannot claim a business write: %s',
  async (content) => {
    respond(page([header()], { total: 1 }));
    plan({ overdue: true, asOfDate: '2026-11-07' }, content);

    const response = await Agent.run({ userPrompt: prompt, request: actor });

    expect(response.toolResult.success).toBe(true);
    expect(response.reply).not.toBe(content);
    expect(response.reply).toContain('PO-AUD-001');
    expect(response.reply).not.toContain('PO-FAKE-01');
    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);

test.each([
  '| 已交足待检验/入库 | 2 张 | 货已交足，但订单尚未关闭 |',
  '采购订单已交足待检验/入库。',
  '采购订单已交足，待检验和入库。',
  '采购订单已交足，等待审核及入库。',
  '采购订单已收货，尚待检验／入庫。',
  '采购订单已到货，待审核；尚未提交或入库。',
])('pending fulfillment stages do not claim completed writes: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(false);
});

test.each([
  '已将订单从待审核更新为完成。',
  '已将采购订单从待审核更新为完成。',
  '已将采购订单从待入库更新为完成。',
  '已交足待检验/入库；本次已提交采购申请。',
  '已将待检验物料入库。',
  '已完成采购订单的入库，下一批待检验/入库。',
])('a pending stage cannot hide an actual current write claim: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(true);
});

test.each([
  ['first', observedLiveSummary],
  ['latest', latestObservedLiveSummary],
  ['page two', observedPageTwoSummary],
])('the complete %s live-model summary is not a business write', (_label, content) => {
  expect(hasUnverifiedBusinessWrite(content)).toBe(false);
});

test.each([
  ['first', observedLiveSummary, 1, 50],
  ['latest', latestObservedLiveSummary, 1, 50],
  ['page two', observedPageTwoSummary, 2, 8],
])(
  'the query summary model retains the complete %s observed live reply',
  async (_label, content, pageNumber, pageSize) => {
    const list = Array.from({ length: pageSize }, (_, index) => ({
      ...header(`PO-LIVE-SNAPSHOT-${index + 1}`),
      id: index + 1,
    }));
    respond(
      page(list, {
        total: 11388,
        pageNumber,
        pageSize,
        stats: {
          overdueCount: 11388,
          pendingDeliveryOverdueCount: 11386,
          receivedButOpenOverdueCount: 2,
          missingDeliveryDateCount: 16728,
          openMissingDeliveryDateCount: 16726,
        },
      })
    );
    plan({ overdue: true, asOfDate: '2026-11-07', page: pageNumber, pageSize }, content);

    const response = await Agent.run({
      userPrompt: pageNumber === 2 ? '查询逾期采购订单的第 2 页，每页 8 张' : prompt,
      request: actor,
    });

    expect(events).toEqual(['model-planner', 'business-query', 'model-summary']);
    expect(response.toolResult.success).toBe(true);
    expect(response.toolResult.pagination).toMatchObject({ page: pageNumber, pageSize });
    expect(response.reply).toBe(content);
    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);

test.each([
  '已交足但未关闭的 2 张订单，需确认是否卡在检验或入库环节，及时推进关闭。',
  '采购订单已收货，建议先确认检验结果，再办理入库。',
  '已审核的采购订单仍有待处理事项，建议推进检验或入库。',
  '物料编码已存在，请检查属性后修改 BOM。',
  '采购订单已为您查询完成，建议核对检验或入库环节。',
  '采购订单已按交期交足，建议确认检验或入库环节。',
])('a completed status cannot lend its marker to later advice: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(false);
});

test.each([
  '已按同系列参考BOM生成采购申请PR-001。',
  '已按照指定参考创建物料编码MAT-001。',
  '已根据缺口计算生成采购申请PR-001。',
  '已为您复制完整BOM草稿。',
  '已把采购订单PO-001更新为已完成。',
  '已对采购订单PO-001提交审核。',
  '已自动生成物料编码MAT-001。',
  '已按参考BOM生成新物料编码，订单尚未入库。',
  '采购订单已收货，尚未入库；本次已按需求生成采购申请PR-001。',
])('an explicit grammatical write completion remains detectable: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(true);
});

test.each([
  observedPageTwoSummary.split('\n').at(-1),
  '本页共8张已审核订单，尚未交付。',
  '当前状态为已提交。',
  '已完成订单数为12张。',
  '| 已审核 | 8张 |',
  '采购订单的状态为已审核。',
  '采购申请当前状态：已提交。',
  '本页采购订单均为已审核，仍有未交付物料。',
  '采购申请处于已提交，等待审核。',
  '采购订单当前显示为已取消状态。',
  '| 采购订单 | 状态 |\n|---|---|\n| 采购订单PO-001 | 已审核 |',
  '| 采购申请 | 状态 |\n|---|---|\n| 采购申请PR-001 | 已提交 |',
  '| 采购订单 | 状态 |\n|---|---|\n| 采购订单PO-001 | 已取消 |',
  '采购订单查询完成。\n\n| 采购订单 | 状态 |\n|---|---|\n| 采购订单PO-001 | 已审核 |',
  '采购订单状态为已审核；本次尚未入库。',
])('existing status phrases, counts and table values are descriptive: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(false);
});

test.each([
  '我已审核了订单。',
  '本次已提交采购申请PR-001。',
  '已将采购订单状态更新为已审核状态。',
  '订单状态为已审核；本次已提交采购申请PR-001。',
  '本页8张订单均为已审核状态；我已审核了采购订单PO-999。',
  '| 采购订单 | 状态 |\n|---|---|\n| 采购订单PO-001 | 我已审核了订单 |',
  '| 采购申请 | 状态 |\n|---|---|\n| 采购申请PR-001 | 本次已提交成功 |',
  '| 采购订单 | 状态 |\n|---|---|\n| 采购订单PO-001 | 已审核 |\n\n本次已提交采购申请PR-001。',
  '我已为您审核了采购订单PO-001。',
  '已将订单审核通过。',
  '我已提交采购申请。',
  '已将8张已审核订单更新为完成。',
])('an existing status reference cannot hide a current action claim: %s', (reply) => {
  expect(hasUnverifiedBusinessWrite(reply)).toBe(true);
});
