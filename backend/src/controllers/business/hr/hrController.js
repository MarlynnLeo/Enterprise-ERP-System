const { currentDateString } = require('../../../utils/dateUtils');
const { logger } = require('../../../utils/logger');
const { ResponseHandler } = require('../../../utils/responseHandler');
const db = require('../../../config/db');
const pool = db.pool;
const ExcelJS = require('exceljs');
const SalaryService = require('../../../services/business/hr/salaryService');
const DingtalkSyncService = require('../../../services/business/hr/dingtalkSyncService');
const HrService = require('../../../services/business/HrService');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const {
  employeeInput,
  attendanceInput,
  validPeriod,
} = require('../../../services/business/hr/hrInput');
const { attendanceRuleValue } = require('../../../services/business/hr/attendanceRuleInput');
const {
  buildAttendanceColumnMap,
  createEmployeeResolver,
  normalizeAttendanceImportRow,
} = require('../../../utils/hr/attendanceImport');

const REQUEST_STATUS = {
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  WITHDRAWN: 'withdrawn',
};

const normalizeExcelCellValue = (value) => {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value;
  if (typeof value !== 'object') return value;

  if (Array.isArray(value.richText)) {
    return value.richText.map((part) => part.text || '').join('');
  }
  if (Object.prototype.hasOwnProperty.call(value, 'result')) {
    return normalizeExcelCellValue(value.result);
  }
  if (Object.prototype.hasOwnProperty.call(value, 'text')) {
    return value.text || '';
  }
  if (Object.prototype.hasOwnProperty.call(value, 'hyperlink')) {
    return value.text || value.hyperlink || '';
  }

  return String(value);
};

const worksheetToRows = (worksheet) => {
  const rows = [];
  const columnCount = worksheet.columnCount;

  worksheet.eachRow({ includeEmpty: true }, (row) => {
    const values = [];
    for (let col = 1; col <= columnCount; col++) {
      values.push(normalizeExcelCellValue(row.getCell(col).value));
    }
    rows.push(values);
  });

  return rows;
};

const getUserId = (req) => req.user?.id || null;

const sanitizeText = (value) => String(value ?? '').trim();

const isValidRequestDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const parsePositiveNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const buildRequestNo = (prefix) => {
  const date = currentDateString().replace(/-/g, '');
  const seed = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  return `${prefix}${date}${seed}`;
};

const getEmployeeByUser = async (userId) => {
  if (!userId) return null;
  const [[employee]] = await pool.query(
    `SELECT id, name, employee_no, department_id
     FROM hr_employees
     WHERE user_id = ? AND employment_status != 'left'
     ORDER BY id DESC
     LIMIT 1`,
    [userId]
  );
  return employee || null;
};

// ========== W-03: 使用 HrService 白名单映射替代动态表名拼接 ==========
const tryStartRequestWorkflow = async ({
  businessType,
  businessId,
  businessCode,
  title,
  userId,
  connection,
}) => {
  const WorkflowService = require('../../../services/business/WorkflowService');
  const result = await WorkflowService.tryStartWorkflow(
    businessType,
    businessId,
    businessCode,
    title,
    userId,
    connection
  );
  return { started: true, ...result };
};

// ---------- 员工管理 ---------- //

// ========== W-06 + S-05: 员工列表添加分页 + 显式列名 ==========
const getEmployees = async (req, res) => {
  try {
    const keyword = req.query.keyword ?? req.query.search;
    const { status } = req.query;
    const result = await HrService.getEmployees({
      keyword,
      status,
      page: req.query.page,
      pageSize: req.query.pageSize ?? req.query.limit,
      req,
    });
    return ResponseHandler.paginated(res, result.rows, result.total, result.page, result.pageSize);
  } catch (error) {
    logger.error('[HR] 获取员工列表失败:', error);
    return ResponseHandler.error(res, '获取员工列表失败', 'OPERATION_ERROR', 500, error);
  }
};

