import { isAiOperationId, isAiOperationNotExecuted } from './aiOperationProtocol';

const LEGACY_SESSION_KEY = 'erp-ai-operation:session';
const LEGACY_OPERATIONS_PREFIX = 'erp-ai-operation:records:';

export function createAiClientMessageId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const value = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

const operationIds = (message) => {
  const result = message?.toolResult;
  const items = Array.isArray(result) ? result.map((item) => item?.result) : [result];
  return [message?.operationId, ...items.map((item) => item?.operationId)].filter(isAiOperationId);
};

function legacyMessages(raw, receipts) {
  const value = JSON.parse(raw);
  const rows = Array.isArray(value) ? value : value?.messages;
  if (!Array.isArray(rows)) throw new Error('旧 AI 记录格式无法识别，原记录已保留');
  const messages = [];
  const ids = [];
  rows.forEach((row, index) => {
    if (!row || typeof row !== 'object') throw new Error('旧 AI 记录格式无法识别，原记录已保留');
    ids.push(...operationIds(row));
    let content = row.content;
    let role = row.role;
    if (receipts) {
      role = 'assistant';
      content = `旧操作记录（待核验）：${row.toolName || row.toolUsed || 'AI 操作'}\n${row.summary || row.message || row.content || ''}`;
    }
    if (!['user', 'assistant'].includes(role) || typeof content !== 'string') {
      throw new Error('旧 AI 记录格式无法识别，原记录已保留');
    }
    if (!content.trim()) return;
    // Legacy business results are not execution evidence. Only the server can
    // recover an operation owned by this account and authorize its contents.
    messages.push({
      id: String(row.id ?? index),
      role,
      content,
      ...(row.createdAt || row.timestamp ? { createdAt: row.createdAt || row.timestamp } : {}),
      ...(typeof row.time === 'string' ? { time: row.time } : {}),
    });
  });
  return { messages, operationIds: [...new Set(ids)] };
}

export function readLegacyAiHistory(userId) {
  if (userId == null) return [];
  const owner = String(userId);
  const records = [];
  let storage;
  try {
    storage = globalThis.localStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    for (const key of keys) {
      const chatOwner = key?.match(/^erp_ai_chat_history_(?:fullscreen_)?([0-9]+)$/)?.[1];
      const receiptOwner = key?.match(/^erp_ai_receipt_history_([0-9]+)$/)?.[1];
      if (chatOwner !== owner && receiptOwner !== owner) continue;
      const raw = storage.getItem(key);
      if (raw === null) continue;
      try {
        records.push({
          storage,
          key,
          raw,
          sourceKey: `pc:${key}`,
          ...legacyMessages(raw, receiptOwner === owner),
        });
      } catch (error) {
        records.push({ storage, key, raw, error });
      }
    }
  } catch {
    // Disabled browser storage does not prevent loading server history.
  }
  try {
    storage = globalThis.sessionStorage;
    const sessionRaw = storage.getItem(LEGACY_SESSION_KEY);
    const session = JSON.parse(sessionRaw || 'null');
    if (session?.userId !== owner || typeof session.nonce !== 'string') return records;
    const key = `${LEGACY_OPERATIONS_PREFIX}${owner}:${session.nonce}`;
    const raw = storage.getItem(key);
    if (raw === null) return records;
    const ids = JSON.parse(raw);
    if (!Array.isArray(ids)) throw new Error('旧 AI 操作记录格式无法识别，原记录已保留');
    records.push({
      storage,
      key,
      raw,
      sessionRaw,
      sourceKey: `pc:${key}`,
      messages: [],
      operationIds: [...new Set(ids.filter(isAiOperationId))],
    });
  } catch {
    // Leave unreadable recovery records intact; never infer an empty history.
  }
  return records;
}

export function removeImportedLegacyAiHistory(record) {
  try {
    // Another old tab may have appended a record while the import was running.
    if (record.storage.getItem(record.key) !== record.raw) return;
    record.storage.removeItem(record.key);
    if (record.sessionRaw && record.storage.getItem(LEGACY_SESSION_KEY) === record.sessionRaw) {
      record.storage.removeItem(LEGACY_SESSION_KEY);
    }
  } catch {
    // A retry is safe because imports are idempotent on the server.
  }
}

export function normalizeAiHistoryMessages(rows) {
  if (!Array.isArray(rows)) throw new Error('AI 历史响应格式无效，请重试');
  return rows.map((row) => {
    if (
      !row ||
      row.id == null ||
      !['user', 'assistant'].includes(row.role) ||
      typeof row.content !== 'string'
    ) {
      throw new Error('AI 历史响应格式无效，请重试');
    }
    const date = row.createdAt ? new Date(row.createdAt) : null;
    return {
      ...row,
      id: String(row.id),
      time:
        row.time ||
        (date && !Number.isNaN(date.getTime())
          ? date.toLocaleString('zh-CN', { hour12: false })
          : ''),
    };
  });
}

export function mergeAiHistoryMessages(existing, incoming) {
  const identity = (message) =>
    message.clientMessageId ? `${message.clientMessageId}:${message.role}` : String(message.id);
  const rows = new Map(existing.map((message) => [identity(message), message]));
  const completedOperations = (message) => {
    const result = message?.toolResult;
    const items = Array.isArray(result) ? result.map((item) => item?.result) : [result];
    return new Set(
      items
        .filter((item) => item?.executed === true || isAiOperationNotExecuted(item))
        .map((item) => item.operationId)
    );
  };
  incoming.forEach((message) => {
    const key = identity(message);
    const previous = rows.get(key);
    if (previous && !message.restricted) {
      const oldTime = Date.parse(previous.updatedAt || '') || 0;
      const newTime = Date.parse(message.updatedAt || '') || 0;
      const completed = completedOperations(previous);
      const incomingCompleted = completedOperations(message);
      const regressesOperation = [...completed].some((id) => !incomingCompleted.has(id));
      if (
        (oldTime && newTime && newTime < oldTime) ||
        regressesOperation ||
        (previous.pending === false && !previous.failed && message.pending === true)
      )
        return;
    }
    rows.set(key, message);
  });
  return [...rows.values()].sort((left, right) => {
    const first = Date.parse(left.createdAt || '') || 0;
    const second = Date.parse(right.createdAt || '') || 0;
    if (first !== second) return first - second;
    if (/^\d+$/.test(left.id) && /^\d+$/.test(right.id)) {
      const firstId = left.id.replace(/^0+/, '') || '0';
      const secondId = right.id.replace(/^0+/, '') || '0';
      return (
        firstId.length - secondId.length || (firstId < secondId ? -1 : firstId > secondId ? 1 : 0)
      );
    }
    return 0;
  });
}
