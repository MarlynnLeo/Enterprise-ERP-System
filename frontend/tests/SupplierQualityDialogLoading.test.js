import { flushPromises, shallowMount } from '@vue/test-utils'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import SupplierQualityScorecard from '@/views/quality/SupplierQualityScorecard.vue'

const mocks = vi.hoisted(() => ({
  getSupplierScores: vi.fn(), getSupplierRanking: vi.fn(), getSupplierTrend: vi.fn(), error: vi.fn()
}))
vi.mock('@/api/quality', () => ({ qualityApi: mocks }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error } }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper
const stubs = Object.fromEntries([...readFileSync(resolve(process.cwd(), 'src/views/quality/SupplierQualityScorecard.vue'), 'utf8')
  .matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
  match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
]))
beforeEach(async () => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.getSupplierScores.mockResolvedValue({ data: { list: [], total: 0 } })
  wrapper = shallowMount(SupplierQualityScorecard, { global: {
    config: { warnHandler() {} }, directives: { permission() {}, loading() {} },
    stubs: { ...stubs, AppDialog: { name: 'AppDialog', props: ['modelValue', 'loading', 'title'], template: '<section />' } }
  } })
  await flushPromises()
})
afterEach(() => wrapper?.unmount())

test('a failed reopened ranking stays closed even while an earlier ranking is still pending', async () => {
  mocks.getSupplierRanking.mockResolvedValueOnce({ data: [{ supplierName: '甲' }] })
  await wrapper.vm.fetchRanking()
  wrapper.vm.rankingVisible = false
  const pending = deferred()
  mocks.getSupplierRanking.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
  const older = wrapper.vm.fetchRanking()
  await wrapper.vm.fetchRanking()
  expect(wrapper.vm.rankingVisible).toBe(false)
  pending.resolve({ data: [{ supplierName: '乙' }] })
  await older
  expect(wrapper.vm.rankingVisible).toBe(false)
  expect(wrapper.vm.rankingData).toEqual([{ supplierName: '甲' }])
})

test('ranking commits its period with its content and preserves it through a failed refresh', async () => {
  mocks.getSupplierRanking.mockResolvedValueOnce({ data: [{ supplierName: '甲' }] })
  wrapper.vm.selectedPeriod = '2026-09'
  await wrapper.vm.fetchRanking()
  const pending = deferred()
  mocks.getSupplierRanking.mockReturnValueOnce(pending.promise)
  wrapper.vm.selectedPeriod = '2026-10'
  const request = wrapper.vm.fetchRanking()
  await flushPromises()
  const dialog = wrapper.findAllComponents({ name: 'AppDialog' })[0]
  expect(dialog.props('loading')).toBe(true)
  expect(dialog.props('title')).toContain('2026-09')
  expect(wrapper.vm.rankingData).toEqual([{ supplierName: '甲' }])
  pending.reject(new Error('无法读取'))
  await request
  expect(wrapper.vm.rankingPeriod).toBe('2026-09')
  expect(wrapper.vm.rankingData).toEqual([{ supplierName: '甲' }])
  expect(dialog.props('loading')).toBe(false)
})

test.each(['resolve', 'reject'])('a late trend %s cannot replace a newer supplier or reopen a closed dialog', async settle => {
  const old = deferred()
  mocks.getSupplierTrend.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: [{ period: '2026-10' }] })
  const first = wrapper.vm.handleRowClick({ supplierId: 1, supplierName: '甲' })
  await wrapper.vm.handleRowClick({ supplierId: 2, supplierName: '乙' })
  old[settle](settle === 'resolve' ? { data: [{ period: '2025-01' }] } : new Error('旧失败'))
  await first
  expect(wrapper.vm.trendSupplierName).toBe('乙')
  expect(wrapper.vm.trendData).toEqual([{ period: '2026-10' }])
  expect(mocks.error).not.toHaveBeenCalled()
  const pending = deferred()
  mocks.getSupplierTrend.mockReturnValueOnce(pending.promise)
  const request = wrapper.vm.handleRowClick({ supplierId: 3, supplierName: '丙' })
  wrapper.vm.trendVisible = false
  pending.resolve({ data: [{ period: '2024-01' }] })
  await request
  expect(wrapper.vm.trendVisible).toBe(false)
  expect(wrapper.vm.trendSupplierName).toBe('乙')
})
