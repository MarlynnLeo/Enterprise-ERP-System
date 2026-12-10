/**
 * SchedulingService — schedule methods (mixin)
 */

const runtime = require('./runtime');
const ProductProcessTaskService = require('../ProductProcessTaskService');
const BusinessError = require('../../../utils/BusinessError');
const { pool, logger, DEFAULT_WORK_END, SCHEDULABLE_STATUSES } = runtime;

module.exports = {
  /**
   * 获取产品的标准工时总和（分钟/件）
   * @param {number} productId - 产品ID
   * @param {Object} [connection] - 可选数据库连接
   * @returns {Object} { totalMinutesPerUnit, processes: [{name, standardHours, sequence}] }
   */
  async getProductStandardHours(
    productId,
    connection = null,
    { templateId = null, taskId = null } = {}
  ) {
    const conn = connection || pool;
    let steps;
    let selectedId;
    if (taskId) {
      const [tasks] = await conn.query(
        'SELECT product_id, process_template_id FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
        [taskId]
      );
      if (!tasks.length || Number(tasks[0].product_id) !== Number(productId)) {
        throw new BusinessError('排程任务与产品不匹配', null, 'INVALID_SCHEDULE_TASK', 400);
      }
      selectedId = tasks[0].process_template_id;
      [steps] = await conn.query(
        "SELECT process_name AS name, sequence AS order_num, standard_hours FROM production_processes WHERE task_id = ? AND status <> 'cancelled' ORDER BY sequence, id",
        [taskId]
      );
    } else {
      const route = await ProductProcessTaskService.resolveDefinition(conn, productId, templateId);
      selectedId = route?.id || null;
      steps = route?.details || [];
    }
    const processes = steps.map((step) => ({
      name: step.name,
      standardHours: Number(step.standard_hours || 0) * 60,
      sequence: step.order_num,
    }));
    return {
      totalMinutesPerUnit: processes.reduce((sum, step) => sum + step.standardHours, 0),
      processes,
      templateId: selectedId,
    };
  },

  /**
   * 计算预计耗时和结束时间
   * @param {Object} params
   * @param {number} params.productId - 产品ID
   * @param {number} params.quantity - 生产数量
   * @param {string} params.startTime - 开始时间 'YYYY-MM-DD HH:mm'
   * @returns {Object} { totalMinutes, estimatedEndTime, processSchedule }
   */
  async calculateSchedule({
    productId,
    quantity,
    startTime,
    processTemplateId = null,
    taskId = null,
  }) {
    const startDate = this._parseScheduleDateTime(startTime);
    if (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0)
      throw new BusinessError('生产数量必须大于0', null, 'INVALID_SCHEDULE_QUANTITY', 400);
    if (!startDate) {
      const error = new Error('Invalid startTime');
      error.statusCode = 400;
      throw error;
    }

    const { totalMinutesPerUnit, processes, templateId } = await this.getProductStandardHours(
      productId,
      null,
      { templateId: processTemplateId, taskId }
    );

    if (totalMinutesPerUnit === 0) {
      return {
        totalMinutes: 0,
        estimatedEndTime: startTime,
        processSchedule: [],
        templateId: null,
        warning: '该产品未配置工序标准工时，无法自动排程',
      };
    }

    const calendar = await this.getDefaultCalendar();
    const overridesMap = await this.getOverridesMap(startTime);
    // Preview and persistence share the same rounding and work calendar.
    const { totalMinutes, estimatedEnd, schedule } = this._buildProcessSchedule(
      processes.map((process) => ({ ...process, standard_hours: process.standardHours / 60 })),
      startDate,
      Number(quantity),
      calendar,
      overridesMap
    );
    const processSchedule = schedule.map((item, index) => ({
      name: processes[index].name,
      sequence: processes[index].sequence,
      standardHours: processes[index].standardHours,
      totalMinutes: item.totalMinutes,
      plannedStartTime: item.plannedStartTime,
      plannedEndTime: item.plannedEndTime,
    }));

    return {
      totalMinutes,
      totalHours: (totalMinutes / 60).toFixed(1),
      estimatedEndTime: estimatedEnd,
      processSchedule,
      templateId,
    };
  },

  /**
   * 检测时间冲突
   * @param {Object} params
   * @param {string} params.manager - 生产组
   * @param {string} params.startTime - 开始时间
   * @param {string} params.endTime - 结束时间
   * @param {number} [params.excludeTaskId] - 排除的任务ID（编辑时排除自身）
   * @returns {Object} { hasConflict, conflicts: [] }
   */
  async checkConflicts(
    { manager, startTime, endTime, excludeTaskId = null, ignoreTaskIds = [] },
    connection = null,
    scope = { join: '', where: '', params: [] }
  ) {
    if (!manager || !startTime || !endTime) {
      return { hasConflict: false, conflicts: [] };
    }
    const conn = connection || pool;

    // 查询同一生产组中活跃且有时间交叉的任务
    // 使用 actual_start_time 或 start_date 作为任务开始时间
    // 使用工序的 planned_end_time 或 expected_end_date 作为任务结束时间
    let query = `
        SELECT
          t.id, t.code, t.quantity, t.manager, t.status,
          t.start_date, t.expected_end_date,
          t.actual_start_time,
          m.name as product_name,
          MIN(p.planned_start_time) as task_start,
          MAX(p.planned_end_time) as task_end
        FROM production_tasks t
        LEFT JOIN materials m ON t.product_id = m.id
        LEFT JOIN production_processes p ON p.task_id = t.id
        ${scope.join}
        WHERE t.manager = ?
          AND t.status NOT IN ('completed', 'cancelled')
          AND t.deleted_at IS NULL
      `;
    const params = [manager];

    if (excludeTaskId) {
      query += ' AND t.id != ?';
      params.push(excludeTaskId);
    }
    const ignoredIds = (Array.isArray(ignoreTaskIds) ? ignoreTaskIds : [])
      .map((id) => Number(id))
      .filter((id) => Number.isInteger(id) && id > 0 && id !== Number(excludeTaskId));
    if (ignoredIds.length > 0) {
      query += ` AND t.id NOT IN (${ignoredIds.map(() => '?').join(',')})`;
      params.push(...ignoredIds);
    }

    query += `${scope.where} GROUP BY t.id`;
    params.push(...scope.params);
    if (connection) query += ' FOR UPDATE';

    const [tasks] = await conn.query(query, params);

    const newStart = this._parseDateTimeMs(startTime);
    const newEnd = this._parseDateTimeMs(endTime);
    const conflicts = [];

    for (const task of tasks) {
      // 确定任务的实际时间范围
      const taskStart = task.task_start
        ? new Date(task.task_start).getTime()
        : task.actual_start_time
          ? new Date(task.actual_start_time).getTime()
          : task.start_date
            ? new Date(task.start_date).getTime()
            : null;

      const taskEnd = task.task_end
        ? new Date(task.task_end).getTime()
        : task.expected_end_date
          ? new Date(`${task.expected_end_date} ${DEFAULT_WORK_END}`).getTime()
          : null;

      if (!taskStart || !taskEnd) continue;

      // 检测时间交叉：A开始 < B结束 && A结束 > B开始
      if (newStart < taskEnd && newEnd > taskStart) {
        const overlapStart = Math.max(newStart, taskStart);
        const overlapEnd = Math.min(newEnd, taskEnd);
        const overlapMinutes = Math.round((overlapEnd - overlapStart) / 60000);

        conflicts.push({
          taskId: task.id,
          taskCode: task.code,
          productName: task.product_name,
          quantity: task.quantity,
          status: task.status,
          occupiedFrom: this._formatDateTime(new Date(taskStart)),
          occupiedTo: this._formatDateTime(new Date(taskEnd)),
          overlapMinutes,
          suggestedStart: this._formatDateTime(new Date(taskEnd)),
        });
      }
    }

    return {
      hasConflict: conflicts.length > 0,
      conflicts,
    };
  },

  async rescheduleTask(taskId, startTime, quantity, connection, options = {}) {
    const startDate = this._parseScheduleDateTime(startTime);
    if (!startDate) {
      const error = new Error('Invalid startTime');
      error.statusCode = 400;
      throw error;
    }

    const [taskRows] = await connection.query(
      `SELECT t.id, t.code, t.product_id, t.quantity, t.manager, t.status, t.plan_id,
              m.code as product_code, m.name as product_name
         FROM production_tasks t
         LEFT JOIN materials m ON t.product_id = m.id
         WHERE t.id = ? AND t.deleted_at IS NULL
         FOR UPDATE`,
      [taskId]
    );
    if (taskRows.length === 0) {
      const error = new Error('生产任务不存在或已被删除');
      error.statusCode = 404;
      throw error;
    }

    const task = taskRows[0];
    await this._lockScheduleGroup(connection, task.manager);
    await this._assertTaskSchedulable(connection, task);

    let [processes] = await connection.query(
      `SELECT id, standard_hours, sequence FROM production_processes
         WHERE task_id = ? ORDER BY sequence, id FOR UPDATE`,
      [taskId]
    );
    const taskQuantity = Number(quantity ?? task.quantity) || 0;
    processes = await this._syncMissingProcessStandardHours(connection, task, processes, taskQuantity);
    if (processes.length === 0) return null;

    const calendar = await this.getDefaultCalendar(connection);
    const overridesMap = await this.getOverridesMap(startTime, undefined, connection);
    const { schedule, estimatedEnd } = this._buildProcessSchedule(
      processes,
      startDate,
      taskQuantity,
      calendar,
      overridesMap,
      { taskCode: task.code, productCode: task.product_code, productName: task.product_name }
    );

    if (options.checkConflicts !== false && task.manager && estimatedEnd) {
      const conflictResult = await this.checkConflicts(
        {
          manager: task.manager,
          startTime: this._formatDateTime(startDate),
          endTime: estimatedEnd,
          excludeTaskId: task.id,
        },
        connection
      );
      if (conflictResult.hasConflict) {
        const firstConflict = conflictResult.conflicts[0];
        const error = new Error(
          `任务 ${task.code} 与生产组 ${task.manager} 的既有排程 ${firstConflict.taskCode} 冲突，请调整开始时间或先处理冲突任务`
        );
        error.statusCode = 409;
        error.details = conflictResult.conflicts;
        throw error;
      }
    }

    await this._applyProcessSchedule(connection, taskId, schedule, estimatedEnd);
    logger.info(`[排程] 任务 ${taskId} 已重新排程，预计结束: ${estimatedEnd}`);
    return estimatedEnd;
  },

  /**
   * 批量排程 — 按指定顺序串行排程多个任务
   * @param {Object} params
   * @param {Array<number>} params.taskIds - 有序的任务ID列表
   * @param {string} params.startTime - 第一个任务的开始时间
   * @returns {Object} { scheduled: [{ taskId, code, productName, startTime, endTime, totalMinutes }] }
   */
  async batchSchedule({ taskIds, groups, startTime }, options = {}) {
    if (Array.isArray(groups) && groups.length > 0) {
      return this.batchScheduleGroups({ groups, startTime }, options);
    }

    if (!taskIds || taskIds.length === 0) {
      return { scheduled: [] };
    }

    const normalizedTaskIds = this._normalizeTaskIds(taskIds);
    if (normalizedTaskIds.length === 0) {
      return { scheduled: [] };
    }

    return this.batchScheduleGroups(
      {
        groups: [{ name: 'default', taskIds: normalizedTaskIds }],
        startTime,
      },
      options
    );
  },

  /**
   * 从指定时间推进 N 个工作分钟（跳过午休、下班时间、周末）
   * @param {Date} start - 起始时间
   * @param {number} minutes - 需要推进的工作分钟数
   * @param {Object} calendar - 班次配置
   * @returns {Date} 结束时间
   */
  async batchScheduleGroups({ groups, startTime }, options = {}) {
    const normalizedGroups = this._normalizeBatchScheduleGroups(groups);
    if (normalizedGroups.length === 0) {
      return { scheduled: [], groups: [] };
    }

    if (!this._parseScheduleDateTime(startTime)) {
      const error = new Error('Invalid startTime');
      error.statusCode = 400;
      throw error;
    }

    const connection = await pool.getConnection();
    const scheduled = [];
    const groupResults = [];

    try {
      await connection.beginTransaction();
      const calendar = await this.getDefaultCalendar(connection);
      const overridesMap = await this.getOverridesMap(startTime, undefined, connection);

      for (const group of normalizedGroups) {
        const groupScheduled = await this._scheduleTaskSequence({
          connection,
          calendar,
          overridesMap,
          taskIds: group.taskIds,
          startTime,
          groupName: group.name,
          assertTaskAccess: options.assertTaskAccess,
        });

        groupResults.push({
          name: group.name,
          taskIds: group.taskIds,
          scheduled: groupScheduled,
        });
        scheduled.push(...groupScheduled);
      }

      await this._syncScheduledPlanDates(
        connection,
        scheduled.map((item) => item.taskId)
      );

      await connection.commit();
      logger.info(`[批量排程] 已排程 ${scheduled.length} 个任务，生产组 ${groupResults.length} 个`);

      return { scheduled, groups: groupResults };
    } catch (error) {
      await connection.rollback();
      logger.error('[批量排程] 失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  _normalizeBatchScheduleGroups(groups) {
    if (!Array.isArray(groups)) {
      throw new BusinessError('groups 必须为数组', null, 'VALIDATION_ERROR', 400);
    }
    const grouped = new Map();
    const seenTaskIds = new Set();

    for (const [index, group] of groups.entries()) {
      if (
        !group ||
        typeof group !== 'object' ||
        !Array.isArray(group.taskIds) ||
        (group.name !== undefined && typeof group.name !== 'string')
      ) {
        throw new BusinessError(
          '每个排程分组必须包含有效的名称及 taskIds 数组',
          null,
          'VALIDATION_ERROR',
          400
        );
      }
      const name = String(group?.name || `group_${index + 1}`);
      const taskIds = this._normalizeTaskIds(group.taskIds);

      if (taskIds.length === 0) continue;
      if (!grouped.has(name)) grouped.set(name, []);

      for (const taskId of taskIds) {
        if (seenTaskIds.has(taskId)) {
          const error = new Error('同一生产任务不能出现在多个排程分组中');
          error.statusCode = 400;
          throw error;
        }
        seenTaskIds.add(taskId);
        grouped.get(name).push(taskId);
      }
    }

    return Array.from(grouped.entries()).map(([name, taskIds]) => ({ name, taskIds }));
  },

  async _scheduleTaskSequence({
    connection,
    calendar,
    overridesMap = new Map(),
    taskIds,
    startTime,
    groupName,
    assertTaskAccess,
  }) {
    const scheduled = [];
    const lockedGroups = new Set();
    let cursor = this._parseScheduleDateTime(startTime);

    for (const taskId of taskIds) {
      const [taskRows] = await connection.query(
        `SELECT t.id, t.code, t.product_id, t.quantity, t.manager, t.status, t.plan_id,
                  m.code as product_code, m.name as product_name,
                  pp.delivery_date
           FROM production_tasks t
           LEFT JOIN materials m ON t.product_id = m.id
           LEFT JOIN production_plans pp ON t.plan_id = pp.id
           WHERE t.id = ? AND t.deleted_at IS NULL
           FOR UPDATE`,
        [taskId]
      );

      if (taskRows.length === 0) {
        const error = new Error('生产任务不存在或已被删除');
        error.statusCode = 404;
        throw error;
      }

      const task = taskRows[0];
      if (assertTaskAccess) await assertTaskAccess(connection, task.id);
      if (!lockedGroups.has(task.manager)) {
        await this._lockScheduleGroup(connection, task.manager);
        lockedGroups.add(task.manager);
      }
      await this._assertTaskSchedulable(connection, task);
      const quantity = parseFloat(task.quantity) || 0;
      let [processes] = await connection.query(
        `SELECT id, standard_hours, sequence FROM production_processes
           WHERE task_id = ? ORDER BY sequence, id FOR UPDATE`,
        [taskId]
      );
      processes = await this._syncMissingProcessStandardHours(connection, task, processes, quantity);
      const taskStart = new Date(cursor);
      const {
        schedule,
        estimatedEnd: endStr,
        totalMinutes,
      } = this._buildProcessSchedule(processes, taskStart, quantity, calendar, overridesMap, {
        taskCode: task.code,
        productCode: task.product_code,
        productName: task.product_name,
      });
      const taskEnd = this._parseScheduleDateTime(endStr);
      const startStr = schedule[0].plannedStartTime;
      const manager = task.manager || groupName;

      const conflictResult = await this.checkConflicts(
        {
          manager,
          startTime: startStr,
          endTime: endStr,
          excludeTaskId: task.id,
          ignoreTaskIds: taskIds,
        },
        connection
      );
      if (conflictResult.hasConflict) {
        const firstConflict = conflictResult.conflicts[0];
        const error = new Error(
          `任务 ${task.code} 与 ${manager} 的既有排程 ${firstConflict.taskCode} 冲突，请调整起始时间或先处理冲突任务`
        );
        error.statusCode = 409;
        error.details = conflictResult.conflicts;
        throw error;
      }

      await this._applyProcessSchedule(connection, taskId, schedule, endStr);
      await connection.query(
        `UPDATE production_tasks
           SET start_date = ?
           WHERE id = ? AND deleted_at IS NULL`,
        [startStr.split(' ')[0], taskId]
      );

      let deliveryStatus = null;
      let overdueDays = 0;
      const deliveryDate = task.delivery_date ? new Date(task.delivery_date) : null;
      if (deliveryDate) {
        const endDate = new Date(endStr.split(' ')[0]);
        const diffMs = deliveryDate - endDate;
        overdueDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
        deliveryStatus = overdueDays >= 0 ? 'ok' : 'overdue';
      }

      scheduled.push({
        taskId: task.id,
        code: task.code,
        productName: task.product_name,
        manager,
        groupName,
        quantity: task.quantity,
        totalMinutes,
        totalHours: (totalMinutes / 60).toFixed(1),
        startTime: startStr,
        endTime: endStr,
        hasStandardHours: true,
        warning: null,
        deliveryDate: task.delivery_date ? this._formatDateTime(deliveryDate).split(' ')[0] : null,
        deliveryStatus,
        overdueDays: deliveryStatus === 'overdue' ? Math.abs(overdueDays) : 0,
      });

      cursor = new Date(taskEnd);
    }

    return scheduled;
  },

  async _assertTaskSchedulable(connection, task) {
    if (!SCHEDULABLE_STATUSES.has(task.status)) {
      const error = new Error(
        `任务 ${task.code} 当前状态为 ${task.status}，只能对未开工、未报工、未检验的任务排程`
      );
      error.statusCode = 400;
      throw error;
    }

    const [reports] = await connection.query(
      'SELECT id FROM production_reports WHERE task_id = ? FOR UPDATE',
      [task.id]
    );
    const [inspections] = await connection.query(
      `SELECT id FROM quality_inspections WHERE task_id = ?
         AND inspection_type IN ('first_article', 'process', 'final')
         AND deleted_at IS NULL AND (status IS NULL OR status <> 'cancelled') FOR UPDATE`,
      [task.id]
    );
    const usage = {
      report_count: reports.length,
      inspection_count: inspections.length,
    };
    if (
      Number(usage.report_count || 0) > 0 ||
      Number(usage.inspection_count || 0) > 0
    ) {
      logger.warn('[排程] 任务存在报工或检验单据，阻止重新排程', {
        taskId: task.id,
        taskCode: task.code,
        reportCount: Number(usage.report_count || 0),
        inspectionCount: Number(usage.inspection_count || 0),
      });
      const error = new Error(
        `任务 ${task.code} 已有关联报工或检验单据，不能重新排程；请先走撤销/关闭流程`
      );
      error.statusCode = 400;
      error.details = {
        taskId: task.id,
        reportCount: Number(usage.report_count || 0),
        inspectionCount: Number(usage.inspection_count || 0),
      };
      throw error;
    }
  },

  async _lockScheduleGroup(connection, manager) {
    if (!manager) return;
    // Lock the shared production resource as well as the selected task. Two
    // transactions scheduling different tasks in one group must serialize.
    await connection.query(
      `SELECT id FROM production_tasks WHERE manager = ? AND deleted_at IS NULL
         AND status NOT IN ('completed', 'cancelled') ORDER BY id FOR UPDATE`,
      [manager]
    );
  },

  async _syncScheduledPlanDates(connection, scheduledTaskIds) {
    const taskIds = this._normalizeTaskIds(scheduledTaskIds);
    if (taskIds.length === 0) return;

    const [planRows] = await connection.query(
      `SELECT DISTINCT plan_id
         FROM production_tasks
         WHERE id IN (${taskIds.map(() => '?').join(',')}) AND plan_id IS NOT NULL FOR UPDATE`,
      taskIds
    );

    for (const { plan_id: planId } of planRows) {
      await connection.query(
        'SELECT id FROM production_plans WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [planId]
      );
      const [timeRange] = await connection.query(
        `SELECT MIN(start_date) as earliest_start, MAX(expected_end_date) as latest_end
           FROM production_tasks
           WHERE plan_id = ? AND start_date IS NOT NULL AND deleted_at IS NULL
             AND status NOT IN ('cancelled') FOR UPDATE`,
        [planId]
      );

      if (timeRange[0]?.earliest_start) {
        await connection.query(
          `UPDATE production_plans SET start_date = ?, end_date = ? WHERE id = ? AND deleted_at IS NULL`,
          [timeRange[0].earliest_start, timeRange[0].latest_end, planId]
        );
        logger.info(
          `[排程反写] 计划 ${planId} 时间已更新: ${timeRange[0].earliest_start} ~ ${timeRange[0].latest_end}`
        );
      }
    }
  },

  async _syncMissingProcessStandardHours(connection, task, processes, quantity) {
    const hasValidHours =
      Array.isArray(processes) &&
      processes.some((proc) => Number.isFinite(Number(proc.standard_hours)) && Number(proc.standard_hours) > 0);
    if (hasValidHours || !task?.product_id) return processes;
    if (
      typeof ProductProcessTaskService?.resolveDefinition !== 'function' ||
      typeof ProductProcessTaskService?.insertProcesses !== 'function'
    ) {
      return processes;
    }

    const [taskMetaRows] = await connection.query(
      'SELECT process_template_id FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [task.id]
    );
    if (!taskMetaRows.length || taskMetaRows[0].process_template_id) return processes;

    const [detailRows] = await connection.query(
      `SELECT id, template_detail_id, status, actual_start_time, standard_hours
         FROM production_processes
         WHERE task_id = ? ORDER BY sequence, id FOR UPDATE`,
      [task.id]
    );
    const isPlaceholderOnly = detailRows.every(
      (row) =>
        !row.template_detail_id &&
        (!row.status || row.status === 'pending') &&
        !row.actual_start_time &&
        !(Number(row.standard_hours) > 0)
    );
    if (!isPlaceholderOnly) return processes;

    const route = await ProductProcessTaskService.resolveDefinition(connection, task.product_id, null);
    const routeHasValidHours =
      Array.isArray(route?.details) &&
      route.details.some(
        (step) => Number.isFinite(Number(step.standard_hours)) && Number(step.standard_hours) > 0
      );
    if (!routeHasValidHours) return processes;

    await connection.query('DELETE FROM production_processes WHERE task_id = ?', [task.id]);
    await ProductProcessTaskService.insertProcesses(connection, task.id, quantity, route.details);
    await connection.query(
      `UPDATE production_tasks
          SET process_template_id = ?, process_template_version = ?, process_snapshot_at = NOW()
        WHERE id = ? AND deleted_at IS NULL`,
      [route.id, route.version || null, task.id]
    );
    logger.info('[排程] 自动补同步未开工0工时任务工艺路线', {
      taskId: task.id,
      taskCode: task.code,
      productId: task.product_id,
      templateId: route.id,
      version: route.version || null,
    });

    const [refreshed] = await connection.query(
      `SELECT id, standard_hours, sequence FROM production_processes
         WHERE task_id = ? ORDER BY sequence, id FOR UPDATE`,
      [task.id]
    );
    return refreshed;
  },

  _buildProcessSchedule(processes, startDate, quantity, calendar, overridesMap, context = {}) {
    if (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0) {
      throw new BusinessError('生产数量必须大于0', null, 'INVALID_SCHEDULE_QUANTITY', 400);
    }
    const processMinutes = processes.map((process) => {
      const hours = Number(process.standard_hours);
      return Number.isFinite(hours) && hours >= 0 ? Math.ceil(hours * 60 * Number(quantity)) : NaN;
    });
    const totalMinutes = processMinutes.reduce((sum, minutes) => sum + minutes, 0);
    if (!Number.isFinite(totalMinutes) || totalMinutes <= 0) {
      const productLabel = [context.productCode, context.productName].filter(Boolean).join(' ');
      const message = context.taskCode
        ? productLabel
          ? `任务 ${context.taskCode}（产品 ${productLabel}）缺少有效工序标准工时，请先在【基础数据 → 产品工艺路线】维护后再排程`
          : `任务 ${context.taskCode} 缺少有效工序标准工时，请先在【基础数据 → 产品工艺路线】维护后再排程`
        : '缺少有效工序标准工时，无法自动排程';
      throw new BusinessError(
        message,
        null,
        'INVALID_SCHEDULE_STANDARD_HOURS',
        400
      );
    }
    let cursor = this._nextWorkStart(startDate, calendar, overridesMap);
    const schedule = [];

    for (const [index, proc] of processes.entries()) {
      const minutes = processMinutes[index];
      if (minutes > 0) cursor = this._nextWorkStart(cursor, calendar, overridesMap);
      const procStart = new Date(cursor);
      const procEnd = this._advanceWorkMinutes(new Date(cursor), minutes, calendar, overridesMap);
      schedule.push({
        processId: proc.id,
        plannedStartTime: this._formatDateTime(procStart),
        plannedEndTime: this._formatDateTime(procEnd),
        totalMinutes: minutes,
      });
      cursor = new Date(procEnd);
    }

    if (
      this._formatDateOnly(cursor) >
      this._formatDateOnly(this._addDays(startDate, runtime.MAX_SCHEDULE_LOOKAHEAD_DAYS))
    ) {
      throw new BusinessError(
        '所需工时超出两年排程范围，请调整生产数量或工时配置',
        null,
        'SCHEDULE_HORIZON_EXCEEDED',
        400
      );
    }

    return {
      schedule,
      estimatedEnd: this._formatDateTime(cursor),
      totalMinutes,
    };
  },

  async _applyProcessSchedule(connection, taskId, schedule, estimatedEnd) {
    for (const item of schedule) {
      await connection.query(
        `UPDATE production_processes
           SET planned_start_time = ?, planned_end_time = ?
           WHERE id = ?`,
        [item.plannedStartTime, item.plannedEndTime, item.processId]
      );
    }

    await connection.query(
      'UPDATE production_tasks SET expected_end_date = ? WHERE id = ? AND deleted_at IS NULL',
      [estimatedEnd ? estimatedEnd.split(' ')[0] : null, taskId]
    );
  },
};
