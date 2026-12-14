/**
 * taskController.js
 * @description 生产任务控制器
 * @date 2025-10-16
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { CodeGenerators } = require('../../../utils/codeGenerator');
const { pool } = require('../../../config/db');
const { handleError } = require('./shared/errorHandler');
const BusinessError = require('../../../utils/BusinessError');
const QualityInspection = require('../../../models/qualityInspection');
const { PRODUCTION_STATUS_KEYS } = require('../../../constants/systemConstants');
const { apiStatusToDbStatus, dbStatusToApiStatus } = require('../../../utils/statusMapper');
const businessConfig = require('../../../config/businessConfig');
const { getCurrentUserName } = require('../../../utils/userHelper');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const SchedulingService = require('../../../services/business/SchedulingService');
const BomExplosionService = require('../../../services/BomExplosionService');
const TaskRepository = require('../../../repositories/TaskRepository');
const ScopeGuard = require('../../../authorization/ScopeGuard');

// 任务生命周期相关服务统一在顶部声明，避免运行时动态 require
const {
  validateTaskTransition,
  promoteTaskToInspection,
  promoteTaskToInProgress,
  syncPlanStatus,
  generateBatchNo,
} = require('../../../services/business/TaskLifecycleService');
const NotificationService = require('../../../services/NotificationService');
const DomainEventService = require('../../../services/business/DomainEventService');
const {
  ensureTaskQualityInspections,
  resolveTemplateData,
} = require('../../../services/business/ProductionQualityInspectionService');
const FinalInspectionService = require('../../../services/business/FinalInspectionService');
const ProductionLaborService = require('../../../services/business/ProductionLaborService');
const ProductProcessTaskService = require('../../../services/business/ProductProcessTaskService');
const {
  assertTaskQualityReleased,
} = require('../../../services/business/ProductionQualityHoldService');
const {
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
} = require('../../../utils/operationalStockSql');

// 状态常量（统一引用 businessConfig，消除硬编码）
const TASK_STATUS = businessConfig.status.productionTask;
const PLAN_PUSHABLE_STATUSES = new Set([
  PRODUCTION_STATUS_KEYS.DRAFT,
  PRODUCTION_STATUS_KEYS.ALLOCATED,
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUING,
  PRODUCTION_STATUS_KEYS.PREPARING,
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUED,
  PRODUCTION_STATUS_KEYS.IN_PROGRESS,
]);
const PROC_STATUS = {
  PENDING: 'pending',
  IN_PROGRESS: 'in_progress',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
};

async function resolveCostCenterIdForProduct(connection, productId) {
  if (!productId) return null;

  const [rows] = await connection.query(
    `
      SELECT cost_center_id
      FROM (
        SELECT cc.id AS cost_center_id, 2 AS priority
        FROM materials m
        JOIN cost_centers cc ON cc.department_id = m.production_group_id
        WHERE m.id = ?
          AND (cc.is_active = 1 OR cc.is_active IS NULL)
          AND cc.deleted_at IS NULL
        UNION ALL
        SELECT cc.id AS cost_center_id, 1 AS priority
        FROM cost_centers cc
        WHERE cc.type = 'production'
          AND (cc.is_active = 1 OR cc.is_active IS NULL)
          AND cc.deleted_at IS NULL
      ) candidates
      ORDER BY priority DESC, cost_center_id ASC
      LIMIT 1
    `,
    [productId]
  );

  return rows.length > 0 ? rows[0].cost_center_id : null;
}

async function syncTaskProcessQuantity(connection, taskId, taskQuantity) {
  await connection.query('UPDATE production_processes SET quantity = ? WHERE task_id = ?', [
    taskQuantity,
    taskId,
  ]);
}

/**
 * 生成任务编号
 */
exports.generateTaskCode = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const code = await CodeGenerators.generateTaskCode(connection);

    await connection.commit();
    return ResponseHandler.success(res, { code });
  } catch (error) {
    await connection.rollback();
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取生产任务负责人列表
 */
exports.getProductionTaskManagers = async (req, res) => {
  try {
    const scopeClause = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_task_manager_owner_scope',
      accessMode: 'read',
    });
    // 获取所有有负责人的生产任务的负责人列表（去重）
    const [managers] = await pool.query(
      `
      SELECT DISTINCT manager
      FROM production_tasks pt
      ${scopeClause.join || ''}
      WHERE pt.deleted_at IS NULL AND pt.manager IS NOT NULL AND pt.manager != ''${scopeClause.where || ''}
      ORDER BY manager ASC
    `,
      scopeClause.params || []
    );

    return ResponseHandler.success(
      res,
      managers.map((m) => m.manager)
    );
  } catch (error) {
    logger.error('获取负责人列表失败:', error);
    ResponseHandler.error(res, '获取负责人列表失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取生产任务列表
 */
exports.getProductionTasks = async (req, res) => {
  try {
    const scopeClause = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_task_owner_scope',
      accessMode: 'read',
    });

    const { productionTaskMap } = require('../../../utils/production/productionFieldMap');
    const result = await TaskRepository.findListWithPagination(
      productionTaskMap.fromListQuery(req.query),
      {
        page: req.query.page,
        pageSize: req.query.pageSize || req.query.limit,
        scopeClause,
      }
    );

    // 出参仅 camel
    const payload = {
      ...result,
      items: Array.isArray(result?.items)
        ? result.items.map((t) => productionTaskMap.toApi(t))
        : result?.items,
    };
    return ResponseHandler.success(res, payload);
  } catch (error) {
    logger.error('获取生产任务列表失败:', error);
    handleError(res, error);
  }
};

