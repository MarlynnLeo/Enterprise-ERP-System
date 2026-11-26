import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import DeliveryStats from '@/views/sales/DeliveryStats.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  list: vi.fn(), detail: vi.fn(), create: vi.fn(), confirm: vi.fn(),
  success: vi.fn(), warning: vi.fn(), error: vi.fn()
}))
vi.mock('@/api', () => ({ salesApi: {
  getDeliveryStats: mocks.list, getOrderDeliveryDetails: mocks.detail, createOutbound: mocks.create
} }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ permissionsLoaded: true, hasPermission: () => true }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const Table = defineComponent({
  props: ['data'], emits: ['row-click', 'row-dblclick', 'selection-change'],
  setup(props, { emit, slots, expose }) {
    expose({ setCurrentRow: vi.fn(), clearSelection: () => emit('selection-change', []) })
    return () => h('div', [
      ...(props.data || []).map(row => h('div', {
        'data-order-id': row.orderId,
        onClick: event => emit('row-click', row, {}, event),
        onDblclick: event => emit('row-dblclick', row, {}, event)
      }, row.orderNo)),
      slots.default?.()
    ])
  }
})
const Slot = { template: '<div><slot /></div>' }
const Button = {
  props: ['loading', 'disabled'], emits: ['click'],
  template: '<button :disabled="loading || disabled" @click="$emit(\'click\')"><slot /></button>'
}
const global = {
  components: { BusinessTable, AppDialog },
  directives: { loading() {} },
  stubs: {
    PageHeader: true, FinanceQueryCard: true, ElCard: Slot, ElTable: Table,
    ElTableColumn: true, ElButton: Button, ElIcon: true, ElProgress: true,
    ElTag: Slot, ElLink: Slot, ElPagination: true, ElDatePicker: true,
    ElAlert: Slot, ElForm: Slot, ElFormItem: Slot, ElSelect: true, ElOption: true,
    ElInput: true, ElDescriptions: Slot, ElDescriptionsItem: Slot,
    ElDialog: {
      props: ['modelValue', 'title'],
      template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>'
    }
  }
}
const rows = [
  { orderId: 101, orderNo: 'SO-101', materialId: 11, unshippedQuantity: 8, stockQuantity: 5 },
  { orderId: 102, orderNo: 'SO-102', materialId: 12, unshippedQuantity: 6, stockQuantity: 6, hasPendingOutbound: 1 },
  { orderId: 103, orderNo: 'SO-103', materialId: 13, unshippedQuantity: 2, stockQuantity: 0 }
]
const detailData = orderId => ({
  orderInfo: { ...rows.find(row => row.orderId === orderId), customerName: `客户${orderId}`, status: 'approved' },
  details: []
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper
const detail = () => wrapper.get('[data-dialog="发货明细"]')
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const open = async () => {
  wrapper = mount(DeliveryStats, { global })
  await flushPromises()
}

beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.list.mockImplementation(async () => ({ data: { list: structuredClone(rows), total: rows.length } }))
  mocks.detail.mockImplementation(async orderId => ({ data: detailData(orderId) }))
  mocks.create.mockResolvedValue({ data: { id: 9 } })
  mocks.confirm.mockResolvedValue('confirm')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('delivery details use main list navigation and actions', () => {
  test('opens by order ID, renders one navigation set and preserves shipping availability', async () => {
    await open()
    expect(typeof wrapper.getComponent(BusinessTable).props('rowKey')).toBe('function')
    await wrapper.get('.business-table [data-order-id="101"]').trigger('dblclick')
    await flushPromises()
    expect(mocks.detail).toHaveBeenCalledExactlyOnceWith(101)
    const dialog = wrapper.findAllComponents(AppDialog).find(item => item.props('title') === '发货明细')
    expect(dialog.props('detailSource')).toBeTruthy()
    expect(dialog.props('detailRecord').orderId).toBe(101)
    expect(detail().findAll('.app-dialog__navigation')).toHaveLength(1)
    expect(button(detail(), '上一条').element.disabled).toBe(true)
    expect(button(detail(), '下一条').element.disabled).toBe(false)
    expect(button(detail(), '发货')).toBeDefined()
    expect(button(detail(), '查看明细')).toBeUndefined()

    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(mocks.detail).toHaveBeenLastCalledWith(102)
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(102)
    expect(button(detail(), '发货')).toBeUndefined()
    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(103)
    expect(button(detail(), '发货')).toBeUndefined()
    expect(button(detail(), '下一条').element.disabled).toBe(true)
    await button(detail(), '上一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(102)
  })

  test('blocks repeat navigation and hides old actions while a detail request is pending', async () => {
    await open()
    await wrapper.vm.viewDeliveryDetails(101)
    await nextTick()
    const pending = deferred()
    mocks.detail.mockReturnValueOnce(pending.promise)
    await button(detail(), '下一条').trigger('click')
    expect(button(detail(), '上一条').element.disabled).toBe(true)
    expect(button(detail(), '下一条').element.disabled).toBe(true)
    expect(detail().find('.app-dialog__record-actions').exists()).toBe(false)
    button(detail(), '下一条').element.click()
    expect(mocks.detail.mock.calls).toEqual([[101], [102]])
    pending.resolve({ data: detailData(102) })
    await flushPromises()
    expect(button(detail(), '上一条').element.disabled).toBe(false)
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(102)
  })

  test.each(['resolve', 'reject'])('ignores an old %s after closing and immediately reopening another order', async settle => {
    await open()
    const pending = deferred()
    mocks.detail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.viewDeliveryDetails(101)
    wrapper.vm.detailDialogVisible = false
    expect(wrapper.vm.detailLoading).toBe(false)
    expect(wrapper.vm.orderDetails).toBeNull()
    expect(wrapper.vm.currentDeliveryRow).toBeNull()
    await wrapper.vm.viewDeliveryDetails(102)
    pending[settle](settle === 'resolve' ? { data: detailData(101) } : new Error('旧请求失败'))
    await request
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(102)
    expect(wrapper.vm.detailLoading).toBe(false)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('keeps the displayed order and retry navigation after a failed switch', async () => {
    await open()
    await wrapper.vm.viewDeliveryDetails(101)
    mocks.detail.mockRejectedValueOnce(new Error('详情失败'))
    await wrapper.vm.viewDeliveryDetails(102)
    await nextTick()
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(101)
    expect(wrapper.vm.currentDeliveryRow.orderId).toBe(101)
    expect(button(detail(), '下一条').element.disabled).toBe(false)
    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.orderDetails.orderInfo.orderId).toBe(102)
  })

  test('closes detail before shipping and keeps the shipping form free of record navigation', async () => {
    await open()
    await wrapper.vm.viewDeliveryDetails(101)
    await nextTick()
    await button(detail(), '发货').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-dialog="发货明细"]').exists()).toBe(false)
    const form = wrapper.get('[data-dialog="创建出库单"]')
    expect(form.find('.app-dialog__navigation').exists()).toBe(false)
    expect(form.find('.app-dialog__record-actions').exists()).toBe(false)
    await button(form, '确认生成出库单').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 101, items: [expect.objectContaining({ productId: 11, quantity: 5, sourceOrderId: 101 })]
    }))
    expect(wrapper.vm.shippingDialogVisible).toBe(false)
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })

  test('invalidates a pending detail when a cached page leaves', async () => {
    const visible = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => visible.value ? h(DeliveryStats) : null
    }) }), { global })
    await flushPromises()
    const vm = wrapper.getComponent(DeliveryStats).vm
    const pending = deferred()
    mocks.detail.mockReturnValueOnce(pending.promise)
    const request = vm.viewDeliveryDetails(101)
    visible.value = false
    await nextTick()
    expect(vm.detailLoading).toBe(false)
    pending.resolve({ data: detailData(101) })
    await request
    expect(vm.detailDialogVisible).toBe(false)
    expect(vm.orderDetails).toBeNull()
  })
})

