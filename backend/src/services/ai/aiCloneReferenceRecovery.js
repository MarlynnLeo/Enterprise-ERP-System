const { randomUUID } = require('node:crypto');
const UnifiedAIClient = require('./UnifiedAIClient');
const { logger } = require('../../utils/logger');
const { normalizeId } = require('../../utils/safeParseId');
const {
  getMaterialCreationConstraints,
  isExplicitMutationRequest,
} = require('./aiMaterialCreateIntent');
const { getElectricalModelFeatures } = require('./aiMaterialModelFeatures');

const references = new WeakMap();
const canonical = (value) =>
  typeof value === 'string'
    ? value.trim().normalize('NFKC').replace(/\s+/gu, ' ').toUpperCase()
    : '';

function referenceSelection(entry, request) {
  const result = entry?.result;
  const args = entry?.args;
  if (
    entry?.tool !== 'clone_material_and_bom' ||
    result?.success !== false ||
    result.code !== 'AMBIGUOUS_MATERIAL' ||
    result.transactionCommitted !== false ||
    result.operationId ||
    !args?.newSpecs ||
    String(args.sourceProductKeyword || '').trim() ||
    !isExplicitMutationRequest(request.userPrompt, entry.tool, request.history)
  )
    return null;
  const requested = getMaterialCreationConstraints(request.userPrompt, request.history).find(
    (target) => canonical(target.specs) === canonical(args.newSpecs)
  );
  if (!requested || Object.hasOwn(requested, 'referenceMaterialKeyword')) return null;
  const selection = result.referenceSelection;
  const target = getElectricalModelFeatures(args.newSpecs);
  if (
    selection?.type !== 'voltage_variant_draft' ||
    canonical(selection.targetSpecs) !== canonical(args.newSpecs) ||
    !target ||
    !Array.isArray(selection.candidates) ||
    selection.candidates.length < 2 ||
    selection.candidates.length > 15
  )
    return null;
  const identities = new Set();
  const codes = new Set();
  const voltages = new Set();
  const candidates = [];
  for (const candidate of selection.candidates) {
    const source = getElectricalModelFeatures(candidate?.specs);
    const id = normalizeId(candidate?.id);
    const bomId = normalizeId(candidate?.bomId);
    const code = typeof candidate?.code === 'string' ? candidate.code.trim() : '';
    if (
      id === null ||
      bomId === null ||
      !code ||
      !source ||
      source.model !== target.model ||
      source.supply !== target.supply ||
      identities.has(id) ||
      codes.has(code) ||
      voltages.has(source.voltage) ||
      candidate.name !== selection.candidates[0].name
    )
      return null;
    identities.add(id);
    codes.add(code);
    voltages.add(source.voltage);
    candidates.push({ ...candidate, id, bomId, code });
  }
  return { ...selection, candidates };
}

function selectionTool(entry, selection) {
  return {
    type: 'function',
    function: {
      name: 'clone_material_and_bom',
      description:
        '选择已核验的同型号参考母件，复制完整属性和BOM待审核草稿；这里只选择参考，不修改电气子件。',
      parameters: {
        type: 'object',
        properties: {
          newSpecs: { type: 'string', enum: [entry.args.newSpecs] },
          sourceProductKeyword: {
            type: 'string',
            enum: selection.candidates.map((candidate) => candidate.code),
            description: '真实候选母件编码；参考配置与目标电压不同的内容会保留在草稿中供业务审核。',
          },
        },
        required: ['newSpecs', 'sourceProductKeyword'],
        additionalProperties: false,
      },
    },
  };
}

