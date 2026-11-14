const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { parsePagination } = require('../../utils/safePagination');
const CodeGeneratorService = require('../../services/business/CodeGeneratorService');
const { toLocalDateString } = require('../../utils/dateUtils');
const { getAssetStatusText } = require('../../constants/systemConstants');
const { toCents } = require('../../utils/finance/settlementMath');

const { calculateAssetNetBookValue } = require('./shared');

const methods = {
  /**
   * 创建固定资产
   */
  createAsset: async (assetData) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const cost = Number(assetData.acquisition_cost);
      if (!Number.isFinite(cost) || cost <= 0 || Math.abs(cost * 100 - toCents(cost)) > 0.00001) {
        throw Object.assign(new Error('资产原值必须大于0且最多保留两位小数'), {
          code: 'VALIDATION_ERROR',
        });
      }
      if (assetData.gl_entry)
        throw Object.assign(new Error('请关联已过账取得凭证，不接受客户端指定购置会计分录'), {
          code: 'VALIDATION_ERROR',
        });

      // 插入固定资产
      const [result] = await connection.query(
        `INSERT INTO fixed_assets
        (asset_code, asset_name, asset_type, category_id, acquisition_date,
         acquisition_cost, depreciation_method, useful_life, salvage_value,
         current_value, net_value, accumulated_depreciation, location_id, department_id,
         custodian, status, notes, created_by, acquisition_entry_item_id, audit_status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft')`,
        [
          assetData.asset_code,
          assetData.asset_name,
          assetData.asset_type,
          assetData.category_id || null,
          assetData.acquisition_date,
          assetData.acquisition_cost,
          assetData.depreciation_method,
          assetData.useful_life,
          assetData.salvage_value || 0,
          assetData.acquisition_cost, // 初始当前价值等于取得成本
          assetData.acquisition_cost,
          0, // 初始累计折旧为0
          assetData.location_id || null,
          assetData.department_id || null,
          assetData.custodian || null,
          assetData.status || '在用',
          assetData.notes || null,
          assetData.created_by || null,
          assetData.acquisition_entry_item_id || null,
        ]
      );

      const assetId = result.insertId;
      logger.info(`固定资产创建成功，ID: ${assetId}`);

      // A draft stores the selected evidence. Approval validates and reserves
      // the posted debit under the same transaction as the audit status change.

      await connection.commit();

      return assetId;
    } catch (error) {
      await connection.rollback();
      logger.error('创建固定资产失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 按ID获取固定资产
   */
  getAssetById: async (id) => {
    // 仅获取部门信息，不再获取locations
    const [departments] = await db.pool.query('SELECT id, name FROM departments');

    // 构建部门的ID到名称的映射
    const departmentMap = {};
    departments.forEach((dept) => {
      departmentMap[dept.id] = dept.name;
    });

    const [assets] = await db.pool.query(
      `SELECT a.id, a.asset_code, a.asset_name, a.asset_type, a.category_id, a.acquisition_date, a.acquisition_cost, a.depreciation_method, a.useful_life, a.salvage_value, a.current_value, a.accumulated_depreciation, a.impairment_amount, a.location_id, a.department_id, a.custodian, a.status, a.audit_status, a.audited_by, a.audited_at, a.notes, a.created_at, a.updated_at, a.depreciation_start_date, a.depreciation_end_date, a.last_depreciation_date, a.net_value, a.created_by, a.acquisition_entry_item_id
       FROM fixed_assets a
       WHERE a.id = ?`,
      [id]
    );

    if (assets.length === 0) return null;

    const asset = assets[0];

    // 转换折旧方法为前端格式
    const depreciationMethodMap = {
      直线法: 'straight_line',
      双倍余额递减法: 'double_declining',
      年数总和法: 'sum_of_years',
      工作量法: 'units_of_production',
      不计提: 'no_depreciation',
    };

    // 转换资产类型为前端格式
    const assetTypeMap = {
      机器设备: 'machine',
      电子设备: 'electronic',
      办公家具: 'furniture',
      房屋建筑: 'building',
      车辆: 'vehicle',
      其他: 'other',
    };

    // 直接使用location_id作为location名称

    // 获取部门名称
    const department_name = asset.department_id ? departmentMap[asset.department_id] || '' : '';

    // 转换数据格式
    return {
      id: asset.id,
      asset_code: asset.asset_code,
      asset_name: asset.asset_name,
      asset_type: assetTypeMap[asset.asset_type] || 'other',
      category_id: asset.category_id,
      acquisition_date: asset.acquisition_date,
      acquisition_cost: parseFloat(asset.acquisition_cost),
      acquisition_entry_item_id: asset.acquisition_entry_item_id || null,
      depreciation_method: depreciationMethodMap[asset.depreciation_method] || 'straight_line',
      useful_life: Math.ceil(asset.useful_life / 12), // 转换为年
      salvage_value: parseFloat(asset.salvage_value),
      current_value: calculateAssetNetBookValue(asset),
      net_value: calculateAssetNetBookValue(asset),
      accumulated_depreciation: parseFloat(asset.accumulated_depreciation),
      impairment_amount: parseFloat(asset.impairment_amount || 0),
      location_id: asset.location_id, // 直接使用location_id，现在是VARCHAR
      location_name: asset.location_id || '', // 使用location_id作为location_name
      department_id: asset.department_id,
      department_name: department_name,
      custodian: asset.custodian,
      status: asset.status,
      audit_status: asset.audit_status,
      notes: asset.notes || '',
    };
  },

  /**
   * 获取固定资产列表
   */
  getAssets: async (filters = {}, page = 1, pageSize = 20) => {
    try {
      // 转换参数为数字
      const noPaginationRequested = pageSize === null || pageSize === undefined;
      const pagination = noPaginationRequested
        ? null
        : parsePagination(page, pageSize, { defaultPageSize: 20, maxPageSize: 100 });
      page = pagination?.page || 1;
      pageSize = pagination?.pageSize ?? null;

      // 首先验证是否能获取到任何数据
      const testQuery = 'SELECT COUNT(*) as count FROM fixed_assets';
      const [testResult] = await db.pool.query(testQuery);
      // 固定资产表记录数查询日志已移除

      if (testResult[0].count === 0) {
        return {
          assets: [],
          pagination: {
            total: 0,
            page: page,
            pageSize: pageSize,
            totalPages: 0,
          },
        };
      }

      // 仅预先获取部门信息
      const [departments] = await db.pool.query('SELECT id, name FROM departments');

      // 构建部门的ID到名称的映射
      const departmentMap = {};
      departments.forEach((dept) => {
        departmentMap[dept.id] = dept.name;
      });

      // 表结构由 migrations/20260312000008 管理，无需运行时验证

      let query =
        'SELECT fa.id, fa.asset_code, fa.asset_name, fa.asset_type, fa.category_id, fa.acquisition_date, fa.acquisition_cost, fa.depreciation_method, fa.useful_life, fa.salvage_value, fa.current_value, fa.accumulated_depreciation, fa.impairment_amount, fa.location_id, fa.department_id, fa.custodian, fa.status, fa.audit_status, fa.audited_by, fa.audited_at, fa.notes, fa.created_at, fa.updated_at, fa.depreciation_start_date, fa.depreciation_end_date, fa.last_depreciation_date, fa.net_value, fa.created_by, fa.acquisition_entry_item_id, ac.name as category_name FROM fixed_assets fa LEFT JOIN asset_categories ac ON fa.category_id = ac.id';
      const whereConditions = [];
      const params = [];

      // 添加过滤条件
      if (filters.asset_code) {
        whereConditions.push('fa.asset_code LIKE ?');
        params.push(`%${filters.asset_code}%`);
      }

      if (filters.asset_name) {
        whereConditions.push('fa.asset_name LIKE ?');
        params.push(`%${filters.asset_name}%`);
      }

      if (filters.asset_type) {
        whereConditions.push('fa.asset_type = ?');
        params.push(filters.asset_type);
      }

      if (filters.category_id) {
        whereConditions.push('fa.category_id = ?');
        params.push(filters.category_id);
      }

      if (filters.status) {
        // 前端状态值映射到数据库状态值
        const dbStatus = getAssetStatusText(filters.status) || filters.status;

        whereConditions.push('fa.status = ?');
        params.push(dbStatus);
      }

      // 添加WHERE子句
      if (whereConditions.length > 0) {
        query += ' WHERE ' + whereConditions.join(' AND ');
      }

      // 添加排序
      query += ' ORDER BY fa.id DESC';

      // 获取总记录数
      let countQuery = 'SELECT COUNT(*) as total FROM fixed_assets fa';
      if (whereConditions.length > 0) {
        countQuery += ' WHERE ' + whereConditions.join(' AND ');
      }

      const [countResult] = await db.pool.query(countQuery, params);
      const total = countResult && countResult[0] ? countResult[0].total : 0;

      // 添加分页（直接拼接，已验证）
      const noPagination = noPaginationRequested;
      if (!noPagination) {
        query += ` LIMIT ${pagination.limit} OFFSET ${pagination.offset}`;
      }

      // 使用 query 避免 LIMIT/OFFSET 参数化问题
      const [assets] = await db.pool.query(query, params);

      // 折旧方法中文转英文映射
      const depreciationMethodMap = {
        直线法: 'straight_line',
        双倍余额递减法: 'double_declining',
        年数总和法: 'sum_of_years',
        工作量法: 'units_of_production',
        不计提: 'no_depreciation',
      };

      // 创建一个安全的资产对象列表，确保即使数据库字段缺失也能返回所需的字段
      const formattedAssets = (assets || []).map((asset) => ({
        id: asset.id || 0,
        assetCode: asset.asset_code || '',
        assetName: asset.asset_name || '',
        categoryId: asset.category_id || null,
        categoryName: asset.category_name || '',
        purchaseDate: asset.acquisition_date || '',
        originalValue: parseFloat(asset.acquisition_cost || 0),
        netValue: calculateAssetNetBookValue(asset),
        accumulatedDepreciation: parseFloat(asset.accumulated_depreciation || 0),
        usefulLife: asset.useful_life ? Math.ceil(asset.useful_life / 12) : 5, // 月转年
        salvageValue: parseFloat(asset.salvage_value || 0),
        salvageRate:
          Number(asset.acquisition_cost) > 0
            ? parseFloat(
                (
                  ((Number(asset.salvage_value) || 0) / Number(asset.acquisition_cost)) *
                  100
                ).toFixed(2)
              )
            : 0,
        depreciationMethod:
          depreciationMethodMap[asset.depreciation_method] ||
          asset.depreciation_method ||
          'straight_line',
        location: asset.location_id || '',
        department: asset.department_id ? departmentMap[asset.department_id] || '' : '',
        responsible: asset.custodian || '',
        status: (() => {
          const statusDisplayMap = {
            在用: 'in_use',
            闲置: 'idle',
            维修: 'under_repair',
            报废: 'disposed',
            已处置: 'disposed',
            已出售: 'sold',
            已转让: 'transferred',
            已捐赠: 'donated',
          };
          return statusDisplayMap[asset.status] || asset.status || 'in_use';
        })(),
        auditStatus: asset.audit_status || 'draft',
        auditedBy: asset.audited_by || null,
        auditedAt: asset.audited_at || null,
      }));

      return {
        assets: formattedAssets,
        pagination: {
          total,
          page,
          pageSize: noPagination ? formattedAssets.length : pagination.pageSize,
          totalPages: noPagination ? 1 : Math.ceil(total / pagination.pageSize),
        },
      };
    } catch (error) {
      logger.error('获取资产列表失败:', error);
      throw error;
    }
  },

  /**
   * 更新固定资产
   */
  updateAsset: async (id, assetData) => {
    try {
      const {
        getAssetTypeText,
        getDepreciationMethodText,
        getAssetStatusText,
      } = require('../../constants/systemConstants');

      // 转换为数据库支持的格式
      const assetType = getAssetTypeText(assetData.asset_type) || '其他';
      const depreciationMethod =
        getDepreciationMethodText(assetData.depreciation_method) || '直线法';
      const status = getAssetStatusText(assetData.status) || '在用';

      // 将年转换为月
      const usefulLife = assetData.useful_life ? assetData.useful_life * 12 : 60; // 默认5年(60个月)

      // 构建动态更新字段
      let sql = `UPDATE fixed_assets SET
         asset_name = ?,
         asset_type = ?,
         category_id = ?,
         depreciation_method = ?,
         useful_life = ?,
         salvage_value = ?,
         location_id = ?,
         department_id = ?,
         custodian = ?,
         status = ?,
         notes = ?`;

      const params = [
        assetData.asset_name,
        assetType,
        assetData.category_id || null,
        depreciationMethod,
        usefulLife,
        assetData.salvage_value,
        assetData.location_id || null,
        assetData.department_id || null,
        assetData.custodian || null,
        status,
        assetData.notes || null,
      ];

      // 如果原值变化，同步更新acquisition_cost、current_value和accumulated_depreciation
      if (assetData.acquisition_date !== undefined) {
        sql += ', acquisition_date = ?';
        params.push(toLocalDateString(assetData.acquisition_date));
      }
      if (assetData.acquisition_entry_item_id !== undefined) {
        sql += ', acquisition_entry_item_id = ?';
        params.push(assetData.acquisition_entry_item_id || null);
      }

      if (assetData.acquisition_cost !== undefined) {
        sql += `, acquisition_cost = ?, current_value = ?, net_value = ?, accumulated_depreciation = ?`;
        const nextCurrentValue = parseFloat(assetData.current_value || assetData.acquisition_cost);
        params.push(
          parseFloat(assetData.acquisition_cost),
          nextCurrentValue,
          nextCurrentValue,
          parseFloat(assetData.accumulated_depreciation || 0)
        );
      }

      sql += ` WHERE id = ? AND audit_status = 'draft'`;
      params.push(id);

      const [result] = await db.pool.query(sql, params);

      return result.affectedRows > 0;
    } catch (error) {
      logger.error('更新固定资产失败:', error);
      throw error;
    }
  },

  /**
   * 获取资产类别列表
   */
  getAssetCategories: async (page = 1, limit = 20) => {
    try {
      // 检查 asset_categories 表是否存在
      const [tables] = await db.pool.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'asset_categories'"
      );

      if (tables.length === 0) {
        logger.warn('asset_categories 表不存在，请确认 Knex 迁移已执行');
        throw new Error('asset_categories 表不存在，请先运行 Knex 迁移');
      }

      // 转换参数为数字
      const pagination = parsePagination(page, limit, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });
      const pageNum = pagination.page;
      const limitNum = pagination.limit;

      // 构建查询
      let query = `
        SELECT c.id, c.name, c.code, c.default_useful_life, c.default_depreciation_method, c.default_salvage_rate, c.description, c.created_at, c.updated_at,
               (SELECT COUNT(*) FROM fixed_assets a WHERE a.category_id = c.id) AS asset_count
        FROM asset_categories c
      `;

      // 获取总记录数
      const [countResult] = await db.pool.query('SELECT COUNT(*) as total FROM asset_categories');
      const total = countResult && countResult[0] ? countResult[0].total : 0;

      // 添加分页（直接拼接，已验证）
      const offset = pagination.offset;
      query += ` LIMIT ${limitNum} OFFSET ${offset}`;

      // 使用 query 避免 LIMIT/OFFSET 参数化问题
      const [categories] = await db.pool.query(query);

      return {
        data: categories || [],
        total,
        page: pageNum,
        limit: limitNum,
      };
    } catch (error) {
      logger.error('获取资产类别列表失败:', error);
      throw error;
    }
  },

  /**
   * 获取单个资产类别
   */
  getAssetCategoryById: async (id) => {
    try {
      const [categories] = await db.pool.execute(
        `SELECT c.id, c.name, c.code, c.default_useful_life, c.default_depreciation_method, c.default_salvage_rate, c.description, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM fixed_assets a WHERE a.category_id = c.id) AS asset_count
         FROM asset_categories c
         WHERE c.id = ?`,
        [id]
      );
      return categories.length > 0 ? categories[0] : null;
    } catch (error) {
      logger.error('获取资产类别失败:', error);
      throw error;
    }
  },

  /**
   * 创建资产类别
   */
  createAssetCategory: async (categoryData) => {
    try {
      const [result] = await db.pool.execute(
        `INSERT INTO asset_categories
        (name, code, default_useful_life, default_depreciation_method, default_salvage_rate, description)
        VALUES (?, ?, ?, ?, ?, ?)`,
        [
          categoryData.name,
          categoryData.code,
          categoryData.default_useful_life || 5,
          categoryData.default_depreciation_method || 'straight_line',
          categoryData.default_salvage_rate ?? 5.0,
          categoryData.description || null,
        ]
      );
      return result.insertId;
    } catch (error) {
      logger.error('创建资产类别失败:', error);
      throw error;
    }
  },

  /**
   * 更新资产类别
   */
  updateAssetCategory: async (id, categoryData) => {
    try {
      const [result] = await db.pool.execute(
        `UPDATE asset_categories
         SET name = ?,
             code = ?,
             default_useful_life = ?,
             default_depreciation_method = ?,
             default_salvage_rate = ?,
             description = ?
         WHERE id = ?`,
        [
          categoryData.name,
          categoryData.code,
          categoryData.default_useful_life || 5,
          categoryData.default_depreciation_method || 'straight_line',
          categoryData.default_salvage_rate ?? 5.0,
          categoryData.description || null,
          id,
        ]
      );
      return result.affectedRows > 0;
    } catch (error) {
      logger.error('更新资产类别失败:', error);
      throw error;
    }
  },

  /**
   * 删除资产类别
   */
  deleteAssetCategory: async (id) => {
    try {
      // 先检查是否有资产使用此类别
      const [assets] = await db.pool.execute(
        'SELECT COUNT(*) as count FROM fixed_assets WHERE category_id = ?',
        [id]
      );

      if (assets[0].count > 0) {
        throw new Error(`无法删除类别，该类别下有 ${assets[0].count} 个资产`);
      }

      const [result] = await db.pool.execute('DELETE FROM asset_categories WHERE id = ?', [id]);
      return result.affectedRows > 0;
    } catch (error) {
      logger.error('删除资产类别失败:', error);
      throw error;
    }
  },

  /**
   * 查询固定资产总数
   */
  getAssetCount: async () => {
    try {
      const [result] = await db.pool.query('SELECT COUNT(*) as count FROM fixed_assets');
      return result[0].count;
    } catch (error) {
      logger.error('获取资产总数失败:', error);
      throw error;
    }
  },

  // 资产创建后的扩展钩子，保持无副作用
  createAssetCompleted: async (assetId) => {
    logger.info(`资产创建完成，ID: ${assetId}`);
    return true;
  },

  /**
   * 自动生成资产编号
   * 规则: 类别前缀-年份-4位序号 (如 ELE-2026-0001)
   */
  generateAssetCode: async (categoryId) => {
    try {
      let prefix = 'FA';
      if (categoryId) {
        const [categories] = await db.pool.query(
          'SELECT code, name FROM asset_categories WHERE id = ?',
          [categoryId]
        );
        if (categories.length > 0 && categories[0].code) {
          prefix = categories[0].code.toUpperCase();
        }
      }
      const year = new Date().getFullYear();
      const codePrefix = `${prefix}-${year}-`;
      const [maxCodes] = await db.pool.query(
        'SELECT asset_code FROM fixed_assets WHERE asset_code LIKE ? ORDER BY asset_code DESC LIMIT 1',
        [`${codePrefix}%`]
      );
      let nextSeq = 1;
      if (maxCodes.length > 0) {
        const lastSeq = parseInt(maxCodes[0].asset_code.split('-').pop(), 10);
        if (!isNaN(lastSeq)) nextSeq = lastSeq + 1;
      }
      return `${codePrefix}${String(nextSeq).padStart(4, '0')}`;
    } catch (error) {
      logger.error('生成资产编号失败:', error);
      return CodeGeneratorService.nextCode('asset');
    }
  },

  /**
   * 获取资产看板统计数据
   */
  getAssetDashboardStats: async () => {
    try {
      // 1. 按状态分类统计
      const [statusStats] = await db.pool.query(
        `SELECT status, COUNT(*) as count, SUM(acquisition_cost) as total_value
         FROM fixed_assets GROUP BY status`
      );

      // 2. 按类别统计
      const [categoryStats] = await db.pool.query(
        `SELECT c.name as category, COUNT(a.id) as count, SUM(a.acquisition_cost) as total_value
         FROM asset_categories c
         LEFT JOIN fixed_assets a ON c.id = a.category_id
         GROUP BY c.id, c.name`
      );

      // 3. 近12个月新增资产趋势
      const [trendStats] = await db.pool.query(
        `SELECT DATE_FORMAT(acquisition_date, '%Y-%m') as month, COUNT(*) as count, SUM(acquisition_cost) as total_value
         FROM fixed_assets
         WHERE acquisition_date >= DATE_SUB(CURDATE(), INTERVAL 12 MONTH)
         GROUP BY month ORDER BY month ASC`
      );

      return {
        statusStats,
        categoryStats,
        trendStats,
      };
    } catch (error) {
      logger.error('获取资产看板统计失败:', error);
      throw error;
    }
  },
};

module.exports = methods;
