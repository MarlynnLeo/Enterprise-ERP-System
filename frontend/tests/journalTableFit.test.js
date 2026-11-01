import { afterEach, describe, expect, test, vi } from 'vitest'
import { h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { journalTableFitPlugin, registerJournalTableFit } from '@/plugins/journalTableFit'

vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/table/style/css', () => ({}))

const wrappers = []
const data = [{ id: 1, code: 'A001', name: '记录 A', amount: 20 }]
const columns = definitions => definitions.map(definition => h(ElTableColumn, definition))
const mountNative = async (definitions, { props = {}, journal = true, plugin = true } = {}) => {
  const wrapper = mount(ElTable, {
    props: { data, border: true, rowKey: 'id', ...props },
    attrs: { class: journal ? 'journal-table' : 'unrelated-table' },
    slots: { default: () => columns(definitions) },
    global: { plugins: plugin ? [journalTableFitPlugin] : [] }
  })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}
const layoutAt = async (wrapper, table, width) => {
  const element = wrapper.get('.el-table').element
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: width })
  Object.defineProperty(element, 'offsetWidth', { configurable: true, value: width })
  table.doLayout()
  await nextTick()
}
const renderedWidth = column => column.realWidth || column.width
const renderedWidths = table => table.store.states.columns.value.map(renderedWidth)

afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

