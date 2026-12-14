/**
 * 批次追溯控制器
 * 提供批次追溯查询接口，支持正向和反向追溯查询
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');

const BatchManagementService = require('../../../services/business/BatchManagementService');
const FIFOOutboundService = require('../../../services/business/FIFOOutboundService');
const InventoryTraceabilityService = require('../../../services/business/InventoryTraceabilityService');
const ProductSalesTraceabilityService = require('../../../services/business/ProductSalesTraceabilityService');
const db = require('../../../config/db');
const { parsePagination } = require('../../../utils/safePagination');
const ExcelJS = require('exceljs');
const { getInventoryTransactionTypeText } = require('../../../constants/systemConstants');
const BusinessTypeService = require('../../../services/BusinessTypeService');
const {
  executeWithOperationalFallback,
  operationalLedgerUnionSubquery,
} = require('../../../utils/operationalStockSql');

const buildBatchSupplierSql = (includePending, materialIdExpr, batchNumberExpr) => {
  const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
  return `COALESCE(
    (SELECT NULLIF(op_sup.supplier_name, '')
     FROM ${ledgerSrc} op_sup
     WHERE op_sup.material_id = ${materialIdExpr}
       AND op_sup.batch_number = ${batchNumberExpr}
       AND op_sup.quantity > 0
       AND NULLIF(op_sup.supplier_name, '') IS NOT NULL
     ORDER BY op_sup.created_at ASC
     LIMIT 1),
    (SELECT s.name
     FROM inventory_ledger il_sup
     JOIN suppliers s ON il_sup.supplier_id = s.id
     WHERE il_sup.material_id = ${materialIdExpr}
       AND il_sup.batch_number = ${batchNumberExpr}
       AND il_sup.quantity > 0
     ORDER BY il_sup.created_at ASC
     LIMIT 1)
  )`;
};

const toRows = (result) =>
  Array.isArray(result.rows) ? result.rows : result.rows ? [result.rows] : [];
const toPlainRows = (result) => {
  if (Array.isArray(result)) {
    return Array.isArray(result[0]) ? result[0] : result;
  }
  return toRows(result);
};

const getBatchDetailsData = async (materialCode, batchNumber) => {
  const batchRows = toRows(
    await executeWithOperationalFallback(
      db,
      (includePending) => {
        const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
        return {
          sql: `
            SELECT
              MIN(il.location_id) as location_id,
              il.material_id,
              il.batch_number,
              SUM(il.quantity) as current_quantity,
              SUM(CASE WHEN il.quantity > 0 THEN il.quantity ELSE 0 END) as original_quantity,
              COALESCE(MIN(CASE WHEN il.quantity > 0 THEN il.created_at END), MIN(il.created_at)) as receipt_date,
              MIN(il.created_at) as created_at,
              m.code as material_code,
              m.name as material_name,
              m.specs as specification,
              u.name as unit,
              ${buildBatchSupplierSql(includePending, 'il.material_id', 'il.batch_number')} as supplier_name,
              (SELECT l2.name
               FROM ${ledgerSrc} il3
               LEFT JOIN locations l2 ON il3.location_id = l2.id
               WHERE il3.material_id = il.material_id
                 AND il3.batch_number = il.batch_number
               ORDER BY il3.created_at ASC
               LIMIT 1) as location,
              CASE WHEN SUM(il.quantity) > 0 THEN 'active' ELSE 'depleted' END as status
            FROM ${ledgerSrc} il
            LEFT JOIN materials m ON il.material_id = m.id
            LEFT JOIN units u ON m.unit_id = u.id
            WHERE m.code = ? AND il.batch_number = ?
            GROUP BY il.material_id, il.batch_number, m.code, m.name, m.specs, u.name
            LIMIT 1
          `,
          params: [materialCode, batchNumber],
        };
      },
      'query'
    )
  );

  if (batchRows.length === 0) {
    return null;
  }

  const transactionRows = toRows(
    await executeWithOperationalFallback(
      db,
      (includePending) => ({
        sql: `
          SELECT
            il.id,
            il.material_id,
            il.location_id,
            il.transaction_type,
            il.transaction_no,
            il.reference_no,
            il.reference_type,
            il.quantity,
            il.before_quantity,
            il.after_quantity,
            il.unit_id,
            il.batch_number,
            il.unit_cost,
            il.total_value,
            il.supplier_name,
            il.expiry_date,
            il.operator,
            il.remark,
            il.transaction_date,
            il.created_at,
            l.name as location_name
          FROM ${operationalLedgerUnionSubquery({ includePending })} il
          LEFT JOIN locations l ON il.location_id = l.id
          WHERE il.material_id = (SELECT id FROM materials WHERE code = ?)
            AND il.batch_number = ?
          ORDER BY il.created_at ASC, ABS(il.id) ASC
        `,
        params: [materialCode, batchNumber],
      }),
      'query'
    )
  );

  return {
    batch_info: batchRows[0],
    transaction_history: transactionRows,
  };
};

const batchTraceabilityController = {
  /**
   * 统一追溯查询接口 - 自动识别物料类型
   */
  async getUnifiedTraceability(req, res) {
    try {
      const { materialCode, batchNumber } = req.query;

      if (!materialCode) {
        return ResponseHandler.error(res, '物料编码不能为空', 'VALIDATION_ERROR', 400);
      }

      // 单表架构：统一查询 traceability 表（原材料/成品均在此表中）
      if (!batchNumber) {
        return ResponseHandler.error(res, '请提供批次号查询追溯', 'VALIDATION_ERROR', 400);
      }

      // 查询批次信息（统一聚合正式台账与待财务过账业务流水）
      const batchResult = await executeWithOperationalFallback(
        db,
        (includePending) => {
          const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
          return {
            sql: `
              SELECT
                il.material_id,
                il.batch_number,
                SUM(il.quantity) as current_quantity,
                SUM(CASE WHEN il.quantity > 0 THEN il.quantity ELSE 0 END) as original_quantity,
                COALESCE(MIN(CASE WHEN il.quantity > 0 THEN il.created_at END), MIN(il.created_at)) as receipt_date,
                MIN(il.created_at) as created_at,
                m.code as material_code,
                m.name as material_name,
                m.specs as specification,
                m.material_type,
                u.name as unit,
                ${buildBatchSupplierSql(includePending, 'il.material_id', 'il.batch_number')} as supplier_name,
                'active' as status
              FROM ${ledgerSrc} il
              LEFT JOIN materials m ON il.material_id = m.id
              LEFT JOIN units u ON m.unit_id = u.id
              WHERE m.code = ? AND il.batch_number = ?
              GROUP BY il.material_id, il.batch_number, m.code, m.name, m.specs, m.material_type, u.name
              LIMIT 1
            `,
            params: [materialCode, batchNumber],
          };
        },
        'query'
      );

      // 由于 db.query 底层拦截器有可能会将 len=1 的数组直接解压为对象
      const safeBatchRows = Array.isArray(batchResult.rows)
        ? batchResult.rows
        : batchResult.rows
          ? [batchResult.rows]
          : [];

      if (safeBatchRows.length === 0) {
        // 友好提示：区分「物料不存在」与「物料存在但无此批次」
        let materialExists = false;
        let recentBatches = [];
        try {
          const matResult = await db.query(
            'SELECT id, code, name FROM materials WHERE code = ? AND deleted_at IS NULL LIMIT 1',
            [materialCode]
          );
          const matRows = Array.isArray(matResult.rows)
            ? matResult.rows
            : matResult.rows
              ? [matResult.rows]
              : [];
          materialExists = matRows.length > 0;
          if (materialExists) {
            const recentResult = await executeWithOperationalFallback(
              db,
              (includePending) => ({
                sql: `SELECT il.batch_number AS batchNumber,
                             SUM(il.quantity) AS quantity,
                             MAX(il.created_at) AS lastAt
                      FROM ${operationalLedgerUnionSubquery({ includePending })} il
                      JOIN materials m ON m.id = il.material_id
                      WHERE m.code = ?
                        AND il.batch_number IS NOT NULL
                        AND il.batch_number <> ''
                      GROUP BY il.batch_number
                      ORDER BY lastAt DESC
                      LIMIT 5`,
                params: [materialCode],
              }),
              'query'
            );
            const rawRecent = Array.isArray(recentResult.rows)
              ? recentResult.rows
              : recentResult.rows
                ? [recentResult.rows]
                : [];
            // 统一 camel，避免下游 dual-case
            recentBatches = rawRecent.map((b) => ({
              batchNumber: b.batchNumber ?? b.batch_number ?? null,
              quantity: b.quantity,
              lastAt: b.lastAt ?? b.last_at ?? null,
            }));
          }
        } catch {
          // 提示查询失败不影响主错误
        }

        const recentLabels = recentBatches.map((b) => b.batchNumber).filter(Boolean);
        const hint = !materialExists
          ? `物料编码「${materialCode}」不存在或已删除`
          : recentLabels.length
            ? `物料「${materialCode}」存在，但未找到批次「${batchNumber}」。最近批次示例：${recentLabels.join('、')}`
            : `物料「${materialCode}」存在，但台账中尚无任何批次流水（可能尚未入库）`;

        const err = new Error(hint);
        err.details = {
          materialCode,
          batchNumber,
          materialExists,
          recentBatches,
          tip: '请确认物料编码与批次号是否与入库/检验台账一致',
        };
        return ResponseHandler.error(res, hint, 'NOT_FOUND', 404, err);
      }

      const batchInfo = safeBatchRows[0];

      // 查询该批次的流水记录（含待财务过账流水）
      const transactionResult = await executeWithOperationalFallback(
        db,
        (includePending) => ({
          sql: `
            SELECT
              il.id,
              il.material_id,
              il.location_id,
              il.transaction_type,
              il.transaction_no,
              il.reference_no,
              il.reference_type,
              il.quantity,
              il.before_quantity,
              il.after_quantity,
              il.unit_id,
              il.batch_number,
              il.unit_cost,
              il.total_value,
              il.supplier_name,
              il.expiry_date,
              il.operator,
              il.remark,
              il.transaction_date,
              il.created_at,
              l.name as location_name
            FROM ${operationalLedgerUnionSubquery({ includePending })} il
            LEFT JOIN locations l ON il.location_id = l.id
            WHERE il.material_id = (SELECT id FROM materials WHERE code = ?)
              AND il.batch_number = ?
            ORDER BY il.created_at ASC, ABS(il.id) ASC
          `,
          params: [materialCode, batchNumber],
        }),
        'query'
      );
      const safeTransactionRows = Array.isArray(transactionResult.rows)
        ? transactionResult.rows
        : transactionResult.rows
          ? [transactionResult.rows]
          : [];

      // ✅ 将同一 reference_no+transaction_type 的多条台账合并，防止 FIFO 跨批次出库显示多条
      const mergedTransactions = [];
      const txMap = new Map();
      for (const tx of safeTransactionRows) {
        const key = `${tx.reference_no || ''}__${tx.transaction_type}`;
        if (txMap.has(key)) {
          const existing = txMap.get(key);
          existing.quantity = parseFloat(existing.quantity) + parseFloat(tx.quantity);
        } else {
          const clone = { ...tx };
          clone.quantity = parseFloat(tx.quantity);
          txMap.set(key, clone);
          mergedTransactions.push(clone);
        }
      }

      const responseData = {
        type: 'material',
        batch_info: {
          material_code: batchInfo.material_code,
          material_name: batchInfo.material_name,
          batch_number: batchInfo.batch_number,
          specification: batchInfo.specification,
          original_quantity: batchInfo.original_quantity,
          current_quantity: batchInfo.current_quantity,
          receipt_date: batchInfo.receipt_date || batchInfo.created_at,
          supplier_name: batchInfo.supplier_name,
          status: batchInfo.status || 'active',
          unit: batchInfo.unit,
        },
        transaction_history: mergedTransactions,
      };

      // 智能探测物料类型并扩展全链路数据
      try {
        const [typeSignals] = await executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
          SELECT
            m.material_type,
            EXISTS(
              SELECT 1
              FROM product_sales_traceability pst
              WHERE pst.product_code = m.code
                AND pst.product_batch_number = ?
              LIMIT 1
            ) as has_sales_trace,
            EXISTS(
              SELECT 1
              FROM batch_relationships br
              WHERE br.child_material_code = m.code
                AND br.child_batch_number = ?
                AND br.relationship_type = 'consume'
              LIMIT 1
            ) as has_child_relation,
            EXISTS(
              SELECT 1
              FROM ${operationalLedgerUnionSubquery({ includePending })} il
              WHERE il.material_id = m.id
                AND il.batch_number = ?
                AND il.transaction_type = 'production_inbound'
              LIMIT 1
            ) as has_production_inbound
          FROM materials m
          WHERE m.code = ?
          LIMIT 1
          `,
          params: [batchNumber, batchNumber, batchNumber, materialCode],
        }));
        const signal = typeSignals[0] || {};
        const isProduct =
          signal.material_type === 'product' ||
          signal.material_type === 'finished_goods' ||
          Boolean(signal.has_sales_trace) ||
          Boolean(signal.has_child_relation) ||
          Boolean(signal.has_production_inbound);

        responseData.isProduct = isProduct;
        responseData.type = isProduct ? 'product' : signal.material_type || 'material';

        if (!isProduct) {
          // 原材料：正向追溯查询生产去向及最终客户
          const traceChainResult = await executeWithOperationalFallback(
            db.pool,
            (includePending) => ({
              sql: `
              SELECT
                m2.code as product_code,
                m2.name as product_name,
                m2.specs as product_specification,
                br.child_batch_number as product_batch,
                COALESCE(prod_tx.production_date, br.created_at) as production_date,
                pst.customer_name,
                pst.outbound_no,
                pst.allocated_quantity,
                pst.delivery_date,
                pst.created_at as sales_created_at,
                br.consumed_quantity
              FROM batch_relationships br
              LEFT JOIN materials m2 ON m2.code = br.child_material_code
              LEFT JOIN (
                SELECT material_id, batch_number, MIN(created_at) as production_date
                FROM ${operationalLedgerUnionSubquery({ includePending })} op_prod_tx
                WHERE quantity > 0
                GROUP BY material_id, batch_number
              ) prod_tx
                ON prod_tx.material_id = m2.id
               AND prod_tx.batch_number = br.child_batch_number
              LEFT JOIN product_sales_traceability pst
                ON pst.product_code = br.child_material_code
               AND pst.product_batch_number = br.child_batch_number
              WHERE br.parent_material_code = ?
                AND br.parent_batch_number = ?
                AND br.relationship_type = 'consume'
              ORDER BY prod_tx.production_date ASC, pst.created_at ASC
              `,
              params: [materialCode, batchNumber],
            })
          );

          const traceRecords = toPlainRows(traceChainResult);
          if (traceRecords.length > 0) {
            responseData.steps = traceRecords.map((r) => ({
              step_type: r.customer_name ? 'SALES_OUT' : 'PRODUCTION_IN',
              step_name: r.customer_name ? '成品销售发货' : '生产耗用装配',
              status: 'completed',
              reference_no: r.outbound_no || r.product_batch,
              remarks: r.customer_name || '生产耗用',
              quantity: r.allocated_quantity || r.consumed_quantity,
              created_at: r.sales_created_at || r.delivery_date || r.production_date,
              product_name: r.product_name,
              product_code: r.product_code,
              product_specification: r.product_specification,
              product_batch: r.product_batch,
            }));
          }
        } else {
          // 成品：调用反向追溯查询使用的材料及后续销售情况
          const fullTraceResult = await ProductSalesTraceabilityService.getProductFullTraceability(
            materialCode,
            batchNumber
          );

          if (fullTraceResult.success && fullTraceResult.data) {
            const salesRecords = fullTraceResult.data.sales_records || [];
            const tracedOutboundNos = new Set(
              salesRecords.map((r) => r.outbound_no).filter(Boolean)
            );
            const productSteps = [];

            for (const tx of mergedTransactions) {
              if (
                tx.transaction_type === 'sales_outbound' &&
                tracedOutboundNos.has(tx.reference_no)
              ) {
                continue;
              }
              productSteps.push({
                id: `tx_${tx.id || tx.reference_no}`,
                step_type: tx.quantity > 0 ? 'PRODUCTION_IN' : 'INVENTORY_MOVE',
                step_name: getInventoryTransactionTypeText(tx.transaction_type) || '库存流转',
                status: 'completed',
                reference_no: tx.reference_no,
                quantity: Math.abs(Number(tx.quantity) || 0),
                unit: batchInfo.unit,
                operator: tx.operator,
                location: tx.location_name,
                remarks: tx.remark,
                created_at: tx.created_at,
                start_time: tx.created_at,
              });
            }

            salesRecords.forEach((r, idx) => {
              productSteps.push({
                id: `sale_${r.outbound_no || idx}`,
                step_type: 'SALES_OUT',
                step_name: '销售出库',
                status: 'completed',
                reference_no: r.outbound_no,
                remarks: r.customer_name ? `客户：${r.customer_name}` : '',
                quantity: r.allocated_quantity,
                unit: batchInfo.unit,
                created_at: r.sales_created_at || r.delivery_date,
                start_time: r.sales_created_at || r.delivery_date,
              });
            });

            productSteps.sort(
              (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
            );

            responseData.product_code = materialCode;
            responseData.product_name = batchInfo.material_name;
            responseData.product_batch = batchNumber;
            responseData.production_materials = fullTraceResult.data.raw_materials || [];
            responseData.raw_materials = fullTraceResult.data.raw_materials || [];
            responseData.sales_records = salesRecords;
            responseData.traceability_summary = fullTraceResult.data.traceability_summary || null;
            responseData.steps = productSteps;
          }
        }
      } catch (extErr) {
        logger.warn('全链路数据扩展失败，将仅返回基础批次流水:', extErr);
      }

      // 不管是原料还是成品，尝试查询它是否有 BOM 配方（它可能是一个半成品）
      try {
        const [bomMasters] = await db.pool.execute(
          `SELECT id FROM bom_masters
           WHERE product_id = (SELECT id FROM materials WHERE code = ?)
           ORDER BY CASE WHEN approved_by IS NOT NULL THEN 0 ELSE 1 END, created_at DESC
           LIMIT 1`,
          [materialCode]
        );

        if (bomMasters.length > 0) {
          const bomId = bomMasters[0].id;

          // 步骤1：从 batch_relationships 查本批产品实际使用的原料批次（含待财务过账采购批次）
          const [actualConsumed] = await executeWithOperationalFallback(
            db.pool,
            (includePending) => {
              const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
              return {
                sql: `SELECT DISTINCT
                   m.code  as raw_material_code,
                   m.name  as raw_material_name,
                   m.specs as specification,
                   u.name  as unit,
                   br.consumed_quantity,
                   br.parent_batch_number as raw_material_batch,
                   ${buildBatchSupplierSql(includePending, 'm.id', 'br.parent_batch_number')} as supplier_name,
                   (SELECT il_dt.created_at
                    FROM ${ledgerSrc} il_dt
                    WHERE il_dt.material_id = m.id
                      AND il_dt.batch_number = br.parent_batch_number
                      AND il_dt.quantity > 0
                    ORDER BY il_dt.created_at ASC
                    LIMIT 1) as purchase_date
                 FROM batch_relationships br
                 JOIN materials m ON m.code = br.parent_material_code
                 LEFT JOIN units u ON m.unit_id = u.id
                 WHERE br.child_batch_number = ?
                   AND (br.child_material_code = ? OR br.child_material_code IS NULL)
                   AND br.relationship_type = 'consume'
                 ORDER BY m.code`,
                params: [batchNumber, materialCode],
              };
            }
          );

          if (actualConsumed.length > 0) {
            responseData.bom_components = actualConsumed;
          } else {
            const [batchInbTime] = await executeWithOperationalFallback(
              db.pool,
              (includePending) => ({
                sql: `SELECT created_at as inbound_time
                      FROM ${operationalLedgerUnionSubquery({ includePending })} op_inb
                      WHERE batch_number = ? AND quantity > 0
                      ORDER BY created_at ASC LIMIT 1`,
                params: [batchNumber],
              })
            );
            const inboundCutoff =
              batchInbTime.length > 0 ? batchInbTime[0].inbound_time : new Date();

            const [bomDetails] = await executeWithOperationalFallback(
              db.pool,
              (includePending) => {
                const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
                return {
                  sql: `SELECT
                     m.code as raw_material_code,
                     m.name as raw_material_name,
                     m.specs as specification,
                     u.name as unit,
                     bd.quantity as consumed_quantity,
                     (SELECT il_b.batch_number
                      FROM ${ledgerSrc} il_b
                      WHERE il_b.material_id = m.id
                        AND il_b.quantity > 0
                        AND il_b.batch_number IS NOT NULL AND il_b.batch_number != ''
                        AND il_b.created_at <= ?
                      ORDER BY il_b.created_at DESC
                      LIMIT 1) as raw_material_batch,
                     COALESCE(
                       (SELECT NULLIF(op_s.supplier_name, '')
                        FROM ${ledgerSrc} op_s
                        WHERE op_s.material_id = m.id
                          AND op_s.quantity > 0
                          AND op_s.created_at <= ?
                          AND NULLIF(op_s.supplier_name, '') IS NOT NULL
                        ORDER BY op_s.created_at DESC
                        LIMIT 1),
                       (SELECT s.name
                        FROM inventory_ledger il_s
                        JOIN suppliers s ON il_s.supplier_id = s.id
                        WHERE il_s.material_id = m.id
                          AND il_s.quantity > 0
                          AND il_s.created_at <= ?
                        ORDER BY il_s.created_at DESC
                        LIMIT 1)
                     ) as supplier_name,
                     (SELECT il_d.created_at
                      FROM ${ledgerSrc} il_d
                      WHERE il_d.material_id = m.id
                        AND il_d.quantity > 0
                        AND il_d.created_at <= ?
                      ORDER BY il_d.created_at DESC
                      LIMIT 1) as purchase_date
                   FROM bom_details bd
                   LEFT JOIN materials m ON bd.material_id = m.id
                   LEFT JOIN units u ON m.unit_id = u.id
                   WHERE bd.bom_id = ?`,
                  params: [inboundCutoff, inboundCutoff, inboundCutoff, inboundCutoff, bomId],
                };
              }
            );
            responseData.bom_components = bomDetails;
            logger.info(
              `批次 ${batchNumber} 无实际领料记录，展示 BOM 配方（含截止 ${inboundCutoff} 前最近采购批次）`
            );
          }
        }
      } catch (bomErr) {
        logger.warn('获取BOM清单失败:', bomErr);
      }

      ResponseHandler.success(res, responseData, '批次追溯查询成功');
    } catch (error) {
      logger.error('统一追溯查询失败:', error);
      ResponseHandler.error(res, '统一追溯查询失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取批次追溯链路
   */
  async getBatchTraceabilityChain(req, res) {
    try {
      const { materialCode, batchNumber, direction = 'forward' } = req.query;

      if (!materialCode || !batchNumber) {
        return ResponseHandler.error(res, '物料编码和批次号不能为空', 'VALIDATION_ERROR', 400);
      }

      if (!['forward', 'backward'].includes(direction)) {
        return ResponseHandler.error(
          res,
          '追溯方向只能是 forward 或 backward',
          'VALIDATION_ERROR',
          400
        );
      }

      const traceabilityChain = await InventoryTraceabilityService.getBatchTraceabilityChain(
        materialCode,
        batchNumber,
        direction
      );

      ResponseHandler.success(res, traceabilityChain, '操作成功');
    } catch (error) {
      logger.error('获取批次追溯链路失败:', error);
      ResponseHandler.error(res, '获取批次追溯链路失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取批次详细信息 (通过路径参数)
   */
  async getBatchDetailsByPath(req, res) {
    try {
      const { materialCode, batchNumber } = req.params;

      if (!materialCode || !batchNumber) {
        return ResponseHandler.error(res, '物料编码和批次号不能为空', 'VALIDATION_ERROR', 400);
      }

      const batchDetails = await getBatchDetailsData(materialCode, batchNumber);
      if (!batchDetails) {
        return ResponseHandler.error(
          res,
          `未找到批次: ${materialCode} - ${batchNumber}`,
          'NOT_FOUND',
          404
        );
      }
      ResponseHandler.success(res, batchDetails, '操作成功');
    } catch (error) {
      logger.error('获取批次详细信息失败:', error);
      ResponseHandler.error(res, '获取批次详细信息失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取批次详细信息 (通过查询参数)
   */
  async getBatchDetails(req, res) {
    try {
      const { materialCode, batchNumber } = req.query;

      if (!materialCode || !batchNumber) {
        return ResponseHandler.error(res, '物料编码和批次号不能为空', 'VALIDATION_ERROR', 400);
      }

      const batchDetails = await getBatchDetailsData(materialCode, batchNumber);
      if (!batchDetails) {
        return ResponseHandler.error(
          res,
          `未找到批次: ${materialCode} - ${batchNumber}`,
          'NOT_FOUND',
          404
        );
      }

      return ResponseHandler.success(res, batchDetails);
    } catch (error) {
      logger.error('获取批次详细信息失败:', error);
      ResponseHandler.error(res, '获取批次详细信息失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取FIFO出库预览
   */
  async getFIFOOutboundPreview(req, res) {
    try {
      const { materialId, requiredQuantity } = req.query;

      if (!materialId || !requiredQuantity) {
        return ResponseHandler.error(res, '请选择物料并填写需求数量', 'VALIDATION_ERROR', 400);
      }

      const preview = await FIFOOutboundService.getFIFOOutboundPreview(
        parseInt(materialId),
        parseFloat(requiredQuantity)
      );

      ResponseHandler.success(res, preview, '操作成功');
    } catch (error) {
      logger.error('获取FIFO出库预览失败:', error);
      ResponseHandler.error(res, '获取FIFO出库预览失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 批量获取FIFO出库预览
   */
  async getBatchFIFOOutboundPreview(req, res) {
    try {
      const { materials } = req.body;

      if (!materials || !Array.isArray(materials) || materials.length === 0) {
        return ResponseHandler.error(res, '物料列表不能为空', 'VALIDATION_ERROR', 400);
      }

      // 验证物料数据格式
      for (const material of materials) {
        if (!material.material_id || !material.required_quantity) {
          return ResponseHandler.error(
            res,
            '每个物料必须包含 material_id 和 required_quantity',
            'VALIDATION_ERROR',
            400
          );
        }
      }

      const preview = await FIFOOutboundService.getBatchFIFOOutboundPreview(materials);

      ResponseHandler.success(res, preview, '操作成功');
    } catch (error) {
      logger.error('批量获取FIFO出库预览失败:', error);
      ResponseHandler.error(res, '批量获取FIFO出库预览失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 检查库存可用性
   */
  async checkInventoryAvailability(req, res) {
    try {
      const { materials } = req.body;

      if (!materials || !Array.isArray(materials) || materials.length === 0) {
        return ResponseHandler.error(res, '物料列表不能为空', 'VALIDATION_ERROR', 400);
      }

      const availability = await FIFOOutboundService.checkInventoryAvailability(materials);

      ResponseHandler.success(res, availability, '操作成功');
    } catch (error) {
      logger.error('检查库存可用性失败:', error);
      ResponseHandler.error(res, '检查库存可用性失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取批次老化报告
   */
  async getBatchAgingReport(req, res) {
    try {
      const { materialId, daysThreshold = 30 } = req.query;

      if (!materialId) {
        return ResponseHandler.error(res, '请选择物料', 'VALIDATION_ERROR', 400);
      }

      const report = await FIFOOutboundService.getBatchAgingReport(
        parseInt(materialId),
        parseInt(daysThreshold)
      );

      ResponseHandler.success(res, report, '操作成功');
    } catch (error) {
      logger.error('获取批次老化报告失败:', error);
      ResponseHandler.error(res, '获取批次老化报告失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 执行生产出库
   */
  async processProductionOutbound(req, res) {
    try {
      const outboundData = req.body;

      // 验证必要字段
      if (
        !outboundData.production_task_id ||
        !outboundData.materials ||
        !Array.isArray(outboundData.materials)
      ) {
        return ResponseHandler.error(res, '生产任务ID和物料列表不能为空', 'VALIDATION_ERROR', 400);
      }

      const result = await FIFOOutboundService.processProductionOutbound(outboundData);

      ResponseHandler.success(res, result, '生产出库处理成功');
    } catch (error) {
      logger.error('生产出库处理失败:', error);
      ResponseHandler.error(res, '生产出库处理失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 执行销售出库
   */
  async processSalesOutbound(req, res) {
    try {
      const outboundData = req.body;

      // 验证必要字段
      if (
        !outboundData.sales_order_id ||
        !outboundData.products ||
        !Array.isArray(outboundData.products)
      ) {
        return ResponseHandler.error(res, '销售订单ID和产品列表不能为空', 'VALIDATION_ERROR', 400);
      }

      const result = await FIFOOutboundService.processSalesOutbound(outboundData);

      ResponseHandler.success(res, result, '销售出库处理成功');
    } catch (error) {
      logger.error('销售出库处理失败:', error);
      ResponseHandler.error(res, '销售出库处理失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 处理采购入库
   */
  async handlePurchaseReceipt(req, res) {
    try {
      const receiptData = req.body;

      // 验证必要字段
      if (!receiptData.receipt_id || !receiptData.items || !Array.isArray(receiptData.items)) {
        return ResponseHandler.error(res, '入库单ID和物料项目不能为空', 'VALIDATION_ERROR', 400);
      }

      const result = await InventoryTraceabilityService.handlePurchaseReceipt({
        ...receiptData,
        operator_id: req.user?.id || req.user?.userId,
      });

      ResponseHandler.success(res, result, '采购入库处理成功');
    } catch (error) {
      logger.error('采购入库处理失败:', error);
      ResponseHandler.error(res, '采购入库处理失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 处理生产入库
   */
  async handleProductionInbound(req, res) {
    try {
      const productionData = req.body;

      // 验证必要字段
      if (
        !productionData.production_task_id ||
        !productionData.product_code ||
        !productionData.consumed_materials
      ) {
        return ResponseHandler.error(
          res,
          '生产任务ID、产品编码和消耗物料不能为空',
          'VALIDATION_ERROR',
          400
        );
      }

      const result = await InventoryTraceabilityService.handleProductionInbound(productionData);

      ResponseHandler.success(res, result, '生产入库处理成功');
    } catch (error) {
      logger.error('生产入库处理失败:', error);
      ResponseHandler.error(res, '生产入库处理失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 批次预留
   */
  async reserveBatch(req, res) {
    try {
      const reserveData = req.body;

      // 验证必要字段
      if (!reserveData.material_id || !reserveData.required_quantity) {
        return ResponseHandler.error(res, '请选择物料并填写需求数量', 'VALIDATION_ERROR', 400);
      }

      const result = await BatchManagementService.reserveBatch(reserveData);

      ResponseHandler.success(res, result, '批次预留成功');
    } catch (error) {
      logger.error('批次预留失败:', error);
      ResponseHandler.error(res, '批次预留失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 导出批次追溯报告
   */
  async exportTraceabilityReport(req, res) {
    try {
      const { materialCode, batchNumber } = req.query;
      const inventoryTypeMap = await BusinessTypeService.getGroupMap('inventory_transaction');
      const requestedDirection = req.query.direction;
      let direction = requestedDirection || 'forward';

      if (!materialCode || !batchNumber) {
        return ResponseHandler.error(res, '物料编码和批次号不能为空', 'VALIDATION_ERROR', 400);
      }

      // 获取批次详情
      const batchDetails = await getBatchDetailsData(materialCode, batchNumber);
      if (!batchDetails) {
        return ResponseHandler.error(
          res,
          `未找到批次: ${materialCode} - ${batchNumber}`,
          'NOT_FOUND',
          404
        );
      }
      const batch = batchDetails.batch_info;
      batch.available_quantity = batch.available_quantity ?? batch.current_quantity;

      if (!requestedDirection) {
        const [typeSignals] = await executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
          SELECT
            m.material_type,
            EXISTS(
              SELECT 1
              FROM product_sales_traceability pst
              WHERE pst.product_code = m.code
                AND pst.product_batch_number = ?
              LIMIT 1
            ) as has_sales_trace,
            EXISTS(
              SELECT 1
              FROM batch_relationships br
              WHERE br.child_material_code = m.code
                AND br.child_batch_number = ?
                AND br.relationship_type = 'consume'
              LIMIT 1
            ) as has_child_relation,
            EXISTS(
              SELECT 1
              FROM ${operationalLedgerUnionSubquery({ includePending })} il
              WHERE il.material_id = m.id
                AND il.batch_number = ?
                AND il.transaction_type = 'production_inbound'
              LIMIT 1
            ) as has_production_inbound
          FROM materials m
          WHERE m.code = ?
          LIMIT 1
          `,
          params: [batchNumber, batchNumber, batchNumber, materialCode],
        }));
        const signal = typeSignals[0] || {};
        const isProduct =
          signal.material_type === 'product' ||
          signal.material_type === 'finished_goods' ||
          Boolean(signal.has_sales_trace) ||
          Boolean(signal.has_child_relation) ||
          Boolean(signal.has_production_inbound);
        direction = isProduct ? 'backward' : 'forward';
      }

      // 获取追溯链路
      let traceabilityChain = null;
      try {
        traceabilityChain = await InventoryTraceabilityService.getBatchTraceabilityChain(
          materialCode,
          batchNumber,
          direction
        );
      } catch (traceErr) {
        logger.warn('导出追溯链路查询失败，仅导出基本信息和流转历史:', traceErr);
      }

      // 获取流转历史（统一聚合正式台账与待财务过账流水）
      const transactionResult = await executeWithOperationalFallback(
        db,
        (includePending) => ({
          sql: `
            SELECT
              il.transaction_type, il.quantity, u.name as unit, il.before_quantity, il.after_quantity,
              il.reference_type, il.reference_no, il.operator, il.remark as remarks,
              DATE_FORMAT(il.created_at, '%Y-%m-%d %H:%i:%s') as formatted_date
            FROM ${operationalLedgerUnionSubquery({ includePending })} il
            LEFT JOIN materials m ON il.material_id = m.id
            LEFT JOIN units u ON m.unit_id = u.id
            WHERE il.batch_number = ? AND m.code = ?
            ORDER BY il.created_at ASC, ABS(il.id) ASC
          `,
          params: [batchNumber, materialCode],
        }),
        'query'
      );
      const ascTransactions = transactionResult.rows || transactionResult[0] || [];
      let runningQty = 0;
      const transactions = ascTransactions
        .map((tx) => {
          const qty = Number(tx.quantity) || 0;
          const beforeQty =
            tx.before_quantity !== null && tx.before_quantity !== undefined
              ? Number(tx.before_quantity)
              : runningQty;
          runningQty = Number((beforeQty + qty).toFixed(4));
          const afterQty =
            tx.after_quantity !== null && tx.after_quantity !== undefined
              ? Number(tx.after_quantity)
              : runningQty;
          return {
            ...tx,
            before_quantity: beforeQty,
            after_quantity: afterQty,
          };
        })
        .reverse();

      // 创建Excel工作簿
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('批次追溯报告');

      // 设置列宽
      worksheet.columns = [
        { width: 16 },
        { width: 22 },
        { width: 20 },
        { width: 15 },
        { width: 15 },
        { width: 16 },
        { width: 20 },
        { width: 30 },
      ];

      // 添加标题
      worksheet.mergeCells('A1:H1');
      const titleCell = worksheet.getCell('A1');
      titleCell.value = '批次追溯报告';
      titleCell.font = { size: 16, bold: true };
      titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
      worksheet.getRow(1).height = 30;

      // 添加批次基本信息
      const batchInfoTitleRow = worksheet.addRow(['批次基本信息']);
      batchInfoTitleRow.font = { bold: true, size: 12 };

      worksheet.addRow(['物料编码', batch.material_code || '-']);
      worksheet.addRow(['物料名称', batch.material_name || '-']);
      worksheet.addRow(['批次号', batch.batch_number || '-']);
      worksheet.addRow(['当前库存', `${batch.current_quantity || 0} ${batch.unit || ''}`]);
      worksheet.addRow(['可用库存', `${batch.available_quantity || 0} ${batch.unit || ''}`]);
      worksheet.addRow(['供应商', batch.supplier_name || '-']);
      worksheet.addRow([
        '入库时间',
        batch.receipt_date ? new Date(batch.receipt_date).toLocaleString('zh-CN') : '-',
      ]);
      worksheet.addRow([
        '仓库位置',
        [batch.warehouse_name, batch.location].filter(Boolean).join(' - ') || '-',
      ]);
      worksheet.addRow(['状态', batch.status || '-']);

      // 添加追溯链路
      worksheet.addRow([]);
      const chainTitleRow = worksheet.addRow([
        `${direction === 'forward' ? '正向' : '反向'}追溯链路`,
      ]);
      chainTitleRow.font = {
        bold: true,
        size: 12,
      };

      if (
        traceabilityChain &&
        traceabilityChain.traceability_chain &&
        traceabilityChain.traceability_chain.length > 0
      ) {
        const chainHeaderRow = worksheet.addRow([
          '关系类型',
          '物料编码',
          '批次号',
          '消耗数量',
          '产出数量',
        ]);
        chainHeaderRow.font = { bold: true };

        traceabilityChain.traceability_chain.forEach((item) => {
          const relationshipText =
            {
              consume: '消耗',
              produce: '生产',
              transform: '转换',
              assemble: '组装',
            }[item.relationship_type] || item.relationship_type;

          const targetBatch = direction === 'forward' ? item.child_batch : item.parent_batch;

          worksheet.addRow([
            relationshipText,
            targetBatch?.material_code || '-',
            targetBatch?.batch_number || '-',
            item.consumed_quantity || 0,
            item.produced_quantity || 0,
          ]);
        });
      } else {
        worksheet.addRow(['暂无追溯链路数据']);
      }

      // 添加流转历史
      worksheet.addRow([]);
      const transactionTitleRow = worksheet.addRow(['批次流转历史']);
      transactionTitleRow.font = { bold: true, size: 12 };

      if (transactions && transactions.length > 0) {
        const transactionHeaderRow = worksheet.addRow([
          '交易类型',
          '单据号',
          '数量',
          '变更前',
          '变更后',
          '操作员',
          '交易时间',
          '备注',
        ]);
        transactionHeaderRow.font = { bold: true };

        transactions.forEach((trans) => {
          const typeText =
            {
              reserve: '预留',
              unreserve: '取消预留',
              return_inbound: '退货入库',
            }[trans.transaction_type] ||
            inventoryTypeMap[trans.transaction_type] ||
            getInventoryTransactionTypeText(trans.transaction_type);

          worksheet.addRow([
            typeText,
            trans.reference_no || '-',
            `${trans.quantity || 0} ${trans.unit || ''}`,
            trans.before_quantity || 0,
            trans.after_quantity || 0,
            trans.operator || '-',
            trans.formatted_date || '-',
            trans.remarks || '-',
          ]);
        });
      } else {
        worksheet.addRow(['暂无流转历史数据']);
      }

      // 设置响应头
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent('batch_traceability_' + batchNumber + '_' + Date.now() + '.xlsx')}`
      );

      // 写入响应
      await workbook.xlsx.write(res);
      res.end();
    } catch (error) {
      logger.error('导出追溯报告失败:', error);
      ResponseHandler.error(res, '导出追溯报告失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取最新批次列表(用于快速查询)
   */
  async getLatestBatches(req, res) {
    try {
      const { limit = 10, keyword, materialCode, type, page, pageSize } = req.query;
      const usePagination = page !== undefined || pageSize !== undefined;
      const trimmedKeyword = String(keyword || '').trim();
      const trimmedMaterialCode = String(materialCode || '').trim();
      const normalizedType = ['product', 'material'].includes(String(type || '').trim())
        ? String(type).trim()
        : '';

      const baseConditions = [];
      const baseParams = [];
      if (trimmedMaterialCode) {
        baseConditions.push('m.code = ?');
        baseParams.push(trimmedMaterialCode);
      }
      if (trimmedKeyword) {
        baseConditions.push(
          '(m.code LIKE ? OR b.batch_number LIKE ? OR m.name LIKE ? OR COALESCE(m.specs, \'\') LIKE ?)'
        );
        baseParams.push(
          `%${trimmedKeyword}%`,
          `%${trimmedKeyword}%`,
          `%${trimmedKeyword}%`,
          `%${trimmedKeyword}%`
        );
      }
      const baseWhere = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : '';
      const outerWhere = normalizedType ? 'WHERE latest.type = ?' : '';
      const outerParams = normalizedType ? [normalizedType] : [];
      const allParams = [...baseParams, ...outerParams];

      const buildBaseSubquery = (includePending) => {
        const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
        return `
          SELECT
            m.code as material_code,
            m.name as material_name,
            m.specs as specification,
            u.name as unit,
            b.batch_number,
            b.current_quantity,
            b.original_quantity,
            b.receipt_date as created_at,
            b.receipt_date,
            b.last_transaction_at,
            CASE
              WHEN m.material_type IN ('product', 'finished_goods')
                OR EXISTS(
                  SELECT 1 FROM product_sales_traceability pst
                  WHERE pst.product_code = m.code
                    AND pst.product_batch_number = b.batch_number
                  LIMIT 1
                )
                OR EXISTS(
                  SELECT 1 FROM batch_relationships br
                  WHERE br.child_material_code = m.code
                    AND br.child_batch_number = b.batch_number
                    AND br.relationship_type = 'consume'
                  LIMIT 1
                )
                OR EXISTS(
                  SELECT 1 FROM ${ledgerSrc} il_prod
                  WHERE il_prod.material_id = m.id
                    AND il_prod.batch_number = b.batch_number
                    AND il_prod.transaction_type = 'production_inbound'
                  LIMIT 1
                )
              THEN 'product'
              ELSE 'material'
            END as type
          FROM (
            SELECT
              il.material_id,
              il.batch_number,
              SUM(il.quantity) as current_quantity,
              SUM(CASE WHEN il.quantity > 0 THEN il.quantity ELSE 0 END) as original_quantity,
              COALESCE(MIN(CASE WHEN il.quantity > 0 THEN il.created_at END), MIN(il.created_at)) as receipt_date,
              MAX(il.created_at) as last_transaction_at
            FROM ${ledgerSrc} il
            WHERE il.batch_number IS NOT NULL AND il.batch_number != ''
            GROUP BY il.material_id, il.batch_number
          ) b
          LEFT JOIN materials m ON b.material_id = m.id
          LEFT JOIN units u ON m.unit_id = u.id
          ${baseWhere}
        `;
      };

      const selectCols =
        'latest.material_code, latest.material_name, latest.specification, latest.unit, latest.batch_number, latest.current_quantity, latest.original_quantity, latest.created_at, latest.last_transaction_at, latest.type';

      if (usePagination) {
        const pagination = parsePagination(page, pageSize ?? limit, {
          defaultPageSize: 20,
          maxPageSize: 100,
        });
        const countRows = toRows(
          await executeWithOperationalFallback(
            db,
            (includePending) => ({
              sql: `SELECT COUNT(*) as total FROM (${buildBaseSubquery(includePending)}) latest ${outerWhere}`,
              params: allParams,
            }),
            'query'
          )
        );
        const total = Number(countRows[0]?.total) || 0;
        const result = await executeWithOperationalFallback(
          db,
          (includePending) => ({
            sql: `
              SELECT ${selectCols}
              FROM (${buildBaseSubquery(includePending)}) latest
              ${outerWhere}
              ORDER BY COALESCE(latest.last_transaction_at, latest.receipt_date) DESC, latest.receipt_date DESC
              LIMIT ${pagination.limit} OFFSET ${pagination.offset}
            `,
            params: allParams,
          }),
          'query'
        );
        return ResponseHandler.paginated(
          res,
          result.rows || [],
          total,
          pagination.page,
          pagination.pageSize,
          '获取最新批次成功'
        );
      }

      const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 10, 100));
      const result = await executeWithOperationalFallback(
        db,
        (includePending) => ({
          sql: `
            SELECT ${selectCols}
            FROM (${buildBaseSubquery(includePending)}) latest
            ${outerWhere}
            ORDER BY COALESCE(latest.last_transaction_at, latest.receipt_date) DESC, latest.receipt_date DESC
            LIMIT ${safeLimit}
          `,
          params: allParams,
        }),
        'query'
      );

      ResponseHandler.success(res, result.rows || [], '获取最新批次成功');
    } catch (error) {
      logger.error('获取最新批次失败:', error);
      ResponseHandler.error(res, '获取最新批次失败', 'SERVER_ERROR', 500, error);
    }
  },
};

module.exports = batchTraceabilityController;
