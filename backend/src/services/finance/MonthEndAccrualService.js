/**
 * MonthEndAccrualService.js
 * @description 外资及制造业月末专项自动化结转向导服务：
 *   1. 期末外币自动调汇（CAS 19 外币货币性项目重估：外币货币资金 + 外币应收按客户 + 外币应付按供应商）
 *   2. 月末增值税结转未交增值税及附加税计提（含外资出口免抵税额计税基数、城建/教育/地方教育附加及六税两费减半）
 *   3. 应收账款坏账准备按账龄余额百分比差额计提/冲回（CAS 22 金融工具减值）
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const BusinessError = require('../../utils/BusinessError');
const { accountingConfig } = require('../../config/accountingConfig');
const { DOCUMENT_TYPES } = require('../../constants/financeConstants');
const financeModel = require('../../models/finance');
const { addDaysToDateString, toLocalDateString } = require('../../utils/dateUtils');
const { resolveActorUserId } = require('../../utils/userUtils');

const WIZARD_TRANSACTION_TYPES = Object.freeze({
  fx: ['FX_REVALUATION_CASH', 'FX_REVALUATION_PARTY'],
  vat: ['VAT_MONTH_END_TRANSFER', 'TAX_SURCHARGE_ACCRUAL'],
  badDebt: ['BAD_DEBT_PROVISION'],
});

const MONETARY_CASH_PREFIXES = ['1001', '1002', '1003', '1012'];

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function roundRate(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000000) / 1000000;
}

function validationError(message, statusCode = 400) {
  const err = new BusinessError(message);
  err.statusCode = statusCode;
  return err;
}

function parseJsonSafe(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return null;
  }
}

class MonthEndAccrualService {
  static async loadPeriod(connection, periodId, forUpdate = false) {
    const id = Number.parseInt(periodId, 10);
    if (!Number.isInteger(id) || id <= 0) {
      throw validationError('请选择有效的会计期间');
    }
    const [rows] = await connection.execute(
      `SELECT id, period_name, fiscal_year, start_date, end_date, is_closed, is_locked
         FROM gl_periods
        WHERE id = ?${forUpdate ? ' FOR UPDATE' : ''}`,
      [id]
    );
    if (!rows.length) {
      throw validationError('会计期间不存在', 404);
    }
    const row = rows[0];
    return {
      id: Number(row.id),
      periodName: row.period_name,
      fiscalYear: Number(row.fiscal_year),
      startDate: toLocalDateString(row.start_date),
      endDate: toLocalDateString(row.end_date),
      isClosed: Boolean(row.is_closed),
      isLocked: Number(row.is_locked || 0) === 1,
    };
  }

  static assertMutablePeriod(period) {
    if (period.isClosed || period.isLocked) {
      throw validationError(
        `会计期间 [${period.periodName}] 已关闭或锁定，请先重新开启期间后再执行或冲回`
      );
    }
  }

  static async findActiveWizardEntries(connection, periodId, transactionTypes, forUpdate = false) {
    if (!transactionTypes?.length) return [];
    const ph = transactionTypes.map(() => '?').join(', ');
    const [rows] = await connection.execute(
      `SELECT id, entry_number, voucher_word, voucher_number, entry_date, transaction_type,
              document_number, description
         FROM gl_entries
        WHERE period_id = ?
          AND transaction_type IN (${ph})
          AND is_posted = 1
          AND COALESCE(is_reversed, 0) = 0
          AND NOT EXISTS (
            SELECT 1 FROM gl_entries rev WHERE rev.reversal_entry_id = gl_entries.id
          )
        ORDER BY id ASC${forUpdate ? ' FOR UPDATE' : ''}`,
      [periodId, ...transactionTypes]
    );
    if (!rows.length) return [];

    const entryIds = rows
      .map((r) => Number(r.id))
      .filter((id) => Number.isSafeInteger(id) && id > 0);
    const totalsByEntryId = new Map();
    if (entryIds.length > 0) {
      const idPlaceholders = entryIds.map(() => '?').join(', ');
      const [totalRows] = await connection.execute(
        `SELECT entry_id,
                COALESCE(SUM(debit_amount), 0) AS total_debit,
                COALESCE(SUM(credit_amount), 0) AS total_credit
           FROM gl_entry_items
          WHERE entry_id IN (${idPlaceholders})
          GROUP BY entry_id`,
        entryIds
      );
      for (const tr of totalRows || []) {
        totalsByEntryId.set(Number(tr.entry_id), {
          totalDebit: round2(tr.total_debit),
          totalCredit: round2(tr.total_credit),
        });
      }
    }

    return rows.map((r) => {
      const entryId = Number(r.id);
      const totals = totalsByEntryId.get(entryId) || { totalDebit: 0, totalCredit: 0 };
      return {
        id: entryId,
        entryNumber: r.entry_number,
        voucherDisplay:
          r.voucher_word && r.voucher_number
            ? `${r.voucher_word}-${String(r.voucher_number).padStart(4, '0')}`
            : r.entry_number,
        entryDate: toLocalDateString(r.entry_date),
        transactionType: r.transaction_type,
        documentNumber: r.document_number,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        description: r.description,
      };
    });
  }

  static async getMonthEndWizardsStatus(periodId) {
    const connection = await db.pool.getConnection();
    try {
      const period = await this.loadPeriod(connection, periodId, false);
      const [fxEntries, vatEntries, badDebtEntries] = await Promise.all([
        this.findActiveWizardEntries(connection, period.id, WIZARD_TRANSACTION_TYPES.fx),
        this.findActiveWizardEntries(connection, period.id, WIZARD_TRANSACTION_TYPES.vat),
        this.findActiveWizardEntries(connection, period.id, WIZARD_TRANSACTION_TYPES.badDebt),
      ]);
      return {
        period,
        fxRevaluation: {
          executed: fxEntries.length > 0,
          canExecute: !period.isClosed && !period.isLocked && fxEntries.length === 0,
          canReverse: !period.isClosed && !period.isLocked && fxEntries.length > 0,
          entries: fxEntries,
        },
        vatSurcharges: {
          executed: vatEntries.length > 0,
          canExecute: !period.isClosed && !period.isLocked && vatEntries.length === 0,
          canReverse: !period.isClosed && !period.isLocked && vatEntries.length > 0,
          entries: vatEntries,
        },
        badDebtProvision: {
          executed: badDebtEntries.length > 0,
          canExecute: !period.isClosed && !period.isLocked && badDebtEntries.length === 0,
          canReverse: !period.isClosed && !period.isLocked && badDebtEntries.length > 0,
          entries: badDebtEntries,
        },
      };
    } finally {
      connection.release();
    }
  }

  static async loadChartIndex(connection) {
    await accountingConfig.loadFromDatabase(db);
    const [accounts] = await connection.execute(
      `SELECT id, account_code, account_name, account_type, parent_id, is_debit, is_active,
              currency_code, opening_debit, opening_credit, opening_balance_date, opening_source_details,
              has_customer, has_supplier, has_department, has_employee, has_project
         FROM gl_accounts
        ORDER BY account_code ASC`
    );
    const parentIds = new Set(
      accounts
        .filter((a) => Number(a.is_active) === 1 && a.parent_id != null)
        .map((a) => Number(a.parent_id))
    );
    const normalized = accounts.map((a) => ({
      ...a,
      id: Number(a.id),
      parent_id: a.parent_id == null ? null : Number(a.parent_id),
      is_active: Number(a.is_active) === 1,
      is_debit: Number(a.is_debit) === 1,
      currency_code: String(a.currency_code || 'CNY').trim().toUpperCase() || 'CNY',
      isLeaf: !parentIds.has(Number(a.id)),
    }));
    return {
      all: normalized,
      active: normalized.filter((a) => a.is_active),
      byCode: new Map(normalized.map((a) => [String(a.account_code), a])),
      byId: new Map(normalized.map((a) => [Number(a.id), a])),
    };
  }

  static resolveLeafDescendant(chart, parentAccount, preferredCurrency = 'CNY') {
    const queue = [parentAccount.id];
    const leaves = [];
    while (queue.length > 0) {
      const currentId = queue.shift();
      const children = chart.active.filter((a) => a.parent_id === currentId);
      for (const child of children) {
        if (child.isLeaf) leaves.push(child);
        else queue.push(child.id);
      }
    }
    if (!leaves.length) return parentAccount.isLeaf ? parentAccount : null;
    if (preferredCurrency) {
      const exactCurr = leaves.find((l) => l.currency_code === preferredCurrency);
      if (exactCurr) return exactCurr;
    }
    return leaves[0];
  }

  static async resolveOrEnsureLeafAccount(
    connection,
    chart,
    { configKey, candidateCodes = [], nameRegex = null, preferredCurrency = 'CNY', autoCreate = null }
  ) {
    const codes = [];
    if (configKey) {
      const cfgCode = accountingConfig.getAccountCode(configKey);
      if (cfgCode) codes.push(String(cfgCode));
    }
    for (const c of candidateCodes) {
      if (c && !codes.includes(String(c))) codes.push(String(c));
    }

    for (const code of codes) {
      const acc = chart.byCode.get(code);
      if (acc && acc.is_active) {
        if (acc.isLeaf) return acc;
        const leaf = this.resolveLeafDescendant(chart, acc, preferredCurrency);
        if (leaf) return leaf;
      }
    }

    if (nameRegex) {
      const byName = chart.active.find((a) => a.isLeaf && nameRegex.test(String(a.account_name)));
      if (byName) return byName;
    }

    if (autoCreate) {
      const parent = autoCreate.parentCode ? chart.byCode.get(String(autoCreate.parentCode)) : null;
      const code = autoCreate.code;
      const existing = chart.byCode.get(code);
      if (existing) {
        if (!existing.is_active) {
          await connection.execute('UPDATE gl_accounts SET is_active = 1 WHERE id = ?', [
            existing.id,
          ]);
          existing.is_active = true;
        }
        return existing;
      }
      const [res] = await connection.execute(
        `INSERT INTO gl_accounts (account_code, account_name, account_type, parent_id, is_debit, is_active, currency_code)
         VALUES (?, ?, ?, ?, ?, 1, 'CNY')`,
        [
          code,
          autoCreate.name,
          autoCreate.accountType,
          parent ? parent.id : null,
          autoCreate.isDebit ? 1 : 0,
        ]
      );
      const created = {
        id: Number(res.insertId),
        account_code: code,
        account_name: autoCreate.name,
        account_type: autoCreate.accountType,
        parent_id: parent ? parent.id : null,
        is_debit: Boolean(autoCreate.isDebit),
        is_active: true,
        currency_code: 'CNY',
        isLeaf: true,
        has_customer: 0,
        has_supplier: 0,
        has_department: 0,
        has_employee: 0,
        has_project: 0,
      };
      chart.all.push(created);
      chart.active.push(created);
      chart.byCode.set(code, created);
      chart.byId.set(created.id, created);
      return created;
    }

    throw validationError(
      `未找到可用的末级会计科目（${codes.join('/') || '配置缺失'}），请先在会计科目中启用对应明细科目`
    );
  }

  // ==================== 1. 期末外币自动调汇（CAS 19） ====================

  static async loadClosingRates(connection, currencies, asOfDate, customRates = {}) {
    const rateMap = {};
    for (const curr of currencies) {
      const upper = String(curr || '').trim().toUpperCase();
      if (!upper || upper === 'CNY') continue;
      const override = roundRate(customRates?.[upper]);
      if (override) {
        rateMap[upper] = { rate: override, effectiveDate: asOfDate, source: 'manual_input' };
        continue;
      }
      let dbRow;
      try {
        const [rows] = await connection.execute(
          `SELECT rate, effective_date, source
             FROM exchange_rates
            WHERE from_currency = ? AND to_currency = 'CNY'
              AND effective_date <= ? AND deleted_at IS NULL
            ORDER BY effective_date DESC, id DESC
            LIMIT 1`,
          [upper, asOfDate]
        );
        dbRow = rows[0] || null;
        if (!dbRow) {
          const [fallbackRows] = await connection.execute(
            `SELECT rate, effective_date, source
               FROM exchange_rates
              WHERE from_currency = ? AND to_currency = 'CNY' AND deleted_at IS NULL
              ORDER BY effective_date DESC, id DESC
              LIMIT 1`,
            [upper]
          );
          dbRow = fallbackRows[0] || null;
        }
      } catch {
        dbRow = null;
      }
      if (dbRow && roundRate(dbRow.rate)) {
        rateMap[upper] = {
          rate: roundRate(dbRow.rate),
          effectiveDate: toLocalDateString(dbRow.effective_date),
          source: dbRow.source || 'exchange_rates',
        };
      } else {
        rateMap[upper] = { rate: null, effectiveDate: null, source: 'missing' };
      }
    }
    return rateMap;
  }

  static async computeFxExposureItems(connection, chart, period, customRates = {}, foreignOverrides = {}) {
    const endDate = period.endDate;
    const cashAccounts = chart.active.filter(
      (a) =>
        a.isLeaf &&
        a.currency_code !== 'CNY' &&
        MONETARY_CASH_PREFIXES.some((prefix) => String(a.account_code).startsWith(prefix))
    );

    const nextEndDate = addDaysToDateString(endDate, 1);

    // 读取截至期末未结清外币应收与应付发票
    let openArRows = [];
    try {
      const [rows] = await connection.execute(
        `SELECT inv.customer_id,
                COALESCE(c.name, '未知客户') AS customer_name,
                inv.currency_code,
                ROUND(SUM(inv.open_foreign), 2) AS foreign_balance,
                ROUND(SUM(inv.open_foreign * inv.exchange_rate), 2) AS invoice_base_cny
           FROM (
             SELECT i.id,
                    i.customer_id,
                    UPPER(TRIM(i.currency_code)) AS currency_code,
                    COALESCE(NULLIF(i.exchange_rate, 0), 1) AS exchange_rate,
                    i.total_amount - COALESCE((
                      SELECT SUM(ri.amount + COALESCE(ri.discount_amount, 0))
                        FROM ar_receipt_items ri
                        JOIN ar_receipts r ON r.id = ri.receipt_id
                       WHERE ri.invoice_id = i.id
                         AND r.receipt_date <= ?
                         AND (COALESCE(r.status, 'normal') <> 'void' OR r.voided_at >= ?)
                    ), 0) AS open_foreign
               FROM ar_invoices i
              WHERE i.invoice_date <= ?
                AND i.currency_code IS NOT NULL
                AND UPPER(TRIM(i.currency_code)) NOT IN ('', 'CNY')
                AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
           ) inv
           LEFT JOIN customers c ON c.id = inv.customer_id
          WHERE inv.customer_id IS NOT NULL AND ABS(inv.open_foreign) > 0.005
          GROUP BY inv.customer_id, c.name, inv.currency_code
          ORDER BY inv.currency_code, inv.customer_id`,
        [endDate, nextEndDate, endDate]
      );
      openArRows = rows;
    } catch (err) {
      if (!/no such table/i.test(String(err?.message || ''))) throw err;
    }

    let openApRows = [];
    try {
      const [rows] = await connection.execute(
        `SELECT inv.supplier_id,
                COALESCE(s.name, '未知供应商') AS supplier_name,
                inv.currency_code,
                ROUND(SUM(inv.open_foreign), 2) AS foreign_balance,
                ROUND(SUM(inv.open_foreign * inv.exchange_rate), 2) AS invoice_base_cny
           FROM (
             SELECT i.id,
                    i.supplier_id,
                    UPPER(TRIM(i.currency_code)) AS currency_code,
                    COALESCE(NULLIF(i.exchange_rate, 0), 1) AS exchange_rate,
                    i.total_amount - COALESCE((
                      SELECT SUM(pi.amount + COALESCE(pi.discount_amount, 0))
                        FROM ap_payment_items pi
                        JOIN ap_payments p ON p.id = pi.payment_id
                       WHERE pi.invoice_id = i.id
                         AND p.payment_date <= ?
                         AND (COALESCE(p.status, 'normal') <> 'void' OR p.voided_at >= ?)
                    ), 0) AS open_foreign
               FROM ap_invoices i
              WHERE i.invoice_date <= ?
                AND i.currency_code IS NOT NULL
                AND UPPER(TRIM(i.currency_code)) NOT IN ('', 'CNY')
                AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
           ) inv
           LEFT JOIN suppliers s ON s.id = inv.supplier_id
          WHERE inv.supplier_id IS NOT NULL AND ABS(inv.open_foreign) > 0.005
          GROUP BY inv.supplier_id, s.name, inv.currency_code
          ORDER BY inv.currency_code, inv.supplier_id`,
        [endDate, nextEndDate, endDate]
      );
      openApRows = rows;
    } catch (err) {
      if (!/no such table/i.test(String(err?.message || ''))) throw err;
    }

    const currencies = new Set([
      ...cashAccounts.map((a) => a.currency_code),
      ...openArRows.map((r) => r.currency_code),
      ...openApRows.map((r) => r.currency_code),
    ]);
    const rateMap = await this.loadClosingRates(connection, [...currencies], endDate, customRates);

    const items = [];

    // 1) 外币货币资金账户重估
    if (cashAccounts.length > 0) {
      const cashIds = cashAccounts.map((a) => a.id);
      const ph = cashIds.map(() => '?').join(', ');
      const [movRows] = await connection.execute(
        `SELECT ei.account_id,
                COALESCE(SUM(ei.debit_amount - ei.credit_amount), 0) AS net_cny,
                COALESCE(SUM(
                  CASE
                    WHEN ei.foreign_amount IS NULL THEN 0
                    WHEN ei.debit_amount >= ei.credit_amount THEN ABS(ei.foreign_amount)
                    ELSE -ABS(ei.foreign_amount)
                  END
                ), 0) AS net_foreign,
                SUM(CASE WHEN ei.id IS NOT NULL AND ei.foreign_amount IS NULL AND (ei.debit_amount <> 0 OR ei.credit_amount <> 0) AND COALESCE(e.transaction_type, '') <> 'FX_REVALUATION_CASH' AND COALESCE(e.document_number, '') NOT LIKE 'R-FXRC-%' THEN 1 ELSE 0 END) AS missing_fx_lines
           FROM gl_entry_items ei
           JOIN gl_entries e ON e.id = ei.entry_id
          WHERE ei.account_id IN (${ph})
            AND e.is_posted = 1
            AND e.entry_date <= ?
          GROUP BY ei.account_id`,
        [...cashIds, endDate]
      );
      const movByAcc = new Map(movRows.map((r) => [Number(r.account_id), r]));

      for (const acc of cashAccounts) {
        const openingEffective =
          !acc.opening_balance_date || toLocalDateString(acc.opening_balance_date) <= endDate;
        const openingCny = openingEffective
          ? round2(Number(acc.opening_debit || 0) - Number(acc.opening_credit || 0))
          : 0;
        const mov = movByAcc.get(acc.id);
        const bookBalanceCny = round2(openingCny + Number(mov?.net_cny || 0));

        const srcDetails = parseJsonSafe(acc.opening_source_details);
        const hasExplicitOpeningForeign =
          srcDetails && Number.isFinite(Number(srcDetails.foreignAmount));
        const openingForeign = openingEffective && hasExplicitOpeningForeign
          ? Number(srcDetails.foreignAmount)
          : 0;

        const itemKey = `cash:${acc.id}`;
        const hasOverride =
          foreignOverrides &&
          foreignOverrides[itemKey] !== undefined &&
          foreignOverrides[itemKey] !== null &&
          foreignOverrides[itemKey] !== '' &&
          Number.isFinite(Number(foreignOverrides[itemKey]));

        const rateInfo = rateMap[acc.currency_code] || { rate: null };
        const closingRate = rateInfo.rate;

        const unrecordedForeignHistory =
          (Math.abs(openingCny) > 0.005 && !hasExplicitOpeningForeign) ||
          Number(mov?.missing_fx_lines || 0) > 0;

        let foreignBalance;
        let needsForeignConfirm = false;
        if (hasOverride) {
          foreignBalance = round2(Number(foreignOverrides[itemKey]));
        } else if (unrecordedForeignHistory) {
          needsForeignConfirm = Math.abs(bookBalanceCny) > 0.005;
          foreignBalance =
            closingRate && closingRate > 0 ? round2(bookBalanceCny / closingRate) : 0;
        } else {
          foreignBalance = round2(openingForeign + Number(mov?.net_foreign || 0));
        }

        if (Math.abs(bookBalanceCny) < 0.005 && Math.abs(foreignBalance) < 0.005) {
          continue;
        }

        const revaluedCny =
          closingRate && !needsForeignConfirm
            ? round2(foreignBalance * closingRate)
            : bookBalanceCny;
        const deltaCny =
          closingRate && !needsForeignConfirm ? round2(revaluedCny - bookBalanceCny) : 0;

        items.push({
          key: itemKey,
          category: 'cash',
          categoryLabel: '外币货币资金',
          accountId: acc.id,
          accountCode: acc.account_code,
          accountName: acc.account_name,
          partyId: null,
          partyName: '-',
          currencyCode: acc.currency_code,
          foreignBalance,
          carryingCny: bookBalanceCny,
          closingRate,
          revaluedCny,
          deltaCny,
          needsForeignConfirm,
          note: needsForeignConfirm
            ? '存在未记录原币金额的历史期初/凭证，请在原币余额栏核对填入月末银行对账单原币余额后再调汇'
            : '',
        });
      }
    }

    // 读取历史已入账的往来调汇净累计本位币调整额（含次月初自动红冲 FX_REVALUATION_PARTY_REVERSAL，按科目+客商归集，避免跨月重复或漏算调汇）
    const [priorPartyRevals] = await connection.execute(
      `SELECT ei.account_id, ei.customer_id, ei.supplier_id,
              COALESCE(SUM(ei.debit_amount - ei.credit_amount), 0) AS net_debit_cny
         FROM gl_entry_items ei
         JOIN gl_entries e ON e.id = ei.entry_id
        WHERE e.is_posted = 1
          AND COALESCE(e.is_reversed, 0) = 0
          AND e.reversal_entry_id IS NULL
          AND e.entry_date <= ?
          AND e.transaction_type IN ('FX_REVALUATION_PARTY', 'FX_REVALUATION_PARTY_REVERSAL')
        GROUP BY ei.account_id, ei.customer_id, ei.supplier_id`,
      [endDate]
    );
    const priorArAdjust = new Map();
    const priorApAdjust = new Map();
    for (const r of priorPartyRevals) {
      if (r.customer_id) {
        priorArAdjust.set(
          `${r.account_id}:${r.customer_id}`,
          round2(Number(r.net_debit_cny || 0))
        );
      }
      if (r.supplier_id) {
        priorApAdjust.set(
          `${r.account_id}:${r.supplier_id}`,
          round2(-Number(r.net_debit_cny || 0))
        );
      }
    }

    // 2) 外币应收账款（按客户+币种）
    const arRoot = chart.byCode.get(accountingConfig.getAccountCode('ACCOUNTS_RECEIVABLE') || '1122');
    for (const row of openArRows) {
      const arLeaf = arRoot
        ? this.resolveLeafDescendant(chart, arRoot, row.currency_code)
        : await this.resolveOrEnsureLeafAccount(connection, chart, {
            configKey: 'ACCOUNTS_RECEIVABLE',
            candidateCodes: ['112202', '1122'],
            preferredCurrency: row.currency_code,
          });
      if (!arLeaf) continue;
      const priorAdj = priorArAdjust.get(`${arLeaf.id}:${row.customer_id}`) || 0;
      const carryingCny = round2(Number(row.invoice_base_cny || 0) + priorAdj);
      const foreignBalance = round2(Number(row.foreign_balance || 0));
      const closingRate = rateMap[row.currency_code]?.rate || null;
      const revaluedCny = closingRate ? round2(foreignBalance * closingRate) : carryingCny;
      const deltaCny = closingRate ? round2(revaluedCny - carryingCny) : 0;

      items.push({
        key: `ar:${arLeaf.id}:${row.customer_id}:${row.currency_code}`,
        category: 'ar',
        categoryLabel: '外币应收账款',
        accountId: arLeaf.id,
        accountCode: arLeaf.account_code,
        accountName: arLeaf.account_name,
        partyId: Number(row.customer_id),
        partyName: row.customer_name,
        currencyCode: row.currency_code,
        foreignBalance,
        carryingCny,
        closingRate,
        revaluedCny,
        deltaCny,
        needsForeignConfirm: false,
        note: '',
      });
    }

    // 3) 外币应付账款（按供应商+币种）
    const apRoot = chart.byCode.get(accountingConfig.getAccountCode('ACCOUNTS_PAYABLE') || '2202');
    for (const row of openApRows) {
      const apLeaf = apRoot
        ? this.resolveLeafDescendant(chart, apRoot, row.currency_code)
        : await this.resolveOrEnsureLeafAccount(connection, chart, {
            configKey: 'ACCOUNTS_PAYABLE',
            candidateCodes: ['220203', '220202', '2202'],
            preferredCurrency: row.currency_code,
          });
      if (!apLeaf) continue;
      const priorAdj = priorApAdjust.get(`${apLeaf.id}:${row.supplier_id}`) || 0;
      const carryingCny = round2(Number(row.invoice_base_cny || 0) + priorAdj);
      const foreignBalance = round2(Number(row.foreign_balance || 0));
      const closingRate = rateMap[row.currency_code]?.rate || null;
      const revaluedCny = closingRate ? round2(foreignBalance * closingRate) : carryingCny;
      // 负债账面减少为汇兑收益(+)，负债账面增加为汇兑损失(-)
      const deltaCny = closingRate ? round2(carryingCny - revaluedCny) : 0;

      items.push({
        key: `ap:${apLeaf.id}:${row.supplier_id}:${row.currency_code}`,
        category: 'ap',
        categoryLabel: '外币应付账款',
        accountId: apLeaf.id,
        accountCode: apLeaf.account_code,
        accountName: apLeaf.account_name,
        partyId: Number(row.supplier_id),
        partyName: row.supplier_name,
        currencyCode: row.currency_code,
        foreignBalance,
        carryingCny,
        closingRate,
        revaluedCny,
        deltaCny,
        needsForeignConfirm: false,
        note: '',
      });
    }

    const totalNetGainLoss = round2(items.reduce((sum, it) => sum + it.deltaCny, 0));
    const cashGainLoss = round2(
      items.filter((it) => it.category === 'cash').reduce((sum, it) => sum + it.deltaCny, 0)
    );
    const partyGainLoss = round2(
      items.filter((it) => it.category !== 'cash').reduce((sum, it) => sum + it.deltaCny, 0)
    );

    return {
      currencies: Object.entries(rateMap).map(([currencyCode, info]) => ({
        currencyCode,
        closingRate: info.rate,
        effectiveDate: info.effectiveDate,
        source: info.source,
      })),
      items,
      summary: {
        itemCount: items.length,
        adjustableCount: items.filter((it) => Math.abs(it.deltaCny) >= 0.01).length,
        cashGainLoss,
        partyGainLoss,
        totalNetGainLoss,
      },
    };
  }

  static async previewFxRevaluation({ periodId, rates = {}, foreignOverrides = {} } = {}) {
    const connection = await db.pool.getConnection();
    try {
      const period = await this.loadPeriod(connection, periodId, false);
      const chart = await this.loadChartIndex(connection);
      const existingEntries = await this.findActiveWizardEntries(
        connection,
        period.id,
        WIZARD_TRANSACTION_TYPES.fx
      );
      const fxAccount =
        (await this.resolveOrEnsureLeafAccount(connection, chart, {
          configKey: 'EXCHANGE_GAIN_LOSS',
          candidateCodes: ['660304', '560304', '6603', '5603'],
          nameRegex: /汇兑损益/,
          autoCreate: null,
        })) || {
          id: null,
          account_code: '660304',
          account_name: '汇兑损益',
        };
      const computed = await this.computeFxExposureItems(
        connection,
        chart,
        period,
        rates,
        foreignOverrides
      );
      const missingRateCurrencies = computed.currencies
        .filter((c) => !c.closingRate)
        .map((c) => c.currencyCode);

      return {
        period,
        fxGainLossAccount: {
          id: fxAccount.id,
          code: fxAccount.account_code,
          name: fxAccount.account_name,
        },
        alreadyExecuted: existingEntries.length > 0,
        existingEntries,
        missingRateCurrencies,
        canExecute:
          !period.isClosed &&
          !period.isLocked &&
          existingEntries.length === 0 &&
          missingRateCurrencies.length === 0 &&
          computed.summary.adjustableCount > 0,
        ...computed,
      };
    } finally {
      connection.release();
    }
  }

  static async executeFxRevaluation({ periodId, rates = {}, foreignOverrides = {}, userId } = {}) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const period = await this.loadPeriod(connection, periodId, true);
      this.assertMutablePeriod(period);

      const existing = await this.findActiveWizardEntries(
        connection,
        period.id,
        WIZARD_TRANSACTION_TYPES.fx,
        true
      );
      if (existing.length > 0) {
        throw validationError(
          `本期已存在期末调汇凭证（${existing.map((e) => e.voucherDisplay).join('、')}），如需重算请先点击「冲回本期调汇」`
        );
      }

      const chart = await this.loadChartIndex(connection);
      const fxAccount = await this.resolveOrEnsureLeafAccount(connection, chart, {
        configKey: 'EXCHANGE_GAIN_LOSS',
        candidateCodes: ['660304', '560304', '6603', '5603'],
        nameRegex: /汇兑损益/,
        autoCreate: {
          code: '660304',
          name: '汇兑损益',
          accountType: '费用',
          parentCode: '6603',
          isDebit: true,
        },
      });

      const computed = await this.computeFxExposureItems(
        connection,
        chart,
        period,
        rates,
        foreignOverrides
      );
      const missingRates = computed.currencies.filter((c) => !c.closingRate);
      if (missingRates.length > 0) {
        throw validationError(
          `请先填写期末基准汇率：${missingRates.map((c) => c.currencyCode).join('、')}`
        );
      }

      const actorId = await resolveActorUserId(connection, userId);

      // 固化本期采用的月末调汇汇率至 exchange_rates 留痕
      for (const curr of computed.currencies) {
        if (!curr.closingRate) continue;
        try {
          await connection.execute(
            `INSERT INTO exchange_rates (from_currency, to_currency, rate, effective_date, source, created_by)
             VALUES (?, 'CNY', ?, ?, 'period_end_revaluation', ?)`,
            [curr.currencyCode, curr.closingRate, period.endDate, actorId]
          );
        } catch {
          try {
            await connection.execute(
              `UPDATE exchange_rates
                  SET rate = ?, source = 'period_end_revaluation', deleted_at = NULL
                WHERE from_currency = ? AND to_currency = 'CNY' AND effective_date = ?`,
              [curr.closingRate, curr.currencyCode, period.endDate]
            );
          } catch {
            // 若沙箱无 exchange_rates 表则忽略
          }
        }
      }

      const adjustable = computed.items.filter((it) => Math.abs(it.deltaCny) >= 0.01);
      if (!adjustable.length) {
        throw validationError('本期外币账户按期末汇率折算无汇兑差额，无需生成调汇凭证');
      }

      const createdEntryIds = [];
      const cashItems = adjustable.filter((it) => it.category === 'cash');
      const partyItems = adjustable.filter((it) => it.category !== 'cash');

      // 凭证 A：外币货币资金期末调汇（独立成单以自动对接现金流量表「四、汇率变动对现金及现金等价物的影响」）
      if (cashItems.length > 0) {
        const lines = [];
        let netGainCents = 0;
        for (const it of cashItems) {
          const absVal = Math.abs(it.deltaCny);
          lines.push({
            account_id: it.accountId,
            debit_amount: it.deltaCny > 0 ? absVal : 0,
            credit_amount: it.deltaCny < 0 ? absVal : 0,
            currency_code: 'CNY',
            exchange_rate: 1,
            description: `${period.periodName}期末调汇 ${it.accountName} (${it.currencyCode} ${it.foreignBalance.toFixed(2)} @ ${it.closingRate})`,
          });
          netGainCents += Math.round(it.deltaCny * 100);
        }
        if (netGainCents !== 0) {
          lines.push({
            account_id: fxAccount.id,
            debit_amount: netGainCents < 0 ? -netGainCents / 100 : 0,
            credit_amount: netGainCents > 0 ? netGainCents / 100 : 0,
            currency_code: 'CNY',
            exchange_rate: 1,
            description: `${period.periodName}外币货币资金期末汇兑损益`,
          });
        }
        const cashEntryId = await financeModel.createEntry(
          {
            voucher_word: '转',
            entry_date: period.endDate,
            posting_date: period.endDate,
            period_id: period.id,
            document_type: DOCUMENT_TYPES.ADJUSTMENT,
            document_number: `FXRC-${period.periodName}`,
            transaction_type: 'FX_REVALUATION_CASH',
            description: `${period.periodName} 外币货币资金期末调汇`,
            created_by: actorId,
            posted_by: actorId,
            status: 'posted',
            is_posted: 1,
          },
          lines,
          connection
        );
        createdEntryIds.push(cashEntryId);
      }

      // 凭证 B：外币应收/应付往来期末调汇（携带客户/供应商辅助核算）
      if (partyItems.length > 0) {
        const lines = [];
        let netGainCents = 0;
        for (const it of partyItems) {
          const absVal = Math.abs(it.deltaCny);
          if (it.category === 'ar') {
            // 应收资产：deltaCny > 0 借应收，deltaCny < 0 贷应收（纯本位币调汇，不改变原币余额）
            lines.push({
              account_id: it.accountId,
              customer_id: it.partyId,
              debit_amount: it.deltaCny > 0 ? absVal : 0,
              credit_amount: it.deltaCny < 0 ? absVal : 0,
              currency_code: 'CNY',
              exchange_rate: 1,
              description: `${period.periodName}应收期末调汇 ${it.partyName} (${it.currencyCode} ${it.foreignBalance.toFixed(2)} @ ${it.closingRate})`,
            });
          } else {
            // 应付负债：deltaCny > 0（收益，负债减少）借应付；deltaCny < 0（损失，负债增加）贷应付
            lines.push({
              account_id: it.accountId,
              supplier_id: it.partyId,
              debit_amount: it.deltaCny > 0 ? absVal : 0,
              credit_amount: it.deltaCny < 0 ? absVal : 0,
              currency_code: 'CNY',
              exchange_rate: 1,
              description: `${period.periodName}应付期末调汇 ${it.partyName} (${it.currencyCode} ${it.foreignBalance.toFixed(2)} @ ${it.closingRate})`,
            });
          }
          netGainCents += Math.round(it.deltaCny * 100);
        }
        if (netGainCents !== 0) {
          lines.push({
            account_id: fxAccount.id,
            debit_amount: netGainCents < 0 ? -netGainCents / 100 : 0,
            credit_amount: netGainCents > 0 ? netGainCents / 100 : 0,
            currency_code: 'CNY',
            exchange_rate: 1,
            description: `${period.periodName}外币往来期末汇兑损益`,
          });
        }
        const partyEntryId = await financeModel.createEntry(
          {
            voucher_word: '转',
            entry_date: period.endDate,
            posting_date: period.endDate,
            period_id: period.id,
            document_type: DOCUMENT_TYPES.ADJUSTMENT,
            document_number: `FXRP-${period.periodName}`,
            transaction_type: 'FX_REVALUATION_PARTY',
            description: `${period.periodName} 外币往来款项期末调汇`,
            created_by: actorId,
            posted_by: actorId,
            status: 'posted',
            is_posted: 1,
          },
          lines,
          connection
        );
        createdEntryIds.push(partyEntryId);

        // CAS 19 次月初自动生成未实现往来调汇回冲凭证（避免跨月按即期汇率结算后残留往来本位币差额）
        const nextPeriodReversalId = await this.createNextPeriodPartyFxReversal(
          connection,
          period,
          lines,
          actorId
        );
        if (nextPeriodReversalId) {
          createdEntryIds.push(nextPeriodReversalId);
        }
      }

      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES ('finance', 'fx_revaluation', ?, ?, NOW())`,
        [
          String(actorId),
          JSON.stringify({
            periodId: period.id,
            periodName: period.periodName,
            entryIds: createdEntryIds,
            summary: computed.summary,
            message: `${period.periodName} 期末外币调汇完成（生成 ${createdEntryIds.length} 张凭证）`,
          }),
        ]
      );

      await connection.commit();
      logger.info(`[期末调汇] ${period.periodName} 完成，生成凭证 ID: ${createdEntryIds.join(',')}`);
      return {
        period,
        entryIds: createdEntryIds,
        summary: computed.summary,
        message: `${period.periodName} 期末外币调汇完成，已生成 ${createdEntryIds.length} 张记账凭证`,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  static async createNextPeriodPartyFxReversal(connection, period, partyLines, actorId) {
    if (!Array.isArray(partyLines) || partyLines.length === 0) return null;
    let nextPeriods;
    try {
      const [rows] = await connection.execute(
        `SELECT id, period_name, start_date, is_closed, is_locked
           FROM gl_periods
          WHERE start_date > ?
          ORDER BY start_date ASC
          LIMIT 1
          LOCK IN SHARE MODE`,
        [period.endDate]
      );
      nextPeriods = rows || [];
    } catch {
      return null;
    }
    const nextPeriod = nextPeriods[0];
    if (!nextPeriod || Number(nextPeriod.is_closed) || Number(nextPeriod.is_locked)) {
      return null;
    }

    const docNo = `FXRPR-${period.periodName}`;
    const [existing] = await connection.execute(
      `SELECT id FROM gl_entries
        WHERE transaction_type = 'FX_REVALUATION_PARTY_REVERSAL'
          AND document_number = ?
          AND COALESCE(is_reversed, 0) = 0
        LIMIT 1`,
      [docNo]
    );
    if (existing.length > 0) return existing[0].id;

    const nextStartDate = String(nextPeriod.start_date).slice(0, 10);
    const reversedLines = partyLines.map((line) => ({
      ...line,
      debit_amount: line.credit_amount || 0,
      credit_amount: line.debit_amount || 0,
      description: `月初自动回冲上期往来调汇: ${line.description || ''}`.slice(0, 200),
    }));

    return await financeModel.createEntry(
      {
        voucher_word: '转',
        entry_date: nextStartDate,
        posting_date: nextStartDate,
        period_id: nextPeriod.id,
        document_type: DOCUMENT_TYPES.ADJUSTMENT,
        document_number: docNo,
        transaction_type: 'FX_REVALUATION_PARTY_REVERSAL',
        description: `${nextPeriod.period_name || nextStartDate} 月初自动回冲 ${period.periodName} 未实现往来汇兑损益`,
        created_by: actorId,
        posted_by: actorId,
        status: 'posted',
        is_posted: 1,
      },
      reversedLines,
      connection
    );
  }

  static async ensurePriorPeriodPartyFxReversal(connection, currentPeriod, actorId = null) {
    if (!connection || !currentPeriod?.id || !currentPeriod?.start_date) return null;
    if (Number(currentPeriod.is_closed) || Number(currentPeriod.is_locked)) return null;
    try {
      const [prevPeriods] = await connection.execute(
        `SELECT id, period_name, end_date
           FROM gl_periods
          WHERE end_date < ?
          ORDER BY end_date DESC, id DESC
          LIMIT 1`,
        [currentPeriod.start_date]
      );
      const prevPeriod = prevPeriods?.[0];
      if (!prevPeriod?.id || !prevPeriod?.period_name) return null;

      const [partyEntries] = await connection.execute(
        `SELECT id
           FROM gl_entries
          WHERE period_id = ?
            AND transaction_type = 'FX_REVALUATION_PARTY'
            AND COALESCE(is_posted, 0) = 1
            AND COALESCE(is_reversed, 0) = 0
            AND NOT EXISTS (
              SELECT 1 FROM gl_entries src WHERE src.reversal_entry_id = gl_entries.id
            )
          ORDER BY id DESC
          LIMIT 1`,
        [prevPeriod.id]
      );
      const sourceEntry = partyEntries?.[0];
      if (!sourceEntry?.id) return null;

      const docNo = `FXRPR-${prevPeriod.period_name}`;
      const [existing] = await connection.execute(
        `SELECT id FROM gl_entries
          WHERE transaction_type = 'FX_REVALUATION_PARTY_REVERSAL'
            AND document_number = ?
            AND COALESCE(is_reversed, 0) = 0
          LIMIT 1`,
        [docNo]
      );
      if (existing?.length > 0) return existing[0].id;

      const [sourceLines] = await connection.execute(
        `SELECT account_id, debit_amount, credit_amount, description,
                department_id, cost_center_id, customer_id, supplier_id,
                employee_id, employee_source, project_id, project_name,
                invoice_number, settlement_method, currency_code, exchange_rate, foreign_amount
           FROM gl_entry_items
          WHERE entry_id = ?
          ORDER BY id ASC`,
        [sourceEntry.id]
      );
      if (!sourceLines?.length) return null;

      const startDate = String(currentPeriod.start_date).slice(0, 10);
      const resolvedActor = await resolveActorUserId(connection, actorId);
      const reversedLines = sourceLines.map((line) => ({
        ...line,
        debit_amount: Number(line.credit_amount || 0),
        credit_amount: Number(line.debit_amount || 0),
        description: `月初自动回冲上期往来调汇: ${line.description || ''}`.slice(0, 200),
      }));

      return await financeModel.createEntry(
        {
          voucher_word: '转',
          entry_date: startDate,
          posting_date: startDate,
          period_id: currentPeriod.id,
          document_type: DOCUMENT_TYPES.ADJUSTMENT,
          document_number: docNo,
          transaction_type: 'FX_REVALUATION_PARTY_REVERSAL',
          description: `${currentPeriod.period_name || startDate} 月初自动回冲 ${prevPeriod.period_name} 未实现往来汇兑损益`,
          created_by: resolvedActor,
          posted_by: resolvedActor,
          status: 'posted',
          is_posted: 1,
        },
        reversedLines,
        connection
      );
    } catch {
      return null;
    }
  }

  // ==================== 2. 月末增值税结转及附加税计提 ====================

  static async computeVatAndSurcharges(connection, chart, period, options = {}) {
    const vatPrefix = accountingConfig.getAccountCode('VAT_PAYABLE') || '222101';
    const vatAccounts = chart.active.filter(
      (a) => a.isLeaf && String(a.account_code).startsWith(String(vatPrefix))
    );

    let netVatCreditCny = 0;
    let periodOutputVat = 0;
    let periodInputVat = 0;
    let periodInputTransferOut = 0;
    let detectedExportOffset = 0;
    const vatBreakdown = [];

    if (vatAccounts.length > 0) {
      const ids = vatAccounts.map((a) => a.id);
      const ph = ids.map(() => '?').join(', ');
      const [rows] = await connection.execute(
        `SELECT ei.account_id,
                COALESCE(SUM(CASE WHEN e.entry_date <= ? THEN ei.debit_amount - ei.credit_amount ELSE 0 END), 0) AS cum_net_debit,
                COALESCE(SUM(CASE WHEN e.entry_date BETWEEN ? AND ? THEN ei.debit_amount ELSE 0 END), 0) AS period_debit,
                COALESCE(SUM(CASE WHEN e.entry_date BETWEEN ? AND ? THEN ei.credit_amount ELSE 0 END), 0) AS period_credit
           FROM gl_entry_items ei
           JOIN gl_entries e ON e.id = ei.entry_id
          WHERE ei.account_id IN (${ph})
            AND e.is_posted = 1
          GROUP BY ei.account_id`,
        [period.endDate, period.startDate, period.endDate, period.startDate, period.endDate, ...ids]
      );
      const byId = new Map(rows.map((r) => [Number(r.account_id), r]));

      for (const acc of vatAccounts) {
        const openingEff =
          !acc.opening_balance_date || toLocalDateString(acc.opening_balance_date) <= period.endDate;
        const openNetDebit = openingEff
          ? Number(acc.opening_debit || 0) - Number(acc.opening_credit || 0)
          : 0;
        const mov = byId.get(acc.id);
        const endingNetDebit = round2(openNetDebit + Number(mov?.cum_net_debit || 0));
        const pDebit = round2(Number(mov?.period_debit || 0));
        const pCredit = round2(Number(mov?.period_credit || 0));

        // 应交增值税总类净贷方 = -(endingNetDebit)
        netVatCreditCny = round2(netVatCreditCny - endingNetDebit);

        if (/销项/.test(acc.account_name) || acc.account_code.endsWith('005')) {
          periodOutputVat = round2(periodOutputVat + pCredit - pDebit);
        } else if (/进项税额转出/.test(acc.account_name) || acc.account_code.endsWith('007')) {
          periodInputTransferOut = round2(periodInputTransferOut + pCredit - pDebit);
        } else if (/进项/.test(acc.account_name) || acc.account_code.endsWith('001')) {
          periodInputVat = round2(periodInputVat + pDebit - pCredit);
        } else if (/出口抵减/.test(acc.account_name) || acc.account_code.endsWith('008')) {
          detectedExportOffset = round2(detectedExportOffset + Math.max(0, pDebit - pCredit));
        }

        if (Math.abs(endingNetDebit) >= 0.01 || pDebit >= 0.01 || pCredit >= 0.01) {
          vatBreakdown.push({
            accountCode: acc.account_code,
            accountName: acc.account_name,
            periodDebit: pDebit,
            periodCredit: pCredit,
            endingBalance: Math.abs(endingNetDebit),
            direction: endingNetDebit > 0.005 ? '借' : endingNetDebit < -0.005 ? '贷' : '平',
          });
        }
      }
    }

    const autoUnpaidVat = netVatCreditCny > 0.005 ? round2(netVatCreditCny) : 0;
    const closingInputCredit = netVatCreditCny < -0.005 ? round2(-netVatCreditCny) : 0;

    const unpaidVatTransfer =
      options.unpaidVatAmount !== undefined &&
      options.unpaidVatAmount !== null &&
      options.unpaidVatAmount !== ''
        ? Math.max(0, round2(options.unpaidVatAmount))
        : autoUnpaidVat;

    const exportOffsetTax =
      options.exportOffsetAmount !== undefined &&
      options.exportOffsetAmount !== null &&
      options.exportOffsetAmount !== ''
        ? Math.max(0, round2(options.exportOffsetAmount))
        : detectedExportOffset;

    const surchargeBase = round2(unpaidVatTransfer + exportOffsetTax);
    const halfReduction = Boolean(options.halfReduction);
    const discountFactor = halfReduction ? 0.5 : 1;

    const cityTaxRatePct =
      options.cityTaxRate !== undefined && options.cityTaxRate !== null
        ? Math.max(0, Number(options.cityTaxRate))
        : 7;
    const eduRatePct =
      options.eduSurchargeRate !== undefined && options.eduSurchargeRate !== null
        ? Math.max(0, Number(options.eduSurchargeRate))
        : 3;
    const localEduRatePct =
      options.localEduSurchargeRate !== undefined && options.localEduSurchargeRate !== null
        ? Math.max(0, Number(options.localEduSurchargeRate))
        : 2;

    const cityTaxAmount = round2(surchargeBase * (cityTaxRatePct / 100) * discountFactor);
    const eduSurchargeAmount = round2(surchargeBase * (eduRatePct / 100) * discountFactor);
    const localEduAmount = round2(surchargeBase * (localEduRatePct / 100) * discountFactor);
    const totalSurcharges = round2(cityTaxAmount + eduSurchargeAmount + localEduAmount);

    return {
      vatBreakdown,
      periodOutputVat,
      periodInputVat,
      periodInputTransferOut,
      autoUnpaidVat,
      unpaidVatTransfer,
      closingInputCredit,
      detectedExportOffset,
      exportOffsetTax,
      surchargeBase,
      halfReduction,
      rates: {
        cityTaxRate: cityTaxRatePct,
        eduSurchargeRate: eduRatePct,
        localEduSurchargeRate: localEduRatePct,
      },
      surcharges: {
        cityTaxAmount,
        eduSurchargeAmount,
        localEduAmount,
        totalSurcharges,
      },
    };
  }

  static async previewVatAndSurcharges(params = {}) {
    const connection = await db.pool.getConnection();
    try {
      const period = await this.loadPeriod(connection, params.periodId, false);
      const chart = await this.loadChartIndex(connection);
      const existingEntries = await this.findActiveWizardEntries(
        connection,
        period.id,
        WIZARD_TRANSACTION_TYPES.vat
      );
      const computed = await this.computeVatAndSurcharges(connection, chart, period, params);
      const hasPayableWork =
        computed.unpaidVatTransfer >= 0.01 || computed.surcharges.totalSurcharges >= 0.01;

      return {
        period,
        alreadyExecuted: existingEntries.length > 0,
        existingEntries,
        canExecute:
          !period.isClosed && !period.isLocked && existingEntries.length === 0 && hasPayableWork,
        ...computed,
      };
    } finally {
      connection.release();
    }
  }

  static async executeVatAndSurcharges(params = {}) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const period = await this.loadPeriod(connection, params.periodId, true);
      this.assertMutablePeriod(period);

      const existing = await this.findActiveWizardEntries(
        connection,
        period.id,
        WIZARD_TRANSACTION_TYPES.vat,
        true
      );
      if (existing.length > 0) {
        throw validationError(
          `本期已存在增值税结转/附加税计提凭证（${existing.map((e) => e.voucherDisplay).join('、')}），如需重算请先点击「冲回本期计提」`
        );
      }

      const chart = await this.loadChartIndex(connection);
      const computed = await this.computeVatAndSurcharges(connection, chart, period, params);

      if (computed.unpaidVatTransfer < 0.01 && computed.surcharges.totalSurcharges < 0.01) {
        throw validationError(
          computed.closingInputCredit > 0
            ? `本期留抵税额 ¥${computed.closingInputCredit.toFixed(2)} 且无免抵税额，无需生成转出未交增值税及附加税凭证`
            : '本期应转出未交增值税及附加税均为 0，无需生成凭证'
        );
      }

      const actorId = await resolveActorUserId(connection, params.userId);
      const createdEntryIds = [];

      // 凭证 A：转出未交增值税（借：222101003 转出未交增值税，贷：222117 未交增值税）
      if (computed.unpaidVatTransfer >= 0.01) {
        const transferOutAcc = await this.resolveOrEnsureLeafAccount(connection, chart, {
          configKey: 'VAT_TRANSFER_OUT_UNPAID',
          candidateCodes: ['222101003', '222101'],
          nameRegex: /转出未交增值税/,
          autoCreate: {
            code: '222101003',
            name: '转出未交增值税',
            accountType: '负债',
            parentCode: '222101',
            isDebit: false,
          },
        });
        const unpaidVatAcc = await this.resolveOrEnsureLeafAccount(connection, chart, {
          configKey: 'VAT_UNPAID',
          candidateCodes: ['222117'],
          nameRegex: /^未交增值税$/,
          autoCreate: {
            code: '222117',
            name: '未交增值税',
            accountType: '负债',
            parentCode: '2221',
            isDebit: false,
          },
        });

        const vatEntryId = await financeModel.createEntry(
          {
            voucher_word: '转',
            entry_date: period.endDate,
            posting_date: period.endDate,
            period_id: period.id,
            document_type: DOCUMENT_TYPES.ADJUSTMENT,
            document_number: `VAT-${period.periodName}`,
            transaction_type: 'VAT_MONTH_END_TRANSFER',
            description: `${period.periodName} 月末结转未交增值税`,
            created_by: actorId,
            posted_by: actorId,
            status: 'posted',
            is_posted: 1,
          },
          [
            {
              account_id: transferOutAcc.id,
              debit_amount: computed.unpaidVatTransfer,
              credit_amount: 0,
              description: `${period.periodName}结转本月应交未交增值税`,
            },
            {
              account_id: unpaidVatAcc.id,
              debit_amount: 0,
              credit_amount: computed.unpaidVatTransfer,
              description: `${period.periodName}结转本月应交未交增值税`,
            },
          ],
          connection
        );
        createdEntryIds.push(vatEntryId);
      }

      // 凭证 B：计提城建税、教育费附加、地方教育附加
      if (computed.surcharges.totalSurcharges >= 0.01) {
        const surchargeLines = [];
        const pairs = [
          {
            amount: computed.surcharges.cityTaxAmount,
            label: '城市维护建设税',
            expKey: 'CITY_MAINTENANCE_TAX_EXPENSE',
            expCodes: ['640302', '540302', '6403'],
            expCreate: { code: '640302', name: '城市维护建设税', accountType: '费用', parentCode: '6403', isDebit: true },
            payKey: 'CITY_MAINTENANCE_TAX_PAYABLE',
            payCodes: ['222107'],
            payCreate: { code: '222107', name: '应交城市维护建设税', accountType: '负债', parentCode: '2221', isDebit: false },
          },
          {
            amount: computed.surcharges.eduSurchargeAmount,
            label: '教育费附加',
            expKey: 'EDUCATION_SURCHARGE_EXPENSE',
            expCodes: ['640306', '540306', '6403'],
            expCreate: { code: '640306', name: '教育费附加', accountType: '费用', parentCode: '6403', isDebit: true },
            payKey: 'EDUCATION_SURCHARGE_PAYABLE',
            payCodes: ['222112'],
            payCreate: { code: '222112', name: '应交教育费附加', accountType: '负债', parentCode: '2221', isDebit: false },
          },
          {
            amount: computed.surcharges.localEduAmount,
            label: '地方教育费附加',
            expKey: 'LOCAL_EDU_SURCHARGE_EXPENSE',
            expCodes: ['640307', '540307', '6403'],
            expCreate: { code: '640307', name: '地方教育费附加', accountType: '费用', parentCode: '6403', isDebit: true },
            payKey: 'LOCAL_EDU_SURCHARGE_PAYABLE',
            payCodes: ['222113'],
            payCreate: { code: '222113', name: '应交地方教育费附加', accountType: '负债', parentCode: '2221', isDebit: false },
          },
        ];

        for (const p of pairs) {
          if (p.amount < 0.01) continue;
          const expAcc = await this.resolveOrEnsureLeafAccount(connection, chart, {
            configKey: p.expKey,
            candidateCodes: p.expCodes,
            nameRegex: new RegExp(`^${p.label}$`),
            autoCreate: p.expCreate,
          });
          const payAcc = await this.resolveOrEnsureLeafAccount(connection, chart, {
            configKey: p.payKey,
            candidateCodes: p.payCodes,
            nameRegex: new RegExp(p.label),
            autoCreate: p.payCreate,
          });
          surchargeLines.push({
            account_id: expAcc.id,
            debit_amount: p.amount,
            credit_amount: 0,
            description: `${period.periodName}计提${p.label}（计税基数 ¥${computed.surchargeBase.toFixed(2)}）`,
          });
          surchargeLines.push({
            account_id: payAcc.id,
            debit_amount: 0,
            credit_amount: p.amount,
            description: `${period.periodName}计提${p.label}`,
          });
        }

        if (surchargeLines.length > 0) {
          const surEntryId = await financeModel.createEntry(
            {
              voucher_word: '转',
              entry_date: period.endDate,
              posting_date: period.endDate,
              period_id: period.id,
              document_type: DOCUMENT_TYPES.ADJUSTMENT,
              document_number: `SUR-${period.periodName}`,
              transaction_type: 'TAX_SURCHARGE_ACCRUAL',
              description: `${period.periodName} 月末计提城建税及教育费附加`,
              created_by: actorId,
              posted_by: actorId,
              status: 'posted',
              is_posted: 1,
            },
            surchargeLines,
            connection
          );
          createdEntryIds.push(surEntryId);
        }
      }

      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES ('finance', 'vat_surcharge_accrual', ?, ?, NOW())`,
        [
          String(actorId),
          JSON.stringify({
            periodId: period.id,
            periodName: period.periodName,
            entryIds: createdEntryIds,
            unpaidVatTransfer: computed.unpaidVatTransfer,
            exportOffsetTax: computed.exportOffsetTax,
            surcharges: computed.surcharges,
            message: `${period.periodName} 增值税结转及附加税计提完成（未交增值税 ¥${computed.unpaidVatTransfer.toFixed(2)}，附加税 ¥${computed.surcharges.totalSurcharges.toFixed(2)}）`,
          }),
        ]
      );

      await connection.commit();
      logger.info(`[月末税金计提] ${period.periodName} 完成，生成凭证 ID: ${createdEntryIds.join(',')}`);
      return {
        period,
        entryIds: createdEntryIds,
        unpaidVatTransfer: computed.unpaidVatTransfer,
        surcharges: computed.surcharges,
        message: `${period.periodName} 增值税结转及附加税计提完成，已生成 ${createdEntryIds.length} 张记账凭证`,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  // ==================== 3. 应收账款坏账准备月末差额计提 ====================

  static async computeBadDebtProvision(connection, chart, period, customRates = {}) {
    const endDate = period.endDate;
    const nextEndDate = addDaysToDateString(endDate, 1);
    const rates = {
      current: customRates?.current !== undefined ? Math.max(0, Number(customRates.current)) : 0,
      within30Days:
        customRates?.within30Days !== undefined ? Math.max(0, Number(customRates.within30Days)) : 1,
      within60Days:
        customRates?.within60Days !== undefined ? Math.max(0, Number(customRates.within60Days)) : 5,
      within90Days:
        customRates?.within90Days !== undefined
          ? Math.max(0, Number(customRates.within90Days))
          : 10,
      over90Days:
        customRates?.over90Days !== undefined ? Math.max(0, Number(customRates.over90Days)) : 30,
    };

    const buildAgingBucketSql = (useReceipts) => `
      SELECT
        COALESCE(SUM(CASE WHEN DATEDIFF(?, inv.due_date) <= 0 THEN inv.base_balance ELSE 0 END), 0) AS currentAmount,
        COALESCE(SUM(CASE WHEN DATEDIFF(?, inv.due_date) BETWEEN 1 AND 30 THEN inv.base_balance ELSE 0 END), 0) AS within30Days,
        COALESCE(SUM(CASE WHEN DATEDIFF(?, inv.due_date) BETWEEN 31 AND 60 THEN inv.base_balance ELSE 0 END), 0) AS within60Days,
        COALESCE(SUM(CASE WHEN DATEDIFF(?, inv.due_date) BETWEEN 61 AND 90 THEN inv.base_balance ELSE 0 END), 0) AS within90Days,
        COALESCE(SUM(CASE WHEN DATEDIFF(?, inv.due_date) > 90 THEN inv.base_balance ELSE 0 END), 0) AS over90Days
      FROM (
        SELECT
          i.due_date,
          ROUND(
            (
              ${
                useReceipts
                  ? `i.total_amount - COALESCE((
                SELECT SUM(ri.amount + COALESCE(ri.discount_amount, 0))
                  FROM ar_receipt_items ri
                  JOIN ar_receipts r ON r.id = ri.receipt_id
                 WHERE ri.invoice_id = i.id
                   AND r.receipt_date <= ?
                   AND (COALESCE(r.status, 'normal') <> 'void' OR r.voided_at >= ?)
              ), 0)`
                  : 'i.balance_amount'
              }
            ) * CASE
              WHEN UPPER(COALESCE(NULLIF(TRIM(i.currency_code), ''), 'CNY')) = 'CNY' THEN 1
              ELSE COALESCE(NULLIF(i.exchange_rate, 0), 1)
            END,
            2
          ) AS base_balance
        FROM ar_invoices i
        WHERE i.invoice_date <= ?
          AND i.status NOT IN ('已取消', '草稿', 'void', '作废', 'cancelled')
      ) inv
      WHERE inv.base_balance > 0.005
    `;

    let bucketRow;
    try {
      const [rows] = await connection.execute(buildAgingBucketSql(true), [
        endDate,
        endDate,
        endDate,
        endDate,
        endDate,
        endDate,
        nextEndDate,
        endDate,
      ]);
      bucketRow = rows[0] || {};
    } catch (err) {
      if (!/no such table/i.test(String(err?.message || ''))) throw err;
      const [rows] = await connection.execute(buildAgingBucketSql(false), [
        endDate,
        endDate,
        endDate,
        endDate,
        endDate,
        endDate,
      ]);
      bucketRow = rows[0] || {};
    }

    const bucketDefs = [
      { key: 'current', label: '未逾期', amount: round2(bucketRow.currentAmount), ratePct: rates.current },
      { key: 'within30Days', label: '逾期 1-30 天', amount: round2(bucketRow.within30Days), ratePct: rates.within30Days },
      { key: 'within60Days', label: '逾期 31-60 天', amount: round2(bucketRow.within60Days), ratePct: rates.within60Days },
      { key: 'within90Days', label: '逾期 61-90 天', amount: round2(bucketRow.within90Days), ratePct: rates.within90Days },
      { key: 'over90Days', label: '逾期 90 天以上', amount: round2(bucketRow.over90Days), ratePct: rates.over90Days },
    ];

    const buckets = bucketDefs.map((b) => ({
      ...b,
      expectedAllowance: round2(b.amount * (b.ratePct / 100)),
    }));
    const totalReceivables = round2(buckets.reduce((s, b) => s + b.amount, 0));
    const targetAllowance = round2(buckets.reduce((s, b) => s + b.expectedAllowance, 0));

    // 查询当前 1231 坏账准备科目贷方账面余额（若尚未创建则为 0）
    const allowanceCode = accountingConfig.getAccountCode('BAD_DEBT_ALLOWANCE') || '1231';
    const allowanceAcc = chart.byCode.get(String(allowanceCode));
    let existingAllowance = 0;
    if (allowanceAcc) {
      const openingEff =
        !allowanceAcc.opening_balance_date ||
        toLocalDateString(allowanceAcc.opening_balance_date) <= endDate;
      const openingCredit = openingEff
        ? Number(allowanceAcc.opening_credit || 0) - Number(allowanceAcc.opening_debit || 0)
        : 0;
      const [movRows] = await connection.execute(
        `SELECT COALESCE(SUM(ei.credit_amount - ei.debit_amount), 0) AS net_credit
           FROM gl_entry_items ei
           JOIN gl_entries e ON e.id = ei.entry_id
          WHERE ei.account_id = ?
            AND e.is_posted = 1
            AND e.entry_date <= ?`,
        [allowanceAcc.id, endDate]
      );
      existingAllowance = round2(openingCredit + Number(movRows[0]?.net_credit || 0));
    }

    const provisionDelta = round2(targetAllowance - existingAllowance);

    return {
      rates,
      buckets,
      totalReceivables,
      existingAllowance,
      targetAllowance,
      provisionDelta,
      direction: provisionDelta > 0.005 ? '补提' : provisionDelta < -0.005 ? '冲回' : '持平',
    };
  }

  static async previewBadDebtProvision({ periodId, rates = {} } = {}) {
    const connection = await db.pool.getConnection();
    try {
      const period = await this.loadPeriod(connection, periodId, false);
      const chart = await this.loadChartIndex(connection);
      const existingEntries = await this.findActiveWizardEntries(
        connection,
        period.id,
        WIZARD_TRANSACTION_TYPES.badDebt
      );
      const computed = await this.computeBadDebtProvision(connection, chart, period, rates);

      return {
        period,
        alreadyExecuted: existingEntries.length > 0,
        existingEntries,
        canExecute:
          !period.isClosed &&
          !period.isLocked &&
          existingEntries.length === 0 &&
          Math.abs(computed.provisionDelta) >= 0.01,
        ...computed,
      };
    } finally {
      connection.release();
    }
  }

  static async executeBadDebtProvision({ periodId, rates = {}, userId } = {}) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const period = await this.loadPeriod(connection, periodId, true);
      this.assertMutablePeriod(period);

      const existing = await this.findActiveWizardEntries(
        connection,
        period.id,
        WIZARD_TRANSACTION_TYPES.badDebt,
        true
      );
      if (existing.length > 0) {
        throw validationError(
          `本期已存在坏账准备计提凭证（${existing.map((e) => e.voucherDisplay).join('、')}），如需重算请先点击「冲回本期坏账计提」`
        );
      }

      const chart = await this.loadChartIndex(connection);
      const computed = await this.computeBadDebtProvision(connection, chart, period, rates);
      if (Math.abs(computed.provisionDelta) < 0.01) {
        throw validationError(
          `当前坏账准备余额（¥${computed.existingAllowance.toFixed(2)}）与应保留余额一致，无需生成调整凭证`
        );
      }

      const allowanceAcc = await this.resolveOrEnsureLeafAccount(connection, chart, {
        configKey: 'BAD_DEBT_ALLOWANCE',
        candidateCodes: ['1231'],
        nameRegex: /^坏账准备$/,
        autoCreate: {
          code: '1231',
          name: '坏账准备',
          accountType: '资产',
          parentCode: null,
          isDebit: false,
        },
      });
      const impairmentAcc = await this.resolveOrEnsureLeafAccount(connection, chart, {
        configKey: 'ASSET_IMPAIRMENT_LOSS',
        candidateCodes: ['6702', '571101'],
        nameRegex: /资产减值损失|信用减值损失|坏账损失/,
        autoCreate: {
          code: '6702',
          name: '资产减值损失',
          accountType: '费用',
          parentCode: null,
          isDebit: true,
        },
      });

      const actorId = await resolveActorUserId(connection, userId);
      const absDelta = Math.abs(computed.provisionDelta);
      const isAccrual = computed.provisionDelta > 0;

      const entryId = await financeModel.createEntry(
        {
          voucher_word: '转',
          entry_date: period.endDate,
          posting_date: period.endDate,
          period_id: period.id,
          document_type: DOCUMENT_TYPES.ADJUSTMENT,
          document_number: `BDP-${period.periodName}`,
          transaction_type: 'BAD_DEBT_PROVISION',
          description: `${period.periodName} 月末${isAccrual ? '计提' : '冲回'}应收账款坏账准备`,
          created_by: actorId,
          posted_by: actorId,
          status: 'posted',
          is_posted: 1,
        },
        [
          {
            account_id: impairmentAcc.id,
            debit_amount: isAccrual ? absDelta : 0,
            credit_amount: isAccrual ? 0 : absDelta,
            description: `${period.periodName}${isAccrual ? '补提' : '冲回'}坏账准备（目标余额 ¥${computed.targetAllowance.toFixed(2)}）`,
          },
          {
            account_id: allowanceAcc.id,
            debit_amount: isAccrual ? 0 : absDelta,
            credit_amount: isAccrual ? absDelta : 0,
            description: `${period.periodName}${isAccrual ? '补提' : '冲回'}坏账准备`,
          },
        ],
        connection
      );

      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES ('finance', 'bad_debt_provision', ?, ?, NOW())`,
        [
          String(actorId),
          JSON.stringify({
            periodId: period.id,
            periodName: period.periodName,
            entryId,
            existingAllowance: computed.existingAllowance,
            targetAllowance: computed.targetAllowance,
            provisionDelta: computed.provisionDelta,
            message: `${period.periodName} 坏账准备${isAccrual ? '计提' : '冲回'} ¥${absDelta.toFixed(2)}`,
          }),
        ]
      );

      await connection.commit();
      logger.info(`[坏账计提] ${period.periodName} 完成，凭证 ID: ${entryId}`);
      return {
        period,
        entryIds: [entryId],
        provisionDelta: computed.provisionDelta,
        targetAllowance: computed.targetAllowance,
        message: `${period.periodName} 坏账准备${isAccrual ? '计提' : '冲回'}完成（¥${absDelta.toFixed(2)}）`,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  // ==================== 通用受控冲回 ====================

  static async reverseWizard({ periodId, wizardKey, reason, userId } = {}) {
    const txTypes = WIZARD_TRANSACTION_TYPES[wizardKey];
    if (!txTypes) {
      throw validationError('不支持的向导类型');
    }
    const labelMap = {
      fx: '期末外币调汇',
      vat: '月末增值税及附加税计提',
      badDebt: '月末坏账准备计提',
    };
    const label = labelMap[wizardKey];
    const cleanReason = String(reason || `重算前冲回${label}`).slice(0, 200);

    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const period = await this.loadPeriod(connection, periodId, true);
      this.assertMutablePeriod(period);

      const activeEntries = await this.findActiveWizardEntries(connection, period.id, txTypes, true);
      if (!activeEntries.length) {
        throw validationError(`本期尚未执行${label}，无需冲回`);
      }

      const actorId = await resolveActorUserId(connection, userId);
      const reversedEntries = [];
      for (const entry of activeEntries) {
        const reversalId = await financeModel.reverseEntry(
          entry.id,
          {
            entry_date: period.endDate,
            posting_date: period.endDate,
            period_id: period.id,
            description: `${period.periodName}冲回${label} ${entry.voucherDisplay}（${cleanReason}）`,
            created_by: actorId,
          },
          connection
        );
        reversedEntries.push({ originalId: entry.id, reversalId });
      }

      if (wizardKey === 'fx') {
        const [autoNextReversals] = await connection.execute(
          `SELECT e.id, e.entry_date, e.period_id, e.entry_number, p.is_closed, p.is_locked
             FROM gl_entries e
             LEFT JOIN gl_periods p ON p.id = e.period_id
            WHERE e.transaction_type = 'FX_REVALUATION_PARTY_REVERSAL'
              AND e.document_number = ?
              AND e.is_posted = 1
              AND COALESCE(e.is_reversed, 0) = 0
              AND NOT EXISTS (SELECT 1 FROM gl_entries r WHERE r.reversal_entry_id = e.id)
            FOR UPDATE`,
          [`FXRPR-${period.periodName}`]
        );
        for (const nextRev of autoNextReversals) {
          if (!Number(nextRev.is_closed) && !Number(nextRev.is_locked)) {
            const revDate = String(nextRev.entry_date).slice(0, 10);
            const revId = await financeModel.reverseEntry(
              nextRev.id,
              {
                entry_date: revDate,
                posting_date: revDate,
                period_id: nextRev.period_id,
                description: `联动冲回次月初往来调汇回冲凭证 ${nextRev.entry_number}（${cleanReason}）`,
                created_by: actorId,
              },
              connection
            );
            reversedEntries.push({ originalId: nextRev.id, reversalId: revId });
          }
        }
      }

      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES ('finance', ?, ?, ?, NOW())`,
        [
          `${wizardKey}_wizard_reverse`,
          String(actorId),
          JSON.stringify({
            periodId: period.id,
            periodName: period.periodName,
            reason: cleanReason,
            reversedEntries,
            message: `${period.periodName} 冲回${label}（${reversedEntries.length} 张凭证）`,
          }),
        ]
      );

      await connection.commit();
      return {
        period,
        reversedEntries,
        message: `${period.periodName} ${label}已红冲撤销，现可修改参数后重新生成`,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = MonthEndAccrualService;
