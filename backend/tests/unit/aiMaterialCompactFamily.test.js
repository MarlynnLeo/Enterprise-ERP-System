/* global afterEach, beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../../src/config/db');
const { createAiMaterialSandbox } = require('../helpers/aiMaterialSandbox');
const capturedCatalog = require('../fixtures/ai-material-compact-catalog-20261106.json');
const {
  findBestMotherProduct,
  resolveCloneReference,
  scoreMotherProduct,
  deriveCloneAdjustments,
} = require('../../src/services/ai/AIMaterialCloneResolver');

let sandbox;
let context;
let nextId;

function addMother(specs, { code, approved = true, locationId = 1 } = {}) {
  const id = nextId++;
  const template = sandbox.database.prepare('SELECT * FROM materials WHERE id = 3').get();
  sandbox.insertMaterial({
    ...template,
    id,
    code: code || `COMPACT-${id}`,
    specs,
    location_id: locationId,
  });
  sandbox.database
    .prepare(
      'INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at) VALUES (?,?,?,?,?,?)'
    )
    .run(
      id + 1000,
      id,
      'V1.0',
      approved ? 2 : 1,
      approved ? '测试审核员' : null,
      approved ? '2026-11-05' : null
    );
  return sandbox.database.prepare('SELECT * FROM materials WHERE id = ?').get(id);
}

function loadCapturedCatalog() {
  const template = sandbox.database.prepare('SELECT * FROM materials WHERE id = 3').get();
  for (const row of capturedCatalog.materials) sandbox.insertMaterial({ ...template, ...row });
  const insertBom = sandbox.database.prepare(
    'INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at) VALUES (?,?,?,?,?,?)'
  );
  for (const bom of capturedCatalog.boms)
    insertBom.run(
      bom.id,
      bom.product_id,
      bom.version,
      bom.status,
      '捕获目录已审核',
      bom.approved_at
    );
}

beforeEach(async () => {
  jest.clearAllMocks();
  sandbox = createAiMaterialSandbox();
  const connection = await sandbox.pool.getConnection();
  await connection.beginTransaction();
  context = { connection, authzScope: { type: 1 }, user: sandbox.actor.user };
  nextId = 610;
});

afterEach(async () => {
  expect(pool.query).not.toHaveBeenCalled();
  await sandbox.close();
});

describe('compact custom model references preserve the actual model identity', () => {
  test('the captured ERP catalog chooses HRF-HD62YB2 instead of same-score customer variants', async () => {
    loadCapturedCatalog();
    const reference = await resolveCloneReference({ newSpecs: 'hrf-hd62yb2w' }, context, {
      lock: true,
    });
    expect(reference.source).toMatchObject({ id: 7782, code: '105224001', specs: 'HRF-HD62YB2' });
    expect(reference.bomId).toBe(4642);
    expect(reference.args.newSpecs).toBe('hrf-hd62yb2w');
    expect(sandbox.businessWrites()).toEqual([]);
  });

  test.each([
    'HRF-HD62YB2W BF901',
    'HRF-HD62YB2W-BF901',
    'HRF-HD62YB2W HQ',
    'HRF-HD62YB2W 3M BF901',
    'HRF-HD62YB2W5M BF901',
    'HRF-HD62YB2WBF901',
  ])('the captured catalog retains its most specific numeric mother for %s', async (newSpecs) => {
    loadCapturedCatalog();
    const reference = await resolveCloneReference({ newSpecs }, context, { lock: true });
    expect(reference.source).toMatchObject({ id: 7782, code: '105224001', specs: 'HRF-HD62YB2' });
    expect(reference.bomId).toBe(4642);
    expect(reference.args.newSpecs).toBe(newSpecs);
    expect(sandbox.businessWrites()).toEqual([]);
  });

  test.each([
    ['hrf-hd62yb2w', 'HRF-HD62YB'],
    ['HRF-HD62YB3W', 'HRF-HD62YB'],
    ['HRF-HD62CC2W', 'HRF-HD62CC'],
    ['KTC-50BF09', 'KTC-50'],
    ['TEST-SW200HQ', 'TEST-SW200'],
    ['RVV-4C5M', 'RVV-4C'],
  ])(
    '%s can find the numeric mother %s without changing the full new model',
    async (newSpecs, motherSpecs) => {
      const source =
        sandbox.database.prepare('SELECT * FROM materials WHERE specs = ?').get(motherSpecs) ||
        addMother(motherSpecs);
      if (
        !sandbox.database
          .prepare('SELECT id FROM bom_masters WHERE product_id = ? AND approved_by IS NOT NULL')
          .get(source.id)
      ) {
        sandbox.database
          .prepare(
            'INSERT INTO bom_masters (product_id,version,status,approved_by,approved_at) VALUES (?, ?, 2, ?, ?)'
          )
          .run(source.id, 'COMPACT-APPROVED', '测试审核员', '2026-11-05');
      }
      const reference = await resolveCloneReference({ newSpecs }, context, { lock: true });
      expect(reference.source.id).toBe(source.id);
      expect(reference.args.newSpecs).toBe(newSpecs);
      expect(reference.args.sourceProductKeyword).toBe(source.code);
      expect(reference.bom.approved_by).toBeTruthy();
      expect(reference.bom.deleted_at).toBeNull();
      expect(sandbox.businessWrites()).toEqual([]);
    }
  );

  test.each([
    ['HRF-HD62YB2W', 'HRF-HD6'],
    ['HRF-HD62YB2W', 'HRF-HD7'],
    ['HRF-HD63YB2W', 'HRF-HD62YB'],
    ['KTC-500BF09', 'KTC-50'],
    ['TEST-SW2002W', 'TEST-SW200'],
    ['RVV-40C5M', 'RVV-4C'],
  ])('%s never adopts the different numeric model %s', (newSpecs, motherSpecs) => {
    expect(scoreMotherProduct(newSpecs, { specs: motherSpecs })).toBe(-1);
  });

  test('the plain matching mother wins over another compact feature variant', async () => {
    const mother = addMother('HRF-HD62YB');
    addMother('HRF-HD62YB5W');
    addMother('HRF-HD62CCW');
    expect((await findBestMotherProduct('HRF-HD62YB2W', context)).id).toBe(mother.id);
  });

  test('an existing more specific numeric mother keeps precedence over a shorter stem', async () => {
    addMother('HRF-HD62YB');
    const mother = addMother('HRF-HD62YB2');
    expect((await findBestMotherProduct('HRF-HD62YB2W', context)).id).toBe(mother.id);
  });

  test.each([
    ['HRF-HD62YB2W BF901', 'HRF-HD62YB2', 'HRF-HD62YB'],
    ['HRF-HD62CC2W JH11', 'HRF-HD62CC2', 'HRF-HD62CC'],
    ['TEST-SW2002W BF901', 'TEST-SW2002', 'TEST-SW200'],
    ['RVV-4C2W BF901', 'RVV-4C2', 'RVV-4C'],
    ['HRF-HD62YB2WBF901', 'HRF-HD62YB2', 'HRF-HD62YB'],
    ['HRF-HD62CC2WJH11', 'HRF-HD62CC2', 'HRF-HD62CC'],
  ])('%s retains the complete existing numeric mother %s', async (newSpecs, specific, shorter) => {
    addMother(shorter);
    const mother = addMother(specific);
    expect((await findBestMotherProduct(newSpecs, context)).id).toBe(mother.id);
  });

  test.each([
    ['HRF-HD62YB22W BF901', 'HRF-HD62YB2'],
    ['HRF-HD63YB2W HQ', 'HRF-HD62YB2'],
    ['TEST-SW2002W BF901', 'TEST-SW200'],
    ['RVV-40C5M BF901', 'RVV-4C'],
    ['HRF-HD62YB22W5M BF901', 'HRF-HD62YB2'],
    ['TEST-SW2002WBF901', 'TEST-SW200'],
  ])('%s keeps separate numeric segments from %s with additional features', (newSpecs, specs) => {
    expect(scoreMotherProduct(newSpecs, { specs })).toBe(-1);
  });

  test('equally specific approved mothers remain ambiguous', async () => {
    addMother('HRF-HD62YB');
    addMother('HRF-HD62YB');
    await expect(
      resolveCloneReference({ newSpecs: 'hrf-hd62yb2w' }, context)
    ).rejects.toMatchObject({ code: 'AMBIGUOUS_MATERIAL' });
  });

  test('a matching draft-only mother cannot be used as an automatic reference', async () => {
    addMother('HRF-HD62YB', { approved: false });
    await expect(
      resolveCloneReference({ newSpecs: 'hrf-hd62yb2w' }, context)
    ).rejects.toMatchObject({ code: 'CLONE_REFERENCE_REQUIRED' });
  });

  test('compact references retain custom warehouse restrictions', async () => {
    addMother('HRF-HD62YB');
    context.authzScope = { type: 5, locationIds: [2] };
    await expect(
      resolveCloneReference({ newSpecs: 'hrf-hd62yb2w' }, context)
    ).rejects.toMatchObject({ code: 'CLONE_REFERENCE_REQUIRED' });
  });

  test('a selected compact mother changing numeric identity is rejected after locking', async () => {
    const mother = addMother('HRF-HD62YB');
    const query = context.connection.query.bind(context.connection);
    context.connection.query = async (sql, parameters) => {
      if (
        /SELECT m\.[^;]+, u\.name AS unit_name FROM materials m/u.test(sql) &&
        /m\.id = \?/u.test(sql)
      ) {
        sandbox.database
          .prepare('UPDATE materials SET specs = ? WHERE id = ?')
          .run('HRF-HD63YB', mother.id);
      }
      return query(sql, parameters);
    };
    await expect(
      resolveCloneReference({ newSpecs: 'hrf-hd62yb2w' }, context, { lock: true })
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
  });

  test('a compact W feature never guesses a cable length or overwrites copied BOM quantities', () => {
    const details = [
      {
        material_code: 'WIRE-1',
        material_name: 'RVV电缆',
        unit_name: '米',
        quantity: 3,
        base_quantity: 1,
      },
    ];
    const result = deriveCloneAdjustments(details, { newSpecs: 'hrf-hd62yb2w' });
    expect(result.details).toEqual(details);
    expect(result.adjustments).toEqual([]);
    expect(result.wireLength).toBeNull();
  });

  test.each(['HRF-HD62YB2W BF901', 'HRF-HD62YB2W-BF901', 'HRF-HD62YB2W HQ', 'HRF-HD62YB2WBF901'])(
    '%s retains cable quantities and zero-quantity rows without an explicit length',
    (newSpecs) => {
      const details = [
        {
          material_code: 'WIRE-1',
          material_name: 'RVV电缆',
          unit_name: '米',
          quantity: 6,
          base_quantity: 2,
        },
        { material_code: 'ZERO-1', unit_name: '个', quantity: 0, base_quantity: 1 },
      ];
      const result = deriveCloneAdjustments(details, { newSpecs });
      expect(result.details).toEqual(details);
      expect(result.adjustments).toEqual([]);
      expect(result.wireLength).toBeNull();
    }
  );
});
