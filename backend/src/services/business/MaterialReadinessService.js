/**
 * MaterialReadinessService.js
 * @description 物料齐套检查 — 检查生产任务所需 BOM 物料库存是否充足
 */

const { pool } = require('../../config/db');
const Precision = require('../../utils/precision');
const BomExplosionService = require('../BomExplosionService');
const { ACTIVE_PURCHASING_ORDER_STATUSES } = require('../../constants/purchaseConstants');
const {
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
} = require('../../utils/operationalStockSql');

class MaterialReadinessService {
  /**
   * 检查指定生产任务的物料齐套情况
   * @param {number} taskId - 生产任务ID
   * @returns {Object} { ready, totalItems, readyItems, shortageItems, details }
   */
  static async checkByTask(taskId, stockBudget = null) {
    // 1. 获取任务信息
    const [tasks] = await pool.query(
      'SELECT id, code, product_id, quantity FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
      [taskId]
    );
    if (tasks.length === 0) {
      throw new Error('生产任务不存在');
    }
    const task = tasks[0];

    // 2. 获取产品的已审核有效 BOM
    const [bomMasters] = await pool.query(
      'SELECT id FROM bom_masters WHERE product_id = ? AND deleted_at IS NULL AND (status = 1 OR approved_by IS NOT NULL) ORDER BY status DESC, id DESC LIMIT 1',
      [task.product_id]
    );
    if (bomMasters.length === 0) {
      // 无 BOM 不能判定齐套：避免假齐套放行发料/开工
      return {
        ready: false,
        totalItems: 0,
        readyItems: 0,
        shortageItems: 0,
        details: [],
        taskCode: task.code,
        taskQuantity: task.quantity,
        message: '该产品无 BOM 定义，无法判定齐套',
      };
    }

    // 3. 获取 BOM 明细（若存在多级子BOM或树形明细，自动递归展开叶子物料）
    const [rawBomDetails] = await pool.query(
      `SELECT bd.id AS bom_detail_id, bd.material_id, bd.parent_id, bd.has_sub_bom,
              (bd.quantity / COALESCE(NULLIF(bd.base_quantity, 0), 1)) AS unit_quantity,
              m.code AS material_code, m.name AS material_name,
              u.name AS unit
       FROM bom_details bd
       LEFT JOIN materials m ON bd.material_id = m.id
       LEFT JOIN units u ON m.unit_id = u.id
       WHERE bd.bom_id = ? ORDER BY bd.id`,
      [bomMasters[0].id]
    );

    let bomDetails = rawBomDetails;
    if (rawBomDetails.some((d) => Number(d.has_sub_bom) === 1 || d.parent_id)) {
      const exploded = await BomExplosionService.explodeBom(
        task.product_id,
        bomMasters[0].id,
        task.quantity,
        true
      );
      if (exploded.length > 0) {
        const leafRows = exploded.filter((item) => item.is_leaf !== false);
        const sourceRows = leafRows.length > 0 ? leafRows : exploded;
        bomDetails = sourceRows.map((item) => ({
          bom_detail_id: item.bom_detail_id ?? null,
          material_id: item.material_id,
          unit_quantity: Number(item.quantity_per) || 0,
          material_code: item.material_code,
          material_name: item.material_name,
          unit: item.unit_name,
        }));
      }
    }

    if (bomDetails.length === 0) {
      return {
        ready: false,
        totalItems: 0,
        readyItems: 0,
        shortageItems: 0,
        details: [],
        taskCode: task.code,
        taskQuantity: task.quantity,
        message: 'BOM 无物料明细，无法判定齐套',
      };
    }

    // 4. 计算每种物料的需求量（BOM 单位用量 × 任务数量）
    const requirements = new Map();
    for (const item of bomDetails) {
      const key = String(item.material_id);
      const existing = requirements.get(key);
      if (existing) {
        existing.unit_quantity = Precision.add(existing.unit_quantity, item.unit_quantity);
        if (item.bom_detail_id != null) existing.bom_detail_ids.push(item.bom_detail_id);
      } else {
        requirements.set(key, {
          ...item,
          unit_quantity: Number(item.unit_quantity),
          bom_detail_ids: item.bom_detail_id != null ? [item.bom_detail_id] : [],
        });
      }
    }
    const materialIds = [...requirements.values()].map((item) => item.material_id);
    const materialPh = materialIds.map(() => '?').join(',');
    const [stockRows] = await executeWithOperationalFallback(
      pool,
      (includePending) => ({
        sql: `SELECT isb.material_id,
                GREATEST(
                  0,
                  SUM(isb.quantity) - COALESCE((
                    SELECT SUM(ir.reserved_quantity)
                      FROM inventory_reservations ir
                     WHERE ir.material_id = isb.material_id
                       AND ir.status = 'active'
                  ), 0)
                ) AS available_qty
         FROM ${operationalLocationStockSubquery({ includePending })} isb
         WHERE isb.material_id IN (${materialPh})
         GROUP BY isb.material_id`,
        params: materialIds,
      }),
      'query'
    );

    const stockMap = {};
    stockRows.forEach((s) => {
      stockMap[s.material_id] = Math.max(0, Number(s.available_qty) || 0);
    });

    // 4b. 扣除该生产任务已完成发料（并回补退料）的净已领用数量，避免已发料后重复报缺料
    const [issuedRows] = await pool.query(
      `SELECT movement.material_id, SUM(movement.signed_qty) AS net_issued_qty
       FROM (
         SELECT ioi.material_id,
                GREATEST(0, COALESCE(NULLIF(ioi.actual_quantity, 0), ioi.quantity)) AS signed_qty
         FROM inventory_outbound o
         JOIN inventory_outbound_items ioi ON ioi.outbound_id = o.id
         WHERE o.status IN ('completed', 'partial_completed')
           AND o.deleted_at IS NULL
           AND (o.production_task_id = ? OR (o.reference_type = 'production_task' AND o.reference_id = ?))
           AND ioi.material_id IN (${materialPh})
         UNION ALL
         SELECT ii.material_id, -ii.quantity AS signed_qty
         FROM inventory_inbound i
         JOIN inventory_inbound_items ii ON ii.inbound_id = i.id
         LEFT JOIN inventory_outbound source_outbound
           ON i.reference_type IN ('outbound', 'outbound_supplement')
          AND (source_outbound.id = i.reference_id
            OR (i.reference_id IS NULL AND source_outbound.outbound_no = i.reference_no COLLATE utf8mb4_unicode_ci))
         WHERE i.inbound_type = 'production_return'
           AND COALESCE(i.is_deleted, 0) = 0 AND i.deleted_at IS NULL
           AND i.status = 'completed'
           AND ii.material_id IN (${materialPh})
           AND ((i.reference_type = 'production_task' AND i.reference_id = ?)
             OR (source_outbound.reference_type = 'production_task' AND source_outbound.reference_id = ?)
             OR source_outbound.production_task_id = ?)
       ) movement
       GROUP BY movement.material_id`,
      [task.id, task.id, ...materialIds, ...materialIds, task.id, task.id, task.id]
    );
    const issuedMap = {};
    (issuedRows || []).forEach((r) => {
      issuedMap[r.material_id] = Math.max(0, Number(r.net_issued_qty) || 0);
    });

    // 4c. 统计本系统活跃采购订单中的未入库在途数量（与生产计划汇总、缺料统计统一口径）
    const purchasingMap = {};
    try {
      const statusPh = ACTIVE_PURCHASING_ORDER_STATUSES.map(() => '?').join(',');
      const [purchasingRows] = await pool.query(
        `SELECT poi.material_id,
                SUM(GREATEST(COALESCE(poi.quantity, 0) - COALESCE(poi.warehoused_quantity, 0), 0)) AS purchasing_qty
         FROM purchase_order_items poi
         INNER JOIN purchase_orders po ON po.id = poi.order_id
         WHERE poi.material_id IN (${materialPh})
           AND po.deleted_at IS NULL
           AND po.order_no NOT LIKE 'NG-%'
           AND po.status IN (${statusPh})
         GROUP BY poi.material_id`,
        [...materialIds, ...ACTIVE_PURCHASING_ORDER_STATUSES]
      );
      (purchasingRows || []).forEach((r) => {
        purchasingMap[r.material_id] = Math.max(0, Number(r.purchasing_qty) || 0);
      });
    } catch (error) {
      const code = String(error?.code || '').toUpperCase();
      const message = String(error?.sqlMessage || error?.message || '');
      if (
        !(
          (code === 'ER_NO_SUCH_TABLE' || /no such table/i.test(message)) &&
          /(purchase_orders|purchase_order_items)/i.test(message)
        )
      ) {
        throw error;
      }
    }

    // 5. 汇总结果
    const details = [...requirements.values()].map((item) => {
      const grossRequiredQty = Precision.mul(item.unit_quantity, task.quantity);
      const issuedQty = Math.min(grossRequiredQty, issuedMap[item.material_id] || 0);
      const requiredQty = Math.max(0, Precision.sub(grossRequiredQty, issuedQty));
      const key = String(item.material_id);
      if (stockBudget && !stockBudget.has(key)) stockBudget.set(key, stockMap[key] || 0);
      const availableQty = stockBudget ? stockBudget.get(key) : stockMap[key] || 0;
      const shortageQty = Math.max(0, Precision.sub(requiredQty, availableQty));
      const purchasingQty = purchasingMap[item.material_id] || 0;
      if (stockBudget) stockBudget.set(key, Math.max(0, Precision.sub(availableQty, requiredQty)));
      return {
        bom_detail_id: item.bom_detail_id,
        bom_detail_ids: item.bom_detail_ids,
        material_id: item.material_id,
        material_code: item.material_code,
        material_name: item.material_name,
        unit: item.unit,
        unit_quantity: Number(item.unit_quantity),
        gross_required_qty: grossRequiredQty,
        issued_qty: issuedQty,
        required_qty: requiredQty,
        available_qty: availableQty,
        shortage_qty: shortageQty,
        purchasing_qty: purchasingQty,
        is_ready: shortageQty === 0,
      };
    });

    const readyItems = details.filter((d) => d.is_ready).length;
    const shortageItems = details.length - readyItems;

    return {
      ready: shortageItems === 0,
      totalItems: details.length,
      readyItems,
      shortageItems,
      taskCode: task.code,
      taskQuantity: task.quantity,
      details,
    };
  }

  /**
   * 批量检查多个任务的齐套情况
   * @param {number[]} taskIds
   */
  static async checkBatch(taskIds) {
    const results = [];
    // Read-only allocation by input priority; this is a projection, not a stock reservation.
    let stockBudget = new Map();
    const seenTasks = new Set();
    for (const taskId of taskIds) {
      if (seenTasks.has(String(taskId))) continue;
      seenTasks.add(String(taskId));
      try {
        const taskBudget = new Map(stockBudget);
        const result = await this.checkByTask(taskId, taskBudget);
        stockBudget = taskBudget;
        results.push({ taskId, ...result });
      } catch {
        results.push({ taskId, ready: false, error: '生产任务齐套检查失败，请稍后重试' });
      }
    }
    return results;
  }
}

module.exports = MaterialReadinessService;
