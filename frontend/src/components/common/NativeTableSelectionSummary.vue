<template>
  <div class="native-table-selection-summary">
    <span role="status">已选择 <strong>{{ count }}</strong> 项</span>
    <el-button link type="primary" @click.stop="emit('clear')">清空</el-button>
  </div>
</template>

<script setup>
import { ElButton } from 'element-plus/es/components/button/index'
import 'element-plus/es/components/button/style/css'

defineProps({ count: { type: Number, required: true } })
const emit = defineEmits(['clear'])
</script>

<style scoped>
.native-table-selection-summary {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 32px;
  padding: 4px 10px;
  color: var(--color-text-regular);
  background: var(--color-primary-light-9);
  font-size: 13px;
  text-align: left;
}

@media print {
  .native-table-selection-summary {
    display: none;
  }
}
</style>
