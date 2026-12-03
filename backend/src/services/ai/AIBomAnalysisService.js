const { pool } = require('../../config/db');
const { logger } = require('../../utils/logger');
const { mapKeysToCamel } = require('../../utils/fieldMap');
const Precision = require('../../utils/precision');
const { roundQuantity } = require('../../utils/quantity');
const { parseBomQuantity } = require('../../utils/bomQuantity');
const { normalizeId } = require('../../utils/safeParseId');
const { parsePagination } = require('../../utils/safePagination');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const BomExplosionService = require('../BomExplosionService');
const { findMaterial } = require('./AIMaterialResolver');
const {
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
} = require('../../utils/operationalStockSql');

const MAX_BOM_ITEMS = 2000;
const MAX_DISPLAY_ITEMS = 100;
const MAX_PARENT_ROWS = 50;
const failure = (message, code = 'VALIDATION_ERROR', extra = {}) => ({
  success: false,
  code,
  message,
  ...extra,
});

async function loadBom(keyword) {
  const found = await findMaterial(keyword, { requireBom: true });
  if (!found.success) return found;
  const items = await BomExplosionService.explodeBom(found.material.id, null, 1, false);
  if (!items.length) return failure('该物料没有已审核的 BOM', 'NO_APPROVED_BOM');
  if (items.length > MAX_BOM_ITEMS)
    return failure('BOM 规模较大，请在 BOM 页面按层级查看', 'RESULT_TOO_LARGE');
  return { ...found, items };
}

function editableBomDetail(row) {
  const quantity = parseBomQuantity(row.quantity, { allowZero: true });
  const baseQuantity = parseBomQuantity(row.base_quantity);
  return {
    ...row,
    id: normalizeId(row.id),
    bomId: normalizeId(row.bom_id),
    materialId: normalizeId(row.material_id),
    materialCode: row.material_code ?? null,
    materialName: row.material_name ?? null,
    specs: row.material_specs ?? '',
    quantity: quantity ?? row.quantity ?? null,
    baseQuantity: baseQuantity ?? row.base_quantity ?? null,
    unitId: normalizeId(row.unit_id),
    unit: row.unit_name ?? '',
    parentId: normalizeId(row.parent_id) ?? 0,
    level: normalizeId(row.level) ?? 1,
    hasSubBom: Number(row.has_sub_bom || 0) ? 1 : 0,
    refBomId: normalizeId(row.ref_bom_id),
    unitQuantity:
      quantity !== null && baseQuantity !== null ? Precision.div(quantity, baseQuantity) : null,
  };
}

