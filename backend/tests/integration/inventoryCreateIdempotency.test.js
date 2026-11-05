jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: {
    generateInboundCode: jest.fn(),
    generateInventoryOutboundCode: jest.fn(),
    generateTransferCode: jest.fn(),
  },
}));
jest.mock('../../src/services/business/PeriodValidationService', () => ({
  validateInventoryTransaction: jest.fn(async () => ({ allowed: true })),
}));
jest.mock('../../src/services/business/ExcessIssueService', () => ({
  checkBatchExcess: jest.fn(async () => []),
}));

const mysql = require('mysql2/promise');
const express = require('express');
const request = require('supertest');
const config = require('../../knexfile').test;
const knex = require('knex')(config);
const nativePool = mysql.createPool({
  ...config.connection,
  connectionLimit: 5,
  dateStrings: true,
  decimalNumbers: true,
});
const db = require('../../src/config/db');
const { CodeGenerators } = require('../../src/utils/codeGenerator');
const migration = require('../../migrations/20261105000100_create_operation_receipts');
const inbound = require('../../src/controllers/business/inventory/inventoryInboundController');
const outbound = require('../../src/controllers/business/inventory/outbound/outboundCrudController');
const transfer = require('../../src/controllers/business/inventory/inventoryTransferController');

const definitions = {
  users:
    'id INT PRIMARY KEY, username VARCHAR(50), real_name VARCHAR(50), avatar VARCHAR(255), department_id INT, status TINYINT, token_version INT',
  roles:
    'id INT PRIMARY KEY,code VARCHAR(50),name VARCHAR(50),status TINYINT,is_super_admin TINYINT,data_scope INT',
  user_roles: 'user_id INT,role_id INT',
  permissions: 'id INT PRIMARY KEY,code VARCHAR(100),status TINYINT',
  role_permissions: 'role_id INT,permission_id INT',
  role_data_departments: 'role_id INT,department_id INT',
  role_data_locations: 'role_id INT,location_id INT',
  departments: 'id INT PRIMARY KEY,name VARCHAR(50),code VARCHAR(50),parent_id INT',
  units: 'id INT PRIMARY KEY,name VARCHAR(50),status TINYINT,deleted_at DATETIME NULL',
  locations: 'id INT PRIMARY KEY,name VARCHAR(50),status TINYINT,deleted_at DATETIME NULL',
  materials:
    'id INT PRIMARY KEY,code VARCHAR(50),name VARCHAR(50),specs VARCHAR(50),unit_id INT,location_id INT,production_group_id INT,price DECIMAL(15,2),cost_price DECIMAL(15,2),status TINYINT,deleted_at DATETIME NULL',
  inventory_inbound:
    'id INT AUTO_INCREMENT PRIMARY KEY,inbound_no VARCHAR(50) UNIQUE,inbound_date DATE,inbound_type VARCHAR(40),reference_type VARCHAR(50),reference_id INT,reference_no VARCHAR(50),location_id INT,status VARCHAR(40),operator VARCHAR(50),remark TEXT,created_by INT,inspection_id INT,inspection_no VARCHAR(50),deleted_at DATETIME NULL,is_deleted TINYINT DEFAULT 0',
  inventory_inbound_items:
    'id INT AUTO_INCREMENT PRIMARY KEY,inbound_id INT,material_id INT,quantity DECIMAL(15,6),unit_id INT,location_id INT,batch_number VARCHAR(50),remark TEXT',
  inventory_outbound:
    'id INT AUTO_INCREMENT PRIMARY KEY,outbound_no VARCHAR(50) UNIQUE,outbound_date DATE,status VARCHAR(40),outbound_type VARCHAR(40),operator VARCHAR(50),remark TEXT,reference_id INT,reference_type VARCHAR(50),production_task_id INT,source_task_ids JSON,issue_reason VARCHAR(200),is_excess TINYINT,created_by INT,deleted_at DATETIME NULL',
  inventory_outbound_items:
    'id INT AUTO_INCREMENT PRIMARY KEY,outbound_id INT,material_id INT,quantity DECIMAL(15,6),planned_quantity DECIMAL(15,6),actual_quantity DECIMAL(15,6),shortage_quantity DECIMAL(15,6),is_shortage TINYINT,unit_id INT,remark TEXT',
  inventory_transfers:
    'id INT AUTO_INCREMENT PRIMARY KEY,transfer_no VARCHAR(50) UNIQUE,transfer_date DATE,from_location_id INT,to_location_id INT,status VARCHAR(40),remark TEXT,creator VARCHAR(50),created_by INT,created_at DATETIME DEFAULT CURRENT_TIMESTAMP,updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,deleted_at DATETIME NULL',
  inventory_transfer_items:
    'id INT AUTO_INCREMENT PRIMARY KEY,transfer_id INT,material_id INT,quantity DECIMAL(15,6)',
  inventory_ledger:
    'id INT AUTO_INCREMENT PRIMARY KEY,material_id INT,location_id INT,quantity DECIMAL(15,6)',
  inventory_stock_balances:
    'id INT AUTO_INCREMENT PRIMARY KEY,material_id INT,location_id INT,batch_number VARCHAR(50),quantity DECIMAL(15,6)',
  inventory_posting_documents:
    'id INT AUTO_INCREMENT PRIMARY KEY,finance_status VARCHAR(40),posting_kind VARCHAR(40)',
  inventory_posting_lines:
    'id INT AUTO_INCREMENT PRIMARY KEY,posting_document_id INT,material_id INT,location_id INT,signed_quantity DECIMAL(15,6),posted_quantity DECIMAL(15,6)',
};
const tables = [...Object.keys(definitions), 'business_operation_requests', 'ai_operations'];
const prefix = `audit_create_${process.pid}_${Date.now()}_`;
const names = Object.fromEntries(tables.map((table) => [table, prefix + table]));
const trigger = `${prefix}reject_item`;
const remap = (sql) =>
  sql.replace(new RegExp(`\\b(${tables.join('|')})\\b`, 'g'), (table) => names[table]);
