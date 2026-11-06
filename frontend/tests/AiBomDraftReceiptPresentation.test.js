import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import AiAgentBomResult from '@/components/common/AiAgentBomResult.vue';
import {
  buildMutationDetail,
  formatArgsToBusinessTags,
  formatToolDisplayName,
  getWebAiToolRoute,
} from '@/utils/aiAgentPresentation';

const product = { id: 17433, code: '105224371', name: '脚踏开关', specs: 'HRF-HD62YBW6 VVW' };
const draft = () => ({
  success: true,
  type: 'bom_details',
  data: {
    product: { ...product },
    bomId: 5127,
    version: 'V1.1',
    status: 1,
    bomStatus: 'draft',
    approvalStatus: 'unapproved',
    isDraft: true,
    totalItems: 2,
    items: [
      {
        materialCode: '3001023021',
        materialName: '踏板嫩蓝',
        specs: 'HRF-M3',
        quantity: 6,
        baseQuantity: 2,
        unitQuantity: 3,
        unit: '个',
      },
      {
        materialCode: '3001023022',
        materialName: '踏板嫩黄',
        specs: 'HRF-M3',
        quantity: 0,
        baseQuantity: 1,
        unitQuantity: 0,
        unit: '个',
      },
    ],
  },
});
const mountDraft = (result, props = {}) =>
  mount(AiAgentResult, {
    props: { tool: 'query_product_bom_details', result, ...props },
  });
const tableValues = (table, rowIndex, label) => {
  const index = table.findAll('th').findIndex((cell) => cell.text() === label);
  return table.findAll('tbody tr')[rowIndex].findAll('td')[index].text();
};

test('names and routes the current BOM detail query in business terms', () => {
  expect(formatToolDisplayName('query_product_bom_details')).toBe('BOM原始明细查询');
  expect(getWebAiToolRoute('query_product_bom_details')).toBe('/basedata/boms');
});

test('shows raw draft quantities, basis and single-unit use without cumulative or save claims', async () => {
  const wrapper = mountDraft(draft(), { showWorkbench: true });
  expect(wrapper.find('.bom-details').exists()).toBe(true);
  expect(wrapper.get('.ai-result-status').text()).toBe('查询完成 · 草稿未审核');
  expect(wrapper.text()).toContain('当前 BOM 草稿原始明细');
  expect(wrapper.text()).toContain('草稿 · 未审核');
  expect(wrapper.text()).toContain(product.code);
  expect(wrapper.text()).toContain(product.specs);
  expect(wrapper.text()).toContain('单台用量 = BOM 用量 ÷ 基数');
  expect(wrapper.text()).not.toMatch(/累计用量|已保存|已审核生效/);
  const table = wrapper.get('table');
  expect(tableValues(table, 0, 'BOM 用量')).toBe('6');
  expect(tableValues(table, 0, '基数')).toBe('2');
  expect(tableValues(table, 0, '单台用量')).toBe('3');
  expect(tableValues(table, 1, 'BOM 用量')).toBe('0');
  expect(tableValues(table, 1, '单台用量')).toBe('0');
  expect(wrapper.findComponent(AiAgentBomResult).props('actions')[0].route).toEqual({
    path: '/basedata/boms',
    query: { bomId: 5127, keyword: product.code, autoOpen: 'true' },
  });
  expect(wrapper.findAll('button').map((button) => button.text())).toEqual([
    '在工作台查看 BOM 明细 →',
  ]);
  await wrapper.setProps({ mode: 'workbench' });
  expect(tableValues(wrapper.get('table'), 0, '单台用量')).toBe('3');
  wrapper.unmount();
});

test('uses the real approval fields and does not treat enabled status as approval', () => {
  const approved = draft();
  Object.assign(approved.data, {
    bomStatus: 'approved',
    approvalStatus: 'approved',
    isDraft: false,
  });
  const wrapper = mountDraft(approved);
  expect(wrapper.get('.ai-result-status').text()).toBe('查询完成 · 已审核');
  expect(wrapper.text()).not.toContain('草稿');
  wrapper.unmount();
  const unknown = draft();
  delete unknown.data.bomStatus;
  delete unknown.data.approvalStatus;
  delete unknown.data.isDraft;
  const enabled = mountDraft(unknown);
  expect(enabled.get('.ai-result-status').text()).toBe('查询完成');
  expect(enabled.text()).not.toContain('已审核');
  enabled.unmount();
});

