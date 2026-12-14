/**
 * salesPackingController.js
 * @description 销售装箱单控制器
 * @version 1.1.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');

const db = require('../../../config/db');
const PackingListService = require('../../../services/business/PackingListService');
const BusinessError = require('../../../utils/BusinessError');
const DocumentLinkService = require('../../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');

const { CodeGenerators } = require('../../../utils/codeGenerator');
const { resolveActorLabel, getRequestActorLabel } = require('../../../utils/userUtils');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const Precision = require('../../../utils/precision');
const TaskRepository = require('../../../repositories/TaskRepository');
const { toLocalDateString } = require('../../../utils/dateUtils');

async function assertPackingListWriteAccess(req, packingListId) {
  const [[row]] = await db.pool.execute(
    'SELECT id, sales_order_id, created_by_user_id FROM packing_lists WHERE id = ? AND deleted_at IS NULL LIMIT 1',
    [packingListId]
  );
  if (!row) return true;
  if (row.created_by_user_id != null) {
    return ScopeGuard.assertAccess(db.pool, req, 'packing_list', packingListId);
  }
  if (row.sales_order_id != null) {
    return ScopeGuard.assertAccess(db.pool, req, 'sales_order', row.sales_order_id);
  }
  return ScopeGuard.assertAccess(db.pool, req, 'packing_list', packingListId);
}

async function generatePurchaseRequisitionNo(connection) {
  return await CodeGenerators.generatePurchaseRequisitionCode(connection);
}

// 添加新的控制器方法

exports.getPackingLists = async (req, res) => {
  try {
    const {
      page = 1,
      pageSize,
      limit,
      search: rawSearch = '',
      keyword = '',
      status = '',
      startDate = '',
      endDate = '',
      customerId = '',
      sort = 'packingListNo',
      order = 'desc',
    } = req.query;
    const search = rawSearch || keyword || '';

    // 确保分页参数是有效的数字
    const currentPage = Math.max(1, parseInt(page) || 1);
    const currentPageSize = Math.max(1, Math.min(100, parseInt(pageSize ?? limit, 10) || 20));
    const offset = (currentPage - 1) * currentPageSize;

    const scopeClause = await ScopeGuard.applyListScope(req, 'packing_list', {
      tableAlias: 'pl',
      ownerAlias: 'packing_list_owner_scope',
      accessMode: 'read',
    });

    const whereConditions = ['pl.deleted_at IS NULL'];
    const queryParams = [...scopeClause.params];
    if (scopeClause.where) {
      whereConditions.push(scopeClause.where.replace(/^\s*AND\s+/i, ''));
    }

    // 搜索条件
    if (search) {
      whereConditions.push(
        `(pl.packing_list_no LIKE ? OR pl.customer_name LIKE ? OR pl.sales_order_no LIKE ?
          OR EXISTS (SELECT 1 FROM packing_list_details d WHERE d.packing_list_id = pl.id
                     AND (d.product_name LIKE ? OR d.product_code LIKE ?)))`
      );
      queryParams.push(...Array(5).fill(`%${search}%`));
    }

    // 状态筛选
    if (status) {
      whereConditions.push('pl.status = ?');
      queryParams.push(status);
    }

    // 客户筛选
    if (customerId) {
      whereConditions.push('pl.customer_id = ?');
      queryParams.push(parseInt(customerId));
    }

    // 日期范围筛选
    if (startDate) {
      whereConditions.push('pl.packing_date >= ?');
      queryParams.push(startDate);
    }
    if (endDate) {
      whereConditions.push('pl.packing_date <= ?');
      queryParams.push(endDate);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')} ` : '';

    const sortColumn =
      {
        packingListNo: 'pl.packing_list_no',
        packingDate: 'pl.packing_date',
        createdAt: 'pl.created_at',
      }[sort] || 'pl.packing_list_no';
    const direction = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    // Sort identifiers come only from the allowlist above.
    const sql = `
      SELECT
      pl.*,
        COALESCE(pl.customer_name, '') as customer_name,
        COALESCE(pl.sales_order_no, '') as sales_order_no
      FROM packing_lists pl
      ${scopeClause.join}
      ${whereClause}
      ORDER BY ${sortColumn} ${direction}, pl.id ${direction}
      LIMIT ${currentPageSize} OFFSET ${offset}
      `;

    const [rows] =
      queryParams.length > 0 ? await db.pool.execute(sql, queryParams) : await db.pool.execute(sql);

    // 获取总数
    const countSql = `
      SELECT COUNT(*) as total
      FROM packing_lists pl
      ${scopeClause.join}
      ${whereClause}
      `;

    const [countResult] =
      queryParams.length > 0
        ? await db.pool.execute(countSql, queryParams)
        : await db.pool.execute(countSql);

    // 获取统计数据
    const [statsResult] = await db.pool.execute(
      `
      SELECT
      COUNT(*) as total_lists,
        COALESCE(SUM(pl.total_boxes), 0) as total_boxes,
        COALESCE(SUM(pl.total_quantity), 0) as total_quantity,
        SUM(CASE WHEN pl.status = 'draft' THEN 1 ELSE 0 END) as draft_count,
        SUM(CASE WHEN pl.status = 'confirmed' THEN 1 ELSE 0 END) as confirmed_count,
        SUM(CASE WHEN pl.status = 'packing' THEN 1 ELSE 0 END) as packing_count,
        SUM(CASE WHEN pl.status = 'completed' THEN 1 ELSE 0 END) as completed_count,
        SUM(CASE WHEN pl.status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_count
      FROM packing_lists pl
      ${scopeClause.join}
      WHERE pl.deleted_at IS NULL${scopeClause.where}
        `,
      scopeClause.params
    );

    return ResponseHandler.paginated(
      res,
      rows,
      countResult[0].total,
      currentPage,
      currentPageSize,
      undefined,
      {
        data: rows,
        statistics: statsResult[0],
      }
    );
  } catch (error) {
    logger.error('获取装箱单列表失败:', error);
    ResponseHandler.error(res, '获取装箱单列表失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取装箱单详情
 */

