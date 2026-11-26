import './helpers/registerBusinessTable'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, inject, provide } from 'vue'
import InventoryOutbound from '@/views/inventory/InventoryOutbound.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import {
  getInboundOutboundStatusColor,
  getInboundOutboundStatusText,
  getInventoryTransactionTypeText
} from '@/constants/systemConstants'

const mocks = vi.hoisted(() => ({
  get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn(), confirm: vi.fn(), prompt: vi.fn(),
  success: vi.fn(), error: vi.fn(), warning: vi.fn(), loadLocationOptions: vi.fn(),
  generateByDefaultTemplate: vi.fn(), previewDocument: vi.fn(),
}))

// Preserve the API wrapper so these checks include the request sent to the server.
vi.mock('@/services/axiosInstance', () => ({ api: { get: mocks.get, put: mocks.put, post: mocks.post, delete: mocks.delete } }))
vi.mock('@/api', async () => ({
  inventoryApi: (await import('@/api/inventory')).inventoryApi,
  productionApi: { getProductionTasks: async () => ({ data: [] }) },
  systemApi: { getDepartments: async () => ({ data: [] }) },
  baseDataApi: {},
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ user: { id: 7 }, realName: '仓库管理员', hasPermission: () => true, canViewInventoryApproval: false }),
}))
vi.mock('@/stores/dictionary', () => ({
  useDictionaryStore: () => ({ getOptions: () => [], fetchDictionary: async () => {} }),
}))
vi.mock('@/services/printService', () => ({ default: {
  generateByDefaultTemplate: mocks.generateByDefaultTemplate, previewDocument: mocks.previewDocument,
} }))
vi.mock('@/utils/optionLoaders', () => ({ loadLocationOptions: mocks.loadLocationOptions }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm, prompt: mocks.prompt } }))

const slotStub = { template: '<div><slot /></div>' }
const formStub = { methods: { validate: async () => true, resetFields: () => {} }, template: '<div><slot /></div>' }
const buttonStub = {
  props: ['loading', 'disabled'], emits: ['click'],
  template: '<button :disabled="loading || disabled" @click="$emit(\'click\')"><slot /></button>',
}
const popconfirmStub = {
  name: 'PopconfirmStub', props: ['title'], emits: ['confirm'],
  template: '<div class="confirmation"><slot name="reference" /></div>',
}
const queryCardStub = {
  name: 'QueryCardStub', props: ['model'], emits: ['search', 'reset'],
  template: '<div><slot name="basic" /><slot name="advanced" /></div>',
}
const paginationStub = {
  name: 'PaginationStub', props: ['currentPage', 'pageSize', 'total'], emits: ['size-change', 'current-change'],
  template: '<div />',
}
const tableStub = defineComponent({
  props: ['data', 'rowKey'],
  emits: ['selection-change', 'row-click'],
  setup(props, { slots, emit, expose }) {
    expose({ clearSelection: () => emit('selection-change', []) })
    provide('testTableRows', computed(() => props.data || []))
    return () => h('div', { class: 'rendered-table' }, slots.default?.())
  },
})
const columnStub = defineComponent({
  props: ['prop', 'label', 'type', 'selectable'],
  setup(props, { slots }) {
    const rows = inject('testTableRows', computed(() => []))
    return () => h('div', { 'data-column': props.prop || props.label }, rows.value.map(row =>
      h('div', { 'data-row-id': row.id }, slots.default ? slots.default({ row }) : String(row[props.prop] ?? '')),
    ))
  },
})

let wrapper
let rows
let statistics
const listResponse = () => ({ data: { list: structuredClone(rows), total: rows.length, statistics } })
const listCalls = () => mocks.get.mock.calls.filter(([url]) => url === '/inventory/outbound')
const latestQuery = () => listCalls().at(-1)[1].params
const mainTable = () => wrapper.find('.rendered-table')
const detailDialog = () => wrapper.find('[data-dialog="出库单详情"]')
const detailButtons = () => detailDialog().findAll('footer button').map(button => button.text()).filter(text => !['上一条', '下一条'].includes(text))
const selectMainRow = async (index = 0) => {
  const table = wrapper.findComponent(tableStub)
  table.vm.$emit('row-click', table.props('data')[index], { property: 'outboundNo' }, { target: document.createElement('td') })
  await flushPromises()
}

beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  rows = [{ id: 11, outboundNo: 'OUT-TEST-11', status: 'draft', items: [] }]
  statistics = undefined
  mocks.loadLocationOptions.mockResolvedValue([])
  mocks.confirm.mockResolvedValue('confirm')
  mocks.get.mockImplementation(async (url) => {
    if (url === '/inventory/outbound') return listResponse()
    const id = Number(url.match(/^\/inventory\/outbound\/(\d+)$/)?.[1])
    const row = rows.find(row => row.id === id)
    if (row) return { data: structuredClone(row) }
    throw new Error(`Unexpected GET ${url}`)
  })
  mocks.put.mockImplementation(async (url, { newStatus }) => {
    const id = Number(url.match(/\/outbound\/(\d+)\/status$/)?.[1])
    rows.find(row => row.id === id).status = newStatus
    return { data: {} }
  })
})

afterEach(() => wrapper?.unmount())

const openPage = async () => {
  wrapper = mount(InventoryOutbound, {
    global: {
      components: { AppDialog },
      stubs: {
        PageHeader: true, FinanceQueryCard: queryCardStub, EmptyState: true, TableRowActions: slotStub,
        InventoryApprovalPanel: true, InventoryBatchApproval: true,
        ElDialog: {
          props: ['modelValue', 'title'],
          template: '<section v-if="modelValue" :data-dialog="title"><slot /><footer><slot name="footer" /></footer></section>',
        },
        ElTable: tableStub, ElTableColumn: columnStub, ElPagination: paginationStub,
        ElRow: slotStub, ElCol: slotStub, ElCard: slotStub, ElButton: buttonStub,
        ElIcon: true, ElTag: { props: ['type'], template: '<span :data-tag-type="type"><slot /></span>' },
        ElInput: true, ElAutocomplete: true, ElSelect: true, ElOption: true, ElDatePicker: true,
        ElForm: formStub, ElFormItem: slotStub, ElPopconfirm: popconfirmStub, ElDivider: true,
        ElDescriptions: slotStub, ElDescriptionsItem: slotStub, ElTooltip: slotStub,
      },
      directives: {
        loading: () => {},
        permission: (element, binding) => { element.setAttribute('data-permission', binding.value) },
      },
    },
  })
  await flushPromises()
}

