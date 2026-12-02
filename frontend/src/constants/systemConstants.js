/**
 * systemConstants.js
 * 新版系统统一常量配置 (依赖于后端系统字典)
 * 该文件通过全局缓存进行无缝衔接
 */

import { reactive, watchEffect } from 'vue';
import { useDictionaryStore } from '@/stores/dictionary';

// =======================
// 后端字典缺省容灾配置 (FALLBACK)
// =======================
// 防御性编程：在面临新部署、后端升级数据丢失或外网波动时兜底显示
const FALLBACK_DICTIONARY = {
  inventory_transaction: {
    inventory_inbound: { name: '入库单', color: 'success' },
    inventory_outbound: { name: '出库单', color: 'danger' },
    inventory_transfer: { name: '调拨单', color: 'info' },
    inbound: { name: '其他入库', color: 'success' },
    outbound: { name: '其他出库', color: 'danger' },
    in: { name: '入库', color: 'success' },
    out: { name: '出库', color: 'danger' },
    purchase_inbound: { name: '采购入库', color: 'success' },
    production_inbound: { name: '生产入库', color: 'success' },
    production: { name: '生产出库', color: 'primary' },
    production_outbound: { name: '生产出库', color: 'primary' },
    bom_issue: { name: '生产领料', color: 'primary' },
    batch_issue: { name: '批量发料', color: 'primary' },
    supplement: { name: '补料出库', color: 'warning' },
    exchange: { name: '换料出库', color: 'warning' },
    sales: { name: '销售出库', color: 'danger' },
    sales_outbound: { name: '销售出库', color: 'danger' },
    sales_exchange_out: { name: '换料出库', color: 'warning' },
    manual: { name: '手工出库', color: 'info' },
    manual_out: { name: '手工出库', color: 'info' },
    manual_in: { name: '手工入库', color: 'info' },
    defective_return: { name: '不良退回', color: 'success' },
    production_return: { name: '生产退料', color: 'success' },
    purchase_return: { name: '采购退货', color: 'warning' },
    sales_return: { name: '销售退货', color: 'warning' },
    outsourced_outbound: { name: '委外出库', color: 'danger' },
    outsourced_inbound: { name: '委外入库', color: 'success' },
    outsourced_return: { name: '外协退料', color: 'success' },
    inbound_cancel: { name: '撤销入库', color: 'danger' },
    outbound_cancel: { name: '撤销出库', color: 'success' },
    transfer_cancel_in: { name: '撤销调拨入库', color: 'danger' },
    transfer_cancel_out: { name: '撤销调拨出库', color: 'success' }
  },
  production_status: {
    draft: { name: '未开始', color: 'info' },
    pending: { name: '未开始', color: 'info' },
    allocated: { name: '分配中', color: 'info' },
    material_issuing: { name: '发料中', color: 'warning' },
    preparing: { name: '配料中', color: 'warning' },
    material_issued: { name: '已发料', color: 'primary' },
    material_partial_issued: { name: '部分发料', color: 'primary' },
    in_progress: { name: '生产中', color: 'success' },
    processing: { name: '生产中', color: 'success' },
    paused: { name: '已暂停', color: 'warning' },
    inspection: { name: '待检验', color: 'warning' },
    warehousing: { name: '入库中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' }
  },
  gl_transaction_type: {
    inventory_inbound: { name: '库存入库', color: 'success' },
    inventory_outbound: { name: '库存出库', color: 'danger' },
    sales_outbound: { name: '销售出库', color: 'primary' },
    outsourced_issue: { name: '委外发料', color: 'warning' },
    outsourced_receipt: { name: '委外入库', color: 'success' },
    purchase_invoice: { name: '采购发票', color: 'primary' },
    PRODUCTION_MATERIAL: { name: '生产领料', color: 'warning' },
    PRODUCTION_LABOR: { name: '人工成本', color: 'primary' },
    PRODUCTION_OVERHEAD: { name: '制造费用', color: 'primary' },
    PRODUCTION_COMPLETE: { name: '生产完工', color: 'success' },
    PRODUCTION: { name: '生产业务', color: 'primary' },
    MATERIAL_ISSUE: { name: '材料领用', color: 'warning' }
  },
  inbound_outbound_status: {
    draft: { name: '草稿', color: 'info' },
    confirmed: { name: '确认', color: 'warning' },
    processing: { name: '处理中', color: 'primary' },
    partial_completed: { name: '部分', color: 'warning' },
    completed: { name: '完成', color: 'success' },
    reversed: { name: '已冲销', color: 'info' },
    cancelled: { name: '取消', color: 'danger' }
  },
  inventory_check_status: {
    draft: { name: '草稿', color: 'info' },
    in_progress: { name: '进行中', color: 'primary' },
    pending: { name: '待审核', color: 'warning' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  transfer_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待审核', color: 'warning' },
    approved: { name: '已审核', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    reversed: { name: '已冲销', color: 'info' },
    cancelled: { name: '已取消', color: 'danger' },
    in_transit: { name: '运输中', color: 'primary' },
    rejected: { name: '已拒绝', color: 'danger' },
  },
  order_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待确认', color: 'warning' },
    confirmed: { name: '已确认', color: 'primary' },
    approved: { name: '已批准', color: 'success' },
    processing: { name: '处理中', color: 'primary' },
    in_production: { name: '生产中', color: 'primary' },
    ready_to_ship: { name: '待发货', color: 'warning' },
    shipped: { name: '已发货', color: 'primary' },
    delivered: { name: '已交付', color: 'success' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
    rejected: { name: '已拒绝', color: 'danger' },
  },
  quality_status: {
    pending: { name: '待检验', color: 'warning' },
    in_progress: { name: '检验中', color: 'primary' },
    passed: { name: '合格', color: 'success' },
    failed: { name: '不合格', color: 'danger' },
    rework: { name: '返工', color: 'warning' },
    review: { name: '复检', color: 'primary' },
    partial: { name: '部分合格', color: 'warning' },
    conditional: { name: '让步接收', color: 'warning' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  purchase_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待处理', color: 'warning' },
    submitted: { name: '待审批', color: 'warning' },
    approved: { name: '已批准', color: 'success' },
    confirmed: { name: '已确认', color: 'primary' },
    received: { name: '已收货', color: 'primary' },
    inspecting: { name: '检验中', color: 'warning' },
    inspected: { name: '检验完成', color: 'primary' },
    warehousing: { name: '入库中', color: 'primary' },
    processing: { name: '处理中', color: 'primary' },
    partial_received: { name: '部分收货', color: 'warning' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
    rejected: { name: '已拒绝', color: 'danger' },
  },
  outsourced_status: {
    pending: { name: '待出库', color: 'warning' },
    arrived: { name: '待检验', color: 'warning' },
    confirmed: { name: '加工中', color: 'primary' },
    in_progress: { name: '加工中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  purchase_receipt_status: {
    draft: { name: '草稿', color: 'info' },
    inspected: { name: '已检验', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  sales_quotation_status: {
    draft: { name: '待确认', color: 'info' },
    sent: { name: '已发送', color: 'primary' },
    accepted: { name: '已确认', color: 'success' },
    converted: { name: '已转订单', color: 'success' },
    rejected: { name: '已拒绝', color: 'danger' },
    expired: { name: '已过期', color: 'warning' },
    cancelled: { name: '已取消', color: 'info' },
  },
  sales_return_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待审批', color: 'warning' },
    approved: { name: '已审批', color: 'success' },
    completed: { name: '已完成', color: 'success' },
    rejected: { name: '已拒绝', color: 'danger' },
    cancelled: { name: '已取消', color: 'info' },
  },
  sales_status: {
    reversed: { name: '已冲销', color: 'info' },
    rejected: { name: '已拒绝', color: 'danger' },
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待处理', color: 'warning' },
    confirmed: { name: '已确认', color: 'primary' },
    processing: { name: '处理中', color: 'primary' },
    in_production: { name: '生产中', color: 'primary' },
    in_procurement: { name: '采购中', color: 'primary' },
    ready_to_ship: { name: '可发货', color: 'warning' },
    shortage: { name: '缺料', color: 'danger' },
    partial_shipped: { name: '部分发货', color: 'warning' },
    shipped: { name: '已发货', color: 'primary' },
    delivered: { name: '已交付', color: 'success' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  equipment_status: {
    normal: { name: '正常', color: 'success' },
    idle: { name: '闲置', color: 'info' },
    maintenance: { name: '维护中', color: 'warning' },
    repair: { name: '故障维修', color: 'danger' },
    scrapped: { name: '已报废', color: 'info' },
    offline: { name: '离线', color: 'info' },
  },
  common_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待处理', color: 'warning' },
    confirmed: { name: '已确认', color: 'primary' },
    processing: { name: '处理中', color: 'primary' },
    in_production: { name: '生产中', color: 'primary' },
    in_procurement: { name: '采购中', color: 'primary' },
    shortage: { name: '缺料', color: 'danger' },
    ready_to_ship: { name: '可发货', color: 'warning' },
    unshipped: { name: '未发货', color: 'info' },
    partial_shipped: { name: '部分发货', color: 'warning' },
    fully_shipped: { name: '已全部发货', color: 'success' },
    shipped: { name: '已发货', color: 'success' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
    reversed: { name: '已冲销', color: 'info' },
    active: { name: '启用', color: 'success' },
    inactive: { name: '禁用', color: 'danger' },
    enabled: { name: '启用', color: 'success' },
    disabled: { name: '禁用', color: 'danger' },
    normal: { name: '正常', color: 'success' },
    void: { name: '已作废', color: 'info' },
    abnormal: { name: '异常', color: 'danger' },
    online: { name: '在线', color: 'success' },
    offline: { name: '离线', color: 'info' },
    valid: { name: '有效', color: 'success' },
    invalid: { name: '无效', color: 'danger' },
    available: { name: '可用', color: 'success' },
    unavailable: { name: '不可用', color: 'warning' },
    locked: { name: '锁定', color: 'warning' },
    unlocked: { name: '解锁', color: 'success' },
  },
  approval_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待审核', color: 'warning' },
    approved: { name: '已审核', color: 'success' },
    rejected: { name: '已驳回', color: 'danger' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  user_status: {
    active: { name: '正常', color: 'success' },
    inactive: { name: '禁用', color: 'danger' },
    disabled: { name: '禁用', color: 'danger' },
    enabled: { name: '启用', color: 'success' },
    pending: { name: '待激活', color: 'warning' },
    locked: { name: '锁定', color: 'warning' },
    online: { name: '在线', color: 'success' },
    offline: { name: '离线', color: 'info' },
  },
  asset_status: {
    in_use: { name: '在用', color: 'success' },
    idle: { name: '闲置', color: 'info' },
    under_repair: { name: '维修', color: 'warning' },
    disposed: { name: '报废', color: 'danger' },
    sold: { name: '已处置', color: 'info' },
  },
  contract_status: {
    draft: { name: '草稿', color: 'info' },
    pending_approval: { name: '待审批', color: 'warning' },
    active: { name: '生效', color: 'success' },
    executing: { name: '执行中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    terminated: { name: '已终止', color: 'danger' },
    expired: { name: '已过期', color: 'info' },
    cancelled: { name: '已取消', color: 'info' },
  },
  contract_type: {
    purchase: { name: '采购合同', color: 'warning' },
    sales: { name: '销售合同', color: 'success' },
    service: { name: '服务合同', color: 'primary' },
    other: { name: '其他合同', color: 'info' },
  },
  packing_status: {
    draft: { name: '草稿', color: 'info' },
    confirmed: { name: '已确认', color: 'warning' },
    packing: { name: '装箱中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  ecn_status: {
    draft: { name: '草稿', color: 'info' },
    pending: { name: '待审核', color: 'warning' },
    pending_approval: { name: '待审批', color: 'warning' },
    reviewing: { name: '审核中', color: 'primary' },
    approved: { name: '已通过', color: 'success' },
    rejected: { name: '已拒绝', color: 'danger' },
    executing: { name: '执行中', color: 'primary' },
    implementing: { name: '实施中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'info' },
  },
  nonconforming_severity: {
    minor: { name: '轻微缺陷', color: 'info' },
    major: { name: '严重缺陷', color: 'warning' },
    critical: { name: '致命缺陷', color: 'danger' },
  },
  nonconforming_status: {
    pending: { name: '待处理', color: 'warning' },
    processing: { name: '处理中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    closed: { name: '已关闭', color: 'info' },
  },
  performance_period_status: {
    draft: { name: '草稿', color: 'info' },
    active: { name: '进行中', color: 'success' },
    in_progress: { name: '进行中', color: 'primary' },
    evaluating: { name: '考评中', color: 'warning' },
    scoring: { name: '评分中', color: 'warning' },
    completed: { name: '已完成', color: 'primary' },
    closed: { name: '已归档', color: 'info' },
    archived: { name: '已归档', color: 'info' },
  },
  performance_eval_status: {
    draft: { name: '草稿', color: 'info' },
    pending_self: { name: '待自评', color: 'warning' },
    self_evaluation: { name: '待自评', color: 'warning' },
    pending_manager: { name: '待主管评', color: 'warning' },
    manager_scoring: { name: '待主管评分', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
  },
  warehouse_type: {
    warehouse: { name: '仓库', color: 'primary' },
    material: { name: '原料仓', color: 'success' },
    wip: { name: '在制品仓', color: 'warning' },
    product: { name: '成品仓', color: 'success' },
    finished_goods: { name: '成品库', color: 'success' },
    component: { name: '零部件库', color: 'primary' },
    defect: { name: '次品库', color: 'danger' },
    quarantine: { name: '隔离仓', color: 'warning' },
    scrap: { name: '报废仓', color: 'danger' },
    production: { name: '生产区', color: 'primary' },
    staging: { name: '暂存区', color: 'info' },
    shipping: { name: '发货区', color: 'primary' },
    receiving: { name: '收货区', color: 'success' },
    quality: { name: '质检区', color: 'warning' },
    return: { name: '退货区', color: 'warning' },
    other: { name: '其他', color: 'info' },
  },
  inventory_status: {
    available: { name: '可用', color: 'success' },
    reserved: { name: '已预留', color: 'warning' },
    locked: { name: '已锁定', color: 'warning' },
    expired: { name: '已过期', color: 'danger' },
    inspection: { name: '待检验', color: 'warning' },
    defective: { name: '不良品', color: 'danger' },
    quarantine: { name: '隔离', color: 'warning' },
    damaged: { name: '损坏', color: 'danger' },
  },
  purchase_return_status: {
    draft: { name: '草稿', color: 'info' },
    confirmed: { name: '已确认', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'danger' },
  },
  requisition_status: {
    draft: { name: '草稿', color: 'info' },
    submitted: { name: '已提交', color: 'warning' },
    approved: { name: '已批准', color: 'success' },
    rejected: { name: '已拒绝', color: 'danger' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'info' },
  },
  sales_exchange_status: {
    pending: { name: '待处理', color: 'warning' },
    processing: { name: '处理中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'info' },
  },
  first_article_result: {
    pending: { name: '待检验', color: 'warning' },
    passed: { name: '合格', color: 'success' },
    failed: { name: '不合格', color: 'danger' },
    conditional: { name: '有条件放行', color: 'warning' },
  },
  budget_status: {
    draft: { name: '草稿', color: 'info' },
    pending_approval: { name: '待审批', color: 'warning' },
    approved: { name: '已审批', color: 'success' },
    executing: { name: '执行中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    closed: { name: '已关闭', color: 'info' },
  },
  replacement_status: {
    pending: { name: '待收货', color: 'warning' },
    partial: { name: '部分收货', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'info' },
  },
  rework_status: {
    pending: { name: '待处理', color: 'warning' },
    in_progress: { name: '进行中', color: 'primary' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'info' },
  },
  scrap_status: {
    pending: { name: '待审批', color: 'warning' },
    approved: { name: '已审批', color: 'success' },
    rejected: { name: '已驳回', color: 'danger' },
    completed: { name: '已完成', color: 'success' },
    cancelled: { name: '已取消', color: 'info' },
  },
  quality_inspection_type: {
    visual: { name: '外观检查', color: 'info' },
    dimension: { name: '尺寸检查', color: 'info' },
    quantity: { name: '数量检查', color: 'info' },
    function: { name: '功能检查', color: 'primary' },
    weight: { name: '重量检查', color: 'info' },
    performance: { name: '性能检查', color: 'primary' },
    safety: { name: '安全检查', color: 'warning' },
    electrical: { name: '电气检查', color: 'warning' },
    other: { name: '其他检查', color: 'info' },
  },
  asset_type: {
    machine: { name: '机器设备', color: 'primary' },
    electronic: { name: '电子设备', color: 'primary' },
    furniture: { name: '办公家具', color: 'info' },
    building: { name: '房屋建筑', color: 'success' },
    vehicle: { name: '车辆', color: 'warning' },
    other: { name: '其他', color: 'info' },
  },
  costing_method: {
    standard: { name: '标准成本法', color: 'primary' },
    actual: { name: '实际成本法', color: 'info' },
    actual_combined: { name: '实际综合成本法', color: 'info' },
    weighted_average: { name: '加权平均法', color: 'primary' },
    fifo: { name: '先进先出法', color: 'success' },
    lifo: { name: '后进先出法', color: 'warning' },
    moving_average: { name: '移动平均法', color: 'primary' },
  },
  finance_transaction_type: {
    income: { name: '收入', color: 'success' },
    expense: { name: '支出', color: 'danger' },
    transfer: { name: '转账', color: 'primary' },
    deposit: { name: '存款', color: 'success' },
    withdrawal: { name: '取款', color: 'warning' },
    interest: { name: '利息', color: 'info' },
    fee: { name: '费用', color: 'warning' },
  },
  priority_level: {
    low: { name: '低', color: 'info' },
    normal: { name: '普通', color: 'primary' },
    high: { name: '高', color: 'warning' },
    urgent: { name: '紧急', color: 'danger' },
    critical: { name: '严重', color: 'danger' },
  },
  tax_invoice_status: {
    uncertified: { name: '未认证', color: 'info' },
    certified: { name: '已认证', color: 'success' },
    deducted: { name: '已抵扣', color: 'warning' },
    void: { name: '已作废', color: 'danger' },
  },
  workflow_status: {
    not_started: { name: '未发起', color: 'info' },
    pending: { name: '待审批', color: 'warning' },
    in_progress: { name: '审批中', color: 'primary' },
    approved: { name: '已通过', color: 'success' },
    rejected: { name: '已驳回', color: 'danger' },
    cancelled: { name: '已取消', color: 'info' },
    withdrawn: { name: '已撤回', color: 'info' },
    skipped: { name: '已跳过', color: 'info' },
    timeout: { name: '已超时', color: 'danger' },
  }
};

const getFallbackMap = (groupCode) => {
  const group = FALLBACK_DICTIONARY[groupCode] || {};
  const map = {};
  for (const [code, item] of Object.entries(group)) {
    map[code] = item.name;
  }
  return map;
};

const getFallbackColors = (groupCode) => {
  const group = FALLBACK_DICTIONARY[groupCode] || {};
  const map = {};
  for (const [code, item] of Object.entries(group)) {
    map[code] = item.color || 'info';
  }
  return map;
};

/**
 * 助手函数：创建一个响应式的字典对象映射，等同于原有的 { key: value } 形式。
 * 默认使用领域基线字典初始化，后端字典就绪后以数据库配置为准。
 */
const createDictionaryGroup = (groupCode) => {
  const state = reactive(getFallbackMap(groupCode));
  watchEffect(() => {
    const nextMap = getFallbackMap(groupCode);
    try {
      const store = useDictionaryStore();
      if (store?.isLoaded && typeof store.getMap === 'function') {
        const remoteMap = store.getMap(groupCode);
        if (Object.keys(remoteMap).length > 0) {
          for (const key in nextMap) delete nextMap[key];
          Object.assign(nextMap, remoteMap);
        }
      }
    } catch {
      // Pinia 尚未挂载时保持基线映射
    }
    for (const key in state) delete state[key];
    Object.assign(state, nextMap);
  });
  return state;
};

/**
 * 助手函数：创建对应的颜色映射表
 */
const createDictionaryColors = (groupCode) => {
  const state = reactive(getFallbackColors(groupCode));
  watchEffect(() => {
    const nextColors = getFallbackColors(groupCode);
    try {
      const store = useDictionaryStore();
      if (store?.isLoaded && store.groups?.[groupCode]?.length > 0) {
        for (const key in nextColors) delete nextColors[key];
        store.groups[groupCode].forEach(t => {
          nextColors[t.code] = t.tagType || t.tag_type || 'info';
        });
      }
    } catch {
      // Pinia 尚未挂载时保持基线颜色映射
    }
    for (const key in state) delete state[key];
    Object.assign(state, nextColors);
  });
  return state;
};

// =======================
// 动态字典实例导出
// =======================
export const WAREHOUSE_TYPES = createDictionaryGroup('warehouse_type');
export const WAREHOUSE_COLORS = createDictionaryColors('warehouse_type');
export const INVENTORY_TRANSACTION_TYPES = createDictionaryGroup('inventory_transaction');
export const INVENTORY_TRANSACTION_COLORS = createDictionaryColors('inventory_transaction');
export const INVENTORY_STATUS = createDictionaryGroup('inventory_status');
export const INVENTORY_STATUS_COLORS = createDictionaryColors('inventory_status');
export const INVENTORY_CHECK_STATUS = createDictionaryGroup('inventory_check_status');
export const INVENTORY_CHECK_STATUS_COLORS = createDictionaryColors('inventory_check_status');
export const INBOUND_OUTBOUND_STATUS = createDictionaryGroup('inbound_outbound_status');
export const INBOUND_OUTBOUND_STATUS_COLORS = createDictionaryColors('inbound_outbound_status');
export const TRANSFER_STATUS = createDictionaryGroup('transfer_status');
export const TRANSFER_STATUS_COLORS = createDictionaryColors('transfer_status');
export const ORDER_STATUS = createDictionaryGroup('order_status');
export const ORDER_STATUS_COLORS = createDictionaryColors('order_status');
export const PURCHASE_STATUS = createDictionaryGroup('purchase_status');
export const PURCHASE_STATUS_COLORS = createDictionaryColors('purchase_status');
export const PURCHASE_RECEIPT_STATUS = createDictionaryGroup('purchase_receipt_status');
export const PURCHASE_RECEIPT_STATUS_COLORS = createDictionaryColors('purchase_receipt_status');
export const PURCHASE_RETURN_STATUS = createDictionaryGroup('purchase_return_status');
export const PURCHASE_RETURN_STATUS_COLORS = createDictionaryColors('purchase_return_status');
export const SALES_STATUS = createDictionaryGroup('sales_status');
export const SALES_STATUS_COLORS = createDictionaryColors('sales_status');
export const SALES_QUOTATION_STATUS = createDictionaryGroup('sales_quotation_status');
export const SALES_QUOTATION_STATUS_COLORS = createDictionaryColors('sales_quotation_status');
export const OUTSOURCED_STATUS = createDictionaryGroup('outsourced_status');
export const OUTSOURCED_STATUS_COLORS = createDictionaryColors('outsourced_status');
export const QUALITY_STATUS = createDictionaryGroup('quality_status');
export const QUALITY_STATUS_COLORS = createDictionaryColors('quality_status');
export const QUALITY_INSPECTION_TYPES = createDictionaryGroup('quality_inspection_type');
export const FIRST_ARTICLE_RESULT = createDictionaryGroup('first_article_result');
export const FIRST_ARTICLE_RESULT_COLORS = createDictionaryColors('first_article_result');
export const BUDGET_STATUS = createDictionaryGroup('budget_status');
export const BUDGET_STATUS_COLORS = createDictionaryColors('budget_status');
export const PRODUCTION_STATUS = createDictionaryGroup('production_status');
export const PRODUCTION_STATUS_COLORS = createDictionaryColors('production_status');
export const EQUIPMENT_STATUS = createDictionaryGroup('equipment_status');
export const EQUIPMENT_STATUS_COLORS = createDictionaryColors('equipment_status');
export const COMMON_STATUS = createDictionaryGroup('common_status');
export const COMMON_STATUS_COLORS = createDictionaryColors('common_status');
export const FINANCE_TRANSACTION_TYPES = createDictionaryGroup('finance_transaction_type');
export const FINANCE_TRANSACTION_COLORS = createDictionaryColors('finance_transaction_type');
export const COSTING_METHOD = createDictionaryGroup('costing_method');
export const GL_TRANSACTION_TYPES = createDictionaryGroup('gl_transaction_type');
export const GL_TRANSACTION_COLORS = createDictionaryColors('gl_transaction_type');
export const PRIORITY_LEVELS = createDictionaryGroup('priority_level');
export const PRIORITY_COLORS = createDictionaryColors('priority_level');
export const APPROVAL_STATUS = createDictionaryGroup('approval_status');
export const APPROVAL_STATUS_COLORS = createDictionaryColors('approval_status');
export const USER_STATUS = createDictionaryGroup('user_status');
export const USER_STATUS_COLORS = createDictionaryColors('user_status');
export const ASSET_STATUS = createDictionaryGroup('asset_status');
export const ASSET_STATUS_COLORS = createDictionaryColors('asset_status');
export const ASSET_TYPES = createDictionaryGroup('asset_type');
export const ASSET_TYPE_COLORS = createDictionaryColors('asset_type');
export const CONTRACT_STATUS = createDictionaryGroup('contract_status');
export const CONTRACT_STATUS_COLORS = createDictionaryColors('contract_status');
export const CONTRACT_TYPES = createDictionaryGroup('contract_type');
export const CONTRACT_TYPE_COLORS = createDictionaryColors('contract_type');
export const PACKING_STATUS = createDictionaryGroup('packing_status');
export const PACKING_STATUS_COLORS = createDictionaryColors('packing_status');
export const ECN_STATUS = createDictionaryGroup('ecn_status');
export const ECN_STATUS_COLORS = createDictionaryColors('ecn_status');
export const NONCONFORMING_SEVERITY = createDictionaryGroup('nonconforming_severity');
export const NONCONFORMING_SEVERITY_COLORS = createDictionaryColors('nonconforming_severity');
export const NONCONFORMING_STATUS = createDictionaryGroup('nonconforming_status');
export const NONCONFORMING_STATUS_COLORS = createDictionaryColors('nonconforming_status');
export const PERFORMANCE_PERIOD_STATUS = createDictionaryGroup('performance_period_status');
export const PERFORMANCE_PERIOD_STATUS_COLORS = createDictionaryColors('performance_period_status');
export const PERFORMANCE_EVAL_STATUS = createDictionaryGroup('performance_eval_status');
export const PERFORMANCE_EVAL_STATUS_COLORS = createDictionaryColors('performance_eval_status');
const createStatusKeyMap = (codes) => Object.freeze(
  Object.fromEntries(codes.map((code) => [
    code.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
    code,
  ]))
);
export const PRODUCTION_STATUS_KEYS = createStatusKeyMap(Object.keys(FALLBACK_DICTIONARY.production_status));

const createOptions = (groupCode, filterKeys = null) => {
  const state = reactive([]);
  watchEffect(() => {
    try {
      const store = useDictionaryStore();
      state.splice(0, state.length); // clear array
      let opts = store.isLoaded ? store.getOptions(groupCode) : [];
      if (opts.length === 0) {
        opts = Object.entries(FALLBACK_DICTIONARY[groupCode] || {}).map(([value, item]) => ({
          value,
          label: item.name,
        }));
      }
      if (filterKeys) {
        opts = opts.filter(opt => filterKeys.includes(opt.value));
      }
      state.push(...opts);
    } catch {}
  });
  return state;
};

export const INVENTORY_CHECK_STATUS_OPTIONS = createOptions('inventory_check_status');
export const PURCHASE_STATUS_OPTIONS = createOptions('purchase_status', ['draft', 'pending', 'approved', 'confirmed', 'received', 'inspecting', 'inspected', 'warehousing', 'partial_received', 'completed', 'cancelled']);
export const DEFAULT_PURCHASE_DELIVERY_DAYS = 21;
export const DEFAULT_PURCHASE_VAT_RATE = 0.13;
export const PURCHASE_STATUS_TRANSITIONS = {
  draft: ['pending', 'cancelled'],
  pending: [],
  confirmed: ['received', 'partial_received', 'cancelled'],
  approved: ['received', 'partial_received', 'cancelled'],
  received: ['inspecting', 'cancelled'],
  inspecting: ['inspected', 'cancelled'],
  inspected: ['warehousing', 'cancelled'],
  warehousing: ['completed', 'cancelled'],
  partial_received: ['received', 'cancelled'],
  completed: [],
  cancelled: []
};
export const PURCHASE_STATUS_ACTION_TEXT = {
  draft: '\u9a73\u56de',
  pending: '\u63d0\u4ea4\u5ba1\u6279',
  confirmed: '\u6279\u51c6',
  approved: '\u6279\u51c6',
  received: '\u786e\u8ba4\u5230\u8d27',
  inspecting: '\u8bbe\u4e3a\u68c0\u9a8c\u4e2d',
  inspected: '\u8bbe\u4e3a\u68c0\u9a8c\u5b8c\u6210',
  warehousing: '\u8bbe\u4e3a\u5165\u5e93\u4e2d',
  completed: '\u5b8c\u6210',
  cancelled: '\u53d6\u6d88'
};
export const OUTSOURCED_STATUS_OPTIONS = createOptions('outsourced_status');
export const PURCHASE_RECEIPT_STATUS_OPTIONS = createOptions('purchase_receipt_status');
export const PURCHASE_RETURN_STATUS_OPTIONS = createOptions('purchase_return_status');
export const FIRST_ARTICLE_RESULT_OPTIONS = createOptions('first_article_result');
export const BUDGET_STATUS_OPTIONS = createOptions('budget_status');
export const SALES_STATUS_OPTIONS = createOptions('sales_status');
export const SALES_RETURN_STATUS_OPTIONS = createOptions('sales_return_status');
export const SALES_EXCHANGE_STATUS_OPTIONS = createOptions('sales_exchange_status');
export const SALES_QUOTATION_STATUS_OPTIONS = createOptions('sales_quotation_status');
export const PACKING_STATUS_OPTIONS = createOptions('packing_status');
export const CONTRACT_STATUS_OPTIONS = createOptions('contract_status');
export const CONTRACT_TYPE_OPTIONS = createOptions('contract_type');
export const ECN_STATUS_OPTIONS = createOptions('ecn_status');
export const NONCONFORMING_SEVERITY_OPTIONS = createOptions('nonconforming_severity');
export const NONCONFORMING_STATUS_OPTIONS = createOptions('nonconforming_status');
export const PERFORMANCE_PERIOD_STATUS_OPTIONS = createOptions('performance_period_status');
export const PERFORMANCE_EVAL_STATUS_OPTIONS = createOptions('performance_eval_status');
export const toStatusOptions = (mapObj) => Object.entries(mapObj).map(([value, label]) => ({value, label}));

// =======================
// 静态保留业务配置
// =======================
export const VALIDATION_RULES = {
  STOCK_QUANTITY: { min: 0, max: 999999999, precision: 3 },
  AMOUNT: { min: 0, max: 999999999.99, precision: 2 },
  CODE_LENGTH: { min: 1, max: 50 },
  NAME_LENGTH: { min: 1, max: 100 },
  REMARK_LENGTH: { min: 0, max: 500 }
};

export const BUSINESS_RULES = {};

export const INVENTORY_TRANSACTION_GROUPS = {
  INCREASE: ['inbound', 'in', 'purchase_inbound', 'production_inbound', 'outsourced_inbound', 'sales_return', 'sales_exchange_return', 'transfer_in', 'adjustment_in', 'initial_import', 'correction', 'outbound_cancel', 'transfer_cancel_out'],
  DECREASE: ['outbound', 'out', 'production_outbound', 'outsourced_outbound', 'sale', 'sales_outbound', 'sales_exchange_out', 'transfer_out', 'adjustment_out', 'purchase_return', 'inbound_cancel', 'transfer_cancel_in'],
  TRANSFER: ['transfer', 'transfer_in', 'transfer_out', 'transfer_cancel_in', 'transfer_cancel_out']
};

export const FIRST_ARTICLE_CONFIG = {
  DEFAULT_QTY: 5,
  DEFAULT_FULL_INSPECTION_THRESHOLD: 5,
  DEFAULT_UNIT: '个',
  DEFAULT_INSPECTION_ITEMS: [ { item_name: '外观检查', standard_value: '无缺陷', type: 'visual' } ]
};

export const PRODUCTION_FLOW_STEPS = [
  { status: 'draft', name: '未开始' },
  { status: 'allocated', name: '分配中' },
  { status: 'material_issuing', name: '发料中' },
  { status: 'preparing', name: '配料中' },
  { status: 'material_issued', name: '已发料' },
  { status: 'in_progress', name: '生产中' },
  { status: 'inspection', name: '待检验' },
  { status: 'warehousing', name: '入库中' },
  { status: 'completed', name: '已完成' }
];

export const PRODUCTION_PLAN_PUSHABLE_STATUSES = Object.freeze([
  PRODUCTION_STATUS_KEYS.DRAFT,
  PRODUCTION_STATUS_KEYS.ALLOCATED,
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUING,
  PRODUCTION_STATUS_KEYS.PREPARING,
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUED,
  PRODUCTION_STATUS_KEYS.IN_PROGRESS,
]);
export const PRODUCTION_PLAN_CANCELABLE_STATUSES = Object.freeze([
  PRODUCTION_STATUS_KEYS.DRAFT,
  PRODUCTION_STATUS_KEYS.ALLOCATED,
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUING,
  PRODUCTION_STATUS_KEYS.PREPARING,
  PRODUCTION_STATUS_KEYS.MATERIAL_ISSUED,
  PRODUCTION_STATUS_KEYS.IN_PROGRESS,
  PRODUCTION_STATUS_KEYS.PAUSED,
  PRODUCTION_STATUS_KEYS.INSPECTION,
]);
export const PRODUCTION_PLAN_STATUS_OPTIONS = Object.freeze([
  ...PRODUCTION_FLOW_STEPS.map(({ status, name }) => ({ value: status, label: name })),
  {
    value: PRODUCTION_STATUS_KEYS.CANCELLED,
    label: FALLBACK_DICTIONARY.production_status[PRODUCTION_STATUS_KEYS.CANCELLED]?.name || PRODUCTION_STATUS_KEYS.CANCELLED,
  },
]);

export const isIncreaseTransaction = (type) => INVENTORY_TRANSACTION_GROUPS.INCREASE.includes(type);
export const isDecreaseTransaction = (type) => INVENTORY_TRANSACTION_GROUPS.DECREASE.includes(type);
export const isTransferTransaction = (type) => INVENTORY_TRANSACTION_GROUPS.TRANSFER.includes(type);

export const BUSINESS_TYPE_CATEGORIES = { 'in': '入库', 'out': '出库', 'transfer': '调拨', 'adjust': '调整', 'status': '状态' };
export const BUSINESS_TYPE_CATEGORY_OPTIONS = [
  { label: '入库', value: 'in' },
  { label: '出库', value: 'out' },
  { label: '调拨', value: 'transfer' },
  { label: '调整', value: 'adjust' },
  { label: '状态', value: 'status' }
];
export const BUSINESS_TYPE_CATEGORY_COLORS = { 'in': 'success', 'out': 'warning', 'transfer': 'primary', 'adjust': 'info', 'status': 'primary' };
export const getBusinessTypeCategoryName = (category) => BUSINESS_TYPE_CATEGORIES[category] || category;
export const getBusinessTypeCategoryColor = (category) => BUSINESS_TYPE_CATEGORY_COLORS[category] || 'info';

// =======================
// 统一字典读取实现（优先读取已加载后端业务字典，离线时回退同构领域基线，绝不伪造英文首字母大写）
// =======================
const getText = (group, code) => {
  if (code === null || code === undefined || code === '') return '';
  const rawCode = String(code).trim();
  if (!rawCode) return '';
  const normalizedCode = rawCode.toLowerCase();
  try {
    const storeObj = useDictionaryStore();
    const groups = storeObj?.groups || {};
    const groupData = groups[group] || [];

    const item = groupData.find(i =>
      i.code === rawCode ||
      String(i.code || '').toLowerCase() === normalizedCode ||
      i.name === rawCode
    );

    if (item) {
      return item.name;
    }

    const fallbackGroup = FALLBACK_DICTIONARY[group];
    if (fallbackGroup) {
      const fallbackItem = fallbackGroup[rawCode] || fallbackGroup[normalizedCode] ||
        Object.values(fallbackGroup).find(v => v.name === rawCode);
      if (fallbackItem) {
        return fallbackItem.name;
      }
    }

    return rawCode;
  } catch {
    const fallbackGroup = FALLBACK_DICTIONARY[group];
    const fallbackItem = fallbackGroup?.[rawCode] || fallbackGroup?.[normalizedCode];
    return fallbackItem ? fallbackItem.name : rawCode;
  }
};

const getColor = (group, code) => {
  if (!code) return 'info';
  const rawCode = String(code).trim();
  const normalizedCode = rawCode.toLowerCase();

  // 1. 全局标准且强制一致的主题语义色彩映射字典（适用于传中文字符串、未匹配字典或新加状态）
  const semanticColors = {
    // 成功/完成类 (绿色)
    'completed': 'success', '已完成': 'success',
    'approved': 'success', '已审核': 'success', '审核通过': 'success', '已审批': 'success', '审批通过': 'success',
    'active': 'success', '启用': 'success', '正常': 'success',
    'inspected': 'success', '合格': 'success', '已检验': 'success',

    // 进行中/核心动作 (品牌色/蓝色)
    'in_progress': 'primary', '处理中': 'primary', '生产中': 'primary',
    'warehousing': 'primary', '入库中': 'primary', '入库': 'primary',
    'material_issued': 'primary', '已发料': 'primary', '发料': 'primary',
    'processing': 'primary', '执行中': 'primary', '出库': 'primary',

    // 警告/待处理动作 (橙/黄色)
    'pending': 'warning', '待审核': 'warning', '待审批': 'warning', '待处理': 'warning', '未开始': 'warning',
    'inspecting': 'warning', '待检验': 'warning', '检验中': 'warning',
    'material_issuing': 'warning', '发料中': 'warning', '配料中': 'warning',
    'paused': 'warning', '已暂停': 'warning', '暂停': 'warning',

    // 危险/失败操作 (红色)
    'cancelled': 'danger', '已取消': 'danger', '取消': 'danger',
    'rejected': 'danger', '已拒绝': 'danger', '已驳回': 'danger', '拒绝': 'danger',
    'failed': 'danger', '失败': 'danger', '不合格': 'danger',
    'disabled': 'danger', '禁用': 'danger', '停用': 'danger'
  };

  try {
    // 2. 尝试从 Pinia 后端字典获取颜色
    const storeObj = useDictionaryStore();

    const groups = storeObj?.groups || {};
    const groupData = groups[group] || [];

    // 优先读取后端业务类型配置（API 出参通常已转换为 camelCase）。
    const item = groupData.find(i =>
      i.code === code ||
      String(i.code || '').toLowerCase() === normalizedCode ||
      i.name === code
    );
    const configuredColor = item?.tagType || item?.tag_type;
    if (configuredColor) {
      return configuredColor;
    }

    // 3. Fallback 到硬编码配置
    const fallbackItem = FALLBACK_DICTIONARY[group]?.[code] || FALLBACK_DICTIONARY[group]?.[normalizedCode];
    if (fallbackItem) {
      return fallbackItem.color || 'info';
    }
  } catch {}

  // 4. 终极智能语义匹配，保证全系统所有“已完成”等无论出于哪个界面的哪个模块，必定为统一样式
   const lowerCode = normalizedCode;
  if (semanticColors[lowerCode]) {
    return semanticColors[lowerCode];
  }

  // 5. 无法识别则返回 info（灰色）
  return 'info';
};
export const getWarehouseTypeText = (code) => getText('warehouse_type', code);
export const getWarehouseTypeColor = (code) => getColor('warehouse_type', code);
export const getInventoryTransactionTypeText = (code) => getText('inventory_transaction', code);
export const getInventoryTransactionTypeColor = (code) => getColor('inventory_transaction', code);
const INVENTORY_INBOUND_TYPE_ALIASES = Object.freeze({
    inventory_inbound: 'inbound',
    inventory_outbound: 'outbound',
  other: 'inbound',
  purchase: 'purchase_inbound',
  production: 'production_inbound',
  outsourced: 'outsourced_inbound',
});
export const normalizeInventoryInboundType = (code) =>
  INVENTORY_INBOUND_TYPE_ALIASES[String(code || '').trim().toLowerCase()] || code;
export const getInventoryInboundTypeText = (code) =>
  getInventoryTransactionTypeText(normalizeInventoryInboundType(code));
export const getInventoryInboundTypeColor = (code) =>
  getInventoryTransactionTypeColor(normalizeInventoryInboundType(code));
export const getInventoryStatusText = (code) => getText('inventory_status', code);
export const getInventoryStatusColor = (code) => getColor('inventory_status', code);
export const getInventoryCheckStatusText = (code) => getText('inventory_check_status', code);
export const getInventoryCheckStatusColor = (code) => getColor('inventory_check_status', code);
export const getInboundOutboundStatusText = (code) => getText('inbound_outbound_status', code);
export const getInboundOutboundStatusColor = (code) => getColor('inbound_outbound_status', code);
export const getTransferStatusText = (code) => getText('transfer_status', code);
export const getTransferStatusColor = (code) => getColor('transfer_status', code);
export const getOrderStatusText = (code) => getText('order_status', code);
export const getOrderStatusColor = (code) => getColor('order_status', code);
export const getPurchaseStatusText = (code) => getText('purchase_status', code);
export const getPurchaseStatusColor = (code) => getColor('purchase_status', code);
export const getPurchaseStatusLabel = getPurchaseStatusText;
export const getPurchaseReceiptStatusText = (code) => getText('purchase_receipt_status', code);
export const getPurchaseReceiptStatusColor = (code) => getColor('purchase_receipt_status', code);
export const getPurchaseReturnStatusText = (code) => getText('purchase_return_status', code);
export const getPurchaseReturnStatusColor = (code) => getColor('purchase_return_status', code);
export const getSalesStatusText = (code) => getText('sales_status', code);
export const getSalesStatusColor = (code) => getColor('sales_status', code);
export const getSalesReturnStatusText = (code) => getText('sales_return_status', code);
export const getSalesReturnStatusColor = (code) => getColor('sales_return_status', code);
export const getSalesQuotationStatusText = (code) => getText('sales_quotation_status', code);
export const getSalesQuotationStatusColor = (code) => getColor('sales_quotation_status', code);
export const getOutsourcedStatusText = (code) => getText('outsourced_status', code);
export const getOutsourcedStatusColor = (code) => getColor('outsourced_status', code);
export const getQualityStatusText = (code) => getText('quality_status', code);
export const getQualityStatusColor = (code) => getColor('quality_status', code);
export const getQualityInspectionTypeText = (code) => getText('quality_inspection_type', code);
export const getFirstArticleResultText = (code) => getText('first_article_result', code);
export const getFirstArticleResultColor = (code) => getColor('first_article_result', code);
const BUDGET_STATUS_ALIASES = {
  '\u8349\u7a3f': 'draft',
  '\u5f85\u5ba1\u6279': 'pending_approval',
  '\u5df2\u5ba1\u6279': 'approved',
  '\u6267\u884c\u4e2d': 'executing',
  '\u5df2\u5b8c\u6210': 'completed',
  '\u5df2\u5173\u95ed': 'closed',
};
export const normalizeBudgetStatusCode = (code) => BUDGET_STATUS_ALIASES[code] || code;
export const getBudgetStatusText = (code) => getText('budget_status', normalizeBudgetStatusCode(code));
export const getBudgetStatusColor = (code) => getColor('budget_status', normalizeBudgetStatusCode(code));
export const getProductionStatusText = (code) => getText('production_status', code);
export const getProductionStatusColor = (code) => getColor('production_status', code);
export const getEquipmentStatusText = (code) => getText('equipment_status', code);
export const getEquipmentStatusColor = (code) => getColor('equipment_status', code);
export const getCommonStatusText = (code) => getText('common_status', code);
export const getCommonStatusColor = (code) => getColor('common_status', code);
export const getCostingMethodText = (code) => getText('costing_method', code);
export const getGLTransactionTypeText = (code) => getText('gl_transaction_type', code);
export const getGLTransactionTypeColor = (code) => getColor('gl_transaction_type', code);
export const getApprovalStatusText = (code) => getText('approval_status', code);
export const getApprovalStatusColor = (code) => getColor('approval_status', code);
export const getUserStatusText = (code) => getText('user_status', code);
export const getUserStatusColor = (code) => getColor('user_status', code);
export const getAssetStatusText = (code) => getText('asset_status', code);
export const getAssetStatusColor = (code) => getColor('asset_status', code);
export const getAssetTypeText = (code) => getText('asset_type', code);
export const getContractStatusText = (code) => getText('contract_status', code);
export const getContractStatusColor = (code) => getColor('contract_status', code);
export const getContractTypeText = (code) => getText('contract_type', code);
export const getContractTypeColor = (code) => getColor('contract_type', code);
export const getPackingStatusText = (code) => getText('packing_status', code);
export const getPackingStatusColor = (code) => getColor('packing_status', code);
export const getEcnStatusText = (code) => getText('ecn_status', code);
export const getEcnStatusColor = (code) => getColor('ecn_status', code);
export const getNonconformingSeverityText = (code) => getText('nonconforming_severity', code);
export const getNonconformingSeverityColor = (code) => getColor('nonconforming_severity', code);
export const getNonconformingStatusText = (code) => getText('nonconforming_status', code);
export const getNonconformingStatusColor = (code) => getColor('nonconforming_status', code);
export const getPerformancePeriodStatusText = (code) => getText('performance_period_status', code);
export const getPerformancePeriodStatusColor = (code) => getColor('performance_period_status', code);
export const getPerformanceEvalStatusText = (code) => getText('performance_eval_status', code);
export const getPerformanceEvalStatusColor = (code) => getColor('performance_eval_status', code);
export const getReplacementStatusText = (code) => getText('replacement_status', code);
export const getReplacementStatusColor = (code) => getColor('replacement_status', code);
export const getReworkStatusText = (code) => getText('rework_status', code);
export const getReworkStatusColor = (code) => getColor('rework_status', code);
export const getScrapStatusText = (code) => getText('scrap_status', code);
export const getScrapStatusColor = (code) => getColor('scrap_status', code);
export const getRequisitionStatusText = (code) => getText('requisition_status', code);
export const getRequisitionStatusColor = (code) => getColor('requisition_status', code);
export const getSalesExchangeStatusText = (code) => getText('sales_exchange_status', code);
export const getSalesExchangeStatusColor = (code) => getColor('sales_exchange_status', code);
export const getWorkflowStatusText = (code) => getText('workflow_status', code);
export const getWorkflowStatusColor = (code) => getColor('workflow_status', code);

const TAX_INVOICE_STATUS_ALIASES = Object.freeze({
  '未认证': 'uncertified',
  '已认证': 'certified',
  '已抵扣': 'deducted',
  '已作废': 'void',
});
export const normalizeTaxInvoiceStatusCode = (code) => TAX_INVOICE_STATUS_ALIASES[code] || code;
export const getTaxInvoiceStatusText = (code) => getText('tax_invoice_status', normalizeTaxInvoiceStatusCode(code));
export const getTaxInvoiceStatusColor = (code) => getColor('tax_invoice_status', normalizeTaxInvoiceStatusCode(code));

const FINANCE_INVOICE_STATUS_MAP = Object.freeze({
  draft: { ap: '草稿', ar: '草稿', color: 'info' },
  '草稿': { ap: '草稿', ar: '草稿', color: 'info' },
  confirmed: { ap: '已确认', ar: '已确认', color: 'primary' },
  '已确认': { ap: '已确认', ar: '已确认', color: 'primary' },
  partial_paid: { ap: '部分付款', ar: '部分收款', color: 'warning' },
  partial: { ap: '部分付款', ar: '部分收款', color: 'warning' },
  '部分付款': { ap: '部分付款', ar: '部分收款', color: 'warning' },
  '部分收款': { ap: '部分付款', ar: '部分收款', color: 'warning' },
  paid: { ap: '已付款', ar: '已收款', color: 'success' },
  '已付款': { ap: '已付款', ar: '已收款', color: 'success' },
  '已收款': { ap: '已付款', ar: '已收款', color: 'success' },
  overdue: { ap: '已逾期', ar: '已逾期', color: 'danger' },
  '已逾期': { ap: '已逾期', ar: '已逾期', color: 'danger' },
  cancelled: { ap: '已取消', ar: '已取消', color: 'info' },
  '已取消': { ap: '已取消', ar: '已取消', color: 'info' },
  void: { ap: '已作废', ar: '已作废', color: 'danger' },
  '已作废': { ap: '已作废', ar: '已作废', color: 'danger' },
});
export const getFinanceInvoiceStatusText = (status, side = 'ap') => {
  if (!status) return '';
  const raw = String(status).trim();
  const entry = FINANCE_INVOICE_STATUS_MAP[raw] || FINANCE_INVOICE_STATUS_MAP[raw.toLowerCase()];
  if (!entry) return raw;
  return side === 'ar' ? entry.ar : entry.ap;
};
export const getFinanceInvoiceStatusColor = (status) => {
  if (!status) return 'info';
  const raw = String(status).trim();
  const entry = FINANCE_INVOICE_STATUS_MAP[raw] || FINANCE_INVOICE_STATUS_MAP[raw.toLowerCase()];
  return entry?.color || getColor('common_status', raw);
};

// 额外补充特定 API
export const isValidStatusTransition = (currentStatus, newStatus, transitions = PURCHASE_STATUS_TRANSITIONS) => {
  const allowedTransitions = transitions[currentStatus];
  return Array.isArray(allowedTransitions) && allowedTransitions.includes(newStatus);
};
export const generateStatusCaseSQL = () => '';

// ========== 默认导出 ==========
export default {
  WAREHOUSE_TYPES,
  WAREHOUSE_COLORS,
  getWarehouseTypeText,
  getWarehouseTypeColor,
  INVENTORY_TRANSACTION_TYPES,
  INVENTORY_TRANSACTION_COLORS,
  getInventoryTransactionTypeText,
  getInventoryTransactionTypeColor,
  INVENTORY_STATUS,
  INVENTORY_STATUS_COLORS,
  getInventoryStatusText,
  getInventoryStatusColor,
  getInventoryCheckStatusText,
  getInventoryCheckStatusColor,
  INVENTORY_CHECK_STATUS,
  INVENTORY_CHECK_STATUS_COLORS,
  INBOUND_OUTBOUND_STATUS,
  INBOUND_OUTBOUND_STATUS_COLORS,
  getInboundOutboundStatusText,
  getInboundOutboundStatusColor,
  TRANSFER_STATUS,
  TRANSFER_STATUS_COLORS,
  getTransferStatusText,
  getTransferStatusColor,
  ORDER_STATUS,
  ORDER_STATUS_COLORS,
  getOrderStatusText,
  getOrderStatusColor,
  PURCHASE_STATUS,
  PURCHASE_STATUS_COLORS,
  PURCHASE_STATUS_ACTION_TEXT,
  PURCHASE_STATUS_TRANSITIONS,
  PURCHASE_STATUS_OPTIONS,
  DEFAULT_PURCHASE_DELIVERY_DAYS,
  DEFAULT_PURCHASE_VAT_RATE,
  getPurchaseStatusText,
  getPurchaseStatusColor,
  getPurchaseStatusLabel,
  PURCHASE_RECEIPT_STATUS,
  PURCHASE_RECEIPT_STATUS_COLORS,
  getPurchaseReceiptStatusText,
  getPurchaseReceiptStatusColor,
  PURCHASE_RETURN_STATUS,
  PURCHASE_RETURN_STATUS_COLORS,
  getPurchaseReturnStatusText,
  getPurchaseReturnStatusColor,
  SALES_STATUS,
  SALES_STATUS_COLORS,
  getSalesStatusText,
  getSalesStatusColor,
  SALES_QUOTATION_STATUS,
  SALES_QUOTATION_STATUS_COLORS,
  getSalesQuotationStatusText,
  getSalesQuotationStatusColor,
  OUTSOURCED_STATUS,
  OUTSOURCED_STATUS_COLORS,
  getOutsourcedStatusText,
  getOutsourcedStatusColor,
  QUALITY_STATUS,
  QUALITY_STATUS_COLORS,
  getQualityStatusText,
  getQualityStatusColor,
  QUALITY_INSPECTION_TYPES,
  getQualityInspectionTypeText,
  FIRST_ARTICLE_RESULT,
  FIRST_ARTICLE_RESULT_COLORS,
  FIRST_ARTICLE_RESULT_OPTIONS,
  getFirstArticleResultText,
  getFirstArticleResultColor,
  BUDGET_STATUS,
  BUDGET_STATUS_COLORS,
  BUDGET_STATUS_OPTIONS,
  normalizeBudgetStatusCode,
  getBudgetStatusText,
  getBudgetStatusColor,
  PRODUCTION_STATUS,
  PRODUCTION_STATUS_COLORS,
  PRODUCTION_STATUS_KEYS,
  PRODUCTION_PLAN_PUSHABLE_STATUSES,
  PRODUCTION_PLAN_CANCELABLE_STATUSES,
  PRODUCTION_PLAN_STATUS_OPTIONS,
  getProductionStatusText,
  getProductionStatusColor,
  EQUIPMENT_STATUS,
  EQUIPMENT_STATUS_COLORS,
  getEquipmentStatusText,
  getEquipmentStatusColor,
  COMMON_STATUS,
  COMMON_STATUS_COLORS,
  getCommonStatusText,
  getCommonStatusColor,
  FINANCE_TRANSACTION_TYPES,
  FINANCE_TRANSACTION_COLORS,
  COSTING_METHOD,
  getCostingMethodText,
  GL_TRANSACTION_TYPES,
  GL_TRANSACTION_COLORS,
  getGLTransactionTypeText,
  getGLTransactionTypeColor,
  PRIORITY_LEVELS,
  PRIORITY_COLORS,
  APPROVAL_STATUS,
  APPROVAL_STATUS_COLORS,
  getApprovalStatusText,
  getApprovalStatusColor,
  USER_STATUS,
  USER_STATUS_COLORS,
  getUserStatusText,
  getUserStatusColor,
  ASSET_STATUS,
  ASSET_STATUS_COLORS,
  getAssetStatusText,
  getAssetStatusColor,
  ASSET_TYPES,
  getAssetTypeText,
  CONTRACT_STATUS,
  CONTRACT_STATUS_COLORS,
  CONTRACT_STATUS_OPTIONS,
  getContractStatusText,
  getContractStatusColor,
  CONTRACT_TYPES,
  CONTRACT_TYPE_COLORS,
  CONTRACT_TYPE_OPTIONS,
  getContractTypeText,
  getContractTypeColor,
  PACKING_STATUS,
  PACKING_STATUS_COLORS,
  PACKING_STATUS_OPTIONS,
  getPackingStatusText,
  getPackingStatusColor,
  ECN_STATUS,
  ECN_STATUS_COLORS,
  ECN_STATUS_OPTIONS,
  getEcnStatusText,
  getEcnStatusColor,
  NONCONFORMING_SEVERITY,
  NONCONFORMING_SEVERITY_COLORS,
  NONCONFORMING_SEVERITY_OPTIONS,
  getNonconformingSeverityText,
  getNonconformingSeverityColor,
  NONCONFORMING_STATUS,
  NONCONFORMING_STATUS_COLORS,
  NONCONFORMING_STATUS_OPTIONS,
  getNonconformingStatusText,
  getNonconformingStatusColor,
  PERFORMANCE_PERIOD_STATUS,
  PERFORMANCE_PERIOD_STATUS_COLORS,
  PERFORMANCE_PERIOD_STATUS_OPTIONS,
  getPerformancePeriodStatusText,
  getPerformancePeriodStatusColor,
  PERFORMANCE_EVAL_STATUS,
  PERFORMANCE_EVAL_STATUS_COLORS,
  PERFORMANCE_EVAL_STATUS_OPTIONS,
  getPerformanceEvalStatusText,
  getPerformanceEvalStatusColor,
  getReplacementStatusText,
  getReplacementStatusColor,
  getReworkStatusText,
  getReworkStatusColor,
  getScrapStatusText,
  getScrapStatusColor,

  INVENTORY_CHECK_STATUS_OPTIONS,
  VALIDATION_RULES, BUSINESS_RULES, INVENTORY_TRANSACTION_GROUPS,
  isIncreaseTransaction, isDecreaseTransaction, isTransferTransaction, isValidStatusTransition, generateStatusCaseSQL
};
