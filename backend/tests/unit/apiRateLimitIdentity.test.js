jest.mock('../../src/config/redisClient', () => ({
  getRedisClient: jest.fn().mockResolvedValue(null),
  closeRedis: jest.fn(),
}));
jest.mock('../../src/config/security', () => ({
  RATE_LIMIT_CONFIG: {
    global: { windowMs: 60000, max: 2 },
    login: { windowMs: 60000, max: 2 },
    ai: {
      windowMs: 60000,
      max: 2,
      message: { message: 'AI request limit', code: 'AI_RATE_LIMIT_EXCEEDED' },
    },
  },
}));
const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const { generateTokens } = require('../../src/config/jwtEnhanced');
const { apiLimiter, aiLimiter } = require('../../src/middleware/rateLimiter');

const app = express();
app.use(cookieParser());
app.use(apiLimiter);
app.get('/', (_req, res) => res.json({ ok: true }));

test('rotating arbitrary bearer strings cannot bypass the IP request limit', async () => {
  expect(
    (await request(app).get('/').set('Authorization', 'Bearer fake-token-111111111111111111111'))
      .status
  ).toBe(200);
  expect(
    (await request(app).get('/').set('Authorization', 'Bearer fake-token-222222222222222222222'))
      .status
  ).toBe(200);
  expect(
    (await request(app).get('/').set('Authorization', 'Bearer fake-token-333333333333333333333'))
      .status
  ).toBe(429);
});

test('cookie and bearer credentials for the same user share a bucket across tokens', async () => {
  const first = generateTokens({ id: 701, username: 'test', token_version: 1 }).accessToken;
  const next = generateTokens({ id: 701, username: 'test', token_version: 2 }).accessToken;
  expect((await request(app).get('/').set('Cookie', `accessToken=${first}`)).status).toBe(200);
  expect((await request(app).get('/').set('Authorization', `Bearer ${next}`)).status).toBe(200);
  expect((await request(app).get('/').set('Cookie', `accessToken=${next}`)).status).toBe(429);
  const other = generateTokens({ id: 702, username: 'other' }).accessToken;
  expect((await request(app).get('/').set('Cookie', `accessToken=${other}`)).status).toBe(200);
});

test('AI requests share a user budget across endpoints without consuming the ordinary API bucket', async () => {
  const aiApp = express();
  aiApp.use(cookieParser());
  aiApp.use(aiLimiter);
  aiApp.post(['/chat', '/config/test'], (_req, res) => res.json({ ok: true }));
  const token = generateTokens({ id: 703, username: 'ai-user' }).accessToken;
  expect((await request(aiApp).post('/chat').set('Cookie', `accessToken=${token}`)).status).toBe(
    200
  );
  expect(
    (await request(aiApp).post('/config/test').set('Authorization', `Bearer ${token}`)).status
  ).toBe(200);
  const limited = await request(aiApp).post('/chat').set('Cookie', `accessToken=${token}`);
  expect(limited.status).toBe(429);
  expect(limited.body.errorCode).toBe('AI_RATE_LIMIT_EXCEEDED');
  expect((await request(app).get('/').set('Cookie', `accessToken=${token}`)).status).toBe(200);
});
