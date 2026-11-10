import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { getMobileAiReceiptState, normalizeMobileAiReceipts } from '@/constants/aiConstants'
import AiReceiptDetails from '@/components/AiReceiptDetails.vue'

const receiptFor = (tool, result, args = {}) => normalizeMobileAiReceipts({ toolUsed: tool, toolArgs: args, toolResult: result })[0]
const report = { id: 17, reportNo: 'REPORT-17', taskCode: 'TASK-8', productName: '测试成品',
  completedQuantity: 12, defectiveQuantity: 2, qualifiedQuantity: 10, workHours: 1.5,
  reportTime: '2026-11-06T08:30:00Z', operator: '测试操作工' }

const completeOverdueResult = (unknownFulfillmentOverdueCount = 2) => {
  const counts = { overdueCount: 237, pendingDeliveryOverdueCount: 200,
    receivedButOpenOverdueCount: 37 - unknownFulfillmentOverdueCount,
    unknownFulfillmentOverdueCount, missingDeliveryDateCount: 19, openMissingDeliveryDateCount: 19 }
  return { success: true, type: 'purchase_orders',
    data: { list: [{ orderNo: 'PO-237', supplierName: '测试供应商', totalAmount: '***' }],
      total: 237, page: 2, pageSize: 8,
      statistics: { total: 237, totalAmount: '***', baseMatchCount: 288,
        pendingCount: 47, approvedCount: 190, completedCount: 0, ...counts },
      overdueSummary: { asOfDate: '2026-11-07', filteredToOverdue: true,
        baseMatchCount: 288, matchedCount: 237, ...counts, assessmentStatus: 'missing_delivery_dates',
        criteria: '交期早于核对日期，且订单未完成、未取消',
        deliveryDatePolicy: '优先当前预计交期', statisticsScope: '全部筛选和账号可见范围，非当前页' } },
    pagination: { total: 237, page: 2, pageSize: 8, totalPages: 30 } }
}

