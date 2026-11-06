'use strict';

const Decimal = require('decimal.js');
const db = require('../../config/db');
const BankTransaction = require('../../models/cash/Transaction');
const BusinessError = require('../../utils/BusinessError');
const { safeParseId } = require('../../utils/safeParseId');
const { normalizeDateInput, parseOptionalBoolean } = require('../../models/finance/helpers');
const { requireNonNegativeMoney } = require('../../utils/money');
const { toBankTransactionApi } = require('../../utils/finance/glFieldMap');
const {
  BANK_INFLOW_TYPES,
  BANK_OUTFLOW_TYPES,
} = require('../../utils/finance/bankTransactionTypes');

const INFLOWS = new Set(BANK_INFLOW_TYPES);
const OUTFLOWS = new Set(BANK_OUTFLOW_TYPES);
const PRINT_STATUSES = new Set([
  'draft',
  'pending',
  'reviewed',
  'approved',
  'rejected',
  'void',
  'all',
]);
const present = (value) => value !== undefined && value !== null && value !== '';
const money = (value) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();

function normalizeFilters(input) {
  const filters = { ...input, noPagination: true };
  filters.bank_account_id = present(input.bank_account_id)
    ? safeParseId(input.bank_account_id, '银行账户ID')
    : null;
  filters.startDate = present(input.startDate)
    ? normalizeDateInput(input.startDate, '开始日期')
    : null;
  filters.endDate = present(input.endDate) ? normalizeDateInput(input.endDate, '结束日期') : null;
  if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) {
    throw new BusinessError('开始日期不能晚于结束日期', null, 'VALIDATION_ERROR');
  }
  const status = present(input.status) ? String(input.status).trim() : 'approved';
  if (!PRINT_STATUSES.has(status)) {
    throw new BusinessError('银行流水打印状态无效', null, 'VALIDATION_ERROR');
  }
  filters.status = status === 'all' ? null : status;
  for (const key of ['minAmount', 'maxAmount']) {
    filters[key] = present(input[key]) ? requireNonNegativeMoney(input[key], key) : null;
  }
  if (
    filters.minAmount !== null &&
    filters.maxAmount !== null &&
    filters.minAmount > filters.maxAmount
  ) {
    throw new BusinessError('最小金额不能大于最大金额', null, 'VALIDATION_ERROR');
  }
  try {
    const reconciled = parseOptionalBoolean(input.is_reconciled, '对账状态');
    filters.is_reconciled = reconciled === null ? undefined : reconciled === 1;
  } catch (error) {
    throw new BusinessError(error.message, null, 'VALIDATION_ERROR');
  }
  filters.scopeClause ||= { join: '', where: '', params: [] };
  return filters;
}

function restrictionReasons(filters) {
  const reasons = [];
  if (!filters.bank_account_id) reasons.push('account_not_selected');
  if (filters.status !== 'approved') reasons.push('status_subset');
  if (present(filters.transaction_type)) reasons.push('type_subset');
  if (filters.minAmount !== null || filters.maxAmount !== null) reasons.push('amount_subset');
  if (filters.is_reconciled !== undefined) reasons.push('reconciliation_subset');
  if (present(filters.transaction_number) || present(filters.related_party))
    reasons.push('text_subset');
  const scope = filters.scopeClause;
  if (scope.join || scope.where || scope.params?.length) reasons.push('data_scope_subset');
  return reasons;
}

function mapRows(transactions) {
  return transactions
    .map((row) => {
      const direction = INFLOWS.has(row.transaction_type)
        ? 'income'
        : OUTFLOWS.has(row.transaction_type)
          ? 'expense'
          : 'unknown';
      const amount = new Decimal(row.amount ?? 0);
      if (!amount.isFinite()) {
        throw new BusinessError(
          '银行流水包含无效金额，无法打印',
          null,
          'BANK_STATEMENT_INVALID_DATA',
          409
        );
      }
      return {
        ...toBankTransactionApi(row),
        amount: money(amount),
        currencyCode: row.currency_code || null,
        direction,
        incomeAmount: direction === 'income' ? money(amount) : 0,
        expenseAmount: direction === 'expense' ? money(amount) : 0,
        balance: null,
      };
    })
    .sort((left, right) => {
      const dateOrder = String(left.transactionDate).localeCompare(String(right.transactionDate));
      return dateOrder || Number(left.id) - Number(right.id);
    });
}

