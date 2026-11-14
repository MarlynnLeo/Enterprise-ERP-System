<template>
  <section v-if="modelValue" class="ai-workbench-form" :aria-label="title || '编辑业务明细'">
    <header v-if="title" class="ai-workbench-form-header">
      <h3>{{ title }}</h3>
    </header>
    <div class="ai-workbench-form-body" :aria-busy="loading">
      <p v-if="loading" role="status">正在加载完整明细…</p>
      <div :inert="loading ? true : undefined"><slot /></div>
    </div>
    <footer v-if="$slots.footer" class="ai-workbench-form-footer">
      <slot name="footer" />
    </footer>
  </section>
</template>

<script setup>
import { watch } from 'vue';

defineOptions({ inheritAttrs: false });
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  title: { type: String, default: '' },
  loading: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'close', 'closed']);
watch(
  () => props.modelValue,
  (open, previous) => {
    if (!open && previous) emit('closed');
  }
);
</script>

<style scoped>
.ai-workbench-form {
  min-width: 0;
  width: 100%;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-card, #fff);
  color: var(--color-text-primary, #1e293b);
}
.ai-workbench-form-header {
  padding: 14px 16px;
  border-bottom: 1px solid var(--color-border-base, #e2e8f0);
}
.ai-workbench-form-header h3 {
  margin: 0;
  font-size: 15px;
}
.ai-workbench-form-body {
  min-width: 0;
  padding: 16px;
  overflow-x: auto;
}
.ai-workbench-form-footer {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 16px;
  border-top: 1px solid var(--color-border-base, #e2e8f0);
  background: var(--color-bg-card, #fff);
}
.ai-workbench-form-footer :deep(.dialog-footer) {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.ai-workbench-form-footer :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
