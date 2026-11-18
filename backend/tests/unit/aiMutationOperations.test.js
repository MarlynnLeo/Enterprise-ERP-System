/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(),
  isAdmin: jest.fn(),
  getUserRolePermissions: jest.fn(),
}));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const { logger } = require('../../src/utils/logger');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const AuditLogService = require('../../src/services/system/AuditLogService');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const PurchaseRequisitionService = require('../../src/services/business/PurchaseRequisitionService');
const bomService = require('../../src/services/bomService');
const BomExplosionService = require('../../src/services/BomExplosionService');
const client = require('../../src/services/ai/UnifiedAIClient');
const Agent = require('../../src/services/ai/AIAgentService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const History = require('../../src/services/ai/AIChatHistoryService');

const actor = {
  user: { id: 7, username: 'operator', realName: '张三', tokenVersion: 0 },
  method: 'POST',
};
const selfScope = (id) => ({
  type: 4,
  userId: id,
  departmentId: id === 7 ? 10 : 20,
  departmentIds: [],
  locationIds: [],
});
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
const businessTables = [
  'materials',
  'bom_masters',
  'bom_details',
  'purchase_requisitions',
  'purchase_requisition_items',
];
let database;
let sqlExecutions;
let connections;
let transactionQueue;
let permissions;
let scopes;
let faults;

// Business SQL and COMMIT/ROLLBACK are real. Only mysql2 OK packets, array/date
// bindings, epoch date functions and MySQL locking/upsert clauses are adapted to SQLite.
// Its single-writer transaction queue lets concurrent confirmations read the durable receipt.
async function executeSql(sql, parameters = [], connectionId = null) {
  let query = sql
    .replace(/INSERT IGNORE/g, 'INSERT OR IGNORE')
    .replace(
      /ON DUPLICATE KEY UPDATE generation = generation/g,
      'ON CONFLICT(user_id) DO UPDATE SET generation = generation'
    )
    .replace(/\s+FOR\s+(UPDATE|SHARE)\b/gi, '')
    .replace(/NOW\(\)/gi, 'CURRENT_TIMESTAMP');
  const values = [];
  let index = 0;
  query = query.replace(/\?/g, () => {
    const value = parameters[index++];
    if (Array.isArray(value)) {
      values.push(...value);
      return value.map(() => '?').join(',');
    }
    values.push(
      value instanceof Date
        ? value.toISOString()
        : typeof value === 'boolean'
          ? Number(value)
          : value
    );
    return '?';
  });
  sqlExecutions.push({ sql: query, connectionId });
  const injected = faults.query?.(query);
  if (injected) throw injected;
  const statement = database.prepare(query);
  if (/^\s*SELECT/i.test(query)) return [statement.all(...values)];
  const result = statement.run(...values);
  return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
}

function newConnection() {
  let unlock;
  const connection = {
    id: connections.length + 1,
    active: false,
    query: jest.fn((sql, values) => executeSql(sql, values, connection.id)),
    execute: jest.fn((sql, values) => executeSql(sql, values, connection.id)),
    beginTransaction: jest.fn(async () => {
      const previous = transactionQueue;
      transactionQueue = new Promise((resolve) => {
        unlock = resolve;
      });
      await previous;
      database.exec('BEGIN IMMEDIATE');
      connection.active = true;
    }),
    commit: jest.fn(async () => {
      database.exec('COMMIT');
      connection.active = false;
      unlock();
      unlock = null;
      if (faults.commitResponseLost) {
        faults.commitResponseLost = false;
        throw Object.assign(new Error('Commit acknowledgement lost'), { code: 'ECONNRESET' });
      }
    }),
    rollback: jest.fn(async () => {
      if (faults.rollback) {
        faults.rollback = false;
        throw Object.assign(new Error('Rollback acknowledgement lost'), {
          code: 'ROLLBACK_FAILED',
        });
      }
      if (connection.active) database.exec('ROLLBACK');
      connection.active = false;
      unlock?.();
      unlock = null;
    }),
    release: jest.fn(async () => {
      if (faults.release) {
        faults.release = false;
        throw Object.assign(new Error('Release failed'), { code: 'RELEASE_FAILED' });
      }
    }),
    destroy: jest.fn(async () => {
      if (connection.active) database.exec('ROLLBACK');
      connection.active = false;
      unlock?.();
      unlock = null;
      if (faults.destroy) {
        faults.destroy = false;
        throw Object.assign(new Error('Destroy acknowledgement lost'), { code: 'DESTROY_FAILED' });
      }
    }),
  };
  connections.push(connection);
  return connection;
}

const businessSnapshot = () =>
  Object.fromEntries(
    businessTables.map((table) => [
      table,
      database.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ])
  );
const businessWrites = () =>
  sqlExecutions.filter(({ sql }) =>
    /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+`?(?:materials|bom_masters|bom_details|purchase_requisitions|purchase_requisition_items)\b/i.test(
      sql
    )
  );
const storedOperation = (id) =>
  database.prepare('SELECT * FROM ai_operations WHERE id = ?').get(id);
const auditRows = (id) =>
  database.prepare('SELECT * FROM test_ai_audit WHERE operation_id = ? ORDER BY id').all(id);
const prepare = (tool = 'create_purchase_requisition', request = actor) =>
  Operations.prepare(tool, argsByTool[tool], request);
const confirm = (preview, request = actor) =>
  Operations.confirm(preview.operationId, preview.confirmationToken, request);

function seedSubBomReferences(previousBomId = 90) {
  database.exec(`
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
      VALUES (80,301,'V1.0',2,'审核员','2026-10-01','operator','operator'),
             (90,301,'V1.1',1,'审核员','2026-11-02','operator','operator');
    INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (600,80,304,1,1,1,1,0),(601,90,304,2,1,1,1,0);
  `);
  database
    .prepare('UPDATE bom_details SET has_sub_bom=1, ref_bom_id=? WHERE id=501')
    .run(previousBomId);
}

beforeEach(() => {
  jest.resetAllMocks();
  client.createChatCompletion.mockImplementation(async ({ serviceName, messages }) => {
    if (serviceName !== 'ERP Agent summary') return undefined;
    return {
      content: messages
        .filter(({ role }) => role === 'tool')
        .map(({ content }) => JSON.parse(content))
        .filter((result) => result.success && result.executed)
        .map((result) => result.message)
        .join('\n\n'),
      toolCalls: [],
    };
  });
  database = new DatabaseSync(':memory:');
  database.function('FROM_UNIXTIME', (seconds) => new Date(Number(seconds) * 1000).toISOString());
  database.function('UNIX_TIMESTAMP', (value) => {
    const milliseconds = Date.parse(value);
    return Number.isFinite(milliseconds) ? milliseconds / 1000 : null;
  });
  sqlExecutions = [];
  connections = [];
  transactionQueue = Promise.resolve();
  permissions = new Map([
    [7, ['*']],
    [8, ['*']],
  ]);
  scopes = new Map([
    [7, selfScope(7)],
    [8, selfScope(8)],
  ]);
  faults = {};
  database.exec(`
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, code TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, name TEXT, specs TEXT,
      unit_id INTEGER, supplier_id INTEGER, manager_id INTEGER, category_id INTEGER, product_category_id INTEGER,
      material_source_id INTEGER, location_id INTEGER, status INTEGER, remark TEXT, safety_stock REAL DEFAULT 0, deleted_at TEXT, material_type TEXT);
    CREATE TABLE categories (id INTEGER PRIMARY KEY, parent_id INTEGER, name TEXT, code TEXT, level INTEGER, status INTEGER, deleted_at TEXT);
    CREATE TABLE coding_rules (id INTEGER PRIMARY KEY, business_type TEXT);
    CREATE TABLE material_sources (id INTEGER PRIMARY KEY, name TEXT, code TEXT, type TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT, code TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, version TEXT,
      status INTEGER, remark TEXT, attachment TEXT, created_by TEXT, updated_by TEXT, approved_by TEXT,
      approved_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT, UNIQUE(product_id, version));
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY AUTOINCREMENT, bom_id INTEGER, material_id INTEGER,
      position TEXT, quantity REAL, base_quantity REAL DEFAULT 1, is_critical INTEGER DEFAULT 0,
      unit_id INTEGER, remark TEXT, level INTEGER DEFAULT 1, parent_id INTEGER DEFAULT 0,
      has_sub_bom INTEGER DEFAULT 0, ref_bom_id INTEGER);
    CREATE TABLE bom_explosion_cache (bom_id INTEGER);
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, real_name TEXT, avatar TEXT, status INTEGER, token_version INTEGER, department_id INTEGER);
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE purchase_requisitions (id INTEGER PRIMARY KEY AUTOINCREMENT,
      requisition_number TEXT UNIQUE, request_date TEXT, requester TEXT, contract_code TEXT,
      real_name TEXT, remarks TEXT, status TEXT, source_type TEXT, source_id INTEGER,
      source_material_id INTEGER, created_by INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE purchase_requisition_items (id INTEGER PRIMARY KEY AUTOINCREMENT,
      requisition_id INTEGER, material_id INTEGER, material_code TEXT, material_name TEXT,
      specification TEXT, unit TEXT, unit_id INTEGER, quantity REAL);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY, requisition_id INTEGER, status TEXT, deleted_at TEXT);
    CREATE TABLE sales_orders (id INTEGER PRIMARY KEY, order_no TEXT, deleted_at TEXT);
    CREATE TABLE ai_operations (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, auth_version TEXT NOT NULL,
      scope_hash TEXT NOT NULL, tool_name TEXT NOT NULL, args_json TEXT NOT NULL, snapshot_json TEXT NOT NULL,
      snapshot_hash TEXT NOT NULL, preview_json TEXT NOT NULL, confirmation_token TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', response_json TEXT, expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, completed_at TEXT);
    CREATE TABLE test_ai_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, operation_id TEXT, outcome TEXT,
      connection_id INTEGER, body TEXT);
    INSERT INTO coding_rules VALUES (1,'material');
    INSERT INTO users VALUES (7,'operator','张三',NULL,1,0,10),(8,'other','李四',NULL,1,0,20);
    INSERT INTO units VALUES (1,'个','PCS',1,NULL),(2,'米','M',1,NULL);
    INSERT INTO materials (id,code,name,specs,unit_id,status) VALUES
      (10,'PRODUCT','产品','MODEL',1,1),(301,'PART','零件','S1',1,1),
      (302,'WIRE','电线','RVV',2,1),(303,'SPRING','弹簧','S3',1,1),(304,'EXTRA','替代件','S4',1,1);
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
      VALUES (88,10,'V1.1',1,'审核员','2026-11-01','operator','operator');
    INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (501,88,301,6,2,1,1,0),(502,88,302,6,2,2,2,501),(503,88,303,1,1,1,1,0);
    INSERT INTO bom_explosion_cache VALUES (88);
    INSERT INTO purchase_requisitions (id,requisition_number,request_date,requester,real_name,status,created_by)
      VALUES (22,'PR-DRAFT','2026-11-05','operator','张三','draft',7);
    INSERT INTO purchase_requisition_items (id,requisition_id,material_id,material_code,material_name,specification,unit,unit_id,quantity)
      VALUES (1,22,301,'PART','零件','S1','个',1,2);
  `);
  pool.query.mockImplementation((sql, values) => executeSql(sql, values));
  pool.execute.mockImplementation((sql, values) => executeSql(sql, values));
  pool.getConnection.mockImplementation(async () => newConnection());
  PermissionService.getUserPermissions.mockImplementation(
    async (id) => permissions.get(Number(id)) || []
  );
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockImplementation(async (id, connection) => {
    if (!connection.active)
      throw new Error('Permissions must load inside the operation transaction');
    return permissions.get(Number(id)) || [];
  });
  jest
    .spyOn(DataScopeService, 'getUserDataScope')
    .mockImplementation(async (id) => ({ ...scopes.get(Number(id)) }));
  jest.spyOn(DataScopeService, 'loadUserDataScope').mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Scope must load inside the operation transaction');
    return { ...scopes.get(Number(id)) };
  });
  AuditLogService.log.mockImplementation(async (parameters, connection) => {
    const executor = connection || pool;
    await executor.execute(
      'INSERT INTO test_ai_audit (operation_id,outcome,connection_id,body) VALUES (?,?,?,?)',
      [
        parameters.response_body.operationId,
        parameters.response_body.outcome,
        connection?.id ?? null,
        JSON.stringify(parameters),
      ]
    );
  });
  let nextNumber = 0;
  CodeGeneratorService.nextCode.mockImplementation(
    async (type) => `${type === 'material' ? 'M' : 'PR'}${++nextNumber}`
  );
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
});
afterEach(() => database.close());

function seedMaterialReference() {
  database.exec(`
    INSERT INTO categories VALUES (13,NULL,'温控产品','1003',1,1,NULL),(126,13,'KTC-50','100302',2,1,NULL);
    INSERT INTO material_sources VALUES (2,'自制','SELF','internal',1,NULL);
    INSERT INTO locations VALUES (3,'成品库','FINISHED',1,NULL);
    INSERT INTO materials (id,code,name,specs,unit_id,category_id,product_category_id,material_source_id,location_id,status)
      VALUES (19,'100302001','温度控制器','KTC-50',1,126,13,2,3,1),
             (20,'100302002','温度控制器','KTC-50(HQ)',1,126,13,2,3,1),
             (21,'100302003','温度控制器','KTC-50 BSD',1,126,13,2,3,1),
             (22,'100302004','温度控制器','KTC-50 MZ',1,126,13,2,3,1);
    INSERT INTO bom_masters (id,product_id,version,status,approved_by) VALUES (89,19,'V1.0',1,'审核员');
    INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (504,89,301,6,2,1,1,0),(505,89,302,6,2,2,2,504),(506,89,303,1,1,1,1,0);
  `);
}

const prepareModel = (args = { specs: 'KTC-50 BF01' }) =>
  Operations.prepare('create_material', args, actor);

// These plans are provider fixtures, not outputs of the application's intent
// parser. Business services below still run their real SQL and transactions.
function planMaterialClone(args) {
  client.createChatCompletion.mockImplementationOnce(async () => {
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(sqlExecutions).toHaveLength(0);
    expect(businessWrites()).toHaveLength(0);
    return {
      content: '',
      model: 'configured-test-model',
      provider: 'openai',
      toolCalls: [
        {
          id: 'model-material-clone',
          type: 'function',
          function: { name: 'clone_material_and_bom', arguments: JSON.stringify(args) },
        },
      ],
    };
  });
}

describe('purchased products create archives without requiring or writing a BOM', () => {
  beforeEach(() => {
    database.exec(`
      INSERT INTO material_sources VALUES(1,'采购','PURCHASE','external',1,NULL),(2,'自制','MAKE','internal',1,NULL),(3,'外协','OUTSOURCE','outsourced',1,NULL);
      INSERT INTO categories VALUES(20,NULL,'按钮开关','1028',1,1,NULL),(254,20,'带灯自复按钮开关','102804',2,1,NULL);
      INSERT INTO locations VALUES(4,'成品库','FINISHED',1,NULL);
      INSERT INTO materials(id,code,name,specs,unit_id,category_id,product_category_id,material_source_id,location_id,status,material_type)
        VALUES(3268,'102804052','带灯自复按钮开关','T16-371HCPY 3.3VDC',1,254,20,1,4,1,'finished_goods');
    `);
  });

  test('a generic new T16 model requested through the wrong clone tool creates a purchase archive preview and commits on confirmation', async () => {
    const before = businessSnapshot();
    planMaterialClone({ newSpecs: 'T16-371HCPY/D4' });
    const previewResponse = await Agent.run({
      userPrompt: '新增编码，型号 T16-371HCPY/D4',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('create_material');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      type: 'mutation_preview',
      executed: false,
      requiresUserAction: true,
      data: {
        code: '自动生成',
        name: '带灯自复按钮开关',
        specs: 'T16-371HCPY/D4',
        materialSource: '采购',
        bomAction: '创建采购物料档案，无需BOM',
      },
      targetRoute: '/basedata/materials',
    });
    expect(businessSnapshot()).toEqual(before);
    const response = await confirm(previewResponse.toolResult);
    expect(response.toolUsed).toBe('create_material');
    expect(response.toolResult).toMatchObject({
      success: true,
      type: 'material_created',
      executed: true,
      requiresUserAction: false,
      data: {
        code: '102804053',
        name: '带灯自复按钮开关',
        specs: 'T16-371HCPY/D4',
        materialSource: '采购',
        bomAction: '创建采购物料档案，无需BOM',
      },
      targetRoute: '/basedata/materials',
    });
    expect(response.toolResult.data).not.toHaveProperty('bomId');
    expect(database.prepare("SELECT * FROM materials WHERE code='102804053'").get()).toMatchObject({
      material_source_id: 1,
      material_type: 'finished_goods',
      unit_id: 1,
      category_id: 254,
    });
    expect(businessSnapshot().bom_masters).toEqual(before.bom_masters);
    expect(businessSnapshot().bom_details).toEqual(before.bom_details);
    expect(storedOperation(response.toolResult.operationId).tool_name).toBe('create_material');
    expect((await Operations.get(response.toolResult.operationId, actor)).toolResult).toEqual(
      response.toolResult
    );
  });

  test('a material-create-only account can add a proved purchased product without manufacturing permission', async () => {
    permissions.set(7, ['basedata:materials:create']);
    planMaterialClone({ newSpecs: 'T16-371HCPY/D4' });
    const previewResponse = await Agent.run({
      userPrompt: '新增编码，型号 T16-371HCPY/D4',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('create_material');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    const confirmed = await confirm(previewResponse.toolResult);
    expect(confirmed.toolResult).toMatchObject({
      success: true,
      executed: true,
      type: 'material_created',
    });
    expect(database.prepare('SELECT COUNT(*) count FROM bom_masters').get().count).toBe(1);
  });

  test('source changes after a purchase preview reject confirmation without allocating a material or BOM', async () => {
    const preview = await Operations.prepare(
      'create_material',
      {
        specs: 'T16-371HCPY/D4',
        referenceMaterialKeyword: '102804052',
        materialSourceType: 'external',
      },
      actor
    );
    const before = businessSnapshot();
    database.exec("UPDATE material_sources SET type='internal' WHERE id=1");
    await expect(confirm(preview)).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
    expect(businessSnapshot()).toEqual(before);
  });

  test('an explicitly requested engineering BOM is not silently discarded for a purchased reference', async () => {
    const before = businessSnapshot();
    planMaterialClone({ newSpecs: 'T16-371HCPY/D4' });
    const response = await Agent.run({
      userPrompt: '新增型号 T16-371HCPY/D4，并复制完整BOM',
      request: actor,
    });
    expect(response.toolUsed).toBe('clone_material_and_bom');
    expect(response.toolResult).toMatchObject({ success: false, transactionCommitted: false });
    expect(businessSnapshot()).toEqual(before);
  });

  test('explicit procurement overrides an internal reference source without copying its BOM', async () => {
    database.exec('UPDATE materials SET material_source_id=2 WHERE id=3268');
    const before = businessSnapshot();
    planMaterialClone({ newSpecs: 'T16-371HCPY/D4', sourceProductKeyword: '102804052' });
    const previewResponse = await Agent.run({
      userPrompt: '新增外购成品，型号 T16-371HCPY/D4，参考编码 102804052',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('create_material');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    const response = await confirm(previewResponse.toolResult);
    expect(response.toolResult).toMatchObject({
      success: true,
      executed: true,
      type: 'material_created',
      data: { materialSource: '采购', specs: 'T16-371HCPY/D4' },
    });
    expect(
      database.prepare("SELECT material_source_id FROM materials WHERE code='102804053'").get()
    ).toMatchObject({ material_source_id: 1 });
    expect(businessSnapshot().bom_masters).toEqual(before.bom_masters);
    expect(businessSnapshot().bom_details).toEqual(before.bom_details);
  });

  test('an explicit purchased first archive can be saved without a reference or engineering permission', async () => {
    permissions.set(7, ['basedata:materials:create']);
    const before = businessSnapshot();
    client.createChatCompletion.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        {
          id: 'first-purchase',
          type: 'function',
          function: {
            name: 'create_material',
            arguments: JSON.stringify({ specs: 'BUY-NEW-01', name: '采购按钮', unitName: '个' }),
          },
        },
      ],
    });
    const previewResponse = await Agent.run({
      userPrompt: '新增采购物料，型号 BUY-NEW-01，名称 采购按钮，单位 个',
      request: actor,
    });
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    const response = await confirm(previewResponse.toolResult);
    expect(response.toolResult).toMatchObject({
      success: true,
      executed: true,
      type: 'material_created',
      data: { code: 'M1', materialSource: '采购', bomAction: '创建采购物料档案，无需BOM' },
    });
    expect(
      database.prepare("SELECT material_source_id FROM materials WHERE code='M1'").get()
    ).toMatchObject({ material_source_id: 1 });
    expect(businessSnapshot().bom_masters).toEqual(before.bom_masters);
    expect(businessSnapshot().bom_details).toEqual(before.bom_details);
  });

  test('a model-selected unrelated purchase reference cannot authorize a no-BOM archive', async () => {
    const before = businessSnapshot();
    client.createChatCompletion.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        {
          id: 'unrelated-purchase',
          type: 'function',
          function: {
            name: 'create_material',
            arguments: JSON.stringify({
              specs: 'HRF-M3K-3M',
              referenceMaterialKeyword: '102804052',
            }),
          },
        },
      ],
    });
    const response = await Agent.run({ userPrompt: '新增型号 HRF-M3K-3M', request: actor });
    expect(response.toolResult).toMatchObject({
      success: false,
      executed: false,
      code: 'MATERIAL_REFERENCE_MISMATCH',
    });
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(businessSnapshot()).toEqual(before);
  });

  test.each([undefined, null, [], [null], {}])(
    'an invalid source catalogue response %p stops before any material or BOM transaction',
    async (result) => {
      pool.query.mockResolvedValueOnce(result);
      const response = await Agent.executeTool(
        'clone_material_and_bom',
        { newSpecs: 'T16-371HCPY/D4' },
        { ...actor, userPrompt: '帮我新增型号 T16-371HCPY/D4' }
      );
      expect(response).toMatchObject({
        success: false,
        code: 'MATERIAL_REFERENCE_VERIFY_FAILED',
        executed: false,
        transactionCommitted: false,
      });
      expect(pool.getConnection).not.toHaveBeenCalled();
    }
  );

  test('a source lookup failure stops normalization before any material or BOM transaction', async () => {
    const before = businessSnapshot();
    faults.query = (sql) =>
      /SELECT\s+(?:m\.\*|\*)\s+FROM\s+materials(?:\s+m)?/i.test(sql)
        ? Object.assign(new Error('Fixture source lookup failed'), { code: 'ECONNRESET' })
        : null;
    planMaterialClone({ newSpecs: 'T16-371HCPY/D4' });
    const response = await Agent.run({ userPrompt: '新增型号 T16-371HCPY/D4', request: actor });
    expect(response.toolResult).toMatchObject({
      success: false,
      executed: false,
      transactionCommitted: false,
      code: 'MATERIAL_REFERENCE_VERIFY_FAILED',
    });
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(businessSnapshot()).toEqual(before);
  });
});

describe('model-only material creation and classification numbering', () => {
  beforeEach(seedMaterialReference);

  test('the reported prompt prepares a preview first and commits the next code and complete BOM draft only after confirmation', async () => {
    const before = businessSnapshot();
    planMaterialClone({ newSpecs: 'KTC-50 BF01' });
    const previewResponse = await Agent.run({
      userPrompt: '帮我加个编码 型号是KTC-50 BF01',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('clone_material_and_bom');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      type: 'mutation_preview',
      executed: false,
      requiresUserAction: true,
    });
    expect(previewResponse.toolResult.confirmationToken).toMatch(/^[a-f0-9]{64}$/);
    expect(businessSnapshot()).toEqual(before);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);

    const response = await confirm(previewResponse.toolResult);
    expect(response.toolUsed).toBe('clone_material_and_bom');
    expect(response.toolResult).toMatchObject({
      success: true,
      type: 'material_cloned',
      executed: true,
      requiresUserAction: true,
      data: {
        newMaterial: { code: '100302005', name: '温度控制器', specs: 'KTC-50 BF01', unit: '个' },
        referenceMother: { code: '100302001', specs: 'KTC-50', autoMatched: true },
        bomCloned: true,
        detailsCount: 3,
        status: 'draft',
        approvalStatus: 'unapproved',
      },
    });
    expect(response.reply).toContain('100302005');
    expect(response.reply).toContain('审核后生效');
    expect(response.toolResult).not.toHaveProperty('confirmationToken');
    expect(CodeGeneratorService.nextCode).not.toHaveBeenCalled();
    expect(JSON.parse(storedOperation(response.toolResult.operationId).args_json)).toEqual({
      newSpecs: 'KTC-50 BF01',
      sourceProductKeyword: '100302001',
    });
    const material = database.prepare("SELECT * FROM materials WHERE code='100302005'").get();
    expect(material).toMatchObject({
      category_id: 126,
      product_category_id: 13,
      material_source_id: 2,
      location_id: 3,
    });
    const bom = database
      .prepare('SELECT * FROM bom_masters WHERE id=?')
      .get(response.toolResult.data.bomId);
    expect(bom).toMatchObject({
      product_id: material.id,
      version: 'V1.0',
      approved_by: null,
      approved_at: null,
    });
    const lines = database
      .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
      .all(bom.id);
    expect(lines).toHaveLength(3);
    const parent = lines.find((line) => line.material_id === 301);
    expect(lines.find((line) => line.material_id === 302)).toMatchObject({
      quantity: 6,
      base_quantity: 2,
      parent_id: parent.id,
      level: 2,
    });
    expect(database.prepare('SELECT * FROM bom_details WHERE bom_id=89 ORDER BY id').all()).toEqual(
      before.bom_details.filter((line) => line.bom_id === 89)
    );
    const creationWrites = businessWrites().filter(({ sql }) =>
      /^\s*INSERT INTO (?:materials|bom_masters|bom_details)\b/i.test(sql)
    );
    expect([...new Set(creationWrites.map((query) => query.connectionId))]).toEqual([
      connections[1].id,
    ]);
    expect(auditRows(response.toolResult.operationId)).toMatchObject([
      { outcome: 'pending_confirmation', connection_id: connections[0].id },
      { outcome: 'committed', connection_id: connections[1].id },
    ]);
    const after = businessSnapshot();
    expect((await Operations.get(response.toolResult.operationId, actor)).toolResult).toEqual(
      response.toolResult
    );
    expect(businessSnapshot()).toEqual(after);
    expect(PermissionService.getUserPermissions).toHaveBeenCalledWith(7, true);
  });

  test('confirmation creates one correctly classified material, returns its allocated code and never creates a BOM', async () => {
    const preview = await prepareModel();
    const beforeBoms = businessSnapshot().bom_masters;
    const beforeDetails = businessSnapshot().bom_details;
    const receipt = await confirm(preview);
    expect(receipt.toolResult).toMatchObject({
      type: 'material_created',
      executed: true,
      data: { code: '100302005', name: '温度控制器', specs: 'KTC-50 BF01', unit: '个' },
    });
    const material = database.prepare("SELECT * FROM materials WHERE code='100302005'").get();
    expect(material).toMatchObject({
      name: '温度控制器',
      specs: 'KTC-50 BF01',
      unit_id: 1,
      category_id: 126,
      product_category_id: 13,
      material_source_id: 2,
      location_id: 3,
      status: 1,
    });
    expect(businessSnapshot().bom_masters).toEqual(beforeBoms);
    expect(businessSnapshot().bom_details).toEqual(beforeDetails);
    expect(CodeGeneratorService.nextCode).not.toHaveBeenCalled();
    const after = businessSnapshot();
    expect(await confirm(preview)).toEqual(receipt);
    expect(businessSnapshot()).toEqual(after);
    expect(businessWrites().filter(({ sql }) => /INSERT INTO materials/i.test(sql))).toHaveLength(
      1
    );
  });

  test('different variants confirmed concurrently receive different next classification codes', async () => {
    const first = await prepareModel();
    const second = await prepareModel({ specs: 'KTC-50 BF02' });
    const receipts = await Promise.all([confirm(first), confirm(second)]);
    expect(receipts.map((receipt) => receipt.toolResult.data.code)).toEqual([
      '100302005',
      '100302006',
    ]);
    const numberReads = sqlExecutions.filter(({ sql }) =>
      /SELECT code FROM materials WHERE code LIKE/i.test(sql)
    );
    expect(numberReads).toHaveLength(2);
    expect(numberReads.every(({ connectionId }) => connectionId !== null)).toBe(true);
    expect(
      connections
        .slice(2)
        .every((connection) =>
          connection.query.mock.calls.some(
            ([sql]) => /FROM categories.*WHERE id = \?/s.test(sql) && sql.includes('FOR UPDATE')
          )
        )
    ).toBe(true);
  });

  test('concurrent confirmation of the same model rejects the second archive even when each preview was initially valid', async () => {
    const first = await prepareModel();
    const second = await prepareModel();
    const results = await Promise.allSettled([confirm(first), confirm(second)]);
    expect(results[0].status).toBe('fulfilled');
    expect(results[1]).toMatchObject({
      status: 'rejected',
      reason: { code: 'OPERATION_TARGET_CHANGED', transactionCommitted: false },
    });
    expect(
      database.prepare("SELECT COUNT(*) AS total FROM materials WHERE specs='KTC-50 BF01'").get()
        .total
    ).toBe(1);
  });

  test('deleted materials still reserve their codes for both the form and an AI confirmation', async () => {
    database.exec(
      "INSERT INTO materials (code,name,specs,status,deleted_at) VALUES ('100302005','旧记录','OLD',0,'2026-11-01')"
    );
    const formSequence =
      await require('../../src/services/materialService').getNextMaterialSequence('100302');
    expect(formSequence).toBe(6);
    const receipt = await confirm(await prepareModel());
    expect(receipt.toolResult.data.code).toBe('100302006');
  });

  test('a failed receipt commit rolls back the material without consuming a classification number', async () => {
    const preview = await prepareModel();
    faults.query = (sql) =>
      /UPDATE ai_operations SET status/i.test(sql)
        ? Object.assign(new Error('write failed'), { code: 'RECEIPT_WRITE_FAILED' })
        : null;
    await expect(confirm(preview)).rejects.toMatchObject({ transactionCommitted: false });
    expect(
      database.prepare("SELECT code FROM materials WHERE specs='KTC-50 BF01'").get()
    ).toBeUndefined();
    faults.query = null;
    expect((await confirm(preview)).toolResult.data.code).toBe('100302005');
  });

  test.each([
    "UPDATE materials SET name='改名' WHERE id=19",
    "UPDATE materials SET specs='KTC-51' WHERE id=19",
    'UPDATE materials SET category_id=13 WHERE id=19',
    "UPDATE categories SET code='100303' WHERE id=126",
    'UPDATE categories SET status=0 WHERE id=126',
    "UPDATE categories SET name='产品新大类' WHERE id=13",
    'UPDATE units SET status=0 WHERE id=1',
    "UPDATE material_sources SET type='external' WHERE id=2",
    'UPDATE material_sources SET status=0 WHERE id=2',
    "UPDATE locations SET name='新的仓库' WHERE id=3",
    'UPDATE locations SET deleted_at=CURRENT_TIMESTAMP WHERE id=3',
  ])('changes to reference data require a fresh preview: %s', async (sql) => {
    const preview = await prepareModel();
    database.exec(sql);
    const before = businessSnapshot();
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'OPERATION_TARGET_CHANGED',
      transactionCommitted: false,
    });
    expect(businessSnapshot()).toEqual(before);
    expect(storedOperation(preview.operationId).status).toBe('pending');
    expect(businessWrites()).toHaveLength(0);
  });

  test('a new model can inherit a valid family archive even when no family BOM remains', async () => {
    database.exec('DELETE FROM materials WHERE id=19');
    const before = businessSnapshot();
    planMaterialClone({ newSpecs: 'KTC-50 BF01' });
    const previewResponse = await Agent.run({
      userPrompt: '帮我加个编码 型号是KTC-50 BF01',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('create_material');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    expect(businessSnapshot()).toEqual(before);
    const result = await confirm(previewResponse.toolResult);
    expect(result.toolResult).toMatchObject({
      success: true,
      executed: true,
      data: { name: '温度控制器', specs: 'KTC-50 BF01', bomCreated: false },
    });
    expect(
      database
        .prepare('SELECT category_id,material_source_id FROM materials WHERE code=?')
        .get(result.toolResult.data.code)
    ).toMatchObject({ category_id: 126, material_source_id: 2 });
    const after = businessSnapshot();
    expect(after.materials).toHaveLength(before.materials.length + 1);
    expect(after.bom_masters).toEqual(before.bom_masters);
    expect(after.bom_details).toEqual(before.bom_details);
    expect(previewResponse.reply).not.toMatch(/税率|生产组|负责人/);
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect((await Operations.get(result.toolResult.operationId, actor)).toolResult).toEqual(
      result.toolResult
    );
  });

  test('a legacy catalogue type is retained without invalidating the canonical tool arguments at confirmation', async () => {
    database.exec(
      "DELETE FROM bom_details WHERE bom_id=89; DELETE FROM bom_masters WHERE id=89; UPDATE materials SET material_type='legacy_custom_material' WHERE id=19;"
    );
    planMaterialClone({ newSpecs: 'KTC-50 LEGACY88' });
    const previewResponse = await Agent.run({
      userPrompt: '帮我加个编码 KTC-50 LEGACY88',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('create_material');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    const result = await confirm(previewResponse.toolResult);
    expect(result.toolResult).toMatchObject({
      success: true,
      executed: true,
      data: { specs: 'KTC-50 LEGACY88', materialType: 'legacy_custom_material', bomCreated: false },
    });
    expect(
      database
        .prepare('SELECT material_type FROM materials WHERE code=?')
        .get(result.toolResult.data.code).material_type
    ).toBe('legacy_custom_material');
    expect(JSON.parse(storedOperation(result.toolResult.operationId).args_json)).not.toHaveProperty(
      'materialType'
    );
    expect((await Operations.get(result.toolResult.operationId, actor)).toolResult).toEqual(
      result.toolResult
    );
  });

  test('ambiguous exact bases do not select a preferred material, but an explicit unique reference is allowed', async () => {
    database.exec(
      "INSERT INTO materials (code,name,specs,unit_id,status) VALUES ('OTHER-KTC','另一个物料','KTC-50',1,1)"
    );
    await expect(prepareModel()).rejects.toMatchObject({
      code: 'AMBIGUOUS_MATERIAL',
      extra: { candidates: expect.any(Array) },
    });
    expect(businessWrites()).toHaveLength(0);
    expect(
      (await prepareModel({ specs: 'KTC-50 BF01', referenceMaterialKeyword: '100302001' })).data
        .name
    ).toBe('温度控制器');
  });

  test('an existing complete model is returned as a duplicate instead of creating another code', async () => {
    planMaterialClone({ newSpecs: 'KTC-50 BSD' });
    const result = await Agent.run({ userPrompt: '帮我加个编码 型号是KTC-50 BSD', request: actor });
    expect(result.toolResult).toMatchObject({
      success: false,
      code: 'MATERIAL_ALREADY_EXISTS',
      candidates: [{ code: '100302003' }],
    });
    expect(result.reply).toContain('100302003');
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(businessWrites()).toHaveLength(0);
  });

  test('explicit fields override reference defaults and category data remains server-derived', async () => {
    const preview = await prepareModel({
      specs: 'KTC-50 BF01',
      referenceMaterialKeyword: '100302001',
      name: '客户温度控制器',
      unitName: '米',
      code: 'BF-CUSTOM',
      safetyStock: 3,
    });
    const receipt = await confirm(preview);
    expect(receipt.toolResult.data).toMatchObject({
      code: 'BF-CUSTOM',
      name: '客户温度控制器',
      unit: '米',
      safetyStock: 3,
    });
    expect(
      database.prepare("SELECT unit_id,category_id FROM materials WHERE code='BF-CUSTOM'").get()
    ).toMatchObject({ unit_id: 2, category_id: 126 });
    await expect(
      prepareModel({ specs: 'NEW', name: '新物料', categoryId: 126 })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test('a model plan still requires fresh permissions and rejects a real denial before any business lookup', async () => {
    permissions.set(7, ['basedata:materials:view']);
    planMaterialClone({ newSpecs: 'KTC-50 BF01' });
    const result = await Agent.run({
      userPrompt: '帮我加个编码 型号是KTC-50 BF01',
      request: actor,
    });
    expect(result.toolResult).toMatchObject({ success: false, code: 'FORBIDDEN' });
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(pool.query).not.toHaveBeenCalled();
    expect(pool.execute).not.toHaveBeenCalled();
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(
      client.createChatCompletion.mock.calls[0][0].tools.map((tool) => tool.function.name)
    ).not.toContain('clone_material_and_bom');
    expect(businessWrites()).toHaveLength(0);
  });

  test('an initial standalone plan is routed to the real manufacturing BOM and preserves an explicit manager', async () => {
    client.createChatCompletion.mockResolvedValueOnce({
      content: '已创建编码',
      toolCalls: [
        {
          id: 'wrong-create',
          type: 'function',
          function: {
            name: 'create_material',
            arguments: JSON.stringify({ specs: 'KTC-50 BF01' }),
          },
        },
      ],
    });
    const previewResponse = await Agent.run({
      userPrompt: '新增物料 型号 KTC-50 BF01 负责人张三',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('clone_material_and_bom');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    const result = await confirm(previewResponse.toolResult);
    expect(result.toolResult).toMatchObject({
      success: true,
      executed: true,
      type: 'material_cloned',
      data: {
        newMaterial: { specs: 'KTC-50 BF01' },
        detailsCount: 3,
        bomCreated: true,
        approvalStatus: 'unapproved',
      },
    });
    expect(
      database
        .prepare('SELECT manager_id FROM materials WHERE code=?')
        .get(result.toolResult.data.newMaterial.code)
    ).toMatchObject({ manager_id: 7 });
    expect(
      client.createChatCompletion.mock.calls[0][0].tools.map((tool) => tool.function.name)
    ).toContain('create_material');
    expect((await Operations.get(result.toolResult.operationId, actor)).toolResult).toEqual(
      result.toolResult
    );
  });

  test('an explicit standalone archive request prepares a preview first and commits without copying a BOM on confirm', async () => {
    const before = businessSnapshot();
    client.createChatCompletion.mockResolvedValueOnce({
      content: '',
      toolCalls: [
        {
          id: 'standalone-create',
          type: 'function',
          function: {
            name: 'create_material',
            arguments: JSON.stringify({ specs: 'KTC-50 BF01' }),
          },
        },
      ],
    });
    const previewResponse = await Agent.run({
      userPrompt: '帮我只创建物料档案，型号是KTC-50 BF01，不复制BOM',
      request: actor,
    });
    expect(previewResponse.toolUsed).toBe('create_material');
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      type: 'mutation_preview',
      executed: false,
    });
    expect(businessSnapshot()).toEqual(before);
    expect(previewResponse.reply).toContain('确认执行');
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    const result = await confirm(previewResponse.toolResult);
    expect(result.toolResult).toMatchObject({
      success: true,
      type: 'material_created',
      executed: true,
      data: { code: '100302005', specs: 'KTC-50 BF01' },
    });
    expect(result.toolResult).not.toHaveProperty('confirmationToken');
    expect(businessSnapshot().bom_masters).toEqual(before.bom_masters);
    expect(businessSnapshot().bom_details).toEqual(before.bom_details);
  });

  test.each([true, false])(
    'model text cannot claim creation without a creation tool: permission %s',
    async (canCreate) => {
      if (!canCreate) permissions.set(7, ['basedata:materials:view']);
      client.createChatCompletion.mockResolvedValue({
        content: '已创建物料 KTC-50 BF01，编码100302005。',
        toolCalls: [],
      });
      const response = await Agent.run({
        userPrompt: '新增物料 型号 KTC-50 BF01 负责人张三',
        request: actor,
      });
      expect(response.reply).not.toMatch(/已创建|100302005/);
      expect(response.reply).toContain(
        canCreate ? '尚未完成新增操作' : '没有该新增操作所需的业务权限'
      );
      expect(response.toolUsed).toBeNull();
      expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
      expect(pool.getConnection).not.toHaveBeenCalled();
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test.each([
    [
      {
        id: 'create',
        type: 'function',
        function: { name: 'clone_material_and_bom', arguments: '{"newSpecs":"KTC-50 BF01"}' },
      },
    ],
    [null],
  ])(
    'a read-first request creates one durable BOM draft after model planning or bounded recovery: %p',
    async (write) => {
      const lookup = {
        id: 'read',
        type: 'function',
        function: { name: 'query_materials', arguments: '{"keyword":"KTC-50"}' },
      };
      client.createChatCompletion
        .mockResolvedValueOnce({ content: '', toolCalls: [lookup] })
        .mockResolvedValueOnce({
          content: '已创建物料 KTC-50 BF01，编码100302005。当前账号只能查询。',
          toolCalls: write ? [write] : [],
        });
      const realExecute = Agent.executeTool.bind(Agent);
      const adapter = jest.spyOn(Agent, 'executeTool').mockImplementation((name, args, request) =>
        name === 'query_materials'
          ? Promise.resolve({
              success: true,
              data: [{ code: '100302001', name: '温度控制器', specs: 'KTC-50' }],
            })
          : realExecute(name, args, request)
      );
      try {
        const response = await Agent.run({
          userPrompt: '创建物料，帮我核对KTC-50的基础资料，再为KTC-50 BF01生成编码',
          request: actor,
        });
        expect(response.toolUsed).toBe('query_materials, clone_material_and_bom');
        const preview = response.toolResult[1].result;
        expect(preview).toMatchObject({
          type: 'mutation_preview',
          executed: false,
          data: {
            newMaterial: { specs: 'KTC-50 BF01' },
            approvalStatus: 'unapproved',
          },
        });
        expect(businessWrites()).toHaveLength(0);
        const confirmed = await confirm(preview);
        const receipt = confirmed.toolResult;
        expect(receipt).toMatchObject({
          type: 'material_cloned',
          executed: true,
          data: {
            newMaterial: { specs: 'KTC-50 BF01' },
            bomCloned: true,
            approvalStatus: 'unapproved',
          },
        });
        expect(receipt).not.toHaveProperty('confirmationToken');
        expect(response.reply).not.toMatch(/尚未完成|只能查询/);
        expect(businessWrites().some(({ sql }) => /INSERT INTO bom_details/i.test(sql))).toBe(true);
        expect(
          businessWrites().filter(({ sql }) => /INSERT INTO materials\b/i.test(sql))
        ).toHaveLength(1);
        expect((await Operations.get(receipt.operationId, actor)).toolResult).toEqual(receipt);
        expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
        const [initial, continuation] = client.createChatCompletion.mock.calls.map(
          ([options]) => options
        );
        const offered = continuation.tools.map((tool) => tool.function.name);
        expect(offered).toEqual(
          expect.arrayContaining(['clone_material_and_bom', 'create_material', 'query_materials'])
        );
        expect(offered).not.toContain('create_purchase_requisition');
        expect(continuation.deadline).toBe(initial.deadline);
        expect(continuation.signal).toBe(initial.signal);
      } finally {
        adapter.mockRestore();
      }
    }
  );

  test('query-only planning creates the bare DH 0M model from the real cable-free reference in one transaction', async () => {
    database.exec(`
      INSERT INTO categories VALUES (15,NULL,'自制脚踏开关','1052',1,1,NULL),(152,15,'HRF-HD6','105224',2,1,NULL);
      INSERT INTO materials (id,code,name,specs,unit_id,category_id,product_category_id,material_source_id,location_id,status)
        VALUES (50,'105224236','脚踏开关','HRF-HD6P2YBW',1,152,15,2,3,1),
               (51,'105224336','脚踏开关','HRF-HD6P2YBW-RW-0M',1,152,15,2,3,1);
      UPDATE materials SET code='3006001090',name='黑色橡胶电缆线',specs='HRF-HD62YB 五芯线' WHERE id=302;
      INSERT INTO materials(id,code,name,specs,unit_id,status) VALUES
        (305,'3006001083','开关盒黑色电线','HRF-M5 0.5平方 环保',2,1),
        (306,'3006001084','开关盒白色电线','HRF-M5 0.5平方 环保',2,1),
        (307,'3999002005','灰色电缆锁头','PG13.5A',1,1);
      INSERT INTO bom_masters (id,product_id,version,status,approved_by)
        VALUES (90,50,'V1.0',1,'审核员'),(91,51,'V1.0',1,'审核员');
      INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES (600,90,301,6,2,1,1,0),(601,90,302,2.2,1,2,2,600),
               (602,91,301,6,2,1,1,0),(603,91,303,1,1,1,1,0),
               (604,91,307,1,1,1,1,0),(605,91,305,0.8,1,2,1,0),(606,91,306,0.8,1,2,1,0),
               (607,90,305,0.5,1,2,1,0),(608,90,306,0.5,1,2,1,0),(609,90,307,1,1,1,1,0);
    `);
    const specs = 'HRF-HD6P2YBW-RW-0M DH';
    const sourceLines = database
      .prepare('SELECT * FROM bom_details WHERE bom_id IN (90,91) ORDER BY id')
      .all();
    const query = (keyword, id) => ({
      id,
      type: 'function',
      function: { name: 'query_materials', arguments: JSON.stringify({ keyword }) },
    });
    client.createChatCompletion
      .mockResolvedValueOnce({ content: '', toolCalls: [query(specs, 'missing-target')] })
      .mockResolvedValueOnce({ content: '', toolCalls: [query('HRF-HD6P2YBW', 'real-references')] })
      .mockResolvedValueOnce({ content: '查到两条同系列物料。', toolCalls: [] });
    const realExecute = Agent.executeTool.bind(Agent);
    const adapter = jest.spyOn(Agent, 'executeTool').mockImplementation((name, args, req) => {
      if (name !== 'query_materials') return realExecute(name, args, req);
      const data = database
        .prepare('SELECT code,name,specs FROM materials WHERE specs LIKE ? ORDER BY id')
        .all(`%${args.keyword}%`);
      return Promise.resolve({
        success: true,
        data,
        pagination: { total: data.length, page: 1, pageSize: 8 },
      });
    });
    try {
      const response = await Agent.run({
        userPrompt: `帮我加个编码 ${specs}&#x20;`,
        request: actor,
      });
      const preview = response.toolResult.at(-1).result;
      expect(preview).toMatchObject({
        type: 'mutation_preview',
        executed: false,
      });
      expect(businessWrites()).toHaveLength(0);
      const confirmed = await confirm(preview);
      const receipt = confirmed.toolResult;
      expect(receipt).toMatchObject({
        executed: true,
        data: {
          newMaterial: { code: '105224337', specs },
          referenceMother: { code: '105224336', specs: 'HRF-HD6P2YBW-RW-0M', autoMatched: true },
          bomCloned: true,
          approvalStatus: 'unapproved',
        },
      });
      expect(response.toolResult[0].result.data).toHaveLength(0);
      expect(response.toolResult[1].result.data).toHaveLength(2);
      const created = database.prepare("SELECT * FROM materials WHERE code='105224337'").get();
      expect(created.specs).toBe(specs);
      const details = database
        .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
        .all(receipt.data.bomId);
      expect(details).toHaveLength(5);
      expect(details.map((line) => line.material_id)).toEqual([301, 303, 307, 305, 306]);
      expect(
        details.filter((line) => [305, 306].includes(line.material_id)).map((line) => line.quantity)
      ).toEqual([0.8, 0.8]);
      expect(details.find((line) => line.material_id === 307).quantity).toBe(1);
      expect(
        database.prepare('SELECT * FROM bom_details WHERE bom_id IN (90,91) ORDER BY id').all()
      ).toEqual(sourceLines);
      expect(
        businessWrites().filter(({ sql }) => /INSERT INTO materials\b/i.test(sql))
      ).toHaveLength(1);
      expect((await Operations.get(receipt.operationId, actor)).toolResult).toEqual(receipt);
      expect(response.reply).toContain('105224336');
      expect(confirmed.reply).toContain('105224337');
      expect(response.reply).not.toMatch(/查到.*条|尚未完成|请重试|已审核/);
    } finally {
      adapter.mockRestore();
    }
  });
});

