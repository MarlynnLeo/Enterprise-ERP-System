import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineComponent, h } from 'vue';
import { createPinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import Boms from '@/views/baseData/Boms.vue';
import Materials from '@/views/baseData/Materials.vue';
import Customers from '@/views/baseData/Customers.vue';
import Suppliers from '@/views/baseData/Suppliers.vue';
import Locations from '@/views/baseData/Locations.vue';
import Units from '@/views/baseData/Units.vue';
import AppDialog from '@/components/ui/AppDialog.vue';
import BusinessTable from '@/components/common/BusinessTable.vue';

const mocks = vi.hoisted(() => {
  const api = () => ({
    list: vi.fn(),
    detail: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    stats: vi.fn(),
    records: [],
  });
  return {
    bom: api(),
    material: api(),
    customer: api(),
    supplier: api(),
    location: api(),
    unit: api(),
    allowed: true,
    confirm: vi.fn(),
    error: vi.fn(),
  };
});
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ permissionsLoaded: true, hasPermission: () => mocks.allowed }),
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), error: mocks.error, warning: vi.fn() },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: mocks.confirm },
}));
vi.mock('@/api', () => ({
  bomApi: {
    getBoms: mocks.bom.list,
    getBom: mocks.bom.detail,
    getBomStats: async () => ({ data: {} }),
    approveBom: (id) => mocks.bom.update(id, 1),
    unapproveBom: (id) => mocks.bom.update(id, 0),
    deleteBom: mocks.bom.remove,
  },
  materialApi: { getMaterials: mocks.material.list },
  commonApi: {},
}));
vi.mock('@/api/material', () => ({
  materialApi: {
    getMaterials: mocks.material.list,
    getMaterial: mocks.material.detail,
    getMaterialAttachments: async () => ({ data: [] }),
    getMaterialStats: async () => ({ data: {} }),
    updateMaterialStatus: mocks.material.update,
    deleteMaterial: mocks.material.remove,
  },
}));
vi.mock('@/api/bom', () => ({ bomApi: {} }));
vi.mock('@/api/baseData', () => ({
  baseDataApi: {
    getCustomers: mocks.customer.list,
    getCustomerStats: mocks.customer.stats,
    updateCustomer: mocks.customer.update,
    deleteCustomer: mocks.customer.remove,
    getLocations: mocks.location.list,
    updateLocation: mocks.location.update,
    deleteLocation: mocks.location.remove,
    getUnits: mocks.unit.list,
    getUnitStats: mocks.unit.stats,
    updateUnit: mocks.unit.update,
    deleteUnit: mocks.unit.remove,
    getMaterialSources: async () => ({ data: [] }),
    getProductCategoryOptions: async () => ({ data: [] }),
    getInspectionMethods: async () => ({ data: [] }),
  },
}));
vi.mock('@/api/supplier', () => ({
  supplierApi: {
    getSuppliers: mocks.supplier.list,
    updateSupplier: mocks.supplier.update,
    deleteSupplier: mocks.supplier.remove,
  },
}));
vi.mock('@/api/common', () => ({ commonApi: { getEnums: async () => ({ data: [] }) } }));
vi.mock('@/utils/optionLoaders', () => ({
  loadLocationOptions: async () => [],
  loadUserListOptions: async () => [],
  normalizeBomOption: (value) => value,
  searchBomOptions: async () => [],
}));
vi.mock('@/views/baseData/components/BomFormDialog.vue', () => ({
  default: { template: '<div />' },
}));
vi.mock('@/views/baseData/components/MaterialFormDialog.vue', () => ({
  default: { template: '<div />' },
}));
vi.mock('@/views/baseData/components/BomCompareDialog.vue', () => ({
  default: { template: '<div />' },
}));
vi.mock('@/views/baseData/components/BomLocateResultsDialog.vue', () => ({
  default: { template: '<div />' },
}));
vi.mock('@/views/baseData/components/SupplierMetalPriceDialog.vue', () => ({
  default: { template: '<div />' },
}));

