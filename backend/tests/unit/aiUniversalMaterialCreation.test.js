// The database/authorization/audit adapters reuse the isolated SQLite sandbox.
// Operations, routing, master-data numbering and material/BOM writers stay real.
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
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));

const { createAiMaterialSandbox } = require('../helpers/aiMaterialSandbox');
const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const AuditLogService = require('../../src/services/system/AuditLogService');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const bomService = require('../../src/services/bomService');
const Agent = require('../../src/services/ai/AIAgentService');
const Operations = require('../../src/services/ai/AIMutationOperationService');
const client = require('../../src/services/ai/UnifiedAIClient');
const CREATE = 'create_material';
const CLONE = 'clone_material_and_bom';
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
    if (!connection.active) throw new Error('Creation permissions escaped their transaction');
    return sandbox.permissions.get(Number(id)) || [];
  });
  jest
    .spyOn(DataScopeService, 'getUserDataScope')
    .mockImplementation(async (id) => ({ ...sandbox.scopes.get(Number(id)) }));
  jest.spyOn(DataScopeService, 'loadUserDataScope').mockImplementation(async (id, connection) => {
    if (!connection.active) throw new Error('Creation scope escaped its transaction');
    return { ...sandbox.scopes.get(Number(id)) };
  });
  AuditLogService.log.mockImplementation(sandbox.recordAudit);
  // Financial post-processing has separate coverage; it cannot access a real DB.
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
  jest.spyOn(CodeGeneratorService, 'nextCode');
  sandbox.database.exec(`
    UPDATE materials SET material_type='finished_goods' WHERE material_type='finished';
    INSERT INTO material_sources VALUES(3,'测试外协','OUTSOURCE','outsourced',1,NULL);
    INSERT INTO categories VALUES
      (3,NULL,'半成品','20',1,1,NULL),
      (31,3,'测试装配半成品','200701',2,1,NULL),
      (32,3,'测试底板半成品','200702',2,1,NULL);
  `);
  for (const [id, code, specs, categoryId] of [
    [301, '200701001', 'SUB-UNIT', 31],
    [302, '200702001', 'SUB-PLATE', 32],
  ]) {
    sandbox.insertMaterial({
      id,
      code,
      specs,
      name: `测试${specs}半成品`,
      unit_id: 1,
      category_id: categoryId,
      product_category_id: 3,
      material_type: 'semi_finished',
      material_source_id: 1,
      location_id: 1,
      status: 1,
    });
  }
  sandbox.database.exec(`
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
      VALUES(701,301,'V1.0',1,'测试审核员','2026-11-02','operator','operator');
    INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES(70101,701,103,2,1,1,1,0);
  `);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await sandbox.close();
});

const byId = (id) => sandbox.database.prepare('SELECT * FROM materials WHERE id=?').get(id);
const byCode = (code) => sandbox.database.prepare('SELECT * FROM materials WHERE code=?').get(code);
const bomRows = (id) =>
  sandbox.database.prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id').all(id);
const changeSource = (id) =>
  sandbox.database.prepare('UPDATE materials SET material_source_id=? WHERE id=101').run(id);

function plan(name, specs, referenceCode) {
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') {
      const receipt = JSON.parse(
        options.messages.findLast((message) => message.role === 'tool').content
      );
      return { content: receipt.message, toolCalls: [], model: 'configured-test-model' };
    }
    return {
      content: '',
      model: 'configured-test-model',
      toolCalls: [
        {
          id: 'model-material-plan',
          type: 'function',
          function: {
            name,
            arguments: JSON.stringify(
              name === CLONE
                ? {
                    newSpecs: specs,
                    newCode: 'MODEL-FAKE',
                    ...(referenceCode ? { sourceProductKeyword: referenceCode } : {}),
                  }
                : {
                    specs,
                    code: 'MODEL-FAKE',
                    ...(referenceCode ? { referenceMaterialKeyword: referenceCode } : {}),
                  }
            ),
          },
        },
      ],
    };
  });
}

