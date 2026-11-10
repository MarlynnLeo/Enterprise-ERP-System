import { getExposedInstance } from './helpers/componentPublicInstance'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { Fragment, h, nextTick, ref, toRaw } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { handleTableRowView } from '@/utils/tableRowView'
import { ElTable as TableMock } from 'element-plus/es/components/table/index'
import { ElButton as ButtonMock } from 'element-plus/es/components/button/index'

vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/table/style/css', () => ({}))

vi.mock('element-plus/es/components/table/index', async () => {
  const { computed, defineComponent, h, shallowRef, watch } = await import('vue')
  const flatten = (rows, children = 'children') => rows.flatMap(row => [row, ...flatten(row[children] || [], children)])
  const ElTable = defineComponent({
    name: 'ElTable',
    inheritAttrs: false,
    props: ['data', 'rowKey', 'highlightCurrentRow', 'border', 'size', 'height', 'treeProps'],
    emits: ['row-click', 'row-dblclick', 'current-change', 'selection-change', 'sort-change', 'filter-change', 'cell-click'],
    setup(props, { attrs, emit, slots, expose }) {
      const currentRow = shallowRef(null)
      const store = { states: { currentRow, data: computed(() => props.data), lazyTreeNodeMap: shallowRef({}) } }
      const setCurrentRow = vi.fn((row) => {
        const old = currentRow.value
        currentRow.value = row ?? null
        if (old !== currentRow.value) emit('current-change', currentRow.value, old)
      })
      const api = {
        store,
        columns: ['native-column'],
        setCurrentRow,
        clearSelection: vi.fn(() => 'cleared'),
        toggleRowSelection: vi.fn(),
        getSelectionRows: vi.fn(() => ['checked-record']),
        doLayout: vi.fn(function () { return this.store === store }),
        sort: vi.fn(),
        scrollTo: vi.fn(),
        clearFilter: vi.fn()
      }
      expose(api)
      watch(() => props.data, (rows) => {
        if (!currentRow.value) return
        const key = props.rowKey(currentRow.value)
        setCurrentRow(flatten(rows, props.treeProps?.children).find(row => props.rowKey(row) === key) || null)
      })
      return () => h('div', { ...attrs, class: ['el-table', attrs.class], 'data-native-table': '' }, [
        slots.default?.(),
        ...flatten(props.data, props.treeProps?.children).map((row, index) => h('div', {
          class: ['native-row', { 'current-row': currentRow.value === row }],
          'data-row': index,
          onClick(event) {
            setCurrentRow(row)
            emit('row-click', row, { property: 'name' }, event)
          },
          onDblclick: event => emit('row-dblclick', row, { property: 'name' }, event)
        }, [String(row.name || row.id || index), h('button', { class: 'row-operation', disabled: true }, '禁用操作'), h('input', { class: 'row-input' })])),
        !props.data.length ? slots.empty?.({ empty: true }) : null,
        slots.append?.({ appended: true })
      ])
    }
  })
  const actual = await vi.importActual('element-plus/es/components/table/index')
  return { ElTable, ElTableColumn: actual.ElTableColumn }
})

vi.mock('element-plus/es/components/button/index', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    ElButton: defineComponent({
      name: 'ElButton',
      inheritAttrs: false,
      props: ['disabled', 'icon', 'size'],
      emits: ['click'],
      setup(props, { attrs, emit, slots }) {
        return () => h('button', { ...attrs, disabled: props.disabled, onClick: event => emit('click', event) }, slots.default?.())
      }
    })
  }
})

const wrappers = []
const mountTable = (options = {}) => {
  const wrapper = mount(BusinessTable, {
    props: { data: [{ id: 1, name: '第一条' }, { id: 2, name: '第二条' }], ...options.props },
    attrs: options.attrs,
    slots: options.slots,
    attachTo: options.attachTo,
    global: { stubs: { ElTable: TableMock, ElButton: ButtonMock, ElTableColumn: true } }
  })
  wrappers.push(wrapper)
  return wrapper
}
const row = (wrapper, index = 0) => wrapper.get(`[data-row="${index}"]`)
const nativeTable = wrapper => wrapper.getComponent({ name: 'ElTable' })
const viewButton = wrapper => wrapper.findAll('button').find(button => button.text() === '查看详情')

afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

