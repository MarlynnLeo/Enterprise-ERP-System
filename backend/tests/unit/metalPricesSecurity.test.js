/* global beforeEach, describe, expect, jest, test */

const express = require('express');
const request = require('supertest');

let mockUserPermissions = ['dashboard'];

jest.mock('../../src/config/db', () => ({
  pool: {
    query: jest.fn(),
    execute: jest.fn(),
  },
}));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, _res, next) => {
    req.user = { id: 9, username: 'tester' };
    next();
  },
}));
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(async () => mockUserPermissions),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  attachRequestScope: jest.fn(async () => undefined),
}));
jest.mock('../../src/services/external/PublicMarketDataService', () => ({
  fetchDomesticMetalPrices: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { pool } = require('../../src/config/db');
const { PRICE_VIEW_PERMISSIONS } = require('../../src/utils/desensitizer');
const PublicMarketDataService = require('../../src/services/external/PublicMarketDataService');
const metalPricesController = require('../../src/controllers/business/metalPricesController');
const metalPricesRouter = require('../../src/routes/business/metalPrices');

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/metal-prices', metalPricesRouter);
  return app;
}

describe('metalPrices refresh permission & cooldown protection', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    metalPricesController._resetMetalPricesTestState();
    pool.execute.mockResolvedValue([[{ cnt: 0 }]]);
    PublicMarketDataService.fetchDomesticMetalPrices.mockResolvedValue({
      ALUMINUM: {
        name: '铝',
        symbol: 'ALUMINUM',
        price: 20500,
        change: 100,
        changePercent: 0.49,
        unit: '¥/吨',
        source: 'baotai:ADC12(楷鑫专用)',
      },
    });
  });

  test('仅具 dashboard 权限的普通用户无法调用 POST /refresh 触发外部抓取', async () => {
    mockUserPermissions = ['dashboard'];
    const app = createApp();

    const res = await request(app).post('/api/metal-prices/refresh').send({});
    expect(res.status).toBe(403);
    expect(PublicMarketDataService.fetchDomesticMetalPrices).not.toHaveBeenCalled();
  });

  test('POST /refresh 在 60 秒冷却窗口内复用最新行情，不重复抓取外部源', async () => {
    mockUserPermissions = [PRICE_VIEW_PERMISSIONS[0]];
    const app = createApp();

    const first = await request(app).post('/api/metal-prices/refresh').send({});
    expect(first.status).toBe(200);
    expect(first.body.data.cooldown).toBe(false);
    expect(first.body.data.ALUMINUM.price).toBe(20500);
    expect(PublicMarketDataService.fetchDomesticMetalPrices).toHaveBeenCalledTimes(1);

    const second = await request(app).post('/api/metal-prices/refresh').send({});
    expect(second.status).toBe(200);
    expect(second.body.data.cooldown).toBe(true);
    expect(second.body.data.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(PublicMarketDataService.fetchDomesticMetalPrices).toHaveBeenCalledTimes(1);
  });
});
