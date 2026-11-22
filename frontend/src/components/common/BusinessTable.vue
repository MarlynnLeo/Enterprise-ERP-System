<template>
  <div class="business-table business-journal" :aria-busy="tableBusy" @keydown="handleKeydown">
    <div class="journal-toolbar">
      <div class="journal-heading">
        <strong>{{ title }}</strong>
        <TableInteractionHelp :content="canOpen() ? '单击选择记录，双击查看详情；勾选可多选。' : '单击选择记录后操作；勾选可多选。'" />
      </div>
      <div class="journal-actions business-table__toolbar-actions" role="toolbar" :aria-label="`${title}操作`" tabindex="0" @click.stop @dblclick.stop @keydown.stop>
        <ElButton
          v-if="canOpen() && !isBatchMode"
          size="small"
          :icon="View"
          :disabled="tableBusy || !actionRow"
          @click="openSelected"
        >
          查看详情
        </ElButton>
        <div v-if="actionRow && !isBatchMode && !tableBusy && $slots.actions" :key="tableRowKey(actionRow)" class="business-table__actions journal-actions">
          <slot name="actions" v-bind="{ row: actionRow, rows: selectedRows, $index: actionIndex, column: null, store: tableRef?.store }" />
        </div>
        <div v-if="isBatchMode && $slots['batch-actions']" class="business-table__actions journal-actions">
          <slot name="batch-actions" :rows="selectedRows" :busy="tableBusy" />
        </div>
        <BatchActionBar
          v-if="!$slots['batch-actions']"
          v-show="isBatchMode"
          :rows="selectedRows"
          :actions="batchActions"
          :refresh="batchRefresh"
          :loading="loading || batchLoading"
          @busy-change="batchBusy = $event"
          @complete="handleBatchComplete"
        />
      </div>
      <div class="journal-selection" aria-live="polite">
        <span v-if="selectedRows.length" class="business-table__checked-label">已勾选 <strong>{{ selectedRows.length }}</strong> 条</span>
        <ElButton v-if="selectedRows.length" size="small" text :disabled="tableBusy" @click="clearCheckedRows">取消选择</ElButton>
        <span v-if="isBatchMode" class="business-table__selection-label" :title="batchSelectionHint()">{{ batchSelectionHint() }}</span>
        <span v-else-if="actionRow" class="business-table__selection-label" :title="selectedLabel">已选记录：<strong>{{ selectedLabel }}</strong></span>
        <span class="journal-count">本页 {{ currentRows.length }} 条记录</span>
      </div>
    </div>

    <div v-if="showInitialSkeleton" class="business-table__skeleton" role="status" aria-label="列表数据加载中">
      <div v-for="rowIndex in 6" :key="rowIndex" class="business-table__skeleton-row">
        <span class="business-table__skeleton-bar is-short"></span>
        <span class="business-table__skeleton-bar is-medium"></span>
        <span class="business-table__skeleton-bar is-wide"></span>
        <span class="business-table__skeleton-bar is-short"></span>
      </div>
    </div>

    <ElTable
      v-show="!showInitialSkeleton"
      ref="tableRef"
      v-bind="tableAttrs()"
      class="journal-table"
      :data="data"
      :row-key="tableRowKey"
      :highlight-current-row="true"
      :inert="batchBusy || batchLoading || undefined"
      @click.capture="captureTableClick"
      @row-click="handleRowClick"
      @row-dblclick="handleRowDblclick"
      @current-change="handleCurrentChange"
      @selection-change="handleSelectionChange"
    >
      <TableColumns />
      <template v-for="slotName in tableSlotNames()" #[slotName]="scope">
        <slot :name="slotName" v-bind="scope || {}" />
      </template>
    </ElTable>
  </div>
</template>