describe('automatic Agent execution with durable operation recovery', () => {
  beforeEach(seedMaterialReference);

  test('an automatic writer awaits its history checkpoint on the preparation connection before committing', async () => {
    let allowCheckpoint;
    let checkpointStarted;
    const gate = new Promise((resolve) => {
      allowCheckpoint = resolve;
    });
    const started = new Promise((resolve) => {
      checkpointStarted = resolve;
    });
    const notify = jest.fn(async (operation, connection) => {
      expect(connection.active).toBe(true);
      expect(storedOperation(operation.operationId).status).toBe('pending');
      checkpointStarted();
      await gate;
    });
    const before = businessSnapshot();
    const executing = Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF06' },
      {
        ...actor,
        onMutationPrepared: notify,
      }
    );
    await started;
    expect(connections).toHaveLength(1);
    expect(connections[0].commit).not.toHaveBeenCalled();
    expect(businessSnapshot()).toEqual(before);
    allowCheckpoint();
    const receipt = await executing;
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toBe(connections[0]);
    expect(receipt).toMatchObject({
      success: true,
      executed: true,
      data: { approvalStatus: 'unapproved' },
    });
  });

  test('a rejected automatic history checkpoint rolls back its operation identity and leaves business data untouched', async () => {
    const before = businessSnapshot();
    const notify = jest.fn(async () => {
      throw Object.assign(new Error('history was cleared before preparing the write'), {
        statusCode: 409,
        code: 'AI_HISTORY_CLEARED',
      });
    });
    await expect(
      Operations.execute(
        'clone_material_and_bom',
        { newSpecs: 'KTC-50 BF06' },
        {
          ...actor,
          onMutationPrepared: notify,
        }
      )
    ).rejects.toMatchObject({ code: 'AI_HISTORY_CLEARED', transactionCommitted: false });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(connections[0].rollback).toHaveBeenCalledTimes(1);
    expect(connections[0].commit).not.toHaveBeenCalled();
    expect(businessSnapshot()).toEqual(before);
    expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(0);
    expect(database.prepare('SELECT COUNT(*) AS count FROM test_ai_audit').get().count).toBe(0);
  });

  test('a model-driven clone saves a preview in chat history without credentials and reconciles the committed receipt after confirmation', async () => {
    database.exec(`
      CREATE TABLE ai_chat_timelines (user_id INTEGER PRIMARY KEY, generation INTEGER NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE ai_chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER,
        generation INTEGER, role TEXT, client_message_id TEXT, request_hash TEXT, request_state TEXT,
        content TEXT, payload_json TEXT, operation_ids_json TEXT, authorization_hash TEXT,
        business_result INTEGER DEFAULT 0, failed INTEGER DEFAULT 0, source_hash TEXT,
        source_message_hash TEXT, client_time TEXT, created_at TEXT, updated_at TEXT,
        UNIQUE(user_id,client_message_id,role));
    `);
    PermissionService.getUserRolePermissions.mockImplementation(
      async (id) => permissions.get(Number(id)) || []
    );
    DataScopeService.loadUserDataScope.mockImplementation(async (id) => ({
      ...scopes.get(Number(id)),
    }));
    client.createChatCompletion.mockResolvedValueOnce({
      content: '',
      model: 'configured-test-model',
      provider: 'openai',
      toolCalls: [
        {
          id: 'model-checkpoint-clone',
          type: 'function',
          function: {
            name: 'clone_material_and_bom',
            arguments: JSON.stringify({ newSpecs: 'KTC-50 BF06' }),
          },
        },
      ],
    });
    const before = businessSnapshot();
    const input = {
      message: '帮我加个编码 型号是KTC-50 BF06',
      clientMessageId: '77777777-7777-4777-8777-000000000006',
    };
    const chatResponse = await History.chat(input, actor);
    expect(chatResponse.toolResult).toMatchObject({
      success: true,
      type: 'mutation_preview',
      executed: false,
    });
    expect(chatResponse.toolResult.confirmationToken).toMatch(/^[a-f0-9]{64}$/);
    expect(businessSnapshot()).toEqual(before);

    const operation = database.prepare('SELECT * FROM ai_operations').get();
    expect(operation.status).toBe('pending');
    const savedAssistant = database
      .prepare("SELECT * FROM ai_chat_messages WHERE role='assistant'")
      .get();
    expect(JSON.parse(savedAssistant.operation_ids_json)).toEqual([operation.id]);
    expect(savedAssistant.payload_json).not.toContain(operation.confirmation_token);

    const confirmed = await confirm(chatResponse.toolResult);
    expect(confirmed.toolResult).toMatchObject({
      success: true,
      executed: true,
      data: {
        newMaterial: { code: '100302005', specs: 'KTC-50 BF06' },
        approvalStatus: 'unapproved',
        detailsCount: 3,
      },
    });
    const restored = await History.get(actor);
    expect(restored.messages[1].toolResult).toMatchObject({
      success: true,
      executed: true,
      operationId: operation.id,
      data: { newMaterial: { code: '100302005', specs: 'KTC-50 BF06' } },
    });
    const businessAfter = businessSnapshot();
    const replay = await History.chat(input, actor);
    expect(replay.historyMessages.map((row) => row.id)).toEqual(
      restored.messages.map((row) => row.id)
    );
    expect(businessSnapshot()).toEqual(businessAfter);
    expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(1);
  });

  test.each(Object.keys(argsByTool))(
    '%s executes once without returning a confirmation credential',
    async (tool) => {
      const result = await Operations.execute(tool, argsByTool[tool], actor);
      expect(result).toMatchObject({
        success: true,
        executed: true,
        operationId: expect.any(String),
      });
      expect(result).not.toHaveProperty('confirmationToken');
      expect(result).not.toHaveProperty('expiresAt');
      const record = storedOperation(result.operationId);
      expect(record.status).toBe('completed');
      expect(JSON.parse(record.preview_json).executionMode).toBe('automatic');
      expect(auditRows(result.operationId).map((row) => row.outcome)).toEqual([
        'prepared_automatic',
        'committed',
      ]);
      const after = businessSnapshot();
      expect((await Operations.get(result.operationId, actor)).toolResult).toEqual(result);
      expect(
        (await Operations.confirm(result.operationId, record.confirmation_token, actor)).toolResult
      ).toEqual(result);
      expect(businessSnapshot()).toEqual(after);
    }
  );

  test('different new models execute concurrently with distinct codes and complete draft BOMs', async () => {
    const results = await Promise.all([
      Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor),
      Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF02' }, actor),
    ]);
    expect(results.map((result) => result.data.newMaterial.code)).toEqual([
      '100302005',
      '100302006',
    ]);
    for (const result of results) {
      expect(result.data).toMatchObject({ detailsCount: 3, approvalStatus: 'unapproved' });
      expect(
        database.prepare('SELECT approved_by FROM bom_masters WHERE id=?').get(result.data.bomId)
          .approved_by
      ).toBeNull();
    }
  });

  test('concurrent automatic requests for the same model create only one material and BOM', async () => {
    const results = await Promise.allSettled([
      Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor),
      Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected').reason).toMatchObject({
      code: 'OPERATION_TARGET_CHANGED',
      transactionCommitted: false,
    });
    const rows = database.prepare("SELECT id FROM materials WHERE specs='KTC-50 BF01'").all();
    expect(rows).toHaveLength(1);
    expect(
      database
        .prepare('SELECT COUNT(*) AS count FROM bom_masters WHERE product_id=?')
        .get(rows[0].id).count
    ).toBe(1);
  });

  test('BF06 preserves inherited zero-quantity rows and tree links in an unapproved BOM draft', async () => {
    database.exec('UPDATE bom_details SET quantity=0 WHERE id IN (504,505)');
    const sourceLines = database
      .prepare('SELECT * FROM bom_details WHERE bom_id=89 ORDER BY id')
      .all();
    planMaterialClone({ newSpecs: 'KTC-50 BF06' });
    const previewResponse = await Agent.run({
      userPrompt: '帮我加个编码 型号是KTC-50 BF06',
      request: actor,
    });
    expect(previewResponse.toolResult).toMatchObject({
      success: true,
      executed: false,
      type: 'mutation_preview',
    });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    const response = await confirm(previewResponse.toolResult);
    expect(response.toolResult).toMatchObject({
      success: true,
      executed: true,
      data: {
        newMaterial: { code: '100302005', specs: 'KTC-50 BF06' },
        bomCloned: true,
        detailsCount: 3,
        approvalStatus: 'unapproved',
      },
    });
    const bom = database
      .prepare('SELECT * FROM bom_masters WHERE id=?')
      .get(response.toolResult.data.bomId);
    expect(bom).toMatchObject({ approved_by: null, approved_at: null });
    const lines = database
      .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
      .all(bom.id);
    expect(lines).toHaveLength(3);
    const parent = lines.find((line) => line.material_id === 301);
    expect(parent).toMatchObject({ quantity: 0, base_quantity: 2 });
    expect(lines.find((line) => line.material_id === 302)).toMatchObject({
      quantity: 0,
      base_quantity: 2,
      parent_id: parent.id,
      level: 2,
    });
    expect(database.prepare('SELECT * FROM bom_details WHERE bom_id=89 ORDER BY id').all()).toEqual(
      sourceLines
    );
    expect(response.reply).toContain('2 条零用量明细');
  });

  test('BF06 preserves a referenced BOM with inherited zero-quantity components', async () => {
    database.exec(`
      INSERT INTO bom_masters (id,product_id,version,status,approved_by) VALUES (94,301,'SUB-V1',1,'审核员');
      INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES (508,94,303,0,1,1,1,0);
      UPDATE bom_details SET has_sub_bom=1,ref_bom_id=94 WHERE id=504;
    `);
    const result = await Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF06' },
      actor
    );
    expect(result).toMatchObject({
      success: true,
      data: { detailsCount: 3, approvalStatus: 'unapproved' },
    });
    expect(
      database
        .prepare(
          'SELECT has_sub_bom,ref_bom_id FROM bom_details WHERE bom_id=? AND material_id=301'
        )
        .get(result.data.bomId)
    ).toMatchObject({ has_sub_bom: 1, ref_bom_id: 94 });
    expect(database.prepare('SELECT quantity FROM bom_details WHERE id=508').get().quantity).toBe(
      0
    );
    expect(result.message).toContain('1 条零用量明细');
  });

  test.each([null, '', 'bad-quantity', -1, 100000000000])(
    'BF06 rejects malformed inherited quantities %p without creating a material or BOM',
    async (quantity) => {
      database.prepare('UPDATE bom_details SET quantity=? WHERE id=504').run(quantity);
      const before = businessSnapshot();
      planMaterialClone({ newSpecs: 'KTC-50 BF06' });
      const response = await Agent.run({
        userPrompt: '帮我加个编码 型号是KTC-50 BF06',
        request: actor,
      });
      expect(response.toolResult).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
      expect(response.reply).toContain('PART');
      expect(businessSnapshot()).toEqual(before);
      expect(businessWrites()).toHaveLength(0);
      expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        'AI 业务工具执行失败',
        expect.objectContaining({
          tool: 'clone_material_and_bom',
          reason: expect.stringContaining('PART'),
          newSpecs: 'KTC-50 BF06',
        })
      );
    }
  );

  test('a legacy zero wire quantity can be replaced with an explicitly requested positive quantity', async () => {
    database.exec('UPDATE bom_details SET quantity=0 WHERE id=505');
    const result = await Operations.execute(
      'clone_material_and_bom',
      {
        newSpecs: 'KTC-50 BF06',
        sourceProductKeyword: '100302001',
        customMaterialKeyword: 'WIRE',
        customQuantity: 4,
      },
      actor
    );
    expect(result).toMatchObject({
      success: true,
      data: { adjustments: [{ oldQty: 0, newQty: 4, unit: '米' }] },
    });
    expect(
      database
        .prepare(
          'SELECT quantity,base_quantity FROM bom_details WHERE bom_id=? AND material_id=302'
        )
        .get(result.data.bomId)
    ).toMatchObject({ quantity: 8, base_quantity: 2 });
    expect(database.prepare('SELECT quantity FROM bom_details WHERE id=505').get().quantity).toBe(
      0
    );
  });

  test('clients cannot enable inherited-zero compatibility through tool arguments', async () => {
    const response = await Agent.executeTool(
      'clone_material_and_bom',
      {
        newSpecs: 'KTC-50 BF06',
        allowZeroQuantity: true,
      },
      actor
    );
    expect(response).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(businessWrites()).toHaveLength(0);
  });

  test.each([
    [
      'replace_bom_material',
      { oldMaterialKeyword: 'SPRING', newMaterialKeyword: 'EXTRA' },
      '把 KTC-50 BF06 的BOM里 SPRING 换成 EXTRA',
      3,
    ],
    [
      'add_bom_material',
      { materialKeyword: 'EXTRA', quantity: 2 },
      '给 KTC-50 BF06 的BOM加两个 EXTRA',
      4,
    ],
    [
      'update_bom_material_quantity',
      { materialKeyword: 'SPRING', newQuantity: 2 },
      '把 KTC-50 BF06 的BOM里 SPRING 用量改为2',
      3,
    ],
    ['delete_bom_material', { materialKeyword: 'SPRING' }, '删除 KTC-50 BF06 的BOM里 SPRING', 2],
    [
      'update_bom_material_quantity',
      { materialKeyword: 'SPRING', newQuantity: 0 },
      '把 KTC-50 BF06 的BOM里 SPRING 用量改为0',
      2,
    ],
    [
      'replace_bom_material',
      { oldMaterialKeyword: 'PART', newMaterialKeyword: 'EXTRA' },
      '把 KTC-50 BF06 的BOM里 PART 换成 EXTRA',
      2,
    ],
  ])(
    'clone BF06 then use language to execute %s while retaining inherited zero rows',
    async (tool, change, prompt, count) => {
      database.exec('UPDATE bom_details SET quantity=0 WHERE id IN (504,505)');
      planMaterialClone({ newSpecs: 'KTC-50 BF06' });
      const clonePreview = await Agent.run({
        userPrompt: '帮我加个编码 型号是KTC-50 BF06',
        request: actor,
      });
      expect(clonePreview.toolResult).toMatchObject({
        success: true,
        type: 'mutation_preview',
        executed: false,
      });
      expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
      const cloned = await confirm(clonePreview.toolResult);
      const code = cloned.toolResult.data.newMaterial.code;
      expect(code).toBe('100302005');
      client.createChatCompletion.mockResolvedValueOnce({
        content: '',
        toolCalls: [
          {
            id: 'bom-language-edit',
            type: 'function',
            function: {
              name: tool,
              arguments: JSON.stringify({ productKeyword: code, ...change }),
            },
          },
        ],
      });
      const editPreview = await Agent.run({
        userPrompt: prompt,
        history: [
          { role: 'user', content: '帮我加个编码 型号是KTC-50 BF06' },
          { role: 'assistant', content: cloned.reply },
        ],
        request: actor,
      });
      expect(editPreview.toolResult).toMatchObject({
        success: true,
        type: 'mutation_preview',
        executed: false,
      });
      const response = await confirm(editPreview.toolResult);
      expect(response.toolResult).toMatchObject({
        success: true,
        executed: true,
        data: { approvalStatus: 'unapproved' },
      });
      const bomId = response.toolResult.data.bomId;
      const lines = database
        .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
        .all(bomId);
      expect(lines).toHaveLength(count);
      expect(lines.filter((line) => line.quantity === 0)).toHaveLength(
        change.oldMaterialKeyword === 'PART' ? 1 : 2
      );
      expect(
        database.prepare('SELECT approved_by,approved_at FROM bom_masters WHERE id=?').get(bomId)
      ).toMatchObject({ approved_by: null, approved_at: null });
      expect(database.prepare('SELECT quantity FROM bom_details WHERE id=504').get().quantity).toBe(
        0
      );
      expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
    }
  );

  test('editing an approved BOM retains old zero rows only in the new unapproved revision', async () => {
    database.exec('UPDATE bom_details SET quantity=0 WHERE id IN (504,505)');
    const result = await Operations.execute(
      'replace_bom_material',
      {
        productKeyword: '100302001',
        oldMaterialKeyword: 'SPRING',
        newMaterialKeyword: 'EXTRA',
      },
      actor
    );
    expect(result).toMatchObject({
      success: true,
      data: { approvalStatus: 'unapproved', draftDerived: true },
    });
    expect(
      database.prepare('SELECT status,approved_by FROM bom_masters WHERE id=89').get()
    ).toMatchObject({ status: 2, approved_by: '审核员' });
    expect(
      database
        .prepare('SELECT approved_by,approved_at FROM bom_masters WHERE id=?')
        .get(result.data.bomId)
    ).toMatchObject({ approved_by: null, approved_at: null });
    expect(
      database
        .prepare('SELECT * FROM bom_details WHERE bom_id=?')
        .all(result.data.bomId)
        .filter((line) => line.quantity === 0)
    ).toHaveLength(2);
  });

  test('the internal BOM mutation callback cannot turn a positive row into a new zero row', async () => {
    database.exec('UPDATE bom_details SET quantity=0 WHERE id=504');
    const cloned = await Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF06' },
      actor
    );
    const before = businessSnapshot();
    await expect(
      bomService.mutateBom(cloned.data.bomId, '张三', (details) => {
        details.find((line) => line.material_id === 303).quantity = 0;
        return details;
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('正数') });
    expect(businessSnapshot()).toEqual(before);
  });

  test('ordinary BOM creation still rejects zero quantities and rolls back the whole draft', async () => {
    const before = businessSnapshot();
    await expect(
      bomService.createBom(
        {
          product_id: 19,
          version: 'V9.9',
          status: 1,
          created_by: '张三',
          updated_by: '张三',
        },
        [{ material_id: 303, quantity: 0, base_quantity: 1, unit_id: 1 }]
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('正数') });
    expect(businessSnapshot()).toEqual(before);
  });

  test('automatic clone respects explicit mother, code, name and per-unit wire quantity', async () => {
    const result = await Operations.execute(
      'clone_material_and_bom',
      {
        newSpecs: 'KTC-50 BF01 5M',
        sourceProductKeyword: '100302001',
        newCode: 'BF01-CUSTOM',
        newName: '客户温度控制器',
        customMaterialKeyword: 'WIRE',
        customQuantity: 4,
      },
      actor
    );
    expect(result.data).toMatchObject({
      newMaterial: { code: 'BF01-CUSTOM', name: '客户温度控制器', specs: 'KTC-50 BF01 5M' },
      referenceMother: { code: '100302001', autoMatched: false },
      adjustments: [{ oldQty: 3, newQty: 4, unit: '米' }],
    });
    expect(
      database
        .prepare(
          'SELECT quantity,base_quantity FROM bom_details WHERE bom_id=? AND material_id=302'
        )
        .get(result.data.bomId)
    ).toMatchObject({ quantity: 8, base_quantity: 2 });
  });

  test('automatic line-length inference preserves BOM base quantities and tree links', async () => {
    const result = await Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF01 5M' },
      actor
    );
    const parent = database
      .prepare('SELECT id FROM bom_details WHERE bom_id=? AND material_id=301')
      .get(result.data.bomId);
    expect(
      database
        .prepare(
          'SELECT quantity,base_quantity,parent_id FROM bom_details WHERE bom_id=? AND material_id=302'
        )
        .get(result.data.bomId)
    ).toMatchObject({ quantity: 10, base_quantity: 2, parent_id: parent.id });
    expect(result.data.adjustments).toMatchObject([{ oldQty: 3, newQty: 5 }]);
  });

  test('a newer draft never replaces the approved mother BOM between automatic preparation and execution', async () => {
    database.exec(`
      INSERT INTO bom_masters (id,product_id,version,status) VALUES (92,19,'V1.1',1);
      INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES (507,92,303,99,1,1,1,0);
    `);
    const result = await Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF01' },
      actor
    );
    const record = storedOperation(result.operationId);
    expect(JSON.parse(record.snapshot_json).bom.id).toBe(89);
    expect(result.data).toMatchObject({ version: 'V1.0', detailsCount: 3 });
    expect(
      database
        .prepare('SELECT quantity FROM bom_details WHERE bom_id=? AND material_id=303')
        .get(result.data.bomId).quantity
    ).toBe(1);
  });

  test('soft-deleted codes remain reserved in automatic clones', async () => {
    database.exec(
      "INSERT INTO materials (code,name,specs,status,deleted_at) VALUES ('100302005','旧记录','OLD',0,'2026-11-01')"
    );
    const result = await Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF01' },
      actor
    );
    expect(result.data.newMaterial.code).toBe('100302006');
  });

  test('automatic mother ambiguity never writes business data', async () => {
    database.exec(`
      INSERT INTO materials (id,code,name,specs,unit_id,category_id,product_category_id,material_source_id,location_id,status)
        SELECT 25,'OTHER-KTC',name,specs,unit_id,category_id,product_category_id,material_source_id,location_id,status
        FROM materials WHERE id=19;
      INSERT INTO bom_masters (id,product_id,version,status,approved_by) VALUES (93,25,'V1.0',1,'审核员');
      INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES (507,93,301,6,2,1,1,0),(508,93,302,6,2,2,2,507),(509,93,303,1,1,1,1,0);
    `);
    const before = businessSnapshot();
    await expect(
      Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor)
    ).rejects.toMatchObject({ code: 'AMBIGUOUS_MATERIAL', transactionCommitted: false });
    expect(businessSnapshot()).toEqual(before);
    expect(businessWrites()).toHaveLength(0);
  });

  test('an unavailable warehouse reference is not used by automatic mother selection', async () => {
    scopes.set(7, { ...selfScope(7), type: 5, locationIds: [999] });
    await expect(
      Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor)
    ).rejects.toMatchObject({ code: 'CLONE_REFERENCE_REQUIRED', transactionCommitted: false });
    expect(businessWrites()).toHaveLength(0);
  });

  test('recovery which acquires the lock first terminalizes an unexecuted automatic operation before its worker can run', async () => {
    let operationId, resume, notifyPrepared;
    const gate = new Promise((resolve) => {
      resume = resolve;
    });
    const prepared = new Promise((resolve) => {
      notifyPrepared = resolve;
    });
    const realConfirm = Operations.confirm.bind(Operations);
    const delayedConfirm = jest
      .spyOn(Operations, 'confirm')
      .mockImplementationOnce(async (...args) => {
        await gate;
        return realConfirm(...args);
      });
    const work = Operations.execute(
      'update_bom_material_quantity',
      argsByTool.update_bom_material_quantity,
      {
        ...actor,
        onMutationPrepared: (operation) => {
          operationId = operation.operationId;
          notifyPrepared();
        },
      }
    );
    try {
      await prepared;
      const recovery = await Operations.get(operationId, actor);
      expect(recovery.toolResult).toMatchObject({
        type: 'operation_not_executed',
        code: 'OPERATION_NOT_EXECUTED',
        operationId,
        executed: false,
        transactionCommitted: false,
        requiresUserAction: false,
      });
      expect(storedOperation(operationId).status).toBe('completed');
      resume();
      expect(await work).toEqual(recovery.toolResult);
      expect(await Operations.get(operationId, actor)).toEqual(recovery);
      expect(businessWrites()).toHaveLength(0);
      expect(auditRows(operationId).map((row) => row.outcome)).toEqual([
        'prepared_automatic',
        'not_executed',
      ]);
    } finally {
      resume();
      await work;
      delayedConfirm.mockRestore();
    }
  });

  test('recovery waits for an in-flight writer and receives its committed receipt', async () => {
    let operationId, resume, notifyWriter;
    const gate = new Promise((resolve) => {
      resume = resolve;
    });
    const writing = new Promise((resolve) => {
      notifyWriter = resolve;
    });
    pool.getConnection.mockImplementation(async () => {
      const connection = newConnection();
      connection.execute.mockImplementation(async (sql, parameters) => {
        if (/UPDATE ai_operations SET status/i.test(sql)) {
          notifyWriter();
          await gate;
        }
        return executeSql(sql, parameters, connection.id);
      });
      return connection;
    });
    const work = Operations.execute(
      'create_purchase_requisition',
      argsByTool.create_purchase_requisition,
      {
        ...actor,
        onMutationPrepared: (operation) => {
          operationId = operation.operationId;
        },
      }
    );
    await writing;
    let returned = false;
    const recovery = Operations.get(operationId, actor).then((result) => {
      returned = true;
      return result;
    });
    await Promise.resolve();
    expect(returned).toBe(false);
    resume();
    const result = await work;
    expect((await recovery).toolResult).toEqual(result);
    expect(result).toMatchObject({ success: true, executed: true });
    expect(
      businessWrites().filter(({ sql }) => /INSERT INTO purchase_requisitions\b/i.test(sql))
    ).toHaveLength(1);
  });

  test('a cancelled prepared automatic operation keeps its ID and writes no business data', async () => {
    const controller = new AbortController();
    const cancellation = Object.assign(new Error('已取消'), { code: 'ABORT_ERR' });
    let operationId;
    await expect(
      Operations.execute(
        'clone_material_and_bom',
        { newSpecs: 'KTC-50 BF01' },
        {
          ...actor,
          signal: controller.signal,
          onMutationPrepared: (operation) => {
            operationId = operation.operationId;
            controller.abort(cancellation);
          },
        }
      )
    ).rejects.toMatchObject({
      code: 'ABORT_ERR',
      transactionCommitted: false,
      operationId: expect.any(String),
    });
    expect((await Operations.get(operationId, actor)).toolResult).toMatchObject({
      executed: false,
      transactionCommitted: false,
    });
    expect(businessWrites()).toHaveLength(0);
  });

  test('the automatic operation ID is available while its preparation commit acknowledgement is stalled', async () => {
    const controller = new AbortController();
    let operationId, resume, notifyPrepared;
    const gate = new Promise((resolve) => {
      resume = resolve;
    });
    const prepared = new Promise((resolve) => {
      notifyPrepared = resolve;
    });
    pool.getConnection.mockImplementation(async () => {
      const connection = newConnection();
      if (connection.id === 1) {
        const realCommit = connection.commit.getMockImplementation();
        connection.commit.mockImplementation(async () => {
          await gate;
          return realCommit();
        });
      }
      return connection;
    });
    const observed = Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF01' },
      {
        ...actor,
        signal: controller.signal,
        onMutationPrepared: (operation) => {
          operationId = operation.operationId;
          notifyPrepared();
        },
      }
    ).catch((error) => error);
    await prepared;
    expect(operationId).toMatch(/^[a-f0-9-]{36}$/);
    expect(connections[0].active).toBe(true);
    controller.abort(Object.freeze(new Error('cancelled')));
    resume();
    expect(await observed).toMatchObject({
      code: 'ABORT_ERR',
      operationId,
      transactionCommitted: false,
    });
    expect((await Operations.get(operationId, actor)).toolResult.code).toBe(
      'OPERATION_NOT_EXECUTED'
    );
    expect(businessWrites()).toHaveLength(0);
  });

  test('cancellation before commit rolls back the material, full BOM and success receipt together', async () => {
    const controller = new AbortController();
    const cancellation = Object.assign(new Error('已取消'), { code: 'ABORT_ERR' });
    const before = businessSnapshot();
    let operationId;
    faults.query = (sql) => {
      if (/UPDATE ai_operations SET status/i.test(sql)) controller.abort(cancellation);
      return null;
    };
    await expect(
      Operations.execute(
        'clone_material_and_bom',
        { newSpecs: 'KTC-50 BF01' },
        {
          ...actor,
          signal: controller.signal,
          onMutationPrepared: (operation) => {
            operationId = operation.operationId;
          },
        }
      )
    ).rejects.toMatchObject({ code: 'ABORT_ERR', transactionCommitted: false });
    expect(businessSnapshot()).toEqual(before);
    expect(storedOperation(operationId).response_json).toBeNull();
    faults.query = null;
    expect((await Operations.get(operationId, actor)).toolResult.code).toBe(
      'OPERATION_NOT_EXECUTED'
    );
  });

  test('lost automatic business commit acknowledgement recovers success under the original ID', async () => {
    faults.query = (sql) => {
      if (/UPDATE ai_operations SET status/i.test(sql)) faults.commitResponseLost = true;
      return null;
    };
    let failure;
    try {
      await Operations.execute('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      code: 'ECONNRESET',
      transactionCommitted: null,
      operationId: expect.any(String),
    });
    faults.query = null;
    const recovery = await Operations.get(failure.operationId, actor);
    expect(recovery.toolResult).toMatchObject({
      success: true,
      executed: true,
      data: { newMaterial: { code: '100302005' }, detailsCount: 3 },
    });
    const after = businessSnapshot();
    const token = storedOperation(failure.operationId).confirmation_token;
    expect(await Operations.confirm(failure.operationId, token, actor)).toEqual(recovery);
    expect(businessSnapshot()).toEqual(after);
  });

  test('a lost acknowledgement while finalizing an unexecuted operation stays recoverable', async () => {
    const prepared = await Operations.prepare(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF01' },
      actor,
      { automatic: true }
    );
    faults.commitResponseLost = true;
    await expect(Operations.get(prepared.operationId, actor)).rejects.toMatchObject({
      code: 'ECONNRESET',
      operationId: prepared.operationId,
      transactionCommitted: null,
    });
    const recovered = await Operations.get(prepared.operationId, actor);
    expect(recovered.toolResult).toMatchObject({
      code: 'OPERATION_NOT_EXECUTED',
      executed: false,
      transactionCommitted: false,
    });
    expect(
      await Operations.confirm(prepared.operationId, prepared.confirmationToken, actor)
    ).toEqual(recovered);
    expect(businessWrites()).toHaveLength(0);
  });

  test('clone and standalone creation both acquire the shared namespace before locking references', async () => {
    await Operations.prepare('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, actor);
    await prepareModel({ specs: 'KTC-50 BF02' });
    for (const connection of connections) {
      const queries = connection.query.mock.calls.map(([sql]) => sql);
      const namespace = queries.findIndex((sql) => /FROM coding_rules/.test(sql));
      const reference = queries.findIndex(
        (sql) => /FROM materials/.test(sql) && /FOR UPDATE/.test(sql)
      );
      expect(namespace).toBeGreaterThanOrEqual(0);
      expect(namespace).toBeLessThan(reference);
    }
  });
});

