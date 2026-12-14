/**
 * planController.js
 * @description 生产计划控制器
 * @date 2025-10-16
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { CodeGenerators } = require('../../../utils/codeGenerator');
const { pool } = require('../../../config/db');
const { handleError } = require('./shared/errorHandler');
const { softDelete } = require('../../../utils/softDelete');
const {
  executeWithOperationalFallback,
  operationalMaterialStockSubquery,
} = require('../../../utils/operationalStockSql');
const {
  calculateMaterialRequirementsWithStock,
  calculateAndInsertMaterials,
  resolveBomForProduct,
  summarizePlansMaterialRequirements,
} = require('../../../services/business/MaterialCalculationService');
const {
  PRODUCTION_STATUS_KEYS,
  PRODUCTION_PLAN_STATUS_FLOW,
  getProductionStatusText,
} = require('../../../constants/systemConstants');
const businessConfig = require('../../../config/businessConfig');
const { getCurrentUserName } = require('../../../utils/userHelper');
const { appendPaginationSQL, parsePagination } = require('../../../utils/safePagination');
const PermissionService = require('../../../services/PermissionService');
const { PermissionUtils } = require('../../../utils/authUtils');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { toLocalDateString } = require('../../../utils/dateUtils');

// 日期参数格式化工具函数（统一入口，避免 create / update 各写一遍）
function formatDateParam(dateStr) {
  if (!dateStr) return null;
  return toLocalDateString(dateStr);
}

// 计划状态常量别名
const PLAN_STATUS = businessConfig.status.productionPlan;

const PLAN_STATUS_PERMISSION_MAP = {
  [PRODUCTION_STATUS_KEYS.CANCELLED]: 'production:plans:cancel',
  [PRODUCTION_STATUS_KEYS.COMPLETED]: 'production:plans:close',
};

async function ensurePlanStatusPermission(req, res, targetStatus) {
  const requiredPermission = PLAN_STATUS_PERMISSION_MAP[targetStatus] || 'production:plans:update';
  const userPermissions =
    req.userPermissions || (await PermissionService.getUserPermissions(req.user.id));

  if (
    PermissionUtils.hasAnyPermission(userPermissions, [
      'production:plans:update',
      requiredPermission,
    ])
  ) {
    req.userPermissions = userPermissions;
    return true;
  }

  ResponseHandler.forbidden(res, `权限不足，需要权限 ${requiredPermission}`);
  return false;
}

/**
 * 获取当天的最大序号
 */
exports.getTodayMaxSequence = async (req, res) => {
  try {
    // 使用统一的编号生成工具（仅预览编号，不需要事务）
    const fullCode = await CodeGenerators.generatePlanCode(pool);

    // 提取序号部分（最后3位）
    const sequence = fullCode.slice(-3);

    // 返回完整编号和序号
    ResponseHandler.success(res, {
      sequence,
      fullCode,
    });
  } catch (error) {
    handleError(res, error);
  }
};

/**
 * 获取生产计划列表
 */