const table = (name) => knex(names[name]);
let acquired;
let loseCommitResponse;
let onActorLockRequested;
let sequence;

async function openConnection() {
  const connection = await nativePool.getConnection();
  const query = (method) =>
    jest.fn((sql, bindings) => {
      const result = connection[method](remap(sql), bindings);
      if (sql.includes('FROM users WHERE') && sql.includes('FOR UPDATE')) onActorLockRequested?.();
      return result;
    });
  const adapter = {
    execute: query('execute'),
    query: query('query'),
    beginTransaction: jest.fn(() => connection.beginTransaction()),
    commit: jest.fn(async () => {
      await connection.commit();
      if (loseCommitResponse) {
        loseCommitResponse = false;
        throw Object.assign(new Error('commit response lost'), { code: 'ECONNRESET' });
      }
    }),
    rollback: jest.fn(() => connection.rollback()),
    release: jest.fn(() => connection.release()),
    destroy: jest.fn(() => connection.destroy()),
  };
  acquired.push(adapter);
  return adapter;
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { id: Number(req.get('x-test-user') || 7), tokenVersion: 3, realName: '旧显示名' };
  req.userPermissions = ['*'];
  req.authzScope = { type: 1 };
  next();
});
app.post('/inventory/inbound', inbound.createInbound);
app.post('/inventory/outbound', outbound.createOutbound);
app.post('/inventory/transfer', transfer.createTransfer);
app.put('/inventory/transfer/:id', transfer.updateTransfer);

const cases = [
  {
    kind: 'inbound',
    header: 'inventory_inbound',
    items: 'inventory_inbound_items',
    code: 'inboundNo',
  },
  {
    kind: 'outbound',
    header: 'inventory_outbound',
    items: 'inventory_outbound_items',
    code: 'outboundNo',
  },
  {
    kind: 'transfer',
    header: 'inventory_transfers',
    items: 'inventory_transfer_items',
    code: 'transferNo',
  },
];
const payload = (kind) => ({
  ...(kind === 'transfer'
    ? { fromLocationId: 10, toLocationId: 11, transferDate: '2026-11-05' }
    : {
        [`${kind}Date`]: '2026-11-05',
        [`${kind}Type`]: 'other',
        locationId: 10,
      }),
  status: 'draft',
  remarks: '创建回执测试',
  operator: '伪造操作人',
  createdBy: 99,
  items: [301, 302].map((materialId) => ({ materialId, quantity: 2, unitId: 1, locationId: 10 })),
});
const send = (kind, key = 'create-1', body = payload(kind), userId = 7) => {
  const pending = request(app).post(`/inventory/${kind}`).set('x-test-user', String(userId));
  if (key !== undefined && key !== null) pending.set('Idempotency-Key', key);
  return pending.send(body);
};
const data = (response, kind) =>
  kind === 'transfer' ? response.body.data : response.body.data.data;
