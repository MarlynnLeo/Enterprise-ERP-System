import { expect, test, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import AiAgentBomResult, { normalizeAiAgentBomResult } from '@/components/common/AiAgentBomResult.vue';

const OPERATION_ID = '00000000-0000-4000-8000-000000000001';
const mountResult = (result, props = {}) => mount(AiAgentResult, { props: { result, ...props } });
const kpis = (wrapper) => wrapper.findAll('.bom-kpi-value').map((cell) => cell.text());
const rows = (count) => Array.from({ length: count }, (_, index) => ({
  materialCode: `PART-${index + 1}`, materialName: `子件 ${index + 1}`, specs: `S${index + 1}`,
  quantity: index, unit: '件',
}));

test('restores BOM identities, actual status and all thirteen returned rows in messages and the workbench', async () => {
  const result = {
    success: true, type: 'bom', data: {
      product: { code: 'P1', name: '脚踏开关', specs: 'KTC-50 BF01' },
      bomId: 42, version: 'V2', status: 'draft', approvalStatus: 'unapproved',
      totalItems: 13, items: rows(13),
    },
  };
  const wrapper = mountResult(result, { showWorkbench: true });
  expect(wrapper.find('.bom-expansion').exists()).toBe(true);
  expect(wrapper.text()).toContain('KTC-50 BF01');
  expect(wrapper.text()).toContain('草稿 · 未审核');
  expect(wrapper.text()).not.toContain('已审核生效');
  expect(wrapper.findAll('tbody tr')).toHaveLength(13);
  expect(wrapper.text()).toContain('PART-13');
  expect(wrapper.text()).toContain('共 13 项');
  expect(wrapper.text()).not.toContain('前 5 项');
  expect(wrapper.find('.ai-table-next').exists()).toBe(false);
  expect(wrapper.findAll('td').map((cell) => cell.text())).toContain('0');
  expect(wrapper.find('.ai-bom-navigation-action').exists()).toBe(false);
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['在工作台查看 BOM 清单 →']);
  expect(wrapper.findComponent(AiAgentBomResult).props('actions')[0].route).toEqual({
    path: '/basedata/boms', query: { bomId: 42, keyword: 'P1', autoOpen: 'true' },
  });
  expect(wrapper.emitted('navigate')).toBeUndefined();
  await wrapper.get('.ai-bom-workbench-action').trigger('click');
  expect(wrapper.emitted('workbench')).toEqual([[]]);
  expect(wrapper.findAll('.ai-bom-workbench-action, .ai-workbench-action')).toHaveLength(1);
  await wrapper.setProps({ mode: 'workbench' });
  expect(wrapper.findAll('tbody tr')).toHaveLength(13);
  expect(wrapper.text()).toContain('PART-13');
  expect(wrapper.find('.ai-bom-workbench-action').exists()).toBe(false);
});

test('keeps each legacy BOM product group and its own direct navigation', async () => {
  const wrapper = mountResult({ success: true, type: 'bom', data: [
    { product_code: 'A', product_name: '产品甲', product_specs: 'SA', bom_id: 11, total_items: 1,
      items: [{ m_code: 'ZERO-A', m_name: '子件甲', m_specs: 'MA', quantity: 0, base_quantity: 2, u_name: '只' }] },
    { product: { code: 'B', name: '产品乙', specs: 'SB' }, bomId: 12, totalItems: 1,
      items: [{ mCode: 'ZERO-B', mName: '子件乙', mSpecs: 'MB', quantity: 0, unit: '件' }] },
  ] });
  expect(wrapper.findAll('.bom-result-block')).toHaveLength(2);
  expect(wrapper.findAll('table')).toHaveLength(2);
  expect(wrapper.text()).toContain('ZERO-A');
  expect(wrapper.text()).toContain('ZERO-B');
  await wrapper.findAll('.ai-result-actions button')[1].trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{
    path: '/basedata/boms', query: { bomId: 12, keyword: 'B', autoOpen: 'true' },
  }]]);
});

