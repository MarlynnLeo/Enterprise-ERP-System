const { logger } = require('../../../utils/logger');
const { PermissionUtils } = require('../../../utils/authUtils');
const PermissionService = require('../../PermissionService');
const UnifiedAIClient = require('../UnifiedAIClient');
const { recoverCloneReference } = require('../aiCloneReferenceRecovery');
const { requestAbortError } = require('../aiRequestAbort');
const { parseMaterialCreateIntent } = require('../aiMaterialCreateIntent');
const materialRequestPlanner = require('../AIMaterialRequestPlanner');
const {
  hasUnverifiedBusinessWrite,
  hasBusinessToolProtocol,
  hasConflictingBusinessSummary,
} = require('../aiBusinessExecutionFacts');
const {
  MAX_TOOL_CALLS,
  MAX_MATERIAL_TOOL_CALLS,
  MAX_MATERIAL_PLANNING_ROUNDS,
  MAX_SEMANTIC_MATERIAL_TOOL_CALLS,
  MATERIAL_CREATION_WRITE_BUDGET_MS,
  failure,
  plannedToolArguments,
} = require('./constantsAndSchemas');
const { TOOLS, MUTATION_TOOLS, toolDefinition } = require('./toolRegistry');
const {
  cleanAgentReply,
  renderBusinessResultFallback,
  executionEntry,
  executionEnvelope,
} = require('./resultFormatting');

