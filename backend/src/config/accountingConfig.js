/**
 * 会计科目配置
 *
 * 支持两种配置方式：
 * 1. 默认配置（此文件）- 作为后备配置
 * 2. 数据库配置（system_settings表）- 优先级更高，可动态修改
 *
 * 配置优先级：数据库配置 > 环境变量 > 默认配置
 *
 * @author 系统开发团队
 * @version 2.0.0
 * @since 2025-12-13
 */

const { logger } = require('../utils/logger');
const BusinessError = require('../utils/BusinessError');

/**
 * 默认会计科目编码映射
 * 基于中国企业会计准则
 */
const DEFAULT_ACCOUNT_CODES = {
  // ==================== 资产类 ====================
  CASH: process.env.ACCOUNT_CASH || '1001', // 库存现金
  BANK_DEPOSIT: process.env.ACCOUNT_BANK_DEPOSIT || '1002', // 银行存款
  OTHER_MONETARY_ASSETS: process.env.ACCOUNT_OTHER_MONETARY || '1003', // 其他货币资金
  ACCOUNTS_RECEIVABLE: process.env.ACCOUNT_AR || '1122', // 应收账款
  PREPAYMENTS: process.env.ACCOUNT_PREPAYMENTS || '1123', // 预付账款
  OTHER_RECEIVABLES: process.env.ACCOUNT_OTHER_RECEIVABLES || '1221', // 其他经营性应收款
  BAD_DEBT_ALLOWANCE: process.env.ACCOUNT_BAD_DEBT_ALLOWANCE || '1231', // 坏账准备

  // 存货类
  MATERIAL_PURCHASE: process.env.ACCOUNT_MATERIAL_PURCHASE || '1401', // 材料采购
  RAW_MATERIALS: process.env.ACCOUNT_RAW_MATERIALS || '1403', // 原材料
  INVENTORY_GOODS: process.env.ACCOUNT_INVENTORY_GOODS || '1405', // 库存商品
  FINISHED_GOODS: process.env.ACCOUNT_FINISHED_GOODS || '1406', // 产成品
  OUTSOURCED_MATERIALS: process.env.ACCOUNT_OUTSOURCED || '1408', // 委托加工物资

  // 固定资产类
  FIXED_ASSETS: process.env.ACCOUNT_FIXED_ASSETS || '1601', // 固定资产
  ACCUMULATED_DEPRECIATION: process.env.ACCOUNT_DEPRECIATION || '1602', // 累计折旧
  FIXED_ASSET_IMPAIRMENT_ALLOWANCE: process.env.ACCOUNT_FIXED_ASSET_IMPAIRMENT || '1603', // 固定资产减值准备
  CONSTRUCTION_IN_PROGRESS: process.env.ACCOUNT_CIP || '1604', // 在建工程
  FIXED_ASSET_CLEARING: process.env.ACCOUNT_FIXED_ASSET_CLEARING || '1606', // 固定资产清理
  INTANGIBLE_ASSETS: process.env.ACCOUNT_INTANGIBLE_ASSETS || '1701', // 无形资产
  ACCUMULATED_AMORTIZATION: process.env.ACCOUNT_AMORTIZATION || '1702', // 累计摊销

  // ==================== 负债类 ====================
  SHORT_TERM_LOANS: process.env.ACCOUNT_SHORT_TERM_LOANS || '2001', // 短期借款
  ACCOUNTS_PAYABLE: process.env.ACCOUNT_AP || '2202', // 应付账款
  ACCOUNTS_PAYABLE_CNY: process.env.ACCOUNT_AP_CNY || '220202', // 应付账款-人民币
  ACCOUNTS_PAYABLE_USD: process.env.ACCOUNT_AP_USD || '220203', // 应付账款-美元
  ADVANCE_RECEIPTS: process.env.ACCOUNT_ADVANCE_RECEIPTS || '2203', // 预收账款
  EMPLOYEE_PAYABLE: process.env.ACCOUNT_EMPLOYEE_PAYABLE || '2211', // 应付职工薪酬
  EMPLOYEE_WAGES_PAYABLE: process.env.ACCOUNT_EMPLOYEE_WAGES_PAYABLE || '221101', // 应付职工工资
  SOCIAL_INSURANCE_PAYABLE: process.env.ACCOUNT_SOCIAL_INSURANCE_PAYABLE || '221103', // 应付社会保险费
  HOUSING_FUND_PAYABLE: process.env.ACCOUNT_HOUSING_FUND_PAYABLE || '221104', // 应付住房公积金
  TAX_PAYABLE: process.env.ACCOUNT_TAX_PAYABLE || '2221', // 应交税费（总类）
  OTHER_PAYABLES: process.env.ACCOUNT_OTHER_PAYABLES || '2241', // 其他经营性应付款
  EMPLOYEE_DEDUCTION_PAYABLE: process.env.ACCOUNT_EMPLOYEE_DEDUCTION_PAYABLE || '224102', // 其他应付款-个人代扣款
  // 进项/销项必须用明细科目，禁止默认落到 2221 总类（否则辅助核算与税务申报不专业）
  VAT_INPUT_TAX: process.env.ACCOUNT_VAT_INPUT_TAX || '222101001', // 应交增值税-进项税额
  VAT_TRANSFER_OUT_UNPAID: process.env.ACCOUNT_VAT_TRANSFER_OUT_UNPAID || '222101003', // 应交增值税-转出未交增值税
  VAT_OUTPUT_TAX: process.env.ACCOUNT_VAT_OUTPUT_TAX || '222101005', // 应交增值税-销项税额
  VAT_INPUT_TRANSFER_OUT: process.env.ACCOUNT_VAT_INPUT_TRANSFER_OUT || '222101007', // 应交增值税-进项税额转出
  VAT_PAYABLE: process.env.ACCOUNT_VAT_PAYABLE || '222101', // 应交增值税
  VAT_UNPAID: process.env.ACCOUNT_VAT_UNPAID || '222117', // 未交增值税
  CITY_MAINTENANCE_TAX_PAYABLE: process.env.ACCOUNT_CITY_TAX_PAYABLE || '222107', // 应交城市维护建设税
  INDIVIDUAL_INCOME_TAX_PAYABLE: process.env.ACCOUNT_IIT_PAYABLE || '222111', // 代扣代缴个人所得税
  EDUCATION_SURCHARGE_PAYABLE: process.env.ACCOUNT_EDU_SURCHARGE_PAYABLE || '222112', // 应交教育费附加
  LOCAL_EDU_SURCHARGE_PAYABLE: process.env.ACCOUNT_LOCAL_EDU_PAYABLE || '222113', // 应交地方教育费附加
  LONG_TERM_LOANS: process.env.ACCOUNT_LONG_TERM_LOANS || '2501', // 长期借款

  // ==================== 所有者权益类 ====================
  PAID_IN_CAPITAL: process.env.ACCOUNT_CAPITAL || '3001', // 实收资本
  CAPITAL_RESERVE: process.env.ACCOUNT_CAPITAL_RESERVE || '3002', // 资本公积
  SURPLUS_RESERVE: process.env.ACCOUNT_SURPLUS_RESERVE || '3101', // 盈余公积
  CURRENT_YEAR_PROFIT: process.env.ACCOUNT_CURRENT_PROFIT || '3103', // 本年利润
  RETAINED_EARNINGS: process.env.ACCOUNT_RETAINED_EARNINGS || '3104', // 利润分配

  // ==================== 成本类（企业会计准则 5xxx） ====================
  PRODUCTION_COST: process.env.ACCOUNT_PRODUCTION_COST || '5001', // 生产成本
  MANUFACTURING_EXPENSE: process.env.ACCOUNT_MANUFACTURING || '5101', // 制造费用
  SERVICE_COST: process.env.ACCOUNT_SERVICE_COST || '5201', // 劳务成本
  RD_EXPENDITURE: process.env.ACCOUNT_RD_EXPENDITURE || '5301', // 研发支出

  // ==================== 损益-收入类（企业会计准则 6xxx） ====================
  SALES_REVENUE: process.env.ACCOUNT_SALES_REVENUE || '6001', // 主营业务收入
  OTHER_REVENUE: process.env.ACCOUNT_OTHER_REVENUE || '6051', // 其他业务收入
  ASSET_DISPOSAL_GAIN_LOSS: process.env.ACCOUNT_ASSET_DISPOSAL_GAIN_LOSS || '6115', // 资产处置损益
  NON_OPERATING_INCOME: process.env.ACCOUNT_NON_OPERATING_INCOME || '6301', // 营业外收入

  // ==================== 损益-成本费用类（企业会计准则 6xxx） ====================
  SALES_COST: process.env.ACCOUNT_SALES_COST || '6401', // 主营业务成本
  COST_OF_GOODS_SOLD: process.env.ACCOUNT_COGS || '6401', // 销售成本（别名）
  OTHER_COST: process.env.ACCOUNT_OTHER_COST || '6402', // 其他业务成本
  TAX_AND_SURCHARGES: process.env.ACCOUNT_TAX_AND_SURCHARGES || '6403', // 税金及附加
  CITY_MAINTENANCE_TAX_EXPENSE: process.env.ACCOUNT_CITY_TAX_EXP || '640302', // 城市维护建设税
  EDUCATION_SURCHARGE_EXPENSE: process.env.ACCOUNT_EDU_SURCHARGE_EXP || '640306', // 教育费附加
  LOCAL_EDU_SURCHARGE_EXPENSE: process.env.ACCOUNT_LOCAL_EDU_EXP || '640307', // 地方教育费附加
  SALES_EXPENSE: process.env.ACCOUNT_SALES_EXPENSE || '6601', // 销售费用
  ADMIN_EXPENSE: process.env.ACCOUNT_ADMIN_EXPENSE || '6602', // 管理费用
  FINANCE_EXPENSE: process.env.ACCOUNT_FINANCE_EXPENSE || '6603', // 财务费用
  EXCHANGE_GAIN_LOSS: process.env.ACCOUNT_EXCHANGE_GAIN_LOSS || '660304', // 财务费用-汇兑损益
  DEPRECIATION_EXPENSE: process.env.ACCOUNT_DEPRECIATION_EXP || '660209', // 管理费用-折旧费
  ASSET_IMPAIRMENT_LOSS: process.env.ACCOUNT_ASSET_IMPAIRMENT_LOSS || '6701', // 资产减值损失
  CREDIT_IMPAIRMENT_LOSS: process.env.ACCOUNT_CREDIT_IMPAIRMENT_LOSS || '6702', // 信用减值损失
  NON_OPERATING_EXPENSE: process.env.ACCOUNT_NON_OPERATING_EXPENSE || '6711', // 营业外支出
  INCOME_TAX_EXPENSE: process.env.ACCOUNT_INCOME_TAX_EXPENSE || '6801', // 所得税费用

  // ==================== 别名与待处理损溢映射 ====================
  ACCOUNTS_RECEIVABLE_CNY: process.env.ACCOUNT_AR_CNY || '112201', // 应收账款-人民币
  ACCOUNTS_RECEIVABLE_USD: process.env.ACCOUNT_AR_USD || '112202', // 应收账款-美元
  PENDING_PROPERTY_LOSS: process.env.ACCOUNT_PENDING_PROPERTY_LOSS || '190101', // 待处理流动资产损溢
  INVENTORY: process.env.ACCOUNT_INVENTORY || '1405', // 库存（指向库存商品）
  PURCHASE_COST: process.env.ACCOUNT_PURCHASE_COST || '1401', // 采购成本（指向材料采购）
  GR_IR: process.env.ACCOUNT_GR_IR || '220201', // GR/IR 暂估应付（材料入库未开票）
};