const TableStub = defineComponent({
  name: 'ElTable',
  props: ['data'],
  emits: ['row-click', 'row-dblclick', 'selection-change'],
  setup:
    (props, { emit }) =>
    () =>
      h(
        'div',
        {},
        (props.data || []).map((row) =>
          h(
            'div',
            {
              'data-row-id': row.id,
              onClick: (event) => emit('row-click', row, { property: 'id' }, event),
              onDblclick: (event) => emit('row-dblclick', row, { property: 'id' }, event),
            },
            row.name || row.productName
          )
        )
      ),
});
const ButtonStub = {
  props: ['disabled', 'loading'],
  emits: ['click'],
  template:
    '<button :disabled="disabled || loading" @click="$emit(\'click\', $event)"><slot /></button>',
};
const SlotStub = { template: '<div><slot /></div>' };
const FormStub = {
  methods: { resetFields() {}, clearValidate() {} },
  template: '<div><slot /></div>',
};
const pages = [
  {
    Page: Boms,
    kind: 'bom',
    file: 'Boms',
    title: '查看BOM详情',
    data: 'currentViewBom',
    visible: 'viewDialogVisible',
  },
  {
    Page: Materials,
    kind: 'material',
    file: 'Materials',
    title: '查看物料详情',
    data: 'currentViewMaterial',
    visible: 'viewDialogVisible',
  },
  {
    Page: Customers,
    kind: 'customer',
    file: 'Customers',
    title: '查看客户',
    data: 'currentEditData',
    visible: 'dialogVisible',
  },
  {
    Page: Suppliers,
    kind: 'supplier',
    file: 'Suppliers',
    title: '查看供应商',
    data: 'currentEditData',
    visible: 'dialogVisible',
  },
  {
    Page: Locations,
    kind: 'location',
    file: 'Locations',
    title: '查看库位',
    data: 'form',
    visible: 'dialogVisible',
  },
  {
    Page: Units,
    kind: 'unit',
    file: 'Units',
    title: '查看单位',
    data: 'form',
    visible: 'dialogVisible',
  },
];
const row = (id, status = id === 1 ? 0 : 1) => ({
  id,
  status,
  approved: status,
  code: `DOC-${id}`,
  name: `记录${id}`,
  productCode: `MAT-${id}`,
  productName: `产品${id}`,
  version: 'V1',
  details: [],
  type: 'raw',
  specs: `完整规格${id}`,
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
let wrapper;
beforeEach(() => {
  mocks.allowed = true;
  mocks.error.mockClear();
  mocks.confirm.mockReset().mockResolvedValue(true);
  delete window.__material_options_cache_v3__;
  for (const page of pages) {
    const api = mocks[page.kind];
    api.records = [row(1), row(2)];
    api.list
      .mockReset()
      .mockImplementation(async () => ({
        data: { list: api.records.map((item) => ({ ...item })), total: api.records.length },
      }));
    api.detail
      .mockReset()
      .mockImplementation(async (id) => ({
        data: { ...api.records.find((item) => item.id === id) },
      }));
    api.update.mockReset().mockImplementation(async (id, changes) => {
      const status = typeof changes === 'object' ? changes.status : changes;
      api.records = api.records.map((item) =>
        item.id === id ? { ...item, status, approved: status } : item
      );
      return {};
    });
    api.remove.mockReset().mockImplementation(async (id) => {
      api.records = api.records.filter((item) => item.id !== id);
      return {};
    });
  }
  mocks.customer.stats.mockReset().mockImplementation(async () => ({
    data: {
      total: mocks.customer.records.length,
      active: mocks.customer.records.filter((item) => item.status === 1).length,
      inactive: mocks.customer.records.filter((item) => item.status === 0).length,
      totalCredit: mocks.customer.records.reduce(
        (sum, item) => sum + Number(item.creditLimit || 0),
        0
      ),
    },
  }));
  mocks.unit.stats.mockReset().mockResolvedValue({ data: { total: 2, active: 1, inactive: 1 } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => wrapper?.unmount());
const mountPage = async (page, batch = false) => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/basedata/:entity', component: SlotStub }],
  });
  await router.push(`/basedata/${page.file.toLowerCase()}`);
  await router.isReady();
  const files = [
    page.file,
    'components/BomTable',
    'components/MaterialTable',
    'components/BomViewDialog',
    'components/MaterialViewDialog',
    'components/CustomerFormDialog',
    'components/SupplierFormDialog',
  ];
  const stubs = Object.fromEntries(
    files.flatMap((file) =>
      [
        ...readFileSync(resolve(process.cwd(), `src/views/baseData/${file}.vue`), 'utf8').matchAll(
          /<((?:el-|[A-Z])[\w-]+)/g
        ),
      ].map((match) => [
        match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()),
        true,
      ])
    )
  );
  delete stubs.AppDialog;
  delete stubs.BusinessTable;
  wrapper = mount(page.Page, {
    global: {
      plugins: [router, ...(batch ? [createPinia()] : [])],
      components: { BusinessTable, AppDialog },
      mocks: { $t: (key) => key },
      stubs: {
        ...stubs,
        BomTable: false,
        MaterialTable: false,
        BomViewDialog: false,
        MaterialViewDialog: false,
        CustomerFormDialog: false,
        SupplierFormDialog: false,
        TableRowActions: false,
        ElTable: TableStub,
        ElButton: ButtonStub,
        ElForm: FormStub,
        ElDialog: {
          props: ['modelValue', 'title'],
          template:
            '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>',
        },
        ElCard: SlotStub,
        ElDescriptions: SlotStub,
        ElDescriptionsItem: SlotStub,
        ElTabs: SlotStub,
        ElTabPane: SlotStub,
        ElIcon: SlotStub,
        ElRow: SlotStub,
        ElCol: SlotStub,
        ElPopconfirm: {
          emits: ['confirm'],
          template: '<div @click="$emit(\'confirm\')"><slot name="reference" /></div>',
        },
      },
      directives: { loading() {} },
    },
  });
  await flushPromises();
};
const detail = (page) => wrapper.get(`[data-dialog="${page.title}"]`);
const button = (scope, label) =>
  scope.findAll('button').find((item) => item.text().trim() === label);
const open = async (page, id = 1) => {
  await wrapper.get(`.business-journal [data-row-id="${id}"]`).trigger('dblclick');
  await flushPromises();
  return detail(page);
};

describe.each(pages)('$file selected batch deletion', (page) => {
  test('deletes all eligible checked records with one confirmation and one refresh, preserving enabled records', async () => {
    const api = mocks[page.kind];
    api.records = [row(1, 0), row(2, 1), row(3, 0)];
    await mountPage(page, true);
    const table = wrapper.findComponent(BusinessTable);
    table
      .findComponent({ name: 'ElTable' })
      .vm.$emit('selection-change', [...wrapper.vm.tableData]);
    await flushPromises();
    const batchButton = wrapper
      .findAll('button')
      .find((item) => item.text().startsWith('批量删除'));
    expect(batchButton).toBeDefined();
    await batchButton.trigger('click');
    await flushPromises();
    expect(api.remove).not.toHaveBeenCalled();
    const confirm = wrapper.findAll('button').find((item) => item.text().startsWith('确认删除'));
    expect(confirm).toBeDefined();
    const refreshes = api.list.mock.calls.length;
    await confirm.trigger('click');
    await flushPromises();
    expect(api.remove.mock.calls.map(([id]) => id)).toEqual([1, 3]);
    expect(api.records.map((item) => item.id)).toEqual([2]);
    expect(api.list.mock.calls.length - refreshes).toBe(1);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('成功 2 条，失败 0 条，跳过 1 条');
  });
});

describe.each(pages)('$file detail actions', (page) => {
  test('shows one navigation set and the same state-specific actions as the list', async () => {
    await mountPage(page);
    const dialog = await open(page);
    expect(dialog.findAll('button').filter((item) => item.text() === '上一条')).toHaveLength(1);
    expect(button(dialog, '上一条').element.disabled).toBe(true);
    expect(button(dialog, '下一条').element.disabled).toBe(false);
    expect(button(dialog, '编辑')).toBeDefined();
    expect(button(dialog, '删除')).toBeDefined();
    await button(dialog, '下一条').trigger('click');
    await flushPromises();
    expect(wrapper.vm[page.data].id).toBe(2);
    expect(button(detail(page), '下一条').element.disabled).toBe(true);
    expect(button(detail(page), '编辑')).toBeUndefined();
    expect(button(detail(page), '删除')).toBeUndefined();
    expect(button(detail(page), page.kind === 'bom' ? '反审' : '禁用')).toBeDefined();
  });

  test('status actions block navigation while pending and refresh the current detail', async () => {
    await mountPage(page);
    await open(page);
    const api = mocks[page.kind];
    const pending = deferred();
    api.update.mockReturnValueOnce(pending.promise);
    const action = page.kind === 'bom' ? '审核' : '启用';
    await button(detail(page), action).trigger('click');
    expect(button(detail(page), '下一条').element.disabled).toBe(true);
    expect(button(detail(page), '编辑')).toBeUndefined();
    await wrapper.vm.handleViewNext();
    expect(wrapper.vm[page.data].id).toBe(1);
    api.records[0] = { ...api.records[0], status: 1, approved: 1 };
    pending.resolve({});
    await flushPromises();
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(wrapper.vm[page.data]).toMatchObject({ id: 1, status: 1 });
    expect(button(detail(page), '编辑')).toBeUndefined();
    expect(button(detail(page), page.kind === 'bom' ? '反审' : '禁用')).toBeDefined();
  });

  test('edit changes to a form with no detail navigation or record actions', async () => {
    await mountPage(page);
    await open(page);
    await button(detail(page), '编辑').trigger('click');
    await flushPromises();
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false);
    expect(wrapper.find('.app-dialog__navigation').exists()).toBe(false);
    expect(wrapper.find('.app-dialog__record-actions').exists()).toBe(false);
    const form =
      page.kind === 'bom'
        ? wrapper.vm.currentEditBom
        : page.kind === 'material'
          ? wrapper.vm.currentEditMaterial
          : wrapper.vm[page.data];
    expect(form.id).toBe(1);
  });

  test('deleting the current record closes its detail', async () => {
    await mountPage(page);
    await open(page);
    await button(detail(page), '删除').trigger('click');
    await flushPromises();
    expect(mocks[page.kind].remove).toHaveBeenCalledExactlyOnceWith(1);
    expect(wrapper.vm[page.visible]).toBe(false);
  });

  test('view permission alone does not expose mutation actions', async () => {
    mocks.allowed = false;
    await mountPage(page);
    const dialog = await open(page);
    for (const label of ['编辑', '删除', '审核', '启用', '禁用', '区间报价'])
      expect(button(dialog, label)).toBeUndefined();
    expect(button(dialog, '下一条')).toBeDefined();
  });
});

