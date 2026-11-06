import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import CostVersions from '@/views/finance/cost/CostVersionManage.vue';
import { clickButton, financeDirectives, financeStubs } from './helpers/financeFormHarness';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';

const api = vi.hoisted(() => ({
  cost: {
    getCostVersions: vi.fn(),
    generateCostVersion: vi.fn(),
    submitCostVersion: vi.fn(),
    approveCostVersion: vi.fn(),
  },
}));
vi.mock('@/api', () => ({ financeApi: api }));
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ permissionsLoaded: true, hasPermission: () => true }),
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn() },
}));

const draft = {
  id: 41,
  versionNo: 'CV-TEST',
  versionName: '合成成本草稿',
  status: 'draft',
  effectiveDate: '2026-11-06',
};
const missing = { id: 3, code: 'C-MISSING', name: '缺价子件', reason: '缺少有效单价' };
const affectedProduct = {
  id: 1,
  code: 'P-1',
  name: '受影响产品',
  reason: 'C-MISSING：缺少有效单价',
};
const incomplete = {
  complete: false,
  costGenerated: true,
  insertedCount: 3,
  materialCount: 3,
  pricedCount: 1,
  missingCount: 2,
  incompleteMaterials: [affectedProduct, missing],
  missingMaterials: [missing],
};
const complete = {
  complete: true,
  costGenerated: true,
  insertedCount: 3,
  materialCount: 3,
  pricedCount: 3,
  missingCount: 0,
  missingMaterials: [],
  message: '已生成3条标准成本明细',
};
let wrapper;
let rows;
beforeEach(() => {
  vi.resetAllMocks();
  rows = [{ ...draft }];
  api.cost.getCostVersions.mockImplementation(async () => ({
    data: { list: structuredClone(rows), total: rows.length },
  }));
  api.cost.generateCostVersion.mockResolvedValue({ data: complete });
  ElMessageBox.confirm.mockResolvedValue('confirm');
});
afterEach(() => wrapper?.unmount());
const open = async () => {
  wrapper = mount(CostVersions, {
    global: {
      plugins: [createPinia()],
      directives: financeDirectives,
      stubs: {
        ...financeStubs,
        ElButton: {
          props: ['loading', 'disabled'],
          emits: ['click'],
          template:
            '<button type="button" :disabled="loading || disabled" @click="$emit(\'click\', $event)"><slot/></button>',
        },
      },
    },
  });
  await flushPromises();
};
const select = async () => {
  const table = wrapper.findAllComponents(financeStubs.ElTable)[0];
  table.vm.$emit('row-click', table.props('data')[0]);
  await flushPromises();
};
const submitButton = () =>
  wrapper.findAll('button').find((item) => item.text().trim() === '提交审核');

test('incomplete generation warns that the draft was saved and displays missing material details', async () => {
  api.cost.generateCostVersion.mockResolvedValue({ data: incomplete });
  await open();
  await select();
  await clickButton(wrapper, '智能取价');
  expect(ElMessageBox.confirm).toHaveBeenCalledOnce();
  expect(api.cost.generateCostVersion).toHaveBeenCalledExactlyOnceWith(41);
  expect(ElMessage.success).not.toHaveBeenCalled();
  expect(ElMessage.warning).toHaveBeenCalledWith(expect.stringContaining('已保存成本草稿'));
  const detail = wrapper.get('.cost-draft-detail');
  expect(detail.text()).toContain('取价未完成');
  expect(detail.text()).toContain('C-MISSING');
  expect(detail.text()).toContain('缺价子件');
  expect(detail.text()).toContain('缺少有效单价');
  expect(detail.text()).toContain('缺价或不完整 2 项');
  expect(submitButton().element.disabled).toBe(true);
});

test('complete generation shows success, complete counts and the original submission action', async () => {
  await open();
  await select();
  await clickButton(wrapper, '智能取价');
  expect(ElMessage.success).toHaveBeenCalledWith('已生成3条标准成本明细');
  expect(ElMessage.warning).not.toHaveBeenCalled();
  expect(ElMessageBox.confirm).toHaveBeenCalledOnce();
  const detail = wrapper.get('.cost-draft-detail');
  expect(detail.text()).toContain('取价完整');
  expect(detail.text()).toContain('有效物料 3 项');
  expect(detail.text()).toContain('已取价 3 项');
  expect(detail.text()).not.toContain('C-MISSING');
  expect(submitButton().element.disabled).toBe(false);
});

test('reopening retains incomplete draft details and successful repricing clears them after refresh', async () => {
  rows = [
    {
      ...draft,
      ...incomplete,
      complete: 0,
      costGenerated: 1,
      missingMaterials: incomplete.incompleteMaterials,
    },
  ];
  await open();
  await select();
  expect(wrapper.get('.cost-draft-detail').text()).toContain('C-MISSING');
  expect(submitButton().element.disabled).toBe(true);
  await clickButton(wrapper, '刷新列表');
  expect(wrapper.get('.cost-draft-detail').text()).toContain('C-MISSING');
  rows = [{ ...draft, ...complete }];
  await clickButton(wrapper, '智能取价');
  expect(wrapper.get('.cost-draft-detail').text()).not.toContain('C-MISSING');
  expect(submitButton().element.disabled).toBe(false);
  await clickButton(wrapper, '刷新列表');
  expect(wrapper.get('.cost-draft-detail').text()).toContain('取价完整');
  expect(wrapper.get('.cost-draft-detail').text()).not.toContain('取价未完成');
});

test('batch repricing counts an incomplete saved draft as unfinished and preserves per-version feedback', async () => {
  rows = [{ ...draft }, { ...draft, id: 42, versionNo: 'CV-COMPLETE', versionName: '完整草稿' }];
  api.cost.generateCostVersion.mockImplementation(async (id) => ({
    data: id === 41 ? incomplete : complete,
  }));
  await open();
  const selections = wrapper.get('.journal-table').findAll('input[type="checkbox"]');
  await selections[0].setValue(true);
  await selections[1].setValue(true);
  await clickButton(wrapper, '批量智能取价');
  const confirm = wrapper.findAll('button').find((item) => item.text().startsWith('确认智能取价'));
  expect(confirm).toBeDefined();
  await confirm.trigger('click');
  await flushPromises();
  expect(api.cost.generateCostVersion).toHaveBeenCalledTimes(2);
  expect(wrapper.get('.batch-action-bar__summary').text()).toContain('成功 1 条，失败 1 条');
  expect(wrapper.get('.batch-action-bar__preview').text()).toContain('已保存成本草稿，取价未完成');
  expect(ElMessageBox.confirm).not.toHaveBeenCalled();
});
