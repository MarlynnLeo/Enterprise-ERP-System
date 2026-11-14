const { parseStoredJson } = require('../../utils/operationIdentity');
const continuations = new WeakSet();

function materialRequestCancelled(prompt) {
  return /^(?:不用了|不加了|算了|取消|停止|停下|暂停|暫停)|(?:不要|无需|無需|不需要|别|別)\s*(?:再|帮我|幫我)?\s*(?:新增|创建物料|創建物料|新建|建档|建檔)/u.test(
    prompt.trim()
  );
}

function materialContinuationCanMutate(prompt) {
  const value = prompt.trim().replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ');
  if (materialRequestCancelled(value)) return false;
  if (
    /^(?:谢谢(?:你|您|了)?(?:帮我(?:处理|办好))?|謝謝(?:你|您|了)?|多谢(?:了)?|多謝(?:了)?|感谢(?:你|您)?|感謝(?:你|您)?|收到|好的|明白(?:了)?|辛苦了|你好|您好|再见|再見)[。.!！～~\s]*$/u.test(
      value
    )
  )
    return false;
  const continuedWrite =
    /(?:然后|然後|再|继续|繼續|接着|接著)\s*(?:帮我|幫我|给我|給我)?\s*(?:新增|创建|創建|新建|建档|建檔|办理|辦理|复制|複製)/u.test(
      value
    );
  const actionableQuestion =
    /(?:能否|可否|可以|能不能|可不可以)?\s*(?:帮我|幫我|给我|給我|请|請)[^，,。；;]{0,40}(?:新增|创建|創建|新建|建档|建檔|办理|辦理|复制|複製)/u.test(
      value
    );
  if (
    /(?:查询|查詢|查一下|查下|查一查|查看|看一下|看看|检查|檢查|检索|檢索)|多少|哪些|什么|什麼|怎么|怎麼|如何|为何|為何|为什么|為什麼|区别|區別/u.test(
      value
    ) &&
    !continuedWrite &&
    !actionableQuestion
  )
    return false;
  return true;
}

function deriveMaterialRequestContinuation(currentPrompt, rows, context) {
  const latest = rows.slice(0, 2);
  const assistant = latest.find((row) => row.role === 'assistant');
  const user = latest.find((row) => row.role === 'user');
  if (
    !assistant ||
    !user ||
    !assistant.client_message_id ||
    assistant.client_message_id !== user.client_message_id ||
    latest.some(
      (row) =>
        row.request_state !== 'completed' ||
        row.source_hash ||
        row.source_message_hash ||
        Number(row.user_id) !== Number(context.userId) ||
        Number(row.generation) !== Number(context.generation) ||
        row.authorization_hash !== context.authorizationHash
    )
  )
    return null;
  const envelope = parseStoredJson(assistant.payload_json);
  const pending = envelope?.pendingMaterialRequest;
  const linked = parseStoredJson(assistant.operation_ids_json);
  const entries = Array.isArray(envelope?.toolResult)
    ? envelope.toolResult
    : envelope?.toolResult
      ? [{ result: envelope.toolResult }]
      : [];
  if (
    !pending ||
    pending.version !== 1 ||
    Number(pending.userId) !== Number(context.userId) ||
    typeof pending.originalPrompt !== 'string' ||
    !pending.originalPrompt ||
    pending.originalPrompt.length > 16000 ||
    !Array.isArray(pending.targets) ||
    !pending.targets.length ||
    pending.targets.length > 6 ||
    pending.targets.some(
      (target) =>
        typeof target?.specs !== 'string' ||
        !target.specs ||
        target.specs.length > 200 ||
        !['auto', 'archive', 'copy'].includes(target.bomAction)
    ) ||
    (Array.isArray(linked) && linked.length) ||
    envelope.failed ||
    entries.some(
      (entry) =>
        entry.result?.executed === true ||
        entry.result?.operationId ||
        entry.result?.transactionCommitted === true ||
        entry.result?.transactionCommitted === null
    )
  )
    return null;
  const continuation = {
    userId: Number(context.userId),
    currentPrompt: currentPrompt.trim(),
    originalPrompt: pending.originalPrompt,
    targets: pending.targets.map((target) => ({ ...target })),
    canMutateForCurrentTurn: materialContinuationCanMutate(currentPrompt),
  };
  continuations.add(continuation);
  return continuation;
}

function trustedMaterialRequestContinuation(value, request) {
  return value &&
    continuations.has(value) &&
    value.userId === request.user.id &&
    value.currentPrompt === request.userPrompt.trim()
    ? value
    : null;
}

module.exports = {
  deriveMaterialRequestContinuation,
  trustedMaterialRequestContinuation,
  materialRequestCancelled,
  materialContinuationCanMutate,
};
