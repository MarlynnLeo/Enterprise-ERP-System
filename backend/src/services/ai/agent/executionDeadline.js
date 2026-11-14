const { logger } = require('../../../utils/logger');
const { randomUUID } = require('node:crypto');
const { PermissionUtils } = require('../../../utils/authUtils');
const PermissionService = require('../../PermissionService');
const UnifiedAIClient = require('../UnifiedAIClient');
const { recoverCloneReference } = require('../aiCloneReferenceRecovery');
const { isTrustedCloneCandidateContinuation } = require('../aiCloneCandidateContinuation');
const {
  getMaterialCreationConstraints,
  isMaterialCreateCommand,
  getMaterialCreationIntent,
  getMaterialCreationToolChoices,
  isExplicitMutationRequest,
} = require('../aiMaterialCreateIntent');
const { markTrustedCloneContinuation } = require('../AIMaterialCreationRouter');
const materialRequestPlanner = require('../AIMaterialRequestPlanner');
const {
  isBusinessMutationCommand,
  hasUnverifiedBusinessWrite,
} = require('../aiBusinessExecutionFacts');
const { hasUnverifiedToolFreeWrite } = require('../aiToolFreeExecutionFacts');
const { currentDateString } = require('../../../utils/dateUtils');
const {
  MAX_TOOL_CALLS,
  MAX_READ_TOOL_CALLS,
  MAX_READ_ROUNDS,
  BOM_EDIT_TOOLS,
  failure,
  validationError,
  plannedToolArguments,
  getAuthenticatedUser,
} = require('./constantsAndSchemas');
const { TOOLS, MUTATION_TOOLS, requestedMutations, toolDefinition } = require('./toolRegistry');
const {
  cleanAgentReply,
  hasUnexpectedSummaryToolPlan,
  renderBusinessResultFallback,
  executionEntry,
  executionEnvelope,
} = require('./resultFormatting');