async function continueSemanticMaterialCreation({
  initial,
  messages,
  calls,
  results,
  executionReq,
  requestId,
  deadline,
  signal,
  progress,
}) {
  const planningMessages = [
    ...messages,
    {
      role: 'assistant',
      content: cleanAgentReply(initial.content) || null,
      tool_calls: [...calls],
    },
    ...results.map((entry, index) => ({
      role: 'tool',
      tool_call_id: calls[index].id,
      content: JSON.stringify(entry.result),
    })),
  ];
  let clarification = '';
  for (let round = 0; round < 6; round += 1) {
    if (signal.aborted) throw signal.reason;
    if (
      deadline - Date.now() <= MATERIAL_CREATION_WRITE_BUDGET_MS ||
      results.length >= MAX_SEMANTIC_MATERIAL_TOOL_CALLS
    )
      break;
    const permissions = await PermissionService.getUserPermissions(executionReq.user.id, true);
    const targets = materialRequestPlanner.getSemanticMaterialTargets(executionReq);
    const unprepared = materialRequestPlanner.getUnpreparedSemanticSpecs(executionReq);
    const names = [
      'prepare_material_creation',
      'create_material',
      'clone_material_and_bom',
      'query_materials',
      'query_product_bom_details',
    ].filter(
      (name) =>
        PermissionUtils.hasAllPermissions(permissions, TOOLS[name].permissions) &&
        (!MUTATION_TOOLS.has(name) ||
          targets.some(
            (target) =>
              !target.requiresCategoryChoice &&
              (target.bomAction === 'auto' ||
                name ===
                  (target.bomAction === 'copy' ? 'clone_material_and_bom' : 'create_material'))
          ))
    );
    if (!PermissionUtils.hasAllPermissions(permissions, TOOLS.create_material.permissions))
      return { ...executionEnvelope(results), reply: '当前账号没有物料建档权限，未执行新增。' };
    let response;
    try {
      response = await UnifiedAIClient.createChatCompletion({
        serviceName: 'ERP Agent material understanding',
        requestId,
        messages: [
          ...planningMessages,
          {
            role: 'system',
            content:
              '根据当前用户原话和已经返回的真实目录完成需求理解。服务端已核实的需求：' +
              JSON.stringify(targets) +
              '；本次尚未核验的型号：' +
              JSON.stringify(unprepared) +
              '。\n' +
              'prepare_material_creation只查询，不表示完成。根据候选名称、真实主档类型、完整分类路径、来源、型号以及BOM选择唯一业务参考，然后实际调用create_material或clone_material_and_bom。不能按编码首位或分类祖先名称判类型，不选列表首项，不丢失口语明确指定的字段。新型号以已核实specs为准，不能退回母型号。没有指定的新编码由数据库发号。\n' +
              '分类沿用参考时继承参考真实分类；用户在沿用后明确给出分类名称或编码时仍是指定目标分类，不能忽略。指定分类与参考分类不同不代表参考不能用于继承其它属性；目标分类必须由真实目录核验，无法唯一对应时只澄清分类。补答给出的分类编码不能误作物料参考编码。\n' +
              '批量请求中每个新型号分别调用prepare_material_creation核验，再逐项建档；已返回成功回执的型号不能再准备或重复创建，不遗漏其他型号。\n' +
              '用户只建档或BOM以后维护时用create_material；明确要求复制BOM时用clone_material_and_bom，任意类型均支持。普通零件/原料/包装物独立建档，普通成品/半成品由后台核对真实参考BOM。若同型号不同用途仍无法唯一选择，简洁说明需要区分的真实候选；只问缺少的业务信息，不增加执行确认。不要将查不到BOM猜成采购，也不要要求补非必填字段。\n' +
              '上一步仅需求字段或检索条件校验失败且没有写操作时，可重新调用prepare_material_creation纠正理解。已失败、已完成或结果未知的写操作不能重试新增。最终只依据真实业务回执说明成功；停用子件保留到可信待审核草稿并说明审核前处理。',
          },
        ],
        tools: names.map(toolDefinition),
        temperature: 0.1,
        parallelToolCalls: targets.length > 1,
        timeoutMs: Math.min(30000, deadline - Date.now() - MATERIAL_CREATION_WRITE_BUDGET_MS),
        retries: 0,
        deadline,
        signal,
      });
    } catch (error) {
      if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
      logger.warn('AI物料需求理解未完成', { requestId, code: error.code });
      break;
    }
    const nextCalls = Array.isArray(response.toolCalls) ? response.toolCalls : [];
    if (!nextCalls.length) {
      const cleaned = cleanAgentReply(response.content, false);
      if (!hasUnverifiedBusinessWrite(cleaned)) clarification = cleaned;
      break;
    }
    if (
      nextCalls.some((call) => !names.includes(call?.function?.name)) ||
      nextCalls.length > MAX_SEMANTIC_MATERIAL_TOOL_CALLS - results.length
    )
      break;
    planningMessages.push({
      role: 'assistant',
      content: cleanAgentReply(response.content) || null,
      tool_calls: nextCalls,
    });
    for (const call of nextCalls) {
      if (signal.aborted || Date.now() >= deadline)
        throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
      let args;
      let result;
      try {
        args = plannedToolArguments(
          call.function.name,
          JSON.parse(call.function.arguments),
          executionReq
        );
        result = await this.executeTool(call.function.name, args, executionReq);
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        result = failure(error.message, error.code || 'VALIDATION_ERROR', {
          ...error.extra,
          executed: false,
        });
      }
      calls.push(call);
      results.push(executionEntry(call.function.name, args, result));
      if (progress) {
        progress.calls = calls;
        progress.activeMutation = null;
      }
      planningMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
      if (MUTATION_TOOLS.has(call.function.name) || result.operationId) {
        if (result.success === true && result.executed === true) {
          materialRequestPlanner.completeSemanticMaterialTarget(executionReq, args);
          if (
            materialRequestPlanner.getSemanticMaterialTargets(executionReq).length ||
            materialRequestPlanner.getUnpreparedSemanticSpecs(executionReq).length
          )
            continue;
        }
        await recoverCloneReference({
          messages,
          calls,
          results,
          executionReq,
          requestId,
          deadline,
          signal,
          progress,
          executeTool: (name, input, request) => this.executeTool(name, input, request),
        });
        return {
          ...executionEnvelope(results),
          reply: await this.summarizeCommittedBusinessResults({
            messages,
            calls,
            results,
            requestId,
            deadline,
            signal,
          }),
        };
      }
    }
  }
  if (results.some((entry) => entry.result.executed === true)) {
    const pending = [
      ...materialRequestPlanner
        .getSemanticMaterialTargets(executionReq)
        .map((target) => target.specs),
      ...materialRequestPlanner.getUnpreparedSemanticSpecs(executionReq),
    ];
    return {
      ...executionEnvelope(results),
      reply:
        (await this.summarizeCommittedBusinessResults({
          messages,
          calls,
          results,
          requestId,
          deadline,
          signal,
        })) + (pending.length ? '\n\n尚未完成的型号：' + pending.join('、') : ''),
    };
  }
  return {
    ...executionEnvelope(results),
    reply: clarification
      ? '尚未创建物料。\n\n' + clarification
      : '本次物料需求尚未完成核实，未创建物料或BOM草稿。',
    ...(materialRequestPlanner.pendingMaterialRequest(executionReq)
      ? { pendingMaterialRequest: materialRequestPlanner.pendingMaterialRequest(executionReq) }
      : {}),
  };
}

