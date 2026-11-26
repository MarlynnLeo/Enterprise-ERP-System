<!--
  AppDialog — 全站对话框唯一入口（布局 SSOT）

  mode:
    - view    查看详情：居中普通弹窗（与新增/编辑同形态），内容区可滚动
    - form    新建/编辑：居中弹窗，限高可滚动
    - preview 文件/文档预览：默认大窗，可切换全屏

  宽度：
    - 默认按内容撑开（app-dialog--adaptive）
    - wide / content-width=wide：850px（明细类，表单与表格同宽）
    - 传入 width 时用指定宽度
-->
<template>
  <Teleport to="body">
    <div v-if="pendingOpen" ref="pendingRef" class="app-dialog__pending" role="status" aria-live="polite">
      <span class="app-dialog__spinner" aria-hidden="true" />
      <span>正在加载，请稍候</span>
      <button v-if="showClose" type="button" class="app-dialog__cancel-pending" @click="cancelPendingOpen">取消</button>
    </div>
  </Teleport>
  <el-dialog
    v-bind="$attrs"
    :model-value="dialogVisible"
    :title="title"
    :width="resolvedWidth"
    :align-center="!resolvedFullscreen"
    :fullscreen="resolvedFullscreen"
    :append-to-body="true"
    :destroy-on-close="destroyOnClose"
    :close-on-click-modal="closeOnClickModal"
    :close-on-press-escape="closeOnPressEscape"
    :show-close="showClose"
    :draggable="(mode === 'form' || mode === 'view') && draggable"
    :class="dialogClass"
    :before-close="beforeClose"
    @update:model-value="onUpdateVisible"
    @open="$emit('open')"
    @opened="$emit('opened')"
    @close="onDialogClose"
    @closed="$emit('closed')"
  >
    <template v-if="$slots.header || mode === 'preview' || showLayoutConfigAction" #header>
      <div class="app-dialog__header">
        <div class="app-dialog__title">
          <slot name="header">
            <span>{{ title }}</span>
          </slot>
        </div>
        <div v-if="mode === 'preview' || showLayoutConfigAction" class="app-dialog__header-actions">
          <el-button
            v-if="showLayoutConfigAction"
            :icon="Setting"
            size="small"
            text
            class="app-dialog__layout-config-btn"
            @click="openLayoutConfig"
          >
            字段设置
            <span v-if="hasCustomDialogLayout" class="app-dialog__config-dot" aria-hidden="true" />
          </el-button>
          <el-button
            v-if="mode === 'preview'"
            :icon="previewFullscreen ? Close : FullScreen"
            circle
            size="small"
            :title="previewFullscreen ? '退出全屏' : '全屏显示'"
            :aria-label="previewFullscreen ? '退出全屏' : '全屏显示'"
            @click="previewFullscreen = !previewFullscreen"
          />
        </div>
      </div>
    </template>

    <div :class="['app-dialog__content', bodyClass]" :aria-busy="detailBusy">
      <div v-if="detailBusy" class="app-dialog__progress" role="progressbar" aria-label="正在加载" />
      <div :inert="detailBusy ? true : undefined">
        <CustomDialogBody />
      </div>
    </div>

    <template v-if="$slots.footer || resolvedDetailNavigation || hasRecordActions" #footer>
      <div class="app-dialog__footer">
        <div v-if="resolvedDetailNavigation" class="app-dialog__navigation">
          <el-button
            :disabled="detailBusy || !resolvedDetailNavigation.hasPrevious"
            @click="resolvedDetailNavigation.previous"
          >
            上一条
          </el-button>
          <el-button
            :disabled="detailBusy || !resolvedDetailNavigation.hasNext"
            @click="resolvedDetailNavigation.next"
          >
            下一条
          </el-button>
        </div>
        <div v-if="hasRecordActions" :key="recordActionKey" ref="recordActionsRef" :class="detailBusy ? 'app-dialog__record-actions-placeholder' : 'app-dialog__record-actions'" :style="recordActionPlaceholder" :aria-hidden="detailBusy || undefined" :role="detailBusy ? undefined : 'toolbar'" :aria-label="detailBusy ? undefined : '当前记录操作'">
          <template v-if="!detailBusy">
            <slot name="record-actions" :row="detailActionRecord">
              <DetailRecordActions :source="detailSource" :record="detailActionRecord" />
            </slot>
          </template>
        </div>
        <div class="app-dialog__footer-actions">
          <slot name="footer">
            <el-button @click="onUpdateVisible(false)">关闭</el-button>
          </slot>
        </div>
      </div>
    </template>
  </el-dialog>
  <ViewLayoutConfigDialog
    v-if="customizable && mode !== 'preview' && layoutConfigVisible"
    v-model="layoutConfigVisible"
    :title="`${title || '弹窗'} - 字段显示与排序`"
    :scope-key="resolvedScopeKey"
    :sections="layoutConfigSections"
    :saving="layoutConfigSaving"
    @save="handleSaveDialogLayout"
    @reset="handleResetDialogLayout"
  />
