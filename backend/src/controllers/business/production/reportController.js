/**
 * reportController.js
 * @description 生产报工控制器
 * @date 2025-10-16
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { pool } = require('../../../config/db');
const { handleError } = require('./shared/errorHandler');
const ExcelJS = require('exceljs');
const businessConfig = require('../../../config/businessConfig');
const { CodeGenerators } = require('../../../utils/codeGenerator');
const { parsePagination } = require('../../../utils/safePagination');
const {
  promoteTaskToInspection,
  promoteTaskToInProgress,
} = require('../../../services/business/TaskLifecycleService');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const { getCurrentUserName } = require('../../../utils/userHelper');
const ProductProcessExecutionService = require('../../../services/business/ProductProcessExecutionService');
const ProductionReportQuantityService = require('../../../services/business/ProductionReportQuantityService');
const {
  assertTaskQualityReleased,
} = require('../../../services/business/ProductionQualityHoldService');
const FinalInspectionService = require('../../../services/business/FinalInspectionService');
const DomainEventService = require('../../../services/business/DomainEventService');

const appendReportTimeRangeConditions = (conditions, params, startDate, endDate) => {
  if (startDate) {
    conditions.push('pr.report_time >= ?');
    params.push(String(startDate).trim());
  }
  if (endDate) {
    const trimmedEnd = String(endDate).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmedEnd)) {
      const [y, m, d] = trimmedEnd.split('-').map(Number);
      const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
      conditions.push('pr.report_time < ?');
      params.push(nextDay);
    } else {
      conditions.push('pr.report_time <= ?');
      params.push(trimmedEnd);
    }
  }
};

// Old clients may send report_quantity or one of the two defect aliases.
// Normalize once so create/update persist the same balanced quantities.
const normalizeReportQuantities = (data) => {
  const completedQty = Number(data.completed_quantity ?? data.report_quantity ?? 0);
  const defectiveInput = data.defective_quantity ?? data.unqualified_quantity;
  const qualifiedQty = Number(
    data.qualified_quantity ?? completedQty - Number(defectiveInput ?? 0)
  );
  const defectiveQty = Number(defectiveInput ?? completedQty - qualifiedQty);
  const unqualifiedQty = Number(data.unqualified_quantity ?? defectiveQty);
  const workHours = Number(data.work_hours ?? 0);
  const fail = (message) => {
    throw Object.assign(new Error(message), { errorCode: 'VALIDATION_ERROR', httpStatus: 400 });
  };

  if (!Number.isFinite(completedQty) || completedQty <= 0) {
    fail('报工完成数量必须大于0');
  }
  if (
    ![qualifiedQty, defectiveQty, unqualifiedQty, workHours].every(
      (value) => Number.isFinite(value) && value >= 0
    )
  ) {
    fail('合格数量、不良数量和工时必须是有限的非负数');
  }
  if (Math.abs(defectiveQty - unqualifiedQty) > 0.0001) {
    fail('不良数量与不合格数量必须一致');
  }
  if (Math.abs(qualifiedQty + defectiveQty - completedQty) > 0.0001) {
    fail('合格数量与不良数量之和必须等于完成数量');
  }
  if (
    data.report_quantity != null &&
    (!Number.isFinite(Number(data.report_quantity)) ||
      Math.abs(Number(data.report_quantity) - completedQty) > 0.0001)
  ) {
    fail('报工数量必须等于完成数量');
  }
  return { completedQty, qualifiedQty, defectiveQty, unqualifiedQty, workHours };
};

// 状态常量（统一引用 businessConfig，消除硬编码）
const TASK_STATUS = businessConfig.status.productionTask;
const PROC_STATUS = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
};

/**
 * 获取报工汇总
 */
