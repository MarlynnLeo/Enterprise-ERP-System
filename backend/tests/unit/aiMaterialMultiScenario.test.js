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

const {
  createAiMaterialSandbox,
  finishedFamilies,
  componentFamilies,
} = require('../helpers/aiMaterialSandbox');
const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const AuditLogService = require('../../src/services/system/AuditLogService');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const bomService = require('../../src/services/bomService');
const Agent = require('../../src/services/ai/AIAgentService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const client = require('../../src/services/ai/UnifiedAIClient');
let sandbox;
let flowEvents;

beforeEach(() => {
  jest.resetAllMocks();
  flowEvents = [];
  sandbox = createAiMaterialSandbox();
  pool.query.mockImplementation(sandbox.pool.query);
  pool.execute.mockImplementation(sandbox.pool.execute);
  pool.getConnection.mockImplementation(sandbox.pool.getConnection);
  PermissionService.getUserPermissions.mockImplementation(
    async (id) => sandbox.permissions.get(Number(id)) || []
  );
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Permissions escaped the sandbox transaction');
    return sandbox.permissions.get(Number(id)) || [];
  });
  jest
    .spyOn(DataScopeService, 'getUserDataScope')
    .mockImplementation(async (id) => ({ ...sandbox.scopes.get(Number(id)) }));
  jest.spyOn(DataScopeService, 'loadUserDataScope').mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Scope escaped the sandbox transaction');
    return { ...sandbox.scopes.get(Number(id)) };
  });
  AuditLogService.log.mockImplementation(sandbox.recordAudit);
  let sequence = 0;
  CodeGeneratorService.nextCode.mockImplementation(
    async (type) => `${type === 'material' ? 'TEST-M' : 'TEST-PR'}${++sequence}`
  );
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
  const prepareOperation = Operations.prepare.bind(Operations);
  jest.spyOn(Operations, 'prepare').mockImplementation(async (...args) => {
    flowEvents.push('prepare');
    return prepareOperation(...args);
  });
  const confirmOperation = Operations.confirm.bind(Operations);
  jest.spyOn(Operations, 'confirm').mockImplementation(async (...args) => {
    flowEvents.push('confirm');
    return confirmOperation(...args);
  });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await sandbox.close();
});

function materialByCode(code) {
  return sandbox.database.prepare('SELECT * FROM materials WHERE code=?').get(code);
}
function detailsFor(bomId) {
  return sandbox.database
    .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
    .all(bomId);
}
function assertDraft(bomId) {
  expect(
    sandbox.database
      .prepare('SELECT approved_by,approved_at,status FROM bom_masters WHERE id=?')
      .get(bomId)
  ).toMatchObject({ approved_by: null, approved_at: null, status: 1 });
}

