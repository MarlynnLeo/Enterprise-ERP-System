jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/config/db', () => ({
  pool: {
    query: jest.fn(),
    execute: jest.fn(),
    getConnection: jest.fn(),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(),
  tryStampOwner: jest.fn(),
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const Agent = require('../../src/services/ai/AIAgentService');
const { mapKeysToCamel } = require('../../src/utils/fieldMap');
const { normalizeToolArguments } = require('../../src/services/ai/aiToolArguments');

// These regressions exercise the shared business writers directly. Confirmation
// and its authorization/receipt transaction are covered in aiMutationOperations.
async function executeBusinessTool(name, input, request) {
  const args = normalizeToolArguments(name, input);
  const tool = Agent.TOOLS[name];
  if (!Agent.validateArguments(tool, args)) return { success: false, code: 'VALIDATION_ERROR' };
  try {
    return mapKeysToCamel(await tool.execute(args, request));
  } catch (error) {
    return { success: false, code: error.code || 'OPERATION_FAILED', message: error.message };
  }
}
const bomService = require('../../src/services/bomService');
const PermissionService = require('../../src/services/PermissionService');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const client = require('../../src/services/ai/UnifiedAIClient');
const BusinessMutations = require('../../src/services/ai/AIBusinessMutationService');
const controller = require('../../src/controllers/business/purchase/purchaseRequisitionController');
const actor = { user: { id: 7, username: 'operator', realName: '张三' } };
let database;
let connection;
let transaction;

// The real material, BOM, purchase validation and persistence code runs against
// a database. Only MySQL locking syntax and OK-packet fields are adapted here.
async function execute(sql, parameters = []) {
  let query = sql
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
    values.push(value);
    return '?';
  });
  const statement = database.prepare(query);
  if (/^\s*SELECT/i.test(query)) return [statement.all(...values)];
  const result = statement.run(...values);
  return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
}

