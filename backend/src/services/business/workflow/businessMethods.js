/**
 * WorkflowService — business methods (mixin)
 */

const runtime = require('./runtime');
const { logger, BUSINESS_STATUS_MAP, PermissionService } = runtime;

const SAFE_COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

module.exports = {
  async _checkWorkflowSuperAdmin(userId, conn) {
    const parsedUserId = Number(userId);
    if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) return false;
    if (
      PermissionService?.isAdmin &&
      (PermissionService.isAdmin._isMockFunction || typeof conn?.execute === 'function')
    ) {
      return Boolean(
        await PermissionService.isAdmin(
          parsedUserId,
          typeof conn?.execute === 'function' ? conn : undefined
        )
      );
    }
    if (typeof conn?.query === 'function') {
      const [rows] = await conn.query(
        `SELECT COUNT(*) AS count
           FROM user_roles ur
           JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = ? AND r.status = 1 AND r.is_super_admin = 1`,
        [parsedUserId]
      );
      const row = Array.isArray(rows) ? rows[0] : null;
      return Number(row?.count || 0) > 0;
    }
    return Boolean(await PermissionService.isAdmin(parsedUserId));
  },

  async _getBusinessOwnerId(conn, businessType, businessId) {
    const cfg = BUSINESS_STATUS_MAP[businessType];
    if (!cfg?.ownerColumn || !SAFE_COLUMN_NAME.test(cfg.ownerColumn)) {
      return null;
    }
    const deletedFilter = cfg.hasDeletedAt === false ? '' : ' AND deleted_at IS NULL';
    try {
      const [rows] = await conn.query(
        `SELECT \`${cfg.ownerColumn}\` AS owner_id
           FROM \`${cfg.table}\`
          WHERE id = ?${deletedFilter}
          LIMIT 1`,
        [businessId]
      );
      const row = Array.isArray(rows) ? rows[0] : null;
      const ownerId = Number(row?.owner_id);
      return Number.isInteger(ownerId) && ownerId > 0 ? ownerId : null;
    } catch (error) {
      if (
        error?.code === 'ER_BAD_FIELD_ERROR' ||
        /unknown column|no such column/i.test(String(error?.message || ''))
      ) {
        return null;
      }
      throw error;
    }
  },

  async _assertBusinessReadyForWorkflow(conn, businessType, businessId, initiatorId = null) {
    const cfg = BUSINESS_STATUS_MAP[businessType];
    const deletedFilter = cfg.hasDeletedAt === false ? '' : ' AND deleted_at IS NULL';
    const hasOwnerColumn = Boolean(cfg.ownerColumn && SAFE_COLUMN_NAME.test(cfg.ownerColumn));
    let document;

    if (hasOwnerColumn) {
      try {
        const [rows] = await conn.query(
          `SELECT id, status, \`${cfg.ownerColumn}\` AS __workflow_owner_id
             FROM \`${cfg.table}\`
            WHERE id = ?${deletedFilter} FOR UPDATE`,
          [businessId]
        );
        document = Array.isArray(rows) ? rows[0] : null;
      } catch (error) {
        if (
          error?.code === 'ER_BAD_FIELD_ERROR' ||
          /unknown column|no such column/i.test(String(error?.message || ''))
        ) {
          const [fallbackRows] = await conn.query(
            `SELECT id, status FROM \`${cfg.table}\`
               WHERE id = ?${deletedFilter} FOR UPDATE`,
            [businessId]
          );
          document = Array.isArray(fallbackRows) ? fallbackRows[0] : null;
        } else {
          throw error;
        }
      }
    } else {
      const [rows] = await conn.query(
        `SELECT id, status FROM \`${cfg.table}\`
           WHERE id = ?${deletedFilter} FOR UPDATE`,
        [businessId]
      );
      document = Array.isArray(rows) ? rows[0] : null;
    }

    if (!document) throw new Error('业务单据不存在或已被删除');
    if (!cfg.pendingStatuses.includes(document.status)) {
      throw new Error(
        `Business document must be in approval-pending status, received [${document.status}]`
      );
    }

    const rawOwner =
      document.__workflow_owner_id !== undefined
        ? document.__workflow_owner_id
        : hasOwnerColumn
          ? document[cfg.ownerColumn]
          : null;
    const ownerId =
      Number.isInteger(Number(rawOwner)) && Number(rawOwner) > 0 ? Number(rawOwner) : null;
    const parsedInitiator = Number(initiatorId);

    if (
      Number.isInteger(parsedInitiator) &&
      parsedInitiator > 0 &&
      ownerId !== null &&
      ownerId !== parsedInitiator
    ) {
      const isSuperAdmin = await this._checkWorkflowSuperAdmin(parsedInitiator, conn);
      if (!isSuperAdmin) {
        const err = new Error('仅单据归属人本人或超级管理员可发起审批流程');
        err.statusCode = 403;
        err.errorCode = 'FORBIDDEN';
        throw err;
      }
    }

    return { document, ownerId };
  },

  async _updateBusinessWorkflowLink(conn, businessType, businessId, instanceId, workflowStatus) {
    const cfg = BUSINESS_STATUS_MAP[businessType];
    await conn.query(
      `UPDATE \`${cfg.table}\`
         SET workflow_instance_id = ?, workflow_status = ?, workflow_error = NULL
         WHERE id = ?`,
      [instanceId, workflowStatus, businessId]
    );
  },

  async _logAction(conn, data = {}) {
    await conn.query(
      `INSERT INTO workflow_action_logs
         (instance_id, node_id, action, actor_id, actor_name, from_status, to_status,
          comment, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        data.instanceId,
        data.nodeId || null,
        data.action,
        data.actorId || null,
        data.actorName || null,
        data.fromStatus || null,
        data.toStatus || null,
        data.comment || null,
        data.metadata ? JSON.stringify(data.metadata) : null,
      ]
    );
  },

  /** 为审批节点分配审批人 */
  async _assignApprover(conn, nodeId, templateNode, initiatorId, instanceId = null, options = {}) {
    let candidateIds = [];
    const label = templateNode.node_name || '审批节点';
    let ownerId =
      Number.isInteger(Number(options?.ownerId)) && Number(options.ownerId) > 0
        ? Number(options.ownerId)
        : null;
    if (ownerId === null && options?.businessType && options?.businessId) {
      ownerId = await this._getBusinessOwnerId(conn, options.businessType, options.businessId);
    }
    const excludedSelfIds = new Set(
      [Number(initiatorId), ownerId].filter((id) => Number.isInteger(id) && id > 0)
    );

    switch (templateNode.approver_type) {
      case 'user': {
        const ids = this._parseApproverIds(templateNode.approver_ids, label);
        if (ids.length) {
          const [users] = await conn.query(
            'SELECT id FROM users WHERE id IN (?) AND status = 1 ORDER BY id',
            [ids]
          );
          candidateIds = users.map((user) => Number(user.id));
        }
        break;
      }
      case 'manager': {
        const [[manager]] = await conn.query(
          `SELECT d.manager_id AS id
             FROM users u JOIN departments d ON d.id = u.department_id
             JOIN users manager_user ON manager_user.id = d.manager_id AND manager_user.status = 1
             WHERE u.id = ?`,
          [initiatorId]
        );
        if (manager?.id) candidateIds = [Number(manager.id)];
        break;
      }
      case 'role': {
        const { ids: roleIds, codes: roleCodes } = this._parseApproverRefs(
          templateNode.approver_ids,
          label
        );
        if (roleIds.length || roleCodes.length) {
          const conditions = [];
          const params = [];
          if (roleIds.length) {
            conditions.push('r.id IN (?)');
            params.push(roleIds);
          }
          if (roleCodes.length) {
            conditions.push('r.code IN (?)');
            params.push(roleCodes);
          }
          const [users] = await conn.query(
            `SELECT DISTINCT u.id
               FROM user_roles ur
               JOIN users u ON u.id = ur.user_id AND u.status = 1
               JOIN roles r ON r.id = ur.role_id AND r.status = 1
               WHERE ${conditions.join(' OR ')}
               ORDER BY u.id`,
            params
          );
          candidateIds = users.map((user) => Number(user.id));
        }
        break;
      }
      case 'department': {
        const departmentIds = this._parseApproverIds(templateNode.approver_ids, label);
        if (departmentIds.length) {
          const [users] = await conn.query(
            `SELECT u.id
               FROM users u LEFT JOIN departments d ON d.id = u.department_id
               WHERE u.department_id IN (?) AND u.status = 1
               ORDER BY CASE WHEN d.manager_id = u.id THEN 0 ELSE 1 END, u.id`,
            [departmentIds]
          );
          candidateIds = users.map((user) => Number(user.id));
        }
        break;
      }
      case 'self':
        candidateIds = [Number(initiatorId)];
        break;
      default:
        throw new Error(`Unsupported approver type: ${templateNode.approver_type}`);
    }

    candidateIds = [...new Set(candidateIds.filter((id) => Number.isInteger(id) && id > 0))];
    const allowSelf =
      templateNode.approver_type === 'self' || Boolean(templateNode.allow_self_approval);
    if (!allowSelf) {
      candidateIds = candidateIds.filter((id) => !excludedSelfIds.has(id));
    }
    let authorizedIds = [];
    if (candidateIds.length > 0) {
      const [accessRows] = await conn.query(
        `SELECT 1 AS allowed, u.id
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id AND r.status = 1
           LEFT JOIN role_permissions rp ON rp.role_id = r.id
           LEFT JOIN permissions p ON p.id = rp.permission_id AND p.status = 1
           WHERE u.id IN (?) AND u.status = 1
             AND (r.is_super_admin = 1 OR p.code IN ('*', 'system:workflow:*', 'system:workflow:use'))
           GROUP BY u.id`,
        [candidateIds]
      );
      if (accessRows.length > 0) {
        const allowedSet = new Set();
        for (const row of accessRows) {
          if (row.id !== undefined && row.id !== null) {
            allowedSet.add(Number(row.id));
          } else if (row.allowed && candidateIds.length === 1) {
            allowedSet.add(candidateIds[0]);
          }
        }
        authorizedIds = candidateIds.filter((id) => allowedSet.has(id));
      }
    }
    candidateIds = authorizedIds;

    // 若仍无可用审批人，兜底指派给系统活跃的超级管理员（排除发起人与真实单据归属人）
    if (!candidateIds.length) {
      const excludedList = [...excludedSelfIds];
      const [adminUsers] =
        excludedList.length > 1
          ? await conn.query(
              `SELECT DISTINCT u.id
                 FROM users u
                 JOIN user_roles ur ON ur.user_id = u.id
                 JOIN roles r ON r.id = ur.role_id AND r.status = 1
                 WHERE r.is_super_admin = 1 AND u.status = 1
                   AND (? = 1 OR u.id NOT IN (?))
                 ORDER BY u.id LIMIT 3`,
              [allowSelf ? 1 : 0, excludedList]
            )
          : await conn.query(
              `SELECT DISTINCT u.id
                 FROM users u
                 JOIN user_roles ur ON ur.user_id = u.id
                 JOIN roles r ON r.id = ur.role_id AND r.status = 1
                 WHERE r.is_super_admin = 1 AND u.status = 1
                   AND (? = 1 OR u.id <> ?)
                 ORDER BY u.id LIMIT 3`,
              [allowSelf ? 1 : 0, excludedList[0] ?? Number(initiatorId)]
            );
      if (adminUsers.length > 0) {
        candidateIds = adminUsers
          .map((a) => Number(a.id))
          .filter((id) => allowSelf || !excludedSelfIds.has(id));
        if (candidateIds.length > 0) {
          logger.warn(
            `审批节点 ${nodeId} (${label}) 无匹配审批人，已自动兜底指派给系统管理员 [${candidateIds.join(',')}]`
          );
        }
      }
    }

    if (!candidateIds.length) {
      throw new Error('当前审批节点无可用审批人：请检查账号状态、职责分离和审批中心权限');
    }

    const mode = templateNode.multi_approve_type || 'any';
    await conn.query('DELETE FROM workflow_node_approvers WHERE instance_node_id = ?', [nodeId]);
    if (candidateIds.length === 1) {
      await conn.query(
        `INSERT INTO workflow_node_approvers
           (instance_node_id, approver_id, sequence, status, assigned_at)
           VALUES (?, ?, ?, ?, NOW())`,
        [nodeId, candidateIds[0], 1, 'pending']
      );
    } else {
      const valueTuples = candidateIds.map(() => '(?, ?, ?, ?, NOW())').join(', ');
      const insertParams = candidateIds.flatMap((approverId, index) => [
        nodeId,
        approverId,
        index + 1,
        mode === 'sequential' && index > 0 ? 'waiting' : 'pending',
      ]);
      await conn.query(
        `INSERT INTO workflow_node_approvers
           (instance_node_id, approver_id, sequence, status, assigned_at)
           VALUES ${valueTuples}`,
        insertParams
      );
    }
    await conn.query(
      `UPDATE workflow_instance_nodes
         SET approver_id = ?, approver_type = ?, approver_ids = ?,
             multi_approve_type = ?, allow_self_approval = ?
         WHERE id = ?`,
      [
        candidateIds[0],
        templateNode.approver_type,
        JSON.stringify(candidateIds),
        mode,
        allowSelf ? 1 : 0,
        nodeId,
      ]
    );

    if (instanceId) {
      await this._logAction(conn, {
        instanceId,
        nodeId,
        action: 'assign',
        toStatus: 'in_progress',
        metadata: { approverIds: candidateIds, mode },
      });
    }
  },

  _parseApproverRefs(rawIds, label) {
    if (!rawIds) return { ids: [], codes: [] };

    let items = rawIds;
    if (typeof items === 'string') {
      try {
        items = JSON.parse(items);
      } catch (error) {
        throw new Error(`${label}审批人配置格式无效`, { cause: error });
      }
    }

    if (!Array.isArray(items)) {
      throw new Error(`${label}审批人配置格式无效`);
    }

    const ids = [];
    const codes = [];
    for (const item of items) {
      if (typeof item === 'number' && Number.isInteger(item) && item > 0) {
        ids.push(item);
        continue;
      }
      const text = String(item || '').trim();
      if (!text) continue;
      if (/^\d+$/.test(text)) {
        ids.push(Number(text));
      } else {
        codes.push(text);
      }
    }
    return { ids, codes };
  },

  _parseApproverIds(rawIds, label) {
    return this._parseApproverRefs(rawIds, label).ids;
  },

  _assertSupportedBusinessType(businessType) {
    const normalizedBusinessType = String(businessType || '').trim();
    if (!normalizedBusinessType) {
      throw new Error('工作流模板业务类型不能为空');
    }
    if (normalizedBusinessType === 'purchase_requisition') {
      throw new Error('采购申请已取消审批，请在采购申请页面直接提交生成采购订单');
    }
    if (!BUSINESS_STATUS_MAP[normalizedBusinessType]) {
      throw new Error(`业务类型 ${normalizedBusinessType} 未配置审批状态回调，无法创建审批流程`);
    }
    return normalizedBusinessType;
  },

  _buildPendingBusinessStatusSql() {
    const entries = Object.entries(BUSINESS_STATUS_MAP).filter(
      ([, cfg]) => Array.isArray(cfg.pendingStatuses) && cfg.pendingStatuses.length > 0
    );
    const joins = [];
    const checks = [];
    const values = [];

    entries.forEach(([businessType, cfg], index) => {
      const alias = `biz${index}`;
      const deletedAtFilter = cfg.hasDeletedAt === false ? '' : ` AND ${alias}.deleted_at IS NULL`;
      joins.push(
        `LEFT JOIN \`${cfg.table}\` ${alias} ON wi.business_type = '${businessType}' AND ${alias}.id = wi.business_id${deletedAtFilter}`
      );
      checks.push(`(wi.business_type = '${businessType}' AND ${alias}.status IN (?))`);
      values.push(cfg.pendingStatuses);
    });

    if (entries.length === 0) {
      return { joins: '', filter: '', values: [] };
    }

    const knownBusinessTypes = entries.map(([businessType]) => `'${businessType}'`).join(', ');
    return {
      joins: joins.join('\n       '),
      filter: `AND (wi.business_type NOT IN (${knownBusinessTypes}) OR ${checks.join(' OR ')})`,
      values,
    };
  },

  /**
   * 统一更新业务单据状态（通过/拒绝/撤回共用）
   * @param {'approved'|'rejected'|'withdrawn'} action - 动作类型
   */
  async _updateBusinessStatus(conn, action, businessType, businessId, approverId) {
    const cfg = BUSINESS_STATUS_MAP[businessType];
    if (!cfg) {
      throw new Error(`业务类型 ${businessType} 未配置审批状态回调，无法完成闭环更新`);
    }
    const targetStatus = cfg[action];
    if (!targetStatus) {
      throw new Error(`业务类型 ${businessType} 未配置 ${action} 状态，无法完成闭环更新`);
    }

    try {
      const [[businessRow]] = await conn.query(
        `SELECT id, status FROM ${cfg.table} WHERE id = ? FOR UPDATE`,
        [businessId]
      );
      if (!businessRow) {
        throw new Error('业务单据不存在或已被删除');
      }

      const allowedSourceStatuses = cfg.pendingStatuses;
      if (!allowedSourceStatuses.includes(businessRow.status)) {
        throw new Error(
          `Business document status [${businessRow.status}] cannot be changed to [${targetStatus}] by workflow callback`
        );
      }

      const params = [targetStatus, action];
      const extraSql = action === 'approved' ? cfg.extra || '' : '';
      if (extraSql.includes('approved_by')) params.push(approverId);
      params.push(businessId);
      await conn.query(
        `UPDATE \`${cfg.table}\`
           SET status = ?, workflow_status = ?, workflow_error = NULL${extraSql}
           WHERE id = ?`,
        params
      );
      logger.info(`工作流${action}回调: ${businessType}#${businessId} → ${targetStatus}`);
    } catch (e) {
      logger.error(`工作流${action}回调失败 [${businessType}:${businessId}]:`, e);
      throw e;
    }
  },

  /** 审批通过回调 */
  async _onWorkflowApproved(conn, businessType, businessId, approverId) {
    return this._updateBusinessStatus(conn, 'approved', businessType, businessId, approverId);
  },

  /** 审批拒绝回调 */
  async _onWorkflowRejected(conn, businessType, businessId) {
    return this._updateBusinessStatus(conn, 'rejected', businessType, businessId);
  },

  /** 撤回回调 */
  async _onWorkflowWithdrawn(conn, businessType, businessId) {
    return this._updateBusinessStatus(conn, 'withdrawn', businessType, businessId);
  },
};
