import { beforeEach, describe, expect, test, vi } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useAiAgentStore } from '@/stores/aiAgent';
import { isAiSessionRevoked } from '@/utils/aiOperationSession';
import aiAgentApi from '@/api/aiAgent';

const state = vi.hoisted(() => ({ auth: null, generation: 1 }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }));
vi.mock('@/api/aiAgent', () => ({ default: {
  chat: vi.fn(), getHistory: vi.fn(), importHistory: vi.fn(), clearHistory: vi.fn(),
} }));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

beforeEach(() => {
  setActivePinia(createPinia());
  state.generation = 1;
  state.auth = reactive({
    user: { id: 1 },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['basedata:boms:read'],
    getSessionGeneration: () => state.generation,
  });
  aiAgentApi.chat.mockReset();
  aiAgentApi.getHistory.mockReset().mockResolvedValue({ data: { messages: [], hasMore: false, nextCursor: null, generation: 1 } });
  aiAgentApi.importHistory.mockReset().mockResolvedValue({ data: { imported: 1, skipped: 0 } });
  aiAgentApi.clearHistory.mockReset().mockResolvedValue({ data: { generation: 2 } });
});

describe('AI conversation ownership', () => {
  test('imports only this account legacy records before removing its local copy', async () => {
    localStorage.setItem('erp_ai_chat_history_1', '[{"role":"assistant","content":"旧会话"}]');
    localStorage.setItem('erp_ai_chat_history_fullscreen_2', '[]');
    localStorage.setItem('erp_ai_receipt_history_1', '[]');
    localStorage.setItem('preferred-theme', 'classic');
    const store = useAiAgentStore();
    expect(localStorage.getItem('erp_ai_chat_history_1')).not.toBeNull();
    await store.loadHistory();
    expect(localStorage.getItem('erp_ai_chat_history_1')).toBeNull();
    expect(localStorage.getItem('erp_ai_chat_history_fullscreen_2')).toBe('[]');
    expect(localStorage.getItem('erp_ai_receipt_history_1')).toBeNull();
    expect(localStorage.getItem('preferred-theme')).toBe('classic');
    const write = vi.spyOn(Storage.prototype, 'setItem');
    aiAgentApi.chat.mockResolvedValue({ data: { reply: '当前会话' } });
    await store.send('查询');
    store.clear();
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
    localStorage.removeItem('preferred-theme');
    localStorage.removeItem('erp_ai_chat_history_fullscreen_2');
  });

  test('shares one request and history across both consumers without a client supplied principal', async () => {
    const pending = deferred();
    aiAgentApi.chat.mockReturnValue(pending.promise);
    const drawer = useAiAgentStore();
    const workbench = useAiAgentStore();
    const request = drawer.send('查询库存', '操作员');
    await workbench.send('重复发送');
    expect(drawer).toBe(workbench);
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
    expect(aiAgentApi.chat.mock.calls[0][0]).toEqual({ message: '查询库存', clientMessageId: expect.any(String) });
    pending.resolve({ data: { reply: '库存为 2' } });
    await request;
    expect(workbench.messages.map((item) => item.content)).toEqual(['查询库存', '库存为 2']);
    expect(drawer.loading).toBe(false);
  });

  test.each(['account', 'permissions', 'clear'])(
    'invalidates pending results after %s changes',
    async (change) => {
      const pending = deferred();
      aiAgentApi.chat.mockReturnValue(pending.promise);
      const store = useAiAgentStore();
      const request = store.send('敏感业务数据');
      const signal = aiAgentApi.chat.mock.calls[0][1].signal;
      if (change === 'account') {
        state.generation++;
        state.auth.user = { id: 2 };
      }
      if (change === 'permissions') state.auth.permissions = [];
      if (change === 'clear') store.clear();
      expect(signal.aborted).toBe(true);
      pending.resolve({
        data: {
          reply: '旧账户数据',
          toolUsed: 'query_inventory_stock',
          toolResult: { type: 'stock', data: [1] },
        },
      });
      await request;
      expect(store.messages).toEqual([]);
      expect(store.receiptLogs).toEqual([]);
      expect(store.currentWorkbenchData).toBeNull();
    }
  );

  test('does not let an older completion change a new request state', async () => {
    const first = deferred();
    const second = deferred();
    aiAgentApi.chat.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const store = useAiAgentStore();
    const oldRequest = store.send('旧请求');
    store.clear();
    const newRequest = store.send('新请求');
    first.resolve({ data: { reply: '过时响应' } });
    await oldRequest;
    expect(store.loading).toBe(true);
    second.resolve({ data: { reply: '当前响应' } });
    await newRequest;
    expect(store.messages.map((item) => item.content)).toEqual(['新请求', '当前响应']);
  });

  test('a generation change without a reactive profile update still releases the busy state', async () => {
    const pending = deferred();
    aiAgentApi.chat.mockReturnValue(pending.promise);
    const store = useAiAgentStore();
    const request = store.send('旧会话查询');
    state.generation++;
    pending.resolve({ data: { reply: '旧会话回复' } });
    await request;
    expect(store.loading).toBe(false);
    expect(store.messages).toEqual([]);
    expect(store.currentWorkbenchData).toBeNull();
  });

  test.each(['logout', 'permissions-loading'])(
    'clears data and aborts the request after %s',
    async (reason) => {
      const pending = deferred();
      aiAgentApi.chat.mockReturnValue(pending.promise);
      const store = useAiAgentStore();
      const request = store.send('业务数据');
      if (reason === 'logout') state.auth.isAuthenticated = false;
      else state.auth.permissionsLoaded = false;
      expect(aiAgentApi.chat.mock.calls[0][1].signal.aborted).toBe(true);
      pending.resolve({ data: { reply: '迟到回复' } });
      await request;
      expect(store.messages).toEqual([]);
      expect(store.loading).toBe(false);
    }
  );

  test('explicit timeline clearing removes its derived receipts after the server confirms', async () => {
    aiAgentApi.chat.mockResolvedValue({
      data: {
        reply: '已查询',
        toolUsed: 'query_inventory_stock',
        toolResult: { success: true, data: [] },
      },
    });
    const store = useAiAgentStore();
    await store.send('库存');
    await store.clearChat();
    expect(store.messages).toEqual([]);
    expect(store.currentWorkbenchData).toBeNull();
    expect(store.receiptLogs).toEqual([]);
    store.clear();
    expect(store.receiptLogs).toEqual([]);
  });

  test('records each tool outcome separately and never fabricates a failed mutation', async () => {
    aiAgentApi.chat.mockResolvedValue({
      data: {
        reply: '部分查询未完成',
        toolUsed: 'query_inventory_stock, create_material',
        toolResult: [
          {
            tool: 'query_inventory_stock',
            args: { keyword: 'M1' },
            result: { success: true, data: [] },
          },
          {
            tool: 'create_material',
            args: { name: '材料' },
            result: { success: false, message: '没有权限' },
          },
        ],
      },
    });
    const store = useAiAgentStore();
    await store.send('查询和建档');
    expect(store.receiptLogs.map((log) => log.status)).toEqual(['completed', 'failed']);
    expect(store.receiptLogs[1].summary).toBe('没有权限');
    expect(store.receiptLogs[1].mutationDetail).toBeNull();
  });

  test('retains loaded history without sending a separate browser context', async () => {
    aiAgentApi.chat.mockResolvedValue({
      data: {
        reply: '已查询',
        toolUsed: 'query_inventory_stock',
        toolResult: { success: true, data: [] },
      },
    });
    const store = useAiAgentStore();
    for (let index = 0; index < 110; index++) await store.send(`查询${index}`);
    expect(store.messages).toHaveLength(220);
    expect(store.receiptLogs).toHaveLength(110);
    expect(aiAgentApi.chat.mock.calls.at(-1)[0]).not.toHaveProperty('history');
    expect(store.messages[0].content).toBe('查询0');
  });

  test('records pending business actions without claiming a mutation was executed', async () => {
    aiAgentApi.chat.mockResolvedValue({
      data: {
        reply: '请核对',
        toolUsed: 'create_material',
        toolResult: {
          type: 'navigation',
          executed: false,
          requiresUserAction: true,
          message: '尚未执行',
        },
      },
    });
    const store = useAiAgentStore();
    await store.send('新建物料');
    expect(store.receiptLogs[0].summary).toBe('尚未执行');
  });

  test('rejects oversized content and does not request before authentication', async () => {
    const store = useAiAgentStore();
    await expect(store.send('x'.repeat(8001))).rejects.toThrow('8000');
    state.auth.isAuthenticated = false;
    await store.send('未登录');
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
  });

  test('isAiSessionRevoked fails closed on malformed owner snapshots without throwing', () => {
    expect(isAiSessionRevoked('malformed-json', '[1,true,false]')).toBe(true);
    expect(isAiSessionRevoked('[1,true,false]', '{not-an-array}')).toBe(true);
    expect(isAiSessionRevoked('[1,true,false]', '[1,true,false]')).toBe(false);
  });
});