async function runWithinDeadline({
  userPrompt,
  history = [],
  bomConversationContext = null,
  cloneCandidateContinuation = null,
  materialRequestContinuation = null,
  req,
  request,
  deadline,
  signal,
  progress,
  onMutationPrepared: notifyPrepared,
  requestId: callerRequestId,
}) {
  const activeReq = req || request;
  const requestId = callerRequestId || activeReq?.requestId || randomUUID();
  const user = getAuthenticatedUser(activeReq);
  if (!user) {
    throw Object.assign(new Error('请先登录'), { statusCode: 401, code: 'UNAUTHORIZED' });
  }
  if (typeof userPrompt !== 'string' || !userPrompt.trim() || userPrompt.length > 8000)
    throw validationError('提问需为 1 至 8000 字符');
  if (
    !Array.isArray(history) ||
    history.length > 40 ||
    history.some(
      (entry) =>
        !entry ||
        !['user', 'assistant'].includes(entry.role) ||
        typeof entry.content !== 'string' ||
        entry.content.length > 8000
    ) ||
    history.reduce((sum, entry) => sum + entry.content.length, 0) > 64000
  )
    throw validationError('对话历史格式或长度无效');
  const actualUserPrompt = userPrompt.trim();
  const continuedClone = isTrustedCloneCandidateContinuation(cloneCandidateContinuation, {
    userPrompt,
    history,
    userId: user.id,
  })
    ? cloneCandidateContinuation
    : null;
  if (continuedClone) userPrompt = continuedClone.businessPrompt;
  const creationConstraints = getMaterialCreationConstraints(userPrompt, history);
  const creationRequested =
    Boolean(continuedClone) ||
    isMaterialCreateCommand(userPrompt) ||
    (creationConstraints.length > 0 &&
      ['clone_material_and_bom', 'create_material'].some((name) =>
        isExplicitMutationRequest(userPrompt, name, history)
      ));
  const permissions = await PermissionService.getUserPermissions(user.id, true);
  if (signal.aborted) throw signal.reason;
  const requestedCreationTool = getMaterialCreationToolChoices(
    getMaterialCreationIntent(userPrompt, history)
  )[0];
  const requestedMutationNames = continuedClone
    ? ['clone_material_and_bom']
    : requestedMutations(userPrompt, history);
  const unsupportedBusinessChange =
    !requestedMutationNames.length && !creationRequested && isBusinessMutationCommand(userPrompt);
  const directPurchaseQuantity =
    /(?:不要|无需|無需|别|別|不)\s*(?:再)?\s*(?:按|计算|計算)\s*(?:库存|庫存)?\s*(?:缺口|缺料|不足|安全库存|安全庫存|最低库存|最低庫存)/u.test(
      userPrompt
    );
  const needsShortageCalculation =
    requestedMutationNames.includes('create_purchase_requisition') &&
    !directPurchaseQuantity &&
    /缺口|缺料|不足|不够|不夠|补足|補足|补齐|補齊|(?:补到|補到|补至|補至).{0,8}(?:安全库存|安全庫存|最低库存|最低庫存)/u.test(
      userPrompt
    );
  const needsInventoryRead =
    requestedMutationNames.includes('create_purchase_requisition') &&
    (needsShortageCalculation ||
      (/库存|庫存/u.test(userPrompt) && /先.{0,20}(?:查|看)/u.test(userPrompt)));
  const executionReq = {
    ...activeReq,
    user,
    signal,
    history,
    userPrompt: userPrompt.trim(),
    requestId,
    onMutationPrepared: (operation, connection) => {
      if (progress) progress.activeMutation = operation;
      return (notifyPrepared || activeReq.onMutationPrepared)?.(operation, connection);
    },
  };
  if (continuedClone) markTrustedCloneContinuation(executionReq);
  materialRequestPlanner.beginMaterialModelPlanning(executionReq, materialRequestContinuation);
  if (progress) progress.materialPlanningRequest = executionReq;
  const tools = Object.entries(TOOLS)
    .filter(
      ([name, tool]) =>
        PermissionUtils.hasAllPermissions(permissions, tool.permissions) &&
        (!tool.mutation ||
          (requestedMutationNames.includes(name) &&
            !(needsInventoryRead && name === 'create_purchase_requisition')))
    )
    .map(([name]) => toolDefinition(name));
  const messages = [
    {
      role: 'system',
      content:
        '你是ERP智能业务助手。业务事实通过当前账号授权的查询工具获取；用户明确要求变更时直接调用对应写工具完成操作，不增加额外确认步骤。以工具返回的真实执行结果回答，禁止编造成功。\n' +
        '普通问候、感谢、自我介绍和业务流程解释使用简洁自然回复；历史已创建的编码或BOM不代表当前用户要求再次写入。\n' +
        '用户要新增物料时先调用prepare_material_creation，用语义理解原话而不是要求固定句式。用户说开料号、做一款新型号、沿原型号加后缀、买来的零件或自己生产的物料，都按实际需求提取完整字段。通过该只读工具获取当前授权范围的真实候选后再执行建档。只询问流程、查询资料、取消、引用旧失败、感谢或已完成任务不准备新档案。\n' +
        '分类沿用参考表示继承参考的真实分类；沿用后明确给出的分类名称或编码仍是用户指定目标，保留该要求并核对真实分类，不能静默退回参考分类。分类含糊时只问分类，续答中的分类选择不替换原物料参考。\n' +
        `当前业务日期为${currentDateString()}。采购订单逾期可用query_purchase_orders的overdue=true筛选；asOfDate仅在用户指定核对截止日时填写，startDate/endDate表示下单日期，不能代替交期。根据statistics和overdueSummary核对全部范围，区分未交足、已交足待检验/入库、未设置交期，不能凭第一页判断有没有逾期。明确查看某张订单的物料明细时可按准确订单号查询并设includeItems=true。\n` +
        '查询库存时，用户明确提供完整物料编码则使用query_inventory_stock的materialCode参数，保留全部字符和前导零；keyword用于名称、型号或编码片段搜索。不要把编码前缀相同的其它物料合并到指定编码的库存。\n' +
        '物料和BOM写入必须指定唯一目标编码或完整型号；缺少目标或存在候选歧义时说明所缺信息，禁止猜测或选择全库最近记录。\n' +
        '新增物料统一支持成品、半成品、零部件、原材料和包装物。物料类型、采购/自制/外协来源、是否创建BOM分别处理，不能因为是自制就要求BOM，也不能因为没有BOM就猜成采购。明确只建档、零部件、原材料和包装物用create_material；明确复制BOM用clone_material_and_bom，零部件有自己的BOM时也可以复制。普通成品或半成品请求由后台核对真实参考，有可用BOM时复制草稿，无BOM时仍可建档并如实说明未创建BOM。新规格完整保留全部后缀。类型和分类仅使用用户明确字段或真实主数据，不推测分类ID、来源ID或编码。向已有BOM添加现有零件用add_bom_material，建立新零件编码用create_material；不能混淆这两项业务。无需补税率、负责人、生产组等非必填信息，不能只查询后宣称无法新增。\n' +
        '指定参考时使用原参考编码或完整型号；不得改用其它母件。新型号包含5M、3M、10M或米数时，后台按参考BOM的用量和基数、同系列可信资料推导线材用量。用户没有明确要求子件的绝对单台用量时省略customQuantity，不能把型号米数直接当作单台用量；明确指定子件绝对单台用量时才填写customMaterialKeyword和customQuantity。向用户解释实际参考母件、生成的编码和复制的BOM。\n' +
        '编码由数据库发号。用户没有明确指定目标编码时，必须省略newCode/code，不能自行推算、编造或把参考编码当成新增编码。紧凑型号末尾2W等字母后缀不表示米数，未明确要求时不设置customQuantity。\n' +
        '后续修改BOM时从同一会话上下文定位当前成品，将其编码或完整型号填productKeyword；没有上下文时只询问缺少的目标，不选全库最近物料。\n' +
        '查看或编辑刚创建的BOM草稿，用query_product_bom_details读取当前启用BOM的真实行；query_product_bom_material只用于已审核累计用量，不能用来判断草稿能否编辑。先查看原子件的编码、适用系列和单位，再查询相匹配的新子件；可继续调用查询工具缩小候选。已读明细时把返回bomId填入写工具以修改同一版本。多个原子件都换为同一种新子件时，用replace_bom_material的oldMaterialKeywords一次替换所有原编码，不遗漏任一原子件；没有要求改用量时省略quantity。\n' +
        'BOM写操作和克隆只保存待审核草稿，审核后生效；请购单创建为草稿，删除仅适用于草稿。不得将保存草稿描述为已审核或已投产。\n' +
        '创建采购申请时，用户明确给出的申购数量就是草稿数量，库存充足也按指定数量创建待审核草稿，不额外要求允许无缺口创建。用户明确要求先查询再变更时，先取得真实数据，再调用对应写工具。只有用户明确要求按缺口、补足需求或补到安全库存时，才按同一准确物料编码和单位核实库存并计算差额；这种按缺口请购的请求在缺口为0时不创建。未返回可用数量时仅按授权范围账面库存计算，不宣称已扣预留，不把系列列表或不完整分页当作某物料的全部库存。\n' +
        '取消、关闭、撤销、提交或审核等销售、库存、生产、检验或财务变更，当前没有对应写工具时使用system_navigation提供业务页面入口，并明确尚未执行。先查询单据状态也须继续提供办理入口，不能只返回查询表格或宣称已完成。\n' +
        '查询失败、无权限或数据为空时如实告知。区分局部列表与全量统计，禁止假造单号、业务事实和操作成功。\n' +
        '以简洁中文和Markdown回答，最终答复不输出工具协议、凭据或Emoji。',
    },
    ...(creationConstraints.length
      ? [
          {
            role: 'system',
            content: `用户明确指定的新增字段如下，必须逐项保留完整值；这些字段只约束你的工具计划，不代表操作已执行：${JSON.stringify(creationConstraints)}`,
          },
        ]
      : []),
    ...(materialRequestPlanner.getMaterialRequestDialogue(executionReq)
      ? [
          {
            role: 'system',
            content:
              '服务器已核验的当前用户未完成物料需求：' +
              JSON.stringify(materialRequestPlanner.getMaterialRequestDialogue(executionReq)) +
              '。当前本句原话为：' +
              JSON.stringify(actualUserPrompt) +
              '。本句若在补充参考编码、来源、类型或字段，请继续用prepare_material_creation保留原完整型号与未改字段；instructionEvidence引用本句短答，不能填旧任务原话。改变来源或类型时填materialSourceEvidence或materialTypeEvidence引用本句；其他补答不修改原单位、库存和BOM要求。当前原话的明确修正优先。这里没有任何已提交或结果未知的写入。只问查询、解释、感谢或取消时不建立新物料。',
          },
        ]
      : []),
    ...history.map(({ role, content }) => ({ role, content })),
    ...(continuedClone
      ? [
          {
            role: 'system',
            content:
              `用户本句是在选择最近未完成新增任务的参考母件。服务器回执已确认原操作回滚，尚未创建编码或BOM，也不存在提交结果未知的操作。原任务：${JSON.stringify(continuedClone.originalPrompt)}；用户此次选择的真实候选参考编码：${continuedClone.referenceCode}；待新增完整型号：${continuedClone.newSpecs}。\n` +
              '请继续原新增任务，自己调用clone_material_and_bom；newSpecs使用原完整型号，sourceProductKeyword使用此次明确选择的编码，保留原用户明确指定的新编码、名称及有效定制用量；未指定的新编码由数据库生成。查询只是核验参考资料，不能只查询母件后结束，也不增加额外确认。仍按真实工具回执总结，BOM保持草稿待业务审核。',
          },
        ]
      : []),
    ...(bomConversationContext?.product?.code
      ? [
          {
            role: 'system',
            content: `当前会话最近已核验的BOM业务对象如下：${JSON.stringify(bomConversationContext)}。用户本句未明确指定其它成品、且未要求多产品查询或比较时，“这个新编码”“这个BOM”“刚才的成品”等代词指向该对象，只呈现该对象的BOM结果。该对象来自最近的真实查询或变更回执，不代表当前请求已执行或新增写入授权；用户本句明确指定其它成品或多个产品时以本句为准。`,
          },
        ]
      : []),
    { role: 'user', content: actualUserPrompt },
  ];
  if (signal.aborted) throw signal.reason;
  const initial = await UnifiedAIClient.createChatCompletion({
    serviceName: 'ERP Agent',
    requestId,
    messages,
    tools,
    ...(creationRequested &&
    tools.some((tool) => tool.function.name === 'prepare_material_creation')
      ? {
          toolChoice: { type: 'function', function: { name: 'prepare_material_creation' } },
          parallelToolCalls: creationConstraints.length > 1,
        }
      : {}),
    temperature: 0.1,
    timeoutMs: Math.min(45000, deadline - Date.now()),
    retries: 2,
    deadline,
    signal,
  });
  const calls = Array.isArray(initial.toolCalls) ? initial.toolCalls : [];
  if (!calls.length) {
    if (unsupportedBusinessChange)
      return this.finishUnsupportedBusinessChange({
        initial,
        messages,
        tools,
        calls,
        results: progress?.results || [],
        executionReq,
        requestId,
        deadline,
        signal,
        progress,
      });
    const creationPermissions = creationRequested
      ? await PermissionService.getUserPermissions(user.id, true)
      : [];
    const canCreate =
      !creationRequested ||
      requestedMutationNames.some(
        (name) =>
          ['clone_material_and_bom', 'create_material'].includes(name) &&
          PermissionUtils.hasAllPermissions(creationPermissions, TOOLS[name].permissions)
      );
    const cleaned = cleanAgentReply(initial.content, false);
    let reply = creationRequested
      ? canCreate
        ? creationConstraints.length
          ? '尚未完成新增操作：模型未返回建档操作，未创建物料编码或BOM草稿。请重试本次请求。'
          : '尚未完成新增操作，请提供完整新型号；有指定参考时一并提供参考编码。'
        : '当前账号没有该新增操作所需的业务权限。'
      : cleaned;
    if (!creationRequested && requestedMutationNames.length) {
      const currentPermissions = await PermissionService.getUserPermissions(user.id, true);
      const authorized = requestedMutationNames.every((name) =>
        PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
      );
      reply = authorized
        ? `业务操作尚未完成。${cleaned && !hasUnverifiedBusinessWrite(cleaned) ? `\n\n${cleaned}` : '请重试本次请求。'}`
        : '当前账号没有本次操作所需的业务权限。';
    } else if (!creationRequested && hasUnverifiedToolFreeWrite(cleaned, history)) {
      reply = '本次尚未执行业务操作，未创建或提交单据。';
    }
    return {
      reply,
      toolUsed: null,
      ...(materialRequestPlanner.pendingMaterialRequest(executionReq)
        ? { pendingMaterialRequest: materialRequestPlanner.pendingMaterialRequest(executionReq) }
        : {}),
    };
  }
  if (
    requestedMutationNames.length &&
    requestedMutationNames.every((name) => BOM_EDIT_TOOLS.has(name)) &&
    !calls.some((call) => call.function.name === 'prepare_material_creation')
  ) {
    return this.runBomEditing({
      initial,
      messages,
      tools,
      executionReq,
      requestId,
      deadline,
      signal,
      progress,
    });
  }
  if (calls.length > MAX_TOOL_CALLS)
    return { reply: '本次查询涉及过多操作，请拆分为最多四项业务查询。', toolUsed: null };
  if (progress) progress.calls = calls;
  const results = progress?.results || [];
  for (const call of calls) {
    if (signal.aborted || Date.now() >= deadline)
      throw (
        signal.reason ||
        Object.assign(new Error('AI处理已达到时间上限'), {
          code: 'AI_DEADLINE_EXCEEDED',
          statusCode: 503,
        })
      );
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
    const result =
      argumentFailure ||
      (needsInventoryRead && call.function.name === 'create_purchase_requisition'
        ? failure(
            '库存核验尚未完成，未创建采购申请；请重试查询后按缺口创建的请求',
            'INVENTORY_READ_REQUIRED',
            { executed: false }
          )
        : await this.executeTool(call.function.name, args, executionReq));
    results.push(executionEntry(call.function.name, args, result));
    if (progress) progress.activeMutation = null;
  }
  if (
    calls.some((call) => call.function.name === 'prepare_material_creation') &&
    !results.some((entry) => MUTATION_TOOLS.has(entry.tool) || entry.result.operationId)
  )
    return this.continueSemanticMaterialCreation({
      initial,
      messages,
      calls,
      results,
      executionReq,
      requestId,
      deadline,
      signal,
      progress,
    });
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
  let execution = executionEnvelope(results);
  if (
    unsupportedBusinessChange &&
    !results.some(({ tool, result }) => MUTATION_TOOLS.has(tool) && result.executed === true)
  )
    return this.finishUnsupportedBusinessChange({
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
    });
  if (results.every(({ result }) => result.type === 'navigation')) {
    return {
      ...execution,
      reply: results
        .map(({ result }) => `${result.message}。[前往${result.targetName}](${result.targetRoute})`)
        .join('\n\n'),
    };
  }
  // Summaries explain successful writes while the execution envelope keeps
  // their committed facts available when the model cannot finish.
  if (
    results.some(
      ({ tool, result }) =>
        MUTATION_TOOLS.has(tool) || result.type === 'mutation_preview' || result.operationId
    )
  ) {
    return {
      ...execution,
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
  if (
    creationRequested &&
    requestedMutationNames.length &&
    requestedMutationNames.every((name) =>
      ['clone_material_and_bom', 'create_material'].includes(name)
    ) &&
    calls.some((call) => call.function.name !== 'system_navigation')
  ) {
    return this.continueMaterialCreation({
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
    });
  }
  // Explicit read-then-write requests get one bounded planning phase. Only
  // requested mutations are offered, and every execution rechecks permissions.
  if (
    requestedMutationNames.length &&
    calls.some(
      (call) =>
        !MUTATION_TOOLS.has(call.function.name) && call.function.name !== 'system_navigation'
    )
  ) {
    const incomplete = creationRequested
      ? '尚未完成新增操作，请重试新增请求。'
      : '后续业务操作尚未完成，请重试本次请求。';
    if (results.some(({ result }) => !result.success) || results.length >= MAX_TOOL_CALLS) {
      return { ...execution, reply: `${renderBusinessResultFallback(results)}\n\n${incomplete}` };
    }
    const currentPermissions = await PermissionService.getUserPermissions(user.id, true);
    if (signal.aborted) throw signal.reason;
    const alternativeCreation =
      requestedMutationNames.includes('clone_material_and_bom') &&
      requestedMutationNames.includes('create_material');
    const availableCreation = requestedMutationNames.some(
      (name) =>
        ['clone_material_and_bom', 'create_material'].includes(name) &&
        PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
    );
    const denied = requestedMutationNames
      .filter(
        (name) => !PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
      )
      .filter(
        (name) =>
          !(
            alternativeCreation &&
            availableCreation &&
            ['clone_material_and_bom', 'create_material'].includes(name)
          )
      );
    if (denied.length) {
      results.push(
        ...denied.map((name) => ({
          tool: name,
          args: null,
          result: failure('当前账号没有该业务操作所需的权限', 'FORBIDDEN', { executed: false }),
        }))
      );
      return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
    }
    let phaseMutationNames = alternativeCreation
      ? requestedMutationNames.filter((name) =>
          PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
        )
      : requestedMutationNames;
    let shortageFacts;
    if (needsShortageCalculation) {
      shortageFacts = await this.preparePurchaseShortage({
        userPrompt,
        calls,
        results,
        executionReq,
        deadline,
        signal,
        progress,
        reservedWrites: requestedMutationNames.length,
      });
      if (!shortageFacts.success || shortageFacts.shortageQuantity === 0) {
        phaseMutationNames = requestedMutationNames.filter(
          (name) => name !== 'create_purchase_requisition'
        );
        if (!shortageFacts.success) {
          calls.push({
            id: `purchase-stock-validation-${calls.length}`,
            type: 'function',
            function: { name: 'create_purchase_requisition', arguments: '{}' },
          });
          if (progress) progress.calls = calls;
          results.push({
            tool: 'create_purchase_requisition',
            args: null,
            result: { ...shortageFacts, executed: false },
          });
        }
      }
      execution = executionEnvelope(results);
      if (!phaseMutationNames.length)
        return { ...execution, reply: renderBusinessResultFallback(results) };
    }
    if (deadline - Date.now() <= 500 || signal.aborted) {
      return { ...execution, reply: `${renderBusinessResultFallback(results)}\n\n${incomplete}` };
    }
    let continuation;
    try {
      continuation = await UnifiedAIClient.createChatCompletion({
        serviceName: creationRequested
          ? 'ERP Agent material creation'
          : 'ERP Agent business planning',
        requestId,
        messages: [
          ...messages,
          {
            role: 'assistant',
            content: cleanAgentReply(initial.content) || null,
            tool_calls: calls,
          },
          ...results.map((item, index) => ({
            role: 'tool',
            tool_call_id: calls[index].id,
            content: JSON.stringify(item.result),
          })),
          {
            role: 'system',
            content:
              creationRequested && requestedCreationTool === 'clone_material_and_bom'
                ? '当前用户要求新增型号及物料编码，查询只是资料核验。请继续调用建档工具，后台统一核对真实物料类型、来源与BOM。成品和半成品有可用参考BOM时复制草稿；零部件、原材料、包装物或无BOM参考也可独立建档，不要求必须采购。明确复制BOM的请求仍须实际复制；明确只建档则不复制。保留完整新型号与原参考，不猜来源或编码，只有真实必填信息缺失或歧义时才询问。'
                : creationRequested
                  ? '用户明确新增物料档案。成品、半成品、零部件、原材料与包装物均支持建档，来源可以采购、自制或外协。请调用create_material并继承真实参考属性，保留完整规格、用户明确的类型和分类，不猜来源ID或编码，不增加额外确认。'
                  : needsShortageCalculation
                    ? '用户明确要求按缺口创建采购申请。根据已核实的准确物料编码、单位和库存差额调用本阶段的写工具；无缺口不创建，目标歧义或分页不完整不得猜测。保存请购草稿和删除指定草稿保留原业务审核规则，无须额外确认。若缺少真实业务信息，说明缺少的字段，禁止编造成功。'
                    : '用户明确要求查询后继续办理业务。根据以上真实结果和用户给出的字段，调用本阶段提供的写工具。创建采购申请时按用户指定的申购数量保存草稿，库存充足也办理，不计算库存差额，不要求允许无缺口创建或额外确认。保存请购草稿、删除指定草稿或修改BOM保留原业务审核规则。只有目标或必填业务字段确实不明确时才询问，禁止编造成功。',
          },
        ],
        tools: phaseMutationNames.map(toolDefinition),
        temperature: 0.1,
        timeoutMs: Math.min(45000, deadline - Date.now()),
        retries: 2,
        deadline,
        signal,
      });
    } catch (error) {
      if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
      logger.warn('AI后续业务规划未完成', { requestId, code: error.code });
      return {
        ...execution,
        reply: `${renderBusinessResultFallback(results)}\n\n${incomplete}`,
      };
    }
    const nextCalls = Array.isArray(continuation.toolCalls) ? continuation.toolCalls : [];
    if (
      nextCalls.length > MAX_TOOL_CALLS - results.length ||
      nextCalls.some((call) => !phaseMutationNames.includes(call?.function?.name)) ||
      (needsShortageCalculation &&
        nextCalls.filter((call) => call?.function?.name === 'create_purchase_requisition').length >
          1)
    ) {
      return {
        ...execution,
        reply: `${renderBusinessResultFallback(results)}\n\n本次规划超出操作范围，后续操作未完成，请拆分请求。`,
      };
    }
    if (!nextCalls.length) {
      return {
        ...execution,
        reply: `${renderBusinessResultFallback(results)}\n\n${
          creationRequested
            ? creationConstraints.length
              ? '物料查询已完成，尚未完成新增操作：模型未返回建档操作，未创建物料编码或BOM草稿。请重试本次请求。'
              : '物料查询已完成，尚未完成新增操作。请提供完整新型号；有指定参考时一并提供参考编码。'
            : `本次未执行后续业务操作。${hasUnverifiedBusinessWrite(continuation.content) ? '' : cleanAgentReply(continuation.content)}`
        }`,
      };
    }
    if (progress) progress.calls = [...calls, ...nextCalls];
    for (const call of nextCalls) {
      if (signal.aborted || Date.now() >= deadline)
        throw (
          signal.reason ||
          Object.assign(new Error('AI处理已达到时间上限'), {
            code: 'AI_DEADLINE_EXCEEDED',
            statusCode: 503,
          })
        );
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
      let result;
      if (argumentFailure) {
        result = argumentFailure;
      } else if (needsShortageCalculation && call.function.name === 'create_purchase_requisition') {
        if (
          typeof args?.materialKeyword !== 'string' ||
          args.materialKeyword.trim() !== shortageFacts.materialCode
        ) {
          result = failure(
            '请购对象与已核实库存的完整物料编码不一致，未创建采购申请',
            'INVENTORY_TARGET_MISMATCH',
            { executed: false }
          );
        } else {
          const explicitRemark =
            /(?:备注|備註)\s*(?:为|為|是|[:：=])?\s*[“「『"]([^”」』"\n]{1,200})[”」』"]/u.exec(
              userPrompt
            )?.[1] ||
            /(?:备注|備註)\s*(?:为|為|是|[:：=])\s*([^，,。;；\n]{1,200})/u
              .exec(userPrompt)?.[1]
              ?.trim();
          args = {
            ...args,
            materialKeyword: shortageFacts.materialCode,
            quantity: shortageFacts.shortageQuantity,
            ...(args.remarks !== undefined || explicitRemark
              ? {
                  remarks:
                    explicitRemark ||
                    (typeof args.remarks === 'string' &&
                    args.remarks.trim() &&
                    userPrompt.includes(args.remarks.trim())
                      ? args.remarks
                      : `按核实需求${shortageFacts.requiredQuantity}${shortageFacts.unit}减查询库存${shortageFacts.stockQuantity}${shortageFacts.unit}，请购缺口${shortageFacts.shortageQuantity}${shortageFacts.unit}。`),
                }
              : {}),
          };
          result = await this.executeTool(call.function.name, args, executionReq);
          if (result.success)
            result = { ...result, note: shortageFacts.note, inventoryShortage: shortageFacts };
        }
      } else {
        result = await this.executeTool(call.function.name, args, executionReq);
      }
      results.push(executionEntry(call.function.name, args, result));
      if (progress) progress.activeMutation = null;
    }
    const completedCalls = [...calls, ...nextCalls];
    await recoverCloneReference({
      messages,
      calls: completedCalls,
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
        calls: completedCalls,
        results,
        requestId,
        deadline,
        signal,
      }),
    };
  }
  return finishReadQueries({
    initial,
    messages,
    tools,
    calls,
    results,
    execution,
    executionReq,
    requestId,
    deadline,
    signal,
    progress,
    executeTool: (name, args, request) => this.executeTool(name, args, request),
  });
}

