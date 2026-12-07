/**
 * cash/Transaction.js
 * @description 银行交易管理模型
 * @date 2026-01-23
 * @version 1.0.0
 */

const { logger } = require('../../utils/logger');
const { requirePositiveMoney: normalizePositiveAmount } = require('../../utils/money');
const { requirePositiveInteger, normalizeDateInput } = require('../finance/helpers');
const {
  getOpenPeriodIdByDate: getOpenAccountingPeriodId,
  getAccountIdByCode: getActiveGlAccountId,
  linkDocumentToVoucher,
} = require('../../services/finance/postingContext');
const { appendTransactionTypeFilter } = require('./filters');
const {
  BANK_INFLOW_TYPES: inflowTypes,
  BANK_OUTFLOW_TYPES: outflowTypes,
  normalizeBankTransactionType,
} = require('../../utils/finance/bankTransactionTypes');
const db = require('../../config/db');
const financeModel = require('../finance');
const { accountingConfig } = require('../../config/accountingConfig');
const { DOCUMENT_TYPE_MAPPING } = require('../../constants/financeConstants');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { toLocalDateString } = require('../../utils/dateUtils');
const { isTruthyFlag } = require('../../utils/finance/settlementMath');
const { assertCnyBankAccount } = require('../../services/finance/BankCurrencyGuard');
const {
  assertManualBankTransaction,
} = require('../../services/finance/BankTransactionSourceGuard');
const BusinessError = require('../../utils/BusinessError');

const EDITABLE_BANK_STATUSES = new Set(['draft', 'rejected']);
const AUDITABLE_BANK_STATUSES = new Set(['pending', 'reviewed']);
const BANK_INFLOW_TYPES = new Set(inflowTypes);
const BANK_OUTFLOW_TYPES = new Set(outflowTypes);

function normalizeStatus(status) {
  return status || 'draft';
}

function getBankBalanceDelta(transactionType, amount) {
  if (BANK_INFLOW_TYPES.has(transactionType)) return amount;
  if (BANK_OUTFLOW_TYPES.has(transactionType)) return -amount;
  logger.error(`未知的银行交易类型: ${transactionType}`);
  throw new Error(`不支持的交易类型: ${transactionType}`);
}

async function lockBankAccounts(connection, accountIds) {
  const accounts = new Map();
  const ids = [...new Set(accountIds.map(Number))].sort((a, b) => a - b);
  for (const accountId of ids) {
    const [rows] = await connection.execute(
      'SELECT id, bank_name, account_name, currency_code, current_balance, is_active FROM bank_accounts WHERE id = ? FOR UPDATE',
      [accountId]
    );
    if (!rows.length) throw new Error('银行账户不存在或已停用');
    accounts.set(accountId, rows[0]);
  }
  return accounts;
}

// Balance synchronization takes the account lock before current-reading its
// journals. Keep every journal mutation in that order too. Account changes lock
// both accounts in ID order, then recheck the journal after acquiring its lock.
async function lockBankTransaction(connection, id, targetAccountId = null) {
  const [locations] = await connection.execute(
    'SELECT bank_account_id FROM bank_transactions WHERE id = ?',
    [id]
  );
  if (!locations.length) throw new Error('银行交易不存在');
  const originalAccountId = Number(locations[0].bank_account_id);
  const accounts = await lockBankAccounts(connection, [
    originalAccountId,
    ...(targetAccountId ? [targetAccountId] : []),
  ]);
  const [rows] = await connection.execute(
    `SELECT bt.id, bt.transaction_number, bt.bank_account_id, bt.transaction_date,
            bt.transaction_type, bt.amount, bt.status, bt.is_reconciled, bt.gl_entry_id,
            bt.created_by, bt.description, bt.reference_number, bt.related_party,
            bt.category, bt.payment_method, bt.related_invoice_id,
            bt.related_invoice_type, bt.tax_return_id
       FROM bank_transactions bt WHERE bt.id = ? FOR UPDATE`,
    [id]
  );
  if (!rows.length) throw new Error('银行交易不存在');
  if (Number(rows[0].bank_account_id) !== originalAccountId) {
    throw Object.assign(new Error('银行交易的账户已变更，请刷新后重试'), {
      code: 'BANK_TRANSACTION_CHANGED',
      statusCode: 400,
    });
  }
  return { transaction: rows[0], accounts };
}

