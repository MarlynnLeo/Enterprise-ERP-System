jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/utils/userHelper', () => ({ getCurrentUserName: jest.fn() }));
jest.mock('../../src/services/business/DLQService', () => ({
  recordSideEffectFailure: jest.fn(),
}));
jest.mock('../../src/services/FileAccessService', () => ({
  normalizeUploadUrl: jest.fn(),
  findAccessRecord: jest.fn(),
  validateBusinessBinding: jest.fn(),
  authorizeMutation: jest.fn(),
  claimExistingUpload: jest.fn(),
  safeMarkDeleted: jest.fn(),
  removeLocalFile: jest.fn(),
}));

const { createAiMaterialSandbox } = require('../helpers/aiMaterialSandbox');
const { pool } = require('../../src/config/db');
const { getCurrentUserName } = require('../../src/utils/userHelper');
const FileAccessService = require('../../src/services/FileAccessService');
const { buildWorkbenchRevision } = require('../../src/utils/workbenchRevision');
const bomService = require('../../src/services/bomService');
const bomController = require('../../src/controllers/common/basedata/bomController');
const BOM_ID = 101;
const FIXED_TIME = '2026-11-06 04:05:06';
let sandbox;

function storedHead(id = BOM_ID) {
  return sandbox.database.prepare('SELECT * FROM bom_masters WHERE id=?').get(id);
}

function storedDetails(id = BOM_ID) {
  return sandbox.database.prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id').all(id);
}

function storedRevision(id = BOM_ID) {
  return buildWorkbenchRevision('bom', storedHead(id), storedDetails(id));
}

async function editBaseline(id = BOM_ID) {
  const bom = await bomService.getBomById(id, { includeWorkbenchRevision: true });
  return {
    bom,
    data: {
      product_id: bom.product_id,
      version: bom.version,
      status: bom.status,
      remark: bom.remark,
      attachment: bom.attachment,
      updated_by: '7',
      workbenchRevision: bom.workbenchRevision,
    },
    details: bom.details.map((row) => ({ ...row })),
  };
}

function addFullDetails() {
  const insert = sandbox.database.prepare(
    'INSERT INTO bom_details (bom_id,material_id,position,quantity,base_quantity,unit_id,level,parent_id) VALUES (?,?,?,?,?,?,1,0)'
  );
  for (let index = 0; index < 43; index += 1) {
    insert.run(BOM_ID, 104, `FULL-${index + 1}`, index === 42 ? 0.24 : 1, 1, 1);
  }
}

async function expectFailedWithoutWrites(
  action,
  code = 'WORKBENCH_EDIT_CONFLICT',
  statusCode = 409
) {
  const before = sandbox.businessSnapshot();
  const firstSql = sandbox.sqlExecutions.length;
  const firstConnection = sandbox.connections.length;
  await expect(action()).rejects.toMatchObject({ code, statusCode });
  expect(sandbox.businessSnapshot()).toEqual(before);
  expect(
    sandbox.sqlExecutions
      .slice(firstSql)
      .filter(({ sql }) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))
  ).toEqual([]);
  expect(sandbox.connections).toHaveLength(firstConnection + 1);
  const connection = sandbox.connections[firstConnection];
  expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(connection.active).toBe(false);
}

function response() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

function request(body) {
  return { params: { id: String(BOM_ID) }, user: { id: 7 }, userPermissions: [], body };
}

function flatBody(baseline) {
  const { workbenchRevision, ...bomData } = baseline.data;
  return { ...bomData, workbenchRevision, details: baseline.details };
}

