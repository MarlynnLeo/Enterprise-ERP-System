// Material/BOM services, numbering and operation hashing stay real; only external
// database, authorization and auditing adapters use the isolated SQLite sandbox.
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn(), isAdmin: jest.fn(), getUserRolePermissions: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));

const { createAiMaterialSandbox } = require('../helpers/aiMaterialSandbox');
const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const AuditLogService = require('../../src/services/system/AuditLogService');
const bomService = require('../../src/services/bomService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
let sandbox;

beforeEach(() => {
  jest.resetAllMocks();
  sandbox = createAiMaterialSandbox();
  pool.query.mockImplementation(sandbox.pool.query);
  pool.execute.mockImplementation(sandbox.pool.execute);
  pool.getConnection.mockImplementation(sandbox.pool.getConnection);
  PermissionService.getUserPermissions.mockImplementation(async id => sandbox.permissions.get(Number(id)) || []);
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Permission check escaped the transaction');
    return sandbox.permissions.get(Number(id)) || [];
  });
  jest.spyOn(DataScopeService, 'getUserDataScope').mockImplementation(async id => ({ ...sandbox.scopes.get(Number(id)) }));
  jest.spyOn(DataScopeService, 'loadUserDataScope').mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Scope check escaped the transaction');
    return { ...sandbox.scopes.get(Number(id)) };
  });
  AuditLogService.log.mockImplementation(sandbox.recordAudit);
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
  sandbox.database.exec("INSERT INTO units VALUES(4,'套','SET',1,NULL)");
});
afterEach(async () => { jest.restoreAllMocks(); await sandbox.close(); });

const materialByCode = code => sandbox.database.prepare('SELECT * FROM materials WHERE code=?').get(code);
const linesFor = id => sandbox.database.prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id').all(id);
function comparableLines(rows) {
  const byId = new Map(rows.map(row => [row.id, row]));
  return rows.map(({ id, bom_id, parent_id, ...row }) => ({ ...row,
    parentMaterialId: byId.get(parent_id)?.material_id || 0 })).sort((a, b) => a.material_id - b.material_id);
}
const cloneArgs = overrides => ({ newSpecs: 'KTC-50 ATTR26', sourceProductKeyword: '100302001', ...overrides });

test.each([
  ['explicit unit and stock', { unitName: '套', safetyStock: 11 }, 4, '套', 11],
  ['explicit zero stock', { unitName: '套', safetyStock: 0 }, 4, '套', 0],
  ['only explicit unit', { unitName: '套' }, 4, '套', 3],
  ['only explicit stock', { safetyStock: 11 }, 1, '个', 11],
  ['no explicit overrides', {}, 1, '个', 3],
])('%s agree across preview, saved master, committed receipt and repeated confirmation', async (_label, overrides, unitId, unit, stock) => {
  const before = sandbox.businessSnapshot();
  const sourceLines = linesFor(101);
  const preview = await Operations.prepare('clone_material_and_bom', cloneArgs(overrides), sandbox.actor);
  expect(preview.data.newMaterial).toMatchObject({ specs: 'KTC-50 ATTR26', unit, safetyStock: stock });
  expect(sandbox.businessSnapshot()).toEqual(before);
  const stored = sandbox.database.prepare('SELECT args_json,snapshot_json FROM ai_operations WHERE id=?').get(preview.operationId);
  const savedArgs = JSON.parse(stored.args_json);
  expect(savedArgs).toMatchObject(overrides);
  if (Object.keys(overrides).length) {
    const snapshot = JSON.parse(stored.snapshot_json);
    expect(snapshot.materialCreation.materialAttributes).toEqual({ unit_id: unitId, safety_stock: stock });
    expect(snapshot.materialCreation.unit.id).toBe(unitId);
  }
  const confirmed = await Operations.confirm(preview.operationId, preview.confirmationToken, sandbox.actor);
  const receipt = confirmed.toolResult;
  expect(receipt).toMatchObject({ executed: true, data: { newMaterial: { unit, safetyStock: stock },
    sourceMaterial: { unit: '个' }, referenceMother: { unit: '个' }, approvalStatus: 'unapproved' } });
  const created = materialByCode(receipt.data.newMaterial.code);
  expect(created).toMatchObject({ unit_id: unitId, safety_stock: stock, category_id: 11, product_category_id: 1 });
  expect(comparableLines(linesFor(receipt.data.bomId))).toEqual(comparableLines(sourceLines));
  expect(linesFor(101)).toEqual(sourceLines);
  expect(materialByCode('100302001')).toEqual(before.materials.find(row => row.code === '100302001'));
  const after = sandbox.businessSnapshot();
  expect((await Operations.get(preview.operationId, sandbox.actor)).toolResult).toEqual(receipt);
  expect(await Operations.confirm(preview.operationId, preview.confirmationToken, sandbox.actor)).toEqual(confirmed);
  expect(sandbox.businessSnapshot()).toEqual(after);
  expect(sandbox.businessWrites().filter(entry => /INSERT INTO materials\b/i.test(entry.sql))).toHaveLength(1);
});

