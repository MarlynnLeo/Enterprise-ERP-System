const { logger } = require('../../utils/logger');
const {
  getOpenPeriodIdByDate,
  getAccountIdByCode,
  linkDocumentToVoucher,
} = require('../../services/finance/postingContext');
const db = require('../../config/db');
const financeModel = require('../finance');
const { accountingConfig } = require('../../config/accountingConfig');
const { financeConfig } = require('../../config/financeConfig');
const {
  DOCUMENT_TYPE_MAPPING,
  INVOICE_STATUS,
  MANUAL_INVOICE_STATUS_TRANSITIONS,
} = require('../../constants/financeConstants');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { toCents, fromCents } = require('../../utils/finance/settlementMath');
const { resolveActorUserId } = require('../../utils/userUtils');
const { resolveVoucherCurrency } = require('../../services/finance/invoiceVoucherLines');

const resolveInvoiceItemAmount = (item) =>
  item.amount !== undefined && item.amount !== null
    ? parseFloat(item.amount)
    : (parseFloat(item.quantity) || 0) * (parseFloat(item.unit_price) || 0);

async function resolveInvoiceApprover(connection, invoice, options = {}) {
  const approverId = await resolveActorUserId(
    connection,
    options.approver_id,
    options.approverId,
    options.updated_by,
    options.created_by
  );
  const makerId = Number(invoice.created_by || 0);
  if (makerId && makerId === Number(approverId)) {
    const error = new Error('应收发票制单人与财务审核人必须分离');
    error.code = 'SEPARATION_OF_DUTIES';
    error.statusCode = 403;
    throw error;
  }
  return approverId;
}

const assertInvoiceItemsMatchTotal = (items, totalAmount, invoiceData = {}) => {
  if (!Array.isArray(items) || items.length === 0) return;

  const totalCents = toCents(totalAmount);
  const subtotalCents = toCents(
    invoiceData.amount_excluding_tax ?? invoiceData.subtotal ?? invoiceData.subtotal_amount
  );
  const taxCents = toCents(invoiceData.tax_amount);
  const itemTotalCents = items.reduce(
    (sum, item) => sum + toCents(resolveInvoiceItemAmount(item)),
    0
  );
  if (itemTotalCents === subtotalCents && subtotalCents + taxCents === totalCents) {
    return;
  }
  if (itemTotalCents !== totalCents) {
    throw new Error(
      `应收发票明细合计 ${fromCents(itemTotalCents).toFixed(2)} 与发票总额 ${fromCents(totalCents).toFixed(2)} 不一致`
    );
  }
};

const normalizeInvoiceAmountPolicy = (invoiceData) => {
  const totalCents = toCents(invoiceData.total_amount);
  if (totalCents < 0 && invoiceData.source_type !== 'sales_return') {
    throw new Error('Negative AR invoices must be sales_return credit notes');
  }

  return {
    totalAmount: fromCents(totalCents),
    absoluteAmount: Math.abs(totalCents) / 100,
    isCreditNote: totalCents < 0,
  };
};

const assertManualStatusTransition = (currentStatus, nextStatus, invoice = null) => {
  if (currentStatus === nextStatus) {
    return;
  }

  const allowedTargets = MANUAL_INVOICE_STATUS_TRANSITIONS[currentStatus] || [];
  if (!allowedTargets.includes(nextStatus)) {
    throw new Error(
      `不允许从"${currentStatus}"手工变更为"${nextStatus}"；收款状态只能由收款/作废流程自动维护`
    );
  }

  if (
    nextStatus === INVOICE_STATUS.CANCELLED &&
    [INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.OVERDUE].includes(currentStatus)
  ) {
    const paid = Math.abs(toCents(invoice?.paid_amount || 0));
    if (paid > 0) {
      throw new Error('发票已有收款记录，不能直接取消；请先作废相关收款');
    }
  }
};

