/**
 * dashboardController.js
 * @description 生产仪表盘数据控制器
 * @date 2025-10-16
 * @version 1.0.0
 */

const { logger } = require('../../../utils/logger');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { pool } = require('../../../config/db');
const { handleError } = require('./shared/errorHandler');
const { PRODUCTION_STATUS_KEYS } = require('../../../constants/systemConstants');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const appCache = require('../../../utils/appCache');
const { currentDateString, toLocalDateString } = require('../../../utils/dateUtils');

/**
 * 获取仪表盘统计数据
 */
exports.getDashboardStatistics = async (req, res) => {
  try {
    const cacheKey = `dashboard:prod_stats:v2:${req.user?.id || 'anon'}:${appCache.getRequestDataYear(req)}:${req.query?.startDate || ''}:${req.query?.endDate || ''}`;
    const cached = await appCache.get(cacheKey);
    if (cached) {
      return ResponseHandler.success(res, cached);
    }
    const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
    const today = currentDateString();
    const planDateRange = buildDateRangeSql(
      'pp.created_at',
      req.query?.startDate,
      req.query?.endDate,
      { isDateTime: true }
    );
    const taskDateRange = buildDateRangeSql(
      'pt.created_at',
      req.query?.startDate,
      req.query?.endDate,
      { isDateTime: true }
    );
    const reportDateRange = buildDateRangeSql(
      'pr.created_at',
      req.query?.startDate,
      req.query?.endDate,
      { isDateTime: true }
    );
    const planScope = await ScopeGuard.applyListScope(req, 'production_plan', {
      tableAlias: 'pp',
      ownerAlias: 'production_dashboard_plan_owner_scope',
    });
    const taskScope = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_dashboard_task_owner_scope',
      accessMode: 'read',
    });

    // 生产计划统计
    const [planRows] = await pool.query(
      `
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN pp.status = '${PRODUCTION_STATUS_KEYS.COMPLETED}' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN pp.status = '${PRODUCTION_STATUS_KEYS.IN_PROGRESS}' THEN 1 ELSE 0 END) as in_progress,
        SUM(CASE WHEN pp.status NOT IN ('${PRODUCTION_STATUS_KEYS.COMPLETED}', '${PRODUCTION_STATUS_KEYS.CANCELLED}') THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN pp.status = '${PRODUCTION_STATUS_KEYS.DRAFT}' THEN 1 ELSE 0 END) as draft
      FROM production_plans pp
      ${planScope.join || ''}
      WHERE pp.deleted_at IS NULL AND (pp.code IS NULL OR pp.code NOT LIKE 'NG-%')${planScope.where || ''}${planDateRange.sql}
    `,
      [...(planScope.params || []), ...planDateRange.params]
    );

    // 生产任务统计
    const [taskRows] = await pool.query(
      `
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN pt.status = '${PRODUCTION_STATUS_KEYS.COMPLETED}' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN pt.status = '${PRODUCTION_STATUS_KEYS.IN_PROGRESS}' THEN 1 ELSE 0 END) as in_progress,
        SUM(CASE WHEN pt.status = '${PRODUCTION_STATUS_KEYS.PENDING}' THEN 1 ELSE 0 END) as pending
      FROM production_tasks pt
      ${taskScope.join}
      WHERE pt.deleted_at IS NULL${taskScope.where}${taskDateRange.sql}
    `,
      [...taskScope.params, ...taskDateRange.params]
    );

    const nowDate = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const tomorrow = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate() + 1
    );
    const tomorrowStr = `${tomorrow.getFullYear()}-${pad2(tomorrow.getMonth() + 1)}-${pad2(tomorrow.getDate())}`;
    const monthStartStr = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-01`;
    const nextMonthDate = new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 1);
    const nextMonthStartStr = `${nextMonthDate.getFullYear()}-${pad2(nextMonthDate.getMonth() + 1)}-01`;

    // 并行执行工序、报工与今日产量查询，且均使用左闭右开时间范围以命中索引
    const [[processRows], [reportRows], [productionRows]] = await Promise.all([
      pool.query(
        `
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN pp.status = '${PRODUCTION_STATUS_KEYS.COMPLETED}' THEN 1 ELSE 0 END) as completed
        FROM production_processes pp
        JOIN production_tasks pt ON pp.task_id = pt.id AND pt.deleted_at IS NULL
        ${taskScope.join}
        WHERE pp.created_at >= ? AND pp.created_at < ?${taskScope.where}
      `,
        [monthStartStr, nextMonthStartStr, ...taskScope.params]
      ),
      pool.query(
        `
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN pr.report_time >= ? AND pr.report_time < ? THEN 1 ELSE 0 END) as today
        FROM production_reports pr
        JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
        ${taskScope.join}
        WHERE 1 = 1${taskScope.where}${reportDateRange.sql}
      `,
        [today, tomorrowStr, ...taskScope.params, ...reportDateRange.params]
      ),
      pool.query(
        `
        SELECT
          COALESCE(SUM(pr.completed_quantity), 0) as total_quantity,
          COALESCE(SUM(pr.qualified_quantity), 0) as qualified_quantity,
          COALESCE(SUM(pr.defective_quantity), 0) as defective_quantity
        FROM production_reports pr
        JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
        ${taskScope.join}
        WHERE pr.report_time >= ? AND pr.report_time < ?${taskScope.where}
      `,
        [today, tomorrowStr, ...taskScope.params]
      ),
    ]);

    const plans = planRows[0] || { total: 0, completed: 0, in_progress: 0, pending: 0, draft: 0 };
    const tasks = taskRows[0] || { total: 0, completed: 0, in_progress: 0, pending: 0 };
    const processData = processRows[0] || { total: 0, completed: 0 };
    const reportData = reportRows[0] || { total: 0, today: 0 };
    const production = productionRows[0] || {
      total_quantity: 0,
      qualified_quantity: 0,
      defective_quantity: 0,
    };

    const qualityRate =
      production.total_quantity > 0
        ? parseFloat(((production.qualified_quantity / production.total_quantity) * 100).toFixed(2))
        : 0;

    // 工序完成率
    const processRate =
      processData.total > 0
        ? `${((processData.completed / processData.total) * 100).toFixed(1)}%`
        : '0%';

    const payload = {
      plans: {
        total: parseInt(plans.total) || 0,
        pending: parseInt(plans.pending) || 0,
        completed: parseInt(plans.completed) || 0,
        in_progress: parseInt(plans.in_progress) || 0,
      },
      tasks: {
        total: parseInt(tasks.total) || 0,
        inProgress: parseInt(tasks.in_progress) || 0,
        completed: parseInt(tasks.completed) || 0,
        pending: parseInt(tasks.pending) || 0,
      },
      processes: {
        completed: parseInt(processData.completed) || 0,
        total: parseInt(processData.total) || 0,
        rate: processRate,
      },
      reports: {
        total: parseInt(reportData.total) || 0,
        today: parseInt(reportData.today) || 0,
      },
      production: {
        ...production,
        quality_rate: qualityRate,
      },
      date: today,
    };
    await appCache.set(cacheKey, payload, 30);
    ResponseHandler.success(res, payload);
  } catch (error) {
    logger.error('获取仪表盘统计数据失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取生产趋势数据
 */
exports.getDashboardTrends = async (req, res) => {
  try {
    // 支持三种模式：
    // A) 日级范围：提供 startDate/endDate（或days）时返回按日补零数组
    // B) 月级趋势：默认（或 granularity=month）返回近12个月聚合，结构为 { months, plannedData, completedData }
    // C) 当月趋势：granularity=day 返回当月每天的数据
    const { startDate, endDate, granularity } = req.query;
    const { days = 7 } = req.query;
    const planScope = await ScopeGuard.applyListScope(req, 'production_plan', {
      tableAlias: 'pp',
      ownerAlias: 'production_dashboard_trend_plan_owner_scope',
    });
    const taskScope = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_dashboard_trend_task_owner_scope',
      accessMode: 'read',
    });

    logger.info('[生产趋势] 请求参数:', { startDate, endDate, granularity, days });

    // 如果提供了显式日期范围，则走日级模式
    if (startDate || endDate) {
      // 使用显式范围，缺失的一端以今天补齐
      const today = new Date();
      const rangeStart = startDate
        ? new Date(startDate)
        : new Date(today.getFullYear(), today.getMonth(), today.getDate() - (parseInt(days) - 1));
      const rangeEnd = endDate ? new Date(endDate) : today;

      // 规范为 YYYY-MM-DD 字符串
      const toDateStr = (d) =>
        new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10);
      const startStr = toDateStr(rangeStart);
      const nextEndStr = toDateStr(
        new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate() + 1)
      );

      const query = `
        SELECT
          DATE(pr.report_time) as date,
          SUM(pr.completed_quantity) as completed,
          SUM(pr.qualified_quantity) as qualified,
          SUM(pr.defective_quantity) as defective
        FROM production_reports pr
        JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
        ${taskScope.join}
        WHERE pr.report_time >= ? AND pr.report_time < ?${taskScope.where}
        GROUP BY DATE(pr.report_time)
        ORDER BY date ASC
      `;

      const [rows] = await pool.query(query, [startStr, nextEndStr, ...taskScope.params]);

      // 将结果映射为字典，便于补零
      const map = new Map();
      for (const r of rows) {
        const dateKey = typeof r.date === 'string' ? r.date : toDateStr(new Date(r.date));
        map.set(dateKey, {
          date: dateKey,
          completed: parseInt(r.completed) || 0,
          qualified: parseInt(r.qualified) || 0,
          defective: parseInt(r.defective) || 0,
        });
      }

      // 生成连续日期并补零
      const result = [];
      const cursor = new Date(
        rangeStart.getFullYear(),
        rangeStart.getMonth(),
        rangeStart.getDate()
      );
      const endDateObj = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate());
      while (cursor <= endDateObj) {
        const key = toDateStr(cursor);
        const item = map.get(key) || { date: key, completed: 0, qualified: 0, defective: 0 };
        const qualityRate =
          item.completed > 0 ? parseFloat(((item.qualified / item.completed) * 100).toFixed(2)) : 0;
        result.push({ ...item, qualityRate });
        cursor.setDate(cursor.getDate() + 1);
      }

      return ResponseHandler.success(res, result);
    }

    // ===== 当月日级趋势 =====
    if (granularity === 'day') {
      logger.info('[生产趋势] 进入当月日级趋势模式');
      // 生成当月每天的标签
      const today = new Date();
      const year = today.getFullYear();
      const month = today.getMonth();
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const monthStartStr = `${year}-${String(month + 1).padStart(2, '0')}-01`;
      const nextMonth = new Date(year, month + 1, 1);
      const nextMonthStartStr = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01`;

      logger.info('[生产趋势] 当前年月:', { year, month: month + 1, daysInMonth });

      const days = [];
      for (let i = 1; i <= daysInMonth; i++) {
        const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(i).padStart(2, '0')}`;
        days.push(dateStr);
      }

      // 并行统计当月每天的生产计划数量与报工完成数量（左闭右开时间范围命中索引）
      const [[planRows], [completedRows]] = await Promise.all([
        pool.query(
          `
          SELECT DATE(pp.created_at) AS day, COALESCE(SUM(pp.quantity), 0) AS planned
          FROM production_plans pp
          ${planScope.join || ''}
          WHERE pp.deleted_at IS NULL AND (pp.code IS NULL OR pp.code NOT LIKE 'NG-%') AND pp.created_at >= ? AND pp.created_at < ?${planScope.where || ''}
          GROUP BY DATE(pp.created_at)
          ORDER BY day ASC
        `,
          [monthStartStr, nextMonthStartStr, ...(planScope.params || [])]
        ),
        pool.query(
          `
          SELECT DATE(pr.report_time) AS day, COALESCE(SUM(pr.completed_quantity), 0) AS completed
          FROM production_reports pr
          JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
          ${taskScope.join}
          WHERE pr.report_time >= ? AND pr.report_time < ?${taskScope.where}
          GROUP BY DATE(pr.report_time)
          ORDER BY day ASC
        `,
          [monthStartStr, nextMonthStartStr, ...taskScope.params]
        ),
      ]);

      logger.info('[生产趋势] 计划与完成数据行数:', {
        planned: planRows.length,
        completed: completedRows.length,
      });

      const planMap = new Map(
        planRows.map((r) => {
          const dateStr = typeof r.day === 'string' ? r.day.slice(0, 10) : toLocalDateString(r.day);
          return [dateStr, Number(r.planned) || 0];
        })
      );
      const completedMap = new Map(
        completedRows.map((r) => {
          const dateStr = typeof r.day === 'string' ? r.day.slice(0, 10) : toLocalDateString(r.day);
          return [dateStr, Number(r.completed) || 0];
        })
      );

      const plannedData = days.map((d) => planMap.get(d) ?? 0);
      const completedData = days.map((d) => completedMap.get(d) ?? 0);

      return ResponseHandler.success(res, { days, plannedData, completedData });
    }

    // ===== 月级趋势（默认） =====
    if (!startDate && !endDate && (granularity === 'month' || !granularity)) {
      // 生成近12个月标签（包含当月）
      const months = [];
      const today = new Date();
      for (let i = 11; i >= 0; i--) {
        const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
        const label = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        months.push(label);
      }

      // 并行统计近12个月计划数量与完成数量
      const [[planRows], [completedRows]] = await Promise.all([
        pool.query(
          `
          SELECT DATE_FORMAT(pp.created_at, '%Y-%m') AS month, COALESCE(SUM(pp.quantity), 0) AS planned
          FROM production_plans pp
          ${planScope.join || ''}
          WHERE pp.deleted_at IS NULL AND (pp.code IS NULL OR pp.code NOT LIKE 'NG-%') AND pp.created_at >= DATE_SUB(CURDATE(), INTERVAL 11 MONTH)${planScope.where || ''}
          GROUP BY DATE_FORMAT(pp.created_at, '%Y-%m')
          ORDER BY month ASC
        `,
          planScope.params || []
        ),
        pool.query(
          `
          SELECT DATE_FORMAT(pr.report_time, '%Y-%m') AS month, COALESCE(SUM(pr.completed_quantity), 0) AS completed
          FROM production_reports pr
          JOIN production_tasks pt ON pr.task_id = pt.id AND pt.deleted_at IS NULL
          ${taskScope.join}
          WHERE pr.report_time >= DATE_SUB(CURDATE(), INTERVAL 11 MONTH)${taskScope.where}
          GROUP BY DATE_FORMAT(pr.report_time, '%Y-%m')
          ORDER BY month ASC
        `,
          taskScope.params
        ),
      ]);

      const planMap = new Map(planRows.map((r) => [r.month, Number(r.planned) || 0]));
      const completedMap = new Map(completedRows.map((r) => [r.month, Number(r.completed) || 0]));

      const plannedData = months.map((m) => planMap.get(m) ?? 0);
      const completedData = months.map((m) => completedMap.get(m) ?? 0);

      return ResponseHandler.success(res, { months, plannedData, completedData });
    }
  } catch (error) {
    logger.error('获取生产趋势数据失败:', error);
    handleError(res, error);
  }
};