test.each([
  {
    product_a: { code: 'A', specs: 'SA' }, product_b: { code: 'B', specs: 'SB' },
    summary: { same_count: 0, qty_diff_count: 1, only_in_a_count: 1, only_in_b_count: 0 },
    diff_quantity_items: [{ material_code: 'ZERO', material_name: '零用量', qty_a: 0, qty_b: 0, diff: 0, unit: '件' }],
    only_in_a: [{ material_code: 'ONLY-A', material_name: '独有甲', quantity: 0, unit: '件' }], only_in_b: [],
  },
  {
    productA: { code: 'A', specs: 'SA' }, productB: { code: 'B', specs: 'SB' },
    summary: { sameCount: 0, qtyDiffCount: 1, onlyInACount: 1, onlyInBCount: 0 },
    diffQuantityItems: [{ materialCode: 'ZERO', materialName: '零用量', qtyA: 0, qtyB: 0, diff: 0, unit: '件' }],
    onlyInA: [{ materialCode: 'ONLY-A', materialName: '独有甲', quantity: 0, unit: '件' }], onlyInB: [],
  },
])('restores legacy comparison totals, exclusive lists and zero quantities (%#)', (data) => {
  const wrapper = mountResult({ success: true, type: 'bom_comparison', data });
  expect(wrapper.find('.bom-comparison').exists()).toBe(true);
  expect(kpis(wrapper)).toEqual(['0', '1', '1', '0']);
  expect(wrapper.findAll('table')).toHaveLength(2);
  expect(wrapper.get('tbody tr').findAll('td').map((cell) => cell.text())).toEqual(['ZERO', '零用量', '0', '0', '0', '件']);
  expect(wrapper.text()).toContain('A 独有子件');
  expect(wrapper.text()).toContain('ONLY-A');
  expect(wrapper.text()).toContain('SA');
  expect(wrapper.text()).toContain('SB');
});

test('does not infer exclusive BOM membership from zero use or a truncated difference list', () => {
  const wrapper = mountResult({ success: true, type: 'bom_comparison', data: {
    productA: { code: 'A' }, productB: { code: 'B' }, sameCount: 0, differenceCount: 101,
    differences: [{ materialCode: 'ZERO', quantityA: 0, quantityB: 1, difference: -1 }],
  } });
  expect(kpis(wrapper)).toEqual(['0', '101', '—', '—']);
  expect(wrapper.text()).toContain('当前结果未提供完整的独有子件统计');
  expect(wrapper.text()).toContain('已返回 1 项 / 共 101 项');
  expect(wrapper.text()).toContain('本次返回的明细已截取');
  expect(wrapper.findAll('table')).toHaveLength(1);
});

test('restores stock feasibility and computes kit rate from complete counts without inventing a bottleneck', () => {
  const wrapper = mountResult({ success: true, type: 'bom_feasibility', data: {
    product: { code: 'P1', name: '产品甲', specs: 'S1' }, planQuantity: 0,
    totalItems: 4, maxProducibleSets: 0, shortageCount: 1,
    shortages: [{ materialCode: 'M1', materialName: '微量缺口', quantity: 2, required: 0.000001, available: 0, shortage: 0.000001, unit: '克' }],
  } });
  expect(kpis(wrapper)).toEqual(['0', '75%', '1']);
  expect(wrapper.findAll('.bom-info-row').map((row) => row.text())).toContain('计划数量0');
  expect(wrapper.find('.bom-bottleneck').exists()).toBe(false);
  expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual(['M1', '微量缺口', '0.000001', '0', '0.000001', '克', '2']);
});

test.each([
  {
    product: { code: 'P1' }, plan_quantity: 0,
    summary: { max_producible_sets: 0, shortage_items_count: 1, kit_rate: 0 },
    bottleneck: { material_code: 'M1', material_name: '瓶颈子件', current_stock: 0, required_total: 1, shortage: 1, unit: '件' },
    shortages: [{ material_code: 'M1', unit_qty: 0, current_stock: 0, required_total: 1, shortage: 1, unit: '件' }],
  },
  {
    product: { code: 'P1' }, planQuantity: 0,
    summary: { maxProducibleSets: 0, shortageItemsCount: 1, kitRate: 0 },
    bottleneck: { materialCode: 'M1', materialName: '瓶颈子件', currentStock: 0, requiredTotal: 1, shortage: 1, unit: '件' },
    shortages: [{ materialCode: 'M1', unitQty: 0, currentStock: 0, requiredTotal: 1, shortage: 1, unit: '件' }],
  },
])('restores explicit legacy feasibility, zero kit rate and bottleneck values (%#)', (data) => {
  const wrapper = mountResult({ success: true, type: 'bom_feasibility', data });
  expect(kpis(wrapper)).toEqual(['0', '0%', '1']);
  expect(wrapper.get('.bom-bottleneck').text()).toContain('瓶颈子件');
  expect(wrapper.get('.bom-bottleneck').text()).toContain('可用库存 0');
  expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual(['M1', '1', '0', '1', '件', '0']);
});

