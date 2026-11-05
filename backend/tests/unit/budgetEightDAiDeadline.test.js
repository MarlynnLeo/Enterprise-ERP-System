jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), query: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/models/budget', () => ({ BUDGET_STATUS_CODE: {} }));
jest.mock('../../src/services/business/BudgetControlService', () => ({}));
jest.mock('../../src/services/business/BudgetAnalysisService', () => ({}));
jest.mock('../../src/services/business/EightDNcpLinkService', () => ({ EightDNcpLinkService: {} }));
jest.mock('../../src/utils/userHelper', () => ({ getCurrentUserName: jest.fn() }));

const { EventEmitter } = require('node:events');
const crypto = require('node:crypto');
const { pool } = require('../../src/config/db');
const settings = require('../../src/services/ai/AiSettingsService');
const client = require('../../src/services/ai/UnifiedAIClient');
const { getCurrentUserName } = require('../../src/utils/userHelper');
const Budget = require('../../src/services/business/BudgetAIService');
const EightD = require('../../src/services/business/EightDAIService');
const { AIAnalysisRequestContext, AI_ANALYSIS_TIMEOUT_MS } = require('../../src/services/business/AIAnalysisRequestContext');
const budgetController = require('../../src/controllers/business/finance/budgetController');
const eightDController = require('../../src/controllers/business/quality/eightDReportController');

const authorization = { permissions: ['finance:budgets:view', 'finance:price:view'] };
const services = [['Budget', Budget, 21000], ['EightD', EightD, 14000]];
const drain = async () => { for (let index = 0; index < 30; index++) await Promise.resolve(); };
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const completion = () => ({ content: '{}', model: 'fixture', provider: 'fixture', usage: {
  prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, total_tokens: 0,
} });
const httpPair = (timeoutMs = 1000) => {
  const req = new EventEmitter();
  req.body = { problemDescription: '客户反馈外壳裂纹，需要追踪整改', occurrenceDate: '2026-10-20' };
  req.query = { year: '2027', year1: '2025', year2: '2026' };
  req.params = { id: '1' };
  req.userPermissions = authorization.permissions;
  req.headers = { 'x-ai-timeout-ms': String(timeoutMs) };
  const res = new EventEmitter();
  res.destroyed = false;
  res.writableEnded = false;
  res.status = jest.fn(() => res);
  res.json = jest.fn((body) => { res.body = body; res.writableEnded = true; return res; });
  return { req, res };
};

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers({ now: 100000 });
  jest.spyOn(crypto, 'randomInt').mockReturnValue(0);
  settings.getRuntimeConfig.mockResolvedValue({ model: 'fixture', enabled: true, timeoutMs: 90000 });
  getCurrentUserName.mockResolvedValue('测试人员');
  Budget._cache.clear();
  Budget._lastRequestTime = EightD._lastRequestTime = 0;
  client.createChatCompletion.mockResolvedValue(completion());
});
afterEach(() => jest.useRealTimers());

