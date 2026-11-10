<template>
  <ElTooltip :content="content" :trigger="['hover', 'focus', 'click']" effect="light" placement="top" :show-after="150">
    <button
      type="button"
      class="journal-help"
      :aria-label="`${label}：${content}`"
      @click.stop
      @dblclick.stop
      @keydown.stop
    >
      <InfoFilled aria-hidden="true" />
    </button>
  </ElTooltip>
</template>

<script setup>
import { ElTooltip } from 'element-plus/es/components/tooltip/index'
import 'element-plus/es/components/tooltip/style/css'
import { InfoFilled } from '@element-plus/icons-vue'

defineProps({
  content: { type: String, required: true },
  label: { type: String, default: '列表操作说明' },
})
</script>

<style scoped>
.journal-help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm, 4px);
  background: transparent;
  color: var(--color-text-secondary, #64748b);
  cursor: help;
}

.journal-help svg {
  width: 14px;
  height: 14px;
}

.journal-help:hover {
  color: var(--color-primary-text, var(--color-primary, #2563eb));
  background: var(--color-bg-section, #f8fafc);
}

.journal-help:focus-visible {
  outline: 2px solid var(--color-primary, #2563eb);
  outline-offset: 2px;
}
</style>
