<template>
  <div class="global-ai-agent-container">
    <!-- 1. 全局右下角常驻动态卡通可爱宠物 (Kopi Cat AI 伴随萌宠) -->
    <CutePetCopilotTrigger
      v-if="!isAiWorkspace"
      :is-open="drawerVisible"
      :is-thinking="loading"
      @click="toggleDrawer"
    />

    <!-- 2. 全站伴随抽屉 (OpenMuse 工业级 Copilot Side Drawer) -->
    <el-drawer
      v-if="drawerEverOpened"
      v-model="drawerVisible"
      direction="rtl"
      size="660px"
      :append-to-body="true"
      custom-class="openmuse-side-drawer"
      class="openmuse-side-drawer"
      :destroy-on-close="false"
      :show-close="false"
    >
      <!-- 极简轻量顶栏（仅保留展开与关闭按钮） -->
      <template #header>
        <div class="drawer-minimal-header">
          <div class="header-actions">
            <el-tooltip content="清空此账号的 AI 历史" placement="bottom">
              <button
                type="button"
                class="hdr-btn"
                :disabled="clearingHistory || historyLoading || (messages.length === 0 && !historyHasMore)"
                @click="handleClearChat"
                title="清空此账号的 AI 历史"
              >
                <el-icon><Delete /></el-icon>
              </button>
            </el-tooltip>
            <el-tooltip content="展开独立工作台" placement="bottom">
              <button
                type="button"
                class="hdr-btn expand-btn"
                @click="handleOpenFullScreen"
                title="展开独立工作台"
              >
                <el-icon><FullScreen /></el-icon>
              </button>
            </el-tooltip>
            <el-tooltip content="收起抽屉" placement="bottom">
              <button
                type="button"
                class="hdr-btn close-btn"
                @click="drawerVisible = false"
                title="收起抽屉"
              >
                <el-icon><Close /></el-icon>
              </button>
            </el-tooltip>
          </div>
        </div>
      </template>

      <!-- 消息流视窗 (全层级唯一受控滚动容器) -->
      <div class="drawer-chat-stream" ref="drawerScrollRef" @scroll="handleUserScroll">
        <AiHistoryStatus :loading="historyLoading" :error="historyError" :has-more="historyHasMore"
          :clearing="clearingHistory" @refresh="reloadHistory" @more="loadMoreHistory" />
        <!-- 欢迎看板 (Welcome Hero) -->
        <div v-if="messages.length === 0 && !historyLoading && !historyError" class="drawer-welcome" ref="welcomeContainerRef">
          <div class="welcome-hero-card">
            <div class="hero-top-badge">
              <span class="badge-dot"></span>
              <span>制造协同助手</span>
            </div>
            <h3 class="hero-heading">全域单据与生产协同检索</h3>
            <p class="hero-desc">
              无需跨模块翻找，在此即可直接穿透查询 BOM、库存、工单、销售与采购，支持两两 BOM
              架构深度比对、生产齐套性瓶颈验算与全树克隆。
            </p>
          </div>

          <div class="section-title-bar">
            <span>高频工业指令推荐</span>
          </div>

          <div class="quick-feature-grid">
            <button
              type="button"
              :disabled="!canSend"
              v-for="(card, cIdx) in quickFeatureCards"
              :key="cIdx"
              class="quick-card-item"
              @click="handleSelectChip(card.prompt)"
            >
              <div class="card-tag-row">
                <span :class="['card-tag', 'tag-' + card.color]">{{ card.category }}</span>
                <span class="card-arrow">→</span>
              </div>
              <div class="card-title">{{ card.title }}</div>
              <div class="card-prompt">{{ card.prompt }}</div>
            </button>
          </div>
        </div>

        <!-- 对话消息列表 (真实内容高度源，由 ResizeObserver 精确观测) -->
        <div v-else class="drawer-messages" ref="messagesContainerRef">
          <div
            v-for="msg in messages"
            :key="msg.id"
            :class="['drawer-message-row', msg.role === 'user' ? 'is-user' : 'is-bot']"
          >
            <!-- 头像 -->
            <div class="msg-avatar">
              <div v-if="msg.role === 'user'" class="user-avatar-wrap">
                <el-avatar :size="32" :src="userAvatar" class="av-user-img">
                  {{ userInitial }}
                </el-avatar>
              </div>
              <div v-else class="avatar-box av-bot av-pet-box">
                <CutePetAvatar :size="28" :animated="true" />
              </div>
            </div>

            <!-- 消息主体 -->
            <div class="msg-content-wrap">
              <div class="msg-meta-bar" v-if="msg.role === 'user'">
                <span class="meta-sender-tag">{{ currentUserName }}</span>
              </div>
              <!-- 工具调用回执监控卡 (可展开/折叠) -->
              <AiAgentToolReceipt
                v-if="msg.toolUsed"
                :tool="msg.toolUsed"
                :args="msg.toolArgs"
                :result="msg.toolResult"
              />

              <!-- 消息气泡 -->
              <div class="msg-bubble">
                <div
                  class="bubble-markdown"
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
                  @confirm="confirmOperation"
                  @recover="recoverOperation"
                  @select-candidate="selectCandidate"
                  @navigate="handleNavigate"
                  show-workbench
                  @workbench="handleShowWorkbench(msg)"
                />
              </div>
            </div>
          </div>

          <!-- Loading 状态 -->
          <div v-if="loading" class="drawer-message-row is-bot">
            <div class="msg-avatar">
              <div class="avatar-box av-bot av-pet-box">
                <CutePetAvatar :size="28" :animated="true" />
              </div>
            </div>
            <div class="msg-content-wrap">
              <div class="drawer-thinking">
                <span class="loading-spin"></span>
                <span>正在查询并处理业务数据...</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- 现代化胶囊输入底舱 -->
      <template #footer>
        <div class="drawer-footer-capsule">
          <div class="drawer-composer-card" :class="{ 'is-focused': isDrawerInputFocused }">
            <textarea
              v-model="inputQuery"
              :maxlength="maxMessageLength"
              class="drawer-composer-textarea el-textarea__inner"
              placeholder="问问全站 Agent（如：对比两款BOM差异 / 排产100台缺料验算 / 查线长）..."
              rows="1"
              :disabled="!canSend"
              @focus="isDrawerInputFocused = true"
              @blur="isDrawerInputFocused = false"
              @keydown.enter="handleEnterPress"
              @input="autoResizeDrawerTextarea"
              ref="drawerTextareaRef"
            ></textarea>

            <div class="drawer-composer-bottom">
              <div class="composer-meta-left">
                <span class="live-status-pill">
                  <span class="live-pulse-dot"></span>
                  MES 直连
                </span>
                <span class="shortcut-tip">Enter 发送 · Shift+Enter 换行</span>
              </div>

              <div class="composer-actions-right">
                <button
                  type="button"
                  class="drawer-send-btn"
                  :class="{ 'is-active': inputQuery.trim() && canSend }"
                  :disabled="!inputQuery.trim() || !canSend"
                  @click="handleSend"
                  title="发送指令 (Enter)"
                >
                  <el-icon class="send-icon"><Promotion /></el-icon>
                </button>
              </div>
            </div>
          </div>
          <div class="footer-hint-bar">
            <span>请核对查询范围和业务参数，草稿需在业务页面提交审核。</span>
          </div>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Close, Delete, Promotion, FullScreen } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useAiChatSurface } from '@/composables/useAiChatSurface';
