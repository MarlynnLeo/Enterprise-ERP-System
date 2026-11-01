/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
const { pool } = require('../../src/config/db');
const generator = require('../../src/services/business/CodeGeneratorService');
const makeRule = (overrides = {}) => ({
  id: 5, business_type: 'purchase_order', name: '采购订单', prefix: 'PO', date_format: 'YYMMDD',
  separator: '', sequence_length: 3, reset_cycle: 'daily', initial_value: 1, step: 1,
  description: null, is_active: 1, ...overrides,
});
const makeConnection = () => ({ query: jest.fn(), beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn() });
const writes = conn => conn.query.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql));
const sequenceWrites = conn => writes(conn).filter(([sql]) => /coding_sequences/i.test(sql));
let db;
beforeEach(() => {
  pool.query.mockReset(); pool.getConnection.mockReset();
  db = makeConnection(); pool.getConnection.mockResolvedValue(db);
});
describe('issued document number sequence retention', () => {
  test('deleting an issued rule preserves both the rule and its historical sequence high water mark', async () => {
    db.query.mockResolvedValueOnce([[makeRule()]]).mockResolvedValueOnce([[{ id: 8, current_value: 125 }]]);
    await expect(generator.deleteRule(5)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('停用') });
    expect(writes(db)).toEqual([]);
    expect(sequenceWrites(db)).toEqual([]);
    expect(db.query.mock.calls.every(([sql]) => sql.endsWith('FOR UPDATE'))).toBe(true);
    expect(db.rollback).toHaveBeenCalledTimes(1);
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.release).toHaveBeenCalledTimes(1);
  });
  test.each([undefined, '20261025'])('reset rejects issued numbers for period %s without writing', async period => {
    pool.query.mockResolvedValueOnce([[{ id: 8 }]]);
    await expect(generator.resetSequence('purchase_order', period)).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('不能重置') });
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toMatch(/^SELECT /);
    expect(pool.query.mock.calls[0][1]).toEqual(period ? ['purchase_order', period] : ['purchase_order']);
  });
  test('an unused sequence reset is a no-op, so concurrent first allocation cannot be removed', async () => {
    pool.query.mockResolvedValueOnce([[]]);
    await expect(generator.resetSequence('purchase_order')).resolves.toEqual({ success: true });
    expect(pool.query.mock.calls.every(([sql]) => sql.startsWith('SELECT '))).toBe(true);
  });
});

