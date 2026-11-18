/**
 * enhancedReportsController.js
 * @description 增强的财务报表控制器 - 基于真实数据
 * @author 系统
 * @date 2025-09-17
 */

const { ResponseHandler } = require('../../utils/responseHandler');
const { logger } = require('../../utils/logger');

const FinancialReportsService = require('../../services/business/FinancialReportsService');
const { validationResult } = require('express-validator');

/**
 * 增强的财务报表控制器
 * 提供基于真实总账数据的财务报表功能
 */
const enhancedReportsController = {
  /**
   * 获取资产负债表（基于真实数据）
   */
  getBalanceSheet: async (req, res) => {
    try {
      // 验证输入参数
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return ResponseHandler.error(res, '参数验证失败', 'VALIDATION_ERROR', 400);
      }

      const { reportDate, compareDate, unit = 1 } = req.query;

      if (!reportDate) {
        return ResponseHandler.error(res, '请提供报表日期', 'VALIDATION_ERROR', 400);
      }

      // 验证日期格式
      if (!enhancedReportsController.isValidDate(reportDate)) {
        return ResponseHandler.error(
          res,
          '报表日期格式不正确，请使用YYYY-MM-DD格式',
          'VALIDATION_ERROR',
          400
        );
      }

      if (compareDate && !enhancedReportsController.isValidDate(compareDate)) {
        return ResponseHandler.error(
          res,
          '对比日期格式不正确，请使用YYYY-MM-DD格式',
          'VALIDATION_ERROR',
          400
        );
      }

      // 验证金额单位
      const validUnits = [1, 1000, 10000, 100000, 1000000];
      const unitValue = parseInt(unit);
      if (!validUnits.includes(unitValue)) {
        return ResponseHandler.error(
          res,
          '金额单位不正确，支持的单位：1(元), 1000(千元), 10000(万元), 100000(十万元), 1000000(百万元)',
          'VALIDATION_ERROR',
          400
        );
      }

      // 生成资产负债表
      const balanceSheet = await FinancialReportsService.generateBalanceSheet(
        reportDate,
        compareDate,
        unitValue
      );

      ResponseHandler.success(res, balanceSheet, '资产负债表生成成功');
    } catch (error) {
      logger.error('获取资产负债表失败:', error);
      ResponseHandler.error(res, '获取资产负债表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取利润表（基于真实数据）
   */
  getIncomeStatement: async (req, res) => {
    try {
      // 验证输入参数
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return ResponseHandler.error(res, '参数验证失败', 'VALIDATION_ERROR', 400);
      }

      const {
        startDate,
        endDate,
        compareStartDate,
        compareEndDate,
        unit = 1,
        level = 0,
      } = req.query;

      if (!startDate || !endDate) {
        return ResponseHandler.error(res, '请提供开始日期和结束日期', 'VALIDATION_ERROR', 400);
      }

      // 验证日期格式
      if (
        !enhancedReportsController.isValidDate(startDate) ||
        !enhancedReportsController.isValidDate(endDate)
      ) {
        return ResponseHandler.error(
          res,
          '日期格式不正确，请使用YYYY-MM-DD格式',
          'VALIDATION_ERROR',
          400
        );
      }

      // 验证日期逻辑
      if (new Date(startDate) > new Date(endDate)) {
        return ResponseHandler.error(res, '开始日期不能大于结束日期', 'VALIDATION_ERROR', 400);
      }

      // 验证对比期间日期
      if (compareStartDate && compareEndDate) {
        if (
          !enhancedReportsController.isValidDate(compareStartDate) ||
          !enhancedReportsController.isValidDate(compareEndDate)
        ) {
          return ResponseHandler.error(
            res,
            '对比期间日期格式不正确，请使用YYYY-MM-DD格式',
            'VALIDATION_ERROR',
            400
          );
        }

        if (new Date(compareStartDate) > new Date(compareEndDate)) {
          return ResponseHandler.error(
            res,
            '对比期间开始日期不能大于结束日期',
            'VALIDATION_ERROR',
            400
          );
        }
      }

      // 验证金额单位
      const validUnits = [1, 1000, 10000, 100000, 1000000];
      const unitValue = parseInt(unit);
      if (!validUnits.includes(unitValue)) {
        return ResponseHandler.error(res, '金额单位不正确', 'VALIDATION_ERROR', 400);
      }

      // 验证显示层级
      const levelValue = parseInt(level);
      if (levelValue < 0 || levelValue > 4) {
        return ResponseHandler.error(res, '显示层级不正确', 'VALIDATION_ERROR', 400);
      }

      // 生成利润表
      const incomeStatement = await FinancialReportsService.generateIncomeStatement(
        startDate,
        endDate,
        compareStartDate,
        compareEndDate,
        unitValue,
        levelValue
      );

      ResponseHandler.success(res, incomeStatement, '利润表生成成功');
    } catch (error) {
      logger.error('获取利润表失败:', error);
      ResponseHandler.error(res, '获取利润表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取出纳报表/现金流量表（基于真实数据）
   */
  getCashFlowStatement: async (req, res) => {
    try {
      const { startDate, endDate, unit = 1 } = req.query;

      if (!startDate || !endDate) {
        return ResponseHandler.error(res, '请提供开始日期和结束日期', 'VALIDATION_ERROR', 400);
      }

      // 验证日期格式
      if (
        !enhancedReportsController.isValidDate(startDate) ||
        !enhancedReportsController.isValidDate(endDate)
      ) {
        return ResponseHandler.error(
          res,
          '日期格式不正确，请使用YYYY-MM-DD格式',
          'VALIDATION_ERROR',
          400
        );
      }

      const unitValue = parseInt(unit) || 1;
      const db = require('../../config/db');

      // 计算上月日期范围（用于获取上月结存）
      const startDateObj = new Date(startDate);
      const lastMonthEnd = new Date(startDateObj);
      lastMonthEnd.setDate(lastMonthEnd.getDate() - 1);

      // 获取所有银行账户（含币种）
      const [accounts] = await db.pool.execute(
        `SELECT id, account_name, bank_name, current_balance, opening_balance,
                UPPER(COALESCE(NULLIF(TRIM(currency_code), ''), 'CNY')) AS currency_code
         FROM bank_accounts
         WHERE is_active = 1
         ORDER BY bank_name, account_name`
      );

      const incomeTypes = "('存款', '转入', '利息', 'income', '收入', 'deposit', 'interest')";
      const expenseTypes = "('取款', '转出', '费用', 'expense', '支出', 'withdrawal', 'fee')";
      const allBankInflowTypes =
        "('存款', '转入', '利息', 'income', '收入', 'deposit', 'transfer_in', 'interest')";
      const allBankOutflowTypes =
        "('取款', '转出', '费用', 'expense', '支出', 'withdrawal', 'transfer_out', 'fee')";
      const excludeInternalTransferSql = `
        AND bt.transaction_type NOT IN ('transfer_in', 'transfer_out')
        AND COALESCE(bt.description, '') NOT LIKE '资金调拨%'
        AND NOT EXISTS (
          SELECT 1 FROM gl_entries ge_tf
          WHERE ge_tf.id = bt.gl_entry_id
            AND ge_tf.document_type = 'transfer'
        )
      `;
      const cashIncomeTypes = "('income', 'receipt', 'cash_income', '收入', '现金收入')";
      const cashExpenseTypes = "('expense', 'payment', 'cash_expense', '支出', '现金支出')";
      const effectiveTransactionStatus = "(bt.status IS NULL OR bt.status = 'approved')";
      const effectiveCashStatus = "(status IS NULL OR status = 'approved')";
      let incomeMap = new Map();
      let expenseMap = new Map();
      let transferNetMap = new Map();
      let histIncomeMap = new Map();
      let histExpenseMap = new Map();

      if (accounts.length > 0) {
        const accountIds = accounts.map((a) => a.id);
        const ph = accountIds.map(() => '?').join(',');

        // 一次性查出本月外部现金流收入（剔除内部银行间调拨）
        const [incomeRows] = await db.pool.execute(
          `SELECT bt.bank_account_id, COALESCE(SUM(bt.amount), 0) as total
           FROM bank_transactions bt
           WHERE bt.bank_account_id IN (${ph}) AND bt.transaction_date BETWEEN ? AND ?
             AND bt.transaction_type IN ${incomeTypes}
             AND ${effectiveTransactionStatus}
             ${excludeInternalTransferSql}
           GROUP BY bt.bank_account_id`,
          [...accountIds, startDate, endDate]
        );
        incomeMap = new Map(incomeRows.map((r) => [r.bank_account_id, parseFloat(r.total) || 0]));

        // 一次性查出本月外部现金流支出（剔除内部银行间调拨）
        const [expenseRows] = await db.pool.execute(
          `SELECT bt.bank_account_id, COALESCE(SUM(bt.amount), 0) as total
           FROM bank_transactions bt
           WHERE bt.bank_account_id IN (${ph}) AND bt.transaction_date BETWEEN ? AND ?
             AND bt.transaction_type IN ${expenseTypes}
             AND ${effectiveTransactionStatus}
             ${excludeInternalTransferSql}
           GROUP BY bt.bank_account_id`,
          [...accountIds, startDate, endDate]
        );
        expenseMap = new Map(expenseRows.map((r) => [r.bank_account_id, parseFloat(r.total) || 0]));

        // 本月内部调拨净变动（仅用于单账户余额钩稽，不计入收支流量）
        const [transferRows] = await db.pool.execute(
          `SELECT bt.bank_account_id,
                  COALESCE(SUM(
                    CASE
                      WHEN bt.transaction_type IN ${allBankInflowTypes} THEN bt.amount
                      WHEN bt.transaction_type IN ${allBankOutflowTypes} THEN -bt.amount
                      ELSE 0
                    END
                  ), 0) as net_total
           FROM bank_transactions bt
           WHERE bt.bank_account_id IN (${ph}) AND bt.transaction_date BETWEEN ? AND ?
             AND ${effectiveTransactionStatus}
           GROUP BY bt.bank_account_id`,
          [...accountIds, startDate, endDate]
        );
        transferNetMap = new Map(
          transferRows.map((r) => [r.bank_account_id, parseFloat(r.net_total) || 0])
        );

        // 一次性查出历史总流入（startDate 之前，计算期初真实账面余额）
        const [histIncomeRows] = await db.pool.execute(
          `SELECT bt.bank_account_id, COALESCE(SUM(bt.amount), 0) as total
           FROM bank_transactions bt
           WHERE bt.bank_account_id IN (${ph}) AND bt.transaction_date < ?
             AND bt.transaction_type IN ${allBankInflowTypes}
             AND ${effectiveTransactionStatus}
           GROUP BY bt.bank_account_id`,
          [...accountIds, startDate]
        );
        histIncomeMap = new Map(
          histIncomeRows.map((r) => [r.bank_account_id, parseFloat(r.total) || 0])
        );

        // 一次性查出历史总流出（startDate 之前）
        const [histExpenseRows] = await db.pool.execute(
          `SELECT bt.bank_account_id, COALESCE(SUM(bt.amount), 0) as total
           FROM bank_transactions bt
           WHERE bt.bank_account_id IN (${ph}) AND bt.transaction_date < ?
             AND bt.transaction_type IN ${allBankOutflowTypes}
             AND ${effectiveTransactionStatus}
           GROUP BY bt.bank_account_id`,
          [...accountIds, startDate]
        );
        histExpenseMap = new Map(
          histExpenseRows.map((r) => [r.bank_account_id, parseFloat(r.total) || 0])
        );
      }

      const [[cashCurrentRow]] = await db.pool.execute(
        `SELECT
           COALESCE(SUM(CASE WHEN transaction_type IN ${cashIncomeTypes} THEN amount ELSE 0 END), 0) as income,
           COALESCE(SUM(CASE WHEN transaction_type IN ${cashExpenseTypes} THEN amount ELSE 0 END), 0) as expense
         FROM cash_transactions
         WHERE transaction_date BETWEEN ? AND ?
           AND ${effectiveCashStatus}`,
        [startDate, endDate]
      );
      const [[cashHistoryRow]] = await db.pool.execute(
        `SELECT
           COALESCE(SUM(CASE WHEN transaction_type IN ${cashIncomeTypes} THEN amount ELSE 0 END), 0) as income,
           COALESCE(SUM(CASE WHEN transaction_type IN ${cashExpenseTypes} THEN amount ELSE 0 END), 0) as expense
         FROM cash_transactions
         WHERE transaction_date < ?
           AND ${effectiveCashStatus}`,
        [startDate]
      );

      const reportData = [];
      for (const account of accounts) {
        const currentIncome = incomeMap.get(account.id) || 0;
        const currentExpense = expenseMap.get(account.id) || 0;
        const histIncome = histIncomeMap.get(account.id) || 0;
        const histExpense = histExpenseMap.get(account.id) || 0;
        const openingBalance = parseFloat(account.opening_balance || 0);
        const lastBalance = openingBalance + histIncome - histExpense;
        const allPeriodNet = transferNetMap.has(account.id)
          ? transferNetMap.get(account.id)
          : currentIncome - currentExpense;
        const internalTransferNet = allPeriodNet - (currentIncome - currentExpense);
        const currentBalance = lastBalance + allPeriodNet;

        reportData.push({
          id: account.id,
          name: `${account.bank_name} - ${account.account_name}`,
          type: 'account',
          currencyCode: account.currency_code || 'CNY',
          lastMonthBalance: Math.round((lastBalance / unitValue) * 100) / 100,
          currentMonthIncome: Math.round((currentIncome / unitValue) * 100) / 100,
          currentMonthExpense: Math.round((currentExpense / unitValue) * 100) / 100,
          internalTransferNet: Math.round((internalTransferNet / unitValue) * 100) / 100,
          currentMonthBalance: Math.round((currentBalance / unitValue) * 100) / 100,
        });
      }

      const { accountingConfig } = require('../../config/accountingConfig');
      await accountingConfig.loadFromDatabase(db);
      const cashAccountCode = accountingConfig.getAccountCode('CASH') || '1001';
      const [cashSeedRows] = await db.pool.execute(
        `SELECT COALESCE(SUM(
           CASE
             WHEN opening_balance_date IS NULL OR opening_balance_date <= ?
               THEN COALESCE(opening_debit, 0) - COALESCE(opening_credit, 0)
             ELSE 0
           END
         ), 0) AS seed
         FROM gl_accounts
         WHERE account_code LIKE ? AND is_active = 1`,
        [endDate, `${cashAccountCode}%`]
      );
      const cashGlSeed = parseFloat(cashSeedRows?.[0]?.seed || 0);

      const cashCurrentIncome = parseFloat(cashCurrentRow?.income || 0);
      const cashCurrentExpense = parseFloat(cashCurrentRow?.expense || 0);
      const cashOpeningBalance =
        cashGlSeed +
        parseFloat(cashHistoryRow?.income || 0) -
        parseFloat(cashHistoryRow?.expense || 0);
      const cashCurrentBalance = cashOpeningBalance + cashCurrentIncome - cashCurrentExpense;
      if (cashOpeningBalance !== 0 || cashCurrentIncome !== 0 || cashCurrentExpense !== 0) {
        reportData.push({
          id: 'cash',
          name: '库存现金',
          type: 'cash',
          currencyCode: 'CNY',
          lastMonthBalance: Math.round((cashOpeningBalance / unitValue) * 100) / 100,
          currentMonthIncome: Math.round((cashCurrentIncome / unitValue) * 100) / 100,
          currentMonthExpense: Math.round((cashCurrentExpense / unitValue) * 100) / 100,
          internalTransferNet: 0,
          currentMonthBalance: Math.round((cashCurrentBalance / unitValue) * 100) / 100,
        });
      }

      const cnyRows = reportData.filter((item) => (item.currencyCode || 'CNY') === 'CNY');
      const hasMixedCurrencies = cnyRows.length !== reportData.length;

      // 添加合计行（仅汇总人民币本位币账户，避免多币种原币硬加失真）
      const totals = cnyRows.reduce(
        (acc, item) => ({
          lastMonthBalance:
            Math.round((acc.lastMonthBalance + (item.lastMonthBalance || 0)) * 100) / 100,
          currentMonthIncome:
            Math.round((acc.currentMonthIncome + (item.currentMonthIncome || 0)) * 100) / 100,
          currentMonthExpense:
            Math.round((acc.currentMonthExpense + (item.currentMonthExpense || 0)) * 100) / 100,
          internalTransferNet:
            Math.round((acc.internalTransferNet + (item.internalTransferNet || 0)) * 100) / 100,
          currentMonthBalance:
            Math.round((acc.currentMonthBalance + (item.currentMonthBalance || 0)) * 100) / 100,
        }),
        {
          lastMonthBalance: 0,
          currentMonthIncome: 0,
          currentMonthExpense: 0,
          internalTransferNet: 0,
          currentMonthBalance: 0,
        }
      );

      reportData.push({
        id: 'total',
        name: hasMixedCurrencies ? '合计（人民币账户）' : '合计',
        type: 'total',
        currencyCode: 'CNY',
        hasMixedCurrencies,
        ...totals,
      });

      ResponseHandler.success(res, reportData, '出纳报表生成成功');
    } catch (error) {
      logger.error('获取出纳报表失败:', error);
      ResponseHandler.error(res, '获取出纳报表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取标准现金流量表（间接法）
   * 符合企业会计准则的标准现金流量表
   */
  getStandardCashFlowStatement: async (req, res) => {
    try {
      const { startDate, endDate, compareStartDate, compareEndDate, unit = 1 } = req.query;

      if (!startDate || !endDate) {
        return ResponseHandler.error(res, '请提供开始日期和结束日期', 'VALIDATION_ERROR', 400);
      }

      // 验证日期格式
      if (
        !enhancedReportsController.isValidDate(startDate) ||
        !enhancedReportsController.isValidDate(endDate)
      ) {
        return ResponseHandler.error(
          res,
          '日期格式不正确，请使用YYYY-MM-DD格式',
          'VALIDATION_ERROR',
          400
        );
      }

      // 验证日期逻辑
      if (new Date(startDate) > new Date(endDate)) {
        return ResponseHandler.error(res, '开始日期不能大于结束日期', 'VALIDATION_ERROR', 400);
      }

      // 验证对比期间日期
      if (compareStartDate && compareEndDate) {
        if (
          !enhancedReportsController.isValidDate(compareStartDate) ||
          !enhancedReportsController.isValidDate(compareEndDate)
        ) {
          return ResponseHandler.error(
            res,
            '对比期间日期格式不正确，请使用YYYY-MM-DD格式',
            'VALIDATION_ERROR',
            400
          );
        }

        if (new Date(compareStartDate) > new Date(compareEndDate)) {
          return ResponseHandler.error(
            res,
            '对比期间开始日期不能大于结束日期',
            'VALIDATION_ERROR',
            400
          );
        }
      }

      // 验证金额单位
      const validUnits = [1, 1000, 10000, 100000, 1000000];
      const unitValue = parseInt(unit);
      if (!validUnits.includes(unitValue)) {
        return ResponseHandler.error(res, '金额单位不正确', 'VALIDATION_ERROR', 400);
      }

      // 生成标准现金流量表
      const cashFlowStatement = await FinancialReportsService.generateCashFlowStatement(
        startDate,
        endDate,
        compareStartDate,
        compareEndDate,
        unitValue
      );

      ResponseHandler.success(res, cashFlowStatement, '现金流量表生成成功');
    } catch (error) {
      logger.error('获取现金流量表失败:', error);
      ResponseHandler.error(res, '获取现金流量表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取财务报表汇总信息
   */
  getReportsSummary: async (req, res) => {
    try {
      const { reportDate } = req.query;

      if (!reportDate) {
        return ResponseHandler.error(res, '请提供报表日期', 'VALIDATION_ERROR', 400);
      }

      // 复用标准资产负债表的平衡计算（含未结转当期损益与未结转生产成本存货）
      const balanceSheet = await FinancialReportsService.generateBalanceSheet(reportDate);

      const totalAssets = Number(balanceSheet?.summary?.assetsTotal || 0);
      const totalLiabilities = Number(balanceSheet?.summary?.liabilitiesTotal || 0);
      const totalEquity = Number(balanceSheet?.summary?.equityTotal || 0);
      const isBalanced =
        balanceSheet?.summary?.isBalanced !== undefined
          ? Boolean(balanceSheet.summary.isBalanced)
          : Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.01;

      const summary = {
        reportDate,
        generatedAt: new Date().toISOString(),
        keyMetrics: {
          totalAssets,
          totalLiabilities,
          totalEquity,
          debtToAssetRatio:
            totalAssets > 0 ? ((totalLiabilities / totalAssets) * 100).toFixed(2) : 0,
          equityRatio: totalAssets > 0 ? ((totalEquity / totalAssets) * 100).toFixed(2) : 0,
          isBalanced,
        },
        accountCounts: {
          assetsCount: Number(balanceSheet?.assets?.accountCount || 0),
          liabilitiesCount: Number(balanceSheet?.liabilities?.accountCount || 0),
          equityCount: Number(balanceSheet?.equity?.accountCount || 0),
        },
      };

      ResponseHandler.success(res, summary, '财务报表汇总信息获取成功');
    } catch (error) {
      logger.error('获取财务报表汇总失败:', error);
      ResponseHandler.error(res, '获取财务报表汇总失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 验证日期格式
   * @param {string} dateString 日期字符串
   * @returns {boolean} 是否为有效日期
   */
  isValidDate: (dateString) => {
    const regex = /^\d{4}-\d{2}-\d{2}$/;
    if (!regex.test(dateString)) {
      return false;
    }

    const date = new Date(dateString);
    return date instanceof Date && !isNaN(date) && dateString === date.toISOString().split('T')[0];
  },
};

module.exports = enhancedReportsController;
