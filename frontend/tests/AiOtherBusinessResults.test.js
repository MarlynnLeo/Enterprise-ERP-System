import { test, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';

test('stock navigation preserves the exact code, warehouse and stock filters', async () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_inventory_stock', canOperate: true,
    args: { materialCode: '03001023004', locationId: 3, stockStatus: 'low', page: 2, pageSize: 8 },
    result: { success: true, data: { list: [{ materialCode: '03001023004', materialName: '踏板', quantity: 5 }] },
      pagination: { total: 9, page: 2, pageSize: 8 } } } });
  const button = wrapper.findAll('.ai-result-action').find(button => button.text().includes('前往'));
  await button.trigger('click');
  expect(wrapper.emitted('navigate')[0][0]).toEqual({ path: '/inventory/stock', query: {
    materialCode: '03001023004', locationId: '3', stockStatus: 'low', page: '2', pageSize: '8',
  } });
  wrapper.unmount();
});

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

const completeOverdueResult = (unknownFulfillmentOverdueCount = 2) => {
  const counts = { overdueCount: 237, pendingDeliveryOverdueCount: 200,
    receivedButOpenOverdueCount: 37 - unknownFulfillmentOverdueCount,
    unknownFulfillmentOverdueCount, missingDeliveryDateCount: 19, openMissingDeliveryDateCount: 19 };
  return { success: true, type: 'purchase_orders',
    data: { list: [{ orderNo: 'PO-237', supplierName: '测试供应商', totalAmount: '***' }],
      total: 237, page: 2, pageSize: 8,
      statistics: { total: 237, totalAmount: '***', baseMatchCount: 288,
        pendingCount: 47, approvedCount: 190, completedCount: 0, ...counts },
      overdueSummary: { asOfDate: '2026-11-07', filteredToOverdue: true,
        baseMatchCount: 288, matchedCount: 237, ...counts, assessmentStatus: 'missing_delivery_dates',
        criteria: '交期早于核对日期，且订单未完成、未取消',
        deliveryDatePolicy: '优先当前预计交期', statisticsScope: '全部筛选和账号可见范围，非当前页' } },
    pagination: { total: 237, page: 2, pageSize: 8, totalPages: 30 } };
};

test.each(['message', 'workbench'])('purchase summary in %s groups read-only fields and collapses other statistics and rules', (mode) => {
  const result = completeOverdueResult();
  const before = JSON.stringify(result);
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result, mode } });
  const form = wrapper.get('.ai-query-form');
  expect(form.findAll(':scope > fieldset > legend').map(legend => legend.text())).toEqual(['查询信息', '逾期概况']);
  expect(form.get('[data-group="query"]').findAll('dt').map(field => field.text())).toEqual([
    '核对截止日', '仅显示逾期订单', '基础筛选订单数', '匹配总数', '当前页', '每页条数', '总页数',
  ]);
  expect(form.get('[data-group="overdue"]').findAll('dt').map(field => field.text())).toEqual([
    '逾期未完成订单数', '逾期未交足订单数', '逾期已交足待处理订单数',
    '逾期交付情况待核对订单数', '未设置交期订单数', '未完成且缺交期订单数', '交期核对状态',
  ]);
  expect(form.find('input, select, textarea, button').exists()).toBe(false);
  expect(wrapper.find('.ai-result-panel > .ai-result-metrics').exists()).toBe(false);
  const fullDetails = wrapper.get('.ai-query-full-details');
  expect(fullDetails.attributes('open')).toBeUndefined();
  expect(fullDetails.get('summary').text()).toBe('其他统计与判定规则');
  expect(fullDetails.findAll('legend').map(legend => legend.text())).toEqual(['其他统计', '判定规则']);
  for (const text of ['已完成数', '已审核数', '交期早于核对日期',
    '优先当前预计交期', '全部筛选和账号可见范围', '***']) expect(fullDetails.text()).toContain(text);
  const metricLabels = form.findAll('dt').map(field => field.text());
  expect(metricLabels.filter(label => label.endsWith('逾期未完成订单数'))).toHaveLength(1);
  expect(metricLabels.filter(label => label.endsWith('未完成且缺交期订单数'))).toHaveLength(1);
  expect(metricLabels.filter(label => label.endsWith('基础筛选订单数'))).toHaveLength(1);
  expect(metricLabels.filter(label => label === '匹配总数')).toHaveLength(1);
  expect(metricLabels).not.toContain('匹配订单数');
  expect(metricLabels.some(label => /统计 · |逾期核对 · /.test(label))).toBe(false);
  expect(JSON.stringify(result)).toBe(before);
  wrapper.unmount();
});

