'use strict';

const Decimal = require('decimal.js');
const BusinessError = require('../../utils/BusinessError');
const { requirePositiveInteger } = require('../../models/finance/helpers');
const { BANK_BACKED_PAYMENT_METHODS } = require('../../constants/financeConstants');
const {
  parseSettlementLine,
  assertInvoiceSettlementsEligible,
} = require('../../utils/finance/settlementMath');

const round = (value) => new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const amount = (value, label) => {
  try {
    if (!['string', 'number'].includes(typeof value) || String(value).trim() === '')
      throw new Error();
    const result = new Decimal(value);
    if (!result.isFinite()) throw new Error();
    return result;
  } catch {
    throw new BusinessError(`${label}必须为有效数字`);
  }
};

function allocateBaseSettlement({ invoice, originalBase, previous = [], cashAmount }) {
  const total = amount(invoice.total_amount, '发票原币总额');
  const paid = amount(invoice.paid_amount ?? 0, '发票已核销原币金额');
  const rate = amount(invoice.exchange_rate, '发票确认汇率');
  const book = amount(originalBase, '发票原本位币金额');
  const cash = amount(cashAmount, '本次原币金额');
  if (
    cash.decimalPlaces() > 2 ||
    cash.lte(0) ||
    total.lte(0) ||
    paid.lt(0) ||
    paid.plus(cash).gt(total)
  ) {
    throw new BusinessError('美元收付金额必须大于0、最多2位小数且不能超过发票余额');
  }
  if (!book.eq(round(total.times(rate))))
    throw new BusinessError('原美元发票控制科目本位金额与确认汇率不一致，请先核对');
  let previousForeign = new Decimal(0),
    previousBase = new Decimal(0);
  for (const row of previous) {
    const prevRate = amount(row.exchange_rate, '历史结算汇率');
    if (
      row.base_settlement_amount == null ||
      row.currency_code !== 'USD' ||
      prevRate.lte(0) ||
      Number(row.discount_amount || 0) !== 0
    ) {
      throw new BusinessError('历史美元核销缺少本位币分配记录或汇率无效，不能继续核销');
    }
    const foreign = amount(row.amount, '历史原币金额');
    const base = amount(row.base_settlement_amount, '历史本位核销金额');
    if (foreign.lte(0) || base.lte(0)) throw new BusinessError('历史美元核销记录无效，请先核对');
    previousForeign = previousForeign.plus(foreign);
    previousBase = previousBase.plus(base);
  }
  if (
    !previousForeign.eq(paid) ||
    previousBase.gt(book) ||
    !amount(invoice.balance_amount, '发票余额').eq(total.minus(paid))
  ) {
    throw new BusinessError('发票历史核销与原币/本位币记录不一致，不能继续核销');
  }
  const cumulative = paid.plus(cash);
  const isFinalSettlement = cumulative.eq(total);
  const base = (isFinalSettlement ? book : round(cumulative.times(rate))).minus(previousBase);
  const adjustment = base.minus(round(cash.times(rate)));
  const maxAllowedAdjustment = isFinalSettlement ? '0.05' : '0.01';
  if (
    base.lte(0) ||
    base.gt(book.minus(previousBase)) ||
    adjustment.abs().gt(maxAllowedAdjustment)
  ) {
    throw new BusinessError('美元部分核销的本位币尾差无法可靠分配，请核对历史核销记录');
  }
  return { baseAmount: base.toFixed(2), roundingAdjustment: adjustment.toFixed(2) };
}

