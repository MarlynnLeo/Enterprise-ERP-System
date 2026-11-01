import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ProductProcessRoutes from '@/views/baseData/ProductProcessRoutes.vue'
import EquipmentList from '@/views/equipment/EquipmentList.vue'
import EightDReport from '@/views/quality/EightDReport.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => {
  const api = () => ({ list: vi.fn(), detail: vi.fn(), update: vi.fn(), remove: vi.fn() })
  return { process: api(), equipment: api(), report: api(), submitReview: vi.fn(), confirm: vi.fn(), error: vi.fn(), allowed: true }
})
vi.mock('@/api/baseData', () => ({ baseDataApi: {
  getProcessTemplates: mocks.process.list, getProcessTemplate: mocks.process.detail,
  getProcessMaterialOptions: async () => ({ data: [] }), updateProcessTemplateStatus: mocks.process.update,
  deleteProcessTemplate: mocks.process.remove
} }))
vi.mock('@/api/assembly', () => ({ workStationApi: { getList: async () => ({ data: [] }) } }))
vi.mock('@/api', () => ({ equipmentApi: {
  getEquipmentList: mocks.equipment.list, getEquipmentById: mocks.equipment.detail,
  getEquipmentStats: async () => ({ data: {} }), deleteEquipment: mocks.equipment.remove
} }))
vi.mock('@/api/quality', () => ({ eightDReportApi: {
  getReports: mocks.report.list, getReportById: mocks.report.detail,
  getStatistics: async () => ({ data: {} }), submitReview: mocks.submitReview,
  deleteReport: mocks.report.remove
} }))
vi.mock('@/api/nonconformingProductApi', () => ({ default: { getList: async () => ({ data: [] }) } }))
vi.mock('@/api/common', () => ({ commonApi: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => mocks.allowed }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [], loadUserListOptions: async () => [] }))
vi.mock('@/utils/lazyVendors', () => ({ loadExcelJS: vi.fn(), loadHtml2Pdf: vi.fn() }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('@/views/baseData/components/ProcessTemplatePreviewDialog.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: mocks.error, warning: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const TableStub = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', {}, (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, { property: 'id' }, event),
    onDblclick: event => emit('row-dblclick', row, { property: 'id' }, event)
  }, row.name || row.title)))
})
const ButtonStub = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' }
const SlotStub = { template: '<div><slot/></div>' }
const row = (id, kind) => ({ id, code: `DOC-${id}`, reportNo: `DOC-${id}`, title: `报告${id}`, name: `记录${id}`,
  productId: 10 + id, productCode: `MAT-${id}`, productName: `产品${id}`, version: 'V1',
  status: kind === 'process' ? 0 : kind === 'report' ? 'draft' : 'normal', currentPhase: 'draft',
  details: [], specs: `完整规格${id}`, description: `完整说明${id}`, d2_problem_description: `完整问题${id}` })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const pages = [
  { name: 'baseData/ProductProcessRoutes', Page: ProductProcessRoutes, title: '产品工艺详情', kind: 'process', view: 'viewRoute', data: 'viewData', visible: 'viewVisible' },
  { name: 'equipment/EquipmentList', Page: EquipmentList, title: '设备详情', kind: 'equipment', view: 'viewEquipment', data: 'currentEquipment', visible: 'viewDialogVisible' },
  { name: 'quality/EightDReport', Page: EightDReport, title: '8D报告详情', kind: 'report', view: 'handleView', data: 'detailData', visible: 'detailDialogVisible' }
]
let wrapper
beforeEach(() => {
  mocks.allowed = true
  mocks.error.mockClear()
  mocks.confirm.mockResolvedValue(true)
  mocks.submitReview.mockReset().mockResolvedValue({})
  for (const kind of ['process', 'equipment', 'report']) {
    mocks[kind].list.mockReset().mockResolvedValue({ data: { list: [row(1, kind), row(2, kind)], total: 2 } })
    mocks[kind].detail.mockReset().mockImplementation(id => Promise.resolve({ data: row(id, kind) }))
    mocks[kind].update.mockReset().mockResolvedValue({})
    mocks[kind].remove.mockReset().mockResolvedValue({})
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
const mountPage = async ({ Page, name }) => {
  const source = readFileSync(resolve(process.cwd(), `src/views/${name}.vue`), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
    match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
  ]))
  wrapper = mount(Page, { global: {
    components: { BusinessTable, AppDialog },
    stubs: {
      ...stubs, AppDialog: false, BusinessTable: false,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      ElButton: ButtonStub, ElTable: TableStub, ElCard: SlotStub,
      ElRow: SlotStub, ElCol: SlotStub, ElDescriptions: SlotStub, ElDescriptionsItem: SlotStub,
      ElPopconfirm: { emits: ['confirm'], template: '<div @click="$emit(\'confirm\')"><slot name="reference"/></div>' },
      TableRowActions: SlotStub
    },
    directives: { loading() {}, permission(element) { if (!mocks.allowed) element.style.display = 'none' } }
  } })
  await flushPromises()
}
const detail = title => wrapper.get(`[data-dialog="${title}"]`)
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)