const READ_CONTINUATION_SYSTEM_PROMPT =
  '请根据每次工具返回的真实success、status、approvalStatus、data、statistics和draftDerived作答。\n' +
  '当前阶段仅支持只读查询，不能宣称缺少写权限（只有工具返回FORBIDDEN才说明无权限）。若已返回的数据尚不足以完整回答问题（例如先查到物料列表，还需继续查询BOM明细、齐套分析或库存明细），请继续调用匹配的只读查询工具；若数据已完整，请直接用专业、严谨、清晰的自然中文和 Markdown 向用户陈述结果。\n' +
  '【采购订单核对】：若工具返回statistics与overdueSummary，先回答截至核对日期有多少张逾期未完成订单，再区分未交足、已交足待检验/入库及缺少交期或有效明细的情况。统计是当前筛选和账号可见范围全量，表格只是当前页；不得把当前页条数当逾期总数，未设置交期不能描述为按期完成。\n' +
  '【销售订单格式特别要求】：若包含客户销售订单或交付跟踪数据（query_sales_orders），严禁输出大段原始未排版的 JSON，必须使用和 BOM 多级展开一样清晰美观的 Markdown 表格呈现订单信息及订单内部的产品/物料明细（表头包含：序号、物料编码、物料名称、规格型号、订货数量、单位、实时库存、单价、金额）！\n' +
  '【严厉禁令】：\n' +
  '1. 严禁输出任何 <|DSML|...>、<｜DSML｜...>、XML 标签、JSON 指令或工具调用代码！\n' +
  '2. 严禁输出任何 Emoji 表情符号，保持严谨清爽的制造业商务风格。\n' +
  '3. 最终只输出面向终端用户的自然中文陈述与 Markdown 表格。';