import AiHistoryStatus from '@/components/common/AiHistoryStatus.vue';
import AiAgentResult from './AiAgentResult.vue';
import AiAgentToolReceipt from './AiAgentToolReceipt.vue';
import CutePetCopilotTrigger from './CutePetCopilotTrigger.vue';
import CutePetAvatar from './CutePetAvatar.vue';
import { KOPILOT_TOGGLE_EVENT } from '@/utils/cutePets';
import { AI_QUICK_PROMPTS, resolveWebAiRoute } from '@/utils/aiAgentPresentation';
import { isAiSessionRevoked } from '@/utils/aiOperationSession';
import { escapeHtml } from '@/utils/htmlSecurity';

let loadedMarkdownRenderer = null;
let markdownLoadPromise = null;
const markdownReady = ref(false);

const ensureMarkdownRenderer = () => {
  if (loadedMarkdownRenderer) return Promise.resolve(loadedMarkdownRenderer);
  if (!markdownLoadPromise) {
    markdownLoadPromise = import('@/utils/markdownRenderer')
      .then((mod) => {
        loadedMarkdownRenderer = mod.default;
        markdownReady.value = true;
        return loadedMarkdownRenderer;
      })
      .catch(() => null);
  }
  return markdownLoadPromise;
};

const renderMarkdown = (content) => {
  if (!content) return '';
  if (markdownReady.value && loadedMarkdownRenderer) {
    return loadedMarkdownRenderer(content);
  }
  return `<p class="md-p">${escapeHtml(content).replace(/\r?\n/g, '<br/>')}</p>`;
};

