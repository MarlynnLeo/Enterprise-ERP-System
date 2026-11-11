'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Decimal = require('decimal.js').clone({ precision: 40 });
const { buildLegacyNgValuationPlan } = require('../src/utils/legacyNgValuationRepair');

const sha = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hashPlan = (plan) => sha({ repairs: plan.repairs, cacheRepairs: plan.cacheRepairs || [] });
const sort = (rows) => [...rows].sort((a, b) => Number(a.id) - Number(b.id));
const critical = {
  inventory_ledger: ['id', 'material_id', 'location_id', 'batch_number', 'quantity', 'before_quantity', 'after_quantity', 'unit_cost', 'total_value', 'posting_document_id', 'posting_line_id', 'reference_no', 'reference_type', 'transaction_date', 'reversal_of_ledger_id'],
  inventory_stock_balances: ['id', 'material_id', 'location_id', 'batch_number', 'quantity', 'total_value'],
  inventory_year_end_balances: ['id', 'year', 'material_id', 'location_id', 'opening_quantity', 'opening_value', 'inbound_quantity', 'inbound_value', 'outbound_quantity', 'outbound_value', 'closing_quantity', 'closing_value', 'is_frozen'],
  inventory_valuation_adjustments: ['id', 'ledger_id', 'new_unit_cost', 'value_delta', 'created_at'],
  inventory_posting_documents: ['id', 'source_type', 'source_no', 'finance_status', 'locked', 'is_legacy', 'snapshot_hash', 'posting_kind', 'total_quantity', 'total_value'],
  inventory_posting_lines: ['id', 'posting_document_id', 'snapshot_hash', 'unit_cost', 'signed_quantity', 'total_value', 'posted_quantity', 'posted_value'],
};

function snapshotSignature(facts) {
  return sha(Object.entries(critical).map(([table, fields]) => [table,
    sort(facts.tables[table] || facts.documents[table] || []).map((row) => fields.map((field) => row[field] ?? null)),
  ]));
}

async function readFacts(connection, ids, lock = false) {
  const placeholders = ids.map(() => '?').join(',');
  const suffix = lock ? ' FOR UPDATE' : '';
  const read = async (table, field, values) => {
    const [rows] = await connection.execute(`SELECT * FROM ${table} WHERE ${field} IN (${values.map(() => '?').join(',')}) ORDER BY id${suffix}`, values);
    return rows;
  };
  // Align with the year-end gate: year balances first, then posting/stock and ledger locks.
  const yeb = await read('inventory_year_end_balances', 'material_id', ids);
  const materials = await read('materials', 'id', ids);
  const [identities] = await connection.execute(`SELECT DISTINCT posting_document_id FROM inventory_ledger WHERE material_id IN (${placeholders})`, ids);
  const documentIds = identities.map((r) => Number(r.posting_document_id)).filter(Boolean);
  const documents = {
    inventory_posting_documents: await read('inventory_posting_documents', 'id', documentIds),
    inventory_posting_lines: await read('inventory_posting_lines', 'posting_document_id', documentIds),
  };
  const stocks = await read('inventory_stock_balances', 'material_id', ids);
  const ledger = await read('inventory_ledger', 'material_id', ids);
  const [adjustments] = await connection.execute(
    `SELECT va.* FROM inventory_valuation_adjustments va JOIN inventory_ledger il ON il.id=va.ledger_id WHERE il.material_id IN (${placeholders}) ORDER BY va.id${suffix}`, ids
  );
  const [gl] = await connection.query("SELECT * FROM gl_entries WHERE document_number LIKE '%NG-STK-%' OR document_number LIKE '%NG-RECON-%' ORDER BY id");
  documents.gl_entries = gl;
  const byId = new Map(materials.map((r) => [Number(r.id), r]));
  return {
    year: 2026,
    storedAnomalies: yeb.filter((r) => Number(r.year) === 2026 && (Number(r.closing_quantity) < -0.0001 || Number(r.closing_value) < -0.0001)).map((r) => ({ ...r, material_code: byId.get(Number(r.material_id))?.code })),
    tables: { materials, inventory_ledger: ledger, inventory_stock_balances: stocks, inventory_year_end_balances: yeb, inventory_valuation_adjustments: adjustments },
    documents,
  };
}

function quantities(stocks) {
  return stocks.map((r) => [Number(r.id), String(r.quantity)]);
}

