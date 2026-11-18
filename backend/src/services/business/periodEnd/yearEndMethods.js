/**
 * PeriodEndService — yearEnd methods (mixin)
 * @module periodEnd/yearEndMethods
 */

const runtime = require('./runtime');
const { logger, db, financeModel, DOCUMENT_TYPE_MAPPING, accountingConfig, resolveActorUserId } =
  runtime;
const BusinessError = require('../../../utils/BusinessError');
const { pickLineMetadata } = require('../../finance/voucherLineMetadata');
const { toDateString } = require('../../../models/finance/helpers');

const yearEndDimensions = [
  'department_id',
  'cost_center_id',
  'customer_id',
  'supplier_id',
  'employee_id',
  'employee_source',
  'project_id',
  'project_name',
  'invoice_number',
  'settlement_method',
];
const yearEndDimensionColumns = yearEndDimensions.map((field) => `gei.${field}`).join(', ');

function parseFiscalYear(value) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!/^\d{4}$/.test(text) || Number(text) < 1000) {
    throw new BusinessError('会计年度必须为四位整数');
  }
  return Number(text);
}

module.exports = {
  /**
   * 年度结转 - 将本年利润结转到未分配利润
   * @param {Object} yearData 年度结转数据
   * @param {number} yearData.year 会计年度
   * @param {string} yearData.transferred_by 操作人
   * @returns {Object} 结转结果
   */
  async yearEndTransfer(yearData) {
    const year = parseFiscalYear(yearData?.year);
    const transferred_by = yearData.transferred_by;
    const connection = await db.pool.getConnection();
    try {
      await connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();

      // 与反结账持有同一期间锁；锁后读取最新余额，串行化同年度重复结转。
      const [yearPeriods] = await connection.execute(
        'SELECT id FROM gl_periods WHERE fiscal_year = ? ORDER BY id FOR UPDATE',
        [year]
      );
      if (!yearPeriods.length) throw new BusinessError(`${year}年度没有会计期间`);

      // 1. 检查该年度所有期间是否已关闭
      const [openPeriods] = await connection.execute(
        `SELECT COUNT(*) as count FROM gl_periods
           WHERE fiscal_year = ? AND is_closed = false`,
        [year]
      );

      if (openPeriods[0].count > 0) {
        throw new BusinessError(
          `${year}年度还有 ${openPeriods[0].count} 个未关闭的会计期间，请先关闭所有期间`
        );
      }

      // 2. 检查该年度是否有未过账分录
      const [unpostedEntries] = await connection.execute(
        `SELECT COUNT(*) as count FROM gl_entries e
           JOIN gl_periods p ON e.period_id = p.id
           WHERE p.fiscal_year = ? AND e.is_posted = false`,
        [year]
      );

      if (unpostedEntries[0].count > 0) {
        throw new BusinessError(
          `${year}年度还有 ${unpostedEntries[0].count} 条未过账分录，请先过账`
        );
      }

      // 3. 检查是否已经执行过年度结转（排除已反年结冲销的记录）
      const [existingTransfer] = await connection.execute(
        `SELECT
             (
               SELECT COUNT(*)
               FROM gl_entries
               WHERE document_type = ? AND YEAR(entry_date) = ?
                 AND COALESCE(is_reversed, 0) = 0
                 AND NOT EXISTS (SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = gl_entries.id)
             ) + (
               SELECT COUNT(*)
               FROM operation_logs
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
             ) as count`,
        [DOCUMENT_TYPE_MAPPING.YEAR_END_TRANSFER, year, String(year), String(year)]
      );

      if (existingTransfer[0].count > 0) {
        throw new BusinessError(`${year}年度已执行过年度结转`);
      }

      // 4. 获取最后一个期间ID用于确定结转截止日与记录分录
      const [lastPeriod] = await connection.execute(
        'SELECT id, end_date FROM gl_periods WHERE fiscal_year = ? ORDER BY end_date DESC LIMIT 1',
        [year]
      );

      if (lastPeriod.length === 0) {
        throw new BusinessError(`${year}年度没有会计期间`);
      }

      const periodId = lastPeriod[0].id;
      const resolvedLastEnd = lastPeriod[0].end_date ? toDateString(lastPeriod[0].end_date) : '';
      if (resolvedLastEnd && Number(resolvedLastEnd.slice(5, 7)) < 12) {
        throw new BusinessError(
          `${year}年度尚未创建并关闭年末（12月）会计期间，不能提前执行年度结转`
        );
      }
      const yearEndDate = resolvedLastEnd || `${year}-12-31`;
      const [laterClosedPeriods] = await connection.execute(
        'SELECT COUNT(*) as count FROM gl_periods WHERE start_date > ? AND (is_closed = true OR COALESCE(is_locked, 0) = 1)',
        [lastPeriod[0].end_date]
      );

      if ((parseInt(laterClosedPeriods[0].count, 10) || 0) > 0) {
        throw new BusinessError('存在已关闭或锁定的后续会计期间，不能再执行上一年度结转');
      }

      // 5. 获取本年利润科目期初余额与按辅助核算维度分组的累计未结转余额
      const profitAccountId = await this.getCurrentYearProfitAccountId(connection);
      const [profitAccountRows] = await connection.execute(
        `SELECT COALESCE(opening_credit, 0) - COALESCE(opening_debit, 0) AS opening_balance,
                opening_balance_date
           FROM gl_accounts
          WHERE id = ?
          FOR UPDATE`,
        [profitAccountId]
      );
      const openingDateRaw = profitAccountRows[0]?.opening_balance_date;
      const openingDateStr = openingDateRaw ? toDateString(openingDateRaw) : null;
      const openingCreditBalance =
        !openingDateStr || openingDateStr <= yearEndDate
          ? Math.round((parseFloat(profitAccountRows[0]?.opening_balance) || 0) * 100) / 100
          : 0;

      const [profitDimensionRows] = await connection.execute(
        `SELECT ${yearEndDimensionColumns},
                COALESCE(SUM(gei.credit_amount - gei.debit_amount), 0) AS balance
           FROM gl_entry_items gei
           JOIN gl_entries ge ON gei.entry_id = ge.id
          WHERE gei.account_id = ?
            AND ge.entry_date <= ?
            AND ge.is_posted = true
          GROUP BY ${yearEndDimensionColumns}
         HAVING ABS(balance) >= 0.01`,
        [profitAccountId, lastPeriod[0].end_date]
      );

      const profitBuckets = new Map();
      const addBucketCents = (metadataObj, cents) => {
        if (!cents) return;
        const metadata = pickLineMetadata(metadataObj || {});
        const key = JSON.stringify(yearEndDimensions.map((field) => metadata[field] ?? null));
        const bucket = profitBuckets.get(key) || { metadata, cents: 0 };
        bucket.cents += cents;
        profitBuckets.set(key, bucket);
      };

      if (Math.round(openingCreditBalance * 100) !== 0) {
        addBucketCents({}, Math.round(openingCreditBalance * 100));
      }
      for (const row of profitDimensionRows) {
        addBucketCents(row, Math.round((parseFloat(row.balance) || 0) * 100));
      }

      let totalProfitCents = 0;
      for (const bucket of profitBuckets.values()) {
        totalProfitCents += bucket.cents;
      }
      const netProfit = totalProfitCents / 100;

      // 6. 创建年度结转分录（在当前事务连接内安全生成凭证号）
      const entryNumber = await this.generateYearEndEntryNumber(year, connection);
      const retainedEarningsAccountId = await this.getRetainedEarningsAccountId(connection);

      const yearActorId = await resolveActorUserId(connection, transferred_by);
      const entryData = {
        entry_number: entryNumber,
        entry_date: yearEndDate,
        posting_date: yearEndDate,
        document_type: DOCUMENT_TYPE_MAPPING.YEAR_END_TRANSFER,
        document_number: `YE-${year}`,
        period_id: periodId,
        description: `${year}年度利润结转`,
        created_by: yearActorId,
        status: 'posted',
        is_posted: 1,
        allow_closed_period: true,
      };

      const entryItems = [];
      for (const { metadata, cents } of profitBuckets.values()) {
        if (!cents) continue;
        const absAmount = Math.abs(cents) / 100;
        if (cents > 0) {
          // 盈利维度：借记本年利润，贷记未分配利润
          entryItems.push(
            {
              ...metadata,
              account_id: profitAccountId,
              debit_amount: absAmount,
              credit_amount: 0,
              description: `${year}年度结转本年利润`,
            },
            {
              ...metadata,
              account_id: retainedEarningsAccountId,
              debit_amount: 0,
              credit_amount: absAmount,
              description: `${year}年度转入未分配利润`,
            }
          );
        } else {
          // 亏损维度：借记未分配利润，贷记本年利润
          entryItems.push(
            {
              ...metadata,
              account_id: retainedEarningsAccountId,
              debit_amount: absAmount,
              credit_amount: 0,
              description: `${year}年度转入未分配利润（亏损）`,
            },
            {
              ...metadata,
              account_id: profitAccountId,
              debit_amount: 0,
              credit_amount: absAmount,
              description: `${year}年度结转本年利润（亏损）`,
            }
          );
        }
      }

      if (entryItems.length > 0) {
        await financeModel.createEntry(entryData, entryItems, connection);
        await this.calculatePeriodEndBalances(connection, periodId, {
          end_date: lastPeriod[0].end_date,
        });
      }

      // 7. 记录年度结转日志
      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
           VALUES (?, ?, ?, ?, NOW())`,
        [
          'finance',
          'year_end_transfer',
          String(yearActorId),
          JSON.stringify({ year, netProfit, transferred_by: yearActorId }),
        ]
      );

      await connection.commit();

      logger.info(`${year}年度结转完成，净利润: ${netProfit}`);

      return {
        year,
        netProfit,
        entryNumber: entryItems.length > 0 ? entryNumber : null,
        message:
          netProfit >= 0
            ? `${year}年度结转完成，净利润 ${netProfit.toFixed(2)} 元已转入未分配利润`
            : `${year}年度结转完成，净亏损 ${Math.abs(netProfit).toFixed(2)} 元已转入未分配利润`,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('年度结转失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 获取年度结转状态
   * @param {number} year 会计年度
   * @returns {Object} 年度结转状态信息
   */
  async getYearEndStatus(yearInput) {
    const year = parseFiscalYear(yearInput);
    try {
      // 获取期间状态
      const [periods] = await db.pool.execute(
        `SELECT id, period_name, start_date, end_date, is_closed
           FROM gl_periods WHERE fiscal_year = ? ORDER BY start_date`,
        [year]
      );

      const closedCount = periods.filter((p) => p.is_closed).length;
      const totalCount = periods.length;
      const lastEndStr =
        periods.length > 0 && periods[periods.length - 1].end_date
          ? toDateString(periods[periods.length - 1].end_date)
          : '';
      const hasYearEndPeriod = Boolean(lastEndStr && Number(lastEndStr.slice(5, 7)) === 12);

      // 检查是否已执行年度结转（排除已反年结记录）
      const [transfers] = await db.pool.execute(
        `SELECT
             (
               SELECT COUNT(*)
               FROM gl_entries
               WHERE document_type = ? AND YEAR(entry_date) = ?
                 AND COALESCE(is_reversed, 0) = 0
                 AND NOT EXISTS (SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = gl_entries.id)
             ) + (
               SELECT COUNT(*)
               FROM operation_logs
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
             ) as count`,
        [DOCUMENT_TYPE_MAPPING.YEAR_END_TRANSFER, year, String(year), String(year)]
      );

      const isTransferred = transfers[0].count > 0;

      let hasLaterClosedPeriods = false;
      if (periods.length > 0 && periods[periods.length - 1].end_date) {
        const [laterRows] = await db.pool.execute(
          'SELECT COUNT(*) as count FROM gl_periods WHERE start_date > ? AND (is_closed = true OR COALESCE(is_locked, 0) = 1)',
          [periods[periods.length - 1].end_date]
        );
        hasLaterClosedPeriods = (parseInt(laterRows?.[0]?.count, 10) || 0) > 0;
      }

      let transferredNetProfit = null;
      if (isTransferred) {
        const [logRows] = await db.pool.execute(
          `SELECT request_data FROM operation_logs
            WHERE module = 'finance' AND operation = 'year_end_transfer'
              AND JSON_VALID(request_data)
              AND JSON_UNQUOTE(JSON_EXTRACT(request_data, '$.year')) = ?
            ORDER BY id DESC LIMIT 1`,
          [String(year)]
        );
        if (logRows?.[0]?.request_data) {
          try {
            const parsed =
              typeof logRows[0].request_data === 'string'
                ? JSON.parse(logRows[0].request_data)
                : logRows[0].request_data;
            if (parsed && Number.isFinite(Number(parsed.netProfit))) {
              transferredNetProfit = Math.round(Number(parsed.netProfit) * 100) / 100;
            }
          } catch {
            // ignore malformed log payload
          }
        }
      }

      // 获取本年利润余额
      await accountingConfig.loadFromDatabase(db);
      const currentYearProfitCode = accountingConfig.getAccountCode('CURRENT_YEAR_PROFIT');
      let profitAccounts = [];
      if (currentYearProfitCode) {
        [profitAccounts] = await db.pool.execute(
          'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = 1 LIMIT 1',
          [currentYearProfitCode]
        );
      }
      const allPeriodsClosed = closedCount === totalCount && totalCount > 0;
      if (profitAccounts.length === 0) {
        // 科目不存在时直接返回，而不是用错误的兜底 id
        return {
          year,
          periods,
          closedCount,
          totalCount,
          allPeriodsClosed,
          hasYearEndPeriod,
          hasLaterClosedPeriods,
          isTransferred,
          canTransfer: false,
          canReverseTransfer: isTransferred && !hasLaterClosedPeriods,
          netProfit: 0,
          transferredNetProfit,
          warning: `未找到本年利润科目(${currentYearProfitCode || 'CURRENT_YEAR_PROFIT'})，无法计算年度利润`,
        };
      }
      const profitAccountId = profitAccounts[0].id;
      const endOfYearDate = lastEndStr || `${year}-12-31`;
      const [profitBalance] = await db.pool.execute(
        `SELECT (
           SELECT CASE
             WHEN ga.opening_balance_date IS NULL OR ga.opening_balance_date <= ?
               THEN COALESCE(ga.opening_credit, 0) - COALESCE(ga.opening_debit, 0)
             ELSE 0
           END
           FROM gl_accounts ga
           WHERE ga.id = ?
         ) + COALESCE((
           SELECT SUM(gei.credit_amount - gei.debit_amount)
             FROM gl_entry_items gei
             JOIN gl_entries ge ON gei.entry_id = ge.id
            WHERE gei.account_id = ?
              AND ge.entry_date <= ?
              AND ge.is_posted = true
         ), 0) AS balance`,
        [endOfYearDate, profitAccountId, profitAccountId, endOfYearDate]
      );

      let warning = null;
      if (!isTransferred && totalCount > 0 && !hasYearEndPeriod) {
        warning = `${year}年度尚未创建12月（年末）会计期间，请补齐并关闭全年期间后再执行年度结转`;
      } else if (!isTransferred && hasLaterClosedPeriods) {
        warning = '存在已关闭或锁定的后续会计期间，请先反结账后续期间后再执行年度结转';
      }

      return {
        year,
        periods,
        closedCount,
        totalCount,
        allPeriodsClosed,
        hasYearEndPeriod,
        hasLaterClosedPeriods,
        isTransferred,
        canTransfer:
          allPeriodsClosed && hasYearEndPeriod && !isTransferred && !hasLaterClosedPeriods,
        canReverseTransfer: isTransferred && !hasLaterClosedPeriods,
        netProfit: Math.round((parseFloat(profitBalance[0].balance) || 0) * 100) / 100,
        transferredNetProfit,
        ...(warning ? { warning } : {}),
      };
    } catch (error) {
      logger.error('获取年度结转状态失败:', error);
      throw error;
    }
  },

  /**
   * 受控反年度结转 - 当后续会计年度尚未关闭任何期间时，允许冲销当年年度利润结转凭证以进行年末调整
   */
  async reverseYearEndTransfer(yearData) {
    const year = parseFiscalYear(yearData?.year);
    const reversed_by = yearData?.reversed_by ?? yearData?.userId ?? yearData?.user_id;
    const reason = String(yearData?.reason || '反年度结转调整').slice(0, 200);
    const connection = await db.pool.getConnection();
    try {
      await connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
      await connection.beginTransaction();

      const [yearPeriods] = await connection.execute(
        'SELECT id, end_date, is_closed, is_locked FROM gl_periods WHERE fiscal_year = ? ORDER BY end_date DESC, id DESC FOR UPDATE',
        [year]
      );
      if (!yearPeriods.length) {
        throw new BusinessError(`${year}年度没有会计期间`);
      }

      const lastPeriod = yearPeriods[0];
      const [laterClosedPeriods] = await connection.execute(
        'SELECT COUNT(*) as count FROM gl_periods WHERE start_date > ? AND (is_closed = true OR COALESCE(is_locked, 0) = 1)',
        [lastPeriod.end_date]
      );
      if ((parseInt(laterClosedPeriods[0].count, 10) || 0) > 0) {
        throw new BusinessError('存在已关闭或锁定的后续会计期间，不能反年度结转');
      }

      const [activeEntries] = await connection.execute(
        `SELECT id, entry_number, period_id, entry_date
           FROM gl_entries
          WHERE document_type = ? AND YEAR(entry_date) = ?
            AND COALESCE(is_reversed, 0) = 0
            AND NOT EXISTS (SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = gl_entries.id)
          FOR UPDATE`,
        [DOCUMENT_TYPE_MAPPING.YEAR_END_TRANSFER, year]
      );

      const [activeLogs] = await connection.execute(
        `SELECT id FROM operation_logs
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
          FOR UPDATE`,
        [String(year), String(year)]
      );

      if (!activeEntries.length && !activeLogs.length) {
        throw new BusinessError(`${year}年度尚未执行年度结转，无需反结转`);
      }

      const actorId = await resolveActorUserId(connection, reversed_by);
      const reversedEntries = [];

      if (activeEntries.length > 0) {
        const targetPeriodId = lastPeriod.id;
        const wasClosed = Boolean(lastPeriod.is_closed);
        const wasLocked = Number(lastPeriod.is_locked || 0);
        if (wasClosed || wasLocked) {
          await connection.execute(
            'UPDATE gl_periods SET is_closed = false, is_locked = 0 WHERE id = ?',
            [targetPeriodId]
          );
        }
        const reverseDate = toDateString(lastPeriod.end_date) || `${year}-12-31`;
        for (const entry of activeEntries) {
          const reversalId = await financeModel.reverseEntry(
            entry.id,
            {
              entry_date: reverseDate,
              posting_date: reverseDate,
              period_id: entry.period_id || targetPeriodId,
              description: `${year}年度反结转冲销 ${entry.entry_number || entry.id}（${reason}）`,
              created_by: actorId,
            },
            connection
          );
          reversedEntries.push({ originalId: entry.id, reversalId });
        }
        if (wasClosed || wasLocked) {
          await connection.execute(
            'UPDATE gl_periods SET is_closed = ?, is_locked = ? WHERE id = ?',
            [wasClosed, wasLocked, targetPeriodId]
          );
        }
        if (this.calculatePeriodEndBalances) {
          await this.calculatePeriodEndBalances(connection, targetPeriodId, {
            end_date: lastPeriod.end_date,
          });
        }
      }

      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
           VALUES (?, ?, ?, ?, NOW())`,
        [
          'finance',
          'year_end_reverse',
          String(actorId),
          JSON.stringify({
            year,
            reason,
            reversed_by: actorId,
            reversedCount: reversedEntries.length,
          }),
        ]
      );

      await connection.commit();
      logger.info(`${year}年度反结转完成，冲销凭证数: ${reversedEntries.length}`);
      return {
        year,
        reversedEntries,
        message: `${year}年度反结转完成，现可按需重开年末期间进行调整`,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('反年度结转失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },
};
