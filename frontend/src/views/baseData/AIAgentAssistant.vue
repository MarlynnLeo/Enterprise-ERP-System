<template>
  <div
    class="module-page openmuse-agent-layout"
    :class="{ 'is-editing-details': workbenchEditing && activeTab === 'workbench' }"
  >
    <!-- ==================== 左侧：Chat 对话流 ==================== -->
    <div class="chat-surface">
      <!-- 头部状态栏 -->
      <div class="surface-header">
        <div class="header-status">
          <span class="status-pulse"></span>
          <div class="status-text">
            <div class="agent-title-row">
              <span class="agent-name">MES 全域智能 Kopilot</span>

              <span class="db-badge">业务数据</span>
            </div>
            <div class="model-sub">查询业务数据、编辑单据明细和处理授权操作</div>
          </div>
        </div>
        <div class="header-actions">
          <el-tooltip content="清空此账号的 AI 历史" placement="bottom">
            <button
              type="button"
              class="icon-pill-btn"
              @click="handleClearChat"
              :disabled="
                clearingHistory || historyLoading || (messages.length === 0 && !historyHasMore)
              "
            >
              <el-icon><Delete /></el-icon>
            </button>
          </el-tooltip>
        </div>
      </div>

      <!-- 消息流动展示区 -->
      <div class="surface-messages" ref="chatScrollRef" @scroll="handleUserScroll">
        <AiHistoryStatus
          :loading="historyLoading"
          :error="historyError"
          :has-more="historyHasMore"
          :clearing="clearingHistory"
          @refresh="reloadHistory"
          @more="loadMoreHistory"
        />
        <!-- 欢迎看板 -->
        <div
          v-if="messages.length === 0 && !historyLoading && !historyError"
          class="empty-welcome"
          ref="welcomeContainerRef"
        >
          <div class="welcome-badge">
            <span class="badge-dot"></span>
            <span>ENTERPRISE INDUSTRIAL KOPILOT</span>
          </div>
          <h2 class="welcome-heading">工厂制造与 BOM 协同中枢</h2>
          <p class="welcome-sub">
            全域直连 ERP/MES 业务数据，支持两两 BOM
            架构深度比对、生产排产齐套性演算、物料逆向溯源反查与智能克隆。
          </p>

          <div class="prompt-pill-grid">
            <button
              type="button"
              :disabled="!canSend"
              v-for="(item, idx) in quickPrompts"
              :key="idx"
              class="quick-pill-card"
              @click="handleSelectPrompt(item.prompt)"
            >
              <div class="pill-top">
                <span :class="['pill-category', 'cat-' + item.color]">{{ item.category }}</span>
                <el-icon class="pill-arrow"><ArrowRight /></el-icon>
              </div>
              <div class="pill-title">{{ item.title }}</div>
              <div class="pill-text">{{ item.prompt }}</div>
            </button>
          </div>
        </div>

        <!-- 消息气泡流 (真实排版内容层) -->
        <div v-else class="message-thread" ref="messagesContainerRef">
          <div
            v-for="msg in messages"
            :key="msg.id"
            :class="['thread-message', msg.role === 'user' ? 'is-user' : 'is-assistant']"
          >
            <div class="message-avatar">
              <div v-if="msg.role === 'user'" class="user-avatar-wrap">
                <el-avatar :size="36" :src="userAvatar" class="av-user-img">
                  {{ userInitial }}
                </el-avatar>
              </div>
              <div v-else class="avatar-box avatar-bot">
                <el-icon><Cpu /></el-icon>
              </div>
            </div>

            <div class="message-body">
              <div class="message-meta">
                <span class="meta-sender">{{
                  msg.role === 'user' ? currentUserName : 'MES 全域 Kopilot'
                }}</span>
                <span class="meta-time">{{ msg.time }}</span>
              </div>

              <!-- 工具调用折叠回执卡 -->
              <AiAgentToolReceipt
                v-if="msg.toolUsed"
                :tool="msg.toolUsed"
                :args="msg.toolArgs"
                :result="msg.toolResult"
              />

              <!-- 消息正文 (Markdown 渲染) -->
              <div class="bubble-box">
                <div
                  class="bubble-text"
                  v-html="renderMarkdown(msg.content)"
                  @click="handleBubbleClick($event)"
                ></div>
                <AiAgentResult
                  v-if="msg.toolResult"
                  :result="msg.toolResult"
                  :tool="msg.toolUsed"
                  :args="msg.toolArgs"
                  :operation-states="operationStates"
                  :can-operate="canOperate"
                  :show-navigation="false"
                  @confirm="confirmOperation"
                  @recover="recoverOperation"
                  @select-candidate="selectCandidate"
                  @navigate="goToRoute"
                  show-workbench
                  @workbench="handleShowWorkbench(msg)"
                />
              </div>
            </div>
          </div>

          <!-- 思考状态 (Thinking) -->
          <div v-if="loading" class="thread-message is-assistant">
            <div class="message-avatar">
              <div class="avatar-box avatar-bot">
                <el-icon><Cpu /></el-icon>
              </div>
            </div>
            <div class="message-body">
              <div class="thinking-pill">
                <span class="thinking-spinner"></span>
                <span>正在查询并处理业务数据...</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 悬浮底栏 (Floating Input Composer) -->
      <div class="surface-footer">
        <div class="composer-card" :class="{ 'is-focused': isInputFocused }">
          <textarea
            v-model="inputPrompt"
            :maxlength="maxMessageLength"
            class="composer-textarea el-textarea__inner"
            placeholder="问问全站 Agent（例如：对比两款BOM差异 / 排产100台缺料验算 / 查线长 / 智能克隆）..."
            rows="1"
            :disabled="!canSend"
            @focus="isInputFocused = true"
            @blur="isInputFocused = false"
            @keydown.enter="handleEnterPress"
            @input="autoResizeTextarea"
            ref="textareaRef"
          ></textarea>

          <div class="composer-bottom-bar">
            <div class="composer-meta-left">
              <span class="live-status-pill">
                <span class="live-pulse-dot"></span>
                MES 实时直连
              </span>
              <span class="shortcut-tip">Enter 提交 · Shift+Enter 换行</span>
            </div>

            <div class="composer-actions-right">
              <button
                type="button"
                class="composer-send-btn"
                :class="{ 'is-active': inputPrompt.trim() && canSend }"
                :disabled="!inputPrompt.trim() || !canSend"
                @click="sendMessage"
                title="发送指令 (Enter)"
              >
                <el-icon class="send-icon"><Promotion /></el-icon>
              </button>
            </div>
          </div>
        </div>
        <div class="footer-tip">可在右侧工作台修改明细，保存后仍按业务流程审核。</div>
      </div>
    </div>

    <!-- ==================== 右侧：Agent Inspector 工作台 ==================== -->
    <div class="inspector-surface">
      <div class="inspector-header">
        <div class="inspector-tabs">
          <button
            type="button"
            :class="['inspector-tab-btn', activeTab === 'workbench' ? 'is-active' : '']"
            @click="activeTab = 'workbench'"
          >
            <el-icon><DataAnalysis /></el-icon>
            <span>全域业务看板</span>
          </button>
          <button
            type="button"
            :class="['inspector-tab-btn', activeTab === 'receipts' ? 'is-active' : '']"
            @click="activeTab = 'receipts'"
          >
            <el-icon><Tickets /></el-icon>
            <span>操作留痕与审计收据</span>
            <span v-if="receiptLogs.length" class="badge-count">{{ receiptLogs.length }}</span>
          </button>
        </div>
        <div class="inspector-tools">
          <el-dropdown trigger="click">
            <button type="button" class="text-tool-btn">
              <el-icon><Link /></el-icon> 快捷业务导航 <el-icon><ArrowDown /></el-icon>
            </button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item @click="goToRoute('/basedata/boms')"
                  >BOM 工程管理</el-dropdown-item
                >
                <el-dropdown-item @click="goToRoute('/purchase/orders')"
                  >采购在途订单</el-dropdown-item
                >
                <el-dropdown-item @click="goToRoute('/finance/ap/invoices')"
                  >财务应付应收</el-dropdown-item
                >
                <el-dropdown-item @click="goToRoute('/quality/nonconforming')"
                  >质量不合格品评审</el-dropdown-item
                >
                <el-dropdown-item @click="goToRoute('/production/report')"
                  >车间实时报工</el-dropdown-item
                >
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </div>

      <div class="inspector-body">
        <!-- ==================== 视窗 1：全域业务看板 ==================== -->
        <div v-show="activeTab === 'workbench'" class="tab-content">
          <div v-if="!currentWorkbenchData && !workbenchEditing" class="empty-workbench-guide">
            <div class="guide-header">
              <div class="guide-badge">ERP / MES 业务助手</div>
              <h3 class="guide-title">业务查询与操作工作台</h3>
              <p class="guide-desc">在左侧提出业务问题，这里会展示查询结果和下一步操作入口。</p>
            </div>
            <div class="guide-grid">
              <button
                v-for="item in quickPrompts"
                :key="item.category"
                type="button"
                class="guide-card"
                :disabled="!canSend"
                @click="handleSelectPrompt(item.prompt)"
              >
                <div :class="['gc-icon', item.color]">
                  <el-icon><DataAnalysis /></el-icon>
                </div>
                <div class="gc-title">{{ item.category }}</div>
                <div class="gc-sub">{{ item.title }}</div>
              </button>
            </div>
          </div>
          <AiBusinessWorkbench
            v-show="currentWorkbenchData || workbenchEditing"
            class="inspector-card"
            :workbench="currentWorkbenchData"
            :owner="aiAgent.owner"
            :operation-states="operationStates"
            :can-operate="canOperate"
            @editing="workbenchEditing = $event"
            @confirm="confirmOperation"
            @recover="recoverOperation"
            @select-candidate="selectCandidate"
            @navigate="goToRoute"
          />
        </div>

        <!-- ==================== 视窗 2：操作留痕与审计收据 (当前会话) ==================== -->
        <div v-if="activeTab === 'receipts'" class="tab-content">
          <!-- 筛选与操作顶栏 -->
          <div class="receipt-filter-bar">
            <div class="rf-chips">
              <button
                type="button"
                :class="['rf-chip', receiptFilter === 'all' ? 'is-active' : '']"
                @click="receiptFilter = 'all'"
              >
                全部流水 ({{ receiptLogs.length }})
              </button>
              <button
                type="button"
                :class="['rf-chip mutation', receiptFilter === 'mutation' ? 'is-active' : '']"
                @click="receiptFilter = 'mutation'"
              >
                数据修改留痕 ({{ receiptLogs.filter((r) => r.isMutation).length }})
              </button>
              <button
                type="button"
                :class="['rf-chip', receiptFilter === 'query' ? 'is-active' : '']"
                @click="receiptFilter = 'query'"
              >
                业务查询与检索 ({{ receiptLogs.filter((r) => !r.isMutation).length }})
              </button>
            </div>
          </div>

          <div v-if="!filteredReceiptLogs.length" class="empty-inspector">
            <el-icon class="empty-icon"><Tickets /></el-icon>
            <p>暂无匹配的审计收据流水</p>
            <span>回执来自已加载的聊天历史；加载更早记录可继续查看。</span>
          </div>

          <!-- 收据列表 (带修改留痕显著高亮) -->
          <div v-else class="receipts-list">
            <div
              v-for="log in filteredReceiptLogs"
              :key="log.id"
              class="receipt-card"
              :class="{ 'is-mutation-card': log.isMutation }"
            >
              <div class="rcpt-top-row">
                <div class="rcpt-badge-wrap">
                  <span :class="['rcpt-type-pill', log.isMutation ? 'is-mutation' : 'is-query']">
                    {{ log.isMutation ? '数据修改 / 变更留痕' : '业务查询与检索' }}
                  </span>
                  <span class="rcpt-tool-lbl">{{ formatToolDisplayName(log.tool) }}</span>
                </div>
                <span :class="['receipt-badge', log.statusTone]">{{ log.statusLabel }}</span>
                <span class="rcpt-time">{{ log.time }}</span>
              </div>

              <!-- 修改操作结构化前后差异看板 -->
              <div v-if="log.mutationDetail" class="mutation-diff-box">
                <div class="mdb-row">
                  <span class="mdb-k">操作类型:</span>
                  <strong class="mdb-action">{{ log.mutationDetail.action }}</strong>
                </div>
                <div class="mdb-row">
                  <span class="mdb-k">涉及对象:</span>
                  <code class="mdb-target">{{ log.mutationDetail.target }}</code>
                </div>
                <div class="mdb-diff-grid">
                  <div class="mdb-cell before">
                    <span class="mdb-lbl">变更前：</span>
                    <span class="mdb-val">{{ log.mutationDetail.before }}</span>
                  </div>
                  <span class="mdb-arrow">→</span>
                  <div class="mdb-cell after">
                    <span class="mdb-lbl">变更后：</span>
                    <strong class="mdb-val-new">{{ log.mutationDetail.after }}</strong>
                  </div>
                </div>
              </div>

              <!-- 业务摘要 (自然语言) -->
              <div class="rcpt-summary">{{ log.summary }}</div>

              <!-- 底部业务检索对象标签 (替代生硬的调参明细) -->
              <div class="rcpt-footer-args" v-if="log.args">
                <span class="args-k">业务检索对象:</span>
                <div class="business-args-tags">
                  <span
                    v-for="tag in formatArgsToBusinessTags(log.args, log.tool)"
                    :key="tag"
                    class="biz-tag"
                  >
                    {{ tag }}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Cpu,
  Delete,
  Promotion,
  ArrowRight,
  ArrowDown,
  Link,
  Tickets,
  DataAnalysis,
} from '@element-plus/icons-vue';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import AiBusinessWorkbench from '@/components/common/AiBusinessWorkbench.vue';
import AiAgentToolReceipt from '@/components/common/AiAgentToolReceipt.vue';
import { useAiChatSurface } from '@/composables/useAiChatSurface';
import AiHistoryStatus from '@/components/common/AiHistoryStatus.vue';
import renderMarkdown from '@/utils/markdownRenderer';
import {
  AI_QUICK_PROMPTS,
  formatToolDisplayName,
  formatArgsToBusinessTags,
  resolveWebAiRoute,
} from '@/utils/aiAgentPresentation';

