import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ReplacementOrders from '@/views/quality/ReplacementOrders.vue'
import ReworkTasks from '@/views/quality/ReworkTasks.vue'
import ScrapRecords from '@/views/quality/ScrapRecords.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => {
  const api = () => ({ list: vi.fn(), detail: vi.fn(), statistics: vi.fn(), update: vi.fn() })
  return { replacement: api(), rework: api(), scrap: api(), error: vi.fn(), denied: new Set() }
})
vi.mock('@/api/afterSales', () => ({ replacementOrderApi: {
  getReplacementOrders: mocks.replacement.list,
  getReplacementOrderById: mocks.replacement.detail,
  getStatistics: mocks.replacement.statistics,
  updateReplacementOrder: mocks.replacement.update
} }))
vi.mock('@/api/quality', () => ({ qualityApi: {
  reworkTasks: { getList: mocks.rework.list, getDetail: mocks.rework.detail,
    getStatistics: mocks.rework.statistics, update: mocks.rework.update },
  scrapRecords: { getList: mocks.scrap.list, getDetail: mocks.scrap.detail,
    getStatistics: mocks.scrap.statistics, update: mocks.scrap.update }
} }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: permission => !mocks.denied.has(permission) }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: mocks.error, warning: vi.fn() } }))
vi.mock('@/components/inventory/InventoryApprovalPanel.vue', () => ({ default: { template: '<div class="approval-panel"/>' } }))

const TableStub = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', { class: 'test-table' }, (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, { property: 'id' }, event),
    onDblclick: event => emit('row-dblclick', row, { property: 'id' }, event)
  }, row.materialName)))
})
const ButtonStub = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>'
}
const SlotStub = { template: '<div><slot/></div>' }
const row = (id, status = 'pending') => ({ id, status, replacementNo: `DOC-${id}`,
  reworkNo: `DOC-${id}`, scrapNo: `DOC-${id}`, materialName: `物料${id}`, quantity: 10,
  note: `备注${id}`, reworkInstructions: `说明${id}`, scrapDate: '2026-10-25' })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const pages = [
  { name: 'ReplacementOrders', Page: ReplacementOrders, title: '换货单详情', kind: 'replacement', editTitle: '编辑换货单', permission: 'quality:replacement:update' },
  { name: 'ReworkTasks', Page: ReworkTasks, title: '返工任务详情', kind: 'rework', editTitle: '编辑返工任务', permission: 'quality:rework:update' },
  { name: 'ScrapRecords', Page: ScrapRecords, title: '报废记录详情', kind: 'scrap', editTitle: '编辑报废记录', permission: 'quality:scrap:update' }
]
let wrapper
beforeEach(() => {
  mocks.denied.clear()
  mocks.error.mockClear()
  for (const kind of ['replacement', 'rework', 'scrap']) {
    mocks[kind].list.mockReset().mockResolvedValue({ data: { items: [row(1), row(2, 'cancelled')], total: 2 } })
    mocks[kind].detail.mockReset().mockImplementation(id => Promise.resolve({ data: row(id, Number(id) === 2 ? 'cancelled' : 'pending') }))
    mocks[kind].statistics.mockReset().mockResolvedValue({ data: {} })
    mocks[kind].update.mockReset().mockResolvedValue({})
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())

const mountPage = async ({ Page, name }) => {
  const source = readFileSync(resolve(process.cwd(), `src/views/quality/${name}.vue`), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
    match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
  ]))
  wrapper = mount(Page, { global: {
    components: { BusinessTable, AppDialog },
    stubs: {
      ...stubs, AppDialog: false, BusinessTable: false,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      ElButton: ButtonStub, ElTable: TableStub, ElCard: SlotStub,
      ElRow: SlotStub, ElCol: SlotStub, ElDescriptions: SlotStub, ElDescriptionsItem: SlotStub
    },
    directives: { loading() {}, permission(element, binding) {
      const values = Array.isArray(binding.value) ? binding.value : [binding.value]
      if (values.every(value => mocks.denied.has(value))) element.style.display = 'none'
    } }
  } })
  await flushPromises()
}
const detail = title => wrapper.get(`[data-dialog="${title}"]`)
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)