exports.getPackingList = async (req, res) => {
  try {
    const { id } = req.params;
    if (
      !(await ScopeGuard.assertAccess(db.pool, req, 'packing_list', id, {
        accessMode: 'read',
      }))
    ) {
      return ResponseHandler.error(res, '无权访问该装箱单或记录不存在', 'FORBIDDEN', 403);
    }

    // 获取装箱单基本信息
    const [packingListRows] = await db.pool.execute(
      `
      SELECT
      pl.*,
        c.name as customer_name, c.code as customer_code,
        so.order_no as sales_order_no, so.total_amount AS order_amount
      FROM packing_lists pl
      LEFT JOIN customers c ON pl.customer_id = c.id
      LEFT JOIN sales_orders so ON pl.sales_order_id = so.id AND so.deleted_at IS NULL
      WHERE pl.id = ? AND pl.deleted_at IS NULL
        `,
      [id]
    );

    if (packingListRows.length === 0) {
      return ResponseHandler.error(res, '装箱单不存在', 'NOT_FOUND', 404);
    }

    const packingList = packingListRows[0];

    // 获取装箱单明细
    const [detailRows] = await db.pool.execute(
      `
      SELECT
      pld.*,
        u.name as unit_name, u.code as unit_code
      FROM packing_list_details pld
      LEFT JOIN units u ON pld.unit_id = u.id
      WHERE pld.packing_list_id = ?
        ORDER BY pld.id
          `,
      [id]
    );

    packingList.details = detailRows;

    return ResponseHandler.success(res, packingList);
  } catch (error) {
    logger.error('获取装箱单详情失败:', error);
    ResponseHandler.error(res, '获取装箱单详情失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 创建装箱单
 */

exports.createPackingList = async (req, res) => {
  try {
    const actorUserId = req.user ? getAuthenticatedUserId(req) : null;
    const result = await PackingListService.create(
      req.body,
      getRequestActorLabel(req),
      actorUserId
    );
    return ResponseHandler.success(res, result, '装箱单创建成功', 201);
  } catch (error) {
    return BusinessError.handleError(res, error, '创建装箱单失败', ResponseHandler);
  }
};

exports.updatePackingList = async (req, res) => {
  try {
    if (!(await assertPackingListWriteAccess(req, req.params.id))) {
      return ResponseHandler.forbidden(res, '无权修改该装箱单');
    }
    const result = await PackingListService.update(
      req.params.id,
      req.body,
      getRequestActorLabel(req)
    );
    return ResponseHandler.success(res, result, '装箱单更新成功');
  } catch (error) {
    return BusinessError.handleError(res, error, '更新装箱单失败', ResponseHandler);
  }
};

exports.deletePackingList = async (req, res) => {
  try {
    if (!(await assertPackingListWriteAccess(req, req.params.id))) {
      return ResponseHandler.forbidden(res, '无权删除该装箱单');
    }
    await PackingListService.delete(req.params.id);
    return ResponseHandler.success(res, null, '装箱单删除成功');
  } catch (error) {
    return BusinessError.handleError(res, error, '删除装箱单失败', ResponseHandler);
  }
};

exports.updatePackingListStatus = async (req, res) => {
  try {
    if (!(await assertPackingListWriteAccess(req, req.params.id))) {
      return ResponseHandler.forbidden(res, '无权变更该装箱单状态');
    }
    const result = await PackingListService.changeStatus(
      req.params.id,
      req.body.status,
      getRequestActorLabel(req),
      req.body.remark
    );
    return ResponseHandler.success(res, result, '装箱单状态已更新');
  } catch (error) {
    return BusinessError.handleError(res, error, '更新装箱单状态失败', ResponseHandler);
  }
};

/**
 * 导出销售订单
 */

exports.getPackingListStatistics = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const scopeClause = await ScopeGuard.applyListScope(req, 'packing_list', {
      tableAlias: 'pl',
      ownerAlias: 'packing_list_stats_scope',
      accessMode: 'read',
    });

    let dateCondition = `${scopeClause.join} WHERE pl.deleted_at IS NULL${scopeClause.where}`;
    const queryParams = [...scopeClause.params];

    if (startDate && endDate) {
      dateCondition += ' AND pl.packing_date BETWEEN ? AND ?';
      queryParams.push(startDate, endDate);
    } else if (startDate) {
      dateCondition += ' AND pl.packing_date >= ?';
      queryParams.push(startDate);
    } else if (endDate) {
      dateCondition += ' AND pl.packing_date <= ?';
      queryParams.push(endDate);
    }

    // 获取基础统计
    const [basicStats] = await db.pool.execute(
      `
  SELECT
  COUNT(*) as total_lists,
    SUM(pl.total_boxes) as total_boxes,
    SUM(pl.total_quantity) as total_quantity,
    SUM(CASE WHEN pl.status = 'draft' THEN 1 ELSE 0 END) as draft_count,
    SUM(CASE WHEN pl.status = 'confirmed' THEN 1 ELSE 0 END) as confirmed_count,
    SUM(CASE WHEN pl.status = 'packing' THEN 1 ELSE 0 END) as packing_count,
    SUM(CASE WHEN pl.status = 'completed' THEN 1 ELSE 0 END) as completed_count,
    SUM(CASE WHEN pl.status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_count
      FROM packing_lists pl
      ${dateCondition}
  `,
      queryParams
    );

    // 获取每日统计
    const [dailyStats] = await db.pool.execute(
      `
  SELECT
  DATE(pl.packing_date) as date,
    COUNT(*) as count,
    SUM(pl.total_boxes) as boxes,
    SUM(pl.total_quantity) as quantity
      FROM packing_lists pl
      ${dateCondition}
      GROUP BY DATE(pl.packing_date)
      ORDER BY date DESC
      LIMIT 30
    `,
      queryParams
    );

    // 获取客户统计
    const [customerStats] = await db.pool.execute(
      `
  SELECT
  pl.customer_name,
    COUNT(*) as count,
    SUM(pl.total_boxes) as boxes,
    SUM(pl.total_quantity) as quantity
      FROM packing_lists pl
      ${dateCondition}
      GROUP BY pl.customer_id, pl.customer_name
      ORDER BY count DESC
      LIMIT 10
    `,
      queryParams
    );

    return ResponseHandler.success(res, {
      basic: basicStats[0],
      daily: dailyStats,
      customers: customerStats,
    });
  } catch (error) {
    logger.error('获取装箱单统计失败:', error);
    ResponseHandler.error(res, '获取装箱单统计失败', 'SERVER_ERROR', 500, error);
  }
};

// 计算并插入生产计划的物料需求
async function calculateAndInsertMaterialsForPlan(connection, planId, productId, quantity) {
  try {
    // 获取产品最新的已审核有效BOM
    const [bomMasters] = await connection.query(
      `
      SELECT id
      FROM bom_masters
      WHERE product_id = ?
        AND status = 1
        AND approved_by IS NOT NULL
        AND deleted_at IS NULL
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `,
      [productId]
    );

    if (bomMasters.length === 0) {
      const [products] = await connection.query(
        `
        SELECT code, name FROM materials WHERE id = ? AND deleted_at IS NULL
    `,
        [productId]
      );

      const productInfo =
        products.length > 0 ? `${products[0].code} - ${products[0].name} ` : '所选产品 ';
      throw new Error(`产品 ${productInfo} 未找到有效的BOM配置，不能生成生产计划物料需求`);
    }

    const bomId = bomMasters[0].id;

    // 获取BOM明细（只获取一级有效物料，统一使用全仓实时业务库存口径）
    const {
      executeWithOperationalAndLedgerFallback,
      operationalMaterialStockSubquery,
    } = require('../../../utils/operationalStockSql');
    const [bomDetails] = await executeWithOperationalAndLedgerFallback(
      connection,
      (includePending) => ({
        sql: `
          SELECT
            bd.material_id,
            bd.quantity,
            bd.base_quantity,
            m.code,
            m.name,
            COALESCE(s.quantity, 0) as stock_quantity
          FROM bom_details bd
          INNER JOIN materials m ON bd.material_id = m.id AND m.status = 1 AND m.deleted_at IS NULL
          LEFT JOIN ${operationalMaterialStockSubquery({
            includePending,
            respectMaterialLocation: false,
          })} s ON m.id = s.material_id
          WHERE bd.bom_id = ? AND (bd.level = 1 OR bd.level IS NULL)
          ORDER BY bd.id ASC
        `,
        params: [bomId],
      }),
      () => ({
        sql: `
          SELECT
            bd.material_id,
            bd.quantity,
            bd.base_quantity,
            m.code,
            m.name,
            COALESCE(s.quantity, 0) as stock_quantity
          FROM bom_details bd
          INNER JOIN materials m ON bd.material_id = m.id AND m.status = 1 AND m.deleted_at IS NULL
          LEFT JOIN (
            SELECT il.material_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            GROUP BY il.material_id
          ) s ON m.id = s.material_id
          WHERE bd.bom_id = ? AND (bd.level = 1 OR bd.level IS NULL)
          ORDER BY bd.id ASC
        `,
        params: [bomId],
      }),
      'query'
    );

    if (bomDetails.length === 0) {
      throw new Error('BOM中没有物料明细，不能生成生产计划物料需求');
    }

    // 插入物料需求记录（按 base_quantity 比例折算）
    for (const detail of bomDetails) {
      const baseQty = Number(detail.base_quantity) > 0 ? Number(detail.base_quantity) : 1;
      const requiredQuantity = Precision.round(
        Precision.mul(Precision.div(Number(detail.quantity) || 0, baseQty), Number(quantity) || 0),
        6
      );
      const stockQuantity = Number(detail.stock_quantity) || 0;

      await connection.query(
        `
        INSERT INTO production_plan_materials
    (plan_id, material_id, required_quantity, stock_quantity)
  VALUES(?, ?, ?, ?)
      `,
        [planId, detail.material_id, requiredQuantity, stockQuantity]
      );
    }

    logger.info(
      `Production plan material requirements saved: planId=${planId}, count=${bomDetails.length}`
    );
  } catch (error) {
    logger.error('计算生产计划物料需求失败:', error);
    throw error;
  }
}

// 生成生产计划和采购申请的统一函数
async function generateProductionAndPurchasePlans(
  connection,
  salesOrderId,
  insufficientItems,
  userInfo
) {
  // Every caller owns a transaction. A savepoint also protects callers that
  // keep the order after a planning error: no partial plan or requisition may
  // escape when that outer transaction subsequently commits.
  await connection.query('SAVEPOINT sales_follow_up_documents');
  try {
    userInfo = userInfo || {};
    // Serialize retries for this order before testing for existing documents.
    const [orderRows] = await connection.execute(
      'SELECT order_no, contract_code, status FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [salesOrderId]
    );
    if (!orderRows.length) throw new Error('销售订单不存在，不能生成备货单据');
    if (orderRows[0].status === 'cancelled') {
      throw new Error('销售订单已取消，不能生成备货单据');
    }
    const salesOrderNo = orderRows[0].order_no;
    const contractCode = orderRows[0].contract_code || '';
    const linkDocument = (targetType, targetId, targetCode) =>
      DocumentLinkService.createLink(
        {
          source_type: DocType.SALES_ORDER,
          source_id: salesOrderId,
          source_code: salesOrderNo,
          target_type: targetType,
          target_id: targetId,
          target_code: targetCode,
          link_type: 'generate',
          created_by: userInfo.id || userInfo.userId || null,
        },
        connection
      );

    // 分离自产和外购物料
    const internalMaterials = insufficientItems.filter((item) => item.source_type === 'internal');
    const externalMaterials = insufficientItems.filter((item) => item.source_type === 'external');

    // 处理自产物料 - 逐个生成生产计划（防重复：检查同物料+同销售订单是否已有未完成生产计划）
    if (internalMaterials.length > 0) {
      try {
        logger.info(
          `Production plan generation started for internal materials: count=${internalMaterials.length}`
        );
        let createdCount = 0;
        let skippedCount = 0;

        // 逐个创建生产计划
        for (let i = 0; i < internalMaterials.length; i++) {
          const item = internalMaterials[i];
          const { material_id, material_name, material_code, shortage } = item;

          // ✅ 防重复检查：是否已有同物料+同销售订单来源的未完成生产计划
          try {
            const [existingPlans] = await connection.execute(
              `SELECT id, code, quantity, status FROM production_plans
               WHERE product_id = ? AND status IN ('draft','preparing','in_progress')
               AND deleted_at IS NULL
               AND remark LIKE ?`,
              [material_id, `%${salesOrderNo}%`]
            );
            if (existingPlans.length > 0) {
              const existing = existingPlans[0];
              const [requirements] = await connection.execute(
                'SELECT id FROM production_plan_materials WHERE plan_id = ? LIMIT 1',
                [existing.id]
              );
              if (!requirements.length) {
                if (existing.status !== 'draft') {
                  throw new Error(`生产计划 ${existing.code} 缺少物料需求，不能继续备货`);
                }
                await calculateAndInsertMaterialsForPlan(
                  connection,
                  existing.id,
                  material_id,
                  existing.quantity
                );
              }
              await linkDocument(DocType.PRODUCTION_PLAN, existing.id, existing.code);
              logger.info(
                `  ⏭️  跳过物料 ${material_name}: 已有生产计划 ${existing.code}（数量: ${existing.quantity}，状态: ${existing.status}）`
              );
              skippedCount++;
              continue;
            }
          } catch (checkErr) {
            throw new Error(`检查已有生产计划失败，不能继续创建: ${checkErr.message}`, {
              cause: checkErr,
            });
          }

          // 使用统一的编号生成器逐个生成编号（保证唯一性和并发安全）
          const planNo = await CodeGenerators.generatePlanCode(connection);

          try {
            // 计算预计开始和结束日期
            const startDate = new Date();
            const endDate = new Date();
            endDate.setDate(startDate.getDate() + 7); // 假设生产周期为7天

            const { departmentId } = await TaskRepository.resolveProductionGroup(connection, {
              productId: material_id,
            });

            const insertQuery = `
              INSERT INTO production_plans
    (code, name, product_id, quantity, start_date, end_date, status, remark, contract_code, department_id)
  VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `;

            // 构建备注内容
            const remarkText = contractCode
              ? `由销售订单${salesOrderNo}（合同编码：${contractCode}）自动生成`
              : `由销售订单${salesOrderNo} 自动生成`;

            const [insertResult] = await connection.execute(insertQuery, [
              planNo,
              `${material_name || material_code} 生产计划`,
              material_id,
              shortage,
              toLocalDateString(startDate),
              toLocalDateString(endDate),
              'draft',
              remarkText,
              contractCode || null,
              departmentId,
            ]);

            const planId = insertResult.insertId;

            await calculateAndInsertMaterialsForPlan(connection, planId, material_id, shortage);
            logger.info(
              `  ✅ 生产计划创建成功: ${planNo} (物料: ${material_name}, 数量: ${shortage}，已计算物料需求)`
            );
            await linkDocument(DocType.PRODUCTION_PLAN, planId, planNo);
            createdCount++;
          } catch (planError) {
            logger.error(
              `Production plan creation failed: materialName=${material_name}`,
              planError.message
            );
            throw planError;
          }
        }

        logger.info(
          `Production plan processing completed: createdCount=${createdCount}, skippedCount=${skippedCount}`
        );
      } catch (batchError) {
        logger.error('Batch production plan number generation failed:', batchError.message);
        throw batchError;
      }
    }

    // 处理外购物料 - 合并到一个采购申请中（防重复：过滤已在同订单采购申请中的物料）
    if (externalMaterials.length > 0) {
      try {
        // ✅ 防重复检查：过滤已在同销售订单来源的采购申请中的物料
        let filteredMaterials = externalMaterials;
        try {
          const matIds = externalMaterials.map((m) => m.material_id);
          const [existingReqItems] = await connection.execute(
            `SELECT pri.material_id, SUM(pri.quantity) as total_qty
             FROM purchase_requisition_items pri
             INNER JOIN purchase_requisitions pr ON pri.requisition_id = pr.id
             WHERE pr.status IN ('draft','pending','submitted','approved','completed')
               AND pr.deleted_at IS NULL
               AND pr.remarks LIKE ?
               AND pri.material_id IN (${matIds.map(() => '?').join(',')})
             GROUP BY pri.material_id`,
            [`%${salesOrderNo}%`, ...matIds]
          );

          if (existingReqItems.length > 0) {
            const existingMap = new Map(
              existingReqItems.map((r) => [r.material_id, Number(r.total_qty)])
            );
            filteredMaterials = externalMaterials.filter((item) => {
              const existingQty = existingMap.get(item.material_id);
              if (existingQty && existingQty >= item.shortage) {
                logger.info(
                  `Purchase requisition generation skipped for external material: materialName=${item.material_name}, existingQuantity=${existingQty}, requiredQuantity=${item.shortage}`
                );
                return false;
              }
              return true;
            });
            logger.info(
              `External material deduplication completed: originalCount=${externalMaterials.length}, filteredCount=${filteredMaterials.length}`
            );
          }
        } catch (checkErr) {
          throw new Error(`检查已有采购申请失败，不能继续创建: ${checkErr.message}`, {
            cause: checkErr,
          });
        }

        if (filteredMaterials.length === 0) {
          logger.info(
            'All externally purchased materials already have purchase requisitions; skipping creation'
          );
        } else {
          const reqNo = await generatePurchaseRequisitionNo(connection);

          // 计算预计需求日期
          const requiredDate = new Date();
          requiredDate.setDate(requiredDate.getDate() + 3); // 假设3天后需要

          // 创建采购申请主记录（添加合同编码字段）
          const insertReqQuery = `
            INSERT INTO purchase_requisitions
    (requisition_number, request_date, requester, contract_code, real_name, remarks, status, created_at)
  VALUES(?, ?, ?, ?, ?, ?, ?, NOW())
          `;

          logger.info(
            `Purchase requisition creation started for external materials: count=${filteredMaterials.length}`
          );

          // 构建备注内容（简化版，因为合同编码已独立）
          const requisitionRemark = `由销售订单${salesOrderNo} 自动生成`;

          // 使用当前用户信息，并从数据库查询真实姓名
          const requester =
            userInfo.username ||
            userInfo.realName ||
            (await resolveActorLabel(connection, userInfo.id, userInfo.username));
          let realName = userInfo.real_name || '系统';

          // 如果userInfo中没有real_name，尝试从数据库查询
          if (!userInfo.real_name && userInfo.username && userInfo.username !== 'system') {
            try {
              const [userRows] = await connection.execute(
                'SELECT real_name FROM users WHERE username = ?',
                [userInfo.username]
              );
              if (userRows.length > 0 && userRows[0].real_name) {
                realName = userRows[0].real_name;
                logger.info(`Requester real name resolved from database: realName=${realName}`);
              }
            } catch (err) {
              logger.error('查询用户真实姓名失败:', err);
            }
          }

          logger.info(
            `📝 采购申请人信息 - 用户名: ${requester}, 姓名: ${realName}, 合同编码: ${contractCode || '无'} `
          );

          const [reqResult] = await connection.execute(insertReqQuery, [
            reqNo,
            toLocalDateString(requiredDate),
            requester,
            contractCode || null, // 合同编码单独保存
            realName,
            requisitionRemark,
            'draft',
          ]);

          const requisitionId = reqResult.insertId;

          // 批量创建采购申请明细
          for (const item of filteredMaterials) {
            const { material_id, material_name, material_code, shortage } = item;
            const [matSnap] = await connection.execute(
              `SELECT m.specs, m.unit_id, u.name AS unit_name
               FROM materials m
               LEFT JOIN units u ON u.id = m.unit_id
               WHERE m.id = ?
               LIMIT 1`,
              [material_id]
            );

            const insertItemQuery = `
              INSERT INTO purchase_requisition_items
    (requisition_id, material_id, material_code, material_name, specification, unit, unit_id, quantity, created_at)
  VALUES(?, ?, ?, ?, ?, ?, ?, ?, NOW())
            `;

            const roundedShortage = Math.max(
              0.01,
              Math.ceil((Number(shortage) || 0) * 100 - 1e-9) / 100
            );
            await connection.execute(insertItemQuery, [
              requisitionId,
              material_id,
              material_code || '',
              material_name || '',
              matSnap[0]?.specs || '',
              matSnap[0]?.unit_name || '',
              matSnap[0]?.unit_id || null,
              roundedShortage,
            ]);

            logger.info(
              `Purchase requisition item added: materialName=${material_name}, quantity=${shortage}`
            );
          }

          await linkDocument(DocType.PURCHASE_REQUISITION, requisitionId, reqNo);
          logger.info(
            `Purchase requisition created: requisitionNo=${reqNo}, itemCount=${filteredMaterials.length}`
          );
        }
      } catch (reqError) {
        logger.error('Purchase requisition creation failed:', reqError.message);
        throw reqError;
      }
    }

    logger.info(
      `Sales order production plan and purchase requisition generation completed: salesOrderId=${salesOrderId}`
    );
    await connection.query('RELEASE SAVEPOINT sales_follow_up_documents');
  } catch (error) {
    await connection.query('ROLLBACK TO SAVEPOINT sales_follow_up_documents');
    await connection.query('RELEASE SAVEPOINT sales_follow_up_documents');
    logger.error('生成生产计划和采购申请失败:', error);
    throw error;
  }
}

/**
 * 获取订单的未完全发货物料明细
 * @description 用于创建出库单时，只显示未发货或部分发货的物料
 */

// 导出共享工具函数供其他销售模块使用
exports.generateProductionAndPurchasePlans = generateProductionAndPurchasePlans;
