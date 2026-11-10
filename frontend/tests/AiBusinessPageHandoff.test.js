import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { shallowMount, flushPromises } from '@vue/test-utils';
import { reactive } from 'vue';
import { createPinia } from 'pinia';
import SalesOrders from '@/views/sales/SalesOrders.vue';
import PurchaseOrders from '@/views/purchase/PurchaseOrders.vue';
import PurchaseRequisitions from '@/views/purchase/PurchaseRequisitions.vue';
import PurchaseReceipts from '@/views/purchase/PurchaseReceipts.vue';
import ProductionPlan from '@/views/production/ProductionPlan.vue';
import ProductionTask from '@/views/production/ProductionTask.vue';
import ProductionReport from '@/views/production/ProductionReport.vue';
import EquipmentList from '@/views/equipment/EquipmentList.vue';
import InventoryStock from '@/views/inventory/InventoryStock.vue';

const mocks = vi.hoisted(() => {
  const calls = [];
  const response = { data: { items: [], list: [], rows: [], total: 0, statistics: {} } };
  const api = scope => {
    const methods = new Map();
    return new Proxy({}, { get: (_, name) => {
      if (name === 'then') return undefined;
      if (!methods.has(name)) methods.set(name, vi.fn(async (...args) => {
        calls.push({ scope, method: String(name), args });
        return structuredClone(response);
      }));
      return methods.get(name);
    } });
  };
  return { calls, sales: api('sales'), purchase: api('purchase'), production: api('production'), inventory: api('inventory'),
    equipment: api('equipment'), baseData: api('baseData'), system: api('system'), supplier: api('supplier'), finance: api('finance'), http: api('http') };
});

test.each([
  [PurchaseOrders, 'purchase/PurchaseOrders.vue', '/purchase/orders', 'purchase', 'getOrders', 'orderList'],
  [PurchaseReceipts, 'purchase/PurchaseReceipts.vue', '/purchase/receipts', 'purchase', 'getReceipts', 'receipts'],
  [ProductionTask, 'production/ProductionTask.vue', '/production/task', 'production', 'getProductionTasks', 'taskList'],
  [EquipmentList, 'equipment/EquipmentList.vue', '/equipment/list', 'equipment', 'getEquipmentList', 'tableData'],
  [InventoryStock, 'inventory/InventoryStock.vue', '/inventory/stock', 'inventory', 'getStocks', 'tableData'],
])('a delayed old PC response cannot overwrite a newer AI filter (%#)', async (component, file, path, scope, method, state) => {
  routeState.path = path;
  routeState.query = { keyword: 'OLD', page: '2', pageSize: '8' };
  let finishOld;
  mocks[scope][method].mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  const source = readFileSync(resolve(process.cwd(), 'src/views', file), 'utf8');
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1], true]));
  wrapper = shallowMount(component, { global: { stubs, plugins: [createPinia(), { install: app => { app.config.globalProperties.$router = router; } }],
    mocks: { $t: key => key }, directives: { permission() {}, loading() {} } } });
  await flushPromises();
  mocks[scope][method].mockResolvedValueOnce({ data: { items: [{ id: 2, quantity: 1 }], list: [{ id: 2, quantity: 1 }], total: 1 } });
  routeState.query = { keyword: 'NEW', page: '1', pageSize: '8' };
  await flushPromises();
  finishOld({ data: { items: [{ id: 1, quantity: 1 }], list: [{ id: 1, quantity: 1 }], total: 1 } });
  await flushPromises();
  expect(wrapper.vm[state].map(row => row.id)).toEqual([2]);
});
const routeState = reactive({ path: '', query: {} });
const router = { currentRoute: { value: routeState }, push: vi.fn(), back: vi.fn() };
vi.mock('vue-router', () => ({ useRoute: () => routeState, useRouter: () => router }));
vi.mock('@/api', () => ({ salesApi: mocks.sales, purchaseApi: mocks.purchase, productionApi: mocks.production, inventoryApi: mocks.inventory,
  equipmentApi: mocks.equipment, baseDataApi: mocks.baseData, systemApi: mocks.system, supplierApi: mocks.supplier, financeApi: mocks.finance }));
vi.mock('@/api/production', () => ({ productionApi: mocks.production }));
vi.mock('@/services/axiosInstance', () => ({ api: mocks.http, fastApi: mocks.http }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 7, realName: '隔离测试员' }, permissions: ['*'],
  permissionsLoaded: true, isAuthenticated: true, hasPermission: () => true, hasAnyPermission: () => true,
  getSessionGeneration: () => 1, fetchUserProfile: async () => {} }) }));
vi.mock('@/utils/optionLoaders', () => ({ loadUserListOptions: async () => [], loadDepartmentOptions: async () => [], loadLocationOptions: async () => [] }));
vi.mock('@/services/printService', () => ({ default: {} }));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: key => key }) }));
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }));