describe('BusinessTable list interactions', () => {
  test('explains when a selected list has no batch operation configured', async () => {
    const wrapper = mountTable()
    nativeTable(wrapper).vm.$emit('selection-change', wrapper.props('data'))
    await nextTick()
    expect(wrapper.text()).toContain('此列表不提供批量操作，请选择单条记录处理')
    expect(wrapper.text()).not.toContain('批量操作将处理勾选记录')
  })

  test('one checked record owns the toolbar even when another record is highlighted', async () => {
    const action = vi.fn()
    const wrapper = mountTable({ slots: { actions: ({ row: record }) => h('button', { onClick: () => action(record) }, `删除 ${record.name}`) } })
    await row(wrapper, 0).trigger('click')
    nativeTable(wrapper).vm.$emit('selection-change', [wrapper.props('data')[1]])
    await nextTick()
    const remove = wrapper.findAll('button').find(button => button.text() === '删除 第二条')
    await remove.trigger('click')
    expect(action).toHaveBeenCalledExactlyOnceWith(wrapper.props('data')[1])
    expect(wrapper.vm.selectedRow.id).toBe(1)
    expect(wrapper.get('.business-table__selection-label').text()).toContain('第二条')
  })

  test('multiple checked records replace single record buttons with the batch slot', async () => {
    const action = vi.fn()
    const batch = vi.fn()
    const wrapper = mountTable({ slots: {
      actions: ({ row: record }) => h('button', { onClick: () => action(record) }, '单条删除'),
      'batch-actions': ({ rows }) => h('button', { onClick: () => batch(rows) }, `批量删除 ${rows.length}`)
    } })
    await row(wrapper, 0).trigger('click')
    nativeTable(wrapper).vm.$emit('selection-change', wrapper.props('data'))
    await nextTick()
    expect(wrapper.findAll('button').some(button => button.text() === '单条删除')).toBe(false)
    await wrapper.findAll('button').find(button => button.text() === '批量删除 2').trigger('click')
    expect(batch.mock.calls[0][0].map(record => record.id)).toEqual([1, 2])
    expect(action).not.toHaveBeenCalled()
  })

  test('detail adapter follows the current list and reuses the current record actions', async () => {
    const opened = vi.fn()
    const action = vi.fn()
    const wrapper = mountTable({ attrs: { onRowOpen: opened }, slots: {
      actions: ({ row: record }) => h('button', { onClick: () => action(record) }, `处理 ${record.name}`)
    } })
    const first = wrapper.props('data')[0]
    const navigation = wrapper.vm.getDetailNavigation(first)
    expect(navigation).toMatchObject({ hasPrevious: false, hasNext: true })
    navigation.previous()
    expect(opened).not.toHaveBeenCalled()
    navigation.next()
    expect(opened).toHaveBeenCalledExactlyOnceWith(wrapper.props('data')[1], null, undefined)
    expect(wrapper.vm.selectedRow.id).toBe(2)

    const refreshed = { id: 1, name: '更新后的记录' }
    await wrapper.setProps({ data: [refreshed, wrapper.props('data')[1]] })
    expect(wrapper.vm.getDetailRecord(first)).toEqual(refreshed)
    const actions = wrapper.vm.renderRecordActions(first)
    const actionWrapper = mount({ render: () => actions }, { global: { stubs: { ElTableColumn: true } } })
    expect(actionWrapper.text()).toBe('处理 更新后的记录')
    await actionWrapper.get('button').trigger('click')
    expect(action).toHaveBeenCalledWith(refreshed)
    actionWrapper.unmount()

    const outside = wrapper.vm.getDetailNavigation({ id: 99 })
    expect(outside).toMatchObject({ hasPrevious: false, hasNext: false })
    outside.next()
    expect(opened).toHaveBeenCalledOnce()
    await wrapper.setProps({ loading: true })
    wrapper.vm.getDetailNavigation(first).next()
    expect(opened).toHaveBeenCalledOnce()
    expect(wrapper.vm.renderRecordActions(first)).toBe(null)
  })

  test('starts without a selected record and displays viewing controls only for a real handler', async () => {
    const actions = vi.fn(({ row: record }) => h('button', record.name))
    const wrapper = mountTable({ slots: { actions } })

    expect(wrapper.vm.selectedRow).toBeNull()
    expect(actions).not.toHaveBeenCalled()
    expect(viewButton(wrapper)).toBeUndefined()
    expect(wrapper.get('.journal-help').attributes('aria-label')).toContain('单击选择记录后操作')
    expect(wrapper.find('.journal-hint').exists()).toBe(false)
    expect(wrapper.findAll('.journal-toolbar')).toHaveLength(1)
    expect(wrapper.get('.journal-toolbar > .journal-selection').text()).toBe('本页 2 条记录')
    expect(wrapper.find('.business-table > .journal-selection').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('勾选可多选，单击行选择记录后操作')

    await wrapper.setProps({ onRowOpen: vi.fn() })
    expect(viewButton(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.get('.journal-help').attributes('aria-label')).toContain('双击查看详情')
  })

  test('single click selects, double click opens once, and native selection listeners retain their arguments', async () => {
    const open = vi.fn()
    const legacyOpen = vi.fn()
    const click = vi.fn()
    const current = vi.fn()
    const wrapper = mountTable({ attrs: { onRowOpen: open, onRowDblclick: legacyOpen, onRowClick: click, onCurrentChange: current } })
    const record = wrapper.props('data')[1]

    await row(wrapper, 1).trigger('click')
    expect(wrapper.vm.selectedRow).toBe(record)
    expect(wrapper.get('.journal-selection').text()).toContain('第二条')
    expect(click).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledWith(record, { property: 'name' }, expect.any(MouseEvent))
    expect(current).toHaveBeenCalledExactlyOnceWith(record, null)
    expect(open).not.toHaveBeenCalled()

    await row(wrapper, 1).trigger('dblclick')
    expect(open).toHaveBeenCalledExactlyOnceWith(record, { property: 'name' }, expect.any(MouseEvent))
    expect(legacyOpen).not.toHaveBeenCalled()
    expect(current).toHaveBeenCalledTimes(1)
  })

  test('toolbar and Enter viewing remain compatible with the existing operation-target guard', async () => {
    const view = vi.fn()
    const open = vi.fn((record, column, event) => handleTableRowView(record, column, event, view))
    const wrapper = mountTable({ attrs: { onRowOpen: open } })

    await row(wrapper).trigger('click')
    await viewButton(wrapper).trigger('click')
    expect(view).toHaveBeenCalledExactlyOnceWith(wrapper.props('data')[0])
    expect(open.mock.calls[0].slice(1)).toEqual([null, undefined])

    await wrapper.get('[data-native-table]').trigger('keydown', { key: 'Enter' })
    expect(view).toHaveBeenCalledTimes(2)
  })

  test('a legacy row-dblclick handler is invoked once by both the row and the toolbar', async () => {
    const legacyOpen = vi.fn()
    const wrapper = mountTable({ attrs: { onRowDblclick: legacyOpen } })

    await row(wrapper).trigger('dblclick')
    expect(legacyOpen).toHaveBeenCalledTimes(1)
    await viewButton(wrapper).trigger('click')
    expect(legacyOpen).toHaveBeenCalledTimes(2)
  })

  test('interactive and disabled row controls never open the record', async () => {
    const open = vi.fn()
    const wrapper = mountTable({ attrs: { onRowOpen: open } })

    await row(wrapper).get('.row-operation').trigger('dblclick')
    await row(wrapper).get('.row-input').trigger('dblclick')
    nativeTable(wrapper).vm.$emit('row-dblclick', wrapper.props('data')[0], { className: 'operation-column' }, new MouseEvent('dblclick'))
    await nextTick()
    expect(open).not.toHaveBeenCalled()

    await wrapper.setProps({ openable: false })
    await row(wrapper).trigger('dblclick')
    expect(open).not.toHaveBeenCalled()
    expect(viewButton(wrapper)).toBeUndefined()
    expect(wrapper.get('.journal-help').attributes('aria-label')).not.toContain('双击')
  })

  test('only renders the selected record actions, preserving slot permission/status conditions and loading guards', async () => {
    const edit = vi.fn()
    const open = vi.fn()
    const wrapper = mountTable({
      props: { data: [{ id: 1, status: 'draft' }, { id: 2, status: 'approved' }] },
      attrs: { onRowOpen: open },
      slots: { actions: ({ row: record, $index }) => record.status === 'draft' ? h('button', { class: 'edit-action', onClick: () => edit(record, $index) }, '编辑') : null }
    })
    expect(wrapper.find('.edit-action').exists()).toBe(false)
    await row(wrapper).trigger('click')
    await wrapper.get('.edit-action').trigger('click')
    expect(edit).toHaveBeenCalledExactlyOnceWith(wrapper.props('data')[0], 0)
    expect(open).not.toHaveBeenCalled()
    await row(wrapper, 1).trigger('click')
    expect(wrapper.find('.edit-action').exists()).toBe(false)

    await row(wrapper).trigger('click')
    await wrapper.setProps({ loading: true })
    expect(wrapper.find('.edit-action').exists()).toBe(false)
    expect(viewButton(wrapper).attributes('disabled')).toBeDefined()
    await row(wrapper).trigger('dblclick')
    await wrapper.get('[data-native-table]').trigger('keydown', { key: 'Enter' })
    expect(open).not.toHaveBeenCalled()
  })

  test('destroys an open confirmation when changing records and requires a fresh confirmation for the new record', async () => {
    const { ElPopconfirm } = await vi.importActual('element-plus/es/components/popconfirm/index')
    const confirm = vi.fn()
    const wrapper = mountTable({
      attachTo: document.body,
      slots: {
        actions: ({ row: record }) => h(ElPopconfirm, {
          title: `删除 ${record.name}？`,
          confirmButtonText: '确认删除',
          cancelButtonText: '取消',
          onConfirm: () => confirm(record)
        }, { reference: () => h('button', { class: 'delete-reference' }, '删除') })
      }
    })

    await row(wrapper).trigger('click')
    await wrapper.get('.delete-reference').trigger('click')
    await flushPromises()
    const oldConfirmation = wrapper.findComponent(ElPopconfirm)
    await vi.waitFor(() => expect(document.body.querySelector('.el-popconfirm__main')?.textContent).toContain('第一条'))

    await row(wrapper, 1).trigger('click')
    await flushPromises()
    expect(oldConfirmation.vm.$.isUnmounted).toBe(true)
    expect(document.body.querySelector('.el-popconfirm')).toBeNull()
    expect(confirm).not.toHaveBeenCalled()

    await wrapper.get('.delete-reference').trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(document.body.querySelector('.el-popconfirm__main')?.textContent).toContain('第二条'))
    Array.from(document.body.querySelectorAll('.el-popconfirm__action button')).find(button => button.textContent === '确认删除').click()
    await flushPromises()
    expect(confirm).toHaveBeenCalledExactlyOnceWith(wrapper.props('data')[1])
  })
})

describe('BusinessTable checkbox selection', () => {
  const mountNativeTable = async (options = {}) => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const wrapper = mount(BusinessTable, {
      props: { data: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }], ...options.props },
      attrs: options.attrs,
      slots: { default: () => h(ElTableColumn, { prop: 'name', label: '名称' }), ...options.slots },
      global: { stubs: { ElTable } }
    })
    wrappers.push(wrapper)
    await flushPromises()
    return wrapper
  }
  const bodyChecks = wrapper => wrapper.findAll('.el-table__body-wrapper input[type="checkbox"]')

  test('checks multiple rows, selects all, and clears without opening a record or changing its current-row actions', async () => {
    const opened = vi.fn()
    const selection = vi.fn()
    const wrapper = await mountNativeTable({ attrs: { onRowOpen: opened, onSelectionChange: selection } })
    const first = wrapper.get('.el-table__body-wrapper td:not(.el-table-column--selection)')
    await first.trigger('click')
    const current = wrapper.vm.selectedRow
    await bodyChecks(wrapper)[1].setValue(true)
    expect(wrapper.vm.selectedRows.map(record => record.id)).toEqual([2])
    expect(wrapper.vm.selectedRow).toBe(current)
    expect(selection).toHaveBeenCalledExactlyOnceWith([wrapper.props('data')[1]])
    expect(opened).not.toHaveBeenCalled()
    expect(wrapper.get('.business-table__checked-label').text()).toBe('已勾选 1 条')

    await wrapper.get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
    await vi.waitFor(() => expect(wrapper.vm.selectedRows.map(record => record.id).sort()).toEqual([1, 2]))
    await nextTick()
    expect(wrapper.get('.business-table__checked-label').text()).toBe('已勾选 2 条')
    const clear = wrapper.findAll('button').find(button => button.text() === '取消选择')
    await clear.trigger('click')
    expect(wrapper.vm.getSelectionRows()).toEqual([])
    expect(wrapper.vm.selectedRows).toEqual([])
    expect(wrapper.vm.selectedRow).toBe(current)
    expect(opened).not.toHaveBeenCalled()
  })

  test('clicking the selection cell preserves the current record and never opens its details', async () => {
    const opened = vi.fn()
    const currentChanged = vi.fn()
    const wrapper = await mountNativeTable({ attrs: { onRowOpen: opened, onCurrentChange: currentChanged } })
    await wrapper.get('.el-table__body-wrapper td:not(.el-table-column--selection)').trigger('click')
    const current = wrapper.vm.selectedRow
    const selectionCell = wrapper.findAll('.el-table__body-wrapper td.el-table-column--selection')[1]

    await selectionCell.trigger('click')
    await selectionCell.trigger('dblclick')
    wrapper.vm.tableRef.$emit('row-dblclick', wrapper.props('data')[1], { type: 'selection' }, new MouseEvent('dblclick'))
    await nextTick()

    expect(wrapper.vm.selectedRow).toBe(current)
    expect(wrapper.vm.store.states.currentRow.value).toBe(current)
    expect(currentChanged).toHaveBeenCalledExactlyOnceWith(current, null)
    expect(opened).not.toHaveBeenCalled()
  })

  test('retains the page selection column and its selectable guard, including conditional fragment columns', async () => {
    const { ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const showCustom = ref(true)
    const wrapper = await mountNativeTable({ slots: { default: () => h(Fragment, null, [
      showCustom.value ? h(ElTableColumn, { type: 'selection', width: 55, selectable: record => record.id === 1 }) : null,
      h(ElTableColumn, { prop: 'name', label: '名称' })
    ]) } })
    expect(wrapper.vm.columns.filter(column => column.type === 'selection')).toHaveLength(1)
    expect(bodyChecks(wrapper)[1].attributes('disabled')).toBeDefined()
    await wrapper.get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
    await vi.waitFor(() => expect(wrapper.vm.selectedRows.map(record => record.id)).toEqual([1]))
    showCustom.value = false
    await flushPromises()
    expect(wrapper.vm.columns.filter(column => column.type === 'selection')).toHaveLength(1)
    expect(bodyChecks(wrapper).every(checkbox => checkbox.attributes('disabled') === undefined)).toBe(true)
  })

  test('clears checkbox selection after page or data replacement and cannot revive it when returning to a page', async () => {
    const wrapper = await mountNativeTable()
    const original = wrapper.props('data')
    await bodyChecks(wrapper)[0].setValue(true)
    await wrapper.setProps({ data: [{ id: 1, name: 'A refreshed' }, { id: 3, name: 'C' }] })
    await flushPromises()
    expect(wrapper.vm.selectedRows).toEqual([])
    expect(wrapper.vm.getSelectionRows()).toEqual([])
    await bodyChecks(wrapper)[1].setValue(true)
    await wrapper.setProps({ data: [{ id: 9, name: 'Next page' }] })
    await flushPromises()
    expect(wrapper.vm.selectedRows).toEqual([])
    await wrapper.setProps({ data: original })
    await flushPromises()
    expect(bodyChecks(wrapper).every(checkbox => !checkbox.element.checked)).toBe(true)
  })

  test('disables automatic checkboxes during loading', async () => {
    const wrapper = await mountNativeTable({ props: { loading: true } })
    expect(bodyChecks(wrapper).every(checkbox => checkbox.attributes('disabled') !== undefined)).toBe(true)
    await wrapper.setProps({ loading: false })
    await flushPromises()
    expect(bodyChecks(wrapper).every(checkbox => checkbox.attributes('disabled') === undefined)).toBe(true)
  })
})

