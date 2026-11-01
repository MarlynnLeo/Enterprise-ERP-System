import { reactive } from 'vue'
import dayjs from 'dayjs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { Button, Search } from 'vant'
import Assets from '@/views/finance/Assets.vue'
import AssetDetail from '@/views/finance/AssetDetail.vue'
import FinanceHome from '@/views/finance/Index.vue'
import APAging from '@/views/finance/APAging.vue'

const state = vi.hoisted(() => ({ auth: null, push: vi.fn(), api: Object.fromEntries([
  'getAssets', 'getAssetById', 'getBalanceSheet', 'getIncomeStatement', 'getAPAging',
].map(name => [name, vi.fn()])) }))
vi.mock('@/api', () => ({ financeApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: state.push, back: vi.fn() }),
  useRoute: () => ({ params: { id: 7 }, query: {} }),
}))
const balance = {
  summary: { assetsTotal: 1234, liabilitiesTotal: 234, equityTotal: 1000, isBalanced: true, balanceDifference: 0 },
  assets: { title: '资产', totalAmount: 1234, items: [] },
  liabilities: { title: '负债', totalAmount: 234, items: [] },
  equity: { title: '权益', totalAmount: 1000, items: [] },
}
const income = [
  { code: 'INCOME', name: '营业收入', amount: 900, children: [] },
  { code: 'COST', name: '营业成本', amount: -400, children: [] },
  { code: 'EXPENSE', name: '营业费用', amount: -200, children: [] },
  { code: 'NET_INCOME', name: '净利润', amount: 300, isCalculated: true },
]
const asset = { id: 7, assetName: '生产设备', assetCode: 'FA-007', originalValue: '12500.50',
  accumulatedDepreciation: '2500.25', netValue: '10000.25', salvageRate: 5,
  purchaseDate: '2026-06-01', usefulLife: 10, depreciationMethod: 'straight_line', status: 'in_use' }
let wrapper
beforeEach(() => {
  Object.values(state.api).forEach(mock => mock.mockReset())
  state.push.mockReset()
  state.auth = reactive({ allowed: true, hasPermission() { return this.allowed }, hasChildPermission: () => false })
  state.api.getAssets.mockResolvedValue({ data: { list: [asset], total: 1 } })
  state.api.getAssetById.mockResolvedValue({ data: asset })
  state.api.getBalanceSheet.mockResolvedValue({ data: balance })
  state.api.getIncomeStatement.mockResolvedValue({ data: income })
  state.api.getAPAging.mockResolvedValue({ data: { data: [{ supplierId: 18, supplierName: '供应商甲', totalAmount: 2300,
    within30Days: 800, over90Days: 1500 }], reportDate: '2026-10-23' } })
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers() })
const open = async component => {
  wrapper = shallowMount(component, { global: {
    renderStubDefaultSlot: true, directives: { permission() {} },
    stubs: { UniversalListPage: false, ModuleIndexPage: false },
  } })
  await flushPromises()
}
const stats = () => wrapper.findAll('.stat-num').map(node => node.text())

test('camel asset cards display actual values, preserve zero, and show missing values explicitly', async () => {
  state.api.getAssets.mockResolvedValueOnce({ data: { list: [asset, { ...asset, id: 8, originalValue: 0, netValue: null }], total: 2 } })
  await open(Assets)
  const cards = wrapper.findAll('.list-card')
  expect(cards[0].text()).toContain('FA-007')
  expect(cards[0].text()).toContain('¥12,500.50')
  expect(cards[0].text()).toContain('¥10,000.25')
  expect(cards[1].text()).toContain('原值¥0.00')
  expect(cards[1].text()).toContain('净值—')
  await cards[0].trigger('click')
  expect(state.push).toHaveBeenCalledWith('/finance/assets/7')
})

test('asset details consume the same camel DTO including depreciation, dates and salvage rate', async () => {
  await open(AssetDetail)
  expect(wrapper.findAll('.amount-value').map(node => node.text())).toEqual(['¥12,500.50', '¥2,500.25', '¥10,000.25', '5%'])
  expect(wrapper.text()).toContain('FA-007')
  expect(wrapper.text()).toContain('2026-06-01')
  expect(wrapper.text()).toContain('10 年')
  expect(state.api.getAssetById).toHaveBeenCalledWith(7)
})

