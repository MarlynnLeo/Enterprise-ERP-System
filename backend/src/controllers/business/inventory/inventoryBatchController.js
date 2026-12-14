/**
 * inventoryController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { getMaterialBatchNumber } = require('./helpers');
const { mapKeysToSnake } = require('../../../utils/fieldMap');

const db = require('../../../config/db');
const {
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
  operationalLedgerUnionSubquery,
} = require('../../../utils/operationalStockSql');

// 引入库存一致性校验服务

// 引入成本凭证服务（用于生成领料凭证）

// 引入重构后的入库处理服务

// 引入状态映射工具和状态常量

// ========== 出入库类型常量（全局唯一定义，消除重复） ==========

// 添加一个辅助函数来处理inventory_ledger插入

const getBatchMaterialStock = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { materials } = req.body; // 期望格式: [{ materialId: 1, locationId: 2 }, ...]

    if (!materials || !Array.isArray(materials) || materials.length === 0) {
      return ResponseHandler.error(res, '请提供有效的物料库存查询列表', 'BAD_REQUEST', 400);
    }

    // 限制批量查询数量
    if (materials.length > 50) {
      return ResponseHandler.error(res, '批量查询数量不能超过50个', 'BAD_REQUEST', 400);
    }

    // 构建批量查询SQL
    const materialConditions = materials.map(() => '(m.id = ? AND s.location_id = ?)').join(' OR ');
    const params = [];
    materials.forEach((item) => {
      params.push(item.materialId, item.locationId);
    });

    const [rows] = await executeWithOperationalFallback(connection, (includePending) => ({
      sql: `
        SELECT
          m.id as material_id,
          m.code as material_code,
          m.name as material_name,
          m.specs as specification,
          u.id as unit_id,
          u.name as unit_name,
          s.location_id,
          l.name as location_name,
          COALESCE(s.quantity, 0) as quantity,
          COALESCE(s.quantity, 0) as stock_quantity,
          0 as stock_id
        FROM materials m
        LEFT JOIN units u ON u.id = m.unit_id
        LEFT JOIN ${operationalLocationStockSubquery({
          includePending,
          withUpdatedAt: true,
        })} s ON m.id = s.material_id
        LEFT JOIN locations l ON s.location_id = l.id
        WHERE (${materialConditions})
      `,
      params,
    }));

    // 创建结果映射，确保每个请求的物料都有对应的结果
    const resultMap = new Map();

    // 先填充查询到的结果
    rows.forEach((row) => {
      const key = `${row.material_id}_${row.location_id}`;
      resultMap.set(key, {
        material_id: parseInt(row.material_id),
        material_code: row.material_code,
        material_name: row.material_name,
        specification: row.specification || '',
        unit_id: row.unit_id,
        unit_name: row.unit_name,
        location_id: parseInt(row.location_id),
        location_name: row.location_name || '默认库位',
        quantity: parseFloat(row.quantity || 0),
        stock_quantity: parseFloat(row.stock_quantity || 0),
        stock_id: parseInt(row.stock_id || 0),
        success: true,
      });
    });

    // 为没有查询到的物料补充默认值
    const results = materials.map((item) => {
      const key = `${item.materialId}_${item.locationId}`;
      if (resultMap.has(key)) {
        return resultMap.get(key);
      } else {
        // 返回默认值，表示该物料在该库位没有库存
        return {
          material_id: parseInt(item.materialId),
          location_id: parseInt(item.locationId),
          quantity: 0,
          stock_quantity: 0,
          success: false,
          message: '物料在该库位无库存记录',
        };
      }
    });

    ResponseHandler.success(res, results, '批量获取物料库存成功');
  } catch (error) {
    logger.error('批量获取物料库存失败:', error);
    ResponseHandler.error(res, '批量获取物料库存失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 获取物料库存详情

const getBatchInventory = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { materialIds, locationIds } = req.body;

    if (!materialIds || !Array.isArray(materialIds) || materialIds.length === 0) {
      return ResponseHandler.error(res, '物料列表不能为空', 'BAD_REQUEST', 400);
    }

    // 构建批量查询SQL
    const materialIdList = materialIds
      .map((id) => Number.parseInt(id, 10))
      .filter((id) => Number.isInteger(id) && id > 0);
    if (materialIdList.length === 0) {
      return ResponseHandler.error(res, '物料列表中没有有效物料', 'BAD_REQUEST', 400);
    }

    const locationIdList = Array.isArray(locationIds)
      ? locationIds
          .map((id) => Number.parseInt(id, 10))
          .filter((id) => Number.isInteger(id) && id > 0)
      : [];
    const effectiveLocationIdList = locationIdList;
    const materialPlaceholders = materialIdList.map(() => '?').join(',');
    const locationFilter =
      effectiveLocationIdList.length > 0
        ? `AND location_id IN (${effectiveLocationIdList.map(() => '?').join(',')})`
        : '';
    const inventoryParams = [...materialIdList, ...effectiveLocationIdList];

    // 优化的库存查询SQL - 统一包含待财务过账业务变动
    const [inventoryResults] = await executeWithOperationalFallback(connection, (includePending) => ({
      sql: `
        WITH stock_inventory AS (
          SELECT
            material_id,
            location_id,
            quantity as stock_quantity
          FROM ${operationalLocationStockSubquery({
            includePending,
            withUpdatedAt: true,
          })} as current_stock
          WHERE material_id IN (${materialPlaceholders}) ${locationFilter}
          AND quantity > 0
        )
        SELECT
          s.material_id as material_id,
          s.location_id as location_id,
          COALESCE(s.stock_quantity, 0) as quantity,
          'stock_balance' as source,
          m.name as material_name,
          m.code as material_code,
          u.name as unit,
          l.name as location_name
        FROM stock_inventory s
        LEFT JOIN materials m ON s.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        LEFT JOIN locations l ON s.location_id = l.id
        ORDER BY material_id, location_id
      `,
      params: inventoryParams,
    }));

    // 构建结果映射
    const inventoryMap = {};
    inventoryResults.forEach((row) => {
      const key = `${row.material_id}_${row.location_id}`;
      inventoryMap[key] = {
        materialId: row.material_id,
        locationId: row.location_id,
        quantity: parseFloat(row.quantity) || 0,
        source: row.source,
        materialName: row.material_name,
        materialCode: row.material_code,
        unit: row.unit,
        locationName: row.location_name,
      };
    });

    // 预取物料和库位名称信息（消除双层循环内 N+1 查询）
    const matPlaceholders = materialIdList.map(() => '?').join(',');
    const [allMaterialInfo] = await connection.execute(
      `SELECT m.id, m.name, m.code, u.name AS unit
         FROM materials m
         LEFT JOIN units u ON m.unit_id = u.id
        WHERE m.id IN (${matPlaceholders})`,
      materialIdList
    );
    const materialNameMap = {};
    allMaterialInfo.forEach((m) => {
      materialNameMap[m.id] = { name: m.name, code: m.code, unit: m.unit };
    });

    // 如果没有指定库位，查询所有启用的库位（只查一次）
    let resolvedLocations = effectiveLocationIdList.length > 0 ? effectiveLocationIdList : null;
    if (!resolvedLocations) {
      const [activeLocations] = await connection.execute(
        'SELECT id FROM locations WHERE status = 1 AND deleted_at IS NULL ORDER BY id ASC LIMIT 10'
      );
      resolvedLocations = activeLocations.map((loc) => loc.id);
    }

    // 预取所有相关库位名称
    const locPlaceholders = resolvedLocations.map(() => '?').join(',');
    const [allLocationInfo] = await connection.execute(
      `SELECT id, name FROM locations WHERE id IN (${locPlaceholders}) AND deleted_at IS NULL`,
      resolvedLocations
    );
    const locationNameMap = {};
    allLocationInfo.forEach((l) => {
      locationNameMap[l.id] = l.name;
    });

    // 为请求的所有物料-库位组合填充结果（包括零库存）
    const results = [];
    for (const materialId of materialIdList) {
      for (const locationId of resolvedLocations) {
        const key = `${materialId}_${locationId}`;
        if (inventoryMap[key]) {
          results.push(inventoryMap[key]);
        } else {
          const matName = materialNameMap[materialId] || {};
          results.push({
            materialId: parseInt(materialId),
            locationId: parseInt(locationId),
            quantity: 0,
            source: 'none',
            materialName: matName.name || matName.code || '未命名物料',
            materialCode: matName.code || '',
            unit: matName.unit || '个',
            locationName: locationNameMap[locationId] || `库位${locationId}`,
          });
        }
      }
    }

    ResponseHandler.success(
      res,
      {
        data: results,
        summary: {
          totalMaterials: materialIdList.length,
          totalRecords: results.length,
          hasStock: results.filter((r) => r.quantity > 0).length,
          zeroStock: results.filter((r) => r.quantity === 0).length,
        },
      },
      '批量库存查询成功'
    );
  } catch (error) {
    ResponseHandler.error(res, '批量库存查询失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 获取物料库存台账

const getBatchInventoryDetail = async (req, res) => {
  try {
    const q = mapKeysToSnake(req.query || {});
    const material_id = q.material_id;
    const location_id = q.location_id;
    const includeZero =
      q.include_zero === true ||
      q.include_zero === 'true' ||
      q.include_zero === '1' ||
      q.include_depleted === true ||
      q.include_depleted === 'true';

    if (!material_id) {
      return ResponseHandler.error(res, '请选择物料', 'BAD_REQUEST', 400);
    }

    const params = [location_id || null, material_id];
    if (location_id) params.push(location_id);
    params.push(location_id || null);

    // 统一聚合正式台账与待财务过账批次流水；includeZero=true 时保留已出完的历史批次供库存明细追溯
    const [rows] = await executeWithOperationalFallback(db.pool, (includePending) => ({
      sql: `
        SELECT
          vbs.material_id,
          m.code as material_code,
          m.name as material_name,
          vbs.batch_number,
          ? as location_id,
          wl.name as location_name,
          vbs.current_quantity,
          vbs.current_quantity as available_quantity,
          0 as reserved_quantity,
          vbs.inbound_quantity,
          vbs.outbound_quantity,
          vbs.inbound_quantity as original_quantity,
          u.name as unit_name,
          vbs.receipt_date as first_in_date,
          vbs.last_transaction_date,
          vbs.expiry_date,
          CASE WHEN vbs.current_quantity > 0 THEN 'active' ELSE 'depleted' END as status,
          vbs.unit_cost,
          (vbs.current_quantity * COALESCE(vbs.unit_cost, 0)) as total_cost,
          vbs.supplier_name
        FROM (
          SELECT
            material_id,
            COALESCE(NULLIF(batch_number, ''), '[无批次]') as batch_number,
            SUM(quantity) as current_quantity,
            SUM(CASE WHEN quantity > 0 THEN quantity ELSE 0 END) as inbound_quantity,
            ABS(SUM(CASE WHEN quantity < 0 THEN quantity ELSE 0 END)) as outbound_quantity,
            COALESCE(MIN(CASE WHEN quantity > 0 THEN created_at END), MIN(created_at)) as receipt_date,
            MAX(created_at) as last_transaction_date,
            MAX(unit_cost) as unit_cost,
            MAX(supplier_name) as supplier_name,
            MAX(expiry_date) as expiry_date
          FROM ${operationalLedgerUnionSubquery({ includePending })} op_ledger
          WHERE material_id = ? ${location_id ? 'AND location_id = ?' : ''}
          GROUP BY material_id, COALESCE(NULLIF(batch_number, ''), '[无批次]')
          ${includeZero ? 'HAVING COUNT(*) > 0' : 'HAVING SUM(quantity) > 0'}
        ) vbs
        LEFT JOIN materials m ON vbs.material_id = m.id
        LEFT JOIN locations wl ON wl.id = ?
        LEFT JOIN units u ON m.unit_id = u.id
        ${
          includeZero
            ? 'ORDER BY CASE WHEN vbs.current_quantity > 0 THEN 0 ELSE 1 END ASC, vbs.last_transaction_date DESC, vbs.receipt_date DESC'
            : 'ORDER BY vbs.receipt_date ASC'
        }
      `,
      params,
    }));

    ResponseHandler.success(res, rows, '获取批次库存成功');
  } catch (error) {
    logger.error('获取批次库存失败:', error);
    ResponseHandler.error(res, '获取批次库存失败', 'SERVER_ERROR', 500, error);
  }
};

// 批次流水记录查询

const getBatchTransactionsDetail = async (req, res) => {
  try {
    const q = req.query || {};
    const material_id = q.material_id ?? q.materialId;
    const batch_number = q.batch_number ?? q.batchNumber ?? q.batchNo ?? q.batch_no;

    if (!material_id || !batch_number) {
      return ResponseHandler.error(res, '物料和批次号不能为空', 'BAD_REQUEST', 400);
    }

    // 统一查询正式台账与待财务过账流水
    const [rows] = await executeWithOperationalFallback(db.pool, (includePending) => ({
      sql: `
        SELECT
          il.id,
          il.batch_number,
          il.material_id,
          m.code as material_code,
          m.name as material_name,
          il.transaction_type,
          il.quantity,
          il.location_id,
          l.name as location_name,
          il.reference_no,
          il.reference_type,
          il.operator,
          il.remark,
          il.created_at as date,
          il.before_quantity,
          il.after_quantity
        FROM ${operationalLedgerUnionSubquery({ includePending })} il
        LEFT JOIN materials m ON il.material_id = m.id
        LEFT JOIN locations l ON il.location_id = l.id
        WHERE il.material_id = ?
          AND (il.batch_number = ? OR (il.batch_number IS NULL AND ? = '[无批次]') OR (il.batch_number = '' AND ? = '[无批次]'))
        ORDER BY il.created_at DESC
      `,
      params: [material_id, batch_number, batch_number, batch_number],
    }));

    ResponseHandler.success(res, rows, '获取批次流水成功');
  } catch (error) {
    logger.error('获取批次流水失败:', error);
    ResponseHandler.error(res, '获取批次流水失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 批量更新出库单状态
 */

module.exports = {
  getMaterialBatchNumber,
  getBatchMaterialStock,
  getBatchInventory,
  getBatchInventoryDetail,
  getBatchTransactionsDetail,
};