const ensureNoActiveInvoiceEntry = async (connection, documentNumber) => {
  const [entries] = await connection.execute(
    `SELECT id
     FROM gl_entries
     WHERE document_type = ?
       AND document_number = ?
       AND (is_reversed IS NULL OR is_reversed = 0)
     LIMIT 1`,
    [DOCUMENT_TYPE_MAPPING.SALES_INVOICE, documentNumber]
  );

  return entries.length === 0;
};

const linkBankTransactionToVoucher = async (
  connection,
  bankTransactionId,
  bankTransactionNumber,
  entryId,
  createdBy
) => {
  if (!bankTransactionId || !entryId) return null;
  return await linkDocumentToVoucher(
    connection,
    DocType.BANK_TRANSACTION,
    bankTransactionId,
    bankTransactionNumber,
    entryId,
    createdBy
  );
};

const createInvoiceConfirmationEntry = async (connection, invoice, createdBy = null) => {
  const { resolveActorUserId } = require('../../utils/userUtils');
  createdBy = await resolveActorUserId(
    connection,
    createdBy,
    invoice.created_by,
    invoice.updated_by,
    invoice.gl_entry?.created_by
  );
  const shouldCreateEntry = await ensureNoActiveInvoiceEntry(connection, invoice.invoice_number);
  if (!shouldCreateEntry) {
    return null;
  }

  await accountingConfig.loadFromDatabase(db);
  await financeConfig.loadFromDatabase(db);
  const receivableAccountId =
    invoice.gl_entry?.receivable_account_id ||
    (await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('ACCOUNTS_RECEIVABLE'),
      '应收账款'
    ));
  const incomeAccountId =
    invoice.gl_entry?.income_account_id ||
    (await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('SALES_REVENUE'),
      '销售收入'
    ));
  // 价税分离：有税额时贷记销项税，避免收入含税
  const outputTaxAccountId =
    invoice.gl_entry?.output_tax_account_id ||
    (await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('VAT_OUTPUT_TAX'),
      '销项税额'
    ).catch(() => null));

  const periodId = await getOpenPeriodIdByDate(connection, invoice.invoice_date);
  const amountPolicy = normalizeInvoiceAmountPolicy(invoice);
  const totalAbs = amountPolicy.absoluteAmount;
  const taxAbs = Math.abs(toCents(invoice.tax_amount || 0)) / 100;
  let netAbs =
    Math.abs(
      toCents(invoice.amount_excluding_tax ?? invoice.subtotal ?? invoice.subtotal_amount ?? 0)
    ) / 100;
  if (netAbs <= 0 && totalAbs > 0) {
    netAbs = Math.max(0, Math.round((totalAbs - taxAbs) * 100) / 100);
  }
  // 价税分离：税额>0 时必须拆分；fail-closed 时禁止降级为收入含税两行
  const { TAX_SPLIT_FAIL_CLOSED } = require('../../constants/financeConstants');
  const canSplitTax =
    taxAbs > 0.0001 && outputTaxAccountId && Math.abs(netAbs + taxAbs - totalAbs) <= 0.02;
  if (taxAbs > 0.0001 && !canSplitTax) {
    if (TAX_SPLIT_FAIL_CLOSED) {
      if (!outputTaxAccountId) {
        throw new Error(
          '未配置销项税科目(VAT_OUTPUT_TAX)，禁止确认含税应收发票（价税分离 fail-closed）'
        );
      }
      throw new Error(
        `价税金额不平（未税 ${netAbs} + 税 ${taxAbs} ≠ 合计 ${totalAbs}），禁止确认发票`
      );
    }
    logger.warn('[AR] 价税分离失败，降级两行价税合计', {
      invoiceNumber: invoice.invoice_number,
      netAbs,
      taxAbs,
      totalAbs,
    });
  }
  const splitTax = canSplitTax;
  const { currency_code: currency, exchange_rate: rate } = resolveVoucherCurrency(invoice);
  const isCn = amountPolicy.isCreditNote;

  const customerId = invoice.customer_id ? Number(invoice.customer_id) : null;
  let items = splitTax
    ? [
        {
          account_id: receivableAccountId,
          debit_amount: isCn ? 0 : totalAbs,
          credit_amount: isCn ? totalAbs : 0,
          currency_code: currency,
          exchange_rate: rate,
          customer_id: customerId,
          description: `应收账款(价税合计) - 发票号: ${invoice.invoice_number}`,
        },
        {
          account_id: incomeAccountId,
          debit_amount: isCn ? netAbs : 0,
          credit_amount: isCn ? 0 : netAbs,
          currency_code: currency,
          exchange_rate: rate,
          description: `销售收入(未税) - 发票号: ${invoice.invoice_number}`,
        },
        {
          account_id: outputTaxAccountId,
          debit_amount: isCn ? taxAbs : 0,
          credit_amount: isCn ? 0 : taxAbs,
          currency_code: currency,
          exchange_rate: rate,
          description: `销项税额 - 发票号: ${invoice.invoice_number}`,
        },
      ]
    : [
        {
          account_id: receivableAccountId,
          debit_amount: isCn ? 0 : totalAbs,
          credit_amount: isCn ? totalAbs : 0,
          currency_code: currency,
          exchange_rate: rate,
          customer_id: customerId,
          description: `应收账款 - 发票号: ${invoice.invoice_number}`,
        },
        {
          account_id: incomeAccountId,
          debit_amount: isCn ? totalAbs : 0,
          credit_amount: isCn ? 0 : totalAbs,
          currency_code: currency,
          exchange_rate: rate,
          description: `销售收入 - 发票号: ${invoice.invoice_number}`,
        },
      ];

  const {
    prepareInvoiceVoucherLines,
    loadInvoiceLineMetadata,
  } = require('../../services/finance/invoiceVoucherLines');
  const invoiceMetadata = await loadInvoiceLineMetadata(connection, invoice, 'ar');
  items = prepareInvoiceVoucherLines(items, invoiceMetadata, {
    quantityAccountId: incomeAccountId,
    roleByAccount: {
      [receivableAccountId]: 'receivable',
      [incomeAccountId]: 'income',
      [outputTaxAccountId]: 'tax',
    },
  });

  const entryId = await financeModel.createEntry(
    {
      entry_date: invoice.invoice_date,
      posting_date: invoice.invoice_date,
      document_type: DOCUMENT_TYPE_MAPPING.SALES_INVOICE,
      document_number: invoice.invoice_number,
      period_id: periodId,
      description: `客户 ${invoice.customer_name || '未知客户'} 应收账款`,
      created_by: createdBy,
      status: 'posted',
      is_posted: 1,
    },
    items,
    connection,
    { allowFxRoundingAdjustment: true }
  );

  const entryNumber = await linkDocumentToVoucher(
    connection,
    DocType.AR_INVOICE,
    invoice.id,
    invoice.invoice_number,
    entryId,
    createdBy
  );

  return { entryId, entryNumber };
};

