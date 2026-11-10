import { computed, onScopeDispose, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { useAuthStore } from './auth';
import aiAgentApi from '@/api/aiAgent';
import {
  createReceiptLogEntries,
  formatToolDisplayName,
  getToolExecutionState,
} from '@/utils/aiAgentPresentation';
import { clearAiOperationSession, isAiSessionRevoked } from '@/utils/aiOperationSession';
import {
  createAiClientMessageId,
  mergeAiHistoryMessages,
  normalizeAiHistoryMessages,
  readLegacyAiHistory,
  removeImportedLegacyAiHistory,
} from '@/utils/aiHistory';
import {
  isAiOperationId,
  isAiOperationNotExecuted,
  isAiOperationPreview,
  isAiOperationReceipt,
} from '@/utils/aiOperationProtocol';

const HISTORY_PAGE_SIZE = 60;
export const AI_MESSAGE_LIMIT = 8000;
const REJECTED_OPERATION_CODES = new Set([
  'OPERATION_EXPIRED',
  'OPERATION_TARGET_CHANGED',
  'OPERATION_CONFLICT',
  'OPERATION_NOT_EXECUTED',
]);
const REVOKED_SESSION_CODES = new Set(['UNAUTHORIZED']);
const UNAVAILABLE_OPERATION_CODES = new Set([
  'FORBIDDEN',
  'NOT_FOUND',
  'OPERATION_SESSION_CHANGED',
]);

function operationFailure(error, operationId) {
  const payload = error.response?.data;
  const matches = !payload?.data?.operationId || payload.data.operationId === operationId;
  return {
    code: matches ? payload?.errorCode || error.code || '' : '',
    message: matches
      ? error.message || '操作结果暂未核实，请再次核对原操作'
      : '未取得该操作的有效回执，请再次核对结果',
  };
}

const resultItems = (result) =>
  Array.isArray(result) ? result.map((item) => item?.result) : [result];
const operationIds = (result) =>
  resultItems(result)
    .map((item) => item?.operationId)
    .filter(isAiOperationId);
const messageTime = () =>
  new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
const replaceOperationResult = (result, operationId, data) =>
  Array.isArray(result)
    ? result.map((item) =>
        item.result?.operationId === operationId
          ? {
              tool: data.toolUsed || item.tool,
              args: data.toolArgs ?? item.args,
              result: data.toolResult,
            }
          : item
      )
    : data.toolResult;

export const useAiAgentStore = defineStore('aiAgent', () => {
  const auth = useAuthStore();
  const messages = ref([]);
  const receiptLogs = ref([]);
  const currentWorkbenchData = ref(null);
  const loading = ref(false);
  const historyLoading = ref(false);
  const historyLoaded = ref(false);
  const historyError = ref('');
  const historyHasMore = ref(false);
  const clearingHistory = ref(false);
  let historyCursor = null;
  let historyGeneration = null;
  let historyRevision = 0;
  let historyRequest;
  let clearRequest;
  const operationStates = ref({});
  const operationRequests = new Map();
  const surfaces = new Set();
  let revision = 0;
  let operationRevision = 0;
  let controller;
  let restoreRequest;
  const owner = computed(() =>
    JSON.stringify([
      auth.user?.id == null ? null : String(auth.user.id),
      auth.isAuthenticated,
      auth.permissionsLoaded,
      [...(auth.permissions || [])].sort(),
      auth.getSessionGeneration(),
    ])
  );

  function resetChat() {
    revision++;
    operationRevision++;
    controller?.abort();
    controller = undefined;
    operationRequests.forEach((request) => request.controller.abort());
    operationRequests.clear();
    operationStates.value = {};
    restoreRequest = undefined;
    loading.value = false;
    messages.value = [];
    currentWorkbenchData.value = null;
  }

  function clearReceipts() {
    receiptLogs.value = [];
    pruneOperationStates();
  }

  function clear() {
    resetChat();
    clearReceipts();
    historyRevision++;
    historyRequest?.controller.abort();
    historyRequest = undefined;
    clearRequest?.controller.abort();
    clearRequest = undefined;
    historyLoading.value = false;
    clearingHistory.value = false;
    historyLoaded.value = false;
    historyError.value = '';
    historyHasMore.value = false;
    historyCursor = null;
    historyGeneration = null;
  }

  function clearSession() {
    clearAiOperationSession();
    clear();
  }

  function attachSurface() {
    const surface = Symbol();
    surfaces.add(surface);
    return () => {
      surfaces.delete(surface);
    };
  }

  watch(
    owner,
    (current, previous) => {
      if (isAiSessionRevoked(previous, current)) clearAiOperationSession();
      // Revoke the visible account cache, then load the durable timeline when
      // a surface is ready. Permission changes never delete stored history.
      clear();
    },
    { immediate: true, flush: 'sync' }
  );
  onScopeDispose(() => {
    surfaces.clear();
    clear();
  });

  function selectWorkbench(message) {
    if (!message?.toolResult || !messages.value.includes(message)) return;
    currentWorkbenchData.value = {
      messageId: message.id,
      result: message.toolResult,
      toolUsed: message.toolUsed,
      toolArgs: message.toolArgs,
      title: formatToolDisplayName(message.toolUsed),
      timestamp: message.time,
    };
  }

  function mergeReceipts(entries) {
    const replacements = new Map(
      entries.filter((entry) => entry.operationId).map((entry) => [entry.operationId, entry])
    );
    const existingIds = new Set(
      receiptLogs.value.map((entry) => entry.operationId).filter(Boolean)
    );
    const updated = receiptLogs.value.map((entry) =>
      replacements.has(entry.operationId)
        ? { ...replacements.get(entry.operationId), id: entry.id, time: entry.time }
        : entry
    );
    const fresh = entries.filter(
      (entry) => !entry.operationId || !existingIds.has(entry.operationId)
    );
    const seen = new Set();
    receiptLogs.value = [...fresh, ...updated].filter((entry) => {
      if (!entry.operationId) return true;
      if (seen.has(entry.operationId)) return false;
      seen.add(entry.operationId);
      return true;
    });
    pruneOperationStates();
  }

  function pruneOperationStates() {
    const retained = new Set([
      ...messages.value.flatMap((message) => operationIds(message.toolResult)),
      ...receiptLogs.value.map((entry) => entry.operationId),
      ...operationIds(currentWorkbenchData.value?.result),
      ...operationRequests.keys(),
    ]);
    operationStates.value = Object.fromEntries(
      Object.entries(operationStates.value).filter(([id]) => retained.has(id))
    );
  }

  function findOperation(operationId) {
    for (const message of messages.value) {
      const result = resultItems(message.toolResult).find(
        (item) => item?.operationId === operationId
      );
      if (result) return result;
    }
    return (
      resultItems(currentWorkbenchData.value?.result).find(
        (item) => item?.operationId === operationId
      ) || null
    );
  }

  function operationHistoryUpdate(data) {
    const update = data?.historyUpdate;
    if (!Number.isSafeInteger(update?.generation) || update.generation < 0) return null;
    try {
      return {
        generation: update.generation,
        messages: normalizeAiHistoryMessages(update.messages),
      };
    } catch {
      // A malformed history projection cannot invalidate a committed receipt.
      return null;
    }
  }

  function operationReply(message, updated, operationId, data, historyUpdate) {
    const candidates = (historyUpdate?.messages || []).filter((row) => row.role === 'assistant');
    const sameMessage = (row) =>
      row.id === message.id ||
      (message.clientMessageId && row.clientMessageId === message.clientMessageId);
    const canonical =
      candidates.find(sameMessage) ||
      candidates.find((row) => operationIds(row.toolResult).includes(operationId));
    const completed = resultItems(updated).filter(
      (item) => item?.operationId && (item.executed === true || isAiOperationNotExecuted(item))
    );
    const regresses =
      canonical &&
      completed.some(
        (item) =>
          !resultItems(canonical.toolResult).some(
            (entry) =>
              entry?.operationId === item.operationId &&
              (item.executed === true ? entry.executed === true : isAiOperationNotExecuted(entry))
          )
      );
    if (canonical?.restricted)
      return {
        content: canonical.content,
        restricted: true,
        toolResult: undefined,
        toolArgs: undefined,
        toolUsed: undefined,
        operationReplyBase: undefined,
        operationReplies: undefined,
      };
    if (canonical && !regresses) {
      return {
        content: canonical.content,
        updatedAt: canonical.updatedAt,
        operationReplyBase: undefined,
        operationReplies: undefined,
      };
    }
    const replies = { ...message.operationReplies, [operationId]: data.reply };
    const current = updated
      .map((item) => replies[item.result?.operationId] || item.result?.message)
      .filter(Boolean)
      .join('\n\n');
    if (updated.every((item) => isAiOperationId(item.result?.operationId))) {
      return { content: current || message.content, operationReplies: replies };
    }
    // Preserve the original query facts if history synchronization is unavailable.
    // Label the old preview so its state is not confused with the latest receipt.
    const base = message.operationReplyBase ?? message.content;
    return {
      content: `本轮查询与原预览：\n${base}\n\n最新操作结果：\n${current}`,
      operationReplyBase: base,
      operationReplies: replies,
    };
  }

  function updateOperationResult(operationId, data, historyUpdate = null) {
    const result = data.toolResult;
    let found = false;
    messages.value = messages.value.map((message) => {
      if (!operationIds(message.toolResult).includes(operationId)) return message;
      found = true;
      if (Array.isArray(message.toolResult)) {
        const updated = replaceOperationResult(message.toolResult, operationId, data);
        return {
          ...message,
          toolResult: updated,
          toolArgs: updated.map((item) => item.args),
          toolUsed: updated.map((item) => item.tool).join(', '),
          ...operationReply(message, updated, operationId, data, historyUpdate),
        };
      }
      return {
        ...message,
        content: data.reply,
        failed: result.type === 'operation_recovery',
        toolUsed: data.toolUsed || message.toolUsed,
        toolArgs: data.toolArgs ?? message.toolArgs,
        toolResult: result,
      };
    });
    if (!found && !historyUpdate) {
      messages.value = [
        ...messages.value,
        {
          id: `operation:${operationId}`,
          role: 'assistant',
          content: data.reply,
          time: messageTime(),
          toolUsed: data.toolUsed,
          toolArgs: data.toolArgs,
          toolResult: result,
        },
      ];
    }
    const selected = messages.value.find(
      (message) => message.id === currentWorkbenchData.value?.messageId
    );
    if (selected?.restricted) {
      currentWorkbenchData.value = null;
      rebuildReceipts();
    } else if (selected) selectWorkbench(selected);
    else if (operationIds(currentWorkbenchData.value?.result).includes(operationId)) {
      // A selected workbench may outlive the bounded chat window. Update its
      // original multi-tool result even after its source message was evicted.
      const workbench = currentWorkbenchData.value;
      const updated = replaceOperationResult(workbench.result, operationId, data);
      const toolUsed = Array.isArray(updated)
        ? updated.map((item) => item.tool).join(', ')
        : data.toolUsed || workbench.toolUsed;
      currentWorkbenchData.value = {
        ...workbench,
        result: updated,
        toolUsed,
        toolArgs: Array.isArray(updated)
          ? updated.map((item) => item.args)
          : data.toolArgs || workbench.toolArgs,
        title: formatToolDisplayName(toolUsed),
      };
    } else if (!currentWorkbenchData.value) selectWorkbench(messages.value.at(-1));
  }

  function applyOperationReceipt(operationId, data) {
    if (
      !isAiOperationReceipt(data?.toolResult, operationId) ||
      typeof data.reply !== 'string' ||
      typeof data.toolUsed !== 'string' ||
      !data.toolUsed
    )
      throw new Error('未取得该操作的有效回执，请再次核对结果');
    const historyUpdate = operationHistoryUpdate(data);
    if (historyUpdate && historyGeneration !== null && historyUpdate.generation < historyGeneration)
      return data;
    const changed =
      historyUpdate && historyGeneration !== null && historyUpdate.generation > historyGeneration;
    if (changed) {
      resetChat();
      clearReceipts();
      historyRevision++;
      historyRequest?.controller.abort();
      historyRequest = undefined;
      historyLoading.value = false;
      historyLoaded.value = false;
      historyCursor = null;
      historyHasMore.value = false;
    }
    if (historyUpdate) historyGeneration = historyUpdate.generation;
    if (changed) {
      void loadHistory();
      return data;
    }
    updateOperationResult(operationId, data, historyUpdate);
    mergeReceipts(
      createReceiptLogEntries({
        ...data,
        operatorName: auth.realName || auth.user?.realName || auth.user?.username || '当前用户',
        id: `rcpt_operation:${operationId}`,
      })
    );
    return data;
  }

  function setOperationState(operationId, state) {
    operationStates.value = {
      ...operationStates.value,
      [operationId]: { ...operationStates.value[operationId], ...state },
    };
    const result = findOperation(operationId);
    if (!result) return;
    const execution = getToolExecutionState(result, operationStates.value);
    receiptLogs.value = receiptLogs.value.map((entry) =>
      entry.operationId === operationId
        ? {
            ...entry,
            status: execution.code,
            statusLabel: execution.label,
            statusTone: execution.tone,
            ...(['unknown', 'rejected', 'unavailable'].includes(
              operationStates.value[operationId].outcome
            )
              ? { summary: operationStates.value[operationId].error || execution.label }
              : {}),
          }
        : entry
    );
  }

  function showUnresolvedOperation(operationId) {
    if (findOperation(operationId)) return;
    messages.value = [
      ...messages.value,
      {
        id: `operation:${operationId}`,
        role: 'assistant',
        time: messageTime(),
        content: '原操作的结果暂未取回，请核对结果后再决定后续业务操作。',
        toolResult: { type: 'operation_recovery', operationId, message: '原操作结果待核实' },
      },
    ];
  }

  function showUnavailableOperation(
    operationId,
    message = '操作记录不可用，请重新生成并核对业务预览。'
  ) {
    updateOperationResult(operationId, {
      reply: message,
      toolUsed: '',
      toolArgs: {},
      toolResult: { type: 'operation_recovery', operationId, message },
    });
    receiptLogs.value = receiptLogs.value.map((entry) =>
      entry.operationId === operationId ? { ...entry, args: {}, mutationDetail: null } : entry
    );
  }

  function hideForbiddenOperation(operationId) {
    const affectedMessages = new Set();
    messages.value = messages.value.map((message) => {
      if (!operationIds(message.toolResult).includes(operationId)) return message;
      affectedMessages.add(message.id);
      return {
        ...message,
        content: '该记录涉及的业务权限或数据范围已变化，内容已隐藏。可按当前权限重新提问。',
        restricted: true,
        toolUsed: undefined,
        toolArgs: undefined,
        toolResult: undefined,
        operationReplyBase: undefined,
        operationReplies: undefined,
      };
    });
    if (
      affectedMessages.has(currentWorkbenchData.value?.messageId) ||
      operationIds(currentWorkbenchData.value?.result).includes(operationId)
    )
      currentWorkbenchData.value = null;
    rebuildReceipts();
  }

  function runOperation(operationId, confirm = false) {
    if (operationRequests.has(operationId)) return operationRequests.get(operationId).promise;
    if (!auth.isAuthenticated || !auth.permissionsLoaded) return Promise.resolve();
    if (!isAiOperationId(operationId)) return Promise.reject(new Error('操作编号无效'));
    if (operationStates.value[operationId]?.outcome === 'unavailable') {
      return Promise.reject(new Error('操作记录不可用，请重新生成并核对业务预览'));
    }
    const preview = findOperation(operationId);
    if (confirm) {
      if (preview?.executed === true) return Promise.resolve();
      const state = operationStates.value[operationId];
      if (['unknown', 'rejected', 'unavailable'].includes(state?.outcome)) {
        return Promise.reject(new Error(state.error || '请先核对原操作的结果'));
      }
      if (!isAiOperationPreview(preview)) {
        return Promise.reject(new Error('请先核对该操作的原始预览'));
      }
      const expires = Date.parse(preview.expiresAt);
      if (Date.now() >= expires) {
        const error = '预览已过期，请重新生成并核对';
        setOperationState(operationId, {
          outcome: 'rejected',
          errorCode: 'OPERATION_EXPIRED',
          error,
        });
        return Promise.reject(new Error(error));
      }
    }
    const request = { controller: new AbortController() };
    const requestRevision = operationRevision;
    const generation = auth.getSessionGeneration();
    const principal = owner.value;
    const ownsSession = () =>
      generation === auth.getSessionGeneration() && principal === owner.value;
    const ownsRequest = () =>
      operationRequests.get(operationId) === request && requestRevision === operationRevision;
    const isCurrent = () => ownsRequest() && !request.controller.signal.aborted && ownsSession();
    const discardIfStale = () => {
      if (ownsRequest() && !ownsSession()) clearSession();
    };
    operationRequests.set(operationId, request);
    setOperationState(operationId, {
      busy: true,
      action: confirm ? 'confirming' : 'recovering',
      error:
        operationStates.value[operationId]?.outcome === 'rejected'
          ? operationStates.value[operationId].error
          : '',
      ...(confirm ? { outcome: 'unknown' } : {}),
    });
    request.promise = (async () => {
      let confirmationFailure;
      try {
        let response;
        const options = { signal: request.controller.signal };
        if (confirm) {
          try {
            response = await aiAgentApi.confirmOperation(
              operationId,
              preview.confirmationToken,
              options
            );
          } catch (error) {
            if (!isCurrent()) {
              discardIfStale();
              return;
            }
            confirmationFailure = operationFailure(error, operationId);
            if (
              REVOKED_SESSION_CODES.has(confirmationFailure.code) ||
              UNAVAILABLE_OPERATION_CODES.has(confirmationFailure.code)
            )
              throw error;
            const rejected = REJECTED_OPERATION_CODES.has(confirmationFailure.code);
            setOperationState(operationId, {
              action: 'recovering',
              outcome: rejected ? 'rejected' : 'unknown',
              errorCode: confirmationFailure.code,
              error: confirmationFailure.message,
            });
            // A lost confirmation response is resolved through the same durable
            // operation. It never creates another chat request or preview.
            response = await aiAgentApi.getOperation(operationId, options);
          }
        } else {
          response = await aiAgentApi.getOperation(operationId, options);
        }
        if (!isCurrent()) {
          discardIfStale();
          return;
        }
        const data = response.data || response;
        applyOperationReceipt(operationId, data);
        if (!isCurrent()) return data;
        const completed = data.toolResult.executed === true;
        const notExecuted = isAiOperationNotExecuted(data.toolResult, operationId);
        const expired = !completed && Date.parse(data.toolResult.expiresAt) <= Date.now();
        const previous = operationStates.value[operationId];
        const rejected = !completed && (notExecuted || expired || previous?.outcome === 'rejected');
        const errorCode = expired
          ? 'OPERATION_EXPIRED'
          : notExecuted
            ? data.toolResult.code
            : rejected
              ? previous.errorCode
              : confirmationFailure?.code || '';
        const error = expired
          ? '预览已过期，请重新生成并核对'
          : notExecuted
            ? data.toolResult.message
            : rejected
              ? previous.error
              : confirmationFailure?.message || '';
        setOperationState(operationId, {
          outcome: completed ? 'completed' : rejected ? 'rejected' : 'pending',
          errorCode: completed ? '' : errorCode,
          error: completed ? '' : error,
        });
        return data;
      } catch (error) {
        if (!isCurrent()) {
          discardIfStale();
          return;
        }
        const failure = operationFailure(error, operationId);
        if (REVOKED_SESSION_CODES.has(failure.code)) {
          clearSession();
          throw error;
        }
        if (failure.code === 'FORBIDDEN') {
          hideForbiddenOperation(operationId);
          setOperationState(operationId, {
            outcome: 'unavailable',
            errorCode: failure.code,
            error: failure.message,
          });
        } else if (UNAVAILABLE_OPERATION_CODES.has(failure.code)) {
          // An old operation belongs to an earlier authorization version. The
          // current login and its saved conversation remain valid.
          const completed =
            failure.code === 'OPERATION_SESSION_CHANGED' &&
            findOperation(operationId)?.executed === true;
          if (!completed)
            showUnavailableOperation(
              operationId,
              failure.code === 'OPERATION_SESSION_CHANGED' ? failure.message : undefined
            );
          setOperationState(operationId, {
            outcome: completed ? 'completed' : 'unavailable',
            errorCode: failure.code,
            error: failure.message,
          });
        } else {
          const rejected =
            REJECTED_OPERATION_CODES.has(failure.code) ||
            operationStates.value[operationId]?.outcome === 'rejected';
          showUnresolvedOperation(operationId);
          setOperationState(operationId, {
            outcome: rejected ? 'rejected' : 'unknown',
            errorCode: rejected
              ? operationStates.value[operationId]?.errorCode || failure.code
              : failure.code,
            error: rejected
              ? operationStates.value[operationId]?.error || failure.message
              : failure.message,
          });
        }
        throw error;
      } finally {
        if (operationRequests.get(operationId) === request) {
          operationRequests.delete(operationId);
          setOperationState(operationId, { busy: false, action: '' });
        }
      }
    })();
    return request.promise;
  }

  const confirmOperation = (operationId) => runOperation(operationId, true);
  const recoverOperation = (operationId) => runOperation(operationId);

  function restoreOperations() {
    if (restoreRequest) return restoreRequest.promise;
    if (!auth.isAuthenticated || !auth.permissionsLoaded) return Promise.resolve();
    const ids = [
      ...new Set(
        messages.value
          .filter((message) => !message.pending)
          .flatMap((message) => operationIds(message.toolResult))
      ),
    ].filter((id) => {
      const result = findOperation(id);
      const state = operationStates.value[id];
      return (
        result?.executed !== true &&
        !isAiOperationNotExecuted(result, id) &&
        !['unavailable', 'rejected'].includes(state?.outcome) &&
        (!isAiOperationPreview(result) || state?.outcome === 'unknown')
      );
    });
    if (!ids.length) return Promise.resolve();
    const requestRevision = operationRevision;
    const generation = auth.getSessionGeneration();
    const principal = owner.value;
    const request = {};
    restoreRequest = request;
    const queue = [...ids];
    const restoreNext = async () => {
      while (
        queue.length &&
        requestRevision === operationRevision &&
        generation === auth.getSessionGeneration() &&
        principal === owner.value
      ) {
        try {
          await recoverOperation(queue.shift());
        } catch {
          // The recoverable item displays its error.
        }
      }
    };
    request.promise = Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, restoreNext)
    ).finally(() => {
      if (restoreRequest === request) restoreRequest = undefined;
    });
    return request.promise;
  }

  function rebuildReceipts() {
    const seen = new Set();
    receiptLogs.value = [...messages.value].reverse().flatMap((message) => {
      if (message.role !== 'assistant' || !message.toolUsed || message.restricted) return [];
      return createReceiptLogEntries({
        toolUsed: message.toolUsed,
        toolArgs: message.toolArgs,
        toolResult: message.toolResult,
        operatorName: auth.realName || auth.user?.realName || auth.user?.username || '当前用户',
        id: `rcpt_message:${message.id}`,
      }).filter((entry) => {
        const key = entry.operationId || entry.id;
        if (seen.has(key)) return false;
        seen.add(key);
        entry.time = message.time;
        return true;
      });
    });
    for (const [id, state] of Object.entries(operationStates.value)) setOperationState(id, state);
    pruneOperationStates();
  }

  function loadHistory({ older = false } = {}) {
    if (!auth.isAuthenticated || !auth.permissionsLoaded || clearingHistory.value)
      return Promise.resolve();
    if (historyRequest) return historyRequest.promise;
    if (older && (!historyHasMore.value || !historyCursor)) return Promise.resolve();
    const request = {
      controller: new AbortController(),
      revision: ++historyRevision,
      generation: auth.getSessionGeneration(),
      principal: owner.value,
    };
    const isCurrent = () =>
      historyRequest === request &&
      request.revision === historyRevision &&
      !request.controller.signal.aborted &&
      request.generation === auth.getSessionGeneration() &&
      request.principal === owner.value;
    historyRequest = request;
    historyLoading.value = true;
    historyError.value = '';
    request.promise = (async () => {
      const warnings = [];
      try {
        if (!older) {
          for (const record of readLegacyAiHistory(auth.user?.id)) {
            if (!isCurrent()) return;
            if (record.error) {
              warnings.push(record.error.message);
              continue;
            }
            try {
              const response = await aiAgentApi.importHistory(
                {
                  sourceKey: record.sourceKey,
                  messages: record.messages,
                  operationIds: record.operationIds,
                },
                { signal: request.controller.signal }
              );
              if (!isCurrent()) return;
              const data = response?.data || response;
              if (!data || !Number.isInteger(data.imported) || !Number.isInteger(data.skipped)) {
                throw new Error('旧 AI 记录尚未确认导入，原记录已保留');
              }
              removeImportedLegacyAiHistory(record);
            } catch (error) {
              if (!isCurrent()) return;
              warnings.push(error.message || '旧 AI 记录导入失败，原记录已保留');
            }
          }
        }
        let response = await aiAgentApi.getHistory(
          {
            limit: HISTORY_PAGE_SIZE,
            ...(older ? { beforeId: historyCursor } : {}),
          },
          { signal: request.controller.signal }
        );
        if (!isCurrent()) return;
        let data = response?.data || response;
        let rows = normalizeAiHistoryMessages(data?.messages);
        if (typeof data.hasMore !== 'boolean' || (data.hasMore && !data.nextCursor)) {
          throw new Error('AI 历史分页响应无效，请重试');
        }
        if (
          historyGeneration !== null &&
          data.generation != null &&
          data.generation < historyGeneration
        )
          return;
        if (
          older &&
          historyGeneration !== null &&
          data.generation != null &&
          historyGeneration !== data.generation
        ) {
          const observedGeneration = data.generation;
          // A cursor belongs to its original timeline. Fetch the current page
          // before replacing displayed records after another device clears it.
          response = await aiAgentApi.getHistory(
            { limit: HISTORY_PAGE_SIZE },
            { signal: request.controller.signal }
          );
          if (!isCurrent()) return;
          data = response?.data || response;
          rows = normalizeAiHistoryMessages(data?.messages);
          if (typeof data.hasMore !== 'boolean' || (data.hasMore && !data.nextCursor)) {
            throw new Error('AI 历史分页响应无效，请重试');
          }
          if (
            historyGeneration !== null &&
            data.generation != null &&
            data.generation < historyGeneration
          )
            return;
          if (data.generation == null || data.generation < observedGeneration) {
            throw new Error('AI 对话已更新，请重新读取当前记录');
          }
        }
        const changed =
          historyGeneration !== null &&
          data.generation != null &&
          historyGeneration !== data.generation;
        if (changed) {
          resetChat();
          clearReceipts();
        }
        messages.value = mergeAiHistoryMessages(messages.value, rows);
        if ((!older && !historyLoaded.value) || older || changed) {
          historyCursor = data.nextCursor ?? null;
          historyHasMore.value = data.hasMore;
        }
        if (Number.isSafeInteger(data.total) && data.total >= 0) {
          const loaded = new Set(
            messages.value
              .filter((message) => /^\d+$/.test(message.id))
              .map((message) => message.id)
          ).size;
          historyHasMore.value = loaded < data.total && data.hasMore;
          historyCursor = historyHasMore.value ? data.nextCursor : null;
        }
        historyGeneration = data.generation ?? historyGeneration;
        historyLoaded.value = true;
        historyError.value = [...new Set(warnings)].join('；');
        rebuildReceipts();
        const selected = messages.value.find(
          (message) => message.id === currentWorkbenchData.value?.messageId
        );
        if (selected) selectWorkbench(selected);
        else if (!currentWorkbenchData.value) {
          const latest = [...messages.value].reverse().find((message) => message.toolResult);
          if (latest) selectWorkbench(latest);
        }
        restoreOperations();
        return data;
      } catch (error) {
        if (isCurrent()) historyError.value = error.message || 'AI 历史加载失败，请重试';
      } finally {
        if (historyRequest === request) {
          historyRequest = undefined;
          historyLoading.value = false;
        }
      }
    })();
    return request.promise;
  }

  const loadMoreHistory = () => loadHistory({ older: true });

  async function clearChat() {
    if (clearingHistory.value || !auth.isAuthenticated || !auth.permissionsLoaded) return;
    const request = {
      controller: new AbortController(),
      generation: auth.getSessionGeneration(),
      principal: owner.value,
    };
    clearRequest = request;
    clearingHistory.value = true;
    try {
      const response = await aiAgentApi.clearHistory({ signal: request.controller.signal });
      if (
        clearRequest !== request ||
        request.controller.signal.aborted ||
        request.generation !== auth.getSessionGeneration() ||
        request.principal !== owner.value
      )
        return;
      const data = response?.data || response;
      if (!Number.isSafeInteger(data?.generation))
        throw new Error('AI 历史清空结果尚未确认，请重试');
      resetChat();
      clearReceipts();
      historyRevision++;
      historyRequest?.controller.abort();
      historyRequest = undefined;
      historyLoading.value = false;
      historyLoaded.value = true;
      historyError.value = '';
      historyHasMore.value = false;
      historyCursor = null;
      historyGeneration = data.generation;
      // This explicit action also clears this account's unmigrated local copy.
      readLegacyAiHistory(auth.user?.id).forEach(removeImportedLegacyAiHistory);
      return data;
    } finally {
      if (clearRequest === request) {
        clearRequest = undefined;
        clearingHistory.value = false;
      }
    }
  }

  function discardClearedChat(clientMessageId) {
    const removed = new Set(
      messages.value.filter((message) => message.clientMessageId === clientMessageId).map((message) => message.id)
    );
    messages.value = messages.value.filter((message) => message.clientMessageId !== clientMessageId);
    if (removed.has(currentWorkbenchData.value?.messageId)) currentWorkbenchData.value = null;
    pruneOperationStates();
    rebuildReceipts();
  }

  async function send(message, sender = '当前用户') {
    const query = String(message ?? '').trim();
    if (
      !query ||
      loading.value ||
      clearingHistory.value ||
      !auth.isAuthenticated ||
      !auth.permissionsLoaded
    )
      return;
    if (query.length > AI_MESSAGE_LIMIT) throw new Error('消息最多支持 8000 个字符');
    const requestRevision = ++revision;
    const generation = auth.getSessionGeneration();
    const principal = owner.value;
    const requestController = new AbortController();
    controller = requestController;
    const signal = requestController.signal;
    const ownsRequest = () => requestRevision === revision && controller === requestController;
    const ownsSession = () =>
      generation === auth.getSessionGeneration() && principal === owner.value;
    const isCurrent = () => ownsRequest() && !signal.aborted && ownsSession();
    const discardIfStale = () => {
      if (ownsRequest() && !ownsSession()) clearSession();
    };
    const clientMessageId = createAiClientMessageId();
    messages.value = [
      ...messages.value,
      {
        id: `${clientMessageId}:user`,
        clientMessageId,
        role: 'user',
        content: query,
        sender,
        time: messageTime(),
        createdAt: new Date().toISOString(),
      },
    ];
    loading.value = true;
    try {
      const response = await aiAgentApi.chat({ message: query, clientMessageId }, { signal });
      if (!isCurrent()) {
        discardIfStale();
        return;
      }
      const data = response.data || response;
      if (typeof data.reply !== 'string') throw new Error('AI 服务未返回有效回复');
      if (
        historyGeneration !== null &&
        Number.isSafeInteger(data.historyGeneration) &&
        data.historyGeneration < historyGeneration
      ) {
        discardClearedChat(clientMessageId);
        return;
      }
      const assistant = {
        id: `${clientMessageId}:assistant`,
        clientMessageId,
        role: 'assistant',
        content: data.reply,
        time: messageTime(),
        createdAt: new Date().toISOString(),
        toolUsed: data.toolUsed,
        toolArgs: data.toolArgs,
        toolResult: data.toolResult,
        pending: false,
      };
      const rows = data.historyMessages
        ? normalizeAiHistoryMessages(data.historyMessages).map((row) =>
            row.role === 'assistant'
              ? {
                  ...assistant,
                  ...row,
                  content: data.reply,
                  toolUsed: data.toolUsed,
                  toolArgs: data.toolArgs,
                  toolResult: data.toolResult,
                }
              : row
          )
        : [assistant];
      if (
        historyGeneration !== null &&
        data.historyGeneration != null &&
        historyGeneration !== data.historyGeneration
      ) {
        messages.value = [];
        currentWorkbenchData.value = null;
        operationRevision++;
        operationRequests.forEach((request) => request.controller.abort());
        operationRequests.clear();
        operationStates.value = {};
        historyLoaded.value = false;
        historyCursor = null;
        historyHasMore.value = false;
      }
      historyGeneration = data.historyGeneration ?? historyGeneration;
      messages.value = mergeAiHistoryMessages(messages.value, rows);
      pruneOperationStates();
      if (data.toolResult)
        selectWorkbench(
          messages.value.find(
            (item) => item.clientMessageId === clientMessageId && item.role === 'assistant'
          )
        );
      rebuildReceipts();
      return data;
    } catch (error) {
      if (!isCurrent()) {
        discardIfStale();
        return;
      }
      const recovery = error.response?.data?.data;
      if ((error.response?.data?.code || error.code) === 'AI_HISTORY_CLEARED') {
        discardClearedChat(clientMessageId);
        void loadHistory();
        return;
      }
      const operationId =
        recovery?.transactionCommitted !== false && isAiOperationId(recovery?.operationId)
          ? recovery.operationId
          : '';
      messages.value = mergeAiHistoryMessages(messages.value, [
        {
          id: `${clientMessageId}:assistant`,
          clientMessageId,
          role: 'assistant',
          content: `处理异常：${error.message || '网络或服务异常'}`,
          time: messageTime(),
          createdAt: new Date().toISOString(),
          failed: true,
          ...(operationId
            ? {
                toolResult: {
                  type: 'operation_recovery',
                  operationId,
                  message: '原业务预览结果待核实，尚未确认执行。',
                },
              }
            : {}),
        },
      ]);
      if (operationId) {
        setOperationState(operationId, { outcome: 'unknown', error: error.message });
        selectWorkbench(messages.value.at(-1));
      }
      throw error;
    } finally {
      // A session generation change must still release this request's busy
      // state. An older request must never release a newer request.
      if (controller === requestController) {
        loading.value = false;
        controller = undefined;
      }
    }
  }

  return {
    messages,
    receiptLogs,
    currentWorkbenchData,
    loading,
    historyLoading,
    historyLoaded,
    historyError,
    historyHasMore,
    clearingHistory,
    operationStates,
    owner,
    attachSurface,
    clear,
    clearChat,
    selectWorkbench,
    send,
    confirmOperation,
    recoverOperation,
    restoreOperations,
    loadHistory,
    loadMoreHistory,
  };
});