const scenarios = [
  {
    label: 'bare component without a BOM',
    specs: 'PVC-CAP BF71',
    sourceId: 101,
    prompt: (specs) => `帮我加个编码 ${specs}`,
    tool: CREATE,
    type: 'component',
    source: 2,
  },
  {
    label: 'internal component without procurement or BOM requirements',
    specs: 'PVC-CAP BF72',
    sourceId: 101,
    prepare: () => changeSource(1),
    prompt: (specs) => `帮我新增自制零件编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'component',
    source: 1,
  },
  {
    label: 'purchased component',
    specs: 'PVC-CAP BF73',
    sourceId: 101,
    prompt: (specs) => `帮我新增采购零部件编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'component',
    source: 2,
  },
  {
    label: 'outsourced component without a BOM',
    specs: 'PVC-CAP BF74',
    sourceId: 101,
    prepare: () => changeSource(3),
    prompt: (specs) => `帮我新增外协零件编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'component',
    source: 3,
  },
  {
    label: 'semi-finished material with an approved BOM',
    specs: 'SUB-UNIT BF75',
    sourceId: 301,
    prompt: (specs) => `帮我新增半成品编码，型号是 ${specs}`,
    tool: CLONE,
    type: 'semi_finished',
    source: 1,
    sourceBomId: 701,
  },
  {
    label: 'semi-finished material without a BOM',
    specs: 'SUB-PLATE BF76',
    sourceId: 302,
    prompt: (specs) => `帮我新增半成品编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'semi_finished',
    source: 1,
  },
  {
    label: 'internal finished material without a BOM keeps its real source',
    specs: 'TEST-SW200 BF77',
    sourceId: 4,
    prepare: () =>
      sandbox.database.exec(
        'DELETE FROM bom_details WHERE bom_id=104; DELETE FROM bom_masters WHERE id=104;'
      ),
    prompt: (specs) => `帮我新增自制成品编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'finished_goods',
    source: 1,
  },
  {
    label: 'internal finished material with a BOM',
    specs: 'KTC-50 BF78',
    sourceId: 1,
    prompt: (specs) => `帮我加个编码 ${specs}`,
    tool: CLONE,
    type: 'finished_goods',
    source: 1,
    sourceBomId: 101,
  },
  {
    label: 'explicit archive-only request overrides a manufacturing BOM',
    specs: 'KTC-50 BF79',
    sourceId: 1,
    prompt: (specs) => `帮我新增物料，型号是 ${specs}，只建档，不复制BOM`,
    tool: CREATE,
    type: 'finished_goods',
    source: 1,
  },
  {
    label: 'an explicitly copied component BOM remains allowed',
    specs: 'PVC-CAP BF80',
    sourceId: 101,
    prepare: () =>
      sandbox.database.exec(`
      INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
        VALUES(702,101,'PART-V1',1,'测试审核员','2026-11-02','operator','operator');
      INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
        VALUES(70201,702,103,2,1,1,1,0);
    `),
    prompt: (specs) => `帮我新增零部件编码，型号是 ${specs}，并复制完整BOM草稿`,
    tool: CLONE,
    type: 'component',
    source: 2,
    sourceBomId: 702,
  },
  {
    label: 'material-create-only account creates a component without BOM permission',
    specs: 'PVC-CAP BF81',
    sourceId: 101,
    prepare: () => sandbox.permissions.set(7, ['basedata:materials:create']),
    prompt: (specs) => `帮我新增零件编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'component',
    source: 2,
  },
  {
    label: 'new sub-material code is a new archive rather than an added BOM line',
    specs: 'PVC-CAP BF82',
    sourceId: 101,
    prompt: (specs) => `帮我新增子物料编码，型号是 ${specs}`,
    tool: CREATE,
    type: 'component',
    source: 2,
  },
];

