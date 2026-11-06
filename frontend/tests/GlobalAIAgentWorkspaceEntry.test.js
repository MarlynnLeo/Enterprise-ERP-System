import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { reactive, ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import GlobalAIAgentDrawer from '@/components/common/GlobalAIAgentDrawer.vue';
import CutePetCopilotTrigger from '@/components/common/CutePetCopilotTrigger.vue';

const mocks = vi.hoisted(() => ({ surface: null, send: vi.fn() }));
vi.mock('@/composables/useAiChatSurface', () => ({
  useAiChatSurface: () => mocks.surface,
}));

const slot = { template: '<div><slot /></div>' };
const stubs = {
  ElIcon: slot,
  ElTooltip: slot,
  ElAvatar: slot,
  CutePetAvatar: true,
  ElDrawer: {
    props: ['modelValue'],
    template: '<section v-if="modelValue" data-testid="ai-drawer"><slot name="header" /><slot /><slot name="footer" /></section>',
  },
};

let router;
let wrapper;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  mocks.send.mockReset();
  mocks.surface = {
    aiAgent: reactive({ owner: 'test-owner', selectWorkbench: vi.fn(), clearChat: vi.fn() }),
    maxMessageLength: 2000,
    messages: ref([]),
    loading: ref(false),
    historyLoading: ref(false),
    historyError: ref(''),
    historyHasMore: ref(false),
    clearingHistory: ref(false),
    operationStates: ref({}),
    input: ref(''),
    focused: ref(false),
    canSend: ref(true),
    canOperate: ref(true),
    userName: ref('操作员'),
    userAvatar: ref(''),
    userInitial: ref('操'),
    scrollRef: ref(null),
    messagesRef: ref(null),
    welcomeRef: ref(null),
    textareaRef: ref(null),
    send: mocks.send,
    confirmOperation: vi.fn(),
    recoverOperation: vi.fn(),
    selectCandidate: vi.fn(),
    reloadHistory: vi.fn(),
    loadMoreHistory: vi.fn(),
    selectPrompt: vi.fn(),
    handleEnterPress: vi.fn(),
    resizeTextarea: vi.fn(),
    handleUserScroll: vi.fn(),
  };
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory/stock', name: 'inventory-stock', component: slot },
      { path: '/basedata/ai-agent', name: 'aiAgentAssistant', component: slot },
    ],
  });
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function open(path) {
  await router.push(path);
  await router.isReady();
  wrapper = mount(GlobalAIAgentDrawer, { global: { plugins: [router], stubs } });
  await flushPromises();
}

describe('global AI entry and the workspace', () => {
  test('keeps the original pet and drawer click on other business pages', async () => {
    await open('/inventory/stock');
    expect(wrapper.findComponent(CutePetCopilotTrigger).exists()).toBe(true);
    await wrapper.get('.cute-pet-copilot-trigger').trigger('click');
    expect(wrapper.find('[data-testid="ai-drawer"]').exists()).toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test('removes the floating hit target and closes an open drawer on entering the workspace', async () => {
    await open('/inventory/stock');
    await wrapper.get('.cute-pet-copilot-trigger').trigger('click');
    await router.push({ name: 'aiAgentAssistant', query: { bomId: '5127' } });
    await flushPromises();
    expect(wrapper.findComponent(CutePetCopilotTrigger).exists()).toBe(false);
    expect(wrapper.find('.pet-sprite-stage').exists()).toBe(false);
    expect(wrapper.find('[data-testid="ai-drawer"]').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test('restores the original entry after leaving the workspace', async () => {
    await open('/basedata/ai-agent');
    expect(wrapper.findComponent(CutePetCopilotTrigger).exists()).toBe(false);
    await router.push('/inventory/stock');
    await flushPromises();
    expect(wrapper.findComponent(CutePetCopilotTrigger).exists()).toBe(true);
    await wrapper.get('.cute-pet-copilot-trigger').trigger('click');
    expect(wrapper.find('[data-testid="ai-drawer"]').exists()).toBe(true);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test('has no floating entry when the workspace is loaded directly with query parameters', async () => {
    await open('/basedata/ai-agent?bomId=5127');
    expect(wrapper.find('.cute-pet-copilot-trigger').exists()).toBe(false);
    expect(wrapper.find('[data-testid="ai-drawer"]').exists()).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
