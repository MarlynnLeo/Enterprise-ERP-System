import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { computed, defineComponent, h, inject, provide } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import EmployeeSkills from '@/views/hr/EmployeeSkills.vue'

const mocks = vi.hoisted(() => ({ list: vi.fn(), categories: vi.fn() }))
vi.mock('@/api/productionAssist', () => ({ employeeSkillApi: { getList: mocks.list, getCategories: mocks.categories } }))
const slot = { template: '<div><slot /><slot name="actions" /></div>' }
const table = defineComponent({
  props: ['data'],
  setup(props, { slots }) {
    provide('skillRows', computed(() => props.data))
    return () => h('div', slots.default?.())
  }
})
const column = defineComponent({
  props: ['prop'],
  setup(props, { slots }) {
    const rows = inject('skillRows')
    return () => h('div', { 'data-column': props.prop }, rows.value.map(row =>
      h('div', slots.default ? slots.default({ row }) : String(row[props.prop] ?? ''))
    ))
  }
})
const global = {
  directives: { loading: () => {}, permission: () => {} },
  stubs: {
    PageHeader: slot, FinanceQueryCard: true, ElCard: slot, BusinessTable: table, ElTableColumn: column,
    ElButton: true, ElTag: slot, ElPagination: true, ElIcon: true, AppDialog: true,
    ElInput: true, ElFormItem: true, ElOption: true, ElSelect: true, ElTable: true,
    EmptyState: true, ElCol: true, ElRow: true, ElDatePicker: true, ElForm: true
  }
}
let wrapper
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  mocks.list.mockResolvedValue({ data: { list: [
    { id: 1, expiryDate: '2026-11-05' },
    { id: 2, expiryDate: '2026-11-06' },
    { id: 3, expiryDate: '2026-11-07' },
    { id: 4, expiryDate: null }
  ], total: 4 } })
  mocks.categories.mockResolvedValue({ data: [] })
})
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.useRealTimers() })

test.each([1, 12, 23])('keeps a certificate valid throughout its expiry day at %i:00', async hour => {
  vi.setSystemTime(new Date(2026, 10, 6, hour))
  wrapper = mount(EmployeeSkills, { global })
  await flushPromises()
  const cells = wrapper.find('[data-column="expiryDate"]').findAll('span')
  expect(cells.map(cell => cell.text())).toEqual(['2026-11-05', '2026-11-06', '2026-11-07', '-'])
  expect(cells.map(cell => cell.classes().includes('text-danger'))).toEqual([true, false, false, false])
})

test('marks the certificate expired when refreshed on the following business day', async () => {
  vi.setSystemTime(new Date(2026, 10, 6, 23, 59, 59))
  wrapper = mount(EmployeeSkills, { global })
  await flushPromises()
  vi.setSystemTime(new Date(2026, 10, 7, 0))
  await wrapper.vm.fetchData()
  await flushPromises()
  const cells = wrapper.find('[data-column="expiryDate"]').findAll('span')
  expect(cells.map(cell => cell.classes().includes('text-danger'))).toEqual([true, true, false, false])
})