describe.each(pages.slice(0, 2))('$file asynchronous detail requests', (page) => {
  test('closing a pending navigation discards the late response after another record is opened', async () => {
    await mountPage(page);
    await open(page);
    const pending = deferred();
    mocks[page.kind].detail.mockReturnValueOnce(pending.promise);
    await button(detail(page), '下一条').trigger('click');
    await button(detail(page), '关闭').trigger('click');
    await wrapper.vm.handleView(row(1));
    await flushPromises();
    pending.resolve({ data: row(2) });
    await flushPromises();
    expect(wrapper.vm[page.data].id).toBe(1);
    expect(wrapper.vm[page.visible]).toBe(true);
  });
});

test('historical BOM versions retain navigation without mutation actions', async () => {
  mocks.bom.records[0].status = 2;
  await mountPage(pages[0]);
  const dialog = await open(pages[0]);
  for (const label of ['编辑', '删除', '审核', '反审', '升版'])
    expect(button(dialog, label)).toBeUndefined();
  expect(button(dialog, '下一条')).toBeDefined();
});

test('customer save, status and delete actions keep global statistics current', async () => {
  const page = pages.find((item) => item.kind === 'customer');
  await mountPage(page);
  expect(wrapper.vm.stats).toMatchObject({ total: 2, active: 1, inactive: 1, totalCredit: '0.00' });
  mocks.customer.records.push({ ...row(3, 0), creditLimit: 100 });
  wrapper.findComponent({ name: 'CustomerFormDialog' }).vm.$emit('success');
  await flushPromises();
  expect(wrapper.vm.stats).toMatchObject({
    total: 3,
    active: 1,
    inactive: 2,
    totalCredit: '100.00',
  });
  await open(page, 1);
  await button(detail(page), '启用').trigger('click');
  await flushPromises();
  expect(wrapper.vm.stats).toMatchObject({ total: 3, active: 2, inactive: 1 });
  await open(page, 3);
  await button(detail(page), '删除').trigger('click');
  await flushPromises();
  expect(wrapper.vm.stats).toMatchObject({ total: 2, active: 2, inactive: 0, totalCredit: '0.00' });
});

