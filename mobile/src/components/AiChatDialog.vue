<template>
  <Popup
    :show="visible"
    position="bottom"
    round
    :style="{ height: '86vh' }"
    @update:show="emit('update:visible', $event)"
  >
    <div class="mobile-kacon-agent">
      <header class="m-agent-header">
        <div class="m-header-left">
          <span class="m-title">Kacon ERP 智能助手</span>
          <span class="m-badge">MES 直连</span>
        </div>
        <div class="m-header-actions">
          <button
            type="button"
            class="m-icon-btn"
            @click="showSessionList = !showSessionList"
          >
            {{ showSessionList ? '返回对话' : `记录(${sessions.length})` }}
          </button>
          <button
            type="button"
            class="m-icon-btn"
            :disabled="loading"
            @click="handleNewChat"
          >
            + 新建
          </button>
          <button type="button" class="m-icon-btn" @click="emit('update:visible', false)">
            关闭
          </button>
        </div>
      </header>

      <div v-if="showSessionList" class="m-session-panel">
        <div v-if="sessions.length === 0" class="m-session-empty">暂无历史对话记录</div>
        <div
          v-for="item in sessions"
          :key="item.generation"
          class="m-session-item"
          :class="{ 'is-active': item.generation === activeGeneration }"
          @click="handleSelectSession(item.generation)"
        >
          <div class="m-session-main">
            <span class="m-session-title">{{ item.title }}</span>
            <span class="m-session-meta">
              {{ item.messageCount > 0 ? `${item.messageCount} 条` : '新会话' }}
            </span>
          </div>
          <button
            type="button"
            class="m-session-del"
            @click.stop="handleDeleteSession(item)"
          >
            删除
          </button>
        </div>
      </div>

      <div v-show="!showSessionList" ref="scrollRef" class="m-thread-scroll">
        <div v-if="hasMore" class="m-load-more">
          <button
            type="button"
            class="m-link-btn"
            :disabled="historyLoading"
            @click="handleLoadMore"
          >
            {{ historyLoading ? '加载中…' : '加载更早记录' }}
          </button>
        </div>

        <div v-if="historyError" class="m-error-bar">
          <span>{{ historyError }}</span>
          <button type="button" class="m-link-btn" @click="loadHistory(false)">重试</button>
        </div>

        <div v-if="messages.length === 0 && !historyLoading" class="m-welcome">
          <div class="m-welcome-title">你好，我是 Kacon ERP 智能助手</div>
          <p class="m-welcome-desc">
            已直连 MES 业务库，支持自由查询销售、库存、生产计划与受控业务操作。
          </p>
          <div class="m-starter-list">
            <button
              v-for="item in starterPrompts"
              :key="item.title"
              type="button"
              class="m-starter-item"
              :disabled="loading"
              @click="handleSend(item.prompt)"
            >
              <span class="m-starter-title">{{ item.title }}</span>
              <span class="m-starter-text">{{ item.prompt }}</span>
            </button>
          </div>
        </div>

        <div v-else class="m-message-list">
          <div
            v-for="msg in messages"
            :key="msg.id"
            class="m-msg-row"
            :class="[msg.role === 'user' ? 'is-user' : 'is-assistant', { 'is-failed': msg.failed }]"
          >
            <div
              v-if="msg.role === 'assistant' && msg.toolSteps?.length"
              class="m-trace-box"
              :class="{ 'is-expanded': isTraceExpanded(msg) }"
            >
              <button type="button" class="m-trace-toggle" @click="toggleTrace(msg)">
                <span class="m-trace-ticker">
                  <Transition name="m-trace-roll" mode="out-in">
                    <span :key="traceTickerKey(msg)" class="m-trace-line">
                      {{ traceTickerText(msg) }}
                    </span>
                  </Transition>
                </span>
                <span class="m-trace-arrow">{{ isTraceExpanded(msg) ? '收起' : '展开' }}</span>
              </button>
              <div v-if="isTraceExpanded(msg)" class="m-trace-steps">
                <div v-for="(step, idx) in msg.toolSteps" :key="step.id || idx" class="m-step-item">
                  <div class="m-step-head">
                    <span
                      class="m-step-tag"
                      :class="step.running ? 'running' : step.ok ? 'ok' : 'fail'"
                    >
                      {{ step.running ? '执行中' : step.ok ? '成功' : '失败' }}
                    </span>
                    <span class="m-step-name">{{ step.title || step.name }}</span>
                  </div>
                  <div v-if="step.summary" class="m-step-summary">{{ step.summary }}</div>
                  <pre v-if="step.preview?.sql" class="m-sql-code"><code>{{ step.preview.sql }}</code></pre>
                </div>
              </div>
            </div>

            <div
              v-if="msg.streaming && !msg.content && (!msg.toolSteps || msg.toolSteps.length === 0)"
              class="m-thinking"
            >
              {{ msg.statusText || '正在检索 ERP 数据并分析计算…' }}
            </div>

            <div v-if="msg.role === 'user' || msg.content" class="m-bubble">
              <div v-if="msg.role === 'user'" class="m-user-text">{{ msg.content }}</div>
              <div
                v-else
                class="m-md-body"
                @click="handleMarkdownClick"
                v-html="parseMarkdownToHtml(msg.content)"
              />
            </div>

            <div v-if="msg.pendingOperations?.length" class="m-sql-list">
              <div
                v-for="op in msg.pendingOperations"
                :key="op.operationId"
                class="m-sql-card"
              >
                <div class="m-sql-head">
                  <span class="m-sql-op">{{ op.operation || 'WRITE' }}</span>
                  <span class="m-sql-title">管理员写 SQL 确认</span>
                  <span class="m-sql-status">{{ statusLabel(op.status) }}</span>
                </div>
                <div v-if="op.reason" class="m-sql-meta">原因：{{ op.reason }}</div>
                <pre class="m-sql-code"><code>{{ op.sql }}</code></pre>
                <div v-if="op.status === 'pending'" class="m-sql-actions">
                  <button
                    type="button"
                    class="m-btn-primary"
                    :disabled="Boolean(actionBusy[op.operationId])"
                    @click="handleConfirmSql(op)"
                  >
                    {{ actionBusy[op.operationId] === 'confirm' ? '执行中…' : '确认执行' }}
                  </button>
                  <button
                    type="button"
                    class="m-btn-plain"
                    :disabled="Boolean(actionBusy[op.operationId])"
                    @click="handleCancelSql(op)"
                  >
                    取消
                  </button>
                </div>
                <div v-else-if="op.status === 'completed' && op.result" class="m-sql-receipt">
                  已执行，影响 {{ op.result.affectedRows ?? 0 }} 行
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <footer class="m-composer">
        <input
          v-model="draft"
          type="text"
          class="m-input"
          placeholder="输入业务问题…"
          :disabled="loading"
          @keydown.enter.prevent="handleSend()"
        />
        <button
          v-if="loading"
          type="button"
          class="m-stop-btn"
          @click="stopGeneration"
        >
          停止
        </button>
        <button
          v-else
          type="button"
          class="m-send-btn"
          :disabled="!draft.trim()"
          @click="handleSend()"
        >
          发送
        </button>
      </footer>
    </div>
  </Popup>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Popup, showConfirmDialog, showFailToast, showSuccessToast } from 'vant'
