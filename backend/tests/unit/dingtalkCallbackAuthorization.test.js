/* global afterEach, beforeEach, describe, expect, jest, test */
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');

jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/models/expense', () => ({
  getExpenseByDingtalkInstanceId: jest.fn(),
  updateExpenseFromDingtalk: jest.fn(),
}));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (_req, _res, next) => next(),
}));
jest.mock('../../src/middleware/requirePermission', () => ({
  requirePermission: () => (_req, _res, next) => next(),
}));
jest.mock('../../src/middleware/priceAccessControl', () => ({
  desensitizeSensitiveResponse: () => (_req, _res, next) => next(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/httpClient', () => ({
  httpGet: jest.fn(),
  httpPost: jest.fn(),
}));

const service = require('../../src/services/integrations/dingtalkService');
const expenses = require('../../src/models/expense');
const routes = require('../../src/routes/integrations/dingtalkRoutes');
const key = Buffer.alloc(32, 17);
const originalConfig = service.config;
const originalEnvironment = process.env.NODE_ENV;
const approval = {
  EventType: 'bpms_instance_change',
  processInstanceId: 'instance-test',
  type: 'finish',
  result: 'agree',
  title: '费用审批',
};
const app = express();
app.use(express.json());
app.use('/callback-api', routes);

function encryptPayload(payload = approval, receiver = 'corp-test', options = {}) {
  const content = Buffer.from(JSON.stringify(payload));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(options.length ?? content.length);
  const plain = Buffer.concat([Buffer.alloc(16, 255), length, content, Buffer.from(receiver)]);
  const padding = 32 - (plain.length % 32);
  const padded = Buffer.concat([plain, Buffer.alloc(padding, padding)]);
  if (options.badPadding) padded[padded.length - 2] ^= 1;
  const cipher = crypto.createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64');
}

function queryFor(encrypt) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = 'callback-test';
  const signature = crypto
    .createHash('sha1')
    .update([service.config.callback.token, timestamp, nonce, encrypt].sort().join(''))
    .digest('hex');
  return { timestamp, nonce, signature };
}

function readAcknowledgement(body) {
  const expectedSignature = crypto
    .createHash('sha1')
    .update(
      [service.config.callback.token, body.timeStamp, body.nonce, body.encrypt].sort().join('')
    )
    .digest('hex');
  expect(body.msg_signature).toBe(expectedSignature);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(body.encrypt, 'base64'), decipher.final()]);
  const padding = padded[padded.length - 1];
  expect(padding).toBeGreaterThan(0);
  expect(padding).toBeLessThanOrEqual(32);
  expect(padded.subarray(-padding).every((byte) => byte === padding)).toBe(true);
  const plaintext = padded.subarray(0, -padding);
  const length = plaintext.readUInt32BE(16);
  expect(plaintext.subarray(20 + length).toString()).toBe('corp-test');
  return plaintext.subarray(20, 20 + length).toString();
}

