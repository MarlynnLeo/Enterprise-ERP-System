<template>
  <div class="kacon-agent-thread" :class="{ 'is-compact': compact }">
    <div ref="scrollContainerRef" class="thread-scroll">
      <!-- 加载更早记录 -->
      <div v-if="store.hasMore" class="load-more-row">
        <el-button
          link
          type="primary"
          size="small"
          :loading="store.historyLoading"
          @click="handleLoadMore"
        >
          加载更早的历史对话
        </el-button>
      </div>

      <!-- 错误提示 -->
      <div v-if="store.error" class="history-alert">
        <span>{{ store.error }}</span>
        <el-button link type="primary" size="small" @click="store.loadHistory({ append: false })">
          重试
        </el-button>
      </div>

      <!-- 欢迎页 -->
      <div
        v-if="store.messages.length === 0 && !store.historyLoading"
        class="welcome-empty"
      >
        <div class="welcome-title">Kacon ERP 智能助手</div>
        <p class="welcome-desc">
          已直连 MES 业务数据库与受控业务接口，支持自由查库分析、生产排产追踪、销售与库存统计及受控业务写入。
        </p>
        <div class="starter-grid">
          <button
            v-for="item in starterPrompts"
            :key="item.title"
            type="button"
            class="starter-card"
            :disabled="store.loading"
            @click="handleSubmit(item.prompt)"
          >
            <span class="starter-tag">{{ item.tag }}</span>
            <span class="starter-title">{{ item.title }}</span>
            <span class="starter-text">{{ item.prompt }}</span>
          </button>
        </div>
      </div>

      <!-- 对话消息流 -->
      <div v-else class="message-list">
        <div
          v-for="msg in store.messages"
          :key="msg.id"
          class="message-row"
          :class="[msg.role === 'user' ? 'is-user' : 'is-assistant', { 'is-failed': msg.failed }]"
        >
          <div class="message-avatar">
            <span v-if="msg.role === 'user'" class="avatar-pill avatar-user">{{ userInitial }}</span>
            <span v-else class="avatar-pill avatar-bot">AI</span>
          </div>

          <div class="message-main">
            <!-- 工具执行轨迹（实时跳出 / 可折叠） -->
            <div
              v-if="msg.role === 'assistant' && msg.toolSteps && msg.toolSteps.length > 0"
              class="tool-trace-box"
            >
              <button
                type="button"
                class="tool-trace-toggle"
                @click="toggleTrace(msg.id)"
              >
                <span
                  v-if="hasRunningStep(msg.toolSteps)"
                  class="thinking-spinner trace-spinner"
                />
                <span
                  v-else
                  class="trace-dot"
                  :class="{ 'has-error': hasFailedStep(msg.toolSteps) }"
                />
                <span class="trace-summary-text">
                  <template v-if="hasRunningStep(msg.toolSteps)">
                    正在执行第 {{ msg.toolSteps.length }} 项 ERP 工具：{{ latestStepTitle(msg.toolSteps) }}
                  </template>
                  <template v-else>
                    已调用 {{ msg.toolSteps.length }} 项 ERP 工具（耗时 {{ totalDurationMs(msg.toolSteps) }} ms）
                  </template>
                </span>
                <span class="trace-chevron">
                  {{ isTraceExpanded(msg) ? '收起' : '展开详情' }}
                </span>
              </button>

              <div v-if="isTraceExpanded(msg)" class="tool-step-list">
                <div
                  v-for="(step, idx) in msg.toolSteps"
                  :key="step.id || idx"
                  class="tool-step-item"
                  :class="{ 'step-failed': step.ok === false && !step.running }"
                >
                  <div class="step-header">
                    <span
                      class="step-status-tag"
                      :class="step.running ? 'running' : step.ok ? 'ok' : 'fail'"
                    >
                      {{ step.running ? '执行中' : step.ok ? '成功' : '失败' }}
                    </span>
                    <span class="step-title">{{ step.title || step.name }}</span>
                    <span v-if="!step.running" class="step-meta">{{ step.durationMs ?? 0 }} ms</span>
                  </div>
                  <div v-if="step.summary" class="step-summary">{{ step.summary }}</div>
                  <pre
                    v-if="step.preview?.sql"
                    class="step-sql-block"
                  ><code>{{ step.preview.sql }}</code></pre>
                </div>
              </div>
            </div>

            <!-- 实时思考进度条（在文本尚未到达前显示） -->
            <div
              v-if="msg.streaming && !msg.content"
              class="thinking-bar"
            >
              <span class="thinking-spinner" />
              <span>{{ msg.statusText || '正在检索 ERP 数据并分析计算…' }}</span>
            </div>

            <!-- 文本/Markdown 气泡 -->
            <div v-if="msg.role === 'user' || msg.content" class="message-bubble">
              <div v-if="msg.role === 'user'" class="user-text">{{ msg.content }}</div>
              <div
                v-else
                class="markdown-body"
                @click="handleMarkdownClick"
                v-html="renderMarkdown(msg.content)"
              />
            </div>

            <!-- 管理员写 SQL 二次确认卡片 -->
            <div
              v-if="msg.pendingOperations && msg.pendingOperations.length > 0"
              class="sql-confirm-list"
            >
              <div
                v-for="op in msg.pendingOperations"
                :key="op.operationId"
                class="sql-confirm-card"
                :class="`status-${op.status}`"
              >
                <div class="sql-card-head">
                  <div class="sql-card-title-group">
                    <el-tag
                      size="small"
                      :type="op.operation === 'DELETE' ? 'danger' : 'warning'"
                    >
                      {{ op.operation || 'WRITE' }}
                    </el-tag>
                    <span class="sql-card-title">管理员写 SQL 确认单</span>
                  </div>
                  <el-tag
                    size="small"
                    :type="statusTagType(op.status)"
                    effect="plain"
                  >
                    {{ statusLabel(op.status) }}
                  </el-tag>
                </div>

                <div v-if="op.reason" class="sql-card-meta">
                  <span class="meta-label">修改原因：</span>{{ op.reason }}
                </div>
                <div v-if="op.affectedSummary" class="sql-card-meta">
                  <span class="meta-label">影响范围：</span>{{ op.affectedSummary }}
                </div>

                <pre class="sql-code-block"><code>{{ op.sql }}</code></pre>

                <div
                  v-if="op.requiresDeleteWarning && op.status === 'pending'"
                  class="sql-delete-warn"
                >
                  高风险提示：当前语句为物理 DELETE 操作，请再次核对 WHERE 条件与受影响记录后再确认。
                </div>

                <div v-if="op.status === 'pending'" class="sql-card-actions">
                  <el-button
                    size="small"
                    type="primary"
                    :loading="store.pendingActionIds[op.operationId] === 'confirming'"
                    :disabled="Boolean(store.pendingActionIds[op.operationId])"
                    @click="handleConfirmSql(op)"
                  >
                    确认执行 SQL
                  </el-button>
                  <el-button
                    size="small"
                    :loading="store.pendingActionIds[op.operationId] === 'cancelling'"
                    :disabled="Boolean(store.pendingActionIds[op.operationId])"
                    @click="handleCancelSql(op)"
                  >
                    取消
                  </el-button>
                </div>

                <div v-else-if="op.status === 'completed' && op.result" class="sql-card-receipt">
                  执行完成：影响 {{ op.result.affectedRows ?? 0 }} 行
                  <template v-if="op.result.insertId">，新增 ID {{ op.result.insertId }}</template>
                  （耗时 {{ op.result.executionTimeMs ?? 0 }} ms）
                </div>
              </div>
            </div>

            <div v-if="msg.role === 'assistant' && msg.model && !msg.streaming" class="message-foot">
              模型：{{ msg.model }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 底部输入区 -->
    <div class="composer-bar">
      <div class="composer-inner">
        <el-input
          v-model="draft"
          type="textarea"
          class="composer-input"
          :autosize="{ minRows: 1, maxRows: 4 }"
          placeholder="输入问题，Enter 发送"
          :disabled="store.loading"
          resize="none"
          @keydown="handleKeydown"
        />
        <el-button
          v-if="store.loading"
          type="danger"
          plain
          size="small"
          class="send-btn"
          @click="store.stopGeneration()"
        >
          停止
        </el-button>
        <el-button
          v-else
          type="primary"
          size="small"
          class="send-btn"
          :disabled="!draft.trim()"
          @click="handleSubmit()"
        >
          发送
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onActivated, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAiAgentStore } from '@/stores/aiAgent';
import { useAuthStore } from '@/stores/auth';
import { renderMarkdown } from '@/utils/markdownRenderer';

