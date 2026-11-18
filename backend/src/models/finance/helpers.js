/**
 * finance/helpers.js
 * @description 财务模型公共辅助函数
 *              从 models/finance.js L1-382 提取
 * @date 2026-06-11
 */

const BusinessError = require('../../utils/BusinessError');
const { normalizeId } = require('../../utils/safeParseId');
const { isValidDateOnly } = require('../../utils/dateOnly');
const { requireNonNegativeMoney } = require('../../utils/money');

const DATE_TIME_INPUT_PATTERN =
  /^\d{4}-\d{2}-\d{2}[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/;

function normalizeMysqlFlag(value) {
  if (value === true || value === 1 || value === 1n) return true;
  if (Buffer.isBuffer(value)) return value.some((byte) => byte !== 0);
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  }
  return false;
}

function requirePositiveInteger(value, fieldName) {
  const parsed = normalizeId(value);
  if (parsed === null || String(value).trim() !== String(parsed)) {
    throw new BusinessError(`${fieldName}必须为正整数`, null, 'VALIDATION_ERROR');
  }
  return parsed;
}

function toDateString(value) {
  if (!value) return '';
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(value).slice(0, 10);
}

function currentDateString() {
  return toDateString(new Date());
}

function normalizeDateInput(value, fieldName) {
  const input = typeof value === 'string' ? value.trim() : value;
  if (
    !(input instanceof Date) &&
    (typeof input !== 'string' ||
      (!/^\d{4}-\d{2}-\d{2}$/.test(input) && !DATE_TIME_INPUT_PATTERN.test(input)))
  ) {
    throw new BusinessError(`${fieldName}格式必须为YYYY-MM-DD`, null, 'VALIDATION_ERROR');
  }

  const dateString = toDateString(input);
  if (!isValidDateOnly(dateString)) {
    throw new BusinessError(`${fieldName}不是有效日期`, null, 'VALIDATION_ERROR');
  }

  return dateString;
}

const isClosedFlag = normalizeMysqlFlag;
const isActiveFlag = normalizeMysqlFlag;

function parseOptionalBoolean(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  if (value === true || value === 1 || value === '1' || value === 'true') return 1;
  if (value === false || value === 0 || value === '0' || value === 'false') return 0;
  throw new Error(`${fieldName}必须为是或否`);
}

function isDateWithinPeriod(date, period) {
  const startDate = toDateString(period.start_date);
  const endDate = toDateString(period.end_date);
  return date >= startDate && date <= endDate;
}

