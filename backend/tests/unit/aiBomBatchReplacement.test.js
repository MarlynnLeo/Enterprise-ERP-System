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
const bomService = require('../../src/services/bomService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const { resolveTargets } = require('../../src/services/ai/AIMutationTargets');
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
    if (!connection.active) throw new Error('Permissions escaped the transaction');
    return sandbox.permissions.get(Number(id)) || [];
  });
  jest
    .spyOn(DataScopeService, 'getUserDataScope')
    .mockImplementation(async (id) => ({ ...sandbox.scopes.get(Number(id)) }));
  jest.spyOn(DataScopeService, 'loadUserDataScope').mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Scope escaped the transaction');
    return { ...sandbox.scopes.get(Number(id)) };
  });
  AuditLogService.log.mockImplementation(sandbox.recordAudit);
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
  for (const [id, code, name] of [
    [211, 'PEDAL-YELLOW', '踏板（嫩黄）'],
    [212, 'PEDAL-BLUE', '踏板（嫩蓝）'],
    [213, 'PEDAL-GRAY', '踏板（灰色）'],
  ])
    sandbox.insertMaterial({ id, code, name, specs: 'HRF-HD62', unit_id: 1, status: 1 });
  sandbox.database.exec(`
    INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (70011,103,211,2,2,1,1,0),(70012,103,212,3,3,1,1,0);
  `);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await sandbox.close();
});

const linesFor = (id) =>
  sandbox.database.prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id').all(id);
const draftHeader = (id) =>
  sandbox.database.prepare('SELECT * FROM bom_masters WHERE id=?').get(id);
const cloneDraft = () =>
  Operations.execute('clone_material_and_bom', { newSpecs: 'HRF-HD6 BF01' }, sandbox.actor);
const replaceArgs = (cloned, overrides = {}) => ({
  productKeyword: cloned.data.newMaterial.code,
  oldMaterialKeywords: ['PEDAL-YELLOW', 'PEDAL-BLUE'],
  newMaterialKeyword: 'PEDAL-GRAY',
  ...overrides,
});
const replace = (args) => Operations.execute('replace_bom_material', args, sandbox.actor);
const twoGrayLocations = async () => {
  sandbox.database.exec(
    "UPDATE bom_details SET remark='line:13' WHERE id=70011; UPDATE bom_details SET remark='line:29' WHERE id=70012"
  );
  const cloned = await cloneDraft();
  await replace(replaceArgs(cloned));
  return cloned;
};
const addNewerDraft = (cloned) => {
  const original = draftHeader(cloned.data.bomId);
  const inserted = sandbox.database
    .prepare(
      `
    INSERT INTO bom_masters (product_id,version,status,approved_by,created_by,updated_by)
      VALUES (?,'V1.2',1,NULL,'operator','operator')
  `
    )
    .run(original.product_id);
  const id = Number(inserted.lastInsertRowid);
  const columns = [
    'bom_id',
    'material_id',
    'position',
    'quantity',
    'base_quantity',
    'is_critical',
    'unit_id',
    'remark',
    'level',
    'parent_id',
    'has_sub_bom',
    'ref_bom_id',
  ];
  const insertLine = sandbox.database.prepare(
    `INSERT INTO bom_details (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`
  );
  const ids = new Map();
  for (const line of linesFor(cloned.data.bomId).sort(
    (left, right) => left.level - right.level || left.id - right.id
  )) {
    const values = columns.map((column) =>
      column === 'bom_id'
        ? id
        : column === 'parent_id'
          ? line.parent_id
            ? ids.get(line.parent_id)
            : 0
          : (line[column] ?? null)
    );
    const saved = insertLine.run(...values);
    ids.set(line.id, Number(saved.lastInsertRowid));
  }
  return id;
};

