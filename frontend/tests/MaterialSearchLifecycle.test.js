import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KeepAlive, defineComponent, h, nextTick, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import PackingLists from '@/views/sales/PackingLists.vue';
import InspectionTemplates from '@/views/quality/InspectionTemplates.vue';
import { SEARCH_CONFIG } from '@/utils/searchConfig';

const mocks = vi.hoisted(() => ({
  materials: vi.fn(),
  packing: vi.fn(),
  templates: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/api', () => ({
  baseDataApi: {
    getMaterials: mocks.materials,
    getCustomers: async () => ({ data: [] }),
    getUnits: async () => ({ data: [] }),
  },
  salesApi: { getPackingLists: mocks.packing, getOrders: async () => ({ data: [] }) },
  qualityApi: {
    getTemplates: mocks.templates,
    getOccupiedMaterials: async () => ({ data: {} }),
    getAqlLevels: async () => ({ data: [] }),
  },
}));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: {}, hasPermission: () => true }) }));
vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useRoute: () => ({ query: {} }),
}));
vi.mock('@/utils/optionLoaders', () => ({ loadUserListOptions: async () => [] }));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { error: mocks.error, warning: vi.fn(), success: vi.fn() },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn() },
}));

const pages = [
  {
    name: 'packing materials',
    component: PackingLists,
    file: 'src/views/sales/PackingLists.vue',
    options: 'productOptions',
    id: 'id',
  },
  {
    name: 'inspection materials',
    component: InspectionTemplates,
    file: 'src/views/quality/InspectionTemplates.vue',
    options: 'materialsList',
    id: 'value',
  },
];
const hosts = new Set();
const responses = new Map();
const deferred = () => {
  let resolveResponse, reject;
  const promise = new Promise((accept, decline) => {
    resolveResponse = accept;
    reject = decline;
  });
  return { promise, resolve: resolveResponse, reject };
};
const material = (id, code) => ({
  id,
  code,
  name: `零件 ${code}`,
  specs: 'S1',
  unitId: 1,
  unitName: '件',
});
const materialResponse = (id, code) => ({ data: { list: [material(id, code)], total: 1 } });
const listResponse = (id, code) => ({
  data: {
    list: [
      {
        id,
        templateCode: `TPL-${id}`,
        templateName: `模板 ${id}`,
        inspectionType: 'incoming',
        status: 'draft',
        isGeneral: false,
        items: [],
        materialDetails: [material(id, code)],
      },
    ],
    total: 1,
  },
});
const optionIds = (cached, page) => cached.page.vm[page.options].map((option) => option[page.id]);
const openCached = async (page) => {
  const visible = ref(true);
  const Host = defineComponent({
    setup: () => () =>
      h(
        KeepAlive,
        { max: 1 },
        {
          default: () => (visible.value ? h(page.component) : null),
        }
      ),
  });
  const source = readFileSync(resolve(process.cwd(), page.file), 'utf8');
  const stubs = Object.fromEntries(
    [...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map((match) => [
      match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()),
      true,
    ])
  );
  const host = mount(Host, {
    global: {
      config: { warnHandler() {} },
      stubs,
      directives: { loading() {}, permission() {} },
    },
  });
  hosts.add(host);
  const component = host.getComponent(page.component);
  await flushPromises();
  return {
    host,
    page: component,
    leave: async (mode = 'deactivate') => {
      if (mode === 'unmount') {
        host.unmount();
        hosts.delete(host);
      } else visible.value = false;
      await nextTick();
    },
    resume: async () => {
      visible.value = true;
      await nextTick();
      await flushPromises();
      expect(host.getComponent(page.component).vm.$).toBe(component.vm.$);
    },
  };
};
const advanceSearch = async () => {
  await vi.advanceTimersByTimeAsync(SEARCH_CONFIG.SEARCH_DEBOUNCE_DELAY + 1);
  await flushPromises();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  responses.clear();
  mocks.error.mockReset();
  mocks.materials
    .mockReset()
    .mockImplementation(
      (params) =>
        responses.get(params.code || params.search) ||
        Promise.resolve({ data: { list: [], total: 0 } })
    );
  mocks.packing.mockReset().mockResolvedValue({ data: { list: [], total: 0 } });
  mocks.templates.mockReset().mockResolvedValue({ data: { list: [], total: 0 } });
});
afterEach(() => {
  hosts.forEach((host) => host.unmount());
  hosts.clear();
  vi.useRealTimers();
});