describe('其他业务 AI 回执与查询交接', () => {
  it.each([[1, '启用', 1, '是'], [0, '停用', 0, '否']])(
    'renders an enriched material archive with business labels for status %s',
    (status, statusLabel, hasBom, bomLabel) => {
      const material = { id: 19, code: '00100302001', name: '温度控制器', specs: 'KTC-50', status,
        categoryId: 126, categoryName: 'KTC-50', productCategoryId: 13, productCategoryName: 'KTC温度控制器',
        unitId: 2, unitName: '个', materialSourceId: 2, materialSourceName: '自制',
        locationId: 3, locationName: '成品库', productionGroupId: 19, productionGroupName: '新产品组',
        managerId: 70, managerName: '王国柱', managerUsername: 'WGZ', supplierId: null,
        stockQuantity: 0, safetyStock: 0, price: '***', costPrice: 0, taxRate: 0.13, hasBom,
        materialType: 'finished_goods', remark: '已返回的完整档案', deletedAt: null }
      const original = structuredClone(material)
      const receipt = receiptFor('query_materials', { success: true, type: 'materials',
        data: { list: [material], total: 1, page: 1, pageSize: 8 } })
      const wrapper = mount(AiReceiptDetails, { props: { receipt } })
      const fields = Object.fromEntries(receipt.queryDetails.sections[0].rows[0].fields.map(field => [field.label, field.value]))
      expect(fields).toMatchObject({ '编码': '00100302001', '名称': '温度控制器', '规格': 'KTC-50',
        '状态': statusLabel, '单位': '个', '物料分类': 'KTC-50', '产品分类': 'KTC温度控制器',
        '物料来源': '自制', '库位': '成品库', '生产组': '新产品组', '负责人': '王国柱',
        '库存数量': '0', '安全库存': '0', '单价': '***', '已建BOM': bomLabel, '物料类型': '成品' })
      expect(wrapper.text()).not.toMatch(/categoryId|productCategoryId|materialSourceId|productionGroupId|managerId|managerUsername|deletedAt|单位ID/)
      expect(material).toEqual(original)
      wrapper.unmount()
    }
  )

  it('keeps an uncertain commit distinguishable from an ordinary failure', () => {
    const result = { success: false, executed: false, operationId: '00000000-0000-4000-8000-000000000001', transactionCommitted: null }
    expect(getMobileAiReceiptState(result)).toEqual({ code: 'unknown', label: '执行结果待核实' })
    expect(getMobileAiReceiptState({ success: false, executed: false, transactionCommitted: false })).toEqual({ code: 'failed', label: '未完成' })
  })

  it('renders a purchase draft with its persisted lines, quantity and unit', async () => {
    const receipt = receiptFor('create_purchase_requisition', { success: true, executed: true, requiresUserAction: true,
      type: 'purchase_requisition_created', data: { requisitionId: 91, requisitionNumber: 'PR-91', status: 'draft', requester: '测试申请人',
        remarks: '按缺口请购', items: [{ materialCode: 'PART-1', materialName: '螺钉', specs: 'M4', quantity: 5, unitName: '个', unitPrice: '***', supplierId: 4 }] } })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(receipt.state.code).toBe('draft')
    expect(receipt.targetRoute).toBe('/purchase/requisitions/91')
    for (const text of ['PR-91', 'PART-1', '螺钉', '数量5', '单位个', '草稿', '***']) expect(wrapper.text()).toContain(text)
    await wrapper.get('[aria-label="填入下一问 PR-91"]').trigger('click')
    expect(wrapper.emitted('select-code')).toEqual([['PR-91']])
    expect(wrapper.text()).not.toContain('supplierId')
    wrapper.unmount()
  })

  it('shows a deletion receipt with its document number and no saved material lines', () => {
    const receipt = receiptFor('delete_purchase_requisition', { success: true, executed: true, type: 'purchase_requisition_deleted',
      data: { requisitionId: 92, requisitionNumber: 'PR-92', status: 'deleted' } })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.text()).toContain('PR-92')
    expect(wrapper.text()).toContain('已删除')
    expect(receipt.targetRoute).toBe('/purchase/requisitions')
    expect(wrapper.findAll('.tool-mutation-row')).toHaveLength(0)
    wrapper.unmount()
  })

  it('does not show the same report page twice through the items/list aliases', async () => {
    const receipt = receiptFor('query_production_reporting', { success: true,
      data: { items: [report], list: [{ ...report }], total: 21, page: 2, pageSize: 8 },
      pagination: { page: 2, pageSize: 8, total: 21, totalPages: 3 } }, { taskId: 8, operator: '测试操作工', page: 2, pageSize: 8 })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.findAll('.tool-query-row')).toHaveLength(1)
    expect(wrapper.text()).toContain('第 2 页')
    expect(wrapper.text()).toContain('1 条记录')
    expect(wrapper.text()).toContain('报工单号REPORT-17')
    expect(wrapper.get('[aria-label="复制单号 REPORT-17"]').text()).toBe('复制单号')
    expect(wrapper.text()).toContain('工时1.5')
    expect(wrapper.text()).not.toMatch(/reportTime|pageSize|totalPages|taskCode/)
    await wrapper.get('[aria-label="填入下一问 REPORT-17"]').trigger('click')
    expect(wrapper.emitted('select-code')).toEqual([['REPORT-17']])
    const target = new URL(receipt.targetRoute, 'http://localhost')
    expect(target.pathname).toBe('/production/report/history')
    expect(Object.fromEntries(target.searchParams)).toEqual({ taskId: '8', operator: '测试操作工', page: '2', pageSize: '8' })
    wrapper.unmount()
  })

  it.each([
    ['query_sales_orders', '/sales/orders'], ['query_purchase_orders', '/purchase/orders'],
    ['query_purchase_requisitions', '/purchase/requisitions'], ['query_purchase_receipts', '/purchase/receipts'],
    ['query_production_tasks', '/production/tasks'], ['query_production_plans', '/production/plans'],
    ['query_equipment', '/equipment/list'], ['query_inventory_stock', '/inventory/stock'],
  ])('preserves the actual filters in %s page navigation', (tool, path) => {
    const args = { keyword: 'TEST-KEY', page: 3, pageSize: 8, status: 'completed', secret: 'DO-NOT-FORWARD' }
    const receipt = receiptFor(tool, { success: true, data: [], pagination: { page: 3, pageSize: 8, total: 19 } }, args)
    const target = new URL(receipt.targetRoute, 'http://localhost')
    expect(target.pathname).toBe(path)
    expect(target.searchParams.get('keyword')).toBe('TEST-KEY')
    expect(target.searchParams.get('page')).toBe('3')
    expect(target.searchParams.get('pageSize')).toBe('8')
    expect(target.searchParams.get('status')).toBe('completed')
    expect(target.search).not.toContain('DO-NOT-FORWARD')
  })

  it('retains separate receivable/payable lists and their masked amounts', () => {
    const receipt = receiptFor('query_finance_overview', { success: true, data: {
      receivables: { items: [{ invoiceNo: 'AR-1', amount: '***', balance: null }], total: 1 },
      payables: { items: [{ invoiceNo: 'AP-1', amount: 0, balance: 0 }], total: 1 } }, note: '两个列表各为当前页' })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.findAll('.tool-query-row')).toHaveLength(2)
    expect(wrapper.text()).toContain('AR-1')
    expect(wrapper.text()).toContain('AP-1')
    expect(wrapper.text()).toContain('金额***')
    expect(wrapper.text()).toContain('余额0')
    expect(wrapper.text()).not.toMatch(/invoiceNo|balance|total/)
    wrapper.unmount()
  })
  it('uses each finance subquery pagination without exposing response envelope keys', () => {
    const receipt = receiptFor('query_finance_overview', { success: true, type: 'finance_overview', data: {
      receivables: { success: true, data: [{ invoiceNo: 'AR-2', amount: '***' }], pagination: { page: 2, pageSize: 8, total: 21 } },
      payables: { success: true, data: [], pagination: { page: 2, pageSize: 8, total: 0 } } } })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.text()).not.toMatch(/success|pagination|第 1 页/)
    expect(wrapper.text()).toContain('第 2 页')
    expect(wrapper.text()).toContain('AR-2')
    wrapper.unmount()
  })

  it.each([
    ['query_finance_overview', { invoiceNumber: 'AR-2' }, 'AR-2'],
    ['query_production_plans', { code: 'PLAN-2', productCode: 'PART-2' }, 'PLAN-2'],
    ['query_equipment', { code: 'EQ-2' }, 'EQ-2'],
    ['query_purchase_orders', { orderNo: 'PO-2', requisitionNumber: 'PR-2' }, 'PO-2'],
    ['query_production_reporting', { report_no: 'REPORT-2', task_code: 'TASK-2', actual_hours: 1.5 }, 'REPORT-2'],
  ])('uses the canonical identifier and real fields from %s', async (tool, row, code) => {
    const receipt = receiptFor(tool, { success: true, data: { list: [row] } })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    await wrapper.get(`[aria-label="填入下一问 ${code}"]`).trigger('click')
    expect(wrapper.emitted('select-code')).toEqual([[code]])
    if (tool === 'query_production_reporting') {
      expect(wrapper.text()).toContain('工时1.5')
      expect(wrapper.text()).not.toContain('actual_hours')
    }
    wrapper.unmount()
  })

  it('does not double the same saved purchase lines through items/materials aliases', () => {
    const items = [{ materialCode: 'PART-2', quantity: 13, unit: '米' }]
    const receipt = receiptFor('query_purchase_requisitions', { success: true,
      data: { items: [{ requisitionNumber: 'PR-2', items, materials: items.map(item => ({ ...item })) }] } })
    expect(receipt.queryDetails.sections[0].rows[0].fields.filter(field => field.value.includes('PART-2'))).toHaveLength(1)
  })

  it('renders overdue order summaries with full-range statistics and delivery-stage labels', () => {
    const list = [
      ['PO-1', 'pending_delivery', 'partial_received', 1],
      ['PO-2', 'received_but_open', 'received', 0],
      ['PO-3', 'no_items', 'approved', 0],
      ['PO-4', 'invalid_items', 'approved', 0]
    ].map(([orderNo, fulfillmentStage, status, pendingDeliveryItemCount], index) => ({
      id: index + 1, orderNo, supplierName: '测试供应商', orderDate: '2026-10-01',
      expectedDeliveryDate: '2026-11-01', overdueDays: 6, isOverdue: true,
      fulfillmentStage, status, totalAmount: '***', itemCount: index === 2 ? 0 : 2,
      pendingDeliveryItemCount, invalidQuantityItemCount: index === 3 ? 1 : 0
    }))
    const receipt = receiptFor('query_purchase_orders', { success: true, type: 'purchase_orders',
      data: { list, total: 237, page: 2, pageSize: 8,
        statistics: { overdueCount: 237, pendingDeliveryOverdueCount: 200,
          receivedButOpenOverdueCount: 35, unknownFulfillmentOverdueCount: 2,
          missingDeliveryDateCount: 19, openMissingDeliveryDateCount: 19 },
        overdueSummary: { asOfDate: '2026-11-07', baseMatchCount: 288, matchedCount: 237,
          filteredToOverdue: true, assessmentStatus: 'missing_delivery_dates',
          criteria: '交期早于核对日期且未完成或取消', deliveryDatePolicy: '优先当前预计交期',
          statisticsScope: '全部筛选和账号可见范围，非当前页' } },
      pagination: { page: 2, pageSize: 8, total: 237, totalPages: 30 }
    })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.findAll('.tool-query-row')).toHaveLength(4)
    for (const text of ['预计交付日期2026-11-01', '逾期天数6', '未交足', '已交足，待检验/入库',
      '缺少明细，需核对', '数量异常，需核对', '部分收货', '已收货', '核对截止日2026-11-07',
      '逾期未完成订单数237', '逾期未交足订单数200', '逾期已交足待处理订单数35',
      '未完成且缺交期订单数19', '匹配总数237', '第 2 页', '4 条记录', '***']) {
      expect(wrapper.text()).toContain(text)
    }
    expect(wrapper.text()).not.toMatch(/fulfillmentStage|overdueDays|pending_delivery|received_but_open|partial_received|overdueSummary|assessmentStatus/)
    wrapper.unmount()
  })

  it.each([
    { page: 1, total: 0, missing: 19, assessmentStatus: 'missing_delivery_dates', assessmentText: '部分订单缺交期，需核对' },
    { page: 31, total: 237, missing: 0, assessmentStatus: 'evaluated', assessmentText: '已核对' }
  ])('an empty purchase page $page keeps total $total and the deadline assessment', ({ page, total, missing, assessmentStatus, assessmentText }) => {
    const receipt = receiptFor('query_purchase_orders', { success: true,
      data: { list: [], total, page, pageSize: 8,
        statistics: { overdueCount: total, openMissingDeliveryDateCount: missing },
        overdueSummary: { asOfDate: '2026-11-07', assessmentStatus } },
      pagination: { page, pageSize: 8, total }
    })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.findAll('.tool-query-row')).toHaveLength(0)
    expect(wrapper.text()).toContain(`第 ${page} 页`)
    expect(wrapper.text()).toContain(`匹配总数${total}`)
    expect(wrapper.text()).toContain(`未完成且缺交期订单数${missing}`)
    expect(wrapper.text()).toContain(assessmentText)
    expect(wrapper.text()).not.toMatch(/overdueCount|openMissingDeliveryDateCount|assessmentStatus|业务操作未完成|全部按期/)
    wrapper.unmount()
  })

  it('groups purchase results into read-only forms and collapses additional statistics and rules', () => {
    const result = completeOverdueResult()
    const before = JSON.stringify(result)
    const receipt = receiptFor('query_purchase_orders', result)
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    const queryInfo = wrapper.get('.query-fact-group[data-group="query"]')
    expect(queryInfo.get('h4').text()).toBe('查询信息')
    expect(queryInfo.findAll('dt').map(field => field.text())).toEqual([
      '核对截止日', '仅显示逾期订单', '基础筛选订单数', '匹配总数', '当前页', '每页条数', '总页数'
    ])
    const overdueInfo = wrapper.get('.query-fact-group[data-group="overdue"]')
    expect(overdueInfo.get('h4').text()).toBe('逾期概况')
    expect(overdueInfo.findAll('dt').map(field => field.text())).toEqual([
      '逾期未完成订单数', '逾期未交足订单数', '逾期已交足待处理订单数',
      '逾期交付情况待核对订单数', '未设置交期订单数', '未完成且缺交期订单数', '交期核对状态'
    ])
    const fullDetails = wrapper.get('.tool-query-full-details')
    expect(fullDetails.attributes('open')).toBeUndefined()
    expect(fullDetails.get('summary').text()).toBe('其他统计与判定规则')
    expect(fullDetails.findAll('h4').map(heading => heading.text())).toEqual(['其他统计', '判定规则'])
    for (const text of ['已完成数', '已审核数', '交期早于核对日期',
      '优先当前预计交期', '全部筛选和账号可见范围', '***']) expect(fullDetails.text()).toContain(text)
    const metricLabels = wrapper.findAll('.query-fact-form dt').map(field => field.text())
    for (const label of ['匹配总数', '逾期未完成订单数', '未完成且缺交期订单数', '未设置交期订单数', '基础筛选订单数']) {
      expect(metricLabels.filter(value => value === label)).toHaveLength(1)
    }
    expect(metricLabels).not.toContain('匹配订单数')
    expect(metricLabels.some(label => /^(统计|逾期核对) · /.test(label))).toBe(false)
    expect(receipt.queryDetails.facts).toEqual([])
    expect(receipt.queryDetails.fullFacts).toEqual([])
    expect(wrapper.find('input, select, textarea').exists()).toBe(false)
    expect(JSON.stringify(result)).toBe(before)
    wrapper.unmount()
  })

  it('retains zero unknown delivery orders in the overdue form without repeating them in full statistics', () => {
    const receipt = receiptFor('query_purchase_orders', completeOverdueResult(0))
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    const summary = wrapper.get('.query-fact-group[data-group="overdue"]')
    expect(summary.findAll('dt')).toHaveLength(7)
    const field = summary.findAll('.query-fact-form > div')
      .find(metric => metric.get('dt').text() === '逾期交付情况待核对订单数')
    expect(field.get('dd').text()).toBe('0')
    expect(wrapper.get('.tool-query-full-details').text()).not.toContain('逾期交付情况待核对订单数')
    wrapper.unmount()
  })

  it('renders purchase forms when a successful response has statistics and rules without an item collection', () => {
    const result = completeOverdueResult(0)
    delete result.data.list
    const receipt = receiptFor('query_purchase_orders', result)
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(receipt.queryDetails.sections).toEqual([])
    expect(wrapper.get('.tool-query-results').attributes('open')).toBeDefined()
    expect(wrapper.get('.query-fact-group[data-group="query"]').text()).toContain('匹配总数237')
    expect(wrapper.get('.query-fact-group[data-group="overdue"]').text()).toContain('逾期交付情况待核对订单数0')
    expect(wrapper.get('.tool-query-full-details').text()).toContain('判定规则')
    expect(wrapper.find('.tool-query-row').exists()).toBe(false)
    wrapper.unmount()
  })

  it('keeps conflicting total aliases with their source while showing one primary match count', () => {
    const result = completeOverdueResult()
    result.data.total = 238
    result.data.statistics.total = 239
    result.data.overdueSummary.matchedCount = 240
    const receipt = receiptFor('query_purchase_orders', result)
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    const primary = receipt.queryDetails.factGroups.flatMap(group => group.fields)
      .filter(field => field.label === '匹配总数')
    expect(primary).toEqual([{ label: '匹配总数', value: '237' }])
    const conflicts = receipt.queryDetails.fullFactGroups.flatMap(group => group.fields)
      .filter(field => field.label.includes('匹配总数'))
    expect(conflicts.map(field => field.value).sort()).toEqual(['238', '239', '240'])
    expect(new Set(conflicts.map(field => field.label)).size).toBe(3)
    expect(conflicts.every(field => field.label !== '匹配总数')).toBe(true)
    wrapper.unmount()
  })

  it('keeps nested statistics from distinct sources even when their leaf values match', () => {
    const result = completeOverdueResult()
    result.data.statistics.byRegion = { total: 7 }
    result.data.overdueSummary.byRegion = { total: 7 }
    const receipt = receiptFor('query_purchase_orders', result)
    const otherStatistics = receipt.queryDetails.fullFactGroups.find(group => group.key === 'statistics')
    expect(otherStatistics.fields.filter(field => field.label.includes('byRegion'))).toEqual([
      { label: '统计 · byRegion · 匹配总数', value: '7' },
      { label: '逾期核对 · byRegion · 匹配总数', value: '7' }
    ])
    const allFields = [...receipt.queryDetails.factGroups, ...receipt.queryDetails.fullFactGroups]
      .flatMap(group => group.fields)
    expect(allFields.filter(field => field.label === '匹配总数')).toEqual([{ label: '匹配总数', value: '237' }])
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.get('.tool-query-full-details').text()).toContain('统计 · byRegion · 匹配总数7')
    expect(wrapper.get('.tool-query-full-details').text()).toContain('逾期核对 · byRegion · 匹配总数7')
    wrapper.unmount()
  })

  it('preserves zero, false, missing values and masked amounts without filling absent totals', () => {
    const result = completeOverdueResult(0)
    result.data.overdueSummary.filteredToOverdue = false
    result.data.statistics.openMissingDeliveryDateCount = null
    result.data.overdueSummary.openMissingDeliveryDateCount = null
    result.data.statistics.pendingCount = 0
    const receipt = receiptFor('query_purchase_orders', result)
    const fields = Object.fromEntries([...receipt.queryDetails.factGroups, ...receipt.queryDetails.fullFactGroups]
      .flatMap(group => group.fields).map(field => [field.label, field.value]))
    expect(fields).toMatchObject({ '仅显示逾期订单': '否', '逾期交付情况待核对订单数': '0',
      '未完成且缺交期订单数': '—', '待处理数': '0', '总金额': '***' })
    const incomplete = receiptFor('query_purchase_orders', { success: true, type: 'purchase_orders',
      data: { list: [], overdueSummary: { asOfDate: null } }, pagination: { page: 1 } })
    const incompleteFields = incomplete.queryDetails.factGroups.flatMap(group => group.fields)
    expect(incompleteFields).toEqual([{ label: '核对截止日', value: '—' }, { label: '当前页', value: '1' }])
    expect(incomplete.queryDetails.fullFactGroups).toEqual([])
  })

  it('retains the original fact presentation for other business tools', () => {
    const receipt = receiptFor('query_sales_orders', { ...completeOverdueResult(), type: 'sales_orders' })
    const wrapper = mount(AiReceiptDetails, { props: { receipt } })
    expect(wrapper.find('.tool-query-full-details').exists()).toBe(false)
    expect(wrapper.get('.query-facts').text()).toContain('已完成数')
    wrapper.unmount()
  })
})