const FORCED_READ_SUMMARY_SYSTEM_PROMPT =
  '工具调用已经结束，请仅基于下面汇总的真实查询结果用专业、严谨、清晰的自然中文与 Markdown 回答用户。\n' +
  '不得编造未查出的数据，不得输出 <|DSML|...>、<｜DSML｜...>、XML 标签、JSON 指令或工具调用代码，不得输出 Emoji。';

function canonicalToolCallKey(name, rawArgs) {
  try {
    const parsed = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `${name}:${JSON.stringify(parsed ?? {})}`;
    }
    const sorted = Object.keys(parsed)
      .sort()
      .reduce((acc, key) => {
        acc[key] = parsed[key];
        return acc;
      }, {});
    return `${name}:${JSON.stringify(sorted)}`;
  } catch {
    return `${name}:${String(rawArgs ?? '')}`;
  }
}

function serializeReadResultsForSummary(results) {
  return (
    '以下为本轮已执行的只读查询结果（按执行顺序）：\n' +
    results
      .map(
        (entry, index) =>
          `${index + 1}. 工具 ${entry.tool}（参数 ${JSON.stringify(entry.args ?? {})}）返回：\n${JSON.stringify(entry.result)}`
      )
      .join('\n\n')
  );
}

/**
 * 在只读查询阶段执行有界多轮工具续调与结果汇总。
 */
