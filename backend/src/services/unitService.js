const { pool } = require('../config/db');
const { logger } = require('../utils/logger');
const { softDelete } = require('../utils/softDelete');
const { simpleInput } = require('./masterDataInput');

const unitService = {
  async getAllUnits(filters = {}, page = 1, pageSize = 10) {
    try {
      let query =
        'SELECT id, name, code, status, remark, created_at, updated_at, deleted_at FROM units WHERE deleted_at IS NULL';
      const queryParams = [];

      // 添加过滤条件
      const keyword =
        filters.unit_name || filters.unitName || filters.name || filters.search || filters.keyword;
      if (keyword) {
        query += ' AND (name LIKE ? OR code LIKE ?)';
        queryParams.push(`%${keyword}%`, `%${keyword}%`);
      }
      if (filters.status !== undefined && filters.status !== null && filters.status !== '') {
        query += ' AND status = ?';
        queryParams.push(Number(filters.status));
      }

      // 获取总数 — 使用子查询包裹，避免依赖 SELECT * 替换
      const [countResult] = await pool.query(
        `SELECT COUNT(*) as total FROM (${query}) as _count_t`,
        queryParams
      );
      const total = parseInt(countResult[0].total) || 0;

      // 添加排序和分页
      query += ' ORDER BY id ASC';
      const noPagination = pageSize === null || pageSize === undefined;
      if (!noPagination) {
        const safePageSize = Math.min(Math.max(parseInt(pageSize, 10) || 10, 1), 100);
        const offset = (Math.max(parseInt(page, 10) || 1, 1) - 1) * safePageSize;
        query += ` LIMIT ${safePageSize} OFFSET ${offset}`;
        pageSize = safePageSize;
      }

      const [data] = await pool.query(query, queryParams);

      return {
        data: data,
        total: total,
        page: page,
        pageSize: noPagination ? data.length : pageSize,
      };
    } catch (error) {
      logger.error('获取单位列表失败:', error);
      throw error;
    }
  },

  async getUnitById(id) {
    try {
      const [rows] = await pool.query(
        'SELECT id, name, code, status, remark, created_at, updated_at, deleted_at FROM units WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      return rows[0] || null;
    } catch (error) {
      logger.error(`获取单位详情失败 (ID: ${id}):`, error);
      throw error;
    }
  },

  async createUnit(data) {
    try {
      data = simpleInput(data, true);
      const unitData = {
        name: data.name,
        code: data.code || null,
        status: data.status !== undefined ? data.status : 1,
        remark: data.remark || '',
      };

      const [result] = await pool.query(
        'INSERT INTO units (name, code, status, remark) VALUES (?, ?, ?, ?)',
        [unitData.name, unitData.code, unitData.status, unitData.remark]
      );

      return { id: result.insertId, ...unitData };
    } catch (error) {
      logger.error('创建单位失败:', error);
      throw error;
    }
  },

  async updateUnit(id, data) {
    try {
      data = simpleInput(data);
      // 检查单位是否存在
      const [existing] = await pool.query(
        'SELECT id, name, code, status, remark, created_at, updated_at, deleted_at FROM units WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      if (!existing || existing.length === 0) {
        throw new Error('单位不存在');
      }

      const updateData = {
        name: data.name,
        code: data.code,
        status: data.status,
        remark: data.remark,
      };

      const fields = [];
      const values = [];
      Object.keys(updateData).forEach((key) => {
        if (updateData[key] !== undefined) {
          fields.push(`${key} = ?`);
          values.push(updateData[key]);
        }
      });

      if (fields.length === 0) {
        return existing[0];
      }

      values.push(id);

      await pool.query(`UPDATE units SET ${fields.join(', ')} WHERE id = ?`, values);

      const [updated] = await pool.query(
        'SELECT id, name, code, status, remark, created_at, updated_at, deleted_at FROM units WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      return updated[0];
    } catch (error) {
      logger.error('更新单位失败:', error);
      throw error;
    }
  },

  async deleteUnit(id) {
    try {
      // 检查是否有关联的物料或业务单据明细单位引用
      const [[refs]] = await pool.query(
        `SELECT
           (SELECT COUNT(*) FROM materials WHERE unit_id = ? AND deleted_at IS NULL) AS count,
           EXISTS(
             SELECT 1
               FROM bom_details bd
               INNER JOIN bom_masters bm ON bm.id = bd.bom_id
              WHERE bd.unit_id = ? AND bm.deleted_at IS NULL
           ) AS has_bom,
           EXISTS(SELECT 1 FROM outsourced_processing_materials WHERE unit_id = ?) AS has_outsourced_mat,
           EXISTS(SELECT 1 FROM outsourced_processing_products WHERE unit_id = ?) AS has_outsourced_prod,
           EXISTS(
             SELECT 1
               FROM packing_list_details pld
               INNER JOIN packing_lists pl ON pl.id = pld.packing_list_id
              WHERE pld.unit_id = ? AND pl.deleted_at IS NULL
           ) AS has_packing,
           EXISTS(SELECT 1 FROM purchase_order_items poi INNER JOIN purchase_orders po ON po.id = poi.order_id WHERE poi.unit_id = ? AND po.deleted_at IS NULL) AS has_purchase_order`,
        [id, id, id, id, id, id]
      );
      if (Number(refs.count) > 0) {
        throw new Error('该单位下有关联的物料，不能删除');
      }
      if (Number(refs.has_bom) > 0) {
        throw new Error('该单位已被BOM明细引用，不能删除');
      }
      if (Number(refs.has_outsourced_mat) > 0 || Number(refs.has_outsourced_prod) > 0) {
        throw new Error('该单位已被委外加工单引用，不能删除');
      }
      if (Number(refs.has_packing) > 0 || Number(refs.has_purchase_order) > 0) {
        throw new Error('该单位已被业务单据引用，不能删除');
      }

      // ✅ 软删除替代硬删除
      await softDelete(pool, 'units', 'id', id);
      return true;
    } catch (error) {
      logger.error('删除单位失败:', error);
      throw error;
    }
  },

  // ========== 统一命名别名 - 保持向后兼容 ==========
  async getUnitStats() {
    try {
      const [rows] = await pool.query(`
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN status = 0 THEN 1 ELSE 0 END) as inactive
        FROM units
        WHERE deleted_at IS NULL
      `);
      const stats = rows[0] || {};
      return {
        total: Number(stats.total) || 0,
        active: Number(stats.active) || 0,
        inactive: Number(stats.inactive) || 0,
      };
    } catch (error) {
      logger.error('获取单位统计失败:', error);
      throw error;
    }
  },

  getAll(page = 1, pageSize = 10, filters = {}) {
    return this.getAllUnits(filters, page, pageSize);
  },
  getById(id) {
    return this.getUnitById(id);
  },
  create(data) {
    return this.createUnit(data);
  },
  update(id, data) {
    return this.updateUnit(id, data);
  },
  delete(id) {
    return this.deleteUnit(id);
  },
};

module.exports = unitService;