async function counts(entry) {
  const [headers, items, receipts, ledger, balances] = await Promise.all([
    table(entry.header).select('*'),
    table(entry.items).select('*'),
    table('business_operation_requests').select('*'),
    table('inventory_ledger').select('*'),
    table('inventory_stock_balances').select('*'),
  ]);
  return { headers, items, receipts, ledger, balances };
}

async function revokeWhileActorQueued(kind, revoke) {
  const blocker = await nativePool.getConnection();
  let pending;
  let queueTimer;
  try {
    await blocker.beginTransaction();
    await blocker.query('SELECT id FROM ?? WHERE id = 7 FOR UPDATE', [names.users]);
    const queued = new Promise((resolve) => {
      onActorLockRequested = resolve;
    });
    pending = send(kind).then((result) => result);
    await Promise.race([
      queued,
      pending.then((result) => {
        throw new Error(`Request returned ${result.status} before reaching the actor lock`);
      }),
      new Promise((_, reject) => {
        queueTimer = setTimeout(() => reject(new Error('Actor lock was not requested')), 5000);
      }),
    ]);
    await revoke(blocker);
    await blocker.commit();
    return await pending;
  } finally {
    clearTimeout(queueTimer);
    onActorLockRequested = null;
    try {
      await blocker.rollback();
    } finally {
      blocker.release();
    }
    if (pending) await pending;
  }
}

beforeAll(async () => {
  if (
    config.connection.database !== 'erp_code_audit_test_20261104' &&
    config.connection.database !== process.env.TEST_DB_NAME
  )
    throw new Error('Inventory creation fixtures require an explicit isolated database');
  if (!/(test|uat)/i.test(config.connection.database || ''))
    throw new Error('Test database required');
  for (const [name, definition] of Object.entries(definitions))
    await knex.raw(`CREATE TABLE ?? (${definition}) ENGINE=InnoDB`, [names[name]]);
  await migration.up({
    fn: knex.fn,
    schema: { createTable: (name, callback) => knex.schema.createTable(names[name], callback) },
  });
});
beforeEach(async () => {
  jest.clearAllMocks();
  acquired = [];
  loseCommitResponse = false;
  onActorLockRequested = null;
  sequence = 0;
  for (const name of tables) await table(name).delete();
  await table('users').insert(
    [7, 8].map((id) => ({
      id,
      username: `worker-${id}`,
      real_name: `真实库管${id}`,
      status: 1,
      token_version: 3,
      department_id: 9,
    }))
  );
  await table('roles').insert({
    id: 4,
    code: 'create-fixture',
    name: '测试角色',
    status: 1,
    is_super_admin: 0,
    data_scope: 1,
  });
  await table('user_roles').insert([7, 8].map((user_id) => ({ user_id, role_id: 4 })));
  await table('permissions').insert([
    ...cases.map(({ kind }, index) => ({
      id: index + 1,
      code: `inventory:${kind}:create`,
      status: 1,
    })),
    { id: 4, code: 'inventory:transfer:update', status: 1 },
  ]);
  await table('role_permissions').insert(
    [1, 2, 3, 4].map((permission_id) => ({ role_id: 4, permission_id }))
  );
  await table('departments').insert({ id: 9, name: '仓库', code: 'WAREHOUSE' });
  await table('units').insert({ id: 1, name: '个', status: 1 });
  await table('locations').insert([10, 11, 12].map((id) => ({ id, name: `仓库${id}`, status: 1 })));
  await table('materials').insert(
    [301, 302].map((id) => ({
      id,
      code: `M-${id}`,
      name: `物料${id}`,
      unit_id: 1,
      location_id: 10,
      status: 1,
      price: 1,
      cost_price: 1,
    }))
  );
  await table('inventory_ledger').insert(
    [301, 302].map((material_id) => ({ material_id, location_id: 10, quantity: 100 }))
  );
  await table('inventory_stock_balances').insert(
    [301, 302].map((material_id) => ({
      material_id,
      location_id: 10,
      batch_number: 'fixture',
      quantity: 100,
    }))
  );
  db.pool.getConnection.mockImplementation(openConnection);
  db.pool.execute.mockImplementation((sql, bindings) => nativePool.execute(remap(sql), bindings));
  db.pool.query.mockImplementation((sql, bindings) => nativePool.query(remap(sql), bindings));
  for (const [method, prefixCode] of [
    ['generateInboundCode', 'IN'],
    ['generateInventoryOutboundCode', 'OUT'],
    ['generateTransferCode', 'TR'],
  ])
    CodeGenerators[method].mockImplementation(async () => `${prefixCode}-${++sequence}`);
});
afterEach(async () => {
  await nativePool.query('DROP TRIGGER IF EXISTS ??', [trigger]);
});
afterAll(async () => {
  try {
    await nativePool.query('DROP TRIGGER IF EXISTS ??', [trigger]);
    for (const name of [...tables].reverse())
      await knex.raw('DROP TABLE IF EXISTS ??', [names[name]]);
  } finally {
    await nativePool.end();
    await knex.destroy();
  }
});

