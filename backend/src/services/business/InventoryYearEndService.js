/**
 * InventoryYearEndService.js
 * @description 仓库年度结存服务
 * @date 2025-12-08
 * @version 1.0.0
 */

const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { resolveActorLabel } = require('../../utils/userUtils');
const BusinessError = require('../../utils/BusinessError');
const Precision = require('../../utils/precision');

const CLOSING_TOLERANCE = 0.0001;
const CLOSING_GUIDANCE =
  '请仓库与财务核对库存流水、对应入出库单据的业务日期、金额和成本，完成差异核对及审批更正后重新预览；已有未冻结结存应重新执行结存后再冻结。';

/**
 * 仓库年度结存服务
 * 处理年末库存结存、期初余额设置等功能
 */
class InventoryYearEndService {
  static normalizeYear(year) {
    const parsed = parseInt(year, 10);
    if (!Number.isInteger(parsed) || parsed < 1900 || parsed > 9999) {
      throw new Error('会计年度无效');
    }
    return parsed;
  }

  static async calculateYearEndRows(connection, year) {
    const closingYear = this.normalizeYear(year);
    const prevYear = closingYear - 1;
    const yearStart = `${closingYear}-01-01`;
    const yearEnd = `${closingYear}-12-31`;

    const [rows] = await connection.execute(
      `
      WITH prev_frozen AS (
        SELECT material_id, location_id, closing_quantity, closing_value
        FROM inventory_year_end_balances
        WHERE year = ? AND is_frozen = 1
      ),
      prior_ledger AS (
        SELECT
          il.material_id,
          il.location_id,
          SUM(il.quantity) as opening_qty,
          SUM(
            CASE
              WHEN il.quantity >= 0 THEN COALESCE(ABS(il.total_value), il.quantity * COALESCE(il.unit_cost, 0), 0)
              ELSE -COALESCE(ABS(il.total_value), ABS(il.quantity) * COALESCE(il.unit_cost, 0), 0)
            END
          ) as opening_value
        FROM inventory_ledger il
        LEFT JOIN materials m ON il.material_id = m.id
        WHERE COALESCE(il.transaction_date, DATE(il.created_at)) < ?
        GROUP BY il.material_id, il.location_id
      ),
      current_ledger AS (
        SELECT
          il.material_id,
          il.location_id,
          SUM(CASE WHEN il.quantity > 0 THEN il.quantity ELSE 0 END) as inbound_qty,
          SUM(CASE WHEN il.quantity < 0 THEN ABS(il.quantity) ELSE 0 END) as outbound_qty,
          SUM(CASE WHEN il.quantity > 0 THEN COALESCE(ABS(il.total_value), il.quantity * COALESCE(il.unit_cost, 0), 0) ELSE 0 END) as inbound_value,
          SUM(CASE WHEN il.quantity < 0 THEN COALESCE(ABS(il.total_value), ABS(il.quantity) * COALESCE(il.unit_cost, 0), 0) ELSE 0 END) as outbound_value
        FROM inventory_ledger il
        LEFT JOIN materials m ON il.material_id = m.id
        WHERE COALESCE(il.transaction_date, DATE(il.created_at)) BETWEEN ? AND ?
        GROUP BY il.material_id, il.location_id
      ),
      valuation_by_key AS (
        SELECT il.material_id, il.location_id,
          SUM(CASE WHEN DATE(va.created_at) < ? THEN va.value_delta ELSE 0 END) AS prior_value_delta,
          SUM(CASE WHEN DATE(va.created_at) >= ? THEN
            CASE WHEN COALESCE(il.transaction_date, DATE(il.created_at)) BETWEEN ? AND ?
              THEN CASE WHEN il.quantity >= 0 THEN va.value_delta ELSE 0 END
              ELSE CASE WHEN va.value_delta > 0 THEN va.value_delta ELSE 0 END
            END ELSE 0 END) AS inbound_value_delta,
          SUM(CASE WHEN DATE(va.created_at) >= ? THEN
            CASE WHEN COALESCE(il.transaction_date, DATE(il.created_at)) BETWEEN ? AND ?
              THEN CASE WHEN il.quantity < 0 THEN -va.value_delta ELSE 0 END
              ELSE CASE WHEN va.value_delta < 0 THEN -va.value_delta ELSE 0 END
            END ELSE 0 END) AS outbound_value_delta
        FROM inventory_valuation_adjustments va
        JOIN inventory_ledger il ON il.id = va.ledger_id
        WHERE DATE(va.created_at) <= ?
        GROUP BY il.material_id, il.location_id
      ),
      balance_keys AS (
        SELECT material_id, location_id FROM prev_frozen
        UNION
        SELECT material_id, location_id FROM prior_ledger
          WHERE ABS(opening_qty) > 0.0001 OR ABS(opening_value) > 0.0001
        UNION
        SELECT material_id, location_id FROM current_ledger
        UNION
        SELECT material_id, location_id FROM valuation_by_key
      )
      SELECT
        k.material_id,
        k.location_id,
        m.code as material_code,
        m.name as material_name,
        m.specs as specification,
        u.name as unit_name,
        l.name as location_name,
        COALESCE(pf.closing_quantity, pl.opening_qty, 0) as opening_qty,
        COALESCE(pf.closing_value, COALESCE(pl.opening_value, 0) + COALESCE(va.prior_value_delta, 0)) as opening_value,
        COALESCE(cl.inbound_qty, 0) as inbound_qty,
        COALESCE(cl.inbound_value, 0) + COALESCE(va.inbound_value_delta, 0) as inbound_value,
        COALESCE(cl.outbound_qty, 0) as outbound_qty,
        COALESCE(cl.outbound_value, 0) + COALESCE(va.outbound_value_delta, 0) as outbound_value
      FROM balance_keys k
      LEFT JOIN prev_frozen pf
        ON pf.material_id = k.material_id AND pf.location_id = k.location_id
      LEFT JOIN prior_ledger pl
        ON pl.material_id = k.material_id AND pl.location_id = k.location_id
      LEFT JOIN current_ledger cl
        ON cl.material_id = k.material_id AND cl.location_id = k.location_id
      LEFT JOIN valuation_by_key va
        ON va.material_id = k.material_id AND va.location_id = k.location_id
      LEFT JOIN materials m ON k.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN locations l ON k.location_id = l.id
      ORDER BY m.code, l.name
    `,
      [
        prevYear,
        yearStart,
        yearStart,
        yearEnd,
        yearStart,
        yearStart,
        yearStart,
        yearEnd,
        yearStart,
        yearStart,
        yearEnd,
        yearEnd,
      ]
    );

    return rows.map((row) => {
      const openingQuantity = parseFloat(row.opening_qty) || 0;
      const openingValue = parseFloat(row.opening_value) || 0;
      const inboundQuantity = parseFloat(row.inbound_qty) || 0;
      const inboundValue = parseFloat(row.inbound_value) || 0;
      const outboundQuantity = parseFloat(row.outbound_qty) || 0;
      const outboundValue = parseFloat(row.outbound_value) || 0;

      return {
        ...row,
        openingQuantity,
        openingValue,
        inboundQuantity,
        inboundValue,
        outboundQuantity,
        outboundValue,
        closingQuantity: openingQuantity + inboundQuantity - outboundQuantity,
        closingValue: openingValue + inboundValue - outboundValue,
      };
    });
  }