const router = useRouter();
const route = useRoute();
const isAiWorkspace = computed(() => route.name === 'aiAgentAssistant');
const drawerVisible = ref(false);
const drawerEverOpened = ref(false);
watch(drawerVisible, (visible) => {
  if (visible) {
    drawerEverOpened.value = true;
    void ensureMarkdownRenderer();
  }
}, { flush: 'sync' });
watch(isAiWorkspace, (active) => {
  if (active) drawerVisible.value = false;
}, { flush: 'sync' });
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
  input: inputQuery,
  focused: isDrawerInputFocused,
  canSend,
  canOperate,
  userName: currentUserName,
  userAvatar,
  userInitial,
  scrollRef: drawerScrollRef,
  messagesRef: messagesContainerRef,
  welcomeRef: welcomeContainerRef,
  textareaRef: drawerTextareaRef,
  send: handleSend,
  confirmOperation,
  recoverOperation,
  selectCandidate,
  reloadHistory,
  loadMoreHistory,
  selectPrompt: handleSelectChip,
  handleEnterPress,
  resizeTextarea: autoResizeDrawerTextarea,
  handleUserScroll,
} = useAiChatSurface(drawerVisible);
const quickFeatureCards = AI_QUICK_PROMPTS;
watch(
  () => aiAgent.owner,
  (current, previous) => {
    if (isAiSessionRevoked(previous, current)) drawerVisible.value = false;
  },
  { flush: 'sync' }
);

function toggleDrawer() {
  if (isAiWorkspace.value) return;
  drawerVisible.value = !drawerVisible.value;
}

onMounted(() => {
  window.addEventListener(KOPILOT_TOGGLE_EVENT, toggleDrawer);
});

onBeforeUnmount(() => {
  window.removeEventListener(KOPILOT_TOGGLE_EVENT, toggleDrawer);
});

function handleNavigate(route) {
  const target = resolveWebAiRoute(typeof route === 'string' ? route : route?.path);
  if (!target) return;
  router.push(typeof route === 'object' ? { ...route, path: target } : target);
  drawerVisible.value = false;
}

function handleBubbleClick(event) {
  const link = event.target?.closest?.('a[data-internal-route="true"]');
  if (!link) return;
  event.preventDefault();
  handleNavigate(link.getAttribute('href'));
}

function handleOpenFullScreen() {
  drawerVisible.value = false;
  router.push('/basedata/ai-agent');
}

function handleShowWorkbench(message) {
  aiAgent.selectWorkbench(message);
  handleOpenFullScreen();
}

