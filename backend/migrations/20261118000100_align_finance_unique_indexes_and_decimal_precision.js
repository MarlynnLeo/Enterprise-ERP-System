'use strict';

/**
 * 20261118000100_align_finance_unique_indexes_and_decimal_precision.js
 * @description 幂等补齐财务/资金/固定资产折旧唯一约束索引，并无损扩展采购、出入库、盘点、换货及合同模块的金额/数量/税率 DECIMAL 精度。
 */

const UNIQUE_INDEX_SPECS = [
  {
    table: 'asset_depreciation',
    columns: ['asset_id', 'period_id'],
    indexName: 'uk_asset_depreciation_asset_period',
  },
  {
    table: 'gl_accounts',
    columns: ['account_code'],
    indexName: 'uk_gl_accounts_account_code',
  },
  {
    table: 'gl_periods',
    columns: ['period_name', 'fiscal_year'],
    indexName: 'uk_gl_periods_period_fiscal_year',
  },
  {
    table: 'gl_entries',
    columns: ['entry_number'],
    indexName: 'uk_gl_entries_entry_number',
  },
  {
    table: 'bank_transactions',
    columns: ['transaction_number'],
    indexName: 'uk_bank_transactions_tx_number',
  },
  {
    table: 'bank_accounts',
    columns: ['account_number'],
    indexName: 'uk_bank_accounts_account_number',
  },
];

const DECIMAL_PRECISION_SPECS = [
  // 单价无损扩为 DECIMAL(15, 4)
  { table: 'purchase_receipt_items', column: 'price', precision: 15, scale: 4 },
  { table: 'inventory_outbound_items', column: 'price', precision: 15, scale: 4 },

  // 数量无损扩为 DECIMAL(15, 4)
  { table: 'purchase_order_items', column: 'quantity', precision: 15, scale: 4 },
  { table: 'purchase_receipt_items', column: 'quantity', precision: 15, scale: 4 },
  { table: 'inventory_outbound_items', column: 'quantity', precision: 15, scale: 4 },
  { table: 'inventory_check_items', column: 'system_quantity', precision: 15, scale: 4 },
  { table: 'inventory_check_items', column: 'actual_quantity', precision: 15, scale: 4 },
  { table: 'inventory_check_items', column: 'difference', precision: 15, scale: 4 },
  { table: 'sales_exchange_items', column: 'quantity', precision: 15, scale: 4 },

  // 税率无损扩为 DECIMAL(9, 6)（兼容百分数 0.00 ~ 100.00 及 6 位小数精度）
  { table: 'purchase_receipt_items', column: 'tax_rate', precision: 9, scale: 6 },
  { table: 'inventory_outbound_items', column: 'tax_rate', precision: 9, scale: 6 },
  { table: 'contracts', column: 'tax_rate', precision: 9, scale: 6 },

  // 入库单头总金额扩为 DECIMAL(15, 2)
  { table: 'inventory_inbound', column: 'total_amount', precision: 15, scale: 2 },
];

function extractRows(rawResult) {
  if (Array.isArray(rawResult)) {
    return Array.isArray(rawResult[0]) ? rawResult[0] : rawResult;
  }
  return rawResult?.rows || [];
}

function quoteIdent(identifier) {
  return `\`${String(identifier).replace(/`/g, '``')}\``;
}

function normalizeColumnKeySet(columns) {
  return [...columns]
    .map((col) => String(col).trim().toLowerCase())
    .sort()
    .join(',');
}