  static summarizeRows(rows) {
    const sum = (field) => rows.reduce((total, row) => total + (parseFloat(row[field]) || 0), 0);

    return {
      totalRecords: rows.length,
      openingQuantity: sum('openingQuantity'),
      openingValue: sum('openingValue'),
      inboundQuantity: sum('inboundQuantity'),
      inboundValue: sum('inboundValue'),
      outboundQuantity: sum('outboundQuantity'),
      outboundValue: sum('outboundValue'),
      closingQuantity: sum('closingQuantity'),
      closingValue: sum('closingValue'),
    };
  }

  static inspectClosingIntegrity(rows) {
    const negativeQuantityRows = rows.filter((row) => row.closingQuantity < -CLOSING_TOLERANCE);
    const negativeValueRows = rows.filter((row) => row.closingValue < -CLOSING_TOLERANCE);
    const invalidRows = rows.filter(
      (row) => !Number.isFinite(row.closingQuantity) || !Number.isFinite(row.closingValue)
    );
    const affectedRows = rows.filter(
      (row) =>
        row.closingQuantity < -CLOSING_TOLERANCE ||
        row.closingValue < -CLOSING_TOLERANCE ||
        !Number.isFinite(row.closingQuantity) ||
        !Number.isFinite(row.closingValue)
    );
    return { negativeQuantityRows, negativeValueRows, invalidRows, affectedRows };
  }

