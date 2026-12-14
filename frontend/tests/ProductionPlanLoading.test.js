import './helpers/registerBusinessTable'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import ProductionPlan from '@/views/production/ProductionPlan.vue'
import AppDialog from '@/components/ui/AppDialog.vue'

const { createPlan, validatePlanForm, getPlans, getPlan, getPlanMaterials, getPlansMaterialSummary, calculateMaterials, getRequisitionStatus, getBoms, deletePlan, updatePlan, updatePlanStatus, getMaterial, createRequisition, createTask, routeState, messageError } = vi.hoisted(() => ({
  createPlan: vi.fn(), validatePlanForm: vi.fn(), getPlans: vi.fn(), getPlan: vi.fn(), getPlanMaterials: vi.fn(), getPlansMaterialSummary: vi.fn(), calculateMaterials: vi.fn(),
  getRequisitionStatus: vi.fn(), getBoms: vi.fn(), deletePlan: vi.fn(), updatePlan: vi.fn(), updatePlanStatus: vi.fn(), getMaterial: vi.fn(), createRequisition: vi.fn(), createTask: vi.fn(), routeState: { route: null }, messageError: vi.fn()
}))
vi.mock('@/api', () => ({
  productionApi: { createProductionPlan: createPlan, getProductionPlans: getPlans, getProductionPlan: getPlan, getPlanMaterials, getPlansMaterialSummary, calculateMaterialsByBom: calculateMaterials, deleteProductionPlan: deletePlan, updateProductionPlan: updatePlan, updateProductionPlanStatus: updatePlanStatus, createProductionTask: createTask },
  baseDataApi: { getMaterials: async () => ({ data: [] }), getMaterial },
  purchaseApi: { getProductionPlanRequisitionStatus: getRequisitionStatus, createRequisition }, systemApi: {}
}))
vi.mock('@/api/bom', () => ({ bomApi: { getBoms } }))
vi.mock('vue-router', () => ({ useRoute: () => routeState.route }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [] }))
vi.mock('@/utils/commonHelpers', () => ({ debounce: (callback) => callback }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: messageError, success: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('element-plus/es/components/message/style/css', () => ({}))

const TableStub = defineComponent({
  name: 'ElTable',
  props: ['data'],
  emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', { class: 'plan-rows' }, props.data.map((row) => h('div', {
    class: 'plan-row', 'data-id': row.id,
    onClick: event => emit('row-click', row, {}, event),
    onDblclick: event => emit('row-dblclick', row, {}, event)
  }, row.code)))
})
const PaginationStub = defineComponent({
  props: ['pageSize', 'total', 'currentPage'],
  emits: ['size-change'],
  setup: (props, { emit }) => () => h('button', {
    class: 'select-page-size',
    'data-size': props.pageSize,
    'data-total': props.total,
    onClick: () => emit('size-change', 100)
  }, '100条/页')
})
const SlotStub = { template: '<div><slot /></div>' }
const loadingDirective = (element, binding) => { element.dataset.loading = String(binding.value) }
const response = (code, total) => ({ data: { list: [{ id: code, code }], total } })
const plan = id => ({ id: Number(id), code: `PLAN-${id}`, productName: `产品${id}`, productId: 11,
  status: 'completed', quantity: 10, materials: [{ materialId: Number(id) * 10, code: `MAT-${id}`, requiredQuantity: 1, stockQuantity: 1 }] })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

let wrapper
let pending
beforeEach(() => {
  pending = []
  createPlan.mockReset().mockResolvedValue({ data: { id: 99 } })
  validatePlanForm.mockReset().mockResolvedValue(true)
  getPlans.mockReset()
  getPlan.mockReset().mockImplementation(id => Promise.resolve({ data: plan(id) }))
  getPlanMaterials.mockReset().mockResolvedValue({ data: [] })
  getPlansMaterialSummary.mockReset().mockResolvedValue({ data: { summary: {}, plans: [], skippedPlans: [], materials: [] } })
  getRequisitionStatus.mockReset().mockResolvedValue({ data: {} })
  getBoms.mockReset().mockResolvedValue({ data: [] })
  deletePlan.mockReset().mockResolvedValue({ data: {} })
  updatePlan.mockReset().mockResolvedValue({ data: {} })
  updatePlanStatus.mockReset().mockResolvedValue({ data: {} })
  getMaterial.mockReset().mockResolvedValue({ data: { minStock: 0 } })
  createRequisition.mockReset().mockResolvedValue({ data: { id: 42, requisition_number: 'REQ-42' } })
  createTask.mockReset().mockResolvedValue({ data: { id: 51, code: 'TASK-51' } })
  calculateMaterials.mockReset().mockResolvedValue({ data: { materials: [] } })
  routeState.route = reactive({ query: {} })
  messageError.mockClear()
  getPlans.mockImplementation(() => new Promise((resolve, reject) => pending.push({ resolve, reject })))
})
afterEach(() => wrapper?.unmount())