const router = useRouter();
const {
  aiAgent,
  maxMessageLength,
  messages,
  loading,
  historyLoading,
  historyError,
  historyHasMore,
  clearingHistory,
  operationStates,
  input: inputPrompt,
  focused: isInputFocused,
  canSend,
  canOperate,
  userName: currentUserName,
  userAvatar,
  userInitial,
  scrollRef: chatScrollRef,
  messagesRef: messagesContainerRef,
  welcomeRef: welcomeContainerRef,
  textareaRef,
  send: sendMessage,
  confirmOperation,
  recoverOperation,
  selectCandidate,
  reloadHistory,
  loadMoreHistory,
  selectPrompt: handleSelectPrompt,
  handleEnterPress,
  resizeTextarea: autoResizeTextarea,
  handleUserScroll,
} = useAiChatSurface();
const { receiptLogs, currentWorkbenchData } = storeToRefs(aiAgent);
const quickPrompts = AI_QUICK_PROMPTS;
const activeTab = ref('workbench');
const workbenchEditing = ref(false);
const receiptFilter = ref('all');
const filteredReceiptLogs = computed(() =>
  receiptLogs.value.filter(
    (log) =>
      receiptFilter.value === 'all' ||
      (receiptFilter.value === 'mutation' ? log.isMutation : !log.isMutation)
  )
);
watch(currentWorkbenchData, (data) => {
  if (data) activeTab.value = 'workbench';
});

