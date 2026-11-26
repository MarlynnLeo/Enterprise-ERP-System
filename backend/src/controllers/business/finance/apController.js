/**
 * apController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { summarizeCurrencyGroups } = require('../../../services/finance/partyCurrencySummary');
const { createSettlementAccountsHandler } = require('./settlementAccountsController');

const apModel = require('../../../models/ap');
const db = require('../../../config/db');
const BankAccountModel = require('../../../models/cash/Account');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const { safeParseId } = require('../../../utils/safeParseId');
const BusinessError = require('../../../utils/BusinessError');
const { parsePagination } = require('../../../utils/safePagination');
const CodeGeneratorService = require('../../../services/business/CodeGeneratorService');
const {
  addDaysToDateString,
  currentDateString,
  toLocalDateString,
} = require('../../../utils/dateUtils');
const financeCache = require('../../../utils/finance/financeCache');
const {
  INVOICE_STATUS,
  BANK_BACKED_PAYMENT_METHODS,
} = require('../../../constants/financeConstants');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const PaymentApprovalService = require('../../../services/finance/PaymentApprovalService');
const {
  parseSettlementLine,
  normalizeSettlementPaymentMethod,
} = require('../../../utils/finance/settlementMath');
const {
  fromInvoiceApi,
  toInvoiceApi,
  fromInvoiceListQuery,
  toPaymentApi,
  fromPaymentListQuery,
} = require('../../../utils/finance/invoiceFieldMap');

const isPaymentBusinessError = (error) =>
  /不存在|已经|状态|无法|不能|期间|科目|余额|原因|positive integer|作废|冲销/.test(
    error.message || ''
  );

const hasInvalidMaterial = (items) =>
  Array.isArray(items) &&
  items.some((item) => {
    const materialId = item?.materialId ?? item?.material_id;
    return !Number.isSafeInteger(Number(materialId)) || Number(materialId) <= 0;
  });

/**
 * 应付账款控制器
 */
