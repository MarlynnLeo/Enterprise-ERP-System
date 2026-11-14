const { getAuthenticatedUserId } = require('../../../../utils/authContext');
const ScopeGuard = require('../../../../authorization/ScopeGuard');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../../constants/documentLinkTypes');

async function canAccessSalesOrder(connection, req, id, options = {}) {
  return ScopeGuard.assertAccess(connection, req, 'sales_order', id, options);
}

function assertSalesOrderItemPrices(items = []) {
  const invalidRows = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      const rawPrice = item.unit_price ?? item.unitPrice ?? item.price;
      if (rawPrice === null || rawPrice === undefined) return true;
      if (typeof rawPrice === 'string' && rawPrice.trim() === '') return true;
      const price = Number(rawPrice);
      return !Number.isFinite(price) || price < 0;
    })
    .map(({ index }) => index + 1);

  if (invalidRows.length > 0) {
    const error = new Error(
      `第 ${invalidRows.join(', ')} 行销售单价缺失或无效，请输入有效的非负价格`
    );
    error.statusCode = 400;
    throw error;
  }
}

/**
 * Generated production/purchase documents are part of the order's fulfillment
 * state. During an order edit, only untouched draft documents may be replaced.
 * Anything already progressing must be handled in its own module first.
 */
async function prepareGeneratedDocumentsForSalesOrderEdit(connection, salesOrderId, salesOrderNo) {
  const [links] = await connection.execute(
    `SELECT target_type, target_id
     FROM document_links
     WHERE source_type = ? AND source_id = ?
       AND target_type IN (?, ?)`,
    [DocType.SALES_ORDER, salesOrderId, DocType.PRODUCTION_PLAN, DocType.PURCHASE_REQUISITION]
  );

  const targets = new Map(links.map((link) => [`${link.target_type}:${link.target_id}`, link]));

  // Document links are the primary relation. The remark lookup keeps older
  // generated documents safe when link creation was deferred or failed.
  if (salesOrderNo) {
    const [plans] = await connection.execute(
      `SELECT id AS target_id, '${DocType.PRODUCTION_PLAN}' AS target_type
       FROM production_plans
       WHERE status = 'draft' AND remark LIKE ?`,
      [`%${salesOrderNo}%`]
    );
    plans.forEach((plan) => targets.set(`${plan.target_type}:${plan.target_id}`, plan));

    const [requisitions] = await connection.execute(
      `SELECT id AS target_id, '${DocType.PURCHASE_REQUISITION}' AS target_type
       FROM purchase_requisitions
       WHERE status = 'draft' AND remarks LIKE ?`,
      [`%${salesOrderNo}%`]
    );
    requisitions.forEach((requisition) =>
      targets.set(`${requisition.target_type}:${requisition.target_id}`, requisition)
    );
  }

  for (const link of targets.values()) {
    if (link.target_type === DocType.PRODUCTION_PLAN) {
      const [plans] = await connection.execute(
        'SELECT id, status FROM production_plans WHERE id = ? FOR UPDATE',
        [link.target_id]
      );
      if (plans.length === 0) continue;

      const plan = plans[0];
      if (plan.status !== 'draft') {
        const error = new Error(
          `生产计划 ${link.target_id} 已进入${plan.status}状态，无法通过销售订单修改明细。`
        );
        error.statusCode = 400;
        throw error;
      }

      const [activeTasks] = await connection.execute(
        `SELECT COUNT(*) AS count
         FROM production_tasks
         WHERE plan_id = ? AND status <> 'cancelled'`,
        [plan.id]
      );
      if (Number(activeTasks[0]?.count || 0) > 0) {
        const error = new Error(
          `生产计划 ${link.target_id} 已生成生产任务，无法修改销售订单明细。`
        );
        error.statusCode = 400;
        throw error;
      }

      await connection.execute(
        `UPDATE production_plans
         SET status = 'cancelled', updated_at = NOW()
         WHERE id = ? AND status = 'draft'`,
        [plan.id]
      );
    } else if (link.target_type === DocType.PURCHASE_REQUISITION) {
      const [requisitions] = await connection.execute(
        'SELECT id, status FROM purchase_requisitions WHERE id = ? FOR UPDATE',
        [link.target_id]
      );
      if (requisitions.length === 0) continue;

      const requisition = requisitions[0];
      if (requisition.status !== 'draft') {
        const error = new Error(
          `采购申请 ${link.target_id} 已进入${requisition.status}状态，无法通过销售订单修改明细。`
        );
        error.statusCode = 400;
        throw error;
      }

      await connection.execute(
        `UPDATE purchase_requisitions
         SET status = 'cancelled'
         WHERE id = ? AND status = 'draft'`,
        [requisition.id]
      );
    }

    await connection.execute(
      `DELETE FROM document_links
       WHERE source_type = ? AND source_id = ?
         AND target_type = ? AND target_id = ?`,
      [DocType.SALES_ORDER, salesOrderId, link.target_type, link.target_id]
    );
  }
}

const getAuthenticatedUserInfo = (req) => {
  const id = getAuthenticatedUserId(req);
  return {
    ...req.user,
    id,
    username: req.user?.username || '',
    real_name: req.user?.realName || req.user?.real_name || req.user?.name || '',
  };
};

module.exports = {
  canAccessSalesOrder,
  assertSalesOrderItemPrices,
  prepareGeneratedDocumentsForSalesOrderEdit,
  getAuthenticatedUserInfo,
};
