'use strict';

/**
 * 销售订单联动下游备货单据（生产计划、采购申请）回收策略
 *
 * 在销售订单取消、删除或修改明细前：
 * 1. 自动取消仍处于草稿（draft）且无有效生产任务的关联生产计划与采购申请，避免重复下单/重复排产；
 * 2. 若下游计划或采购申请已进入后续执行/审批环节，则阻断操作并给出明确的业务提示。
 */

const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { getProductionStatusText, getPurchaseStatusText } = require('../../constants/systemConstants');

const PURCHASE_REQ_EXTRA_LABELS = {
  submitted: '已提交',
  approved: '已批准',
  rejected: '已驳回',
};

function getRequisitionStatusText(status) {
  return PURCHASE_REQ_EXTRA_LABELS[status] || getPurchaseStatusText(status) || status;
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsExactOrderNo(text, salesOrderNo) {
  if (!text || !salesOrderNo) return false;
  const pattern = new RegExp(
    `(?:^|[^A-Za-z0-9-])${escapeRegExp(salesOrderNo)}(?![A-Za-z0-9-])`
  );
  return pattern.test(String(text));
}

async function queryRows(connection, sql, params) {
  const result = await connection.execute(sql, params);
  return Array.isArray(result) && Array.isArray(result[0]) ? result[0] : [];
}

function validationError(message, code = 'VALIDATION_ERROR') {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = code;
  return error;
}

async function collectSalesOrderFollowUpTargets(connection, salesOrderId, salesOrderNo) {
  const links = await queryRows(
    connection,
    `SELECT target_type, target_id
     FROM document_links
     WHERE source_type = ? AND source_id = ?
       AND target_type IN (?, ?)`,
    [DocType.SALES_ORDER, salesOrderId, DocType.PRODUCTION_PLAN, DocType.PURCHASE_REQUISITION]
  );

  const targets = new Map(links.map((link) => [`${link.target_type}:${link.target_id}`, link]));

  // Document links are primary; remark lookup catches legacy unlinked documents safely.
  if (salesOrderNo) {
    const plans = await queryRows(
      connection,
      `SELECT id AS target_id, remark, '${DocType.PRODUCTION_PLAN}' AS target_type
       FROM production_plans
       WHERE deleted_at IS NULL AND status <> 'cancelled' AND remark LIKE ?`,
      [`%${salesOrderNo}%`]
    );
    for (const plan of plans) {
      if (containsExactOrderNo(plan.remark, salesOrderNo)) {
        targets.set(`${plan.target_type}:${plan.target_id}`, {
          target_type: plan.target_type,
          target_id: plan.target_id,
        });
      }
    }

    const requisitions = await queryRows(
      connection,
      `SELECT id AS target_id, remarks, '${DocType.PURCHASE_REQUISITION}' AS target_type
       FROM purchase_requisitions
       WHERE deleted_at IS NULL AND status <> 'cancelled' AND remarks LIKE ?`,
      [`%${salesOrderNo}%`]
    );
    for (const requisition of requisitions) {
      if (containsExactOrderNo(requisition.remarks, salesOrderNo)) {
        targets.set(`${requisition.target_type}:${requisition.target_id}`, {
          target_type: requisition.target_type,
          target_id: requisition.target_id,
        });
      }
    }
  }

  return [...targets.values()];
}

async function revokeLinkedProductionPlan(
  connection,
  planId,
  { salesOrderId, salesOrderNo, operator, actionLabel }
) {
  const plans = await queryRows(
    connection,
    'SELECT id, code, status, version, deleted_at FROM production_plans WHERE id = ? FOR UPDATE',
    [planId]
  );
  if (!plans.length) return false;

  const plan = plans[0];
  if (plan.deleted_at || plan.status === 'cancelled') return false;

  const activeTasks = await queryRows(
    connection,
    `SELECT COUNT(*) AS count
     FROM production_tasks
     WHERE plan_id = ? AND deleted_at IS NULL AND status <> 'cancelled'`,
    [plan.id]
  );
  if (Number(activeTasks[0]?.count || 0) > 0) {
    throw validationError(
      `生产计划 ${plan.code || plan.id} 已生成生产任务，无法${actionLabel}，请先取消对应生产任务和计划。`
    );
  }

  if (plan.status !== 'draft') {
    throw validationError(
      `生产计划 ${plan.code || plan.id} 已进入「${getProductionStatusText(plan.status)}」状态，无法${actionLabel}，请先在生产计划模块处理后再操作。`
    );
  }

  await connection.execute(
    `UPDATE production_plans
     SET status = 'cancelled',
         version = COALESCE(version, 1) + 1,
         updated_at = NOW()
     WHERE id = ? AND status = 'draft' AND deleted_at IS NULL`,
    [plan.id]
  );

  await connection.execute(
    `INSERT INTO production_plan_logs (plan_id, action, from_status, to_status, operator, remark)
     VALUES (?, 'status_change', 'draft', 'cancelled', ?, ?)`,
    [
      plan.id,
      operator || 'system',
      `关联销售订单 ${salesOrderNo || salesOrderId} ${actionLabel}，系统自动取消对应草稿生产计划`,
    ]
  );

  return true;
}

async function revokeLinkedPurchaseRequisition(
  connection,
  requisitionId,
  { actionLabel }
) {
  const requisitions = await queryRows(
    connection,
    'SELECT id, requisition_number, status, deleted_at FROM purchase_requisitions WHERE id = ? FOR UPDATE',
    [requisitionId]
  );
  if (!requisitions.length) return false;

  const requisition = requisitions[0];
  if (requisition.deleted_at || requisition.status === 'cancelled') return false;

  if (requisition.status !== 'draft') {
    throw validationError(
      `采购申请 ${requisition.requisition_number || requisition.id} 已进入「${getRequisitionStatusText(requisition.status)}」状态，无法${actionLabel}，请先在采购申请模块撤回或取消后再操作。`
    );
  }

  await connection.execute(
    `UPDATE purchase_requisitions
     SET status = 'cancelled', updated_at = NOW()
     WHERE id = ? AND status = 'draft' AND deleted_at IS NULL`,
    [requisition.id]
  );

  return true;
}

/**
 * 校验并取消关联的草稿生产计划/采购申请。
 * @returns {Promise<{ cancelledPlanIds: number[], cancelledRequisitionIds: number[] }>}
 */
async function revokeGeneratedDocumentsForSalesOrder(
  connection,
  {
    salesOrderId,
    salesOrderNo,
    operator = 'system',
    actionLabel = '取消销售订单',
    unlinkDocuments = false,
  }
) {
  const targets = await collectSalesOrderFollowUpTargets(connection, salesOrderId, salesOrderNo);
  const cancelledPlanIds = [];
  const cancelledRequisitionIds = [];

  for (const link of targets) {
    if (link.target_type === DocType.PRODUCTION_PLAN) {
      const revoked = await revokeLinkedProductionPlan(connection, link.target_id, {
        salesOrderId,
        salesOrderNo,
        operator,
        actionLabel,
      });
      if (revoked) cancelledPlanIds.push(Number(link.target_id));
    } else if (link.target_type === DocType.PURCHASE_REQUISITION) {
      const revoked = await revokeLinkedPurchaseRequisition(connection, link.target_id, {
        actionLabel,
      });
      if (revoked) cancelledRequisitionIds.push(Number(link.target_id));
    }

    if (unlinkDocuments) {
      await connection.execute(
        `DELETE FROM document_links
         WHERE source_type = ? AND source_id = ?
           AND target_type = ? AND target_id = ?`,
        [DocType.SALES_ORDER, salesOrderId, link.target_type, link.target_id]
      );
    }
  }

  return { cancelledPlanIds, cancelledRequisitionIds };
}

module.exports = {
  containsExactOrderNo,
  collectSalesOrderFollowUpTargets,
  revokeGeneratedDocumentsForSalesOrder,
};
