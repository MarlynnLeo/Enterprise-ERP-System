import { createPinia, setActivePinia } from 'pinia'
import { nextTick, reactive } from 'vue'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useDictionaryStore, watchAuthenticatedDictionary } from '@/stores/dictionary'
import { systemApi } from '@/api/system'

vi.mock('@/api/system', () => ({
  systemApi: {
    getBusinessTypeDictionary: vi.fn(),
  },
}))

import {
  EQUIPMENT_STATUS,
  PURCHASE_STATUS,
  WAREHOUSE_TYPES,
  getFinanceInvoiceStatusText,
  getInboundOutboundStatusColor,
  getInboundOutboundStatusText,
  getInventoryInboundTypeColor,
  getInventoryInboundTypeText,
  getPurchaseStatusText,
  getReplacementStatusText,
  getReworkStatusText,
  getScrapStatusText,
  getTaxInvoiceStatusText,
} from '@/constants/systemConstants'

describe('business type dictionary rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    const store = useDictionaryStore()
    store.groups = {
      inventory_transaction: [
        { code: 'purchase_inbound', name: '采购收货入库', tagType: 'primary' },
      ],
      inbound_outbound_status: [
        { code: 'draft', name: '待确认草稿', tagType: 'warning' },
        { code: 'completed', name: '已入库', tagType: 'success' },
      ],
    }
    store.isLoaded = true
  })

  test('maps legacy inbound document codes to configured inventory transaction entries', () => {
    expect(getInventoryInboundTypeText('Purchase')).toBe('采购收货入库')
    expect(getInventoryInboundTypeColor('Purchase')).toBe('primary')
  })

  test('matches configured status codes without case sensitivity', () => {
    expect(getInboundOutboundStatusText('Draft')).toBe('待确认草稿')
    expect(getInboundOutboundStatusColor('Draft')).toBe('warning')
    expect(getInboundOutboundStatusText('Completed')).toBe('已入库')
    expect(getInboundOutboundStatusColor('Completed')).toBe('success')
  })

  test('uses Chinese baseline labels before the dictionary request finishes and never fabricates Title-Case English', async () => {
    const store = useDictionaryStore()
    store.groups = {}
    store.isLoaded = false
    await nextTick()

    expect(getInboundOutboundStatusText('Draft')).toBe('草稿')
    expect(getInboundOutboundStatusColor('Cancelled')).toBe('danger')
    expect(getPurchaseStatusText('received')).toBe('已收货')
    expect(getPurchaseStatusText('inspecting')).toBe('检验中')
    expect(getPurchaseStatusText('inspected')).toBe('检验完成')
    expect(getPurchaseStatusText('warehousing')).toBe('入库中')
    expect(getReplacementStatusText('pending')).toBe('待收货')
    expect(getReworkStatusText('in_progress')).toBe('进行中')
    expect(getScrapStatusText('rejected')).toBe('已驳回')
    expect(getTaxInvoiceStatusText('uncertified')).toBe('未认证')
    expect(getFinanceInvoiceStatusText('部分付款', 'ar')).toBe('部分收款')
    expect(getFinanceInvoiceStatusText('已付款', 'ap')).toBe('已付款')
    expect(WAREHOUSE_TYPES.warehouse).toBe('仓库')
    expect(PURCHASE_STATUS.received).toBe('已收货')
    expect(EQUIPMENT_STATUS.repair).toBe('故障维修')
    expect(getInboundOutboundStatusText('custom_unregistered_code')).toBe('custom_unregistered_code')
  })

  test('deduplicates concurrent fetchDictionary calls and resolves all awaiters together', async () => {
    const store = useDictionaryStore()
    store.resetForSession()

    let resolveApi
    systemApi.getBusinessTypeDictionary.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveApi = resolve
      })
    )

    const p1 = store.fetchDictionary()
    const p2 = store.fetchDictionary()
    expect(systemApi.getBusinessTypeDictionary).toHaveBeenCalledTimes(1)

    resolveApi({
      data: [{ groupCode: 'purchase_status', code: 'received', name: '已到货签收', tagType: 'success' }],
    })
    await Promise.all([p1, p2])

    expect(store.isLoaded).toBe(true)
    expect(getPurchaseStatusText('received')).toBe('已到货签收')
  })

  test('watchAuthenticatedDictionary loads dictionary on Cookie session restore and resets on logout', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const authState = reactive({ isAuthenticated: false, user: null })

    systemApi.getBusinessTypeDictionary.mockResolvedValue({
      data: [{ groupCode: 'warehouse_type', code: 'warehouse', name: '中心仓', tagType: 'primary' }],
    })

    const stop = watchAuthenticatedDictionary(pinia, authState)
    const dictStore = useDictionaryStore(pinia)
    expect(dictStore.isLoaded).toBe(false)

    // 模拟 HttpOnly Cookie 会话探测恢复成功
    authState.user = { id: 7, username: 'planner' }
    authState.isAuthenticated = true
    await nextTick()
    await Promise.resolve()
    await Promise.resolve()

    expect(systemApi.getBusinessTypeDictionary).toHaveBeenCalledTimes(1)
    expect(dictStore.isLoaded).toBe(true)
    expect(dictStore.getText('warehouse_type', 'warehouse')).toBe('中心仓')

    // 模拟退出登录
    authState.isAuthenticated = false
    authState.user = null
    await nextTick()
    expect(dictStore.isLoaded).toBe(false)
    expect(dictStore.groups).toEqual({})

    stop()
  })
})
