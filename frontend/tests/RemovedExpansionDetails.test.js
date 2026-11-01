import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, reactive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import InventoryBatchApproval from '@/components/inventory/InventoryBatchApproval.vue'
import ProductionProcess from '@/views/production/ProductionProcess.vue'

const mocks = vi.hoisted(() => ({
  tasks: vi.fn(), updateProcess: vi.fn(), process: vi.fn(),
  getBySource: vi.fn(), get: vi.fn(), batchApprove: vi.fn(),
  message: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
  denied: new Set()
}))
const auth = reactive({
  user: { id: 9, username: 'finance', realName: '财务乙' },
  canViewInventoryApproval: true, canApproveInventoryApproval: true,
  hasPermission: permission => !mocks.denied.has(permission)
})
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/api', () => ({
  productionApi: {
    getProductionTasks: mocks.tasks, updateProductionProcess: mocks.updateProcess,
    getProductionProcess: mocks.process, getTaskManagers: async () => ({ data: [] })
  },
  baseDataApi: {}, commonApi: {}, inventoryApi: {},
  financeApi: { cost: { getSupplementReasons: async () => ({ data: [] }) } }
}))
vi.mock('@/api/finance', () => ({ financeApi: { inventoryPostings: mocks } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }))

const Slot = { template: '<div><slot /></div>' }
const Button = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\', $event)"><slot /></button>'
}
const Dialog = {
  props: ['modelValue', 'title'], emits: ['update:modelValue'],
  template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>'
}
const global = {
  components: { BusinessTable, AppDialog, ElTable, ElTableColumn },
  stubs: {
    ElTable, ElTableColumn, BusinessTable: false, AppDialog: false,
    ElDialog: Dialog, ElButton: Button, ElCard: Slot, ElRow: Slot, ElCol: Slot,
    PageHeader: true, FinanceQueryCard: true, EmptyState: true,
    ElTag: Slot, ElForm: Slot, ElFormItem: Slot, ElDescriptions: Slot, ElDescriptionsItem: Slot,
    ElAlert: { props: ['title'], template: '<aside>{{ title }}</aside>' },
    ElProgress: { props: ['percentage'], template: '<span role="progressbar" :aria-valuenow="percentage" />' },
    ElPagination: true, ElInput: true, ElInputNumber: true, ElSelect: true,
    ElOption: true, ElDatePicker: true, ElSlider: true, ElSwitch: true,
    ElRadioGroup: true, ElRadio: true, ElDivider: true
  },
  directives: {
    loading() {},
    permission: {
      mounted(element, binding) { element.hidden = mocks.denied.has(binding.value) },
      updated(element, binding) { element.hidden = mocks.denied.has(binding.value) }
    }
  }
}

