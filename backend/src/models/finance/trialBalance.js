/**
 * finance/trialBalance.js
 * @description 试算平衡表相关方法
 *              从 models/finance.js L1648-1782 提取
 * @date 2026-06-11
 */

const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { toLocalDateString } = require('../../utils/dateUtils');

async function findPrecedingSnapshotAnchor(executor, periodStartDate) {
  if (!periodStartDate || typeof executor?.execute !== 'function') {
    return null;
  }
  try {
    const [rows] = await executor.execute(
      `SELECT p.id, p.end_date
         FROM gl_periods p
        WHERE p.is_closed = 1
          AND p.end_date < ?
          AND EXISTS (SELECT 1 FROM gl_period_balances pb WHERE pb.period_id = p.id LIMIT 1)
        ORDER BY p.end_date DESC, p.id DESC
        LIMIT 1`,
      [periodStartDate]
    );
    const anchor = rows?.[0];
    if (!anchor?.id || !anchor?.end_date) return null;
    return {
      periodId: anchor.id,
      endDate: toLocalDateString(anchor.end_date),
    };
  } catch (err) {
    if (/no such table|no such column|Unknown column/i.test(String(err?.message || ''))) {
      return null;
    }
    throw err;
  }
}

function hasNonZeroTrialBalance(item) {
  return [
    item.opening_debit,
    item.opening_credit,
    item.opening_adjustment_debit,
    item.opening_adjustment_credit,
    item.total_debit,
    item.total_credit,
    item.debit_balance,
    item.credit_balance,
  ].some((value) => Math.abs(Number(value) || 0) > 0.001);
}