test('preserves decimal raw amounts and avoids fabricated use for an invalid basis', () => {
  const result = draft();
  result.data.items = [
    { materialCode: 'DECIMAL', quantity: 0.3, baseQuantity: 3, unitQuantity: 0.1 },
    { materialCode: 'FALLBACK', quantity: 0.3, baseQuantity: 3 },
    { materialCode: 'INVALID', quantity: 6, baseQuantity: 0, unitQuantity: null },
  ];
  result.data.totalItems = 3;
  const wrapper = mountDraft(result);
  const table = wrapper.get('table');
  expect(tableValues(table, 0, 'BOM 用量')).toBe('0.3');
  expect(tableValues(table, 0, '单台用量')).toBe('0.1');
  expect(tableValues(table, 1, '单台用量')).toBe('0.1');
  expect(tableValues(table, 2, 'BOM 用量')).toBe('6');
  expect(tableValues(table, 2, '单台用量')).toBe('—');
  wrapper.unmount();
});

test('displays both original parts and position totals without dividing normalized replacement use again', () => {
  const result = {
    success: true,
    executed: true,
    requiresUserAction: true,
    type: 'bom_material_replaced',
    data: {
      product: { ...product },
      bomId: 5127,
      version: 'V1.1',
      status: 'draft',
      approvalStatus: 'unapproved',
      oldMaterials: [
        {
          code: '3001023021',
          name: '踏板嫩蓝',
          specs: 'HRF-M3',
          quantity: 1.5,
          baseQuantity: 2,
          unit: '个',
        },
        {
          code: '3001023022',
          name: '踏板嫩黄',
          specs: 'HRF-M3',
          quantity: 2,
          baseQuantity: 1,
          unit: '个',
        },
      ],
      newMaterial: {
        code: '3001023026',
        name: '灰色踏板',
        specs: 'HRF-M3',
        unit: '个',
        quantity: 3.5,
      },
      replacedCount: 2,
      mergedCount: 1,
      finalQuantity: 3.5,
      replacementGroups: [
        {
          position: 'P1',
          remark: 'same position',
          isCritical: true,
          quantity: 3.5,
          baseQuantity: 2,
          unit: '个',
          level: 1,
          mergedCount: 1,
        },
      ],
      items: [{ materialCode: '3001023026', quantity: 7, baseQuantity: 2, unit: '个' }],
    },
  };
  const wrapper = mount(AiAgentResult, { props: { tool: 'replace_bom_material', result } });
  const originals = wrapper
    .findAll('table')
    .find((table) => table.findAll('th').some((cell) => cell.text() === '原单台用量'));
  expect(originals.findAll('tbody tr')).toHaveLength(2);
  expect(originals.text()).toContain('3001023021');
  expect(originals.text()).toContain('3001023022');
  expect(tableValues(originals, 0, '原单台用量')).toBe('1.5');
  const positions = wrapper
    .findAll('table')
    .find((table) => table.findAll('th').some((cell) => cell.text() === '关键件'));
  expect(tableValues(positions, 0, '单台用量')).toBe('3.5');
  expect(tableValues(positions, 0, '基数')).toBe('2');
  expect(tableValues(positions, 0, '合并明细数')).toBe('1');
  const totals = wrapper
    .findAll('.ai-result-metrics > div')
    .find((field) => field.get('dt').text() === '替换后合计单台用量');
  expect(totals.get('dd').text()).toBe('3.5');
  expect(wrapper.text()).toContain('原物料明细');
  expect(wrapper.text()).toContain('替换原件数');
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  const summary = buildMutationDetail({ toolUsed: 'replace_bom_material', toolResult: result });
  expect(summary.before).toContain('3001023021');
  expect(summary.before).toContain('3001023022');
  expect(summary.before).toContain('1.5 个');
  expect(summary.after).toContain('合计 3.5 个');
  wrapper.unmount();
});

test('retains every original keyword in a multiple-part request and supports an old single-part receipt', () => {
  expect(formatArgsToBusinessTags({ oldMaterialKeywords: ['踏板嫩蓝', '踏板嫩黄'] })).toEqual([
    '原物料: 踏板嫩蓝',
    '原物料: 踏板嫩黄',
  ]);
  const detail = buildMutationDetail({
    toolUsed: 'replace_bom_material',
    toolResult: {
      success: true,
      executed: true,
      type: 'bom_material_replaced',
      data: {
        product,
        oldMaterial: { code: 'OLD', quantity: 0, unit: '个' },
        newMaterial: { code: 'NEW', unit: '个' },
        finalQuantity: 0,
      },
    },
  });
  expect(detail.before).toContain('OLD (0 个)');
  expect(detail.after).toContain('NEW (合计 0 个)');
});
