import { reactive, ref } from 'vue'
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, showConfirmDialog, showToast } from 'vant'
import CreateAPPayment from '@/views/finance/CreateAPPayment.vue'
import APPaymentApprovals from '@/views/finance/APPaymentApprovals.vue'
import APPaymentApprovalDetail from '@/views/finance/APPaymentApprovalDetail.vue'
import APPaymentDetail from '@/views/finance/APPaymentDetail.vue'
import { permission } from '@/directives/permission'
import { apApprovalContextResponse, apPayWithPricePermissions } from './helpers/apPaymentApprovalFixture'

const state = vi.hoisted(() => ({ auth: null, route: null,
  router: { push: vi.fn(), replace: vi.fn(), back: vi.fn(), go: vi.fn() },
  api: Object.fromEntries(['getAPInvoices', 'getAPInvoice', 'getAPPaymentAccounts', 'createAPPayment', 'getAPPaymentById',
    'getAPPaymentApprovals', 'getAPPaymentApprovalById', 'createAPPaymentApproval', 'approveAPPaymentApproval', 'rejectAPPaymentApproval'].map(name => [name, vi.fn()])) }))
vi.mock('@/api', () => ({ financeApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => state.router,
  onBeforeRouteLeave: vi.fn(), onBeforeRouteUpdate: vi.fn() }))
vi.mock('vant', async original => ({ ...await original(), showConfirmDialog: vi.fn(), showToast: vi.fn() }))

const deferred = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail }); return { promise, resolve, reject } }
const invoice = changes => ({ id: 1, invoiceNumber: 'AP-60000', supplierId: 9, supplierName: '供应商甲',
  balanceAmount: 60000, currencyCode: 'CNY', exchangeRate: 1, status: '已确认', ...changes })
const approval = changes => ({ id: 44, approvalNo: 'PA-20261106-0044', amount: 60000, threshold: 50000,
  approvalCurrencyCode: 'CNY', status: 'approved', workflowStatus: 'approved', supplierId: 9, supplierName: '供应商甲',
  invoiceId: 1, invoiceIds: [1], invoices: [invoice()], invoicesAvailable: true, createdBy: 1, createdByName: '申请人',
  approvedBy: 2, approvedByName: '审核人', createdAt: '2026-11-06T01:00:00Z', approvedAt: '2026-11-06T02:00:00Z',
  usedAt: null, paymentId: null, remark: '', ...changes })
