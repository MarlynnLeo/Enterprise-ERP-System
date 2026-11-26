<template>
  <AppDialog
    :model-value="modelValue"
    :title="dialogTitle"
    :width="width"
    mode="form"
    :customizable="false"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div class="view-layout-config">
      <div class="view-layout-config__intro">
        <span>勾选控制字段是否显示，拖动行或使用右侧按钮调整显示顺序；设置仅对当前登录账号生效并同步云端。</span>
      </div>

      <div v-if="!draftSections.length" class="view-layout-config__empty">
        当前区域暂无可配置字段。
      </div>

      <div v-for="section in draftSections" :key="section.id" class="view-layout-config__section">
        <div class="view-layout-config__section-header">
          <div class="view-layout-config__section-title">
            <span>{{ section.title }}</span>
            <span class="view-layout-config__counter">
              已显示 {{ visibleCount(section) }} / {{ section.items.length }} 项
            </span>
          </div>
          <ElButton
            text
            size="small"
            type="primary"
            @click="showAllInSection(section)"
          >
            全部显示
          </ElButton>
        </div>

        <div class="view-layout-config__list" role="list">
          <div
            v-for="(item, index) in section.items"
            :key="item.key"
            class="view-layout-config__row"
            :class="{
              'is-hidden-field': !item.visible,
              'is-dragging': draggingState?.sectionId === section.id && draggingState?.index === index,
              'is-drag-over': dragOverState?.sectionId === section.id && dragOverState?.index === index,
            }"
            role="listitem"
            draggable="true"
            @dragstart="handleDragStart(section.id, index, $event)"
            @dragover="handleDragOver(section.id, index, $event)"
            @drop="handleDrop(section.id, index, $event)"
            @dragend="clearDragState"
          >
            <div class="view-layout-config__row-left">
              <span class="view-layout-config__drag-handle" title="拖拽调整顺序">
                <ElIcon><Rank /></ElIcon>
              </span>
              <ElCheckbox
                :model-value="item.visible"
                :disabled="isVisibilityLocked(section, item)"
                @update:model-value="toggleItemVisibility(section, item, $event)"
              >
                <span class="view-layout-config__label">{{ item.label }}</span>
              </ElCheckbox>
              <ElTag v-if="item.required" size="small" type="warning" effect="plain">
                必填
              </ElTag>
              <span
                v-else-if="isLastVisible(section, item)"
                class="view-layout-config__hint-inline"
              >
                至少保留1项
              </span>
            </div>

            <div class="view-layout-config__row-actions">
              <ElButton
                link
                size="small"
                :disabled="index === 0"
                :icon="Top"
                title="置顶（移至第1位）"
                @click="moveToTop(section, index)"
              >
                置顶
              </ElButton>
              <ElButton
                link
                size="small"
                :disabled="index === 0"
                :icon="ArrowUp"
                title="上移"
                @click="moveItem(section, index, -1)"
              />
              <ElButton
                link
                size="small"
                :disabled="index === section.items.length - 1"
                :icon="ArrowDown"
                title="下移"
                @click="moveItem(section, index, 1)"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <div class="dialog-footer view-layout-config__footer">
        <div class="footer-left">
          <ElButton
            :loading="saving"
            :icon="RefreshRight"
            @click="handleReset"
          >
            恢复默认
          </ElButton>
        </div>
        <div class="footer-right">
          <ElButton :disabled="saving" @click="$emit('update:modelValue', false)">取消</ElButton>
          <ElButton type="primary" :loading="saving" @click="handleSave">
            保存设置
          </ElButton>
        </div>
      </div>
    </template>
  </AppDialog>
</template>

<script setup>
import { ref, watch } from 'vue'
import { ElButton } from 'element-plus/es/components/button/index'
import { ElCheckbox } from 'element-plus/es/components/checkbox/index'
import { ElIcon } from 'element-plus/es/components/icon/index'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElTag } from 'element-plus/es/components/tag/index'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/tag/style/css'
import { ArrowDown, ArrowUp, Rank, RefreshRight, Top } from '@element-plus/icons-vue'
import AppDialog from '@/components/ui/AppDialog.vue'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  title: { type: String, default: '字段显示与排序设置' },
  scopeKey: { type: String, default: '' },
  sections: { type: Array, default: () => [] },
  saving: { type: Boolean, default: false },
  width: { type: String, default: '640px' },
})

const emit = defineEmits(['update:modelValue', 'save', 'reset'])

const dialogTitle = ref(props.title)
const draftSections = ref([])
const draggingState = ref(null)
const dragOverState = ref(null)

const clearDragState = () => {
  draggingState.value = null
  dragOverState.value = null
}

