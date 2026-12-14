/**
 * purchaseConstants.js
 * @description 采购模块常量定义 (后端)
 * @date 2025-11-12
 */

/**
 * 采购订单状态枚举
 */
const PURCHASE_STATUS = {
  DRAFT: 'draft', // 草稿
  PENDING: 'pending', // 待审批
  CONFIRMED: 'confirmed', // 已确认（历史状态/非工作流确认）
  APPROVED: 'approved', // 已批准（工作流审批通过）
  RECEIVED: 'received', // 已收货
  INSPECTING: 'inspecting', // 检验中
  INSPECTED: 'inspected', // 检验完成
  WAREHOUSING: 'warehousing', // 入库中
  PARTIAL_RECEIVED: 'partial_received', // 部分收货
  COMPLETED: 'completed', // 已完成
  CANCELLED: 'cancelled', // 已取消
};

/**
 * 采购订单状态标签
 */
const PURCHASE_STATUS_LABELS = {
  [PURCHASE_STATUS.DRAFT]: '草稿',
  [PURCHASE_STATUS.PENDING]: '待审批',
  [PURCHASE_STATUS.CONFIRMED]: '已确认',
  [PURCHASE_STATUS.APPROVED]: '已批准',
  [PURCHASE_STATUS.RECEIVED]: '已收货',
  [PURCHASE_STATUS.INSPECTING]: '检验中',
  [PURCHASE_STATUS.INSPECTED]: '检验完成',
  [PURCHASE_STATUS.WAREHOUSING]: '入库中',
  [PURCHASE_STATUS.PARTIAL_RECEIVED]: '部分收货',
  [PURCHASE_STATUS.COMPLETED]: '已完成',
  [PURCHASE_STATUS.CANCELLED]: '已取消',
};

/**
 * 采购订单状态流转规则
 * 定义每个状态可以转换到哪些状态
 *
 * 注意: completed 由入库数量推导，手动流转只保留业务节点
 */
const PURCHASE_STATUS_TRANSITIONS = {
  [PURCHASE_STATUS.DRAFT]: [PURCHASE_STATUS.PENDING, PURCHASE_STATUS.CANCELLED],
  [PURCHASE_STATUS.PENDING]: [], // 工作流专用：pending → approved 由审批工作流回调执行，前端不可直接设置
  [PURCHASE_STATUS.CONFIRMED]: [
    PURCHASE_STATUS.RECEIVED,
    PURCHASE_STATUS.PARTIAL_RECEIVED,
    PURCHASE_STATUS.CANCELLED,
  ],
  [PURCHASE_STATUS.APPROVED]: [
    PURCHASE_STATUS.RECEIVED,
    PURCHASE_STATUS.PARTIAL_RECEIVED,
    PURCHASE_STATUS.CANCELLED,
  ],
  // ✅ 修复：允许 received -> partial_received (数据修正或退货场景)
  [PURCHASE_STATUS.RECEIVED]: [
    PURCHASE_STATUS.PARTIAL_RECEIVED,
    PURCHASE_STATUS.INSPECTING,
    PURCHASE_STATUS.CANCELLED,
  ],
  [PURCHASE_STATUS.INSPECTING]: [PURCHASE_STATUS.INSPECTED, PURCHASE_STATUS.CANCELLED],
  [PURCHASE_STATUS.INSPECTED]: [PURCHASE_STATUS.WAREHOUSING, PURCHASE_STATUS.CANCELLED],
  [PURCHASE_STATUS.WAREHOUSING]: [PURCHASE_STATUS.COMPLETED, PURCHASE_STATUS.CANCELLED],
  [PURCHASE_STATUS.PARTIAL_RECEIVED]: [
    PURCHASE_STATUS.RECEIVED,
    PURCHASE_STATUS.INSPECTING,
    PURCHASE_STATUS.CANCELLED,
  ],
  [PURCHASE_STATUS.COMPLETED]: [],
  [PURCHASE_STATUS.CANCELLED]: [],
};

/**
 * 检查状态转换是否有效
 * @param {string} currentStatus - 当前状态
 * @param {string} newStatus - 新状态
 * @returns {boolean} 是否允许转换
 */
const isValidStatusTransition = (currentStatus, newStatus) => {
  const allowedTransitions = PURCHASE_STATUS_TRANSITIONS[currentStatus];
  return allowedTransitions && allowedTransitions.includes(newStatus);
};

/**
 * 获取状态标签
 * @param {string} status - 状态值
 * @returns {string} 状态标签
 */
const getStatusLabel = (status) => {
  return PURCHASE_STATUS_LABELS[status] || status;
};

/**
 * 获取允许的下一步状态
 * @param {string} currentStatus - 当前状态
 * @returns {Array} 允许的状态列表
 */
const getAllowedNextStatuses = (currentStatus) => {
  return PURCHASE_STATUS_TRANSITIONS[currentStatus] || [];
};

/**
 * 采购申请状态
 */
const REQUISITION_STATUS = {
  DRAFT: 'draft',
  SUBMITTED: 'submitted',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  COMPLETED: 'completed',
};

/**
 * 采购收货生命周期。已检验仅表示检验结案，入库资格另按合格数量校验。
 */
const RECEIPT_STATUS = Object.freeze({
  DRAFT: 'draft',
  INSPECTED: 'inspected',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
});

/**
 * 算作“采购中（未入库）”的活跃采购订单状态（排除草稿、已完成、已取消）
 */
const ACTIVE_PURCHASING_ORDER_STATUSES = Object.freeze([
  PURCHASE_STATUS.PENDING,
  PURCHASE_STATUS.CONFIRMED,
  PURCHASE_STATUS.APPROVED,
  PURCHASE_STATUS.PARTIAL_RECEIVED,
  PURCHASE_STATUS.RECEIVED,
  PURCHASE_STATUS.INSPECTING,
  PURCHASE_STATUS.INSPECTED,
  PURCHASE_STATUS.WAREHOUSING,
]);

module.exports = {
  PURCHASE_STATUS,
  PURCHASE_STATUS_LABELS,
  PURCHASE_STATUS_TRANSITIONS,
  ACTIVE_PURCHASING_ORDER_STATUSES,
  isValidStatusTransition,
  getStatusLabel,
  getAllowedNextStatuses,
  REQUISITION_STATUS,
  RECEIPT_STATUS,
};