test.each([{ unitName: '套' }, { safetyStock: 7 }, { unitName: '套', safetyStock: 0 }])(
  'a unit/stock-only override %p preserves the historical clone code namespace', async overrides => {
    sandbox.database.prepare('UPDATE categories SET code=? WHERE id=?').run('199999', 11);
    const receipt = await Operations.execute('clone_material_and_bom', cloneArgs(overrides), sandbox.actor);
    expect(receipt.data.newMaterial.code).toBe('100302002');
    expect(materialByCode(receipt.data.newMaterial.code).category_id).toBe(11);
  }
);

test('an explicit classification still selects the real category namespace alongside unit and stock overrides', async () => {
  sandbox.database.prepare('UPDATE categories SET code=? WHERE id=?').run('199999', 11);
  const receipt = await Operations.execute('clone_material_and_bom', cloneArgs({ categoryKeyword: '199999', unitName: '套', safetyStock: 7 }), sandbox.actor);
  expect(receipt.data.newMaterial).toMatchObject({ code: '199999001', unit: '套', safetyStock: 7 });
  expect(materialByCode('199999001')).toMatchObject({ category_id: 11, unit_id: 4, safety_stock: 7 });
});

test.each([{}, { unitName: '套' }])('an unspecified nullable legacy stock %p remains unchanged across preview and receipt', async overrides => {
  sandbox.database.prepare('UPDATE materials SET safety_stock=NULL WHERE id=?').run(1);
  const preview = await Operations.prepare('clone_material_and_bom', cloneArgs(overrides), sandbox.actor);
  expect(preview.data.newMaterial.safetyStock).toBeNull();
  const confirmed = await Operations.confirm(preview.operationId, preview.confirmationToken, sandbox.actor);
  expect(confirmed.toolResult.data.newMaterial.safetyStock).toBeNull();
  expect(materialByCode(confirmed.toolResult.data.newMaterial.code).safety_stock).toBeNull();
});

test.each(['不存在的单位', 'disabled', '重复单位'])('invalid requested unit %s cannot create a material or BOM', async unitName => {
  sandbox.database.exec("INSERT INTO units VALUES(5,'disabled','OLD',0,NULL),(6,'重复单位','DUP1',1,NULL),(7,'重复单位','DUP2',1,NULL)");
  const before = sandbox.businessSnapshot();
  await expect(Operations.execute('clone_material_and_bom', cloneArgs({ unitName, safetyStock: 7 }), sandbox.actor))
    .rejects.toMatchObject({ code: 'VALIDATION_ERROR', transactionCommitted: false });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(sandbox.businessWrites()).toHaveLength(0);
});

test('a selected unit change after preview invalidates confirmation without writing business data', async () => {
  const preview = await Operations.prepare('clone_material_and_bom', cloneArgs({ unitName: '套', safetyStock: 7 }), sandbox.actor);
  sandbox.database.prepare('UPDATE units SET name=? WHERE id=?').run('新版套', 4);
  const before = sandbox.businessSnapshot();
  await expect(Operations.confirm(preview.operationId, preview.confirmationToken, sandbox.actor))
    .rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED', transactionCommitted: false });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(sandbox.businessWrites()).toHaveLength(0);
});

test('the preview hash includes the final explicit stock value used by the writer', async () => {
  const preview = await Operations.prepare('clone_material_and_bom', cloneArgs({ unitName: '套', safetyStock: 7 }), sandbox.actor);
  const record = sandbox.database.prepare('SELECT args_json FROM ai_operations WHERE id=?').get(preview.operationId);
  const corrupted = { ...JSON.parse(record.args_json), safetyStock: 9 };
  sandbox.database.prepare('UPDATE ai_operations SET args_json=? WHERE id=?').run(JSON.stringify(corrupted), preview.operationId);
  const before = sandbox.businessSnapshot();
  await expect(Operations.confirm(preview.operationId, preview.confirmationToken, sandbox.actor))
    .rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED', transactionCommitted: false });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(sandbox.businessWrites()).toHaveLength(0);
});

