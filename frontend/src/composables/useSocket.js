/**
 * useSocket.js
 * @description Socket.IO 客户端 composable，用于接收实时通知推送。
 *              复用后端 cookie-based 认证（accessToken HttpOnly Cookie）。
 *              监听 notification:new 事件，弹出 ElNotification 并刷新未读数。
 * @date 2026-06-22
 */

import { ref, onUnmounted } from 'vue'
import { io } from 'socket.io-client'
import { ElNotification } from 'element-plus/es/components/notification/index'
import { useAuthStore } from '@/stores/auth'
import { resolveNotificationLocation } from '@/utils/notificationNavigation'

// 全局单例（多个组件共享同一个连接）
let socketInstance = null
let socketSessionGeneration = null
const connectionStates = new Set()
/** @type {Set<Function>} 未读数刷新回调（多组件共享，避免重复绑定 notification:new） */
const unreadCountCallbacks = new Set()
/** @type {Set<Function>} 数据概览实时变更回调（多看板共享，避免重复绑定 dataoverview:updated） */
const dataOverviewUpdateCallbacks = new Set()
const isDev = import.meta.env.DEV

/**
 * 获取 Socket.IO 服务器地址
 * 开发环境通过 Vite proxy 转发 /socket.io → 后端
 * 生产环境使用同源
 */
function getSocketUrl() {
  return window.location.origin
}

/**
 * 创建或复用 Socket.IO 连接
 */
function getOrCreateSocket() {
  const authStore = useAuthStore()
  const sessionGeneration = authStore.getSessionGeneration()
  // Socket.IO retains its manager while connecting or retrying; creating a
  // replacement here would orphan its transport and notification listeners.
  if (socketInstance && socketSessionGeneration === sessionGeneration) return socketInstance
  if (socketInstance) {
    socketInstance.removeAllListeners()
    socketInstance.disconnect()
    connectionStates.forEach(state => { state.value = false })
  }

  const url = getSocketUrl()
  socketSessionGeneration = sessionGeneration
  let authRefreshAttempted = false
  let authRefreshInFlight = false
  const client = socketInstance = io(url, {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    withCredentials: true, // 发送 HttpOnly cookie（accessToken）
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 2000,
    reconnectionDelayMax: 30000,
    randomizationFactor: 0.5,
    timeout: 10000,
    autoConnect: false,
  })
  const isCurrentSession = () => socketInstance === client && authStore.getSessionGeneration() === sessionGeneration

  client.on('connect', () => {
    if (!isCurrentSession()) return
    authRefreshAttempted = false
    authRefreshInFlight = false
    connectionStates.forEach(state => { state.value = true })
    if (isDev) console.log('[Socket] 已连接')
  })
  client.on('disconnect', (reason) => {
    if (!isCurrentSession()) return
    connectionStates.forEach(state => { state.value = false })
    if (isDev) console.log('[Socket] 已断开:', reason)
  })
  client.on('connect_error', (error) => {
    if (!isCurrentSession()) return
    connectionStates.forEach(state => { state.value = false })
    if (error.data?.code === 'AUTHENTICATION_ERROR') {
      // 先立即断开停止用过期 Cookie 盲目重连；随后若当前仍处于登录态则尝试静默刷新一次令牌再续连
      client.disconnect()
      if (authStore.isAuthenticated && !authRefreshAttempted && !authRefreshInFlight) {
        authRefreshAttempted = true
        authRefreshInFlight = true
        import('@/services/axiosInstance')
          .then((mod) => {
            if (typeof mod?.refreshSessionOnce !== 'function') return false
            return mod.refreshSessionOnce().then(() => true)
          })
          .then((refreshed) => {
            if (refreshed && isCurrentSession() && authStore.isAuthenticated) {
              client.connect()
            }
          })
          .catch(() => {})
          .finally(() => {
            authRefreshInFlight = false
          })
      }
    }
    if (isDev) console.warn('[Socket] 连接失败:', error.message)
  })
  client.on('notification:new', data => {
    if (isCurrentSession() && authStore.isAuthenticated) handleNotification(data)
  })
  client.on('dataoverview:updated', data => {
    if (!isCurrentSession() || !authStore.isAuthenticated) return
    dataOverviewUpdateCallbacks.forEach(cb => {
      try {
        cb(data)
      } catch {
        // Ignore single listener failure so other subscribers keep running.
      }
    })
  })
  client.on('auth:revoked', () => {
    // A late event from a previous login must not clear the new principal.
    if (!isCurrentSession()) return
    authStore.clearClientSession()
    const revokedGeneration = authStore.getSessionGeneration()
    connectionStates.forEach(state => { state.value = false })
    client.disconnect()
    import('@/router').then(({ default: router }) => {
      if (authStore.getSessionGeneration() === revokedGeneration && !authStore.isAuthenticated) return router.replace('/login')
    }).catch(() => {})
  })

  return socketInstance
}