test.each(
  scenarios.flatMap((scenario) =>
    [CREATE, CLONE].map((modelTool) => [scenario.label, modelTool, scenario])
  )
)(
  '%s from model tool %s persists the correct type, source, classification and recoverable operation',
  async (_label, modelTool, scenario) => {
    scenario.prepare?.();
    const source = byId(scenario.sourceId);
    const before = sandbox.businessSnapshot();
    plan(modelTool, scenario.specs);
    const response = await Agent.run({
      userPrompt: scenario.prompt(scenario.specs),
      request: sandbox.actor,
    });
    const preview = response.toolResult;
    expect({
      tool: response.toolUsed,
      success: preview?.success,
      type: preview?.type,
      executed: preview?.executed === true,
      error: preview?.success ? null : `${preview?.code}: ${preview?.message}`,
    }).toEqual({
      tool: scenario.tool,
      success: true,
      type: 'mutation_preview',
      executed: false,
      error: null,
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    const confirmed = await Operations.confirm(
      preview.operationId,
      preview.confirmationToken,
      sandbox.actor
    );
    const receipt = confirmed.toolResult;
    expect({
      tool: confirmed.toolUsed,
      success: receipt?.success,
      executed: receipt?.executed === true,
    }).toEqual({
      tool: scenario.tool,
      success: true,
      executed: true,
    });
    const code = receipt.data.newMaterial?.code || receipt.data.code;
    const created = byCode(code);
    const expectedCode = `${source.code.slice(0, -3)}${String(Number(source.code.slice(-3)) + 1).padStart(3, '0')}`;
    expect(created).toMatchObject({
      code: expectedCode,
      specs: scenario.specs,
      material_type: scenario.type,
      material_source_id: scenario.source,
      category_id: source.category_id,
      product_category_id: source.product_category_id,
      unit_id: source.unit_id,
      status: 1,
    });
    expect(created.code[0]).toBe(
      scenario.type === 'component' ? '3' : scenario.type === 'semi_finished' ? '2' : '1'
    );
    const after = sandbox.businessSnapshot();
    expect(after.materials).toHaveLength(before.materials.length + 1);
    const insertedBoms = after.bom_masters.filter((bom) => bom.product_id === created.id);
    if (scenario.tool === CLONE) {
      expect(insertedBoms).toHaveLength(1);
      expect(insertedBoms[0]).toMatchObject({
        id: receipt.data.bomId,
        status: 1,
        approved_by: null,
        approved_at: null,
      });
      expect(receipt.data).toMatchObject({ bomCloned: true, approvalStatus: 'unapproved' });
      expect(bomRows(receipt.data.bomId)).toHaveLength(bomRows(scenario.sourceBomId).length);
      expect(after.bom_masters).toHaveLength(before.bom_masters.length + 1);
    } else {
      expect(insertedBoms).toHaveLength(0);
      expect(after.bom_masters).toEqual(before.bom_masters);
      expect(after.bom_details).toEqual(before.bom_details);
      expect(receipt.data).not.toHaveProperty('bomId');
    }
    expect(
      sandbox.businessWrites().filter(({ sql }) => /INSERT INTO materials\b/i.test(sql))
    ).toHaveLength(1);
    expect(CodeGeneratorService.nextCode).not.toHaveBeenCalled();
    const operation = sandbox.database
      .prepare('SELECT tool_name,status FROM ai_operations WHERE id=?')
      .get(receipt.operationId);
    expect(operation).toMatchObject({ tool_name: scenario.tool, status: 'completed' });
    const writes = sandbox.businessWrites().length;
    expect((await Operations.get(receipt.operationId, sandbox.actor)).toolResult).toEqual(receipt);
    expect(sandbox.businessWrites()).toHaveLength(writes);
    expect(response.reply).not.toMatch(/尚未完成|请重试/);
    expect(sandbox.connections.every((connection) => !connection.active)).toBe(true);
    if (scenario.label.includes('sub-material')) {
      expect(
        client.createChatCompletion.mock.calls[0][0].tools.map((tool) => tool.function.name)
      ).not.toContain('add_bom_material');
    }
  }
);

test('an explicit component type cannot silently inherit a finished-product classification', async () => {
  const before = sandbox.businessSnapshot();
  plan(CLONE, 'PVC-CAP BF83', '100302001');
  const response = await Agent.run({
    userPrompt: '帮我新增零部件编码，型号 PVC-CAP BF83，参考编码100302001',
    request: sandbox.actor,
  });
  expect(response.toolResult).toMatchObject({
    success: false,
    code: 'MATERIAL_TYPE_REFERENCE_MISMATCH',
  });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(sandbox.businessWrites()).toHaveLength(0);
});

test('material-create-only permission cannot drop an explicit component BOM-copy requirement', async () => {
  sandbox.permissions.set(7, ['basedata:materials:create']);
  const before = sandbox.businessSnapshot();
  plan(CREATE, 'PVC-CAP BF84');
  const response = await Agent.run({
    userPrompt: '帮我新增零件编码，型号 PVC-CAP BF84，并复制完整BOM草稿',
    request: sandbox.actor,
  });
  expect(response.toolResult).toMatchObject({ success: false, code: 'FORBIDDEN' });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(sandbox.businessWrites()).toHaveLength(0);
});
