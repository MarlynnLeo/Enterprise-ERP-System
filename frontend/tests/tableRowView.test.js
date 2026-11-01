import { afterEach, describe, expect, test, vi } from 'vitest'
import { h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import { handleTableRowView, startTableSelectionGuard } from '@/utils/tableRowView'

let wrapper
let stopGuard
afterEach(() => {
  stopGuard?.()
  wrapper?.unmount()
  wrapper = undefined
  stopGuard = undefined
})

describe('selection column row actions', () => {
  test('the detail adapter ignores a selection column and its empty cell area', () => {
    const action = vi.fn()
    const record = { id: 1 }
    handleTableRowView(record, { type: 'selection' }, undefined, action)
    const cell = document.createElement('td')
    cell.className = 'el-table-column--selection'
    const content = document.createElement('div')
    cell.appendChild(content)
    handleTableRowView(record, null, { target: content }, action)
    expect(action).not.toHaveBeenCalled()
    handleTableRowView(record, { property: 'id' }, undefined, action)
    expect(action).toHaveBeenCalledExactlyOnceWith(record)
  })

  test('native tables keep checkbox selection separate from current-row and double-click actions', async () => {
    const records = [{ id: 1, name: '第一条' }, { id: 2, name: '第二条' }]
    const current = vi.fn()
    const clicked = vi.fn()
    const opened = vi.fn()
    wrapper = mount(ElTable, {
      props: {
        data: records, rowKey: 'id', highlightCurrentRow: true,
        onCurrentChange: current, onRowClick: clicked, onRowDblclick: opened
      },
      slots: {
        default: () => [
          h(ElTableColumn, { type: 'selection', width: 45 }),
          h(ElTableColumn, { prop: 'name', label: '名称' })
        ]
      },
      attachTo: document.body
    })
    stopGuard = startTableSelectionGuard(document.body)
    await flushPromises()
    await nextTick()
    const rows = wrapper.findAll('tbody tr')
    await rows[0].findAll('td')[1].trigger('click')
    expect(current).toHaveBeenCalledOnce()
    expect(clicked).toHaveBeenCalledOnce()

    const secondSelectionCell = rows[1].get('.el-table-column--selection')
    await secondSelectionCell.trigger('click')
    await secondSelectionCell.get('.cell').trigger('click')
    await secondSelectionCell.get('input').setValue(true)
    expect(wrapper.vm.getSelectionRows().map(record => record.id)).toEqual([2])
    expect(current).toHaveBeenCalledOnce()
    expect(clicked).toHaveBeenCalledOnce()

    await secondSelectionCell.trigger('dblclick')
    await secondSelectionCell.get('.el-checkbox').trigger('dblclick')
    expect(opened).not.toHaveBeenCalled()
    await wrapper.get('thead .el-checkbox input').setValue(true)
    await vi.waitFor(() => expect(wrapper.vm.getSelectionRows().map(record => record.id).sort()).toEqual([1, 2]))
    await rows[1].findAll('td')[1].trigger('dblclick')
    expect(opened).toHaveBeenCalledOnce()

    // Removing the listeners restores native behavior and leaves no global guard.
    stopGuard()
    await secondSelectionCell.trigger('click')
    expect(current).toHaveBeenCalledTimes(2)
    expect(clicked).toHaveBeenCalledTimes(2)
  })
})
