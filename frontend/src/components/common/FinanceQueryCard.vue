<template>
  <el-card class="search-card finance-query-card">
    <el-form
      :inline="true"
      :model="model"
      class="search-form finance-query-card__basic"
      @submit.prevent
      @keyup.enter.capture="handleEnterSearch"
    >
      <slot name="basic" />
      <el-form-item class="finance-query-card__actions">
        <el-button type="primary" :loading="searchLoading" :disabled="searchLoading" @click="handleSearch">{{ searchLabel }}</el-button>
        <el-button @click="$emit('reset')">{{ resetLabel }}</el-button>
        <el-button
          v-if="hasAdvanced"
          class="advanced-search-btn"
          :class="{ 'is-expanded': isExpanded }"
          :aria-expanded="isExpanded"
          @click="toggleExpanded"
        >
          <span>{{ isExpanded ? collapseLabel : expandLabel }}</span>
          <el-icon class="finance-query-card__toggle-icon" :class="{ 'is-expanded': isExpanded }">
            <ArrowDown />
          </el-icon>
        </el-button>
        <slot name="actions" />
      </el-form-item>
    </el-form>

    <transition
      :css="false"
      @before-enter="beforeAdvancedEnter"
      @enter="advancedEnter"
      @after-enter="afterAdvancedEnter"
      @enter-cancelled="onAdvancedEnterCancelled"
      @before-leave="beforeAdvancedLeave"
      @leave="advancedLeave"
      @after-leave="afterAdvancedLeave"
      @leave-cancelled="onAdvancedLeaveCancelled"
    >
      <div
        v-if="hasAdvanced && isExpanded"
        class="finance-query-card__advanced-wrap"
      >
        <el-form
          :inline="true"
          :model="model"
          class="search-form finance-query-card__advanced"
          @submit.prevent
          @keyup.enter.capture="handleEnterSearch"
        >
          <slot name="advanced" />
        </el-form>
      </div>
    </transition>
  </el-card>
</template>

<script setup>
import { computed, getCurrentInstance, onBeforeUnmount, ref, useSlots } from 'vue';
import { ArrowDown } from '@element-plus/icons-vue';

const props = defineProps({
  model: {
    type: Object,
    default: () => ({})
  },
  expanded: {
    type: Boolean,
    default: false
  },
  // loading prop kept for backward compatibility (65+ pages pass it).
  // It is intentionally NOT bound to any button to prevent spinner flash on page load.
  loading: {
    type: Boolean,
    default: false
  },
  searchLoading: {
    type: Boolean,
    default: false
  },
  searchLabel: {
    type: String,
    default: '查询'
  },
  resetLabel: {
    type: String,
    default: '重置'
  },
  expandLabel: {
    type: String,
    default: '高级筛选'
  },
  collapseLabel: {
    type: String,
    default: '收起筛选'
  }
});

const emit = defineEmits(['search', 'reset', 'update:expanded']);

const searchInputTypes = new Set(['text', 'search', 'number', 'email', 'tel', 'url']);
const enterManagedControlSelector = [
  '.el-select',
  '.el-cascader',
  '.el-date-editor',
  '.el-time-picker',
  '.el-time-select',
  '.el-autocomplete',
  '.el-tree-select',
  '.el-mention',
  '[role="combobox"]',
  'input[list]'
].join(', ');

const isSearchInput = (target) => {
  if (!(target instanceof HTMLInputElement)) return false;
  if (target.disabled || target.readOnly || !searchInputTypes.has(target.type)) return false;
  return !target.closest(enterManagedControlSelector);
};

const handleSearch = () => {
  if (props.searchLoading) return;
  emit('search');
};

