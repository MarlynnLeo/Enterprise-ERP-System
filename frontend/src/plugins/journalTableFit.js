import { normalizeClass, watch } from 'vue'

const managedLayouts = new WeakMap()
const specialColumnClasses = new Set(['operation-column', 'operation-column-header', 'content-fit-column'])

const isJournalTable = (layout) => {
  const table = layout.table
  return table?.vnode.el?.classList?.contains('journal-table') ||
    normalizeClass([table?.vnode.props?.class, table?.props?.className]).split(/\s+/).includes('journal-table')
}

const canStretch = (column) => (!column.type || column.type === 'default') && !column.fixed &&
  column.width > 0 && !normalizeClass([column.className, column.labelClassName]).split(/\s+/)
    .some(className => specialColumnClasses.has(className))

/**
 * Element Plus only distributes spare width when at least one column has no
 * numeric width. Legacy journal lists often give every column a fixed width.
 * Use their declared widths as minima for that native layout calculation, then
 * restore the declarations so resizing, persistence and public refs keep their
 * original contract. Native realWidth/scroll/fixed-column calculations remain
 * the only owner of the rendered layout.
 */
export const registerJournalTableFit = (table) => {
  const layout = table?.layout
  if (!layout || typeof layout.updateColumnsWidth !== 'function' || !isJournalTable(layout)) return () => {}

  let state = managedLayouts.get(layout)
  if (!state) {
    const original = layout.updateColumnsWidth
    const eventOwner = layout.table
    const updateColumnsWidth = function (...args) {
      if (!isJournalTable(this) || this.fit === false || this.table?.props?.fit === false ||
          this.table?.props?.tableLayout === 'auto') return original.apply(this, args)

      const columns = this.getFlattenColumns()
      for (const column of columns) {
        const width = Number(column.width)
        if (!Number.isFinite(width) || !column.id) continue
        const baseline = state.baselineWidths.get(column.id)
        if (baseline === undefined) {
          state.baselineWidths.set(column.id, width)
        } else if (width !== baseline && (column.realWidth == null || Number(column.realWidth) === width)) {
          state.resizedColumns.add(column.id)
        } else if (width === baseline) {
          state.resizedColumns.delete(column.id)
        }
      }
      // Preserve explicitly flexible columns and their existing distribution.
      if (columns.some(column => typeof column.width !== 'number')) return original.apply(this, args)

      const stretched = columns.filter(column => canStretch(column) && !state.resizedColumns.has(column.id)).map(column => ({
        column, width: column.width, minWidth: column.minWidth
      }))
      for (const { column, width, minWidth } of stretched) {
        column.minWidth = Math.max(width, Number(minWidth) || 0)
        column.width = undefined
      }
      try {
        return original.apply(this, args)
      } finally {
        for (const { column, width, minWidth } of stretched) {
          column.width = width
          column.minWidth = minWidth
        }
      }
    }
    state = { original, updateColumnsWidth, users: 0, baselineWidths: new Map(), resizedColumns: new Set(), eventOwner, originalEmit: eventOwner?.emit }
    managedLayouts.set(layout, state)
    layout.updateColumnsWidth = updateColumnsWidth
    if (eventOwner?.emit) {
      eventOwner.emit = function (event, ...args) {
        if (event === 'header-dragend' && args[2]?.id) state.resizedColumns.add(args[2].id)
        return state.originalEmit.call(this, event, ...args)
      }
    }
  }
  state.users += 1
  let active = true
  return () => {
    if (!active) return
    active = false
    state.users -= 1
    if (state.users) return
    if (layout.updateColumnsWidth === state.updateColumnsWidth) layout.updateColumnsWidth = state.original
    if (state.eventOwner?.emit && state.eventOwner.emit !== state.originalEmit) state.eventOwner.emit = state.originalEmit
    managedLayouts.delete(layout)
  }
}

/** BusinessTable also works when mounted outside the application's plugin. */
export const useJournalTableFit = (tableRef) => watch(tableRef, (table, _previous, onCleanup) => {
  onCleanup(registerJournalTableFit(table))
}, { flush: 'post' })

/** Cover the existing finance journal tables without per-page column edits. */
export const journalTableFitPlugin = {
  install(app) {
    const releases = new WeakMap()
    app.mixin({
      beforeMount() {
        const instance = this.$
        if (instance.type.name === 'ElTable') releases.set(instance, registerJournalTableFit(instance))
      },
      beforeUnmount() {
        releases.get(this.$)?.()
        releases.delete(this.$)
      }
    })
  }
}