function toCents(value) {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

function fromCents(cents) {
  return cents / 100;
}

function normalizeOpeningAmount(value, fieldName) {
  const raw = value === undefined || value === null || value === '' ? 0 : value;
  return requireNonNegativeMoney(raw, fieldName);
}

function normalizeOpeningBalanceLine(balanceData, label = 'opening balance') {
  const debit = normalizeOpeningAmount(balanceData.debit, `${label}.debit`);
  const credit = normalizeOpeningAmount(balanceData.credit, `${label}.credit`);

  if (toCents(debit) > 0 && toCents(credit) > 0) {
    throw new Error(`${label}不能同时填写借方和贷方金额`);
  }

  return { debit, credit };
}

function normalizeOpeningSourceType(value) {
  return ['manual', 'system', 'import'].includes(value) ? value : 'manual';
}

function serializeOpeningSourceDetails(value) {
  return value ? JSON.stringify(value) : null;
}

function createOpeningBalanceBatchNo() {
  return `OB-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

async function assertOpeningBalancesEditable(connection) {
  // 期初设置必须先阻止并发过账和关账，再读取账套是否已启用。
  await connection.execute('SELECT id FROM gl_periods ORDER BY id FOR UPDATE');
  const [[postedEntries]] = await connection.execute(
    'SELECT COUNT(*) AS count FROM gl_entries WHERE COALESCE(is_posted, 0) = 1'
  );
  if (Number(postedEntries.count || 0) > 0) {
    throw new Error('凭证过账后期初余额已锁定，请改用调整凭证');
  }

  const [[closedPeriods]] = await connection.execute(
    'SELECT COUNT(*) AS count FROM gl_periods WHERE COALESCE(is_closed, 0) = 1 OR COALESCE(is_locked, 0) = 1'
  );
  if (Number(closedPeriods.count || 0) > 0) {
    throw new Error('会计期间关闭或锁定后期初余额已锁定');
  }
}

async function assertLeafAccountsForManualOpeningBalances(connection, accountIds) {
  const uniqueIds = [
    ...new Set(accountIds.map((id) => requirePositiveInteger(id, '期初余额科目'))),
  ];
  if (uniqueIds.length === 0) return;

  const placeholders = uniqueIds.map(() => '?').join(',');
  const [nonLeafRows] = await connection.execute(
    `SELECT DISTINCT parent_acc.id, parent_acc.account_code, parent_acc.account_name
       FROM gl_accounts parent_acc
       JOIN gl_accounts child_acc
         ON child_acc.parent_id = parent_acc.id
        AND child_acc.is_active = 1
      WHERE parent_acc.id IN (${placeholders})`,
    uniqueIds
  );
  if (nonLeafRows.length > 0) {
    const first = nonLeafRows[0];
    throw new BusinessError(
      `科目 ${first.account_code || first.id} 存在下级明细科目，手工期初余额只能录入最末级科目`
    );
  }
}

async function assertParentAccountCanAddChild(connection, parentId) {
  const normalizedParentId = requirePositiveInteger(parentId, '上级科目');
  const [rows] = await connection.execute(
    `SELECT
       (ABS(COALESCE(a.opening_debit, 0)) + ABS(COALESCE(a.opening_credit, 0))) AS opening_amount,
       EXISTS(SELECT 1 FROM gl_entry_items ei WHERE ei.account_id = a.id) AS has_entries,
       EXISTS(SELECT 1 FROM gl_accounts child WHERE child.parent_id = a.id AND child.is_active = 1) AS has_children
     FROM gl_accounts a
     WHERE a.id = ?`,
    [normalizedParentId]
  );
  if (!rows.length) return;
  const info = rows[0];
  if (
    !normalizeMysqlFlag(info.has_children) &&
    (Number(info.opening_amount || 0) > 0 || normalizeMysqlFlag(info.has_entries))
  ) {
    throw new BusinessError(
      '所选父级科目已有凭证记录或期初余额，不能直接在其下新建子科目',
      null,
      'ACCOUNT_HAS_ACTIVITY',
      400
    );
  }
}

async function assertAccountsAvailableForOpeningBalances(connection, accountIds) {
  const uniqueIds = [
    ...new Set(accountIds.map((id) => requirePositiveInteger(id, '期初余额科目'))),
  ];
  if (uniqueIds.length === 0) {
    throw new Error('期初余额明细不能为空');
  }

  const placeholders = uniqueIds.map(() => '?').join(',');
  const [accounts] = await connection.execute(
    `SELECT id, is_active FROM gl_accounts WHERE id IN (${placeholders}) FOR UPDATE`,
    uniqueIds
  );
  const activeAccountIds = new Set(
    accounts
      .filter((account) => Number(account.is_active) === 1)
      .map((account) => Number(account.id))
  );
  const missingIds = uniqueIds.filter((id) => !activeAccountIds.has(id));
  if (missingIds.length > 0) {
    throw new Error('期初余额中存在不存在或已停用的科目，请刷新后重新选择');
  }
}

async function assertAccountCanBeDeactivated(connection, accountId) {
  const normalizedAccountId = requirePositiveInteger(accountId, 'accountId');
  await connection.execute('SELECT id FROM gl_accounts WHERE id = ? FOR UPDATE', [
    normalizedAccountId,
  ]);
  const [[usage]] = await connection.execute(
    `SELECT
       COALESCE(MAX(ABS(COALESCE(a.opening_debit, 0)) + ABS(COALESCE(a.opening_credit, 0))), 0) AS opening_amount,
       COUNT(ei.id) AS entry_line_count
     FROM gl_accounts a
     LEFT JOIN gl_entry_items ei ON ei.account_id = a.id
     WHERE a.id = ? FOR UPDATE`,
    [normalizedAccountId]
  );

  const openingAmount = Number(usage?.opening_amount || 0);
  const entryCount = Number(usage?.entry_line_count || 0);

  if (openingAmount > 0 && entryCount > 0) {
    throw new BusinessError(
      `该科目存在期初余额（${openingAmount.toFixed(2)}）且已有凭证记录（${entryCount}笔），无法禁用`,
      null,
      'ACCOUNT_HAS_ACTIVITY',
      400
    );
  }
  if (openingAmount > 0) {
    throw new BusinessError(
      `该科目存在期初余额（${openingAmount.toFixed(2)}），无法禁用；如需禁用请先在“期初余额”中清零`,
      null,
      'ACCOUNT_HAS_ACTIVITY',
      400
    );
  }
  if (entryCount > 0) {
    throw new BusinessError(
      `该科目已有凭证记录（${entryCount}笔），无法禁用`,
      null,
      'ACCOUNT_HAS_ACTIVITY',
      400
    );
  }
}

function createEmptyPostingDiagnostic(entryId) {
  return {
    entry_id: Number(entryId),
    line_count: 0,
    invalid_account_count: 0,
    invalid_amount_count: 0,
    total_debit: 0,
    total_credit: 0,
    amount_balanced: false,
    posting_ready: false,
    posting_issue: '凭证没有明细，不能过账',
    invalid_lines: [],
  };
}

function buildEntryPostingDiagnostic(entryId, rows) {
  if (!rows.length) {
    return createEmptyPostingDiagnostic(entryId);
  }

  let totalDebitCents = 0;
  let totalCreditCents = 0;
  let postingIssue = null;
  let invalidAccountCount = 0;
  let invalidAmountCount = 0;
  const invalidLines = [];

  rows.forEach((item, index) => {
    const lineLabel = item.line_number || index + 1;
    const accountInvalid =
      !item.account_id || !item.account_exists || !isActiveFlag(item.is_active);
    const debitCents = toCents(item.debit_amount);
    const creditCents = toCents(item.credit_amount);
    let lineIssue = null;

    if (accountInvalid) {
      invalidAccountCount += 1;
      lineIssue = `第${lineLabel}行会计科目不存在或未启用，不能过账`;
    } else if (debitCents < 0 || creditCents < 0) {
      invalidAmountCount += 1;
      lineIssue = `第${lineLabel}行借贷金额不能为负数`;
    } else if (debitCents > 0 && creditCents > 0) {
      invalidAmountCount += 1;
      lineIssue = `第${lineLabel}行不能同时填写借方和贷方金额`;
    } else if (debitCents === 0 && creditCents === 0) {
      invalidAmountCount += 1;
      lineIssue = `第${lineLabel}行借方和贷方金额不能同时为0`;
    }

    if (lineIssue) {
      postingIssue = postingIssue || lineIssue;
      invalidLines.push({
        item_id: item.id,
        line_number: lineLabel,
        account_id: item.account_id,
        account_code: item.account_code,
        account_name: item.account_name,
        issue: lineIssue,
      });
    }

    totalDebitCents += debitCents;
    totalCreditCents += creditCents;
  });

  if (!postingIssue && totalDebitCents !== totalCreditCents) {
    postingIssue = `借贷不平衡: 借方 ${(totalDebitCents / 100).toFixed(2)}, 贷方 ${(totalCreditCents / 100).toFixed(2)}`;
  }

  return {
    entry_id: Number(entryId),
    line_count: rows.length,
    invalid_account_count: invalidAccountCount,
    invalid_amount_count: invalidAmountCount,
    total_debit: totalDebitCents / 100,
    total_credit: totalCreditCents / 100,
    amount_balanced: totalDebitCents === totalCreditCents,
    posting_ready: !postingIssue,
    posting_issue: postingIssue,
    invalid_lines: invalidLines,
  };
}

async function getEntryPostingDiagnostics(connection, entryIds, options = {}) {
  const ids = [...new Set(entryIds.map((id) => Number.parseInt(id, 10)))].filter(
    (id) => Number.isInteger(id) && id > 0
  );
  const diagnostics = new Map();

  ids.forEach((id) => {
    diagnostics.set(id, createEmptyPostingDiagnostic(id));
  });

  if (ids.length === 0) {
    return diagnostics;
  }

  const placeholders = ids.map(() => '?').join(',');
  const [items] = await connection.execute(
    `SELECT
       ei.id,
       ei.entry_id,
       ei.line_number,
       ei.account_id,
       ei.debit_amount,
       ei.credit_amount,
       CASE WHEN a.id IS NULL THEN 0 ELSE 1 END AS account_exists,
       a.account_code,
       a.account_name,
       a.is_active
     FROM gl_entry_items ei
     LEFT JOIN gl_accounts a ON a.id = ei.account_id
     WHERE ei.entry_id IN (${placeholders})
     ORDER BY ei.entry_id, ei.line_number, ei.id
     ${options.lock ? 'FOR UPDATE' : ''}`,
    ids
  );

  const rowsByEntryId = new Map();
  ids.forEach((id) => rowsByEntryId.set(id, []));
  items.forEach((item) => {
    const itemEntryId = Number(item.entry_id);
    if (!rowsByEntryId.has(itemEntryId)) {
      rowsByEntryId.set(itemEntryId, []);
    }
    rowsByEntryId.get(itemEntryId).push(item);
  });

  ids.forEach((id) => {
    diagnostics.set(id, buildEntryPostingDiagnostic(id, rowsByEntryId.get(id) || []));
  });

  return diagnostics;
}

async function assertEntryCanBePosted(connection, entryId) {
  const normalizedEntryId = requirePositiveInteger(entryId, 'entryId');
  const diagnostics = await getEntryPostingDiagnostics(connection, [normalizedEntryId], {
    lock: true,
  });
  const diagnostic =
    diagnostics.get(normalizedEntryId) || createEmptyPostingDiagnostic(normalizedEntryId);

  if (!diagnostic.posting_ready) {
    throw new Error(diagnostic.posting_issue || '凭证不满足过账条件');
  }

  return diagnostic;
}

async function resolveOpenPeriodForDates(connection, periodId, entryDate, postingDate) {
  if (periodId) {
    const resolvedPeriodId = requirePositiveInteger(periodId, '会计期间');
    const [periods] = await connection.execute(
      `SELECT id, is_closed, is_locked, period_name, start_date, end_date
       FROM gl_periods
       WHERE id = ?
       FOR UPDATE`,
      [resolvedPeriodId]
    );

    if (periods.length === 0) {
      throw new Error('会计期间不存在');
    }

    const period = periods[0];
    if (!isDateWithinPeriod(entryDate, period) || !isDateWithinPeriod(postingDate, period)) {
      throw new Error(
        `冲销日期 ${entryDate} 或过账日期 ${postingDate} 不在会计期间[${period.period_name} ${toDateString(period.start_date)} 至 ${toDateString(period.end_date)}]内`
      );
    }

    if (isClosedFlag(period.is_closed)) {
      throw new Error(`不能在已关闭的会计期间[${period.period_name}]冲销凭证`);
    }
    if (isClosedFlag(period.is_locked)) {
      throw new Error(`不能在已锁定的会计期间[${period.period_name}]冲销凭证`);
    }

    return period;
  }

  const [periods] = await connection.execute(
    `SELECT id, is_closed, is_locked, period_name, start_date, end_date
     FROM gl_periods
     WHERE ? BETWEEN start_date AND end_date
       AND ? BETWEEN start_date AND end_date
     ORDER BY start_date DESC
     LIMIT 1
     FOR UPDATE`,
    [entryDate, postingDate]
  );

  if (periods.length === 0) {
    throw new Error(`冲销日期 ${entryDate} 和过账日期 ${postingDate} 未匹配到同一个会计期间`);
  }

  if (isClosedFlag(periods[0].is_closed)) {
    throw new Error(`不能在已关闭的会计期间[${periods[0].period_name}]冲销凭证`);
  }
  if (isClosedFlag(periods[0].is_locked)) {
    throw new Error(`不能在已锁定的会计期间[${periods[0].period_name}]冲销凭证`);
  }

  return periods[0];
}

module.exports = {
  requirePositiveInteger,
  toDateString,
  currentDateString,
  normalizeDateInput,
  normalizeMysqlFlag,
  isClosedFlag,
  isActiveFlag,
  parseOptionalBoolean,
  isDateWithinPeriod,
  toCents,
  fromCents,
  normalizeOpeningAmount,
  normalizeOpeningBalanceLine,
  normalizeOpeningSourceType,
  serializeOpeningSourceDetails,
  createOpeningBalanceBatchNo,
  assertOpeningBalancesEditable,
  assertAccountsAvailableForOpeningBalances,
  assertLeafAccountsForManualOpeningBalances,
  assertParentAccountCanAddChild,
  assertAccountCanBeDeactivated,
  createEmptyPostingDiagnostic,
  buildEntryPostingDiagnostic,
  getEntryPostingDiagnostics,
  assertEntryCanBePosted,
  resolveOpenPeriodForDates,
};
