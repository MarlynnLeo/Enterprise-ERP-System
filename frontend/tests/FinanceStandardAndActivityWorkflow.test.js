import { createPinia } from 'pinia'
import { reactive } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import StandardCost from '@/views/finance/cost/StandardCost.vue'
import ActivityBasedCosting from '@/views/finance/cost/ActivityBasedCosting.vue'
import { permission } from '@/directives/permission'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  cost: Object.fromEntries(['getStandardCostList', 'getStandardCost', 'calculateStandardCost', 'getAllocationRulesByParams',
    'saveAllocationRule', 'deleteAllocationRule', 'getActivities', 'getActivitySummary', 'createActivity', 'updateActivity',
    'deleteActivity'].map(name => [name, vi.fn()])),
  products: vi.fn(), confirm: vi.fn(), auth: vi.fn(),
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))
vi.mock('@/api', () => ({ financeApi: { cost: mocks.cost }, salesApi: { getProductsList: mocks.products } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: mocks.auth }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const standard = () => ({ id: 7, productId: 501, productCode: 'P501', productName: '产品甲', materialCost: 100,
  laborCost: 30, overheadCost: 20, totalCost: 150, unitCost: 150, isActive: 1 })
const activity = () => ({ id: 11, code: 'ACT-11', name: '机加工', costPool: '100', costDriverType: 'machine_hours', driverRate: '2.5', status: 1 })
const template = { id: 21, name: '模具费', allocationBase: 'quantity', rate: 5, costCenterId: 8 }
const rule = { id: 31, name: '模具费', allocationBase: 'quantity', rate: 6, productId: 501, effectiveDate: '2026-10-24' }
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
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia()], stubs: { ...financeStubs, ElSwitch: true }, directives: { ...financeDirectives, permission } } })
  await flushPromises()
}
const actions = () => wrapper.get('.journal-actions')
const dialog = title => wrapper.get(`[data-dialog="${title}"]`)
const selectFirst = async column => {
  await wrapper.get(`[data-column="${column}"] [data-row="0"] span`).trigger('click')
  await flushPromises()
}
const openOverheads = async () => {
  await selectFirst('产品编码'); await clickButton(actions(), '配置专费')
  await clickButton(dialog('单品专属制费配置'), '新增专属费率')
  await fillField(dialog('新增单品费率'), '引用全局模板', 21)
}
beforeEach(() => {
  auth = reactive({ permissionsLoaded: true,
    permissions: ['finance:cost:view', 'finance:cost:create', 'finance:cost:update', 'finance:cost:delete', 'finance:cost:execute'],
    hasPermission(code) { return this.permissions.includes(code) }, hasChildPermission: () => false,
  })
  mocks.auth.mockReturnValue(auth)
  Object.values(mocks.cost).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.products.mockReset().mockResolvedValue({ data: { list: [{ id: 501, code: 'P501', name: '产品甲' }] } })
  mocks.cost.getStandardCostList.mockResolvedValue({ data: { items: [standard()], total: 1 } })
  mocks.cost.getStandardCost.mockResolvedValue({ data: { details: { materials: [{ materialCode: 'M-1', materialName: '材料甲', quantity: 1, unitCost: 100, totalCost: 100 }] } } })
  mocks.cost.getAllocationRulesByParams.mockImplementation(async params => ({ data: params.is_global ? [template] : [rule] }))
  mocks.cost.getActivities.mockResolvedValue({ data: [activity()] })
  mocks.cost.getActivitySummary.mockResolvedValue({ data: [{ ...activity(), totalAllocatedCost: 50 }] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())

test('标准成本首屏不取产品，打开计算使用分页列表选项，数量校验后同步双击仅写一次且失败可重试', async () => {
  await open(StandardCost)
  expect(mocks.products).not.toHaveBeenCalled()
  await clickButton(actions(), '计算标准成本')
  expect(mocks.products).toHaveBeenCalledOnce()
  const form = dialog('计算标准成本')
  await clickButton(form, '计算')
  expect(mocks.cost.calculateStandardCost).not.toHaveBeenCalled()
  await fillField(form, '选择产品', 501)
  for (const invalid of ['', 0, -1, 10001]) {
    await fillField(form, '计算数量', invalid)
    await clickButton(form, '计算')
  }
  expect(mocks.cost.calculateStandardCost).not.toHaveBeenCalled()
  await fillField(form, '计算数量', 3)
  const pending = deferred()
  mocks.cost.calculateStandardCost.mockReturnValueOnce(pending.promise)
  await doubleClick(form, '计算')
  expect(mocks.cost.calculateStandardCost).toHaveBeenCalledExactlyOnceWith(501, { quantity: 3 })
  expect(button(form, '取消').element.disabled).toBe(true)
  pending.reject(new Error('计算连接失败')); await flushPromises()
  expect(form.get('[data-field="计算数量"] input').element.value).toBe('3')
  await clickButton(form, '计算')
  expect(mocks.cost.calculateStandardCost).toHaveBeenCalledTimes(2)
  expect(wrapper.find('[data-dialog="计算标准成本"]').exists()).toBe(false)
})

test('标准成本详情错误有提示可重试，不冒充无BOM；正确明细展示材料成本', async () => {
  mocks.cost.getStandardCost.mockRejectedValueOnce(new Error('明细连接失败'))
  await open(StandardCost); await selectFirst('产品编码'); await clickButton(actions(), '查看明细')
  expect(wrapper.find('[data-dialog="标准成本详情"]').exists()).toBe(false)
  expect(mocks.message.error).toHaveBeenCalledWith('明细连接失败')
  await clickButton(actions(), '查看明细')
  expect(dialog('标准成本详情').text()).toContain('材料甲')
  expect(mocks.cost.getStandardCost.mock.calls).toEqual([[501], [501]])
})

test.each(['cancel', 'close'])('重新计算确认框%s不会写入或报错并释放操作锁', async cancelAction => {
  mocks.confirm.mockRejectedValueOnce(cancelAction)
  await open(StandardCost); await selectFirst('产品编码'); await clickButton(actions(), '重新计算')
  expect(mocks.cost.calculateStandardCost).not.toHaveBeenCalled()
  expect(mocks.message.error).not.toHaveBeenCalled()
  const pending = deferred(); mocks.confirm.mockReturnValueOnce(pending.promise)
  await doubleClick(actions(), '重新计算')
  expect(mocks.confirm).toHaveBeenCalledTimes(2)
  expect(button(actions(), '配置专费').element.disabled).toBe(true)
  pending.resolve('confirm'); await flushPromises()
  expect(mocks.cost.calculateStandardCost).toHaveBeenCalledExactlyOnceWith(501, { quantity: 1 })
  expect(button(actions(), '重新计算').element.disabled).toBe(false)
})

test('专属费率继承camel模板分摊基础和成本中心，非法金额/日期拦截，双击保存仅一次', async () => {
  await open(StandardCost); await openOverheads()
  const form = dialog('新增单品费率')
  expect(form.get('[data-field="单品专属价格"] input').element.value).toBe('5')
  for (const value of ['', -1]) {
    await fillField(form, '单品专属价格', value); await clickButton(form, '保存')
  }
  expect(mocks.cost.saveAllocationRule).not.toHaveBeenCalled()
  await fillField(form, '单品专属价格', 7.25)
  await fillField(form, '生效日期', ''); await clickButton(form, '保存')
  expect(mocks.cost.saveAllocationRule).not.toHaveBeenCalled()
  await fillField(form, '生效日期', '2026-10-24')
  const pending = deferred(); mocks.cost.saveAllocationRule.mockReturnValueOnce(pending.promise)
  await doubleClick(form, '保存')
  expect(mocks.cost.saveAllocationRule).toHaveBeenCalledExactlyOnceWith({ name: '模具费', allocation_base: 'quantity',
    rate: 7.25, product_id: 501, product_category: null, cost_center_id: 8, priority: 99, effective_date: '2026-10-24', is_active: true })
  expect(button(form, '取消').element.disabled).toBe(true)
  pending.reject(new Error('费率保存连接失败')); await flushPromises()
  expect(button(form, '取消').element.disabled).toBe(false)
  await clickButton(form, '保存')
  expect(mocks.cost.saveAllocationRule).toHaveBeenCalledTimes(2)
  expect(mocks.cost.calculateStandardCost).toHaveBeenCalledExactlyOnceWith(501, { quantity: 1 })
})

test('专属费率已保存但重算失败时明确告知，保留成功结果并提供重新计算入口', async () => {
  await open(StandardCost); await openOverheads()
  mocks.cost.calculateStandardCost.mockRejectedValueOnce(new Error('重算失败'))
  await clickButton(dialog('新增单品费率'), '保存')
  expect(mocks.cost.saveAllocationRule).toHaveBeenCalledOnce()
  expect(wrapper.find('[data-dialog="新增单品费率"]').exists()).toBe(false)
  expect(mocks.message.warning).toHaveBeenCalledWith(expect.stringContaining('费率已保存，标准成本重算失败'))
  expect(mocks.message.error).not.toHaveBeenCalled()
  await clickButton(actions(), '重新计算')
  expect(mocks.cost.calculateStandardCost).toHaveBeenCalledTimes(2)
  expect(mocks.cost.saveAllocationRule).toHaveBeenCalledOnce()
})

test('删除专属费率从确认框开始锁定，取消关闭不写入，确认后只删除一次并重算', async () => {
  await open(StandardCost); await selectFirst('产品编码'); await clickButton(actions(), '配置专费')
  mocks.confirm.mockRejectedValueOnce('close')
  await clickButton(dialog('单品专属制费配置'), '删除')
  expect(mocks.cost.deleteAllocationRule).not.toHaveBeenCalled()
  expect(mocks.message.error).not.toHaveBeenCalled()
  const pending = deferred(); mocks.confirm.mockReturnValueOnce(pending.promise)
  await doubleClick(dialog('单品专属制费配置'), '删除')
  expect(mocks.confirm).toHaveBeenCalledTimes(2)
  expect(button(dialog('单品专属制费配置'), '新增专属费率').element.disabled).toBe(true)
  pending.resolve('confirm'); await flushPromises()
  expect(mocks.cost.deleteAllocationRule).toHaveBeenCalledExactlyOnceWith(31)
  expect(mocks.cost.calculateStandardCost).toHaveBeenCalledExactlyOnceWith(501, { quantity: 1 })
})

test('ABC新增校验空白编码名称与负/空金额，双击提交一次，API失败保留输入可重试', async () => {
  await open(ActivityBasedCosting); await clickButton(actions(), '新增作业')
  const form = dialog('新增作业')
  await fillField(form, 'code', ' '); await fillField(form, 'name', ' ')
  await clickButton(form, '确定')
  expect(mocks.cost.createActivity).not.toHaveBeenCalled()
  await fillField(form, 'code', ' ACT-12 '); await fillField(form, 'name', ' 装配 ')
  for (const field of ['costPool', 'driverRate']) {
    for (const value of [-1, '']) {
      await fillField(form, field, value); await clickButton(form, '确定')
    }
    await fillField(form, field, 10)
  }
  expect(mocks.cost.createActivity).not.toHaveBeenCalled()
  const pending = deferred(); mocks.cost.createActivity.mockReturnValueOnce(pending.promise)
  await doubleClick(form, '确定')
  expect(mocks.cost.createActivity).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    code: 'ACT-12', name: '装配', costPool: 10, driverRate: 10, costDriverType: 'labor_hours', status: 1,
  }))
  expect(button(form, '取消').element.disabled).toBe(true)
  pending.reject(new Error('创建失败')); await flushPromises()
  expect(button(form, '取消').element.disabled).toBe(false)
  expect(form.get('[data-field="code"] input').element.value).toBe(' ACT-12 ')
  await clickButton(form, '确定')
  expect(mocks.cost.createActivity).toHaveBeenCalledTimes(2)
})

