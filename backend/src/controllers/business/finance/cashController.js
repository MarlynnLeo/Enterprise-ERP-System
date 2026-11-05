/**
 * Cash reporting and the existing cash controller entry points.
 */
const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { safeParseId } = require('../../../utils/safeParseId');
const BusinessError = require('../../../utils/BusinessError');
const { normalizeDateInput } = require('../../../models/finance/helpers');
const CashReportsModel = require('../../../models/cash/Reports');
const bankAccountCtrl = require('./cash/bankAccountController');
const bankTransactionCtrl = require('./cash/bankTransactionController');
const reconciliationCtrl = require('./cash/reconciliationController');
const cashTransactionCtrl = require('./cash/cashTransactionController');
const { normalizeBankTransactionTypeFilter, sendCashBusinessError } = require('./cash/helpers');

module.exports = {
  getCashFlowStatistics: async (req, res) => {
    try {
      const filters = {};
      for (const field of ['startDate', 'endDate']) {
        if (req.query[field] !== undefined && req.query[field] !== '') {
          filters[field] = normalizeDateInput(req.query[field], field);
        }
      }
      const accountId = req.query.accountId;
      if (accountId !== undefined && accountId !== '' && accountId !== 'null') {
        filters.accountId = safeParseId(accountId, 'accountId');
      }
      if (req.query.transactionType !== undefined) {
        if (typeof req.query.transactionType !== 'string') {
          throw new BusinessError('交易类型筛选必须为字符串', null, 'VALIDATION_ERROR');
        }
        filters.transactionType = normalizeBankTransactionTypeFilter(req.query.transactionType);
      }

      const stats = await CashReportsModel.getTransactionStatistics(filters);
      return ResponseHandler.success(res, stats, '操作成功');
    } catch (error) {
      logger.error('获取现金流统计失败:', error);
      return sendCashBusinessError(res, error, '获取现金流统计失败');
    }
  },
  ...bankAccountCtrl,
  ...bankTransactionCtrl,
  ...reconciliationCtrl,
  ...cashTransactionCtrl,
};
