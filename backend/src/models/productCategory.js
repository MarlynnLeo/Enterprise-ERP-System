/**
 * productCategory.js
 * @description 数据模型文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { logger } = require('../utils/logger');
const categoryTreeWrites = require('../services/categoryTreeWrites');
const { mapKeysToSnake } = require('../utils/fieldMap');
const { parsePagination } = require('../utils/safePagination');
const pool = require('../config/db');

/**
 * 产品大类模型
 */
const productCategoryModel = {
  /**
   * 获取所有产品大类（平铺结构，支持分页）
   */
  async getAllProductCategories(filters = {}, page = 1, limit = 20) {
    try {
      return await this.getFilteredProductCategories(filters, page, limit);
    } catch (error) {
      logger.error('获取产品大类失败:', error);
      throw error;
    }
  },

  /**
   * 获取过滤后的产品大类（平铺结构，支持分页）
   */
  async getFilteredProductCategories(filters = {}, page = 1, limit = 20) {
    try {
      const pagination = parsePagination(page, limit, { defaultPageSize: 20, maxPageSize: 100 });
      let query = `
        SELECT
          pc.id,
          pc.parent_id,
          pc.name,
          pc.code,
          pc.level,
          pc.sort,
          pc.status,
          pc.remark,
          pc.created_at,
          pc.updated_at,
          parent.name as parent_name
        FROM categories pc
        LEFT JOIN categories parent ON pc.parent_id = parent.id
        WHERE pc.deleted_at IS NULL
      `;

      let whereConditions = '';
      const queryParams = [];

      if (filters.name) {
        whereConditions += ' AND pc.name LIKE ?';
        queryParams.push(`%${filters.name}%`);
      }
      if (filters.code) {
        whereConditions += ' AND pc.code LIKE ?';
        queryParams.push(`%${filters.code}%`);
      }
      if (filters.status !== undefined) {
        whereConditions += ' AND pc.status = ?';
        queryParams.push(filters.status);
      }

      // 获取总数
      const countQuery =
        `
        SELECT COUNT(*) as total
        FROM categories pc
        LEFT JOIN categories parent ON pc.parent_id = parent.id
        WHERE pc.deleted_at IS NULL
      ` + whereConditions;
      const countResult = await pool.query(countQuery, queryParams);

      // 构建主查询
      query += whereConditions;

      let total = 0;
      if (Array.isArray(countResult)) {
        total = countResult[0][0].total; // MySQL2 格式
      } else if (countResult && countResult.rows) {
        total = countResult.rows[0].total; // 自定义格式
      } else {
        total = countResult[0].total;
      }

      // 添加排序和分页
      query += ' ORDER BY pc.sort ASC, pc.id ASC';
      query += ` LIMIT ${pagination.limit} OFFSET ${pagination.offset}`;

      const result = await pool.query(query, queryParams);

      let rows;
      if (Array.isArray(result)) {
        rows = result[0]; // MySQL2 格式 [rows, fields]
      } else if (result && result.rows) {
        rows = result.rows; // 自定义格式{rows: [...]}
      } else {
        rows = result; // 其他格式
      }

      const data = Array.isArray(rows) ? rows : [];

      return {
        data: data,
        total: total,
        page: pagination.page,
        limit: pagination.pageSize,
      };
    } catch (error) {
      logger.error('获取过滤产品大类失败:', error);
      throw error;
    }
  },

  async getProductCategoryTreePage(filters = {}, page = 1, limit = 20) {
    try {
      let query = `
        SELECT
          pc.id,
          pc.parent_id,
          pc.name,
          pc.code,
          pc.level,
          pc.sort,
          pc.status,
          pc.remark,
          pc.created_at,
          pc.updated_at,
          parent.name as parent_name
        FROM categories pc
        LEFT JOIN categories parent ON pc.parent_id = parent.id
        WHERE pc.deleted_at IS NULL
      `;
      const queryParams = [];

      if (filters.name) {
        query += ' AND pc.name LIKE ?';
        queryParams.push(`%${filters.name}%`);
      }
      if (filters.code) {
        query += ' AND pc.code LIKE ?';
        queryParams.push(`%${filters.code}%`);
      }
      if (filters.status !== undefined) {
        query += ' AND pc.status = ?';
        queryParams.push(filters.status);
      }

      query += ' ORDER BY pc.sort ASC, pc.id ASC';
      const result = await pool.query(query, queryParams);

      let rows;
      if (Array.isArray(result)) {
        rows = result[0];
      } else if (result && result.rows) {
        rows = result.rows;
      } else {
        rows = result;
      }

      const treeData = this.buildTree(Array.isArray(rows) ? rows : [], 0);
      const safePage = Math.max(parseInt(page, 10) || 1, 1);
      const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
      const start = (safePage - 1) * safeLimit;

      return {
        data: treeData.slice(start, start + safeLimit),
        total: treeData.length,
        page: safePage,
        limit: safeLimit,
      };
    } catch (error) {
      logger.error('获取产品分类树失败:', error);
      throw error;
    }
  },

  /**
   * 构建树形结构（高效 Map 算法，兼容 parent_id 为 NULL/0，孤儿节点自动挂载到根层级）
   */
  buildTree(data, rootParentId = 0) {
    if (!Array.isArray(data) || data.length === 0) return [];

    const idMap = new Map();
    data.forEach((item) => {
      idMap.set(item.id, { ...item, children: [] });
    });

    const rootNodes = [];
    idMap.forEach((item) => {
      const parentId = item.parent_id;
      const isRoot = !parentId || Number(parentId) === 0 || parentId === rootParentId;

      if (isRoot) {
        rootNodes.push(item);
      } else {
        const parent = idMap.get(parentId);
        if (parent) {
          parent.children.push(item);
        } else {
          // 如果结果集未包含父节点（如过滤特定状态下的子分类），提升至顶层展示，确保数据不丢失
          rootNodes.push(item);
        }
      }
    });

    const cleanEmptyChildren = (nodes) => {
      nodes.forEach((node) => {
        if (node.children && node.children.length > 0) {
          cleanEmptyChildren(node.children);
        } else {
          delete node.children;
        }
      });
    };
    cleanEmptyChildren(rootNodes);

    return rootNodes;
  },

  /**
   * 根据ID获取产品大类
   */
  async getProductCategoryById(id) {
    try {
      const query = `
        SELECT id, parent_id, name, code, level, sort, status, remark, created_at, updated_at
        FROM categories
        WHERE id = ? AND deleted_at IS NULL
      `;
      const result = await pool.query(query, [id]);

      let rows;
      if (Array.isArray(result)) {
        rows = result[0]; // MySQL2 格式
      } else if (result && result.rows) {
        rows = result.rows; // 自定义格式
      } else {
        rows = result;
      }

      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    } catch (error) {
      logger.error('获取产品大类详情失败:', error);
      throw error;
    }
  },

  /**
   * 创建产品大类
   */
  createProductCategory(data) {
    return categoryTreeWrites.create(mapKeysToSnake(data || {}));
  },
  updateProductCategory(id, data) {
    return categoryTreeWrites.update(id, mapKeysToSnake(data || {}));
  },
  deleteProductCategory(id) {
    return categoryTreeWrites.remove(id);
  },

  /** 获取产品大类选项（用于下拉框） */
  async getProductCategoryOptions() {
    try {
      const query = `
        SELECT id, parent_id, name, code, level
        FROM categories
        WHERE status = 1 AND deleted_at IS NULL
        ORDER BY sort ASC, id ASC
      `;
      const result = await pool.query(query, []);

      let rows;
      if (Array.isArray(result)) {
        rows = result[0];
      } else if (result && result.rows) {
        rows = result.rows;
      } else {
        rows = result;
      }

      return Array.isArray(rows) ? rows : [];
    } catch (error) {
      logger.error('获取产品大类选项失败:', error);
      throw error;
    }
  },

  /**
   * 获取统计信息（优化版：单次查询获取所有统计数据）
   */
  async getStatistics() {
    try {
      const query = `
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN parent_id IS NULL OR parent_id = 0 THEN 1 ELSE 0 END) as parentCategories,
          SUM(CASE WHEN parent_id IS NOT NULL AND parent_id > 0 THEN 1 ELSE 0 END) as childCategories,
          SUM(CASE WHEN status = 1 THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN status = 0 THEN 1 ELSE 0 END) as inactive
        FROM categories
        WHERE deleted_at IS NULL
      `;

      const result = await pool.query(query, []);

      // 处理查询结果
      let rows;
      if (Array.isArray(result)) {
        rows = result[0]; // MySQL2 格式 [rows, fields]
      } else if (result && result.rows) {
        rows = result.rows; // 自定义格式{rows: [...]}
      } else {
        rows = result; // 其他格式
      }

      const data = Array.isArray(rows) && rows.length > 0 ? rows[0] : {};

      return {
        total: parseInt(data.total) || 0,
        parentCategories: parseInt(data.parentCategories) || 0,
        childCategories: parseInt(data.childCategories) || 0,
        active: parseInt(data.active) || 0,
        inactive: parseInt(data.inactive) || 0,
      };
    } catch (error) {
      logger.error('获取产品大类统计信息失败:', error);
      throw error;
    }
  },
};

module.exports = productCategoryModel;