exports.getReportSummary = async (req, res) => {
  try {
    const { startDate, endDate, taskId } = req.query;

    const conditions = [];
    const params = [];

    appendReportTimeRangeConditions(conditions, params, startDate, endDate);

    if (taskId) {
      if (
        !(await ScopeGuard.assertAccess(pool, req, 'production_task', taskId, {
          accessMode: 'read',
        }))
      ) {
        return ResponseHandler.forbidden(res, '无权访问该生产任务');
      }
      conditions.push('pr.task_id = ?');
      params.push(taskId);
    }

    const scope = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_report_task_owner_scope',
      accessMode: 'read',
    });
    const whereClause = `WHERE ${conditions.length ? conditions.join(' AND ') : '1 = 1'}${scope.where || ''}`;
    params.push(...(scope.params || []));

    const query = `
      SELECT
        pr.task_id,
        pt.code as task_code,
        m.name as product_name,
        pt.quantity as planned_quantity,
        SUM(CASE WHEN ${ProductionReportQuantityService.outputCondition()} THEN pr.completed_quantity ELSE 0 END) as total_quantity,
        SUM(CASE WHEN ${ProductionReportQuantityService.outputCondition()} THEN pr.qualified_quantity ELSE 0 END) as total_qualified,
        SUM(CASE WHEN ${ProductionReportQuantityService.outputCondition()} THEN pr.defective_quantity ELSE 0 END) as total_defective,
        MAX(CASE WHEN ${ProductionReportQuantityService.reportingConflictCondition()} THEN 1 ELSE 0 END) as reporting_conflict,
        COUNT(DISTINCT pr.operator_name) as operator_count
      FROM production_reports pr
      JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
      LEFT JOIN materials m ON pt.product_id = m.id
      ${scope.join || ''}
      ${whereClause}
      GROUP BY pr.task_id, pt.id, pt.code, pt.quantity, m.name
    `;

    const [summary] = await pool.query(query, params);
    return ResponseHandler.success(res, summary);
  } catch (error) {
    logger.error('获取报工汇总失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取报工明细
 */
exports.getReportDetail = async (req, res) => {
  try {
    const { page = 1, pageSize = 10, taskId, operator, startDate, endDate, keyword } = req.query;
    const pagination = parsePagination(page, pageSize, {
      defaultPageSize: 10,
      maxPageSize: 100,
    });

    const conditions = [];
    const params = [];

    if (taskId) {
      if (
        !(await ScopeGuard.assertAccess(pool, req, 'production_task', taskId, {
          accessMode: 'read',
        }))
      ) {
        return ResponseHandler.forbidden(res, '无权访问该生产任务');
      }
      conditions.push('pr.task_id = ?');
      params.push(taskId);
    }

    if (operator) {
      conditions.push('pr.operator_name LIKE ?');
      params.push(`%${operator}%`);
    }

    const search = String(keyword || '')
      .trim()
      .slice(0, 200);
    if (search) {
      conditions.push(
        '(pr.report_no LIKE ? OR pt.code LIKE ? OR m.code LIKE ? OR m.name LIKE ? OR pr.operator_name LIKE ?)'
      );
      params.push(...Array(5).fill(`%${search}%`));
    }

    appendReportTimeRangeConditions(conditions, params, startDate, endDate);

    const scope = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_report_task_owner_scope',
      accessMode: 'read',
    });
    const whereClause = `WHERE ${conditions.length ? conditions.join(' AND ') : '1 = 1'}${scope.where || ''}`;
    params.push(...(scope.params || []));

    const [total] = await pool.query(
      `SELECT COUNT(*) as count
       FROM production_reports pr
       JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
       LEFT JOIN materials m ON pt.product_id = m.id
       ${scope.join || ''}
       ${whereClause}`,
      params
    );

    const query = `
      SELECT pr.*, pt.code as task_code, pt.quantity as planned_quantity, m.code as product_code, m.name as product_name, u.name as unit
      FROM production_reports pr
      JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
      LEFT JOIN materials m ON pt.product_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      ${scope.join || ''}
      ${whereClause}
      ORDER BY pr.report_time DESC, pr.created_at DESC
      LIMIT ${pagination.pageSize} OFFSET ${pagination.offset}
    `;

    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const [reports] = await pool.query(query, params);

    return ResponseHandler.paginated(
      res,
      reports,
      total[0].count,
      pagination.page,
      pagination.pageSize,
      undefined,
      {
        items: reports,
      }
    );
  } catch (error) {
    logger.error('获取报工明细失败:', error);
    handleError(res, error);
  }
};

