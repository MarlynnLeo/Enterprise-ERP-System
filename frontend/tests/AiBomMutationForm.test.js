import { expect, test } from 'vitest';
import { mount } from '@vue/test-utils';
import AiAgentResult from '@/components/common/AiAgentResult.vue';

const receipt = () => ({
  success: true, executed: true, requiresUserAction: true, type: 'bom_material_replaced',
  message: '已保存成品【105224085】BOM草稿 V1.1，请在BOM页面审核后生效',
  data: {
    bomId: 5131, status: 'draft', approvalStatus: 'unapproved', version: 'V1.1', itemsCount: 20,
    product: { code: '105224085', name: '脚踏开关', unit: '只', specs: 'HRF-M3K-3M' },
    oldMaterial: { code: '4003005390', materialCode: '4003005390', name: '型号标签', materialName: '型号标签', specs: 'HRF-M3', unit: '张', quantity: 1, baseQuantity: 1, level: 1, hasSubBom: false, replacementQuantity: 1 },
    newMaterial: { code: '4003005391', name: '型号标签', unit: '张', specs: 'CXT-MB40FA-1M', quantity: 1 },
    actionMode: 'replaced', replacedCount: 1, mergedCount: 0, removedCount: 0, finalQuantity: 1,
    draftDerived: true, referenceProduct: null,
  },
});
const render = (result, props = {}) => mount(AiAgentResult, { props: { result, tool: 'replace_bom_material', ...props } });
const field = (group, label) => group.findAll('.ai-query-fields > div').find(item => item.get('dt').text() === label);

test('formats the reported saved replacement as separate BOM, product, original and target fields', async () => {
  const result = receipt();
  result.data.oldMaterials = [{ ...result.data.oldMaterial }];
  const wrapper = render(result);
  const form = wrapper.get('[aria-label="BOM保存结果"]');
  expect(form.findAll(':scope > fieldset > legend').map(item => item.text())).toEqual([
    'BOM信息', '成品信息', '替换前物料', '替换后物料', '处理结果',
  ]);
  expect(field(form.get('[data-group="bom"]'), 'BOM编号').get('dd').text()).toBe('5131');
  expect(field(form.get('[data-group="bom"]'), 'BOM状态').get('dd').text()).toBe('草稿');
  expect(field(form.get('[data-group="bom"]'), '审核状态').get('dd').text()).toBe('未审核');
  expect(field(form.get('[data-group="product"]'), '成品编码').get('dd').text()).toBe('105224085');
  expect(form.findAll('dd').filter(item => item.text() === '4003005390')).toHaveLength(1);
  expect(form.findAll('dd').filter(item => item.text() === '4003005391')).toHaveLength(1);
  expect(field(form.get('[data-group="newMaterial"]'), '规格').get('dd').text()).toBe('CXT-MB40FA-1M');
  expect(field(form.get('[data-group="processing"]'), '处理方式').get('dd').text()).toBe('替换子物料');
  expect(form.findAll('dt').filter(item => item.text() === '替换后合计单台用量')).toHaveLength(1);
  expect(form.find('[data-group="referenceProduct"]').exists()).toBe(false);
  expect(wrapper.find('.ai-result-metrics').exists()).toBe(false);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  expect(form.get('details').attributes('open')).toBeUndefined();
  await form.get('summary').trigger('click');
  expect(field(form.get('[data-group="oldMaterialDetails-0"]'), '引用子BOM').get('dd').text()).toBe('否');
  await wrapper.findAll('button').find(button => button.text() === '打开BOM草稿 →').trigger('click');
  expect(wrapper.emitted('navigate')[0][0]).toEqual({ path: '/basedata/boms', query: { bomId: 5131, keyword: '105224085', autoOpen: 'true' } });
  wrapper.unmount();
});

test('keeps normalized original use, each new use and merged totals distinct across units', () => {
  const result = receipt();
  result.data.oldMaterials = [{ ...result.data.oldMaterial, unit: '个', quantity: 1.5, baseQuantity: 3, replacementQuantity: 2.5 }];
  result.data.newMaterial.quantity = 9;
  result.data.finalQuantity = 9;
  result.data.actionMode = 'merged';
  result.data.replacementGroups = [{ position: 'P1', quantity: 9, baseQuantity: 3, unit: '张', mergedCount: 1 }];
  const wrapper = render(result);
  expect(field(wrapper.get('[data-group="oldMaterial-0"]'), '原单台用量').get('dd').text()).toBe('1.5');
  expect(field(wrapper.get('[data-group="oldMaterial-0"]'), '单位').get('dd').text()).toBe('个');
  expect(field(wrapper.get('[data-group="oldMaterialDetails-0"]'), '本次替换单台用量').get('dd').text()).toBe('2.5');
  expect(field(wrapper.get('[data-group="oldMaterialDetails-0"]'), '替换用量单位').get('dd').text()).toBe('张');
  expect(field(wrapper.get('[data-group="newMaterial"]'), '替换后合计单台用量').get('dd').text()).toBe('9');
  expect(field(wrapper.get('[data-group="replacementGroup-0"]'), '位置合计单台用量').get('dd').text()).toBe('9');
  expect(field(wrapper.get('[data-group="processing"]'), '处理方式').get('dd').text()).toBe('替换并合并同位置明细');
  wrapper.unmount();
});

