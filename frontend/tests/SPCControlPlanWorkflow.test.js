import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ElForm, ElFormItem } from 'element-plus/es/components/form/index';
import SPCControlChart from '@/views/quality/SPCControlChart.vue';

const mocks = vi.hoisted(() => ({ plans: vi.fn(), chart: vi.fn(), create: vi.fn(), add: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() }));
vi.mock('@/api/quality', () => ({ qualityApi: {
  getSpcPlans: mocks.plans, getSpcChart: mocks.chart, createSpcPlan: mocks.create, addSpcDataPoints: mocks.add,
} }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }));

const source = readFileSync(resolve(process.cwd(), 'src/views/quality/SPCControlChart.vue'), 'utf8');
const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
  match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true,
]));
const slot = { template: '<div><slot/><slot name="header"/><slot name="footer"/></div>' };
const global = {
  components: { ElForm, ElFormItem },
  directives: { loading() {}, permission() {} },
  stubs: { ...stubs, ElForm: false, ElFormItem: false, ElRow: slot, ElCol: slot, ElCard: slot,
    AppDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot/><slot name="footer"/></section>' },
  },
};
const deferred = () => {
  let resolveResponse, reject;
  const promise = new Promise((accept, decline) => { resolveResponse = accept; reject = decline; });
  return { promise, resolve: resolveResponse, reject };
};
const plan = id => ({ id, planName: `计划${id}`, characteristic: '直径', subgroupSize: 2, isActive: 1, dataCount: 2 });
const chart = (id, lastSubgroup = 1) => ({ data: {
  plan: plan(id),
  chart: { xbarChart: { data: [{ subgroup: lastSubgroup, value: id }], ucl: 2, lcl: -2, cl: 0 }, rChart: { data: [{ subgroup: lastSubgroup, value: 1 }], ucl: 2, cl: 1 } },
  cpk: { cpk: id, n: 2 },
} });
let wrapper;
const open = async () => {
  wrapper = mount(SPCControlChart, { global });
  await flushPromises();
  return wrapper.vm;
};
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset());
  mocks.plans.mockResolvedValue({ data: { list: [plan(1), plan(2)], total: 2, page: 1, pageSize: 20 } });
  mocks.chart.mockImplementation(async id => chart(id));
  mocks.create.mockResolvedValue({ data: { id: 3 } });
  mocks.add.mockResolvedValue({ data: { count: 2 } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { wrapper?.unmount(); wrapper = undefined; });

describe('SPC plan creation and selection', () => {
  test('new form defaults match its actual bound fields and required plan-name validation', async () => {
    const vm = await open();
    vm.handleAddPlan();
    await flushPromises();
    expect(vm.planForm).toMatchObject({ planName: '', targetValue: null, subgroupSize: 5, productName: '' });
    expect(vm.planForm).not.toHaveProperty('plan_name');
    vm.planForm.characteristic = '直径';
    await vm.handlePlanSubmit();
    await flushPromises();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
    expect(vm.planDialogVisible).toBe(true);
    expect(vm.submitting).toBe(false);
  });

  test('valid plan creation sends the camel contract and blocks duplicate validation clicks', async () => {
    const vm = await open();
    vm.handleAddPlan();
    await flushPromises();
    Object.assign(vm.planForm, { planName: '外径控制', characteristic: '外径', subgroupSize: 2, targetValue: 0, productName: '零件甲' });
    const pending = deferred();
    mocks.create.mockReturnValueOnce(pending.promise);
    const first = vm.handlePlanSubmit();
    const second = vm.handlePlanSubmit();
    await flushPromises();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ planName: '外径控制', subgroupSize: 2, targetValue: 0 }));
    pending.resolve({ data: { id: 3 } });
    await Promise.all([first, second]);
    expect(vm.planDialogVisible).toBe(false);
    expect(vm.submitting).toBe(false);
  });

  test.each(['resolve', 'reject'])('a late %s from the previous plan cannot replace the selected chart', async settle => {
    const vm = await open();
    const old = deferred();
    mocks.chart.mockReturnValueOnce(old.promise);
    const first = vm.selectPlan(plan(1));
    await vm.selectPlan(plan(2));
    await flushPromises();
    old[settle](settle === 'resolve' ? chart(1) : new Error('旧计划失败'));
    await first;
    await flushPromises();
    expect(vm.selectedPlan.id).toBe(2);
    expect(vm.cpkData.cpk).toBe(2);
    expect(vm.chartData.xbarChart.data[0].value).toBe(2);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  test('failed current chart query reports unavailable data instead of a false empty-data state', async () => {
    const vm = await open();
    mocks.chart.mockRejectedValueOnce(new Error('控制图暂时不可用'));
    await vm.selectPlan(plan(1));
    await flushPromises();
    expect(vm.chartError).toBe('控制图暂时不可用');
    expect(vm.chartData).toBeNull();
    expect(vm.cpkData).toBeNull();
    expect(wrapper.findAllComponents({ name: 'EmptyState' }).some(item => item.attributes('description') === '暂无数据，请先录入测量数据')).toBe(false);
  });

  test('the plan sidebar can load beyond the server default first page', async () => {
    mocks.plans.mockResolvedValueOnce({ data: { list: Array.from({ length: 20 }, (_, index) => plan(index + 1)), total: 21, page: 1, pageSize: 20 } })
      .mockResolvedValueOnce({ data: { list: [plan(21)], total: 21, page: 2, pageSize: 20 } });
    const vm = await open();
    expect(vm.plans).toHaveLength(20);
    await vm.loadMorePlans();
    expect(mocks.plans).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 20 }));
    expect(vm.plans.map(record => record.id)).toEqual(Array.from({ length: 21 }, (_, index) => index + 1));
    expect(vm.planTotal).toBe(21);
  });
});