async function originalInvoiceControl(connection, kind, invoice) {
  const [entries] = await connection.execute(
    `SELECT e.id FROM gl_entries e WHERE e.document_type IN ('invoice', 'sales_invoice', 'purchase_invoice', '销售发票', '采购发票') AND e.is_posted = 1
       AND COALESCE(e.is_reversed, 0) = 0 AND e.reversal_entry_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM gl_entries original WHERE original.reversal_entry_id = e.id)
       AND (EXISTS (SELECT 1 FROM document_links dl WHERE dl.source_type = ? AND dl.source_id = ?
         AND dl.target_type = 'finance_voucher' AND dl.target_id = e.id) OR e.document_number = ?)
       ORDER BY e.id LOCK IN SHARE MODE`,
    [`${kind}_invoice`, invoice.id, invoice.invoice_number]
  );
  if (entries.length !== 1)
    throw new BusinessError(`美元发票 ${invoice.invoice_number} 缺少唯一原始已过账凭证，不能核销`);
  const [items] = await connection.execute(
    'SELECT id, entry_id, line_number, account_id, debit_amount, credit_amount, description, cost_center_id, project_id, created_at, updated_at, currency_code, exchange_rate, customer_id, supplier_id, employee_id, department_id, quantity, unit_name, unit_price, foreign_amount, base_rounding_adjustment, settlement_method, invoice_number, project_name, employee_source FROM gl_entry_items WHERE entry_id = ? ORDER BY line_number, id LOCK IN SHARE MODE',
    [entries[0].id]
  );
  const party = kind === 'ar' ? 'customer_id' : 'supplier_id';
  const side = kind === 'ar' ? 'debit_amount' : 'credit_amount';
  const opposite = kind === 'ar' ? 'credit_amount' : 'debit_amount';
  const candidates = items.filter(
    (item) =>
      item.currency_code === 'USD' &&
      Number(item[party]) === Number(invoice[party]) &&
      Number(item[side]) > 0 &&
      Number(item[opposite] || 0) === 0 &&
      item.foreign_amount != null &&
      amount(item.foreign_amount, '原凭证外币金额').eq(invoice.total_amount) &&
      amount(item.exchange_rate, '原凭证汇率').eq(invoice.exchange_rate) &&
      (!item.invoice_number || item.invoice_number === invoice.invoice_number)
  );
  if (candidates.length !== 1)
    throw new BusinessError(
      `美元发票 ${invoice.invoice_number} 无法唯一追溯原应收/应付控制行，不能核销`
    );
  const control = candidates[0];
  if (
    !amount(control[side], '原本位金额').eq(
      round(amount(invoice.total_amount, '发票总额').times(invoice.exchange_rate))
    )
  ) {
    throw new BusinessError(
      `美元发票 ${invoice.invoice_number} 原控制行存在未解释本位差额，不能核销`
    );
  }
  return { control, baseAmount: control[side] };
}