test('preserves zero values and excludes undeclared nested or private fields', () => {
  const result = receipt();
  result.data.oldMaterial.quantity = 0;
  result.data.newMaterial.quantity = 0;
  result.data.finalQuantity = 0;
  result.data.oldMaterial.apiKey = 'PRIVATE-OLD';
  result.data.newMaterial.confirmationToken = 'PRIVATE-NEW';
  result.data.extra = { name: 'UNDECLARED' };
  const wrapper = render(result);
  expect(field(wrapper.get('[data-group="oldMaterial-0"]'), '原单台用量').get('dd').text()).toBe('0');
  expect(field(wrapper.get('[data-group="newMaterial"]'), '替换后合计单台用量').get('dd').text()).toBe('0');
  expect(wrapper.text()).not.toMatch(/PRIVATE-OLD|PRIVATE-NEW|UNDECLARED/);
  wrapper.unmount();
});

test.each([
  { success: false, message: '保存失败' },
  { executed: false },
  { executed: null },
  { requiresConfirmation: true },
  { confirmationRequired: true },
  { awaitingConfirmation: true },
  { status: 'pending_confirmation' },
  { outcomeUnknown: true },
  { outcome: 'unknown' },
  { type: 'mutation_preview', executed: false },
  { type: 'operation_recovery', executed: false },
  { operationId: '11111111-1111-4111-8111-111111111111', executed: undefined },
])('does not present an unexecuted or failed draft payload as a saved form: %j', change => {
  const wrapper = render({ ...receipt(), ...change });
  expect(wrapper.find('.ai-bom-mutation-form').exists()).toBe(false);
  wrapper.unmount();
});

test('keeps uncertain operation outcomes in the shared recovery view', () => {
  const operationId = '11111111-1111-4111-8111-111111111111';
  const wrapper = render({ ...receipt(), operationId }, { operationStates: { [operationId]: { outcome: 'unknown' } } });
  expect(wrapper.find('.ai-bom-mutation-form').exists()).toBe(false);
  expect(wrapper.text()).toContain('执行结果尚未确认');
  wrapper.unmount();
});

test('formats a saved legacy single-part receipt without adding confirmation actions', () => {
  const result = receipt();
  delete result.executed;
  const wrapper = render(result);
  expect(wrapper.find('.ai-bom-mutation-form').exists()).toBe(true);
  expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
  wrapper.unmount();
});

test.each(['operationId', 'operation_id'])('keeps legacy nested %s credentials outside the saved form', key => {
  const result = receipt();
  delete result.executed;
  result.data[key] = '11111111-1111-4111-8111-111111111111';
  const wrapper = render(result);
  expect(wrapper.find('.ai-bom-mutation-form').exists()).toBe(false);
  wrapper.unmount();
});

test.each([
  ['bom_quantity_updated', { material: { code: 'OLD', name: '标签' }, unit: '张', oldQuantity: 1, newQuantity: 0 }, 'material', '调整后单台用量', '0'],
  ['bom_material_added', { addedMaterial: { code: 'NEW', name: '标签', quantity: 3.5, unit: '张' }, finalQuantity: 3.5, actionMode: 'merged' }, 'addedMaterial', '添加后合计单台用量', '3.5'],
  ['bom_material_deleted', { removedMaterial: { code: 'OLD', name: '标签', quantity: 7, baseQuantity: 2, unit: '张' } }, 'removedMaterial', '移除BOM用量', '7'],
])('keeps %s quantities in their actual receipt units', (type, values, key, label, expected) => {
  const result = receipt();
  result.type = type;
  result.data = { bomId: 5131, version: 'V1.1', status: 'draft', approvalStatus: 'unapproved', product: result.data.product, ...values };
  const wrapper = render(result);
  expect(field(wrapper.get(`[data-group="${key}"]`), label).get('dd').text()).toBe(expected);
  wrapper.unmount();
});