function handleShowWorkbench(message) {
  aiAgent.selectWorkbench(message);
  activeTab.value = 'workbench';
}

function goToRoute(route, query = {}) {
  const target = resolveWebAiRoute(typeof route === 'string' ? route : route?.path);
  if (!target) return;
  router.push(
    typeof route === 'object'
      ? { ...route, path: target }
      : Object.keys(query).length
        ? { path: target, query }
        : target
  );
}

function handleBubbleClick(event) {
  const link = event.target?.closest?.('a[data-internal-route="true"]');
  if (!link) return;
  event.preventDefault();
  goToRoute(link.getAttribute('href'));
}

async function handleClearChat() {
  try {
    await ElMessageBox.confirm(
      '清空此账号在电脑和手机上的 AI 对话历史及回执展示吗？',
      '清空 AI 历史',
      {
        confirmButtonText: '清空',
        cancelButtonText: '取消',
        type: 'warning',
      }
    );
  } catch {
    return;
  }
  const owner = aiAgent.owner;
  try {
    const result = await aiAgent.clearChat();
    if (result && owner === aiAgent.owner) ElMessage.success('已清空此账号的 AI 历史');
  } catch (error) {
    if (owner === aiAgent.owner) ElMessage.error(error.message || '历史清空失败，原记录仍保留');
  }
}
</script>