test('ABC编辑保留原成本池、费率和动因，取消不写入，更新失败可重试', async () => {
  await open(ActivityBasedCosting); await selectFirst('作业编码'); await clickButton(actions(), '编辑')
  expect(dialog('编辑作业').get('[data-field="costPool"] input').element.value).toBe('100')
  await clickButton(dialog('编辑作业'), '取消')
  expect(mocks.cost.updateActivity).not.toHaveBeenCalled()
  await clickButton(actions(), '编辑'); await fillField(dialog('编辑作业'), 'driverRate', 3.25)
  mocks.cost.updateActivity.mockRejectedValueOnce(new Error('更新失败'))
  await clickButton(dialog('编辑作业'), '确定')
  expect(mocks.cost.updateActivity).toHaveBeenCalledExactlyOnceWith(11, expect.objectContaining({ costPool: 100, driverRate: 3.25, costDriverType: 'machine_hours' }))
  await clickButton(dialog('编辑作业'), '确定')
  expect(mocks.cost.updateActivity).toHaveBeenCalledTimes(2)
})

test('ABC删除在确认期间禁止重复，成功后即使刷新失败也清除旧选中与已删除行', async () => {
  await open(ActivityBasedCosting); await selectFirst('作业编码')
  mocks.confirm.mockRejectedValueOnce('close')
  await clickButton(actions(), '删除')
  expect(mocks.message.error).not.toHaveBeenCalled()
  const pending = deferred(); mocks.confirm.mockReturnValueOnce(pending.promise)
  await doubleClick(actions(), '删除')
  expect(mocks.confirm).toHaveBeenCalledTimes(2)
  expect(button(actions(), '编辑').element.disabled).toBe(true)
  mocks.cost.getActivities.mockRejectedValueOnce(new Error('刷新失败'))
  pending.resolve('confirm'); await flushPromises()
  expect(mocks.cost.deleteActivity).toHaveBeenCalledExactlyOnceWith(11)
  expect(button(actions(), '编辑')).toBeUndefined()
  expect(wrapper.get('.journal-toolbar > .journal-selection').text()).toBe('共 0 个作业')
  expect(wrapper.find('[data-column="作业编码"] [data-row="0"]').exists()).toBe(false)
})