const buildReceiptGlEntry = async (connection, receiptData) => {
  if (receiptData.gl_entry) {
    return receiptData.gl_entry;
  }

  await accountingConfig.loadFromDatabase(db);
  const receivableAccountId = await getAccountIdByCode(
    connection,
    accountingConfig.getAccountCode('ACCOUNTS_RECEIVABLE'),
    '应收账款'
  );
  const cashOrBankCode =
    receiptData.payment_method === '现金'
      ? accountingConfig.getAccountCode('CASH')
      : accountingConfig.getAccountCode('BANK_DEPOSIT');
  const bankAccountId = await getAccountIdByCode(connection, cashOrBankCode, '银行/现金');
  const periodId = await getOpenPeriodIdByDate(connection, receiptData.receipt_date);

  return {
    period_id: periodId,
    created_by: receiptData.created_by || financeConfig.get('system.defaultCreator', null),
    receivable_account_id: receivableAccountId,
    bank_account_id: bankAccountId,
  };
};

module.exports = {
  resolveInvoiceItemAmount,
  resolveInvoiceApprover,
  assertInvoiceItemsMatchTotal,
  normalizeInvoiceAmountPolicy,
  assertManualStatusTransition,
  ensureNoActiveInvoiceEntry,
  linkBankTransactionToVoucher,
  createInvoiceConfirmationEntry,
  buildReceiptGlEntry,
};