</template>

<script setup>
import { computed, defineAsyncComponent, defineComponent, getCurrentInstance, ref, useSlots, watch } from 'vue'
import { Close, FullScreen, Setting } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { getSafeUiPreferenceAccess } from '@/stores/uiPreferences'
import { buildScopeKey, processDialogSlotVNodes } from '@/utils/uiLayoutCustomizer'

const ViewLayoutConfigDialog = defineAsyncComponent(() =>
  import('@/components/common/ViewLayoutConfigDialog.vue')
)

defineOptions({ inheritAttrs: false })

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  /** view | form | preview */
  mode: {
    type: String,
    default: 'form',
    validator: (v) => ['view', 'form', 'preview'].includes(v)
  },
  title: { type: String, default: '' },
  /**
   * 弹窗宽度（优先于默认自适应）：
   * - 不传：按内容撑开（min/max 见 dialog-system.css）
   * - wide / content-width=wide：850px
   */
  width: { type: [String, Number], default: '' },
  destroyOnClose: { type: Boolean, default: true },
  closeOnClickModal: { type: Boolean, default: true },
  closeOnPressEscape: { type: Boolean, default: true },
  showClose: { type: Boolean, default: true },
  draggable: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  /** view 内容区内边距宽度语义：default | wide | full（仅样式，不再全屏） */
  contentWidth: {
    type: String,
    default: 'default',
    validator: (v) => ['default', 'wide', 'full'].includes(v)
  },
  /** 明细类弹窗：850px，表单与下方表格同宽 */
  wide: { type: Boolean, default: false },
  customClass: { type: [String, Array, Object], default: '' },
  beforeClose: { type: Function, default: undefined },
  /** 当前页列表详情导航，传入后在页脚统一展示上一条/下一条 */
  detailNavigation: { type: Object, default: null },
  /** Explicit list adapter: navigation and the same permission-aware row actions. */
  detailSource: { type: Object, default: null },
  detailRecord: { type: Object, default: null },
  detailLoading: { type: Boolean, default: false },
  customizable: { type: Boolean, default: true },
  preferenceKey: { type: String, default: '' }
})
const slots = useSlots()
const appInstance = getCurrentInstance()
const preferenceStore = getSafeUiPreferenceAccess()

const routePath = computed(() => {
  const gp = appInstance?.appContext?.config?.globalProperties
  if (gp && Object.hasOwn(gp, '$route')) {
    return appInstance.proxy?.$route?.path || '/global'
  }
  return typeof window !== 'undefined' ? window.location.pathname : '/global'
})
const resolvedScopeKey = computed(() =>
  buildScopeKey({
    routePath: routePath.value,
    kind: 'dialog',
    title: props.title,
    mode: props.mode,
    preferenceKey: props.preferenceKey
  })
)
const activePreferenceConfig = computed(() =>
  props.customizable && props.mode !== 'preview'
    ? preferenceStore.getScopeConfig(resolvedScopeKey.value)
    : null
)
const hasCustomDialogLayout = computed(() =>
  Boolean(
    activePreferenceConfig.value?.sections &&
      Object.keys(activePreferenceConfig.value.sections).length > 0
  )
)

