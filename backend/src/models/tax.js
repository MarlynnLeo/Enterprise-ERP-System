/**
 * 税务管理模块数据库操作
 *
 * 本模块提供以下核心功能：
 * 1. 税务发票管理 - 进项发票、销项发票的完整生命周期管理
 * 2. 税务申报管理 - 增值税申报、企业所得税申报
 * 3. 税务科目配置 - 税务相关会计科目配置
 * 4. 税务统计分析 - 税负分析、税务报表
 *
 * @module models/tax
 */

const db = require('../config/db');
const { logger } = require('../utils/logger');
const { roundMoney } = require('../utils/money');
const { validateBusinessDate } = require('../utils/finance/businessDate');
const {
  TAX_RELATED_DOCUMENT_TYPES,
  taxRelatedDocumentTypeMatchList,
} = require('../constants/financeConstants');

/** SQL IN 列表：英文 SSOT + 历史中文别名 */
function sqlInList(types) {
  return types.map((t) => `'${String(t).replace(/'/g, "''")}'`).join(', ');
}

const PURCHASE_RECEIPT_TYPES_SQL = sqlInList(
  taxRelatedDocumentTypeMatchList(TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT)
);
const SALES_OUTBOUND_TYPES_SQL = sqlInList(
  taxRelatedDocumentTypeMatchList(TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND)
);

function validationError(message) {
  const error = new Error(message);
  error.code = 'VALIDATION_ERROR';
  return error;
}

function toCents(value) {
  return Math.round(roundMoney(value) * 100);
}

const SOURCE_DOC_TYPES = new Set([
  ...taxRelatedDocumentTypeMatchList(TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT),
  ...taxRelatedDocumentTypeMatchList(TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND),
  ...taxRelatedDocumentTypeMatchList(TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RETURN),
  ...taxRelatedDocumentTypeMatchList(TAX_RELATED_DOCUMENT_TYPES.SALES_RETURN),
]);

function assertTaxInvoiceEditable(invoice) {
  if (invoice.original_tax_invoice_id) throw validationError('红字税票的来源关联不能修改或解除');
  if (invoice.status !== '未认证' || invoice.gl_entry_id) {
    throw validationError('已认证、已作废或已入账的发票不能直接修改');
  }
}

async function withLockedTaxInvoice(id, connection, operation) {
  const conn = connection || (await db.pool.getConnection());
  try {
    if (!connection) await conn.beginTransaction();
    const [rows] = await conn.execute(
      'SELECT id, invoice_type, invoice_number, invoice_code, invoice_date, supplier_id, customer_id, supplier_or_customer_name, supplier_tax_number, amount_excluding_tax, tax_rate, tax_amount, total_amount, status, certification_date, deduction_date, related_document_type, related_document_id, gl_entry_id, remark, created_by, created_at, updated_at, active_related_document_id, original_tax_invoice_id FROM tax_invoices WHERE id = ? FOR UPDATE',
      [id]
    );
    if (!rows.length) throw validationError('税务发票不存在');
    assertTaxInvoiceEditable(rows[0]);
    const result = await operation(conn, rows[0]);
    if (!connection) await conn.commit();
    return result;
  } catch (error) {
    if (!connection) await conn.rollback();
    throw error;
  } finally {
    if (!connection) conn.release();
  }
}

function validateTaxInvoiceAmounts(invoiceData) {
  for (const field of ['amount_excluding_tax', 'tax_amount', 'total_amount', 'tax_rate']) {
    const value = invoiceData[field];
    if (
      !['number', 'string'].includes(typeof value) ||
      String(value).trim() === '' ||
      !Number.isFinite(Number(value)) ||
      !Number.isSafeInteger(toCents(value))
    ) {
      throw validationError('发票金额和税率必须为有效数字');
    }
  }
  if (Number(invoiceData.tax_rate) < 0 || Number(invoiceData.tax_rate) > 100) {
    throw validationError('发票税率必须介于0和100之间');
  }
  const amountExcludingTaxCents = toCents(invoiceData.amount_excluding_tax);
  const taxAmountCents = toCents(invoiceData.tax_amount);
  const totalAmountCents = toCents(invoiceData.total_amount);

  const redLetter = Boolean(invoiceData.original_tax_invoice_id);
  if (!redLetter && (amountExcludingTaxCents < 0 || taxAmountCents < 0 || totalAmountCents < 0)) {
    throw validationError('发票金额不能为负数');
  }

  if (
    (!redLetter && totalAmountCents <= 0) ||
    (redLetter && (totalAmountCents >= 0 || amountExcludingTaxCents > 0 || taxAmountCents > 0))
  ) {
    throw validationError('发票价税合计必须大于0');
  }

  if (amountExcludingTaxCents + taxAmountCents !== totalAmountCents) {
    throw validationError('发票金额不平衡：不含税金额 + 税额必须等于价税合计');
  }

  return {
    amount_excluding_tax: amountExcludingTaxCents / 100,
    tax_amount: taxAmountCents / 100,
    total_amount: totalAmountCents / 100,
  };
}

