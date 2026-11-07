import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useAiAgentStore } from '@/stores/aiAgent';
import aiAgentApi from '@/api/aiAgent';
import { getToolExecutionState } from '@/utils/aiAgentPresentation';

const fixture = vi.hoisted(() => ({ auth: null }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('@/api/aiAgent', () => ({
  default: {
    chat: vi.fn(),
    getHistory: vi.fn(),
    getOperation: vi.fn(),
    importHistory: vi.fn(),
    clearHistory: vi.fn(),
    confirmOperation: vi.fn(),
  },
}));
const ids = Array.from(
  { length: 7 },
  (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
);
const oldIds = new Set(ids.slice(0, 3));
const expiredAt = '2026-11-05T00:00:00.000Z';
const question = (index) => `物料提问 ${index + 1}`;
const reply = (index) => `物料答复 ${index + 1}`;
const result = (index) =>
  index < 5
    ? {
        type: 'mutation_preview',
        success: true,
        executed: false,
        awaitingConfirmation: true,
        operationId: ids[index],
        message: reply(index),
      }
    : {
        type: 'material_created',
        success: true,
        executed: true,
        operationId: ids[index],
        message: reply(index),
        data: { newMaterial: { code: `AUDIT-${index}` } },
      };
const rows = () =>
  ids.flatMap((_, index) => [
    { id: String(index * 2 + 1), role: 'user', content: question(index) },
    {
      id: String(index * 2 + 2),
      role: 'assistant',
      content: reply(index),
      toolUsed: 'create_material',
      toolResult: result(index),
    },
  ]);
const history = () => ({
  data: { messages: rows(), total: 14, generation: 1, hasMore: false, nextCursor: null },
});
const refusal = (code, id) =>
  Object.assign(
    new Error(
      code === 'OPERATION_SESSION_CHANGED'
        ? '该操作属于较早的登录，请重新生成预览'
        : '当前账号没有该业务权限'
    ),
    {
      response: {
        status: code === 'OPERATION_SESSION_CHANGED' ? 409 : 403,
        data: { errorCode: code, data: { operationId: id, transactionCommitted: null } },
      },
    }
  );
beforeEach(() => {
  setActivePinia(createPinia());
  fixture.auth = reactive({
    user: { id: 22, username: 'cxp' },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['basedata:material:create'],
    getSessionGeneration: () => 1,
  });
  vi.resetAllMocks();
  aiAgentApi.getHistory.mockResolvedValue(history());
  aiAgentApi.getOperation.mockImplementation(async (id) => {
    if (oldIds.has(id)) throw refusal('OPERATION_SESSION_CHANGED', id);
    const index = ids.indexOf(id);
    return {
      data: {
        reply: reply(index),
        toolUsed: 'create_material',
        toolResult: {
          ...result(index),
          requiresUserAction: true,
          confirmationToken: 'a'.repeat(64),
          expiresAt: expiredAt,
        },
      },
    };
  });
});
afterEach(() => useAiAgentStore().$dispose());

describe('same-account saved history and stale operation recovery', () => {
  test('keeps seven saved question/reply pairs after three older-login previews reject recovery', async () => {
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.restoreOperations();
    expect(store.messages).toHaveLength(14);
    expect(
      store.messages.filter((message) => message.role === 'user').map((message) => message.content)
    ).toEqual(ids.map((_, index) => question(index)));
    expect(store.messages.filter((message) => message.role === 'assistant')).toHaveLength(7);
    expect(store.messages.slice(-2).map((message) => message.content)).toEqual([
      question(6),
      reply(6),
    ]);
    expect(store.historyLoaded).toBe(true);
    expect(store.historyError).toBe('');
    for (const id of oldIds)
      expect(store.operationStates[id]).toMatchObject({
        outcome: 'unavailable',
        errorCode: 'OPERATION_SESSION_CHANGED',
        busy: false,
      });
    expect(store.messages.at(-1).toolResult.executed).toBe(true);
    expect(fixture.auth.isAuthenticated).toBe(true);
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    await store.loadHistory();
    await store.restoreOperations();
    expect(store.messages).toHaveLength(14);
    expect(aiAgentApi.getOperation.mock.calls.filter(([id]) => oldIds.has(id))).toHaveLength(3);
  });

  test('does not downgrade a saved completed result when its older receipt rejects recovery', async () => {
    const store = useAiAgentStore();
    store.messages = rows().slice(-2);
    const saved = JSON.parse(JSON.stringify(store.messages.at(-1).toolResult));
    aiAgentApi.getOperation.mockRejectedValueOnce(refusal('OPERATION_SESSION_CHANGED', ids[6]));
    await expect(store.recoverOperation(ids[6])).rejects.toThrow('较早的登录');
    expect(store.messages).toHaveLength(2);
    expect(store.messages.at(-1).content).toBe(reply(6));
    expect(store.messages.at(-1).toolResult).toEqual(saved);
    expect(
      getToolExecutionState(store.messages.at(-1).toolResult, store.operationStates).code
    ).toBe('completed');
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
  });

  test('keeps a completed result and its receipt beside an older-login preview in the same reply', async () => {
    const completedCode = 'AUDIT-MIXED-SAVED-042';
    const completed = {
      ...result(6),
      data: { code: completedCode, name: '混合历史测试物料', specs: 'AUDIT-MIXED' },
    };
    const mixedResults = [
      { tool: 'create_material', args: { name: '旧预览物料' }, result: result(0) },
      { tool: 'create_material', args: { name: completed.data.name }, result: completed },
    ];
    const savedQuestion = '核对旧物料预览和已经创建的物料';
    const savedReply = `旧预览待确认，物料 ${completedCode} 已完成建档`;
    aiAgentApi.getHistory.mockResolvedValue({
      data: {
        messages: [
          { id: '1', role: 'user', content: savedQuestion },
          {
            id: '2',
            role: 'assistant',
            content: savedReply,
            toolUsed: 'create_material, create_material',
            toolResult: mixedResults,
          },
        ],
        total: 2,
        generation: 1,
        hasMore: false,
        nextCursor: null,
      },
    });
    aiAgentApi.getOperation.mockRejectedValueOnce(refusal('OPERATION_SESSION_CHANGED', ids[0]));
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.restoreOperations();
    expect(store.messages).toHaveLength(2);
    expect(store.messages[0].content).toBe(savedQuestion);
    expect(store.messages[1].content).toContain(completed.message);
    expect(store.messages[1].toolResult[1]).toEqual(mixedResults[1]);
    expect(store.messages[1].toolResult[1].result.data.code).toBe(completedCode);
    expect(store.currentWorkbenchData.result[1].result).toEqual(completed);
    expect(
      getToolExecutionState(store.messages[1].toolResult[1].result, store.operationStates).code
    ).toBe('completed');
    expect(store.receiptLogs.find((entry) => entry.operationId === ids[6])).toMatchObject({
      status: 'completed',
      operationId: ids[6],
      mutationDetail: { action: '物料主数据建档', target: completedCode },
    });
    const old = store.messages[1].toolResult[0].result;
    expect(old).toMatchObject({ type: 'operation_recovery', operationId: ids[0] });
    expect(old).not.toHaveProperty('confirmationToken');
    expect(store.operationStates[ids[0]]).toMatchObject({
      outcome: 'unavailable',
      errorCode: 'OPERATION_SESSION_CHANGED',
      busy: false,
    });
    expect(store.operationStates[ids[6]]?.outcome).not.toBe('unavailable');
    await expect(store.confirmOperation(ids[0])).rejects.toThrow('不可用');
    await store.confirmOperation(ids[6]);
    expect(aiAgentApi.getOperation.mock.calls.map(([id]) => id)).toEqual([ids[0]]);
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
    expect(fixture.auth.isAuthenticated).toBe(true);
  });

  test('hides only the denied business answer while retaining questions and unrelated saved results', async () => {
    const store = useAiAgentStore();
    store.messages = rows();
    aiAgentApi.getOperation.mockRejectedValueOnce(refusal('FORBIDDEN', ids[0]));
    await expect(store.recoverOperation(ids[0])).rejects.toThrow('没有该业务权限');
    expect(store.messages).toHaveLength(14);
    expect(store.messages[0].content).toBe(question(0));
    expect(store.messages[1]).toMatchObject({ restricted: true });
    expect(store.messages[1].toolResult).toBeUndefined();
    expect(store.messages.at(-1).content).toBe(reply(6));
    expect(store.messages.at(-1).toolResult.executed).toBe(true);
    expect(fixture.auth.isAuthenticated).toBe(true);
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
  });
});
