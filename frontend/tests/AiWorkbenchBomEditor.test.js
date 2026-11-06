import { computed, defineComponent, h, inject, nextTick, provide, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ElInputNumber } from 'element-plus/es/components/input-number/index';
import { ElInput } from 'element-plus/es/components/input/index';
import BomFormDialog from '@/views/baseData/components/BomFormDialog.vue';
import AiWorkbenchFormFrame from '@/components/common/AiWorkbenchFormFrame.vue';

const mocks = vi.hoisted(() => ({
  validate: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  approve: vi.fn(),
  unapprove: vi.fn(),
  list: vi.fn(),
  circular: vi.fn(),
  materials: vi.fn(),
  material: vi.fn(),
  upload: vi.fn(),
  download: vi.fn(),
  message: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));

vi.mock('@/api/bom', () => ({
  bomApi: {
    updateBom: mocks.update,
    createBom: mocks.create,
    deleteBom: mocks.remove,
    approveBom: mocks.approve,
    unapproveBom: mocks.unapprove,
    getBoms: mocks.list,
    detectCircularReference: mocks.circular,
  },
}));
vi.mock('@/api/material', () => ({
  materialApi: { getMaterials: mocks.materials, getMaterial: mocks.material },
}));
vi.mock('@/api/common', () => ({
  commonApi: { uploadFile: mocks.upload, downloadResource: mocks.download },
}));
vi.mock('@/api', () => ({ commonApi: { downloadResource: mocks.download } }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }));

