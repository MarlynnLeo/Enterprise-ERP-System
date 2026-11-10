/* global afterAll, beforeAll, beforeEach, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/cache/CacheManager', () => ({
  get: jest.fn(async () => null),
  set: jest.fn(async () => {}),
  delete: jest.fn(async () => {}),
  deleteByPrefix: jest.fn(async () => {}),
  clear: jest.fn(async () => {}),
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/middleware/rateLimiter', () => ({ aiLimiter: (_req, _res, next) => next() }));

const crypto = require('crypto');
const fs = require('fs');
const mysql = require('mysql2/promise');
const express = require('express');
const request = require('supertest');
const config = require('../../knexfile').test;
const knex = require('knex')(config);
const nativePool = mysql.createPool({
  ...config.connection,
  dateStrings: true,
  timezone: '+08:00',
  connectionLimit: 5,
});
const { pool } = require('../../src/config/db');
const { generateToken } = require('../../src/config/jwtEnhanced');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const bomService = require('../../src/services/bomService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const migration = require('../../migrations/20261105000100_create_operation_receipts');
const historyMigration = require('../../migrations/20261105000200_create_ai_chat_history');
const client = require('../../src/services/ai/UnifiedAIClient');
const Agent = require('../../src/services/ai/AIAgentService');
const { parseStoredJson } = require('../../src/utils/operationIdentity');

const app = express();
app.use(express.json());
app.use('/api/ai-agent', require('../../src/routes/aiAgentRoutes'));

const actor = { user: { id: 7, username: 'operator', tokenVersion: 0 }, method: 'POST' };
const argsByTool = {
  clone_material_and_bom: {
    sourceProductKeyword: 'PRODUCT',
    newCode: 'CLONE',
    newSpecs: 'MODEL-NEW',
  },
  create_material: { code: 'NEW', name: '新物料', specs: 'N-1', unitName: '个' },
  update_bom_material_quantity: {
    productKeyword: 'PRODUCT',
    materialKeyword: 'PART',
    newQuantity: 4,
  },
  delete_bom_material: { productKeyword: 'PRODUCT', materialKeyword: 'PART' },
  add_bom_material: { productKeyword: 'PRODUCT', materialKeyword: 'SPRING', quantity: 2 },
  replace_bom_material: {
    productKeyword: 'PRODUCT',
    oldMaterialKeyword: 'PART',
    newMaterialKeyword: 'EXTRA',
    quantity: 4,
  },
  create_purchase_requisition: { materialKeyword: 'PART', quantity: 2.5 },
  delete_purchase_requisition: { requisitionNumber: 'PR-DRAFT' },
};
const copiedTables = [
  'users',
  'roles',
  'user_roles',
  'permissions',
  'role_permissions',
  'departments',
  'role_data_departments',
  'role_data_locations',
  'coding_rules',
  'units',
  'materials',
  'bom_masters',
  'bom_details',
  'bom_explosion_cache',
  'suppliers',
  'purchase_requisitions',
  'purchase_requisition_items',
  'purchase_orders',
  'sales_orders',
  'audit_logs',
];
const operationTables = [
  'business_operation_requests',
  'ai_operations',
  'ai_chat_timelines',
  'ai_chat_messages',
];
const tables = [...copiedTables, ...operationTables];
const businessTables = [
  'materials',
  'bom_masters',
  'bom_details',
  'purchase_requisitions',
  'purchase_requisition_items',
];
let names;
let prefix;
let createdTables;
let acquired;
let trace;
let faults;
let sessionTimeZone;
let userLockRequested;
let beforeStatement;
let beforeCommit;

function rewrittenSql(sql) {
  // The UPDATE in an upsert introduces assignments, not another table.
  const tableStatements = sql.replace(/\bON DUPLICATE KEY UPDATE\b[\s\S]*$/i, '');
  for (const match of tableStatements.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+`?([A-Za-z_][A-Za-z0-9_]*)/gi)) {
    if (!Object.hasOwn(names, match[1])) throw new Error(`Unmapped fixture table: ${match[1]}`);
  }
  return sql.replace(new RegExp(`\\b(${tables.join('|')})\\b`, 'g'), (table) => names[table]);
}

async function fixtureConnection() {
  const native = await nativePool.getConnection();
  await native.query('SET SESSION time_zone = ?', [sessionTimeZone]);
  await native.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await native.query('SET SESSION innodb_lock_wait_timeout = 5');
  const adapter = { id: acquired.length + 1 };
  const execute = async (method, sql, bindings = []) => {
    trace.push({ sql, connectionId: adapter.id });
    await beforeStatement?.(sql, bindings, adapter);
    const work = native[method](rewrittenSql(sql), bindings);
    if (/FROM\s+users\b/i.test(sql) && /FOR\s+UPDATE/i.test(sql)) userLockRequested?.(adapter);
    const result = await work;
    if (/UPDATE\s+ai_operations\s+SET\s+status/i.test(sql)) adapter.completedOperation = true;
    if (
      faults.auditAfterInsert &&
      /INSERT\s+INTO\s+audit_logs/i.test(sql) &&
      parseStoredJson(bindings[18])?.outcome === 'committed'
    ) {
      faults.auditAfterInsert = false;
      throw Object.assign(new Error('Audit acknowledgement failed after insert'), {
        code: 'AUDIT_FAILED',
      });
    }
    return result;
  };
  Object.assign(adapter, {
    execute: (sql, bindings) => execute('execute', sql, bindings),
    query: (sql, bindings) => execute('query', sql, bindings),
    beginTransaction: () => native.beginTransaction(),
    commit: async () => {
      await beforeCommit?.(adapter);
      await native.commit();
      if (faults.commitResponseLost) {
        faults.commitResponseLost = false;
        throw Object.assign(new Error('Commit acknowledgement lost'), { code: 'ECONNRESET' });
      }
    },
    rollback: jest.fn(() => native.rollback()),
    release: jest.fn(async () => {
      if (faults.release) {
        faults.release = false;
        throw Object.assign(new Error('Release failed'), { code: 'RELEASE_FAILED' });
      }
      native.release();
    }),
    destroy: jest.fn(() => native.destroy()),
  });
  acquired.push(adapter);
  return adapter;
}

const prepare = (tool = 'create_material', context = actor) =>
  Operations.prepare(tool, argsByTool[tool], context);
const confirm = (preview, context = actor) =>
  Operations.confirm(preview.operationId, preview.confirmationToken, context);
const operation = (id) => knex(names.ai_operations).where({ id }).first();
const audit = async (id) =>
  (await knex(names.audit_logs).where({ request_id: id }).orderBy('id')).map((row) => ({
    ...row,
    result: parseStoredJson(row.response_body),
  }));
const businessSnapshot = async () =>
  Object.fromEntries(
    await Promise.all(
      businessTables.map(async (table) => [table, await knex(names[table]).orderBy('id')])
    )
  );
const businessWrites = () =>
  trace.filter(({ sql }) =>
    /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+`?(?:materials|bom_masters|bom_details|purchase_requisitions|purchase_requisition_items)\b/i.test(
      sql
    )
  );
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function observed(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Expected database lock was not requested')),
          5000
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// All domain, actor, permission, scope, receipt and audit SQL runs on native
// InnoDB connections. Tables copy the migrated schema but contain fixture rows
// only. No ERP table is forwarded through the connection adapter.
beforeAll(async () => {
  if (
    config.connection.database !== (process.env.TEST_DB_NAME || 'erp_test') ||
    !/(test|uat)/i.test(config.connection.database)
  ) {
    throw new Error('AI integration fixtures require the isolated test database');
  }
  prefix = `ai_fx_${process.pid}_${crypto.randomBytes(5).toString('hex')}_`;
  names = Object.fromEntries(tables.map((table) => [table, `${prefix}${table}`]));
  createdTables = [];
  for (const table of copiedTables) {
    await knex.raw('CREATE TABLE ?? LIKE ??', [names[table], table]);
    createdTables.push(table);
  }
  const fixtureMigration = {
    fn: knex.fn,
    schema: {
      createTable: async (table, callback) => {
        await knex.schema.createTable(names[table], callback);
        createdTables.push(table);
      },
    },
  };
  await migration.up(fixtureMigration);
  await historyMigration.up(fixtureMigration);
});

beforeEach(async () => {
  for (const table of [...createdTables].reverse()) {
    await knex.raw('DELETE FROM ??', [names[table]]);
  }
  await knex(names.users).insert([
    {
      id: 7,
      username: 'operator',
      password: 'fixture',
      real_name: '张三',
      status: 1,
      token_version: 0,
      department_id: 10,
    },
    {
      id: 8,
      username: 'other',
      password: 'fixture',
      real_name: '李四',
      status: 1,
      token_version: 0,
      department_id: 20,
    },
  ]);
  await knex(names.roles).insert([
    {
      id: 70,
      name: 'fixture operator',
      code: 'ai_fixture_operator',
      data_scope: 4,
      status: 1,
      is_super_admin: 0,
    },
    {
      id: 80,
      name: 'fixture other',
      code: 'ai_fixture_other',
      data_scope: 4,
      status: 1,
      is_super_admin: 0,
    },
  ]);
  await knex(names.user_roles).insert([
    { user_id: 7, role_id: 70 },
    { user_id: 8, role_id: 80 },
  ]);
  const grants = [
    'basedata:materials:create',
    'basedata:boms:create',
    'basedata:boms:update',
    'purchase:requisitions:create',
    'purchase:requisitions:delete',
  ];
  await knex(names.permissions).insert(
    grants.map((code, index) => ({ id: index + 1, code, name: code, status: 1 }))
  );
  await knex(names.role_permissions).insert(
    [70, 80].flatMap((role_id) =>
      grants.map((_code, index) => ({ role_id, permission_id: index + 1 }))
    )
  );
  await knex(names.departments).insert([
    { id: 10, name: 'A', code: 'A' },
    { id: 20, name: 'B', code: 'B' },
  ]);
  await knex(names.coding_rules).insert({
    id: 1,
    business_type: 'material',
    name: 'AI integration material code namespace',
  });
  await knex(names.units).insert([
    { id: 1, name: '个', code: 'PCS', status: 1 },
    { id: 2, name: '米', code: 'M', status: 1 },
  ]);
  await knex(names.materials).insert([
    { id: 10, code: 'PRODUCT', name: '产品', specs: 'MODEL', unit_id: 1, status: 1 },
    { id: 301, code: 'PART', name: '零件', specs: 'S1', unit_id: 1, status: 1 },
    { id: 302, code: 'WIRE', name: '电线', specs: 'RVV', unit_id: 2, status: 1 },
    { id: 303, code: 'SPRING', name: '弹簧', specs: 'S3', unit_id: 1, status: 1 },
    { id: 304, code: 'EXTRA', name: '替代件', specs: 'S4', unit_id: 1, status: 1 },
  ]);
  await knex(names.bom_masters).insert({
    id: 88,
    product_id: 10,
    version: 'V1.1',
    status: 1,
    approved_by: 7,
    approved_at: '2026-11-01 12:00:00',
    created_by: 'operator',
    updated_by: 'operator',
  });
  await knex(names.bom_details).insert([
    {
      id: 501,
      bom_id: 88,
      material_id: 301,
      quantity: 6,
      base_quantity: 2,
      unit_id: 1,
      level: 1,
      parent_id: 0,
    },
    {
      id: 502,
      bom_id: 88,
      material_id: 302,
      quantity: 6,
      base_quantity: 2,
      unit_id: 2,
      level: 2,
      parent_id: 501,
    },
    {
      id: 503,
      bom_id: 88,
      material_id: 303,
      quantity: 1,
      base_quantity: 1,
      unit_id: 1,
      level: 1,
      parent_id: 0,
    },
  ]);
  await knex(names.bom_explosion_cache).insert({
    product_id: 10,
    bom_id: 88,
    material_id: 301,
    bom_version: 'V1.1',
  });
  await knex(names.purchase_requisitions).insert({
    id: 22,
    requisition_number: 'PR-DRAFT',
    request_date: '2026-11-05',
    requester: 'operator',
    real_name: '张三',
    status: 'draft',
    created_by: 7,
  });
  await knex(names.purchase_requisition_items).insert({
    id: 30,
    requisition_id: 22,
    material_id: 301,
    material_code: 'PART',
    material_name: '零件',
    specification: 'S1',
    unit: '个',
    unit_id: 1,
    quantity: 2,
  });
  acquired = [];
  trace = [];
  faults = {};
  sessionTimeZone = '+08:00';
  userLockRequested = null;
  beforeStatement = null;
  beforeCommit = null;
  pool.getConnection.mockImplementation(fixtureConnection);
  pool.query.mockImplementation((sql, bindings) => nativePool.query(rewrittenSql(sql), bindings));
  pool.execute.mockImplementation((sql, bindings) =>
    nativePool.execute(rewrittenSql(sql), bindings)
  );
  let sequence = 0;
  CodeGeneratorService.nextCode.mockImplementation(
    async (type) => `${type === 'material' ? 'M' : 'PR'}-FIXTURE-${++sequence}`
  );
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
  // Filesystem fallback cannot satisfy an audit transaction. Keep that external
  // emergency-log side effect isolated while testing the real DB failure path.
  jest.spyOn(fs.promises, 'mkdir').mockResolvedValue(undefined);
  jest.spyOn(fs.promises, 'appendFile').mockResolvedValue(undefined);
});

afterAll(async () => {
  for (const table of [...(createdTables || [])].reverse()) {
    if (!names[table].startsWith(prefix)) throw new Error('Refusing to drop a non-fixture table');
    await knex.raw('DROP TABLE IF EXISTS ??', [names[table]]);
  }
});
afterAll(async () => {
  await nativePool.end();
  await knex.destroy();
});

test.each(Object.keys(argsByTool))(
  '%s keeps its preview read-only and commits its domain write with one durable receipt and audit',
  async (tool) => {
    const before = await businessSnapshot();
    const preview = await prepare(tool);
    expect(preview).toMatchObject({
      type: 'mutation_preview',
      executed: false,
      requiresUserAction: true,
    });
    expect(await businessSnapshot()).toEqual(before);
    expect(businessWrites()).toHaveLength(0);
    const result = await confirm(preview);
    expect(result.toolResult).toMatchObject({
      success: true,
      executed: true,
      operationId: preview.operationId,
    });
    const stored = await operation(preview.operationId);
    expect(stored.status).toBe('completed');
    expect(parseStoredJson(stored.response_json)).toEqual(result);
    expect((await audit(preview.operationId)).map((row) => row.result.outcome)).toEqual([
      'pending_confirmation',
      'committed',
    ]);
    const writerIds = [...new Set(businessWrites().map((row) => row.connectionId))];
    expect(writerIds).toEqual([acquired[1].id]);
    const transactionQueries = trace.filter((row) => row.connectionId === acquired[1].id);
    expect(transactionQueries[0].sql).toMatch(/FROM\s+users\b[\s\S]*FOR\s+UPDATE/i);
    expect(transactionQueries.some((row) => /INSERT\s+INTO\s+audit_logs/i.test(row.sql))).toBe(
      true
    );
    expect(JSON.stringify(result)).not.toContain(preview.confirmationToken);
    expect(result.toolResult).not.toHaveProperty('confirmationToken');
    expect(result.toolResult).not.toHaveProperty('expiresAt');
    if (result.toolResult.data.bomId) {
      expect(
        await knex(names.bom_masters).where({ id: result.toolResult.data.bomId }).first()
      ).toMatchObject({ status: 1, approved_by: null, approved_at: null });
      expect(result.toolResult.data).toMatchObject({
        status: 'draft',
        approvalStatus: 'unapproved',
      });
      expect(await knex(names.bom_masters).where({ id: 88 }).first()).toMatchObject({
        status: tool === 'clone_material_and_bom' ? 1 : 2,
        approved_by: 7,
      });
    }
    if (tool === 'create_purchase_requisition') {
      const created = await knex(names.purchase_requisitions)
        .where({ id: result.toolResult.data.requisitionId })
        .first();
      expect(created).toMatchObject({ status: 'draft', created_by: 7, real_name: '张三' });
      const [item] = await knex(names.purchase_requisition_items).where({
        requisition_id: created.id,
      });
      expect(Number(item.quantity)).toBe(2.5);
    }
    if (tool === 'delete_purchase_requisition') {
      expect(
        (await knex(names.purchase_requisitions).where({ id: 22 }).first()).deleted_at
      ).not.toBeNull();
    }
    expect(await Operations.get(preview.operationId, actor)).toEqual(result);
    const writes = businessWrites().length;
    expect(await confirm(preview)).toEqual(result);
    expect(businessWrites()).toHaveLength(writes);
    acquired.forEach((connection) => expect(connection.release).toHaveBeenCalledTimes(1));
  }
);

test('two concurrent native confirmations and their replays return the same receipt and create one requisition', async () => {
  const preview = await prepare('create_purchase_requisition');
  const [first, second] = await Promise.all([confirm(preview), confirm(preview)]);
  expect(second).toEqual(first);
  expect(await knex(names.purchase_requisitions).whereNot({ id: 22 }).select('id')).toHaveLength(1);
  expect(
    (await audit(preview.operationId)).filter((row) => row.result.outcome === 'committed')
  ).toHaveLength(1);
  expect(
    businessWrites().filter((row) => /INSERT\s+INTO\s+purchase_requisitions\b/i.test(row.sql))
  ).toHaveLength(1);
  expect(await confirm(preview)).toEqual(first);
  expect(await Operations.get(preview.operationId, actor)).toEqual(first);
});

test.each(['token_version', 'status', 'permissions', 'scope'])(
  'a native confirmation queued on the user lock reloads a committed change to %s',
  async (change) => {
    const preview = await prepare();
    const blocker = await nativePool.getConnection();
    const requested = deferred();
    let active = false;
    let queued;
    try {
      await blocker.beginTransaction();
      active = true;
      await blocker.query('SELECT id FROM ?? WHERE id = ? FOR UPDATE', [names.users, 7]);
      userLockRequested = () => requested.resolve();
      trace = [];
      queued = confirm(preview);
      let settled = false;
      queued.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        }
      );
      await observed(requested.promise);
      expect(trace.some((row) => /FROM\s+ai_operations\b/i.test(row.sql))).toBe(false);
      if (change === 'token_version')
        await blocker.query('UPDATE ?? SET token_version = 1 WHERE id = ?', [names.users, 7]);
      if (change === 'status')
        await blocker.query('UPDATE ?? SET status = 0 WHERE id = ?', [names.users, 7]);
      if (change === 'permissions')
        await blocker.query('DELETE FROM ?? WHERE role_id = ?', [names.role_permissions, 70]);
      if (change === 'scope')
        await blocker.query('UPDATE ?? SET data_scope = 3 WHERE id = ?', [names.roles, 70]);
      expect(settled).toBe(false);
      await blocker.commit();
      active = false;
      await expect(queued).rejects.toMatchObject({
        code: ['token_version', 'status'].includes(change) ? 'UNAUTHORIZED' : 'FORBIDDEN',
        statusCode: ['token_version', 'status'].includes(change) ? 401 : 403,
      });
      expect(await knex(names.materials).where({ code: 'NEW' })).toHaveLength(0);
      expect((await operation(preview.operationId)).status).toBe('pending');
      expect(businessWrites()).toHaveLength(0);
    } finally {
      if (active) await blocker.rollback();
      blocker.release();
      if (queued) await Promise.allSettled([queued]);
    }
  }
);

test('receipt recovery waiting for a native confirmation returns its committed receipt rather than an earlier pending snapshot', async () => {
  const preview = await prepare();
  const commitReady = deferred();
  const allowCommit = deferred();
  const recoveryLock = deferred();
  let confirmation;
  let recovery;
  try {
    beforeCommit = async (connection) => {
      if (connection.completedOperation) {
        commitReady.resolve();
        await allowCommit.promise;
      }
    };
    confirmation = confirm(preview);
    confirmation.catch(() => {});
    await observed(commitReady.promise);
    userLockRequested = () => recoveryLock.resolve();
    recovery = Operations.get(preview.operationId, actor);
    let settled = false;
    recovery.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await observed(recoveryLock.promise);
    const recoveryConnection = acquired.at(-1);
    expect(
      trace
        .filter((row) => row.connectionId === recoveryConnection.id)
        .some((row) => /FROM\s+ai_operations\b/i.test(row.sql))
    ).toBe(false);
    expect(settled).toBe(false);
    allowCommit.resolve();
    const result = await confirmation;
    expect(await recovery).toEqual(result);
    expect(result.toolResult.executed).toBe(true);
    expect(await knex(names.materials).where({ code: 'NEW' })).toHaveLength(1);
  } finally {
    allowCommit.resolve();
    await Promise.allSettled([confirmation, recovery].filter(Boolean));
  }
});

test('a lost native confirmation COMMIT acknowledgement recovers one final receipt without rerunning its writer', async () => {
  const preview = await prepare();
  faults.commitResponseLost = true;
  await expect(confirm(preview)).rejects.toMatchObject({
    code: 'ECONNRESET',
    operationId: preview.operationId,
    transactionCommitted: null,
  });
  const recovered = await Operations.get(preview.operationId, actor);
  expect(recovered.toolResult).toMatchObject({ executed: true, operationId: preview.operationId });
  expect(await confirm(preview)).toEqual(recovered);
  expect(await knex(names.materials).where({ code: 'NEW' })).toHaveLength(1);
  expect(
    (await audit(preview.operationId)).filter((row) => row.result.outcome === 'committed')
  ).toHaveLength(1);
  expect(
    (await audit(preview.operationId)).some((row) => row.result.outcome === 'outcome_unknown')
  ).toBe(true);
});

test('a lost native preview COMMIT acknowledgement retains the ID and returns the pending preview on recovery', async () => {
  faults.commitResponseLost = true;
  let failure;
  try {
    await prepare();
  } catch (error) {
    failure = error;
  }
  expect(failure).toMatchObject({ code: 'ECONNRESET', transactionCommitted: null });
  expect(failure.operationId).toMatch(/^[a-f0-9-]{36}$/);
  const recovered = await Operations.get(failure.operationId, actor);
  expect(recovered.toolResult).toMatchObject({
    type: 'mutation_preview',
    executed: false,
    operationId: failure.operationId,
  });
  expect(await knex(names.materials).where({ code: 'NEW' })).toHaveLength(0);
  expect(
    (await Operations.confirm(failure.operationId, recovered.toolResult.confirmationToken, actor))
      .toolResult.executed
  ).toBe(true);
});

test('an audit error after its real insert atomically rolls back the domain, completed operation and success audit', async () => {
  const preview = await prepare('add_bom_material');
  const before = await businessSnapshot();
  faults.auditAfterInsert = true;
  await expect(confirm(preview)).rejects.toMatchObject({
    code: 'AUDIT_FAILED',
    transactionCommitted: false,
  });
  expect(await businessSnapshot()).toEqual(before);
  expect(await operation(preview.operationId)).toMatchObject({
    status: 'pending',
    response_json: null,
    completed_at: null,
  });
  expect((await audit(preview.operationId)).map((row) => row.result.outcome)).toEqual([
    'pending_confirmation',
    'rolled_back',
  ]);
  expect((await Operations.get(preview.operationId, actor)).toolResult).toEqual(preview);
  expect((await confirm(preview)).toolResult.executed).toBe(true);
});

test('a changed native target invalidates confirmation and recovery retains the exact preview', async () => {
  const preview = await prepare('create_purchase_requisition');
  await knex(names.materials).where({ id: 301 }).update({ specs: 'CHANGED' });
  const before = await businessSnapshot();
  expect((await Operations.get(preview.operationId, actor)).toolResult).toEqual(preview);
  await expect(confirm(preview)).rejects.toMatchObject({
    code: 'OPERATION_TARGET_CHANGED',
    statusCode: 409,
    transactionCommitted: false,
  });
  expect(await businessSnapshot()).toEqual(before);
  expect((await operation(preview.operationId)).status).toBe('pending');
});

test('native receipt expiry remains the same UTC instant across MySQL session time zones', async () => {
  const preview = await prepare();
  for (const zone of ['+00:00', '-07:00', '+08:00']) {
    sessionTimeZone = zone;
    expect((await Operations.get(preview.operationId, actor)).toolResult.expiresAt).toBe(
      preview.expiresAt
    );
  }
  await knex.raw('UPDATE ?? SET expires_at = FROM_UNIXTIME(?) WHERE id = ?', [
    names.ai_operations,
    946684800,
    preview.operationId,
  ]);
  sessionTimeZone = '-07:00';
  expect((await Operations.get(preview.operationId, actor)).toolResult.expiresAt).toBe(
    '2000-01-01T00:00:00.000Z'
  );
  await expect(confirm(preview)).rejects.toMatchObject({
    code: 'OPERATION_EXPIRED',
    statusCode: 409,
    transactionCommitted: false,
  });
  expect(businessWrites()).toHaveLength(0);
});

test('an asynchronous native release failure destroys the connection without hiding its committed receipt', async () => {
  const preview = await prepare();
  faults.release = true;
  const result = await confirm(preview);
  expect(acquired[1].destroy).toHaveBeenCalledTimes(1);
  expect(result.toolResult.executed).toBe(true);
  expect(await Operations.get(preview.operationId, actor)).toEqual(result);
  expect(await knex(names.materials).where({ code: 'NEW' })).toHaveLength(1);
});

const authenticated = (method, path, id = 7, tokenVersion = 0) =>
  request(app)
    [method](path)
    .set(
      'Authorization',
      `Bearer ${generateToken({ id, username: id === 7 ? 'operator' : 'other', token_version: tokenVersion })}`
    );

test.each(['history GET refreshes', 'saved chat UUID replays'])(
  'native history timeline lock serializes concurrent %s without deadlock',
  async (scenario) => {
    client.createChatCompletion.mockReset();
    client.createChatCompletion.mockResolvedValue({ content: '你好，已保存问答。', toolCalls: [] });
    const input = { message: '你好', clientMessageId: crypto.randomUUID() };
    const saved = await authenticated('post', '/api/ai-agent/chat').send(input);
    expect(saved.status).toBe(200);
    const modelCalls = client.createChatCompletion.mock.calls.length;
    const secondTimelineRead = deferred();
    let timelineReads = 0;
    let guardTimer;
    beforeStatement = async (sql) => {
      if (!/^SELECT generation FROM ai_chat_timelines\b/i.test(sql)) return;
      timelineReads += 1;
      if (timelineReads === 2) secondTimelineRead.resolve();
      if (timelineReads === 1) {
        // With INSERT IGNORE both transactions hold a shared duplicate-key
        // lock before upgrading to FOR UPDATE. Give that second shared holder
        // time to arrive. An exclusive upsert safely blocks it until commit.
        await Promise.race([
          secondTimelineRead.promise,
          new Promise((resolve) => { guardTimer = setTimeout(resolve, 200); }),
        ]);
        clearTimeout(guardTimer);
      }
    };
    try {
      const concurrent = await Promise.all(Array.from({ length: 2 }, () =>
        scenario === 'history GET refreshes'
          ? authenticated('get', '/api/ai-agent/history')
          : authenticated('post', '/api/ai-agent/chat').send(input)
      ));
      expect(concurrent.map((response) => ({ status: response.status, code: response.body.code })))
        .toEqual([{ status: 200, code: undefined }, { status: 200, code: undefined }]);
      if (scenario === 'history GET refreshes') {
        expect(concurrent[0].body.data.messages).toEqual(concurrent[1].body.data.messages);
        expect(concurrent[0].body.data.messages).toHaveLength(2);
      } else {
        expect(concurrent.map((response) => response.body.data.reply))
          .toEqual([saved.body.data.reply, saved.body.data.reply]);
      }
      expect(client.createChatCompletion).toHaveBeenCalledTimes(modelCalls);
      expect(await knex(names.ai_chat_messages).where({ user_id: 7 })).toHaveLength(2);
      expect(businessWrites()).toHaveLength(0);
    } finally {
      clearTimeout(guardTimer);
      secondTimelineRead.resolve();
    }
  }
);

test('real HTTP authentication, confirmation and GET recovery preserve the unique final envelope', async () => {
  const preview = await prepare('create_purchase_requisition');
  const path = `/api/ai-agent/operations/${preview.operationId}`;
  expect((await request(app).get(path)).status).toBe(401);
  expect(
    (
      await request(app)
        .post(`${path}/confirm`)
        .send({ confirmationToken: preview.confirmationToken })
    ).status
  ).toBe(401);
  const pending = await authenticated('get', path);
  expect(pending.status).toBe(200);
  expect(pending.body.data.toolResult).toEqual(preview);
  const submitted = await authenticated('post', `${path}/confirm`).send({
    confirmationToken: preview.confirmationToken,
  });
  expect(submitted.status).toBe(200);
  expect(submitted.body.data.toolResult).toMatchObject({
    executed: true,
    operationId: preview.operationId,
  });
  const recovered = await authenticated('get', path);
  expect(recovered.status).toBe(200);
  expect(recovered.body.data).toEqual(submitted.body.data);
  const replay = await authenticated('post', `${path}/confirm`).send({
    confirmationToken: preview.confirmationToken,
  });
  expect(replay.body.data).toEqual(submitted.body.data);
  expect(await knex(names.purchase_requisitions).whereNot({ id: 22 })).toHaveLength(1);
});

test('real HTTP confirmation binds owner, session and persisted arguments', async () => {
  const preview = await prepare();
  const path = `/api/ai-agent/operations/${preview.operationId}`;
  const otherOwner = await authenticated('get', path, 8);
  expect(otherOwner.status).toBe(404);
  expect(otherOwner.body.message).toBe('操作记录不存在');
  const otherConfirmation = await authenticated('post', `${path}/confirm`, 8).send({
    confirmationToken: preview.confirmationToken,
  });
  expect(otherConfirmation.status).toBe(404);
  expect(otherConfirmation.body.message).toBe('操作记录不存在');
  const replacedArgs = await authenticated('post', `${path}/confirm`).send({
    confirmationToken: preview.confirmationToken,
    quantity: 999,
  });
  expect(replacedArgs.status).toBe(400);
  expect(replacedArgs.body).toMatchObject({
    message: '确认时仅能提交预览的确认凭据',
    data: { operationId: preview.operationId, transactionCommitted: null },
  });
  const missingToken = await authenticated('post', `${path}/confirm`).send({});
  expect(missingToken.status).toBe(403);
  expect(missingToken.body).toMatchObject({
    code: 'INVALID_CONFIRMATION',
    data: { operationId: preview.operationId, transactionCommitted: false },
  });
  await knex(names.users).where({ id: 7 }).update({ token_version: 1 });
  expect((await authenticated('get', path)).status).toBe(401);
  const renewed = await authenticated('post', `${path}/confirm`, 7, 1).send({
    confirmationToken: preview.confirmationToken,
  });
  expect(renewed.status).toBe(409);
  expect(renewed.body).toMatchObject({
    code: 'OPERATION_SESSION_CHANGED',
    data: { operationId: preview.operationId },
  });
  expect(businessWrites()).toHaveLength(0);
});

test('real HTTP target conflicts and commit uncertainty preserve metadata for GET recovery', async () => {
  const changed = await prepare();
  await knex(names.units).where({ id: 1 }).update({ code: 'CHANGED' });
  const rejected = await authenticated(
    'post',
    `/api/ai-agent/operations/${changed.operationId}/confirm`
  ).send({ confirmationToken: changed.confirmationToken });
  expect(rejected.status).toBe(409);
  expect(rejected.body).toMatchObject({
    code: 'OPERATION_TARGET_CHANGED',
    data: { operationId: changed.operationId, transactionCommitted: false },
  });
  const uncertain = await Operations.prepare(
    'create_material',
    { ...argsByTool.create_material, code: 'OTHER', specs: 'N-2' },
    actor
  );
  faults.commitResponseLost = true;
  const submitted = await authenticated(
    'post',
    `/api/ai-agent/operations/${uncertain.operationId}/confirm`
  ).send({ confirmationToken: uncertain.confirmationToken });
  expect(submitted.status).toBe(503);
  expect(submitted.body.data).toEqual({
    operationId: uncertain.operationId,
    transactionCommitted: null,
  });
  expect(submitted.body.message).toContain('重新打开聊天');
  const recovered = await authenticated('get', `/api/ai-agent/operations/${uncertain.operationId}`);
  expect(recovered.body.data.toolResult).toMatchObject({
    executed: true,
    operationId: uncertain.operationId,
  });
  expect(await knex(names.materials).where({ code: 'OTHER' })).toHaveLength(1);
});

test.each([
  ['KTC-50', '100302001', 'KTC-50 BF06', '100302005'],
  ['MODEL', 'PRODUCT', 'MODEL-NEW', 'CLONE'],
])(
  'native HTTP chat recovers its committed material and BOM after two history save failures without another model or write (%s)',
  async (sourceSpecs, sourceCode, newSpecs, newCode) => {
    const agentRun = jest.spyOn(Agent, 'run');
    await knex(names.materials).where({ id: 10 }).update({ code: sourceCode, specs: sourceSpecs });
    const clientMessageId = crypto.randomUUID();
    const input = {
      message: `新增物料，型号 ${newSpecs}，指定编码 ${newCode}，参考编码 ${sourceCode}，并复制完整BOM`,
      clientMessageId,
    };
    client.createChatCompletion.mockReset();
    client.createChatCompletion
      .mockResolvedValueOnce({
        content: '',
        model: 'configured-test-model',
        provider: 'openai',
        toolCalls: [
          {
            id: 'native-chat-clone-plan',
            type: 'function',
            function: {
              name: 'clone_material_and_bom',
              arguments: JSON.stringify({
                sourceProductKeyword: sourceCode,
                newCode,
                newSpecs,
              }),
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        content: `编码 ${newCode} 已新增，BOM 已保存为待审核草稿。`,
        toolCalls: [],
      });
    let failedSaves = 0;
    const writerReady = deferred();
    const writerGate = deferred();
    let preparationConnection;
    let writerPaused = false;
    beforeStatement = async (sql, _bindings, adapter) => {
      if (/INSERT INTO ai_operations/i.test(sql)) preparationConnection = adapter.id;
      if (
        preparationConnection &&
        adapter.id !== preparationConnection &&
        !writerPaused &&
        /FROM\s+`?users\b[\s\S]*FOR\s+UPDATE/i.test(sql)
      ) {
        writerPaused = true;
        writerReady.resolve();
        await writerGate.promise;
      }
      if (
        /UPDATE ai_chat_messages SET request_state = \?, updated_at/i.test(sql) &&
        failedSaves < 2
      ) {
        failedSaves++;
        throw Object.assign(new Error('injected history write disconnect'), { code: 'ECONNRESET' });
      }
    };
    const submitting = authenticated('post', '/api/ai-agent/chat')
      .send(input)
      .then((result) => result);
    let submitted;
    try {
      await observed(writerReady.promise);
      const [pendingOperation] = await knex(names.ai_operations).select('id', 'status');
      expect(pendingOperation.status).toBe('pending');
      const duringWrite = await authenticated('get', '/api/ai-agent/history');
      expect(duringWrite.status).toBe(200);
      const pendingMessage = duringWrite.body.data.messages.find((row) => row.role === 'assistant');
      expect(pendingMessage.pending).toBe(true);
      expect(pendingMessage.toolResult[0].result).toMatchObject({
        type: 'operation_pending',
        executed: false,
      });
      expect(JSON.stringify(duringWrite.body.data.messages)).not.toContain(pendingOperation.id);
      expect((await operation(pendingOperation.id)).status).toBe('pending');
    } finally {
      writerGate.resolve();
      submitted = await submitting;
    }
    const agentEnvelope = await agentRun.mock.results[0].value;
    expect({
      toolFailure: agentEnvelope.toolResult?.success === false ? agentEnvelope.toolResult : null,
    }).toEqual({ toolFailure: null });
    expect(submitted.status).toBe(503);
    expect(failedSaves).toBe(2);
    expect(submitted.body.message).toContain('重新打开聊天');
    expect(submitted.body.message).not.toMatch(/上游|重新发送/);
    const [record] = await knex(names.ai_operations).select('*');
    expect(record.status).toBe('completed');
    const receipt = parseStoredJson(record.response_json);
    expect(submitted.body.data).toEqual({ operationId: record.id, transactionCommitted: true });
    expect(receipt.toolResult).toMatchObject({
      success: true,
      executed: true,
      data: { newMaterial: { code: newCode, specs: newSpecs }, approvalStatus: 'unapproved' },
    });
    const [checkpoint] = await knex(names.ai_chat_messages).where({
      role: 'assistant',
      client_message_id: clientMessageId,
    });
    expect(parseStoredJson(checkpoint.operation_ids_json)).toEqual([record.id]);
    expect(JSON.stringify(checkpoint.payload_json)).not.toContain(record.confirmation_token);
    const operationInsert = trace.find(({ sql }) => /INSERT INTO ai_operations/i.test(sql));
    const checkpointUpdate = trace.find(({ sql }) =>
      /UPDATE ai_chat_messages SET payload_json/i.test(sql)
    );
    expect(checkpointUpdate.connectionId).toBe(operationInsert.connectionId);
    const beforeRecovery = await businessSnapshot();
    await knex(names.ai_chat_messages)
      .where({ client_message_id: clientMessageId })
      .update({ created_at: new Date(Date.now() - 181000) });
    const reopened = await authenticated('get', '/api/ai-agent/history');
    expect(reopened.status).toBe(200);
    const assistant = reopened.body.data.messages.find((row) => row.role === 'assistant');
    expect(assistant).toMatchObject({ id: String(checkpoint.id), failed: false, pending: false });
    expect(assistant.content).toContain(newCode);
    expect(assistant.toolResult[0].result).toEqual(receipt.toolResult);
    const replay = await authenticated('post', '/api/ai-agent/chat').send(input);
    expect(replay.status).toBe(200);
    expect(replay.body.data.historyMessages.map((row) => row.id)).toEqual(
      reopened.body.data.messages.map((row) => row.id)
    );
    expect(replay.body.data.toolResult[0].result).toEqual(receipt.toolResult);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
    expect(await businessSnapshot()).toEqual(beforeRecovery);
    expect(await knex(names.ai_operations).select('id')).toHaveLength(1);
  }
);

test.each(['unit', 'material'])(
  'a disabled native %s is reported as a changed-preview conflict',
  async (target) => {
    const preview = await prepare(
      target === 'unit' ? 'create_material' : 'create_purchase_requisition'
    );
    await knex(names[target === 'unit' ? 'units' : 'materials'])
      .where({ id: target === 'unit' ? 1 : 301 })
      .update({ status: 0 });
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'OPERATION_TARGET_CHANGED',
      statusCode: 409,
      transactionCommitted: false,
    });
    expect((await operation(preview.operationId)).status).toBe('pending');
    expect(businessWrites()).toHaveLength(0);
  }
);