async function prepareSettlementCurrency(
  connection,
  kind,
  data,
  rawItems,
  { requireBankAccount = true } = {}
) {
  if (!['ar', 'ap'].includes(kind)) throw new Error('Unsupported settlement kind');
  if (!Array.isArray(rawItems) || !rawItems.length) throw new BusinessError('收付款明细不能为空');
  const ids = rawItems.map((item) => requirePositiveInteger(item.invoice_id, '发票ID'));
  if (new Set(ids).size !== ids.length) throw new BusinessError('同一张发票不能在收付款明细中重复');
  const invoices = new Map();
  let currencyCode = null,
    rate = null;
  for (const invoiceId of [...ids].sort((a, b) => a - b)) {
    const [rows] = await connection.execute(
      `SELECT ${kind === 'ar' ? 'id, invoice_number, customer_invoice_number, customer_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate, paid_amount, balance_amount, currency_code, exchange_rate, status, terms, notes, source_type, source_id, created_by, updated_by, created_at, updated_at, approved_by, approved_at' : 'id, invoice_number, supplier_invoice_number, supplier_id, invoice_date, due_date, total_amount, amount_excluding_tax, tax_amount, tax_rate, paid_amount, balance_amount, currency_code, exchange_rate, status, terms, notes, created_at, updated_at, source_type, source_id, created_by, updated_by, approved_by, approved_at'} FROM ${kind}_invoices WHERE id = ? FOR UPDATE`,
      [invoiceId]
    );
    if (rows.length !== 1) throw new BusinessError('发票不存在或已被删除');
    const invoice = rows[0];
    const currentCurrency = String(invoice.currency_code || 'CNY').toUpperCase();
    if (
      currentCurrency === 'USD' &&
      (invoice.exchange_rate == null || invoice.exchange_rate === '')
    ) {
      throw new BusinessError('美元发票缺少已确认的实际汇率，不能核销');
    }
    const currentRate = amount(invoice.exchange_rate ?? 1, '发票确认汇率');
    if (
      !['CNY', 'USD'].includes(currentCurrency) ||
      currentRate.lte(0) ||
      currentRate.decimalPlaces() > 8 ||
      (currentCurrency === 'CNY' && !currentRate.eq(1))
    ) {
      throw new BusinessError('收付款仅支持有效人民币或美元确认汇率');
    }
    if (currencyCode && currencyCode !== currentCurrency)
      throw new BusinessError('不同币种的发票必须分别收付款');
    currencyCode = currentCurrency;
    rate = currentRate;
    invoices.set(invoiceId, invoice);
  }
  if (data.currency_code && String(data.currency_code).toUpperCase() !== currencyCode)
    throw new BusinessError('收付款币种必须与发票币种一致');
  if (currencyCode === 'CNY') {
    if (data.exchange_rate != null && !amount(data.exchange_rate, '收付款汇率').eq(1)) {
      throw new BusinessError('人民币收付款汇率必须为 1');
    }
    return {
      currencyCode,
      exchangeRate: rate.toFixed(8),
      baseAmount: round(data.total_amount).toFixed(2),
      invoices,
      allocations: new Map(),
    };
  }
  if (data.exchange_rate == null || data.exchange_rate === '')
    throw new BusinessError('美元收付款必须明确填写结算汇率');
  const settlementRate = amount(data.exchange_rate, '收付款结算汇率');
  if (settlementRate.lte(0) || settlementRate.decimalPlaces() > 8) {
    throw new BusinessError('美元收付款结算汇率必须大于0且最多保留8位小数');
  }
  const result = {
    currencyCode,
    exchangeRate: settlementRate.toFixed(8),
    baseAmount: round(amount(data.total_amount, '收付款总额').times(settlementRate)).toFixed(2),
    controlBaseAmount: '0.00',
    fxGainLossAccountId: null,
    invoices,
    allocations: new Map(),
  };
  if (data.is_refund) throw new BusinessError('美元退货退款暂不支持，请使用已支持的结算业务');
  if (
    requireBankAccount &&
    (!BANK_BACKED_PAYMENT_METHODS.has(data.payment_method) || !data.bank_account_id)
  )
    throw new BusinessError('美元收付款必须选择美元银行账户，暂不支持美元现金');
  const party = kind === 'ar' ? 'customer_id' : 'supplier_id';
  const settlement = kind === 'ar' ? 'receipt' : 'payment';
  let totalControlBase = new Decimal(0),
    totalBankBase = new Decimal(0),
    totalForeign = new Decimal(0),
    hasFxDifference = false;
  for (const item of rawItems) {
    const invoice = invoices.get(Number(item.invoice_id));
    if (Number(invoice[party]) !== Number(data[party]))
      throw new BusinessError('收付款往来单位与发票不一致');
    assertInvoiceSettlementsEligible(invoice.status, `发票 ${invoice.invoice_number}`);
    const parsed = parseSettlementLine(item);
    if (parsed.discountCents !== 0 || parsed.cashCents <= 0)
      throw new BusinessError('美元收付款暂不支持折扣，实收付金额必须大于0');
    const original = await originalInvoiceControl(connection, kind, invoice);
    const [previous] = await connection.execute(
      `SELECT si.amount, si.discount_amount, si.base_settlement_amount, s.currency_code, s.exchange_rate
       FROM ${kind}_${settlement}_items si JOIN ${kind}_${settlement}s s ON s.id = si.${settlement}_id
       WHERE si.invoice_id = ? AND COALESCE(s.status, 'normal') NOT IN ('void', 'cancelled')
       ORDER BY si.id FOR UPDATE`,
      [invoice.id]
    );
    const allocation = allocateBaseSettlement({
      invoice,
      originalBase: original.baseAmount,
      previous,
      cashAmount: item.amount,
    });
    const invoiceRate = amount(invoice.exchange_rate, '发票确认汇率');
    const foreignDecimal = amount(item.amount, '原币金额');
    const isSameRate = settlementRate.eq(invoiceRate);
    const bankBaseDecimal = isSameRate
      ? new Decimal(allocation.baseAmount)
      : round(foreignDecimal.times(settlementRate));
    // AR: 实收银行本位币 - 冲销应收账面本位币 (>0 为汇兑收益，<0 为汇兑损失)
    // AP: 冲销应付账面本位币 - 实付银行本位币 (>0 为汇兑收益，<0 为汇兑损失)
    const fxGainDecimal =
      kind === 'ar'
        ? bankBaseDecimal.minus(allocation.baseAmount)
        : new Decimal(allocation.baseAmount).minus(bankBaseDecimal);
    if (!fxGainDecimal.eq(0)) hasFxDifference = true;

    result.allocations.set(Number(item.invoice_id), {
      ...allocation,
      invoiceRate: invoiceRate.toFixed(8),
      bankBaseAmount: bankBaseDecimal.toFixed(2),
      bankRoundingAdjustment: isSameRate ? allocation.roundingAdjustment : '0.00',
      fxGainAmount: fxGainDecimal.toFixed(2),
      foreignAmount: foreignDecimal.toFixed(2),
      control: original.control,
      invoice,
    });
    totalControlBase = totalControlBase.plus(allocation.baseAmount);
    totalBankBase = totalBankBase.plus(bankBaseDecimal);
    totalForeign = totalForeign.plus(item.amount);
  }
  if (!totalForeign.eq(amount(data.total_amount, '收付款总额')))
    throw new BusinessError('美元收付款总额必须等于原币明细合计');
  if (hasFxDifference && requireBankAccount) {
    const { accountingConfig } = require('../../config/accountingConfig');
    const LeafAccountResolver = require('./LeafAccountResolver');
    const fxCode = accountingConfig.getAccountCode('EXCHANGE_GAIN_LOSS') || '660304';
    const resolvedFx =
      (await LeafAccountResolver.resolveLeafAccount(connection, { accountCode: fxCode })) ||
      (await LeafAccountResolver.resolveLeafAccount(connection, { accountCode: '660304' })) ||
      (await LeafAccountResolver.resolveLeafAccount(connection, { accountCode: '560304' })) ||
      (await LeafAccountResolver.resolveLeafAccount(connection, {
        accountCode: accountingConfig.getAccountCode('FINANCE_EXPENSE') || '6603',
      }));
    if (!resolvedFx) {
      throw new BusinessError('未找到启用的财务费用-汇兑损益科目(660304)，无法核算即期汇率结算汇兑损益');
    }
    result.fxGainLossAccountId = Number(resolvedFx.id);
  }
  result.controlBaseAmount = totalControlBase.toFixed(2);
  result.baseAmount = totalBankBase.toFixed(2);
  return result;
}