test('a trusted historical proof cannot insert stopped components into an already approved target', async () => {
  database.exec('UPDATE materials SET status=0 WHERE id=301');
  const lines = database.prepare('SELECT * FROM bom_details WHERE bom_id=88 ORDER BY id').all();
  const connection = await pool.getConnection();
  await connection.beginTransaction();
  try {
    const { captureBomDraftInheritance } = require('../../src/utils/bomDraftInheritance');
    const proof = await captureBomDraftInheritance(88, connection, { lock: true });
    await expect(
      bomService._insertBomDetails(connection, 88, lines, 10, { draftInheritance: proof })
    ).rejects.toThrow('未审核BOM草稿');
    expect(database.prepare('SELECT * FROM bom_details WHERE bom_id=88 ORDER BY id').all()).toEqual(
      lines
    );
    expect(businessWrites()).toHaveLength(0);
  } finally {
    await connection.rollback();
    await connection.release();
  }
});

test('an approved 53-line finished-product source can retain a stopped historical part only in a reviewable draft', async () => {
  seedMaterialReference();
  database.exec(`
    INSERT INTO categories VALUES(15,NULL,'测试成品','1052',1,1,NULL),(152,15,'HRF-HD6','105224',2,1,NULL);
    INSERT INTO materials(id,code,name,specs,unit_id,category_id,product_category_id,material_source_id,location_id,status,material_type)
      VALUES(51,'105224336','脚踏开关','HRF-HD6P2YBW-RW-0M',1,152,15,2,3,1,'finished_goods');
    INSERT INTO bom_masters(id,product_id,version,status,approved_by) VALUES(91,51,'V1.1',1,'审核员');
  `);
  for (let index = 1; index <= 53; index++) {
    database
      .prepare('INSERT INTO materials(id,code,name,specs,unit_id,status) VALUES(?,?,?,?,1,?)')
      .run(
        7000 + index,
        index === 53 ? '3012001071' : `TEST-PART-${index}`,
        index === 53 ? '防水微动开关' : `测试子件${index}`,
        `PART-${index}`,
        index === 53 ? 0 : 1
      );
    database
      .prepare(
        'INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id,is_critical,remark) VALUES(?,91,?,?,1,1,1,0,?,?)'
      )
      .run(1000 + index, 7000 + index, index === 53 ? 4 : 1, index === 53 ? 1 : 0, `原行${index}`);
  }
  const before = database.prepare('SELECT * FROM bom_details WHERE bom_id=91 ORDER BY id').all();
  const specs = 'HRF-HD6P2YBW-RW-0M DH';
  const lookup = {
    id: 'lookup',
    type: 'function',
    function: {
      name: 'query_materials',
      arguments: JSON.stringify({ keyword: 'HRF-HD6P2YBW-RW' }),
    },
  };
  client.createChatCompletion
    .mockResolvedValueOnce({ content: '', toolCalls: [lookup] })
    .mockResolvedValueOnce({ content: '参考物料已查到。', toolCalls: [] });
  const execute = Agent.executeTool.bind(Agent);
  const adapter = jest.spyOn(Agent, 'executeTool').mockImplementation((name, args, request) =>
    name === 'query_materials'
      ? Promise.resolve({
          success: true,
          data: [{ code: '105224336', specs: 'HRF-HD6P2YBW-RW-0M' }],
        })
      : execute(name, args, request)
  );
  try {
    const response = await Agent.run({ userPrompt: `帮我加个编码 ${specs}&#x20;`, request: actor });
    const preview = response.toolResult.at(-1).result;
    expect(preview).toMatchObject({
      success: true,
      type: 'mutation_preview',
      executed: false,
      data: {
        bomDependencyReview: {
          requiresResolutionBeforeApproval: true,
          materials: [expect.objectContaining({ materialCode: '3012001071' })],
        },
      },
    });
    expect(response.reply).toContain('3012001071');
    expect(response.reply).toContain('审核前');
    expect(response.reply).not.toContain('业务操作未完成');
    const confirmed = await confirm(preview);
    const receipt = confirmed.toolResult;
    expect(receipt).toMatchObject({
      success: true,
      executed: true,
      data: {
        newMaterial: { code: '105224337', specs },
        detailsCount: 53,
        approvalStatus: 'unapproved',
        bomDependencyReview: {
          requiresResolutionBeforeApproval: true,
          materials: [expect.objectContaining({ materialCode: '3012001071' })],
        },
      },
    });
    expect(
      database.prepare('SELECT material_type FROM materials WHERE code=?').get('105224337')
        .material_type
    ).toBe('finished_goods');
    const rows = database
      .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
      .all(receipt.data.bomId);
    expect(rows).toHaveLength(53);
    expect(rows.find((row) => row.material_id === 7053)).toMatchObject({
      quantity: 4,
      base_quantity: 1,
      unit_id: 1,
      is_critical: 1,
    });
    expect(database.prepare('SELECT status FROM materials WHERE id=7053').get().status).toBe(0);
    expect(database.prepare('SELECT * FROM bom_details WHERE bom_id=91 ORDER BY id').all()).toEqual(
      before
    );
    expect((await Operations.get(receipt.operationId, actor)).toolResult).toEqual(receipt);
    expect(
      client.createChatCompletion.mock.calls.some(
        ([options]) => options.serviceName === 'ERP Agent summary'
      )
    ).toBe(false);
  } finally {
    adapter.mockRestore();
  }
});

