jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));

const { EventEmitter } = require('events');
const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const materialController = require('../../src/controllers/common/basedata/materialController');
const { pool } = require('../../src/config/db');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const actor = { user: { id: 7, tokenVersion: 0 } };
const call = (id, keyword = '') => ({
  id,
  type: 'function',
  function: {
    name: 'query_materials',
    arguments: JSON.stringify({ keyword }),
  },
});
const clonePlan = () => ({
  content: '',
  model: 'configured-test-model',
  provider: 'openai',
  usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
  toolCalls: [
    {
      id: 'model-material-clone',
      type: 'function',
      function: {
        name: 'clone_material_and_bom',
        arguments: JSON.stringify({ newSpecs: 'KTC-50 BF01' }),
      },
    },
  ],
});
const drain = async () => {
  for (let index = 0; index < 20; index++) await Promise.resolve();
};

beforeEach(() => {
  jest.resetAllMocks();
  pool.query.mockResolvedValue([[]]);
  jest.useFakeTimers({ now: 0 });
  permissions.getUserPermissions.mockResolvedValue(['*']);
  materialController.getAllMaterials.mockImplementation(async (_req, res) => {
    res.json({
      success: true,
      data: { items: [{ id: 301, code: 'PART', name: '零件', specs: 'S1' }] },
    });
  });
});
afterEach(() => jest.useRealTimers());