function enableStatusBooleanDriver() {
  // mysql2's configured tinyint(1) caster returns field.string() === '1'.
  // CAST(... AS SIGNED) changes the result metadata and preserves 0/1/2.
  const castResults = (execute) => async (sql, parameters) => {
    const result = await execute(sql, parameters);
    if (
      /^\s*SELECT/i.test(sql) &&
      /FROM bom_masters/i.test(sql) &&
      !/CAST\((?:bm\.)?status AS SIGNED\) AS status/i.test(sql)
    ) {
      for (const row of result[0]) {
        if (Object.hasOwn(row, 'status')) row.status = String(row.status) === '1';
      }
    }
    return result;
  };
  pool.query.mockImplementation(castResults(sandbox.pool.query));
  pool.execute.mockImplementation(castResults(sandbox.pool.execute));
  const getConnection = pool.getConnection.getMockImplementation();
  pool.getConnection.mockImplementation(async () => {
    const connection = await getConnection();
    for (const method of ['query', 'execute']) {
      const execute = connection[method].getMockImplementation();
      connection[method].mockImplementation(castResults(execute));
    }
    return connection;
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  sandbox = createAiMaterialSandbox();
  pool.query.mockImplementation(sandbox.pool.query);
  pool.execute.mockImplementation(sandbox.pool.execute);
  pool.getConnection.mockImplementation(async () => {
    const connection = await sandbox.pool.getConnection();
    for (const method of [
      'query',
      'execute',
      'beginTransaction',
      'commit',
      'rollback',
      'release',
    ]) {
      connection[method] = jest.fn(connection[method].bind(connection));
    }
    return connection;
  });
  sandbox.database
    .prepare(
      'UPDATE bom_masters SET status=1,approved_by=NULL,approved_at=NULL,created_by=?,updated_by=?,updated_at=? WHERE id=?'
    )
    .run('7', '7', FIXED_TIME, BOM_ID);
  getCurrentUserName.mockResolvedValue('7');
  FileAccessService.normalizeUploadUrl.mockImplementation((value) => value || null);
  jest.spyOn(bomService, '_asyncRecalcStandardCost').mockImplementation(() => {});
});

afterEach(async () => {
  jest.restoreAllMocks();
  await sandbox.close();
});

describe('complete BOM revision snapshots at the HTTP boundary', () => {
  test.each(['list', 'options', 'product versions'])(
    'the %s lookup preserves all 0/1/2 states through the production boolean driver',
    async (kind) => {
      enableStatusBooleanDriver();
      sandbox.database.function('regexp', (pattern, value) =>
        new RegExp(pattern).test(String(value || '')) ? 1 : 0
      );
      const insert = sandbox.database.prepare(
        'INSERT INTO bom_masters (product_id,version,status,created_by,updated_by) VALUES (?,?,?,?,?)'
      );
      const disabled = Number(insert.run(1, 'DRIVER-0', 0, '7', '7').lastInsertRowid);
      const archived = Number(insert.run(1, 'DRIVER-2', 2, '7', '7').lastInsertRowid);
      const code = sandbox.database.prepare('SELECT code FROM materials WHERE id=1').get().code;
      const rows =
        kind === 'list'
          ? (await bomService.getAllBoms(1, 10, { product_id: 1, include_history: true })).data
          : kind === 'options'
            ? await bomService.getBomOptions({ keyword: code, includeHistory: true })
            : (await bomService.getLatestBomByProductId(1)).data;
      expect(rows).toHaveLength(3);
      expect(Object.fromEntries(rows.map((row) => [row.id, row.status]))).toEqual({
        [disabled]: 0,
        [BOM_ID]: 1,
        [archived]: 2,
      });
      expect(
        pool.query.mock.calls.some(([sql]) => /CAST\(bm\.status AS SIGNED\) AS status/i.test(sql))
      ).toBe(true);
    }
  );

  test.each([0, 1, 2])(
    'keeps actual status %s with the production tinyint boolean driver enabled',
    async (status) => {
      enableStatusBooleanDriver();
      sandbox.database.prepare('UPDATE bom_masters SET status=? WHERE id=?').run(status, BOM_ID);
      const bom = await bomService.getBomById(BOM_ID, { includeWorkbenchRevision: true });
      expect(bom.status).toBe(status);
      expect(bom.workbenchRevision).toBe(storedRevision());
      expect(sandbox.connections[0].query.mock.calls[0][0]).toContain(
        'CAST(bm.status AS SIGNED) AS status'
      );
    }
  );

  test('reads every owned row and its revision under one shared-lock transaction', async () => {
    addFullDetails();
    const bom = await bomService.getBomById(BOM_ID, { includeWorkbenchRevision: true });
    expect(bom.details).toHaveLength(47);
    expect(new Set(bom.details.map((row) => row.id)).size).toBe(47);
    expect(bom.workbenchRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(bom.workbenchRevision).toBe(storedRevision());
    expect(bom.created_by).toBe('测试员');
    expect(bom.updated_by).toBe('测试员');
    const connection = sandbox.connections[0];
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.query).toHaveBeenCalledTimes(2);
    for (const [sql, parameters] of connection.query.mock.calls) {
      expect(sql).toMatch(/FOR SHARE\s*$/i);
      expect(parameters).toEqual([BOM_ID]);
    }
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.active).toBe(false);
  });

  test('keeps raw nullable persistence fields in the hash while displaying form defaults', async () => {
    sandbox.database.exec(
      'UPDATE bom_details SET level=NULL,parent_id=NULL,has_sub_bom=NULL,base_quantity=NULL,is_critical=NULL,remark=NULL,position=NULL WHERE id=10013'
    );
    const baseline = await editBaseline();
    expect(baseline.bom.workbenchRevision).toBe(storedRevision());
    expect(baseline.details.find((row) => row.id === 10013)).toMatchObject({
      level: 1,
      parent_id: 0,
      has_sub_bom: 0,
      base_quantity: 1,
      is_critical: 0,
    });
    const saved = await bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
      includeWorkbenchRevision: true,
    });
    expect(saved.workbenchRevision).toBe(storedRevision());
    expect(saved.details).toHaveLength(4);
  });

  test.each(['orphan', 'cycle'])(
    'does not omit %s rows from the full edit baseline',
    async (kind) => {
      if (kind === 'orphan') {
        sandbox.database.exec('UPDATE bom_details SET level=2,parent_id=999999 WHERE id=10013');
      } else {
        sandbox.database.exec(
          'UPDATE bom_details SET level=2,parent_id=10011 WHERE id=10010; UPDATE bom_details SET level=2,parent_id=10010 WHERE id=10011;'
        );
      }
      const bom = await bomService.getBomById(BOM_ID, { includeWorkbenchRevision: true });
      expect(bom.details.map((row) => row.id).sort((a, b) => a - b)).toEqual(
        storedDetails().map((row) => row.id)
      );
      expect(bom.workbenchRevision).toBe(storedRevision());
    }
  );

  test('rolls back and releases a failed complete snapshot read', async () => {
    const failure = new Error('Synthetic complete-detail read failed');
    const before = sandbox.businessSnapshot();
    sandbox.faults.query = (sql) => (/FROM bom_details bd/.test(sql) ? failure : null);
    await expect(bomService.getBomById(BOM_ID, { includeWorkbenchRevision: true })).rejects.toBe(
      failure
    );
    const connection = sandbox.connections[0];
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.active).toBe(false);
    expect(sandbox.businessSnapshot()).toEqual(before);
  });

  test('closes a shared read transaction normally when the BOM does not exist', async () => {
    await expect(
      bomService.getBomById(999999, { includeWorkbenchRevision: true })
    ).resolves.toBeNull();
    const connection = sandbox.connections[0];
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('retains the internal and AI read response without HTTP metadata or an extra transaction', async () => {
    const bom = await bomService.getBomById(BOM_ID);
    expect(bom.details).toHaveLength(4);
    expect(bom).not.toHaveProperty('workbenchRevision');
    expect(pool.getConnection).not.toHaveBeenCalled();
  });

  test('ignores audit times and joined actor labels when deriving the business baseline', async () => {
    const before = await editBaseline();
    sandbox.database.exec(
      "UPDATE bom_masters SET updated_by='8',updated_at='2026-11-06 05:06:07' WHERE id=101; UPDATE users SET real_name='测试新显示名' WHERE id=7;"
    );
    const latest = await editBaseline();
    expect(latest.bom.created_by).toBe('测试新显示名');
    expect(latest.bom.workbenchRevision).toBe(before.bom.workbenchRevision);
    await expect(
      bomService.updateBom(BOM_ID, before.data, before.details, { includeWorkbenchRevision: true })
    ).resolves.toMatchObject({ id: BOM_ID, workbenchRevision: expect.any(String) });
  });
});