async function applyApprovedTransactionToBalance(connection, transaction, lockedAccount) {
  const amount = normalizePositiveAmount(transaction.amount, 'amount');
  const delta = getBankBalanceDelta(transaction.transaction_type, amount);
  const transactionDate = formatDateOnly(transaction.transaction_date);

  if (!lockedAccount || !isTruthyFlag(lockedAccount.is_active)) {
    throw new Error('银行账户不存在或已停用');
  }

  const currentBalance = Number.parseFloat(lockedAccount.current_balance || 0);
  if (delta < 0 && currentBalance < Math.abs(delta)) {
    throw new Error(
      `账户余额不足，当前余额: ${currentBalance.toFixed(2)}, 交易金额: ${amount.toFixed(2)}`
    );
  }

  await connection.execute(
    'UPDATE bank_accounts SET current_balance = current_balance + ?, last_transaction_date = ? WHERE id = ?',
    [delta, transactionDate, transaction.bank_account_id]
  );

  const [updatedAccount] = await connection.execute(
    'SELECT current_balance FROM bank_accounts WHERE id = ?',
    [transaction.bank_account_id]
  );
  return Number.parseFloat(updatedAccount[0]?.current_balance || 0);
}

function formatDateOnly(value) {
  const text = toLocalDateString(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw new Error('银行交易日期格式不正确');
  }
  return text;
}

function getManualBankContraAccountKey(transaction) {
  const type = transaction.transaction_type;
  const category = transaction.category || '';

  if (type === '利息' || type === 'interest' || category === 'interest_income') {
    return 'OTHER_REVENUE';
  }

  if (category === 'sales_income') {
    return 'SALES_REVENUE';
  }

  if (BANK_INFLOW_TYPES.has(type)) {
    return 'OTHER_REVENUE';
  }

  if (category === 'purchase_expense') {
    return 'PURCHASE_COST';
  }

  if (type === '费用' || type === 'fee') {
    return 'FINANCE_EXPENSE';
  }

  if (BANK_OUTFLOW_TYPES.has(type)) {
    return 'ADMIN_EXPENSE';
  }

  throw new Error(`不支持的交易类型: ${type}`);
}

function getManualBankDocumentType(transactionType) {
  if (transactionType === '利息' || transactionType === 'interest') {
    return DOCUMENT_TYPE_MAPPING.BANK_DEPOSIT;
  }
  if (BANK_INFLOW_TYPES.has(transactionType)) {
    return DOCUMENT_TYPE_MAPPING.BANK_DEPOSIT;
  }
  if (BANK_OUTFLOW_TYPES.has(transactionType)) {
    return DOCUMENT_TYPE_MAPPING.BANK_WITHDRAWAL;
  }
  return DOCUMENT_TYPE_MAPPING.BANK_TRANSFER;
}

async function resolveRequiredBankDepartment(connection, transaction, contraAccountId = null) {
  if (!contraAccountId) {
    await accountingConfig.loadFromDatabase(db);
    const accountKey = getManualBankContraAccountKey(transaction);
    contraAccountId = await getActiveGlAccountId(
      connection,
      accountingConfig.getAccountCode(accountKey),
      accountKey
    );
  }
  const [[contra]] = await connection.execute(
    'SELECT id, has_department FROM gl_accounts WHERE id = ? LOCK IN SHARE MODE',
    [contraAccountId]
  );
  if (Number(contra?.has_department) !== 1) return null;
  const [[creator]] = await connection.execute(
    `SELECT u.department_id, d.id AS active_department_id FROM users u
       LEFT JOIN departments d ON d.id = u.department_id AND d.status = 1
      WHERE u.id = ? LOCK IN SHARE MODE`,
    [transaction.created_by]
  );
  const departmentId = Number(creator?.department_id);
  if (
    !Number.isSafeInteger(departmentId) ||
    departmentId <= 0 ||
    Number(creator?.active_department_id) !== departmentId
  ) {
    throw new BusinessError(
      '该银行交易的记账科目要求部门辅助核算，请先完善制单人的有效所属部门，再提交审核',
      { route: '/system/users', buttonText: '完善制单人所属部门' },
      'BANK_TRANSACTION_DEPARTMENT_REQUIRED',
      400
    );
  }
  return departmentId;
}

