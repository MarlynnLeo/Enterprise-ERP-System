import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ProductionTask from '@/views/production/ProductionTask.vue'
import ProductionReport from '@/views/production/ProductionReport.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  getTasks: vi.fn(), getReportDetail: vi.fn(), getTaskProcesses: vi.fn(),
  deleteTask: vi.fn(), deleteReport: vi.fn(), confirm: vi.fn(), error: vi.fn(),
  getProductBom: vi.fn(), calculateMaterials: vi.fn(), createOutbound: vi.fn(),
  updateTaskStatus: vi.fn(), info: vi.fn(),
  denied: new Set()
}))
vi.mock('@/api', () => ({
  productionApi: {
    getProductionPlans: async () => ({ data: [] }),
    getProductionTasks: mocks.getTasks,
    deleteProductionTask: mocks.deleteTask,
    getProductBom: mocks.getProductBom,
    calculateMaterials: mocks.calculateMaterials,
    updateProductionTaskStatus: mocks.updateTaskStatus
  },
  baseDataApi: {}, financeApi: {}, inventoryApi: { createOutbound: mocks.createOutbound }
}))
vi.mock('@/api/production', () => ({ productionApi: {
  getProductionTasks: async () => ({ data: [] }),
  getProductionReportSummary: async () => ({ data: [] }),
  getProductionReportStatistics: async () => ({ data: {} }),
  getProductionReportDetail: mocks.getReportDetail,
  getTaskProcesses: mocks.getTaskProcesses,
  deleteProductionReport: mocks.deleteReport
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  user: { realName: '测试生产员' }, hasPermission: permission => !mocks.denied.has(permission)
}) }))
vi.mock('@/composables/useProductProcessSelection', () => ({ useProductProcessSelection: () => ({
  processTemplateList: ref([]), processTemplateLoading: ref(false),
  fetchProductProcessTemplates: vi.fn(), selectProcessTemplate: vi.fn()
}) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [] }))
vi.mock('@/composables/useFormKeyboardNav', () => ({ useFormKeyboardNav: () => ({}) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: mocks.error, warning: vi.fn(), info: mocks.info } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('@/services/printService', () => ({ default: {} }))

const TableStub = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', { class: 'test-table' }, (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, { property: 'id' }, event),
    onDblclick: event => emit('row-dblclick', row, { property: 'id' }, event)
  }, row.code || row.taskCode || String(row.id))))
})
const ButtonStub = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>'
}
const SlotStub = { template: '<div><slot/></div>' }
const task = (id, status = 'pending') => ({ id, code: `TASK-${id}`, productName: `产品${id}`, status,
  startDate: '2026-10-25T08:30:00', expectedEndDate: '2026-10-26T10:00:00', quantity: 10 })
const report = id => ({ id, taskId: id + 100, processId: id + 200, taskCode: `TASK-${id}`,
  productName: `报工产品${id}`, processName: `工序${id}`, reportTime: '2026-10-25T08:30:00',
  completedQuantity: 10, qualifiedQuantity: 10, reportQuantity: 10, workHours: 2 })

let wrapper
beforeEach(() => {
  mocks.denied.clear()
  mocks.getTasks.mockReset().mockResolvedValue({ data: { items: [task(1), task(2, 'completed')], total: 2 } })
  mocks.getReportDetail.mockReset().mockResolvedValue({ data: { list: [report(1), report(2)], total: 2 } })
  mocks.getTaskProcesses.mockReset().mockResolvedValue({ data: [] })
  mocks.confirm.mockResolvedValue(true)
  mocks.deleteTask.mockResolvedValue({})
  mocks.deleteReport.mockResolvedValue({})
  mocks.error.mockClear()
  mocks.info.mockClear()
  mocks.getProductBom.mockReset().mockResolvedValue({ data: { id: 7 } })
  mocks.calculateMaterials.mockReset().mockResolvedValue({ data: [{ materialId: 3, requiredQuantity: 20, unitId: 1 }] })
  mocks.createOutbound.mockReset().mockResolvedValue({ data: { id: 8, outboundNo: 'OUT-8' } })
  mocks.updateTaskStatus.mockReset().mockResolvedValue({})
})
afterEach(() => wrapper?.unmount())