function cloneRetry(call, entry, request, selection) {
  if (call?.function?.name !== entry.tool) return null;
  let selected;
  try {
    selected = JSON.parse(call.function.arguments);
  } catch {
    return null;
  }
  if (
    !selected ||
    typeof selected !== 'object' ||
    Array.isArray(selected) ||
    Object.keys(selected).some((key) => !['newSpecs', 'sourceProductKeyword'].includes(key)) ||
    canonical(selected.newSpecs) !== canonical(entry.args.newSpecs) ||
    typeof selected.sourceProductKeyword !== 'string'
  )
    return null;
  const candidate = selection.candidates.find(
    (item) => item.code === selected.sourceProductKeyword.trim()
  );
  if (!candidate) return null;
  const args = { ...entry.args, sourceProductKeyword: candidate.code };
  const retryRequest = { ...request };
  references.set(retryRequest, {
    specs: canonical(args.newSpecs),
    code: candidate.code,
    hint: {
      sourceId: candidate.id,
      bomId: candidate.bomId,
      sourceSpecs: candidate.specs,
      autoMatched: true,
    },
  });
  return { args, request: retryRequest, candidate };
}

function verifiedCloneReferenceHint(request, args) {
  const selected = references.get(request);
  return selected &&
    selected.specs === canonical(args?.newSpecs) &&
    selected.code === args?.sourceProductKeyword
    ? { ...selected.hint }
    : undefined;
}

async function recoverCloneReference({
  messages,
  calls,
  results,
  executionReq,
  requestId,
  deadline,
  signal,
  progress,
  executeTool,
}) {
  // An unresolved commit is never retried. The extra model phase only selects
  // a draft source from classified, real variants returned by a rolled-back read.
  const index = results.findIndex((entry) => referenceSelection(entry, executionReq));
  if (
    index < 0 ||
    calls.length !== results.length ||
    signal.aborted ||
    deadline - Date.now() <= 500
  )
    return;
  const entry = results[index];
  const selection = referenceSelection(entry, executionReq);
  let planned;
  try {
    planned = await UnifiedAIClient.createChatCompletion({
      serviceName: 'ERP Agent clone reference selection',
      requestId,
      messages: [
        ...messages,
        { role: 'assistant', content: null, tool_calls: calls },
        ...results.map((item, position) => ({
          role: 'tool',
          tool_call_id: calls[position].id,
          content: JSON.stringify(item.result),
        })),
        {
          role: 'system',
          content:
            '用户已要求自动新增编码并复制BOM待审核草稿。该次操作已回滚，尚未建档。以下候选都是同一基础型号、相同档案属性和供电方式、不同电压的真实已审核母件。请根据真实规格与BOM电气子件选择一个适合起草的参考，调用提供的工具继续；无需额外确认。\n' +
            '参考电压不等于新电压，复制草稿不代表电气配置已经适配或验证。草稿会记录参考电压和原子件供业务审核。不能编造来源、新编码、用量或子件，不得修改原母件。真正重复或不能核实的目标不在本次选择范围。\n' +
            '以上工具结果的referenceSelection包含本次可选的真实参考规格和电气子件。',
        },
      ],
      tools: [selectionTool(entry, selection)],
      temperature: 0.1,
      timeoutMs: Math.min(45000, deadline - Date.now()),
      retries: 2,
      deadline,
      signal,
    });
  } catch (error) {
    if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
    logger.warn('AI克隆参考候选选择未完成', { requestId, code: error.code });
    return;
  }
  if (signal.aborted || Date.now() >= deadline) return;
  const nextCalls = Array.isArray(planned?.toolCalls) ? planned.toolCalls : [];
  if (nextCalls.length !== 1) return;
  const retry = cloneRetry(nextCalls[0], entry, executionReq, selection);
  if (!retry) return;
  const call = { ...nextCalls[0], id: nextCalls[0].id || randomUUID() };
  const result = await executeTool(entry.tool, retry.args, retry.request);
  // Keep the final receipt and its actual tool plan aligned for summaries and
  // history. The failed source lookup remains in the request's execution log.
  calls[index] = call;
  results[index] = { tool: entry.tool, args: retry.args, result };
  if (progress) {
    progress.calls = calls;
    progress.activeMutation = null;
  }
  try {
    logger.info('AI克隆参考候选选择完成', {
      requestId,
      sourceMaterialCode: retry.candidate.code,
      sourceBomId: retry.candidate.bomId,
      success: result.success === true,
      executed: result.executed === true,
    });
  } catch {
    // A completed draft remains recoverable even if diagnostic logging fails.
  }
}

module.exports = { recoverCloneReference, verifiedCloneReferenceHint };
