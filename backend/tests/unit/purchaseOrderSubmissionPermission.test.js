/* global jest, beforeAll, afterAll, beforeEach, test, expect */
const express = require('express');
const http = require('http');
const request = require('supertest');
jest.mock('../../src/middleware/authEnhanced', () => ({ authenticateToken: (req, _res, next) => {
  req.user = { id: 9, username: '采购员' }; next();
} }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn(async () => {}) }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/middleware/priceAccessControl', () => ({
  desensitizeSensitiveResponse: () => (_req, _res, next) => next(),
  requirePriceMutationPermission: () => (_req, _res, next) => next(),
}));
jest.mock('../../src/controllers/business/purchase/purchaseOrderController', () => new Proxy({}, {
  get: (_object, name) => (_req, res) => res.json({ handler: name }),
}));
jest.mock('../../src/controllers/business/purchase/purchaseRequisitionController', () => new Proxy({}, { get: () => (_req, res) => res.end() }));
jest.mock('../../src/controllers/business/purchase/purchaseReceiptController', () => new Proxy({}, { get: () => (_req, res) => res.end() }));
jest.mock('../../src/controllers/business/purchase/purchaseReturnController', () => new Proxy({}, { get: () => (_req, res) => res.end() }));
jest.mock('../../src/controllers/outsourced/processingController', () => new Proxy({}, { get: () => (_req, res) => res.end() }));
const PermissionService = require('../../src/services/PermissionService');
let server;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/purchase', require('../../src/routes/purchaseRoutes'));
  server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });
beforeEach(() => PermissionService.getUserPermissions.mockReset());

test.each(['/orders/1/status', '/orders/batch-status'])('submit-only users may submit %s while update-only users are refused', async path => {
  const payload = { orderIds: [1], status: 'pending' };
  PermissionService.getUserPermissions.mockResolvedValue(['purchase:orders:submit']);
  expect((await request(server).put(`/purchase${path}`).send(payload)).status).toBe(200);
  PermissionService.getUserPermissions.mockResolvedValue(['purchase:orders:update']);
  const forbidden = await request(server).put(`/purchase${path}`).send(payload);
  expect(forbidden.status).toBe(403);
  expect(forbidden.body.message).toContain('purchase:orders:submit');
});

test.each(['/orders/1/status', '/orders/batch-status'])('ordinary %s status updates retain update permission', async path => {
  PermissionService.getUserPermissions.mockResolvedValue(['purchase:orders:submit']);
  expect((await request(server).put(`/purchase${path}`).send({ status: 'cancelled' })).status).toBe(403);
  PermissionService.getUserPermissions.mockResolvedValue(['purchase:orders:update']);
  expect((await request(server).put(`/purchase${path}`).send({ status: 'cancelled' })).status).toBe(200);
});

test.each([
  ['/orders/1/status', { newStatus: 'pending', status: 'cancelled' }],
  ['/orders/batch-status', { newStatus: 'cancelled', status: 'pending' }],
  ['/orders/1/status', { newStatus: 'pending' }],
  ['/orders/batch-status', { newStatus: 'pending' }],
])('%s follows controller alias precedence for %j and cannot bypass submit permission', async (path, body) => {
  PermissionService.getUserPermissions.mockResolvedValue(['purchase:orders:update']);
  expect((await request(server).put(`/purchase${path}`).send(body)).status).toBe(403);
  PermissionService.getUserPermissions.mockResolvedValue(['purchase:orders:submit']);
  expect((await request(server).put(`/purchase${path}`).send(body)).status).toBe(200);
});
