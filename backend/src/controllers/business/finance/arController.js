/**
 * arController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { parsePagination } = require('../../../utils/safePagination');
const { summarizeCurrencyGroups } = require('../../../services/finance/partyCurrencySummary');
const { createSettlementAccountsHandler } = require('./settlementAccountsController');

const arModel = require('../../../models/ar');
const BankAccountModel = require('../../../models/cash/Account');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const { safeParseId } = require('../../../utils/safeParseId');
const BusinessError = require('../../../utils/BusinessError');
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
const db = require('../../../config/db');
const {
  parseSettlementLine,
  normalizeSettlementPaymentMethod,
} = require('../../../utils/finance/settlementMath');
const {
  fromInvoiceApi,
  toInvoiceApi,
  fromInvoiceListQuery,
  toReceiptApi,
  fromReceiptListQuery,
} = require('../../../utils/finance/invoiceFieldMap');

const isReceiptBusinessError = (error) =>
  /不存在|已经|状态|无法|不能|期间|科目|余额|原因|positive integer|作废|冲销/.test(
    error.message || ''
  );

/**
 * 应收账款控制器
 */
const arController = {
  /**
   * 生成应收账款发票编号
   */
  generateInvoiceNumber: async (req, res) => {
    try {
      // 统一走编码规则引擎，保证并发安全
      const invoiceNumber = await CodeGeneratorService.nextCode('ar_invoice');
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
   * 获取应收账款发票列表
   */
  getInvoices: async (req, res) => {
    try {
      // 解析查询参数
      const pagination = parsePagination(req.query.page, req.query.limit || req.query.pageSize, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });

      // HTTP query(camel) → 模型 filters(snake)
      const filters = fromInvoiceListQuery(req.query, 'ar');

      // 统一对象访问入口（当前不按创建人/部门裁剪）
      filters.scopeClause = await ScopeGuard.applyListScope(req, 'ar_invoice', {
        tableAlias: 'a',
        ownerAlias: 'ar_invoice_owner_scope',
      });

      // 调用模型方法获取数据
      const result = await arModel.getInvoices(filters, pagination.page, pagination.pageSize);

      // 使用ResponseHandler统一响应格式
      return ResponseHandler.paginated(
        res,
        result.invoices,
        result.pagination.total,
        result.pagination.page,
        result.pagination.pageSize,
        '获取应收账款发票成功'
      );
    } catch (error) {
      logger.error('获取应收账款发票失败:', error);
      return ResponseHandler.error(res, '获取应收账款发票失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个应收账款发票
   */
  getInvoiceById: async (req, res) => {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ar_invoice',
          id,
          '无权访问该应收发票'
        ))
      ) {
        return;
      }

      // 获取发票基本信息
      const invoice = await arModel.getInvoiceById(id);

      if (!invoice) {
        return ResponseHandler.error(res, '发票不存在', 'NOT_FOUND', 404);
      }

      // 获取发票明细项，使用Promise.all并行获取数据
      let items = [];
      let payments = [];

      try {
        [items, payments] = await Promise.all([
          arModel.getInvoiceItems(id),
          arModel.getInvoicePayments(id),
        ]);
      } catch (fetchError) {
        // 获取明细失败，继续使用基本信息
        logger.warn('获取发票明细失败:', fetchError);
      }

      // 合并结果
      invoice.items = items || [];
      invoice.payments = payments || [];

      // 返回结果
      return ResponseHandler.success(res, invoice, '获取发票成功');
    } catch (error) {
      logger.error('获取应收账款发票失败:', error);
      return ResponseHandler.error(res, '获取应收账款发票失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建应收账款发票
   */
  createInvoice: async (req, res) => {
    try {
      const mapped = fromInvoiceApi(req.body, 'ar');
      const modelData = {
        ...mapped,
        status: INVOICE_STATUS.DRAFT,
        ...ScopeGuard.stampOwner(req, 'ar_invoice'),
      };

      if (
        !modelData.invoice_number ||
        !modelData.customer_id ||
        !modelData.invoice_date ||
        !modelData.due_date
      ) {
        return ResponseHandler.error(res, '缺少必要的发票信息', 'VALIDATION_ERROR', 400);
      }

      const hasItems = Array.isArray(modelData.items) && modelData.items.length > 0;
      const total = Number(modelData.total_amount);
      if (!hasItems && (!Number.isFinite(total) || total <= 0)) {
        return ResponseHandler.error(res, '发票金额必须大于0', 'VALIDATION_ERROR', 400);
      }

      const invoiceId = await arModel.createInvoice(modelData);
      await financeCache.invalidateAging('ar');

      // 返回成功结果
      ResponseHandler.success(
        res,
        {
          id: invoiceId,
          message: '发票创建成功',
        },
        '创建成功',
        201
      );
    } catch (error) {
      logger.error('创建应收账款发票失败:', error);
      if (error.code === 'VALIDATION_ERROR') {
        return ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
      }
      return ResponseHandler.error(res, '创建应收账款发票失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 更新应收账款发票状态
   */
  updateInvoiceStatus: async (req, res) => {
    try {
      const id = safeParseId(req.params.id);
      const { status } = req.body;

      if (!id) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }

      if (!status) {
        return ResponseHandler.error(res, '缺少状态信息', 'VALIDATION_ERROR', 400);
      }

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ar_invoice',
          id,
          '无权变更该应收发票状态'
        ))
      ) {
        return;
      }

      const manualStatuses = [INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.CANCELLED];
      if (!manualStatuses.includes(status)) {
        return ResponseHandler.error(
          res,
          '只能手工确认或取消草稿发票；部分付款、已付款、已逾期状态由收款和逾期检查自动维护',
          'VALIDATION_ERROR',
          400
        );
      }

      // 调用模型方法更新状态
      const success = await arModel.updateInvoiceStatus(id, status, {
        approver_id: getAuthenticatedUserId(req),
        updated_by: getAuthenticatedUserId(req),
      });

      if (!success) {
        return ResponseHandler.error(res, '发票不存在或状态更新失败', 'NOT_FOUND', 404);
      }

      await financeCache.invalidateAging('ar');
      // 返回成功结果
      return ResponseHandler.success(res, { id, status }, '发票状态更新成功');
    } catch (error) {
      logger.error('更新应收账款发票状态失败:', error);
      return ResponseHandler.error(
        res,
        error.message || '更新应收账款发票状态失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  },

  /**
   * 获取发票用于编辑
   */
  getInvoiceForEdit: async (req, res) => {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ar_invoice',
          id,
          '无权访问该应收发票'
        ))
      ) {
        return;
      }

      const invoice = await arModel.getInvoiceById(id);
      if (!invoice) {
        return ResponseHandler.error(res, '未找到指定的发票', 'NOT_FOUND', 404);
      }

      // The model already returns numeric camelCase fields via toInvoiceApi.
      return ResponseHandler.success(res, invoice, '获取发票编辑数据成功');
    } catch (error) {
      logger.error('获取发票编辑数据失败:', error);
      return ResponseHandler.error(res, '获取发票编辑数据失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 更新应收账款发票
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
          'ar_invoice',
          invoiceId,
          '无权修改该应收发票'
        ))
      ) {
        return;
      }

      // 检查发票是否存在
      const existingInvoice = await arModel.getInvoiceById(invoiceId);
      if (!existingInvoice) {
        return ResponseHandler.error(res, '未找到指定的发票', 'NOT_FOUND', 404);
      }

      if (existingInvoice.status !== INVOICE_STATUS.DRAFT) {
        const financialFields = [
          'totalAmount',
          'amountExcludingTax',
          'taxAmount',
          'taxRate',
          'invoiceNumber',
          'customerId',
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
            `${existingInvoice.status}的发票已进入财务闭环，只能修改备注/客户发票号`,
            'VALIDATION_ERROR',
            400
          );
        }

        const success = await arModel.updateInvoice({
          id: invoiceId,
          customer_invoice_number: invoiceData.customerInvoiceNumber ?? null,
          notes: invoiceData.notes,
          updated_by: getAuthenticatedUserId(req),
        });

        if (success) {
          await financeCache.invalidateAging('ar');
          return ResponseHandler.success(res, { id: invoiceId }, '发票非财务信息更新成功');
        }
        return ResponseHandler.error(res, '发票更新失败', 'SERVER_ERROR', 500);
      }

      const formattedData = {
        ...fromInvoiceApi(invoiceData, 'ar'),
        id: invoiceId,
        created_by: undefined,
        updated_by: getAuthenticatedUserId(req),
      };
      const total = Number(formattedData.total_amount);
      const hasItems = Array.isArray(formattedData.items) && formattedData.items.length > 0;
      if (!hasItems && (!Number.isFinite(total) || total <= 0)) {
        return ResponseHandler.error(res, '发票金额必须大于0', 'VALIDATION_ERROR', 400);
      }

      const success = await arModel.updateInvoice(formattedData);

      if (success) {
        await financeCache.invalidateAging('ar');
        return ResponseHandler.success(res, { id: invoiceId }, '发票更新成功');
      } else {
        return ResponseHandler.error(res, '发票更新失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('更新应收账款发票失败:', error);
      if (error.code === 'VALIDATION_ERROR') {
        return ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
      }
      return ResponseHandler.error(
        res,
        error.message || '更新应收账款发票失败',
        'SERVER_ERROR',
        500,
        error
      );
    }
  },

  /**
   * 获取收款记录列表
   */
  getReceipts: async (req, res) => {
    try {
      const pagination = parsePagination(req.query.page, req.query.limit ?? req.query.pageSize, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });

      // HTTP query(camel) → 模型 filters(snake)
      const filters = fromReceiptListQuery(req.query);
      filters.scopeClause = await ScopeGuard.applyListScope(req, 'ar_receipt', {
        tableAlias: 'r',
        ownerAlias: 'ar_receipt_owner_scope',
      });

      const result = await arModel.getReceipts(filters, pagination.page, pagination.pageSize);
      const mapped = (result.receipts || []).map((r) => toReceiptApi(r));

      return ResponseHandler.paginated(
        res,
        mapped,
        result.pagination?.total || 0,
        result.pagination?.page || pagination.page,
        result.pagination?.pageSize || pagination.pageSize,
        '获取收款记录成功'
      );
    } catch (error) {
      logger.error('获取收款记录失败:', error);
      return ResponseHandler.error(res, '获取收款记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个收款记录
   */
  getReceiptById: async (req, res) => {
    try {
      const receiptId = safeParseId(req.params.id);
      if (!receiptId) {
        return ResponseHandler.error(res, '无效的收款记录ID', 'VALIDATION_ERROR', 400);
      }

      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ar_receipt',
          receiptId,
          '无权访问该收款记录'
        ))
      ) {
        return;
      }

      // 获取收款记录详情 → camel
      const receipt = await arModel.getReceiptById(receiptId);

      if (!receipt) {
        return ResponseHandler.error(res, '收款记录不存在', 'NOT_FOUND', 404);
      }

      return ResponseHandler.success(res, toReceiptApi(receipt), '获取收款记录成功');
    } catch (error) {
      logger.error('获取收款记录失败:', error);
      return ResponseHandler.error(res, '获取收款记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建收款记录
   */
  createReceipt: async (req, res) => {
    let settlementRequest = null;
    try {
      const receiptData = req.body;

      // 验证必填字段 - 分别检查每个字段给出更清晰的提示
      if (!receiptData.invoiceId) {
        return ResponseHandler.error(res, '缺少发票ID', 'VALIDATION_ERROR', 400);
      }
      if (!receiptData.receiptDate) {
        return ResponseHandler.error(res, '缺少收款日期', 'VALIDATION_ERROR', 400);
      }

      const line = parseSettlementLine({
        amount: receiptData.amount,
        discountAmount: receiptData.discountAmount,
      });
      const amount = line.cashAmount;
      const discountAmount = line.discountAmount;

      // 获取发票信息（收款前校验发票行级权限）
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          db.pool,
          req,
          'ar_invoice',
          receiptData.invoiceId,
          '无权对该应收发票收款'
        ))
      ) {
        return;
      }

      settlementRequest = await require('../../../services/finance/SettlementRequestService').begin(
        req,
        'ar',
        line
      );
      if (settlementRequest?.replay) {
        await settlementRequest.commit();
        return ResponseHandler.success(
          res,
          settlementRequest.replay,
          '该收款请求已处理，返回原记录'
        );
      }
      const invoice = await arModel.getInvoiceById(receiptData.invoiceId);
      if (!invoice) {
        return ResponseHandler.error(res, '应收发票不存在', 'NOT_FOUND', 404);
      }

      if (
        ![INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.PARTIAL_PAID, INVOICE_STATUS.OVERDUE].includes(
          invoice.status
        )
      ) {
        return ResponseHandler.error(
          res,
          `发票当前状态为"${invoice.status}"，必须先确认后才能收款`,
          'VALIDATION_ERROR',
          400
        );
      }

      // 发票已由 toInvoiceApi 出 camel；余额只认 balanceAmount
      const balanceAmount = parseFloat(invoice.balanceAmount ?? 0);
      if (balanceAmount <= 0) {
        return ResponseHandler.error(
          res,
          '该发票已无待收款余额，无需收款',
          'VALIDATION_ERROR',
          400
        );
      }

      // 检查收款核销金额（实收+折扣）是否超过未收余额 (精度修复: 分/整数比对)
      const settlementCents = line.settlementCents;
      const balanceAmountCents = Math.round(balanceAmount * 100);
      if (settlementCents > balanceAmountCents) {
        return ResponseHandler.error(
          res,
          `收款核销金额不能超过发票未收余额(余额: ¥${balanceAmount.toFixed(2)}，含折扣)`,
          'VALIDATION_ERROR',
          400
        );
      }

      const paymentMethod = normalizeSettlementPaymentMethod(
        receiptData.paymentMethod || '银行转账'
      );

      if (BANK_BACKED_PAYMENT_METHODS.has(paymentMethod) && !receiptData.bankAccountId) {
        return ResponseHandler.error(
          res,
          `${paymentMethod}必须选择收款账户`,
          'VALIDATION_ERROR',
          400
        );
      }

      // 检查银行账户是否被冻结
      if (receiptData.bankAccountId) {
        const bankAccount = await BankAccountModel.getBankAccountById(receiptData.bankAccountId);
        if (!bankAccount) {
          return ResponseHandler.error(res, '收款账户不存在', 'VALIDATION_ERROR', 400);
        }
        if (!bankAccount.is_active) {
          return ResponseHandler.error(
            res,
            `银行账户 "${bankAccount.account_name}" 已被冻结，无法用于收款`,
            'VALIDATION_ERROR',
            400
          );
        }
      }

      const receiptNumber = await CodeGeneratorService.nextCode('ar_receipt');

      const modelData = {
        receipt_number: receiptNumber,
        // 发票 API 为 camel
        customer_id: invoice.customerId,
        customer_name: invoice.customerName || '未知客户',
        receipt_date: receiptData.receiptDate,
        total_amount: amount,
        currency_code: receiptData.currencyCode ?? invoice.currencyCode,
        exchange_rate: receiptData.exchangeRate,
        payment_method: paymentMethod,
        reference_number: receiptData.referenceNumber || null,
        bank_account_id: receiptData.bankAccountId || null,
        notes: receiptData.notes || '',
        ...ScopeGuard.stampOwner(req, 'ar_receipt'),
        ...(settlementRequest?.fields || {}),
      };

      // 准备收款明细
      const receiptItems = [
        {
          invoice_id: receiptData.invoiceId,
          amount,
          discount_amount: discountAmount,
        },
      ];

      // 调用模型方法创建收款记录；模型在同一事务中维护发票、资金流水和会计凭证
      const receiptId = settlementRequest
        ? await arModel.createReceipt(modelData, receiptItems, settlementRequest.connection)
        : await arModel.createReceipt(modelData, receiptItems);
      if (settlementRequest) await settlementRequest.commit();
      await financeCache.invalidateAging('ar');

      return ResponseHandler.success(
        res,
        {
          id: receiptId,
          receiptNumber: receiptNumber,
          message: '收款记录创建成功，已自动生成会计凭证',
          details: {
            invoice: invoice.invoice_number,
            customer: invoice.customer_name,
            amount: receiptData.amount,
            receiptDate: modelData.receipt_date,
          },
        },
        '收款记录创建成功',
        201
      );
    } catch (error) {
      logger.error('创建收款记录失败:', error);
      let responseError = error;
      if (settlementRequest && error.code === 'ER_DUP_ENTRY') {
        try {
          const replay = await settlementRequest.resolveDuplicate(error);
          if (replay) return ResponseHandler.success(res, replay, '该收款请求已处理，返回原记录');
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
        responseError.message || '创建收款记录失败',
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

  /**
   * 作废收款记录
   */
  voidReceipt: async (req, res) => {
    try {
      const receiptId = safeParseId(req.params.id, '收款记录ID');
      const { void_reason } = mapKeysToSnake(req.body || {});

      if (typeof void_reason !== 'string' || void_reason.trim() === '') {
        return ResponseHandler.error(res, '请填写作废原因', 'VALIDATION_ERROR', 400);
      }

      const userId = getAuthenticatedUserId(req);

      // 调用模型方法作废收款记录
      await arModel.voidReceipt(receiptId, {
        voided_by: userId,
        void_reason: void_reason.trim(),
      });
      await financeCache.invalidateAging('ar');

      return ResponseHandler.success(res, null, '收款记录已成功作废');
    } catch (error) {
      logger.error('作废收款记录失败:', error);
      if (BusinessError.is(error)) {
        return BusinessError.handleError(res, error, '作废收款记录失败', ResponseHandler);
      }
      const businessError = isReceiptBusinessError(error);
      return ResponseHandler.error(
        res,
        error.message || '作废收款记录失败',
        businessError ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
        businessError ? 400 : 500,
        error
      );
    }
  },

  /**
   * 应收结算看板（数量 + 金额 + 明细）
   */
  getSettlementDashboard: async (req, res) => {
    try {
      const data = await arModel.getSettlementDashboard({
        startDate: req.query.startDate || req.query.start_date,
        endDate: req.query.endDate || req.query.end_date,
        customerName: req.query.customerName || req.query.customer_name,
        settlementKey: req.query.settlementKey || req.query.settlement_key || 'open',
        limit: req.query.limit || req.query.pageSize || 50,
      });
      return ResponseHandler.success(res, data, '获取应收结算看板成功');
    } catch (error) {
      logger.error('获取应收结算看板失败:', error);
      return ResponseHandler.error(res, '获取应收结算看板失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取客户应收款
   */
  getCustomerReceivables: async (req, res) => {
    try {
      const { customerName, status } = req.query;
      const formattedData = await arModel.getCustomerReceivablesSummary({ customerName, status });
      return ResponseHandler.success(res, formattedData, '获取客户应收款成功');
    } catch (error) {
      logger.error('获取客户应收款失败:', error);
      return ResponseHandler.error(res, '获取客户应收款失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个客户应收款
   */
  getCustomerReceivablesById: async (req, res) => {
    try {
      const customerId = req.params.id;

      // 从数据库获取指定客户的应收款详情
      const connection = await db.pool.getConnection();

      try {
        // 获取客户信息和应收款汇总
        const [customerData] = await connection.execute(
          `
          SELECT
            c.id AS customerId,
            c.name AS customerName,
            c.contact_person AS contactPerson,
            c.contact_phone AS contactPhone,
            c.email,
            UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currencyCode,
            COUNT(i.id) AS invoiceCount,
            COALESCE(SUM(i.total_amount), 0) AS totalAmount,
            COALESCE(SUM(i.paid_amount), 0) AS paidAmount,
            COALESCE(SUM(i.balance_amount), 0) AS balance
          FROM customers c
          LEFT JOIN ar_invoices i ON c.id = i.customer_id
            AND i.status NOT IN ('已付款', '已取消', '草稿', 'void')
          WHERE c.id = ?
          GROUP BY c.id, c.name, c.contact_person, c.contact_phone, c.email, currencyCode
        `,
          [customerId]
        );

        if (customerData.length === 0) {
          return ResponseHandler.error(res, '客户不存在', 'NOT_FOUND', 404);
        }

        // 获取该客户的所有未付清发票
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
          FROM ar_invoices
          WHERE customer_id = ? AND balance_amount > 0
            AND status NOT IN ('已付款', '已取消', '草稿', 'void')
          ORDER BY due_date ASC
        `,
          [customerId]
        );

        // 格式化数据
        const result = {
          customerId: customerData[0].customerId,
          customerName: customerData[0].customerName,
          contactPerson: customerData[0].contactPerson,
          contactPhone: customerData[0].contactPhone,
          email: customerData[0].email,
          ...summarizeCurrencyGroups(customerData),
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

        return ResponseHandler.success(res, result, '获取客户应收款详情成功');
      } finally {
        connection.release();
      }
    } catch (error) {
      logger.error('获取客户应收款失败:', error);
      return ResponseHandler.error(res, '获取客户应收款失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取应收账款账龄分析
   */
  getReceivablesAging: async (req, res) => {
    try {
      const { reportDate, customerType, customerName } = req.query;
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
      const cacheKey = financeCache.buildAgingKey('ar', {
        asOf,
        customerType,
        customerName,
        dataYear: financeCache.getRequestDataYear(req),
      });

      const payload = await financeCache.getOrSet(
        cacheKey,
        async () => {
          const connection = await db.pool.getConnection();

          try {
            let whereClause = '';
            const params = [asOf, asOf, asOf, asOf, asOf, asOf, nextAsOf, asOf, nextAsOf, asOf];

            if (customerType) {
              whereClause += ' AND c.customer_type = ?';
              params.push(customerType);
            }
            if (customerName) {
              whereClause += ' AND c.name LIKE ?';
              params.push(`%${customerName}%`);
            }

            // 历史时点 asOf 账龄：还原截至 asOf 的未核销原币余额并按确认汇率折算本位币 CNY（对极简无收款表沙箱自动回退 balance_amount）
            const buildAgingSql = (useSettlementHistory) => `
          SELECT
            c.id AS customerId,
            c.name AS customerName,
            c.customer_type AS customerType,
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
              SELECT SUBSTR(CAST(MAX(r_lp.receipt_date) AS CHAR), 1, 10)
                FROM ar_receipts r_lp
               WHERE r_lp.customer_id = c.id
                 AND r_lp.receipt_date <= ?
                 AND (COALESCE(r_lp.status, 'normal') <> 'void' OR r_lp.voided_at >= ?)
            )`
                : 'NULL'
            } AS lastPaymentDate,
            c.contact_person AS contactPerson,
            COALESCE(c.contact_phone, c.phone) AS contactPhone
          FROM
            customers c
          LEFT JOIN (
            SELECT
              i.id,
              i.customer_id,
              i.due_date,
              UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currency_code,
              ROUND(
                (
                  ${
                    useSettlementHistory
                      ? `i.total_amount - COALESCE((
                    SELECT SUM(ri.amount + COALESCE(ri.discount_amount, 0))
                      FROM ar_receipt_items ri
                      JOIN ar_receipts r ON r.id = ri.receipt_id
                     WHERE ri.invoice_id = i.id
                       AND r.receipt_date <= ?
                       AND (COALESCE(r.status, 'normal') <> 'void' OR r.voided_at >= ?)
                  ), 0)`
                      : 'i.balance_amount'
                  }
                ) * CASE
                  WHEN UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) = 'CNY' THEN 1
                  ELSE COALESCE(i.exchange_rate, 1)
                END,
                2
              ) AS base_balance
            FROM ar_invoices i
            WHERE i.invoice_date <= ?
              AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
          ) inv ON c.id = inv.customer_id AND ABS(inv.base_balance) > 0.005
          WHERE
            c.status IN ('1','active') ${whereClause}
          GROUP BY
            c.id, c.name, c.customer_type, c.contact_person, c.contact_phone, c.phone
          HAVING
            ABS(totalAmount) > 0.005
          ORDER BY
            totalAmount DESC
        `;
            let receivables;
            try {
              [receivables] = await connection.execute(buildAgingSql(true), params);
            } catch (sqlErr) {
              if (!/no such table:\s*ar_receipt/i.test(String(sqlErr?.message || ''))) throw sqlErr;
              const fallbackParams = [asOf, asOf, asOf, asOf, asOf, asOf, ...params.slice(10)];
              [receivables] = await connection.execute(buildAgingSql(false), fallbackParams);
            }

            const formattedData = receivables.map((item) => ({
              customerId: item.customerId,
              customerName: item.customerName,
              customerType: item.customerType,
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
          '获取应收账款账龄分析成功',
          {
            reportDate: payload.reportDate,
            hasMixedCurrencies: payload.hasMixedCurrencies,
            amountBasis: payload.amountBasis,
          }
        );
      }

      return ResponseHandler.success(res, payload, '获取应收账款账龄分析成功');
    } catch (error) {
      logger.error('获取应收账款账龄分析失败:', error);
      return ResponseHandler.error(res, '获取应收账款账龄分析失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取单个应收账款账龄分析
   */
  getReceivablesAgingById: async (req, res) => {
    try {
      const customerId = req.params.id;
      const asOf = toLocalDateString(req.query?.reportDate || currentDateString());
      const nextAsOf = addDaysToDateString(asOf, 1);

      // 从数据库获取指定客户的账龄分析
      const connection = await db.pool.getConnection();

      try {
        // 查询客户截至 asOf 的账龄数据（本位币口径）
        const buildByIdSql = (useSettlementHistory) => `
          SELECT
            c.id AS customerId,
            c.name AS customerName,
            c.contact_person AS contactPerson,
            c.contact_phone AS contactPhone,
            COALESCE(c.customer_type, 'default') AS customerType,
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
          FROM customers c
          LEFT JOIN (
            SELECT
              i.id,
              i.customer_id,
              i.invoice_date,
              i.due_date,
              UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currency_code,
              ROUND(
                (
                  ${
                    useSettlementHistory
                      ? `i.total_amount - COALESCE((
                    SELECT SUM(ri.amount + COALESCE(ri.discount_amount, 0))
                      FROM ar_receipt_items ri
                      JOIN ar_receipts r ON r.id = ri.receipt_id
                     WHERE ri.invoice_id = i.id
                       AND r.receipt_date <= ?
                       AND (COALESCE(r.status, 'normal') <> 'void' OR r.voided_at >= ?)
                  ), 0)`
                      : 'i.balance_amount'
                  }
                ) * CASE
                  WHEN UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) = 'CNY' THEN 1
                  ELSE COALESCE(i.exchange_rate, 1)
                END,
                2
              ) AS base_balance
            FROM ar_invoices i
            WHERE i.invoice_date <= ?
              AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
          ) inv ON c.id = inv.customer_id AND ABS(inv.base_balance) > 0.005
          WHERE c.id = ? AND c.status IN ('1','active')
          GROUP BY c.id, c.name, c.contact_person, c.contact_phone, c.customer_type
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
            customerId,
          ]);
        } catch (sqlErr) {
          if (!/no such table:\s*ar_receipt/i.test(String(sqlErr?.message || ''))) throw sqlErr;
          [aging] = await connection.execute(buildByIdSql(false), [
            asOf,
            asOf,
            asOf,
            asOf,
            asOf,
            asOf,
            customerId,
          ]);
        }

        if (aging.length === 0) {
          return ResponseHandler.error(res, '客户不存在或无应收款数据', 'NOT_FOUND', 404);
        }

        // 获取该客户截至 asOf 的未付清有效发票明细（排除草稿与已取消）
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
                SELECT SUM(ri.amount + COALESCE(ri.discount_amount, 0))
                  FROM ar_receipt_items ri
                  JOIN ar_receipts r ON r.id = ri.receipt_id
                 WHERE ri.invoice_id = i.id
                   AND r.receipt_date <= ?
                   AND (COALESCE(r.status, 'normal') <> 'void' OR r.voided_at >= ?)
              ), 0)`
                  : 'COALESCE(i.paid_amount, 0)'
              } AS paidAmount,
              ${
                useSettlementHistory
                  ? `i.total_amount - COALESCE((
                SELECT SUM(ri.amount + COALESCE(ri.discount_amount, 0))
                  FROM ar_receipt_items ri
                  JOIN ar_receipts r ON r.id = ri.receipt_id
                 WHERE ri.invoice_id = i.id
                   AND r.receipt_date <= ?
                   AND (COALESCE(r.status, 'normal') <> 'void' OR r.voided_at >= ?)
              ), 0)`
                  : 'COALESCE(i.balance_amount, 0)'
              } AS balance,
              UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currencyCode,
              i.exchange_rate AS exchangeRate,
              i.status,
              DATEDIFF(?, i.due_date) AS overdueDays
            FROM ar_invoices i
            WHERE i.customer_id = ?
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
            customerId,
            asOf,
          ]);
        } catch (sqlErr) {
          if (!/no such table:\s*ar_receipt/i.test(String(sqlErr?.message || ''))) throw sqlErr;
          [invoices] = await connection.execute(buildInvoicesSql(false), [asOf, customerId, asOf]);
        }

        // 格式化返回数据
        const result = {
          customerId: aging[0].customerId,
          customerName: aging[0].customerName,
          contactPerson: aging[0].contactPerson,
          contactPhone: aging[0].contactPhone,
          customerType: aging[0].customerType,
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

        return ResponseHandler.success(res, result, '获取客户账龄分析详情成功');
      } finally {
        connection.release();
      }
    } catch (error) {
      logger.error('获取应收账款账龄分析失败:', error);
      return ResponseHandler.error(res, '获取应收账款账龄分析失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取发票的支付记录
   */
  getInvoicePayments: async (req, res) => {
    try {
      const invoiceId = safeParseId(req.params.id);

      if (!invoiceId) {
        return ResponseHandler.error(res, '无效的发票ID', 'VALIDATION_ERROR', 400);
      }

      // 从数据库获取支付记录
      const payments = await arModel.getInvoicePayments(invoiceId);

      // 返回简化的数据结构
      return ResponseHandler.success(res, payments || [], '获取发票支付记录成功');
    } catch (error) {
      logger.error('获取发票支付记录失败:', error);
      return ResponseHandler.error(res, '获取发票支付记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 生成收款编号
   */
  generateReceiptNumber: async (req, res) => {
    try {
      const receiptNumber = await CodeGeneratorService.previewCode('ar_receipt');
      if (!receiptNumber) {
        return ResponseHandler.error(res, '收款编号规则未配置', 'CONFIG_ERROR', 500);
      }

      return ResponseHandler.success(res, { receiptNumber }, '生成收款编号成功');
    } catch (error) {
      logger.error('生成收款编号失败:', error);
      return ResponseHandler.error(res, '生成收款编号失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取可用收款账户（仅返回账户识别信息）
   */
  getReceiptAccounts: createSettlementAccountsHandler('收款'),

  // 无分页参数时兼容原有 PC 调用，移动端支持搜索和分页。
  getUnpaidInvoices: async (req, res) => {
    try {
      const customerId = req.query.customerId;
      const keyword = req.query.keyword;
      if (keyword !== undefined && typeof keyword !== 'string') {
        return ResponseHandler.validationError(res, '发票搜索条件无效');
      }
      if (
        customerId !== undefined &&
        (!/^\d+$/.test(String(customerId)) ||
          !Number.isSafeInteger(Number(customerId)) ||
          Number(customerId) <= 0)
      ) {
        return ResponseHandler.validationError(res, '客户编号无效');
      }
      let from = `FROM ar_invoices i LEFT JOIN customers c ON c.id = i.customer_id
        WHERE i.balance_amount > 0 AND i.status IN ('已确认', '部分付款', '已逾期')`;
      const params = [];
      if (customerId) {
        from += ' AND i.customer_id = ?';
        params.push(Number(customerId));
      }
      if (keyword?.trim()) {
        from += ' AND (i.invoice_number LIKE ? OR c.name LIKE ?)';
        const pattern = `%${keyword.trim().slice(0, 100)}%`;
        params.push(pattern, pattern);
      }
      let query = `SELECT i.id, i.invoice_number, i.customer_id, c.name AS customer_name,
        i.invoice_date, i.due_date, i.total_amount, i.paid_amount, i.balance_amount, i.currency_code, i.exchange_rate, i.status
        ${from} ORDER BY i.due_date ASC, i.id ASC`;
      // 无分页参数时保留 PC 原有的数组合同；手机明确请求分页和总量。
      const paged =
        req.query.page !== undefined ||
        req.query.pageSize !== undefined ||
        req.query.limit !== undefined;
      const pagination = parsePagination(req.query.page, req.query.pageSize || req.query.limit, {
        maxPageSize: 100,
      });
      let total;
      if (paged) {
        if (!Number.isSafeInteger(pagination.offset))
          return ResponseHandler.validationError(res, '页码无效');
        const [[count]] = await db.pool.execute(`SELECT COUNT(*) AS total ${from}`, params);
        total = Number(count.total);
        query += ` LIMIT ${pagination.limit} OFFSET ${pagination.offset}`;
      }
      const [invoices] = await db.pool.execute(query, params);

      const mapped = (invoices || []).map((row) => {
        const api = toInvoiceApi(row, 'ar');
        api.amount = api.totalAmount;
        api.balance = api.balanceAmount;
        return api;
      });
      if (paged)
        return ResponseHandler.paginated(res, mapped, total, pagination.page, pagination.pageSize);
      return ResponseHandler.success(res, mapped, '获取未付清发票成功');
    } catch (error) {
      logger.error('获取未付清发票失败:', error);
      return ResponseHandler.error(res, '获取未付清发票失败', 'SERVER_ERROR', 500, error);
    }
  },
};

module.exports = arController;