const cases = [
  [SalesOrders, 'sales/SalesOrders.vue', '/sales/orders', 'sales', 'getOrders'],
  [PurchaseOrders, 'purchase/PurchaseOrders.vue', '/purchase/orders', 'purchase', 'getOrders'],
  [PurchaseRequisitions, 'purchase/PurchaseRequisitions.vue', '/purchase/requisitions', 'purchase', 'getRequisitions'],
  [PurchaseReceipts, 'purchase/PurchaseReceipts.vue', '/purchase/receipts', 'purchase', 'getReceipts'],
  [ProductionPlan, 'production/ProductionPlan.vue', '/production/plan', 'production', 'getProductionPlans'],
  [ProductionTask, 'production/ProductionTask.vue', '/production/task', 'production', 'getProductionTasks'],
  [ProductionReport, 'production/ProductionReport.vue', '/production/report', 'production', 'getProductionReportDetail'],
  [EquipmentList, 'equipment/EquipmentList.vue', '/equipment/list', 'equipment', 'getEquipmentList'],
  [InventoryStock, 'inventory/InventoryStock.vue', '/inventory/stock', 'inventory', 'getStocks'],
];
let wrapper;
beforeEach(() => { vi.useFakeTimers(); mocks.calls.length = 0; });
afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.useRealTimers(); });

test('an exact stock code survives AI navigation and clears when the user changes the search', async () => {
  routeState.path = '/inventory/stock';
  routeState.query = { materialCode: '03001023004', locationId: '3', page: '2', pageSize: '8' };
  const source = readFileSync(resolve(process.cwd(), 'src/views/inventory/InventoryStock.vue'), 'utf8');
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1], true]));
  wrapper = shallowMount(InventoryStock, { global: { stubs, plugins: [createPinia(), { install: app => { app.config.globalProperties.$router = router; } }],
    mocks: { $t: key => key }, directives: { permission() {}, loading() {} } } });
  await flushPromises();
  const latest = () => mocks.calls.filter(call => call.scope === 'inventory' && call.method === 'getStocks').at(-1).args[0];
  expect(latest()).toMatchObject({ materialCode: '03001023004', search: '03001023004', locationId: '3', page: 2 });
  wrapper.vm.searchQuery = '踏板';
  wrapper.vm.handleSearch();
  await flushPromises();
  expect(latest()).toMatchObject({ search: '踏板', page: 1 });
  expect(latest().materialCode).toBeUndefined();
  routeState.query = { materialCode: '300102300440', page: '1' };
  await flushPromises();
  expect(latest()).toMatchObject({ materialCode: '300102300440', search: '300102300440' });
  routeState.query = {};
  await flushPromises();
  expect(latest().materialCode).toBeUndefined();
  expect(latest().search).toBe('');
});

test.each(cases)('AI filters enter the real PC query and switch on the same page (%#)', async (component, file, path, scope, method) => {
  routeState.path = path;
  routeState.query = { keyword: 'TEST-FIRST', page: '2', pageSize: '8', status: 'completed', stockStatus: 'low',
    startDate: '2026-11-01', endDate: '2026-11-06', ...(scope === 'production' && method.includes('Report') ? { taskId: '8', operator: '隔离操作工' } : {}) };
  const source = readFileSync(resolve(process.cwd(), 'src/views', file), 'utf8');
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1], true]));
  wrapper = shallowMount(component, { global: { stubs, plugins: [createPinia(), { install: app => { app.config.globalProperties.$router = router; } }],
    mocks: { $t: key => key }, directives: { permission() {}, loading() {} } } });
  await flushPromises();
  const listCalls = () => mocks.calls.filter(call => call.scope === scope && call.method === method);
  expect(listCalls().length, `${path} initial query`).toBeGreaterThan(0);
  const first = listCalls().at(-1).args[0];
  expect(first.page).toBe(2);
  expect(first.pageSize ?? first.limit).toBe(8);
  expect(first.keyword || first.search || first.receiptNo).toBe('TEST-FIRST');
  if (!['equipment', 'inventory'].includes(scope)) {
    expect(first.startDate).toBe('2026-11-01');
    expect(first.endDate).toBe('2026-11-06');
  }
  routeState.query = { keyword: 'TEST-NEXT', page: '3', pageSize: '5' };
  await flushPromises();
  const next = listCalls().at(-1).args[0];
  expect(next.page).toBe(3);
  expect(next.pageSize ?? next.limit).toBe(5);
  expect(next.keyword || next.search || next.receiptNo).toBe('TEST-NEXT');
  expect(next.startDate || '').toBe('');
  expect(next.endDate || '').toBe('');
  routeState.query = {};
  await flushPromises();
  const cleared = listCalls().at(-1).args[0];
  expect(cleared.page).toBe(1);
  expect(cleared.keyword || cleared.search || cleared.receiptNo || '').toBe('');
});
