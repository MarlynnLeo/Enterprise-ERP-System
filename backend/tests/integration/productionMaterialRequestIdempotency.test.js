jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generateInventoryOutboundCode: jest.fn(), generateInboundCode: jest.fn() },
}));
jest.mock('../../src/services/business/PeriodValidationService', () => ({
  validateInventoryTransaction: jest.fn(async () => ({ allowed: true })),
}));
jest.mock('../../src/services/business/ExcessIssueService', () => ({
  checkBatchExcess: jest.fn(async () => []),
}));

const mysql = require('mysql2/promise');
const config = require('../../knexfile').test;
const knex = require('knex')(config);
const nativePool = mysql.createPool({
  ...config.connection,
  connectionLimit: 5,
  dateStrings: true,
  decimalNumbers: true,
});
const { pool } = require('../../src/config/db');
const { CodeGenerators } = require('../../src/utils/codeGenerator');
const service = require('../../src/services/business/ProductionMaterialRequestService');
const {
  _createOutbound,
} = require('../../src/controllers/business/inventory/outbound/outboundCrudController');
const actorService = require('../../src/services/auth/TransactionalActorService');
const migration = require('../../migrations/20261105000100_create_operation_receipts');

const definitions = {
  users:
    'id INT PRIMARY KEY, username VARCHAR(50), real_name VARCHAR(50), avatar VARCHAR(255), department_id INT, status TINYINT, token_version INT',
  roles:
    'id INT PRIMARY KEY, code VARCHAR(50), name VARCHAR(50), status TINYINT, is_super_admin TINYINT, data_scope INT',
  user_roles: 'user_id INT,role_id INT',
  permissions: 'id INT PRIMARY KEY,code VARCHAR(100),status TINYINT',
  role_permissions: 'role_id INT,permission_id INT',
  role_data_departments: 'role_id INT,department_id INT',
  role_data_locations: 'role_id INT,location_id INT',
  departments: 'id INT PRIMARY KEY,name VARCHAR(50),code VARCHAR(50),parent_id INT',
  production_tasks:
    'id INT PRIMARY KEY,code VARCHAR(50),status VARCHAR(40),plan_id INT,product_id INT,quantity DECIMAL(15,6),manager VARCHAR(50),created_by INT,actual_start_time DATETIME NULL,updated_at DATETIME NULL,deleted_at DATETIME NULL',
  production_plans:
    'id INT PRIMARY KEY,status VARCHAR(40),department_id INT,quantity DECIMAL(15,6),bom_id INT,created_by INT,deleted_at DATETIME NULL',
  units: 'id INT PRIMARY KEY,name VARCHAR(50),status TINYINT,deleted_at DATETIME NULL',
  locations: 'id INT PRIMARY KEY,name VARCHAR(50),status TINYINT,deleted_at DATETIME NULL',
  materials:
    'id INT PRIMARY KEY,code VARCHAR(50),name VARCHAR(50),specs VARCHAR(50),unit_id INT,location_id INT,production_group_id INT,price DECIMAL(15,2),cost_price DECIMAL(15,2),status TINYINT,deleted_at DATETIME NULL',
  bom_masters:
    'id INT PRIMARY KEY,product_id INT,status TINYINT,approved_by VARCHAR(50),approved_at DATETIME NULL,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,deleted_at DATETIME NULL',
  bom_details:
    'id INT PRIMARY KEY,bom_id INT,material_id INT,quantity DECIMAL(15,6),base_quantity DECIMAL(15,6) DEFAULT 1',
  inventory_outbound:
    'id INT AUTO_INCREMENT PRIMARY KEY,outbound_no VARCHAR(50) UNIQUE,outbound_date DATE,status VARCHAR(40),outbound_type VARCHAR(40),operator VARCHAR(50),remark TEXT,reference_id INT,reference_type VARCHAR(50),production_task_id INT,source_task_ids JSON,issue_reason VARCHAR(200),is_excess TINYINT,created_by INT,deleted_at DATETIME NULL',
  inventory_outbound_items:
    'id INT AUTO_INCREMENT PRIMARY KEY,outbound_id INT,material_id INT,quantity DECIMAL(15,6),planned_quantity DECIMAL(15,6),actual_quantity DECIMAL(15,6),shortage_quantity DECIMAL(15,6),is_shortage TINYINT,unit_id INT,remark TEXT',
  inventory_inbound:
    'id INT AUTO_INCREMENT PRIMARY KEY,inbound_no VARCHAR(50) UNIQUE,inbound_date DATE,inbound_type VARCHAR(40),reference_type VARCHAR(50),reference_id INT,reference_no VARCHAR(50),location_id INT,status VARCHAR(40),operator VARCHAR(50),remark TEXT,created_by INT,inspection_id INT,inspection_no VARCHAR(50),deleted_at DATETIME NULL,is_deleted TINYINT DEFAULT 0',
  inventory_inbound_items:
    'id INT AUTO_INCREMENT PRIMARY KEY,inbound_id INT,material_id INT,quantity DECIMAL(15,6),unit_id INT,location_id INT,batch_number VARCHAR(50),remark TEXT',
  inventory_ledger:
    'id INT AUTO_INCREMENT PRIMARY KEY,material_id INT,location_id INT,quantity DECIMAL(15,6)',
};
const tables = [...Object.keys(definitions), 'business_operation_requests', 'ai_operations'];
let names;
let fixture;
let acquired;
let loseCommitResponse;
let onActorLockRequested;
let onTaskLockRequested;
let code;

