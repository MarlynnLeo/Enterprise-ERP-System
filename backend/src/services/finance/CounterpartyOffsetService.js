'use strict';

const db = require('../../config/db');
const { accountingConfig } = require('../../config/accountingConfig');
const financeModel = require('../../models/finance');
const LeafAccountResolver = require('./LeafAccountResolver');
const BankBalanceService = require('../business/BankBalanceService');
const CodeGeneratorService = require('../business/CodeGeneratorService');
const DocumentLinkService = require('../business/DocumentLinkService');
const { validateBusinessDate } = require('../../utils/finance/businessDate');
const { resolveActorUserId } = require('../../utils/userUtils');
const {
  toCents,
  fromCents,
  normalizeSettlementPaymentMethod,
  assertBankBalanceSufficient,
  invoiceStatusAfterSettlement,
} = require('../../utils/finance/settlementMath');
const { DOCUMENT_TYPE_MAPPING } = require('../../constants/financeConstants');

const ELIGIBLE_OPEN_STATUSES = ['已确认', '部分付款', '部分核销', '已逾期', 'confirmed', 'partial', 'overdue'];

function assertKind(kind) {
  if (!['ar', 'ap'].includes(kind)) {
    throw new Error('往来类型无效，仅支持 ar 或 ap');
  }
}

async function getOpenPeriodId(connection, dateStr) {
  const [rows] = await connection.execute(
    `SELECT id, period_name, is_closed, is_locked
       FROM gl_periods
      WHERE ? BETWEEN start_date AND end_date
      ORDER BY id DESC
      LIMIT 1`,
    [dateStr]
  );
  const period = rows?.[0];
  if (!period) {
    throw new Error(`日期 ${dateStr} 未匹配到已创建的会计期间`);
  }
  if (Number(period.is_closed) || Number(period.is_locked)) {
    throw new Error(`会计期间 [${period.period_name}] 已关闭或锁定，不能记账`);
  }
  return period.id;
}

class CounterpartyOffsetService {
  /**
   * 查询同一客商、同一币种下可供红字发票冲抵的正数未清发票
   */
  static async getOffsetTargets(kind, creditInvoiceId) {
    assertKind(kind);
    const id = Number(creditInvoiceId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('无效的红字发票ID');
    }
    const partnerCol = kind === 'ar' ? 'customer_id' : 'supplier_id';
    const connection = await db.pool.getConnection();
    try {
      const [cnRows] = await connection.execute(
        `SELECT id, invoice_number, ${partnerCol} AS partner_id, total_amount, balance_amount,
                COALESCE(currency_code, 'CNY') AS currency_code, status
           FROM ${kind}_invoices
          WHERE id = ?`,
        [id]
      );
      const cn = cnRows?.[0];
      if (!cn) throw new Error('红字发票不存在');
      if (toCents(cn.total_amount) >= 0 || toCents(cn.balance_amount) >= 0) {
        throw new Error('该单据没有可冲抵的红字余额');
      }

      const [targets] = await connection.execute(
        `SELECT id, invoice_number, invoice_date, due_date, total_amount, paid_amount, balance_amount,
                COALESCE(currency_code, 'CNY') AS currency_code, COALESCE(exchange_rate, 1) AS exchange_rate, status
           FROM ${kind}_invoices
          WHERE ${partnerCol} = ?
            AND UPPER(COALESCE(currency_code, 'CNY')) = UPPER(?)
            AND total_amount > 0
            AND balance_amount > 0
            AND status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿', 'draft')
          ORDER BY invoice_date ASC, id ASC`,
        [cn.partner_id, cn.currency_code]
      );

      return (targets || []).map((row) => ({
        id: row.id,
        invoiceNumber: row.invoice_number,
        invoiceDate: row.invoice_date,
        dueDate: row.due_date,
        totalAmount: Number(row.total_amount),
        paidAmount: Number(row.paid_amount || 0),
        balanceAmount: Number(row.balance_amount),
        currencyCode: row.currency_code || 'CNY',
        exchangeRate: Number(row.exchange_rate || 1),
        status: row.status,
      }));
    } finally {
      connection.release();
    }
  }