// Editable details belong to one actual BOM, including its draft rows. Keep
// this read separate from the approved cumulative-demand/stock/cost analysis.
async function queryBomDetails(args = {}) {
  if (typeof args.productKeyword !== 'string' || !args.productKeyword.trim())
    return failure('请输入准确的物料编码或完整型号');
  if (args.targetMaterialKeyword !== undefined && typeof args.targetMaterialKeyword !== 'string')
    return failure('子物料筛选条件必须为编码、名称或规格');
  const requestedBomId = args.bomId === undefined ? undefined : normalizeId(args.bomId);
  if (requestedBomId === null) return failure('BOM编号必须为有效的正整数');
  const pagination = parsePagination(args.page, args.pageSize, { defaultPageSize: 100 });
  const target = String(args.targetMaterialKeyword || '')
    .trim()
    .toLowerCase();
  let connection;
  let transactionStarted = false;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const found = await findMaterial(args.productKeyword, { strict: true, connection });
    if (!found.success) return found;
    const [products] = await connection.query(
      `SELECT m.id, m.code, m.name, m.specs, m.unit_id, u.name AS unit_name
       FROM materials m LEFT JOIN units u ON u.id = m.unit_id
       WHERE m.id = ? AND m.status = 1 AND m.deleted_at IS NULL FOR SHARE`,
      [found.material.id]
    );
    const product = products[0];
    if (!product) return failure('物料不存在或已停用', 'MATERIAL_NOT_FOUND');
    const [boms] = await connection.query(
      `SELECT bm.*, CAST(bm.status AS SIGNED) AS status
       FROM bom_masters bm
       WHERE bm.product_id = ? AND bm.status = 1 AND bm.deleted_at IS NULL
         ${requestedBomId === undefined ? '' : 'AND bm.id = ?'}
       ORDER BY bm.id DESC LIMIT 1 FOR SHARE`,
      requestedBomId === undefined ? [product.id] : [product.id, requestedBomId]
    );
    const bom = boms[0];
    if (
      !bom ||
      normalizeId(bom.status) !== 1 ||
      normalizeId(bom.product_id) !== normalizeId(product.id) ||
      (requestedBomId !== undefined && normalizeId(bom.id) !== requestedBomId)
    )
      return failure(
        requestedBomId === undefined
          ? `物料【${product.code}】未维护启用状态的BOM`
          : `未找到属于物料【${product.code}】的启用BOM【${requestedBomId}】`,
        'BOM_NOT_FOUND'
      );
    const [rows] = await connection.query(
      `SELECT bd.*, m.code AS material_code, m.name AS material_name,
              m.specs AS material_specs, u.name AS unit_name
       FROM bom_details bd LEFT JOIN materials m ON m.id = bd.material_id
       LEFT JOIN units u ON u.id = bd.unit_id
       WHERE bd.bom_id = ? ORDER BY bd.level ASC, bd.id ASC FOR SHARE`,
      [bom.id]
    );
    await connection.commit();
    transactionStarted = false;

    const details = rows.map(editableBomDetail).filter((item) => matchesTarget(item, target));
    const totalItems = details.length;
    const totalPages = Math.ceil(totalItems / pagination.pageSize);
    const isDraft = bom.approved_by === null || bom.approved_by === undefined;
    const bomStatus = isDraft ? 'draft' : 'approved';
    const hasMore = pagination.page < totalPages;
    return {
      success: true,
      type: 'bom_details',
      data: {
        product,
        bomId: Number(bom.id),
        version: bom.version,
        status: 1,
        bomStatus,
        approvalStatus: isDraft ? 'unapproved' : 'approved',
        isDraft,
        totalItems,
        items: details.slice(pagination.offset, pagination.offset + pagination.limit),
        page: pagination.page,
        pageSize: pagination.pageSize,
        totalPages,
        hasMore,
        pagination: {
          total: totalItems,
          page: pagination.page,
          pageSize: pagination.pageSize,
          totalPages,
          hasMore,
        },
      },
      targetRoute: '/basedata/boms',
      message: `已只读查询物料【${product.code}】的${isDraft ? '待审核BOM草稿' : '已审核BOM'}明细（BOM ${bom.id}，版本 ${bom.version}），当前筛选共 ${totalItems} 项。`,
      note: isDraft
        ? '草稿尚未审核，明细用于后续修改核对；生产、采购、库存和成本计算仍采用有效已审核BOM。'
        : '仅列出本BOM持久保存的直属及内部层级明细；累计用量请使用已审核BOM分析。',
    };
  } finally {
    let discard = false;
    if (transactionStarted && connection) {
      try {
        await connection.rollback();
      } catch (error) {
        discard = true;
        try {
          logger.warn('AI BOM明细查询回滚失败', { code: error.code || 'ROLLBACK_FAILED' });
        } catch {
          // Logging cannot return an unfinished transaction to the pool.
        }
      }
    }
    if (connection)
      await releaseTransactionConnection(connection, { discard, logContext: 'AI BOM明细查询' });
  }
}

function unitKey(item) {
  const unitId = Number(item.unit_id);
  if (Number.isSafeInteger(unitId) && unitId > 0) return `id:${unitId}`;
  return String(item.unit_name || '')
    .trim()
    .toLowerCase();
}

function aggregateMaterials(items, leavesOnly = false) {
  const result = new Map();
  for (const item of items) {
    if (leavesOnly && item.is_leaf !== true && item.is_leaf !== 1) continue;
    const id = Number(item.material_id);
    const quantity = Number(item.required_quantity ?? item.quantity_per);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(quantity) || quantity < 0)
      throw new Error('Invalid BOM material or quantity');
    const key = `${id}:${unitKey(item)}`;
    const existing = result.get(key);
    if (existing) existing.quantity = Precision.add(existing.quantity, quantity);
    else
      result.set(key, {
        materialId: id,
        materialCode: item.material_code,
        materialName: item.material_name,
        specs: item.material_specs,
        unit: item.unit_name,
        quantity,
      });
  }
  return result;
}

