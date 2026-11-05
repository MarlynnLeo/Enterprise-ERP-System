/**
 * cash/Reports.js
 * @description 现金和银行报表统计模型
 * @date 2026-01-23
 * @version 1.0.0
 */

const { logger } = require('../../utils/logger');
const { appendTransactionTypeFilter } = require('./filters');
const db = require('../../config/db');
const { toLocalDateString } = require('../../utils/dateUtils');
const { getMonthRange } = require('../../utils/dateOnly');

class CashReportsModel {
  /**
   * 获取交易统计
   */
  static async getTransactionStatistics(filters = {}) {
    try {
      const params = [];
      let whereClause = " AND (t.status IS NULL OR t.status = 'approved')";

      // 构建WHERE子句
      if (filters.startDate && filters.endDate) {
        whereClause += ' AND t.transaction_date BETWEEN ? AND ?';
        params.push(filters.startDate, filters.endDate);
      } else if (filters.startDate) {
        whereClause += ' AND t.transaction_date >= ?';
        params.push(filters.startDate);
      } else if (filters.endDate) {
        whereClause += ' AND t.transaction_date <= ?';
        params.push(filters.endDate);
      }

      if (filters.accountId) {
        whereClause += ' AND t.bank_account_id = ?';
        params.push(filters.accountId);
      }

      const whereParts = { value: whereClause };
      appendTransactionTypeFilter(whereParts, params, 't', filters.transactionType);
      whereClause = whereParts.value;

      // 查询交易笔数
      const [countResult] = await db.pool.execute(
        `SELECT COUNT(*) as total_count
         FROM bank_transactions t
         WHERE 1=1 ${whereClause}`,
        params
      );

      // 查询收入、支出和净额 - 同时支持中文和英文类型
      const [amountResult] = await db.pool.execute(
        `SELECT
         SUM(CASE
           WHEN transaction_type IN ('存款', '转入', '利息', 'income', '收入', 'deposit', 'transfer_in', 'interest')
           THEN amount
           ELSE 0
         END) as total_income,

         SUM(CASE
           WHEN transaction_type IN ('取款', '转出', '费用', 'expense', '支出', 'withdrawal', 'transfer_out', 'fee')
           THEN amount
           ELSE 0
         END) as total_expense,

         SUM(CASE
           WHEN transaction_type IN ('存款', '转入', '利息', 'income', '收入', 'deposit', 'transfer_in', 'interest')
           THEN amount
           WHEN transaction_type IN ('取款', '转出', '费用', 'expense', '支出', 'withdrawal', 'transfer_out', 'fee')
           THEN -amount
           ELSE 0
         END) as net_amount
         FROM bank_transactions t
         WHERE 1=1 ${whereClause}`,
        params
      );

      // 查询按交易类型分组的统计
      const [typeStats] = await db.pool.execute(
        `SELECT
         transaction_type,
         COUNT(*) as transaction_count,
         SUM(amount) as total_amount,
         AVG(amount) as avg_amount,
         MIN(amount) as min_amount,
         MAX(amount) as max_amount
         FROM bank_transactions t
         WHERE 1=1 ${whereClause}
         GROUP BY transaction_type
         ORDER BY SUM(amount) DESC`,
        params
      );

      // 查询按日期分组的统计数据
      const [timeSeriesStats] = await db.pool.execute(
        `SELECT
         DATE(transaction_date) as date,
         transaction_type,
         COUNT(*) as transaction_count,
         SUM(amount) as total_amount
         FROM bank_transactions t
         WHERE 1=1 ${whereClause}
         GROUP BY DATE(transaction_date), transaction_type
         ORDER BY date`,
        params
      );

      // 确保数值不为null
      const totalCount = parseInt(countResult[0].total_count || 0);
      const totalIncome = parseFloat(amountResult[0].total_income || 0);
      const totalExpense = parseFloat(amountResult[0].total_expense || 0);
      const netAmount = parseFloat(amountResult[0].net_amount || 0);

      // 构建返回数据
      return {
        summary: {
          totalCount,
          totalIncome,
          totalExpense,
          netAmount,
        },
        byType: typeStats,
        timeSeries: timeSeriesStats,
      };
    } catch (error) {
      logger.error('获取交易统计失败:', error);
      throw error;
    }
  }

