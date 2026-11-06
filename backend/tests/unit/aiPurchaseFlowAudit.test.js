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

const { createAiMaterialSandbox } = require('../helpers/aiMaterialSandbox');
const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const AuditLogService = require('../../src/services/system/AuditLogService');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const PurchaseRequisitionService = require('../../src/services/business/PurchaseRequisitionService');
let sandbox;

beforeEach(() => {
  jest.resetAllMocks();
  sandbox = createAiMaterialSandbox();
  pool.query.mockImplementation(sandbox.pool.query);
  pool.execute.mockImplementation(sandbox.pool.execute);
  pool.getConnection.mockImplementation(sandbox.pool.getConnection);
  PermissionService.getUserPermissions.mockImplementation(
    async (id) => sandbox.permissions.get(Number(id)) || []
  );
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Permissions escaped the purchase transaction');
    return sandbox.permissions.get(Number(id)) || [];
  });
  jest
    .spyOn(DataScopeService, 'getUserDataScope')
    .mockImplementation(async (id) => ({ ...sandbox.scopes.get(Number(id)) }));
  jest.spyOn(DataScopeService, 'loadUserDataScope').mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Scope escaped the purchase transaction');
    return { ...sandbox.scopes.get(Number(id)) };
  });
  AuditLogService.log.mockImplementation(sandbox.recordAudit);
  let sequence = 0;
  CodeGeneratorService.nextCode.mockImplementation(async (type) => {
    if (type !== 'purchase_requisition') throw new Error(`Unexpected numbering type ${type}`);
    return `TEST-PR-${++sequence}`;
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await sandbox.close();
});

const createArgs = (materialKeyword = '300201001', quantity = 7.25) => ({
  materialKeyword,
  quantity,
  remarks: '合成测试补充采购',
});
const create = (args = createArgs(), request = sandbox.actor) =>
  Operations.execute('create_purchase_requisition', args, request);
const confirm = (preview, request = sandbox.actor) =>
  Operations.confirm(preview.operationId, preview.confirmationToken, request);
const requisition = (id) =>
  sandbox.database.prepare('SELECT * FROM purchase_requisitions WHERE id=?').get(id);
const items = (id) =>
  sandbox.database
    .prepare('SELECT * FROM purchase_requisition_items WHERE requisition_id=? ORDER BY id')
    .all(id);

function seedDraft({ status = 'draft', owner = 7 } = {}) {
  sandbox.database
    .prepare(
      'INSERT INTO purchase_requisitions (id,requisition_number,status,created_by,remarks) VALUES (1,?,?,?,?)'
    )
    .run('TEST-PR-DRAFT', status, owner, '历史合成请购');
  sandbox.database
    .prepare(
      `INSERT INTO purchase_requisition_items
       (id,requisition_id,material_id,material_code,material_name,specification,unit,unit_id,quantity)
       VALUES (1,1,102,'300201001','测试RVV电缆','RVV-4C','米',2,7.25)`
    )
    .run();
  return { requisitionNumber: 'TEST-PR-DRAFT' };
}

function assertOtherBusinessUnchanged(before) {
  const after = sandbox.businessSnapshot();
  for (const table of [
    'materials',
    'bom_masters',
    'bom_details',
    'inventory_ledger',
    'inventory_inbound',
    'inventory_inbound_items',
  ]) {
    expect(after[table]).toEqual(before[table]);
  }
}