function planMaterialCreation(name, args) {
  client.createChatCompletion.mockImplementation(async (parameters) => {
    flowEvents.push('summary');
    expect(parameters.tools).toBeUndefined();
    const receipt = JSON.parse(
      parameters.messages.findLast((message) => message.role === 'tool').content
    );
    expect(receipt).toMatchObject({ success: true, executed: true });
    return {
      content: receipt.message,
      model: 'configured-test-model',
      provider: 'openai',
      toolCalls: [],
    };
  });
  client.createChatCompletion.mockImplementationOnce(async () => {
    flowEvents.push('model');
    return {
      content: '',
      model: 'configured-test-model',
      provider: 'openai',
      usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
      toolCalls: [
        {
          id: 'model-material-create',
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    };
  });
}

describe('multiple finished products, models and complete draft BOMs', () => {
  test.each(
    finishedFamilies.flatMap((family) =>
      family.variants.map((model) => [family.model, model, family])
    )
  )(
    '%s model %s inherits the proper attributes and full BOM',
    async (_baseModel, model, family) => {
      const before = sandbox.businessSnapshot();
      planMaterialCreation('clone_material_and_bom', { newSpecs: model });
      const previewResponse = await Agent.run({
        userPrompt: `帮我加个编码 型号是${model}`,
        request: sandbox.actor,
      });
      expect(previewResponse.toolResult).toMatchObject({
        success: true,
        executed: false,
        type: 'mutation_preview',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      const confirmed = await Operations.confirm(
        previewResponse.toolResult.operationId,
        previewResponse.toolResult.confirmationToken,
        sandbox.actor
      );
      const result = confirmed;
      expect(result.toolResult).toMatchObject({
        success: true,
        executed: true,
        data: { bomCloned: true, detailsCount: 4, approvalStatus: 'unapproved' },
      });
      const data = result.toolResult.data;
      expect(data.referenceMother).toMatchObject({
        code: family.code,
        specs: family.model,
        autoMatched: true,
      });
      expect(data.newMaterial.code).toBe(`${family.code.slice(0, -3)}002`);
      const material = materialByCode(data.newMaterial.code);
      const source = materialByCode(family.code);
      for (const field of [
        'name',
        'category_id',
        'product_category_id',
        'unit_id',
        'material_source_id',
        'location_id',
        'inspection_method_id',
        'production_group_id',
        'manager_id',
        'safety_stock',
        'min_stock',
        'max_stock',
        'material_type',
        'drawing_no',
        'tax_rate',
      ]) {
        expect({ [field]: material[field] }).toEqual({ [field]: source[field] });
      }
      expect([0, null]).toContain(material.price);
      expect([0, null]).toContain(material.cost_price);
      expect(material.specs).toBe(model);
      assertDraft(data.bomId);
      const lines = detailsFor(data.bomId);
      expect(lines).toHaveLength(4);
      const assembly = lines.find((line) => line.material_id === 201);
      expect(assembly).toMatchObject({
        quantity: 3,
        base_quantity: 1,
        ref_bom_id: 500,
        has_sub_bom: 1,
      });
      expect(data.items.find((item) => item.materialCode === 'TEST-ASSEMBLY')).toMatchObject({
        materialId: 201,
        hasSubBom: 1,
        refBomId: 500,
      });
      const wire = lines.find((line) => line.material_id === 102);
      const length = model.match(/(?:^|[-_\s])(\d+)M\b/i)?.[1] || model.match(/(\d+)米/)?.[1];
      expect(wire).toMatchObject({
        base_quantity: 2,
        parent_id: assembly.id,
        level: 2,
        quantity: length ? Number(length) * 2 : 6,
      });
      expect(lines.find((line) => line.material_id === 101).quantity).toBe(0);
      expect(detailsFor(500)).toEqual(before.bom_details.filter((line) => line.bom_id === 500));
      expect(detailsFor(100 + family.id)).toEqual(
        before.bom_details.filter((line) => line.bom_id === 100 + family.id)
      );
      expect(previewResponse.reply).toContain('待确认');
      expect(result.reply).toContain('审核后生效');
      expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
      expect(flowEvents).toEqual(['model', 'prepare', 'confirm']);
    }
  );

  test.each(finishedFamilies)(
    '$model concurrent variants receive distinct codes without modifying source BOMs',
    async (family) => {
      const source = detailsFor(100 + family.id);
      const results = await Promise.all(
        family.variants.map((newSpecs) =>
          Operations.execute('clone_material_and_bom', { newSpecs }, sandbox.actor)
        )
      );
      expect(new Set(results.map((result) => result.data.newMaterial.code)).size).toBe(3);
      expect(results.map((result) => result.data.newMaterial.code).sort()).toEqual(
        [2, 3, 4].map((value) => `${family.code.slice(0, -3)}00${value}`)
      );
      for (const result of results) {
        assertDraft(result.data.bomId);
        expect(detailsFor(result.data.bomId)).toHaveLength(4);
      }
      expect(detailsFor(100 + family.id)).toEqual(source);
    }
  );

  test.each(finishedFamilies)(
    '$model a failed detail write rolls back material, draft and numbering',
    async (family) => {
      const before = sandbox.businessSnapshot();
      sandbox.faults.query = (sql) =>
        /INSERT INTO bom_details/i.test(sql)
          ? Object.assign(new Error('Synthetic BOM detail failure'), { code: 'TEST_WRITE_FAILED' })
          : null;
      await expect(
        Operations.execute(
          'clone_material_and_bom',
          { newSpecs: family.variants[0] },
          sandbox.actor
        )
      ).rejects.toMatchObject({ code: 'TEST_WRITE_FAILED', transactionCommitted: false });
      expect(sandbox.businessSnapshot()).toEqual(before);
      delete sandbox.faults.query;
      const retry = await Operations.execute(
        'clone_material_and_bom',
        { newSpecs: family.variants[0] },
        sandbox.actor
      );
      expect(retry.data.newMaterial.code).toBe(`${family.code.slice(0, -3)}002`);
    }
  );
});

describe('multiple component archives without inventing BOMs', () => {
  test.each(
    componentFamilies.flatMap((family) =>
      family.variants.map((model) => [family.model, model, family])
    )
  )(
    '%s component model %s inherits classifications and units but creates no BOM',
    async (_baseModel, model, family) => {
      const before = sandbox.businessSnapshot();
      planMaterialCreation('create_material', {
        specs: model,
        referenceMaterialKeyword: family.code,
      });
      const previewResponse = await Agent.run({
        userPrompt: `帮我新增一个零部件编码，型号是 ${model}，参考编码 ${family.code}，无需BOM`,
        request: sandbox.actor,
      });
      expect(previewResponse.toolResult).toMatchObject({
        success: true,
        executed: false,
        type: 'mutation_preview',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
      const result = await Operations.confirm(
        previewResponse.toolResult.operationId,
        previewResponse.toolResult.confirmationToken,
        sandbox.actor
      );
      expect(result.toolResult).toMatchObject({
        success: true,
        executed: true,
        type: 'material_created',
      });
      const material = materialByCode(result.toolResult.data.code);
      const source = materialByCode(family.code);
      for (const field of [
        'name',
        'category_id',
        'product_category_id',
        'unit_id',
        'material_source_id',
        'location_id',
        'inspection_method_id',
        'supplier_id',
        'production_group_id',
        'manager_id',
        'safety_stock',
        'min_stock',
        'max_stock',
        'material_type',
        'drawing_no',
        'material',
        'color_code',
        'location_detail',
        'tax_rate',
      ])
        expect({ [field]: material[field] }).toEqual({ [field]: source[field] });
      expect([0, null]).toContain(material.price);
      expect([0, null]).toContain(material.cost_price);
      expect(material.code).toBe(
        `${family.code.slice(0, -3)}${String(Number(family.code.slice(-3)) + 1).padStart(3, '0')}`
      );
      expect(material.specs).toBe(model);
      const after = sandbox.businessSnapshot();
      expect(after.bom_masters).toEqual(before.bom_masters);
      expect(after.bom_details).toEqual(before.bom_details);
      expect(previewResponse.reply).toContain('确认执行');
      expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
      expect(flowEvents).toEqual(['model', 'prepare', 'confirm']);
    }
  );

  test.each(componentFamilies)(
    '$model model-only component request finds the exact base and creates the next archive',
    async (family) => {
      const result = await Operations.execute(
        'create_material',
        { specs: family.variants[0] },
        sandbox.actor
      );
      expect(result).toMatchObject({ success: true, executed: true, type: 'material_created' });
      const material = materialByCode(result.data.code);
      expect(material).toMatchObject({
        category_id: family.categoryId,
        unit_id: family.unitId,
        location_id: 2,
      });
      expect(
        sandbox.database
          .prepare('SELECT COUNT(*) AS total FROM bom_masters WHERE product_id=?')
          .get(material.id).total
      ).toBe(0);
    }
  );

  test.each(componentFamilies)(
    '$model concurrent same-model requests create only one component',
    async (family) => {
      const results = await Promise.allSettled(
        [1, 2].map(() =>
          Operations.execute(
            'create_material',
            { specs: family.variants[0], referenceMaterialKeyword: family.code },
            sandbox.actor
          )
        )
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(
        sandbox.database
          .prepare('SELECT COUNT(*) AS total FROM materials WHERE specs=?')
          .get(family.variants[0]).total
      ).toBe(1);
      expect(
        results.find((result) => result.status === 'rejected').reason.transactionCommitted
      ).toBe(false);
    }
  );
});

describe('new material codes cannot copy stock or inbound history', () => {
  test.each([
    ...finishedFamilies.map((family) => ({
      ...family,
      tool: 'clone_material_and_bom',
      args: { newSpecs: family.variants[0] },
      bomCount: 1,
    })),
    ...componentFamilies.map((family) => ({
      ...family,
      tool: 'create_material',
      args: { specs: family.variants[0], referenceMaterialKeyword: family.code },
      bomCount: 0,
    })),
  ])(
    '$model retains existing nonzero inventory but starts the new code with no movements',
    async (family) => {
      const before = sandbox.businessSnapshot();
      const originalLedger = before.inventory_ledger.filter((row) => row.material_id === family.id);
      expect(originalLedger).toHaveLength(2);
      expect(originalLedger.some((row) => row.quantity > 0)).toBe(true);
      expect(originalLedger.some((row) => row.quantity < 0)).toBe(true);
      const originalBalance = originalLedger.reduce((quantity, row) => quantity + row.quantity, 0);
      expect(originalBalance).toBeGreaterThan(0);
      expect(before.inventory_inbound_items.some((row) => row.material_id === family.id)).toBe(
        true
      );

      const result = await Operations.execute(family.tool, family.args, sandbox.actor);
      expect(result).toMatchObject({ success: true, executed: true });
      const newMaterial = result.data.newMaterial || result.data;
      const created = materialByCode(newMaterial.code);
      expect(created.id).toBe(newMaterial.id);
      expect(created.id).not.toBe(family.id);
      const source = materialByCode(family.code);
      expect(created.safety_stock).toBe(source.safety_stock);
      const after = sandbox.businessSnapshot();
      expect(after.materials).toHaveLength(before.materials.length + 1);
      expect(after.bom_masters).toHaveLength(before.bom_masters.length + family.bomCount);
      expect(after.bom_details).toHaveLength(before.bom_details.length + family.bomCount * 4);
      for (const table of ['inventory_ledger', 'inventory_inbound', 'inventory_inbound_items']) {
        expect(after[table]).toEqual(before[table]);
      }
      const balance = sandbox.database.prepare(
        'SELECT COUNT(*) AS movement_count,COALESCE(SUM(quantity),0) AS quantity FROM inventory_ledger WHERE material_id=?'
      );
      expect(balance.get(family.id)).toMatchObject({
        movement_count: 2,
        quantity: originalBalance,
      });
      expect(balance.get(created.id)).toMatchObject({ movement_count: 0, quantity: 0 });
      expect(
        sandbox.database
          .prepare('SELECT COUNT(*) AS total FROM inventory_inbound_items WHERE material_id=?')
          .get(created.id).total
      ).toBe(0);
      expect(
        sandbox
          .businessWrites()
          .filter(({ sql }) => /\binventory_(?:ledger|inbound|inbound_items)\b/i.test(sql))
      ).toHaveLength(0);
      if (family.bomCount) {
        assertDraft(result.data.bomId);
        expect(detailsFor(result.data.bomId)).toHaveLength(4);
      }
    }
  );
});

const editCases = [
  ['replace_bom_material', { oldMaterialKeyword: '300301001', newMaterialKeyword: 'TEST-ALT' }, 4],
  ['add_bom_material', { materialKeyword: 'TEST-ALT', quantity: 2 }, 5],
  ['update_bom_material_quantity', { materialKeyword: '300301001', newQuantity: 3 }, 4],
  ['delete_bom_material', { materialKeyword: '300301001' }, 3],
  ['update_bom_material_quantity', { materialKeyword: '300301001', newQuantity: 0 }, 3],
  [
    'replace_bom_material',
    { oldMaterialKeyword: '30010110012501', newMaterialKeyword: 'TEST-ALT' },
    4,
  ],
];

describe('BOM changes across multiple finished products', () => {
  test.each(
    finishedFamilies.flatMap((family) =>
      editCases.map(([tool, args, count]) => [family.model, tool, args, count, family])
    )
  )(
    '%s after cloning, %s preserves structures, zero rows and business review',
    async (_baseModel, tool, args, count, family) => {
      const source = detailsFor(100 + family.id);
      const cloned = await Operations.execute(
        'clone_material_and_bom',
        { newSpecs: family.variants[0] },
        sandbox.actor
      );
      const result = await Operations.execute(
        tool,
        { productKeyword: cloned.data.newMaterial.code, ...args },
        sandbox.actor
      );
      expect(result).toMatchObject({
        success: true,
        executed: true,
        data: { approvalStatus: 'unapproved' },
      });
      assertDraft(result.data.bomId);
      const lines = detailsFor(result.data.bomId);
      expect(lines).toHaveLength(count);
      expect(lines.filter((line) => line.quantity === 0)).toHaveLength(1);
      const assembly = lines.find((line) => line.material_id === 201);
      expect(assembly).toMatchObject({ ref_bom_id: 500, has_sub_bom: 1 });
      expect(lines.find((line) => line.material_id === 102).parent_id).toBe(assembly.id);
      if (tool === 'update_bom_material_quantity' && args.newQuantity === 3) {
        expect(lines.find((line) => line.material_id === 103)).toMatchObject({
          quantity: 6,
          base_quantity: 2,
        });
      }
      expect(detailsFor(100 + family.id)).toEqual(source);
      expect(result.message).toContain('审核后生效');
    }
  );
});

describe('protection cases for multiple products and components', () => {
  test.each(['KTC-51 BF06', 'KTC-500 BF06', 'TEST-SW201 BF01'])(
    'an absent numeric family %s cannot silently copy a different product',
    async (newSpecs) => {
      const before = sandbox.businessSnapshot();
      await expect(
        Operations.execute('clone_material_and_bom', { newSpecs }, sandbox.actor)
      ).rejects.toMatchObject({ code: 'CLONE_REFERENCE_REQUIRED', transactionCommitted: false });
      expect(sandbox.businessSnapshot()).toEqual(before);
    }
  );

  test.each(['clone_material_and_bom', 'create_material'])(
    '%s requires the real creation permission',
    async (tool) => {
      sandbox.permissions.set(7, ['basedata:materials:view']);
      const args =
        tool === 'clone_material_and_bom'
          ? { newSpecs: 'KTC-50 BF06' }
          : { specs: 'PVC-CAP BF01', referenceMaterialKeyword: '30010110012501' };
      await expect(Operations.execute(tool, args, sandbox.actor)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(sandbox.businessWrites()).toHaveLength(0);
    }
  );

  test.each(finishedFamilies)(
    '$model recovering the actual receipt never copies the BOM again',
    async (family) => {
      const result = await Operations.execute(
        'clone_material_and_bom',
        { newSpecs: family.variants[0] },
        sandbox.actor
      );
      const after = sandbox.businessSnapshot();
      const recovered = await Operations.get(result.operationId, sandbox.actor);
      expect(recovered.toolResult).toEqual(result);
      expect(sandbox.businessSnapshot()).toEqual(after);
    }
  );
});
