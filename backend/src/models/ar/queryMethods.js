const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { currentDateString, toLocalDateString } = require('../../utils/dateUtils');
const { toInvoiceSettlementHistoryApi } = require('../../utils/finance/invoiceFieldMap');
const { groupPartyCurrencySummaries } = require('../../services/finance/partyCurrencySummary');

const methods = {
  /**
   * 获取客户应收账款汇总
   */
  getCustomerReceivables: async (customerId = null) => {
    let connection;
    try {
      let query = `
        SELECT
          c.id AS customer_id,
          c.name as customer_name,
          COUNT(a.id) AS invoice_count,
          SUM(a.total_amount) AS total_amount,
          SUM(a.paid_amount) AS paid_amount,
          SUM(a.balance_amount) AS balance_amount
        FROM customers c
        LEFT JOIN ar_invoices a ON c.id = a.customer_id AND a.status != '已取消'
      `;

      const params = [];

      if (customerId) {
        query += ' WHERE c.id = ?';
        params.push(customerId);
      }

      query += ' GROUP BY c.id, c.name ORDER BY balance_amount DESC LIMIT 100';

      connection = await db.getConnection();
      const [results] = await connection.execute(query, params);
      return results;
    } catch (error) {
      logger.error('获取客户应收账款汇总失败:', error);
      throw error;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 获取应收账款账龄分析
   */
  getReceivablesAging: async (customerId = null, asOfDate = null) => {
    let connection;
    try {
      // 如果没有指定日期，使用当前日期
      const currentDate = toLocalDateString(asOfDate || currentDateString());

      let query = `
        SELECT
          c.id AS customer_id,
          c.name as customer_name,
          SUM(CASE WHEN DATEDIFF(?, a.due_date) <= 0 THEN a.balance_amount ELSE 0 END) AS current_amount,
          SUM(CASE WHEN DATEDIFF(?, a.due_date) BETWEEN 1 AND 30 THEN a.balance_amount ELSE 0 END) AS '1_30_days',
          SUM(CASE WHEN DATEDIFF(?, a.due_date) BETWEEN 31 AND 60 THEN a.balance_amount ELSE 0 END) AS '31_60_days',
          SUM(CASE WHEN DATEDIFF(?, a.due_date) BETWEEN 61 AND 90 THEN a.balance_amount ELSE 0 END) AS '61_90_days',
          SUM(CASE WHEN DATEDIFF(?, a.due_date) > 90 THEN a.balance_amount ELSE 0 END) AS 'over_90_days',
          SUM(a.balance_amount) AS total_amount
        FROM customers c
        LEFT JOIN ar_invoices a ON c.id = a.customer_id AND a.status != '已付款' AND a.status != '已取消'
      `;

      const params = [currentDate, currentDate, currentDate, currentDate, currentDate];

      if (customerId) {
        query += ' WHERE c.id = ?';
        params.push(customerId);
      }

      query +=
        ' GROUP BY c.id, c.name HAVING total_amount > 0 ORDER BY total_amount DESC LIMIT 100';

      connection = await db.getConnection();
      const [results] = await connection.execute(query, params);
      return results;
    } catch (error) {
      logger.error('获取应收账款账龄分析失败:', error);
      throw error;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 获取发票的支付记录
   */
  getInvoicePayments: async (invoiceId) => {
    let connection = null;

    try {
      // 尝试获取连接
      try {
        connection = await db.getConnection();
      } catch (connError) {
        logger.error('获取数据库连接失败:', connError);
        throw connError;
      }

      // 执行查询
      let payments = [];
      try {
        const [paymentResults] = await connection.execute(
          `SELECT rp.id, rp.receipt_id, rp.invoice_id, rp.amount, rp.discount_amount,
                  r.receipt_number, DATE_FORMAT(r.receipt_date, '%Y-%m-%d') as payment_date,
                  r.payment_method, r.reference_number,
                  rp.base_settlement_amount, r.currency_code, r.exchange_rate, r.base_amount,
                  r.status, r.voided_by, r.void_reason, r.notes,
                  DATE_FORMAT(r.voided_at, '%Y-%m-%d %H:%i:%s') AS voided_at,
                  DATE_FORMAT(r.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
                  COALESCE(u.real_name, u.username) AS voided_by_name
           FROM ar_receipt_items rp
           LEFT JOIN ar_receipts r ON rp.receipt_id = r.id
           LEFT JOIN users u ON u.id = r.voided_by
           WHERE rp.invoice_id = ?
           ORDER BY r.receipt_date DESC, r.id DESC, rp.id DESC`,
          [invoiceId]
        );

        payments = (paymentResults || []).map((row) => toInvoiceSettlementHistoryApi(row, 'ar'));
      } catch (queryError) {
        logger.error('查询发票支付记录失败:', queryError);
        throw queryError;
      }

      return payments;
    } catch (error) {
      logger.error('获取发票支付记录失败:', error);
      throw error;
    } finally {
      if (connection) {
        try {
          connection.release();
        } catch (releaseError) {
          logger.error('在finally中释放数据库连接失败:', releaseError);
        }
      }
    }
  },

  /**
   * 获取发票明细项
   */
  getInvoiceItems: async (invoiceId) => {
    let connection = null;

    try {
      // 尝试获取连接
      try {
        connection = await db.getConnection();
      } catch (connError) {
        logger.error('获取数据库连接失败:', connError);
        throw connError;
      }

      // 执行查询
      let items = [];
      try {
        const [itemResults] = await connection.execute(
          `SELECT i.id, i.invoice_id, i.product_id, i.product_id as productId,
                  m.code as product_code, m.code as productCode,
                  m.name as product_name, m.name as productName,
                  m.code as material_code, m.name as material_name,
                  m.specs as specification, m.specs as specs,
                  i.description, i.quantity, i.unit_price, i.unit_price as unitPrice, i.amount
           FROM ar_invoice_items i
           LEFT JOIN materials m ON i.product_id = m.id
           WHERE i.invoice_id = ?
           ORDER BY i.id`,
          [invoiceId]
        );

        items = itemResults || [];
      } catch (queryError) {
        logger.error('查询发票明细项失败:', queryError);
        throw queryError;
      }

      return items;
    } catch (error) {
      logger.error('获取发票明细项失败:', error);
      throw error;
    } finally {
      if (connection) {
        try {
          connection.release();
        } catch (releaseError) {
          logger.error('在finally中释放数据库连接失败:', releaseError);
        }
      }
    }
  },

  /**
   * 获取逾期的应收发票
   * @param {string} asOfDate - 检查日期，格式YYYY-MM-DD
   * @returns {Promise<Array>} 逾期发票列表
   */
  getOverdueInvoices: async (asOfDate) => {
    let connection = null;
    try {
      connection = await db.getConnection();
      const [invoices] = await connection.execute(
        `SELECT a.id, a.invoice_number, a.customer_id, c.name as customer_name,
                DATE_FORMAT(a.invoice_date, '%Y-%m-%d') as invoice_date,
                DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_date,
                a.total_amount, a.paid_amount, a.balance_amount, a.status
         FROM ar_invoices a
         LEFT JOIN customers c ON a.customer_id = c.id
         WHERE a.due_date < ?
           AND a.balance_amount > 0
           AND a.status NOT IN ('已付款', '已取消', 'void')
         ORDER BY a.due_date ASC
         LIMIT 100`,
        [asOfDate]
      );

      return invoices || [];
    } catch (error) {
      logger.error('获取逾期应收发票失败:', error);
      throw error;
    } finally {
      if (connection) {
        try {
          connection.release();
        } catch (e) {
          logger.error('释放连接失败:', e);
        }
      }
    }
  },

  /**
   * 获取客户应收款汇总（含联系人信息和余额筛选）
   * @param {Object} filters - 筛选条件
   * @param {string} [filters.customerName] - 客户名称（模糊匹配）
   * @param {string} [filters.status] - 发票状态
   * @returns {Promise<Array>} 客户应收款汇总列表
   */
  getCustomerReceivablesSummary: async (filters = {}) => {
    const { customerName, status } = filters;
    let whereClause = '';
    const params = [];

    if (customerName) {
      whereClause += ' AND c.name LIKE ?';
      params.push(`%${customerName}%`);
    }

    if (status) {
      whereClause += ' AND i.status = ?';
      params.push(status);
    }

    const [receivables] = await db.pool.execute(
      `SELECT
        c.id AS customerId,
        c.name AS customerName,
        c.contact_person AS contactPerson,
        c.contact_phone AS contactPhone,
        UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) AS currencyCode,
        COUNT(i.id) AS invoiceCount,
        COALESCE(SUM(i.total_amount), 0) AS totalAmount,
        COALESCE(SUM(i.paid_amount), 0) AS paidAmount,
        COALESCE(SUM(i.balance_amount), 0) AS balance,
        MAX(i.invoice_date) AS lastInvoiceDate
      FROM customers c
      LEFT JOIN ar_invoices i ON c.id = i.customer_id
        AND i.status NOT IN ('已付款', '已取消', '草稿', 'void')
      WHERE CAST(c.status AS CHAR) IN ('1','active') ${whereClause}
      GROUP BY c.id, c.name, c.contact_person, c.contact_phone, currencyCode`,
      params
    );

    return groupPartyCurrencySummaries(receivables, 'customer');
  },

  /**
   * 应收结算看板：数量 + 金额汇总 + 未结清明细
   * settlementKey: all | unpaid | partial | paid | overdue | open
   */
  getSettlementDashboard: async (filters = {}) => {
    const { startDate, endDate, customerName, settlementKey = 'open', limit = 50 } = filters;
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
    if (customerName) {
      where.push('c.name LIKE ?');
      params.push(`%${customerName}%`);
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
       FROM ar_invoices a
       LEFT JOIN customers c ON a.customer_id = c.id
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
    // all: 无额外条件

    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const [details] = await db.pool.execute(
      `SELECT
         a.id,
         a.invoice_number,
         a.customer_id,
         c.name AS customer_name,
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
       FROM ar_invoices a
       LEFT JOIN customers c ON a.customer_id = c.id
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
      side: 'ar',
      asOf: currentDateString(),
      settlementKey: key,
      summary,
      details: details.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoice_number,
        partyId: row.customer_id,
        partyName: row.customer_name,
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
