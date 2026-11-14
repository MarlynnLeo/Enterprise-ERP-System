const { logger } = require('../../utils/logger');
const { PermissionUtils } = require('../../utils/authUtils');
const PermissionService = require('../PermissionService');
const DataScopeService = require('../DataScopeService');
const mutationOperations = require('./AIMutationOperationService');
const { verifiedCloneReferenceHint } = require('./aiCloneReferenceRecovery');
const { requestAbortError } = require('./aiRequestAbort');
const { isExplicitMutationRequest } = require('./aiMaterialCreateIntent');
const { resolveMaterialCreationRoute } = require('./AIMaterialCreationRouter');
const materialRequestPlanner = require('./AIMaterialRequestPlanner');
const { mapKeysToCamel } = require('../../utils/fieldMap');
const {
  normalizedMutationResults,
  MAX_RESULT_CHARS,
  failure,
  plannedToolArguments,
  getAuthenticatedUser,
} = require('./agent/constantsAndSchemas');
const {
  PAGES,
  TOOLS,
  validateArguments,
  MUTATION_TOOLS,
  auditReadTool,
} = require('./agent/toolRegistry');
const {
  renderBusinessResultFallback,
  executionEnvelope,
  untilAborted,
} = require('./agent/resultFormatting');
const materialHandlers = require('./agent/materialHandlers');
const bomAndShortageHandlers = require('./agent/bomAndShortageHandlers');
const executionDeadline = require('./agent/executionDeadline');

class AIAgentService {
  static async continueSemanticMaterialCreation(arg0) {
    return materialHandlers.continueSemanticMaterialCreation.call(this, arg0);
  }

  static async continueMaterialCreation(arg0) {
    return materialHandlers.continueMaterialCreation.call(this, arg0);
  }

  static async finishUnsupportedBusinessChange(arg0) {
    return materialHandlers.finishUnsupportedBusinessChange.call(this, arg0);
  }

  static async summarizeCommittedBusinessResults(arg0) {
    return materialHandlers.summarizeCommittedBusinessResults.call(this, arg0);
  }

  static async runBomEditing(arg0) {
    return bomAndShortageHandlers.runBomEditing.call(this, arg0);
  }

  static async preparePurchaseShortage(arg0) {
    return bomAndShortageHandlers.preparePurchaseShortage.call(this, arg0);
  }

