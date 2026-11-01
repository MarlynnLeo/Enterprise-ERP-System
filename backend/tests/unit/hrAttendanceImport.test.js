jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { debug: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/business/hr/salaryService', () => ({}));
jest.mock('../../src/services/business/hr/dingtalkSyncService', () => ({}));
jest.mock('../../src/services/business/HrService', () => ({ assertEmployeeAccess: jest.fn() }));
jest.mock('../../src/utils/responseHandler', () => ({ ResponseHandler: {
  success: (res, data) => Object.assign(res, { status: 200, data }),
  error: (res, message, code, status) => Object.assign(res, { status, message, code }),
  forbidden: (res, message) => Object.assign(res, { status: 403, message }),
} }));
const ExcelJS = require('exceljs');
const { pool } = require('../../src/config/db');
const controller = require('../../src/controllers/business/hr/hrController');
const HrService = require('../../src/services/business/HrService');

let connection;
beforeEach(() => {
  connection = { beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(), query: jest.fn(async () => [{ affectedRows: 1 }]) };
  pool.getConnection.mockReset().mockResolvedValue(connection);
  pool.query.mockReset().mockResolvedValue([[{ id: 10, name: '张三', employee_no: 'E001' }, { id: 20, name: '张三', employee_no: 'E002' }]]);
  HrService.assertEmployeeAccess.mockReset().mockResolvedValue(true);
});
async function upload(headers, rows, period = '2026-09') {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('月度考勤');
  sheet.addRow(headers); rows.forEach(row => sheet.addRow(row));
  const res = {};
  await controller.importAttendanceExcel({ file: { buffer: await workbook.xlsx.writeBuffer() }, body: { period } }, res);
  return res;
}

test('distinct employee numbers preserve both employees even with identical names', async () => {
  const result = await upload(['工号', '姓名', '正常加班'], [['E001', '张三', 2], ['E002', '张三', 8]]);
  expect(result.status).toBe(200);
  expect(connection.query.mock.calls.map(([, params]) => [params[0], params[19]])).toEqual([[10, 2], [20, 8]]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('specific overtime and absent headers retain all hours and separate day counts', async () => {
  const result = await upload(['工号', '姓名', '在职天数', '不在职天数', '正常加班', '周六加班', '周末加班'], [['E001', '张三', 20, 10, 2, 4, 6]]);
  expect(result.status).toBe(200);
  const values = connection.query.mock.calls[0][1];
  expect([values[3], values[4], values[13], values[14], values[15], values[19]]).toEqual([20, 10, 2, 4, 6, 12]);
});

test.each([
  [['姓名', '加班'], [['张三', 2]], '重名'],
  [['工号', '姓名'], [['MISSING', '张三']], '不存在'],
  [['工号', '姓名'], [['E001', '李四']], '不一致'],
  [['工号', '姓名'], [['E001', '张三'], ['E001', '张三']], '重复导入'],
  [['工号', '加班', '正常加班'], [['E001', 2, 3]], '重复'],
])('rejects ambiguous input before any write: %s', async (headers, rows, message) => {
  const result = await upload(headers, rows);
  expect(result.status).toBe(400);
  expect(result.message).toContain(message);
  expect(pool.getConnection).not.toHaveBeenCalled();
});

test('supports an employee-number-only sheet', async () => {
  const result = await upload(['工号', '加班'], [['E001', 3]]);
  expect(result.status).toBe(200);
  expect(connection.query.mock.calls[0][1][0]).toBe(10);
});

test.each(['2026-13', '2026-00', '2026-9', 'invalid'])('rejects an invalid payroll period before reading or writing employee data: %s', async period => {
  const result = await upload(['工号', '加班'], [['E001', 3]], period);
  expect(result.status).toBe(400);
  expect(pool.query).not.toHaveBeenCalled();
  expect(pool.getConnection).not.toHaveBeenCalled();
});

test.each([
  ['事假天数', -1], ['加班', '3小时'], ['在勤天数', 32], ['迟到次数', 1.5], ['加班', true],
])('rejects invalid %s in any row atomically', async (field, value) => {
  const result = await upload(['工号', field], [['E001', 1], ['E002', value]]);
  expect(result.status).toBe(400);
  expect(result.message).toContain('第 3 行');
  expect(pool.getConnection).not.toHaveBeenCalled();
});

test('derives visible totals and payroll fields from the same component values', async () => {
  const result = await upload(['工号', '事假', '病假', '天数合计', '迟到', '缺卡', '次数合计', '不在职天数'], [['E001', 1, 0.5, 0, 2, 1, 0, 3]]);
  expect(result.status).toBe(200);
  const values = connection.query.mock.calls[0][1];
  expect([values[7], values[11], values[17], values[20]]).toEqual([1.5, 3, 1.5, 0]);
});

test('rolls back the whole workbook when a later employee is outside the actor scope', async () => {
  HrService.assertEmployeeAccess.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const result = await upload(['工号', '加班'], [['E001', 3], ['E002', 5]]);
  expect(result.status).toBe(403);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});