describe('SPC subgroup entry', () => {
  const prepare = async () => {
    const vm = await open();
    mocks.chart.mockResolvedValueOnce(chart(1, 7));
    await vm.selectPlan(plan(1));
    await flushPromises();
    vm.showDataInput = true;
    return vm;
  };

  test('uses the last real subgroup and accepts complete samples with zero and negative measurements', async () => {
    const vm = await prepare();
    expect(vm.dataForm.subgroupNo).toBe(8);
    vm.dataForm.samples = [{ measuredValue: 0 }, { measuredValue: -0.2 }];
    await vm.handleDataSubmit();
    expect(mocks.add).toHaveBeenCalledExactlyOnceWith({ planId: 1, subgroupNo: 8, samples: [{ measuredValue: 0 }, { measuredValue: -0.2 }] });
    expect(vm.showDataInput).toBe(false);
  });

  test.each([1, 3])('refuses %s samples for a subgroup size of two before any write', async count => {
    const vm = await prepare();
    vm.dataForm.samples = Array.from({ length: count }, () => ({ measuredValue: 1 }));
    await vm.handleDataSubmit();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('2'));
    expect(vm.showDataInput).toBe(true);
  });

  test.each([null, ' ', Number.NaN, Number.POSITIVE_INFINITY])('does not silently drop an invalid measurement %s', async measuredValue => {
    const vm = await prepare();
    vm.dataForm.samples = [{ measuredValue: 1 }, { measuredValue }];
    await vm.handleDataSubmit();
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('有效数字'));
    expect(vm.submitting).toBe(false);
  });

  test('a failed point write retains all samples and the selected plan and never submits twice', async () => {
    const vm = await prepare();
    vm.dataForm.samples = [{ measuredValue: 1 }, { measuredValue: 2 }];
    const old = deferred();
    mocks.add.mockReturnValueOnce(old.promise);
    const first = vm.handleDataSubmit();
    await vm.handleDataSubmit();
    vm.selectPlan(plan(2));
    old.reject(new Error('数据保存失败'));
    await first;
    expect(mocks.add).toHaveBeenCalledTimes(1);
    expect(vm.selectedPlan.id).toBe(1);
    expect(vm.dataForm.samples).toEqual([{ measuredValue: 1 }, { measuredValue: 2 }]);
    expect(vm.showDataInput).toBe(true);
    expect(mocks.error).toHaveBeenCalledWith('数据保存失败');
  });
});