describe('outbound interaction parity with inbound', () => {
  test('shares existing print selections with batch approval and keeps all business states selectable', async () => {
    rows = [
      { id: 11, outboundNo: 'OUT-11', status: 'draft', items: [] },
      { id: 12, outboundNo: 'OUT-12', status: 'completed', financeStatus: 'approved', items: [] },
      { id: 13, outboundNo: 'OUT-13', status: 'partial_completed', financeStatus: 'pending', items: [] },
    ]
    await openPage()
    const table = wrapper.findComponent(tableStub)
    const selection = table.findAllComponents(columnStub).find(column => column.props('type') === 'selection')
    expect(wrapper.findComponent({ name: 'BusinessTable' }).props('rowKey')).toBe('id')
    expect(table.props('rowKey')(table.props('data')[0])).toBe(String(rows[0].id))
    for (const row of rows) expect(selection.props('selectable')(row)).toBe(true)
    table.vm.$emit('selection-change', rows)
    await flushPromises()
    const batch = wrapper.findComponent({ name: 'InventoryBatchApproval' })
    expect(batch.props()).toMatchObject({ selectedRows: rows, sourceType: 'outbound', sourceNoKey: 'outboundNo', disabled: false })
    expect(wrapper.find('.floating-batch-bar').text()).toContain('批量打印')
    table.vm.$emit('row-click', rows[0], { type: 'selection' }, { target: document.createElement('div') })
    await flushPromises()
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    batch.vm.$emit('clear')
    expect(wrapper.vm.selectedOutbounds).toEqual([])
  })

  test('clears outbound selections on filters, replacement data, loading, and leaving the page', async () => {
    await openPage()
    const select = () => wrapper.vm.handleSelectionChange(rows)
    select()
    wrapper.vm.searchForm.outboundNo = 'OUT-12'
    expect(wrapper.vm.selectedOutbounds).toEqual([])
    select()
    wrapper.vm.outboundList = [{ ...rows[0], id: 12 }]
    expect(wrapper.vm.selectedOutbounds).toEqual([])
    select()
    let finish
    mocks.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    wrapper.vm.handleCurrentChange(2)
    expect(wrapper.vm.selectedOutbounds).toEqual([])
    select()
    expect(wrapper.vm.selectedOutbounds).toEqual([])
    await flushPromises()
    expect(wrapper.findComponent({ name: 'InventoryBatchApproval' }).props('disabled')).toBe(true)
    const selection = wrapper.findComponent(tableStub).findAllComponents(columnStub).find(column => column.props('type') === 'selection')
    expect(selection.props('selectable')(rows[0])).toBe(false)
    finish(listResponse())
    await flushPromises()
    select()
    expect(wrapper.vm.selectedOutbounds).toHaveLength(1)
    const vm = wrapper.vm
    wrapper.unmount()
    expect(vm.selectedOutbounds).toEqual([])
  })

  test('refreshes the outbound list, statistics, and open detail after batch approval changes', async () => {
    await openPage()
    await wrapper.vm.handleView(rows[0])
    statistics = { total: 5, completedCount: 5 }
    mocks.get.mockClear()
    wrapper.findComponent({ name: 'InventoryBatchApproval' }).vm.$emit('changed')
    await flushPromises()
    expect(mocks.get).toHaveBeenCalledWith('/inventory/outbound', expect.any(Object))
    expect(mocks.get).toHaveBeenCalledWith('/inventory/outbound/11')
    expect(wrapper.vm.outboundStats.total).toBe(5)
  })

  test('preserves planned quantity, task clearing, and remarks when saving an edited outbound', async () => {
    Object.assign(rows[0], {
      outboundDate: '2026-09-30', productionTaskId: 12, remarks: '保留主备注',
      items: [{ id: 61, materialId: 2, materialCode: 'MAT-2', quantity: 6, plannedQuantity: 10, locationId: 3 }],
    })
    mocks.put.mockResolvedValue({ data: {} })
    await openPage()
    wrapper.vm.handleEdit(rows[0])
    await flushPromises()
    expect(wrapper.vm.outboundForm.items[0].plannedQuantity).toBe(10)
    wrapper.vm.outboundForm.productionTaskId = null
    await wrapper.vm.handleSubmit()
    expect(mocks.put).toHaveBeenCalledExactlyOnceWith('/inventory/outbound/11', expect.objectContaining({
      productionTaskId: null, remarks: '保留主备注',
      items: [expect.objectContaining({ id: 61, materialId: 2, quantity: 6, plannedQuantity: 10 })],
    }))
  })

  test('submits a supplement using the original detail identifiers and only the requested quantity', async () => {
    Object.assign(rows[0], {
      status: 'partial_completed', outboundDate: '2026-09-30T00:00:00.000Z', productionTaskId: 12,
      items: [{ id: 61, materialId: 2, materialCode: 'MAT-2', quantity: 10, shortageQuantity: 10, locationId: 3 }],
    })
    mocks.post.mockResolvedValue({ data: {} })
    await openPage()
    await wrapper.vm.handleSupplementIssue(rows[0])
    await flushPromises()
    expect(wrapper.vm.outboundForm.outboundDate).toBe('2026-09-30')
    expect(wrapper.find('[data-dialog="补发出库单"]').text()).not.toContain('添加物料')
    wrapper.vm.outboundForm.items[0].quantity = 5
    await wrapper.vm.handleSubmit()
    expect(mocks.post).toHaveBeenCalledExactlyOnceWith('/inventory/outbound/11/supplement', expect.objectContaining({
      items: [{ materialId: 2, quantity: 5, outboundItemId: 61 }],
    }))
  })

  test('closes an unavailable supplement instead of retaining a previous document for submission', async () => {
    await openPage()
    wrapper.vm.outboundForm.id = 99
    await wrapper.vm.handleSupplementIssue(rows[0])
    expect(wrapper.vm.dialogVisible).toBe(false)
    expect(wrapper.vm.outboundForm.id).toBeNull()
    expect(mocks.post).not.toHaveBeenCalled()
  })
  test('searches all business filters and resets the filters and current page', async () => {
    await openPage()
    wrapper.vm.currentPage = 4
    Object.assign(wrapper.vm.searchForm, {
      materialName: '铜线', outboundNo: 'OUT-202609', locationId: 3,
      status: 'confirmed', productionGroupId: 9, dateRange: ['2026-09-01', '2026-09-29'],
    })
    wrapper.findComponent(queryCardStub).vm.$emit('search')
    await flushPromises()

    expect(latestQuery()).toMatchObject({
      page: 1, limit: wrapper.vm.pageSize, materialName: '铜线', outboundNo: 'OUT-202609',
      locationId: 3, status: 'confirmed', statusMode: 'business', productionGroupId: 9,
      startDate: '2026-09-01', endDate: '2026-09-29',
    })
    expect(latestQuery()).not.toHaveProperty('keyword')

    wrapper.findComponent(paginationStub).vm.$emit('current-change', 3)
    await flushPromises()
    expect(latestQuery().page).toBe(3)

    wrapper.findComponent(queryCardStub).vm.$emit('reset')
    await flushPromises()
    expect(latestQuery()).toMatchObject({
      page: 1, materialName: '', outboundNo: '', locationId: '', status: '', statusMode: 'business', productionGroupId: '',
    })
    expect(latestQuery().startDate).toBeUndefined()
    expect(latestQuery().endDate).toBeUndefined()
    expect(wrapper.vm.searchForm.dateRange).toEqual([])
  })

  test('changing page size returns to page one and keeps active filters', async () => {
    await openPage()
    wrapper.vm.currentPage = 5
    wrapper.vm.searchForm.materialName = '铜线'
    wrapper.findComponent(paginationStub).vm.$emit('size-change', 50)
    await flushPromises()
    expect(latestQuery()).toMatchObject({ page: 1, limit: 50, materialName: '铜线', statusMode: 'business' })
  })

  test('renders outbound material and warehouse values rather than the task product', async () => {
    Object.assign(rows[0], {
      materialCode: 'MAT-023', materialName: '镀锡铜线', materialSpecs: '0.5 mm',
      firstItemQuantity: 6.5, locationName: '原料一仓', itemsCount: 1,
      productCode: 'FINISHED-999', productName: '不应显示的生产成品',
    })
    await openPage()
    for (const [column, value] of Object.entries({
      materialCode: 'MAT-023', materialName: '镀锡铜线', materialSpecs: '0.5 mm',
      firstItemQuantity: '6.5', locationName: '原料一仓',
    })) expect(mainTable().find(`[data-column="${column}"]`).text()).toBe(value)
    expect(mainTable().text()).not.toContain('FINISHED-999')
    expect(mainTable().text()).not.toContain('不应显示的生产成品')
  })

  test('renders single-line unified status without stacked audit/countdown subtext or red danger type tags', async () => {
    rows = [
      { id: 21, status: 'confirmed', outboundType: 'sales', outboundDate: '2026-08-01' },
      { id: 22, status: 'completed', outboundType: 'sales', outboundDate: '2026-08-01', financeStatus: 'approved' },
    ]
    await openPage()

    // 已移除独立“审核状态”和“倒计时”列
    expect(mainTable().find('[data-column="financeStatus"]').exists()).toBe(false)
    expect(mainTable().find('[data-column="倒计时"]').exists()).toBe(false)

    // 出库类型为纯文本，不再使用 danger 红色标签
    const typeCell = mainTable().find('[data-column="出库类型"]')
    expect(typeCell.find('[data-row-id="21"]').text()).toBe(getInventoryTransactionTypeText('sales_outbound'))
    expect(typeCell.find('[data-tag-type]').exists()).toBe(false)

    // 同一行状态列仅显示 1 个状态标签，不上下叠加倒计时或第二个状态
    const statusCell = mainTable().find('[data-column="status"]')
    expect(statusCell.find('[data-row-id="21"]').text()).toBe(getInboundOutboundStatusText('confirmed'))
    expect(statusCell.find('[data-row-id="21"]').text()).not.toContain('逾')
    expect(statusCell.find('[data-row-id="22"]').text()).toBe(getInboundOutboundStatusText('completed'))
    expect(statusCell.find('[data-row-id="22"]').text()).not.toContain('财审')
  })

  test('passes optional outboundType and financeStatus filters when selected', async () => {
    await openPage()
    wrapper.vm.outboundTypeFilter = 'sales'
    wrapper.vm.financeStatusFilter = 'pending'
    wrapper.vm.handleSearch()
    await flushPromises()
    expect(latestQuery()).toMatchObject({
      statusMode: 'business',
      outboundType: 'sales',
      financeStatus: 'pending',
    })

    wrapper.vm.handleResetSearch()
    await flushPromises()
    expect(latestQuery().outboundType).toBeUndefined()
    expect(latestQuery().financeStatus).toBeUndefined()
  })

  test('renders complete non-empty text for every possible business and finance status state with one badge per row', async () => {
    const cases = [
      { id: 101, status: 'draft', expectedText: getInboundOutboundStatusText('draft'), expectedType: 'info' },
      { id: 102, status: 'confirmed', expectedText: getInboundOutboundStatusText('confirmed'), expectedType: 'warning' },
      { id: 103, status: 'partial_completed', expectedText: getInboundOutboundStatusText('partial_completed'), expectedType: 'warning' },
      { id: 104, status: 'completed', expectedText: getInboundOutboundStatusText('completed'), expectedType: 'success' },
      { id: 105, status: 'reversed', expectedText: '已冲销', expectedType: 'info' },
      { id: 106, status: 'cancelled', expectedText: getInboundOutboundStatusText('cancelled'), expectedType: 'danger' },
      // 有财审权限时：completed 依次映射到单行财审终态；未授权角色则统一保持“完成”
      { id: 107, status: 'completed', financeStatus: 'pending', expectedText: getInboundOutboundStatusText('completed'), approvalText: '未审核', expectedType: 'success', approvalType: 'warning' },
      { id: 108, status: 'completed', financeStatus: 'approved', expectedText: getInboundOutboundStatusText('completed'), approvalText: '已审', expectedType: 'success', approvalType: 'success' },
      { id: 109, status: 'completed', financeStatus: 'rejected', expectedText: getInboundOutboundStatusText('completed'), approvalText: '已驳回', expectedType: 'success', approvalType: 'danger' },
      { id: 110, status: 'completed', financeStatus: 'reversed', expectedText: getInboundOutboundStatusText('completed'), approvalText: '已反审', expectedType: 'success', approvalType: 'info' },
    ]
    rows = cases.map(({ id, status, financeStatus }) => ({ id, status, financeStatus }))
    await openPage()

    const statusCol = mainTable().find('[data-column="status"]')
    for (const item of cases) {
      const rowEl = statusCol.find(`[data-row-id="${item.id}"]`)
      const tags = rowEl.findAll('[data-tag-type]')
      expect(tags).toHaveLength(1)
      expect(tags[0].text().trim()).toBe(item.expectedText)
      expect(tags[0].attributes('data-tag-type')).toBe(item.expectedType)
      expect(rowEl.text().trim()).toBe(item.expectedText)
    }

    // 同步核验后端导出 / 财审权限视角（canViewApproval = true）对 107~110 的单行展示完整性
    const { getOutboundSingleStatus } = await import('@/utils/inventory/outboundDisplayStatus')
    for (const item of cases.filter(c => c.approvalText)) {
      const res = getOutboundSingleStatus(
        { status: item.status, financeStatus: item.financeStatus },
        (s) => ({ text: getInboundOutboundStatusText(s), type: getInboundOutboundStatusColor(s) }),
        true
      )
      expect(res).toEqual({ text: item.approvalText, type: item.approvalType })
    }
  })

  test('keeps business status text and colors consistent with inbound regardless of finance status', async () => {
    rows = ['pending', 'approved', 'rejected'].flatMap((financeStatus, index) => [
      { id: index * 2 + 1, status: 'completed', financeStatus },
      { id: index * 2 + 2, status: 'partial_completed', financeStatus },
    ])
    await openPage()
    const cells = mainTable().find('[data-column="status"]')
    for (const row of rows) {
      const tag = cells.find(`[data-row-id="${row.id}"] [data-tag-type]`)
      expect(tag.text()).toBe(getInboundOutboundStatusText(row.status))
      expect(tag.attributes('data-tag-type')).toBe(getInboundOutboundStatusColor(row.status))
    }
    expect(cells.text()).not.toMatch(/财务|已审核|驳回/)
  })

  test('shows all seven business statistics including partial completion and reversal counts', async () => {
    statistics = { total: 31, draftCount: 2, confirmedCount: 3, completedCount: 17, cancelledCount: 4, partialCompletedCount: 4, reversedCount: 1 }
    await openPage()
    expect(wrapper.findAll('.stat-card').map(card => ({
      label: card.find('.stat-label').text(), value: card.find('.stat-value').text(),
    }))).toEqual([
      { label: '出库单总数', value: '31' }, { label: '草稿状态', value: '2' },
      { label: '已确认', value: '3' }, { label: '部分完成', value: '4' },
      { label: '已完成', value: '17' }, { label: '已冲销', value: '1' }, { label: '已取消', value: '4' },
    ])
  })

  test.each([
    ['draft', 'confirmed', '确定要确认该出库单吗？', 'inventory:outbound:update'],
    ['confirmed', 'completed', '确定要完成该出库单吗？', 'inventory:outbound:update'],
    ['draft', 'cancelled', '确定要取消该出库单吗？', 'inventory:outbound:cancel'],
  ])('confirms %s → %s once, enforces the action permission, and refreshes the list', async (status, nextStatus, title, permission) => {
    rows[0].status = status
    await openPage()
    expect(wrapper.findAllComponents(popconfirmStub)).toHaveLength(0)
    await selectMainRow()
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    const confirmation = wrapper.findAllComponents(popconfirmStub).find(item => item.props('title') === title)
    expect(confirmation.find('button').attributes('data-permission')).toBe(permission)
    confirmation.vm.$emit('confirm')
    await flushPromises()
    expect(mocks.put).toHaveBeenCalledExactlyOnceWith('/inventory/outbound/11/status', { newStatus: nextStatus })
    expect(mocks.confirm).not.toHaveBeenCalled()
    expect(listCalls()).toHaveLength(2)
    expect(wrapper.vm.outboundList[0].status).toBe(nextStatus)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('waits for the refreshed list before the status action resolves', async () => {
    await openPage()
    let finishRefresh
    mocks.get.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve }))
    let finished = false
    const update = wrapper.vm.handleUpdateStatus(rows[0], 'confirmed').then(() => { finished = true })
    await flushPromises()
    expect(finished).toBe(false)
    expect(wrapper.vm.loading).toBe(true)
    finishRefresh(listResponse())
    await update
    expect(finished).toBe(true)
    expect(wrapper.vm.loading).toBe(false)
    expect(wrapper.vm.outboundList[0].status).toBe('confirmed')
  })

  test('shows the server status error and leaves the document available for retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.put.mockRejectedValueOnce({ response: { data: { message: '出库单已变更，请刷新后重试' } } })
    await openPage()
    await wrapper.vm.handleUpdateStatus(rows[0], 'confirmed')
    expect(mocks.error).toHaveBeenCalledWith('出库单已变更，请刷新后重试')
    expect(mocks.success).not.toHaveBeenCalled()
    expect(listCalls()).toHaveLength(1)
    expect(wrapper.vm.outboundList[0].status).toBe('draft')
  })

  test.each(['cancel', 'close'])('retains the stock shortage warning and aborts on %s', async (dismissal) => {
    rows[0].status = 'confirmed'
    rows[0].items = [{ materialCode: 'MAT-023', materialName: '镀锡铜线', quantity: 5, stockQuantity: 2 }]
    mocks.confirm.mockRejectedValueOnce(dismissal)
    await openPage()
    await wrapper.vm.handleUpdateStatus(rows[0], 'completed')
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('MAT-023'), '库存预检警告', expect.any(Object),
    )
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test.each([
    ['draft', undefined, ['编辑', '删除', '确认', '取消', '关闭', '打印']],
    ['confirmed', undefined, ['编辑', '完成', '取消', '关闭', '打印']],
    ['partial_completed', 'pending', ['补发', '撤销', '关闭', '打印']],
    ['completed', 'approved', ['撤销', '关闭', '打印']],
  ])('offers the appropriate detail footer for %s / %s', async (status, financeStatus, expected) => {
    Object.assign(rows[0], { status, financeStatus })
    await openPage()
    await wrapper.vm.handleView(rows[0])
    await flushPromises()
    expect(detailButtons()).toEqual(expected)
  })

  test('preserves previous details while blocking finance actions during another document load', async () => {
    Object.assign(rows[0], { outboundNo: 'OUT-OLD', status: 'completed', financeStatus: 'approved', productionTaskCode: 'TASK-OLD' })
    await openPage()
    await wrapper.vm.handleView(rows[0])
    await flushPromises()
    expect(detailButtons()).toContain('撤销')
    let finishDetail
    mocks.get.mockImplementationOnce(() => new Promise(resolve => { finishDetail = resolve }))
    const view = wrapper.vm.handleView({ id: 12 })
    await flushPromises()
    expect(wrapper.vm.currentOutbound.id).toBe(11)
    expect(wrapper.vm.currentOutbound.financeStatus).toBe('approved')
    expect(detailDialog().text()).toContain('OUT-OLD')
    expect(detailButtons()).not.toContain('撤销')
    finishDetail({ data: { id: 12, outboundNo: 'OUT-NEW', status: 'draft', items: [] } })
    await view
    await flushPromises()
    expect(detailDialog().text()).toContain('OUT-NEW')
    expect(wrapper.vm.currentOutbound.productionTaskCode).toBeUndefined()
    expect(detailButtons()).toEqual(['编辑', '删除', '确认', '取消', '关闭', '打印'])
  })

  test('prevents duplicate saves while the first update is pending', async () => {
    rows[0].items = [{ id: 61, materialId: 2, quantity: 6, plannedQuantity: 10, locationId: 3 }]
    await openPage()
    await wrapper.vm.handleEdit(rows[0])
    let complete
    mocks.put.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const save = wrapper.vm.handleSubmit()
    await flushPromises()
    await wrapper.vm.handleSubmit()
    expect(mocks.put).toHaveBeenCalledTimes(1)
    complete({ data: {} })
    await save
    expect(wrapper.vm.submitting).toBe(false)
  })

  test.each(['invalid', Infinity, -1])('does not submit an invalid outbound quantity: %s', async quantity => {
    rows[0].items = [{ id: 61, materialId: 2, quantity, plannedQuantity: 10, locationId: 3 }]
    await openPage()
    await wrapper.vm.handleEdit(rows[0])
    await wrapper.vm.handleSubmit()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('出库数量必须大于0'))
    expect(wrapper.vm.submitting).toBe(false)
  })

  test('retries an excess issue with the confirmed snapshot and preserves planned quantities', async () => {
    Object.assign(rows[0], { remarks: '原始备注', items: [{ id: 61, materialId: 2, quantity: 6, plannedQuantity: 10, locationId: 3 }] })
    await openPage()
    await wrapper.vm.handleEdit(rows[0])
    mocks.put.mockRejectedValueOnce({ response: { data: { errorCode: 'EXCESS_ISSUE', details: [{ message: '超额 2 件' }] } } }).mockResolvedValue({ data: {} })
    let finishReason
    mocks.prompt.mockImplementationOnce(() => new Promise(resolve => { finishReason = resolve }))
    const save = wrapper.vm.handleSubmit()
    await flushPromises()
    expect(mocks.prompt).toHaveBeenCalledTimes(1)
    wrapper.vm.outboundForm.remarks = '等待期间的变化'
    wrapper.vm.outboundForm.items[0].plannedQuantity = 99
    finishReason({ value: '  追加领料  ' })
    await save
    expect(mocks.put).toHaveBeenCalledTimes(2)
    expect(mocks.put.mock.calls[1]).toEqual(['/inventory/outbound/11', expect.objectContaining({
      remarks: '原始备注', allowExcess: true, issueReason: '追加领料',
      items: [expect.objectContaining({ id: 61, quantity: 6, plannedQuantity: 10 })],
    })])
    expect(wrapper.vm.submitting).toBe(false)
  })

  test('does not retry an excess issue after its editor closes', async () => {
    rows[0].items = [{ id: 61, materialId: 2, quantity: 6, locationId: 3 }]
    await openPage()
    await wrapper.vm.handleEdit(rows[0])
    mocks.put.mockRejectedValueOnce({ response: { data: { code: 'EXCESS_ISSUE', details: [] } } })
    let confirm
    mocks.confirm.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve }))
    const save = wrapper.vm.handleSubmit()
    await flushPromises()
    wrapper.vm.dialogVisible = false
    await flushPromises()
    confirm('confirm')
    await save
    expect(mocks.put).toHaveBeenCalledTimes(1)
    expect(mocks.prompt).not.toHaveBeenCalled()
    expect(wrapper.vm.submitting).toBe(false)
  })

  test('does not cancel another outbound after the detail changes during confirmation', async () => {
    Object.assign(rows[0], { status: 'completed', financeStatus: 'approved' })
    rows.push({ id: 12, outboundNo: 'OUT-12', status: 'completed', financeStatus: 'approved', items: [] })
    await openPage()
    await wrapper.vm.handleView(rows[0])
    let confirm
    mocks.confirm.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve }))
    const cancellation = wrapper.vm.handleCancelOutbound(wrapper.vm.currentOutbound)
    await wrapper.vm.handleView(rows[1])
    confirm('confirm')
    await cancellation
    expect(mocks.post).not.toHaveBeenCalled()
    expect(mocks.put).not.toHaveBeenCalled()
    expect(wrapper.vm.currentOutbound.id).toBe(12)
    expect(wrapper.vm.cancellingOutboundId).toBeNull()
  })

  test.each([
    ['manual', 'outbound'], ['bom_issue', 'production_outbound'],
  ])('prints %s documents from the detail with the appropriate %s template', async (outboundType, template) => {
    Object.assign(rows[0], { outboundType, outboundDate: '2026-09-29', status: 'completed', financeStatus: 'approved' })
    mocks.generateByDefaultTemplate.mockResolvedValue('<html>出库单</html>')
    await openPage()
    await wrapper.vm.handleView(rows[0])
    await flushPromises()
    await detailDialog().findAll('footer button').find(button => button.text() === '打印').trigger('click')
    await flushPromises()
    expect(mocks.generateByDefaultTemplate).toHaveBeenCalledExactlyOnceWith('inventory', template, expect.objectContaining({
      outboundNo: 'OUT-TEST-11', documentNo: 'OUT-TEST-11', date: '2026-09-29',
      status: getInboundOutboundStatusText('completed'), items: [],
    }))
    expect(mocks.previewDocument).toHaveBeenCalledExactlyOnceWith('<html>出库单</html>')
    expect(wrapper.vm.printLoading).toBe(false)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('exposes fetchOutboundList to the table batch-refresh prop without render warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await openPage()
      const fetchCallsBefore = mocks.get.mock.calls.filter(([url]) => url === '/inventory/outbound').length
      expect(typeof wrapper.vm.fetchOutboundList).toBe('function')
      await wrapper.vm.fetchOutboundList()
      expect(mocks.get.mock.calls.filter(([url]) => url === '/inventory/outbound').length).toBeGreaterThan(fetchCallsBefore)
      expect(warnSpy.mock.calls.flat().join('\n')).not.toContain('fetchOutboundList')
    } finally {
      warnSpy.mockRestore()
    }
  })
})
