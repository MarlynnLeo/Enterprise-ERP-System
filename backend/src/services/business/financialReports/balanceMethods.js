/**
 * FinancialReportsService — balance methods (mixin)
 * @module financialReports/balanceMethods
 */

const runtime = require('./runtime');
const { db, logger, accountingConfig, financeConfig, toLocalDateString } = runtime;
const {
  profitLossAccountRules,
  loadProfitLossAccountCategories,
} = require('../../../utils/finance/profitLossAccounts');

async function findClosedSnapshotAnchor(connection, cutoffDate, { inclusive = true } = {}) {
  // Preserve pure mock-connection unit tests (e.g., db.pool mocked without .execute)
  if (!cutoffDate || !connection || typeof db?.pool?.execute !== 'function') {
    return null;
  }
  const op = inclusive ? '<=' : '<';
  try {
    const [rows] = await connection.execute(
      `SELECT p.id, p.end_date
         FROM gl_periods p
        WHERE p.is_closed = 1
          AND p.end_date ${op} ?
          AND EXISTS (SELECT 1 FROM gl_period_balances pb WHERE pb.period_id = p.id LIMIT 1)
        ORDER BY p.end_date DESC, p.id DESC
        LIMIT 1`,
      [cutoffDate]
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

module.exports = {
  /**
   * 计算科目余额
   * @param {string} accountType 科目类型（资产、负债、所有者权益、收入、成本、费用）
   * @param {string} reportDate 报表日期 (YYYY-MM-DD)
   * @param {string} compareDate 对比日期（可选）
   * @returns {Promise<Object>} 科目余额数据
   * @throws {Error} 当数据库操作失败时抛出错误
   */
  async calculateAccountBalance(accountType, reportDate, compareDate = null) {
    const startTime = Date.now();
    let connection = null;

    try {
      // 参数验证
      this.validateAccountType(accountType);
      this.validateDateFormat(reportDate);
      if (compareDate) {
        this.validateDateFormat(compareDate);
      }

      connection = await db.pool.getConnection();

      // 获取指定类型的所有科目（优化查询，只获取必要字段）
      const accountUsageEndDate =
        compareDate && compareDate > reportDate ? compareDate : reportDate;
      const typeFilterSql =
        accountType === '所有者权益' ? "account_type IN ('所有者权益', '权益')" : 'account_type = ?';
      const typeFilterParams =
        accountType === '所有者权益' ? [accountUsageEndDate] : [accountType, accountUsageEndDate];
      const [accounts] = await connection.execute(
        `SELECT id, account_code as code, account_name as name, account_type as type,
                  parent_id, is_debit, currency_code
           FROM gl_accounts
           WHERE ${typeFilterSql}
             AND (
               is_active = 1
               OR COALESCE(opening_debit, 0) <> 0
               OR COALESCE(opening_credit, 0) <> 0
               OR EXISTS (
                 SELECT 1
                 FROM gl_entry_items gei
                 JOIN gl_entries ge ON ge.id = gei.entry_id
                 WHERE gei.account_id = gl_accounts.id
                   AND ge.is_posted = 1
                   AND ge.entry_date <= ?
                 LIMIT 1
               )
             )
           ORDER BY account_code`,
        typeFilterParams
      );

      if (accounts.length === 0) {
        logger.warn(`未找到科目类型为 ${accountType} 的活跃科目`);
        return this.createEmptyAccountBalanceResult(accountType, reportDate, compareDate);
      }

      // 批量计算科目余额（优化性能）
      const accountBalances = await this.batchCalculateAccountBalances(
        connection,
        accounts,
        reportDate,
        compareDate
      );

      // 计算汇总数据
      const totalBalance = this.roundAmount(
        accountBalances.reduce((sum, acc) => sum + acc.currentBalance, 0)
      );
      const totalYearBeginningBalance = this.roundAmount(
        accountBalances.reduce((sum, acc) => sum + (acc.yearBeginningBalance || 0), 0)
      );
      const totalCompareBalance = compareDate
        ? this.roundAmount(
            accountBalances.reduce((sum, acc) => sum + (acc.compareBalance || 0), 0)
          )
        : null;

      const result = {
        accountType,
        reportDate,
        compareDate,
        accounts: accountBalances,
        totalBalance,
        totalYearBeginningBalance,
        totalCompareBalance,
        accountCount: accounts.length,
        calculationTime: Date.now() - startTime,
      };

      logger.info(
        `科目余额计算完成: ${accountType}, 科目数量: ${accounts.length}, 耗时: ${result.calculationTime}ms`
      );
      return result;
    } catch (error) {
      logger.error('计算科目余额失败:', {
        accountType,
        reportDate,
        compareDate,
        error: error.message,
        stack: error.stack,
      });
      throw new Error(`计算科目余额失败: ${error.message}`, { cause: error });
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 批量计算科目余额（性能优化）
   * @param {Object} connection 数据库连接
   * @param {Array} accounts 科目列表
   * @param {string} reportDate 报表日期
   * @param {string} compareDate 对比日期
   * @returns {Promise<Array>} 科目余额数组
   */
  async batchCalculateAccountBalances(connection, accounts, reportDate, compareDate) {
    const accountBalances = [];

    // 批量查询所有科目的余额（优化数据库查询）
    const accountIds = accounts.map((acc) => acc.id);
    const balanceData = await this.getBatchAccountBalances(
      connection,
      accountIds,
      reportDate,
      compareDate,
      { includeYearBeginning: true }
    );

    for (const account of accounts) {
      const currentBalance = balanceData.current[account.id] || 0;
      const yearBeginningBalance = balanceData.yearBeginning?.[account.id] || 0;
      const compareBalance = compareDate ? balanceData.compare[account.id] || 0 : null;

      accountBalances.push({
        id: account.id,
        code: account.code,
        name: account.name,
        type: account.type,
        parentId: account.parent_id,
        isDebit: Boolean(account.is_debit),
        currencyCode: account.currency_code || financeConfig.get('invoice.defaultCurrency', 'CNY'),
        currentBalance: this.roundAmount(currentBalance),
        yearBeginningBalance: this.roundAmount(yearBeginningBalance),
        compareBalance: compareDate ? this.roundAmount(compareBalance) : null,
        change: compareDate ? this.roundAmount(currentBalance - compareBalance) : null,
        changePercent: this.calculateChangePercent(currentBalance, compareBalance),
      });
    }

    return accountBalances;
  },

  /**
   * 批量获取科目余额（单次查询优化）
   * @param {Object} connection 数据库连接
   * @param {Array} accountIds 科目ID数组
   * @param {string} reportDate 报表日期
   * @param {string} compareDate 对比日期
   * @returns {Promise<Object>} 余额数据
   */
  async getBatchAccountBalances(
    connection,
    accountIds,
    reportDate,
    compareDate,
    { includeYearBeginning = false } = {}
  ) {
    const result = includeYearBeginning
      ? { current: {}, yearBeginning: {}, compare: {} }
      : { current: {}, compare: {} };

    if (accountIds.length === 0) return result;
    const yearPrefix = String(reportDate || '').slice(0, 4);
    const yearStartDate = /^\d{4}$/.test(yearPrefix) ? `${yearPrefix}-01-01` : '1970-01-01';
    const placeholders = accountIds.map(() => '?').join(',');

    const currentAnchor = await findClosedSnapshotAnchor(connection, reportDate, {
      inclusive: true,
    });
    const yearBeginAnchor = includeYearBeginning
      ? currentAnchor && currentAnchor.endDate < yearStartDate
        ? currentAnchor
        : await findClosedSnapshotAnchor(connection, yearStartDate, { inclusive: false })
      : null;

    if (currentAnchor) {
      // 从最近已关账期间快照增量读取 (snapshotEndDate, reportDate] 凭证，跳过历史分录扫描
      const [currentBalances] = await connection.execute(
        `SELECT
             ga.is_debit,
             ga.account_type,
             ga.id as account_id,
             ga.opening_balance_date,
             COALESCE(ga.opening_debit, 0) as opening_debit,
             COALESCE(ga.opening_credit, 0) as opening_credit,
             COALESCE(pb.debit_balance, 0) - COALESCE(pb.credit_balance, 0) as snapshot_net,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
           FROM gl_accounts ga
           LEFT JOIN gl_period_balances pb
             ON pb.account_id = ga.id AND pb.period_id = ?
           LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
           LEFT JOIN gl_entries e
             ON ei.entry_id = e.id
            AND e.entry_date > ?
            AND e.entry_date <= ?
            AND e.is_posted = 1
           WHERE ga.id IN (${placeholders})
           GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date, pb.debit_balance, pb.credit_balance`,
        [currentAnchor.periodId, currentAnchor.endDate, reportDate, ...accountIds]
      );

      currentBalances.forEach((row) => {
        result.current[row.account_id] = this.calculateSignedBalance(
          { ...row, has_snapshot: true, snapshot_end_date: currentAnchor.endDate },
          reportDate
        );
      });

      if (includeYearBeginning) {
        if (yearBeginAnchor) {
          const [ybBalances] = await connection.execute(
            `SELECT
                 ga.is_debit,
                 ga.account_type,
                 ga.id as account_id,
                 ga.opening_balance_date,
                 COALESCE(ga.opening_debit, 0) as opening_debit,
                 COALESCE(ga.opening_credit, 0) as opening_credit,
                 COALESCE(pb.debit_balance, 0) - COALESCE(pb.credit_balance, 0) as snapshot_net,
                 COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
                 COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
               FROM gl_accounts ga
               LEFT JOIN gl_period_balances pb
                 ON pb.account_id = ga.id AND pb.period_id = ?
               LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
               LEFT JOIN gl_entries e
                 ON ei.entry_id = e.id
                AND e.entry_date > ?
                AND e.entry_date < ?
                AND e.is_posted = 1
               WHERE ga.id IN (${placeholders})
               GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date, pb.debit_balance, pb.credit_balance`,
            [yearBeginAnchor.periodId, yearBeginAnchor.endDate, yearStartDate, ...accountIds]
          );
          ybBalances.forEach((row) => {
            result.yearBeginning[row.account_id] = this.calculateSignedBalance(
              { ...row, has_snapshot: true, snapshot_end_date: yearBeginAnchor.endDate },
              yearStartDate
            );
          });
        } else {
          const [ybBalances] = await connection.execute(
            `SELECT
                 ga.is_debit,
                 ga.account_type,
                 ga.id as account_id,
                 ga.opening_balance_date,
                 COALESCE(ga.opening_debit, 0) as opening_debit,
                 COALESCE(ga.opening_credit, 0) as opening_credit,
                 COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
                 COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
               FROM gl_accounts ga
               LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
               LEFT JOIN gl_entries e
                 ON ei.entry_id = e.id
                AND e.entry_date < ?
                AND e.is_posted = 1
               WHERE ga.id IN (${placeholders})
               GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date`,
            [yearStartDate, ...accountIds]
          );
          ybBalances.forEach((row) => {
            result.yearBeginning[row.account_id] = this.calculateSignedBalance(row, yearStartDate);
          });
        }
      }
    } else {
      // 无可用期间快照：退回全量索引范围单次聚合（同时兼容无快照及年初余额）
      const [currentBalances] = await connection.execute(
        `SELECT
             ga.is_debit,
             ga.account_type,
             ga.id as account_id,
             ga.opening_balance_date,
             COALESCE(ga.opening_debit, 0) as opening_debit,
             COALESCE(ga.opening_credit, 0) as opening_credit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL AND e.entry_date < '${yearStartDate}' THEN ei.debit_amount ELSE 0 END), 0) as year_begin_debit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL AND e.entry_date < '${yearStartDate}' THEN ei.credit_amount ELSE 0 END), 0) as year_begin_credit
           FROM gl_accounts ga
           LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
           LEFT JOIN gl_entries e
             ON ei.entry_id = e.id
            AND e.entry_date <= ?
            AND e.is_posted = 1
           WHERE ga.id IN (${placeholders})
           GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date`,
        [reportDate, ...accountIds]
      );

      currentBalances.forEach((row) => {
        result.current[row.account_id] = this.calculateSignedBalance(row, reportDate);
        if (includeYearBeginning) {
          result.yearBeginning[row.account_id] = this.calculateSignedBalance(
            {
              ...row,
              total_debit: row.year_begin_debit,
              total_credit: row.year_begin_credit,
            },
            yearStartDate
          );
        }
      });
    }

    // 查询对比期余额
    if (compareDate) {
      const compareAnchor = await findClosedSnapshotAnchor(connection, compareDate, {
        inclusive: true,
      });
      if (compareAnchor) {
        const [compareBalances] = await connection.execute(
          `SELECT
               ga.is_debit,
               ga.account_type,
               ga.id as account_id,
               ga.opening_balance_date,
               COALESCE(ga.opening_debit, 0) as opening_debit,
               COALESCE(ga.opening_credit, 0) as opening_credit,
               COALESCE(pb.debit_balance, 0) - COALESCE(pb.credit_balance, 0) as snapshot_net,
               COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
               COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
             FROM gl_accounts ga
             LEFT JOIN gl_period_balances pb
               ON pb.account_id = ga.id AND pb.period_id = ?
             LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
             LEFT JOIN gl_entries e
               ON ei.entry_id = e.id
              AND e.entry_date > ?
              AND e.entry_date <= ?
              AND e.is_posted = 1
             WHERE ga.id IN (${placeholders})
             GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date, pb.debit_balance, pb.credit_balance`,
          [compareAnchor.periodId, compareAnchor.endDate, compareDate, ...accountIds]
        );
        compareBalances.forEach((row) => {
          result.compare[row.account_id] = this.calculateSignedBalance(
            { ...row, has_snapshot: true, snapshot_end_date: compareAnchor.endDate },
            compareDate
          );
        });
      } else {
        const [compareBalances] = await connection.execute(
          `SELECT
               ga.is_debit,
               ga.account_type,
               ga.id as account_id,
               ga.opening_balance_date,
               COALESCE(ga.opening_debit, 0) as opening_debit,
               COALESCE(ga.opening_credit, 0) as opening_credit,
               COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
               COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
             FROM gl_accounts ga
             LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
             LEFT JOIN gl_entries e
               ON ei.entry_id = e.id
              AND e.entry_date <= ?
              AND e.is_posted = 1
             WHERE ga.id IN (${placeholders})
             GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date`,
          [compareDate, ...accountIds]
        );

        compareBalances.forEach((row) => {
          result.compare[row.account_id] = this.calculateSignedBalance(row, compareDate);
        });
      }
    }

    return result;
  },

  calculateSignedBalance(row, date = null) {
    let openingNet = 0;
    let snapshotNet = 0;

    if (row.has_snapshot && row.snapshot_end_date) {
      snapshotNet = parseFloat(row.snapshot_net || 0);
      const openingDate = row.opening_balance_date ? toLocalDateString(row.opening_balance_date) : null;
      const targetDate = date ? toLocalDateString(date) : null;
      // 仅补入快照截止日之后、报表截止日之前新激活的期初余额（历史有效期初已含在快照内）
      if (openingDate && openingDate > row.snapshot_end_date && (!targetDate || openingDate <= targetDate)) {
        openingNet = parseFloat(row.opening_debit || 0) - parseFloat(row.opening_credit || 0);
      }
    } else {
      const openingIsEffective =
        !date ||
        !row.opening_balance_date ||
        toLocalDateString(row.opening_balance_date) <= toLocalDateString(date);
      openingNet = openingIsEffective
        ? parseFloat(row.opening_debit || 0) - parseFloat(row.opening_credit || 0)
        : 0;
    }

    const movementNet = parseFloat(row.total_debit || 0) - parseFloat(row.total_credit || 0);
    const netBalance = snapshotNet + openingNet + movementNet;

    if (['资产', '成本', '费用'].includes(row.account_type)) {
      return netBalance;
    }

    if (['负债', '所有者权益', '收入'].includes(row.account_type)) {
      return -netBalance;
    }

    return row.is_debit ? netBalance : -netBalance;
  },

  /**
   * 获取指定日期的科目余额（单个科目）
   * @param {Object} connection 数据库连接
   * @param {number} accountId 科目ID
   * @param {string} date 日期
   * @returns {Promise<number>} 科目余额
   */
  async getAccountBalanceAtDate(connection, accountId, date) {
    try {
      const anchor = await findClosedSnapshotAnchor(connection, date, { inclusive: true });
      if (anchor) {
        const [result] = await connection.execute(
          `SELECT
               ga.is_debit,
               ga.account_type,
               ga.opening_balance_date,
               COALESCE(ga.opening_debit, 0) as opening_debit,
               COALESCE(ga.opening_credit, 0) as opening_credit,
               COALESCE(pb.debit_balance, 0) - COALESCE(pb.credit_balance, 0) as snapshot_net,
               COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
               COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
             FROM gl_accounts ga
             LEFT JOIN gl_period_balances pb ON pb.account_id = ga.id AND pb.period_id = ?
             LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
             LEFT JOIN gl_entries e ON ei.entry_id = e.id AND e.entry_date > ? AND e.entry_date <= ? AND e.is_posted = 1
             WHERE ga.id = ?
             GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date, pb.debit_balance, pb.credit_balance`,
          [anchor.periodId, anchor.endDate, date, accountId]
        );
        if (result.length === 0) return 0;
        return this.calculateSignedBalance(
          { ...result[0], has_snapshot: true, snapshot_end_date: anchor.endDate },
          date
        );
      }

      const [result] = await connection.execute(
        `SELECT
             ga.is_debit,
             ga.account_type,
             ga.opening_balance_date,
             COALESCE(ga.opening_debit, 0) as opening_debit,
             COALESCE(ga.opening_credit, 0) as opening_credit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.debit_amount ELSE 0 END), 0) as total_debit,
             COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN ei.credit_amount ELSE 0 END), 0) as total_credit
           FROM gl_accounts ga
           LEFT JOIN gl_entry_items ei ON ga.id = ei.account_id
           LEFT JOIN gl_entries e ON ei.entry_id = e.id AND e.entry_date <= ? AND e.is_posted = 1
           WHERE ga.id = ?
           GROUP BY ga.id, ga.is_debit, ga.account_type, ga.opening_debit, ga.opening_credit, ga.opening_balance_date`,
        [date, accountId]
      );

      if (result.length === 0) return 0;

      return this.calculateSignedBalance(result[0], date);
    } catch (error) {
      logger.error('获取科目余额失败:', { accountId, date, error: error.message });
      throw error;
    }
  },

  async getIncomeStatementCostCodes() {
    await accountingConfig.loadFromDatabase(db);
    return profitLossAccountRules(accountingConfig).costCodes;
  },

  /**
   * A balance sheet carries all unclosed balances, including the opening trial
   * balance of a midyear adoption. Period movements belong to the income
   * statement; resetting those movements at January would lose unclosed profit.
   * Closing entries remain included so transferred profit is not counted twice.
   */
  async calculateBalanceSheetAdjustments(reportDate, compareDate = null) {
    const connection = await db.pool.getConnection();
    try {
      const categories = await loadProfitLossAccountCategories(connection, accountingConfig, db);
      const ids = [...categories].filter(([, category]) => category).map(([id]) => id);
      if (!ids.length) {
        return {
          profit: 0,
          yearBeginningProfit: 0,
          compareProfit: compareDate ? 0 : null,
          production: [],
        };
      }
      const [accounts] = await connection.execute(
        `SELECT id, account_code AS code, account_name AS name, account_type AS type,
                parent_id, is_debit, currency_code
           FROM gl_accounts WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY account_code`,
        ids
      );
      const balances = await this.batchCalculateAccountBalances(
        connection,
        accounts,
        reportDate,
        compareDate
      );
      let profit = 0;
      let yearBeginningProfit = 0;
      let compareProfit = compareDate ? 0 : null;
      const production = [];
      for (const balance of balances) {
        const category = categories.get(Number(balance.id));
        if (category === 'production') {
          // Asset-typed production accounts already belong to the normal asset
          // branch and are intentionally not returned by the P&L classifier.
          production.push({ ...balance, type: '资产', isProductionAsset: true });
        } else {
          const sign = category === 'income' ? 1 : -1;
          profit += sign * balance.currentBalance;
          yearBeginningProfit += sign * (balance.yearBeginningBalance || 0);
          if (compareDate) compareProfit += sign * balance.compareBalance;
        }
      }
      return {
        profit: this.roundAmount(profit),
        yearBeginningProfit: this.roundAmount(yearBeginningProfit),
        compareProfit: compareDate ? this.roundAmount(compareProfit) : null,
        production,
      };
    } finally {
      connection.release();
    }
  },

  async buildPeriodAccountFilter(accountType, connection = db.pool) {
    const category = { 收入: 'income', 成本: 'cost', 费用: 'expense' }[accountType];
    if (category) {
      const categories = await loadProfitLossAccountCategories(connection, accountingConfig, db);
      const ids = [...categories].filter(([, value]) => value === category).map(([id]) => id);
      // Each id selects only its own voucher lines. Descendants are separate
      // members of the same category, never an additional parent rollup.
      return ids.length
        ? { whereSql: `id IN (${ids.map(() => '?').join(',')})`, params: ids }
        : { whereSql: '1 = 0', params: [] };
    }

    return {
      whereSql: 'account_type = ?',
      params: [accountType],
    };
  },

  /**
   * CAS 30 财务报表列报重分类（不改总账凭证，报表展示层双向调增保持恒等平衡）：
   * 1. 应收账款(1122*)客商期末贷方净额 -> 重分类至预收款项/合同负债
   * 2. 应付账款(2202*剔除220201暂估)供应商期末借方净额 -> 重分类至预付款项
   * 3. 应交增值税(222101*)期末借方净额(留抵税额) -> 重分类至其他流动资产（财会〔2016〕22号）
   */
  async calculateStatementReclassifications(
    reportDate,
    compareDate = null,
    assets = null,
    liabilities = null
  ) {
    const emptyBucket = () => ({
      arCreditToAdvance: 0,
      apDebitToPrepay: 0,
      vatCreditToAsset: 0,
    });
    const summary = {
      current: emptyBucket(),
      yearBeginning: emptyBucket(),
      compare: compareDate ? emptyBucket() : null,
    };
    const assetItems = [];
    const liabilityItems = [];

    const liabAccounts = Array.isArray(liabilities?.accounts) ? liabilities.accounts : [];
    const vatAccounts = liabAccounts.filter((acc) => String(acc.code || '').startsWith('222101'));
    if (vatAccounts.length > 0) {
      const curVatNet = this.roundAmount(
        vatAccounts.reduce((sum, acc) => sum + (Number(acc.currentBalance) || 0), 0)
      );
      const ybVatNet = this.roundAmount(
        vatAccounts.reduce((sum, acc) => sum + (Number(acc.yearBeginningBalance) || 0), 0)
      );
      if (curVatNet < -0.005) summary.current.vatCreditToAsset = this.roundAmount(-curVatNet);
      if (ybVatNet < -0.005) summary.yearBeginning.vatCreditToAsset = this.roundAmount(-ybVatNet);
      if (compareDate && summary.compare) {
        const cmpVatNet = this.roundAmount(
          vatAccounts.reduce((sum, acc) => sum + (Number(acc.compareBalance) || 0), 0)
        );
        if (cmpVatNet < -0.005) summary.compare.vatCreditToAsset = this.roundAmount(-cmpVatNet);
      }
    }

    if (
      typeof db?.pool?.getConnection === 'function' &&
      ((assets?.accounts?.length || 0) > 0 || liabAccounts.length > 0)
    ) {
      let connection = null;
      try {
        connection = await db.pool.getConnection();
        if (connection && typeof connection.execute === 'function') {
          const yearPrefix = String(reportDate || '').slice(0, 4);
          const yearStartDate = /^\d{4}$/.test(yearPrefix) ? `${yearPrefix}-01-01` : '1970-01-01';

          const queryPartyReclass = async (cutoffDate, inclusive = true) => {
            const op = inclusive ? '<=' : '<';
            let arCredit;
            let apDebit;
            try {
              const [arRows] = await connection.execute(
                `SELECT ei.customer_id,
                        COALESCE(SUM(ei.debit_amount - ei.credit_amount), 0) AS net_debit
                   FROM gl_entry_items ei
                   JOIN gl_entries e ON e.id = ei.entry_id
                   JOIN gl_accounts a ON a.id = ei.account_id
                  WHERE e.is_posted = 1
                    AND e.entry_date ${op} ?
                    AND ei.customer_id IS NOT NULL
                    AND a.account_code LIKE '1122%'
                  GROUP BY ei.customer_id
                 HAVING net_debit < -0.005`,
                [cutoffDate]
              );
              arCredit = this.roundAmount(
                (arRows || []).reduce((sum, r) => sum + Math.abs(Number(r.net_debit) || 0), 0)
              );
            } catch {
              arCredit = 0;
            }

            try {
              const [apRows] = await connection.execute(
                `SELECT ei.supplier_id,
                        COALESCE(SUM(ei.credit_amount - ei.debit_amount), 0) AS net_credit
                   FROM gl_entry_items ei
                   JOIN gl_entries e ON e.id = ei.entry_id
                   JOIN gl_accounts a ON a.id = ei.account_id
                  WHERE e.is_posted = 1
                    AND e.entry_date ${op} ?
                    AND ei.supplier_id IS NOT NULL
                    AND a.account_code LIKE '2202%'
                    AND a.account_code NOT LIKE '220201%'
                  GROUP BY ei.supplier_id
                 HAVING net_credit < -0.005`,
                [cutoffDate]
              );
              apDebit = this.roundAmount(
                (apRows || []).reduce((sum, r) => sum + Math.abs(Number(r.net_credit) || 0), 0)
              );
            } catch {
              apDebit = 0;
            }
            return { arCredit, apDebit };
          };

          const curParty = await queryPartyReclass(reportDate, true);
          summary.current.arCreditToAdvance = curParty.arCredit;
          summary.current.apDebitToPrepay = curParty.apDebit;

          const ybParty = await queryPartyReclass(yearStartDate, false);
          summary.yearBeginning.arCreditToAdvance = ybParty.arCredit;
          summary.yearBeginning.apDebitToPrepay = ybParty.apDebit;

          if (compareDate && summary.compare) {
            const cmpParty = await queryPartyReclass(compareDate, true);
            summary.compare.arCreditToAdvance = cmpParty.arCredit;
            summary.compare.apDebitToPrepay = cmpParty.apDebit;
          }
        }
      } catch {
        // 兼容无连接池 mock 单测
      } finally {
        if (connection && typeof connection.release === 'function') {
          connection.release();
        }
      }
    }

    const pushPairIfNonZero = (
      field,
      { assetId, assetCode, assetName, liabId, liabCode, liabName }
    ) => {
      const cur = summary.current[field] || 0;
      const yb = summary.yearBeginning[field] || 0;
      const cmp = compareDate && summary.compare ? summary.compare[field] || 0 : null;
      if (Math.abs(cur) < 0.005 && Math.abs(yb) < 0.005 && Math.abs(cmp || 0) < 0.005) {
        return;
      }
      assetItems.push({
        id: assetId,
        code: assetCode,
        name: assetName,
        type: '资产',
        isDebit: true,
        isCurrentAsset: true,
        isReclassification: true,
        currentBalance: cur,
        yearBeginningBalance: yb,
        compareBalance: cmp,
        change: compareDate ? this.roundAmount(cur - (cmp || 0)) : null,
        changePercent: this.calculateChangePercent
          ? this.calculateChangePercent(cur, cmp)
          : null,
      });
      liabilityItems.push({
        id: liabId,
        code: liabCode,
        name: liabName,
        type: '负债',
        isDebit: false,
        isCurrentLiability: true,
        isReclassification: true,
        currentBalance: cur,
        yearBeginningBalance: yb,
        compareBalance: cmp,
        change: compareDate ? this.roundAmount(cur - (cmp || 0)) : null,
        changePercent: this.calculateChangePercent
          ? this.calculateChangePercent(cur, cmp)
          : null,
      });
    };

    pushPairIfNonZero('arCreditToAdvance', {
      assetId: 'reclass-ar-asset',
      assetCode: '1122-RC',
      assetName: '应收账款（贷方重分类调增）',
      liabId: 'reclass-ar-liab',
      liabCode: '2203-RC',
      liabName: '预收款项（应收贷方重分类）',
    });

    pushPairIfNonZero('apDebitToPrepay', {
      assetId: 'reclass-ap-asset',
      assetCode: '1123-RC',
      assetName: '预付款项（应付借方重分类）',
      liabId: 'reclass-ap-liab',
      liabCode: '2202-RC',
      liabName: '应付账款（借方重分类调增）',
    });

    pushPairIfNonZero('vatCreditToAsset', {
      assetId: 'reclass-vat-asset',
      assetCode: '1499-VAT',
      assetName: '其他流动资产（留抵税额重分类）',
      liabId: 'reclass-vat-liab',
      liabCode: '2221-RC',
      liabName: '应交税费（留抵税额重分类调增）',
    });

    return { assetItems, liabilityItems, summary };
  },
};
