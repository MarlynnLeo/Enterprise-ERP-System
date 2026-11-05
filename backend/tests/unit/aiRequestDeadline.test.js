/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));

const http = require('http');
const net = require('net');
const { getEventListeners } = require('events');
const { performance } = require('perf_hooks');
const { request } = require('../../src/utils/httpClient');
const UnifiedAIClient = require('../../src/services/ai/UnifiedAIClient');
const { getRuntimeConfig } = require('../../src/services/ai/AiSettingsService');

const servers = new Set();
const sockets = new Set();
const intervals = new Set();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const listen = async (handler, stalledTls = false) => {
  const server = stalledTls ? net.createServer() : http.createServer(handler);
  servers.add(server);
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `${stalledTls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`;
};
const trickle = (_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.write(' ');
  const interval = setInterval(() => res.write(' '), 15);
  intervals.add(interval);
  res.once('close', () => { clearInterval(interval); intervals.delete(interval); });
};
const configFor = url => ({
  enabled: true, apiUrl: `${url}/chat/completions`, provider: 'local-test', model: 'test-model',
  timeoutMs: 5000, maxTokens: 100, temperature: 0.2, topP: 0.9,
});
beforeEach(() => getRuntimeConfig.mockReset());
afterEach(async () => {
  for (const interval of intervals) clearInterval(interval);
  intervals.clear();
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all([...servers].map(server => new Promise(resolve => server.close(resolve))));
  servers.clear();
});