<script setup>
import { computed, getCurrentInstance, h, nextTick, shallowRef, unref, useAttrs, useSlots, watch } from 'vue'
import { ElButton } from 'element-plus/es/components/button/index'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/table/style/css'
import { View } from '@element-plus/icons-vue'
import { isOperationRowClick } from '@/utils/tableRowView'
import { useJournalTableFit } from '@/plugins/journalTableFit'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'

defineOptions({ inheritAttrs: false })

const props = defineProps({
  data: { type: Array, default: () => [] },
  rowKey: { type: [String, Function], default: undefined },
  loading: { type: Boolean, default: false },
  title: { type: String, default: '记录列表' },
  openable: { type: Boolean, default: undefined },
  labelKey: { type: [String, Function], default: '' },
  batchActions: { type: Array, default: () => [] },
  batchRefresh: { type: Function, default: undefined },
  batchLoading: { type: Boolean, default: false }
})

const emit = defineEmits(['row-open', 'selection-change', 'batch-complete'])
const attrs = useAttrs()
const slots = useSlots()
const instance = getCurrentInstance()
const tableRef = shallowRef(null)
useJournalTableFit(tableRef)
const noSelection = Symbol('no-selection')
const selectedKey = shallowRef(noSelection)
const checkedRows = shallowRef([])
const batchBusy = shallowRef(false)
const tableBusy = computed(() => props.loading || props.batchLoading || batchBusy.value)
const showInitialSkeleton = computed(() => props.loading && (!Array.isArray(props.data) || props.data.length === 0))
const objectKeys = new WeakMap()
let nextObjectKey = 0
let tableClickEvent = null
let explicitCurrentChange = false
let restoringCurrentRow = false

const readPath = (row, path) => String(path).split('.').reduce((value, key) => value?.[key], row)
const domainRowKey = row => typeof props.rowKey === 'function'
  ? props.rowKey(row)
  : props.rowKey ? readPath(row, props.rowKey) : row?.id

// Index-based fallback keys would silently select a different record after paging.
const tableRowKey = (row) => {
  const key = domainRowKey(row)
  if (key !== undefined && key !== null && key !== '') return String(key)
  if (row && typeof row === 'object') {
    if (!objectKeys.has(row)) objectKeys.set(row, `business-row-${++nextObjectKey}`)
    return objectKeys.get(row)
  }
  return `business-value-${String(row)}`
}

const childrenKey = () => (attrs.treeProps || attrs['tree-props'])?.children || 'children'
const collectRows = (source, visibleOnly = false) => {
  const result = []
  const visited = new Set()
  const lazyChildren = unref(tableRef.value?.store?.states?.lazyTreeNodeMap) || {}
  const treeData = unref(tableRef.value?.store?.states?.treeData)
  const visit = (rows) => {
    if (!Array.isArray(rows)) return
    for (const row of rows) {
      if (!row || visited.has(row)) continue
      visited.add(row)
      result.push(row)
      if (visibleOnly && treeData && !treeData[tableRowKey(row)]?.expanded) continue
      visit(row[childrenKey()])
      visit(lazyChildren[tableRowKey(row)])
    }
  }
  visit(source)
  return result
}

const currentRows = computed(() => collectRows(props.data))
const selectedRows = computed(() => {
  const rowsByKey = new Map(currentRows.value.map(row => [tableRowKey(row), row]))
  return checkedRows.value.map(row => rowsByKey.get(tableRowKey(row))).filter(Boolean)
})
const selectedIndex = computed(() => selectedKey.value === noSelection
  ? -1
  : currentRows.value.findIndex(row => tableRowKey(row) === selectedKey.value))
const selectedRow = computed(() => currentRows.value[selectedIndex.value] || null)
const isBatchMode = computed(() => selectedRows.value.length > 1)
const batchSelectionHint = () => props.batchActions.length || slots['batch-actions']
  ? '批量操作仅处理符合条件的勾选记录' : '此列表不提供批量操作，请选择单条记录处理'
