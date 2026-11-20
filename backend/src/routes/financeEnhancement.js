/**
 * financeEnhancement.js
 * @description 路由定义文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const express = require('express');
const router = express.Router();
const FinanceEnhancementController = require('../controllers/business/finance/financeEnhancementController');
const { authenticateToken } = require('../middleware/authEnhanced');
const { requirePermission } = require('../middleware/requirePermission');
const { requireInventoryApprovalAccess } = require('../middleware/inventoryApprovalAccess');
const DLQService = require('../services/business/DLQService');
const { ResponseHandler } = require('../utils/responseHandler');
const { PRICE_EXPORT_PERMISSIONS, PRICE_UPDATE_PERMISSIONS } = require('../utils/desensitizer');
const { SUPPLEMENT_REASON_PERMISSIONS } = require('../authorization/lookupPermissions');
const { getRequestActorLabel } = require('../utils/userUtils');

const {
  desensitizeSensitiveResponse,
  requirePriceMutationPermission,
} = require('../middleware/priceAccessControl');

// 应用认证中间件
router.use(authenticateToken);
router.use(desensitizeSensitiveResponse('view'));
router.use(requirePriceMutationPermission('update'));

// 库存过账审核：业务单据只生成冻结快照，正式库存与财务审核在统一事务内完成。
router.get(
  '/inventory-postings',
  requireInventoryApprovalAccess('view'),
  FinanceEnhancementController.listInventoryPostings
);
router.get(
  '/inventory-postings/by-source',
  requireInventoryApprovalAccess('view'),
  FinanceEnhancementController.getInventoryPostingApprovalBySource
);
router.post(
  '/inventory-postings/batch-approve',
  requireInventoryApprovalAccess('approve'),
  requirePermission('finance:inventory:view'),
  FinanceEnhancementController.batchApproveInventoryPostings
);
router.get(
  '/inventory-postings/:id',
  requireInventoryApprovalAccess('view'),
  FinanceEnhancementController.getInventoryPosting
);
router.post(
  '/inventory-postings/:id/approve',
  requireInventoryApprovalAccess('approve'),
  FinanceEnhancementController.approveInventoryPosting
);
router.post(
  '/inventory-postings/:id/reject',
  requireInventoryApprovalAccess('approve'),
  FinanceEnhancementController.rejectInventoryPosting
);
router.post(
  '/inventory-postings/:id/reverse',
  requireInventoryApprovalAccess('reverse'),
  FinanceEnhancementController.reverseInventoryPosting
);

const FINANCE_FAILED_JOB_PREFIXES = [
  'Finance:',
  'FinanceIntegration:',
  'EventBus:INVENTORY_POSTING_APPROVED',
];

// ==================== 自动化集成路由 ====================

// ----- 专业主路径列表 -----

/**
 * @route GET /api/finance/integration/eligible-purchase-receipts
 * @desc 可生成凭证的采购入库单（专业主路径：按入库开应付）
 */
router.get(
  '/integration/eligible-purchase-receipts',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.listEligiblePurchaseReceiptsForVoucher
);

/**
 * @route GET /api/finance/integration/eligible-sales-outbounds
 * @desc 可生成凭证的销售出库单（专业主路径：按出库开应收）
 */
router.get(
  '/integration/eligible-sales-outbounds',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.listEligibleSalesOutboundsForVoucher
);

// ----- 例外列表（订单级，不推荐日常使用） -----

router.get(
  '/integration/eligible-sales-orders',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.listEligibleSalesOrdersForVoucher
);

router.get(
  '/integration/eligible-purchase-orders',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.listEligiblePurchaseOrdersForVoucher
);

/**
 * @route POST /api/finance/integration/batch-preview
 * @desc 批量预览从业务单据生成的凭证草稿（多选 = 多张独立凭证，可改后确认）
 */
router.post(
  '/integration/batch-preview',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.batchPreviewVouchersFromOrders
);

/**
 * @route POST /api/finance/integration/batch-generate
 * @desc 批量从业务单据生成发票+凭证（多选 = 多张独立凭证；可带 overrides）
 */
router.post(
  '/integration/batch-generate',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.batchGenerateVouchersFromOrders
);

// ----- 单条生成：主路径 -----

/**
 * @route POST /api/finance/integration/ap-invoice/:receiptId
 * @desc 从采购入库单生成应付发票 + 凭证（专业主路径）
 */