<style scoped>
.openmuse-agent-layout {
  display: flex;
  height: calc(100vh - 84px);
  background: #f1f5f9;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 4px 24px rgba(15, 23, 42, 0.08);
  border: 1px solid #e2e8f0;
}
.chat-surface {
  flex: 1.25;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: #ffffff;
  border-right: 1px solid #e2e8f0;
  position: relative;
}

.surface-header {
  height: 64px;
  padding: 0 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #f1f5f9;
  background: #ffffff;
}

.header-status {
  display: flex;
  align-items: center;
  gap: 12px;
}

.status-pulse {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #10b981;
  box-shadow: 0 0 10px #10b981;
}

.agent-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.agent-name {
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
}

.db-badge {
  font-size: 11px;
  color: #10b981;
  font-weight: 600;
}

.model-sub {
  font-size: 11.5px;
  color: #64748b;
  margin-top: 2px;
}

.icon-pill-btn {
  background: #f1f5f9;
  border: 1px solid #e2e8f0;
  color: #64748b;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: all 0.2s;
}

.icon-pill-btn:hover:not(:disabled) {
  background: #fee2e2;
  color: #dc2626;
  border-color: #fecaca;
}

.icon-pill-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.surface-messages {
  flex: 1;
  overflow-y: auto;
  padding: 24px;
}