/**
 * 创建生产任务
 */
exports.createProductionTask = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // HTTP camel → snake
    const { productionTaskMap } = require('../../../utils/production/productionFieldMap');
    const mapped = productionTaskMap.fromApi(req.body || {});
    const startTimeInput = req.body?.startDate ?? req.body?.start_date;
    const plan_id = mapped.plan_id;
    const product_id = mapped.product_id;
    const quantity = mapped.quantity;
    const start_date = mapped.start_date;
    const expected_end_date = mapped.expected_end_date;
    const manager = mapped.manager;
    const remarks = mapped.remarks;
    const process_template_id = mapped.process_template_id;

    const taskQuantity = Number(quantity);
    if (!product_id || !Number.isFinite(taskQuantity) || taskQuantity <= 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '缺少有效参数: productId, quantity',
        'VALIDATION_ERROR',
        400
      );
    }

    const code = await CodeGenerators.generateTaskCode(connection);
    let linkedPlan = null;

    if (plan_id) {
      if (!(await ScopeGuard.assertAccess(connection, req, 'production_plan', plan_id))) {
        await connection.rollback();
        return ResponseHandler.forbidden(res, '无权使用该生产计划创建任务');
      }
      linkedPlan = await TaskRepository.findPlanById(connection, plan_id);

      if (!linkedPlan) {
        await connection.rollback();
        return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
      }
      // Check the locked plan so a cancellation or completion committed while
      // the request was waiting cannot be followed by another task creation.
      if (!PLAN_PUSHABLE_STATUSES.has(linkedPlan.status)) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '该生产计划当前状态不允许下推，请刷新计划后重试',
          'INVALID_STATE_TRANSITION',
          400
        );
      }
      if (linkedPlan.product_id && Number(linkedPlan.product_id) !== Number(product_id)) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '生产任务产品必须与关联生产计划一致',
          'VALIDATION_ERROR',
          400
        );
      }

      const planQuantity = Number(linkedPlan.quantity) || 0;
      const pushedQuantity = Number(linkedPlan.pushed_quantity) || 0;
      const remainingQuantity = Math.max(0, planQuantity - pushedQuantity);
      if (taskQuantity > remainingQuantity) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `下推数量(${taskQuantity})不能超过生产计划剩余数量(${remainingQuantity})`,
          'EXCEEDED_QUANTITY',
          400
        );
      }
    }

    const costCenterId = await TaskRepository.resolveCostCenterId(connection, product_id);
    const hasManager = Boolean(
      manager && String(manager).trim() && String(manager).trim() !== '未分配'
    );
    const group = hasManager
      ? { departmentName: String(manager).trim() }
      : await TaskRepository.resolveProductionGroup(connection, {
          productId: product_id,
          planId: plan_id || null,
        });

    const taskId = await TaskRepository.create(connection, {
      code,
      plan_id: plan_id || null,
      product_id,
      quantity: taskQuantity,
      start_date: start_date || null,
      expected_end_date: expected_end_date || null,
      manager: group.departmentName || '未分配',
      remarks: remarks || '',
      cost_center_id: costCenterId,
      // 审计创建人：强制当前登录用户，禁止信任 body
      created_by: getAuthenticatedUserId(req),
    });

    await ScopeGuard.ensureAccess(
      connection,
      req,
      'production_task',
      taskId,
      '无权创建或归属到目标生产车间',
      {
        lock: true,
      }
    );

    if (linkedPlan) {
      await TaskRepository.incrementPlanPushedQuantity(connection, plan_id, taskQuantity);
    }

    // 标准业务链：生产计划 → 生产任务（类型 SSOT）
    if (plan_id) {
      const DocumentChainService = require('../../../services/business/DocumentChainService');
      const [[planRow]] = await connection.query(
        'SELECT code FROM production_plans WHERE id = ? AND deleted_at IS NULL',
        [plan_id]
      );
      await DocumentChainService.linkProductionPlanToTask(
        {
          planId: plan_id,
          planCode: planRow?.code || null,
          taskId,
          taskCode: code,
        },
        req.user?.userId || req.user?.id,
        connection
      );
    }

    const processSnapshot = await ProductProcessTaskService.initializeTask(connection, taskId, {
      templateId: process_template_id,
    });
    if (start_date && processSnapshot.templateId) {
      const startTime = await SchedulingService.resolveStartTime(startTimeInput, connection);
      await SchedulingService.rescheduleTask(taskId, startTime, taskQuantity, connection);
    }

    if (plan_id) {
      await SchedulingService._syncScheduledPlanDates(connection, [Number(taskId)]);
    }

    // 更新关联的生产计划状态
    if (plan_id) {
      // 查询计划当前状态
      const [planInfo] = await connection.query(
        'SELECT status FROM production_plans WHERE id = ? AND deleted_at IS NULL',
        [plan_id]
      );

      if (planInfo.length > 0) {
        const currentStatus = planInfo[0].status;

        // 如果计划是草稿状态，更新为分配中
        if (currentStatus === 'draft') {
          await connection.query(
            'UPDATE production_plans SET status = "allocated" WHERE id = ? AND deleted_at IS NULL',
            [plan_id]
          );
          logger.info(`生产计划 ${plan_id} 状态已更新: draft → allocated（分配中）`);
        }
        // 如果已是分配中或更后面的状态，保持不变
      }
    }

    await connection.commit();

    ResponseHandler.success(
      res,
      {
        id: taskId,
        code,
        pushed_quantity: linkedPlan
          ? (Number(linkedPlan.pushed_quantity) || 0) + taskQuantity
          : undefined,
        message: '生产任务创建成功',
      },
      '创建成功',
      201
    );
  } catch (error) {
    await connection.rollback();
    logger.error('创建生产任务失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新生产任务
 */
exports.updateProductionTask = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const { id } = req.params;
    const { productionTaskMap } = require('../../../utils/production/productionFieldMap');
    const startTimeInput = req.body?.startDate ?? req.body?.start_date;
    const {
      plan_id,
      product_id,
      process_template_id,
      quantity,
      start_date,
      expected_end_date,
      manager,
      remarks,
      status,
    } = productionTaskMap.fromApi(req.body || {});

    await ScopeGuard.ensureAccess(connection, req, 'production_task', id, '无权修改该生产任务', {
      lock: true,
    });

    const [taskCheck] = await connection.query(
      'SELECT id, code, status, plan_id, product_id, quantity, manager, process_template_id FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (taskCheck.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    if (
      taskCheck[0].status === TASK_STATUS.COMPLETED ||
      taskCheck[0].status === TASK_STATUS.CANCELLED
    ) {
      await connection.rollback();
      return ResponseHandler.error(res, '已完成或已取消的任务不能修改', 'VALIDATION_ERROR', 400);
    }

    const taskQuantity = Number(quantity);
    if (!product_id || !Number.isFinite(taskQuantity) || taskQuantity <= 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '缺少有效参数: product_id, quantity',
        'VALIDATION_ERROR',
        400
      );
    }

    const currentTask = taskCheck[0];
    const currentPlanId = currentTask.plan_id ? Number(currentTask.plan_id) : null;
    const nextPlanId = plan_id ? Number(plan_id) : null;
    const currentProductId = currentTask.product_id ? Number(currentTask.product_id) : null;
    const nextProductId = product_id ? Number(product_id) : null;
    const currentQuantity = Number(currentTask.quantity) || 0;
    const preStartStatuses = [TASK_STATUS.PENDING, TASK_STATUS.ALLOCATED, TASK_STATUS.PREPARING];
    const templateChanged =
      process_template_id !== undefined &&
      Number(process_template_id || 0) !== Number(currentTask.process_template_id || 0);
    const trackedFieldsChanged =
      templateChanged ||
      currentPlanId !== nextPlanId ||
      currentProductId !== nextProductId ||
      currentQuantity !== taskQuantity;

    if (trackedFieldsChanged && !preStartStatuses.includes(currentTask.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '任务已进入执行流程，不能修改计划、产品、数量或工艺版本',
        'VALIDATION_ERROR',
        400
      );
    }

    if (trackedFieldsChanged) {
      const downstream = await TaskRepository.checkDownstreamDocuments(connection, id);
      if (Number(downstream.outbound_count || 0) > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '任务已生成发料出库单，不能修改计划、产品、数量或工艺版本',
          'VALIDATION_ERROR',
          400
        );
      }
      await SchedulingService._assertTaskSchedulable(connection, currentTask);
    }

    if (trackedFieldsChanged) {
      if (currentPlanId) {
        if (!(await ScopeGuard.assertAccess(connection, req, 'production_plan', currentPlanId))) {
          await connection.rollback();
          return ResponseHandler.forbidden(res, '无权修改原生产计划');
        }
        await connection.query(
          `UPDATE production_plans
           SET pushed_quantity = GREATEST(0, COALESCE(pushed_quantity, 0) - ?)
           WHERE id = ? AND deleted_at IS NULL`,
          [currentQuantity, currentPlanId]
        );
      }

      if (nextPlanId) {
        if (!(await ScopeGuard.assertAccess(connection, req, 'production_plan', nextPlanId))) {
          await connection.rollback();
          return ResponseHandler.forbidden(res, '无权使用该生产计划');
        }
        const [planRows] = await connection.query(
          `SELECT id, product_id, quantity, COALESCE(pushed_quantity, 0) as pushed_quantity
           FROM production_plans
           WHERE id = ? AND deleted_at IS NULL
           FOR UPDATE`,
          [nextPlanId]
        );
        if (planRows.length === 0) {
          await connection.rollback();
          return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
        }

        const plan = planRows[0];
        if (plan.product_id && Number(plan.product_id) !== nextProductId) {
          await connection.rollback();
          return ResponseHandler.error(
            res,
            '生产任务产品必须与关联生产计划一致',
            'VALIDATION_ERROR',
            400
          );
        }

        const remainingQuantity = Math.max(
          0,
          (Number(plan.quantity) || 0) - (Number(plan.pushed_quantity) || 0)
        );
        if (taskQuantity > remainingQuantity) {
          await connection.rollback();
          return ResponseHandler.error(
            res,
            `下推数量(${taskQuantity})不能超过生产计划剩余数量(${remainingQuantity})`,
            'EXCEEDED_QUANTITY',
            400
          );
        }

        await connection.query(
          `UPDATE production_plans
           SET pushed_quantity = COALESCE(pushed_quantity, 0) + ?
           WHERE id = ? AND deleted_at IS NULL`,
          [taskQuantity, nextPlanId]
        );
      }
    }

    // 如果有状态更新，需要转换为数据库ENUM格式（混合命名）
    let dbStatus = null;
    if (status) {
      // 使用 statusMapper 工具进行状态转换
      dbStatus = apiStatusToDbStatus(status, 'productionTask');
    }
    if (dbStatus && dbStatus !== currentTask.status) {
      throw new BusinessError(
        '请通过任务状态操作完成状态流转',
        null,
        'TASK_STATUS_ACTION_REQUIRED',
        409
      );
    }
    const nextStatus = currentTask.status;

    // 如果产品变更，同步更新成本中心
    const costCenterId = await resolveCostCenterIdForProduct(connection, product_id);

    await connection.query(
      `
      UPDATE production_tasks
      SET plan_id = ?, product_id = ?, quantity = ?, start_date = ?,
          expected_end_date = ?, manager = ?, remarks = ?, cost_center_id = ?, status = IFNULL(?, status)
       WHERE id = ? AND deleted_at IS NULL
    `,
      [
        plan_id || null,
        product_id,
        taskQuantity,
        start_date || null,
        expected_end_date || null,
        manager,
        remarks || '',
        costCenterId,
        dbStatus,
        id,
      ]
    );

    await ScopeGuard.ensureAccess(
      connection,
      req,
      'production_task',
      id,
      '无权将生产任务变更至目标生产车间',
      {
        lock: true,
      }
    );

    if (currentProductId !== nextProductId || templateChanged) {
      await ProductProcessTaskService.initializeTask(connection, id, {
        templateId: process_template_id,
        replace: true,
      });
    } else if (currentQuantity !== taskQuantity) {
      await syncTaskProcessQuantity(connection, id, taskQuantity);
    }

    const schedulableStatuses = [
      ...preStartStatuses,
      TASK_STATUS.MATERIAL_ISSUING,
      TASK_STATUS.MATERIAL_PARTIAL_ISSUED,
      TASK_STATUS.MATERIAL_ISSUED,
    ];
    if (start_date && schedulableStatuses.includes(nextStatus)) {
      const startTime = await SchedulingService.resolveStartTime(startTimeInput, connection);
      await SchedulingService.rescheduleTask(id, startTime, taskQuantity, connection);
    }

    if (nextPlanId) {
      await SchedulingService._syncScheduledPlanDates(connection, [Number(id)]);
    }

    const planIdsToRefresh = [...new Set([currentPlanId, nextPlanId].filter(Boolean))];
    for (const planIdToRefresh of planIdsToRefresh) {
      const [remainingTasks] = await connection.query(
        `SELECT COUNT(*) as active_count
         FROM production_tasks
         WHERE plan_id = ? AND deleted_at IS NULL AND status != ?`,
        [planIdToRefresh, TASK_STATUS.CANCELLED]
      );

      if (Number(remainingTasks[0]?.active_count || 0) === 0) {
        await connection.query(
          `UPDATE production_plans
           SET status = 'draft'
            WHERE id = ? AND deleted_at IS NULL AND status NOT IN ('completed', 'cancelled')`,
          [planIdToRefresh]
        );
      } else {
        await syncPlanStatus(planIdToRefresh, connection);
      }
    }

    await connection.commit();

    return ResponseHandler.success(res, null, '生产任务更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新生产任务失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 删除生产任务
 */
exports.deleteProductionTask = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const { id } = req.params;

    await ScopeGuard.ensureAccess(connection, req, 'production_task', id, '无权删除该生产任务', {
      lock: true,
    });

    const task = await TaskRepository.findById(connection, id, true);

    if (!task) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    const deletableStatuses = [TASK_STATUS.PENDING, TASK_STATUS.ALLOCATED];
    if (!deletableStatuses.includes(task.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '只能删除未开始或已分配但尚未执行的生产任务',
        'VALIDATION_ERROR',
        400
      );
    }

    const usage = await TaskRepository.checkDownstreamDocuments(connection, id);
    if (usage.outbound_count > 0 || usage.report_count > 0 || usage.inspection_count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '任务已产生发料、报工或检验单据，不能删除，请走取消/关闭流程',
        'VALIDATION_ERROR',
        400
      );
    }

    await TaskRepository.deleteWithRelated(connection, id);

    if (task.plan_id) {
      await TaskRepository.decrementPlanPushedQuantity(
        connection,
        task.plan_id,
        Number(task.quantity) || 0
      );

      const activeCount = await TaskRepository.countActivePlanTasks(
        connection,
        task.plan_id,
        TASK_STATUS.CANCELLED
      );
      if (activeCount === 0) {
        await TaskRepository.updatePlanStatus(connection, task.plan_id, 'draft');
      } else {
        await syncPlanStatus(task.plan_id, connection);
      }
    }
    await connection.commit();

    return ResponseHandler.success(res, null, '生产任务删除成功');
  } catch (error) {
    await connection.rollback();
    logger.error('删除生产任务失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取生产任务详情
 */
exports.getProductionTaskById = async (req, res) => {
  try {
    const { id } = req.params;

    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        pool,
        req,
        'production_task',
        id,
        '无权访问该生产任务',
        { accessMode: 'read' }
      ))
    ) {
      return;
    }

    const task = await TaskRepository.findByIdWithDetails(id);
    if (!task) {
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    const processes = await TaskRepository.findProcessesByTaskId(id);
    const { productionTaskMap } = require('../../../utils/production/productionFieldMap');

    return ResponseHandler.success(
      res,
      productionTaskMap.toApi({
        ...task,
        processes,
      })
    );
  } catch (error) {
    logger.error('获取生产任务详情失败:', error);
    handleError(res, error);
  }
};