defineProps({
  compact: {
    type: Boolean,
    default: false,
  },
});

const router = useRouter();
const store = useAiAgentStore();
const authStore = useAuthStore();

const draft = ref('');
const scrollContainerRef = ref(null);
const expandedTraces = ref({});

const userInitial = computed(() => {
  const name = authStore.user?.realName || authStore.user?.username || '我';
  return String(name).trim().slice(0, 1).toUpperCase();
});

const starterPrompts = [
  {
    tag: '销售分析',
    title: '型号销量与销售额统计',
    prompt: 'HRF-HD62YB MR 帮我看看销售和销售额',
  },
  {
    tag: '生产排产',
    title: '当前排产产品清单',
    prompt: '查一下现在有哪些产品在排产，按产品汇总计划数量和批次数',
  },
  {
    tag: '库存预警',
    title: '低库存物料排查',
    prompt: '帮我查一下当前可用库存低于安全库存的前 20 条物料明细',
  },
  {
    tag: '采购追踪',
    title: '近期采购与入库进度',
    prompt: '查一下最近 10 笔采购订单的供应商、总金额和收货入库状态',
  },
];

function scrollToBottom() {
  const applyScroll = () => {
    const el = scrollContainerRef.value;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  };
  applyScroll();
  nextTick(() => {
    applyScroll();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        applyScroll();
        requestAnimationFrame(applyScroll);
      });
    }
  });
}

