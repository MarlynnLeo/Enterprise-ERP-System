/**
 * productionBoardController.js
 * @description 生产流程可视化看板控制器（需认证并具备生产看板权限）
 * @date 2025-10-30
 * @version 1.0.0
 */

const { pool } = require('../../config/db');
const { logger } = require('../../utils/logger');
const { ResponseHandler } = require('../../utils/responseHandler');
const ScopeGuard = require('../../authorization/ScopeGuard');

async function boardSources(req, includeQuality = false) {
  const policies = [
    ['production_plan', 'scope_plan'],
    ['production_task', 'scope_task'],
  ];
  if (includeQuality)
    policies.push(
      ['quality_inspection', 'scope_inspection'],
      ['inventory_inbound', 'scope_inbound']
    );
  const clauses = await Promise.all(
    policies.map(([policy, alias]) =>
      ScopeGuard.applyListScope(req, policy, {
        tableAlias: alias,
        ownerAlias: `board_${alias}_owner`,
        accessMode: 'read',
      })
    )
  );
  const [plan, task, inspection, inbound] = clauses;
  let cte = `WITH visible_plans AS (
    SELECT scope_plan.* FROM production_plans scope_plan ${plan.join || ''}
    WHERE scope_plan.deleted_at IS NULL ${plan.where || ''}
  ), visible_tasks AS (
    SELECT scope_task.* FROM production_tasks scope_task ${task.join || ''}
    WHERE scope_task.deleted_at IS NULL ${task.where || ''}
  )`;
  if (includeQuality)
    cte += `, visible_inspections AS (
    SELECT scope_inspection.* FROM quality_inspections scope_inspection
    JOIN visible_tasks board_task ON board_task.id = COALESCE(scope_inspection.task_id, scope_inspection.reference_id)
    ${inspection.join || ''}
    WHERE scope_inspection.deleted_at IS NULL AND scope_inspection.inspection_type = 'final' ${inspection.where || ''}
  ), visible_inbounds AS (
    SELECT scope_inbound.* FROM inventory_inbound scope_inbound
    JOIN visible_inspections board_inspection ON board_inspection.id = scope_inbound.inspection_id
    ${inbound.join || ''}
    WHERE scope_inbound.deleted_at IS NULL AND COALESCE(scope_inbound.is_deleted, 0) = 0
      AND scope_inbound.inbound_type = 'production'
      AND scope_inbound.status NOT IN ('cancelled', 'reversed') ${inbound.where || ''}
  )`;
  const params = clauses.flatMap((clause) => clause.params || []);
  return (sql, values = []) => pool.query(`${cte} ${sql}`, [...params, ...values]);
}

/**
 * 获取生产流程看板数据
 */