/**
 * 更新生产任务进度
 */
exports.updateProductionTaskProgress = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const { id } = req.params;
    await ScopeGuard.ensureAccess(connection, req, 'production_task', id, '无权修改该生产任务', {
      lock: true,
    });
    const { progress, completed_quantity } = mapKeysToSnake(req.body || {});

    const [taskCheck] = await connection.query(
      'SELECT id, code, status, quantity, completed_quantity FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (taskCheck.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    const task = taskCheck[0];
    if (task.status !== TASK_STATUS.IN_PROGRESS) {
      await connection.rollback();
      return ResponseHandler.error(res, '只有生产中的任务可以调整进度', 'INVALID_STATUS', 400);
    }

    const numericProgress = Number(progress);
    if (!Number.isFinite(numericProgress) || numericProgress < 0 || numericProgress > 99) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '进度必须在 0 到 99 之间；完工请走报工/完工流程',
        'VALIDATION_ERROR',
        400
      );
    }

    if (
      completed_quantity !== undefined &&
      Number(completed_quantity) !== Number(task.completed_quantity || 0)
    ) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '完工数量由报工/完工流程自动维护，不能通过进度接口直接修改',
        'VALIDATION_ERROR',
        400
      );
    }

    await connection.query(
      'UPDATE production_tasks SET progress = ? WHERE id = ? AND deleted_at IS NULL',
      [numericProgress, id]
    );

    await connection.commit();

    return ResponseHandler.success(res, null, '生产任务进度更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新生产任务进度失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新生产任务状态
 */
exports.updateProductionTaskStatus = async (req, res) => {
  const connection = await pool.getConnection();
  let transactionStarted = false;

  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const { id } = req.params;
    await ScopeGuard.ensureAccess(
      connection,
      req,
      'production_task',
      id,
      '无权变更该生产任务状态',
      {
        lock: true,
      }
    );
    let status = req.body?.status ?? req.body?.newStatus;

    // 兼容前端的驼峰命名，统一转换为下划线命名
    const originalStatus = status;
    status = dbStatusToApiStatus(status, 'productionTask');

    if (originalStatus !== status) {
      logger.info(`[状态更新] 任务ID: ${id}, 原始状态: ${originalStatus}, 转换后: ${status}`);
    }

    const validStatuses = Object.values(TASK_STATUS);
    if (!validStatuses.includes(status)) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(
        res,
        `无效的状态值: ${req.body.status}`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 完工必须走 completeTask + 终检 + 入库，禁止 PUT 状态直达 completed
    if (status === TASK_STATUS.COMPLETED) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(
        res,
        '禁止通过状态接口直接完工。请使用完工报工(completeTask)，终检通过后再做生产入库。',
        'INVALID_TRANSITION',
        400
      );
    }

    const [taskCheck] = await connection.query(
      `SELECT pt.*, pp.id as plan_id
       FROM production_tasks pt
       LEFT JOIN production_plans pp ON pt.plan_id = pp.id AND pp.deleted_at IS NULL
       WHERE pt.id = ? AND pt.deleted_at IS NULL
       FOR UPDATE`,
      [id]
    );

    if (taskCheck.length === 0) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    const dbStatus = apiStatusToDbStatus(status, 'productionTask');
    logger.info(`[状态转换] 任务ID: ${id}, API状态: ${status}, 数据库状态: ${dbStatus}`);

    const currentStatus = taskCheck[0].status;
    if (['material_partial_issued', 'material_issued'].includes(dbStatus)) {
      throw new BusinessError(
        '发料状态由仓库实际出库结果自动更新，请通过发料流程操作',
        null,
        'MATERIAL_ISSUE_REQUIRED',
        400
      );
    }
    const transitionCheck = validateTaskTransition(currentStatus, dbStatus);
    if (!transitionCheck.valid) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(res, transitionCheck.message, 'INVALID_TRANSITION', 400);
    }

    // 手动请求 inspection：校验工序是否完成，但不自动过检/不计成本/不入账
    if (status === TASK_STATUS.INSPECTION) {
      const [processes] = await connection.query(
        'SELECT COUNT(*) as total, SUM(CASE WHEN status = ? THEN 1 ELSE 0 END) as completed FROM production_processes WHERE task_id = ?',
        [PRODUCTION_STATUS_KEYS.COMPLETED, id]
      );
      const { total, completed } = processes[0];
      if (total > 0 && completed < total) {
        await connection.rollback();
        transactionStarted = false;
        return ResponseHandler.error(
          res,
          `任务还有未完成的工序（${completed}/${total}），请先完成所有工序`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    logger.info(`[执行更新] 任务ID: ${id}, 最终数据库状态: ${dbStatus}`);
    if (dbStatus === 'in_progress') {
      await promoteTaskToInProgress(connection, id);
    } else if (dbStatus === 'inspection') {
      try {
        await promoteTaskToInspection(connection, id, {
          setCompletedQuantityToPlan: false,
          requireOpenInspectionClear: true,
        });
      } catch (inspectionPromoteErr) {
        if (inspectionPromoteErr?.code === 'OPEN_INSPECTIONS') {
          throw new BusinessError(inspectionPromoteErr.message, null, 'OPEN_INSPECTIONS', 400);
        }
        throw inspectionPromoteErr;
      }
    } else {
      await connection.query(
        'UPDATE production_tasks SET status = ? WHERE id = ? AND deleted_at IS NULL',
        [dbStatus, id]
      );
    }

    const taskData = taskCheck[0];
    const planId = taskData.plan_id;

    if (dbStatus === TASK_STATUS.CANCELLED && currentStatus !== TASK_STATUS.CANCELLED && planId) {
      await TaskRepository.decrementPlanPushedQuantity(
        connection,
        planId,
        Number(taskData.quantity) || 0
      );
    }

    // 任务状态更新为生产中时，自动创建首检/过程检单。
    if (status === TASK_STATUS.IN_PROGRESS) {
      try {
        const inspectionResult = await ensureTaskQualityInspections(connection, id);
        logger.info('生产任务首检/过程检单已确保存在', { taskId: id, inspectionResult });
      } catch (inspectionError) {
        logger.error('自动创建首检/过程检验单失败:', inspectionError);
        throw inspectionError;
      }
    }

    // 任务状态更新为待检验或完成时，在事务内创建检验单
    if (status === TASK_STATUS.INSPECTION || status === TASK_STATUS.COMPLETED) {
      try {
        const ensure = await FinalInspectionService.ensureForTask(connection, id, {
          note: '生产任务完成时自动创建',
        });
        logger.info(ensure.created ? '自动创建终检单成功' : '终检单已存在，跳过创建', {
          taskId: id,
          inspectionId: ensure.inspectionId,
        });
      } catch (inspError) {
        logger.error('自动创建检验单失败:', inspError);
        throw inspError;
      }
    }

    // 计划状态同步
    if (planId) {
      await syncPlanStatus(planId, connection);
    }

    // 状态 PUT 仅做生命周期流转与必要的检验单创建。
    // 禁止：自动过检、满产报工、成本核算、成品库存入账（由 completeTask / 入库确认负责）。

    await connection.commit();
    transactionStarted = false;

    return ResponseHandler.success(res, {
      message: '生产任务状态更新成功',
      status,
    });
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch {
        // ignore
      }
    }
    logger.error('更新生产任务状态失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取待办任务列表（用于仪表盘）
 */
exports.getPendingTasks = async (req, res) => {
  try {
    const { limit = 10 } = req.query;

    const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 10, 100));
    const pendingTaskStatuses = [
      PRODUCTION_STATUS_KEYS.PENDING,
      PRODUCTION_STATUS_KEYS.IN_PROGRESS,
    ];
    const scopeClause = await ScopeGuard.applyListScope(req, 'production_task', {
      tableAlias: 'pt',
      ownerAlias: 'production_pending_task_owner_scope',
      accessMode: 'read',
    });

    const query = `
      SELECT
        pt.id,
        pt.code,
        pt.status,
        pt.quantity,
        pt.start_date,
        pt.expected_end_date,
        m.name as productName
      FROM production_tasks pt
      LEFT JOIN materials m ON pt.product_id = m.id
      ${scopeClause.join || ''}
      WHERE pt.deleted_at IS NULL AND pt.status IN (?)${scopeClause.where || ''}
      ORDER BY pt.expected_end_date ASC
      LIMIT ?
    `;

    // LIMIT 使用参数化查询
    const [tasks] = await pool.query(query, [
      pendingTaskStatuses,
      ...(scopeClause.params || []),
      safeLimit,
    ]);
    return ResponseHandler.success(res, tasks);
  } catch (error) {
    logger.error('获取待办任务失败:', error);
    handleError(res, error);
  }
};

/**
 * 完工任务（支持部分完工）
 * @description 记录本次完工数量，累加到 completed_quantity。
 *              当 completed_quantity >= quantity 时，任务状态变为 inspection（待检验）
 */
exports.completeTask = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    const { id } = req.params;
    const { quantity, remark, confirmFullReported } = req.body;
    const numericQuantity = Number(quantity ?? 0);

    if (
      !Number.isFinite(numericQuantity) ||
      numericQuantity < 0 ||
      (numericQuantity === 0 && !confirmFullReported)
    ) {
      return ResponseHandler.error(res, '请输入有效的完工数量', 'VALIDATION_ERROR', 400);
    }

    await connection.beginTransaction();
    await ScopeGuard.ensureAccess(connection, req, 'production_task', id, '无权完工该生产任务', {
      lock: true,
    });
    const warnings = [];

    // 第一性原理防御：获取当前任务信息并开启悲观排他锁，防并发完工超卖
    const [tasks] = await connection.query(
      `SELECT pt.id, pt.code, pt.quantity, pt.completed_quantity, pt.status, pt.plan_id, pt.pause_reason
       FROM production_tasks pt
       WHERE pt.id = ? AND pt.deleted_at IS NULL FOR UPDATE`,
      [id]
    );

    if (tasks.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '任务不存在', 'NOT_FOUND', 404);
    }

    const task = tasks[0];
    if (task.status !== TASK_STATUS.IN_PROGRESS) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '任务必须先进入生产中状态，完成首检/过程检流转后才能完工',
        'INVALID_STATUS',
        400
      );
    }

    if (typeof assertTaskQualityReleased === 'function') {
      await assertTaskQualityReleased(connection, task);
    }

    const totalQuantity = Number(task.quantity) || 0;
    const currentCompleted = Number(task.completed_quantity) || 0;
    const remaining = Math.max(0, totalQuantity - currentCompleted);

    if (numericQuantity === 0 && currentCompleted < totalQuantity) {
      await connection.rollback();
      return ResponseHandler.error(res, '请输入有效的完工数量', 'VALIDATION_ERROR', 400);
    }

    if (numericQuantity > remaining) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `完工数量不能超过剩余数量 ${remaining}`,
        'VALIDATION_ERROR',
        400
      );
    }

    const newCompletedQuantity = currentCompleted + numericQuantity;
    const isFullComplete = newCompletedQuantity >= totalQuantity;

    if (isFullComplete) {
      const [processes] = await connection.query(
        'SELECT status FROM production_processes WHERE task_id = ? FOR UPDATE',
        [id]
      );
      if (
        processes.length &&
        (processes.some((row) => !['completed', 'cancelled'].includes(row.status)) ||
          !processes.some((row) => row.status === 'completed'))
      ) {
        throw new BusinessError(
          '请先完成生产工序，再确认全部完工',
          {
            route: `/production/process?taskId=${id}`,
            buttonText: '去完成工序',
          },
          'PRODUCTION_PROCESSES_REQUIRED',
          409
        );
      }
    }

    // 先写完工数量；满产时经生命周期服务进入待检（状态机 + 首检/过程检守卫）
    await connection.query(
      'UPDATE production_tasks SET completed_quantity = ? WHERE id = ? AND deleted_at IS NULL',
      [newCompletedQuantity, id]
    );

    if (isFullComplete) {
      try {
        await promoteTaskToInspection(connection, id, {
          setCompletedQuantityToPlan: false,
          requireOpenInspectionClear: true,
        });
      } catch (promoteErr) {
        if (promoteErr.code === 'OPEN_INSPECTIONS') {
          throw new BusinessError(promoteErr.message, {
            route: `/quality/process?taskId=${id}`,
            buttonText: '去处理检验单',
          });
        }
        throw promoteErr;
      }
    }

    // 记录完工日志（可选）
    logger.info(
      `任务 ${task.code} 完工 ${quantity} 件，累计 ${newCompletedQuantity}/${totalQuantity}，备注: ${remark || '无'}`
    );

    // 每次完工都按累计未检数量补齐成品检验单（部分完工+尾数全部完工不漏检，且避免与已有全额终检重复）
    try {
      const [existingFinalSummary] = await connection.query(
        `SELECT COUNT(*) AS existing_count, COALESCE(SUM(quantity), 0) AS covered_quantity
         FROM quality_inspections
         WHERE task_id = ? AND inspection_type = 'final' AND deleted_at IS NULL
           AND (status IS NULL OR status != 'cancelled')`,
        [id]
      );
      const existingCount = Number(existingFinalSummary[0]?.existing_count) || 0;
      const coveredQuantity = Number(existingFinalSummary[0]?.covered_quantity) || 0;
      const uncoveredQuantity = Math.max(0, newCompletedQuantity - coveredQuantity);
      const inspectionQty =
        numericQuantity > 0
          ? Math.min(numericQuantity, uncoveredQuantity)
          : existingCount === 0
            ? totalQuantity
            : 0;
      const shouldCreateFinalInspection = inspectionQty > 0;

      // 获取任务详情用于创建检验单（包含单位信息）
      const [taskDetails] = shouldCreateFinalInspection
        ? await connection.query(
            `
        SELECT pt.*, m.name as product_name, m.code as product_code, m.unit_id, u.name as unit_name
        FROM production_tasks pt
        LEFT JOIN materials m ON pt.product_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE pt.id = ? AND pt.deleted_at IS NULL
      `,
            [id]
          )
        : [[]];

      if (shouldCreateFinalInspection && taskDetails.length > 0) {
        const taskDetail = taskDetails[0];
        const templateData = await resolveTemplateData(
          connection,
          'final',
          taskDetail.product_id,
          null
        );

        // 使用 QualityInspection.createInspection 创建成品检验单
        await QualityInspection.createInspection(
          {
            inspection_type: 'final', // 成品检验
            reference_no: task.code, // 关联生产任务编号
            reference_id: id, // 关联生产任务ID
            task_id: id, // 显式传入任务ID
            product_id: taskDetail.product_id,
            product_name: taskDetail.product_name,
            product_code: taskDetail.product_code,
            quantity: inspectionQty, // 本次完工数量
            unit: taskDetail.unit_name || '件', // 单位
            unit_id: taskDetail.unit_id || null, // 单位ID
            batch_no: taskDetail.batch_no || (await generateBatchNo(task.code, connection)),
            planned_date: new Date(), // 计划检验日期（当天）
            inspection_date: new Date(), // 检验日期
            status: PROC_STATUS.PENDING, // 待检验状态
            template_id: templateData.templateId,
            items: templateData.items,
            remark:
              remark ||
              `生产任务 ${task.code} 完工 ${inspectionQty} 件${isFullComplete ? '（全部完工）' : '（部分完工）'}`,
          },
          connection
        );

        logger.info(`任务 ${task.code} 完工 ${inspectionQty} 件，已自动创建成品检验单`);
      }
    } catch (inspectionError) {
      logger.error(`创建检验单失败，完工流程已回滚: ${inspectionError.message}`);
      throw inspectionError;
    }

    // ===== 自动创建/修复报工记录 =====
    try {
      const reportResult = await ProductionLaborService.ensureTaskReport(connection, id, {
        quantity: newCompletedQuantity,
        operatorId: getAuthenticatedUserId(req),
        operatorName: await getCurrentUserName(req),
        remarks: `自动完工生成${remark ? `: ${remark}` : ''}`,
      });
      logger.info(`任务 ${task.code} 自动报工已确保存在，工时: ${reportResult.workHours}h`, {
        reportId: reportResult.reportId,
        created: reportResult.created,
        repaired: reportResult.repaired,
        source: reportResult.source,
      });
    } catch (reportError) {
      // Partial completion can remain in production while the operator
      // supplies a manual hour entry; full completion must have auditable
      // labor hours before the task can proceed to inbound costing.
      if (!isFullComplete && reportError.errorCode === 'PRODUCTION_LABOR_REQUIRED') {
        warnings.push('本次完工已记录，但尚无可审计工时；全部完工前请维护工序定额或补录实际工时。');
        logger.warn(`任务 ${task.code} 部分完工暂不生成自动报工: ${reportError.message}`);
      } else {
        throw reportError;
      }
    }
    // ===== 报工记录结束 =====

    // 使用统一的计划同步服务
    if (isFullComplete && task.plan_id) {
      await syncPlanStatus(task.plan_id, connection);
    }

    const domainEventId = await DomainEventService.enqueue(
      'PRODUCTION_TASK_COMPLETED',
      {
        taskId: parseInt(id, 10),
        taskCode: task.code,
        isFullComplete,
      },
      {
        connection,
        aggregateType: 'production_task',
        aggregateId: id,
        dedupKey: `PRODUCTION_TASK_COMPLETED:${id}:${isFullComplete ? 'full' : 'partial'}`,
      }
    );

    await connection.commit();

    // ===== 异步发射生产完工领域事件（仅本条，不吞积压队列） =====
    DomainEventService.dispatchSoon(domainEventId);
    /*
    setImmediate(() => {
      try {
        const EventBus = require('../../../events/EventBus');
        // legacy direct event emission removed
          taskId: parseInt(id),
          taskCode: task.code,
          isFullComplete: isFullComplete
        });
        logger.info(`[completeTask] 任务 ${task.code} 完工流程数据库事务已提交，已向总线发送核算事件`);
      } catch (emitErr) {
        logger.error(`[completeTask] 触发 PRODUCTION_TASK_COMPLETED 失败:`, emitErr);
      }
    });

    // 如有警告，异步发送管理员通知（不阻断响应）
    */
    if (warnings.length > 0) {
      setImmediate(async () => {
        try {
          await NotificationService.notifyByPermissions(['production:tasks:update'], {
            type: 'warning',
            title: `完工任务 ${task.code} 发现数据缺失`,
            content: warnings.join('\n'),
            link: '/basedata/processes',
            priority: 1,
            sourceType: 'production_complete_warning',
            sourceId: id,
          });
        } catch (notifyErr) {
          logger.warn(`发送管理员通知失败: ${notifyErr.message}`);
        }
      });
    }

    const responseData = {
      taskId: id,
      completedQuantity: newCompletedQuantity,
      totalQuantity: totalQuantity,
      remaining: totalQuantity - newCompletedQuantity,
      isFullComplete,
    };
    if (warnings.length > 0) {
      responseData.warnings = warnings;
    }

    const message =
      warnings.length > 0
        ? isFullComplete
          ? '全部完工，但有注意事项需要处理'
          : `本次完工 ${quantity} 件，但有注意事项需要处理`
        : isFullComplete
          ? '全部完工，已创建检验单'
          : `本次完工 ${quantity} 件`;
    return ResponseHandler.success(res, responseData, message);
  } catch (error) {
    await connection.rollback();
    logger.error('完工失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取生产任务的BOM清单（用于补料选择）
 */
exports.getProductionTaskBom = async (req, res) => {
  try {
    const { id } = req.params;

    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        pool,
        req,
        'production_task',
        id,
        '无权访问该生产任务',
        { accessMode: 'read' }
      ))
    ) {
      return;
    }

    // 1. 获取任务信息
    const [tasks] = await pool.query(
      'SELECT product_id, quantity FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    if (tasks.length === 0) {
      return ResponseHandler.error(res, '生产任务不存在', 'NOT_FOUND', 404);
    }

    const task = tasks[0];
    const productId = task.product_id;

    // 2. 获取已审核的BOM
    const bom = await BomExplosionService.getLatestApprovedBom(productId);

    if (!bom) {
      return ResponseHandler.success(res, [], '该产品尚未关联已审核的BOM');
    }

    const bomId = bom.id;

    // 3. 获取BOM明细及当前实时业务可用库存（含待财务过账变动，跨库位汇总）
    const [bomItems] = await executeWithOperationalFallback(
      pool,
      (includePending) => ({
        sql: `
          SELECT
            bd.material_id,
            m.code as material_code,
            m.name as material_name,
            m.specs as material_specs,
            (bd.quantity / COALESCE(NULLIF(bd.base_quantity, 0), 1)) as unit_usage,
            ((bd.quantity / COALESCE(NULLIF(bd.base_quantity, 0), 1)) * ?) as plan_quantity,
            u.name as unit_name,
            u.id as unit_id,
            COALESCE(s.quantity, 0) as stock_quantity
          FROM bom_details bd
          JOIN materials m ON bd.material_id = m.id
          LEFT JOIN units u ON m.unit_id = u.id
          LEFT JOIN (
            SELECT isb.material_id, SUM(isb.quantity) as quantity
            FROM ${operationalLocationStockSubquery({ includePending })} isb
            GROUP BY isb.material_id
            HAVING SUM(isb.quantity) > 0
          ) s ON m.id = s.material_id
          WHERE bd.bom_id = ?
          ORDER BY m.code
        `,
        params: [task.quantity, bomId],
      }),
      'query'
    );

    ResponseHandler.success(res, bomItems);
  } catch (error) {
    logger.error('获取任务BOM清单失败:', error);
    handleError(res, error);
  }
};