function buildTrialBalanceQuery({ snapshotAnchor, periodStartDate, periodEndDate }) {
  const params = [];

  if (snapshotAnchor && periodStartDate && periodEndDate) {
    const query = `
      SELECT
        a.id,
        a.account_code,
        a.account_name,
        a.account_type,
        a.is_debit,

        -- 期初净额 (借-贷)：前置快照余额 + 快照日后至本期间起新启用期初 + 快照日后至本期间前已过账凭证
        (COALESCE(pb.debit_balance, 0) - COALESCE(pb.credit_balance, 0))
          + CASE WHEN a.opening_balance_date > ? AND a.opening_balance_date <= ?
            THEN COALESCE(a.opening_debit, 0) - COALESCE(a.opening_credit, 0)
            ELSE 0 END
          + COALESCE(agg.pre_period_net, 0) as opening_net,

        -- 本期内启用的期初余额单列，不冒充期初余额或凭证发生额
        CASE WHEN a.opening_balance_date > ? AND a.opening_balance_date <= ?
          THEN COALESCE(a.opening_debit, 0) - COALESCE(a.opening_credit, 0)
          ELSE 0 END as opening_adjustment,

        -- 本期发生额（先按日期窗口在明细聚合，再与科目表关联）
        COALESCE(agg.period_debit, 0) as period_debit,
        COALESCE(agg.period_credit, 0) as period_credit

      FROM gl_accounts a
      LEFT JOIN gl_period_balances pb
        ON pb.account_id = a.id AND pb.period_id = ?
      LEFT JOIN (
        SELECT
          ei.account_id,
          SUM(CASE WHEN e.entry_date < ? THEN (ei.debit_amount - ei.credit_amount) ELSE 0 END) as pre_period_net,
          SUM(CASE WHEN e.entry_date >= ? THEN ei.debit_amount ELSE 0 END) as period_debit,
          SUM(CASE WHEN e.entry_date >= ? THEN ei.credit_amount ELSE 0 END) as period_credit
        FROM gl_entry_items ei
        INNER JOIN gl_entries e ON ei.entry_id = e.id
        WHERE e.is_posted = 1
          AND e.entry_date > ?
          AND e.entry_date <= ?
        GROUP BY ei.account_id
      ) agg ON agg.account_id = a.id
      WHERE a.is_active = 1
         OR COALESCE(a.opening_debit, 0) <> 0
         OR COALESCE(a.opening_credit, 0) <> 0
         OR pb.account_id IS NOT NULL
         OR agg.account_id IS NOT NULL
      ORDER BY a.account_code
    `;
    params.push(
      snapshotAnchor.endDate,
      periodStartDate,
      periodStartDate,
      periodEndDate,
      snapshotAnchor.periodId,
      periodStartDate,
      periodStartDate,
      periodStartDate,
      snapshotAnchor.endDate,
      periodEndDate
    );
    return { query, params };
  }

  const query = `
    SELECT
      a.id,
      a.account_code,
      a.account_name,
      a.account_type,
      a.is_debit,

      -- 期初净额 (借-贷)，包含科目期初余额和本期前已过账凭证
      CASE WHEN ${periodStartDate ? 'a.opening_balance_date IS NULL OR a.opening_balance_date <= ?' : '1=1'}
        THEN COALESCE(a.opening_debit, 0) - COALESCE(a.opening_credit, 0)
        ELSE 0 END + COALESCE(agg.pre_period_net, 0) as opening_net,

      -- 本期内启用的期初余额单列，不冒充期初余额或凭证发生额
      CASE WHEN ${periodStartDate && periodEndDate ? 'a.opening_balance_date > ? AND a.opening_balance_date <= ?' : '1=0'}
        THEN COALESCE(a.opening_debit, 0) - COALESCE(a.opening_credit, 0)
        ELSE 0 END as opening_adjustment,

      -- 本期发生额（先按时间上界在已过账凭证明细聚合，避免全表关联临时表排序）
      COALESCE(agg.period_debit, 0) as period_debit,
      COALESCE(agg.period_credit, 0) as period_credit

    FROM gl_accounts a
    LEFT JOIN (
      SELECT
        ei.account_id,
        SUM(CASE WHEN ${periodStartDate ? 'e.entry_date < ?' : '1=0'} THEN (ei.debit_amount - ei.credit_amount) ELSE 0 END) as pre_period_net,
        SUM(CASE WHEN ${periodStartDate && periodEndDate ? 'e.entry_date >= ? AND e.entry_date <= ?' : '1=1'} THEN ei.debit_amount ELSE 0 END) as period_debit,
        SUM(CASE WHEN ${periodStartDate && periodEndDate ? 'e.entry_date >= ? AND e.entry_date <= ?' : '1=1'} THEN ei.credit_amount ELSE 0 END) as period_credit
      FROM gl_entry_items ei
      INNER JOIN gl_entries e ON ei.entry_id = e.id
      WHERE e.is_posted = 1
        ${periodEndDate ? 'AND e.entry_date <= ?' : ''}
      GROUP BY ei.account_id
    ) agg ON agg.account_id = a.id
    WHERE a.is_active = 1
       OR COALESCE(a.opening_debit, 0) <> 0
       OR COALESCE(a.opening_credit, 0) <> 0
       OR agg.account_id IS NOT NULL
    ORDER BY a.account_code
  `;

  if (periodStartDate) {
    params.push(periodStartDate); // opening effective at the start
  }
  if (periodStartDate && periodEndDate) {
    params.push(periodStartDate, periodEndDate); // opening activated in this period
  }
  if (periodStartDate) {
    params.push(periodStartDate); // pre_period_net
  }
  if (periodStartDate && periodEndDate) {
    params.push(periodStartDate, periodEndDate); // period_debit
    params.push(periodStartDate, periodEndDate); // period_credit
  }
  if (periodEndDate) {
    params.push(periodEndDate); // entry_date upper bound in agg
  }

  return { query, params };
}