async function hasMatchingBaseUnits(items) {
  const ids = [...new Set(items.map((item) => Number(item.material_id)))];
  if (!ids.length) return false;
  const [materials] = await pool.query(
    `SELECT id, unit_id FROM materials WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL`,
    ids
  );
  const units = new Map(materials.map((item) => [Number(item.id), Number(item.unit_id)]));
  // Intermediate assemblies also affect leaf demand; reject unknown conversions.
  return items.every(
    (item) =>
      Number(item.unit_id) > 0 && units.get(Number(item.material_id)) === Number(item.unit_id)
  );
}

const matchesTarget = (item, target) =>
  !target ||
  [item.materialCode, item.materialName, item.specs].some((field) =>
    String(field || '')
      .toLowerCase()
      .includes(target)
  );

function sameDemands(first, next) {
  return (
    first.size === next.size &&
    [...first].every(([key, item]) => {
      const other = next.get(key);
      return other && Math.abs(other.quantity - item.quantity) < 0.000001;
    })
  );
}

async function resolveCandidateConsensus(bom, target, targetLabel) {
  // The resolver fetches a sentinel row when the candidate set is truncated.
  // Missing completeness metadata is not evidence that all matches were seen.
  if (bom.candidatesComplete !== true || bom.hasMoreCandidates || bom.candidates.length < 2)
    return {
      ...bom,
      message: `候选型号尚未全部确认，请指定准确物料编码后查询「${targetLabel}」。`,
    };

  const variantResults = [];
  for (const product of bom.candidates) {
    let rawItems;
    try {
      rawItems = await BomExplosionService.explodeBom(product.id, null, 1, false);
    } catch (error) {
      logger.warn('AI BOM候选展开失败', { productId: product.id, code: error.code });
      return {
        ...bom,
        message: `部分候选型号的BOM查询失败，请指定准确物料编码后查询「${targetLabel}」。`,
      };
    }
    if (
      !rawItems.length ||
      rawItems.length > MAX_BOM_ITEMS ||
      rawItems.some((item) => !unitKey(item))
    )
      return {
        ...bom,
        message: `候选型号的BOM或计量单位尚未全部确认，请指定准确物料编码后查询「${targetLabel}」。`,
      };
    const matched = new Map(
      [...aggregateMaterials(rawItems)].filter(([, item]) => matchesTarget(item, target))
    );
    if (
      !matched.size ||
      (variantResults.length && !sameDemands(variantResults[0].demands, matched))
    )
      return {
        ...bom,
        message: `候选型号的「${targetLabel}」子件、单位或用量不一致，请指定准确物料编码。`,
      };
    variantResults.push({ product, demands: matched });
  }
  const items = [...variantResults[0].demands.values()];
  return {
    success: true,
    type: 'bom',
    isConsensus: true,
    data: {
      product: variantResults[0].product,
      totalItems: items.length,
      items: items.slice(0, MAX_DISPLAY_ITEMS),
      consensusNote: `本次匹配的全部 ${variantResults.length} 个候选型号的「${targetLabel}」子件、计量单位和单台用量一致。`,
      variants: variantResults.map(({ product }) => ({ code: product.code, specs: product.specs })),
    },
  };
}

async function queryBom(args) {
  const target = String(args.targetMaterialKeyword || '')
    .trim()
    .toLowerCase();
  const bom = await loadBom(args.productKeyword);
  if (!bom.success) {
    if (bom.code === 'AMBIGUOUS_MATERIAL' && target && bom.candidates?.length)
      return resolveCandidateConsensus(bom, target, args.targetMaterialKeyword);
    return bom;
  }
  const items = [...aggregateMaterials(bom.items).values()].filter((item) =>
    matchesTarget(item, target)
  );
  return {
    success: true,
    type: 'bom',
    data: {
      product: bom.material,
      totalItems: items.length,
      items: items.slice(0, MAX_DISPLAY_ITEMS),
    },
  };
}

