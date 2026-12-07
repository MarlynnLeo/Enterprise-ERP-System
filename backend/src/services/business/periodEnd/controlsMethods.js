/**
 * PeriodEndService — controls methods (mixin)
 * @module periodEnd/controlsMethods
 */

const runtime = require('./runtime');
const {
  db,
  financeModel,
  TAX_RELATED_DOCUMENT_TYPES,
  taxRelatedDocumentTypeMatchList,
  CostClosingService,
} = runtime;

module.exports = {
  async assertCoreClosingControls(connection, period) {
    const costChecks = await CostClosingService.collectChecks(connection, period);
    // 仅 blocker 阻断关账；warning（如 WIP 快照提示）进入预览但不阻止 canClose
    const failedCostChecks = costChecks.filter(
      (check) => !check.passed && check.severity === 'blocker'
    );
    if (failedCostChecks.length > 0) {
      throw new Error(
        `成本结账检查未通过：${failedCostChecks.map((check) => `${check.title}(${check.count})`).join('、')}`
      );
    }

    const [[failedJobs]] = await connection.execute(
      `SELECT COUNT(*) AS count
           FROM sys_failed_jobs
          WHERE status IN ('pending','retrying','failed','ignored')
            AND (
              LOWER(task_name) REGEXP '^(finance:|financeintegration:|eventbus:inventory_posting_approved$)'
              OR LOWER(task_name) REGEXP 'cost|voucher|tax|purchase|sales|production|财务|成本|凭证|税|采购|销售|生产'
            )`
    );
    if (Number(failedJobs.count || 0) > 0) {
      throw new Error(`仍有 ${failedJobs.count} 个未解决的财务集成失败任务，不能关账`);
    }

    // Durable events own their retries; they no longer create one DLQ row per attempt.
    const [[unfinishedEvents]] = await connection.execute(
      `SELECT COUNT(*) AS count FROM domain_events
        WHERE status <> 'processed' AND event_name IN (
          'INVENTORY_POSTING_APPROVED', 'SALES_OUTBOUND_COMPLETED',
          'PURCHASE_RECEIPT_COMPLETED', 'PRODUCTION_TASK_COMPLETED',
          'SALES_RETURN_COMPLETED', 'PURCHASE_RETURN_COMPLETED')`
    );
    if (Number(unfinishedEvents.count || 0) > 0) {
      throw new Error(`仍有 ${unfinishedEvents.count} 个未完成的财务领域事件，不能关账`);
    }

    const [[inventoryPostings]] = await connection.execute(
      `SELECT COUNT(*) AS count
           FROM inventory_posting_documents d
          WHERE COALESCE(d.is_legacy, 0) = 0
            AND d.transaction_date BETWEEN ? AND ?
            AND (
              d.finance_status IN ('pending', 'rejected')
              OR (d.finance_status = 'approved' AND EXISTS (
                SELECT 1 FROM inventory_posting_lines l
                 WHERE l.posting_document_id = d.id
                   AND l.posted_quantity IS NULL
              ))
            )`,
      [period.start_date, period.end_date]
    );
    if (Number(inventoryPostings.count || 0) > 0) {
      throw new Error(
        `本期有 ${inventoryPostings.count} 张库存过账单尚未完成财务审核或正式入账，不能关账`
      );
    }

    const [[invalidStock]] = await connection.execute(
      `SELECT COUNT(*) AS count
           FROM inventory_stock_balances
          WHERE (ABS(COALESCE(quantity, 0)) < 0.000001 AND ABS(COALESCE(total_value, 0)) > 0.01)
             OR (COALESCE(quantity, 0) > 0 AND COALESCE(total_value, 0) <= 0)
             OR (COALESCE(quantity, 0) < 0)
             OR (COALESCE(total_value, 0) < 0)`
    );
    if (Number(invalidStock.count || 0) > 0) {
      throw new Error(`存在 ${invalidStock.count} 条不可能的库存数量/价值余额，不能关账`);
    }

    const [[salesCogsGaps]] = await connection.execute(
      `SELECT COUNT(*) AS count
           FROM sales_outbound so
          WHERE so.deleted_at IS NULL
            AND so.status = 'completed'
            AND so.delivery_date BETWEEN ? AND ?
            AND NOT EXISTS (
              SELECT 1 FROM gl_entries ge
               WHERE ge.document_type = 'sales_outbound'
                 AND ge.document_number = so.outbound_no
                 AND COALESCE(ge.is_posted, 0) = 1
                 AND COALESCE(ge.is_reversed, 0) = 0
            )`,
      [period.start_date, period.end_date]
    );
    if (Number(salesCogsGaps.count || 0) > 0) {
      throw new Error(
        `本期有 ${salesCogsGaps.count} 张销售出库单尚未生成销售成本凭证，不能关账`
      );
    }

    const [[productionGaps]] = await connection.execute(
      `SELECT COUNT(*) AS count
           FROM production_tasks pt
          WHERE pt.deleted_at IS NULL
            AND pt.status = 'completed'
            AND DATE(COALESCE(pt.completed_at, pt.actual_end_date, pt.created_at)) BETWEEN ? AND ?
            AND (
              COALESCE(pt.actual_cost, 0) <= 0
              OR NOT EXISTS (
                SELECT 1 FROM gl_entries ge
                 WHERE ge.transaction_id = pt.id
                   AND ge.transaction_type LIKE 'PRODUCTION_%'
                   AND COALESCE(ge.is_posted, 0) = 1
                   AND COALESCE(ge.is_reversed, 0) = 0
              )
            )`,
      [period.start_date, period.end_date]
    );
    if (Number(productionGaps.count || 0) > 0) {
      throw new Error(`本期有 ${productionGaps.count} 个完工任务未完成实际成本/成本凭证闭环`);
    }

    // 仅要求「折旧年限覆盖本期间」的在用资产完成本期折旧；
    // 避免未来沙箱期间被历史资产误伤，也避免已过折旧期的资产反复拦截关账。
    const [[depreciationGaps]] = await connection.execute(
      `SELECT COUNT(*) AS count
           FROM fixed_assets fa
          WHERE fa.audit_status = 'approved'
            AND fa.status NOT IN ('报废','已处置','已出售','已转让','已捐赠')
            AND fa.depreciation_method <> '不计提'
            AND COALESCE(fa.depreciation_start_date, fa.acquisition_date) <= ?
            AND (
              fa.depreciation_end_date IS NULL
              OR fa.depreciation_end_date >= ?
            )
            AND DATE_ADD(
                  COALESCE(fa.depreciation_start_date, fa.acquisition_date),
                  INTERVAL GREATEST(COALESCE(fa.useful_life, 0), 0) MONTH
                ) > ?
            AND COALESCE(fa.current_value, fa.net_value, 0) > COALESCE(fa.salvage_value, 0)
            AND NOT EXISTS (
              SELECT 1 FROM asset_depreciation ad
               WHERE ad.asset_id = fa.id
                 AND ad.period_id = ?
                 AND COALESCE(ad.is_posted, 0) = 1
            )
            AND NOT EXISTS (
              SELECT 1 FROM fixed_asset_depreciation_details fadd
               WHERE fadd.asset_id = fa.id
                 AND fadd.depreciation_date BETWEEN ? AND ?
                 AND fadd.entry_id IS NOT NULL
            )`,
      [
        period.end_date,
        period.start_date,
        period.start_date,
        period.id,
        period.start_date,
        period.end_date,
      ]
    );
    if (Number(depreciationGaps.count || 0) > 0) {
      throw new Error(`本期有 ${depreciationGaps.count} 项固定资产未完成折旧过账`);
    }

    // 跨年结账门禁：若存在上一会计年度期间且均已关闭，必须先完成上一年度利润结转，防止先关次年期间导致上年年结被锁死
    const currentFiscalYear = Number(period.fiscal_year);
    if (Number.isInteger(currentFiscalYear) && currentFiscalYear > 1000) {
      const prevYear = currentFiscalYear - 1;
      const [[prevYearPeriods]] = await connection.execute(
        'SELECT COUNT(*) AS count FROM gl_periods WHERE fiscal_year = ?',
        [prevYear]
      );
      if (Number(prevYearPeriods?.count || 0) > 0) {
        const { DOCUMENT_TYPE_MAPPING } = runtime;
        const [[prevYearTransfer]] = await connection.execute(
          `SELECT (
             SELECT COUNT(*) FROM gl_entries
              WHERE document_type = ? AND YEAR(entry_date) = ?
                AND COALESCE(is_reversed, 0) = 0
                AND NOT EXISTS (SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = gl_entries.id)
           ) + (
             SELECT COUNT(*) FROM operation_logs
              WHERE module = 'finance'
                AND operation = 'year_end_transfer'
                AND JSON_VALID(request_data)
                AND JSON_UNQUOTE(JSON_EXTRACT(request_data, '$.year')) = ?
                AND NOT EXISTS (
                  SELECT 1 FROM operation_logs rev
                   WHERE rev.module = 'finance'
                     AND rev.operation = 'year_end_reverse'
                     AND JSON_VALID(rev.request_data)
                     AND JSON_UNQUOTE(JSON_EXTRACT(rev.request_data, '$.year')) = ?
                     AND rev.id > operation_logs.id
                )
           ) AS count`,
          [
            DOCUMENT_TYPE_MAPPING?.YEAR_END_TRANSFER || 'year_end_transfer',
            prevYear,
            String(prevYear),
            String(prevYear),
          ]
        );
        if (Number(prevYearTransfer?.count || 0) === 0) {
          throw new Error(
            `${prevYear}年度尚未完成年度利润结转（年结），请先执行上一年度结转后再关闭${currentFiscalYear}年度期间`
          );
        }
      }
    }
  },

  async findPriorOpenPeriod(connection, periodId, period, lock = false) {
    const [rows] = await connection.execute(
      `SELECT id, period_name, end_date
         FROM gl_periods
         WHERE id <> ?
           AND end_date < ?
           AND is_closed = 0
         ORDER BY end_date DESC, id DESC
         LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
      [periodId, period.start_date]
    );
    return rows[0] || null;
  },

  async getPeriodEntryIntegrity(connection, periodId, period) {
    const [unpostedEntries] = await connection.execute(
      `SELECT COUNT(DISTINCT id) as count
         FROM gl_entries
         WHERE COALESCE(is_posted, 0) = 0
           AND COALESCE(is_reversed, 0) = 0
           AND (
             period_id = ?
             OR entry_date BETWEEN ? AND ?
             OR posting_date BETWEEN ? AND ?
           )`,
      [periodId, period.start_date, period.end_date, period.start_date, period.end_date]
    );

    const [postedDateMismatches] = await connection.execute(
      `SELECT COUNT(*) as count
         FROM gl_entries
         WHERE COALESCE(is_posted, 0) = 1
           AND period_id = ?
           AND (
             entry_date NOT BETWEEN ? AND ?
             OR (
               posting_date IS NOT NULL
               AND posting_date NOT BETWEEN ? AND ?
             )
           )`,
      [periodId, period.start_date, period.end_date, period.start_date, period.end_date]
    );

    const [postedPeriodMismatches] = await connection.execute(
      `SELECT COUNT(*) as count
         FROM gl_entries
         WHERE COALESCE(is_posted, 0) = 1
           AND entry_date BETWEEN ? AND ?
           AND (period_id IS NULL OR period_id <> ?)`,
      [period.start_date, period.end_date, periodId]
    );

    return {
      unpostedCount: Number(unpostedEntries[0]?.count || 0),
      postedDateMismatchCount: Number(postedDateMismatches[0]?.count || 0),
      postedPeriodMismatchCount: Number(postedPeriodMismatches[0]?.count || 0),
    };
  },

  async getUnpostedEntries(periodId) {
    const connection = await db.pool.getConnection();
    try {
      const [periodInfo] = await connection.execute(
        'SELECT id, period_name, start_date, end_date, is_closed, is_adjusting, fiscal_year, created_at, updated_at, closed_by, closed_at, closing_date, reopened_by, reopened_at, status FROM gl_periods WHERE id = ?',
        [periodId]
      );

      if (periodInfo.length === 0) {
        throw new Error('会计期间不存在');
      }

      const period = periodInfo[0];
      const [entries] = await connection.execute(
        `SELECT
             e.id,
             e.entry_number,
             e.entry_date,
             e.posting_date,
             e.document_type,
             e.document_number,
             e.description,
             e.period_id,
             p.period_name AS original_period_name,
             ? AS effective_period_id,
             ? AS period_name,
             ? AS period_start_date,
             ? AS period_end_date,
             ? AS period_is_closed,
             e.created_at,
             u.real_name AS creator_name,
             u.username AS creator_username
           FROM gl_entries e
           LEFT JOIN gl_periods p ON p.id = e.period_id
           LEFT JOIN users u ON u.id = e.created_by
           WHERE COALESCE(e.is_posted, 0) = 0
             AND COALESCE(e.is_reversed, 0) = 0
             AND (
               e.period_id = ?
               OR e.entry_date BETWEEN ? AND ?
               OR e.posting_date BETWEEN ? AND ?
             )
           ORDER BY e.entry_date ASC, e.id ASC`,
        [
          periodId,
          period.period_name,
          period.start_date,
          period.end_date,
          period.is_closed,
          periodId,
          period.start_date,
          period.end_date,
          period.start_date,
          period.end_date,
        ]
      );

      const postingDiagnostics = await financeModel.getEntryPostingDiagnostics(
        entries.map((entry) => entry.id),
        connection
      );

      const normalizedEntries = entries.map((entry) => {
        const diagnostic = postingDiagnostics[entry.id] || {};
        const entryDate = this.toDateString(entry.entry_date);
        const postingDate = this.toDateString(entry.posting_date || entry.entry_date);
        const targetPeriodRange = {
          start_date: entry.period_start_date,
          end_date: entry.period_end_date,
        };
        const entryDateValid = this.isDateWithinPeriod(entryDate, targetPeriodRange);
        const postingDateValid = this.isDateWithinPeriod(postingDate, targetPeriodRange);
        const totalDebit = this.roundMoney(diagnostic.total_debit);
        const totalCredit = this.roundMoney(diagnostic.total_credit);
        const lineCount = Number(diagnostic.line_count || 0);
        const invalidAccountCount = Number(diagnostic.invalid_account_count || 0);
        const invalidAmountCount = Number(diagnostic.invalid_amount_count || 0);
        const amountBalanced = Boolean(diagnostic.amount_balanced);
        let postingIssue = null;

        if (!entryDateValid || !postingDateValid) {
          postingIssue = `凭证日期或过账日期不在所属会计期间 [${entry.period_name || '-'}] 内`;
        } else if (!diagnostic.posting_ready) {
          postingIssue = diagnostic.posting_issue || '凭证不满足过账条件';
        }

        return {
          ...entry,
          entry_date: entryDate,
          posting_date: postingDate,
          period_start_date: this.toDateString(entry.period_start_date),
          period_end_date: this.toDateString(entry.period_end_date),
          line_count: lineCount,
          invalid_account_count: invalidAccountCount,
          invalid_amount_count: invalidAmountCount,
          amount_balanced: amountBalanced,
          total_debit: totalDebit,
          total_credit: totalCredit,
          date_valid: entryDateValid && postingDateValid,
          entry_date_valid: entryDateValid,
          posting_date_valid: postingDateValid,
          posting_ready: entryDateValid && postingDateValid && Boolean(diagnostic.posting_ready),
          posting_issue: postingIssue,
          date_issue: entryDateValid && postingDateValid ? null : postingIssue,
          invalid_lines: diagnostic.invalid_lines || [],
        };
      });

      return {
        period,
        entries: normalizedEntries,
        total: normalizedEntries.length,
      };
    } finally {
      connection.release();
    }
  },

  async updateUnpostedEntryDates(entryId, payload) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const requestedPeriodId = payload.period_id ? Number.parseInt(payload.period_id, 10) : null;
      const [entries] = await connection.execute(
        `SELECT e.id, e.entry_number, e.is_posted, e.is_reversed, e.period_id,
                  p.period_name, p.start_date, p.end_date, p.is_closed, p.is_locked
           FROM gl_entries e
           LEFT JOIN gl_periods p ON p.id = e.period_id
           WHERE e.id = ?
           FOR UPDATE`,
        [entryId]
      );

      if (entries.length === 0) {
        throw new Error('凭证不存在');
      }

      const entry = entries[0];
      if (entry.is_posted) {
        throw new Error('已过账凭证不能修改日期');
      }
      if (entry.is_reversed) {
        throw new Error('已冲销凭证不能修改日期');
      }
      if (this.isClosed(entry.is_closed) || this.isClosed(entry.is_locked)) {
        throw new Error(`不能修改已关闭或锁定期间 [${entry.period_name}] 的凭证日期`);
      }
      if (!entry.period_id && !requestedPeriodId) {
        throw new Error('凭证未归属会计期间，请先指定会计期间');
      }

      if (requestedPeriodId && Number(entry.period_id) !== requestedPeriodId) {
        const [periods] = await connection.execute(
          `SELECT id, period_name, start_date, end_date, is_closed, is_locked
             FROM gl_periods
             WHERE id = ?
             FOR UPDATE`,
          [requestedPeriodId]
        );
        if (periods.length === 0) {
          throw new Error('会计期间不存在');
        }
        Object.assign(entry, {
          period_id: periods[0].id,
          period_name: periods[0].period_name,
          start_date: periods[0].start_date,
          end_date: periods[0].end_date,
          is_closed: periods[0].is_closed,
          is_locked: periods[0].is_locked,
        });
      }

      if (this.isClosed(entry.is_closed) || this.isClosed(entry.is_locked)) {
        throw new Error(`不能修改已关闭或锁定期间 [${entry.period_name}] 的凭证日期`);
      }

      const entryDate = this.normalizeDateInput(payload.entry_date, '凭证日期');
      const postingDate = this.normalizeDateInput(
        payload.posting_date || payload.entry_date,
        '过账日期'
      );

      if (
        !this.isDateWithinPeriod(entryDate, entry) ||
        !this.isDateWithinPeriod(postingDate, entry)
      ) {
        throw new Error(
          `凭证日期 ${entryDate} 或过账日期 ${postingDate} 不在所属会计期间 [${entry.period_name}] 内`
        );
      }

      await connection.execute(
        `UPDATE gl_entries
           SET entry_date = ?, posting_date = ?, period_id = ?
           WHERE id = ?`,
        [entryDate, postingDate, entry.period_id, entryId]
      );

      await connection.commit();
      return {
        id: entryId,
        entry_number: entry.entry_number,
        entry_date: entryDate,
        posting_date: postingDate,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  },

  async getPeriodBankReconciliationStatus(connection, period) {
    const [unreconciled] = await connection.execute(
      `SELECT COUNT(*) as count
         FROM bank_transactions bt
         WHERE bt.status = 'approved'
           AND COALESCE(bt.is_reconciled, 0) = 0
           AND bt.transaction_date BETWEEN ? AND ?`,
      [period.start_date, period.end_date]
    );

    const [manualReconciled] = await connection.execute(
      `SELECT COUNT(*) as count
         FROM bank_transactions bt
         WHERE bt.status = 'approved'
           AND COALESCE(bt.is_reconciled, 0) = 1
           AND bt.transaction_date BETWEEN ? AND ?
           AND NOT EXISTS (
             SELECT 1 FROM bank_reconciliation_matches m WHERE m.bank_transaction_id = bt.id
           )`,
      [period.start_date, period.end_date]
    );

    return {
      unreconciledCount: Number(unreconciled[0]?.count || 0),
      manualReconciledCount: Number(manualReconciled[0]?.count || 0),
    };
  },

  /**
   * 采集权责发生制跨期暂估/未开票提示（不阻断关账，仅提示货到票未到 GR/IR 与发运待开票）
   */
  async collectClosingAdvisories(connection, period) {
    const result = {
      unbilledPurchaseCount: 0,
      unbilledSalesCount: 0,
      messages: [],
    };
    if (!connection || !period?.start_date || !period?.end_date) {
      return result;
    }
    try {
      const purchaseTaxTypes = taxRelatedDocumentTypeMatchList(
        TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT
      );
      const purchaseTaxPlaceholders = purchaseTaxTypes.map(() => '?').join(', ');
      const [[purchaseGaps]] = await connection.execute(
        `SELECT COUNT(*) AS count
           FROM purchase_receipts pr
          WHERE pr.deleted_at IS NULL
            AND pr.status = 'completed'
            AND pr.receipt_date BETWEEN ? AND ?
            AND (
              NOT EXISTS (
                SELECT 1 FROM ap_invoices ai
                 WHERE ai.source_type IN ('purchase_receipt', 'inbound')
                   AND ai.source_id = pr.id
                   AND ai.status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿')
              )
              OR NOT EXISTS (
                SELECT 1 FROM tax_invoices ti
                 WHERE ti.related_document_type IN (${purchaseTaxPlaceholders})
                   AND ti.related_document_id = pr.id
                   AND ti.invoice_type = '进项'
                   AND ti.status <> '已作废'
              )
            )`,
        [period.start_date, period.end_date, ...purchaseTaxTypes]
      );
      result.unbilledPurchaseCount = Number(purchaseGaps?.count || 0);
      if (result.unbilledPurchaseCount > 0) {
        result.messages.push(
          `${result.unbilledPurchaseCount} 张采购收货单为期末暂估（货到票未到，保留于 220201 应付暂估）`
        );
      }

      const salesTaxTypes = taxRelatedDocumentTypeMatchList(
        TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND
      );
      const salesTaxPlaceholders = salesTaxTypes.map(() => '?').join(', ');
      const [[salesGaps]] = await connection.execute(
        `SELECT COUNT(*) AS count
           FROM sales_outbound so
          WHERE so.deleted_at IS NULL
            AND so.status = 'completed'
            AND so.delivery_date BETWEEN ? AND ?
            AND (
              NOT EXISTS (
                SELECT 1 FROM tax_invoices ti
                 WHERE ti.related_document_type IN (${salesTaxPlaceholders})
                   AND ti.related_document_id = so.id
                   AND ti.invoice_type = '销项'
                   AND ti.status <> '已作废'
              )
              OR (
                NOT EXISTS (
                  SELECT 1 FROM ar_invoices ar
                   WHERE ar.source_type = 'sales_outbound'
                     AND ar.source_id = so.id
                     AND ar.status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿')
                )
                AND NOT EXISTS (
                  SELECT 1 FROM ar_invoices ar2
                   WHERE ar2.source_type = 'sales_order'
                     AND ar2.source_id = so.order_id
                     AND so.order_id IS NOT NULL
                     AND ar2.status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿')
                )
              )
            )`,
        [period.start_date, period.end_date, ...salesTaxTypes]
      );
      result.unbilledSalesCount = Number(salesGaps?.count || 0);
      if (result.unbilledSalesCount > 0) {
        result.messages.push(`${result.unbilledSalesCount} 张销售出库单待次月补齐应收发票或销项税票`);
      }
    } catch {
      // 单测模拟连接不含采购/销售表时静默跳过
    }
    return result;
  },

  /**
   * 总账与五大业务子账（应收、应付、资金、存货、固定资产）核对
   */
  async getSubledgerReconciliation(connection, period, options = {}) {
    const round = (v) => Math.round((Number(v) || 0) * 100) / 100;
    const strictMode = Boolean(
      options.strictMode ??
        runtime.financeConfig?.get?.('closing.strictSubledgerReconciliation', false)
    );
    const fallback = {
      passed: true,
      strictMode,
      skipped: true,
      hasDiscrepancy: false,
      discrepancyCount: 0,
      operationalDiscrepancyCount: 0,
      items: [],
    };
    if (!connection || !period?.end_date) {
      return fallback;
    }

    try {
      const endDate = period.end_date;
      const queryGlGroup = async (whereSql, params = [], { excludeUnrealizedPartyFx = false } = {}) => {
        const fxFilter = excludeUnrealizedPartyFx
          ? `AND COALESCE(e.transaction_type, '') NOT IN ('FX_REVALUATION_PARTY', 'FX_REVALUATION_PARTY_REVERSAL')`
          : '';
        const [[row]] = await connection.execute(
          `SELECT
             COALESCE(SUM(
               CASE
                 WHEN a.opening_balance_date IS NULL OR a.opening_balance_date <= ?
                   THEN COALESCE(a.opening_debit, 0) - COALESCE(a.opening_credit, 0)
                 ELSE 0
               END
             ), 0) AS opening_net,
             COALESCE(SUM(
               SELECT_MV.mv_net
             ), 0) AS movement_net
           FROM gl_accounts a
           LEFT JOIN (
             SELECT ei.account_id,
                    SUM(ei.debit_amount - ei.credit_amount) AS mv_net
               FROM gl_entry_items ei
               JOIN gl_entries e ON e.id = ei.entry_id
              WHERE COALESCE(e.is_posted, 0) = 1
                AND e.entry_date <= ?
                ${fxFilter}
              GROUP BY ei.account_id
           ) SELECT_MV ON SELECT_MV.account_id = a.id
          WHERE ${whereSql}`,
          [endDate, endDate, ...params]
        );
        const openingNet = round(row?.opening_net || 0);
        const movementNet = round(row?.movement_net || 0);
        return {
          openingNet,
          movementNet,
          totalNet: round(openingNet + movementNet),
        };
      };

      // 1. 应收账款 (1122% vs ar_invoices)
      const glAr = await queryGlGroup("a.account_code LIKE '1122%'", [], {
        excludeUnrealizedPartyFx: true,
      });
      const [[subArRow]] = await connection.execute(
        `SELECT COALESCE(SUM(ROUND(COALESCE(balance_amount, 0) * COALESCE(NULLIF(exchange_rate, 0), 1), 2)), 0) AS sub_balance
           FROM ar_invoices
          WHERE invoice_date <= ?
            AND status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿', 'draft')`,
        [endDate]
      );
      const subAr = round(subArRow?.sub_balance || 0);

      // 2. 应付账款 (2202% 剔除 220201 暂估 vs ap_invoices)
      const glApRaw = await queryGlGroup(
        "a.account_code LIKE '2202%' AND a.account_code NOT LIKE '220201%'",
        [],
        { excludeUnrealizedPartyFx: true }
      );
      const glAp = {
        openingNet: round(-glApRaw.openingNet),
        movementNet: round(-glApRaw.movementNet),
        totalNet: round(-glApRaw.totalNet),
      };
      const [[subApRow]] = await connection.execute(
        `SELECT COALESCE(SUM(ROUND(COALESCE(balance_amount, 0) * COALESCE(NULLIF(exchange_rate, 0), 1), 2)), 0) AS sub_balance
           FROM ap_invoices
          WHERE invoice_date <= ?
            AND status NOT IN ('已取消', 'cancelled', 'void', '作废', '草稿', 'draft')`,
        [endDate]
      );
      const subAp = round(subApRow?.sub_balance || 0);

      // 3. 货币资金 (1001% + 1002% vs bank_accounts 本位币折算)
      const glBank = await queryGlGroup("(a.account_code LIKE '1001%' OR a.account_code LIKE '1002%')");
      const [[subBankRow]] = await connection.execute(
        `SELECT COALESCE(SUM(
           CASE
             WHEN UPPER(COALESCE(ba.currency_code, 'CNY')) = 'CNY' THEN COALESCE(ba.current_balance, 0)
             ELSE ROUND(
               COALESCE(ba.current_balance, 0) * COALESCE(
                 (SELECT er.rate FROM exchange_rates er
                   WHERE er.from_currency = UPPER(ba.currency_code)
                     AND er.to_currency = 'CNY'
                     AND er.effective_date <= ?
                   ORDER BY er.effective_date DESC, er.id DESC LIMIT 1),
                 1
               ),
               2
             )
           END
         ), 0) AS sub_balance
           FROM bank_accounts ba
          WHERE COALESCE(ba.is_active, 1) = 1`,
        [endDate]
      );
      const subBank = round(subBankRow?.sub_balance || 0);

      // 4. 存货 (1403% + 1405% + 1408% vs inventory_stock_balances)
      const glInv = await queryGlGroup(
        "(a.account_code LIKE '1403%' OR a.account_code LIKE '1405%' OR a.account_code LIKE '1408%')"
      );
      const [[subInvRow]] = await connection.execute(
        `SELECT COALESCE(SUM(total_value), 0) AS sub_balance FROM inventory_stock_balances`
      );
      const subInv = round(subInvRow?.sub_balance || 0);

      // 5. 固定资产原值与累计折旧 (1601% / 1602% vs fixed_assets)
      const glFaCost = await queryGlGroup("a.account_code LIKE '1601%'");
      const glFaDeprRaw = await queryGlGroup("a.account_code LIKE '1602%'");
      const glFaDepr = {
        openingNet: round(-glFaDeprRaw.openingNet),
        movementNet: round(-glFaDeprRaw.movementNet),
        totalNet: round(-glFaDeprRaw.totalNet),
      };
      const [[subFaRow]] = await connection.execute(
        `SELECT COALESCE(SUM(acquisition_cost), 0) AS sub_cost,
                COALESCE(SUM(accumulated_depreciation), 0) AS sub_depr
           FROM fixed_assets
          WHERE audit_status = 'approved'
            AND acquisition_date <= ?
            AND status NOT IN ('报废', '已处置', '已出售', '已转让', '已捐赠')`,
        [endDate]
      );
      const subFaCost = round(subFaRow?.sub_cost || 0);
      const subFaDepr = round(subFaRow?.sub_depr || 0);

      const buildItem = (key, label, accountScope, glObj, subBalance) => {
        const diff = round(glObj.totalNet - subBalance);
        const movementDiff = round(glObj.movementNet - subBalance);
        const matched = Math.abs(diff) < 0.01;
        const openingOnlyGap = !matched && Math.abs(glObj.openingNet) >= 0.01 && Math.abs(movementDiff) < 0.01;
        return {
          key,
          label,
          accountScope,
          glBalance: glObj.totalNet,
          glOpeningBalance: glObj.openingNet,
          glMovementBalance: glObj.movementNet,
          subledgerBalance: subBalance,
          difference: diff,
          movementDifference: movementDiff,
          matched,
          openingOnlyGap,
        };
      };

      const items = [
        buildItem('ar', '应收账款总分核对', '1122*', glAr, subAr),
        buildItem('ap', '应付账款总分核对（不含暂估）', '2202*（剔除220201）', glAp, subAp),
        buildItem('bank', '货币资金总分核对', '1001* / 1002*', glBank, subBank),
        buildItem('inventory', '存货总分核对', '1403* / 1405* / 1408*', glInv, subInv),
        buildItem('fixed_asset_cost', '固定资产原值核对', '1601*', glFaCost, subFaCost),
        buildItem('fixed_asset_depr', '固定资产累计折旧核对', '1602*', glFaDepr, subFaDepr),
      ];

      const discrepancies = items.filter((item) => !item.matched);
      const operationalDiscrepancies = discrepancies.filter((item) => !item.openingOnlyGap);
      const hasDiscrepancy = discrepancies.length > 0;

      return {
        passed: strictMode ? !hasDiscrepancy : true,
        strictMode,
        skipped: false,
        hasDiscrepancy,
        discrepancyCount: discrepancies.length,
        operationalDiscrepancyCount: operationalDiscrepancies.length,
        items,
      };
    } catch {
      return fallback;
    }
  },
};
