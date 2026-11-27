import { unref, watch } from 'vue'
import {
  enhanceColumnForAutoSort,
  isTableAutoSortable,
  markColumnSortDisabled,
  resolveTableInternalInstance,
  syncDisabledColumnsFromSubTree
} from '@/utils/tableSort'

const managedStores = new WeakMap()

const enhanceExistingColumns = (columns) => {
  if (!Array.isArray(columns)) return false
  let changed = false
  for (const column of columns) {
    if (!column || typeof column !== 'object') continue
    if (Array.isArray(column.children) && column.children.length > 0) {
      if (column.sortable && column.sortable !== 'custom') {
        column.sortable = false
        changed = true
      }
      if (enhanceExistingColumns(column.children)) {
        changed = true
      }
      continue
    }
    if (enhanceColumnForAutoSort(column)) {
      changed = true
    }
  }
  return changed
}

/**
 * 为 Element Plus Table 注册自动表头排序：
 * - 拦截 store.commit('insertColumn')，在列挂载时即开启智能排序
 * - 同步 subTree 显式禁用状态并补扫已挂载列，确保全局插件与独立挂载行为完全一致
 * @param {object} tableInstance
 * @returns {() => void}
 */
export const registerTableAutoSort = (tableInstance) => {
  if (!isTableAutoSortable(tableInstance)) return () => {}

  const store = tableInstance.store
  const internalInstance = resolveTableInternalInstance(tableInstance)

  let state = managedStores.get(store)
  if (!state) {
    const originalCommit = store.commit
    const wrappedCommit = function (name, ...args) {
      if (name === 'insertColumn') {
        const [column, parent] = args
        if (parent && parent.sortable && parent.sortable !== 'custom') {
          parent.sortable = false
        }
        enhanceColumnForAutoSort(column)
      }
      return originalCommit.call(this, name, ...args)
    }

    state = { originalCommit, wrappedCommit, users: 0 }
    managedStores.set(store, state)
    store.commit = wrappedCommit
  }

  // 在补扫已挂载列前同步 subTree 中的 `:sortable="false"` 列标记
  syncDisabledColumnsFromSubTree(internalInstance)

  const rawColumns = unref(store.states?._columns)
  const originColumns = unref(store.states?.originColumns)
  const updatedRaw = enhanceExistingColumns(rawColumns)
  const updatedOrigin = enhanceExistingColumns(originColumns)
  if (updatedRaw || updatedOrigin) {
    store.updateColumns?.()
  }

  state.users += 1
  let active = true
  return () => {
    if (!active) return
    active = false
    state.users -= 1
    if (state.users > 0) return
    if (store.commit === state.wrappedCommit) {
      store.commit = state.originalCommit
    }
    managedStores.delete(store)
  }
}

/**
 * 供 BusinessTable 在独立挂载场景下自动启用列排序
 * @param {import('vue').Ref} tableRef
 */
export const useTableAutoSort = (tableRef) =>
  watch(
    tableRef,
    (table, _previous, onCleanup) => {
      onCleanup(registerTableAutoSort(table))
    },
    { flush: 'post' }
  )

/**
 * 全局自动表格排序插件（在 main.js 注册）
 */
export const tableAutoSortPlugin = {
  install(app) {
    const releases = new WeakMap()
    app.mixin({
      beforeMount() {
        const instance = this.$
        const componentName = instance?.type?.name
        if (componentName === 'ElTableColumn') {
          const vnodeProps = instance.vnode?.props
          if (
            vnodeProps &&
            Object.prototype.hasOwnProperty.call(vnodeProps, 'sortable') &&
            (vnodeProps.sortable === false || vnodeProps.sortable === 'false')
          ) {
            markColumnSortDisabled(instance.columnConfig?.value)
          }
          return
        }
        if (componentName === 'ElTable') {
          releases.set(instance, registerTableAutoSort(instance))
        }
      },
      beforeUnmount() {
        const instance = this.$
        releases.get(instance)?.()
        releases.delete(instance)
      }
    })
  }
}