describe.each(services)('%s retries and cancellation', (_name, Service, backoffTotal) => {
  test('all four provider attempts inherit one absolute deadline, one signal and shrinking remaining time', async () => {
    const rateLimit = Object.assign(new Error('fixture 429'), { status: 429 });
    client.createChatCompletion.mockRejectedValue(rateLimit);
    const startedAt = Date.now();
    const observed = Service.callAI('system', 'user').catch((error) => error);
    await drain();
    await jest.advanceTimersByTimeAsync(backoffTotal);
    expect(await observed).toBe(rateLimit);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(4);
    const options = client.createChatCompletion.mock.calls.map(([value]) => value);
    expect(new Set(options.map((value) => value.deadline))).toEqual(new Set([startedAt + AI_ANALYSIS_TIMEOUT_MS]));
    expect(new Set(options.map((value) => value.signal)).size).toBe(1);
    expect(options.every((value) => value.signal instanceof AbortSignal && value.retries === 0)).toBe(true);
    expect(options[0].timeoutMs).toBe(AI_ANALYSIS_TIMEOUT_MS);
    for (let index = 1; index < options.length; index++) {
      expect(options[index].timeoutMs).toBeLessThan(options[index - 1].timeoutMs);
    }
    expect(jest.getTimerCount()).toBe(0);
  });

  test('deadline expiry during retry backoff prevents a second provider request', async () => {
    client.createChatCompletion.mockRejectedValue(Object.assign(new Error('fixture rate limit'), { status: 429 }));
    const observed = Service.callAI('system', 'user', { timeoutMs: 1000 }).catch((error) => error);
    await drain();
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1000);
    expect(await observed).toMatchObject({ code: 'AI_DEADLINE_EXCEEDED', httpStatus: 504 });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a provider that never settles cannot outlive the total deadline', async () => {
    client.createChatCompletion.mockImplementation(() => new Promise(() => {}));
    const observed = Service.callAI('system', 'user', { timeoutMs: 700 }).catch((error) => error);
    await drain();
    const providerSignal = client.createChatCompletion.mock.calls[0][0].signal;
    await jest.advanceTimersByTimeAsync(700);
    expect(await observed).toMatchObject({ code: 'AI_DEADLINE_EXCEEDED' });
    expect(providerSignal.aborted).toBe(true);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('caller cancellation aborts an active provider immediately without retrying', async () => {
    const caller = new AbortController();
    const remove = jest.spyOn(caller.signal, 'removeEventListener');
    client.createChatCompletion.mockImplementation(({ signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const observed = Service.callAI('system', 'user', { signal: caller.signal }).catch((error) => error);
    await drain();
    const providerSignal = client.createChatCompletion.mock.calls[0][0].signal;
    caller.abort();
    expect(await observed).toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
    expect(providerSignal.aborted).toBe(true);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
    expect(jest.getTimerCount()).toBe(0);
  });

  test('caller cancellation during backoff removes the wait and starts no more requests', async () => {
    const caller = new AbortController();
    client.createChatCompletion.mockRejectedValue(Object.assign(new Error('fixture timeout'), { code: 'ETIMEDOUT' }));
    const observed = Service.callAI('system', 'user', { signal: caller.signal }).catch((error) => error);
    await drain();
    caller.abort();
    expect(await observed).toMatchObject({ code: 'ABORT_ERR' });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each(['expired', 'cancelled'])('%s requests start no provider work', async (kind) => {
    const caller = new AbortController();
    if (kind === 'cancelled') caller.abort();
    const options = kind === 'cancelled' ? { signal: caller.signal } : { deadline: Date.now() - 1 };
    await expect(Service.callAI('system', 'user', options)).rejects.toMatchObject({
      code: kind === 'cancelled' ? 'ABORT_ERR' : 'AI_DEADLINE_EXCEEDED',
    });
    expect(client.createChatCompletion).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('throttling consumes the same deadline and can expire before any provider request', async () => {
    Service._lastRequestTime = Date.now();
    const observed = Service.callAI('system', 'user', { timeoutMs: 500 }).catch((error) => error);
    await jest.advanceTimersByTimeAsync(500);
    expect(await observed).toMatchObject({ code: 'AI_DEADLINE_EXCEEDED' });
    expect(client.createChatCompletion).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('caller cancellation also interrupts throttling before any provider request', async () => {
    Service._lastRequestTime = Date.now();
    const caller = new AbortController();
    const observed = Service.callAI('system', 'user', { signal: caller.signal }).catch((error) => error);
    await drain();
    caller.abort();
    expect(await observed).toMatchObject({ code: 'ABORT_ERR' });
    expect(client.createChatCompletion).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('authorization failures terminate immediately without retry backoff', async () => {
    client.createChatCompletion.mockRejectedValue(Object.assign(new Error('fixture forbidden'), { status: 401 }));
    await expect(Service.callAI('system', 'user')).rejects.toMatchObject({ status: 401 });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('business entry points include data and settings waits in their deadline', () => {
  test.each([
    ['generateBudgetRecommendation', [2027, null]], ['detectAnomalies', [1]],
    ['optimizeBudgetAllocation', [1]], ['compareYearlyBudgets', [2025, 2026]],
    ['generateComprehensiveReport', [1]],
  ])('%s stops on a stalled data read and ignores its late settlement', async (method, args) => {
    const data = deferred();
    pool.execute.mockReturnValue(data.promise);
    const observed = Budget[method](...args, authorization, { timeoutMs: 500 }).catch((error) => error);
    await jest.advanceTimersByTimeAsync(500);
    expect(await observed).toMatchObject({ code: 'AI_DEADLINE_EXCEEDED' });
    data.resolve([[]]);
    await drain();
    expect(pool.execute).toHaveBeenCalledTimes(1);
    expect(settings.getRuntimeConfig).not.toHaveBeenCalled();
    expect(client.createChatCompletion).not.toHaveBeenCalled();
    expect(Budget._cache.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('stalled settings cannot start a model after the request expires', async () => {
    const config = deferred();
    pool.execute.mockResolvedValueOnce([[{ account_code: '6602', account_name: '办公费', budget_amount: 100,
      actual_used: 50, execution_rate: 50 }]]).mockResolvedValueOnce([[{ budget_name: '年度预算', total_amount: 100 }]]);
    settings.getRuntimeConfig.mockReturnValue(config.promise);
    const observed = Budget.detectAnomalies(1, authorization, { timeoutMs: 500 }).catch((error) => error);
    await drain();
    expect(settings.getRuntimeConfig).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(500);
    expect(await observed).toMatchObject({ code: 'AI_DEADLINE_EXCEEDED' });
    config.resolve({ model: 'late-fixture' });
    await drain();
    expect(client.createChatCompletion).not.toHaveBeenCalled();
    expect(Budget._cache.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('HTTP controllers propagate cancellation and clean up listeners', () => {
  test.each([
    ['getAIRecommendation', 'generateBudgetRecommendation'], ['getAIAnomalies', 'detectAnomalies'],
    ['getAIOptimization', 'optimizeBudgetAllocation'], ['getAIYearComparison', 'compareYearlyBudgets'],
    ['getAIComprehensiveReport', 'generateComprehensiveReport'],
  ])('%s aborts its service on disconnect', async (handler, method) => {
    let context;
    jest.spyOn(Budget, method).mockImplementation((...args) => {
      context = args.at(-1);
      return context.run(() => new Promise(() => {}));
    });
    const { req, res } = httpPair();
    const observed = budgetController[handler](req, res);
    await drain();
    expect(context).toBeInstanceOf(AIAnalysisRequestContext);
    expect(context.deadline).toBe(Date.now() + 1000);
    res.destroyed = true;
    res.emit('close');
    await observed;
    expect(context.signal.aborted).toBe(true);
    expect(context.signal.reason).toMatchObject({ code: 'ABORT_ERR' });
    expect(res.json).not.toHaveBeenCalled();
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('budget controller returns an explicit total timeout and releases request listeners', async () => {
    jest.spyOn(Budget, 'detectAnomalies').mockImplementation((_id, _auth, context) => context.run(() => new Promise(() => {})));
    const { req, res } = httpPair();
    const observed = budgetController.getAIAnomalies(req, res);
    await jest.advanceTimersByTimeAsync(1000);
    await observed;
    expect(res.status).toHaveBeenCalledWith(504);
    expect(res.body).toMatchObject({ success: false, errorCode: 'AI_DEADLINE_EXCEEDED' });
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each(['identity', 'roster'])('8D includes a stalled %s lookup and ignores it after expiry', async (phase) => {
    const pending = deferred();
    if (phase === 'identity') getCurrentUserName.mockReturnValue(pending.promise);
    else pool.query.mockReturnValue(pending.promise);
    const generation = jest.spyOn(EightD, 'generateFullReport');
    const { req, res } = httpPair();
    const observed = eightDController.aiAnalyze(req, res);
    await drain();
    await jest.advanceTimersByTimeAsync(1000);
    await observed;
    expect(res.status).toHaveBeenCalledWith(504);
    pending.resolve(phase === 'identity' ? '迟到人员' : [[]]);
    await drain();
    expect(generation).not.toHaveBeenCalled();
    expect(client.createChatCompletion).not.toHaveBeenCalled();
    if (phase === 'identity') expect(pool.query).not.toHaveBeenCalled();
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('8D passes occurrence facts and the existing request context through generation, then aborts on disconnect', async () => {
    pool.query.mockResolvedValue([[{ dept_name: '品质部', manager_name: '张三' }]]);
    let context;
    const generation = jest.spyOn(EightD, 'generateFullReport').mockImplementation((_params, value) => {
      context = value;
      return context.run(() => new Promise(() => {}));
    });
    const { req, res } = httpPair();
    const observed = eightDController.aiAnalyze(req, res);
    await drain();
    expect(generation).toHaveBeenCalledWith(expect.objectContaining({
      occurrenceDate: '2026-10-20', usersListStr: '品质部负责人：张三',
    }), expect.any(AIAnalysisRequestContext));
    res.destroyed = true;
    res.emit('close');
    await observed;
    expect(context.signal.reason).toMatchObject({ code: 'ABORT_ERR' });
    expect(res.json).not.toHaveBeenCalled();
    expect(req.listenerCount('aborted')).toBe(0);
    expect(res.listenerCount('close')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });
});

test('a finished HTTP response does not cancel its completed analysis', () => {
  const { req, res } = httpPair();
  const context = AIAnalysisRequestContext.forHttp(req, res);
  res.writableEnded = true;
  res.emit('close');
  expect(context.signal.aborted).toBe(false);
  context.dispose();
  expect(req.listenerCount('aborted')).toBe(0);
  expect(res.listenerCount('close')).toBe(0);
  expect(jest.getTimerCount()).toBe(0);
});

describe('controlled local provider sockets', () => {
  test.each(services)('%s closes a continuously flowing provider response at the total deadline', async (_name, Service) => {
    jest.useRealTimers();
    const http = require('node:http');
    const ActualClient = jest.requireActual('../../src/services/ai/UnifiedAIClient');
    const sockets = new Set();
    const intervals = new Set();
    let providerCalls = 0;
    let closeResponse;
    const responseClosed = new Promise((resolve) => { closeResponse = resolve; });
    const server = http.createServer((req, res) => {
      providerCalls++;
      req.resume();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"choices":');
      const interval = setInterval(() => res.write(' '), 10);
      intervals.add(interval);
      res.once('close', () => {
        clearInterval(interval);
        intervals.delete(interval);
        closeResponse();
      });
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    let guard;
    try {
      const apiUrl = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
      settings.getRuntimeConfig.mockResolvedValue({
        enabled: true, apiUrl, provider: 'ollama', apiKey: '', model: 'local-fixture',
        maxTokens: 100, temperature: 0.2, topP: 0.95, timeoutMs: 5000,
      });
      client.createChatCompletion.mockImplementation((options) => ActualClient.createChatCompletion(options));
      await expect(Service.callAI('system', 'user', { timeoutMs: 180 })).rejects.toMatchObject({
        code: 'AI_DEADLINE_EXCEEDED',
      });
      await Promise.race([
        responseClosed,
        new Promise((_resolve, reject) => { guard = setTimeout(() => reject(new Error('Local provider socket was not closed')), 1000); }),
      ]);
      expect(providerCalls).toBe(1);
      expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
      expect(client.createChatCompletion.mock.calls[0][0].signal.aborted).toBe(true);
      expect(intervals.size).toBe(0);
    } finally {
      clearTimeout(guard);
      for (const interval of intervals) clearInterval(interval);
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
