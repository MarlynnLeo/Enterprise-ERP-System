import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { permission } from '@/directives/permission'
import Orders from '@/views/purchase/Orders.vue'
import ProcessingDetail from '@/views/purchase/ProcessingDetail.vue'
import ProcessingReceiptDetail from '@/views/purchase/ProcessingReceiptDetail.vue'
import EditCheck from '@/views/inventory/EditCheck.vue'
import ReportTrends from '@/views/quality/ReportTrends.vue'
import ReturnDetail from '@/views/sales/ReturnDetail.vue'
import Dashboard from '@/views/production/Dashboard.vue'

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), back: vi.fn(), go: vi.fn() },
  route: null,
  confirm: vi.fn(),
  toast: vi.fn(),
  purchaseApi: {
    getOrders: vi.fn(),
    getProcessingById: vi.fn(),
    updateProcessingStatus: vi.fn(),
    getProcessingReceipt: vi.fn(),
    updateProcessingReceiptStatus: vi.fn(),
    receiveProcessingReceiptWithInspection: vi.fn(),
  },
  inventoryApi: {
    getCheckDetail: vi.fn(),
    updateCheck: vi.fn(),
    getMaterials: vi.fn(),
    getMaterialStock: vi.fn(),
  },
  qualityApi: {
    getTrendAnalysis: vi.fn(),
  },
  salesApi: {
    getSalesReturn: vi.fn(),
  },
  productionApi: {
    getDashboardStatistics: vi.fn(),
    getProductionTasks: vi.fn(),
  },
}))

vi.mock('vue-router', () => ({
  useRouter: () => mocks.router,
  useRoute: () => mocks.route,
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ hasPermission: () => true }),
}))
vi.mock('@/api', () => ({
  purchaseApi: mocks.purchaseApi,
  inventoryApi: mocks.inventoryApi,
  qualityApi: mocks.qualityApi,
  salesApi: mocks.salesApi,
  productionApi: mocks.productionApi,
}))
vi.mock('@/components/icons/index.vue', () => ({ default: { template: '<span />' } }))
vi.mock('vant', async (original) => ({
  ...(await original()),
  showConfirmDialog: mocks.confirm,
  showToast: mocks.toast,
}))

let wrapper