  /**
   * 红蓝字发票内部无现金对冲核销（不虚增银行流水）
   */
  static async offsetCreditNote(kind, payload, userId, externalConn = null) {
    assertKind(kind);
    const creditInvoiceId = Number(payload.creditInvoiceId ?? payload.invoiceId);
    const targetInvoiceId = Number(payload.targetInvoiceId);
    const offsetCents = toCents(payload.amount);
    if (!Number.isInteger(creditInvoiceId) || creditInvoiceId <= 0) {
      throw new Error('请选择有效的红字发票');
    }
    if (!Number.isInteger(targetInvoiceId) || targetInvoiceId <= 0) {
      throw new Error('请选择待冲抵的正数蓝字发票');
    }
    if (creditInvoiceId === targetInvoiceId) {
      throw new Error('红字发票不能与自身对冲');
    }
    if (!Number.isFinite(offsetCents) || offsetCents <= 0) {
      throw new Error('对冲核销金额必须大于 0');
    }
    const offsetDate = validateBusinessDate(payload.offsetDate || new Date().toISOString().slice(0, 10), '对冲日期');
    const offsetAmount = fromCents(offsetCents);

    const partnerCol = kind === 'ar' ? 'customer_id' : 'supplier_id';
    const settleTable = kind === 'ar' ? 'ar_receipts' : 'ap_payments';
    const settleItemTable = kind === 'ar' ? 'ar_receipt_items' : 'ap_payment_items';
    const settleFkCol = kind === 'ar' ? 'receipt_id' : 'payment_id';
    const numberCol = kind === 'ar' ? 'receipt_number' : 'payment_number';
    const dateCol = kind === 'ar' ? 'receipt_date' : 'payment_date';

    const isExt = Boolean(externalConn);
    const connection = externalConn || (await db.pool.getConnection());
    try {
      if (!isExt) await connection.beginTransaction();
      const actorId = await resolveActorUserId(connection, userId);
      const periodId = await getOpenPeriodId(connection, offsetDate);

      // 按 ID 升序加锁防死锁
      const orderedIds = [creditInvoiceId, targetInvoiceId].sort((a, b) => a - b);
      const [lockedRows] = await connection.execute(
        `SELECT id, invoice_number, ${partnerCol} AS partner_id, invoice_date, due_date,
                total_amount, paid_amount, balance_amount,
                COALESCE(currency_code, 'CNY') AS currency_code,
                COALESCE(exchange_rate, 1) AS exchange_rate,
                status
           FROM ${kind}_invoices
          WHERE id IN (?, ?)
          FOR UPDATE`,
        orderedIds
      );
      const creditInv = lockedRows.find((r) => Number(r.id) === creditInvoiceId);
      const targetInv = lockedRows.find((r) => Number(r.id) === targetInvoiceId);
      if (!creditInv) throw new Error('红字发票不存在');
      if (!targetInv) throw new Error('目标正数发票不存在');

      if (!ELIGIBLE_OPEN_STATUSES.includes(creditInv.status)) {
        throw new Error(`红字发票当前状态 [${creditInv.status}] 不可执行对冲`);
      }
      if (!ELIGIBLE_OPEN_STATUSES.includes(targetInv.status)) {
        throw new Error(`目标发票当前状态 [${targetInv.status}] 不可执行对冲`);
      }
      if (Number(creditInv.partner_id) !== Number(targetInv.partner_id)) {
        throw new Error('红蓝字发票必须归属同一客商才能对冲');
      }

      const creditCurrency = String(creditInv.currency_code || 'CNY').trim().toUpperCase();
      const targetCurrency = String(targetInv.currency_code || 'CNY').trim().toUpperCase();
      if (creditCurrency !== targetCurrency) {
        throw new Error(`红蓝字发票币种不一致（${creditCurrency} vs ${targetCurrency}），不能直接对冲`);
      }

      const creditAvailCents = Math.abs(toCents(creditInv.balance_amount));
      const targetAvailCents = toCents(targetInv.balance_amount);
      if (toCents(creditInv.total_amount) >= 0 || toCents(creditInv.balance_amount) >= 0) {
        throw new Error('所选单据不是待核销红字发票');
      }
      if (toCents(targetInv.total_amount) <= 0 || targetAvailCents <= 0) {
        throw new Error('目标蓝字发票无可用未清余额');
      }
      if (offsetCents > creditAvailCents) {
        throw new Error(`对冲金额 ${offsetAmount.toFixed(2)} 超过红字发票可冲抵余额 ${fromCents(creditAvailCents).toFixed(2)}`);
      }
      if (offsetCents > targetAvailCents) {
        throw new Error(`对冲金额 ${offsetAmount.toFixed(2)} 超过目标蓝字发票未清余额 ${fromCents(targetAvailCents).toFixed(2)}`);
      }

      // 更新红字发票余额（paid_amount 变为更负，balance_amount 向 0 收敛）
      const newCreditPaidCents = toCents(creditInv.paid_amount || 0) - offsetCents;
      const newCreditBalanceCents = toCents(creditInv.total_amount) - newCreditPaidCents;
      const newCreditStatus = invoiceStatusAfterSettlement(
        newCreditPaidCents,
        toCents(creditInv.total_amount),
        { dueDate: creditInv.due_date, asOfDate: offsetDate }
      );

      // 更新蓝字发票余额
      const newTargetPaidCents = toCents(targetInv.paid_amount || 0) + offsetCents;
      const newTargetBalanceCents = toCents(targetInv.total_amount) - newTargetPaidCents;
      const newTargetStatus = invoiceStatusAfterSettlement(
        newTargetPaidCents,
        toCents(targetInv.total_amount),
        { dueDate: targetInv.due_date, asOfDate: offsetDate }
      );

      await connection.execute(
        `UPDATE ${kind}_invoices
            SET paid_amount = ?, balance_amount = ?, status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
        [
          fromCents(newCreditPaidCents),
          fromCents(newCreditBalanceCents),
          newCreditStatus,
          actorId,
          creditInvoiceId,
        ]
      );

      await connection.execute(
        `UPDATE ${kind}_invoices
            SET paid_amount = ?, balance_amount = ?, status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
        [
          fromCents(newTargetPaidCents),
          fromCents(newTargetBalanceCents),
          newTargetStatus,
          actorId,
          targetInvoiceId,
        ]
      );

      // 若外币红蓝发票原单汇率不同，生成汇兑损益调整分录使总账客商本位币也精确结平
      let fxEntryId = null;
      const creditRate = Number(creditInv.exchange_rate || 1);
      const targetRate = Number(targetInv.exchange_rate || 1);
      if (creditCurrency !== 'CNY' && Math.abs(creditRate - targetRate) > 0.000001) {
        await accountingConfig.loadFromDatabase(db);
        const controlKey = kind === 'ar' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE';
        const controlAccId = await LeafAccountResolver.resolveLeafAccountId(connection, {
          accountCode: accountingConfig.getAccountCode(controlKey),
          currencyCode: creditCurrency,
          excludeCodes: kind === 'ap' ? ['220201'] : [],
          label: kind === 'ar' ? '应收账款' : '应付账款',
        });
        const fxAccId = await LeafAccountResolver.resolveLeafAccountId(connection, {
          accountCode: accountingConfig.getAccountCode('EXCHANGE_GAIN_LOSS') || '660304',
          currencyCode: 'CNY',
          label: '汇兑损益',
        });
        const targetBaseCents = toCents(offsetAmount * targetRate);
        const creditBaseCents = toCents(offsetAmount * creditRate);
        const diffCents = targetBaseCents - creditBaseCents;
        if (Math.abs(diffCents) >= 1) {
          const diffAmt = fromCents(Math.abs(diffCents));
          // AR: target invoice had higher CNY debit than credit note CNY credit -> need extra Cr AR / Dr FX loss
          // AP: target invoice had higher CNY credit than credit note CNY debit -> need extra Dr AP / Cr FX gain
          const debitControl =
            (kind === 'ar' && diffCents < 0) || (kind === 'ap' && diffCents > 0);
          fxEntryId = await financeModel.createEntry(
            {
              voucher_word: '转',
              entry_date: offsetDate,
              posting_date: offsetDate,
              period_id: periodId,
              document_type: DOCUMENT_TYPE_MAPPING.ADJUSTMENT || 'adjustment',
              document_number: `CNO-${creditInv.invoice_number}`,
              transaction_type: 'CREDIT_NOTE_OFFSET_FX',
              description: `红蓝发票对冲汇差调整 (${creditInv.invoice_number} 冲抵 ${targetInv.invoice_number})`,
              created_by: actorId,
              posted_by: actorId,
              status: 'posted',
              is_posted: 1,
            },
            [
              {
                account_id: controlAccId,
                debit_amount: debitControl ? diffAmt : 0,
                credit_amount: debitControl ? 0 : diffAmt,
                [partnerCol]: Number(creditInv.partner_id),
                description: `外币红蓝发票汇率差调整`,
              },
              {
                account_id: fxAccId,
                debit_amount: debitControl ? 0 : diffAmt,
                credit_amount: debitControl ? diffAmt : 0,
                description: `外币红蓝发票对冲汇兑损益`,
              },
            ],
            connection
          );
        }
      }

      // 写入零现金净额的内部对冲核销单头与正负核销明细，完整留存发票核销轨迹
      const settleNo = await CodeGeneratorService.nextCode(
        kind === 'ar' ? 'ar_receipt' : 'ap_payment'
      );
      const noteText =
        payload.notes ||
        `红蓝字内部对冲：${creditInv.invoice_number} 冲抵 ${targetInv.invoice_number} (${creditCurrency} ${offsetAmount.toFixed(2)})`;
      const [hdrRes] = await connection.execute(
        `INSERT INTO ${settleTable}
           (${numberCol}, ${partnerCol}, ${dateCol}, total_amount, payment_method, bank_account_id,
            currency_code, exchange_rate, base_amount, notes, status, created_by)
         VALUES (?, ?, ?, 0, '红蓝对冲', NULL, ?, ?, 0, ?, 'normal', ?)`,
        [settleNo, creditInv.partner_id, offsetDate, creditCurrency, targetRate, noteText, actorId]
      );
      const settleId = hdrRes.insertId;

      await connection.execute(
        `INSERT INTO ${settleItemTable} (${settleFkCol}, invoice_id, amount, discount_amount)
         VALUES (?, ?, ?, 0), (?, ?, ?, 0)`,
        [settleId, targetInvoiceId, offsetAmount, settleId, creditInvoiceId, -offsetAmount]
      );

      const invDocType = kind === 'ar' ? 'ar_invoice' : 'ap_invoice';
      await DocumentLinkService.tryAutoLink(
        invDocType,
        creditInvoiceId,
        creditInv.invoice_number,
        invDocType,
        targetInvoiceId,
        targetInv.invoice_number,
        actorId,
        connection
      );

      if (!isExt) await connection.commit();
      return {
        settlementId: settleId,
        settlementNumber: settleNo,
        creditInvoiceId,
        targetInvoiceId,
        offsetAmount,
        currencyCode: creditCurrency,
        creditInvoiceBalance: fromCents(newCreditBalanceCents),
        targetInvoiceBalance: fromCents(newTargetBalanceCents),
        fxEntryId,
      };
    } catch (error) {
      if (!isExt) await connection.rollback();
      throw error;
    } finally {
      if (!isExt) connection.release();
    }
  }

