import { computed, getCurrentInstance, ref } from 'vue'
import { getActivePinia } from 'pinia'
import { systemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'

const unreadCount = ref(0)
const pendingApprovals = ref(0)
let currentOwnerKey = ''
let inFlightPromise = null
let requestRevision = 0

const resolveSessionOwnerKey = () => {
  const instance = getCurrentInstance()
  if (instance && !instance.appContext?.config?.globalProperties?.$pinia) {
    return 'anonymous'
  }
  const activePinia = getActivePinia()
  if (!activePinia) return 'anonymous'
  const authStore = useAuthStore(activePinia)
  const userId = authStore.user?.id ?? authStore.userId ?? ''
  const generation = typeof authStore.getSessionGeneration === 'function'
    ? authStore.getSessionGeneration()
    : 0
  return `${authStore.isAuthenticated ? 1 : 0}:${userId}:${generation}`
}

const syncOwner = () => {
  const nextOwner = resolveSessionOwnerKey()
  if (nextOwner !== currentOwnerKey) {
    currentOwnerKey = nextOwner
    unreadCount.value = 0
    pendingApprovals.value = 0
    inFlightPromise = null
    requestRevision += 1
  }
  return nextOwner
}

export function resetNotificationSummary() {
  currentOwnerKey = resolveSessionOwnerKey()
  unreadCount.value = 0
  pendingApprovals.value = 0
  inFlightPromise = null
  requestRevision += 1
}

export function applyNotificationSummaryPayload(data = {}) {
  if (data === null || data === undefined) return
  if (typeof data === 'number') {
    unreadCount.value = Number.isFinite(data) ? Math.max(0, data) : 0
    return
  }
  const rawUnread = Number(data.count ?? data.unreadCount)
  if (Number.isFinite(rawUnread)) {
    unreadCount.value = Math.max(0, rawUnread)
  }
  if (data.pendingApprovals !== undefined && data.pendingApprovals !== null) {
    const rawPending = Number(data.pendingApprovals)
    pendingApprovals.value = Number.isFinite(rawPending) ? Math.max(0, rawPending) : 0
  }
}

export function bumpNotificationUnreadCount(delta = 1) {
  syncOwner()
  unreadCount.value = Math.max(0, unreadCount.value + delta)
}

export async function refreshNotificationSummary({ force = false } = {}) {
  const owner = syncOwner()
  if (owner.startsWith('0:')) {
    return { count: 0, pendingApprovals: 0 }
  }
  if (inFlightPromise && !force) {
    return inFlightPromise
  }
  const revision = ++requestRevision
  const task = Promise.resolve(systemApi.getUnreadCount?.())
    .then((response) => {
      if (revision !== requestRevision || resolveSessionOwnerKey() !== owner) {
        return { count: unreadCount.value, pendingApprovals: pendingApprovals.value }
      }
      const data = response?.data?.data ?? response?.data ?? response ?? {}
      applyNotificationSummaryPayload(data)
      return { count: unreadCount.value, pendingApprovals: pendingApprovals.value }
    })
    .catch(() => ({ count: unreadCount.value, pendingApprovals: pendingApprovals.value }))
    .finally(() => {
      if (inFlightPromise === task) {
        inFlightPromise = null
      }
    })
  inFlightPromise = task
  return task
}

export const notificationTabBadge = computed(() => {
  if (unreadCount.value <= 0) return undefined
  return unreadCount.value > 99 ? '99+' : unreadCount.value
})

export const pendingApprovalBadge = computed(() => {
  if (pendingApprovals.value <= 0) return ''
  return pendingApprovals.value > 99 ? '99+' : String(pendingApprovals.value)
})

export function useNotificationSummary() {
  syncOwner()
  return {
    unreadCount,
    pendingApprovals,
    notificationTabBadge,
    pendingApprovalBadge,
    refreshNotificationSummary,
    resetNotificationSummary,
    applyNotificationSummaryPayload,
    bumpNotificationUnreadCount,
  }
}