describe('BOM compare-and-swap rejects a stale complete payload before writing', () => {
  test('detects a same-second detail-only change even when the master is identical', async () => {
    const baseline = await editBaseline();
    const master = storedHead();
    sandbox.database.exec('UPDATE bom_details SET quantity=4.75 WHERE id=10013');
    expect(storedHead()).toEqual(master);
    expect(storedHead().updated_at).toBe(FIXED_TIME);
    await expectFailedWithoutWrites(() =>
      bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
        includeWorkbenchRevision: true,
      })
    );
  });

  test.each(['quantity', 'add', 'replace', 'no-op'])(
    'rejects an old form after real AI %s mutation while its master remains unchanged',
    async (kind) => {
      const baseline = await editBaseline();
      const master = storedHead();
      const aiResult = await bomService.mutateBom(BOM_ID, '7', (rows) => {
        if (kind === 'quantity') rows.find((row) => row.id === 10013).quantity = 4.75;
        if (kind === 'add')
          rows.push({
            material_id: 104,
            quantity: 1.25,
            base_quantity: 1,
            unit_id: 1,
            position: 'AI-ADD',
            level: 1,
            parent_id: 0,
          });
        if (kind === 'replace') rows.find((row) => row.id === 10012).material_id = 104;
        return rows;
      });
      expect(aiResult).toMatchObject({ id: BOM_ID, draftDerived: false });
      expect(aiResult).not.toHaveProperty('workbenchRevision');
      expect(storedHead()).toEqual(master);
      expect(storedRevision()).not.toBe(baseline.bom.workbenchRevision);
      await expectFailedWithoutWrites(() =>
        bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
          includeWorkbenchRevision: true,
        })
      );
    }
  );

  test('does not derive another obsolete draft after AI revision archived the approved source', async () => {
    sandbox.database
      .prepare('UPDATE bom_masters SET approved_by=?,approved_at=? WHERE id=?')
      .run('7', FIXED_TIME, BOM_ID);
    const baseline = await editBaseline();
    const oldDetails = storedDetails();
    const aiResult = await bomService.mutateBom(BOM_ID, '7', (rows) => {
      rows.find((row) => row.id === 10013).quantity = 4.75;
      return rows;
    });
    expect(aiResult).toMatchObject({ draftDerived: true, status: 1, version: 'V1.1' });
    expect(aiResult.id).not.toBe(BOM_ID);
    expect(storedHead()).toMatchObject({ status: 2, approved_by: '7' });
    expect(storedDetails()).toEqual(oldDetails);
    await expectFailedWithoutWrites(() =>
      bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
        includeWorkbenchRevision: true,
      })
    );
  });

  test('detects a status change without any detail or timestamp change', async () => {
    const baseline = await editBaseline();
    sandbox.database.exec('UPDATE bom_masters SET status=0 WHERE id=101');
    await expectFailedWithoutWrites(() =>
      bomService.updateBom(BOM_ID, baseline.data, baseline.details)
    );
  });

  test.each(['deleted', 'missing'])(
    'a %s BOM with a supplied baseline returns 409',
    async (kind) => {
      const baseline = await editBaseline();
      if (kind === 'deleted')
        sandbox.database.exec("UPDATE bom_masters SET deleted_at='2026-11-06' WHERE id=101");
      await expectFailedWithoutWrites(() =>
        bomService.updateBom(kind === 'missing' ? 999999 : BOM_ID, baseline.data, baseline.details)
      );
    }
  );

  test.each(
    ['workbenchRevision', 'workbench_revision'].flatMap((key) =>
      [null, '', 'invalid-revision', '0'.repeat(64)].map((value) => [key, value])
    )
  )('cannot bypass CAS with supplied %s=%p', async (key, value) => {
    const baseline = await editBaseline();
    delete baseline.data.workbenchRevision;
    baseline.data[key] = value;
    await expectFailedWithoutWrites(() =>
      bomService.updateBom(BOM_ID, baseline.data, baseline.details)
    );
  });

  test('checks a conflict before invoking a caller mutation callback', async () => {
    const baseline = await editBaseline();
    sandbox.database.exec('UPDATE bom_details SET quantity=4.75 WHERE id=10013');
    const mutate = jest.fn((rows) => rows);
    await expectFailedWithoutWrites(() =>
      bomService.updateBom(BOM_ID, baseline.data, null, { mutate })
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  test('leaves an externally owned transaction for its caller to roll back', async () => {
    const baseline = await editBaseline();
    sandbox.database.exec('UPDATE bom_details SET quantity=4.75 WHERE id=10013');
    const before = sandbox.businessSnapshot();
    const connection = await pool.getConnection();
    await connection.beginTransaction();
    await expect(
      bomService.updateBom(BOM_ID, baseline.data, baseline.details, { connection })
    ).rejects.toMatchObject({ code: 'WORKBENCH_EDIT_CONFLICT', statusCode: 409 });
    expect(connection.active).toBe(true);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).not.toHaveBeenCalled();
    expect(sandbox.businessSnapshot()).toEqual(before);
    await connection.rollback();
    connection.release();
  });

  test.each([true, false])(
    'refuses editing an archived BOM even with hasRevision=%s',
    async (hasRevision) => {
      enableStatusBooleanDriver();
      sandbox.database.exec("UPDATE bom_masters SET status=2,approved_by='7' WHERE id=101");
      const baseline = await editBaseline();
      if (!hasRevision) delete baseline.data.workbenchRevision;
      await expectFailedWithoutWrites(
        () => bomService.updateBom(BOM_ID, baseline.data, baseline.details),
        'VALIDATION_ERROR',
        400
      );
      expect(sandbox.connections[1].query.mock.calls[0][0]).toContain(
        'CAST(status AS SIGNED) AS status'
      );
    }
  );
});