async function continueMaterialCreation({
  initial,
  messages,
  calls,
  results,
  executionReq,
  requestedMutationNames,
  requestedCreationTool,
  creationConstraints,
  requestId,
  deadline,
  signal,
  progress,
}) {
  const requestedSpecs = creationConstraints.length === 1 ? creationConstraints[0].specs : null;
  const completeSingleTarget =
    typeof requestedSpecs === 'string' &&
    /[A-Za-z]/u.test(requestedSpecs) &&
    parseMaterialCreateIntent(`新增编码，型号 ${requestedSpecs}`)?.specs === requestedSpecs;
  const incomplete = () => ({
    ...executionEnvelope(results),
    reply: `${renderBusinessResultFallback(results)}\n\n${
      creationConstraints.length && (creationConstraints.length > 1 || completeSingleTarget)
        ? '尚未完成新增操作，未创建物料编码或BOM草稿。'
        : '尚未完成新增操作，请提供完整新型号；有指定参考时一并提供参考编码。'
    }`,
  });
  const completed = async () => {
    await recoverCloneReference({
      messages,
      calls,
      results,
      executionReq,
      requestId,
      deadline,
      signal,
      progress,
      executeTool: (name, args, request) => this.executeTool(name, args, request),
    });
    return {
      ...executionEnvelope(results),
      reply: await this.summarizeCommittedBusinessResults({
        messages,
        calls,
        results,
        requestId,
        deadline,
        signal,
      }),
    };
  };
  const readNames = ['query_materials', 'query_product_bom_details', 'query_product_bom_material'];
  const alternativeCreation =
    requestedMutationNames.includes('clone_material_and_bom') &&
    requestedMutationNames.includes('create_material');
  const planningMessages = [
    ...messages,
    {
      role: 'assistant',
      content: cleanAgentReply(initial.content) || null,
      tool_calls: [...calls],
    },
    ...results.map((entry, index) => ({
      role: 'tool',
      tool_call_id: calls[index].id,
      content: JSON.stringify(entry.result),
    })),
  ];
  const reservedWrites = Math.max(1, creationConstraints.length);
  let phaseMutationNames = [];
  for (let round = 0; round < MAX_MATERIAL_PLANNING_ROUNDS; round += 1) {
    if (results.some(({ result }) => result.success !== true)) return incomplete();
    if (signal.aborted) throw signal.reason;
    if (deadline - Date.now() <= 500 || results.length >= MAX_MATERIAL_TOOL_CALLS)
      return incomplete();
    const permissions = await PermissionService.getUserPermissions(executionReq.user.id, true);
    if (signal.aborted) throw signal.reason;
    phaseMutationNames = requestedMutationNames.filter((name) =>
      PermissionUtils.hasAllPermissions(permissions, TOOLS[name].permissions)
    );
    if (
      !phaseMutationNames.length ||
      (!alternativeCreation && phaseMutationNames.length !== requestedMutationNames.length)
    ) {
      results.push({
        tool: requestedCreationTool,
        args: null,
        result: failure('当前账号没有该新增操作所需的业务权限', 'FORBIDDEN', { executed: false }),
      });
      return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
    }
    const permittedReads = readNames.filter((name) =>
      PermissionUtils.hasAllPermissions(permissions, TOOLS[name].permissions)
    );
    const phaseNames = [...phaseMutationNames, ...permittedReads];
    const planningBudgetMs = deadline - Date.now() - MATERIAL_CREATION_WRITE_BUDGET_MS;
    if (planningBudgetMs <= 500) break;
    let continuation;
    try {
      continuation = await UnifiedAIClient.createChatCompletion({
        serviceName: 'ERP Agent material creation',
        requestId,
        messages: [
          ...planningMessages,
          {
            role: 'system',
            content:
              `当前用户明确要求新增，已经返回的查询仅供核验，尚未创建编码或BOM。完整用户字段必须保留：${JSON.stringify(creationConstraints)}。\n` +
              '请继续调用建档工具；确有必要时可继续查询真实物料或BOM资料，不能把仅查询作为完成。来源未知时让后台按真实主数据核实，不能因查不到BOM推断为采购，不能自行添加external来源或推算编码。没有指定参考时不得从近似查询列表任取首行。保留完整型号的空格、米数及全部字母后缀，不增加额外确认。只有真实必填信息缺失或参考歧义时才询问，按实际回执说明结果。',
          },
        ],
        tools: phaseNames.map(toolDefinition),
        temperature: 0.1,
        timeoutMs: Math.min(30000, planningBudgetMs),
        retries: 0,
        deadline,
        signal,
      });
    } catch (error) {
      if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
      logger.warn('AI物料新增规划未完成', { requestId, code: error.code });
      return incomplete();
    }
    if (signal.aborted) throw signal.reason;
    const nextCalls = Array.isArray(continuation?.toolCalls) ? continuation.toolCalls : [];
    if (!nextCalls.length) break;
    if (
      nextCalls.some((call) => !phaseNames.includes(call?.function?.name)) ||
      nextCalls.filter((call) => MUTATION_TOOLS.has(call.function.name)).length > reservedWrites
    )
      return incomplete();
    const onlyReads = nextCalls.every((call) => !MUTATION_TOOLS.has(call.function.name));
    if (nextCalls.length > MAX_MATERIAL_TOOL_CALLS - results.length) {
      if (onlyReads) break;
      return incomplete();
    }
    // Further model queries cannot consume the budget needed for the actual
    // request. The business resolver performs its own authoritative reads.
    if (onlyReads && results.length + nextCalls.length + reservedWrites > MAX_MATERIAL_TOOL_CALLS)
      break;
    planningMessages.push({
      role: 'assistant',
      content: cleanAgentReply(continuation.content) || null,
      tool_calls: nextCalls,
    });
    for (const call of nextCalls) {
      if (signal.aborted || Date.now() >= deadline)
        throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
      let args;
      let argumentFailure;
      try {
        args = plannedToolArguments(
          call.function.name,
          JSON.parse(call.function.arguments),
          executionReq
        );
      } catch (error) {
        args = null;
        if (error.code === 'MATERIAL_REQUEST_MISMATCH')
          argumentFailure = failure(error.message, error.code, { executed: false });
      }
      calls.push(call);
      if (progress) progress.calls = calls;
      const result =
        argumentFailure || (await this.executeTool(call.function.name, args, executionReq));
      const entry = executionEntry(call.function.name, args, result);
      results.push(entry);
      if (progress) progress.activeMutation = null;
      planningMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
      // A failed or unknown commit is never followed by another creation.
      if (MUTATION_TOOLS.has(call.function.name) || result.success !== true) {
        if (onlyReads) return incomplete();
        if (result.success !== true || reservedWrites === 1) return completed();
      }
    }
    if (!onlyReads) return completed();
  }
  if (
    !completeSingleTarget ||
    !results.some(({ tool, result }) => tool === 'query_materials' && result.success === true) ||
    results.some(
      ({ tool, result }) =>
        result.success !== true || MUTATION_TOOLS.has(tool) || result.operationId
    ) ||
    results.length >= MAX_MATERIAL_TOOL_CALLS ||
    signal.aborted ||
    deadline - Date.now() <= 500
  )
    return incomplete();
  const name = phaseMutationNames.includes(requestedCreationTool)
    ? requestedCreationTool
    : phaseMutationNames[0];
  if (!name) return incomplete();
  // Recover only the original, uniquely specified task after real reads and
  // model participation. No queried candidate becomes an implicit reference;
  // permissions, source resolution, transactions and durable operation IDs
  // remain enforced by the same business execution path as a model tool call.
  let args;
  let argumentFailure;
  try {
    args = plannedToolArguments(
      name,
      {
        [name === 'clone_material_and_bom' ? 'newSpecs' : 'specs']: creationConstraints[0].specs,
      },
      executionReq
    );
  } catch (error) {
    args = null;
    argumentFailure = failure(error.message, error.code || 'VALIDATION_ERROR', {
      executed: false,
    });
  }
  const call = {
    id: `material-creation-recovery-${requestId}-${calls.length}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
  calls.push(call);
  if (progress) progress.calls = calls;
  const result = argumentFailure || (await this.executeTool(name, args, executionReq));
  results.push(executionEntry(name, args, result));
  if (progress) progress.activeMutation = null;
  return completed();
}

async function finishUnsupportedBusinessChange({
  initial,
  messages,
  tools,
  calls,
  results,
  executionReq,
  requestId,
  deadline,
  signal,
  progress,
}) {
  const envelope = () => (results.length ? executionEnvelope(results) : { toolUsed: null });
  const incomplete = (content = '') => ({
    ...envelope(),
    reply: `本次尚未执行业务操作。${
      results.some(({ result }) => result.success !== true)
        ? `\n\n${renderBusinessResultFallback(results)}`
        : content && !hasUnverifiedBusinessWrite(content) && !hasBusinessToolProtocol(content)
          ? `\n\n${cleanAgentReply(content, false)}`
          : '请在对应业务页面核对具体单据并办理。'
    }`,
  });
  const navigations = () =>
    results.filter(({ result }) => result.success === true && result.type === 'navigation');
  const completedNavigation = () => ({
    ...envelope(),
    reply: navigations()
      .map(({ result }) => `${result.message}。[前往${result.targetName}](${result.targetRoute})`)
      .join('\n\n'),
  });
  if (results.some(({ result }) => result.success !== true)) return incomplete();
  if (navigations().length) return completedNavigation();
  const navigationTool = tools.find((tool) => tool.function.name === 'system_navigation');
  if (!navigationTool || calls.length >= MAX_TOOL_CALLS || deadline - Date.now() <= 500)
    return incomplete();
  if (signal.aborted) throw signal.reason;

  let continuation;
  try {
    continuation = await UnifiedAIClient.createChatCompletion({
      serviceName: 'ERP Agent business navigation',
      requestId,
      messages: [
        ...messages,
        {
          role: 'assistant',
          content: cleanAgentReply(initial.content) || null,
          ...(calls.length ? { tool_calls: calls } : {}),
        },
        ...results.map((item, index) => ({
          role: 'tool',
          tool_call_id: calls[index].id,
          content: JSON.stringify(item.result),
        })),
        {
          role: 'system',
          content:
            '用户要求办理业务变更，当前没有该业务的可执行写工具，以上结果只证明已经读取数据，本次业务操作尚未执行。请按用户业务选择system_navigation提供已有页面入口，由工具核验访问权限；不增加额外AI确认，不宣称已经取消、关闭、提交或审核。没有相应入口或确实缺少必要业务信息时简要说明。',
        },
      ],
      tools: [navigationTool],
      temperature: 0.1,
      timeoutMs: Math.min(45000, deadline - Date.now()),
      retries: 2,
      deadline,
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    logger.warn('AI 业务页面导航规划未完成', { requestId, code: error.code });
    return incomplete();
  }
  const nextCalls = Array.isArray(continuation.toolCalls) ? continuation.toolCalls : [];
  if (!nextCalls.length) return incomplete(continuation.content);
  if (
    nextCalls.length > MAX_TOOL_CALLS - calls.length ||
    nextCalls.some((call) => call?.function?.name !== 'system_navigation')
  )
    return incomplete();
  if (progress) progress.calls = [...calls, ...nextCalls];
  for (const call of nextCalls) {
    if (signal.aborted || Date.now() >= deadline)
      throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
    let args;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      args = null;
    }
    const result = await this.executeTool('system_navigation', args, executionReq);
    results.push({ tool: 'system_navigation', args, result });
  }
  if (results.some(({ result }) => result.success !== true)) return incomplete();
  return navigations().length ? completedNavigation() : incomplete();
}

async function summarizeCommittedBusinessResults({
  messages,
  calls,
  results,
  requestId,
  deadline,
  signal,
}) {
  const writes = results.filter(({ tool }) => MUTATION_TOOLS.has(tool));
  const materialCreation = writes.some(({ tool }) =>
    ['clone_material_and_bom', 'create_material'].includes(tool)
  );
  const fallback = renderBusinessResultFallback(materialCreation ? writes : results);
  if (
    writes.some(
      ({ result }) => result.data?.bomDependencyReview?.requiresResolutionBeforeApproval === true
    )
  )
    return fallback;
  if (
    !writes.length ||
    calls.length !== results.length ||
    results.some(({ result }) => result?.success !== true) ||
    writes.some(
      ({ result }) =>
        result.executed !== true ||
        result.transactionCommitted === null ||
        result.transactionCommitted === false ||
        ['mutation_preview', 'mutation_pending'].includes(result.type)
    )
  )
    return fallback;
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 500 || signal.aborted) return fallback;
  try {
    const final = await UnifiedAIClient.createChatCompletion({
      serviceName: 'ERP Agent summary',
      requestId,
      messages: [
        ...messages,
        {
          role: 'system',
          content:
            '本次工具执行已经结束。仅根据以下真实业务回执，用简洁自然的中文回答用户，不再规划、调用工具或要求重新执行。\n' +
            '总结阶段不提供工具不表示账号只有查询权限；不能把已经成功执行的本次业务描述为无写入权限或尚未执行。\n' +
            '物料编码、完整型号、参考母件、BOM编号、版本及明细数量必须使用回执原值，不能自行生成编码或改变结果。回执只有已执行的成功操作。\n' +
            '新增任务优先回答最终建档回执；中间查询只是核验资料，不先逐次罗列0条、2条等查询结果，不把新增任务写成查询已完成。\n' +
            'status=draft或approvalStatus=unapproved表示新BOM或请购单尚未审核；可以如实说已创建或已保存草稿，并说明业务审核后生效，不得宣称已审核、已生效或已投产。来源母件BOM已审核和历史回执可以正常描述，但不改变本次新草稿状态。\n' +
            '用户没有明确指定绝对子物料单台用量时，型号米数由后台按参考BOM与同系列可信资料推导；只解释回执中的实际用量和基数，不将型号米数直接写成单台用量。\n' +
            '回执含specificationReview时，原文保留其message，说明参考电气子件与目标规格仍需业务审核；不能将复制草稿说成已适配或已验证目标电压。\n' +
            '回执含bomDependencyReview时，原文保留其message，明确成品已建档、BOM仍为待审核草稿，历史停用子件须在审核前维护或替换；不能将其描述为已处理停用状态或可直接生产。\n' +
            '保留实际业务事实，避免重复原始JSON。最终只输出自然中文和必要的Markdown，不输出工具协议、指令、XML、JSON或Emoji。',
        },
        { role: 'assistant', content: null, tool_calls: calls },
        ...results.map((item, index) => ({
          role: 'tool',
          tool_call_id: calls[index].id,
          content: JSON.stringify(item.result),
        })),
      ],
      temperature: 0.1,
      timeoutMs: Math.min(45000, remainingMs),
      retries: 2,
      deadline,
      signal,
    });
    const reply = cleanAgentReply(final?.content);
    if (
      signal.aborted ||
      !reply ||
      final?.toolCalls?.length ||
      hasBusinessToolProtocol(final?.content) ||
      hasConflictingBusinessSummary(reply, results)
    )
      return fallback;
    const reviewText = (value) =>
      value
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]/gu, '')
        .toUpperCase();
    const reviewNotes = writes
      .flatMap(({ result }) => [
        result.data?.specificationReview?.message,
        result.data?.bomDependencyReview?.message,
      ])
      .filter(
        (message) =>
          typeof message === 'string' && message && !reviewText(reply).includes(reviewText(message))
      );
    return reviewNotes.length ? `${reply}\n\n${[...new Set(reviewNotes)].join('\n\n')}` : reply;
  } catch (error) {
    try {
      logger.warn('AI Agent 业务总结未完成，返回原执行回执', {
        requestId,
        code: error.code,
      });
    } catch {
      // Logging cannot turn a committed operation into a failed response.
    }
    return fallback;
  }
}

module.exports = {
  continueSemanticMaterialCreation,
  continueMaterialCreation,
  finishUnsupportedBusinessChange,
  summarizeCommittedBusinessResults,
};