test('ABC汇总报表显示真实camel汇总金额，报表加载失败向用户报错', async () => {
  mocks.cost.getActivitySummary.mockRejectedValueOnce(new Error('汇总连接失败'))
  await open(ActivityBasedCosting)
  expect(mocks.message.error).toHaveBeenCalledWith('汇总连接失败')
  wrapper.unmount(); await open(ActivityBasedCosting)
  await clickButton(wrapper, 'ABC汇总报表')
  expect(wrapper.get('[data-tab="summary"]').text()).toContain('50.00')
})

test('标准成本计算与费率新增同时要求业务权限和合法价格维护权限，库存估值维护权与后端一致', async () => {
  auth.permissions = ['finance:cost:view', 'finance:cost:create', 'finance:cost:execute']
  await open(StandardCost); await selectFirst('产品编码')
  expect(button(actions(), '计算标准成本')).toBeUndefined()
  expect(button(actions(), '重新计算')).toBeUndefined()
  await clickButton(actions(), '配置专费')
  expect(button(dialog('单品专属制费配置'), '新增专属费率')).toBeUndefined()
  auth.permissions.push('inventory:value:update'); await flushPromises()
  expect(button(actions(), '计算标准成本')).toBeDefined()
  await clickButton(dialog('单品专属制费配置'), '新增专属费率')
  expect(mocks.cost.getAllocationRulesByParams).toHaveBeenCalledWith({ is_global: 1 })
})

