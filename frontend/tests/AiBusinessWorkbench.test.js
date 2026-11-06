import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, reactive } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import AiBusinessWorkbench from '@/components/common/AiBusinessWorkbench.vue';
import AiAgentResult from '@/components/common/AiAgentResult.vue';

const mocks = vi.hoisted(() => ({
  auth: null,
  bom: vi.fn(),
  boms: vi.fn(),
  materials: vi.fn(),
  requisition: vi.fn(),
  purchase: vi.fn(),
  sales: vi.fn(),
  updateBom: vi.fn(),
  updateRequisition: vi.fn(),
  updatePurchase: vi.fn(),
  updateSales: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('@/api/bom', () => ({
  bomApi: {
    getBom: mocks.bom,
    getBoms: mocks.boms,
    updateBom: mocks.updateBom,
  },
}));
vi.mock('@/api/baseData', () => ({ baseDataApi: { getMaterials: mocks.materials } }));
vi.mock('@/api/purchase', () => ({
  purchaseApi: {
    getRequisition: mocks.requisition,
    getOrder: mocks.purchase,
    updateRequisition: mocks.updateRequisition,
    updateOrder: mocks.updatePurchase,
  },
}));
vi.mock('@/api/sales', () => ({
  salesApi: { getOrderDetails: mocks.sales, updateOrder: mocks.updateSales },
}));

const BomEditor = defineComponent({
  name: 'WorkbenchTestBomEditor',
  props: { modelValue: Boolean, editData: Object, embedded: Boolean },
  emits: ['update:modelValue', 'success'],
  template:
    '<section class="inline-bom-editor"><p>完整明细 {{ editData.details.length }}</p><button class="cancel" @click="$emit(\'update:modelValue\', false)">取消</button></section>',
});
const OrderEditor = defineComponent({
  name: 'WorkbenchTestOrderEditor',
  props: ['modelValue', 'kind', 'editData', 'readonly'],
  emits: ['update:modelValue', 'success'],
  template:
    '<section class="inline-order-editor"><p>{{ kind }} {{ editData.id }}</p><button class="cancel" @click="$emit(\'update:modelValue\', false)">取消</button></section>',
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const bom = (id = 5125, count = 47, extra = {}) => ({
  id,
  workbenchRevision: 'a'.repeat(64),
  productId: 17431,
  productCode: '105224369',
  productName: '脚踏开关',
  productSpecs: 'HRF-HD62YB2-4M YYW',
  version: 'V1.1',
  status: 1,
  approvedBy: null,
  remark: '原备注',
  attachment: 'original-file.pdf',
  details: Array.from({ length: count }, (_, index) => ({
    id: 9000 + index,
    materialId: 4000 + index,
    materialCode: `PART-${index + 1}`,
    materialName: `子件 ${index + 1}`,
    quantity: index === 0 ? 4.2 : 1,
    baseQuantity: 1,
    unitId: 2,
    unitName: '个',
    parentId: null,
  })),
  ...extra,
});
const bomWorkbench = (id = 5125, extra = {}) => ({
  title: '克隆物料与 BOM 草稿',
  timestamp: '11:00',
  toolUsed: 'clone_material_and_bom',
  toolArgs: { newSpecs: 'HRF-HD62YB2-4M YYW' },
  result: {
    success: true,
    executed: true,
    type: 'material_cloned',
    data: {
      newMaterial: { id: 17431, code: '105224369', name: '脚踏开关' },
      bomId: id,
      sourceBomId: 4224,
      version: 'V1.1',
      bomCloned: true,
      status: 'draft',
      totalItems: 47,
      items: bom(id).details.slice(0, 40),
    },
  },
  ...extra,
});
const order = (id = 42, kind = 'purchase-order', extra = {}) => ({
  id,
  workbenchRevision: 'a'.repeat(64),
  status: 'draft',
  orderNo: `ORDER-${id}`,
  orderDate: '2026-11-05',
  supplierId: 8,
  customerId: 9,
  ...(kind === 'purchase-requisition'
    ? {
        requisitionNumber: `PR-${id}`,
        requestDate: '2026-11-05',
        materials: [
          { id: 7001, requisitionId: id, materialId: 21, materialCode: 'M1', quantity: 3 },
        ],
      }
    : {
        items: [
          {
            id: 7001,
            orderId: id,
            materialId: 21,
            materialCode: 'M1',
            quantity: 3,
            price: 10,
            unitPrice: 10,
            taxRate: 0.13,
          },
        ],
      }),
  ...extra,
});
const orderWorkbench = (kind = 'purchase-order', id = 42) => ({
  title: '订单查询',
  timestamp: '11:01',
  toolUsed: {
    'purchase-requisition': 'query_purchase_requisitions',
    'purchase-order': 'query_purchase_orders',
    'sales-order': 'query_sales_orders',
  }[kind],
  result: { success: true, data: order(id, kind) },
});
let wrapper;
const open = (workbench = bomWorkbench(), props = {}) => {
  wrapper = mount(AiBusinessWorkbench, {
    props: { workbench, owner: 'account-1', canOperate: true, ...props },
    global: { stubs: { BomFormDialog: BomEditor, AiWorkbenchOrderDetails: OrderEditor } },
  });
  return wrapper;
};
beforeEach(() => {
  for (const [key, value] of Object.entries(mocks)) if (key !== 'auth') value.mockReset();
  mocks.auth = reactive({
    user: { id: 1 },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['*'],
    getSessionGeneration: () => 1,
    hasPermission: (permission) =>
      mocks.auth.permissions.includes('*') || mocks.auth.permissions.includes(permission),
  });
  mocks.bom.mockImplementation(async (id) => ({ data: bom(id) }));
  mocks.boms.mockResolvedValue({
    data: {
      list: [{ id: 5125, productId: 17431, productCode: '105224369', version: 'V1.1', status: 1 }],
      total: 1,
    },
  });
  mocks.materials.mockResolvedValue({
    data: { list: [{ id: 17431, code: '105224369' }], total: 1 },
  });
  mocks.requisition.mockImplementation(async (id) => ({ data: order(id, 'purchase-requisition') }));
  mocks.purchase.mockImplementation(async (id) => ({ data: order(id) }));
  mocks.sales.mockImplementation(async (id) => ({ data: order(id, 'sales-order') }));
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
});

describe('inline AI business workbench', () => {
  test('reads the saved new BOM only on edit and supplies all 47 rows instead of the 40-row AI receipt', async () => {
    const source = bomWorkbench();
    const historical = JSON.stringify(source);
    open(source);
    expect(mocks.bom).not.toHaveBeenCalled();
    expect(wrapper.text()).not.toContain('核对结果');
    expect(wrapper.text()).not.toContain('前往 BOM');
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(mocks.bom).toHaveBeenCalledExactlyOnceWith(5125);
    const editor = wrapper.getComponent(BomEditor);
    expect(editor.props('embedded')).toBe(true);
    expect(editor.props('editData').details).toHaveLength(47);
    expect(editor.props('editData').attachment).toBe('original-file.pdf');
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    await editor.get('.cancel').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
    expect(wrapper.text()).toContain('PART-47');
    expect(JSON.stringify(source)).toBe(historical);
    expect(mocks.updateBom).not.toHaveBeenCalled();
    expect(wrapper.emitted('navigate')).toBeUndefined();
  });

  test('refreshes the returned new BOM ID after editing an approved version without changing AI history', async () => {
    const source = bomWorkbench();
    const historical = JSON.stringify(source);
    mocks.bom.mockResolvedValueOnce({ data: bom(5125, 47, { approvedBy: 1 }) });
    mocks.bom.mockResolvedValueOnce({ data: bom(5130, 48, { version: 'V1.2' }) });
    open(source);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('生成新版本待审核草稿');
    const editor = wrapper.getComponent(BomEditor);
    editor.vm.$emit('update:modelValue', false);
    editor.vm.$emit('success', bom(5130, 48, { version: 'V1.2', draftDerived: true }));
    await flushPromises();
    expect(mocks.bom.mock.calls.map((call) => call[0])).toEqual([5125, 5130]);
    expect(wrapper.text()).toContain('V1.2');
    expect(wrapper.text()).toContain('PART-48');
    expect(wrapper.text()).toContain('已保存');
    expect(JSON.stringify(source)).toBe(historical);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(mocks.bom).toHaveBeenLastCalledWith(5130);
  });

  test('holds a pending AI result while editing and displays it only after cancel', async () => {
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    const originalEditor = wrapper.getComponent(BomEditor).vm;
    await wrapper.setProps({ workbench: bomWorkbench(6000, { title: '新的查询结果' }) });
    expect(wrapper.text()).toContain('保存或取消当前编辑后显示');
    expect(wrapper.getComponent(BomEditor).vm).toBe(originalEditor);
    expect(wrapper.getComponent(BomEditor).props('editData').id).toBe(5125);
    await wrapper.getComponent(BomEditor).get('.cancel').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('新的查询结果');
    expect(mocks.bom).toHaveBeenCalledTimes(1);
  });

  test('does not apply pending results between the form close event and the successful save refresh', async () => {
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    await wrapper.setProps({ workbench: bomWorkbench(6000, { title: '待显示的新查询' }) });
    const read = deferred();
    mocks.bom.mockReturnValueOnce(read.promise);
    const editor = wrapper.getComponent(BomEditor);
    editor.vm.$emit('update:modelValue', false);
    editor.vm.$emit('success', bom(5130, 47, { version: 'V1.2' }));
    await flushPromises();
    expect(mocks.bom).toHaveBeenLastCalledWith(5130);
    expect(wrapper.text()).not.toContain('待显示的新查询');
    read.resolve({ data: bom(5130) });
    await flushPromises();
    expect(wrapper.text()).toContain('待显示的新查询');
    expect(wrapper.text()).toContain('已保存');
  });

  test('holds a cleared chat result until manual editing ends', async () => {
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    await wrapper.setProps({ workbench: null });
    expect(wrapper.findComponent(BomEditor).exists()).toBe(true);
    await wrapper.getComponent(BomEditor).get('.cancel').trigger('click');
    await flushPromises();
    expect(wrapper.find('.ai-business-workbench').exists()).toBe(false);
  });

  test('ignores a canceled load and a late success after account changes', async () => {
    const read = deferred();
    mocks.bom.mockReturnValueOnce(read.promise);
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await wrapper.get('.workbench-loading button').trigger('click');
    read.resolve({ data: bom() });
    await flushPromises();
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    const editor = wrapper.getComponent(BomEditor);
    await wrapper.setProps({ owner: 'account-2' });
    editor.vm.$emit('success', bom(5130));
    await flushPromises();
    expect(wrapper.find('.ai-business-workbench').exists()).toBe(false);
    expect(mocks.bom.mock.calls.map((call) => call[0])).toEqual([5125, 5125]);
  });

  test('rejects old reads on permission revocation and closes any editor immediately', async () => {
    const read = deferred();
    mocks.bom.mockReturnValueOnce(read.promise);
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    mocks.auth.permissions = [];
    await flushPromises();
    read.resolve({ data: bom() });
    await flushPromises();
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
    expect(wrapper.emitted('editing').at(-1)).toEqual([false]);
  });

  test('never enables business reads using incomplete legacy auth mocks', () => {
    delete mocks.auth.hasPermission;
    open();
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(mocks.bom).not.toHaveBeenCalled();
  });

  test('retains a single exact document link for viewers without edit permission', async () => {
    mocks.auth.permissions = ['basedata:boms:view'];
    open();
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(wrapper.findAll('button').filter((button) => button.text() === '查看单据')).toHaveLength(
      1
    );
    await wrapper.get('[data-testid="view-document"]').trigger('click');
    expect(wrapper.emitted('navigate')).toEqual([
      [
        {
          path: '/basedata/boms',
          query: { bomId: 5125, keyword: '105224369', autoOpen: 'true' },
        },
      ],
    ]);
    expect(mocks.bom).not.toHaveBeenCalled();
    expect(mocks.updateBom).not.toHaveBeenCalled();
  });

  test('lets editors open the exact BOM through its displayed code without adding a navigation button', async () => {
    open();
    const link = wrapper.get('[data-testid="document-code-link"]');
    expect(link.attributes('href')).toBe(
      '/basedata/boms?bomId=5125&keyword=105224369&autoOpen=true'
    );
    expect(wrapper.findAll('button').filter((button) => button.text() === '查看单据')).toHaveLength(
      0
    );
    await link.trigger('click');
    expect(wrapper.emitted('navigate')).toEqual([
      [
        {
          path: '/basedata/boms',
          query: { bomId: 5125, keyword: '105224369', autoOpen: 'true' },
        },
      ],
    ]);
    expect(mocks.bom).not.toHaveBeenCalled();
  });

  test('shows fresh readonly data and one document link when the saved order cannot be edited', async () => {
    mocks.purchase.mockResolvedValueOnce({
      data: order(42, 'purchase-order', { status: 'approved' }),
    });
    open(orderWorkbench());
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(OrderEditor).exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(wrapper.get('h3').text()).toBe('采购订单最新明细');
    await wrapper.get('[data-testid="view-document"]').trigger('click');
    expect(wrapper.emitted('navigate')).toEqual([
      [
        {
          path: '/purchase/orders',
          query: { orderId: 42, orderNo: 'ORDER-42' },
        },
      ],
    ]);
    expect(mocks.updatePurchase).not.toHaveBeenCalled();
  });

  test('keeps archived BOMs readonly and displays their real archived status', async () => {
    mocks.bom.mockResolvedValueOnce({ data: bom(5125, 47, { status: 2, approvedBy: 1 }) });
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="view-document"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('已归档');
    expect(mocks.updateBom).not.toHaveBeenCalled();
  });

  test('releases a pending read if clearing history temporarily disables operations', async () => {
    const read = deferred();
    mocks.bom.mockReturnValueOnce(read.promise);
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await wrapper.setProps({ canOperate: false });
    read.resolve({ data: bom() });
    await flushPromises();
    expect(wrapper.find('.workbench-loading').exists()).toBe(false);
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
    await wrapper.setProps({ canOperate: true });
    expect(wrapper.get('[data-testid="edit-details"]').exists()).toBe(true);
  });

  test('does not open a BOM when its version list changes the expected product code', async () => {
    const query = bomWorkbench();
    query.toolUsed = 'query_product_bom_material';
    query.result = {
      success: true,
      type: 'bom',
      data: { product: { id: 17431, code: '105224369' }, items: [] },
    };
    mocks.boms.mockResolvedValueOnce({
      data: {
        list: [
          { id: 5125, productId: 17431, productCode: 'SOURCE-OLD', version: 'V1.1', status: 1 },
        ],
        total: 1,
      },
    });
    open(query);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(mocks.bom).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('产品编码与查询目标不一致');
  });

  test('does not reload the previous BOM when a successful version save omits its new ID', async () => {
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    const editor = wrapper.getComponent(BomEditor);
    editor.vm.$emit('update:modelValue', false);
    editor.vm.$emit('success', { version: 'V1.2', draftDerived: true });
    await flushPromises();
    expect(wrapper.text()).toContain('保存已完成');
    expect(wrapper.text()).not.toContain('重新加载明细');
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(wrapper.findComponent(AiAgentResult).exists()).toBe(false);
    expect(mocks.bom).toHaveBeenCalledTimes(1);
  });

  test('retains a sales list outbound blocker when complete GET does not calculate that flag', async () => {
    const query = orderWorkbench('sales-order');
    query.result.data.hasDraftOutbound = true;
    mocks.sales.mockResolvedValueOnce({
      data: order(42, 'sales-order', { hasDraftOutbound: null }),
    });
    open(query);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(OrderEditor).exists()).toBe(false);
    expect(wrapper.text()).toContain('关联业务不允许修改明细');
    expect(mocks.updateSales).not.toHaveBeenCalled();
  });

  test.each([
    bom(7777),
    bom(5125, 40, { totalItems: 47 }),
    bom(5125, 47, { productId: 999 }),
    bom(5125, 47, { details: [{ materialId: 21, quantity: 1 }] }),
    bom(5125, 47, { workbenchRevision: undefined }),
    bom(5125, 47, { workbenchRevision: null }),
    bom(5125, 47, { workbenchRevision: 'invalid' }),
  ])('rejects missing or mismatched full BOM records before opening (%#)', async (saved) => {
    mocks.bom.mockResolvedValueOnce({ data: saved });
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
    expect(wrapper.find('[role="alert"]').exists()).toBe(true);
    expect(mocks.updateBom).not.toHaveBeenCalled();
  });

  test.each(['purchase-requisition', 'purchase-order', 'sales-order'])(
    '%s cannot open a full record without the server revision',
    async (kind) => {
      const getter =
        kind === 'purchase-requisition'
          ? mocks.requisition
          : kind === 'purchase-order'
            ? mocks.purchase
            : mocks.sales;
      getter.mockResolvedValueOnce({ data: order(42, kind, { workbenchRevision: undefined }) });
      open(orderWorkbench(kind));
      await wrapper.get('[data-testid="edit-details"]').trigger('click');
      await flushPromises();
      expect(wrapper.findComponent(OrderEditor).exists()).toBe(false);
      expect(wrapper.get('[role="alert"]').text()).toContain('最新版本');
      expect(mocks.updateRequisition).not.toHaveBeenCalled();
      expect(mocks.updatePurchase).not.toHaveBeenCalled();
      expect(mocks.updateSales).not.toHaveBeenCalled();
    }
  );

  test('resolves a product-only BOM query to real BOM IDs and never treats its material ID as a BOM ID', async () => {
    const query = bomWorkbench();
    query.toolUsed = 'query_product_bom_material';
    query.result = {
      success: true,
      type: 'bom',
      data: {
        product: { id: 17431, code: '105224369' },
        items: [{ materialCode: 'M1', quantity: 1 }],
      },
    };
    open(query);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(mocks.boms).toHaveBeenCalledExactlyOnceWith({
      productId: 17431,
      page: 1,
      pageSize: 100,
    });
    expect(mocks.bom).toHaveBeenCalledExactlyOnceWith(5125);
    expect(mocks.materials).not.toHaveBeenCalled();
  });

  test('uses exact material codes for legacy BOMs and requires selecting a version when several exist', async () => {
    const query = bomWorkbench();
    query.toolUsed = 'query_product_bom_material';
    query.result = {
      success: true,
      type: 'bom',
      data: { productCode: '105224369', items: [{ materialCode: 'M1' }] },
    };
    mocks.boms.mockResolvedValueOnce({
      data: {
        list: [
          { id: 5125, productId: 17431, version: 'V1.1', status: 1 },
          { id: 5110, productId: 17431, version: 'V1.0', status: 1 },
          { id: 5000, productId: 17431, version: '旧归档', status: 2 },
        ],
        total: 3,
      },
    });
    open(query);
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(mocks.materials).toHaveBeenCalledExactlyOnceWith({
      keyword: '105224369',
      page: 1,
      pageSize: 100,
    });
    expect(mocks.bom).not.toHaveBeenCalled();
    expect(wrapper.findAll('option')).toHaveLength(2);
    await wrapper.get('select').setValue('bom:5110');
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(mocks.bom).toHaveBeenCalledExactlyOnceWith(5110);
  });

  test('keeps a successful save visible when its reload fails without reverting to the historical receipt', async () => {
    mocks.bom.mockRejectedValueOnce(new Error('首次读取失败'));
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    mocks.bom.mockRejectedValueOnce(new Error('读取网络中断'));
    const editor = wrapper.getComponent(BomEditor);
    editor.vm.$emit('update:modelValue', false);
    editor.vm.$emit('success', bom(5130, 48, { version: 'V1.2' }));
    await flushPromises();
    expect(wrapper.text()).toContain('已保存；重新读取最新明细失败');
    expect(wrapper.text()).toContain('PART-48');
    expect(wrapper.text()).toContain('V1.2');
    expect(wrapper.findComponent(BomEditor).exists()).toBe(false);
  });

  test('shows a real saved-ID reload action when the successful response is partial', async () => {
    open();
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    mocks.bom.mockRejectedValueOnce(new Error('读取网络中断'));
    const editor = wrapper.getComponent(BomEditor);
    editor.vm.$emit('update:modelValue', false);
    editor.vm.$emit('success', { id: 5130, version: 'V1.2' });
    await flushPromises();
    expect(wrapper.text()).toContain('单据已保存，当前无法读取最新明细');
    expect(wrapper.findComponent(AiAgentResult).exists()).toBe(false);
    const reload = wrapper.findAll('button').find((button) => button.text() === '重新加载明细');
    await reload.trigger('click');
    await flushPromises();
    expect(mocks.bom).toHaveBeenLastCalledWith(5130);
    expect(wrapper.text()).toContain('PART-47');
  });

  test.each(['purchase-requisition', 'purchase-order', 'sales-order'])(
    'loads complete %s details and refreshes the same document after save',
    async (kind) => {
      open(orderWorkbench(kind));
      await wrapper.get('[data-testid="edit-details"]').trigger('click');
      await flushPromises();
      const api = {
        'purchase-requisition': mocks.requisition,
        'purchase-order': mocks.purchase,
        'sales-order': mocks.sales,
      }[kind];
      expect(api).toHaveBeenCalledExactlyOnceWith(42);
      const editor = wrapper.getComponent(OrderEditor);
      expect(editor.props('kind')).toBe(kind);
      expect(editor.props('editData').id).toBe(42);
      editor.vm.$emit('update:modelValue', false);
      editor.vm.$emit('success', { kind, id: 42, record: order(42, kind) });
      await flushPromises();
      expect(api).toHaveBeenCalledTimes(2);
      expect(wrapper.text()).toContain('已保存');
      expect(wrapper.emitted('navigate')).toBeUndefined();
    }
  );

  test('opens the exact document selected from an order query row, ignoring its material detail ID', async () => {
    const query = orderWorkbench();
    query.result.data = { list: [order(42), order(43)], total: 2 };
    open(query);
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    const buttons = wrapper.findAll('.ai-result-row-edit');
    expect(buttons).toHaveLength(2);
    await buttons[1].trigger('click');
    await flushPromises();
    expect(mocks.purchase).toHaveBeenCalledExactlyOnceWith(43);
    expect(wrapper.getComponent(OrderEditor).props('editData').items[0].id).toBe(7001);
  });

  test('allows quantity-only requisitions with update permission and requires existing price rights for orders', async () => {
    mocks.auth.permissions = ['purchase:requisitions:update', 'purchase:orders:update'];
    open(orderWorkbench('purchase-requisition'));
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(OrderEditor).exists()).toBe(true);
    await wrapper.getComponent(OrderEditor).get('.cancel').trigger('click');
    await flushPromises();
    await wrapper.setProps({ workbench: orderWorkbench('purchase-order') });
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(mocks.purchase).not.toHaveBeenCalled();
  });

  test.each([
    { id: 42, orderId: 0, orderNo: 'PO-42' },
    { id: 42, order_id: 'bad', order_no: 'PO-42' },
    { id: 7001, orderNo: 'PO-42', unitPrice: 10 },
    { id: 7001, orderNo: 'PO-42', materialName: '物料行' },
    { id: 7001, orderNo: 'PO-42', detailId: 7001 },
    { id: 42, orderId: 42, orderNo: '  ' },
  ])('does not expose an edit target for malformed or copied material identities (%#)', (data) => {
    const query = orderWorkbench();
    query.result.data = data;
    open(query);
    expect(wrapper.find('[data-testid="edit-details"]').exists()).toBe(false);
    expect(wrapper.find('.ai-result-row-edit').exists()).toBe(false);
    expect(mocks.purchase).not.toHaveBeenCalled();
  });

  test('rejects a noneditable order state and a mismatched document returned by GET', async () => {
    mocks.purchase.mockResolvedValueOnce({
      data: order(42, 'purchase-order', { status: 'approved' }),
    });
    open(orderWorkbench());
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(OrderEditor).exists()).toBe(false);
    mocks.purchase.mockResolvedValueOnce({ data: order(999) });
    await wrapper.setProps({ workbench: orderWorkbench() });
    await wrapper.get('[data-testid="edit-details"]').trigger('click');
    await flushPromises();
    expect(wrapper.findComponent(OrderEditor).exists()).toBe(false);
    expect(mocks.updatePurchase).not.toHaveBeenCalled();
  });
});
