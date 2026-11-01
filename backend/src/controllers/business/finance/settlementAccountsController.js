const { ResponseHandler } = require('../../../utils/responseHandler');
const { parsePagination } = require('../../../utils/safePagination');
const { logger } = require('../../../utils/logger');
const BankAccountModel = require('../../../models/cash/Account');

// 收付款权限只需要选择账户，不应依赖资金管理权限或取得账户余额、联系人资料。
function createSettlementAccountsHandler(label, { currencyCode: requiredCurrency } = {}) {
  return async (req, res) => {
    try {
      const { keyword, currencyCode } = req.query;
      if (keyword !== undefined && typeof keyword !== 'string') {
        return ResponseHandler.validationError(res, '账户搜索条件无效');
      }
      if (
        currencyCode !== undefined &&
        (typeof currencyCode !== 'string' || !['CNY', 'USD'].includes(currencyCode))
      ) {
        return ResponseHandler.validationError(res, '账户币种必须为 CNY 或 USD');
      }
      if (requiredCurrency && currencyCode && currencyCode !== requiredCurrency) {
        return ResponseHandler.validationError(res, '该业务只支持人民币银行账户');
      }
      const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
        maxPageSize: 100,
      });
      if (!Number.isSafeInteger(pagination.offset)) {
        return ResponseHandler.validationError(res, '页码无效');
      }
      const result = await BankAccountModel.getBankAccounts({
        is_active: true,
        page: pagination.page,
        pageSize: pagination.pageSize,
        account_name: keyword?.trim().slice(0, 100) || undefined,
        currency_code: requiredCurrency || currencyCode,
      });
      const accounts = result.accounts.map((account) => ({
        id: account.id,
        accountName: account.account_name,
        accountNumber: account.account_number,
        bankName: account.bank_name,
        currencyCode: account.currency_code || 'CNY',
      }));
      return ResponseHandler.paginated(
        res,
        accounts,
        result.total,
        pagination.page,
        pagination.pageSize
      );
    } catch (error) {
      logger.error(`获取${label}账户失败:`, error);
      return ResponseHandler.error(res, `获取${label}账户失败`, 'SERVER_ERROR', 500, error);
    }
  };
}

module.exports = {
  createSettlementAccountsHandler,
  getExpensePaymentAccounts: createSettlementAccountsHandler('费用付款', { currencyCode: 'CNY' }),
  getTaxPaymentAccounts: createSettlementAccountsHandler('税款缴纳', { currencyCode: 'CNY' }),
  getAssetDisposalAccounts: createSettlementAccountsHandler('资产处置收款', {
    currencyCode: 'CNY',
  }),
};