test('asset detail distinguishes a real zero amount from absent amount fields', async () => {
  state.api.getAssetById.mockResolvedValueOnce({ data: { id: 7, assetName: '零值设备', originalValue: 0, netValue: null } })
  await open(AssetDetail)
  expect(wrapper.findAll('.amount-value').map(node => node.text())).toEqual(['¥0.00', '—', '—', '—'])
})

test('home requests valid month dates and renders report totals including both costs and expenses', async () => {
  await open(FinanceHome)
  expect(stats()).toEqual(['¥1,234', '¥900', '¥600', '¥300'])
  const today = dayjs()
  expect(state.api.getBalanceSheet).toHaveBeenCalledWith({ reportDate: today.format('YYYY-MM-DD'), unit: 1 })
  expect(state.api.getIncomeStatement).toHaveBeenCalledWith({ startDate: today.startOf('month').format('YYYY-MM-DD'), endDate: today.format('YYYY-MM-DD'), unit: 1 })
  expect(wrapper.text()).toContain('本月成本费用')
})

test('home retains a successful report when another fails and retries without fabricating zero', async () => {
  state.api.getBalanceSheet.mockRejectedValueOnce(new Error('offline'))
  await open(FinanceHome)
  expect(stats()).toEqual(['—', '¥900', '¥600', '¥300'])
  expect(wrapper.get('[role="status"]').text()).toContain('总资产统计加载失败')
  wrapper.findComponent(Button).vm.$emit('click')
  await flushPromises()
  expect(stats()).toEqual(['¥1,234', '¥900', '¥600', '¥300'])
  expect(wrapper.find('[role="status"]').exists()).toBe(false)
})

test('malformed income report leaves its totals unavailable while a genuine zero remains zero', async () => {
  state.api.getBalanceSheet.mockResolvedValueOnce({ data: { ...balance, summary: { ...balance.summary, assetsTotal: 0 } } })
  state.api.getIncomeStatement.mockResolvedValueOnce({ data: {} })
  await open(FinanceHome)
  expect(stats()).toEqual(['¥0', '—', '—', '—'])
  expect(wrapper.get('[role="status"]').text()).toContain('本月经营统计加载失败')
})

test('home with no report permission displays its state and makes no report requests', async () => {
  state.auth.allowed = false
  await open(FinanceHome)
  expect(stats()).toEqual([])
  expect(wrapper.text()).toContain('当前账号无财务报表查看权限')
  expect(state.api.getBalanceSheet).not.toHaveBeenCalled()
  expect(state.api.getIncomeStatement).not.toHaveBeenCalled()
})

test('a late home response cannot overwrite a newer refresh', async () => {
  let resolveOld
  state.api.getBalanceSheet.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
  await open(FinanceHome)
  expect(wrapper.text()).toContain('正在加载财务统计')
  await wrapper.vm.getFinanceStatistics()
  resolveOld({ data: { ...balance, summary: { ...balance.summary, assetsTotal: 99 } } })
  await flushPromises()
  expect(stats()[0]).toBe('¥1,234')
})

test('AP aging extracts backend data rows, searches by supplierName and opens supplier invoices', async () => {
  await open(APAging)
  const card = wrapper.get('.list-card')
  expect(card.text()).toContain('供应商甲')
  expect(card.text()).toContain('¥2,300.00')
  await card.trigger('click')
  expect(state.push).toHaveBeenCalledWith('/finance/ap/invoices?supplierId=18')
  vi.useFakeTimers()
  wrapper.findComponent(Search).vm.$emit('update:modelValue', '  供应商甲  ')
  await vi.advanceTimersByTimeAsync(301)
  await flushPromises()
  expect(state.api.getAPAging).toHaveBeenLastCalledWith(expect.objectContaining({ supplierName: '供应商甲' }))
  expect(state.api.getAPAging.mock.lastCall[0]).not.toHaveProperty('search')
})
