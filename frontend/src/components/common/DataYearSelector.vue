<template>
  <el-dropdown
    trigger="click"
    placement="bottom-end"
    :persistent="false"
    @command="handleSelectYear"
  >
    <button
      type="button"
      class="data-year-trigger"
      :class="{ 'is-non-current': !isCurrentDataYear }"
      :title="`当前数据年度：${dataYearLabel}（点击切换年度，基础档案与实时库存不受限制）`"
      :aria-label="`数据年度：${dataYearLabel}`"
    >
      <el-icon :size="15" aria-hidden="true">
        <Calendar />
      </el-icon>
      <span class="data-year-trigger__label">{{ dataYearLabel }}</span>
      <el-icon :size="12" class="data-year-trigger__caret" aria-hidden="true">
        <ArrowDown />
      </el-icon>
    </button>

    <template #dropdown>
      <el-dropdown-menu class="data-year-menu">
        <div class="data-year-menu__header">
          <span class="data-year-menu__title">数据年度筛选</span>
          <span class="data-year-menu__hint">默认展示当年业务单据</span>
        </div>
        <el-dropdown-item
          v-for="year in yearOptions"
          :key="year"
          :command="year"
          :class="{ 'is-active': selectedDataYear === year }"
        >
          <span class="data-year-option">
            <span>
              {{ year }}年
              <em v-if="year === currentYear" class="data-year-option__tag">当年</em>
            </span>
            <el-icon v-if="selectedDataYear === year" :size="14" class="data-year-option__check">
              <Check />
            </el-icon>
          </span>
        </el-dropdown-item>
        <el-dropdown-item
          divided
          :command="ALL_DATA_YEARS"
          :class="{ 'is-active': selectedDataYear === ALL_DATA_YEARS }"
        >
          <span class="data-year-option">
            <span>全部年度</span>
            <el-icon
              v-if="selectedDataYear === ALL_DATA_YEARS"
              :size="14"
              class="data-year-option__check"
            >
              <Check />
            </el-icon>
          </span>
        </el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<script setup>
import { computed } from 'vue';
import { Calendar, ArrowDown, Check } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import 'element-plus/es/components/message/style/css';
import {
  ALL_DATA_YEARS,
  dataYearLabel,
  getAvailableDataYears,
  getCurrentCalendarYear,
  isCurrentDataYear,
  selectedDataYear,
  setDataYear,
} from '@/utils/dataYear';

const currentYear = computed(() => String(getCurrentCalendarYear()));
const yearOptions = computed(() => getAvailableDataYears());

const handleSelectYear = (year) => {
  if (year === selectedDataYear.value) return;
  const applied = setDataYear(year);
  const label = applied === ALL_DATA_YEARS ? '全部年度' : `${applied}年`;
  ElMessage.success(`已切换数据范围至：${label}`);
};
</script>

<style scoped>
.data-year-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--color-border-base);
  border-radius: var(--radius-sm, 6px);
  background: var(--color-bg-base);
  color: var(--color-text-primary);
  font-size: var(--font-size-xs, 12px);
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition:
    color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    background-color var(--transition-fast, 0.15s) var(--transition-timing, ease),
    border-color var(--transition-fast, 0.15s) var(--transition-timing, ease);
}

.data-year-trigger:hover {
  background: var(--color-bg-hover);
  border-color: var(--color-border-darker, var(--color-border-base));
}

.data-year-trigger.is-non-current {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.data-year-trigger:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.data-year-trigger__caret {
  opacity: 0.7;
}

.data-year-menu__header {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 12px 8px;
  border-bottom: 1px solid var(--color-border-light);
  margin-bottom: 4px;
}

.data-year-menu__title {
  font-size: var(--font-size-xs, 12px);
  font-weight: 600;
  color: var(--color-text-primary);
}

.data-year-menu__hint {
  font-size: 11px;
  color: var(--color-text-secondary);
}

.data-year-option {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 116px;
  width: 100%;
}

.data-year-option__tag {
  margin-left: 6px;
  font-style: normal;
  font-size: 11px;
  color: var(--color-primary);
}

.data-year-option__check {
  color: var(--color-primary);
}
</style>