function buildUsdSettlementLines(fx, { kind, bankAccountId, paymentMethod, fxGainLossAccountId = null }) {
  const rows = [];
  const resolvedFxAccountId = fxGainLossAccountId || fx.fxGainLossAccountId || null;
  for (const allocation of fx.allocations.values()) {
    const {
      invoice,
      control,
      baseAmount,
      bankBaseAmount,
      bankRoundingAdjustment,
      invoiceRate,
      fxGainAmount,
      foreignAmount,
      roundingAdjustment,
    } = allocation;
    const effectiveBankBase = bankBaseAmount ?? baseAmount;
    const effectiveInvoiceRate = invoiceRate ?? fx.exchangeRate;
    const fxGain = new Decimal(fxGainAmount || 0);
    const dimensions = Object.fromEntries(
      [
        'department_id',
        'cost_center_id',
        'customer_id',
        'supplier_id',
        'employee_id',
        'employee_source',
        'project_id',
        'project_name',
      ].map((field) => [field, control[field] ?? null])
    );
    const bankLine = {
      ...dimensions,
      currency_code: 'USD',
      exchange_rate: fx.exchangeRate,
      foreign_amount: foreignAmount,
      base_rounding_adjustment: bankRoundingAdjustment ?? roundingAdjustment,
      invoice_number: invoice.invoice_number,
      settlement_method: paymentMethod,
      account_id: bankAccountId,
      debit_amount: kind === 'ar' ? effectiveBankBase : 0,
      credit_amount: kind === 'ap' ? effectiveBankBase : 0,
      description: `美元${kind === 'ar' ? '收款' : '付款'} - ${invoice.invoice_number}`,
    };
    const controlLine = {
      ...dimensions,
      currency_code: 'USD',
      exchange_rate: effectiveInvoiceRate,
      foreign_amount: foreignAmount,
      base_rounding_adjustment: roundingAdjustment,
      invoice_number: invoice.invoice_number,
      settlement_method: paymentMethod,
      account_id: control.account_id,
      debit_amount: kind === 'ap' ? baseAmount : 0,
      credit_amount: kind === 'ar' ? baseAmount : 0,
      description: `${kind === 'ar' ? '应收' : '应付'}核销 - ${invoice.invoice_number}`,
    };
    rows.push(bankLine, controlLine);

    if (!fxGain.eq(0)) {
      if (!resolvedFxAccountId) {
        throw new BusinessError('缺少汇兑损益科目，无法生成外币汇率差额分录');
      }
      const absFx = fxGain.abs().toFixed(2);
      rows.push({
        department_id: dimensions.department_id,
        cost_center_id: dimensions.cost_center_id,
        project_id: dimensions.project_id,
        project_name: dimensions.project_name,
        currency_code: 'CNY',
        exchange_rate: 1,
        invoice_number: invoice.invoice_number,
        settlement_method: paymentMethod,
        account_id: resolvedFxAccountId,
        // fxGain > 0 表示汇兑收益（贷记财务费用-汇兑损益）；fxGain < 0 表示汇兑损失（借记财务费用-汇兑损益）
        debit_amount: fxGain.lt(0) ? absFx : 0,
        credit_amount: fxGain.gt(0) ? absFx : 0,
        description: `已实现汇兑${fxGain.gt(0) ? '收益' : '损失'} - ${invoice.invoice_number}`,
      });
    }
  }
  return rows;
}

module.exports = { allocateBaseSettlement, prepareSettlementCurrency, buildUsdSettlementLines };
