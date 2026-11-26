/**
 * AuditService.js
 * @description 操作审计日志服务
 * @date 2026-01-12
 * @version 1.0.0
 */

const { getConnection } = require('../config/db');
const { logger } = require('../utils/logger');
const { parsePagination, appendPaginationSQL } = require('../utils/safePagination');
const { serializeAuditPayload } = require('../utils/auditSanitizer');
const { writeAuditFailure } = require('./system/AuditLogService');

/**
 * 审计操作类型枚举
 */
const AuditAction = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  VIEW: 'view',
  EXPORT: 'export',
  IMPORT: 'import',
  APPROVE: 'approve',
  REJECT: 'reject',
  SUBMIT: 'submit',
  CANCEL: 'cancel',
  PRINT: 'print',
  LOGIN: 'login',
  LOGOUT: 'logout',
  /** 角色菜单/权限图变更 */
  PERMISSION_ASSIGN: 'permission_assign',
  /** 用户角色分配变更 */
  ROLE_ASSIGN: 'role_assign',
};

/**
 * 审计模块枚举
 */
const AuditModule = {
  PRICING: 'pricing',
  SALES_ORDER: 'sales_order',
  PURCHASE_ORDER: 'purchase_order',
  INVENTORY: 'inventory',
  PRODUCTION: 'production',
  MATERIAL: 'material',
  BOM: 'bom',
  CUSTOMER: 'customer',
  SUPPLIER: 'supplier',
  FINANCE: 'finance',
  USER: 'user',
  SYSTEM: 'system',
};

