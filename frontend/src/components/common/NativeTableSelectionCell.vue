<template>
  <component
    :is="header ? 'th' : 'td'"
    class="native-table-selection-cell"
    :scope="header ? 'col' : undefined"
    @click.stop
    @dblclick.stop
    @keydown.stop
  >
    <el-checkbox
      :model-value="modelValue"
      :indeterminate="indeterminate"
      :aria-label="label"
      @update:model-value="emit('update:modelValue', $event)"
    />
  </component>
</template>

<script setup>
import { ElCheckbox } from 'element-plus/es/components/checkbox/index'
import 'element-plus/es/components/checkbox/style/css'

defineProps({
  header: Boolean,
  modelValue: Boolean,
  indeterminate: Boolean,
  label: { type: String, required: true }
})
const emit = defineEmits(['update:modelValue'])
</script>

<style scoped>
.native-table-selection-cell {
  width: 45px;
  padding: 0 8px !important;
  text-align: center !important;
}

.native-table-selection-cell :deep(.el-checkbox) {
  height: auto;
  vertical-align: middle;
}

@media print {
  .native-table-selection-cell {
    display: none;
  }
}
</style>