const actionRow = computed(() => selectedRows.value.length === 1 ? selectedRows.value[0] : selectedRow.value)
const actionIndex = computed(() => actionRow.value ? currentRows.value.indexOf(actionRow.value) : -1)
const selectedLabel = computed(() => {
  const row = actionRow.value
  if (!row) return ''
  const explicit = typeof props.labelKey === 'function'
    ? props.labelKey(row)
    : props.labelKey ? readPath(row, props.labelKey) : undefined
  const value = explicit ?? row.code ?? row.orderNo ?? row.orderNumber ?? row.documentNo ?? row.number ?? row.name ?? row.id
  return value !== undefined && value !== null && value !== '' ? String(value) : `第 ${actionIndex.value + 1} 条记录`
})

// Listener presence is read during rendering, so changing a conditional listener
// cannot leave a cached view button or keyboard shortcut behind.
const rowOpenListener = () => instance?.vnode.props?.onRowOpen
const legacyOpenListener = () => attrs.onRowDblclick || attrs.onRowDblClick
const canOpen = () => props.openable !== false && Boolean(rowOpenListener() || legacyOpenListener())
const tableSlotNames = () => Object.keys(slots).filter(name => !['default', 'actions', 'batch-actions'].includes(name))
const hasSelectionColumn = nodes => nodes.some(node => {
  const name = typeof node?.type === 'string' ? node.type : node?.type?.name || node?.type?.__name
  if ((node?.type === ElTableColumn || name === 'ElTableColumn' || name === 'el-table-column') && node.props?.type === 'selection') return true
  return Array.isArray(node?.children) && hasSelectionColumn(node.children)
})

// Read the page's column slot once per render. Explicit selection columns keep
// their permission/status guards; lists without one receive the same control.
const TableColumns = () => {
  const columns = slots.default?.() || []
  return hasSelectionColumn(columns) ? columns : [
    h(ElTableColumn, { type: 'selection', width: 45, fixed: 'left', selectable: () => !tableBusy.value }),
    ...columns
  ]
}
const tableAttrs = () => {
  const forwarded = { border: true, fit: true, size: 'small', tabindex: 0, ...attrs }
  for (const key of ['onRowClick', 'onRowDblclick', 'onRowDblClick', 'onCurrentChange']) delete forwarded[key]
  return forwarded
}

const handleSelectionChange = rows => {
  checkedRows.value = rows
  emit('selection-change', rows)
}
const clearCheckedRows = () => {
  if (!tableBusy.value) tableRef.value?.clearSelection?.()
}
const handleBatchComplete = async payload => {
  await nextTick()
  const retainedKeys = new Set(payload.results.filter(result => result.status !== 'success').map(result => tableRowKey(result.row)))
  const retained = currentRows.value.filter(row => retainedKeys.has(tableRowKey(row)))
  tableRef.value?.clearSelection?.()
  for (const row of retained) tableRef.value?.toggleRowSelection?.(row, true)
  checkedRows.value = retained
  emit('selection-change', retained)
  emit('batch-complete', payload)
}

const callListener = (listener, ...args) => {
  for (const handler of Array.isArray(listener) ? listener : [listener]) {
    if (typeof handler === 'function') handler(...args)
  }
}

const isInteractive = (column, event) => {
  if (column?.type === 'selection') return true
  if (isOperationRowClick(column, event)) return true
  return Boolean(event?.target?.closest?.([
    'button', 'input', 'textarea', 'select', 'label', '[disabled]', '[aria-disabled="true"]',
    '.operation-column', '.el-table-column--selection',
    '[contenteditable]:not([contenteditable="false"])', '[role="button"]', '[role="link"]',
    '[role="checkbox"]', '[role="radio"]', '[role="switch"]', '[role="combobox"]', '[role="textbox"]'
  ].join(', ')))
}

const resolveRow = row => row == null ? null : currentRows.value.find(item => tableRowKey(item) === tableRowKey(row)) || null
const selectRow = (row) => {
  const current = resolveRow(row)
  selectedKey.value = current ? tableRowKey(current) : noSelection
  return current
}