const mountPage = async (Page, name) => {
  const source = readFileSync(resolve(process.cwd(), `src/views/production/${name}.vue`), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
    match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
  ]))
  wrapper = mount(Page, { global: {
    components: { BusinessTable, AppDialog },
    stubs: {
      ...stubs, AppDialog: false, BusinessTable: false,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      ElButton: ButtonStub, ElTable: TableStub, ElCard: SlotStub,
      ElRow: SlotStub, ElCol: SlotStub, ElTabs: SlotStub, ElTabPane: SlotStub,
      ElDescriptions: SlotStub, ElDescriptionsItem: SlotStub, ElForm: SlotStub, ElFormItem: SlotStub
    },
    directives: { loading() {}, permission(element, binding) {
      const values = Array.isArray(binding.value) ? binding.value : [binding.value]
      if (values.every(value => mocks.denied.has(value))) element.style.display = 'none'
    } }
  } })
  await flushPromises()
}
const detail = title => wrapper.get(`[data-dialog="${title}"]`)
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)

describe('production list detail dialogs', () => {
  test('material issue locks one task and date across delayed calculation and repeated submit', async () => {
    let resolveBom
    mocks.getProductBom.mockImplementationOnce(() => new Promise(resolve => { resolveBom = resolve }))
    await mountPage(ProductionTask, 'ProductionTask')
    wrapper.vm.showMaterialIssueDialog({ ...task(1), productId: 5 })
    wrapper.vm.materialIssueForm.issueDate = '2026-10-25'
    const request = wrapper.vm.handleMaterialIssue()
    await flushPromises()
    const issueDialog = wrapper.findAllComponents(AppDialog).find(item => item.props('title') === '生产任务发料')
    expect(issueDialog.props()).toMatchObject({ closeOnClickModal: false, closeOnPressEscape: false, showClose: false })
    expect(button(detail('生产任务发料'), '取消').element.disabled).toBe(true)
    wrapper.vm.showMaterialIssueDialog({ ...task(2), productId: 6 })
    wrapper.vm.materialIssueForm.issueDate = '2026-10-26'
    await wrapper.vm.handleMaterialIssue()
    expect(mocks.getProductBom).toHaveBeenCalledTimes(1)
    resolveBom({ data: { id: 7 } })
    await request
    expect(mocks.createOutbound).toHaveBeenCalledTimes(1)
    expect(mocks.createOutbound.mock.calls[0][0]).toMatchObject({ productionTaskId: 1, outboundDate: '2026-10-25' })
    expect(wrapper.vm.materialIssueLoading).toBe(false)
  })

  test('material issue shows the real retry failure after excess approval and permits retry', async () => {
    const excess = { response: { data: { errorCode: 'EXCESS_ISSUE', details: [] } } }
    mocks.createOutbound.mockRejectedValueOnce(excess).mockRejectedValueOnce(new Error('仓库服务暂不可用'))
    await mountPage(ProductionTask, 'ProductionTask')
    wrapper.vm.showMaterialIssueDialog({ ...task(1), productId: 5 })
    await flushPromises()
    await button(detail('生产任务发料'), '确认发料').trigger('click')
    await flushPromises()
    expect(mocks.createOutbound).toHaveBeenCalledTimes(2)
    expect(mocks.createOutbound.mock.calls[1][0]).toMatchObject({ allowExcess: true, issueReason: '生产任务 TASK-1 超额领料（已确认）' })
    expect(mocks.info).not.toHaveBeenCalledWith('已取消超额领料')
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('仓库服务暂不可用'))
    expect(wrapper.vm.materialIssueDialogVisible).toBe(true)
    expect(wrapper.vm.materialIssueLoading).toBe(false)
  })

  test('material issue stops on cancelled excess approval and never retries silently', async () => {
    mocks.createOutbound.mockRejectedValueOnce({ response: { data: { errorCode: 'EXCESS_ISSUE' } } })
    mocks.confirm.mockRejectedValueOnce('cancel')
    await mountPage(ProductionTask, 'ProductionTask')
    wrapper.vm.showMaterialIssueDialog({ ...task(1), productId: 5 })
    await wrapper.vm.handleMaterialIssue()
    expect(mocks.createOutbound).toHaveBeenCalledTimes(1)
    expect(mocks.info).toHaveBeenCalledWith('已取消超额领料')
    expect(mocks.error).not.toHaveBeenCalled()
    expect(wrapper.vm.materialIssueDialogVisible).toBe(true)
  })

  test('task detail has one navigation set and uses current row status and raw dates for its actions', async () => {
    await mountPage(ProductionTask, 'ProductionTask')
    await wrapper.get('[data-row-id="1"]').trigger('dblclick')
    const dialog = () => detail('任务详情')
    expect(dialog().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '下一条').element.disabled).toBe(false)
    expect(button(dialog(), '编辑')).toBeDefined()
    expect(button(dialog(), '发料')).toBeDefined()
    await button(dialog(), '编辑').trigger('click')
    await flushPromises()
    expect(wrapper.vm.formData).toMatchObject({ id: 1, startDate: '2026-10-25 08:30' })
    wrapper.vm.modalVisible = false
    await flushPromises()
    wrapper.vm.taskList = wrapper.vm.taskList.map(item => item.id === 1 ? { ...item, remarks: '更新后的备注' } : item)
    await flushPromises()
    expect(dialog().text()).toContain('更新后的备注')
    await button(dialog(), '下一条').trigger('click')
    expect(dialog().text()).toContain('TASK-2')
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeUndefined()
    expect(button(dialog(), '发料')).toBeUndefined()
    await button(dialog(), '上一条').trigger('click')
    expect(dialog().text()).toContain('TASK-1')
  })

  test('task detail blocks navigation and record actions while its list reloads', async () => {
    await mountPage(ProductionTask, 'ProductionTask')
    await wrapper.get('[data-row-id="1"]').trigger('dblclick')
    wrapper.vm.loading = true
    await flushPromises()
    const dialog = detail('任务详情')
    expect(button(dialog, '下一条').element.disabled).toBe(true)
    expect(button(dialog, '编辑')).toBeUndefined()
    wrapper.vm.viewNextTask()
    expect(wrapper.vm.taskDetail.id).toBe(1)
  })

  test('report detail follows its list and editing retains camelCase task and process IDs', async () => {
    await mountPage(ProductionReport, 'ProductionReport')
    await wrapper.vm.handleCurrentChange(1)
    await flushPromises()
    await wrapper.get('.business-journal [data-row-id="1"]').trigger('dblclick')
    const dialog = () => detail('报工详情')
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeDefined()
    await button(dialog(), '编辑').trigger('click')
    await flushPromises()
    expect(mocks.getTaskProcesses).toHaveBeenCalledExactlyOnceWith(101)
    expect(wrapper.vm.formData).toMatchObject({ id: 1, taskId: 101, processId: 201 })
    wrapper.vm.reportModalVisible = false
    await flushPromises()
    await button(dialog(), '下一条').trigger('click')
    expect(dialog().text()).toContain('TASK-2')
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(dialog().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    wrapper.vm.loading = true
    await flushPromises()
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeUndefined()
  })

  test('report detail respects the list action permissions and closes after deleting its current record', async () => {
    mocks.denied.add('production:reports:update')
    await mountPage(ProductionReport, 'ProductionReport')
    await wrapper.vm.handleCurrentChange(1)
    await flushPromises()
    await wrapper.get('.business-journal [data-row-id="1"]').trigger('dblclick')
    expect(button(detail('报工详情'), '编辑')).toBeUndefined()
    await button(detail('报工详情'), '删除').trigger('click')
    await flushPromises()
    expect(mocks.deleteReport).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.find('[data-dialog="报工详情"]').exists()).toBe(false)
  })
})