async function ensureUniqueIndex(knex, spec) {
  const { table, columns, indexName } = spec;

  const colRows = extractRows(
    await knex.raw(
      `SELECT COLUMN_NAME
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = ?`,
      [table]
    )
  );
  if (colRows.length === 0) {
    return;
  }

  const existingColumns = new Set(
    colRows.map((row) => String(row.COLUMN_NAME || row.column_name || '').toLowerCase())
  );
  if (!columns.every((col) => existingColumns.has(col.toLowerCase()))) {
    return;
  }

  const statRows = extractRows(
    await knex.raw(
      `SELECT INDEX_NAME, SEQ_IN_INDEX, COLUMN_NAME
       FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = ?
         AND NON_UNIQUE = 0
       ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [table]
    )
  );

  const uniqueIndexColumnsMap = new Map();
  for (const row of statRows) {
    const idxName = String(row.INDEX_NAME || row.index_name || '');
    const colName = String(row.COLUMN_NAME || row.column_name || '');
    if (!idxName || !colName) continue;
    if (!uniqueIndexColumnsMap.has(idxName)) {
      uniqueIndexColumnsMap.set(idxName, []);
    }
    uniqueIndexColumnsMap.get(idxName).push(colName);
  }

  const targetKey = normalizeColumnKeySet(columns);
  for (const [existingIndexName, idxCols] of uniqueIndexColumnsMap.entries()) {
    if (
      existingIndexName.toLowerCase() === indexName.toLowerCase() ||
      normalizeColumnKeySet(idxCols) === targetKey
    ) {
      return;
    }
  }

  const quotedCols = columns.map(quoteIdent).join(', ');
  const nonNullWhere = columns.map((col) => `${quoteIdent(col)} IS NOT NULL`).join(' AND ');
  const dupRows = extractRows(
    await knex.raw(
      `SELECT ${quotedCols}, COUNT(*) AS dup_count
       FROM ${quoteIdent(table)}
       WHERE ${nonNullWhere}
       GROUP BY ${quotedCols}
       HAVING COUNT(*) > 1
       LIMIT 1`
    )
  );

  if (dupRows.length > 0) {
    throw new Error(
      `Cannot create unique index ${indexName} on ${table}(${columns.join(', ')}): duplicate rows detected (${JSON.stringify(dupRows[0])})`
    );
  }

  await knex.raw(
    `ALTER TABLE ${quoteIdent(table)} ADD UNIQUE INDEX ${quoteIdent(indexName)} (${quotedCols})`
  );
}

async function widenDecimalColumn(knex, spec) {
  const { table, column, precision: targetPrecision, scale: targetScale } = spec;

  const metaRows = extractRows(
    await knex.raw(
      `SELECT DATA_TYPE, NUMERIC_PRECISION, NUMERIC_SCALE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_COMMENT, EXTRA
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = ?
         AND COLUMN_NAME = ?
       LIMIT 1`,
      [table, column]
    )
  );

  if (metaRows.length === 0) {
    return;
  }

  const meta = metaRows[0];
  const extra = String(meta.EXTRA || meta.extra || '').toUpperCase();
  if (extra.includes('GENERATED')) {
    return;
  }

  const dataType = String(meta.DATA_TYPE || meta.data_type || '').toLowerCase();
  const currentPrecision = Number(meta.NUMERIC_PRECISION ?? meta.numeric_precision ?? 0);
  const currentScale = Number(meta.NUMERIC_SCALE ?? meta.numeric_scale ?? 0);
  const currentIntDigits = Math.max(0, currentPrecision - currentScale);
  const targetIntDigits = Math.max(0, targetPrecision - targetScale);

  const finalScale = Math.max(currentScale, targetScale);
  const finalIntDigits = Math.max(currentIntDigits, targetIntDigits);
  const finalPrecision = finalIntDigits + finalScale;

  if (dataType === 'decimal' && currentPrecision >= finalPrecision && currentScale >= finalScale) {
    return;
  }

  const isNullable = String(meta.IS_NULLABLE ?? meta.is_nullable ?? 'YES').toUpperCase() === 'YES';
  const rawDefault = meta.COLUMN_DEFAULT !== undefined ? meta.COLUMN_DEFAULT : meta.column_default;
  const rawComment = meta.COLUMN_COMMENT ?? meta.column_comment ?? '';

  const nullClause = isNullable ? 'NULL' : 'NOT NULL';
  let defaultClause = '';
  if (rawDefault !== null && rawDefault !== undefined) {
    const trimmedDefault = String(rawDefault)
      .trim()
      .replace(/^'+|'+$/g, '');
    if (/^-?\d+(?:\.\d+)?$/.test(trimmedDefault)) {
      defaultClause = ` DEFAULT ${trimmedDefault}`;
    }
  } else if (isNullable) {
    defaultClause = ' DEFAULT NULL';
  }

  const commentClause = rawComment
    ? ` COMMENT '${String(rawComment).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
    : '';

  await knex.raw(
    `ALTER TABLE ${quoteIdent(table)} MODIFY COLUMN ${quoteIdent(column)} DECIMAL(${finalPrecision}, ${finalScale}) ${nullClause}${defaultClause}${commentClause}`
  );
}

exports.up = async function up(knex) {
  for (const indexSpec of UNIQUE_INDEX_SPECS) {
    await ensureUniqueIndex(knex, indexSpec);
  }

  for (const columnSpec of DECIMAL_PRECISION_SPECS) {
    await widenDecimalColumn(knex, columnSpec);
  }
};

exports.down = async function down() {
  throw new Error(
    'Irreversible forward migration: shrinking DECIMAL precision or dropping financial unique indexes risks data truncation and ledger integrity violations.'
  );
};
