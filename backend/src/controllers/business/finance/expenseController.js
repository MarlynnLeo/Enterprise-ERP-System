/**
 * expenseController.js
 * @description 费用管理控制器
 * @date 2026-01-17
 * @version 1.0.0
 */

const expenseModel = require('../../../models/expense');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const db = require('../../../config/db');
const { safeParseId } = require('../../../utils/safeParseId');
const { parsePagination } = require('../../../utils/safePagination');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const BusinessError = require('../../../utils/BusinessError');

const expenseController = {
  // ==================== 初始化 ====================

  /**
   * 初始化费用管理表
   */
  async initExpenseTables(req, res) {
    try {
      const result = await expenseModel.initTables();
      ResponseHandler.success(res, result, '费用管理表初始化成功');
    } catch (error) {
      logger.error('初始化费用管理表失败:', error);
      ResponseHandler.error(res, '初始化费用管理表失败', 'SERVER_ERROR', 500, error);
    }
  },

  // ==================== 费用类型管理 ====================

  /**
   * 获取费用类型列表
   */
  async getExpenseCategories(req, res) {
    try {
      const { status, parentId, tree } = req.query;

      if (tree === 'true') {
        const data = await expenseModel.getExpenseCategoryTree(
          req.query.includeInactive === 'true'
        );
        return ResponseHandler.success(res, data, '获取费用类型树成功');
      }

      const filters = {};
      if (status !== undefined) filters.status = parseInt(status);
      if (parentId !== undefined) filters.parentId = parentId;

      const data = await expenseModel.getExpenseCategories(filters);
      ResponseHandler.success(res, data, '获取费用类型列表成功');
    } catch (error) {
      logger.error('获取费用类型列表失败:', error);
      ResponseHandler.error(res, '获取费用类型列表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建费用类型
   */
  async createExpenseCategory(req, res) {
    try {
      // HTTP camel → snake
      const body = mapKeysToSnake(req.body || {});
      const { code, name, parent_id, description, status, sort_order, gl_account_code } = body;

      if (!code || !name) {
        return ResponseHandler.error(res, '编码和名称为必填项', 'VALIDATION_ERROR', 400);
      }

      const result = await expenseModel.createExpenseCategory({
        code,
        name,
        parent_id,
        description,
        status,
        sort_order,
        gl_account_code,
      });

      ResponseHandler.success(res, result, '费用类型创建成功');
    } catch (error) {
      logger.error('创建费用类型失败:', error);
      if (error.code === 'VALIDATION_ERROR')
        return ResponseHandler.error(res, error.message, error.code, 400);
      if (error.code === 'ER_DUP_ENTRY') {
        return ResponseHandler.error(res, '类型编码已存在', 'VALIDATION_ERROR', 400);
      }
      ResponseHandler.error(res, '创建费用类型失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 更新费用类型
   */
  async updateExpenseCategory(req, res) {
    try {
      const { id } = req.params;
      const result = await expenseModel.updateExpenseCategory(id, mapKeysToSnake(req.body || {}));
      ResponseHandler.success(res, result, '费用类型更新成功');
    } catch (error) {
      logger.error('更新费用类型失败:', error);
      if (error.code === 'VALIDATION_ERROR')
        return ResponseHandler.error(res, error.message, error.code, 400);
      ResponseHandler.error(res, '更新费用类型失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 删除费用类型
   */
  async deleteExpenseCategory(req, res) {
    try {
      const { id } = req.params;
      const result = await expenseModel.deleteExpenseCategory(id);
      ResponseHandler.success(res, result, '费用类型删除成功');
    } catch (error) {
      logger.error('删除费用类型失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  // ==================== 费用记录管理 ====================

  /**
   * 生成费用编号
   */
  async generateExpenseNumber(req, res) {
    try {
      const number = await expenseModel.generateExpenseNumber();
      ResponseHandler.success(res, { expense_number: number }, '生成费用编号成功');
    } catch (error) {
      logger.error('生成费用编号失败:', error);
      ResponseHandler.error(res, '生成费用编号失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取费用列表
   */
  async getExpenses(req, res) {
    try {
      // HTTP query camel → snake filters
      const q = mapKeysToSnake(req.query || {});
      const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
        defaultPageSize: 20,
        maxPageSize: 100,
      });

      const filters = {};
      if (q.category_id || req.query.categoryId) {
        filters.category_id = parseInt(q.category_id || req.query.categoryId, 10);
      }
      if (q.status || req.query.status) filters.status = q.status || req.query.status;
      if (req.query.startDate) filters.startDate = req.query.startDate;
      if (req.query.endDate) filters.endDate = req.query.endDate;
      const keyword = req.query.keyword ?? req.query.search;
      if (typeof keyword === 'string' && keyword.trim()) filters.keyword = keyword.trim();
      // 忽略查询串 created_by；创建人是审计字段，不是查询授权条件。
      filters.scopeClause = await ScopeGuard.applyListScope(req, 'expense', {
        tableAlias: 'e',
        ownerAlias: 'expense_owner_scope',
      });

      const result = await expenseModel.getExpenses(filters, pagination.page, pagination.pageSize);
      // 列表结构可能含 data/items/pagination — 整体转 camel
      ResponseHandler.success(res, result, '获取费用列表成功');
    } catch (error) {
      logger.error('获取费用列表失败:', error);
      ResponseHandler.error(res, '获取费用列表失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 获取费用详情
   */
  async getExpenseById(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权访问该费用记录'))
      ) {
        return;
      }
      const data = await expenseModel.getExpenseById(id);

      if (!data) {
        return ResponseHandler.error(res, '费用记录不存在', 'NOT_FOUND', 404);
      }

      // 确保金额字段是数字类型
      if (data.amount !== undefined) {
        data.amount = parseFloat(data.amount);
      }

      ResponseHandler.success(res, data, '获取费用详情成功');
    } catch (error) {
      logger.error('获取费用详情失败:', error);
      ResponseHandler.error(res, '获取费用详情失败', 'SERVER_ERROR', 500, error);
    }
  },

  /**
   * 创建费用记录
   */
  async createExpense(req, res) {
    try {
      // HTTP camel → snake
      const body = mapKeysToSnake(req.body || {});
      const { category_id, title, amount, expense_date } = body;
      const parsedAmount = Number.parseFloat(amount);

      if (!category_id || !title || amount === undefined || amount === null || !expense_date) {
        return ResponseHandler.error(
          res,
          '费用类型、标题、金额和日期为必填项',
          'VALIDATION_ERROR',
          400
        );
      }
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        return ResponseHandler.error(res, '费用金额必须大于0', 'VALIDATION_ERROR', 400);
      }

      const data = {
        ...body,
        ...ScopeGuard.stampOwner(req, 'expense'),
      };

      const result = await expenseModel.createExpense(data);
      ResponseHandler.success(res, result, '费用创建成功');
    } catch (error) {
      logger.error('创建费用记录失败:', error);
      ResponseHandler.error(
        res,
        error.message || '创建费用记录失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  },

  /**
   * 更新费用记录
   */
  async updateExpense(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权修改该费用记录'))
      ) {
        return;
      }
      const result = await expenseModel.updateExpense(id, mapKeysToSnake(req.body || {}));
      ResponseHandler.success(res, result, '费用更新成功');
    } catch (error) {
      logger.error('更新费用记录失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  /**
   * 提交审批
   * 同时发起钉钉审批流程
   */
  async submitExpense(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权提交该费用记录'))
      ) {
        return;
      }
      const userId = getAuthenticatedUserId(req);
      const submitBody = { ...mapKeysToSnake(req.body || {}), ...(req.body || {}) };
      const useDingtalk = submitBody.useDingtalk ?? submitBody.use_dingtalk ?? true;
      const dingtalkUserId = submitBody.dingtalkUserId ?? submitBody.dingtalk_user_id;
      const deptId = submitBody.deptId ?? submitBody.dept_id;

      // 1. 获取费用详情
      const expense = await expenseModel.getExpenseById(id);
      if (!expense) {
        return ResponseHandler.error(res, '费用记录不存在', 'NOT_FOUND', 404);
      }

      // 2. 提交到本地审批
      const result = await expenseModel.submitExpense(id, userId);

      // 3. 如果启用钉钉审批，发起钉钉流程
      let dingtalkResult = null;
      if (useDingtalk) {
        try {
          const dingtalkService = require('../../../services/integrations/dingtalkService');
          const dingtalkConfig = require('../../../config/dingtalkConfig');

          // 准备表单数据
          const formData = {
            expense_number: expense.expense_number,
            title: expense.title,
            amount: expense.amount,
            category_name: expense.category_name || '',
            expense_date: expense.expense_date,
            remark: expense.description || '',
          };

          // 发起钉钉审批
          const approvalResult = await dingtalkService.createApprovalInstance({
            originatorUserId: dingtalkUserId || dingtalkConfig.defaultApprover.userId,
            deptId: deptId || dingtalkConfig.defaultApprover.deptId,
            formData,
          });

          if (approvalResult.success) {
            // 保存钉钉实例ID
            await expenseModel.saveDingtalkInstanceId(id, approvalResult.instanceId);
            dingtalkResult = {
              success: true,
              instanceId: approvalResult.instanceId,
              message: '已发起钉钉审批',
            };
            logger.info(`[Expense] 费用 ${id} 已提交钉钉审批: ${approvalResult.instanceId}`);
          }
        } catch (dingtalkError) {
          logger.error('[Expense] 发起钉钉审批失败:', dingtalkError.message);
          const DLQService = require('../../../services/business/DLQService');
          await DLQService.recordSideEffectFailure(
            'DingTalk:expenseApproval',
            { expenseId: id },
            dingtalkError
          );
          dingtalkResult = {
            success: false,
            message: `钉钉审批发起失败: ${dingtalkError.message}`,
          };
        }
      }

      ResponseHandler.success(res, { ...result, dingtalk: dingtalkResult }, '已提交审批');
    } catch (error) {
      logger.error('提交审批失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  /**
   * 审批费用
   */
  async approveExpense(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权审批该费用记录'))
      ) {
        return;
      }
      const { action, remark } = req.body; // action: 'approve' | 'reject'
      const userId = getAuthenticatedUserId(req);

      if (!['approve', 'reject'].includes(action)) {
        return ResponseHandler.error(res, '无效的审批操作', 'VALIDATION_ERROR', 400);
      }

      const result = await expenseModel.approveExpense(id, userId, action, remark || '');
      const message = action === 'approve' ? '审批通过' : '已驳回';
      ResponseHandler.success(res, result, message);
    } catch (error) {
      logger.error('审批费用失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  /**
   * 付款处理
   */
  async payExpense(req, res) {
    try {
      const id = safeParseId(req.params.id, '费用ID');
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权付款该费用记录'))
      ) {
        return;
      }
      // HTTP camel → snake
      const body = mapKeysToSnake(req.body || {});
      const payment_date = body.payment_date;
      const cost_center_id = body.cost_center_id;

      if (
        body.bank_account_id === undefined ||
        body.bank_account_id === null ||
        body.bank_account_id === ''
      ) {
        return ResponseHandler.error(res, '请选择付款账户', 'VALIDATION_ERROR', 400);
      }
      const bank_account_id = safeParseId(body.bank_account_id, '付款账户ID');
      if (!payment_date) {
        return ResponseHandler.error(res, '请选择付款日期', 'VALIDATION_ERROR', 400);
      }

      // 注意：GL 会计分录已在 expense model 的 payExpense 方法中自动生成（含事务保护），
      // 此处不再重复生成，避免双重记账
      const result = await expenseModel.payExpense(id, {
        bank_account_id,
        payment_date,
        cost_center_id,
        ...ScopeGuard.stampOwner(req, 'expense'),
      });
      ResponseHandler.success(res, result, '付款成功，已自动生成会计凭证');
    } catch (error) {
      logger.error('付款处理失败:', error);
      return BusinessError.handleError(res, error, '付款处理失败', ResponseHandler);
    }
  },

  /**
   * 删除费用记录
   */
  async deleteExpense(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权删除该费用记录'))
      ) {
        return;
      }
      const result = await expenseModel.deleteExpense(id);
      ResponseHandler.success(res, result, '费用删除成功');
    } catch (error) {
      logger.error('删除费用记录失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  /**
   * 作废已付款费用
   */
  async voidExpensePayment(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权作废该费用记录'))
      ) {
        return;
      }
      const body = mapKeysToSnake(req.body || {});
      const result = await expenseModel.voidExpensePayment(id, {
        voided_by: getAuthenticatedUserId(req),
        void_reason: body.void_reason,
      });
      ResponseHandler.success(res, result, '费用付款已作废，银行与凭证已冲销');
    } catch (error) {
      logger.error('作废费用付款失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  /**
   * 取消费用
   */
  async cancelExpense(req, res) {
    try {
      const id = safeParseId(req.params.id);
      if (!id) {
        return ResponseHandler.error(res, '无效的费用ID', 'VALIDATION_ERROR', 400);
      }
      if (
        !(await ScopeGuard.denyUnlessAccess(res, db.pool, req, 'expense', id, '无权取消该费用记录'))
      ) {
        return;
      }
      const result = await expenseModel.cancelExpense(id);
      ResponseHandler.success(res, result, '费用已取消');
    } catch (error) {
      logger.error('取消费用失败:', error);
      ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }
  },

  /**
   * 获取费用统计
   */
  async getExpenseStats(req, res) {
    try {
      const { startDate, endDate } = req.query;
      const filters = {};
      if (startDate) filters.startDate = startDate;
      if (endDate) filters.endDate = endDate;
      filters.scopeClause = await ScopeGuard.applyListScope(req, 'expense', { tableAlias: 'e' });

      const data = await expenseModel.getExpenseStats(filters);
      ResponseHandler.success(res, data, '获取费用统计成功');
    } catch (error) {
      logger.error('获取费用统计失败:', error);
      ResponseHandler.error(res, '获取费用统计失败', 'SERVER_ERROR', 500, error);
    }
  },
};

module.exports = expenseController;
