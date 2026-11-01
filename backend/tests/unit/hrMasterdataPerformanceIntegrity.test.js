/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
const { pool } = require('../../src/config/db');
const { performance } = require('../../src/controllers/business/enhancedModulesController');
const { employeeInput, attendanceInput } = require('../../src/services/business/hr/hrInput');
const resDouble = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const score = () => ({ grade: 'A', totalScore: 90, evaluatorComment: '达成目标', items: [{ id: 11, finalScore: 90, managerScore: 90, actualValue: 100 }] });
let conn;
beforeEach(() => {
  jest.clearAllMocks();
  conn = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), query: jest.fn() };
  pool.getConnection.mockResolvedValue(conn);
});

describe('HR HTTP input preserves employee and complete attendance values', () => {
  test('accepts camel employee allowances and canonical insurance values', () => {
    expect(employeeInput({ employeeNo: ' E01 ', name: ' 张三 ', positionAllowance: 200, housingAllowance: 300, mealAllowance: 100, overtimeRate: 20, employmentStatus: 'probation', insuranceType: '有社保有公积金' }, { create: true })).toEqual({ employee_no: 'E01', name: '张三', position_allowance: 200, housing_allowance: 300, meal_allowance: 100, overtime_rate: 20, employment_status: 'probation', insurance_type: '有社有公' });
  });
  test.each([NaN, Infinity, -1, null, '', true])('rejects invalid salary input %s', value => {
    expect(() => employeeInput({ baseSalary: value })).toThrow();
  });
  test('retains zero monthly counters and remark', () => {
    const data = { period: '2026-10', records: [{ employeeId: 7, daysInMonth: 21.75, leaveDays: 0, vacationDays: 0, overtimeHours: 0, fullAttendance: false, remark: '核对后调整' }] };
    expect(attendanceInput(data).records[0]).toEqual({ employee_id: 7, days_in_month: 21.75, leave_days: 0, vacation_days: 0, overtime_hours: 0, full_attendance: false, remark: '核对后调整' });
    expect(() => attendanceInput({ ...data, records: [data.records[0], { ...data.records[0] }] })).toThrow('重复员工');
    expect(() => attendanceInput({ ...data, period: '2026-13' })).toThrow();
    expect(() => attendanceInput({ ...data, records: [{ employeeId: 7 }] })).toThrow();
  });
});

describe('performance writes enforce record ownership and lifecycle', () => {
  test('checks the evaluator against the actual users status field', async () => {
    conn.query.mockResolvedValueOnce([[{ id: 1, status: 'in_progress' }]])
      .mockResolvedValueOnce([[{ id: 7, name: '员工', department_id: 4 }]])
      .mockResolvedValueOnce([[]]);
    const res = resDouble();
    await performance.createEvaluation({ user: { id: 2 }, body: { periodId: 1, employeeId: 7, items: [{ indicatorId: 3, weight: 100 }] } }, res);
    expect(conn.query.mock.calls[2]).toEqual(['SELECT id FROM users WHERE id = ? AND status = ?', [2, 1]]);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledTimes(1);
  });
  test('maps camel indicator and period values into real SQL parameters', async () => {
    pool.query.mockResolvedValueOnce([{ insertId: 4 }]).mockResolvedValueOnce([[{ id: 4 }]]);
    const res = resDouble();
    await performance.createIndicator({ body: { code: 'Q1', name: '质量', targetValue: 99, scoringMethod: 'manual', weight: 100 } }, res);
    expect(pool.query.mock.calls[0][1]).toEqual(['Q1', '质量', 'other', '', '', 99, 100, 'manual', '']);
    expect(res.status).toHaveBeenCalledWith(200);
    pool.query.mockResolvedValueOnce([{ insertId: 5 }]);
    await performance.createPeriod({ body: { name: '十月', type: 'monthly', startDate: '2026-10-01', endDate: '2026-10-31' }, user: { id: 1 } }, resDouble());
    expect(pool.query.mock.calls[2][1]).toEqual(['十月', 'monthly', '2026-10-01', '2026-10-31', 'draft', 1]);
  });
  test('rejects an item from another evaluation and rolls back before any update', async () => {
    conn.query.mockResolvedValueOnce([[{ id: 1, status: 'draft', period_status: 'scoring' }]]).mockResolvedValueOnce([[{ id: 22 }]]);
    const res = resDouble();
    await performance.scoreEvaluation({ params: { id: 1 }, body: score() }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(conn.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.release).toHaveBeenCalledTimes(1);
  });
  test('locks the evaluation and restricts the item write to its parent', async () => {
    conn.query.mockResolvedValueOnce([[{ id: 1, status: 'draft', period_status: 'scoring' }]]).mockResolvedValueOnce([[{ id: 11 }]]).mockResolvedValue([{ affectedRows: 1 }]);
    const res = resDouble();
    await performance.scoreEvaluation({ params: { id: 1 }, body: score() }, res);
    expect(conn.query.mock.calls[0][0]).toMatch(/FOR UPDATE/);
    expect(conn.query.mock.calls[2]).toEqual([expect.stringMatching(/WHERE id=\? AND evaluation_id=\?/), [null, 90, 90, 100, '', 11, 1]]);
    expect(conn.commit).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(200);
  });
  test.each([
    { status: 'completed', period_status: 'scoring' },
    { status: 'draft', period_status: 'completed' },
    { status: 'draft', period_status: 'draft' },
  ])('prevents repeat or closed-period scoring: %j', async state => {
    conn.query.mockResolvedValueOnce([[{ id: 1, ...state }]]);
    const res = resDouble();
    await performance.scoreEvaluation({ params: { id: 1 }, body: score() }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(conn.query).toHaveBeenCalledTimes(1);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
  });
  test.each([{ ...score(), totalScore: 101 }, { ...score(), grade: 'E' }, { ...score(), items: [{ id: 11, finalScore: -1 }] }, { ...score(), items: [score().items[0], score().items[0]] }])('rejects invalid scores before opening a transaction', async body => {
    const res = resDouble();
    await performance.scoreEvaluation({ params: { id: 1 }, body }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
  test('refuses completion while an employee evaluation is unfinished', async () => {
    conn.query.mockResolvedValueOnce([[{ id: 1, status: 'scoring' }]]).mockResolvedValueOnce([[{ id: 1, status: 'draft' }]]);
    const res = resDouble();
    await performance.updatePeriodStatus({ params: { id: 1 }, body: { status: 'completed' } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(conn.commit).not.toHaveBeenCalled();
  });
  test('rejects lifecycle reversal without writing', async () => {
    conn.query.mockResolvedValueOnce([[{ id: 1, status: 'completed' }]]);
    const res = resDouble();
    await performance.updatePeriodStatus({ params: { id: 1 }, body: { status: 'in_progress' } }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(conn.query).toHaveBeenCalledTimes(1);
  });
});
