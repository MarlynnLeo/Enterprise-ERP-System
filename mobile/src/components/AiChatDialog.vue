<template>
  <van-popup
    v-model:show="innerVisible"
    position="bottom"
    round
    :style="{ height: AI_CHAT_CONFIG.POPUP_HEIGHT }"
    class="ai-chat-popup"
    :safe-area-inset-bottom="true"
    @close="handleClose"
  >
    <div class="ai-chat-container">
      <!-- 1. 顶栏导航区 -->
      <header class="ai-chat-header">
        <div class="header-left">
          <div class="ai-avatar-badge">
            <svg class="ai-badge-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
          </div>
          <div class="header-titles">
            <div class="title-row">
              <span class="main-title">AI 智能中枢</span>
              <span class="online-tag"> <span class="dot"></span>在线 </span>
            </div>
            <span class="sub-title">Kopilot 工业制造智能助手</span>
          </div>
        </div>

        <div class="header-right">
          <button
            type="button"
            class="header-btn"
            title="清空对话"
            aria-label="清空对话"
            :disabled="loading || historyClearing || messages.length === 0"
            @click="handleClearHistory"
          >
            <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"
              />
            </svg>
          </button>
          <button
            type="button"
            class="header-btn close-btn"
            title="关闭"
            aria-label="关闭"
            @click="handleClose"
          >
            <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>
      </header>

      <!-- 2. 消息流主视口 -->
      <main ref="chatScrollRef" class="ai-chat-body" @click="handleMessageStreamClick">
        <div class="history-controls">
          <p v-if="historyLoading" class="history-status" role="status">正在读取保存的对话...</p>
          <div v-if="historyError" class="history-error" role="alert">
            <p>{{ historyError }}</p>
            <button type="button" class="history-retry-btn" :disabled="historyLoading || historyClearing" @click="loadHistory(historyRetryEarlier)">重试读取</button>
          </div>
          <div v-if="migrationError" class="history-error" role="alert">
            <p>{{ migrationError }}</p>
            <button type="button" class="history-migration-retry" :disabled="historyLoading || historyClearing" @click="loadHistory()">重试迁移</button>
          </div>
          <button v-if="historyHasMore" type="button" class="history-load-more" :disabled="historyLoading || historyClearing" @click="loadHistory(true)">加载更早记录</button>
        </div>
        <!-- 欢迎卡片与推荐业务快捷提问 -->
        <div v-if="messages.length === 0 && !historyLoading && !historyError" class="welcome-section">
          <div class="welcome-card">
            <div class="welcome-icon-box">
              <svg class="welcome-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <rect x="4" y="4" width="16" height="16" rx="3" stroke-width="2" />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M9 9h6m-6 3h6m-6 3h4"
                />
              </svg>
            </div>
            <h3 class="welcome-title">MES 工业智能助理</h3>
            <p class="welcome-desc">
              支持全厂业务直连问答。您可以查询生产工单、物料 BOM
              架构、分析库存齐套缺料，或咨询系统操作指引。
            </p>
          </div>

          <div class="quick-prompts-label">
            <svg class="label-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2"
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
            <span>推荐快捷业务查询</span>
          </div>

          <div class="quick-prompts-grid">
            <button
              v-for="(item, index) in quickPrompts"
              :key="index"
              type="button"
              class="quick-prompt-chip"
              @click="handleSelectPrompt(item.text)"
            >
              <span class="chip-badge">{{ item.tag }}</span>
              <span class="chip-text">{{ item.text }}</span>
              <svg class="chip-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </button>
          </div>
        </div>

        <!-- 历史消息列表 -->
        <div v-else class="message-stream">
          <div
            v-for="(msg, index) in messages"
            :key="msg.id || (msg.clientMessageId ? `${msg.clientMessageId}:${msg.role}` : index)"
            :class="['message-row', `is-${msg.role}`, { 'is-error-msg': msg.isError }]"
          >
            <!-- AI 头像 -->
            <div v-if="msg.role === 'assistant'" class="msg-avatar ai-avatar">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
                />
              </svg>
            </div>

            <!-- 消息气泡正文 -->
            <div class="message-bubble-wrap">
              <!-- 用户姓名标签（仅用户消息行展示，对齐 Web 网页端逻辑） -->
              <div v-if="msg.role === 'user'" class="msg-meta-bar">
                <span class="meta-sender-tag">{{ msg.sender || currentUserName }}</span>
              </div>

              <!-- 工具调用状态标签（如有） -->
              <div v-if="msg.receipts?.length" class="tool-receipts">
                <section v-for="(receipt, receiptIndex) in msg.receipts" :key="receiptIndex" class="tool-receipt" :class="`is-${receipt.state.code}`">
                  <div class="tool-receipt-badge">
                    <span class="tool-text">{{ receipt.label }}</span>
                    <span class="tool-state">{{ receipt.state.label }}</span>
                  </div>
                  <p v-if="receipt.message" class="tool-receipt-message">{{ receipt.message }}</p>
                  <dl v-if="receipt.previewFacts.length" class="tool-preview-facts">
                    <div v-for="(fact, factIndex) in receipt.previewFacts" :key="factIndex"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></div>
                  </dl>
                  <AiReceiptDetails :receipt="receipt" @copy-code="copyResultCode" @select-code="fillNextQuestion" />
                  <p v-for="record in receipt.records" :key="record.label" class="tool-record-id">{{ record.label }}：{{ record.id }}</p>
                  <p v-if="receipt.error" class="tool-receipt-error" role="alert">{{ receipt.error }}</p>
                  <button v-if="receipt.result?.type === 'mutation_preview'" type="button" class="tool-confirm-btn"
                    :disabled="receipt.busy || loading || msg.pending || !canConfirmReceipt(receipt)" @click.stop="confirmReceipt(receipt)">
                    {{ receipt.busy ? '正在核对...' : '确认提交' }}
                  </button>
                  <p v-if="receipt.result?.type === 'mutation_preview' && receipt.expiresAt && !receipt.terminal" class="tool-receipt-message">请在 {{ formatDate(receipt.expiresAt, 'MM-DD HH:mm') }} 前确认。</p>
                  <button v-if="receipt.targetRoute" type="button" class="msg-nav-btn" @click.stop="handleNavigateRoute(receipt.targetRoute)">
                    前往{{ receipt.targetName }}
                  </button>
                </section>
              </div>

              <!-- 消息内容 -->
              <div class="message-bubble">
                <div v-if="msg.isError" class="error-msg-layout">
                  <svg class="error-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <circle cx="12" cy="12" r="10" stroke-width="2" />
                    <line x1="12" y1="8" x2="12" y2="12" stroke-width="2" stroke-linecap="round" />
                    <line
                      x1="12"
                      y1="16"
                      x2="12.01"
                      y2="16"
                      stroke-width="2"
                      stroke-linecap="round"
                    />
                  </svg>
                  <span>{{ msg.content }}</span>
                </div>
                <div
                  v-else-if="msg.role === 'assistant'"
                  class="markdown-content"
                  v-html="renderMarkdown(msg.content)"
                ></div>
                <div v-else class="user-text-content">
                  {{ msg.content }}
                </div>
              </div>

              <!-- 时间戳 -->
              <div class="msg-time">{{ msg.time || formatDate(new Date(), 'HH:mm') }}</div>
              <button v-if="msg.pending" type="button" class="history-message-refresh" :disabled="historyLoading" @click="loadHistory()">处理结果待核实，刷新记录</button>
            </div>

            <!-- 用户头像（拉取真实头像，失败时优雅降级为首字母徽标） -->
            <div v-if="msg.role === 'user'" class="msg-avatar user-avatar">
              <img
                v-if="userAvatar && !avatarLoadError"
                :src="userAvatar"
                alt="头像"
                class="avatar-img"
                @error="handleAvatarError"
              />
              <span v-else class="avatar-initial">{{ userInitial }}</span>
            </div>
          </div>

          <!-- 加载思考中动效 -->
          <div v-if="loading" class="message-row is-assistant thinking-row">
            <div class="msg-avatar ai-avatar">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M9.75 17L9 20l-1 1h8l-1-1-.75-3M3 13h18M5 17h14a2 2 0 002-2V5a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
                />
              </svg>
            </div>
            <div class="message-bubble-wrap">
              <div class="message-bubble thinking-bubble">
                <div class="thinking-dots">
                  <span></span>
                  <span></span>
                  <span></span>
                </div>
                <span class="thinking-label">Kopilot 正在检索数据并智能推理...</span>
              </div>
            </div>
          </div>
        </div>
      </main>

      <!-- 3. 底栏输入操作区 -->
      <footer class="ai-chat-footer">
        <div class="input-container">
          <textarea
            ref="inputAreaRef"
            v-model="inputMessage"
            class="chat-textarea"
            rows="1"
            placeholder="向 AI 提问工单、库存、物料 BOM 或业务指引..."
            :disabled="loading || historyClearing"
            @keydown.enter="handleInputEnter"
            @input="adjustTextareaHeight"
          ></textarea>

          <button
            type="button"
            class="send-btn"
            :class="{ 'can-send': canSend }"
            :disabled="!canSend"
            aria-label="发送消息"
            @click="handleSendMessage"
          >
            <svg class="send-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke-width="2.2"
                d="M5 12h14M12 5l7 7-7 7"
              />
            </svg>
          </button>
        </div>
      </footer>
    </div>
  </van-popup>
