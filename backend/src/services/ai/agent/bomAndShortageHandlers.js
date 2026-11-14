const { logger } = require('../../../utils/logger');
const UnifiedAIClient = require('../UnifiedAIClient');
const { requestAbortError } = require('../aiRequestAbort');
const {
  hasUnverifiedBusinessWrite,
  hasBusinessToolProtocol,
} = require('../aiBusinessExecutionFacts');
const { derivePurchaseShortageFacts } = require('../aiPurchaseShortageFacts');
const { buildBomConversationContext } = require('../aiBomConversationContext');
const {
  MAX_TOOL_CALLS,
  MAX_BOM_TOOL_CALLS,
  BOM_EDIT_TOOLS,
  failure,
  plannedToolArguments,
} = require('./constantsAndSchemas');
const { MUTATION_TOOLS } = require('./toolRegistry');
const {
  cleanAgentReply,
  renderBusinessResultFallback,
  executionEntry,
  executionEnvelope,
} = require('./resultFormatting');

async function runBomEditing({
  initial,
  messages,
  tools,
  executionReq,
  requestId,
  deadline,
  signal,
  progress,
}) {
  const calls = [];
  const results = [];
  const conversation = [...messages];
  const availableNames = new Set(tools.map((tool) => tool.function.name));
  const bomPins = new Map();
  const bomPinKey = (value) =>
    typeof value === 'string' ? value.trim().normalize('NFKC').toLowerCase() : '';
  let response = initial;
  if (progress) {
    progress.calls = calls;
    progress.results = results;
  }
  const unfinished = (detail = '') => ({
    ...executionEnvelope(results),
    reply: `${results.length ? renderBusinessResultFallback(results) : '本次BOM操作尚未执行。'}\n\n${detail || '本次BOM变更尚未保存，请根据返回的信息继续。'}`,
  });
  while (calls.length < MAX_BOM_TOOL_CALLS) {
    if (signal.aborted || Date.now() >= deadline)
      throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
    const rawCalls = Array.isArray(response?.toolCalls) ? response.toolCalls : [];
    if (!rawCalls.length) {
      const reply = cleanAgentReply(response?.content, false);
      if (
        reply &&
        !hasUnverifiedBusinessWrite(reply) &&
        !hasBusinessToolProtocol(response?.content)
      )
        return { ...executionEnvelope(results), reply: `本次BOM变更尚未保存。${reply}` };
      return unfinished();
    }
    if (
      rawCalls.length > MAX_BOM_TOOL_CALLS - calls.length ||
      rawCalls.some(
        (call) =>
          typeof call?.function?.name !== 'string' || typeof call.function.arguments !== 'string'
      )
    )
      return unfinished('本次BOM操作规划未完成，请根据已有查询结果继续。');
    const batch = rawCalls.map((call, index) => ({
      id: `bom-step-${calls.length + index + 1}`,
      type: 'function',
      function: { name: call.function.name, arguments: call.function.arguments },
    }));
    if (progress) progress.calls = [...calls, ...batch];
    conversation.push({
      role: 'assistant',
      content: cleanAgentReply(response?.content) || null,
      tool_calls: batch,
    });
    const batchEntries = [];
    for (const call of batch) {
      if (signal.aborted || Date.now() >= deadline)
        throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
      let args = null;
      let result;
      try {
        args = plannedToolArguments(
          call.function.name,
          JSON.parse(call.function.arguments),
          executionReq
        );
        if (
          BOM_EDIT_TOOLS.has(call.function.name) &&
          args &&
          typeof args === 'object' &&
          !Array.isArray(args) &&
          !Object.hasOwn(args, 'bomId')
        ) {
          const bomId = bomPins.get(bomPinKey(args.productKeyword));
          if (bomId !== undefined) args = { ...args, bomId };
        }
      } catch (error) {
        result = failure(error.message || '工具参数不符合要求', error.code || 'VALIDATION_ERROR', {
          executed: false,
        });
      }
      if (!result) {
        try {
          result = availableNames.has(call.function.name)
            ? await this.executeTool(call.function.name, args, executionReq)
            : failure('本次提问未提供这项业务工具，未执行操作', 'TOOL_NOT_AVAILABLE', {
                executed: false,
              });
        } catch (error) {
          if (signal.aborted || ['ABORT_ERR', 'AI_DEADLINE_EXCEEDED'].includes(error?.code))
            throw error;
          const active = progress?.activeMutation;
          result = failure(
            error?.statusCode < 500 ? error.message : '业务工具暂时无法执行，请稍后继续',
            error?.code || 'TOOL_EXECUTION_FAILED',
            {
              executed: false,
              ...(error?.operationId || active?.operationId
                ? {
                    operationId: error?.operationId || active.operationId,
                    transactionCommitted: null,
                  }
                : {}),
            }
          );
        }
      }
      const entry = executionEntry(call.function.name, args, result);
      calls.push(call);
      results.push(entry);
      batchEntries.push(entry);
      if (call.function.name === 'query_product_bom_details') {
        const target = buildBomConversationContext([
          { role: 'assistant', toolUsed: call.function.name, toolResult: result },
        ]);
        if (target) {
          for (const keyword of [target.product.code, args?.productKeyword]) {
            const key = bomPinKey(keyword);
            if (key) bomPins.set(key, target.bomId);
          }
        }
      }
      conversation.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      if (progress) progress.activeMutation = null;
      if (
        MUTATION_TOOLS.has(call.function.name) &&
        (result.transactionCommitted === null ||
          ['mutation_pending', 'operation_recovery'].includes(result.type))
      ) {
        for (const pending of batch.slice(batchEntries.length)) {
          const skipped = {
            tool: pending.function.name,
            args: null,
            result: failure('前一操作结果尚未确认，未执行后续操作', 'PREVIOUS_OPERATION_UNKNOWN', {
              executed: false,
            }),
          };
          calls.push(pending);
          results.push(skipped);
          batchEntries.push(skipped);
        }
        break;
      }
    }
    // A committed batch is summarized from its actual writes. Earlier lookups
    // and rejected plans did not change the BOM and are not failed business receipts.
    const committed = batchEntries.some(
      ({ tool, result }) =>
        MUTATION_TOOLS.has(tool) &&
        (result.executed === true ||
          result.transactionCommitted === null ||
          ['mutation_pending', 'operation_recovery'].includes(result.type))
    );
    if (committed) {
      const summaryIndices = batchEntries
        .map((entry, index) =>
          MUTATION_TOOLS.has(entry.tool) || entry.result.success !== true ? index : -1
        )
        .filter((index) => index >= 0);
      const writes = summaryIndices.map((index) => batchEntries[index]);
      const writeCalls = summaryIndices.map((index) => batch[index]);
      return {
        ...executionEnvelope(writes),
        reply: await this.summarizeCommittedBusinessResults({
          messages,
          calls: writeCalls,
          results: writes,
          requestId,
          deadline,
          signal,
        }),
      };
    }
    if (calls.length >= MAX_BOM_TOOL_CALLS || deadline - Date.now() <= 500) return unfinished();
    try {
      response = await UnifiedAIClient.createChatCompletion({
        serviceName: 'ERP Agent BOM planning',
        requestId,
        messages: [
          ...conversation,
          {
            role: 'system',
            content:
              '继续根据工具的真实结果理解用户当前的BOM变更，允许继续查询、筛选候选，再执行写工具。\n' +
              '刚创建或修改的BOM可能是未审核草稿，请用query_product_bom_details读取；NO_APPROVED_BOM只表示没有已审核版本，不表示不能编辑现有草稿。\n' +
              '已读取具体BOM明细时，把返回的bomId填入写工具以修改同一版本。\n' +
              '选用与原子件适用系列及单位一致的替换物料，候选不唯一时只询问所缺信息。多个原子件换为同一新子件时，在replace_bom_material的oldMaterialKeywords中列出所有原编码，一次执行；需要替换某编码全部工程位置时设allOccurrences=true；未要求改用量时省略quantity。\n' +
              '已经失败且未执行的工具计划可以根据返回原因修正；不得声称尚未执行的变更已完成，不增加额外确认步骤。',
          },
        ],
        tools,
        temperature: 0.1,
        timeoutMs: Math.min(45000, deadline - Date.now()),
        retries: 2,
        deadline,
        signal,
      });
    } catch (error) {
      if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
      logger.warn('AI BOM后续规划未完成', { requestId, code: error.code });
      return unfinished();
    }
  }
  return unfinished();
}