test('zero unknown delivery orders remain in the overdue form without a duplicate statistic', () => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result: completeOverdueResult(0) } });
  const fields = wrapper.get('.ai-query-form').findAll('.ai-query-fields > div')
    .filter(field => field.get('dt').text() === '逾期交付情况待核对订单数');
  expect(fields).toHaveLength(1);
  expect(fields[0].get('dd').text()).toBe('0');
  expect(wrapper.get('.ai-query-full-details').text()).not.toContain('逾期交付情况待核对订单数');
  wrapper.unmount();
});

test('different purchase count aliases stay available with their source names', () => {
  const result = completeOverdueResult();
  result.data.total = 240;
  result.data.statistics.total = 238;
  result.data.overdueSummary.matchedCount = 239;
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result } });
  const toFields = group => Object.fromEntries(group.findAll('.ai-query-fields > div')
    .map(field => [field.get('dt').text(), field.get('dd').text()]));
  expect(toFields(wrapper.get('[data-group="query"]'))['匹配总数']).toBe('237');
  expect(toFields(wrapper.get('[data-group="statistics"]'))).toMatchObject({
    '匹配总数（查询结果）': '240', '匹配总数（统计）': '238', '匹配总数（逾期核对）': '239',
  });
  wrapper.unmount();
});

test('purchase forms preserve zero, false, explicit null and masked amounts without inventing missing totals', () => {
  const result = { success: true, type: 'purchase_orders', data: {
    list: [], page: 1, pageSize: 20,
    statistics: { totalAmount: '***', overdueCount: 0, unknownFulfillmentOverdueCount: 0,
      missingDeliveryDateCount: 2, openMissingDeliveryDateCount: 0, completedCount: 0 },
    overdueSummary: { asOfDate: null, filteredToOverdue: false, assessmentStatus: 'missing_delivery_dates' },
  }, pagination: { page: 1, pageSize: 20, totalPages: null } };
  const before = JSON.stringify(result);
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result } });
  const fields = Object.fromEntries(wrapper.get('.ai-query-form').findAll('.ai-query-fields > div')
    .map(field => [field.get('dt').text(), field.get('dd').text()]));
  expect(fields).toMatchObject({ 核对截止日: '—', 仅显示逾期订单: '否', 总页数: '—',
    逾期未完成订单数: '0', 逾期交付情况待核对订单数: '0',
    未设置交期订单数: '2', 未完成且缺交期订单数: '0', 总金额: '***', 已完成数: '0' });
  expect(fields).not.toHaveProperty('匹配总数');
  expect(JSON.stringify(result)).toBe(before);
  wrapper.unmount();
});

test('unrelated nested purchase scopes with equal values retain their source paths', () => {
  const result = completeOverdueResult();
  result.data.statistics.byRegion = { total: 7 };
  result.data.overdueSummary.byRegion = { total: 7 };
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result } });
  const labels = wrapper.get('[data-group="statistics"]').findAll('dt').map(field => field.text());
  expect(labels).toContain('统计 · byRegion · 匹配总数');
  expect(labels).toContain('逾期核对 · byRegion · 匹配总数');
  wrapper.unmount();
});

