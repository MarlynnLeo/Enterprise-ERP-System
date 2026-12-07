const BusinessError = require('../../utils/BusinessError');
const { currentDateString } = require('../../utils/dateUtils');
const { normalizeDateInput, isClosedFlag } = require('../../models/finance/helpers');
const { safeParseId } = require('../../utils/safeParseId');
const DocumentLinkService = require('../business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES } = require('../../constants/documentLinkTypes');

async function getOpenPeriodIdByDate(connection, entryDate) {
  const rawDate =
    entryDate === undefined || entryDate === null || entryDate === ''
      ? currentDateString()
      : entryDate;
  const date = normalizeDateInput(rawDate, '记账日期');
  const [periods] = await connection.execute(
    `SELECT id, period_name, is_closed, is_locked, status
       FROM gl_periods
      WHERE start_date <= ? AND end_date >= ?
      ORDER BY start_date DESC
      LIMIT 1 LOCK IN SHARE MODE`,
    [date, date]
  );
  const period = periods[0];
  if (!period) {
    throw new BusinessError(`日期 ${date} 没有可用的开放会计期间，请先维护会计期间`);
  }
  if (
    isClosedFlag(period.is_closed) ||
    isClosedFlag(period.is_locked) ||
    ['closed', 'locked'].includes(period.status)
  ) {
    throw new BusinessError(`会计期间[${period.period_name}]已关闭或锁定，无法记账`);
  }
  return period.id;
}

async function getAccountIdByCode(connection, accountCode, accountLabel, options = {}) {
  if (!accountCode) throw new BusinessError(`${accountLabel}科目编码未配置`);
  let accounts;
  try {
    [accounts] = await connection.execute(
      `SELECT id,
              (SELECT COUNT(*) FROM gl_accounts child WHERE child.parent_id = gl_accounts.id AND child.is_active = 1) AS active_children
         FROM gl_accounts
        WHERE account_code = ? AND is_active = 1 LIMIT 1 LOCK IN SHARE MODE`,
      [accountCode]
    );
  } catch {
    [accounts] = await connection.execute(
      'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = 1 LIMIT 1 LOCK IN SHARE MODE',
      [accountCode]
    );
  }
  if (!accounts.length) {
    throw new BusinessError(`${accountLabel}科目 ${accountCode} 不存在或未启用`);
  }
  if (Number(accounts[0].active_children) > 0 && options.allowParent !== true) {
    const LeafAccountResolver = require('./LeafAccountResolver');
    const defaultExcludes = String(accountCode).trim() === '2202' ? ['220201'] : [];
    return await LeafAccountResolver.resolveLeafAccountId(connection, {
      accountId: accounts[0].id,
      currencyCode: options.currencyCode || 'CNY',
      excludeCodes: options.excludeCodes || defaultExcludes,
      label: accountLabel,
    });
  }
  return accounts[0].id;
}

async function linkDocumentToVoucher(
  connection,
  sourceType,
  sourceId,
  sourceCode,
  entryId,
  createdBy
) {
  const normalizedSourceId = safeParseId(sourceId, '源单据ID');
  const normalizedEntryId = safeParseId(entryId, '会计凭证ID');
  const [entries] = await connection.execute('SELECT entry_number FROM gl_entries WHERE id = ?', [
    normalizedEntryId,
  ]);
  if (!entries.length) {
    throw new BusinessError('会计凭证不存在，无法关联业务单据', null, 'VOUCHER_NOT_FOUND');
  }
  const entryNumber = entries[0].entry_number;
  await DocumentLinkService.createLink(
    {
      source_type: sourceType,
      source_id: normalizedSourceId,
      source_code: sourceCode,
      target_type: DOCUMENT_LINK_TYPES.FINANCE_VOUCHER,
      target_id: normalizedEntryId,
      target_code: entryNumber,
      link_type: 'generate',
      created_by: createdBy || null,
    },
    connection
  );
  return entryNumber;
}

function invoiceVoucherJoinSql(side) {
  if (!['ar', 'ap'].includes(side)) throw new Error('Unsupported invoice side');
  const sourceType =
    side === 'ar' ? DOCUMENT_LINK_TYPES.AR_INVOICE : DOCUMENT_LINK_TYPES.AP_INVOICE;
  return `LEFT JOIN gl_entries gle ON gle.id = (
    SELECT e.id
      FROM document_links dl
      JOIN gl_entries e ON e.id = dl.target_id
     WHERE dl.source_type = '${sourceType}'
       AND dl.source_id = a.id
       AND dl.target_type = '${DOCUMENT_LINK_TYPES.FINANCE_VOUCHER}'
       AND COALESCE(e.is_reversed, 0) = 0
     ORDER BY e.id DESC
     LIMIT 1
  )`;
}

module.exports = {
  getOpenPeriodIdByDate,
  getAccountIdByCode,
  linkDocumentToVoucher,
  invoiceVoucherJoinSql,
};
