import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
  purchase: {
    getRequisition: vi.fn(),
    getOrder: vi.fn(),
    getLatestPrice: vi.fn(),
    updateRequisition: vi.fn(),
    updateOrder: vi.fn(),
    createRequisition: vi.fn(),
    deleteRequisition: vi.fn(),
    createOrder: vi.fn(),
    deleteOrder: vi.fn(),
  },
  sales: {
    getOrderDetails: vi.fn(),
    updateOrder: vi.fn(),
    createOrder: vi.fn(),
    deleteOrder: vi.fn(),
  },
  base: { getMaterials: vi.fn() },
  messages: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock('@/api/purchase', () => ({ purchaseApi: mocks.purchase }));
vi.mock('@/api/sales', () => ({ salesApi: mocks.sales }));
vi.mock('@/api/baseData', () => ({ baseDataApi: mocks.base }));
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({ defaultVATRate: 0.13 }) }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.messages }));

import AiWorkbenchOrderDetails from '@/components/common/AiWorkbenchOrderDetails.vue';
import {
  assertCompleteWorkbenchOrder,
  buildWorkbenchOrderPayload,
  canEditWorkbenchOrder,
  createWorkbenchOrderItem,
  loadWorkbenchOrder,
  saveWorkbenchOrder,
  workbenchOrderAmounts,
  workbenchOrderItems,
  workbenchOrderPermission,
} from '@/utils/aiWorkbenchOrderDetails';

const kinds = ['purchase-requisition', 'purchase-order', 'sales-order'];
const copy = (value) => JSON.parse(JSON.stringify(value));
const fixtures = (kind) => {
  const id = kind === 'purchase-requisition' ? 401 : kind === 'purchase-order' ? 402 : 403;
  const record = {
    id,
    workbenchRevision: 'a'.repeat(64),
    status: kind === 'sales-order' ? 'pending' : 'draft',
    contractCode: '原合同-01',
    remarks: '保留原备注',
    contactPerson: '原联系人',
    contactPhone: '12345',
    createdBy: 8,
    updatedAt: '2026-10-30T10:20:30.000Z',
    headerMetadata: { source: '原单据' },
  };
  const items = [
    {
      id: 11,
      materialId: 1001,
      materialCode: 'M-01',
      materialName: '原零件一',
      specification: 'S-01',
      unit: '个',
      unitId: 2,
      quantity: 2,
      price: 10.005,
      unitPrice: 10.005,
      taxRate: 0.13,
      priceSource: 'supplier_metal_range',
      metalSymbol: 'CU',
      metalPrice: 74000,
      metalPriceMin: 72000,
      metalPriceMax: 75000,
      metalPriceBandLabel: '72000–75000',
      metalPriceSchemeId: 55,
      metalPriceItemId: 66,
      rowMetadata: { keep: true },
    },
    {
      id: 12,
      materialId: 1002,
      materialCode: 'M-02',
      materialName: '原零件二',
      unit: '个',
      unitId: 2,
      quantity: 1,
      price: 2,
      unitPrice: 2,
      taxRate: 0.13,
    },
  ];
  if (kind === 'purchase-requisition') {
    Object.assign(record, {
      requisitionNumber: 'PR-20261030-01',
      requestDate: '2026-10-30',
      requester: '原申请人',
      realName: '原真实姓名',
    });
    record.materials = items.map(({ price, unitPrice, taxRate, ...row }) => ({
      ...row,
      requisitionId: id,
    }));
  } else {
    Object.assign(record, {
      orderNo: kind === 'purchase-order' ? 'PO-20261030-01' : 'SO-20261030-01',
      orderDate: '2026-10-30',
      expectedDeliveryDate: '2026-11-20',
      deliveryDate: '2026-11-20',
      taxRate: 0.13,
      subtotal: 22.01,
      taxAmount: 2.86,
      totalAmount: 24.87,
      ...(kind === 'purchase-order'
        ? {
            supplierId: 9,
            requisitionId: 71,
            requisitionNumber: 'PR-71',
            metalPrice: 74000,
            metalPriceSchemeId: 55,
          }
        : { customerId: 7, paymentTerms: '原账期', isLocked: false, hasDraftOutbound: false }),
    });
    record.items = items.map((row) => ({ ...row, orderId: id }));
  }
  return record;
};
const methods = (kind) =>
  kind === 'purchase-requisition'
    ? { get: mocks.purchase.getRequisition, put: mocks.purchase.updateRequisition }
    : kind === 'purchase-order'
      ? { get: mocks.purchase.getOrder, put: mocks.purchase.updateOrder }
      : { get: mocks.sales.getOrderDetails, put: mocks.sales.updateOrder };