const mountPage = async (stubs = {}) => {
  wrapper = mount(ProductionPlan, {
    global: {
      stubs: {
        PageHeader: true, FinanceQueryCard: true, AppDialog: true, EmptyState: true,
        ElTable: TableStub, ElTableColumn: true, ElPagination: PaginationStub,
        ElRow: SlotStub, ElCol: SlotStub, ElCard: SlotStub,
        ElButton: true, ElIcon: true, ElTag: true, ElTooltip: true,
        ElInput: true, ElInputNumber: true, ElSelect: true, ElOption: true,
        ElDatePicker: true, ElForm: true, ElFormItem: true, ElPopconfirm: true,
        ElAlert: true, ElDivider: true, ElRadio: true, ElRadioGroup: true,
        ElDescriptions: true, ElDescriptionsItem: true,
        ...stubs
      },
      directives: { loading: loadingDirective, permission: () => {} }
    }
  })
  await flushPromises()
}
const openPage = async () => {
  await mountPage()
  expect(getPlans).toHaveBeenCalledWith(expect.objectContaining({ pageSize: 25 }))
  await wrapper.get('.select-page-size').trigger('click')
  expect(getPlans).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 100 }))
}

describe('production plan loading interactions', () => {
  test('accepts pagination during loading and ignores an older response that finishes last', async () => {
    await openPage()
    pending[1].resolve(response('LATEST', 123))
    await flushPromises()
    expect(wrapper.get('.plan-rows').text()).toBe('LATEST')
    expect(wrapper.get('.select-page-size').attributes('data-total')).toBe('123')
    pending[0].resolve(response('STALE', 10))
    await flushPromises()
    expect(wrapper.get('.plan-rows').text()).toBe('LATEST')
    expect(wrapper.get('.select-page-size').attributes('data-total')).toBe('123')
    expect(wrapper.get('.business-journal').attributes('data-loading')).toBe('false')
  })

  test('a stale failure neither interrupts the latest loading state nor shows a false error', async () => {
    await openPage()
    pending[0].reject(new Error('Old request failed'))
    await flushPromises()
    expect(messageError).not.toHaveBeenCalled()
    expect(wrapper.get('.business-journal').attributes('data-loading')).toBe('true')
    pending[1].resolve(response('LATEST', 123))
    await flushPromises()
    expect(wrapper.get('.plan-rows').text()).toBe('LATEST')
    expect(wrapper.get('.business-journal').attributes('data-loading')).toBe('false')
  })
})

const openDetailPage = async (rows = [plan(1), plan(2), plan(3)], tableStubs = {}) => {
  await mountPage({
    AppDialog,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot name="header"/><slot/><slot name="footer"/></section>' },
    ElButton: { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' },
    ElDescriptions: SlotStub, ElDescriptionsItem: SlotStub, ElTag: SlotStub,
    ElPopconfirm: { emits: ['confirm'], template: '<div class="record-confirm"><slot name="reference"/><button class="confirm-record" @click="$emit(\'confirm\')">确认操作</button></div>' },
    ...tableStubs
  })
  pending[0].resolve({ data: { list: rows, total: rows.length } })
  await flushPromises()
}
const detail = () => wrapper.get('[data-dialog^="生产计划详情"]')
const detailButton = label => detail().findAll('button').find(button => button.text().trim() === label)

describe('production plan save integrity', () => {
  const openForm = async () => {
    await openDetailPage([], {
      ElForm: { props: ['disabled'], methods: { validate: () => validatePlanForm() }, template: '<form><slot/></form>' },
      ElFormItem: SlotStub
    })
    getPlans.mockResolvedValue({ data: { list: [], total: 0 } })
    wrapper.vm.modalTitle = '新建生产计划'
    wrapper.vm.formData = { code: '', name: '测试生产计划', productId: 11, bomId: 9, quantity: '2.5',
      startDate: '2026-10-31', endDate: '2026-11-02', deliveryDate: '2026-11-05' }
    wrapper.vm.modalVisible = true
    await flushPromises()
    return wrapper.vm
  }

  test('validates once, locks cancellation during saving, and permits a blank automatic code', async () => {
    const vm = await openForm()
    const validation = deferred()
    validatePlanForm.mockReturnValueOnce(validation.promise)
    const saving = vm.handleModalOk()
    await vm.handleModalOk()
    vm.handleModalCancel()
    expect(vm.modalVisible).toBe(true)
    expect(vm.planSaving).toBe(true)
    expect(validatePlanForm).toHaveBeenCalledTimes(1)
    validation.resolve(true)
    await saving
    expect(createPlan).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: '测试生产计划', quantity: 2.5 }))
    expect(createPlan.mock.calls[0][0]).not.toHaveProperty('code')
    expect(vm.rules.code).toBeUndefined()
    expect(vm.planSaving).toBe(false)
    expect(vm.modalLoading).toBe(false)
  })

  test.each(['', null, 0, -1, Infinity, 'bad'])('rejects invalid plan quantity %s without writing', async quantity => {
    const vm = await openForm()
    vm.formData.quantity = quantity
    await vm.handleModalOk()
    expect(createPlan).not.toHaveBeenCalled()
    expect(vm.modalVisible).toBe(true)
    expect(vm.modalLoading).toBe(false)
  })

  test.each([
    { startDate: 'invalid' }, { startDate: '2026-02-31' }, { endDate: '2026-10-20' },
    { deliveryDate: null }, { name: '   ' }
  ])('rejects invalid required input or date order %j', async fields => {
    const vm = await openForm()
    Object.assign(vm.formData, fields)
    await vm.handleModalOk()
    expect(createPlan).not.toHaveBeenCalled()
    expect(vm.modalVisible).toBe(true)
  })

  test('a rejected form validation stays inline and a failed save retains the original inputs', async () => {
    const vm = await openForm()
    validatePlanForm.mockRejectedValueOnce({ name: [{ message: '请输入计划名称' }] })
    await vm.handleModalOk()
    expect(createPlan).not.toHaveBeenCalled()
    expect(messageError).not.toHaveBeenCalled()
    createPlan.mockRejectedValueOnce(new Error('offline'))
    await vm.handleModalOk()
    expect(vm.modalVisible).toBe(true)
    expect(vm.formData).toMatchObject({ name: '测试生产计划', quantity: '2.5', deliveryDate: '2026-11-05' })
    expect(vm.modalLoading).toBe(false)
  })

  test.each(['resolve', 'reject'])('late save %s cannot close or overwrite a different form session', async settle => {
    const vm = await openForm()
    const request = deferred()
    createPlan.mockReturnValueOnce(request.promise)
    const saving = vm.handleModalOk()
    await flushPromises()
    vm.modalVisible = false
    vm.formData = { code: 'NEW', name: '另一个计划', productId: 2, quantity: 8 }
    vm.modalVisible = true
    vm.modalLoading = true
    request[settle](settle === 'resolve' ? { data: { id: 99 } } : new Error('old failure'))
    await saving
    expect(vm.modalVisible).toBe(true)
    expect(vm.modalLoading).toBe(true)
    expect(vm.formData.name).toBe('另一个计划')
    expect(messageError).not.toHaveBeenCalled()
  })

  test('quantity input keeps decimals and negative text intact for validation', async () => {
    const vm = await openForm()
    vm.handleQuantityInput('1.25')
    expect(vm.formData.quantity).toBe('1.25')
    vm.handleQuantityInput('-5')
    expect(vm.formData.quantity).toBe('-5')
    await vm.handleModalOk()
    expect(createPlan).not.toHaveBeenCalled()
  })
})