exports.getProductionPlans = async (req, res) => {
  try {
    const pagination = parsePagination(req.query.page, req.query.pageSize || req.query.limit, {
      defaultPageSize: 10,
      maxPageSize: 100,
    });
    const code = req.query.code || '';
    const contract_code = req.query.contract_code || '';
    const product = req.query.product || '';
    const keyword = req.query.keyword || req.query.search || ''; // 合并搜索关键词（计划编号/合同编码/产品）
    const startDate = req.query.startDate || '';
    const endDate = req.query.endDate || '';
    const departmentId = req.query.departmentId || req.query.department_id || '';

    const scopeClause = await ScopeGuard.applyListScope(req, 'production_plan', {
      tableAlias: 'pp',
      ownerAlias: 'production_plan_owner_scope',
    });

    // 处理状态参数，确保它是一个非空数组或者为空数组
    let status = [];
    if (req.query.status) {
      if (Array.isArray(req.query.status)) {
        status = req.query.status.filter(Boolean);
      } else if (typeof req.query.status === 'string' && req.query.status.trim() !== '') {
        if (req.query.status.includes(',')) {
          status = req.query.status.split(',').filter(Boolean);
        } else {
          status = [req.query.status.trim()];
        }
      }
    }

    // 构建查询条件
    const conditions = ['pp.deleted_at IS NULL'];
    const params = [];

    // 优先使用 keyword 参数（合并搜索）
    if (keyword) {
      conditions.push(
        '(pp.code LIKE ? OR pp.contract_code LIKE ? OR m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ?)'
      );
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    } else {
      // 兼容旧的分离搜索参数
      if (code) {
        conditions.push('pp.code LIKE ?');
        params.push(`%${code}%`);
      }

      if (contract_code) {
        conditions.push('pp.contract_code LIKE ?');
        params.push(`%${contract_code}%`);
      }

      if (product) {
        conditions.push('(m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ?)');
        params.push(`%${product}%`, `%${product}%`, `%${product}%`);
      }
    }

    if (req.dataYearApplied && req.dataYear) {
      // 全局数据年度筛选：未排程(start_date IS NULL)按创建时间归属年度，已排程按计划起止落在年度内，避免新增未排程计划不可见
      conditions.push(
        '((pp.start_date IS NOT NULL AND pp.start_date >= ? AND COALESCE(pp.end_date, pp.start_date) <= ?) OR (pp.start_date IS NULL AND pp.created_at >= ? AND pp.created_at < ?))'
      );
      params.push(
        req.dataYear.startDate,
        req.dataYear.endDate,
        req.dataYear.startDateTime,
        req.dataYear.endDateTime
      );
    } else {
      if (startDate) {
        conditions.push('pp.start_date >= ?');
        params.push(startDate);
      }

      if (endDate) {
        conditions.push('pp.end_date <= ?');
        params.push(endDate);
      }
    }

    if (departmentId) {
      conditions.push('pp.department_id = ?');
      params.push(departmentId);
    }

    if (status.length > 0) {
      conditions.push(`pp.status IN (${status.map(() => '?').join(',')})`);
      params.push(...status);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const scopedWhereClause = `${whereClause}${scopeClause.where || ''}`;
    const scopedParams = [...params, ...(scopeClause.params || [])];

    // 顶部统计卡片默认排除老系统 NG-* 导入计划（若用户主动搜索 NG- 则纳入统计），列表分页总数保持精确匹配
    const includeLegacyNg = [keyword, code].some((v) => /^NG-/i.test(String(v || '').trim()));
    const nonLegacyPlanCond = includeLegacyNg
      ? '1 = 1'
      : "(pp.code IS NULL OR pp.code NOT LIKE 'NG-%')";
    const statsQuery = `
      SELECT
        COUNT(*) as matched_total,
        COALESCE(SUM(CASE WHEN ${nonLegacyPlanCond} THEN 1 ELSE 0 END), 0) as total,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.DRAFT}' THEN 1 ELSE 0 END), 0) as draft,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.PREPARING}' THEN 1 ELSE 0 END), 0) as preparing,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.MATERIAL_ISSUED}' THEN 1 ELSE 0 END), 0) as materialIssued,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.IN_PROGRESS}' THEN 1 ELSE 0 END), 0) as inProgress,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.INSPECTION}' THEN 1 ELSE 0 END), 0) as inspection,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.WAREHOUSING}' THEN 1 ELSE 0 END), 0) as warehousing,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.COMPLETED}' THEN 1 ELSE 0 END), 0) as completed,
        COALESCE(SUM(CASE WHEN (${nonLegacyPlanCond}) AND pp.status = '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN 1 ELSE 0 END), 0) as cancelled
      FROM production_plans pp
      LEFT JOIN materials m ON pp.product_id = m.id
      ${scopeClause.join || ''}
      ${scopedWhereClause}
    `;

    // 先按当前页 LIMIT/OFFSET 获取基础计划行，避免全表预聚合 production_tasks 和 inventory_ledger
    const baseQuery = appendPaginationSQL(
      `
      SELECT
        pp.id, pp.code, pp.name, pp.start_date, pp.end_date, pp.delivery_date,
        pp.quantity, pp.pushed_quantity, pp.status, pp.remark, pp.created_at, pp.updated_at,
        pp.product_id, pp.contract_code, pp.bom_id, pp.bom_version,
        pp.department_id,
        d.name as department_name,
        m.name as productName,
        m.code as product_code,
        m.specs as specification,
        u.name as unit
      FROM production_plans pp
      LEFT JOIN materials m ON pp.product_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN departments d ON d.id = pp.department_id
      ${scopeClause.join || ''}
      ${scopedWhereClause}
      ORDER BY pp.code DESC
    `,
      pagination.limit,
      pagination.offset
    );

    const [[statsResult], [plans]] = await Promise.all([
      pool.query(statsQuery, scopedParams),
      pool.query(baseQuery, scopedParams),
    ]);

    const rawPlanStats = statsResult[0] || {};
    const total = Number(rawPlanStats.matched_total ?? rawPlanStats.total) || 0;
    const statistics = {
      total: Number(rawPlanStats.total) || 0,
      draft: Number(rawPlanStats.draft) || 0,
      preparing: Number(rawPlanStats.preparing) || 0,
      materialIssued: Number(rawPlanStats.materialIssued) || 0,
      inProgress: Number(rawPlanStats.inProgress) || 0,
      inspection: Number(rawPlanStats.inspection) || 0,
      warehousing: Number(rawPlanStats.warehousing) || 0,
      completed: Number(rawPlanStats.completed) || 0,
      cancelled: Number(rawPlanStats.cancelled) || 0,
    };

    // 仅对当前页命中的 planIds 批量聚合任务进度与齐套库存（基于 inventory_stock_balances）
    const taskStatsMap = new Map();
    const stockStatusMap = new Map();
    if (plans.length > 0) {
      const planIds = plans.map((plan) => plan.id);
      const [[taskStatsRows], [materialStatusRows]] = await Promise.all([
        pool.query(
          `SELECT
             plan_id,
             SUM(CASE WHEN status <> '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN quantity ELSE 0 END) as task_quantity,
             SUM(CASE WHEN status <> '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN completed_quantity ELSE 0 END) as completed_quantity,
             SUM(CASE WHEN status <> '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN 1 ELSE 0 END) as task_count
           FROM production_tasks
           WHERE deleted_at IS NULL AND plan_id IN (?)
           GROUP BY plan_id`,
          [planIds]
        ),
        executeWithOperationalFallback(
          pool,
          (includePending) => ({
            sql: `SELECT
               ppm.plan_id,
               CASE
                 WHEN COUNT(ppm.id) = 0 THEN 'unknown'
                 WHEN SUM(CASE WHEN ppm.required_quantity > COALESCE(inv.stock_qty, 0) THEN 1 ELSE 0 END) > 0 THEN 'shortage'
                 ELSE 'sufficient'
               END as material_stock_status
             FROM production_plan_materials ppm
             LEFT JOIN (
               SELECT s.material_id, s.quantity as stock_qty
               FROM ${operationalMaterialStockSubquery({
                 includePending,
                 respectMaterialLocation: false,
               })} s
             ) inv ON inv.material_id = ppm.material_id
             WHERE ppm.plan_id IN (?)
             GROUP BY ppm.plan_id`,
            params: [planIds],
          }),
          'query'
        ),
      ]);

      for (const row of taskStatsRows) {
        taskStatsMap.set(Number(row.plan_id), row);
      }
      for (const row of materialStatusRows) {
        stockStatusMap.set(Number(row.plan_id), row.material_stock_status);
      }
    }

    // 处理数据格式
    const formattedPlans = plans.map((plan) => {
      const ts = taskStatsMap.get(Number(plan.id));
      const completedQuantity = Number(ts?.completed_quantity) || 0;
      const taskQuantity = Number(ts?.task_quantity) || 0;
      const taskCount = Number(ts?.task_count) || 0;
      const planQty = Number(plan.quantity) || 0;
      let progress = 0;
      if (planQty > 0) {
        progress = Math.min(100, Math.round((completedQuantity / planQty) * 100));
      } else if (plan.status === PRODUCTION_STATUS_KEYS.COMPLETED) {
        progress = 100;
      }

      return {
        ...plan,
        completed_quantity: completedQuantity,
        task_quantity: taskQuantity,
        task_count: taskCount,
        progress,
        material_stock_status: stockStatusMap.get(Number(plan.id)) ?? null,
        productName: plan.productName || '未知产品',
        productCode: plan.product_code || '',
        specification: plan.specification || '',
        unit: plan.unit || '',
        departmentId: plan.department_id || null,
        departmentName: plan.department_name || '',
      };
    });

    ResponseHandler.paginated(
      res,
      formattedPlans,
      total,
      pagination.page,
      pagination.pageSize,
      '查询成功',
      { statistics }
    );
  } catch (error) {
    logger.error('获取生产计划列表失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取生产计划物料清单（包含智能分析）
 */
exports.getPlanMaterials = async (req, res) => {
  try {
    const { id } = req.params;

    // 获取计划基本信息（直接使用计划表上已存储的 bom_id，不再内联子查询）
    const [planCheck] = await pool.query(
      `SELECT pp.id, pp.product_id, pp.quantity, pp.bom_id
       FROM production_plans pp
       WHERE pp.id = ? AND pp.deleted_at IS NULL`,
      [id]
    );

    if (planCheck.length === 0) {
      return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(pool, req, 'production_plan', id))) {
      return ResponseHandler.forbidden(res, '无权访问该生产计划');
    }

    const plan = planCheck[0];

    // 如果计划未绑定 BOM，尝试通过统一 API 补充
    let bomId = plan.bom_id;
    if (!bomId) {
      try {
        const resolved = await resolveBomForProduct(plan.product_id, null, pool);
        bomId = resolved.bomId;
      } catch {
        // 产品无 BOM，返回已存储的物料需求（实时查询含待过账可用库存）
        const [materials] = await executeWithOperationalFallback(
          pool,
          (includePending) => ({
            sql: `SELECT
              ppm.id,
              ppm.material_id,
              m.code,
              m.name,
              m.specs as specification,
              m.unit_id,
              u.name as unit,
              ppm.level,
              ppm.required_quantity,
              COALESCE(inv.quantity, 0) as stock_quantity
            FROM production_plan_materials ppm
            JOIN materials m ON ppm.material_id = m.id
            LEFT JOIN units u ON m.unit_id = u.id
            LEFT JOIN ${operationalMaterialStockSubquery({
              includePending,
              respectMaterialLocation: true,
            })} inv ON inv.material_id = m.id
            WHERE ppm.plan_id = ?
            ORDER BY ppm.level ASC, m.code`,
            params: [id],
          }),
          'query'
        );
        return ResponseHandler.success(res, materials);
      }
    }

    // 调用全链路MRP引擎实时核算剩余物料
    const materialRequirements = await calculateMaterialRequirementsWithStock(
      plan.product_id,
      bomId,
      plan.quantity,
      id
    );

    // 统一返回字段命名（蛇形命名，与数据库一致）
    const formattedMaterials = materialRequirements.map((material) => ({
      id: material.materialId,
      material_id: material.materialId,
      code: material.code,
      name: material.name,
      specification: material.specification,
      unit: material.unit,
      level: material.level,
      bom_path: material.bomPath,
      bom_paths: material.bomPaths,
      parent_material_id: material.parentMaterialId,
      source_bom_ids: material.sourceBomIds,
      is_leaf: material.isLeaf,
      required_quantity: material.requiredQuantity,
      stock_quantity: material.stockQuantity,
      available_quantity: material.availableQuantity,
      substitution_info: material.substitutionInfo,
    }));

    ResponseHandler.success(res, formattedMaterials);
  } catch (error) {
    logger.error('获取生产计划物料需求失败:', error);
    handleError(res, error);
  }
};

/**
 * 批量汇总多条生产计划的物料需求与缺料情况
 */
exports.getPlansMaterialSummary = async (req, res) => {
  try {
    const rawIds = req.body?.planIds ?? req.body?.ids ?? [];
    const planIds = [
      ...new Set(
        (Array.isArray(rawIds) ? rawIds : [])
          .map((value) => Number(value))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];

    if (!planIds.length) {
      return ResponseHandler.error(res, '请至少选择一条生产计划', 'VALIDATION_ERROR', 400);
    }
    if (planIds.length > 200) {
      return ResponseHandler.error(
        res,
        '单次最多同时汇总 200 条生产计划',
        'VALIDATION_ERROR',
        400
      );
    }

    if (
      !(await ScopeGuard.denyUnlessAllAccess(
        res,
        pool,
        req,
        'production_plan',
        planIds,
        '包含无权查看的生产计划'
      ))
    ) {
      return;
    }

    const summary = await summarizePlansMaterialRequirements(planIds);
    ResponseHandler.success(res, summary);
  } catch (error) {
    logger.error('批量汇总生产计划物料需求失败:', error);
    handleError(res, error);
  }
};

/**
 * 获取生产计划详情
 */
exports.getProductionPlanById = async (req, res) => {
  try {
    const { id } = req.params;

    // 查询计划基本信息，包含产品规格和合同编码
    const [plans] = await pool.query(
      `
      SELECT pp.id, pp.code, pp.name, pp.start_date, pp.end_date, pp.delivery_date,
             pp.quantity, pp.pushed_quantity, pp.status, pp.remark,
             pp.product_id, pp.contract_code, pp.bom_id, pp.bom_version,
             pp.department_id, d.name as department_name,
             pp.created_at, pp.updated_at,
             COALESCE(ts.completed_quantity, 0) as completed_quantity,
             COALESCE(ts.task_quantity, 0) as task_quantity,
             COALESCE(ts.task_count, 0) as task_count,
             CASE
               WHEN pp.quantity > 0 THEN LEAST(100, ROUND((COALESCE(ts.completed_quantity, 0) / pp.quantity) * 100))
               WHEN pp.status = '${PRODUCTION_STATUS_KEYS.COMPLETED}' THEN 100
               ELSE 0
             END as progress,
             m.name as productName,
             m.code as product_code,
             m.specs as specification,
             u.name as unit
      FROM production_plans pp
      LEFT JOIN (
        SELECT
          plan_id,
          SUM(CASE WHEN status <> '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN quantity ELSE 0 END) as task_quantity,
          SUM(CASE WHEN status <> '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN completed_quantity ELSE 0 END) as completed_quantity,
          SUM(CASE WHEN status <> '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN 1 ELSE 0 END) as task_count
        FROM production_tasks
        WHERE deleted_at IS NULL
        GROUP BY plan_id
      ) ts ON ts.plan_id = pp.id
      LEFT JOIN materials m ON pp.product_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN departments d ON d.id = pp.department_id
      WHERE pp.id = ? AND pp.deleted_at IS NULL
    `,
      [id]
    );

    if (plans.length === 0) {
      return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(pool, req, 'production_plan', id))) {
      return ResponseHandler.forbidden(res, '无权查看该生产计划');
    }

    const plan = plans[0];

    // 查询计划的物料需求，包含规格信息
    const [materials] = await pool.query(
      `
      SELECT ppm.id, ppm.plan_id, ppm.material_id, ppm.required_quantity,
             ppm.stock_quantity, ppm.level, ppm.gross_required_quantity,
             ppm.issue_quantity, ppm.shortage_quantity,
             m.code,
             m.name,
             m.specs as specification,
             u.name as unit
      FROM production_plan_materials ppm
      LEFT JOIN materials m ON ppm.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      WHERE ppm.plan_id = ?
    `,
      [id]
    );

    ResponseHandler.success(res, {
      ...plan,
      materials,
    });
  } catch (error) {
    handleError(res, error);
  }
};

/**
 * 创建生产计划
 */
exports.createProductionPlan = async (req, res) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const body = mapKeysToSnake(req.body || {});
    const {
      code: inputCode,
      name,
      start_date,
      end_date,
      delivery_date,
      product_id: productId,
      quantity,
      contract_code,
      bom_id: bomId,
      department_id: departmentId,
    } = body;
    let code = inputCode;

    // === 必填字段与业务规则校验 ===
    if (!productId) {
      await connection.rollback();
      return ResponseHandler.error(res, '产品ID为必填项', 'VALIDATION_ERROR', 400);
    }
    if (!quantity || Number(quantity) <= 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产数量必须大于0', 'VALIDATION_ERROR', 400);
    }
    if (!name || !name.trim()) {
      await connection.rollback();
      return ResponseHandler.error(res, '计划名称为必填项', 'VALIDATION_ERROR', 400);
    }
    // start_date 和 end_date 可选，排程后自动反写

    // 校验产品是否存在
    const [productCheck] = await connection.query(
      'SELECT id FROM materials WHERE id = ? AND deleted_at IS NULL',
      [productId]
    );
    if (productCheck.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '指定的产品不存在', 'NOT_FOUND', 400);
    }

    // 如果没有传code，使用统一的PP前缀生成
    if (!code) {
      code = await CodeGenerators.generatePlanCode(connection);
      logger.info(`自动生成生产计划编号: ${code}`);
    } else {
      // 如果传入了code，检查是否已存在
      const [existingPlan] = await connection.query(
        'SELECT id FROM production_plans WHERE code = ?',
        [code]
      );

      if (existingPlan.length > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `生产计划编号 ${code} 已存在，请使用其他编号`,
          'DUPLICATE_CODE',
          400
        );
      }
    }

    const formattedStartDate = formatDateParam(start_date);
    const formattedEndDate = formatDateParam(end_date);
    const formattedDeliveryDate = formatDateParam(delivery_date);

    // 通过统一 API 解析 BOM 版本信息
    const { bomId: resolvedBomId, bomVersion: resolvedBomVersion } = await resolveBomForProduct(
      productId,
      bomId,
      connection
    );

    const TaskRepository = require('../../../repositories/TaskRepository');
    const ownerStamp = ScopeGuard.tryStampOwner(req, 'production_plan');
    const group = await TaskRepository.resolveProductionGroup(connection, { productId });
    const assignedDepartmentId = Number(departmentId) || group.departmentId || null;

    // 插入生产计划（包含 BOM 信息）
    const [result] = await connection.query(
      `
      INSERT INTO production_plans
      (code, name, start_date, end_date, delivery_date, product_id, quantity, contract_code, bom_id, bom_version, status, department_id, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
    `,
      [
        code,
        name,
        formattedStartDate,
        formattedEndDate,
        formattedDeliveryDate,
        productId,
        quantity,
        contract_code || null,
        resolvedBomId,
        resolvedBomVersion,
        assignedDepartmentId,
        ownerStamp.created_by,
      ]
    );

    const planId = result.insertId;

    logger.info(
      `生产计划 ${code} 创建成功, BOM: id=${resolvedBomId}, version=${resolvedBomVersion}`
    );

    // 计算并插入物料需求（BOM 已确定，传入 resolvedBomId 确保一致）
    await calculateAndInsertMaterials(connection, planId, productId, quantity, resolvedBomId);

    // 记录创建日志
    const operator = await getCurrentUserName(req);
    await connection.query(
      `INSERT INTO production_plan_logs (plan_id, action, to_status, operator, remark)
       VALUES (?, 'create', 'draft', ?, ?)`,
      [planId, operator, `创建生产计划 ${code}`]
    );

    await connection.commit();

    ResponseHandler.success(
      res,
      {
        id: planId,
        message: '生产计划创建成功',
      },
      '创建成功',
      201
    );
  } catch (error) {
    await connection.rollback();
    logger.error('创建生产计划失败:', error);

    // 根据错误类型返回不同的错误信息
    if (error.code === 'ER_DUP_ENTRY') {
      const match = error.message.match(/Duplicate entry '([^']+)'/);
      const duplicateCode = match ? match[1] : '';
      return ResponseHandler.error(
        res,
        `生产计划编号 ${duplicateCode} 已存在，请使用其他编号或留空自动生成`,
        'DUPLICATE_CODE',
        400
      );
    }
    // resolveBomForProduct / calculateAndInsertMaterials 抛出的业务错误直接透传
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新生产计划
 */