describe('public DingTalk callback authorization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    service.config = {
      ...originalConfig,
      corpId: 'corp-test',
      callback: { token: 'callback-test-token', aesKey: key.toString('base64').replace(/=$/, '') },
    };
    expenses.getExpenseByDingtalkInstanceId.mockResolvedValue({ id: 12 });
    expenses.updateExpenseFromDingtalk.mockResolvedValue(true);
  });

  afterEach(() => {
    service.config = originalConfig;
    process.env.NODE_ENV = originalEnvironment;
  });

  test.each(['development', 'test', 'production'])(
    'an unconfigured callback rejects unauthenticated approval changes in %s',
    async (environment) => {
      process.env.NODE_ENV = environment;
      service.config.callback.token = '';
      const response = await request(app).post('/callback-api/callback').send(approval);
      expect(response.status).toBe(403);
      expect(expenses.getExpenseByDingtalkInstanceId).not.toHaveBeenCalled();
      expect(expenses.updateExpenseFromDingtalk).not.toHaveBeenCalled();
    }
  );

  test('a valid signed binary payload can update its matching expense', async () => {
    const encrypt = encryptPayload();
    const response = await request(app)
      .post('/callback-api/callback')
      .query(queryFor(encrypt))
      .send({ encrypt });
    expect(response.status).toBe(200);
    expect(readAcknowledgement(response.body)).toBe('success');
    expect(expenses.getExpenseByDingtalkInstanceId).toHaveBeenCalledWith('instance-test');
    expect(expenses.updateExpenseFromDingtalk).toHaveBeenCalledWith(
      12,
      expect.objectContaining({ status: 'approved', dingtalk_result: 'agree' })
    );
  });

  test('URL verification returns an encrypted success signed over the response ciphertext', async () => {
    const encrypt = encryptPayload({ EventType: 'check_url' });
    const query = queryFor(encrypt);
    const response = await request(app)
      .post('/callback-api/callback')
      .query(query)
      .send({ encrypt });
    expect(response.status).toBe(200);
    expect(readAcknowledgement(response.body)).toBe('success');
    expect(response.body.msg_signature).not.toBe(query.signature);
    expect(expenses.updateExpenseFromDingtalk).not.toHaveBeenCalled();
  });

  test('failed business persistence does not acknowledge a delivered event as successful', async () => {
    expenses.updateExpenseFromDingtalk.mockRejectedValue(new Error('database unavailable'));
    const encrypt = encryptPayload();
    const response = await request(app)
      .post('/callback-api/callback')
      .query(queryFor(encrypt))
      .send({ encrypt });
    expect(response.status).toBe(500);
    expect(response.body.encrypt).toBeUndefined();
  });

  test('valid 32-byte padding remains compatible with the provider binary format', async () => {
    const payload = { ...approval, title: '' };
    while (32 - ((20 + Buffer.byteLength(JSON.stringify(payload)) + 9) % 32) <= 16) {
      payload.title += 'x';
    }
    const encrypt = encryptPayload(payload);
    const response = await request(app)
      .post('/callback-api/callback')
      .query(queryFor(encrypt))
      .send({ encrypt });
    expect(response.status).toBe(200);
    expect(expenses.updateExpenseFromDingtalk).toHaveBeenCalledTimes(1);
  });

  test('a forged signature never reaches the expense model', async () => {
    const encrypt = encryptPayload();
    const response = await request(app)
      .post('/callback-api/callback')
      .query({ ...queryFor(encrypt), signature: '0'.repeat(40) })
      .send({ encrypt });
    expect(response.status).toBe(403);
    expect(expenses.updateExpenseFromDingtalk).not.toHaveBeenCalled();
  });

  test.each([
    ['different receiver', () => encryptPayload(approval, 'corp-fake')],
    ['invalid binary length', () => encryptPayload(approval, 'corp-test', { length: 0xffffffff })],
    ['invalid padding', () => encryptPayload(approval, 'corp-test', { badPadding: true })],
    ['non-object event', () => encryptPayload(['bpms_instance_change'])],
  ])('signed %s is rejected without reading or changing expenses', async (_label, makePayload) => {
    const encrypt = makePayload();
    const response = await request(app)
      .post('/callback-api/callback')
      .query(queryFor(encrypt))
      .send({ encrypt });
    expect(response.status).toBe(400);
    expect(expenses.getExpenseByDingtalkInstanceId).not.toHaveBeenCalled();
    expect(expenses.updateExpenseFromDingtalk).not.toHaveBeenCalled();
  });

  test.each(['corpId', 'aesKey'])('missing %s fails closed', async (field) => {
    const encrypt = encryptPayload();
    const query = queryFor(encrypt);
    if (field === 'corpId') service.config.corpId = '';
    else service.config.callback.aesKey = '';
    const response = await request(app)
      .post('/callback-api/callback')
      .query(query)
      .send({ encrypt });
    expect(response.status).toBe(400);
    expect(expenses.updateExpenseFromDingtalk).not.toHaveBeenCalled();
  });

  test('a plaintext payload is rejected even if arbitrary query fields are supplied', async () => {
    const response = await request(app)
      .post('/callback-api/callback')
      .query({ timestamp: '123', nonce: 'test', signature: '0'.repeat(40) })
      .send(approval);
    expect(response.status).toBe(403);
    expect(expenses.updateExpenseFromDingtalk).not.toHaveBeenCalled();
  });

  test('rejects stale timestamps and replayed (timestamp, nonce) callbacks', async () => {
    const encrypt = encryptPayload();
    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const staleSig = crypto
      .createHash('sha1')
      .update([service.config.callback.token, staleTs, 'stale-nonce', encrypt].sort().join(''))
      .digest('hex');

    const staleRes = await request(app)
      .post('/callback-api/callback')
      .query({ timestamp: staleTs, nonce: 'stale-nonce', signature: staleSig })
      .send({ encrypt });
    expect(staleRes.status).toBe(403);

    const freshQuery = queryFor(encrypt);
    const firstRes = await request(app)
      .post('/callback-api/callback')
      .query(freshQuery)
      .send({ encrypt });
    expect(firstRes.status).toBe(200);

    const replayRes = await request(app)
      .post('/callback-api/callback')
      .query(freshQuery)
      .send({ encrypt });
    expect(replayRes.status).toBe(403);
  });

  test('import endpoint bounds days to 1..90 and passes authenticated userId', async () => {
    const spy = jest
      .spyOn(service, 'syncFromDingtalk')
      .mockResolvedValue({ imported: 1, updated: 0, skipped: 0, total: 1 });

    const invalidLow = await request(app).post('/callback-api/import').send({ days: 0 });
    expect(invalidLow.status).toBe(400);
    const invalidHigh = await request(app).post('/callback-api/import').send({ days: 365 });
    expect(invalidHigh.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();

    const validRes = await request(app).post('/callback-api/import').send({ days: 14 });
    expect(validRes.status).toBe(200);
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ userId: null }));
    spy.mockRestore();
  });
});