const Dialog = defineComponent({
  name: 'AppDialog',
  props: ['modelValue', 'title', 'showClose', 'closeOnClickModal', 'closeOnPressEscape'],
  emits: ['update:modelValue', 'close', 'closed'],
  template:
    '<section v-if="modelValue" class="app-dialog-stub" role="dialog" :aria-label="title"><slot/><footer><slot name="footer"/></footer></section>',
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
const FormItem = {
  props: ['label'],
  template: '<div :data-form-label="label"><slot/></div>',
};
const Slot = { template: '<div><slot/></div>' };
const Button = {
  props: ['disabled', 'loading'],
  emits: ['click'],
  template:
    '<button type="button" :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>',
};
const Select = {
  props: ['modelValue', 'disabled'],
  emits: ['update:modelValue', 'change'],
  template:
    '<div class="test-select"><input :value="modelValue ?? \'\'" :disabled="disabled" @input="$emit(\'update:modelValue\', $event.target.value)" @change="$emit(\'change\', $event.target.value)"/><slot/></div>',
};
const flattenRows = (rows) => rows.flatMap((row) => [row, ...flattenRows(row.children || [])]);
const rowsKey = Symbol('workbench-bom-rows');
const eventsKey = Symbol('workbench-bom-row-events');
const Table = defineComponent({
  props: { data: { type: Array, default: () => [] }, defaultExpandAll: Boolean },
  emits: ['selection-change', 'row-dblclick'],
  setup(props, { emit, expose, slots }) {
    const rows = computed(() => flattenRows(props.data));
    const selectedIds = ref(new Set());
    provide(rowsKey, rows);
    provide(eventsKey, {
      selectedIds,
      select(row, selected) {
        const ids = new Set(selectedIds.value);
        if (selected) ids.add(String(row.id));
        else ids.delete(String(row.id));
        selectedIds.value = ids;
        emit(
          'selection-change',
          rows.value.filter((item) => ids.has(String(item.id)))
        );
      },
      doubleClick: (row) => emit('row-dblclick', row),
    });
    expose({
      clearSelection() {
        selectedIds.value = new Set();
        emit('selection-change', []);
      },
      setCurrentRow() {},
    });
    return () => h('div', { class: 'test-bom-table' }, slots.default?.());
  },
});
const Column = defineComponent({
  props: ['label', 'prop', 'type'],
  setup(props, { slots }) {
    const rows = inject(
      rowsKey,
      computed(() => [])
    );
    const events = inject(eventsKey);
    return () =>
      h(
        'div',
        { 'data-column': props.label || props.type },
        rows.value.map((row) =>
          h(
            'div',
            {
              key: row.id,
              'data-row-id': String(row.id),
              onDblclick: () => events.doubleClick(row),
            },
            props.type === 'selection'
              ? h('input', {
                  type: 'checkbox',
                  'data-select-row': String(row.id),
                  checked: events.selectedIds.value.has(String(row.id)),
                  onChange: (event) => events.select(row, event.target.checked),
                })
              : (slots.default?.({ row }) ?? String(row[props.prop] ?? ''))
          )
        )
      );
  },
});
const stubs = {
  AppDialog: Dialog,
  ElForm: Form,
  ElFormItem: FormItem,
  ElRow: Slot,
  ElCol: Slot,
  ElTable: Table,
  ElTableColumn: Column,
  ElButton: Button,
  ElDivider: Slot,
  ElText: Slot,
  ElSelect: Select,
  ElOption: true,
  ElCheckbox: true,
  ElTooltip: true,
  ElIcon: true,
  ElUpload: true,
  ElImageViewer: true,
  ElPagination: true,
};
const addedMaterial = {
  id: 9988,
  code: '3006001998',
  name: '测试新电缆',
  specs: '测试规格',
  unitId: 2,
  unitName: '米',
};
const BASE_REVISION = 'a'.repeat(64);
const NEXT_REVISION = 'b'.repeat(64);
const CONFLICT_MESSAGE = '单据已被更新，当前编辑内容仍保留，请重新读取最新明细后再保存。';
const fullBom = (overrides = {}) => {
  const details = Array.from({ length: 47 }, (_, index) => ({
    id: 101 + index,
    materialId: 1001 + index,
    materialCode: `MAT-${1001 + index}`,
    materialName: `完整明细${index + 1}`,
    materialSpecs: `规格${index + 1}`,
    quantity: index === 3 ? '0.0000' : index === 46 ? '0.2400' : 1,
    baseQuantity: index === 45 ? '0.0250' : 1,
    unitId: 2,
    unitName: '米',
    parentId: index === 1 ? 101 : index === 2 ? 102 : index === 42 ? 141 : 0,
    level: index === 2 ? 3 : index === 1 || index === 42 ? 2 : 1,
    position: `P-${index + 1}`,
    isCritical: index === 46,
    remark: `明细备注${index + 1}`,
    hasSubBom: index === 0 || index === 40 ? 1 : 0,
    refBomId: index === 0 ? 5001 : index === 40 ? 5002 : null,
  }));
  return {
    id: 5125,
    productId: 17431,
    productCode: '105224369',
    productName: '温控器',
    productSpecs: 'HRF-HD62YB2-4M YYW',
    version: 'V1.1',
    status: 1,
    approved: 0,
    approvedBy: null,
    attachment: '/uploads/existing-bom.pdf',
    remark: '原始BOM备注',
    workbenchRevision: BASE_REVISION,
    details,
    detailsTree: [
      { ...details[0], children: [{ id: 'referenced-5001', materialCode: 'EXTERNAL-SUB-BOM' }] },
    ],
    ...overrides,
  };
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
let wrapper;
const open = async (editData = fullBom(), embedded = true) => {
  wrapper = mount(BomFormDialog, {
    props: {
      modelValue: true,
      ...(embedded === null ? {} : { embedded }),
      editData,
      title: '原业务编辑BOM',
      'onUpdate:modelValue': (visible) => wrapper.setProps({ modelValue: visible }),
    },
    global: { components: { ElInputNumber, ElInput }, stubs, config: { warnHandler() {} } },
  });
  await flushPromises();
  return wrapper;
};
const button = (label) => wrapper.findAll('button').find((item) => item.text().trim() === label);
const cell = (label, id) => wrapper.get(`[data-column="${label}"] [data-row-id="${id}"]`);
const chooseMaterial = async (row, material = addedMaterial) => {
  mocks.materials.mockResolvedValueOnce({ data: [material] });
  await wrapper.vm.searchMaterialsForRow(material.code, row);
  await cell('物料编码', row.id).get('input').setValue(material.code);
  await flushPromises();
};
const expectNoWholeBomAction = () => {
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.approve).not.toHaveBeenCalled();
  expect(mocks.unapprove).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.validate.mockResolvedValue(true);
  mocks.update.mockResolvedValue({ data: { id: 5125, version: 'V1.1', draftDerived: false } });
  mocks.list.mockResolvedValue({ data: { list: [{ version: 'V1.1' }] } });
  mocks.materials.mockResolvedValue({ data: { list: [addedMaterial], total: 1 } });
  mocks.material.mockResolvedValue({ data: { unitId: 2 } });
  mocks.circular.mockResolvedValue({ data: { hasCircle: false } });
});
afterEach(() => wrapper?.unmount());

describe('AI workbench edits BOM detail rows through the complete business form', () => {
  test('renders the real inline frame with all 47 owned rows and keeps parent/sub-BOM references', async () => {
    const data = fullBom();
    const original = structuredClone(data);
    await open(data);
    expect(wrapper.getComponent(AiWorkbenchFormFrame).props('title')).toBe('编辑BOM明细');
    expect(wrapper.get('.ai-workbench-form h3').text()).toBe('编辑BOM明细');
    expect(wrapper.find('[role="dialog"], .el-dialog, .el-overlay').exists()).toBe(false);
    expect(wrapper.findAllComponents(ElInputNumber)).toHaveLength(94);
    expect(wrapper.vm.form.details).toHaveLength(47);
    expect(wrapper.vm.form.workbenchRevision).toBe(BASE_REVISION);
    expect(wrapper.findComponent(Table).props('defaultExpandAll')).toBe(true);
    expect(wrapper.vm.bomDetailsTree[0].children[0].id).toBe(102);
    expect(wrapper.vm.bomDetailsTree[0].children[0].children[0].id).toBe(103);
    expect(wrapper.vm.form.details[0]).toMatchObject({ hasSubBom: 1, refBomId: 5001 });
    expect(wrapper.vm.form.details[40]).toMatchObject({ hasSubBom: 1, refBomId: 5002 });
    expect(wrapper.text()).not.toContain('EXTERNAL-SUB-BOM');
    for (const label of ['产品', 'BOM版本', '附件', '备注']) {
      expect(wrapper.find(`[data-form-label="${label}"]`).exists()).toBe(false);
    }
    expect(button('添加明细')).toBeDefined();
    expect(button('删除选中行')).toBeDefined();
    expect(data).toEqual(original);
  });

  test('edits the last displayed row and submits every row plus preserved hidden metadata', async () => {
    const data = fullBom();
    const original = structuredClone(data);
    await open(data);
    await cell('用量', 147).get('input').setValue('0.3300');
    await cell('用量', 147).get('input').trigger('blur');
    await cell('位号', 147).get('input').setValue('AI-47');
    await cell('备注', 147).get('input').setValue('末行修改');
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).toHaveBeenCalledTimes(1);
    const [id, payload] = mocks.update.mock.calls[0];
    expect(id).toBe(5125);
    expect(payload).toMatchObject({
      productId: 17431,
      version: 'V1.1',
      attachment: '/uploads/existing-bom.pdf',
      remark: '原始BOM备注',
      workbenchRevision: BASE_REVISION,
    });
    expect(payload.details).toHaveLength(47);
    expect(payload.details.map((row) => row.id)).toEqual(data.details.map((row) => row.id));
    expect(payload.details[1]).toMatchObject({ parent_id: 101, level: 2 });
    expect(payload.details[2]).toMatchObject({ parent_id: 102, level: 3 });
    expect(payload.details[3]).toMatchObject({ id: 104, quantity: 0 });
    expect(payload.details[45]).toMatchObject({ base_quantity: 0.025 });
    expect(payload.details[46]).toMatchObject({
      id: 147,
      material_id: 1047,
      quantity: 0.33,
      base_quantity: 1,
      unit_id: 2,
      position: 'AI-47',
      is_critical: 1,
      remark: '末行修改',
    });
    expect(wrapper.emitted('success')).toEqual([[{ id: 5125, version: 'V1.1', draftDerived: 0 }]]);
    expect(data).toEqual(original);
    expect(mocks.upload).not.toHaveBeenCalled();
    expectNoWholeBomAction();
  });

  test('adds a row with the existing material picker, then saves all 48 rows', async () => {
    await open();
    await button('添加明细').trigger('click');
    const added = wrapper.vm.form.details[47];
    await cell('物料编码', added.id).get('input').trigger('dblclick');
    await flushPromises();
    const picker = wrapper.get('.app-dialog-stub');
    expect(picker.attributes('aria-label')).toBe('选择物料');
    await picker.get(`[data-row-id="${addedMaterial.id}"]`).trigger('dblclick');
    await flushPromises();
    expect(wrapper.find('.app-dialog-stub').exists()).toBe(false);
    expect(added).toMatchObject({
      materialId: addedMaterial.id,
      materialCode: addedMaterial.code,
      unitId: 2,
      quantity: 1,
      baseQuantity: 1,
    });
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update.mock.calls[0][1].details).toHaveLength(48);
    expect(mocks.update.mock.calls[0][1].details[47]).toMatchObject({
      id: added.id,
      parent_id: 0,
      material_id: addedMaterial.id,
      material_code: addedMaterial.code,
    });
    expect(mocks.circular).toHaveBeenCalledWith(17431, addedMaterial.id);
    expectNoWholeBomAction();
  });

  test('adds nested rows with stable temporary parent IDs and saves the complete hierarchy', async () => {
    await open();
    await wrapper.get('[data-select-row="101"]').setValue(true);
    await button('子件').trigger('click');
    const child = wrapper.vm.form.details[47];
    await chooseMaterial(child);
    await wrapper.get(`[data-select-row="${child.id}"]`).setValue(true);
    await button('子件').trigger('click');
    const grandchild = wrapper.vm.form.details[48];
    await chooseMaterial(grandchild, { ...addedMaterial, id: 9989, code: '3006001999' });
    await button('确定').trigger('click');
    await flushPromises();
    const payload = mocks.update.mock.calls[0][1];
    expect(payload.details).toHaveLength(49);
    expect(payload.details[47]).toMatchObject({ id: child.id, parent_id: 101, level: 2 });
    expect(payload.details[48]).toMatchObject({ id: grandchild.id, parent_id: child.id, level: 3 });
    expectNoWholeBomAction();
  });

  test('deletes selected rows and their descendants locally, preserving the remaining rows on save', async () => {
    await open();
    await wrapper.get('[data-select-row="101"]').setValue(true);
    await button('删除选中行').trigger('click');
    expect(wrapper.vm.form.details).toHaveLength(44);
    expect(wrapper.vm.form.details.some((row) => [101, 102, 103].includes(row.id))).toBe(false);
    expect(wrapper.vm.form.details.find((row) => row.id === 141)).toMatchObject({ refBomId: 5002 });
    expect(mocks.update).not.toHaveBeenCalled();
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update.mock.calls[0][1].details).toHaveLength(44);
    expect(
      mocks.update.mock.calls[0][1].details.some((row) => [101, 102, 103].includes(row.parent_id))
    ).toBe(false);
    expectNoWholeBomAction();
  });

  test('cancel after editing, adding and deleting writes nothing and reopening restores every source row', async () => {
    const data = fullBom();
    const original = structuredClone(data);
    await open(data);
    await cell('用量', 147).get('input').setValue('9.25');
    await button('添加明细').trigger('click');
    await wrapper.get('[data-select-row="101"]').setValue(true);
    await button('删除选中行').trigger('click');
    await button('取消').trigger('click');
    await flushPromises();
    expect(wrapper.find('.ai-workbench-form').exists()).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
    expectNoWholeBomAction();
    expect(data).toEqual(original);
    await wrapper.setProps({ modelValue: true });
    await flushPromises();
    expect(wrapper.vm.form.details).toHaveLength(47);
    expect(Number(cell('用量', 147).get('input').element.value)).toBe(0.24);
    expect(wrapper.vm.bomDetailsTree[0].children[0].children[0].id).toBe(103);
  });

  test('deleting every detail row never deletes the BOM and refuses an empty save', async () => {
    await open();
    for (const row of wrapper.vm.form.details) {
      await wrapper.get(`[data-select-row="${row.id}"]`).setValue(true);
    }
    await button('删除选中行').trigger('click');
    expect(wrapper.vm.form.id).toBe(5125);
    expect(wrapper.vm.form.details).toHaveLength(0);
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.message.warning).toHaveBeenCalledWith('请至少添加一条BOM明细');
    expect(wrapper.props('modelValue')).toBe(true);
    expectNoWholeBomAction();
  });

  test.each(['new', 'formerly-positive'])(
    'embedded editing rejects a %s zero quantity without writing',
    async (kind) => {
      await open();
      if (kind === 'new') {
        await button('添加明细').trigger('click');
        const row = wrapper.vm.form.details[47];
        await chooseMaterial(row);
        row.quantity = 0;
      } else {
        await cell('用量', 147).get('input').setValue('0');
      }
      await button('确定').trigger('click');
      await flushPromises();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.message.warning).toHaveBeenCalledWith('BOM明细用量必须为有效的正数');
      expectNoWholeBomAction();
    }
  );

  test('locks embedded validation and detail actions, and refuses duplicate saves or closing', async () => {
    await open();
    const validation = deferred();
    mocks.validate.mockReturnValueOnce(validation.promise);
    const saving = wrapper.vm.submitForm();
    await wrapper.vm.submitForm();
    await nextTick();
    wrapper.vm.handleClose();
    wrapper.getComponent(AiWorkbenchFormFrame).vm.$emit('update:modelValue', false);
    wrapper.vm.addDetail();
    wrapper.vm.addSubDetailForRow(wrapper.vm.form.details[0]);
    expect(wrapper.findComponent(Form).props('disabled')).toBe(true);
    for (const label of ['添加明细', '删除选中行', '子件', '取消', '确定']) {
      expect(button(label).element.disabled).toBe(true);
    }
    expect(wrapper.vm.form.details).toHaveLength(47);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    expect(mocks.validate).toHaveBeenCalledTimes(1);
    validation.resolve(false);
    await saving;
    expect(wrapper.vm.submitting).toBe(false);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test('a closed validation cannot save the next embedded record', async () => {
    await open();
    const validation = deferred();
    mocks.validate.mockReturnValueOnce(validation.promise);
    const saving = wrapper.vm.submitForm();
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, editData: fullBom({ id: 6125, productId: 18431 }) });
    validation.resolve(true);
    await saving;
    expect(wrapper.vm.form.id).toBe(6125);
    expect(wrapper.vm.form.details).toHaveLength(47);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(wrapper.emitted('success')).toBeUndefined();
  });

  test('late unit preparation after closing cannot write or change the next record', async () => {
    const data = fullBom();
    data.details[46].unitId = null;
    await open(data);
    const unit = deferred();
    mocks.material.mockReturnValueOnce(unit.promise);
    const saving = wrapper.vm.submitForm();
    await flushPromises();
    expect(mocks.material).toHaveBeenCalledExactlyOnceWith(1047);
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, editData: fullBom({ id: 6125 }) });
    unit.resolve({ data: { unitId: 99 } });
    await saving;
    expect(mocks.update).not.toHaveBeenCalled();
    expect(wrapper.vm.form.details[46].unitId).toBe(2);
    expect(wrapper.emitted('success')).toBeUndefined();
  });

  test('a failed save keeps all edits for a single retry without emitting success or closing', async () => {
    await open();
    await cell('用量', 147).get('input').setValue('0.35');
    mocks.update.mockRejectedValueOnce(new Error('测试连接中断'));
    await button('确定').trigger('click');
    await flushPromises();
    expect(wrapper.props('modelValue')).toBe(true);
    expect(wrapper.vm.form.details).toHaveLength(47);
    expect(wrapper.vm.form.details[46].quantity).toBe(0.35);
    expect(wrapper.vm.form.workbenchRevision).toBe(BASE_REVISION);
    expect(wrapper.emitted('success')).toBeUndefined();
    expect(wrapper.vm.submitting).toBe(false);
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect(mocks.update.mock.calls[1]).toEqual(mocks.update.mock.calls[0]);
    expect(mocks.update.mock.calls[1][1].workbenchRevision).toBe(BASE_REVISION);
    expect(wrapper.emitted('success')).toHaveLength(1);
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]]);
    expectNoWholeBomAction();
  });

  test('a late result from an old record cannot close or unlock the current embedded save', async () => {
    await open();
    const oldRequest = deferred(),
      currentRequest = deferred();
    mocks.update
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(currentRequest.promise);
    const oldSave = wrapper.vm.submitForm();
    await flushPromises();
    await wrapper.setProps({ editData: fullBom({ id: 6125 }) });
    const currentSave = wrapper.vm.submitForm();
    await flushPromises();
    oldRequest.resolve({ data: { id: 7125, version: 'V1.2', draftDerived: true } });
    await oldSave;
    expect(wrapper.vm.form.id).toBe(6125);
    expect(wrapper.vm.submitting).toBe(true);
    expect(wrapper.emitted('success')).toBeUndefined();
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    currentRequest.resolve({ data: { id: 6125, version: 'V1.1', draftDerived: false } });
    await currentSave;
    expect(wrapper.emitted('success')).toEqual([[{ id: 6125, version: 'V1.1', draftDerived: 0 }]]);
    expect(mocks.update).toHaveBeenCalledTimes(2);
  });

  test('editing an approved BOM uses the same update path and emits the server-derived draft ID/version', async () => {
    const data = fullBom({ approved: 1, approvedBy: 1 });
    const original = structuredClone(data);
    const persistedDetails = data.details.map((row, index) => ({ ...row, id: 2101 + index }));
    await open(data);
    mocks.update.mockResolvedValueOnce({
      data: {
        success: true,
        data: {
          id: 6125,
          version: 'V1.2',
          draftDerived: true,
          status: 1,
          details: persistedDetails,
          workbenchRevision: NEXT_REVISION,
        },
      },
    });
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
      5125,
      expect.objectContaining({ version: 'V1.1', workbenchRevision: BASE_REVISION })
    );
    const result = wrapper.emitted('success')[0][0];
    expect(result).toMatchObject({
      id: 6125,
      version: 'V1.2',
      draftDerived: 1,
      status: 1,
      workbenchRevision: NEXT_REVISION,
    });
    expect(result.details).toHaveLength(47);
    expect(result.details.map((row) => row.id)).toEqual(persistedDetails.map((row) => row.id));
    expect(data).toEqual(original);
    expectNoWholeBomAction();
  });

  test.each([0, 1])(
    'the default dialog preserves its fields, controls and update path for approved=%s',
    async (approved) => {
      await open(fullBom({ approved, approvedBy: approved ? 1 : null }), null);
      expect(wrapper.props('embedded')).toBe(false);
      expect(wrapper.findComponent(AiWorkbenchFormFrame).exists()).toBe(false);
      const dialog = wrapper.get('.app-dialog-stub');
      expect(dialog.attributes('aria-label')).toBe('原业务编辑BOM');
      for (const label of ['产品', 'BOM版本', '附件', '备注']) {
        expect(dialog.find(`[data-form-label="${label}"]`).exists()).toBe(true);
      }
      expect(button('添加')).toBeDefined();
      expect(button('删除')).toBeDefined();
      expect(wrapper.findAllComponents(ElInputNumber)).toHaveLength(94);
      expect(dialog.text()).toContain(
        approved ? '保存后生成新版本草稿，需要重新审核' : '保存后更新当前未审核草稿'
      );
      await button('确定').trigger('click');
      await flushPromises();
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith(5125, expect.any(Object));
      expect(mocks.update.mock.calls[0][1].details).toHaveLength(47);
      expect(mocks.update.mock.calls[0][1].workbenchRevision).toBe(BASE_REVISION);
      expectNoWholeBomAction();
    }
  );

  test.each([undefined, null, '', 'not-a-revision', 'g'.repeat(64), 42])(
    'embedded editing rejects unavailable or invalid revision %p and keeps the input',
    async (workbenchRevision) => {
      const data = fullBom({ workbenchRevision });
      const original = structuredClone(data);
      await open(data);
      await cell('用量', 147).get('input').setValue('0.33');
      await button('确定').trigger('click');
      await flushPromises();
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.upload).not.toHaveBeenCalled();
      expect(mocks.message.error).toHaveBeenCalledWith(
        '未能获取单据的最新版本，请重新读取后再编辑。'
      );
      expect(wrapper.props('modelValue')).toBe(true);
      expect(wrapper.vm.form.details).toHaveLength(47);
      expect(wrapper.vm.form.details[46].quantity).toBe(0.33);
      expect(wrapper.emitted('success')).toBeUndefined();
      expect(wrapper.emitted('update:modelValue')).toBeUndefined();
      expect(data).toEqual(original);
      expectNoWholeBomAction();
    }
  );

  test.each(
    ['workbenchRevision', 'workbench_revision'].flatMap((key) =>
      [null, '', 'invalid-revision'].map((value) => [key, value])
    )
  )('the default dialog cannot drop a supplied invalid %s=%p', async (key, value) => {
    const data = fullBom();
    delete data.workbenchRevision;
    data[key] = value;
    await open(data, null);
    await cell('用量', 147).get('input').setValue('0.33');
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.message.error).toHaveBeenCalledWith(
      '未能获取单据的最新版本，请重新读取后再编辑。'
    );
    expect(wrapper.props('modelValue')).toBe(true);
    expect(wrapper.vm.form.details[46].quantity).toBe(0.33);
    expect(wrapper.emitted('success')).toBeUndefined();
    expectNoWholeBomAction();
  });

  test('the default dialog keeps compatibility only when revision metadata is absent', async () => {
    const data = fullBom();
    delete data.workbenchRevision;
    await open(data, null);
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).toHaveBeenCalledTimes(1);
    expect(mocks.update.mock.calls[0][1]).not.toHaveProperty('workbenchRevision');
    expect(mocks.update.mock.calls[0][1].details).toHaveLength(47);
    expect(wrapper.emitted('success')).toHaveLength(1);
    expectNoWholeBomAction();
  });

  test('accepts a valid snake alias and submits its normalized immutable baseline', async () => {
    const data = fullBom({ workbench_revision: ` ${BASE_REVISION.toUpperCase()} ` });
    delete data.workbenchRevision;
    await open(data);
    expect(wrapper.vm.form.workbenchRevision).toBe(BASE_REVISION);
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update.mock.calls[0][1].workbenchRevision).toBe(BASE_REVISION);
    expectNoWholeBomAction();
  });

  test('an explicit invalid camel revision cannot fall back to a valid snake alias', async () => {
    await open(fullBom({ workbenchRevision: null, workbench_revision: BASE_REVISION }));
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.message.error).toHaveBeenCalledWith(
      '未能获取单据的最新版本，请重新读取后再编辑。'
    );
    expectNoWholeBomAction();
  });

  test.each([0, 1])(
    'HTTP 409 retains all draft edits and the original revision for approved=%s',
    async (approved) => {
      const data = fullBom({ approved, approvedBy: approved ? 7 : null });
      const original = structuredClone(data);
      await open(data);
      await cell('用量', 147).get('input').setValue('0.33');
      await cell('备注', 147).get('input').setValue('冲突后需要保留的修改');
      await wrapper.get('[data-select-row="101"]').setValue(true);
      await button('删除选中行').trigger('click');
      await button('添加明细').trigger('click');
      const added = wrapper.vm.form.details[44];
      await chooseMaterial(added);
      const localDetails = JSON.parse(JSON.stringify(wrapper.vm.form.details));
      mocks.update.mockRejectedValue(
        Object.assign(new Error(CONFLICT_MESSAGE), {
          response: {
            status: 409,
            data: {
              code: 'WORKBENCH_EDIT_CONFLICT',
              message: CONFLICT_MESSAGE,
              workbenchRevision: NEXT_REVISION,
            },
          },
        })
      );
      await button('确定').trigger('click');
      await flushPromises();
      expect(wrapper.props('modelValue')).toBe(true);
      expect(wrapper.vm.form.details).toEqual(localDetails);
      expect(wrapper.vm.form.workbenchRevision).toBe(BASE_REVISION);
      expect(wrapper.vm.submitting).toBe(false);
      expect(wrapper.emitted('success')).toBeUndefined();
      expect(wrapper.emitted('update:modelValue')).toBeUndefined();
      expect(mocks.message.success).not.toHaveBeenCalled();
      expect(mocks.message.error).toHaveBeenCalledWith(CONFLICT_MESSAGE);
      await button('确定').trigger('click');
      await flushPromises();
      expect(mocks.update).toHaveBeenCalledTimes(2);
      expect(mocks.update.mock.calls[1]).toEqual(mocks.update.mock.calls[0]);
      expect(mocks.update.mock.calls[1][1].workbenchRevision).toBe(BASE_REVISION);
      expect(wrapper.vm.form.details).toEqual(localDetails);
      expect(data).toEqual(original);
      expectNoWholeBomAction();
    }
  );

  test('embedded editing refuses creating a whole BOM when its ID is missing', async () => {
    await open(fullBom({ id: null }));
    await button('确定').trigger('click');
    await flushPromises();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.message.error).toHaveBeenCalledWith('请重新读取需要编辑的BOM明细。');
    expect(wrapper.props('modelValue')).toBe(true);
    expect(wrapper.vm.form.details).toHaveLength(47);
    expectNoWholeBomAction();
  });

  test.each([true, false])(
    'an archived BOM stays readable with all rows and blocks editing for embedded=%s',
    async (embedded) => {
      const data = fullBom({ status: 2, approved: 1, approvedBy: 7 });
      await open(data, embedded);
      expect(wrapper.findComponent(Form).props('disabled')).toBe(true);
      expect(wrapper.vm.form.details).toHaveLength(47);
      for (const label of [
        embedded ? '添加明细' : '添加',
        embedded ? '删除选中行' : '删除',
        '子件',
        '确定',
      ]) {
        expect(button(label).element.disabled).toBe(true);
      }
      expect(button('取消').element.disabled).toBe(false);
      const before = JSON.parse(JSON.stringify(wrapper.vm.form.details));
      await wrapper.get('[data-select-row="101"]').setValue(true);
      wrapper.vm.addDetail();
      wrapper.vm.addSubDetailForRow(wrapper.vm.form.details[0]);
      wrapper.vm.removeSelectedDetails();
      wrapper.vm.openMaterialPicker(wrapper.vm.form.details[0]);
      wrapper.vm.handleAttachmentRemove();
      await wrapper.vm.submitForm();
      expect(wrapper.vm.form.details).toEqual(before);
      expect(wrapper.vm.form.attachment).toBe(data.attachment);
      expect(wrapper.find('.app-dialog-stub[aria-label="选择物料"]').exists()).toBe(false);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.message.warning).toHaveBeenCalledWith('历史BOM不能编辑，请编辑当前版本。');
      expectNoWholeBomAction();
      await button('取消').trigger('click');
      await flushPromises();
      expect(wrapper.props('modelValue')).toBe(false);
    }
  );
});
