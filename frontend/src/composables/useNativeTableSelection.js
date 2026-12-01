import { computed, ref, toValue, watch } from 'vue'
import { isSelectionRowClickBlocked } from '@/plugins/tableRowSelection'

/** Selection for native tables, scoped to the currently displayed rows. */
export function useNativeTableSelection(source, { scope, onChange } = {}) {
  const rows = computed(() => toValue(source) || [])
  const selectedRows = ref([])
  const selectionCount = computed(() => selectedRows.value.length)
  const isRowSelected = row => selectedRows.value.includes(row)
  const allSelected = computed(() => rows.value.length > 0 && rows.value.every(isRowSelected))
  const indeterminate = computed(() => selectionCount.value > 0 && !allSelected.value)

  const updateSelection = next => {
    selectedRows.value = next
    onChange?.([...next])
  }
  const clearSelection = () => {
    if (selectionCount.value) updateSelection([])
  }
  const toggleRowSelection = (row, checked) => {
    if (!rows.value.includes(row)) return
    updateSelection(rows.value.filter(item => item === row ? checked : isRowSelected(item)))
  }
  const toggleAllSelection = checked => updateSelection(checked ? [...rows.value] : [])
  const handleRowSelectionClick = (row, event, fallbackAction = null) => {
    if (isSelectionRowClickBlocked(null, event)) return false
    if (selectionCount.value > 0) {
      toggleRowSelection(row, !isRowSelected(row))
      return true
    }
    if (typeof fallbackAction === 'function') {
      fallbackAction(row, event)
    }
    return false
  }

  // Replacing, filtering or paging the rows starts a new selection context.
  watch(() => rows.value.slice(), clearSelection, { flush: 'sync' })
  if (scope) watch(() => toValue(scope), clearSelection, { flush: 'sync' })

  return {
    selectedRows, selectionCount, isRowSelected, allSelected, indeterminate,
    toggleRowSelection, toggleAllSelection, clearSelection, handleRowSelectionClick
  }
}
