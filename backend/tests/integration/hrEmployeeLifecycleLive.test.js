const { getApp, clearCache } = require('../testHelper');
const ExcelJS = require('exceljs');
const request = require('supertest');
const { once } = require('node:events');

const live = process.env.RUN_LIVE_UAT === '1' ? describe : describe.skip;

live('HR employee and attendance writes against the configured MySQL driver', () => {
  const code = `HRLIVE${Date.now()}`;
  let api;
  let employeeId;
  let server;
  let pool;
  beforeAll(async () => {
    // A skipped live suite does not run teardown hooks. Acquire resources only
    // after the suite is enabled so importing this file cannot leave a live pool.
    ({ pool } = require('../../src/config/db'));
    server = getApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const agent = request.agent(server);
    await agent.post('/api/auth/login').send({ username: process.env.TEST_ADMIN_USERNAME || 'admin', password: process.env.TEST_ADMIN_PASSWORD || '123456' }).expect(200);
    const csrf = await agent.get('/api/csrf-token').expect(200);
    const token = csrf.body.csrfToken || csrf.body.token || csrf.body.data?.csrfToken;
    api = Object.fromEntries(['get', 'post', 'put', 'delete'].map(method => [method, url => agent[method](url).set('X-CSRF-Token', token)]));
  });
  afterEach(async () => {
    if (employeeId) {
      await pool.query('DELETE FROM hr_attendance WHERE employee_id=?', [employeeId]);
      await pool.query('DELETE FROM hr_employees WHERE id=? AND employee_no=?', [employeeId, code]);
      employeeId = null;
    }
  });
  afterAll(async () => {
    clearCache();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  });

  test('creates, updates and archives an employee using camel HTTP fields and optional nulls', async () => {
    const created = await api.post('/api/hr/employees').send({ employeeNo: code, name: `${code}测试员工`, baseSalary: 4350,
      overtimeRate: 0, positionAllowance: 150, housingAllowance: 100, mealAllowance: 100, insuranceType: '无社无公' });
    expect(created.status).toBe(200);
    employeeId = created.body.data.id;
    const [[employee]] = await pool.query('SELECT * FROM hr_employees WHERE id=?', [employeeId]);
    expect(employee.employee_no).toBe(code);
    expect(employee.id_card).toBeNull();
    expect(employee.department_id).toBeNull();
    expect(Number(employee.base_salary)).toBe(4350);
    expect(Number(employee.overtime_rate)).toBe(0);
    const updated = await api.put(`/api/hr/employees/${employeeId}`).send({ housingAllowance: 125 });
    expect(updated.status).toBe(200);
    const [[changed]] = await pool.query('SELECT housing_allowance FROM hr_employees WHERE id=?', [employeeId]);
    expect(Number(changed.housing_allowance)).toBe(125);
  });

  test('imports real Excel, keeps visible/payroll totals aligned, and rejects bad data without replacing the prior month', async () => {
    const created = await api.post('/api/hr/employees').send({ employeeNo: code, name: `${code}测试员工` });
    expect(created.status).toBe(200);
    employeeId = created.body.data.id;
    const upload = async (leave, period = '2026-10') => {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet('考勤');
      sheet.addRow(['工号', '姓名', '事假天数', '病假天数', '天数合计', '迟到次数', '缺卡次数', '次数合计', '正常加班']);
      sheet.addRow([code, `${code}测试员工`, leave, 0.5, 0, 2, 1, 0, 6]);
      return api.post('/api/hr/attendance/import').unset('Content-Type').field('period', period)
        .attach('file', Buffer.from(await workbook.xlsx.writeBuffer()), 'attendance.xlsx');
    };
    expect((await upload(1)).status).toBe(200);
    const before = (await pool.query('SELECT * FROM hr_attendance WHERE employee_id=?', [employeeId]))[0];
    expect(before).toHaveLength(1);
    expect(Number(before[0].total_leave_days)).toBe(1.5);
    expect(Number(before[0].leave_days)).toBe(1.5);
    expect(Number(before[0].total_violation_count)).toBe(3);
    expect((await upload(-1)).status).toBe(400);
    expect((await upload(1, '2026-13')).status).toBe(400);
    const after = (await pool.query('SELECT * FROM hr_attendance WHERE employee_id=?', [employeeId]))[0];
    expect(after).toEqual(before);
    expect((await api.delete(`/api/hr/employees/${employeeId}`)).status).toBe(200);
    const [[archived]] = await pool.query('SELECT employment_status FROM hr_employees WHERE id=?', [employeeId]);
    expect(archived.employment_status).toBe('left');
  });
});
