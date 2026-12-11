import { defineStore } from 'pinia';
import { ref } from 'vue';
import { aiAgentApi } from '@/api/aiAgent';

function extractErrorMessage(err, fallback) {
  return err?.response?.data?.message || err?.message || fallback;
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

  function reset() {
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
    messages.value.push(userMsg);
    loading.value = true;
    error.value = '';

    try {
      const res = await aiAgentApi.chat({
        message: text,
        clientMessageId,
      });
      const data = res?.data ?? res ?? {};
      if (data.userMessageId) {
        userMsg.id = String(data.userMessageId);
      }
      messages.value.push(
        normalizeMessage({
          id: data.assistantMessageId || createLocalId(),
          role: 'assistant',
          content: data.reply || '已完成查询。',
          model: data.model || null,
          toolSteps: data.toolSteps || [],
          pendingOperations: data.pendingOperations || [],
          createdAt: new Date().toISOString(),
        })
      );
      return true;
    } catch (err) {
      const msg = extractErrorMessage(err, 'AI 服务暂时不可用，请稍后重试');
      messages.value.push(
        normalizeMessage({
          id: createLocalId(),
          role: 'assistant',
          content: `处理异常：${msg}`,
          failed: true,
          createdAt: new Date().toISOString(),
        })
      );
      return false;
    } finally {
      loading.value = false;
    }
  }

  async function clearChat() {
    if (loading.value) return false;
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
    ensureLoaded,
    loadHistory,
    sendMessage,
    clearChat,
    confirmSqlOperation,
    cancelSqlOperation,
  };
});

export default useAiAgentStore;