  /**
   * 查询未核销完毕的预收款(ar) / 预付款(ap)列表
   */
  static async listAdvances(kind, query = {}) {
    assertKind(kind);
    const partnerCol = kind === 'ar' ? 'customer_id' : 'supplier_id';
    const partnerTable = kind === 'ar' ? 'customers' : 'suppliers';
    const settleTable = kind === 'ar' ? 'ar_receipts' : 'ap_payments';
    const numberCol = kind === 'ar' ? 'receipt_number' : 'payment_number';
    const dateCol = kind === 'ar' ? 'receipt_date' : 'payment_date';

    const connection = await db.pool.getConnection();
    try {
      const conditions = ["COALESCE(r.is_advance, 0) = 1", "COALESCE(r.status, 'normal') <> 'void'"];
      const params = [];
      if (query.partnerId) {
        conditions.push(`r.${partnerCol} = ?`);
        params.push(Number(query.partnerId));
      }
      if (query.onlyOpen !== 'false' && query.onlyOpen !== false) {
        conditions.push('(r.total_amount - COALESCE(r.applied_amount, 0)) > 0.005');
      }

      const [rows] = await connection.execute(
        `SELECT r.id, r.${numberCol} AS settlement_number, r.${partnerCol} AS partner_id,
                p.name AS partner_name, r.${dateCol} AS settlement_date,
                r.total_amount, COALESCE(r.applied_amount, 0) AS applied_amount,
                (r.total_amount - COALESCE(r.applied_amount, 0)) AS unapplied_amount,
                COALESCE(r.currency_code, 'CNY') AS currency_code,
                COALESCE(r.exchange_rate, 1) AS exchange_rate,
                r.order_id, r.notes
           FROM ${settleTable} r
           LEFT JOIN ${partnerTable} p ON p.id = r.${partnerCol}
          WHERE ${conditions.join(' AND ')}
          ORDER BY r.${dateCol} DESC, r.id DESC
          LIMIT 200`,
        params
      );

      return (rows || []).map((row) => ({
        id: row.id,
        settlementNumber: row.settlement_number,
        partnerId: row.partner_id,
        partnerName: row.partner_name || '-',
        settlementDate: row.settlement_date,
        totalAmount: Number(row.total_amount),
        appliedAmount: Number(row.applied_amount || 0),
        unappliedAmount: Number(row.unapplied_amount || 0),
        currencyCode: row.currency_code || 'CNY',
        exchangeRate: Number(row.exchange_rate || 1),
        orderId: row.order_id || null,
        notes: row.notes || '',
      }));
    } finally {
      connection.release();
    }
  }

