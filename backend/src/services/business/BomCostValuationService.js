const Decimal = require('decimal.js');
const BomExplosionService = require('../BomExplosionService');
const { parseBomQuantity } = require('../../utils/bomQuantity');

const MATERIAL_UNIT_COST_SQL = `COALESCE(
  (SELECT sc.standard_price FROM standard_costs sc
   WHERE sc.material_id = m.id AND sc.is_active = 1
     AND sc.effective_date <= CURDATE()
     AND (sc.expiry_date IS NULL OR sc.expiry_date > CURDATE())
   ORDER BY sc.effective_date DESC, sc.id DESC LIMIT 1),
  NULLIF(m.cost_price, 0), NULLIF(m.price, 0), 0
)`;

/** Read one approved BOM per material and its referenced structures in the caller's transaction. */
async function calculateMaterialCosts(
  connection,
  productIds,
  { materialPrices = null, preferFrozen = false, skipRootFrozen = false } = {}
) {
  const roots = [...new Set(productIds.map(Number))];
  const materials = new Map((materialPrices || []).map((row) => [Number(row.id), row]));
  const preferred = new Map();
  const boms = new Map();
  const details = new Map();
  const readMaterials = new Set();
  const readBoms = new Set();
  const readReferences = new Set();
  let pending = roots;

  while (pending.length) {
    const batch = pending.filter((id) => !readMaterials.has(id));
    if (!batch.length) break;
    batch.forEach((id) => readMaterials.add(id));
    const missing = batch.filter((id) => !materials.has(id));
    if (missing.length) {
      const [rows] = await connection.query(
        `SELECT m.id, m.code, m.name, ${MATERIAL_UNIT_COST_SQL} AS unit_price,
         (SELECT SUM(sc.standard_price) FROM standard_costs sc WHERE sc.material_id = m.id
          AND sc.is_active = 1 AND sc.effective_date <= CURDATE()
          AND (sc.expiry_date IS NULL OR sc.expiry_date > CURDATE())) AS frozen_price
         FROM materials m WHERE m.id IN (?) AND m.deleted_at IS NULL AND m.status = 1`,
        [missing]
      );
      rows.forEach((row) => materials.set(Number(row.id), row));
    }
    const chosen = await BomExplosionService.getLatestApprovedBomMap(batch, connection);
    chosen.forEach((bom, id) => {
      preferred.set(Number(id), Number(bom.id));
      boms.set(Number(bom.id), bom);
    });
    pending = [];
    let unread = [...boms.keys()].filter((id) => !readBoms.has(id));
    while (unread.length) {
      unread.forEach((id) => readBoms.add(id));
      const [rows] = await connection.query(
        `SELECT id, bom_id, material_id, quantity, base_quantity, unit_id, level, parent_id, has_sub_bom, ref_bom_id
           FROM bom_details
          WHERE bom_id IN (?)
          ORDER BY bom_id, level, id`,
        [unread]
      );
      unread.forEach((id) => details.set(id, []));
      const referenceIds = new Set();
      rows.forEach((row) => {
        details.get(Number(row.bom_id)).push(row);
        pending.push(Number(row.material_id));
        const ref = Number(row.ref_bom_id);
        if (ref && !readReferences.has(ref) && !boms.has(ref)) referenceIds.add(ref);
      });
      if (referenceIds.size) {
        const ids = [...referenceIds];
        ids.forEach((id) => readReferences.add(id));
        const [referenced] = await connection.query(
          `SELECT id, product_id, version, status, remark, attachment, approved_by, approved_at,
                  created_by, updated_by, created_at, updated_at, deleted_at
             FROM bom_masters
            WHERE id IN (?) AND approved_by IS NOT NULL AND deleted_at IS NULL`,
          [ids]
        );
        referenced.forEach((bom) => boms.set(Number(bom.id), bom));
      }
      unread = [...boms.keys()].filter((id) => !readBoms.has(id));
    }
    pending = [...new Set(pending)].filter((id) => !readMaterials.has(id));
  }

  const cache = new Map();
  const missingResult = (id, reason) => ({
    amount: new Decimal(0),
    complete: false,
    missingMaterials: [
      {
        id,
        code: materials.get(id)?.code || String(id),
        name: materials.get(id)?.name || '',
        reason,
      },
    ],
  });
  const addResults = (results) => ({
    amount: results.reduce((sum, result) => sum.plus(result.amount), new Decimal(0)),
    complete: results.every((result) => result.complete),
    missingMaterials: results.flatMap((result) => result.missingMaterials),
  });

  function calculate(id, refBomId = null, ancestors = [], requireBom = false) {
    const material = materials.get(id);
    if (!material) return missingResult(id, '物料不存在、已删除或停用');
    const bomId = refBomId || preferred.get(id);
    if (requireBom && (!bomId || !boms.has(bomId) || Number(boms.get(bomId).product_id) !== id))
      return missingResult(id, '引用BOM不存在、未审核或不属于该物料');
    if (
      preferFrozen &&
      (!skipRootFrozen || ancestors.length > 0) &&
      Number(material.frozen_price) > 0
    )
      return {
        amount: new Decimal(material.frozen_price),
        complete: true,
        missingMaterials: [],
        sourceType: 'frozen_standard',
      };
    const key = `${id}:${bomId || 0}`;
    if (cache.has(key)) return cache.get(key);
    if (ancestors.includes(id) || ancestors.length >= 20)
      return missingResult(id, 'BOM循环引用或层级超过限制');
    if (!bomId) {
      const price = Number(material.unit_price ?? material.suggested_price);
      const result =
        Number.isFinite(price) && price > 0
          ? {
              amount: new Decimal(price),
              complete: true,
              missingMaterials: [],
              sourceType: 'purchase_average',
            }
          : missingResult(id, '缺少有效单价');
      cache.set(key, result);
      return result;
    }
    const bom = boms.get(bomId);
    if (!bom || Number(bom.product_id) !== id)
      return missingResult(id, '引用BOM不存在、未审核或不属于该物料');
    const lines = details.get(bomId) || [];
    if (!lines.length) return missingResult(id, '已审核BOM没有明细');
    const ids = new Set(lines.map((line) => Number(line.id)));
    const rootLines = lines.filter(
      (line) => !Number(line.parent_id) || !ids.has(Number(line.parent_id))
    );
    const children = new Map();
    const lineResults = new Map();
    lines.forEach((line) => {
      const parentId = Number(line.parent_id);
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId).push(line);
    });
    function lineCost(line, visited = []) {
      const childId = Number(line.material_id);
      const quantity = parseBomQuantity(line.quantity, { allowZero: true });
      const base = parseBomQuantity(line.base_quantity ?? 1);
      if (quantity === null || base === null)
        return missingResult(childId, 'BOM用量或用量基数无效');
      if (quantity === 0) return { amount: new Decimal(0), complete: true, missingMaterials: [] };
      if (visited.includes(Number(line.id))) return missingResult(childId, 'BOM明细存在循环层级');
      const inline = children.get(Number(line.id)) || [];
      let result;
      if (inline.length) {
        const expanded = inline.map((child) => lineCost(child, [...visited, Number(line.id)]));
        if (Number(line.has_sub_bom))
          expanded.push(
            calculate(childId, Number(line.ref_bom_id) || null, [...ancestors, id], true)
          );
        result = addResults(expanded);
      } else {
        result = calculate(
          childId,
          Number(line.has_sub_bom) ? Number(line.ref_bom_id) || null : null,
          [...ancestors, id],
          Boolean(Number(line.has_sub_bom))
        );
      }
      const ratio = new Decimal(quantity).div(base);
      const valued = { ...result, amount: result.amount.times(ratio) };
      lineResults.set(Number(line.id), { result: valued, ratio, unitCost: result.amount });
      return valued;
    }
    const result = rootLines.length
      ? addResults(rootLines.map((line) => lineCost(line)))
      : missingResult(id, 'BOM明细没有有效根节点');
    const lineValues = [];
    function display(line, parentRatio = new Decimal(1)) {
      const valued = lineResults.get(Number(line.id));
      if (!valued) return;
      const quantityPer = valued.ratio.times(parentRatio);
      lineValues.push({
        id: Number(line.id),
        quantityPer: quantityPer.toNumber(),
        unitCost: valued.unitCost.toNumber(),
        subtotal: Number(valued.result.amount.times(parentRatio).toFixed(2)),
      });
      (children.get(Number(line.id)) || []).forEach((child) => display(child, quantityPer));
    }
    rootLines.forEach((line) => display(line));
    Object.assign(result, { sourceType: 'rollup', hasBom: true, bomId, lineValues });
    cache.set(key, result);
    return result;
  }

  return new Map(
    roots.map((id) => {
      const result = calculate(id);
      const { amount, ...metadata } = result;
      const unique = new Map(
        result.missingMaterials.map((item) => [`${item.id}:${item.reason}`, item])
      );
      return [
        id,
        { ...metadata, cost: Number(amount.toFixed(2)), missingMaterials: [...unique.values()] },
      ];
    })
  );
}

module.exports = { calculateMaterialCosts, MATERIAL_UNIT_COST_SQL };
