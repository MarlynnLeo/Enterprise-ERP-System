import { computed, defineComponent, h, inject, provide } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ElInputNumber } from 'element-plus/es/components/input-number/index';
import { ElInput } from 'element-plus/es/components/input/index';
import BomFormDialog from '@/views/baseData/components/BomFormDialog.vue';
import BomViewDialog from '@/views/baseData/components/BomViewDialog.vue';

const mocks = vi.hoisted(() => ({
  validate: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  list: vi.fn(),
  material: vi.fn(),
  message: { warning: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

vi.mock('@/api/bom', () => ({
  bomApi: { createBom: mocks.create, updateBom: mocks.update, getBoms: mocks.list },
}));
vi.mock('@/api/material', () => ({ materialApi: { getMaterial: mocks.material } }));
vi.mock('@/api/common', () => ({ commonApi: { uploadFile: vi.fn() } }));
vi.mock('@/api', () => ({ commonApi: { downloadResource: vi.fn() } }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }));

const Dialog = defineComponent({
  props: ['modelValue'],
  template: '<section v-if="modelValue"><slot/><footer><slot name="footer"/></footer></section>',
});
const Form = defineComponent({
  props: ['model', 'disabled'],
  setup(_props, { expose, slots }) {
    expose({
      validate: (...args) => mocks.validate(...args),
      resetFields() {},
      clearValidate() {},
    });
    return () => h('form', slots.default?.());
  },
});
const Slot = { template: '<div><slot/></div>' };
const Button = {
  props: ['disabled', 'loading'],
  emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>',
};
const flattenRows = (rows) => rows.flatMap((row) => [row, ...flattenRows(row.children || [])]);
const Table = defineComponent({
  props: { data: { type: Array, default: () => [] } },
  setup(props, { slots }) {
    provide(
      'bom-quantity-test-rows',
      computed(() => flattenRows(props.data))
    );
    return () => h('div', slots.default?.());
  },
});
const Column = defineComponent({
  props: ['label', 'prop'],
  setup(props, { slots }) {
    const rows = inject(
      'bom-quantity-test-rows',
      computed(() => [])
    );
    return () =>
      h(
        'div',
        { 'data-column': props.label },
        rows.value.map((row) =>
          h(
            'div',
            { 'data-row-id': String(row.id) },
            slots.default?.({ row }) ?? String(row[props.prop] ?? '')
          )
        )
      );
  },
});
const stubs = {
  AppDialog: Dialog,
  EmptyState: true,
  ElForm: Form,
  ElFormItem: Slot,
  ElRow: Slot,
  ElCol: Slot,
  ElTabs: Slot,
  ElTabPane: Slot,
  ElTable: Table,
  ElTableColumn: Column,
  ElButton: Button,
  ElDivider: Slot,
  ElText: Slot,
  ElDescriptions: Slot,
  ElDescriptionsItem: Slot,
  ElSelect: true,
  ElOption: true,
  ElInput: false,
  ElCheckbox: true,
  ElTag: true,
  ElTooltip: true,
  ElIcon: true,
  ElUpload: true,
  ElImageViewer: true,
  ElPagination: true,
  ElTimeline: true,
  ElTimelineItem: true,
  ElCard: true,
};
const detail = (id, quantity, baseQuantity = 1) => ({
  id,
  materialId: id + 100,
  materialCode: `MAT-${id}`,
  materialName: `物料${id}`,
  quantity,
  baseQuantity,
  unitId: 1,
  unitName: '个',
  parentId: 0,
  level: 1,
});
const record = (details) => ({
  id: 5124,
  productId: 17430,
  productCode: '105224368',
  version: 'V1.1',
  details,
});
let wrapper;
const openForm = async (details) => {
  wrapper = mount(BomFormDialog, {
    props: { modelValue: true, editData: record(details) },
    global: { components: { ElInputNumber, ElInput }, stubs, config: { warnHandler() {} } },
  });
  await flushPromises();
  return wrapper;
};
const numberInput = (label, id) =>
  wrapper.find(`[data-column="${label}"] [data-row-id="${id}"]`).findComponent(ElInputNumber);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.validate.mockResolvedValue(true);
  mocks.create.mockResolvedValue({ data: { id: 5125 } });
  mocks.update.mockResolvedValue({ data: { id: 5124 } });
  mocks.list.mockResolvedValue({ data: { list: [] } });
  mocks.material.mockResolvedValue({ data: { unitId: 1 } });
});
afterEach(() => wrapper?.unmount());

describe('BOM quantities survive viewing and editing', () => {
  test('renders complete fractional amounts, bases and inherited zero without changing the source tree', () => {
    const data = record([
      detail(1, '0.2400', '0.0250'),
      detail(2, 0.33, 0.0001),
      detail(3, 0.0001, 1),
      { ...detail(4, 0, 1), children: [detail(5, '0.0001', '0.0001')] },
    ]);
    const original = structuredClone(data);
    wrapper = mount(BomViewDialog, {
      props: { modelValue: true, bomData: data },
      global: { stubs, config: { warnHandler() {} } },
    });
    for (const [id, quantity, base] of [
      [1, '0.24', '0.025'],
      [2, '0.33', '0.0001'],
      [3, '0.0001', '1'],
      [4, '0', '1'],
      [5, '0.0001', '0.0001'],
    ]) {
      expect(wrapper.find(`[data-column="用量"] [data-row-id="${id}"]`).text()).toBe(quantity);
      expect(wrapper.find(`[data-column="基数"] [data-row-id="${id}"]`).text()).toBe(base);
    }
    expect(data).toEqual(original);
  });

  test('real number controls preserve opening and blurring decimals before submitting the exact payload', async () => {
    await openForm([detail(1, '0.2400', '0.0250'), detail(2, 0.33, 0.0001), detail(3, 0.0001, 1)]);
    for (const [id, quantity, baseQuantity] of [
      [1, 0.24, 0.025],
      [2, 0.33, 0.0001],
      [3, 0.0001, 1],
    ]) {
      for (const [label, expected] of [
        ['用量', quantity],
        ['基数', baseQuantity],
      ]) {
        const control = numberInput(label, id);
        expect(Number(control.find('input').element.value)).toBe(expected);
        await control.find('input').trigger('focus');
        await control.find('input').trigger('blur');
        expect(Number(control.find('input').element.value)).toBe(expected);
      }
    }
    await wrapper.vm.submitForm();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      5124,
      expect.objectContaining({
        details: [
          expect.objectContaining({ id: 1, quantity: 0.24, base_quantity: 0.025 }),
          expect.objectContaining({ id: 2, quantity: 0.33, base_quantity: 0.0001 }),
          expect.objectContaining({ id: 3, quantity: 0.0001, base_quantity: 1 }),
        ],
      })
    );
  });

  test('keeps an existing zero row intact on open and saves it with its original identity', async () => {
    await openForm([detail(1, '0.0000', 1), detail(2, 0.24, 1)]);
    expect(Number(numberInput('用量', 1).find('input').element.value)).toBe(0);
    expect(wrapper.vm.form.details[0].quantity).toBe(0);
    await wrapper.vm.submitForm();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      5124,
      expect.objectContaining({
        details: [
          expect.objectContaining({ id: 1, material_id: 101, quantity: 0 }),
          expect.objectContaining({ quantity: 0.24 }),
        ],
      })
    );
  });

  test('replacement of an existing zero row keeps its original quantity when no new amount is provided', async () => {
    await openForm([detail(1, 0, 1)]);
    Object.assign(wrapper.vm.form.details[0], { materialId: 102, materialCode: 'MAT-2' });
    await wrapper.vm.submitForm();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      5124,
      expect.objectContaining({
        details: [expect.objectContaining({ id: 1, material_id: 102, quantity: 0 })],
      })
    );
  });

  test.each(['new', 'formerly-positive'])(
    'rejects a %s zero row before any write',
    async (kind) => {
      await openForm([detail(1, 0.24, 1)]);
      if (kind === 'new') {
        wrapper.vm.addDetail();
        Object.assign(wrapper.vm.form.details[1], {
          materialId: 102,
          materialCode: 'MAT-2',
          quantity: 0,
          unitId: 1,
        });
      } else {
        wrapper.vm.form.details[0].quantity = 0;
      }
      await wrapper.vm.submitForm();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.message.warning).toHaveBeenCalled();
    }
  );

  test.each([0, 0.24])('rejects duplicate stored row IDs for quantity %s', async (quantity) => {
    await openForm([detail(1, 0, 1), detail(2, 0.24, 1)]);
    Object.assign(wrapper.vm.form.details[1], { id: '1', quantity });
    await wrapper.vm.submitForm();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.message.warning).toHaveBeenCalledWith('BOM明细重复，请刷新后重试');
  });

  test.each([0, '', Number.NaN, -1])(
    'rejects invalid base %s without replacing it with one',
    async (baseQuantity) => {
      await openForm([detail(1, 0.24, 1)]);
      wrapper.vm.form.details[0].baseQuantity = baseQuantity;
      await wrapper.vm.submitForm();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.message.warning).toHaveBeenCalledWith('BOM基数必须为有效的正数');
      expect(wrapper.vm.form.details[0].baseQuantity).not.toBe(1);
    }
  );
});