const task = (status = 'material_issued', processStatus = 'pending') => ({
  id: 1, code: 'TASK-1', productId: 7, productName: '成品一', quantity: 10, status,
  processes: [{ id: 101, processName: '工序一', status: processStatus, progress: 0 }]
})
const posting = () => ({
  id: 201, postingNo: 'PST-201', sourceType: 'inbound', sourceId: 11, sourceNo: 'IN-11',
  financeStatus: 'pending', postingKind: 'movement', businessApprovedById: 2,
  businessApprovedBy: '业务甲', totalValue: '20.246912', movementDirection: 'in',
  transactionDate: '2026-10-27',
  lines: [{ materialCode: 'FROZEN-001', materialName: '已提交物料', materialSpecs: 'SPEC-A',
    locationName: '成品仓', batchNumber: 'LOT-9', unitName: '个', signedQuantity: 2,
    unitCost: '10.123456', totalValue: '20.246912' }]
})
const batchProps = { selectedRows: [{ id: 11, inboundNo: 'IN-11' }], sourceType: 'inbound', sourceNoKey: 'inboundNo' }
let wrapper
let tasks
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const dialog = title => wrapper.get(`[data-dialog="${title}"]`)
const click = async (scope, label) => {
  const action = button(scope, label)
  expect(action).toBeDefined()
  await action.trigger('click')
  await flushPromises()
}
const mountPage = async () => {
  wrapper = mount(ProductionProcess, { global })
  await flushPromises()
  await wrapper.get('.business-table .el-table__body tbody tr').trigger('dblclick')
  await flushPromises()
}
const mountBatch = async () => {
  wrapper = mount(InventoryBatchApproval, { props: batchProps, global })
  await click(wrapper, '批量财务审批')
  await click(dialog('批量财务审批确认'), '查看明细')
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.denied.clear()
  auth.user = { id: 9, username: 'finance', realName: '财务乙' }
  auth.canViewInventoryApproval = true
  auth.canApproveInventoryApproval = true
  tasks = [task()]
  mocks.tasks.mockImplementation(async () => ({ data: { list: structuredClone(tasks), total: tasks.length } }))
  mocks.updateProcess.mockImplementation(async (id, fields) => {
    const process = tasks[0].processes.find(row => row.id === id)
    Object.assign(process, fields)
    if (fields.status === 'in_progress') tasks[0].status = 'in_progress'
    return { data: {} }
  })
  mocks.process.mockResolvedValue({ data: { processSnapshot: { sopContent: '最新工序要求', instructionDocs: [] } } })
  mocks.getBySource.mockResolvedValue({ data: { movement: posting() } })
  mocks.get.mockResolvedValue({ data: posting() })
  mocks.batchApprove.mockResolvedValue({ data: { results: [{ id: 201, success: true }] } })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('production process details without expansion', () => {
  test('opens from a real table row and retains start, complete, update and instruction actions', async () => {
    await mountPage()
    expect(dialog('生产工序详情').text()).toContain('工序一')
    expect(wrapper.find('.el-table__expand-column').exists()).toBe(false)
    await click(dialog('生产工序详情'), '开始')
    expect(mocks.updateProcess).toHaveBeenLastCalledWith(101, expect.objectContaining({ status: 'in_progress', progress: 0 }))
    expect(wrapper.vm.currentProcessTask.status).toBe('in_progress')
    await click(dialog('生产工序详情'), '完成')
    expect(mocks.updateProcess).toHaveBeenLastCalledWith(101, expect.objectContaining({ status: 'completed', progress: 100 }))
    expect(dialog('生产工序详情').get('[role="progressbar"]').attributes('aria-valuenow')).toBe('100')
    await click(dialog('生产工序详情'), '更新')
    expect(wrapper.vm.formData).toMatchObject({ id: 101, processName: '工序一', taskStatus: 'in_progress', progress: 100 })
    wrapper.vm.modalVisible = false
    await flushPromises()
    await click(dialog('生产工序详情'), '查看指导书')
    expect(mocks.process).toHaveBeenCalledExactlyOnceWith(101)
    expect(dialog('工序一 - 作业指导书').text()).toContain('最新工序要求')
  })

  test.each(['material_issued', 'completed'])('preserves the task status condition for completing an in-progress process in %s', async status => {
    tasks = [task(status, 'in_progress')]
    await mountPage()
    expect(button(dialog('生产工序详情').get('.process-detail'), '完成')).toBeUndefined()
    expect(button(dialog('生产工序详情').get('.process-detail'), '开始')).toBeUndefined()
    expect(mocks.updateProcess).not.toHaveBeenCalled()
  })

  test('keeps permission guards and follows refreshed data before closing on page or user changes', async () => {
    mocks.denied.add('production:process:update')
    await mountPage()
    expect(button(dialog('生产工序详情'), '开始').element.hidden).toBe(true)
    expect(button(dialog('生产工序详情'), '更新').element.hidden).toBe(true)
    expect(button(dialog('生产工序详情'), '查看指导书').element.hidden).toBe(false)
    wrapper.vm.taskList = [{ ...task(), productName: '刷新后的成品', processes: [{ id: 101, processName: '刷新后的工序', progress: 50, status: 'in_progress' }] }]
    await flushPromises()
    expect(dialog('生产工序详情').text()).toContain('刷新后的工序')
    wrapper.vm.taskList = [{ ...task(), id: 2, code: 'TASK-2' }]
    await flushPromises()
    expect(wrapper.find('[data-dialog="生产工序详情"]').exists()).toBe(false)
    await wrapper.get('.business-table .el-table__body tbody tr').trigger('dblclick')
    await flushPromises()
    auth.user.id = 10
    await flushPromises()
    expect(wrapper.vm.processDetailsVisible).toBe(false)
    expect(wrapper.vm.currentProcessTask).toBeNull()
  })
})

describe('batch approval posting details without expansion', () => {
  test('opens frozen quantities and cost values in a real table and keeps approval explicit', async () => {
    await mountBatch()
    const detail = dialog('过账核对明细')
    expect(detail.text()).toContain('PST-201')
    for (const value of ['FROZEN-001', '已提交物料', 'SPEC-A', '成品仓', 'LOT-9', '10.123456', '20.25']) {
      expect(detail.text()).toContain(value)
    }
    expect(mocks.batchApprove).not.toHaveBeenCalled()
    expect(wrapper.find('.el-table__expand-column').exists()).toBe(false)
    expect(dialog('批量财务审批确认').text()).toContain('请查看明细核对数量和成本')
    await click(detail, '返回审批')
    expect(wrapper.vm.detailsVisible).toBe(false)
    await click(dialog('批量财务审批确认'), '确认通过 1 笔')
    expect(mocks.batchApprove).toHaveBeenCalledExactlyOnceWith({ ids: [201] })
  })

  test.each(['close', 'selection', 'disabled', 'user', 'permission'])('clears the detail when %s invalidates its context', async action => {
    await mountBatch()
    if (action === 'close') wrapper.vm.visible = false
    if (action === 'selection') await wrapper.setProps({ selectedRows: [{ id: 22, inboundNo: 'IN-22' }] })
    if (action === 'disabled') await wrapper.setProps({ disabled: true })
    if (action === 'user') auth.user.id = 10
    if (action === 'permission') auth.canViewInventoryApproval = false
    await flushPromises()
    expect(wrapper.find('[data-dialog="过账核对明细"]').exists()).toBe(false)
    expect(wrapper.vm.detailsVisible).toBe(false)
    expect(wrapper.vm.detailEntry).toBeNull()
    expect(mocks.batchApprove).not.toHaveBeenCalled()
  })

  test('closes both dialogs on KeepAlive deactivation and does not revive their old data', async () => {
    const active = ref(true)
    const Host = defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => active.value ? h(InventoryBatchApproval, batchProps) : h('p', '其他页面')
    }) })
    wrapper = mount(Host, { global })
    await click(wrapper, '批量财务审批')
    await click(dialog('批量财务审批确认'), '查看明细')
    const batch = wrapper.getComponent(InventoryBatchApproval)
    active.value = false
    await flushPromises()
    expect(batch.vm.visible).toBe(false)
    expect(batch.vm.detailsVisible).toBe(false)
    expect(batch.vm.entries).toEqual([])
    active.value = true
    await flushPromises()
    expect(wrapper.find('[data-dialog="过账核对明细"]').exists()).toBe(false)
    expect(wrapper.find('[data-dialog="批量财务审批确认"]').exists()).toBe(false)
    expect(mocks.batchApprove).not.toHaveBeenCalled()
  })
})
