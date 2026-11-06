import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { effectScope, reactive, ref } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { Button, Search, showToast } from 'vant'
import { useRecordDetail } from '@/composables/useRecordDetail'
import BOMDetail from '@/views/baseData/BOMDetail.vue'
import ReportHistory from '@/views/production/ReportHistory.vue'
import UniversalListPage from '@/components/common/UniversalListPage.vue'

const state = vi.hoisted(() => ({ route: null, currentRoute: null, back: vi.fn(), push: vi.fn(), bom: vi.fn(), reports: vi.fn() }))
vi.mock('@/api', () => ({ baseDataApi: { getBom: state.bom }, productionApi: { getProductionReportDetail: state.reports } }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => ({ back: state.back, push: state.push, currentRoute: state.currentRoute }) }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn() }))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const scopes = []
const open = (component, props = {}) => {
  wrapper = shallowMount(component, { props, global: { renderStubDefaultSlot: true, directives: { permission: () => {} } } })
  return wrapper
}
beforeEach(() => {
  state.route = reactive({ params: { id: '5' }, query: {} })
  state.currentRoute = ref({ path: '/production/reports', query: {} })
  state.bom.mockReset().mockResolvedValue({ data: { id: 5, productName: '温控器', productCode: 'MAT-5', productSpecs: 'KTC-50', approved: 0,
    details: [{ id: 1, materialName: '基板', materialCode: 'PCB-1', quantity: '0', baseQuantity: 1, unitName: '块', isCritical: 1 }] } })
  state.reports.mockReset().mockResolvedValue({ data: { list: [], total: 0 } })
  state.back.mockReset(); state.push.mockReset(); showToast.mockReset()
})
afterEach(() => { wrapper?.unmount(); wrapper = null; scopes.splice(0).forEach(scope => scope.stop()) })

describe('mobile canonical business details and read recovery', () => {
  test('empty record identity never requests a protected detail', async () => {
    const scope = effectScope(); scopes.push(scope)
    const id = ref(''), loader = vi.fn()
    const detail = scope.run(() => useRecordDetail(id, loader))
    await flushPromises()
    expect(loader).not.toHaveBeenCalled()
    expect(detail.loading.value).toBe(false)
    expect(detail.record.value).toBeNull()
  })

  test('BOM failure is retryable and preserves canonical titles, zero usage and draft approval', async () => {
    state.bom.mockRejectedValueOnce(new Error('BOM读取失败'))
    open(BOMDetail); await flushPromises()
    expect(wrapper.vm.bom).toBeNull()
    const retry = wrapper.findAllComponents(Button).find(item => item.text().includes('重试加载'))
    expect(retry.exists()).toBe(true)
    retry.vm.$emit('click'); await flushPromises()
    expect(state.bom).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('温控器')
    expect(wrapper.text()).toContain('MAT-5')
    expect(wrapper.find('.comp-value.usage').text()).toContain('0 块')
    expect(wrapper.vm.isApproved).toBe(false)
    expect(wrapper.vm.isCritical(wrapper.vm.detailsList[0])).toBe(true)
    wrapper.findComponent(Search).vm.$emit('update:modelValue', 'PCB-1')
    expect(wrapper.vm.filteredDetails).toHaveLength(1)
  })

  test('an old BOM response cannot replace a newly selected BOM', async () => {
    const old = deferred(); state.bom.mockReturnValueOnce(old.promise)
    open(BOMDetail)
    state.route.params.id = '6'; state.bom.mockResolvedValueOnce({ data: { id: 6, productName: '当前BOM', approvedBy: 7, details: [] } })
    await flushPromises()
    old.resolve({ data: { id: 5, productName: '旧BOM', details: [] } }); await flushPromises()
    expect(wrapper.vm.bom.productName).toBe('当前BOM')
    expect(wrapper.vm.isApproved).toBe(true)
    expect(wrapper.text()).not.toContain('旧BOM')
  })

  test.each(['success', 'error'])('leaving a BOM read ignores its late %s and does not toast', async outcome => {
    const pending = deferred(); state.bom.mockReturnValueOnce(pending.promise)
    open(BOMDetail); const vm = wrapper.vm
    wrapper.unmount(); wrapper = null
    if (outcome === 'success') pending.resolve({ data: { id: 5, productName: '迟到BOM' } })
    else pending.reject(new Error('迟到读取失败'))
    await flushPromises()
    expect(vm.bom).toBeNull()
    expect(showToast).not.toHaveBeenCalled()
  })

  test('report list and popup preserve pure camel zero counts and hours over unrelated aliases', async () => {
    state.reports.mockResolvedValue({ data: { list: [{ id: 1, reportNo: 'R1', taskCode: 'T1', productName: '报工产品', qualifiedQuantity: '0', defectiveQuantity: 0,
      completedQuantity: 0, reportQuantity: 99, actualHours: 0, workHours: 99, operatorName: '操作员', reportTime: '2026-11-06 10:00:00', unit: '个' }], total: 1 } })
    open(ReportHistory); await flushPromises()
    expect(wrapper.vm.reports[0]).toMatchObject({ completedQuantity: 0, qualifiedQuantity: 0, defectiveQuantity: 0, workHours: 0, taskCode: 'T1', productName: '报工产品' })
    await wrapper.find('.list-card').trigger('click')
    expect(wrapper.vm.reportDetailFields).toMatchObject({ 完成数量: '0 个', 合格数量: '0 个', 不良数量: '0 个', 工时: '0 小时', 报工单号: 'R1', 操作工: '操作员' })
    expect(wrapper.vm.statsData.map(item => item.value)).toEqual([1, 0, 0])
  })

  test('report alternative business quantities remain supported without guessing missing amounts', async () => {
    state.reports.mockResolvedValue({ data: { list: [{ id: 1, qualifiedQuantity: 2, unqualifiedQuantity: 3, reportQuantity: 5, workHours: 2 }, { id: 2, reportNo: 'R2' }], total: 2 } })
    open(ReportHistory); await flushPromises()
    expect(wrapper.vm.reports[0]).toMatchObject({ completedQuantity: 5, defectiveQuantity: 3, workHours: 2 })
    expect(wrapper.vm.reports[1]).toMatchObject({ completedQuantity: '—', qualifiedQuantity: '—', defectiveQuantity: '—', workHours: '—' })
  })

  test('the public list renders stock, money and function-derived zero values, including camel minStock', async () => {
    const loader = vi.fn().mockResolvedValue({ data: { list: [{ id: 1, name: '零库存物料', quantity: 0, amount: 0, minStock: 1 }], total: 1 } })
    open(UniversalListPage, { apiFunction: loader, config: { title: '物料', fields: { id: 'id', title: 'name', details: [
      { label: '库存', field: 'quantity' }, { label: '金额', field: 'amount', format: 'money' }, { label: '计算值', field: item => item.quantity }
    ] }, stats: [{ field: 'lowStock', label: '低库存' }] } })
    await flushPromises()
    expect(wrapper.findAll('.detail-value').map(item => item.text())).toEqual(['0', '0.00', '0'])
    expect(wrapper.vm.statistics.lowStock).toBe(1)
  })
})
