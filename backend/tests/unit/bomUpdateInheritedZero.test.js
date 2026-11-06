jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/business/DLQService', () => ({
  recordSideEffectFailure: jest.fn(),
}));

const { createAiMaterialSandbox } = require('../helpers/aiMaterialSandbox');
const { pool } = require('../../src/config/db');
const bomService = require('../../src/services/bomService');
const BOM_ID = 101;
const ZERO_ID = 10012;
const ZERO_MATERIAL_ID = 101;
let sandbox;

function storedDetails(bomId = BOM_ID) {
  return sandbox.database
    .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
    .all(bomId);
}

function logicalDetails(rows) {
  return rows
    .map(({ id: _id, bom_id: _bomId, parent_id, ...row }) => ({
      ...row,
      parentMaterialId: rows.find((parent) => parent.id === parent_id)?.material_id || 0,
    }))
    .sort(
      (a, b) =>
        a.material_id - b.material_id || String(a.position).localeCompare(String(b.position))
    );
}

function editData() {
  return { version: 'V1.0', updated_by: '测试编辑员' };
}

async function expectRejected(details, options) {
  const before = sandbox.businessSnapshot();
  await expect(bomService.updateBom(BOM_ID, editData(), details, options)).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
    statusCode: 400,
  });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(sandbox.connections.every((connection) => !connection.active)).toBe(true);
}

beforeEach(() => {
  jest.resetAllMocks();
  sandbox = createAiMaterialSandbox();
  pool.query.mockImplementation(sandbox.pool.query);
  pool.execute.mockImplementation(sandbox.pool.execute);
  pool.getConnection.mockImplementation(sandbox.pool.getConnection);
  sandbox.database.exec(`
    UPDATE bom_masters SET status=1, approved_by=NULL, approved_at=NULL WHERE id=${BOM_ID};
    UPDATE bom_details SET quantity=0.24, base_quantity=1 WHERE id=10011;
  `);
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
});

afterEach(async () => {
  jest.restoreAllMocks();
  await sandbox.close();
});

test.each([0, 1])(
  'ordinary editing retains an unchanged original zero row and draft status %s',
  async (status) => {
    sandbox.database.prepare('UPDATE bom_masters SET status=? WHERE id=?').run(status, BOM_ID);
    const before = storedDetails();
    const submitted = before.map((row) => ({ ...row, id: String(row.id) }));
    submitted.find((row) => Number(row.id) === ZERO_ID).quantity = '0.0000';
    const result = await bomService.updateBom(BOM_ID, editData(), submitted);
    expect(result).toMatchObject({ id: BOM_ID, draftDerived: false, status });
    expect(logicalDetails(storedDetails())).toEqual(logicalDetails(before));
    expect(
      sandbox.database
        .prepare('SELECT status,approved_by,approved_at FROM bom_masters WHERE id=?')
        .get(BOM_ID)
    ).toMatchObject({ status, approved_by: null, approved_at: null });
  }
);

test('ordinary editing can change another quantity and add a positive row without changing inherited zero or fractional rows', async () => {
  const input = storedDetails();
  input.find((row) => row.material_id === 103).quantity = 4.75;
  input.push({
    material_id: 104,
    quantity: 1.25,
    base_quantity: 1,
    unit_id: 1,
    level: 1,
    parent_id: 0,
  });
  await bomService.updateBom(BOM_ID, editData(), input);
  const persisted = storedDetails();
  expect(persisted).toHaveLength(5);
  expect(persisted.find((row) => row.material_id === ZERO_MATERIAL_ID).quantity).toBe(0);
  expect(persisted.find((row) => row.material_id === 103).quantity).toBe(4.75);
  expect(persisted.find((row) => row.material_id === 104).quantity).toBe(1.25);
  const parent = persisted.find((row) => row.material_id === 201);
  expect(persisted.find((row) => row.material_id === 102)).toMatchObject({
    quantity: 0.24,
    base_quantity: 1,
    level: 2,
    parent_id: parent.id,
  });
});

test('ordinary revision copies an approved original zero into a new unapproved draft while retaining the old details', async () => {
  sandbox.database.exec(
    `UPDATE bom_masters SET approved_by='原审核员', approved_at='2026-11-01' WHERE id=${BOM_ID}`
  );
  const source = storedDetails();
  const result = await bomService.updateBom(BOM_ID, editData(), source);
  expect(result).toMatchObject({ draftDerived: true, version: 'V1.1', status: 1 });
  expect(result.id).not.toBe(BOM_ID);
  expect(storedDetails()).toEqual(source);
  expect(logicalDetails(storedDetails(result.id))).toEqual(logicalDetails(source));
  expect(
    sandbox.database
      .prepare('SELECT status,approved_by,approved_at FROM bom_masters WHERE id=?')
      .get(result.id)
  ).toMatchObject({ status: 1, approved_by: null, approved_at: null });
  expect(
    sandbox.database.prepare('SELECT status,approved_by FROM bom_masters WHERE id=?').get(BOM_ID)
  ).toMatchObject({ status: 2, approved_by: '原审核员' });
});