describe('httpClient absolute deadlines and cancellation with real sockets', () => {
  test('rejects expired deadlines and already-aborted signals before opening a socket', async () => {
    let attempts = 0;
    const url = await listen((_req, res) => { attempts++; res.end('{}'); });
    await expect(request('GET', url, { deadline: Date.now() - 1 })).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    const controller = new AbortController();
    controller.abort();
    await expect(request('GET', url, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError', code: 'ABORT_ERR' });
    expect(attempts).toBe(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('times out a continuously flowing response instead of resetting the deadline on each chunk', async () => {
    let attempts = 0;
    const url = await listen((req, res) => { attempts++; trickle(req, res); });
    const startedAt = performance.now();
    const pending = request('GET', `${url}/slow?access_token=private-value`, { timeout: 140, retries: 2 });
    await expect(pending).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await expect(pending).rejects.not.toThrow(/private-value/);
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(100);
    expect(performance.now() - startedAt).toBeLessThan(700);
    expect(attempts).toBe(1);
  }, 2000);

  test('the same deadline expires during retry backoff without starting another request', async () => {
    let attempts = 0;
    const url = await listen(req => { attempts++; req.socket.destroy(); });
    const startedAt = performance.now();
    await expect(request('GET', url, { timeout: 10000, deadline: Date.now() + 180, retries: 3 }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(performance.now() - startedAt).toBeLessThan(700);
    expect(attempts).toBe(1);
  }, 2000);

  test('a retry receives only the time left after the failed attempt and backoff', async () => {
    let attempts = 0;
    const url = await listen((req, res) => {
      attempts++;
      if (attempts === 1) setTimeout(() => req.socket.destroy(), 200);
      else trickle(req, res);
    });
    const spy = jest.spyOn(http, 'request');
    const startedAt = performance.now();
    await expect(request('GET', url, { timeout: 10000, deadline: Date.now() + 1500, retries: 2 }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(attempts).toBe(2);
    expect(spy.mock.calls[0][0].timeout).toBeLessThanOrEqual(1500);
    expect(spy.mock.calls[1][0].timeout).toBeGreaterThan(0);
    expect(spy.mock.calls[1][0].timeout).toBeLessThan(450);
    expect(performance.now() - startedAt).toBeLessThan(2300);
  }, 3000);

  test('caller cancellation destroys the active request and preserves its business error', async () => {
    const received = deferred();
    const disconnected = deferred();
    let attempts = 0;
    const url = await listen(req => {
      attempts++;
      req.socket.once('close', disconnected.resolve);
      received.resolve();
    });
    const controller = new AbortController();
    const pending = request('GET', url, { signal: controller.signal, retries: 3 });
    await received.promise;
    const error = Object.assign(new Error('Agent deadline exceeded'), { code: 'AI_DEADLINE_EXCEEDED' });
    controller.abort(error);
    await expect(pending).rejects.toBe(error);
    await disconnected.promise;
    expect(attempts).toBe(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('caller cancellation interrupts retry backoff promptly', async () => {
    const received = deferred();
    let attempts = 0;
    const url = await listen(req => { attempts++; req.socket.destroy(); received.resolve(); });
    const controller = new AbortController();
    const pending = request('GET', url, { signal: controller.signal, retries: 3 });
    await received.promise;
    await delay(40);
    const startedAt = performance.now();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORT_ERR' });
    expect(performance.now() - startedAt).toBeLessThan(200);
    expect(attempts).toBe(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('the wall timer also covers a TLS handshake that never finishes', async () => {
    const url = await listen(null, true);
    const startedAt = performance.now();
    await expect(request('GET', url, { timeout: 5000, deadline: Date.now() + 140, retries: 1, rejectUnauthorized: false }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(performance.now() - startedAt).toBeLessThan(700);
  }, 2000);
});

describe('UnifiedAIClient total request budget', () => {
  test('the provider inherits the absolute deadline and stops an active response', async () => {
    const url = await listen(trickle);
    getRuntimeConfig.mockResolvedValue(configFor(url));
    const controller = new AbortController();
    const startedAt = performance.now();
    await expect(UnifiedAIClient.createChatCompletion({ messages: [{ role: 'user', content: 'test' }],
      timeoutMs: 3000, deadline: Date.now() + 140, signal: controller.signal, retries: 2 }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT', statusCode: 503 });
    expect(performance.now() - startedAt).toBeLessThan(700);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  }, 2000);

  test('abort reaches the live provider request without retrying', async () => {
    const received = deferred();
    const disconnected = deferred();
    let attempts = 0;
    const url = await listen(req => {
      attempts++;
      req.socket.once('close', disconnected.resolve);
      received.resolve();
    });
    getRuntimeConfig.mockResolvedValue(configFor(url));
    const controller = new AbortController();
    const pending = UnifiedAIClient.createChatCompletion({ messages: [{ role: 'user', content: 'test' }], signal: controller.signal, retries: 2 });
    await received.promise;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORT_ERR' });
    await disconnected.promise;
    expect(attempts).toBe(1);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('cancellation during settings retrieval rejects promptly and ignores late configuration', async () => {
    const config = deferred();
    getRuntimeConfig.mockReturnValue(config.promise);
    const spy = jest.spyOn(http, 'request');
    const controller = new AbortController();
    const pending = UnifiedAIClient.createChatCompletion({ messages: [{ role: 'user', content: 'test' }],
      deadline: Date.now() + 1000, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORT_ERR' });
    config.resolve(configFor('http://127.0.0.1:1'));
    await delay(0);
    expect(spy).not.toHaveBeenCalled();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  test('the deadline can expire while waiting for settings without opening a provider socket', async () => {
    getRuntimeConfig.mockReturnValue(new Promise(() => {}));
    const spy = jest.spyOn(http, 'request');
    const startedAt = performance.now();
    await expect(UnifiedAIClient.createChatCompletion({ messages: [{ role: 'user', content: 'test' }], timeoutMs: 100 }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(70);
    expect(performance.now() - startedAt).toBeLessThan(600);
    expect(spy).not.toHaveBeenCalled();
  }, 2000);

  test('settings retrieval uses part of timeoutMs instead of granting a fresh provider timeout', async () => {
    const url = await listen(trickle);
    getRuntimeConfig.mockImplementation(async () => { await delay(180); return configFor(url); });
    const spy = jest.spyOn(http, 'request');
    const startedAt = performance.now();
    await expect(UnifiedAIClient.createChatCompletion({ messages: [{ role: 'user', content: 'test' }], timeoutMs: 250, retries: 0 }))
      .rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].timeout).toBeGreaterThan(0);
    expect(spy.mock.calls[0][0].timeout).toBeLessThan(130);
    expect(performance.now() - startedAt).toBeLessThan(700);
  }, 2000);
});