async function handleClearChat() {
  try {
    await ElMessageBox.confirm('清空此账号在电脑和手机上的 AI 对话历史及回执展示吗？', '清空 AI 历史', {
      confirmButtonText: '清空',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch {
    return;
  }
  const owner = aiAgent.owner;
  try {
    await aiAgent.clearChat();
  } catch (error) {
    if (owner === aiAgent.owner) ElMessage.error(error.message || '历史清空失败，原记录仍保留');
  }
}
</script>

<style scoped>
.drawer-minimal-header {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 12px 18px 4px;
  background: transparent !important;
  border: none !important;
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  background: transparent !important;
}

.hdr-btn {
  background: var(--color-bg-base);
  border: 1px solid var(--color-border-base);
  color: var(--color-text-muted);
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
  font-size: 15px;
  box-shadow: none;
}

.hdr-btn:hover {
  background: var(--color-bg-hover);
  color: var(--color-text-primary);
  border-color: var(--color-border-darker);
  box-shadow: none;
}

.hdr-btn.expand-btn:hover {
  background: var(--color-bg-hover);
  color: var(--color-primary);
  border-color: var(--color-primary-light-7);
}

.hdr-btn.close-btn:hover {
  background: var(--color-danger-light);
  color: var(--color-danger);
  border-color: #fecaca;
}
.drawer-chat-stream {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
}

.drawer-welcome {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.welcome-hero-card {
  background: var(--color-bg-base);
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-lg);
  padding: 18px 20px;
  box-shadow: none;
}

.hero-top-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--color-bg-section);
  border: 1px solid var(--color-border-light);
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 6px;
  margin-bottom: 12px;
}

.badge-dot {
  width: 6px;
  height: 6px;
  background: var(--color-success);
  border-radius: 50%;
}

.hero-heading {
  margin: 0 0 8px 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.hero-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--color-text-secondary);
}

.section-title-bar {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text-muted);
  padding-left: 2px;
}

.quick-feature-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.quick-card-item {
  background: var(--color-bg-base);
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-md);
  padding: 12px 14px;
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
}

.quick-card-item:hover {
  border-color: var(--color-border-darker);
  background: var(--color-bg-light);
  box-shadow: none;
}

.card-tag-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.card-tag {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--color-bg-section);
  color: var(--color-text-secondary);
}

.tag-purple,
.tag-emerald,
.tag-blue,
.tag-amber {
  background: var(--color-bg-section);
  color: var(--color-text-secondary);
}

.card-arrow {
  color: var(--color-text-placeholder);
  font-size: 12px;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
}

.quick-card-item:hover .card-arrow {
  color: var(--color-primary);
}

.card-title {
  font-size: 13px;
  font-weight: 700;
  color: var(--color-text-primary);
  margin-bottom: 4px;
}

.card-prompt {
  font-size: 11.5px;
  color: var(--color-text-muted);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.drawer-messages {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.drawer-message-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}

.drawer-message-row.is-user {
  flex-direction: row-reverse;
}

.msg-avatar {
  flex-shrink: 0;
}

.avatar-box {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
}

.user-avatar-wrap {
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.av-user-img {
  background: var(--color-primary);
  color: var(--color-on-primary);
  font-weight: 700;
  box-shadow: none;
  border: 1px solid var(--color-bg-base);
}

:deep(.av-user-img img) {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
}

.msg-meta-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 2px;
}

.meta-sender-tag {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--color-text-muted);
}

.avatar-box.av-bot {
  background: var(--color-primary-light-9);
  color: var(--color-primary);
  box-shadow: none;
}

.msg-content-wrap {
  max-width: 86%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.drawer-message-row.is-user .msg-content-wrap {
  align-items: flex-end;
}
.msg-bubble {
  padding: 14px 18px;
  border-radius: var(--radius-lg);
  font-size: 13.5px;
  line-height: 1.6;
}

.drawer-message-row.is-user .msg-bubble {
  background: var(--color-primary);
  color: var(--color-on-primary);
  border-bottom-right-radius: 4px;
  box-shadow: none;
}

.avatar-box.av-bot.av-pet-box {
  background: transparent !important;
  box-shadow: none !important;
  border: none !important;
  padding: 0 !important;
  display: flex;
  align-items: center;
  justify-content: center;
}

.drawer-message-row.is-bot .msg-bubble {
  background: var(--color-bg-base);
  color: var(--color-text-primary);
  border: 1px solid var(--color-border-base);
  border-bottom-left-radius: 4px;
  box-shadow: none;
}
.drawer-thinking {
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--color-bg-section);
  padding: 10px 14px;
  border-radius: var(--radius-md);
  color: var(--color-text-secondary);
  font-size: 12.5px;
}

