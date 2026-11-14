const { logger } = require('../../utils/logger');
const {
  getOpenPeriodIdByDate,
  getAccountIdByCode,
  linkDocumentToVoucher,
} = require('../../services/finance/postingContext');
const db = require('../../config/db');
const financeModel = require('../finance');
const {
  DOCUMENT_TYPE_MAPPING,
  INVOICE_STATUS,
  MANUAL_INVOICE_STATUS_TRANSITIONS,
} = require('../../constants/financeConstants');
const AccountMappingService = require('../../services/finance/AccountMappingService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { financeConfig } = require('../../config/financeConfig');
const { accountingConfig } = require('../../config/accountingConfig');
const { toCents, fromCents } = require('../../utils/finance/settlementMath');
const { resolveActorUserId } = require('../../utils/userUtils');
const { resolveVoucherCurrency } = require('../../services/finance/invoiceVoucherLines');

const resolveInvoiceItemAmount = (item) =>
  item.amount !== undefined && item.amount !== null
    ? parseFloat(item.amount)
    : (parseFloat(item.quantity) || 0) * (parseFloat(item.unit_price) || 0);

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
      `应付发票明细合计 ${fromCents(itemTotalCents).toFixed(2)} 与发票总额 ${fromCents(totalCents).toFixed(2)} 不一致`
    );
  }
};

const normalizeInvoiceAmountPolicy = (invoiceData) => {
  const totalCents = toCents(invoiceData.total_amount);
  if (totalCents < 0 && invoiceData.source_type !== 'purchase_return') {
    throw new Error('Negative AP invoices must be purchase_return credit notes');
  }

  return {
    totalAmount: fromCents(totalCents),
    absoluteAmount: Math.abs(totalCents) / 100,
    isCreditNote: totalCents < 0,
  };
};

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
    const error = new Error('应付发票制单人与财务审核人必须分离');
    error.code = 'SEPARATION_OF_DUTIES';
    error.statusCode = 403;
    throw error;
  }
  return approverId;
}