describe('BusinessTable current-data selection', () => {
  test('uses the refreshed row for actions and permanently clears records missing from a new page', async () => {
    const actions = ({ row: record }) => h('span', { class: 'selected-version' }, record.version)
    const wrapper = mountTable({ props: { data: [{ id: 1, version: 'old' }] }, slots: { actions } })
    await row(wrapper).trigger('click')
    const refreshed = { id: '1', version: 'new' }

    await wrapper.setProps({ data: [refreshed] })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(refreshed)
    expect(wrapper.get('.selected-version').text()).toBe('new')
    expect(toRaw(getExposedInstance(nativeTable(wrapper)).store.states.currentRow.value)).toBe(refreshed)

    await wrapper.setProps({ data: [{ id: 9, version: 'other-page' }] })
    expect(wrapper.vm.selectedRow).toBeNull()
    expect(getExposedInstance(nativeTable(wrapper)).store.states.currentRow.value).toBeNull()
    await wrapper.setProps({ data: [refreshed] })
    expect(wrapper.vm.selectedRow).toBeNull()
    expect(wrapper.find('.selected-version').exists()).toBe(false)
  })

  test.each([
    ['nested path', 'document.key', { document: { key: 7 } }, { document: { key: 7 } }],
    ['key function', record => record.code, { code: 'A' }, { code: 'A' }]
  ])('supports %s keys across replacement objects', async (_label, rowKey, original, refreshed) => {
    const wrapper = mountTable({ props: { data: [original], rowKey } })
    await row(wrapper).trigger('click')
    await wrapper.setProps({ data: [refreshed] })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(refreshed)
  })

  test('identity fallback supports records without an id without confusing a new page with the same row index', async () => {
    const original = { name: '无编号记录' }
    const other = { name: '另一条记录' }
    const wrapper = mountTable({ props: { data: [original, other] } })
    await row(wrapper).trigger('click')
    await wrapper.setProps({ data: [other, original] })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(original)
    await wrapper.setProps({ data: [{ name: '新页面首行' }] })
    expect(wrapper.vm.selectedRow).toBeNull()
  })

  test('finds selected descendants through custom tree children and clears removed descendants', async () => {
    const child = { id: 2, name: '子部门' }
    const wrapper = mountTable({ props: { data: [{ id: 1, nodes: [child] }], rowKey: 'id' }, attrs: { treeProps: { children: 'nodes' } } })
    await row(wrapper, 1).trigger('click')
    expect(toRaw(wrapper.vm.selectedRow)).toBe(child)
    const refreshedChild = { id: 2, name: '新子部门' }
    await wrapper.setProps({ data: [{ id: 1, nodes: [refreshedChild] }] })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(refreshedChild)
    await wrapper.setProps({ data: [{ id: 1, nodes: [] }] })
    expect(wrapper.vm.selectedRow).toBeNull()
  })

  test('supports loaded lazy tree descendants without retaining children of removed roots', async () => {
    const child = { id: 2, name: '已加载子项' }
    const wrapper = mountTable({ props: { data: [{ id: 1 }], rowKey: 'id' } })
    getExposedInstance(nativeTable(wrapper)).store.states.lazyTreeNodeMap.value = { 1: [child] }
    nativeTable(wrapper).vm.$emit('row-click', child, null, new MouseEvent('click'))
    await nextTick()
    expect(wrapper.vm.selectedRow).toBe(child)
    await wrapper.setProps({ data: [] })
    expect(wrapper.vm.selectedRow).toBeNull()
    expect(getExposedInstance(nativeTable(wrapper)).store.states.currentRow.value).toBeNull()
  })
})