async function finishReadQueries({
  initial,
  messages,
  tools,
  calls,
  results,
  execution,
  executionReq,
  requestId,
  deadline,
  signal,
  progress,
  executeTool,
}) {
  const readTools = Array.isArray(tools)
    ? tools.filter((tool) => tool?.function?.name && !MUTATION_TOOLS.has(tool.function.name))
    : [];
  const readToolNames = new Set(readTools.map((tool) => tool.function.name));
  const trackedCalls = [...calls];
  const entryRounds = results.map(() => 1);
  const executedCallKeys = new Set(
    calls.map((call) => canonicalToolCallKey(call.function.name, call.function.arguments))
  );
  const loopMessages = [
    ...messages,
    { role: 'system', content: READ_CONTINUATION_SYSTEM_PROMPT },
    { role: 'assistant', content: cleanAgentReply(initial.content) || null, tool_calls: calls },
    ...results.map((item, index) => ({
      role: 'tool',
      tool_call_id: calls[index].id,
      content: JSON.stringify(item.result),
    })),
  ];

  let final = null;
  let needsForcedSummary = false;
  let readRounds = 1;
  let currentExecution = execution;

  while (readRounds < MAX_READ_ROUNDS) {
    const remainingMs = deadline - Date.now();
    if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
    if (remainingMs <= 500 || signal.aborted) {
      return { ...currentExecution, reply: renderBusinessResultFallback(results) };
    }

    const allowMoreReadTools = readTools.length > 0 && results.length < MAX_READ_TOOL_CALLS;
    let next;
    try {
      next = await UnifiedAIClient.createChatCompletion({
        serviceName: readRounds === 1 ? 'ERP Agent summary' : 'ERP Agent read',
        requestId,
        messages: loopMessages,
        ...(allowMoreReadTools ? { tools: readTools } : {}),
        temperature: 0.1,
        timeoutMs: Math.min(45000, remainingMs),
        retries: 2,
        deadline,
        signal,
      });
    } catch (summaryErr) {
      if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
      logger.warn('AI Agent 只读继续分析或总结回复生成失败，降级为业务结果直出模板', {
        requestId,
        round: readRounds,
        code: summaryErr.code,
      });
      needsForcedSummary = false;
      break;
    }

    const nextCalls = Array.isArray(next?.toolCalls) ? next.toolCalls : [];
    if (!nextCalls.length) {
      final = next;
      needsForcedSummary = false;
      break;
    }

    if (!allowMoreReadTools) {
      final = next;
      needsForcedSummary = false;
      break;
    }
    // 只读续调循环内拒绝执行写入工具或未授权工具，直接降级直出模板
    if (nextCalls.some((call) => !readToolNames.has(call?.function?.name))) {
      needsForcedSummary = false;
      break;
    }

    const remainingBudget = MAX_READ_TOOL_CALLS - results.length;
    const acceptedCalls = nextCalls.slice(0, Math.min(MAX_TOOL_CALLS, remainingBudget));
    if (!acceptedCalls.length) {
      needsForcedSummary = true;
      break;
    }

    const hasNovelCall = acceptedCalls.some(
      (call) =>
        !executedCallKeys.has(canonicalToolCallKey(call.function.name, call.function.arguments))
    );
    if (!hasNovelCall) {
      needsForcedSummary = false;
      break;
    }

    readRounds += 1;
    needsForcedSummary = true;
    const roundToolMessages = [];
    for (const call of acceptedCalls) {
      if (signal.aborted || Date.now() >= deadline) {
        throw (
          signal.reason ||
          Object.assign(new Error('AI处理已达到时间上限'), {
            code: 'AI_DEADLINE_EXCEEDED',
            statusCode: 503,
          })
        );
      }
      const key = canonicalToolCallKey(call.function.name, call.function.arguments);
      if (executedCallKeys.has(key)) {
        roundToolMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(
            failure(
              '相同参数的查询已在前一步执行，请直接使用已返回的数据。',
              'DUPLICATE_TOOL_CALL',
              {
                executed: false,
              }
            )
          ),
        });
        continue;
      }

      let args = null;
      let argumentFailure = null;
      try {
        args = plannedToolArguments(
          call.function.name,
          JSON.parse(call.function.arguments || '{}'),
          executionReq
        );
      } catch (error) {
        if (error.code === 'MATERIAL_REQUEST_MISMATCH') {
          argumentFailure = failure(error.message, error.code, { executed: false });
        } else if (error instanceof SyntaxError) {
          argumentFailure = failure('工具参数格式无效，无法执行查询', 'VALIDATION_ERROR', {
            executed: false,
          });
        }
      }

      const result = argumentFailure || (await executeTool(call.function.name, args, executionReq));
      executedCallKeys.add(key);
      results.push(executionEntry(call.function.name, args, result));
      entryRounds.push(readRounds);
      trackedCalls.push(call);
      if (progress) progress.calls = trackedCalls;
      roundToolMessages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }

    currentExecution = executionEnvelope(results);
    loopMessages.push(
      {
        role: 'assistant',
        content: cleanAgentReply(next.content) || null,
        tool_calls: acceptedCalls,
      },
      ...roundToolMessages
    );
  }

  // 当达到多轮上限/总调用预算耗尽且尚未生成文本回答时，以扁平化查询摘要执行一次无工具收尾总结
  if (!final && needsForcedSummary && results.length) {
    const remainingMs = deadline - Date.now();
    if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
    if (remainingMs > 500 && !signal.aborted) {
      try {
        final = await UnifiedAIClient.createChatCompletion({
          serviceName: 'ERP Agent summary',
          requestId,
          messages: [
            ...messages,
            { role: 'system', content: FORCED_READ_SUMMARY_SYSTEM_PROMPT },
            { role: 'user', content: serializeReadResultsForSummary(results) },
          ],
          temperature: 0.1,
          timeoutMs: Math.min(45000, remainingMs),
          retries: 1,
          deadline,
          signal,
        });
      } catch (forcedErr) {
        if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
        logger.warn('AI Agent 汇总总结失败，降级为业务结果直出模板', {
          requestId,
          code: forcedErr.code,
        });
      }
    }
  }

  const hasUnresolvedFailure = results.some(
    (entry, index) =>
      !entry.result.success &&
      (entry.result.code === 'FORBIDDEN' ||
        !results.some(
          (later, laterIndex) =>
            entryRounds[laterIndex] > entryRounds[index] &&
            later.tool === entry.tool &&
            later.result.success === true
        ))
  );

  let finalReply = cleanAgentReply(final?.content);
  if (
    !finalReply ||
    hasUnexpectedSummaryToolPlan(final) ||
    hasUnverifiedBusinessWrite(finalReply) ||
    hasUnresolvedFailure
  ) {
    finalReply = renderBusinessResultFallback(results);
  }

  return {
    reply: finalReply,
    ...currentExecution,
  };
}

module.exports = {
  runWithinDeadline,
};
