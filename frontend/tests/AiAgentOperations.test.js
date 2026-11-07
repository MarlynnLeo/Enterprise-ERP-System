import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { reactive } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { useAiAgentStore } from '@/stores/aiAgent';
import aiAgentApi from '@/api/aiAgent';
import { isAiOperationNotExecuted, isAiOperationReceipt } from '@/utils/aiOperationProtocol';
import { mergeAiHistoryMessages } from '@/utils/aiHistory';
import { getToolExecutionState } from '@/utils/aiAgentPresentation';

const state = vi.hoisted(() => ({ auth: null, generation: 1 }));
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }));
vi.mock('@/api/aiAgent', () => ({
  default: {
    chat: vi.fn(),
    confirmOperation: vi.fn(),
    getOperation: vi.fn(),
    getHistory: vi.fn(),
    importHistory: vi.fn(),
    clearHistory: vi.fn(),
  },
}));
const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const TOKEN = 'a'.repeat(64);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
};
const preview = (operationId = A) => ({
  success: true,
  type: 'mutation_preview',
  executed: false,
  requiresUserAction: true,
  operationId,
  confirmationToken: TOKEN,
  expiresAt: new Date(Date.now() + 60000).toISOString(),
  message: '待确认：创建采购申请草稿',
  targetRoute: '/purchase/requisitions',
  data: { material: { code: 'M-1', name: '审计用零件' }, quantity: 3, status: 'draft' },
});
const finalReceipt = (operationId = A) => ({
  success: true,
  type: 'purchase_requisition_created',
  executed: true,
  requiresUserAction: true,
  operationId,
  message: '已创建采购申请草稿，请核对并提交',
  targetRoute: '/purchase/requisitions',
  data: {
    requisitionId: 42,
    requisitionNumber: 'PR-42',
    status: 'draft',
    items: [{ quantity: 3 }],
  },
});
const notExecutedReceipt = (operationId = A) => ({
  success: false,
  type: 'operation_not_executed',
  code: 'OPERATION_NOT_EXECUTED',
  executed: false,
  requiresUserAction: false,
  transactionCommitted: false,
  operationId,
  message: '原操作未提交，请重新发送新增或修改请求',
});
const response = (result) => ({
  data: {
    reply: result.message,
    toolUsed: 'create_purchase_requisition',
    toolArgs: { materialKeyword: 'M-1', quantity: 3 },
    toolResult: result,
  },
});
const historyMessage = (operationId = A) => ({
  id: `history:${operationId}`,
  role: 'assistant',
  content: '原操作结果待核实',
  time: '10:00',
  toolUsed: 'create_purchase_requisition',
  toolResult: { type: 'operation_recovery', operationId, message: '原操作结果待核实' },
});
const historyResponse = (messages = []) => ({
  data: { messages, hasMore: false, nextCursor: null, generation: 0 },
});
const operationError = (code, operationId = A, transactionCommitted = false) =>
  Object.assign(new Error(`本次操作未完成：${code}`), {
    response: { data: { errorCode: code, data: { operationId, transactionCommitted } } },
  });

beforeEach(() => {
  sessionStorage.clear();
  setActivePinia(createPinia());
  state.generation = 1;
  state.auth = reactive({
    user: { id: 1, realName: '操作员' },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['purchase:requisitions:create'],
    getSessionGeneration: () => state.generation,
  });
  vi.resetAllMocks();
  aiAgentApi.chat.mockResolvedValue(response(preview()));
  aiAgentApi.getHistory.mockResolvedValue(historyResponse());
  aiAgentApi.importHistory.mockResolvedValue({ data: { imported: 1, skipped: 0 } });
  aiAgentApi.clearHistory.mockResolvedValue({ data: { generation: 1 } });
});
afterEach(() => useAiAgentStore().$dispose());

