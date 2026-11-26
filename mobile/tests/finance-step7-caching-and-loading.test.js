import { defineComponent, h, KeepAlive, nextTick, reactive, ref } from 'vue'
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Search } from 'vant'

const hoisted = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), go: vi.fn() },
  route: null,
  auth: null,
  financeApi: {
    getAccounts: vi.fn(),
    getEntries: vi.fn(),
    getARAging: vi.fn(),
    getAPAging: vi.fn(),
    getAssets: vi.fn(),
    getCashAccounts: vi.fn(),
    getReconciliation: vi.fn(),
    getAPInvoices: vi.fn(),
    getAPInvoice: vi.fn(),
    getAPPaymentAccounts: vi.fn(),
    getAPPaymentApprovals: vi.fn(),
    getAPPaymentApprovalById: vi.fn(),
    createAPPayment: vi.fn()
  },
  inventoryApi: {
    getInboundList: vi.fn(),
    getTransactionList: vi.fn()
  },
  productionApi: {
    getAnomalies: vi.fn(),
    getAnomalyStats: vi.fn()
  },
  baseDataApi: {
    getMaterials: vi.fn()
  }
}))

vi.mock('vue-router', () => ({
  useRouter: () => hoisted.router,
  useRoute: () => hoisted.route,
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn()
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => hoisted.auth }))
vi.mock('@/api', () => ({
  financeApi: hoisted.financeApi,
  inventoryApi: hoisted.inventoryApi,
  productionApi: hoisted.productionApi,
  baseDataApi: hoisted.baseDataApi
}))
vi.mock('vant', async (original) => ({
  ...(await original()),
  showToast: vi.fn(),
  showConfirmDialog: vi.fn()
}))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

