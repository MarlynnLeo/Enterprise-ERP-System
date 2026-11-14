const { logger } = require('../../utils/logger');
const { getAccountIdByCode } = require('../../services/finance/postingContext');
const db = require('../../config/db');
const financeModel = require('../finance');
const { accountingConfig } = require('../../config/accountingConfig');
const {
  DOCUMENT_TYPES,
  DOCUMENT_TYPE_MAPPING,
  BANK_BACKED_PAYMENT_METHODS,
} = require('../../constants/financeConstants');
const DocumentLinkService = require('../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const VoucherReversalService = require('../../services/finance/VoucherReversalService');
const SettlementCashService = require('../../services/finance/SettlementCashService');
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

const { linkBankTransactionToVoucher, buildReceiptGlEntry } = require('./shared');

const methods = {
  /**
   * 创建收款记录
   * @param {Object|null} externalConnection 可选外层事务连接（批量收款时复用）
   */
  createReceipt: async (receiptData, receiptItems, externalConnection = null) => {
    receiptData = {
      ...receiptData,
      payment_method: normalizeSettlementPaymentMethod(receiptData.payment_method),
    };
    const isExternalTransaction = !!externalConnection;
    let connection = externalConnection;
    try {
      if (!isExternalTransaction) {
        connection = await db.getConnection();
        await connection.beginTransaction();
      }

      const {
        prepareSettlementCurrency,
        buildUsdSettlementLines,
      } = require('../../services/finance/settlementCurrency');
      const fx = await prepareSettlementCurrency(connection, 'ar', receiptData, receiptItems);

      if (
        BANK_BACKED_PAYMENT_METHODS.has(receiptData.payment_method) &&
        !receiptData.bank_account_id
      ) {
        throw new Error(`${receiptData.payment_method}必须选择收款账户`);
      }

      // 插入收款记录
      const [result] = await connection.execute(
        `INSERT INTO ar_receipts
        (receipt_number, customer_id, receipt_date, total_amount,
         payment_method, reference_number, bank_account_id, notes, created_by, refund_request_id, idempotency_key, idempotency_hash, currency_code, exchange_rate, base_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          receiptData.receipt_number,
          receiptData.customer_id,
          receiptData.receipt_date,
          receiptData.total_amount,
          receiptData.payment_method,
          receiptData.reference_number || null,
          receiptData.bank_account_id || null,
          receiptData.notes || null,
          receiptData.created_by || null,
          receiptData.refund_request_id || null,
          receiptData.idempotency_key ?? null,
          receiptData.idempotency_hash ?? null,
          fx.currencyCode,
          fx.exchangeRate,
          fx.baseAmount,
        ]
      );

      const receiptId = result.insertId;
      let bankTransactionId = null;
      let glEntryId = null;
      let glEntryNumber = null;
      const linkedInvoices = [];

      const sortedReceiptItems = [...receiptItems].sort(
        (a, b) => Number(a.invoice_id) - Number(b.invoice_id)
      );
      const requestedTotalCents = toCents(receiptData.total_amount);
      const itemsTotalCents = sortedReceiptItems.reduce(
        (sum, item) => sum + toCents(item.amount),
        0
      );
      if (requestedTotalCents !== itemsTotalCents) {
        throw new Error('收款单总金额必须等于收款明细金额合计（不含折扣）');
      }

      // 插入收款明细并更新发票状态
      // totalCashCents = 实际到账；totalSettlementCents = 核销额（到账+折扣）
      let totalCashCents = 0;
      let totalSettlementCents = 0;
      let totalDiscountCents = 0;
      for (const item of sortedReceiptItems) {
        const invoice = fx.invoices.get(Number(item.invoice_id));
        if (Number(invoice.customer_id) !== Number(receiptData.customer_id)) {
          throw new Error('收付款往来单位与发票不一致');
        }
        linkedInvoices.push({ id: invoice.id, invoice_number: invoice.invoice_number });
        assertInvoiceSettlementsEligible(invoice.status, `发票 ${invoice.invoice_number}`);

        const line = receiptData.is_refund
          ? parseRefundLine(item, invoice, 'sales_return')
          : parseSettlementLine(item);
        if (!receiptData.is_refund)
          assertWithinBalance(
            line.settlementCents,
            toCents(invoice.balance_amount),
            `发票 ${invoice.invoice_number} 收款核销金额`
          );

        await connection.execute(
          'INSERT INTO ar_receipt_items (receipt_id, invoice_id, amount, discount_amount, base_settlement_amount) VALUES (?, ?, ?, ?, ?)',
          [
            receiptId,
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
          'UPDATE ar_invoices SET paid_amount = ?, balance_amount = ?, status = ? WHERE id = ?',
          [newPaidAmount, newBalanceAmount, newStatus, item.invoice_id]
        );

        totalCashCents += line.cashCents;
        totalSettlementCents += line.settlementCents;
        totalDiscountCents += line.discountCents;
      }

      const totalPaid = fromCents(totalCashCents);
      const totalSettlement = fromCents(totalSettlementCents);
      const totalDiscount = fromCents(totalDiscountCents);

      // 如果是银行类收款且有实际到账金额，更新银行账户余额并创建银行交易记录
      if (BANK_BACKED_PAYMENT_METHODS.has(receiptData.payment_method) && totalCashCents !== 0) {
        const [bankAccounts] = await connection.execute(
          'SELECT id, account_number, account_name, bank_name, branch_name, currency_code, current_balance, opening_balance, account_type, is_active, contact_person, contact_phone, notes, created_at, updated_at, created_by, updated_by, last_transaction_date FROM bank_accounts WHERE id = ? FOR UPDATE',
          [receiptData.bank_account_id]
        );

        if (bankAccounts.length === 0) {
          throw new Error('银行账户不存在或已停用');
        }

        const bankAccount = bankAccounts[0];
        if (String(bankAccount.currency_code || 'CNY').toUpperCase() !== fx.currencyCode) {
          throw new Error(
            `银行账户 "${bankAccount.account_name}" 币种与发票币种不一致，不能用于收款`
          );
        }
        if (!isTruthyFlag(bankAccount.is_active)) {
          throw new Error(`银行账户 "${bankAccount.account_name}" 已被冻结，无法用于收款`);
        }

        if (totalCashCents < 0)
          assertBankBalanceSufficient(toCents(bankAccount.current_balance), -totalCashCents);

        // 创建银行交易记录（仅实收金额，不含折扣）
        const [bankTransactionResult] = await connection.execute(
          `INSERT INTO bank_transactions
          (transaction_number, bank_account_id, transaction_date, transaction_type,
          amount, reference_number, description, is_reconciled, related_party,
          related_invoice_id, related_invoice_type, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            receiptData.receipt_number,
            receiptData.bank_account_id,
            receiptData.receipt_date,
            totalPaid < 0 ? '转出' : '转入',
            Math.abs(totalPaid),
            receiptData.reference_number || null,
            `${receiptData.is_refund ? '客户退货退款' : '应收账款收款'} - 客户: ${receiptData.customer_name || '未知客户'}` +
              (sortedReceiptItems.length > 1 ? ` (含${sortedReceiptItems.length}张发票)` : '') +
              (totalDiscountCents > 0 ? `；折扣 ${totalDiscount}` : ''),
            false,
            receiptData.customer_name || '未知客户',
            sortedReceiptItems[0]?.invoice_id || null,
            'AR',
            'approved',
          ]
        );
        bankTransactionId = bankTransactionResult.insertId;

        // 以流水 SSOT 重算余额，避免增量加减漂移
        const BankBalanceService = require('../../services/business/BankBalanceService');
        await BankBalanceService.syncAccountBalance(connection, receiptData.bank_account_id);

        logger.info(`[AR收款] 银行账户余额已按流水重算: ${bankAccount.account_name}`);
      }

      const glEntry = await buildReceiptGlEntry(connection, receiptData);
      // 创建收款会计分录
      if (glEntry) {
        const entryData = {
          entry_number: glEntry.entry_number,
          entry_date: receiptData.receipt_date,
          posting_date: receiptData.receipt_date,
          document_type: DOCUMENT_TYPE_MAPPING.SALES_COLLECTION,
          document_number: receiptData.receipt_number,
          period_id: glEntry.period_id,
          description: `客户 ${receiptData.customer_name} ${receiptData.is_refund ? '退款' : '收款'}`,
          created_by: glEntry.created_by,
          status: 'posted',
          is_posted: 1,
        };

        // 收款分录：借银行(实收) + 借财务费用(折扣) = 贷应收账款(核销额)
        let entryItems = [];
        if (totalCashCents !== 0) {
          entryItems.push({
            account_id: glEntry.bank_account_id,
            debit_amount: totalPaid,
            credit_amount: 0,
            description: `收款 - 收款单号: ${receiptData.receipt_number}`,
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
            debit_amount: totalDiscount,
            credit_amount: 0,
            description: `现金折扣 - 收款单号: ${receiptData.receipt_number}`,
          });
        }
        entryItems.push({
          account_id: glEntry.receivable_account_id,
          customer_id: receiptData.customer_id,
          debit_amount: 0,
          credit_amount: totalSettlement,
          description: `应收账款减少 - 收款单号: ${receiptData.receipt_number}`,
        });

        if (fx.currencyCode === 'USD') {
          entryItems = buildUsdSettlementLines(fx, {
            kind: 'ar',
            bankAccountId: glEntry.bank_account_id,
            paymentMethod: receiptData.payment_method,
          });
        } else {
          entryItems = entryItems.map((item) => ({
            ...item,
            settlement_method: receiptData.payment_method,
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

      if (receiptData.payment_method === '现金') {
        await SettlementCashService.create(connection, {
          kind: 'ar',
          settlementId: receiptId,
          number: receiptData.receipt_number,
          date: receiptData.receipt_date,
          amount: totalPaid,
          counterparty: receiptData.customer_name,
          userId: receiptData.created_by,
          entryId: glEntryId,
          entryNumber: glEntryNumber,
        });
      }

      for (const invoice of linkedInvoices) {
        await DocumentLinkService.tryAutoLink(
          DocType.AR_INVOICE,
          invoice.id,
          invoice.invoice_number,
          DocType.AR_RECEIPT,
          receiptId,
          receiptData.receipt_number,
          receiptData.created_by || null,
          connection
        );
      }
      if (glEntryId) {
        await DocumentLinkService.tryAutoLink(
          DocType.AR_RECEIPT,
          receiptId,
          receiptData.receipt_number,
          DocType.FINANCE_VOUCHER,
          glEntryId,
          glEntryNumber,
          glEntry.created_by,
          connection
        );
      }
      if (bankTransactionId) {
        await DocumentLinkService.tryAutoLink(
          DocType.AR_RECEIPT,
          receiptId,
          receiptData.receipt_number,
          DocType.BANK_TRANSACTION,
          bankTransactionId,
          receiptData.receipt_number,
          receiptData.created_by || null,
          connection
        );
      }
      if (bankTransactionId && glEntryId) {
        await linkBankTransactionToVoucher(
          connection,
          bankTransactionId,
          receiptData.receipt_number,
          glEntryId,
          receiptData.created_by || glEntry?.created_by || null
        );
      }

      if (!isExternalTransaction) {
        await connection.commit();
      }

      return receiptId;
    } catch (error) {
      logger.error('创建收款记录失败:', error);
      if (!isExternalTransaction && connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          logger.error('事务回滚失败:', rollbackError);
        }
      }
      throw error;
    } finally {
      if (!isExternalTransaction && connection) {
        try {
          connection.release();
        } catch (releaseError) {
          logger.error('释放数据库连接失败:', releaseError);
        }
      }
    }
  },

  /**
   * 获取收款记录
   */
  getReceiptById: async (id) => {
    let connection;
    try {
      // 获取收款记录
      connection = await db.getConnection();
      const [receipts] = await connection.execute(
        `SELECT r.id, r.receipt_number, r.customer_id, r.receipt_date, r.total_amount, r.payment_method, r.reference_number, r.bank_account_id, r.notes, r.status, r.voided_at, r.voided_by, r.void_reason, r.created_by, r.updated_by, r.created_at, r.updated_at, r.refund_request_id, r.currency_code, r.exchange_rate, r.base_amount, r.idempotency_key, r.idempotency_hash, c.name as customer_name, b.account_name as bank_account_name, COALESCE(u.real_name, u.username) as voided_by_name
         FROM ar_receipts r
         LEFT JOIN customers c ON r.customer_id = c.id
         LEFT JOIN bank_accounts b ON r.bank_account_id = b.id
         LEFT JOIN users u ON r.voided_by = u.id
         WHERE r.id = ?`,
        [id]
      );

      if (receipts.length === 0) {
        return null;
      }

      const receipt = receipts[0];

      // 获取收款明细
      const [items] = await connection.execute(
        `SELECT ri.id, ri.receipt_id, ri.invoice_id, ri.amount, ri.discount_amount, ri.created_at, ri.base_settlement_amount, i.invoice_number
         FROM ar_receipt_items ri
         LEFT JOIN ar_invoices i ON ri.invoice_id = i.id
         WHERE ri.receipt_id = ?`,
        [id]
      );

      receipt.items = items;

      return receipt;
    } catch (error) {
      logger.error('获取收款记录失败:', error);
      throw error;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 获取收款记录列表
   */
  getReceipts: async (filters = {}, page = 1, pageSize = 20) => {
    let connection;
    try {
      // 限制一次获取的数据量
      const actualPageSize = Math.min(Math.max(parseInt(pageSize, 10) || 20, 1), 100);

      const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };

      let query = `
        SELECT r.id, r.receipt_number, r.customer_id, r.receipt_date, r.total_amount, r.payment_method, r.reference_number, r.bank_account_id, r.notes, r.status, r.voided_at, r.voided_by, r.void_reason, r.created_by, r.updated_by, r.created_at, r.updated_at, r.refund_request_id, r.currency_code, r.exchange_rate, r.base_amount, r.idempotency_key, r.idempotency_hash, c.name as customer_name,
               (SELECT i.invoice_number
                FROM ar_receipt_items ri
                LEFT JOIN ar_invoices i ON ri.invoice_id = i.id
                WHERE ri.receipt_id = r.id LIMIT 1) as invoice_number
        FROM ar_receipts r
        LEFT JOIN customers c ON r.customer_id = c.id
        ${scopeClause.join || ''}
        WHERE 1=1
      `;
      const params = [];

      // 添加过滤条件
      if (filters.receipt_number) {
        query += ' AND r.receipt_number LIKE ?';
        params.push(`%${filters.receipt_number}%`);
      }

      if (filters.keyword) {
        query += ` AND (r.receipt_number LIKE ? OR c.name LIKE ? OR EXISTS (
          SELECT 1 FROM ar_receipt_items ri
          JOIN ar_invoices i ON ri.invoice_id = i.id
          WHERE ri.receipt_id = r.id AND i.invoice_number LIKE ?
        ))`;
        const keyword = `%${filters.keyword}%`;
        params.push(keyword, keyword, keyword);
      }

      if (filters.customer_id) {
        query += ' AND r.customer_id = ?';
        params.push(filters.customer_id);
      }

      if (filters.customer_name) {
        query += ' AND c.name LIKE ?';
        params.push(`%${filters.customer_name}%`);
      }

      if (filters.start_date && filters.end_date) {
        query += ' AND r.receipt_date BETWEEN ? AND ?';
        params.push(filters.start_date, filters.end_date);
      } else if (filters.start_date) {
        query += ' AND r.receipt_date >= ?';
        params.push(filters.start_date);
      } else if (filters.end_date) {
        query += ' AND r.receipt_date <= ?';
        params.push(filters.end_date);
      }

      if (filters.payment_method) {
        query += ' AND r.payment_method = ?';
        params.push(filters.payment_method);
      }

      // 添加状态筛选
      if (filters.status) {
        query += ' AND r.status = ?';
        params.push(filters.status);
      }

      // 按发票编号过滤（通过关联表查询）
      if (filters.invoice_number) {
        query += ` AND EXISTS (
          SELECT 1 FROM ar_receipt_items ri
          JOIN ar_invoices i ON ri.invoice_id = i.id
          WHERE ri.receipt_id = r.id AND i.invoice_number = ?
        )`;
        params.push(filters.invoice_number);
      }

      if (scopeClause.where) {
        query += scopeClause.where;
        params.push(...(scopeClause.params || []));
      }

      // 使用直接拼接进行分页（LIMIT/OFFSET已经过严格验证）
      const limit = parseInt(actualPageSize);
      const offset = parseInt((page - 1) * actualPageSize);
      query += ` ORDER BY r.receipt_date DESC, r.id DESC LIMIT ${limit} OFFSET ${offset}`;

      // 使用 query 而不是 execute，避免 LIMIT/OFFSET 参数化问题
      connection = await db.getConnection();
      const [receipts] = await connection.query(query, params);

      // 获取总记录数（与主查询同一过滤 + DataScope）
      let countQuery = `
        SELECT COUNT(*) as total
        FROM ar_receipts r
        LEFT JOIN customers c ON r.customer_id = c.id
        ${scopeClause.join || ''}
        WHERE 1=1
      `;
      const countParams = [];
      if (filters.receipt_number) {
        countQuery += ' AND r.receipt_number LIKE ?';
        countParams.push(`%${filters.receipt_number}%`);
      }
      if (filters.keyword) {
        countQuery += ` AND (r.receipt_number LIKE ? OR c.name LIKE ? OR EXISTS (
          SELECT 1 FROM ar_receipt_items ri
          JOIN ar_invoices i ON ri.invoice_id = i.id
          WHERE ri.receipt_id = r.id AND i.invoice_number LIKE ?
        ))`;
        const keyword = `%${filters.keyword}%`;
        countParams.push(keyword, keyword, keyword);
      }
      if (filters.customer_id) {
        countQuery += ' AND r.customer_id = ?';
        countParams.push(filters.customer_id);
      }
      if (filters.customer_name) {
        countQuery += ' AND c.name LIKE ?';
        countParams.push(`%${filters.customer_name}%`);
      }
      if (filters.start_date && filters.end_date) {
        countQuery += ' AND r.receipt_date BETWEEN ? AND ?';
        countParams.push(filters.start_date, filters.end_date);
      } else if (filters.start_date) {
        countQuery += ' AND r.receipt_date >= ?';
        countParams.push(filters.start_date);
      } else if (filters.end_date) {
        countQuery += ' AND r.receipt_date <= ?';
        countParams.push(filters.end_date);
      }
      if (filters.payment_method) {
        countQuery += ' AND r.payment_method = ?';
        countParams.push(filters.payment_method);
      }
      if (filters.status) {
        countQuery += ' AND r.status = ?';
        countParams.push(filters.status);
      }
      if (filters.invoice_number) {
        countQuery += ` AND EXISTS (
          SELECT 1 FROM ar_receipt_items ri
          JOIN ar_invoices i ON ri.invoice_id = i.id
          WHERE ri.receipt_id = r.id AND i.invoice_number = ?
        )`;
        countParams.push(filters.invoice_number);
      }
      if (scopeClause.where) {
        countQuery += scopeClause.where;
        countParams.push(...(scopeClause.params || []));
      }

      const [countResult] = await connection.execute(countQuery, countParams);
      const total = countResult[0].total;

      return {
        receipts,
        pagination: {
          total,
          page,
          pageSize: actualPageSize,
          totalPages: Math.ceil(total / actualPageSize),
        },
      };
    } catch (error) {
      logger.error('获取收款记录列表失败:', error);
      throw error;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 作废收款记录
   * @param {number} receiptId - 收款记录ID
   * @param {Object} voidData - 作废信息
   * @param {number} voidData.voided_by - 作废人ID
   * @param {string} voidData.void_reason - 作废原因
   */
  voidReceipt: async (receiptId, voidData) => {
    let connection = null;
    try {
      connection = await db.getConnection();
      await connection.beginTransaction();
      const voidedBy = Number.parseInt(voidData.voided_by, 10);
      if (!Number.isInteger(voidedBy) || voidedBy <= 0) {
        throw new Error('voided_by must be a positive integer');
      }

      // 1. 获取收款记录详情
      const [receipts] = await connection.execute(
        `SELECT r.id, r.receipt_number, r.customer_id, r.receipt_date, r.total_amount, r.payment_method, r.reference_number, r.bank_account_id, r.notes, r.status, r.voided_at, r.voided_by, r.void_reason, r.created_by, r.updated_by, r.created_at, r.updated_at, r.refund_request_id, r.currency_code, r.exchange_rate, r.base_amount, r.idempotency_key, r.idempotency_hash, ri.invoice_id, ri.amount as item_amount, ri.discount_amount as item_discount_amount
         FROM ar_receipts r
         LEFT JOIN ar_receipt_items ri ON r.id = ri.receipt_id
         WHERE r.id = ?
         FOR UPDATE`,
        [receiptId]
      );

      if (receipts.length === 0) {
        throw new Error('收款记录不存在');
      }

      const receipt = receipts[0];
      let originalBankTransactionId = null;
      const reversalDate = currentDateString();
      let originalBankTransactionNumber = null;
      let reversalBankTransactionId = null;
      let reversalBankTransactionNumber = null;
      const reversalEntries = [];

      // 2. 验证状态（只能作废正常状态的记录）
      if (receipt.status === 'void') {
        throw new Error('该收款记录已经作废，无法重复作废');
      }

      // 3. 更新收款记录状态为作废
      await connection.execute(
        `UPDATE ar_receipts
         SET status = 'void',
             voided_at = NOW(),
             voided_by = ?,
             void_reason = ?
         WHERE id = ?`,
        [voidedBy, voidData.void_reason, receiptId]
      );

      // 4. 恢复关联发票的余额和状态（核销额 = 实收 + 折扣）
      for (const item of receipts) {
        if (!item.invoice_id) continue;

        const [invoices] = await connection.execute(
          'SELECT id, invoice_number, customer_invoice_number, customer_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate, paid_amount, balance_amount, currency_code, exchange_rate, status, terms, notes, source_type, source_id, created_by, updated_by, created_at, updated_at FROM ar_invoices WHERE id = ? FOR UPDATE',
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
          'UPDATE ar_invoices SET paid_amount = ?, balance_amount = ?, status = ? WHERE id = ?',
          [newPaidAmount, newBalanceAmount, newStatus, item.invoice_id]
        );

        logger.info(`[作废收款] 已恢复发票 ${invoice.invoice_number} 的余额: ${newBalanceAmount}`);
      }

      // 5. 如果有银行交易记录，创建冲销交易
      if (
        toCents(receipt.total_amount) !== 0 &&
        receipt.bank_account_id &&
        BANK_BACKED_PAYMENT_METHODS.has(receipt.payment_method)
      ) {
        try {
          const [bankAccounts] = await connection.execute(
            'SELECT id FROM bank_accounts WHERE id = ? FOR UPDATE',
            [receipt.bank_account_id]
          );
          if (bankAccounts.length === 0) {
            throw new Error('收款账户不存在，无法冲销银行交易');
          }

          // 获取原银行交易记录
          const [bankTxs] = await connection.execute(
            `SELECT id, transaction_number, bank_account_id, transaction_date, transaction_type, amount, reference_number, description, is_reconciled, reconciliation_date, related_party, created_at, updated_at, created_by, updated_by, related_invoice_id, related_invoice_type, tax_return_id, gl_entry_id, audit_status, auditor_id, audit_time, audit_remark, submitted_by, submitted_at, reconcile_confirmed_by, reconcile_confirmed_at, status, approved_by, approved_at, reject_reason, category, payment_method FROM bank_transactions
             WHERE transaction_number = ? AND bank_account_id = ?
             LIMIT 1
             FOR UPDATE`,
            [receipt.receipt_number, receipt.bank_account_id]
          );

          if (bankTxs.length === 0) {
            throw new Error(
              `未找到收款单 ${receipt.receipt_number} 对应的银行流水，无法作废（资金类收款必须有银行链路）`
            );
          }

          const originalTx = bankTxs[0];
          if (isTruthyFlag(originalTx.is_reconciled)) {
            throw new Error('关联银行流水已对账，请先取消对账后再作废收款');
          }

          originalBankTransactionId = originalTx.id;
          originalBankTransactionNumber = originalTx.transaction_number;
          reversalBankTransactionNumber = `${receipt.receipt_number}-VOID`;

          // 创建冲销交易（转出）
          const [reversalBankTxResult] = await connection.execute(
            `INSERT INTO bank_transactions
             (transaction_number, bank_account_id, transaction_date, transaction_type,
             amount, reference_number, description, is_reconciled, related_party, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              reversalBankTransactionNumber,
              receipt.bank_account_id,
              reversalDate,
              Number(receipt.total_amount) < 0 ? '转入' : '转出',
              Math.abs(Number(receipt.total_amount)),
              receipt.receipt_number,
              `冲销收款记录 - 原因: ${voidData.void_reason}`,
              false,
              originalTx.related_party || '',
              'approved',
            ]
          );
          reversalBankTransactionId = reversalBankTxResult.insertId;

          const BankBalanceService = require('../../services/business/BankBalanceService');
          await BankBalanceService.syncAccountBalance(connection, receipt.bank_account_id);

          logger.info('[作废收款] 已创建冲销银行交易并按流水重算余额');
        } catch (err) {
          logger.error(`[作废收款] 冲销银行交易失败: ${err.message}`);
          throw new Error(`冲销银行交易失败: ${err.message}`, { cause: err });
        }
      }

      // 6. 按单据链路冲销关联总账凭证（规范 document_type = collection）
      try {
        const reversed = await VoucherReversalService.reverseBusinessVouchers(connection, {
          sourceType: 'ar_receipt',
          sourceId: receiptId,
          documentNumber: receipt.receipt_number,
          documentType: DOCUMENT_TYPES.COLLECTION,
          voidedBy,
          reason: `冲销收款凭证 - 原因: ${voidData.void_reason}`,
          entryDate: reversalDate,
        });
        for (const item of reversed) {
          reversalEntries.push(item);
        }
      } catch (err) {
        logger.error(`[作废收款] 冲销GL凭证失败: ${err.message}`);
        throw new Error(`冲销GL凭证失败: ${err.message}`, { cause: err });
      }

      if (receipt.payment_method === '现金') {
        await SettlementCashService.reverse(connection, {
          kind: 'ar',
          settlementId: receiptId,
          number: receipt.receipt_number,
          date: reversalDate,
          amount: receipt.total_amount,
          userId: voidedBy,
          reason: voidData.void_reason,
          reversalEntries,
        });
      }

      for (const reversalEntry of reversalEntries) {
        await DocumentLinkService.tryAutoLink(
          DocType.AR_RECEIPT,
          receiptId,
          receipt.receipt_number,
          DocType.FINANCE_VOUCHER,
          reversalEntry.entryId,
          reversalEntry.entryNumber,
          voidedBy,
          connection
        );
      }

      if (reversalBankTransactionId) {
        await DocumentLinkService.tryAutoLink(
          DocType.AR_RECEIPT,
          receiptId,
          receipt.receipt_number,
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
              remark: 'AR receipt void reversal',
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
      logger.info(`[作废收款] 收款记录 ${receipt.receipt_number} 已成功作废`);

      return true;
    } catch (error) {
      if (connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          logger.error('事务回滚失败:', rollbackError);
        }
      }
      logger.error('作废收款记录失败:', error);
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