async function runRepair({ connection, plan, expectedDatabase, apply = false, operator = 'Codex 用户授权库存修复', allowProduction = false }) {
  if (!plan?.repairs?.length || plan.unresolved?.length) throw new Error('修复计划没有完整、唯一的来源证据');
  const [[identity]] = await connection.query('SELECT DATABASE() name, CURRENT_DATE() repair_date');
  if (identity.name !== expectedDatabase) throw new Error('数据库与明确选择的修复目标不符');
  if (apply && identity.name === 'mes' && !allowProduction) throw new Error('正式修复必须显式指定生产执行');
  if (!/^2026-/.test(String(identity.repair_date))) throw new Error('该历史计划必须重新核对当前会计年度');
  const ids = [...new Set([...plan.repairs,...(plan.cacheRepairs || [])].map((r) => r.materialId))];
  const planHash = hashPlan(plan);
  const adjustmentType = 'legacy_ng_reconciliation_repair';
  let transaction = false;
  let lockedYearRows;
  try {
    if (apply) {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction(); transaction = true;
      lockedYearRows = await require('../src/services/business/InventoryYearEndService').lockYearEndInputs(connection,2026);
      if (lockedYearRows.some(r=>Number(r.year)>2026 || (Number(r.year)===2026 && Number(r.is_frozen)))) throw new Error('当前年度已冻结或存在后续年度结存');
    }
    const before = await readFacts(connection, ids, apply);
    const own = before.tables.inventory_valuation_adjustments.filter((r) => r.adjustment_type === adjustmentType && r.reason.startsWith(`NG-REPAIR-${planHash.slice(0, 16)}:`));
    if (own.length === plan.repairs.length && plan.repairs.every((r) => own.some((a) => Number(a.ledger_id) === r.ledgerId && new Decimal(a.value_delta).equals(r.valueDelta)))) {
      if (before.storedAnomalies.length || before.tables.inventory_stock_balances.some((r) => Number(r.total_value) < -0.000001)) {
        throw new Error('估值调整已记录，但余额或结存仍不一致，请核对派生数据');
      }
      const yearEnd = require('../src/services/business/InventoryYearEndService');
      yearEnd.assertClosingIntegrity(await yearEnd.calculateYearEndRows(connection, 2026), 2026, '确认已修复', '实际过账及估值调整');
      if (transaction) { await connection.rollback(); transaction = false; }
      return { status: 'PASS', alreadyApplied: true, repairCount: own.length, planHash };
    }
    if (snapshotSignature(before) !== plan.beforeSignature) throw new Error('来源或库存数据已变化，请重新核对修复计划');
    const derived = buildLegacyNgValuationPlan(before);
    if (derived.unresolved.length || hashPlan(derived) !== planHash) throw new Error('当前来源不能复现同一修复计划');
    if (before.tables.inventory_year_end_balances.some((r) => Number(r.is_frozen) || Number(r.year) > 2026)) throw new Error('存在冻结或后续年度结存，不能执行此计划');
    const [periods] = await connection.execute('SELECT id,is_closed,is_locked FROM gl_periods WHERE ? BETWEEN start_date AND end_date ORDER BY id' + (apply ? ' FOR UPDATE' : ''), [identity.repair_date]);
    if (periods.length !== 1 || Number(periods[0].is_closed) || Number(periods[0].is_locked)) throw new Error('当前调整会计期间不可用');
    if (!apply) return { status: 'PASS', dryRun: true, planHash, repairCount: plan.repairs.length, totalValueDelta: plan.totalValueDelta };
    const valuation = require('../src/services/InventoryValuationAdjustmentService');
    const inventory = require('../src/services/InventoryService');
    const yearEnd = require('../src/services/business/InventoryYearEndService');
    const applied = [];
    for (const row of plan.repairs) {
      const reason = `NG-REPAIR-${planHash.slice(0, 16)}:${row.ledgerId}:原导入台账 ${row.sourceLedgerId} 入账金额按批次数量比例恢复，对账数量保持原值`;
      const result = await valuation.record(connection, {
        ledgerId: row.ledgerId, postingDocumentId: row.postingDocumentId,
        adjustmentType, newUnitCost: Number(row.newUnitCost), newTotalValue: row.newPostedValue,
        reason, actorLabel: operator,
      });
      if (result.skipped || !new Decimal(result.valueDelta).equals(row.valueDelta)) throw new Error('实际估值调整与计划不一致');
      applied.push({ ...row, adjustmentId: result.adjustmentId });
      await connection.execute(
        `INSERT INTO audit_logs(request_id,username,module,action,method,path,entity_type,entity_id,target_table,target_id,old_value,new_value,ip_address,user_agent,created_at)
         VALUES(?,?,'inventory','INSERT','SCRIPT','scripts/repair-ng-reconciliation-valuations.js','inventory_valuation_adjustments',?,'inventory_valuation_adjustments',?,?,?,'local','Authorized inventory repair',NOW())`,
        [planHash, operator, String(result.adjustmentId), String(result.adjustmentId), JSON.stringify({ ledgerId: row.ledgerId, postedValue: row.oldPostedValue }), JSON.stringify({ ...result, sourceLedgerId: row.sourceLedgerId, planHash })]
      );
    }
    for (const id of ids) await inventory.rebuildStockBalancesForMaterial(id, connection);
    const calculated = await yearEnd.calculateYearEndRows(connection, 2026);
    yearEnd.assertClosingIntegrity(calculated, 2026, '修复结存', '实际过账及估值调整');
    const byKey = new Map(calculated.map((r) => [`${r.material_id}:${r.location_id}`, r]));
    const fields = ['openingQuantity', 'openingValue', 'inboundQuantity', 'inboundValue', 'outboundQuantity', 'outboundValue', 'closingQuantity', 'closingValue'];
    for (const row of applied) {
      const current = byKey.get(`${row.materialId}:${row.locationId}`);
      if (!current || !new Decimal(current.closingQuantity).equals(row.currentQuantity) || !new Decimal(current.closingValue).toDecimalPlaces(2).equals(row.expectedClosingValue)) throw new Error('重算结存与证明的修复结果不一致');
    }
    let draftRowsChanged = 0;
    const persistedFields = ['opening_quantity','opening_value','inbound_quantity','inbound_value','outbound_quantity','outbound_value','closing_quantity','closing_value'];
    for (const stored of lockedYearRows.filter(r=>Number(r.year)===2026)) {
      if (Number(stored.is_frozen)) throw new Error('当前年度存在冻结结存，不能刷新');
      const current = byKey.get(`${stored.material_id}:${stored.location_id}`);
      if (!current) throw new Error('已生成结存缺少对应来源');
      const changed = persistedFields.some((field,index)=>!new Decimal(stored[field]).equals(new Decimal(current[fields[index]]).toDecimalPlaces(index%2===0?3:2,Decimal.ROUND_HALF_UP)));
      if (!changed) continue;
      const [update] = await connection.execute(
        `UPDATE inventory_year_end_balances SET opening_quantity=?,opening_value=?,inbound_quantity=?,inbound_value=?,outbound_quantity=?,outbound_value=?,closing_quantity=?,closing_value=? WHERE id=? AND year=2026 AND is_frozen=0`,
        [...fields.map((f) => current[f]), stored.id]
      );
      if (update.affectedRows !== 1) throw new Error('结存状态在修复时发生变化');
      draftRowsChanged += 1;
    }
    const after = await readFacts(connection, ids, true);
    for (const table of ['inventory_ledger', 'inventory_posting_documents', 'inventory_posting_lines']) {
      if (sha(before.tables[table] || before.documents[table]) !== sha(after.tables[table] || after.documents[table])) throw new Error('原始台账或冻结快照发生修改');
    }
    if (sha(quantities(before.tables.inventory_stock_balances)) !== sha(quantities(after.tables.inventory_stock_balances))) throw new Error('修复改变了原库存数量');
    if (after.storedAnomalies.length || after.tables.inventory_stock_balances.some((r) => Number(r.total_value) < -0.000001)) throw new Error('修复后仍存在负估值');
    await connection.execute(
      'INSERT INTO operation_logs(module,operation,username,request_data,created_at) VALUES(?,?,?,?,NOW())',
      ['inventory', 'legacy_ng_valuation_repair', operator, JSON.stringify({ planHash, repairCount: applied.length, cacheRepairCount: plan.cacheRepairs?.length || 0, draftRowsChanged, ledgerIds: applied.map((r) => r.ledgerId) })]
    );
    await connection.commit(); transaction = false;
    return { status: 'PASS', planHash, repairCount: applied.length, cacheRepairCount: plan.cacheRepairs?.length || 0, draftRowsChanged, remainingAnomalies: after.storedAnomalies.length,
      originalLedgerUnchanged: true, frozenSnapshotsUnchanged: true, inventoryQuantitiesUnchanged: true,
      beforeSignature: plan.beforeSignature, afterSignature: snapshotSignature(after), applied };
  } catch (error) {
    if (transaction) {
      try { await connection.rollback(); }
      catch (rollbackError) { error.rollbackFailure = rollbackError.code || 'ROLLBACK_FAILED'; connection.destroy?.(); }
    }
    throw error;
  }
}

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  process.env.DISABLE_CRON = 'true'; process.env.DISABLE_DLQ_RETRY = 'true';
  const mysql = require('mysql2/promise');
  const args = process.argv.slice(2);
  const option = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  (async () => {
    const plan = JSON.parse(fs.readFileSync(option('plan'), 'utf8'));
    if (option('plan-sha') !== hashPlan(plan)) throw new Error('必须使用已核对的计划 SHA');
    const connection = await mysql.createConnection({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, dateStrings: true });
    try {
      const report = await runRepair({ connection, plan, expectedDatabase: option('database'), apply: args.includes('--apply'), allowProduction: args.includes('--allow-production') });
      if (option('report')) fs.writeFileSync(option('report'), JSON.stringify(report, null, 2), { mode: 0o600 });
      console.log(JSON.stringify({ ...report, applied: report.applied?.length }));
    } finally {
      await connection.end();
      await require('../src/services/cache/CacheManager').shutdown();
      await require('../src/config/redisClient').closeRedis();
      await require('../src/database/ConnectionPoolFactory').closeAll();
    }
  })().catch((error) => { console.error(error.code || error.message); process.exitCode = 1; });
}

module.exports = { runRepair, snapshotSignature, hashPlan };