  /**
   * 登记订单预收款(2203) / 预付款(1123)，联动银行流水与末级总账凭证
   */
  static async createAdvance(kind, payload, userId, externalConn = null) {
    assertKind(kind);
    const partnerId = Number(payload.partnerId ?? payload.customerId ?? payload.supplierId);
    const bankAccountId = Number(payload.bankAccountId);
    const amountCents = toCents(payload.amount);
    if (!Number.isInteger(partnerId) || partnerId <= 0) {
      throw new Error(kind === 'ar' ? '请选择客户' : '请选择供应商');
    }
    if (!Number.isInteger(bankAccountId) || bankAccountId <= 0) {
      throw new Error('请选择收付款银行账户');
    }
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      throw new Error('预收/预付金额必须大于 0');
    }
    const bizDate = validateBusinessDate(
      payload.date || payload.receiptDate || payload.paymentDate || new Date().toISOString().slice(0, 10),
      kind === 'ar' ? '预收日期' : '预付日期'
    );
    const paymentMethod = normalizeSettlementPaymentMethod(payload.paymentMethod || '银行转账');
    const currencyCode = String(payload.currencyCode || 'CNY').trim().toUpperCase() || 'CNY';
    const exchangeRate = currencyCode === 'CNY' ? 1 : Number(payload.exchangeRate || 1);
    if (!(exchangeRate > 0)) {
      throw new Error('外币汇率必须大于 0');
    }

    const amount = fromCents(amountCents);
    const baseAmount = fromCents(toCents(amount * exchangeRate));

    const partnerCol = kind === 'ar' ? 'customer_id' : 'supplier_id';
    const partnerTable = kind === 'ar' ? 'customers' : 'suppliers';
    const settleTable = kind === 'ar' ? 'ar_receipts' : 'ap_payments';
    const numberCol = kind === 'ar' ? 'receipt_number' : 'payment_number';
    const dateCol = kind === 'ar' ? 'receipt_date' : 'payment_date';