describe('BusinessTable native table compatibility', () => {
  test('forwards native attributes, default columns, named table slots and unrelated listeners once', async () => {
    const selection = vi.fn()
    const sort = vi.fn()
    const filter = vi.fn()
    const wrapper = mountTable({
      props: { data: [] },
      attrs: { class: 'w-full original-table', height: 320, tabindex: 3, 'data-origin': 'legacy', onSelectionChange: selection, onSortChange: sort, onFilterChange: filter },
      slots: {
        default: () => h('span', { class: 'preserved-column' }, '原列'),
        empty: scope => h('span', { class: 'empty-content' }, String(scope.empty)),
        append: scope => h('span', { class: 'append-content' }, String(scope.appended))
      }
    })
    const table = nativeTable(wrapper)
    expect(table.classes()).toEqual(expect.arrayContaining(['journal-table', 'w-full', 'original-table']))
    expect(table.element.parentElement.classList.contains('original-table')).toBe(false)
    expect(table.props('height')).toBe(320)
    expect(table.props('highlightCurrentRow')).toBe(true)
    expect(table.attributes('tabindex')).toBe('3')
    expect(table.attributes('data-origin')).toBe('legacy')
    expect(wrapper.get('.preserved-column').text()).toBe('原列')
    expect(wrapper.get('.empty-content').text()).toBe('true')
    expect(wrapper.get('.append-content').text()).toBe('true')

    const selected = [{ id: 8 }]
    table.vm.$emit('selection-change', selected)
    table.vm.$emit('sort-change', { prop: 'name', order: 'ascending' })
    table.vm.$emit('filter-change', { status: ['active'] })
    expect(selection).toHaveBeenCalledExactlyOnceWith(selected)
    expect(sort).toHaveBeenCalledExactlyOnceWith({ prop: 'name', order: 'ascending' })
    expect(filter).toHaveBeenCalledExactlyOnceWith({ status: ['active'] })
  })

  test('forwards the full native public ref API and synchronizes explicit current-row changes', async () => {
    const wrapper = mountTable()
    const table = nativeTable(wrapper)
    expect(wrapper.vm.clearSelection()).toBe('cleared')
    const record = wrapper.props('data')[1]
    wrapper.vm.toggleRowSelection(record, true, false)
    expect(getExposedInstance(table).toggleRowSelection).toHaveBeenCalledExactlyOnceWith(record, true, false)
    expect(wrapper.vm.getSelectionRows()).toEqual(['checked-record'])
    expect(wrapper.vm.doLayout()).toBe(true)
    expect(wrapper.vm.store).toBe(getExposedInstance(table).store)
    expect(wrapper.vm.columns).toBe(getExposedInstance(table).columns)
    expect(wrapper.vm.$el).toBe(table.element)

    wrapper.vm.setCurrentRow(record)
    await nextTick()
    expect(wrapper.vm.selectedRow).toBe(record)
    expect(getExposedInstance(table).setCurrentRow).toHaveBeenCalledExactlyOnceWith(record)
    wrapper.vm.setCurrentRow()
    await nextTick()
    expect(wrapper.vm.selectedRow).toBeNull()
    expect(getExposedInstance(table).store.states.currentRow.value).toBeNull()
  })

  test('supports arrow selection and Enter viewing while leaving interactive controls and modified keys alone', async () => {
    const open = vi.fn()
    const wrapper = mountTable({ attrs: { onRowOpen: open } })
    const table = wrapper.get('[data-native-table]')
    expect(table.attributes('tabindex')).toBe('0')
    expect(wrapper.vm.selectedRow).toBeNull()

    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.vm.selectedRow).toBe(wrapper.props('data')[0])
    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.vm.selectedRow).toBe(wrapper.props('data')[1])
    await table.trigger('keydown', { key: 'Enter' })
    expect(open).toHaveBeenCalledExactlyOnceWith(wrapper.props('data')[1], null, undefined)

    await row(wrapper).get('.row-input').trigger('keydown', { key: 'ArrowUp' })
    await row(wrapper).get('.row-input').trigger('keydown', { key: 'Enter' })
    await table.trigger('keydown', { key: 'ArrowUp', ctrlKey: true })
    expect(wrapper.vm.selectedRow).toBe(wrapper.props('data')[1])
    expect(open).toHaveBeenCalledTimes(1)
    await table.trigger('keydown', { key: 'ArrowUp' })
    expect(wrapper.vm.selectedRow).toBe(wrapper.props('data')[0])
  })

  test('works with the real Element Plus table and column injection, including keyed refresh and native refs', async () => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const open = vi.fn()
    const wrapper = mount(BusinessTable, {
      props: { data: [{ id: 1, name: '实际表格记录' }], onRowOpen: open },
      slots: { default: () => h(ElTableColumn, { prop: 'name', label: '名称' }) },
      global: { stubs: { ElTable } }
    })
    wrappers.push(wrapper)
    await flushPromises()
    const cell = wrapper.get('.el-table__body-wrapper td:not(.el-table-column--selection)')
    await cell.trigger('click')
    expect(wrapper.vm.selectedRow?.name).toBe('实际表格记录')
    expect(open).not.toHaveBeenCalled()
    await cell.trigger('dblclick')
    expect(open).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.$el.matches('.el-table')).toBe(true)
    expect(wrapper.vm.columns.map(column => column.type)).toEqual(['selection', 'default'])
    expect(wrapper.vm.columns[1].property).toBe('name')
    expect(typeof wrapper.vm.clearSelection).toBe('function')

    await wrapper.setProps({ data: [{ id: 1, name: '已刷新实际记录' }] })
    await flushPromises()
    expect(wrapper.vm.selectedRow?.name).toBe('已刷新实际记录')
    expect(wrapper.get('.el-table__body-wrapper tr.current-row').text()).toBe('已刷新实际记录')
    await wrapper.setProps({ data: [] })
    await flushPromises()
    expect(wrapper.vm.selectedRow).toBeNull()
    expect(wrapper.vm.store.states.currentRow.value).toBeNull()
  })

  test('real table controls preserve the selected row while normal clicks and explicit selection still notify once', async () => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const current = vi.fn()
    const clicked = vi.fn()
    const wrapper = mount(BusinessTable, {
      props: { data: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] },
      attrs: { onCurrentChange: current, onRowClick: clicked },
      slots: {
        default: () => [
          h(ElTableColumn, { prop: 'name', label: '名称' }, {
            default: ({ row: record }) => h('div', [
              h('span', { class: 'record-name' }, record.name),
              h('span', { class: 'el-tag' }, '状态'),
              h('input', { class: 'record-input' }),
              h('button', { class: 'explicit-selection', onClick: () => wrapper.vm.setCurrentRow(record) }, '选择')
            ])
          }),
          h(ElTableColumn, { label: '原行内操作', className: 'operation-column' }, {
            default: () => h('span', { class: 'plain-operation' }, '操作')
          })
        ],
        actions: ({ row: record }) => h('span', { class: 'selected-action' }, record.name)
      },
      global: { stubs: { ElTable } }
    })
    wrappers.push(wrapper)
    await flushPromises()
    const [first, second] = wrapper.findAll('.el-table__body-wrapper tbody tr')
    const [recordA, recordB] = wrapper.props('data')
    await first.get('.record-name').trigger('click')
    expect(current).toHaveBeenCalledExactlyOnceWith(recordA, null)

    for (const selector of ['.el-tag', '.record-input', '.plain-operation']) {
      await second.get(selector).trigger('click')
      expect(wrapper.vm.selectedRow).toBe(recordA)
      expect(wrapper.vm.store.states.currentRow.value).toBe(recordA)
      expect(wrapper.get('.selected-action').text()).toBe('A')
      expect(current).toHaveBeenCalledTimes(1)
    }
    expect(clicked).toHaveBeenCalledTimes(4)

    await second.get('.explicit-selection').trigger('click')
    expect(wrapper.vm.selectedRow).toBe(recordB)
    expect(current).toHaveBeenCalledTimes(2)
    expect(current).toHaveBeenLastCalledWith(recordB, recordA)

    await first.get('.record-name').trigger('click')
    expect(wrapper.vm.selectedRow).toBe(recordA)
    expect(current).toHaveBeenCalledTimes(3)
    expect(current).toHaveBeenLastCalledWith(recordA, recordB)

    wrapper.vm.tableRef.setCurrentRow(recordB)
    await nextTick()
    expect(wrapper.vm.selectedRow).toBe(recordB)
    expect(current).toHaveBeenCalledTimes(4)
    expect(current).toHaveBeenLastCalledWith(recordB, recordA)
  })

  test('real tree keyboard navigation skips collapsed descendants and follows expanded branches', async () => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const grandchild = { id: 3, name: '孙节点' }
    const child = { id: 2, name: '子节点', nodes: [grandchild] }
    const parent = { id: 1, name: '父节点', nodes: [child] }
    const nextRoot = { id: 4, name: '下一根节点' }
    const wrapper = mount(BusinessTable, {
      props: { data: [parent, nextRoot], rowKey: 'id' },
      attrs: { treeProps: { children: 'nodes' } },
      slots: { default: () => h(ElTableColumn, { prop: 'name', label: '名称' }) },
      global: { stubs: { ElTable } }
    })
    wrappers.push(wrapper)
    await flushPromises()
    const table = wrapper.get('.el-table')
    wrapper.vm.setCurrentRow(parent)
    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(nextRoot)
    await table.trigger('keydown', { key: 'ArrowUp' })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(parent)

    wrapper.vm.toggleRowExpansion(parent, true)
    await flushPromises()
    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(child)
    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(nextRoot)

    wrapper.vm.toggleRowExpansion(child, true)
    wrapper.vm.setCurrentRow(child)
    await flushPromises()
    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(grandchild)
    wrapper.vm.toggleRowExpansion(parent, false)
    wrapper.vm.setCurrentRow(parent)
    await flushPromises()
    await table.trigger('keydown', { key: 'ArrowDown' })
    expect(toRaw(wrapper.vm.selectedRow)).toBe(nextRoot)
  })
})
