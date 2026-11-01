import { createPinia } from 'pinia'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import CostSettings from '@/views/finance/cost/CostSettings.vue'
import CostDashboard from '@/views/finance/cost/CostDashboard.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  cost: Object.fromEntries(['getSettings', 'saveSettings', 'getSupplementReasons', 'saveSupplementReason', 'deleteSupplementReason',
    'getGLAccounts', 'getGLMappings', 'saveGLMappings', 'getClosingAccounts', 'saveClosingAccounts', 'getMaterialStandardCosts', 'freezeMaterialStandardCosts', 'updateMaterialStandardCost',
    'getAllocationBases', 'getAllocationRules', 'saveAllocationRule', 'deleteAllocationRule', 'getCostCenters', 'getPeriods', 'calculateWIP',
    'generateWIPVoucher', 'executeCostClosing', 'getStatistics', 'getTrend', 'getComposition', 'getVariance', 'getAlerts',
    'getAlertSettings', 'saveAlertSettings', 'getYearlyComparison'].map(name => [name, vi.fn()])),
  materials: vi.fn(), confirm: vi.fn(), push: vi.fn(), permissions: new Set(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/api', () => ({ financeApi: { cost: mocks.cost }, baseDataApi: { getMaterials: mocks.materials } }))
vi.mock('@/api/finance', () => ({ financeApi: { cost: mocks.cost } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: permission => mocks.permissions.has(permission) }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/utils/echartsCore', () => ({ echarts: { init: () => ({ setOption() {}, resize() {}, dispose() {} }) } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

let wrapper
const button = (scope, text) => scope.findAll('button').find(item => item.text().trim() === text)
const pending = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail }); return { promise, resolve, reject } }
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia()], directives: financeDirectives, stubs: {
    ...financeStubs,
    ElCollapse: { template: '<div><slot/></div>' }, ElCollapseItem: { template: '<div><slot/></div>' },
    ElSwitch: { props: ['modelValue', 'disabled'], emits: ['update:modelValue', 'change'], template: '<input type="checkbox" :checked="Boolean(modelValue)" :disabled="disabled" @change="$emit(\'update:modelValue\', $event.target.checked); $emit(\'change\', $event.target.checked)" />' },
  } } })
  await flushPromises()
}
const dialog = title => wrapper.get(`[data-dialog="${title}"]`)
const reason = { id: 4, reasonCode: 'LOSS', reasonName: '生产损耗', isIncludedInCost: 1, isActive: 1 }
const allocation = { id: 5, name: '模具费', allocationBase: 'quantity', rate: '3.25', productId: 8, productCode: 'P-8', productName: '产品乙',
  costCenterId: 9, productCategory: '成品', priority: 5, effectiveDate: '2026-10-01', expiryDate: null, isActive: 1 }