    const isExt = Boolean(externalConn);
    const connection = externalConn || (await db.pool.getConnection());
    try {
      if (!isExt) await connection.beginTransaction();
      const actorId = await resolveActorUserId(connection, userId);
      const periodId = await getOpenPeriodId(connection, bizDate);

      const [partnerRows] = await connection.execute(
        `SELECT id, name FROM ${partnerTable} WHERE id = ? LIMIT 1`,
        [partnerId]
      );
      if (!partnerRows?.length) {
        throw new Error(kind === 'ar' ? '客户不存在' : '供应商不存在');
      }
      const partnerName = partnerRows[0].name;

      const [bankRows] = await connection.execute(
        `SELECT id, account_name, currency_code, current_balance
           FROM bank_accounts
          WHERE id = ? AND COALESCE(is_active, 1) = 1
          FOR UPDATE`,
        [bankAccountId]
      );
      if (!bankRows?.length) {
        throw new Error('所选银行账户不存在或已停用');
      }
      const bankAcc = bankRows[0];
      const bankCurrency = String(bankAcc.currency_code || 'CNY').trim().toUpperCase();
      if (bankCurrency !== currencyCode) {
        throw new Error(`银行账户币种(${bankCurrency})与单据币种(${currencyCode})不一致`);
      }
      if (kind === 'ap') {
        assertBankBalanceSufficient(toCents(bankAcc.current_balance || 0), amountCents);
      }

      await accountingConfig.loadFromDatabase(db);
      const bankGlAccountId = await LeafAccountResolver.resolveBankGlAccountId(connection, {
        bankAccountId,
        paymentMethod,
        currencyCode,
        accountingConfig,
      });
      const advanceConfigKey = kind === 'ar' ? 'ADVANCE_RECEIPTS' : 'PREPAYMENTS';
      const advanceFallbackCode = kind === 'ar' ? '2203' : '1123';
      const advanceAccountId = await LeafAccountResolver.resolveLeafAccountId(connection, {
        accountCode: accountingConfig.getAccountCode(advanceConfigKey) || advanceFallbackCode,
        currencyCode,
        label: kind === 'ar' ? '预收账款' : '预付账款',
      });

      const settleNo = await CodeGeneratorService.nextCode(
        kind === 'ar' ? 'ar_receipt' : 'ap_payment'
      );
      const orderId = payload.orderId ? Number(payload.orderId) : null;
      const notes =
        payload.notes ||
        `${kind === 'ar' ? '预收客户货款' : '预付供应商货款'} - ${partnerName}`;

      const [insRes] = await connection.execute(
        `INSERT INTO ${settleTable}
           (${numberCol}, ${partnerCol}, ${dateCol}, total_amount, applied_amount, is_advance, order_id,
            payment_method, reference_number, bank_account_id, currency_code, exchange_rate, base_amount,
            notes, status, created_by)
         VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'normal', ?)`,
        [
          settleNo,
          partnerId,
          bizDate,
          amount,
          orderId,
          paymentMethod,
          payload.referenceNumber || null,
          bankAccountId,
          currencyCode,
          exchangeRate,
          baseAmount,
          notes,
          actorId,
        ]
      );
      const advanceId = insRes.insertId;

      // 登记银行收支流水并同步余额
      const btNo = `BT-ADV-${settleNo}`;
      await connection.execute(
        `INSERT INTO bank_transactions
           (transaction_number, bank_account_id, transaction_date, transaction_type, amount,
            counterparty, description, reference_number, category, is_reconciled, status, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'approved', ?)`,
        [
          btNo,
          bankAccountId,
          bizDate,
          kind === 'ar' ? 'income' : 'expense',
          amount,
          partnerName,
          notes,
          settleNo,
          kind === 'ar' ? 'sales_income' : 'purchase_expense',
          actorId,
        ]
      );
      await BankBalanceService.syncAccountBalance(connection, bankAccountId);

      // 生成预收/预付记账凭证
      const voucherLines =
        kind === 'ar'
          ? [
              {
                account_id: bankGlAccountId,
                debit_amount: baseAmount,
                credit_amount: 0,
                currency_code: currencyCode,
                exchange_rate: exchangeRate,
                foreign_amount: currencyCode === 'CNY' ? null : amount,
                description: `收到预收货款 - ${partnerName}`,
              },
              {
                account_id: advanceAccountId,
                debit_amount: 0,
                credit_amount: baseAmount,
                customer_id: partnerId,
                currency_code: currencyCode,
                exchange_rate: exchangeRate,
                foreign_amount: currencyCode === 'CNY' ? null : amount,
                description: `预收账款登记 - ${settleNo}`,
              },
            ]
          : [
              {
                account_id: advanceAccountId,
                debit_amount: baseAmount,
                credit_amount: 0,
                supplier_id: partnerId,
                currency_code: currencyCode,
                exchange_rate: exchangeRate,
                foreign_amount: currencyCode === 'CNY' ? null : amount,
                description: `预付账款登记 - ${settleNo}`,
              },
              {
                account_id: bankGlAccountId,
                debit_amount: 0,
                credit_amount: baseAmount,
                currency_code: currencyCode,
                exchange_rate: exchangeRate,
                foreign_amount: currencyCode === 'CNY' ? null : amount,
                description: `支付预付货款 - ${partnerName}`,
              },
            ];

      const entryId = await financeModel.createEntry(
        {
          voucher_word: kind === 'ar' ? '收' : '付',
          entry_date: bizDate,
          posting_date: bizDate,
          period_id: periodId,
          document_type: kind === 'ar' ? DOCUMENT_TYPE_MAPPING.RECEIPT : DOCUMENT_TYPE_MAPPING.PAYMENT,
          document_number: settleNo,
          transaction_type: kind === 'ar' ? 'AR_ADVANCE_RECEIPT' : 'AP_ADVANCE_PAYMENT',
          description: notes,
          created_by: actorId,
          posted_by: actorId,
          status: 'posted',
          is_posted: 1,
        },
        voucherLines,
        connection
      );

      if (!isExt) await connection.commit();
      return {
        id: advanceId,
        settlementNumber: settleNo,
        amount,
        baseAmount,
        currencyCode,
        entryId,
      };
    } catch (error) {
      if (!isExt) await connection.rollback();
      throw error;
    } finally {
      if (!isExt) connection.release();
    }
  }

  /**
   * 预收冲应收 (Dr 2203 / Cr 1122xx) & 预付冲应付 (Dr 2202xx / Cr 1123)
   */
  static async applyAdvanceToInvoice(kind, advanceId, payload, userId, externalConn = null) {
    assertKind(kind);
    const advId = Number(advanceId);
    const invoiceId = Number(payload.invoiceId);
    const applyCents = toCents(payload.amount);
    if (!Number.isInteger(advId) || advId <= 0) {
      throw new Error('无效的预收/预付单ID');
    }
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      throw new Error('请选择待核销的发票');
    }
    if (!Number.isFinite(applyCents) || applyCents <= 0) {
      throw new Error('核销金额必须大于 0');
    }
    const applyDate = validateBusinessDate(
      payload.applyDate || new Date().toISOString().slice(0, 10),
      '核销日期'
    );
    const applyAmount = fromCents(applyCents);

    const partnerCol = kind === 'ar' ? 'customer_id' : 'supplier_id';
    const settleTable = kind === 'ar' ? 'ar_receipts' : 'ap_payments';
    const settleItemTable = kind === 'ar' ? 'ar_receipt_items' : 'ap_payment_items';
    const settleFkCol = kind === 'ar' ? 'receipt_id' : 'payment_id';
    const numberCol = kind === 'ar' ? 'receipt_number' : 'payment_number';

    const isExt = Boolean(externalConn);
    const connection = externalConn || (await db.pool.getConnection());
    try {
      if (!isExt) await connection.beginTransaction();
      const actorId = await resolveActorUserId(connection, userId);
      const periodId = await getOpenPeriodId(connection, applyDate);

      const [advRows] = await connection.execute(
        `SELECT id, ${numberCol} AS settlement_number, ${partnerCol} AS partner_id,
                total_amount, COALESCE(applied_amount, 0) AS applied_amount,
                COALESCE(is_advance, 0) AS is_advance, status,
                COALESCE(currency_code, 'CNY') AS currency_code,
                COALESCE(exchange_rate, 1) AS exchange_rate
           FROM ${settleTable}
          WHERE id = ?
          FOR UPDATE`,
        [advId]
      );
      const adv = advRows?.[0];
      if (!adv || !Number(adv.is_advance)) {
        throw new Error('预收/预付单不存在');
      }
      if (adv.status === 'void') {
        throw new Error('该预收/预付单已作废，不能核销');
      }
      const unappliedCents = toCents(adv.total_amount) - toCents(adv.applied_amount || 0);
      if (applyCents > unappliedCents) {
        throw new Error(
          `核销金额 ${applyAmount.toFixed(2)} 超过预收/预付剩余可用余额 ${fromCents(unappliedCents).toFixed(2)}`
        );
      }

      const [invRows] = await connection.execute(
        `SELECT id, invoice_number, ${partnerCol} AS partner_id, due_date,
                total_amount, paid_amount, balance_amount,
                COALESCE(currency_code, 'CNY') AS currency_code,
                COALESCE(exchange_rate, 1) AS exchange_rate,
                status
           FROM ${kind}_invoices
          WHERE id = ?
          FOR UPDATE`,
        [invoiceId]
      );
      const inv = invRows?.[0];
      if (!inv) throw new Error('目标发票不存在');
      if (!ELIGIBLE_OPEN_STATUSES.includes(inv.status)) {
        throw new Error(`目标发票当前状态 [${inv.status}] 不可核销`);
      }
      if (Number(inv.partner_id) !== Number(adv.partner_id)) {
        throw new Error('预收/预付单与目标发票必须归属同一客商');
      }
      const advCurrency = String(adv.currency_code || 'CNY').trim().toUpperCase();
      const invCurrency = String(inv.currency_code || 'CNY').trim().toUpperCase();
      if (advCurrency !== invCurrency) {
        throw new Error(`预收/预付币种(${advCurrency})与发票币种(${invCurrency})不一致`);
      }
      const invBalanceCents = toCents(inv.balance_amount);
      if (toCents(inv.total_amount) <= 0 || invBalanceCents <= 0) {
        throw new Error('仅支持核销有未清正数余额的蓝字发票');
      }
      if (applyCents > invBalanceCents) {
        throw new Error(
          `核销金额 ${applyAmount.toFixed(2)} 超过发票未清余额 ${fromCents(invBalanceCents).toFixed(2)}`
        );
      }

      const newAppliedCents = toCents(adv.applied_amount || 0) + applyCents;
      await connection.execute(
        `UPDATE ${settleTable}
            SET applied_amount = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
        [fromCents(newAppliedCents), actorId, advId]
      );

      await connection.execute(
        `INSERT INTO ${settleItemTable} (${settleFkCol}, invoice_id, amount, discount_amount)
         VALUES (?, ?, ?, 0)`,
        [advId, invoiceId, applyAmount]
      );

      const newInvPaidCents = toCents(inv.paid_amount || 0) + applyCents;
      const newInvBalanceCents = toCents(inv.total_amount) - newInvPaidCents;
      const newInvStatus = invoiceStatusAfterSettlement(
        newInvPaidCents,
        toCents(inv.total_amount),
        { dueDate: inv.due_date, asOfDate: applyDate }
      );
      await connection.execute(
        `UPDATE ${kind}_invoices
            SET paid_amount = ?, balance_amount = ?, status = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
        [
          fromCents(newInvPaidCents),
          fromCents(newInvBalanceCents),
          newInvStatus,
          actorId,
          invoiceId,
        ]
      );

      // 生成预收冲应收 / 预付冲应付转账凭证
      await accountingConfig.loadFromDatabase(db);
      const advanceConfigKey = kind === 'ar' ? 'ADVANCE_RECEIPTS' : 'PREPAYMENTS';
      const advanceFallbackCode = kind === 'ar' ? '2203' : '1123';
      const advanceAccountId = await LeafAccountResolver.resolveLeafAccountId(connection, {
        accountCode: accountingConfig.getAccountCode(advanceConfigKey) || advanceFallbackCode,
        currencyCode: advCurrency,
        label: kind === 'ar' ? '预收账款' : '预付账款',
      });
      const controlConfigKey = kind === 'ar' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE';
      const controlAccountId = await LeafAccountResolver.resolveLeafAccountId(connection, {
        accountCode: accountingConfig.getAccountCode(controlConfigKey),
        currencyCode: invCurrency,
        excludeCodes: kind === 'ap' ? ['220201'] : [],
        label: kind === 'ar' ? '应收账款' : '应付账款',
      });

      const advBaseCents = toCents(applyAmount * Number(adv.exchange_rate || 1));
      const invBaseCents = toCents(applyAmount * Number(inv.exchange_rate || 1));
      const advBaseAmount = fromCents(advBaseCents);
      const invBaseAmount = fromCents(invBaseCents);
      const fxDiffCents = advBaseCents - invBaseCents;

      const lines =
        kind === 'ar'
          ? [
              {
                account_id: advanceAccountId,
                debit_amount: advBaseAmount,
                credit_amount: 0,
                customer_id: Number(adv.partner_id),
                currency_code: advCurrency,
                exchange_rate: Number(adv.exchange_rate || 1),
                foreign_amount: advCurrency === 'CNY' ? null : applyAmount,
                description: `预收冲应收 - ${adv.settlement_number}`,
              },
              {
                account_id: controlAccountId,
                debit_amount: 0,
                credit_amount: invBaseAmount,
                customer_id: Number(inv.partner_id),
                currency_code: invCurrency,
                exchange_rate: Number(inv.exchange_rate || 1),
                foreign_amount: invCurrency === 'CNY' ? null : applyAmount,
                description: `核销应收发票 - ${inv.invoice_number}`,
              },
            ]
          : [
              {
                account_id: controlAccountId,
                debit_amount: invBaseAmount,
                credit_amount: 0,
                supplier_id: Number(inv.partner_id),
                currency_code: invCurrency,
                exchange_rate: Number(inv.exchange_rate || 1),
                foreign_amount: invCurrency === 'CNY' ? null : applyAmount,
                description: `核销应付发票 - ${inv.invoice_number}`,
              },
              {
                account_id: advanceAccountId,
                debit_amount: 0,
                credit_amount: advBaseAmount,
                supplier_id: Number(adv.partner_id),
                currency_code: advCurrency,
                exchange_rate: Number(adv.exchange_rate || 1),
                foreign_amount: advCurrency === 'CNY' ? null : applyAmount,
                description: `预付冲应付 - ${adv.settlement_number}`,
              },
            ];

      if (Math.abs(fxDiffCents) >= 1) {
        const fxAccId = await LeafAccountResolver.resolveLeafAccountId(connection, {
          accountCode: accountingConfig.getAccountCode('EXCHANGE_GAIN_LOSS') || '660304',
          currencyCode: 'CNY',
          label: '汇兑损益',
        });
        const fxAbs = fromCents(Math.abs(fxDiffCents));
        // For AR: Dr 2203 (advBase) / Cr 1122 (invBase). If advBase > invBase (fxDiffCents > 0), need Credit FX gain!
        // For AP: Dr 2202 (invBase) / Cr 1123 (advBase). If advBase > invBase (fxDiffCents > 0), need Debit FX loss!
        const creditFx = kind === 'ar' ? fxDiffCents > 0 : fxDiffCents < 0;
        lines.push({
          account_id: fxAccId,
          debit_amount: creditFx ? 0 : fxAbs,
          credit_amount: creditFx ? fxAbs : 0,
          description: '预收预付核销汇兑损益',
        });
      }

      const entryId = await financeModel.createEntry(
        {
          voucher_word: '转',
          entry_date: applyDate,
          posting_date: applyDate,
          period_id: periodId,
          document_type: DOCUMENT_TYPE_MAPPING.ADJUSTMENT || 'adjustment',
          document_number: `${adv.settlement_number}-${inv.invoice_number}`.slice(0, 60),
          transaction_type: kind === 'ar' ? 'AR_ADVANCE_APPLY' : 'AP_ADVANCE_APPLY',
          description: `${kind === 'ar' ? '预收冲应收' : '预付冲应付'}：${adv.settlement_number} 核销 ${inv.invoice_number}`,
          created_by: actorId,
          posted_by: actorId,
          status: 'posted',
          is_posted: 1,
        },
        lines,
        connection
      );

      if (!isExt) await connection.commit();
      return {
        advanceId: advId,
        invoiceId,
        appliedAmount: applyAmount,
        remainingAdvanceAmount: fromCents(toCents(adv.total_amount) - newAppliedCents),
        invoiceBalanceAmount: fromCents(newInvBalanceCents),
        invoiceStatus: newInvStatus,
        entryId,
      };
    } catch (error) {
      if (!isExt) await connection.rollback();
      throw error;
    } finally {
      if (!isExt) connection.release();
    }
  }

  /**
   * 客商月度往来对账单（含期初未结、本期开票/红冲、本期收付/预收预付及逐笔结存余额）
   */
  static async getReconciliationStatement(kind, query = {}) {
    assertKind(kind);
    const partnerId = Number(query.partnerId ?? query.customerId ?? query.supplierId);
    if (!Number.isInteger(partnerId) || partnerId <= 0) {
      throw new Error(kind === 'ar' ? '请选择对账客户' : '请选择对账供应商');
    }
    const startDate = validateBusinessDate(query.startDate, '对账开始日期');
    const endDate = validateBusinessDate(query.endDate, '对账结束日期');
    if (startDate > endDate) {
      throw new Error('对账开始日期不能晚于结束日期');
    }
    const currencyFilter = query.currencyCode
      ? String(query.currencyCode).trim().toUpperCase()
      : 'CNY';

    const partnerCol = kind === 'ar' ? 'customer_id' : 'supplier_id';
    const partnerTable = kind === 'ar' ? 'customers' : 'suppliers';
    const invTable = kind === 'ar' ? 'ar_invoices' : 'ap_invoices';
    const settleTable = kind === 'ar' ? 'ar_receipts' : 'ap_payments';
    const numberCol = kind === 'ar' ? 'receipt_number' : 'payment_number';
    const dateCol = kind === 'ar' ? 'receipt_date' : 'payment_date';

    const connection = await db.pool.getConnection();
    try {
      const [partnerRows] = await connection.execute(
        `SELECT id, code, name, contact_person, contact_phone
           FROM ${partnerTable}
          WHERE id = ?
          LIMIT 1`,
        [partnerId]
      );
      if (!partnerRows?.length) {
        throw new Error(kind === 'ar' ? '客户不存在' : '供应商不存在');
      }
      const partner = partnerRows[0];

      // 期初：startDate 之前的已确认发票总额 - startDate 之前的正常收付款总额
      const [[priorInv]] = await connection.execute(
        `SELECT COALESCE(SUM(total_amount), 0) AS amt
           FROM ${invTable}
          WHERE ${partnerCol} = ?
            AND UPPER(COALESCE(currency_code, 'CNY')) = ?
            AND invoice_date < ?
            AND status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿', 'draft')`,
        [partnerId, currencyFilter, startDate]
      );
      const [[priorSettle]] = await connection.execute(
        `SELECT COALESCE(SUM(total_amount), 0) AS amt
           FROM ${settleTable}
          WHERE ${partnerCol} = ?
            AND UPPER(COALESCE(currency_code, 'CNY')) = ?
            AND ${dateCol} < ?
            AND COALESCE(status, 'normal') <> 'void'`,
        [partnerId, currencyFilter, startDate]
      );
      const openingCents = toCents(priorInv?.amt || 0) - toCents(priorSettle?.amt || 0);

      // 本期发票明细（含红字发票）
      const [invRows] = await connection.execute(
        `SELECT id, invoice_number AS doc_number, DATE_FORMAT(invoice_date, '%Y-%m-%d') AS biz_date,
                total_amount, tax_amount, notes
           FROM ${invTable}
          WHERE ${partnerCol} = ?
            AND UPPER(COALESCE(currency_code, 'CNY')) = ?
            AND invoice_date BETWEEN ? AND ?
            AND status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿', 'draft')
          ORDER BY invoice_date ASC, id ASC`,
        [partnerId, currencyFilter, startDate, endDate]
      );

      // 本期收付款/预收预付（剔除零现金红蓝对冲头，因红字发票本身已计入往来冲减）
      const [settleRows] = await connection.execute(
        `SELECT id, ${numberCol} AS doc_number, DATE_FORMAT(${dateCol}, '%Y-%m-%d') AS biz_date,
                total_amount, payment_method, COALESCE(is_advance, 0) AS is_advance, notes
           FROM ${settleTable}
          WHERE ${partnerCol} = ?
            AND UPPER(COALESCE(currency_code, 'CNY')) = ?
            AND ${dateCol} BETWEEN ? AND ?
            AND COALESCE(status, 'normal') <> 'void'
            AND ABS(COALESCE(total_amount, 0)) > 0.001
          ORDER BY ${dateCol} ASC, id ASC`,
        [partnerId, currencyFilter, startDate, endDate]
      );

      const events = [
        ...(invRows || []).map((r) => ({
          date: String(r.biz_date).slice(0, 10),
          sortOrder: 1,
          id: r.id,
          docType: Number(r.total_amount) < 0 ? '红字发票' : kind === 'ar' ? '应收发票' : '应付发票',
          docNumber: r.doc_number,
          increaseAmount: fromCents(toCents(r.total_amount)),
          settleAmount: 0,
          notes: r.notes || '',
        })),
        ...(settleRows || []).map((r) => ({
          date: String(r.biz_date).slice(0, 10),
          sortOrder: 2,
          id: r.id,
          docType: Number(r.is_advance)
            ? kind === 'ar'
              ? '预收货款'
              : '预付货款'
            : kind === 'ar'
              ? '客户收款'
              : '供应商付款',
          docNumber: r.doc_number,
          increaseAmount: 0,
          settleAmount: fromCents(toCents(r.total_amount)),
          notes: r.notes || r.payment_method || '',
        })),
      ].sort(
        (a, b) =>
          a.date.localeCompare(b.date) || a.sortOrder - b.sortOrder || a.id - b.id
      );

      let runningCents = openingCents;
      let periodInvoicedCents = 0;
      let periodSettledCents = 0;
      const lines = events.map((ev) => {
        const incCents = toCents(ev.increaseAmount);
        const setCents = toCents(ev.settleAmount);
        periodInvoicedCents += incCents;
        periodSettledCents += setCents;
        runningCents += incCents - setCents;
        return {
          date: ev.date,
          docType: ev.docType,
          docNumber: ev.docNumber,
          increaseAmount: ev.increaseAmount,
          settleAmount: ev.settleAmount,
          runningBalance: fromCents(runningCents),
          notes: ev.notes,
        };
      });

      return {
        kind,
        currencyCode: currencyFilter,
        partner: {
          id: partner.id,
          code: partner.code || '',
          name: partner.name,
          contactPerson: partner.contact_person || '',
          contactPhone: partner.contact_phone || '',
        },
        period: { startDate, endDate },
        summary: {
          openingBalance: fromCents(openingCents),
          periodInvoiced: fromCents(periodInvoicedCents),
          periodSettled: fromCents(periodSettledCents),
          closingBalance: fromCents(runningCents),
        },
        lines,
      };
    } finally {
      connection.release();
    }
  }
}

module.exports = CounterpartyOffsetService;