describe.each(pages)('$name search lifecycle', (page) => {
  test.each(['deactivate', 'unmount'])('cancels scheduled search on %s', async (mode) => {
    const cached = await openCached(page);
    cached.page.vm.debouncedSearchMaterials('QUEUED');
    expect(vi.getTimerCount()).toBe(1);
    await cached.leave(mode);
    expect(vi.getTimerCount()).toBe(0);
    await advanceSearch();
    expect(mocks.materials).not.toHaveBeenCalled();
    if (mode === 'deactivate') {
      cached.page.vm.debouncedSearchMaterials('INACTIVE');
      expect(vi.getTimerCount()).toBe(0);
      await cached.resume();
      await advanceSearch();
      expect(mocks.materials).not.toHaveBeenCalled();
    }
  });

  test.each(['success', 'failure'])(
    'cannot apply an old %s after KeepAlive resumes',
    async (outcome) => {
      const cached = await openCached(page);
      responses.set('SEED', Promise.resolve(materialResponse(1, 'SEED')));
      cached.page.vm.debouncedSearchMaterials('SEED');
      await advanceSearch();
      expect(optionIds(cached, page)).toEqual([1]);
      const old = deferred();
      responses.set('OLD', old.promise);
      cached.page.vm.debouncedSearchMaterials('OLD');
      await advanceSearch();
      expect(cached.page.vm.loadingMaterials).toBe(true);
      await cached.leave();
      expect(cached.page.vm.loadingMaterials).toBe(false);
      await cached.resume();
      const fresh = deferred();
      responses.set('NEW', fresh.promise);
      cached.page.vm.debouncedSearchMaterials('NEW');
      await advanceSearch();
      if (outcome === 'success') old.resolve(materialResponse(2, 'OLD'));
      else old.reject(new Error('old search failed'));
      await flushPromises();
      expect(optionIds(cached, page)).toEqual([1]);
      expect(cached.page.vm.loadingMaterials).toBe(true);
      if (page.component === InspectionTemplates)
        expect(cached.page.vm.materialsMap).not.toHaveProperty('2');
      fresh.resolve(materialResponse(3, 'NEW'));
      await flushPromises();
      expect(optionIds(cached, page)).toEqual([3]);
      expect(cached.page.vm.loadingMaterials).toBe(false);
      expect(mocks.error).not.toHaveBeenCalled();
    }
  );

  test('the latest input owns results before its debounce has fired', async () => {
    const cached = await openCached(page);
    responses.set('SEED', Promise.resolve(materialResponse(1, 'SEED')));
    cached.page.vm.debouncedSearchMaterials('SEED');
    await advanceSearch();
    const old = deferred();
    responses.set('OLD', old.promise);
    cached.page.vm.debouncedSearchMaterials('OLD');
    await advanceSearch();
    const fresh = deferred();
    responses.set('NEW', fresh.promise);
    cached.page.vm.debouncedSearchMaterials('NEW');
    old.resolve(materialResponse(2, 'OLD'));
    await flushPromises();
    expect(optionIds(cached, page)).toEqual([1]);
    await advanceSearch();
    fresh.resolve(materialResponse(3, 'NEW'));
    await flushPromises();
    expect(optionIds(cached, page)).toEqual([3]);
    expect(cached.page.vm.loadingMaterials).toBe(false);
  });
});

test.each(['deactivate', 'unmount'])('packing query timer stops on %s', async (mode) => {
  const cached = await openCached(pages[0]);
  cached.page.vm.searchQuery = 'QUEUED';
  cached.page.vm.handleSearch();
  expect(vi.getTimerCount()).toBe(1);
  await cached.leave(mode);
  expect(vi.getTimerCount()).toBe(0);
  await advanceSearch();
  expect(mocks.packing).toHaveBeenCalledTimes(1);
  if (mode === 'deactivate') {
    cached.page.vm.handleSearch();
    expect(vi.getTimerCount()).toBe(0);
    await cached.resume();
    const resumedCalls = mocks.packing.mock.calls.length;
    await advanceSearch();
    expect(mocks.packing).toHaveBeenCalledTimes(resumedCalls);
  }
});

test.each(['reset', 'immediate'])(
  'packing %s search cancels its queued predecessor',
  async (action) => {
    const cached = await openCached(pages[0]);
    cached.page.vm.searchQuery = 'QUEUED';
    cached.page.vm.handleSearch();
    if (action === 'reset') await cached.page.vm.resetSearch();
    else await cached.page.vm.handleSearch(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(mocks.packing).toHaveBeenCalledTimes(2);
    expect(mocks.packing).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, search: action === 'reset' ? '' : 'QUEUED' })
    );
    await advanceSearch();
    expect(mocks.packing).toHaveBeenCalledTimes(2);
  }
);

test.each(['success', 'failure'])(
  'inspection list cannot apply its old %s to a resumed material cache',
  async (outcome) => {
    mocks.templates.mockResolvedValueOnce(listResponse(1, 'SEED'));
    const cached = await openCached(pages[1]);
    const old = deferred();
    mocks.templates.mockReturnValueOnce(old.promise);
    const older = cached.page.vm.fetchData();
    await cached.leave();
    const fresh = deferred();
    mocks.templates.mockReturnValueOnce(fresh.promise);
    await cached.resume();
    expect(cached.page.vm.loading).toBe(true);
    if (outcome === 'success') old.resolve(listResponse(2, 'OLD'));
    else old.reject(new Error('old list failed'));
    await older;
    await flushPromises();
    expect(cached.page.vm.templateList.map((row) => row.id)).toEqual([1]);
    expect(cached.page.vm.materialsMap).not.toHaveProperty('2');
    expect(cached.page.vm.loading).toBe(true);
    expect(mocks.error).not.toHaveBeenCalled();
    fresh.resolve(listResponse(3, 'NEW'));
    await flushPromises();
    expect(cached.page.vm.templateList.map((row) => row.id)).toEqual([3]);
    expect(cached.page.vm.materialsMap).toHaveProperty('3');
    expect(cached.page.vm.loading).toBe(false);
  }
);
