/**
 * SchedulingService — calendar methods (mixin)
 */

const runtime = require('./runtime');
const BusinessError = require('../../../utils/BusinessError');
const {
  pool,
  MAX_SCHEDULE_LOOKAHEAD_DAYS,
  DEFAULT_CALENDAR_IMPACT_DAYS,
  DEFAULT_WORK_START,
  DEFAULT_WORK_END,
  SCHEDULABLE_STATUSES,
} = runtime;

module.exports = {
  /**
   * 获取默认班次配置
   * @returns {Object} { work_start, work_end, break_start, break_end, exclude_weekends }
   */
  async getDefaultCalendar(connection = null) {
    const conn = connection || pool;
    const [rows] = await conn.query(
      'SELECT id, name, work_start, work_end, break_start, break_end, dinner_start, dinner_end, exclude_weekends, is_default, created_at, updated_at FROM production_calendar WHERE is_default = 1 LIMIT 1'
    );
    if (rows.length === 0) {
      // 兜底默认值
      return {
        work_start: '08:00:00',
        work_end: '17:30:00',
        break_start: '12:00:00',
        break_end: '13:00:00',
        dinner_start: null,
        dinner_end: null,
        exclude_weekends: 1,
      };
    }
    return rows[0];
  },

  async resolveStartTime(startDateValue, connection = null) {
    if (!startDateValue) return null;
    if (startDateValue instanceof Date) {
      return this._formatDateTime(startDateValue);
    }

    const text = String(startDateValue).trim();
    if (!text) return null;
    if (text.includes(' ') || text.includes('T')) return text;

    const calendar = await this.getDefaultCalendar(connection);
    return `${text} ${this._normalizeSqlTime(calendar.work_start, DEFAULT_WORK_START)}`;
  },

  /**
   * 预加载指定日期范围的日历覆盖数据
   * @param {Date|string} startDate - 起始日期
   * @param {number} [days=730] - 加载天数
   * @returns {Map<string, Object>} dateStr => override row
   */
  async getOverridesMap(startDate, days = MAX_SCHEDULE_LOOKAHEAD_DAYS, connection = pool) {
    const start = this._parseScheduleDateTime(startDate);
    if (!start) {
      const error = new Error('Invalid startDate');
      error.statusCode = 400;
      throw error;
    }
    const end = new Date(start);
    end.setDate(end.getDate() + days);

    const startStr = this._formatDateOnly(start);
    const endStr = this._formatDateOnly(end);

    const [rows] = await connection.query(
      `SELECT DATE_FORMAT(calendar_date, '%Y-%m-%d') AS calendar_date, is_workday, work_start, work_end, break_start, break_end, dinner_start, dinner_end, label
         FROM production_calendar_overrides
         WHERE calendar_date BETWEEN ? AND ?`,
      [startStr, endStr]
    );

    const map = new Map();
    for (const row of rows) {
      const dateKey = String(row.calendar_date).substring(0, 10);
      map.set(dateKey, row);
    }
    return map;
  },

  async analyzeCalendarImpact(
    criteria = {},
    connection = null,
    scope = { join: '', where: '', params: [] }
  ) {
    const conn = connection || pool;
    const range = this._normalizeCalendarImpactCriteria(criteria);
    const calendar = await this.getDefaultCalendar(conn);

    const [rows] = await conn.query(
      `
        SELECT
          t.id,
          t.code,
          t.quantity,
          t.manager,
          t.status,
          DATE_FORMAT(t.start_date, '%Y-%m-%d') AS start_date,
          DATE_FORMAT(t.expected_end_date, '%Y-%m-%d') AS expected_end_date,
          DATE_FORMAT(t.actual_start_time, '%Y-%m-%d %H:%i:%s') AS actual_start_time,
          m.name AS product_name,
          pp.code AS plan_code,
          pp.name AS plan_name,
          DATE_FORMAT(pp.delivery_date, '%Y-%m-%d') AS delivery_date,
          DATE_FORMAT(MIN(p.planned_start_time), '%Y-%m-%d %H:%i:%s') AS planned_start,
          DATE_FORMAT(MAX(p.planned_end_time), '%Y-%m-%d %H:%i:%s') AS planned_end,
          COUNT(p.id) AS process_count,
          (SELECT COUNT(*)
             FROM inventory_outbound o
            WHERE o.status NOT IN ('cancelled', 'reversed')
              AND o.deleted_at IS NULL
              AND (
                o.production_task_id = t.id
                OR (o.reference_type = 'production_task' AND o.reference_id = t.id)
                OR (
                  o.reference_type = 'batch_production_tasks'
                  AND o.source_task_ids IS NOT NULL
                  AND JSON_CONTAINS(o.source_task_ids, CAST(t.id AS JSON))
                )
              )) AS outbound_count,
          (SELECT COUNT(*) FROM production_reports pr WHERE pr.task_id = t.id) AS report_count,
          (SELECT COUNT(*)
             FROM quality_inspections qi
            WHERE qi.task_id = t.id
              AND qi.deleted_at IS NULL
              AND (qi.status IS NULL OR qi.status NOT IN ('cancelled'))) AS inspection_count
        FROM production_tasks t
        LEFT JOIN materials m ON t.product_id = m.id
        LEFT JOIN production_plans pp ON t.plan_id = pp.id
        LEFT JOIN production_processes p ON p.task_id = t.id
        ${scope.join}
        WHERE t.deleted_at IS NULL
          AND t.status NOT IN ('completed', 'cancelled')${scope.where}
        GROUP BY
          t.id, t.code, t.quantity, t.manager, t.status, t.start_date,
          t.expected_end_date, t.actual_start_time,
          m.name, pp.code, pp.name, pp.delivery_date
        HAVING (
            planned_start IS NOT NULL
            AND DATE(planned_start) <= ?
            AND DATE(COALESCE(planned_end, planned_start)) >= ?
          )
          OR (
            start_date IS NOT NULL
            AND start_date <= ?
            AND COALESCE(expected_end_date, start_date) >= ?
          )
        ORDER BY COALESCE(
          planned_start,
          DATE_FORMAT(t.actual_start_time, '%Y-%m-%d %H:%i:%s'),
          CONCAT(DATE_FORMAT(t.start_date, '%Y-%m-%d'), ' 00:00:00')
        ) ASC, t.id ASC
        `,
      [...scope.params, range.endDate, range.startDate, range.endDate, range.startDate]
    );

    const tasks = [];
    for (const row of rows) {
      const windowStart = this._getTaskScheduleStart(row, calendar);
      const windowEnd = this._getTaskScheduleEnd(row, calendar, windowStart);
      if (!windowStart || !windowEnd) continue;

      const windowStartDate = windowStart.slice(0, 10);
      const windowEndDate = windowEnd.slice(0, 10);
      const affectedDates =
        range.explicitDates.length > 0
          ? range.explicitDates.filter((date) => date >= windowStartDate && date <= windowEndDate)
          : [];
      if (range.explicitDates.length > 0 && affectedDates.length === 0) continue;

      const blockers = this._getScheduleBlockers(row);
      tasks.push({
        taskId: row.id,
        code: row.code,
        productName: row.product_name || '',
        planCode: row.plan_code || '',
        planName: row.plan_name || '',
        manager: row.manager || '未分配',
        status: row.status,
        quantity: Number(row.quantity || 0),
        processCount: Number(row.process_count || 0),
        plannedStart: windowStart,
        plannedEnd: windowEnd,
        startDate: row.start_date,
        expectedEndDate: row.expected_end_date,
        deliveryDate: row.delivery_date,
        affectedDates,
        reschedulable: blockers.length === 0,
        blockers,
      });
    }

    const reschedulableCount = tasks.filter((task) => task.reschedulable).length;
    return {
      criteria: {
        dates: range.explicitDates,
        startDate: range.startDate,
        endDate: range.endDate,
      },
      summary: {
        total: tasks.length,
        reschedulable: reschedulableCount,
        blocked: tasks.length - reschedulableCount,
      },
      tasks,
    };
  },

  async rescheduleCalendarImpact(criteria = {}, connection = null, options = {}) {
    const requestedTaskIds = this._normalizeTaskIds(criteria.taskIds);
    const shouldRelease = !connection;
    const conn = connection || (await pool.getConnection());
    const scheduled = [];
    const skipped = [];
    let analysis;
    const scope = options.scope || { join: '', where: '', params: [] };

    try {
      if (shouldRelease) await conn.beginTransaction();

      analysis = await this.analyzeCalendarImpact(criteria, conn, scope);
      const candidateIds =
        criteria.taskIds !== undefined
          ? requestedTaskIds
          : analysis.tasks.filter((task) => task.reschedulable).map((task) => Number(task.taskId));

      if (candidateIds.length === 0) {
        if (shouldRelease) await conn.commit();
        return { analysis, scheduled, skipped };
      }

      const placeholders = candidateIds.map(() => '?').join(',');
      const [taskRows] = await conn.query(
        `SELECT
             t.id, t.code, t.product_id, t.quantity, t.manager, t.status, t.plan_id,
             DATE_FORMAT(t.start_date, '%Y-%m-%d') AS start_date,
             m.name AS product_name
           FROM production_tasks t
           LEFT JOIN materials m ON t.product_id = m.id
           ${scope.join}
           WHERE t.id IN (${placeholders}) AND t.deleted_at IS NULL${scope.where}
           FOR UPDATE`,
        [...candidateIds, ...scope.params]
      );
      if (options.assertTaskAccess) {
        if (taskRows.length !== candidateIds.length) {
          const error = new Error('重排请求包含无权访问或不存在的生产任务');
          error.statusCode = 403;
          throw error;
        }
        for (const task of taskRows) await options.assertTaskAccess(conn, task.id);
      }

      for (const manager of [
        ...new Set(taskRows.map((task) => task.manager).filter(Boolean)),
      ].sort()) {
        await this._lockScheduleGroup(conn, manager);
      }
      const [processRows] = await conn.query(
        `SELECT
             id, task_id, standard_hours, sequence,
             DATE_FORMAT(planned_start_time, '%Y-%m-%d %H:%i:%s') AS planned_start_time
           FROM production_processes
           WHERE task_id IN (${placeholders})
           ORDER BY task_id, sequence, id FOR UPDATE`,
        candidateIds
      );
      const processesByTask = new Map();
      for (const process of processRows) {
        const id = Number(process.task_id);
        if (!processesByTask.has(id)) processesByTask.set(id, []);
        processesByTask.get(id).push(process);
      }
      const calendar = await this.getDefaultCalendar(conn);
      let candidates = [];
      for (const task of taskRows) {
        try {
          await this._assertTaskSchedulable(conn, task);
        } catch (error) {
          if (!BusinessError.is(error) || BusinessError.statusCodeOf(error) !== 400) throw error;
          skipped.push({ taskId: task.id, code: task.code, reason: error.message });
          continue;
        }
        const processes = processesByTask.get(Number(task.id)) || [];
        const plannedStart = processes
          .map((process) => process.planned_start_time)
          .filter(Boolean)
          .sort()[0];
        const currentStart = this._parseScheduleDateTime(
          this._getTaskScheduleStart({ ...task, planned_start: plannedStart }, calendar)
        );
        if (!processes.length || !currentStart) {
          skipped.push({
            taskId: task.id,
            code: task.code,
            reason: !processes.length ? '任务未配置工序' : '缺少有效排程开始时间',
          });
          continue;
        }
        candidates.push({ ...task, groupName: task.manager || '未分配', processes, currentStart });
      }

      // Plan before writing. A skipped task retains its original occupied window;
      // excluding it must trigger a new plan for every remaining candidate.
      let plans = [];
      while (candidates.length) {
        plans = [];
        const rejected = new Map();
        const tasksByGroup = new Map();
        for (const task of candidates) {
          if (!tasksByGroup.has(task.groupName)) tasksByGroup.set(task.groupName, []);
          tasksByGroup.get(task.groupName).push(task);
        }
        for (const groupTasks of tasksByGroup.values()) {
          groupTasks.sort((a, b) => a.currentStart - b.currentStart || Number(a.id) - Number(b.id));
          let cursor = null;
          for (const task of groupTasks) {
            if (!cursor || task.currentStart > cursor) cursor = new Date(task.currentStart);
            try {
              const overrides = await this.getOverridesMap(cursor, undefined, conn);
              const plan = this._buildProcessSchedule(
                task.processes,
                cursor,
                task.quantity,
                calendar,
                overrides
              );
              plans.push({
                task,
                ...plan,
                startTime: plan.schedule[0]?.plannedStartTime || this._formatDateTime(cursor),
              });
              cursor = this._parseScheduleDateTime(plan.estimatedEnd);
            } catch (error) {
              if (!BusinessError.is(error) || BusinessError.statusCodeOf(error) !== 400)
                throw error;
              rejected.set(task.id, error.message);
            }
          }
        }
        if (!rejected.size) {
          const ignoredIds = candidates.map((task) => Number(task.id));
          for (const plan of plans) {
            if (!plan.task.manager) continue;
            const conflicts = await this.checkConflicts(
              {
                manager: plan.task.manager,
                startTime: plan.startTime,
                endTime: plan.estimatedEnd,
                excludeTaskId: plan.task.id,
                ignoreTaskIds: ignoredIds,
              },
              conn
            );
            if (conflicts.hasConflict)
              rejected.set(
                plan.task.id,
                `与既有排程 ${conflicts.conflicts[0]?.taskCode || ''} 冲突`
              );
          }
        }
        if (!rejected.size) break;
        for (const task of candidates) {
          if (rejected.has(task.id))
            skipped.push({ taskId: task.id, code: task.code, reason: rejected.get(task.id) });
        }
        candidates = candidates.filter((task) => !rejected.has(task.id));
        plans = [];
      }

      for (const plan of plans) {
        await this._applyProcessSchedule(conn, plan.task.id, plan.schedule, plan.estimatedEnd);
        await conn.query(
          'UPDATE production_tasks SET start_date = ? WHERE id = ? AND deleted_at IS NULL',
          [plan.startTime.split(' ')[0], plan.task.id]
        );
        scheduled.push({
          taskId: plan.task.id,
          code: plan.task.code,
          productName: plan.task.product_name || '',
          manager: plan.task.groupName,
          startTime: plan.startTime,
          endTime: plan.estimatedEnd,
        });
      }

      await this._syncScheduledPlanDates(
        conn,
        scheduled.map((item) => item.taskId)
      );

      if (shouldRelease) await conn.commit();
      return { analysis, scheduled, skipped };
    } catch (error) {
      if (shouldRelease) await conn.rollback();
      throw error;
    } finally {
      if (shouldRelease) conn.release();
    }
  },

  _normalizeCalendarImpactCriteria(criteria = {}) {
    if (criteria.dates !== undefined && !Array.isArray(criteria.dates)) {
      throw new BusinessError('dates 必须为日期数组', null, 'VALIDATION_ERROR', 400);
    }
    const dates = (criteria.dates || []).map((date) =>
      typeof date === 'string' ? date.trim() : ''
    );
    if (
      dates.some((date) => !this._isValidDateOnlyString(date)) ||
      (criteria.startDate !== undefined && !this._isValidDateOnlyString(criteria.startDate)) ||
      (criteria.endDate !== undefined && !this._isValidDateOnlyString(criteria.endDate))
    ) {
      throw new BusinessError(
        '排程日期必须为有效的 YYYY-MM-DD 日期',
        null,
        'VALIDATION_ERROR',
        400
      );
    }
    const explicitDates = [...new Set(dates)].sort();

    let startDate = this._isValidDateOnlyString(criteria.startDate) ? criteria.startDate : null;
    let endDate = this._isValidDateOnlyString(criteria.endDate) ? criteria.endDate : null;

    if (explicitDates.length > 0) {
      startDate = startDate || explicitDates[0];
      endDate = endDate || explicitDates[explicitDates.length - 1];
    }

    if (!startDate || !endDate) {
      const today = new Date();
      startDate = startDate || this._formatDateOnly(today);
      endDate = endDate || this._formatDateOnly(this._addDays(today, DEFAULT_CALENDAR_IMPACT_DAYS));
    }

    if (startDate > endDate) {
      const error = new Error('Invalid calendar impact date range');
      error.statusCode = 400;
      throw error;
    }

    return { explicitDates, startDate, endDate };
  },

  _getTaskScheduleStart(row, calendar) {
    return (
      row.planned_start ||
      row.actual_start_time ||
      (row.start_date
        ? `${row.start_date} ${this._normalizeSqlTime(calendar.work_start, DEFAULT_WORK_START)}`
        : null)
    );
  },

  _getTaskScheduleEnd(row, calendar, startTime = null) {
    return (
      row.planned_end ||
      (row.expected_end_date
        ? `${row.expected_end_date} ${this._normalizeSqlTime(calendar.work_end, DEFAULT_WORK_END)}`
        : null) ||
      (row.start_date
        ? `${row.start_date} ${this._normalizeSqlTime(calendar.work_end, DEFAULT_WORK_END)}`
        : null) ||
      startTime
    );
  },

  _getScheduleBlockers(row) {
    const blockers = [];
    if (!SCHEDULABLE_STATUSES.has(row.status)) {
      blockers.push(`状态为 ${row.status}`);
    }
    if (Number(row.outbound_count || 0) > 0) blockers.push('已有发料单');
    if (Number(row.report_count || 0) > 0) blockers.push('已有报工记录');
    if (Number(row.inspection_count || 0) > 0) blockers.push('已有检验单');
    return blockers;
  },
};