/**
 * 导出报工数据
 */
exports.exportReport = async (req, res) => {
  try {
    const { taskId, startDate, endDate, operator, keyword } = req.query;

    const conditions = [];
    const params = [];

    if (taskId) {
      if (
        !(await ScopeGuard.assertAccess(pool, req, 'production_task', taskId, {
          accessMode: 'read',
        }))
      ) {
        return ResponseHandler.forbidden(res, '无权访问该生产任务');
      }
      conditions.push('pr.task_id = ?');
      params.push(taskId);
    }

    if (operator) {
      conditions.push('pr.operator_name LIKE ?');
      params.push(`%${String(operator).trim()}%`);
    }

    const search = String(keyword || '')
      .trim()
      .slice(0, 200);
    if (search) {
      conditions.push(
        '(pr.report_no LIKE ? OR pt.code LIKE ? OR m.code LIKE ? OR m.name LIKE ? OR pr.operator_name LIKE ?)'
      );
      params.push(...Array(5).fill(`%${search}%`));
    }

    appendReportTimeRangeConditions(conditions, params, startDate, endDate);

    const scope = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_report_task_owner_scope',
      accessMode: 'read',
    });
    const whereClause = `WHERE ${conditions.length ? conditions.join(' AND ') : '1 = 1'}${scope.where || ''}`;
    params.push(...(scope.params || []));

    const query = `
      SELECT
        pr.id,
        pt.code as task_code,
        m.name as product_name,
        pr.process_name,
        pr.operator_name as operator,
        DATE(pr.report_time) as report_date,
        pr.completed_quantity,
        pr.qualified_quantity,
        pr.defective_quantity,
        pr.remarks,
        pr.created_at
      FROM production_reports pr
      JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
      LEFT JOIN materials m ON pt.product_id = m.id
      ${scope.join || ''}
      ${whereClause}
      ORDER BY pr.report_time DESC
      LIMIT 10000
    `;

    const [reports] = await pool.query(query, params);

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('生产报工');

    worksheet.columns = [
      { header: 'ID', key: 'id', width: 10 },
      { header: '任务编号', key: 'task_code', width: 15 },
      { header: '产品名称', key: 'product_name', width: 20 },
      { header: '工序名称', key: 'process_name', width: 15 },
      { header: '操作员', key: 'operator', width: 15 },
      { header: '报工日期', key: 'report_date', width: 15 },
      { header: '完成数量', key: 'completed_quantity', width: 12 },
      { header: '合格数量', key: 'qualified_quantity', width: 12 },
      { header: '不良数量', key: 'defective_quantity', width: 12 },
      { header: '备注', key: 'remarks', width: 30 },
      { header: '创建时间', key: 'created_at', width: 20 },
    ];

    worksheet.addRows(reports);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename=production_reports.xlsx');

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    logger.error('导出报工数据失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取报工详情
 */
exports.getReportById = async (req, res) => {
  try {
    const { id } = req.params;

    const [reports] = await pool.query(
      `
      SELECT pr.*, pt.code as task_code, m.name as product_name
      FROM production_reports pr
      JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
      LEFT JOIN materials m ON pt.product_id = m.id
      WHERE pr.id = ?
    `,
      [id]
    );

    if (reports.length === 0) {
      return ResponseHandler.error(res, '报工记录不存在', 'NOT_FOUND', 404);
    }

    if (
      !(await ScopeGuard.assertAccess(pool, req, 'production_task', reports[0].task_id, {
        accessMode: 'read',
      }))
    ) {
      return ResponseHandler.forbidden(res, '无权访问该生产任务');
    }

    return ResponseHandler.success(res, reports[0]);
  } catch (error) {
    logger.error('获取报工详情失败:', error);
    handleError(res, error);
  }
};

/**
 * 创建报工记录
 */
exports.createReport = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const reportData = mapKeysToSnake(req.body || {});
    const { task_id, process_id, process_name, report_time, remarks } = reportData;

    await ScopeGuard.ensureAccess(
      connection,
      req,
      'production_task',
      task_id,
      '无权为该生产任务报工',
      {
        lock: true,
      }
    );

    // 获取任务信息
    const [taskCheck] = await connection.query(
      'SELECT id, status, quantity, pause_reason FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [task_id]
    );

    if (taskCheck.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    const task = taskCheck[0];
    const reportableStatuses = [TASK_STATUS.IN_PROGRESS];
    if (!reportableStatuses.includes(task.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '生产报工必须在生产中状态下进行，请先从生产过程页开始任务',
        'INVALID_STATUS',
        400
      );
    }

    if (typeof assertTaskQualityReleased === 'function') {
      await assertTaskQualityReleased(connection, { ...task, id: task_id });
    }

    const planQuantity = parseFloat(task.quantity) || 0;
    const { completedQty, qualifiedQty, defectiveQty, unqualifiedQty, workHours } =
      normalizeReportQuantities(reportData);

    const quantityContext = await ProductionReportQuantityService.read(connection, task_id);
    ProductionReportQuantityService.assertCanReport(
      quantityContext,
      task,
      process_id,
      completedQty
    );
    ProductionReportQuantityService.assertExpectedQuantity(
      quantityContext,
      process_id,
      reportData.expected_reported_quantity
    );

    // 生成报工单号
    const reportNo = await CodeGenerators.generateReportCode(connection);
    const operatorId = getAuthenticatedUserId(req);
    const operatorName = await getCurrentUserName(req);

    const [result] = await connection.query(
      `
      INSERT INTO production_reports
      (report_no, task_id, process_id, process_name, operator_id, operator_name, report_time, report_quantity,
       completed_quantity, qualified_quantity, defective_quantity, unqualified_quantity,
       work_hours, remarks)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
      [
        reportNo,
        task_id,
        process_id || null,
        process_name || null,
        operatorId,
        operatorName,
        report_time || new Date(),
        completedQty,
        completedQty,
        qualifiedQty,
        defectiveQty,
        unqualifiedQty,
        workHours,
        remarks || '',
      ]
    );

    // 调用封装的状态同步函数更新进度和任务状态
    const syncResult = await syncProgressAndStatus(connection, task_id, process_id);
    const totalReported = syncResult?.totalReported || 0;
    const newStatus = syncResult?.apiStatus || task.status;
    let completionEventId = null;
    if (syncResult?.promotedToInspection) {
      completionEventId = await DomainEventService.enqueue(
        'PRODUCTION_TASK_COMPLETED',
        {
          taskId: Number(task_id),
          taskCode: task.code || null,
          isFullComplete: true,
        },
        {
          connection,
          aggregateType: 'production_task',
          aggregateId: task_id,
          dedupKey: `PRODUCTION_TASK_COMPLETED:${task_id}:full`,
        }
      );
    }

    await connection.commit();
    if (completionEventId) {
      DomainEventService.dispatchSoon(completionEventId);
    }

    ResponseHandler.success(
      res,
      {
        id: result.insertId,
        report_no: reportNo,
        task_status: newStatus,
        total_reported: totalReported,
        plan_quantity: planQuantity,
        message: '报工记录创建成功',
      },
      '创建成功',
      201
    );
  } catch (error) {
    await connection.rollback();
    logger.error('创建报工记录失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新报工记录
 */
exports.updateReport = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const reportData = mapKeysToSnake(req.body || {});
    let { process_id } = reportData;
    const { process_name, report_time, remarks } = reportData;

    const [reportCheck] = await connection.query(
      'SELECT id, task_id FROM production_reports WHERE id = ?',
      [id]
    );

    if (reportCheck.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报工记录不存在', 'NOT_FOUND', 404);
    }

    const task_id = reportCheck[0].task_id;
    await ScopeGuard.ensureAccess(
      connection,
      req,
      'production_task',
      task_id,
      '无权修改该生产任务报工',
      {
        lock: true,
      }
    );
    const {
      completedQty: newCompletedQty,
      qualifiedQty: newQualifiedQty,
      defectiveQty,
      unqualifiedQty,
      workHours,
    } = normalizeReportQuantities(reportData);

    const [taskRows] = await connection.query(
      'SELECT id, status, quantity, pause_reason FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [task_id]
    );
    if (taskRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }
    if (taskRows[0].status !== TASK_STATUS.IN_PROGRESS) {
      await connection.rollback();
      return ResponseHandler.error(res, '只能修改生产中任务的报工记录', 'INVALID_STATUS', 400);
    }

    if (typeof assertTaskQualityReleased === 'function') {
      await assertTaskQualityReleased(connection, { ...taskRows[0], id: task_id });
    }

    // All report mutations lock the parent task first, matching creation.
    // Re-read the report because it may have changed while the task was locked.
    const [lockedReports] = await connection.query(
      'SELECT id, process_id as old_process_id, completed_quantity FROM production_reports WHERE id = ? AND task_id = ? FOR UPDATE',
      [id, task_id]
    );
    if (lockedReports.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报工记录不存在', 'NOT_FOUND', 404);
    }

    if (process_id === undefined) process_id = lockedReports[0].old_process_id;

    const quantityContext = await ProductionReportQuantityService.read(connection, task_id, {
      excludeReportId: id,
    });
    ProductionReportQuantityService.assertCorrection(
      quantityContext,
      lockedReports[0].old_process_id,
      lockedReports[0].completed_quantity,
      process_id,
      newCompletedQty
    );
    ProductionReportQuantityService.assertCanReport(
      quantityContext,
      taskRows[0],
      process_id,
      newCompletedQty
    );

    await connection.query(
      `
      UPDATE production_reports
      SET process_id = ?, process_name = ?, report_time = COALESCE(?, report_time),
          report_quantity = ?, completed_quantity = ?,
          qualified_quantity = ?, defective_quantity = ?, unqualified_quantity = ?,
          work_hours = ?, remarks = ?
      WHERE id = ?
    `,
      [
        process_id || null,
        process_name || null,
        report_time || null,
        newCompletedQty,
        newCompletedQty,
        newQualifiedQty,
        defectiveQty,
        unqualifiedQty,
        workHours,
        remarks || '',
        id,
      ]
    );

    const old_process_id = lockedReports[0].old_process_id;

    // 如果修改了工序关联，需要将原工序的进度也刷新一下
    if (old_process_id && old_process_id !== process_id) {
      await syncProgressAndStatus(connection, task_id, old_process_id);
    }
    const syncResult = await syncProgressAndStatus(connection, task_id, process_id);
    let completionEventId = null;
    if (syncResult?.promotedToInspection) {
      completionEventId = await DomainEventService.enqueue(
        'PRODUCTION_TASK_COMPLETED',
        {
          taskId: Number(task_id),
          taskCode: null,
          isFullComplete: true,
        },
        {
          connection,
          aggregateType: 'production_task',
          aggregateId: task_id,
          dedupKey: `PRODUCTION_TASK_COMPLETED:${task_id}:full`,
        }
      );
    }

    await connection.commit();
    if (completionEventId) {
      DomainEventService.dispatchSoon(completionEventId);
    }

    return ResponseHandler.success(res, null, '报工记录更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新报工记录失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 删除报工记录
 */
exports.deleteReport = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;

    const [reportCheck] = await connection.query(
      'SELECT id, task_id FROM production_reports WHERE id = ?',
      [id]
    );

    if (reportCheck.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报工记录不存在', 'NOT_FOUND', 404);
    }

    const task_id = reportCheck[0].task_id;
    await ScopeGuard.ensureAccess(
      connection,
      req,
      'production_task',
      task_id,
      '无权删除该生产任务报工',
      {
        lock: true,
      }
    );

    const [taskRows] = await connection.query(
      'SELECT status FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [task_id]
    );
    if (taskRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }
    if (taskRows[0].status !== TASK_STATUS.IN_PROGRESS) {
      await connection.rollback();
      return ResponseHandler.error(res, '只能删除生产中任务的报工记录', 'INVALID_STATUS', 400);
    }

    const [lockedReports] = await connection.query(
      'SELECT id, process_id, completed_quantity FROM production_reports WHERE id = ? AND task_id = ? FOR UPDATE',
      [id, task_id]
    );
    if (lockedReports.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报工记录不存在', 'NOT_FOUND', 404);
    }
    const process_id = lockedReports[0].process_id;

    const quantityContext = await ProductionReportQuantityService.read(connection, task_id);
    ProductionReportQuantityService.assertCorrection(
      quantityContext,
      process_id,
      lockedReports[0].completed_quantity,
      null,
      0
    );

    await connection.query('DELETE FROM production_reports WHERE id = ?', [id]);

    await syncProgressAndStatus(connection, task_id, process_id);

    await connection.commit();

    return ResponseHandler.success(res, null, '报工记录删除成功');
  } catch (error) {
    await connection.rollback();
    logger.error('删除报工记录失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取任务的报工统计（用于报工时显示）
 */
exports.getTaskReportStats = async (req, res) => {
  try {
    const { taskId } = req.params;

    if (
      !(await ScopeGuard.assertAccess(pool, req, 'production_task', taskId, { accessMode: 'read' }))
    ) {
      return ResponseHandler.forbidden(res, '无权访问该生产任务');
    }

    // 获取任务基本信息
    const [tasks] = await pool.query(
      `
      SELECT pt.*, m.name as product_name, m.code as product_code
      FROM production_tasks pt
      LEFT JOIN materials m ON pt.product_id = m.id
      WHERE pt.id = ? AND pt.deleted_at IS NULL
    `,
      [taskId]
    );

    if (tasks.length === 0) {
      return ResponseHandler.error(res, '任务不存在', 'NOT_FOUND', 404);
    }

    const task = tasks[0];

    const context = await ProductionReportQuantityService.read(pool, taskId, { lock: false });
    const summary = ProductionReportQuantityService.summarize(context, task, req.query?.processId);
    const stats = summary.selected;
    const planQuantity = summary.planQuantity;
    const reportedQuantity = summary.reportedQuantity;
    const remainingQuantity = Math.max(0, planQuantity - reportedQuantity);

    ResponseHandler.success(
      res,
      {
        task_id: task.id,
        task_code: task.code,
        product_id: task.product_id,
        product_name: task.product_name,
        product_code: task.product_code,
        reporting_mode: summary.reportingMode,
        output_process_id: summary.outputProcessId,
        plan_quantity: planQuantity,
        reported_quantity: reportedQuantity,
        remaining_quantity: remainingQuantity,
        qualified_quantity: parseFloat(stats.qualified_quantity) || 0,
        defective_quantity: parseFloat(stats.defective_quantity) || 0,
        total_work_hours: summary.totalWorkHours,
        report_count: summary.reportCount,
        completion_rate:
          planQuantity > 0 ? ((reportedQuantity / planQuantity) * 100).toFixed(2) + '%' : '0%',
        qualification_rate:
          reportedQuantity > 0
            ? ((parseFloat(stats.qualified_quantity) / reportedQuantity) * 100).toFixed(2) + '%'
            : '0%',
      },
      '获取成功'
    );
  } catch (error) {
    logger.error('获取任务报工统计失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取任务的工序列表
 */
exports.getTaskProcesses = async (req, res) => {
  try {
    const { taskId } = req.params;

    if (
      !(await ScopeGuard.assertAccess(pool, req, 'production_task', taskId, { accessMode: 'read' }))
    ) {
      return ResponseHandler.forbidden(res, '无权访问该生产任务');
    }

    const [processes] = await pool.query(
      `
      SELECT pp.id, pp.task_id, pp.process_name, pp.sequence, pp.quantity, pp.status, pp.progress
      FROM production_processes pp
      JOIN production_tasks pt ON pp.task_id = pt.id AND pt.deleted_at IS NULL
      WHERE pp.task_id = ?
      ORDER BY sequence ASC
    `,
      [taskId]
    );

    ResponseHandler.success(res, processes, '获取成功');
  } catch (error) {
    logger.error('获取任务工序列表失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取报工统计数据
 */
exports.getReportStatistics = async (req, res) => {
  try {
    const { startDate, endDate, taskId } = req.query;

    const conditions = [];
    const params = [];

    appendReportTimeRangeConditions(conditions, params, startDate, endDate);

    if (taskId) {
      if (
        !(await ScopeGuard.assertAccess(pool, req, 'production_task', taskId, {
          accessMode: 'read',
        }))
      ) {
        return ResponseHandler.forbidden(res, '无权访问该生产任务');
      }
      conditions.push('pr.task_id = ?');
      params.push(taskId);
    }

    const scope = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_report_task_owner_scope',
      accessMode: 'read',
    });
    const whereClause = `WHERE ${conditions.length ? conditions.join(' AND ') : '1 = 1'}${scope.where || ''}`;
    params.push(...(scope.params || []));

    // 并行执行报工统计的三组聚合查询
    const [[totalResult], [quantityResult], [taskResult]] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) as total
         FROM production_reports pr
         JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
         ${scope.join || ''}
         ${whereClause}`,
        params
      ),
      pool.query(
        `
        SELECT
          COALESCE(SUM(CASE WHEN ${ProductionReportQuantityService.outputCondition()} THEN pr.completed_quantity ELSE 0 END), 0) as total_completed,
          COALESCE(SUM(CASE WHEN ${ProductionReportQuantityService.outputCondition()} THEN pr.qualified_quantity ELSE 0 END), 0) as total_qualified,
          COALESCE(SUM(CASE WHEN ${ProductionReportQuantityService.outputCondition()} THEN pr.defective_quantity ELSE 0 END), 0) as total_defective,
          COUNT(DISTINCT CASE WHEN ${ProductionReportQuantityService.reportingConflictCondition()} THEN pt.id END) as conflict_tasks,
          COALESCE(SUM(pr.work_hours), 0) as total_work_hours
        FROM production_reports pr
        JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
        ${scope.join || ''}
        ${whereClause}
      `,
        params
      ),
      pool.query(
        `
        SELECT COUNT(DISTINCT pr.task_id) as task_count
        FROM production_reports pr
        JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
        ${scope.join || ''}
        ${whereClause}
      `,
        params
      ),
    ]);

    const totalCompleted = parseFloat(quantityResult[0].total_completed) || 0;
    const totalQualified = parseFloat(quantityResult[0].total_qualified) || 0;

    ResponseHandler.success(
      res,
      {
        total: parseInt(totalResult[0].total) || 0,
        taskCount: parseInt(taskResult[0].task_count) || 0,
        totalCompleted: totalCompleted,
        totalQualified: totalQualified,
        totalDefective: parseFloat(quantityResult[0].total_defective) || 0,
        totalWorkHours: parseFloat(quantityResult[0].total_work_hours) || 0,
        conflictTasks: Number(quantityResult[0].conflict_tasks) || 0,
        qualifiedRate:
          totalCompleted > 0 ? ((totalQualified / totalCompleted) * 100).toFixed(2) + '%' : '0%',
      },
      '获取成功'
    );
  } catch (error) {
    logger.error('获取报工统计失败:', error);
    handleError(res, error);
  }
};

