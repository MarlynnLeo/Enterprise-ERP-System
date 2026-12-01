export function isOperationRowClick(column, event) {
  if (event?.__tableRowSelectionHandled) return true
  if (column?.type === 'selection') return true
  if (column?.className?.includes('operation-column')) return true
  const target = event?.target
  if (!target?.closest) return false
  return Boolean(
    target.closest(
      '.table-actions, .el-button, .el-popper, .el-popconfirm, .el-dropdown, .el-checkbox, .el-table-column--selection, .el-switch, .el-link, .el-pagination, .el-tag, a'
    )
  )
}

export function handleTableRowView(row, column, event, action) {
  if (isOperationRowClick(column, event)) return
  if (typeof action === 'function') action(row)
}

// ElTable commits currentRow before row-click. Stop clicks on the unused part
// of a selection cell before they reach the row, while leaving checkbox clicks
// to Element Plus. Double clicks on that column must never run row actions.
export function startTableSelectionGuard(root) {
  if (!root?.addEventListener) return () => {}
  const guard = (event) => {
    const target = event.target
    const cell = target?.closest?.('.el-table-column--selection')
    if (!cell?.closest('.el-table')) return
    if (event.type === 'click' && target.closest('.el-checkbox')) return
    event.stopPropagation()
  }
  root.addEventListener('click', guard, true)
  root.addEventListener('dblclick', guard, true)
  return () => {
    root.removeEventListener('click', guard, true)
    root.removeEventListener('dblclick', guard, true)
  }
}