.empty-welcome {
  max-width: 680px;
  margin: 40px auto 0;
  text-align: center;
}

.welcome-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #f0fdf4;
  color: #166534;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 10px;
  border-radius: 8px;
  border: 1px solid #bbf7d0;
  margin-bottom: 12px;
}

.badge-dot {
  width: 6px;
  height: 6px;
  background: #16a34a;
  border-radius: 50%;
}

.welcome-heading {
  font-size: 24px;
  font-weight: 800;
  color: #0f172a;
  margin: 0 0 10px;
}

.welcome-sub {
  font-size: 13.5px;
  color: #64748b;
  line-height: 1.6;
  margin: 0 0 28px;
}

.prompt-pill-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  text-align: left;
}

.quick-pill-card {
  background: #ffffff;
  border: 1.5px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
  cursor: pointer;
  transition: all 0.2s;
}

.quick-pill-card:hover {
  transform: translateY(-2px);
  border-color: #0284c7;
  box-shadow: 0 8px 20px rgba(2, 132, 199, 0.1);
}

.pill-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.pill-category {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 6px;
}

.cat-purple {
  background: #f3e8ff;
  color: #7e22ce;
}
.cat-emerald {
  background: #d1fae5;
  color: #047857;
}
.cat-blue {
  background: #e0f2fe;
  color: #0369a1;
}
.cat-amber {
  background: #fef3c7;
  color: #b45309;
}

.pill-arrow {
  color: #94a3b8;
  font-size: 12px;
}

.pill-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #1e293b;
  margin-bottom: 4px;
}

.pill-text {
  font-size: 12px;
  color: #64748b;
  line-height: 1.45;
}
.message-thread {
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.thread-message {
  display: flex;
  gap: 14px;
}

.thread-message.is-user {
  flex-direction: row-reverse;
}

.message-avatar {
  flex-shrink: 0;
}

.user-avatar-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
}

.av-user-img {
  background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%);
  color: #ffffff;
  font-weight: 700;
  box-shadow: 0 4px 12px rgba(2, 132, 199, 0.25);
  border: 2px solid #ffffff;
}

:deep(.av-user-img img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
}

.avatar-box {
  width: 36px;
  height: 36px;
  border-radius: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
}

.avatar-bot {
  background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
  color: #38bdf8;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.25);
}

.message-body {
  min-width: 0;
  max-width: 86%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.thread-message.is-user .message-body {
  align-items: flex-end;
}

.message-meta {
  display: flex;
  gap: 8px;
  font-size: 11.5px;
  color: #94a3b8;
}
.receipt-badge.success {
  background: #dcfce7;
  color: #15803d;
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 4px;
}

.business-args-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.biz-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 4px;
  font-size: 11px;
  color: #1d4ed8;
  font-weight: 500;
  line-height: 1.4;
}
.bubble-box {
  padding: 14px 18px;
  border-radius: 14px;
  font-size: 14px;
  line-height: 1.65;
}

.thread-message.is-user .bubble-box {
  background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%);
  color: #ffffff;
  border-bottom-right-radius: 4px;
  box-shadow: 0 4px 14px rgba(2, 132, 199, 0.22);
}

.thread-message.is-assistant .bubble-box {
  background: #ffffff;
  color: #1e293b;
  border: 1px solid #e2e8f0;
  border-bottom-left-radius: 4px;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.04);
}
.thinking-pill {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  background: #f1f5f9;
  padding: 10px 16px;
  border-radius: 12px;
  color: #475569;
  font-size: 13px;
}