async function handleLoadMore() {
  const el = scrollContainerRef.value;
  const prevHeight = el ? el.scrollHeight : 0;
  const prevTop = el ? el.scrollTop : 0;
  await store.loadHistory({ append: true });
  nextTick(() => {
    const container = scrollContainerRef.value;
    if (container) {
      container.scrollTop = Math.max(0, container.scrollHeight - prevHeight + prevTop);
    }
  });
}

const latestTailSignature = computed(() => {
  const last = store.messages[store.messages.length - 1];
  if (!last) return '';
  return `${last.id}:${last.toolSteps?.length || 0}:${last.content?.length || 0}:${last.streaming ? 1 : 0}`;
});

onMounted(() => {
  if (store.messages.length > 0) {
    scrollToBottom();
  }
});

onActivated(() => {
  if (store.messages.length > 0) {
    scrollToBottom();
  }
});

watch(
  () => store.scrollBottomVersion,
  () => {
    scrollToBottom();
  }
);

watch(latestTailSignature, (nextSig, prevSig) => {
  if (nextSig && nextSig !== prevSig) {
    scrollToBottom();
  }
});

function isTraceExpanded(msg) {
  if (expandedTraces.value[msg.id] !== undefined) {
    return expandedTraces.value[msg.id];
  }
  return Boolean(msg.streaming && msg.toolSteps?.length > 0 && !msg.content);
}

function toggleTrace(msgId) {
  expandedTraces.value = {
    ...expandedTraces.value,
    [msgId]: !expandedTraces.value[msgId],
  };
}

function hasRunningStep(steps) {
  return Array.isArray(steps) && steps.some((step) => step.running === true);
}

function latestStepTitle(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return '';
  const running = [...steps].reverse().find((s) => s.running);
  const target = running || steps[steps.length - 1];
  return target?.title || target?.name || '';
}

function hasFailedStep(steps) {
  return Array.isArray(steps) && steps.some((step) => !step.running && step.ok === false);
}

function totalDurationMs(steps) {
  if (!Array.isArray(steps)) return 0;
  return steps.reduce((sum, step) => sum + Number(step.durationMs || 0), 0);
}

function statusTagType(status) {
  if (status === 'completed') return 'success';
  if (status === 'cancelled' || status === 'expired') return 'info';
  if (status === 'failed') return 'danger';
  return 'warning';
}

function statusLabel(status) {
  switch (status) {
    case 'pending':
      return '待确认';
    case 'completed':
      return '已执行';
    case 'cancelled':
      return '已取消';
    case 'expired':
      return '已过期';
    case 'failed':
      return '执行失败';
    default:
      return status || '未知';
  }
}