const layoutConfigVisible = ref(false)
const layoutConfigSaving = ref(false)
const layoutConfigSections = ref([])

// Render the existing table slot in a component render effect so status and
// permission changes stay reactive in both the list and the detail dialog.
const DetailRecordActions = defineComponent({
  name: 'DetailRecordActions',
  props: { source: Object, record: Object },
  setup: (recordProps) => () => recordProps.source?.renderRecordActions?.(recordProps.record) || null
})

const resolvedDetailNavigation = computed(() => props.mode === 'view'
  ? props.detailNavigation || (props.detailRecord
    ? props.detailSource?.getDetailNavigation?.(props.detailRecord) : null)
  : null)
const detailBusy = computed(() => props.loading || props.detailLoading || Boolean(resolvedDetailNavigation.value?.loading))
// Wait for the first complete record. Later refreshes keep the same dialog open.
const hasPresented = ref(false)
watch(() => props.modelValue, open => {
  if (!open) hasPresented.value = false
}, { flush: 'sync' })
watch([() => props.modelValue, detailBusy], ([open, busy]) => {
  if (open && !busy) hasPresented.value = true
}, { immediate: true, flush: 'post' })
const dialogVisible = computed(() => props.modelValue && hasPresented.value)
const showLayoutConfigAction = computed(() => {
  if (!dialogVisible.value || !props.customizable || props.mode === 'preview') return false
  const nodes = slots.default?.() || []
  const scanned = processDialogSlotVNodes(nodes, activePreferenceConfig.value)
  return scanned.sectionsMeta.length > 0
})
const CustomDialogBody = () => {
  const nodes = slots.default?.() || []
  if (!props.customizable || props.mode === 'preview' || !activePreferenceConfig.value) {
    return nodes
  }
  return processDialogSlotVNodes(nodes, activePreferenceConfig.value).vnodes
}
const openLayoutConfig = () => {
  const nodes = slots.default?.() || []
  layoutConfigSections.value = processDialogSlotVNodes(nodes, activePreferenceConfig.value).sectionsMeta
  layoutConfigVisible.value = true
}
const handleSaveDialogLayout = async ({ scopeKey, config }) => {
  layoutConfigSaving.value = true
  try {
    await preferenceStore.saveScopeConfig(scopeKey, config)
    layoutConfigVisible.value = false
    ElMessage.success('表单字段配置已保存')
  } catch (error) {
    ElMessage.warning(error?.response?.data?.message || '云端同步失败，已在当前浏览器缓存生效')
    layoutConfigVisible.value = false
  } finally {
    layoutConfigSaving.value = false
  }
}
const handleResetDialogLayout = async ({ scopeKey }) => {
  layoutConfigSaving.value = true
  try {
    await preferenceStore.resetScopeConfig(scopeKey)
    layoutConfigVisible.value = false
    ElMessage.success('已恢复默认字段布局')
  } catch (error) {
    ElMessage.warning(error?.response?.data?.message || '云端重置失败，已恢复本地默认')
    layoutConfigVisible.value = false
  } finally {
    layoutConfigSaving.value = false
  }
}
const pendingOpen = computed(() => props.modelValue && !hasPresented.value)
const pendingRef = ref(null)
watch(pendingOpen, (pending, _, onCleanup) => {
  if (!pending) return
  const handleEscape = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || !props.closeOnPressEscape) return
    const pendingDialogs = document.querySelectorAll('.app-dialog__pending')
    if (pendingDialogs[pendingDialogs.length - 1] !== pendingRef.value) return
    event.preventDefault()
    event.stopPropagation()
    cancelPendingOpen()
  }
  document.addEventListener('keydown', handleEscape, true)
  onCleanup(() => document.removeEventListener('keydown', handleEscape, true))
}, { immediate: true, flush: 'post' })

