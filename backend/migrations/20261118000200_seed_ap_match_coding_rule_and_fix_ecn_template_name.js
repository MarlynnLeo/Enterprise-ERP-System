'use strict';

/**
 * 20261118000200_seed_ap_match_coding_rule_and_fix_ecn_template_name.js
 * @description
 * 1. 幂等补齐应付三单匹配业务编码规则 ap_match，消除新建三单匹配时的 409 缺失阻断；
 * 2. 修复历史预设工作流模板 ECN_DEFAULT_APPROVAL 的中文名称/说明问号乱码；
 * 3. 纠偏因历史统计将 processing 出库单误计为已发货而提前处于 shipped/partial_shipped、但实际无任何 completed 销售出库单的销售订单状态。
 */

exports.up = async function up(knex) {
  if (await knex.schema.hasTable('coding_rules')) {
    await knex.raw(`
      INSERT INTO coding_rules (
        business_type, name, prefix, date_format, \`separator\`,
        sequence_length, reset_cycle, initial_value, step,
        description, is_active, created_at, updated_at
      )
      SELECT
        'ap_match', '应付三单匹配', 'APM', 'YYMMDD', '',
        3, 'daily', 1, 1,
        '采购订单-收货单-发票三单匹配单编号', 1, NOW(), NOW()
      FROM DUAL
      WHERE NOT EXISTS (
        SELECT 1 FROM coding_rules WHERE business_type = 'ap_match'
      )
    `);
  }

  if (await knex.schema.hasTable('workflow_templates')) {
    await knex.raw(`
      UPDATE workflow_templates
         SET name = CASE WHEN name LIKE '%?%' THEN 'ECN默认审批流' ELSE name END,
             description = CASE
               WHEN description LIKE '%?%' THEN '系统预设默认ECN工程变更审批流程'
               ELSE description
             END,
             updated_at = NOW()
       WHERE code = 'ECN_DEFAULT_APPROVAL'
         AND (name LIKE '%?%' OR description LIKE '%?%')
    `);
  }

  if (
    (await knex.schema.hasTable('sales_orders')) &&
    (await knex.schema.hasTable('sales_outbound')) &&
    (await knex.schema.hasTable('sales_outbound_items'))
  ) {
    const hasPlanLinks =
      (await knex.schema.hasTable('document_links')) &&
      (await knex.schema.hasTable('production_plans'));
    const nextStatusExpr = hasPlanLinks
      ? `CASE
           WHEN EXISTS (
             SELECT 1
               FROM document_links dl
               JOIN production_plans pp ON pp.id = dl.target_id
              WHERE dl.source_type = 'sales_order'
                AND dl.source_id = so.id
                AND dl.target_type = 'production_plan'
                AND pp.deleted_at IS NULL
                AND pp.status NOT IN ('completed', 'cancelled')
           ) THEN 'in_production'
           ELSE 'ready_to_ship'
         END`
      : `'ready_to_ship'`;

    await knex.raw(`
      UPDATE sales_orders so
         SET so.status = ${nextStatusExpr},
             so.updated_at = NOW()
       WHERE so.deleted_at IS NULL
         AND so.status IN ('shipped', 'partial_shipped')
         AND EXISTS (
           SELECT 1
             FROM sales_outbound_items sobi
             JOIN sales_outbound sob ON sob.id = sobi.outbound_id
            WHERE COALESCE(sobi.source_order_id, sob.order_id) = so.id
              AND sob.deleted_at IS NULL
              AND sob.status = 'processing'
         )
         AND NOT EXISTS (
           SELECT 1
             FROM sales_outbound_items sobi2
             JOIN sales_outbound sob2 ON sob2.id = sobi2.outbound_id
            WHERE COALESCE(sobi2.source_order_id, sob2.order_id) = so.id
              AND sob2.deleted_at IS NULL
              AND sob2.status = 'completed'
         )
    `);
  }
};

exports.down = async function down() {};