async function whereUsed(args) {
  const found = await findMaterial(args.materialKeyword);
  if (!found.success) return found;
  const [products] = await pool.query(
    `SELECT DISTINCT bm.product_id FROM bom_details bd
     JOIN bom_masters bm ON bm.id = bd.bom_id
     JOIN materials m ON m.id = bm.product_id
     WHERE bd.material_id = ? AND bm.approved_by IS NOT NULL
       AND bm.deleted_at IS NULL AND m.deleted_at IS NULL AND m.status = 1`,
    [found.material.id]
  );
  // This is the same approved_at/id rule used by normal BOM explosion. During
  // revision the last approved version remains effective until its draft passes.
  const effectiveBoms = await BomExplosionService.getLatestApprovedBomMap(
    products.map((row) => row.product_id)
  );
  const bomIds = [...effectiveBoms.values()].map((bom) => bom.id);
  let parents = [];
  if (bomIds.length) {
    [parents] = await pool.query(
      `SELECT m.id AS product_id, m.code AS product_code, m.name AS product_name,
              m.specs AS product_specs, bm.id AS bom_id, bm.version,
              bd.quantity, bd.base_quantity, u.name AS unit
       FROM bom_details bd JOIN bom_masters bm ON bm.id = bd.bom_id
       JOIN materials m ON m.id = bm.product_id LEFT JOIN units u ON u.id = bd.unit_id
       WHERE bd.material_id = ? AND bm.id IN (?) AND bm.approved_by IS NOT NULL
         AND bm.deleted_at IS NULL AND m.deleted_at IS NULL AND m.status = 1
       ORDER BY m.code, bm.id, bd.id`,
      [found.material.id, bomIds]
    );
  }
  const productCount = new Set(parents.map((row) => Number(row.product_id))).size;
  const bomCount = new Set(parents.map((row) => Number(row.bom_id))).size;
  return {
    success: true,
    type: 'where_used',
    data: {
      material: found.material,
      directParents: parents.slice(0, MAX_PARENT_ROWS).map((row) => ({
        ...row,
        quantity: Number(row.quantity) / Number(row.base_quantity || 1),
      })),
      hasMore: parents.length > MAX_PARENT_ROWS,
      totalCount: bomCount,
      productCount,
      bomCount,
      referenceCount: parents.length,
    },
    targetRoute: '/basedata/boms',
    message: `已查询物料【${found.material.code} · ${found.material.name}】的反向用料关系，${productCount} 个产品的 ${bomCount} 份当前有效已审核BOM中共有 ${parents.length} 处直接引用。`,
    note: '按最新审核时间和BOM编号选择当前有效版本；不统计未审核草稿或已被后续审核版本替代的历史记录',
  };
}

async function compareBoms(args) {
  const first = await loadBom(args.productKeywordA);
  if (!first.success) return first;
  const second = await loadBom(args.productKeywordB);
  if (!second.success) return second;
  const a = aggregateMaterials(first.items);
  const b = aggregateMaterials(second.items);
  const differences = [];
  let sameCount = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(key);
    const right = b.get(key);
    const quantityA = left?.quantity ?? 0;
    const quantityB = right?.quantity ?? 0;
    if (left && right && Math.abs(quantityA - quantityB) < 0.000001) sameCount += 1;
    else
      differences.push({
        ...(left || right),
        quantityA,
        quantityB,
        difference: quantityA - quantityB,
      });
  }
  return {
    success: true,
    type: 'bom_comparison',
    data: {
      productA: first.material,
      productB: second.material,
      sameCount,
      differenceCount: differences.length,
      differences: differences.slice(0, MAX_DISPLAY_ITEMS),
    },
  };
}