const detailActionRecord = computed(() => props.detailSource?.getDetailRecord?.(props.detailRecord) || props.detailRecord)
const hasRecordActions = computed(() => props.mode === 'view' && Boolean(
  slots['record-actions'] || (detailActionRecord.value && props.detailSource?.hasRecordActions?.())
))
const recordActionKey = computed(() => props.detailSource?.getDetailKey?.(detailActionRecord.value) ?? detailActionRecord.value?.id ?? 'record-actions')
const recordActionsRef = ref(null)
const recordActionPlaceholder = ref(undefined)
// Removing unsafe actions during a refresh must not resize the dialog footer.
watch(detailBusy, busy => {
  const bounds = busy ? recordActionsRef.value?.getBoundingClientRect() : null
  recordActionPlaceholder.value = bounds?.width && bounds?.height
    ? { minWidth: `${bounds.width}px`, minHeight: `${bounds.height}px` }
    : undefined
}, { flush: 'sync' })

const emit = defineEmits([
  'update:modelValue',
  'open',
  'opened',
  'close',
  'closed'
])

/** 仅 preview 可全屏；默认不全屏，用户可点按钮 */
const previewFullscreen = ref(false)

watch(
  () => props.modelValue,
  (open) => {
    if (open && props.mode === 'preview') {
      previewFullscreen.value = false
    }
  }
)

const resolvedFullscreen = computed(() => {
  // view / form 永远不是浏览器全屏
  if (props.mode === 'preview') return previewFullscreen.value
  return false
})

const hasExplicitWidth = computed(
  () => props.width !== '' && props.width != null
)

const isDocumentWide = computed(
  () =>
    props.wide || props.contentWidth === 'wide' || props.contentWidth === 'full'
)

const resolvedWidth = computed(() => {
  if (resolvedFullscreen.value) return '100%'
  if (hasExplicitWidth.value) {
    return typeof props.width === 'number' ? `${props.width}px` : props.width
  }
  if (props.mode === 'preview') return '90%'
  return 'fit-content'
})

const dialogClass = computed(() => {
  const parts = ['app-dialog', `app-dialog--${props.mode}`]
  // view 与 form 共用居中限高壳
  if (props.mode === 'view' || props.mode === 'form') {
    parts.push('app-dialog--modal')
  }
  if (isDocumentWide.value && !hasExplicitWidth.value) {
    parts.push('app-dialog--document')
  } else if (hasExplicitWidth.value) {
    parts.push('app-dialog--explicit-width')
  } else if (props.mode !== 'preview') {
    parts.push('app-dialog--adaptive')
  }
  if (props.customClass) {
    if (typeof props.customClass === 'string') parts.push(props.customClass)
    else return [parts.join(' '), props.customClass]
  }
  return parts.join(' ')
})

const bodyClass = computed(() => {
  if (props.mode === 'view') {
    const map = {
      default: 'app-dialog-view-body',
      wide: 'app-dialog-view-body app-dialog-view-body--wide',
      full: 'app-dialog-view-body app-dialog-view-body--full'
    }
    return map[props.contentWidth] || map.default
  }
  if (props.mode === 'preview') return 'app-dialog-preview-body'
  return 'app-dialog-form-body'
})

const onUpdateVisible = (val) => {
  emit('update:modelValue', val)
}
const onDialogClose = () => {
  // Element Plus updates v-model after the leave animation for X/Escape.
  // Invalidate the page's request owner as soon as closing starts.
  if (props.modelValue) onUpdateVisible(false)
  emit('close')
}
const cancelPendingOpen = () => {
  const close = () => onUpdateVisible(false)
  if (props.beforeClose) props.beforeClose(close)
  else close()
}
</script>

