import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AssetCategoryList from '@/views/finance/assets/AssetCategoryList.vue'
import AssetInventory from '@/views/finance/assets/AssetInventory.vue'
import AssetReports from '@/views/finance/assets/AssetReports.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  api: Object.fromEntries(['getAssetCategories', 'createAssetCategory', 'updateAssetCategory', 'deleteAssetCategory', 'getAssetStats', 'getAssetDashboardStats', 'getAssetDepreciationForecast'].map(name => [name, vi.fn()])),
  inventory: Object.fromEntries(['getList', 'create', 'getDetail', 'updateItem', 'complete'].map(name => [name, vi.fn()])),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }, confirm: vi.fn(),
  charts: { init: vi.fn(), setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() },
}))
vi.mock('@/api/finance', () => ({ financeApi: { ...mocks.api, assetInventory: mocks.inventory } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('@/utils/echartsCore', () => ({ echarts: { init: mocks.charts.init, graphic: { LinearGradient: class {} } } }))
vi.mock('@/utils/designTokens', () => ({ alphaColor: () => '#eee', getCssTokenValue: () => '#888' }))
const category = { id: 2, code: 'ASSET', name: '生产设备', defaultUsefulLife: 12, defaultDepreciationMethod: 'sum_of_years', defaultSalvageRate: 8, description: '设备类别', assetCount: 0 }
const task = { id: 9, inventoryNo: 'INV-9', title: '设备盘点', status: '进行中', totalItems: 1 }
const item = { id: 31, assetCode: 'FA-7', assetName: '生产设备', bookQuantity: 1, actualQuantity: null, status: '未盘点', notes: '' }
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const errorResponse = message => ({ response: { data: { message } } })
let wrapper
const mountPage = (component, permissions) => mount(component, { global: {
  plugins: [createPinia()],
  stubs: {
    ...financeStubs,
    ElInput: {
      props: ['modelValue', 'disabled', 'placeholder'], emits: ['update:modelValue', 'blur'],
      template: '<input :disabled="disabled" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" @blur="$emit(\'blur\')"/>',
    },
  },
  directives: { ...financeDirectives, permission: { mounted(el, binding) { if (permissions && !permissions.includes(binding.value)) el.remove() } } },
} })
beforeEach(() => {
  Object.values(mocks.api).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.inventory).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.api.getAssetCategories.mockResolvedValue({ data: { list: [{ ...category }], total: 1 } })
  mocks.inventory.getList.mockResolvedValue({ data: { list: [{ ...task }], total: 1 } })
  mocks.inventory.getDetail.mockResolvedValue({ data: { ...task, items: [{ ...item }] } })
  mocks.api.getAssetStats.mockResolvedValue({ data: { total: 5, totalValue: 1000, netValue: 900, inUseCount: 4 } })
  mocks.api.getAssetDashboardStats.mockResolvedValue({ data: {
    statusStats: [{ status: '在用', count: 4 }], categoryStats: [{ category: '设备', count: 5, amount: 1000 }],
    trendStats: [{ month: '2026-10', count: 2, totalValue: 100 }],
  } })
  mocks.api.getAssetDepreciationForecast.mockResolvedValue({ data: [{ month: '2026-11', amount: 5 }] })
  mocks.charts.init.mockReset().mockImplementation(() => ({ setOption: mocks.charts.setOption, resize: mocks.charts.resize, dispose: mocks.charts.dispose }))
  mocks.charts.setOption.mockClear()
  mocks.charts.dispose.mockClear()
})
afterEach(() => wrapper?.unmount())
const selectFirst = async () => {
  const table = wrapper.findComponent(financeStubs.ElTable)
  table.vm.$emit('row-click', table.props('data')[0])
  await flushPromises()
}
const openInventory = async () => {
  await selectFirst()
  await clickButton(wrapper.get('.journal-actions'), '去盘点执行')
  return wrapper.get('[data-dialog="资产盘点执行"]')
}

describe('asset category buttons preserve the HTTP camel contract', () => {
  test('editing retains real defaults and changed values reach update; invalid fields stop submission', async () => {
    wrapper = mountPage(AssetCategoryList)
    await flushPromises()
    await selectFirst()
    await clickButton(wrapper.get('.journal-actions'), '编辑类别')
    const dialog = wrapper.get('[data-dialog="编辑资产类别"]')
    expect(dialog.get('[data-field="defaultUsefulLife"] input').element.value).toBe('12')
    expect(dialog.get('[data-field="defaultDepreciationMethod"] select').element.value).toBe('sum_of_years')
    expect(dialog.get('[data-field="defaultSalvageRate"] input').element.value).toBe('8')
    await fillField(dialog, 'defaultUsefulLife', '')
    await clickButton(dialog, '确认')
    expect(mocks.api.updateAssetCategory).not.toHaveBeenCalled()
    await fillField(dialog, 'defaultUsefulLife', 10)
    await fillField(dialog, 'defaultDepreciationMethod', 'double_declining')
    await fillField(dialog, 'defaultSalvageRate', 0)
    await clickButton(dialog, '确认')
    expect(mocks.api.updateAssetCategory).toHaveBeenCalledWith(2, expect.objectContaining({ defaultUsefulLife: 10, defaultDepreciationMethod: 'double_declining', defaultSalvageRate: 0 }))
    expect(mocks.api.updateAssetCategory.mock.calls[0][1]).not.toHaveProperty('default_useful_life')
  })

  test('create cancellation and save error keep the entered values, and double click creates once', async () => {
    wrapper = mountPage(AssetCategoryList)
    await flushPromises()
    await clickButton(wrapper, '新增类别')
    await clickButton(wrapper.get('[data-dialog="新增资产类别"]'), '取消')
    expect(mocks.api.createAssetCategory).not.toHaveBeenCalled()
    await clickButton(wrapper, '新增类别')
    const dialog = wrapper.get('[data-dialog="新增资产类别"]')
    await fillField(dialog, 'name', '测试类别')
    await fillField(dialog, 'code', 'NEW')
    const request = deferred()
    mocks.api.createAssetCategory.mockReturnValueOnce(request.promise)
    const button = dialog.findAll('button').find(item => item.text() === '确认')
    await Promise.all([button.trigger('click'), button.trigger('click')])
    await flushPromises()
    expect(mocks.api.createAssetCategory).toHaveBeenCalledTimes(1)
    request.reject(errorResponse('编码已存在'))
    await flushPromises()
    expect(mocks.message.error).toHaveBeenCalledWith('编码已存在')
    expect(dialog.get('[data-field="name"] input').element.value).toBe('测试类别')
  })

  test('used categories cannot delete and confirmed unused delete is issued only once', async () => {
    mocks.api.getAssetCategories.mockResolvedValueOnce({ data: { list: [{ ...category, assetCount: 1 }], total: 1 } })
    wrapper = mountPage(AssetCategoryList)
    await flushPromises()
    await selectFirst()
    expect(wrapper.get('.journal-actions').findAll('button').find(button => button.text() === '删除类别').element.disabled).toBe(true)
    await clickButton(wrapper.get('.journal-actions'), '确认操作')
    expect(mocks.api.deleteAssetCategory).not.toHaveBeenCalled()
    await clickButton(wrapper.get('.journal-actions'), '刷新')
    await selectFirst()
    const request = deferred()
    mocks.api.deleteAssetCategory.mockReturnValueOnce(request.promise)
    const confirm = wrapper.get('.journal-actions').findAll('button').find(button => button.text() === '确认操作')
    await Promise.all([confirm.trigger('click'), confirm.trigger('click')])
    await flushPromises()
    expect(mocks.api.deleteAssetCategory).toHaveBeenCalledExactlyOnceWith(2)
    request.resolve({ data: {} })
    await flushPromises()
  })
})

describe('asset inventory persisted item and completion behavior', () => {
  test('a failed initial concurrent selection after closing keeps the old inventory hidden', async () => {
    wrapper = mountPage(AssetInventory)
    await flushPromises()
    await wrapper.vm.viewDetail(task)
    await flushPromises()
    wrapper.vm.detailVisible = false
    await flushPromises()
    const pending = deferred()
    mocks.inventory.getDetail.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('新盘点失败'))
    const old = wrapper.vm.viewDetail({ ...task, id: 10 })
    await wrapper.vm.viewDetail({ ...task, id: 11 })
    await flushPromises()
    expect(wrapper.vm.detailVisible).toBe(false)
    expect(wrapper.find('[data-dialog="资产盘点执行"]').exists()).toBe(false)
    pending.resolve({ data: { ...task, id: 10, items: [] } })
    await old
    expect(wrapper.vm.detailData.id).toBe(9)
    mocks.inventory.getDetail.mockResolvedValueOnce({ data: { ...task, id: 11, items: [] } })
    await wrapper.vm.viewDetail({ ...task, id: 11 })
    mocks.inventory.getDetail.mockRejectedValueOnce(new Error('切换失败'))
    await wrapper.vm.viewDetail({ ...task, id: 12 })
    expect(wrapper.vm.detailVisible).toBe(true)
    expect(wrapper.vm.detailData.id).toBe(11)
  })

  test('creates with title validation and cancellation, and prevents repeated creation', async () => {
    wrapper = mountPage(AssetInventory)
    await flushPromises()
    await clickButton(wrapper, '新建盘点')
    let dialog = wrapper.get('[data-dialog="新建盘点单"]')
    await clickButton(dialog, '取消')
    expect(mocks.inventory.create).not.toHaveBeenCalled()
    await clickButton(wrapper, '新建盘点')
    dialog = wrapper.get('[data-dialog="新建盘点单"]')
    await fillField(dialog, 'title', '')
    await clickButton(dialog, '确认创建')
    expect(mocks.inventory.create).not.toHaveBeenCalled()
    await fillField(dialog, 'title', '月末盘点')
    const request = deferred()
    mocks.inventory.create.mockReturnValueOnce(request.promise)
    const button = dialog.findAll('button').find(item => item.text() === '确认创建')
    await Promise.all([button.trigger('click'), button.trigger('click')])
    await flushPromises()
    expect(mocks.inventory.create).toHaveBeenCalledExactlyOnceWith({ title: '月末盘点', notes: '' })
    request.resolve({ data: { id: 9 } })
    await flushPromises()
  })

  test('waits for item save, rolls back failed quick match, then completes only after persisted count', async () => {
    wrapper = mountPage(AssetInventory)
    await flushPromises()
    const dialog = await openInventory()
    await clickButton(dialog, '完成盘点提交')
    expect(mocks.confirm).not.toHaveBeenCalled()
    const request = deferred()
    mocks.inventory.updateItem.mockReturnValueOnce(request.promise)
    const match = dialog.findAll('button').find(button => button.text().includes('账实相符'))
    await Promise.all([match.trigger('click'), match.trigger('click')])
    await flushPromises()
    expect(mocks.inventory.updateItem).toHaveBeenCalledExactlyOnceWith(9, 31, { actual_quantity: 1, status: '盘点相符', notes: '' })
    expect(dialog.findAll('button').find(button => button.text() === '完成盘点提交').element.disabled).toBe(true)
    request.reject(errorResponse('明细保存失败'))
    await flushPromises()
    expect(mocks.message.error).toHaveBeenCalledWith('明细保存失败')
    expect(dialog.findAll('button').some(button => button.text().includes('账实相符'))).toBe(true)
    await clickButton(dialog, '账实相符')
    mocks.confirm.mockRejectedValueOnce('cancel')
    await clickButton(dialog, '完成盘点提交')
    expect(mocks.inventory.complete).not.toHaveBeenCalled()
    const confirmation = deferred()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const complete = dialog.findAll('button').find(button => button.text() === '完成盘点提交')
    await Promise.all([complete.trigger('click'), complete.trigger('click')])
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(2)
    confirmation.resolve('confirm')
    await flushPromises()
    expect(mocks.inventory.complete).toHaveBeenCalledExactlyOnceWith(9)
    expect(wrapper.find('[data-dialog="资产盘点执行"]').exists()).toBe(false)
  })

  test('manual quantity and notes save true values; view-only and completed reports contain no edit controls', async () => {
    wrapper = mountPage(AssetInventory)
    await flushPromises()
    let dialog = await openInventory()
    const quantity = dialog.get('[data-column="实盘数量"] input')
    await quantity.setValue(0)
    expect(mocks.inventory.updateItem).toHaveBeenCalledWith(9, 31, { actual_quantity: 0, status: '盘亏', notes: '' })
    const notes = dialog.get('[data-column="备注说明"] input')
    await notes.setValue('未找到设备')
    await notes.trigger('blur')
    await flushPromises()
    expect(mocks.inventory.updateItem).toHaveBeenLastCalledWith(9, 31, { actual_quantity: 0, status: '盘亏', notes: '未找到设备' })
    wrapper.unmount()
    wrapper = mountPage(AssetInventory, ['finance:assets:view'])
    await flushPromises()
    dialog = await openInventory()
    expect(dialog.findAll('input[type="number"]').length).toBe(0)
    expect(dialog.findAll('button').some(button => button.text() === '完成盘点提交')).toBe(false)
    wrapper.unmount()
    mocks.inventory.getList.mockResolvedValue({ data: { list: [{ ...task, status: '已完成' }], total: 1 } })
    mocks.inventory.getDetail.mockResolvedValue({ data: { ...task, status: '已完成', items: [{ ...item, actualQuantity: 1, status: '盘点相符' }] } })
    wrapper = mountPage(AssetInventory)
    await flushPromises()
    await selectFirst()
    await clickButton(wrapper.get('.journal-actions'), '查看盘点报告')
    dialog = wrapper.get('[data-dialog="资产盘点报告"]')
    expect(dialog.findAll('input[type="number"]').length).toBe(0)
    expect(dialog.text()).toContain('盘点相符')
  })
})

describe('asset report export contains loaded evidence', () => {
  test('waits for statistics and forecast, exports actual acquisition trend values, and refresh failure disables export', async () => {
    const forecast = deferred()
    mocks.api.getAssetDepreciationForecast.mockReturnValueOnce(forecast.promise)
    const createUrl = vi.fn().mockReturnValue('blob:asset-report')
    const revokeUrl = vi.fn()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: revokeUrl }))
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    wrapper = mountPage(AssetReports)
    await flushPromises()
    let exportButton = wrapper.findAll('button').find(button => button.text() === '导出报告')
    expect(exportButton.element.disabled).toBe(true)
    forecast.resolve({ data: [{ month: '2026-11', amount: 5 }] })
    await flushPromises()
    expect(exportButton.element.disabled).toBe(false)
    await clickButton(wrapper, '导出报告')
    expect(download).toHaveBeenCalledTimes(1)
    const blob = createUrl.mock.calls[0][0]
    const text = await new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsText(blob) })
    expect(text).toContain('资产新增趋势\n月份,新增数量,新增原值\n2026-10,2,100')
    expect(text).toContain('2026-11,5')
    expect(revokeUrl).toHaveBeenCalledWith('blob:asset-report')
    mocks.api.getAssetStats.mockRejectedValueOnce(errorResponse('不可用'))
    await clickButton(wrapper, '刷新数据')
    exportButton = wrapper.findAll('button').find(button => button.text() === '导出报告')
    expect(exportButton.element.disabled).toBe(true)
  })

  test('forecast selector ignores stale replies and uses the latest requested range', async () => {
    wrapper = mountPage(AssetReports)
    await flushPromises()
    const old = deferred()
    mocks.api.getAssetDepreciationForecast.mockReturnValueOnce(old.promise)
    await wrapper.get('select').setValue('3')
    mocks.api.getAssetDepreciationForecast.mockResolvedValueOnce({ data: [{ month: '2027-10', amount: 12 }] })
    await wrapper.get('select').setValue('12')
    await flushPromises()
    old.resolve({ data: [{ month: 'STALE', amount: 3 }] })
    await flushPromises()
    expect(mocks.api.getAssetDepreciationForecast).toHaveBeenLastCalledWith({ months: 12 })
    expect(mocks.charts.setOption.mock.calls.at(-1)[0].xAxis.data).toEqual(['2027-10'])
  })
})