import { aiAgentApi } from '@/api/modules/aiAgent'
import { useAuthStore } from '@/stores/auth'
import parseMarkdownToHtml from '@/utils/markdownRenderer'

const props = defineProps({
  visible: {
    type: Boolean,
    default: false,
  },
})

const emit = defineEmits(['update:visible'])

const router = useRouter()
const authStore = useAuthStore()
const scrollRef = ref(null)
const messages = ref([])
const sessions = ref([])
const activeGeneration = ref(null)
const showSessionList = ref(false)
const draft = ref('')
const loading = ref(false)
const historyLoading = ref(false)
const historyLoaded = ref(false)
const historyError = ref('')
const hasMore = ref(false)
const nextCursor = ref(null)
const expandedTraces = ref({})
const actionBusy = ref({})
let activeAbortController = null

const starterPrompts = [
  { title: '型号销售与销售额', prompt: 'HRF-HD62YB MR 帮我看看销售和销售额' },
  { title: '当前排产产品清单', prompt: '查一下现在有哪些产品在排产，按产品汇总计划数量' },
  { title: '低库存预警物料', prompt: '帮我查一下当前库存低于安全库存的前 20 条物料' },
]

function makeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `m-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
}

function isAbortError(err) {
  return (
    err?.name === 'CanceledError' ||
    err?.name === 'AbortError' ||
    err?.code === 'ERR_CANCELED' ||
    err?.code === 'ABORT_ERR'
  )
}

function normalizeMessage(raw) {
  const id = String(raw.id || makeId())
  return {
    id,
    traceKey: String(raw.traceKey || raw.clientMessageId || id),
    role: raw.role === 'user' ? 'user' : 'assistant',
    content: String(raw.content || ''),
    model: raw.model || null,
    toolSteps: Array.isArray(raw.toolSteps) ? raw.toolSteps : [],
    pendingOperations: Array.isArray(raw.pendingOperations) ? raw.pendingOperations : [],
    streaming: Boolean(raw.streaming),
    statusText: raw.statusText || '',
    failed: Boolean(raw.failed),
  }
}

function scrollToBottom() {
  const applyScroll = () => {
    const el = scrollRef.value
    if (el) el.scrollTop = el.scrollHeight
  }
  applyScroll()
  nextTick(() => {
    applyScroll()
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        applyScroll()
        requestAnimationFrame(applyScroll)
      })
    }
  })
}

function statusLabel(status) {
  if (status === 'pending') return '待确认'
  if (status === 'completed') return '已执行'
  if (status === 'cancelled') return '已取消'
  if (status === 'expired') return '已过期'
  return status || '未知'
}

function hasRunningStep(steps) {
  return Array.isArray(steps) && steps.some((s) => s.running === true)
}

function latestStep(steps) {
  if (!Array.isArray(steps) || !steps.length) return null
  const running = [...steps].reverse().find((s) => s.running)
  return running || steps[steps.length - 1]
}

function totalDurationMs(steps) {
  if (!Array.isArray(steps)) return 0
  return steps.reduce((sum, s) => sum + Number(s.durationMs || 0), 0)
}

function traceTickerKey(msg) {
  const steps = msg?.toolSteps || []
  const current = latestStep(steps)
  if (msg?.streaming && (hasRunningStep(steps) || !msg.content)) {
    return `run-${steps.length}-${current?.id || ''}-${current?.running ? 1 : 0}`
  }
  return `done-${steps.length}-${totalDurationMs(steps)}`
}

function traceTickerText(msg) {
  const steps = msg?.toolSteps || []
  const current = latestStep(steps)
  const title = current?.title || current?.name || 'ERP 工具'
  if (msg?.streaming && hasRunningStep(steps)) {
    return `第 ${steps.length} 步：${title}…`
  }
  if (msg?.streaming && !msg.content) {
    return `已完成 ${steps.length} 步：${title}`
  }
  return `已调用 ${steps.length} 项 ERP 工具（${totalDurationMs(steps)} ms）`
}

function isTraceExpanded(msg) {
  const key = String(msg?.traceKey || msg?.id || '')
  return Boolean(expandedTraces.value[key])
}

function toggleTrace(msg) {
  const key = String(msg?.traceKey || msg?.id || '')
  if (!key) return
  expandedTraces.value = { ...expandedTraces.value, [key]: !expandedTraces.value[key] }
}

function stopGeneration() {
  if (activeAbortController) {
    activeAbortController.abort()
    activeAbortController = null
  }
}

function handleMarkdownClick(event) {
  const link = event.target?.closest?.('a[data-internal-route="true"]')
  if (!link) return
  const href = link.getAttribute('href')
  if (href && href.startsWith('/')) {
    event.preventDefault()
    emit('update:visible', false)
    router.push(href)
  }
}

async function loadSessions() {
  try {
    const res = await aiAgentApi.listSessions({ limit: 50 })
    const data = res?.data ?? res ?? {}
    const list = Array.isArray(data.sessions) ? data.sessions : []
    sessions.value = list
    if (activeGeneration.value === null) {
      activeGeneration.value =
        Number(data.activeGeneration || data.currentGeneration) || (list[0]?.generation ?? null)
    }
  } catch {
    // ignore transient list failure
  }
}

async function handleLoadMore() {
  const el = scrollRef.value
  const prevHeight = el ? el.scrollHeight : 0
  const prevTop = el ? el.scrollTop : 0
  await loadHistory(true)
  nextTick(() => {
    const container = scrollRef.value
    if (container) {
      container.scrollTop = Math.max(0, container.scrollHeight - prevHeight + prevTop)
    }
  })
}

async function loadHistory(append = false, generation = null) {
  if (historyLoading.value) return
  historyLoading.value = true
  historyError.value = ''
  const targetGen = generation !== null ? Number(generation) : activeGeneration.value
  try {
    const params = { limit: 30 }
    if (Number.isFinite(targetGen) && targetGen > 0) params.generation = targetGen
    if (append && nextCursor.value) params.beforeId = nextCursor.value
    const res = await aiAgentApi.getHistory(params)
    const data = res?.data ?? res ?? {}
    if (data.generation) activeGeneration.value = Number(data.generation)
    const rows = Array.isArray(data.messages) ? data.messages.map(normalizeMessage) : []
    if (append) {
      const seen = new Set(messages.value.map((m) => m.id))
      messages.value = [...rows.filter((m) => !seen.has(m.id)), ...messages.value]
    } else {
      messages.value = rows
      scrollToBottom()
    }
    hasMore.value = Boolean(data.hasMore)
    nextCursor.value = data.nextCursor || null
    historyLoaded.value = true
  } catch (err) {
    historyError.value = err?.response?.data?.message || err?.message || '历史加载失败'
  } finally {
    historyLoading.value = false
  }
}

async function handleSelectSession(gen) {
  const target = Number(gen)
  if (!Number.isFinite(target) || target <= 0) return
  showSessionList.value = false
  if (target === activeGeneration.value && historyLoaded.value) {
    scrollToBottom()
    return
  }
  stopGeneration()
  activeGeneration.value = target
  const matched = sessions.value.find((s) => s.generation === target)
  if (matched?.isDraft && Number(matched.messageCount || 0) === 0) {
    messages.value = []
    hasMore.value = false
    nextCursor.value = null
    historyLoaded.value = true
    return
  }
  await loadHistory(false, target)
}

async function handleSend(customText) {
  const text = String(typeof customText === 'string' ? customText : draft.value).trim()
  if (!text || loading.value) return
  if (typeof customText !== 'string') draft.value = ''

  const clientMessageId = makeId()
  const userMsg = normalizeMessage({ id: clientMessageId, role: 'user', content: text })
  const assistantMsg = normalizeMessage({
    id: makeId(),
    role: 'assistant',
    content: '',
    streaming: true,
    statusText: '正在思考分析…',
  })
  messages.value.push(userMsg, assistantMsg)
  const liveAssistant = messages.value[messages.value.length - 1]
  const liveUser = messages.value[messages.value.length - 2]

  const controller = new AbortController()
  activeAbortController = controller
  loading.value = true
  scrollToBottom()

  try {
    const payload = { message: text, clientMessageId }
    if (Number.isFinite(activeGeneration.value) && activeGeneration.value > 0) {
      payload.generation = activeGeneration.value
    }
    const data = await aiAgentApi.chatStream(
      payload,
      {
        signal: controller.signal,
        onEvent: (evt) => {
          if (!evt || typeof evt !== 'object') return
          if (evt.type === 'tool_start' && evt.step) {
            liveAssistant.statusText = `正在执行：${evt.step.title || evt.step.name}`
            liveAssistant.toolSteps = [
              ...liveAssistant.toolSteps.filter((s) => s.id !== evt.step.id),
              { ...evt.step, running: true, ok: true },
            ]
            scrollToBottom()
          } else if (evt.type === 'tool_end' && evt.step) {
            const idx = liveAssistant.toolSteps.findIndex((s) => s.id === evt.step.id)
            const doneStep = { ...evt.step, running: false }
            if (idx >= 0) {
              const nextSteps = [...liveAssistant.toolSteps]
              nextSteps[idx] = doneStep
              liveAssistant.toolSteps = nextSteps
            } else {
              liveAssistant.toolSteps = [...liveAssistant.toolSteps, doneStep]
            }
          } else if (evt.type === 'reply_chunk' && typeof evt.delta === 'string') {
            liveAssistant.statusText = ''
            liveAssistant.content += evt.delta
            scrollToBottom()
          }
        },
      }
    )

    if (data?.generation) activeGeneration.value = Number(data.generation)
    if (data?.userMessageId) liveUser.id = String(data.userMessageId)
    if (data?.assistantMessageId) liveAssistant.id = String(data.assistantMessageId)
    liveAssistant.content = data?.reply || liveAssistant.content || '已完成查询。'
    liveAssistant.model = data?.model || null
    if (Array.isArray(data?.toolSteps)) liveAssistant.toolSteps = data.toolSteps
    if (Array.isArray(data?.pendingOperations)) liveAssistant.pendingOperations = data.pendingOperations
    liveAssistant.streaming = false
    liveAssistant.statusText = ''
    void loadSessions()
  } catch (err) {
    liveAssistant.streaming = false
    liveAssistant.statusText = ''
    liveAssistant.toolSteps = liveAssistant.toolSteps.map((s) =>
      s.running ? { ...s, running: false, ok: false, summary: '已中断' } : s
    )
    if (isAbortError(err)) {
      liveAssistant.content = liveAssistant.content
        ? `${liveAssistant.content}\n\n*（已手动停止生成）*`
        : '已停止本次生成。'
      liveAssistant.failed = true
    } else {
      const msg = err?.response?.data?.message || err?.message || 'AI 服务暂时不可用，请稍后重试'
      liveAssistant.content = `处理异常：${msg}`
      liveAssistant.failed = true
    }
  } finally {
    if (activeAbortController === controller) activeAbortController = null
    loading.value = false
    scrollToBottom()
  }
}

async function handleNewChat() {
  stopGeneration()
  showSessionList.value = false
  try {
    const res = await aiAgentApi.createSession()
    const data = res?.data ?? res ?? {}
    const nextGen = Number(data.generation) || 1
    activeGeneration.value = nextGen
    messages.value = []
    hasMore.value = false
    nextCursor.value = null
    historyLoaded.value = true
    sessions.value = [
      { generation: nextGen, title: '新对话', messageCount: 0, isDraft: true },
      ...sessions.value.filter(
        (s) => s.generation !== nextGen && !(s.isDraft && Number(s.messageCount || 0) === 0)
      ),
    ]
    showSuccessToast('已开启新对话')
  } catch (err) {
    showFailToast(err?.response?.data?.message || err?.message || '新建对话失败')
  }
}

async function handleDeleteSession(item) {
  if (!item?.generation) return
  if (Number(item.messageCount || 0) > 0) {
    try {
      await showConfirmDialog({
        title: '删除对话记录',
        message: `确定删除「${item.title}」吗？删除后不可恢复。`,
      })
    } catch {
      return
    }
  }
  if (loading.value && activeGeneration.value === item.generation) {
    stopGeneration()
  }
  try {
    const res = await aiAgentApi.deleteSession(item.generation)
    const data = res?.data ?? res ?? {}
    const wasActive = activeGeneration.value === item.generation
    sessions.value = sessions.value.filter((s) => s.generation !== item.generation)
    if (wasActive) {
      if (sessions.value.length > 0) {
        const next = sessions.value[0]
        activeGeneration.value = next.generation
        if (next.isDraft && Number(next.messageCount || 0) === 0) {
          messages.value = []
          hasMore.value = false
          nextCursor.value = null
        } else {
          await loadHistory(false, next.generation)
        }
      } else {
        activeGeneration.value = Number(data.activeGeneration) || null
        messages.value = []
        hasMore.value = false
        nextCursor.value = null
      }
    }
    showSuccessToast('已删除')
  } catch (err) {
    showFailToast(err?.response?.data?.message || err?.message || '删除失败')
  }
}

function patchOperation(opId, patch) {
  for (const msg of messages.value) {
    for (const op of msg.pendingOperations || []) {
      if (op.operationId === opId) Object.assign(op, patch)
    }
  }
}

async function handleConfirmSql(op) {
  if (!op?.operationId || actionBusy.value[op.operationId]) return
  actionBusy.value = { ...actionBusy.value, [op.operationId]: 'confirm' }
  try {
    const res = await aiAgentApi.confirmOperation(op.operationId, op.confirmationToken)
    const data = res?.data ?? res ?? {}
    patchOperation(op.operationId, {
      status: data.status || 'completed',
      result: data,
      confirmationToken: undefined,
    })
    showSuccessToast(`已执行，影响 ${data.affectedRows ?? 0} 行`)
  } catch (err) {
    showFailToast(err?.response?.data?.message || err?.message || '确认执行失败')
  } finally {
    const next = { ...actionBusy.value }
    delete next[op.operationId]
    actionBusy.value = next
  }
}

async function handleCancelSql(op) {
  if (!op?.operationId || actionBusy.value[op.operationId]) return
  actionBusy.value = { ...actionBusy.value, [op.operationId]: 'cancel' }
  try {
    await aiAgentApi.cancelOperation(op.operationId)
    patchOperation(op.operationId, { status: 'cancelled', confirmationToken: undefined })
    showSuccessToast('已取消')
  } catch (err) {
    showFailToast(err?.response?.data?.message || err?.message || '取消失败')
  } finally {
    const next = { ...actionBusy.value }
    delete next[op.operationId]
    actionBusy.value = next
  }
}

watch(
  () => props.visible,
  async (open) => {
    if (!open) return
    showSessionList.value = false
    if (!historyLoaded.value) {
      await loadSessions()
      await loadHistory(false, activeGeneration.value)
    } else {
      void loadSessions()
      scrollToBottom()
    }
  },
  { immediate: true }
)

watch(
  () => authStore.user?.id,
  () => {
    stopGeneration()
    messages.value = []
    sessions.value = []
    activeGeneration.value = null
    showSessionList.value = false
    historyLoaded.value = false
    hasMore.value = false
    nextCursor.value = null
  }
)
</script>

<style scoped>
.mobile-kacon-agent {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--color-bg-page, #f7f8fa);
  color: var(--color-text-primary, #1f2937);
}

.m-agent-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid var(--color-border-base, #e5e7eb);
  background: var(--color-bg-base, #ffffff);
}

.m-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.m-title {
  font-size: 15px;
  font-weight: 600;
}

.m-badge {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--color-border-base, #e4e4e7);
  background: var(--color-bg-page, #f4f4f5);
  color: var(--color-text-secondary, #52525b);
}

.m-header-actions {
  display: flex;
  gap: 8px;
}

.m-icon-btn {
  border: 1px solid var(--color-border-base, #d1d5db);
  background: transparent;
  color: inherit;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12px;
}

.m-thread-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px;
}

.m-session-panel {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.m-session-empty {
  padding: 24px 0;
  text-align: center;
  font-size: 13px;
  color: var(--color-text-secondary, #6b7280);
}

.m-session-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--color-border-base, #e5e7eb);
  background: var(--color-bg-base, #ffffff);
  color: var(--color-text-primary, #1f2937);
  text-align: left;
}

.m-session-item.is-active {
  border-color: var(--color-primary, #18181b);
  background: var(--color-bg-hover, #f4f4f5);
}

.m-session-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.m-session-title {
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.m-session-meta {
  font-size: 11px;
  color: var(--color-text-secondary, #6b7280);
}

.m-session-del {
  flex-shrink: 0;
  border: 1px solid var(--color-danger, #dc2626);
  background: var(--color-danger, #dc2626);
  color: #ffffff;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 500;
}

.m-load-more {
  text-align: center;
  margin-bottom: 10px;
}

.m-link-btn {
  border: none;
  background: transparent;
  color: var(--color-text-secondary, #52525b);
  font-size: 12px;
}

.m-error-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 10px;
  margin-bottom: 10px;
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.1);
  color: #dc2626;
  font-size: 12px;
}

.m-welcome {
  padding: 16px 4px;
}

.m-welcome-title {
  font-size: 17px;
  font-weight: 600;
  margin-bottom: 6px;
}

.m-welcome-desc {
  font-size: 13px;
  color: var(--text-secondary, #6b7280);
  margin: 0 0 14px;
  line-height: 1.5;
}

.m-starter-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.m-starter-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--color-border-base, #e5e7eb);
  background: var(--color-bg-base, #ffffff);
  color: var(--color-text-primary, #1f2937);
  text-align: left;
}

.m-starter-title {
  font-size: 13px;
  font-weight: 600;
}

.m-starter-text {
  font-size: 12px;
  color: var(--text-secondary, #6b7280);
}

.m-message-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.m-msg-row {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.m-msg-row.is-user {
  align-items: flex-end;
}

.m-bubble {
  max-width: 92%;
  padding: 10px 13px;
  border-radius: 10px;
  font-size: 14px;
  line-height: 1.55;
  word-break: break-word;
}

.is-user .m-bubble {
  background: var(--color-primary, #18181b);
  color: var(--color-on-primary, #ffffff);
}

.is-assistant .m-bubble {
  background: var(--color-bg-base, #ffffff);
  color: var(--color-text-primary, #1f2937);
  border: 1px solid var(--color-border-base, #e5e7eb);
}

.is-failed .m-bubble {
  border-color: var(--color-danger, #fca5a5);
  background: var(--color-danger-bg, #fef2f2);
  color: var(--color-danger, #dc2626);
}

.m-trace-box {
  max-width: 92%;
  width: fit-content;
  border-radius: 999px;
  border: 1px solid var(--color-border-base, #e5e7eb);
  background: var(--color-bg-base, #ffffff);
  font-size: 12px;
  overflow: hidden;
}

.m-trace-box.is-expanded {
  width: 92%;
  border-radius: 8px;
}

.m-trace-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 12px;
  height: 28px;
  border: none;
  background: transparent;
  color: var(--color-text-secondary, #6b7280);
  text-align: left;
}

.m-trace-ticker {
  flex: 1;
  min-width: 0;
  height: 18px;
  line-height: 18px;
  overflow: hidden;
  display: flex;
  align-items: center;
}

.m-trace-line {
  display: block;
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.m-trace-roll-enter-active,
.m-trace-roll-leave-active {
  transition: transform 0.18s ease, opacity 0.18s ease;
}

.m-trace-roll-enter-from {
  transform: translateY(100%);
  opacity: 0;
}

.m-trace-roll-leave-to {
  transform: translateY(-100%);
  opacity: 0;
}

.m-trace-arrow {
  color: var(--color-text-secondary, #52525b);
  flex-shrink: 0;
}

.m-trace-steps {
  border-top: 1px solid var(--color-border-base, #e5e7eb);
  padding: 6px 10px;
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.m-step-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.m-step-tag {
  font-size: 11px;
  padding: 1px 5px;
  border-radius: 4px;
  flex-shrink: 0;
}

.m-step-tag.running {
  background: var(--color-bg-hover, #f4f4f5);
  color: var(--color-text-primary, #171717);
  border: 1px solid var(--color-border-base, #e4e4e7);
}

.m-step-tag.ok {
  background: var(--color-bg-page, #fafafa);
  color: var(--color-text-secondary, #52525b);
  border: 1px solid var(--color-border-base, #e4e4e7);
}

.m-step-tag.fail {
  background: rgba(239, 68, 68, 0.14);
  color: #dc2626;
}

.m-step-summary {
  color: var(--text-secondary, #6b7280);
  margin-top: 2px;
}

.m-sql-card {
  max-width: 96%;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--color-warning, #f59e0b);
  background: var(--color-bg-base, #ffffff);
  color: var(--color-text-primary, #1f2937);
  font-size: 12px;
}

.m-sql-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
}

.m-sql-op {
  padding: 1px 6px;
  border-radius: 4px;
  background: rgba(245, 158, 11, 0.16);
  color: var(--color-warning, #b45309);
  font-weight: 600;
}

.m-sql-title {
  flex: 1;
  font-weight: 600;
}

.m-sql-code {
  margin: 6px 0 0;
  padding: 8px;
  border-radius: 6px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  background: var(--color-bg-page, #f1f5f9);
  color: var(--color-text-primary, #1f2937);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.m-sql-code code {
  background: transparent;
  color: inherit;
  font-family: inherit;
  padding: 0;
}

.m-sql-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.m-btn-primary {
  border: none;
  background: var(--color-primary, #18181b);
  color: var(--color-on-primary, #ffffff);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 12px;
}

.m-btn-plain {
  border: 1px solid var(--color-primary, #18181b);
  background: var(--color-primary, #18181b);
  color: var(--color-on-primary, #ffffff);
  border-radius: 6px;
  padding: 6px 12px;
  font-size: 12px;
}

.m-sql-receipt {
  color: var(--color-text-secondary, #52525b);
  margin-top: 6px;
}

.m-thinking {
  font-size: 13px;
  color: var(--text-secondary, #6b7280);
  padding: 6px 4px;
}

.m-composer {
  display: flex;
  gap: 8px;
  padding: 10px 12px calc(10px + env(safe-area-inset-bottom, 0px));
  border-top: 1px solid var(--color-border-base, #e5e7eb);
  background: var(--color-bg-base, #ffffff);
}

.m-input {
  flex: 1;
  height: 38px;
  padding: 0 12px;
  border-radius: 8px;
  border: 1px solid var(--color-border-base, #d1d5db);
  background: var(--color-bg-page, #f9fafb);
  color: var(--color-text-primary, #1f2937);
  font-size: 14px;
}

.m-send-btn {
  height: 38px;
  padding: 0 16px;
  border: none;
  border-radius: 8px;
  background: var(--color-primary, #18181b);
  color: var(--color-on-primary, #ffffff);
  font-size: 14px;
  font-weight: 500;
}

.m-send-btn:disabled {
  opacity: 0.45;
}

.m-stop-btn {
  height: 38px;
  padding: 0 16px;
  border: 1px solid var(--color-primary, #18181b);
  border-radius: 8px;
  background: var(--color-primary, #18181b);
  color: var(--color-on-primary, #ffffff);
  font-size: 14px;
  font-weight: 500;
}

.m-md-body :deep(pre) {
  margin: 8px 0;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  background: var(--color-bg-page, #f1f5f9);
  color: var(--color-text-primary, #1f2937);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  overflow-x: auto;
}

.m-md-body :deep(pre code) {
  background: transparent;
  color: inherit;
}

.m-md-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 8px 0;
  font-size: 12px;
}

.m-md-body :deep(th),
.m-md-body :deep(td) {
  border: 1px solid var(--color-border-base, #d1d5db);
  padding: 4px 6px;
}
</style>
