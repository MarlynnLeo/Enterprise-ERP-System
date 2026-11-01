/**
 * 税务管理路由
 *
 * @module routes/business/finance/taxRoutes
 */

const express = require('express');
const router = express.Router();
const taxController = require('../../../controllers/business/finance/taxController');
const settlementAccountsController = require('../../../controllers/business/finance/settlementAccountsController');
const { authenticateToken } = require('../../../middleware/authEnhanced');
const { requirePermission } = require('../../../middleware/requirePermission');
const { PRICE_UPDATE_PERMISSIONS } = require('../../../utils/desensitizer');
const {
  desensitizeSensitiveResponse,
  requirePriceMutationPermission,
} = require('../../../middleware/priceAccessControl');

router.use(authenticateToken);
router.use(desensitizeSensitiveResponse('view'));
router.use(requirePriceMutationPermission('update'));

router.get(
  '/payment-accounts',
  requirePermission('finance:tax:pay'),
  settlementAccountsController.getTaxPaymentAccounts
);
router.get(
  '/party-options',
  requirePermission(['finance:tax:create', 'finance:tax:update']),
  require('../../../controllers/business/finance/taxPartyOptionsController').getPartyOptions
);

// ==================== 税务发票路由 ====================

/**
 * @route   POST /finance/tax/invoices
 * @desc    创建税务发票
 * @access  Private
 */
router.post(
  '/invoices',
  requirePermission('finance:tax:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  taxController.createTaxInvoice
);
router.get(
  '/red-letter-originals',
  requirePermission('finance:tax:view'),
  require('../../../controllers/business/finance/creditNoteController').redLetterOriginals
);
router.post(
  '/red-letter-invoices',
  requirePermission('finance:tax:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  require('../../../controllers/business/finance/creditNoteController').createRedLetter
);

/**
 * @route   GET /finance/tax/invoices
 * @desc    获取税务发票列表
 * @access  Private
 */
router.get('/invoices', requirePermission('finance:tax:view'), taxController.getTaxInvoices);

/**
 * @route   GET /finance/tax/invoices/:id
 * @desc    获取税务发票详情
 * @access  Private
 */
router.get('/invoices/:id', requirePermission('finance:tax:view'), taxController.getTaxInvoiceById);

/**
 * @route   POST /finance/tax/invoices/:id/certify
 * @desc    认证税务发票
 * @access  Private
 */
router.post(
  '/invoices/:id/certify',
  requirePermission('finance:tax:update'),
  taxController.certifyTaxInvoice
);

/**
 * @route   POST /finance/tax/invoices/:id/deduct
 * @desc    抵扣税务发票
 * @access  Private
 */
router.post(
  '/invoices/:id/deduct',
  requirePermission('finance:tax:update'),
  taxController.deductTaxInvoice
);

/**
 * @route   PUT /finance/tax/invoices/:id/invoice-number
 * @desc    手动更新税务发票号码
 * @access  Private
 */
router.put(
  '/invoices/:id/invoice-number',
  requirePermission('finance:tax:update'),
  taxController.updateTaxInvoiceNumber
);

/**
 * @route   POST /finance/tax/invoices/:id/void
 * @desc    作废税务发票
 * @access  Private
 */
router.post(
  '/invoices/:id/void',
  requirePermission('finance:tax:update'),
  taxController.voidTaxInvoice
);

// ==================== 税务申报路由 ====================

/**
 * @route   POST /finance/tax/returns
 * @desc    创建税务申报
 * @access  Private
 */
router.post(
  '/returns',
  requirePermission('finance:tax:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  taxController.createTaxReturn
);

/**
 * @route   GET /finance/tax/returns
 * @desc    获取税务申报列表
 * @access  Private
 */
router.get('/returns', requirePermission('finance:tax:view'), taxController.getTaxReturns);

/**
 * @route   GET /finance/tax/returns/:id
 * @desc    获取税务申报详情
 * @access  Private
 */
router.get('/returns/:id', requirePermission('finance:tax:view'), taxController.getTaxReturnById);

/**
 * @route   POST /finance/tax/returns/:id/submit
 * @desc    提交税务申报
 * @access  Private
 */
router.post(
  '/returns/:id/submit',
  requirePermission('finance:tax:update'),
  taxController.submitTaxReturn
);
router.post(
  '/returns/:id/reopen',
  requirePermission('finance:tax:update'),
  taxController.reopenTaxReturn
);

/**
 * @route   POST /finance/tax/returns/:id/pay
 * @desc    缴纳税款
 * @access  Private
 */
router.post(
  '/returns/:id/pay',
  requirePermission('finance:tax:pay'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  taxController.payTaxReturn
);

/**
 * @route   POST /finance/tax/returns/:id/void-payment
 * @desc    作废税款缴纳（冲销银行与凭证，回退为已申报）
 * @access  Private
 */
router.post(
  '/returns/:id/void-payment',
  requirePermission('finance:tax:pay'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  taxController.voidTaxReturnPayment
);

/**
 * @route   DELETE /finance/tax/returns/:id
 * @desc    删除税务申报（仅草稿状态）
 * @access  Private
 */
router.delete(
  '/returns/:id',
  requirePermission('finance:tax:delete'),
  taxController.deleteTaxReturn
);

// ==================== 税务发票关联路由 ====================

/**
 * @route   POST /finance/tax/invoices/:id/link
 * @desc    关联税务发票到业务单据
 * @access  Private
 */
router.post(
  '/invoices/:id/link',
  requirePermission('finance:tax:update'),
  taxController.linkTaxInvoice
);

/**
 * @route   POST /finance/tax/invoices/:id/unlink
 * @desc    取消税务发票关联
 * @access  Private
 */
router.post(
  '/invoices/:id/unlink',
  requirePermission('finance:tax:update'),
  taxController.unlinkTaxInvoice
);

/**
 * @route   GET /finance/tax/available-documents
 * @desc    获取可关联的业务单据
 * @access  Private
 */
router.get(
  '/available-documents',
  requirePermission('finance:tax:view'),
  taxController.getAvailableDocuments
);

// ==================== 税务科目配置路由 ====================

/**
 * @route   GET /finance/tax/account-config
 * @desc    获取税务科目配置列表
 * @access  Private
 */
router.get(
  '/account-config',
  requirePermission('finance:tax:view'),
  taxController.getTaxAccountConfigs
);

/**
 * @route   POST /finance/tax/account-config
 * @desc    创建税务科目配置
 * @access  Private
 */
router.post(
  '/account-config',
  requirePermission('finance:tax:create'),
  taxController.createTaxAccountConfig
);

/**
 * @route   PUT /finance/tax/account-config/:id
 * @desc    更新税务科目配置
 * @access  Private
 */
router.put(
  '/account-config/:id',
  requirePermission('finance:tax:update'),
  taxController.updateTaxAccountConfig
);

/**
 * @route   DELETE /finance/tax/account-config/:id
 * @desc    删除税务科目配置
 * @access  Private
 */
router.delete(
  '/account-config/:id',
  requirePermission('finance:tax:delete'),
  taxController.deleteTaxAccountConfig
);

module.exports = router;
