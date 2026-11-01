import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AssetsList from '@/views/finance/assets/AssetsList.vue'
import AssetDetail from '@/views/finance/assets/AssetDetail.vue'
import Depreciation from '@/views/finance/assets/Depreciation.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  api: Object.fromEntries([
    'getAssets', 'getAsset', 'getAssetStats', 'getAssetCategories', 'getAssetCostSources',
    'generateAssetCode', 'createAsset', 'updateAsset', 'auditAsset', 'transferAsset',
    'splitAsset', 'impairAsset', 'disposeAsset', 'getAssetDisposalAccounts',
    'getAssetChangeLogs', 'getAssetDepreciationHistory', 'getAssetImpairments',
    'calculateAssetDepreciation', 'getAssetDepreciationRecords', 'submitAssetDepreciation',
  ].map(name => [name, vi.fn()])),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  confirm: vi.fn(), push: vi.fn(), departments: vi.fn(), permissions: null,
}))
vi.mock('@/api', () => ({ financeApi: mocks.api }))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: mocks.departments }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: permission => !mocks.permissions || mocks.permissions.includes(permission) }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }), useRoute: () => ({ params: { id: '7' } }) }))

const baseAsset = {
  id: 7, assetCode: 'FA-7', assetName: '生产设备', categoryId: 2, categoryName: '设备',
  purchaseDate: '2026-01-01', originalValue: 60000, netValue: 54000,
  acquisitionEntryItemId: 91, usefulLife: 5, salvageRate: 5,
  depreciationMethod: 'straight_line', location: '一楼', department: '生产部',
  responsible: '甲', status: 'in_use', auditStatus: 'draft', notes: '', impairmentAmount: 2000,
}
const depAsset = (id = 7) => ({
  ...baseAsset, id, assetCode: `FA-${id}`, assetName: `设备${id}`, auditStatus: 'approved',
  originalValue: 60000, depreciationAmount: 1000, netValueBefore: 54000, netValueAfter: 53000,
  submitted: false,
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper
const voucherStub = { props: ['modelValue', 'voucherId'], template: '<div v-if="modelValue" data-voucher>{{ voucherId }}</div>' }
const mountPage = (component, permissions) => mount(component, {
  global: {
    plugins: [createPinia()],
    stubs: {
      ...financeStubs, VoucherDetailModal: voucherStub, ElTimeline: { template: '<div><slot/></div>' },
      ElTimelineItem: { template: '<div><slot/></div>' }, ElCheckbox: true,
      ElInput: {
        ...financeStubs.ElInput,
        template: '<div><input :disabled="disabled" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/><slot name="append"/></div>',
      },
    },
    directives: {
      ...financeDirectives,
      permission: { mounted(el, binding) { if (permissions && !permissions.includes(binding.value)) el.remove() } },
    },
  },
})
const errorResponse = message => ({ response: { data: { message } } })
beforeEach(() => {
  Object.values(mocks.api).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.push.mockReset()
  mocks.permissions = null
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.departments.mockReset().mockResolvedValue([{ id: 21, name: '生产部' }, { id: 22, name: '管理部' }])
  mocks.api.getAssetDisposalAccounts.mockResolvedValue({ data: [{ id: 31, accountName: '人民币户', currencyCode: 'CNY', accountNumber: '001' }] })
  mocks.api.getAssets.mockResolvedValue({ data: { list: [{ ...baseAsset }], total: 1 } })
  mocks.api.getAsset.mockResolvedValue({ data: { ...baseAsset } })
  mocks.api.getAssetStats.mockResolvedValue({ data: {} })
  mocks.api.getAssetCategories.mockResolvedValue({ data: [{ id: 2, name: '设备', defaultUsefulLife: 5, defaultSalvageRate: 5, defaultDepreciationMethod: 'straight_line' }] })
  mocks.api.getAssetCostSources.mockResolvedValue({ data: [{ id: 91, entryNumber: 'GL-91', description: '设备取得', availableAmount: 60000 }] })
  mocks.api.generateAssetCode.mockResolvedValue({ data: { code: 'FA-NEW' } })
  mocks.api.getAssetChangeLogs.mockResolvedValue({ data: { logs: [] } })
  mocks.api.getAssetDepreciationHistory.mockResolvedValue({ data: [] })
  mocks.api.getAssetImpairments.mockResolvedValue({ data: [] })
  mocks.api.calculateAssetDepreciation.mockResolvedValue({ data: [depAsset()] })
  mocks.api.getAssetDepreciationRecords.mockResolvedValue({ data: [] })
})
afterEach(() => wrapper?.unmount())

const actions = () => wrapper.get('.journal-actions')
const fillAsset = async form => {
  await fillField(form, 'assetName', '新设备')
  await fillField(form, 'categoryId', 2)
  await fillField(form, 'originalValue', 60000)
  await fillField(form, 'location', '一楼')
  await fillField(form, 'department', '生产部')
  await form.get('[data-field="acquisitionEntryItemId"] input').setValue('GL-91')
  await flushPromises()
  await form.get('[data-field="acquisitionEntryItemId"] select').setValue('91')
}
const openApprovedList = async permissions => {
  mocks.api.getAssets.mockResolvedValue({ data: { list: [{ ...baseAsset, auditStatus: 'approved' }], total: 1 } })
  wrapper = mountPage(AssetsList, permissions)
  await flushPromises()
}

describe('PC fixed asset card real button lifecycle', () => {
  test('category picker includes later pages and applying the category retains its real defaults', async () => {
    mocks.api.getAssetCategories.mockResolvedValueOnce({ data: { list: [{ id: 1, name: '首个类别' }], total: 2 } })
      .mockResolvedValueOnce({ data: { list: [{ id: 2, name: '后页设备', defaultUsefulLife: 12, defaultDepreciationMethod: 'sum_of_years', defaultSalvageRate: 0 }], total: 2 } })
    wrapper = mountPage(AssetsList)
    await flushPromises()
    expect(mocks.api.getAssetCategories).toHaveBeenNthCalledWith(2, { page: 2, limit: 100 })
    await clickButton(actions(), '新增资产')
    const form = wrapper.get('[data-dialog="新增固定资产"]')
    await fillField(form, 'categoryId', 2)
    expect(form.get('[data-field="usefulLife"] input').element.value).toBe('12')
    expect(form.get('[data-field="salvageRate"] input').element.value).toBe('0')
    expect(form.get('[data-field="categoryId"] select').text()).toContain('后页设备')
  })

  test('creates from posted acquisition evidence, validates amounts, and edits the saved card in years', async () => {
    wrapper = mountPage(AssetsList)
    await flushPromises()
    await clickButton(wrapper, '新增资产')
    let form = wrapper.get('[data-dialog="新增固定资产"]')
    await clickButton(form, '确认')
    expect(mocks.api.createAsset).not.toHaveBeenCalled()
    await fillAsset(form)
    await fillField(form, 'originalValue', 0)
    await clickButton(form, '确认')
    expect(mocks.api.createAsset).not.toHaveBeenCalled()
    await fillField(form, 'originalValue', 60000)
    await clickButton(form, '确认')
    expect(mocks.api.createAsset).toHaveBeenCalledWith(expect.objectContaining({
      assetCode: 'FA-NEW', assetName: '新设备', acquisitionEntryItemId: 91,
      department: '生产部', originalValue: '60000', usefulLife: 5, netValue: '60000',
    }))
    await clickButton(actions(), '编辑')
    form = wrapper.get('[data-dialog="编辑固定资产"]')
    expect(form.get('[data-field="assetCode"] input').element.disabled).toBe(true)
    expect(form.get('[data-field="usefulLife"] input').element.value).toBe('5')
    await fillField(form, 'assetName', '修改设备')
    await clickButton(form, '确认')
    expect(mocks.api.updateAsset).toHaveBeenCalledWith(7, expect.objectContaining({ assetName: '修改设备', acquisitionEntryItemId: 91, usefulLife: 5 }))
    expect(mocks.api.updateAsset.mock.calls[0][1]).not.toHaveProperty('auditStatus')
  })

  test('cancel makes no request; failed save retains inputs; rapid clicks only save once', async () => {
    wrapper = mountPage(AssetsList)
    await flushPromises()
    await clickButton(wrapper, '新增资产')
    await clickButton(wrapper.get('[data-dialog="新增固定资产"]'), '取消')
    expect(mocks.api.createAsset).not.toHaveBeenCalled()
    await clickButton(actions(), '编辑')
    const form = wrapper.get('[data-dialog="编辑固定资产"]')
    await fillField(form, 'assetName', '保留输入')
    const request = deferred()
    mocks.api.updateAsset.mockReturnValueOnce(request.promise)
    const confirm = form.findAll('button').find(item => item.text() === '确认')
    await Promise.all([confirm.trigger('click'), confirm.trigger('click')])
    await flushPromises()
    expect(mocks.api.updateAsset).toHaveBeenCalledTimes(1)
    expect(form.findAll('button').find(item => item.text() === '取消').element.disabled).toBe(true)
    request.reject(errorResponse('取得凭证金额不足'))
    await flushPromises()
    expect(mocks.message.error).toHaveBeenCalledWith('取得凭证金额不足')
    expect(wrapper.get('[data-dialog="编辑固定资产"] [data-field="assetName"] input').element.value).toBe('保留输入')
  })

  test('audit uses update permission and approve/reject API actions; cancellation and confirmation lock work', async () => {
    wrapper = mountPage(AssetsList, ['finance:assets:view', 'finance:assets:update'])
    await flushPromises()
    mocks.confirm.mockRejectedValueOnce('cancel')
    await clickButton(actions(), '审核')
    expect(mocks.api.auditAsset).not.toHaveBeenCalled()
    const confirmation = deferred()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const button = actions().findAll('button').find(item => item.text() === '审核')
    await Promise.all([button.trigger('click'), button.trigger('click')])
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(2)
    mocks.api.getAssets.mockResolvedValue({ data: { list: [{ ...baseAsset, auditStatus: 'approved' }], total: 1 } })
    confirmation.resolve('confirm')
    await flushPromises()
    expect(mocks.api.auditAsset).toHaveBeenCalledExactlyOnceWith(7, { action: 'approve' })
    expect(actions().text()).not.toContain('编辑')
    mocks.api.auditAsset.mockRejectedValueOnce(errorResponse('资产已发生折旧，不能反审核'))
    await clickButton(actions(), '反审核')
    expect(mocks.api.auditAsset).toHaveBeenLastCalledWith(7, { action: 'reject' })
    expect(mocks.message.error).toHaveBeenCalledWith('资产已发生折旧，不能反审核')
  })

  test('transfers real department ID and splits to the backend snake field contract', async () => {
    await openApprovedList()
    await clickButton(actions(), '资产调拨')
    let form = wrapper.get('[data-dialog="资产调拨"]')
    await clickButton(form, '确认')
    expect(mocks.api.transferAsset).not.toHaveBeenCalled()
    await fillField(form, 'newDepartment', 22)
    await fillField(form, 'newResponsible', '乙')
    await fillField(form, 'newLocation', '二楼')
    await fillField(form, 'transferDate', '2026-10-24')
    await clickButton(form, '确认')
    expect(mocks.api.transferAsset).toHaveBeenCalledWith(7, expect.objectContaining({ newDepartment: 22, newResponsible: '乙', newLocation: '二楼', transferDate: '2026-10-24' }))
    await clickButton(actions(), '资产拆分')
    form = wrapper.get('[data-dialog="资产拆分"]')
    await fillField(form, 'split_cost', 0)
    await clickButton(form, '确认拆分')
    expect(mocks.api.splitAsset).not.toHaveBeenCalled()
    await fillField(form, 'split_cost', 10000)
    await fillField(form, 'new_asset_name', '附属设备')
    await fillField(form, '新使用部门', 22)
    await fillField(form, '新存放地点', '二楼')
    await clickButton(form, '确认拆分')
    expect(mocks.api.splitAsset).toHaveBeenCalledWith(7, expect.objectContaining({ split_cost: 10000, new_asset_name: '附属设备', department_id: 22, location_id: '二楼' }))
    expect(mocks.api.splitAsset.mock.calls[0][1]).not.toHaveProperty('departmentId')
  })

  test('impairment validates date and positive amount; disposal requires execute and a real collection account', async () => {
    await openApprovedList(['finance:assets:view', 'finance:assets:update', 'finance:assets:execute'])
    await clickButton(actions(), '资产减值')
    let form = wrapper.get('[data-dialog="计提资产减值"]')
    await fillField(form, 'reason', '损坏')
    await fillField(form, 'impairment_date', '')
    await fillField(form, 'impairment_amount', 100)
    await clickButton(form, '确认计提')
    expect(mocks.api.impairAsset).not.toHaveBeenCalled()
    await fillField(form, 'impairment_date', '2026-10-24')
    await fillField(form, 'impairment_amount', 0)
    await clickButton(form, '确认计提')
    expect(mocks.api.impairAsset).not.toHaveBeenCalled()
    await fillField(form, 'impairment_amount', 100)
    await clickButton(form, '确认计提')
    expect(mocks.api.impairAsset).toHaveBeenCalledWith(7, { impairment_amount: 100, impairment_date: '2026-10-24', reason: '损坏' })
    await clickButton(actions(), '资产处置')
    expect(mocks.api.getAssetDisposalAccounts).toHaveBeenCalledTimes(1)
    form = wrapper.get('[data-dialog="资产处置"]')
    await fillField(form, 'disposeType', 'sale')
    await fillField(form, 'disposeAmount', 1000)
    await fillField(form, 'disposeDate', '2026-10-24')
    await fillField(form, 'reason', '出售')
    await clickButton(form, '确认处置')
    expect(mocks.api.disposeAsset).not.toHaveBeenCalled()
    await fillField(form, 'bankAccountId', 31)
    expect(form.text()).not.toContain('余额')
    await clickButton(form, '确认处置')
    expect(mocks.api.disposeAsset).toHaveBeenCalledWith(7, { disposalMethod: '出售', disposalAmount: 1000, bankAccountId: 31, disposalDate: '2026-10-24', disposalReason: '出售' })
  })

  test('disposed and view-only cards expose no financial mutation actions and detail link uses actual ID', async () => {
    mocks.api.getAssets.mockResolvedValue({ data: { list: [{ ...baseAsset, auditStatus: 'approved', status: 'disposed' }], total: 1 } })
    wrapper = mountPage(AssetsList, ['finance:assets:view'])
    await flushPromises()
    for (const label of ['审核', '反审核', '编辑', '资产减值', '资产调拨', '资产拆分', '资产处置']) expect(actions().text()).not.toContain(label)
    await clickButton(actions(), '查看详情')
    expect(mocks.push).toHaveBeenCalledWith('/finance/assets/detail/7')
  })

  test('disposal account lookup failure cannot post positive proceeds and keeps the form retryable', async () => {
    mocks.api.getAssetDisposalAccounts.mockRejectedValueOnce(errorResponse('账户暂不可用'))
    await openApprovedList(['finance:assets:view', 'finance:assets:execute'])
    await clickButton(actions(), '资产处置')
    const form = wrapper.get('[data-dialog="资产处置"]')
    await fillField(form, 'disposeAmount', 100)
    await fillField(form, 'reason', '出售')
    await clickButton(form, '确认处置')
    expect(mocks.api.disposeAsset).not.toHaveBeenCalled()
    await clickButton(form, '取消')
    await clickButton(actions(), '资产处置')
    expect(mocks.api.getAssetDisposalAccounts).toHaveBeenCalledTimes(2)
  })
})

describe('PC asset detail and depreciation evidence actions', () => {
  test('detail displays impairment-adjusted depreciation, histories, and actual voucher drilldown', async () => {
    mocks.api.getAsset.mockResolvedValue({ data: { ...baseAsset, auditStatus: 'approved' } })
    mocks.api.getAssetChangeLogs.mockResolvedValue({ data: { logs: [{ changeType: '创建', changeDate: '2026-10-01', changedBy: '张三', fieldName: '原值', oldValue: 0, newValue: 60000 }] } })
    mocks.api.getAssetDepreciationHistory.mockResolvedValue({ data: [{ id: 41, depreciationDate: '2026-09-30', depreciationAmount: 1000, bookValueAfter: 54000, voucherNo: 'GL-41', entryId: 81 }] })
    mocks.api.getAssetImpairments.mockResolvedValue({ data: [{ id: 42, impairmentDate: '2026-10-01', impairmentAmount: 2000, reason: '损坏', handledBy: '甲' }] })
    wrapper = mountPage(AssetDetail)
    await flushPromises()
    expect(wrapper.text()).toContain('2,000.00')
    expect(wrapper.text()).toContain('4,000.00')
    expect(wrapper.text()).toContain('张三')
    expect(wrapper.text()).toContain('创建')
    await clickButton(wrapper, '折旧历史')
    expect(wrapper.text()).toContain('1,000.00')
    await wrapper.get('a').trigger('click')
    await flushPromises()
    expect(wrapper.get('[data-voucher]').text()).toBe('81')
    await clickButton(wrapper, '减值记录')
    expect(wrapper.text()).toContain('损坏')
    await clickButton(wrapper, '计提减值')
    const form = wrapper.get('[data-dialog="计提资产减值"]')
    await fillField(form, 'reason', '技术淘汰')
    await fillField(form, 'impairment_amount', 100)
    await fillField(form, 'impairment_date', '')
    await clickButton(form, '确认计提')
    expect(mocks.api.impairAsset).not.toHaveBeenCalled()
    await fillField(form, 'impairment_date', '2026-10-24')
    await clickButton(form, '确认计提')
    expect(mocks.api.impairAsset).toHaveBeenCalledWith('7', { impairment_amount: 100, impairment_date: '2026-10-24', reason: '技术淘汰' })
  })

  test('draft details never offer impairment', async () => {
    wrapper = mountPage(AssetDetail)
    await flushPromises()
    expect(wrapper.findAll('button').some(button => button.text() === '计提减值')).toBe(false)
  })

  test('asset viewers see the saved voucher number without exposing the protected voucher action', async () => {
    mocks.permissions = ['finance:assets:view']
    mocks.api.getAssetDepreciationHistory.mockResolvedValue({ data: [{ entryId: 81, voucherNo: 'GL-81', depreciationAmount: 1000 }] })
    wrapper = mountPage(AssetDetail, ['finance:assets:view'])
    await flushPromises()
    await clickButton(wrapper, '折旧历史')
    expect(wrapper.text()).toContain('GL-81')
    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.find('[data-voucher]').exists()).toBe(false)
  })

  test('depreciation details retain the removed asset fields through toolbar and double click without changing checked assets', async () => {
    mocks.api.calculateAssetDepreciation.mockResolvedValue({ data: [
      { ...depAsset(7), salvageRate: 0, usedMonths: 9 },
      { ...depAsset(8), location: '二楼', usedMonths: 18 },
    ] })
    wrapper = mountPage(Depreciation)
    await flushPromises()
    await clickButton(actions(), '计算折旧')
    await wrapper.get('[data-column="资产编号"] [data-row="0"] span').trigger('click')
    await wrapper.findAll('[data-column="selection"] input')[1].setValue(true)
    await clickButton(actions(), '查看详情')
    const detail = wrapper.get('[data-dialog="固定资产折旧详情"]')
    for (const value of ['FA-7', '设备7', '5年', '0%', '直线法', '9个月', '一楼']) {
      expect(detail.text()).toContain(value)
    }
    expect(actions().text()).toContain('批量计提(1)')
    await clickButton(detail, '关闭')
    const table = wrapper.findComponent(financeStubs.ElTable)
    table.vm.$emit('row-dblclick', table.props('data')[1], { type: 'selection' }, { target: { closest: () => null } })
    await flushPromises()
    expect(wrapper.find('[data-dialog="固定资产折旧详情"]').exists()).toBe(false)
    await wrapper.get('[data-column="资产编号"] [data-row="1"] span').trigger('dblclick')
    expect(wrapper.get('[data-dialog="固定资产折旧详情"]').text()).toContain('二楼')
    expect(wrapper.get('[data-dialog="固定资产折旧详情"]').text()).toContain('18个月')
    await fillField(wrapper, 'depreciationDate', '2026-12')
    expect(wrapper.find('[data-dialog="固定资产折旧详情"]').exists()).toBe(false)
    expect(mocks.api.calculateAssetDepreciation).toHaveBeenCalledTimes(1)
    expect(mocks.api.getAsset).not.toHaveBeenCalled()
    expect(mocks.api.submitAssetDepreciation).not.toHaveBeenCalled()
  })

  test('batch uses confirmed month, marks only posted records, warns skipped items, and opens nested entry', async () => {
    mocks.api.calculateAssetDepreciation.mockResolvedValue({ data: [depAsset(7), depAsset(8)] })
    mocks.api.submitAssetDepreciation.mockResolvedValue({ data: { processedAssets: 1, records: [{ assetId: 7 }], skippedAssets: [{ assetId: 8, assetName: '设备8', reason: '资产未审核' }], entry: { entryId: 98, entryNumber: 'GL-98' } } })
    wrapper = mountPage(Depreciation)
    await flushPromises()
    await fillField(wrapper, 'depreciationDate', '2026-10')
    await clickButton(actions(), '计算折旧')
    const checks = wrapper.findAll('[data-column="selection"] input')
    await checks[0].setValue(true)
    await checks[1].setValue(true)
    await clickButton(actions(), '批量计提(2)')
    const form = wrapper.get('[data-dialog="确认折旧计提"]')
    expect(form.text()).toContain('2026-10')
    await clickButton(form, '确认计提')
    expect(mocks.api.submitAssetDepreciation).toHaveBeenCalledWith({ depreciationDate: '2026-10', assets: [expect.objectContaining({ id: 7 }), expect.objectContaining({ id: 8 })] })
    const table = wrapper.findAllComponents(financeStubs.ElTable).find(item => item.props('data')?.[0]?.id === 7)
    expect(table.props('data').map(item => Boolean(item.submitted))).toEqual([true, false])
    expect(mocks.message.warning).toHaveBeenCalledWith(expect.stringContaining('资产未审核'))
    expect(wrapper.get('[data-voucher]').text()).toBe('98')
  })

  test('changing period invalidates the preview and selection, and ignores a stale calculation response', async () => {
    wrapper = mountPage(Depreciation)
    await flushPromises()
    await fillField(wrapper, 'depreciationDate', '2026-10')
    await clickButton(actions(), '计算折旧')
    await wrapper.get('[data-column="selection"] input').setValue(true)
    await clickButton(actions(), '批量计提(1)')
    await fillField(wrapper, 'depreciationDate', '2026-11')
    expect(wrapper.find('[data-dialog="确认折旧计提"]').exists()).toBe(false)
    expect(wrapper.find('[data-column="selection"]').exists()).toBe(false)
    const response = deferred()
    mocks.api.calculateAssetDepreciation.mockReturnValueOnce(response.promise)
    await actions().findAll('button').find(button => button.text() === '计算折旧').trigger('click')
    await fillField(wrapper, 'depreciationDate', '2026-12')
    response.resolve({ data: [depAsset()] })
    await flushPromises()
    expect(wrapper.find('[data-column="selection"]').exists()).toBe(false)
    expect(mocks.api.submitAssetDepreciation).not.toHaveBeenCalled()
  })

  test('single posting cancellation, errors, and duplicate confirmation preserve the real state', async () => {
    wrapper = mountPage(Depreciation)
    await flushPromises()
    await clickButton(actions(), '计算折旧')
    const table = wrapper.findComponent(financeStubs.ElTable)
    table.vm.$emit('row-click', table.props('data')[0])
    await flushPromises()
    mocks.confirm.mockRejectedValueOnce('cancel')
    await clickButton(actions(), '单笔计提')
    expect(mocks.api.submitAssetDepreciation).not.toHaveBeenCalled()
    mocks.api.submitAssetDepreciation.mockRejectedValueOnce(errorResponse('会计期间已关闭'))
    await clickButton(actions(), '单笔计提')
    expect(mocks.message.error).toHaveBeenCalledWith('会计期间已关闭')
    expect(table.props('data')[0].submitted).toBeFalsy()
    const confirmation = deferred()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const button = actions().findAll('button').find(item => item.text() === '单笔计提')
    await Promise.all([button.trigger('click'), button.trigger('click')])
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(3)
    mocks.api.submitAssetDepreciation.mockResolvedValueOnce({ data: { records: [{ assetId: 7 }], entry: { entryId: 99, entryNumber: 'GL-99' } } })
    confirmation.resolve('confirm')
    await flushPromises()
    expect(mocks.api.submitAssetDepreciation).toHaveBeenCalledTimes(2)
    expect(table.props('data')[0].submitted).toBe(true)
    expect(wrapper.get('[data-voucher]').text()).toBe('99')
  })

  test('invalid month is rejected before calculation', async () => {
    wrapper = mountPage(Depreciation)
    await flushPromises()
    await fillField(wrapper, 'depreciationDate', '2026-13')
    await clickButton(actions(), '计算折旧')
    expect(mocks.api.calculateAssetDepreciation).not.toHaveBeenCalled()
  })
})
