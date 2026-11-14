/* global afterEach, describe, expect, test */

const http = require('http');
const { request } = require('../../src/utils/httpClient');

let server;

const closeServer = async () => {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
  server = null;
};

const listen = async (handler) => {
  server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return `http://127.0.0.1:${port}`;
};

describe('httpClient', () => {
  afterEach(async () => {
    await closeServer();
  });

  test('rejects responses that exceed the configured byte limit', async () => {
    const baseUrl = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('0123456789abcdef');
    });

    const requestPromise = request('GET', `${baseUrl}/large?access_token=do-not-log`, {
      retries: 0,
      maxResponseBytes: 8,
    });
    await expect(requestPromise).rejects.toMatchObject({
      code: 'HTTP_RESPONSE_TOO_LARGE',
    });
    await expect(requestPromise).rejects.not.toThrow(/do-not-log/);
  });

  test('does not retry unsafe POST requests unless explicitly requested', async () => {
    let attempts = 0;
    const baseUrl = await listen((req, _res) => {
      attempts += 1;
      req.socket.destroy();
    });

    await expect(
      request('POST', `${baseUrl}/mutate`, {
        data: { value: 1 },
      })
    ).rejects.toBeDefined();

    expect(attempts).toBe(1);
  });

  test('retries POST requests when retries is explicitly configured', async () => {
    let attempts = 0;
    const baseUrl = await listen((req, _res) => {
      attempts += 1;
      req.socket.destroy();
    });

    await expect(
      request('POST', `${baseUrl}/mutate`, {
        data: { value: 1 },
        retries: 2,
      })
    ).rejects.toBeDefined();

    expect(attempts).toBe(3);
  });

  test.each([
    'http://169.254.169.254/latest/meta-data',
    'http://[::ffff:169.254.169.254]/v1',
    'http://[fe80::1]/v1',
    'http://metadata.google.internal/computeMetadata/v1',
    'http://100.100.100.200/latest/meta-data',
    'http://0.0.0.0/status',
  ])('blocks cloud metadata and link-local outbound URL %s', async (blockedUrl) => {
    await expect(request('GET', blockedUrl, { retries: 2 })).rejects.toMatchObject({
      code: 'SSRF_BLOCKED_ADDRESS',
    });
  });
});