let wrapper, invoices, records
beforeEach(() => {
  state.route = reactive({ path: '/finance/ap/payments/create', params: { id: '44' }, query: {} })
  state.router.currentRoute = ref(state.route)
  state.auth = reactive({ userId: 1, generation: 0, permissions: ['*'], permissionsLoaded: true,
    hasPermission(code) {
      if (Array.isArray(code)) return code.some(permission => this.hasPermission(permission))
      return this.permissionsLoaded && (this.permissions.includes('*') || this.permissions.includes(code))
    },
    hasChildPermission: () => false, getSessionGeneration() { return this.generation } })
  for (const [name, value] of Object.entries(state.router)) if (name !== 'currentRoute') value.mockReset().mockResolvedValue(undefined)
  for (const value of Object.values(state.api)) value.mockReset()
  showToast.mockReset(); showConfirmDialog.mockReset().mockResolvedValue(true)
  invoices = [invoice()]; records = [approval()]
  state.api.getAPInvoices.mockImplementation(async () => ({ data: { list: invoices, total: invoices.length } }))
  state.api.getAPInvoice.mockImplementation(async id => ({ data: invoices.find(row => Number(row.id) === Number(id)) }))
  state.api.getAPPaymentAccounts.mockResolvedValue({ data: { list: [{ id: 8, accountName: '美元银行', currencyCode: 'USD', isActive: true }], total: 1 } })
  state.api.getAPPaymentApprovals.mockImplementation(async input => input.amount
    ? apApprovalContextResponse(input, { list: records.filter(row => row.status === 'approved' && !row.usedAt), total: records.filter(row => row.status === 'approved' && !row.usedAt).length })
    : { data: { list: records, total: records.length } })
  state.api.getAPPaymentApprovalById.mockImplementation(async id => ({ data: records.find(row => Number(row.id) === Number(id)) }))
  state.api.createAPPaymentApproval.mockImplementation(async input => {
    records = [approval({ ...input, id: 44, approvalNo: input.approvalNo || 'PA-20261106-0044', status: 'pending', workflowStatus: 'pending',
      createdBy: state.auth.userId, approvedBy: null, approvedByName: null, approvedAt: null })]
    return { data: { id: 44, status: 'pending', approvalNo: records[0].approvalNo } }
  })
  state.api.approveAPPaymentApproval.mockImplementation(async (id, input) => {
    records = records.map(row => Number(row.id) === Number(id) ? { ...row, status: 'approved', workflowStatus: 'approved', approvedBy: state.auth.userId, approvedByName: '审核人', remark: input.remark } : row)
    return { data: { id: Number(id), status: 'approved' } }
  })
  state.api.rejectAPPaymentApproval.mockImplementation(async (id, input) => {
    records = records.map(row => Number(row.id) === Number(id) ? { ...row, status: 'rejected', workflowStatus: 'rejected', approvedBy: state.auth.userId, remark: input.remark } : row)
    return { data: { id: Number(id), status: 'rejected' } }
  })
  state.api.createAPPayment.mockImplementation(async input => {
    records = records.map(row => Number(row.id) === Number(input.approvalId) ? { ...row, status: 'used', usedAt: '2026-11-06T03:00:00Z', paymentId: 42, paymentNumber: 'PM-42' } : row)
    return { data: { id: 42 } }
  })
  state.api.getAPPaymentById.mockResolvedValue({ data: { id: 42, approvalId: 44, paymentNumber: 'PM-42', amount: 60000, status: 'normal' } })
})
afterEach(() => { wrapper?.unmount(); wrapper = undefined; document.body.innerHTML = '' })
const open = async (component = CreateAPPayment, { path = '/finance/ap/payments/create', props = {}, real = false, id = '44', query = {} } = {}) => {
  wrapper?.unmount()
  state.route.path = path; state.route.params.id = id; state.route.query = query
  wrapper = (real ? mount : shallowMount)(component, { props, ...(real ? { attachTo: document.body } : {}),
    global: { renderStubDefaultSlot: true, directives: { permission }, mocks: { $router: state.router, $route: state.route } } })
  await flushPromises()
}
const field = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label)
const chooseInvoice = async (row = invoices[0]) => { wrapper.vm.selectInvoice(row); await flushPromises() }
const select = async row => { wrapper.vm.selectApproval(row); await flushPromises() }
const click = async text => {
  const button = wrapper.findAll('button').find(item => item.isVisible() && item.text().trim() === text)
  expect(button, text).toBeDefined(); button.element.click(); await flushPromises()
}

