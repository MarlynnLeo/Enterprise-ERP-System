import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useAiAgentStore } from '@/stores/aiAgent';
import aiAgentApi from '@/api/aiAgent';
import { getToolExecutionState } from '@/utils/aiAgentPresentation';

const state = vi.hoisted(() => ({ auth: null, generation: 1 }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }));
vi.mock('@/api/aiAgent', () => ({ default: {
  chat: vi.fn(), getHistory: vi.fn(), importHistory: vi.fn(), clearHistory: vi.fn(),
  getOperation: vi.fn(), confirmOperation: vi.fn(),
} }));

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const TOKEN = 'a'.repeat(64);
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
};
const row = (id, content, role = 'assistant', extra = {}) => ({
  id: String(id), role, content,
  createdAt: new Date(Date.UTC(2026, 10, 4, 12, 0, Number(id) || 0)).toISOString(), ...extra,
});
const history = (messages, extra = {}) => ({ data: {
  messages, hasMore: false, nextCursor: null, generation: 1, ...extra,
} });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setActivePinia(createPinia());
  state.generation = 1;
  state.auth = reactive({
    user: { id: 1, realName: '操作员' }, isAuthenticated: true, permissionsLoaded: true,
    permissions: ['purchase:requisitions:create'], getSessionGeneration: () => state.generation,
  });
  vi.resetAllMocks();
  aiAgentApi.getHistory.mockResolvedValue(history([]));
  aiAgentApi.importHistory.mockResolvedValue({ data: { imported: 1, skipped: 0 } });
  aiAgentApi.clearHistory.mockResolvedValue({ data: { generation: 2 } });
  aiAgentApi.chat.mockResolvedValue({ data: { reply: '新的回复' } });
});
afterEach(() => useAiAgentStore().$dispose());

