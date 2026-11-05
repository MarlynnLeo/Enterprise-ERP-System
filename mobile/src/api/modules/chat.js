/**
 * 即时通讯 API 模块
 */
import api from '../client'

export const chatApi = {
  // 获取会话列表
  getConversations(options = {}) {
    return api.get('/chat/conversations', options)
  },
  // 创建/获取私聊会话
  createPrivateConversation(targetUserId, options = {}) {
    return api.post('/chat/conversations/private', { targetUserId }, options)
  },
  // 创建群聊
  createGroupConversation(name, memberIds) {
    return api.post('/chat/conversations/group', { name, memberIds })
  },
  // 获取会话消息历史
  getMessages(conversationId, params, options = {}) {
    return api.get(`/chat/conversations/${conversationId}/messages`, { ...options, params })
  },
  markRead(conversationId, messageId, options = {}) {
    return api.post(`/chat/conversations/${conversationId}/read`, { messageId }, options)
  },
  // 获取联系人列表
  getContacts(params, options = {}) {
    return api.get('/chat/contacts', { ...options, params })
  }
}