describe('desktop AI mutation lifecycle', () => {
  test('a completed automatic draft updates the conversation without a confirmation request', async () => {
    aiAgentApi.chat.mockResolvedValueOnce(response(finalReceipt()));
    const store = useAiAgentStore();
    await store.send('创建申请');
    expect(store.messages[1].toolResult).toEqual(finalReceipt());
    expect(store.receiptLogs[0].statusLabel).toBe('已保存，待提交');
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
  });

  test('a definite nonexecution receipt ends automatic recovery and prevents confirmation', async () => {
    aiAgentApi.getOperation.mockResolvedValueOnce(response(notExecutedReceipt()));
    const store = useAiAgentStore();
    store.messages = [historyMessage()];
    await store.restoreOperations();
    expect(store.messages[0].toolResult).toEqual(notExecutedReceipt());
    expect(store.operationStates[A]).toMatchObject({
      outcome: 'rejected',
      errorCode: 'OPERATION_NOT_EXECUTED',
      busy: false,
    });
    expect(store.messages[0].content).toContain('原操作未提交');
    expect(JSON.stringify(store.messages)).not.toContain(TOKEN);
    await store.restoreOperations();
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1);
    await expect(store.confirmOperation(A)).rejects.toThrow('原操作未提交');
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
  });

  test('a final nonexecution loaded from history does not schedule operation recovery', async () => {
    const store = useAiAgentStore();
    store.messages = [
      {
        ...historyMessage(),
        content: notExecutedReceipt().message,
        toolResult: notExecutedReceipt(),
      },
    ];
    await store.restoreOperations();
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
  });

  test.each([
    { success: true },
    { executed: true },
    { transactionCommitted: null },
    { requiresUserAction: true },
    { operationId: B },
    { type: 'mutation_preview' },
    { code: 'OPERATION_FAILED' },
    { confirmationToken: TOKEN },
    { expiresAt: new Date().toISOString() },
  ])('rejects an inconsistent terminal nonexecution credential or identity: %p', (override) => {
    const result = { ...notExecutedReceipt(), ...override };
    expect(isAiOperationNotExecuted(result, A)).toBe(false);
    expect(isAiOperationReceipt(result, A)).toBe(false);
  });

  test('stale unknown history cannot replace a durable nonexecution result', () => {
    const final = {
      ...historyMessage(),
      pending: false,
      toolResult: notExecutedReceipt(),
      content: notExecutedReceipt().message,
    };
    expect(mergeAiHistoryMessages([final], [historyMessage()])).toEqual([final]);
    expect(
      mergeAiHistoryMessages([final], [{ ...historyMessage(), toolResult: undefined }])
    ).toEqual([final]);
    const restricted = {
      ...historyMessage(),
      restricted: true,
      toolResult: undefined,
      content: '无权查看',
    };
    expect(mergeAiHistoryMessages([final], [restricted])).toEqual([restricted]);
  });

  test('distinguishes uncertain automatic outcomes from durable nonexecution', () => {
    expect(
      getToolExecutionState({
        success: false,
        code: 'ECONNRESET',
        operationId: A,
        transactionCommitted: null,
      })
    ).toMatchObject({ code: 'returned', label: '执行结果待核实' });
    expect(
      getToolExecutionState(notExecutedReceipt(), { [A]: { outcome: 'unknown' } })
    ).toMatchObject({ code: 'failed', label: '未执行' });
  });

  test('keeps previews in the live session and excludes credentials and client history from chat requests', async () => {
    const store = useAiAgentStore();
    await store.send('创建申请');
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    expect(store.receiptLogs[0].statusLabel).toBe('待确认，尚未执行');
    expect(store.receiptLogs[0].mutationDetail).toBeNull();
    const persisted = JSON.stringify({ ...sessionStorage });
    for (const secret of [A, TOKEN, 'confirmationToken', 'quantity', '审计用零件']) {
      expect(persisted).not.toContain(secret);
    }
    aiAgentApi.chat.mockResolvedValueOnce({ data: { reply: '查询完成' } });
    await store.send('再查询');
    const payload = aiAgentApi.chat.mock.calls[1][0];
    expect(payload).toEqual({ message: '再查询', clientMessageId: expect.any(String) });
    expect(payload.clientMessageId).toMatch(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
    expect(payload).not.toHaveProperty('history');
    expect(payload).not.toHaveProperty('userId');
    expect(JSON.stringify(payload)).not.toContain(TOKEN);
  });

  test('coalesces confirmation across consumers and replaces its message, workbench and log', async () => {
    const store = useAiAgentStore();
    await store.send('创建申请');
    const logId = store.receiptLogs[0].id;
    const request = deferred();
    aiAgentApi.confirmOperation.mockReturnValue(request.promise);
    const first = store.confirmOperation(A);
    const second = useAiAgentStore().confirmOperation(A);
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledExactlyOnceWith(A, TOKEN, {
      signal: expect.any(AbortSignal),
    });
    expect(store.operationStates[A].busy).toBe(true);
    request.resolve(response(finalReceipt()));
    await Promise.all([first, second]);
    expect(store.messages).toHaveLength(2);
    expect(store.messages[1].toolResult.executed).toBe(true);
    expect(store.currentWorkbenchData.result).toEqual(finalReceipt());
    expect(store.receiptLogs).toHaveLength(1);
    expect(store.receiptLogs[0].id).toBe(logId);
    expect(store.receiptLogs[0].operationId).toBe(A);
    expect(store.receiptLogs[0].mutationDetail.target).toBe('PR-42');
    expect(JSON.stringify(store.messages)).not.toContain(TOKEN);
    expect(store.operationStates[A].busy).toBe(false);
    await store.confirmOperation(A);
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1);
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
  });

  test('updates only the matching item of a multi-tool preview without duplicating other receipts', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: '两项待确认',
        toolUsed: 'create_purchase_requisition, create_purchase_requisition',
        toolResult: [A, B].map((id) => ({
          tool: 'create_purchase_requisition',
          args: { quantity: 3 },
          result: preview(id),
        })),
      },
    });
    const store = useAiAgentStore();
    await store.send('创建两份申请');
    const logIds = store.receiptLogs.map((entry) => entry.id);
    aiAgentApi.confirmOperation.mockResolvedValueOnce(response(finalReceipt(A)));
    await store.confirmOperation(A);
    expect(store.messages[1].toolResult[0].result.executed).toBe(true);
    expect(store.messages[1].toolResult[1].result).toMatchObject({
      operationId: B,
      type: 'mutation_preview',
      confirmationToken: TOKEN,
      executed: false,
    });
    expect(store.currentWorkbenchData.result).toEqual(store.messages[1].toolResult);
    expect(store.receiptLogs.map((entry) => entry.id)).toEqual(logIds);
    expect(store.receiptLogs.map((entry) => entry.status)).toEqual(['draft', 'confirmation']);
    aiAgentApi.getOperation.mockResolvedValueOnce(response(finalReceipt(A)));
    await store.recoverOperation(A);
    expect(store.messages).toHaveLength(2);
    expect(store.receiptLogs).toHaveLength(2);
  });

  test('uses the complete saved reply for mixed results without revoking another preview token', async () => {
    const stock = {
      tool: 'query_inventory_stock',
      result: { success: true, data: [{ materialCode: 'PART', quantity: 42, unit: '米' }] },
    };
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: 'PART 库存 42 米，两项旧预览待确认',
        toolUsed: 'query_inventory_stock, create_purchase_requisition, create_purchase_requisition',
        toolResult: [
          stock,
          ...[A, B].map((id) => ({ tool: 'create_purchase_requisition', result: preview(id) })),
        ],
      },
    });
    const store = useAiAgentStore();
    await store.send('查库存并创建两项申请');
    const savedReply = 'PART 库存 42 米。PR-42 已保存草稿，第二项申请仍待确认。';
    aiAgentApi.confirmOperation.mockResolvedValueOnce({
      data: {
        ...response(finalReceipt()).data,
        historyUpdate: {
          generation: 0,
          messages: [
            {
              id: '72',
              role: 'assistant',
              clientMessageId: store.messages[1].clientMessageId,
              content: savedReply,
              toolResult: [
                stock,
                { tool: 'create_purchase_requisition', result: finalReceipt() },
                {
                  tool: 'create_purchase_requisition',
                  result: { ...preview(B), confirmationToken: undefined },
                },
              ],
            },
          ],
        },
      },
    });
    await store.confirmOperation(A);
    expect(store.messages[1].content).toBe(savedReply);
    expect(store.messages[1].toolResult[1].result.executed).toBe(true);
    expect(store.messages[1].toolResult[2].result.confirmationToken).toBe(TOKEN);
    expect(store.currentWorkbenchData.result).toEqual(store.messages[1].toolResult);
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
  });

  test.each([undefined, { generation: 0, messages: null }])(
    'retains query facts when the receipt has no usable history projection (%j)',
    async (historyUpdate) => {
      aiAgentApi.chat.mockResolvedValueOnce({
        data: {
          reply: 'PART 库存 42 米，采购申请原预览',
          toolUsed: 'query_inventory_stock, create_purchase_requisition',
          toolResult: [
            {
              tool: 'query_inventory_stock',
              result: { success: true, data: [{ quantity: 42, unit: '米' }] },
            },
            { tool: 'create_purchase_requisition', result: preview() },
          ],
        },
      });
      const store = useAiAgentStore();
      await store.send('查询并创建申请');
      const receipt = {
        data: {
          ...response(finalReceipt()).data,
          reply: '采购申请 PR-42 已保存为草稿',
          historyUpdate,
        },
      };
      aiAgentApi.confirmOperation.mockResolvedValueOnce(receipt);
      aiAgentApi.getOperation.mockResolvedValueOnce(receipt);
      await store.confirmOperation(A);
      await store.recoverOperation(A);
      expect(store.messages[1].content).toContain('PART 库存 42 米');
      expect(store.messages[1].content).toContain('最新操作结果：');
      expect(store.messages[1].content.match(/PR-42/g)).toHaveLength(1);
      expect(store.messages[1].toolResult[1].result.executed).toBe(true);
    }
  );

  test('does not regress a completed sibling when confirmation projections arrive out of order', async () => {
    const stock = {
      tool: 'query_inventory_stock',
      result: { success: true, data: [{ quantity: 42 }] },
    };
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: 'PART 库存 42，两项待确认',
        toolUsed: 'query_inventory_stock, create_purchase_requisition, create_purchase_requisition',
        toolResult: [
          stock,
          ...[A, B].map((id) => ({ tool: 'create_purchase_requisition', result: preview(id) })),
        ],
      },
    });
    const store = useAiAgentStore();
    await store.send('查询并创建两项');
    const first = deferred(),
      second = deferred();
    aiAgentApi.confirmOperation
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const a = store.confirmOperation(A),
      b = store.confirmOperation(B);
    const projection = (content, results) => ({
      generation: 0,
      messages: [
        {
          id: '2',
          role: 'assistant',
          clientMessageId: store.messages[1].clientMessageId,
          content,
          toolResult: [
            stock,
            ...results.map((result) => ({ tool: 'create_purchase_requisition', result })),
          ],
        },
      ],
    });
    second.resolve({
      data: {
        ...response(finalReceipt(B)).data,
        reply: 'B 已保存',
        historyUpdate: projection('PART 库存 42；A 与 B 均已保存', [
          finalReceipt(A),
          finalReceipt(B),
        ]),
      },
    });
    await b;
    first.resolve({
      data: {
        ...response(finalReceipt(A)).data,
        reply: 'A 已保存',
        historyUpdate: projection('PART 库存 42；A 已保存，B 旧预览待确认', [
          finalReceipt(A),
          preview(B),
        ]),
      },
    });
    await a;
    expect(store.messages[1].content).toContain('PART 库存 42');
    expect(store.messages[1].content).not.toContain('B 旧预览待确认');
    expect(store.messages[1].toolResult.slice(1).every((item) => item.result.executed)).toBe(true);
  });

  test('refreshes the new timeline instead of resurrecting a receipt after another surface cleared it', async () => {
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.send('创建旧申请');
    aiAgentApi.getHistory.mockResolvedValueOnce({
      data: {
        generation: 1,
        hasMore: false,
        nextCursor: null,
        messages: [{ id: '91', role: 'assistant', content: '另一端清空后保存的新答复' }],
      },
    });
    aiAgentApi.confirmOperation.mockResolvedValueOnce({
      data: { ...response(finalReceipt()).data, historyUpdate: { generation: 1, messages: [] } },
    });
    await store.confirmOperation(A);
    await store.loadHistory();
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0].content).toBe('另一端清空后保存的新答复');
    expect(store.messages.some((message) => message.id === `operation:${A}`)).toBe(false);
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
  });

  test('keeps old receipts and operation state cleared even if the new timeline read fails', async () => {
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.send('创建旧申请');
    const refresh = deferred();
    aiAgentApi.getHistory.mockReturnValueOnce(refresh.promise);
    aiAgentApi.confirmOperation.mockResolvedValueOnce({
      data: { ...response(finalReceipt()).data, historyUpdate: { generation: 1, messages: [] } },
    });
    await store.confirmOperation(A);
    const current = store.loadHistory();
    refresh.reject(new Error('历史暂时不可用'));
    await current;
    expect(store.messages).toEqual([]);
    expect(store.receiptLogs).toEqual([]);
    expect(store.operationStates).toEqual({});
    expect(store.currentWorkbenchData).toBeNull();
    expect(store.historyError).toBe('历史暂时不可用');
  });

  test('recovers a lost confirmation response through GET of the original operation', async () => {
    const store = useAiAgentStore();
    await store.send('创建申请');
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('确认响应丢失'));
    aiAgentApi.getOperation.mockResolvedValueOnce(response(finalReceipt()));
    await store.confirmOperation(A);
    expect(aiAgentApi.getOperation).toHaveBeenCalledExactlyOnceWith(A, {
      signal: expect.any(AbortSignal),
    });
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
    expect(store.messages[1].toolResult.executed).toBe(true);
    expect(store.operationStates[A].error).toBe('');
    expect(store.receiptLogs).toHaveLength(1);
  });

  test('keeps loaded multi-tool history actionable after more than sixty live messages', async () => {
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: '两项待确认',
        toolUsed: 'create_purchase_requisition, create_purchase_requisition',
        toolResult: [A, B].map((id) => ({
          tool: 'create_purchase_requisition',
          args: { quantity: 3 },
          result: preview(id),
        })),
      },
    });
    const store = useAiAgentStore();
    await store.send('创建两项申请');
    aiAgentApi.chat.mockResolvedValue({ data: { reply: '普通查询回复' } });
    for (let index = 0; index < 31; index++) await store.send(`普通查询${index}`);
    expect(JSON.stringify(store.messages)).toContain(A);
    expect(store.currentWorkbenchData.result[0].result.operationId).toBe(A);
    aiAgentApi.confirmOperation
      .mockResolvedValueOnce(response(finalReceipt(A)))
      .mockResolvedValueOnce(response(finalReceipt(B)));
    await store.confirmOperation(A);
    expect(store.currentWorkbenchData.result[0].result.executed).toBe(true);
    expect(store.currentWorkbenchData.result[1].result.executed).toBe(false);
    await store.confirmOperation(B);
    expect(store.currentWorkbenchData.result.every((item) => item.result.executed)).toBe(true);
    expect(store.receiptLogs).toHaveLength(2);
    expect(store.messages).toHaveLength(64);
  });

  test('retains the original preview when confirmation and result recovery both fail', async () => {
    const store = useAiAgentStore();
    await store.send('创建申请');
    aiAgentApi.confirmOperation.mockRejectedValueOnce(new Error('确认响应丢失'));
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('核对暂不可用'));
    await expect(store.confirmOperation(A)).rejects.toThrow('核对暂不可用');
    expect(store.messages[1].toolResult.type).toBe('mutation_preview');
    expect(store.messages[1].toolResult.confirmationToken).toBe(TOKEN);
    expect(store.receiptLogs[0].status).toBe('returned');
    expect(store.operationStates[A]).toMatchObject({ busy: false, error: '核对暂不可用' });
    expect(store.messages[1].toolResult.operationId).toBe(A);
    await expect(store.confirmOperation(A)).rejects.toThrow('核对暂不可用');
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1);
    aiAgentApi.getOperation.mockResolvedValueOnce(response(finalReceipt()));
    await store.recoverOperation(A);
    expect(store.receiptLogs[0].status).toBe('draft');
  });

  test('coalesces recovery of pending operation identifiers loaded from durable history', async () => {
    const store = useAiAgentStore();
    store.messages = [historyMessage()];
    const request = deferred();
    aiAgentApi.getOperation.mockReturnValueOnce(request.promise);
    const first = store.restoreOperations();
    const second = store.restoreOperations();
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1);
    request.resolve(response(preview()));
    await Promise.all([first, second]);
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0].toolResult.confirmationToken).toBe(TOKEN);
    expect(store.receiptLogs).toHaveLength(1);
    await store.restoreOperations();
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1);
    expect(aiAgentApi.chat).not.toHaveBeenCalled();
  });

  test('presents a recoverable unknown result when the restored record is temporarily unavailable', async () => {
    aiAgentApi.getOperation.mockRejectedValueOnce(new Error('网络中断'));
    const store = useAiAgentStore();
    store.messages = [historyMessage()];
    await store.restoreOperations();
    expect(store.messages[0].toolResult).toEqual({
      type: 'operation_recovery',
      operationId: A,
      message: '原操作结果待核实',
    });
    expect(store.operationStates[A].error).toBe('网络中断');
    expect(store.receiptLogs).toEqual([]);
    aiAgentApi.getOperation.mockResolvedValueOnce(response(finalReceipt()));
    await store.recoverOperation(A);
    expect(store.messages).toHaveLength(1);
    expect(store.messages[0].toolResult.executed).toBe(true);
    expect(store.receiptLogs).toHaveLength(1);
  });

  test.each(['account', 'permissions', 'clear', 'generation', 'dispose'])(
    'isolates late confirmation after %s changes',
    async (change) => {
      const store = useAiAgentStore();
      await store.send('创建申请');
      const pending = deferred();
      aiAgentApi.confirmOperation.mockReturnValueOnce(pending.promise);
      const confirming = store.confirmOperation(A);
      const signal = aiAgentApi.confirmOperation.mock.calls[0][2].signal;
      if (change === 'account') {
        state.generation++;
        state.auth.user = { id: 2 };
      }
      if (change === 'permissions') state.auth.permissions = [];
      if (change === 'clear') store.clear();
      if (change === 'generation') state.generation++;
      if (change === 'dispose') store.$dispose();
      if (change !== 'generation') expect(signal.aborted).toBe(true);
      pending.resolve(response(finalReceipt()));
      await confirming;
      expect(store.messages).toEqual([]);
      expect(store.receiptLogs).toEqual([]);
      expect(store.currentWorkbenchData).toBeNull();
      expect(store.operationStates).toEqual({});
      expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
      expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
    }
  );

  test('aborts restoration after durable conversation clearing and rejects its late receipt', async () => {
    const pending = deferred();
    aiAgentApi.getOperation.mockReturnValue(pending.promise);
    const store = useAiAgentStore();
    store.messages = [historyMessage(A), historyMessage(B)];
    const restoring = store.restoreOperations();
    const signals = aiAgentApi.getOperation.mock.calls.map((call) => call[1].signal);
    await store.clearChat();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(aiAgentApi.clearHistory).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
    pending.resolve(response(finalReceipt()));
    await restoring;
    expect(store.messages).toEqual([]);
  });

  test('rejects expired confirmation and never applies a receipt for a different identifier', async () => {
    aiAgentApi.chat.mockResolvedValueOnce(
      response({ ...preview(), expiresAt: '2000-01-01T00:00:00.000Z' })
    );
    const store = useAiAgentStore();
    await store.send('创建申请');
    await expect(store.confirmOperation(A)).rejects.toThrow('过期');
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    aiAgentApi.getOperation.mockResolvedValueOnce(response(finalReceipt(B)));
    await expect(store.recoverOperation(A)).rejects.toThrow('有效回执');
    expect(store.messages[1].toolResult.operationId).toBe(A);
    expect(store.receiptLogs[0].status).toBe('failed');
  });

  test('does not reuse another account pending operation after account revocation', async () => {
    sessionStorage.setItem('other-app:preference', 'keep');
    const store = useAiAgentStore();
    await store.send('创建申请');
    state.generation++;
    state.auth.user = { id: 2 };
    await store.restoreOperations();
    expect(store.messages).toEqual([]);
    expect(store.operationStates).toEqual({});
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
    expect(sessionStorage.getItem('other-app:preference')).toBe('keep');
  });

  test('waits for an authenticated permission snapshot before recovering identifiers', async () => {
    const store = useAiAgentStore();
    store.messages = [historyMessage()];
    state.auth.permissionsLoaded = false;
    await store.restoreOperations();
    await store.confirmOperation(A);
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
  });

  test('loads durable pending operations after initial permission hydration and clears only memory on revocation', async () => {
    aiAgentApi.getHistory.mockResolvedValue(historyResponse([historyMessage()]));
    state.auth.permissionsLoaded = false;
    const store = useAiAgentStore();
    await store.loadHistory();
    await store.restoreOperations();
    expect(aiAgentApi.getHistory).not.toHaveBeenCalled();
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
    state.auth.permissionsLoaded = true;
    aiAgentApi.getOperation.mockResolvedValueOnce(response(preview()));
    await store.loadHistory();
    await store.restoreOperations();
    expect(store.messages[0].toolResult.operationId).toBe(A);
    state.auth.permissionsLoaded = false;
    expect(store.messages).toEqual([]);
    expect(store.operationStates).toEqual({});
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
  });

  test.each(['OPERATION_EXPIRED', 'OPERATION_TARGET_CHANGED', 'OPERATION_CONFLICT'])(
    'does not revive a %s preview when GET still returns pending',
    async (code) => {
      const store = useAiAgentStore();
      await store.send('创建申请');
      aiAgentApi.confirmOperation.mockRejectedValueOnce(operationError(code));
      aiAgentApi.getOperation.mockResolvedValue(response(preview()));
      await store.confirmOperation(A);
      expect(store.messages[1].toolResult.executed).toBe(false);
      expect(store.operationStates[A]).toMatchObject({ outcome: 'rejected', errorCode: code });
      expect(store.receiptLogs[0].status).toBe('failed');
      expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
      await store.recoverOperation(A);
      await expect(store.confirmOperation(A)).rejects.toThrow(code);
      expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1);
      expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
    }
  );

  test('allows only a new explicit confirmation of the same preview after a verified rollback', async () => {
    const store = useAiAgentStore();
    await store.send('创建申请');
    aiAgentApi.confirmOperation
      .mockRejectedValueOnce(operationError('OPERATION_FAILED'))
      .mockResolvedValueOnce(response(finalReceipt()));
    aiAgentApi.getOperation.mockResolvedValueOnce(response(preview()));
    await store.confirmOperation(A);
    expect(store.operationStates[A].outcome).toBe('pending');
    expect(store.messages[1].toolResult.executed).toBe(false);
    expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1);
    await store.confirmOperation(A);
    expect(aiAgentApi.confirmOperation.mock.calls.map(([id]) => id)).toEqual([A, A]);
    expect(store.messages[1].toolResult.executed).toBe(true);
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
  });

  test.each(['UNAUTHORIZED'])(
    'clears in-memory history when confirmation reports %s',
    async (code) => {
      const store = useAiAgentStore();
      await store.send('创建申请');
      sessionStorage.setItem('other-app:preference', 'keep');
      aiAgentApi.confirmOperation.mockRejectedValueOnce(operationError(code, A, null));
      await expect(store.confirmOperation(A)).rejects.toThrow(code);
      expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
      expect(store.messages).toEqual([]);
      expect(store.receiptLogs).toEqual([]);
      expect(store.operationStates).toEqual({});
      expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
      expect(sessionStorage.getItem('other-app:preference')).toBe('keep');
    }
  );

  test.each(['FORBIDDEN', 'OPERATION_SESSION_CHANGED'])(
    'keeps this account history and disables only the operation when confirmation reports %s',
    async (code) => {
      const store = useAiAgentStore();
      await store.send('创建申请');
      aiAgentApi.confirmOperation.mockRejectedValueOnce(operationError(code, A, null));
      await expect(store.confirmOperation(A)).rejects.toThrow(code);
      expect(store.messages).toHaveLength(2);
      expect(store.messages[0].content).toBe('创建申请');
      expect(JSON.stringify(store.messages)).not.toContain(TOKEN);
      expect(store.operationStates[A]).toMatchObject({
        outcome: 'unavailable',
        errorCode: code,
        busy: false,
      });
      expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
      expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
      expect(state.auth.isAuthenticated).toBe(true);
      await expect(store.confirmOperation(A)).rejects.toThrow('操作记录不可用');
      expect(aiAgentApi.confirmOperation).toHaveBeenCalledTimes(1);
    }
  );

  test('an authentication failure cancels concurrent recovery and prevents its late business receipt', async () => {
    const pending = deferred();
    aiAgentApi.getOperation
      .mockRejectedValueOnce(operationError('UNAUTHORIZED', A, null))
      .mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    store.messages = [historyMessage(A), historyMessage(B)];
    const restoring = store.restoreOperations();
    await vi.waitFor(() =>
      expect(aiAgentApi.getOperation.mock.calls[1][1].signal.aborted).toBe(true)
    );
    pending.resolve(response(finalReceipt(B)));
    await restoring;
    expect(store.messages).toEqual([]);
    expect(store.receiptLogs).toEqual([]);
    expect(sessionStorage.getItem('erp-ai-operation:session')).toBeNull();
  });

  test('a business denial keeps other authorized operation recovery alive', async () => {
    const pending = deferred();
    aiAgentApi.getOperation
      .mockRejectedValueOnce(operationError('FORBIDDEN', A, null))
      .mockReturnValueOnce(pending.promise);
    const store = useAiAgentStore();
    store.messages = [historyMessage(A), historyMessage(B)];
    const restoring = store.restoreOperations();
    await vi.waitFor(() => expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(2));
    expect(aiAgentApi.getOperation.mock.calls[1][1].signal.aborted).toBe(false);
    pending.resolve(response(finalReceipt(B)));
    await restoring;
    expect(store.messages).toHaveLength(2);
    expect(store.messages[0]).toMatchObject({ restricted: true, toolResult: undefined });
    expect(store.messages[1].toolResult).toEqual(finalReceipt(B));
    expect(store.operationStates[B]).toMatchObject({ outcome: 'completed', busy: false });
    expect(store.receiptLogs.map((entry) => entry.operationId)).toEqual([B]);
    expect(aiAgentApi.clearHistory).not.toHaveBeenCalled();
  });

  test('removes only a missing operation and keeps other multi-tool previews intact', async () => {
    const initialResults = [A, B].map((id) => ({
      tool: 'create_purchase_requisition',
      args: { quantity: 3 },
      result: preview(id),
    }));
    const otherPreview = structuredClone(initialResults[1].result);
    aiAgentApi.chat.mockResolvedValueOnce({
      data: {
        reply: '两项待确认',
        toolUsed: 'create_purchase_requisition, create_purchase_requisition',
        toolResult: initialResults,
      },
    });
    const store = useAiAgentStore();
    await store.send('创建两份申请');
    aiAgentApi.getOperation.mockRejectedValueOnce(operationError('NOT_FOUND'));
    await expect(store.recoverOperation(A)).rejects.toThrow('NOT_FOUND');
    expect(store.operationStates[A].outcome).toBe('unavailable');
    expect(store.messages[1].toolResult[0].result).not.toHaveProperty('confirmationToken');
    expect(store.messages[1].toolResult[1].result).toEqual(otherPreview);
    expect(store.currentWorkbenchData.result).toEqual(store.messages[1].toolResult);
    expect(store.receiptLogs[0]).toMatchObject({
      status: 'failed',
      args: {},
      mutationDetail: null,
    });
    expect(store.operationStates[B]?.outcome).not.toBe('unavailable');
    await expect(store.recoverOperation(A)).rejects.toThrow('操作记录不可用');
    expect(aiAgentApi.getOperation).toHaveBeenCalledTimes(1);
  });

  test('ignores an error carrying a different identifier and rejects a credential-bearing final receipt', async () => {
    const store = useAiAgentStore();
    await store.send('创建申请');
    aiAgentApi.getOperation.mockRejectedValueOnce(operationError('NOT_FOUND', B));
    await expect(store.recoverOperation(A)).rejects.toThrow('NOT_FOUND');
    expect(store.messages[1].toolResult.type).toBe('mutation_preview');
    expect(store.operationStates[A].outcome).toBe('unknown');
    expect(store.messages[1].toolResult.operationId).toBe(A);
    aiAgentApi.getOperation.mockResolvedValueOnce(
      response({ ...finalReceipt(), confirmationToken: TOKEN })
    );
    await expect(store.recoverOperation(A)).rejects.toThrow('有效回执');
    expect(store.messages[1].toolResult.executed).toBe(false);
    expect(store.receiptLogs[0].mutationDetail).toBeNull();
  });

  test('recovers a lost preview creation response from its durable identifier without another model request', async () => {
    const store = useAiAgentStore();
    aiAgentApi.chat.mockRejectedValueOnce(operationError('OPERATION_FAILED', A, null));
    await expect(store.send('创建申请')).rejects.toThrow('OPERATION_FAILED');
    expect(store.messages[1].toolResult.type).toBe('operation_recovery');
    expect(store.messages[1].toolResult.operationId).toBe(A);
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    const recoveredPreview = preview();
    aiAgentApi.getOperation.mockResolvedValueOnce(response(recoveredPreview));
    await store.recoverOperation(A);
    expect(store.messages[1].toolResult).toEqual(recoveredPreview);
    expect(store.messages[1].failed).toBe(false);
    expect(store.receiptLogs[0].status).toBe('confirmation');
    expect(aiAgentApi.chat).toHaveBeenCalledTimes(1);
  });

  test('rejects invalid wire identifiers and confirmation credentials without issuing operation requests', async () => {
    const store = useAiAgentStore();
    await expect(store.confirmOperation('op/id')).rejects.toThrow('操作编号无效');
    await expect(store.recoverOperation('op/id')).rejects.toThrow('操作编号无效');
    aiAgentApi.chat.mockResolvedValueOnce(
      response({ ...preview(), confirmationToken: 'g'.repeat(64) })
    );
    await store.send('创建申请');
    await expect(store.confirmOperation(A)).rejects.toThrow('原始预览');
    expect(aiAgentApi.confirmOperation).not.toHaveBeenCalled();
    expect(aiAgentApi.getOperation).not.toHaveBeenCalled();
  });
});