</template>

<script setup>
  import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import { Popup as VanPopup, showConfirmDialog, showToast } from 'vant'
  import AiReceiptDetails from './AiReceiptDetails.vue'
  import { aiAgentApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { parseMarkdownToHtml } from '@/utils/markdownRenderer'
  import { formatDate } from '@/utils/format'
  import { readLegacyAiOperationRecords, removeImportedAiOperationRecord } from '@/utils/aiOperationSession'
  import { createAiMessageId, normalizeMobileAiHistoryMessages, mergeMobileAiHistoryMessages } from '@/utils/aiHistory'
  import {
    AI_QUICK_PROMPTS,
    AI_CHAT_CONFIG,
    resolveMobileAiRoute,
    getMobileAiOperationFailure,
    normalizeMobileAiReceipts
  } from '@/constants/aiConstants'

  const props = defineProps({
    visible: {
      type: Boolean,
      default: false
    }
  })

  const emit = defineEmits(['update:visible'])

  const innerVisible = computed({
    get: () => props.visible,
    set: (val) => emit('update:visible', val)
  })

  const authStore = useAuthStore()
  const router = useRouter()

  function handleNavigateRoute(rawRoute) {
    const targetPath = resolveMobileAiRoute(rawRoute)
    if (!targetPath) return
    innerVisible.value = false
    router.push(targetPath).catch(() => {})
  }

  function handleMessageStreamClick(event) {
    const anchor = event?.target?.closest?.('a.md-link')
    if (!anchor) return
    const rawHref = anchor.getAttribute('href') || ''
    if (rawHref.startsWith('/') && !rawHref.startsWith('//')) {
      event.preventDefault()
      handleNavigateRoute(rawHref)
    }
  }

  const currentUser = computed(() => authStore.user || {})
  const userAvatar = computed(() => currentUser.value?.avatar || '')
  const currentUserName = computed(() => {
    const u = currentUser.value || {}
    return authStore.realName || u.realName || u.name || u.username || '当前用户'
  })
  const userInitial = computed(() => {
    const name = currentUserName.value
    return name.slice(0, 1).toUpperCase()
  })
  const avatarLoadError = ref(false)

  watch(userAvatar, () => {
    avatarLoadError.value = false
  })

  function handleAvatarError() {
    avatarLoadError.value = true
    if (typeof authStore?.clearInvalidAvatar === 'function' && userAvatar.value) {
      authStore.clearInvalidAvatar(userAvatar.value)
    }
  }

  // 对话状态
  const loading = ref(false)
  const inputMessage = ref('')
  const messages = ref([])
  const historyLoading = ref(false)
  const historyClearing = ref(false)
  const historyError = ref('')
  const migrationError = ref('')
  const historyHasMore = ref(false)
  const historyCursor = ref(null)
  const historyGeneration = ref(null)
  const historyRetryEarlier = ref(false)
  const chatScrollRef = ref(null)
  const inputAreaRef = ref(null)
  let requestRevision = 0
  let requestController
  let historyRevision = 0
  let historyController
  let clearController
  let historyLoaded = false
  const operationControllers = new Set()
  const terminalOperations = new Map()
  let disposed = false
  const sessionOwner = computed(() =>
    JSON.stringify([
      authStore.user?.id,
      authStore.isAuthenticated,
      authStore.getSessionGeneration(),
      authStore.permissionsLoaded,
      [...authStore.permissions].sort()
    ])
  )

  function resetConversation() {
    requestRevision++
    requestController?.abort()
    operationControllers.forEach(controller => controller.abort())
    operationControllers.clear()
    terminalOperations.clear()
    requestController = undefined
    historyRevision++
    historyController?.abort()
    clearController?.abort()
    historyController = undefined
    clearController = undefined
    loading.value = false
    historyLoading.value = false
    historyClearing.value = false
    historyError.value = ''
    migrationError.value = ''
    historyHasMore.value = false
    historyCursor.value = null
    historyGeneration.value = null
    historyLoaded = false
    inputMessage.value = ''
    messages.value = []
  }

  watch(sessionOwner, resetConversation, { flush: 'sync' })
  onBeforeUnmount(() => {
    disposed = true
    resetConversation()
  })

  function appendMessage(message) {
    messages.value = [...messages.value, message]
  }

  // 常用工业提问快捷配置（统一常量引用，纯净无 Emoji）
  const quickPrompts = AI_QUICK_PROMPTS

  const canSend = computed(() => {
    return (
      authStore.isAuthenticated &&
      authStore.permissionsLoaded &&
      !loading.value &&
      !historyClearing.value &&
      !messages.value.some(message => message.receipts?.some(receipt => receipt.busy && receipt.confirming)) &&
      inputMessage.value.trim().length > 0
    )
  })

  function canConfirmReceipt(receipt) {
    return authStore.isAuthenticated && authStore.permissionsLoaded &&
      !receipt.terminal && !receipt.outcomeUnknown && !terminalOperations.has(receipt.operationId) &&
      receipt.result?.type === 'mutation_preview' && Boolean(receipt.operationId && receipt.confirmationToken) &&
      Number.isFinite(Date.parse(receipt.expiresAt)) && Date.parse(receipt.expiresAt) > Date.now()
  }

  function applyOperationReceipt(receipt, payload) {
    const replacement = normalizeMobileAiReceipts(payload).find(item => item.operationId === receipt.operationId)
    if (!replacement) throw new Error('操作回执不完整，请继续核对原操作')
    let historyUpdate = null
    if (Number.isSafeInteger(payload.historyUpdate?.generation) && payload.historyUpdate.generation >= 0) {
      try {
        historyUpdate = { generation: payload.historyUpdate.generation,
          messages: normalizeMobileAiHistoryMessages(payload.historyUpdate.messages) }
      } catch { /* A history projection cannot invalidate a committed receipt. */ }
    }
    if (historyUpdate && historyGeneration.value !== null && historyUpdate.generation < historyGeneration.value) return
    if (historyUpdate && historyGeneration.value !== null && historyUpdate.generation > historyGeneration.value) {
      resetConversation()
      historyGeneration.value = historyUpdate.generation
      void loadHistory()
      return
    }
    if (historyUpdate) historyGeneration.value = historyUpdate.generation
    const message = messages.value.find(item => item.receipts?.includes(receipt))
    const busy = receipt.busy
    const confirming = receipt.confirming
    Object.assign(receipt, replacement, { busy, confirming })
    if (replacement.terminal) {
      markTerminalOperation(receipt, { terminal: true, code: replacement.result.code,
        state: replacement.state, message: replacement.message })
    }
    if (message) {
      const candidates = (historyUpdate?.messages || []).filter(row => row.role === 'assistant')
      const canonical = candidates.find(row => row.id === message.id ||
        (message.clientMessageId && row.clientMessageId === message.clientMessageId)) ||
        candidates.find(row => row.receipts.some(item => item.operationId === receipt.operationId))
      const regresses = canonical && message.receipts.some(item => item.result?.executed === true && item.operationId &&
        !canonical.receipts.some(entry => entry.operationId === item.operationId && entry.result?.executed === true))
      if (canonical?.restricted) {
        Object.assign(message, canonical, { toolUsed: undefined, toolArgs: undefined, toolResult: undefined,
          operationReplyBase: undefined, operationReplies: undefined })
        return
      }
      if (canonical && !regresses) {
        message.content = canonical.content
        message.updatedAt = canonical.updatedAt
        delete message.operationReplyBase
        delete message.operationReplies
      } else if (message.receipts.length === 1) {
        message.content = payload.reply || replacement.message || message.content
      } else {
        const replies = { ...message.operationReplies, [receipt.operationId]: payload.reply || replacement.message }
        const current = message.receipts.map(item => replies[item.operationId] || item.message).filter(Boolean).join('\n\n')
        message.operationReplies = replies
        if (message.receipts.every(item => item.operationId)) message.content = current || message.content
        else {
          const base = message.operationReplyBase ?? message.content
          message.content = `本轮查询与原预览：\n${base}\n\n最新操作结果：\n${current}`
          message.operationReplyBase = base
        }
      }
      message.toolResult = message.receipts.length === 1 ? replacement.result
        : message.receipts.map(item => ({ tool: item.tool, args: item.args, result: item.result }))
      message.pending = false
    }
  }

  async function operateReceipt(receipt, confirm) {
    if (receipt.terminal || terminalOperations.has(receipt.operationId) || receipt.busy || loading.value || historyClearing.value || !authStore.isAuthenticated || !authStore.permissionsLoaded || disposed) return
    if (confirm && !canConfirmReceipt(receipt)) {
      receipt.error = '确认已过期，请重新核对业务内容后提出申请'
      return
    }
    const owner = sessionOwner.value
    const generation = authStore.getSessionGeneration()
    const controller = new AbortController()
    const isCurrent = () => !disposed && !controller.signal.aborted && owner === sessionOwner.value &&
      generation === authStore.getSessionGeneration() && messages.value.some(message => message.receipts?.includes(receipt))
    operationControllers.add(controller)
    receipt.busy = true
    receipt.confirming = confirm
    receipt.error = ''
    try {
      const response = confirm
        ? await aiAgentApi.confirmOperation(receipt.operationId, receipt.confirmationToken, { signal: controller.signal })
        : await aiAgentApi.getOperation(receipt.operationId, { signal: controller.signal })
      if (!isCurrent()) return
      applyOperationReceipt(receipt, response?.data || response || {})
    } catch (error) {
      if (!isCurrent()) return
      const failure = getMobileAiOperationFailure(error)
      if (failure.terminal) {
        markTerminalOperation(receipt, failure)
        return
      }
      let recoveredPreview = false
      if (confirm) {
        try {
          const recovered = await aiAgentApi.getOperation(receipt.operationId, { signal: controller.signal })
          if (!isCurrent()) return
          applyOperationReceipt(receipt, recovered?.data || recovered || {})
          if (receipt.result?.executed === true || receipt.terminal) return
          recoveredPreview = receipt.result?.type === 'mutation_preview'
        } catch (recoveryError) {
          if (!isCurrent()) return
          const recoveryFailure = getMobileAiOperationFailure(recoveryError)
          if (recoveryFailure.terminal) {
            markTerminalOperation(receipt, recoveryFailure)
            return
          }
        }
      }
      receipt.error = failure.message
      if (confirm && !recoveredPreview) {
        receipt.outcomeUnknown = true
        receipt.state = { code: 'unknown', label: '执行结果待核实' }
        receipt.error = `${failure.message}。请先核对原操作的结果。`
      }
    } finally {
      operationControllers.delete(controller)
      if (isCurrent()) { receipt.busy = false; receipt.confirming = false }
    }
  }

  const confirmReceipt = receipt => operateReceipt(receipt, true)

  function markTerminalOperation(receipt, failure) {
    terminalOperations.set(receipt.operationId, failure)
    Object.assign(receipt, { terminal: true, confirmationToken: '', outcomeUnknown: false,
      errorCode: failure.code, error: failure.message, state: failure.state })
  }

  async function restoreHistoryOperations() {
    const owner = sessionOwner.value
    for (const message of messages.value) {
      for (const receipt of message.receipts || []) {
        const failure = terminalOperations.get(receipt.operationId)
        if (receipt.result?.executed === true) terminalOperations.delete(receipt.operationId)
        else if (failure) markTerminalOperation(receipt, failure)
        else if (receipt.terminal) markTerminalOperation(receipt, { terminal: true, code: receipt.result?.code,
          state: receipt.state, message: receipt.message })
      }
    }
    const receipts = messages.value
      .filter(message => !message.pending)
      .flatMap(message => message.receipts || []).filter(receipt =>
      receipt.operationId && !receipt.busy && !receipt.terminal &&
      (receipt.outcomeUnknown || receipt.result?.type === 'operation_recovery' ||
        (receipt.result?.type === 'mutation_preview' && (!receipt.confirmationToken || receipt.error))))
    let nextIndex = 0
    await Promise.allSettled(Array.from({ length: Math.min(3, receipts.length) }, async () => {
      while (!disposed && owner === sessionOwner.value && nextIndex < receipts.length) {
        const receipt = receipts[nextIndex++]
        await operateReceipt(receipt, false)
      }
    }))
  }

  async function loadHistory(earlier = false) {
    if (disposed || historyLoading.value || historyClearing.value || !authStore.isAuthenticated || !authStore.permissionsLoaded) return
    if (earlier && (!historyHasMore.value || !historyCursor.value)) return
    const owner = sessionOwner.value
    const authGeneration = authStore.getSessionGeneration()
    const revision = ++historyRevision
    const controller = new AbortController()
    const isCurrent = () => !disposed && !controller.signal.aborted && owner === sessionOwner.value &&
      authGeneration === authStore.getSessionGeneration() && revision === historyRevision && !historyClearing.value
    historyController = controller
    historyLoading.value = true
    historyError.value = ''
    historyRetryEarlier.value = earlier
    try {
      if (!earlier) {
        migrationError.value = ''
        const userId = authStore.user?.id
        for (const record of readLegacyAiOperationRecords(userId)) {
          try {
            const imported = await aiAgentApi.importHistory({ sourceKey: record.sourceKey, messages: [], operationIds: record.operationIds }, { signal: controller.signal })
            if (!isCurrent()) return
            const importResult = imported?.data || imported || {}
            if (!Number.isSafeInteger(importResult.imported) || importResult.imported < 0 ||
              !Number.isSafeInteger(importResult.skipped) || importResult.skipped < 0) throw new Error('迁移未获服务器确认')
            if (!removeImportedAiOperationRecord(userId, record)) migrationError.value = '旧操作记录已导入，浏览器清理未完成，可重试迁移。'
          } catch {
            if (!isCurrent()) return
            migrationError.value = '旧操作记录迁移未完成，原记录已保留，请重试迁移。'
          }
        }
      }
      let response = await aiAgentApi.getHistory({ limit: AI_CHAT_CONFIG.HISTORY_PAGE_SIZE,
        ...(earlier ? { beforeId: historyCursor.value } : {}) }, { signal: controller.signal })
      if (!isCurrent()) return
      let payload = response?.data || response || {}
      if (!Array.isArray(payload.messages)) throw new Error('服务未返回有效的对话历史')
      if (historyGeneration.value !== null && Number.isSafeInteger(payload.generation) && payload.generation < historyGeneration.value) {
        throw new Error('对话已更新，请重新读取')
      }
      const differentGeneration = historyGeneration.value !== null && Number.isSafeInteger(payload.generation) &&
        payload.generation !== historyGeneration.value
      if (earlier && differentGeneration) {
        response = await aiAgentApi.getHistory({ limit: AI_CHAT_CONFIG.HISTORY_PAGE_SIZE }, { signal: controller.signal })
        if (!isCurrent()) return
        payload = response?.data || response || {}
        if (!Array.isArray(payload.messages)) throw new Error('服务未返回有效的对话历史')
        if (historyGeneration.value !== null && Number.isSafeInteger(payload.generation) && payload.generation < historyGeneration.value) {
          throw new Error('对话已更新，请重新读取')
        }
      }
      const changed = historyGeneration.value !== null && Number.isSafeInteger(payload.generation) &&
        payload.generation !== historyGeneration.value
      const preservePaging = !earlier && !changed && historyLoaded && messages.value.length > 0
      const rows = normalizeMobileAiHistoryMessages(payload.messages)
      if (!Number.isSafeInteger(payload.generation) || payload.generation < 0 || typeof payload.hasMore !== 'boolean' ||
        (payload.hasMore && (typeof payload.nextCursor !== 'string' || !payload.nextCursor)) ||
        (payload.total != null && (!Number.isSafeInteger(payload.total) || payload.total < 0))) {
        throw new Error('服务未返回有效的历史分页信息')
      }
      if (changed) {
        requestRevision++
        requestController?.abort()
        requestController = undefined
        operationControllers.forEach(item => item.abort())
        operationControllers.clear()
        terminalOperations.clear()
        loading.value = false
      }
      messages.value = changed ? rows : mergeMobileAiHistoryMessages(messages.value, rows, earlier)
      if (Number.isSafeInteger(payload.generation)) historyGeneration.value = payload.generation
      if (Number.isSafeInteger(payload.total)) {
        const loadedCount = new Set(messages.value.filter(message => /^\d+$/.test(message.id)).map(message => message.id)).size
        historyHasMore.value = payload.total > loadedCount
        historyCursor.value = historyHasMore.value
          ? payload.nextCursor || (typeof payload.messages[0]?.id === 'string' ? payload.messages[0].id : historyCursor.value)
          : null
      } else if (!preservePaging) {
        historyHasMore.value = payload.hasMore === true
        historyCursor.value = typeof payload.nextCursor === 'string' ? payload.nextCursor : null
      }
      historyLoaded = true
      void restoreHistoryOperations()
      if (!earlier || changed) scrollToBottom(false)
    } catch (error) {
      if (!isCurrent()) return
      historyError.value = `对话历史读取失败：${error?.response?.data?.message || error?.message || '请重试'}。当前显示的记录已保留。`
    } finally {
      if (isCurrent()) { historyLoading.value = false; historyController = undefined }
    }
  }

  function renderMarkdown(content) {
    if (!content) return ''
    return parseMarkdownToHtml(content)
  }

  function scrollToBottom(smooth = true) {
    nextTick(() => {
      if (chatScrollRef.value) {
        if (typeof chatScrollRef.value.scrollTo === 'function') {
          chatScrollRef.value.scrollTo({
            top: chatScrollRef.value.scrollHeight,
            behavior: smooth ? 'smooth' : 'auto'
          })
        } else {
          chatScrollRef.value.scrollTop = chatScrollRef.value.scrollHeight
        }
      }
    })
  }

  function adjustTextareaHeight() {
    const el = inputAreaRef.value
    if (!el) return
    el.style.height = 'auto'
    const newHeight = Math.min(el.scrollHeight, AI_CHAT_CONFIG.TEXTAREA_MAX_HEIGHT)
    el.style.height = `${Math.max(AI_CHAT_CONFIG.TEXTAREA_MIN_HEIGHT, newHeight)}px`
  }

  function handleClose() {
    innerVisible.value = false
  }

  function handleSelectPrompt(text) {
    inputMessage.value = text
    handleSendMessage()
  }

  function fillNextQuestion(code) {
    if (!authStore.isAuthenticated || !authStore.permissionsLoaded || disposed || historyClearing.value || typeof code !== 'string' || !code.trim()) return
    const draft = inputMessage.value.trim()
    const value = draft ? `${draft} ${code.trim()}` : code.trim()
    if (value.length > AI_CHAT_CONFIG.MAX_MESSAGE_LENGTH) return
    inputMessage.value = value
    nextTick(() => { inputAreaRef.value?.focus(); adjustTextareaHeight() })
  }

  async function copyResultCode(code) {
    try {
      if (typeof code !== 'string' || !code.trim()) return
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(code)
      else {
        const field = document.createElement('textarea')
        field.value = code
        field.style.position = 'fixed'
        field.style.opacity = '0'
        document.body.appendChild(field)
        try {
          field.select()
          if (!document.execCommand('copy')) throw new Error('复制失败')
        } finally { field.remove() }
      }
      showToast('编码已复制')
    } catch { showToast('复制失败，可点“填入下一问”后选中编码复制') }
  }

  function handleInputEnter(event) {
    if (event.isComposing || event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return
    event.preventDefault()
    void handleSendMessage()
  }

  async function handleSendMessage() {
    const text = inputMessage.value.trim()
    if (!canSend.value || disposed) return
    if (text.length > AI_CHAT_CONFIG.MAX_MESSAGE_LENGTH) {
      showToast(`消息最多支持 ${AI_CHAT_CONFIG.MAX_MESSAGE_LENGTH} 个字符`)
      return
    }

    let clientMessageId
    try { clientMessageId = createAiMessageId() }
    catch (error) { showToast(error.message); return }
    const revision = ++requestRevision
    const generation = authStore.getSessionGeneration()
    const owner = sessionOwner.value
    const controller = new AbortController()
    requestController = controller
    const isCurrent = () =>
      !disposed &&
      !controller.signal.aborted &&
      revision === requestRevision &&
      generation === authStore.getSessionGeneration() &&
      owner === sessionOwner.value

    // 1. 添加用户消息到流
    const userMsg = {
      id: `${clientMessageId}:user`,
      clientMessageId,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
      sender: currentUserName.value,
      time: formatDate(new Date(), 'HH:mm')
    }
    appendMessage(userMsg)
    inputMessage.value = ''
    if (inputAreaRef.value) {
      inputAreaRef.value.style.height = `${AI_CHAT_CONFIG.TEXTAREA_MIN_HEIGHT}px`
    }
    scrollToBottom(true)

    loading.value = true

    try {
      const res = await aiAgentApi.chat({ message: text, clientMessageId }, { signal: controller.signal })
      if (!isCurrent()) return

      const payload = res?.data || res || {}
      if (typeof payload.reply !== 'string') throw new Error('AI 服务未返回有效回复')
      if (Number.isSafeInteger(payload.historyGeneration)) {
        if (historyGeneration.value !== null && payload.historyGeneration < historyGeneration.value) {
          messages.value = messages.value.filter(message => message.clientMessageId !== clientMessageId)
          void loadHistory()
          return
        }
        if (historyGeneration.value !== null && payload.historyGeneration !== historyGeneration.value) {
          messages.value = [userMsg]
          historyHasMore.value = false
          historyCursor.value = null
          historyLoaded = false
        }
        historyGeneration.value = payload.historyGeneration
      }
      const replyContent = payload.reply || AI_CHAT_CONFIG.FALLBACK_REPLY
      const canonical = Array.isArray(payload.historyMessages) ? normalizeMobileAiHistoryMessages(payload.historyMessages
        .map(row => ({ ...row, clientMessageId: row.clientMessageId || clientMessageId }))) : []
      const liveReceipts = normalizeMobileAiReceipts(payload)
      for (const message of canonical) {
        if (message.role === 'assistant' && liveReceipts.length && !message.restricted) message.receipts = liveReceipts
      }
      if (canonical.length) messages.value = mergeMobileAiHistoryMessages(messages.value, canonical)
      else appendMessage({
        id: `${clientMessageId}:assistant`, clientMessageId, role: 'assistant', content: replyContent,
        toolUsed: payload.toolUsed, toolResult: payload.toolResult, toolArgs: payload.toolArgs,
        receipts: liveReceipts, time: formatDate(new Date(), 'HH:mm')
      })
    } catch (error) {
      if (!isCurrent()) return
      if ((error?.response?.data?.code || error?.code) === 'AI_HISTORY_CLEARED') {
        messages.value = messages.value.filter(message => message.clientMessageId !== clientMessageId)
        void loadHistory()
        return
      }
      console.error('AI chat failed:', error)
      const errText =
        error?.response?.data?.message || error?.message || AI_CHAT_CONFIG.DEFAULT_NETWORK_ERROR
      showToast({
        message: errText,
        position: 'top'
      })
      appendMessage({
        id: `${clientMessageId}:assistant`,
        clientMessageId,
        role: 'assistant',
        content: `对话未能成功完成：${errText}`,
        isError: true,
        time: formatDate(new Date(), 'HH:mm')
      })
    } finally {
      if (isCurrent()) {
        loading.value = false
        requestController = undefined
        scrollToBottom(true)
      }
    }
  }

  async function handleClearHistory() {
    if (messages.value.length === 0 || loading.value || historyClearing.value ||
      messages.value.some(message => message.receipts?.some(receipt => receipt.busy && receipt.confirming))) return
    const owner = sessionOwner.value
    const generation = authStore.getSessionGeneration()
    try {
      await showConfirmDialog({ title: '确认清空对话？',
        message: '清空此账号保存的 AI 对话后，电脑和手机将同步重置对话历史。',
        confirmButtonText: '清空', cancelButtonText: '取消' })
    } catch { return }
    if (disposed || owner !== sessionOwner.value || generation !== authStore.getSessionGeneration()) return
    const controller = new AbortController()
    const isCurrent = () => !disposed && !controller.signal.aborted && owner === sessionOwner.value && generation === authStore.getSessionGeneration()
    clearController = controller
    historyClearing.value = true
    historyRevision++
    historyController?.abort()
    historyController = undefined
    historyLoading.value = false
    try {
      const response = await aiAgentApi.clearHistory({ signal: controller.signal })
      if (!isCurrent()) return
      const payload = response?.data || response || {}
      if (!Number.isSafeInteger(payload.generation) || payload.generation < 0) throw new Error('清空未获服务器确认，请重试')
      const userId = authStore.user?.id
      for (const record of readLegacyAiOperationRecords(userId)) removeImportedAiOperationRecord(userId, record)
      resetConversation()
      if (Number.isSafeInteger(payload.generation)) historyGeneration.value = payload.generation
      historyLoaded = true
      showToast({ message: '保存的对话已清空', duration: 1000 })
    } catch (error) {
      if (isCurrent()) showToast(`清空失败，已保留对话：${error?.response?.data?.message || error?.message || '请重试'}`)
    } finally {
      if (isCurrent()) { historyClearing.value = false; clearController = undefined }
    }
  }

  watch(
    () => [props.visible, sessionOwner.value],
    ([val]) => {
      if (val) {
        if (!authStore.isAuthenticated || !authStore.permissionsLoaded) return
        avatarLoadError.value = false
        void loadHistory()
        scrollToBottom(false)
        nextTick(() => {
          adjustTextareaHeight()
        })
      }
    },
    { immediate: true }
  )
</script>

<style lang="scss">
  .ai-chat-popup {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background-color: var(--bg-primary, #ffffff);
    width: 100%;
    max-width: 100vw;
    box-sizing: border-box;
  }

  .ai-chat-container {
    display: flex;
    flex-direction: column;
    height: 100%;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    background-color: var(--bg-primary, #ffffff);
    color: var(--text-primary, #1e293b);
    overflow-x: hidden;
    overflow-y: hidden;
  }

  /* 顶栏 */
  .ai-chat-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 14px;
    background: var(--bg-secondary, #f8fafc);
    border-bottom: 1px solid var(--border-subtle, #e2e8f0);
    flex-shrink: 0;
    width: 100%;
    box-sizing: border-box;

    .header-left {
      display: flex;
      align-items: center;
      gap: 8px;

      .ai-avatar-badge {
        width: 32px;
        height: 32px;
        border-radius: var(--radius-sm);
        background: var(--color-primary);
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--color-on-primary);

        .ai-badge-icon {
          width: 18px;
          height: 18px;
        }
      }

      .header-titles {
        display: flex;
        flex-direction: column;

        .title-row {
          display: flex;
          align-items: center;
          gap: 6px;

          .main-title {
            font-size: 0.90625rem;
            font-weight: 600;
            color: var(--text-primary);
          }

          .online-tag {
            display: inline-flex;
            align-items: center;
            gap: 3px;
            font-size: 0.6875rem;
            color: var(--color-success-text);
            background: var(--color-success-bg);
            padding: 1px 5px;
            border-radius: var(--radius-sm);

            .dot {
              width: 5px;
              height: 5px;
              border-radius: 50%;
              background: var(--color-success);
            }
          }
        }

        .sub-title {
          font-size: 0.6875rem;
          color: var(--text-secondary);
        }
      }
    }

    .header-right {
      display: flex;
      align-items: center;
      gap: 8px;

      .header-btn {
        width: 30px;
        height: 30px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-subtle);
        background: var(--bg-secondary);
        color: var(--text-secondary);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background-color 0.2s ease, border-color 0.2s ease;

        &:active {
          background: var(--surface-active);
          border-color: var(--border-color);
        }

        &:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }

        .btn-icon {
          width: 15px;
          height: 15px;
        }

        &.close-btn {
          color: var(--text-primary, #1e293b);
        }
      }
    }
  }

  /* 消息流体区域（全宽适配，严防横向溢出） */
  .ai-chat-body {
    flex: 1;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow-y: auto;
    overflow-x: hidden;
    -webkit-overflow-scrolling: touch;
    padding: 12px 10px;
    background: var(--bg-primary, #ffffff);
  }

  /* 欢迎卡片 */
  .welcome-section {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 6px 2px;
    width: 100%;
    box-sizing: border-box;

    .welcome-card {
      background: var(--bg-secondary);
      border: 1px solid var(--surface-border);
      border-radius: var(--radius-md);
      padding: 14px 12px;
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      box-sizing: border-box;
      width: 100%;

      .welcome-icon-box {
        width: 40px;
        height: 40px;
        border-radius: var(--radius-sm);
        background: var(--color-primary-bg);
        color: var(--color-primary-text);
        display: flex;
        align-items: center;
        justify-content: center;
        margin-bottom: 8px;

        .welcome-icon {
          width: 22px;
          height: 22px;
        }
      }

      .welcome-title {
        font-size: 14.5px;
        font-weight: 600;
        color: var(--text-primary, #0f172a);
        margin: 0 0 4px 0;
      }

      .welcome-desc {
        font-size: 12px;
        color: var(--text-secondary, #64748b);
        line-height: 1.5;
        margin: 0;
      }
    }

    .quick-prompts-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--text-secondary);

      .label-icon {
        width: 14px;
        height: 14px;
        color: var(--color-primary);
      }
    }

    .quick-prompts-grid {
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: 100%;
      box-sizing: border-box;

      .quick-prompt-chip {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 10px;
        border-radius: var(--radius-sm);
        border: 1px solid var(--border-subtle);
        background: var(--bg-secondary);
        color: var(--text-primary);
        font-size: 0.78125rem;
        text-align: left;
        cursor: pointer;
        transition: background-color 0.2s ease, border-color 0.2s ease, transform 0.2s ease;
        width: 100%;
        box-sizing: border-box;

        &:active {
          background: var(--color-primary-bg);
          border-color: color-mix(in srgb, var(--color-primary) 45%, var(--border-subtle));
          color: var(--color-primary-active, var(--color-primary-text));
          transform: translateY(1px);
        }

        .chip-badge {
          font-size: 0.6875rem;
          font-weight: 600;
          color: var(--color-primary-text);
          background: var(--color-primary-bg);
          padding: 2px 5px;
          border-radius: var(--radius-sm);
          flex-shrink: 0;
        }

        .chip-text {
          flex: 1;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .chip-arrow {
          width: 13px;
          height: 13px;
          color: var(--text-disabled);
          flex-shrink: 0;
        }
      }
    }
  }

  /* 消息行排版（页面宽度保持在视口内） */
  .message-stream {
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow-x: hidden;

    .message-row {
      display: flex;
      gap: 8px;
      align-items: flex-start;
      width: 100%;
      max-width: 100%;
      box-sizing: border-box;
      overflow-x: hidden;

      &.is-user {
        justify-content: flex-end;

        .message-bubble-wrap {
          align-items: flex-end;
          max-width: 85%;
        }

        .message-bubble {
          background: var(--color-primary);
          color: var(--color-on-primary);
          border-radius: var(--radius-md) var(--radius-md) 2px var(--radius-md);
        }

        .msg-time {
          text-align: right;
        }
      }

      &.is-assistant {
        justify-content: flex-start;

        .message-bubble-wrap {
          align-items: flex-start;
          flex: 1;
          width: calc(100% - 36px);
          max-width: calc(100% - 36px);
          min-width: 0;
          box-sizing: border-box;
        }

        .message-bubble {
          width: 100%;
          box-sizing: border-box;
          background: var(--bg-secondary, #f8fafc);
          color: var(--text-primary, #0f172a);
          border: 1px solid var(--border-subtle, #e2e8f0);
          border-radius: var(--radius-md) var(--radius-md) var(--radius-md) 2px;
        }

        .msg-time {
          text-align: left;
        }
      }

      &.is-error-msg {
        .message-bubble {
          background: var(--color-error-bg);
          border-color: color-mix(in srgb, var(--color-error) 28%, var(--border-subtle));
          color: var(--color-error-text);
        }
      }

      .msg-avatar {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;

        svg {
          width: 16px;
          height: 16px;
        }

        &.ai-avatar {
          background: var(--color-primary);
          color: var(--color-on-primary);
        }

        &.user-avatar {
          background: var(--color-primary);
          color: var(--color-on-primary);
          font-size: 0.8125rem;
          font-weight: 600;
          user-select: none;

          .avatar-img {
            width: 100%;
            height: 100%;
            object-fit: cover;
            border-radius: 50%;
            display: block;
          }

          .avatar-initial {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 100%;
            height: 100%;
            line-height: 1;
            color: var(--color-on-primary);
          }
        }
      }

      .message-bubble-wrap {
        display: flex;
        flex-direction: column;
        box-sizing: border-box;

        .msg-meta-bar {
          display: flex;
          align-items: center;
          gap: 4px;
          margin-bottom: 2px;
          padding-right: 2px;
        }

        .meta-sender-tag {
          font-size: 0.6875rem;
          font-weight: 500;
          color: var(--text-tertiary);
          line-height: 1.2;
        }

        .tool-receipt-badge {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 0.6875rem;
          color: var(--color-primary-text);
          background: var(--color-primary-bg);
          border: 1px solid color-mix(in srgb, var(--color-primary) 30%, var(--border-subtle));
          padding: 3px 8px;
          border-radius: var(--radius-sm);
          margin-bottom: 6px;
          max-width: 100%;
          box-sizing: border-box;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;

          .tool-svg-icon {
            width: 13px;
            height: 13px;
            color: var(--color-primary-text);
            flex-shrink: 0;
          }

          .tool-text {
            font-weight: 500;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
        }

        .message-bubble {
          padding: 9px 11px;
          font-size: 13.5px;
          line-height: 1.5;
          word-break: break-word;
          overflow-wrap: anywhere;
          box-shadow: none;
          max-width: 100%;
          box-sizing: border-box;

          .error-msg-layout {
            display: flex;
            align-items: center;
            gap: 6px;

            .error-icon {
              width: 16px;
              height: 16px;
              color: #dc2626;
              flex-shrink: 0;
            }
          }

          .user-text-content {
            white-space: pre-wrap;
            word-break: break-word;
            overflow-wrap: anywhere;
          }
        }

        .msg-time {
          font-size: 10px;
          color: var(--text-tertiary, #94a3b8);
          margin-top: 3px;
          padding: 0 2px;
        }
      }
    }

    /* 思考态 */
    .thinking-row {
      .thinking-bubble {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 12px;

        .thinking-dots {
          display: inline-flex;
          align-items: center;
          gap: 3px;

          span {
            width: 5px;
            height: 5px;
            background: var(--color-primary);
            border-radius: 50%;
            animation: dotBounce 1.4s infinite ease-in-out both;

            &:nth-child(1) {
              animation-delay: -0.32s;
            }
            &:nth-child(2) {
              animation-delay: -0.16s;
            }
          }
        }

        .thinking-label {
          font-size: 0.75rem;
          color: var(--text-tertiary);
        }
      }
    }
  }

  @keyframes dotBounce {
    0%,
    80%,
    100% {
      transform: scale(0);
      opacity: 0.5;
    }
    40% {
      transform: scale(1);
      opacity: 1;
    }
  }

  /* Markdown 排版（段落换行，表格在气泡内独立滚动） */
  .markdown-content {
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
    overflow-x: hidden;
    word-break: break-word;
    overflow-wrap: anywhere;

    .md-p {
      margin: 0 0 6px 0;
      line-height: 1.5;
      word-break: break-word;
      overflow-wrap: anywhere;
      &:last-child {
        margin-bottom: 0;
      }
    }

    .md-inline-code {
      background: var(--ds-black-soft);
      padding: 1px 4px;
      border-radius: var(--radius-sm);
      font-family: monospace;
      font-size: 0.75rem;
      color: var(--color-primary-text);
      word-break: break-all;
      white-space: pre-wrap;
    }

    /* 代码块：自动换行，禁止横向溢出 */
    .md-code-block {
      background: #0f172a;
      color: #f8fafc;
      padding: 8px 10px;
      border-radius: var(--radius-md);
      font-family: monospace;
      font-size: 0.75rem;
      line-height: 1.4;
      margin: 6px 0;
      white-space: pre-wrap;
      word-break: break-all;
      overflow-x: hidden;
      max-width: 100%;
      box-sizing: border-box;
    }

    /* 多列表格保留可读列宽，横向滚动由包装层承接 */
    .md-table-wrap {
      display: block;
      width: 100%;
      min-width: 0;
      max-width: 100%;
      margin: 6px 0;
      border: 1px solid var(--border-subtle, #e2e8f0);
      border-radius: var(--radius-md);
      overflow-x: auto;
      overflow-y: hidden;
      overscroll-behavior-x: contain;
      -webkit-overflow-scrolling: touch;
      box-sizing: border-box;

      .md-table {
        width: max-content;
        min-width: 100%;
        table-layout: auto;
        border-collapse: collapse;
        font-size: 11px;
        line-height: 1.35;

        th,
        td {
          min-width: 8em;
          max-width: 20em;
          padding: 5px 6px;
          border-bottom: 1px solid var(--border-subtle, #e2e8f0);
          white-space: normal;
          word-break: normal;
          overflow-wrap: normal;
          vertical-align: top;
          font-variant-numeric: tabular-nums;
        }

        th {
          background: var(--bg-secondary, #f1f5f9);
          color: var(--text-primary, #0f172a);
          font-weight: 600;
          text-align: left;
          white-space: nowrap;
        }

        .md-inline-code {
          white-space: nowrap;
          word-break: normal;
          overflow-wrap: normal;
        }

        tr:last-child td {
          border-bottom: none;
        }
      }
    }

    .md-ul,
    .md-ol {
      margin: 5px 0;
      padding-left: 16px;

      li {
        margin-bottom: 3px;
        word-break: break-word;
        overflow-wrap: anywhere;
      }
    }

    .md-quote {
      margin: 5px 0;
      padding: 5px 8px;
      border-left: 3px solid var(--color-primary);
      background: color-mix(in srgb, var(--color-primary) 5%, transparent);
      color: var(--text-secondary);
      font-size: 0.75rem;
      word-break: break-word;
      overflow-wrap: anywhere;
    }

    .md-link {
      color: var(--color-primary-text);
      text-decoration: underline;
      word-break: break-all;
    }

    .md-h1,
    .md-h2,
    .md-h3,
    .md-h4 {
      margin: 6px 0 3px 0;
      font-weight: 600;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .md-h1 {
      font-size: 15px;
    }
    .md-h2 {
      font-size: 14px;
    }
    .md-h3 {
      font-size: 13px;
    }
    .md-h4 {
      font-size: 12.5px;
    }
  }

  /* 底栏输入区 */
  .ai-chat-footer {
    padding: 8px 12px;
    background: var(--bg-secondary, #f8fafc);
    border-top: 1px solid var(--border-subtle, #e2e8f0);
    flex-shrink: 0;
    width: 100%;
    box-sizing: border-box;

    .input-container {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      background: var(--bg-secondary, #ffffff);
      border: 1px solid var(--border-subtle, #cbd5e1);
      border-radius: var(--radius-sm);
      padding: 3px 5px 3px 12px;
      transition: border-color 0.2s ease;
      width: 100%;
      box-sizing: border-box;

      &:focus-within {
        border-color: var(--color-primary);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-primary) 15%, transparent);
      }

      .chat-textarea {
        flex: 1;
        border: none;
        outline: none;
        background: transparent;
        font-size: 13px;
        line-height: 20px;
        color: var(--text-primary, #0f172a);
        resize: none;
        padding: 6px 0;
        max-height: 90px;

        &::placeholder {
          color: var(--text-tertiary, #94a3b8);
          font-size: 12.5px;
        }
      }

      .send-btn {
        width: 32px;
        height: 32px;
        border-radius: var(--radius-sm);
        border: none;
        background: var(--bg-tertiary);
        color: var(--text-disabled);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: not-allowed;
        transition: background-color 0.2s cubic-bezier(0.22, 1, 0.36, 1), color 0.2s;
        flex-shrink: 0;

        .send-icon {
          width: 16px;
          height: 16px;
        }

        &.can-send {
          background: var(--color-primary);
          color: var(--color-on-primary);
          cursor: pointer;
          box-shadow: none;

          &:active {
            opacity: 0.88;
          }
        }
      }
    }
  }

  .msg-action-bar {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px dashed var(--border-subtle, #e2e8f0);
    display: flex;
    justify-content: flex-start;

    .msg-nav-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 5px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--surface-border);
      background: var(--color-primary-bg);
      color: var(--color-primary-text);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 0.2s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.2s;

      &:active {
        background: var(--surface-active);
      }

      .nav-arrow-icon {
        width: 13px;
        height: 13px;
      }
    }
  }

  .tool-receipts {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;

    .tool-receipt {
      padding: 8px;
      border: 1px solid var(--border-subtle, #e2e8f0);
      border-radius: var(--radius-md);
      background: var(--bg-secondary, #f8fafc);
      font-size: 12px;
      line-height: 1.5;
      word-break: break-word;
    }
    .tool-receipt-badge {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      white-space: normal;
      margin-bottom: 4px;
    }
    .tool-state {
      font-weight: 600;
    }
    .is-failed .tool-state {
      color: var(--color-danger, #b91c1c);
    }
    .is-draft .tool-state,
    .is-pending .tool-state {
      color: var(--color-warning-text, #92400e);
    }
    .tool-receipt-message,
    .tool-record-id {
      margin: 4px 0;
    }
    .tool-preview-facts {
      margin: 6px 0;
      div {
        display: flex;
        gap: 6px;
        padding: 2px 0;
      }
      dt {
        min-width: 60px;
        color: var(--text-secondary, #64748b);
      }
      dd {
        margin: 0;
      }
    }
    .tool-receipt-error {
      color: var(--color-danger, #b91c1c);
      margin: 6px 0;
    }
    .tool-confirm-btn {
      font-weight: 600;
    }
    button:disabled {
      cursor: default;
      opacity: 0.55;
    }
    .msg-nav-btn,
    .tool-confirm-btn {
      min-height: 36px;
      margin-top: 6px;
      margin-right: 6px;
      padding: 6px 10px;
      border: 1px solid var(--border-subtle, #cbd5e1);
      border-radius: var(--radius-sm);
      background: var(--bg-primary, #fff);
      color: var(--color-primary, #2563eb);
      font-size: 12px;
      cursor: pointer;
    }
  }

  .ai-chat-popup .history-controls {
    margin-bottom: 10px;
    font-size: 12px;
    line-height: 1.5;

    p {
      margin: 4px 0;
    }
    .history-status {
      color: var(--text-secondary, #64748b);
    }
    .history-error {
      color: var(--color-danger, #b91c1c);
      margin-bottom: 8px;
    }
  }

  .ai-chat-popup .history-controls button,
  .ai-chat-popup .history-message-refresh {
    min-height: 36px;
    padding: 6px 10px;
    border: 1px solid var(--border-subtle, #cbd5e1);
    border-radius: var(--radius-sm);
    background: var(--bg-primary, #fff);
    color: var(--color-primary, #2563eb);
    font-size: 12px;
    cursor: pointer;
    &:disabled {
      cursor: default;
      opacity: 0.55;
    }
  }
</style>