DEFAULT_ACCOUNT_CODES.WORK_IN_PROCESS =
  process.env.ACCOUNT_WORK_IN_PROCESS || process.env.ACCOUNT_WIP || '1409';
DEFAULT_ACCOUNT_CODES.WIP =
  process.env.ACCOUNT_WIP || process.env.ACCOUNT_WORK_IN_PROCESS || '1409';

/**
 * 会计科目配置类
 * 支持从数据库动态加载配置
 */
/**
 * 规范化会计科目映射：
 * - 缺键用默认明细科目补齐
 * - VAT_INPUT/OUTPUT/PAYABLE 禁止等于总类 TAX_PAYABLE(2221)；若被配成总类则拒绝并回落默认
 * 不做“静默改写已配置的其他明细码”——仅拒绝非法总类。
 */
function normalizeAccountCodes(codes = {}) {
  const next = { ...DEFAULT_ACCOUNT_CODES, ...codes };
  // 两个历史别名读取同一科目；只有一个别名的旧配置不能被默认值遮住。
  if (codes.WORK_IN_PROCESS && !codes.WIP) next.WIP = codes.WORK_IN_PROCESS;
  if (codes.WIP && !codes.WORK_IN_PROCESS) next.WORK_IN_PROCESS = codes.WIP;
  const taxPayable = next.TAX_PAYABLE || DEFAULT_ACCOUNT_CODES.TAX_PAYABLE;
  const rejectCoarse = (key, fallback) => {
    const v = next[key];
    if (!v || v === taxPayable || v === '2221') {
      next[key] = fallback;
    }
  };
  rejectCoarse('VAT_INPUT_TAX', DEFAULT_ACCOUNT_CODES.VAT_INPUT_TAX);
  rejectCoarse('VAT_OUTPUT_TAX', DEFAULT_ACCOUNT_CODES.VAT_OUTPUT_TAX);
  rejectCoarse('VAT_PAYABLE', DEFAULT_ACCOUNT_CODES.VAT_PAYABLE);
  return next;
}