const taxModel = {
  /**
   * 创建税务发票
   * @param {Object} invoiceData - 发票数据
   * @param {Object} connection - 数据库连接（可选，用于事务）
   * @returns {Promise<number>} 发票ID
   */
  createTaxInvoice: async (invoiceData, connection = null) => {
    const ownsTransaction = !connection && invoiceData.status === '已认证';
    const conn = connection || (ownsTransaction ? await db.pool.getConnection() : db.pool);

    try {
      if (ownsTransaction) await conn.beginTransaction();
      const {
        invoice_type,
        invoice_number,
        invoice_code,
        invoice_date,
        supplier_id,
        customer_id,
        supplier_or_customer_name,
        supplier_tax_number,
        tax_rate,
        status = '未认证',
        related_document_type,
        related_document_id,
        remark,
        created_by,
      } = invoiceData;
      if (!['进项', '销项'].includes(invoice_type)) throw validationError('无效的税务发票类型');
      if (!['未认证', '已认证'].includes(status)) {
        throw validationError('新建税票只能为未认证或已认证状态，抵扣须通过抵扣操作');
      }
      const normalizedInvoiceDate = validateBusinessDate(invoice_date, '开票日期');
      const normalizedAmounts = validateTaxInvoiceAmounts(invoiceData);
      let certificationDate = null;
      if (status === '已认证') {
        certificationDate = invoiceData.certification_date
          ? validateBusinessDate(invoiceData.certification_date, '认证日期')
          : normalizedInvoiceDate;
        if (certificationDate < normalizedInvoiceDate) {
          throw validationError('认证日期不能早于开票日期');
        }
        const TaxPeriodGuard = require('../services/finance/TaxPeriodGuard');
        await TaxPeriodGuard.lock(conn);
        await TaxPeriodGuard.assertMutable(conn, [normalizedInvoiceDate, certificationDate]);
        await require('../services/business/TaxAccountingService').getCurrentPeriodId(
          normalizedInvoiceDate,
          conn
        );
      }

      const [result] = await conn.execute(
        `
        INSERT INTO tax_invoices (
          invoice_type, invoice_number, invoice_code, invoice_date,
          supplier_id, customer_id, supplier_or_customer_name, supplier_tax_number,
          amount_excluding_tax, tax_rate, tax_amount, total_amount,
          status, certification_date, related_document_type, related_document_id, remark, created_by, original_tax_invoice_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          invoice_type,
          invoice_number,
          invoice_code ?? null,
          normalizedInvoiceDate,
          supplier_id ?? null,
          customer_id ?? null,
          supplier_or_customer_name ?? null,
          supplier_tax_number ?? null,
          normalizedAmounts.amount_excluding_tax,
          tax_rate,
          normalizedAmounts.tax_amount,
          normalizedAmounts.total_amount,
          status,
          certificationDate,
          related_document_type ?? null,
          related_document_id ?? null,
          remark ?? null,
          created_by,
          invoiceData.original_tax_invoice_id || null,
        ]
      );

      if (ownsTransaction) await conn.commit();
      logger.info('税务发票创建成功', { invoiceId: result.insertId, invoice_number });
      return result.insertId;
    } catch (error) {
      if (ownsTransaction) await conn.rollback();
      logger.error('创建税务发票失败:', error);
      throw error;
    } finally {
      if (ownsTransaction) conn.release();
    }
  },

  /**
   * 获取税务发票列表
   * @param {Object} filters - 查询条件
   * @returns {Promise<Array>} 发票列表
   */
  getTaxInvoices: async (filters = {}) => {
    try {
      const {
        invoice_type,
        status,
        invoice_number,
        start_date,
        end_date,
        supplier_id,
        customer_id,
        limit = 50,
        offset = 0,
      } = filters;

      const selectSql = `
        SELECT
          ti.id, ti.invoice_type, ti.invoice_number, ti.invoice_code, ti.invoice_date, ti.supplier_id, ti.customer_id, ti.supplier_or_customer_name, ti.supplier_tax_number, ti.amount_excluding_tax, ti.tax_rate, ti.tax_amount, ti.total_amount, ti.status, ti.certification_date, ti.deduction_date, ti.related_document_type, ti.related_document_id, ti.gl_entry_id, ti.remark, ti.created_by, ti.created_at, ti.updated_at, ti.active_related_document_id, ti.original_tax_invoice_id,
          s.name AS supplier_name,
          c.name AS customer_name,
          u.real_name AS creator_name,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap.invoice_number
            WHEN ti.related_document_type = 'ar_invoice' THEN ar.invoice_number
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr.receipt_no
            WHEN ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) THEN so.outbound_no
            ELSE NULL
          END AS linked_document_number,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap.total_amount
            WHEN ti.related_document_type = 'ar_invoice' THEN ar.total_amount
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr.total_amount
            ELSE NULL
          END AS linked_document_amount,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap.status
            WHEN ti.related_document_type = 'ar_invoice' THEN ar.status
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr.status
            WHEN ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) THEN so.status
            ELSE NULL
          END AS linked_document_status
      `;
      const displayJoins = `
        LEFT JOIN suppliers s ON ti.supplier_id = s.id
        LEFT JOIN customers c ON ti.customer_id = c.id
        LEFT JOIN users u ON ti.created_by = u.id
        LEFT JOIN ap_invoices ap ON ti.related_document_type = 'ap_invoice' AND ti.related_document_id = ap.id
        LEFT JOIN ar_invoices ar ON ti.related_document_type = 'ar_invoice' AND ti.related_document_id = ar.id
        LEFT JOIN purchase_receipts pr ON ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) AND ti.related_document_id = pr.id
        LEFT JOIN sales_outbound so ON ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) AND ti.related_document_id = so.id
      `;

      let whereClause = 'WHERE 1=1';
      const params = [];

      if (invoice_type) {
        whereClause += ' AND ti.invoice_type = ?';
        params.push(invoice_type);
      }

      if (status) {
        whereClause += ' AND ti.status = ?';
        params.push(status);
      }

      if (invoice_number) {
        whereClause += ' AND ti.invoice_number LIKE ?';
        params.push(`%${invoice_number}%`);
      }

      if (start_date) {
        whereClause += ' AND ti.invoice_date >= ?';
        params.push(start_date);
      }

      if (end_date) {
        whereClause += ' AND ti.invoice_date <= ?';
        params.push(end_date);
      }

      if (supplier_id) {
        whereClause += ' AND ti.supplier_id = ?';
        params.push(supplier_id);
      }

      if (customer_id) {
        whereClause += ' AND ti.customer_id = ?';
        params.push(customer_id);
      }

      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
      const limitNum = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
      const offsetNum = Math.max(parseInt(offset, 10) || 0, 0);
      // 汇总仅依赖税票主表；展示用关联不参与数量或税额计算。
      const [[summary]] = await db.pool.execute(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(ti.status = '未认证'), 0) AS pending,
                COALESCE(SUM(CASE WHEN ti.invoice_type = '进项' AND ti.status <> '已作废' THEN ti.tax_amount ELSE 0 END), 0) AS input_tax,
                COALESCE(SUM(CASE WHEN ti.invoice_type = '销项' AND ti.status <> '已作废' THEN ti.tax_amount ELSE 0 END), 0) AS output_tax
         FROM tax_invoices ti ${whereClause}`,
        params
      );
      const query = `${selectSql}
        FROM (
          SELECT ti.id FROM tax_invoices ti ${whereClause}
          ORDER BY ti.invoice_date DESC, ti.id DESC LIMIT ${limitNum} OFFSET ${offsetNum}
        ) page_invoice
        JOIN tax_invoices ti ON ti.id = page_invoice.id
        ${displayJoins}
        ORDER BY ti.invoice_date DESC, ti.id DESC`;

      const [invoices] = await db.pool.execute(query, params);
      return { list: invoices, total: Number(summary.total), stats: summary };
    } catch (error) {
      logger.error('获取税务发票列表失败:', error);
      throw error;
    }
  },

  /**
   * 获取税务发票详情
   * @param {number} id - 发票ID
   * @returns {Promise<Object>} 发票详情
   */
  getTaxInvoiceById: async (id) => {
    try {
      const [invoices] = await db.pool.execute(
        `
        SELECT
          ti.id, ti.invoice_type, ti.invoice_number, ti.invoice_code, ti.invoice_date, ti.supplier_id, ti.customer_id, ti.supplier_or_customer_name, ti.supplier_tax_number, ti.amount_excluding_tax, ti.tax_rate, ti.tax_amount, ti.total_amount, ti.status, ti.certification_date, ti.deduction_date, ti.related_document_type, ti.related_document_id, ti.gl_entry_id, ti.remark, ti.created_by, ti.created_at, ti.updated_at, ti.active_related_document_id, ti.original_tax_invoice_id,
          s.name AS supplier_name,
          c.name AS customer_name,
          u.real_name AS creator_name,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap.invoice_number
            WHEN ti.related_document_type = 'ar_invoice' THEN ar.invoice_number
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr.receipt_no
            WHEN ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) THEN so.outbound_no
            ELSE NULL
          END AS linked_document_number,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap.total_amount
            WHEN ti.related_document_type = 'ar_invoice' THEN ar.total_amount
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr.total_amount
            ELSE NULL
          END AS linked_document_amount,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap.status
            WHEN ti.related_document_type = 'ar_invoice' THEN ar.status
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr.status
            WHEN ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) THEN so.status
            ELSE NULL
          END AS linked_document_status,
          CASE
            WHEN ti.related_document_type = 'ap_invoice' THEN ap_s.name
            WHEN ti.related_document_type = 'ar_invoice' THEN ar_c.name
            WHEN ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) THEN pr_s.name
            WHEN ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) THEN so_ord_c.name
            ELSE NULL
          END AS linked_party_name
        FROM tax_invoices ti
        LEFT JOIN suppliers s ON ti.supplier_id = s.id
        LEFT JOIN customers c ON ti.customer_id = c.id
        LEFT JOIN users u ON ti.created_by = u.id
        LEFT JOIN ap_invoices ap ON ti.related_document_type = 'ap_invoice' AND ti.related_document_id = ap.id
        LEFT JOIN suppliers ap_s ON ap.supplier_id = ap_s.id
        LEFT JOIN ar_invoices ar ON ti.related_document_type = 'ar_invoice' AND ti.related_document_id = ar.id
        LEFT JOIN customers ar_c ON ar.customer_id = ar_c.id
        LEFT JOIN purchase_receipts pr ON ti.related_document_type IN (${PURCHASE_RECEIPT_TYPES_SQL}) AND ti.related_document_id = pr.id
        LEFT JOIN suppliers pr_s ON pr.supplier_id = pr_s.id
        LEFT JOIN sales_outbound so ON ti.related_document_type IN (${SALES_OUTBOUND_TYPES_SQL}) AND ti.related_document_id = so.id
        LEFT JOIN sales_orders so_ord ON so.order_id = so_ord.id
        LEFT JOIN customers so_ord_c ON so_ord.customer_id = so_ord_c.id
        WHERE ti.id = ?
      `,
        [id]
      );

      return invoices[0] || null;
    } catch (error) {
      logger.error('获取税务发票详情失败:', error);
      throw error;
    }
  },

  /**
   * 更新税务发票状态
   * @param {number} id - 发票ID
   * @param {string} status - 新状态
   * @param {Object} extraData - 额外数据（如认证日期、抵扣日期）
   * @returns {Promise<boolean>} 是否成功
   */
  updateTaxInvoiceStatus: async () => {
    throw validationError('税票状态必须通过认证、抵扣或作废事务变更');
  },

  /**
   * 更新税务发票号码
   * @param {number} id - 发票ID
   * @param {string} invoiceNumber - 新发票号码
   * @returns {Promise<boolean>} 是否更新成功
   */
  updateTaxInvoiceNumber: async (id, invoiceNumber) => {
    try {
      if (
        typeof invoiceNumber !== 'string' ||
        !invoiceNumber.trim() ||
        invoiceNumber.trim().length > 100
      ) {
        throw validationError('请输入有效的税票号码');
      }
      const changed = await withLockedTaxInvoice(id, null, async (conn) => {
        const [result] = await conn.execute(
          'UPDATE tax_invoices SET invoice_number = ?, updated_at = NOW() WHERE id = ?',
          [invoiceNumber.trim(), id]
        );
        return result.affectedRows > 0;
      });
      logger.info('税务发票号码更新成功', { id, invoiceNumber });
      return changed;
    } catch (error) {
      logger.error('更新税务发票号码失败:', error);
      throw error;
    }
  },

  /**
   * 创建税务申报
   * @param {Object} returnData - 申报数据
   * @param {Object} connection - 数据库连接（可选，用于事务）
   * @returns {Promise<number>} 申报ID
   */
  createTaxReturn: async (returnData, connection = null) => {
    const conn = connection || db.pool;

    try {
      const {
        return_period,
        return_type,
        sales_amount = 0,
        sales_output_tax = 0,
        purchase_amount = 0,
        purchase_input_tax = 0,
        input_tax_deduction = 0,
        tax_payable = 0,
        opening_input_credit = null,
        closing_input_credit = null,
        opening_credit_note = null,
        previous_vat_return_id = null,
        previous_vat_snapshot_version = null,
        total_revenue = 0,
        total_cost = 0,
        total_expense = 0,
        taxable_income = 0,
        income_tax_rate = 25.0,
        income_tax_payable = 0,
        tax_paid = 0,
        status = '草稿',
        remark,
        created_by,
      } = returnData;

      if (status !== '草稿' || Number(tax_paid) !== 0) {
        throw validationError('新建申报只能为未缴款草稿');
      }
      const payableAmount = roundMoney(
        return_type === '增值税' ? tax_payable : income_tax_payable || tax_payable
      );
      const paidAmount = 0;
      const balanceAmount = Math.max(payableAmount, 0);

      const [result] = await conn.execute(
        `
        INSERT INTO tax_returns (
          return_period, return_type,
          sales_amount, sales_output_tax, purchase_amount, purchase_input_tax,
          input_tax_deduction, tax_payable, tax_paid, tax_balance,
          total_revenue, total_cost, total_expense, taxable_income,
          income_tax_rate, income_tax_payable,
          status, remark, created_by, opening_input_credit, closing_input_credit,
          opening_credit_note, previous_vat_return_id, previous_vat_snapshot_version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          return_period,
          return_type,
          sales_amount,
          sales_output_tax,
          purchase_amount,
          purchase_input_tax,
          input_tax_deduction,
          tax_payable,
          paidAmount,
          balanceAmount,
          total_revenue,
          total_cost,
          total_expense,
          taxable_income,
          income_tax_rate,
          income_tax_payable,
          status,
          remark ?? null,
          created_by,
          opening_input_credit,
          closing_input_credit,
          opening_credit_note,
          previous_vat_return_id,
          previous_vat_snapshot_version,
        ]
      );

      logger.info('税务申报创建成功', { returnId: result.insertId, return_period, return_type });
      return result.insertId;
    } catch (error) {
      logger.error('创建税务申报失败:', error);
      throw error;
    }
  },

  /**
   * 获取税务申报列表
   * @param {Object} filters - 查询条件
   * @returns {Promise<Array>} 申报列表
   */
  getTaxReturns: async (filters = {}) => {
    try {
      const { return_type, status, year, startDate, endDate, limit = 50, offset = 0 } = filters;

      let query = `
        SELECT
          tr.*,
          u.real_name AS creator_name
        FROM tax_returns tr
        LEFT JOIN users u ON tr.created_by = u.id
        WHERE 1=1
      `;

      const params = [];

      if (return_type) {
        query += ' AND tr.return_type = ?';
        params.push(return_type);
      }

      if (status) {
        query += ' AND tr.status = ?';
        params.push(status);
      }

      if (year) {
        query += ' AND tr.return_period LIKE ?';
        params.push(`${year}%`);
      } else {
        if (startDate) {
          query += ' AND tr.return_period >= ?';
          params.push(String(startDate).slice(0, 7));
        }
        if (endDate) {
          query += ' AND tr.return_period <= ?';
          params.push(String(endDate).slice(0, 7));
        }
      }

      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
      const limitNum = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
      const offsetNum = Math.max(parseInt(offset, 10) || 0, 0);
      const [[summary]] = await db.pool.execute(
        `SELECT COUNT(*) AS total ${query.slice(query.indexOf('FROM tax_returns tr'))}`,
        params
      );
      query += ` ORDER BY tr.return_period DESC, tr.id DESC LIMIT ${limitNum} OFFSET ${offsetNum}`;

      const [returns] = await db.pool.execute(query, params);
      return { list: returns, total: Number(summary.total) };
    } catch (error) {
      logger.error('获取税务申报列表失败:', error);
      throw error;
    }
  },

  /**
   * 获取税务申报详情
   * @param {number} id - 申报ID
   * @returns {Promise<Object>} 申报详情
   */
  getTaxReturnById: async (id) => {
    try {
      const [returns] = await db.pool.execute(
        `
        SELECT
          tr.*,
          u.real_name AS creator_name
        FROM tax_returns tr
        LEFT JOIN users u ON tr.created_by = u.id
        WHERE tr.id = ?
      `,
        [id]
      );

      return returns[0] || null;
    } catch (error) {
      logger.error('获取税务申报详情失败:', error);
      throw error;
    }
  },

  /**
   * 更新税务申报状态
   * @param {number} id - 申报ID
   * @param {string} status - 新状态
   * @param {Object} extraData - 额外数据（如申报日期、缴纳日期）
   * @returns {Promise<boolean>} 是否成功
   */
  updateTaxReturnStatus: async () => {
    throw validationError('申报状态必须通过提交、撤回或缴款事务变更');
  },

  /**
   * 删除税务申报（仅草稿状态可删除）
   * @param {number} id - 申报ID
   * @returns {Promise<boolean>} 是否成功
   */
  deleteTaxReturn: async (id) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      await require('../services/finance/TaxPeriodGuard').lock(connection);

      const [rows] = await connection.execute(
        'SELECT id, status FROM tax_returns WHERE id = ? FOR UPDATE',
        [id]
      );
      if (rows.length === 0) {
        throw new Error('税务申报不存在');
      }
      if (rows[0].status !== '草稿') {
        throw new Error('只能删除草稿状态的申报');
      }

      const [result] = await connection.execute(
        'DELETE FROM tax_returns WHERE id = ? AND status = ?',
        [id, '草稿']
      );

      await connection.commit();
      logger.info('Tax return deleted successfully', { id });
      return result.affectedRows > 0;
    } catch (error) {
      await connection.rollback();
      logger.error('Delete tax return failed:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  // ==================== 税务科目配置 ====================

  /**
   * 获取所有税务科目配置
   * @returns {Promise<Array>} 配置列表
   */
  getTaxAccountConfigs: async () => {
    try {
      const [configs] = await db.pool.execute(`
        SELECT
          tac.*,
          a.account_code,
          a.account_name
        FROM tax_account_config tac
        LEFT JOIN gl_accounts a ON tac.account_id = a.id
        ORDER BY tac.config_key
      `);

      return configs;
    } catch (error) {
      logger.error('获取税务科目配置失败:', error);
      throw error;
    }
  },

  /**
   * 根据配置键获取税务科目配置
   * @param {string} configKey - 配置键
   * @returns {Promise<Object|null>} 配置信息
   */
  getTaxAccountConfigByKey: async (configKey) => {
    try {
      const [configs] = await db.pool.execute(
        'SELECT id, config_key, config_name, account_id, description, is_active, created_at, updated_at FROM tax_account_config WHERE config_key = ?',
        [configKey]
      );

      return configs.length > 0 ? configs[0] : null;
    } catch (error) {
      logger.error('获取税务科目配置失败:', error);
      throw error;
    }
  },

  /**
   * 创建税务科目配置
   * @param {Object} configData - 配置数据
   * @returns {Promise<number>} 配置ID
   */
  createTaxAccountConfig: async (configData) => {
    try {
      const { config_key, config_name, account_id, description } = configData;

      const [result] = await db.pool.execute(
        `
        INSERT INTO tax_account_config (
          config_key, config_name, account_id, description
        ) VALUES (?, ?, ?, ?)
      `,
        [config_key, config_name, account_id, description]
      );

      logger.info('税务科目配置创建成功', { configId: result.insertId, config_key });
      return result.insertId;
    } catch (error) {
      logger.error('创建税务科目配置失败:', error);
      throw error;
    }
  },

  /**
   * 更新税务科目配置
   * @param {number} id - 配置ID
   * @param {Object} configData - 配置数据
   * @returns {Promise<boolean>} 是否成功
   */
  updateTaxAccountConfig: async (id, configData) => {
    try {
      const { config_name, account_id, description } = configData;

      const [result] = await db.pool.execute(
        `
        UPDATE tax_account_config
        SET config_name = ?, account_id = ?, description = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `,
        [config_name, account_id, description, id]
      );

      logger.info('税务科目配置更新成功', { id });
      return result.affectedRows > 0;
    } catch (error) {
      logger.error('更新税务科目配置失败:', error);
      throw error;
    }
  },

  /**
   * 删除税务科目配置
   * @param {number} id - 配置ID
   * @returns {Promise<boolean>} 是否成功
   */
  deleteTaxAccountConfig: async (id) => {
    try {
      const [result] = await db.pool.execute('DELETE FROM tax_account_config WHERE id = ?', [id]);

      logger.info('税务科目配置删除成功', { id });
      return result.affectedRows > 0;
    } catch (error) {
      logger.error('删除税务科目配置失败:', error);
      throw error;
    }
  },
  /**
   * 关联税务发票与 AP/AR 单据
   * @param {number} taxInvoiceId - 税务发票ID
   * @param {string} documentType - 单据类型：'ap_invoice' 或 'ar_invoice'
   * @param {number} documentId - AP/AR 发票ID
   * @returns {Promise<boolean>}
   */
  linkToDocument: async (taxInvoiceId, documentType, documentId, connection = null) => {
    return withLockedTaxInvoice(taxInvoiceId, connection, async (conn, existing) => {
      // 校验单据类型
      if (!['ap_invoice', 'ar_invoice'].includes(documentType)) {
        throw new Error('无效的单据类型，仅支持 ap_invoice 或 ar_invoice');
      }

      // 校验目标单据是否存在
      const table = documentType === 'ap_invoice' ? 'ap_invoices' : 'ar_invoices';
      const partner = documentType === 'ap_invoice' ? 'supplier_id' : 'customer_id';
      const expectedType = documentType === 'ap_invoice' ? '进项' : '销项';
      const [docs] = await conn.execute(
        `SELECT id, ${partner}, source_type, source_id FROM ${table} WHERE id = ?`,
        [documentId]
      );
      if (docs.length === 0) {
        throw new Error('关联的单据不存在');
      }
      if (
        existing.invoice_type !== expectedType ||
        !existing[partner] ||
        Number(existing[partner]) !== Number(docs[0][partner])
      ) {
        throw validationError('税票与关联单据的类型和往来单位必须一致');
      }

      // 源业务单据身份不可变：已绑定采购入库/销售出库时禁止改写，
      // 避免幂等键失效导致重复生成税票。AR/AP 关联仅追加备注。
      if (SOURCE_DOC_TYPES.has(existing.related_document_type)) {
        const aliases = taxRelatedDocumentTypeMatchList(existing.related_document_type);
        const sourceType =
          docs[0].source_type === 'inbound' ? 'purchase_receipt' : docs[0].source_type;
        let sameSource =
          aliases.includes(sourceType) &&
          Number(docs[0].source_id) === Number(existing.related_document_id);
        if (
          sourceType === 'sales_order' &&
          aliases.includes(TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND)
        ) {
          const [outbounds] = await conn.execute(
            'SELECT order_id FROM sales_outbound WHERE id = ?',
            [existing.related_document_id]
          );
          sameSource =
            Boolean(outbounds[0]) && Number(outbounds[0].order_id) === Number(docs[0].source_id);
        }
        if (!sameSource) {
          throw validationError('关联发票必须来自税票的同一业务单据');
        }
        const note = `\n[linked_${documentType}=${documentId}]`;
        if (!(existing.remark || '').includes(note.trim())) {
          await conn.execute(
            `UPDATE tax_invoices
             SET remark = CONCAT(COALESCE(remark, ''), ?)
             WHERE id = ?`,
            [note, taxInvoiceId]
          );
        }
        logger.info('税务发票保留源业务单据关联，仅记录 AR/AP 链接', {
          taxInvoiceId,
          sourceType: existing.related_document_type,
          sourceId: existing.related_document_id,
          documentType,
          documentId,
        });
        return true;
      }

      const [result] = await conn.execute(
        'UPDATE tax_invoices SET related_document_type = ?, related_document_id = ? WHERE id = ?',
        [documentType, documentId, taxInvoiceId]
      );

      logger.info('税务发票关联成功', { taxInvoiceId, documentType, documentId });
      return result.affectedRows > 0;
    });
  },

  /**
   * 获取可关联单据的编号和金额摘要。
   */
  getDocumentSummary: async (documentType, documentId) => {
    if (!['ap_invoice', 'ar_invoice'].includes(documentType)) {
      throw new Error('无效的单据类型，仅支持 ap_invoice 或 ar_invoice');
    }

    const sql =
      documentType === 'ap_invoice'
        ? `SELECT ai.id, ai.invoice_number AS document_number, ai.total_amount, ai.status,
                s.name AS party_name
         FROM ap_invoices ai
         LEFT JOIN suppliers s ON ai.supplier_id = s.id
         WHERE ai.id = ?`
        : `SELECT ai.id, ai.invoice_number AS document_number, ai.total_amount, ai.status,
                c.name AS party_name
         FROM ar_invoices ai
         LEFT JOIN customers c ON ai.customer_id = c.id
         WHERE ai.id = ?`;

    const [docs] = await db.pool.execute(sql, [documentId]);
    return docs[0] || null;
  },

  /**
   * 取消税务发票的单据关联
   * @param {number} taxInvoiceId
   * @returns {Promise<boolean>}
   */
  unlinkDocument: async (taxInvoiceId, connection = null) => {
    return withLockedTaxInvoice(taxInvoiceId, connection, async (conn, existing) => {
      if (SOURCE_DOC_TYPES.has(existing.related_document_type)) {
        throw validationError('自动生成税票的源业务单据关联不能解除');
      }
      const [result] = await conn.execute(
        'UPDATE tax_invoices SET related_document_type = NULL, related_document_id = NULL WHERE id = ?',
        [taxInvoiceId]
      );
      logger.info('税务发票关联已取消', { taxInvoiceId });
      return result.affectedRows > 0;
    });
  },

  /**
   * 获取可关联的 AP/AR 单据列表
   * @param {string} type - 'ap' 或 'ar'
   * @param {string} keyword - 搜索关键词（发票号或供应商/客户名）
   * @returns {Promise<Array>}
   */
  getAvailableDocuments: async (type, keyword = '') => {
    try {
      let query;
      const params = [];

      if (type === 'ap') {
        query = `
          SELECT ai.id, ai.invoice_number, s.name AS supplier_name, ai.total_amount, ai.status, ai.invoice_date
          FROM ap_invoices ai
          LEFT JOIN suppliers s ON ai.supplier_id = s.id
          WHERE 1=1
        `;
        if (keyword) {
          query += ' AND (ai.invoice_number LIKE ? OR s.name LIKE ?)';
          params.push(`%${keyword}%`, `%${keyword}%`);
        }
      } else {
        query = `
          SELECT ai.id, ai.invoice_number, c.name AS customer_name, ai.total_amount, ai.status, ai.invoice_date
          FROM ar_invoices ai
          LEFT JOIN customers c ON ai.customer_id = c.id
          WHERE 1=1
        `;
        if (keyword) {
          query += ' AND (ai.invoice_number LIKE ? OR c.name LIKE ?)';
          params.push(`%${keyword}%`, `%${keyword}%`);
        }
      }

      query += ' ORDER BY ai.invoice_date DESC LIMIT 50';

      const [docs] = await db.pool.execute(query, params);
      return docs;
    } catch (error) {
      logger.error('获取可关联单据失败:', error);
      throw error;
    }
  },
};

module.exports = taxModel;