const req = (userId = 7) => ({
  user: { id: userId, tokenVersion: 3, username: 'stale-name', realName: '旧显示名' },
  userPermissions: ['*'],
  authzScope: { type: 1 },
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
const create = (key = 'exchange-1', changes = {}, request = req()) =>
  service.create(request, 8, body(changes), key);
const rows = (table) => knex(names[table]).select('*');
const remap = (sql) =>
  sql.replace(new RegExp(`\\b(${tables.join('|')})\\b`, 'g'), (table) => names[table]);

async function openConnection() {
  const connection = await nativePool.getConnection();
  const query = (method) => (sql, bindings) => {
    const operation = connection[method](remap(sql), bindings);
    if (/FROM users WHERE/.test(sql) && sql.includes('FOR UPDATE')) onActorLockRequested?.();
    if (/FROM production_tasks WHERE/.test(sql) && sql.includes('FOR UPDATE'))
      onTaskLockRequested?.();
    return operation;
  };
  const adapter = {
    execute: query('execute'),
    query: query('query'),
    beginTransaction: () => connection.beginTransaction(),
    commit: async () => {
      await connection.commit();
      if (loseCommitResponse) {
        loseCommitResponse = false;
        throw Object.assign(new Error('commit response lost'), { code: 'ECONNRESET' });
      }
    },
    rollback: () => connection.rollback(),
    release: jest.fn(() => connection.release()),
    destroy: () => connection.destroy(),
  };
  acquired.push(adapter);
  return adapter;
}

beforeAll(async () => {
  if (config.connection.database !== (process.env.TEST_DB_NAME || 'erp_test'))
    throw new Error('Business operation fixtures require the isolated test database');
  const prefix = `audit_req_${process.pid}_${Date.now()}_`;
  names = Object.fromEntries(tables.map((table) => [table, prefix + table]));
  for (const [table, definition] of Object.entries(definitions))
    await knex.raw(`CREATE TABLE ?? (${definition}) ENGINE=InnoDB`, [names[table]]);
  fixture = Object.assign((table) => knex(names[table]), {
    fn: knex.fn,
    schema: {
      createTable: (table, callback) => knex.schema.createTable(names[table], callback),
      dropTable: (table) => knex.schema.dropTable(names[table]),
    },
  });
  await migration.up(fixture);
});

beforeEach(async () => {
  acquired = [];
  code = 0;
  loseCommitResponse = false;
  onActorLockRequested = null;
  onTaskLockRequested = null;
  for (const table of tables) await knex(names[table]).delete();
  await knex(names.users).insert(
    [7, 8].map((id) => ({
      id,
      username: `worker-${id}`,
      real_name: `操作工${id}`,
      department_id: 9,
      status: 1,
      token_version: 3,
    }))
  );
  await knex(names.roles).insert({
    id: 4,
    code: 'receipt-fixture',
    name: '测试角色',
    status: 1,
    is_super_admin: 0,
    data_scope: 1,
  });
  await knex(names.user_roles).insert([7, 8].map((user_id) => ({ user_id, role_id: 4 })));
  await knex(names.permissions).insert(
    ['production:exchange:create', 'production:supplement:create', 'inventory:inbound:create'].map(
      (permission, index) => ({ id: index + 1, code: permission, status: 1 })
    )
  );
  await knex(names.role_permissions).insert(
    [1, 2, 3].map((permission_id) => ({ role_id: 4, permission_id }))
  );
  await knex(names.departments).insert([
    { id: 1, name: '生产部', code: '10005' },
    { id: 9, name: '车间A', parent_id: 1 },
    { id: 10, name: '车间B', parent_id: 1 },
  ]);
  await knex(names.production_plans).insert({
    id: 80,
    status: 'allocated',
    department_id: 9,
    quantity: 10,
    created_by: 7,
  });
  await knex(names.production_tasks).insert({
    id: 8,
    code: 'TASK-8',
    status: 'pending',
    plan_id: 80,
    product_id: 500,
    quantity: 10,
    manager: '车间A',
    created_by: 7,
  });
  await knex(names.units).insert({ id: 1, name: '个', status: 1 });
  await knex(names.locations).insert(
    [10, 11, 12].map((id) => ({ id, name: `仓库${id}`, status: 1 }))
  );
  await knex(names.materials).insert(
    [301, 302, 500].map((id) => ({
      id,
      code: `M-${id}`,
      name: `物料${id}`,
      unit_id: 1,
      location_id: 11,
      production_group_id: 9,
      price: 0,
      cost_price: 0,
      status: 1,
    }))
  );
  await knex(names.inventory_ledger).insert([
    { material_id: 302, location_id: 11, quantity: 100 },
    { material_id: 301, location_id: 11, quantity: 20 },
  ]);
  pool.getConnection.mockImplementation(openConnection);
  pool.execute.mockImplementation(() => {
    throw new Error('Authorization must use the transaction connection');
  });
  pool.query.mockImplementation(() => {
    throw new Error('Authorization must use the transaction connection');
  });
  CodeGenerators.generateInventoryOutboundCode.mockImplementation(async () => `OUT-${++code}`);
  CodeGenerators.generateInboundCode.mockImplementation(async () => `IN-${++code}`);
});

afterEach(() => {
  acquired.forEach((connection) => expect(connection.release).toHaveBeenCalledTimes(1));
});

afterAll(async () => {
  if (names)
    for (const table of [...tables].reverse())
      await knex.raw('DROP TABLE IF EXISTS ??', [names[table]]);
  await nativePool.end();
  await knex.destroy();
});

test('concurrent normalized retries create one pair of drafts, one receipt and leave task, plan and inventory unchanged', async () => {
  const results = await Promise.all([
    create(),
    create('exchange-1', { quantity: '2', toMaterialId: '302', reason: ' 规格替换 ' }),
  ]);
  expect(results.map((result) => Boolean(result.replayed)).sort()).toEqual([false, true]);
  expect(results[0].outboundId).toBe(results[1].outboundId);
  expect(results[0].inboundId).toBe(results[1].inboundId);
  for (const table of [
    'inventory_outbound',
    'inventory_outbound_items',
    'inventory_inbound',
    'inventory_inbound_items',
    'business_operation_requests',
  ])
    expect(await rows(table)).toHaveLength(1);
  expect((await rows('production_tasks'))[0]).toMatchObject({
    status: 'pending',
    actual_start_time: null,
  });
  expect((await rows('production_plans'))[0].status).toBe('allocated');
  expect(
    Number((await knex(names.inventory_ledger).sum({ total: 'quantity' }).first()).total)
  ).toBe(120);
  expect((await rows('inventory_outbound'))[0].operator).toBe('操作工7');
});

test('concurrent conflicting reuse cannot rebind a committed request', async () => {
  const results = await Promise.allSettled([create(), create('exchange-1', { quantity: 3 })]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((result) => result.status === 'rejected').reason).toMatchObject({
    statusCode: 409,
    code: 'IDEMPOTENCY_CONFLICT',
    transactionCommitted: true,
  });
  expect(await rows('inventory_outbound')).toHaveLength(1);
  expect(await rows('inventory_inbound')).toHaveLength(1);
});

test('the same key belongs to its authenticated owner', async () => {
  const result = await Promise.all([create(), create('exchange-1', {}, req(8))]);
  expect(new Set(result.map((receipt) => receipt.outboundId)).size).toBe(2);
  expect((await rows('business_operation_requests')).map((row) => row.user_id).sort()).toEqual([
    7, 8,
  ]);
});

test('a real SQL rejection of the second document rolls back both drafts and the receipt, then permits the original retry', async () => {
  const trigger = `${names.inventory_inbound_items}_reject`;
  await knex.raw(
    "CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture reject second document'",
    [trigger, names.inventory_inbound_items]
  );
  try {
    await expect(create()).rejects.toMatchObject({
      code: 'ER_SIGNAL_EXCEPTION',
      transactionCommitted: false,
    });
    for (const table of [
      'inventory_outbound',
      'inventory_outbound_items',
      'inventory_inbound',
      'inventory_inbound_items',
      'business_operation_requests',
    ])
      expect(await rows(table)).toHaveLength(0);
  } finally {
    await knex.raw('DROP TRIGGER IF EXISTS ??', [trigger]);
  }
  expect(await create()).toMatchObject({
    status: 'draft',
    outboundStatus: 'draft',
    inboundStatus: 'draft',
  });
});

test('a lost COMMIT response remains unknown and the same frozen request recovers the persisted result', async () => {
  loseCommitResponse = true;
  await expect(create()).rejects.toMatchObject({ code: 'ECONNRESET', transactionCommitted: null });
  expect(await rows('inventory_outbound')).toHaveLength(1);
  expect(await create()).toMatchObject({ replayed: true, status: 'draft' });
  expect(await rows('inventory_outbound')).toHaveLength(1);
  expect(await rows('business_operation_requests')).toHaveLength(1);
});

test('a queued old session is rejected after the user lock releases a committed revocation', async () => {
  const blocker = await nativePool.getConnection();
  let blocking = false;
  try {
    await blocker.beginTransaction();
    blocking = true;
    await blocker.execute(`SELECT id FROM ${names.users} WHERE id=7 FOR UPDATE`);
    let signal;
    const locked = new Promise((resolve) => {
      signal = resolve;
    });
    onActorLockRequested = signal;
    const queued = create();
    await locked;
    await blocker.execute(`UPDATE ${names.users} SET token_version=4 WHERE id=7`);
    await blocker.commit();
    blocking = false;
    await expect(queued).rejects.toMatchObject({
      statusCode: 401,
      code: 'UNAUTHORIZED',
      transactionCommitted: null,
    });
    expect(await rows('inventory_outbound')).toHaveLength(0);
    expect(await rows('business_operation_requests')).toHaveLength(0);
  } finally {
    if (blocking) await blocker.rollback();
    blocker.release();
  }
});

test('a waiting request rechecks the locked task assignment after another workshop takes ownership', async () => {
  const blocker = await nativePool.getConnection();
  let blocking = false;
  try {
    await blocker.beginTransaction();
    blocking = true;
    await blocker.execute(`SELECT id FROM ${names.production_tasks} WHERE id=8 FOR UPDATE`);
    let signal;
    const locked = new Promise((resolve) => {
      signal = resolve;
    });
    onTaskLockRequested = signal;
    const queued = create();
    await locked;
    await blocker.execute(`UPDATE ${names.production_tasks} SET manager='车间B' WHERE id=8`);
    await blocker.commit();
    blocking = false;
    await expect(queued).rejects.toMatchObject({ httpStatus: 403, transactionCommitted: false });
    expect(await rows('inventory_outbound')).toHaveLength(0);
    expect(await rows('business_operation_requests')).toHaveLength(0);
  } finally {
    if (blocking) await blocker.rollback();
    blocker.release();
  }
});

test('current transaction warehouse scopes reject an unauthorized return without preserving a partial outbound', async () => {
  await knex(names.roles).where({ id: 4 }).update({ data_scope: 5 });
  await knex(names.role_data_departments).insert({ role_id: 4, department_id: 9 });
  await knex(names.role_data_locations).insert({ role_id: 4, location_id: 11 });
  await expect(create()).rejects.toMatchObject({ httpStatus: 403, transactionCommitted: false });
  expect(await rows('inventory_outbound')).toHaveLength(0);
  expect(await rows('inventory_inbound')).toHaveLength(0);
  await knex(names.role_data_locations).insert({ role_id: 4, location_id: 10 });
  expect(await create()).toMatchObject({ status: 'draft' });
});

test('replays refresh completed, cancelled and deleted document states while retaining the immutable creation receipt', async () => {
  const original = await create();
  await knex(names.inventory_outbound)
    .where({ id: original.outboundId })
    .update({ status: 'completed' });
  await knex(names.inventory_inbound)
    .where({ id: original.inboundId })
    .update({ status: 'cancelled' });
  const replay = await create();
  expect(replay).toMatchObject({
    replayed: true,
    status: 'draft',
    outboundStatus: 'completed',
    inboundStatus: 'cancelled',
    requiresWarehouseAction: false,
  });
  await knex(names.inventory_outbound)
    .where({ id: original.outboundId })
    .update({ deleted_at: knex.fn.now() });
  await knex(names.inventory_inbound).where({ id: original.inboundId }).update({ is_deleted: 1 });
  expect(await create()).toMatchObject({
    replayed: true,
    outboundStatus: 'deleted',
    inboundStatus: 'deleted',
    requiresWarehouseAction: false,
  });
  await knex(names.inventory_outbound).where({ id: original.outboundId }).delete();
  expect(await create()).toMatchObject({
    replayed: true,
    outboundId: original.outboundId,
    outboundStatus: 'deleted',
  });
  const stored = (await rows('business_operation_requests'))[0].response_json;
  expect(typeof stored === 'string' ? JSON.parse(stored) : stored).toMatchObject({
    outboundStatus: 'draft',
    inboundStatus: 'draft',
  });
});

test('replays recheck current permissions and object scope rather than trusting request claims', async () => {
  const original = await create();
  await knex(names.role_permissions).delete();
  await expect(create()).rejects.toMatchObject({ httpStatus: 403, transactionCommitted: true });
  await knex(names.role_permissions).insert({ role_id: 4, permission_id: 1 });
  await knex(names.roles).where({ id: 4 }).update({ data_scope: 4 });
  await knex(names.inventory_outbound).where({ id: original.outboundId }).update({ created_by: 8 });
  await expect(create()).rejects.toMatchObject({ httpStatus: 403, transactionCommitted: true });
  expect(await rows('inventory_outbound')).toHaveLength(1);
});

test('confirmed creation still uses the existing task lifecycle after a draft left the task untouched', async () => {
  await knex(names.production_tasks).where({ id: 8 }).update({ plan_id: null });
  await knex(names.bom_masters).insert({ id: 1, product_id: 500, status: 1 });
  await knex(names.bom_details).insert({ id: 1, bom_id: 1, material_id: 302, quantity: 1 });
  const connection = await openConnection();
  try {
    await connection.beginTransaction();
    const context = actorService.buildRequestContext(
      req(),
      await actorService.lockActor(connection, req().user)
    );
    const result = await _createOutbound(
      {
        outboundDate: '2026-11-05',
        status: 'confirmed',
        productionTaskId: 8,
        created_by: 7,
        operator: '操作工7',
        items: [{ materialId: 302, quantity: 10, unitId: 1 }],
        request: context,
      },
      { connection }
    );
    await connection.commit();
    expect(result.status).toBe('confirmed');
    expect((await rows('production_tasks'))[0].status).toBe('preparing');
    expect((await rows('inventory_outbound'))[0].status).toBe('confirmed');
    expect(await rows('inventory_ledger')).toHaveLength(2);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
});

test('rollback of the receipt migration is blocked once a business result has been recorded', async () => {
  await create();
  await expect(migration.down(fixture)).rejects.toThrow('不能删除操作回执表');
  expect(await rows('business_operation_requests')).toHaveLength(1);
});