describe('purchase drafts across products, components and units', () => {
  test.each([
    ['30010110012501', '个', 1],
    ['30010110012501', '个', 2.5],
    ['30010110012501', '个', 250],
    ['300201001', '米', 0.01],
    ['300201001', '米', 7.25],
    ['300201001', '米', 300.5],
    ['300301001', '个', 3],
    ['300301001', '个', 150.25],
    ['300301001', '个', 1000000],
    ['TEST-POWDER', 'kg', 0.25],
    ['TEST-POWDER', 'kg', 3.75],
    ['TEST-POWDER', 'kg', 200],
    ['100302001', '个', 1],
    ['100201001', '个', 2],
    ['100202001', '个', 15],
  ])(
    '%s unit %s quantity %s saves a draft and recoverable receipt',
    async (code, unit, quantity) => {
      const before = sandbox.businessSnapshot();
      const result = await create(createArgs(code, quantity));
      expect(result).toMatchObject({
        success: true,
        type: 'purchase_requisition_created',
        executed: true,
        requiresUserAction: true,
        data: {
          requisitionNumber: 'TEST-PR-1',
          status: 'draft',
          requester: '测试员',
          remarks: '合成测试补充采购',
          items: [{ materialCode: code, unit, quantity }],
        },
      });
      const id = result.data.requisitionId;
      expect(requisition(id)).toMatchObject({ status: 'draft', created_by: 7 });
      expect(items(id)).toHaveLength(1);
      expect(items(id)[0]).toMatchObject({ material_code: code, unit, quantity });
      const stored = sandbox.database
        .prepare('SELECT status,response_json FROM ai_operations WHERE id=?')
        .get(result.operationId);
      expect(stored.status).toBe('completed');
      expect(JSON.parse(stored.response_json).toolResult).toEqual(result);
      expect((await Operations.get(result.operationId, sandbox.actor)).toolResult).toEqual(result);
      expect(result.message).toContain('请核对并提交');
      expect(result.message).not.toContain('确认执行');
      const writerIds = [...new Set(sandbox.businessWrites().map((write) => write.connectionId))];
      expect(writerIds).toEqual([sandbox.connections[1].id]);
      assertOtherBusinessUnchanged(before);
    }
  );

  test('shared creation stores several units with canonical material names and authenticated ownership', async () => {
    const before = sandbox.businessSnapshot();
    const lines = [
      { materialId: 101, quantity: 10, materialName: '错误名称', unit: 'kg', unitId: 3 },
      { materialId: 102, quantity: 2.25, unit: '个', unitId: 1 },
      { materialId: 105, quantity: 0.5, unit: '米', unitId: 2 },
      { materialId: 103, quantity: 5.5 },
    ];
    const result = await PurchaseRequisitionService.create(
      { materials: lines, remarks: '多行合成测试', createdBy: 8, status: 'approved' },
      sandbox.actor
    );
    expect(requisition(result.id)).toMatchObject({ created_by: 7, status: 'draft' });
    expect(items(result.id).map((line) => [line.material_id, line.quantity, line.unit])).toEqual([
      [101, 10, '个'],
      [102, 2.25, '米'],
      [105, 0.5, 'kg'],
      [103, 5.5, '个'],
    ]);
    expect(items(result.id)[0].material_name).toBe('测试塑料上盖');
    assertOtherBusinessUnchanged(before);
  });

  test.each([0, -2, 0.001, NaN, Infinity, 1000001])(
    'invalid AI quantity %s cannot create a requisition',
    async (quantity) => {
      const before = sandbox.businessSnapshot();
      await expect(create(createArgs('300201001', quantity))).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(0);
    }
  );

  test('ambiguous model is rejected while the exact component code remains usable', async () => {
    sandbox.insertMaterial({
      id: 601,
      code: 'TEST-RVV-VARIANT',
      name: '测试RVV电缆',
      specs: 'RVV-4C',
      unit_id: 2,
      status: 1,
    });
    const before = sandbox.businessSnapshot();
    await expect(create(createArgs('RVV-4C'))).rejects.toMatchObject({
      code: 'AMBIGUOUS_MATERIAL',
      transactionCommitted: false,
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    const result = await create(createArgs('300201001'));
    expect(result.data.items[0]).toMatchObject({ materialId: 102, materialCode: '300201001' });
  });
});

const invalidUnits = [
  ['inactive', 'UPDATE units SET status=0 WHERE id=2'],
  ['deleted', "UPDATE units SET deleted_at='2026-01-01' WHERE id=2"],
  ['missing', 'UPDATE materials SET unit_id=999 WHERE id=102'],
  ['unassigned', 'UPDATE materials SET unit_id=NULL WHERE id=102'],
  ['blank name', "UPDATE units SET name=' ' WHERE id=2"],
];

describe('purchase material and unit validity', () => {
  test.each(invalidUnits)('AI rejects an %s unit before business writes', async (_label, sql) => {
    sandbox.database.exec(sql);
    const before = sandbox.businessSnapshot();
    await expect(create()).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('计量单位'),
      transactionCommitted: false,
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(0);
  });

  test.each(invalidUnits)('shared creation rejects an %s unit', async (_label, sql) => {
    sandbox.database.exec(sql);
    const before = sandbox.businessSnapshot();
    await expect(
      PurchaseRequisitionService.create(
        { materials: [{ materialId: 102, quantity: 7.25 }] },
        sandbox.actor
      )
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('计量单位'),
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(0);
  });

  test.each(invalidUnits)(
    'an %s unit invalidates an already prepared purchase',
    async (_label, sql) => {
      const preview = await Operations.prepare(
        'create_purchase_requisition',
        createArgs(),
        sandbox.actor
      );
      sandbox.database.exec(sql);
      const before = sandbox.businessSnapshot();
      await expect(confirm(preview)).rejects.toMatchObject({
        code: 'OPERATION_TARGET_CHANGED',
        transactionCommitted: false,
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(0);
    }
  );

  test('a later invalid line rolls back the whole multi-line request', async () => {
    sandbox.database.exec('UPDATE materials SET status=0 WHERE id=102');
    const before = sandbox.businessSnapshot();
    await expect(
      PurchaseRequisitionService.create(
        {
          materials: [
            { materialId: 101, quantity: 5 },
            { materialId: 102, quantity: 1 },
          ],
        },
        sandbox.actor
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(0);
  });
});

describe('purchase deletion preserves state and downstream business', () => {
  test.each(['pending', 'submitted', 'approved', 'completed', 'cancelled', 'rejected'])(
    'cannot delete a %s requisition',
    async (status) => {
      const args = seedDraft({ status });
      const before = sandbox.businessSnapshot();
      await expect(
        Operations.execute('delete_purchase_requisition', args, sandbox.actor)
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        transactionCommitted: false,
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(0);
    }
  );

  test.each(['draft', 'submitted', 'approved'])(
    'cannot delete a draft requisition with a %s downstream order',
    async (status) => {
      const args = seedDraft();
      sandbox.database.prepare('INSERT INTO purchase_orders VALUES (10,1,?,NULL)').run(status);
      const before = sandbox.businessSnapshot();
      await expect(
        Operations.execute('delete_purchase_requisition', args, sandbox.actor)
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: '采购申请已关联采购订单，不能删除',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(0);
    }
  );

  test.each(['AI', 'shared service'])(
    '%s cannot delete a requisition whose downstream order has no status',
    async (entry) => {
      const args = seedDraft();
      sandbox.database.exec('INSERT INTO purchase_orders VALUES (10,1,NULL,NULL)');
      const before = sandbox.businessSnapshot();
      const deletion =
        entry === 'AI'
          ? Operations.execute('delete_purchase_requisition', args, sandbox.actor)
          : PurchaseRequisitionService.delete(args.requisitionNumber, sandbox.actor, {
              byNumber: true,
            });
      await expect(deletion).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: '采购申请已关联采购订单，不能删除',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(0);
    }
  );

  test.each([
    ['cancelled', null],
    ['approved', '2026-01-01'],
  ])(
    'inactive downstream order %s/%s permits a recoverable soft deletion',
    async (status, deletedAt) => {
      const args = seedDraft();
      sandbox.database
        .prepare('INSERT INTO purchase_orders VALUES (10,1,?,?)')
        .run(status, deletedAt);
      const originalItems = items(1);
      const before = sandbox.businessSnapshot();
      const result = await Operations.execute('delete_purchase_requisition', args, sandbox.actor);
      expect(result).toMatchObject({
        success: true,
        executed: true,
        type: 'purchase_requisition_deleted',
        data: { requisitionId: 1, requisitionNumber: 'TEST-PR-DRAFT', status: 'deleted' },
      });
      expect(requisition(1).deleted_at).not.toBeNull();
      expect(items(1)).toEqual(originalItems);
      expect((await Operations.get(result.operationId, sandbox.actor)).toolResult).toEqual(result);
      assertOtherBusinessUnchanged(before);
    }
  );
});

describe('purchase authorization, rollback and recovery', () => {
  test('create permission revoked before confirmation blocks the business write', async () => {
    const preview = await Operations.prepare(
      'create_purchase_requisition',
      createArgs(),
      sandbox.actor
    );
    sandbox.permissions.set(7, ['purchase:requisitions:query']);
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      transactionCommitted: false,
    });
    expect(sandbox.businessWrites()).toHaveLength(0);
  });

  test('another owner or changed scope cannot delete or recover a draft', async () => {
    const args = seedDraft({ owner: 8 });
    await expect(
      Operations.execute('delete_purchase_requisition', args, sandbox.actor)
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    sandbox.database.exec('UPDATE purchase_requisitions SET created_by=7 WHERE id=1');
    const preview = await Operations.prepare('delete_purchase_requisition', args, sandbox.actor);
    sandbox.scopes.set(7, { ...sandbox.scopes.get(7), departmentIds: [11] });
    await expect(confirm(preview)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      transactionCommitted: false,
    });
    await expect(Operations.get(preview.operationId, sandbox.actor)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(requisition(1).deleted_at).toBeNull();
    expect(sandbox.businessWrites()).toHaveLength(0);
  });

  test('detail insertion failure rolls back header and can be retried as a fresh request', async () => {
    const before = sandbox.businessSnapshot();
    sandbox.faults.query = (sql) =>
      /INSERT INTO purchase_requisition_items/i.test(sql)
        ? Object.assign(new Error('Synthetic purchase detail failure'), {
            code: 'TEST_WRITE_FAILED',
          })
        : null;
    await expect(create()).rejects.toMatchObject({
      code: 'TEST_WRITE_FAILED',
      transactionCommitted: false,
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    delete sandbox.faults.query;
    expect((await create()).data.status).toBe('draft');
    expect(sandbox.businessSnapshot().purchase_requisitions).toHaveLength(1);
  });

  test('deletion write failure keeps the original requisition and detail history', async () => {
    const args = seedDraft();
    const before = sandbox.businessSnapshot();
    sandbox.faults.query = (sql) =>
      /^\s*UPDATE\s+`purchase_requisitions`/i.test(sql)
        ? Object.assign(new Error('Synthetic delete failure'), { code: 'TEST_WRITE_FAILED' })
        : null;
    await expect(
      Operations.execute('delete_purchase_requisition', args, sandbox.actor)
    ).rejects.toMatchObject({
      code: 'TEST_WRITE_FAILED',
      transactionCommitted: false,
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
  });

  test.each(['create_purchase_requisition', 'delete_purchase_requisition'])(
    '%s lost commit acknowledgement recovers once without repeated business writes',
    async (tool) => {
      const args = tool === 'create_purchase_requisition' ? createArgs() : seedDraft();
      const preview = await Operations.prepare(tool, args, sandbox.actor);
      sandbox.faults.commitResponseLost = true;
      await expect(confirm(preview)).rejects.toMatchObject({
        code: 'ECONNRESET',
        operationId: preview.operationId,
        transactionCommitted: null,
      });
      const writes = sandbox.businessWrites().length;
      const recovered = await Operations.get(preview.operationId, sandbox.actor);
      expect(recovered.toolResult).toMatchObject({ success: true, executed: true });
      expect(await confirm(preview)).toEqual(recovered);
      expect(sandbox.businessWrites()).toHaveLength(writes);
      const otherUser = { ...sandbox.actor, user: { id: 8, tokenVersion: 0 } };
      await expect(Operations.get(preview.operationId, otherUser)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      if (tool === 'create_purchase_requisition')
        expect(sandbox.businessSnapshot().purchase_requisitions).toHaveLength(1);
      else expect(requisition(1).deleted_at).not.toBeNull();
    }
  );
});