const apController = {
  /**
   * 生成应付账款发票编号
   */
  generateInvoiceNumber: async (req, res) => {
    try {
      // 统一走编码规则引擎，保证并发安全
      const invoiceNumber = await CodeGeneratorService.nextCode('ap_invoice');
      return ResponseHandler.success(res, { invoiceNumber }, '生成发票编号成功');
    } catch (error) {
      logger.error('生成发票编号失败:', error);
      return ResponseHandler.error(
        res,
        error.message || '生成发票编号失败',
        'SERVER_ERROR',
        500,
        error
      );
    }
  },

  /**
   * 获取应付账款发票列表
   */
  getInvoices: async (req, res) => {
    try {
      const page = req.query.page ?? 1;
      const limit = req.query.limit ?? req.query.pageSize ?? 20;

      // 参数验证
      const numPage = parseInt(page, 10);
      const numLimit = parseInt(limit, 10);

      if (numPage < 1 || numLimit < 1 || numLimit > 100) {
        return ResponseHandler.validationError(res, '无效的分页参数', [
          { field: 'page', message: '页码必须大于0' },
          { field: 'limit', message: '每页记录数必须在1-100之间' },
        ]);
      }

      // HTTP query(camel) → 模型 filters(snake)
      const filters = fromInvoiceListQuery(req.query, 'ap');

      // 统一对象访问入口（当前不按创建人/部门裁剪）
      filters.scopeClause = await ScopeGuard.applyListScope(req, 'ap_invoice', {
        tableAlias: 'a',
        ownerAlias: 'ap_invoice_owner_scope',
      });

      // 调用模型方法获取数据
      const result = await apModel.getInvoices(filters, numPage, numLimit);

      // 返回标准化的分页响应
      ResponseHandler.paginated(
        res,
        result.data,
        result.total,
        result.page,
        result.pageSize,
        '获取应付账款发票列表成功'
      );
    } catch (error) {
      logger.error('获取应付账款发票失败:', error);
      ResponseHandler.error(res, '获取应付账款发票失败', 'AP_INVOICE_QUERY_ERROR', 500, error);
    }
  },

  /**
   * 获取单个应付账款发票
   */
  getInvoiceById: async (req, res) => {
    try {
      // [B-1] 参数类型校验
      const invoiceId = safeParseId(req.params.id);
      if (isNaN(invoiceId)) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_invoice',
          invoiceId,
          '无权访问该应付发票'
        ))
      ) {
        return;
      }
      const invoice = await apModel.getInvoiceById(invoiceId);

      if (!invoice) {
        return ResponseHandler.error(res, '未找到指定的发票', 'NOT_FOUND', 404);
      }

      try {
        invoice.payments = (await apModel.getInvoicePayments(invoiceId)) || [];
      } catch (fetchErr) {
        logger.warn('获取应付发票付款记录失败:', fetchErr);
        invoice.payments = invoice.payments || [];
      }

      return ResponseHandler.success(res, invoice, '获取发票成功');
    } catch (error) {
      logger.error('获取应付账款发票失败:', error);
      return ResponseHandler.error(res, '获取应付账款发票失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取发票用于编辑
   */
  getInvoiceForEdit: async (req, res) => {
    try {
      // [B-1] 参数类型校验
      const invoiceId = safeParseId(req.params.id);
      if (isNaN(invoiceId)) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_invoice',
          invoiceId,
          '无权访问该应付发票'
        ))
      ) {
        return;
      }
      const invoice = await apModel.getInvoiceById(invoiceId);

      if (!invoice) {
        return ResponseHandler.error(res, '未找到指定的发票', 'NOT_FOUND', 404);
      }

      // 模型已输出 camel 契约；金额已是 number
      return ResponseHandler.success(res, invoice, '获取发票编辑数据成功');
    } catch (error) {
      logger.error('获取发票编辑数据失败:', error);
      return ResponseHandler.error(res, '获取发票编辑数据失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建应付账款发票
   */
  createInvoice: async (req, res) => {
    try {
      if (hasInvalidMaterial(req.body.items)) {
        return ResponseHandler.error(
          res,
          '每条发票明细都必须选择有效物料',
          'VALIDATION_ERROR',
          400
        );
      }
      // HTTP camel → 模型 snake（唯一入参边界）
      const formattedData = {
        ...fromInvoiceApi(req.body, 'ap'),
        status: INVOICE_STATUS.DRAFT,
        ...ScopeGuard.stampOwner(req, 'ap_invoice'),
      };

      if (
        !formattedData.invoice_number ||
        !formattedData.supplier_id ||
        !formattedData.invoice_date ||
        !formattedData.due_date
      ) {
        return ResponseHandler.error(
          res,
          '缺少必要的发票信息（发票编号、供应商、发票日期、到期日）',
          'VALIDATION_ERROR',
          400
        );
      }

      const hasItems = Array.isArray(formattedData.items) && formattedData.items.length > 0;
      const total = Number(formattedData.total_amount);
      if (!hasItems && (!Number.isFinite(total) || total <= 0)) {
        return ResponseHandler.error(res, '发票金额必须大于0', 'VALIDATION_ERROR', 400);
      }

      const invoiceId = await apModel.createInvoice(formattedData);
      await financeCache.invalidateAging('ap');
      return ResponseHandler.success(res, { id: invoiceId }, '发票创建成功', 201);
    } catch (error) {
      logger.error('创建应付账款发票失败:', error);
      if (error.code === 'VALIDATION_ERROR') {
        return ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
      }
      return ResponseHandler.error(res, '创建应付账款发票失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 更新应付账款发票状态
   */
  updateInvoiceStatus: async (req, res) => {
    try {
      // [B-1] 参数类型校验
      const invoiceId = safeParseId(req.params.id);
      if (isNaN(invoiceId)) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }
      const { status } = req.body;

      if (!status) {
        return ResponseHandler.error(res, '缺少状态参数', 'VALIDATION_ERROR', 400);
      }

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_invoice',
          invoiceId,
          '无权变更该应付发票状态'
        ))
      ) {
        return;
      }

      const manualStatuses = [INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.CANCELLED];
      if (!manualStatuses.includes(status)) {
        return ResponseHandler.error(
          res,
          '只能手工确认或取消草稿发票；部分付款、已付款、已逾期状态由付款和逾期检查自动维护',
          'VALIDATION_ERROR',
          400
        );
      }

      const updated = await apModel.updateInvoiceStatus(invoiceId, status, {
        approver_id: getAuthenticatedUserId(req),
        updated_by: getAuthenticatedUserId(req),
      });

      if (!updated) {
        return ResponseHandler.error(res, '发票不存在或状态更新失败', 'NOT_FOUND', 404);
      }

      await financeCache.invalidateAging('ap');
      return ResponseHandler.success(res, { id: invoiceId, status }, '发票状态更新成功');
    } catch (error) {
      logger.error('更新应付账款发票状态失败:', error);
      return ResponseHandler.error(
        res,
        error.message || '更新应付账款发票状态失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  },

  /**
   * 更新应付账款发票
   */
  updateInvoice: async (req, res) => {
    try {
      const invoiceId = safeParseId(req.params.id);
      const invoiceData = req.body;
      if (!invoiceId) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_invoice',
          invoiceId,
          '无权修改该应付发票'
        ))
      ) {
        return;
      }

      // 检查发票是否存在
      const existingInvoice = await apModel.getInvoiceById(invoiceId);
      if (!existingInvoice) {
        return ResponseHandler.error(res, '未找到指定的发票', 'NOT_FOUND', 404);
      }

      if (existingInvoice.status !== INVOICE_STATUS.DRAFT) {
        // 非草稿只允许备注/供应商发票号（camel 契约）
        const financialFields = [
          'totalAmount',
          'amountExcludingTax',
          'taxAmount',
          'taxRate',
          'invoiceNumber',
          'supplierId',
          'invoiceDate',
          'dueDate',
          'currencyCode',
          'exchangeRate',
          'items',
        ];
        const hasFinancialField = financialFields.some((field) => invoiceData[field] !== undefined);
        if (hasFinancialField) {
          return ResponseHandler.error(
            res,
            `${existingInvoice.status}的发票已进入财务闭环，只能修改备注/供应商发票号`,
            'VALIDATION_ERROR',
            400
          );
        }

        const success = await apModel.updateInvoice({
          id: invoiceId,
          supplier_invoice_number: invoiceData.supplierInvoiceNumber ?? null,
          notes: invoiceData.notes,
          updated_by: getAuthenticatedUserId(req),
        });

        if (success) {
          await financeCache.invalidateAging('ap');
          return ResponseHandler.success(res, { id: invoiceId }, '发票非财务信息更新成功');
        }
        return ResponseHandler.error(res, '发票更新失败', 'SERVER_ERROR', 500);
      }

      if (hasInvalidMaterial(invoiceData.items)) {
        return ResponseHandler.error(
          res,
          '每条发票明细都必须选择有效物料',
          'VALIDATION_ERROR',
          400
        );
      }
      const formattedData = {
        ...fromInvoiceApi(invoiceData, 'ap'),
        id: invoiceId,
        created_by: undefined,
        updated_by: getAuthenticatedUserId(req),
      };
      const total = Number(formattedData.total_amount);
      const hasItems = Array.isArray(formattedData.items) && formattedData.items.length > 0;
      if (!hasItems && (!Number.isFinite(total) || total <= 0)) {
        return ResponseHandler.error(res, '发票金额必须大于0', 'VALIDATION_ERROR', 400);
      }

      const success = await apModel.updateInvoice(formattedData);

      if (success) {
        await financeCache.invalidateAging('ap');
        return ResponseHandler.success(res, { id: invoiceId }, '发票更新成功');
      } else {
        return ResponseHandler.error(res, '发票更新失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('更新应付账款发票失败:', error);
      return ResponseHandler.error(
        res,
        error.message || '更新应付账款发票失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  },

  /**
   * 获取付款记录列表
   */
  getPayments: async (req, res) => {
    try {
      const pagination = parsePagination(req.query.page, req.query.limit ?? req.query.pageSize, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });

      // HTTP query(camel) → 模型 filters(snake)
      const filters = fromPaymentListQuery(req.query);
      filters.scopeClause = await ScopeGuard.applyListScope(req, 'ap_payment', {
        tableAlias: 'p',
        ownerAlias: 'ap_payment_owner_scope',
      });

      const result = await apModel.getPayments(filters, pagination.page, pagination.pageSize);
      const mappedData = (result.payments || []).map((payment) => toPaymentApi(payment));

      return ResponseHandler.paginated(
        res,
        mappedData,
        result.pagination.total,
        result.pagination.page,
        result.pagination.pageSize,
        '获取付款记录成功'
      );
    } catch (error) {
      logger.error('获取付款记录失败:', error);
      return ResponseHandler.error(res, '获取付款记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个付款记录
   */
  getPaymentById: async (req, res) => {
    try {
      // [B-1] 参数类型校验
      const paymentId = safeParseId(req.params.id);
      if (isNaN(paymentId)) {
        return ResponseHandler.error(res, '无效的付款记录ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_payment',
          paymentId,
          '无权访问该付款记录'
        ))
      ) {
        return;
      }
      const payment = await apModel.getPaymentById(paymentId);

      if (!payment) {
        return ResponseHandler.error(res, '未找到指定的付款记录', 'NOT_FOUND', 404);
      }

      // 出参统一 camel（toPaymentApi）
      const formattedPayment = toPaymentApi(payment);

      return ResponseHandler.success(res, formattedPayment, '获取付款记录成功');
    } catch (error) {
      return ResponseHandler.error(res, '获取付款记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建付款记录
   * 付款记录引用应付账款发票，但不直接在应付账款模块中处理付款
   */
  createPayment: async (req, res) => {
    let settlementRequest = null;
    try {
      const paymentData = req.body;

      // 确保有引用的发票ID
      if (!paymentData.invoiceId) {
        return ResponseHandler.error(
          res,
          '付款记录必须关联一个应付账款发票',
          'VALIDATION_ERROR',
          400
        );
      }

      const line = parseSettlementLine({
        amount: paymentData.amount,
        discountAmount: paymentData.discountAmount,
      });
      const discountAmount = line.discountAmount;

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_invoice',
          paymentData.invoiceId,
          '无权对该应付发票付款'
        ))
      ) {
        return;
      }

      // 查询发票信息，确保发票存在并获取供应商ID和金额信息
      settlementRequest = await require('../../../services/finance/SettlementRequestService').begin(
        req,
        'ap',
        line
      );
      if (settlementRequest?.replay) {
        await settlementRequest.commit();
        return ResponseHandler.success(
          res,
          settlementRequest.replay,
          '该付款请求已处理，返回原记录'
        );
      }
      const invoice = await apModel.getInvoiceById(paymentData.invoiceId);

      if (!invoice) {
        return ResponseHandler.error(res, '发票不存在或已被删除', 'NOT_FOUND', 404);
      }

      if (
        ![INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.PARTIAL_PAID, INVOICE_STATUS.OVERDUE].includes(
          invoice.status
        )
      ) {
        return ResponseHandler.error(
          res,
          `发票当前状态为"${invoice.status}"，必须先确认后才能付款`,
          'VALIDATION_ERROR',
          400
        );
      }

      // 检查付款核销金额（实付+折扣）是否超过未付余额 (精度修复: 分/整数比对)
      const settlementCents = line.settlementCents;
      // 发票已由 toInvoiceApi 出 camel
      const invoiceBalance = parseFloat(invoice.balanceAmount ?? 0);
      const invoiceBalanceCents = Math.round(invoiceBalance * 100);
      if (settlementCents > invoiceBalanceCents) {
        return ResponseHandler.error(
          res,
          `付款核销金额 ${settlementCents / 100}（含折扣）超过发票未付余额 ${invoiceBalance}`,
          'VALIDATION_ERROR',
          400
        );
      }

      const paymentMethod = normalizeSettlementPaymentMethod(
        paymentData.paymentMethod || '银行转账'
      );

      if (BANK_BACKED_PAYMENT_METHODS.has(paymentMethod) && !paymentData.bankAccountId) {
        return ResponseHandler.error(
          res,
          `${paymentMethod}必须选择付款账户`,
          'VALIDATION_ERROR',
          400
        );
      }

      if (paymentData.bankAccountId) {
        const bankAccount = await BankAccountModel.getBankAccountById(paymentData.bankAccountId);
        if (!bankAccount) {
          return ResponseHandler.error(res, '付款账户不存在', 'VALIDATION_ERROR', 400);
        }
        if (!bankAccount.is_active) {
          return ResponseHandler.error(
            res,
            `银行账户 "${bankAccount.account_name}" 已被冻结，无法用于付款`,
            'VALIDATION_ERROR',
            400
          );
        }
      }

      // 构建完整的付款数据结构
      const completePaymentData = {
        payment_number:
          paymentData.paymentNumber || (await CodeGeneratorService.nextCode('ap_payment')),
        supplier_id: invoice.supplierId,
        supplier_name: invoice.supplierName,
        payment_date: paymentData.paymentDate || currentDateString(),
        total_amount: line.cashAmount,
        currency_code: paymentData.currencyCode ?? invoice.currencyCode,
        exchange_rate: paymentData.exchangeRate,
        payment_method: paymentMethod,
        reference_number: paymentData.referenceNumber || null,
        bank_account_id: paymentData.bankAccountId || null,
        notes: paymentData.notes || '',
        approval_id: paymentData.approvalId || null,
        approval_no: paymentData.approvalNo || null,
        ...ScopeGuard.stampOwner(req, 'ap_payment'),
        ...(settlementRequest?.fields || {}),
      };

      // 构建付款明细项数组
      const paymentItems = [
        {
          invoice_id: paymentData.invoiceId,
          amount: line.cashAmount,
          discount_amount: discountAmount,
        },
      ];

      // 调用模型方法创建付款记录；模型在同一事务中维护发票、资金流水和会计凭证
      const paymentId = settlementRequest
        ? await apModel.createPayment(
            completePaymentData,
            paymentItems,
            settlementRequest.connection
          )
        : await apModel.createPayment(completePaymentData, paymentItems);
      if (settlementRequest) await settlementRequest.commit();
      await financeCache.invalidateAging('ap');

      ResponseHandler.success(
        res,
        {
          id: paymentId,
          message: '付款记录创建成功，已自动生成会计凭证',
          details: {
            invoice: invoice.invoiceNumber,
            supplier: invoice.supplierName,
            amount: paymentData.amount,
            paymentDate: completePaymentData.payment_date,
            paymentNumber: completePaymentData.payment_number,
          },
        },
        '创建成功',
        201
      );
    } catch (error) {
      logger.error('创建付款记录失败:', error);
      let responseError = error;
      if (settlementRequest && error.code === 'ER_DUP_ENTRY') {
        try {
          const replay = await settlementRequest.resolveDuplicate(error);
          if (replay) return ResponseHandler.success(res, replay, '该付款请求已处理，返回原记录');
        } catch (conflict) {
          responseError = conflict;
        }
      }
      if (settlementRequest) {
        const failedRequest = settlementRequest;
        settlementRequest = null;
        try {
          await failedRequest.close();
        } catch (uncertain) {
          responseError = uncertain;
        }
      }
      return ResponseHandler.error(
        res,
        responseError.message || '创建付款记录失败',
        ['IDEMPOTENCY_CONFLICT', 'SETTLEMENT_RESULT_UNKNOWN'].includes(responseError.code)
          ? responseError.code
          : 'VALIDATION_ERROR',
        responseError.statusCode || 400,
        responseError
      );
    } finally {
      if (settlementRequest) await settlementRequest.close();
    }
  },

  createPaymentApproval: async (req, res) => {
    try {
      const actorId = getAuthenticatedUserId(req);
      const result = await PaymentApprovalService.create(req.body || {}, actorId, null, req);
      return ResponseHandler.success(res, result, '付款审批申请已创建', 201);
    } catch (error) {
      return BusinessError.handleError(res, error, '创建付款审批申请失败', ResponseHandler);
    }
  },

  approvePaymentApproval: async (req, res) => {
    try {
      const result = await PaymentApprovalService.approve(
        safeParseId(req.params.id),
        getAuthenticatedUserId(req),
        req.body?.remark || '',
        req
      );
      await financeCache.invalidateAging('ap');
      return ResponseHandler.success(res, result, '付款审批已通过');
    } catch (error) {
      return BusinessError.handleError(res, error, '付款审批失败', ResponseHandler);
    }
  },

  rejectPaymentApproval: async (req, res) => {
    try {
      const result = await PaymentApprovalService.reject(
        safeParseId(req.params.id),
        getAuthenticatedUserId(req),
        req.body?.remark || '',
        req
      );
      return ResponseHandler.success(res, result, '付款审批已驳回');
    } catch (error) {
      return BusinessError.handleError(res, error, '驳回付款审批失败', ResponseHandler);
    }
  },

  getPaymentApprovals: async (req, res) => {
    try {
      const scopeClause = await ScopeGuard.applyListScope(req, 'ap_payment_approval', {
        tableAlias: 'a',
        ownerAlias: 'payment_approval_owner_scope',
      });
      const invoiceScopeClause = await ScopeGuard.applyListScope(req, 'ap_invoice', {
        tableAlias: 'i',
        ownerAlias: 'payment_approval_invoice_scope',
      });
      const pagination = parsePagination(req.query.page, req.query.pageSize || req.query.limit);
      const result = await PaymentApprovalService.list(
        { ...req.query, ...pagination },
        {
          scopeClause,
          invoiceScopeClause,
          request: req,
        }
      );
      return ResponseHandler.paginated(
        res,
        result.list,
        result.total,
        result.page,
        result.pageSize,
        '获取付款审批成功',
        { context: result.context }
      );
    } catch (error) {
      return BusinessError.handleError(res, error, '获取付款审批失败', ResponseHandler);
    }
  },

  getPaymentApprovalById: async (req, res) => {
    try {
      const id = safeParseId(req.params.id, '付款审批ID');
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ap_payment_approval',
          id,
          '无权访问该付款审批'
        ))
      )
        return;
      const scopeClause = await ScopeGuard.applyListScope(req, 'ap_payment_approval', {
        tableAlias: 'a',
        ownerAlias: 'payment_approval_owner_scope',
      });
      const invoiceScopeClause = await ScopeGuard.applyListScope(req, 'ap_invoice', {
        tableAlias: 'i',
        ownerAlias: 'payment_approval_invoice_scope',
      });
      const result = await PaymentApprovalService.getById(id, { scopeClause, invoiceScopeClause });
      if (!result) return ResponseHandler.notFound(res, '付款审批记录不存在');
      return ResponseHandler.success(res, result, '获取付款审批详情成功');
    } catch (error) {
      return BusinessError.handleError(res, error, '获取付款审批详情失败', ResponseHandler);
    }
  },

  /**
   * 作废付款记录
   */
  voidPayment: async (req, res) => {
    try {
      const paymentId = safeParseId(req.params.id, '付款记录ID');
      const { void_reason } = mapKeysToSnake(req.body || {});

      if (typeof void_reason !== 'string' || void_reason.trim() === '') {
        return ResponseHandler.error(res, '请填写作废原因', 'VALIDATION_ERROR', 400);
      }

      const userId = getAuthenticatedUserId(req);

      // 调用模型方法作废付款记录
      await apModel.voidPayment(paymentId, {
        voided_by: userId,
        void_reason: void_reason.trim(),
      });
      await financeCache.invalidateAging('ap');

      return ResponseHandler.success(res, null, '付款记录已成功作废');
    } catch (error) {
      logger.error('作废付款记录失败:', error);
      if (BusinessError.is(error)) {
        return BusinessError.handleError(res, error, '作废付款记录失败', ResponseHandler);
      }
      const businessError = isPaymentBusinessError(error);
      return ResponseHandler.error(
        res,
        error.message || '作废付款记录失败',
        businessError ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
        businessError ? 400 : 500,
        error
      );
    }
  },

  /**
   * 应付结算看板（数量 + 金额 + 明细）
   */
  getSettlementDashboard: async (req, res) => {
    try {
      const data = await apModel.getSettlementDashboard({
        startDate: req.query.startDate || req.query.start_date,
        endDate: req.query.endDate || req.query.end_date,
        supplierName: req.query.supplierName || req.query.supplier_name,
        settlementKey: req.query.settlementKey || req.query.settlement_key || 'open',
        limit: req.query.limit || req.query.pageSize || 50,
      });
      return ResponseHandler.success(res, data, '获取应付结算看板成功');
    } catch (error) {
      logger.error('获取应付结算看板失败:', error);
      return ResponseHandler.error(res, '获取应付结算看板失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取供应商应付款
   */
  getSupplierPayables: async (req, res) => {
    try {
      const { supplierName, status } = req.query;
      const formattedData = await apModel.getSupplierPayablesSummary({ supplierName, status });
      return ResponseHandler.success(
        res,
        {
          data: formattedData,
          total: formattedData.length,
        },
        '获取供应商应付款成功'
      );
    } catch (error) {
      logger.error('获取供应商应付款失败:', error);
      return ResponseHandler.error(res, '获取供应商应付款失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个供应商应付款
   */
  getSupplierPayablesById: async (req, res) => {
    try {
      const supplierId = req.params.id;

      // 从数据库获取指定供应商的应付款详情
      const connection = await db.pool.getConnection();

      try {
        // 获取供应商信息和应付款汇总
        const [supplierData] = await connection.execute(
          `
          SELECT
            s.id AS supplierId,
            s.name AS supplierName,
            s.contact_person AS contactPerson,
            s.contact_phone AS contactPhone,
            s.email,
            UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currencyCode,
            COUNT(i.id) AS invoiceCount,
            COALESCE(SUM(i.total_amount), 0) AS totalAmount,
            COALESCE(SUM(i.paid_amount), 0) AS paidAmount,
            COALESCE(SUM(i.balance_amount), 0) AS balance
          FROM suppliers s
          LEFT JOIN ap_invoices i ON s.id = i.supplier_id
            AND i.status IN ('已确认', '部分付款', '已逾期')
          WHERE s.id = ?
          GROUP BY s.id, s.name, s.contact_person, s.contact_phone, s.email, currencyCode
        `,
          [supplierId]
        );

        if (supplierData.length === 0) {
          return ResponseHandler.error(res, '供应商不存在', 'NOT_FOUND', 404);
        }

        // 获取该供应商的所有未付清发票
        const [invoices] = await connection.execute(
          `
          SELECT
            id,
            invoice_number AS invoiceNumber,
            invoice_date AS invoiceDate,
            due_date AS dueDate,
            total_amount AS totalAmount,
            paid_amount AS paidAmount,
            balance_amount AS balance,
            UPPER(COALESCE(NULLIF(TRIM(currency_code), ''), 'CNY')) AS currencyCode,
            exchange_rate AS exchangeRate,
            status,
            DATEDIFF(CURDATE(), due_date) AS overdueDays
          FROM ap_invoices
          WHERE supplier_id = ? AND balance_amount > 0
            AND status IN ('已确认', '部分付款', '已逾期')
          ORDER BY due_date ASC
        `,
          [supplierId]
        );

        // 格式化数据
        const result = {
          supplierId: supplierData[0].supplierId,
          supplierName: supplierData[0].supplierName,
          contactPerson: supplierData[0].contactPerson,
          contactPhone: supplierData[0].contactPhone,
          email: supplierData[0].email,
          ...summarizeCurrencyGroups(supplierData),
          invoices: invoices.map((inv) => ({
            id: inv.id,
            invoiceNumber: inv.invoiceNumber,
            invoiceDate: inv.invoiceDate,
            dueDate: inv.dueDate,
            totalAmount: parseFloat(inv.totalAmount || 0),
            paidAmount: parseFloat(inv.paidAmount || 0),
            balance: parseFloat(inv.balance || 0),
            currencyCode: inv.currencyCode,
            exchangeRate: inv.exchangeRate == null ? null : Number(inv.exchangeRate),
            amountBasis: 'original',
            status: inv.status,
            overdueDays: parseInt(inv.overdueDays || 0),
            isOverdue: parseInt(inv.overdueDays || 0) > 0,
          })),
        };

        return ResponseHandler.success(res, result, '获取供应商应付款详情成功');
      } finally {
        connection.release();
      }
    } catch (error) {
      logger.error('获取供应商应付款失败:', error);
      return ResponseHandler.error(res, '获取供应商应付款失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取应付账款账龄分析
   */
  getPayablesAging: async (req, res) => {
    try {
      const { reportDate, supplierName, supplierType } = req.query;
      const today = currentDateString();
      const defaultAsOf =
        !reportDate && req.dataYear?.endDate && req.dataYear.endDate < today
          ? req.dataYear.endDate
          : today;
      const asOf = toLocalDateString(reportDate || defaultAsOf);
      const nextAsOf = addDaysToDateString(asOf, 1);
      const hasPaging =
        req.query.page !== undefined ||
        req.query.pageSize !== undefined ||
        req.query.limit !== undefined;
      const cacheKey = financeCache.buildAgingKey('ap', {
        asOf,
        supplierName,
        supplierType,
        dataYear: financeCache.getRequestDataYear(req),
      });

      const payload = await financeCache.getOrSet(
        cacheKey,
        async () => {
          const connection = await db.pool.getConnection();

          try {
            let whereClause = '';
            const params = [asOf, asOf, asOf, asOf, asOf, asOf, nextAsOf, asOf, nextAsOf, asOf];

            if (supplierType) {
              if (String(supplierType).trim() !== '供应商') {
                whereClause += ' AND 1 = 0';
              }
            }
            if (supplierName) {
              whereClause += ' AND s.name LIKE ?';
              params.push(`%${supplierName}%`);
            }

            const buildAgingSql = (useSettlementHistory) => `
          SELECT
            s.id AS supplierId,
            s.name AS supplierName,
            '供应商' AS supplierType,
            COUNT(DISTINCT inv.currency_code) AS currencyCount,
            MAX(inv.currency_code) AS singleCurrencyCode,
            COALESCE(SUM(inv.base_balance), 0) AS totalAmount,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) <= 0 THEN inv.base_balance
              ELSE 0
            END), 0) AS currentAmount,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) BETWEEN 1 AND 30 THEN inv.base_balance
              ELSE 0
            END), 0) AS within30Days,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) BETWEEN 31 AND 60 THEN inv.base_balance
              ELSE 0
            END), 0) AS within60Days,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) BETWEEN 61 AND 90 THEN inv.base_balance
              ELSE 0
            END), 0) AS within90Days,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) > 90 THEN inv.base_balance
              ELSE 0
            END), 0) AS over90Days,
            ${
              useSettlementHistory
                ? `(
              SELECT SUBSTR(CAST(MAX(p_lp.payment_date) AS CHAR), 1, 10)
                FROM ap_payments p_lp
               WHERE p_lp.supplier_id = s.id
                 AND p_lp.payment_date <= ?
                 AND (COALESCE(p_lp.status, 'normal') <> 'void' OR p_lp.voided_at >= ?)
            )`
                : 'NULL'
            } AS lastPaymentDate,
            s.contact_person AS contactPerson,
            s.contact_phone AS contactPhone
          FROM
            suppliers s
          LEFT JOIN (
            SELECT
              i.id,
              i.supplier_id,
              i.due_date,
              UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currency_code,
              ROUND(
                (
                  ${
                    useSettlementHistory
                      ? `i.total_amount - COALESCE((
                    SELECT SUM(pi.amount + COALESCE(pi.discount_amount, 0))
                      FROM ap_payment_items pi
                      JOIN ap_payments p ON p.id = pi.payment_id
                     WHERE pi.invoice_id = i.id
                       AND p.payment_date <= ?
                       AND (COALESCE(p.status, 'normal') <> 'void' OR p.voided_at >= ?)
                  ), 0)`
                      : 'i.balance_amount'
                  }
                ) * CASE
                  WHEN UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) = 'CNY' THEN 1
                  ELSE COALESCE(i.exchange_rate, 1)
                END,
                2
              ) AS base_balance
            FROM ap_invoices i
            WHERE i.invoice_date <= ?
              AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
          ) inv ON s.id = inv.supplier_id AND ABS(inv.base_balance) > 0.005
          WHERE
            s.status = 1 ${whereClause}
          GROUP BY
            s.id, s.name, s.contact_person, s.contact_phone
          HAVING
            ABS(totalAmount) > 0.005
          ORDER BY
            totalAmount DESC
        `;
            let payables;
            try {
              [payables] = await connection.execute(buildAgingSql(true), params);
            } catch (sqlErr) {
              if (!/no such table:\s*ap_payment/i.test(String(sqlErr?.message || ''))) throw sqlErr;
              const fallbackParams = [asOf, asOf, asOf, asOf, asOf, asOf, ...params.slice(10)];
              [payables] = await connection.execute(buildAgingSql(false), fallbackParams);
            }

            const formattedData = payables.map((item) => ({
              supplierId: item.supplierId,
              supplierName: item.supplierName,
              supplierType: item.supplierType || '供应商',
              currencyCode: Number(item.currencyCount || 0) > 1 ? 'CNY' : item.singleCurrencyCode || 'CNY',
              hasMixedCurrencies: Number(item.currencyCount || 0) > 1,
              amountBasis: 'CNY',
              totalAmount: parseFloat(item.totalAmount || 0),
              currentAmount: parseFloat(item.currentAmount || 0),
              within30Days: parseFloat(item.within30Days || 0),
              within60Days: parseFloat(item.within60Days || 0),
              within90Days: parseFloat(item.within90Days || 0),
              over90Days: parseFloat(item.over90Days || 0),
              lastPaymentDate: item.lastPaymentDate || null,
              contactPerson: item.contactPerson,
              contactPhone: item.contactPhone,
            }));

            return {
              data: formattedData,
              reportDate: asOf,
              hasMixedCurrencies: formattedData.some((row) => row.hasMixedCurrencies),
              amountBasis: 'CNY',
            };
          } finally {
            connection.release();
          }
        },
        financeCache.TTL.AGING
      );

      if (hasPaging) {
        const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
          defaultPageSize: 20,
          maxPageSize: 100,
        });
        const total = payload.data.length;
        const pagedList = payload.data.slice(
          pagination.offset,
          pagination.offset + pagination.limit
        );
        return ResponseHandler.paginated(
          res,
          pagedList,
          total,
          pagination.page,
          pagination.pageSize,
          '获取应付账款账龄分析成功',
          {
            reportDate: payload.reportDate,
            hasMixedCurrencies: payload.hasMixedCurrencies,
            amountBasis: payload.amountBasis,
          }
        );
      }

      return ResponseHandler.success(res, payload, '获取应付账款账龄分析成功');
    } catch (error) {
      logger.error('获取应付账款账龄分析失败:', error);
      return ResponseHandler.error(res, '获取应付账款账龄分析失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个应付账款账龄分析
   */
  getPayablesAgingById: async (req, res) => {
    try {
      const supplierId = req.params.id;
      const asOf = toLocalDateString(req.query?.reportDate || currentDateString());
      const nextAsOf = addDaysToDateString(asOf, 1);

      // 从数据库获取指定供应商的账龄分析
      const connection = await db.pool.getConnection();

      try {
        // 查询供应商截至 asOf 的账龄数据（字段名与AR对齐）
        const buildByIdSql = (useSettlementHistory) => `
          SELECT
            s.id AS supplierId,
            s.name AS supplierName,
            '供应商' AS supplierType,
            s.contact_person AS contactPerson,
            s.contact_phone AS contactPhone,
            COUNT(DISTINCT inv.currency_code) AS currencyCount,
            COALESCE(SUM(inv.base_balance), 0) AS totalAmount,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) <= 0 THEN inv.base_balance
              ELSE 0
            END), 0) AS currentAmount,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) BETWEEN 1 AND 30 THEN inv.base_balance
              ELSE 0
            END), 0) AS within30Days,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) BETWEEN 31 AND 60 THEN inv.base_balance
              ELSE 0
            END), 0) AS within60Days,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) BETWEEN 61 AND 90 THEN inv.base_balance
              ELSE 0
            END), 0) AS within90Days,
            COALESCE(SUM(CASE
              WHEN DATEDIFF(?, inv.due_date) > 90 THEN inv.base_balance
              ELSE 0
            END), 0) AS over90Days,
            MAX(inv.invoice_date) AS lastInvoiceDate,
            COUNT(inv.id) AS invoiceCount
          FROM suppliers s
          LEFT JOIN (
            SELECT
              i.id,
              i.supplier_id,
              i.invoice_date,
              i.due_date,
              UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currency_code,
              ROUND(
                (
                  ${
                    useSettlementHistory
                      ? `i.total_amount - COALESCE((
                    SELECT SUM(pi.amount + COALESCE(pi.discount_amount, 0))
                      FROM ap_payment_items pi
                      JOIN ap_payments p ON p.id = pi.payment_id
                     WHERE pi.invoice_id = i.id
                       AND p.payment_date <= ?
                       AND (COALESCE(p.status, 'normal') <> 'void' OR p.voided_at >= ?)
                  ), 0)`
                      : 'i.balance_amount'
                  }
                ) * CASE
                  WHEN UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) = 'CNY' THEN 1
                  ELSE COALESCE(i.exchange_rate, 1)
                END,
                2
              ) AS base_balance
            FROM ap_invoices i
            WHERE i.invoice_date <= ?
              AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
          ) inv ON s.id = inv.supplier_id AND ABS(inv.base_balance) > 0.005
          WHERE s.id = ? AND s.status = 1
          GROUP BY s.id, s.name, s.contact_person, s.contact_phone
        `;
        let aging;
        try {
          [aging] = await connection.execute(buildByIdSql(true), [
            asOf,
            asOf,
            asOf,
            asOf,
            asOf,
            asOf,
            nextAsOf,
            asOf,
            supplierId,
          ]);
        } catch (sqlErr) {
          if (!/no such table:\s*ap_payment/i.test(String(sqlErr?.message || ''))) throw sqlErr;
          [aging] = await connection.execute(buildByIdSql(false), [
            asOf,
            asOf,
            asOf,
            asOf,
            asOf,
            asOf,
            supplierId,
          ]);
        }

        if (aging.length === 0) {
          return ResponseHandler.error(res, '供应商不存在或无应付款数据', 'NOT_FOUND', 404);
        }

        // 获取该供应商截至 asOf 的未付清有效发票明细（排除草稿与已取消）
        const buildInvoicesSql = (useSettlementHistory) => `
          SELECT
            t.id,
            t.invoiceNumber,
            t.invoiceDate,
            t.dueDate,
            t.totalAmount,
            t.paidAmount,
            t.balance,
            t.currencyCode,
            t.exchangeRate,
            t.status,
            t.overdueDays
          FROM (
            SELECT
              i.id,
              i.invoice_number AS invoiceNumber,
              i.invoice_date AS invoiceDate,
              i.due_date AS dueDate,
              i.total_amount AS totalAmount,
              ${
                useSettlementHistory
                  ? `COALESCE((
                SELECT SUM(pi.amount + COALESCE(pi.discount_amount, 0))
                  FROM ap_payment_items pi
                  JOIN ap_payments p ON p.id = pi.payment_id
                 WHERE pi.invoice_id = i.id
                   AND p.payment_date <= ?
                   AND (COALESCE(p.status, 'normal') <> 'void' OR p.voided_at >= ?)
              ), 0)`
                  : 'COALESCE(i.paid_amount, 0)'
              } AS paidAmount,
              ${
                useSettlementHistory
                  ? `i.total_amount - COALESCE((
                SELECT SUM(pi.amount + COALESCE(pi.discount_amount, 0))
                  FROM ap_payment_items pi
                  JOIN ap_payments p ON p.id = pi.payment_id
                 WHERE pi.invoice_id = i.id
                   AND p.payment_date <= ?
                   AND (COALESCE(p.status, 'normal') <> 'void' OR p.voided_at >= ?)
              ), 0)`
                  : 'COALESCE(i.balance_amount, 0)'
              } AS balance,
              UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currencyCode,
              i.exchange_rate AS exchangeRate,
              i.status,
              DATEDIFF(?, i.due_date) AS overdueDays
            FROM ap_invoices i
            WHERE i.supplier_id = ?
              AND i.invoice_date <= ?
              AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
          ) t
          WHERE ABS(t.balance) > 0.005
          ORDER BY t.dueDate ASC
          LIMIT 100
        `;
        let invoices;
        try {
          [invoices] = await connection.execute(buildInvoicesSql(true), [
            asOf,
            nextAsOf,
            asOf,
            nextAsOf,
            asOf,
            supplierId,
            asOf,
          ]);
        } catch (sqlErr) {
          if (!/no such table:\s*ap_payment/i.test(String(sqlErr?.message || ''))) throw sqlErr;
          [invoices] = await connection.execute(buildInvoicesSql(false), [asOf, supplierId, asOf]);
        }

        // 格式化返回数据（字段名与AR对齐）
        const result = {
          supplierId: aging[0].supplierId,
          supplierName: aging[0].supplierName,
          contactPerson: aging[0].contactPerson,
          contactPhone: aging[0].contactPhone,
          supplierType: aging[0].supplierType || '供应商',
          reportDate: asOf,
          hasMixedCurrencies: Number(aging[0].currencyCount || 0) > 1,
          amountBasis: 'CNY',
          totalAmount: parseFloat(aging[0].totalAmount || 0),
          currentAmount: parseFloat(aging[0].currentAmount || 0),
          within30Days: parseFloat(aging[0].within30Days || 0),
          within60Days: parseFloat(aging[0].within60Days || 0),
          within90Days: parseFloat(aging[0].within90Days || 0),
          over90Days: parseFloat(aging[0].over90Days || 0),
          lastInvoiceDate: aging[0].lastInvoiceDate,
          invoiceCount: parseInt(aging[0].invoiceCount || 0),
          invoices: invoices.map((inv) => ({
            id: inv.id,
            invoiceNumber: inv.invoiceNumber,
            invoiceDate: inv.invoiceDate,
            dueDate: inv.dueDate,
            totalAmount: parseFloat(inv.totalAmount || 0),
            paidAmount: parseFloat(inv.paidAmount || 0),
            balance: parseFloat(inv.balance || 0),
            currencyCode: inv.currencyCode || 'CNY',
            exchangeRate: inv.exchangeRate == null ? null : Number(inv.exchangeRate),
            status: inv.status,
            overdueDays: parseInt(inv.overdueDays || 0),
            isOverdue: parseInt(inv.overdueDays || 0) > 0,
          })),
        };

        return ResponseHandler.success(res, result, '获取供应商账龄分析详情成功');
      } finally {
        connection.release();
      }
    } catch (error) {
      logger.error('获取应付账款账龄分析失败:', error);
      return ResponseHandler.error(res, '获取应付账款账龄分析失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取发票关联的付款记录
   */
  getInvoicePayments: async (req, res) => {
    try {
      // [B-1] 参数类型校验
      const invoiceId = safeParseId(req.params.id);
      if (isNaN(invoiceId)) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }

      // 确认发票存在
      const invoice = await apModel.getInvoiceById(invoiceId);
      if (!invoice) {
        return ResponseHandler.error(res, '未找到指定的发票', 'NOT_FOUND', 404);
      }

      // 查询发票关联的付款记录
      const payments = await apModel.getInvoicePayments(invoiceId);

      return ResponseHandler.success(
        res,
        {
          data: payments,
          total: payments.length,
          invoice: {
            id: invoice.id,
            invoiceNumber: invoice.invoiceNumber,
            amount: invoice.totalAmount,
            totalAmount: invoice.totalAmount,
            paidAmount: invoice.paidAmount,
            balance: invoice.balanceAmount,
            balanceAmount: invoice.balanceAmount,
            currencyCode: invoice.currencyCode,
            exchangeRate: invoice.exchangeRate,
          },
        },
        '获取发票付款记录成功'
      );
    } catch (error) {
      return ResponseHandler.error(res, '获取发票付款记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取未付清的应付账款发票列表（用于支付选择）
   */
  getPaymentAccounts: createSettlementAccountsHandler('付款'),

  getUnpaidInvoices: async (req, res) => {
    try {
      const supplierId = req.query?.supplierId;
      const keyword = req.query?.keyword;
      if (keyword !== undefined && typeof keyword !== 'string') {
        return ResponseHandler.validationError(res, '发票搜索条件无效');
      }
      if (
        supplierId !== undefined &&
        (!/^\d+$/.test(String(supplierId)) ||
          !Number.isSafeInteger(Number(supplierId)) ||
          Number(supplierId) <= 0)
      ) {
        return ResponseHandler.validationError(res, '供应商编号无效');
      }
      const paged =
        req.query?.page !== undefined ||
        req.query?.pageSize !== undefined ||
        req.query?.limit !== undefined;
      const hasFilter = Boolean(supplierId || (typeof keyword === 'string' && keyword.trim()));
      const pagination = parsePagination(req.query?.page, req.query?.pageSize ?? req.query?.limit, {
        maxPageSize: 100,
      });
      if (paged && !Number.isSafeInteger(pagination.offset)) {
        return ResponseHandler.validationError(res, '页码无效');
      }
      const raw =
        paged || hasFilter
          ? await apModel.getUnpaidInvoices({
              ...(supplierId ? { supplierId: Number(supplierId) } : {}),
              ...(typeof keyword === 'string' && keyword.trim()
                ? { keyword: keyword.trim() }
                : {}),
              ...(paged ? { page: pagination.page, pageSize: pagination.pageSize } : {}),
            })
          : await apModel.getUnpaidInvoices();
      const invoices = Array.isArray(raw) ? raw : raw?.data || [];
      // 统一 camel；兼容前端 balance / amount 别名
      const mapped = (invoices || []).map((inv) => {
        const api = toInvoiceApi(
          {
            id: inv.id,
            invoice_number: inv.invoiceNumber ?? inv.invoice_number,
            supplier_id: inv.supplierId ?? inv.supplier_id,
            supplier_name: inv.supplierName ?? inv.supplier_name,
            invoice_date: inv.invoiceDate ?? inv.invoice_date,
            due_date: inv.dueDate ?? inv.due_date,
            total_amount: inv.amount ?? inv.totalAmount ?? inv.total_amount,
            paid_amount: inv.paidAmount ?? inv.paid_amount,
            balance_amount: inv.balance ?? inv.balanceAmount ?? inv.balance_amount,
            currency_code: inv.currencyCode ?? inv.currency_code,
            exchange_rate: inv.exchangeRate ?? inv.exchange_rate,
            status: inv.status,
          },
          'ap'
        );
        // 创建付款表单历史字段
        api.amount = api.totalAmount;
        api.balance = api.balanceAmount;
        return api;
      });

      if (paged) {
        const total = Array.isArray(raw) ? mapped.length : Number(raw?.total ?? mapped.length);
        return ResponseHandler.paginated(res, mapped, total, pagination.page, pagination.pageSize);
      }

      return ResponseHandler.success(res, mapped, '获取未付清发票列表成功');
    } catch (error) {
      return ResponseHandler.error(res, '获取未付清发票列表失败', 'SERVER_ERROR', 500, error);
    }
  },
};

module.exports = apController;
