import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { KeepAlive, defineComponent, h, nextTick, reactive, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import AIAgentAssistant from '@/views/baseData/AIAgentAssistant.vue';
import GlobalAIAgentDrawer from '@/components/common/GlobalAIAgentDrawer.vue';
import Materials from '@/views/baseData/Materials.vue';
import { useAiAgentStore } from '@/stores/aiAgent';

const mocks = vi.hoisted(() => ({
  auth: null,
  route: null,
  chat: vi.fn(),
  operationConfirm: vi.fn(),
  operationGet: vi.fn(),
  historyGet: vi.fn(),
  historyImport: vi.fn(),
  historyClear: vi.fn(),
  materialList: vi.fn(),
  materialStats: vi.fn(),
  push: vi.fn(),
  confirm: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('@/api/aiAgent', () => ({
  default: {
    chat: mocks.chat,
    confirmOperation: mocks.operationConfirm,
    getOperation: mocks.operationGet,
    getHistory: mocks.historyGet,
    importHistory: mocks.historyImport,
    clearHistory: mocks.historyClear,
  },
}));
vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push }),
}));
vi.mock('element-plus', async (importOriginal) => ({
  ...(await importOriginal()),
  ElMessage: { error: mocks.error, warning: vi.fn(), success: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: mocks.confirm },
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { error: mocks.error, warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: mocks.confirm, prompt: vi.fn() },
}));
vi.mock('@/api/material', () => ({
  materialApi: {
    getMaterials: mocks.materialList,
    getMaterialStats: mocks.materialStats,
    getMaterial: vi.fn(async () => ({ data: {} })),
  },
}));
vi.mock('@/api/baseData', () => ({
  baseDataApi: {
    getMaterialSources: vi.fn(async () => ({ data: [] })),
    getUnits: vi.fn(async () => ({ data: [] })),
    getProductCategoryOptions: vi.fn(async () => ({ data: [] })),
    getInspectionMethods: vi.fn(async () => ({ data: [] })),
  },
}));
vi.mock('@/api/common', () => ({
  commonApi: { getEnums: vi.fn(async () => ({ data: [] })) },
}));
vi.mock('@/api/bom', () => ({ bomApi: {} }));
vi.mock('@/utils/optionLoaders', () => ({
  fetchAllOptionPages: vi.fn(async (req, params = {}) => (await req?.({ page: 1, pageSize: 100, ...params }))?.data?.list || []),
  loadLocationOptions: vi.fn(async () => []),
  loadUserListOptions: vi.fn(async () => []),
}));

const views = [];
let pinia;
const track = (wrapper) => {
  views.push(wrapper);
  return wrapper;
};
const deferred = () => {
  let resolve;
  const promise = new Promise((accept) => { resolve = accept; });
  return { promise, resolve };
};
const candidateResult = () => ({
  success: false,
  code: 'AMBIGUOUS_MATERIAL',
  message: '候选型号的电缆子件、单位或用量不一致，请指定准确物料编码。',
  candidates: [
    { id: 11, code: 'CAND-A', name: '产品甲', specs: 'SERIES-A' },
    { id: 12, code: 'CAND-B', name: '产品乙', specs: 'SERIES-B' },
  ],
  candidatesComplete: true,
  hasMoreCandidates: false,
});
const qualityResult = (type) => ({
  success: true,
  data: [{ id: 91, inspectionNumber: `QC-${type}-91` }],
});
const materialResponse = (code, total = 1) => ({
  data: { list: [{ id: 91, code, name: `物料 ${code}`, specs: 'S-91' }], total },
});
const reply = (toolResult, toolUsed, toolArgs = {}) => ({
  data: { reply: toolResult.message || '查询结果已返回', toolUsed, toolArgs, toolResult },
});

