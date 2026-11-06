import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { defineComponent, onUnmounted, reactive, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { flushPromises, mount } from '@vue/test-utils';
import AIAgentAssistant from '@/views/baseData/AIAgentAssistant.vue';
import { useAiAgentStore } from '@/stores/aiAgent';

const mocks = vi.hoisted(() => ({
  auth: null,
  bom: vi.fn(),
  unmounted: vi.fn(),
  push: vi.fn(),
  history: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/api/bom', () => ({ bomApi: { getBom: mocks.bom } }));
vi.mock('@/api/aiAgent', () => ({ default: { getHistory: mocks.history, chat: vi.fn() } }));

const Editor = defineComponent({
  name: 'SurfaceDraftEditor',
  props: { modelValue: Boolean, editData: Object, embedded: Boolean },
  emits: ['update:modelValue', 'success'],
  setup() {
    const quantity = ref('4.2');
    onUnmounted(mocks.unmounted);
    return { quantity };
  },
  template:
    '<section class="surface-draft-editor"><input v-model="quantity" aria-label="临时明细用量"/><button class="cancel-inline-edit" @click="$emit(\'update:modelValue\', false)">取消</button></section>',
});
const Slot = { template: '<div><slot /></div>' };
const stubs = {
  BomFormDialog: Editor,
  ElIcon: Slot,
  ElTooltip: Slot,
  ElAvatar: Slot,
  ElDropdownMenu: Slot,
  ElDropdownItem: Slot,
  ElDropdown: { template: '<div><slot/><slot name="dropdown"/></div>' },
};
const savedBom = (id) => ({
  id,
  workbenchRevision: 'a'.repeat(64),
  productId: 17431,
  productCode: '105224369',
  productName: '脚踏开关',
  version: 'V1.1',
  status: 1,
  approvedBy: null,
  details: Array.from({ length: 47 }, (_, index) => ({
    id: 9000 + index,
    materialId: 100 + index,
    materialCode: `PART-${index + 1}`,
    quantity: 1,
    baseQuantity: 1,
  })),
});
const selection = (id = 5125, title = '当前 BOM 草稿') => ({
  title,
  timestamp: '11:00',
  toolUsed: 'clone_material_and_bom',
  result: {
    success: true,
    executed: true,
    type: 'material_cloned',
    data: {
      newMaterial: { id: 17431, code: '105224369' },
      bomId: id,
      version: 'V1.1',
      status: 'draft',
      bomCloned: true,
      detailsCount: 47,
    },
  },
});
let wrapper;
let pinia;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  mocks.unmounted.mockReset();
  mocks.push.mockReset();
  mocks.bom.mockReset().mockImplementation(async (id) => ({ data: savedBom(id) }));
  mocks.history
    .mockReset()
    .mockResolvedValue({ data: { messages: [], hasMore: false, nextCursor: null, generation: 0 } });
  mocks.auth = reactive({
    user: { id: 1, realName: '操作员' },
    realName: '操作员',
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['*'],
    getSessionGeneration: () => 1,
    hasPermission: () => true,
  });
});
afterEach(() => {
  wrapper?.unmount();
  useAiAgentStore().$dispose();
  wrapper = undefined;
});
const tab = (label) =>
  wrapper.findAll('.inspector-tab-btn').find((button) => button.text().includes(label));
async function openEditor() {
  wrapper = mount(AIAgentAssistant, { global: { plugins: [pinia], stubs } });
  await flushPromises();
  useAiAgentStore().currentWorkbenchData = selection();
  await flushPromises();
  await wrapper.get('[data-testid="edit-details"]').trigger('click');
  await flushPromises();
  return wrapper.getComponent(Editor);
}

test('switching receipt tabs preserves unsaved inline details and restores the editing layout', async () => {
  const editor = await openEditor();
  const editorElement = editor.element;
  await editor.get('input').setValue('6.5');
  expect(wrapper.classes()).toContain('is-editing-details');
  await tab('操作留痕与审计收据').trigger('click');
  expect(wrapper.classes()).not.toContain('is-editing-details');
  expect(wrapper.getComponent(Editor).element).toBe(editorElement);
  expect(wrapper.getComponent(Editor).get('input').element.value).toBe('6.5');
  expect(editor.element.closest('.tab-content').style.display).toBe('none');
  await tab('全域业务看板').trigger('click');
  expect(wrapper.classes()).toContain('is-editing-details');
  expect(wrapper.getComponent(Editor).get('input').element.value).toBe('6.5');
  expect(mocks.unmounted).not.toHaveBeenCalled();
  useAiAgentStore().currentWorkbenchData = selection(6000, '下一个业务结果');
  await flushPromises();
  expect(wrapper.getComponent(Editor).element).toBe(editorElement);
  await editor.get('.cancel-inline-edit').trigger('click');
  await flushPromises();
  expect(wrapper.text()).toContain('下一个业务结果');
  expect(wrapper.classes()).not.toContain('is-editing-details');
  expect(mocks.unmounted).toHaveBeenCalledTimes(1);
  expect(mocks.bom).toHaveBeenCalledExactlyOnceWith(5125);
  expect(mocks.push).not.toHaveBeenCalled();
});

test('clearing the workbench receipt does not unmount an unsaved detail editor before cancel', async () => {
  const editor = await openEditor();
  await editor.get('input').setValue('7.2');
  useAiAgentStore().currentWorkbenchData = null;
  await flushPromises();
  expect(wrapper.getComponent(Editor).get('input').element.value).toBe('7.2');
  expect(mocks.unmounted).not.toHaveBeenCalled();
  await editor.get('.cancel-inline-edit').trigger('click');
  await flushPromises();
  expect(wrapper.findComponent(Editor).exists()).toBe(false);
  expect(wrapper.find('.empty-workbench-guide').exists()).toBe(true);
  expect(mocks.bom).toHaveBeenCalledTimes(1);
});