.thinking-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid #cbd5e1;
  border-top-color: #0284c7;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.surface-footer {
  padding: 16px 24px 18px;
  border-top: 1px solid #f1f5f9;
  background: #ffffff;
}

.composer-card {
  display: flex;
  flex-direction: column;
  background: #ffffff;
  border: 1.5px solid #e2e8f0;
  border-radius: 18px;
  padding: 10px 14px 10px 16px;
  box-shadow:
    0 4px 20px -2px rgba(15, 23, 42, 0.05),
    0 2px 6px -1px rgba(15, 23, 42, 0.02);
  transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
  position: relative;
}

.composer-card:hover {
  border-color: #cbd5e1;
}

.composer-card:focus-within,
.composer-card.is-focused {
  border-color: #0284c7;
  background: #ffffff;
  box-shadow:
    0 8px 30px -4px rgba(2, 132, 199, 0.16),
    0 0 0 3.5px rgba(2, 132, 199, 0.08);
}
.composer-textarea,
.composer-textarea:focus,
.composer-textarea:focus-visible,
.composer-textarea:focus-within,
.composer-textarea:active,
.composer-textarea:hover,
textarea.composer-textarea:focus-visible {
  outline: none !important;
  outline-offset: 0 !important;
  border: none !important;
  box-shadow: none !important;
  -webkit-tap-highlight-color: transparent !important;
}

.composer-textarea {
  width: 100%;
  border: none;
  background: transparent;
  resize: none;
  font-size: 14.5px;
  line-height: 1.6;
  color: #1e293b;
  min-height: 44px;
  max-height: 140px;
  padding: 2px 0 6px 0;
  box-sizing: border-box;
  font-family: inherit;
  transition: height 0.15s ease;
}

.composer-textarea::placeholder {
  color: #94a3b8;
  font-size: 13.5px;
}

.composer-bottom-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid #f8fafc;
  margin-top: 2px;
}

.composer-meta-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.live-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: #f0fdf4;
  color: #166534;
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid #bbf7d0;
}

.live-pulse-dot {
  width: 6px;
  height: 6px;
  background: #16a34a;
  border-radius: 50%;
  box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.2);
}

.shortcut-tip {
  font-size: 11.5px;
  color: #94a3b8;
}

.composer-actions-right {
  display: flex;
  align-items: center;
}

.composer-send-btn {
  width: 36px;
  height: 36px;
  border-radius: 11px;
  border: 1px solid #e2e8f0;
  background: #f1f5f9;
  color: #94a3b8;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  cursor: not-allowed;
  transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  padding: 0;
}

.composer-send-btn.is-active {
  background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%);
  border-color: transparent;
  color: #ffffff;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(2, 132, 199, 0.35);
}

.composer-send-btn.is-active:hover {
  transform: translateY(-1px) scale(1.05);
  box-shadow: 0 6px 16px rgba(2, 132, 199, 0.45);
}

.composer-send-btn.is-active:active {
  transform: scale(0.96);
}

.footer-tip {
  margin-top: 10px;
  font-size: 11.5px;
  color: #94a3b8;
  text-align: center;
  letter-spacing: 0.2px;
}
.inspector-surface {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: #f8fafc;
}

.is-editing-details .chat-surface {
  flex: 0.6;
  min-width: 320px;
}

.is-editing-details .inspector-surface {
  flex: 1.8;
}

@media (max-width: 1550px) {
  .is-editing-details .chat-surface {
    display: none;
  }

  .is-editing-details .inspector-surface {
    flex: 1;
  }
}

@media (max-width: 900px) {
  .is-editing-details .inspector-header {
    height: auto;
    min-height: 64px;
    flex-wrap: wrap;
    gap: 8px;
    padding: 12px;
  }

  .is-editing-details .inspector-body {
    padding: 12px;
  }

  .is-editing-details .inspector-tabs {
    flex-wrap: wrap;
  }
}

.inspector-header {
  height: 64px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid #e2e8f0;
  background: #ffffff;
}

.inspector-tabs {
  display: flex;
  gap: 8px;
}

.inspector-tab-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: #64748b;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
}

.inspector-tab-btn:hover {
  background: #f1f5f9;
  color: #0f172a;
}

.inspector-tab-btn.is-active {
  background: #0f172a;
  color: #ffffff;
}

.badge-count {
  background: #0284c7;
  color: #ffffff;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 10px;
}

.text-tool-btn {
  background: transparent;
  border: none;
  color: #0284c7;
  font-size: 12.5px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 4px;
}

