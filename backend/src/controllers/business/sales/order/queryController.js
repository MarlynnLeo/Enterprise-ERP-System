const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const db = require('../../../../config/db');
const { parsePagination, appendPaginationSQL } = require('../../../../utils/safePagination');
const { desensitizeDataForUser } = require('../../../../utils/desensitizer');
const { buildWorkbenchRevision } = require('../../../../utils/workbenchRevision');
const ScopeGuard = require('../../../../authorization/ScopeGuard');
const { getConnection } = require('../salesShared');
const { canAccessSalesOrder } = require('./shared');

const getSalesOrderOperators = async (req, res) => {
  try {
    const connection = await db.pool.getConnection();

    try {
      // 获取所有创建过销售订单的用户
      const [operators] = await connection.query(`
        SELECT DISTINCT
          u.id,
          u.username,
          u.real_name,
          COUNT(so.id) as order_count
        FROM users u
        INNER JOIN sales_orders so ON u.id = so.created_by AND so.deleted_at IS NULL
        GROUP BY u.id, u.username, u.real_name
        ORDER BY order_count DESC, u.real_name ASC
      `);

      ResponseHandler.success(res, operators, '获取操作人列表成功');
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('获取操作人列表失败:', error);
    ResponseHandler.error(res, '获取操作人列表失败', 'INTERNAL_ERROR', 500);
  }
};

// Sales Order Controllers - 优化版本
const getSalesOrders = async (req, res) => {
  try {
    const {
      page = 1,
      pageSize = 10,
      search = '',
      status = '',
      startDate = '',
      endDate = '',
      operator = '',
    } = req.query;

    const pagination = parsePagination(page, pageSize, { maxPageSize: 100, defaultPageSize: 10 });

    const connection = await db.pool.getConnection();

    try {
      // 构建查询条件
      let whereClause = '';
      const params = [];
      const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
        tableAlias: 'so',
        ownerAlias: 'sales_order_owner_scope',
        accessMode: 'read',
      });

      if (search) {
        whereClause += ' AND (so.order_no LIKE ? OR c.name LIKE ? OR so.contract_code LIKE ?)';
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      if (status) {
        whereClause += ' AND so.status = ?';
        params.push(status);
      }

      if (startDate) {
        whereClause += ' AND so.created_at >= ?';
        params.push(startDate);
      }

      if (endDate) {
        whereClause += ' AND so.created_at < DATE_ADD(?, INTERVAL 1 DAY)';
        params.push(endDate);
      }

      if (operator) {
        whereClause += ' AND so.created_by = ?';
        params.push(operator);
      }

      whereClause += scopeClause.where;
      params.push(...scopeClause.params);

      const ordersQuery = appendPaginationSQL(
        `
      SELECT
        so.id,
        so.order_no,
        so.created_at as order_date,
        so.delivery_date,
        so.status,
        so.total_amount,
        so.contract_code,
        so.remarks,
        so.created_at,
        so.updated_at,
        so.created_by,
        COALESCE(so.is_locked, 0) as is_locked,
        so.locked_at,
        so.locked_by,
        so.lock_reason,
        c.name as customer_name,
        c.contact_person,
        c.contact_phone,
        c.address as delivery_address,
        COALESCE(NULLIF(TRIM(u.real_name), ''), u.username) as locked_by_name,
        COALESCE(NULLIF(TRIM(creator.real_name), ''), creator.username) as created_by_name,
        creator.real_name as created_by_real_name,
        (SELECT COUNT(*) FROM sales_outbound WHERE order_id = so.id AND status = 'draft' AND deleted_at IS NULL) > 0 as has_draft_outbound,
        COUNT(*) OVER() as total_count
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      LEFT JOIN users u ON so.locked_by = u.id
      LEFT JOIN users creator ON so.created_by = creator.id
      ${scopeClause.join}
      WHERE so.deleted_at IS NULL${whereClause}
      ORDER BY so.order_no DESC
    `,
        pagination.limit,
        pagination.offset
      );
      const [orders] = await connection.query(ordersQuery, params);

      // 如果需要订单明细，批量获取（可选）
      let orderItems = [];
      if (orders.length > 0) {
        const orderIds = orders.map((order) => order.id);
        const [items] = await connection.query(
          `
        SELECT
          soi.*,
          soi.product_code,
          soi.product_specs,
          m.code as material_code,
          m.name as material_name,
          m.specs as specification,
          u.name as unit_name,
          (soi.quantity * soi.unit_price) as total_price,
          soi.remark,
          COALESCE((
            SELECT SUM(quantity)
            FROM inventory_ledger
            WHERE material_id = soi.material_id
          ), 0) as stock_quantity
        FROM sales_order_items soi
        LEFT JOIN materials m ON soi.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE soi.order_id IN (${orderIds.map(() => '?').join(',')})
        ORDER BY soi.order_id, soi.id
      `,
          orderIds
        );

        orderItems = items;
      }

      // 校正订单状态展示（GET 不写库）；出参仅 camel（salesOrderMap）
      const { salesOrderMap } = require('../../../../utils/sales/salesFieldMap');

      const formattedOrders = orders.map((order) => {
        const items = orderItems.filter((item) => item.order_id === order.id);

        let hasShortage = false;
        for (const item of items) {
          if ((parseFloat(item.stock_quantity) || 0) < (parseFloat(item.quantity) || 0)) {
            hasShortage = true;
            break;
          }
        }

        let status = order.status;
        if (hasShortage) {
          if (['ready_to_ship', 'can_ship', 'pending', 'confirmed'].includes(status)) {
            status = 'shortage';
          }
        } else if (['confirmed', 'shortage'].includes(status)) {
          status = 'ready_to_ship';
        }

        return salesOrderMap.toApi({
          ...order,
          status,
          items,
        });
      });

      // 返回分页格式
      let total = orders.length > 0 ? Number(orders[0].total_count) : 0;
      if (!orders.length) {
        const [counts] = await connection.query(
          `SELECT COUNT(*) AS total FROM sales_orders so
           LEFT JOIN customers c ON so.customer_id = c.id
           ${scopeClause.join}
           WHERE so.deleted_at IS NULL${whereClause}`,
          params
        );
        total = Number(counts[0]?.total || 0);
      }
      await desensitizeDataForUser(formattedOrders, req.user, 'view', req.userPermissions);

      ResponseHandler.paginated(
        res,
        formattedOrders,
        total,
        pagination.page,
        pagination.pageSize,
        '获取销售订单成功'
      );
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('Error getting sales orders:', error);
    ResponseHandler.error(res, 'Error getting sales orders', 'SERVER_ERROR', 500, error);
  }
};

const getSalesOrderStatistics = async (req, res) => {
  let connection;
  try {
    connection = await db.pool.getConnection();
    const [rows] = await connection.query(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status IN ('pending', 'draft') THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END) as confirmed,
        SUM(CASE WHEN status IN ('in_production', 'processing') THEN 1 ELSE 0 END) as inProduction,
        SUM(CASE WHEN status = 'ready_to_ship' THEN 1 ELSE 0 END) as readyToShip,
        SUM(CASE WHEN status IN ('shipped', 'completed', 'delivered') THEN 1 ELSE 0 END) as shipped,
        SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
      FROM sales_orders
      WHERE deleted_at IS NULL
    `);

    const stats = rows[0] || {};
    ResponseHandler.success(
      res,
      {
        total: Number(stats.total) || 0,
        pending: Number(stats.pending) || 0,
        confirmed: Number(stats.confirmed) || 0,
        inProduction: Number(stats.inProduction) || 0,
        readyToShip: Number(stats.readyToShip) || 0,
        shipped: Number(stats.shipped) || 0,
        cancelled: Number(stats.cancelled) || 0,
      },
      '获取销售订单统计成功'
    );
  } catch (error) {
    logger.error('获取销售订单统计失败:', error);
    ResponseHandler.error(res, '获取销售订单统计失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) connection.release();
  }
};

const getSalesOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const connection = await db.pool.getConnection();
    let transactionStarted = false;

    try {
      await connection.beginTransaction();
      transactionStarted = true;
      // 查询订单主信息
      const [orderResults] = await connection.query(
        `
        SELECT so.*, c.name as customer_name, c.contact_person, c.contact_phone,
               c.address AS delivery_address,
               COALESCE(NULLIF(TRIM(creator.real_name), ''), creator.username) AS created_by_name
        FROM sales_orders so
        LEFT JOIN customers c ON so.customer_id = c.id
        LEFT JOIN users creator ON creator.id = so.created_by
        WHERE so.deleted_at IS NULL AND (so.id = ? OR so.order_no = ?)
        FOR SHARE
      `,
        [id, id]
      );

      if (orderResults.length === 0) {
        return ResponseHandler.error(res, 'Sales order not found', 'NOT_FOUND', 404);
      }

      const order = orderResults[0];
      if (!(await canAccessSalesOrder(connection, req, order.id, { accessMode: 'read' }))) {
        return ResponseHandler.forbidden(res, 'No permission to access this sales order');
      }

      // 查询订单明细（包含库存数量）
      const [itemResults] = await connection.query(
        `
        SELECT
          soi.*,
          soi.product_code,
          soi.product_specs,
          m.code as resolved_material_code,
          m.name as resolved_material_name,
          m.specs as resolved_specification,
          u.name as resolved_unit_name,
          soi.remark,
          COALESCE((
            SELECT SUM(quantity)
            FROM inventory_ledger
            WHERE material_id = soi.material_id
            GROUP BY material_id
          ), 0) as resolved_stock_quantity
        FROM sales_order_items soi
        LEFT JOIN materials m ON soi.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE soi.order_id = ?
        ORDER BY soi.id
        FOR SHARE
      `,
        [order.id]
      );

      // 详情出参：仅 camel（salesOrderMap）
      const { salesOrderMap } = require('../../../../utils/sales/salesFieldMap');
      const payload = salesOrderMap.toApi({
        ...order,
        items: itemResults.map((item) => ({
          ...item,
          material_code: Object.hasOwn(item, 'resolved_material_code')
            ? item.resolved_material_code
            : item.material_code,
          material_name: Object.hasOwn(item, 'resolved_material_name')
            ? item.resolved_material_name
            : item.material_name,
          specification: Object.hasOwn(item, 'resolved_specification')
            ? item.resolved_specification
            : item.specification,
          unit_name: Object.hasOwn(item, 'resolved_unit_name')
            ? item.resolved_unit_name
            : item.unit_name,
          stock_quantity: item.resolved_stock_quantity ?? item.stock_quantity,
        })),
      });
      payload.workbenchRevision = buildWorkbenchRevision('sales-order', order, itemResults);
      await connection.commit();
      transactionStarted = false;
      await desensitizeDataForUser(payload, req.user, 'view', req.userPermissions);

      return ResponseHandler.success(res, payload);
    } finally {
      if (transactionStarted) await connection.rollback();
      connection.release();
    }
  } catch (error) {
    logger.error('Error getting sales order:', error);
    ResponseHandler.error(res, 'Error getting sales order', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取装箱单统计信息
 */
const getOrderUnshippedItems = async (req, res) => {
  let connection;

  try {
    const { id } = req.params; // 订单ID

    connection = await getConnection();

    // 查询订单基本信息
    const [orderResults] = await connection.query(
      `
      SELECT so.*, c.name as customer_name, c.contact_person, c.contact_phone
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      WHERE so.deleted_at IS NULL AND (so.id = ? OR so.order_no = ?)
    `,
      [id, id]
    );

    if (orderResults.length === 0) {
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResults[0];

    if (!(await canAccessSalesOrder(connection, req, order.id, { accessMode: 'read' }))) {
      return ResponseHandler.forbidden(res, 'No permission to access this sales order');
    }

    // 首先获取订单的所有物料项
    const [orderItems] = await connection.query(
      `
      SELECT
  MIN(soi.id) as order_item_id,
    soi.material_id,
    SUM(soi.quantity) as ordered_quantity,
    ROUND(SUM(soi.quantity * soi.unit_price) / NULLIF(SUM(soi.quantity), 0), 4) as unit_price,
    SUM(soi.amount) as amount,
    m.code as material_code,
    m.name as material_name,
    m.specs as specification,
    m.unit_id,
    u.name as unit_name
      FROM sales_order_items soi
      LEFT JOIN materials m ON soi.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      WHERE soi.order_id = ?
      GROUP BY soi.material_id, m.code, m.name, m.specs, m.unit_id, u.name
    ORDER BY m.code
      `,
      [order.id]
    );

    // 然后获取已发货数量（支持单订单和多订单出库）
    const [shippedItems] = await connection.query(
      `
  SELECT
    sobi.product_id as material_id,
    SUM(sobi.quantity) as shipped_quantity
      FROM sales_outbound_items sobi
      INNER JOIN sales_outbound sob ON sobi.outbound_id = sob.id
      WHERE COALESCE(sobi.source_order_id, sob.order_id) = ?
    AND sob.deleted_at IS NULL
    AND sob.status IN('completed', 'processing')
      GROUP BY sobi.product_id
    `,
      [order.id]
    );

    // 创建已发货数量映射
    const shippedMap = {};
    shippedItems.forEach((item) => {
      shippedMap[item.material_id] = parseFloat(item.shipped_quantity) || 0;
    });

    // 筛选出未完全发货的物料
    const unshippedItems = orderItems
      .map((item) => {
        const orderedQty = parseFloat(item.ordered_quantity) || 0;
        const shippedQty = shippedMap[item.material_id] || 0;
        const remainingQty = orderedQty - shippedQty;

        let shippingStatus;
        if (shippedQty === 0) {
          shippingStatus = 'unshipped';
        } else if (shippedQty >= orderedQty) {
          shippingStatus = 'fully_shipped';
        } else {
          shippingStatus = 'partial_shipped';
        }

        return {
          id: item.order_item_id,
          material_id: item.material_id,
          material_code: item.material_code,
          material_name: item.material_name,
          specification: item.specification,
          unit_id: item.unit_id,
          unit_name: item.unit_name,
          ordered_quantity: orderedQty,
          shipped_quantity: shippedQty,
          remaining_quantity: remainingQty,
          quantity: remainingQty, // 默认出库数量为剩余数量
          unit_price: parseFloat(item.unit_price) || 0,
          amount: parseFloat(item.amount) || 0,
          shipping_status: shippingStatus,
        };
      })
      .filter((item) => item.shipping_status !== 'fully_shipped'); // 只返回未完全发货的物料

    // 组合结果
    const result = {
      ...order,
      items: unshippedItems,
      total_items: unshippedItems.length,
      unshipped_items_count: unshippedItems.filter((item) => item.shipping_status === 'unshipped')
        .length,
      partial_shipped_items_count: unshippedItems.filter(
        (item) => item.shipping_status === 'partial_shipped'
      ).length,
    };

    ResponseHandler.success(res, result, '操作成功');
  } catch (error) {
    logger.error('获取订单未发货物料失败:', error);
    ResponseHandler.error(res, '获取订单未发货物料失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

module.exports = {
  getSalesOrderOperators,
  getSalesOrders,
  getSalesOrderStatistics,
  getSalesOrder,
  getOrderUnshippedItems,
};
