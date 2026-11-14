const { logger } = require('../../utils/logger');
const { getAccountIdByCode } = require('../../services/finance/postingContext');
const db = require('../../config/db');
const financeModel = require('../finance');
const {
  DOCUMENT_TYPES,
  DOCUMENT_TYPE_MAPPING,
  BANK_BACKED_PAYMENT_METHODS,
} = require('../../constants/financeConstants');
const DocumentLinkService = require('../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const VoucherReversalService = require('../../services/finance/VoucherReversalService');
const SettlementCashService = require('../../services/finance/SettlementCashService');
const { accountingConfig } = require('../../config/accountingConfig');
const { parsePagination } = require('../../utils/safePagination');
const { currentDateString } = require('../../utils/dateUtils');
const {
  toCents,
  fromCents,
  parseSettlementLine,
  parseRefundLine,
  assertWithinBalance,
  assertBankBalanceSufficient,
  invoiceStatusAfterSettlement,
  isTruthyFlag,
  assertInvoiceSettlementsEligible,
  normalizeSettlementPaymentMethod,
} = require('../../utils/finance/settlementMath');

const { linkBankTransactionToVoucher, buildPaymentGlEntry } = require('./shared');

const methods = {
  /**
   * 创建付款记录
   */
  /**
   * 创建付款记录
   * @param {Object|null} externalConnection 可选外层事务连接（批量付款时复用）
   */
  createPayment: async (paymentData, paymentItems, externalConnection = null) => {
    paymentData = {
      ...paymentData,
      payment_method: normalizeSettlementPaymentMethod(paymentData.payment_method),
    };
    const isExternalTransaction = !!externalConnection;
    const connection = externalConnection || (await db.pool.getConnection());
    try {
      if (!isExternalTransaction) {
        await connection.beginTransaction();
      }

      const {
        prepareSettlementCurrency,
        buildUsdSettlementLines,
      } = require('../../services/finance/settlementCurrency');
      const fx = await prepareSettlementCurrency(connection, 'ap', paymentData, paymentItems);

      // 大额付款审批钩子
      const PaymentApprovalGuard = require('../../services/finance/PaymentApprovalGuard');
      const payAmount = Array.isArray(paymentItems)
        ? paymentItems.reduce((s, it) => s + Number(it.amount || it.payment_amount || 0), 0)
        : Number(paymentData.amount || paymentData.total_amount || 0);
      const paymentApproval = paymentData.is_refund
        ? { approvalId: null }
        : await PaymentApprovalGuard.assertPayable({
            amount: fx.currencyCode === 'USD' ? Number(fx.baseAmount) : payAmount,
            approvalId: paymentData.approval_id || paymentData.approvalId,
            approvalNo: paymentData.approval_no || paymentData.approvalNo,
            supplierId: paymentData.supplier_id,
            invoiceIds: (paymentItems || []).map((item) => item.invoice_id),
            serverAdminOverride: paymentData.server_admin_override === true,
            connection,
          });

      const approvalId = paymentApproval.approvalId || null;

      if (
        BANK_BACKED_PAYMENT_METHODS.has(paymentData.payment_method) &&
        !paymentData.bank_account_id
      ) {
        throw new Error(`${paymentData.payment_method}必须选择付款账户`);
      }

      // 插入付款记录
      const [result] = await connection.execute(
        `INSERT INTO ap_payments
        (payment_number, supplier_id, payment_date, total_amount,
         payment_method, reference_number, bank_account_id, notes, created_by, approval_id, refund_request_id, idempotency_key, idempotency_hash, currency_code, exchange_rate, base_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          paymentData.payment_number,
          paymentData.supplier_id,
          paymentData.payment_date,
          paymentData.total_amount,
          paymentData.payment_method,
          paymentData.reference_number || null,
          paymentData.bank_account_id || null,
          paymentData.notes || null,
          paymentData.created_by || null,
          approvalId,
          paymentData.refund_request_id || null,
          paymentData.idempotency_key ?? null,
          paymentData.idempotency_hash ?? null,
          fx.currencyCode,
          fx.exchangeRate,
          fx.baseAmount,
        ]
      );

      const paymentId = result.insertId;
      let bankTransactionId = null;
      let glEntryId = null;
      let glEntryNumber = null;
      const linkedInvoices = [];

      const sortedPaymentItems = [...paymentItems].sort(
        (a, b) => Number(a.invoice_id) - Number(b.invoice_id)
      );
      const requestedTotalCents = toCents(paymentData.total_amount);
      const itemsTotalCents = sortedPaymentItems.reduce(
        (sum, item) => sum + toCents(item.amount),
        0
      );
      if (requestedTotalCents !== itemsTotalCents) {
        throw new Error('付款单总金额必须等于付款明细金额合计（不含折扣）');
      }

      // 插入付款明细并更新发票状态
      // totalCashCents = 实际出账；totalSettlementCents = 核销额（出账+折扣）
      let totalCashCents = 0;
      let totalSettlementCents = 0;
      let totalDiscountCents = 0;
      for (const item of sortedPaymentItems) {
        const invoice = fx.invoices.get(Number(item.invoice_id));
        if (Number(invoice.supplier_id) !== Number(paymentData.supplier_id)) {
          throw new Error('收付款往来单位与发票不一致');
        }
        linkedInvoices.push({ id: invoice.id, invoice_number: invoice.invoice_number });
        assertInvoiceSettlementsEligible(invoice.status, `发票 ${invoice.invoice_number}`);

        if (!paymentData.is_refund) {
          await require('../../services/finance/APPaymentBudgetService').assertInvoiceWithinBudget(
            connection,
            invoice
          );
        }

        const line = paymentData.is_refund
          ? parseRefundLine(item, invoice, 'purchase_return')
          : parseSettlementLine(item);
        if (!paymentData.is_refund)
          assertWithinBalance(
            line.settlementCents,
            toCents(invoice.balance_amount),
            `发票 ${invoice.invoice_number} 付款核销金额`
          );

        await connection.execute(
          'INSERT INTO ap_payment_items (payment_id, invoice_id, amount, discount_amount, base_settlement_amount) VALUES (?, ?, ?, ?, ?)',
          [
            paymentId,
            item.invoice_id,
            line.cashAmount,
            line.discountAmount,
            fx.allocations.get(Number(item.invoice_id))?.baseAmount ?? line.settlementAmount,
          ]
        );

        const paidAmountCents = toCents(invoice.paid_amount) + line.settlementCents;
        const totalAmountCents = toCents(invoice.total_amount);
        const newPaidAmount = fromCents(paidAmountCents);
        const newBalanceAmount = fromCents(
          totalAmountCents < 0
            ? totalAmountCents - paidAmountCents
            : Math.max(0, totalAmountCents - paidAmountCents)
        );
        const newStatus = invoiceStatusAfterSettlement(paidAmountCents, totalAmountCents);

        await connection.execute(
          'UPDATE ap_invoices SET paid_amount = ?, balance_amount = ?, status = ? WHERE id = ?',
          [newPaidAmount, newBalanceAmount, newStatus, item.invoice_id]
        );

        totalCashCents += line.cashCents;
        totalSettlementCents += line.settlementCents;
        totalDiscountCents += line.discountCents;
      }

      const totalPaid = fromCents(totalCashCents);
      const totalSettlement = fromCents(totalSettlementCents);
      const totalDiscount = fromCents(totalDiscountCents);

      // 如果是银行类付款且有实际出账金额，更新银行账户余额并创建银行交易记录
      if (BANK_BACKED_PAYMENT_METHODS.has(paymentData.payment_method) && totalCashCents !== 0) {
        const [bankAccounts] = await connection.execute(
          'SELECT id, account_number, account_name, bank_name, branch_name, currency_code, current_balance, opening_balance, account_type, is_active, contact_person, contact_phone, notes, created_at, updated_at, created_by, updated_by, last_transaction_date FROM bank_accounts WHERE id = ? FOR UPDATE',
          [paymentData.bank_account_id]
        );

        if (bankAccounts.length === 0) {
          throw new Error('银行账户不存在或已停用');
        }

        const bankAccount = bankAccounts[0];
        if (String(bankAccount.currency_code || 'CNY').toUpperCase() !== fx.currencyCode) {
          throw new Error(
            `银行账户 "${bankAccount.account_name}" 币种与发票币种不一致，不能用于付款`
          );
        }
        if (!isTruthyFlag(bankAccount.is_active)) {
          throw new Error(`银行账户 "${bankAccount.account_name}" 已被冻结，无法用于付款`);
        }

        assertBankBalanceSufficient(toCents(bankAccount.current_balance), totalCashCents);

        // 创建银行交易记录（仅实付金额，不含折扣）
        const [bankTransactionResult] = await connection.execute(
          `INSERT INTO bank_transactions
          (transaction_number, bank_account_id, transaction_date, transaction_type,
          amount, reference_number, description, is_reconciled, related_party,
          related_invoice_id, related_invoice_type, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            paymentData.payment_number,
            paymentData.bank_account_id,
            paymentData.payment_date,
            totalPaid < 0 ? '转入' : '转出',
            Math.abs(totalPaid),
            paymentData.reference_number || null,
            `${paymentData.is_refund ? '供应商退货退款' : '应付账款付款'} - 供应商: ${paymentData.supplier_name || '未知供应商'}` +
              (sortedPaymentItems.length > 1 ? ` (含${sortedPaymentItems.length}张发票)` : '') +
              (totalDiscountCents > 0 ? `；折扣 ${totalDiscount}` : ''),
            false,
            paymentData.supplier_name || '未知供应商',
            sortedPaymentItems[0]?.invoice_id || null,
            'AP',
            'approved',
          ]
        );
        bankTransactionId = bankTransactionResult.insertId;

        const BankBalanceService = require('../../services/business/BankBalanceService');
        await BankBalanceService.syncAccountBalance(connection, paymentData.bank_account_id);

        logger.info(`[AP付款] 银行账户余额已按流水重算: ${bankAccount.account_name}`);
      }

      const glEntry = await buildPaymentGlEntry(connection, paymentData);
      // 创建付款会计分录
      if (glEntry) {
        const entryData = {
          entry_number: glEntry.entry_number,
          entry_date: paymentData.payment_date,
          posting_date: paymentData.payment_date,
          document_type: DOCUMENT_TYPE_MAPPING.PURCHASE_PAYMENT,
          document_number: paymentData.payment_number,
          period_id: glEntry.period_id,
          description: `供应商 ${paymentData.supplier_name} ${paymentData.is_refund ? '退款' : '付款'}`,
          created_by: glEntry.created_by,
          status: 'posted',
          is_posted: 1,
        };

        // 付款分录：借应付(核销额) = 贷银行(实付) + 贷财务费用(折扣冲减)
        let entryItems = [
          {
            account_id: glEntry.payable_account_id,
            supplier_id: paymentData.supplier_id,
            debit_amount: totalSettlement,
            credit_amount: 0,
            description: `应付账款减少 - 付款单号: ${paymentData.payment_number}`,
          },
        ];
        if (totalCashCents !== 0) {
          entryItems.push({
            account_id: glEntry.bank_account_id,
            debit_amount: 0,
            credit_amount: totalPaid,
            description: `付款 - 付款单号: ${paymentData.payment_number}`,
          });
        }
        if (totalDiscountCents > 0) {
          const discountAccountId =
            glEntry.discount_account_id ||
            (await getAccountIdByCode(
              connection,
              accountingConfig.getAccountCode('FINANCE_EXPENSE'),
              '财务费用(现金折扣)'
            ));
          entryItems.push({
            account_id: discountAccountId,
            debit_amount: 0,
            credit_amount: totalDiscount,
            description: `现金折扣 - 付款单号: ${paymentData.payment_number}`,
          });
        }

        if (fx.currencyCode === 'USD') {
          entryItems = buildUsdSettlementLines(fx, {
            kind: 'ap',
            bankAccountId: glEntry.bank_account_id,
            paymentMethod: paymentData.payment_method,
          });
        } else {
          entryItems = entryItems.map((item) => ({
            ...item,
            settlement_method: paymentData.payment_method,
            invoice_number: linkedInvoices.length === 1 ? linkedInvoices[0].invoice_number : null,
          }));
        }

        // Refunds reverse the settlement direction; GL line amounts stay positive.
        for (const item of entryItems) {
          if (item.debit_amount < 0 || item.credit_amount < 0) {
            [item.debit_amount, item.credit_amount] = [-item.credit_amount, -item.debit_amount];
          }
        }

        // 创建会计分录
        glEntryId = await financeModel.createEntry(entryData, entryItems, connection, {
          allowFxRoundingAdjustment: fx.currencyCode === 'USD',
        });
        const [createdEntries] = await connection.execute(
          'SELECT entry_number FROM gl_entries WHERE id = ?',
          [glEntryId]
        );
        glEntryNumber = createdEntries[0]?.entry_number || glEntry.entry_number || null;
        if (bankTransactionId) {
          await connection.execute('UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?', [
            glEntryId,
            bankTransactionId,
          ]);
        }
      }

      if (paymentData.payment_method === '现金') {
        await SettlementCashService.create(connection, {
          kind: 'ap',
          settlementId: paymentId,
          number: paymentData.payment_number,
          date: paymentData.payment_date,
          amount: totalPaid,
          counterparty: paymentData.supplier_name,
          userId: paymentData.created_by,
          entryId: glEntryId,
          entryNumber: glEntryNumber,
        });
      }

      for (const invoice of linkedInvoices) {
        await DocumentLinkService.tryAutoLink(
          DocType.AP_INVOICE,
          invoice.id,
          invoice.invoice_number,
          DocType.AP_PAYMENT,
          paymentId,
          paymentData.payment_number,
          paymentData.created_by || null,
          connection
        );
      }
      if (glEntryId) {
        await DocumentLinkService.tryAutoLink(
          DocType.AP_PAYMENT,
          paymentId,
          paymentData.payment_number,
          DocType.FINANCE_VOUCHER,
          glEntryId,
          glEntryNumber,
          glEntry.created_by,
          connection
        );
      }
      if (bankTransactionId) {
        await DocumentLinkService.tryAutoLink(
          DocType.AP_PAYMENT,
          paymentId,
          paymentData.payment_number,
          DocType.BANK_TRANSACTION,
          bankTransactionId,
          paymentData.payment_number,
          paymentData.created_by || null,
          connection
        );
      }
      if (bankTransactionId && glEntryId) {
        await linkBankTransactionToVoucher(
          connection,
          bankTransactionId,
          paymentData.payment_number,
          glEntryId,
          paymentData.created_by || glEntry?.created_by || null
        );
      }

      if (approvalId) {
        const [approvalUpdate] = await connection.execute(
          `UPDATE finance_payment_approvals
              SET status = 'used', used_at = NOW(), payment_id = ?
            WHERE id = ? AND status = 'approved' AND used_at IS NULL`,
          [paymentId, approvalId]
        );
        if (!approvalUpdate.affectedRows) {
          throw new Error('付款审批已被其他付款使用');
        }
      }

      if (!isExternalTransaction) {
        await connection.commit();
      }
      return paymentId;
    } catch (error) {
      if (!isExternalTransaction) {
        await connection.rollback();
      }
      logger.error('创建付款记录失败:', {
        error: error.message,
        paymentNumber: paymentData.payment_number,
        supplierId: paymentData.supplier_id,
        totalAmount: paymentData.total_amount,
        paymentMethod: paymentData.payment_method,
        stack: error.stack,
      });
      throw error;
    } finally {
      if (!isExternalTransaction) {
        connection.release();
      }
    }
  },

  /**
   * 获取付款记录
   */
  getPaymentById: async (id) => {
    try {
      // 获取付款记录
      const [payments] = await db.pool.execute(
        `SELECT p.id, p.payment_number, p.supplier_id,
                DATE_FORMAT(p.payment_date, '%Y-%m-%d') as payment_date,
                p.total_amount, p.currency_code, p.exchange_rate, p.base_amount, p.payment_method, p.reference_number,
                p.bank_account_id, p.approval_id, p.notes, p.status,
                DATE_FORMAT(p.voided_at, '%Y-%m-%d %H:%i:%s') as voided_at,
                p.voided_by, p.void_reason,
                DATE_FORMAT(p.created_at, '%Y-%m-%d') as created_at,
                s.name as supplier_name, b.account_name as bank_account_name,
                COALESCE(u.real_name, u.username) as voided_by_name
         FROM ap_payments p
         LEFT JOIN suppliers s ON p.supplier_id = s.id
         LEFT JOIN bank_accounts b ON p.bank_account_id = b.id
         LEFT JOIN users u ON p.voided_by = u.id
         WHERE p.id = ?`,
        [id]
      );

      if (payments.length === 0) return null;

      const payment = payments[0];

      // 获取付款明细
      const [items] = await db.pool.execute(
        `SELECT pi.id, pi.payment_id, pi.invoice_id, pi.amount, pi.discount_amount, pi.created_at, pi.base_settlement_amount, i.invoice_number
         FROM ap_payment_items pi
         LEFT JOIN ap_invoices i ON pi.invoice_id = i.id
         WHERE pi.payment_id = ?`,
        [id]
      );

      payment.items = items;

      return payment;
    } catch (error) {
      logger.error('获取付款记录失败:', error);
      throw error;
    }
  },

  /**
   * 获取付款记录列表
   */
  getPayments: async (filters = {}, page = 1, pageSize = 20) => {
    try {
      // 确保page和pageSize是数字
      const pagination = parsePagination(page, pageSize, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });
      const numPage = pagination.page;
      const numPageSize = pagination.pageSize;
      const offset = pagination.offset;

      const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };

      // 构建查询，直接关联供应商表获取供应商名称，并通过付款明细表关联获取发票编号
      let query = `
        SELECT p.id, p.payment_number, p.supplier_id,
               DATE_FORMAT(p.payment_date, '%Y-%m-%d') as payment_date,
               p.total_amount, p.currency_code, p.exchange_rate, p.base_amount, p.payment_method, p.reference_number,
               p.bank_account_id, p.notes, p.status,
               DATE_FORMAT(p.created_at, '%Y-%m-%d') as created_at,
               s.name as supplier_name,
               (SELECT i.invoice_number
                FROM ap_payment_items pi
                JOIN ap_invoices i ON pi.invoice_id = i.id
                WHERE pi.payment_id = p.id
                LIMIT 1) as invoice_number
        FROM ap_payments p
        LEFT JOIN suppliers s ON p.supplier_id = s.id
        ${scopeClause.join || ''}
        WHERE 1=1
      `;

      const params = [];

      // 添加过滤条件
      if (filters.payment_number) {
        query += ' AND p.payment_number LIKE ?';
        params.push(`%${filters.payment_number}%`);
      }

      if (filters.keyword) {
        query += ` AND (p.payment_number LIKE ? OR s.name LIKE ? OR EXISTS (
          SELECT 1 FROM ap_payment_items pi
          JOIN ap_invoices i ON pi.invoice_id = i.id
          WHERE pi.payment_id = p.id AND i.invoice_number LIKE ?
        ))`;
        const keyword = `%${filters.keyword}%`;
        params.push(keyword, keyword, keyword);
      }

      if (filters.supplier_id) {
        query += ' AND p.supplier_id = ?';
        params.push(filters.supplier_id);
      }

      if (filters.supplier_name) {
        query += ' AND s.name LIKE ?';
        params.push(`%${filters.supplier_name}%`);
      }

      if (filters.start_date && filters.end_date) {
        query += ' AND p.payment_date BETWEEN ? AND ?';
        params.push(filters.start_date, filters.end_date);
      } else if (filters.start_date) {
        query += ' AND p.payment_date >= ?';
        params.push(filters.start_date);
      } else if (filters.end_date) {
        query += ' AND p.payment_date <= ?';
        params.push(filters.end_date);
      }

      if (filters.payment_method) {
        query += ' AND p.payment_method = ?';
        params.push(filters.payment_method);
      }

      // 添加状态筛选
      if (filters.status) {
        query += ' AND p.status = ?';
        params.push(filters.status);
      }

      // 按发票编号过滤（通过关联表查询）
      if (filters.invoice_number) {
        query += ` AND EXISTS (
          SELECT 1 FROM ap_payment_items pi
          JOIN ap_invoices i ON pi.invoice_id = i.id
          WHERE pi.payment_id = p.id AND i.invoice_number = ?
        )`;
        params.push(filters.invoice_number);
      }

      if (scopeClause.where) {
        query += scopeClause.where;
        params.push(...(scopeClause.params || []));
      }

      // 使用直接拼接进行分页（LIMIT/OFFSET已经过严格验证）
      query += ` ORDER BY p.payment_date DESC, p.id DESC LIMIT ${numPageSize} OFFSET ${offset}`;

      // 使用 query 而不是 execute，避免 LIMIT/OFFSET 参数化问题
      const [payments] = await db.pool.query(query, params);

      // 获取总记录数（与主查询相同的 JOIN 结构）
      let countQuery = `
        SELECT COUNT(*) as total
        FROM ap_payments p
        LEFT JOIN suppliers s ON p.supplier_id = s.id
        ${scopeClause.join || ''}
        WHERE 1=1
      `;

      const countParams = [];

      // 添加与主查询相同的过滤条件
      if (filters.payment_number) {
        countQuery += ' AND p.payment_number LIKE ?';
        countParams.push(`%${filters.payment_number}%`);
      }
      if (filters.keyword) {
        countQuery += ` AND (p.payment_number LIKE ? OR s.name LIKE ? OR EXISTS (
          SELECT 1 FROM ap_payment_items pi
          JOIN ap_invoices i ON pi.invoice_id = i.id
          WHERE pi.payment_id = p.id AND i.invoice_number LIKE ?
        ))`;
        const keyword = `%${filters.keyword}%`;
        countParams.push(keyword, keyword, keyword);
      }

      if (filters.supplier_id) {
        countQuery += ' AND p.supplier_id = ?';
        countParams.push(filters.supplier_id);
      }

      if (filters.supplier_name) {
        countQuery += ' AND s.name LIKE ?';
        countParams.push(`%${filters.supplier_name}%`);
      }

      if (filters.start_date && filters.end_date) {
        countQuery += ' AND p.payment_date BETWEEN ? AND ?';
        countParams.push(filters.start_date, filters.end_date);
      } else if (filters.start_date) {
        countQuery += ' AND p.payment_date >= ?';
        countParams.push(filters.start_date);
      } else if (filters.end_date) {
        countQuery += ' AND p.payment_date <= ?';
        countParams.push(filters.end_date);
      }

      if (filters.payment_method) {
        countQuery += ' AND p.payment_method = ?';
        countParams.push(filters.payment_method);
      }

      // 添加状态筛选
      if (filters.status) {
        countQuery += ' AND p.status = ?';
        countParams.push(filters.status);
      }

      if (filters.invoice_number) {
        countQuery += ` AND EXISTS (
          SELECT 1 FROM ap_payment_items pi
          JOIN ap_invoices i ON pi.invoice_id = i.id
          WHERE pi.payment_id = p.id AND i.invoice_number = ?
        )`;
        countParams.push(filters.invoice_number);
      }

      if (scopeClause.where) {
        countQuery += scopeClause.where;
        countParams.push(...(scopeClause.params || []));
      }

      const [countResult] = await db.pool.execute(countQuery, countParams);
      const total = countResult[0].total;

      return {
        payments,
        pagination: {
          total,
          page: numPage,
          pageSize: numPageSize,
          totalPages: Math.ceil(total / numPageSize),
        },
      };
    } catch (error) {
      logger.error('获取付款记录列表失败:', error);
      throw error;
    }
  },

  /**
   * 作废付款记录
   * @param {number} paymentId - 付款记录ID
   * @param {Object} voidData - 作废信息
   * @param {number} voidData.voided_by - 作废人ID
   * @param {string} voidData.void_reason - 作废原因
   */
  voidPayment: async (paymentId, voidData) => {
    let connection = null;
    try {
      connection = await db.getConnection();
      await connection.beginTransaction();
      const voidedBy = Number.parseInt(voidData.voided_by, 10);
      if (!Number.isInteger(voidedBy) || voidedBy <= 0) {
        throw new Error('voided_by must be a positive integer');
      }

      // 1. 获取付款记录详情
      const [payments] = await connection.execute(
        `SELECT p.id, p.payment_number, p.supplier_id, p.payment_date, p.total_amount, p.payment_method, p.reference_number, p.bank_account_id, p.notes, p.status, p.voided_at, p.voided_by, p.void_reason, p.created_by, p.updated_by, p.created_at, p.updated_at, p.approval_id, p.refund_request_id, p.currency_code, p.exchange_rate, p.base_amount, p.idempotency_key, p.idempotency_hash, pi.invoice_id, pi.amount as item_amount, pi.discount_amount as item_discount_amount
         FROM ap_payments p
         LEFT JOIN ap_payment_items pi ON p.id = pi.payment_id
         WHERE p.id = ?
         FOR UPDATE`,
        [paymentId]
      );

      if (payments.length === 0) {
        throw new Error('付款记录不存在');
      }

      const payment = payments[0];
      let originalBankTransactionId = null;
      const reversalDate = currentDateString();
      let originalBankTransactionNumber = null;
      let reversalBankTransactionId = null;
      let reversalBankTransactionNumber = null;
      const reversalEntries = [];

      // 2. 验证状态（只能作废正常状态的记录）
      if (payment.status === 'void') {
        throw new Error('该付款记录已经作废，无法重复作废');
      }

      // 3. 更新付款记录状态为作废
      await connection.execute(
        `UPDATE ap_payments
         SET status = 'void',
             voided_at = NOW(),
             voided_by = ?,
             void_reason = ?
         WHERE id = ?`,
        [voidedBy, voidData.void_reason, paymentId]
      );

      // 4. 恢复关联发票的余额和状态（核销额 = 实付 + 折扣）
      for (const item of payments) {
        if (!item.invoice_id) continue;

        const [invoices] = await connection.execute(
          'SELECT id, invoice_number, supplier_invoice_number, supplier_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate, paid_amount, balance_amount, currency_code, exchange_rate, status, terms, notes, created_at, updated_at, source_type, source_id, created_by, updated_by FROM ap_invoices WHERE id = ? FOR UPDATE',
          [item.invoice_id]
        );

        if (invoices.length === 0) continue;

        const invoice = invoices[0];
        const settleBackCents =
          Number(item.item_amount) < 0
            ? toCents(item.item_amount)
            : parseSettlementLine({
                amount: item.item_amount,
                discount_amount: item.item_discount_amount,
              }).settlementCents;
        const paidAmountCents =
          toCents(invoice.total_amount) < 0
            ? Math.min(0, toCents(invoice.paid_amount) - settleBackCents)
            : Math.max(0, toCents(invoice.paid_amount) - settleBackCents);
        const totalAmountCents = toCents(invoice.total_amount);
        const newPaidAmount = fromCents(paidAmountCents);
        const newBalanceAmount = fromCents(
          totalAmountCents < 0
            ? totalAmountCents - paidAmountCents
            : Math.max(0, totalAmountCents - paidAmountCents)
        );
        const newStatus = invoiceStatusAfterSettlement(paidAmountCents, totalAmountCents);

        await connection.execute(
          'UPDATE ap_invoices SET paid_amount = ?, balance_amount = ?, status = ? WHERE id = ?',
          [newPaidAmount, newBalanceAmount, newStatus, item.invoice_id]
        );

        logger.info(`[作废付款] 已恢复发票 ${invoice.invoice_number} 的余额: ${newBalanceAmount}`);
      }

      // 5. 如果有银行交易记录，创建冲销交易
      if (
        toCents(payment.total_amount) !== 0 &&
        payment.bank_account_id &&
        BANK_BACKED_PAYMENT_METHODS.has(payment.payment_method)
      ) {
        try {
          // 余额服务当前读会锁账户全部已审核流水，撤销也必须先锁账户再锁流水。
          const [bankAccounts] = await connection.execute(
            'SELECT id, current_balance FROM bank_accounts WHERE id = ? FOR UPDATE',
            [payment.bank_account_id]
          );
          if (bankAccounts.length === 0) {
            throw new Error('付款账户不存在，无法冲销银行交易');
          }
          if (Number(payment.total_amount) < 0) {
            assertBankBalanceSufficient(
              toCents(bankAccounts[0].current_balance),
              -toCents(payment.total_amount)
            );
          }

          // 获取原银行交易记录
          const [bankTxs] = await connection.execute(
            `SELECT id, transaction_number, bank_account_id, transaction_date, transaction_type, amount, reference_number, description, is_reconciled, reconciliation_date, related_party, created_at, updated_at, created_by, updated_by, related_invoice_id, related_invoice_type, tax_return_id, gl_entry_id, audit_status, auditor_id, audit_time, audit_remark, submitted_by, submitted_at, reconcile_confirmed_by, reconcile_confirmed_at, status, approved_by, approved_at, reject_reason, category, payment_method FROM bank_transactions
             WHERE transaction_number = ? AND bank_account_id = ?
             LIMIT 1
             FOR UPDATE`,
            [payment.payment_number, payment.bank_account_id]
          );

          if (bankTxs.length === 0) {
            throw new Error(
              `未找到付款单 ${payment.payment_number} 对应的银行流水，无法作废（资金类付款必须有银行链路）`
            );
          }

          const originalTx = bankTxs[0];
          if (isTruthyFlag(originalTx.is_reconciled)) {
            throw new Error('关联银行流水已对账，请先取消对账后再作废付款');
          }

          originalBankTransactionId = originalTx.id;
          originalBankTransactionNumber = originalTx.transaction_number;
          reversalBankTransactionNumber = `${payment.payment_number}-VOID`;

          const [reversalBankTxResult] = await connection.execute(
            `INSERT INTO bank_transactions
             (transaction_number, bank_account_id, transaction_date, transaction_type,
             amount, reference_number, description, is_reconciled, related_party, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              reversalBankTransactionNumber,
              payment.bank_account_id,
              reversalDate,
              Number(payment.total_amount) < 0 ? '转出' : '转入',
              Math.abs(Number(payment.total_amount)),
              payment.payment_number,
              `冲销付款记录 - 原因: ${voidData.void_reason}`,
              false,
              originalTx.related_party || '',
              'approved',
            ]
          );
          reversalBankTransactionId = reversalBankTxResult.insertId;

          const BankBalanceService = require('../../services/business/BankBalanceService');
          await BankBalanceService.syncAccountBalance(connection, payment.bank_account_id);

          logger.info('[作废付款] 已创建冲销银行交易并按流水重算余额');
        } catch (err) {
          logger.error(`[作废付款] 冲销银行交易失败: ${err.message}`);
          throw new Error(`冲销银行交易失败: ${err.message}`, { cause: err });
        }
      }

      // 6. 按单据链路冲销关联总账凭证（规范 document_type = payment）
      try {
        const reversed = await VoucherReversalService.reverseBusinessVouchers(connection, {
          sourceType: 'ap_payment',
          sourceId: paymentId,
          documentNumber: payment.payment_number,
          documentType: DOCUMENT_TYPES.PAYMENT,
          voidedBy,
          reason: `冲销付款凭证 - 原因: ${voidData.void_reason}`,
          entryDate: reversalDate,
        });
        for (const item of reversed) {
          reversalEntries.push(item);
        }
      } catch (err) {
        logger.error(`[作废付款] 冲销GL凭证失败: ${err.message}`);
        throw new Error(`冲销GL凭证失败: ${err.message}`, { cause: err });
      }

      if (payment.payment_method === '现金') {
        await SettlementCashService.reverse(connection, {
          kind: 'ap',
          settlementId: paymentId,
          number: payment.payment_number,
          date: reversalDate,
          amount: payment.total_amount,
          userId: voidedBy,
          reason: voidData.void_reason,
          reversalEntries,
        });
      }

      for (const reversalEntry of reversalEntries) {
        await DocumentLinkService.tryAutoLink(
          DocType.AP_PAYMENT,
          paymentId,
          payment.payment_number,
          DocType.FINANCE_VOUCHER,
          reversalEntry.entryId,
          reversalEntry.entryNumber,
          voidedBy,
          connection
        );
      }

      if (reversalBankTransactionId) {
        await DocumentLinkService.tryAutoLink(
          DocType.AP_PAYMENT,
          paymentId,
          payment.payment_number,
          DocType.BANK_TRANSACTION,
          reversalBankTransactionId,
          reversalBankTransactionNumber,
          voidedBy,
          connection
        );

        if (originalBankTransactionId) {
          await DocumentLinkService.createLink(
            {
              source_type: DocType.BANK_TRANSACTION,
              source_id: originalBankTransactionId,
              source_code: originalBankTransactionNumber,
              target_type: DocType.BANK_TRANSACTION,
              target_id: reversalBankTransactionId,
              target_code: reversalBankTransactionNumber,
              link_type: 'related',
              remark: 'AP payment void reversal',
              created_by: voidedBy,
            },
            connection
          );
        }

        if (reversalEntries.length > 0) {
          await connection.execute('UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?', [
            reversalEntries[0].entryId,
            reversalBankTransactionId,
          ]);
          for (const reversalEntry of reversalEntries) {
            await DocumentLinkService.tryAutoLink(
              DocType.BANK_TRANSACTION,
              reversalBankTransactionId,
              reversalBankTransactionNumber,
              DocType.FINANCE_VOUCHER,
              reversalEntry.entryId,
              reversalEntry.entryNumber,
              voidedBy,
              connection
            );
          }
        }
      }

      await connection.commit();
      logger.info(`[作废付款] 付款记录 ${payment.payment_number} 已成功作废`);

      return true;
    } catch (error) {
      if (connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          logger.error('事务回滚失败:', rollbackError);
        }
      }
      logger.error('作废付款记录失败:', error);
      throw error;
    } finally {
      if (connection) {
        try {
          connection.release();
        } catch (releaseError) {
          logger.error('释放数据库连接失败:', releaseError);
        }
      }
    }
  },
};

module.exports = methods;
