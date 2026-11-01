const { pool } = require('../config/db');
const { logger } = require('../utils/logger');
const categoryTreeWrites = require('./categoryTreeWrites');

const categoryService = {
  async getAllCategories(filters = {}) {
    let sql =
      'SELECT id, parent_id, name, code, level, sort, status, remark, created_at, updated_at, deleted_at FROM categories WHERE deleted_at IS NULL';
    const params = [];

    if (filters.parent_id !== undefined && filters.parent_id !== '') {
      const parentId = parseInt(filters.parent_id);
      if (!isNaN(parentId)) {
        sql += ' AND parent_id = ?';
        params.push(parentId);
      }
    }
    if (filters.name) {
      sql += ' AND name LIKE ?';
      params.push(`%${filters.name}%`);
    }
    if (filters.code) {
      sql += ' AND code LIKE ?';
      params.push(`%${filters.code}%`);
    }
    if (filters.status !== undefined && filters.status !== '') {
      const status = parseInt(filters.status);
      if (!isNaN(status)) {
        sql += ' AND status = ?';
        params.push(status);
      }
    }

    sql += ' ORDER BY sort ASC, id ASC';

    try {
      const [categories] = await pool.query(sql, params);

      // 如果没有指定parent_id或者请求的是树结构，则构建树形结构返回
      if (filters.tree === 'true' || filters.parent_id === undefined) {
        // 构建分类树结构
        const categoryMap = {};
        const rootCategories = [];

        // 首先将所有分类映射到 id
        categories.forEach((category) => {
          categoryMap[category.id] = { ...category, children: [] };
        });

        // 然后构建树结构
        categories.forEach((category) => {
          if (category.parent_id && categoryMap[category.parent_id]) {
            categoryMap[category.parent_id].children.push(categoryMap[category.id]);
          } else {
            rootCategories.push(categoryMap[category.id]);
          }
        });

        return rootCategories;
      }

      return categories;
    } catch (error) {
      logger.error('获取分类列表失败:', error);
      throw error;
    }
  },

  async getCategoryById(id) {
    try {
      const [rows] = await pool.query(
        'SELECT c.id, c.parent_id, c.name, c.code, c.level, c.sort, c.status, c.remark, c.created_at, c.updated_at, c.deleted_at, p.name AS parent_name FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.deleted_at IS NULL WHERE c.id = ? AND c.deleted_at IS NULL',
        [id]
      );
      return rows[0] || null;
    } catch (error) {
      logger.error(`获取分类详情失败 (ID: ${id}):`, error);
      throw error;
    }
  },

  async getCategoryByCode(code) {
    try {
      const [rows] = await pool.query(
        'SELECT id, parent_id, name, code, level, sort, status, remark, created_at, updated_at, deleted_at FROM categories WHERE code = ? AND deleted_at IS NULL',
        [code]
      );
      return rows[0] || null;
    } catch (error) {
      logger.error(`根据编码获取分类失败 (Code: ${code}):`, error);
      throw error;
    }
  },

  createCategory(data) {
    return categoryTreeWrites.create(data);
  },
  updateCategory(id, data) {
    return categoryTreeWrites.update(id, data);
  },
  deleteCategory(id) {
    return categoryTreeWrites.remove(id);
  },

  // ========== 统一命名别名 - 保持向后兼容 ==========
  getAll(_page = 1, _pageSize = 10, filters = {}) {
    // 分类不分页，忽略page和pageSize参数
    return this.getAllCategories(filters);
  },
  getById(id) {
    return this.getCategoryById(id);
  },
  create(data) {
    return this.createCategory(data);
  },
  update(id, data) {
    return this.updateCategory(id, data);
  },
  delete(id) {
    return this.deleteCategory(id);
  },
};

module.exports = categoryService;