<style scoped>
.app-dialog__pending {
  position: fixed;
  top: 84px;
  left: 50%;
  z-index: var(--app-dialog-z-index, 3000);
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: calc(100vw - 24px);
  padding: 12px 18px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--el-border-radius-base, 4px);
  background: var(--el-bg-color-overlay);
  box-shadow: var(--el-box-shadow-light);
  color: var(--el-text-color-regular);
  transform: translateX(-50%);
  animation: app-dialog-pending-in 0.15s 0.15s both;
}

.app-dialog__spinner {
  flex: 0 0 14px;
  width: 14px;
  height: 14px;
  border: 2px solid var(--el-border-color-light);
  border-top-color: var(--el-color-primary);
  border-radius: 50%;
  animation: app-dialog-loading-spin 0.8s linear infinite;
}

.app-dialog__cancel-pending {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  cursor: pointer;
}

.app-dialog__content {
  position: relative;
}

.app-dialog__progress {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
  background: var(--el-color-primary-light-9);
}

.app-dialog__progress::after {
  content: '';
  display: block;
  width: 35%;
  height: 100%;
  background: var(--el-color-primary);
  animation: app-dialog-loading-progress 1.2s ease-in-out infinite;
}

@keyframes app-dialog-pending-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes app-dialog-loading-spin {
  to { transform: rotate(360deg); }
}

@keyframes app-dialog-loading-progress {
  from { transform: translateX(-100%); }
  to { transform: translateX(385%); }
}

@media (prefers-reduced-motion: reduce) {
  .app-dialog__pending,
  .app-dialog__spinner,
  .app-dialog__progress::after {
    animation: none;
  }
}

.app-dialog__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding-right: 36px;
  box-sizing: border-box;
}

.app-dialog__title {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary, var(--el-text-color-primary));
  white-space: normal;
  overflow-wrap: anywhere;
}

.app-dialog__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  width: 100%;
  gap: var(--app-dialog-action-group-gap, 24px);
}

.app-dialog__navigation,
.app-dialog__record-actions,
.app-dialog__record-actions-placeholder,
.app-dialog__footer-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  gap: var(--app-dialog-action-gap, 12px);
}

.app-dialog__footer-actions {
  justify-content: flex-end;
}

.app-dialog__footer-actions:has(> .dialog-footer) {
  flex: 1 1 auto;
}

/* Footer slot wrappers need their own gap; the outer flex gap cannot reach their buttons. */
.app-dialog__footer-actions :deep(:is(.dialog-footer, .footer-left, .footer-right, .dialog-footer-left, .dialog-footer-actions)) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  gap: var(--app-dialog-action-gap, 12px);
}

.app-dialog__footer-actions :deep(> .dialog-footer) {
  width: 100%;
}

.app-dialog__footer-actions :deep(> .dialog-footer:not(:has(> :is(.footer-left, .footer-right, .dialog-footer-left, .dialog-footer-actions)))) {
  justify-content: flex-end;
}

.app-dialog__footer-actions :deep(.dialog-footer:has(> :is(.footer-left, .footer-right, .dialog-footer-left, .dialog-footer-actions))) {
  gap: var(--app-dialog-action-gap, 12px) var(--app-dialog-action-group-gap, 24px);
}

.app-dialog__record-actions :deep(:is(.table-actions, .operation-buttons, .operation-btns, .row-actions)),
.app-dialog__header-actions :deep(.el-button-group) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--app-dialog-action-gap, 12px);
}

.app-dialog__navigation :deep(.el-button + .el-button),
.app-dialog__record-actions :deep(.el-button + .el-button),
.app-dialog__footer-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.app-dialog__record-actions {
  justify-content: flex-end;
}

.app-dialog__header-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--app-dialog-action-gap, 12px);
}

.app-dialog-view-body,
.app-dialog-form-body {
  min-height: var(--app-dialog-content-min-height, 200px);
  box-sizing: border-box;
}

.app-dialog__layout-config-btn {
  font-size: 12px;
}

.app-dialog__config-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-left: 4px;
  border-radius: 50%;
  background: var(--color-primary);
  vertical-align: middle;
}
</style>