test('restores clone source, generated draft, BOM bases, adjustments and a completed operation receipt', async () => {
  const wrapper = mountResult({
    success: true, type: 'material_cloned', executed: true, requiresUserAction: true,
    operationId: OPERATION_ID, targetRoute: '/basedata/boms',
    data: {
      newMaterial: { code: 'NEW', name: '新产品', specs: 'BF01', confirmationToken: 'material-secret' },
      sourceMaterial: { code: 'SOURCE', name: '母件', specs: 'BF00' },
      referenceMother: { code: 'SOURCE', name: '母件', specs: 'BF00', autoMatched: true },
      bomCloned: true, bomId: 21, status: 'draft', approvalStatus: 'unapproved', clonedDetailsCount: 1,
      items: [{ materialCode: 'M1', materialName: '子件', quantity: 4, baseQuantity: 2, unit: '件', confirmationToken: 'item-secret' }],
      adjustments: [{ materialCode: 'M1', oldQty: 2, newQty: 0, confirmationToken: 'adjustment-secret' }],
    },
  }, { showWorkbench: true, canOperate: true });
  expect(wrapper.find('.bom-clone').exists()).toBe(true);
  expect(wrapper.get('.ai-result-status').text()).toBe('已保存，待审核');
  expect(wrapper.text()).toContain('BOM 已生成草稿，审核后生效');
  expect(wrapper.text()).toContain('基准参考母件');
  expect(wrapper.text()).toContain('自动匹配');
  expect(wrapper.text()).not.toContain('已审核生效');
  expect(wrapper.text()).not.toContain('已投产');
  expect(wrapper.findAll('table')).toHaveLength(2);
  expect(wrapper.findAll('th').map((cell) => cell.text())).toEqual([
    '物料编码', '物料名称', 'BOM 用量', '基数', '单台用量', '单位', '物料编码', '原单台用量', '调整后单台用量',
  ]);
  expect(wrapper.findAll('tbody tr')[0].findAll('td').map((cell) => cell.text())).toEqual(['M1', '子件', '4', '2', '2', '件']);
  expect(wrapper.text()).toContain('单台用量 = BOM 用量 ÷ 基数');
  expect(wrapper.findAll('tbody tr')[1].findAll('td').map((cell) => cell.text())).toEqual(['M1', '2', '0']);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(wrapper.text()).toContain(OPERATION_ID);
  expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
  expect(wrapper.find('.ai-bom-navigation-action').exists()).toBe(false);
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['在工作台查看克隆结果 →']);
  await wrapper.get('.ai-bom-workbench-action').trigger('click');
  expect(wrapper.emitted('workbench')).toEqual([[]]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  expect(wrapper.emitted('recover')).toBeUndefined();
  for (const secret of ['material-secret', 'item-secret', 'adjustment-secret', 'confirmationToken']) {
    expect(wrapper.html()).not.toContain(secret);
  }
});