const cloneSections = (sections) =>
  (sections || []).map((section) => ({
    id: section.id,
    title: section.title,
    items: (section.items || []).map((item) => ({
      key: item.key,
      label: item.label,
      required: Boolean(item.required),
      visible: item.required ? true : Boolean(item.visible),
    })),
  }))

watch(
  () => [props.modelValue, props.sections, props.title],
  ([visible]) => {
    dialogTitle.value = props.title
    if (visible) {
      draftSections.value = cloneSections(props.sections)
      clearDragState()
    }
  },
  { immediate: true, deep: true }
)

const visibleCount = (section) => section.items.filter((item) => item.visible).length

const isLastVisible = (section, item) => item.visible && visibleCount(section) <= 1

const isVisibilityLocked = (section, item) => Boolean(item.required || isLastVisible(section, item))

const toggleItemVisibility = (section, item, checked) => {
  if (item.required) return
  if (!checked && visibleCount(section) <= 1) {
    ElMessage.warning('至少保留一个显示字段')
    return
  }
  item.visible = Boolean(checked)
}

const showAllInSection = (section) => {
  section.items.forEach((item) => {
    item.visible = true
  })
}

const moveItem = (section, index, delta) => {
  const targetIndex = index + delta
  if (targetIndex < 0 || targetIndex >= section.items.length) return
  const next = [...section.items]
  const [moved] = next.splice(index, 1)
  next.splice(targetIndex, 0, moved)
  section.items = next
}

const moveToTop = (section, index) => {
  if (index <= 0 || index >= section.items.length) return
  const next = [...section.items]
  const [moved] = next.splice(index, 1)
  next.unshift(moved)
  section.items = next
}

const handleDragStart = (sectionId, index, event) => {
  draggingState.value = { sectionId, index }
  if (event?.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }
}

const handleDragOver = (sectionId, index, event) => {
  if (!draggingState.value || draggingState.value.sectionId !== sectionId) return
  event?.preventDefault()
  dragOverState.value = { sectionId, index }
}

const handleDrop = (sectionId, targetIndex, event) => {
  event?.preventDefault()
  const current = draggingState.value
  clearDragState()
  if (!current || current.sectionId !== sectionId || current.index === targetIndex) return
  const section = draftSections.value.find((s) => s.id === sectionId)
  if (!section) return
  const next = [...section.items]
  const [moved] = next.splice(current.index, 1)
  next.splice(targetIndex, 0, moved)
  section.items = next
}

const buildSavePayload = () => {
  const sections = {}
  for (const section of draftSections.value) {
    sections[section.id] = section.items.map((item, idx) => ({
      key: item.key,
      visible: item.required ? true : Boolean(item.visible),
      order: idx,
    }))
  }
  return {
    version: 1,
    sections,
  }
}

const handleSave = () => {
  emit('save', {
    scopeKey: props.scopeKey,
    config: buildSavePayload(),
  })
}

const handleReset = () => {
  emit('reset', {
    scopeKey: props.scopeKey,
  })
}
</script>

<style scoped>
.view-layout-config {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.view-layout-config__intro {
  padding: 8px 12px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--color-primary) 7%, transparent);
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.5;
}

.view-layout-config__empty {
  padding: 24px 12px;
  text-align: center;
  color: var(--color-text-secondary);
}

.view-layout-config__section {
  border: 1px solid var(--color-border-lighter);
  border-radius: 8px;
  background: var(--color-bg-base);
  overflow: hidden;
}

.view-layout-config__section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border-lighter);
  background: color-mix(in srgb, var(--color-primary) 4%, transparent);
}

.view-layout-config__section-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.view-layout-config__counter {
  font-size: 12px;
  font-weight: normal;
  color: var(--color-text-secondary);
}

.view-layout-config__list {
  display: flex;
  flex-direction: column;
  max-height: 360px;
  overflow-y: auto;
}

.view-layout-config__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--color-border-lighter);
  cursor: grab;
  transition: background-color 0.15s ease;
}

.view-layout-config__row:last-child {
  border-bottom: none;
}

.view-layout-config__row:hover {
  background: color-mix(in srgb, var(--color-primary) 5%, transparent);
}

.view-layout-config__row.is-hidden-field .view-layout-config__label {
  color: var(--color-text-secondary);
  text-decoration: line-through;
}

.view-layout-config__row.is-dragging {
  opacity: 0.55;
}

.view-layout-config__row.is-drag-over {
  border-top: 2px solid var(--color-primary);
}

.view-layout-config__row-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.view-layout-config__drag-handle {
  display: inline-flex;
  align-items: center;
  color: var(--color-text-secondary);
  cursor: grab;
}

.view-layout-config__label {
  color: var(--color-text-primary);
}

.view-layout-config__hint-inline {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.view-layout-config__row-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.view-layout-config__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}
</style>