exports.updateProductionPlan = async (req, res) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const {
      name,
      start_date,
      end_date,
      delivery_date,
      product_id: productId,
      quantity,
      pushed_quantity,
      contract_code,
      bom_id: bomId,
      department_id: departmentId,
    } = mapKeysToSnake(req.body || {});

    // 处理日期格式
    const formattedStartDate = formatDateParam(start_date);
    const formattedEndDate = formatDateParam(end_date);
    const formattedDeliveryDate = formatDateParam(delivery_date);

    // 检查计划状态
    const [plans] = await connection.query(
      'SELECT status, quantity FROM production_plans WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (plans.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(connection, req, 'production_plan', id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权修改该生产计划');
    }

    // 如果只是更新pushed_quantity（下推数量追踪），允许任何状态，但禁止小于实际有效子任务数量总和
    if (pushed_quantity !== undefined && Object.keys(req.body).length === 1) {
      const currentQuantity = Number(plans[0].quantity) || 0;
      // pushed_quantity 为增量值时的目标值
      const targetPushed = Number(pushed_quantity);
      if (!Number.isFinite(targetPushed) || targetPushed < 0) {
        await connection.rollback();
        return ResponseHandler.error(res, '下推数量不能为负数', 'VALIDATION_ERROR', 400);
      }
      if (targetPushed > currentQuantity) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `下推数量(${targetPushed})不能超过计划总数量(${currentQuantity})`,
          'EXCEEDED_QUANTITY',
          400
        );
      }

      const [activeTaskTotals] = await connection.query(
        `SELECT COALESCE(SUM(quantity), 0) AS active_pushed
           FROM production_tasks
          WHERE plan_id = ?
            AND deleted_at IS NULL
            AND status <> 'cancelled'
          FOR UPDATE`,
        [id]
      );
      const activePushed =
        Number(Array.isArray(activeTaskTotals) ? activeTaskTotals[0]?.active_pushed : 0) || 0;
      if (targetPushed + 0.0001 < activePushed) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `已下推数量(${targetPushed})不能小于当前有效子任务数量总和(${activePushed})`,
          'VALIDATION_ERROR',
          400
        );
      }

      await connection.query(
        'UPDATE production_plans SET pushed_quantity = ? WHERE id = ? AND deleted_at IS NULL',
        [targetPushed, id]
      );

      await connection.commit();
      return ResponseHandler.success(res, { pushed_quantity: targetPushed }, '已下推数量更新成功');
    }

    // 其他字段只能在草稿状态修改
    if (plans[0].status !== 'draft') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能修改草稿状态的生产计划', 'VALIDATION_ERROR', 400);
    }
    if (!productId) {
      await connection.rollback();
      return ResponseHandler.error(res, '产品ID为必填项', 'VALIDATION_ERROR', 400);
    }
    if (!quantity || Number(quantity) <= 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产数量必须大于0', 'VALIDATION_ERROR', 400);
    }
    if (!name || !String(name).trim()) {
      await connection.rollback();
      return ResponseHandler.error(res, '计划名称为必填项', 'VALIDATION_ERROR', 400);
    }

    // 通过统一 API 解析 BOM 版本信息
    const { bomId: resolvedBomId, bomVersion: resolvedBomVersion } = await resolveBomForProduct(
      productId,
      bomId,
      connection
    );

    // 更新生产计划（包含 BOM 信息），不更新编号
    await connection.query(
      `
      UPDATE production_plans
      SET name = ?, start_date = ?, end_date = ?, delivery_date = ?, product_id = ?, quantity = ?, contract_code = ?, bom_id = ?, bom_version = ?, department_id = ?
      WHERE id = ? AND deleted_at IS NULL
    `,
      [
        name,
        formattedStartDate,
        formattedEndDate,
        formattedDeliveryDate,
        productId,
        quantity,
        contract_code || null,
        resolvedBomId,
        resolvedBomVersion,
        Number(departmentId) || null,
        id,
      ]
    );

    // 删除原有物料需求
    await connection.query('DELETE FROM production_plan_materials WHERE plan_id = ?', [id]);

    // 重新计算并插入物料需求（BOM 已确定）
    await calculateAndInsertMaterials(connection, id, productId, quantity, resolvedBomId);

    await connection.commit();

    ResponseHandler.success(res, null, '生产计划更新成功');
  } catch (error) {
    await connection.rollback();
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 删除生产计划
 */
exports.deleteProductionPlan = async (req, res) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const { id } = req.params;

    // 检查计划状态
    const [plans] = await connection.query(
      'SELECT status FROM production_plans WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (plans.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(connection, req, 'production_plan', id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权删除该生产计划');
    }

    if (plans[0].status !== 'draft') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能删除草稿状态的生产计划', 'VALIDATION_ERROR', 400);
    }

    // 删除物料需求（子表硬删除）
    await connection.query('DELETE FROM production_plan_materials WHERE plan_id = ?', [id]);

    // ✅ 软删除生产计划主表
    await softDelete(connection, 'production_plans', 'id', id);

    await connection.commit();

    ResponseHandler.success(res, null, '生产计划删除成功');
  } catch (error) {
    await connection.rollback();
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新生产计划状态
 */
exports.updateProductionPlanStatus = async (req, res) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const status = req.body?.status ?? req.body?.newStatus;

    // 验证状态值是否有效（使用统一状态流转规则的 key 集合）
    const validStatuses = Object.keys(PRODUCTION_PLAN_STATUS_FLOW);
    if (!validStatuses.includes(status)) {
      await connection.rollback();
      return ResponseHandler.error(res, '无效的状态值', 'VALIDATION_ERROR', 400);
    }

    if (!(await ensurePlanStatusPermission(req, res, status))) {
      await connection.rollback();
      return;
    }

    // 检查生产计划是否存在（使用 FOR UPDATE 加行级锁防止并发）
    const [plans] = await connection.query(
      'SELECT id, status, version FROM production_plans WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (plans.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '生产计划不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(connection, req, 'production_plan', id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权变更该生产计划状态');
    }

    const currentStatus = plans[0].status;
    const allowedTargets = PRODUCTION_PLAN_STATUS_FLOW[currentStatus] || [];

    if (!allowedTargets.includes(status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `不允许从「${getProductionStatusText(currentStatus)}」变更为「${getProductionStatusText(status)}」`,
        'INVALID_STATE_TRANSITION',
        400
      );
    }
    // 手动推进时检查关联任务状态（给出警告但不阻止）
    if (status !== PLAN_STATUS.CANCELLED && status !== PLAN_STATUS.DRAFT) {
      const [taskStats] = await connection.query(
        `SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = '${PRODUCTION_STATUS_KEYS.COMPLETED}' THEN 1 ELSE 0 END) as completed_count,
          SUM(CASE WHEN status = '${PRODUCTION_STATUS_KEYS.INSPECTION}' THEN 1 ELSE 0 END) as inspection_count,
          SUM(CASE WHEN status = '${PRODUCTION_STATUS_KEYS.IN_PROGRESS}' THEN 1 ELSE 0 END) as in_progress_count,
          SUM(CASE WHEN status = '${PRODUCTION_STATUS_KEYS.CANCELLED}' THEN 1 ELSE 0 END) as cancelled_count
        FROM production_tasks WHERE plan_id = ? AND deleted_at IS NULL`,
        [id]
      );

      const stats = taskStats[0];
      const activeTotal = stats.total - stats.cancelled_count;

      // 统一使用状态常量
      if (
        status === PRODUCTION_STATUS_KEYS.COMPLETED &&
        activeTotal > 0 &&
        stats.completed_count < activeTotal
      ) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `还有 ${activeTotal - stats.completed_count} 个任务未完成，无法将计划标记为已完成`,
          'TASK_NOT_READY',
          400
        );
      }
    }

    // Cancelling a shared plan also mutates its tasks. Authorize every locked
    // child before changing either the plan or any other workshop's task.
    if (status === PLAN_STATUS.CANCELLED) {
      const [childTasks] = await connection.query(
        `SELECT id FROM production_tasks WHERE plan_id = ? AND deleted_at IS NULL
         AND status NOT IN (?, ?) FOR UPDATE`,
        [id, PRODUCTION_STATUS_KEYS.COMPLETED, PRODUCTION_STATUS_KEYS.CANCELLED]
      );
      if (
        childTasks.length &&
        !(await ScopeGuard.denyUnlessAllAccess(
          res,
          connection,
          req,
          'production_task',
          childTasks.map((task) => task.id),
          '生产计划包含无权取消的生产任务',
          { lock: true }
        ))
      ) {
        await connection.rollback();
        return;
      }
    }

    // 更新生产计划状态（乐观锁 + 版本号递增）
    const currentVersion = plans[0].version || 1;
    const [updateResult] = await connection.query(
      'UPDATE production_plans SET status = ?, version = version + 1 WHERE id = ? AND version = ? AND deleted_at IS NULL',
      [status, id, currentVersion]
    );

    if (updateResult.affectedRows === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '计划已被其他用户修改，请刷新后重试', 'CONFLICT', 409);
    }

    // 记录状态变更日志
    const operator = await getCurrentUserName(req);
    await connection.query(
      `INSERT INTO production_plan_logs (plan_id, action, from_status, to_status, operator, remark)
       VALUES (?, 'status_change', ?, ?, ?, ?)`,
      [id, currentStatus, status, operator, `状态变更: ${currentStatus} → ${status}`]
    );

    // 取消计划时，同步取消关联的未完成任务
    if (status === PLAN_STATUS.CANCELLED) {
      const [cancelResult] = await connection.query(
        `UPDATE production_tasks SET status = ?
         WHERE plan_id = ? AND deleted_at IS NULL AND status NOT IN (?, ?)`,
        [
          PRODUCTION_STATUS_KEYS.CANCELLED,
          id,
          PRODUCTION_STATUS_KEYS.COMPLETED,
          PRODUCTION_STATUS_KEYS.CANCELLED,
        ]
      );
      if (cancelResult.affectedRows > 0) {
        logger.info(`计划 ${id} 取消，同步取消 ${cancelResult.affectedRows} 个关联任务`);
      }
    }

    // 如果状态更新为已发料，必须确保关联的出库单在仓库端已经全部完成
    if (status === PLAN_STATUS.MATERIAL_ISSUED) {
      const [outbounds] = await connection.query(
        'SELECT id, status, outbound_no FROM inventory_outbound WHERE reference_id = ? AND reference_type = "production_plan" AND deleted_at IS NULL',
        [id]
      );

      if (outbounds.length > 0) {
        // 统一使用状态常量
        const incompleteOutbounds = outbounds.filter(
          (ob) => ob.status !== PRODUCTION_STATUS_KEYS.COMPLETED
        );

        if (incompleteOutbounds.length > 0) {
          await connection.rollback();
          const pns = incompleteOutbounds.map((ob) => ob.outbound_no).join(', ');
          return ResponseHandler.error(
            res,
            `生产计划包含未完成的出库单 (${pns})，请先在库存模块完成出库操作后再重试变更状态！`,
            'INCOMPLETE_OUTBOUND',
            400
          );
        }
        // 如果全部完成，则允许状态推进，不做任何事情（剥离了原先危险的裸更新代码）
      }
    }

    await connection.commit();

    ResponseHandler.success(res, { status }, '生产计划状态更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新生产计划状态失败:', error);
    handleError(res, error);
  } finally {
    connection.release();
  }
};

