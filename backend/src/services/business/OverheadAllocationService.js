/**
 * OverheadAllocationService.js
 * 制造费用分摊服务
 * 提供多分摊基础的制造费用计算
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const BusinessError = require('../../utils/BusinessError');
const { softDelete } = require('../../utils/softDelete');
const { currentDateString, toLocalDateString } = require('../../utils/dateUtils');
const Precision = require('../../utils/precision');

class OverheadAllocationService {
  // 分摊基础枚举
  static ALLOCATION_BASE = {
    LABOR_COST: 'labor_cost', // 人工成本比例
    LABOR_HOURS: 'labor_hours', // 工时费率
    MACHINE_HOURS: 'machine_hours', // 机时费率
    QUANTITY: 'quantity', // 产量费率
    MATERIAL_COST: 'material_cost', // 材料成本比例
  };

  /**
   * 获取所有分摊配置
   * @param {Object} filters - 筛选条件
   * @returns {Promise<Array>} 配置列表
   */
  static async getConfigs(filters = {}) {
    try {
      let sql = `
                SELECT
                    oac.*,
                    cc.name as cost_center_name,
                    m.code as product_code,
                    m.name as product_name
                FROM overhead_allocation_config oac
                LEFT JOIN cost_centers cc ON oac.cost_center_id = cc.id
                LEFT JOIN materials m ON oac.product_id = m.id
                WHERE oac.deleted_at IS NULL
            `;
      const params = [];

      if (filters.isActive !== undefined) {
        sql += ' AND oac.is_active = ?';
        params.push(filters.isActive ? 1 : 0);
      }
      if (filters.costCenterId) {
        sql += ' AND (oac.cost_center_id = ? OR oac.cost_center_id IS NULL)';
        params.push(filters.costCenterId);
      }
      if (filters.allocationBase) {
        sql += ' AND oac.allocation_base = ?';
        params.push(filters.allocationBase);
      }
      if (filters.productId) {
        sql += ' AND oac.product_id = ?';
        params.push(filters.productId);
      }
      if (filters.isGlobal !== undefined) {
        if (filters.isGlobal) {
          sql += ' AND oac.product_id IS NULL AND oac.product_category IS NULL';
        } else {
          sql += ' AND (oac.product_id IS NOT NULL OR oac.product_category IS NOT NULL)';
        }
      }

      sql += ' ORDER BY oac.priority DESC, oac.effective_date DESC';

      const [rows] = await db.pool.execute(sql, params);
      return rows;
    } catch (error) {
      logger.error('[OverheadAllocation] 获取分摊配置失败:', error);
      throw error;
    }
  }

  /**
   * 创建分摊配置
   * @param {Object} data - 配置数据
   * @returns {Promise<Object>} 创建结果
   */
  static async createConfig(data) {
    try {
      const [result] = await db.pool.execute(
        `
                INSERT INTO overhead_allocation_config
                (name, allocation_base, rate, cost_center_id, product_id, product_category, effective_date, expiry_date, priority, is_active)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
        [
          data.name,
          data.allocation_base || 'labor_cost',
          data.rate,
          data.cost_center_id || null,
          data.product_id || null,
          data.product_category || null,
          data.effective_date,
          data.expiry_date || null,
          data.priority || 0,
          data.is_active !== false ? 1 : 0,
        ]
      );

      logger.info(`[OverheadAllocation] 创建分摊配置成功: ${data.name}`);
      return { id: result.insertId, ...data };
    } catch (error) {
      logger.error('[OverheadAllocation] 创建分摊配置失败:', error);
      throw error;
    }
  }

  /**
   * 更新分摊配置
   * @param {number} id - 配置ID
   * @param {Object} data - 更新数据
   * @returns {Promise<Object>} 更新结果
   */
  static async updateConfig(id, data) {
    try {
      const fields = [];
      const params = [];

      const allowedFields = [
        'name',
        'allocation_base',
        'rate',
        'cost_center_id',
        'product_id',
        'product_category',
        'effective_date',
        'expiry_date',
        'priority',
        'is_active',
      ];

      for (const field of allowedFields) {
        if (data[field] !== undefined) {
          fields.push(`${field} = ?`);
          params.push(field === 'is_active' ? (data[field] ? 1 : 0) : data[field]);
        }
      }

      if (fields.length === 0) {
        return { affected: 0 };
      }

      params.push(id);
      const [result] = await db.pool.execute(
        `UPDATE overhead_allocation_config SET ${fields.join(', ')} WHERE id = ?`,
        params
      );

      logger.info(`[OverheadAllocation] 更新分摊配置 ${id} 成功`);
      return { affected: result.affectedRows };
    } catch (error) {
      logger.error('[OverheadAllocation] 更新分摊配置失败:', error);
      throw error;
    }
  }

  /**
   * 删除分摊配置
   * @param {number} id - 配置ID
   * @returns {Promise<Object>} 删除结果
   */
  static async deleteConfig(id) {
    try {
      // ✅ 软删除替代硬删除
      const affected = await softDelete(db.pool, 'overhead_allocation_config', 'id', id);
      logger.info(`[OverheadAllocation] 删除分摊配置 ${id} 成功`);
      return { affected };
    } catch (error) {
      logger.error('[OverheadAllocation] 删除分摊配置失败:', error);
      throw error;
    }
  }

  /**
   * 一次性加载指定生效日期下所有有效制造费用分摊规则（供批量计算消除 N+1 查询）
   */
  static async loadActiveConfigsForDate(date = null, executor = db.pool) {
    const calcDate = toLocalDateString(date || currentDateString());
    const [configs] = await executor.execute(
      `SELECT id, name, allocation_base, rate, cost_center_id, product_id, product_category, effective_date, expiry_date, priority, is_active
         FROM overhead_allocation_config
        WHERE is_active = 1
          AND deleted_at IS NULL
          AND effective_date <= ?
          AND (expiry_date IS NULL OR expiry_date >= ?)
        ORDER BY priority DESC, effective_date DESC`,
      [calcDate, calcDate]
    );
    return configs || [];
  }

  /**
   * 从已预加载规则集中按精确优先级选择并计算制造费用（零 SQL 查询）
   */
  static calculateOverheadFromConfigs(configs, params = {}) {
    const candidates = [];
    for (let idx = 0; idx < (configs || []).length; idx++) {
      const cfg = configs[idx];
      const costCenterOk = params.costCenterId
        ? cfg.cost_center_id == null || Number(cfg.cost_center_id) === Number(params.costCenterId)
        : cfg.cost_center_id == null;
      const productIdOk = params.productId
        ? cfg.product_id == null || Number(cfg.product_id) === Number(params.productId)
        : cfg.product_id == null;
      const productCategoryOk = params.productCategory
        ? cfg.product_category == null || cfg.product_category === params.productCategory
        : cfg.product_category == null;
      if (costCenterOk && productIdOk && productCategoryOk) {
        candidates.push({ cfg, idx });
      }
    }

    if (candidates.length === 0) {
      throw new BusinessError(
        '系统未找到适用于当前条件（成本中心、产品大类）的制造费用分摊配置',
        { route: '/finance/cost/settings', buttonText: '配置分摊费率' }
      );
    }

    candidates.sort((a, b) => {
      const pDiff = (a.cfg.product_id == null ? 1 : 0) - (b.cfg.product_id == null ? 1 : 0);
      if (pDiff !== 0) return pDiff;
      const cDiff =
        (a.cfg.product_category == null ? 1 : 0) - (b.cfg.product_category == null ? 1 : 0);
      if (cDiff !== 0) return cDiff;
      const prioDiff = Number(b.cfg.priority || 0) - Number(a.cfg.priority || 0);
      if (prioDiff !== 0) return prioDiff;
      const ccDiff =
        (a.cfg.cost_center_id == null ? 1 : 0) - (b.cfg.cost_center_id == null ? 1 : 0);
      if (ccDiff !== 0) return ccDiff;
      return a.idx - b.idx;
    });

    return OverheadAllocationService.applyAllocationConfig(candidates[0].cfg, params);
  }

  static applyAllocationConfig(config, params = {}) {
    const rawRate = parseFloat(config.rate);
    if (!Number.isFinite(rawRate) || rawRate < 0) {
      throw new BusinessError(`制造费用分摊配置费率无效: ${config.rate}`, {
        route: '/finance/cost/settings',
        buttonText: '检查分摊费率',
      });
    }
    const normalizeRatioRate = (rateValue) =>
      rateValue > 1 ? Precision.div(rateValue, 100) : rateValue;
    let effectiveRate = rawRate;
    let overhead;

    switch (config.allocation_base) {
      case 'labor_cost':
        effectiveRate = normalizeRatioRate(rawRate);
        overhead = Precision.mul(params.laborCost || 0, effectiveRate);
        break;
      case 'labor_hours':
        overhead = Precision.mul(params.laborHours || 0, rawRate);
        break;
      case 'machine_hours':
        overhead = Precision.mul(params.machineHours || 0, rawRate);
        break;
      case 'quantity':
        overhead = Precision.mul(params.quantity || 0, rawRate);
        break;
      case 'material_cost':
        effectiveRate = normalizeRatioRate(rawRate);
        overhead = Precision.mul(params.materialCost || 0, effectiveRate);
        break;
      default:
        throw new BusinessError(`遇到未受支持的费用分摊计算基准: ${config.allocation_base}`, {
          route: '/finance/cost/settings',
          buttonText: '修改基准设定',
        });
    }

    return {
      overhead: Precision.round2(overhead),
      allocation_base: config.allocation_base,
      rate: rawRate,
      effective_rate: effectiveRate,
      config_id: config.id,
      config_name: config.name,
    };
  }

  /**
   * 计算制造费用（多分摊基础）
   * @param {Object} params - 计算参数
   * @param {number} params.costCenterId - 成本中心ID
   * @param {number} params.laborCost - 人工成本
   * @param {number} params.laborHours - 人工工时
   * @param {number} params.machineHours - 机器工时
   * @param {number} params.quantity - 产量
   * @param {number} params.materialCost - 材料成本
   * @param {string} params.productCategory - 产品类别
   * @param {Date} params.date - 计算日期
   * @returns {Promise<Object>} 计算结果
   */
  static async calculateOverhead(params) {
    try {
      const calcDate = toLocalDateString(params.date || currentDateString());

      // 1. 查找适用的分摊配置（按优先级排序）
      let sql = `
                SELECT id, name, allocation_base, rate, cost_center_id, product_id, product_category, effective_date, expiry_date, priority, is_active, created_at, updated_at, deleted_at FROM overhead_allocation_config
                WHERE is_active = 1
                  AND deleted_at IS NULL
                  AND effective_date <= ?
                  AND (expiry_date IS NULL OR expiry_date >= ?)
            `;
      const sqlParams = [calcDate, calcDate];

      // 成本中心筛选
      if (params.costCenterId) {
        sql += ' AND (cost_center_id = ? OR cost_center_id IS NULL)';
        sqlParams.push(params.costCenterId);
      } else {
        sql += ' AND cost_center_id IS NULL';
      }

      // 产品ID精确筛选（最高优先级）
      if (params.productId) {
        sql += ' AND (product_id = ? OR product_id IS NULL)';
        sqlParams.push(params.productId);
      } else {
        sql += ' AND product_id IS NULL';
      }

      // 产品类别筛选
      if (params.productCategory) {
        sql += ' AND (product_category = ? OR product_category IS NULL)';
        sqlParams.push(params.productCategory);
      } else {
        sql += ' AND product_category IS NULL';
      }

      // 优先级排序：product_id 精确匹配 > product_category 匹配 > 全局默认
      sql +=
        ' ORDER BY ISNULL(product_id) ASC, ISNULL(product_category) ASC, priority DESC, ISNULL(cost_center_id) ASC LIMIT 1';

      const [configs] = await db.pool.execute(sql, sqlParams);

      if (configs.length === 0) {
        // SSOT 强校验：没有分摊规则时拒绝计算，绝不能通过妥协参数虚构成本
        throw new BusinessError(
          '系统未找到适用于当前条件（成本中心、产品大类）的制造费用分摊配置',
          { route: '/finance/cost/settings', buttonText: '配置分摊费率' }
        );
      }

      const calculated = OverheadAllocationService.applyAllocationConfig(configs[0], params);

      logger.info(
        `[OverheadAllocation] 计算制造费用: base=${calculated.allocation_base}, rate=${calculated.rate}, effectiveRate=${calculated.effective_rate}, result=${calculated.overhead}`
      );

      return calculated;
    } catch (error) {
      logger.error('[OverheadAllocation] 计算制造费用失败:', error);
      throw error;
    }
  }

  /**
   * 获取分摊基础选项（用于下拉框）
   */
  static getAllocationBaseOptions() {
    return [
      { value: 'labor_cost', label: '人工成本比例', unit: '%' },
      { value: 'labor_hours', label: '工时费率', unit: '元/小时' },
      { value: 'machine_hours', label: '机时费率', unit: '元/小时' },
      { value: 'quantity', label: '产量费率', unit: '元/件' },
      { value: 'material_cost', label: '材料成本比例', unit: '%' },
    ];
  }
}

module.exports = OverheadAllocationService;
