import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import AIAgentAssistant from '@/views/baseData/AIAgentAssistant.vue';
import GlobalAIAgentDrawer from '@/components/common/GlobalAIAgentDrawer.vue';
import { useAiAgentStore } from '@/stores/aiAgent';

const fixture = vi.hoisted(() => ({
  auth: null,
  route: null,
  rows: [],
  chat: vi.fn(),
  historyGet: vi.fn(),
  historyImport: vi.fn(),
  historyClear: vi.fn(),
  operationGet: vi.fn(),
  operationConfirm: vi.fn(),
  push: vi.fn(),
}));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('@/api/aiAgent', () => ({
  default: {
    chat: fixture.chat,
    getHistory: fixture.historyGet,
    importHistory: fixture.historyImport,
    clearHistory: fixture.historyClear,
    getOperation: fixture.operationGet,
    confirmOperation: fixture.operationConfirm,
  },
}));
vi.mock('vue-router', () => ({
  useRoute: () => fixture.route,
  useRouter: () => ({ push: fixture.push }),
}));
vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn() },
  ElMessageBox: { confirm: vi.fn() },
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn() },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn() },
}));
const slot = { template: '<div><slot /></div>' };
const stubs = {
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
const question = '你好，CXP 历史回归';
const answer = '您好，CXP 已保存的回答';
let pinia;
let workbench;
let drawer;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  pinia = createPinia();
  setActivePinia(pinia);
  fixture.auth = reactive({
    user: { id: 22, username: 'cxp', realName: '操作员' },
    realName: '操作员',
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['basedata:materials:view', 'basedata:bom:view'],
    getSessionGeneration: () => 1,
  });
  fixture.route = reactive({ name: 'inventory-stock', path: '/inventory/stock' });
  fixture.rows = [];
  vi.resetAllMocks();
  fixture.historyGet.mockImplementation(async () => ({
    data: {
      messages: fixture.rows.map((row) => ({ ...row })),
      hasMore: false,
      nextCursor: null,
      total: fixture.rows.length,
      generation: 1,
    },
  }));
  fixture.chat.mockImplementation(async ({ clientMessageId }) => {
    const historyMessages = [
      {
        id: '101',
        clientMessageId,
        role: 'user',
        content: question,
        createdAt: '2026-11-07T02:00:00.000Z',
        pending: false,
      },
      {
        id: '102',
        clientMessageId,
        role: 'assistant',
        content: answer,
        createdAt: '2026-11-07T02:00:01.000Z',
        pending: false,
      },
    ];
    fixture.rows = [...fixture.rows, ...historyMessages];
    return { data: { reply: answer, historyMessages, historyGeneration: 1 } };
  });
});
afterEach(() => {
  drawer?.unmount();
  workbench?.unmount();
  drawer = undefined;
  workbench = undefined;
  useAiAgentStore().$dispose();
});

async function sendInDrawer({ withWorkbench = true } = {}) {
  if (withWorkbench) workbench = mount(AIAgentAssistant, { global: { plugins: [pinia], stubs } });
  drawer = mount(GlobalAIAgentDrawer, { global: { plugins: [pinia], stubs } });
  await drawer.get('.open-copilot').trigger('click');
  await flushPromises();
  await drawer.get('textarea').setValue(question);
  await drawer.get('.drawer-send-btn').trigger('click');
  await flushPromises();
  expect(useAiAgentStore().messages.map((row) => row.content)).toEqual([question, answer]);
  expect(drawer.text()).toContain(answer);
}