describe('one server-owned AI timeline', () => {
  test('reloads complete questions and results after a new store without writing browser history', async () => {
    const messages = [row(1, '库存?', 'user'), row(2, '库存为42', 'assistant', {
      toolUsed: 'query_inventory_stock', toolResult: { success: true, data: [] },
    })];
    aiAgentApi.getHistory.mockResolvedValue(history(messages));
    const write = vi.spyOn(Storage.prototype, 'setItem');
    const first = useAiAgentStore();
    await first.loadHistory();
    first.$dispose();
    setActivePinia(createPinia());
    const next = useAiAgentStore();
    await next.loadHistory();
    expect(next.messages.map((message) => message.content)).toEqual(['库存?', '库存为42']);
    expect(next.receiptLogs).toHaveLength(1);
    expect(write).not.toHaveBeenCalled();
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
    write.mockRestore();
  });

  test.each([new Error('读取超时'), { data: { messages: null } }])(
    'preserves displayed history and a retry error on transport or schema failure', async (failure) => {
      const store = useAiAgentStore();
      aiAgentApi.getHistory.mockResolvedValueOnce(history([row(1, '原记录')]));
      await store.loadHistory();
      if (failure instanceof Error) aiAgentApi.getHistory.mockRejectedValueOnce(failure);
      else aiAgentApi.getHistory.mockResolvedValueOnce(failure);
      await store.loadHistory();
      expect(store.messages.map((message) => message.content)).toEqual(['原记录']);
      expect(store.historyError).not.toBe('');
      expect(store.historyLoading).toBe(false);
      expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
    }
  );

  test('loads an older page and preserves it when refreshing the latest page of the same timeline', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(3, '第三条'), row(4, '第四条')], { hasMore: true, nextCursor: '3' }))
      .mockResolvedValueOnce(history([row(1, '第一条'), row(2, '第二条')]))
      .mockResolvedValueOnce(history([row(3, '第三条'), row(4, '第四条'), row(5, '第五条')]));
    await store.loadHistory();
    await store.loadMoreHistory();
    await store.loadHistory();
    expect(aiAgentApi.getHistory.mock.calls[1][0]).toEqual({ limit: 60, beforeId: '3' });
    expect(store.messages.map((message) => message.content)).toEqual(['第一条', '第二条', '第三条', '第四条', '第五条']);
    expect(store.historyHasMore).toBe(false);
  });

  test('exposes missing middle pages after another device adds more than one page of messages', async () => {
    const records = (first, last) => Array.from({ length: last - first + 1 }, (_, index) =>
      row(first + index, `记录${first + index}`));
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history(records(1, 30), { total: 30 }))
      .mockResolvedValueOnce(history(records(71, 130), { total: 130, hasMore: true, nextCursor: '71' }))
      .mockResolvedValueOnce(history(records(11, 70), { total: 130, hasMore: true, nextCursor: '11' }));
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.loadHistory();
    expect(store.historyHasMore).toBe(true);
    await store.loadMoreHistory();
    expect(aiAgentApi.getHistory.mock.calls[2][0]).toEqual({ limit: 60, beforeId: '71' });
    expect(store.messages).toHaveLength(130);
    expect(store.messages[30].content).toBe('记录31');
    expect(store.historyHasMore).toBe(false);
  });

  test('shares a pending load between the drawer and workbench', async () => {
    const pending = deferred();
    aiAgentApi.getHistory.mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    const first = store.loadHistory();
    const second = store.loadHistory();
    expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(1);
    pending.resolve(history([row(1, '已有记录')]));
    await Promise.all([first, second]);
    expect(store.messages).toHaveLength(1);
  });

  test('merges pending and final canonical rows with an optimistic question exactly once', async () => {
    const pending = deferred();
    aiAgentApi.chat.mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    const sending = store.send('新问句');
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId;
    const question = row(1, '新问句', 'user', { clientMessageId });
    const waiting = row(2, '正在处理', 'assistant', { clientMessageId, pending: true });
    aiAgentApi.getHistory.mockResolvedValueOnce(history([question, waiting]));
    await store.loadHistory();
    pending.resolve({ data: { reply: '处理完成', historyGeneration: 1,
      historyMessages: [question, { ...waiting, pending: false, content: '处理完成' }],
    } });
    await sending;
    expect(store.messages.map((message) => message.content)).toEqual(['新问句', '处理完成']);
    expect(store.messages.map((message) => message.id)).toEqual(['1', '2']);
    expect(aiAgentApi.chat.mock.calls[0][0]).not.toHaveProperty('history');
  });

  test('aborts and ignores an old-account history response without deleting its saved timeline', async () => {
    const pending = deferred();
    aiAgentApi.getHistory.mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    const reading = store.loadHistory();
    const signal = aiAgentApi.getHistory.mock.calls[0][1].signal;
    state.generation++;
    state.auth.user = { id: 2 };
    expect(signal.aborted).toBe(true);
    pending.resolve(history([row(1, '账号1的敏感记录')]));
    await reading;
    expect(store.messages).toEqual([]);
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([row(3, '账号2的记录')]));
    await store.loadHistory();
    expect(store.messages[0].content).toBe('账号2的记录');
  });

  test('reloads a restricted history row after revocation rather than erasing the server history', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([row(1, '原财务内容')]));
    await store.loadHistory();
    state.auth.permissions = [];
    expect(store.messages).toEqual([]);
    aiAgentApi.getHistory.mockResolvedValueOnce(history([row(1, '历史结果权限已变更', 'assistant', { restricted: true })]));
    await store.loadHistory();
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0].restricted).toBe(true);
    expect(store.receiptLogs).toEqual([]);
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
  });

  test('preserves all visible records when a server clear fails', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([row(1, '不应丢失')]));
    await store.loadHistory();
    aiAgentApi.clearHistory.mockRejectedValueOnce(new Error('服务端未清空'));
    await expect(store.clearChat()).rejects.toThrow('服务端未清空');
    expect(store.messages[0].content).toBe('不应丢失');
    expect(store.clearingHistory).toBe(false);
  });

  test('does not resurrect a late reply after the server confirms an explicit clear', async () => {
    const pending = deferred();
    aiAgentApi.chat.mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    const sending = store.send('将被清空的问句');
    await store.clearChat();
    pending.resolve({ data: { reply: '迟到的旧回复' } });
    await sending;
    expect(store.messages).toEqual([]);
    expect(store.receiptLogs).toEqual([]);
    expect(store.historyLoaded).toBe(true);
  });

  test('replaces loaded records when another device clears the timeline generation', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([row(1, '旧记录')]));
    await store.loadHistory();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([], { generation: 2 }));
    await store.loadHistory();
    expect(store.messages).toEqual([]);
    expect(store.receiptLogs).toEqual([]);
  });

  test('reloads the latest page when an earlier-page cursor belongs to a cleared timeline', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(81, '旧记录')], { total: 82, hasMore: true, nextCursor: '81' }))
      .mockResolvedValueOnce(history([], { generation: 2, total: 2 }))
      .mockResolvedValueOnce(history([row(83, '新提问', 'user'), row(84, '新回复')], { generation: 2, total: 2 }));
    await store.loadHistory();
    await store.loadMoreHistory();
    expect(aiAgentApi.getHistory.mock.calls.map(([query]) => query)).toEqual([
      { limit: 60 }, { limit: 60, beforeId: '81' }, { limit: 60 },
    ]);
    expect(store.messages.map((message) => message.content)).toEqual(['新提问', '新回复']);
    expect(store.historyLoaded).toBe(true);
    expect(store.historyHasMore).toBe(false);
    expect(store.historyError).toBe('');
  });

  test('keeps the displayed page and offers retry when the latest-page reload fails', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(81, '仍保留的旧记录')], { total: 82, hasMore: true, nextCursor: '81' }))
      .mockResolvedValueOnce(history([], { generation: 2, total: 2 }))
      .mockRejectedValueOnce(new Error('当前页读取失败'))
      .mockResolvedValueOnce(history([row(83, '恢复的新记录')], { generation: 2, total: 1 }));
    await store.loadHistory();
    await store.loadMoreHistory();
    expect(store.messages.map((message) => message.content)).toEqual(['仍保留的旧记录']);
    expect(store.historyError).toBe('当前页读取失败');
    expect(store.historyHasMore).toBe(true);
    expect(store.historyLoading).toBe(false);
    await store.loadHistory();
    expect(aiAgentApi.getHistory.mock.calls[3][0]).toEqual({ limit: 60 });
    expect(store.messages.map((message) => message.content)).toEqual(['恢复的新记录']);
    expect(store.historyError).toBe('');
  });

  test('rejects a reload older than the cleared generation already observed in the cursor response', async () => {
    const store = useAiAgentStore();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(81, '先前显示记录')], { hasMore: true, nextCursor: '81' }))
      .mockResolvedValueOnce(history([], { generation: 2, total: 2 }))
      .mockResolvedValueOnce(history([row(1, '迟到的已清空快照')]));
    await store.loadHistory();
    await store.loadMoreHistory();
    expect(store.messages.map((message) => message.content)).toEqual(['先前显示记录']);
    expect(store.historyError).toContain('重新读取');
    expect(store.historyLoading).toBe(false);
  });

  test('an account switch aborts the replacement-page read and ignores its late old-account data', async () => {
    const store = useAiAgentStore();
    const replacement = deferred();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(81, '原账号记录')], { hasMore: true, nextCursor: '81' }))
      .mockResolvedValueOnce(history([], { generation: 2, total: 2 }))
      .mockReturnValueOnce(replacement.promise);
    await store.loadHistory();
    const reading = store.loadMoreHistory();
    await vi.waitFor(() => expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(3));
    const signal = aiAgentApi.getHistory.mock.calls[2][1].signal;
    state.auth.user = { id: 2 };
    state.generation++;
    expect(signal.aborted).toBe(true);
    replacement.resolve(history([row(83, '原账号迟到记录')], { generation: 2 }));
    await reading;
    expect(store.messages).toEqual([]);
    expect(store.historyLoaded).toBe(false);
    expect(store.historyLoading).toBe(false);
    expect(store.historyError).toBe('');
  });

  test('a new-generation chat keeps its replies when the cursor replacement read arrives late', async () => {
    const store = useAiAgentStore();
    const replacement = deferred();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(81, '旧账号时间线')], { hasMore: true, nextCursor: '81' }))
      .mockResolvedValueOnce(history([], { generation: 2, total: 2 }))
      .mockReturnValueOnce(replacement.promise);
    await store.loadHistory();
    const reading = store.loadMoreHistory();
    await vi.waitFor(() => expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(3));
    aiAgentApi.chat.mockImplementationOnce(async ({ clientMessageId }) => ({ data: {
      reply: '代次3回复', historyGeneration: 3, historyMessages: [
        row(91, '代次3提问', 'user', { clientMessageId }),
        row(92, '代次3回复', 'assistant', { clientMessageId }),
      ],
    } }));
    await store.send('代次3提问');
    replacement.resolve(history([row(83, '代次2的迟到快照')], { generation: 2 }));
    await reading;
    expect(store.messages.map((message) => message.content)).toEqual(['代次3提问', '代次3回复']);
    expect(store.historyError).toBe('');
    expect(store.historyLoading).toBe(false);
  });

  test('server-confirmed clearing aborts the cursor replacement read before its late result arrives', async () => {
    const store = useAiAgentStore();
    const replacement = deferred();
    aiAgentApi.getHistory
      .mockResolvedValueOnce(history([row(81, '清空前记录')], { hasMore: true, nextCursor: '81' }))
      .mockResolvedValueOnce(history([], { generation: 2, total: 2 }))
      .mockReturnValueOnce(replacement.promise);
    await store.loadHistory();
    const reading = store.loadMoreHistory();
    await vi.waitFor(() => expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(3));
    const signal = aiAgentApi.getHistory.mock.calls[2][1].signal;
    aiAgentApi.clearHistory.mockResolvedValueOnce({ data: { generation: 3 } });
    await store.clearChat();
    expect(signal.aborted).toBe(true);
    replacement.resolve(history([row(83, '清空后应忽略的迟到记录')], { generation: 2 }));
    await reading;
    expect(store.messages).toEqual([]);
    expect(store.historyLoaded).toBe(true);
    expect(store.historyHasMore).toBe(false);
    expect(store.historyError).toBe('');
  });

  test('ignores an old generation read arriving after a new generation chat response', async () => {
    const store = useAiAgentStore();
    await store.loadHistory();
    const pending = deferred();
    aiAgentApi.getHistory.mockReturnValueOnce(pending.promise);
    const reading = store.loadHistory();
    const question = row(3, '新时间线提问', 'user');
    const answer = row(4, '新时间线回复');
    aiAgentApi.chat.mockImplementationOnce(async ({ clientMessageId }) => ({ data: {
      reply: answer.content, historyGeneration: 2,
      historyMessages: [{ ...question, clientMessageId }, { ...answer, clientMessageId }],
    } }));
    await store.send(question.content);
    pending.resolve(history([row(1, '已经被清空的旧内容')]));
    await reading;
    expect(store.messages.map((message) => message.content)).toEqual([question.content, answer.content]);
  });

  test.each([true, false])('ignores a late old-generation chat after another device cleared and replaced the timeline (initially loaded: %s)', async (initiallyLoaded) => {
    const store = useAiAgentStore();
    if (initiallyLoaded) await store.loadHistory();
    const pending = deferred();
    aiAgentApi.chat.mockReturnValueOnce(pending.promise);
    const sending = store.send('清空前的提问');
    const clientMessageId = aiAgentApi.chat.mock.calls[0][0].clientMessageId;
    const newest = [row(83, '新时间线提问', 'user'), row(84, '新时间线回复')];
    aiAgentApi.getHistory.mockResolvedValueOnce(history(newest, { generation: 2, total: 2 }));
    await store.loadHistory();
    pending.resolve({ data: {
      reply: '清空前的物料结果', historyGeneration: 1,
      toolUsed: 'create_material', toolResult: {
        success: true, executed: true, type: 'material_created',
        data: { id: 17433, code: '105224371', name: '已清空时间线的物料' },
      },
      historyMessages: [
        row(1, '清空前的提问', 'user', { clientMessageId }),
        row(2, '清空前的物料结果', 'assistant', { clientMessageId }),
      ],
    } });
    await sending;
    expect(store.messages.map((message) => message.content)).toEqual(newest.map((message) => message.content));
    expect(store.receiptLogs).toEqual([]);
    expect(store.currentWorkbenchData).toBeNull();
    expect(store.loading).toBe(false);
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
  });

  test('removes the cleared optimistic question when its old request fails after the first history load observes a new timeline', async () => {
    const store = useAiAgentStore();
    const firstHistory = deferred();
    const oldChat = deferred();
    aiAgentApi.getHistory.mockReturnValueOnce(firstHistory.promise);
    aiAgentApi.chat.mockReturnValueOnce(oldChat.promise);
    const reading = store.loadHistory();
    const sending = store.send('清空前尚未保存的提问');
    const newest = [row(83, '新时间线提问', 'user'), row(84, '新时间线回复')];
    firstHistory.resolve(history(newest, { generation: 2, total: 2 }));
    await reading;
    aiAgentApi.getHistory.mockResolvedValueOnce(history(newest, { generation: 2, total: 2 }));
    oldChat.reject(Object.assign(new Error('旧提问所属历史已清空'), {
      response: { status: 409, data: { code: 'AI_HISTORY_CLEARED' } },
    }));
    await sending;
    await vi.waitFor(() => expect(store.historyLoading).toBe(false));
    expect(store.messages.map((message) => message.content)).toEqual(newest.map((message) => message.content));
    expect(store.receiptLogs).toEqual([]);
    expect(store.currentWorkbenchData).toBeNull();
    expect(store.loading).toBe(false);
    expect(store.historyError).toBe('');
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
    expect(aiAgentApi.getHistory).toHaveBeenCalledTimes(2);
  });

  test('does not downgrade a completed reply to a delayed pending history snapshot', async () => {
    const store = useAiAgentStore();
    const pending = deferred();
    aiAgentApi.getHistory.mockReturnValueOnce(pending.promise);
    const reading = store.loadHistory();
    let clientMessageId;
    aiAgentApi.chat.mockImplementationOnce(async (payload) => {
      clientMessageId = payload.clientMessageId;
      return { data: { reply: '已完成', historyGeneration: 1, historyMessages: [
        row(1, '提问', 'user', { clientMessageId }),
        row(2, '已完成', 'assistant', { clientMessageId, pending: false }),
      ] } };
    });
    await store.send('提问');
    pending.resolve(history([
      row(1, '提问', 'user', { clientMessageId }),
      row(2, '仍在处理中', 'assistant', { clientMessageId, pending: true }),
    ]));
    await reading;
    expect(store.messages[1].content).toBe('已完成');
    expect(store.messages[1].pending).toBe(false);
  });

  test('does not recover an automatic operation while its chat is still pending, then resumes recovery after interruption', async () => {
    expect(getToolExecutionState([
      { tool: 'clone_material_and_bom', result: { success: true, executed: true } },
      { tool: 'clone_material_and_bom', result: { type: 'operation_pending', success: false, executed: false } },
    ])).toMatchObject({ code: 'processing', label: '处理中' });
    const store = useAiAgentStore();
    const active = row(2, 'AI仍在处理这条提问', 'assistant', {
      pending: true, clientMessageId: B, toolUsed: 'clone_material_and_bom',
      toolResult: { operationId: A, success: false, executed: false, type: 'operation_recovery' },
    });
    aiAgentApi.getHistory.mockResolvedValueOnce(history([active]));
    aiAgentApi.getOperation.mockResolvedValue({ data: {
      reply: '物料及BOM草稿已创建', toolUsed: 'clone_material_and_bom', toolResult: {
        operationId: A, success: true, executed: true, type: 'material_cloned',
        data: { newMaterial: { id: 17433, code: '105224371' }, bomId: 5127 },
      },
    } });
    await store.loadHistory();
    await store.restoreOperations();
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
    expect(store.messages[0].pending).toBe(true);
    aiAgentApi.getHistory.mockResolvedValueOnce(history([{ ...active, pending: false, failed: true }]));
    await store.loadHistory();
    await store.restoreOperations();
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1);
    expect(store.messages[0].toolResult).toMatchObject({ operationId: A, executed: true });
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
  });

  test('retains a confirmed receipt over a delayed preview, while restricted responses still hide it', async () => {
    const store = useAiAgentStore();
    const confirmed = row(2, 'PR-91已创建', 'assistant', { clientMessageId: B,
      toolUsed: 'create_purchase_requisition', toolResult: { operationId: A, executed: true, success: true,
        type: 'purchase_requisition_created', data: { requisitionId: 91 } },
    });
    aiAgentApi.getHistory.mockResolvedValueOnce(history([confirmed]));
    await store.loadHistory();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([{ ...confirmed, content: '待确认', toolResult: {
      operationId: A, executed: false, type: 'mutation_preview',
    } }]));
    await store.loadHistory();
    expect(store.messages[0].content).toBe('PR-91已创建');
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
    aiAgentApi.getHistory.mockResolvedValueOnce(history([row(2, '业务内容已隐藏', 'assistant', {
      clientMessageId: B, restricted: true,
    })]));
    await store.loadHistory();
    expect(store.messages[0].content).toBe('业务内容已隐藏');
    expect(store.receiptLogs).toEqual([]);
  });

  test('keeps failed or unreadable legacy imports and preserves other accounts keys', async () => {
    const original = JSON.stringify([{ role: 'assistant', content: '必须保留' }]);
    localStorage.setItem('erp_ai_chat_history_1', original);
    localStorage.setItem('erp_ai_chat_history_fullscreen_1', '{bad');
    localStorage.setItem('erp_ai_chat_history_2', 'other account');
    aiAgentApi.importHistory.mockRejectedValueOnce(new Error('迁移失败'));
    const store = useAiAgentStore();
    await store.loadHistory();
    expect(localStorage.getItem('erp_ai_chat_history_1')).toBe(original);
    expect(localStorage.getItem('erp_ai_chat_history_fullscreen_1')).toBe('{bad');
    expect(localStorage.getItem('erp_ai_chat_history_2')).toBe('other account');
    expect(store.historyError).toContain('迁移失败');
  });

  test('removes only the successfully imported unchanged account copy', async () => {
    const pending = deferred();
    const original = JSON.stringify([{ id: 1, role: 'assistant', content: '旧记录', confirmationToken: TOKEN }]);
    localStorage.setItem('erp_ai_chat_history_1', original);
    localStorage.setItem('erp_ai_chat_history_2', 'other');
    aiAgentApi.importHistory.mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    const reading = store.loadHistory();
    expect(localStorage.getItem('erp_ai_chat_history_1')).toBe(original);
    expect(JSON.stringify(aiAgentApi.importHistory.mock.calls[0][0])).not.toContain(TOKEN);
    pending.resolve({ data: { imported: 1, skipped: 0 } });
    await reading;
    expect(localStorage.getItem('erp_ai_chat_history_1')).toBeNull();
    expect(localStorage.getItem('erp_ai_chat_history_2')).toBe('other');
  });

  test('retains a legacy copy appended by an old tab while its import is pending', async () => {
    const pending = deferred();
    localStorage.setItem('erp_ai_chat_history_1', JSON.stringify([{ role: 'assistant', content: '第一条' }]));
    aiAgentApi.importHistory.mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    const reading = store.loadHistory();
    const updated = JSON.stringify([{ role: 'assistant', content: '第一条' }, { role: 'assistant', content: '第二条' }]);
    localStorage.setItem('erp_ai_chat_history_1', updated);
    pending.resolve({ data: { imported: 1, skipped: 0 } });
    await reading;
    expect(localStorage.getItem('erp_ai_chat_history_1')).toBe(updated);
  });

  test('imports legacy operation references once, then derives recovery from server history', async () => {
    const key = 'erp-ai-operation:records:1:old-session';
    sessionStorage.setItem('erp-ai-operation:session', JSON.stringify({ userId: '1', nonce: 'old-session' }));
    sessionStorage.setItem(key, JSON.stringify([A, B]));
    const safe = row(2, '原预览', 'assistant', { toolUsed: 'create_purchase_requisition', toolResult: {
      type: 'operation_recovery', operationId: A, message: '待核对',
    } });
    aiAgentApi.getHistory.mockResolvedValueOnce(history([safe]));
    aiAgentApi.getOperation.mockResolvedValueOnce({ data: { reply: '待确认', toolUsed: 'create_purchase_requisition',
      toolResult: { success: true, type: 'mutation_preview', operationId: A, executed: false,
        requiresUserAction: true, confirmationToken: TOKEN, expiresAt: new Date(Date.now() + 60000).toISOString() },
    } });
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.restoreOperations();
    expect(aiAgentApi.importHistory.mock.calls[0][0].operationIds).toEqual([A, B]);
    expect(sessionStorage.getItem(key)).toBeNull();
    expect(aiAgentApi.getOperation).toHaveBeenCalledExactlyOnceWith(A, { signal: expect.any(AbortSignal) });
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(TOKEN);
    expect(store.messages[0].toolResult.confirmationToken).toBe(TOKEN);
  });
});