test('专属费率删除按真实路由只要求删除权，缺计算权时说明后续重算而不发出必403请求', async () => {
  auth.permissions = ['finance:cost:view', 'finance:cost:delete']
  await open(StandardCost); await selectFirst('产品编码'); await clickButton(actions(), '配置专费')
  expect(button(dialog('单品专属制费配置'), '新增专属费率')).toBeUndefined()
  await clickButton(dialog('单品专属制费配置'), '删除')
  expect(mocks.cost.deleteAllocationRule).toHaveBeenCalledExactlyOnceWith(31)
  expect(mocks.cost.calculateStandardCost).not.toHaveBeenCalled()
  expect(mocks.message.warning).toHaveBeenCalledWith('费率已删除，请由具备标准成本计算权限的人员重新计算')
})

test('ABC新增无价格维护权时无可提交入口，补充合法价权后可用', async () => {
  auth.permissions = ['finance:cost:view', 'finance:cost:create']
  await open(ActivityBasedCosting)
  expect(button(actions(), '新增作业')).toBeUndefined()
  await wrapper.get('[data-column="作业编码"] [data-row="0"] span').trigger('dblclick')
  expect(wrapper.find('[data-dialog="编辑作业"]').exists()).toBe(false)
  auth.permissions.push('purchase:price:update'); await flushPromises()
  await clickButton(actions(), '新增作业')
  expect(button(dialog('新增作业'), '确定')).toBeDefined()
})
