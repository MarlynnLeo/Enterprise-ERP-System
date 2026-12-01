import { afterEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import { getExposedInstance } from './helpers/componentPublicInstance'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { tableRowSelectionPlugin } from '@/plugins/tableRowSelection'
import { handleTableRowView } from '@/utils/tableRowView'
import { useNativeTableSelection } from '@/composables/useNativeTableSelection'

let wrapper
afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('table row click selection in selection mode', () => {
  test('BusinessTable keeps single-click focus when unchecked, then toggles selection on any row cell (including tags) once selection mode is active', async () => {
    const rows = [
      { id: 1, code: 'PP-001', statusLabel: '草稿', canSelect: true },
      { id: 2, code: 'PP-002', statusLabel: '缺料', canSelect: true },
      { id: 3, code: 'PP-003', statusLabel: '已取消', canSelect: false },
    ]
    const onRowOpen = vi.fn()

    const Harness = defineComponent({
      setup() {
        return () =>
          h(
            BusinessTable,
            {
              title: '生产计划管理',
              data: rows,
              rowKey: 'id',
              customizable: false,
              onRowOpen,
            },
            {
              default: () => [
                h(ElTableColumn, {
                  type: 'selection',
                  width: 45,
                  selectable: (row) => row.canSelect,
                }),
                h(ElTableColumn, { prop: 'code', label: '计划编号' }),
                h(
                  ElTableColumn,
                  { prop: 'statusLabel', label: '状态' },
                  {
                    default: ({ row }) => h('span', { class: 'el-tag' }, row.statusLabel),
                  }
                ),
                h(
                  ElTableColumn,
                  { label: '操作', className: 'operation-column' },
                  {
                    default: () => h('button', { type: 'button', class: 'el-button' }, '编辑'),
                  }
                ),
              ],
            }
          )
      },
    })

    wrapper = mount(Harness, {
      attachTo: document.body,
      global: { plugins: [tableRowSelectionPlugin] },
    })
    await flushPromises()
    await nextTick()

    const bt = wrapper.getComponent(BusinessTable)
    const bodyRows = () => wrapper.findAll('.el-table__body-wrapper tbody tr')

    // 1. Not in selection mode yet (0 checked): clicking row 2 data cell only sets current row, NOT checked
    await bodyRows()[1].findAll('td')[1].trigger('click')
    expect(bt.vm.selectedRow?.id).toBe(2)
    expect(bt.vm.selectedRows).toEqual([])

    // 2. User checks row 1 via checkbox -> enters selection mode
    await bodyRows()[0].get('.el-table-column--selection input[type="checkbox"]').setValue(true)
    await nextTick()
    expect(bt.vm.selectedRows.map((r) => r.id)).toEqual([1])
    expect(wrapper.find('.el-table').attributes('data-selection-active')).toBe('true')

    // 3. Clicking anywhere on row 2 (including status tag inside cell) checks row 2
    await bodyRows()[1].find('.el-tag').trigger('click')
    await nextTick()
    expect(bt.vm.selectedRows.map((r) => r.id)).toEqual([1, 2])

    // 4. Clicking interactive button / operation column does NOT toggle row 2 off
    await bodyRows()[1].find('.el-button').trigger('click')
    await nextTick()
    expect(bt.vm.selectedRows.map((r) => r.id)).toEqual([1, 2])

    // 5. Respects :selectable="row => row.canSelect" on disabled row 3
    await bodyRows()[2].findAll('td')[1].trigger('click')
    await nextTick()
    expect(bt.vm.selectedRows.map((r) => r.id)).toEqual([1, 2])

    // 6. Double-clicking in selection mode does not open detail dialog
    await bodyRows()[1].findAll('td')[1].trigger('dblclick')
    expect(onRowOpen).not.toHaveBeenCalled()

    // 7. Clicking checked row 1 again unchecks it; unchecking row 2 exits selection mode
    await bodyRows()[0].findAll('td')[1].trigger('click')
    await nextTick()
    expect(bt.vm.selectedRows.map((r) => r.id)).toEqual([2])
    await bodyRows()[1].findAll('td')[1].trigger('click')
    await nextTick()
    expect(bt.vm.selectedRows).toEqual([])
    expect(wrapper.find('.el-table').attributes('data-selection-active')).toBeUndefined()
  })

  test('tableRowSelectionPlugin enables row-click toggle on standalone ElTable and suppresses handleTableRowView popup', async () => {
    const records = [
      { id: 10, name: '单据10' },
      { id: 11, name: '单据11' },
    ]
    const viewSpy = vi.fn()

    const RawTablePage = defineComponent({
      setup() {
        return () =>
          h(
            ElTable,
            {
              data: records,
              rowKey: 'id',
              onRowClick: (row, column, event) =>
                handleTableRowView(row, column, event, () => viewSpy(row)),
            },
            {
              default: () => [
                h(ElTableColumn, { type: 'selection', width: 45 }),
                h(ElTableColumn, { prop: 'name', label: '名称' }),
              ],
            }
          )
      },
    })

    wrapper = mount(RawTablePage, {
      attachTo: document.body,
      global: { plugins: [tableRowSelectionPlugin] },
    })
    await flushPromises()
    await nextTick()

    const elTable = wrapper.getComponent(ElTable)
    const bodyRows = () => wrapper.findAll('.el-table__body-wrapper tbody tr')

    // 0 checked -> clicking row 10 triggers normal handleTableRowView
    await bodyRows()[0].findAll('td')[1].trigger('click')
    expect(viewSpy).toHaveBeenCalledTimes(1)
    expect(getExposedInstance(elTable).getSelectionRows()).toEqual([])

    // Check row 10 -> enter selection mode -> clicking row 11 toggles selection & does NOT trigger viewSpy
    await bodyRows()[0].get('.el-table-column--selection input[type="checkbox"]').setValue(true)
    await nextTick()
    await bodyRows()[1].findAll('td')[1].trigger('click')
    await nextTick()
    expect(getExposedInstance(elTable).getSelectionRows().map((r) => r.id)).toEqual([10, 11])
    expect(viewSpy).toHaveBeenCalledTimes(1)
  })

  test('useNativeTableSelection handleRowSelectionClick toggles row in selection mode and runs fallback otherwise', () => {
    const rows = [{ id: 1 }, { id: 2 }]
    const fallback = vi.fn()
    const selection = useNativeTableSelection(() => rows)
    const cell = document.createElement('td')

    selection.handleRowSelectionClick(rows[0], { target: cell }, fallback)
    expect(fallback).toHaveBeenCalledExactlyOnceWith(rows[0], expect.any(Object))
    expect(selection.selectedRows.value).toEqual([])

    selection.toggleRowSelection(rows[0], true)
    selection.handleRowSelectionClick(rows[1], { target: cell }, fallback)
    expect(selection.selectedRows.value.map((r) => r.id)).toEqual([1, 2])
    expect(fallback).toHaveBeenCalledTimes(1)
  })
})
