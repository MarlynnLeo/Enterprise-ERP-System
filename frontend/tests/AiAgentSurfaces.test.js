import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import AIAgentAssistant from '@/views/baseData/AIAgentAssistant.vue';
import GlobalAIAgentDrawer from '@/components/common/GlobalAIAgentDrawer.vue';
import AiAgentResult from '@/components/common/AiAgentResult.vue';
import { useAiAgentStore } from '@/stores/aiAgent';

const mocks = vi.hoisted(() => ({
  auth: null,
  route: null,
  generation: 1,
  chat: vi.fn(),
  operationConfirm: vi.fn(),
  operationGet: vi.fn(),
  historyGet: vi.fn(),
  historyImport: vi.fn(),
  historyClear: vi.fn(),
  confirm: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
  push: vi.fn(),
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
vi.mock('element-plus', () => ({
  ElMessage: { error: mocks.error, success: mocks.success },
  ElMessageBox: { confirm: mocks.confirm },
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { error: mocks.error, success: mocks.success },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: mocks.confirm },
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
const pending = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const draftReply = () => ({
  data: {
    reply: '已创建采购申请草稿，请核对并提交',
    toolUsed: 'create_purchase_requisition',
    toolArgs: { materialKeyword: 'M1', quantity: 3 },
    toolResult: {
      success: true,
      executed: true,
      requiresUserAction: true,
      type: 'purchase_requisition_created',
      message: '已创建采购申请草稿',
      targetRoute: '/purchase/requisitions',
      targetName: '采购申请',
      data: {
        requisitionId: 42,
        requisitionNumber: 'PR-42',
        status: 'draft',
        items: [{ materialCode: 'M1', quantity: 3 }],
      },
    },
  },
});
const OPERATION_ID = '00000000-0000-4000-8000-000000000042';
const CREDENTIAL = 'a'.repeat(64);
const previewReply = () => ({
  data: {
    reply: '请核对创建采购申请的预览',
    toolUsed: 'create_purchase_requisition',
    toolArgs: { materialKeyword: 'M1', quantity: 3 },
    toolResult: {
      success: true,
      type: 'mutation_preview',
      executed: false,
      requiresUserAction: true,
      operationId: OPERATION_ID,
      confirmationToken: CREDENTIAL,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      message: '待确认：采购 M1 三件',
      targetRoute: '/purchase/requisitions',
      targetName: '采购申请',
      data: { material: { code: 'M1', name: '零件' }, quantity: 3, status: 'draft' },
    },
  },
});
const confirmedReply = () => {
  const reply = draftReply();
  reply.data.toolResult.operationId = OPERATION_ID;
  return reply;
};
const historyMessage = () => ({
  id: `history:${OPERATION_ID}`,
  role: 'assistant',
  content: '原操作结果待核实',
  time: '10:00',
  toolUsed: 'create_purchase_requisition',
  toolResult: {
    type: 'operation_recovery',
    operationId: OPERATION_ID,
    message: '原操作结果待核实',
  },
});
const historyResponse = (messages = []) => ({
  data: { messages, hasMore: false, nextCursor: null, generation: 0 },
});
let pinia;
let workbench;
let drawer;
beforeEach(() => {
  sessionStorage.clear();
  pinia = createPinia();
  setActivePinia(pinia);
  mocks.generation = 1;
  mocks.route = reactive({ name: 'inventory-stock', path: '/inventory/stock' });
  mocks.auth = reactive({
    user: { id: 1, realName: '操作员' },
    realName: '操作员',
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['purchase:requisitions:create'],
    getSessionGeneration: () => mocks.generation,
  });
  for (const key of [
    'chat',
    'operationConfirm',
    'operationGet',
    'historyGet',
    'historyImport',
    'historyClear',
    'confirm',
    'error',
    'success',
    'push',
  ])
    mocks[key].mockReset();
  mocks.confirm.mockResolvedValue('confirm');
  mocks.historyGet.mockResolvedValue(historyResponse());
  mocks.historyImport.mockResolvedValue({ data: { imported: 1, skipped: 0 } });
  mocks.historyClear.mockResolvedValue({ data: { generation: 1 } });
});
afterEach(() => {
  workbench?.unmount();
  drawer?.unmount();
  workbench = undefined;
  drawer = undefined;
  useAiAgentStore().$dispose();
});
async function openSurfaces() {
  workbench = mount(AIAgentAssistant, { global: { plugins: [pinia], stubs } });
  drawer = mount(GlobalAIAgentDrawer, { global: { plugins: [pinia], stubs } });
  await drawer.get('.open-copilot').trigger('click');
  await flushPromises();
}

describe('desktop AI entry points', () => {
  test('requires an explicit confirmation and shares its busy state and receipt across both entry points', async () => {
    mocks.chat.mockResolvedValueOnce(previewReply());
    const confirmation = pending();
    mocks.operationConfirm.mockReturnValueOnce(confirmation.promise);
    await openSurfaces();
    await drawer.get('textarea').setValue('采购 M1 三件');
    await drawer.get('.drawer-send-btn').trigger('click');
    await flushPromises();
    expect(mocks.operationConfirm).not.toHaveBeenCalled();
    expect(drawer.text()).toContain('待确认，尚未执行');
    expect(workbench.findAll('.ai-operation-confirm')).toHaveLength(2);
    expect(drawer.html()).not.toContain(CREDENTIAL);
    expect(workbench.html()).not.toContain(CREDENTIAL);
    await drawer.get('.ai-operation-confirm').trigger('click');
    await workbench.findAll('.ai-operation-confirm')[0].trigger('click');
    expect(mocks.operationConfirm).toHaveBeenCalledExactlyOnceWith(OPERATION_ID, CREDENTIAL, {
      signal: expect.any(AbortSignal),
    });
    for (const wrapper of [drawer, workbench]) {
      expect(
        wrapper.findAll('.ai-operation-confirm').every((button) => button.element.disabled)
      ).toBe(true);
    }
    confirmation.resolve(confirmedReply());
    await flushPromises();
    for (const wrapper of [drawer, workbench]) {
      expect(wrapper.text()).toContain('PR-42');
      expect(wrapper.text()).toContain('已保存，待提交');
      expect(wrapper.find('.ai-operation-confirm').exists()).toBe(false);
      expect(wrapper.html()).not.toContain(CREDENTIAL);
    }
    expect(useAiAgentStore().messages).toHaveLength(2);
    expect(useAiAgentStore().receiptLogs).toHaveLength(1);
    expect(useAiAgentStore().currentWorkbenchData.result.data.requisitionId).toBe(42);
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });

  test('recovers a lost confirmation response in both surfaces without another model request', async () => {
    mocks.chat.mockResolvedValueOnce(previewReply());
    mocks.operationConfirm.mockRejectedValueOnce(new Error('响应丢失'));
    mocks.operationGet.mockResolvedValueOnce(confirmedReply());
    await openSurfaces();
    await workbench.get('textarea').setValue('采购');
    await workbench.get('.composer-send-btn').trigger('click');
    await flushPromises();
    await workbench.findAll('.ai-operation-confirm')[1].trigger('click');
    await flushPromises();
    expect(mocks.operationGet).toHaveBeenCalledExactlyOnceWith(OPERATION_ID, {
      signal: expect.any(AbortSignal),
    });
    expect(workbench.text()).toContain('PR-42');
    expect(drawer.text()).toContain('PR-42');
    expect(mocks.chat).toHaveBeenCalledTimes(1);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  test('loads durable operation history when a surface opens and keeps credentials out of browser storage', async () => {
    mocks.historyGet.mockResolvedValueOnce(historyResponse([historyMessage()]));
    mocks.operationGet.mockResolvedValueOnce(previewReply());
    await openSurfaces();
    expect(mocks.historyGet).toHaveBeenCalled();
    expect(mocks.operationGet).toHaveBeenCalledExactlyOnceWith(OPERATION_ID, {
      signal: expect.any(AbortSignal),
    });
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(drawer.text()).toContain(OPERATION_ID);
    expect(workbench.text()).toContain('待确认，尚未执行');
    expect(drawer.get('.ai-operation-confirm').element.disabled).toBe(false);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(CREDENTIAL);
    expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
  });

  test('revokes a shared confirmation when the account changes and rejects its late receipt', async () => {
    mocks.chat.mockResolvedValueOnce(previewReply());
    const confirmation = pending();
    mocks.operationConfirm.mockReturnValueOnce(confirmation.promise);
    await openSurfaces();
    await drawer.get('textarea').setValue('采购');
    await drawer.get('.drawer-send-btn').trigger('click');
    await flushPromises();
    await drawer.get('.ai-operation-confirm').trigger('click');
    const signal = mocks.operationConfirm.mock.calls[0][2].signal;
    mocks.generation++;
    mocks.auth.user = { id: 2, realName: '另一账号' };
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(mocks.historyClear).not.toHaveBeenCalled();
    confirmation.resolve(confirmedReply());
    await flushPromises();
    expect(useAiAgentStore().messages).toEqual([]);
    expect(useAiAgentStore().receiptLogs).toEqual([]);
    expect(workbench.text()).not.toContain('PR-42');
    expect(drawer.find('textarea').exists()).toBe(false);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  test('share a pending send, the complete result, workbench and receipts in the live components', async () => {
    const request = pending();
    mocks.chat.mockReturnValue(request.promise);
    await openSurfaces();
    await drawer.get('textarea').setValue('采购 M1 三件');
    await drawer.get('.drawer-send-btn').trigger('click');
    await flushPromises();
    expect(mocks.chat).toHaveBeenCalledTimes(1);
    expect(workbench.get('textarea').element.disabled).toBe(true);
    expect(drawer.get('textarea').element.disabled).toBe(true);
    expect(workbench.text()).toContain('采购 M1 三件');
    request.resolve(draftReply());
    await flushPromises();
    expect(workbench.findAllComponents(AiAgentResult)).toHaveLength(2);
    expect(drawer.findAllComponents(AiAgentResult)).toHaveLength(1);
    expect(workbench.text()).toContain('PR-42');
    expect(drawer.text()).toContain('PR-42');
    expect(workbench.text()).toContain('已保存，待提交');
    expect(drawer.text()).not.toContain('已执行完毕');
    expect(useAiAgentStore().receiptLogs).toHaveLength(1);
    expect(useAiAgentStore().receiptLogs[0].mutationDetail.target).toBe('PR-42');
    expect(
      drawer.findAll('.ai-result-actions button').some((button) => button.text().includes('前往'))
    ).toBe(false);
    await drawer.get('.ai-workbench-action').trigger('click');
    expect(mocks.push).toHaveBeenCalledWith('/basedata/ai-agent');
    expect(useAiAgentStore().currentWorkbenchData.result.data.requisitionId).toBe(42);
  });

  test('clearing from either surface removes the shared conversation and cancels its late result', async () => {
    const request = pending();
    mocks.chat.mockReturnValue(request.promise);
    await openSurfaces();
    await workbench.get('textarea').setValue('查询');
    await workbench.get('.composer-send-btn').trigger('click');
    const signal = mocks.chat.mock.calls[0][1].signal;
    await drawer.get('[title="清空此账号的 AI 历史"]').trigger('click');
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(mocks.historyClear).toHaveBeenCalledTimes(1);
    request.resolve(draftReply());
    await flushPromises();
    expect(useAiAgentStore().messages).toEqual([]);
    expect(useAiAgentStore().currentWorkbenchData).toBeNull();
    expect(workbench.findComponent(AiAgentResult).exists()).toBe(false);
    expect(drawer.findComponent(AiAgentResult).exists()).toBe(false);
  });

  test('closing the workbench during a request retains the shared response for the drawer', async () => {
    const request = pending();
    mocks.chat.mockReturnValue(request.promise);
    await openSurfaces();
    await workbench.get('textarea').setValue('采购');
    await workbench.get('.composer-send-btn').trigger('click');
    workbench.unmount();
    workbench = undefined;
    request.resolve(draftReply());
    await flushPromises();
    expect(drawer.text()).toContain('PR-42');
    expect(useAiAgentStore().loading).toBe(false);
  });

  test('closing one consumer keeps a shared confirmation alive for the other consumer', async () => {
    mocks.chat.mockResolvedValueOnce(previewReply());
    const confirmation = pending();
    mocks.operationConfirm.mockReturnValueOnce(confirmation.promise);
    await openSurfaces();
    await workbench.get('textarea').setValue('采购');
    await workbench.get('.composer-send-btn').trigger('click');
    await flushPromises();
    await workbench.findAll('.ai-operation-confirm')[0].trigger('click');
    const signal = mocks.operationConfirm.mock.calls[0][2].signal;
    workbench.unmount();
    workbench = undefined;
    expect(signal.aborted).toBe(false);
    confirmation.resolve(confirmedReply());
    await flushPromises();
    expect(drawer.text()).toContain('PR-42');
    expect(useAiAgentStore().receiptLogs).toHaveLength(1);
  });

  test('keeps same-account confirmation alive across unmount and reopens without duplicate execution', async () => {
    mocks.chat.mockResolvedValueOnce(previewReply());
    const confirmation = pending();
    mocks.operationConfirm.mockReturnValueOnce(confirmation.promise);
    await openSurfaces();
    await drawer.get('textarea').setValue('采购');
    await drawer.get('.drawer-send-btn').trigger('click');
    await flushPromises();
    await drawer.get('.ai-operation-confirm').trigger('click');
    const store = useAiAgentStore();
    const signal = mocks.operationConfirm.mock.calls[0][2].signal;
    const historyReads = mocks.historyGet.mock.calls.length;
    workbench.unmount();
    workbench = undefined;
    drawer.unmount();
    drawer = undefined;
    expect(signal.aborted).toBe(false);
    expect(store.messages).toHaveLength(2);
    expect(store.operationStates[OPERATION_ID].busy).toBe(true);
    expect(mocks.historyClear).not.toHaveBeenCalled();
    await openSurfaces();
    expect(mocks.historyGet.mock.calls.length).toBeGreaterThan(historyReads);
    expect(store.operationStates[OPERATION_ID].busy).toBe(true);
    confirmation.resolve(confirmedReply());
    await flushPromises();
    expect(store.operationStates[OPERATION_ID].busy).toBe(false);
    expect(store.messages).toHaveLength(2);
    expect(store.messages[1].toolResult.executed).toBe(true);
    expect(drawer.text()).toContain('PR-42');
    expect(workbench.text()).toContain('PR-42');
    expect(mocks.operationConfirm).toHaveBeenCalledTimes(1);
    expect(mocks.operationGet).not.toHaveBeenCalled();
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });

  test('keeps accepted chat and recovery across surface unmount without deleting durable history', async () => {
    const chat = pending();
    mocks.chat.mockReturnValueOnce(chat.promise);
    await openSurfaces();
    await workbench.get('textarea').setValue('查询');
    await workbench.get('.composer-send-btn').trigger('click');
    const signal = mocks.chat.mock.calls[0][1].signal;
    workbench.unmount();
    workbench = undefined;
    drawer.unmount();
    drawer = undefined;
    expect(signal.aborted).toBe(false);
    chat.resolve(previewReply());
    await flushPromises();
    const store = useAiAgentStore();
    expect(store.messages).toHaveLength(2);
    expect(store.messages[1].toolResult.type).toBe('mutation_preview');
    expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
    const recovery = pending();
    mocks.operationGet.mockReturnValueOnce(recovery.promise);
    await openSurfaces();
    const recovering = store.recoverOperation(OPERATION_ID);
    const recoverySignal = mocks.operationGet.mock.calls[0][1].signal;
    workbench.unmount();
    workbench = undefined;
    drawer.unmount();
    drawer = undefined;
    expect(recoverySignal.aborted).toBe(false);
    recovery.resolve(confirmedReply());
    await recovering;
    await flushPromises();
    expect(store.messages).toHaveLength(2);
    expect(store.messages[1].toolResult.executed).toBe(true);
    await openSurfaces();
    expect(drawer.text()).toContain('PR-42');
    expect(workbench.text()).toContain('PR-42');
    expect(mocks.chat).toHaveBeenCalledTimes(1);
    expect(mocks.operationGet).toHaveBeenCalledTimes(1);
    expect(mocks.historyClear).not.toHaveBeenCalled();
    expect(mocks.error).not.toHaveBeenCalled();
  });

  test('coalesces restoration after an initial permission snapshot becomes available', async () => {
    mocks.historyGet.mockResolvedValueOnce(historyResponse([historyMessage()]));
    mocks.auth.permissionsLoaded = false;
    await openSurfaces();
    expect(mocks.operationGet).not.toHaveBeenCalled();
    expect(mocks.historyGet).not.toHaveBeenCalled();
    mocks.operationGet.mockResolvedValueOnce(previewReply());
    mocks.auth.permissionsLoaded = true;
    await flushPromises();
    expect(mocks.operationGet).toHaveBeenCalledTimes(1);
    expect(drawer.get('.ai-operation-confirm').element.disabled).toBe(false);
    expect(workbench.text()).toContain('待确认，尚未执行');
  });

  test('account revocation clears both surfaces and ignores a late completion', async () => {
    const request = pending();
    mocks.chat.mockReturnValue(request.promise);
    await openSurfaces();
    await drawer.get('textarea').setValue('业务数据');
    await drawer.get('.drawer-send-btn').trigger('click');
    mocks.generation++;
    mocks.auth.user = { id: 2, realName: '另一用户' };
    await flushPromises();
    request.resolve(draftReply());
    await flushPromises();
    expect(workbench.text()).not.toContain('PR-42');
    expect(drawer.find('textarea').exists()).toBe(false);
    expect(useAiAgentStore().messages).toEqual([]);
    expect(useAiAgentStore().receiptLogs).toEqual([]);
    expect(mocks.error).not.toHaveBeenCalled();
  });

  test('IME composition and Shift+Enter leave the prompt available without sending', async () => {
    await openSurfaces();
    const textarea = workbench.get('textarea');
    await textarea.setValue('正在输入');
    await textarea.trigger('keydown', { key: 'Enter', isComposing: true });
    await textarea.trigger('keydown', { key: 'Enter', shiftKey: true });
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(textarea.element.value).toBe('正在输入');
  });

  test('an oversized prompt remains editable and never reaches the server', async () => {
    await openSurfaces();
    const textarea = workbench.get('textarea');
    await textarea.setValue('x'.repeat(8001));
    await workbench.get('.composer-send-btn').trigger('click');
    expect(textarea.attributes('maxlength')).toBe('8000');
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(textarea.element.value).toHaveLength(8001);
    expect(mocks.error).toHaveBeenCalledWith('消息最多支持 8000 个字符');
  });
});
