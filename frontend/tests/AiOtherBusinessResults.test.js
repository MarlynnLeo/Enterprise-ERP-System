import { test, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';

test('reports one actual report page through items/list and presents business labels', async () => {
  const row = { id: 17, reportNo: 'REPORT-17', taskCode: 'TASK-8', completedQuantity: 12, qualifiedQuantity: 10,
    defectiveQuantity: 2, workHours: 1.5, reportTime: '2026-11-06T08:30:00Z' };
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_production_reporting',
    args: { taskId: 8, operator: '测试操作工', page: 2, pageSize: 8 }, canOperate: true,
    result: { success: true, data: { items: [row], list: [{ ...row }], total: 21, page: 2, pageSize: 8 },
      pagination: { page: 2, total: 21, pageSize: 8, totalPages: 3 } } } });
  expect(wrapper.findAll('tbody tr')).toHaveLength(1);
  expect(wrapper.text()).toContain('报工单号');
  expect(wrapper.text()).toContain('报工时间');
  expect(wrapper.text()).not.toMatch(/taskCode|pageSize|reportTime/);
  await wrapper.get('[aria-label="填入下一问 REPORT-17"]').trigger('click');
  expect(wrapper.emitted('select-candidate')).toEqual([['REPORT-17']]);
  const button = wrapper.findAll('.ai-result-action').find(button => button.text().includes('前往'));
  await button.trigger('click');
  expect(wrapper.emitted('navigate')[0][0]).toEqual({ path: '/production/report', query: { taskId: '8', operator: '测试操作工', page: '2', pageSize: '8' } });
  wrapper.unmount();
});

test('purchase lines keep masked prices, human names and a document continuation action', async () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'create_purchase_requisition', canOperate: true,
    result: { success: true, executed: true, requiresUserAction: true, type: 'purchase_requisition_created',
      data: { requisitionId: 91, requisitionNumber: 'PR-91', status: 'draft', items: [
        { materialCode: 'PART-1', materialName: '螺钉', quantity: 5, unitName: '个', unitPrice: '***', supplierId: 4, minStock: 0 },
      ] } } } });
  expect(wrapper.text()).toContain('PR-91');
  expect(wrapper.text()).toContain('草稿');
  expect(wrapper.text()).toContain('***');
  expect(wrapper.text()).not.toMatch(/supplierId|minStock/);
  await wrapper.get('[aria-label="填入下一问 PR-91"]').trigger('click');
  expect(wrapper.emitted('select-candidate')).toEqual([['PR-91']]);
  wrapper.unmount();
});

test('copies the receipt number ahead of its related order and inspection numbers', async () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_receipts', canOperate: true,
    result: { success: true, data: { list: [{ receiptNo: 'RC-2', orderNo: 'PO-2', inspectionNo: 'IQC-2' }] } } } });
  await wrapper.get('[aria-label="填入下一问 RC-2"]').trigger('click');
  expect(wrapper.emitted('select-candidate')).toEqual([['RC-2']]);
  expect(wrapper.find('[aria-label="复制单号 PO-2"]').exists()).toBe(false);
  wrapper.unmount();
});

test.each([
  ['query_purchase_orders', { orderNo: 'PO-2', requisitionNumber: 'PR-2' }, 'PO-2'],
  ['query_production_plans', { code: 'PLAN-2', productCode: 'PART-2' }, 'PLAN-2'],
  ['query_equipment', { code: 'EQUIP-2' }, 'EQUIP-2'],
  ['query_production_reporting', { report_no: 'REPORT-2', task_code: 'TASK-2', actual_hours: 1.5 }, 'REPORT-2'],
])('continues %s with its own canonical business identifier', async (tool, row, code) => {
  const wrapper = mount(AiAgentResult, { props: { tool, canOperate: true, result: { success: true, data: [row] } } });
  await wrapper.get(`[aria-label="填入下一问 ${code}"]`).trigger('click');
  expect(wrapper.emitted('select-candidate')).toEqual([[code]]);
  if (tool === 'query_production_reporting') {
    expect(wrapper.text()).toContain('工时');
    expect(wrapper.text()).not.toContain('actual_hours');
  }
  wrapper.unmount();
});

test('a purchase query shows one saved item collection through items/materials aliases', () => {
  const items = [{ materialCode: 'PART-2', quantity: 13, unit: '米' }];
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_requisitions', result: {
    success: true, data: { items: [{ requisitionNumber: 'PR-2', items, materials: items.map(item => ({ ...item })) }] },
  } } });
  expect(wrapper.findAll('.ai-result-panel')).toHaveLength(2);
  expect(wrapper.findAll('.ai-result-panel')[1].findAll('tbody > tr')).toHaveLength(1);
  expect(wrapper.findAll('.ai-result-panel')[1].text()).toContain('PART-2');
  wrapper.unmount();
});

test('reporting presents the report number and business fields before internal database ids', () => {
  const row = { id: 31, taskId: 1201, processId: 1251, qualifiedQuantity: 4, defectiveQuantity: 2,
    actualHours: 1.5, reportNo: 'REPORT-31', processName: '装配', operatorName: '测试操作工', reportTime: '2026-11-05 08:00:00',
    taskCode: 'TASK-1', productCode: 'FG-1', productName: '测试成品', unit: '个' };
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_production_reporting', result: { success: true, data: [row] } } });
  expect(wrapper.findAll('thead th')[0].text()).toBe('报工单号');
  expect(wrapper.findAll('thead th').map(header => header.text())).not.toContain('taskId');
  expect(wrapper.findAll('thead th').map(header => header.text())).toContain('工时');
  expect(wrapper.find('tbody td').text()).toContain('REPORT-31');
  wrapper.unmount();
});