  static async executeTool(name, args, req) {
    const user = getAuthenticatedUser(req);
    if (!user) return failure('请先登录', 'UNAUTHORIZED');
    if (!Object.hasOwn(TOOLS, name)) return failure('不支持的工具', 'UNKNOWN_TOOL');
    const originalTool = name;
    let tool = TOOLS[name];
    try {
      args = plannedToolArguments(name, args, req);
    } catch (error) {
      return failure(error.message, error.code || 'VALIDATION_ERROR', {
        ...error.extra,
        executed: false,
      });
    }
    if (!validateArguments(tool, args)) return failure('工具参数不符合要求');
    const permissions = await PermissionService.getUserPermissions(user.id, true);
    const context = { req, user, userPermissions: permissions, history: req?.history || [] };
    let scopeAttached = false;
    if (['clone_material_and_bom', 'create_material'].includes(name)) {
      if (!PermissionUtils.hasAllPermissions(permissions, TOOLS.create_material.permissions))
        return failure('当前账号没有物料建档权限', 'FORBIDDEN', { executed: false });
      if (
        typeof req?.userPrompt === 'string' &&
        !['clone_material_and_bom', 'create_material'].some((candidate) =>
          isExplicitMutationRequest(req.userPrompt, candidate, req.history)
        ) &&
        !materialRequestPlanner.semanticMaterialMutationRequested(req, name, args)
      )
        return failure('当前提问未要求新增物料，未执行操作', 'MUTATION_INTENT_REQUIRED', {
          executed: false,
        });
      try {
        await DataScopeService.attachRequestScope(context);
        scopeAttached = true;
        if (name === 'clone_material_and_bom') {
          const hint = verifiedCloneReferenceHint(req, args);
          if (hint) context.cloneReferenceHint = hint;
        }
        const route = await resolveMaterialCreationRoute(name, args, context);
        const archiveWithinPermission =
          route.name === 'clone_material_and_bom' &&
          route.intent?.bomAction === 'auto' &&
          !PermissionUtils.hasAllPermissions(permissions, TOOLS.clone_material_and_bom.permissions);
        name = archiveWithinPermission ? 'create_material' : route.name;
        tool = TOOLS[name];
        args = plannedToolArguments(
          name,
          archiveWithinPermission ? route.archiveArgs : route.args,
          req
        );
        if (route.cloneReferenceHint) context.cloneReferenceHint = route.cloneReferenceHint;
      } catch (error) {
        const businessError = [400, 403, 404, 409].includes(error.statusCode);
        return failure(
          businessError ? error.message : '新增物料资料核对未完成，请重试',
          businessError ? error.code || 'VALIDATION_ERROR' : 'MATERIAL_REFERENCE_VERIFY_FAILED',
          { ...(businessError ? error.extra : {}), executed: false, transactionCommitted: false }
        );
      }
      if (!validateArguments(tool, args))
        return failure('物料建档参数不符合要求', 'VALIDATION_ERROR', { executed: false });
    }
    if (!PermissionUtils.hasAllPermissions(permissions, tool.permissions))
      return failure('当前账号没有该业务权限', 'FORBIDDEN');
    if (
      MUTATION_TOOLS.has(name) &&
      typeof req?.userPrompt === 'string' &&
      !isExplicitMutationRequest(req.userPrompt, name, req.history) &&
      !materialRequestPlanner.semanticMaterialMutationRequested(req, name, args)
    )
      return failure('当前提问未要求这项变更，未执行操作', 'MUTATION_INTENT_REQUIRED', {
        executed: false,
      });
    if (name === 'clone_material_and_bom') {
      const hint = verifiedCloneReferenceHint(req, args);
      if (hint && !context.cloneReferenceHint) context.cloneReferenceHint = hint;
    }
    if (!scopeAttached) await DataScopeService.attachRequestScope(context);
    try {
      if (req?.signal?.aborted) throw requestAbortError(req.signal.reason);
      const result = mapKeysToCamel(
        MUTATION_TOOLS.has(name)
          ? await mutationOperations.execute(name, args, context)
          : await tool.execute(args, context)
      );
      if (originalTool !== name) normalizedMutationResults.set(result, { tool: name, args });
      if (MUTATION_TOOLS.has(name)) {
        try {
          logger.info('AI 业务工具执行完成', {
            requestId: req?.requestId,
            tool: name,
            userId: user.id,
            success: result.success,
            executed: result.executed === true,
            operationId: result.operationId,
            code: result.code,
            materialCode: result.data?.newMaterial?.code,
            newSpecs: result.data?.newMaterial?.specs,
            sourceMaterialCode: result.data?.sourceMaterial?.code,
            bomId: result.data?.bomId,
            approvalStatus: result.data?.approvalStatus,
          });
        } catch {
          // A logging failure must not hide a committed receipt or invite a
          // second creation for a business operation that already succeeded.
        }
      }
      if (!MUTATION_TOOLS.has(name) && JSON.stringify(result).length > MAX_RESULT_CHARS)
        return failure('结果过多，请缩小查询条件', 'RESULT_TOO_LARGE');
      if (!MUTATION_TOOLS.has(name)) await auditReadTool(name, args, result, context);
      return result;
    } catch (error) {
      if (req?.signal?.aborted)
        throw requestAbortError(req.signal.reason, {
          ...(error.operationId ? { operationId: error.operationId } : {}),
          ...(error.transactionCommitted !== undefined
            ? { transactionCommitted: error.transactionCommitted }
            : {}),
        });
      const selectingCloneReference =
        name === 'clone_material_and_bom' &&
        error.code === 'AMBIGUOUS_MATERIAL' &&
        error.transactionCommitted === false &&
        !error.operationId &&
        error.extra?.referenceSelection?.type === 'voltage_variant_draft';
      const logFailure = selectingCloneReference
        ? logger.info.bind(logger)
        : logger.error.bind(logger);
      logFailure(selectingCloneReference ? 'AI物料克隆正在核对参考候选' : 'AI 业务工具执行失败', {
        tool: name,
        userId: user.id,
        code: error.code || 'QUERY_FAILED',
        reason: error.message,
        ...(name === 'clone_material_and_bom' ? { newSpecs: args.newSpecs } : {}),
        ...(req.requestId ? { requestId: req.requestId } : {}),
        ...(error.operationId ? { operationId: error.operationId } : {}),
      });
      const recovery = {
        operationId: error.operationId,
        transactionCommitted: error.transactionCommitted,
      };
      if ([400, 401, 403, 404, 409].includes(error.statusCode))
        return mapKeysToCamel(
          failure(error.message, error.code || 'VALIDATION_ERROR', {
            ...error.extra,
            ...recovery,
          })
        );
      if (error.code === 'ER_DUP_ENTRY')
        return failure('编码或版本已存在，请刷新后重试', 'CONFLICT', recovery);
      if (error.operationId && error.transactionCommitted === null) {
        return failure(
          '提交结果尚未确认，请使用“核对结果”恢复原操作',
          error.code || 'OPERATION_FAILED',
          recovery
        );
      }
      return failure('业务操作失败，请到业务页面检查数据或稍后重试', 'OPERATION_FAILED', recovery);
    }
  }