.loading-spin {
  width: 14px;
  height: 14px;
  border: 2px solid var(--color-border-darker);
  border-top-color: var(--color-primary);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.drawer-footer-capsule {
  padding: 12px 18px 12px;
  background: var(--color-bg-base);
  border-top: 1px solid var(--color-bg-section);
}

.drawer-composer-card {
  display: flex;
  flex-direction: column;
  background: var(--color-bg-base);
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-lg);
  padding: 10px 12px 8px 14px;
  box-shadow: none;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
}

.drawer-composer-card:hover {
  border-color: var(--color-border-darker);
}

.drawer-composer-card:focus-within,
.drawer-composer-card.is-focused {
  border-color: var(--color-primary);
  background: var(--color-bg-base);
  box-shadow: none;
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
.drawer-composer-textarea,
.drawer-composer-textarea:focus,
.drawer-composer-textarea:focus-visible,
.drawer-composer-textarea:focus-within,
.drawer-composer-textarea:active,
.drawer-composer-textarea:hover,
textarea.drawer-composer-textarea:focus-visible {
  outline: none !important;
  outline-offset: 0 !important;
  border: none !important;
  box-shadow: none !important;
  -webkit-tap-highlight-color: transparent !important;
}

.drawer-composer-textarea {
  width: 100%;
  border: none;
  background: transparent;
  resize: none;
  font-size: 14px;
  line-height: 1.5;
  color: var(--color-text-primary);
  min-height: 38px;
  max-height: 110px;
  padding: 2px 0 4px 0;
  box-sizing: border-box;
  font-family: inherit;
  transition: height 0.15s ease;
}

.drawer-composer-textarea::placeholder {
  color: var(--color-text-placeholder);
  font-size: 13px;
}

.drawer-composer-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 6px;
  border-top: 1px solid var(--color-bg-light);
  margin-top: 2px;
}

.drawer-send-btn {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-base);
  background: var(--color-bg-section);
  color: var(--color-text-placeholder);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  cursor: not-allowed;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease,
    color 0.2s ease;
  padding: 0;
  flex-shrink: 0;
}

.drawer-send-btn.is-active {
  background: var(--color-primary);
  border-color: transparent;
  color: var(--color-on-primary);
  cursor: pointer;
  box-shadow: none;
}

.drawer-send-btn.is-active:hover {
  box-shadow: none;
  background: var(--color-primary-dark-2);
}

.drawer-send-btn.is-active:active {
  background: var(--color-primary-active);
}

.footer-hint-bar {
  margin-top: 8px;
  font-size: 11px;
  color: var(--color-text-placeholder);
  text-align: center;
  line-height: 1.4;
}
:deep(.bubble-markdown) {
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--color-text-primary);
}

:deep(.bubble-markdown .md-p) {
  margin: 0 0 10px 0;
}
:deep(.bubble-markdown .md-p:last-child) {
  margin-bottom: 0;
}

