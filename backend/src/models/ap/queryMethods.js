const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { currentDateString, toLocalDateString } = require('../../utils/dateUtils');
const { toInvoiceSettlementHistoryApi } = require('../../utils/finance/invoiceFieldMap');
const { groupPartyCurrencySummaries } = require('../../services/finance/partyCurrencySummary');

const methods = {
  /**
   * 获取供应商应付账款汇总
   */
  getSupplierPayables: async (supplierId = null) => {
    try {
      let query = `
        SELECT
          s.id AS supplier_id,
          s.supplier_name,
          COUNT(a.id) AS invoice_count,
          SUM(a.total_amount) AS total_amount,
          SUM(a.paid_amount) AS paid_amount,
          SUM(a.balance_amount) AS balance_amount
        FROM suppliers s
        LEFT JOIN ap_invoices a ON s.id = a.supplier_id AND a.status != '已取消'
      `;

      const params = [];

      if (supplierId) {
        query += ' WHERE s.id = ?';
        params.push(supplierId);
      }

      query += ' GROUP BY s.id, s.supplier_name ORDER BY balance_amount DESC';

      const [results] = await db.pool.execute(query, params);
      return results;
    } catch (error) {
      logger.error('获取供应商应付账款汇总失败:', error);
      throw error;
    }
  },

  /**
   * 获取应付账款账龄分析
   */
  getPayablesAging: async (supplierId = null, asOfDate = null) => {
    try {
      // 如果没有指定日期，使用当前日期
      const currentDate = toLocalDateString(asOfDate || currentDateString());

      let query = `
        SELECT
          s.id AS supplier_id,
          s.supplier_name,
          SUM(CASE WHEN DATEDIFF(?, a.due_date) <= 0 THEN a.balance_amount ELSE 0 END) AS current_amount,
          SUM(CASE WHEN DATEDIFF(?, a.due_date) BETWEEN 1 AND 30 THEN a.balance_amount ELSE 0 END) AS '1_30_days',
          SUM(CASE WHEN DATEDIFF(?, a.due_date) BETWEEN 31 AND 60 THEN a.balance_amount ELSE 0 END) AS '31_60_days',
          SUM(CASE WHEN DATEDIFF(?, a.due_date) BETWEEN 61 AND 90 THEN a.balance_amount ELSE 0 END) AS '61_90_days',
          SUM(CASE WHEN DATEDIFF(?, a.due_date) > 90 THEN a.balance_amount ELSE 0 END) AS 'over_90_days',
          SUM(a.balance_amount) AS total_amount
        FROM suppliers s
        LEFT JOIN ap_invoices a ON s.id = a.supplier_id AND a.status != '已付款' AND a.status != '已取消'
      `;

      const params = [currentDate, currentDate, currentDate, currentDate, currentDate];

      if (supplierId) {
        query += ' WHERE s.id = ?';
        params.push(supplierId);
      }

      query += ' GROUP BY s.id, s.supplier_name HAVING total_amount > 0 ORDER BY total_amount DESC';

      const [results] = await db.pool.execute(query, params);
      return results;
    } catch (error) {
      logger.error('获取应付账款账龄分析失败:', error);
      throw error;
    }
  },

  /**
   * 获取未付清的应付账款发票列表
   */
  getUnpaidInvoices: async () => {
    // 查询可付款的未付清发票（草稿必须先确认，不能直接付款）
    const [invoices] = await db.pool.execute(
      `SELECT a.id, a.invoice_number as invoiceNumber,
              a.supplier_id as supplierId, s.name as supplierName,
              DATE_FORMAT(a.invoice_date, '%Y-%m-%d') as invoiceDate,
              DATE_FORMAT(a.due_date, '%Y-%m-%d') as dueDate,
              ROUND(a.total_amount, 2) as amount,
              ROUND(a.paid_amount, 2) as paidAmount,
              ROUND(a.balance_amount, 2) as balance,
              a.currency_code AS currencyCode, a.exchange_rate AS exchangeRate, a.status
       FROM ap_invoices a
       LEFT JOIN suppliers s ON a.supplier_id = s.id
       WHERE a.status IN ('已确认', '部分付款', '已逾期')
       AND a.balance_amount > 0
       ORDER BY a.due_date ASC, a.id ASC`
    );

    // 转换金额为数字类型
    const formattedInvoices = invoices.map((invoice) => ({
      ...invoice,
      amount: parseFloat(invoice.amount),
      paidAmount: parseFloat(invoice.paidAmount),
      balance: parseFloat(invoice.balance),
    }));

    return formattedInvoices;
  },

  /**
   * 获取发票关联的付款记录
   */
  getInvoicePayments: async (invoiceId) => {
    // 通过付款项表查询与发票关联的所有付款记录
    const [payments] = await db.pool.execute(
      `SELECT p.id, pi.id AS itemId, pi.invoice_id AS invoiceId, p.payment_number as paymentNumber,
              DATE_FORMAT(p.payment_date, '%Y-%m-%d') as paymentDate,
              p.payment_method as paymentMethod,
              pi.amount, pi.discount_amount as discountAmount,
              pi.base_settlement_amount AS baseSettlementAmount,
              p.currency_code AS currencyCode, p.exchange_rate AS exchangeRate, p.base_amount AS baseAmount,
              p.notes, p.reference_number AS referenceNumber, p.status,
              p.voided_by AS voidedBy, p.void_reason AS voidReason,
              DATE_FORMAT(p.voided_at, '%Y-%m-%d %H:%i:%s') AS voidedAt,
              COALESCE(u.real_name, u.username) AS voidedByName,
              DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i:%s') as createdAt
       FROM ap_payment_items pi
       JOIN ap_payments p ON pi.payment_id = p.id
       LEFT JOIN users u ON u.id = p.voided_by
       WHERE pi.invoice_id = ?
       ORDER BY p.payment_date DESC, p.id DESC, pi.id DESC`,
      [invoiceId]
    );

    // 转换金额为数字类型
    const formattedPayments = payments.map((row) => {
      const payment = toInvoiceSettlementHistoryApi(row, 'ap');
      return {
        ...payment,
        paymentMethodDisplay: (() => {
          const methodMap = {
            现金: '现金',
            银行转账: '银行转账',
            支票: '支票',
            信用卡: '信用卡',
            微信: '微信',
            支付宝: '支付宝',
          };
          return methodMap[payment.paymentMethod] || payment.paymentMethod;
        })(),
      };
    });

    return formattedPayments;
  },

  /**
   * 获取逾期的应付发票
   * @param {string} asOfDate - 检查日期，格式YYYY-MM-DD
   * @returns {Promise<Array>} 逾期发票列表
   */
  getOverdueInvoices: async (asOfDate) => {
    try {
      const [invoices] = await db.pool.execute(
        `SELECT a.id, a.invoice_number, a.supplier_id, s.name as supplier_name,
                DATE_FORMAT(a.invoice_date, '%Y-%m-%d') as invoice_date,
                DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_date,
                a.total_amount, a.paid_amount, a.balance_amount, a.status
         FROM ap_invoices a
         LEFT JOIN suppliers s ON a.supplier_id = s.id
         WHERE a.due_date < ?
           AND a.balance_amount > 0
           AND a.status NOT IN ('已付款', '已取消', 'void')
         ORDER BY a.due_date ASC
         LIMIT 100`,
        [asOfDate]
      );

      return invoices || [];
    } catch (error) {
      logger.error('获取逾期应付发票失败:', error);
      throw error;
    }
  },

  /**
   * 获取供应商应付款汇总（含联系人信息和余额筛选）
   * @param {Object} filters - 筛选条件
   * @param {string} [filters.supplierName] - 供应商名称（模糊匹配）
   * @param {string} [filters.status] - 发票状态
   * @returns {Promise<Array>} 供应商应付款汇总列表
   */
  getSupplierPayablesSummary: async (filters = {}) => {
    const { supplierName, status } = filters;
    let whereClause = '';
    const params = [];

    if (supplierName) {
      whereClause += ' AND s.name LIKE ?';
      params.push(`%${supplierName}%`);
    }

    if (status) {
      whereClause += ' AND i.status = ?';
      params.push(status);
    }

    const [payables] = await db.pool.execute(
      `SELECT
        s.id AS supplierId,
        s.name AS supplierName,
        s.contact_person AS contactPerson,
        s.contact_phone AS contactPhone,
        UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currencyCode,
        COUNT(i.id) AS invoiceCount,
        COALESCE(SUM(i.total_amount), 0) AS totalAmount,
        COALESCE(SUM(i.paid_amount), 0) AS paidAmount,
        COALESCE(SUM(i.balance_amount), 0) AS balance,
        MAX(i.invoice_date) AS lastInvoiceDate
      FROM suppliers s
      LEFT JOIN ap_invoices i ON s.id = i.supplier_id
        AND i.status IN ('已确认', '部分付款')
      WHERE s.status = 1 ${whereClause}
      GROUP BY s.id, s.name, s.contact_person, s.contact_phone, currencyCode`,
      params
    );

    return groupPartyCurrencySummaries(payables, 'supplier');
  },

  /**
   * 应付结算看板：数量 + 金额汇总 + 未结清明细
   * settlementKey: all | unpaid | partial | paid | overdue | open
   */
  getSettlementDashboard: async (filters = {}) => {
    const { startDate, endDate, supplierName, settlementKey = 'open', limit = 50 } = filters;
    const where = ["a.status NOT IN ('草稿', '已取消', 'cancelled', 'void', '作废')"];
    const params = [];

    if (startDate) {
      where.push('a.invoice_date >= ?');
      params.push(startDate);
    }
    if (endDate) {
      where.push('a.invoice_date <= ?');
      params.push(endDate);
    }
    if (supplierName) {
      where.push('s.name LIKE ?');
      params.push(`%${supplierName}%`);
    }

    const whereSql = where.join(' AND ');

    const [summaryRows] = await db.pool.execute(
      `SELECT
         COUNT(*) AS total_count,
         COALESCE(SUM(a.total_amount), 0) AS total_amount,
         COALESCE(SUM(a.paid_amount), 0) AS paid_amount,
         COALESCE(SUM(a.balance_amount), 0) AS balance_amount,
         SUM(CASE WHEN a.status = '已付款' OR COALESCE(a.balance_amount, 0) <= 0.005 THEN 1 ELSE 0 END) AS paid_count,
         COALESCE(SUM(CASE WHEN a.status = '已付款' OR COALESCE(a.balance_amount, 0) <= 0.005 THEN a.total_amount ELSE 0 END), 0) AS paid_total_amount,
         SUM(CASE
               WHEN a.status = '部分付款'
                 OR (COALESCE(a.paid_amount, 0) > 0.005 AND COALESCE(a.balance_amount, 0) > 0.005)
             THEN 1 ELSE 0 END) AS partial_count,
         COALESCE(SUM(CASE
               WHEN a.status = '部分付款'
                 OR (COALESCE(a.paid_amount, 0) > 0.005 AND COALESCE(a.balance_amount, 0) > 0.005)
             THEN a.balance_amount ELSE 0 END), 0) AS partial_balance,
         SUM(CASE
               WHEN a.status IN ('已确认', '已逾期')
                AND COALESCE(a.paid_amount, 0) <= 0.005
                AND COALESCE(a.balance_amount, 0) > 0.005
             THEN 1 ELSE 0 END) AS unpaid_count,
         COALESCE(SUM(CASE
               WHEN a.status IN ('已确认', '已逾期')
                AND COALESCE(a.paid_amount, 0) <= 0.005
                AND COALESCE(a.balance_amount, 0) > 0.005
             THEN a.balance_amount ELSE 0 END), 0) AS unpaid_balance,
         SUM(CASE
               WHEN a.status = '已逾期'
                AND COALESCE(a.balance_amount, 0) > 0.005
             THEN 1
               WHEN COALESCE(a.balance_amount, 0) > 0.005
                AND a.due_date IS NOT NULL
                AND a.due_date < CURDATE()
                AND a.status NOT IN ('已付款')
             THEN 1 ELSE 0 END) AS overdue_count,
         COALESCE(SUM(CASE
               WHEN a.status = '已逾期'
                AND COALESCE(a.balance_amount, 0) > 0.005
             THEN a.balance_amount
               WHEN COALESCE(a.balance_amount, 0) > 0.005
                AND a.due_date IS NOT NULL
                AND a.due_date < CURDATE()
                AND a.status NOT IN ('已付款')
             THEN a.balance_amount ELSE 0 END), 0) AS overdue_balance,
         SUM(CASE WHEN COALESCE(a.balance_amount, 0) > 0.005 THEN 1 ELSE 0 END) AS open_count,
         COALESCE(SUM(CASE WHEN COALESCE(a.balance_amount, 0) > 0.005 THEN a.balance_amount ELSE 0 END), 0) AS open_balance
       FROM ap_invoices a
       LEFT JOIN suppliers s ON a.supplier_id = s.id
       WHERE ${whereSql}`,
      params
    );

    const s = summaryRows[0] || {};
    const summary = {
      totalCount: Number(s.total_count || 0),
      totalAmount: Number(s.total_amount || 0),
      paidAmount: Number(s.paid_amount || 0),
      balanceAmount: Number(s.balance_amount || 0),
      paidCount: Number(s.paid_count || 0),
      paidTotalAmount: Number(s.paid_total_amount || 0),
      partialCount: Number(s.partial_count || 0),
      partialBalance: Number(s.partial_balance || 0),
      unpaidCount: Number(s.unpaid_count || 0),
      unpaidBalance: Number(s.unpaid_balance || 0),
      overdueCount: Number(s.overdue_count || 0),
      overdueBalance: Number(s.overdue_balance || 0),
      openCount: Number(s.open_count || 0),
      openBalance: Number(s.open_balance || 0),
    };

    const detailWhere = [...where];
    const detailParams = [...params];
    const key = String(settlementKey || 'open').toLowerCase();

    if (key === 'paid') {
      detailWhere.push("(a.status = '已付款' OR COALESCE(a.balance_amount, 0) <= 0.005)");
    } else if (key === 'partial') {
      detailWhere.push(`(
        a.status = '部分付款'
        OR (COALESCE(a.paid_amount, 0) > 0.005 AND COALESCE(a.balance_amount, 0) > 0.005)
      )`);
    } else if (key === 'unpaid') {
      detailWhere.push(`(
        a.status IN ('已确认', '已逾期')
        AND COALESCE(a.paid_amount, 0) <= 0.005
        AND COALESCE(a.balance_amount, 0) > 0.005
      )`);
    } else if (key === 'overdue') {
      detailWhere.push(`(
        (a.status = '已逾期' AND COALESCE(a.balance_amount, 0) > 0.005)
        OR (
          COALESCE(a.balance_amount, 0) > 0.005
          AND a.due_date IS NOT NULL
          AND a.due_date < CURDATE()
          AND a.status NOT IN ('已付款')
        )
      )`);
    } else if (key === 'open') {
      detailWhere.push('COALESCE(a.balance_amount, 0) > 0.005');
    }

    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const [details] = await db.pool.execute(
      `SELECT
         a.id,
         a.invoice_number,
         a.supplier_invoice_number,
         a.supplier_id,
         s.name AS supplier_name,
         a.invoice_date,
         a.due_date,
         a.total_amount,
         a.paid_amount,
         a.balance_amount,
         a.status,
         a.source_type,
         a.source_id,
         CASE
           WHEN a.status = '已付款' OR COALESCE(a.balance_amount, 0) <= 0.005 THEN 'paid'
           WHEN a.status = '已逾期'
             OR (COALESCE(a.balance_amount, 0) > 0.005 AND a.due_date IS NOT NULL AND a.due_date < CURDATE())
             THEN 'overdue'
           WHEN a.status = '部分付款'
             OR (COALESCE(a.paid_amount, 0) > 0.005 AND COALESCE(a.balance_amount, 0) > 0.005)
             THEN 'partial'
           ELSE 'unpaid'
         END AS settlement_bucket,
         CASE
           WHEN a.due_date IS NULL THEN NULL
           ELSE DATEDIFF(CURDATE(), a.due_date)
         END AS overdue_days
       FROM ap_invoices a
       LEFT JOIN suppliers s ON a.supplier_id = s.id
       WHERE ${detailWhere.join(' AND ')}
       ORDER BY
         CASE
           WHEN a.status = '已逾期' OR (COALESCE(a.balance_amount,0) > 0.005 AND a.due_date < CURDATE()) THEN 0
           WHEN COALESCE(a.balance_amount,0) > 0.005 THEN 1
           ELSE 2
         END,
         a.due_date ASC,
         a.id DESC
       LIMIT ${limitNum}`,
      detailParams
    );

    return {
      side: 'ap',
      asOf: currentDateString(),
      settlementKey: key,
      summary,
      details: details.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoice_number,
        supplierInvoiceNumber: row.supplier_invoice_number || null,
        partyId: row.supplier_id,
        partyName: row.supplier_name,
        invoiceDate: row.invoice_date,
        dueDate: row.due_date,
        totalAmount: Number(row.total_amount || 0),
        paidAmount: Number(row.paid_amount || 0),
        balanceAmount: Number(row.balance_amount || 0),
        status: row.status,
        sourceType: row.source_type,
        sourceId: row.source_id,
        settlementBucket: row.settlement_bucket,
        overdueDays: row.overdue_days == null ? null : Number(row.overdue_days),
      })),
    };
  },
};

module.exports = methods;