module.exports = {
  /**
   * 获取试算平衡表
   * @param {number} periodId - 会计期间ID（可选，不传则查询所有期间）
   * @returns {Object} 试算平衡表数据
   */
  getTrialBalance: async (periodId = null, connection = null, dateRange = null, options = {}) => {
    try {
      const executor = connection || db.pool;
      let periodStartDate = null;
      let periodEndDate = null;

      // 1. 获取期间日期范围（优先期间ID，其次数据年度/显式起止范围）
      if (periodId) {
        const [periods] = await executor.execute(
          'SELECT start_date, end_date FROM gl_periods WHERE id = ?',
          [periodId]
        );
        if (periods.length > 0) {
          periodStartDate = toLocalDateString(periods[0].start_date);
          periodEndDate = toLocalDateString(periods[0].end_date);
        } else {
          throw new Error('会计期间不存在');
        }
      } else if (dateRange?.startDate && dateRange?.endDate) {
        periodStartDate = toLocalDateString(dateRange.startDate);
        periodEndDate = toLocalDateString(dateRange.endDate);
      }

      const snapshotAnchor = periodStartDate
        ? await findPrecedingSnapshotAnchor(executor, periodStartDate)
        : null;

      // 2. 构建查询（有前置已关账期间快照时仅扫描快照截止日之后凭证）
      const { query, params } = buildTrialBalanceQuery({
        snapshotAnchor,
        periodStartDate,
        periodEndDate,
      });

      const [rows] = await executor.query(query, params);

      // 辅助函数：保留两位小数
      const round2 = (num) => Math.round((parseFloat(num) || 0) * 100) / 100;

      // 3. 计算最终余额
      const accounts = rows.map((row) => {
        const openingNet = round2(row.opening_net);
        const openingAdjustment = round2(row.opening_adjustment);
        const periodDebit = round2(row.period_debit);
        const periodCredit = round2(row.period_credit);

        // 期末净额 = 期初净额 + 本期借方 - 本期贷方
        const endingNet = round2(openingNet + openingAdjustment + periodDebit - periodCredit);

        return {
          id: row.id,
          account_code: row.account_code,
          account_name: row.account_name,
          account_type: row.account_type,
          is_debit: row.is_debit,

          // 期初余额显示
          opening_balance: row.is_debit ? openingNet : -openingNet,
          opening_debit: openingNet > 0 ? openingNet : 0,
          opening_credit: openingNet < 0 ? Math.abs(openingNet) : 0,
          opening_adjustment_debit: Math.max(0, openingAdjustment),
          opening_adjustment_credit: Math.max(0, -openingAdjustment),

          // 本期发生
          total_debit: periodDebit,
          total_credit: periodCredit,

          // 期末余额显示 (分借贷列)
          debit_balance: endingNet > 0 ? endingNet : 0,
          credit_balance: endingNet < 0 ? Math.abs(endingNet) : 0,
        };
      });

      // 4. 计算汇总
      const summary = accounts.reduce(
        (acc, item) => {
          acc.total_opening_debit = round2(acc.total_opening_debit + (item.opening_debit || 0));
          acc.total_opening_credit = round2(acc.total_opening_credit + (item.opening_credit || 0));
          acc.total_debit = round2(acc.total_debit + item.total_debit);
          acc.total_credit = round2(acc.total_credit + item.total_credit);
          acc.total_opening_adjustment_debit = round2(
            acc.total_opening_adjustment_debit + item.opening_adjustment_debit
          );
          acc.total_opening_adjustment_credit = round2(
            acc.total_opening_adjustment_credit + item.opening_adjustment_credit
          );
          acc.total_debit_balance = round2(acc.total_debit_balance + item.debit_balance);
          acc.total_credit_balance = round2(acc.total_credit_balance + item.credit_balance);
          return acc;
        },
        {
          total_opening_debit: 0,
          total_opening_credit: 0,
          total_debit: 0,
          total_credit: 0,
          total_opening_adjustment_debit: 0,
          total_opening_adjustment_credit: 0,
          total_debit_balance: 0,
          total_credit_balance: 0,
        }
      );

      // 简单判断平衡 (允许微小误差)
      const isBalanced =
        Math.abs(summary.total_debit_balance - summary.total_credit_balance) < 0.01;
      const nonZeroOnly = options?.nonZeroOnly === true;

      return {
        trialBalance: nonZeroOnly ? accounts.filter(hasNonZeroTrialBalance) : accounts,
        summary,
        isBalanced,
      };
    } catch (error) {
      logger.error('获取试算平衡表失败:', error);
      throw error;
    }
  },
};
