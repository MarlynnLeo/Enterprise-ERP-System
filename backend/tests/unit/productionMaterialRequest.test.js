jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn(),
  getUserRolePermissions: jest.fn(),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  loadUserDataScope: jest.fn(),
  canAccessLocation: jest.fn(),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(),
  ensureAccess: jest.requireActual('../../src/authorization/ScopeGuard').ensureAccess,
  getPolicy: jest.requireActual('../../src/authorization/ScopeGuard').getPolicy,
  applyListScope: jest.fn(),
  tryStampOwner: jest.fn((req) => ({ created_by: req.user.id })),
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: {
    generateInventoryOutboundCode: jest.fn(),
    generateInboundCode: jest.fn(),
  },
}));
jest.mock('../../src/controllers/business/inventory/inventoryConsistencyController', () => ({
  checkAndUpdateTaskStatus: jest.fn(),
  _syncProductionStatus: jest.fn(),
}));
jest.mock('../../src/controllers/business/inventory/outbound/outboundBomController', () => ({
  fetchBomItemsForOutbound: jest.fn(),
}));
jest.mock('../../src/services/business/ExcessIssueService', () => ({
  checkBatchExcess: jest.fn(),
}));
jest.mock('../../src/services/business/TaskLifecycleService', () => ({
  promoteTaskStatus: jest.fn(),
}));
jest.mock('../../src/services/business/InboundTransactionService', () => ({
  assertGenericInboundSource: jest.fn(),
  validateProductionSource: jest.fn(),
}));
jest.mock('../../src/services/business/FinalInspectionReleaseService', () => ({
  validate: jest.fn(),
}));
jest.mock('../../src/services/business/PeriodValidationService', () => ({
  validateInventoryTransaction: jest.fn(),
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const service = require('../../src/services/business/ProductionMaterialRequestService');
const controller = require('../../src/controllers/business/production/materialRequestController');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const { CodeGenerators } = require('../../src/utils/codeGenerator');
const PeriodValidationService = require('../../src/services/business/PeriodValidationService');
const ExcessIssueService = require('../../src/services/business/ExcessIssueService');
const TaskLifecycleService = require('../../src/services/business/TaskLifecycleService');
const InboundTransactionService = require('../../src/services/business/InboundTransactionService');
let database;
let connection;
let transaction;
let failInboundItem;
let loseCommitResponse;

const request = () => ({
  user: { id: 7, username: 'worker', realName: '操作工', tokenVersion: 0 },
  userPermissions: ['production:exchange:create'],
  headers: { 'idempotency-key': 'exchange-1' },
  params: { id: '8' },
});
const body = (changes = {}) => ({
  requestType: 'exchange',
  toMaterialId: 302,
  fromMaterialId: 301,
  toUnitId: 1,
  fromUnitId: 1,
  quantity: 2,
  returnLocationId: 10,
  reason: '规格替换',
  remark: '现场申请',
  ...changes,
});
const count = (table) => database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });

async function execute(sql, parameters = []) {
  if (failInboundItem && sql.includes('INSERT INTO inventory_inbound_items'))
    throw new Error('simulated second document failure');
  let adapted = sql.replace(/\s+FOR\s+(UPDATE|SHARE)\b/gi, '');
  adapted = adapted.replace(
    /ON DUPLICATE KEY UPDATE request_key = VALUES\(request_key\)/,
    'ON CONFLICT (user_id, scope, request_key) DO UPDATE SET request_key = excluded.request_key'
  );
  const statement = database.prepare(adapted);
  if (/^\s*SELECT/i.test(adapted)) return [statement.all(...parameters)];
  const result = statement.run(...parameters);
  return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
}

beforeEach(() => {
  jest.clearAllMocks();
  database = new DatabaseSync(':memory:');
  transaction = false;
  failInboundItem = false;
  loseCommitResponse = false;
  database.exec(`
    CREATE TABLE business_operation_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER,
      scope TEXT, request_key TEXT, payload_hash TEXT, response_json TEXT, created_at TEXT, completed_at TEXT,
      UNIQUE(user_id, scope, request_key));
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, code TEXT, status TEXT, plan_id INTEGER,
      product_id INTEGER, quantity REAL, deleted_at TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, real_name TEXT, status INTEGER,
      avatar TEXT, department_id INTEGER, token_version INTEGER);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, unit_id INTEGER, location_id INTEGER,
      price REAL, cost_price REAL, status INTEGER, deleted_at TEXT);
    CREATE TABLE inventory_outbound (id INTEGER PRIMARY KEY AUTOINCREMENT, outbound_no TEXT, outbound_date TEXT,
      status TEXT, outbound_type TEXT, operator TEXT, remark TEXT, reference_id INTEGER, reference_type TEXT,
      production_task_id INTEGER, issue_reason TEXT, is_excess INTEGER, created_by INTEGER, deleted_at TEXT);
    CREATE TABLE inventory_outbound_items (id INTEGER PRIMARY KEY AUTOINCREMENT, outbound_id INTEGER,
      material_id INTEGER, quantity REAL, planned_quantity REAL, actual_quantity REAL, shortage_quantity REAL,
      is_shortage INTEGER, unit_id INTEGER, remark TEXT);
    CREATE TABLE inventory_inbound (id INTEGER PRIMARY KEY AUTOINCREMENT, inbound_no TEXT, inbound_date TEXT,
      inbound_type TEXT, reference_type TEXT, reference_id INTEGER, reference_no TEXT, location_id INTEGER,
      status TEXT, operator TEXT, remark TEXT, created_by INTEGER, inspection_id INTEGER, inspection_no TEXT,
      deleted_at TEXT, is_deleted INTEGER DEFAULT 0);
    CREATE TABLE inventory_inbound_items (id INTEGER PRIMARY KEY AUTOINCREMENT, inbound_id INTEGER,
      material_id INTEGER, quantity REAL, unit_id INTEGER, location_id INTEGER, batch_number TEXT, remark TEXT);
    CREATE TABLE inventory_ledger (material_id INTEGER, location_id INTEGER, quantity REAL);
    INSERT INTO production_tasks VALUES(8,'TASK-8','in_progress',NULL,500,10,NULL);
    INSERT INTO users VALUES(7,'worker','操作工',1,NULL,NULL,0);
    INSERT INTO units VALUES(1,'个',1,NULL),(2,'米',1,NULL);
    INSERT INTO locations VALUES(10,'退回仓库',1,NULL),(11,'物料仓库',1,NULL);
    INSERT INTO materials VALUES(301,'OLD','原物料',1,11,0,0,1,NULL),(302,'NEW','新物料',1,11,0,0,1,NULL);
    INSERT INTO inventory_ledger VALUES(302,11,100),(301,11,20);
  `);
  connection = {
    query: jest.fn(execute),
    execute: jest.fn(execute),
    release: jest.fn(),
    beginTransaction: jest.fn(async () => {
      database.exec('BEGIN');
      transaction = true;
    }),
    commit: jest.fn(async () => {
      database.exec('COMMIT');
      transaction = false;
      if (loseCommitResponse) {
        loseCommitResponse = false;
        throw Object.assign(new Error('commit response lost'), { code: 'ECONNRESET' });
      }
    }),
    rollback: jest.fn(async () => {
      if (transaction) database.exec('ROLLBACK');
      transaction = false;
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
  pool.query.mockImplementation(execute);
  pool.execute.mockImplementation(execute);
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockResolvedValue([
    'production:exchange:create',
    'production:supplement:create',
  ]);
  DataScopeService.loadUserDataScope.mockResolvedValue({ type: 1 });
  DataScopeService.canAccessLocation.mockResolvedValue(true);
  ScopeGuard.assertAccess.mockResolvedValue(true);
  ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: '', params: [] });
  let code = 0;
  CodeGenerators.generateInventoryOutboundCode.mockImplementation(async () => `OUT-${++code}`);
  CodeGenerators.generateInboundCode.mockImplementation(async () => `IN-${++code}`);
  PeriodValidationService.validateInventoryTransaction.mockResolvedValue({ allowed: true });
  ExcessIssueService.checkBatchExcess.mockResolvedValue([
    { materialId: 302, isExcess: true, excessQty: 2 },
  ]);
  TaskLifecycleService.promoteTaskStatus.mockResolvedValue({ promoted: false });
});

afterEach(() => database.close());

test('exchange creates both real draft documents in one transaction without changing inventory', async () => {
  const result = await service.create(request(), '8', body(), 'exchange-1');
  expect(result).toMatchObject({
    status: 'draft',
    outboundId: 1,
    outboundNo: 'OUT-1',
    inboundId: 1,
    inboundNo: 'IN-2',
  });
  expect(count('inventory_outbound')).toBe(1);
  expect(count('inventory_inbound')).toBe(1);
  expect(
    database
      .prepare('SELECT status,reference_type,reference_id,created_by FROM inventory_outbound')
      .get()
  ).toMatchObject({
    status: 'draft',
    reference_type: 'production_task',
    reference_id: 8,
    created_by: 7,
  });
  expect(
    database
      .prepare(
        'SELECT status,reference_type,reference_id,location_id,created_by FROM inventory_inbound'
      )
      .get()
  ).toMatchObject({
    status: 'draft',
    reference_type: 'production_task',
    reference_id: 8,
    location_id: 10,
    created_by: 7,
  });
  expect(database.prepare('SELECT SUM(quantity) AS total FROM inventory_ledger').get().total).toBe(
    120
  );
  expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(InboundTransactionService.validateProductionSource).toHaveBeenCalledWith(
    connection,
    expect.objectContaining({ inbound_type: 'production_return', reference_id: 8 }),
    expect.any(Array),
    expect.any(Object)
  );
  expect(PeriodValidationService.validateInventoryTransaction).toHaveBeenCalledWith(
    expect.any(String),
    connection
  );
});

test('supplement creates one draft and no return document', async () => {
  const result = await service.create(
    request(),
    8,
    body({ requestType: 'supplement' }),
    'supplement-1'
  );
  expect(result).toMatchObject({ status: 'draft', inboundId: null, inboundNo: null });
  expect(count('inventory_outbound')).toBe(1);
  expect(count('inventory_inbound')).toBe(0);
});

test('supplement with defectiveReturn creates both supplement outbound and defective_return inbound atomically', async () => {
  const req = {
    ...request(),
    userPermissions: ['production:supplement:create'],
    headers: { 'idempotency-key': 'supplement-defective-1' },
  };
  const result = await service.create(
    req,
    8,
    {
      requestType: 'supplement',
      toMaterialId: 302,
      toUnitId: 1,
      quantity: 3,
      defectiveReturn: true,
      returnLocationId: 10,
      reason: '来料不良',
      remark: '外观破损退回隔离仓',
    },
    'supplement-defective-1'
  );
  expect(result).toMatchObject({
    status: 'draft',
    outboundId: 1,
    outboundNo: 'OUT-1',
    inboundId: 1,
    inboundNo: 'IN-2',
    outboundStatus: 'draft',
    inboundStatus: 'draft',
  });
  expect(
    database.prepare('SELECT inbound_type, location_id FROM inventory_inbound').get()
  ).toMatchObject({
    inbound_type: 'defective_return',
    location_id: 10,
  });
});

test('failure while writing the second document rolls back both documents and the receipt', async () => {
  failInboundItem = true;
  await expect(service.create(request(), 8, body(), 'exchange-1')).rejects.toMatchObject({
    transactionCommitted: false,
  });
  for (const table of [
    'inventory_outbound',
    'inventory_outbound_items',
    'inventory_inbound',
    'inventory_inbound_items',
    'business_operation_requests',
  ])
    expect(count(table)).toBe(0);
  expect(connection.commit).not.toHaveBeenCalled();
  failInboundItem = false;
  expect(await service.create(request(), 8, body(), 'exchange-1')).toMatchObject({
    status: 'draft',
  });
});

test('same key and normalized payload replays the original receipt instead of creating documents', async () => {
  const first = await service.create(request(), 8, body(), 'exchange-1');
  const replay = await service.create(
    request(),
    '8',
    body({ quantity: '2', toMaterialId: '302', reason: ' 规格替换 ' }),
    'exchange-1'
  );
  expect(replay).toEqual({ ...first, replayed: true });
  expect(count('inventory_outbound')).toBe(1);
  expect(count('inventory_inbound')).toBe(1);
  expect(CodeGenerators.generateInventoryOutboundCode).toHaveBeenCalledTimes(1);
  expect(ScopeGuard.applyListScope).toHaveBeenCalledWith(expect.any(Object), 'inventory_inbound', {
    tableAlias: 'receipt_doc',
  });
});

test('same key with different payload returns 409 and preserves the original documents', async () => {
  await service.create(request(), 8, body(), 'exchange-1');
  await expect(
    service.create(request(), 8, body({ quantity: 3 }), 'exchange-1')
  ).rejects.toMatchObject({
    statusCode: 409,
    code: 'IDEMPOTENCY_CONFLICT',
    transactionCommitted: true,
  });
  expect(count('inventory_outbound')).toBe(1);
  expect(count('inventory_inbound')).toBe(1);
});

test('lost COMMIT response stays uncertain and retry retrieves the committed receipt', async () => {
  loseCommitResponse = true;
  await expect(service.create(request(), 8, body(), 'exchange-1')).rejects.toMatchObject({
    transactionCommitted: null,
  });
  expect(count('inventory_outbound')).toBe(1);
  expect(count('inventory_inbound')).toBe(1);
  expect(await service.create(request(), 8, body(), 'exchange-1')).toMatchObject({
    replayed: true,
    outboundId: 1,
    inboundId: 1,
  });
  expect(count('inventory_outbound')).toBe(1);
});

test('replays recheck current permissions even after the task has completed', async () => {
  await service.create(request(), 8, body(), 'exchange-1');
  database.exec("UPDATE production_tasks SET status='completed' WHERE id=8");
  expect(await service.create(request(), 8, body(), 'exchange-1')).toMatchObject({
    replayed: true,
  });
  PermissionService.getUserRolePermissions.mockResolvedValue([]);
  await expect(service.create(request(), 8, body(), 'exchange-1')).rejects.toMatchObject({
    httpStatus: 403,
    transactionCommitted: true,
  });
  expect(count('inventory_outbound')).toBe(1);
});

test('task scope, warehouse scope and mismatched units deny creation before any document write', async () => {
  ScopeGuard.assertAccess.mockResolvedValueOnce(false);
  await expect(service.create(request(), 8, body(), 'deny-task')).rejects.toMatchObject({
    transactionCommitted: false,
  });
  DataScopeService.canAccessLocation.mockImplementation(async (_req, id) => id !== 10);
  await expect(service.create(request(), 8, body(), 'deny-location')).rejects.toMatchObject({
    httpStatus: 403,
    transactionCommitted: false,
  });
  DataScopeService.canAccessLocation.mockResolvedValue(true);
  await expect(
    service.create(request(), 8, body({ toUnitId: 2 }), 'deny-unit')
  ).rejects.toMatchObject({ httpStatus: 400, transactionCommitted: false });
  expect(count('inventory_outbound')).toBe(0);
  expect(count('inventory_inbound')).toBe(0);
});

test('request type needs its corresponding permission rather than any material request permission', async () => {
  PermissionService.getUserRolePermissions.mockResolvedValue(['production:supplement:create']);
  await expect(service.create(request(), 8, body(), 'deny-exchange')).rejects.toMatchObject({
    httpStatus: 403,
    transactionCommitted: false,
  });
  expect(count('inventory_outbound')).toBe(0);
});

test('the HTTP endpoint returns success and preserves commit evidence on errors', async () => {
  const req = { ...request(), body: body() };
  const res = response();
  await controller.create(req, res);
  expect(res.status).toHaveBeenCalledWith(201);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({
      success: true,
      data: expect.objectContaining({ outboundId: 1, inboundId: 1, status: 'draft' }),
    })
  );
  const conflict = response();
  await controller.create({ ...req, body: body({ quantity: 3 }) }, conflict);
  expect(conflict.status).toHaveBeenCalledWith(409);
  expect(conflict.json).toHaveBeenCalledWith(
    expect.objectContaining({
      code: 'IDEMPOTENCY_CONFLICT',
      data: { transactionCommitted: true },
    })
  );
});

test('the HTTP endpoint never converts an uncertain commit into a rollback claim', async () => {
  loseCommitResponse = true;
  const res = response();
  await controller.create({ ...request(), body: body() }, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ data: { transactionCommitted: null } })
  );
});

test('a receipt retry cannot claim rollback when a connection cannot be acquired', async () => {
  await service.create(request(), 8, body(), 'exchange-1');
  pool.getConnection.mockRejectedValueOnce(new Error('pool temporarily unavailable'));
  const res = response();
  await controller.create({ ...request(), body: body() }, res);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({ data: { transactionCommitted: null } })
  );
  expect(count('inventory_outbound')).toBe(1);
});
