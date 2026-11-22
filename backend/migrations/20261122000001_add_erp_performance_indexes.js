'use strict';

/**
 * 20261122000001_add_erp_performance_indexes.js
 * @description
 * 幂等补齐与固化 ERP/MES 高频查询及归档清理所需的复合索引（Phase 0/2），确保全环境与新库结构一致：
 * 1. audit_logs(created_at, user_id) & audit_logs(action, created_at)：加速在线时长排行与 ACTIVITY 心跳日志保留清理；
 * 2. notifications(user_id, is_suppressed, is_read) & (user_id, is_suppressed, priority, created_at)：加速未读数与通知中心列表；
 * 3. menus / materials / roles：加速导航菜单树、物料轻量下拉与角色映射；
 * 4. 采购/销售/库存/生产/质量/财务/待办核心列表与汇总复合索引。
 */

function q(identifier) {
  return `\`${String(identifier).replace(/`/g, '``')}\``;
}

async function indexExists(knex, tableName, indexName) {
  const [rows] = await knex.raw(
    `SELECT COUNT(*) AS cnt
       FROM information_schema.statistics
      WHERE table_schema = DATABASE()
        AND table_name = ?
        AND index_name = ?`,
    [tableName, indexName]
  );
  return Number(rows?.[0]?.cnt || 0) > 0;
}

async function ensureCompositeIndex(knex, tableName, indexName, columns) {
  if (!(await knex.schema.hasTable(tableName))) return;
  for (const col of columns) {
    if (!(await knex.schema.hasColumn(tableName, col))) return;
  }
  if (await indexExists(knex, tableName, indexName)) return;

  const colSql = columns.map((c) => q(c)).join(', ');
  try {
    await knex.raw(
      `CREATE INDEX ${q(indexName)} ON ${q(tableName)} (${colSql}) ALGORITHM=INPLACE, LOCK=NONE`
    );
  } catch {
    if (!(await indexExists(knex, tableName, indexName))) {
      await knex.raw(`CREATE INDEX ${q(indexName)} ON ${q(tableName)} (${colSql})`);
    }
  }
}

const PERFORMANCE_INDEXES = [
  ['audit_logs', 'idx_audit_logs_created_user', ['created_at', 'user_id']],
  ['audit_logs', 'idx_audit_logs_action_created', ['action', 'created_at']],
  ['notifications', 'idx_notifications_user_supp_read', ['user_id', 'is_suppressed', 'is_read']],
  [
    'notifications',
    'idx_notifications_user_supp_prio_created',
    ['user_id', 'is_suppressed', 'priority', 'created_at'],
  ],
  ['menus', 'idx_menus_parent_status', ['parent_id', 'status', 'sort_order']],
  ['menus', 'idx_menus_permission_status', ['permission', 'status']],
  ['materials', 'idx_materials_deleted_status_code', ['deleted_at', 'status', 'code']],
  ['roles', 'idx_roles_code_status', ['code', 'status']],
  ['purchase_orders', 'idx_po_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['purchase_orders', 'idx_po_deleted_order_date', ['deleted_at', 'order_date', 'id']],
  ['purchase_orders', 'idx_po_req_deleted_status', ['requisition_id', 'deleted_at', 'status']],
  ['purchase_receipts', 'idx_pr_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['purchase_receipts', 'idx_pr_deleted_date', ['deleted_at', 'receipt_date', 'id']],
  ['purchase_requisitions', 'idx_preq_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['purchase_requisitions', 'idx_preq_deleted_req_date', ['deleted_at', 'request_date', 'id']],
  ['sales_orders', 'idx_so_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['sales_order_items', 'idx_sales_order_items_order_material', ['order_id', 'material_id']],
  ['sales_outbound', 'idx_sob_deleted_created', ['deleted_at', 'created_at', 'id']],
  ['sales_outbound', 'idx_sob_deleted_delivery', ['deleted_at', 'delivery_date', 'id']],
  ['sales_outbound', 'idx_sob_order_deleted_status', ['order_id', 'deleted_at', 'status']],
  ['inventory_inbound', 'idx_ii_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['inventory_inbound', 'idx_ii_deleted_date_id', ['deleted_at', 'inbound_date', 'id']],
  ['inventory_outbound', 'idx_io_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['inventory_outbound', 'idx_io_deleted_date_id', ['deleted_at', 'outbound_date', 'id']],
  ['production_plans', 'idx_pp_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['production_plans', 'idx_pp_deleted_code', ['deleted_at', 'code']],
  ['production_tasks', 'idx_pt_deleted_created_id', ['deleted_at', 'created_at', 'id']],
  ['production_reports', 'idx_prep_report_time_task', ['report_time', 'task_id']],
  ['production_reports', 'idx_prep_task_report_time', ['task_id', 'report_time']],
  ['quality_inspections', 'idx_qi_type_deleted_created', ['inspection_type', 'deleted_at', 'created_at']],
  ['gl_entries', 'idx_gl_created_id', ['created_at', 'id']],
  ['gl_entries', 'idx_gl_date_posted_reversed', ['entry_date', 'is_posted', 'is_reversed']],
  ['todos', 'idx_todos_user_completed_deadline', ['userId', 'completed', 'deadline', 'id']],
  ['todos', 'idx_todos_user_completed_updated', ['userId', 'completed', 'updatedAt', 'id']],
  ['ap_invoices', 'idx_ap_invoices_supplier_status_date', ['supplier_id', 'status', 'invoice_date']],
  ['ar_invoices', 'idx_ar_invoices_customer_status_date', ['customer_id', 'status', 'invoice_date']],
];

exports.up = async function up(knex) {
  for (const [tableName, indexName, columns] of PERFORMANCE_INDEXES) {
    await ensureCompositeIndex(knex, tableName, indexName, columns);
  }
};

exports.down = async function down() {};