describe('successful BOM saves return a newly persisted complete baseline', () => {
  test.each(['测试审核员', 'operator', ''])(
    'retains the varchar approval identity %p when deriving a fresh draft',
    async (approvedBy) => {
      sandbox.database
        .prepare('UPDATE bom_masters SET approved_by=?,approved_at=? WHERE id=?')
        .run(approvedBy, FIXED_TIME, BOM_ID);
      const baseline = await editBaseline();
      expect(baseline.bom.approved).toBe(1);
      expect(baseline.bom.workbenchRevision).toBe(storedRevision());
      const saved = await bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
        includeWorkbenchRevision: true,
      });
      expect(saved).toMatchObject({ draftDerived: true, status: 1, approved_by: null });
      expect(storedHead().approved_by).toBe(approvedBy);
      expect(saved.workbenchRevision).toBe(storedRevision(saved.id));
    }
  );

  test.each([false, true])(
    'saves all 47 rows with actual IDs and matching fresh revision for approved=%s',
    async (approved) => {
      addFullDetails();
      if (approved)
        sandbox.database
          .prepare('UPDATE bom_masters SET approved_by=?,approved_at=? WHERE id=?')
          .run('7', FIXED_TIME, BOM_ID);
      const baseline = await editBaseline();
      baseline.details.find((row) => row.material_id === 103).quantity = 4.75;
      const submittedIds = new Set(baseline.details.map((row) => row.id));
      const saved = await bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
        includeWorkbenchRevision: true,
      });
      expect(saved).toMatchObject({
        draftDerived: approved,
        status: 1,
        approved_by: null,
        approved_at: null,
      });
      expect(saved.id === BOM_ID).toBe(!approved);
      expect(saved.details).toHaveLength(47);
      expect(saved.details.map((row) => row.id).sort((a, b) => a - b)).toEqual(
        storedDetails(saved.id).map((row) => row.id)
      );
      expect(saved.details.every((row) => !submittedIds.has(row.id))).toBe(true);
      expect(saved.details.every((row) => row.bom_id === saved.id)).toBe(true);
      expect(saved.workbenchRevision).toBe(storedRevision(saved.id));
      const latest = await bomService.getBomById(saved.id, { includeWorkbenchRevision: true });
      expect(latest.details).toHaveLength(47);
      expect(latest.workbenchRevision).toBe(saved.workbenchRevision);
      const parent = saved.details.find((row) => row.material_id === 201);
      expect(saved.details.find((row) => row.material_id === 102)).toMatchObject({
        parent_id: parent.id,
        level: 2,
      });
      expect(saved.details.find((row) => row.material_id === 101).quantity).toBe(0);
      expect(saved.details.find((row) => row.material_id === 103).quantity).toBe(4.75);
      const connection = sandbox.connections[1];
      expect(connection.query.mock.calls[0][0]).toMatch(/FOR UPDATE$/);
      expect(connection.query.mock.calls[1][0]).toMatch(/FROM bom_details bd.*FOR UPDATE$/);
      expect(connection.commit).toHaveBeenCalledTimes(1);
      expect(connection.rollback).not.toHaveBeenCalled();
      expect(connection.release).toHaveBeenCalledTimes(1);
    }
  );

  test('a legacy HTTP save without expected metadata still returns the real persisted baseline', async () => {
    const baseline = await editBaseline();
    delete baseline.data.workbenchRevision;
    const saved = await bomService.updateBom(BOM_ID, baseline.data, baseline.details, {
      includeWorkbenchRevision: true,
    });
    expect(saved.workbenchRevision).toBe(storedRevision());
    expect(saved.details.map((row) => row.id).sort((a, b) => a - b)).toEqual(
      storedDetails().map((row) => row.id)
    );
  });

  test('an internal save with undefined expected metadata preserves its legacy response contract', async () => {
    const baseline = await editBaseline();
    baseline.data.workbenchRevision = undefined;
    const saved = await bomService.updateBom(BOM_ID, baseline.data, baseline.details);
    expect(saved).toMatchObject({ id: BOM_ID, draftDerived: false, status: 1 });
    expect(saved).not.toHaveProperty('workbenchRevision');
    expect(saved).not.toHaveProperty('workbench_revision');
    expect(saved.details).toEqual(baseline.details);
  });
});

