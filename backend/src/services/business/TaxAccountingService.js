/**
 * 税务会计服务
 *
 * 本服务提供以下核心功能：
 * 1. 自动生成税务相关会计分录
 * 2. 税务发票与会计分录的关联
 * 3. 税务申报与会计分录的关联
 *
 * @module services/business/TaxAccountingService
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const financeModel = require('../../models/finance');
const DocumentLinkService = require('./DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { accountingConfig } = require('../../config/accountingConfig');
const { DOCUMENT_TYPES } = require('../../constants/financeConstants');
const { roundMoney } = require('../../utils/money');
const { currentDateString, toLocalDateString } = require('../../utils/dateUtils');
const { pickLineMetadata } = require('../finance/voucherLineMetadata');

function validationError(message) {
  const error = new Error(message);
  error.code = 'VALIDATION_ERROR';
  return error;
}

function toCents(value) {
  return Math.round(roundMoney(value) * 100);
}

function normalizeInvoiceVoucherAmounts(invoice) {
  const amountExcludingTaxCents = toCents(invoice?.amount_excluding_tax);
  const taxAmountCents = toCents(invoice?.tax_amount);
  const totalAmountCents = toCents(invoice?.total_amount);

  const redLetter = Boolean(invoice?.original_tax_invoice_id);
  if (!redLetter && (amountExcludingTaxCents < 0 || taxAmountCents < 0 || totalAmountCents < 0)) {
    throw validationError('发票金额不能为负数，不能生成会计分录');
  }

  if (
    (!redLetter && totalAmountCents <= 0) ||
    (redLetter && (totalAmountCents >= 0 || amountExcludingTaxCents > 0 || taxAmountCents > 0))
  ) {
    throw validationError('发票价税合计必须大于0，不能生成会计分录');
  }

  if (amountExcludingTaxCents + taxAmountCents !== totalAmountCents) {
    throw validationError('发票金额不平衡：不含税金额 + 税额必须等于价税合计');
  }

  return {
    amountExcludingTax: amountExcludingTaxCents / 100,
    taxAmount: taxAmountCents / 100,
    totalAmount: totalAmountCents / 100,
  };
}

function addNonZeroEntryItem(items, item, direction, amount) {
  const amountCents = toCents(amount);
  if (amountCents === 0) return;

  const normalizedAmount = amountCents / 100;
  items.push({
    ...item,
    debit_amount: direction === 'debit' ? normalizedAmount : 0,
    credit_amount: direction === 'credit' ? normalizedAmount : 0,
  });
}

class TaxAccountingService {
  // Business vouchers already split price and VAT. Certification reuses that
  // evidence, including merged vouchers, instead of recognizing the tax twice.
  static async reuseLinkedTaxVoucher(connection, invoice, taxAccountId, amounts, userId) {
    if (!invoice.related_document_id) return null;
    const output = invoice.invoice_type === '销项';
    const table = output ? 'ar_invoices' : 'ap_invoices';
    const documentType = output ? 'ar_invoice' : 'ap_invoice';
    const relatedType = String(invoice.related_document_type || '');
    const {
      TAX_RELATED_DOCUMENT_TYPES,
      taxRelatedDocumentTypeMatchList,
    } = require('../../constants/financeConstants');
    const businessTypes = taxRelatedDocumentTypeMatchList(
      output
        ? TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND
        : TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT
    );
    let sourcePredicate;
    let sourceParams;
    if (relatedType === documentType) {
      sourcePredicate = 'ai.id = ?';
      sourceParams = [invoice.related_document_id];
    } else if (businessTypes.includes(relatedType)) {
      sourcePredicate = output
        ? "((ai.source_type = 'sales_outbound' AND ai.source_id = ?) OR (ai.source_type = 'sales_order' AND ai.source_id = (SELECT order_id FROM sales_outbound WHERE id = ?)))"
        : "ai.source_type IN ('purchase_receipt', 'inbound') AND ai.source_id = ?";
      sourceParams = output
        ? [invoice.related_document_id, invoice.related_document_id]
        : [invoice.related_document_id];
    } else {
      return null;
    }
    const [candidates] = await connection.execute(
      `SELECT DISTINCT ge.id, ge.entry_number, ai.tax_amount AS invoice_tax,
         (SELECT COALESCE(SUM(${output ? 'gi.credit_amount - gi.debit_amount' : 'gi.debit_amount - gi.credit_amount'}), 0)
          FROM gl_entry_items gi WHERE gi.entry_id = ge.id AND gi.account_id = ?) AS posted_tax,
         (SELECT COALESCE(SUM(linked.tax_amount), 0) FROM ${table} linked
          WHERE linked.id IN (SELECT dl2.source_id FROM document_links dl2
            WHERE dl2.source_type = ? AND dl2.target_type = 'finance_voucher' AND dl2.target_id = ge.id)) AS linked_tax
       FROM ${table} ai
       JOIN document_links dl ON dl.source_type = ? AND dl.source_id = ai.id AND dl.target_type = 'finance_voucher'
       JOIN gl_entries ge ON ge.id = dl.target_id AND ge.is_posted = 1 AND COALESCE(ge.is_reversed, 0) = 0
       WHERE (${sourcePredicate})`,
      [taxAccountId, documentType, documentType, ...sourceParams]
    );
    const existing = candidates.find(
      (row) =>
        this.sameMoney(row.invoice_tax, amounts.taxAmount) &&
        this.sameMoney(row.posted_tax, row.linked_tax) &&
        (amounts.taxAmount === 0 || Number(row.posted_tax) * amounts.taxAmount > 0)
    );
    if (!existing) return null;
    const entryInfo = {
      entryId: existing.id,
      entryNumber: existing.entry_number,
      reused: true,
      sharedBusinessVoucher: true,
    };
    await connection.execute('UPDATE tax_invoices SET gl_entry_id = ? WHERE id = ?', [
      existing.id,
      invoice.id,
    ]);
    await this.linkTaxInvoiceVoucher(invoice, entryInfo, userId, connection);
    return entryInfo;
  }

  static async resolveTaxAccountId(connection, taxConfigKeys, accountConfigKeys, label) {
    const configKeys = [...new Set([].concat(taxConfigKeys).filter(Boolean))];
    if (configKeys.length > 0) {
      const [configs] = await connection.execute(
        `SELECT tac.config_key, tac.account_id
         FROM tax_account_config tac
         JOIN gl_accounts ga ON ga.id = tac.account_id AND ga.is_active = 1
         WHERE tac.config_key IN (${configKeys.map(() => '?').join(',')})
           AND COALESCE(tac.is_active, 1) = 1`,
        configKeys
      );
      const configByKey = new Map(configs.map((config) => [config.config_key, config.account_id]));
      for (const key of configKeys) {
        if (configByKey.has(key)) {
          return configByKey.get(key);
        }
      }
    }

    await accountingConfig.loadFromDatabase(db);
    const accountCodes = [
      ...new Set(
        []
          .concat(accountConfigKeys)
          .filter(Boolean)
          .map((key) => accountingConfig.getAccountCode(key))
          .filter(Boolean)
      ),
    ];

    for (const accountCode of accountCodes) {
      const [accounts] = await connection.execute(
        'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = 1 LIMIT 1',
        [accountCode]
      );
      if (accounts.length > 0) {
        return accounts[0].id;
      }
    }

    const expectedKeys = [...configKeys, ...accountConfigKeys].join(', ');
    throw new Error(`未配置${label}科目(${expectedKeys})`);
  }

  static async linkTaxInvoiceVoucher(invoice, entryInfo, userId, connection) {
    if (!invoice?.id || !entryInfo?.entryId) return;

    await DocumentLinkService.tryAutoLink(
      DocType.TAX_INVOICE,
      invoice.id,
      invoice.invoice_number,
      DocType.FINANCE_VOUCHER,
      entryInfo.entryId,
      entryInfo.entryNumber,
      userId,
      connection
    );
  }

  static async linkTaxReturnVoucher(taxReturn, entryInfo, userId, connection) {
    if (!taxReturn?.id || !entryInfo?.entryId) return;

    await DocumentLinkService.tryAutoLink(
      DocType.TAX_RETURN,
      taxReturn.id,
      taxReturn.return_period,
      DocType.FINANCE_VOUCHER,
      entryInfo.entryId,
      entryInfo.entryNumber,
      userId,
      connection
    );
  }

  static async hasLinkedArVoucherForOutputTax(connection, invoice) {
    if (!invoice?.related_document_id) return false;

    const [rows] = await connection.execute(
      `SELECT ai.id
       FROM sales_outbound so
       JOIN ar_invoices ai
         ON ai.source_type = 'sales_order'
        AND ai.source_id = so.order_id
       JOIN document_links dl
         ON dl.source_type = 'ar_invoice'
        AND dl.source_id = ai.id
        AND dl.target_type = 'finance_voucher'
       JOIN gl_entries ge
         ON ge.id = dl.target_id
        AND COALESCE(ge.is_reversed, 0) = 0
       WHERE so.id = ?
       LIMIT 1`,
      [invoice.related_document_id]
    );

    return rows.length > 0;
  }

  static async hasLinkedApVoucherForInputTax(connection, invoice) {
    if (!invoice?.related_document_id) return false;

    const [rows] = await connection.execute(
      `SELECT ai.id
       FROM ap_invoices ai
       JOIN document_links dl
         ON dl.source_type = 'ap_invoice'
        AND dl.source_id = ai.id
        AND dl.target_type = 'finance_voucher'
       JOIN gl_entries ge
         ON ge.id = dl.target_id
        AND COALESCE(ge.is_reversed, 0) = 0
       WHERE ai.source_type = 'purchase_receipt'
         AND ai.source_id = ?
       LIMIT 1`,
      [invoice.related_document_id]
    );

    return rows.length > 0;
  }

  static sameMoney(actual, expected) {
    return Math.abs(toCents(actual) - toCents(expected)) <= 1;
  }

  static async getOutputTaxLinkedVoucherMode(
    connection,
    invoice,
    arAccountId,
    revenueAccountId,
    amounts
  ) {
    if (!invoice?.related_document_id) return 'none';

    const [rows] = await connection.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN gi.account_id = ? THEN gi.debit_amount - gi.credit_amount ELSE 0 END), 0) AS ar_amount,
         COALESCE(SUM(CASE WHEN gi.account_id = ? THEN gi.credit_amount - gi.debit_amount ELSE 0 END), 0) AS revenue_amount
       FROM sales_outbound so
       JOIN ar_invoices ai
         ON ai.source_type = 'sales_order'
        AND ai.source_id = so.order_id
       JOIN document_links dl
         ON dl.source_type = 'ar_invoice'
        AND dl.source_id = ai.id
        AND dl.target_type = 'finance_voucher'
       JOIN gl_entries ge
         ON ge.id = dl.target_id
        AND COALESCE(ge.is_reversed, 0) = 0
       JOIN gl_entry_items gi
         ON gi.entry_id = ge.id
       WHERE so.id = ?`,
      [arAccountId, revenueAccountId, invoice.related_document_id]
    );

    const postedAmount = Math.max(
      Math.abs(Number(rows[0]?.ar_amount || 0)),
      Math.abs(Number(rows[0]?.revenue_amount || 0))
    );
    if (this.sameMoney(postedAmount, amounts.totalAmount)) return 'tax_inclusive';
    if (this.sameMoney(postedAmount, amounts.amountExcludingTax)) return 'tax_exclusive';
    return postedAmount > 0 ? 'tax_exclusive' : 'none';
  }

  static async getInputTaxLinkedVoucherMode(connection, invoice, apAccountId, amounts) {
    if (!invoice?.related_document_id) return 'none';

    const [rows] = await connection.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN gi.account_id = ? THEN gi.credit_amount - gi.debit_amount ELSE 0 END), 0) AS ap_amount
       FROM ap_invoices ai
       JOIN document_links dl
         ON dl.source_type = 'ap_invoice'
        AND dl.source_id = ai.id
        AND dl.target_type = 'finance_voucher'
       JOIN gl_entries ge
         ON ge.id = dl.target_id
        AND COALESCE(ge.is_reversed, 0) = 0
       JOIN gl_entry_items gi
         ON gi.entry_id = ge.id
       WHERE ai.source_type = 'purchase_receipt'
         AND ai.source_id = ?`,
      [apAccountId, invoice.related_document_id]
    );

    const postedAmount = Math.abs(Number(rows[0]?.ap_amount || 0));
    if (this.sameMoney(postedAmount, amounts.totalAmount)) return 'tax_inclusive';
    if (this.sameMoney(postedAmount, amounts.amountExcludingTax)) return 'tax_exclusive';
    return postedAmount > 0 ? 'tax_exclusive' : 'none';
  }

  static async getInputTaxReclassCreditAccountId(connection, invoice, apAccountId) {
    if (!invoice?.related_document_id) return null;

    const [rows] = await connection.execute(
      `SELECT gi.account_id,
              SUM(gi.debit_amount - gi.credit_amount) AS net_debit
       FROM ap_invoices ai
       JOIN document_links dl
         ON dl.source_type = 'ap_invoice'
        AND dl.source_id = ai.id
        AND dl.target_type = 'finance_voucher'
       JOIN gl_entries ge
         ON ge.id = dl.target_id
        AND COALESCE(ge.is_reversed, 0) = 0
       JOIN gl_entry_items gi
         ON gi.entry_id = ge.id
       WHERE ai.source_type = 'purchase_receipt'
         AND ai.source_id = ?
         AND gi.account_id <> ?
       GROUP BY gi.account_id
       HAVING net_debit > 0
       ORDER BY net_debit DESC
       LIMIT 1`,
      [invoice.related_document_id, apAccountId]
    );

    return rows[0]?.account_id || null;
  }

  /**
   * 从销项发票生成会计分录
   * @param {Object} invoice - 销项发票数据
   * @param {number} userId - 操作用户ID
   * @returns {Promise<Object>} 生成的会计分录信息
   */
  static async generateOutputTaxEntry(invoice, userId, externalConnection = null) {
    const connection = externalConnection || (await db.pool.getConnection());
    const shouldManageTransaction = !externalConnection;

    try {
      if (shouldManageTransaction) {
        await connection.beginTransaction();
      }

      const outputTaxAccountId = await this.resolveTaxAccountId(
        connection,
        ['VAT_OUTPUT_TAX'],
        ['VAT_OUTPUT_TAX', 'TAX_PAYABLE'],
        '销项税额'
      );
      const arAccountId = await this.resolveTaxAccountId(
        connection,
        ['ACCOUNTS_RECEIVABLE'],
        ['ACCOUNTS_RECEIVABLE'],
        '应收账款'
      );
      const revenueAccountId = await this.resolveTaxAccountId(
        connection,
        ['SALES_REVENUE'],
        ['SALES_REVENUE'],
        '主营业务收入'
      );

      const invoiceDate = toLocalDateString(invoice.invoice_date || currentDateString());
      const voucherAmounts = normalizeInvoiceVoucherAmounts(invoice);
      const reusedEntry = await this.reuseLinkedTaxVoucher(
        connection,
        invoice,
        outputTaxAccountId,
        voucherAmounts,
        userId
      );
      if (reusedEntry) {
        if (shouldManageTransaction) await connection.commit();
        return reusedEntry;
      }
      // 复用业务凭证不改变原期间；只有新增凭证才要求原票日期期间开放。
      const periodId = await this.getCurrentPeriodId(invoiceDate, connection);
      const entryNumber = await this.generateEntryNumber('VAT-OUT', connection);
      if (voucherAmounts.totalAmount < 0)
        throw validationError('红字税票必须关联已过账的退货红字业务凭证');
      const linkedVoucherMode = await this.getOutputTaxLinkedVoucherMode(
        connection,
        invoice,
        arAccountId,
        revenueAccountId,
        voucherAmounts
      );
      const useTaxReclassification = linkedVoucherMode === 'tax_inclusive';
      const useTaxOnlyAccrual = linkedVoucherMode === 'tax_exclusive';

      // 6. 创建会计分录
      const entryData = {
        entry_number: entryNumber,
        entry_date: invoiceDate,
        posting_date: invoiceDate,
        document_type: DOCUMENT_TYPES.INVOICE,
        document_number: invoice.invoice_number,
        period_id: periodId,
        description: useTaxReclassification
          ? `VAT output tax reclassification - ${invoice.invoice_number}`
          : `销项税额 - ${invoice.invoice_number}`,
        created_by: userId,
        status: 'posted',
        is_posted: 1,
      };

      const entryItems = [];

      if (useTaxReclassification) {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: revenueAccountId,
            description: `VAT output tax reclassification - ${invoice.invoice_number}`,
          },
          'debit',
          voucherAmounts.taxAmount
        );
      } else if (useTaxOnlyAccrual) {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: arAccountId,
            description: `VAT output tax accrual - ${invoice.invoice_number}`,
          },
          'debit',
          voucherAmounts.taxAmount
        );
      } else {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: arAccountId,
            description: `应收账款 - ${invoice.supplier_or_customer_name}`,
          },
          'debit',
          voucherAmounts.totalAmount
        );
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: revenueAccountId,
            description: `主营业务收入 - ${invoice.supplier_or_customer_name}`,
          },
          'credit',
          voucherAmounts.amountExcludingTax
        );
      }
      addNonZeroEntryItem(
        entryItems,
        {
          account_id: outputTaxAccountId,
          description: `应交增值税(销项税额) - ${invoice.invoice_number}`,
        },
        'credit',
        voucherAmounts.taxAmount
      );

      if (entryItems.length === 0) {
        if (shouldManageTransaction) {
          await connection.commit();
        }
        return { skipped: true, message: 'No VAT amount to post' };
      }

      const auxiliary = { ...pickLineMetadata(invoice), invoice_number: invoice.invoice_number };
      const entryId = await financeModel.createEntry(
        entryData,
        entryItems.map((item) => ({ ...auxiliary, ...item })),
        connection
      );

      // 7. 更新税务发票的关联会计分录ID
      await connection.execute('UPDATE tax_invoices SET gl_entry_id = ? WHERE id = ?', [
        entryId,
        invoice.id,
      ]);

      await this.linkTaxInvoiceVoucher(invoice, { entryId, entryNumber }, userId, connection);

      if (shouldManageTransaction) {
        await connection.commit();
      }

      logger.info('销项税额会计分录生成成功', {
        invoiceId: invoice.id,
        entryId,
        entryNumber,
      });

      return { entryId, entryNumber };
    } catch (error) {
      if (shouldManageTransaction) {
        await connection.rollback();
      }
      logger.error('生成销项税额会计分录失败:', error);
      throw error;
    } finally {
      if (shouldManageTransaction) {
        connection.release();
      }
    }
  }

  /**
   * 从进项发票生成会计分录
   * @param {Object} invoice - 进项发票数据
   * @param {number} userId - 操作用户ID
   * @returns {Promise<Object>} 生成的会计分录信息
   */
  static async generateInputTaxEntry(invoice, userId, externalConnection = null) {
    const connection = externalConnection || (await db.pool.getConnection());
    const shouldManageTransaction = !externalConnection;

    try {
      if (shouldManageTransaction) {
        await connection.beginTransaction();
      }

      const inputTaxAccountId = await this.resolveTaxAccountId(
        connection,
        ['VAT_INPUT_TAX'],
        ['VAT_INPUT_TAX', 'TAX_PAYABLE'],
        '进项税额'
      );
      const apAccountId = await this.resolveTaxAccountId(
        connection,
        ['ACCOUNTS_PAYABLE'],
        ['ACCOUNTS_PAYABLE'],
        '应付账款'
      );
      const inventoryAccountId = await this.resolveTaxAccountId(
        connection,
        ['RAW_MATERIALS', 'INVENTORY_GOODS', 'INVENTORY'],
        ['RAW_MATERIALS', 'INVENTORY_GOODS', 'INVENTORY'],
        '原材料/库存商品'
      );

      const invoiceDate = toLocalDateString(invoice.invoice_date || currentDateString());
      const voucherAmounts = normalizeInvoiceVoucherAmounts(invoice);
      const reusedEntry = await this.reuseLinkedTaxVoucher(
        connection,
        invoice,
        inputTaxAccountId,
        voucherAmounts,
        userId
      );
      if (reusedEntry) {
        if (shouldManageTransaction) await connection.commit();
        return reusedEntry;
      }
      const periodId = await this.getCurrentPeriodId(invoiceDate, connection);
      const entryNumber = await this.generateEntryNumber('VAT-IN', connection);
      if (voucherAmounts.totalAmount < 0)
        throw validationError('红字税票必须关联已过账的退货红字业务凭证');
      const linkedVoucherMode = await this.getInputTaxLinkedVoucherMode(
        connection,
        invoice,
        apAccountId,
        voucherAmounts
      );
      const useTaxReclassification = linkedVoucherMode === 'tax_inclusive';
      const useTaxOnlyAccrual = linkedVoucherMode === 'tax_exclusive';
      const inputTaxReclassCreditAccountId = useTaxReclassification
        ? (await this.getInputTaxReclassCreditAccountId(connection, invoice, apAccountId)) ||
          inventoryAccountId
        : inventoryAccountId;

      // 6. 创建会计分录
      const entryData = {
        entry_number: entryNumber,
        entry_date: invoiceDate,
        posting_date: invoiceDate,
        document_type: DOCUMENT_TYPES.INVOICE,
        document_number: invoice.invoice_number,
        period_id: periodId,
        description: useTaxReclassification
          ? `VAT input tax reclassification - ${invoice.invoice_number}`
          : `进项税额 - ${invoice.invoice_number}`,
        created_by: userId,
        status: 'posted',
        is_posted: 1,
      };

      const entryItems = [];

      if (!useTaxReclassification && !useTaxOnlyAccrual) {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: inventoryAccountId,
            description: `原材料/库存商品 - ${invoice.supplier_or_customer_name}`,
          },
          'debit',
          voucherAmounts.amountExcludingTax
        );
      }

      addNonZeroEntryItem(
        entryItems,
        {
          account_id: inputTaxAccountId,
          description: `应交增值税(进项税额) - ${invoice.invoice_number}`,
        },
        'debit',
        voucherAmounts.taxAmount
      );

      if (useTaxReclassification) {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: inputTaxReclassCreditAccountId,
            description: `VAT input tax reclassification - ${invoice.invoice_number}`,
          },
          'credit',
          voucherAmounts.taxAmount
        );
      } else if (useTaxOnlyAccrual) {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: apAccountId,
            description: `VAT input tax accrual - ${invoice.invoice_number}`,
          },
          'credit',
          voucherAmounts.taxAmount
        );
      } else {
        addNonZeroEntryItem(
          entryItems,
          {
            account_id: apAccountId,
            description: `应付账款 - ${invoice.supplier_or_customer_name}`,
          },
          'credit',
          voucherAmounts.totalAmount
        );
      }

      if (entryItems.length === 0) {
        if (shouldManageTransaction) {
          await connection.commit();
        }
        return { skipped: true, message: 'No VAT amount to post' };
      }

      const auxiliary = { ...pickLineMetadata(invoice), invoice_number: invoice.invoice_number };
      const entryId = await financeModel.createEntry(
        entryData,
        entryItems.map((item) => ({ ...auxiliary, ...item })),
        connection
      );

      // 7. 更新税务发票的关联会计分录ID
      await connection.execute('UPDATE tax_invoices SET gl_entry_id = ? WHERE id = ?', [
        entryId,
        invoice.id,
      ]);

      await this.linkTaxInvoiceVoucher(invoice, { entryId, entryNumber }, userId, connection);

      if (shouldManageTransaction) {
        await connection.commit();
      }

      logger.info('进项税额会计分录生成成功', {
        invoiceId: invoice.id,
        entryId,
        entryNumber,
      });

      return { entryId, entryNumber };
    } catch (error) {
      if (shouldManageTransaction) {
        await connection.rollback();
      }
      logger.error('生成进项税额会计分录失败:', error);
      throw error;
    } finally {
      if (shouldManageTransaction) {
        connection.release();
      }
    }
  }

  /**
   * 生成分录编号
   * @param {string} prefix - 前缀
   * @param {Object} connection - 数据库连接
   * @returns {Promise<string>} 分录编号
   */
  static async generateEntryNumber(prefix, connection) {
    const datePart = currentDateString().replace(/-/g, '');

    // 查询当天最大编号
    const likePrefix = `${prefix}-${datePart}`;
    // 取序号部分的数值最大值（而非字典序/末4位），避免超 9999 后重号或截断
    const [rows] = await connection.execute(
      `SELECT MAX(CAST(SUBSTRING(entry_number, ?) AS UNSIGNED)) AS max_seq
       FROM gl_entries WHERE entry_number LIKE ? FOR UPDATE`,
      [likePrefix.length + 1, `${likePrefix}%`]
    );

    const sequence = (rows[0]?.max_seq || 0) + 1;

    return `${likePrefix}${String(sequence).padStart(4, '0')}`;
  }

  /**
   * 获取当前会计期间ID
   * @param {string} date - 日期
   * @param {Object} connection - 数据库连接
   * @returns {Promise<number>} 期间ID
   */
  static async getCurrentPeriodId(date, connection) {
    const [periods] = await connection.execute(
      `
      SELECT id
      FROM gl_periods
      WHERE start_date <= ? AND end_date >= ? AND COALESCE(is_closed, 0) = 0 AND COALESCE(is_locked, 0) = 0
      LIMIT 1 FOR SHARE
    `,
      [date, date]
    );

    if (periods.length === 0) {
      throw new Error('未找到开启且未锁定的会计期间');
    }

    return periods[0].id;
  }

  /**
   * 生成增值税申报会计分录
   * @param {Object} taxReturn - 税务申报数据
   * @param {number} userId - 操作用户ID
   * @returns {Promise<Object>} 生成的会计分录信息
   */
  static async generateVATReturnEntry(taxReturn, userId, externalConnection = null, options = {}) {
    const connection = externalConnection || (await db.pool.getConnection());
    const shouldManageTransaction = !externalConnection;

    try {
      if (shouldManageTransaction) {
        await connection.beginTransaction();
      }

      const vatPayableAccountId = await this.resolveTaxAccountId(
        connection,
        ['VAT_PAYABLE'],
        ['VAT_PAYABLE', 'TAX_PAYABLE'],
        '应交增值税'
      );
      const bankAccountId = await this.resolveTaxAccountId(
        connection,
        ['BANK_DEPOSIT', 'BANK_DEPOSITS'],
        ['BANK_DEPOSIT'],
        '银行存款'
      );

      // 3. 生成分录编号
      const entryNumber = await this.generateEntryNumber('VAT-PAY', connection);

      // 4. 获取当前会计期间
      const accountingDate = toLocalDateString(options.accountingDate || currentDateString());
      const periodId = await this.getCurrentPeriodId(accountingDate, connection);
      const payableAmount = parseFloat(taxReturn.tax_payable || 0);

      // 5. 创建会计分录
      const entryData = {
        entry_number: entryNumber,
        entry_date: accountingDate,
        posting_date: accountingDate,
        document_type: DOCUMENT_TYPES.TRANSFER,
        document_number: taxReturn.return_period,
        period_id: periodId,
        description: `缴纳增值税 - ${taxReturn.return_period}`,
        created_by: userId,
        status: 'posted',
        is_posted: 1,
      };

      const entryItems = [
        {
          account_id: vatPayableAccountId,
          debit_amount: payableAmount,
          credit_amount: 0,
          description: `应交增值税 - ${taxReturn.return_period}`,
        },
        {
          account_id: bankAccountId,
          debit_amount: 0,
          credit_amount: payableAmount,
          description: '银行存款 - 缴纳增值税',
        },
      ];

      const entryId = await financeModel.createEntry(entryData, entryItems, connection);

      // 6. 更新税务申报的关联会计分录ID
      await connection.execute('UPDATE tax_returns SET gl_entry_id = ? WHERE id = ?', [
        entryId,
        taxReturn.id,
      ]);

      await this.linkTaxReturnVoucher(taxReturn, { entryId, entryNumber }, userId, connection);

      if (shouldManageTransaction) {
        await connection.commit();
      }

      logger.info('增值税申报会计分录生成成功', {
        returnId: taxReturn.id,
        entryId,
        entryNumber,
      });

      return { entryId, entryNumber };
    } catch (error) {
      if (shouldManageTransaction) {
        await connection.rollback();
      }
      logger.error('生成增值税申报会计分录失败:', error);
      throw error;
    } finally {
      if (shouldManageTransaction) {
        connection.release();
      }
    }
  }
}

module.exports = TaxAccountingService;