describe('an explicitly selected BOM remains the write target', () => {
  test('all four BOM writers edit the selected older active draft and leave the newer one untouched', async () => {
    const cloned = await cloneDraft();
    const newestId = addNewerDraft(cloned);
    const untouched = { header: draftHeader(newestId), lines: linesFor(newestId) };
    for (const [tool, args] of [
      ['update_bom_material_quantity', { materialKeyword: 'PEDAL-YELLOW', newQuantity: 5 }],
      ['add_bom_material', { materialKeyword: 'PEDAL-GRAY', quantity: 2 }],
      [
        'replace_bom_material',
        { oldMaterialKeyword: 'PEDAL-BLUE', newMaterialKeyword: 'PEDAL-GRAY' },
      ],
      ['delete_bom_material', { materialKeyword: 'PEDAL-YELLOW' }],
    ]) {
      const result = await Operations.execute(
        tool,
        {
          productKeyword: cloned.data.newMaterial.code,
          bomId: cloned.data.bomId,
          ...args,
        },
        sandbox.actor
      );
      expect(result.data.bomId).toBe(cloned.data.bomId);
      expect({ header: draftHeader(newestId), lines: linesFor(newestId) }).toEqual(untouched);
      expect(draftHeader(cloned.data.bomId)).toMatchObject({ status: 1, approved_by: null });
    }
    const saved = linesFor(cloned.data.bomId);
    expect(saved.some((line) => [211, 212].includes(line.material_id))).toBe(false);
    expect(saved.find((line) => line.material_id === 213)).toMatchObject({
      quantity: 3,
      base_quantity: 1,
    });
  });

  test('a pin belonging to another product cannot redirect any business write', async () => {
    const cloned = await cloneDraft();
    const other = await Operations.execute(
      'clone_material_and_bom',
      { newSpecs: 'KTC-50 BF06' },
      sandbox.actor
    );
    const before = sandbox.businessSnapshot();
    const writes = sandbox.businessWrites().length;
    await expect(
      Operations.execute(
        'update_bom_material_quantity',
        {
          productKeyword: cloned.data.newMaterial.code,
          bomId: other.data.bomId,
          materialKeyword: 'PEDAL-YELLOW',
          newQuantity: 4,
        },
        sandbox.actor
      )
    ).rejects.toMatchObject({ code: 'BOM_TARGET_NOT_FOUND' });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writes);
  });

  test('an archived pin is rejected even when the same product has another active draft', async () => {
    const cloned = await cloneDraft();
    addNewerDraft(cloned);
    sandbox.database.prepare('UPDATE bom_masters SET status=2 WHERE id=?').run(cloned.data.bomId);
    const before = sandbox.businessSnapshot();
    const writes = sandbox.businessWrites().length;
    await expect(
      replace({
        ...replaceArgs(cloned),
        bomId: cloned.data.bomId,
      })
    ).rejects.toMatchObject({ code: 'BOM_TARGET_NOT_FOUND' });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writes);
  });

  test('a nonexistent pin never falls back to the latest draft', async () => {
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    const writes = sandbox.businessWrites().length;
    await expect(replace({ ...replaceArgs(cloned), bomId: 99999999 })).rejects.toMatchObject({
      code: 'BOM_TARGET_NOT_FOUND',
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writes);
  });

  test('invalid explicit pins fail without being treated as an omitted field', async () => {
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    const writes = sandbox.businessWrites().length;
    for (const bomId of [
      null,
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      await expect(replace({ ...replaceArgs(cloned), bomId })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(writes);
    }
  });

  test('omitting the pin retains the latest-active-draft selection', async () => {
    const cloned = await cloneDraft();
    const original = { header: draftHeader(cloned.data.bomId), lines: linesFor(cloned.data.bomId) };
    const newestId = addNewerDraft(cloned);
    const result = await Operations.execute(
      'update_bom_material_quantity',
      {
        productKeyword: cloned.data.newMaterial.code,
        materialKeyword: 'PEDAL-YELLOW',
        newQuantity: 7,
      },
      sandbox.actor
    );
    expect(result.data.bomId).toBe(newestId);
    expect(linesFor(newestId).find((line) => line.material_id === 211)).toMatchObject({
      quantity: 14,
      base_quantity: 2,
    });
    expect({ header: draftHeader(cloned.data.bomId), lines: linesFor(cloned.data.bomId) }).toEqual(
      original
    );
  });
});

describe('explicit replacement of all engineering occurrences', () => {
  test('both gray positions change back to blue with remarks and per-position quantities intact', async () => {
    const cloned = await twoGrayLocations();
    const result = await replace({
      productKeyword: cloned.data.newMaterial.code,
      oldMaterialKeywords: ['PEDAL-GRAY'],
      newMaterialKeyword: 'PEDAL-BLUE',
      allOccurrences: true,
    });
    expect(result.data).toMatchObject({ replacedCount: 2, mergedCount: 0, finalQuantity: 2 });
    expect(
      linesFor(result.data.bomId)
        .filter((line) => line.material_id === 212)
        .map((line) => [line.remark, line.quantity, line.base_quantity])
    ).toEqual([
      ['line:13', 2, 2],
      ['line:29', 3, 3],
    ]);
    expect(linesFor(result.data.bomId).some((line) => line.material_id === 213)).toBe(false);
    const stored = sandbox.database
      .prepare('SELECT args_json FROM ai_operations WHERE id=?')
      .get(result.operationId);
    expect(JSON.parse(stored.args_json)).toMatchObject({
      oldMaterialKeywords: ['PEDAL-GRAY'],
      allOccurrences: true,
    });
    expect(draftHeader(result.data.bomId)).toMatchObject({ status: 1, approved_by: null });
  });

  test('the legacy singular field can explicitly select every occurrence of its exact code', async () => {
    const cloned = await twoGrayLocations();
    const result = await replace({
      productKeyword: cloned.data.newMaterial.code,
      oldMaterialKeyword: 'PEDAL-GRAY',
      newMaterialKeyword: 'PEDAL-BLUE',
      allOccurrences: true,
    });
    expect(result).toMatchObject({
      success: true,
      executed: true,
      data: { replacedCount: 2, finalQuantity: 2 },
    });
    expect(result.data.oldMaterials).toHaveLength(2);
    expect(linesFor(result.data.bomId).filter((line) => line.material_id === 212)).toHaveLength(2);
    expect(
      JSON.parse(
        sandbox.database
          .prepare('SELECT args_json FROM ai_operations WHERE id=?')
          .get(result.operationId).args_json
      ).oldMaterialKeyword
    ).toBe('PEDAL-GRAY');
  });

  test.each([undefined, false])(
    'allOccurrences=%s retains the existing ambiguity protection with no business writes',
    async (allOccurrences) => {
      const cloned = await twoGrayLocations();
      const before = sandbox.businessSnapshot();
      const writes = sandbox.businessWrites().length;
      await expect(
        replace({
          productKeyword: cloned.data.newMaterial.code,
          oldMaterialKeyword: 'PEDAL-GRAY',
          newMaterialKeyword: 'PEDAL-BLUE',
          ...(allOccurrences === undefined ? {} : { allOccurrences }),
        })
      ).rejects.toMatchObject({ code: 'AMBIGUOUS_BOM_MATERIAL' });
      expect(sandbox.businessSnapshot()).toEqual(before);
      expect(sandbox.businessWrites()).toHaveLength(writes);
    }
  );

  test('a shared material name never expands across different codes even with allOccurrences requested', async () => {
    const cloned = await twoGrayLocations();
    sandbox.insertMaterial({
      id: 321,
      code: 'OTHER-GRAY',
      name: '踏板（灰色）',
      specs: 'OTHER-MODEL',
      unit_id: 1,
      status: 1,
    });
    sandbox.database
      .prepare(
        'INSERT INTO bom_details (bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id) VALUES (?,321,1,1,1,1,0)'
      )
      .run(cloned.data.bomId);
    const before = sandbox.businessSnapshot();
    const writes = sandbox.businessWrites().length;
    await expect(
      replace({
        productKeyword: cloned.data.newMaterial.code,
        oldMaterialKeywords: ['踏板（灰色）'],
        newMaterialKeyword: 'PEDAL-BLUE',
        allOccurrences: true,
      })
    ).rejects.toMatchObject({ code: 'EXACT_BOM_MATERIAL_CODE_REQUIRED' });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writes);
  });

  test('duplicate case variants of a source code are expanded and counted only once', async () => {
    const cloned = await twoGrayLocations();
    const result = await replace({
      productKeyword: cloned.data.newMaterial.code,
      oldMaterialKeywords: ['PEDAL-GRAY', 'pedal-gray'],
      newMaterialKeyword: 'PEDAL-BLUE',
      allOccurrences: true,
    });
    expect(result.data).toMatchObject({ replacedCount: 2, finalQuantity: 2 });
    expect(
      linesFor(result.data.bomId)
        .filter((line) => line.material_id === 212)
        .map((line) => line.quantity / line.base_quantity)
    ).toEqual([1, 1]);
    expect(
      JSON.parse(
        sandbox.database
          .prepare('SELECT args_json FROM ai_operations WHERE id=?')
          .get(result.operationId).args_json
      ).oldMaterialKeywords
    ).toEqual(['PEDAL-GRAY']);
  });

  test('an explicit new quantity still applies per engineering occurrence', async () => {
    const cloned = await twoGrayLocations();
    const result = await replace({
      productKeyword: cloned.data.newMaterial.code,
      oldMaterialKeywords: ['PEDAL-GRAY'],
      newMaterialKeyword: 'PEDAL-BLUE',
      allOccurrences: true,
      quantity: 2.5,
    });
    expect(result.data).toMatchObject({ replacedCount: 2, finalQuantity: 5 });
    expect(
      linesFor(result.data.bomId)
        .filter((line) => line.material_id === 212)
        .map((line) => [line.remark, line.quantity, line.base_quantity])
    ).toEqual([
      ['line:13', 5, 2],
      ['line:29', 7.5, 3],
    ]);
  });
});

