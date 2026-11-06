import { createPinia } from 'pinia';
import { reactive } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import PaymentApprovalField from '@/views/finance/components/PaymentApprovalField.vue';
import PaymentApprovalCenter from '@/views/finance/components/PaymentApprovalCenter.vue';
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness';

const mocks = vi.hoisted(() => ({
  getList: vi.fn(), getDetail: vi.fn(), create: vi.fn(), approve: vi.fn(), reject: vi.fn(),
  message: { success: vi.fn(), error: vi.fn() },
  user: { id: 8 }, permissions: ['*'],
}));
vi.mock('@/api/finance', () => ({ financeApi: { paymentApprovals: {
  getList: mocks.getList, getDetail: mocks.getDetail, create: mocks.create, approve: mocks.approve, reject: mocks.reject,
} } }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  get user() { return mocks.user; }, permissionsLoaded: true,
  hasPermission: permission => mocks.permissions.includes('*') || mocks.permissions.includes(permission),
}) }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }));

const context = (overrides = {}) => ({
  invoiceId: 7, invoiceIds: [7], supplierId: 9, amount: 8333, discountAmount: 0,
  currencyCode: 'USD', exchangeRate: 7.18, baseAmount: 59833.27, threshold: 50000, required: true,
  ...overrides,
});
const approval = (overrides = {}) => ({
  id: 11, approvalNo: 'PA202611060001', amount: 59833.27, threshold: 50000,
  supplierId: 9, supplierName: '供应商甲', invoiceId: 7, invoiceIds: [7],
  invoices: [{ id: 7, invoiceNumber: 'AP-7', supplierId: 9, currencyCode: 'USD' }],
  status: 'approved', createdBy: 3, createdByName: '采购甲', approvedBy: 4, approvedByName: '财务乙',
  usedAt: null, paymentId: null, remark: '原申请',
  ...overrides,
});
const report = (list = [approval()], currentContext = context(), total = list.length) => ({
  data: { list, total, page: 1, pageSize: 25, threshold: 50000, context: currentContext },
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const apPayRolePermissions = ['finance:ap:pay', 'finance:price:view', 'finance:price:update', 'finance:payments:create'];
let wrapper;
const candidateOptions = () => wrapper.findAll('option').filter(option => option.element.value !== '');
const openField = async (props = {}) => {
  wrapper = mount(PaymentApprovalField, {
    props: { active: true, invoiceId: 7, amount: 8333, currencyCode: 'USD', exchangeRate: 7.18, ...props },
    global: { plugins: [createPinia()], stubs: { ...financeStubs, PaymentApprovalCenter: true }, directives: financeDirectives },
  });
  await flushPromises();
  return wrapper;
};
const openCenter = async () => {
  wrapper = mount(PaymentApprovalCenter, {
    props: { modelValue: true },
    global: { plugins: [createPinia()], stubs: financeStubs, directives: financeDirectives },
  });
  await flushPromises();
  return wrapper;
};
const selectCenterRow = async () => {
  const table = wrapper.findComponent(financeStubs.ElTable);
  table.vm.$emit('row-click', table.props('data')[0], {}, { target: { closest: () => null } });
  await flushPromises();
};
beforeEach(() => {
  mocks.user = reactive({ id: 8 }); mocks.permissions = reactive(['*']);
  for (const method of [mocks.getList, mocks.getDetail, mocks.create, mocks.approve, mocks.reject, ...Object.values(mocks.message)]) method.mockReset();
  mocks.getList.mockResolvedValue(report());
  mocks.getDetail.mockResolvedValue({ data: approval({ status: 'pending', approvedBy: null }) });
  mocks.create.mockResolvedValue({ data: { id: 31, approvalNo: 'PA202611060031', status: 'pending' } });
  mocks.approve.mockResolvedValue({ data: { id: 11, status: 'approved' } });
  mocks.reject.mockResolvedValue({ data: { id: 11, status: 'rejected' } });
});
afterEach(() => wrapper?.unmount());

describe('付款审批候选与申请', () => {
  test('只展示发票、供应商、金额相符的已审核未消费审批', async () => {
    mocks.getList.mockResolvedValue(report([
      approval(), approval({ id: 12, invoiceId: 8, invoiceIds: [8] }),
      approval({ id: 13, amount: 59833.28 }), approval({ id: 14, usedAt: '2026-11-06', paymentId: 99 }),
      approval({ id: 15, status: 'pending' }), approval({ id: 16, approvedBy: null }),
      approval({ id: 17, supplierId: 10 }), approval({ id: 18, invoiceIds: [7, 8] }),
    ]));
    await openField();
    expect(mocks.getList).toHaveBeenCalledExactlyOnceWith({
      page: 1, pageSize: 25, status: 'approved', unused: true, invoiceId: 7, amount: 8333,
      discountAmount: 0, currencyCode: 'USD', exchangeRate: 7.18,
    });
    expect(candidateOptions().map(option => option.element.value)).toEqual(['11']);
    await wrapper.get('select').setValue('11');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([11]);
    expect(wrapper.text()).toContain('须先经独立审核');
    expect(wrapper.text()).not.toContain('加载更多');
  });

  test('申请使用服务端本位币尾差金额，系统生成单号，重复点击仍只申请一次', async () => {
    const saving = deferred(); mocks.create.mockReturnValueOnce(saving.promise);
    await openField(); await clickButton(wrapper, '申请付款审批');
    const dialog = wrapper.get('[data-dialog="申请付款审批"]');
    await fillField(dialog, '申请备注', '  美元末次付款  ');
    const submit = dialog.findAll('button').find(button => button.text() === '提交申请');
    await submit.trigger('click'); await submit.trigger('click');
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
      invoiceId: 7, invoiceIds: [7], supplierId: 9, amount: 59833.27, remark: '美元末次付款',
    });
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.reject).not.toHaveBeenCalled();
    expect(submit.element.disabled).toBe(true);
    saving.resolve({ data: { id: 31, approvalNo: 'PA202611060031', status: 'pending' } });
    await flushPromises();
    expect(wrapper.find('[data-dialog="申请付款审批"]').exists()).toBe(false);
    expect(wrapper.text()).toContain('PA202611060031');
    expect(mocks.message.success).toHaveBeenCalledWith('付款审批申请已提交，待独立审核');
  });

  test('查询失败明确显示不可用，刷新恢复后可选择审批', async () => {
    mocks.getList.mockRejectedValueOnce(new Error('审批服务暂不可用'));
    await openField();
    expect(wrapper.text()).toContain('审批服务暂不可用');
    expect(wrapper.text()).not.toContain('无需大额审批');
    expect(wrapper.find('select').exists()).toBe(false);
    await clickButton(wrapper, '刷新审批');
    expect(candidateOptions()).toHaveLength(1);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  test('金额变化立即清选择，旧规则响应不能覆盖新付款金额', async () => {
    const old = deferred(); mocks.getList.mockReturnValueOnce(old.promise);
    await openField({ modelValue: 11 });
    mocks.getList.mockResolvedValueOnce(report([], context({ amount: 100, baseAmount: 718, required: false })));
    await wrapper.setProps({ amount: 100 });
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([null]);
    old.resolve(report());
    await flushPromises();
    expect(wrapper.text()).toContain('本次付款无需大额审批');
    expect(wrapper.find('select').exists()).toBe(false);
  });

  test('候选超过第一页时加载下一页，不遗漏已审核审批', async () => {
    const first = Array.from({ length: 25 }, (_, index) => approval({ id: index + 1, approvalNo: `PA-${index + 1}` }));
    mocks.getList.mockResolvedValueOnce(report(first, context(), 27)).mockResolvedValueOnce(report([
      approval({ id: 26, approvalNo: 'PA-26' }), approval({ id: 27, approvalNo: 'PA-27' }),
    ], context(), 27));
    await openField();
    await clickButton(wrapper, '加载更多');
    expect(mocks.getList.mock.calls[1][0]).toMatchObject({ page: 2, invoiceId: 7, amount: 8333 });
    expect(candidateOptions()).toHaveLength(27);
    expect(wrapper.text()).not.toContain('加载更多');
  });

  test('已消费审批刷新后移除选择，不继续展示可付款状态', async () => {
    await openField({ modelValue: 11 });
    mocks.getList.mockResolvedValueOnce(report([], context(), 0));
    await clickButton(wrapper, '刷新审批');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([null]);
    expect(candidateOptions()).toHaveLength(0);
  });

  test('申请校验失败保留备注，未知网络结果停止重复申请并提示核对', async () => {
    mocks.create.mockRejectedValueOnce({ response: { status: 400, data: { message: '发票余额已变化' } } });
    await openField(); await clickButton(wrapper, '申请付款审批');
    const dialog = wrapper.get('[data-dialog="申请付款审批"]');
    await fillField(dialog, '申请备注', '保留说明');
    await clickButton(dialog, '提交申请');
    expect(dialog.get('[data-field="申请备注"] input, [data-field="申请备注"] textarea').element.value).toBe('保留说明');
    mocks.create.mockRejectedValueOnce(new Error('网络断开'));
    await clickButton(dialog, '提交申请');
    expect(wrapper.text()).toContain('申请结果尚未确认');
    expect(dialog.findAll('button').find(button => button.text() === '提交申请').element.disabled).toBe(true);
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['付款角色', apPayRolePermissions],
    ['创建角色', ['finance:ap:create', 'finance:price:view', 'finance:price:update']],
  ])('%s可以发起付款审批申请，提交后仍待独立审核', async (_role, permissions) => {
    mocks.permissions = reactive([...permissions]);
    await openField();
    await clickButton(wrapper, '申请付款审批');
    const dialog = wrapper.get('[data-dialog="申请付款审批"]');
    await fillField(dialog, '申请备注', '  角色权限回归  ');
    await clickButton(dialog, '提交申请');
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
      invoiceId: 7, invoiceIds: [7], supplierId: 9, amount: 59833.27, remark: '角色权限回归',
    });
    expect(wrapper.text()).toContain('PA202611060031');
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.reject).not.toHaveBeenCalled();
  });

  test('只有读取权限可以查询和选择，隐藏且拒绝申请入口', async () => {
    mocks.permissions = reactive(['finance:ap:view', 'finance:price:view']);
    await openField();
    expect(candidateOptions()).toHaveLength(1);
    expect(wrapper.findAll('button').some(button => button.text() === '申请付款审批')).toBe(false);
    expect(wrapper.text()).toContain('当前账号没有付款申请权限');
    await wrapper.get('select').setValue('11');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([11]);
    await wrapper.vm.openRequest();
    expect(wrapper.find('[data-dialog="申请付款审批"]').exists()).toBe(false);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  test('付款权限撤销后已打开的申请窗口不能提交', async () => {
    mocks.permissions = reactive([...apPayRolePermissions]);
    await openField(); await clickButton(wrapper, '申请付款审批');
    const dialog = wrapper.get('[data-dialog="申请付款审批"]');
    await fillField(dialog, '申请备注', '权限撤销前的备注');
    mocks.permissions.splice(0, mocks.permissions.length, 'finance:ap:view', 'finance:price:view');
    await flushPromises();
    await clickButton(dialog, '提交申请');
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.message.success).not.toHaveBeenCalled();
    expect(wrapper.findAll('button').some(button => button.text() === '申请付款审批')).toBe(false);
  });

  test('申请发送后切换账号关闭原窗口，迟到结果不进入新账号界面', async () => {
    const write = deferred(); mocks.create.mockReturnValueOnce(write.promise);
    await openField(); await clickButton(wrapper, '申请付款审批');
    const dialog = wrapper.get('[data-dialog="申请付款审批"]');
    await fillField(dialog, '申请备注', '原账号的申请');
    const submit = dialog.findAll('button').find(button => button.text() === '提交申请');
    await submit.trigger('click');
    mocks.user.id = 99; await flushPromises();
    expect(wrapper.find('[data-dialog="申请付款审批"]').exists()).toBe(false);
    write.resolve({ data: { id: 31, approvalNo: 'PA-OLD-USER', status: 'pending' } });
    await flushPromises();
    expect(wrapper.text()).not.toContain('PA-OLD-USER');
    expect(wrapper.text()).not.toContain('原账号的申请');
    expect(mocks.message.success).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});

describe('付款审批独立审核队列', () => {
  test('审核人查看真实范围，审核通过后刷新待审队列且不自动付款', async () => {
    mocks.getList.mockResolvedValueOnce(report([approval({ status: 'pending', approvedBy: null })], null));
    mocks.getList.mockResolvedValueOnce(report([], null));
    await openCenter(); await selectCenterRow(); await clickButton(wrapper, '审核通过');
    const dialog = wrapper.get('[data-dialog="审核付款申请"]');
    expect(dialog.text()).toContain('AP-7');
    expect(dialog.text()).toContain('供应商甲');
    await fillField(dialog, '审核备注', '  审核相符  '); await clickButton(dialog, '确认通过');
    expect(mocks.approve).toHaveBeenCalledExactlyOnceWith(11, { remark: '审核相符' });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(wrapper.emitted('changed')).toHaveLength(1);
    expect(wrapper.find('[data-dialog="审核付款申请"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('PA202611060001');
  });

  test('申请人不能审核或驳回自己的待审核申请', async () => {
    const own = approval({ status: 'pending', approvedBy: null, createdBy: 8 });
    mocks.getList.mockResolvedValueOnce(report([own], null));
    await openCenter(); await selectCenterRow();
    expect(wrapper.findAll('button').some(button => ['审核通过', '驳回申请'].includes(button.text()))).toBe(false);
    await wrapper.vm.openReview(own, 'approve');
    expect(mocks.getDetail).not.toHaveBeenCalled();
    expect(mocks.approve).not.toHaveBeenCalled();
  });

  test.each([
    ['读取角色', ['finance:ap:view', 'finance:price:view']],
    ['付款角色', apPayRolePermissions],
  ])('%s没有审核权限时隐藏并拒绝通过和驳回', async (_role, permissions) => {
    mocks.permissions = reactive([...permissions]);
    const pending = approval({ status: 'pending', approvedBy: null });
    mocks.getList.mockResolvedValueOnce(report([pending], null));
    await openCenter(); await selectCenterRow();
    await wrapper.vm.openReview(pending, 'approve'); await wrapper.vm.openReview(pending, 'reject');
    expect(mocks.getDetail).not.toHaveBeenCalled();
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.reject).not.toHaveBeenCalled();
    expect(wrapper.findAll('button').some(button => ['审核通过', '驳回申请'].includes(button.text()))).toBe(false);
  });

  test('审核前读到已处理状态时阻止重复审核', async () => {
    mocks.getList.mockResolvedValueOnce(report([approval({ status: 'pending', approvedBy: null })], null));
    mocks.getDetail.mockResolvedValueOnce({ data: approval() });
    await openCenter(); await selectCenterRow(); await clickButton(wrapper, '审核通过');
    expect(wrapper.find('[data-dialog="审核付款申请"]').exists()).toBe(false);
    expect(mocks.approve).not.toHaveBeenCalled();
    expect(mocks.message.error).toHaveBeenCalledWith(expect.stringContaining('当前申请状态或权限已变化'));
  });

  test('驳回提交期间互斥，失败保留审核备注', async () => {
    const write = deferred(); mocks.reject.mockReturnValueOnce(write.promise);
    mocks.getList.mockResolvedValueOnce(report([approval({ status: 'pending', approvedBy: null })], null));
    await openCenter(); await selectCenterRow(); await clickButton(wrapper, '驳回申请');
    const dialog = wrapper.get('[data-dialog="驳回付款申请"]');
    await fillField(dialog, '审核备注', '金额需核对');
    const submit = dialog.findAll('button').find(button => button.text() === '确认驳回');
    await submit.trigger('click'); await submit.trigger('click');
    expect(mocks.reject).toHaveBeenCalledExactlyOnceWith(11, { remark: '金额需核对' });
    write.reject(new Error('审批写入失败')); await flushPromises();
    expect(dialog.get('[data-field="审核备注"] input, [data-field="审核备注"] textarea').element.value).toBe('金额需核对');
    expect(submit.element.disabled).toBe(false);
    expect(wrapper.emitted('changed')).toBeUndefined();
  });

  test('关闭再打开的审批队列不接收上一窗口的迟到记录', async () => {
    const old = deferred(); mocks.getList.mockReturnValueOnce(old.promise).mockResolvedValueOnce(report([], null));
    await openCenter(); await wrapper.setProps({ modelValue: false }); await wrapper.setProps({ modelValue: true });
    old.resolve(report([approval()], null)); await flushPromises();
    expect(wrapper.text()).not.toContain('PA202611060001');
    expect(wrapper.vm.records).toEqual([]);
  });
});
