'use strict';

const { ensureCoreMenus } = require('../src/bootstrap/menus');

const MENU_NAME_UPDATES = [
  ['/dataoverview/production', '生产概览'],
  ['/dataoverview/inventory', '库存概览'],
  ['/dataoverview/sales', '销售概览'],
  ['/dataoverview/finance', '财务概览'],
  ['/dataoverview/quality', '质量概览'],
  ['/dataoverview/purchase', '采购概览'],
  ['/inventory/report', '库存报表'],
  ['/inventory/transaction', '库存流水'],
  ['/inventory/manual-transaction', '手工出入库'],
  ['/sales/packing-lists', '装箱单'],
  ['/sales/delivery-stats', '发货统计'],
  ['/equipment/inspection', '设备点检'],
  ['/equipment/status', '设备状态'],
  ['/quality/first-article', '首件检验'],
  ['/quality/replacement-orders', '供应商换货单'],
  ['/quality/rework-tasks', '返工任务'],
  ['/quality/scrap-records', '报废记录'],
  ['/quality/8d-reports', '8D报告'],
  ['/purchase/history', '采购历史'],
];

const DUPLICATE_EMPTY_MENU_PATHS = [
  '/inventory/manual-transaction',
  '/production/work-stations',
  '/production/assembly-board',
  '/production/equipment-monitoring',
];

const GAME_TEST_TABLES = ['game_user_backpack', 'game_user_progress', 'game_user'];

const EMPTY_ARCHIVE_TABLES = [
  'archive_20260522_batch_traceability_relations',
  'archive_20260522_fifo_outbound_queue',
  'archive_20260522_traceability_chain_steps',
  'archive_20260522_accounting_periods',
  'archive_20260522_batch_inventory',
  'archive_20260522_bom_change_logs',
  'archive_20260522_bom_references',
  'archive_20260522_material_supply_records',
  'archive_20260522_material_template_mappings',
  'archive_20260522_partial_outbound_config',
  'archive_20260522_reconciliation_items',
  'archive_20260522_refresh_tokens',
  'archive_20260522_role_data_departments',
  'archive_20260522_security_logs',
  'archive_20260522_todo_notifications',
  'archive_20260522_traceability_chains',
];

async function dropInboundForeignKeys(knex, targetTable) {
  const [rows] = await knex.raw(
    `SELECT TABLE_NAME AS tableName, CONSTRAINT_NAME AS constraintName
     FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE()
       AND REFERENCED_TABLE_NAME = ?
       AND TABLE_NAME <> ?`,
    [targetTable, targetTable]
  );
  for (const fk of rows || []) {
    if (/^[A-Za-z0-9_]+$/.test(fk.tableName) && /^[A-Za-z0-9_]+$/.test(fk.constraintName)) {
      await knex.raw(`ALTER TABLE \`${fk.tableName}\` DROP FOREIGN KEY \`${fk.constraintName}\``);
    }
  }
}

exports.up = async function up(knex) {
  // 1. Reconcile menu names, leaf types, empty shells, hidden duplicate entries, and core routes
  if (await knex.schema.hasTable('menus')) {
    for (const [menuPath, chineseName] of MENU_NAME_UPDATES) {
      await knex('menus')
        .where({ path: menuPath })
        .update({ name: chineseName, updated_at: knex.fn.now() });
    }

    await knex('menus')
      .whereIn('path', ['/production/anomaly', '/hr/skills'])
      .where({ type: 0 })
      .update({ type: 1, updated_at: knex.fn.now() });

    await knex('menus')
      .where({ type: 1 })
      .andWhere((qb) => qb.whereNull('path').orWhere('path', ''))
      .andWhere((qb) => qb.whereNull('component').orWhere('component', ''))
      .update({ visible: 0, status: 0, updated_at: knex.fn.now() });

    await knex('menus')
      .where({ path: '/base-data/material-sources', status: 0 })
      .update({ visible: 0, updated_at: knex.fn.now() });

    await knex('menus')
      .whereIn('path', DUPLICATE_EMPTY_MENU_PATHS)
      .update({ visible: 0, updated_at: knex.fn.now() });

    await ensureCoreMenus(knex);
  }

  // 2. Archive legacy imported NG-* unclosed documents (strictly excluding NG0001)
  if (await knex.schema.hasTable('purchase_orders')) {
    await knex('purchase_orders')
      .whereNull('deleted_at')
      .where('order_no', 'like', 'NG-%')
      .whereNot('order_no', 'like', '%NG0001%')
      .whereIn('status', ['approved', 'draft'])
      .update({ status: 'completed', updated_at: knex.fn.now() });
  }

  if (await knex.schema.hasTable('production_plans')) {
    await knex('production_plans')
      .whereNull('deleted_at')
      .where('code', 'like', 'NG-%')
      .whereNot('code', 'like', '%NG0001%')
      .andWhere((qb) =>
        qb.whereNull('contract_code').orWhereNot('contract_code', 'like', '%NG0001%')
      )
      .where({ status: 'in_progress' })
      .update({ status: 'completed', updated_at: knex.fn.now() });
  }

  if (await knex.schema.hasTable('sales_orders')) {
    await knex('sales_orders')
      .whereNull('deleted_at')
      .where('order_no', 'like', 'NG-%')
      .whereNot('order_no', 'like', '%NG0001%')
      .andWhere((qb) =>
        qb.whereNull('contract_code').orWhereNot('contract_code', 'like', '%NG0001%')
      )
      .where({ status: 'pending' })
      .update({ status: 'completed', updated_at: knex.fn.now() });
  }

  // 3. Clean up non-ERP game_user* test tables and verified 0-row archive_20260522_* tables
  for (const tbl of GAME_TEST_TABLES) {
    if (await knex.schema.hasTable(tbl)) {
      await dropInboundForeignKeys(knex, tbl);
      await knex.schema.dropTableIfExists(tbl);
    }
  }

  for (const tbl of EMPTY_ARCHIVE_TABLES) {
    if (await knex.schema.hasTable(tbl)) {
      const countRow = await knex(tbl).count({ cnt: '*' }).first();
      if (Number(countRow?.cnt || 0) === 0) {
        await dropInboundForeignKeys(knex, tbl);
        await knex.schema.dropTableIfExists(tbl);
      }
    }
  }
};

exports.down = async function down() {
  // Forward-only reconciliation migration
};