test('other business queries retain their original facts when their data includes similarly named fields', () => {
  const result = { ...completeOverdueResult(), type: 'sales_orders' };
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_sales_orders', result } });
  expect(wrapper.find('.ai-query-full-details').exists()).toBe(false);
  expect(wrapper.find('.ai-result-panel > .ai-result-metrics').text()).toContain('已完成数');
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

test('overdue purchase summaries show delivery stages and full-range counts with business labels', () => {
  const list = [
    ['PO-1', 'pending_delivery', 'partial_received', 1],
    ['PO-2', 'received_but_open', 'received', 0],
    ['PO-3', 'no_items', 'approved', 0],
    ['PO-4', 'invalid_items', 'approved', 0],
  ].map(([orderNo, fulfillmentStage, status, pendingDeliveryItemCount], index) => ({
    id: index + 1, orderNo, supplierId: 9, supplierName: '测试供应商',
    orderDate: '2026-10-01', expectedDeliveryDate: '2026-11-01', overdueDays: 6,
    isOverdue: true, fulfillmentStage, status, totalAmount: '***',
    itemCount: index === 2 ? 0 : 2, pendingDeliveryItemCount,
    invalidQuantityItemCount: index === 3 ? 1 : 0,
  }));
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result: {
    success: true, type: 'purchase_orders',
    data: { list, total: 237, page: 2, pageSize: 8,
      statistics: { overdueCount: 237, pendingDeliveryOverdueCount: 200,
        receivedButOpenOverdueCount: 35, unknownFulfillmentOverdueCount: 2,
        missingDeliveryDateCount: 19, openMissingDeliveryDateCount: 19 },
      overdueSummary: { asOfDate: '2026-11-07', baseMatchCount: 288, matchedCount: 237,
        filteredToOverdue: true, assessmentStatus: 'missing_delivery_dates',
        criteria: '交期早于核对日期且未完成或取消', deliveryDatePolicy: '优先当前预计交期',
        statisticsScope: '全部筛选和账号可见范围，非当前页' } },
    pagination: { page: 2, pageSize: 8, total: 237, totalPages: 30 },
  } } });
  expect(wrapper.findAll('tbody > tr')).toHaveLength(4);
  expect(wrapper.findAll('thead th').map(header => header.text())).toEqual(expect.arrayContaining([
    '预计交付日期', '逾期天数', '交付阶段', '未交足明细数',
  ]));
  for (const text of ['未交足', '已交足，待检验/入库', '缺少明细，需核对', '数量异常，需核对',
    '部分收货', '已收货', '核对截止日', '2026-11-07', '逾期未完成订单数',
    '逾期未交足订单数', '逾期已交足待处理订单数', '未完成且缺交期订单数', '***']) {
    expect(wrapper.text()).toContain(text);
  }
  const overdueCount = wrapper.findAll('.ai-query-fields > div')
    .find(metric => metric.find('dt').text() === '逾期未完成订单数');
  expect(overdueCount.find('dd').text()).toBe('237');
  expect(wrapper.text()).toContain('总计 237 条；当前展示 4 条');
  expect(wrapper.text()).not.toMatch(/fulfillmentStage|overdueDays|pending_delivery|received_but_open|partial_received|overdueSummary|assessmentStatus/);
  wrapper.unmount();
});

test.each([
  { page: 1, total: 0, missing: 19, assessmentStatus: 'missing_delivery_dates', assessmentText: '部分订单缺交期，需核对' },
  { page: 31, total: 237, missing: 0, assessmentStatus: 'evaluated', assessmentText: '已核对' },
])('empty purchase page $page keeps total $total and a meaningful deadline assessment', ({ page, total, missing, assessmentStatus, assessmentText }) => {
  const wrapper = mount(AiAgentResult, { props: { tool: 'query_purchase_orders', result: {
    success: true, data: { list: [], total, page, pageSize: 8,
      statistics: { overdueCount: total, openMissingDeliveryDateCount: missing },
      overdueSummary: { asOfDate: '2026-11-07', assessmentStatus } },
    pagination: { page, pageSize: 8, total },
  } } });
  expect(wrapper.findAll('tbody > tr')).toHaveLength(0);
  expect(wrapper.text()).toContain(`总计 ${total} 条；当前展示 0 条`);
  expect(wrapper.text()).toContain('未完成且缺交期订单数');
  expect(wrapper.text()).toContain(assessmentText);
  expect(wrapper.text()).not.toMatch(/overdueCount|openMissingDeliveryDateCount|assessmentStatus|业务操作未完成|全部按期/);
  wrapper.unmount();
});
