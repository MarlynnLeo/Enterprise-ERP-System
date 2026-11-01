jest.mock('../../src/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, res, next) => {
    req.user = { id: 7 };
    next();
  },
}));
jest.mock('../../src/middleware/priceAccessControl', () => ({
  desensitizeSensitiveResponse: () => (req, res, next) => next(),
  requirePriceMutationPermission: () => (req, res, next) => next(),
}));
jest.mock('../../src/middleware/unifiedFileUpload', () => ({
  FileUploadMiddlewares: new Proxy({}, { get: () => (req, res, next) => next() }),
}));

const fs = require('fs');
const path = require('path');
const http = require('node:http');
const express = require('express');
const request = require('supertest');
const PermissionService = require('../../src/services/PermissionService');
const routerFile = path.resolve(__dirname, '../../src/routes/financeRoutes.js');
// Keep the real route/middleware chain; only replace business handlers so
// permission tests cannot write invoices, receipts, uploads, or any database.
for (const [, controller] of fs
  .readFileSync(routerFile, 'utf8')
  .matchAll(/require\('(\.\.\/controllers\/[^']+)'\)/g)) {
  jest.doMock(
    path.resolve(path.dirname(routerFile), controller),
    () =>
      new Proxy(
        {},
        {
          get: () => (req, res) => res.json({ code: 200 }),
        }
      )
  );
}
const app = express();
const financeRouter = require(routerFile);
app.use('/finance', financeRouter);
jest.mock('../../src/controllers/business/finance/taxController', () => new Proxy({}, {
  get: () => (req, res) => res.json({ code: 200 }),
}));
jest.mock('../../src/controllers/business/finance/taxPartyOptionsController', () => ({
  getPartyOptions: (req, res) => res.json({ code: 200 }),
}));
app.use('/finance/tax', require('../../src/routes/business/finance/taxRoutes'));
let server;
beforeAll(async () => {
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
});
afterAll(async () => {
  if (server?.listening)
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
});

const financeEndpoints = financeRouter.stack
  .filter((layer) => layer.route)
  .flatMap((layer) => Object.keys(layer.route.methods).map((method) => [method, layer.route.path]));

test.each(financeEndpoints)(
  'a user without financial permissions is denied %s %s',
  async (method, routePath) => {
    PermissionService.getUserPermissions.mockResolvedValue([]);
    const url = routePath.replace(/:[A-Za-z][A-Za-z0-9_]*/g, '1');
    expect((await request(server)[method](`/finance${url}`)).status).toBe(403);
  }
);

test('cash collection permission can generate the number required by the receipt form', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['finance:ar:receive']);
  expect((await request(server).get('/finance/ar/receipts/generate-number')).status).toBe(200);
});

test('invoice creation permission does not grant receipt number allocation', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['finance:ar:create']);
  expect((await request(server).get('/finance/ar/receipts/generate-number')).status).toBe(403);
});

test('payment permission can select matching-currency accounts without cash management permission', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['finance:ap:pay']);
  expect((await request(server).get('/finance/ap/payments/accounts?currencyCode=USD')).status).toBe(
    200
  );
});

test('invoice viewing permission cannot list payment accounts', async () => {
  PermissionService.getUserPermissions.mockResolvedValue(['finance:ap:view']);
  expect((await request(server).get('/finance/ap/payments/accounts')).status).toBe(403);
});

test.each([
  ['/expenses/payment-accounts', 'finance:expenses:pay'],
  ['/tax/payment-accounts', 'finance:tax:pay'],
  ['/assets/disposal-accounts', 'finance:assets:execute'],
])('%s uses its business permission without granting cash data access', async (endpoint, permission) => {
  PermissionService.getUserPermissions.mockResolvedValue([permission]);
  expect((await request(server).get(`/finance${endpoint}`)).status).toBe(200);
  expect((await request(server).get('/finance/bank-accounts')).status).toBe(403);
  PermissionService.getUserPermissions.mockResolvedValue(['finance:cash:view']);
  expect((await request(server).get(`/finance${endpoint}`)).status).toBe(403);
});

test.each(['finance:tax:create', 'finance:tax:update'])(
  'tax party lookup accepts %s without base data permissions', async (permission) => {
    PermissionService.getUserPermissions.mockResolvedValue([permission]);
    expect((await request(server).get('/finance/tax/party-options?invoiceType=进项')).status).toBe(200);
    PermissionService.getUserPermissions.mockResolvedValue(['finance:tax:view']);
    expect((await request(server).get('/finance/tax/party-options?invoiceType=进项')).status).toBe(403);
  }
);