class AccountingConfig {
  constructor() {
    this.accountCodes = normalizeAccountCodes({ ...DEFAULT_ACCOUNT_CODES });
    this.cache = null;
    this.cacheTime = null;
    this.cacheTTL = 5 * 60 * 1000; // 缓存5分钟
  }

  /**
   * 获取会计科目编码
   * @param {string} key - 科目键名（如 'SALES_COST'）
   * @returns {string} 科目编码
   */
  getAccountCode(key) {
    return this.accountCodes[key] || null;
  }

  /**
   * 获取所有会计科目编码
   * @returns {Object} 所有科目编码映射
   */
  getAllAccountCodes() {
    return { ...this.accountCodes };
  }

  /**
   * 从数据库加载配置（异步）
   * @param {Object} db - 数据库连接池
   */
  async loadFromDatabase(db) {
    try {
      // 检查缓存是否有效
      if (this.cache && this.cacheTime && Date.now() - this.cacheTime < this.cacheTTL) {
        return this.cache;
      }

      const [settings] = await db.pool.execute(
        "SELECT `value` FROM system_settings WHERE `key` = 'accounting.account_codes' LIMIT 1"
      );

      if (settings.length > 0 && settings[0].value) {
        try {
          // 清理可能的控制字符
          let cleanValue = settings[0].value;
          if (typeof cleanValue === 'string') {
            // 移除控制字符（保留换行符和制表符）
            cleanValue = cleanValue.replace(
              // eslint-disable-next-line no-control-regex -- intentionally strips unsafe control characters from persisted JSON.
              new RegExp('[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]', 'g'),
              ''
            );
          }

          const dbConfig = JSON.parse(cleanValue);
          this.accountCodes = normalizeAccountCodes(dbConfig);
          this.cache = this.accountCodes;
          this.cacheTime = Date.now();
        } catch (parseError) {
          logger.warn('解析会计科目配置失败，使用默认配置', {
            error: parseError.message,
          });
          // JSON解析失败时保持默认配置
        }
      }

      return this.accountCodes;
    } catch (error) {
      logger.warn('从数据库加载会计科目配置失败，使用默认配置', {
        error: error.message,
      });
      return this.accountCodes;
    }
  }