describe.each(pages)('$name main list detail navigation', page => {
  test('renders one navigation set and blocks boundaries and duplicate clicks during loading', async () => {
    await mountPage(page)
    await wrapper.get('.business-journal [data-row-id="1"]').trigger('dblclick')
    await flushPromises()
    const dialog = () => detail(page.title)
    expect(mocks[page.kind].detail).toHaveBeenCalledExactlyOnceWith(1)
    expect(dialog().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '下一条').element.disabled).toBe(false)
    expect(button(dialog(), '编辑')).toBeDefined()
    expect(button(dialog(), '查看')).toBeUndefined()
    const pending = deferred()
    mocks[page.kind].detail.mockReturnValueOnce(pending.promise)
    await button(dialog(), '下一条').trigger('click')
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(button(dialog(), '编辑')).toBeUndefined()
    button(dialog(), '下一条').element.click()
    expect(mocks[page.kind].detail.mock.calls).toEqual([[1], [2]])
    pending.resolve({ data: row(2, page.kind) })
    await flushPromises()
    expect(wrapper.vm[page.data].id).toBe(2)
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    await button(dialog(), '上一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[page.data].id).toBe(1)
  })

  test('late failures cannot replace newer records and closed dialogs discard pending results', async () => {
    await mountPage(page)
    const older = deferred()
    mocks[page.kind].detail.mockReturnValueOnce(older.promise)
    const first = wrapper.vm[page.view](row(1, page.kind))
    await wrapper.vm[page.view](row(2, page.kind))
    older.reject(new Error('old failure'))
    await first
    expect(wrapper.vm[page.data].id).toBe(2)
    expect(mocks.error).not.toHaveBeenCalled()
    const closing = deferred()
    mocks[page.kind].detail.mockReturnValueOnce(closing.promise)
    const pending = wrapper.vm[page.view](row(1, page.kind))
    await flushPromises()
    await button(detail(page.title), '关闭').trigger('click')
    closing.resolve({ data: row(1, page.kind) })
    await pending
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.vm[page.data]?.id).toBe(2)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
  })

  test('editing from detail preserves full record fields and closes detail navigation before the form opens', async () => {
    await mountPage(page)
    await wrapper.vm[page.view](row(1, page.kind))
    await flushPromises()
    await button(detail(page.title), '编辑').trigger('click')
    await flushPromises()
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
    const form = page.kind === 'process' ? wrapper.vm.draft : page.kind === 'equipment' ? wrapper.vm.form : wrapper.vm.formData
    expect(form).toMatchObject(page.kind === 'process' ? { id: 1, productId: 11, description: '完整说明1' }
      : page.kind === 'equipment' ? { id: 1, specs: '完整规格1' } : { title: '报告1', d2_problem_description: '完整问题1' })
    const formDialog = wrapper.findAll('[data-dialog]').find(dialog => dialog.attributes('data-dialog').startsWith('编辑'))
    expect(formDialog.find('.app-dialog__navigation').exists()).toBe(false)
  })
})

describe('detail record state transitions', () => {
  test.each(pages)('$kind failed opening cannot expose the previous session', async page => {
    await mountPage(page)
    await wrapper.vm[page.view](row(1, page.kind))
    wrapper.vm[page.visible] = false
    const pending = deferred()
    mocks[page.kind].detail.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    const older = wrapper.vm[page.view](row(2, page.kind))
    await wrapper.vm[page.view](row(3, page.kind))
    expect(wrapper.vm[page.visible]).toBe(false)
    pending.resolve({ data: row(2, page.kind) })
    await older
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.vm[page.data].id).toBe(1)
  })

  test('process status action refreshes the current detail and its available actions', async () => {
    const page = pages[0]
    await mountPage(page)
    await wrapper.vm.viewRoute(row(1, 'process'))
    await flushPromises()
    mocks.process.detail.mockResolvedValueOnce({ data: { ...row(1, 'process'), status: 1 } })
    await button(detail(page.title), '启用').trigger('click')
    await flushPromises()
    expect(mocks.process.update).toHaveBeenCalledExactlyOnceWith(1, 1)
    expect(wrapper.vm.viewData.status).toBe(1)
    expect(button(detail(page.title), '编辑')).toBeUndefined()
    expect(button(detail(page.title), '新版本')).toBeDefined()
  })

  test('8D submit action refreshes status and hides editing while review form has no navigation', async () => {
    const page = pages[2]
    await mountPage(page)
    await wrapper.vm.handleView(row(1, 'report'))
    await flushPromises()
    mocks.report.detail.mockResolvedValueOnce({ data: { ...row(1, 'report'), status: 'review', currentPhase: 'd1_d3' } })
    await button(detail(page.title), '提交初审').trigger('click')
    await flushPromises()
    expect(mocks.submitReview).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.vm.detailData.status).toBe('review')
    expect(button(detail(page.title), '编辑')).toBeUndefined()
    await button(detail(page.title), '审核').trigger('click')
    expect(wrapper.vm.detailDialogVisible).toBe(false)
    expect(detail('审核8D报告').find('.app-dialog__navigation').exists()).toBe(false)
    expect(wrapper.vm.currentRow.id).toBe(1)
  })
})