const syncNativeCurrentRow = (row) => {
  const table = tableRef.value
  if (!table?.setCurrentRow) return
  const state = table.store?.states
  if (state && 'currentRow' in state && unref(state.currentRow) === row) return
  table.setCurrentRow(row)
}

watch(currentRows, (rows) => {
  if (selectedKey.value !== noSelection && !rows.some(row => tableRowKey(row) === selectedKey.value)) {
    selectedKey.value = noSelection
  }
}, { flush: 'sync' })

watch(selectedRow, row => syncNativeCurrentRow(row), { flush: 'post' })

const captureTableClick = (event) => {
  tableClickEvent = event
  queueMicrotask(() => {
    if (tableClickEvent === event) tableClickEvent = null
  })
}

const handleCurrentChange = (row, oldRow) => {
  if (restoringCurrentRow) return
  // ElTable commits its current row before emitting row-click. Inspect the
  // captured native click now so controls cannot bypass the row-click guard.
  if (!explicitCurrentChange && tableClickEvent?.eventPhase && isInteractive(null, tableClickEvent)) {
    restoringCurrentRow = true
    try {
      syncNativeCurrentRow(selectedRow.value)
    } finally {
      restoringCurrentRow = false
    }
    return
  }
  if (!tableBusy.value) {
    if (row) selectRow(row)
    // ElTable may emit a temporary null while replacing keyed/tree records.
    // Keep a valid current-data selection until its refreshed row is installed.
    else if (!selectedRow.value) selectedKey.value = noSelection
  }
  callListener(attrs.onCurrentChange, row, oldRow)
}

const handleRowClick = (row, column, event) => {
  if (!tableBusy.value && !isInteractive(column, event)) {
    selectRow(row)
    tableRef.value?.$el?.focus?.({ preventScroll: true })
  }
  callListener(attrs.onRowClick, row, column, event)
}

const openRow = (row, column, event) => {
  const current = resolveRow(row)
  if (tableBusy.value || !current || !canOpen()) return
  if (rowOpenListener()) emit('row-open', current, column, event)
  else callListener(legacyOpenListener(), current, column, event)
}

const handleRowDblclick = (row, column, event) => {
  if (tableBusy.value || isInteractive(column, event)) return
  selectRow(row)
  openRow(row, column, event)
}

// A toolbar button is not an operation inside the selected row. Legacy page
// handlers use the event target to reject operation clicks, so omit it here.
const openSelected = () => openRow(actionRow.value, null, undefined)

const keyboardRows = () => {
  const nativeRows = unref(tableRef.value?.store?.states?.data)
  if (!Array.isArray(nativeRows)) return currentRows.value
  const currentByKey = new Map(currentRows.value.map(row => [tableRowKey(row), row]))
  return collectRows(nativeRows, true).map(row => currentByKey.get(tableRowKey(row))).filter(Boolean)
}

const getDetailRecord = row => resolveRow(row) || row || null
const getDetailNavigation = (row) => {
  const rows = keyboardRows()
  const index = row == null ? -1 : rows.findIndex(item => tableRowKey(item) === tableRowKey(row))
  const navigate = offset => {
    if (tableBusy.value || index < 0) return
    const target = rows[index + offset]
    if (!target) return
    selectRow(target)
    openRow(target, null, undefined)
  }
  return {
    loading: tableBusy.value,
    hasPrevious: index > 0,
    hasNext: index >= 0 && index < rows.length - 1,
    previous: () => navigate(-1),
    next: () => navigate(1)
  }
}

const renderRecordActions = (row) => {
  const record = getDetailRecord(row)
  if (!record || tableBusy.value) return null
  return slots.actions?.({
    row: record,
    detail: true,
    $index: currentRows.value.findIndex(item => tableRowKey(item) === tableRowKey(record)),
    column: null,
    store: tableRef.value?.store
  })
}

