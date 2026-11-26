/**
 * 物料齐套 + 扫码防错控制器
 */
const MaterialReadinessService = require('../../services/business/MaterialReadinessService');
const AssemblyVerificationService = require('../../services/business/AssemblyVerificationService');
const { ResponseHandler } = require('../../utils/responseHandler');
const { logger } = require('../../utils/logger');
const { pool } = require('../../config/db');
const ScopeGuard = require('../../authorization/ScopeGuard');
const BusinessError = require('../../utils/BusinessError');
const DBManager = require('../../utils/dbManager');
const { getAuthenticatedUserId } = require('../../utils/authContext');

module.exports = {
  // ===== 物料齐套 =====
  async checkReadiness(req, res) {
    try {
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          pool,
          req,
          'production_task',
          req.params.taskId,
          '无权查看该生产任务的齐套情况',
          { accessMode: 'read' }
        ))
      )
        return;
      const result = await MaterialReadinessService.checkByTask(req.params.taskId);
      ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('物料齐套检查失败:', error);
      BusinessError.handleError(res, error, error.message || '检查失败', ResponseHandler);
    }
  },

  async checkReadinessBatch(req, res) {
    try {
      const { taskIds } = req.body;
      if (!Array.isArray(taskIds))
        return ResponseHandler.error(res, 'taskIds 必须为数组', 'VALIDATION_ERROR', 400);
      // An explicit empty read filter asks for no records. Keep the shared batch
      // authorization guard strict for mutations and non-empty object sets.
      if (taskIds.length === 0) return ResponseHandler.success(res, []);
      // Validate the complete batch before exposing BOM or stock requirements.
      if (
        !(await ScopeGuard.denyUnlessAllAccess(
          res,
          pool,
          req,
          'production_task',
          taskIds,
          '批量请求包含无权访问的生产任务',
          { accessMode: 'read' }
        ))
      )
        return;
      const results = await MaterialReadinessService.checkBatch(taskIds);
      ResponseHandler.success(res, results);
    } catch (error) {
      logger.error('批量齐套检查失败:', error);
      BusinessError.handleError(res, error, '批量检查失败', ResponseHandler);
    }
  },

  // ===== 扫码防错 =====
  async scanVerify(req, res) {
    try {
      const result = await DBManager.executeTransaction(async (connection) => {
        await ScopeGuard.ensureAccess(
          connection,
          req,
          'production_task',
          req.body?.taskId,
          '无权操作该生产任务',
          { lock: true }
        );
        return AssemblyVerificationService.verify(
          req.body,
          getAuthenticatedUserId(req),
          connection
        );
      });
      ResponseHandler.success(res, result);
    } catch (error) {
      logger.error('扫码验证失败:', error);
      BusinessError.handleError(res, error, '扫码验证失败', ResponseHandler);
    }
  },

  async getVerificationLogs(req, res) {
    try {
      if (
        req.query.taskId !== undefined &&
        !(await ScopeGuard.denyUnlessAccess(
          res,
          pool,
          req,
          'production_task',
          req.query.taskId,
          '无权查看该生产任务的验证日志',
          { accessMode: 'read' }
        ))
      )
        return;
      const scope = await ScopeGuard.applyListScope(req, 'production_task', {
        tableAlias: 'pt',
        ownerAlias: 'verification_task_owner_scope',
        accessMode: 'read',
      });
      const result = await AssemblyVerificationService.getLogs(req.query, scope);
      ResponseHandler.paginated(res, result.list, result.total, result.page, result.pageSize);
    } catch (error) {
      logger.error('获取验证日志失败:', error);
      ResponseHandler.error(res, '获取日志失败');
    }
  },
};