const material = {
  id: 1003,
  code: 'M-03',
  name: '新零件三',
  specs: 'S-03',
  unitName: '米',
  unitId: 3,
  price: 7,
  costPrice: 6,
  taxRate: 13,
};

const ButtonStub = defineComponent({
  name: 'ElButton',
  props: { disabled: Boolean, loading: Boolean },
  emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>',
});
const AutocompleteStub = defineComponent({
  name: 'ElAutocomplete',
  props: { modelValue: String, disabled: Boolean, fetchSuggestions: Function },
  emits: ['update:modelValue', 'select'],
  template:
    '<input :value="modelValue" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" />',
});
const wrappers = [];
const mountEditor = (kind, editData = fixtures(kind), extra = {}) => {
  const wrapper = mount(AiWorkbenchOrderDetails, {
    props: { kind, editData, modelValue: true, ...extra },
    global: { stubs: { ElButton: ButtonStub, ElAutocomplete: AutocompleteStub } },
  });
  wrappers.push(wrapper);
  return wrapper;
};
const writes = () => [
  ...mocks.purchase.updateRequisition.mock.calls,
  ...mocks.purchase.updateOrder.mock.calls,
  ...mocks.sales.updateOrder.mock.calls,
];

beforeEach(() => {
  Object.values(mocks.purchase).forEach((mock) => mock.mockReset());
  Object.values(mocks.sales).forEach((mock) => mock.mockReset());
  mocks.base.getMaterials.mockReset().mockResolvedValue({ data: [material] });
  mocks.purchase.getLatestPrice.mockResolvedValue({ data: { price: 6, source: 'material_cost' } });
  kinds.forEach((kind) => {
    methods(kind).get.mockResolvedValue({ data: fixtures(kind) });
    methods(kind).put.mockImplementation(async (id, data) => {
      const record = copy(data);
      const key = kind === 'purchase-requisition' ? 'materials' : 'items';
      record[key] = record[key].map((row, index) => ({ ...row, id: row.id ?? 900 + index }));
      return {
        data: { ...record, id, status: kind === 'purchase-requisition' ? 'draft' : record.status },
      };
    });
  });
});
afterEach(() => wrappers.splice(0).forEach((wrapper) => wrapper.unmount()));

test.each(kinds)(
  '%s loads the complete record with the correct detail API and update permission',
  async (kind) => {
    const record = fixtures(kind);
    const key = kind === 'purchase-requisition' ? 'materials' : 'items';
    record[key] = Array.from({ length: 17 }, (_, index) => ({
      ...record[key][0],
      id: 100 + index,
    }));
    methods(kind).get.mockResolvedValue({ data: record });
    const loaded = await loadWorkbenchOrder(kind, record.id);
    expect(methods(kind).get).toHaveBeenCalledExactlyOnceWith(record.id);
    expect(workbenchOrderItems(kind, loaded)).toHaveLength(17);
    expect(workbenchOrderPermission(kind)).toBe(
      kind === 'purchase-requisition'
        ? 'purchase:requisitions:update'
        : kind === 'purchase-order'
          ? 'purchase:orders:update'
          : 'sales:orders:update'
    );
    expect(writes()).toHaveLength(0);
  }
);

