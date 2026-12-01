import { unref, watch } from 'vue'
import { resolveTableInternalInstance } from '@/utils/tableSort'

const SELECTION_INTERACTIVE_SELECTOR = [
  'button',
  'input',
  'textarea',
  'select',
  'label',
  'a',
  '[disabled]',
  '[aria-disabled="true"]',
  '.operation-column',
  '.table-actions',
  '.el-table-column--selection',
  '.el-button',
  '.el-popper',
  '.el-popconfirm',
  '.el-dropdown',
  '.el-checkbox',
  '.el-switch',
  '.el-link',
  '.el-pagination',
  '.el-input',
  '.el-input-number',
  '.el-select',
  '.el-date-editor',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="combobox"]',
  '[role="textbox"]',
].join(', ')

const managedTables = new WeakMap()

export function isSelectionRowClickBlocked(column, event) {
  if (column?.type === 'selection') return true
  if (column?.className?.includes('operation-column')) return true
  if (typeof window !== 'undefined' && window.getSelection?.()?.toString().trim()) {
    return true
  }
  const target = event?.target
  if (!target?.closest) return false
  return Boolean(target.closest(SELECTION_INTERACTIVE_SELECTOR))
}

function getSelectionColumn(tableInstance) {
  const store = tableInstance?.store
  const columns = unref(store?.states?._columns) || unref(store?.states?.columns) || []
  if (!Array.isArray(columns)) return null
  const findCol = (cols) => {
    for (const col of cols) {
      if (!col) continue
      if (col.type === 'selection') return col
      if (Array.isArray(col.children)) {
        const nested = findCol(col.children)
        if (nested) return nested
      }
    }
    return null
  }
  return findCol(columns)
}

function getSelectionCount(tableInstance) {
  const fromStore = unref(tableInstance?.store?.states?.selection)
  if (Array.isArray(fromStore)) return fromStore.length
  const fromApi = tableInstance?.exposed?.getSelectionRows?.() || tableInstance?.proxy?.getSelectionRows?.()
  return Array.isArray(fromApi) ? fromApi.length : 0
}

function isRowSelectable(tableInstance, row) {
  if (!row) return false
  const selectionCol = getSelectionColumn(tableInstance)
  if (!selectionCol) return false
  if (typeof selectionCol.selectable !== 'function') return true
  const data = unref(tableInstance?.store?.states?.data)
  const index = Array.isArray(data) ? data.indexOf(row) : -1
  return selectionCol.selectable(row, index) !== false
}

function toggleTableRowSelection(tableInstance, row) {
  const toggler =
    tableInstance?.exposed?.toggleRowSelection ||
    tableInstance?.proxy?.toggleRowSelection
  if (typeof toggler === 'function') {
    toggler(row)
    return true
  }
  if (typeof tableInstance?.store?.toggleRowSelection === 'function') {
    tableInstance.store.toggleRowSelection(row, undefined, false)
    return true
  }
  return false
}

function syncSelectionAttribute(tableInstance, active) {
  const el = tableInstance?.vnode?.el
  if (!el?.setAttribute || !el?.removeAttribute) return
  if (active) el.setAttribute('data-selection-active', 'true')
  else el.removeAttribute('data-selection-active')
}

/**
 * 为任意 ElTable 实例启用“选择状态下点击行任意非交互区域即可勾选/取消勾选”。
 * 幂等：同一个 ElTable 实例即使同时挂载了全局插件与 BusinessTable，也只会注册一次。
 */
export function registerTableRowSelection(tableOrExposed, options = {}) {
  const internalInstance = resolveTableInternalInstance(tableOrExposed)
  if (!internalInstance || typeof internalInstance.emit !== 'function' || !internalInstance.store) {
    return () => {}
  }

  let state = managedTables.get(internalInstance)
  if (!state) {
    const originalEmit = internalInstance.emit
    state = {
      originalEmit,
      isSelectionActive: options.isSelectionActive || null,
      users: 0,
      stopWatch: null,
    }

    const wrappedEmit = function (eventName, ...args) {
      if (eventName === 'row-click') {
        const [row, column, event] = args
        const inSelectionMode =
          getSelectionCount(internalInstance) > 0 || Boolean(state.isSelectionActive?.())
        if (
          inSelectionMode &&
          !isSelectionRowClickBlocked(column, event) &&
          isRowSelectable(internalInstance, row)
        ) {
          if (toggleTableRowSelection(internalInstance, row) && event && typeof event === 'object') {
            event.__tableRowSelectionHandled = true
          }
        }
      }
      return originalEmit.call(this, eventName, ...args)
    }

    state.stopWatch = watch(
      () =>
        Boolean(
          getSelectionColumn(internalInstance) &&
            (getSelectionCount(internalInstance) > 0 || state.isSelectionActive?.())
        ),
      (active) => syncSelectionAttribute(internalInstance, active),
      { immediate: true, flush: 'post' }
    )

    internalInstance.emit = wrappedEmit
    managedTables.set(internalInstance, state)
  } else if (options.isSelectionActive) {
    state.isSelectionActive = options.isSelectionActive
    syncSelectionAttribute(
      internalInstance,
      Boolean(
        getSelectionColumn(internalInstance) &&
          (getSelectionCount(internalInstance) > 0 || state.isSelectionActive?.())
      )
    )
  }

  state.users += 1
  let active = true
  return () => {
    if (!active) return
    active = false
    state.users -= 1
    if (state.users > 0) return
    state.stopWatch?.()
    syncSelectionAttribute(internalInstance, false)
    if (internalInstance.emit !== state.originalEmit) {
      internalInstance.emit = state.originalEmit
    }
    managedTables.delete(internalInstance)
  }
}

export function useTableRowSelection(tableRef, options = {}) {
  return watch(
    tableRef,
    (table, _previous, onCleanup) => {
      onCleanup(registerTableRowSelection(table, options))
    },
    { flush: 'post' }
  )
}

export const tableRowSelectionPlugin = {
  install(app) {
    const releases = new WeakMap()
    app.mixin({
      mounted() {
        const instance = this.$
        if (instance?.type?.name === 'ElTable') {
          releases.set(instance, registerTableRowSelection(instance))
        }
      },
      beforeUnmount() {
        const instance = this.$
        releases.get(instance)?.()
        releases.delete(instance)
      },
    })
  },
}
