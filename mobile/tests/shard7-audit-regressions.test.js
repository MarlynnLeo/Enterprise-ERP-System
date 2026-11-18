import { defineComponent, reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { showConfirmDialog } from 'vant'
import api from '@/api/client'
import { inventoryApi } from '@/api/modules/inventory'
import {
  PRICE_VIEW_PERMISSIONS,
  canMaintainMaterialPrices,
  canUpdateSalesPrices,
  canViewInventoryValues,
  canViewPurchaseCosts,
  canViewSalesPrices,
  formatMaskedPrice,
  isMaskedPriceValue
} from '@/utils/priceVisibility'
import { ACTION_SEGMENTS, isActionPermission } from '@/utils/permissionActions'
import CreateTask from '@/views/production/CreateTask.vue'
import TaskDetail from '@/views/production/TaskDetail.vue'
import NewCheck from '@/views/inventory/NewCheck.vue'
import CreateSalesOutbound from '@/views/sales/CreateSalesOutbound.vue'
import CreateMaterial from '@/views/baseData/CreateMaterial.vue'
import AnomalyReport from '@/views/production/AnomalyReport.vue'

const mocks = vi.hoisted(() => ({
  route: { params: {}, query: {} },
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), go: vi.fn() },
  auth: null,
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  baseDataApi: {
    getMaterials: vi.fn(),
    getMaterial: vi.fn(),
    getCategories: vi.fn(),
    getUnits: vi.fn(),
    getProductCategoryOptions: vi.fn(),
    getMaterialSources: vi.fn(),
    getInspectionMethods: vi.fn(),
    getLocations: vi.fn(),
    getUsersList: vi.fn(),
    createMaterial: vi.fn(),
    updateMaterial: vi.fn(),
    getLatestMaterialByCategory: vi.fn(),
    getNextMaterialCode: vi.fn()
  },
  productionApi: {
    createProductionTask: vi.fn(),
    getProductionTask: vi.fn(),
    getProductBom: vi.fn(),
    calculateMaterials: vi.fn(),
    getAnomalies: vi.fn(),
    getAnomalyStats: vi.fn(),
    getAnomalyTaskOptions: vi.fn(),
    getAnomalyById: vi.fn(),
    createAnomaly: vi.fn(),
    assignAnomaly: vi.fn(),
    resolveAnomaly: vi.fn(),
    closeAnomaly: vi.fn()
  },
  inventoryModuleApi: {
    createCheck: vi.fn(),
    getLocations: vi.fn(),
    createOutbound: vi.fn(),
    getWarehouses: vi.fn()
  },
  salesApi: {
    getSalesOrders: vi.fn(),
    getSalesOrder: vi.fn(),
    createSalesOutbound: vi.fn()
  }
}))

vi.mock('@/api/client', () => ({ default: mocks.apiClient }))
vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => mocks.router,
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn()
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }))
vi.mock('@/api', () => ({
  baseDataApi: mocks.baseDataApi,
  productionApi: mocks.productionApi,
  inventoryApi: mocks.inventoryModuleApi,
  salesApi: mocks.salesApi,
  systemApi: { getUsers: vi.fn(async () => ({ data: [] })) }
}))
vi.mock('vant', async (importOriginal) => ({
  ...(await importOriginal()),
  showToast: vi.fn(),
  showLoadingToast: vi.fn(() => ({ close: vi.fn() })),
  closeToast: vi.fn(),
  showConfirmDialog: vi.fn(async () => {})
}))

