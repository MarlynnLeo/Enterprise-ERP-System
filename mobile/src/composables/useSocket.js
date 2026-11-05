/**
 * useSocket.js
 * @description Socket.IO 连接管理 composable
 * 通过 Cookie 认证，按会话隔离连接和认证失败处理。
 */

import { ref } from 'vue'
import { io } from 'socket.io-client'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useAuthStore } from '@/stores/auth'

let socket = null
let socketSessionGeneration = null
const isConnected = ref(false)
const connectionError = ref(null)

/**
 * 初始化 / 获取 Socket 连接（全局单例）
 * 认证由 HttpOnly cookie 携带，身份由服务端校验。
 */
export function getSocket() {
  const authStore = useAuthStore()
  const sessionGeneration = authStore.getSessionGeneration()
  if (socket && socketSessionGeneration === sessionGeneration) return socket
  if (socket) disconnectSocket()

  // 通过 Vite proxy 或生产环境同域连接
  const baseUrl = import.meta.env.VITE_SOCKET_URL || window.location.origin
  socketSessionGeneration = sessionGeneration

  connectionError.value = null
  const client = socket = io(baseUrl, {
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 2000
  })
  const isCurrentSession = () => socket === client && authStore.getSessionGeneration() === sessionGeneration

  client.on('connect', () => {
    if (!isCurrentSession()) return
    isConnected.value = true
    connectionError.value = null
  })

  client.on('disconnect', () => {
    if (!isCurrentSession()) return
    isConnected.value = false
  })
  client.on('auth:revoked', () => {
    if (!isCurrentSession()) return
    authStore.clearClientSession()
    const revokedGeneration = authStore.getSessionGeneration()
    disconnectSocket()
    import('@/router').then(({ default: router }) => {
      if (authStore.getSessionGeneration() === revokedGeneration && !authStore.isAuthenticated) return router.replace('/login')
    }).catch(() => {})
  })

  client.on('connect_error', (err) => {
    if (!isCurrentSession()) return
    connectionError.value = getApiErrorMessage(err, '实时连接失败，请稍后重试')
    isConnected.value = false

    if (err.data?.code === 'AUTHENTICATION_ERROR') {
      console.warn('[socket] 认证失败，停止重连。请重新登录后再尝试连接。')
      client.disconnect()
    }
  })

  return socket
}

/**
 * 断开 Socket 连接
 */
export function disconnectSocket() {
  if (socket) {
    socket.removeAllListeners()
    socket.disconnect()
    socket = null
    socketSessionGeneration = null
    isConnected.value = false
    connectionError.value = null
  }
}

/**
 * Vue Composable — 在组件中使用 Socket
 */
export function useSocket() {
  const sock = getSocket()

  return {
    socket: sock,
    isConnected,
    connectionError,
    getSocket,
    disconnectSocket,
  }
}
