const { DatabaseSync } = require('node:sqlite');
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
const { pool } = require('../../src/config/db');
const controller = require('../../src/controllers/business/hr/hrController');
const { attendanceRuleValue } = require('../../src/services/business/hr/attendanceRuleInput');
let db, conn, failId;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const value = id => JSON.parse(db.prepare('SELECT rule_value FROM hr_attendance_rules WHERE id=?').get(id).rule_value);
beforeEach(() => {
  jest.clearAllMocks(); failId = null;
  db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE hr_attendance_rules (id INTEGER PRIMARY KEY, rule_key TEXT, rule_value TEXT, description TEXT)');
  db.prepare('INSERT INTO hr_attendance_rules VALUES (?,?,?,?)').run(1, 'full_attendance_bonus', '{"amount":100,"desc":"保留原说明"}', '原备注');
  db.prepare('INSERT INTO hr_attendance_rules VALUES (?,?,?,?)').run(2, 'late_fine_tier1', '{"min_minutes":1,"max_minutes":15,"fine":10}', '迟到第一档');
  conn = { beginTransaction: jest.fn(async () => db.exec('BEGIN')), commit: jest.fn(async () => db.exec('COMMIT')),
    rollback: jest.fn(async () => db.exec('ROLLBACK')), release: jest.fn(), query: jest.fn(async (sql, params) => {
      const statement = db.prepare(sql.replace(/ FOR UPDATE$/, ''));
      if (/^SELECT/.test(sql)) return [statement.all(...params)];
      if (params[2] === failId) throw new Error('isolated write failure');
      return [{ affectedRows: statement.run(...params).changes }];
    }) };
  pool.getConnection.mockResolvedValue(conn);
});
afterEach(() => db.close());
test.each(['{bad', '[]', 'null', '{"amount":-1}', '{"amount":"10"}', '{"cancel":"false"}', '{"rate":1.1}', '{"count":1.5}', '{"amount":null}', '{"nested":{}}'])('rejects invalid rule %s before a database write', async ruleValue => {
  const res = response();
  await controller.updateAttendanceRule({ params: { id: 1 }, body: { ruleValue } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(pool.getConnection).not.toHaveBeenCalled();
  expect(value(1).amount).toBe(100);
});
test('preserves omitted fields and description, including configured zero', async () => {
  const res = response();
  await controller.updateAttendanceRule({ params: { id: 1 }, body: { ruleValue: { amount: 0 } } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(value(1)).toEqual({ amount: 0, desc: '保留原说明' });
  expect(db.prepare('SELECT description FROM hr_attendance_rules WHERE id=1').get().description).toBe('原备注');
  expect(conn.commit).toHaveBeenCalledTimes(1); expect(conn.release).toHaveBeenCalledTimes(1);
});
test('validates every batch row before its first update', async () => {
  const res = response();
  await controller.updateAttendanceRules({ body: { rules: [
    { id: 1, ruleValue: { amount: 200 } }, { id: 2, ruleValue: { min_minutes: 20 } },
  ] } }, res);
  expect(res.status).toHaveBeenCalledWith(400); expect(value(1).amount).toBe(100);
  expect(conn.query.mock.calls.every(([sql]) => /^SELECT/.test(sql))).toBe(true);
  expect(conn.rollback).toHaveBeenCalledTimes(1);
});
test('a later write failure rolls back an earlier rule in the same batch', async () => {
  failId = 2;
  const res = response();
  await controller.updateAttendanceRules({ body: { rules: [
    { id: 1, ruleValue: { amount: 200 } }, { id: 2, ruleValue: { fine: 20 } },
  ] } }, res);
  expect(res.status).toHaveBeenCalledWith(500); expect(value(1).amount).toBe(100); expect(value(2).fine).toBe(10);
  expect(conn.rollback).toHaveBeenCalledTimes(1); expect(conn.release).toHaveBeenCalledTimes(1);
});
test('the whole valid batch commits and locks rows in a stable order', async () => {
  const res = response();
  await controller.updateAttendanceRules({ body: { rules: [
    { id: 2, ruleValue: { fine: 0 } }, { id: 1, ruleValue: { amount: 0 }, description: '' },
  ] } }, res);
  expect(res.status).toHaveBeenCalledWith(200); expect(value(1).amount).toBe(0); expect(value(2).fine).toBe(0);
  expect(conn.query.mock.calls[0]).toEqual([expect.stringMatching(/ORDER BY id FOR UPDATE$/), [1, 2]]);
  expect(conn.commit).toHaveBeenCalledTimes(1);
});
test('a missing rule is a 404 with no writes', async () => {
  const res = response();
  await controller.updateAttendanceRule({ params: { id: 99 }, body: { ruleValue: { amount: 1 } } }, res);
  expect(res.status).toHaveBeenCalledWith(404); expect(conn.query).toHaveBeenCalledTimes(1);
  expect(conn.rollback).toHaveBeenCalledTimes(1);
});
test('false, zero, and custom scalar metadata retain their exact types', () => {
  expect(attendanceRuleValue({ cancel: false, fine: 0, desc: '说明', treatment: '扣款' })).toEqual({ cancel: false, fine: 0, desc: '说明', treatment: '扣款' });
});