  /**
   * 获取银行账户统计信息
   */
  static async getBankAccountsStats() {
    try {
      // 获取所有银行账户的合计数据
      const [totalResult] = await db.pool.execute(`
        SELECT
          COUNT(*) as total_accounts,
          SUM(current_balance) as total_balance,
          COUNT(CASE WHEN is_active = 1 THEN 1 END) as active_accounts,
          COUNT(CASE WHEN is_active = 0 THEN 1 END) as inactive_accounts,
          (SELECT COUNT(DISTINCT currency_code) FROM bank_accounts) as total_currencies
        FROM bank_accounts
      `);

      // 计算本月的开始和结束日期
      const { start: firstDayOfMonth, end: lastDayOfMonth } = getMonthRange(
        toLocalDateString().slice(0, 7)
      );

      // 获取本月的收入和支出统计
      const [monthlyStats] = await db.pool.execute(
        `
        SELECT
          SUM(CASE
            WHEN transaction_type IN ('存款', '转入', '利息', '收入', 'income', 'deposit', 'transfer_in', 'interest') THEN amount
            ELSE 0
          END) as total_in_month,
          SUM(CASE
            WHEN transaction_type IN ('取款', '转出', '费用', '支出', 'expense', 'withdrawal', 'transfer_out', 'fee') THEN amount
            ELSE 0
          END) as total_out_month
        FROM bank_transactions
        WHERE transaction_date BETWEEN ? AND ?
          AND (status IS NULL OR status = 'approved')
      `,
        [firstDayOfMonth, lastDayOfMonth]
      );

      // 按货币类型统计余额
      const [currencyStats] = await db.pool.execute(`
        SELECT
          currency_code,
          COUNT(*) as account_count,
          SUM(current_balance) as total_balance
        FROM bank_accounts
        GROUP BY currency_code
        ORDER BY SUM(current_balance) DESC
      `);

      // 按银行名称统计
      const [bankStats] = await db.pool.execute(`
        SELECT
          bank_name,
          COUNT(*) as account_count,
          SUM(current_balance) as total_balance
        FROM bank_accounts
        GROUP BY bank_name
        ORDER BY COUNT(*) DESC
      `);

      return {
        summary: {
          ...totalResult[0],
          total_in_last_month: parseFloat(monthlyStats[0].total_in_month || 0),
          total_out_last_month: parseFloat(monthlyStats[0].total_out_month || 0),
        },
        currency_stats: currencyStats,
        bank_stats: bankStats,
      };
    } catch (error) {
      logger.error('获取银行账户统计信息失败:', error);
      throw error;
    }
  }

  /**
   * 获取现金交易分类统计
   */
  static async getCashTransactionCategoryStats(filters = {}) {
    try {
      let whereClause = "WHERE (status IS NULL OR status = 'approved')";
      const params = [];

      if (filters.startDate) {
        whereClause += ' AND transaction_date >= ?';
        params.push(filters.startDate);
      }

      if (filters.endDate) {
        whereClause += ' AND transaction_date <= ?';
        params.push(filters.endDate);
      }

      const query = `
        SELECT
          category,
          transaction_type,
          COUNT(*) as count,
          SUM(amount) as total_amount
        FROM cash_transactions
        ${whereClause}
        GROUP BY category, transaction_type
        ORDER BY total_amount DESC
      `;

      const [rows] = await db.pool.execute(query, params);
      return rows;
    } catch (error) {
      logger.error('获取现金交易分类统计失败:', error);
      throw error;
    }
  }
}

module.exports = CashReportsModel;