beforeEach(() => {
  Object.values(mocks.cost).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.permissions = new Set(['finance:cost:create', 'finance:cost:update', 'finance:cost:delete', 'finance:cost:execute'])
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.cost.getSettings.mockResolvedValue({ data: {} })
  mocks.cost.getSupplementReasons.mockResolvedValue({ data: [reason] })
  mocks.cost.getGLAccounts.mockResolvedValue({ data: [
    { id: 11, accountCode: '1403', accountName: '原材料', accountType: '资产', isActive: 1 },
    { id: 12, accountCode: 'PC-1', accountName: '生产成本', isActive: 1 },
    { id: 13, accountCode: 'WIP-1', accountName: '期末在制品', isActive: 1 },
  ] })
  mocks.cost.getClosingAccounts.mockResolvedValue({ data: { productionCostCode: 'PC-1', workInProcessCode: 'WIP-1', wipCode: 'WIP-1' } })
  mocks.cost.getGLMappings.mockResolvedValue({ data: [{ id: 1, mappingKey: 'MATERIAL', mappingName: '材料', accountId: 11 }] })
  mocks.cost.getMaterialStandardCosts.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.cost.getAllocationBases.mockResolvedValue({ data: [{ label: '按数量', value: 'quantity' }] })
  mocks.cost.getAllocationRules.mockResolvedValue({ data: [allocation] })
  mocks.cost.getCostCenters.mockResolvedValue({ data: [{ id: 9, name: '生产中心' }] })
  mocks.cost.getPeriods.mockResolvedValue({ data: [{ id: 1, periodName: '2026-10', isClosed: 0 }, { id: 2, periodName: '2026-11', isClosed: 0 }] })
  mocks.cost.getAlerts.mockResolvedValue({ data: { list: [] } })
  mocks.cost.getVariance.mockResolvedValue({ data: [] })
  mocks.materials.mockReset().mockResolvedValue({ data: [] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks() })

describe('成本设置 DTO 和按钮闭环', () => {
  test('旧生产成本和在制品同科目配置可定位，保存按钮阻止提交', async () => {
    mocks.cost.getClosingAccounts.mockResolvedValue({ data: { productionCostCode: 'PC-1', workInProcessCode: 'PC-1', wipCode: 'PC-1' } })
    await open(CostSettings); await clickButton(wrapper, '总账映射')
    expect(wrapper.vm.closingAccountsError).toContain('当前均为 PC-1')
    expect(button(wrapper, '保存结转科目').element.disabled).toBe(true)
    await wrapper.vm.saveClosingAccounts()
    expect(mocks.cost.saveClosingAccounts).not.toHaveBeenCalled()
    expect(wrapper.vm.configChecks.find(item => item.key === 'closing_accounts').ok).toBe(false)
  })

  test('选择独立在制品明细科目同步历史别名，保存失败保留输入且禁止重复请求', async () => {
    mocks.cost.getClosingAccounts.mockResolvedValue({ data: { productionCostCode: 'PC-1', workInProcessCode: 'PC-1', wipCode: 'PC-1' } })
    await open(CostSettings); await clickButton(wrapper, '总账映射')
    wrapper.vm.setActiveAccountSelector('closing:workInProcessCode', true)
    await flushPromises()
    await fillField(wrapper, '期末在制品科目', 'WIP-1')
    expect(wrapper.vm.closingAccounts).toMatchObject({ workInProcessCode: 'WIP-1', wipCode: 'WIP-1' })
    expect(wrapper.vm.closingAccountsError).toBe('')
    const request = pending(); mocks.cost.saveClosingAccounts.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.saveClosingAccounts(); await wrapper.vm.saveClosingAccounts()
    expect(mocks.cost.saveClosingAccounts).toHaveBeenCalledExactlyOnceWith({ productionCostCode: 'PC-1', workInProcessCode: 'WIP-1' })
    request.reject(new Error('科目已停用')); await first
    expect(wrapper.vm.closingAccounts.workInProcessCode).toBe('WIP-1')
    expect(wrapper.vm.savingClosingAccounts).toBe(false)
  })

  test('历史别名不一致或停用科目必须修正后才可保存，缺少更新权限不写入', async () => {
    mocks.cost.getClosingAccounts.mockResolvedValue({ data: { productionCostCode: 'PC-1', workInProcessCode: 'WIP-1', wipCode: 'PC-1' } })
    await open(CostSettings)
    expect(wrapper.vm.closingAccountsError).toContain('历史科目配置不一致')
    wrapper.vm.closingAccounts.wipCode = 'WIP-1'
    wrapper.vm.glAccounts.find(account => account.id === 13).isActive = 0
    expect(wrapper.vm.closingAccountsError).toContain('启用的明细科目')
    wrapper.vm.glAccounts.find(account => account.id === 13).isActive = 1
    mocks.permissions.delete('finance:cost:update')
    await wrapper.vm.saveClosingAccounts()
    expect(mocks.cost.saveClosingAccounts).not.toHaveBeenCalled()
  })

  test('大量科目只在当前下拉展开时渲染，关闭后保留已选标签', async () => {
    await open(CostSettings)
    wrapper.vm.glAccounts.push(...Array.from({ length: 1500 }, (_, index) => ({ id: index + 20,
      accountCode: `A-${index}`, accountName: `测试科目${index}`, isActive: 1 })))
    expect(wrapper.vm.getMappingAccountOptions({ mappingKey: 'MATERIAL', accountId: 11 })).toHaveLength(1)
    expect(wrapper.vm.getClosingAccountOptions('workInProcessCode')).toHaveLength(1)
    wrapper.vm.setActiveAccountSelector('mapping:MATERIAL', true)
    expect(wrapper.vm.getMappingAccountOptions({ mappingKey: 'MATERIAL', accountId: 11 })).toHaveLength(1503)
    expect(wrapper.vm.getClosingAccountOptions('workInProcessCode')).toHaveLength(1)
    wrapper.vm.setActiveAccountSelector('mapping:MATERIAL', false)
    expect(wrapper.vm.getMappingAccountOptions({ mappingKey: 'MATERIAL', accountId: 11 })[0].accountCode).toBe('1403')
  })

  test('camel补料原因能编辑，保存显式名称代码，重复请求被拦截且失败保留表单', async () => {
    await open(CostSettings)
    await clickButton(wrapper, '补料配置')
    await clickButton(wrapper.get('[data-tab="supplement"]'), '编辑')
    const form = dialog('编辑原因')
    expect(form.get('[data-field="原因名称"] input').element.value).toBe('生产损耗')
    expect(form.get('[data-field="原因代码"] input').element.value).toBe('LOSS')
    await fillField(form, '原因名称', '  工艺损耗  ')
    const request = pending(); mocks.cost.saveSupplementReason.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.saveReason(); await wrapper.vm.saveReason()
    expect(mocks.cost.saveSupplementReason).toHaveBeenCalledExactlyOnceWith({ id: 4, reason_name: '工艺损耗', reason_code: 'LOSS', is_included_in_cost: true, isActive: true })
    request.reject(new Error('保存连接失败')); await first; await flushPromises()
    expect(wrapper.vm.reasonDialogVisible).toBe(true)
    expect(wrapper.vm.reasonForm.reason_name).toBe('  工艺损耗  ')
    await clickButton(form, '保存')
    expect(mocks.cost.saveSupplementReason).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.reasonDialogVisible).toBe(false)
  })

  test('原因开关失败立即恢复原值，即使刷新接口不可用也不留下假成功', async () => {
    await open(CostSettings)
    const row = { ...reason, isIncludedInCost: false }
    mocks.cost.saveSupplementReason.mockRejectedValueOnce(new Error('更新失败'))
    mocks.cost.getSupplementReasons.mockRejectedValue(new Error('列表不可用'))
    await wrapper.vm.handleReasonSwitchChange(row)
    expect(row.isIncludedInCost).toBe(true)
    expect(mocks.cost.saveSupplementReason).toHaveBeenCalledWith({ id: 4, reason_name: '生产损耗', reason_code: 'LOSS', is_included_in_cost: false, isActive: true })
  })

  test('GL 映射使用真实camel科目展示并投影到后端snake参数，未选科目禁止假成功', async () => {
    await open(CostSettings); await clickButton(wrapper, '总账映射')
    expect(wrapper.get('[data-tab="gl_mapping"]').text()).toContain('1403 原材料')
    const request = pending(); mocks.cost.saveGLMappings.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.saveMappings(); await wrapper.vm.saveMappings()
    expect(mocks.cost.saveGLMappings).toHaveBeenCalledExactlyOnceWith([{ mapping_key: 'MATERIAL', account_id: 11 }])
    request.resolve({ data: {} }); await first
    wrapper.vm.glMappings[0].accountId = null
    await wrapper.vm.saveMappings()
    expect(mocks.cost.saveGLMappings).toHaveBeenCalledOnce()
  })

  test('调整标准成本使用实际standard_price输入，正数可保存，非法价格日期拒绝', async () => {
    await open(CostSettings); await clickButton(wrapper, '物料标准成本')
    wrapper.vm.openEditStdCostDialog({ id: 6, materialCode: 'M-6', materialName: '原材料', standardPrice: 12.5, effectiveDate: '2026-10-01', isActive: 1 })
    await flushPromises()
    const form = dialog('调整标准成本')
    for (const price of ['', 0, -1]) {
      await fillField(form, '标准成本', price); await clickButton(form, '保存')
    }
    expect(mocks.cost.updateMaterialStandardCost).not.toHaveBeenCalled()
    await fillField(form, '标准成本', 15.25)
    await fillField(form, '失效日期', '2026-09-01'); await clickButton(form, '保存')
    expect(mocks.cost.updateMaterialStandardCost).not.toHaveBeenCalled()
    await fillField(form, '失效日期', '')
    const request = pending(); mocks.cost.updateMaterialStandardCost.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.handleUpdateStdCost(); await wrapper.vm.handleUpdateStdCost()
    expect(mocks.cost.updateMaterialStandardCost).toHaveBeenCalledExactlyOnceWith(6, { standard_price: 15.25, effective_date: '2026-10-01', expiry_date: '', isActive: true })
    request.resolve({ data: {} }); await first
    expect(wrapper.vm.editStdCostDialogVisible).toBe(false)
  })

  test('camel分摊规则编辑保留基础日期产品中心，保存使用明确后端字段', async () => {
    await open(CostSettings); await clickButton(wrapper, '制费分摊规则')
    wrapper.vm.openAllocationRuleDialog(allocation); await flushPromises()
    const form = dialog('编辑规则')
    expect(form.get('[data-field="分摊基础"] select').element.value).toBe('quantity')
    expect(form.get('[data-field="指定产品"] select').element.value).toBe('8')
    expect(form.get('[data-field="成本中心"] select').element.value).toBe('9')
    expect(form.get('[data-field="生效日期"] input').element.value).toBe('2026-10-01')
    await clickButton(form, '保存')
    expect(mocks.cost.saveAllocationRule).toHaveBeenCalledExactlyOnceWith({ id: 5, name: '模具费', allocation_base: 'quantity', rate: 3.25,
      product_id: 8, cost_center_id: 9, product_category: '成品', priority: 5, effective_date: '2026-10-01', expiry_date: null, is_active: true })
  })

  test.each(['reason', 'allocation'])('删除%s从确认框起锁定，关闭不误报，重试只发一次', async kind => {
    await open(CostSettings)
    const method = kind === 'reason' ? wrapper.vm.handleDeleteReason : wrapper.vm.handleDeleteAllocationRule
    const api = kind === 'reason' ? mocks.cost.deleteSupplementReason : mocks.cost.deleteAllocationRule
    const row = kind === 'reason' ? reason : allocation
    mocks.confirm.mockRejectedValueOnce('close'); await method(row)
    expect(api).not.toHaveBeenCalled()
    expect(mocks.message.error).not.toHaveBeenCalled()
    const confirm = pending(); mocks.confirm.mockReturnValueOnce(confirm.promise)
    const first = method(row); await method(row)
    expect(mocks.confirm).toHaveBeenCalledTimes(2)
    confirm.resolve('confirm'); await first
    expect(api).toHaveBeenCalledExactlyOnceWith(row.id)
  })
})

describe('成本驾驶舱业务互斥与来源期间', () => {
  test('WIP计算期间禁用生成和结转按钮，重复操作不写入，失败后可恢复', async () => {
    await open(CostDashboard); await clickButton(wrapper, '月末成本结转')
    const request = pending(); mocks.cost.calculateWIP.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.calculateWIP()
    await wrapper.vm.calculateWIP(); await wrapper.vm.generateWIPVoucher(); await wrapper.vm.executeCostClosing()
    expect(mocks.cost.calculateWIP).toHaveBeenCalledExactlyOnceWith({ periodId: 1 })
    expect(mocks.cost.generateWIPVoucher).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
    await flushPromises()
    expect(button(dialog('月末成本结转'), '生成凭证').element.disabled).toBe(true)
    request.reject(new Error('成本锁定')); await first; await flushPromises()
    expect(wrapper.vm.costOperationBusy).toBe(false)
    expect(button(dialog('月末成本结转'), '生成凭证').element.disabled).toBe(false)
  })

  test('结转确认锁定全部业务且固定原期间，取消关闭释放，确认不串到新期间', async () => {
    await open(CostDashboard)
    mocks.confirm.mockRejectedValueOnce('close'); await wrapper.vm.executeCostClosing()
    expect(wrapper.vm.costOperationBusy).toBe(false)
    const confirm = pending(); mocks.confirm.mockReturnValueOnce(confirm.promise)
    const first = wrapper.vm.executeCostClosing()
    await wrapper.vm.executeCostClosing(); await wrapper.vm.calculateWIP()
    expect(mocks.confirm).toHaveBeenCalledTimes(2)
    wrapper.vm.selectedPeriodId = 2
    confirm.resolve('confirm'); await first; await flushPromises()
    expect(mocks.cost.executeCostClosing).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.vm.costClosingHistory[0].periodName).toBe('2026-10')
    expect(wrapper.vm.closingResult).toBeNull()
  })

  test('切换期间清除上个期间结果，晚到计算响应不显示到新期间', async () => {
    await open(CostDashboard)
    const request = pending(); mocks.cost.calculateWIP.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.calculateWIP()
    wrapper.vm.selectedPeriodId = 2
    request.resolve({ data: { taskCount: 3, summary: { totalWIPCost: 100 } } }); await first; await flushPromises()
    expect(wrapper.vm.closingResult).toBeNull()
  })

  test('年度对比读取实际camel数据，局部加载失败不能显示全部刷新成功', async () => {
    mocks.cost.getYearlyComparison.mockResolvedValue({ data: { currentYearTotal: { totalCost: 123, materialCost: 80 }, lastYearTotal: { totalCost: 100 }, growthRate: { totalCost: 23 } } })
    await open(CostDashboard)
    expect(wrapper.vm.yearlyComparison.total.current).toBe(123)
    expect(wrapper.vm.yearlyComparison.total.last).toBe(100)
    expect(wrapper.vm.yearlyComparison.total.growth).toBe(23)
    mocks.message.success.mockClear()
    mocks.cost.getStatistics.mockRejectedValueOnce(new Error('statistics offline'))
    await wrapper.vm.refreshData()
    expect(mocks.message.warning).toHaveBeenCalledWith('数据刷新完成，1项加载失败')
    expect(mocks.message.success).not.toHaveBeenCalledWith('数据已刷新')
  })
})
