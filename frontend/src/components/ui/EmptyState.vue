<!--
  统一空状态
-->
<template>
  <div class="erp-empty-state" role="status" :aria-label="title || description || '暂无数据'">
    <el-empty :description="title || description" :image-size="imageSize">
      <template v-if="$slots.default" #default>
        <slot />
      </template>
    </el-empty>
    <p v-if="description && title" class="erp-empty-desc">{{ description }}</p>
    <div v-if="shouldShowYearHint" class="erp-empty-year-hint">
      <span>当前仅展示 {{ selectedDataYear }} 年数据</span>
      <button type="button" class="erp-empty-year-btn" @click="handleViewAllYears">查看全部年度</button>
    </div>
  </div>
</template>

<script setup>
import { computed, useSlots } from 'vue'
import { ALL_DATA_YEARS, isAllDataYears, selectedDataYear, setDataYear } from '@/utils/dataYear'

const props = defineProps({
  title: {
    type: String,
    default: '',
  },
  description: {
    type: String,
    default: '暂无数据',
  },
  imageSize: {
    type: Number,
    default: 120,
  },
  showYearHint: {
    type: Boolean,
    default: true,
  },
});

const slots = useSlots()
const shouldShowYearHint = computed(() => props.showYearHint && !isAllDataYears.value && !slots.default)
const handleViewAllYears = () => setDataYear(ALL_DATA_YEARS)
</script>

<style scoped>
.erp-empty-state {
  padding: 24px 12px;
  text-align: center;
}
.erp-empty-desc {
  margin: 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}
.erp-empty-year-hint {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.erp-empty-year-btn {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-primary, #2563eb);
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
}
.erp-empty-year-btn:hover {
  opacity: 0.85;
}
</style>