async function handleSubmit(customText) {
  const text = typeof customText === 'string' ? customText : draft.value;
  if (!text.trim() || store.loading) return;
  if (typeof customText !== 'string') draft.value = '';
  await store.sendMessage(text);
}

function handleKeydown(event) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    handleSubmit();
  }
}

async function handleConfirmSql(op) {
  try {
    const res = await store.confirmSqlOperation(op);
    if (res) {
      ElMessage.success(`写 SQL 已执行，影响 ${res.affectedRows ?? 0} 行`);
    }
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '确认执行失败');
  }
}

async function handleCancelSql(op) {
  try {
    await store.cancelSqlOperation(op);
    ElMessage.info('已取消该写 SQL 操作');
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '取消失败');
  }
}

function handleMarkdownClick(event) {
  const link = event.target?.closest?.('a[data-internal-route="true"]');
  if (!link) return;
  const href = link.getAttribute('href');
  if (href && href.startsWith('/')) {
    event.preventDefault();
    router.push(href);
  }
}
</script>

<style scoped>
.kacon-agent-thread {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  width: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--el-bg-color);
}

.thread-scroll {
  flex: 1 1 0%;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 20px 24px;
}

.is-compact .thread-scroll {
  padding: 14px 16px;
}

.load-more-row {
  text-align: center;
  margin-bottom: 12px;
}

.history-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  margin-bottom: 12px;
  border-radius: 6px;
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
  font-size: 13px;
}

.welcome-empty {
  max-width: 720px;
  margin: 36px auto 0;
  text-align: center;
}

.is-compact .welcome-empty {
  margin-top: 16px;
}

.welcome-title {
  font-size: 22px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin-bottom: 8px;
}

.welcome-desc {
  font-size: 14px;
  color: var(--el-text-color-secondary);
  margin: 0 0 24px;
  line-height: 1.6;
}

.starter-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  text-align: left;
}

.is-compact .starter-grid {
  grid-template-columns: 1fr;
}

.starter-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  border-radius: 8px;
  border: 1px solid var(--el-border-color);
  background: var(--el-fill-color-blank);
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
  text-align: left;
}

.starter-card:hover:not(:disabled) {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}

.starter-tag {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-color-primary);
}

.starter-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.starter-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  line-height: 1.45;
}

.message-list {
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-width: 920px;
  margin: 0 auto;
}

.message-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.message-row.is-user {
  flex-direction: row-reverse;
}

.avatar-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.avatar-user {
  background: var(--el-color-primary);
  color: #ffffff;
}

.avatar-bot {
  background: var(--el-fill-color-dark);
  color: var(--el-text-color-primary);
  border: 1px solid var(--el-border-color);
}

.message-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: calc(100% - 48px);
  min-width: 0;
}

.is-user .message-main {
  align-items: flex-end;
}

.message-bubble {
  padding: 12px 16px;
  border-radius: 10px;
  font-size: 14px;
  line-height: 1.65;
  word-break: break-word;
}

.is-user .message-bubble {
  background: var(--el-color-primary);
  color: #ffffff;
}

.is-assistant .message-bubble {
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  border: 1px solid var(--el-border-color-lighter);
}

.is-failed .message-bubble {
  border-color: var(--el-color-danger-light-5);
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.user-text {
  white-space: pre-wrap;
}

.tool-trace-box {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color-page);
  overflow: hidden;
}

.tool-trace-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: none;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.tool-trace-toggle:hover {
  color: var(--el-text-color-primary);
}

.trace-spinner {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}

.trace-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--el-color-success);
  flex-shrink: 0;
}

.trace-dot.has-error {
  background: var(--el-color-warning);
}

.trace-summary-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.trace-chevron {
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.tool-step-list {
  border-top: 1px solid var(--el-border-color-lighter);
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tool-step-item {
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-lighter);
}

.step-header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.step-status-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 500;
  flex-shrink: 0;
}