async function checkBomStock(args) {
  const bom = await loadBom(args.productKeyword);
  if (!bom.success) return bom;
  if (!(await hasMatchingBaseUnits(bom.items)))
    return failure(
      'BOM 单位与物料主单位不同或缺失，请先在业务页面核对单位换算，暂不计算齐套套数',
      'UNIT_CONVERSION_REQUIRED'
    );
  const materials = [...aggregateMaterials(bom.items, true).values()];
  if (!materials.length) return failure('BOM 中没有可核算的叶子物料');
  const materialIds = [...new Set(materials.map((item) => item.materialId))];
  const placeholders = materialIds.map(() => '?').join(',');
  const [stocks] = await executeWithOperationalFallback(
    pool,
    (includePending) => ({
      sql: `SELECT material_id, SUM(quantity) AS quantity FROM ${operationalLocationStockSubquery({
        includePending,
      })} op_sb
       WHERE material_id IN (${placeholders}) GROUP BY material_id`,
      params: materialIds,
    }),
    'query'
  );
  const [reservations] = await pool.query(
    `SELECT material_id, SUM(reserved_quantity) AS quantity FROM inventory_reservations
     WHERE material_id IN (${placeholders}) AND status = 'active' GROUP BY material_id`,
    materialIds
  );
  const stockMap = new Map(stocks.map((row) => [Number(row.material_id), Number(row.quantity)]));
  const reservedMap = new Map(
    reservations.map((row) => [Number(row.material_id), Number(row.quantity)])
  );
  const planQuantity = args.planQuantity ?? 1;
  const shortages = [];
  let maxSets = Infinity;
  for (const item of materials) {
    const available = roundQuantity(
      Math.max(
        0,
        Precision.sub(stockMap.get(item.materialId) || 0, reservedMap.get(item.materialId) || 0)
      )
    );
    const required = roundQuantity(Precision.mul(item.quantity, planQuantity));
    if (item.quantity > 0) {
      // Quantity checks use the same six-place rounding as material issue checks.
      // round(demand, 6) <= available iff demand < available + half a quantum.
      // The strict upper bound also keeps a real one-quantum shortage visible.
      const possibleSets =
        available > 0
          ? Precision.decimal(available)
              .plus('0.0000005')
              .div(item.quantity)
              .ceil()
              .minus(1)
              .toNumber()
          : 0;
      maxSets = Math.min(maxSets, possibleSets);
    }
    if (required > available)
      shortages.push({
        ...item,
        available,
        required,
        shortage: roundQuantity(Precision.sub(required, available)),
      });
  }
  return {
    success: true,
    type: 'bom_feasibility',
    data: {
      product: bom.material,
      planQuantity,
      totalItems: materials.length,
      maxProducibleSets: Number.isFinite(maxSets) ? maxSets : 0,
      shortageCount: shortages.length,
      shortages: shortages.slice(0, MAX_DISPLAY_ITEMS),
    },
    note: '按叶子物料及全仓现存量扣除有效预留估算；未占用库存，正式投产仍需业务校验',
  };
}

async function productCost(args) {
  const bom = await loadBom(args.productKeyword);
  if (!bom.success) return bom;
  if (!(await hasMatchingBaseUnits(bom.items)))
    return failure(
      'BOM 单位与物料主单位不同或缺失，请先在业务页面核对单位换算，暂不计算成本',
      'UNIT_CONVERSION_REQUIRED'
    );
  const materials = [...aggregateMaterials(bom.items, true).values()];
  if (!materials.length) return failure('BOM 中没有可核算的叶子物料');
  const ids = [...new Set(materials.map((item) => item.materialId))];
  const [prices] = await pool.query(
    `SELECT id, cost_price FROM materials WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL`,
    ids
  );
  const priceMap = new Map(prices.map((row) => [Number(row.id), row.cost_price]));
  let knownMaterialCost = 0;
  let missingPriceCount = 0;
  const items = materials.map((item) => {
    const raw = priceMap.get(item.materialId);
    const price = Number(raw);
    const hasPrice =
      raw !== null && raw !== undefined && raw !== '' && Number.isFinite(price) && price > 0;
    if (!hasPrice) missingPriceCount += 1;
    const subtotal = hasPrice ? Precision.mul(item.quantity, price) : null;
    if (hasPrice) knownMaterialCost = Precision.add(knownMaterialCost, subtotal);
    return { ...item, unitCost: hasPrice ? price : null, subtotal };
  });
  return {
    success: true,
    type: 'product_cost_analysis',
    data: {
      product: bom.material,
      knownMaterialCost,
      missingPriceCount,
      complete: missingPriceCount === 0,
      items: items.slice(0, MAX_DISPLAY_ITEMS),
      totalItems: items.length,
    },
    note: '仅按物料档案成本核算叶子物料；缺价不填猜测值，不包含人工、制造费用或建议毛利',
  };
}

function safeRead(operation) {
  return async (args) => {
    try {
      return mapKeysToCamel(await operation(args));
    } catch (error) {
      logger.error('AI BOM分析查询失败', { operation: operation.name, code: error.code });
      return failure('BOM分析查询失败，请在业务页面核对数据或稍后重试', 'QUERY_FAILED');
    }
  };
}

module.exports = {
  queryBom: safeRead(queryBom),
  queryBomDetails: safeRead(queryBomDetails),
  whereUsed: safeRead(whereUsed),
  compareBoms: safeRead(compareBoms),
  checkBomStock: safeRead(checkBomStock),
  productCost: safeRead(productCost),
  loadBom,
  aggregateMaterials,
  hasMatchingBaseUnits,
};
