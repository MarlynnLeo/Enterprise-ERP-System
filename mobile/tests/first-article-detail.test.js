import { reactive } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { showConfirmDialog, showDialog, showToast } from 'vant'
import { qualityApi, productionApi } from '@/api'
import { permission } from '@/directives/permission'
import FirstArticleDetail from '@/views/quality/FirstArticleDetail.vue'
import TaskDetail from '@/views/production/TaskDetail.vue'

const state = vi.hoisted(() => ({
  route: null,
  permissions: [],
  router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() }
}))

vi.mock('vue-router', () => ({
  useRoute: () => state.route,
  useRouter: () => state.router
}))

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    user: { id: 8, realName: '首检员' },
    permissionsLoaded: true,
    permissions: state.permissions,
    hasPermission: (perm) => state.permissions.includes(perm),
    hasChildPermission: () => false,
    getSessionGeneration: () => 1,
    isAuthenticated: true
  })
}))

vi.mock('@/api', () => ({
  qualityApi: {
    getFirstArticleInspection: vi.fn(),
    updateFirstArticleResult: vi.fn(),
    getAqlStandards: vi.fn()
  },
  productionApi: {
    getProductionTask: vi.fn(),
    startProductionTask: vi.fn()
  },
  inventoryApi: {
    getWarehouses: vi.fn(),
    getMaterialsList: vi.fn(),
    createOutbound: vi.fn()
  }
}))

vi.mock('vant', async (importOriginal) => ({
  ...(await importOriginal()),
  showToast: vi.fn(),
  showDialog: vi.fn(async () => {}),
  showConfirmDialog: vi.fn(async () => {})
}))

const baseInspection = (overrides = {}) => ({
  id: 21,
  inspectionNo: 'FA-021',
  taskCode: 'SC-2026-021',
  productName: '精密壳体',
  productCode: 'PRD-021',
  batchNo: 'B-SC-021',
  quantity: 5,
  firstArticleQty: 5,
  productionQuantity: 50,
  unit: '件',
  isFullInspection: true,
  firstArticleResult: 'pending',
  productionCanContinue: false,
  items: [
    {
      id: 101,
      itemName: '外径尺寸',
      standard: '10±0.1mm',
      method: '游标卡尺',
      type: 'dimension',
      dimensionValue: 10,
      toleranceUpper: 0.1,
      toleranceLower: -0.1,
      actualValue: 10,
      measure1: 10,
      result: 'passed'
    }
  ],
  ...overrides
})

let wrapper
beforeEach(() => {
  vi.clearAllMocks()
  state.route = reactive({ params: { id: '21' }, query: {} })
  state.permissions = ['quality:inspections:view', 'quality:inspections:update']
  qualityApi.getFirstArticleInspection.mockResolvedValue({ data: baseInspection() })
  qualityApi.updateFirstArticleResult.mockResolvedValue({ data: { id: 21 } })
  qualityApi.getAqlStandards.mockResolvedValue({ data: [] })
  productionApi.getProductionTask.mockResolvedValue({
    data: { id: 7, code: 'SC-007', productName: '外壳', quantity: 50, completedQuantity: 0, status: 'material_issued' }
  })
  productionApi.startProductionTask.mockResolvedValue({ data: { status: 'in_progress', warnings: ['已自动创建首件检验单'] } })
})

afterEach(() => {
  wrapper?.unmount()
})

describe('mobile first-article inspection detail', () => {
  const mountDetail = async () => {
    wrapper = mount(FirstArticleDetail, {
      global: { directives: { permission } }
    })
    await flushPromises()
    return wrapper.vm
  }

  test('loads detail, validates conditional release basis, and submits updateFirstArticleResult', async () => {
    await mountDetail()
    expect(qualityApi.getFirstArticleInspection).toHaveBeenCalledWith('21')
    expect(wrapper.text()).toContain('FA-021')

    wrapper.vm.form.firstArticleResult = 'conditional'
    wrapper.vm.form.productionCanContinue = true
    wrapper.vm.form.note = '   '
    await wrapper.vm.handleSubmitResult()
    expect(showToast).toHaveBeenCalledWith('允许继续生产时必须填写放行依据')
    expect(qualityApi.updateFirstArticleResult).not.toHaveBeenCalled()

    wrapper.vm.form.note = '轻微毛刺可后道打磨放行'
    await wrapper.vm.handleSubmitResult()
    expect(showConfirmDialog).toHaveBeenCalledTimes(1)
    expect(qualityApi.updateFirstArticleResult).toHaveBeenCalledWith(
      21,
      expect.objectContaining({
        firstArticleResult: 'conditional',
        productionCanContinue: true,
        qualifiedQuantity: 5,
        unqualifiedQuantity: 0,
        note: '轻微毛刺可后道打磨放行'
      })
    )
  })

  test('renders read-only state after inspection passed', async () => {
    qualityApi.getFirstArticleInspection.mockResolvedValue({
      data: baseInspection({ firstArticleResult: 'passed', productionCanContinue: true })
    })
    await mountDetail()
    expect(wrapper.findAll('button').some((btn) => btn.text() === '提交首检结果')).toBe(false)
    expect(wrapper.text()).toContain('允许继续生产')
  })
})

describe('mobile production task detail start and process navigation', () => {
  test('shows 开始生产 and 查看工序 for material_issued task and handles resume for paused task', async () => {
    state.route = reactive({ params: { id: '7' }, query: {} })
    state.permissions = ['production:tasks:view', 'production:tasks:update', 'production:process:view']
    wrapper = mount(TaskDetail, {
      global: { directives: { permission }, stubs: { SvgIcon: true } }
    })
    await flushPromises()

    const startBtn = wrapper.findAll('button').find((b) => b.text() === '开始生产')
    const procBtn = wrapper.findAll('button').find((b) => b.text() === '查看工序')
    expect(startBtn).toBeDefined()
    expect(procBtn).toBeDefined()

    await startBtn.trigger('click')
    await flushPromises()
    expect(productionApi.startProductionTask).toHaveBeenCalledWith(7)
    expect(showDialog).toHaveBeenCalledWith(expect.objectContaining({ message: '已自动创建首件检验单' }))

    await procBtn.trigger('click')
    expect(state.router.push).toHaveBeenCalledWith({
      path: '/production/processes',
      query: { keyword: 'SC-007' }
    })

    wrapper.unmount()
    productionApi.getProductionTask.mockResolvedValue({
      data: { id: 7, code: 'SC-007', productName: '外壳', quantity: 50, completedQuantity: 0, status: 'paused' }
    })
    wrapper = mount(TaskDetail, {
      global: { directives: { permission }, stubs: { SvgIcon: true } }
    })
    await flushPromises()
    expect(wrapper.findAll('button').some((b) => b.text() === '恢复生产')).toBe(true)
  })
})
