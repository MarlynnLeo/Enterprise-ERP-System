/**
 * FinancialReportsService — balanceSheet methods (mixin)
 * @module financialReports/balanceSheetMethods
 */

const runtime = require('./runtime');
const { logger } = runtime;

module.exports = {
  /**
   * 生成资产负债表
   * @param {string} reportDate 报表日期 (YYYY-MM-DD)
   * @param {string} compareDate 对比日期（可选）
   * @param {number} unit 金额单位（1=元, 1000=千元, 10000=万元）
   * @returns {Promise<Object>} 标准资产负债表数据
   * @throws {Error} 当参数验证失败或数据库操作失败时抛出错误
   */
  async generateBalanceSheet(reportDate, compareDate = null, unit = 1) {
    const startTime = Date.now();

    try {
      // 参数验证
      this.validateReportParams({ reportDate, compareDate, unit });

      logger.info('开始生成资产负债表', { reportDate, compareDate, unit });

      // 并行计算各类科目余额（性能优化）
      const [assets, liabilities, equity, adjustments] = await Promise.all([
        this.calculateAccountBalance('资产', reportDate, compareDate),
        this.calculateAccountBalance('负债', reportDate, compareDate),
        this.calculateAccountBalance('所有者权益', reportDate, compareDate),
        this.calculateBalanceSheetAdjustments(reportDate, compareDate),
      ]);

      // Include balances still held in production/overhead accounts as stock,
      // even when their chart type is cost/expense rather than asset.
      assets.accounts.push(...adjustments.production);
      assets.totalBalance += adjustments.production.reduce(
        (sum, account) => sum + account.currentBalance,
        0
      );
      assets.totalYearBeginningBalance =
        (assets.totalYearBeginningBalance || 0) +
        adjustments.production.reduce((sum, account) => sum + (account.yearBeginningBalance || 0), 0);
      if (compareDate)
        assets.totalCompareBalance += adjustments.production.reduce(
          (sum, account) => sum + account.compareBalance,
          0
        );
      assets.accountCount = assets.accounts.length;

      // CAS 30 报表重分类（应收贷方->预收、应付借方->预付、留抵税额->其他流动资产）
      const reclassifications =
        typeof this.calculateStatementReclassifications === 'function'
          ? await this.calculateStatementReclassifications(
              reportDate,
              compareDate,
              assets,
              liabilities
            )
          : { assetItems: [], liabilityItems: [], summary: null };

      if (reclassifications.assetItems.length > 0) {
        assets.accounts.push(...reclassifications.assetItems);
        assets.totalBalance += reclassifications.assetItems.reduce(
          (sum, item) => sum + (item.currentBalance || 0),
          0
        );
        assets.totalYearBeginningBalance =
          (assets.totalYearBeginningBalance || 0) +
          reclassifications.assetItems.reduce(
            (sum, item) => sum + (item.yearBeginningBalance || 0),
            0
          );
        if (compareDate) {
          assets.totalCompareBalance =
            (assets.totalCompareBalance || 0) +
            reclassifications.assetItems.reduce(
              (sum, item) => sum + (item.compareBalance || 0),
              0
            );
        }
        assets.accountCount = assets.accounts.length;
      }

      if (reclassifications.liabilityItems.length > 0) {
        liabilities.accounts.push(...reclassifications.liabilityItems);
        liabilities.totalBalance += reclassifications.liabilityItems.reduce(
          (sum, item) => sum + (item.currentBalance || 0),
          0
        );
        liabilities.totalYearBeginningBalance =
          (liabilities.totalYearBeginningBalance || 0) +
          reclassifications.liabilityItems.reduce(
            (sum, item) => sum + (item.yearBeginningBalance || 0),
            0
          );
        if (compareDate) {
          liabilities.totalCompareBalance =
            (liabilities.totalCompareBalance || 0) +
            reclassifications.liabilityItems.reduce(
              (sum, item) => sum + (item.compareBalance || 0),
              0
            );
        }
        liabilities.accountCount = liabilities.accounts.length;
      }

      const currentYearProfit = adjustments.profit;
      const yearBeginningProfit = adjustments.yearBeginningProfit || 0;
      const compareYearProfit = adjustments.compareProfit;

      // 计算总额（所有者权益需要加上未结转利润）
      const assetsTotal = this.roundAmount(assets.totalBalance / unit);
      const liabilitiesTotal = this.roundAmount(liabilities.totalBalance / unit);
      const equityBeforeProfit = this.roundAmount(equity.totalBalance / unit);
      const currentYearProfitAmount = this.roundAmount(currentYearProfit / unit);
      const equityTotal = this.roundAmount(equityBeforeProfit + currentYearProfitAmount);
      const liabilitiesAndEquityTotal = this.roundAmount(liabilitiesTotal + equityTotal);

      const assetsYearBeginningTotal = this.roundAmount(
        (assets.totalYearBeginningBalance || 0) / unit
      );
      const liabilitiesYearBeginningTotal = this.roundAmount(
        (liabilities.totalYearBeginningBalance || 0) / unit
      );
      const equityYearBeginningTotal = this.roundAmount(
        ((equity.totalYearBeginningBalance || 0) + yearBeginningProfit) / unit
      );

      // 平衡验证（会计恒等式：资产 = 负债 + 所有者权益）
      const balanceDifference = Math.abs(assetsTotal - liabilitiesAndEquityTotal);
      const isBalanced = balanceDifference < 0.01;

      if (!isBalanced) {
        logger.warn('资产负债表不平衡', {
          assetsTotal,
          liabilitiesAndEquityTotal,
          difference: balanceDifference,
        });
      }

      // 将未结转利润添加到权益科目列表
      const equityAccountsWithProfit = [...equity.accounts];
      equityAccountsWithProfit.push({
        id: 'current-year-profit',
        code: 'CYP',
        name: '未结转利润',
        type: '所有者权益',
        currentBalance: currentYearProfit,
        yearBeginningBalance: yearBeginningProfit,
        compareBalance: compareYearProfit,
        isCalculated: true,
      });

      const reportAccountGroups = await this.getReportAccountGroups();

      // 构建标准资产负债表结构
      const balanceSheet = {
        reportInfo: this.formatReportInfo({ reportDate, compareDate, unit }),
        reclassifications: reclassifications.summary,
        summary: {
          assetsTotal,
          liabilitiesTotal,
          equityTotal,
          equityBeforeProfit,
          currentYearProfit: currentYearProfitAmount,
          unclosedProfit: currentYearProfitAmount,
          liabilitiesAndEquityTotal,
          assetsYearBeginningTotal,
          liabilitiesYearBeginningTotal,
          equityYearBeginningTotal,
          liabilitiesAndEquityYearBeginningTotal: this.roundAmount(
            liabilitiesYearBeginningTotal + equityYearBeginningTotal
          ),
          isBalanced,
          balanceDifference: this.roundAmount(balanceDifference),
          calculationTime: Date.now() - startTime,
        },
        assets: {
          title: '资产',
          code: 'ASSETS',
          totalAmount: assetsTotal,
          yearBeginningAmount: assetsYearBeginningTotal,
          totalYearBeginningAmount: assetsYearBeginningTotal,
          totalCompareAmount: compareDate
            ? this.roundAmount(assets.totalCompareBalance / unit)
            : null,
          accountCount: assets.accountCount,
          items: this.formatAccountsForReport(assets.accounts, unit),
          subCategories: this.categorizeAssets(assets.accounts, unit, reportAccountGroups),
        },
        liabilities: {
          title: '负债',
          code: 'LIABILITIES',
          totalAmount: liabilitiesTotal,
          yearBeginningAmount: liabilitiesYearBeginningTotal,
          totalYearBeginningAmount: liabilitiesYearBeginningTotal,
          totalCompareAmount: compareDate
            ? this.roundAmount(liabilities.totalCompareBalance / unit)
            : null,
          accountCount: liabilities.accountCount,
          items: this.formatAccountsForReport(liabilities.accounts, unit),
          subCategories: this.categorizeLiabilities(
            liabilities.accounts,
            unit,
            reportAccountGroups
          ),
        },
        equity: {
          title: '所有者权益',
          code: 'EQUITY',
          totalAmount: equityTotal,
          yearBeginningAmount: equityYearBeginningTotal,
          totalYearBeginningAmount: equityYearBeginningTotal,
          totalCompareAmount: compareDate
            ? this.roundAmount((equity.totalCompareBalance + (compareYearProfit || 0)) / unit)
            : null,
          accountCount: equity.accountCount + 1, // 包含本年利润
          items: this.formatAccountsForReport(equityAccountsWithProfit, unit),
          subCategories: this.categorizeEquity(equityAccountsWithProfit, unit, reportAccountGroups),
        },
      };

      logger.info('资产负债表生成完成', {
        reportDate,
        assetsTotal,
        liabilitiesTotal,
        equityTotal,
        currentYearProfit: currentYearProfitAmount,
        isBalanced,
        calculationTime: balanceSheet.summary.calculationTime,
      });

      return balanceSheet;
    } catch (error) {
      logger.error('生成资产负债表失败:', {
        reportDate,
        compareDate,
        unit,
        error: error.message,
        stack: error.stack,
      });
      throw new Error(`生成资产负债表失败: ${error.message}`, { cause: error });
    }
  },

  /**
   * 资产分类
   * @param {Array} assets 资产科目数组
   * @param {number} unit 金额单位
   * @returns {Object} 分类后的资产
   */
  categorizeAssets(assets, unit, accountGroups = {}) {
    const categories = {
      currentAssets: { title: '流动资产', items: [], total: 0, yearBeginningTotal: 0 },
      nonCurrentAssets: { title: '非流动资产', items: [], total: 0, yearBeginningTotal: 0 },
    };

    assets.forEach((asset) => {
      const amount = this.roundAmount(asset.currentBalance / unit);
      const yearBeginningAmount =
        asset.yearBeginningBalance !== null && asset.yearBeginningBalance !== undefined
          ? this.roundAmount(asset.yearBeginningBalance / unit)
          : 0;
      const item = {
        code: asset.code,
        name: asset.name,
        amount,
        yearBeginningAmount,
        compareAmount:
          asset.compareBalance !== null && asset.compareBalance !== undefined
            ? this.roundAmount(asset.compareBalance / unit)
            : null,
      };

      if (
        asset.isProductionAsset ||
        asset.isCurrentAsset ||
        this.codeMatchesConfiguredPrefixes(asset.code, accountGroups.currentAssets)
      ) {
        categories.currentAssets.items.push(item);
        categories.currentAssets.total = this.roundAmount(categories.currentAssets.total + amount);
        categories.currentAssets.yearBeginningTotal = this.roundAmount(
          categories.currentAssets.yearBeginningTotal + yearBeginningAmount
        );
      } else {
        categories.nonCurrentAssets.items.push(item);
        categories.nonCurrentAssets.total = this.roundAmount(
          categories.nonCurrentAssets.total + amount
        );
        categories.nonCurrentAssets.yearBeginningTotal = this.roundAmount(
          categories.nonCurrentAssets.yearBeginningTotal + yearBeginningAmount
        );
      }
    });

    return categories;
  },

  /**
   * 负债分类
   * @param {Array} liabilities 负债科目数组
   * @param {number} unit 金额单位
   * @returns {Object} 分类后的负债
   */
  categorizeLiabilities(liabilities, unit, accountGroups = {}) {
    const categories = {
      currentLiabilities: { title: '流动负债', items: [], total: 0, yearBeginningTotal: 0 },
      nonCurrentLiabilities: { title: '非流动负债', items: [], total: 0, yearBeginningTotal: 0 },
    };

    liabilities.forEach((liability) => {
      const amount = this.roundAmount(liability.currentBalance / unit);
      const yearBeginningAmount =
        liability.yearBeginningBalance !== null && liability.yearBeginningBalance !== undefined
          ? this.roundAmount(liability.yearBeginningBalance / unit)
          : 0;
      const item = {
        code: liability.code,
        name: liability.name,
        amount,
        yearBeginningAmount,
        compareAmount:
          liability.compareBalance !== null && liability.compareBalance !== undefined
            ? this.roundAmount(liability.compareBalance / unit)
            : null,
      };

      if (
        liability.isCurrentLiability ||
        this.codeMatchesConfiguredPrefixes(liability.code, accountGroups.currentLiabilities)
      ) {
        categories.currentLiabilities.items.push(item);
        categories.currentLiabilities.total = this.roundAmount(
          categories.currentLiabilities.total + amount
        );
        categories.currentLiabilities.yearBeginningTotal = this.roundAmount(
          categories.currentLiabilities.yearBeginningTotal + yearBeginningAmount
        );
      } else {
        categories.nonCurrentLiabilities.items.push(item);
        categories.nonCurrentLiabilities.total = this.roundAmount(
          categories.nonCurrentLiabilities.total + amount
        );
        categories.nonCurrentLiabilities.yearBeginningTotal = this.roundAmount(
          categories.nonCurrentLiabilities.yearBeginningTotal + yearBeginningAmount
        );
      }
    });

    return categories;
  },

  /**
   * 所有者权益分类
   * @param {Array} equity 权益科目数组
   * @param {number} unit 金额单位
   * @returns {Object} 分类后的权益
   */
  categorizeEquity(equity, unit, accountGroups = {}) {
    const categories = {
      paidInCapital: { title: '实收资本', items: [], total: 0, yearBeginningTotal: 0 },
      retainedEarnings: { title: '留存收益', items: [], total: 0, yearBeginningTotal: 0 },
      other: { title: '其他权益', items: [], total: 0, yearBeginningTotal: 0 },
    };

    equity.forEach((equityItem) => {
      const amount = this.roundAmount(equityItem.currentBalance / unit);
      const yearBeginningAmount =
        equityItem.yearBeginningBalance !== null && equityItem.yearBeginningBalance !== undefined
          ? this.roundAmount(equityItem.yearBeginningBalance / unit)
          : 0;
      const item = {
        code: equityItem.code,
        name: equityItem.name,
        amount,
        yearBeginningAmount,
        compareAmount:
          equityItem.compareBalance !== null && equityItem.compareBalance !== undefined
            ? this.roundAmount(equityItem.compareBalance / unit)
            : null,
      };

      if (this.codeMatchesConfiguredPrefixes(equityItem.code, accountGroups.paidInCapital)) {
        categories.paidInCapital.items.push(item);
        categories.paidInCapital.total = this.roundAmount(categories.paidInCapital.total + amount);
        categories.paidInCapital.yearBeginningTotal = this.roundAmount(
          categories.paidInCapital.yearBeginningTotal + yearBeginningAmount
        );
      } else if (
        this.codeMatchesConfiguredPrefixes(equityItem.code, accountGroups.retainedEarnings) ||
        equityItem.isCalculated
      ) {
        categories.retainedEarnings.items.push(item);
        categories.retainedEarnings.total = this.roundAmount(
          categories.retainedEarnings.total + amount
        );
        categories.retainedEarnings.yearBeginningTotal = this.roundAmount(
          categories.retainedEarnings.yearBeginningTotal + yearBeginningAmount
        );
      } else {
        categories.other.items.push(item);
        categories.other.total = this.roundAmount(categories.other.total + amount);
        categories.other.yearBeginningTotal = this.roundAmount(
          categories.other.yearBeginningTotal + yearBeginningAmount
        );
      }
    });

    return categories;
  },
};