test.each(kinds)(
  '%s saves added/removed lines while preserving the original header, row IDs and metadata',
  async (kind) => {
    const record = fixtures(kind);
    const original = copy(record);
    const first = workbenchOrderItems(kind, record)[0];
    first.quantity = 3;
    const added = {
      ...createWorkbenchOrderItem(kind),
      materialId: 1003,
      materialCode: 'M-03',
      materialName: '新零件三',
      quantity: 1,
      price: 6,
      unitPrice: 6,
      unit: '米',
      unitId: 3,
    };
    await saveWorkbenchOrder(kind, record, [first, added]);
    const [id, payload] = methods(kind).put.mock.calls[0];
    const items = payload[kind === 'purchase-requisition' ? 'materials' : 'items'];
    expect(id).toBe(record.id);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 11,
      materialId: 1001,
      quantity: 3,
      metalPriceSchemeId: 55,
      metalPriceItemId: 66,
      rowMetadata: { keep: true },
    });
    expect(items[1]).toMatchObject({ materialId: 1003, quantity: 1, unitId: 3 });
    expect(items[1]).not.toHaveProperty('id');
    expect(items.map((item) => item.id)).not.toContain(12);
    expect(payload).toMatchObject({
      workbenchRevision: original.workbenchRevision,
      contractCode: '原合同-01',
      remarks: '保留原备注',
      createdBy: 8,
      headerMetadata: { source: '原单据' },
    });
    if (kind === 'purchase-requisition')
      expect(payload).toMatchObject({
        requestDate: '2026-10-30',
        requester: '原申请人',
        realName: '原真实姓名',
      });
    else expect(payload.orderDate).toBe('2026-10-30');
    if (kind === 'purchase-order')
      expect(payload).toMatchObject({
        supplierId: 9,
        requisitionId: 71,
        metalPrice: 74000,
        metalPriceSchemeId: 55,
      });
    if (kind === 'sales-order')
      expect(payload).toMatchObject({ customerId: 7, status: 'pending', paymentTerms: '原账期' });
    expect(payload).not.toHaveProperty('should_generate_plans');
    expect(record).toEqual(original);
    expect(writes()).toHaveLength(1);
  }
);

test('half-cent line amounts and tax are rounded like the server and totals sum cents', () => {
  const amounts = workbenchOrderAmounts('purchase-order', [
    { quantity: 1, price: 1.005, taxRate: 0 },
    { quantity: 3, price: 0.335, taxRate: 13 },
  ]);
  expect(amounts.lines.map((row) => [row.amount, row.taxAmount])).toEqual([
    [1.01, 0],
    [1.01, 0.13],
  ]);
  expect(amounts).toMatchObject({ subtotal: 2.02, taxAmount: 0.13, totalAmount: 2.15 });
});