describe('limited-permission AI history reload', () => {
  test('keeps saved questions and completed results after older-login recovery, send, close and reopen', async () => {
    const oldId = '00000000-0000-4000-8000-000000000201';
    const completedId = '00000000-0000-4000-8000-000000000202';
    const completedCode = 'AUDIT-CXP-SAVED-RESULT';
    fixture.auth.permissions = ['basedata:material:view', 'basedata:material:create'];
    fixture.rows = Array.from({ length: 7 }, (_, index) => [
      {
        id: String(index * 2 + 1),
        role: 'user',
        content: `历史物料提问 ${index + 1}`,
        createdAt: new Date(Date.UTC(2026, 10, 6, 12, index, 0)).toISOString(),
      },
      {
        id: String(index * 2 + 2),
        role: 'assistant',
        content: `历史物料答复 ${index + 1}`,
        createdAt: new Date(Date.UTC(2026, 10, 6, 12, index, 1)).toISOString(),
        ...(index === 0
          ? {
              toolUsed: 'create_material',
              toolResult: {
                type: 'mutation_preview',
                success: true,
                executed: false,
                awaitingConfirmation: true,
                operationId: oldId,
                message: '较早登录的物料预览',
              },
            }
          : {}),
        ...(index === 6
          ? {
              toolUsed: 'create_material',
              toolResult: {
                type: 'material_created',
                success: true,
                executed: true,
                operationId: completedId,
                message: '历史物料已保存',
                data: { newMaterial: { code: completedCode, name: '测试物料' } },
              },
            }
          : {}),
      },
    ]).flat();
    fixture.operationGet.mockRejectedValue(
      Object.assign(new Error('该操作属于较早的登录，请重新生成预览'), {
        response: {
          status: 409,
          data: {
            errorCode: 'OPERATION_SESSION_CHANGED',
            data: { operationId: oldId, transactionCommitted: null },
          },
        },
      })
    );
    workbench = mount(AIAgentAssistant, { global: { plugins: [pinia], stubs } });
    drawer = mount(GlobalAIAgentDrawer, { global: { plugins: [pinia], stubs } });
    await drawer.get('.open-copilot').trigger('click');
    await flushPromises();
    const store = useAiAgentStore();
    expect(store.messages).toHaveLength(14);
    expect(fixture.operationGet).toHaveBeenCalledExactlyOnceWith(oldId, {
      signal: expect.any(AbortSignal),
    });
    expect(store.operationStates[oldId]).toMatchObject({
      outcome: 'unavailable',
      errorCode: 'OPERATION_SESSION_CHANGED',
      busy: false,
    });

    await drawer.get('textarea').setValue(question);
    await drawer.get('.drawer-send-btn').trigger('click');
    await flushPromises();
    expect(store.messages).toHaveLength(16);
    await drawer.get('[title="收起抽屉"]').trigger('click');
    await flushPromises();
    await drawer.get('.open-copilot').trigger('click');
    await flushPromises();
    expect(store.messages).toHaveLength(16);
    expect(store.messages.find((row) => row.id === '14').toolResult.executed).toBe(true);
    for (const surface of [drawer, workbench]) {
      for (let index = 0; index < 7; index++)
        expect(surface.text()).toContain(`历史物料提问 ${index + 1}`);
      expect(surface.text()).toContain('历史物料答复 7');
      expect(surface.text()).toContain(completedCode);
      expect(surface.text()).toContain(question);
      expect(surface.text()).toContain(answer);
      const oldReceipts = surface
        .findAll('.ai-operation-receipt')
        .filter((receipt) => receipt.text().includes(oldId));
      expect(oldReceipts.length).toBeGreaterThan(0);
      for (const receipt of oldReceipts)
        expect(
          receipt.findAll('.ai-operation-confirm').every((button) => button.element.disabled)
        ).toBe(true);
    }
    await expect(store.confirmOperation(oldId)).rejects.toThrow('不可用');
    expect(fixture.operationConfirm).not.toHaveBeenCalled();
    expect(fixture.historyClear).not.toHaveBeenCalled();
    expect(fixture.historyGet.mock.lastCall[0]).toEqual({ limit: 60 });
    expect(fixture.operationGet).toHaveBeenCalledTimes(1);
    expect(fixture.chat).toHaveBeenCalledTimes(1);
  });

  test('retains persisted messages after normal drawer close and reopen', async () => {
    await sendInDrawer();
    const beforeReads = fixture.historyGet.mock.calls.length;
    await drawer.get('[title="收起抽屉"]').trigger('click');
    await flushPromises();
    await drawer.get('.open-copilot').trigger('click');
    await flushPromises();
    expect(fixture.historyGet.mock.calls.length).toBeGreaterThan(beforeReads);
    expect(fixture.historyGet.mock.lastCall[0]).toEqual({ limit: 60 });
    expect(drawer.text()).toContain(question);
    expect(drawer.text()).toContain(answer);
    expect(useAiAgentStore().messages).toHaveLength(2);
    expect(fixture.historyClear).not.toHaveBeenCalled();
    expect(fixture.chat).toHaveBeenCalledTimes(1);
  });

  test('reloads durable history after same-tick permission readiness resets an open workbench cache', async () => {
    await sendInDrawer();
    await drawer.get('[title="收起抽屉"]').trigger('click');
    await flushPromises();
    const beforeReads = fixture.historyGet.mock.calls.length;
    const previousOwner = useAiAgentStore().owner;
    fixture.auth.permissionsLoaded = false;
    fixture.auth.permissionsLoaded = true;
    await flushPromises();
    expect(useAiAgentStore().owner).toBe(previousOwner);
    expect({
      messageCount: useAiAgentStore().messages.length,
      newHistoryReads: fixture.historyGet.mock.calls.length - beforeReads,
      error: useAiAgentStore().historyError,
    }).toEqual({ messageCount: 2, newHistoryReads: 1, error: '' });
    expect(workbench.text()).toContain(question);
    expect(workbench.text()).toContain(answer);
    expect(fixture.historyClear).not.toHaveBeenCalled();
    expect(fixture.chat).toHaveBeenCalledTimes(1);
  });

  test('a later explicit drawer reopen reloads history after readiness resets while closed', async () => {
    await sendInDrawer({ withWorkbench: false });
    await drawer.get('[title="收起抽屉"]').trigger('click');
    await flushPromises();
    fixture.auth.permissionsLoaded = false;
    fixture.auth.permissionsLoaded = true;
    await flushPromises();
    expect(useAiAgentStore().messages).toHaveLength(0);
    await drawer.get('.open-copilot').trigger('click');
    await flushPromises();
    expect(drawer.text()).toContain(question);
    expect(drawer.text()).toContain(answer);
    expect(useAiAgentStore().messages).toHaveLength(2);
    expect(fixture.historyGet.mock.lastCall[0]).toEqual({ limit: 60 });
    expect(fixture.historyClear).not.toHaveBeenCalled();
  });
});