describe('shared journal table width fitting with real Element Plus', () => {
  test('fills an all-width native finance table and preserves its declared widths across wide and narrow layouts', async () => {
    const definitions = [{ prop: 'code', width: 120 }, { prop: 'name', width: 180 }, { prop: 'amount', width: 100 }]
    const wrapper = await mountNative(definitions, { props: { showSummary: true } })
    const table = wrapper.vm
    await layoutAt(wrapper, table, 1000)

    expect(renderedWidths(table)).toEqual([300, 450, 250])
    expect(table.layout.bodyWidth.value).toBe(1000)
    expect(table.layout.scrollX.value).toBe(false)
    expect(table.columns.map(column => column.width)).toEqual([120, 180, 100])
    for (const column of table.columns) {
      const copies = wrapper.findAll(`col[name="${column.id}"]`)
      expect(copies.length).toBeGreaterThanOrEqual(3)
      expect(copies.map(copy => copy.attributes('width'))).toEqual(copies.map(() => String(column.realWidth)))
    }
    expect(wrapper.get('.el-table__header').element.style.width).toBe('1000px')
    expect(wrapper.get('.el-table__body').element.style.width).toBe('1000px')

    await layoutAt(wrapper, table, 300)
    expect(renderedWidths(table)).toEqual([120, 180, 100])
    expect(table.layout.bodyWidth.value).toBe(400)
    expect(table.layout.scrollX.value).toBe(true)
    await layoutAt(wrapper, table, 1200)
    expect(renderedWidths(table)).toEqual([360, 540, 300])
    expect(table.layout.bodyWidth.value).toBe(1200)
  })

  test('keeps selection, expand, index, fixed and measured-action columns at their original widths', async () => {
    const wrapper = await mountNative([
      { type: 'selection', width: 55 },
      { type: 'expand', width: 45 },
      { type: 'index', width: 50 },
      { prop: 'code', width: 90, fixed: 'left' },
      { prop: 'name', width: 160 },
      { prop: 'amount', width: 240 },
      { label: '操作', width: 100, className: 'operation-column' },
      { label: '状态', width: 80, className: 'content-fit-column' },
      { label: '固定操作', width: 120, fixed: 'right' }
    ])
    const table = wrapper.vm
    await layoutAt(wrapper, table, 1340)
    const byLabel = label => table.columns.find(column => column.label === label)
    expect(renderedWidth(table.columns.find(column => column.type === 'selection'))).toBe(55)
    expect(renderedWidth(table.columns.find(column => column.type === 'expand'))).toBe(45)
    expect(renderedWidth(table.columns.find(column => column.type === 'index'))).toBe(50)
    expect(renderedWidth(table.columns.find(column => column.property === 'code'))).toBe(90)
    expect(renderedWidth(byLabel('操作'))).toBe(100)
    expect(renderedWidth(byLabel('状态'))).toBe(80)
    expect(renderedWidth(byLabel('固定操作'))).toBe(120)
    expect(table.columns.find(column => column.property === 'name').realWidth).toBe(320)
    expect(table.columns.find(column => column.property === 'amount').realWidth).toBe(480)
    expect(table.layout.bodyWidth.value).toBe(1340)
    expect(table.layout.fixedWidth.value).toBe(145)
    expect(table.layout.rightFixedWidth.value).toBe(120)
    table.toggleRowSelection(data[0], true)
    expect(table.getSelectionRows()).toEqual(data)
    table.toggleRowExpansion(data[0], true)
    await nextTick()
    expect(wrapper.find('.el-table__expanded-cell').exists()).toBe(true)
  })

  test('preserves explicit flexible min-width distribution and dynamically resized column declarations', async () => {
    const wrapper = await mountNative([{ prop: 'code', width: 120 }, { prop: 'name', minWidth: 180 }])
    await layoutAt(wrapper, wrapper.vm, 1000)
    expect(renderedWidths(wrapper.vm)).toEqual([120, 880])
    expect(wrapper.vm.columns[1].minWidth).toBe(180)

    const fixed = await mountNative([{ prop: 'code', width: 120 }, { prop: 'name', width: 180 }])
    await layoutAt(fixed, fixed.vm, 1000)
    fixed.vm.columns[0].width = fixed.vm.columns[0].realWidth = 220
    fixed.vm.$.emit('header-dragend', 220, 120, fixed.vm.columns[0], new Event('mouseup'))
    await layoutAt(fixed, fixed.vm, 1000)
    expect(fixed.vm.columns.map(column => column.width)).toEqual([220, 180])
    expect(renderedWidths(fixed.vm)).toEqual([220, 780])
    await fixed.setProps({ data: [{ id: 2, code: 'B002', name: '刷新记录' }] })
    await layoutAt(fixed, fixed.vm, 300)
    expect(renderedWidths(fixed.vm)).toEqual([220, 180])
    expect(fixed.vm.layout.scrollX.value).toBe(true)
  })

  test('respects fit=false, non-journal tables and automatic table layout', async () => {
    const definitions = [{ prop: 'code', width: 120 }, { prop: 'name', width: 180 }]
    for (const options of [{ props: { fit: false } }, { journal: false }, { props: { tableLayout: 'auto' } }]) {
      const wrapper = await mountNative(definitions, options)
      await layoutAt(wrapper, wrapper.vm, 1000)
      expect(renderedWidths(wrapper.vm)).toEqual([120, 180])
      expect(wrapper.vm.layout.bodyWidth.value).toBe(300)
    }
  })

  test('supports BusinessTable without the app plugin and releases overlapping registrations safely', async () => {
    const wrapper = mount(BusinessTable, {
      props: { data },
      slots: { default: () => columns([{ prop: 'code', width: 120 }, { prop: 'name', width: 180 }]) }
    })
    wrappers.push(wrapper)
    await flushPromises()
    const table = wrapper.vm.tableRef
    await layoutAt(wrapper, table, 1000)
    expect(renderedWidths(table)).toEqual([45, 383, 572])
    expect(table.$props.fit).toBe(true)

    const layoutMethod = table.layout.updateColumnsWidth
    const release = registerJournalTableFit(table)
    expect(table.layout.updateColumnsWidth).toBe(layoutMethod)
    release()
    release()
    expect(table.layout.updateColumnsWidth).toBe(layoutMethod)
    await wrapper.setProps({ fit: false })
    await layoutAt(wrapper, table, 1000)
    expect(renderedWidths(table)).toEqual([45, 120, 180])
  })
})
