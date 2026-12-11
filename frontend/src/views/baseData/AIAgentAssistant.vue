<template>
  <div class="kacon-agent-page">
    <header class="agent-page-header">
      <div class="header-left">
        <div class="title-row">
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
          size="small"
          :disabled="store.loading || store.messages.length === 0"
          @click="handleClearChat"
        >
          清空对话
        </el-button>
      </div>
    </header>

    <main class="agent-page-body">
      <KaconAgentThread />
    </main>
  </div>
</template>

<script setup>
import { computed, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import KaconAgentThread from '@/components/common/KaconAgentThread.vue';
import { useAiAgentStore } from '@/stores/aiAgent';
import { useAuthStore } from '@/stores/auth';
import { usePermissionStore } from '@/stores/permissionStore';

const router = useRouter();
const store = useAiAgentStore();
const authStore = useAuthStore();
const permissionStore = usePermissionStore();

const ownerKey = computed(() => String(authStore.user?.id || authStore.user?.username || ''));

const canOpenAiSettings = computed(() => {
  if (typeof permissionStore.hasPermission === 'function') {
    return permissionStore.hasPermission('system:settings:read');
  }
  return authStore.user?.role === 'admin';
});

onMounted(() => {
  void store.ensureLoaded(ownerKey.value);
});

watch(ownerKey, (nextKey, prevKey) => {
  if (nextKey !== prevKey) {
    store.reset();
    if (nextKey) void store.ensureLoaded(nextKey);
  }
});

async function handleClearChat() {
  try {
    await ElMessageBox.confirm('确定清空当前账号的 AI 对话记录吗？', '清空对话', {
      confirmButtonText: '清空',
      cancelButtonText: '取消',
      type: 'warning',
    });
  } catch {
    return;
  }
  try {
    await store.clearChat();
    ElMessage.success('已清空对话历史');
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '清空失败');
  }
}
</script>

<style scoped>
.kacon-agent-page {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  width: 100%;
  height: 100%;
  min-height: 0;
  max-height: 100%;
  background: var(--el-bg-color);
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
  padding: 14px 20px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color-page);
}

.header-left {
  min-width: 0;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.page-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.page-subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.agent-page-body {
  flex: 1 1 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
</style>