  static integritySamples(rows) {
    return rows.slice(0, 5).map((row) => ({
      materialId: row.material_id,
      locationId: row.location_id,
      materialLabel: `物料“${row.material_code || row.material_name || '所选物料'}”`,
      locationLabel: `仓库“${row.location_name || '所选仓库'}”`,
      closingQuantity: row.closingQuantity,
      closingValue: row.closingValue,
      negativeQuantity: row.closingQuantity < -CLOSING_TOLERANCE,
      negativeValue: row.closingValue < -CLOSING_TOLERANCE,
    }));
  }

  static assertClosingIntegrity(rows, year, operation, source) {
    const integrity = this.inspectClosingIntegrity(rows);
    if (!integrity.affectedRows.length) return;
    const reasons = [
      integrity.negativeQuantityRows.length
        ? `${integrity.negativeQuantityRows.length}条期末负库存`
        : null,
      integrity.negativeValueRows.length
        ? `${integrity.negativeValueRows.length}条期末负金额`
        : null,
      integrity.invalidRows.length ? `${integrity.invalidRows.length}条无效期末数值` : null,
    ].filter(Boolean);
    const error = new BusinessError(
      `${year}年度${source}存在${reasons.join('、')}，不能${operation}。${CLOSING_GUIDANCE}`,
      { route: '/inventory/transaction', buttonText: '核对库存流水' },
      'INVENTORY_YEAR_END_INTEGRITY',
      409
    );
    error.details = {
      year,
      operation,
      source,
      affectedRecords: integrity.affectedRows.length,
      negativeQuantityCount: integrity.negativeQuantityRows.length,
      negativeValueCount: integrity.negativeValueRows.length,
      invalidRecordsCount: integrity.invalidRows.length,
      samples: this.integritySamples(integrity.affectedRows),
      guidance: CLOSING_GUIDANCE,
    };
    throw error;
  }

  static async lockYearEndInputs(connection, year) {
    const [balances] = await connection.execute(
      `SELECT yeb.*, m.code AS material_code, m.name AS material_name,
              l.name AS location_name
         FROM inventory_year_end_balances yeb
         LEFT JOIN materials m ON m.id = yeb.material_id
         LEFT JOIN locations l ON l.id = yeb.location_id
        WHERE yeb.year BETWEEN ? AND ?
        ORDER BY yeb.year, yeb.material_id, yeb.location_id FOR UPDATE`,
      [year - 1, year + 1]
    );
    // The transaction uses REPEATABLE READ so this locking range read also
    // prevents new historical movements from appearing between validation and commit.
    await connection.execute(
      `SELECT il.id, m.cost_price FROM inventory_ledger il
         LEFT JOIN materials m ON m.id = il.material_id
        WHERE COALESCE(il.transaction_date, DATE(il.created_at)) <= ?
        ORDER BY il.id FOR UPDATE`,
      [`${year}-12-31`]
    );
    await connection.execute(
      `SELECT va.id, va.value_delta FROM inventory_valuation_adjustments va
        JOIN inventory_ledger il ON il.id = va.ledger_id
        WHERE DATE(va.created_at) <= ? ORDER BY va.id FOR UPDATE`,
      [`${year}-12-31`]
    );
    return balances;
  }