test('money calculation loads without BigInt and keeps decimal rounding and exact limits', async () => {
  vi.stubGlobal('BigInt', undefined);
  vi.resetModules();
  try {
    const { workbenchOrderAmounts: calculate } = await import('@/utils/aiWorkbenchOrderDetails');
    expect(globalThis.BigInt).toBeUndefined();
    const amounts = calculate('purchase-order', [
      { quantity: 1, price: 1.005, taxRate: 0 },
      { quantity: 3, price: 0.335, taxRate: 13 },
      { quantity: 1, price: 0.05, taxRate: 10 },
      { quantity: 1e308, price: 1e-308, taxRate: 0 },
      { quantity: 1, price: 5e-3, taxRate: 0 },
      { quantity: 1, price: 4.999e-3, taxRate: 0 },
      { quantity: Number.MIN_VALUE, price: Number.MAX_VALUE, taxRate: 0 },
      { quantity: 1e308, price: 0, taxRate: 0 },
    ]);
    expect(amounts.lines.map((row) => [row.amount, row.taxAmount])).toEqual([
      [1.01, 0],
      [1.01, 0.13],
      [0.05, 0.01],
      [1, 0],
      [0.01, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect(amounts).toMatchObject({ subtotal: 3.08, taxAmount: 0.14, totalAmount: 3.22 });
    expect(
      calculate('purchase-order', [
        { quantity: 1, price: 9999999999999.98, taxRate: 0 },
        { quantity: 1, price: 0.01, taxRate: 0 },
      ]).totalAmount
    ).toBe(9999999999999.99);
    for (const rows of [
      [{ quantity: 1, price: 1e13, taxRate: 0 }],
      [
        { quantity: 1, price: 9999999999999.98, taxRate: 0 },
        { quantity: 1, price: 0.02, taxRate: 0 },
      ],
      Array.from({ length: 20 }, () => ({ quantity: 1, price: 9999999999999.99, taxRate: 1 })),
    ]) {
      expect(calculate('purchase-order', rows)).toMatchObject({
        subtotal: null,
        taxAmount: null,
        totalAmount: null,
      });
    }
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

test.each([
  ['purchase-requisition', 'draft', true],
  ['purchase-requisition', 'approved', true],
  ['purchase-requisition', 'completed', false],
  ['purchase-order', 'draft', true],
  ['purchase-order', 'approved', false],
  ['sales-order', 'in_production', true],
  ['sales-order', 'partial_shipped', false],
])('%s status %s keeps its existing edit rule', (kind, status, allowed) => {
  expect(canEditWorkbenchOrder(kind, { ...fixtures(kind), status })).toBe(allowed);
});

test.each([
  ['purchase-requisition', { isFullyOrdered: true }],
  ['purchase-requisition', { isPartiallyOrdered: '1' }],
  ['sales-order', { isLocked: '1' }],
  ['sales-order', { hasDraftOutbound: true }],
])('%s cannot save a linked or locked document', async (kind, patch) => {
  const record = { ...fixtures(kind), ...patch };
  expect(canEditWorkbenchOrder(kind, record)).toBe(false);
  await expect(saveWorkbenchOrder(kind, record, workbenchOrderItems(kind, record))).rejects.toThrow(
    '不可编辑'
  );
  expect(writes()).toHaveLength(0);
});

test.each([
  [
    'missing target',
    (record) => {
      delete record.id;
    },
  ],
  [
    'missing order date',
    (record) => {
      delete record.orderDate;
    },
  ],
  [
    'missing customer',
    (record) => {
      delete record.customerId;
    },
  ],
  [
    'missing document number',
    (record) => {
      delete record.orderNo;
    },
  ],
  [
    'truncated details',
    (record) => {
      record.totalItems = 9;
    },
  ],
  [
    'missing original line id',
    (record) => {
      delete record.items[0].id;
    },
  ],
  [
    'wrong parent',
    (record) => {
      record.items[0].orderId = 999;
    },
  ],
])('incomplete %s is rejected before any write', async (_name, mutate) => {
  const record = fixtures('sales-order');
  mutate(record);
  await expect(
    saveWorkbenchOrder('sales-order', record, workbenchOrderItems('sales-order', record))
  ).rejects.toThrow();
  expect(writes()).toHaveLength(0);
});

test('a wrong target returned by a detail API is rejected', async () => {
  mocks.sales.getOrderDetails.mockResolvedValue({ data: fixtures('sales-order') });
  await expect(loadWorkbenchOrder('sales-order', 999)).rejects.toThrow('目标已改变');
  expect(writes()).toHaveLength(0);
});

test.each(kinds)(
  '%s rejects a missing revision before loading or saving unprotected rows',
  async (kind) => {
    const record = fixtures(kind);
    delete record.workbenchRevision;
    methods(kind).get.mockResolvedValue({ data: record });
    await expect(loadWorkbenchOrder(kind, record.id)).rejects.toMatchObject({
      code: 'WORKBENCH_REVISION_UNAVAILABLE',
    });
    await expect(
      saveWorkbenchOrder(kind, record, workbenchOrderItems(kind, record))
    ).rejects.toMatchObject({
      code: 'WORKBENCH_REVISION_UNAVAILABLE',
    });
    const wrapper = mountEditor(kind, record);
    expect(wrapper.get('[data-testid="save"]').element.disabled).toBe(true);
    expect(wrapper.get('[role="alert"]').text()).toContain('最新版本');
    expect(writes()).toHaveLength(0);
  }
);

test.each(kinds)(
  '%s submits the original snake revision using only its canonical alias',
  async (kind) => {
    const record = fixtures(kind);
    delete record.workbenchRevision;
    record.workbench_revision = ` ${'B'.repeat(64)} `;
    await saveWorkbenchOrder(kind, record, workbenchOrderItems(kind, record));
    const payload = methods(kind).put.mock.calls[0][1];
    expect(payload.workbenchRevision).toBe('b'.repeat(64));
    expect(payload).not.toHaveProperty('workbench_revision');
    expect(record.workbench_revision).toBe(` ${'B'.repeat(64)} `);
  }
);

test.each([
  ['purchase-order', 'price', 0],
  ['purchase-order', 'price', -1],
  ['purchase-order', 'price', ''],
  ['sales-order', 'unitPrice', -1],
  ['sales-order', 'unitPrice', null],
  ['sales-order', 'quantity', 1.5],
  ['purchase-requisition', 'quantity', 0],
  ['purchase-requisition', 'quantity', Infinity],
])('%s rejects invalid %s=%s before a write', async (kind, field, value) => {
  const record = fixtures(kind);
  const rows = workbenchOrderItems(kind, record);
  rows[0][field] = value;
  await expect(saveWorkbenchOrder(kind, record, rows)).rejects.toThrow();
  expect(writes()).toHaveLength(0);
});

test('sales permits an explicit zero price and purchase requisitions permit fractional quantities', () => {
  const sale = fixtures('sales-order');
  const salesRows = workbenchOrderItems('sales-order', sale);
  salesRows[0].unitPrice = 0;
  expect(buildWorkbenchOrderPayload('sales-order', sale, salesRows).items[0].amount).toBe(0);
  const requisition = fixtures('purchase-requisition');
  const materials = workbenchOrderItems('purchase-requisition', requisition);
  materials[0].quantity = 0.24;
  expect(
    buildWorkbenchOrderPayload('purchase-requisition', requisition, materials).materials[0].quantity
  ).toBe(0.24);
});

test('masked price stays unknown even if a legacy price alias is present', async () => {
  const record = fixtures('sales-order');
  Object.assign(record.items[0], { unitPrice: null, unit_price: 10.005 });
  const rows = workbenchOrderItems('sales-order', record);
  expect(rows[0].unitPrice).toBeNull();
  await expect(saveWorkbenchOrder('sales-order', record, rows)).rejects.toThrow('销售单价');
  expect(writes()).toHaveLength(0);
});

test.each(['forged', 'duplicate'])(
  'changed %s original detail identity is rejected',
  async (mode) => {
    const record = fixtures('purchase-order');
    const rows = workbenchOrderItems('purchase-order', record);
    rows[1].id = mode === 'forged' ? 9999 : rows[0].id;
    await expect(saveWorkbenchOrder('purchase-order', record, rows)).rejects.toThrow('身份已改变');
    expect(writes()).toHaveLength(0);
  }
);

test('legacy aliases are synchronized while original metadata and dates remain intact', () => {
  const record = fixtures('purchase-order');
  Object.assign(record.items[0], {
    unit_price: 10.005,
    tax_rate: 0.13,
    total_price: 20.01,
    material_id: 1001,
  });
  const rows = workbenchOrderItems('purchase-order', record);
  Object.assign(rows[0], { materialId: 1003, price: 1.005, quantity: 1 });
  const item = buildWorkbenchOrderPayload('purchase-order', record, rows).items[0];
  expect(item).toMatchObject({
    id: 11,
    materialId: 1003,
    material_id: 1003,
    unitPrice: 1.005,
    unit_price: 1.005,
    taxRate: 0.13,
    tax_rate: 0.13,
    totalPrice: 1.01,
    total_price: 1.01,
    metalPriceSchemeId: 55,
  });
});

test('an empty replacement array or overflowing amount is not sent', async () => {
  const record = fixtures('purchase-order');
  await expect(saveWorkbenchOrder('purchase-order', record, [])).rejects.toThrow('至少保留');
  const rows = workbenchOrderItems('purchase-order', record);
  rows[0].quantity = 1e308;
  await expect(saveWorkbenchOrder('purchase-order', record, rows)).rejects.toThrow('金额无效');
  expect(writes()).toHaveLength(0);
});

test.each(kinds)(
  '%s component adds/removes a selected row and saves only details through PUT',
  async (kind) => {
    const record = fixtures(kind);
    const original = copy(record);
    const wrapper = mountEditor(kind, record);
    await wrapper.get('[data-testid="quantity-0"]').setValue('3');
    await wrapper.get('[data-testid="select-1"]').setValue(true);
    await wrapper.get('[data-testid="remove-selected"]').trigger('click');
    await wrapper.get('[data-testid="add-line"]').trigger('click');
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    const autocomplete = wrapper.findAllComponents(AutocompleteStub)[1];
    const callback = vi.fn();
    await autocomplete.props('fetchSuggestions')('M-03', callback);
    expect(callback.mock.calls[0][0][0]).toMatchObject({
      id: 1003,
      value: 'M-03 · 新零件三 · S-03',
    });
    autocomplete.vm.$emit('select', material);
    await flushPromises();
    await wrapper.get('[data-testid="quantity-1"]').setValue('1');
    await wrapper.get('[data-testid="save"]').trigger('click');
    await flushPromises();
    expect(writes()).toHaveLength(1);
    const payload = methods(kind).put.mock.calls[0][1];
    const items = payload[kind === 'purchase-requisition' ? 'materials' : 'items'];
    expect(items[0]).toMatchObject({ id: 11, quantity: 3, metalPriceSchemeId: 55 });
    expect(items[1]).toMatchObject({
      materialId: 1003,
      materialCode: 'M-03',
      unit: '米',
      unitId: 3,
      quantity: 1,
    });
    expect(payload[kind === 'purchase-requisition' ? 'requestDate' : 'orderDate']).toBe(
      '2026-10-30'
    );
    expect(payload).not.toHaveProperty('should_generate_plans');
    expect(wrapper.emitted('success')[0][0]).toMatchObject({
      kind,
      id: record.id,
      record: { id: record.id },
    });
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(record).toEqual(original);
    [...Object.entries(mocks.purchase), ...Object.entries(mocks.sales)]
      .filter(([name]) => name.startsWith('create') || name.startsWith('delete'))
      .forEach(([, method]) => expect(method).not.toHaveBeenCalled());
  }
);

test.each(kinds)(
  '%s readonly permission disables changes and writes, while cancel discards edits',
  async (kind) => {
    const record = fixtures(kind);
    const wrapper = mountEditor(kind, record, { readonly: true });
    for (const action of ['add-line', 'remove-selected', 'save'])
      expect(wrapper.get(`[data-testid="${action}"]`).element.disabled).toBe(true);
    expect(wrapper.get('[data-testid="quantity-0"]').element.disabled).toBe(true);
    await wrapper.get('[data-testid="save"]').trigger('click');
    await wrapper.get('[data-testid="cancel"]').trigger('click');
    expect(writes()).toHaveLength(0);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expect(wrapper.emitted('success')).toBeUndefined();
    await expect(
      saveWorkbenchOrder(kind, record, workbenchOrderItems(kind, record), { readonly: true })
    ).rejects.toThrow('不可编辑');
  }
);

test('cancelled editable changes never mutate the source record or call an update', async () => {
  const record = fixtures('sales-order');
  const original = copy(record);
  const wrapper = mountEditor('sales-order', record);
  await wrapper.get('[data-testid="quantity-0"]').setValue('7');
  await wrapper.get('[data-testid="cancel"]').trigger('click');
  await wrapper.get('[data-testid="save"]').trigger('click');
  expect(record).toEqual(original);
  expect(writes()).toHaveLength(0);
});

test('changing the selected document identity cannot write the old rows to a new target', async () => {
  const record = fixtures('sales-order');
  const wrapper = mountEditor('sales-order', record);
  record.id = 999;
  await wrapper.get('[data-testid="save"]').trigger('click');
  await flushPromises();
  expect(writes()).toHaveLength(0);
  expect(wrapper.get('[role="alert"]').text()).toContain('目标已改变');
});

test('a refreshed lock prevents saving an already opened sales editor', async () => {
  const wrapper = mountEditor('sales-order');
  await wrapper.setProps({ editData: { ...fixtures('sales-order'), isLocked: true } });
  expect(wrapper.get('[data-testid="save"]').element.disabled).toBe(true);
  await wrapper.get('[data-testid="save"]').trigger('click');
  expect(writes()).toHaveLength(0);
});

test('manual purchase price is not overwritten by a late suggested-price request', async () => {
  let finishPrice;
  mocks.purchase.getLatestPrice.mockReturnValue(
    new Promise((resolve) => {
      finishPrice = resolve;
    })
  );
  const wrapper = mountEditor('purchase-order');
  await wrapper.get('[data-testid="add-line"]').trigger('click');
  wrapper.findAllComponents(AutocompleteStub)[2].vm.$emit('select', material);
  await flushPromises();
  await wrapper.get('[data-testid="price-2"]').setValue('9.99');
  finishPrice({ data: { price: 6, source: 'supplier_history' } });
  await flushPromises();
  expect(wrapper.get('[data-testid="price-2"]').element.value).toBe('9.99');
  expect(writes()).toHaveLength(0);
});

test('a committed save followed by a failed read reports the saved target and never repeats the write', async () => {
  mocks.sales.updateOrder.mockResolvedValue({ data: { id: 403 } });
  mocks.sales.getOrderDetails.mockRejectedValue(new Error('读取失败'));
  const wrapper = mountEditor('sales-order');
  await wrapper.get('[data-testid="save"]').trigger('click');
  await flushPromises();
  expect(mocks.sales.updateOrder).toHaveBeenCalledTimes(1);
  expect(wrapper.emitted('success')).toEqual([[{ kind: 'sales-order', id: 403 }]]);
  expect(mocks.messages.warning).toHaveBeenCalledWith('明细已保存，重新读取失败，请刷新查看');
});

test('a business rejection retains the editor without emitting success', async () => {
  mocks.purchase.updateOrder.mockResolvedValue({ success: false, message: '已有到货单，不能编辑' });
  const wrapper = mountEditor('purchase-order');
  await wrapper.get('[data-testid="save"]').trigger('click');
  await flushPromises();
  expect(wrapper.emitted('success')).toBeUndefined();
  expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  expect(wrapper.get('[role="alert"]').text()).toContain('已有到货单');
  expect(writes()).toHaveLength(1);
});

test.each(kinds)(
  '%s retains modified, added and deleted lines after a 409 without refreshing its original revision',
  async (kind) => {
    const record = fixtures(kind);
    const original = copy(record);
    const message = '单据已被更新，当前编辑内容仍保留，请重新读取最新明细后再保存。';
    methods(kind).put.mockRejectedValue({
      message: 'Request failed with status code 409',
      response: { status: 409, data: { success: false, code: 'WORKBENCH_EDIT_CONFLICT', message } },
    });
    const wrapper = mountEditor(kind, record);
    await wrapper.get('[data-testid="quantity-0"]').setValue('7');
    await wrapper.get('[data-testid="select-1"]').setValue(true);
    await wrapper.get('[data-testid="remove-selected"]').trigger('click');
    await wrapper.get('[data-testid="add-line"]').trigger('click');
    wrapper.findAllComponents(AutocompleteStub)[1].vm.$emit('select', material);
    await flushPromises();
    await wrapper.get('[data-testid="quantity-1"]').setValue('1');
    await wrapper.get('[data-testid="save"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain(message);
    expect(wrapper.get('[data-testid="quantity-0"]').element.value).toBe('7');
    expect(wrapper.get('[data-testid="quantity-1"]').element.value).toBe('1');
    expect(wrapper.get('[data-testid="material-1"]').element.value).toContain('M-03');
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.get('[data-testid="save"]').element.disabled).toBe(false);
    expect(wrapper.emitted('success')).toBeUndefined();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(methods(kind).get).not.toHaveBeenCalled();
    expect(methods(kind).put).toHaveBeenCalledTimes(1);
    expect(methods(kind).put.mock.calls[0][1].workbenchRevision).toBe(original.workbenchRevision);
    const sent =
      methods(kind).put.mock.calls[0][1][kind === 'purchase-requisition' ? 'materials' : 'items'];
    expect(sent.map((row) => row.id)).not.toContain(12);
    expect(record).toEqual(original);
  }
);

test('full-record validation does not silently turn a malformed row list into an empty draft', () => {
  const record = fixtures('purchase-requisition');
  record.materials.push(null);
  expect(() => assertCompleteWorkbenchOrder('purchase-requisition', record)).toThrow(
    '明细身份不完整'
  );
});