describe('Shard 7 mobile audit regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.route = reactive({ params: {}, query: {} })
    const authState = reactive({
      user: { id: 7 },
      allowed: ['*'],
      getSessionGeneration: () => 0,
      hasPermission: (code) => {
        if (authState.allowed.includes('*')) return true
        const list = Array.isArray(code) ? code : [code]
        return list.some((c) => authState.allowed.includes(c))
      },
      hasChildPermission: () => false
    })
    mocks.auth = authState
    for (const group of [
      mocks.apiClient,
      mocks.baseDataApi,
      mocks.productionApi,
      mocks.inventoryModuleApi,
      mocks.salesApi
    ]) {
      for (const fn of Object.values(group)) {
        fn.mockReset().mockResolvedValue({ data: { list: [], total: 0 } })
      }
    }
  })

  test('priceVisibility includes inventory:value:view and masks *** / unauthorized values without NaN', () => {
    expect(PRICE_VIEW_PERMISSIONS).toContain('inventory:value:view')
    expect(isMaskedPriceValue('***')).toBe(true)
    expect(isMaskedPriceValue(' *** ')).toBe(true)
    expect(isMaskedPriceValue(0)).toBe(false)

    expect(canViewInventoryValues((code) => code === 'inventory:value:view')).toBe(true)
    expect(canViewSalesPrices((code) => code === 'sales:price:view')).toBe(true)
    expect(canViewPurchaseCosts((code) => code === 'purchase:price:view')).toBe(true)
    expect(canMaintainMaterialPrices(() => false)).toBe(false)
    expect(canUpdateSalesPrices((code) => code === 'sales:price:update')).toBe(true)

    expect(formatMaskedPrice('***', true)).toBe('***')
    expect(formatMaskedPrice(88.5, false)).toBe('***')
    expect(formatMaskedPrice(88.5, true)).toBe('¥88.50')
    expect(formatMaskedPrice(null, true)).toBe('-')
  })

  test('permissionActions recognizes receive, reconcile, adjust, use, and access as action segments', () => {
    for (const seg of ['receive', 'reconcile', 'adjust', 'use', 'access']) {
      expect(ACTION_SEGMENTS.has(seg)).toBe(true)
      expect(isActionPermission(`inventory:stock:${seg}`)).toBe(true)
    }
  })

  test('inventoryApi.getAllMaterials forwards query and pagination params to /base-data/materials', async () => {
    mocks.apiClient.get.mockResolvedValueOnce({ data: { list: [], total: 0 } })
    const params = { keyword: '螺栓', page: 2, pageSize: 20 }
    await inventoryApi.getAllMaterials(params)
    expect(api.get).toHaveBeenCalledWith('/base-data/materials', { params })
  })

  test('NewCheck binds array datePickerValue to DatePicker and submits checkDate string with Idempotency-Key', async () => {
    mocks.inventoryModuleApi.getLocations.mockResolvedValue({ data: [{ id: 5, name: '主仓' }] })
    mocks.inventoryModuleApi.createCheck.mockResolvedValue({ data: { id: 99 } })
    const wrapper = shallowMount(NewCheck, {
      global: { renderStubDefaultSlot: true, stubs: { 'van-permission': true } }
    })
    await flushPromises()

    expect(Array.isArray(wrapper.vm.datePickerValue)).toBe(true)
    expect(wrapper.vm.datePickerValue).toHaveLength(3)
    expect(typeof wrapper.vm.checkForm.checkDate).toBe('string')

    wrapper.vm.onConfirmDate({ selectedValues: ['2026', '08', '19'] })
    expect(wrapper.vm.checkForm.checkDate).toBe('2026-08-19')
    expect(wrapper.vm.datePickerValue).toEqual(['2026', '08', '19'])

    wrapper.vm.onWarehouseConfirm({ selectedValues: [5] })
    await wrapper.vm.onSubmit()
    expect(mocks.inventoryModuleApi.createCheck).toHaveBeenCalledTimes(1)
    const [payload, idempotencyKey] = mocks.inventoryModuleApi.createCheck.mock.calls[0]
    expect(payload.checkDate).toBe('2026-08-19')
    expect(payload.locationId).toBe(5)
    expect(typeof idempotencyKey).toBe('string')
    expect(idempotencyKey.length).toBeGreaterThan(10)
    wrapper.unmount()
  })

  test('CreateTask supports paginated product search selection, sync submit lock, and Idempotency-Key', async () => {
    mocks.baseDataApi.getMaterials.mockResolvedValueOnce({
      data: { list: [{ id: 31, code: 'FG-01', name: '智能控制器', unitName: '台' }], total: 1 }
    })
    let finishCreate
    mocks.productionApi.createProductionTask.mockImplementationOnce(
      () => new Promise((resolve) => { finishCreate = resolve })
    )

    const wrapper = shallowMount(CreateTask, { global: { renderStubDefaultSlot: true } })
    wrapper.vm.openProductPicker()
    await flushPromises()
    expect(mocks.baseDataApi.getMaterials).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, pageSize: 20, status: 1 })
    )
    wrapper.vm.selectProduct(wrapper.vm.productList[0])
    wrapper.vm.confirmProduct()
    expect(wrapper.vm.formData.productId).toBe(31)
    expect(wrapper.vm.formData.productName).toBe('智能控制器')
    expect(wrapper.vm.formData.unit).toBe('台')

    wrapper.vm.formData.quantity = '12'
    const first = wrapper.vm.handleSubmit()
    const second = wrapper.vm.handleSubmit()
    expect(mocks.productionApi.createProductionTask).toHaveBeenCalledTimes(1)
    const [payload, key] = mocks.productionApi.createProductionTask.mock.calls[0]
    expect(payload).toMatchObject({ productId: 31, quantity: 12 })
    expect(typeof key).toBe('string')
    expect(key).toContain('production-task')

    finishCreate({ data: { id: 501 } })
    await Promise.all([first, second])
    wrapper.unmount()
  })

  test('TaskDetail renders pure camelCase time fields and passes Idempotency-Key to createOutbound', async () => {
    mocks.route.params = { id: '18' }
    mocks.auth.user = { id: 7, realName: '张工' }
    mocks.productionApi.getProductionTask.mockResolvedValue({
      data: {
        id: 18,
        code: 'PT-18',
        productId: 55,
        productName: '精密齿轮',
        quantity: 10,
        completedQuantity: 2,
        status: 'allocated',
        hasOutboundDocument: 0,
        startDate: '2026-08-01 08:30:00',
        expectedEndDate: '2026-08-05 18:00:00',
        actualStartTime: '2026-08-01 09:00:00',
        actualEndDate: '2026-08-04 17:00:00'
      }
    })
    mocks.productionApi.getProductBom.mockResolvedValue({ data: { id: 88 } })
    mocks.productionApi.calculateMaterials.mockResolvedValue({
      data: [{ materialId: 101, requiredQuantity: 5, unitId: 1 }]
    })
    mocks.inventoryModuleApi.createOutbound.mockResolvedValue({ data: { id: 300, outboundNo: 'OUT-300' } })
    showConfirmDialog.mockResolvedValue({})

    const wrapper = shallowMount(TaskDetail, {
      global: {
        renderStubDefaultSlot: true,
        directives: { permission: () => {} }
      }
    })
    await flushPromises()
    expect(wrapper.text()).toContain('2026-08-01 08:30')
    expect(wrapper.text()).toContain('2026-08-05 18:00')
    expect(wrapper.text()).toContain('2026-08-01 09:00')

    await wrapper.vm.handleIssueMaterials()
    expect(mocks.inventoryModuleApi.createOutbound).toHaveBeenCalledTimes(1)
    const [outboundPayload, idempotencyKey] = mocks.inventoryModuleApi.createOutbound.mock.calls[0]
    expect(outboundPayload.productionTaskId).toBe(18)
    expect(typeof idempotencyKey).toBe('string')
    expect(idempotencyKey).toContain('task-outbound')
    wrapper.unmount()
  })

  test('CreateSalesOutbound omits unitPrice when masked *** or lacking update permission', async () => {
    mocks.auth.allowed = ['sales:outbound:create', 'sales:price:view']
    mocks.salesApi.getSalesOrders.mockResolvedValue({
      data: {
        list: [
          { id: 1, orderNo: 'SO-01', status: 'confirmed', customerName: '客户A' },
          { id: 2, orderNo: 'SO-DRAFT', status: 'draft', customerName: '草稿客户' }
        ]
      }
    })
    mocks.salesApi.getSalesOrder.mockResolvedValue({
      data: {
        id: 1,
        orderNo: 'SO-01',
        status: 'confirmed',
        items: [{ productId: 9, productName: '电机', quantity: 4, unitPrice: '***' }]
      }
    })
    mocks.salesApi.createSalesOutbound.mockResolvedValue({ data: { id: 77 } })

    const wrapper = shallowMount(CreateSalesOutbound, { global: { renderStubDefaultSlot: true } })
    await flushPromises()
    expect(wrapper.vm.orders.map((o) => o.orderNo)).toEqual(['SO-01'])

    await wrapper.vm.pickOrder(wrapper.vm.orders[0])
    await wrapper.vm.handleSubmit()
    expect(mocks.salesApi.createSalesOutbound).toHaveBeenCalledTimes(1)
    const [payload, idempotencyKey] = mocks.salesApi.createSalesOutbound.mock.calls[0]
    expect(payload.items[0]).not.toHaveProperty('unitPrice')
    expect(typeof idempotencyKey).toBe('string')
    wrapper.unmount()
  })

  test('CreateMaterial avoids NaN% on masked *** taxRate and strips price fields without update permission', async () => {
    mocks.route.params = { id: '66' }
    mocks.auth.allowed = ['basedata:materials:update', 'basedata:materials:view_price']
    mocks.baseDataApi.getMaterial.mockResolvedValue({
      data: {
        id: 66,
        code: 'M-66',
        name: '密封圈',
        materialType: 'component',
        unitId: 1,
        productCategoryId: 2,
        price: '***',
        costPrice: '***',
        taxRate: '***'
      }
    })
    const ImageStub = defineComponent({
      setup(_, { expose }) {
        expose({ hasPending: () => false, uploadPending: vi.fn(async () => true) })
        return () => null
      }
    })
    const FormStub = defineComponent({
      setup(_, { slots, expose }) {
        expose({ validate: vi.fn(async () => {}) })
        return () => slots.default?.()
      }
    })

    const wrapper = shallowMount(CreateMaterial, {
      global: {
        renderStubDefaultSlot: true,
        stubs: { MaterialImages: ImageStub, Form: FormStub, VanForm: FormStub, VanIcon: true }
      }
    })
    await flushPromises()
    expect(wrapper.vm.selectedTaxRateName).not.toContain('NaN')
    expect(wrapper.vm.form.price).toBe('')

    await wrapper.vm.submitForm()
    expect(mocks.baseDataApi.updateMaterial).toHaveBeenCalledTimes(1)
    const [, submittedSnapshot] = mocks.baseDataApi.updateMaterial.mock.calls[0]
    expect(submittedSnapshot).not.toHaveProperty('price')
    expect(submittedSnapshot).not.toHaveProperty('costPrice')
    expect(submittedSnapshot).not.toHaveProperty('taxRate')
    wrapper.unmount()
  })

  test('AnomalyReport supports assigning open anomalies with permission', async () => {
    mocks.productionApi.getAnomalies.mockResolvedValue({
      data: { list: [{ id: 15, code: 'AN-15', title: '夹具松动', status: 'open' }] }
    })
    mocks.productionApi.getAnomalyById.mockResolvedValue({
      data: { id: 15, code: 'AN-15', title: '夹具松动', status: 'open' }
    })
    mocks.productionApi.assignAnomaly.mockResolvedValue({ data: { id: 15, status: 'processing' } })

    const wrapper = shallowMount(AnomalyReport, {
      global: { renderStubDefaultSlot: true, stubs: { AnomalyImages: true } }
    })
    await flushPromises()
    await wrapper.vm.viewDetail({ id: 15 })
    await flushPromises()
    expect(wrapper.vm.assignedTo).toBe('7')

    wrapper.vm.assignedTo = '12'
    await wrapper.vm.handleAssign()
    expect(mocks.productionApi.assignAnomaly).toHaveBeenCalledWith(15, { assignedTo: 12 })
    wrapper.unmount()
  })
})