class AuditService {
  /**
   * 记录审计日志
   * @param {Object} params - 审计参数
   * @param {number} params.userId - 用户ID
   * @param {string} params.username - 用户名
   * @param {string} params.module - 模块名称
   * @param {string} params.action - 操作类型
   * @param {string} params.entityType - 实体类型
   * @param {string} params.entityId - 实体ID
   * @param {Object} params.oldValue - 旧值
   * @param {Object} params.newValue - 新值
   * @param {string} params.ipAddress - IP地址
   * @param {string} params.userAgent - User Agent
   */
  static async log(params, transactionConnection = null) {
    let connection;
    try {
      const {
        userId,
        username,
        module,
        action,
        entityType,
        entityId,
        oldValue,
        newValue,
        ipAddress,
        userAgent,
        requestId,
        method,
        path,
      } = params;

      connection = transactionConnection || (await getConnection());
      await connection.query(
        `INSERT INTO audit_logs
                 (user_id, username, module, action, entity_type, entity_id, old_value, new_value, ip_address, user_agent, request_id, method, path)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId || null,
          username || null,
          module,
          action,
          entityType || null,
          entityId || null,
          serializeAuditPayload(oldValue),
          serializeAuditPayload(newValue),
          ipAddress || null,
          userAgent || null,
          requestId ? String(requestId).slice(0, 50) : null,
          method || null,
          path ? String(path).split('?')[0].slice(0, 255) : null,
        ]
      );

      logger.debug(`审计日志: ${module}/${action} - ${entityType}:${entityId}`);
    } catch (error) {
      logger.error('记录审计日志失败:', error);
      const fallbackWritten = await writeAuditFailure(
        {
          request_id: params.requestId,
          operator_id: params.userId,
          operator_name: params.username,
          module: params.module,
          action: params.action,
          entity_type: params.entityType,
          entity_id: params.entityId,
          old_payload: params.oldValue,
          new_payload: params.newValue,
          ip_address: params.ipAddress,
          user_agent: params.userAgent,
          method: params.method,
          path: params.path,
          transactional: !!transactionConnection,
        },
        error
      );
      if (transactionConnection || !fallbackWritten) throw error;
    } finally {
      if (connection && !transactionConnection) connection.release();
    }
  }

  /**
   * 从请求对象创建审计日志
   * @param {Object} req - Express 请求对象
   * @param {string} module - 模块名称
   * @param {string} action - 操作类型
   * @param {string} entityType - 实体类型
   * @param {string} entityId - 实体ID
   * @param {Object} oldValue - 旧值
   * @param {Object} newValue - 新值
   */
  static async logFromRequest(
    req,
    module,
    action,
    entityType,
    entityId,
    oldValue = null,
    newValue = null
  ) {
    const userId = req.user?.id;
    const username = req.user?.username || req.user?.real_name;
    const ipAddress = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress;
    const userAgent = req.headers?.['user-agent'];

    await this.log({
      userId,
      username,
      module,
      action,
      entityType,
      entityId,
      oldValue,
      newValue,
      ipAddress,
      userAgent,
      requestId: req.traceId || req.requestId || req.id || req.headers?.['x-request-id'] || null,
      method: req.method,
      path: req.originalUrl || req.url,
    });
  }

  /**
   * 查询审计日志
   * @param {Object} filters - 查询条件
   */
  static async query(filters = {}) {
    let connection;
    try {
      const {
        module,
        activityCategory,
        action,
        entityType,
        entityId,
        userId,
        startDate,
        endDate,
        excludeActions,
        excludePaths,
        page = 1,
        pageSize = 20,
      } = filters;

      let whereClause = '1=1';
      const params = [];

      if (activityCategory) {
        const loginCond =
          "(UPPER(COALESCE(action, '')) IN ('LOGIN', 'LOGOUT', 'AUTH_LOGIN', 'AUTH_LOGOUT') OR LOWER(COALESCE(path, '')) LIKE '%/auth/login%' OR LOWER(COALESCE(path, '')) LIKE '%/auth/logout%')";
        const profileCond =
          "(LOWER(COALESCE(module, '')) IN ('user', 'profile', 'users') OR LOWER(COALESCE(path, '')) LIKE '%/profile%' OR LOWER(COALESCE(path, '')) LIKE '%/users%')";
        const taskCond =
          "(LOWER(COALESCE(module, '')) IN ('task', 'todo', 'todos', 'tasks') OR LOWER(COALESCE(path, '')) LIKE '%/todo%' OR LOWER(COALESCE(path, '')) LIKE '%/task%')";
        if (activityCategory === 'login') {
          whereClause += ` AND ${loginCond}`;
        } else if (activityCategory === 'profile') {
          whereClause += ` AND NOT ${loginCond} AND ${profileCond}`;
        } else if (activityCategory === 'task') {
          whereClause += ` AND NOT ${loginCond} AND NOT ${profileCond} AND ${taskCond}`;
        } else if (activityCategory === 'system') {
          whereClause += ` AND NOT ${loginCond} AND NOT ${profileCond} AND NOT ${taskCond}`;
        } else {
          whereClause += ' AND module = ?';
          params.push(activityCategory);
        }
      }
      if (module) {
        whereClause += ' AND module = ?';
        params.push(module);
      }
      if (action) {
        whereClause += ' AND action = ?';
        params.push(action);
      }
      if (entityType) {
        whereClause += ' AND entity_type = ?';
        params.push(entityType);
      }
      if (entityId) {
        whereClause += ' AND entity_id = ?';
        params.push(entityId);
      }
      if (userId) {
        whereClause += ' AND user_id = ?';
        params.push(userId);
      }
      if (startDate) {
        whereClause += ' AND created_at >= ?';
        params.push(startDate);
      }
      if (endDate) {
        whereClause += ' AND created_at <= ?';
        params.push(endDate);
      }
      const excludedActions = Array.isArray(excludeActions)
        ? excludeActions.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
      if (excludedActions.length > 0) {
        whereClause += ` AND (action IS NULL OR UPPER(action) NOT IN (${excludedActions.map(() => '?').join(', ')}))`;
        params.push(...excludedActions.map((item) => item.toUpperCase()));
      }

      const excludedPaths = Array.isArray(excludePaths)
        ? excludePaths.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
      for (const pathPattern of excludedPaths) {
        whereClause += ' AND (path IS NULL OR path NOT LIKE ?)';
        params.push(`%${pathPattern}%`);
      }

      const pagination = parsePagination(page, pageSize, { defaultPageSize: 20, maxPageSize: 100 });

      connection = await getConnection();

      const auditSql = appendPaginationSQL(
        `SELECT id, request_id, user_id, username, module, action, method, path, entity_type, entity_id, old_value, new_value, field_diff, request_body, response_status, response_body, ip_address, user_agent, created_at FROM audit_logs WHERE ${whereClause} ORDER BY created_at DESC, id DESC`,
        pagination.limit,
        pagination.offset
      );
      const [rows] = await connection.query(auditSql, params);

      const [countResult] = await connection.query(
        `SELECT COUNT(*) as total FROM audit_logs WHERE ${whereClause}`,
        params
      );

      return {
        list: rows,
        total: countResult[0].total,
        page: pagination.page,
        pageSize: pagination.pageSize,
      };
    } catch (error) {
      logger.error('查询审计日志失败:', error);
      throw error;
    } finally {
      if (connection) connection.release();
    }
  }

  static async queryForExport(filters = {}) {
    let connection;
    try {
      const {
        module,
        action,
        entityType,
        entityId,
        userId,
        startDate,
        endDate,
        excludeActions,
        excludePaths,
      } = filters;
      let whereClause = '1=1';
      const params = [];

      if (module) {
        whereClause += ' AND module = ?';
        params.push(module);
      }
      if (action) {
        whereClause += ' AND action = ?';
        params.push(action);
      }
      if (entityType) {
        whereClause += ' AND entity_type = ?';
        params.push(entityType);
      }
      if (entityId) {
        whereClause += ' AND entity_id = ?';
        params.push(entityId);
      }
      if (userId) {
        whereClause += ' AND user_id = ?';
        params.push(userId);
      }
      if (startDate) {
        whereClause += ' AND created_at >= ?';
        params.push(startDate);
      }
      if (endDate) {
        whereClause += ' AND created_at <= ?';
        params.push(endDate);
      }
      const excludedActions = Array.isArray(excludeActions)
        ? excludeActions.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
      if (excludedActions.length > 0) {
        whereClause += ` AND (action IS NULL OR UPPER(action) NOT IN (${excludedActions.map(() => '?').join(', ')}))`;
        params.push(...excludedActions.map((item) => item.toUpperCase()));
      }

      const excludedPaths = Array.isArray(excludePaths)
        ? excludePaths.map((item) => String(item || '').trim()).filter(Boolean)
        : [];
      for (const pathPattern of excludedPaths) {
        whereClause += ' AND (path IS NULL OR path NOT LIKE ?)';
        params.push(`%${pathPattern}%`);
      }

      const maxExportLimit = 10000;
      const requestedLimit = Number(filters.limit);
      const safeLimit =
        Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, maxExportLimit)
          : maxExportLimit;

      connection = await getConnection();
      const [rows] = await connection.query(
        `SELECT id, request_id, user_id, username, module, action, method, path, entity_type, entity_id, old_value, new_value, field_diff, request_body, response_status, response_body, ip_address, user_agent, created_at FROM audit_logs WHERE ${whereClause} ORDER BY created_at DESC, id DESC LIMIT ${safeLimit}`,
        params
      );

      return { list: rows, total: rows.length, truncated: rows.length >= safeLimit };
    } catch (error) {
      logger.error('导出审计日志查询失败:', error);
      throw error;
    } finally {
      if (connection) connection.release();
    }
  }
}

module.exports = {
  AuditService,
  AuditAction,
  AuditModule,
};