async function createApprovedBankTransactionGlEntry(connection, transaction, operatorId) {
  if (transaction.gl_entry_id) {
    const [existing] = await connection.execute(
      'SELECT id, entry_number FROM gl_entries WHERE id = ? LIMIT 1',
      [transaction.gl_entry_id]
    );
    if (existing.length > 0) {
      return { entryId: existing[0].id, entryNumber: existing[0].entry_number };
    }
  }

  const transactionNumber = String(transaction.transaction_number || '').trim();
  if (!transactionNumber) {
    throw new Error('银行交易缺少交易编号，无法生成会计凭证');
  }

  const amount = normalizePositiveAmount(transaction.amount, 'amount');
  const transactionDate = formatDateOnly(transaction.transaction_date);
  const documentType = getManualBankDocumentType(transaction.transaction_type);

  const [existingEntries] = await connection.execute(
    `SELECT id, entry_number
     FROM gl_entries
     WHERE document_type = ?
       AND document_number = ?
       AND (is_reversed IS NULL OR is_reversed = 0)
     LIMIT 1
     FOR UPDATE`,
    [documentType, transactionNumber]
  );
  if (existingEntries.length > 0) {
    await connection.execute('UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?', [
      existingEntries[0].id,
      transaction.id,
    ]);
    await linkDocumentToVoucher(
      connection,
      DocType.BANK_TRANSACTION,
      transaction.id,
      transactionNumber,
      existingEntries[0].id,
      operatorId || transaction.created_by || null
    );
    return { entryId: existingEntries[0].id, entryNumber: existingEntries[0].entry_number };
  }

  await accountingConfig.loadFromDatabase(db);
  const periodId = await getOpenAccountingPeriodId(connection, transactionDate);
  const LeafAccountResolver = require('../../services/finance/LeafAccountResolver');
  const resolvedBankGl = transaction.bank_account_id
    ? await LeafAccountResolver.resolveBankGlAccount(connection, {
        bankAccountId: transaction.bank_account_id,
        paymentMethod: transaction.payment_method,
        accountingConfig,
      })
    : null;
  const bankGlAccountId = resolvedBankGl
    ? Number(resolvedBankGl.id)
    : await getActiveGlAccountId(
        connection,
        accountingConfig.getAccountCode('BANK_DEPOSIT'),
        '银行存款'
      );

  const contraAccountKey = getManualBankContraAccountKey(transaction);
  const rawContraCode = accountingConfig.getAccountCode(contraAccountKey);
  const resolvedContra = await LeafAccountResolver.resolveLeafAccount(connection, {
    accountCode: rawContraCode,
  });
  const contraAccountId = resolvedContra
    ? Number(resolvedContra.id)
    : await getActiveGlAccountId(connection, rawContraCode, contraAccountKey);
  const departmentId = await resolveRequiredBankDepartment(
    connection,
    transaction,
    contraAccountId
  );

  const isInflow = BANK_INFLOW_TYPES.has(transaction.transaction_type);
  const entryItems = isInflow
    ? [
        {
          account_id: bankGlAccountId,
          debit_amount: amount,
          credit_amount: 0,
          description: `银行收款 - ${transaction.description || transactionNumber}`,
        },
        {
          account_id: contraAccountId,
          debit_amount: 0,
          credit_amount: amount,
          description: `银行收款对方 - ${transaction.related_party || transaction.category || ''}`,
        },
      ]
    : [
        {
          account_id: contraAccountId,
          debit_amount: amount,
          credit_amount: 0,
          description: `银行付款对方 - ${transaction.related_party || transaction.category || ''}`,
        },
        {
          account_id: bankGlAccountId,
          debit_amount: 0,
          credit_amount: amount,
          description: `银行付款 - ${transaction.description || transactionNumber}`,
        },
      ];
  if (departmentId) {
    for (const item of entryItems) item.department_id = departmentId;
  }

  const entryId = await financeModel.createEntry(
    {
      entry_date: transactionDate,
      posting_date: transactionDate,
      document_type: documentType,
      document_number: transactionNumber,
      period_id: periodId,
      description: transaction.description || `银行交易: ${transaction.transaction_type}`,
      created_by: operatorId || transaction.created_by,
      status: 'posted',
      is_posted: 1,
    },
    entryItems,
    connection
  );

  await connection.execute('UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?', [
    entryId,
    transaction.id,
  ]);
  const entryNumber = await linkDocumentToVoucher(
    connection,
    DocType.BANK_TRANSACTION,
    transaction.id,
    transactionNumber,
    entryId,
    operatorId || transaction.created_by || null
  );

  return { entryId, entryNumber };
}

function ensureEditableTransaction(transaction) {
  const currentStatus = normalizeStatus(transaction.status);
  if (!EDITABLE_BANK_STATUSES.has(currentStatus)) {
    throw new Error(`Bank transaction status ${currentStatus} cannot be edited or deleted`);
  }
  if (
    transaction.is_reconciled === true ||
    transaction.is_reconciled === 1 ||
    transaction.is_reconciled === '1'
  ) {
    throw new Error('Reconciled bank transactions cannot be edited or deleted');
  }
}

function ensureAuditableTransaction(transaction) {
  const currentStatus = normalizeStatus(transaction.status);
  if (!AUDITABLE_BANK_STATUSES.has(currentStatus)) {
    throw new Error(`Bank transaction status ${currentStatus} cannot be audited`);
  }
}

