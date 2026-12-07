/**
 * 预算管理控制器
 *
 * @module controllers/business/finance/budgetController
 */

const budgetModel = require('../../../models/budget');
const BudgetControlService = require('../../../services/business/BudgetControlService');
const BudgetAnalysisService = require('../../../services/business/BudgetAnalysisService');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const db = require('../../../config/db');
const BusinessError = require('../../../utils/BusinessError');
const { AIAnalysisRequestContext } = require('../../../services/business/AIAnalysisRequestContext');
const {
  toBudgetApi,
  toBudgetDetailApi,
  fromBudgetApi,
  fromBudgetDetailApi,
} = require('../../../utils/finance/glFieldMap');

const { BUDGET_STATUS_CODE } = budgetModel;

function mapBudgetDetails(details, fallback) {
  if (details === undefined) return fallback;
  if (!Array.isArray(details)) {
    throw new BusinessError('预算明细必须为数组', null, 'VALIDATION_ERROR');
  }
  return details.map((detail, index) => {
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
      throw new BusinessError(`第${index + 1}行预算明细格式无效`, null, 'VALIDATION_ERROR');
    }
    return fromBudgetDetailApi(detail);
  });
}

function sendBudgetBusinessError(res, error, fallback) {
  if (res.destroyed || res.writableEnded) return;
  if (['AI_DEADLINE_EXCEEDED', 'ABORT_ERR'].includes(error.code)) {
    return ResponseHandler.error(
      res,
      error.message,
      error.errorCode || error.code,
      error.httpStatus || 504,
      error
    );
  }
  if (BusinessError.is(error)) {
    return ResponseHandler.error(
      res,
      error.message || fallback,
      BusinessError.codeOf(error, 'VALIDATION_ERROR'),
      BusinessError.statusCodeOf(error),
      error
    );
  }

  return ResponseHandler.error(res, fallback, 'SERVER_ERROR', 500, error);
}

async function runBudgetAI(req, res, operation) {
  const context = AIAnalysisRequestContext.forHttp(req, res);
  try {
    return await context.run(() => operation(context));
  } finally {
    context.dispose();
  }
}

function isBudgetNotFoundError(error) {
  return error?.code === 'BUDGET_NOT_FOUND' || /预算不存在/.test(String(error?.message || ''));
}

function sendBudgetLookupError(res, error, fallback) {
  if (isBudgetNotFoundError(error)) {
    return ResponseHandler.notFound(res, '预算不存在');
  }
  return ResponseHandler.error(res, fallback, 'SERVER_ERROR', 500, error);
}