describe('AI operation previews and atomic confirmation', () => {
  test.each([
    null,
    [],
    { materialKeyword: 'PART', quantity: 0 },
    { materialKeyword: 'PART', quantity: Infinity },
    { materialKeyword: 'PART', quantity: 2, userId: 8 },
    { materialKeyword: 'PART', material_code: 'OTHER', quantity: 2 },
  ])(
    'the durable preview entry rejects invalid arguments %p before acquiring a connection',
    async (args) => {
      await expect(
        Operations.prepare('create_purchase_requisition', args, actor)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
      expect(pool.getConnection).not.toHaveBeenCalled();
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test('the durable preview entry normalizes documented aliases and excludes read tools', async () => {
    const preview = await Operations.prepare(
      'create_material',
      {
        code: 'NEW',
        materialName: '新物料',
        model: 'N-1',
        unit: '个',
      },
      actor
    );
    expect(JSON.parse(storedOperation(preview.operationId).args_json)).toEqual(
      argsByTool.create_material
    );
    expect(preview.data).toMatchObject({ name: '新物料', specs: 'N-1', unit: '个' });
    for (const name of ['query_sales_orders', '__proto__']) {
      await expect(Operations.prepare(name, {}, actor)).rejects.toMatchObject({
        code: 'UNKNOWN_TOOL',
        statusCode: 400,
      });
    }
    expect(businessWrites()).toHaveLength(0);
  });

  test.each(Object.keys(argsByTool))(
    '%s preview persists only an operation and audit, without business writes',
    async (tool) => {
      const before = businessSnapshot();
      const preview = await prepare(tool);
      expect(preview).toMatchObject({
        success: true,
        type: 'mutation_preview',
        executed: false,
        requiresUserAction: true,
      });
      expect(preview.confirmationToken).toMatch(/^[a-f0-9]{64}$/);
      expect(storedOperation(preview.operationId)).toMatchObject({
        status: 'pending',
        user_id: 7,
        auth_version: '0',
        response_json: null,
      });
      expect(businessSnapshot()).toEqual(before);
      expect(businessWrites()).toHaveLength(0);
      expect(auditRows(preview.operationId)).toMatchObject([
        { outcome: 'pending_confirmation', connection_id: connections[0].id },
      ]);
    }
  );

  test('an erroneous model write choice for a read request is blocked before preparing or changing data', async () => {
    const before = businessSnapshot();
    client.createChatCompletion.mockResolvedValue({
      content: '已创建采购申请',
      toolCalls: [
        {
          id: 'write-1',
          type: 'function',
          function: {
            name: 'create_purchase_requisition',
            arguments: JSON.stringify(argsByTool.create_purchase_requisition),
          },
        },
      ],
    });
    const result = await Agent.run({ userPrompt: '查看零件的库存', request: actor });
    expect(result.toolResult).toMatchObject({
      success: false,
      code: 'MUTATION_INTENT_REQUIRED',
      executed: false,
    });
    expect(result.reply).toContain('未执行操作');
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(database.prepare('SELECT COUNT(*) AS total FROM ai_operations').get().total).toBe(0);
    expect(businessSnapshot()).toEqual(before);
    expect(businessWrites()).toHaveLength(0);
  });

  test.each(['create_material', 'add_bom_material', 'create_purchase_requisition'])(
    '%s confirmation commits business, receipt and audit on the same connection',
    async (tool) => {
      const preview = await prepare(tool);
      const result = await confirm(preview);
      expect(result.toolResult).toMatchObject({
        success: true,
        executed: true,
        operationId: preview.operationId,
      });
      const operation = storedOperation(preview.operationId);
      expect(operation.status).toBe('completed');
      expect(operation.completed_at).not.toBeNull();
      expect(JSON.parse(operation.response_json)).toEqual(result);
      expect(JSON.stringify(result)).not.toContain(preview.confirmationToken);
      expect(JSON.stringify(result)).not.toContain('confirmationToken');
      const writerIds = [...new Set(businessWrites().map((query) => query.connectionId))];
      expect(writerIds).toEqual([connections[1].id]);
      expect(
        auditRows(preview.operationId).find((row) => row.outcome === 'committed').connection_id
      ).toBe(connections[1].id);
      if (tool === 'create_material')
        expect(database.prepare("SELECT name FROM materials WHERE code='NEW'").get().name).toBe(
          '新物料'
        );
      if (tool === 'create_purchase_requisition') {
        const requisition = database
          .prepare('SELECT * FROM purchase_requisitions WHERE id=?')
          .get(result.toolResult.data.requisitionId);
        expect(requisition).toMatchObject({ status: 'draft', created_by: 7 });
        expect(
          database
            .prepare('SELECT quantity FROM purchase_requisition_items WHERE requisition_id=?')
            .get(requisition.id).quantity
        ).toBe(2.5);
      }
      if (tool === 'add_bom_material') {
        const bom = database
          .prepare('SELECT * FROM bom_masters WHERE id=?')
          .get(result.toolResult.data.bomId);
        expect(bom.approved_by).toBeNull();
        expect(bom.approved_at).toBeNull();
        expect(bom.id).not.toBe(88);
        expect(
          database
            .prepare('SELECT quantity FROM bom_details WHERE bom_id=? AND material_id=303')
            .get(bom.id).quantity
        ).toBe(3);
        expect(
          database.prepare('SELECT quantity FROM bom_details WHERE id=503').get().quantity
        ).toBe(1);
      }
      expect(await Operations.get(preview.operationId, actor)).toEqual(result);
    }
  );

  test('concurrent confirmations and later replays execute the same operation exactly once', async () => {
    const preview = await prepare();
    const [first, concurrent] = await Promise.all([confirm(preview), confirm(preview)]);
    expect(concurrent).toEqual(first);
    expect(await confirm(preview)).toEqual(first);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM purchase_requisitions WHERE requisition_number <> 'PR-DRAFT'"
        )
        .get().count
    ).toBe(1);
    expect(
      database
        .prepare(
          'SELECT COUNT(*) AS count FROM purchase_requisition_items WHERE requisition_id <> 22'
        )
        .get().count
    ).toBe(1);
    expect(
      auditRows(preview.operationId).filter((row) => row.outcome === 'committed')
    ).toHaveLength(1);
    expect(
      businessWrites().filter((row) => /^\s*INSERT\s+INTO\s+purchase_requisitions\b/i.test(row.sql))
    ).toHaveLength(1);
  });
});

describe('AI operation ownership, authentication and target authorization', () => {
  test.each([undefined, 'invalid', '0'.repeat(64)])(
    'confirmation token %s cannot authorize a business mutation',
    async (token) => {
      const preview = await prepare();
      await expect(Operations.confirm(preview.operationId, token, actor)).rejects.toMatchObject({
        code: 'INVALID_CONFIRMATION',
        statusCode: 403,
        transactionCommitted: false,
      });
      expect(storedOperation(preview.operationId).status).toBe('pending');
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test('a valid token for a different operation is rejected', async () => {
    const preview = await prepare();
    const different = await prepare('create_material');
    await expect(
      Operations.confirm(preview.operationId, different.confirmationToken, actor)
    ).rejects.toMatchObject({ code: 'INVALID_CONFIRMATION' });
    expect(businessWrites()).toHaveLength(0);
  });

  test('another account cannot confirm or retrieve the operation even with its token', async () => {
    const preview = await prepare();
    const other = { user: { id: 8, username: 'other', tokenVersion: 0 } };
    await expect(confirm(preview, other)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      statusCode: 404,
    });
    await expect(Operations.get(preview.operationId, other)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      statusCode: 404,
    });
    expect(businessWrites()).toHaveLength(0);
  });

  test.each(['status', 'token_version'])(
    'current user %s is reloaded before confirmation and receipt recovery',
    async (field) => {
      const preview = await prepare();
      database.prepare(`UPDATE users SET ${field}=? WHERE id=7`).run(field === 'status' ? 0 : 1);
      await expect(confirm(preview)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        statusCode: 401,
      });
      await expect(Operations.get(preview.operationId, actor)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        statusCode: 401,
      });
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test('a new valid login cannot execute a preview from the earlier token version', async () => {
    const preview = await prepare();
    database.exec('UPDATE users SET token_version=1 WHERE id=7');
    const renewed = { ...actor, user: { ...actor.user, tokenVersion: 1 } };
    await expect(confirm(preview, renewed)).rejects.toMatchObject({
      code: 'OPERATION_SESSION_CHANGED',
      statusCode: 409,
    });
    await expect(Operations.get(preview.operationId, renewed)).rejects.toMatchObject({
      code: 'OPERATION_SESSION_CHANGED',
      statusCode: 409,
    });
    expect(businessWrites()).toHaveLength(0);
  });

  test.each([undefined, null, '0', -1, 0.5, NaN, Infinity])(
    'invalid tokenVersion %p is rejected for preview, confirmation and recovery',
    async (tokenVersion) => {
      const preview = await prepare();
      const invalidActor = { ...actor, user: { ...actor.user, tokenVersion } };
      await expect(prepare('create_material', invalidActor)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        statusCode: 401,
      });
      await expect(confirm(preview, invalidActor)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        statusCode: 401,
      });
      await expect(Operations.get(preview.operationId, invalidActor)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
        statusCode: 401,
      });
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test('revoked business permissions reject confirmation and completed receipt recovery', async () => {
    const pending = await prepare();
    const completed = await prepare('create_material');
    await confirm(completed);
    const writes = businessWrites().length;
    permissions.set(7, []);
    await expect(confirm(pending)).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(Operations.get(completed.operationId, actor)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
    });
    expect(businessWrites()).toHaveLength(writes);
    expect(PermissionService.getUserRolePermissions).toHaveBeenLastCalledWith(
      7,
      connections.at(-1)
    );
  });

  test('changed scope is freshly loaded and prevents confirmation or recovery', async () => {
    const preview = await prepare();
    scopes.set(7, { ...selfScope(7), type: 3, departmentIds: [10] });
    await expect(confirm(preview)).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(Operations.get(preview.operationId, actor)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
    });
    expect(DataScopeService.loadUserDataScope).toHaveBeenLastCalledWith(7, connections.at(-1));
    expect(businessWrites()).toHaveLength(0);
  });

  test('unchanged scope still applies real record ownership checks to the deletion target', async () => {
    const preview = await prepare('delete_purchase_requisition');
    database.exec('UPDATE purchase_requisitions SET created_by=8 WHERE id=22');
    await expect(confirm(preview)).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    await expect(Operations.get(preview.operationId, actor)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
    });
    expect(
      database.prepare('SELECT deleted_at FROM purchase_requisitions WHERE id=22').get().deleted_at
    ).toBeNull();
    expect(businessWrites()).toHaveLength(0);
  });

  test('completed receipt recovery still applies current target ownership with an unchanged scope', async () => {
    const preview = await prepare();
    const result = await confirm(preview);
    const writes = businessWrites().length;
    database
      .prepare('UPDATE purchase_requisitions SET created_by=8 WHERE id=?')
      .run(result.toolResult.data.requisitionId);
    await expect(Operations.get(preview.operationId, actor)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
    });
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      statusCode: 403,
      transactionCommitted: true,
    });
    expect(storedOperation(preview.operationId).status).toBe('completed');
    expect(businessWrites()).toHaveLength(writes);
  });

  test('an expired preview cannot be confirmed', async () => {
    const preview = await prepare();
    database
      .prepare('UPDATE ai_operations SET expires_at=? WHERE id=?')
      .run('2000-01-01T00:00:00.000Z', preview.operationId);
    const recovered = await Operations.get(preview.operationId, actor);
    expect(recovered.toolResult).toMatchObject({
      type: 'mutation_preview',
      executed: false,
      expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'OPERATION_EXPIRED',
      statusCode: 409,
      transactionCommitted: false,
    });
    expect(businessWrites()).toHaveLength(0);
  });
});