  static async countPendingPostingsForYear(connection, year, withLock = false) {
    try {
      const lockClause = withLock ? ' FOR UPDATE' : '';
      const [rows] = await connection.execute(
        `SELECT id, posting_no
           FROM inventory_posting_documents
          WHERE finance_status = 'pending'
            AND COALESCE(transaction_date, DATE(created_at)) BETWEEN ? AND ?
          ORDER BY id ASC${lockClause}`,
        [`${year}-01-01`, `${year}-12-31`]
      );
      return Array.isArray(rows) ? rows : [];
    } catch (error) {
      if (
        error?.code === 'ER_NO_SUCH_TABLE' ||
        /no such table.*inventory_posting_documents/i.test(String(error?.message || ''))
      ) {
        return [];
      }
      throw error;
    }
  }

  static async assertNoPendingPostings(connection, year, actionLabel = '执行结存') {
    const pendingRows = await this.countPendingPostingsForYear(connection, year, true);
    if (pendingRows.length === 0) return;
    const sampleNos = pendingRows
      .slice(0, 3)
      .map((r) => r.posting_no)
      .filter(Boolean)
      .join('、');
    throw new BusinessError(
      `${year}年度存在 ${pendingRows.length} 笔待财务审核的库存过账单${sampleNos ? `（如 ${sampleNos}）` : ''}，请先完成财务审核或驳回处理后再${actionLabel}`,
      null,
      'PENDING_INVENTORY_APPROVAL',
      409
    );
  }

  static assertCurrentSnapshot(storedRows, currentRows, year) {
    // Compare at the persisted DECIMAL scale, while keeping raw preview and source values intact.
    const fields = [
      ['opening_quantity', 'openingQuantity', 3],
      ['opening_value', 'openingValue', 2],
      ['inbound_quantity', 'inboundQuantity', 3],
      ['inbound_value', 'inboundValue', 2],
      ['outbound_quantity', 'outboundQuantity', 3],
      ['outbound_value', 'outboundValue', 2],
      ['closing_quantity', 'closingQuantity', 3],
      ['closing_value', 'closingValue', 2],
    ];
    const key = (row) => `${row.material_id}:${row.location_id}`;
    const currentByKey = new Map(currentRows.map((row) => [key(row), row]));
    const storedByKey = new Map(storedRows.map((row) => [key(row), row]));
    const changed = storedRows.filter((stored) => {
      const current = currentByKey.get(key(stored));
      return (
        !current ||
        fields.some(([storedField, currentField, decimals]) => {
          const storedValue = Number(stored[storedField]);
          const currentValue = current[currentField];
          return (
            !Number.isFinite(storedValue) ||
            !Number.isFinite(currentValue) ||
            Precision.round(storedValue, decimals) !== Precision.round(currentValue, decimals)
          );
        })
      );
    });
    const added = currentRows.filter((row) => !storedByKey.has(key(row)));
    if (!changed.length && !added.length) return;
    const error = new BusinessError(
      `${year}年度已生成结存与当前库存流水不一致，请核对差异后重新执行年度结存，再办理冻结。`,
      { route: '/inventory/year-end', buttonText: '重新预览结存' },
      'INVENTORY_YEAR_END_STALE',
      409
    );
    error.details = {
      year,
      changedRecords: changed.length,
      addedRecords: added.length,
      guidance: '请重新预览并核对库存流水；完成差异处理后重新执行结存，再冻结。',
    };
    throw error;
  }