describe('production plan detail navigation', () => {
  test('completed plan details retain the list stock status when omitted by the detail API and use a returned status on navigation', async () => {
    const rows = [plan(1), plan(2)].map(row => ({ ...row, materialStockStatus: 'shortage' }))
    getPlan.mockImplementation(async id => ({ data: {
      ...plan(id), ...(Number(id) === 2 ? { materialStockStatus: 'sufficient' } : {})
    } }))
    await openDetailPage(rows, {
      ElDescriptionsItem: { props: ['label'], template: '<div :data-field="label"><slot/></div>' }
    })
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(wrapper.vm.currentPlan.status).toBe('completed')
    expect(detail().get('[data-field="库存状态"]').text()).toBe('缺料')
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentPlan.id).toBe(2)
    expect(detail().get('[data-field="库存状态"]').text()).toBe('充足')
  })

  test('first opening waits for detail, material analysis and requisition status before showing the dialog', async () => {
    const header = deferred()
    const materials = deferred()
    const requisitions = deferred()
    getPlan.mockReturnValueOnce(header.promise)
    getPlanMaterials.mockReturnValueOnce(materials.promise)
    getRequisitionStatus.mockReturnValueOnce(requisitions.promise)
    await openDetailPage()

    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    expect(wrapper.get('.production-plan-container').attributes('data-loading')).toBe('true')
    header.resolve({ data: { ...plan(1), status: 'in_progress' } })
    await flushPromises()
    expect(getPlanMaterials).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)

    materials.resolve({ data: plan(1).materials })
    await flushPromises()
    expect(getRequisitionStatus).toHaveBeenCalledExactlyOnceWith({ planId: 1, materialIds: '10' })
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    requisitions.resolve({ data: { 10: { requested: true } } })
    await flushPromises()

    expect(detail().text()).toContain('PLAN-1')
    expect(wrapper.vm.currentPlan.materials).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'MAT-1' })]))
    expect(wrapper.vm.purchaseRequestStatus).toEqual({ 10: { requested: true } })
    expect(wrapper.get('.production-plan-container').attributes('data-loading')).toBe('false')
  })

  test('real dialog buttons load adjacent records once and disable boundaries and loading', async () => {
    await openDetailPage()
    await wrapper.get('.business-journal [data-id="1"]').trigger('click')
    expect(getPlan).not.toHaveBeenCalled()
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(getPlan).toHaveBeenCalledExactlyOnceWith(1)
    expect(detailButton('上一条').element.disabled).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(false)
    expect(detail().attributes('data-dialog')).toContain('第 1 / 3 条')
    const firstDialog = detail().element

    const second = deferred()
    getPlan.mockReturnValueOnce(second.promise)
    await detailButton('下一条').trigger('click')
    expect(getPlan.mock.calls).toEqual([[1], [2]])
    expect(detailButton('上一条').element.disabled).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(true)
    expect(detail().element).toBe(firstDialog)
    expect(detail().text()).toContain('PLAN-1')
    expect(detail().text()).not.toContain('PLAN-2')
    expect(detail().attributes('data-dialog')).toContain('第 1 / 3 条')
    detailButton('下一条').element.click()
    expect(getPlan).toHaveBeenCalledTimes(2)
    second.resolve({ data: plan(2) })
    await flushPromises()
    expect(detail().element).toBe(firstDialog)
    expect(detail().text()).toContain('PLAN-2')
    expect(detail().attributes('data-dialog')).toContain('第 2 / 3 条')
    expect(detailButton('上一条').element.disabled).toBe(false)
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(getPlan).toHaveBeenLastCalledWith(3)
    expect(detailButton('下一条').element.disabled).toBe(true)
    await detailButton('上一条').trigger('click')
    await flushPromises()
    expect(getPlan).toHaveBeenLastCalledWith(2)
    expect(getRequisitionStatus).toHaveBeenLastCalledWith({ planId: 2, materialIds: '20' })
  })

  test('switching retains the current content and procurement state until every new request completes', async () => {
    getRequisitionStatus.mockResolvedValueOnce({ data: { 10: { requested: true } } })
    await openDetailPage()
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    const firstDialog = detail().element
    const materials = deferred()
    const requisitions = deferred()
    getPlan.mockResolvedValueOnce({ data: { ...plan(2), status: 'in_progress' } })
    getPlanMaterials.mockReturnValueOnce(materials.promise)
    getRequisitionStatus.mockReturnValueOnce(requisitions.promise)

    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(detail().element).toBe(firstDialog)
    expect(detail().text()).toContain('PLAN-1')
    expect(detail().attributes('data-dialog')).toContain('第 1 / 3 条')
    expect(wrapper.vm.purchaseRequestStatus).toEqual({ 10: { requested: true } })
    expect(detailButton('下一条').element.disabled).toBe(true)
    materials.resolve({ data: plan(2).materials })
    await flushPromises()
    expect(detail().element).toBe(firstDialog)
    expect(detail().text()).toContain('PLAN-1')
    expect(wrapper.vm.purchaseRequestStatus).toEqual({ 10: { requested: true } })

    requisitions.resolve({ data: { 20: { requested: true } } })
    await flushPromises()
    expect(detail().element).toBe(firstDialog)
    expect(detail().text()).toContain('PLAN-2')
    expect(detail().text()).not.toContain('PLAN-1')
    expect(detail().attributes('data-dialog')).toContain('第 2 / 3 条')
    expect(wrapper.vm.purchaseRequestStatus).toEqual({ 20: { requested: true } })
    expect(detailButton('下一条').element.disabled).toBe(false)
  })

  test('failed initial loading leaves the dialog closed and allows retrying', async () => {
    getPlan.mockRejectedValueOnce(new Error('详情加载失败'))
    await openDetailPage()
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    expect(wrapper.vm.currentPlan).toBeNull()
    expect(wrapper.get('.production-plan-container').attributes('data-loading')).toBe('false')
    expect(messageError).toHaveBeenCalledExactlyOnceWith('获取计划详情失败')

    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(detail().text()).toContain('PLAN-1')
  })

  test('failed navigation keeps the previous record, title and procurement state for retrying', async () => {
    getRequisitionStatus.mockResolvedValueOnce({ data: { 10: { requested: true } } })
    await openDetailPage()
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    const firstDialog = detail().element
    getPlan.mockRejectedValueOnce(new Error('下一条加载失败'))
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(detail().element).toBe(firstDialog)
    expect(detail().text()).toContain('PLAN-1')
    expect(detail().attributes('data-dialog')).toContain('第 1 / 3 条')
    expect(wrapper.vm.purchaseRequestStatus).toEqual({ 10: { requested: true } })
    expect(detailButton('上一条').element.disabled).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(false)
    expect(messageError).toHaveBeenCalledExactlyOnceWith('获取计划详情失败')

    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(getPlan.mock.calls).toEqual([[1], [2], [2]])
    expect(detail().text()).toContain('PLAN-2')
  })

  test.each(['id', 'planId'])('%s route opens off-page detail and a late header cannot replace the newer route', async parameter => {
    const older = deferred()
    routeState.route.query = { [parameter]: '900' }
    getPlan.mockReturnValueOnce(older.promise)
    await openDetailPage()
    expect(getPlan).toHaveBeenCalledExactlyOnceWith('900')
    routeState.route.query[parameter] = '901'
    await flushPromises()
    expect(detail().text()).toContain('PLAN-901')
    older.resolve({ data: plan(900) })
    await flushPromises()
    expect(detail().text()).toContain('PLAN-901')
    expect(detail().text()).not.toContain('PLAN-900')
    expect(getRequisitionStatus.mock.calls).toEqual([[{ planId: '901', materialIds: '9010' }]])
    expect(detailButton('上一条').element.disabled).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(true)
  })

  test('late material and requisition responses cannot mix plans after a route change', async () => {
    const materials = deferred()
    const status = deferred()
    getPlan.mockImplementation(id => Promise.resolve({ data: { ...plan(id), status: 'in_progress' } }))
    getPlanMaterials.mockReturnValueOnce(materials.promise).mockResolvedValue({ data: plan(2).materials })
    getRequisitionStatus.mockImplementation(({ planId }) => Number(planId) === 2 ? status.promise : Promise.resolve({ data: {} }))
    routeState.route.query.id = '1'
    await openDetailPage()
    expect(getPlanMaterials).toHaveBeenCalledExactlyOnceWith('1')
    routeState.route.query.id = '2'
    await flushPromises()
    materials.resolve({ data: [{ materialId: 999, code: 'STALE-MATERIAL' }] })
    await flushPromises()
    expect(getRequisitionStatus.mock.calls).toEqual([[{ planId: '2', materialIds: '20' }]])
    routeState.route.query.id = '3'
    await flushPromises()
    status.resolve({ data: { 20: { id: 'STALE-REQUEST' } } })
    await flushPromises()
    expect(detail().text()).toContain('PLAN-3')
    expect(detail().text()).not.toContain('PLAN-2')
    expect(wrapper.vm.purchaseRequestStatus).toEqual({})
  })

  test('closing discards a pending detail response and its follow-up requests', async () => {
    await openDetailPage()
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    const pendingDetail = deferred()
    getPlan.mockReturnValueOnce(pendingDetail.promise)
    await detailButton('下一条').trigger('click')
    await detailButton('关闭').trigger('click')
    pendingDetail.resolve({ data: plan(2) })
    await flushPromises()
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    expect(getRequisitionStatus).toHaveBeenCalledExactlyOnceWith({ planId: 1, materialIds: '10' })
    expect(wrapper.vm.currentPlan.id).toBe(1)
  })

  test.each(['route cleared', 'unmounted'])('initial pending detail cannot open after the page is %s', async cancellation => {
    const pendingDetail = deferred()
    getPlan.mockReturnValueOnce(pendingDetail.promise)
    routeState.route.query.id = '900'
    await openDetailPage()
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    if (cancellation === 'route cleared') {
      routeState.route.query = {}
      await flushPromises()
    } else {
      wrapper.unmount()
    }
    pendingDetail.resolve({ data: plan(900) })
    await flushPromises()
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    expect(getRequisitionStatus).not.toHaveBeenCalled()
    expect(messageError).not.toHaveBeenCalled()
    if (cancellation === 'route cleared') {
      expect(wrapper.get('.production-plan-container').attributes('data-loading')).toBe('false')
      expect(wrapper.vm.currentPlan).toBeNull()
    }
  })

  test('editing the current plan closes detail before opening the form and preserves its fields', async () => {
    const row = { ...plan(1), status: 'draft', startDate: '2026-10-20', contractCode: 'CONTRACT-1' }
    getPlan.mockResolvedValue({ data: row })
    await openDetailPage([row, plan(2)])
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(detailButton('编辑')).toBeDefined()
    expect(detailButton('删除')).toBeDefined()
    await detailButton('编辑').trigger('click')
    await flushPromises()
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    const form = wrapper.get('[data-dialog="编辑生产计划"]')
    expect(form.find('.app-dialog__navigation').exists()).toBe(false)
    expect(wrapper.vm.formData).toMatchObject({ id: 1, startDate: '2026-10-20', contractCode: 'CONTRACT-1' })
  })

  test('editing the contract field persists the entered value to the plan API', async () => {
    const row = { ...plan(1), name: '生产计划', status: 'draft', contractCode: 'CONTRACT-1' }
    await openDetailPage([row], {
      ElForm: { methods: { validate: () => validatePlanForm() }, template: '<div><slot /></div>' }, ElFormItem: SlotStub,
      ElInput: { props: ['modelValue', 'placeholder'], emits: ['update:modelValue'], template: '<input :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>' }
    })
    await wrapper.vm.handleEdit(row)
    await flushPromises()
    await wrapper.get('input[placeholder="关联合同编码"]').setValue('CONTRACT-EDITED')
    const saving = wrapper.vm.handleModalOk()
    await flushPromises()
    expect(updatePlan).toHaveBeenCalledWith(1, expect.objectContaining({ contract_code: 'CONTRACT-EDITED' }))
    pending[1].resolve({ data: { list: [{ ...row, contractCode: 'CONTRACT-EDITED' }], total: 1 } })
    await saving
  })

  test('editing waits for its BOM before displaying the form and cancellation discards the old response', async () => {
    const row = { ...plan(1), status: 'draft' }
    await openDetailPage([row])
    const bom = deferred()
    getBoms.mockReturnValueOnce(bom.promise)
    const editing = wrapper.vm.handleEdit(row)
    await flushPromises()
    expect(wrapper.vm.modalLoading).toBe(true)
    expect(wrapper.find('[data-dialog="编辑生产计划"]').exists()).toBe(false)
    wrapper.vm.modalVisible = false
    bom.resolve({ data: { list: [{ id: 99 }] } })
    await editing; await flushPromises()
    expect(wrapper.vm.modalVisible).toBe(false)
    expect(wrapper.vm.modalLoading).toBe(false)
    expect(wrapper.vm.formData.bomId).toBeNull()
  })

  test('a list reload disables detail navigation and removes record actions until refreshed', async () => {
    const row = { ...plan(1), status: 'draft' }
    getPlan.mockResolvedValue({ data: row })
    await openDetailPage([row, plan(2)])
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    await wrapper.get('.select-page-size').trigger('click')
    expect(detailButton('下一条').element.disabled).toBe(true)
    expect(detailButton('编辑')).toBeUndefined()
    pending[1].resolve({ data: { list: [row, plan(2)], total: 2 } })
    await flushPromises()
    expect(detailButton('下一条').element.disabled).toBe(false)
    expect(detailButton('编辑')).toBeDefined()
  })

  test('deleting from detail targets the current plan once and closes the deleted record', async () => {
    const row = { ...plan(1), status: 'draft' }
    getPlan.mockResolvedValue({ data: row })
    const deletion = deferred()
    deletePlan.mockReturnValueOnce(deletion.promise)
    await openDetailPage([row, plan(2)])
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    const confirm = detail().findAll('.record-confirm').find(item => item.text().includes('删除'))
    await confirm.get('.confirm-record').trigger('click')
    expect(deletePlan).toHaveBeenCalledExactlyOnceWith(1)
    expect(detailButton('下一条').element.disabled).toBe(true)
    expect(detailButton('删除')).toBeUndefined()
    deletion.resolve({ data: {} })
    await flushPromises()
    expect(wrapper.find('[data-dialog^="生产计划详情"]').exists()).toBe(false)
    pending[1].resolve({ data: { list: [plan(2)], total: 1 } })
    await flushPromises()
    expect(wrapper.vm.currentPlan).toBeNull()
  })

  test('cancelling from detail refreshes both its status and available record actions', async () => {
    const row = { ...plan(1), status: 'draft' }
    const cancelled = { ...row, status: 'cancelled' }
    getPlan.mockResolvedValueOnce({ data: row }).mockResolvedValue({ data: cancelled })
    await openDetailPage([row, plan(2)])
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    const confirm = detail().findAll('.record-confirm').find(item => item.text().includes('取消'))
    await confirm.get('.confirm-record').trigger('click')
    await flushPromises()
    expect(updatePlanStatus).toHaveBeenCalledExactlyOnceWith(1, { status: 'cancelled' })
    expect(detailButton('下一条').element.disabled).toBe(true)
    pending[1].resolve({ data: { list: [cancelled, plan(2)], total: 2 } })
    await flushPromises()
    expect(getPlan.mock.calls).toEqual([[1], [1]])
    expect(wrapper.vm.currentPlan.status).toBe('cancelled')
    expect(detailButton('编辑')).toBeUndefined()
    expect(detailButton('删除')).toBeUndefined()
    expect(detailButton('取消')).toBeUndefined()
    expect(detailButton('下一条').element.disabled).toBe(false)
  })

  test('fresh detail replaces stale list status and quantity before resolving available actions', async () => {
    const stale = { ...plan(1), status: 'draft', pushedQuantity: 0 }
    getPlan.mockResolvedValue({ data: { ...stale, status: 'cancelled', pushedQuantity: 10 } })
    await openDetailPage([stale, plan(2)])
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(detailButton('编辑')).toBeUndefined()
    expect(detailButton('删除')).toBeUndefined()
    expect(detailButton('下推')).toBeUndefined()
    expect(wrapper.vm.planDetailTableRef.selectedRow).toMatchObject({ id: 1, status: 'cancelled', pushedQuantity: 10 })
  })

  test.each(['pushedQuantity', 'pushed_quantity'])('push-down displays and submits the same remaining %s quantity once', async field => {
    const row = { ...plan(1), status: 'draft', [field]: 4 }
    getPlan.mockResolvedValue({ data: row })
    const creation = deferred()
    createTask.mockReturnValueOnce(creation.promise)
    await openDetailPage([row], { ElAlert: SlotStub, ElRadioGroup: SlotStub, ElRadio: SlotStub })
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    await detailButton('下推').trigger('click')
    await flushPromises()
    const pushDown = () => wrapper.get('[data-dialog="下推生产任务"]')
    expect(pushDown().text()).toContain('已下推：4 只')
    expect(pushDown().text()).toContain('剩余可推：6 只')
    expect(pushDown().text()).toContain('全部下推（6 只）')
    expect(wrapper.vm.pushDownQuantity).toBe(6)
    const confirm = pushDown().findAll('button').find(button => button.text() === '确认下推')
    await confirm.trigger('click')
    await flushPromises()
    expect(createTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ plan_id: 1, product_id: 11, quantity: 6 }))
    expect(confirm.element.disabled).toBe(true)
    confirm.element.click()
    expect(createTask).toHaveBeenCalledTimes(1)
    creation.resolve({ data: { code: 'TASK-51' } })
    await flushPromises()
    expect(wrapper.find('[data-dialog="下推生产任务"]').exists()).toBe(false)
    pending[1].resolve({ data: { list: [{ ...row, [field]: 10 }], total: 1 } })
    await flushPromises()
  })

  test('failed push-down preserves the chosen quantity for retry', async () => {
    const row = { ...plan(1), status: 'draft', pushedQuantity: 4 }
    getPlan.mockResolvedValue({ data: row })
    createTask.mockRejectedValueOnce(new Error('任务创建失败'))
    await openDetailPage([row])
    await wrapper.get('.business-journal [data-id="1"]').trigger('dblclick')
    await flushPromises()
    await detailButton('下推').trigger('click')
    await flushPromises()
    wrapper.vm.pushDownType = 'partial'
    wrapper.vm.pushDownQuantity = 3
    await flushPromises()
    const pushDown = () => wrapper.get('[data-dialog="下推生产任务"]')
    const confirm = () => pushDown().findAll('button').find(button => button.text() === '确认下推')
    await confirm().trigger('click')
    await flushPromises()
    expect(pushDown().exists()).toBe(true)
    expect(wrapper.vm.pushDownQuantity).toBe(3)
    expect(confirm().element.disabled).toBe(false)
    expect(createTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ quantity: 3 }))
    await confirm().trigger('click')
    await flushPromises()
    expect(createTask).toHaveBeenCalledTimes(2)
    expect(createTask).toHaveBeenLastCalledWith(expect.objectContaining({ quantity: 3 }))
    pending[1].resolve({ data: { list: [{ ...row, pushedQuantity: 7 }], total: 1 } })
    await flushPromises()
  })

  test('material details only reserve an operation column when a row has a procurement action', async () => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const first = { ...plan(1), status: 'draft' }
    const shortage = { ...plan(2), status: 'draft', materials: [{ materialId: 20, code: 'MAT-2', requiredQuantity: 10, stockQuantity: 0 }] }
    getPlan.mockImplementation(id => Promise.resolve({ data: Number(id) === 1 ? first : shortage }))
    await openDetailPage([first, shortage], { ElTable, ElTableColumn })
    await wrapper.findAll('.business-journal td').find(cell => cell.text() === 'PLAN-1').trigger('dblclick')
    await flushPromises()
    const operationHeaders = () => detail().findAll('th').filter(cell => cell.text() === '操作')
    expect(operationHeaders()).toHaveLength(0)
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(operationHeaders()).toHaveLength(1)
    expect(detailButton('采购')).toBeDefined()
    wrapper.vm.currentPlan.status = 'completed'
    await flushPromises()
    expect(operationHeaders()).toHaveLength(0)
  })

  test.each(['material', 'submit'])('procurement keeps its source plan and ignores late %s results after switching', async stage => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const first = { ...plan(1), status: 'draft', materials: [{ materialId: 10, code: 'MAT-1', name: '待采物料', requiredQuantity: 10, stockQuantity: 0 }] }
    getPlan.mockImplementation(id => Promise.resolve({ data: Number(id) === 1 ? first : plan(id) }))
    const pendingPurchase = deferred()
    if (stage === 'material') getMaterial.mockReturnValueOnce(pendingPurchase.promise)
    else createRequisition.mockReturnValueOnce(pendingPurchase.promise)
    await openDetailPage([first, plan(2)], { ElTable, ElTableColumn })
    await wrapper.findAll('.business-journal td').find(cell => cell.text() === 'PLAN-1').trigger('dblclick')
    await flushPromises()
    await detailButton('采购').trigger('click')
    await flushPromises()
    expect(getMaterial).toHaveBeenCalledExactlyOnceWith(10)
    expect(detailButton('下一条').element.disabled).toBe(true)
    expect(detailButton('采购').element.disabled).toBe(true)
    detailButton('采购').element.click()
    if (stage === 'submit') {
      expect(createRequisition).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sourceId: 1, sourceMaterialId: 10, remarks: expect.stringContaining('PLAN-1')
      }))
    }
    routeState.route.query.id = '2'
    await flushPromises()
    pendingPurchase.resolve({ data: { id: 42, minStock: 0, requisition_number: 'REQ-42' } })
    await flushPromises()
    if (stage === 'material') expect(createRequisition).not.toHaveBeenCalled()
    else expect(createRequisition).toHaveBeenCalledTimes(1)
    expect(detail().text()).toContain('PLAN-2')
    expect(wrapper.vm.purchaseRequestStatus).toEqual({})
    expect(messageError).not.toHaveBeenCalled()
  })

  test.each([
    { label: '9390.6 - 6501 float tail', materialId: 13238, code: '3006001018', requiredQuantity: 9390.6, stockQuantity: 6501, minStock: null, expectedQty: 2889.6 },
    { label: '339.66 - 300 float tail', materialId: 16209, code: '4001002002', requiredQuantity: 339.66, stockQuantity: 300, minStock: 0, expectedQty: 39.66 },
    { label: 'minStock decimal top-up', materialId: 17001, code: 'MAT-MIN', requiredQuantity: 10, stockQuantity: 8.12, minStock: 10.3, expectedQty: 2.18 },
    { label: 'BOM >2 decimal shortage', materialId: 17002, code: 'MAT-BOM', requiredQuantity: 0.083333, stockQuantity: 0, minStock: 0, expectedQty: 0.09 }
  ])('procurement submits exact <=2 decimal quantity for $label', async ({ materialId, code, requiredQuantity, stockQuantity, minStock, expectedQty }) => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    const decimalPlan = {
      ...plan(10),
      status: 'draft',
      materials: [{ materialId, code, name: '小数物料', requiredQuantity, stockQuantity }]
    }
    getPlan.mockResolvedValue({ data: decimalPlan })
    getMaterial.mockResolvedValue({ data: { minStock } })
    await openDetailPage([decimalPlan], { ElTable, ElTableColumn })
    await wrapper.findAll('.business-journal td').find(cell => cell.text() === 'PLAN-10').trigger('dblclick')
    await flushPromises()
    await detailButton('采购').trigger('click')
    await flushPromises()
    expect(createRequisition).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sourceType: 'production_plan',
      sourceId: 10,
      sourceMaterialId: materialId,
      remarks: expect.stringContaining(`考虑最小库存${minStock ?? 0}`),
      materials: [expect.objectContaining({ materialId, quantity: expectedQty })]
    }))
    expect(messageError).not.toHaveBeenCalled()
  })

  test('completed plans render a dash instead of falling back to raw sufficient text in the stock column', async () => {
    const { ElTable, ElTableColumn } = await vi.importActual('element-plus/es/components/table/index')
    await openDetailPage([
      { ...plan(1), status: 'completed', materialStockStatus: 'sufficient' },
      { ...plan(2), status: 'in_progress', materialStockStatus: 'sufficient' }
    ], { ElTable, ElTableColumn })
    const rows = wrapper.findAll('.business-journal .el-table__body tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[0].text()).not.toContain('sufficient')
    expect(rows[0].text()).toContain('—')
    expect(rows[1].text()).toContain('充足')
    expect(rows[1].text()).not.toContain('sufficient')
  })

  test('summary one-click purchase defaults quantities to required total and submits edited quantities', async () => {
    getPlansMaterialSummary.mockResolvedValue({
      data: {
        summary: {
          selectedPlanCount: 2,
          includedPlanCount: 2,
          materialCount: 2,
          shortageMaterialCount: 1,
          totalRequiredQuantity: 180,
          totalShortageQuantity: 50,
          totalPurchasingQuantity: 30
        },
        plans: [
          { id: 1, code: 'PP2612001', contractCode: 'HT-001' },
          { id: 2, code: 'PP2612002', contractCode: 'HT-001' }
        ],
        skippedPlans: [],
        materials: [
          { id: 101, code: 'M-101', name: '接线端子', specification: '2P', unit: '个', requiredQuantity: 120, stockQuantity: 70, availableQuantity: 70, shortageQuantity: 50, purchasingQuantity: 30, planBreakdown: [] },
          { id: 102, code: 'M-102', name: '标签', specification: '标准', unit: '张', requiredQuantity: 60, stockQuantity: 100, availableQuantity: 100, shortageQuantity: 0, purchasingQuantity: 0, planBreakdown: [] }
        ]
      }
    })
    await openDetailPage([plan(1), plan(2)])
    await wrapper.vm.openMultiPlanMaterialSummary([{ id: 1 }, { id: 2 }])
    await flushPromises()

    expect(wrapper.text()).not.toContain('库存状态')
    expect(wrapper.text()).toContain('一键采购申请')
    expect(wrapper.text()).toContain('采购中')
    expect(wrapper.text()).toContain('采购中合计 30')

    // 一键采购申请优先带出缺料行，同步带出「采购中」数量供参考，且默认申请数量保持为「合计」(120)
    wrapper.vm.openBatchSummaryPurchaseDialog()
    await flushPromises()
    expect(wrapper.vm.summaryPurchaseDialogVisible).toBe(true)
    expect(wrapper.vm.summaryPurchaseForm.contractCode).toBe('HT-001')
    expect(wrapper.vm.summaryPurchaseForm.items).toHaveLength(1)
    expect(wrapper.vm.summaryPurchaseForm.items[0].purchasingQuantity).toBe(30)
    expect(wrapper.vm.summaryPurchaseForm.items[0].quantity).toBe(120)

    // 用户手工调整数量后提交
    wrapper.vm.summaryPurchaseForm.items[0].quantity = 150
    await wrapper.vm.confirmSummaryPurchaseRequest()
    await flushPromises()

    expect(createRequisition).toHaveBeenCalledWith(expect.objectContaining({
      contractCode: 'HT-001',
      materials: [expect.objectContaining({ materialId: 101, materialCode: 'M-101', quantity: 150 })]
    }))
    expect(wrapper.vm.summaryPurchaseDialogVisible).toBe(false)
    expect(wrapper.vm.summaryRequestedMaterials[101]).toBe('REQ-42')
    expect(messageError).not.toHaveBeenCalled()
  })
})
