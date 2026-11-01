import { workflowApi } from '@/api/workflow'

/** Same workflow node and permission checks as the individual approval dialog. */
export async function executeBatchBusinessApproval(businessType, row, action, comment) {
  const response = await workflowApi.getByBusiness(businessType, row.id)
  const instance = response.data || response
  const node = (instance?.nodes || []).find(item => item.status === 'in_progress' &&
    (item.nodeType === 'approval' || item.node_type === 'approval'))
  if (!instance?.id || !node?.id) throw new Error('当前没有待审批的节点')
  return workflowApi.approveNode(instance.id, { node_id: node.id, action, comment: comment || undefined })
}

export function batchBusinessApprovalActions({ businessType, permission, canRun }) {
  return ['approve', 'reject'].map(action => ({
    key: `workflow-${action}`, label: action === 'approve' ? '审批通过' : '驳回',
    type: action === 'approve' ? 'success' : 'warning', permission, canRun,
    fields: [{ key: 'comment', label: action === 'approve' ? '审批意见' : '驳回原因', type: 'textarea', required: action === 'reject' }],
    execute: (row, values) => executeBatchBusinessApproval(businessType, row, action, values.comment)
  }))
}