describe('base data statistic scope and failure', () => {
  test('supplier status counts state their page scope while the total states its filter scope', async () => {
    mocks.supplier.list.mockResolvedValue({ data: { list: [row(1, 1), row(2, 0)], total: 475 } });
    await mountPage(pages.find((page) => page.kind === 'supplier'));
    expect(wrapper.vm.stats).toMatchObject({ total: 475, active: 1, inactive: 1 });
    const labels = wrapper.findAll('.statistics-row .stat-label').map((item) => item.text());
    expect(labels[0]).toContain('common.currentFilterScope');
    expect(labels[1]).toContain('common.currentPageScope');
    expect(labels[2]).toContain('common.currentPageScope');
  });

  test('supplier list failure does not leave old page statistics visible under a new request', async () => {
    await mountPage(pages.find((page) => page.kind === 'supplier'));
    mocks.supplier.list.mockRejectedValueOnce(new Error('offline'));
    await wrapper.vm.fetchData();
    expect(wrapper.findAll('.statistics-row .stat-value').map((item) => item.text())).toEqual(['—', '—', '—']);
  });

  test.each(['customer', 'unit'])('%s independent aggregates keep their global scope despite a smaller list page', async (kind) => {
    mocks[kind].stats.mockResolvedValue({ data: { total: 80, active: 70, inactive: 10, totalCredit: 100 } });
    await mountPage(pages.find((page) => page.kind === kind));
    expect(wrapper.vm.tableData).toHaveLength(2);
    expect(wrapper.vm.stats).toMatchObject({ total: 80, active: 70, inactive: 10 });
    for (const label of wrapper.findAll('.statistics-row .stat-label')) {
      expect(label.text()).toContain('common.allDataScope');
    }
  });

  test.each(['customer', 'unit'])('%s failed aggregates show unavailable and a successful retry can display genuine zeros', async (kind) => {
    mocks[kind].stats.mockRejectedValueOnce(new Error('offline'));
    await mountPage(pages.find((page) => page.kind === kind));
    for (const value of wrapper.findAll('.statistics-row .stat-value')) {
      expect(value.text()).toContain('—');
    }
    mocks[kind].stats.mockResolvedValueOnce({ data: { total: 0, active: 0, inactive: 0, totalCredit: 0 } });
    await wrapper.vm.fetchStats();
    expect(wrapper.findAll('.statistics-row .stat-value').slice(0, 3).map((item) => item.text())).toEqual(['0', '0', '0']);
  });

  test('a late supplier page cannot replace the most recent page and its statistics', async () => {
    await mountPage(pages.find((page) => page.kind === 'supplier'));
    const old = deferred();
    mocks.supplier.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { list: [row(3, 0)], total: 60 } });
    const oldRequest = wrapper.vm.fetchData();
    await wrapper.vm.handleCurrentChange(2);
    await flushPromises();
    old.resolve({ data: { list: [row(4, 1)], total: 90 } });
    await oldRequest;
    await flushPromises();
    expect(wrapper.vm.tableData.map((item) => item.id)).toEqual([3]);
    expect(wrapper.vm.stats).toMatchObject({ total: 60, active: 0, inactive: 1 });
  });
});
