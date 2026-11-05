jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, res, next) => { req.user = { id: 1, username: 'tester' }; next(); },
}));
jest.mock('../../src/controllers/business/finance/budgetController', () => {
  const handlers = {};
  return new Proxy(handlers, { get(target, name) {
    target[name] ||= jest.fn((req, res) => res.json({
      data: { totalRecommendedBudget: 1000, overallAnalysis: '支出900，建议预算1000' },
    }));
    return target[name];
  } });
});

const express = require('express');
const request = require('supertest');
const PermissionService = require('../../src/services/PermissionService');
const controller = require('../../src/controllers/business/finance/budgetController');
const { PRICE_VIEW_PERMISSIONS } = require('../../src/utils/desensitizer');
const routes = require('../../src/routes/business/finance/budgetRoutes');
const app = express();
app.use('/budgets', routes);
const endpoints = [
  ['/ai/recommendation', 'getAIRecommendation'],
  ['/ai/year-comparison', 'getAIYearComparison'],
  ['/1/ai/anomalies', 'getAIAnomalies'],
  ['/1/ai/optimization', 'getAIOptimization'],
  ['/1/ai/comprehensive-report', 'getAIComprehensiveReport'],
];

beforeEach(() => {
  jest.clearAllMocks();
  PermissionService.getUserPermissions.mockResolvedValue(['finance:budgets:view']);
});

test.each(endpoints)('%s rejects financial AI before its controller without price permission', async (path, method) => {
  const response = await request(app).get(`/budgets${path}`);
  expect(response.status).toBe(403);
  expect(controller[method]).not.toHaveBeenCalled();
  expect(response.text).not.toMatch(/1000|支出900/);
});

test.each(PRICE_VIEW_PERMISSIONS)('existing amount permission %s retains access', async permission => {
  PermissionService.getUserPermissions.mockResolvedValue(['finance:budgets:view', permission]);
  const response = await request(app).get('/budgets/ai/recommendation');
  expect(response.status).toBe(200);
  expect(controller.getAIRecommendation).toHaveBeenCalledTimes(1);
  expect(response.body.data.totalRecommendedBudget).toBe(1000);
});

test('price permission alone does not grant the budget business permission', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['finance:price:view']);
  expect((await request(app).get('/budgets/ai/recommendation')).status).toBe(403);
  expect(controller.getAIRecommendation).not.toHaveBeenCalled();
});