class BankTransactionModel {
  /**
   * 创建银行交易
   */
  static async createBankTransaction(transactionData) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      // 插入银行交易
      const bankAccountId = requirePositiveInteger(
        transactionData.bank_account_id,
        'bank_account_id'
      );
      const createdBy = requirePositiveInteger(transactionData.created_by, 'created_by');
      const amount = normalizePositiveAmount(transactionData.amount, 'amount');
      const transactionDate = normalizeDateInput(transactionData.transaction_date, '银行交易日期');
      const transactionType = normalizeBankTransactionType(transactionData.transaction_type);
      // 创建只能进入草稿，禁止通过请求载荷绕过提交/复核流程。
      const initialStatus = 'draft';

      const bankAccount = (await lockBankAccounts(connection, [bankAccountId])).get(bankAccountId);
      if (!isTruthyFlag(bankAccount.is_active)) {
        throw new Error(`银行账户 "${bankAccount.account_name}" 已停用`);
      }
      assertCnyBankAccount(bankAccount, '手工银行交易');

      let transactionNumber = String(transactionData.transaction_number || '').trim();
      if (!transactionNumber) {
        const CodeGeneratorService = require('../../services/business/CodeGeneratorService');
        transactionNumber = await CodeGeneratorService.nextCode('bank_transaction', connection);
      }