describe.each(pages)('$name list detail navigation', page => {
  test('a failed new opening cannot reveal content retained from the previous session', async () => {
    await mountPage(page)
    await wrapper.vm.viewDetail(row(1))
    wrapper.vm.detailDialogVisible = false
    const pending = deferred()
    mocks[page.kind].detail.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    const older = wrapper.vm.viewDetail(row(2))
    await wrapper.vm.viewDetail(row(3))
    expect(wrapper.vm.detailDialogVisible).toBe(false)
    pending.resolve({ data: row(2) })
    await older
    expect(wrapper.vm.detailDialogVisible).toBe(false)
    expect(wrapper.vm.detailData.id).toBe(1)
    await wrapper.vm.viewDetail(row(2))
    expect(wrapper.vm.detailDialogVisible).toBe(true)
    expect(wrapper.vm.detailData.id).toBe(2)
  })

  test('has one navigation set, disables loading and boundaries, and uses current record actions', async () => {
    await mountPage(page)
    await wrapper.get('[data-row-id="1"]').trigger('dblclick')
    await flushPromises()
    const dialog = () => detail(page.title)
    const api = mocks[page.kind]
    expect(api.detail).toHaveBeenCalledExactlyOnceWith(1)
    expect(dialog().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeDefined()
    await button(dialog(), '编辑').trigger('click')
    expect(wrapper.vm.currentRow.id).toBe(1)
    expect(detail(page.editTitle).exists()).toBe(true)
    wrapper.vm.editDialogVisible = false
    await flushPromises()

    const pending = deferred()
    api.detail.mockReturnValueOnce(pending.promise)
    await button(dialog(), '下一条').trigger('click')
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeUndefined()
    button(dialog(), '下一条').element.click()
    expect(api.detail.mock.calls).toEqual([[1], [2]])
    pending.resolve({ data: row(2, 'cancelled') })
    await flushPromises()
    expect(dialog().text()).toContain('DOC-2')
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeUndefined()
    await button(dialog(), '上一条').trigger('click')
    await flushPromises()
    expect(dialog().text()).toContain('DOC-1')
  })

  test('a stale result or failure cannot replace a newer record or reopen a closed dialog', async () => {
    await mountPage(page)
    const api = mocks[page.kind]
    const first = deferred()
    api.detail.mockReturnValueOnce(first.promise)
    const older = wrapper.vm.viewDetail(row(1))
    await wrapper.vm.viewDetail(row(2, 'cancelled'))
    first.reject(new Error('stale failure'))
    await older
    expect(wrapper.vm.detailData.id).toBe(2)
    expect(mocks.error).not.toHaveBeenCalled()

    const closing = deferred()
    api.detail.mockReturnValueOnce(closing.promise)
    const pending = wrapper.vm.viewDetail(row(1))
    await flushPromises()
    await button(detail(page.title), '关闭').trigger('click')
    closing.resolve({ data: row(1) })
    await pending
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
    expect(wrapper.vm.detailData.id).toBe(2)
    expect(wrapper.vm.detailLoading).toBe(false)
    wrapper.findAllComponents(AppDialog).find(dialog => dialog.props('title') === page.title).vm.$emit('closed')
    expect(wrapper.vm.detailData).toBeNull()
  })

  test('mutation refreshes the open detail and its status-sensitive actions', async () => {
    await mountPage(page)
    const api = mocks[page.kind]
    await wrapper.vm.viewDetail(row(1))
    await flushPromises()
    await button(detail(page.title), '编辑').trigger('click')
    api.detail.mockResolvedValueOnce({ data: row(1, 'cancelled') })
    await wrapper.vm.submitEdit()
    await flushPromises()
    expect(api.update).toHaveBeenCalledWith(1, expect.any(Object))
    expect(api.detail.mock.calls).toEqual([[1], [1]])
    expect(wrapper.vm.detailData.status).toBe('cancelled')
    expect(button(detail(page.title), '编辑')).toBeUndefined()
  })

  test('detail reuses the same action permission as its list', async () => {
    mocks.denied.add(page.permission)
    await mountPage(page)
    await wrapper.vm.viewDetail(row(1))
    await flushPromises()
    expect(button(detail(page.title), '编辑').isVisible()).toBe(false)
  })
})