describe('automatic multi-part replacement on a freshly cloned BOM draft', () => {
  test('both colors change in one save with different bases and the exact original total', async () => {
    const cloned = await cloneDraft();
    const original = linesFor(cloned.data.bomId);
    const args = replaceArgs(cloned);
    const preview = await resolveTargets('replace_bom_material', args, {
      connection: sandbox.pool,
    });
    const result = await replace(args);
    expect(result).toMatchObject({
      success: true,
      executed: true,
      data: {
        bomId: cloned.data.bomId,
        approvalStatus: 'unapproved',
        replacedCount: 2,
        mergedCount: 1,
        finalQuantity: 2,
        newMaterial: { code: 'PEDAL-GRAY', quantity: 2 },
      },
    });
    expect(result.data.oldMaterials).toEqual(preview.data.oldMaterials);
    expect(result.data.replacementGroups).toEqual(preview.data.replacementGroups);
    const lines = linesFor(result.data.bomId);
    expect(lines.filter((line) => line.material_id === 213)).toEqual([
      expect.objectContaining({ quantity: 4, base_quantity: 2, unit_id: 1, parent_id: 0 }),
    ]);
    expect(lines.some((line) => [211, 212].includes(line.material_id))).toBe(false);
    expect(
      lines
        .filter((line) => ![211, 212, 213].includes(line.material_id))
        .map(({ id, parent_id, ...line }) => ({ ...line, hasParent: parent_id !== 0 }))
    ).toEqual(
      original
        .filter((line) => ![211, 212].includes(line.material_id))
        .map(({ id, parent_id, ...line }) => ({ ...line, hasParent: parent_id !== 0 }))
    );
    expect(draftHeader(result.data.bomId)).toMatchObject({
      status: 1,
      approved_by: null,
      approved_at: null,
    });
    expect(linesFor(103).filter((line) => [211, 212].includes(line.material_id))).toHaveLength(2);
  });

  test('an existing gray row joins the sum while keeping its original base', async () => {
    sandbox.database.exec(
      'INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id) VALUES (70013,103,213,5,10,1,1,0)'
    );
    const cloned = await cloneDraft();
    const result = await replace(replaceArgs(cloned));
    expect(result.data).toMatchObject({ finalQuantity: 2.5, mergedCount: 2, replacedCount: 2 });
    expect(linesFor(result.data.bomId).filter((line) => line.material_id === 213)).toEqual([
      expect.objectContaining({ quantity: 25, base_quantity: 10 }),
    ]);
  });

  test('legacy single replacements remain usable when the second color targets the same gray material', async () => {
    const cloned = await cloneDraft();
    const base = { productKeyword: cloned.data.newMaterial.code, newMaterialKeyword: 'PEDAL-GRAY' };
    const first = await replace({ ...base, oldMaterialKeyword: 'PEDAL-YELLOW' });
    const second = await replace({ ...base, oldMaterialKeyword: 'PEDAL-BLUE' });
    expect(first.data).toMatchObject({ oldMaterial: { code: 'PEDAL-YELLOW' }, finalQuantity: 1 });
    expect(second.data).toMatchObject({
      oldMaterial: { code: 'PEDAL-BLUE' },
      finalQuantity: 2,
      mergedCount: 1,
    });
    expect(linesFor(second.data.bomId).filter((line) => line.material_id === 213)).toHaveLength(1);
  });

  test('duplicate aliases of the same source do not duplicate its quantity', async () => {
    const cloned = await cloneDraft();
    const result = await replace(
      replaceArgs(cloned, { oldMaterialKeywords: ['PEDAL-YELLOW', '踏板（嫩黄）', 'PEDAL-BLUE'] })
    );
    expect(result.data).toMatchObject({ replacedCount: 2, finalQuantity: 2 });
    expect(linesFor(result.data.bomId).filter((line) => line.material_id === 213)).toHaveLength(1);
  });

  test('an explicit batch quantity applies to each selected source', async () => {
    const cloned = await cloneDraft();
    const result = await replace(replaceArgs(cloned, { quantity: 2.25 }));
    expect(result.data).toMatchObject({ finalQuantity: 4.5, newMaterial: { quantity: 4.5 } });
    expect(linesFor(result.data.bomId).find((line) => line.material_id === 213)).toMatchObject({
      quantity: 9,
      base_quantity: 2,
    });
    expect(result.data.oldMaterials.map((line) => line.replacementQuantity)).toEqual([2.25, 2.25]);
  });

  test.each([
    ['position', "'LEFT'", "'RIGHT'"],
    ['remark', "'装配左侧'", "'装配右侧'"],
    ['is_critical', '1', '0'],
  ])('different %s values retain separate engineering rows', async (field, first, second) => {
    sandbox.database.exec(
      `UPDATE bom_details SET ${field}=${first} WHERE id=70011; UPDATE bom_details SET ${field}=${second} WHERE id=70012`
    );
    const cloned = await cloneDraft();
    const originals = linesFor(cloned.data.bomId).filter((line) =>
      [211, 212].includes(line.material_id)
    );
    const result = await replace(replaceArgs(cloned));
    const rows = linesFor(result.data.bomId).filter((line) => line.material_id === 213);
    expect(rows).toHaveLength(2);
    expect(rows.map((line) => line[field])).toEqual(originals.map((line) => line[field]));
    expect(rows.map((line) => [line.quantity, line.base_quantity])).toEqual([
      [2, 2],
      [3, 3],
    ]);
    expect(result.data).toMatchObject({ mergedCount: 0, finalQuantity: 2 });
  });

  test('distinct parent branches retain their positions rather than merging across the tree', async () => {
    sandbox.database.exec('UPDATE bom_details SET parent_id=10030,level=2 WHERE id=70012');
    const cloned = await cloneDraft();
    const result = await replace(replaceArgs(cloned));
    const rows = linesFor(result.data.bomId).filter((line) => line.material_id === 213);
    expect(rows).toHaveLength(2);
    expect(rows.map((line) => line.level)).toEqual([1, 2]);
    const parent = linesFor(result.data.bomId).find((line) => line.material_id === 201);
    expect(rows[1].parent_id).toBe(parent.id);
    expect(result.data.replacementGroups.map((group) => group.quantity)).toEqual([1, 1]);
  });

  test('a source missing from the selected draft prevents every business write', async () => {
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    const writeCount = sandbox.businessWrites().length;
    await expect(
      replace(replaceArgs(cloned, { oldMaterialKeywords: ['PEDAL-YELLOW', 'NO-SUCH-PART'] }))
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writeCount);
  });

  test('different units without an explicit quantity prevent the complete batch', async () => {
    const cloned = await cloneDraft();
    sandbox.database.exec('UPDATE materials SET unit_id=2 WHERE id=213');
    const before = sandbox.businessSnapshot();
    const writeCount = sandbox.businessWrites().length;
    await expect(replace(replaceArgs(cloned))).rejects.toMatchObject({
      message: '替换物料的计量单位不同，请明确新的单台用量',
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writeCount);
  });

  test('a gray target with an incompatible child structure is rejected before writing', async () => {
    sandbox.database.exec(`
      INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES (70013,103,213,1,1,1,1,0),(70014,103,104,1,1,1,2,70013);
    `);
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    const writeCount = sandbox.businessWrites().length;
    await expect(replace(replaceArgs(cloned))).rejects.toMatchObject({
      code: 'INCOMPATIBLE_BOM_REPLACEMENT',
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writeCount);
  });

  test('an ancestor and its child cannot be replaced as independent sources', async () => {
    sandbox.database.exec('UPDATE bom_details SET parent_id=70011,level=2 WHERE id=70012');
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    await expect(replace(replaceArgs(cloned))).rejects.toMatchObject({
      message: '不能同时替换互为父子级的BOM明细',
      code: 'INCOMPATIBLE_BOM_REPLACEMENT',
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
  });

  test('a failure while inserting the second engineering position rolls back all replaced rows', async () => {
    sandbox.database.exec(
      "UPDATE bom_details SET position='LEFT' WHERE id=70011; UPDATE bom_details SET position='RIGHT' WHERE id=70012"
    );
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    let inserted = 0;
    sandbox.faults.query = (sql, parameters) => {
      if (/^\s*INSERT INTO bom_details\b/i.test(sql) && parameters[1] === 213 && ++inserted === 2)
        return Object.assign(new Error('Synthetic second position insertion failure'), {
          code: 'BATCH_INSERT_FAILED',
        });
      return null;
    };
    await expect(replace(replaceArgs(cloned))).rejects.toMatchObject({
      code: 'BATCH_INSERT_FAILED',
      transactionCommitted: false,
    });
    expect(inserted).toBe(2);
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(draftHeader(cloned.data.bomId)).toMatchObject({ approved_by: null, status: 1 });
  });

  test('a batch prepared before a source quantity change is refused without overwriting the new value', async () => {
    const cloned = await cloneDraft();
    const preview = await Operations.prepare(
      'replace_bom_material',
      replaceArgs(cloned),
      sandbox.actor
    );
    sandbox.database
      .prepare('UPDATE bom_details SET quantity=8 WHERE bom_id=? AND material_id=212')
      .run(cloned.data.bomId);
    const before = sandbox.businessSnapshot();
    const writeCount = sandbox.businessWrites().length;
    await expect(
      Operations.confirm(preview.operationId, preview.confirmationToken, sandbox.actor)
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED', statusCode: 409 });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(sandbox.businessWrites()).toHaveLength(writeCount);
  });

  test('permissions and inventory remain intact for an automatic batch', async () => {
    const cloned = await cloneDraft();
    const before = sandbox.businessSnapshot();
    const result = await replace(replaceArgs(cloned));
    const after = sandbox.businessSnapshot();
    for (const table of [
      'materials',
      'inventory_ledger',
      'inventory_inbound',
      'inventory_inbound_items',
    ])
      expect(after[table]).toEqual(before[table]);
    expect(draftHeader(result.data.bomId).approved_by).toBeNull();
    sandbox.permissions.set(7, []);
    const protectedSnapshot = sandbox.businessSnapshot();
    await expect(
      replace({
        productKeyword: cloned.data.newMaterial.code,
        oldMaterialKeyword: 'PEDAL-GRAY',
        newMaterialKeyword: 'PEDAL-YELLOW',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(sandbox.businessSnapshot()).toEqual(protectedSnapshot);
  });

  test('the captured 53-line draft shape keeps both gray engineering lines and its reference mother unchanged', async () => {
    // Only the two reported pedals and their metadata mirror the local read-only
    // capture; the remaining 51 rows are synthetic, isolated test materials.
    sandbox.database.exec("UPDATE units SET name='个',code='PCS' WHERE id=2");
    for (const [id, code, name, specs] of [
      [17433, '105224371', '脚踏开关', 'HRF-HD62YBW6 VVW'],
      [17434, '105224076', '脚踏开关', 'HRF-HD62YBW6'],
      [11310, '3001023021', '踏板嫩蓝', 'HRF-M3 PANTONE3105U'],
      [11311, '3001023022', '踏板嫩黄', 'HRF-M3 PANTONE101U'],
      [11328, '3001023026', '灰色踏板', 'HRF-M3'],
    ])
      sandbox.insertMaterial({ id, code, name, specs, unit_id: 2, status: 1 });
    sandbox.database.exec(`
      INSERT INTO bom_masters (id,product_id,version,status,approved_by,created_by,updated_by)
        VALUES (4694,17434,'V1.0',2,'测试审核员','operator','operator'),
               (5127,17433,'V1.1',1,NULL,'operator','operator');
      INSERT INTO bom_details (id,bom_id,material_id,position,quantity,base_quantity,is_critical,unit_id,remark,level,parent_id,has_sub_bom,ref_bom_id)
        VALUES (118581,5127,11310,NULL,1,1,1,2,'line:13',1,0,0,NULL),
               (118582,5127,11311,NULL,1,1,1,2,'line:29',1,0,0,NULL),
               (105001,4694,11310,NULL,1,1,1,2,'line:13',1,0,0,NULL),
               (105002,4694,11311,NULL,1,1,1,2,'line:29',1,0,0,NULL);
    `);
    const insertLine = sandbox.database.prepare(`
      INSERT INTO bom_details (id,bom_id,material_id,position,quantity,base_quantity,is_critical,unit_id,remark,level,parent_id)
        VALUES (?,?,?,NULL,1,1,1,2,?,1,0)
    `);
    for (let index = 0; index < 51; index += 1) {
      sandbox.insertMaterial({
        id: 90001 + index,
        code: `FOLLOW-PART-${index}`,
        name: `测试其余零件${index}`,
        specs: 'TEST-ONLY',
        unit_id: 2,
        status: 1,
      });
      insertLine.run(118600 + index, 5127, 90001 + index, `line:${100 + index}`);
      insertLine.run(105100 + index, 4694, 90001 + index, `line:${100 + index}`);
    }
    const motherBefore = { header: draftHeader(4694), lines: linesFor(4694) };
    const unrelatedBefore = linesFor(5127)
      .filter((line) => ![11310, 11311].includes(line.material_id))
      .map(({ id, ...line }) => line);
    const args = {
      productKeyword: '105224371',
      oldMaterialKeywords: ['3001023022', '3001023021'],
      newMaterialKeyword: '3001023026',
    };
    const preview = await resolveTargets('replace_bom_material', args, {
      connection: sandbox.pool,
    });
    const result = await replace(args);
    expect(result.data).toMatchObject({
      bomId: 5127,
      itemsCount: 53,
      approvalStatus: 'unapproved',
      replacedCount: 2,
      mergedCount: 0,
      finalQuantity: 2,
    });
    expect(result.data.oldMaterials).toEqual(preview.data.oldMaterials);
    expect(result.data.replacementGroups).toEqual(preview.data.replacementGroups);
    const saved = linesFor(5127);
    expect(saved).toHaveLength(53);
    expect(
      saved
        .filter((line) => line.material_id === 11328)
        .map((line) => [line.remark, line.quantity, line.base_quantity])
    ).toEqual([
      ['line:13', 1, 1],
      ['line:29', 1, 1],
    ]);
    expect(saved.some((line) => [11310, 11311].includes(line.material_id))).toBe(false);
    expect(
      saved.filter((line) => line.material_id !== 11328).map(({ id, ...line }) => line)
    ).toEqual(unrelatedBefore);
    expect({ header: draftHeader(4694), lines: linesFor(4694) }).toEqual(motherBefore);
    expect(draftHeader(5127)).toMatchObject({ approved_by: null, approved_at: null, status: 1 });
  });
});