      const [result] = await connection.execute(
        `INSERT INTO bank_transactions
        (transaction_number, bank_account_id, transaction_date, transaction_type,
         amount, reference_number, description, is_reconciled,
         reconciliation_date, related_party, category, payment_method, created_by, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          transactionNumber,
          bankAccountId,
          transactionDate,
          transactionType,
          amount,
          transactionData.reference_number || null,
          transactionData.description || null,
          false,
          null,
          transactionData.related_party || null,
          transactionData.category || null,
          transactionData.payment_method || null,
          createdBy,
          initialStatus,
        ]
      );

      const transactionId = result.insertId;

      const newBalance = Number.parseFloat(bankAccount.current_balance || 0);

      await connection.commit();

      return {
        transactionId,
        transactionType,
        newBalance,
        success: true,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('银行交易创建失败，事务已回滚:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 获取银行交易
   */
  static async getBankTransactionById(id) {
    try {
      const [transactions] = await db.pool.execute(
        `SELECT t.id, t.transaction_number, t.bank_account_id, t.transaction_date, t.transaction_type, t.amount, t.reference_number, t.description, t.is_reconciled, t.reconciliation_date, t.related_party, t.created_at, t.updated_at, t.created_by, t.updated_by, t.related_invoice_id, t.related_invoice_type, t.tax_return_id, t.gl_entry_id, t.audit_status, t.auditor_id, t.audit_time, t.audit_remark, t.submitted_by, t.submitted_at, t.reconcile_confirmed_by, t.reconcile_confirmed_at, t.status, t.approved_by, t.approved_at, t.reject_reason, t.category, t.payment_method,
                b.account_name,
                b.bank_name,
                CASE
                  WHEN t.related_invoice_type = 'AR' THEN ar_inv.invoice_number
                  WHEN t.related_invoice_type = 'AP' THEN ap_inv.invoice_number
                  ELSE NULL
                END as related_invoice_number,
                t.category as transaction_category
         FROM bank_transactions t
         LEFT JOIN bank_accounts b ON t.bank_account_id = b.id
         LEFT JOIN ar_invoices ar_inv ON t.related_invoice_id = ar_inv.id AND t.related_invoice_type = 'AR'
         LEFT JOIN ap_invoices ap_inv ON t.related_invoice_id = ap_inv.id AND t.related_invoice_type = 'AP'
         WHERE t.id = ?`,
        [id]
      );
      return transactions.length > 0 ? transactions[0] : null;
    } catch (error) {
      logger.error('获取银行交易失败:', error);
      throw error;
    }
  }

  /**
   * 获取银行交易列表
   */
  static async getBankTransactions(filters = {}, page = 1, pageSize = 20, executor = db.pool) {
    try {
      const noPagination = filters.noPagination === true;
      const pageInt = Math.max(parseInt(page, 10) || 1, 1);
      const pageSizeInt = noPagination
        ? null
        : Math.min(Math.max(parseInt(pageSize, 10) || 20, 1), 200);

      const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };

      const displayJoins = `
        LEFT JOIN bank_accounts b ON t.bank_account_id = b.id
        LEFT JOIN ar_invoices ar_inv ON t.related_invoice_id = ar_inv.id AND t.related_invoice_type = 'AR'
        LEFT JOIN ap_invoices ap_inv ON t.related_invoice_id = ap_inv.id AND t.related_invoice_type = 'AP'
      `;
      const fromClause = `FROM bank_transactions t ${scopeClause.join || ''}`;

      let whereClause = 'WHERE 1=1';
      const params = [];

      if (filters.transaction_number) {
        whereClause += ' AND t.transaction_number LIKE ?';
        params.push(`%${filters.transaction_number}%`);
      }

      const bankAccountId = filters.bank_account_id || filters.accountId;
      if (bankAccountId) {
        whereClause += ' AND t.bank_account_id = ?';
        params.push(parseInt(bankAccountId, 10));
      }

      const whereParts = { value: whereClause };
      appendTransactionTypeFilter(whereParts, params, 't', filters.transaction_type);
      whereClause = whereParts.value;

      const startDate = filters.startDate || filters.start_date;
      const endDate = filters.endDate || filters.end_date;

      if (startDate && endDate) {
        whereClause += ' AND t.transaction_date BETWEEN ? AND ?';
        params.push(startDate, endDate);
      } else if (startDate) {
        whereClause += ' AND t.transaction_date >= ?';
        params.push(startDate);
      } else if (endDate) {
        whereClause += ' AND t.transaction_date <= ?';
        params.push(endDate);
      }

      const isReconciled =
        filters.is_reconciled !== undefined ? filters.is_reconciled : filters.isReconciled;
      if (isReconciled !== undefined) {
        whereClause += ' AND t.is_reconciled = ?';
        params.push(isReconciled ? 1 : 0);
      }

      if (filters.status) {
        whereClause += ' AND t.status = ?';
        params.push(filters.status);
      }

      if (
        filters.minAmount !== undefined &&
        filters.minAmount !== null &&
        filters.minAmount !== ''
      ) {
        whereClause += ' AND t.amount >= ?';
        params.push(parseFloat(filters.minAmount));
      }

      if (
        filters.maxAmount !== undefined &&
        filters.maxAmount !== null &&
        filters.maxAmount !== ''
      ) {
        whereClause += ' AND t.amount <= ?';
        params.push(parseFloat(filters.maxAmount));
      }

      if (filters.related_party) {
        whereClause += ' AND t.related_party LIKE ?';
        params.push(`%${filters.related_party}%`);
      }

      if (filters.search || filters.keyword) {
        const kw = `%${String(filters.search || filters.keyword).trim()}%`;
        whereClause +=
          ' AND (t.transaction_number LIKE ? OR t.description LIKE ? OR t.related_party LIKE ? OR t.reference_number LIKE ?)';
        params.push(kw, kw, kw, kw);
      }

      if (scopeClause.where) {
        whereClause += scopeClause.where;
        params.push(...(scopeClause.params || []));
      }

      let total = 0;
      if (!noPagination) {
        const countQuery = `SELECT COUNT(*) as total ${fromClause} ${whereClause}`;
        const [countResult] = await executor.execute(countQuery, params);
        total = countResult[0].total;
      }

      const offset = noPagination ? 0 : (pageInt - 1) * pageSizeInt;
      // 统计只读取主单和权限关系；分页后才补齐账户、应收/应付发票展示字段。
      // 导出保留完整筛选结果，不套用分页。
      const dataFromClause = noPagination
        ? `FROM bank_transactions t ${displayJoins} ${scopeClause.join || ''} ${whereClause}`
        : `FROM (
            SELECT t.id ${fromClause} ${whereClause}
            ORDER BY t.transaction_date DESC, t.id DESC LIMIT ${pageSizeInt} OFFSET ${offset}
          ) page_transaction
          JOIN bank_transactions t ON t.id = page_transaction.id
          ${displayJoins}`;
      const dataQuery = `
        SELECT t.id, t.transaction_number, t.bank_account_id, t.transaction_date, t.transaction_type, t.amount, t.reference_number, t.description, t.is_reconciled, t.reconciliation_date, t.related_party, t.created_at, t.updated_at, t.created_by, t.updated_by, t.related_invoice_id, t.related_invoice_type, t.tax_return_id, t.gl_entry_id, t.audit_status, t.auditor_id, t.audit_time, t.audit_remark, t.submitted_by, t.submitted_at, t.reconcile_confirmed_by, t.reconcile_confirmed_at, t.status, t.approved_by, t.approved_at, t.reject_reason, t.category, t.payment_method,
               b.account_name,
               b.bank_name,
               b.currency_code,
               CASE
                 WHEN t.related_invoice_type = 'AR' THEN ar_inv.invoice_number
                 WHEN t.related_invoice_type = 'AP' THEN ap_inv.invoice_number
                 ELSE NULL
               END as related_invoice_number,
               t.category as transaction_category
        ${dataFromClause}
        ORDER BY t.transaction_date DESC, t.id DESC`;

      const [transactions] = await executor.query(dataQuery, params);

      return {
        transactions,
        pagination: {
          total: noPagination ? transactions.length : total,
          page: pageInt,
          pageSize: noPagination ? transactions.length : pageSizeInt,
          totalPages: noPagination ? 1 : Math.ceil(total / pageSizeInt),
        },
      };
    } catch (error) {
      logger.error('获取银行交易列表失败:', error);
      throw error;
    }
  }

  /**
   * 汇总银企对账统计指标（SQL 直接聚合，避免拉取全量明细到 JS）
   */
  static async getReconciliationSummary(filters = {}, executor = db.pool) {
    const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };
    let whereClause = 'WHERE 1=1';
    const params = [];

    const bankAccountId = filters.bank_account_id || filters.accountId;
    if (bankAccountId) {
      whereClause += ' AND t.bank_account_id = ?';
      params.push(parseInt(bankAccountId, 10));
    }

    const startDate = filters.startDate || filters.start_date;
    const endDate = filters.endDate || filters.end_date;
    if (startDate && endDate) {
      whereClause += ' AND t.transaction_date BETWEEN ? AND ?';
      params.push(startDate, endDate);
    } else if (startDate) {
      whereClause += ' AND t.transaction_date >= ?';
      params.push(startDate);
    } else if (endDate) {
      whereClause += ' AND t.transaction_date <= ?';
      params.push(endDate);
    }

    if (filters.status) {
      whereClause += ' AND t.status = ?';
      params.push(filters.status);
    }

    if (scopeClause.where) {
      whereClause += scopeClause.where;
      params.push(...(scopeClause.params || []));
    }

    const inflowPlaceholders = inflowTypes.map(() => '?').join(', ');
    const [rows] = await executor.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(t.is_reconciled, 0) = 0 THEN 1 ELSE 0 END), 0) AS unreconciledItems,
         COALESCE(SUM(CASE WHEN COALESCE(t.is_reconciled, 0) = 1 THEN 1 ELSE 0 END), 0) AS reconciledItems,
         COALESCE(SUM(CASE
           WHEN COALESCE(t.is_reconciled, 0) = 0 THEN
             CASE WHEN t.transaction_type IN (${inflowPlaceholders}) THEN COALESCE(t.amount, 0) ELSE -COALESCE(t.amount, 0) END
           ELSE 0
         END), 0) AS unreconciledNet
       FROM bank_transactions t
       ${scopeClause.join || ''}
       ${whereClause}`,
      [...inflowTypes, ...params]
    );
    const row = rows[0] || {};
    return {
      unreconciledItems: parseInt(row.unreconciledItems, 10) || 0,
      reconciledItems: parseInt(row.reconciledItems, 10) || 0,
      unreconciledNet: Number(row.unreconciledNet || 0),
    };
  }
  /**
   * 更新银行交易
   * 注意：会自动回滚旧金额对余额的影响，应用新金额
   */
  static async updateBankTransaction(id, transactionData) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      // 1. 获取旧交易信息
      const transactionId = requirePositiveInteger(id, 'id');
      const amount = normalizePositiveAmount(transactionData.amount, 'amount');
      const transactionDate = normalizeDateInput(transactionData.transaction_date, '银行交易日期');
      const targetBankAccountId = transactionData.bank_account_id
        ? requirePositiveInteger(transactionData.bank_account_id, 'bank_account_id')
        : null;
      const updatedBy = transactionData.updated_by
        ? requirePositiveInteger(transactionData.updated_by, 'updated_by')
        : null;

      const { transaction: oldTx, accounts } = await lockBankTransaction(
        connection,
        transactionId,
        targetBankAccountId
      );
      ensureEditableTransaction(oldTx);
      const transactionType = normalizeBankTransactionType(
        transactionData.transaction_type ?? oldTx.transaction_type
      );
      const bankAccountId = targetBankAccountId || oldTx.bank_account_id;
      const bankAccount = accounts.get(Number(bankAccountId));
      if (!isTruthyFlag(bankAccount.is_active)) {
        throw Object.assign(new Error('银行账户已停用，不能修改交易'), {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
        });
      }
      assertCnyBankAccount(bankAccount, '手工银行交易');

      // 2. 更新交易记录。草稿/驳回流水尚未入账，不调整银行余额。
      await connection.execute(
        `UPDATE bank_transactions SET
                bank_account_id = ?,
                transaction_date = ?,
                transaction_type = ?,
                amount = ?,
                description = ?,
                reference_number = ?,
                related_party = ?,
                category = ?,
                payment_method = ?,
                updated_by = ?,
                status = CASE WHEN status = 'rejected' THEN 'draft' ELSE status END,
                approved_by = CASE WHEN status = 'rejected' THEN NULL ELSE approved_by END,
                approved_at = CASE WHEN status = 'rejected' THEN NULL ELSE approved_at END,
                reject_reason = CASE WHEN status = 'rejected' THEN NULL ELSE reject_reason END
                WHERE id = ?`,
        [
          bankAccountId,
          transactionDate,
          transactionType,
          amount,
          transactionData.description,
          transactionData.reference_number || null,
          transactionData.related_party || null,
          transactionData.category || null,
          transactionData.payment_method || null,
          updatedBy,
          transactionId,
        ]
      );

      const [updatedAccount] = await connection.execute(
        'SELECT current_balance FROM bank_accounts WHERE id = ?',
        [bankAccountId]
      );
      const newBalance = parseFloat(updatedAccount[0]?.current_balance || 0);

      await connection.commit();
      logger.info(`银行交易更新成功: ID=${transactionId}`);
      return { transactionId, transactionType, newBalance };
    } catch (error) {
      await connection.rollback();
      logger.error('更新银行交易失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 删除银行交易
   * 注意：会自动回滚该交易对余额的影响
   */
  static async deleteBankTransaction(id) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const { transaction: tx } = await lockBankTransaction(connection, id);
      ensureEditableTransaction(tx);

      // 2. 删除草稿/驳回交易。此类流水尚未入账，不需要回滚余额。
      const [result] = await connection.execute('DELETE FROM bank_transactions WHERE id = ?', [id]);

      await connection.commit();
      logger.info(`银行交易删除成功: ID=${id}`);
      return result.affectedRows > 0;
    } catch (error) {
      await connection.rollback();
      logger.error('删除银行交易失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }
  /**
   * 提交审核
   * @param {number} id 交易ID
   * @param {number} userId 提交人ID
   */
  static async submitForAudit(id) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const { transaction: current } = await lockBankTransaction(connection, id);
      const currentStatus = normalizeStatus(current.status);
      if (!EDITABLE_BANK_STATUSES.has(currentStatus)) {
        throw new Error(`Bank transaction status ${currentStatus} cannot be submitted`);
      }
      if (
        current.is_reconciled === true ||
        current.is_reconciled === 1 ||
        current.is_reconciled === '1'
      ) {
        throw new Error('Reconciled bank transactions cannot be submitted for audit');
      }
      normalizeBankTransactionType(current.transaction_type);
      await resolveRequiredBankDepartment(connection, current);

      const [result] = await connection.execute(
        `UPDATE bank_transactions
         SET status = 'pending', approved_by = NULL, approved_at = NULL, reject_reason = NULL
         WHERE id = ? AND (status IS NULL OR status IN ('draft', 'rejected'))`,
        [id]
      );

      if (result.affectedRows === 0) {
        throw new Error('Bank transaction status changed during submit');
      }

      await connection.commit();
      logger.info(`Bank transaction ${id} submitted for audit`);
      return true;
    } catch (error) {
      await connection.rollback();
      logger.error('Submit bank transaction audit failed:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 审核通过
   * @param {number} id 交易ID
   * @param {number} userId 审核人ID
   */
  static async approveTransaction(id, userId) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const { transaction, accounts } = await lockBankTransaction(connection, id);
      const account = accounts.get(Number(transaction.bank_account_id));
      ensureAuditableTransaction(transaction);
      assertCnyBankAccount(account, '手工银行交易');
      if (Number(transaction.created_by) === Number(userId)) {
        throw new Error('制单人不能审核自己的银行交易');
      }
      if (
        transaction.is_reconciled === true ||
        transaction.is_reconciled === 1 ||
        transaction.is_reconciled === '1'
      ) {
        throw new Error('Reconciled bank transactions cannot be approved');
      }
      normalizeBankTransactionType(transaction.transaction_type);

      const newBalance = await applyApprovedTransactionToBalance(connection, transaction, account);
      const entryInfo = await createApprovedBankTransactionGlEntry(connection, transaction, userId);

      const [result] = await connection.execute(
        `UPDATE bank_transactions
                 SET status = 'approved', approved_by = ?, approved_at = NOW(), reject_reason = NULL
                 WHERE id = ? AND status IN ('pending', 'reviewed')`,
        [userId, id]
      );

      if (result.affectedRows === 0) {
        throw new Error('银行交易不存在');
      }

      await connection.commit();
      logger.info(`银行交易 ${id} 审核通过`);
      return { success: true, newBalance, ...entryInfo };
    } catch (error) {
      await connection.rollback();
      logger.error('审核通过失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 审核拒绝
   * @param {number} id 交易ID
   * @param {number} userId 审核人ID
   * @param {string} reason 拒绝原因
   */
  static async rejectTransaction(id, userId, reason) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const { transaction: current } = await lockBankTransaction(connection, id);
      ensureAuditableTransaction(current);
      if (Number(current.created_by) === Number(userId)) {
        throw new Error('制单人不能复核自己的银行交易');
      }

      const [result] = await connection.execute(
        `UPDATE bank_transactions
         SET status = 'rejected', approved_by = ?, approved_at = NOW(),
             reject_reason = ?
         WHERE id = ? AND status IN ('pending', 'reviewed')`,
        [userId, reason, id]
      );

      if (result.affectedRows === 0) {
        throw new Error('Bank transaction status changed during rejection');
      }

      await connection.commit();
      logger.info(`Bank transaction ${id} rejected: ${reason || ''}`);
      return true;
    } catch (error) {
      await connection.rollback();
      logger.error('Reject bank transaction audit failed:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 作废已审核银行交易：回滚账户余额 + 冲销关联总账凭证
   * @param {number} id
   * @param {number} userId
   * @param {string} reason
   */
  static async voidApprovedTransaction(id, userId, reason) {
    const connection = await db.pool.getConnection();
    const VoucherReversalService = require('../../services/finance/VoucherReversalService');
    try {
      await connection.beginTransaction();

      const { transaction: tx, accounts } = await lockBankTransaction(connection, id);
      if (String(tx.status) !== 'approved') {
        throw new Error('仅已审核的银行交易可以作废冲销');
      }
      if (tx.is_reconciled === true || tx.is_reconciled === 1 || tx.is_reconciled === '1') {
        throw new Error('已对账的银行交易请先取消对账后再作废');
      }

      await assertManualBankTransaction(
        connection,
        tx,
        getManualBankDocumentType(tx.transaction_type)
      );

      // 反向回滚余额：对原 delta 取反
      const amount = normalizePositiveAmount(tx.amount, 'amount');
      const originalDelta = getBankBalanceDelta(tx.transaction_type, amount);
      const reverseDelta = -originalDelta;
      const transactionDate = formatDateOnly(tx.transaction_date);

      // 无论是否关联 gl_entry_id，均须确保流水日期所属期间处于开启且未锁定状态
      await getOpenAccountingPeriodId(connection, transactionDate);

      const account = accounts.get(Number(tx.bank_account_id));
      if (!isTruthyFlag(account.is_active)) {
        throw new Error('银行账户不存在或已停用');
      }
      const currentBalance = Number.parseFloat(account.current_balance || 0);
      if (reverseDelta < 0 && currentBalance < Math.abs(reverseDelta)) {
        throw new Error(
          `作废后账户余额不足，当前余额: ${currentBalance.toFixed(2)}，回滚金额: ${Math.abs(reverseDelta).toFixed(2)}`
        );
      }
      await connection.execute(
        'UPDATE bank_accounts SET current_balance = current_balance + ?, last_transaction_date = ? WHERE id = ?',
        [reverseDelta, transactionDate, tx.bank_account_id]
      );

      let reversalInfo = null;
      if (tx.gl_entry_id) {
        const results = await VoucherReversalService.reverseBusinessVouchers(connection, {
          sourceType: 'bank_transaction',
          sourceId: tx.id,
          documentNumber: tx.transaction_number,
          documentType: getManualBankDocumentType(tx.transaction_type),
          voidedBy: userId,
          reason: reason || `作废银行交易 ${tx.transaction_number}`,
          entryDate: transactionDate,
        });
        reversalInfo = results[0] || null;
      }

      await connection.execute(
        `UPDATE bank_transactions
         SET status = 'void',
             reject_reason = ?,
             approved_by = ?,
             approved_at = NOW(),
             gl_entry_id = NULL
         WHERE id = ? AND status = 'approved'`,
        [reason || '作废冲销', userId, id]
      );

      const [updated] = await connection.execute(
        'SELECT current_balance FROM bank_accounts WHERE id = ?',
        [tx.bank_account_id]
      );

      await connection.commit();
      logger.info(`银行交易 ${id} 已作废冲销`);
      return {
        success: true,
        newBalance: Number.parseFloat(updated[0]?.current_balance || 0),
        reversalEntryId: reversalInfo?.entryId || null,
        reversalEntryNumber: reversalInfo?.entryNumber || null,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('作废银行交易失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = BankTransactionModel;