test.each([
  [
    { materialCode: 'ASSEMBLY', materialName: '测试组件', quantity: 6, baseQuantity: 2, unit: '件', hasSubBom: 1, refBomId: 500 },
    { materialCode: 'ZERO', materialName: '零用量子件', quantity: 0, baseQuantity: 1, unit: '件', hasSubBom: 0, refBomId: null },
  ],
  [
    { material_code: 'ASSEMBLY', material_name: '测试组件', quantity: 6, base_quantity: 2, unit: '件', has_sub_bom: '1', ref_bom_id: 500 },
    { material_code: 'ZERO', material_name: '零用量子件', quantity: 0, base_quantity: 1, unit: '件', has_sub_bom: '0', ref_bom_id: null },
  ],
])('retains sub-BOM references and raw basis while explaining single-unit use (%#)', async (first, zero) => {
  const wrapper = mountResult({ success: true, executed: true, type: 'material_cloned', data: {
    newMaterial: { code: 'NEW' }, referenceMother: { code: 'SOURCE' },
    bomCloned: true, bomId: 21, status: 'draft', approvalStatus: 'unapproved',
    detailsCount: 2, items: [first, zero],
  } }, { showWorkbench: true });
  expect(wrapper.findAll('th').map((cell) => cell.text())).toEqual([
    '物料编码', '物料名称', 'BOM 用量', '基数', '单台用量', '单位', '引用子BOM', '引用BOM编号',
  ]);
  const expectedRows = [
    ['ASSEMBLY', '测试组件', '6', '2', '3', '件', '是', '500'],
    ['ZERO', '零用量子件', '0', '1', '0', '件', '否', '—'],
  ];
  expect(wrapper.findAll('tbody tr').map((row) => row.findAll('td').map((cell) => cell.text()))).toEqual(expectedRows);
  expect(wrapper.text()).toContain('单台用量 = BOM 用量 ÷ 基数');
  expect(wrapper.text()).toContain('审核后生效');
  await wrapper.setProps({ mode: 'workbench' });
  expect(wrapper.findAll('tbody tr').map((row) => row.findAll('td').map((cell) => cell.text()))).toEqual(expectedRows);
});

test('does not invent single-unit quantities for missing or invalid bases and preserves small quantities', () => {
  const wrapper = mountResult({ success: true, executed: true, type: 'material_cloned', data: {
    newMaterial: { code: 'NEW' }, bomCloned: true, bomId: 21, status: 'draft',
    detailsCount: 5, items: [
      { materialCode: 'SMALL', quantity: 0.000001, baseQuantity: 2 },
      { materialCode: 'DECIMAL', quantity: 0.3, baseQuantity: 3 },
      { materialCode: 'INVALID-BASE', quantity: 6, baseQuantity: 0 },
      { materialCode: 'MISSING-BASE', quantity: 6 },
      { materialCode: 'EXPLICIT-ZERO', quantity: 0, baseQuantity: 2, unitQty: 0 },
    ],
  } });
  expect(wrapper.findAll('tbody tr').map((row) => row.findAll('td').map((cell) => cell.text()))).toEqual([
    ['SMALL', '0.000001', '2', '0.0000005'],
    ['DECIMAL', '0.3', '3', '0.1'],
    ['INVALID-BASE', '6', '0', '—'],
    ['MISSING-BASE', '6', '—', '—'],
    ['EXPLICIT-ZERO', '0', '2', '0'],
  ]);
  expect(wrapper.text()).not.toContain('Infinity');
  expect(wrapper.text()).not.toContain('NaN');
});

test('shows an explicit no-BOM clone result without a fabricated BOM identity or success action', async () => {
  const wrapper = mountResult({ success: true, type: 'material_cloned', executed: true,
    targetRoute: '/basedata/boms', data: {
      newMaterial: { code: 'NEW', name: '新物料' }, sourceMaterial: { code: 'SOURCE' },
      bomCloned: false, bomId: 99, clonedDetailsCount: 0, items: [], status: 'draft',
    },
  });
  expect(wrapper.get('h4').text()).toBe('物料已建档，未克隆 BOM');
  expect(kpis(wrapper)).toEqual(['未克隆', '0']);
  expect(wrapper.text()).not.toContain('BOM 已生成草稿');
  expect(wrapper.text()).not.toContain('新 BOM 编号');
  expect(wrapper.text()).not.toContain('打开新 BOM');
  expect(wrapper.text()).not.toContain('克隆子件项数');
  await wrapper.get('.ai-result-actions button').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{
    path: '/basedata/materials', query: { keyword: 'NEW' },
  }]]);
  await wrapper.setProps({ result: { success: true, executed: true, type: 'material_cloned',
    data: { newMaterial: { code: 'NEW' }, bomCloned: false, detailsCount: 3, items: rows(3) },
  } });
  expect(kpis(wrapper)).toEqual(['未克隆', '3']);
  expect(wrapper.text()).toContain('返回子件项数');
  expect(wrapper.text()).not.toContain('克隆子件项数');
});

