/**
 * 银行余额调节表（简化版）
 * 账面余额 vs 银行对账单余额 + 未达账项列表
 */

const db = require('../../config/db');
const { roundMoney } = require('../../utils/money');
const { toLocalDateString } = require('../../utils/dateUtils');
const {
  BANK_INFLOW_TYPES,
  BANK_OUTFLOW_TYPES,
} = require('../../utils/finance/bankTransactionTypes');

const INFLOW_SET = new Set(BANK_INFLOW_TYPES);
const OUTFLOW_SET = new Set(BANK_OUTFLOW_TYPES);

async function loadUnreconciled(accountId, asOfDate) {
  const [rows] = await db.pool.execute(
    `SELECT id, transaction_date, transaction_type, amount, description, reference_number, status, reconciliation_date
     FROM bank_transactions
     WHERE bank_account_id = ?
       AND transaction_date <= ?
       AND status = 'approved'
       AND (COALESCE(is_reconciled, 0) = 0 OR reconciliation_date > ?)
     ORDER BY transaction_date, id`,
    [accountId, asOfDate, asOfDate]
  );
  return rows;
}

async function loadBankUnmatched(accountId, asOfDate) {
  try {
    const [rows] = await db.pool.execute(
      `SELECT si.id, si.transaction_date, si.transaction_type, si.amount, si.summary, si.reference_number, si.counterparty
       FROM bank_statement_items si
       WHERE si.bank_account_id = ?
         AND si.transaction_date <= ?
         AND (
           si.status IS NULL
           OR si.status = 'unmatched'
           OR NOT EXISTS (
             SELECT 1
             FROM bank_reconciliation_matches m
             JOIN bank_transactions bt ON bt.id = m.bank_transaction_id
             WHERE m.statement_item_id = si.id
               AND bt.transaction_date <= ?
               AND bt.status = 'approved'
           )
         )
       ORDER BY si.transaction_date, si.id`,
      [accountId, asOfDate, asOfDate]
    );
    return rows || [];
  } catch {
    return [];
  }
}

async function loadHistoricalBookBalance(account, asOfDate) {
  if (account.opening_balance === undefined || account.opening_balance === null) {
    return roundMoney(Number(account.current_balance || 0));
  }
  const inflowPlaceholders = BANK_INFLOW_TYPES.map(() => '?').join(', ');
  const outflowPlaceholders = BANK_OUTFLOW_TYPES.map(() => '?').join(', ');
  const [rows] = await db.pool.execute(
    `SELECT COALESCE(SUM(
       CASE
         WHEN transaction_type IN (${inflowPlaceholders}) THEN amount
         WHEN transaction_type IN (${outflowPlaceholders}) THEN -amount
         ELSE 0
       END
     ), 0) AS net_movement
     FROM bank_transactions
     WHERE bank_account_id = ?
       AND transaction_date <= ?
       AND (status IS NULL OR status = 'approved')`,
    [...BANK_INFLOW_TYPES, ...BANK_OUTFLOW_TYPES, account.id, asOfDate]
  );
  const movement = Number(rows?.[0]?.net_movement || 0);
  return roundMoney(Number(account.opening_balance || 0) + movement);
}

async function loadStatementBalance(accountId, asOfDate) {
  const [rows] = await db.pool.execute(
    `SELECT balance FROM bank_statement_items
     WHERE bank_account_id = ? AND transaction_date <= ? AND balance IS NOT NULL
     ORDER BY transaction_date DESC, id DESC LIMIT 1`,
    [accountId, asOfDate]
  );
  return rows.length ? Number(rows[0].balance) : null;
}

class BankReconciliationReportService {
  /**
   * @param {object} query
   * @param {number} query.accountId 银行账户 ID
   * @param {string} query.asOfDate YYYY-MM-DD
   */
  static async getBalanceSheet(query = {}) {
    let accountId = parseInt(query.accountId, 10);
    const asOfDate = query.asOfDate || toLocalDateString(new Date());

    // 前端打开页时可能尚未选账户：默认取第一个启用账户，避免裸请求 500
    if (!Number.isFinite(accountId) || accountId <= 0) {
      const [fallback] = await db.pool.execute(
        `SELECT id
         FROM bank_accounts
         WHERE COALESCE(is_active, 1) = 1
         ORDER BY id ASC
         LIMIT 1`
      );
      accountId = fallback[0]?.id ? Number(fallback[0].id) : null;
    }

    if (!accountId) {
      const err = new Error('请选择银行账户（accountId）');
      err.code = 'VALIDATION_ERROR';
      err.statusCode = 400;
      throw err;
    }

    const [accounts] = await db.pool.execute(
      `SELECT id, account_name, account_number, bank_name, opening_balance, current_balance, currency_code
       FROM bank_accounts WHERE id = ? LIMIT 1`,
      [accountId]
    );
    if (!accounts.length) {
      const err = new Error('银行账户不存在');
      err.code = 'NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const account = accounts[0];

    const [unreconciled, bankUnmatched, statementBalance, bookBalance] = await Promise.all([
      loadUnreconciled(accountId, asOfDate),
      loadBankUnmatched(accountId, asOfDate),
      loadStatementBalance(accountId, asOfDate),
      loadHistoricalBookBalance(account, asOfDate),
    ]);

    const outstanding = (unreconciled || []).map((r) => {
      const isInflow = INFLOW_SET.has(r.transaction_type);
      const sign = isInflow ? 1 : OUTFLOW_SET.has(r.transaction_type) ? -1 : 0;
      return {
        id: r.id,
        date: r.transaction_date,
        type: r.transaction_type || null,
        amount: roundMoney(sign * Number(r.amount || 0)),
        description: r.description,
        reference: r.reference_number || null,
      };
    });
    const outstandingSum = roundMoney(outstanding.reduce((s, r) => s + Number(r.amount || 0), 0));

    const bankOutstandingItems = (bankUnmatched || []).map((r) => {
      const sign = r.transaction_type === 'income' ? 1 : -1;
      return {
        id: r.id,
        date: r.transaction_date,
        type: r.transaction_type || null,
        amount: roundMoney(sign * Number(r.amount || 0)),
        description: r.summary || r.counterparty || '',
        reference: r.reference_number || null,
      };
    });
    const bankOutstandingSum = roundMoney(
      bankOutstandingItems.reduce((s, r) => s + Number(r.amount || 0), 0)
    );

    const adjustedBookBalance = roundMoney(bookBalance + bankOutstandingSum);
    const adjustedStatementBalance =
      statementBalance == null ? null : roundMoney(statementBalance + outstandingSum);

    return {
      asOfDate,
      account: {
        id: account.id,
        name: account.account_name,
        number: account.account_number,
        bankName: account.bank_name,
        currency: account.currency_code || 'CNY',
      },
      bookBalance,
      statementBalance,
      outstandingItems: outstanding,
      outstandingSum,
      bankOutstandingItems,
      bankOutstandingSum,
      adjustedBookBalance,
      adjustedStatementBalance,
      difference:
        statementBalance == null
          ? null
          : roundMoney(adjustedBookBalance - adjustedStatementBalance),
      note: '调节表按截止日还原历史账面余额、企已记银未记与银已记企未记未达账项（含次月才勾对的跨期未达项）。',
    };
  }
}

module.exports = BankReconciliationReportService;