  /**
   * 保存配置到数据库
   * @param {Object} db - 数据库连接池
   * @param {Object} config - 配置对象
   */
  async saveToDatabase(db, config) {
    let connection;
    try {
      if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new BusinessError('无效的会计科目配置格式', null, 'VALIDATION_ERROR');
      }
      const changes = {};
      for (const [key, code] of Object.entries(config)) {
        if (
          !/^[A-Z][A-Z0-9_]*$/.test(key) ||
          typeof code !== 'string' ||
          !code.trim() ||
          code.trim().length > 50
        ) {
          throw new BusinessError('会计科目配置必须填写有效的科目编码', null, 'VALIDATION_ERROR');
        }
        changes[key] = code.trim();
      }
      if (changes.WORK_IN_PROCESS && changes.WIP && changes.WORK_IN_PROCESS !== changes.WIP) {
        throw new BusinessError('期末在制品的两项科目配置必须一致', null, 'VALIDATION_ERROR');
      }
      if (changes.WORK_IN_PROCESS || changes.WIP) {
        changes.WORK_IN_PROCESS = changes.WORK_IN_PROCESS || changes.WIP;
        changes.WIP = changes.WORK_IN_PROCESS;
      }
      connection = await db.pool.getConnection();
      await connection.beginTransaction();
      const [settings] = await connection.execute(
        "SELECT `value` FROM system_settings WHERE `key` = 'accounting.account_codes' LIMIT 1 FOR UPDATE"
      );
      let stored = {};
      if (settings[0]?.value) {
        try {
          stored =
            typeof settings[0].value === 'string'
              ? JSON.parse(settings[0].value)
              : settings[0].value;
          if (!stored || typeof stored !== 'object' || Array.isArray(stored))
            throw new Error('invalid object');
        } catch {
          throw new BusinessError(
            '当前会计科目配置无法解析，请联系管理员检查配置',
            null,
            'VALIDATION_ERROR'
          );
        }
      }
      // 写入前规范化：禁止把进项/销项存成总类 2221
      const normalized = normalizeAccountCodes({ ...stored, ...changes });
      if (normalized.WORK_IN_PROCESS !== normalized.WIP) {
        throw new BusinessError(
          '期末在制品的两项科目配置不一致，请重新选择期末在制品科目',
          null,
          'VALIDATION_ERROR'
        );
      }
      const codes = [normalized.PRODUCTION_COST, normalized.WORK_IN_PROCESS];
      const [accounts] = await connection.execute(
        `SELECT a.id, a.account_code, a.is_active,
                (SELECT COUNT(*) FROM gl_accounts child WHERE child.parent_id = a.id) AS child_count
         FROM gl_accounts a WHERE a.account_code IN (?, ?) FOR UPDATE`,
        codes
      );
      const resolved = codes.map((code) =>
        accounts.find(
          (account) => String(account.account_code).toLowerCase() === String(code).toLowerCase()
        )
      );
      if (resolved[0] && resolved[1] && Number(resolved[0].id) === Number(resolved[1].id)) {
        throw new BusinessError(
          '期末在制品科目不能与生产成本科目相同，请在成本设置的总账映射中分别配置',
          { route: '/finance/cost/settings', buttonText: '检查结转科目' },
          'VALIDATION_ERROR'
        );
      }
      if (
        resolved.some(
          (account) =>
            !account || Number(account.is_active) !== 1 || Number(account.child_count) !== 0
        )
      ) {
        throw new BusinessError(
          '生产成本和期末在制品必须选择启用的明细科目',
          null,
          'VALIDATION_ERROR'
        );
      }
      const value = JSON.stringify(normalized);
      await connection.execute(
        `INSERT INTO system_settings (\`key\`, \`value\`, description)
         VALUES ('accounting.account_codes', ?, '会计科目编码映射配置')
         ON DUPLICATE KEY UPDATE \`value\` = ?, updated_at = CURRENT_TIMESTAMP`,
        [value, value]
      );
      await connection.commit();

      this.accountCodes = normalized;
      this.cache = this.accountCodes;
      this.cacheTime = Date.now();

      require('./globalConfig').updateAccountCodes(normalized);

      return true;
    } catch (error) {
      if (connection) await connection.rollback();
      logger.error('保存会计科目配置到数据库失败', {
        error: error.message,
      });
      throw error;
    } finally {
      if (connection) connection.release();
    }
  }

  /**
   * 清除缓存
   */
  clearCache() {
    this.cache = null;
    this.cacheTime = null;
  }
}

// 导出单例实例
const accountingConfig = new AccountingConfig();

module.exports = {
  DEFAULT_ACCOUNT_CODES,
  accountingConfig,
  AccountingConfig,
};