async function preparePurchaseShortage({
  userPrompt,
  calls,
  results,
  executionReq,
  deadline,
  signal,
  progress,
  reservedWrites,
}) {
  const ensureActive = () => {
    if (signal.aborted || Date.now() >= deadline)
      throw (
        signal.reason ||
        Object.assign(new Error('AI处理已达到时间上限'), {
          code: 'AI_DEADLINE_EXCEEDED',
          statusCode: 503,
        })
      );
  };
  const rows = (result) => {
    const data = result?.data;
    const list = Array.isArray(data) ? data : data?.list || data?.items;
    return Array.isArray(list) ? list : [];
  };
  const read = async (name, args) => {
    ensureActive();
    // Reserve the requested writes within the same four-tool budget.
    if (results.length + reservedWrites >= MAX_TOOL_CALLS) return null;
    calls.push({
      id: `purchase-stock-verification-${calls.length}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
    if (progress) progress.calls = calls;
    const result = await this.executeTool(name, args, executionReq);
    const entry = { tool: name, args, result };
    results.push(entry);
    ensureActive();
    return entry;
  };
  const stockEntries = results.filter(({ tool }) => tool === 'query_inventory_stock');
  if (!stockEntries.length)
    return failure('尚未核实库存，未创建采购申请', 'INVENTORY_READ_REQUIRED');
  if (stockEntries.length !== 1)
    return failure(
      '按缺口请购需要唯一物料的完整库存，请分别提供完整编码及本次需求数量',
      'INVENTORY_TARGET_AMBIGUOUS'
    );
  let entry = stockEntries[0];
  const normalizedPrompt = userPrompt.normalize('NFKC');
  const mentions = (term) => {
    if (typeof term !== 'string' || !term.trim()) return false;
    const escaped = term
      .trim()
      .normalize('NFKC')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<![A-Za-z0-9_./-])${escaped}(?![A-Za-z0-9_./-])`, 'u').test(
      normalizedPrompt
    );
  };
  if (
    !mentions(entry.args?.keyword) &&
    !rows(entry.result).some((row) => mentions(row.materialCode ?? row.code))
  )
    return failure(
      '库存查询对象没有对应原请求中的物料编码或型号，未创建采购申请，请指定唯一物料',
      'INVENTORY_TARGET_MISMATCH'
    );
  let facts = derivePurchaseShortageFacts(userPrompt, entry.result);
  const allLocations =
    /(?:全部|所有|整体|整體|全)(?:的)?(?:仓库|倉庫|库位|庫位|仓|倉|库存|庫存)|总库存|總庫存|跨仓|跨倉/u.test(
      normalizedPrompt
    );
  const requestedLocations = [
    ...normalizedPrompt.matchAll(
      /(?:仓库|倉庫|库位|庫位)\s*(?:ID|id|编号|編號|号|號)?\s*(?:为|為|是|[:：=])?\s*(\d+)(?!\d)/gu
    ),
  ].map((match) => Number(match[1]));
  const locationId = entry.args?.locationId;
  const explicitLocation =
    locationId &&
    !allLocations &&
    (requestedLocations.includes(locationId) ||
      rows(entry.result).some((row) => {
        if (Number(row.locationId) !== locationId || !mentions(row.locationName)) return false;
        const escaped = row.locationName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return !new RegExp(
          `(?:不要|别|別|不|无需|無需|排除|除了)[^，,。;；\\n]{0,12}${escaped}`,
          'u'
        ).test(normalizedPrompt);
      }));
  const hasStockFilter =
    ['stockStatus', 'startDate', 'endDate'].some((key) => entry.args?.[key] !== undefined) ||
    Boolean(locationId && !explicitLocation);
  if (facts.code === 'STOCK_PAGE_INCOMPLETE' || hasStockFilter) {
    const explicitCodes = [
      ...new Set(
        [
          ...userPrompt
            .normalize('NFKC')
            .matchAll(
              /(?:物料编码|物料編碼|编码|編碼|料号|料號)\s*(?:为|為|是|[:=])?\s*[“「『"']?([A-Za-z0-9][A-Za-z0-9_./-]*)/gu
            ),
        ].map((match) => match[1])
      ),
    ];
    const keyword = entry.args?.keyword?.trim();
    const code =
      explicitCodes.length === 1
        ? explicitCodes[0]
        : rows(entry.result).some((row) => (row.materialCode ?? row.code) === keyword)
          ? keyword
          : null;
    if (!code)
      return failure(
        '库存结果尚不完整或带有库存状态/日期筛选，无法唯一核实物料，未创建采购申请',
        'INVENTORY_RESULT_INCOMPLETE'
      );
    // Status and update-date filters cannot establish all current balances.
    const refreshed = await read('query_inventory_stock', {
      keyword: code,
      page: 1,
      pageSize: 100,
      ...(explicitLocation ? { locationId } : {}),
    });
    if (!refreshed)
      return failure(
        '库存补查将超过本次四项操作上限，未创建采购申请，请拆分请求',
        'INVENTORY_RESULT_INCOMPLETE'
      );
    entry = refreshed;
    if (!entry.result.success) return entry.result;
    facts = derivePurchaseShortageFacts(userPrompt, entry.result);
  }
  if (facts.code === 'INVENTORY_REFERENCE_REQUIRED') {
    const keyword = entry.args?.keyword?.trim();
    if (!keyword) return facts;
    const referenceEntry = await read('query_materials', {
      keyword,
      page: 1,
      pageSize: 100,
    });
    if (!referenceEntry)
      return failure(
        '零库存物料核验将超过本次四项操作上限，未创建采购申请，请拆分请求',
        'INVENTORY_REFERENCE_REQUIRED'
      );
    if (!referenceEntry.result.success) return referenceEntry.result;
    const referenceRows = rows(referenceEntry.result);
    const page = referenceEntry.result.pagination;
    if (
      page?.page !== 1 ||
      page.total !== referenceRows.length ||
      page.pageSize < referenceRows.length ||
      page.totalPages > 1
    )
      return failure(
        '物料主数据结果不完整，无法核实零库存对象，未创建采购申请',
        'INVENTORY_RESULT_INCOMPLETE'
      );
    const references = referenceRows.filter((row) => (row.materialCode ?? row.code) === keyword);
    if (references.length !== 1)
      return failure(
        '未找到唯一且完全匹配的物料编码，不能将任意型号或前缀当作零库存请购',
        'INVENTORY_TARGET_MISMATCH'
      );
    facts = derivePurchaseShortageFacts(userPrompt, entry.result, {
      queryKeyword: keyword,
      referenceMaterial: references[0],
    });
  }
  if (!facts.success)
    return failure(
      facts.message,
      ['STOCK_PAGE_INCOMPLETE', 'STOCK_PAGINATION_INVALID'].includes(facts.code)
        ? 'INVENTORY_RESULT_INCOMPLETE'
        : facts.code
    );
  if (!mentions(facts.materialCode)) {
    const keyword = entry.args?.keyword?.trim().normalize('NFKC');
    const exactIdentity = rows(entry.result).some(
      (row) =>
        (row.materialCode ?? row.code) === facts.materialCode &&
        [row.specification, row.specs, row.materialName, row.name].some(
          (value) => typeof value === 'string' && value.trim().normalize('NFKC') === keyword
        )
    );
    if (!keyword || !mentions(keyword) || !exactIdentity)
      return failure(
        '查询结果与原请求中的完整编码、型号或名称不一致，未创建采购申请',
        'INVENTORY_TARGET_MISMATCH'
      );
  }
  const calculation = `物料${facts.materialCode}：需求${facts.requiredQuantity}${facts.unit}，查询库存${facts.stockQuantity}${facts.unit}，请购缺口${facts.shortageQuantity}${facts.unit}。`;
  facts.note = `${calculation}${facts.note}`;
  if (facts.shortageQuantity === 0) facts.note += '无需创建采购申请，未创建请购草稿。';
  entry.result = {
    ...entry.result,
    note: `${entry.result.note || ''} ${facts.note}`.trim(),
    inventoryShortage: facts,
  };
  return facts;
}

module.exports = {
  runBomEditing,
  preparePurchaseShortage,
};