test('an original zero row may be explicitly changed to a positive quantity', async () => {
  const input = storedDetails();
  input.find((row) => row.id === ZERO_ID).quantity = 0.24;
  await bomService.updateBom(BOM_ID, editData(), input);
  expect(storedDetails().find((row) => row.material_id === ZERO_MATERIAL_ID).quantity).toBe(0.24);
});

test.each([
  [
    'missing original detail ID',
    (row) => {
      delete row.id;
    },
  ],
  [
    'a zero ID from another BOM',
    (row) => {
      row.id = 10022;
    },
  ],
  [
    'an invented detail ID',
    (row) => {
      row.id = 999999;
    },
  ],
  [
    'a boolean detail ID',
    (row) => {
      row.id = true;
    },
  ],
  [
    'an array detail ID',
    (row) => {
      row.id = [ZERO_ID];
    },
  ],
])('ordinary editing rejects %s and rolls back all BOM changes', async (_label, change) => {
  const input = storedDetails();
  change(input.find((row) => row.id === ZERO_ID));
  await expectRejected(input);
});

test('ordinary replacement of an existing zero row keeps its original zero quantity', async () => {
  const input = storedDetails();
  input.find((row) => row.id === ZERO_ID).material_id = 104;
  await bomService.updateBom(BOM_ID, editData(), input);
  expect(storedDetails().find((row) => row.material_id === 104).quantity).toBe(0);
  expect(storedDetails().some((row) => row.material_id === ZERO_MATERIAL_ID)).toBe(false);
});

test('an original zero ID cannot authorize a second zero row by being reused twice', async () => {
  const input = storedDetails();
  input.push({ ...input.find((row) => row.id === ZERO_ID), position: '新增位置' });
  await expectRejected(input);
});

test.each([null, '', undefined, -1])(
  'legacy compatibility never turns an invalid submitted quantity %p into zero',
  async (quantity) => {
    const input = storedDetails();
    input.find((row) => row.id === ZERO_ID).quantity = quantity;
    await expectRejected(input);
  }
);

test.each([null, -1])(
  'an invalid stored original quantity %p cannot authorize a new zero',
  async (storedQuantity) => {
    sandbox.database
      .prepare('UPDATE bom_details SET quantity=? WHERE id=?')
      .run(storedQuantity, ZERO_ID);
    const input = storedDetails();
    input.find((row) => row.id === ZERO_ID).quantity = 0;
    await expectRejected(input);
  }
);

test('a former positive row cannot become zero even with caller-supplied compatibility flags', async () => {
  const input = storedDetails();
  input.find((row) => row.id === 10013).quantity = 0;
  await expectRejected(input, { allowZeroQuantity: true, zeroQuantityDetailIds: new Set([10013]) });
});

test('ordinary editing cannot add a zero row without an authoritative original ID', async () => {
  const input = storedDetails();
  input.push({
    material_id: 104,
    quantity: 0,
    base_quantity: 1,
    unit_id: 1,
    level: 1,
    parent_id: 0,
  });
  await expectRejected(input);
});

test('creating a fresh BOM still requires a positive quantity', async () => {
  const before = sandbox.businessSnapshot();
  await expect(
    bomService.createBom({ product_id: 1, version: 'V9.0', updated_by: '测试编辑员' }, [
      { material_id: ZERO_MATERIAL_ID, quantity: 0, base_quantity: 1, unit_id: 1 },
    ])
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  expect(sandbox.businessSnapshot()).toEqual(before);
});

test('AI mutation can retain a zero of the same identity while changing another positive row', async () => {
  const result = await bomService.mutateBom(BOM_ID, '测试编辑员', (rows) => {
    rows.find((row) => row.material_id === 103).quantity = 4.75;
    return rows;
  });
  expect(result).toMatchObject({ id: BOM_ID, draftDerived: false });
  expect(storedDetails().find((row) => row.material_id === ZERO_MATERIAL_ID).quantity).toBe(0);
  expect(storedDetails().find((row) => row.material_id === 103).quantity).toBe(4.75);
});

test('AI replacement retains the original zero quantity of an existing detail ID', async () => {
  await bomService.mutateBom(BOM_ID, '测试编辑员', (rows) => {
    rows.find((row) => row.id === ZERO_ID).material_id = 104;
    return rows;
  });
  expect(storedDetails().find((row) => row.material_id === 104).quantity).toBe(0);
  expect(storedDetails().some((row) => row.material_id === ZERO_MATERIAL_ID)).toBe(false);
});

test('AI mutation cannot duplicate an inherited zero ID to authorize a second zero row', async () => {
  const before = sandbox.businessSnapshot();
  await expect(
    bomService.mutateBom(BOM_ID, '测试编辑员', (rows) => [
      ...rows,
      { ...rows.find((row) => row.id === ZERO_ID), position: '新增位置' },
    ])
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  expect(sandbox.businessSnapshot()).toEqual(before);
});

test('AI mutation may delete an inherited zero row without adding a zero replacement', async () => {
  await bomService.mutateBom(BOM_ID, '测试编辑员', (rows) =>
    rows.filter((row) => row.id !== ZERO_ID)
  );
  expect(storedDetails()).toHaveLength(3);
  expect(storedDetails().some((row) => row.material_id === ZERO_MATERIAL_ID)).toBe(false);
});