describe('numbering identity survives rule mutations', () => {
  test('only an unused rule can be physically deleted and deletion never writes to sequences', async () => {
    db.query.mockResolvedValueOnce([[makeRule()]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([{ affectedRows: 1 }]);
    await expect(generator.deleteRule(5)).resolves.toEqual({ success: true });
    expect(writes(db)).toEqual([['DELETE FROM coding_rules WHERE id = ?', [5]]]);
    expect(sequenceWrites(db)).toEqual([]);
    expect(db.commit).toHaveBeenCalledTimes(1);
  });
  test.each([
    ['reset_cycle', 'monthly'], ['date_format', 'YYYYMMDD'], ['prefix', 'NEW'],
    ['separator', '-'], ['sequence_length', 4], ['initial_value', 0], ['step', 2],
  ])('issued rules reject changing %s without altering their high water mark', async (field, value) => {
    db.query.mockResolvedValueOnce([[makeRule()]]).mockResolvedValueOnce([[{ id: 8, current_value: 125 }]]);
    await expect(generator.updateRule(5, { [field]: value })).rejects.toMatchObject({ statusCode: 409 });
    expect(writes(db)).toEqual([]); expect(sequenceWrites(db)).toEqual([]);
  });
  test('name, description and deactivation remain editable after issuing numbers', async () => {
    const saved = makeRule({ name: '旧编号', description: '停用保留', is_active: 0, has_issued_sequences: 1 });
    db.query.mockResolvedValueOnce([[makeRule()]]).mockResolvedValueOnce([[{ id: 8, current_value: 125 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[saved]]);
    await expect(generator.updateRule(5, { name: saved.name, description: saved.description, is_active: 0 })).resolves.toEqual(saved);
    expect(writes(db)[0][1]).toEqual(['旧编号', 'PO', 'YYMMDD', '', 3, 'daily', 1, 1, '停用保留', 0, 5]);
    expect(sequenceWrites(db)).toEqual([]); expect(pool.query).not.toHaveBeenCalled();
  });
  test('a legacy unsafe rule can be deactivated while preserving its exact numbering configuration', async () => {
    const legacy = makeRule({ prefix: '', date_format: '', step: 0, sequence_length: 12 });
    db.query.mockResolvedValueOnce([[legacy]]).mockResolvedValueOnce([[{ id: 8 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[{ ...legacy, is_active: 0 }]]);
    await generator.updateRule(5, { ...legacy, is_active: 0 });
    expect(writes(db)[0][1]).toEqual(['采购订单', '', '', '', 12, 'daily', 1, 0, null, 0, 5]);
    expect(sequenceWrites(db)).toEqual([]);
  });
  test('an unused rule may change its cycle before its first allocation', async () => {
    db.query.mockResolvedValueOnce([[makeRule()]]).mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]).mockResolvedValueOnce([[makeRule({ reset_cycle: 'monthly' })]]);
    await expect(generator.updateRule(5, { reset_cycle: 'monthly' })).resolves.toMatchObject({ reset_cycle: 'monthly' });
    expect(writes(db)[0][1][5]).toBe('monthly');
  });
  test.each(['updateRule', 'deleteRule'])('%s returns 404 when the target no longer exists', async method => {
    db.query.mockResolvedValueOnce([[]]);
    await expect(generator[method](5, { name: '已删除' })).rejects.toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
    expect(writes(db)).toEqual([]); expect(db.rollback).toHaveBeenCalledTimes(1);
  });
  test('orphaned historical sequences prevent recreating a rule under a different cycle', async () => {
    db.query.mockResolvedValueOnce([{ insertId: 6 }]).mockResolvedValueOnce([[{ id: 8, current_value: 125 }]]);
    await expect(generator.createRule(makeRule({ reset_cycle: 'monthly' }))).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('历史流水') });
    expect(db.query.mock.calls[0][0]).toMatch(/^INSERT INTO coding_rules/);
    expect(db.query.mock.calls[1][0]).toContain('FOR UPDATE');
    expect(sequenceWrites(db)).toEqual([]); expect(db.rollback).toHaveBeenCalledTimes(1); expect(db.commit).not.toHaveBeenCalled();
  });
  test('a duplicate business type is a conflict and rolls back creation', async () => {
    db.query.mockRejectedValueOnce(Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' }));
    await expect(generator.createRule(makeRule())).rejects.toMatchObject({ statusCode: 409, code: 'CONFLICT' });
    expect(db.rollback).toHaveBeenCalledTimes(1);
  });
});

describe('allocation and rule mutation transaction boundaries', () => {
  test.each(['delete', 'cycle'])('%s waits for the allocating transaction and reads its committed high water mark', async action => {
    let unlock, notifyAttempt;
    const released = new Promise(resolve => { unlock = resolve; });
    const attempted = new Promise(resolve => { notifyAttempt = resolve; });
    const caller = makeConnection();
    let held = false, highWaterMark = null;
    caller.query.mockImplementation(async sql => {
      if (sql.includes('FROM coding_rules')) { held = true; return [[makeRule()]]; }
      return [{ affectedRows: 1, insertId: 17 }];
    });
    caller.commit.mockImplementation(async () => { highWaterMark = 1; held = false; unlock(); });
    await generator.nextCode('purchase_order', caller);
    expect(caller.beginTransaction).not.toHaveBeenCalled(); expect(caller.commit).not.toHaveBeenCalled(); expect(caller.release).not.toHaveBeenCalled();
    db.query.mockImplementation(async sql => {
      if (sql.includes('FROM coding_rules')) {
        notifyAttempt(); if (held && sql.endsWith('FOR UPDATE')) await released;
        return [[makeRule()]];
      }
      if (sql.includes('FROM coding_sequences')) {
        // 模拟 RR 下旧快照不可见，而当前锁读可见刚提交的发号记录。
        return [sql.endsWith('FOR UPDATE') && highWaterMark != null ? [{ id: 8, current_value: highWaterMark }] : []];
      }
      return [{ affectedRows: 1 }];
    });
    let settled = false;
    const mutation = action === 'delete' ? generator.deleteRule(5) : generator.updateRule(5, { reset_cycle: 'monthly' });
    const outcome = mutation.then(value => ({ value }), error => ({ error })).finally(() => { settled = true; });
    await attempted;
    expect(settled).toBe(false); expect(writes(db)).toEqual([]);
    await caller.commit();
    expect((await outcome).error).toMatchObject({ statusCode: 409 });
    expect(highWaterMark).toBe(1); expect(writes(db)).toEqual([]); expect(sequenceWrites(db)).toEqual([]);
  });
  test.each(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'ECONNRESET'])('propagates %s without controlling an outer transaction', async code => {
    const caller = makeConnection(), error = Object.assign(new Error(code), { code });
    caller.query.mockRejectedValueOnce(error);
    await expect(generator.nextCode('purchase_order', caller)).rejects.toBe(error);
    for (const method of ['beginTransaction', 'commit', 'rollback', 'release']) expect(caller[method]).not.toHaveBeenCalled();
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
  test('disabled rules fail distinctly so a missing-rule fallback cannot bypass deactivation', async () => {
    db.query.mockResolvedValueOnce([[makeRule({ is_active: 0 })]]);
    const error = await generator.nextCode('purchase_order').catch(value => value);
    expect(error).toMatchObject({ statusCode: 409, message: expect.stringContaining('已停用') });
    expect(error.message).not.toMatch(/编码规则未配置/);
    expect(writes(db)).toEqual([]); expect(db.rollback).toHaveBeenCalledTimes(1);
  });
});

describe('unsafe numbering configuration is rejected before allocation', () => {
  test.each([
    { reset_cycle: 'daily', date_format: '' }, { reset_cycle: 'daily', date_format: 'YYMM' },
    { reset_cycle: 'monthly', date_format: 'YYYY' }, { reset_cycle: 'yearly', date_format: '' },
    { reset_cycle: 'weekly' }, { date_format: 'MMDD' }, { step: 0 }, { step: -1 },
    { step: 1.5 }, { step: true }, { initial_value: -1 }, { initial_value: 2147483648 },
    { initial_value: null }, { sequence_length: 0 }, { sequence_length: 11 },
  ])('rejects unsafe new rule %j before any write', async overrides => {
    await expect(generator.createRule(makeRule(overrides))).rejects.toMatchObject({ statusCode: 400 });
    expect(pool.getConnection).not.toHaveBeenCalled(); expect(writes(db)).toEqual([]);
  });
  test('legacy unsafe rules cannot issue another potentially repeated code', async () => {
    db.query.mockResolvedValueOnce([[makeRule({ date_format: '' })]]);
    await expect(generator.nextCode('purchase_order')).rejects.toMatchObject({ statusCode: 400 });
    expect(writes(db)).toEqual([]); expect(db.rollback).toHaveBeenCalledTimes(1);
  });
});
