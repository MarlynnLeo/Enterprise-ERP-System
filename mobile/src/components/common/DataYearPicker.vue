<template>
  <button
    type="button"
    class="data-year-pill"
    :class="{ 'is-non-current': !isCurrentDataYear, 'is-compact': compact }"
    :aria-label="`数据年度：${dataYearLabel}`"
    @click="sheetOpen = true"
  >
    <span class="data-year-pill__text">{{ dataYearLabel }}</span>
    <span class="data-year-pill__caret" aria-hidden="true">▾</span>
  </button>

  <ActionSheet
    v-model:show="sheetOpen"
    :actions="actions"
    title="切换数据年度"
    description="默认显示当年业务单据，基础档案与实时库存不受限制"
    cancel-text="取消"
    close-on-click-action
    teleport="body"
    @select="handleSelect"
  />
</template>

<script setup>
import { computed, ref } from 'vue'
import { ActionSheet, showToast } from 'vant'
import {
  ALL_DATA_YEARS,
  dataYearLabel,
  getAvailableDataYears,
  getCurrentCalendarYear,
  isCurrentDataYear,
  selectedDataYear,
  setDataYear,
} from '@/utils/dataYear'

defineProps({
  compact: {
    type: Boolean,
    default: false,
  },
})

const sheetOpen = ref(false)
const currentYear = computed(() => String(getCurrentCalendarYear()))

const actions = computed(() => {
  const yearItems = getAvailableDataYears().map((year) => ({
    name: year === currentYear.value ? `${year}年（当年）` : `${year}年`,
    value: year,
    color: selectedDataYear.value === year ? 'var(--primary-color, var(--van-primary-color))' : undefined,
  }))
  return [
    ...yearItems,
    {
      name: '全部年度',
      value: ALL_DATA_YEARS,
      color:
        selectedDataYear.value === ALL_DATA_YEARS
          ? 'var(--primary-color, var(--van-primary-color))'
          : undefined,
    },
  ]
})

const handleSelect = (action) => {
  if (!action || action.value === selectedDataYear.value) return
  const applied = setDataYear(action.value)
  const label = applied === ALL_DATA_YEARS ? '全部年度' : `${applied}年`
  showToast(`已切换至${label}`)
}
</script>

<style lang="scss" scoped>
.data-year-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--surface-border);
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
}

.data-year-pill.is-compact {
  height: 30px;
  padding: 0 8px;
}

.data-year-pill.is-non-current {
  border-color: var(--primary-color, var(--van-primary-color));
  color: var(--primary-color, var(--van-primary-color));
}

.data-year-pill__caret {
  font-size: 0.6875rem;
  opacity: 0.75;
}
</style>