describe('AI operation expiry and persisted input validation', () => {
  test('expiry uses the persisted UTC second and rejects confirmation exactly at that boundary', async () => {
    const preview = await prepare();
    expect(new Date(preview.expiresAt).getUTCMilliseconds()).toBe(0);
    expect((await Operations.get(preview.operationId, actor)).toolResult.expiresAt).toBe(
      preview.expiresAt
    );
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse(preview.expiresAt));
    try {
      await expect(confirm(preview)).rejects.toMatchObject({
        code: 'OPERATION_EXPIRED',
        transactionCommitted: false,
      });
      expect(businessWrites()).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });

  test.each(['short', 'g'.repeat(64)])(
    'a malformed stored confirmation credential %s cannot cause a timing comparison error',
    async (token) => {
      const preview = await prepare();
      database
        .prepare('UPDATE ai_operations SET confirmation_token=? WHERE id=?')
        .run(token, preview.operationId);
      await expect(confirm(preview)).rejects.toMatchObject({
        code: 'INVALID_CONFIRMATION',
        statusCode: 403,
        transactionCommitted: false,
      });
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test('confirmation validates persisted arguments against the current tool registry', async () => {
    const preview = await prepare();
    database
      .prepare('UPDATE ai_operations SET args_json=? WHERE id=?')
      .run(
        JSON.stringify({ ...argsByTool.create_purchase_requisition, quantity: -1 }),
        preview.operationId
      );
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      transactionCommitted: false,
    });
    expect(businessWrites()).toHaveLength(0);
  });
});

