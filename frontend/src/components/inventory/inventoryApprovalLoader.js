import { financeApi } from '@/api/finance'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { normalizePosting } from '@/views/finance/inventoryPostingModel'

export const EMPTY_APPROVAL_STATE = () => ({
  movement: null,
  reversal: null,
  current: null,
  postings: [],
  events: [],
})

export const isActiveApprovalStatus = (status) => ['pending', 'approved'].includes(status)

export const buildApprovalSourceKey = (sourceType, sourceId, sourceNo) =>
  JSON.stringify([sourceType, sourceId ?? null, sourceNo ?? ''])

export const buildApprovalActorKey = (user) =>
  JSON.stringify([user?.id, user?.username])

const unwrap = (response) => response?.data ?? response ?? null

export const normalizeApprovalEvent = (row) => ({
  ...row,
  postingDocumentId: row.postingDocumentId ?? row.posting_document_id,
  eventType: row.eventType ?? row.event_type,
  fromStatus: row.fromStatus ?? row.from_status,
  toStatus: row.toStatus ?? row.to_status,
  actorId: row.actorId ?? row.actor_id,
  actorLabel: row.actorLabel ?? row.actor_label,
  createdAt: row.createdAt ?? row.created_at,
})

/**
 * Fetch posting header, events, and locked cost lines together so callers
 * can commit the full approval panel in one render pass.
 */
export async function fetchInventoryApprovalSnapshot({ sourceType, sourceId, sourceNo }) {
  try {
    const response = await financeApi.inventoryPostings.getBySource({
      sourceType,
      ...(sourceId ? { sourceId } : {}),
      ...(sourceNo ? { sourceNo } : {}),
    })
    const payload = unwrap(response) || {}
    const approval = {
      current: normalizePosting(payload.current),
      movement: normalizePosting(payload.movement),
      reversal: normalizePosting(payload.reversal),
      postings: (payload.postings || []).map(normalizePosting),
      events: (payload.events || []).map(normalizeApprovalEvent),
    }
    const current = isActiveApprovalStatus(approval.reversal?.financeStatus)
      ? approval.reversal
      : approval.movement
    let postingDetail = null
    if (current) {
      const detail = normalizePosting(unwrap(await financeApi.inventoryPostings.get(current.id)))
      if (!detail || String(detail.id) !== String(current.id) || detail.financeStatus !== current.financeStatus) {
        throw new Error('审核状态已变化，请刷新后重新核对过账明细')
      }
      postingDetail = detail
    }
    return {
      key: buildApprovalSourceKey(sourceType, sourceId, sourceNo),
      approval,
      postingDetail,
      loadError: '',
    }
  } catch (error) {
    return {
      key: buildApprovalSourceKey(sourceType, sourceId, sourceNo),
      approval: EMPTY_APPROVAL_STATE(),
      postingDetail: null,
      loadError: getApiErrorMessage(error, '获取审批状态失败'),
    }
  }
}

/**
 * Load approval snapshot for view dialogs only when the user has approval view permission.
 */
export async function preloadInventoryApprovalSnapshot({
  canView,
  user,
  revision,
  sourceType,
  sourceId,
  sourceNo,
}) {
  if (!canView || (!sourceId && !sourceNo)) return null
  const snapshot = await fetchInventoryApprovalSnapshot({ sourceType, sourceId, sourceNo })
  return { ...snapshot, actorKey: buildApprovalActorKey(user), revision }
}
