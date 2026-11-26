const COMPLETED_OUTBOUND_STATUSES = new Set(['completed', 'partial_completed'])
const COMPLETED_INBOUND_STATUSES = new Set(['completed'])

const FINANCE_STATUS_DISPLAY = Object.freeze({
  approved: { text: '已审', type: 'success' },
  pending: { text: '未审核', type: 'warning' },
  rejected: { text: '已驳回', type: 'danger' },
  reversed: { text: '已反审', type: 'info' },
})

const resolveCompletedFinanceDisplay = (
  row = {},
  getBusinessStatusDisplay = (status) => ({ text: status || '', type: 'info' }),
  completedStatuses = COMPLETED_OUTBOUND_STATUSES
) => {
  const status = row?.status
  const financeStatus = row?.financeStatus ?? row?.finance_status
  if (completedStatuses.has(status) && financeStatus) {
    return FINANCE_STATUS_DISPLAY[financeStatus] || {
      text: String(financeStatus),
      type: 'info',
    }
  }
  return getBusinessStatusDisplay(status)
}

const resolveDocumentSingleStatus = (
  row = {},
  getBusinessStatusDisplay = (status) => ({ text: status || '', type: 'info' }),
  canViewApproval = false,
  completedStatuses = COMPLETED_OUTBOUND_STATUSES
) => {
  const businessDisplay = getBusinessStatusDisplay(row?.status)
  const financeStatus = row?.financeStatus ?? row?.finance_status
  if (!canViewApproval || !completedStatuses.has(row?.status) || !financeStatus) {
    return businessDisplay
  }
  return FINANCE_STATUS_DISPLAY[financeStatus] || businessDisplay
}

/**
 * Formats the approval summary for an outbound document after business completion.
 * The business status column and workflow actions use the business status directly.
 */
export const getOutboundDisplayStatus = (row = {}, getBusinessStatusDisplay) =>
  resolveCompletedFinanceDisplay(row, getBusinessStatusDisplay, COMPLETED_OUTBOUND_STATUSES)

/**
 * 列表单状态融合展示：仅输出单个状态标签（无双行叠加、无倒计时噪音）。
 * - 拥有财审权限且单据已完成时，展示最终财审状态（未审核/已审/已驳回/已反审）
 * - 其余阶段或无财审权限角色，直接展示业务状态（草稿/确认/部分/完成/已冲销/取消）
 */
export const getOutboundSingleStatus = (row = {}, getBusinessStatusDisplay, canViewApproval = false) =>
  resolveDocumentSingleStatus(row, getBusinessStatusDisplay, canViewApproval, COMPLETED_INBOUND_STATUSES)

export const getInboundDisplayStatus = (row = {}, getBusinessStatusDisplay) =>
  resolveCompletedFinanceDisplay(row, getBusinessStatusDisplay, COMPLETED_INBOUND_STATUSES)

export const getInboundSingleStatus = (row = {}, getBusinessStatusDisplay, canViewApproval = false) =>
  resolveDocumentSingleStatus(row, getBusinessStatusDisplay, canViewApproval, COMPLETED_INBOUND_STATUSES)