/**
 * 全局唯一的通知处理器，避免多次 connect 重复弹窗
 */
function handleNotification(data) {
  if (!data || typeof data !== 'object') return
  const typeMap = { 0: 'info', 1: 'warning', 2: 'error' }
  const location = resolveNotificationLocation(data)
  ElNotification({
    title: data.title || '新通知',
    message: data.content || '',
    type: typeMap[data.priority] || 'info',
    duration: 5000,
    position: 'top-right',
    onClick: location
      ? () => {
          import('@/router')
            .then(({ default: router }) => router.push(location))
            .catch(() => {})
        }
      : undefined,
  })

  unreadCountCallbacks.forEach((cb) => {
    try {
      cb()
    } catch {
      // ignore callback errors
    }
  })
}

/**
 * Socket.IO composable
 * @param {Object} options
 * @param {Function} [options.onUnreadCountChange] - 未读数变化回调
 */
export function useSocket(options = {}) {
  const connected = ref(false)
  const { onUnreadCountChange, onDataOverviewUpdate } = options

  let socket = null
  let registeredCallback = null
  let registeredOverviewCallback = null

  /**
   * 连接 Socket.IO 服务器
   */
  function connect() {
    if (!registeredCallback && typeof onUnreadCountChange === 'function') {
      registeredCallback = () => onUnreadCountChange()
      unreadCountCallbacks.add(registeredCallback)
    }
    if (!registeredOverviewCallback && typeof onDataOverviewUpdate === 'function') {
      registeredOverviewCallback = (payload) => onDataOverviewUpdate(payload)
      dataOverviewUpdateCallbacks.add(registeredOverviewCallback)
    }

    if (socket && socket === socketInstance && socketSessionGeneration === useAuthStore().getSessionGeneration()) return
    socket = getOrCreateSocket()
    connectionStates.add(connected)

    if (socket.connected) {
      connected.value = true
      return
    }

    socket.connect()
  }

  /**
   * 断开连接
   */
  function disconnect() {
    if (registeredCallback) {
      unreadCountCallbacks.delete(registeredCallback)
      registeredCallback = null
    }
    if (registeredOverviewCallback) {
      dataOverviewUpdateCallbacks.delete(registeredOverviewCallback)
      registeredOverviewCallback = null
    }
    if (!socket) return
    const releasedSocket = socket
    socket = null
    connected.value = false
    connectionStates.delete(connected)

    // Also close a connecting/retrying manager, so an unmounted account
    // cannot establish a late connection and continue receiving notifications.
    if (connectionStates.size === 0) {
      const lastSocket = socketInstance || releasedSocket
      lastSocket.removeAllListeners()
      lastSocket.disconnect()
      socketInstance = null
      socketSessionGeneration = null
      if (isDev) console.log('[Socket] 所有引用已释放，断开连接')
    }
  }

  // 组件卸载时自动断开
  onUnmounted(() => {
    disconnect()
  })

  return {
    connected,
    connect,
    disconnect,
  }
}

export default useSocket
