jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/services/ai/AIMaterialCreationResolver', () => ({
  resolveMaterialCreationReference: jest.fn(),
}));

const { pool } = require('../../src/config/db');
const { resolveMaterialCreationReference } = require('../../src/services/ai/AIMaterialCreationResolver');
const {
  resolveMaterialCreationRoute,
  markTrustedCloneContinuation,
} = require('../../src/services/ai/AIMaterialCreationRouter');

beforeEach(() => {
  jest.resetAllMocks();
  resolveMaterialCreationReference.mockResolvedValue({
    id: 101, code: '300100001', name: '真实零件参考', specs: 'PART-42',
    material_type: 'component', material_source_id: 2,
  });
  pool.query.mockResolvedValue([[
    { id: 2, name: '采购', code: 'PURCHASE', type: 'external', status: 1, deleted_at: null },
  ]]);
});

test('serialized continuation flags cannot change a component archive into BOM creation', async () => {
  const req = JSON.parse(JSON.stringify({
    userPrompt: '帮我加个编码 PART-42 BF01',
    trustedCloneContinuation: true,
  }));
  const result = await resolveMaterialCreationRoute('clone_material_and_bom', {
    newSpecs: 'PART-42 BF01',
  }, { req });
  expect(result).toMatchObject({
    name: 'create_material',
    args: { specs: 'PART-42 BF01', referenceMaterialKeyword: '300100001' },
  });
  expect(resolveMaterialCreationReference).toHaveBeenCalledTimes(1);
});

test('a verified pending clone selection keeps its engineering operation without a new catalogue guess', async () => {
  const req = { userPrompt: '帮我加个编码 PART-42 BF01' };
  markTrustedCloneContinuation(req);
  const result = await resolveMaterialCreationRoute('clone_material_and_bom', {
    newSpecs: 'PART-42 BF01', sourceProductKeyword: '300100001',
  }, { req });
  expect(result).toMatchObject({
    name: 'clone_material_and_bom',
    intent: { bomAction: 'copy' },
    args: { newSpecs: 'PART-42 BF01', sourceProductKeyword: '300100001' },
  });
  expect(resolveMaterialCreationReference).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
});

test('an explicit archive correction takes precedence over a pending clone selection', async () => {
  const req = { userPrompt: '新增零件编码 PART-42 BF01，只建档，不复制BOM' };
  markTrustedCloneContinuation(req);
  const result = await resolveMaterialCreationRoute('clone_material_and_bom', {
    newSpecs: 'PART-42 BF01',
  }, { req });
  expect(result.name).toBe('create_material');
  expect(resolveMaterialCreationReference).not.toHaveBeenCalled();
});
