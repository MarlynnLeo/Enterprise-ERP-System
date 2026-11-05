/* global afterEach, beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/services/business/ProductProcessTaskService', () => ({}));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const SchedulingService = require('../../src/services/business/SchedulingService');
let fixture;
let connection;
const scope = { join: '', where: ' AND t.department_id = ?', params: [25] };
const criteria = { startDate: '2026-11-01', endDate: '2026-11-10' };

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.function('DATE_FORMAT', (value, format) =>
    value == null
      ? null
      : format === '%Y-%m-%d'
        ? String(value).slice(0, 10)
        : String(value).slice(0, 19)
  );
  fixture.function('CONCAT', { varargs: true }, (...values) => values.join(''));
  fixture.function('JSON_CONTAINS', { varargs: true }, () => 0);
  fixture.exec(`
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, code TEXT, quantity NUMERIC, manager TEXT,
      status TEXT, start_date TEXT, expected_end_date TEXT, actual_start_time TEXT, actual_end_date TEXT,
      product_id INTEGER, plan_id INTEGER, created_at TEXT, deleted_at TEXT, department_id INTEGER);
    CREATE TABLE production_processes (id INTEGER PRIMARY KEY, task_id INTEGER, standard_hours NUMERIC,
      sequence INTEGER, planned_start_time TEXT, planned_end_time TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, name TEXT, code TEXT, unit_id INTEGER);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE production_plans (id INTEGER PRIMARY KEY, code TEXT, name TEXT, delivery_date TEXT);
    CREATE TABLE production_calendar (id INTEGER PRIMARY KEY, name TEXT, work_start TEXT, work_end TEXT,
      break_start TEXT, break_end TEXT, dinner_start TEXT, dinner_end TEXT, exclude_weekends INTEGER,
      is_default INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE inventory_outbound (id INTEGER PRIMARY KEY, status TEXT, deleted_at TEXT,
      production_task_id INTEGER, reference_type TEXT, reference_id INTEGER, source_task_ids TEXT);
    CREATE TABLE production_reports (id INTEGER PRIMARY KEY, task_id INTEGER);
    CREATE TABLE quality_inspections (id INTEGER PRIMARY KEY, task_id INTEGER, deleted_at TEXT, status TEXT);
    INSERT INTO materials VALUES (1,'产品A','P1',1),(2,'产品B','P2',1);
    INSERT INTO units VALUES (1,'件');
    INSERT INTO production_tasks VALUES
      (8,'TASK-A',1,'A','pending','2026-11-03','2026-11-04',NULL,NULL,1,NULL,'2026-11-01',NULL,25),
      (99,'TASK-B',1,'B','pending','2026-11-03','2026-11-04',NULL,NULL,2,NULL,'2026-11-01',NULL,26);
    INSERT INTO production_processes VALUES
      (1,8,1,1,'2026-11-03 08:00:00','2026-11-03 09:00:00'),
      (2,99,1,1,'2026-11-03 08:00:00','2026-11-03 09:00:00');`);
  const query = jest.fn(async (sql, params = []) => {
    const statement = fixture.prepare(sql.replace(/\s+FOR UPDATE\b/g, ''));
    return [/^\s*(SELECT|WITH)\b/i.test(sql) ? statement.all(...params) : statement.run(...params)];
  });
  pool.query.mockImplementation(query);
  connection = {
    query,
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
  };
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => fixture.close());

test('Gantt groups and summary include only authorized workshop tasks', async () => {
  const result = await SchedulingService.getGanttData(criteria, scope);
  expect(result.groups.flatMap((group) => group.tasks.map((task) => task.id))).toEqual([8]);
  expect(result.meta.totalTasks).toBe(1);
  const all = await SchedulingService.getGanttData(criteria, { join: '', where: '', params: [] });
  expect(
    all.groups.flatMap((group) => group.tasks.map((task) => task.id)).sort((a, b) => a - b)
  ).toEqual([8, 99]);
});

test('manager filters cannot disclose another workshop through conflict results', async () => {
  const input = { manager: 'B', startTime: '2026-11-03 08:00:00', endTime: '2026-11-03 10:00:00' };
  const denied = await SchedulingService.checkConflicts(input, null, scope);
  expect(denied).toEqual({ hasConflict: false, conflicts: [] });
  expect((await SchedulingService.checkConflicts(input)).conflicts).toHaveLength(1);
});

test('calendar impact task rows and summary are scoped before candidate generation', async () => {
  const result = await SchedulingService.analyzeCalendarImpact(criteria, null, scope);
  expect(result.tasks.map((task) => task.taskId)).toEqual([8]);
  expect(result.summary).toEqual({ total: 1, reschedulable: 1, blocked: 0 });
});

test('a scope change after analysis rejects the locked candidate before any schedule writes', async () => {
  const assertTaskAccess = jest.fn(async () => {
    const error = new Error('task reassigned');
    error.statusCode = 403;
    throw error;
  });
  await expect(
    SchedulingService.rescheduleCalendarImpact(criteria, null, { scope, assertTaskAccess })
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(assertTaskAccess).toHaveBeenCalledWith(connection, 8);
  expect(connection.rollback).toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(
    connection.query.mock.calls.some(([sql]) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql))
  ).toBe(false);
});

test('an explicit mixed workshop batch fails before process queries or mutation', async () => {
  await expect(
    SchedulingService.rescheduleCalendarImpact({ ...criteria, taskIds: [8, 99] }, null, {
      scope,
      assertTaskAccess: jest.fn(),
    })
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(connection.rollback).toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(
    connection.query.mock.calls.some(([sql]) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql))
  ).toBe(false);
});

test('omitted task IDs schedule only scoped candidates and commit permitted changes', async () => {
  const assertTaskAccess = jest.fn();
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockResolvedValue();
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  jest
    .spyOn(SchedulingService, '_buildProcessSchedule')
    .mockReturnValue({ schedule: [], estimatedEnd: '2026-11-03 10:00:00' });
  const apply = jest.spyOn(SchedulingService, '_applyProcessSchedule').mockResolvedValue();
  jest.spyOn(SchedulingService, '_syncScheduledPlanDates').mockResolvedValue();
  jest
    .spyOn(SchedulingService, 'checkConflicts')
    .mockResolvedValue({ hasConflict: false, conflicts: [] });
  const result = await SchedulingService.rescheduleCalendarImpact(criteria, null, {
    scope,
    assertTaskAccess,
  });
  expect(result.scheduled.map((task) => task.taskId)).toEqual([8]);
  expect(result.analysis.tasks.map((task) => task.taskId)).toEqual([8]);
  expect(assertTaskAccess).toHaveBeenCalledWith(connection, 8);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0][1]).toBe(8);
  expect(connection.commit).toHaveBeenCalled();
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(
    fixture.prepare('SELECT expected_end_date FROM production_tasks WHERE id = 99').get()
      .expected_end_date
  ).toBe('2026-11-04');
});

test.each(['getDefaultCalendar', 'getOverridesMap'])(
  'batch scheduling releases its connection when %s fails',
  async (method) => {
    jest.spyOn(SchedulingService, 'getDefaultCalendar').mockResolvedValue({});
    jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
    SchedulingService[method].mockRejectedValue(new Error('calendar read failed'));
    await expect(
      SchedulingService.batchScheduleGroups({
        groups: [{ name: 'A', taskIds: [8] }],
        startTime: '2026-11-03 08:00:00',
      })
    ).rejects.toThrow('calendar read failed');
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
  }
);

test('a failed task schedule write rolls back earlier process time changes', async () => {
  connection.beginTransaction.mockImplementation(async () => fixture.exec('BEGIN'));
  connection.commit.mockImplementation(async () => fixture.exec('COMMIT'));
  connection.rollback.mockImplementation(async () => fixture.exec('ROLLBACK'));
  const query = connection.query.getMockImplementation();
  const failure = Object.assign(new Error('task write failed'), { code: 'ER_LOCK_DEADLOCK' });
  connection.query.mockImplementation(async (sql, params) => {
    if (/UPDATE production_tasks/.test(sql)) throw failure;
    return query(sql, params);
  });
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockResolvedValue();
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  jest.spyOn(SchedulingService, '_buildProcessSchedule').mockReturnValue({
    schedule: [
      {
        processId: 1,
        plannedStartTime: '2026-11-03 09:00:00',
        plannedEndTime: '2026-11-03 10:00:00',
      },
    ],
    estimatedEnd: '2026-11-03 10:00:00',
  });
  jest
    .spyOn(SchedulingService, 'checkConflicts')
    .mockResolvedValue({ hasConflict: false, conflicts: [] });
  await expect(SchedulingService.rescheduleCalendarImpact(criteria, null, { scope })).rejects.toBe(
    failure
  );
  expect(connection.query.mock.calls.some(([sql]) => /UPDATE production_processes/.test(sql))).toBe(
    true
  );
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(
    fixture.prepare('SELECT planned_start_time FROM production_processes WHERE id = 1').get()
      .planned_start_time
  ).toBe('2026-11-03 08:00:00');
});

test('business-ineligible tasks remain skipped without failing the rest of the batch', async () => {
  jest
    .spyOn(SchedulingService, '_assertTaskSchedulable')
    .mockRejectedValue(Object.assign(new Error('task already started'), { statusCode: 400 }));
  jest.spyOn(SchedulingService, '_syncScheduledPlanDates').mockResolvedValue();
  const result = await SchedulingService.rescheduleCalendarImpact(criteria, null, { scope });
  expect(result.scheduled).toEqual([]);
  expect(result.skipped).toEqual([{ taskId: 8, code: 'TASK-A', reason: 'task already started' }]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
});

test('batch task end times use frozen process hours and the same per-process rounding as persisted windows', async () => {
  fixture.exec(`UPDATE production_processes SET standard_hours = 0.008 WHERE id = 1;
    INSERT INTO production_processes VALUES (3,8,0.008,2,NULL,NULL);`);
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockResolvedValue();
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  jest
    .spyOn(SchedulingService, 'checkConflicts')
    .mockResolvedValue({ hasConflict: false, conflicts: [] });
  const result = await SchedulingService.batchScheduleGroups({
    groups: [{ name: 'A', taskIds: [8] }],
    startTime: '2026-11-03 08:00:00',
  });
  expect(result.scheduled[0]).toMatchObject({ totalMinutes: 2, endTime: '2026-11-03 08:02:00' });
  expect(
    fixture.prepare('SELECT planned_end_time FROM production_processes WHERE id = 3').get()
      .planned_end_time
  ).toBe(result.scheduled[0].endTime);
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('batch scheduling refuses to invent a one-day duration for a task without standard hours', async () => {
  fixture.exec('UPDATE production_processes SET standard_hours = 0 WHERE task_id = 8');
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockResolvedValue();
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  await expect(
    SchedulingService.batchScheduleGroups({
      groups: [{ name: 'A', taskIds: [8] }],
      startTime: '2026-11-03 08:00:00',
    })
  ).rejects.toMatchObject({ httpStatus: 400, errorCode: 'INVALID_SCHEDULE_STANDARD_HOURS' });
  expect(connection.query.mock.calls.some(([sql]) => /^\s*UPDATE\b/.test(sql))).toBe(false);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('an explicit empty task list changes no schedules and never selects automatic candidates', async () => {
  const result = await SchedulingService.rescheduleCalendarImpact({ ...criteria, taskIds: [] }, null, { scope });
  expect(result.scheduled).toEqual([]);
  expect(connection.query.mock.calls.some(([sql]) => /^\s*UPDATE\b/.test(sql))).toBe(false);
  expect(connection.query.mock.calls.some(([sql]) => /WHERE t.id IN/.test(sql))).toBe(false);
});

test.each(['8', null, [8, -1], [8, 8], [true]])('invalid explicit IDs cannot fall back to automatic rescheduling: %j', async (taskIds) => {
  await expect(SchedulingService.rescheduleCalendarImpact({ ...criteria, taskIds }, null, { scope }))
    .rejects.toMatchObject({ httpStatus: 400, errorCode: 'VALIDATION_ERROR' });
  expect(pool.getConnection).not.toHaveBeenCalled();
});

test('a skipped executing task keeps its occupied group window during calendar recalculation', async () => {
  fixture.exec(`UPDATE production_processes SET standard_hours = 3 WHERE id = 1;
    INSERT INTO production_tasks VALUES (9,'TASK-LOCKED',1,'A','in_progress','2026-11-03','2026-11-03',NULL,NULL,1,NULL,'2026-11-01',NULL,25);
    INSERT INTO production_processes VALUES (3,9,1,1,'2026-11-03 08:00:00','2026-11-03 10:00:00');`);
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockImplementation(async (_conn, task) => {
    if (task.id === 9) throw Object.assign(new Error('任务已执行'), { statusCode: 400 });
  });
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  const result = await SchedulingService.rescheduleCalendarImpact({ ...criteria, taskIds: [8, 9] }, null, { scope });
  expect(result.scheduled).toEqual([]);
  expect(result.skipped.map((task) => task.taskId).sort()).toEqual([8, 9]);
  expect(fixture.prepare('SELECT planned_end_time FROM production_processes WHERE id = 1').get().planned_end_time).toBe('2026-11-03 09:00:00');
  expect(connection.query.mock.calls.some(([sql]) => /^\s*UPDATE\b/.test(sql))).toBe(false);
});

test('a later conflict retains that task original window and replans earlier candidates before writing', async () => {
  fixture.exec(`UPDATE production_processes SET standard_hours = 3 WHERE id = 1;
    INSERT INTO production_tasks VALUES
      (9,'TASK-NEXT',1,'A','pending','2026-11-03','2026-11-03',NULL,NULL,1,NULL,'2026-11-01',NULL,25),
      (10,'TASK-FIXED',1,'A','in_progress','2026-11-03','2026-11-03',NULL,NULL,1,NULL,'2026-11-01',NULL,25);
    INSERT INTO production_processes VALUES
      (3,9,1,1,'2026-11-03 10:00:00','2026-11-03 12:00:00'),
      (4,10,1,1,'2026-11-03 11:30:00','2026-11-03 12:30:00');`);
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockResolvedValue();
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  const result = await SchedulingService.rescheduleCalendarImpact({ ...criteria, taskIds: [8, 9] }, null, { scope });
  expect(result.scheduled).toEqual([]);
  expect(result.skipped).toEqual([
    { taskId: 9, code: 'TASK-NEXT', reason: '与既有排程 TASK-FIXED 冲突' },
    { taskId: 8, code: 'TASK-A', reason: '与既有排程 TASK-NEXT 冲突' },
  ]);
  expect(connection.query.mock.calls.some(([sql]) => /^\s*UPDATE\b/.test(sql))).toBe(false);
});

test('movable candidates can replace their old overlapping windows and persist one consistent group plan', async () => {
  fixture.exec(`UPDATE production_processes SET standard_hours = 3 WHERE id = 1;
    INSERT INTO production_tasks VALUES (9,'TASK-NEXT',1,'A','pending','2026-11-03','2026-11-03',NULL,NULL,1,NULL,'2026-11-01',NULL,25);
    INSERT INTO production_processes VALUES (3,9,1,1,'2026-11-03 10:00:00','2026-11-03 12:00:00');`);
  jest.spyOn(SchedulingService, '_assertTaskSchedulable').mockResolvedValue();
  jest.spyOn(SchedulingService, 'getOverridesMap').mockResolvedValue(new Map());
  const result = await SchedulingService.rescheduleCalendarImpact({ ...criteria, taskIds: [8, 9] }, null, { scope });
  expect(result.skipped).toEqual([]);
  expect(result.scheduled.map((task) => [task.taskId, task.startTime, task.endTime])).toEqual([
    [8, '2026-11-03 08:00:00', '2026-11-03 11:00:00'],
    [9, '2026-11-03 11:00:00', '2026-11-03 12:00:00'],
  ]);
  expect(fixture.prepare('SELECT planned_start_time FROM production_processes WHERE id = 3').get().planned_start_time).toBe('2026-11-03 11:00:00');
  const groupLock = connection.query.mock.calls.findIndex(([sql]) => /WHERE manager = \?/.test(sql));
  const firstWrite = connection.query.mock.calls.findIndex(([sql]) => /^\s*UPDATE\b/.test(sql));
  expect(groupLock).toBeGreaterThan(-1);
  expect(groupLock).toBeLessThan(firstWrite);
  expect(connection.query.mock.calls[groupLock][0]).toContain('FOR UPDATE');
  expect(connection.commit).toHaveBeenCalledTimes(1);
});
