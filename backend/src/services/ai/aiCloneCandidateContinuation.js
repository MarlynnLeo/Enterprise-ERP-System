const { normalizeId } = require('../../utils/safeParseId');
const {
  getMaterialCreationConstraints,
  isExplicitMutationRequest,
} = require('./aiMaterialCreateIntent');

const trustedContinuations = new WeakSet();
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const canonical = (value) =>
  typeof value === 'string'
    ? value.trim().normalize('NFKC').replace(/\s+/gu, ' ').toUpperCase()
    : '';
const selection = (prompt) =>
  typeof prompt === 'string'
    ? prompt
        .trim()
        .match(
          /^(?:(?:选择|選擇|就选|就選|选|選|就用|参考编码|參考編碼|参考物料|參考物料|参考|參考|母件)(?:\s*(?:就是|就用|就选|就選|是|为|為|用|选|選|[:：=]))?\s*)?([A-Z0-9][A-Z0-9._/-]{0,49})[。.!！]?$/iu
        )?.[1]
    : undefined;

function receipts(message) {
  if (Array.isArray(message.toolResult)) return message.toolResult;
  if (Array.isArray(message.toolResults)) return message.toolResults;
  return isObject(message.toolResult)
    ? [{ tool: message.toolUsed, args: message.toolArgs, result: message.toolResult }]
    : [];
}

function deriveCloneCandidateContinuation(userPrompt, messages, owner) {
  const requestedCode = selection(userPrompt);
  const userId = normalizeId(owner?.userId);
  const generation = normalizeId(owner?.generation);
  if (!requestedCode || userId === null || generation === null || !Array.isArray(messages))
    return null;
  // Only the latest server pair can answer a reference clarification. A newer
  // query, pending request or historical import is a barrier to the old task.
  const [user, assistant] = messages.slice(-2);
  if (
    user?.role !== 'user' ||
    assistant?.role !== 'assistant' ||
    typeof user.content !== 'string' ||
    !user.content.trim() ||
    user.content.length > 8000 ||
    typeof user.clientMessageId !== 'string' ||
    !UUID.test(user.clientMessageId) ||
    user.clientMessageId !== assistant.clientMessageId ||
    [user, assistant].some(
      (message) =>
        normalizeId(message.id) === null ||
        normalizeId(message.userId) !== userId ||
        normalizeId(message.generation) !== generation ||
        message.requestState !== 'completed' ||
        message.imported ||
        message.restricted ||
        message.failed ||
        message.pending
    ) ||
    !isExplicitMutationRequest(user.content, 'clone_material_and_bom')
  )
    return null;
  const entries = receipts(assistant);
  if (
    entries.some(
      (entry) =>
        !isObject(entry) ||
        !isObject(entry.result) ||
        entry.result.operationId ||
        entry.result.executed === true ||
        entry.result.transactionCommitted === null ||
        entry.result.transactionCommitted === true ||
        (entry.tool !== 'clone_material_and_bom' &&
          /^(?:create_|clone_|add_|replace_|delete_|update_)/u.test(String(entry.tool)))
    )
  )
    return null;
  const clones = entries.filter((entry) => entry.tool === 'clone_material_and_bom');
  if (clones.length !== 1) return null;
  const { args, result } = clones[0];
  if (
    result.success !== false ||
    result.code !== 'AMBIGUOUS_MATERIAL' ||
    result.transactionCommitted !== false ||
    !isObject(args) ||
    typeof args.newSpecs !== 'string' ||
    !args.newSpecs.trim()
  )
    return null;
  const targets = getMaterialCreationConstraints(user.content);
  if (targets.length !== 1 || canonical(targets[0].specs) !== canonical(args.newSpecs)) return null;
  const candidates = Array.isArray(result.candidates)
    ? result.candidates
    : Array.isArray(result.data?.candidates)
      ? result.data.candidates
      : [];
  const matches = candidates.filter(
    (candidate) =>
      typeof candidate?.code === 'string' &&
      /^[A-Z0-9][A-Z0-9._/-]{0,49}$/iu.test(candidate.code.trim()) &&
      canonical(candidate.code) === canonical(requestedCode)
  );
  if (matches.length !== 1) return null;
  const referenceCode = matches[0].code.trim();
  const continuation = Object.freeze({
    reply: userPrompt.trim(),
    originalPrompt: user.content.trim(),
    newSpecs: targets[0].specs,
    referenceCode,
    // Existing field preservation inherits the original user request and lets
    // this explicit reference clarification replace only its source field.
    businessPrompt: `参考编码：${referenceCode}`,
    sourceMessageId: String(assistant.id),
    sourceClientMessageId: user.clientMessageId,
    userId,
    generation,
  });
  trustedContinuations.add(continuation);
  return continuation;
}

function isTrustedCloneCandidateContinuation(value, input) {
  const previousUser =
    Array.isArray(input?.history) && input.history.findLast((entry) => entry?.role === 'user');
  return Boolean(
    isObject(value) &&
    trustedContinuations.has(value) &&
    typeof input?.userPrompt === 'string' &&
    input.userPrompt.trim() === value.reply &&
    normalizeId(input?.userId) === value.userId &&
    typeof previousUser?.content === 'string' &&
    previousUser.content.trim() === value.originalPrompt
  );
}

module.exports = { deriveCloneCandidateContinuation, isTrustedCloneCandidateContinuation };
