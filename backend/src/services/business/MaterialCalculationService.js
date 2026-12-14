/**
 * MaterialCalculationService.js
 * @description 物料需求计算服务 (已深度对接专业级 Gross-to-Net MRP 联机推演算法)
 * @date 2026-03-27
 * @version 3.0.0
 */

const { pool } = require('../../config/db');
const { logger } = require('../../utils/logger');
const { roundQuantity } = require('../../utils/quantity');
const Precision = require('../../utils/precision');
const BomExplosionService = require('../BomExplosionService');
const { PRODUCTION_STATUS_KEYS, getProductionStatusText } = require('../../constants/systemConstants');
const { PURCHASE_STATUS } = require('../../constants/purchaseConstants');

const MATERIAL_ALLOCATION_PLAN_STATUSES = Object.freeze([
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUED,
  PRODUCTION_STATUS_KEYS.IN_PROGRESS,
  PRODUCTION_STATUS_KEYS.INSPECTION,
]);

const ACTIVE_PURCHASING_ORDER_STATUSES = Object.freeze([
  PURCHASE_STATUS.PENDING,
  PURCHASE_STATUS.CONFIRMED,
  PURCHASE_STATUS.APPROVED,
  PURCHASE_STATUS.PARTIAL_RECEIVED,
  PURCHASE_STATUS.RECEIVED,
  PURCHASE_STATUS.INSPECTING,
  PURCHASE_STATUS.INSPECTED,
  PURCHASE_STATUS.WAREHOUSING,
]);

const SKIPPED_SUMMARY_PLAN_STATUSES = new Set([
  PRODUCTION_STATUS_KEYS.CANCELLED,
  PRODUCTION_STATUS_KEYS.COMPLETED,
]);

function collectExplosionMetadata(
  explosionResult = [],
  materialInfoMap = new Map(),
  materialTraceMap = new Map()
) {
  for (const item of explosionResult || []) {
    if (!materialInfoMap.has(item.material_id)) {
      materialInfoMap.set(item.material_id, {
        code: item.material_code,
        name: item.material_name,
        specification: item.material_specs || '',
        specs: item.material_specs || '',
        unit: item.unit_name || '',
      });
    }

    if (!materialTraceMap.has(item.material_id)) {
      materialTraceMap.set(item.material_id, {
        minLevel: Number(item.level) || 1,
        paths: [],
        parentMaterialIds: new Set(),
        sourceBomIds: new Set(),
        isLeaf: item.is_leaf !== false,
      });
    }
    const trace = materialTraceMap.get(item.material_id);
    trace.minLevel = Math.min(trace.minLevel, Number(item.level) || 1);
    if (item.bom_path && !trace.paths.includes(item.bom_path)) {
      trace.paths.push(item.bom_path);
    }
    if (item.parent_material_id) trace.parentMaterialIds.add(item.parent_material_id);
    if (item.source_bom_id) trace.sourceBomIds.add(item.source_bom_id);
    trace.isLeaf = trace.isLeaf && item.is_leaf !== false;
  }
  return { materialInfoMap, materialTraceMap };
}

