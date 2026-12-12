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

function formatPreviewTitle(rawText) {
  const cleaned = String(rawText || '')
    .replace(/[`#*>\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '新对话';
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned;
}

function normalizeMessage(raw) {
  const id = String(raw.id || createLocalId());
  return {
    id,
    traceKey: String(raw.traceKey || raw.clientMessageId || id),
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

function normalizeSession(raw) {
  const gen = Number(raw?.generation || 1);
  return {
    generation: gen,
    title: String(raw?.title || (raw?.isDraft ? '新对话' : `历史对话 #${gen}`)),
    messageCount: Number(raw?.messageCount || 0),
    isDraft: Boolean(raw?.isDraft) || Number(raw?.messageCount || 0) === 0,
    startedAt: raw?.startedAt || new Date().toISOString(),
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

export const useAiAgentStore = defineStore('aiAgent', () => {
  const messages = ref([]);
  const sessions = ref([]);
  const sessionsLoading = ref(false);
  const activeGeneration = ref(null);
  const scrollBottomVersion = ref(0);
  const loading = ref(false);
  const historyLoading = ref(false);
  const historyLoaded = ref(false);
  const hasMore = ref(false);
  const nextCursor = ref(null);
  const error = ref('');
  const drawerVisible = ref(false);
  const ownerKey = ref('');
  const pendingActionIds = ref({});
  const deletingGenerations = ref({});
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
    sessions.value = [];
    sessionsLoading.value = false;
    activeGeneration.value = null;
    scrollBottomVersion.value = 0;
    loading.value = false;
    historyLoading.value = false;
    historyLoaded.value = false;
    hasMore.value = false;
    nextCursor.value = null;
    error.value = '';
    pendingActionIds.value = {};
    deletingGenerations.value = {};
  }

  async function loadSessions() {
    if (sessionsLoading.value) return null;
    sessionsLoading.value = true;
    try {
      const res = await aiAgentApi.listSessions({ limit: 60 });
      const data = res?.data ?? res ?? {};
      const list = Array.isArray(data.sessions) ? data.sessions.map(normalizeSession) : [];
      sessions.value = list;
      if (activeGeneration.value === null) {
        activeGeneration.value =
          Number(data.activeGeneration || data.currentGeneration) ||
          (list[0]?.generation ?? null);
      }
      return data;
    } catch {
      return null;
    } finally {
      sessionsLoading.value = false;
    }
  }

  async function ensureLoaded(currentOwnerKey = '') {
    const key = String(currentOwnerKey || '');
    if (key && ownerKey.value && ownerKey.value !== key) {
      reset();
    }
    ownerKey.value = key;
    if (historyLoaded.value) {
      scrollBottomVersion.value += 1;
      if (sessions.value.length === 0 && !sessionsLoading.value) {
        void loadSessions();
      }
      return;
    }
    if (historyLoading.value) return;
    await loadSessions();
    await loadHistory({ append: false, generation: activeGeneration.value });
  }

  async function loadHistory({ append = false, generation = null } = {}) {
    if (historyLoading.value) return;
    historyLoading.value = true;
    error.value = '';
    const targetGen =
      generation !== null && generation !== undefined
        ? Number(generation)
        : activeGeneration.value;

    try {
      const params = { limit: 40 };
      if (Number.isFinite(targetGen) && targetGen > 0) {
        params.generation = targetGen;
      }
      if (append && nextCursor.value) {
        params.beforeId = nextCursor.value;
      }
      const res = await aiAgentApi.getHistory(params);
      const data = res?.data ?? res ?? {};
      const rows = Array.isArray(data.messages) ? data.messages.map(normalizeMessage) : [];
      if (data.generation) {
        activeGeneration.value = Number(data.generation);
      }
      if (append) {
        const existingIds = new Set(messages.value.map((m) => m.id));
        const older = rows.filter((m) => !existingIds.has(m.id));
        messages.value = [...older, ...messages.value];
      } else {
        messages.value = rows;
        scrollBottomVersion.value += 1;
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

  async function selectSession(generation) {
    const target = Number(generation);
    if (!Number.isFinite(target) || target <= 0) return;
    if (target === activeGeneration.value && historyLoaded.value) {
      scrollBottomVersion.value += 1;
      return;
    }
    if (loading.value) {
      stopGeneration();
    }
    activeGeneration.value = target;
    error.value = '';
    const matched = sessions.value.find((s) => s.generation === target);
    if (matched?.isDraft && matched.messageCount === 0) {
      messages.value = [];
      hasMore.value = false;
      nextCursor.value = null;
      historyLoaded.value = true;
      scrollBottomVersion.value += 1;
      return;
    }
    await loadHistory({ append: false, generation: target });
  }

  async function startNewSession() {
    if (loading.value) {
      stopGeneration();
    }
    const res = await aiAgentApi.createSession();
    const data = res?.data ?? res ?? {};
    const nextGen =
      Number(data.generation) ||
      Math.max(0, ...sessions.value.map((s) => Number(s.generation || 0))) + 1;

    const draftSession = normalizeSession({
      generation: nextGen,
      title: '新对话',
      messageCount: 0,
      isDraft: true,
      startedAt: data.startedAt || new Date().toISOString(),
      updatedAt: data.updatedAt || new Date().toISOString(),
    });

    sessions.value = [
      draftSession,
      ...sessions.value.filter((s) => s.generation !== nextGen && !(s.isDraft && s.messageCount === 0)),
    ];
    activeGeneration.value = nextGen;
    messages.value = [];
    hasMore.value = false;
    nextCursor.value = null;
    error.value = '';
    historyLoaded.value = true;
    scrollBottomVersion.value += 1;
    return draftSession;
  }

  async function deleteSession(generation) {
    const target = Number(generation);
    if (!Number.isFinite(target) || target <= 0 || deletingGenerations.value[target]) {
      return false;
    }
    if (loading.value && activeGeneration.value === target) {
      stopGeneration();
    }
    deletingGenerations.value = { ...deletingGenerations.value, [target]: true };
    try {
      const res = await aiAgentApi.deleteSession(target);
      const data = res?.data ?? res ?? {};
      const wasActive = activeGeneration.value === target;
      sessions.value = sessions.value.filter((s) => s.generation !== target);

      if (wasActive) {
        if (sessions.value.length > 0) {
          const nextSession = sessions.value[0];
          activeGeneration.value = nextSession.generation;
          if (nextSession.isDraft && nextSession.messageCount === 0) {
            messages.value = [];
            hasMore.value = false;
            nextCursor.value = null;
            historyLoaded.value = true;
            scrollBottomVersion.value += 1;
          } else {
            await loadHistory({ append: false, generation: nextSession.generation });
          }
        } else {
          activeGeneration.value = Number(data.activeGeneration) || null;
          messages.value = [];
          hasMore.value = false;
          nextCursor.value = null;
          historyLoaded.value = true;
          scrollBottomVersion.value += 1;
        }
      }
      return true;
    } finally {
      const next = { ...deletingGenerations.value };
      delete next[target];
      deletingGenerations.value = next;
    }
  }

  function touchSessionLocally(gen, firstText, deltaCount = 2) {
    if (!Number.isFinite(gen) || gen <= 0) return;
    const nowIso = new Date().toISOString();
    const existing = sessions.value.find((s) => s.generation === gen);
    const updated = existing
      ? {
          ...existing,
          title:
            existing.isDraft || existing.messageCount === 0 || existing.title === '新对话'
              ? formatPreviewTitle(firstText)
              : existing.title,
          messageCount: existing.messageCount + deltaCount,
          isDraft: false,
          updatedAt: nowIso,
        }
      : normalizeSession({
          generation: gen,
          title: formatPreviewTitle(firstText),
          messageCount: deltaCount,
          isDraft: false,
          startedAt: nowIso,
          updatedAt: nowIso,
        });
    sessions.value = [updated, ...sessions.value.filter((s) => s.generation !== gen)];
  }

  async function sendMessage(rawText) {
    const text = String(rawText || '').trim();
    if (!text || loading.value) return false;

    const clientMessageId = createLocalId();
    const nowIso = new Date().toISOString();
    const userMsg = normalizeMessage({
      id: clientMessageId,
      role: 'user',
      content: text,
      createdAt: nowIso,
    });
    const assistantMsg = normalizeMessage({
      id: createLocalId(),
      role: 'assistant',
      content: '',
      streaming: true,
      statusText: '正在思考分析…',
      toolSteps: [],
      pendingOperations: [],
      createdAt: nowIso,
    });

    messages.value.push(userMsg, assistantMsg);
    scrollBottomVersion.value += 1;
    const liveAssistant = messages.value[messages.value.length - 1];
    const liveUser = messages.value[messages.value.length - 2];
    const targetGen = activeGeneration.value;
    if (targetGen) {
      touchSessionLocally(targetGen, text, 2);
    }

    const controller = new AbortController();
    activeAbortController = controller;
    loading.value = true;
    error.value = '';

    try {
      const payload = { message: text, clientMessageId };
      if (Number.isFinite(targetGen) && targetGen > 0) {
        payload.generation = targetGen;
      }
      const data = await aiAgentApi.chatStream(payload, {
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
      });

      if (data?.generation) {
        activeGeneration.value = Number(data.generation);
      }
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
      void loadSessions();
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
        void loadSessions();
        return false;
      }
      const msg = extractErrorMessage(err, 'AI 服务暂时不可用，请稍后重试');
      liveAssistant.content = `处理异常：${msg}`;
      liveAssistant.failed = true;
      void loadSessions();
      return false;
    } finally {
      if (activeAbortController === controller) {
        activeAbortController = null;
      }
      loading.value = false;
    }
  }

  async function clearChat() {
    return startNewSession();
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
    sessions,
    sessionsLoading,
    activeGeneration,
    scrollBottomVersion,
    loading,
    historyLoading,
    historyLoaded,
    hasMore,
    nextCursor,
    error,
    drawerVisible,
    pendingActionIds,
    deletingGenerations,
    reset,
    stopGeneration,
    loadSessions,
    ensureLoaded,
    loadHistory,
    selectSession,
    startNewSession,
    deleteSession,
    sendMessage,
    clearChat,
    confirmSqlOperation,
    cancelSqlOperation,
  };
});

export default useAiAgentStore;