const slot = { template: '<div><slot /></div>' };
const surfaceStubs = {
  ElIcon: { template: '<span><slot /></span>' },
  ElTooltip: slot,
  ElAvatar: slot,
  ElDropdown: { template: '<div><slot /><slot name="dropdown" /></div>' },
  ElDropdownMenu: slot,
  ElDropdownItem: slot,
  ElDrawer: {
    props: ['modelValue'],
    template: '<div v-if="modelValue"><slot name="header" /><slot /><slot name="footer" /></div>',
  },
  CutePetAvatar: true,
  CutePetCopilotTrigger: {
    emits: ['click'],
    template: '<button class="open-copilot" @click="$emit(\'click\')">打开助手</button>',
  },
};
async function openSurfaces() {
  const workbench = track(mount(AIAgentAssistant, { global: { plugins: [pinia], stubs: surfaceStubs } }));
  const drawer = track(mount(GlobalAIAgentDrawer, { global: { plugins: [pinia], stubs: surfaceStubs } }));
  await drawer.get('.open-copilot').trigger('click');
  await flushPromises();
  return { workbench, drawer };
}

// Keep the page's production lifecycle, route watcher, requests and pagination
// handlers mounted; replace only its child controls with observable DOM ports.
const MaterialTableStub = defineComponent({
  name: 'MaterialTable',
  inheritAttrs: false,
  props: ['tableData', 'total', 'loading', 'currentPage', 'pageSize'],
  emits: ['update:currentPage', 'update:pageSize'],
  template: `<section class="material-list" :data-total="total" :data-loading="loading" :data-page="currentPage">
    <table><tbody><tr v-for="row in tableData" :key="row.id"><td>{{ row.code }}</td><td>{{ row.name }}</td></tr></tbody></table>
    <button class="material-page-next" @click="$emit('update:currentPage', currentPage + 1)">下一页</button>
  </section>`,
});
const materialSlot = { inheritAttrs: false, template: '<div><slot /></div>' };
const materialInert = { inheritAttrs: false, template: '<div />' };
const materialStubs = {
  PageHeader: materialSlot,
  FinanceQueryCard: {
    inheritAttrs: false,
    props: ['model', 'loading'],
    emits: ['search', 'reset'],
    template: '<div><slot name="basic" /><slot name="advanced" /><button class="material-search" @click="$emit(\'search\')">搜索</button></div>',
  },
  MaterialTable: MaterialTableStub,
  MaterialStatCards: materialInert,
  MaterialFormDialog: materialInert,
  MaterialViewDialog: materialInert,
  BomLocateResultsDialog: materialInert,
  AppDialog: materialInert,
  ElFormItem: materialSlot,
  ElCard: materialSlot,
  ElInput: {
    inheritAttrs: false,
    props: ['modelValue', 'placeholder'],
    emits: ['update:modelValue'],
    template: '<input :value="modelValue" :placeholder="placeholder" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  ElSelect: materialInert,
  ElOption: materialInert,
  ElButton: materialInert,
  ElDropdown: materialInert,
  ElDropdownMenu: materialInert,
  ElDropdownItem: materialInert,
  ElIcon: materialInert,
  ElUpload: materialInert,
};
const materialGlobal = () => ({
  plugins: [pinia],
  mocks: { $t: (key) => key },
  stubs: materialStubs,
  directives: { permission() {}, loading() {} },
});
const openMaterials = async () => {
  const page = track(mount(Materials, { global: materialGlobal() }));
  await flushPromises();
  return page;
};

beforeEach(() => {
  for (const value of Object.values(mocks)) if (vi.isMockFunction(value)) value.mockReset();
  sessionStorage.clear();
  delete window.__material_options_cache_v3__;
  pinia = createPinia();
  setActivePinia(pinia);
  mocks.auth = reactive({
    user: { id: 7, realName: '回归操作员' },
    realName: '回归操作员',
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['*'],
    hasPermission: () => true,
    getSessionGeneration: () => 1,
  });
  mocks.route = reactive({ path: '/basedata/materials', query: {} });
  mocks.historyGet.mockResolvedValue({ data: { messages: [], hasMore: false, nextCursor: null, generation: 0 } });
  mocks.historyImport.mockResolvedValue({ data: { imported: 0, skipped: 0 } });
  mocks.historyClear.mockResolvedValue({ data: { generation: 1 } });
  mocks.materialList.mockResolvedValue({ data: { list: [], total: 0 } });
  mocks.materialStats.mockResolvedValue({ data: {} });
});
afterEach(() => {
  for (const view of views.splice(0)) view.unmount();
  for (const store of pinia._s.values()) store.$dispose();
  delete window.__material_options_cache_v3__;
});

describe('PC AI result navigation and complete query details', () => {
  test.each(['process', 'final'])('routes a scalar %s quality result using its tool arguments', async (type) => {
    const view = track(mount(AiAgentResult, {
      props: { result: qualityResult(type), tool: 'query_quality_inspections', args: { type } },
    }));
    expect(view.text()).toContain(`QC-${type}-91`);
    await view.get('.ai-result-actions button').trigger('click');
    expect(view.emitted('navigate')).toEqual([[`/quality/${type}`]]);
  });

  test('keeps each quality tool argument when rendering multiple tool results', async () => {
    const types = ['process', 'final', 'incoming'];
    const view = track(mount(AiAgentResult, {
      props: {
        result: types.map((type) => ({
          tool: 'query_quality_inspections', args: { type }, result: qualityResult(type),
        })),
      },
    }));
    const panels = view.findAll('.ai-result-panel');
    expect(panels).toHaveLength(3);
    for (const [index, panel] of panels.entries()) {
      expect(panel.text()).toContain(`QC-${types[index]}-91`);
      await panel.get('.ai-result-actions button').trigger('click');
    }
    expect(view.emitted('navigate')).toEqual(types.map((type) => [`/quality/${type}`]));
  });

  test('paginates all 113 returned rows in groups of 25 without dropping or duplicating records', async () => {
    const rows = Array.from({ length: 113 }, (_, index) => ({
      code: `MAT-${String(index + 1).padStart(3, '0')}`, name: `零件 ${index + 1}`,
    }));
    const view = track(mount(AiAgentResult, {
      props: { tool: 'query_materials', result: { success: true, data: rows, pagination: { total: 113 } } },
    }));
    expect(view.get('.ai-table-previous').element.disabled).toBe(true);
    const seen = [];
    for (let page = 1; page <= 5; page++) {
      const visible = view.findAll('tbody tr');
      expect(visible).toHaveLength(page === 5 ? 13 : 25);
      expect(view.text()).toContain(`第 ${page} / 5 页，共 113 条`);
      seen.push(...visible.map((row) => row.findAll('td')[0].text()));
      if (page < 5) await view.get('.ai-table-next').trigger('click');
    }
    expect(seen).toEqual(rows.map((row) => row.code));
    expect(view.get('.ai-table-next').element.disabled).toBe(true);
    await view.get('.ai-table-previous').trigger('click');
    expect(view.findAll('tbody tr')[0].findAll('td')[0].text()).toBe('MAT-076');
  });

  test('renders the thirteenth BOM item directly from structured data', () => {
    const items = Array.from({ length: 13 }, (_, index) => ({
      materialCode: `BOM-PART-${String(index + 1).padStart(2, '0')}`,
      materialName: `BOM子件 ${index + 1}`, quantity: index + 1, unit: '件',
    }));
    const view = track(mount(AiAgentResult, {
      props: {
        tool: 'query_product_bom_material',
        result: { success: true, type: 'bom', data: { product: { code: 'PRODUCT-91' }, items } },
      },
    }));
    expect(view.findAll('tbody tr')).toHaveLength(13);
    expect(view.findAll('tbody tr').map((row) => row.findAll('td')[0].text())).toEqual(items.map((row) => row.materialCode));
    expect(view.findAll('tbody tr')[12].text()).toContain('BOM子件 13');
    expect(view.find('.ai-table-next').exists()).toBe(false);
  });

  test('shows failure candidates with names and specs and emits only the selected code', async () => {
    const result = candidateResult();
    const view = track(mount(AiAgentResult, {
      props: { result, tool: 'query_product_bom_material', canOperate: true },
    }));
    expect(view.get('[role="status"]').text()).toBe(result.message);
    const rows = view.findAll('tbody tr');
    expect(rows).toHaveLength(2);
    for (const [index, candidate] of result.candidates.entries()) {
      expect(rows[index].text()).toContain(candidate.code);
      expect(rows[index].text()).toContain(candidate.name);
      expect(rows[index].text()).toContain(candidate.specs);
      await rows[index].get('.ai-candidate-select').trigger('click');
    }
    expect(view.emitted('select-candidate')).toEqual([['CAND-A'], ['CAND-B']]);
    expect(view.emitted('confirm')).toBeUndefined();
    expect(view.emitted('recover')).toBeUndefined();
    expect(view.emitted('navigate')).toBeUndefined();
    expect(view.find('.ai-operation-confirm').exists()).toBe(false);
    await view.setProps({ result: { ...result, candidatesComplete: false, hasMoreCandidates: true } });
    expect(view.text()).toContain('仍可能有更多匹配，请使用准确编码核对');
  });
});

describe('PC AI entry points', () => {
  test.each(['process', 'final'])('passes scalar %s quality arguments through both entry points and the workbench', async (type) => {
    mocks.chat.mockResolvedValueOnce(reply(qualityResult(type), 'query_quality_inspections', { type }));
    const { workbench, drawer } = await openSurfaces();
    await drawer.get('textarea').setValue('查询检验记录');
    await drawer.get('.drawer-send-btn').trigger('click');
    await flushPromises();
    const results = [
      ...workbench.findAllComponents(AiAgentResult),
      ...drawer.findAllComponents(AiAgentResult),
    ];
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result.props('args')).toEqual({ type });
    }
    const inspector = results.find((result) => result.props('mode') === 'workbench');
    await inspector.get('.ai-workbench-document-action').trigger('click');
    for (const surface of [workbench, drawer]) {
      const conversation = surface.findAllComponents(AiAgentResult)
        .find((result) => result.props('mode') === 'message');
      expect(conversation.find('.ai-result-actions button').exists()).toBe(false);
      await conversation.get('.ai-workbench-action').trigger('click');
      await flushPromises();
      const selected = workbench.findAllComponents(AiAgentResult)
        .find((result) => result.props('mode') === 'workbench');
      expect(selected.props('args')).toEqual({ type });
      await selected.get('.ai-workbench-document-action').trigger('click');
    }
    expect(mocks.push).toHaveBeenCalledWith('/basedata/ai-agent');
    const businessRoutes = mocks.push.mock.calls.filter(([target]) => target !== '/basedata/ai-agent');
    expect(businessRoutes).toEqual([[`/quality/${type}`], [`/quality/${type}`], [`/quality/${type}`]]);
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });

  test('candidate selection in the drawer, conversation and workbench fills each input without sending or confirming', async () => {
    mocks.chat.mockResolvedValueOnce(reply(candidateResult(), 'query_product_bom_material'));
    const { workbench, drawer } = await openSurfaces();
    await workbench.get('textarea').setValue('查询SERIES的电缆用量');
    await workbench.get('.composer-send-btn').trigger('click');
    await flushPromises();
    const store = useAiAgentStore();
    expect(store.messages).toHaveLength(2);
    const conversation = workbench.findAllComponents(AiAgentResult).find((result) => result.props('mode') === 'message');
    const inspector = workbench.findAllComponents(AiAgentResult).find((result) => result.props('mode') === 'workbench');
    await workbench.get('textarea').setValue('继续查询');
    await drawer.get('textarea').setValue('检查规格');
    await conversation.findAll('.ai-candidate-select')[0].trigger('click');
    await flushPromises();
    expect(workbench.get('textarea').element.value).toBe('继续查询 CAND-A');
    expect(drawer.get('textarea').element.value).toBe('检查规格');
    await inspector.findAll('.ai-candidate-select')[1].trigger('click');
    await drawer.findAll('.ai-candidate-select')[1].trigger('click');
    await flushPromises();
    expect(workbench.get('textarea').element.value).toBe('继续查询 CAND-A CAND-B');
    expect(drawer.get('textarea').element.value).toBe('检查规格 CAND-B');
    expect(mocks.chat).toHaveBeenCalledTimes(1);
    expect(mocks.operationConfirm).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(store.messages).toHaveLength(2);
  });
});

