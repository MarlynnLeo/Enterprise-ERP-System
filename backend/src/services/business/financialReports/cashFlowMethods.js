/**
 * FinancialReportsService — cashFlow methods (mixin)
 * @module financialReports/cashFlowMethods
 */

const runtime = require('./runtime');
const { db, logger, accountingConfig } = runtime;
const { loadProfitLossAccountCategories } = require('../../../utils/finance/profitLossAccounts');
const {
  loadCashSettlementSources,
  classifyCashSettlement,
  invoiceNumberOf,
} = require('./cashFlowSettlementSources');
const { loadSettlementInvoiceLinks } = require('./cashFlowBusinessSources');

module.exports = {
  /**
   * 生成标准现金流量表（间接法）
   * @param {string} startDate 开始日期 (YYYY-MM-DD)
   * @param {string} endDate 结束日期 (YYYY-MM-DD)
   * @param {string} compareStartDate 对比开始日期（可选）
   * @param {string} compareEndDate 对比结束日期（可选）
   * @param {number} unit 金额单位（1=元, 1000=千元, 10000=万元）
   * @returns {Object} 现金流量表数据
   */
  async generateCashFlowStatement(
    startDate,
    endDate,
    compareStartDate = null,
    compareEndDate = null,
    unit = 1
  ) {
    try {
      logger.info('开始生成现金流量表', {
        startDate,
        endDate,
        compareStartDate,
        compareEndDate,
        unit,
      });
      const connection = await db.pool.getConnection();

      try {
        // 1. 计算净利润（从利润表）
        const incomeData = await this.calculatePeriodAmount('收入', startDate, endDate);
        const costData = await this.calculatePeriodAmount('成本', startDate, endDate);
        const expenseData = await this.calculatePeriodAmount('费用', startDate, endDate);
        const netProfit = incomeData.totalAmount - costData.totalAmount - expenseData.totalAmount;

        // 3. 获取资产负债表项目的期初期末余额用于计算变动
        const accountCodes = await this.getCashFlowAccountCodes();

        // 4. 按凭证计算经营性往来和非现金调整，不能只取 AR/AP/存货余额。
        const operatingAdjustments = await this.getCashFlowOperatingAdjustments(
          connection,
          startDate,
          endDate,
          accountCodes
        );

        // 投资和筹资按已过账现金分录识别，转固、折旧、债转股等非现金变动不构成现金流。
        const cashMovements = await this.getCashFlowCashMovements(
          connection,
          startDate,
          endDate,
          accountCodes
        );
        for (const group of ['investing', 'loans', 'capital']) {
          for (const direction of ['inflow', 'outflow']) {
            cashMovements[group][direction] +=
              operatingAdjustments.settlementCashMovements[group][direction];
          }
        }

        // 5. 构建现金流量表数据
        const reportData = [];
        let rowNum = 1;

        // 一、经营活动产生的现金流量
        reportData.push({
          id: 'operating-header',
          name: '一、经营活动产生的现金流量',
          code: 'OPERATING',
          rowNum: null,
          amount: null,
          compareAmount: null,
          level: 0,
          isHeader: true,
        });

        // 净利润
        reportData.push({
          id: 'net-profit',
          name: '净利润',
          code: 'NET_PROFIT',
          rowNum: rowNum++,
          amount: this.roundAmount(netProfit / unit),
          compareAmount: null,
          level: 1,
        });

        // 加：资产减值准备
        reportData.push({
          id: 'depreciation',
          name: '加：资产折旧、摊销',
          code: 'DEPRECIATION',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.depreciation / unit),
          compareAmount: null,
          level: 1,
        });

        // 经营性应收项目的减少
        reportData.push({
          id: 'receivables-decrease',
          name: '经营性应收项目的减少（增加以"-"号填列）',
          code: 'RECEIVABLES_CHANGE',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.receivables / unit),
          compareAmount: null,
          level: 1,
        });

        // 存货的减少
        reportData.push({
          id: 'inventory-decrease',
          name: '存货的减少（增加以"-"号填列）',
          code: 'INVENTORY_CHANGE',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.inventory / unit),
          compareAmount: null,
          level: 1,
        });

        // 经营性应付项目的增加
        reportData.push({
          id: 'payables-increase',
          name: '经营性应付项目的增加（减少以"-"号填列）',
          code: 'PAYABLES_CHANGE',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.payables / unit),
          compareAmount: null,
          level: 1,
        });

        reportData.push({
          id: 'taxes-increase',
          name: '应交税费的增加（减少以"-"号填列）',
          code: 'TAXES_CHANGE',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.taxes / unit),
          compareAmount: null,
          level: 1,
        });
        reportData.push({
          id: 'noncash-nonoperating',
          name: '非现金投资、筹资业务及处置损益调整',
          code: 'NONCASH_NONOPERATING',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.noncashNonOperating / unit),
          compareAmount: null,
          level: 1,
        });

        reportData.push({
          id: 'nonoperating-settlements',
          name: '投资、筹资往来结算调整',
          code: 'NONOPERATING_SETTLEMENTS',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingAdjustments.nonOperatingSettlements / unit),
          compareAmount: null,
          level: 1,
        });
        if (operatingAdjustments.unclassifiedSettlements !== 0) {
          reportData.push({
            id: 'unclassified-settlements',
            name: '用途待核对往来收付（暂不计入经营活动）',
            code: 'UNCLASSIFIED_SETTLEMENTS',
            rowNum: rowNum++,
            amount: this.roundAmount(operatingAdjustments.unclassifiedSettlements / unit),
            compareAmount: null,
            level: 1,
            isWarning: true,
          });
        }

        const fxEffectOnCash = operatingAdjustments.fxEffectOnCash || 0;
        if (fxEffectOnCash !== 0) {
          reportData.push({
            id: 'fx-unrealized-adjustment',
            name: '财务费用（期末货币资金未实现汇兑损益调整）',
            code: 'FX_UNREALIZED_ADJUSTMENT',
            rowNum: rowNum++,
            amount: this.roundAmount(-fxEffectOnCash / unit),
            compareAmount: null,
            level: 1,
          });
        }

        // 各项调整都有对应分录，禁止用总账现金差额倒挤经营现金流。
        const operatingCashFlow =
          netProfit +
          operatingAdjustments.depreciation +
          operatingAdjustments.receivables +
          operatingAdjustments.inventory +
          operatingAdjustments.payables +
          operatingAdjustments.taxes +
          operatingAdjustments.noncashNonOperating +
          operatingAdjustments.nonOperatingSettlements +
          operatingAdjustments.unclassifiedSettlements -
          fxEffectOnCash;
        reportData.push({
          id: 'operating-total',
          name: '经营活动产生的现金流量净额',
          code: 'OPERATING_NET',
          rowNum: rowNum++,
          amount: this.roundAmount(operatingCashFlow / unit),
          compareAmount: null,
          level: 0,
          isTotal: true,
        });

        // 二、投资活动产生的现金流量
        reportData.push({
          id: 'investing-header',
          name: '二、投资活动产生的现金流量',
          code: 'INVESTING',
          rowNum: null,
          amount: null,
          compareAmount: null,
          level: 0,
          isHeader: true,
        });

        // 购建固定资产等支付的现金
        reportData.push({
          id: 'fixed-asset-purchase',
          name: '购建固定资产、无形资产支付的现金',
          code: 'FIXED_ASSET_PURCHASE',
          rowNum: rowNum++,
          amount: this.roundAmount(-cashMovements.investing.outflow / unit),
          compareAmount: null,
          level: 1,
        });

        // 处置固定资产等收回的现金
        reportData.push({
          id: 'fixed-asset-disposal',
          name: '处置固定资产、无形资产收回的现金',
          code: 'FIXED_ASSET_DISPOSAL',
          rowNum: rowNum++,
          amount: this.roundAmount(cashMovements.investing.inflow / unit),
          compareAmount: null,
          level: 1,
        });

        const investingCashFlow = cashMovements.investing.inflow - cashMovements.investing.outflow;
        reportData.push({
          id: 'investing-total',
          name: '投资活动产生的现金流量净额',
          code: 'INVESTING_NET',
          rowNum: rowNum++,
          amount: this.roundAmount(investingCashFlow / unit),
          compareAmount: null,
          level: 0,
          isTotal: true,
        });

        // 三、筹资活动产生的现金流量
        reportData.push({
          id: 'financing-header',
          name: '三、筹资活动产生的现金流量',
          code: 'FINANCING',
          rowNum: null,
          amount: null,
          compareAmount: null,
          level: 0,
          isHeader: true,
        });

        // 取得借款收到的现金
        const loanIncrease = cashMovements.loans.inflow;
        reportData.push({
          id: 'loan-received',
          name: '取得借款收到的现金',
          code: 'LOAN_RECEIVED',
          rowNum: rowNum++,
          amount: this.roundAmount(loanIncrease / unit),
          compareAmount: null,
          level: 1,
        });

        // 偿还债务支付的现金
        const loanRepaid = cashMovements.loans.outflow;
        reportData.push({
          id: 'loan-repaid',
          name: '偿还债务支付的现金',
          code: 'LOAN_REPAID',
          rowNum: rowNum++,
          amount: this.roundAmount(-loanRepaid / unit),
          compareAmount: null,
          level: 1,
        });

        // 吸收投资收到的现金
        reportData.push({
          id: 'capital-received',
          name: '吸收投资及退还投资的现金净额',
          code: 'CAPITAL_RECEIVED',
          rowNum: rowNum++,
          amount: this.roundAmount(
            (cashMovements.capital.inflow - cashMovements.capital.outflow) / unit
          ),
          compareAmount: null,
          level: 1,
        });

        const financingCashFlow =
          loanIncrease - loanRepaid + cashMovements.capital.inflow - cashMovements.capital.outflow;
        reportData.push({
          id: 'financing-total',
          name: '筹资活动产生的现金流量净额',
          code: 'FINANCING_NET',
          rowNum: rowNum++,
          amount: this.roundAmount(financingCashFlow / unit),
          compareAmount: null,
          level: 0,
          isTotal: true,
        });

        if (fxEffectOnCash !== 0) {
          reportData.push({
            id: 'fx-effect-on-cash',
            name: '四、汇率变动对现金及现金等价物的影响',
            code: 'FX_EFFECT_ON_CASH',
            rowNum: rowNum++,
            amount: this.roundAmount(fxEffectOnCash / unit),
            compareAmount: null,
            level: 0,
          });
        }

        // 四、现金及现金等价物净增加额
        const classifiedCashFlow =
          operatingCashFlow + investingCashFlow + financingCashFlow + fxEffectOnCash;
        const [sy, sm, sd] = String(startDate).slice(0, 10).split('-').map(Number);
        const prevEndDt = new Date(Date.UTC(sy, (sm || 1) - 1, (sd || 1) - 1));
        const prevEndDateStr = prevEndDt.toISOString().slice(0, 10);
        const beginningCash = await this.getCashBalance(connection, prevEndDateStr, accountCodes);
        const midPeriodOpeningCash = await this.getMidPeriodOpeningCash(
          connection,
          startDate,
          endDate,
          accountCodes
        );
        const endingCash = await this.getCashBalance(connection, endDate, accountCodes);
        const effectiveBeginningCash = beginningCash + midPeriodOpeningCash;
        const totalCashFlow = endingCash - effectiveBeginningCash;
        const reconciliationDifference = this.roundAmount(totalCashFlow - classifiedCashFlow);
        const ambiguousEntryIds = [
          ...new Set([
            ...cashMovements.ambiguousEntryIds,
            ...operatingAdjustments.ambiguousEntryIds,
          ]),
        ];
        const isReconciled =
          Math.abs(reconciliationDifference) < 0.01 && ambiguousEntryIds.length === 0;
        if (!isReconciled) {
          reportData.push({
            id: 'cash-reconciliation',
            name: '现金流分类与总账差额（待核对）',
            code: 'CASH_RECONCILIATION',
            rowNum: rowNum++,
            amount: this.roundAmount(reconciliationDifference / unit),
            compareAmount: null,
            level: 0,
            isWarning: true,
          });
        }
        reportData.push({
          id: 'cash-increase',
          name: '四、现金及现金等价物净增加额',
          code: 'CASH_NET_INCREASE',
          rowNum: rowNum++,
          amount: this.roundAmount(totalCashFlow / unit),
          compareAmount: null,
          level: 0,
          isTotal: true,
        });

        // 获取期初现金余额（含建账期初）
        reportData.push({
          id: 'cash-beginning',
          name: '加：期初现金及现金等价物余额',
          code: 'CASH_BEGINNING',
          rowNum: rowNum++,
          amount: this.roundAmount(effectiveBeginningCash / unit),
          compareAmount: null,
          level: 0,
        });

        reportData.push({
          id: 'cash-ending',
          name: '五、期末现金及现金等价物余额',
          code: 'CASH_ENDING',
          rowNum: rowNum++,
          amount: this.roundAmount(endingCash / unit),
          compareAmount: null,
          level: 0,
          isTotal: true,
        });

        logger.info('现金流量表生成完成', {
          startDate,
          endDate,
          operatingCashFlow: this.roundAmount(operatingCashFlow / unit),
          investingCashFlow: this.roundAmount(investingCashFlow / unit),
          financingCashFlow: this.roundAmount(financingCashFlow / unit),
        });

        return {
          reportInfo: this.formatReportInfo({
            startDate,
            endDate,
            compareStartDate,
            compareEndDate,
            unit,
          }),
          summary: {
            operatingCashFlow: this.roundAmount(operatingCashFlow / unit),
            investingCashFlow: this.roundAmount(investingCashFlow / unit),
            financingCashFlow: this.roundAmount(financingCashFlow / unit),
            fxEffectOnCash: this.roundAmount(fxEffectOnCash / unit),
            netCashIncrease: this.roundAmount(totalCashFlow / unit),
            beginningCash: this.roundAmount(effectiveBeginningCash / unit),
            endingCash: this.roundAmount(endingCash / unit),
            reconciliationDifference: this.roundAmount(reconciliationDifference / unit),
            isReconciled,
            ambiguousEntryIds,
            noncashAdjustmentEntryIds: operatingAdjustments.noncashAdjustmentEntryIds,
            settlementClassificationEntryIds: operatingAdjustments.settlementClassificationEntryIds,
          },
          items: reportData,
        };
      } finally {
        connection.release();
      }
    } catch (error) {
      logger.error('生成现金流量表失败:', error);
      throw error;
    }
  },

  async getCashFlowAccountCodes() {
    return {
      depreciation: await this.getConfiguredAccountCodes(['ACCUMULATED_DEPRECIATION']),
      amortization: await this.getConfiguredAccountCodes(['ACCUMULATED_AMORTIZATION']),
      receivables: await this.getConfiguredAccountCodes([
        'ACCOUNTS_RECEIVABLE',
        'BAD_DEBT_ALLOWANCE',
        'PREPAYMENTS',
        'OTHER_RECEIVABLES',
      ]),
      invoiceSettlements: await this.getConfiguredAccountCodes([
        'ACCOUNTS_RECEIVABLE',
        'ACCOUNTS_PAYABLE',
      ]),
      grir: await this.getConfiguredAccountCodes(['GR_IR']),
      inventory: [
        ...(await this.getConfiguredAccountCodes([
          'MATERIAL_PURCHASE',
          'RAW_MATERIALS',
          'INVENTORY_GOODS',
          'FINISHED_GOODS',
          'WORK_IN_PROCESS',
          'WIP',
          'OUTSOURCED_MATERIALS',
          'INVENTORY',
          'PRODUCTION_COST',
          'MANUFACTURING_EXPENSE',
        ])),
        '4001',
        '4101',
      ],
      payables: await this.getConfiguredAccountCodes([
        'ACCOUNTS_PAYABLE',
        'ADVANCE_RECEIPTS',
        'EMPLOYEE_PAYABLE',
        'OTHER_PAYABLES',
      ]),
      taxes: await this.getConfiguredAccountCodes([
        'TAX_PAYABLE',
        'VAT_INPUT_TAX',
        'VAT_OUTPUT_TAX',
        'VAT_PAYABLE',
      ]),
      fixedAssets: await this.getConfiguredAccountCodes(['FIXED_ASSETS']),
      fixedAssetImpairment: await this.getConfiguredAccountCodes([
        'FIXED_ASSET_IMPAIRMENT_ALLOWANCE',
      ]),
      intangibleAssets: await this.getConfiguredAccountCodes(['INTANGIBLE_ASSETS']),
      constructionInProgress: await this.getConfiguredAccountCodes(['CONSTRUCTION_IN_PROGRESS']),
      fixedAssetClearing: await this.getConfiguredAccountCodes(['FIXED_ASSET_CLEARING']),
      shortLoans: await this.getConfiguredAccountCodes(['SHORT_TERM_LOANS']),
      longLoans: await this.getConfiguredAccountCodes(['LONG_TERM_LOANS']),
      paidInCapital: await this.getConfiguredAccountCodes([
        'PAID_IN_CAPITAL',
        'CAPITAL_RESERVE',
        'RETAINED_EARNINGS',
      ]),
      cashEquivalents: await this.getConfiguredAccountCodes([
        'CASH',
        'BANK_DEPOSIT',
        'OTHER_MONETARY_ASSETS',
      ]),
    };
  },

  /**
   * 间接法调整取自已过账分录的借贷净额，避免科目借贷方向、期初导入或
   * 折旧绝对值掩盖冲回。非现金投资/筹资分录按凭证剔除，保留可追溯 ID。
   */
  async getCashFlowOperatingAdjustments(connection, startDate, endDate, accountCodes) {
    const categories = await loadProfitLossAccountCategories(connection, accountingConfig, db);
    const [rows] = await connection.execute(
      `SELECT e.id AS entry_id, e.document_type, e.document_number, ei.account_id, ei.invoice_number, a.account_code,
              ei.debit_amount, ei.credit_amount
       FROM gl_entries e
       JOIN gl_entry_items ei ON ei.entry_id = e.id
       JOIN gl_accounts a ON a.id = ei.account_id
       WHERE e.is_posted = 1 AND e.entry_date BETWEEN ? AND ?
         AND COALESCE(e.document_type, '') NOT IN ('profit_loss_transfer', 'year_end_transfer', '损益结转', '年度结转')
       ORDER BY e.id, ei.line_number`,
      [startDate, endDate]
    );
    const settlementSources = await loadCashSettlementSources(
      connection,
      endDate,
      accountCodes,
      categories
    );
    const groups = {
      depreciation: [...(accountCodes.depreciation || []), ...(accountCodes.amortization || [])],
      receivables: accountCodes.receivables || [],
      inventory: accountCodes.inventory || [],
      payables: accountCodes.payables || [],
      taxes: accountCodes.taxes || [],
    };
    const nonOperatingCodes = [
      'fixedAssets',
      'fixedAssetImpairment',
      'intangibleAssets',
      'constructionInProgress',
      'fixedAssetClearing',
      'shortLoans',
      'longLoans',
      'paidInCapital',
    ].flatMap((key) => accountCodes[key] || []);
    const matches = (code, prefixes) =>
      prefixes.some((prefix) => String(code).startsWith(String(prefix)));
    const empty = () => ({ depreciation: 0, receivables: 0, inventory: 0, payables: 0, taxes: 0 });
    const entries = new Map();
    for (const row of rows) {
      const cents =
        Math.round(Number(row.debit_amount || 0) * 100) -
        Math.round(Number(row.credit_amount || 0) * 100);
      if (!cents) continue;
      const isFxCashRevalRow = /^(R-)?FXRC-/.test(String(row.document_number || ''));
      const entry = entries.get(row.entry_id) || {
        ...empty(),
        cash: 0,
        hasCashLine: false,
        profit: 0,
        nonOperating: false,
        isFxCashRevaluation: isFxCashRevalRow,
        settlementLines: [],
        otherNonSettlement: false,
      };
      if (isFxCashRevalRow) {
        entry.isFxCashRevaluation = true;
      }
      if (matches(row.account_code, accountCodes.cashEquivalents || [])) {
        entry.cash += cents;
        entry.hasCashLine = true;
      } else {
        const category = categories.get(Number(row.account_id));
        if (['income', 'cost', 'expense'].includes(category)) {
          entry.profit -= cents;
          entry.otherNonSettlement = true;
        }
        // 损益科目优先，避免旧科目体系的收入 5001 被 WIP 前缀重复计入。
        else {
          const group = Object.keys(groups).find((key) => matches(row.account_code, groups[key]));
          if (group) entry[group] -= cents;
          if (matches(row.account_code, nonOperatingCodes)) entry.nonOperating = true;
          if (group === 'receivables' || group === 'payables') {
            entry.settlementLines.push({
              accountId: Number(row.account_id),
              invoiceNumber: invoiceNumberOf(row),
              requiresSource: matches(row.account_code, accountCodes.invoiceSettlements || []),
              group,
            });
          } else entry.otherNonSettlement = true;
        }
      }
      entries.set(row.entry_id, entry);
    }
    const total = {
      ...empty(),
      fxEffectOnCash: 0,
      noncashNonOperating: 0,
      nonOperatingSettlements: 0,
      unclassifiedSettlements: 0,
      ambiguousEntryIds: [],
      noncashAdjustmentEntryIds: [],
      settlementClassificationEntryIds: [],
      settlementCashMovements: {
        investing: { inflow: 0, outflow: 0 },
        loans: { inflow: 0, outflow: 0 },
        capital: { inflow: 0, outflow: 0 },
      },
    };
    for (const [entryId, entry] of entries) {
      if (entry.isFxCashRevaluation && entry.hasCashLine) {
        total.fxEffectOnCash += entry.cash;
      }
      const adjustment = Object.keys(groups).reduce((sum, key) => {
        total[key] += entry[key];
        return sum + entry[key];
      }, 0);
      if (!entry.hasCashLine && entry.nonOperating) {
        // 例如转固/折旧资本化/报废/债转股，凭证没有现金分录，其损益与
        // 营运资本影响必须剔除。这里使用该凭证的实际分录，不使用报表差额。
        total.noncashNonOperating -= entry.profit + adjustment;
        if (entry.profit + adjustment) total.noncashAdjustmentEntryIds.push(entryId);
        // 赊购资产等混合往来还需原业务现金流用途，不能把后续 AP 支付默认为经营。
        const identifiedSettlement =
          entry.settlementLines.length > 0 &&
          !entry.taxes &&
          !entry.inventory &&
          entry.settlementLines.every(
            (line) =>
              line.invoiceNumber &&
              settlementSources.get(line.accountId)?.named.get(line.invoiceNumber)
          );
        if (
          (entry.receivables || entry.payables || entry.taxes || entry.inventory) &&
          !identifiedSettlement
        ) {
          total.ambiguousEntryIds.push(entryId);
        }
      }
    }
    const linkedInvoices = [...entries.values()].some(
      (entry) =>
        entry.hasCashLine &&
        entry.settlementLines.some((line) => line.requiresSource && !line.invoiceNumber)
    )
      ? await loadSettlementInvoiceLinks(connection, startDate, endDate)
      : new Map();
    for (const [entryId, entry] of entries) {
      const settlement = classifyCashSettlement(
        entry,
        settlementSources,
        linkedInvoices.get(entryId)
      );
      if (!settlement) continue;
      const adjustment = Object.keys(groups).reduce((sum, key) => sum + entry[key], 0);
      if (settlement.group) {
        total.nonOperatingSettlements -= entry.profit + adjustment;
        total.settlementCashMovements[settlement.group][entry.cash > 0 ? 'inflow' : 'outflow'] +=
          Math.abs(entry.cash) / 100;
        total.settlementClassificationEntryIds.push(entryId);
      } else {
        total.unclassifiedSettlements -= entry.profit + adjustment;
        total.ambiguousEntryIds.push(entryId);
      }
    }
    for (const key of [
      ...Object.keys(groups),
      'fxEffectOnCash',
      'noncashNonOperating',
      'nonOperatingSettlements',
      'unclassifiedSettlements',
    ])
      total[key] /= 100;
    return total;
  },

  async getCashFlowCashMovements(connection, startDate, endDate, accountCodes) {
    const cashCodes = (accountCodes.cashEquivalents || []).filter(Boolean).map(String);
    if (cashCodes.length === 0) throw new Error('未配置现金及现金等价物科目');
    const [rows] = await connection.execute(
      `SELECT e.id AS entry_id, a.account_code, ei.debit_amount, ei.credit_amount
       FROM gl_entries e
       JOIN gl_entry_items ei ON ei.entry_id = e.id
       JOIN gl_accounts a ON a.id = ei.account_id
       WHERE e.is_posted = 1 AND e.entry_date BETWEEN ? AND ?
         AND EXISTS (
           SELECT 1 FROM gl_entry_items ci JOIN gl_accounts ca ON ca.id = ci.account_id
           WHERE ci.entry_id = e.id AND (${cashCodes.map(() => 'ca.account_code LIKE ?').join(' OR ')})
         )
       ORDER BY e.id, ei.line_number`,
      [startDate, endDate, ...cashCodes.map((code) => `${code}%`)]
    );
    const groups = {
      investing: [
        'fixedAssets',
        'intangibleAssets',
        'constructionInProgress',
        'fixedAssetClearing',
      ],
      loans: ['shortLoans', 'longLoans'],
      capital: ['paidInCapital'],
    };
    const matches = (code, prefixes) =>
      prefixes.some((prefix) => String(code).startsWith(String(prefix)));
    const entries = new Map();
    for (const row of rows) {
      const cents =
        Math.round(Number(row.debit_amount || 0) * 100) -
        Math.round(Number(row.credit_amount || 0) * 100);
      if (cents === 0) continue;
      const entry = entries.get(row.entry_id) || { cash: 0, groups: new Set() };
      if (matches(row.account_code, cashCodes)) {
        entry.cash += cents;
      } else {
        const group = Object.keys(groups).find((name) =>
          matches(
            row.account_code,
            groups[name].flatMap((key) => accountCodes[key] || [])
          )
        );
        entry.groups.add(group || 'other');
      }
      entries.set(row.entry_id, entry);
    }
    const result = {
      investing: { inflow: 0, outflow: 0 },
      loans: { inflow: 0, outflow: 0 },
      capital: { inflow: 0, outflow: 0 },
      ambiguousEntryIds: [],
    };
    for (const [entryId, entry] of entries) {
      if (entry.cash === 0) continue;
      const categories = [...entry.groups];
      // 复合凭证未提供现金流分项时，不按资产余额或金额比例推断现金用途。
      if (categories.length !== 1) {
        if (categories.some((category) => category !== 'other'))
          result.ambiguousEntryIds.push(entryId);
        continue;
      }
      const bucket = result[categories[0]];
      if (bucket) bucket[entry.cash > 0 ? 'inflow' : 'outflow'] += Math.abs(entry.cash) / 100;
    }
    return result;
  },

  /**
   * 获取科目期初期末余额变动
   * @param {Object} connection 数据库连接
   * @param {string} accountType 科目类型
   * @param {string} beginDate 期初日期
   * @param {string} endDate 期末日期
   * @returns {Object} 余额变动数据
   */
  async getBalanceChanges(connection, accountType, beginDate, endDate) {
    try {
      const [accounts] = await connection.execute(
        `SELECT id, account_code, account_name, is_debit
           FROM gl_accounts
           WHERE account_type = ?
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
             )`,
        [accountType, endDate]
      );

      let totalBeginBalance = 0;
      let totalEndBalance = 0;
      const balances = await this.getBatchAccountBalances(
        connection,
        accounts.map((account) => account.id),
        endDate,
        beginDate
      );

      for (const account of accounts) {
        totalBeginBalance += balances.compare[account.id] || 0;
        totalEndBalance += balances.current[account.id] || 0;
      }

      return {
        beginBalance: totalBeginBalance,
        endBalance: totalEndBalance,
        change: totalEndBalance - totalBeginBalance,
      };
    } catch (error) {
      logger.error('获取余额变动失败:', error);
      throw error;
    }
  },

  /**
   * 根据科目代码获取余额变动
   * @param {Object} connection 数据库连接
   * @param {string} accountCode 科目代码
   * @param {string} beginDate 期初日期
   * @param {string} endDate 期末日期
   * @returns {number} 余额变动
   */
  async getAccountChangeByCode(connection, accountCode, beginDate, endDate) {
    return this.getAccountChangeByCodes(connection, [accountCode], beginDate, endDate);
  },

  /**
   * 根据科目代码集合获取余额变动
   * @param {Object} connection 数据库连接
   * @param {string[]} accountCodes 科目代码前缀
   * @param {string} beginDate 期初日期
   * @param {string} endDate 期末日期
   * @returns {number} 余额变动
   */
  async getAccountChangeByCodes(connection, accountCodes, beginDate, endDate) {
    try {
      const codes = [...new Set((accountCodes || []).filter(Boolean).map((code) => String(code)))];
      if (codes.length === 0) {
        return 0;
      }

      const [accounts] = await connection.execute(
        `SELECT id FROM gl_accounts
           WHERE (${codes.map(() => 'account_code LIKE ?').join(' OR ')})
             AND (
               is_active = 1
               OR EXISTS (
                 SELECT 1
                 FROM gl_entry_items gei
                 JOIN gl_entries ge ON ge.id = gei.entry_id
                 WHERE gei.account_id = gl_accounts.id
                   AND ge.is_posted = 1
                   AND ge.entry_date <= ?
                 LIMIT 1
               )
             )`,
        [...codes.map((code) => `${code}%`), endDate]
      );

      if (accounts.length === 0) {
        return 0;
      }

      const balances = await this.getBatchAccountBalances(
        connection,
        accounts.map((account) => account.id),
        endDate,
        beginDate
      );
      return accounts.reduce(
        (total, account) =>
          total + ((balances.current[account.id] || 0) - (balances.compare[account.id] || 0)),
        0
      );
    } catch (error) {
      logger.error('获取科目变动失败:', { accountCodes, error: error.message });
      throw error;
    }
  },

  /**
   * 获取现金及现金等价物余额
   * @param {Object} connection 数据库连接
   * @param {string} date 日期
   * @returns {number} 现金余额
   */
  async getCashBalance(connection, date, preloadedCodes = null) {
    try {
      const accountCodes =
        preloadedCodes?.cashEquivalents || (await this.getCashFlowAccountCodes()).cashEquivalents;

      if (accountCodes.length === 0) {
        throw new Error('未配置现金及现金等价物科目');
      }

      // 获取现金及现金等价物科目
      const [accounts] = await connection.execute(
        `SELECT id FROM gl_accounts
           WHERE (${accountCodes.map(() => 'account_code LIKE ?').join(' OR ')})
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
             )`,
        [...accountCodes.map((code) => `${code}%`), date]
      );

      const balances = await this.getBatchAccountBalances(
        connection,
        accounts.map((account) => account.id),
        date,
        null
      );
      return accounts.reduce((total, account) => total + (balances.current[account.id] || 0), 0);
    } catch (error) {
      logger.error('获取现金余额失败:', error);
      throw error;
    }
  },

  /**
   * 获取期间内（startDate..endDate 含边界）启用的建账期初现金余额，避免建账日当天（如 YYYY-01-01）生成报表时期初现金漏计
   */
  async getMidPeriodOpeningCash(connection, startDate, endDate, preloadedCodes = null) {
    const accountCodes =
      preloadedCodes?.cashEquivalents || (await this.getCashFlowAccountCodes()).cashEquivalents;
    if (!accountCodes || accountCodes.length === 0) {
      return 0;
    }
    const [rows] = await connection.execute(
      `SELECT id as account_id, account_type, is_debit, opening_balance_date,
              COALESCE(opening_debit, 0) as opening_debit,
              COALESCE(opening_credit, 0) as opening_credit
         FROM gl_accounts
        WHERE (${accountCodes.map(() => 'account_code LIKE ?').join(' OR ')})
          AND opening_balance_date >= ?
          AND opening_balance_date <= ?
          AND (COALESCE(opening_debit, 0) <> 0 OR COALESCE(opening_credit, 0) <> 0)`,
      [...accountCodes.map((code) => `${code}%`), startDate, endDate]
    );
    if (!rows || !rows.length) return 0;
    let total = 0;
    for (const row of rows) {
      const seedRow = { ...row, opening_balance_date: null, total_debit: 0, total_credit: 0 };
      const signed =
        typeof this.calculateSignedBalance === 'function'
          ? this.calculateSignedBalance(seedRow, endDate)
          : (row.is_debit ? 1 : -1) * (Number(row.opening_debit || 0) - Number(row.opening_credit || 0));
      total += signed;
    }
    return total;
  },
};