async function loadMaterialStockSnapshot(materialIds = [], excludePlanIds = []) {
  const uniqueIds = [...new Set((materialIds || []).map((id) => Number(id)).filter((id) => id > 0))];
  const dynamicStockMap = new Map();
  const originalStockMap = new Map();
  if (!uniqueIds.length) {
    return { dynamicStockMap, originalStockMap };
  }

  const [planMaterialColumns] = await pool.query(
    `
    SELECT COLUMN_NAME
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'production_plan_materials'
    `
  );
  const planMaterialColumnSet = new Set(planMaterialColumns.map((column) => column.COLUMN_NAME));
  const allocationQuantityExpression = planMaterialColumnSet.has('issue_quantity')
    ? 'COALESCE(ppm.issue_quantity, ppm.required_quantity, 0)'
    : 'COALESCE(ppm.required_quantity, 0)';

  const excludeIds = [
    ...new Set(
      (Array.isArray(excludePlanIds) ? excludePlanIds : [excludePlanIds])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];
  let allocationExcludeClause = '';
  const queryParams = [MATERIAL_ALLOCATION_PLAN_STATUSES];
  if (excludeIds.length === 1) {
    allocationExcludeClause = ' AND pp.id != ? ';
    queryParams.push(excludeIds[0]);
  } else if (excludeIds.length > 1) {
    allocationExcludeClause = ` AND pp.id NOT IN (${excludeIds.map(() => '?').join(',')}) `;
    queryParams.push(...excludeIds);
  }
  queryParams.push(uniqueIds);

  const [stockInfo] = await pool.query(
    `
    SELECT m.id as material_id,
      COALESCE(s.quantity, 0) as stock_quantity,
      GREATEST(COALESCE(s.quantity, 0) - COALESCE(alloc.allocated_quantity, 0), 0) as available_quantity
    FROM materials m
    LEFT JOIN (
      SELECT il.material_id, SUM(il.quantity) as quantity
      FROM inventory_ledger il
      JOIN materials mat ON il.material_id = mat.id
      WHERE mat.location_id IS NULL OR il.location_id = mat.location_id
      GROUP BY il.material_id
    ) s ON m.id = s.material_id
    LEFT JOIN (
      SELECT ppm.material_id, SUM(${allocationQuantityExpression}) as allocated_quantity
      FROM production_plan_materials ppm
      JOIN production_plans pp ON ppm.plan_id = pp.id
      WHERE pp.deleted_at IS NULL
        AND pp.status IN (?)
        ${allocationExcludeClause}
      GROUP BY ppm.material_id
    ) alloc ON m.id = alloc.material_id
    WHERE m.id IN (?)
    `,
    queryParams
  );

  for (const row of stockInfo) {
    const stockQuantity = Number(row.stock_quantity) || 0;
    const availableQuantity = Number(row.available_quantity) || 0;
    dynamicStockMap.set(row.material_id, availableQuantity);
    originalStockMap.set(row.material_id, {
      stockQuantity,
      availableQuantity,
    });
  }

  return { dynamicStockMap, originalStockMap };
}

/**
 * 统计本系统有效采购订单中的未入库数量（排除老系统导入的 NG-* 历史归档单及草稿/已完成/已取消单）
 * 按 quantity - warehoused_quantity 计算，确保到货待检尚未入库的物料在入账前持续计入“采购中”。
 */
async function loadMaterialPurchasingSnapshot(materialIds = []) {
  const uniqueIds = [
    ...new Set((materialIds || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)),
  ];
  const purchasingMap = new Map();
  if (!uniqueIds.length) {
    return purchasingMap;
  }

  const [rows] = await pool.query(
    `
    SELECT poi.material_id,
      SUM(GREATEST(COALESCE(poi.quantity, 0) - COALESCE(poi.warehoused_quantity, 0), 0)) AS purchasing_quantity
    FROM purchase_order_items poi
    INNER JOIN purchase_orders po ON po.id = poi.order_id
    WHERE poi.material_id IN (?)
      AND po.deleted_at IS NULL
      AND po.order_no NOT LIKE 'NG-%'
      AND po.status IN (?)
    GROUP BY poi.material_id
    `,
    [uniqueIds, ACTIVE_PURCHASING_ORDER_STATUSES]
  );

  for (const row of rows || []) {
    const qty = roundQuantity(Math.max(Number(row.purchasing_quantity) || 0, 0));
    if (qty > 0) {
      purchasingMap.set(Number(row.material_id), qty);
    }
  }
  return purchasingMap;
}

/**
 * 智能净需求 MRP 推演引擎 (Option 3: 动态库存抵扣式算法)
 * 完全解决父子组件的双重计算问题 (Double Counting)
 */
async function calculateMaterialRequirementsWithStock(
  productId,
  bomId,
  quantity,
  planIdToExclude = null
) {
  // 1. 利用现有的粗展平获取涉及到的所有可能物料的字典，便于一次性查库存
  const explosionResult = await BomExplosionService.explodeBom(productId, bomId, quantity, false);
  if (!explosionResult || explosionResult.length === 0) {
    return [];
  }

  const allMaterialIds = [...new Set(explosionResult.map((item) => item.material_id))];
  const { materialInfoMap, materialTraceMap } = collectExplosionMetadata(explosionResult);

  // 2. 批量查验全局真实可用库存字典
  const { dynamicStockMap, originalStockMap } = await loadMaterialStockSnapshot(
    allMaterialIds,
    planIdToExclude ? [planIdToExclude] : []
  );

  // 3. 调用企业级单一事实来源（BomExplosionService 高级净推演能力）
  const netReqMap = new Map();
  await BomExplosionService.explodeBom(productId, bomId, quantity, false, {
    netStockMap: dynamicStockMap,
    netReqMap: netReqMap,
  });

  // 4. 重组干净的完美视图供落盘和展示
  const materials = [];
  for (const [matId, req] of netReqMap.entries()) {
    let info = materialInfoMap.get(matId);

    // 兜底查询 (极小概率某级半成品由于引用异常未在预展出现)
    if (!info) {
      const [matInfo] = await pool.query(
        `SELECT m.code, m.name, m.specs, u.name as unit_name FROM materials m LEFT JOIN units u ON m.unit_id = u.id WHERE m.id = ?`,
        [matId]
      );
      if (matInfo.length > 0) {
        info = {
          code: matInfo[0].code,
          name: matInfo[0].name,
          specification: matInfo[0].specs,
          specs: matInfo[0].specs,
          unit: matInfo[0].unit_name,
        };
      } else {
        info = {
          code: 'N/A',
          name: '未知物料',
          specification: '',
          specs: '',
          unit: '',
        };
      }
    }

    const stock = originalStockMap.get(matId) || { stockQuantity: 0, availableQuantity: 0 };
    const trace = materialTraceMap.get(matId) || {
      minLevel: req.level || 1,
      paths: [],
      parentMaterialIds: new Set(),
      sourceBomIds: new Set(),
      isLeaf: true,
    };
    const bomPaths = trace.paths.length > 0 ? trace.paths : [info.code].filter(Boolean);

    const plannedQuantity = roundQuantity(Number(req.requiredQuantity) || 0);
    const issueQuantity = roundQuantity(Number(req.issueQuantity) || 0);
    const shortageQuantity = roundQuantity(Number(req.shortageQuantity) || 0);
    const grossRequiredQuantity = roundQuantity(
      Number(req.grossRequiredQuantity) || plannedQuantity
    );

    // 只挑选要求数量严格大于零的数据汇入生产清单
    if (plannedQuantity > 0) {
      materials.push({
        materialId: matId,
        code: info.code,
        name: info.name,
        specification: info.specification,
        specs: info.specs,
        unit: info.unit,
        requiredQuantity: plannedQuantity,
        plannedQuantity,
        issueQuantity,
        shortageQuantity,
        grossRequiredQuantity,
        level: trace.minLevel || req.level,
        bomPath: bomPaths.join(' | '),
        bomPaths,
        parentMaterialId: [...trace.parentMaterialIds][0] || null,
        sourceBomIds: [...trace.sourceBomIds],
        isLeaf: trace.isLeaf,
        stockQuantity: roundQuantity(stock.stockQuantity),
        availableQuantity: roundQuantity(stock.availableQuantity),
      });
    }
  }

  return materials;
}

/**
 * 统一 BOM 解析 API
 * 根据产品ID和可选的 bomId，解析出确定的 bomId 和 bomVersion
 * @param {number} productId - 产品物料ID
 * @param {number|null} providedBomId - 前端指定的 BOM ID（可选）
 * @param {object} db - 数据库连接（事务连接或连接池）
 * @returns {Promise<{bomId: number, bomVersion: string}>}
 */
async function resolveBomForProduct(productId, providedBomId = null, db = pool) {
  if (providedBomId) {
    const [bomMasters] = await db.query(
      'SELECT id, version FROM bom_masters WHERE id = ? AND deleted_at IS NULL',
      [providedBomId]
    );
    if (bomMasters.length === 0) {
      throw new Error('指定的 BOM 不存在或已删除，请重新选择有效 BOM');
    }
    return { bomId: bomMasters[0].id, bomVersion: bomMasters[0].version || '' };
  }

  const preferredBom = await BomExplosionService.getPreferredBom(productId, db);
  if (!preferredBom) {
    throw new Error('请先在基础数据中配置该产品的BOM');
  }
  return { bomId: preferredBom.id, bomVersion: preferredBom.version || '' };
}

/**
 * 计算并插入物料需求 (生产计划控制器调用)
 */
async function calculateAndInsertMaterials(
  connection,
  planId,
  productId,
  quantity,
  providedBomId = null
) {
  try {
    // 复用统一 BOM 解析 API
    const { bomId, bomVersion } = await resolveBomForProduct(productId, providedBomId, connection);

    // 调用最强净需求 MRP 物料推演
    const materialRequirements = await calculateMaterialRequirementsWithStock(
      productId,
      bomId,
      quantity,
      planId
    );

    const [planMaterialColumns] = await connection.query(
      `
      SELECT COLUMN_NAME
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'production_plan_materials'
      `
    );
    const columnSet = new Set(planMaterialColumns.map((column) => column.COLUMN_NAME));
    const hasClosedLoopColumns =
      columnSet.has('gross_required_quantity') &&
      columnSet.has('issue_quantity') &&
      columnSet.has('shortage_quantity');

    // 回写落盘到生产计划明细要求表
    for (const mat of materialRequirements) {
      if (hasClosedLoopColumns) {
        await connection.query(
          `INSERT INTO production_plan_materials
          (plan_id, material_id, gross_required_quantity, required_quantity,
           issue_quantity, shortage_quantity, stock_quantity, level)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            planId,
            mat.materialId,
            mat.grossRequiredQuantity || mat.requiredQuantity,
            mat.requiredQuantity,
            mat.issueQuantity || 0,
            mat.shortageQuantity || 0,
            mat.stockQuantity,
            mat.level || 1,
          ]
        );
      } else {
        await connection.query(
          `INSERT INTO production_plan_materials
          (plan_id, material_id, required_quantity, stock_quantity, level)
          VALUES (?, ?, ?, ?, ?)`,
          [planId, mat.materialId, mat.requiredQuantity, mat.stockQuantity, mat.level || 1]
        );
      }
    }

    logger.info(
      `净推演算料完毕: planId=${planId}, 生成真实需发料记录 ${materialRequirements.length} 条 (采用bomId=${bomId})`
    );

    return { bomId, bomVersion };
  } catch (error) {
    logger.error('计算净物料需求发生异常:', error);
    throw error;
  }
}

/**
 * 多生产计划联合汇总物料需求与缺料核算（共享同一库存游标，避免重复扣减与漏算叠加缺料）
 */
async function summarizePlansMaterialRequirements(planIds = []) {
  const orderedUniqueIds = [
    ...new Set((planIds || []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)),
  ];
  if (!orderedUniqueIds.length) {
    return {
      plans: [],
      skippedPlans: [],
      materials: [],
      summary: {
        selectedPlanCount: 0,
        includedPlanCount: 0,
        skippedPlanCount: 0,
        materialCount: 0,
        shortageMaterialCount: 0,
        sufficientMaterialCount: 0,
        totalRequiredQuantity: 0,
        totalAvailableQuantity: 0,
        totalAllocatedQuantity: 0,
        totalShortageQuantity: 0,
        totalPurchasingQuantity: 0,
      },
    };
  }

  const [planRows] = await pool.query(
    `SELECT pp.id, pp.code, pp.name, pp.status, pp.quantity, pp.product_id, pp.bom_id,
            pp.contract_code, pp.start_date, pp.end_date,
            m.code AS product_code, m.name AS product_name, m.specs AS specification,
            u.name AS unit
     FROM production_plans pp
     LEFT JOIN materials m ON pp.product_id = m.id
     LEFT JOIN units u ON m.unit_id = u.id
     WHERE pp.id IN (${orderedUniqueIds.map(() => '?').join(',')})
       AND pp.deleted_at IS NULL
     ORDER BY pp.start_date IS NULL ASC, pp.start_date ASC, pp.id ASC`,
    orderedUniqueIds
  );

  const includedPlans = [];
  const skippedPlans = [];
  for (const plan of planRows) {
    if (SKIPPED_SUMMARY_PLAN_STATUSES.has(plan.status)) {
      skippedPlans.push({
        id: plan.id,
        code: plan.code,
        name: plan.name,
        status: plan.status,
        productName: plan.product_name || '',
        reason: `${getProductionStatusText(plan.status)}计划不参与备料汇总`,
      });
      continue;
    }
    includedPlans.push(plan);
  }

  const materialInfoMap = new Map();
  const materialTraceMap = new Map();
  const planSources = [];
  const allCandidateMaterialIds = new Set();

  for (const plan of includedPlans) {
    let bomId = plan.bom_id || null;
    if (!bomId && plan.product_id) {
      try {
        const resolved = await resolveBomForProduct(plan.product_id, null, pool);
        bomId = resolved.bomId;
      } catch {
        bomId = null;
      }
    }

    if (bomId && plan.product_id && Number(plan.quantity) > 0) {
      const explosionResult = await BomExplosionService.explodeBom(
        plan.product_id,
        bomId,
        Number(plan.quantity),
        false
      );
      if (explosionResult && explosionResult.length > 0) {
        collectExplosionMetadata(explosionResult, materialInfoMap, materialTraceMap);
        for (const item of explosionResult) {
          allCandidateMaterialIds.add(item.material_id);
        }
        planSources.push({ plan, mode: 'bom', bomId });
        continue;
      }
    }

    const [storedMaterials] = await pool.query(
      `SELECT ppm.material_id, ppm.level, ppm.required_quantity,
              m.code AS material_code, m.name AS material_name,
              m.specs AS material_specs, u.name AS unit_name
       FROM production_plan_materials ppm
       JOIN materials m ON ppm.material_id = m.id
       LEFT JOIN units u ON m.unit_id = u.id
       WHERE ppm.plan_id = ?
       ORDER BY ppm.level ASC, m.code ASC`,
      [plan.id]
    );
    for (const row of storedMaterials) {
      allCandidateMaterialIds.add(row.material_id);
      if (!materialInfoMap.has(row.material_id)) {
        materialInfoMap.set(row.material_id, {
          code: row.material_code,
          name: row.material_name,
          specification: row.material_specs || '',
          specs: row.material_specs || '',
          unit: row.unit_name || '',
        });
      }
      if (!materialTraceMap.has(row.material_id)) {
        materialTraceMap.set(row.material_id, {
          minLevel: Number(row.level) || 1,
          paths: [row.material_code].filter(Boolean),
          parentMaterialIds: new Set(),
          sourceBomIds: new Set(),
          isLeaf: true,
        });
      }
    }
    planSources.push({ plan, mode: 'stored', storedMaterials });
  }

  const includedPlanIds = includedPlans.map((p) => p.id);
  const candidateMaterialIdList = [...allCandidateMaterialIds];
  const [{ dynamicStockMap, originalStockMap }, purchasingMap] = await Promise.all([
    loadMaterialStockSnapshot(candidateMaterialIdList, includedPlanIds),
    loadMaterialPurchasingSnapshot(candidateMaterialIdList),
  ]);

  const aggregated = new Map();
  const mergePlanMaterial = (plan, matId, req) => {
    const reqQty = roundQuantity(Number(req.requiredQuantity) || 0);
    if (reqQty <= 0) return;

    const issueQty = roundQuantity(Number(req.issueQuantity) || 0);
    const shortageQty = roundQuantity(Number(req.shortageQuantity) || 0);
    const grossQty = roundQuantity(Number(req.grossRequiredQuantity) || reqQty);

    if (!aggregated.has(matId)) {
      aggregated.set(matId, {
        materialId: matId,
        requiredQuantity: 0,
        issueQuantity: 0,
        shortageQuantity: 0,
        grossRequiredQuantity: 0,
        minLevel: Number(req.level) || 1,
        planBreakdown: [],
      });
    }
    const entry = aggregated.get(matId);
    entry.requiredQuantity = roundQuantity(Precision.add(entry.requiredQuantity, reqQty));
    entry.issueQuantity = roundQuantity(Precision.add(entry.issueQuantity, issueQty));
    entry.shortageQuantity = roundQuantity(Precision.add(entry.shortageQuantity, shortageQty));
    entry.grossRequiredQuantity = roundQuantity(Precision.add(entry.grossRequiredQuantity, grossQty));
    if (req.level) {
      entry.minLevel = Math.min(entry.minLevel, Number(req.level) || 1);
    }
    entry.planBreakdown.push({
      planId: plan.id,
      planCode: plan.code,
      productName: plan.product_name || '',
      requiredQuantity: reqQty,
      issueQuantity: issueQty,
      shortageQuantity: shortageQty,
    });
  };

  for (const source of planSources) {
    const { plan } = source;
    if (source.mode === 'bom') {
      const perPlanReqMap = new Map();
      await BomExplosionService.explodeBom(
        plan.product_id,
        source.bomId,
        Number(plan.quantity),
        false,
        {
          netStockMap: dynamicStockMap,
          netReqMap: perPlanReqMap,
        }
      );
      for (const [matId, req] of perPlanReqMap.entries()) {
        mergePlanMaterial(plan, matId, req);
      }
    } else {
      for (const row of source.storedMaterials) {
        const reqQty = roundQuantity(Number(row.required_quantity) || 0);
        if (reqQty <= 0) continue;
        const available = roundQuantity(Math.max(Number(dynamicStockMap.get(row.material_id)) || 0, 0));
        const issueQty = roundQuantity(Math.min(reqQty, available));
        const shortageQty = roundQuantity(Math.max(Precision.sub(reqQty, issueQty), 0));
        dynamicStockMap.set(row.material_id, roundQuantity(Precision.sub(available, issueQty)));
        mergePlanMaterial(plan, row.material_id, {
          requiredQuantity: reqQty,
          issueQuantity: issueQty,
          shortageQuantity: shortageQty,
          grossRequiredQuantity: reqQty,
          level: row.level || 1,
        });
      }
    }
  }

  const materials = [];
  for (const [matId, item] of aggregated.entries()) {
    const info = materialInfoMap.get(matId) || {
      code: 'N/A',
      name: '未知物料',
      specification: '',
      specs: '',
      unit: '',
    };
    const trace = materialTraceMap.get(matId) || {
      minLevel: item.minLevel || 1,
      paths: [info.code].filter(Boolean),
      isLeaf: true,
    };
    const stock = originalStockMap.get(matId) || { stockQuantity: 0, availableQuantity: 0 };
    const purchasingQuantity = roundQuantity(purchasingMap.get(matId) || 0);
    materials.push({
      materialId: matId,
      code: info.code,
      name: info.name,
      specification: info.specification,
      specs: info.specs,
      unit: info.unit,
      level: trace.minLevel || item.minLevel || 1,
      isLeaf: trace.isLeaf,
      bomPath: trace.paths.join(' | '),
      requiredQuantity: item.requiredQuantity,
      grossRequiredQuantity: item.grossRequiredQuantity,
      stockQuantity: roundQuantity(stock.stockQuantity),
      availableQuantity: roundQuantity(stock.availableQuantity),
      allocatedQuantity: item.issueQuantity,
      shortageQuantity: item.shortageQuantity,
      purchasingQuantity,
      stockStatus: item.shortageQuantity > 0 ? 'shortage' : 'sufficient',
      planCount: item.planBreakdown.length,
      planBreakdown: item.planBreakdown,
    });
  }

  materials.sort((a, b) => {
    if ((b.shortageQuantity > 0) !== (a.shortageQuantity > 0)) {
      return b.shortageQuantity > 0 ? 1 : -1;
    }
    if (b.shortageQuantity !== a.shortageQuantity) {
      return b.shortageQuantity - a.shortageQuantity;
    }
    if (a.level !== b.level) return a.level - b.level;
    return String(a.code || '').localeCompare(String(b.code || ''));
  });

  const summary = {
    selectedPlanCount: planRows.length,
    includedPlanCount: includedPlans.length,
    skippedPlanCount: skippedPlans.length,
    materialCount: materials.length,
    shortageMaterialCount: materials.filter((m) => m.shortageQuantity > 0).length,
    sufficientMaterialCount: materials.filter((m) => m.shortageQuantity <= 0).length,
    totalRequiredQuantity: roundQuantity(
      materials.reduce((acc, m) => Precision.add(acc, m.requiredQuantity), 0)
    ),
    totalAvailableQuantity: roundQuantity(
      materials.reduce((acc, m) => Precision.add(acc, m.availableQuantity), 0)
    ),
    totalAllocatedQuantity: roundQuantity(
      materials.reduce((acc, m) => Precision.add(acc, m.allocatedQuantity), 0)
    ),
    totalShortageQuantity: roundQuantity(
      materials.reduce((acc, m) => Precision.add(acc, m.shortageQuantity), 0)
    ),
    totalPurchasingQuantity: roundQuantity(
      materials.reduce((acc, m) => Precision.add(acc, m.purchasingQuantity), 0)
    ),
  };

  return {
    plans: includedPlans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      status: p.status,
      quantity: roundQuantity(Number(p.quantity) || 0),
      productId: p.product_id,
      productCode: p.product_code || '',
      productName: p.product_name || '',
      specification: p.specification || '',
      unit: p.unit || '',
      contractCode: p.contract_code || '',
    })),
    skippedPlans,
    materials,
    summary,
  };
}

module.exports = {
  calculateMaterialRequirementsWithStock,
  calculateAndInsertMaterials,
  resolveBomForProduct,
  summarizePlansMaterialRequirements,
};