const handleKeydown = (event) => {
  if (tableBusy.value || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || isInteractive(null, event)) return
  if (event.key === 'Enter') {
    if (!selectedRow.value || !canOpen()) return
    event.preventDefault()
    openSelected(event)
    return
  }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = keyboardRows()
  if (!rows.length) return
  event.preventDefault()
  const current = rows.findIndex(row => tableRowKey(row) === selectedKey.value)
  const next = current < 0
    ? event.key === 'ArrowDown' ? 0 : rows.length - 1
    : Math.max(0, Math.min(rows.length - 1, current + (event.key === 'ArrowDown' ? 1 : -1)))
  selectRow(rows[next])
}

// Preserve the native table ref contract, including store, columns, $el and any
// future Element Plus public methods. Bind methods to the native instance.
const publicApi = new Proxy({
  getDetailRecord,
  getDetailNavigation,
  applyBatchResults: handleBatchComplete,
  getDetailKey: row => row == null ? null : tableRowKey(row),
  hasRecordActions: () => Boolean(slots.actions),
  renderRecordActions,
  setCurrentRow(row) {
    const current = selectRow(row)
    explicitCurrentChange = true
    try {
      return tableRef.value?.setCurrentRow?.(current)
    } finally {
      explicitCurrentChange = false
    }
  },
  get selectedRow() { return selectedRow.value },
  get selectedRows() { return selectedRows.value },
  get tableRef() { return tableRef.value }
}, {
  get(target, key, receiver) {
    if (Reflect.has(target, key)) return Reflect.get(target, key, receiver)
    if (typeof key === 'string' && ((key.startsWith('$') && key !== '$el') || key.startsWith('__'))) return undefined
    const table = tableRef.value
    const value = table?.[key]
    return typeof value === 'function' ? value.bind(table) : value
  },
  has(target, key) {
    if (typeof key === 'string' && ((key.startsWith('$') && key !== '$el') || key.startsWith('__'))) return Reflect.has(target, key)
    return Reflect.has(target, key) || Boolean(tableRef.value && key in tableRef.value)
  }
})

defineExpose(publicApi)
</script>

<style scoped>
.business-table > .journal-toolbar {
  align-items: center;
  flex-direction: row;
  flex-wrap: nowrap;
  gap: 12px;
}

/* Keep the row under the pointer while record-specific actions are installed. */
.business-table .business-table__toolbar-actions {
  flex: 1 1 auto;
  height: 32px;
  min-height: 32px;
  overflow-x: auto;
  overflow-y: hidden;
  white-space: nowrap;
  scrollbar-width: thin;
}

.business-table .business-table__toolbar-actions,
.business-table .business-table__toolbar-actions :deep(:is(.journal-actions, .table-actions, .operation-buttons, .operation-btns, .row-actions)) {
  flex-wrap: nowrap !important;
}

.business-table .business-table__toolbar-actions > *,
.business-table .business-table__toolbar-actions :deep(.el-button) {
  flex-shrink: 0;
}

.business-table > .journal-toolbar > .journal-selection {
  flex: 0 1 auto;
  max-width: 50%;
  min-width: 0;
  flex-wrap: nowrap;
  line-height: 20px;
}

.business-table__selection-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.business-table .journal-count {
  flex-shrink: 0;
}

.business-table .business-table__checked-label {
  flex: 0 0 auto;
  white-space: nowrap;
}

.business-table__skeleton {
  padding: 12px 0;
}

.business-table__skeleton-row {
  display: grid;
  grid-template-columns: 1fr 1.6fr 2.4fr 1fr;
  gap: 12px;
  padding: 10px 8px;
  border-bottom: 1px solid var(--color-border-lighter, rgba(148, 163, 184, 0.2));
}

.business-table__skeleton-bar {
  height: 14px;
  border-radius: 4px;
  background: var(--color-fill-light, rgba(148, 163, 184, 0.16));
}
</style>