  static async previewYearEndClosing(year) {
    const closingYear = this.normalizeYear(year);
    const connection = await db.pool.getConnection();
    try {
      const status = await this.getYearEndStatus(closingYear);
      const pendingPostings = await this.countPendingPostingsForYear(
        connection,
        closingYear,
        false
      );
      const rows = await this.calculateYearEndRows(connection, closingYear);
      const integrity = this.inspectClosingIntegrity(rows);
      const zeroValueRows = rows.filter(
        (row) =>
          Math.abs(row.closingQuantity) > CLOSING_TOLERANCE &&
          Math.abs(row.closingValue) <= CLOSING_TOLERANCE
      );
      const summary = this.summarizeRows(rows);

      const checks = [
        {
          key: 'not_frozen',
          name: '年度未冻结',
          passed: !status.isFrozen,
          message: status.isFrozen ? `${closingYear}年度库存已冻结` : '正常',
        },
        {
          key: 'no_pending_postings',
          name: '无待财审库存过账单',
          passed: pendingPostings.length === 0,
          count: pendingPostings.length,
          message:
            pendingPostings.length === 0
              ? '未发现待财务审核的库存过账单'
              : `${closingYear}年度存在 ${pendingPostings.length} 笔待财务审核的库存过账单，请先完成审核`,
        },
        {
          key: 'has_rows',
          name: '存在可结存数据',
          passed: rows.length > 0,
          message:
            rows.length > 0
              ? `预计生成 ${rows.length} 条结存记录`
              : '没有可结存的库存流水或期初记录',
        },
        {
          key: 'negative_closing',
          name: '期末负库存检查',
          passed: integrity.negativeQuantityRows.length === 0,
          count: integrity.negativeQuantityRows.length,
          message:
            integrity.negativeQuantityRows.length === 0
              ? '未发现期末负库存'
              : `发现 ${integrity.negativeQuantityRows.length} 条期末负库存，不能执行结存。${CLOSING_GUIDANCE}`,
        },
        {
          key: 'negative_value',
          name: '期末负金额检查',
          passed: integrity.negativeValueRows.length === 0,
          count: integrity.negativeValueRows.length,
          message:
            integrity.negativeValueRows.length === 0
              ? '未发现期末负金额'
              : `发现 ${integrity.negativeValueRows.length} 条期末负金额，不能执行结存。${CLOSING_GUIDANCE}`,
        },
        {
          key: 'finite_closing',
          name: '期末数值有效性检查',
          passed: integrity.invalidRows.length === 0,
          count: integrity.invalidRows.length,
          message:
            integrity.invalidRows.length === 0
              ? '期末数量和金额有效'
              : `发现 ${integrity.invalidRows.length} 条无效期末数值，不能执行结存。${CLOSING_GUIDANCE}`,
        },
        {
          key: 'zero_value',
          name: '零金额库存提示',
          passed: true,
          message:
            zeroValueRows.length === 0
              ? '未发现明显零金额库存'
              : `有 ${zeroValueRows.length} 条有数量但金额为0的库存`,
        },
      ];

      return {
        year: closingYear,
        canExecute: checks.filter((item) => item.key !== 'zero_value').every((item) => item.passed),
        hasExistingRecords: status.hasRecords,
        isFrozen: status.isFrozen,
        checks,
        summary,
        integrity: {
          affectedRecords: integrity.affectedRows.length,
          negativeQuantityCount: integrity.negativeQuantityRows.length,
          negativeValueCount: integrity.negativeValueRows.length,
          invalidRecordsCount: integrity.invalidRows.length,
          samples: this.integritySamples(integrity.affectedRows),
          guidance: integrity.affectedRows.length ? CLOSING_GUIDANCE : null,
        },
        differences: status.hasRecords
          ? {
              currentClosingQuantity: status.summary.closingQuantity,
              previewClosingQuantity: summary.closingQuantity,
              currentClosingValue: status.summary.closingValue,
              previewClosingValue: summary.closingValue,
            }
          : null,
        rows: rows.slice(0, 100),
      };
    } finally {
      connection.release();
    }
  }