describe('delivery material item selection', () => {
  const items = () => [
    { orderId: 101, orderItemId: 1001, orderNo: 'SO-101', materialId: 11, materialName: '物料甲', unshippedQuantity: 8, stockQuantity: 5 },
    { orderId: 101, orderItemId: 1002, orderNo: 'SO-101', materialId: 12, materialName: '物料乙', unshippedQuantity: 6, stockQuantity: 6 },
    { orderId: 103, orderItemId: 1003, orderNo: 'SO-103', materialId: 13, materialName: '物料丙', unshippedQuantity: 2, stockQuantity: 0 }
  ]
  const openNative = async () => {
    mocks.list.mockImplementation(async () => ({ data: { list: items(), total: 3 } }))
    wrapper = mount(DeliveryStats, { global: {
      ...global,
      components: { ...global.components, ElTable, ElTableColumn },
      stubs: { ...global.stubs, ElTable: false, ElTableColumn: false }
    } })
    await flushPromises()
    return wrapper.getComponent(BusinessTable)
  }
  const bodyRows = () => wrapper.findAll('.business-table .el-table__body-wrapper tbody tr')
  const bodyChecks = () => wrapper.findAll('.business-table .el-table__body-wrapper input[type="checkbox"]')

  test('selects same-order material items independently and ships every eligible item selected by the header', async () => {
    const table = await openNative()
    await bodyRows()[1].get('td:not(.el-table-column--selection)').trigger('click')
    expect(table.vm.selectedRow.orderItemId).toBe(1002)
    await bodyChecks()[0].setValue(true)
    expect(bodyChecks().map(check => check.element.checked)).toEqual([true, false, false])
    expect(table.vm.selectedRows.map(row => row.orderItemId)).toEqual([1001])
    expect(wrapper.vm.selectedRows.map(row => row.orderItemId)).toEqual([1001])
    expect(table.vm.selectedRow.orderItemId).toBe(1002)
    expect(bodyChecks()[2].attributes('disabled')).toBeDefined()

    await wrapper.get('.business-table .el-table__header-wrapper input[type="checkbox"]').setValue(true)
    await vi.waitFor(() => expect(table.vm.selectedRows.map(row => row.orderItemId)).toEqual([1001, 1002]))
    expect(wrapper.vm.selectedRows.map(row => row.orderItemId)).toEqual([1001, 1002])
    wrapper.vm.handleBatchShipping()
    await nextTick()
    await button(wrapper.get('[data-dialog="批量发货"]'), '确认生成出库单').trigger('click')
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      orderId: 101,
      items: [
        expect.objectContaining({ productId: 11, quantity: 5, sourceOrderId: 101 }),
        expect.objectContaining({ productId: 12, quantity: 6, sourceOrderId: 101 })
      ]
    }))
    expect(table.vm.getSelectionRows()).toEqual([])
    expect(table.vm.selectedRows).toEqual([])
    expect(wrapper.vm.selectedRows).toEqual([])
  })

  test('keeps the exact material item while opening details and navigating within the same order', async () => {
    const table = await openNative()
    await bodyRows()[1].get('td:not(.el-table-column--selection)').trigger('dblclick')
    await flushPromises()
    expect(mocks.detail).toHaveBeenCalledExactlyOnceWith(101)
    expect(wrapper.vm.currentDeliveryRow.orderItemId).toBe(1002)
    expect(table.vm.selectedRow.orderItemId).toBe(1002)
    await button(detail(), '上一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentDeliveryRow.orderItemId).toBe(1001)
    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentDeliveryRow.orderItemId).toBe(1002)
    await button(detail(), '发货').trigger('click')
    await nextTick()
    expect(wrapper.vm.shippingItems.map(row => row.materialId)).toEqual([12])
  })
})