const createEmployee = async (req, res) => {
  try {
    // HTTP camel → DB snake
    const data = employeeInput(req.body, { create: true });
    const canEditSalary = await HrService.hasSalaryPermission(req);
    const insertData = {
      employee_no: data.employee_no,
      name: data.name,
      id_card: data.id_card ?? null,
      department_id: data.department_id || null,
      user_id: data.user_id || null,
      join_date: data.join_date || null,
      base_salary: canEditSalary ? (data.base_salary || 0) : 0,
      split_base_salary: canEditSalary ? (data.split_base_salary || 0) : 0,
      insurance_type: data.insurance_type || '有社有公',
      employment_status: data.employment_status || 'active',
      position_allowance: canEditSalary ? (data.position_allowance ?? 0) : 0,
      housing_allowance: canEditSalary ? (data.housing_allowance ?? 0) : 0,
      meal_allowance: canEditSalary ? (data.meal_allowance ?? 0) : 0,
      overtime_rate: canEditSalary ? (data.overtime_rate ?? 0) : 0,
    };

    const [result] = await pool.query('INSERT INTO hr_employees SET ?', [insertData]);
    return ResponseHandler.success(res, { id: result.insertId }, '添加员工成功');
  } catch (error) {
    logger.error('[HR] 添加员工失败:', error);
    if (error.code === 'ER_DUP_ENTRY') {
      return ResponseHandler.error(res, '员工工号已存在', 'VALIDATION_ERROR', 400);
    }
    return ResponseHandler.error(
      res,
      error.statusCode === 400 ? error.message : '添加员工失败',
      error.statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

const updateEmployee = async (req, res) => {
  try {
    const { id } = req.params;
    if (!(await HrService.assertEmployeeAccess(req, id))) {
      return ResponseHandler.forbidden(res, '无权修改该员工信息');
    }
    const data = employeeInput(req.body);

    const canEditSalary = await HrService.hasSalaryPermission(req);
    const salaryFieldSet = new Set(HrService.EMPLOYEE_SALARY_FIELDS || []);
    const allowedFields = [
      'name',
      'department_id',
      'id_card',
      'user_id',
      'join_date',
      'leave_date',
      'employment_status',
      'base_salary',
      'split_base_salary',
      'insurance_type',
      'position_allowance',
      'housing_allowance',
      'meal_allowance',
      'overtime_rate',
    ];
    const updateData = {};
    for (const field of allowedFields) {
      if (!canEditSalary && salaryFieldSet.has(field)) continue;
      if (data[field] !== undefined) updateData[field] = data[field];
    }

    if (!Object.keys(updateData).length)
      return ResponseHandler.error(res, '没有可更新的员工信息', 'VALIDATION_ERROR', 400);
    await pool.query('UPDATE hr_employees SET ? WHERE id = ?', [updateData, id]);
    return ResponseHandler.success(res, null, '更新员工信息成功');
  } catch (error) {
    logger.error('[HR] 更新员工信息失败:', error);
    return ResponseHandler.error(
      res,
      error.statusCode === 400 ? error.message : '更新员工信息失败',
      error.statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

// 归档员工（软删除：设置离职状态，不真正删除数据）
const archiveEmployee = async (req, res) => {
  try {
    const { id } = req.params;
    if (!(await HrService.assertEmployeeAccess(req, id))) {
      return ResponseHandler.forbidden(res, '无权归档该员工信息');
    }
    await pool.query("UPDATE hr_employees SET employment_status = 'left' WHERE id = ?", [id]);
    return ResponseHandler.success(res, null, '员工已设置为离职状态');
  } catch (error) {
    logger.error('[HR] 归档员工失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};
// 保留旧名称作为兼容别名
const deleteEmployee = archiveEmployee;

const syncDingtalk = async (req, res) => {
  try {
    const result = await DingtalkSyncService.syncAllUsersToDb();
    return ResponseHandler.success(
      res,
      result,
      `钉钉同步成功：全公司共计 ${result.total} 人，新增 ${result.newCount} 人，更新 ${result.upCount} 人`
    );
  } catch (error) {
    logger.error('[HR] 钉钉同步花名册失败:', error);
    return ResponseHandler.error(
      res,
      '钉钉同步失败: ' + error.message,
      'OPERATION_ERROR',
      500,
      error
    );
  }
};

// ---------- 考勤管理 ---------- //

const syncAttendance = async (req, res) => {
  try {
    const { period } = req.body;
    if (!validPeriod(period))
      return ResponseHandler.error(
        res,
        '请提供考勤周期(period)，格式 YYYY-MM',
        'VALIDATION_ERROR',
        400
      );
    if (typeof HrService.assertAttendancePeriodWritable === 'function') {
      await HrService.assertAttendancePeriodWritable(period, pool);
    }
    const result = await DingtalkSyncService.syncAttendanceToDb(period);
    return ResponseHandler.success(
      res,
      result,
      `${period} 月考勤同步完成，共获取 ${result.totalRecords} 条打卡记录，处理 ${result.savedCount} 人`
    );
  } catch (error) {
    logger.error('[HR] 钉钉考勤同步失败:', error);
    return ResponseHandler.error(
      res,
      error.statusCode === 400 ? error.message : '钉钉考勤同步失败: ' + error.message,
      error.statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

// ========== S-05 + W-04: 请假/加班列表使用 HrService.buildRequestListQuery ==========
const getLeaveRequests = async (req, res) => {
  try {
    if (typeof HrService.resolveEmployeeScopeClause === 'function') {
      await HrService.resolveEmployeeScopeClause(req, 'e');
    }
    const query = HrService.buildRequestListQuery(
      'hr_leave_requests',
      'lr',
      'leave',
      req.query,
      getUserId(req),
      req
    );
    const [[{ total }]] = await pool.query(query.countSql, query.params);
    const [rows] = await pool.query(query.listSql, query.listParams);
    return ResponseHandler.paginated(res, rows, total, query.page, query.pageSize);
  } catch (error) {
    logger.error('[HR] 获取请假申请失败:', error);
    return ResponseHandler.error(res, '获取请假申请失败', 'OPERATION_ERROR', 500, error);
  }
};

const createLeaveRequest = async (req, res) => {
  try {
    const userId = getUserId(req);
    const employee = await getEmployeeByUser(userId);
    // HTTP camel（兼容旧 leave_type/start_date 字段名）
    const body = mapKeysToSnake(req.body || {});
    const leaveType = sanitizeText(body.type || body.leave_type);
    const startDate = sanitizeText(body.start_date);
    const endDate = sanitizeText(body.end_date);
    const duration = parsePositiveNumber(body.duration);
    const reason = sanitizeText(body.reason);

    if (!leaveType) return ResponseHandler.error(res, '请选择请假类型', 'VALIDATION_ERROR', 400);
    if (!startDate) return ResponseHandler.error(res, '请选择开始日期', 'VALIDATION_ERROR', 400);
    if (!endDate) return ResponseHandler.error(res, '请选择结束日期', 'VALIDATION_ERROR', 400);
    if (!isValidRequestDate(startDate) || !isValidRequestDate(endDate)) {
      return ResponseHandler.error(
        res,
        '请提供有效的请假日期，格式 YYYY-MM-DD',
        'VALIDATION_ERROR',
        400
      );
    }
    if (startDate > endDate) {
      return ResponseHandler.error(res, '结束日期不能早于开始日期', 'VALIDATION_ERROR', 400);
    }
    if (!duration)
      return ResponseHandler.error(res, '请填写有效的请假天数', 'VALIDATION_ERROR', 400);
    if (!reason) return ResponseHandler.error(res, '请填写请假事由', 'VALIDATION_ERROR', 400);

    const requestNo = buildRequestNo('QJ');
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.query(
        `INSERT INTO hr_leave_requests
         (request_no, applicant_user_id, employee_id, leave_type, start_date, end_date, duration, reason, status, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          requestNo,
          userId,
          employee?.id || null,
          leaveType,
          startDate,
          endDate,
          duration,
          reason,
          REQUEST_STATUS.PENDING,
          userId,
          userId,
        ]
      );
      const workflow = await tryStartRequestWorkflow({
        businessType: 'hr_leave',
        businessId: result.insertId,
        businessCode: requestNo,
        title: `请假申请 ${requestNo}`,
        userId,
        connection,
      });
      await connection.commit();
      return ResponseHandler.success(
        res,
        { id: result.insertId, request_no: requestNo, workflow },
        '请假申请已提交审批',
        201
      );
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('[HR] 提交请假申请失败:', error);
    return ResponseHandler.error(
      res,
      '提交请假申请失败: ' + error.message,
      'OPERATION_ERROR',
      500,
      error
    );
  }
};

const getOvertimeRequests = async (req, res) => {
  try {
    if (typeof HrService.resolveEmployeeScopeClause === 'function') {
      await HrService.resolveEmployeeScopeClause(req, 'e');
    }
    const query = HrService.buildRequestListQuery(
      'hr_overtime_requests',
      'ot',
      'overtime',
      req.query,
      getUserId(req),
      req
    );
    const [[{ total }]] = await pool.query(query.countSql, query.params);
    const [rows] = await pool.query(query.listSql, query.listParams);
    return ResponseHandler.paginated(res, rows, total, query.page, query.pageSize);
  } catch (error) {
    logger.error('[HR] 获取加班申请失败:', error);
    return ResponseHandler.error(res, '获取加班申请失败', 'OPERATION_ERROR', 500, error);
  }
};

const createOvertimeRequest = async (req, res) => {
  try {
    const userId = getUserId(req);
    const employee = await getEmployeeByUser(userId);
    // HTTP camel → snake
    const body = mapKeysToSnake(req.body || {});
    const overtimeDate = sanitizeText(body.date || body.overtime_date);
    const startTime = sanitizeText(body.start_time);
    const endTime = sanitizeText(body.end_time);
    const hours = parsePositiveNumber(body.hours);
    const overtimeType = sanitizeText(body.type || body.overtime_type);
    const reason = sanitizeText(body.reason);

    if (!overtimeDate) return ResponseHandler.error(res, '请选择加班日期', 'VALIDATION_ERROR', 400);
    if (!isValidRequestDate(overtimeDate)) {
      return ResponseHandler.error(
        res,
        '请提供有效的加班日期，格式 YYYY-MM-DD',
        'VALIDATION_ERROR',
        400
      );
    }
    if (!hours) return ResponseHandler.error(res, '请填写有效的加班时长', 'VALIDATION_ERROR', 400);
    if (
      Boolean(startTime) !== Boolean(endTime) ||
      ((startTime || endTime) &&
        (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime) ||
          startTime >= endTime))
    ) {
      return ResponseHandler.error(
        res,
        '请填写同日有效的起止时间，结束时间必须晚于开始时间',
        'VALIDATION_ERROR',
        400
      );
    }
    if (hours > 24)
      return ResponseHandler.error(res, '单日加班不能超过24小时', 'VALIDATION_ERROR', 400);
    if (!overtimeType) return ResponseHandler.error(res, '请选择加班类型', 'VALIDATION_ERROR', 400);
    if (!reason) return ResponseHandler.error(res, '请填写加班原因', 'VALIDATION_ERROR', 400);

    const requestNo = buildRequestNo('JB');
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.query(
        `INSERT INTO hr_overtime_requests
         (request_no, applicant_user_id, employee_id, overtime_date, start_time, end_time, hours, overtime_type, reason, status, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          requestNo,
          userId,
          employee?.id || null,
          overtimeDate,
          startTime || null,
          endTime || null,
          hours,
          overtimeType,
          reason,
          REQUEST_STATUS.PENDING,
          userId,
          userId,
        ]
      );
      const workflow = await tryStartRequestWorkflow({
        businessType: 'hr_overtime',
        businessId: result.insertId,
        businessCode: requestNo,
        title: `加班申请 ${requestNo}`,
        userId,
        connection,
      });
      await connection.commit();
      return ResponseHandler.success(
        res,
        { id: result.insertId, request_no: requestNo, workflow },
        '加班申请已提交审批',
        201
      );
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('[HR] 提交加班申请失败:', error);
    return ResponseHandler.error(
      res,
      '提交加班申请失败: ' + error.message,
      'OPERATION_ERROR',
      500,
      error
    );
  }
};

// ========== W-06 + S-05: 考勤列表添加分页 + 显式列名 ==========
const getAttendance = async (req, res) => {
  try {
    const { period } = req.query;
    if (!validPeriod(period))
      return ResponseHandler.error(
        res,
        '请提供有效的考勤月份，格式 YYYY-MM',
        'VALIDATION_ERROR',
        400
      );

    const result = await HrService.getAttendance({
      period,
      employeeId: req.query.employeeId,
      keyword: req.query.keyword || req.query.search,
      status: req.query.status,
      page: req.query.page,
      pageSize: req.query.pageSize,
      req,
    });
    return ResponseHandler.paginated(res, result.rows, result.total, result.page, result.pageSize);
  } catch (error) {
    logger.error('[HR] 获取考勤失败:', error);
    return ResponseHandler.error(res, '获取考勤失败', 'OPERATION_ERROR', 500, error);
  }
};

const batchSaveAttendance = async (req, res) => {
  try {
    const { period, records } = attendanceInput(req.body);

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      if (typeof HrService.assertAttendancePeriodWritable === 'function') {
        await HrService.assertAttendancePeriodWritable(period, connection);
      }
      for (const record of records) {
        if (!(await HrService.assertEmployeeAccess(req, record.employee_id, connection))) {
          await connection.rollback();
          return ResponseHandler.forbidden(res, '包含不存在或已停用的员工考勤记录');
        }
        await connection.query(
          `
          INSERT INTO hr_attendance (employee_id, period, days_in_month, leave_days, vacation_days, overtime_hours, full_attendance, remark, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')
          ON DUPLICATE KEY UPDATE
            days_in_month = VALUES(days_in_month),
            leave_days = VALUES(leave_days),
            vacation_days = VALUES(vacation_days),
            overtime_hours = VALUES(overtime_hours),
            full_attendance = VALUES(full_attendance),
            remark = VALUES(remark),
            status = 'confirmed'
        `,
          [
            record.employee_id,
            period,
            record.days_in_month,
            record.leave_days,
            record.vacation_days,
            record.overtime_hours,
            record.full_attendance,
            record.remark,
          ]
        );
      }
      await connection.commit();
      return ResponseHandler.success(res, null, '考勤保存成功');
    } catch (txError) {
      await connection.rollback();
      throw txError;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('[HR] 保存考勤失败:', error);
    return ResponseHandler.error(
      res,
      error.statusCode === 400 ? error.message : '保存考勤失败',
      error.statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

// Excel 导入考勤
const importAttendanceExcel = async (req, res) => {
  try {
    if (!req.file) return ResponseHandler.error(res, '请上传 Excel 文件', 'VALIDATION_ERROR', 400);
    const { period } = req.body;
    if (!validPeriod(period))
      return ResponseHandler.error(
        res,
        '请提供有效的考勤月份，格式 YYYY-MM',
        'VALIDATION_ERROR',
        400
      );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(req.file.buffer);
    const worksheet = workbook.worksheets[0];
    if (!worksheet)
      return ResponseHandler.error(res, 'Excel 中未找到工作表', 'VALIDATION_ERROR', 400);

    // 先用 header:1 (数组模式) 找到真正的表头行
    const allRows = worksheetToRows(worksheet);
    let headerRowIdx = -1;
    for (let i = 0; i < Math.min(20, allRows.length); i++) {
      const row = allRows[i];
      if (row && row.some((cell) => /姓名|工号|员工编号|员工编码/.test(String(cell)))) {
        headerRowIdx = i;
        break;
      }
    }
    if (headerRowIdx < 0)
      return ResponseHandler.error(
        res,
        'Excel 中未找到包含工号或姓名的表头行',
        'VALIDATION_ERROR',
        400
      );

    // 从表头行重新解析为对象数组
    const headers = allRows[headerRowIdx].map((h) => String(h).replace(/[\s\r\n]/g, ''));
    const dataRows = allRows.slice(headerRowIdx + 1).filter((r) => r && r.length > 1);

    if (dataRows.length === 0)
      return ResponseHandler.error(res, 'Excel 无数据行', 'VALIDATION_ERROR', 400);
    logger.info(
      `[HR] [Excel导入] 检测到表头在第 ${headerRowIdx + 1} 行，数据行 ${dataRows.length} 条，表头: ${headers.join(',')}`
    );

    const [employees] = await pool.query('SELECT id, employee_no, name FROM hr_employees');
    const resolveEmployee = createEmployeeResolver(employees);
    const colIndexMap = buildAttendanceColumnMap(headers);
    // Resolve every row before starting writes, so ambiguous identities fail atomically.
    const resolvedRows = dataRows.map((row, index) => {
      const parsed = {};
      for (const [column, key] of Object.entries(colIndexMap)) {
        parsed[key] = row[Number(column)] ?? '';
      }
      const rowNumber = headerRowIdx + index + 2;
      const employee = resolveEmployee(parsed, rowNumber);
      return {
        parsed: employee ? normalizeAttendanceImportRow(parsed, rowNumber) : null,
        employee,
      };
    });

    logger.debug('[HR] Excel import column mapping resolved', {
      mappedColumnCount: Object.keys(colIndexMap).length,
      mappedFields: Object.values(colIndexMap),
    });

    if (typeof HrService.assertAttendancePeriodWritable === 'function') {
      await HrService.assertAttendancePeriodWritable(period, pool);
    }

    let imported = 0,
      skipped = 0;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      for (const { parsed, employee } of resolvedRows) {
        if (!employee) {
          skipped++;
          continue;
        }
        const employeeId = employee.id;
        if (!(await HrService.assertEmployeeAccess(req, employeeId, connection))) {
          await connection.rollback();
          return ResponseHandler.forbidden(res, '包含无权访问的员工考勤记录');
        }

        await connection.query(
          `
          INSERT INTO hr_attendance (
            employee_id, period, full_work_days, actual_work_days, absent_from_position,
            personal_leave_days, sick_leave_days, total_leave_days, public_holiday_days,
            late_count, missing_punch_count, total_violation_count,
            serious_late_overtime, normal_overtime, saturday_overtime, weekend_overtime,
            days_in_month, leave_days, vacation_days, overtime_hours, full_attendance,
            remark, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')
          ON DUPLICATE KEY UPDATE
            full_work_days=VALUES(full_work_days), actual_work_days=VALUES(actual_work_days),
            absent_from_position=VALUES(absent_from_position),
            personal_leave_days=VALUES(personal_leave_days), sick_leave_days=VALUES(sick_leave_days),
            total_leave_days=VALUES(total_leave_days), public_holiday_days=VALUES(public_holiday_days),
            late_count=VALUES(late_count), missing_punch_count=VALUES(missing_punch_count),
            total_violation_count=VALUES(total_violation_count),
            serious_late_overtime=VALUES(serious_late_overtime), normal_overtime=VALUES(normal_overtime),
            saturday_overtime=VALUES(saturday_overtime), weekend_overtime=VALUES(weekend_overtime),
            days_in_month=VALUES(days_in_month), leave_days=VALUES(leave_days),
            vacation_days=VALUES(vacation_days),
            overtime_hours=VALUES(overtime_hours), full_attendance=VALUES(full_attendance),
            remark=VALUES(remark), status='confirmed'
        `,
          [
            employeeId,
            period,
            parsed.full_work_days,
            parsed.actual_work_days,
            parsed.absent_from_position,
            parsed.personal_leave_days,
            parsed.sick_leave_days,
            parsed.total_leave_days,
            parsed.public_holiday_days,
            parsed.late_count,
            parsed.missing_punch_count,
            parsed.total_violation_count,
            parsed.serious_late_overtime,
            parsed.normal_overtime,
            parsed.saturday_overtime,
            parsed.weekend_overtime,
            parsed.days_in_month,
            parsed.leave_days,
            parsed.vacation_days,
            parsed.overtime_hours,
            parsed.full_attendance,
            parsed.remark || null,
          ]
        );
        imported++;
      }

      await connection.commit();
      return ResponseHandler.success(
        res,
        { imported, skipped },
        `导入完成：成功 ${imported} 条，跳过 ${skipped} 条`
      );
    } catch (txError) {
      await connection.rollback();
      throw txError;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('[HR] 导入考勤Excel失败:', error);
    return ResponseHandler.error(
      res,
      '导入失败: ' + error.message,
      error.statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

// ---------- 薪酬中心 ---------- //

// ========== S-05: 薪资记录使用 HrService 显式列名 ==========
const getSalaryRecords = async (req, res) => {
  try {
    const { period } = req.query;
    const rows = await HrService.getSalaryRecords({ period, req });

    // Parse JSON details
    const parsedRows = rows.map((r) => {
      if (r.split_details && typeof r.split_details === 'string') {
        try {
          r.split_details = JSON.parse(r.split_details);
        } catch {
          logger.debug('[HR] split_details JSON 解析失败');
        }
      }
      return r;
    });

    return ResponseHandler.success(res, parsedRows);
  } catch (error) {
    logger.error('[HR] 获取薪资详情失败:', error);
    return ResponseHandler.error(res, '获取薪资详情失败', 'OPERATION_ERROR', 500, error);
  }
};

const calculateSalary = async (req, res) => {
  try {
    const { period } = req.body;
    if (!period) return ResponseHandler.error(res, '缺少计算周期参数', 'VALIDATION_ERROR', 400);
    const actorId = getUserId(req);
    if (!actorId) {
      return ResponseHandler.error(res, '未获取到当前登录核算人信息', 'UNAUTHORIZED', 401);
    }

    const calcCount = await SalaryService.calculatePeriodSalary(period, actorId);

    return ResponseHandler.success(
      res,
      { count: calcCount },
      `核算完成，共生成 ${calcCount} 条工资单`
    );
  } catch (error) {
    logger.error('[HR] 薪资自动核算失败:', error);
    const status = error.statusCode === 400 || /未找到|已结账|已锁定/.test(error.message || '') ? 400 : 500;
    return ResponseHandler.error(
      res,
      error.message || '核算失败',
      status === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      status,
      error
    );
  }
};

const confirmSalary = async (req, res) => {
  try {
    const { id } = req.params;
    const [[salary]] = await pool.query(
      'SELECT employee_id FROM hr_salary_records WHERE id = ? LIMIT 1',
      [id]
    );
    if (!salary || !(await HrService.assertEmployeeAccess(req, salary.employee_id))) {
      return ResponseHandler.forbidden(res, '无权确认该工资单');
    }
    const SalaryService = require('../../../services/business/hr/salaryService');
    const result = await SalaryService.confirmAndPostSalary(id, req.user?.id || null);
    return ResponseHandler.success(
      res,
      result,
      result.skipped ? result.message : '工资单确认成功，已生成计提凭证'
    );
  } catch (error) {
    logger.error('[HR] 确认工资单失败:', error);
    const status = /不存在|必须分离|已结账|已锁定|应发工资为0/.test(error.message || '') ? 400 : 500;
    return ResponseHandler.error(
      res,
      error.message || '确认失败',
      status === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      status,
      error
    );
  }
};

const unconfirmSalary = async (req, res) => {
  try {
    const { id } = req.params;
    const [[salary]] = await pool.query(
      'SELECT employee_id FROM hr_salary_records WHERE id = ? LIMIT 1',
      [id]
    );
    if (!salary || !(await HrService.assertEmployeeAccess(req, salary.employee_id))) {
      return ResponseHandler.forbidden(res, '无权反确认该工资单');
    }
    const SalaryService = require('../../../services/business/hr/salaryService');
    const result = await SalaryService.unconfirmSalary(
      id,
      req.user?.id || null,
      req.body?.reason || ''
    );
    return ResponseHandler.success(res, result, '工资单已反确认并红冲计提凭证');
  } catch (error) {
    logger.error('[HR] 反确认工资单失败:', error);
    const status = /不存在|不能|仅|已结账|已锁定/.test(error.message || '') ? 400 : 500;
    return ResponseHandler.error(
      res,
      error.message || '反确认失败',
      status === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      status,
      error
    );
  }
};

// 批量确认当月所有草稿工资单（并生成计提凭证）
const batchConfirmSalary = async (req, res) => {
  try {
    const { period } = req.body;
    if (!period) return ResponseHandler.error(res, '缺少周期参数', 'VALIDATION_ERROR', 400);
    const [salaryRows] = await pool.query(
      'SELECT DISTINCT employee_id FROM hr_salary_records WHERE period = ?',
      [period]
    );
    for (const row of salaryRows) {
      if (!(await HrService.assertEmployeeAccess(req, row.employee_id))) {
        return ResponseHandler.forbidden(res, '工资周期包含不存在或已停用的员工');
      }
    }
    const SalaryService = require('../../../services/business/hr/salaryService');
    const result = await SalaryService.batchConfirmAndPost(period, req.user?.id || null);
    return ResponseHandler.success(
      res,
      { count: result.count },
      `已批量确认 ${result.count} 条工资单并生成计提凭证`
    );
  } catch (error) {
    logger.error('[HR] 批量确认失败:', error);
    return ResponseHandler.error(
      res,
      error.message || '批量确认失败',
      'OPERATION_ERROR',
      500,
      error
    );
  }
};

// 发放单条已确认工资单（approved -> paid，生成银行付款总账凭证）
const paySalary = async (req, res) => {
  try {
    const { id } = req.params;
    const [[salary]] = await pool.query(
      'SELECT employee_id FROM hr_salary_records WHERE id = ? LIMIT 1',
      [id]
    );
    if (!salary || !(await HrService.assertEmployeeAccess(req, salary.employee_id))) {
      return ResponseHandler.forbidden(res, '无权发放该工资单');
    }
    const result = await SalaryService.paySalary(id, {
      userId: req.user?.id || null,
      bankAccountId: req.body?.bankAccountId ?? req.body?.bank_account_id ?? null,
      paymentDate: req.body?.paymentDate ?? req.body?.payment_date ?? null,
      remark: req.body?.remark || '',
    });
    return ResponseHandler.success(
      res,
      result,
      result.skipped ? result.message : '工资单已发放并生成付款凭证'
    );
  } catch (error) {
    logger.error('[HR] 发放工资单失败:', error);
    const status = /不存在|仅已确认|大于0|无效|已结账|已锁定|停用/.test(error.message || '')
      ? 400
      : 500;
    return ResponseHandler.error(
      res,
      error.message || '发放失败',
      status === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      status,
      error
    );
  }
};

// 批量发放当期所有已确认工资单
const batchPaySalary = async (req, res) => {
  try {
    const { period } = req.body || {};
    if (!period) return ResponseHandler.error(res, '缺少周期参数', 'VALIDATION_ERROR', 400);
    const [salaryRows] = await pool.query(
      "SELECT DISTINCT employee_id FROM hr_salary_records WHERE period = ? AND status = 'approved'",
      [period]
    );
    for (const row of salaryRows) {
      if (!(await HrService.assertEmployeeAccess(req, row.employee_id))) {
        return ResponseHandler.forbidden(res, '工资周期包含无权操作的员工');
      }
    }
    const result = await SalaryService.batchPaySalaries(period, {
      userId: req.user?.id || null,
      bankAccountId: req.body?.bankAccountId ?? req.body?.bank_account_id ?? null,
      paymentDate: req.body?.paymentDate ?? req.body?.payment_date ?? null,
      remark: req.body?.remark || '',
    });
    return ResponseHandler.success(
      res,
      { count: result.count, salaryIds: result.salaryIds },
      `已批量发放 ${result.count} 条工资单并生成付款凭证`
    );
  } catch (error) {
    logger.error('[HR] 批量发放失败:', error);
    const status = /不存在|仅已确认|大于0|无效|已结账|已锁定|停用/.test(error.message || '')
      ? 400
      : 500;
    return ResponseHandler.error(
      res,
      error.message || '批量发放失败',
      status === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR',
      status,
      error
    );
  }
};

// 导出薪酬 Excel
const exportSalary = async (req, res) => {
  try {
    const { period } = req.query;
    if (!period) return ResponseHandler.error(res, '缺少周期参数', 'VALIDATION_ERROR', 400);
    if (typeof HrService.resolveEmployeeScopeClause === 'function') {
      await HrService.resolveEmployeeScopeClause(req, 'e');
    }

    const [rows] = await pool.query(
      `
      SELECT e.employee_no AS 工号, e.name AS 姓名, d.name AS 部门,
             s.base_salary AS 基本工资, s.daily_wage AS 日工资,
             s.overtime_pay AS 加班费, s.position_allowance AS 职位补贴,
             s.housing_allowance AS 房补, s.meal_allowance AS 餐补,
             s.full_attendance_bonus AS 满勤奖, s.leave_deduction AS 缺勤扣款,
             s.gross_salary AS 应发工资, s.pension AS 社保扣除,
             s.housing_fund AS 公积金扣除, s.net_salary AS 实发工资, s.status AS 状态
      FROM hr_salary_records s
      JOIN hr_employees e ON s.employee_id = e.id
      LEFT JOIN departments d ON e.department_id = d.id
      WHERE s.period = ?${HrService.getEmployeeScopeClause(req, 'e').sql}
      ORDER BY d.name, e.name
    `,
      [period, ...HrService.getEmployeeScopeClause(req, 'e').params]
    );

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(`${period}薪酬表`);
    const columns = [
      '工号',
      '姓名',
      '部门',
      '基本工资',
      '日工资',
      '加班费',
      '职位补贴',
      '房补',
      '餐补',
      '满勤奖',
      '缺勤扣款',
      '应发工资',
      '社保扣除',
      '公积金扣除',
      '实发工资',
      '状态',
    ];
    worksheet.columns = columns.map((header) => ({
      header,
      key: header,
      width: Math.max(header.length * 2, 12),
    }));
    worksheet.addRows(rows);
    const buffer = await workbook.xlsx.writeBuffer();

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', `attachment; filename=salary_${period}.xlsx`);
    return res.send(buffer);
  } catch (error) {
    logger.error('[HR] 导出薪酬Excel失败:', error);
    return ResponseHandler.error(res, '导出失败: ' + error.message, 'OPERATION_ERROR', 500, error);
  }
};

// ---------- 考勤规则配置 ---------- //

const getAttendanceRules = async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, rule_key, rule_name, rule_value, rule_group, description, sort_order, updated_at FROM hr_attendance_rules ORDER BY sort_order'
    );
    return ResponseHandler.success(res, rows);
  } catch (error) {
    logger.error('[HR] 获取考勤规则失败:', error);
    return ResponseHandler.error(res, '获取考勤规则失败', 'OPERATION_ERROR', 500, error);
  }
};

const saveAttendanceRules = async (rules, res) => {
  let connection;
  let transactionStarted = false;
  try {
    if (!Array.isArray(rules) || !rules.length || rules.length > 100) {
      return ResponseHandler.error(res, '请提供1至100条考勤规则', 'VALIDATION_ERROR', 400);
    }
    const ids = new Set();
    const inputs = rules
      .map((raw) => {
        const rule = mapKeysToSnake(raw || {});
        const id = Number(rule.id);
        if (
          !['number', 'string'].includes(typeof rule.id) ||
          !Number.isSafeInteger(id) ||
          id < 1 ||
          ids.has(id)
        ) {
          const error = new Error('考勤规则ID无效或重复');
          error.statusCode = 400;
          throw error;
        }
        ids.add(id);
        const value = attendanceRuleValue(rule.rule_value);
        if (
          rule.description !== undefined &&
          (typeof rule.description !== 'string' || rule.description.length > 2000)
        ) {
          const error = new Error('规则说明必须为2000字以内文本');
          error.statusCode = 400;
          throw error;
        }
        return { id, value, description: rule.description };
      })
      .sort((a, b) => a.id - b.id);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const [rows] = await connection.query(
      `SELECT id, rule_key, rule_value, description FROM hr_attendance_rules WHERE id IN (${inputs.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
      inputs.map((rule) => rule.id)
    );
    const existing = new Map(rows.map((row) => [Number(row.id), row]));
    if (inputs.some((rule) => !existing.has(rule.id))) {
      const error = new Error('考勤规则不存在，请重新加载');
      error.statusCode = 404;
      throw error;
    }
    // Validate the complete batch before its first write; omitted fields retain their stored values.
    const changes = inputs.map((rule) => {
      const row = existing.get(rule.id);
      let previous;
      try {
        previous = attendanceRuleValue(row.rule_value);
      } catch {
        previous = {};
      }
      return {
        ...rule,
        value: attendanceRuleValue(
          { ...previous, ...rule.value },
          { ruleKey: row.rule_key, requireFields: true }
        ),
        description: rule.description === undefined ? row.description : rule.description,
      };
    });
    for (const rule of changes) {
      await connection.query(
        'UPDATE hr_attendance_rules SET rule_value = ?, description = ? WHERE id = ?',
        [JSON.stringify(rule.value), rule.description, rule.id]
      );
    }
    await connection.commit();
    return ResponseHandler.success(res, null, '规则更新成功');
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    if ([400, 404].includes(error.statusCode))
      return ResponseHandler.error(
        res,
        error.message,
        error.statusCode === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR',
        error.statusCode
      );
    logger.error('[HR] 更新规则失败:', error);
    return ResponseHandler.error(res, '更新规则失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (connection) connection.release();
  }
};

const updateAttendanceRule = (req, res) =>
  saveAttendanceRules([{ ...(req.body || {}), id: req.params.id }], res);
const updateAttendanceRules = (req, res) => saveAttendanceRules(req.body?.rules, res);

module.exports = {
  getEmployees,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  syncDingtalk,
  syncAttendance,
  getLeaveRequests,
  createLeaveRequest,
  getOvertimeRequests,
  createOvertimeRequest,
  getAttendance,
  batchSaveAttendance,
  importAttendanceExcel,
  getSalaryRecords,
  calculateSalary,
  confirmSalary,
  unconfirmSalary,
  batchConfirmSalary,
  paySalary,
  batchPaySalary,
  exportSalary,
  getAttendanceRules,
  updateAttendanceRules,
  updateAttendanceRule,
};
