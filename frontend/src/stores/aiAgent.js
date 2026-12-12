import { defineStore } from 'pinia';
import { ref } from 'vue';
import { aiAgentApi } from '@/api/aiAgent';

function extractErrorMessage(err, fallback) {
  return err?.response?.data?.message || err?.message || fallback;
}

function isAbortError(err) {
  return (
    err?.name === 'CanceledError' ||
    err?.name === 'AbortError' ||
    err?.code === 'ERR_CANCELED' ||
    err?.code === 'ABORT_ERR'
  );
}

function createLocalId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `local-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function normalizeMessage(raw) {
  return {
    id: String(raw.id || createLocalId()),
    role: raw.role === 'user' ? 'user' : 'assistant',
    content: String(raw.content || ''),
    model: raw.model || null,
    toolSteps: Array.isArray(raw.toolSteps) ? raw.toolSteps : [],
    pendingOperations: Array.isArray(raw.pendingOperations) ? raw.pendingOperations : [],
    streaming: Boolean(raw.streaming),
    statusText: raw.statusText || '',
    failed: Boolean(raw.failed),
    createdAt: raw.createdAt || new Date().toISOString(),
  };
}

export const useAiAgentStore = defineStore('aiAgent', () => {
  const messages = ref([]);
  const loading = ref(false);
  const historyLoading = ref(false);
  const historyLoaded = ref(false);
  const hasMore = ref(false);
  const nextCursor = ref(null);
  const error = ref('');
  const drawerVisible = ref(false);
  const ownerKey = ref('');
  const pendingActionIds = ref({});
  let activeAbortController = null;

  function stopGeneration() {
    if (activeAbortController) {
      activeAbortController.abort();
      activeAbortController = null;
    }
  }

  function reset() {
    stopGeneration();
    messages.value = [];
    loading.value = false;
    historyLoading.value = false;
    historyLoaded.value = false;
    hasMore.value = false;
    nextCursor.value = null;
    error.value = '';
    pendingActionIds.value = {};
  }

  async function ensureLoaded(currentOwnerKey = '') {
    const key = String(currentOwnerKey || '');
    if (key && ownerKey.value && ownerKey.value !== key) {
      reset();
    }
    ownerKey.value = key;
    if (historyLoaded.value || historyLoading.value) return;
    await loadHistory({ append: false });
  }

  async function loadHistory({ append = false } = {}) {
    if (historyLoading.value) return;
    historyLoading.value = true;
    error.value = '';
    try {
      const params = { limit: 40 };
      if (append && nextCursor.value) {
        params.beforeId = nextCursor.value;
      }
      const res = await aiAgentApi.getHistory(params);
      const data = res?.data ?? res ?? {};
      const rows = Array.isArray(data.messages) ? data.messages.map(normalizeMessage) : [];
      if (append) {
        const existingIds = new Set(messages.value.map((m) => m.id));
        const older = rows.filter((m) => !existingIds.has(m.id));
        messages.value = [...older, ...messages.value];
      } else {
        messages.value = rows;
      }
      hasMore.value = Boolean(data.hasMore);
      nextCursor.value = data.nextCursor || null;
      historyLoaded.value = true;
    } catch (err) {
      error.value = extractErrorMessage(err, '加载历史对话失败');
    } finally {
      historyLoading.value = false;
    }
  }

  async function sendMessage(rawText) {
    const text = String(rawText || '').trim();
    if (!text || loading.value) return false;

    const clientMessageId = createLocalId();
    const userMsg = normalizeMessage({
      id: clientMessageId,
      role: 'user',
      content: text,
      createdAt: new Date().toISOString(),
    });
    const assistantMsg = normalizeMessage({
      id: createLocalId(),
      role: 'assistant',
      content: '',
      streaming: true,
      statusText: '正在思考分析…',
      toolSteps: [],
      pendingOperations: [],
      createdAt: new Date().toISOString(),
    });

    messages.value.push(userMsg, assistantMsg);
    const liveAssistant = messages.value[messages.value.length - 1];
    const liveUser = messages.value[messages.value.length - 2];

    const controller = new AbortController();
    activeAbortController = controller;
    loading.value = true;
    error.value = '';

    try {
      const data = await aiAgentApi.chatStream(
        { message: text, clientMessageId },
        {
          signal: controller.signal,
          onEvent: (evt) => {
            if (!evt || typeof evt !== 'object') return;
            if (evt.type === 'round_start') {
              liveAssistant.statusText =
                evt.round > 1 ? `正在进行第 ${evt.round} 轮推理与数据核对…` : '正在思考分析…';
            } else if (evt.type === 'tool_start' && evt.step) {
              liveAssistant.statusText = `正在执行：${evt.step.title || evt.step.name}`;
              liveAssistant.toolSteps = [
                ...liveAssistant.toolSteps.filter((s) => s.id !== evt.step.id),
                { ...evt.step, running: true, ok: true },
              ];
            } else if (evt.type === 'tool_end' && evt.step) {
              const idx = liveAssistant.toolSteps.findIndex((s) => s.id === evt.step.id);
              const finishedStep = { ...evt.step, running: false };
              if (idx >= 0) {
                const nextSteps = [...liveAssistant.toolSteps];
                nextSteps[idx] = finishedStep;
                liveAssistant.toolSteps = nextSteps;
              } else {
                liveAssistant.toolSteps = [...liveAssistant.toolSteps, finishedStep];
              }
              liveAssistant.statusText = '正在整理工具结果…';
            } else if (evt.type === 'summarizing') {
              liveAssistant.statusText = '正在汇总生成报告…';
            } else if (evt.type === 'reply_chunk' && typeof evt.delta === 'string') {
              liveAssistant.statusText = '';
              liveAssistant.content += evt.delta;
            }
          },
        }
      );

      if (data?.userMessageId) {
        liveUser.id = String(data.userMessageId);
      }
      if (data?.assistantMessageId) {
        liveAssistant.id = String(data.assistantMessageId);
      }
      liveAssistant.content = data?.reply || liveAssistant.content || '已完成查询。';
      liveAssistant.model = data?.model || liveAssistant.model || null;
      if (Array.isArray(data?.toolSteps)) {
        liveAssistant.toolSteps = data.toolSteps;
      }
      if (Array.isArray(data?.pendingOperations)) {
        liveAssistant.pendingOperations = data.pendingOperations;
      }
      liveAssistant.streaming = false;
      liveAssistant.statusText = '';
      return true;
    } catch (err) {
      liveAssistant.streaming = false;
      liveAssistant.statusText = '';
      liveAssistant.toolSteps = liveAssistant.toolSteps.map((s) =>
        s.running ? { ...s, running: false, ok: false, summary: '已中断' } : s
      );
      if (isAbortError(err)) {
        liveAssistant.content = liveAssistant.content
          ? `${liveAssistant.content}\n\n*（已手动停止生成）*`
          : '已停止本次生成。';
        liveAssistant.failed = true;
        return false;
      }
      const msg = extractErrorMessage(err, 'AI 服务暂时不可用，请稍后重试');
      liveAssistant.content = `处理异常：${msg}`;
      liveAssistant.failed = true;
      return false;
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      loading.value = false;
    }
  }

  async function clearChat() {
    if (loading.value) {
      stopGeneration();
    }
    await aiAgentApi.clearHistory();
    messages.value = [];
    hasMore.value = false;
    nextCursor.value = null;
    error.value = '';
    return true;
  }

  function updateOperationInMessages(operationId, patch) {
    for (const msg of messages.value) {
      if (!Array.isArray(msg.pendingOperations)) continue;
      for (const op of msg.pendingOperations) {
        if (op.operationId === operationId) {
          Object.assign(op, patch);
        }
      }
    }
  }

  async function confirmSqlOperation(op) {
    if (!op?.operationId || pendingActionIds.value[op.operationId]) return null;
    pendingActionIds.value = { ...pendingActionIds.value, [op.operationId]: 'confirming' };
    try {
      const res = await aiAgentApi.confirmOperation(op.operationId, op.confirmationToken);
      const data = res?.data ?? res ?? {};
      updateOperationInMessages(op.operationId, {
        status: data.status || 'completed',
        result: data,
        confirmationToken: undefined,
      });
      return data;
    } finally {
      const next = { ...pendingActionIds.value };
      delete next[op.operationId];
      pendingActionIds.value = next;
    }
  }

  async function cancelSqlOperation(op) {
    if (!op?.operationId || pendingActionIds.value[op.operationId]) return null;
    pendingActionIds.value = { ...pendingActionIds.value, [op.operationId]: 'cancelling' };
    try {
      const res = await aiAgentApi.cancelOperation(op.operationId);
      const data = res?.data ?? res ?? {};
      updateOperationInMessages(op.operationId, {
        status: 'cancelled',
        result: data,
        confirmationToken: undefined,
      });
      return data;
    } finally {
      const next = { ...pendingActionIds.value };
      delete next[op.operationId];
      pendingActionIds.value = next;
    }
  }

  return {
    messages,
    loading,
    historyLoading,
    historyLoaded,
    hasMore,
    nextCursor,
    error,
    drawerVisible,
    pendingActionIds,
    reset,
    stopGeneration,
    ensureLoaded,
    loadHistory,
    sendMessage,
    clearChat,
    confirmSqlOperation,
    cancelSqlOperation,
  };
});

export default useAiAgentStore;
