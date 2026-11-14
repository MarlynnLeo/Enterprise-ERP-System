<template>
  <div class="ai-history-status">
    <div class="history-actions">
      <span>{{ loading ? '正在读取历史记录…' : '对话按账号保存，电脑和手机共用历史' }}</span>
      <button type="button" :disabled="loading || clearing" @click="$emit('refresh')">
        刷新历史
      </button>
      <button
        v-if="hasMore"
        class="ai-history-more"
        type="button"
        :disabled="loading || clearing"
        @click="$emit('more')"
      >
        加载更早记录
      </button>
    </div>
    <div v-if="error" class="history-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" :disabled="loading || clearing" @click="$emit('refresh')">重试</button>
    </div>
  </div>
</template>

<script setup>
defineProps({
  loading: Boolean,
  clearing: Boolean,
  hasMore: Boolean,
  error: { type: String, default: '' },
});
defineEmits(['refresh', 'more']);
</script>

<style scoped>
.ai-history-status {
  margin-bottom: 16px;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.history-actions,
.history-error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.history-actions > span,
.history-error > span {
  flex: 1;
  min-width: 150px;
}
button {
  padding: 4px 12px;
  min-height: 28px;
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-sm, 6px);
  background: var(--color-bg-base);
  color: var(--color-text-regular);
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    border-color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    color 0.15s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
}
button:hover:not(:disabled) {
  background: var(--color-bg-hover);
  border-color: var(--color-border-darker);
  color: var(--color-text-primary);
}
button:active:not(:disabled) {
  transform: scale(0.98);
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
.history-error {
  margin-top: 8px;
  padding: 8px 12px;
  border-radius: var(--radius-sm, 6px);
  background: var(--color-warning-light);
  color: var(--color-warning-text);
}
</style>
