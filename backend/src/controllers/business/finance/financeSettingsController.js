/**
 * 财务设置控制器
 * 用于管理财务模块的系统配置
 */

const {
  financeConfig,
  DEFAULT_FINANCE_CONFIG,
  mergeGlDocumentTypes,
} = require('../../../config/financeConfig');
const { ResponseHandler } = require('../../../utils/responseHandler');
const db = require('../../../config/db');
const { logger } = require('../../../utils/logger');
const financeCache = require('../../../utils/finance/financeCache');

/**
 * 获取财务配置
 */
function pickBusinessOptions(config = {}) {
  return {
    tax: {
      vatRateOptions: config.tax?.vatRateOptions || [],
      defaultVATRate: config.tax?.defaultVATRate ?? 0.13,
      returnTypes: config.tax?.returnTypes || [],
      returnStatuses: config.tax?.returnStatuses || [],
      invoiceTypes: config.tax?.invoiceTypes || [],
      invoiceStatuses: config.tax?.invoiceStatuses || [],
      incomeTaxRate: config.tax?.incomeTaxRate ?? 0.25,
      additionalTaxRate: config.tax?.additionalTaxRate ?? 0.12,
    },
    currency: {
      symbol: config.currency?.symbol || '¥',
    },
    invoice: {
      paymentTermOptions: config.invoice?.paymentTermOptions || [],
      defaultPaymentTermDays: config.invoice?.defaultPaymentTermDays || 30,
      pagination: config.invoice?.pagination || {},
    },
    bank: {
      transactionTypes: config.bank?.transactionTypes || [],
      paymentMethods: config.bank?.paymentMethods || [],
      transactionCategories: {
        income: config.bank?.transactionCategories?.income || [],
        expense: config.bank?.transactionCategories?.expense || [],
        transfer: config.bank?.transactionCategories?.transfer || [],
      },
    },
    gl: {
      documentTypes:
        typeof mergeGlDocumentTypes === 'function'
          ? mergeGlDocumentTypes(config.gl?.documentTypes)
          : Array.from(
              new Set([
                ...(DEFAULT_FINANCE_CONFIG.gl?.documentTypes || []),
                ...(config.gl?.documentTypes || []),
              ])
            ),
      entryStatuses: config.gl?.entryStatuses || [],
    },
  };
}

const getSettings = async (req, res) => {
  try {
    // 从数据库加载最新配置
    await financeConfig.loadFromDatabase(db);
    const config = financeConfig.getAll();

    ResponseHandler.success(res, config, '获取财务配置成功');
  } catch (error) {
    logger.error('获取财务配置失败:', error);
    ResponseHandler.error(res, '获取财务配置失败', 'SERVER_ERROR', 500, error);
  }
};

const getBusinessOptions = async (req, res) => {
  try {
    const data = await financeCache.getOrSet(
      financeCache.KEYS.SETTINGS_OPTIONS,
      async () => {
        await financeConfig.loadFromDatabase(db);
        return pickBusinessOptions(financeConfig.getAll());
      },
      financeCache.TTL.SETTINGS_OPTIONS
    );
    ResponseHandler.success(res, data, '获取业务财务选项成功');
  } catch (error) {
    logger.error('获取业务财务选项失败:', error);
    ResponseHandler.error(res, '获取业务财务选项失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 更新财务配置
 */
const updateSettings = async (req, res) => {
  try {
    const newConfig = req.body;

    // 验证配置
    if (!newConfig || typeof newConfig !== 'object') {
      return ResponseHandler.error(res, '无效的配置数据', 'VALIDATION_ERROR', 400);
    }

    // 加载现有配置
    await financeConfig.loadFromDatabase(db);

    // 合并配置
    const mergedConfig = financeConfig.deepMerge(financeConfig.getAll(), newConfig);

    // 保存到数据库
    await financeConfig.saveToDatabase(db, mergedConfig);

    // 重新加载配置
    financeConfig.clearCache();
    await financeConfig.loadFromDatabase(db);
    await financeCache.invalidateSettings();

    ResponseHandler.success(res, financeConfig.getAll(), '财务配置已更新');
  } catch (error) {
    logger.error('更新财务配置失败:', error);
    ResponseHandler.error(res, '更新财务配置失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取默认配置
 */
const getDefaultSettings = async (req, res) => {
  try {
    ResponseHandler.success(res, DEFAULT_FINANCE_CONFIG, '获取默认配置成功');
  } catch (error) {
    logger.error('获取默认配置失败:', error);
    ResponseHandler.error(res, '获取默认配置失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 重置为默认配置
 */
const resetSettings = async (req, res) => {
  try {
    // 清除数据库中的配置
    await db.pool.execute("DELETE FROM system_settings WHERE `key` = 'finance.config'");

    // 清除缓存
    financeConfig.clearCache();
    await financeCache.invalidateSettings();

    ResponseHandler.success(res, DEFAULT_FINANCE_CONFIG, '已重置为默认配置');
  } catch (error) {
    logger.error('重置配置失败:', error);
    ResponseHandler.error(res, '重置配置失败', 'SERVER_ERROR', 500, error);
  }
};

module.exports = {
  getSettings,
  getBusinessOptions,
  updateSettings,
  getDefaultSettings,
  resetSettings,
};