describe('BOM HTTP revision metadata and typed conflict responses', () => {
  test('complete GET enables revision metadata and serializes its token unchanged', async () => {
    const bom = { ...storedHead(), details: storedDetails(), workbenchRevision: storedRevision() };
    const get = jest.spyOn(bomService, 'getBomById').mockResolvedValue(bom);
    const res = response();
    await bomController.getBomById(request(), res);
    expect(get).toHaveBeenCalledWith(String(BOM_ID), { includeWorkbenchRevision: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.workbenchRevision).toBe(bom.workbenchRevision);
  });

  test('GET by product also returns complete HTTP metadata', async () => {
    const bom = { ...storedHead(), details: storedDetails(), workbenchRevision: storedRevision() };
    pool.query.mockResolvedValueOnce([[{ id: BOM_ID }]]);
    const get = jest.spyOn(bomService, 'getBomById').mockResolvedValue(bom);
    const res = response();
    await bomController.getBomByProductId({ params: { productId: '1' } }, res);
    expect(get).toHaveBeenCalledWith(BOM_ID, { includeWorkbenchRevision: true });
    expect(res.json.mock.calls[0][0].data.workbenchRevision).toBe(bom.workbenchRevision);
  });

  test.each([
    'flat camel',
    'flat snake',
    'nested camel',
    'nested snake',
    'outer camel',
    'outer snake',
  ])('PUT preserves a %s revision and requests the fresh HTTP response', async (kind) => {
    const baseline = await editBaseline();
    const { workbenchRevision, ...header } = baseline.data;
    const key = kind.endsWith('snake') ? 'workbench_revision' : 'workbenchRevision';
    const body = kind.startsWith('flat')
      ? { ...header, [key]: workbenchRevision, details: baseline.details }
      : kind.startsWith('nested')
        ? { bomData: { ...header, [key]: workbenchRevision }, details: baseline.details }
        : { bomData: header, [key]: workbenchRevision, details: baseline.details };
    const update = jest
      .spyOn(bomService, 'updateBom')
      .mockResolvedValue({ id: BOM_ID, workbenchRevision, details: storedDetails() });
    const res = response();
    await bomController.updateBom(request(body), res);
    expect(update).toHaveBeenCalledWith(
      String(BOM_ID),
      expect.objectContaining({ workbench_revision: workbenchRevision }),
      expect.any(Array),
      { includeWorkbenchRevision: true }
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].data.workbenchRevision).toBe(workbenchRevision);
  });

  test.each([null, '', 'invalid-revision'])(
    'a nested explicit %p cannot fall back to an outer valid baseline',
    async (revision) => {
      const baseline = await editBaseline();
      const { workbenchRevision, ...header } = baseline.data;
      const before = sandbox.businessSnapshot();
      const res = response();
      await bomController.updateBom(
        request({
          bomData: { ...header, workbenchRevision: revision },
          workbenchRevision,
          details: baseline.details,
        }),
        res
      );
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json.mock.calls[0][0]).toMatchObject({
        success: false,
        code: 'WORKBENCH_EDIT_CONFLICT',
        errorCode: 'WORKBENCH_EDIT_CONFLICT',
      });
      expect(sandbox.businessSnapshot()).toEqual(before);
    }
  );

  test('an explicit null camel alias is retained even beside a valid snake alias', async () => {
    const baseline = await editBaseline();
    const before = sandbox.businessSnapshot();
    const res = response();
    await bomController.updateBom(
      request({
        ...flatBody(baseline),
        workbenchRevision: null,
        workbench_revision: baseline.bom.workbenchRevision,
      }),
      res
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(sandbox.businessSnapshot()).toEqual(before);
  });

  test('a real stale PUT returns the conflict code rather than success or a generic server error', async () => {
    const baseline = await editBaseline();
    sandbox.database.exec('UPDATE bom_details SET quantity=4.75 WHERE id=10013');
    const before = sandbox.businessSnapshot();
    const res = response();
    await bomController.updateBom(request(flatBody(baseline)), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0]).toMatchObject({
      success: false,
      code: 'WORKBENCH_EDIT_CONFLICT',
      errorCode: 'WORKBENCH_EDIT_CONFLICT',
    });
    expect(sandbox.businessSnapshot()).toEqual(before);
    expect(FileAccessService.claimExistingUpload).not.toHaveBeenCalled();
  });

  test('a deleted record with a previous revision returns 409 from the controller pre-read', async () => {
    const baseline = await editBaseline();
    sandbox.database.exec("UPDATE bom_masters SET deleted_at='2026-11-06' WHERE id=101");
    const update = jest.spyOn(bomService, 'updateBom');
    const res = response();
    await bomController.updateBom(request(flatBody(baseline)), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'WORKBENCH_EDIT_CONFLICT' });
    expect(update).not.toHaveBeenCalled();
  });

  test('a legacy request for a deleted BOM retains the ordinary 404 response', async () => {
    const baseline = await editBaseline();
    delete baseline.data.workbenchRevision;
    sandbox.database.exec("UPDATE bom_masters SET deleted_at='2026-11-06' WHERE id=101");
    const body = { ...baseline.data, details: baseline.details };
    const res = response();
    await bomController.updateBom(request(body), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json.mock.calls[0][0]).toMatchObject({ errorCode: 'NOT_FOUND' });
  });

  test('an explicit server failure cannot be downgraded to a business conflict', async () => {
    const baseline = await editBaseline();
    jest.spyOn(bomService, 'updateBom').mockRejectedValue(
      Object.assign(new Error('Synthetic server failure'), {
        code: 'WORKBENCH_EDIT_CONFLICT',
        statusCode: 503,
      })
    );
    const res = response();
    await bomController.updateBom(request(flatBody(baseline)), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0]).toMatchObject({ code: 'SERVER_ERROR' });
  });
});