  /**
   * 执行年度库存结存
   * @param {Object} params 结存参数
   * @param {number} params.year 会计年度
   * @param {string} params.operator 操作人
   * @returns {Object} 结存结果
   */
  static async executeYearEndClosing(params) {
    const connection = await db.pool.getConnection();
    try {
      // The next transaction alone uses locking range reads; no session-wide setting changes.
      await connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction();
      const year = this.normalizeYear(params.year);
      const operator = await resolveActorLabel(null, params.operator);
      const lockedBalances = await this.lockYearEndInputs(connection, year);
      await this.assertNoPendingPostings(connection, year, '执行年度结存');
      const currentBalances = lockedBalances.filter((row) => Number(row.year) === year);
      if (currentBalances.some((row) => Number(row.is_frozen) === 1)) {
        throw new BusinessError(`${year}年度已执行过库存结存且已冻结`, null, 'INVALID_STATUS', 409);
      }
      const nextYear = year + 1;
      if (lockedBalances.some((row) => Number(row.year) === nextYear)) {
        throw new BusinessError(
          `${nextYear}年度已存在结存记录，请先删除${nextYear}年度结存后再重新执行${year}年度结存`,
          null,
          'INVALID_STATUS',
          409
        );
      }
      const rows = await this.calculateYearEndRows(connection, year);
      if (!rows.length) {
        throw new BusinessError(`${year}年度没有可结存的库存数据`, null, 'VALIDATION_ERROR', 400);
      }
      // Check the current locked source before replacing any prior generated balance.
      this.assertClosingIntegrity(rows, year, '执行结存', '当前库存流水');
      await connection.execute(
        'DELETE FROM inventory_year_end_balances WHERE year = ? AND is_frozen = 0',
        [year]
      );
      for (const row of rows) {
        await connection.execute(
          `INSERT INTO inventory_year_end_balances
           (year, material_id, location_id, opening_quantity, opening_value,
            inbound_quantity, inbound_value, outbound_quantity, outbound_value,
            closing_quantity, closing_value, is_frozen, frozen_by, frozen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL)`,
          [
            year,
            row.material_id,
            row.location_id,
            row.openingQuantity,
            row.openingValue,
            row.inboundQuantity,
            row.inboundValue,
            row.outboundQuantity,
            row.outboundValue,
            row.closingQuantity,
            row.closingValue,
          ]
        );
      }
      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES (?, ?, ?, ?, NOW())`,
        [
          'inventory',
          'year_end_execute',
          operator,
          JSON.stringify({ year, recordCount: rows.length }),
        ]
      );
      await connection.commit();
      logger.info(`${year}年度库存结存完成，共处理 ${rows.length} 条记录`);
      return {
        year,
        recordCount: rows.length,
        message: `${year}年度库存结存完成，共生成 ${rows.length} 条结存记录`,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('年度库存结存失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 冻结年度库存结存
   * @param {Object} params 冻结参数
   * @param {number} params.year 会计年度
   * @param {string} params.operator 操作人
   * @returns {Object} 冻结结果
   */
  static async freezeYearEndBalance(params) {
    const connection = await db.pool.getConnection();
    try {
      await connection.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction();
      const year = this.normalizeYear(params.year);
      const operator = await resolveActorLabel(null, params.operator);
      const lockedBalances = await this.lockYearEndInputs(connection, year);
      await this.assertNoPendingPostings(connection, year, '冻结年度结存');
      const records = lockedBalances.filter((row) => Number(row.year) === year);
      if (!records.length) {
        throw new BusinessError(
          `${year}年度没有结存记录，请先执行年度结存`,
          null,
          'INVALID_STATUS',
          409
        );
      }
      const storedRows = records.map((row) => ({
        ...row,
        closingQuantity: Number(row.closing_quantity),
        closingValue: Number(row.closing_value),
      }));
      this.assertClosingIntegrity(storedRows, year, '冻结结存', '已生成结存');
      if (records.every((row) => Number(row.is_frozen) === 1)) {
        throw new BusinessError(`${year}年度结存已冻结，无需重复冻结`, null, 'INVALID_STATUS', 409);
      }
      // A direct freeze request cannot bypass source validation or freeze a stale snapshot.
      const currentRows = await this.calculateYearEndRows(connection, year);
      this.assertClosingIntegrity(currentRows, year, '冻结结存', '当前库存流水');
      this.assertCurrentSnapshot(records, currentRows, year);
      await connection.execute(
        `UPDATE inventory_year_end_balances
         SET is_frozen = 1, frozen_by = ?, frozen_at = NOW()
         WHERE year = ? AND is_frozen = 0`,
        [operator, year]
      );
      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES (?, ?, ?, ?, NOW())`,
        ['inventory', 'year_end_freeze', operator, JSON.stringify({ year })]
      );
      await connection.commit();
      return {
        year,
        message: `${year}年度库存结存已冻结，冻结后无法修改`,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('冻结年度库存结存失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  static async unfreezeYearEndBalance(params) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const year = this.normalizeYear(params.year);
      const nextYear = year + 1;
      const operator = await resolveActorLabel(null, params.operator);

      const [lockedRows] = await connection.execute(
        `SELECT id, year, is_frozen
           FROM inventory_year_end_balances
          WHERE year IN (?, ?)
          ORDER BY year ASC, id ASC FOR UPDATE`,
        [year, nextYear]
      );
      const currentYearRows = (Array.isArray(lockedRows) ? lockedRows : []).filter(
        (row) => Number(row.year) === year
      );
      const nextYearFrozenRows = (Array.isArray(lockedRows) ? lockedRows : []).filter(
        (row) => Number(row.year) === nextYear && Number(row.is_frozen) === 1
      );

      if (currentYearRows.length === 0) {
        throw new Error(`${year}年度没有结存记录`);
      }

      if (!currentYearRows.some((row) => Number(row.is_frozen) === 1)) {
        throw new Error(`${year}年度结存未冻结，无需反冻结`);
      }

      if (nextYearFrozenRows.length > 0) {
        throw new Error(`${nextYear}年度库存结存已冻结，请先反冻结下一年度后再反冻结${year}年度`);
      }

      // 若该年度第12期总账已结账/已锁定或已完成财务年度结转，禁止单独反冻结库存年结
      try {
        const [closedPeriods] = await connection.execute(
          `SELECT period_name, is_closed, is_locked
             FROM gl_periods
            WHERE period_name = ?
              AND (COALESCE(is_closed, 0) = 1 OR COALESCE(is_locked, 0) = 1)
            LIMIT 1`,
          [`${year}-12`]
        );
        if (Array.isArray(closedPeriods) && closedPeriods.length > 0) {
          const blockErr = new Error(
            `${year}年12月会计期间已结账或已锁定，请先执行总账反结账/冲回年度结转后再反冻结库存结存`
          );
          blockErr.isYearEndBlock = true;
          throw blockErr;
        }
        const [yearEndEntries] = await connection.execute(
          `SELECT id
             FROM gl_entries
            WHERE document_type IN ('year_end_transfer', '年度结转')
              AND entry_date BETWEEN ? AND ?
              AND COALESCE(is_reversed, 0) = 0
            LIMIT 1`,
          [`${year}-01-01`, `${year}-12-31`]
        );
        if (Array.isArray(yearEndEntries) && yearEndEntries.length > 0) {
          const blockErr = new Error(
            `${year}年度已完成财务损益年度结转，请先冲回年度结转后再反冻结库存结存`
          );
          blockErr.isYearEndBlock = true;
          throw blockErr;
        }
      } catch (finErr) {
        if (finErr.isYearEndBlock) throw finErr;
      }

      await connection.execute(
        `UPDATE inventory_year_end_balances
         SET is_frozen = 0, frozen_by = NULL, frozen_at = NULL
         WHERE year = ?`,
        [year]
      );

      await connection.execute(
        `INSERT INTO operation_logs (module, operation, username, request_data, created_at)
         VALUES (?, ?, ?, ?, NOW())`,
        ['inventory', 'year_end_unfreeze', operator, JSON.stringify({ year })]
      );

      await connection.commit();

      return {
        year,
        message: `${year}年度库存结存已反冻结`,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('反冻结年度库存结存失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 获取年度库存结存状态
   * @param {number} year 会计年度
   * @returns {Object} 结存状态
   */
  static async getYearEndStatus(year) {
    try {
      // 获取结存记录统计
      const [stats] = await db.pool.execute(
        `
        SELECT
          COUNT(*) as total_records,
          SUM(CASE WHEN is_frozen = 1 THEN 1 ELSE 0 END) as frozen_records,
          SUM(opening_quantity) as total_opening_qty,
          SUM(opening_value) as total_opening_value,
          SUM(inbound_quantity) as total_inbound_qty,
          SUM(inbound_value) as total_inbound_value,
          SUM(outbound_quantity) as total_outbound_qty,
          SUM(outbound_value) as total_outbound_value,
          SUM(closing_quantity) as total_closing_qty,
          SUM(closing_value) as total_closing_value
        FROM inventory_year_end_balances
        WHERE year = ?
      `,
        [year]
      );

      const stat = stats[0];
      const isFrozen = stat.total_records > 0 && stat.frozen_records === stat.total_records;

      return {
        year,
        hasRecords: stat.total_records > 0,
        totalRecords: parseInt(stat.total_records) || 0,
        isFrozen,
        summary: {
          openingQuantity: parseFloat(stat.total_opening_qty) || 0,
          openingValue: parseFloat(stat.total_opening_value) || 0,
          inboundQuantity: parseFloat(stat.total_inbound_qty) || 0,
          inboundValue: parseFloat(stat.total_inbound_value) || 0,
          outboundQuantity: parseFloat(stat.total_outbound_qty) || 0,
          outboundValue: parseFloat(stat.total_outbound_value) || 0,
          closingQuantity: parseFloat(stat.total_closing_qty) || 0,
          closingValue: parseFloat(stat.total_closing_value) || 0,
        },
      };
    } catch (error) {
      logger.error('获取年度库存结存状态失败:', error);
      throw error;
    }
  }

  /**
   * 获取年度库存结存明细
   * @param {Object} params 查询参数
   * @returns {Object} 结存明细列表
   */
  static async getYearEndBalanceList(params) {
    try {
      const { year, location_id, material_code, page = 1, pageSize = 20 } = params;

      let whereClause = 'WHERE yeb.year = ?';
      const queryParams = [year];

      if (location_id) {
        whereClause += ' AND yeb.location_id = ?';
        queryParams.push(location_id);
      }

      if (material_code) {
        whereClause += ' AND m.code LIKE ?';
        queryParams.push(`%${material_code}%`);
      }

      // 获取总数
      const [countResult] = await db.pool.execute(
        `
        SELECT COUNT(*) as total
        FROM inventory_year_end_balances yeb
        LEFT JOIN materials m ON yeb.material_id = m.id
        ${whereClause}
      `,
        queryParams
      );

      const total = countResult[0].total;
      const safePageSize = Math.max(1, Math.min(100, parseInt(pageSize, 10) || 20));
      const offset = (Math.max(1, parseInt(page, 10) || 1) - 1) * safePageSize;

      // 获取明细列表
      const [rows] = await db.pool.execute(
        `
        SELECT
          yeb.*,
          m.code as material_code,
          m.name as material_name,
          m.specs as specification,
          u.name as unit_name,
          il.name as location_name
        FROM inventory_year_end_balances yeb
        LEFT JOIN materials m ON yeb.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        LEFT JOIN locations il ON yeb.location_id = il.id
        ${whereClause}
        ORDER BY m.code, il.name
        LIMIT ? OFFSET ?
      `,
        [...queryParams, safePageSize, offset]
      );

      return {
        list: rows,
        total,
        page,
        pageSize,
      };
    } catch (error) {
      logger.error('获取年度库存结存明细失败:', error);
      throw error;
    }
  }

  /**
   * 导出年度库存结存报表
   * @param {number} year 会计年度
   * @returns {Array} 结存数据
   */
  static async exportYearEndReport(year) {
    try {
      const [rows] = await db.pool.execute(
        `
        SELECT
          m.code as '物料编码',
          m.name as '物料名称',
          m.specs as '规格型号',
          u.name as '单位',
          il.name as '仓库',
          yeb.opening_quantity as '期初数量',
          yeb.opening_value as '期初金额',
          yeb.inbound_quantity as '入库数量',
          yeb.inbound_value as '入库金额',
          yeb.outbound_quantity as '出库数量',
          yeb.outbound_value as '出库金额',
          yeb.closing_quantity as '期末数量',
          yeb.closing_value as '期末金额',
          CASE WHEN yeb.is_frozen = 1 THEN '是' ELSE '否' END as '是否冻结'
        FROM inventory_year_end_balances yeb
        LEFT JOIN materials m ON yeb.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        LEFT JOIN locations il ON yeb.location_id = il.id
        WHERE yeb.year = ?
        ORDER BY m.code, il.name
      `,
        [year]
      );

      return rows;
    } catch (error) {
      logger.error('导出年度库存结存报表失败:', error);
      throw error;
    }
  }
}

module.exports = InventoryYearEndService;