const handleEnterSearch = (event) => {
  if (!isSearchInput(event.target)) return;

  // Enter may be used to confirm Chinese/Japanese IME composition.
  // Stop legacy input-level Enter listeners without starting a query.
  if (event.isComposing || event.keyCode === 229) {
    event.stopPropagation();
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  handleSearch();
};

const slots = useSlots();
const hasAdvanced = computed(() => Boolean(slots.advanced));
const instance = getCurrentInstance();
const isControlled = computed(() => {
  const vnodeProps = instance?.vnode?.props || {};
  return Object.prototype.hasOwnProperty.call(vnodeProps, 'expanded');
});
const internalExpanded = ref(false);
const isExpanded = computed(() => (isControlled.value ? props.expanded : internalExpanded.value));

const toggleExpanded = () => {
  const nextExpanded = !isExpanded.value;
  internalExpanded.value = nextExpanded;
  emit('update:expanded', nextExpanded);
};

const setAdvancedHeight = (element, height) => {
  element.style.height = height;
};

let activeTransitionCleanup = null;

const cancelActiveTransition = () => {
  if (!activeTransitionCleanup) return;
  const cleanup = activeTransitionCleanup;
  activeTransitionCleanup = null;
  cleanup();
};

const clearAdvancedTransitionState = (element) => {
  if (!element) return;
  element.classList.remove('is-transitioning');
  element.style.height = '';
  element.style.opacity = '';
  element.style.transform = '';
};

const parseTransitionDurationMs = (element) => {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return 0;
  const raw = window.getComputedStyle(element).transitionDuration || '';
  return raw.split(',').reduce((maxMs, token) => {
    const value = token.trim();
    if (!value) return maxMs;
    const numeric = Number.parseFloat(value);
    if (!Number.isFinite(numeric) || numeric <= 0) return maxMs;
    const ms = value.endsWith('ms') ? numeric : numeric * 1000;
    return Math.max(maxMs, ms);
  }, 0);
};

const runAdvancedHeightTransition = (element, targetHeight, targetOpacity, done) => {
  cancelActiveTransition();
  element.classList.add('is-transitioning');
  const durationMs = parseTransitionDurationMs(element);
  if (durationMs <= 1) {
    clearAdvancedTransitionState(element);
    done();
    return;
  }

  let finished = false;
  let fallbackTimer = null;
  const cleanupListeners = () => {
    if (fallbackTimer) {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    element.removeEventListener('transitionend', onEnd);
  };
  const abort = () => {
    finished = true;
    cleanupListeners();
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    cleanupListeners();
    if (activeTransitionCleanup === abort) activeTransitionCleanup = null;
    done();
  };
  const onEnd = (event) => {
    if (event.target !== element || event.propertyName !== 'height') return;
    finish();
  };

  activeTransitionCleanup = abort;
  element.addEventListener('transitionend', onEnd);
  fallbackTimer = window.setTimeout(finish, Math.ceil(durationMs) + 80);

  // Force a synchronous reflow so initial height/opacity are committed before
  // transitioning to the target values, avoiding delayed rAF races.
  void element.offsetHeight;
  setAdvancedHeight(element, targetHeight);
  element.style.opacity = targetOpacity;
};

const beforeAdvancedEnter = (element) => {
  cancelActiveTransition();
  element.classList.add('is-transitioning');
  setAdvancedHeight(element, '0px');
  element.style.opacity = '0';
};

const advancedEnter = (element, done) => {
  runAdvancedHeightTransition(element, `${element.scrollHeight}px`, '1', done);
};

const afterAdvancedEnter = (element) => {
  cancelActiveTransition();
  clearAdvancedTransitionState(element);
};

const onAdvancedEnterCancelled = (element) => {
  cancelActiveTransition();
  clearAdvancedTransitionState(element);
};

const beforeAdvancedLeave = (element) => {
  cancelActiveTransition();
  element.classList.add('is-transitioning');
  setAdvancedHeight(element, `${element.scrollHeight}px`);
  element.style.opacity = '1';
};

const advancedLeave = (element, done) => {
  runAdvancedHeightTransition(element, '0px', '0', done);
};

const afterAdvancedLeave = (element) => {
  cancelActiveTransition();
  clearAdvancedTransitionState(element);
};

const onAdvancedLeaveCancelled = (element) => {
  cancelActiveTransition();
  clearAdvancedTransitionState(element);
};

onBeforeUnmount(() => {
  cancelActiveTransition();
});
</script>

<style scoped>
.finance-query-card__basic,
.finance-query-card__advanced {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  column-gap: 16px;
  row-gap: 12px;
  margin: 0;
}

.finance-query-card__basic :deep(.el-form-item),
.finance-query-card__advanced :deep(.el-form-item) {
  margin-right: 0;
  margin-bottom: 0;
}

/* 搜索表单项固定宽度策略：
   1. 宽度约束加在 el-form-item__content（包裹 input 的容器）上
   2. input 自然填满容器（Element Plus 默认 width:100%）
   3. clearable 的 × 出现/消失只影响 input 内部文字区域缩放，不改变外层容器宽度
   4. 按钮区域位置完全不受影响 */
.finance-query-card__basic :deep(.el-form-item:not(.finance-query-card__actions) .el-form-item__content),
.finance-query-card__advanced :deep(.el-form-item .el-form-item__content) {
  --finance-query-control-width: 200px;
  width: var(--finance-query-control-width);
  flex: 0 0 var(--finance-query-control-width);
}

.finance-query-card__basic :deep(.el-form-item:not(.finance-query-card__actions) .el-form-item__content:has(.el-date-editor--daterange, .el-date-editor--datetimerange, .el-date-editor--monthrange, .el-date-editor--yearrange)),
.finance-query-card__advanced :deep(.el-form-item .el-form-item__content:has(.el-date-editor--daterange, .el-date-editor--datetimerange, .el-date-editor--monthrange, .el-date-editor--yearrange)) {
  --finance-query-control-width: 280px;
}

.finance-query-card__basic :deep(.el-form-item:not(.finance-query-card__actions) .el-form-item__content:has(.el-button-group)),
.finance-query-card__advanced :deep(.el-form-item .el-form-item__content:has(.el-button-group)) {
  --finance-query-control-width: auto;
  width: auto;
  flex: 0 0 auto;
}

.finance-query-card__basic :deep(.el-form-item__content .el-button-group),
.finance-query-card__advanced :deep(.el-form-item__content .el-button-group) {
  display: inline-flex;
  flex-wrap: nowrap;
  white-space: nowrap;
}

.finance-query-card__actions {
  flex: 0 0 auto;
}

.finance-query-card__actions :deep(.el-form-item__content) {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--module-action-gap, 8px);
}

/* Legacy width utilities must not leave short controls inside a full-width field. */
.finance-query-card__basic :deep(.el-form-item:not(.finance-query-card__actions) .el-form-item__content > :is(.el-input, .el-select, .el-cascader, .el-date-editor, .el-input-number)),
.finance-query-card__advanced :deep(.el-form-item .el-form-item__content > :is(.el-input, .el-select, .el-cascader, .el-date-editor, .el-input-number)) {
  width: 100% !important;
  max-width: 100%;
}

.finance-query-card__actions :deep(.el-button),
.finance-query-card__actions :deep(.el-button + .el-button) {
  margin-left: 0 !important;
}

.finance-query-card__actions :deep(.el-dropdown) {
  max-width: 100%;
  margin-left: 0 !important;
}

.finance-query-card__actions :deep(.el-dropdown .el-button) {
  max-width: 100%;
}

.finance-query-card__advanced-wrap {
  overflow: visible;
}

.finance-query-card__advanced-wrap.is-transitioning {
  overflow: hidden;
  transition: height 0.22s cubic-bezier(0.2, 0, 0, 1),
    opacity 0.16s ease;
}

.finance-query-card__advanced {
  margin: 16px 0 0;
  padding-top: 16px;
  border-top: 1px solid var(--color-border-lighter);
}

.advanced-search-btn {
  --el-button-text-color: var(--theme-button-secondary-text, var(--color-text-primary));
  --el-button-border-color: var(--theme-button-secondary-border, var(--color-border-base));
  --el-button-bg-color: var(--theme-button-secondary-bg, var(--color-bg-section));
  --el-button-hover-text-color: var(--theme-button-secondary-hover-text, var(--theme-button-secondary-text, var(--color-text-primary)));
  --el-button-hover-border-color: var(--theme-button-secondary-hover-border, var(--color-border-darker, var(--color-border-base)));
  --el-button-hover-bg-color: var(--theme-button-secondary-hover-bg, var(--color-bg-hover));
  --el-button-active-text-color: var(--theme-button-secondary-active-text, var(--theme-button-secondary-text, var(--color-text-primary)));
  --el-button-active-border-color: var(--theme-button-secondary-active-border, var(--theme-button-secondary-hover-border, var(--color-border-base)));
  --el-button-active-bg-color: var(--theme-button-secondary-active-bg, var(--color-bg-hover));
}

.advanced-search-btn.is-expanded {
  --el-button-text-color: var(--theme-button-secondary-hover-text, var(--theme-button-secondary-text, var(--color-text-primary)));
  --el-button-border-color: var(--theme-button-secondary-hover-border, var(--color-border-darker, var(--color-border-base)));
  --el-button-bg-color: var(--theme-button-secondary-hover-bg, var(--color-bg-hover));
}

.finance-query-card__toggle-icon {
  margin-left: 4px;
  transition: transform 0.18s var(--transition-timing, cubic-bezier(0.22, 1, 0.36, 1));
}

.finance-query-card__toggle-icon.is-expanded {
  transform: rotate(180deg);
}

@media (max-width: 768px) {
  .finance-query-card__basic {
    column-gap: 12px;
    row-gap: 10px;
  }

  .finance-query-card__basic :deep(.el-form-item:not(.finance-query-card__actions) .el-form-item__content),
  .finance-query-card__advanced :deep(.el-form-item .el-form-item__content) {
    --finance-query-control-width: 100%;
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
  }

  .finance-query-card__basic :deep(.el-form-item:not(.finance-query-card__actions)),
  .finance-query-card__advanced :deep(.el-form-item) {
    flex: 1 1 100%;
    flex-direction: column;
    align-items: stretch;
    width: 100%;
    max-width: 100%;
    min-width: 0;
  }

  .finance-query-card__basic :deep(.el-form-item__label),
  .finance-query-card__advanced :deep(.el-form-item__label) {
    justify-content: flex-start;
    width: auto !important;
    height: auto;
    padding: 0;
    margin-bottom: 6px;
    line-height: 1.5;
  }

  .finance-query-card__actions {
    flex: 1 1 100%;
    min-width: 0;
  }

  .finance-query-card__actions :deep(.el-form-item__content) {
    width: 100%;
    min-width: 0;
    justify-content: flex-start;
  }
}
</style>