describe.each(cases)('$kind HTTP creation and its receipt are one MySQL transaction', (entry) => {
  test('simultaneous same-key requests create one header, two lines, and one receipt', async () => {
    const before = await counts(entry);
    const results = await Promise.all([send(entry.kind), send(entry.kind)]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 201]);
    const documents = results.map((result) => data(result, entry.kind));
    expect(documents[0].id).toBe(documents[1].id);
    expect(documents[0][entry.code]).toBe(documents[1][entry.code]);
    const after = await counts(entry);
    expect(after.headers).toHaveLength(1);
    expect(after.headers[0].created_by).toBe(7);
    expect(after.headers[0][entry.kind === 'transfer' ? 'creator' : 'operator']).toBe('真实库管7');
    if (entry.kind !== 'transfer') expect(after.headers[0][`${entry.kind}_type`]).toBe('other');
    expect(after.items).toHaveLength(2);
    expect(after.receipts).toHaveLength(1);
    expect(after.receipts[0].response_json).not.toBeNull();
    expect(after.ledger).toEqual(before.ledger);
    expect(after.balances).toEqual(before.balances);
    expect(acquired).toHaveLength(2);
    for (const connection of acquired) {
      expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
      expect(connection.commit).toHaveBeenCalledTimes(1);
      expect(
        connection.execute.mock.calls.filter(
          ([sql]) => sql.includes('FROM users WHERE') && sql.includes('FOR UPDATE')
        )
      ).toHaveLength(1);
    }
  });

  test('the second item SQL failure rolls back the header, first item, and receipt and permits a same-key retry', async () => {
    const before = await counts(entry);
    await nativePool.query(
      `CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW BEGIN
       IF NEW.material_id = 302 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'second item rejected'; END IF; END`,
      [trigger, names[entry.items]]
    );
    const failed = await send(entry.kind);
    expect(failed.status).toBe(500);
    expect(failed.body).toMatchObject({
      errorCode: 'SERVER_ERROR',
      data: { transactionCommitted: false },
    });
    expect(await counts(entry)).toEqual(before);
    expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
    expect(acquired[0].commit).not.toHaveBeenCalled();
    await nativePool.query('DROP TRIGGER IF EXISTS ??', [trigger]);
    expect((await send(entry.kind)).status).toBe(201);
    expect((await counts(entry)).headers).toHaveLength(1);
  });

  test('a lost COMMIT acknowledgement keeps the committed receipt and replays the original document', async () => {
    loseCommitResponse = true;
    const uncertain = await send(entry.kind);
    expect(uncertain.status).toBe(500);
    expect(uncertain.body.data.transactionCommitted).toBeNull();
    const committed = await counts(entry);
    expect(committed.headers).toHaveLength(1);
    expect(committed.items).toHaveLength(2);
    expect(committed.receipts[0].response_json).not.toBeNull();
    const retry = await send(entry.kind);
    expect(retry.status).toBe(200);
    expect(data(retry, entry.kind)).toMatchObject({ id: committed.headers[0].id, replayed: true });
    expect(await counts(entry)).toEqual(committed);
  });

  test('same key with a different normalized payload is a 409 without a second document', async () => {
    expect((await send(entry.kind)).status).toBe(201);
    const before = await counts(entry);
    const changed = payload(entry.kind);
    changed.items[0].quantity = 3;
    const response = await send(entry.kind, 'create-1', changed);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      errorCode: 'IDEMPOTENCY_CONFLICT',
      data: { transactionCommitted: true },
    });
    expect(await counts(entry)).toEqual(before);
  });

  test('normalization failure cannot claim an already committed key is safe to discard', async () => {
    expect((await send(entry.kind)).status).toBe(201);
    const before = await counts(entry);
    const changed = payload(entry.kind);
    changed.items[0].quantity = 0;
    const response = await send(entry.kind, 'create-1', changed);
    expect(response.status).toBe(400);
    expect(response.body.data.transactionCommitted).toBeNull();
    expect(await counts(entry)).toEqual(before);
  });

  test('numeric strings, aliases, and client identity fields do not change the normalized retry identity', async () => {
    const first = await send(entry.kind);
    const changed = JSON.parse(JSON.stringify(payload(entry.kind)));
    changed.operator = '另一伪造显示名';
    changed.createdBy = 888;
    changed.items = changed.items.map((item) => ({
      material_id: String(item.materialId),
      quantity: '2.000000',
      unit_id: '1',
      location_id: '10',
    }));
    const dateKey = `${entry.kind}Date`;
    changed[`${entry.kind}_date`] = changed[dateKey];
    delete changed[dateKey];
    if (entry.kind === 'transfer') {
      changed.from_location_id = '10';
      changed.to_location_id = '11';
      delete changed.fromLocationId;
      delete changed.toLocationId;
    } else {
      changed.location_id = '10';
      delete changed.locationId;
      changed[`${entry.kind}_type`] = changed[`${entry.kind}Type`];
      delete changed[`${entry.kind}Type`];
    }
    const retry = await send(entry.kind, 'create-1', changed);
    expect(retry.status).toBe(200);
    expect(data(retry, entry.kind).id).toBe(data(first, entry.kind).id);
  });

  test('permission removal while the request waits for the actor lock prevents all writes', async () => {
    const response = await revokeWhileActorQueued(entry.kind, (blocker) =>
      blocker.query('DELETE FROM ?? WHERE role_id = 4', [names.role_permissions])
    );
    expect(response.status).toBe(403);
    expect(response.body.data.transactionCommitted).toBe(false);
    const after = await counts(entry);
    expect(after.headers).toHaveLength(0);
    expect(after.items).toHaveLength(0);
    expect(after.receipts).toHaveLength(0);
  });

  test('a stale token queued behind session revocation cannot create or claim a receipt', async () => {
    const response = await revokeWhileActorQueued(entry.kind, (blocker) =>
      blocker.query('UPDATE ?? SET token_version = 4 WHERE id = 7', [names.users])
    );
    expect(response.status).toBe(401);
    expect((await counts(entry)).headers).toHaveLength(0);
    expect((await counts(entry)).receipts).toHaveLength(0);
  });

  test('a replay checks current create permission and does not reveal the stored result after revocation', async () => {
    expect((await send(entry.kind)).status).toBe(201);
    const before = await counts(entry);
    await table('role_permissions').delete();
    const denied = await send(entry.kind);
    expect(denied.status).toBe(403);
    expect(denied.body.data).toEqual({ transactionCommitted: true });
    expect(await counts(entry)).toEqual(before);
  });

  test('a replay uses the current warehouse scope, including an outbound material default', async () => {
    const body = payload(entry.kind);
    if (entry.kind === 'outbound') {
      delete body.locationId;
      for (const item of body.items) delete item.locationId;
    }
    expect((await send(entry.kind, 'create-1', body)).status).toBe(201);
    const before = await counts(entry);
    await table('roles').where({ id: 4 }).update({ data_scope: 5 });
    await table('role_data_locations').insert({ role_id: 4, location_id: 11 });
    const denied = await send(entry.kind, 'create-1', body);
    expect(denied.status).toBe(403);
    expect(denied.body.data).toEqual({ transactionCommitted: true });
    expect(await counts(entry)).toEqual(before);
  });

  test('replay returns the current document state and never reopens a cancelled or deleted document', async () => {
    const first = await send(entry.kind);
    const id = data(first, entry.kind).id;
    await table(entry.header).where({ id }).update({ status: 'cancelled' });
    const replay = await send(entry.kind);
    expect(replay.status).toBe(200);
    expect(data(replay, entry.kind)).toMatchObject({ id, status: 'cancelled', replayed: true });
    await table(entry.header).where({ id }).update({ deleted_at: new Date() });
    const deleted = await send(entry.kind);
    expect(deleted.status).toBe(200);
    expect(data(deleted, entry.kind)).toMatchObject({ id, status: 'deleted', replayed: true });
    expect((await counts(entry)).headers).toHaveLength(1);
  });

  test('without a key the legacy endpoint creates two independent documents and no receipt', async () => {
    const first = await send(entry.kind, null);
    const second = await send(entry.kind, null);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(data(first, entry.kind).id).not.toBe(data(second, entry.kind).id);
    expect((await counts(entry)).headers).toHaveLength(2);
    expect((await counts(entry)).receipts).toHaveLength(0);
  });
});