test('the total deadline includes a stalled authorization lookup before any model request', async () => {
  permissions.getUserPermissions.mockImplementation(() => new Promise(() => {}));
  const observed = Agent.run({ userPrompt: '查询物料', request: actor }).catch((error) => error);
  await jest.advanceTimersByTimeAsync(100000);
  expect(await observed).toMatchObject({ code: 'AI_DEADLINE_EXCEEDED', statusCode: 503 });
  expect(client.createChatCompletion).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test('a stalled later tool returns the completed result and marks every unfinished item honestly', async () => {
  client.createChatCompletion.mockResolvedValue({
    content: '',
    toolCalls: [
      call('first', 'fast'),
      call('second', 'stall'),
      {
        id: 'third',
        type: 'function',
        function: { name: 'create_material', arguments: '{"name":"新物料","specs":"N1"}' },
      },
    ],
  });
  materialController.getAllMaterials.mockImplementation(async (req, res) => {
    if (req.query.search === 'stall') return new Promise(() => {});
    res.json({
      success: true,
      data: { items: [{ id: 301, code: 'PART', name: '零件', specs: 'S1' }] },
    });
  });
  const observed = Agent.run({ userPrompt: '查询并核对', request: actor });
  await drain();
  expect(materialController.getAllMaterials).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(100000);
  const result = await observed;
  expect(result.toolResult).toHaveLength(3);
  expect(result.toolResult[0].result).toMatchObject({
    success: true,
    data: { items: [{ code: 'PART' }] },
  });
  for (const item of result.toolResult.slice(1)) {
    expect(item.result).toMatchObject({
      success: false,
      code: 'AI_DEADLINE_EXCEEDED',
      executed: false,
    });
  }
  expect(result.reply).toContain('PART');
  expect(result.reply).toContain('超时');
  expect(pool.getConnection).not.toHaveBeenCalled();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test('summary timeout preserves real results and both model phases receive the same absolute deadline', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce({ content: '', toolCalls: [call('first')] })
    .mockImplementationOnce(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        })
    );
  const observed = Agent.run({ userPrompt: '查询物料', request: actor });
  await drain();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  const [initial, summary] = client.createChatCompletion.mock.calls.map(([options]) => options);
  expect(initial.deadline).toBe(100000);
  expect(summary.deadline).toBe(initial.deadline);
  expect(summary.signal).toBe(initial.signal);
  await jest.advanceTimersByTimeAsync(100000);
  const result = await observed;
  expect(result.toolResult).toMatchObject({ success: true, data: { items: [{ code: 'PART' }] } });
  expect(result.reply).toContain('PART');
  expect(jest.getTimerCount()).toBe(0);
});

test('disconnect aborts the model request and removes request and response event handlers', async () => {
  const request = new EventEmitter();
  request.user = actor.user;
  request.res = new EventEmitter();
  request.res.writableEnded = false;
  client.createChatCompletion.mockImplementation(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })
  );
  const observed = Agent.run({ userPrompt: '查询物料', request }).catch((error) => error);
  await drain();
  const signal = client.createChatCompletion.mock.calls[0][0].signal;
  request.res.emit('close');
  expect(await observed).toMatchObject({ code: 'ABORT_ERR' });
  expect(signal.aborted).toBe(true);
  expect(request.listenerCount('aborted')).toBe(0);
  expect(request.res.listenerCount('close')).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

test('deadline expiry retains a prepared automatic operation ID even before its receipt arrives', async () => {
  const operationId = '11111111-1111-4111-8111-111111111111';
  jest.spyOn(Operations, 'execute').mockImplementation(async (tool, args, context) => {
    context.req.onMutationPrepared({ operationId, tool, args });
    return new Promise(() => {});
  });
  client.createChatCompletion.mockResolvedValueOnce(clonePlan());
  const observed = Agent.run({ userPrompt: '帮我加个编码 型号是KTC-50 BF01', request: actor });
  await drain();
  expect(Operations.execute).toHaveBeenCalledTimes(1);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  const planning = client.createChatCompletion.mock.calls[0][0];
  expect(planning.deadline).toBe(100000);
  expect(Operations.execute.mock.calls[0][2].req.signal).toBe(planning.signal);
  await jest.advanceTimersByTimeAsync(100000);
  expect((await observed).toolResult).toMatchObject({
    success: false,
    executed: false,
    code: 'AI_DEADLINE_EXCEEDED',
    operationId,
    transactionCommitted: null,
  });
  expect(jest.getTimerCount()).toBe(0);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
});

test.each([
  ['default', () => undefined],
  ['plain Error', () => new Error('cancelled')],
  ['string', () => 'cancelled'],
  ['null', () => null],
  ['frozen Error', () => Object.freeze(new Error('cancelled'))],
])(
  'external cancellation with %s retains the original automatic operation ID',
  async (_label, reason) => {
    const operationId = '11111111-1111-4111-8111-111111111111';
    let finish;
    const late = new Promise((resolve) => {
      finish = resolve;
    });
    jest.spyOn(Operations, 'execute').mockImplementation((tool, args, context) => {
      context.req.onMutationPrepared({ operationId, tool, args });
      return late;
    });
    client.createChatCompletion.mockResolvedValueOnce(clonePlan());
    const controller = new AbortController();
    const observed = Agent.run({
      userPrompt: '帮我加个编码 型号是KTC-50 BF01',
      request: actor,
      signal: controller.signal,
    });
    await drain();
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(Operations.execute).toHaveBeenCalledTimes(1);
    const planning = client.createChatCompletion.mock.calls[0][0];
    expect(planning.deadline).toBe(100000);
    expect(Operations.execute.mock.calls[0][2].req.signal).toBe(planning.signal);
    controller.abort(reason());
    const response = await observed;
    expect(response.toolResult).toMatchObject({
      success: false,
      executed: false,
      code: 'ABORT_ERR',
      operationId,
      transactionCommitted: null,
    });
    expect(response.reply).toContain('核对原操作结果');
    const snapshot = JSON.stringify(response);
    finish({
      success: true,
      executed: true,
      type: 'material_cloned',
      operationId,
      message: '已保存BOM草稿',
    });
    await drain();
    expect(JSON.stringify(response)).toBe(snapshot);
    expect(jest.getTimerCount()).toBe(0);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  }
);

test('a committed receipt larger than the read limit is preserved as success', async () => {
  const receipt = {
    success: true,
    type: 'material_cloned',
    executed: true,
    message: '已保存BOM草稿',
    operationId: '11111111-1111-4111-8111-111111111111',
    data: { detail: 'fixture'.repeat(10000) },
  };
  jest.spyOn(Operations, 'execute').mockResolvedValueOnce(receipt);
  const result = await Agent.executeTool(
    'clone_material_and_bom',
    { newSpecs: 'KTC-50 BF01' },
    {
      ...actor,
      userPrompt: '帮我加个编码 型号是KTC-50 BF01',
    }
  );
  expect(JSON.stringify(result).length).toBeGreaterThan(48000);
  expect(result).toEqual(receipt);
});