test('retains snake-case clone identity, source, totals and adjustment zeroes', async () => {
  const wrapper = mountResult({ success: true, type: 'material_cloned', targetRoute: '/basedata/boms', data: {
    new_material: { code: 'LEGACY', name: '旧记录新件', specs: 'S2' },
    reference_mother: { code: 'MOTHER', specs: 'S1', auto_matched: true },
    bom_cloned: true, bom_id: 71, status: 'draft', approval_status: 'unapproved', cloned_details_count: 0,
    items: [], adjustments: [{ material_code: 'M1', old_qty: 0, new_qty: 0 }],
  } });
  expect(wrapper.text()).toContain('MOTHER');
  expect(wrapper.text()).toContain('自动匹配');
  expect(kpis(wrapper)).toEqual(['已生成草稿', '0']);
  expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual(['M1', '0', '0']);
  await wrapper.get('.ai-result-actions button').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[{
    path: '/basedata/boms', query: { bomId: 71, keyword: 'LEGACY', autoOpen: 'true' },
  }]]);
});

test('distinguishes the reported clone total from the returned workbench list', () => {
  const wrapper = mountResult({ success: true, executed: true, type: 'material_cloned', data: {
    newMaterial: { code: 'NEW' }, sourceMaterial: { code: 'SOURCE' }, bomCloned: true,
    bomId: 21, status: 'draft', approvalStatus: 'unapproved', clonedDetailsCount: 80, items: rows(40),
  } }, { mode: 'workbench' });
  expect(wrapper.findAll('tbody tr')).toHaveLength(40);
  expect(kpis(wrapper)).toEqual(['已生成草稿', '80']);
  expect(wrapper.text()).toContain('已返回 40 项 / 共 80 项');
  expect(wrapper.text()).toContain('完整记录请在业务页面核对');
});

test('keeps the original five-item clone preview with all returned rows accessible in the workbench', async () => {
  const wrapper = mountResult({ success: true, executed: true, type: 'material_cloned', data: {
    newMaterial: { code: 'NEW' }, sourceMaterial: { code: 'SOURCE' }, bomCloned: true,
    bomId: 21, status: 'draft', clonedDetailsCount: 8, items: rows(8),
  } }, { showWorkbench: true });
  expect(wrapper.findAll('tbody tr')).toHaveLength(5);
  expect(wrapper.text()).toContain('前 5 项 / 共 8 项');
  await wrapper.get('.ai-bom-workbench-action').trigger('click');
  expect(wrapper.emitted('workbench')).toEqual([[]]);
  await wrapper.setProps({ mode: 'workbench' });
  expect(wrapper.findAll('tbody tr')).toHaveLength(8);
  expect(wrapper.text()).toContain('PART-8');
  expect(wrapper.text()).not.toContain('前 5 项');
});

test.each([
  { success: true, type: 'bom', message: '未找到 BOM', data: { product: { code: 'P1' }, totalItems: 0, items: [] } },
  { success: false, type: 'bom', message: '存在同名型号', candidates: [{ code: 'A' }, { code: 'B' }], data: { product: { code: 'P1' }, items: rows(1) } },
  { success: true, type: 'bom', isConsensus: true, data: { product: { code: 'P1' }, items: rows(1), consensusNote: '多个型号结构相同', variants: [{ code: 'P2', specs: '其他型号' }] } },
  { success: true, type: 'bom', data: [{ product: { code: 'P1' }, items: rows(1), candidates: [{ code: 'A' }, { code: 'B' }] }] },
  { success: true, type: 'materials_list', data: { sourceMaterial: { code: 'SOURCE' }, newMaterial: { code: 'NEW' }, items: rows(1) } },
  { success: true, type: 'operation_recovery', operationId: OPERATION_ID, data: { newMaterial: { code: 'NEW' }, bomId: 21, items: rows(1) } },
])('keeps missing BOMs, candidates, consensus, source queries and recovery on the shared renderer (%#)', (result) => {
  const wrapper = mountResult(result);
  expect(wrapper.find('.ai-bom-result').exists()).toBe(false);
  if (result.message) expect(wrapper.text()).toContain(result.message);
  if (result.isConsensus) {
    expect(wrapper.text()).toContain('多个型号结构相同');
    expect(wrapper.text()).toContain('P2');
    expect(wrapper.text()).toContain('其他型号');
  }
  if (result.candidates) expect(wrapper.findAll('.ai-candidate-select')).toHaveLength(2);
});