describe('mobile AP payment approval workflow', () => {
  test('AP pay with lawful price grants can click the add header, apply and cannot review as another user', async () => {
    state.auth.permissions = [...apPayWithPricePermissions]
    expect(state.auth.hasPermission('finance:ap:create')).toBe(false)
    expect(state.auth.hasPermission('finance:ap:approve')).toBe(false)
    expect(state.auth.permissions).not.toContain('*')
    records = []
    await open(APPaymentApprovals, { path: '/finance/ap/payment-approvals', real: true })
    const add = wrapper.get('button[aria-label="申请付款审批"]')
    expect(add.isVisible()).toBe(true)
    add.element.click(); await flushPromises()
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith('/finance/ap/payment-approvals/create')

    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true }, real: true })
    field('应付发票').element.click(); await flushPromises()
    wrapper.findAll('.selection-options .van-cell').find(item => item.isVisible() && item.text().includes('AP-60000')).element.click()
    await flushPromises()
    await click('提交审批申请')
    expect(state.api.createAPPaymentApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceIds: [1], supplierId: 9, amount: 60000 }))
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    expect(state.router.replace).toHaveBeenCalledWith('/finance/ap/payment-approvals/44')

    state.auth.userId = 2; state.auth.generation += 1
    await open(APPaymentApprovalDetail, { path: '/finance/ap/payment-approvals/44', real: true })
    expect(wrapper.vm.isApplicant).toBe(false)
    expect(wrapper.vm.canAct).toBe(false)
    expect(wrapper.findAll('button').some(item => item.isVisible() && ['审核通过', '驳回申请'].includes(item.text().trim()))).toBe(false)
    wrapper.vm.openReview('approve'); await wrapper.vm.submitReview()
    wrapper.vm.openReview('reject'); await wrapper.vm.submitReview()
    expect(state.api.approveAPPaymentApproval).not.toHaveBeenCalled()
    expect(state.api.rejectAPPaymentApproval).not.toHaveBeenCalled()
  })

  test('qualified AP pay can click the required-approval link from the normal payment form', async () => {
    state.auth.permissions = [...apPayWithPricePermissions]
    await open(CreateAPPayment, { real: true, query: { invoiceId: '1', amount: '60000' } })
    await click('申请付款审批')
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith({
      path: '/finance/ap/payment-approvals/create', query: { invoiceId: '1', amount: '60000' }
    })
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    expect(state.api.createAPPaymentApproval).not.toHaveBeenCalled()
  })

  test('AP pay without price grants preserves a price-permission 403 and cannot report success', async () => {
    state.auth.permissions = ['finance:ap:pay', 'finance:payments:create']
    state.api.createAPPaymentApproval.mockRejectedValueOnce({ response: { status: 403,
      data: { success: false, code: 'PRICE_PERMISSION_REQUIRED', message: '当前账号没有价格修改权限' } } })
    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true }, real: true,
      query: { invoiceId: '1', amount: '60000' } })
    await click('提交审批申请')
    expect(state.api.createAPPaymentApproval).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenLastCalledWith('当前账号没有价格修改权限')
    expect(wrapper.vm.submitted).toBe(false)
    expect(state.router.replace).not.toHaveBeenCalled()
    expect(state.api.approveAPPaymentApproval).not.toHaveBeenCalled()
  })

  test('AP view with price grants hides add and submit and rechecks forced application actions', async () => {
    state.auth.permissions = ['finance:ap:view', 'finance:price:view', 'finance:price:update']
    await open(APPaymentApprovals, { path: '/finance/ap/payment-approvals', real: true })
    const add = wrapper.get('button[aria-label="申请付款审批"]')
    expect(add.isVisible()).toBe(false)
    add.element.click(); wrapper.vm.openCreate(); await flushPromises()
    expect(state.router.push).not.toHaveBeenCalled()
    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true }, real: true,
      query: { invoiceId: '1', amount: '60000' } })
    expect(wrapper.get('button[type="submit"]').isVisible()).toBe(false)
    expect(state.api.getAPInvoice).not.toHaveBeenCalled()
    await wrapper.vm.submitForm()
    expect(showToast).toHaveBeenLastCalledWith('当前账号无权申请付款审批')
    expect(state.api.createAPPaymentApproval).not.toHaveBeenCalled()
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    expect(state.router.replace).not.toHaveBeenCalled()
  })

  test('removing AP pay while submit-time context is pending blocks the application despite prices and the payment alias', async () => {
    state.auth.permissions = [...apPayWithPricePermissions]
    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true } })
    await chooseInvoice()
    const pending = deferred(); state.api.getAPPaymentApprovals.mockReturnValueOnce(pending.promise)
    const save = wrapper.vm.submitForm()
    state.auth.permissions = ['finance:ap:view', 'finance:price:update', 'finance:price:view', 'finance:payments:create']
    pending.resolve(apApprovalContextResponse({ invoiceId: 1, supplierId: 9, amount: 60000, currencyCode: 'CNY', exchangeRate: 1 }))
    await save; await flushPromises()
    expect(state.api.createAPPaymentApproval).not.toHaveBeenCalled()
    expect(state.router.replace).not.toHaveBeenCalled()
  })

  test('real Vue/Vant clicks apply, require another reviewer, approve, hand off and consume once', async () => {
    records = []
    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true }, real: true })
    field('应付发票').element.click(); await flushPromises()
    wrapper.findAll('.selection-options .van-cell').find(item => item.isVisible() && item.text().includes('AP-60000')).element.click()
    await flushPromises()
    expect(field('核定人民币金额').get('input').element.value).toBe('¥60,000.00')
    await click('提交审批申请')
    expect(state.api.createAPPaymentApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceIds: [1], supplierId: 9, amount: 60000, approvalNo: undefined }))
    expect(state.api.approveAPPaymentApproval).not.toHaveBeenCalled()
    expect(state.router.replace).toHaveBeenCalledWith('/finance/ap/payment-approvals/44')
    await open(APPaymentApprovalDetail, { path: '/finance/ap/payment-approvals/44', real: true })
    expect(wrapper.text()).toContain('申请人与审核人必须不同')
    expect(wrapper.findAll('button').some(item => item.text().trim() === '审核通过')).toBe(false)
    wrapper.unmount(); state.auth.userId = 2
    await open(APPaymentApprovalDetail, { path: '/finance/ap/payment-approvals/44', real: true })
    await click('审核通过')
    await field('审核意见').get('textarea').setValue('核对发票与金额无误')
    await click('确认审核')
    expect(state.api.approveAPPaymentApproval).toHaveBeenCalledExactlyOnceWith(44, { remark: '核对发票与金额无误' })
    expect(wrapper.text()).toContain('已审核')
    await click('用于新建付款')
    const handoff = state.router.push.mock.lastCall[0]
    expect(handoff).toEqual({ path: '/finance/ap/payments/create', query: { invoiceId: '1', approvalId: '44', amount: '60000' } })
    await open(CreateAPPayment, { real: true, query: handoff.query })
    expect(field('已审核审批').get('input').element.value).toContain('PA-20261106-0044')
    await click('保存付款')
    expect(state.api.createAPPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceId: 1, amount: 60000, approvalId: 44 }))
    await click('保存付款')
    expect(state.api.createAPPayment).toHaveBeenCalledTimes(1)
    await open(APPaymentApprovalDetail, { path: '/finance/ap/payment-approvals/44', real: true })
    expect(wrapper.text()).toContain('已使用')
    expect(wrapper.text()).toContain('PM-42')
    expect(wrapper.findAll('button').some(item => item.text().trim() === '用于新建付款')).toBe(false)
  })

  test('USD application uses the server tail adjustment and does not require a payment account', async () => {
    invoices = [invoice({ id: 2, currencyCode: 'USD', exchangeRate: 7.125, balanceAmount: 10000 })]
    records = []
    state.api.getAPPaymentApprovals.mockImplementation(async input => apApprovalContextResponse(input, { baseAmount: 71249.99 }))
    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true } })
    await chooseInvoice(); wrapper.vm.form.rateConfirmed = true
    await wrapper.vm.submitForm(); await flushPromises()
    expect(field('付款账户')).toBeUndefined()
    expect(state.api.createAPPaymentApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceIds: [2], amount: 71249.99 }))
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
  })

  test('USD approved amount remains CNY while the payment submits the original currency', async () => {
    invoices = [invoice({ id: 2, currencyCode: 'USD', exchangeRate: 7.125, balanceAmount: 10000 })]
    records = [approval({ invoiceId: 2, invoiceIds: '[2]', invoices: invoices, amount: 71249.99 })]
    state.api.getAPPaymentApprovals.mockImplementation(async input => apApprovalContextResponse(input, { list: records, baseAmount: 71249.99 }))
    await open(); await chooseInvoice(); await select(records[0])
    wrapper.vm.form.rateConfirmed = true
    wrapper.vm.selectAccount({ id: 8, accountName: '美元银行', currencyCode: 'USD', isActive: true })
    await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceId: 2, amount: 10000, currencyCode: 'USD', exchangeRate: 7.125, bankAccountId: 8, approvalId: 44 }))
  })

  test('small payments keep the original cash flow and omit approvalId', async () => {
    invoices = [invoice({ balanceAmount: 25 })]
    await open(); await chooseInvoice(); await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: 25, paymentMethod: 'cash', approvalId: undefined }))
    expect(state.api.getAPPaymentApprovalById).not.toHaveBeenCalled()
  })

  test('changing the amount clears the prior approval before a new response arrives', async () => {
    await open(); await chooseInvoice(); await select(records[0])
    const pending = deferred(); state.api.getAPPaymentApprovals.mockReturnValueOnce(pending.promise)
    field('付款金额').vm.$emit('update:modelValue', '55000')
    expect(wrapper.vm.selectedApproval).toBeNull()
    await flushPromises()
    expect(wrapper.vm.approvalContext).toBeNull()
    pending.resolve(apApprovalContextResponse({ invoiceId: 1, supplierId: 9, amount: 55000, currencyCode: 'CNY', exchangeRate: 1 }))
    await flushPromises(); await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenLastCalledWith('请选择已审核且未使用的付款审批')
  })

  test.each([
    ['pending', { status: 'pending' }], ['rejected', { status: 'rejected' }], ['used status', { status: 'used' }],
    ['used receipt', { usedAt: '2026-11-06T03:00:00Z' }], ['bound payment', { paymentId: 42 }],
    ['self reviewed', { approvedBy: 1 }], ['other invoice', { invoiceId: 2, invoiceIds: [2] }],
    ['multiple invoices', { invoiceIds: '[1,2]' }], ['other supplier', { supplierId: 8 }],
    ['other amount', { amount: 60001 }], ['fractional cents', { amount: 60000.001 }],
    ['non CNY approval', { approvalCurrencyCode: 'USD' }], ['unavailable invoice', { invoicesAvailable: false }]
  ])('rejects a live %s approval even when an earlier list had a valid candidate', async (_label, changes) => {
    await open(); await chooseInvoice(); await select(records[0])
    state.api.getAPPaymentApprovalById.mockResolvedValueOnce({ data: approval(changes) })
    await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    expect(wrapper.vm.selectedApproval).toBeNull()
    expect(showToast).toHaveBeenLastCalledWith('付款审批已变化或与本次付款不匹配，请重新选择')
  })

  test('filters malformed candidates, preserves pagination and verifies a choice beyond page one', async () => {
    const later = approval({ id: 65, approvalNo: 'PA-0065' })
    state.api.getAPPaymentApprovals.mockImplementation(async input => apApprovalContextResponse(input,
      { list: input.page === 2 ? [later] : [...Array.from({ length: 19 }, (_, i) => approval({ id: 100 + i })), approval({ id: 64, status: 'pending' })], total: 21 }))
    state.api.getAPPaymentApprovalById.mockResolvedValue({ data: later })
    await open(); await chooseInvoice()
    expect(wrapper.vm.approvalChoices).toHaveLength(19)
    await wrapper.vm.loadMoreApprovals()
    expect(wrapper.vm.approvalChoices.at(-1).id).toBe(65)
    await select(later); await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).toHaveBeenCalledWith(expect.objectContaining({ approvalId: 65 }))
    expect(state.api.getAPPaymentApprovalById).toHaveBeenCalledWith(65)
  })

  test('context failure is visible and never treated as no approval; a real retry recovers', async () => {
    state.api.getAPPaymentApprovals.mockRejectedValue(new Error('审批校验离线'))
    await open(); await chooseInvoice(); await wrapper.vm.submitForm()
    expect(wrapper.text()).toContain('审批校验离线')
    expect(wrapper.text()).not.toContain('本次付款无需')
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    state.api.getAPPaymentApprovals.mockImplementation(async input => apApprovalContextResponse(input, { list: records }))
    await wrapper.vm.refreshApproval(); await select(records[0]); await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).toHaveBeenCalledTimes(1)
  })

  test('missing server context cannot fabricate a successful payment', async () => {
    state.api.getAPPaymentApprovals.mockResolvedValue({ data: { list: [], total: 0 } })
    await open(); await chooseInvoice(); await wrapper.vm.submitForm()
    expect(wrapper.text()).toContain('付款审批校验数据不完整')
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    expect(state.router.replace).not.toHaveBeenCalled()
  })

  test.each(['amount', 'account', 'permission', 'leave', 'unmount'])(
    'a delayed submit-time context cannot write after %s changes', async change => {
      await open(); await chooseInvoice(); await select(records[0])
      const pending = deferred(); state.api.getAPPaymentApprovals.mockReturnValueOnce(pending.promise)
      const save = wrapper.vm.submitForm()
      if (change === 'amount') wrapper.vm.form.amount = '55000'
      if (change === 'account') { state.auth.userId = 3; state.auth.generation += 1 }
      if (change === 'permission') state.auth.permissions = []
      if (change === 'leave') state.route.path = '/finance'
      if (change === 'unmount') { wrapper.unmount(); wrapper = undefined }
      pending.resolve(apApprovalContextResponse({ invoiceId: 1, supplierId: 9, amount: 60000, currencyCode: 'CNY', exchangeRate: 1 }, { list: records }))
      await save; await flushPromises()
      expect(state.api.createAPPayment).not.toHaveBeenCalled()
      expect(state.router.replace).not.toHaveBeenCalled()
    }
  )

  test('the context request locks double submit and a failed navigation never permits a duplicate payment', async () => {
    await open(); await chooseInvoice(); await select(records[0])
    const pending = deferred(); state.api.getAPPaymentApprovals.mockReturnValueOnce(pending.promise)
    state.router.replace.mockRejectedValueOnce(new Error('导航失败'))
    const save = wrapper.vm.submitForm(); await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).not.toHaveBeenCalled()
    pending.resolve(apApprovalContextResponse({ invoiceId: 1, supplierId: 9, amount: 60000, currencyCode: 'CNY', exchangeRate: 1 }, { list: records }))
    await save; await wrapper.vm.submitForm()
    expect(state.api.createAPPayment).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenLastCalledWith('付款已创建，页面跳转失败，请从付款列表查看')
  })

  test('an application also locks before context and retains an optional existing number', async () => {
    await open(CreateAPPayment, { path: '/finance/ap/payment-approvals/create', props: { approvalMode: true } })
    await chooseInvoice(); wrapper.vm.form.approvalNo = '自定义审批-0001'
    const pending = deferred(); state.api.getAPPaymentApprovals.mockReturnValueOnce(pending.promise)
    const save = wrapper.vm.submitForm(); await wrapper.vm.submitForm()
    pending.resolve(apApprovalContextResponse({ invoiceId: 1, supplierId: 9, amount: 60000, currencyCode: 'CNY', exchangeRate: 1 }))
    await save; await wrapper.vm.submitForm()
    expect(state.api.createAPPaymentApproval).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ approvalNo: '自定义审批-0001' }))
    expect(state.api.approveAPPaymentApproval).not.toHaveBeenCalled()
  })

  test('an invalid prefilled approval is not silently selected and a late invoice does not cross pages', async () => {
    records = [approval({ supplierId: 8 })]
    await open(CreateAPPayment, { query: { invoiceId: '1', approvalId: '44', amount: '60000' } })
    expect(wrapper.vm.selectedApproval).toBeNull()
    expect(showToast).toHaveBeenLastCalledWith('关联审批与当前付款不匹配，请核对付款金额后重新选择')
    await wrapper.vm.submitForm(); expect(state.api.createAPPayment).not.toHaveBeenCalled()
    const pending = deferred(); state.api.getAPInvoice.mockReturnValueOnce(pending.promise)
    await open(CreateAPPayment, { query: { invoiceId: '1', approvalId: '44' } })
    state.route.path = '/finance'
    pending.resolve({ data: invoice() }); await flushPromises()
    expect(wrapper.vm.selectedInvoice).toBeNull()
  })

  test('independent rejection requires a reason and successful review with failed reload stays non actionable', async () => {
    records = [approval({ status: 'pending', approvedBy: null })]; state.auth.userId = 2
    await open(APPaymentApprovalDetail, { path: '/finance/ap/payment-approvals/44' })
    wrapper.vm.openReview('reject'); await wrapper.vm.submitReview()
    expect(state.api.rejectAPPaymentApproval).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenLastCalledWith('请填写驳回原因')
    wrapper.vm.reviewRemark = '发票金额需重新核对'
    state.api.getAPPaymentApprovalById.mockRejectedValueOnce(new Error('回读离线'))
    await wrapper.vm.submitReview()
    expect(state.api.rejectAPPaymentApproval).toHaveBeenCalledExactlyOnceWith(44, { remark: '发票金额需重新核对' })
    expect(wrapper.vm.approval).toBeNull()
    await wrapper.vm.submitReview()
    expect(state.api.rejectAPPaymentApproval).toHaveBeenCalledTimes(1)
    await wrapper.vm.reload()
    expect(wrapper.vm.approval.status).toBe('rejected')
    expect(wrapper.vm.canUse).toBe(false)
  })

  test.each(['cancel', 'permission', 'account', 'leave'])(
    'a pending review confirmation cannot write after %s', async change => {
      records = [approval({ status: 'pending', approvedBy: null })]; state.auth.userId = 2
      await open(APPaymentApprovalDetail, { path: '/finance/ap/payment-approvals/44' })
      const pending = deferred(); showConfirmDialog.mockReturnValueOnce(pending.promise)
      wrapper.vm.openReview('approve'); const run = wrapper.vm.submitReview()
      await wrapper.vm.submitReview(); expect(showConfirmDialog).toHaveBeenCalledTimes(1)
      if (change === 'permission') state.auth.permissions = ['finance:ap:view']
      if (change === 'account') { state.auth.userId = 3; state.auth.generation += 1 }
      if (change === 'leave') state.route.path = '/finance'
      if (change === 'cancel') pending.reject('cancel'); else pending.resolve(true)
      await run; await flushPromises()
      expect(state.api.approveAPPaymentApproval).not.toHaveBeenCalled()
    }
  )

  test('approval lists send committed search/status and payment details link back to the consumed approval', async () => {
    await open(APPaymentApprovals, { path: '/finance/ap/payment-approvals' })
    await wrapper.vm.loadData({ search: ' PA-0044 ', status: 'pending', page: 2, pageSize: 20 })
    expect(state.api.getAPPaymentApprovals).toHaveBeenLastCalledWith({ keyword: 'PA-0044', status: 'pending', page: 2, pageSize: 20 })
    await open(APPaymentDetail, { path: '/finance/ap/payments/42', id: '42' })
    wrapper.vm.openApproval()
    expect(state.router.push).toHaveBeenLastCalledWith('/finance/ap/payment-approvals/44')
    state.auth.permissions = []
    state.router.push.mockClear(); wrapper.vm.openApproval()
    expect(state.router.push).not.toHaveBeenCalled()
  })
})