:deep(.bubble-markdown .md-h1),
:deep(.bubble-markdown .md-h2),
:deep(.bubble-markdown .md-h3),
:deep(.bubble-markdown .md-h4) {
  color: var(--color-text-primary);
  font-weight: 700;
  margin: 14px 0 8px;
  line-height: 1.35;
}
:deep(.bubble-markdown .md-h1) {
  font-size: 16px;
  border-bottom: 1px solid var(--color-border-base);
  padding-bottom: 4px;
}
:deep(.bubble-markdown .md-h2) {
  font-size: 15px;
  border-bottom: 1px solid var(--color-border-base);
  padding-bottom: 3px;
}
:deep(.bubble-markdown .md-h3) {
  font-size: 14px;
}
:deep(.bubble-markdown .md-h4) {
  font-size: 13px;
}
:deep(.bubble-markdown .md-table-wrap) {
  width: 100%;
  overflow-x: auto;
  margin: 12px 0;
  border-radius: var(--radius-lg);
  border: 1px solid var(--color-border-base);
  box-shadow: none;
}

:deep(.bubble-markdown .md-table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  background: var(--color-bg-base);
}

:deep(.bubble-markdown .md-table th) {
  background: var(--color-bg-light);
  color: var(--color-text-regular);
  font-weight: 700;
  padding: 8px 12px;
  border-bottom: 1px solid var(--color-border-darker);
  text-align: left;
  white-space: nowrap;
}

:deep(.bubble-markdown .md-table td) {
  padding: 8px 12px;
  border-bottom: 1px solid var(--color-bg-section);
  color: var(--color-text-primary);
}

:deep(.bubble-markdown .md-table tr:last-child td) {
  border-bottom: none;
}

:deep(.bubble-markdown .md-table tr:hover td) {
  background: var(--color-bg-hover);
}
:deep(.bubble-markdown .md-blockquote) {
  margin: 10px 0;
  padding: 8px 14px;
  background: var(--color-primary-light-9);
  border-left: 3.5px solid var(--color-primary);
  border-radius: 0 8px 8px 0;
  color: var(--color-primary-dark-2);
  font-size: 12.5px;
  line-height: 1.55;
}
:deep(.bubble-markdown .md-inline-code) {
  background: var(--color-bg-section);
  color: var(--color-primary-dark-2);
  padding: 2px 5px;
  border-radius: 4px;
  font-size: 12px;
  font-family: monospace;
}

:deep(.bubble-markdown .md-code-block) {
  background: var(--color-text-primary);
  color: var(--color-bg-light);
  padding: 12px;
  border-radius: var(--radius-lg);
  overflow-x: auto;
  font-size: 12px;
  margin: 10px 0;
}
:deep(.bubble-markdown .md-ul),
:deep(.bubble-markdown .md-ol) {
  margin: 6px 0 10px 20px;
  padding: 0;
  font-size: 13px;
  color: var(--color-text-regular);
}

:deep(.bubble-markdown .md-ul li),
:deep(.bubble-markdown .md-ol li) {
  margin-bottom: 4px;
}
.drawer-message-row.is-user :deep(.bubble-markdown) {
  color: var(--color-on-primary) !important;
}
.drawer-message-row.is-user :deep(.bubble-markdown .md-inline-code) {
  background: rgba(255, 255, 255, 0.2);
  color: var(--color-on-primary);
}
.quick-card-item {
  text-align: left;
  font: inherit;
  border-radius: var(--radius-md);
}
.hdr-btn:focus-visible,
.quick-card-item:focus-visible,
.drawer-send-btn:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}
</style>
<style>
.openmuse-side-drawer {
  top: 14px !important;
  right: 14px !important;
  bottom: 14px !important;
  height: calc(100vh - 28px) !important;
  max-height: calc(100vh - 28px) !important;
  max-width: calc(100vw - 28px) !important;
  border-radius: var(--radius-lg) !important;
  box-shadow: none !important;
  overflow: hidden !important;
  background: var(--color-bg-page) !important;
  display: flex !important;
  flex-direction: column !important;
  border: 1px solid var(--color-border-base);
}
.openmuse-side-drawer .drawer-chat-stream {
  flex: 1 1 0% !important;
  min-height: 0 !important;
  height: 100% !important;
  width: 100% !important;
  overflow-y: auto !important;
  overflow-x: hidden !important;
  box-sizing: border-box !important;
  padding: 16px 20px !important;
}
</style>