beforeEach(() => {
  jest.resetAllMocks();
  database = new DatabaseSync(':memory:');
  transaction = false;
  database.exec(`
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, code TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE coding_rules (id INTEGER PRIMARY KEY, business_type TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, name TEXT, specs TEXT,
      unit_id INTEGER, supplier_id INTEGER, manager_id INTEGER, category_id INTEGER, product_category_id INTEGER,
      material_source_id INTEGER, inspection_method_id INTEGER, location_id INTEGER, production_group_id INTEGER,
      status INTEGER, remark TEXT, safety_stock REAL DEFAULT 0, min_stock REAL, max_stock REAL,
      deleted_at TEXT, material_type TEXT, material TEXT, drawing_no TEXT, color_code TEXT,
      location_detail TEXT, price REAL, cost_price REAL, tax_rate REAL, location_name TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, version TEXT,
      status INTEGER, remark TEXT, attachment TEXT, created_by TEXT, updated_by TEXT, approved_by TEXT,
      approved_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT, UNIQUE(product_id, version));
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY AUTOINCREMENT, bom_id INTEGER, material_id INTEGER,
      position TEXT, quantity REAL, base_quantity REAL DEFAULT 1, is_critical INTEGER DEFAULT 0,
      unit_id INTEGER, remark TEXT, level INTEGER DEFAULT 1, parent_id INTEGER DEFAULT 0,
      has_sub_bom INTEGER DEFAULT 0, ref_bom_id INTEGER);
    CREATE TABLE bom_explosion_cache (bom_id INTEGER);
    CREATE TABLE users (username TEXT, real_name TEXT);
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
    INSERT INTO coding_rules VALUES (1,'material');
    INSERT INTO units VALUES (1,'个','PCS',1,NULL),(2,'米','M',1,NULL);
    INSERT INTO materials (id,code,name,specs,unit_id,status) VALUES
      (10,'PRODUCT','产品','MODEL',1,1),(301,'PART','零件','S1',1,1),
      (302,'WIRE','电线','RVV',2,1),(303,'SPRING','弹簧','S3',1,1);
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
      VALUES (88,10,'V1.1',1,'审核员','2026-11-01','operator','operator');
    INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (501,88,301,6,2,1,1,0),(502,88,302,6,2,2,2,501),(503,88,303,1,1,1,1,0);
    INSERT INTO bom_explosion_cache VALUES (88);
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
    }),
    rollback: jest.fn(async () => {
      if (transaction) database.exec('ROLLBACK');
      transaction = false;
    }),
    destroy: jest.fn(async () => {
      if (transaction) database.exec('ROLLBACK');
      transaction = false;
    }),
  };
  pool.query.mockImplementation(execute);
  pool.execute.mockImplementation(execute);
  pool.getConnection.mockResolvedValue(connection);
  PermissionService.getUserPermissions.mockResolvedValue(['*']);
  ScopeGuard.assertAccess.mockResolvedValue(true);
  ScopeGuard.tryStampOwner.mockImplementation((request) => ({ created_by: request.user.id }));
  let nextNumber = 0;
  CodeGeneratorService.nextCode.mockImplementation(
    async (type) => `${type === 'material' ? 'M' : 'PR'}${++nextNumber}`
  );
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
});

afterEach(() => database.close());

test.each([false, true])(
  'an unacknowledged writer rollback discards the connection and retains the original error (destroy fails: %s)',
  async (destroyFails) => {
    const failure = Object.assign(new Error('Insert acknowledgment lost'), {
      code: 'INSERT_FAILED',
    });
    connection.execute.mockImplementation(async (sql, parameters) => {
      const result = await execute(sql, parameters);
      if (/INSERT\s+INTO\s+materials/i.test(sql)) throw failure;
      return result;
    });
    connection.rollback.mockRejectedValueOnce(new Error('Rollback failed'));
    if (destroyFails) {
      const destroy = connection.destroy.getMockImplementation();
      connection.destroy.mockImplementationOnce(async () => {
        await destroy();
        throw new Error('Destroy acknowledgment lost');
      });
    }
    const args = { code: 'CLEANUP', name: '清理测试物料', specs: 'C-1', unitName: '个' };
    await expect(BusinessMutations.createMaterial(args, actor)).rejects.toBe(failure);
    expect(failure.transactionCommitted).toBeNull();
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
    expect(
      database.prepare("SELECT COUNT(*) AS count FROM materials WHERE code='CLEANUP'").get().count
    ).toBe(0);
    connection.execute.mockImplementation(execute);
    expect(await BusinessMutations.createMaterial(args, actor)).toMatchObject({
      success: true,
      executed: true,
      data: { code: 'CLEANUP' },
    });
    expect(
      database.prepare("SELECT COUNT(*) AS count FROM materials WHERE code='CLEANUP'").get().count
    ).toBe(1);
  }
);

test('release and destroy failures cannot erase a committed writer receipt', async () => {
  connection.release.mockRejectedValueOnce(new Error('Release failed'));
  connection.destroy.mockRejectedValueOnce(new Error('Destroy failed'));
  expect(
    await BusinessMutations.createMaterial(
      { code: 'COMMITTED', name: '提交测试物料', specs: 'C-2', unitName: '个' },
      actor
    )
  ).toMatchObject({ success: true, executed: true, data: { code: 'COMMITTED' } });
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.destroy).toHaveBeenCalledTimes(1);
  expect(
    database.prepare("SELECT COUNT(*) AS count FROM materials WHERE code='COMMITTED'").get().count
  ).toBe(1);
});

test('clone preserves parent links and base quantities, and cannot self-approve', async () => {
  const result = await executeBusinessTool(
    'clone_material_and_bom',
    {
      sourceProductKeyword: 'PRODUCT',
      newCode: 'NEW',
      newSpecs: 'MODEL-5M',
      customMaterialKeyword: 'WIRE',
      customQuantity: 4,
    },
    actor
  );
  expect(result).toMatchObject({
    success: true,
    type: 'material_cloned',
    requiresUserAction: true,
    data: {
      status: 'draft',
      approvalStatus: 'unapproved',
      bomCloned: true,
      referenceMother: { autoMatched: false },
      adjustments: [{ oldQty: 3, newQty: 4 }],
    },
  });
  const bom = database.prepare('SELECT * FROM bom_masters WHERE id = ?').get(result.data.bomId);
  expect(bom.approved_by).toBeNull();
  expect(bom.approved_at).toBeNull();
  const details = database
    .prepare('SELECT * FROM bom_details WHERE bom_id = ? ORDER BY level,id')
    .all(bom.id);
  const parent = details.find((line) => line.material_id === 301);
  const wire = details.find((line) => line.material_id === 302);
  expect(wire).toMatchObject({ parent_id: parent.id, base_quantity: 2, quantity: 8 });
  expect(database.prepare('SELECT quantity FROM bom_details WHERE id=502').get().quantity).toBe(6);
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('a rejected clone rolls back the newly created material and its BOM together', async () => {
  database.exec('UPDATE materials SET status=0 WHERE id=302');
  const result = await executeBusinessTool(
    'clone_material_and_bom',
    {
      sourceProductKeyword: 'PRODUCT',
      newCode: 'NEW',
      newSpecs: 'NEW-MODEL',
    },
    actor
  );
  expect(result.success).toBe(false);
  expect(
    database.prepare("SELECT COUNT(*) AS count FROM materials WHERE code='NEW'").get().count
  ).toBe(0);
  expect(database.prepare('SELECT COUNT(*) AS count FROM bom_masters').get().count).toBe(1);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('ambiguous source or missing explicit target never guesses another material', async () => {
  database.exec(
    "INSERT INTO materials (code,name,specs,unit_id,status) VALUES ('OTHER','产品','MODEL',1,1)"
  );
  expect(
    await executeBusinessTool(
      'clone_material_and_bom',
      {
        sourceProductKeyword: 'MODEL',
        newSpecs: 'NEW',
      },
      actor
    )
  ).toMatchObject({ success: false, code: 'AMBIGUOUS_MATERIAL' });
  expect(
    await executeBusinessTool('delete_bom_material', { materialKeyword: 'PART' }, actor)
  ).toMatchObject({ code: 'VALIDATION_ERROR' });
  expect(database.prepare('SELECT COUNT(*) AS count FROM bom_masters').get().count).toBe(1);
});

test('approved BOM quantities derive a draft, keep effective details and honor the quantity base', async () => {
  const result = await executeBusinessTool(
    'update_bom_material_quantity',
    {
      productKeyword: 'PRODUCT',
      materialKeyword: 'PART',
      newQuantity: 4,
    },
    actor
  );
  expect(result).toMatchObject({
    success: true,
    type: 'bom_quantity_updated',
    data: {
      status: 'draft',
      approvalStatus: 'unapproved',
      draftDerived: true,
      oldQuantity: 3,
      newQuantity: 4,
    },
  });
  expect(result.data.bomId).not.toBe(88);
  expect(database.prepare('SELECT quantity FROM bom_details WHERE id=501').get().quantity).toBe(6);
  const current = database
    .prepare('SELECT quantity,base_quantity FROM bom_details WHERE bom_id=? AND material_id=301')
    .get(result.data.bomId);
  expect(current).toMatchObject({ quantity: 8, base_quantity: 2 });
  expect(
    database.prepare('SELECT approved_by FROM bom_masters WHERE id=?').get(result.data.bomId)
      .approved_by
  ).toBeNull();
  expect(database.prepare('SELECT COUNT(*) AS count FROM bom_explosion_cache').get().count).toBe(0);
  const subsequent = await executeBusinessTool(
    'update_bom_material_quantity',
    {
      productKeyword: 'PRODUCT',
      materialKeyword: 'PART',
      newQuantity: 5,
    },
    actor
  );
  expect(subsequent).toMatchObject({
    success: true,
    data: { bomId: result.data.bomId, draftDerived: false },
  });
});

test('deleting a BOM component removes its descendants and refuses an empty BOM', async () => {
  const result = await executeBusinessTool(
    'delete_bom_material',
    {
      productKeyword: 'PRODUCT',
      materialKeyword: 'PART',
    },
    actor
  );
  expect(result).toMatchObject({
    success: true,
    type: 'bom_material_deleted',
    data: { remainingCount: 1 },
  });
  expect(
    database.prepare('SELECT material_id FROM bom_details WHERE bom_id=?').all(result.data.bomId)
  ).toEqual([expect.objectContaining({ material_id: 303 })]);
  const failure = await executeBusinessTool(
    'delete_bom_material',
    {
      productKeyword: 'PRODUCT',
      materialKeyword: 'SPRING',
    },
    actor
  );
  expect(failure).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  expect(
    database
      .prepare('SELECT COUNT(*) AS count FROM bom_details WHERE bom_id=?')
      .get(result.data.bomId).count
  ).toBe(1);
});

test('a self-reference is rejected and rolls back revision and cache changes', async () => {
  const result = await executeBusinessTool(
    'add_bom_material',
    {
      productKeyword: 'PRODUCT',
      materialKeyword: 'PRODUCT',
      quantity: 1,
    },
    actor
  );
  expect(result).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  expect(result.message).toContain('循环');
  expect(database.prepare('SELECT COUNT(*) AS count FROM bom_masters').get().count).toBe(1);
  expect(database.prepare('SELECT status FROM bom_masters WHERE id=88').get().status).toBe(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM bom_explosion_cache').get().count).toBe(1);
});

test('BOM add uses base one for new lines and replacement retains the source quantity basis', async () => {
  database.exec(
    "INSERT INTO materials (id,code,name,specs,unit_id,status) VALUES (304,'NEWPART','新零件','S4',1,1)"
  );
  const added = await executeBusinessTool(
    'add_bom_material',
    {
      productKeyword: 'PRODUCT',
      materialKeyword: 'NEWPART',
      quantity: 2,
    },
    actor
  );
  expect(added).toMatchObject({
    success: true,
    type: 'bom_material_added',
    data: { finalQuantity: 2 },
  });
  expect(
    database
      .prepare('SELECT quantity,base_quantity FROM bom_details WHERE bom_id=? AND material_id=304')
      .get(added.data.bomId)
  ).toMatchObject({ quantity: 2, base_quantity: 1 });
  const replaced = await executeBusinessTool(
    'replace_bom_material',
    {
      productKeyword: 'PRODUCT',
      oldMaterialKeyword: 'PART',
      newMaterialKeyword: 'SPRING',
    },
    actor
  );
  expect(replaced.success).toBe(false); // Existing target cannot be silently merged across positions.
  database.exec(
    "INSERT INTO materials (id,code,name,specs,unit_id,status) VALUES (305,'OTHERPART','其他零件','S5',1,1)"
  );
  const successful = await executeBusinessTool(
    'replace_bom_material',
    {
      productKeyword: 'PRODUCT',
      oldMaterialKeyword: 'PART',
      newMaterialKeyword: 'OTHERPART',
      quantity: 4,
    },
    actor
  );
  expect(successful).toMatchObject({
    success: true,
    type: 'bom_material_replaced',
    data: { finalQuantity: 4 },
  });
  expect(
    database
      .prepare('SELECT quantity,base_quantity FROM bom_details WHERE bom_id=? AND material_id=305')
      .get(successful.data.bomId)
  ).toMatchObject({ quantity: 8, base_quantity: 2 });
  expect(
    database
      .prepare('SELECT COUNT(*) AS count FROM bom_details WHERE bom_id=? AND material_id=302')
      .get(successful.data.bomId).count
  ).toBe(0);
});

test('material creation uses validated units and the shared material code rule', async () => {
  expect(
    await executeBusinessTool(
      'create_material',
      { name: '螺丝', specs: 'M4', unitName: '不存在' },
      actor
    )
  ).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  expect(CodeGeneratorService.nextCode).not.toHaveBeenCalled();
  const result = await executeBusinessTool(
    'create_material',
    { name: '螺丝', specs: 'M4', unitName: '个', safetyStock: 5 },
    actor
  );
  expect(result).toMatchObject({
    success: true,
    type: 'material_created',
    data: { code: 'M1', name: '螺丝', safetyStock: 5, unit: '个' },
  });
  expect(
    database.prepare("SELECT unit_id,status FROM materials WHERE code='M1'").get()
  ).toMatchObject({ unit_id: 1, status: 1 });
});

test('AI and HTTP create requisitions share precision validation, numbering and authenticated ownership', async () => {
  expect(
    await executeBusinessTool(
      'create_purchase_requisition',
      { materialKeyword: 'PART', quantity: 0.001 },
      actor
    )
  ).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  expect(database.prepare('SELECT COUNT(*) AS count FROM purchase_requisitions').get().count).toBe(
    0
  );
  const created = await executeBusinessTool(
    'create_purchase_requisition',
    { materialKeyword: 'PART', quantity: 2.25 },
    actor
  );
  expect(created).toMatchObject({
    success: true,
    type: 'purchase_requisition_created',
    data: { status: 'draft', requisitionNumber: 'PR1' },
  });
  expect(
    database
      .prepare('SELECT created_by FROM purchase_requisitions WHERE id=?')
      .get(created.data.requisitionId).created_by
  ).toBe(7);
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await controller.createRequisition(
    { ...actor, body: { materials: [{ materialId: 301, quantity: 1.5 }], createdBy: 99 } },
    response
  );
  expect(response.status).toHaveBeenCalledWith(201);
  expect(response.json.mock.calls[0][0]).toMatchObject({
    success: true,
    data: { requisitionNumber: 'PR2' },
  });
  expect(
    database
      .prepare("SELECT created_by FROM purchase_requisitions WHERE requisition_number='PR2'")
      .get().created_by
  ).toBe(7);
});

test.each(['pending', 'submitted', 'approved', '0'])(
  'AI and HTTP cannot delete non-draft requisitions: %s',
  async (status) => {
    database
      .prepare(
        'INSERT INTO purchase_requisitions (id,requisition_number,status,created_by) VALUES (1,?,?,7)'
      )
      .run('PR-STATE', status);
    const result = await executeBusinessTool(
      'delete_purchase_requisition',
      { requisitionNumber: 'PR-STATE' },
      actor
    );
    expect(result).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await controller.deleteRequisition({ ...actor, params: { id: 1 } }, response);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(
      database.prepare('SELECT deleted_at FROM purchase_requisitions WHERE id=1').get().deleted_at
    ).toBeNull();
  }
);

test('draft deletion checks scope and downstream orders, then returns its canonical receipt', async () => {
  database.exec(
    "INSERT INTO purchase_requisitions (id,requisition_number,status,created_by) VALUES (1,'PR-DELETE','draft',7)"
  );
  ScopeGuard.assertAccess.mockResolvedValueOnce(false);
  expect(
    await executeBusinessTool(
      'delete_purchase_requisition',
      { requisitionNumber: 'PR-DELETE' },
      actor
    )
  ).toMatchObject({ success: false, code: 'FORBIDDEN' });
  database.exec("INSERT INTO purchase_orders VALUES (10,1,'draft',NULL)");
  expect(
    await executeBusinessTool(
      'delete_purchase_requisition',
      { requisitionNumber: 'PR-DELETE' },
      actor
    )
  ).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  database.exec("UPDATE purchase_orders SET status='cancelled' WHERE id=10");
  expect(
    await executeBusinessTool(
      'delete_purchase_requisition',
      { requisition_number: 'PR-DELETE' },
      actor
    )
  ).toMatchObject({
    success: true,
    type: 'purchase_requisition_deleted',
    data: { requisitionNumber: 'PR-DELETE', status: 'deleted' },
  });
  expect(
    database.prepare('SELECT deleted_at FROM purchase_requisitions WHERE id=1').get().deleted_at
  ).not.toBeNull();
});

test('plain prose never triggers a write without a provider tool call', async () => {
  client.createChatCompletion.mockResolvedValue({ content: '可添加弹簧数量2', toolCalls: [] });
  const result = await Agent.run({ userPrompt: '在BOM中加一个弹簧数量2', request: actor });
  expect(result.toolUsed).toBeNull();
  expect(pool.getConnection).not.toHaveBeenCalled();
});