test('the same key is isolated by user and document scope', async () => {
  for (const entry of cases) {
    const first = await send(entry.kind, 'same-key', payload(entry.kind), 7);
    const other = await send(entry.kind, 'same-key', payload(entry.kind), 8);
    expect([first.status, other.status]).toEqual([201, 201]);
    expect(data(first, entry.kind).id).not.toBe(data(other, entry.kind).id);
  }
  expect(await table('business_operation_requests').select('*')).toHaveLength(6);
});

test('legacy transfer location aliases identify the same pending request', async () => {
  const first = await send('transfer');
  const changed = payload('transfer');
  changed.outLocationId = '10';
  changed.inLocationId = '11';
  delete changed.fromLocationId;
  delete changed.toLocationId;
  const retry = await send('transfer', 'create-1', changed);
  expect(retry.status).toBe(200);
  expect(data(retry, 'transfer').id).toBe(data(first, 'transfer').id);
  expect((await counts(cases[2])).headers).toHaveLength(1);
});

describe('transfer draft changes use the proposed header scope in the SQL transaction', () => {
  const editPayload = () => ({
    ...payload('transfer'),
    transferDate: '2026-11-06',
    toLocationId: 12,
    remarks: '编辑目标库位',
    items: [301, 302].map((materialId) => ({ materialId, quantity: 3 })),
  });
  async function customLocations(locationIds) {
    await table('roles').where({ id: 4 }).update({ data_scope: 5 });
    await table('role_data_locations').insert(
      locationIds.map((location_id) => ({ role_id: 4, location_id }))
    );
  }
  const edit = (id) => request(app).put(`/inventory/transfer/${id}`).send(editPayload());

  test('an accessible old draft cannot be changed to an unauthorized target warehouse', async () => {
    const first = await send('transfer');
    const id = data(first, 'transfer').id;
    await customLocations([10, 11]);
    const before = await counts(cases[2]);
    const denied = await edit(id);
    expect(denied.status).toBe(403);
    expect(denied.body.errorCode).toBe('FORBIDDEN');
    expect(await counts(cases[2])).toEqual(before);
    expect(acquired.at(-1).rollback).toHaveBeenCalledTimes(1);
    expect(acquired.at(-1).commit).not.toHaveBeenCalled();
  });

  test('an authorized new target updates the same draft and both details without posting inventory', async () => {
    const first = await send('transfer');
    const id = data(first, 'transfer').id;
    await customLocations([10, 11, 12]);
    const before = await counts(cases[2]);
    const updated = await edit(id);
    expect(updated.status).toBe(200);
    expect(data(updated, 'transfer')).toMatchObject({ id, fromLocationId: 10, toLocationId: 12 });
    const after = await counts(cases[2]);
    expect(after.headers).toHaveLength(1);
    expect(after.headers[0]).toMatchObject({
      id,
      from_location_id: 10,
      to_location_id: 12,
      status: 'draft',
      remark: '编辑目标库位',
      created_by: 7,
    });
    expect(after.items).toHaveLength(2);
    for (const item of after.items) {
      expect(item.transfer_id).toBe(id);
      expect(Number(item.quantity)).toBe(3);
    }
    const [stored] = await table('inventory_transfers')
      .where({ id })
      .select(knex.raw("DATE_FORMAT(??, '%Y-%m-%d') AS transfer_date", ['transfer_date']));
    expect(stored.transfer_date).toBe('2026-11-06');
    expect(after.ledger).toEqual(before.ledger);
    expect(after.balances).toEqual(before.balances);
    expect(after.receipts).toEqual(before.receipts);
  });

  test('a second replacement line failure rolls back the header, deleted old lines, and first new line', async () => {
    const first = await send('transfer');
    const id = data(first, 'transfer').id;
    await customLocations([10, 11, 12]);
    const before = await counts(cases[2]);
    await nativePool.query(
      `CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW BEGIN
       IF NEW.material_id = 302 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'replacement line rejected'; END IF; END`,
      [trigger, names.inventory_transfer_items]
    );
    const failed = await edit(id);
    expect(failed.status).toBe(500);
    expect(failed.body.errorCode).toBe('SERVER_ERROR');
    expect(await counts(cases[2])).toEqual(before);
    expect(acquired.at(-1).rollback).toHaveBeenCalledTimes(1);
    expect(acquired.at(-1).commit).not.toHaveBeenCalled();
  });
});
