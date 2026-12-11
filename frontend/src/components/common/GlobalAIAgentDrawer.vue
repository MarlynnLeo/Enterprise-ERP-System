<template>
  <div class="global-ai-agent-container">
    <CutePetCopilotTrigger
      v-if="!isAiWorkspace && !hideTrigger"
      :is-open="drawerVisible"
      :is-thinking="store.loading"
      @click="toggleDrawer"
    />

    <el-drawer
      v-if="drawerEverOpened"
      v-model="drawerVisible"
      direction="rtl"
      size="560px"
      :append-to-body="true"
      class="kacon-agent-side-drawer"
      :destroy-on-close="false"
      :show-close="false"
    >
      <template #header>
        <div class="drawer-header">
          <div class="drawer-title-group">
            <span class="drawer-title">Kacon ERP 智能助手</span>
            <el-tag size="small" type="success" effect="plain">MES 直连</el-tag>
          </div>
          <div class="drawer-actions">
            <el-tooltip content="清空当前账号 AI 对话" placement="bottom">
              <el-button
                link
                size="small"
                :disabled="store.loading || store.messages.length === 0"
                @click="handleClearChat"
              >
                <el-icon><Delete /></el-icon>
              </el-button>
            </el-tooltip>
            <el-tooltip content="展开独立工作台" placement="bottom">
              <el-button link size="small" @click="handleOpenFullScreen">
                <el-icon><FullScreen /></el-icon>
              </el-button>
            </el-tooltip>
            <el-tooltip content="收起抽屉" placement="bottom">
              <el-button link size="small" @click="drawerVisible = false">
                <el-icon><Close /></el-icon>
              </el-button>
            </el-tooltip>
          </div>
        </div>
      </template>

      <div class="drawer-thread-wrap">
        <KaconAgentThread compact />
      </div>
    </el-drawer>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Close, Delete, FullScreen } from '@element-plus/icons-vue';
import CutePetCopilotTrigger from './CutePetCopilotTrigger.vue';
import KaconAgentThread from './KaconAgentThread.vue';
import { KOPILOT_TOGGLE_EVENT } from '@/utils/cutePets';
import { useAiAgentStore } from '@/stores/aiAgent';
import { useAuthStore } from '@/stores/auth';

defineProps({
  hideTrigger: {
    type: Boolean,
    default: false,
  },
});

const router = useRouter();
const route = useRoute();
const store = useAiAgentStore();
const authStore = useAuthStore();

const isAiWorkspace = computed(() => route.name === 'aiAgentAssistant');
const ownerKey = computed(() => String(authStore.user?.id || authStore.user?.username || ''));
const drawerVisible = ref(false);
const drawerEverOpened = ref(false);

watch(
  drawerVisible,
  (visible) => {
    if (visible) {
      drawerEverOpened.value = true;
      void store.ensureLoaded(ownerKey.value);
    }
  },
  { flush: 'sync' }
);

watch(
  isAiWorkspace,
  (active) => {
    if (active) drawerVisible.value = false;
  },
  { flush: 'sync' }
);

watch(ownerKey, (nextKey, prevKey) => {
  if (nextKey !== prevKey) {
    drawerVisible.value = false;
    store.reset();
  }
});

function toggleDrawer() {
  if (isAiWorkspace.value) return;
  drawerVisible.value = !drawerVisible.value;
}

function handleOpenFullScreen() {
  drawerVisible.value = false;
  router.push('/basedata/ai-agent');
}

async function handleClearChat() {
  try {
    await ElMessageBox.confirm('确定清空当前账号的 AI 对话历史吗？', '清空对话', {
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

onMounted(() => {
  window.addEventListener(KOPILOT_TOGGLE_EVENT, toggleDrawer);
});

onBeforeUnmount(() => {
  window.removeEventListener(KOPILOT_TOGGLE_EVENT, toggleDrawer);
});
</script>

<style scoped>
.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 12px;
}

.drawer-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.drawer-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.drawer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.drawer-thread-wrap {
  flex: 1 1 0;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

:deep(.kacon-agent-side-drawer .el-drawer__header) {
  margin-bottom: 0;
  padding: 12px 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

:deep(.kacon-agent-side-drawer .el-drawer__body) {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
</style>
