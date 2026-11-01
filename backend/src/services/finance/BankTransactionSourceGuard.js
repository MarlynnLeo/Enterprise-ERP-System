const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');

function businessSourceError() {
  return Object.assign(
    new Error(
      '业务生成或冲销的银行流水不能单独作废，请通过原收付款、费用、税款、资产或资金调拨业务处理'
    ),
    { code: 'BUSINESS_BANK_TRANSACTION', statusCode: 400 }
  );
}

/**
 * A bank journal is only one leg of a business posting. Generic void is reserved
 * for manually entered journals, so it must not undo a settlement or half a
 * transfer. Source records are probed without locking upstream business rows:
 * their original number is created atomically with the journal and survives
 * cancellation. The voucher itself is read with a current lock to cover an
 * approval committed after the caller's initial account-location read.
 */
async function assertManualBankTransaction(connection, transaction, expectedDocumentType) {
  if (
    transaction.related_invoice_id ||
    transaction.related_invoice_type ||
    transaction.tax_return_id ||
    ['税费', '资产处置', 'ar_settlement', 'ap_settlement'].includes(transaction.category)
  ) {
    throw businessSourceError();
  }

  const [links] = await connection.execute(
    `SELECT source_type, source_id, target_type, target_id
       FROM document_links
      WHERE (target_type = ? AND target_id = ?)
         OR (source_type = ? AND source_id = ?)
         OR (target_type = ? AND target_id = ?)`,
    [
      DocType.BANK_TRANSACTION,
      transaction.id,
      DocType.BANK_TRANSACTION,
      transaction.id,
      DocType.FINANCE_VOUCHER,
      transaction.gl_entry_id || 0,
    ]
  );
  if (
    links.some((link) => {
      if (
        link.target_type === DocType.BANK_TRANSACTION &&
        Number(link.target_id) === Number(transaction.id)
      ) {
        return (
          link.source_type !== DocType.FINANCE_VOUCHER ||
          Number(link.source_id) !== Number(transaction.gl_entry_id)
        );
      }
      if (
        link.source_type === DocType.BANK_TRANSACTION &&
        Number(link.source_id) === Number(transaction.id)
      ) {
        return (
          link.target_type !== DocType.FINANCE_VOUCHER ||
          Number(link.target_id) !== Number(transaction.gl_entry_id)
        );
      }
      return (
        link.source_type !== DocType.BANK_TRANSACTION ||
        Number(link.source_id) !== Number(transaction.id)
      );
    })
  ) {
    throw businessSourceError();
  }

  const number = String(transaction.transaction_number || '');
  const originalNumber = number.endsWith('-VOID') ? number.slice(0, -5) : number;
  const reference = transaction.reference_number || originalNumber;
  const probes = [
    [
      `SELECT id FROM ap_payments WHERE bank_account_id = ?
       AND payment_number IN (?, ?, ?) LIMIT 1`,
      [transaction.bank_account_id, number, originalNumber, reference],
    ],
    [
      `SELECT id FROM ar_receipts WHERE bank_account_id = ?
       AND receipt_number IN (?, ?, ?) LIMIT 1`,
      [transaction.bank_account_id, number, originalNumber, reference],
    ],
    [
      `SELECT id FROM expenses WHERE payment_transaction_id = ?
       OR expense_number IN (?, ?) LIMIT 1`,
      [transaction.id, reference, originalNumber],
    ],
    [
      `SELECT id FROM fund_transfer_requests WHERE from_transaction_id = ?
       OR to_transaction_id = ? LIMIT 1`,
      [transaction.id, transaction.id],
    ],
  ];
  for (const [sql, values] of probes) {
    const [sources] = await connection.execute(sql, values);
    if (sources.length) throw businessSourceError();
  }

  if (!transaction.gl_entry_id) return;
  const [entries] = await connection.execute(
    `SELECT id, document_type, document_number, transaction_type, transaction_id,
            is_reversed, reversal_entry_id
       FROM gl_entries WHERE id = ? FOR UPDATE`,
    [transaction.gl_entry_id]
  );
  const entry = entries[0];
  const manualSourceTypes = [null, undefined, '', 'manual', 'bank_transaction'];
  if (
    !entry ||
    entry.document_type !== expectedDocumentType ||
    entry.document_number !== number ||
    !manualSourceTypes.includes(entry.transaction_type) ||
    (entry.transaction_id && Number(entry.transaction_id) !== Number(transaction.id)) ||
    entry.is_reversed === true ||
    entry.is_reversed === 1 ||
    entry.is_reversed === '1' ||
    entry.reversal_entry_id
  ) {
    throw businessSourceError();
  }
  const [sharedJournals] = await connection.execute(
    'SELECT id FROM bank_transactions WHERE gl_entry_id = ? AND id <> ? LIMIT 1',
    [transaction.gl_entry_id, transaction.id]
  );
  if (sharedJournals.length) throw businessSourceError();
}

module.exports = { assertManualBankTransaction };