/**
 * 仪表盘：获取生产计划列表（简化版）
 */
exports.getDashboardProductionPlans = async (req, res) => {
  try {
    const { limit = 10 } = req.query;

    const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 10, 100));

    const dashboardStatuses = [
      PRODUCTION_STATUS_KEYS.IN_PROGRESS,
      PRODUCTION_STATUS_KEYS.PREPARING,
    ];

    const scopeClause = await ScopeGuard.applyListScope(req, 'production_plan', {
      tableAlias: 'pp',
      ownerAlias: 'production_plan_dashboard_owner_scope',
    });

    const baseQuery = `
      SELECT
        pp.id,
        pp.code,
        pp.name,
        pp.status,
        pp.start_date,
        pp.end_date,
        pp.quantity,
        pp.product_id,
        m.name as productName,
        m.code as productCode,
        m.specs as specification,
        u.name as unit
      FROM production_plans pp
      LEFT JOIN materials m ON pp.product_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      ${scopeClause.join || ''}
      WHERE pp.deleted_at IS NULL AND pp.status IN (?)${scopeClause.where || ''}
      ORDER BY pp.code DESC
    `;
    const query = appendPaginationSQL(baseQuery, safeLimit, 0);

    const [plans] = await pool.query(query, [dashboardStatuses, ...(scopeClause.params || [])]);
    ResponseHandler.success(res, plans);
  } catch (error) {
    logger.error('获取仪表盘生产计划失败:', error);
    handleError(res, error);
  }
};
