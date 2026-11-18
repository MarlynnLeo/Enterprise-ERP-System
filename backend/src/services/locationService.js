const { pool } = require('../config/db');
const { logger } = require('../utils/logger');
const { softDelete } = require('../utils/softDelete');
const { parsePagination, appendPaginationSQL } = require('../utils/safePagination');
const { simpleInput, invalid } = require('./masterDataInput');

const WRITABLE_LOCATION_COLUMNS = new Set([
  'code',
  'name',
  'warehouse_name',
  'type',
  'status',
  'remark',
]);

function pickWritableLocationData(data = {}) {
  const result = {};
  for (const [key, value] of Object.entries(data)) {
    if (!WRITABLE_LOCATION_COLUMNS.has(key)) {
      continue;
    }
    if (value !== '' || value === 0) {
      result[key] = key === 'status' ? Number(value) : value;
    }
  }
  return result;
}

const locationService = {
  async getWarehouses() {
    try {
      const query = `
        SELECT
          id,
          name,
          code,
          type
        FROM locations
        WHERE (type = 'warehouse' OR type IS NULL) AND deleted_at IS NULL
        ORDER BY name
      `;
      const [rows] = await pool.query(query);

      // 如果没有找到仓库，尝试不带type条件再查一次
      if (rows.length === 0) {
        const fallbackQuery = `
          SELECT
            id,
            name,
            code,
            type
          FROM locations
          WHERE deleted_at IS NULL
          ORDER BY name
        `;
        const [fallbackRows] = await pool.query(fallbackQuery);

        return {
          data: fallbackRows,
          total: fallbackRows.length,
        };
      }

      return {
        data: rows,
        total: rows.length,
      };
    } catch (error) {
      logger.error('获取仓库列表失败:', error);
      throw error;
    }
  },

  async getAllLocations(filters = {}, page = 1, pageSize = 10) {
    try {
      const noPagination = pageSize === null || pageSize === undefined;
      const pagination = noPagination
        ? null
        : parsePagination(page, pageSize, { defaultPageSize: 10, maxPageSize: 100 });

      const conditions = ['deleted_at IS NULL'];
      const params = [];

      const keyword = String(filters.search || filters.keyword || '').trim();
      if (keyword) {
        conditions.push('(name LIKE ? OR code LIKE ?)');
        params.push(`%${keyword}%`, `%${keyword}%`);
      }

      if (filters.name && filters.name.trim() !== '') {
        conditions.push('name LIKE ?');
        params.push(`%${filters.name}%`);
      }

      if (filters.code && filters.code.trim() !== '') {
        conditions.push('code LIKE ?');
        params.push(`%${filters.code}%`);
      }

      if (filters.type && filters.type.trim() !== '') {
        conditions.push('type = ?');
        params.push(filters.type);
      }

      if (
        filters.status !== undefined &&
        filters.status !== null &&
        filters.status !== '' &&
        !isNaN(filters.status)
      ) {
        conditions.push('status = ?');
        params.push(Number(filters.status));
      }

      let query =
        'SELECT id, code, name, type, is_default, area, address, warehouse_id, warehouse_name, status, remark, created_at, updated_at, deleted_at FROM locations WHERE ' +
        conditions.join(' AND ');
      query += ' ORDER BY id DESC';
      if (!noPagination) {
        query = appendPaginationSQL(query, pagination.limit, pagination.offset);
      }

      const [rows] = await pool.query(query, params);

      const countQuery =
        'SELECT COUNT(*) as total FROM locations WHERE ' + conditions.join(' AND ');

      const [countResult] = await pool.query(countQuery, params);
      const total = countResult[0].total;

      return {
        items: rows,
        total,
        page: noPagination ? 1 : pagination.page,
        pageSize: noPagination ? rows.length : pagination.pageSize,
      };
    } catch (error) {
      logger.error('获取库位列表失败:', error);
      throw error;
    }
  },

  async getLocationById(id) {
    try {
      const [rows] = await pool.query(
        'SELECT id, code, name, type, is_default, area, address, warehouse_id, warehouse_name, status, remark, created_at, updated_at, deleted_at FROM locations WHERE id = ? AND deleted_at IS NULL',
        [Number(id)]
      );
      return rows[0];
    } catch (error) {
      logger.error(`获取库位详情失败 (ID: ${id}):`, error);
      throw error;
    }
  },

  async createLocation(data) {
    try {
      data = simpleInput(data, true, { codeRequired: true });
      const requiredFields = ['code', 'name'];
      const missingFields = requiredFields.filter((field) => !data[field]);

      if (missingFields.length > 0) {
        throw new Error(`Missing required fields: ${missingFields.join(', ')}`);
      }

      const [existingCode] = await pool.query(
        'SELECT id FROM locations WHERE code = ? AND deleted_at IS NULL',
        [data.code]
      );
      if (existingCode.length > 0) {
        throw new Error(`Location code '${data.code}' already exists`);
      }

      const filteredData = pickWritableLocationData(data);
      if (Object.keys(filteredData).length === 0) {
        throw new Error('No valid fields to create');
      }

      const fields = Object.keys(filteredData).join(', ');
      const placeholders = Object.keys(filteredData)
        .map(() => '?')
        .join(', ');
      const values = Object.values(filteredData);

      const query = `INSERT INTO locations (${fields}) VALUES (${placeholders})`;
      const [result] = await pool.query(query, values);
      return result.insertId;
    } catch (error) {
      logger.error('创建库位失败:', error);
      throw error;
    }
  },

  async updateLocation(id, data) {
    data = simpleInput(data, false, { codeRequired: true });
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      // 检查库位是否存在
      const [oldLocation] = await connection.query(
        'SELECT id, code, name, type, is_default, area, address, warehouse_id, warehouse_name, status, remark, created_at, updated_at, deleted_at FROM locations WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [Number(id)]
      );

      if (!oldLocation[0]) {
        throw new Error('库位不存在或已被删除');
      }

      // 只在更新完整信息时才验证必填字段，更新状态时不需要
      const isStatusOnlyUpdate = Object.keys(data).length === 1 && data.status !== undefined;

      if (!isStatusOnlyUpdate) {
        const requiredFields = ['code', 'name'];
        const missingFields = requiredFields.filter((field) => !data[field]);

        if (missingFields.length > 0) {
          throw new Error(`Missing required fields: ${missingFields.join(', ')}`);
        }
      }

      const locationData = pickWritableLocationData(data);
      if (Object.keys(locationData).length === 0) {
        throw new Error('No valid fields to update');
      }

      const setClause = Object.keys(locationData)
        .map((key) => `${key} = ?`)
        .join(', ');
      const values = [...Object.values(locationData), Number(id)];

      const query = `UPDATE locations SET ${setClause} WHERE id = ?`;
      const [result] = await connection.query(query, values);

      await connection.commit();
      return result.affectedRows;
    } catch (error) {
      await connection.rollback();
      logger.error('更新库位失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  async deleteLocation(id) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      const [[location]] = await connection.query(
        'SELECT id FROM locations WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [Number(id)]
      );
      if (!location) invalid('库位不存在或已删除', 404);
      const numericId = Number(id);
      const [[references]] = await connection.query(
        `SELECT
           (SELECT COUNT(*) FROM inventory_ledger WHERE location_id = ?) AS ledger_count,
           (SELECT COUNT(*) FROM locations WHERE warehouse_id = ? AND deleted_at IS NULL) AS child_count,
           EXISTS(SELECT 1 FROM purchase_receipts WHERE warehouse_id = ? AND deleted_at IS NULL) AS has_purchase_receipt,
           EXISTS(SELECT 1 FROM purchase_returns WHERE warehouse_id = ? AND deleted_at IS NULL) AS has_purchase_return,
           EXISTS(SELECT 1 FROM outsourced_processings WHERE location_id = ?) AS has_outsourced_processing,
           EXISTS(SELECT 1 FROM outsourced_processing_receipts WHERE location_id = ?) AS has_outsourced_receipt,
           EXISTS(SELECT 1 FROM inventory_inbound WHERE location_id = ? AND is_deleted = 0) AS has_inbound,
           EXISTS(SELECT 1 FROM inventory_transfers WHERE from_location_id = ? OR to_location_id = ?) AS has_transfer,
           EXISTS(SELECT 1 FROM inventory_reservations WHERE location_id = ? AND status = 'active') AS has_reservation`,
        [
          numericId,
          numericId,
          numericId,
          numericId,
          numericId,
          numericId,
          numericId,
          numericId,
          numericId,
          numericId,
        ]
      );
      if (Number(references.ledger_count) || Number(references.child_count))
        invalid('库位已有库存记录或下级库位，不能删除', 409);
      if (
        Number(references.has_purchase_receipt) ||
        Number(references.has_purchase_return) ||
        Number(references.has_outsourced_processing) ||
        Number(references.has_outsourced_receipt) ||
        Number(references.has_inbound) ||
        Number(references.has_transfer) ||
        Number(references.has_reservation)
      ) {
        invalid('库位存在关联的收退货、委外、出入库调拨或预留业务单据，不能删除', 409);
      }

      // 检查是否有关联的物料
      const [materials] = await connection.query(
        'SELECT COUNT(*) as count FROM materials WHERE location_id = ? AND deleted_at IS NULL',
        [numericId]
      );
      if (materials[0].count > 0) {
        throw new Error('该库位下有关联的物料，不能删除');
      }

      // ✅ 软删除替代硬删除
      const affected = await softDelete(connection, 'locations', 'id', Number(id));
      const result = { affectedRows: affected };

      await connection.commit();
      return result.affectedRows;
    } catch (error) {
      await connection.rollback();
      logger.error('删除库位失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  // ========== 统一命名别名 - 保持向后兼容 ==========
  getAll(page = 1, pageSize = 10, filters = {}) {
    return this.getAllLocations(filters, page, pageSize);
  },
  getById(id) {
    return this.getLocationById(id);
  },
  create(data) {
    return this.createLocation(data);
  },
  update(id, data) {
    return this.updateLocation(id, data);
  },
  delete(id) {
    return this.deleteLocation(id);
  },
};

module.exports = locationService;