router.post(
  '/integration/ap-invoice/:receiptId',
  requirePermission('finance:ap:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.generateAPInvoiceFromPurchaseReceipt
);

/**
 * @route POST /api/finance/integration/ap-invoice-from-outsourced-receipt/:receiptId
 * @desc 从委外入库单生成委外加工费应付发票 + 凭证（冲销暂估）
 */
router.post(
  '/integration/ap-invoice-from-outsourced-receipt/:receiptId',
  requirePermission('finance:ap:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.generateAPInvoiceFromOutsourcedReceipt
);

/**
 * @route POST /api/finance/integration/ar-invoice-from-outbound/:outboundId
 * @desc 从销售出库单生成应收发票 + 凭证（专业主路径）
 */
router.post(
  '/integration/ar-invoice-from-outbound/:outboundId',
  requirePermission('finance:ar:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.generateARInvoiceFromSalesOutbound
);

router.post(
  '/integration/ar-credit-note-from-return/:returnId',
  requirePermission('finance:ar:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.generateARCreditNoteFromSalesReturn
);

/** 闭环补齐：销项税 / 销售成本（force） */
router.post(
  '/integration/tax-output/:outboundId',
  requirePermission('finance:tax:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  async (req, res, next) => {
    try {
      const FinanceIntegrationService = require('../services/external/FinanceIntegrationService');
      const db = require('../config/db');
      const [rows] = await db.pool.execute(
        `SELECT so.id, so.outbound_no, so.order_id, so.delivery_date, so.delivery_date AS outbound_date,
                so.status, so.created_by, so.total_amount,
                o.order_no, o.customer_id, c.name AS customer_name
         FROM sales_outbound so
         LEFT JOIN sales_orders o ON so.order_id = o.id AND o.deleted_at IS NULL
         LEFT JOIN customers c ON o.customer_id = c.id
         WHERE so.id = ? AND so.deleted_at IS NULL`,
        [req.params.outboundId]
      );
      if (!rows[0]) {
        return ResponseHandler.error(res, '出库单不存在', 'NOT_FOUND', 404);
      }
      const result = await FinanceIntegrationService.generateOutputTaxInvoiceFromSalesOutbound(
        rows[0],
        req.user?.id,
        { force: true }
      );
      return ResponseHandler.success(res, result, '销项税票生成成功');
    } catch (e) {
      if (
        e.message &&
        (e.message.includes('金额为0') ||
          e.message.includes('税额为0') ||
          e.message.includes('不能生成'))
      ) {
        return ResponseHandler.error(res, e.message, 'VALIDATION_ERROR', 400);
      }
      return next(e);
    }
  }
);
router.post(
  '/integration/cost-entry/:outboundId',
  requirePermission('finance:entries:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  async (req, res, next) => {
    try {
      const FinanceIntegrationService = require('../services/external/FinanceIntegrationService');
      const db = require('../config/db');
      const [rows] = await db.pool.execute(
        `SELECT so.id, so.outbound_no, so.order_id, so.delivery_date, so.delivery_date AS outbound_date,
                so.status, so.created_by, so.total_amount,
                o.order_no, o.customer_id, c.name AS customer_name
         FROM sales_outbound so
         LEFT JOIN sales_orders o ON so.order_id = o.id AND o.deleted_at IS NULL
         LEFT JOIN customers c ON o.customer_id = c.id
         WHERE so.id = ? AND so.deleted_at IS NULL`,
        [req.params.outboundId]
      );
      if (!rows[0]) {
        return ResponseHandler.error(res, '出库单不存在', 'NOT_FOUND', 404);
      }
      const result = await FinanceIntegrationService.generateCostEntryFromSalesOutbound(
        rows[0],
        req.user?.id,
        { force: true }
      );
      return ResponseHandler.success(res, result, '销售成本凭证生成成功');
    } catch (e) {
      if (
        e.message &&
        (e.message.includes('成本为0') ||
          e.message.includes('金额为0') ||
          e.message.includes('不能生成'))
      ) {
        return ResponseHandler.error(res, e.message, 'VALIDATION_ERROR', 400);
      }
      return next(e);
    }
  }
);

// ----- 单条生成：例外（订单级） -----

router.post(
  '/integration/ar-invoice/:salesOrderId',
  requirePermission('finance:ar:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.generateARInvoiceFromSalesOrder
);

router.post(
  '/integration/ap-invoice-from-po/:purchaseOrderId',
  requirePermission('finance:ap:create'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.generateAPInvoiceFromPurchaseOrder
);

// 注意: 审批工作流路由已移除，审批功能统一通过 RBAC 权限按钮控制

// ==================== 三单匹配 / 销售出库业财状态 ====================

router.post(
  '/integration/three-way-match/from-receipt/:receiptId',
  requirePermission('finance:ap:create'),
  FinanceEnhancementController.createThreeWayMatchFromReceipt
);
router.get(
  '/integration/three-way-match',
  requirePermission('finance:ap:view'),
  FinanceEnhancementController.listThreeWayMatches
);
router.get(
  '/integration/three-way-match/:id',
  requirePermission('finance:ap:view'),
  FinanceEnhancementController.getThreeWayMatch
);
router.post(
  '/integration/three-way-match/:id/confirm',
  requirePermission('finance:ap:update'),
  FinanceEnhancementController.confirmThreeWayMatch
);
router.put(
  '/integration/three-way-match/:id/lines',
  requirePermission('finance:ap:update'),
  FinanceEnhancementController.updateThreeWayMatchLines
);
router.post(
  '/integration/three-way-match/:id/cancel',
  requirePermission('finance:ap:update'),
  FinanceEnhancementController.cancelThreeWayMatch
);

router.get(
  '/integration/document-status/sales-outbound/:outboundId',
  requirePermission(['finance:ar:view', 'sales:outbound:view']),
  FinanceEnhancementController.getSalesOutboundFinanceStatus
);

router.get(
  '/cash/bank-reconciliation-balance-sheet',
  requirePermission('finance:cash:reconcile'),
  FinanceEnhancementController.getBankReconciliationBalanceSheet
);

// ==================== 期末处理路由 ====================

/**
 * @route GET /api/finance/period/status/:periodId
 * @desc 获取期间结账状态
 * @access Private
 */
router.get(
  '/period/status/:periodId',
  requirePermission('finance:periodEnd:view'),
  FinanceEnhancementController.getPeriodClosingStatus
);

/**
 * @route GET /api/finance/period/year-end-status/:year
 * @desc 获取年度结转状态
 * @access Private
 */
router.get(
  '/period/year-end-status/:year',
  requirePermission('finance:periodEnd:view'),
  FinanceEnhancementController.getYearEndStatus
);

/**
 * @route POST /api/finance/period/year-end-transfer
 * @desc 年度结转
 * @access Private
 */
router.post(
  '/period/year-end-transfer',
  requirePermission('finance:periodEnd:execute'),
  FinanceEnhancementController.yearEndTransfer
);

/**
 * @route POST /api/finance/period/year-end-reverse
 * @desc 反年度结转
 * @access Private
 */
router.post(
  '/period/year-end-reverse',
  requirePermission('finance:periodEnd:execute'),
  FinanceEnhancementController.reverseYearEndTransfer
);

// 外资及制造业月末专项自动化向导（调汇 / 增值税及附加税计提 / 坏账准备计提）
router.get(
  '/period/month-end-wizards/:periodId',
  requirePermission(['finance:closing:view', 'finance:periodEnd:view']),
  FinanceEnhancementController.getMonthEndWizardsStatus
);

router.post(
  '/period/fx-revaluation/preview',
  requirePermission(['finance:closing:view', 'finance:periodEnd:view']),
  FinanceEnhancementController.previewFxRevaluation
);

router.post(
  '/period/fx-revaluation/execute',
  requirePermission(['finance:closing:execute', 'finance:periodEnd:execute']),
  FinanceEnhancementController.executeFxRevaluation
);

router.post(
  '/period/fx-revaluation/reverse',
  requirePermission(['finance:closing:execute', 'finance:periodEnd:execute']),
  FinanceEnhancementController.reverseFxRevaluation
);

router.post(
  '/period/vat-surcharges/preview',
  requirePermission(['finance:closing:view', 'finance:periodEnd:view']),
  FinanceEnhancementController.previewVatSurcharges
);

router.post(
  '/period/vat-surcharges/execute',
  requirePermission(['finance:closing:execute', 'finance:periodEnd:execute']),
  FinanceEnhancementController.executeVatSurcharges
);

router.post(
  '/period/vat-surcharges/reverse',
  requirePermission(['finance:closing:execute', 'finance:periodEnd:execute']),
  FinanceEnhancementController.reverseVatSurcharges
);

router.post(
  '/period/bad-debt/preview',
  requirePermission(['finance:closing:view', 'finance:periodEnd:view']),
  FinanceEnhancementController.previewBadDebtProvision
);

router.post(
  '/period/bad-debt/execute',
  requirePermission(['finance:closing:execute', 'finance:periodEnd:execute']),
  FinanceEnhancementController.executeBadDebtProvision
);

router.post(
  '/period/bad-debt/reverse',
  requirePermission(['finance:closing:execute', 'finance:periodEnd:execute']),
  FinanceEnhancementController.reverseBadDebtProvision
);

/**
 * @route GET /api/finance/automation/history
 * @desc 获取自动化任务执行历史
 * @access Private
 */
router.get(
  '/automation/history',
  requirePermission('finance:automation:view'),
  FinanceEnhancementController.getAutomationHistory
);

router.get(
  '/automation/failed-jobs',
  requirePermission('finance:automation:view'),
  async (req, res) => {
    try {
      const { status = 'pending', page = 1, pageSize = 20 } = req.query;
      const result = await DLQService.listFailedJobs({
        status,
        page,
        pageSize,
        taskNamePrefixes: FINANCE_FAILED_JOB_PREFIXES,
      });
      return ResponseHandler.paginated(
        res,
        result.list,
        result.total,
        result.page,
        result.pageSize,
        '获取财务自动化失败任务成功'
      );
    } catch (error) {
      return ResponseHandler.error(res, '获取财务自动化失败任务失败', 'SERVER_ERROR', 500, error);
    }
  }
);

router.post(
  '/automation/failed-jobs/retry',
  requirePermission('finance:automation:execute'),
  async (req, res) => {
    try {
      const limit = req.body?.limit || req.query?.limit || 20;
      const result = await DLQService.retryPendingJobs({
        limit,
        taskNamePrefixes: FINANCE_FAILED_JOB_PREFIXES,
      });
      return ResponseHandler.success(res, result, '财务自动化失败任务重试已执行');
    } catch (error) {
      return ResponseHandler.error(res, '重试财务自动化失败任务失败', 'SERVER_ERROR', 500, error);
    }
  }
);

router.put(
  '/automation/failed-jobs/:id/resolve',
  requirePermission('finance:automation:execute'),
  async (req, res) => {
    try {
      const { id } = req.params;
      const operator = getRequestActorLabel(req);
      const resolved = await DLQService.markResolved(id, operator, {
        taskNamePrefixes: FINANCE_FAILED_JOB_PREFIXES,
      });
      if (!resolved) {
        return ResponseHandler.error(res, '财务失败任务不存在', 'NOT_FOUND', 404);
      }
      return ResponseHandler.success(res, { id: Number(id) }, '财务自动化失败任务已标记为已处理');
    } catch (error) {
      if (error.statusCode === 409) {
        return ResponseHandler.error(res, error.message, 'CONFLICT', 409, error);
      }
      return ResponseHandler.error(res, '标记财务自动化失败任务失败', 'SERVER_ERROR', 500, error);
    }
  }
);

// ==================== 成本核算路由 ====================

const costController = require('../controllers/business/finance/costController');
const overheadAllocationController = require('../controllers/business/finance/overheadAllocationController');

/**
 * @route GET /api/finance/cost/statistics
 * @desc 获取成本统计数据
 * @access Private
 */
router.get(
  '/cost/statistics',
  requirePermission('finance:cost:view'),
  costController.getCostStatistics
);

/**
 * @route GET /api/finance/cost/trend
 * @desc 获取成本趋势数据
 * @access Private
 */
router.get('/cost/trend', requirePermission('finance:cost:view'), costController.getCostTrend);

/**
 * @route GET /api/finance/cost/composition
 * @desc 获取成本构成数据
 * @access Private
 */
router.get(
  '/cost/composition',
  requirePermission('finance:cost:view'),
  costController.getCostComposition
);

/**
 * @route GET /api/finance/cost/standard-list
 * @desc 获取标准成本列表
 * @access Private
 */
router.get(
  '/cost/standard-list',
  requirePermission('finance:cost:view'),
  costController.getStandardCostList
);

/**
 * @route GET /api/finance/cost/standard/:productId
 * @desc 计算标准成本
 * @access Private
 */
router.get(
  '/cost/standard/:productId',
  requirePermission('finance:cost:view'),
  costController.getStandardCost
);
router.post(
  '/cost/standard/:productId/calculate',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.calculateAndSaveStandardCost
);

/**
 * @route GET /api/finance/cost/settings
 * @desc 获取成本设置
 * @access Private
 */
router.get(
  '/cost/settings',
  requirePermission('finance:cost:view'),
  costController.getCostSettings
);

/**
 * @route POST /api/finance/cost/settings
 * @desc 保存成本设置
 * @access Private
 */
router.post(
  '/cost/settings',
  requirePermission('finance:cost:update'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.saveCostSettings
);

/**
 * @route GET /api/finance/cost/supplement-reasons
 * @desc 获取补料原因配置
 * @access Private
 */
router.get(
  '/cost/supplement-reasons',
  requirePermission(SUPPLEMENT_REASON_PERMISSIONS),
  costController.getSupplementReasons
);

/**
 * @route POST /api/finance/cost/supplement-reasons
 * @desc 保存补料原因配置
 * @access Private
 */
router.post(
  '/cost/supplement-reasons',
  requirePermission('finance:cost:create'),
  costController.saveSupplementReason
);
router.put(
  '/cost/supplement-reasons/:id',
  requirePermission('finance:cost:update'),
  costController.saveSupplementReason
);

/**
 * @route DELETE /api/finance/cost/supplement-reasons/:id
 * @desc 删除补料原因配置
 * @access Private
 */
router.delete(
  '/cost/supplement-reasons/:id',
  requirePermission('finance:cost:delete'),
  costController.deleteSupplementReason
);

// ==================== GL Integration 路由 ====================

router.get(
  '/cost/closing-accounts',
  requirePermission('finance:cost:view'),
  costController.getClosingAccounts
);
router.put(
  '/cost/closing-accounts',
  requirePermission('finance:cost:update'),
  costController.saveClosingAccounts
);

/**
 * @route GET /api/finance/cost/gl-accounts
 * @desc 获取总账科目列表
 * @access Private
 */
router.get(
  '/cost/gl-accounts',
  requirePermission('finance:cost:view'),
  costController.getGLAccounts
);

/**
 * @route GET /api/finance/cost/gl-mappings
 * @desc 获取科目映射配置
 * @access Private
 */
router.get(
  '/cost/gl-mappings',
  requirePermission('finance:cost:view'),
  costController.getGLMappings
);

/**
 * @route POST /api/finance/cost/gl-mapping
 * @desc 保存科目映射
 * @access Private
 */
router.post(
  '/cost/gl-mapping',
  requirePermission('finance:cost:update'),
  costController.saveGLMapping
);

// ==========================================
// 制造费用分摊配置
// ==========================================
/**
 * @route GET /api/finance/cost/overhead-allocation
 * @route POST /api/finance/cost/overhead-allocation
 * @route PUT /api/finance/cost/overhead-allocation/:id
 * @route DELETE /api/finance/cost/overhead-allocation/:id
 * @route GET /api/finance/cost/overhead-allocation/bases
 */
router.get(
  '/cost/overhead-allocation',
  requirePermission('finance:cost:view'),
  overheadAllocationController.getConfigs
);
router.post(
  '/cost/overhead-allocation',
  requirePermission('finance:cost:create'),
  overheadAllocationController.createConfig
);
router.put(
  '/cost/overhead-allocation/:id',
  requirePermission('finance:cost:update'),
  overheadAllocationController.updateConfig
);
router.delete(
  '/cost/overhead-allocation/:id',
  requirePermission('finance:cost:delete'),
  overheadAllocationController.deleteConfig
);
router.get(
  '/cost/overhead-allocation/bases',
  requirePermission('finance:cost:view'),
  overheadAllocationController.getAllocationBases
);

// ==================== 物料标准成本管理 ====================
router.get(
  '/cost/material-standard-costs',
  requirePermission('finance:cost:view'),
  costController.getMaterialStandardCosts
);
router.post(
  '/cost/material-standard-costs/freeze',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.freezeMaterialStandardCosts
);
router.put(
  '/cost/material-standard-costs/:id',
  requirePermission('finance:cost:update'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.updateMaterialStandardCost
);

// ==================== 成本版本管理系统 (Standard Cost Versions - V2) ====================
const standardCostVersionController = require('../controllers/business/finance/standardCostVersionController');
router.get(
  '/cost-versions',
  requirePermission('finance:cost:view'),
  standardCostVersionController.getVersions
);
router.post(
  '/cost-versions',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  standardCostVersionController.createVersion
);
router.put(
  '/cost-versions/:id/submit',
  requirePermission('finance:cost:update'),
  standardCostVersionController.submitVersion
);
router.put(
  '/cost-versions/:id/approve',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  standardCostVersionController.approveVersion
);
router.post(
  '/cost-versions/:id/generate',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  standardCostVersionController.generateCostsFromPurchase
);

// ==================== 成本中心路由 — 已统一到 costCenterRoutes.js ====================
// 完整 CRUD + 报表由 /api/finance/cost-centers 路由负责

// ==================== 费率历史路由 ====================

router.get(
  '/cost/settings-history',
  requirePermission('finance:cost:view'),
  costController.getCostSettingsHistory
);
router.get(
  '/cost/settings-by-date',
  requirePermission('finance:cost:view'),
  costController.getCostSettingsByDate
);

// ==================== 批量成本计算路由 ====================

router.post(
  '/cost/batch-calculate',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.batchCalculateStandardCost
);

// ==================== 成本冻结路由 ====================

router.post(
  '/cost/freeze/:productId',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.freezeCost
);
router.post(
  '/cost/unfreeze/:productId',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.unfreezeCost
);
router.post(
  '/cost/freeze-period',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.freezePeriodCosts
);

// ==================== 实际成本路由 ====================

router.get(
  '/cost/actual',
  requirePermission('finance:cost:view'),
  costController.getActualCostList
);
router.get(
  '/cost/actual/:taskId',
  requirePermission('finance:cost:view'),
  costController.getActualCostDetail
);

// ==================== 成本差异路由 ====================

router.get(
  '/cost/variance',
  requirePermission('finance:cost:view'),
  costController.getCostVarianceList
);
router.get(
  '/cost/variance/:taskId',
  requirePermission('finance:cost:view'),
  costController.getCostVarianceDetail
);

// WIP（在制品）成本报告
router.get('/cost/wip-report', requirePermission('finance:cost:view'), costController.getWIPReport);

// 委外在途成本报告
router.get(
  '/cost/outsourced-wip',
  requirePermission('finance:cost:view'),
  costController.getOutsourcedWIPReport
);

// ==================== 成本预警路由 ====================

router.get('/cost/alerts', requirePermission('finance:cost:view'), costController.getCostAlerts);
router.get(
  '/cost/alert-settings',
  requirePermission('finance:cost:view'),
  costController.getCostAlertSettings
);
router.post(
  '/cost/alert-settings',
  requirePermission('finance:cost:update'),
  costController.saveCostAlertSettings
);

// ==================== 年度成本对比路由 ====================

router.get(
  '/cost/yearly-comparison',
  requirePermission('finance:cost:view'),
  costController.getYearlyCostComparison
);

// ==================== 成本报表导出路由 ====================

router.get(
  '/cost/closing/status',
  requirePermission('finance:cost:view'),
  costController.getClosingStatus
);
router.post(
  '/cost/closing/:periodId/execute',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  costController.executeClosingWorkbench
);

router.get(
  '/cost/export/ledger',
  requirePermission('finance:cost:export'),
  requirePermission(PRICE_EXPORT_PERMISSIONS),
  costController.exportCostLedger
);
router.get(
  '/cost/export/variance',
  requirePermission('finance:cost:export'),
  requirePermission(PRICE_EXPORT_PERMISSIONS),
  costController.exportCostVariance
);

// 注：原有的 /cost/actual/:productionOrderId 和 /cost/variance/:productionOrderId
// 路由已整合到上面的新API中

/**
 * @route POST /api/finance/cost/recalculate-inventory
 * @desc 重新计算库存成本
 * @access Private
 */
router.post(
  '/cost/recalculate-inventory',
  requirePermission('finance:cost:execute'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FinanceEnhancementController.recalculateInventoryCost
);

// ==================== 高级报表路由 ====================

/**
 * @route GET /api/finance/reports/ratio-analysis
 * @desc 财务比率分析
 * @access Private
 */
router.get(
  '/reports/ratio-analysis',
  requirePermission('finance:reports:view'),
  FinanceEnhancementController.generateFinancialRatioAnalysis
);

/**
 * @route GET /api/finance/reports/trend-analysis
 * @desc 趋势分析
 * @access Private
 */
router.get(
  '/reports/trend-analysis',
  requirePermission('finance:reports:view'),
  FinanceEnhancementController.generateTrendAnalysis
);

/**
 * @route GET /api/finance/reports/dashboard
 * @desc 财务仪表板数据
 * @access Private
 */
router.get(
  '/reports/dashboard',
  requirePermission('finance:reports:view'),
  FinanceEnhancementController.getDashboardData
);

// ==================== 系统初始化路由 ====================

/**
 * @route POST /api/finance/system/initialize
 * @desc 初始化财务增强功能相关表
 * @access Private (仅超级管理员)
 */
router.post(
  '/system/initialize',
  requirePermission('system:initialize'),
  FinanceEnhancementController.initializeSystem
);

module.exports = router;
