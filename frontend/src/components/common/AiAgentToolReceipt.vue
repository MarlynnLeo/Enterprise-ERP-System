<template>
  <article class="ai-tool-receipt">
    <button
      type="button"
      class="ai-tool-header"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span class="ai-tool-name">{{ formatToolDisplayName(tool) }}</span>
      <span :class="['ai-tool-status', state.tone]">{{ state.label }}</span>
      <span class="ai-tool-arrow" :class="{ 'is-open': expanded }" aria-hidden="true">⌄</span>
    </button>
    <div v-show="expanded" class="ai-tool-body">
      <span class="ai-tool-caption">业务对象</span>
      <div v-if="tags.length" class="ai-tool-tags">
        <span v-for="tag in tags" :key="tag">{{ tag }}</span>
      </div>
      <span v-else class="ai-tool-caption">未指定筛选对象</span>
    </div>
  </article>
</template>

<script setup>
import { computed, ref } from 'vue';
import {
  formatArgsToBusinessTags,
  formatToolDisplayName,
  getToolExecutionState,
} from '@/utils/aiAgentPresentation';

const props = defineProps({
  tool: { type: [String, Array], required: true },
  args: { type: [Object, Array], default: null },
  result: { type: [Object, Array], default: null },
});
const expanded = ref(false);
const tags = computed(() => formatArgsToBusinessTags(props.args));
const state = computed(() => getToolExecutionState(props.result));
</script>

<style scoped>
.ai-tool-receipt {
  margin-bottom: 8px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-base, #fff);
  overflow: hidden;
}
.ai-tool-header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  color: var(--color-text-primary, #1e293b);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.ai-tool-name {
  flex: 1;
  font-size: 12px;
  font-weight: 600;
}
.ai-tool-status {
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 11px;
  white-space: nowrap;
  background: var(--color-bg-section, #f8fafc);
}
.ai-tool-status.success {
  color: var(--color-success, #15803d);
}
.ai-tool-status.warning {
  color: var(--color-warning, #a16207);
}
.ai-tool-status.danger {
  color: var(--color-danger, #b91c1c);
}
.ai-tool-arrow {
  transition: transform 0.15s;
}
.ai-tool-arrow.is-open {
  transform: rotate(180deg);
}
.ai-tool-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-top: 1px solid var(--color-border-base, #e2e8f0);
}
.ai-tool-caption {
  font-size: 11px;
  color: var(--color-text-secondary, #64748b);
}
.ai-tool-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
}
.ai-tool-tags span {
  padding: 2px 6px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 4px;
  color: var(--color-text-primary, #1e293b);
}
</style>
