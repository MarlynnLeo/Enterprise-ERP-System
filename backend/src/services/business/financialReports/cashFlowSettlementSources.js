// Recover AP/AR cash purposes across periods from the original posted voucher.
const { loadReceiptCostSources } = require('./cashFlowBusinessSources');
const matches = (code, prefixes) =>
  prefixes.some((prefix) => String(code).startsWith(String(prefix)));
const netCents = (row) =>
  Math.round(Number(row.debit_amount || 0) * 100) -
  Math.round(Number(row.credit_amount || 0) * 100);
const invoiceNumberOf = (row) =>
  row.invoice_number ||
  (['invoice', 'purchase_invoice', 'sales_invoice', 'ap_invoice', 'ar_invoice'].includes(
    row.document_type
  )
    ? row.document_number
    : null);

async function loadCashSettlementSources(connection, endDate, codes, categories) {
  const settlements = [...(codes.receivables || []), ...(codes.payables || [])];
  const purposes = {
    investing: [
      'fixedAssets',
      'intangibleAssets',
      'constructionInProgress',
      'fixedAssetClearing',
      'fixedAssetImpairment',
    ],
    loans: ['shortLoans', 'longLoans'],
    capital: ['paidInCapital'],
  };
  const purposeCodes = Object.fromEntries(
    Object.entries(purposes).map(([key, names]) => [
      key,
      names.flatMap((name) => codes[name] || []),
    ])
  );
  const cash = codes.cashEquivalents || [];
  const operating = [...(codes.inventory || []), ...(codes.taxes || [])];
  if (!settlements.length || !cash.length) return new Map();
  const predicate = (alias, prefixes) =>
    prefixes.map(() => `${alias}.account_code LIKE ?`).join(' OR ');
  const [rows] = await connection.execute(
    `SELECT e.id AS entry_id, e.document_type, e.document_number, ei.account_id,
            ei.invoice_number, a.account_code, ei.debit_amount, ei.credit_amount
       FROM gl_entries e
       JOIN gl_entry_items ei ON ei.entry_id = e.id
       JOIN gl_accounts a ON a.id = ei.account_id
      WHERE e.is_posted = 1 AND e.entry_date <= ?
        AND COALESCE(e.document_type, '') NOT IN ('profit_loss_transfer', 'year_end_transfer', '损益结转', '年度结转')
        AND EXISTS (SELECT 1 FROM gl_entry_items si JOIN gl_accounts sa ON sa.id=si.account_id
                    WHERE si.entry_id=e.id AND (${predicate('sa', settlements)}))
        AND NOT EXISTS (SELECT 1 FROM gl_entry_items ci JOIN gl_accounts ca ON ca.id=ci.account_id
                        WHERE ci.entry_id=e.id AND (${predicate('ca', cash)}))
      ORDER BY e.id, ei.line_number`,
    [endDate, ...settlements.map((code) => `${code}%`), ...cash.map((code) => `${code}%`)]
  );
  const entries = new Map();
  for (const row of rows) {
    if (!netCents(row)) continue;
    const entry = entries.get(row.entry_id) || {
      controls: [],
      purposes: new Set(),
      grir: false,
      debitCents: 0,
      number: row.document_number,
      documentType: row.document_type,
    };
    entry.debitCents += Math.max(0, netCents(row));
    if (matches(row.account_code, codes.grir || [])) entry.grir = true;
    if (matches(row.account_code, settlements)) entry.controls.push(row);
    else {
      const category = categories.get(Number(row.account_id));
      entry.purposes.add(
        ['income', 'cost', 'expense'].includes(category)
          ? 'operating'
          : Object.keys(purposeCodes).find((key) => matches(row.account_code, purposeCodes[key])) ||
              (matches(row.account_code, operating) ? 'operating' : 'mixed')
      );
    }
    entries.set(row.entry_id, entry);
  }
  const receiptSources = [...entries.values()].some((entry) => entry.grir)
    ? await loadReceiptCostSources(connection, endDate)
    : new Map();
  const byNumber = new Map();
  for (const entry of entries.values()) {
    if (entry.documentType !== 'inventory_inbound') continue;
    const candidates = byNumber.get(entry.number) || [];
    candidates.push(entry);
    byNumber.set(entry.number, candidates);
  }
  const sources = new Map();
  for (const entry of entries.values()) {
    const [purpose] = [...entry.purposes];
    let group = entry.purposes.size === 1 && purpose !== 'mixed' ? purpose : null;
    const isInvoice = entry.controls.some((row) => invoiceNumberOf(row));
    if (entry.grir && isInvoice) {
      const numbers = [...new Set(entry.controls.map(invoiceNumberOf).filter(Boolean))];
      const receiptPurposes = new Set();
      for (const number of numbers) {
        const costs = receiptSources.get(number);
        if (!costs?.length) receiptPurposes.add(null);
        const requiredByVoucher = new Map();
        for (const cost of costs || []) {
          const originals = cost.numbers.flatMap((candidate) => byNumber.get(candidate) || []);
          const original = originals[0];
          if (!cost.valid || originals.length !== 1) receiptPurposes.add(null);
          else
            requiredByVoucher.set(
              original,
              (requiredByVoucher.get(original) || 0) + cost.expectedCents
            );
        }
        for (const [original, expectedCents] of requiredByVoucher) {
          // Legacy vouchers aggregate multiple frozen lines of one material.
          // A single GL amount cannot be reused as evidence for each line.
          receiptPurposes.add(
            original.debitCents === expectedCents &&
              original.purposes.size === 1 &&
              original.purposes.has('operating')
              ? 'operating'
              : null
          );
        }
      }
      // Tax is not evidence of the purpose of the untaxed GR/IR amount.
      group =
        receiptPurposes.size === 1 &&
        receiptPurposes.has('operating') &&
        [...entry.purposes].every((value) => value === 'operating')
          ? 'operating'
          : null;
    }
    for (const row of entry.controls) {
      const source = sources.get(Number(row.account_id)) || {
        named: new Map(),
        unknown: false,
        nonOperating: false,
      };
      if (group !== 'operating') source.nonOperating = true;
      const number = invoiceNumberOf(row);
      if (!number) source.unknown = true;
      else if (source.named.has(number) && source.named.get(number) !== group)
        source.named.set(number, null);
      else source.named.set(number, group);
      sources.set(Number(row.account_id), source);
    }
  }
  return sources;
}

function classifyCashSettlement(entry, sources, linkedInvoices = {}) {
  if (!entry.hasCashLine || !entry.cash || !entry.settlementLines.length) return null;
  const purposes = new Set();
  for (const line of entry.settlementLines) {
    const source = sources.get(line.accountId);
    const numbers = line.invoiceNumber
      ? [line.invoiceNumber]
      : [...(linkedInvoices[line.group] || [])];
    if (numbers.length) {
      for (const number of numbers) purposes.add(source?.named.get(number) ?? null);
    } else if (!source) purposes.add(line.requiresSource ? null : 'operating');
    // Trade balances need the original invoice. An absent asset match is not
    // evidence of an operating purchase, especially for imported opening AP/AR.
    else if (!line.requiresSource && !source.nonOperating) purposes.add('operating');
    else purposes.add(null);
  }
  if (purposes.size === 1 && purposes.has('operating')) return null;
  if (purposes.size !== 1 || purposes.has(null) || entry.otherNonSettlement) return { group: null };
  return { group: [...purposes][0] };
}

module.exports = { loadCashSettlementSources, classifyCashSettlement, invoiceNumberOf };
