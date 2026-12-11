/**
 * aiConstants.js
 * @description 移动端 Kacon ERP 智能助手公共常量
 */

export const AI_OPERATION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
export const AI_CONFIRMATION_TOKEN_PATTERN = /^[a-f0-9]{48,64}$/i

export const AI_CHAT_CONFIG = Object.freeze({
  REQUEST_TIMEOUT_MS: 125000,
  HISTORY_PAGE_SIZE: 30,
  MAX_MESSAGE_LENGTH: 8000,
  TEXTAREA_MIN_HEIGHT: 38,
  TEXTAREA_MAX_HEIGHT: 100,
  POPUP_HEIGHT: '86vh',
  DEFAULT_TOOL_LABEL: 'ERP 工具调用',
  FALLBACK_REPLY: '已完成查询。',
  DEFAULT_NETWORK_ERROR: '网络连接或 AI 智能体响应超时，请重试',
  EMPTY_CONTENT_FALLBACK: '已直连 MES 服务完成数据查询，暂无可展示的文本内容。',
})