/**
 * 同步任务及工序进度。
 * 报工只维护数量/进度；任务状态推进必须走 TaskLifecycleService（禁止旁路跳过状态机）。
 */
async function syncProgressAndStatus(connection, task_id, process_id) {
  // 1. 同步工序进度（状态机合法才切换）
  if (process_id) {
    const [procCheck] = await connection.query(
      'SELECT id, quantity, status FROM production_processes WHERE id = ? FOR UPDATE',
      [process_id]
    );
    if (procCheck.length > 0) {
      const procQuantity = parseFloat(procCheck[0].quantity) || 0;
      const currentProcStatus = procCheck[0].status;
      const [procStats] = await connection.query(
        'SELECT COALESCE(SUM(completed_quantity), 0) as total_proc_reported FROM production_reports WHERE process_id = ? FOR UPDATE',
        [process_id]
      );
      const totalProcReported = parseFloat(procStats[0].total_proc_reported) || 0;

      let procProgress =
        procQuantity > 0
          ? Math.round((totalProcReported / procQuantity) * 100)
          : totalProcReported > 0
            ? 100
            : 0;
      if (procProgress > 100) procProgress = 100;

      // Reporting uses the same sequence, timing and scan gates as both
      // execution pages. It cannot complete a process by a direct status write.
      if (totalProcReported > 0 && currentProcStatus === PROC_STATUS.PENDING) {
        await ProductProcessExecutionService.update(connection, process_id, {
          status: PROC_STATUS.IN_PROGRESS,
        });
      }
      if (
        procProgress >= 100 &&
        [PROC_STATUS.PENDING, PROC_STATUS.IN_PROGRESS].includes(currentProcStatus)
      ) {
        await ProductProcessExecutionService.update(connection, process_id, {
          status: PROC_STATUS.COMPLETED,
        });
      }

      await connection.query(
        "UPDATE production_processes SET progress = ? WHERE id = ? AND status NOT IN ('completed', 'cancelled')",
        [procProgress, process_id]
      );
    }
  }

  // 2. 只写数量与进度，不直接 UPDATE status
  const [taskCheck] = await connection.query(
    'SELECT id, status, quantity FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
    [task_id]
  );
  if (taskCheck.length === 0) return null;
  const task = taskCheck[0];
  const planQuantity = parseFloat(task.quantity) || 0;

  const quantityContext = await ProductionReportQuantityService.read(connection, task_id);
  const { totalReported, progress: taskProgress } = ProductionReportQuantityService.summarize(
    quantityContext,
    task
  );

  await connection.query(
    'UPDATE production_tasks SET completed_quantity = ?, progress = ? WHERE id = ? AND deleted_at IS NULL',
    [Math.min(totalReported, planQuantity || totalReported), taskProgress, task_id]
  );

  // 3. 状态推进：仅通过生命周期服务
  let apiStatus = null;
  let promotedToInspection = false;
  const [processes] = await connection.query(
    'SELECT id, status FROM production_processes WHERE task_id = ? FOR UPDATE',
    [task_id]
  );

  const hasProcesses = processes.length > 0;
  const allProcessesCompleted =
    hasProcesses &&
    processes.every((p) => [PROC_STATUS.COMPLETED, 'qc_passed', 'qc_failed'].includes(p.status));
  const anyProcessStarted = hasProcesses
    ? processes.some((p) =>
        [PROC_STATUS.IN_PROGRESS, PROC_STATUS.COMPLETED, 'qc_passed', 'qc_failed'].includes(
          p.status
        )
      )
    : totalReported > 0;
  const fullyReported = planQuantity > 0 && totalReported >= planQuantity;

  try {
    if (
      anyProcessStarted &&
      [TASK_STATUS.MATERIAL_ISSUED, TASK_STATUS.MATERIAL_PARTIAL_ISSUED].includes(task.status)
    ) {
      await promoteTaskToInProgress(connection, task_id);
      apiStatus = TASK_STATUS.IN_PROGRESS;
    }

    // 报工满产且工序全完（或无工序）→ 进入待检；首检/过程检未关闭时不推进，并补齐终检单
    if (
      (allProcessesCompleted || (!hasProcesses && fullyReported)) &&
      (task.status === TASK_STATUS.IN_PROGRESS || apiStatus === TASK_STATUS.IN_PROGRESS)
    ) {
      const result = await promoteTaskToInspection(connection, task_id, {
        setCompletedQuantityToPlan: false,
        requireOpenInspectionClear: true,
      });
      if (result.promoted || result.status === 'inspection') {
        apiStatus = TASK_STATUS.INSPECTION;
        promotedToInspection = Boolean(result.promoted);
        await FinalInspectionService.ensureForTask(connection, task_id, {
          note: '报工满产推进待检自动创建终检单',
        });
      }
    }
  } catch (lifecycleError) {
    // 未关闭检验等：进度已写，状态保持，不阻断报工提交
    if (lifecycleError.code === 'OPEN_INSPECTIONS') {
      logger.warn(`任务 ${task_id} 报工后未推进状态: ${lifecycleError.message}`);
    } else if (/不允许从/.test(lifecycleError.message || '')) {
      logger.warn(`任务 ${task_id} 报工后状态转移被状态机拒绝: ${lifecycleError.message}`);
    } else {
      throw lifecycleError;
    }
  }

  return { totalReported, apiStatus, promotedToInspection };
}