function selectedTotals(list, account) {
  const groups = new Map();
  for (const row of list) {
    const currencyCode = row.currencyCode;
    const key = currencyCode || '__unknown_currency__';
    if (!groups.has(key)) {
      groups.set(key, {
        currencyCode,
        recordCount: 0,
        income: new Decimal(0),
        expense: new Decimal(0),
        unknownDirectionCount: 0,
      });
    }
    const group = groups.get(key);
    group.recordCount += 1;
    group.income = group.income.plus(row.incomeAmount);
    group.expense = group.expense.plus(row.expenseAmount);
    if (row.direction === 'unknown') group.unknownDirectionCount += 1;
  }
  if (!list.length && account) {
    groups.set(account.currencyCode, {
      currencyCode: account.currencyCode,
      recordCount: 0,
      income: new Decimal(0),
      expense: new Decimal(0),
      unknownDirectionCount: 0,
    });
  }
  const totalsByCurrency = [...groups.values()].map((group) => ({
    currencyCode: group.currencyCode,
    recordCount: group.recordCount,
    totalIncome: group.unknownDirectionCount ? null : money(group.income),
    totalExpense: group.unknownDirectionCount ? null : money(group.expense),
    selectedNetAmount: group.unknownDirectionCount
      ? null
      : money(group.income.minus(group.expense)),
    unknownDirectionCount: group.unknownDirectionCount,
  }));
  const singleCurrency =
    totalsByCurrency.length === 1 && totalsByCurrency[0].currencyCode ? totalsByCurrency[0] : null;
  return {
    currencyCode: singleCurrency?.currencyCode ?? null,
    totalIncome: singleCurrency?.totalIncome ?? null,
    totalExpense: singleCurrency?.totalExpense ?? null,
    selectedNetAmount: singleCurrency?.selectedNetAmount ?? null,
    totalsByCurrency,
  };
}

class BankStatementService {
  /**
   * One read-only snapshot covers account opening, earlier posted journals and
   * the complete selected period. Subsets never carry a synthetic bank balance.
   */
  static async getPrintData(input = {}) {
    const filters = normalizeFilters(input);
    const balanceUnavailableReasons = restrictionReasons(filters);
    const connection = await db.pool.getConnection();
    let started = false;
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      started = true;
      const result = await BankTransaction.getBankTransactions(filters, 1, 20, connection);
      const list = mapRows(result.transactions || []);
      let account = null;
      let baseOpening = null;
      if (filters.bank_account_id && !balanceUnavailableReasons.includes('data_scope_subset')) {
        const [accounts] = await connection.execute(
          'SELECT id, account_number, account_name, bank_name, currency_code, opening_balance FROM bank_accounts WHERE id = ?',
          [filters.bank_account_id]
        );
        if (!accounts.length) {
          throw new BusinessError('银行账户不存在', null, 'NOT_FOUND', 404);
        }
        const row = accounts[0];
        account = {
          id: row.id,
          accountNumber: row.account_number,
          accountName: row.account_name,
          bankName: row.bank_name,
          currencyCode: row.currency_code || null,
        };
        baseOpening = new Decimal(row.opening_balance ?? 0);
      }
      const totals = selectedTotals(list, account);
      if (list.some((row) => row.direction === 'unknown'))
        balanceUnavailableReasons.push('unknown_direction');
      if (!totals.currencyCode) balanceUnavailableReasons.push('multiple_or_unknown_currency');
      let openingBalance = null;
      let closingBalance = null;
      if (!balanceUnavailableReasons.length) {
        const typeList = [...INFLOWS, ...OUTFLOWS].map(() => '?').join(',');
        const inflowList = [...INFLOWS].map(() => '?').join(',');
        const outflowList = [...OUTFLOWS].map(() => '?').join(',');
        const [history] = await connection.execute(
          `SELECT COALESCE(SUM(CASE
                    WHEN t.status = 'approved' AND ? IS NOT NULL AND t.transaction_date < ? THEN
                      CASE WHEN t.transaction_type IN (${inflowList}) THEN t.amount
                           WHEN t.transaction_type IN (${outflowList}) THEN -t.amount ELSE 0 END
                    ELSE 0 END), 0) AS opening_movement,
                  SUM(CASE WHEN t.status IS NULL THEN 1 ELSE 0 END) AS unresolved_legacy_count,
                  SUM(CASE WHEN t.status = 'approved' AND t.transaction_type NOT IN (${typeList})
                           THEN 1 ELSE 0 END) AS unknown_direction_count
           FROM bank_transactions t
           WHERE t.bank_account_id = ?${filters.endDate ? ' AND t.transaction_date <= ?' : ''}`,
          [
            filters.startDate,
            filters.startDate,
            ...INFLOWS,
            ...OUTFLOWS,
            ...INFLOWS,
            ...OUTFLOWS,
            filters.bank_account_id,
            ...(filters.endDate ? [filters.endDate] : []),
          ]
        );
        const aggregate = history[0] || {};
        if (Number(aggregate.unresolved_legacy_count || 0) > 0) {
          balanceUnavailableReasons.push('legacy_status_unresolved');
        }
        if (Number(aggregate.unknown_direction_count || 0) > 0) {
          balanceUnavailableReasons.push('unknown_historical_direction');
        }
        if (!balanceUnavailableReasons.length) {
          let running = baseOpening.plus(aggregate.opening_movement ?? 0);
          openingBalance = money(running);
          for (const row of list) {
            running = running.plus(row.incomeAmount).minus(row.expenseAmount);
            row.balance = money(running);
          }
          closingBalance = money(running);
        }
      }
      await connection.commit();
      return {
        list,
        balanceMode: balanceUnavailableReasons.length ? 'selected_net' : 'account_balance',
        account,
        summary: {
          startDate: filters.startDate,
          endDate: filters.endDate,
          status: filters.status || 'all',
          recordCount: list.length,
          ...totals,
          openingBalance,
          closingBalance,
          balanceUnavailableReasons,
        },
      };
    } catch (error) {
      if (started) await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = BankStatementService;