exports.getProductionBoardData = async (req, res) => {
  try {
    const queryBoard = await boardSources(req, true);
    // 获取最近计划的显示条数，默认12条，最大30条
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 30);

    // 1. 获取各状态的计划数量
    const [planStats] = await queryBoard(`
      SELECT
        status,
        COUNT(*) as count
      FROM visible_plans
      WHERE deleted_at IS NULL
      GROUP BY status
    `);

    // 2. 获取各状态的任务数量
    const [taskStats] = await queryBoard(`
      SELECT
        status,
        COUNT(*) as count
      FROM visible_tasks
      WHERE deleted_at IS NULL
      GROUP BY status
    `);

    // 3. 获取今日生产统计
    const [todayStats] = await queryBoard(`
      SELECT
        COUNT(*) as plans_count,
        SUM(CASE WHEN pp.status = 'completed' THEN 1 ELSE 0 END) as completed_plans,
        (
          SELECT COUNT(*)
          FROM visible_tasks pt
          JOIN visible_plans p2 ON pt.plan_id = p2.id
          WHERE DATE(p2.created_at) = CURDATE()
            AND p2.deleted_at IS NULL
            AND pt.deleted_at IS NULL
        ) as tasks_count,
        (
          SELECT COUNT(*)
          FROM visible_tasks pt
          JOIN visible_plans p2 ON pt.plan_id = p2.id
          WHERE DATE(p2.created_at) = CURDATE()
            AND p2.deleted_at IS NULL
            AND pt.deleted_at IS NULL
            AND pt.status = 'completed'
        ) as completed_tasks
      FROM visible_plans pp
      WHERE DATE(pp.created_at) = CURDATE()
        AND pp.deleted_at IS NULL
    `);

    // 4. 获取最近的生产计划（动态条数）
    const [recentPlans] = await queryBoard(
      `
      SELECT
        pp.id,
        pp.code,
        pp.name,
        pp.status,
        pp.quantity,
        DATE_FORMAT(pp.start_date, '%Y-%m-%d') as start_date,
        DATE_FORMAT(pp.end_date, '%Y-%m-%d') as end_date,
        m.code as product_code,
        m.name as product_name,
        u.name as unit,
        (SELECT COUNT(*) FROM visible_tasks WHERE plan_id = pp.id AND status <> 'cancelled') as task_count,
        (SELECT COUNT(*) FROM visible_tasks WHERE plan_id = pp.id AND status = 'completed') as completed_task_count
      FROM visible_plans pp
      LEFT JOIN materials m ON pp.product_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      WHERE pp.deleted_at IS NULL
      ORDER BY pp.created_at DESC
      LIMIT ${limit}
    `
    );

    // 5. 获取工序完成率统计
    const [processStats] = await queryBoard(`
      SELECT
        COUNT(*) as total_processes,
        SUM(CASE WHEN pp.status = 'completed' THEN 1 ELSE 0 END) as completed_processes,
        SUM(CASE WHEN pp.status = 'in_progress' THEN 1 ELSE 0 END) as in_progress_processes,
        SUM(CASE WHEN pp.status = 'pending' THEN 1 ELSE 0 END) as pending_processes,
        SUM(CASE WHEN pp.status = 'warehousing' THEN 1 ELSE 0 END) as warehousing_processes
      FROM production_processes pp
      JOIN visible_tasks pt ON pp.task_id = pt.id AND pt.status <> 'cancelled'
      WHERE pp.status <> 'cancelled'
    `);

    // 6. 获取检验统计
    const [inspectionStats] = await queryBoard(`
      SELECT
        COUNT(*) as total_inspections,
        SUM(CASE WHEN status = 'passed' OR (status = 'completed' AND qualified_quantity > 0 AND unqualified_quantity = 0) THEN 1 ELSE 0 END) as passed_inspections,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_inspections,
        SUM(CASE WHEN status IN ('pending', 'processing') THEN 1 ELSE 0 END) as pending_inspections,
        SUM(CASE WHEN status IN ('passed', 'failed', 'partial', 'completed') THEN 1 ELSE 0 END) as decided_inspections
      FROM visible_inspections
    `);

    // 7. 生产入库必须具有可见任务的成品终检来源，来料检验采购入库不计入。
    const [inboundStats] = await queryBoard(`
      SELECT
        COUNT(*) as total_inbounds,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_inbounds,
        SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) as confirmed_inbounds,
        SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as draft_inbounds
      FROM visible_inbounds
    `);

    // 格式化计划状态统计
    const planStatusMap = {
      draft: 0,
      allocated: 0,
      material_issuing: 0,
      preparing: 0,
      material_issued: 0,
      in_progress: 0,
      inspection: 0,
      warehousing: 0,
      completed: 0,
      cancelled: 0,
    };

    planStats.forEach((stat) => {
      planStatusMap[stat.status] = Number(stat.count);
    });

    // 格式化任务状态统计
    const taskStatusMap = {
      pending: 0,
      draft: 0,
      allocated: 0,
      material_issuing: 0,
      preparing: 0,
      material_partial_issued: 0,
      material_issued: 0,
      in_progress: 0,
      inspection: 0,
      warehousing: 0,
      completed: 0,
      cancelled: 0,
    };

    taskStats.forEach((stat) => {
      taskStatusMap[stat.status] = Number(stat.count);
    });

    // 计算完成率
    const totalPlans = Object.values(planStatusMap).reduce((a, b) => a + b, 0);
    const totalTasks = Object.values(taskStatusMap).reduce((a, b) => a + b, 0);
    const activePlans = totalPlans - planStatusMap.cancelled;
    const activeTasks = totalTasks - taskStatusMap.cancelled;
    const planCompletionRate =
      activePlans > 0 ? ((planStatusMap.completed / activePlans) * 100).toFixed(2) : 0;
    const taskCompletionRate =
      activeTasks > 0 ? ((taskStatusMap.completed / activeTasks) * 100).toFixed(2) : 0;

    // 计算工序完成率
    const processData = processStats[0] || {
      total_processes: 0,
      completed_processes: 0,
      in_progress_processes: 0,
      pending_processes: 0,
    };
    const processCompletionRate =
      processData.total_processes > 0
        ? ((processData.completed_processes / processData.total_processes) * 100).toFixed(2)
        : 0;

    // 计算检验合格率
    const inspectionData = inspectionStats[0] || {
      total_inspections: 0,
      passed_inspections: 0,
      failed_inspections: 0,
      pending_inspections: 0,
    };
    const inspectionPassRate =
      inspectionData.decided_inspections > 0
        ? ((inspectionData.passed_inspections / inspectionData.decided_inspections) * 100).toFixed(
            2
          )
        : 0;

    // 计算入库完成率
    const inboundData = inboundStats[0] || {
      total_inbounds: 0,
      completed_inbounds: 0,
      confirmed_inbounds: 0,
      draft_inbounds: 0,
    };
    const inboundCompletionRate =
      inboundData.total_inbounds > 0
        ? ((inboundData.completed_inbounds / inboundData.total_inbounds) * 100).toFixed(2)
        : 0;

    // 返回数据
    ResponseHandler.success(res, {
      // 流程步骤统计
      flowStats: {
        plans: planStatusMap,
        tasks: taskStatusMap,
        totalPlans,
        totalTasks,
        activePlans,
        activeTasks,
        planCompletionRate: Number(planCompletionRate),
        taskCompletionRate: Number(taskCompletionRate),
      },
      // 今日统计
      todayStats: {
        plansCount: Number(todayStats[0]?.plans_count || 0),
        tasksCount: Number(todayStats[0]?.tasks_count || 0),
        completedPlans: Number(todayStats[0]?.completed_plans || 0),
        completedTasks: Number(todayStats[0]?.completed_tasks || 0),
      },
      // 工序统计
      processStats: {
        total: Number(processData.total_processes),
        completed: Number(processData.completed_processes),
        inProgress: Number(processData.in_progress_processes),
        pending: Number(processData.pending_processes),
        completionRate: Number(processCompletionRate),
      },
      // 检验统计
      inspectionStats: {
        total: Number(inspectionData.total_inspections),
        passed: Number(inspectionData.passed_inspections),
        failed: Number(inspectionData.failed_inspections),
        pending: Number(inspectionData.pending_inspections),
        decided: Number(inspectionData.decided_inspections || 0),
        passRate: Number(inspectionPassRate),
      },
      // 入库统计
      inboundStats: {
        total: Number(inboundData.total_inbounds),
        completed: Number(inboundData.completed_inbounds),
        confirmed: Number(inboundData.confirmed_inbounds),
        draft: Number(inboundData.draft_inbounds),
        completionRate: Number(inboundCompletionRate),
      },
      // 最近的生产计划
      recentPlans: recentPlans.map((plan) => ({
        ...plan,
        task_count: Number(plan.task_count),
        completed_task_count: Number(plan.completed_task_count),
        taskCompletionRate:
          plan.task_count > 0
            ? ((plan.completed_task_count / plan.task_count) * 100).toFixed(2)
            : 0,
      })),
      // 更新时间
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('获取生产流程看板数据失败:', error);
    ResponseHandler.error(res, '获取生产流程看板数据失败');
  }
};

/**
 * 获取生产流程实时统计（简化版，用于轮询更新）
 */
exports.getProductionBoardStats = async (req, res) => {
  try {
    const queryBoard = await boardSources(req);
    // 获取各状态的计划和任务数量
    const [stats] = await queryBoard(`
      SELECT
        'plans' as type,
        status,
        COUNT(*) as count
      FROM visible_plans
      WHERE deleted_at IS NULL
      GROUP BY status

      UNION ALL

      SELECT
        'tasks' as type,
        status,
        COUNT(*) as count
      FROM visible_tasks
      WHERE deleted_at IS NULL
      GROUP BY status
    `);

    const planStats = {};
    const taskStats = {};

    stats.forEach((stat) => {
      if (stat.type === 'plans') {
        planStats[stat.status] = Number(stat.count);
      } else {
        taskStats[stat.status] = Number(stat.count);
      }
    });

    ResponseHandler.success(res, {
      plans: planStats,
      tasks: taskStats,
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    logger.error('获取生产流程实时统计失败:', error);
    ResponseHandler.error(res, '获取生产流程实时统计失败');
  }
};
