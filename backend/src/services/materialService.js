const { pool } = require('../config/db');
const { logger } = require('../utils/logger');
const appCache = require('../utils/appCache');
const financeCache = require('../utils/finance/financeCache');
const deleteMaterialRecord = require('./materialRecordDeletion');
const materialCodeService = require('./materialCodeService');
const { materialInput, invalid, status: enabledStatus } = require('./masterDataInput');
const {
  executeWithOperationalFallback,
  operationalMaterialStockSubquery,
} = require('../utils/operationalStockSql');

const clearMaterialCaches = async () => {
  await Promise.all([
    appCache.deleteByPrefix('options:materials:'),
    appCache.del('stats:materials'),
    financeCache.invalidateDashboard(),
  ]);
};

// 合法 SQL 标识符（列名）白名单校验，防止物料字段被用作列名注入
const SAFE_COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function assertSafeColumns(keys) {
  for (const key of keys) {
    if (!SAFE_COLUMN_NAME.test(key)) {
      throw new Error(`非法字段名: ${key}`);
    }
  }
}

const materialService = {
  async getAllMaterials(page = 1, pageSize = 10, filters = {}) {
    try {
      const validPage = Math.max(1, parseInt(page) || 1);
      const noPagination = pageSize === null || pageSize === undefined;
      const validPageSize = noPagination
        ? null
        : Math.min(Math.max(1, parseInt(pageSize, 10) || 10), 100);
      const offset = noPagination ? 0 : (validPage - 1) * validPageSize;

      logger.debug('getAllMaterials query parameters', {
        page: validPage,
        pageSize: validPageSize,
        filters,
      });

      const selectSql = `
        SELECT
          m.id, m.code, m.name, m.specs, m.status, m.remark,
          m.category_id, m.product_category_id, m.unit_id,
          m.material_source_id, m.inspection_method_id,
          m.supplier_id, m.location_id, m.production_group_id, m.manager_id,
          m.safety_stock, m.min_stock, m.max_stock, m.material_type, m.material, m.drawing_no, m.color_code, m.location_detail,
          m.price, m.cost_price, m.tax_rate, m.deleted_at,
          m.created_at, m.updated_at,
          c.name as category_name,
          pc.name as product_category_name,
          u.name as unit_name,
          ms.name as material_source_name,
          ms.type as material_source_type,
          im.name as inspection_method_name,
          s.name as supplier_name,
          s.code as supplier_code,
          l.name as location_name,
          pg.name as production_group_name,
          mgr.real_name as manager_name,
          mgr.username as manager_username,
          COALESCE((
            SELECT SUM(il.quantity)
            FROM inventory_ledger il
            WHERE il.material_id = m.id
              AND (m.location_id IS NULL OR il.location_id = m.location_id)
          ), 0) as stock_quantity,
          CASE WHEN EXISTS (
            SELECT 1 FROM bom_masters bm WHERE bm.product_id = m.id AND bm.status = 1
          ) THEN 1 ELSE 0 END as has_bom,
          (SELECT MAX(bm.id) FROM bom_masters bm WHERE bm.product_id = m.id AND bm.status = 1) as bom_id
      `;
      const joinsSql = `
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN categories pc ON m.product_category_id = pc.id
        LEFT JOIN units u ON m.unit_id = u.id
        LEFT JOIN material_sources ms ON m.material_source_id = ms.id
        LEFT JOIN inspection_methods im ON m.inspection_method_id = im.id
        LEFT JOIN suppliers s ON m.supplier_id = s.id
        LEFT JOIN locations l ON m.location_id = l.id
        LEFT JOIN departments pg ON m.production_group_id = pg.id
        LEFT JOIN users mgr ON m.manager_id = mgr.id
      `;

      // 构建WHERE子句
      const whereConditions = [];
      const params = [];

      // 搜索条件 - 支持search和keyword通用搜索
      const searchKeyword = filters.search || filters.keyword;
      if (searchKeyword) {
        const searchTerm = searchKeyword.trim();
        if (searchTerm) {
          const searchConditions = [
            'm.name LIKE ?',
            'm.code LIKE ?',
            'm.specs LIKE ?',
            'm.drawing_no LIKE ?',
          ];
          const keywordParam = `%${searchTerm}%`;
          params.push(keywordParam, keywordParam, keywordParam, keywordParam);
          whereConditions.push(`(${searchConditions.join(' OR ')})`);
          logger.debug('Material search condition added', { searchTerm, keywordParam });
        }
      } else if (filters.name || filters.code || filters.specs) {
        // 单独搜索条件（向后兼容）
        const searchConditions = [];
        if (filters.name) {
          searchConditions.push('m.name LIKE ?');
          params.push(`%${filters.name}%`);
        }
        if (filters.code) {
          searchConditions.push('m.code LIKE ?');
          params.push(`%${filters.code}%`);
        }
        if (filters.specs) {
          searchConditions.push('m.specs LIKE ?');
          params.push(`%${filters.specs}%`);
        }
        if (searchConditions.length > 0) {
          whereConditions.push(`(${searchConditions.join(' OR ')})`);
        }
      }

      // 分类条件（兼容 category_id 和 categoryId 两种传参方式）
      const categoryIdParam = filters.category_id || filters.categoryId;
      if (categoryIdParam) {
        const categoryId = parseInt(categoryIdParam);
        if (!isNaN(categoryId)) {
          whereConditions.push('m.category_id = ?');
          params.push(categoryId);
        }
      }

      const materialTypeParam = filters.material_type || filters.materialType;
      if (materialTypeParam) {
        whereConditions.push('m.material_type = ?');
        params.push(String(materialTypeParam));
      }

      // 状态条件
      if (filters.status !== undefined && filters.status !== '') {
        const status = parseInt(filters.status);
        if (!isNaN(status)) {
          whereConditions.push('m.status = ?');
          params.push(status);
        }
      }

      // ✅ 软删除过滤
      whereConditions.unshift('m.deleted_at IS NULL');

      const whereSql = ' WHERE ' + whereConditions.join(' AND ');
      // 数字编码优先，从 1xxxx 起按编码升序；id 保证跨页排序稳定。
      const orderSql = ` ORDER BY CASE WHEN m.code REGEXP '^[0-9]' THEN 0 ELSE 1 END, m.code ASC, m.id ASC`;

      // 获取总数
      const countSql = `
        SELECT COUNT(*) as total
        FROM materials m
        WHERE ${whereConditions.join(' AND ')}
      `;
      const [countResult] = await pool.query(countSql, params);
      const total = countResult[0].total;

      logger.debug('Material query total count', { total });

      // 先在主表筛选、排序并取得本页 ID，再关联字典和计算库存/BOM。
      // LIMIT 使派生表不会被合并，避免所有匹配物料先做关联再分页。
      // 导出保持完整结果，不套用列表分页。
      const fromSql = noPagination
        ? `FROM materials m ${joinsSql} ${whereSql}`
        : `FROM (
            SELECT m.id FROM materials m ${whereSql} ${orderSql}
            LIMIT ${Number(validPageSize)} OFFSET ${Number(offset)}
          ) page_material
          JOIN materials m ON m.id = page_material.id
          ${joinsSql}`;
      const sql = `${selectSql} ${fromSql} ${orderSql}`;

      logger.debug('Executing material query');
      const [data] = await pool.query(sql, params);

      logger.debug('的查询结果:', data.length, '条记录');

      return {
        data,
        pagination: {
          total,
          page: validPage,
          pageSize: noPagination ? data.length : validPageSize,
          totalPages: noPagination ? 1 : Math.ceil(total / validPageSize),
        },
      };
    } catch (error) {
      logger.error('getAllMaterials error:', error);
      throw error;
    }
  },

  async getMaterialOptions({ search = '', status = 1, limit = 50 } = {}) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);
    const searchTerm = typeof search === 'string' ? search.trim() : '';
    const parsedStatus =
      status === '' || status === undefined || status === null ? null : parseInt(status, 10);
    const statusKey = Number.isInteger(parsedStatus) ? String(parsedStatus) : 'all';
    const cacheKey = `options:materials:${statusKey}:${safeLimit}:${searchTerm}`;

    return appCache.getOrSet(
      cacheKey,
      async () => {
        const whereConditions = ['m.deleted_at IS NULL'];
        const params = [];

        if (Number.isInteger(parsedStatus)) {
          whereConditions.push('m.status = ?');
          params.push(parsedStatus);
        }

        if (searchTerm) {
          const keywordParam = `%${searchTerm}%`;
          whereConditions.push(
            '(m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ? OR m.drawing_no LIKE ?)'
          );
          params.push(keywordParam, keywordParam, keywordParam, keywordParam);
        }

        const sql = `
        SELECT m.id, m.code, m.name, m.specs, m.unit_id, m.price
        FROM materials m
        WHERE ${whereConditions.join(' AND ')}
        ORDER BY CASE WHEN m.code REGEXP '^[0-9]' THEN 0 ELSE 1 END, m.code ASC, m.id ASC
        LIMIT ${safeLimit}
      `;
        const [rows] = await pool.query(sql, params);
        return rows.map((m) => ({
          id: m.id,
          code: m.code,
          name: m.name,
          specs: m.specs,
          unit_id: m.unit_id,
          price: m.price,
        }));
      },
      60
    );
  },

  async getMaterialById(id) {
    try {
      const [rows] = await executeWithOperationalFallback(pool, (includePending) => ({
        sql: `
          SELECT
            m.id, m.code, m.name, m.specs, m.drawing_no, m.color_code, m.material, m.material_type,
            m.category_id, m.product_category_id, m.unit_id, m.material_source_id, m.inspection_method_id,
            m.supplier_id, m.location_id, m.production_group_id, m.manager_id, m.location_detail,
            m.price, m.cost_price, m.safety_stock, m.min_stock, m.max_stock, m.tax_rate,
            m.status, m.remark, m.created_at, m.updated_at,
            COALESCE(op_stock.quantity, 0) AS stock_quantity,
            c.name as category_name,
            pc.name as product_category_name,
            u.name as unit_name,
            ms.name as material_source_name,
            im.name as inspection_method_name,
            s.name as supplier_name,
            s.code as supplier_code,
            l.name as location_name,
            pg.name as production_group_name,
            mgr.real_name as manager_name,
            mgr.username as manager_username
          FROM materials m
          LEFT JOIN ${operationalMaterialStockSubquery({
            includePending,
            respectMaterialLocation: true,
          })} op_stock ON op_stock.material_id = m.id
          LEFT JOIN categories c ON m.category_id = c.id
          LEFT JOIN categories pc ON m.product_category_id = pc.id
          LEFT JOIN units u ON m.unit_id = u.id
          LEFT JOIN material_sources ms ON m.material_source_id = ms.id
          LEFT JOIN inspection_methods im ON m.inspection_method_id = im.id
          LEFT JOIN suppliers s ON m.supplier_id = s.id
          LEFT JOIN locations l ON m.location_id = l.id
          LEFT JOIN departments pg ON m.production_group_id = pg.id
          LEFT JOIN users mgr ON m.manager_id = mgr.id
          WHERE m.id = ? AND m.deleted_at IS NULL
        `,
        params: [id],
      }));
      return rows.length > 0 ? rows[0] : null;
    } catch (error) {
      logger.error('getMaterialById error:', error);
      throw error;
    }
  },

  async createMaterial(data, { connection = pool } = {}) {
    try {
      // 过滤非id 字段
      const materialData = materialInput(data, true);
      delete materialData.id;
      delete materialData.created_at;
      delete materialData.updated_at;

      if (materialData.unit_id) {
        const [[unit]] = await connection.query(
          'SELECT id FROM units WHERE id = ? AND status = 1 AND deleted_at IS NULL',
          [materialData.unit_id]
        );
        if (!unit) invalid('所选单位不存在或已停用');
      }

      // 将空字符串转换为 null
      Object.keys(materialData).forEach((key) => {
        if (materialData[key] === '') {
          materialData[key] = null;
        }
      });

      const keys = Object.keys(materialData);
      const values = Object.values(materialData);
      assertSafeColumns(keys);

      const sql = `INSERT INTO materials (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`;
      const [result] = await connection.execute(sql, values);

      await clearMaterialCaches();
      return { id: result.insertId, ...materialData };
    } catch (error) {
      logger.error('createMaterial error:', error);
      throw error;
    }
  },

  async updateMaterial(id, data) {
    try {
      // 检查物料是否存在
      const [existing] = await pool.query(
        'SELECT id, product_category_id, code, name, category_id, material_source_id, inspection_method_id, supplier_id, production_group_id, manager_id, location_detail, safety_stock, unit_id, location_id, specs, drawing_no, color_code, material, material_type, price, cost_price, min_stock, max_stock, status, remark, created_at, updated_at, location_name, tax_rate, deleted_at FROM materials WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      if (!existing || existing.length === 0) {
        throw new Error('物料不存在');
      }

      const materialData = materialInput(data);
      delete materialData.created_at;
      delete materialData.updated_at;

      if (materialData.unit_id && Number(materialData.unit_id) !== Number(existing[0].unit_id)) {
        const [[unit]] = await pool.query(
          'SELECT id FROM units WHERE id = ? AND status = 1 AND deleted_at IS NULL',
          [materialData.unit_id]
        );
        if (!unit) invalid('所选单位不存在或已停用');
      }

      // 将空字符串转换为 null
      Object.keys(materialData).forEach((key) => {
        if (materialData[key] === '') {
          materialData[key] = null;
        }
      });

      const keys = Object.keys(materialData);
      const values = Object.values(materialData);
      assertSafeColumns(keys);

      const sql = `UPDATE materials SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ? AND deleted_at IS NULL`;
      await pool.execute(sql, [...values, id]);

      await clearMaterialCaches();
      return { id, ...materialData };
    } catch (error) {
      logger.error('updateMaterial error:', error);
      throw error;
    }
  },

  deleteMaterial(id) {
    return deleteMaterialRecord(id);
  },

  async getLatestMaterialByCategory(categoryId) {
    const parsedId = parseInt(categoryId, 10);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      return null;
    }

    const sql = `
      SELECT
        m.id, m.code, m.name, m.specs, m.drawing_no, m.color_code, m.material, m.material_type,
        m.category_id, m.product_category_id, m.unit_id, m.material_source_id, m.inspection_method_id,
        m.supplier_id, m.location_id, m.production_group_id, m.manager_id, m.location_detail,
        m.price, m.cost_price, m.safety_stock, m.min_stock, m.max_stock, m.tax_rate,
        m.status, m.remark, m.created_at, m.updated_at,
        c.name as category_name,
        pc.name as product_category_name,
        u.name as unit_name,
        ms.name as material_source_name,
        im.name as inspection_method_name,
        s.name as supplier_name,
        s.code as supplier_code,
        l.name as location_name,
        pg.name as production_group_name,
        mgr.real_name as manager_name,
        mgr.username as manager_username
      FROM materials m
      LEFT JOIN categories c ON m.category_id = c.id
      LEFT JOIN categories pc ON m.product_category_id = pc.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN material_sources ms ON m.material_source_id = ms.id
      LEFT JOIN inspection_methods im ON m.inspection_method_id = im.id
      LEFT JOIN suppliers s ON m.supplier_id = s.id
      LEFT JOIN locations l ON m.location_id = l.id
      LEFT JOIN departments pg ON m.production_group_id = pg.id
      LEFT JOIN users mgr ON m.manager_id = mgr.id
      WHERE m.category_id = ? AND m.deleted_at IS NULL
      ORDER BY CASE WHEN m.code REGEXP '^[0-9]' THEN 0 ELSE 1 END, m.code DESC, m.id DESC
      LIMIT 1
    `;
    const [rows] = await pool.query(sql, [parsedId]);
    return rows.length > 0 ? rows[0] : null;
  },

  async getNextMaterialSequence(prefix) {
    return materialCodeService.getNextSequence(prefix);
  },

  async importMaterials(materials) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      const results = {
        success: [],
        errors: [],
      };

      for (let i = 0; i < materials.length; i++) {
        let material = materials[i];
        try {
          material = materialInput(material, true);
          if (material.unit_id) {
            const [[unit]] = await connection.query(
              'SELECT id FROM units WHERE id = ? AND status = 1 AND deleted_at IS NULL',
              [material.unit_id]
            );
            if (!unit) invalid('所选单位不存在或已停用');
          }
          // 简单验证
          if (!material.code || !material.name) {
            throw new Error('物料编码和名称不能为空');
          }

          // 检查是否存在
          const [existing] = await connection.query(
            'SELECT id FROM materials WHERE code = ? AND deleted_at IS NULL',
            [material.code]
          );

          if (existing.length > 0) {
            // 更新
            const updateData = { ...material };
            delete updateData.code;
            const keys = Object.keys(updateData);
            const values = Object.values(updateData);

            await connection.query(
              `UPDATE materials SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND deleted_at IS NULL`,
              [...values, existing[0].id]
            );

            results.success.push({ code: material.code, action: 'updated' });
          } else {
            // 新增
            const keys = Object.keys(material);
            const values = Object.values(material);
            const placeholders = keys.map(() => '?').join(', ');

            await connection.query(
              `INSERT INTO materials (${keys.join(', ')}) VALUES (${placeholders})`,
              values
            );

            results.success.push({ code: material.code, action: 'created' });
          }
        } catch (error) {
          results.errors.push({
            row: i + 1,
            code: material.code,
            error: error.message,
          });
        }
      }

      await connection.commit();
      await clearMaterialCaches();
      return results;
    } catch (error) {
      await connection.rollback();
      logger.error('importMaterials error:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  // ========== 统一命名别名 - 保持向后兼容 ==========
  // 注意：参数顺序统一为page, pageSize, filters)
  clearMaterialCaches,
  getAll(page = 1, pageSize = 10, filters = {}) {
    return this.getAllMaterials(page, pageSize, filters);
  },
  getById(id) {
    return this.getMaterialById(id);
  },
  create(data) {
    return this.createMaterial(data);
  },
  update(id, data) {
    return this.updateMaterial(id, data);
  },
  delete(id) {
    return this.deleteMaterial(id);
  },

  // 获取物料附件列表
  async getMaterialAttachments(materialId) {
    try {
      const sql =
        'SELECT id, material_id, file_name, file_path, file_type, file_size, description, upload_time, uploader_id, uploader_name FROM material_attachments WHERE material_id = ? ORDER BY upload_time DESC';
      const [rows] = await pool.execute(sql, [materialId]);
      return rows;
    } catch (error) {
      logger.error('getMaterialAttachments error:', error);
      throw error;
    }
  },

  // 添加物料附件
  async addMaterialAttachment(data) {
    try {
      const sql = `INSERT INTO material_attachments
                (material_id, file_name, file_path, file_type, file_size, description, uploader_id, uploader_name)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
      const [result] = await pool.execute(sql, [
        data.material_id,
        data.file_name,
        data.file_path,
        data.file_type,
        data.file_size,
        data.description,
        data.uploader_id,
        data.uploader_name,
      ]);
      return { id: result.insertId, ...data };
    } catch (error) {
      logger.error('addMaterialAttachment error:', error);
      throw error;
    }
  },

  // 删除物料附件
  async deleteMaterialAttachment(attachmentId) {
    try {
      const sql = 'DELETE FROM material_attachments WHERE id = ?';
      await pool.execute(sql, [attachmentId]);
      return true;
    } catch (error) {
      logger.error('deleteMaterialAttachment error:', error);
      throw error;
    }
  },

  async updateStatus(id, status) {
    try {
      const [result] = await pool.execute(
        'UPDATE materials SET status = ? WHERE id = ? AND deleted_at IS NULL',
        [enabledStatus(status), id]
      );
      if (result.affectedRows > 0) {
        await clearMaterialCaches();
      }
      return result.affectedRows > 0;
    } catch (error) {
      logger.error('updateStatus error:', error);
      throw error;
    }
  },

  // 🔥 获取物料价格历史
  async getMaterialPriceHistory(materialId, priceType = null) {
    try {
      let sql = `
                SELECT
                    mph.*,
                    u.real_name as created_by_name
                FROM material_price_history mph
                LEFT JOIN users u ON mph.created_by = u.id
                WHERE mph.material_id = ?
            `;
      const params = [materialId];

      if (priceType) {
        sql += ' AND mph.price_type = ?';
        params.push(priceType);
      }

      sql += ' ORDER BY mph.created_at DESC LIMIT 50';

      const [rows] = await pool.execute(sql, params);
      return rows;
    } catch (error) {
      logger.error('getMaterialPriceHistory error:', error);
      throw error;
    }
  },
};

module.exports = materialService;