describe('Materials AI receipt location', () => {
  test('uses NEW-MATERIAL-91 from the creation receipt in the initial list request and search input', async () => {
    const receipt = track(mount(AiAgentResult, {
      props: {
        tool: 'create_material',
        result: {
          success: true, type: 'material_created', executed: true, requiresUserAction: false,
          message: '物料创建成功', targetRoute: '/basedata/materials', targetName: '物料管理',
          data: { id: 91, code: 'NEW-MATERIAL-91', name: '新物料', specs: 'S-91' },
        },
      },
    }));
    await receipt.get('.ai-result-actions button').trigger('click');
    const target = receipt.emitted('navigate')[0][0];
    expect(target).toEqual({ path: '/basedata/materials', query: { keyword: 'NEW-MATERIAL-91' } });
    mocks.route.path = target.path;
    mocks.route.query = target.query;
    mocks.materialList.mockResolvedValueOnce(materialResponse('NEW-MATERIAL-91'));
    const page = await openMaterials();
    expect(mocks.materialList).toHaveBeenCalledTimes(1);
    expect(mocks.materialList.mock.calls[0][0]).toMatchObject({ keyword: 'NEW-MATERIAL-91', page: 1 });
    expect(page.get('input[placeholder="物料名称"]').element.value).toBe('NEW-MATERIAL-91');
    expect(page.get('.material-list').text()).toContain('NEW-MATERIAL-91');
  });

  test('a new query on the same material page resets pagination and applies the new code', async () => {
    mocks.route.query = { keyword: 'MATERIAL-OLD' };
    const page = await openMaterials();
    await page.get('.material-page-next').trigger('click');
    await page.get('.material-page-next').trigger('click');
    await flushPromises();
    expect(mocks.materialList.mock.lastCall[0]).toMatchObject({ page: 3, keyword: 'MATERIAL-OLD' });
    page.vm.searchForm.materialType = 'raw';
    page.vm.searchForm.status = 0;
    const requests = mocks.materialList.mock.calls.length;
    mocks.materialList.mockResolvedValueOnce(materialResponse('MATERIAL-NEW'));
    mocks.route.query = { keyword: 'MATERIAL-NEW' };
    await flushPromises();
    expect(mocks.materialList).toHaveBeenCalledTimes(requests + 1);
    expect(mocks.materialList.mock.lastCall[0]).toMatchObject({ page: 1, keyword: 'MATERIAL-NEW', materialType: '', status: '' });
    expect(page.get('.material-list').attributes('data-page')).toBe('1');
    expect(page.get('input[placeholder="物料名称"]').element.value).toBe('MATERIAL-NEW');
    expect(page.get('.material-list').text()).toContain('MATERIAL-NEW');
  });

  test('ignores another page query while cached and applies the new keyword when returning', async () => {
    mocks.route.query = { keyword: 'MATERIAL-OLD' };
    const visible = ref(true);
    const Host = defineComponent({
      setup: () => () => h(KeepAlive, null, { default: () => visible.value ? h(Materials) : null }),
    });
    const host = track(mount(Host, { global: materialGlobal() }));
    const page = host.getComponent(Materials);
    await flushPromises();
    await page.get('.material-page-next').trigger('click');
    await flushPromises();
    const requests = mocks.materialList.mock.calls.length;
    visible.value = false;
    mocks.route.path = '/sales/orders';
    mocks.route.query = { keyword: 'SALES-OTHER' };
    await nextTick();
    await flushPromises();
    expect(mocks.materialList).toHaveBeenCalledTimes(requests);
    expect(page.vm.searchForm.keyword).toBe('MATERIAL-OLD');
    mocks.route.query = { keyword: 'MATERIAL-RETURN' };
    await flushPromises();
    expect(mocks.materialList).toHaveBeenCalledTimes(requests);
    expect(page.vm.searchForm.keyword).toBe('MATERIAL-OLD');
    mocks.materialList.mockResolvedValueOnce(materialResponse('MATERIAL-RETURN'));
    mocks.route.path = '/basedata/materials';
    visible.value = true;
    await nextTick();
    await flushPromises();
    expect(host.getComponent(Materials).vm.$).toBe(page.vm.$);
    expect(mocks.materialList).toHaveBeenCalledTimes(requests + 1);
    expect(mocks.materialList.mock.lastCall[0]).toMatchObject({ keyword: 'MATERIAL-RETURN', page: 1 });
    expect(page.get('.material-list').text()).toContain('MATERIAL-RETURN');
    expect(page.get('.material-list').attributes('data-page')).toBe('1');

    page.vm.searchForm.keyword = 'MY-MANUAL-SEARCH';
    page.vm.searchForm.materialType = 'raw';
    page.vm.searchForm.status = 0;
    await page.get('.material-search').trigger('click');
    await flushPromises();
    await page.get('.material-page-next').trigger('click');
    await flushPromises();
    const manualRequests = mocks.materialList.mock.calls.length;
    visible.value = false;
    mocks.route.path = '/sales/orders';
    mocks.route.query = { keyword: 'SALES-OTHER' };
    await nextTick();
    await flushPromises();
    mocks.route.query = {};
    mocks.route.path = '/basedata/materials';
    visible.value = true;
    await nextTick();
    await flushPromises();
    expect(mocks.materialList).toHaveBeenCalledTimes(manualRequests);
    expect(page.vm.searchForm).toMatchObject({ keyword: 'MY-MANUAL-SEARCH', materialType: 'raw', status: 0 });
    expect(page.get('.material-list').attributes('data-page')).toBe('2');
  });

  test('a late old list response cannot overwrite the newer located material or its total', async () => {
    const oldRequest = deferred();
    const newRequest = deferred();
    mocks.route.query = { keyword: 'MATERIAL-OLD' };
    mocks.materialList.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    const page = await openMaterials();
    expect(page.get('.material-list').attributes('data-loading')).toBe('true');
    mocks.route.query = { keyword: 'NEW-MATERIAL-91' };
    await flushPromises();
    expect(mocks.materialList).toHaveBeenCalledTimes(2);
    expect(mocks.materialList.mock.lastCall[0]).toMatchObject({ keyword: 'NEW-MATERIAL-91', page: 1 });
    newRequest.resolve(materialResponse('NEW-MATERIAL-91'));
    await flushPromises();
    expect(page.get('.material-list').text()).toContain('NEW-MATERIAL-91');
    expect(page.get('.material-list').attributes('data-total')).toBe('1');
    expect(page.get('.material-list').attributes('data-loading')).toBe('false');
    oldRequest.resolve(materialResponse('MATERIAL-OLD', 300));
    await flushPromises();
    expect(page.get('.material-list').text()).toContain('NEW-MATERIAL-91');
    expect(page.get('.material-list').text()).not.toContain('MATERIAL-OLD');
    expect(page.get('.material-list').attributes('data-total')).toBe('1');
    expect(page.get('input[placeholder="物料名称"]').element.value).toBe('NEW-MATERIAL-91');
    expect(mocks.error).not.toHaveBeenCalled();
  });
});
