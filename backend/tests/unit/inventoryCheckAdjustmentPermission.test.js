/* global jest, beforeAll, afterAll, test, expect */
const express = require('express');
const http = require('http');
const request = require('supertest');
const mockController = new Proxy({}, { get: () => (_req, res) => res.json({ reached: true }) });
jest.mock('../../src/middleware/authEnhanced', () => ({ authenticateToken: (req, _res, next) => { req.user = { id: 7 }; next(); } }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn(async () => {}) }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/userUtils', () => ({ getUserIdentifierFromRequest: () => '仓管' }));
jest.mock('../../src/middleware/priceAccessControl', () => ({
  desensitizeSensitiveResponse: () => (_req, _res, next) => next(),
  requirePriceMutationPermission: () => (_req, _res, next) => next(),
}));
jest.mock('../../src/middleware/unifiedFileUpload', () => ({ FileUploadMiddlewares: { excel: (_req, _res, next) => next() } }));
jest.mock('../../src/controllers/business/inventory/inventoryStockController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryInboundController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryReleaseSourceController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryOutboundController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryTransferController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryCheckController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryLedgerController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryBatchController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryManualController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryConsistencyController', () => mockController);
jest.mock('../../src/controllers/business/inventory/inventoryDashboardController', () => mockController);
const PermissionService = require('../../src/services/PermissionService');
let server;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/inventory', require('../../src/routes/inventory'));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

test('count editors cannot adjust stock without the dedicated adjustment permission', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['inventory:check:update']);
  expect((await request(server).post('/inventory/check/1/result').send({ items: [] })).status).toBe(200);
  const denied = await request(server).post('/inventory/check/1/adjust').send({});
  expect(denied.status).toBe(403);
  expect(denied.body.message).toContain('inventory:stock:adjust');
});

test('stock adjusters may adjust while result editing still requires check update permission', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['inventory:stock:adjust']);
  expect((await request(server).post('/inventory/check/1/adjust').send({})).status).toBe(200);
  expect((await request(server).post('/inventory/check/1/result').send({ items: [] })).status).toBe(403);
});
