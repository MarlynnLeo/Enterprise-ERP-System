<template>
  <div class="kacon-agent-page">
    <header class="agent-page-header">
      <div class="header-left">
        <div class="title-row">
          <el-button
            size="small"
            class="sidebar-toggle-btn"
            :title="sidebarCollapsed ? '展开对话记录' : '收起对话记录'"
            @click="sidebarCollapsed = !sidebarCollapsed"
          >
            {{ sidebarCollapsed ? '展开记录' : '收起记录' }}
          </el-button>
          <h1 class="page-title">Kacon ERP 智能助手</h1>
          <el-tag size="small" type="success" effect="plain">MES 直连</el-tag>
        </div>
        <p class="page-subtitle">
          原生多轮工具调用引擎：实时查表、只读 SQL 统计分析、受控业务接口调用与管理员写 SQL 二次确认
        </p>
      </div>

      <div class="header-actions">
        <el-button
          v-if="canOpenAiSettings"
          size="small"
          @click="router.push('/system/ai-settings')"
        >
          AI 模型设置
        </el-button>
        <el-button
          type="primary"
          plain
          size="small"
          :loading="creatingSession"
          @click="handleNewSession"
        >
          + 新建对话
        </el-button>
      </div>
    </header>

    <div class="agent-page-body">
      <!-- 左侧对话记录侧边栏 -->
      <aside v-show="!sidebarCollapsed" class="session-sidebar">
        <div class="session-sidebar-top">
          <el-button
            type="primary"
            class="new-chat-btn"
            :loading="creatingSession"
            @click="handleNewSession"
          >
            + 新建对话
          </el-button>
        </div>

        <div class="session-section-label">
          <span>对话记录</span>
          <span v-if="store.sessions.length > 0" class="session-count">
            {{ store.sessions.length }}
          </span>
        </div>

        <div class="session-list">
          <div
            v-if="store.sessionsLoading && store.sessions.length === 0"
            class="session-empty"
          >
            正在加载对话记录…
          </div>

          <div
            v-else-if="store.sessions.length === 0"
            class="session-empty"
          >
            暂无历史对话记录
          </div>

          <button
            v-for="item in store.sessions"
            :key="item.generation"
            type="button"
            class="session-item"
            :class="{ 'is-active': item.generation === store.activeGeneration }"
            :title="item.title"
            @click="handleSelectSession(item.generation)"
          >
            <div class="session-item-title">{{ item.title }}</div>
            <div class="session-item-meta">
              <span>{{ formatSessionTime(item.updatedAt) }}</span>
              <span>{{ item.messageCount > 0 ? `${item.messageCount} 条` : '新会话' }}</span>
            </div>
          </button>
        </div>
      </aside>

      <!-- 右侧主对话区 -->
      <main class="session-main">
        <KaconAgentThread />
      </main>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import KaconAgentThread from '@/components/common/KaconAgentThread.vue';
import { useAiAgentStore } from '@/stores/aiAgent';
import { useAuthStore } from '@/stores/auth';
import { usePermissionStore } from '@/stores/permissionStore';

const router = useRouter();
const store = useAiAgentStore();
const authStore = useAuthStore();
const permissionStore = usePermissionStore();

const sidebarCollapsed = ref(false);
const creatingSession = ref(false);

const ownerKey = computed(() => String(authStore.user?.id || authStore.user?.username || ''));

const canOpenAiSettings = computed(() => {
  if (typeof permissionStore.hasPermission === 'function') {
    return permissionStore.hasPermission('system:settings:read');
  }
  return authStore.user?.role === 'admin';
});

function pad2(num) {
  return String(num).padStart(2, '0');
}

function formatSessionTime(rawDate) {
  if (!rawDate) return '';
  const date = new Date(rawDate);
  if (Number.isNaN(date.getTime())) return '';

  const now = new Date();
  const timeStr = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) {
    return `今天 ${timeStr}`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) {
    return `昨天 ${timeStr}`;
  }

  if (date.getFullYear() === now.getFullYear()) {
    return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${timeStr}`;
  }
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

onMounted(() => {
  void store.ensureLoaded(ownerKey.value);
});

watch(ownerKey, (nextKey, prevKey) => {
  if (nextKey !== prevKey) {
    store.reset();
    if (nextKey) void store.ensureLoaded(nextKey);
  }
});

async function handleNewSession() {
  if (creatingSession.value) return;
  creatingSession.value = true;
  try {
    await store.startNewSession();
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '新建对话失败');
  } finally {
    creatingSession.value = false;
  }
}

async function handleSelectSession(generation) {
  await store.selectSession(generation);
}
</script>

<style scoped>
.kacon-agent-page {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: var(--color-bg-base, var(--el-bg-color));
  border: none;
  border-radius: 0;
  overflow: hidden;
}

.agent-page-header {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--color-border-lighter, var(--el-border-color-lighter));
  background: var(--color-bg-page, var(--el-bg-color-page));
}

.header-left {
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sidebar-toggle-btn {
  padding: 4px 10px;
}

.page-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary, var(--el-text-color-primary));
}

.page-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--color-text-secondary, var(--el-text-color-secondary));
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.agent-page-body {
  flex: 1 1 0%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: row;
}

.session-sidebar {
  width: 248px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border-right: 1px solid var(--color-border-lighter, var(--el-border-color-lighter));
  background: var(--color-bg-section, var(--el-bg-color-page));
}

.session-sidebar-top {
  flex-shrink: 0;
  padding: 12px 12px 8px;
}

.new-chat-btn {
  width: 100%;
  justify-content: center;
  font-weight: 500;
}

.session-section-label {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 14px;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary, var(--el-text-color-secondary));
}

.session-count {
  padding: 0 6px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 500;
  background: var(--color-bg-hover, var(--el-fill-color));
  color: var(--color-text-secondary, var(--el-text-color-secondary));
}

.session-list {
  flex: 1 1 0%;
  min-height: 0;
  overflow-y: auto;
  padding: 4px 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.session-empty {
  padding: 24px 12px;
  text-align: center;
  font-size: 12px;
  color: var(--color-text-secondary, var(--el-text-color-secondary));
}

.session-item {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 9px 10px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--color-text-primary, var(--el-text-color-primary));
  cursor: pointer;
  text-align: left;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.session-item:hover {
  background: var(--color-bg-hover, var(--el-fill-color-light));
}

.session-item.is-active {
  background: var(--color-primary-light-9, var(--el-color-primary-light-9));
  border-color: color-mix(in srgb, var(--color-primary, #409eff) 35%, transparent);
}

.session-item-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--color-text-primary, var(--el-text-color-primary));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-item.is-active .session-item-title {
  color: var(--color-primary, var(--el-color-primary));
  font-weight: 600;
}

.session-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--color-text-secondary, var(--el-text-color-secondary));
}

.session-main {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

@media (max-width: 960px) {
  .session-sidebar {
    width: 210px;
  }
}
</style>