const budgetController = {
  /**
   * 创建预算
   */
  createBudget: async (req, res) => {
    try {
      const { budget, details } = req.body;
      // HTTP camel → DB snake
      const mappedBudget = fromBudgetApi(budget || req.body || {});
      const mappedDetails = mapBudgetDetails(details, []);

      // 验证必填字段
      if (
        !mappedBudget.budget_name ||
        !mappedBudget.budget_year ||
        !mappedBudget.start_date ||
        !mappedBudget.end_date
      ) {
        return ResponseHandler.error(res, '缺少必填字段', 'VALIDATION_ERROR', 400);
      }

      // 生成预算编号
      const budgetNo = await BudgetControlService.generateBudgetNo(mappedBudget.budget_year);

      // 创建预算
      const budgetId = await budgetModel.createBudget(
        {
          ...mappedBudget,
          budget_no: budgetNo,
          created_by: getAuthenticatedUserId(req),
        },
        mappedDetails
      );

      return ResponseHandler.success(res, { id: budgetId, budgetNo }, '创建预算成功', 201);
    } catch (error) {
      logger.error('创建预算失败:', error);
      return sendBudgetBusinessError(res, error, '创建预算失败');
    }
  },

  /**
   * 获取预算列表
   */
  getBudgets: async (req, res) => {
    try {
      const { page = 1, pageSize = 20, ...filters } = req.query;

      const safePage = Math.max(parseInt(page, 10) || 1, 1);
      const safePageSize = Math.min(Math.max(parseInt(pageSize, 10) || 20, 1), 100);
      const offset = (safePage - 1) * safePageSize;
      const budgets = await budgetModel.getBudgets({
        ...filters,
        limit: safePageSize,
        offset,
      });

      const summary = await budgetModel.getBudgetsSummary(filters);
      const mapped = (budgets || []).map((b) => toBudgetApi(b));

      return ResponseHandler.paginated(
        res,
        mapped,
        summary.totalCount,
        safePage,
        safePageSize,
        '查询成功',
        { summary }
      );
    } catch (error) {
      logger.error('获取预算列表失败:', error);
      return ResponseHandler.error(res, '获取预算列表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取预算详情
   */
  getBudgetById: async (req, res) => {
    try {
      const { id } = req.params;

      const budget = await budgetModel.getBudgetById(id);

      if (!budget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }

      return ResponseHandler.success(res, toBudgetApi(budget));
    } catch (error) {
      logger.error('获取预算详情失败:', error);
      return ResponseHandler.error(res, '获取预算详情失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 更新预算（主表+明细同步更新）
   */
  updateBudget: async (req, res) => {
    try {
      const { id } = req.params;
      const { budget: budgetData, details } = req.body;
      // HTTP camel → snake；兼容直接传主表字段
      const mainData = fromBudgetApi(budgetData || req.body || {});

      // 检查预算是否存在
      const existingBudget = await budgetModel.getBudgetById(id);
      if (!existingBudget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }

      // 只有草稿状态允许修改；驳回会回到草稿状态
      if (!budgetModel.isBudgetStatus(existingBudget.status, BUDGET_STATUS_CODE.DRAFT)) {
        return ResponseHandler.error(res, '该状态的预算不允许修改', 'VALIDATION_ERROR', 400);
      }

      const mappedDetails = mapBudgetDetails(details, null);
      await budgetModel.updateBudget(id, mainData, mappedDetails);
      return ResponseHandler.success(res, null, '更新预算成功');
    } catch (error) {
      logger.error('更新预算失败:', error);
      return sendBudgetBusinessError(res, error, '更新预算失败');
    }
  },

  /**
   * 删除预算
   */
  deleteBudget: async (req, res) => {
    try {
      const { id } = req.params;

      // 检查预算是否存在
      const existingBudget = await budgetModel.getBudgetById(id);
      if (!existingBudget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }

      // 检查状态是否允许删除
      if (!budgetModel.isBudgetStatus(existingBudget.status, BUDGET_STATUS_CODE.DRAFT)) {
        return ResponseHandler.error(res, '只有草稿状态的预算才能删除', 'VALIDATION_ERROR', 400);
      }

      const success = await budgetModel.deleteBudget(id);

      if (success) {
        return ResponseHandler.success(res, null, '删除预算成功');
      } else {
        return ResponseHandler.error(res, '删除预算失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('删除预算失败:', error);
      return sendBudgetBusinessError(res, error, '删除预算失败');
    }
  },

  /**
   * 提交预算审批（只有草稿状态可提交）
   */
  submitBudget: async (req, res) => {
    try {
      const { id } = req.params;

      // 校验当前状态
      const budget = await budgetModel.getBudgetById(id);
      if (!budget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }
      if (!budgetModel.isBudgetStatus(budget.status, BUDGET_STATUS_CODE.DRAFT)) {
        return ResponseHandler.error(
          res,
          '只有草稿状态的预算才能提交审批',
          'VALIDATION_ERROR',
          400
        );
      }

      // 校验必须有明细
      if (!budget.details || budget.details.length === 0) {
        return ResponseHandler.error(res, '预算没有明细项，无法提交审批', 'VALIDATION_ERROR', 400);
      }

      const success = await budgetModel.updateBudgetStatus(
        id,
        BUDGET_STATUS_CODE.PENDING_APPROVAL,
        {
          approval_status: '审批中',
        }
      );

      if (success) {
        return ResponseHandler.success(res, null, '提交审批成功');
      } else {
        return ResponseHandler.error(res, '提交审批失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('提交预算审批失败:', error);
      return sendBudgetBusinessError(res, error, '提交预算审批失败');
    }
  },

  /**
   * 审批预算（只有待审批状态可审批）
   */
  approveBudget: async (req, res) => {
    try {
      const { id } = req.params;
      const { approved } = req.body || {};
      if (typeof approved !== 'boolean') {
        return ResponseHandler.error(res, '审批结果必须为布尔值', 'VALIDATION_ERROR', 400);
      }

      // 校验当前状态
      const budget = await budgetModel.getBudgetById(id);
      if (!budget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }
      if (!budgetModel.isBudgetStatus(budget.status, BUDGET_STATUS_CODE.PENDING_APPROVAL)) {
        return ResponseHandler.error(res, '只有待审批状态的预算才能审批', 'VALIDATION_ERROR', 400);
      }

      const approverId = getAuthenticatedUserId(req);
      if (
        approverId &&
        budget.created_by &&
        Number(approverId) === Number(budget.created_by) &&
        !Number(req.user?.is_super_admin)
      ) {
        return ResponseHandler.error(
          res,
          '职责分离限制：不能审批自己编制的预算方案',
          'SEPARATION_OF_DUTIES',
          403
        );
      }

      const status = approved ? BUDGET_STATUS_CODE.APPROVED : BUDGET_STATUS_CODE.DRAFT;
      const approvalStatus = approved ? '已通过' : '已驳回';

      const success = await budgetModel.updateBudgetStatus(id, status, {
        approval_status: approvalStatus,
        approved_by: approverId,
      });

      if (success) {
        return ResponseHandler.success(res, null, approved ? '审批通过' : '审批驳回');
      } else {
        return ResponseHandler.error(res, '审批失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('审批预算失败:', error);
      return sendBudgetBusinessError(res, error, '审批预算失败');
    }
  },

  /**
   * 启动预算执行
   */
  startBudgetExecution: async (req, res) => {
    try {
      const { id } = req.params;

      // 检查预算状态
      const budget = await budgetModel.getBudgetById(id);
      if (!budget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }

      if (!budgetModel.isBudgetStatus(budget.status, BUDGET_STATUS_CODE.APPROVED)) {
        return ResponseHandler.error(res, '只有已审批的预算才能启动执行', 'VALIDATION_ERROR', 400);
      }

      const success = await budgetModel.updateBudgetStatus(id, BUDGET_STATUS_CODE.EXECUTING);

      if (success) {
        return ResponseHandler.success(res, null, '启动预算执行成功');
      } else {
        return ResponseHandler.error(res, '启动预算执行失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('启动预算执行失败:', error);
      return sendBudgetBusinessError(res, error, '启动预算执行失败');
    }
  },

  /**
   * 关闭预算（只有执行中状态可关闭）
   */
  closeBudget: async (req, res) => {
    try {
      const { id } = req.params;

      // 校验当前状态
      const budget = await budgetModel.getBudgetById(id);
      if (!budget) {
        return ResponseHandler.error(res, '预算不存在', 'NOT_FOUND', 404);
      }
      if (!budgetModel.isBudgetStatus(budget.status, BUDGET_STATUS_CODE.EXECUTING)) {
        return ResponseHandler.error(res, '只有执行中的预算才能关闭', 'VALIDATION_ERROR', 400);
      }

      const success = await budgetModel.updateBudgetStatus(id, BUDGET_STATUS_CODE.CLOSED);

      if (success) {
        return ResponseHandler.success(res, null, '关闭预算成功');
      } else {
        return ResponseHandler.error(res, '关闭预算失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('关闭预算失败:', error);
      return sendBudgetBusinessError(res, error, '关闭预算失败');
    }
  },

  /**
   * 检查预算可用性
   */
  checkBudgetAvailability: async (req, res) => {
    try {
      const { accountId, departmentId, amount, date } = req.query;

      if (!accountId || !amount || !date) {
        return ResponseHandler.error(res, '缺少必填参数', 'VALIDATION_ERROR', 400);
      }

      const result = await BudgetControlService.checkBudgetAvailability(
        parseInt(accountId),
        departmentId ? parseInt(departmentId) : null,
        parseFloat(amount),
        date
      );

      return ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('检查预算可用性失败:', error);
      return ResponseHandler.error(res, '检查预算可用性失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取预算执行记录
   */
  getBudgetExecutions: async (req, res) => {
    try {
      const { id } = req.params;

      const executions = await budgetModel.getBudgetExecutions(id);
      const mapped = Array.isArray(executions)
        ? executions.map((e) => toBudgetDetailApi(e))
        : executions;

      return ResponseHandler.success(res, mapped);
    } catch (error) {
      logger.error('获取预算执行记录失败:', error);
      return ResponseHandler.error(res, '获取预算执行记录失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取预算执行率分析
   */
  getBudgetExecutionAnalysis: async (req, res) => {
    try {
      const { id } = req.params;

      const analysis = await BudgetAnalysisService.getBudgetExecutionAnalysis(parseInt(id));

      return ResponseHandler.success(res, analysis);
    } catch (error) {
      logger.error('获取预算执行率分析失败:', error);
      return sendBudgetLookupError(res, error, '获取预算执行率分析失败');
    }
  },

  /**
   * 获取预算差异分析
   */
  getBudgetVarianceAnalysis: async (req, res) => {
    try {
      const { id } = req.params;
      const { startDate, endDate } = req.query;

      if (!startDate || !endDate) {
        return ResponseHandler.error(res, '缺少日期参数', 'VALIDATION_ERROR', 400);
      }

      const analysis = await BudgetAnalysisService.getBudgetVarianceAnalysis(
        parseInt(id),
        startDate,
        endDate
      );

      return ResponseHandler.success(res, analysis);
    } catch (error) {
      logger.error('获取预算差异分析失败:', error);
      return sendBudgetLookupError(res, error, '获取预算差异分析失败');
    }
  },

  /**
   * 获取部门预算对比分析
   */
  getDepartmentBudgetComparison: async (req, res) => {
    try {
      const budgetYear = req.query.budgetYear || req.query.year;
      const parsedBudgetYear = parseInt(budgetYear, 10);

      if (
        !Number.isInteger(parsedBudgetYear) ||
        parsedBudgetYear < 1900 ||
        parsedBudgetYear > 2100
      ) {
        return ResponseHandler.error(res, '缺少预算年度参数', 'VALIDATION_ERROR', 400);
      }

      const comparison =
        await BudgetAnalysisService.getDepartmentBudgetComparison(parsedBudgetYear);

      return ResponseHandler.success(res, comparison);
    } catch (error) {
      logger.error('获取部门预算对比分析失败:', error);
      return ResponseHandler.error(res, '获取部门预算对比分析失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取预算预警列表
   */
  getBudgetWarnings: async (req, res) => {
    try {
      const filters = req.query;

      const warnings = await budgetModel.getBudgetWarnings(filters);

      return ResponseHandler.success(res, warnings);
    } catch (error) {
      logger.error('获取预算预警列表失败:', error);
      return ResponseHandler.error(res, '获取预算预警列表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 标记预警为已读
   */
  markWarningAsRead: async (req, res) => {
    try {
      const { id } = req.params;

      const success = await budgetModel.markWarningAsRead(id);

      if (success) {
        return ResponseHandler.success(res, null, '标记成功');
      } else {
        return ResponseHandler.error(res, '标记失败', 'SERVER_ERROR', 500);
      }
    } catch (error) {
      logger.error('标记预警为已读失败:', error);
      return ResponseHandler.error(res, '标记预警为已读失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取实时预算执行分析
   */
  getRealTimeBudgetAnalysis: async (req, res) => {
    try {
      const { id } = req.params;

      const analysis = await budgetModel.getBudgetAnalysis(parseInt(id));

      return ResponseHandler.success(res, analysis);
    } catch (error) {
      logger.error('获取实时预算分析失败:', error);
      return sendBudgetLookupError(res, error, '获取实时预算分析失败');
    }
  },

  // ==================== AI 预算分析 ====================

  /**
   * 获取AI预算编制建议
   */
  getAIRecommendation: async (req, res) => {
    try {
      const BudgetAIService = require('../../../services/business/BudgetAIService');
      const { year, departmentId } = req.query;

      const targetYear =
        year === undefined || year === '' ? new Date().getFullYear() + 1 : Number(year);
      const result = await runBudgetAI(req, res, (context) =>
        BudgetAIService.generateBudgetRecommendation(
          targetYear,
          departmentId ? Number(departmentId) : null,
          { permissions: req.userPermissions },
          context
        )
      );

      return ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('获取AI预算建议失败:', error);
      return sendBudgetBusinessError(res, error, '获取AI预算建议失败');
    }
  },

  /**
   * 获取AI异常检测
   */
  getAIAnomalies: async (req, res) => {
    try {
      const BudgetAIService = require('../../../services/business/BudgetAIService');
      const { id } = req.params;

      const result = await runBudgetAI(req, res, (context) =>
        BudgetAIService.detectAnomalies(
          Number(id),
          {
            permissions: req.userPermissions,
          },
          context
        )
      );

      return ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('获取AI异常检测失败:', error);
      return sendBudgetBusinessError(res, error, '获取AI异常检测失败');
    }
  },

  /**
   * 获取AI预算优化建议
   */
  getAIOptimization: async (req, res) => {
    try {
      const BudgetAIService = require('../../../services/business/BudgetAIService');
      const { id } = req.params;

      const result = await runBudgetAI(req, res, (context) =>
        BudgetAIService.optimizeBudgetAllocation(
          Number(id),
          {
            permissions: req.userPermissions,
          },
          context
        )
      );

      return ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('获取AI预算优化建议失败:', error);
      return sendBudgetBusinessError(res, error, '获取AI预算优化建议失败');
    }
  },

  /**
   * 获取AI年度对比分析
   */
  getAIYearComparison: async (req, res) => {
    try {
      const BudgetAIService = require('../../../services/business/BudgetAIService');
      const { year1, year2 } = req.query;

      if (!year1 || !year2) {
        return ResponseHandler.error(res, '缺少年度参数(year1, year2)', 'VALIDATION_ERROR', 400);
      }

      const result = await runBudgetAI(req, res, (context) =>
        BudgetAIService.compareYearlyBudgets(
          Number(year1),
          Number(year2),
          {
            permissions: req.userPermissions,
          },
          context
        )
      );

      return ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('获取AI年度对比分析失败:', error);
      return sendBudgetBusinessError(res, error, '获取AI年度对比分析失败');
    }
  },

  /**
   * 获取AI综合报告
   */
  getAIComprehensiveReport: async (req, res) => {
    try {
      const BudgetAIService = require('../../../services/business/BudgetAIService');
      const { id } = req.params;

      const result = await runBudgetAI(req, res, (context) =>
        BudgetAIService.generateComprehensiveReport(
          Number(id),
          {
            permissions: req.userPermissions,
          },
          context
        )
      );

      return ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('获取AI综合报告失败:', error);
      return sendBudgetBusinessError(res, error, '获取AI综合报告失败');
    }
  },

  /**
   * 获取AI Token用量统计
   */
  getAIUsageStats: async (req, res) => {
    try {
      const BudgetAIService = require('../../../services/business/BudgetAIService');
      const stats = BudgetAIService.getUsageStats();
      return ResponseHandler.success(res, stats);
    } catch (error) {
      logger.error('获取AI用量统计失败:', error);
      return ResponseHandler.error(res, '获取AI用量统计失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 从AI建议一键创建预算
   */
  createBudgetFromAI: async (req, res) => {
    try {
      const { budget_name, budget_year, recommendations } = mapKeysToSnake(req.body || {});

      if (!budget_year || !Array.isArray(recommendations) || recommendations.length === 0) {
        return ResponseHandler.error(res, '缺少年度或建议数据', 'VALIDATION_ERROR', 400);
      }
      for (const [index, recommendation] of recommendations.entries()) {
        if (
          !recommendation ||
          typeof recommendation !== 'object' ||
          Array.isArray(recommendation) ||
          typeof recommendation.account_code !== 'string' ||
          !recommendation.account_code.trim()
        ) {
          throw new BusinessError(
            `第${index + 1}条预算建议未选择有效会计科目`,
            null,
            'VALIDATION_ERROR'
          );
        }
      }

      // 查找科目代码对应的account_id
      const codes = [...new Set(recommendations.map((r) => r.account_code))];
      const placeholders = codes.map(() => '?').join(',');
      const [accounts] = await db.pool.execute(
        `SELECT id, account_code FROM gl_accounts WHERE account_code IN (${placeholders})`,
        codes
      );
      const codeToId = new Map(accounts.map((account) => [account.account_code, account.id]));
      const details = recommendations.map((recommendation, index) => {
        const accountId = codeToId.get(recommendation.account_code);
        if (!accountId) {
          throw new BusinessError(
            `第${index + 1}条预算建议会计科目不存在，请刷新后重新选择`,
            null,
            'VALIDATION_ERROR'
          );
        }
        return {
          account_id: accountId,
          budget_amount: recommendation.recommended_budget,
          warning_threshold: 80,
          description: `${recommendation.account_name || recommendation.account_code} - AI建议 (置信度:${recommendation.confidence || '中'})`,
        };
      });

      // 构建预算数据
      const budgetData = {
        budget_name: budget_name || `${budget_year}年AI智能预算`,
        budget_year,
        budget_type: '年度预算',
        department_id: null,
        start_date: `${budget_year}-01-01`,
        end_date: `${budget_year}-12-31`,
        total_amount: 0,
        status: '草稿',
        description: `由AI智能分析自动生成 (${new Date().toLocaleDateString('zh-CN')})`,
        created_by: getAuthenticatedUserId(req),
      };

      // 生成预算编号并创建
      const budgetNo = await BudgetControlService.generateBudgetNo(budget_year);
      budgetData.budget_no = budgetNo;

      const budgetId = await budgetModel.createBudget(budgetData, details);

      logger.info(`AI预算创建成功: 预算#${budgetId} ${budgetNo}，${details.length}个明细`);
      return ResponseHandler.success(
        res,
        { id: budgetId, budget_no: budgetNo },
        'AI预算创建成功',
        201
      );
    } catch (error) {
      logger.error('AI预算创建失败:', error);
      return sendBudgetBusinessError(res, error, 'AI预算创建失败');
    }
  },
};

module.exports = budgetController;