const assertManualStatusTransition = (currentStatus, nextStatus, invoice = null) => {
  if (currentStatus === nextStatus) {
    return;
  }

  const allowedTargets = MANUAL_INVOICE_STATUS_TRANSITIONS[currentStatus] || [];
  if (!allowedTargets.includes(nextStatus)) {
    throw new Error(
      `不允许从"${currentStatus}"手工变更为"${nextStatus}"；付款状态只能由付款/作废流程自动维护`
    );
  }

  // 已确认/逾期 → 取消：必须未付款
  if (
    nextStatus === INVOICE_STATUS.CANCELLED &&
    [INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.OVERDUE].includes(currentStatus)
  ) {
    const paid = Math.abs(toCents(invoice?.paid_amount || 0));
    if (paid > 0) {
      throw new Error('发票已有付款记录，不能直接取消；请先作废相关付款');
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
    [DOCUMENT_TYPE_MAPPING.PURCHASE_INVOICE, documentNumber]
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

const resolvePurchaseInvoiceAccounts = async (connection, invoice) => {
  if (invoice.gl_entry) {
    return {
      purchaseCostAccountId:
        invoice.gl_entry.purchase_cost_account_id || invoice.gl_entry.expense_account_id,
      payableAccountId: invoice.gl_entry.payable_account_id,
    };
  }

  const mapping = await AccountMappingService.getDefaultMapping('purchase_invoice', {
    supplier_id: invoice.supplier_id,
  });

  if (mapping && mapping.debit_account_id && mapping.credit_account_id) {
    return {
      purchaseCostAccountId: mapping.debit_account_id,
      payableAccountId: mapping.credit_account_id,
    };
  }

  await accountingConfig.loadFromDatabase(db);
  // 专业默认：借 GR/IR（暂估应付），与入库集成路径一致；无 GR/IR 再回退采购成本
  let debitAccountId;
  try {
    debitAccountId = await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('GR_IR'),
      'GR/IR暂估'
    );
  } catch {
    debitAccountId = await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('PURCHASE_COST'),
      '采购成本'
    );
  }
  return {
    purchaseCostAccountId: debitAccountId,
    payableAccountId: await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('ACCOUNTS_PAYABLE'),
      '应付账款'
    ),
  };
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

  const { purchaseCostAccountId, payableAccountId } = await resolvePurchaseInvoiceAccounts(
    connection,
    invoice
  );
  await accountingConfig.loadFromDatabase(db);
  await financeConfig.loadFromDatabase(db);
  const inputTaxAccountId =
    invoice.gl_entry?.input_tax_account_id ||
    (await getAccountIdByCode(
      connection,
      accountingConfig.getAccountCode('VAT_INPUT_TAX'),
      '进项税额'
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
  // 价税分离 fail-closed：有税额时必须拆进项税，禁止采购成本含税
  const { TAX_SPLIT_FAIL_CLOSED } = require('../../constants/financeConstants');
  const canSplitTax =
    taxAbs > 0.0001 && inputTaxAccountId && Math.abs(netAbs + taxAbs - totalAbs) <= 0.02;
  if (taxAbs > 0.0001 && !canSplitTax) {
    if (TAX_SPLIT_FAIL_CLOSED) {
      if (!inputTaxAccountId) {
        throw new Error(
          '未配置进项税科目(VAT_INPUT_TAX)，禁止确认含税应付发票（价税分离 fail-closed）'
        );
      }
      throw new Error(
        `价税金额不平（未税 ${netAbs} + 税 ${taxAbs} ≠ 合计 ${totalAbs}），禁止确认发票`
      );
    }
    logger.warn('[AP] 价税分离失败，降级两行价税合计', {
      invoiceNumber: invoice.invoice_number,
      netAbs,
      taxAbs,
      totalAbs,
    });
  }
  const splitTax = canSplitTax;
  const { currency_code: currency, exchange_rate: rate } = resolveVoucherCurrency(invoice);
  const isCn = amountPolicy.isCreditNote;

  const supplierId = invoice.supplier_id ? Number(invoice.supplier_id) : null;
  let items = splitTax
    ? [
        {
          account_id: purchaseCostAccountId,
          debit_amount: isCn ? 0 : netAbs,
          credit_amount: isCn ? netAbs : 0,
          currency_code: currency,
          exchange_rate: rate,
          supplier_id: supplierId,
          description: `采购/GR-IR(未税) - 发票号: ${invoice.invoice_number}`,
        },
        {
          account_id: inputTaxAccountId,
          debit_amount: isCn ? 0 : taxAbs,
          credit_amount: isCn ? taxAbs : 0,
          currency_code: currency,
          exchange_rate: rate,
          description: `进项税额 - 发票号: ${invoice.invoice_number}`,
        },
        {
          account_id: payableAccountId,
          debit_amount: isCn ? totalAbs : 0,
          credit_amount: isCn ? 0 : totalAbs,
          currency_code: currency,
          exchange_rate: rate,
          supplier_id: supplierId,
          description: `应付账款(价税合计) - 发票号: ${invoice.invoice_number}`,
        },
      ]
    : [
        {
          account_id: purchaseCostAccountId,
          debit_amount: isCn ? 0 : totalAbs,
          credit_amount: isCn ? totalAbs : 0,
          currency_code: currency,
          exchange_rate: rate,
          supplier_id: supplierId,
          description: `采购/GR-IR - 发票号: ${invoice.invoice_number}`,
        },
        {
          account_id: payableAccountId,
          debit_amount: isCn ? totalAbs : 0,
          credit_amount: isCn ? 0 : totalAbs,
          currency_code: currency,
          exchange_rate: rate,
          supplier_id: supplierId,
          description: `应付账款 - 发票号: ${invoice.invoice_number}`,
        },
      ];

  const {
    prepareInvoiceVoucherLines,
    loadInvoiceLineMetadata,
  } = require('../../services/finance/invoiceVoucherLines');
  const invoiceMetadata = await loadInvoiceLineMetadata(connection, invoice, 'ap');
  items = prepareInvoiceVoucherLines(items, invoiceMetadata, {
    quantityAccountId: purchaseCostAccountId,
    roleByAccount: {
      [purchaseCostAccountId]: 'cost',
      [payableAccountId]: 'payable',
      [inputTaxAccountId]: 'tax',
    },
  });

  const entryId = await financeModel.createEntry(
    {
      entry_date: invoice.invoice_date,
      posting_date: invoice.invoice_date,
      document_type: DOCUMENT_TYPE_MAPPING.PURCHASE_INVOICE,
      document_number: invoice.invoice_number,
      period_id: periodId,
      description: `供应商 ${invoice.supplier_name || '未知供应商'} 应付账款`,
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
    DocType.AP_INVOICE,
    invoice.id,
    invoice.invoice_number,
    entryId,
    createdBy
  );

  return { entryId, entryNumber };
};

const buildPaymentGlEntry = async (connection, paymentData) => {
  if (paymentData.gl_entry) {
    return paymentData.gl_entry;
  }

  await accountingConfig.loadFromDatabase(db);
  await financeConfig.loadFromDatabase(db);
  const payableAccountId = await getAccountIdByCode(
    connection,
    accountingConfig.getAccountCode('ACCOUNTS_PAYABLE'),
    '应付账款'
  );
  const cashOrBankCode =
    paymentData.payment_method === '现金'
      ? accountingConfig.getAccountCode('CASH')
      : accountingConfig.getAccountCode('BANK_DEPOSIT');
  const bankAccountId = await getAccountIdByCode(connection, cashOrBankCode, '银行/现金');
  const periodId = await getOpenPeriodIdByDate(connection, paymentData.payment_date);

  return {
    period_id: periodId,
    created_by: paymentData.created_by || financeConfig.get('system.defaultCreator', null),
    payable_account_id: payableAccountId,
    bank_account_id: bankAccountId,
  };
};

module.exports = {
  resolveInvoiceItemAmount,
  assertInvoiceItemsMatchTotal,
  normalizeInvoiceAmountPolicy,
  resolveInvoiceApprover,
  assertManualStatusTransition,
  ensureNoActiveInvoiceEntry,
  linkBankTransactionToVoucher,
  resolvePurchaseInvoiceAccounts,
  createInvoiceConfirmationEntry,
  buildPaymentGlEntry,
};