describe('AI operation changes, rollback and recovery', () => {
  test.each([
    ['create_material', 'UPDATE units SET status=0 WHERE id=1'],
    [
      'create_purchase_requisition',
      'UPDATE materials SET deleted_at=CURRENT_TIMESTAMP WHERE id=301',
    ],
    ['add_bom_material', 'UPDATE bom_masters SET status=0 WHERE id=88'],
    [
      'delete_purchase_requisition',
      "UPDATE purchase_requisitions SET status='approved' WHERE id=22",
    ],
    [
      'delete_purchase_requisition',
      "INSERT INTO purchase_orders (id,requisition_id,status) VALUES (77,22,'approved')",
    ],
  ])(
    '%s converts a no-longer-valid target into a changed-preview conflict',
    async (tool, change) => {
      const preview = await prepare(tool);
      database.exec(change);
      const before = businessSnapshot();
      await expect(confirm(preview)).rejects.toMatchObject({
        code: 'OPERATION_TARGET_CHANGED',
        statusCode: 409,
        transactionCommitted: false,
      });
      expect(businessSnapshot()).toEqual(before);
      expect(storedOperation(preview.operationId).status).toBe('pending');
      expect(businessWrites()).toHaveLength(0);
    }
  );

  test.each(['prepare', 'get', 'confirm'])(
    'a failed %s rollback discards the connection and leaves recovery available',
    async (stage) => {
      const preview = stage === 'prepare' ? null : await prepare();
      const before = businessSnapshot();
      const failure = Object.assign(new Error('Operation interrupted'), { code: 'QUERY_FAILED' });
      const failingQuery = {
        prepare: /INSERT\s+INTO\s+ai_operations/i,
        get: /FROM\s+ai_operations/i,
        confirm: /UPDATE\s+ai_operations\s+SET\s+status/i,
      }[stage];
      faults.query = (sql) => (failingQuery.test(sql) ? failure : null);
      faults.rollback = true;
      const run = () =>
        stage === 'prepare'
          ? prepare()
          : stage === 'get'
            ? Operations.get(preview.operationId, actor)
            : confirm(preview);
      await expect(run()).rejects.toBe(failure);
      if (stage !== 'get') expect(failure.transactionCommitted).toBeNull();
      const failedConnection = connections.at(-1);
      expect(failedConnection.destroy).toHaveBeenCalledTimes(1);
      expect(failedConnection.release).not.toHaveBeenCalled();
      expect(failedConnection.active).toBe(false);
      expect(businessSnapshot()).toEqual(before);
      if (stage === 'confirm') {
        expect(auditRows(preview.operationId).map((row) => row.outcome)).toEqual([
          'pending_confirmation',
          'outcome_unknown',
        ]);
      }
      faults.query = null;
      if (preview) {
        expect((await Operations.get(preview.operationId, actor)).toolResult).toEqual(preview);
        expect((await confirm(preview)).toolResult.executed).toBe(true);
      } else expect((await prepare()).type).toBe('mutation_preview');
    }
  );

  test('a destroy failure preserves the original operation error and unknown commit status', async () => {
    const preview = await prepare();
    const failure = Object.assign(new Error('Receipt write interrupted'), {
      code: 'RECEIPT_FAILED',
    });
    faults.query = (sql) => (/UPDATE\s+ai_operations\s+SET\s+status/i.test(sql) ? failure : null);
    faults.rollback = true;
    faults.destroy = true;
    await expect(confirm(preview)).rejects.toBe(failure);
    expect(failure).toMatchObject({
      operationId: preview.operationId,
      transactionCommitted: null,
    });
    expect(connections[1].destroy).toHaveBeenCalledTimes(1);
    expect(connections[1].release).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('AI操作连接销毁失败', {
      operationId: preview.operationId,
      code: 'DESTROY_FAILED',
    });
  });

  test('a failed rollback on a denied replay preserves the previously committed receipt', async () => {
    const preview = await prepare();
    const result = await confirm(preview);
    const before = businessSnapshot();
    permissions.set(7, []);
    faults.rollback = true;
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      transactionCommitted: true,
    });
    expect(connections[2].destroy).toHaveBeenCalledTimes(1);
    expect(connections[2].release).not.toHaveBeenCalled();
    expect(businessSnapshot()).toEqual(before);
    permissions.set(7, ['*']);
    expect(await Operations.get(preview.operationId, actor)).toEqual(result);
  });

  test('a lost preview COMMIT acknowledgement retains the operation ID for durable recovery', async () => {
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
    expect(businessWrites()).toHaveLength(0);
    expect(
      (await Operations.confirm(failure.operationId, recovered.toolResult.confirmationToken, actor))
        .toolResult.executed
    ).toBe(true);
  });

  test('the chat envelope preserves an uncertain preview operation ID on lost COMMIT acknowledgement and recovers the preview cleanly', async () => {
    faults.commitResponseLost = true;
    client.createChatCompletion.mockResolvedValue({
      content: '',
      toolCalls: [
        {
          id: 'write-1',
          type: 'function',
          function: {
            name: 'create_material',
            arguments: JSON.stringify(argsByTool.create_material),
          },
        },
      ],
    });
    const result = await Agent.run({
      userPrompt: '只创建新物料档案，不复制BOM，名称是新物料，型号是N-1，单位是个，指定编码是NEW',
      request: actor,
    });
    expect(result.toolResult).toMatchObject({
      success: false,
      code: 'ECONNRESET',
      transactionCommitted: null,
    });
    expect(result.toolResult.operationId).toMatch(/^[a-f0-9-]{36}$/);
    expect(result.reply).toContain('核对结果');
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    const recovered = await Operations.get(result.toolResult.operationId, actor);
    expect(recovered.toolResult).toMatchObject({
      success: true,
      type: 'mutation_preview',
      executed: false,
      requiresUserAction: true,
      operationId: result.toolResult.operationId,
    });
    expect(businessWrites()).toHaveLength(0);
    expect(
      (
        await Operations.confirm(
          result.toolResult.operationId,
          recovered.toolResult.confirmationToken,
          actor
        )
      ).toolResult.executed
    ).toBe(true);
  });

  test('failure to persist the final receipt rolls back its business rows and permits recovery of the original preview', async () => {
    const preview = await prepare();
    const before = businessSnapshot();
    faults.query = (sql) =>
      /UPDATE\s+ai_operations\s+SET\s+status/i.test(sql)
        ? Object.assign(new Error('Receipt write failed'), { code: 'RECEIPT_WRITE_FAILED' })
        : null;
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'RECEIPT_WRITE_FAILED',
      transactionCommitted: false,
    });
    expect(businessSnapshot()).toEqual(before);
    expect(storedOperation(preview.operationId)).toMatchObject({
      status: 'pending',
      response_json: null,
    });
    expect((await Operations.get(preview.operationId, actor)).toolResult).toEqual(preview);
    faults.query = null;
    expect((await confirm(preview)).toolResult.executed).toBe(true);
  });

  test.each([
    ['create_material', "UPDATE units SET code='CHANGED' WHERE id=1"],
    ['create_purchase_requisition', "UPDATE materials SET specs='CHANGED' WHERE id=301"],
    ['add_bom_material', 'UPDATE bom_details SET quantity=9 WHERE id=503'],
  ])('%s refuses a changed business snapshot', async (tool, change) => {
    const preview = await prepare(tool);
    database.exec(change);
    const before = businessSnapshot();
    expect((await Operations.get(preview.operationId, actor)).toolResult).toEqual(preview);
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'OPERATION_TARGET_CHANGED',
      statusCode: 409,
      transactionCommitted: false,
    });
    expect(businessSnapshot()).toEqual(before);
    expect(businessWrites()).toHaveLength(0);
    expect(storedOperation(preview.operationId).status).toBe('pending');
  });

  test('receipt loading failure rolls back the inserted requisition and its items and permits a clean retry', async () => {
    const preview = await prepare();
    const before = businessSnapshot();
    const receiptRead = jest
      .spyOn(PurchaseRequisitionService, 'getById')
      .mockRejectedValueOnce(
        Object.assign(new Error('Receipt read failed'), { code: 'RECEIPT_READ_FAILED' })
      );
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'RECEIPT_READ_FAILED',
      transactionCommitted: false,
    });
    expect(businessSnapshot()).toEqual(before);
    expect(receiptRead).toHaveBeenCalledTimes(1);
    expect(storedOperation(preview.operationId)).toMatchObject({
      status: 'pending',
      response_json: null,
    });
    expect(auditRows(preview.operationId).some((row) => row.outcome === 'committed')).toBe(false);
    receiptRead.mockRestore();
    const result = await confirm(preview);
    expect(result.toolResult.executed).toBe(true);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM purchase_requisitions WHERE requisition_number <> 'PR-DRAFT'"
        )
        .get().count
    ).toBe(1);
  });

  test('an audit insertion followed by failure rolls business, operation response and that audit back together', async () => {
    const preview = await prepare();
    const before = businessSnapshot();
    const realAudit = AuditLogService.log.getMockImplementation();
    AuditLogService.log.mockImplementationOnce(async (parameters, connection) => {
      await realAudit(parameters, connection);
      throw Object.assign(new Error('Audit failed after insert'), { code: 'AUDIT_FAILED' });
    });
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'AUDIT_FAILED',
      transactionCommitted: false,
    });
    expect(businessSnapshot()).toEqual(before);
    expect(storedOperation(preview.operationId)).toMatchObject({
      status: 'pending',
      response_json: null,
    });
    expect(auditRows(preview.operationId).map((row) => row.outcome)).toEqual([
      'pending_confirmation',
      'rolled_back',
    ]);
    expect(auditRows(preview.operationId)[1].connection_id).toBeNull();
    expect(connections[1].rollback).toHaveBeenCalledTimes(1);
  });

  test('a lost COMMIT acknowledgement recovers the completed receipt and cannot duplicate a retry', async () => {
    const preview = await prepare();
    faults.commitResponseLost = true;
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'ECONNRESET',
      operationId: preview.operationId,
      transactionCommitted: null,
    });
    expect(storedOperation(preview.operationId).status).toBe('completed');
    const recovered = await Operations.get(preview.operationId, actor);
    expect(recovered.toolResult).toMatchObject({
      success: true,
      executed: true,
      operationId: preview.operationId,
    });
    expect(await confirm(preview)).toEqual(recovered);
    expect(
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM purchase_requisitions WHERE requisition_number <> 'PR-DRAFT'"
        )
        .get().count
    ).toBe(1);
    expect(
      auditRows(preview.operationId).filter((row) => row.outcome === 'committed')
    ).toHaveLength(1);
    expect(auditRows(preview.operationId).some((row) => row.outcome === 'outcome_unknown')).toBe(
      true
    );
  });

  test('a soft-deleted requisition retains its completed receipt and can be safely replayed', async () => {
    const preview = await prepare('delete_purchase_requisition');
    const result = await confirm(preview);
    expect(result.toolResult).toMatchObject({
      executed: true,
      data: { requisitionId: 22, status: 'deleted' },
    });
    expect(
      database.prepare('SELECT deleted_at FROM purchase_requisitions WHERE id=22').get().deleted_at
    ).not.toBeNull();
    expect(
      await ScopeGuard.assertAccess(
        pool,
        { ...actor, authzScope: selfScope(7) },
        'purchase_requisition',
        22
      )
    ).toBe(false);
    expect(await Operations.get(preview.operationId, actor)).toEqual(result);
    const writes = businessWrites().length;
    expect(await confirm(preview)).toEqual(result);
    expect(businessWrites()).toHaveLength(writes);
  });

  test('connection release failure cannot turn a committed preview into failure', async () => {
    faults.release = true;
    faults.destroy = true;
    const preview = await prepare();
    expect(preview).toMatchObject({ success: true, type: 'mutation_preview', executed: false });
    expect(storedOperation(preview.operationId).status).toBe('pending');
    expect(connections[0].destroy).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalled();
    expect(businessWrites()).toHaveLength(0);
  });

  test('connection release failure cannot turn a committed business operation into failure', async () => {
    const preview = await prepare();
    faults.release = true;
    faults.destroy = true;
    const result = await confirm(preview);
    expect(result.toolResult.executed).toBe(true);
    expect(storedOperation(preview.operationId).status).toBe('completed');
    expect(connections[1].destroy).toHaveBeenCalledTimes(1);
    expect(await Operations.get(preview.operationId, actor)).toEqual(result);
    expect(logger.warn).toHaveBeenCalled();
  });

  test('connection release failure cannot hide a completed receipt from its owner', async () => {
    const preview = await prepare();
    const result = await confirm(preview);
    const writes = businessWrites().length;
    faults.release = true;
    faults.destroy = true;
    expect(await Operations.get(preview.operationId, actor)).toEqual(result);
    expect(connections[2].destroy).toHaveBeenCalledTimes(1);
    expect(businessWrites()).toHaveLength(writes);
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe('confirmed BOM dependencies and replacement quantities', () => {
  test('a newer approved child BOM invalidates confirmation even when the parent header and lines are unchanged', async () => {
    seedSubBomReferences();
    const parent = database.prepare('SELECT * FROM bom_masters WHERE id=88').get();
    const lines = database.prepare('SELECT * FROM bom_details WHERE bom_id=88 ORDER BY id').all();
    const preview = await prepare('add_bom_material');
    const selection = JSON.parse(
      storedOperation(preview.operationId).snapshot_json
    ).writeDependencies.selections.find((line) => line.detailId === 501);
    expect(selection.selectedBomId).toBe(90);
    database.exec(`
      INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
        VALUES (91,301,'V1.2',1,'审核员','2026-11-05','operator','operator');
      INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES (602,91,304,3,1,1,1,0);
    `);
    const before = businessSnapshot();
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'OPERATION_TARGET_CHANGED',
      statusCode: 409,
      transactionCommitted: false,
    });
    expect(database.prepare('SELECT * FROM bom_masters WHERE id=88').get()).toEqual(parent);
    expect(database.prepare('SELECT * FROM bom_details WHERE bom_id=88 ORDER BY id').all()).toEqual(
      lines
    );
    expect(businessSnapshot()).toEqual(before);
    expect(businessWrites()).toHaveLength(0);
  });

  test.each(['clone_material_and_bom', 'add_bom_material'])(
    '%s keeps the confirmed reference map while revalidating any historical source proof',
    async (tool) => {
      seedSubBomReferences(80);
      const selector = jest.spyOn(BomExplosionService, 'getLatestApprovedBomMap');
      const realInsert = bomService._insertBomDetails;
      const insertion = jest
        .spyOn(bomService, '_insertBomDetails')
        .mockImplementation(async function (connection, bomId, details, productId, options) {
          expect(options.subBomMap).toBeInstanceOf(Map);
          expect(options.subBomMap.get(301).id).toBe(90);
          const confirmedMap = options.subBomMap;
          const selectionsBeforeInsert = selector.mock.calls.length;
          const result = await realInsert.call(
            this,
            connection,
            bomId,
            details,
            productId,
            options
          );
          expect(options.subBomMap).toBe(confirmedMap);
          expect(options.subBomMap.get(301).id).toBe(90);
          if (!options.draftInheritance)
            expect(selector).toHaveBeenCalledTimes(selectionsBeforeInsert);
          return result;
        });
      const preview = await prepare(tool);
      const selection = JSON.parse(
        storedOperation(preview.operationId).snapshot_json
      ).writeDependencies.selections.find((line) => line.detailId === 501);
      expect(selection).toMatchObject({
        previousBomId: 80,
        selectedBomId: 90,
        selectedVersion: 'V1.1',
      });
      expect(preview.data.referenceChanges).toContainEqual(
        expect.objectContaining({
          materialId: 301,
          previousBomId: 80,
          nextBomId: 90,
          nextVersion: 'V1.1',
        })
      );
      expect(preview.message).toContain('项子BOM引用');
      const result = await confirm(preview);
      const persisted = database
        .prepare('SELECT * FROM bom_details WHERE bom_id=? AND material_id=301')
        .get(result.toolResult.data.bomId);
      expect(persisted).toMatchObject({
        has_sub_bom: 1,
        ref_bom_id: selection.selectedBomId,
        quantity: 6,
        base_quantity: 2,
      });
      expect(insertion).toHaveBeenCalledTimes(1);
      expect(
        database.prepare('SELECT ref_bom_id FROM bom_details WHERE id=501').get().ref_bom_id
      ).toBe(80);
    }
  );

  test('replacement preview identifies removed descendants and preserves per-unit quantity when units match', async () => {
    const args = { ...argsByTool.replace_bom_material };
    delete args.quantity;
    const preview = await Operations.prepare('replace_bom_material', args, actor);
    expect(preview.data).toMatchObject({
      removedCount: 1,
      oldMaterial: { quantity: 3, unit: '个' },
      newMaterial: { quantity: 3, unit: '个' },
      finalQuantity: 3,
    });
    expect(preview.message).toContain('移除原物料的 1 项子级');
    const result = await confirm(preview);
    expect(result.toolResult.data.finalQuantity).toBe(3);
    const details = database
      .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
      .all(result.toolResult.data.bomId);
    expect(details).toHaveLength(2);
    expect(details.some((line) => line.material_id === 302)).toBe(false);
    expect(details.find((line) => line.material_id === 304)).toMatchObject({
      quantity: 6,
      base_quantity: 2,
      unit_id: 1,
    });
    expect(
      database.prepare('SELECT COUNT(*) AS count FROM bom_details WHERE bom_id=88').get().count
    ).toBe(3);
  });

  test('replacement cannot infer a quantity across different material units', async () => {
    database.exec('UPDATE materials SET unit_id=2 WHERE id=304');
    const args = { ...argsByTool.replace_bom_material };
    delete args.quantity;
    await expect(Operations.prepare('replace_bom_material', args, actor)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
    expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(0);
    expect(businessWrites()).toHaveLength(0);
  });

  test('replacement with an explicit quantity in a different unit saves exactly that per-unit quantity', async () => {
    database.exec('UPDATE materials SET unit_id=2 WHERE id=304');
    const args = { ...argsByTool.replace_bom_material, quantity: 4.25 };
    const preview = await Operations.prepare('replace_bom_material', args, actor);
    expect(preview.data).toMatchObject({
      removedCount: 1,
      oldMaterial: { quantity: 3, unit: '个' },
      newMaterial: { quantity: 4.25, unit: '米' },
      finalQuantity: 4.25,
    });
    const result = await confirm(preview);
    expect(result.toolResult.data).toMatchObject({
      finalQuantity: 4.25,
      newMaterial: { quantity: 4.25, unit: '米' },
    });
    const persisted = database
      .prepare('SELECT * FROM bom_details WHERE bom_id=? AND material_id=304')
      .get(result.toolResult.data.bomId);
    expect(persisted).toMatchObject({ quantity: 8.5, base_quantity: 2, unit_id: 2 });
  });

  test.each([
    ['clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, '帮我加个编码 型号是KTC-50 BF01'],
    [
      'create_material',
      argsByTool.create_material,
      '只创建物料档案，不复制BOM，名称是新物料，型号是N-1，单位是个，指定编码是NEW',
    ],
    [
      'update_bom_material_quantity',
      argsByTool.update_bom_material_quantity,
      '把 PRODUCT 的 BOM 里 PART 用量改为 4',
    ],
    ['delete_bom_material', argsByTool.delete_bom_material, '删除 PRODUCT 的 BOM 里的 PART'],
    ['add_bom_material', argsByTool.add_bom_material, '给 PRODUCT 的 BOM 添加 SPRING 数量 2'],
    [
      'replace_bom_material',
      argsByTool.replace_bom_material,
      '把 PRODUCT 的 BOM 里 PART 换成 EXTRA 数量 4',
    ],
    [
      'create_purchase_requisition',
      argsByTool.create_purchase_requisition,
      '创建采购申请，物料 PART，数量 2.5',
    ],
    [
      'delete_purchase_requisition',
      argsByTool.delete_purchase_requisition,
      '删除采购申请 PR-DRAFT',
    ],
  ])(
    'all 8 MUTATION_TOOLS (%s) return mutation_preview via Agent.executeTool and only commit on Operations.confirm',
    async (tool, toolArgs, userPrompt) => {
      if (tool === 'clone_material_and_bom') seedMaterialReference();
      const before = businessSnapshot();
      const preview = await Agent.executeTool(tool, toolArgs, { ...actor, userPrompt });
      expect(preview).toMatchObject({
        success: true,
        type: 'mutation_preview',
        executed: false,
        requiresUserAction: true,
      });
      expect(preview.confirmationToken).toMatch(/^[a-f0-9]{64}$/);
      expect(businessSnapshot()).toEqual(before);

      const confirmed = await confirm(preview);
      expect(confirmed.toolResult).toMatchObject({
        success: true,
        executed: true,
        operationId: preview.operationId,
      });
    }
  );

  test('AIMaterialResolver.findMaterial filters by context.authzScope when warehouse scope (type=5) is passed', async () => {
    const { findMaterial } = require('../../src/services/ai/AIMaterialResolver');
    database.exec("UPDATE materials SET location_id = 3 WHERE code = 'PART'");
    const allowed = await findMaterial('PART', {
      context: { authzScope: { type: 5, locationIds: [3] } },
    });
    expect(allowed.success).toBe(true);
    expect(allowed.material.code).toBe('PART');

    const denied = await findMaterial('PART', {
      context: { authzScope: { type: 5, locationIds: [99] } },
    });
    expect(denied.success).toBe(false);
  });
});