.step-status-tag.running {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.step-status-tag.ok {
  background: var(--el-color-success-light-9);
  color: var(--el-color-success);
}

.step-status-tag.fail {
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.step-title {
  flex: 1;
  font-weight: 500;
  color: var(--el-text-color-primary);
}

.step-meta {
  color: var(--el-text-color-secondary);
}

.step-summary {
  margin-top: 4px;
  color: var(--el-text-color-secondary);
}

.step-sql-block,
.sql-code-block {
  margin: 6px 0 0;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--color-border-base, var(--el-border-color));
  background: var(--color-bg-page, var(--el-bg-color-page));
  color: var(--color-text-primary, var(--el-text-color-primary));
  font-family: var(
    --font-family-mono,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace
  );
  font-size: 12px;
  line-height: 1.55;
  overflow-x: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.step-sql-block code,
.sql-code-block code {
  background: transparent;
  color: inherit;
  font-family: inherit;
  padding: 0;
}

.sql-confirm-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sql-confirm-card {
  padding: 12px 14px;
  border-radius: 8px;
  border: 1px solid var(--el-color-warning-light-3);
  background: var(--el-bg-color);
}

.sql-confirm-card.status-completed {
  border-color: var(--el-color-success-light-5);
}

.sql-confirm-card.status-cancelled,
.sql-confirm-card.status-expired {
  border-color: var(--el-border-color);
}

.sql-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.sql-card-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sql-card-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.sql-card-meta {
  font-size: 12px;
  color: var(--el-text-color-regular);
  margin-bottom: 4px;
}

.meta-label {
  color: var(--el-text-color-secondary);
}

.sql-delete-warn {
  margin-top: 8px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
  font-size: 12px;
}

.sql-card-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}

.sql-card-receipt {
  margin-top: 8px;
  font-size: 12px;
  color: var(--el-color-success);
}

.message-foot {
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.thinking-bar {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.thinking-spinner {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--el-border-color);
  border-top-color: var(--el-color-primary);
  animation: kacon-spin 0.8s linear infinite;
}

@keyframes kacon-spin {
  to {
    transform: rotate(360deg);
  }
}

.composer-bar {
  flex-shrink: 0;
  padding: 10px 20px 14px;
  border-top: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
}

.is-compact .composer-bar {
  padding: 8px 14px 10px;
}

.composer-inner {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  max-width: 720px;
  width: 100%;
  margin: 0 auto;
  padding: 6px 8px 6px 12px;
  border-radius: 10px;
  border: 1px solid var(--el-border-color);
  background: var(--el-fill-color-blank);
  transition: border-color 0.15s ease;
}

.composer-inner:focus-within {
  border-color: var(--el-color-primary);
}

.composer-input {
  flex: 1;
  min-width: 0;
}

.composer-input :deep(.el-textarea__inner) {
  box-shadow: none !important;
  border: none !important;
  background: transparent;
  padding: 4px 0;
  line-height: 1.5;
  min-height: 28px !important;
  font-size: 14px;
}

.send-btn {
  flex-shrink: 0;
  height: 30px;
  padding: 0 14px;
  border-radius: 6px;
}

.markdown-body :deep(p) {
  margin: 0 0 8px;
}

.markdown-body :deep(p:last-child) {
  margin-bottom: 0;
}

.markdown-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 10px 0;
  font-size: 13px;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid var(--el-border-color);
  padding: 6px 10px;
  text-align: left;
}

.markdown-body :deep(th) {
  background: var(--el-fill-color);
  font-weight: 600;
}

.markdown-body :deep(pre) {
  padding: 10px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border-base, var(--el-border-color));
  background: var(--color-bg-page, var(--el-bg-color-page));
  color: var(--color-text-primary, var(--el-text-color-primary));
  font-family: var(
    --font-family-mono,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace
  );
  overflow-x: auto;
  margin: 8px 0;
}

.markdown-body :deep(pre code) {
  background: transparent;
  color: inherit;
  font-family: inherit;
  padding: 0;
}

.markdown-body :deep(.md-inline-code) {
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--color-border-lighter, var(--el-border-color-lighter));
  background: var(--color-bg-hover, var(--el-fill-color-light));
  color: var(--color-text-primary, var(--el-text-color-primary));
  font-family: var(
    --font-family-mono,
    ui-monospace,
    SFMono-Regular,
    Menlo,
    Consolas,
    monospace
  );
  font-size: 12px;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  padding-left: 20px;
  margin: 6px 0;
}
</style>
