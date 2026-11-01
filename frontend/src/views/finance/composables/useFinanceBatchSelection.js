import { computed, nextTick, ref, toValue, watch } from 'vue'

const defaultKey = row => String(row?.rowKey ?? row?.id ?? row?.productId)

/** Keep native finance tables and the batch toolbar on the same selection. */
export function useFinanceBatchSelection(source, tableRef, { getKey = defaultKey } = {}) {
  const rows = computed(() => toValue(source) || [])
  const checkedRows = ref([])
  const batchBusy = ref(false)
  const onBatchSelectionChange = selection => {
    checkedRows.value = selection
    if (selection.length === 1) toValue(tableRef)?.setCurrentRow?.(selection[0])
  }
  const onBatchBusyChange = busy => { batchBusy.value = busy }

  // A filter, page or fresh server list starts a new selection context.
  watch(rows, () => { checkedRows.value = [] }, { flush: 'sync' })

  const handleBatchComplete = async ({ results = [] } = {}) => {
    await nextTick()
    const remainingKeys = new Set(results.filter(result => result.status !== 'success').map(result => getKey(result.row)))
    const remaining = rows.value.filter(row => remainingKeys.has(getKey(row)))
    const table = toValue(tableRef)
    table?.clearSelection?.()
    for (const row of remaining) table?.toggleRowSelection?.(row, true)
    checkedRows.value = remaining
  }

  return { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete }
}