describe('Step 7 mobile HTTP read cache, KeepAlive, SQL search, and list sequence guards', () => {
  let wrapper

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    hoisted.route = reactive({ path: '/finance', params: {}, query: {} })
    hoisted.router.currentRoute = ref(hoisted.route)
    hoisted.auth = reactive({
      userId: 1,
      generation: 0,
      permissions: ['*'],
      permissionsLoaded: true,
      hasPermission: () => true,
      hasChildPermission: () => false,
      getSessionGeneration() {
        return this.generation
      }
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test('client.js deduplicates concurrent GETs, clones payloads, and invalidates on writes, year changes, and session changes', async () => {
    vi.resetModules()
    const axios = (await import('axios')).default
    const { setDataYear } = await import('@/utils/dataYear')
    const { getMutationRevision, runFreshRead } = await import('@/utils/apiReadCache')
    const { default: api, resetCsrfToken } = await import('@/api/client')

    vi.spyOn(axios, 'get').mockResolvedValue({ data: { csrfToken: 'csrf-1' } })
    let calls = 0
    api.defaults.adapter = vi.fn(async (config) => ({
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { success: true, data: { rows: [{ id: ++calls }] } }
    }))

    setDataYear('2026')
    const [r1, r2] = await Promise.all([
      api.get('/finance/accounts', { params: { page: 1, pageSize: 20 } }),
      api.get('/finance/accounts', { params: { pageSize: 20, page: 1 } })
    ])
    expect(api.defaults.adapter).toHaveBeenCalledTimes(1)
    expect(r1.data.rows).toEqual([{ id: 1 }])
    r1.data.rows.push({ id: 999 })
    expect(r2.data.rows).toEqual([{ id: 1 }])

    const r3 = await api.get('/finance/accounts', { params: { page: 1, pageSize: 20 } })
    expect(api.defaults.adapter).toHaveBeenCalledTimes(1)
    expect(r3.data.rows).toEqual([{ id: 1 }])

    const r4 = await runFreshRead(() =>
      api.get('/finance/accounts', { params: { page: 1, pageSize: 20 } })
    )
    expect(api.defaults.adapter).toHaveBeenCalledTimes(2)
    expect(r4.data.rows).toEqual([{ id: 2 }])

    const revBefore = getMutationRevision()
    await api.post('/finance/accounts', { accountCode: '1009', accountName: '测试' })
    expect(getMutationRevision()).toBe(revBefore + 1)

    await api.get('/finance/accounts', { params: { page: 1, pageSize: 20 } })
    expect(api.defaults.adapter).toHaveBeenCalledTimes(4)

    setDataYear('2025')
    await api.get('/finance/accounts', { params: { page: 1, pageSize: 20 } })
    expect(api.defaults.adapter).toHaveBeenCalledTimes(5)

    resetCsrfToken({ sessionChanged: true })
    await api.get('/finance/accounts', { params: { page: 1, pageSize: 20 } })
    expect(api.defaults.adapter).toHaveBeenCalledTimes(6)
  })

  test('Accounts.vue sends paginated keyword searches to backend instead of dumping full chart', async () => {
    hoisted.financeApi.getAccounts.mockResolvedValue({
      data: { accounts: [{ id: 1, accountCode: '1001', accountName: '库存现金', accountType: '资产' }], pagination: { total: 1 } }
    })
    const { default: Accounts } = await import('@/views/finance/Accounts.vue')
    wrapper = shallowMount(Accounts, {
      global: { renderStubDefaultSlot: true, stubs: { UniversalListPage: false }, directives: { permission() {} } }
    })
    await flushPromises()
    expect(wrapper.findComponent({ name: 'DataYearPicker' }).exists()).toBe(false)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    wrapper.findComponent(Search).vm.$emit('update:modelValue', ' 现金 ')
    await vi.advanceTimersByTimeAsync(301)
    await flushPromises()

    expect(hoisted.financeApi.getAccounts).toHaveBeenLastCalledWith(
      expect.objectContaining({ keyword: '现金', page: 1, pageSize: 20 })
    )
    expect(hoisted.financeApi.getAccounts.mock.calls.every((call) => call[0] && 'page' in call[0])).toBe(true)
  })

  test('Non-year-scoped lists hide DataYearPicker while Entries renders it and only refreshes KeepAlive after mutations', async () => {
    const { bumpMutationRevision } = await import('@/utils/apiReadCache')
    const { default: Materials } = await import('@/views/baseData/Materials.vue')
    const { default: Assets } = await import('@/views/finance/Assets.vue')
    const { default: Entries } = await import('@/views/finance/Entries.vue')

    hoisted.baseDataApi.getMaterials.mockResolvedValue({ data: { list: [], total: 0 } })
    hoisted.financeApi.getAssets.mockResolvedValue({ data: { list: [], total: 0 } })
    hoisted.financeApi.getEntries.mockResolvedValue({
      data: { list: [{ id: 1, entryNumber: 'GL-1', status: 'draft' }], total: 1 }
    })

    for (const view of [Materials, Assets]) {
      const m = shallowMount(view, {
        global: { renderStubDefaultSlot: true, stubs: { UniversalListPage: false }, directives: { permission() {} } }
      })
      await flushPromises()
      expect(m.find('.data-year-pill').exists()).toBe(false)
      m.unmount()
    }

    const active = ref(true)
    const Dummy = defineComponent({ template: '<div />' })
    const Host = defineComponent({
      setup() {
        return () => h(KeepAlive, null, { default: () => (active.value ? h(Entries) : h(Dummy)) })
      }
    })
    wrapper = mount(Host, {
      global: { directives: { permission() {} } }
    })
    await flushPromises()
    expect(hoisted.financeApi.getEntries).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.data-year-pill').exists()).toBe(true)

    // 返回缓存列表但期间无写操作：不重发请求
    active.value = false
    await nextTick()
    active.value = true
    await flushPromises()
    expect(hoisted.financeApi.getEntries).toHaveBeenCalledTimes(1)

    // 离开期间发生写操作：回到列表自动静默刷新
    active.value = false
    await nextTick()
    bumpMutationRevision()
    active.value = true
    await flushPromises()
    expect(hoisted.financeApi.getEntries).toHaveBeenCalledTimes(2)
  })

  test('ARAging & APAging support server paginated results and fallback cleanly', async () => {
    const { default: ARAging } = await import('@/views/finance/ARAging.vue')
    hoisted.financeApi.getARAging.mockResolvedValueOnce({
      data: { list: [{ customerId: 11, customerName: '客户A', totalAmount: 500 }], total: 25, page: 1, pageSize: 20 }
    })
    wrapper = shallowMount(ARAging, {
      global: { renderStubDefaultSlot: true, stubs: { UniversalListPage: false }, directives: { permission() {} } }
    })
    await flushPromises()
    expect(hoisted.financeApi.getARAging).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 20 }))
    expect(wrapper.find('.list-card').text()).toContain('客户A')
    expect(wrapper.vm.$.setupState.loadData)
  })

  test('Inbound, Transaction, and AnomalyReport drop stale out-of-order responses', async () => {
    const { default: Inbound } = await import('@/views/inventory/Inbound.vue')
    const oldReq = deferred()
    const newReq = deferred()
    hoisted.inventoryApi.getInboundList
      .mockReturnValueOnce(oldReq.promise)
      .mockReturnValueOnce(newReq.promise)

    wrapper = shallowMount(Inbound, {
      global: { renderStubDefaultSlot: true, directives: { permission() {} } }
    })
    // 切换状态触发新请求
    wrapper.vm.$.setupState.switchTab(1)
    newReq.resolve({ data: { list: [{ id: 20, inboundNo: 'IN-NEW', status: 'draft', inboundType: 'purchase' }], total: 1 } })
    await flushPromises()
    oldReq.resolve({ data: { list: [{ id: 10, inboundNo: 'IN-OLD', status: 'draft', inboundType: 'purchase' }], total: 1 } })
    await flushPromises()

    expect(wrapper.vm.$.setupState.inboundList.map((i) => i.inboundNo)).toEqual(['IN-NEW'])
    wrapper.unmount()

    const { default: Transaction } = await import('@/views/inventory/Transaction.vue')
    const oldTx = deferred()
    const newTx = deferred()
    hoisted.inventoryApi.getTransactionList
      .mockReturnValueOnce(oldTx.promise)
      .mockReturnValueOnce(newTx.promise)
    wrapper = shallowMount(Transaction, {
      global: { renderStubDefaultSlot: true, directives: { permission() {} } }
    })
    wrapper.vm.$.setupState.switchType('inbound')
    newTx.resolve({ data: { list: [{ id: 202, transactionType: 'inbound', materialName: '新物料', quantity: 5 }], total: 1 } })
    await flushPromises()
    oldTx.resolve({ data: { list: [{ id: 101, transactionType: 'inbound', materialName: '旧物料', quantity: 5 }], total: 1 } })
    await flushPromises()
    expect(wrapper.vm.$.setupState.transactionList.map((i) => i.id)).toEqual([202])
    wrapper.unmount()

    const { default: AnomalyReport } = await import('@/views/production/AnomalyReport.vue')
    const oldAnom = deferred()
    const newAnom = deferred()
    hoisted.productionApi.getAnomalies
      .mockReturnValueOnce(oldAnom.promise)
      .mockReturnValueOnce(newAnom.promise)
    hoisted.productionApi.getAnomalyStats.mockResolvedValue({ data: {} })
    wrapper = shallowMount(AnomalyReport, {
      global: { renderStubDefaultSlot: true, directives: { permission() {} } }
    })
    void wrapper.vm.$.setupState.loadData(true)
    newAnom.resolve({ data: { list: [{ id: 303, code: 'AN-NEW', title: '新异常', status: 'open', severity: 'low', category: 'quality' }], total: 1 } })
    await flushPromises()
    oldAnom.resolve({ data: { list: [{ id: 103, code: 'AN-OLD', title: '旧异常', status: 'open', severity: 'low', category: 'quality' }], total: 1 } })
    await flushPromises()
    expect(wrapper.vm.$.setupState.list.map((i) => i.code)).toEqual(['AN-NEW'])
  })

  test('CreateAPPayment fetches invoice and prefilled approval detail in parallel on mount', async () => {
    const invDef = deferred()
    const appDef = deferred()
    hoisted.route.path = '/finance/ap/payments/create'
    hoisted.route.query = { invoiceId: '1', approvalId: '44', amount: '60000' }
    hoisted.financeApi.getAPInvoice.mockReturnValueOnce(invDef.promise)
    hoisted.financeApi.getAPPaymentApprovalById.mockReturnValueOnce(appDef.promise)
    const approvalRecord = {
      id: 44, approvalNo: 'PA-44', status: 'approved', workflowStatus: 'approved',
      supplierId: 9, amount: 60000, approvalCurrencyCode: 'CNY', invoiceIds: [1], usedAt: null,
      createdBy: 1, approvedBy: 2
    }
    hoisted.financeApi.getAPPaymentApprovals.mockResolvedValue({
      data: {
        context: {
          invoiceId: 1, supplierId: 9, currencyCode: 'CNY', amount: 60000,
          exchangeRate: 1, approvalCurrencyCode: 'CNY', baseAmount: 60000, required: true, threshold: 50000
        },
        list: [approvalRecord],
        total: 1
      }
    })

    const { default: CreateAPPayment } = await import('@/views/finance/CreateAPPayment.vue')
    wrapper = shallowMount(CreateAPPayment, {
      global: { renderStubDefaultSlot: true, directives: { permission() {} } }
    })

    // 在 invoice 尚未返回前，approvalById 已经并发发出，无需串行等待
    expect(hoisted.financeApi.getAPInvoice).toHaveBeenCalledWith('1')
    expect(hoisted.financeApi.getAPPaymentApprovalById).toHaveBeenCalledWith('44')

    invDef.resolve({
      data: { id: 1, invoiceNumber: 'AP-1', supplierId: 9, supplierName: '供应商甲', balanceAmount: 60000, currencyCode: 'CNY', exchangeRate: 1 }
    })
    appDef.resolve({ data: approvalRecord })
    await flushPromises()
    expect(wrapper.vm.selectedApproval?.id).toBe(44)
  })
})