beforeEach(() => {
  vi.clearAllMocks()
  mocks.route = reactive({ params: { id: '12' }, query: {} })
  mocks.confirm.mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

const mountPage = async (Component) => {
  wrapper = mount(Component, {
    global: {
      directives: { permission },
      mocks: { $router: mocks.router },
    },
  })
  await flushPromises()
  return wrapper
}

describe('Mobile audit remediation regressions', () => {
  test('Orders reads server-side statistics via UniversalListPage serverField and supports full order status tabs', async () => {
    mocks.purchaseApi.getOrders.mockResolvedValue({
      data: {
        list: [{ id: 1, orderNo: 'PO-1', supplierName: '供应商A', totalAmount: 100, status: 'partial_received' }],
        total: 15,
        statistics: { total: 15, pendingCount: 4, completedCount: 9 },
      },
    })

    await mountPage(Orders)
    const text = wrapper.text()
    expect(text).toContain('15')
    expect(text).toContain('4')
    expect(text).toContain('9')
    expect(text).toContain('部分收货')
  })

  test('ProcessingDetail maps pending and confirmed only to in_progress rather than jumping confirmed to completed', async () => {
    mocks.purchaseApi.getProcessingById.mockResolvedValue({
      data: { id: 12, processingNo: 'OUT-12', processingDate: '2026-11-20', expectedDeliveryDate: '2026-11-25', status: 'confirmed', materials: [], products: [] },
    })
    mocks.purchaseApi.updateProcessingStatus.mockResolvedValue({ data: {} })

    await mountPage(ProcessingDetail)
    const btn = wrapper.findAll('button').find((b) => b.text().includes('确认发料开始加工'))
    expect(btn).toBeDefined()
    expect(wrapper.text()).not.toContain('完成加工')

    await btn.trigger('click')
    await flushPromises()
    expect(mocks.purchaseApi.updateProcessingStatus).toHaveBeenCalledWith('12', 'in_progress')
  })

  test('ProcessingReceiptDetail supports arrival-with-inspection from pending and arrived->confirmed transition', async () => {
    mocks.purchaseApi.getProcessingReceipt.mockResolvedValue({
      data: {
        id: 12,
        receiptNo: 'OSR-12',
        processingNo: 'OUT-12',
        warehouseName: '成品仓',
        receiptDate: '2026-11-21',
        status: 'pending',
        items: [{ id: 1, productId: 88, productName: '外壳', expectedQuantity: 10, arrivedQuantity: 0, unitName: '个' }],
      },
    })
    mocks.purchaseApi.receiveProcessingReceiptWithInspection.mockResolvedValue({ data: { successCount: 1 } })

    await mountPage(ProcessingReceiptDetail)
    const arrivalBtn = wrapper.findAll('button').find((b) => b.text().includes('登记到货并送检'))
    expect(arrivalBtn).toBeDefined()
    await arrivalBtn.trigger('click')
    await flushPromises()

    const confirmBtn = wrapper.findAll('button').find((b) => b.text().includes('确认到货并下推来料检验'))
    expect(confirmBtn).toBeDefined()
    await confirmBtn.trigger('click')
    await flushPromises()

    expect(mocks.purchaseApi.receiveProcessingReceiptWithInspection).toHaveBeenCalledWith(
      '12',
      [{ productId: 88, receiveQuantity: 10 }],
      expect.stringContaining('outsourced-arrival:12:')
    )
  })

  test('EditCheck sends syncItems=true for draft checks and syncItems=false for in_progress checks', async () => {
    mocks.inventoryApi.getMaterials.mockResolvedValue({ data: { list: [], total: 0 } })
    mocks.inventoryApi.updateCheck.mockResolvedValue({ data: {} })
    mocks.inventoryApi.getCheckDetail.mockResolvedValueOnce({
      data: {
        id: 12,
        checkNo: 'CHK-12',
        checkDate: '2026-11-20',
        checkType: 'full',
        locationId: 2,
        locationName: '主仓',
        status: 'draft',
        items: [{ id: 1, materialId: 5, materialCode: 'M5', materialName: '钢板', bookQuantity: 10, actualQuantity: 9 }],
      },
    })

    await mountPage(EditCheck)
    await wrapper.findAll('button').find((b) => b.text().includes('保存盘点单')).trigger('click')
    await flushPromises()
    expect(mocks.inventoryApi.updateCheck).toHaveBeenLastCalledWith(12, expect.objectContaining({ syncItems: true }))

    wrapper.unmount()
    mocks.inventoryApi.getCheckDetail.mockResolvedValueOnce({
      data: {
        id: 12,
        checkNo: 'CHK-12',
        status: 'in_progress',
        items: [{ id: 1, materialId: 5, materialCode: 'M5', materialName: '钢板', bookQuantity: 10, actualQuantity: 9 }],
      },
    })
    await mountPage(EditCheck)
    await wrapper.findAll('button').find((b) => b.text().includes('保存盘点单')).trigger('click')
    await flushPromises()
    expect(mocks.inventoryApi.updateCheck).toHaveBeenLastCalledWith(12, expect.objectContaining({ syncItems: false }))
  })

  test('ReportTrends reads totalCount and ReturnDetail renders orderNo, returnReason and unitName', async () => {
    mocks.qualityApi.getTrendAnalysis.mockResolvedValue({
      data: [
        { period: '2026-11-20', totalCount: 12 },
        { period: '2026-11-21', count: 6 },
      ],
    })
    await mountPage(ReportTrends)
    expect(wrapper.text()).toContain('12')
    expect(wrapper.text()).toContain('6')

    wrapper.unmount()
    mocks.salesApi.getSalesReturn.mockResolvedValue({
      data: {
        id: 12,
        returnNo: 'SR-12',
        orderNo: 'SO-99',
        returnReason: '尺寸超差',
        status: 'pending',
        items: [{ materialName: '铜套', quantity: 3, unitName: '只' }],
      },
    })
    await mountPage(ReturnDetail)
    expect(wrapper.text()).toContain('SO-99')
    expect(wrapper.text()).toContain('尺寸超差')
    expect(wrapper.text()).toContain('3 只')
  })

  test('Dashboard computes real efficiency rates from getDashboardStatistics', async () => {
    mocks.productionApi.getDashboardStatistics.mockResolvedValue({
      data: {
        tasks: { total: 10, completed: 5, inProgress: 3, pending: 2 },
        processes: { total: 8, completed: 6 },
        plans: { total: 4, completed: 3 },
        production: { totalQuantity: 120, qualityRate: 95 },
      },
    })
    mocks.productionApi.getProductionTasks.mockResolvedValue({ data: { list: [] } })

    await mountPage(Dashboard)
    const text = wrapper.text()
    expect(text).toContain('50%')
    expect(text).toContain('75%')
    expect(text).toContain('95%')
  })
})