test('keeps an old clone preview and unknown outcome without recovery buttons or a generated BOM', async () => {
  vi.useFakeTimers();
  const wrapper = mountResult({ success: true, executed: false, type: 'mutation_preview',
    operationId: OPERATION_ID, confirmationToken: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 1000).toISOString(), data: {
      newMaterial: { code: 'PROPOSED' }, sourceMaterial: { code: 'SOURCE' }, bomId: 21,
      status: 'draft', bomCloned: true, items: rows(1),
    },
  }, { tool: 'clone_material_and_bom', canOperate: true,
    operationStates: { [OPERATION_ID]: { outcome: 'unknown' } },
  });
  try {
    await vi.advanceTimersByTimeAsync(1001);
    expect(wrapper.find('.ai-bom-result').exists()).toBe(false);
    expect(wrapper.get('.ai-result-status').text()).toBe('执行结果待核实');
    expect(wrapper.text()).not.toContain('BOM 已生成草稿');
    expect(wrapper.text()).not.toContain('预览已过期，请重新生成');
    expect(wrapper.get('.ai-operation-confirm').element.disabled).toBe(true);
    expect(wrapper.text()).toContain(OPERATION_ID);
    expect(wrapper.text()).toContain('请先核对原操作结果');
    expect(wrapper.find('.ai-operation-recover').exists()).toBe(false);
    expect(wrapper.html()).not.toContain('a'.repeat(64));
    expect(wrapper.emitted('recover')).toBeUndefined();
    expect(wrapper.emitted('confirm')).toBeUndefined();
  } finally {
    wrapper.unmount();
    vi.useRealTimers();
  }
});

test.each(['https://outside.example', '//outside.example'])('preserves invalid-target rejection in rich comparison navigation (%s)', (targetRoute) => {
  const wrapper = mountResult({ success: true, type: 'bom_comparison', targetRoute, data: {
    productA: { code: 'A' }, productB: { code: 'B' }, sameCount: 0, differenceCount: 0, differences: [],
  } }, { tool: 'compare_product_boms' });
  expect(wrapper.find('.bom-comparison').exists()).toBe(true);
  expect(wrapper.find('button').exists()).toBe(false);
});

test('BOM navigation can be hidden while its workbench entry and normalized actions stay available', async () => {
  const result = { success: true, executed: true, type: 'material_cloned', data: {
    newMaterial: { code: 'NEW' }, sourceMaterial: { code: 'SOURCE' }, bomCloned: true,
    bomId: 21, status: 'draft', approvalStatus: 'unapproved', detailsCount: 1, items: rows(1),
  } };
  const card = normalizeAiAgentBomResult(result, { code: 'completed', label: '已保存，待审核' });
  const actions = [{ route: { path: '/basedata/boms', query: { bomId: 21, keyword: 'NEW', autoOpen: 'true' } }, label: '打开新 BOM 草稿' }];
  const wrapper = mount(AiAgentBomResult, { props: { card, actions, showWorkbench: true, showNavigation: false } });
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['在工作台查看克隆结果 →']);
  expect(wrapper.findAll('tbody tr')).toHaveLength(1);
  expect(wrapper.props('actions')).toEqual(actions);
  await wrapper.get('.ai-bom-workbench-action').trigger('click');
  expect(wrapper.emitted('workbench')).toEqual([[]]);
  expect(wrapper.emitted('navigate')).toBeUndefined();
  await wrapper.setProps({ showNavigation: true });
  await wrapper.get('.ai-bom-navigation-action').trigger('click');
  expect(wrapper.emitted('navigate')).toEqual([[actions[0].route]]);
  await wrapper.setProps({ mode: 'workbench' });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.findAll('tbody tr')).toHaveLength(1);
  wrapper.unmount();
});

test('the shared result forwards explicit navigation hiding to its BOM card', async () => {
  const wrapper = mountResult({ success: true, executed: true, type: 'material_cloned', targetRoute: '/basedata/boms', data: {
    newMaterial: { code: 'NEW' }, sourceMaterial: { code: 'SOURCE' }, bomCloned: true,
    bomId: 21, status: 'draft', approvalStatus: 'unapproved', detailsCount: 1, items: rows(1),
  } }, { showNavigation: false });
  expect(wrapper.find('button').exists()).toBe(false);
  expect(wrapper.findComponent(AiAgentBomResult).props('actions')).toHaveLength(1);
  await wrapper.setProps({ showWorkbench: true });
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual(['在工作台查看克隆结果 →']);
  wrapper.unmount();
});
