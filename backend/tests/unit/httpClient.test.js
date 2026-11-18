/* global afterEach, describe, expect, test */

const http = require('http');
const {
  request,
  isPrivateOrReservedIp,
  isDisallowedHostname,
} = require('../../src/utils/httpClient');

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

  test('blocks loopback, RFC1918, link-local/metadata, IPv6 internal, and dotless container hostnames when disallowPrivateNetwork is enabled', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('10.1.2.3')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('172.31.255.254')).toBe(true);
    expect(isPrivateOrReservedIp('172.32.0.1')).toBe(false);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fd00::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:7f00:1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    expect(isDisallowedHostname('localhost')).toBe(true);
    expect(isDisallowedHostname('api.localhost')).toBe(true);
    expect(isDisallowedHostname('redis')).toBe(true);
    expect(isDisallowedHostname('mysql')).toBe(true);
    expect(isDisallowedHostname('backend')).toBe(true);
    expect(isDisallowedHostname('integrate.api.nvidia.com')).toBe(false);

    let attempts = 0;
    const baseUrl = await listen((_req, res) => {
      attempts += 1;
      res.end('{"ok":true}');
    });

    await expect(
      request('GET', `${baseUrl}/secret`, {
        disallowPrivateNetwork: true,
        retries: 2,
      })
    ).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
    });
    expect(attempts).toBe(0);
  });

  test('allows local Ollama request only when URL origin strictly matches allowedOrigins', async () => {
    const baseUrl = await listen((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[{"id":"qwen2.5:7b"}]}');
    });

    const response = await request('GET', `${baseUrl}/v1/models`, {
      disallowPrivateNetwork: true,
      allowedOrigins: [baseUrl],
      retries: 0,
    });
    expect(response.status).toBe(200);
    expect(response.data).toEqual({ data: [{ id: 'qwen2.5:7b' }] });

    await expect(
      request('GET', `${baseUrl}/v1/models`, {
        disallowPrivateNetwork: true,
        allowedOrigins: ['http://127.0.0.1:11434'],
        retries: 0,
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  test('blocks DNS rebinding when a public domain resolves to a private or loopback IP', async () => {
    const fakeLookup = jest.fn(async () => [{ address: '169.254.169.254', family: 4 }]);

    await expect(
      request('GET', 'https://rebind.attacker.example/v1/models', {
        disallowPrivateNetwork: true,
        lookupFn: fakeLookup,
        retries: 2,
      })
    ).rejects.toMatchObject({
      code: 'SSRF_BLOCKED',
      statusCode: 400,
    });
    expect(fakeLookup).toHaveBeenCalledTimes(1);
  });
});
