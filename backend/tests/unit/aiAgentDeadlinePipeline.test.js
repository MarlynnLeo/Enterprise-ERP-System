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
const actor = { user: { id: 7, tokenVersion: 0 } };
const call = (id, keyword = '') => ({
  id,
  type: 'function',
  function: {
    name: 'query_materials',
    arguments: JSON.stringify({ keyword }),
  },
});
const drain = async () => {
  for (let index = 0; index < 20; index++) await Promise.resolve();
};

beforeEach(() => {
  jest.resetAllMocks();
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