.text-tool-btn:hover {
  text-decoration: underline;
}

.inspector-body {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.empty-inspector {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 360px;
  color: #94a3b8;
  text-align: center;
}

.empty-icon {
  font-size: 48px;
  color: #cbd5e1;
  margin-bottom: 12px;
}

.empty-inspector p {
  margin: 0 0 6px;
  font-size: 15px;
  font-weight: 600;
  color: #475569;
}

.empty-inspector span {
  font-size: 12.5px;
  max-width: 260px;
  line-height: 1.5;
}
.inspector-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 18px;
  margin-bottom: 18px;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.04);
}

.card-hero {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 14px;
  border-bottom: 1px solid #f1f5f9;
  padding-bottom: 12px;
}

.hero-title {
  font-size: 16px;
  font-weight: 800;
  color: #0f172a;
}

.hero-code {
  font-size: 12px;
  color: #64748b;
  margin-top: 3px;
}
.empty-workbench-guide {
  padding: 24px 16px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.guide-header {
  text-align: center;
}

.guide-badge {
  display: inline-block;
  background: #f1f5f9;
  color: #0284c7;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 6px;
  margin-bottom: 8px;
  border: 1px solid #e2e8f0;
}

.guide-title {
  margin: 0 0 6px;
  font-size: 18px;
  font-weight: 800;
  color: #0f172a;
}

.guide-desc {
  margin: 0;
  font-size: 12.5px;
  color: #64748b;
}

.guide-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.guide-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px;
  cursor: pointer;
  transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.guide-card:hover {
  transform: translateY(-2px);
  border-color: #0284c7;
  box-shadow: 0 8px 20px rgba(2, 132, 199, 0.08);
}

.gc-icon {
  font-size: 20px;
  margin-bottom: 2px;
}

.gc-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #1e293b;
}

.gc-sub {
  font-size: 11.5px;
  color: #64748b;
  line-height: 1.4;
}
.receipt-filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid #e2e8f0;
}

.rf-chips {
  display: flex;
  gap: 8px;
}

.rf-chip {
  background: #ffffff;
  border: 1px solid #cbd5e1;
  color: #475569;
  font-size: 11.5px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 20px;
  cursor: pointer;
  transition: all 0.2s;
}

.rf-chip:hover {
  border-color: #94a3b8;
  color: #0f172a;
}

.rf-chip.is-active {
  background: #0f172a;
  color: #ffffff;
  border-color: #0f172a;
}

.rf-chip.mutation.is-active {
  background: #ea580c;
  color: #ffffff;
  border-color: #ea580c;
}

.receipts-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.receipt-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px;
  transition: all 0.2s;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.02);
}

.receipt-card.is-mutation-card {
  border-color: #fdba74;
  background: linear-gradient(180deg, #fffbeb 0%, #ffffff 100%);
  box-shadow: 0 4px 14px rgba(234, 88, 12, 0.06);
}

.rcpt-top-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.rcpt-badge-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rcpt-type-pill {
  font-size: 10.5px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 5px;
}

.rcpt-type-pill.is-mutation {
  background: #fee2e2;
  color: #dc2626;
  border: 1px solid #fecaca;
}

.rcpt-type-pill.is-query {
  background: #e0f2fe;
  color: #0369a1;
  border: 1px solid #bae6fd;
}

.rcpt-tool-lbl {
  font-size: 13px;
  font-weight: 700;
  color: #0f172a;
}

.rcpt-time {
  font-size: 11px;
  color: #94a3b8;
}
.mutation-diff-box {
  background: #ffffff;
  border: 1.5px dashed #f97316;
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
}

.mdb-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-bottom: 6px;
}

.mdb-k {
  color: #64748b;
}

.mdb-action {
  color: #ea580c;
  font-weight: 700;
}

.mdb-target {
  background: #f1f5f9;
  color: #0f172a;
  padding: 1px 6px;
  border-radius: 4px;
  font-family: monospace;
}

.mdb-diff-grid {
  display: flex;
  align-items: center;
  gap: 10px;
  background: #f8fafc;
  padding: 8px 10px;
  border-radius: 6px;
  margin-top: 6px;
}

.mdb-cell {
  flex: 1;
  font-size: 12px;
}