  static async run(input) {
    const activeReq = input.req || input.request;
    const controller = new AbortController();
    const progress = { results: [], calls: [] };
    const deadline = Date.now() + 100000;
    const ended = () => {
      if (!controller.signal.aborted)
        controller.abort(Object.assign(new Error('请求已结束'), { code: 'ABORT_ERR' }));
    };
    const responseClosed = () => {
      if (!activeReq?.res?.writableEnded) ended();
    };
    const externallyAborted = () => controller.abort(requestAbortError(input.signal.reason));
    const timer = setTimeout(
      () =>
        controller.abort(
          Object.assign(new Error('AI处理已达到时间上限'), {
            code: 'AI_DEADLINE_EXCEEDED',
            statusCode: 503,
          })
        ),
      100000
    );
    timer.unref?.();
    activeReq?.once?.('aborted', ended);
    activeReq?.res?.once?.('close', responseClosed);
    input.signal?.addEventListener('abort', externallyAborted, { once: true });
    if (activeReq?.aborted || activeReq?.res?.destroyed) ended();
    if (input.signal?.aborted) externallyAborted();
    try {
      const envelope = await untilAborted(
        this.runWithinDeadline({ ...input, deadline, signal: controller.signal, progress }),
        controller.signal
      );
      if (
        progress.materialPlanningRequest &&
        progress.results.every(
          (entry) => !MUTATION_TOOLS.has(entry.tool) && !entry.result?.operationId
        )
      ) {
        const pending = materialRequestPlanner.pendingMaterialRequest(
          progress.materialPlanningRequest
        );
        if (pending) envelope.pendingMaterialRequest = pending;
        else delete envelope.pendingMaterialRequest;
      }
      return envelope;
    } catch (error) {
      if (
        (error?.code === 'AI_DEADLINE_EXCEEDED' || error?.code === 'ABORT_ERR') &&
        (progress.results.length || progress.activeMutation)
      ) {
        const pendingCalls = progress.calls.slice(progress.results.length);
        const active = progress.activeMutation;
        const results = [
          ...progress.results,
          ...(active
            ? [
                {
                  tool: active.tool,
                  args: active.args,
                  result: failure('操作结果暂未返回，请核对原操作结果', error.code, {
                    executed: false,
                    operationId: active.operationId,
                    transactionCommitted: null,
                    targetRoute: active.targetRoute,
                    targetName: active.targetName,
                  }),
                },
              ]
            : []),
          ...pendingCalls.slice(active ? 1 : 0).map((call) => ({
            tool: call.function.name,
            args: null,
            result: failure(
              error.code === 'ABORT_ERR'
                ? '本项处理已取消，未执行后续操作'
                : '本项处理已超时，请重新查询',
              error.code,
              {
                executed: false,
              }
            ),
          })),
        ];
        return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
      }
      throw error;
    } finally {
      clearTimeout(timer);
      activeReq?.removeListener?.('aborted', ended);
      activeReq?.res?.removeListener?.('close', responseClosed);
      input.signal?.removeEventListener('abort', externallyAborted);
    }
  }

  static async runWithinDeadline(arg0) {
    return executionDeadline.runWithinDeadline.call(this, arg0);
  }
}

AIAgentService.TOOLS = TOOLS;
AIAgentService.PAGES = PAGES;
AIAgentService.validateArguments = validateArguments;
AIAgentService.renderBusinessResultFallback = renderBusinessResultFallback;

module.exports = AIAgentService;
