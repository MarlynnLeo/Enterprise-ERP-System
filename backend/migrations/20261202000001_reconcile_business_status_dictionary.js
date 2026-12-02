'use strict';

/**
 * 对齐业务表持久化状态枚举（ENUM / VARCHAR）与 business_types 字典表，
 * 确保 /api/system/business-types/dictionary 覆盖全部真实业务状态与核算字典。
 * 采用 onConflict(['group_code', 'code']).ignore() 幂等补齐缺失项，不覆盖已有自定义配置或已归档禁用项。
 */
const DICTIONARY_RECONCILIATION = [
  // 出入库单状态 (inventory_inbound / inventory_outbound / sales_outbound)
  ['inbound_outbound_status', 'processing', '处理中', 'status', 'primary', 3],
  ['inbound_outbound_status', 'reversed', '已冲销', 'status', 'info', 6],

  // 库存调拨状态 (inventory_transfers)
  ['transfer_status', 'reversed', '已冲销', 'status', 'info', 8],

  // 采购请购状态 (purchase_requisitions)
  ['requisition_status', 'cancelled', '已取消', 'status', 'info', 6],

  // 报废记录状态 (scrap_records)
  ['scrap_status', 'rejected', '已驳回', 'status', 'danger', 4],
  ['scrap_status', 'cancelled', '已取消', 'status', 'info', 5],

  // 销售报价状态 (sales_quotations)
  ['sales_quotation_status', 'converted', '已转订单', 'status', 'success', 6],
  ['sales_quotation_status', 'cancelled', '已取消', 'status', 'info', 7],

  // 销售退货状态 (sales_returns)
  ['sales_return_status', 'draft', '草稿', 'status', 'info', 1],
  ['sales_return_status', 'pending', '待审批', 'status', 'warning', 2],
  ['sales_return_status', 'approved', '已审批', 'status', 'success', 3],
  ['sales_return_status', 'completed', '已完成', 'status', 'success', 4],
  ['sales_return_status', 'rejected', '已拒绝', 'status', 'danger', 5],
  ['sales_return_status', 'cancelled', '已取消', 'status', 'info', 6],

  // 销售换货状态 (sales_exchanges)
  ['sales_exchange_status', 'pending', '待处理', 'status', 'warning', 1],
  ['sales_exchange_status', 'processing', '处理中', 'status', 'primary', 2],
  ['sales_exchange_status', 'completed', '已完成', 'status', 'success', 3],
  ['sales_exchange_status', 'cancelled', '已取消', 'status', 'info', 4],

  // 合同状态 (contracts)
  ['contract_status', 'cancelled', '已取消', 'status', 'info', 8],

  // 工程变更状态 (ecn_orders)
  ['ecn_status', 'pending_approval', '待审批', 'status', 'warning', 2],
  ['ecn_status', 'implementing', '实施中', 'status', 'primary', 6],

  // 质量检验状态 (quality_inspections)
  ['quality_status', 'conditional', '让步接收', 'status', 'warning', 8],
  ['quality_status', 'completed', '已完成', 'status', 'success', 9],

  // 绩效考评状态 (performance_evaluations / performance_periods)
  ['performance_eval_status', 'draft', '草稿', 'status', 'info', 0],
  ['performance_eval_status', 'self_evaluation', '待自评', 'status', 'warning', 1],
  ['performance_eval_status', 'manager_scoring', '待主管评分', 'status', 'primary', 2],
  ['performance_period_status', 'in_progress', '进行中', 'status', 'primary', 2],
  ['performance_period_status', 'scoring', '评分中', 'status', 'warning', 3],
  ['performance_period_status', 'archived', '已归档', 'status', 'info', 6],

  // 工作流实例与节点状态 (workflow_instances / workflow_instance_nodes)
  ['workflow_status', 'not_started', '未发起', 'status', 'info', 1],
  ['workflow_status', 'pending', '待审批', 'status', 'warning', 2],
  ['workflow_status', 'in_progress', '审批中', 'status', 'primary', 3],
  ['workflow_status', 'approved', '已通过', 'status', 'success', 4],
  ['workflow_status', 'rejected', '已驳回', 'status', 'danger', 5],
  ['workflow_status', 'cancelled', '已取消', 'status', 'info', 6],
  ['workflow_status', 'withdrawn', '已撤回', 'status', 'info', 7],
  ['workflow_status', 'skipped', '已跳过', 'status', 'info', 8],
  ['workflow_status', 'timeout', '已超时', 'status', 'danger', 9],

  // 成本核算方法 (cost_settings.costing_method)
  ['costing_method', 'standard', '标准成本法', 'status', 'primary', 1],
  ['costing_method', 'actual', '实际成本法', 'status', 'info', 2],
  ['costing_method', 'actual_combined', '实际综合成本法', 'status', 'info', 3],
  ['costing_method', 'weighted_average', '加权平均法', 'status', 'primary', 4],
  ['costing_method', 'fifo', '先进先出法', 'status', 'success', 5],
  ['costing_method', 'lifo', '后进先出法', 'status', 'warning', 6],
  ['costing_method', 'moving_average', '移动平均法', 'status', 'primary', 7],

  // 总账业务来源类型 (gl_entries)
  ['gl_transaction_type', 'inventory_inbound', '库存入库', 'status', 'success', 1],
  ['gl_transaction_type', 'inventory_outbound', '库存出库', 'status', 'danger', 2],
  ['gl_transaction_type', 'sales_outbound', '销售出库', 'status', 'primary', 3],
  ['gl_transaction_type', 'outsourced_issue', '委外发料', 'status', 'warning', 4],
  ['gl_transaction_type', 'outsourced_receipt', '委外入库', 'status', 'success', 5],
  ['gl_transaction_type', 'purchase_invoice', '采购发票', 'status', 'primary', 6],
  ['gl_transaction_type', 'PRODUCTION_MATERIAL', '生产领料', 'status', 'warning', 7],
  ['gl_transaction_type', 'PRODUCTION_LABOR', '人工成本', 'status', 'primary', 8],
  ['gl_transaction_type', 'PRODUCTION_OVERHEAD', '制造费用', 'status', 'primary', 9],
  ['gl_transaction_type', 'PRODUCTION_COMPLETE', '生产完工', 'status', 'success', 10],
  ['gl_transaction_type', 'PRODUCTION', '生产业务', 'status', 'primary', 11],
  ['gl_transaction_type', 'MATERIAL_ISSUE', '材料领用', 'status', 'warning', 12],
];

exports.up = async function up(knex) {
  if (!(await knex.schema.hasTable('business_types'))) return;

  for (const [groupCode, code, name, category, tagType, sortOrder] of DICTIONARY_RECONCILIATION) {
    await knex('business_types')
      .insert({
        group_code: groupCode,
        code,
        name,
        category,
        tag_type: tagType,
        color: tagType,
        sort_order: sortOrder,
        description: `${groupCode}: ${name}`,
        is_system: 1,
        status: 1,
        created_at: knex.fn.now(),
        updated_at: knex.fn.now(),
      })
      .onConflict(['group_code', 'code'])
      .ignore();
  }
};

exports.down = async function down() {
  // 保留标准字典元数据，防止历史业务单据状态失去可读标签。
};
