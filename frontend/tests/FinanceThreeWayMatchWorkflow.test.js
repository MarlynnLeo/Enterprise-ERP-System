import { createPinia } from 'pinia'
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import ThreeWayMatch from '@/views/finance/ap/ThreeWayMatch.vue'
import ARInvoiceForm from '@/views/finance/ar/components/InvoiceFormDialog.vue'
import APInvoiceForm from '@/views/finance/ap/components/InvoiceFormDialog.vue'
import { permission } from '@/directives/permission'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  api: Object.fromEntries(['listThreeWayMatches', 'getThreeWayMatch', 'createThreeWayMatchFromReceipt',
    'updateThreeWayMatchLines', 'confirmThreeWayMatch', 'cancelThreeWayMatch'].map(name => [name, vi.fn()])),
  receipts: vi.fn(), auth: vi.fn(), confirm: vi.fn(),
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/api/purchase', () => ({ purchaseApi: { getReceipts: mocks.receipts } }))
vi.mock('@/api', () => ({ financeApi: { settings: { getOptions: async () => ({ data: {} }) } } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: mocks.auth }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const fixture = (status = 'matched') => ({ id: 7, matchNo: 'APM-7', receiptNo: 'PR-8', supplierName: '供应商甲',
  receiptAmount: 100, invoiceAmount: 100, amountVariance: 0, status, matchResult: 'within_tolerance',
  items: [{ id: 71, materialId: 501, materialCode: 'M501', materialName: '测试物料', poQty: 10,
    receiptQty: 5, invoiceQty: 5, invoicePrice: 20, qtyVariance: 0, amountVariance: 0, withinTolerance: true }],
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper, auth
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const doubleClick = async (scope, label) => {
  const target = button(scope, label)
  expect(target, label).toBeDefined()
  target.element.click(); target.element.click()
  await flushPromises()
}
const open = async (component = ThreeWayMatch, props = {}) => {
  wrapper = mount(component, { props, global: {
    plugins: [createPinia()], stubs: financeStubs, directives: { ...financeDirectives, permission },
  } })
  await flushPromises()
}
const selectMatch = async () => {
  await wrapper.get('[data-column="匹配单号"] [data-row="0"] span').trigger('click')
  await flushPromises()
}
const actions = () => wrapper.get('.journal-actions')
const detail = () => wrapper.get('[data-dialog="匹配明细"]')

beforeEach(() => {
  auth = reactive({ permissionsLoaded: true, permissions: ['finance:ap:view', 'finance:ap:create', 'finance:ap:update'],
    hasPermission(code) { return this.permissions.includes(code) }, hasChildPermission: () => false })
  mocks.auth.mockReturnValue(auth)
  Object.values(mocks.api).forEach(mock => mock.mockReset().mockResolvedValue({ data: fixture() }))
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.api.listThreeWayMatches.mockResolvedValue({ data: { list: [fixture()], total: 1 } })
  mocks.receipts.mockReset().mockResolvedValue({ data: { list: [{ id: 8, receiptNo: 'PR-8', supplierName: '供应商甲', totalAmount: 100 }], total: 1 } })
  mocks.confirm.mockReset().mockResolvedValue('confirm')
})
afterEach(() => wrapper?.unmount())

test('新建匹配加载可选入库单，缺少入库单时拦截，创建失败可保留输入重试且同步双击只写一次', async () => {
  await open()
  await clickButton(actions(), '新建匹配')
  expect(mocks.receipts).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 30, status: 'completed', keyword: undefined })
  const form = wrapper.get('[data-dialog="从入库单创建三单匹配"]')
  await clickButton(form, '创建')
  expect(mocks.api.createThreeWayMatchFromReceipt).not.toHaveBeenCalled()
  expect(mocks.message.warning).toHaveBeenCalledWith('请选择入库单')
  await fillField(form, '入库单', 8)
  await fillField(form, '供应商票号', 'SUP-123')
  const pending = deferred()
  mocks.api.createThreeWayMatchFromReceipt.mockReturnValueOnce(pending.promise)
  await doubleClick(form, '创建')
  expect(mocks.api.createThreeWayMatchFromReceipt).toHaveBeenCalledExactlyOnceWith(8, { supplierInvoiceNumber: 'SUP-123' })
  expect(button(form, '取消').element.disabled).toBe(true)
  pending.reject(new Error('创建连接失败'))
  await flushPromises()
  expect(form.get('[data-field="供应商票号"] input').element.value).toBe('SUP-123')
  expect(button(form, '取消').element.disabled).toBe(false)
  await clickButton(form, '创建')
  expect(mocks.api.createThreeWayMatchFromReceipt).toHaveBeenCalledTimes(2)
  expect(wrapper.find('[data-dialog="从入库单创建三单匹配"]').exists()).toBe(false)
})

test('调发票保留HTTP驼峰字段并把用户修改的数量、单价写进服务契约，失败后可重试', async () => {
  await open(); await selectMatch(); await clickButton(actions(), '调发票')
  expect(detail().get('[data-column="物料"]').text()).toContain('M501')
  expect(detail().get('[data-column="发票数量"] input').element.value).toBe('5')
  expect(detail().get('[data-column="发票单价"] input').element.value).toBe('20')
  await detail().get('[data-column="发票数量"] input').setValue('6')
  await detail().get('[data-column="发票单价"] input').setValue('21.5')
  const pending = deferred()
  mocks.api.updateThreeWayMatchLines.mockReturnValueOnce(pending.promise)
  await doubleClick(detail(), '保存发票量价')
  const payload = { lines: [{ id: 71, material_id: 501, invoice_qty: 6, invoice_price: 21.5 }] }
  expect(mocks.api.updateThreeWayMatchLines).toHaveBeenCalledExactlyOnceWith(7, payload)
  expect(button(detail(), '关闭').element.disabled).toBe(true)
  pending.reject(new Error('保存失败')); await flushPromises()
  expect(detail().get('[data-column="发票数量"] input').element.value).toBe('6')
  await clickButton(detail(), '保存发票量价')
  expect(mocks.api.updateThreeWayMatchLines.mock.calls).toEqual([[7, payload], [7, payload]])
  expect(button(detail(), '保存发票量价')).toBeUndefined()
})

test('空白数量阻止保存，关闭调价弹窗不会写入', async () => {
  await open(); await selectMatch(); await clickButton(actions(), '调发票')
  await detail().get('[data-column="发票数量"] input').setValue('')
  await clickButton(detail(), '保存发票量价')
  expect(mocks.api.updateThreeWayMatchLines).not.toHaveBeenCalled()
  expect(mocks.message.warning).toHaveBeenCalledWith('请填写有效的发票数量和单价')
  await clickButton(detail(), '关闭')
  expect(mocks.api.updateThreeWayMatchLines).not.toHaveBeenCalled()
  expect(wrapper.find('[data-dialog="匹配明细"]').exists()).toBe(false)
})

test.each(['cancel', 'close'])('确认框%s不写入、不报错并恢复按钮，详情仍可继续操作', async cancelAction => {
  mocks.confirm.mockRejectedValueOnce(cancelAction)
  await open(); await selectMatch(); await clickButton(actions(), '查看明细')
  await clickButton(detail(), '确认匹配')
  expect(mocks.api.confirmThreeWayMatch).not.toHaveBeenCalled()
  expect(mocks.message.error).not.toHaveBeenCalled()
  expect(button(detail(), '确认匹配').element.disabled).toBe(false)
  await clickButton(detail(), '确认匹配')
  expect(mocks.api.confirmThreeWayMatch).toHaveBeenCalledExactlyOnceWith(7, {})
  expect(wrapper.find('[data-dialog="匹配明细"]').exists()).toBe(false)
})

test.each(['matched', 'variance'])('%s确认从确认框开始加锁，同步双击只弹一次且正确传递强制标志', async status => {
  const row = fixture(status)
  mocks.api.listThreeWayMatches.mockResolvedValue({ data: { list: [row], total: 1 } })
  const pending = deferred()
  mocks.confirm.mockReturnValueOnce(pending.promise)
  await open(); await selectMatch(); await doubleClick(actions(), '确认匹配')
  expect(mocks.confirm).toHaveBeenCalledOnce()
  expect(mocks.api.confirmThreeWayMatch).not.toHaveBeenCalled()
  expect(button(actions(), '取消匹配').element.disabled).toBe(true)
  pending.resolve('confirm'); await flushPromises()
  expect(mocks.api.confirmThreeWayMatch).toHaveBeenCalledExactlyOnceWith(7, status === 'variance' ? { forceVariance: true } : {})
  expect(button(actions(), '确认匹配').element.disabled).toBe(false)
})

test('取消匹配同样从确认框开始加锁，取消关闭与请求失败后都可继续操作', async () => {
  mocks.confirm.mockRejectedValueOnce('cancel')
  await open(); await selectMatch(); await clickButton(actions(), '取消匹配')
  expect(mocks.api.cancelThreeWayMatch).not.toHaveBeenCalled()
  expect(mocks.message.error).not.toHaveBeenCalled()
  const pending = deferred()
  mocks.confirm.mockReturnValueOnce(pending.promise)
  mocks.api.cancelThreeWayMatch.mockRejectedValueOnce(new Error('取消失败'))
  await doubleClick(actions(), '取消匹配')
  expect(mocks.confirm).toHaveBeenCalledTimes(2)
  expect(button(actions(), '确认匹配').element.disabled).toBe(true)
  pending.resolve('confirm'); await flushPromises()
  expect(mocks.api.cancelThreeWayMatch).toHaveBeenCalledExactlyOnceWith(7, { reason: '用户取消' })
  expect(button(actions(), '取消匹配').element.disabled).toBe(false)
  await clickButton(actions(), '取消匹配')
  expect(mocks.api.cancelThreeWayMatch).toHaveBeenCalledTimes(2)
})

test('只读权限隐藏新建与修改入口，详情不暴露确认或调价按钮', async () => {
  auth.permissions = ['finance:ap:view']
  await open(); await selectMatch()
  for (const label of ['从入库单创建', '新建匹配', '调发票', '确认匹配', '取消匹配']) {
    expect(button(wrapper, label).isVisible()).toBe(false)
  }
  await clickButton(actions(), '查看明细')
  expect(button(detail(), '确认匹配').isVisible()).toBe(false)
  expect(button(detail(), '调发票').isVisible()).toBe(false)
})

test.each([
  { kind: 'ar', component: ARInvoiceForm }, { kind: 'ap', component: APInvoiceForm },
])('$kind发票新建与编辑使用各自权限新增及删除明细', async ({ kind, component }) => {
  auth.permissions = [`finance:${kind}:create`]
  const form = reactive({ id: null, items: [{ quantity: 1, unitPrice: 10, amount: 10 }], taxRate: 0.13, currencyCode: 'CNY' })
  await open(component, { modelValue: true, form })
  expect(button(wrapper, '添加明细项').isVisible()).toBe(true)
  expect(button(wrapper, '删除').isVisible()).toBe(true)
  await clickButton(wrapper, '添加明细项')
  expect(form.items).toHaveLength(2)
  await clickButton(wrapper, '删除')
  expect(form.items).toHaveLength(1)
  form.id = 7
  await flushPromises()
  expect(button(wrapper, '添加明细项').attributes('data-permission-denied')).toBe('true')
  expect(button(wrapper, '删除').attributes('data-permission-denied')).toBe('true')
  auth.permissions = [`finance:${kind}:update`]
  await flushPromises()
  expect(button(wrapper, '添加明细项').attributes('data-permission-denied')).toBeUndefined()
  expect(button(wrapper, '删除').attributes('data-permission-denied')).toBeUndefined()
  await clickButton(wrapper, '添加明细项')
  expect(form.items).toHaveLength(2)
})