.mdb-cell.before .mdb-lbl {
  color: #94a3b8;
}
.mdb-cell.before .mdb-val {
  color: #64748b;
  text-decoration: line-through;
}
.mdb-arrow {
  color: #ea580c;
  font-weight: 800;
  font-size: 14px;
}
.mdb-cell.after .mdb-lbl {
  color: #16a34a;
  font-weight: 600;
}
.mdb-cell.after .mdb-val-new {
  color: #15803d;
  font-size: 13px;
}

.rcpt-summary {
  font-size: 12.5px;
  color: #334155;
  line-height: 1.5;
  margin-bottom: 8px;
}

.rcpt-footer-args {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 11px;
  padding-top: 6px;
  border-top: 1px solid #f1f5f9;
}

.args-k {
  color: #94a3b8;
  white-space: nowrap;
}

.rcpt-footer-args code {
  color: #64748b;
  word-break: break-all;
  font-family: monospace;
}
:deep(.bubble-text) {
  font-size: 14px;
  line-height: 1.65;
  color: #1e293b;
}

:deep(.bubble-text .md-p) {
  margin: 0 0 10px 0;
}
:deep(.bubble-text .md-p:last-child) {
  margin-bottom: 0;
}

:deep(.bubble-text .md-h1),
:deep(.bubble-text .md-h2),
:deep(.bubble-text .md-h3),
:deep(.bubble-text .md-h4) {
  color: #0f172a;
  font-weight: 700;
  margin: 14px 0 8px;
  line-height: 1.35;
}
:deep(.bubble-text .md-h1) {
  font-size: 16px;
  border-bottom: 1px solid #e2e8f0;
  padding-bottom: 4px;
}
:deep(.bubble-text .md-h2) {
  font-size: 15px;
  border-bottom: 1px solid #e2e8f0;
  padding-bottom: 3px;
}
:deep(.bubble-text .md-h3) {
  font-size: 14px;
}
:deep(.bubble-text .md-h4) {
  font-size: 13px;
}

:deep(.bubble-text .md-table-wrap) {
  width: 100%;
  overflow-x: auto;
  margin: 12px 0;
  border-radius: 8px;
  border: 1px solid #e2e8f0;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.03);
}

:deep(.bubble-text .md-table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  background: #ffffff;
}

:deep(.bubble-text .md-table th) {
  background: #f8fafc;
  color: #334155;
  font-weight: 700;
  padding: 9px 14px;
  border-bottom: 1px solid #cbd5e1;
  text-align: left;
  white-space: nowrap;
}

:deep(.bubble-text .md-table td) {
  padding: 9px 14px;
  border-bottom: 1px solid #f1f5f9;
  color: #1e293b;
}

:deep(.bubble-text .md-table tr:last-child td) {
  border-bottom: none;
}

:deep(.bubble-text .md-table tr:hover td) {
  background: #f0fdf4;
}

:deep(.bubble-text .md-blockquote) {
  margin: 10px 0;
  padding: 8px 14px;
  background: #f0f9ff;
  border-left: 3.5px solid #0284c7;
  border-radius: 0 8px 8px 0;
  color: #0369a1;
  font-size: 13px;
  line-height: 1.55;
}

:deep(.bubble-text .md-inline-code) {
  background: #f1f5f9;
  color: #0369a1;
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 12.5px;
  font-family: monospace;
}

:deep(.bubble-text .md-code-block) {
  background: #0f172a;
  color: #f8fafc;
  padding: 12px;
  border-radius: 8px;
  overflow-x: auto;
  font-size: 12.5px;
  margin: 10px 0;
}

:deep(.bubble-text .md-ul),
:deep(.bubble-text .md-ol) {
  margin: 6px 0 10px 20px;
  padding: 0;
  font-size: 13.5px;
  color: #334155;
}

:deep(.bubble-text .md-ul li),
:deep(.bubble-text .md-ol li) {
  margin-bottom: 4px;
}

.thread-message.is-user :deep(.bubble-text) {
  color: #ffffff !important;
}
.thread-message.is-user :deep(.bubble-text .md-inline-code) {
  background: rgba(255, 255, 255, 0.2);
  color: #ffffff;
}
.guide-card {
  text-align: left;
  font: inherit;
}
.receipt-badge.warning {
  color: #a16207;
  background: #fef9c3;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
}
.receipt-badge.danger {
  color: #b91c1c;
  background: #fee2e2;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
}
.receipt-badge.info {
  color: #475569;
  background: #f1f5f9;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
}
.guide-card,
.quick-pill-card {
  text-align: left;
  font: inherit;
}
</style>
