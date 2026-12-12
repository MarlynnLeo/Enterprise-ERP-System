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
            <span class="drawer-meta-badge">MES 直连</span>
          </div>
          <div class="drawer-actions">
            <el-tooltip content="新建对话" placement="bottom">
              <el-button
                link
                size="small"
                :disabled="store.loading"
                @click="handleNewChat"
              >
                <el-icon><Plus /></el-icon>
              </el-button>
            </el-tooltip>
            <el-tooltip content="展开独立工作台（查看历史对话记录）" placement="bottom">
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
import { ElMessage } from 'element-plus';
import { Close, FullScreen, Plus } from '@element-plus/icons-vue';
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
      store.scrollBottomVersion += 1;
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

async function handleNewChat() {
  try {
    await store.startNewSession();
    ElMessage.success('已开启新对话');
  } catch (err) {
    ElMessage.error(err?.response?.data?.message || err?.message || '新建对话失败');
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
  color: var(--color-text-primary, var(--el-text-color-primary));
}

.drawer-meta-badge {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 7px;
  border-radius: 4px;
  border: 1px solid var(--color-border-base, var(--el-border-color));
  background: var(--color-bg-section, var(--el-fill-color));
  color: var(--color-text-secondary, var(--el-text-color-secondary));
  font-size: 11px;
  font-weight: 500;
}

.drawer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.drawer-thread-wrap {
  position: absolute;
  inset: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
</style>

<style>
.kacon-agent-side-drawer .el-drawer__header {
  margin-bottom: 0;
  padding: 12px 16px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.kacon-agent-side-drawer .el-drawer__body {
  position: relative;
  padding: 0;
  overflow: hidden;
}
</style>
