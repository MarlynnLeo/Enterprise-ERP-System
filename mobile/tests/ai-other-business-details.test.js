import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { getMobileAiReceiptState, normalizeMobileAiReceipts } from '@/constants/aiConstants'
import AiReceiptDetails from '@/components/AiReceiptDetails.vue'

const receiptFor = (tool, result, args = {}) => normalizeMobileAiReceipts({ toolUsed: tool, toolArgs: args, toolResult: result })[0]
const report = { id: 17, reportNo: 'REPORT-17', taskCode: 'TASK-8', productName: '测试成品',
  completedQuantity: 12, defectiveQuantity: 2, qualifiedQuantity: 10, workHours: 1.5,
  reportTime: '2026-11-06T08:30:00Z', operator: '测试操作工' }

describe('其他业务 AI 回执与查询交接', () => {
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
})
