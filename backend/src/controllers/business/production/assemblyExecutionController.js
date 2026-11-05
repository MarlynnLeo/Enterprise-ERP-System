/**
 * assemblyExecutionController.js
 * @description 装配执行控制器
 */
const AssemblyExecutionService = require('../../../services/business/AssemblyExecutionService');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const BusinessError = require('../../../utils/BusinessError');
const { pool } = require('../../../config/db');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { getAuthenticatedUserId } = require('../../../utils/authContext');

const mutationOptions = (req) => ({
  operatorId: getAuthenticatedUserId(req),
  assertTaskAccess: (connection, taskId) =>
    ScopeGuard.ensureAccess(connection, req, 'production_task', taskId, '无权操作该生产任务', {
      lock: true,
    }),
});

module.exports = {
  /** 为任务生成装配工序 */
  async generateSteps(req, res) {
    try {
      const data = await AssemblyExecutionService.generateSteps(
        req.params.taskId,
        mutationOptions(req)
      );
      ResponseHandler.success(res, data, '装配工序生成成功');
    } catch (error) {
      logger.error('生成装配工序失败:', error);
      BusinessError.handleError(res, error, '生成装配工序失败', ResponseHandler);
    }
  },

  /** 获取任务的装配步骤 */
  async getTaskSteps(req, res) {
    try {
      await ScopeGuard.ensureAccess(
        pool,
        req,
        'production_task',
        req.params.taskId,
        '无权查看该生产任务',
        { accessMode: 'read' }
      );
      const data = await AssemblyExecutionService.getTaskSteps(req.params.taskId);
      ResponseHandler.success(res, data);
    } catch (error) {
      logger.error('获取装配步骤失败:', error);
      BusinessError.handleError(res, error, '获取装配步骤失败', ResponseHandler);
    }
  },

  /** 开始工序 */
  async startStep(req, res) {
    try {
      const { stationId } = req.body;
      const data = await AssemblyExecutionService.startStep(
        req.params.stepId,
        getAuthenticatedUserId(req),
        stationId,
        mutationOptions(req)
      );
      ResponseHandler.success(res, data, '工序已开始');
    } catch (error) {
      logger.error('开始工序失败:', error);
      BusinessError.handleError(res, error, '开始工序失败', ResponseHandler);
    }
  },

  /** 完成工序 */
  async completeStep(req, res) {
    try {
      const data = await AssemblyExecutionService.completeStep(
        req.params.stepId,
        req.body,
        mutationOptions(req)
      );
      ResponseHandler.success(res, data, '工序已完成');
    } catch (error) {
      logger.error('完成工序失败:', error);
      BusinessError.handleError(res, error, '完成工序失败', ResponseHandler);
    }
  },

  /** 跳过工序 */
  async skipStep(req, res) {
    try {
      const data = await AssemblyExecutionService.skipStep(
        req.params.stepId,
        req.body.reason,
        mutationOptions(req)
      );
      ResponseHandler.success(res, data, '工序已跳过');
    } catch (error) {
      logger.error('跳过工序失败:', error);
      BusinessError.handleError(res, error, '跳过工序失败', ResponseHandler);
    }
  },

  /** 获取步骤详情 */
  async getStepDetail(req, res) {
    try {
      const data = await AssemblyExecutionService.getStepDetail(req.params.stepId);
      if (!data) return ResponseHandler.error(res, '步骤不存在', 'NOT_FOUND', 404);
      await ScopeGuard.ensureAccess(
        pool,
        req,
        'production_task',
        data.task_id,
        '无权查看该生产任务',
        {
          accessMode: 'read',
        }
      );
      ResponseHandler.success(res, data);
    } catch (error) {
      logger.error('获取步骤详情失败:', error);
      BusinessError.handleError(res, error, '获取步骤详情失败', ResponseHandler);
    }
  },

  /** 获取装配看板 */
  async getBoard(req, res) {
    try {
      const scope = await ScopeGuard.applyListScope(req, 'production_task', {
        tableAlias: 't',
        ownerAlias: 'assembly_board_task_owner_scope',
        accessMode: 'read',
      });
      const data = await AssemblyExecutionService.getBoardData(scope);
      ResponseHandler.success(res, data);
    } catch (error) {
      logger.error('获取装配看板失败:', error);
      BusinessError.handleError(res, error, '获取装配看板失败', ResponseHandler);
    }
  },
};
