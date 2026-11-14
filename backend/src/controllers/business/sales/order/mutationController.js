const { ResponseHandler } = require('../../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../../utils/fieldMap');
const { logger } = require('../../../../utils/logger');
const db = require('../../../../config/db');
const SalesDao = require('../../../../database/salesDao');
const { SALES_STATUS } = require('../../../../constants/systemConstants');
const { SALES_ORDER_TRANSITIONS } = require('../../../../constants/statusRegistry');
const InventoryReservationService = require('../../../../services/InventoryReservationService');
const { softDelete } = require('../../../../utils/softDelete');
const { getAuthenticatedUserId } = require('../../../../utils/authContext');
const { desensitizeDataForUser } = require('../../../../utils/desensitizer');
const {
  buildWorkbenchRevision,
  assertWorkbenchRevision,
} = require('../../../../utils/workbenchRevision');
const {
  SALES_ORDER_COLUMNS,
  SALES_ORDER_ITEMS_COLUMNS,
} = require('../../../../utils/sales/salesSqlColumns');
const { calculateLines, normalizeTaxRate } = require('../../../../utils/money');
const { STATUS, getConnection, generateSalesOrderNo } = require('../salesShared');
const { autoGenerateFollowUpDocuments } = require('../salesExchangeController');
const { generateProductionAndPurchasePlans } = require('../salesPackingController');
const {
  INVENTORY_RECONCILE_SALES_ORDER_STATUSES,
  assertSalesOrderEditable,
} = require('../../../../utils/sales/salesOrderEditPolicy');
const {
  assertSalesLineQuantities,
  assertActiveSalesMaterials,
} = require('../../../../utils/sales/salesValidation');
const {
  canAccessSalesOrder,
  assertSalesOrderItemPrices,
  prepareGeneratedDocumentsForSalesOrderEdit,
  getAuthenticatedUserInfo,
} = require('./shared');

// 更新订单状态
const updateOrderStatus = async (req, res) => {
  const connection = await db.pool.getConnection();
  let followUp;
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    let { newStatus } = req.body; // 使用 let 而不是 const，因为可能需要根据库存情况调整状态

    // 验证状态值是否有效（使用统一常量）
    const validStatuses = Object.keys(SALES_STATUS);

    if (!validStatuses.includes(newStatus)) {
      await connection.rollback();
      logger.error(
        `❌ [订单状态更新] 无效的状态值: ${newStatus}, 有效状态: ${validStatuses.join(', ')}`
      );
      return ResponseHandler.error(res, `无效的状态值: ${newStatus}`, 'VALIDATION_ERROR', 400);
    }

    // 检查订单是否存在
    const [checkResult] = await connection.execute(
      'SELECT status, order_no, created_by FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to modify this sales order');
    }

    const currentStatus = checkResult[0].status;

    // 验证状态转换的合法性（引用统一状态注册表，消除双写）
    const validTransitions = SALES_ORDER_TRANSITIONS;

    if (!validTransitions[currentStatus]?.includes(newStatus)) {
      await connection.rollback();
      const currentStatusText = SALES_STATUS[currentStatus] || currentStatus;
      const newStatusText = SALES_STATUS[newStatus] || newStatus;
      return ResponseHandler.error(
        res,
        `无效的状态转换：订单当前状态为"${currentStatusText}"，不能直接转换为"${newStatusText}"`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 扩展库存检查触发条件：任何可能需要库存的状态转换都要检查
    const needsInventoryCheck =
      // 原有条件：从草稿/待确认转换到确认/生产状态
      ([STATUS.SALES_ORDER.DRAFT, STATUS.SALES_ORDER.PENDING].includes(currentStatus) &&
        [STATUS.SALES_ORDER.CONFIRMED, STATUS.SALES_ORDER.IN_PRODUCTION].includes(newStatus)) ||
      // 新增条件：任何转换到可发货状态的情况
      newStatus === STATUS.SALES_ORDER.READY_TO_SHIP ||
      // 新增条件：重新确认已有订单（用于修正错误状态）
      (newStatus === STATUS.SALES_ORDER.CONFIRMED &&
        [
          STATUS.SALES_ORDER.READY_TO_SHIP,
          STATUS.SALES_ORDER.IN_PRODUCTION,
          STATUS.SALES_ORDER.IN_PROCUREMENT,
        ].includes(currentStatus));

    if (needsInventoryCheck) {
      logger.info(
        `🔍 开始库存检查 - 订单ID: ${id}, 当前状态: ${currentStatus}, 目标状态: ${newStatus}`
      );

      // 获取订单明细
      const [orderItems] = await connection.execute(
        `SELECT soi.*, m.name as material_name, m.code as material_code, ms.type as source_type
         FROM sales_order_items soi
         LEFT JOIN materials m ON soi.material_id = m.id
         LEFT JOIN material_sources ms ON m.material_source_id = ms.id
         WHERE soi.order_id = ?`,
        [id]
      );

      logger.info(`📋 找到订单明细 ${orderItems.length} 项`);

      if (orderItems.length > 0) {
        // 检查库存并自动生成生产计划/采购申请
        const insufficientItems = [];
        const incompleteMaterials = []; // 收集信息不完整的物料

        // 批量查出所有物料信息（消除 N+1）
        const materialIds = orderItems.filter((i) => i.material_id).map((i) => i.material_id);
        const matPh = materialIds.map(() => '?').join(',');
        const [allMaterialInfo] =
          materialIds.length > 0
            ? await connection.execute(
                `SELECT id, code, category_id, unit_id, material_source_id FROM materials WHERE id IN (${matPh})`,
                materialIds
              )
            : [[]];
        const materialInfoMap = new Map(allMaterialInfo.map((m) => [m.id, m]));

        // 批量查出所有物料库存（消除 N+1）
        const [allStockInfo] =
          materialIds.length > 0
            ? await connection.execute(
                `SELECT material_id, COALESCE(SUM(quantity), 0) as current_quantity
               FROM inventory_ledger WHERE material_id IN (${matPh}) GROUP BY material_id`,
                materialIds
              )
            : [[]];
        const stockMap = new Map(
          allStockInfo.map((s) => [s.material_id, parseFloat(s.current_quantity) || 0])
        );

        // 批量 active 预留（扣除本单后的他人占用）
        const [allReserved] =
          materialIds.length > 0
            ? await connection.execute(
                `SELECT material_id, COALESCE(SUM(reserved_quantity), 0) AS reserved
               FROM inventory_reservations
               WHERE material_id IN (${matPh}) AND status = 'active' AND order_id <> ?
               GROUP BY material_id`,
                [...materialIds, id]
              )
            : [[]];
        const reservedMap = new Map(
          allReserved.map((r) => [r.material_id, parseFloat(r.reserved) || 0])
        );

        for (const item of orderItems) {
          if (item.material_id) {
            // 从批量结果中获取物料信息
            const material = materialInfoMap.get(item.material_id);

            if (material) {
              const isComplete =
                material.code &&
                material.category_id &&
                material.unit_id &&
                material.material_source_id;

              if (!isComplete) {
                const missingFields = [];
                if (!material.code) missingFields.push('物料编码');
                if (!material.category_id) missingFields.push('物料分类');
                if (!material.unit_id) missingFields.push('计量单位');
                if (!material.material_source_id) missingFields.push('物料来源');

                incompleteMaterials.push({
                  name: item.material_name || '未知物料',
                  missingFields: missingFields,
                });

                logger.warn(
                  `⚠️  物料信息不完整: ${item.material_name} - 缺少: ${missingFields.join('、')}`
                );
                continue;
              }
            }

            // 可用量 = 台账库存 - 其它订单 active 预留（本单预留在确认前通常尚无）
            const onHand = stockMap.get(item.material_id) || 0;
            const reservedOthers = reservedMap.get(item.material_id) || 0;
            const currentStock = Math.max(0, onHand - reservedOthers);
            const requiredQuantity = parseFloat(item.quantity);

            logger.info(
              `📦 物料 ${item.material_name} (${item.material_code}): 需要${requiredQuantity}, 在库${onHand}, 他单预留${reservedOthers}, 可用${currentStock}`
            );

            if (currentStock < requiredQuantity) {
              insufficientItems.push({
                material_id: item.material_id,
                material_name: item.material_name,
                material_code: item.material_code,
                source_type: item.source_type,
                required: requiredQuantity,
                available: currentStock,
                shortage: requiredQuantity - currentStock,
              });
              logger.info(
                `❌ 库存不足: ${item.material_name}, 缺少${requiredQuantity - currentStock}`
              );
            } else {
              logger.info(`✅ 库存充足: ${item.material_name}`);
            }
          }
        }

        // 如果有物料信息不完整，不允许确认订单
        if (incompleteMaterials.length > 0) {
          await connection.rollback();

          // 构建详细的错误信息
          const errorDetails = incompleteMaterials
            .map((m) => `【${m.name}】缺少: ${m.missingFields.join('、')}`)
            .join('\n');

          const errorMessage = `订单包含物料信息不完整的明细，请先补充以下信息：\n${errorDetails}`;

          logger.error(`❌ 订单确认失败 - 物料信息不完整:\n${errorDetails}`);
          return ResponseHandler.error(res, errorMessage, 'INCOMPLETE_MATERIAL', 400);
        }

        // 根据库存检查结果决定最终状态
        let finalStatus = newStatus;

        // 如果有库存不足的物料，自动生成生产计划或采购申请
        if (insufficientItems.length > 0) {
          logger.info(
            `⚠️  发现 ${insufficientItems.length} 个物料库存不足，开始生成生产计划/采购申请`
          );
          try {
            await generateProductionAndPurchasePlans(
              connection,
              id,
              insufficientItems,
              getAuthenticatedUserInfo(req)
            );

            // 如果生成了计划，状态应该是in_production或in_procurement
            if (newStatus === STATUS.SALES_ORDER.CONFIRMED) {
              // 根据物料来源类型决定状态
              const hasInternal = insufficientItems.some((item) => item.source_type === 'internal');
              const hasExternal = insufficientItems.some((item) => item.source_type === 'external');

              logger.info(`📊 物料来源分析: 自产物料=${hasInternal}, 外购物料=${hasExternal}`);

              if (hasInternal && hasExternal) {
                // 既有自产又有外购，优先标记为生产中（因为生产周期通常更长）
                finalStatus = STATUS.SALES_ORDER.IN_PRODUCTION;
                logger.info(
                  `🔄 状态调整为: ${finalStatus} (因同时有自产和外购物料库存不足，优先标记为生产中)`
                );
              } else if (hasInternal) {
                finalStatus = STATUS.SALES_ORDER.IN_PRODUCTION;
                logger.info(`🔄 状态调整为: ${finalStatus} (因有自产物料库存不足)`);
              } else if (hasExternal) {
                finalStatus = STATUS.SALES_ORDER.IN_PROCUREMENT;
                logger.info(`🔄 状态调整为: ${finalStatus} (因有外购物料库存不足)`);
              }
            }
          } catch (planError) {
            logger.error('自动生成生产计划/采购申请失败:', planError);
            finalStatus = STATUS.SALES_ORDER.SHORTAGE;
            followUp = {
              status: 'failed',
              code: 'FOLLOW_UP_GENERATION_FAILED',
              message: `备货处理失败：${planError.message}，请处理后重试`,
            };
          }
        } else {
          // 库存充足，可以直接发货
          if (
            [STATUS.SALES_ORDER.CONFIRMED, STATUS.SALES_ORDER.READY_TO_SHIP].includes(newStatus)
          ) {
            const reservationResult = await InventoryReservationService.reserveInventoryForOrder(
              id,
              checkResult[0].order_no,
              orderItems,
              getAuthenticatedUserId(req) || checkResult[0].created_by,
              connection
            );
            if (reservationResult.fullSuccess) {
              finalStatus = STATUS.SALES_ORDER.READY_TO_SHIP;
              logger.info(`🔄 状态调整为: ${finalStatus} (库存已完整预留)`);
            } else {
              finalStatus = STATUS.SALES_ORDER.SHORTAGE;
              logger.warn('库存充足但预留未完成，订单保持缺货', {
                orderId: id,
                insufficientItems: reservationResult.insufficientItems,
              });
            }
          }
        }

        // 使用最终状态
        newStatus = finalStatus;
      }
    }

    // 更新订单状态
    await connection.execute(
      'UPDATE sales_orders SET status = ?, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL',
      [newStatus, id]
    );
    if (newStatus === STATUS.SALES_ORDER.READY_TO_SHIP) {
      await connection.execute(
        `UPDATE sales_orders
         SET is_locked = TRUE,
              locked_at = COALESCE(locked_at, NOW()),
              locked_by = COALESCE(locked_by, ?),
              lock_reason = COALESCE(lock_reason, ?)
          WHERE id = ? AND deleted_at IS NULL`,
        [
          getAuthenticatedUserId(req) || checkResult[0].created_by,
          'Auto reserved by fulfillment flow',
          id,
        ]
      );
    }

    // P0：取消订单必须释放 active 预留并解锁，避免库存假占用
    // P1：已有完成/处理中出库或未结 AR 时禁止取消
    if (newStatus === STATUS.SALES_ORDER.CANCELLED) {
      const [shipCheck] = await connection.execute(
        `SELECT COUNT(*) AS cnt
         FROM sales_outbound sob
         WHERE sob.deleted_at IS NULL
           AND sob.status IN ('processing', 'completed')
           AND (
             sob.order_id = ?
             OR EXISTS (
               SELECT 1 FROM sales_outbound_items sobi
               WHERE sobi.outbound_id = sob.id AND sobi.source_order_id = ?
             )
           )`,
        [id, id]
      );
      if (Number(shipCheck[0]?.cnt || 0) > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '订单已有出库记录，请先冲销出库单后再取消订单',
          'VALIDATION_ERROR',
          400
        );
      }
      const [arCheck] = await connection.execute(
        `SELECT COUNT(*) AS cnt FROM ar_invoices
         WHERE (
           (source_type = 'sales_order' AND source_id = ?)
           OR (
             source_type = 'sales_outbound'
             AND source_id IN (
               SELECT id FROM sales_outbound WHERE order_id = ? AND deleted_at IS NULL
             )
           )
         )
         AND status NOT IN ('cancelled', '已取消', 'void', '作废')
         AND COALESCE(balance_amount, total_amount, 0) > 0.01`,
        [id, id]
      );
      if (Number(arCheck[0]?.cnt || 0) > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '订单存在未结清应收发票，禁止取消',
          'VALIDATION_ERROR',
          400
        );
      }

      const userId = getAuthenticatedUserId(req) || checkResult[0].created_by;
      await InventoryReservationService.releaseInventoryReservation(id, userId, connection);
      await connection.execute(
        `UPDATE sales_orders
         SET is_locked = FALSE, locked_at = NULL, locked_by = NULL, lock_reason = NULL, updated_at = NOW()
         WHERE id = ? AND deleted_at IS NULL`,
        [id]
      );
      logger.info(`订单 ${id} 已取消，库存预留已释放`);
    }

    // 获取更新后的订单
    const [updatedOrder] = await connection.execute(
      'SELECT id, order_no, customer_id, quotation_id, contract_code, total_amount, payment_terms, delivery_date, status, invoice_status, remarks, created_by, created_at, updated_at, is_locked, locked_at, locked_by, lock_reason, tax_rate, tax_amount, subtotal, deleted_at FROM sales_orders WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    await connection.commit();
    await desensitizeDataForUser(updatedOrder[0], req.user, 'view', req.userPermissions);
    const { salesOrderMap } = require('../../../../utils/sales/salesFieldMap');
    const payload = salesOrderMap.toApi(updatedOrder[0]);
    if (followUp) payload.followUp = followUp;
    return ResponseHandler.success(res, payload);
  } catch (error) {
    await connection.rollback();
    logger.error('更新订单状态时出错:', error);
    ResponseHandler.error(res, '更新订单状态失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

const createSalesOrder = async (req, res) => {
  try {
    // HTTP camel → 内部结构（salesOrderMap）；DAO 仍用 camel order 对象
    const mapped = require('../../../../utils/sales/salesFieldMap').salesOrderMap.fromApi(
      req.body || {}
    );
    const orderData = req.body || {};
    const itemsIn = mapped.items || orderData.items;

    if (mapped.quotation_id) {
      return ResponseHandler.error(
        res,
        '报价来源订单请使用报价单的转订单操作，避免重复生成',
        'VALIDATION_ERROR',
        400
      );
    }

    if (!itemsIn || !Array.isArray(itemsIn) || !itemsIn.length) {
      return ResponseHandler.error(res, '订单数据格式不正确', 'VALIDATION_ERROR', 400);
    }

    const customerId = mapped.customer_id ?? orderData.customerId ?? orderData.customer_id;
    if (!customerId) {
      return ResponseHandler.error(res, '客户ID不能为空', 'VALIDATION_ERROR', 400);
    }

    const createdBy = req.user?.id;
    if (!createdBy) {
      return ResponseHandler.error(res, '缺少当前用户信息，无法创建销售订单', 'UNAUTHORIZED', 401);
    }

    const { financeConfig } = require('../../../../config/financeConfig');
    // 准备订单数据（DAO 约定 camel）
    const order = {
      orderNo: await generateSalesOrderNo(db.pool),
      customerId,
      quotationId: mapped.quotation_id ?? orderData.quotationId ?? null,
      contractCode: mapped.contract_code ?? orderData.contractCode ?? orderData.contract_code ?? '',
      totalAmount: mapped.total_amount ?? orderData.totalAmount ?? 0,
      taxRate: mapped.tax_rate ?? orderData.taxRate ?? financeConfig.get('tax.defaultVATRate', 0),
      taxAmount: mapped.tax_amount ?? orderData.taxAmount ?? 0,
      subtotal: mapped.subtotal ?? orderData.subtotal ?? 0,
      paymentTerms: mapped.payment_terms ?? orderData.paymentTerms ?? '',
      deliveryDate: mapped.delivery_date
        ? mapped.delivery_date
        : orderData.deliveryDate
          ? new Date(orderData.deliveryDate).toISOString().split('T')[0]
          : new Date().toISOString().split('T')[0],
      status: mapped.status || orderData.status || 'draft',
      remarks: mapped.remarks ?? orderData.remarks ?? '',
      createdBy,
    };

    // 明细统一为 snake 行后再取价（FieldMap 已规范化 unit_price / material_id）
    const normalizedItems = itemsIn.map((it) =>
      it.material_id != null || it.unit_price != null
        ? it
        : require('../../../../utils/sales/salesFieldMap').salesOrderItemMap.fromApi(it)
    );
    assertSalesLineQuantities(normalizedItems);
    await assertActiveSalesMaterials(db.pool, normalizedItems);

    // 处理订单项 - 支持自动从物料获取销售价格
    // 批量预查所有缺少单价的物料价格（消除 N+1）
    const allMaterialIds = normalizedItems
      .filter((i) => i.material_id && (!parseFloat(i.unit_price) || parseFloat(i.unit_price) <= 0))
      .map((i) => parseInt(i.material_id, 10))
      .filter((id) => !isNaN(id) && id > 0);
    let priceMap = new Map();
    if (allMaterialIds.length > 0) {
      const pricePh = allMaterialIds.map(() => '?').join(',');
      const [priceRows] = await db.pool.execute(
        `SELECT id, price FROM materials WHERE id IN (${pricePh})`,
        allMaterialIds
      );
      priceMap = new Map(priceRows.map((r) => [r.id, parseFloat(r.price) || 0]));
    }

    const items = [];
    for (let index = 0; index < normalizedItems.length; index++) {
      const item = normalizedItems[index];
      const quantity = parseFloat(item.quantity) || 0;
      let unit_price = parseFloat(item.unit_price) || 0;

      if (!item.material_id || item.material_id === null || item.material_id === '') {
        logger.error(`订单项 ${index + 1} 缺少物料ID:`, item);
        throw new Error(`订单项 ${index + 1} 未选择物料，请先选择有效物料`);
      }

      const materialId = parseInt(item.material_id, 10);
      if (isNaN(materialId) || materialId <= 0) {
        logger.error(`订单项 ${index + 1} 物料ID无效:`, item.material_id);
        throw new Error(`订单项 ${index + 1} 所选物料无效，请重新选择`);
      }

      if (quantity <= 0) {
        throw new Error(`订单项 ${index + 1} 的数量必须大于0`);
      }

      if (unit_price <= 0) {
        const cachedPrice = priceMap.get(materialId);
        if (cachedPrice && cachedPrice > 0) {
          unit_price = cachedPrice;
          logger.info(`订单项 ${index + 1} 自动引用物料销售价格: ${unit_price}`);
        }
      }

      if (unit_price <= 0) {
        const error = new Error(`第 ${index + 1} 行销售单价缺失，请先维护销售价格`);
        error.statusCode = 400;
        throw error;
      }

      const amount = Math.round(quantity * unit_price * 100) / 100;

      items.push({
        material_id: materialId,
        quantity,
        unit_price,
        amount,
        tax_percent:
          item.tax_percent !== undefined
            ? item.tax_percent
            : financeConfig.get('tax.defaultVATRate', 0),
        remark: item.remarks || item.remark || '',
      });
    }

    // 计算金额：不含税金额、税额、价税合计（使用整数化精度控制）
    const orderAmounts = calculateLines(items, {
      defaultTaxRate: order.taxRate || financeConfig.get('tax.defaultVATRate', 0),
    });
    items.splice(0, items.length, ...orderAmounts.items);
    order.taxRate =
      orderAmounts.subtotal > 0
        ? normalizeTaxRate(
            orderAmounts.items.reduce((sum, item) => sum + item.amount * item.tax_percent, 0) /
              orderAmounts.subtotal
          )
        : 0;
    order.subtotal = orderAmounts.subtotal;
    order.taxAmount = orderAmounts.taxAmount;
    order.totalAmount = orderAmounts.totalAmount;

    try {
      // 创建销售订单
      const result = await SalesDao.createSalesOrder(order, items);

      // 根据物料来源自动生成后续单据，并获取建议的订单状态
      // 使用统一的生成函数，传入用户信息
      const userInfo = getAuthenticatedUserInfo(req);
      const followUp = {};
      const suggestedStatus = await autoGenerateFollowUpDocuments(
        result.id,
        items,
        userInfo,
        followUp
      );
      result.followUp = followUp;

      // 如果有建议的状态且与当前状态不同，则更新订单状态
      if (suggestedStatus && suggestedStatus !== result.status) {
        await SalesDao.updateSalesOrderStatus(result.id, suggestedStatus);
        result.status = suggestedStatus;
      }

      await desensitizeDataForUser(result, req.user, 'view', req.userPermissions);
      ResponseHandler.success(
        res,
        result,
        followUp.status === 'failed' ? followUp.message : '创建成功',
        201
      );
    } catch (error) {
      logger.error('数据库操作错误:', error);
      ResponseHandler.error(
        res,
        error.message || '创建订单失败',
        error.code || 'SERVER_ERROR',
        error.statusCode || 500,
        error
      );
    }
  } catch (error) {
    logger.error('创建销售订单时出错:', error);
    ResponseHandler.error(
      res,
      error.message || '创建销售订单时出错',
      error.code || 'SERVER_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

const updateSalesOrder = async (req, res) => {
  let connection;
  let transactionStarted = false;
  try {
    const { id } = req.params;
    const rawBody = req.body || {};
    const revisionBody =
      Object.hasOwn(rawBody, 'workbenchRevision') || Object.hasOwn(rawBody, 'workbench_revision')
        ? rawBody
        : rawBody.order || {};
    const expectedRevision = Object.hasOwn(revisionBody, 'workbenchRevision')
      ? revisionBody.workbenchRevision
      : Object.hasOwn(revisionBody, 'workbench_revision')
        ? revisionBody.workbench_revision
        : undefined;
    const requestData = mapKeysToSnake(rawBody);

    // 兼容两种数据格式：
    // 1. { order, items } - 旧格式
    // 2. { customer_id, items, ... } - 新格式（前端直接发送整个对象）
    let order, items;

    if (requestData.order && requestData.items) {
      // 旧格式
      order = requestData.order;
      items = requestData.items;
    } else {
      // 新格式：从请求体中提取items和其他字段
      items = requestData.items || [];
      order = {
        customer_id: requestData.customer_id ?? requestData.customerId,
        contract_code: requestData.contract_code ?? requestData.contractCode ?? '',
        delivery_date: requestData.delivery_date ?? requestData.deliveryDate,
        order_date: requestData.order_date ?? requestData.orderDate,
        status: requestData.status,
        notes: requestData.notes ?? requestData.remarks ?? requestData.remark,
        remarks: requestData.remarks ?? requestData.remark ?? requestData.notes,
        payment_terms: requestData.payment_terms ?? requestData.paymentTerms,
      };
    }

    // 验证必需字段
    if (!order.customer_id) {
      return ResponseHandler.error(res, '客户ID不能为空', 'VALIDATION_ERROR', 400);
    }

    if (!items || items.length === 0) {
      return ResponseHandler.error(res, '订单明细不能为空', 'VALIDATION_ERROR', 400);
    }

    // 验证所有物料项都有material_id
    const invalidItems = items.filter((item) => !item.material_id);
    if (invalidItems.length > 0) {
      return ResponseHandler.error(
        res,
        `有 ${invalidItems.length} 个物料项未选择物料`,
        'VALIDATION_ERROR',
        400
      );
    }

    assertSalesOrderItemPrices(items);
    assertSalesLineQuantities(items);

    connection = await db.pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [orderRows] = await connection.execute(
      `SELECT id, order_no, status, is_locked, created_by
       FROM sales_orders
       WHERE id = ? AND deleted_at IS NULL
       FOR UPDATE`,
      [id]
    );
    if (orderRows.length === 0) {
      if (expectedRevision !== undefined) {
        assertWorkbenchRevision('sales-order', expectedRevision, null, []);
      }
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(res, '销售订单不存在', 'NOT_FOUND', 404);
    }

    const currentOrder = orderRows[0];
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.forbidden(res, 'No permission to modify this sales order');
    }

    if (expectedRevision !== undefined) {
      const [currentRows] = await connection.execute(
        `SELECT ${SALES_ORDER_COLUMNS} FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
        [id]
      );
      const [currentItems] = await connection.execute(
        `SELECT ${SALES_ORDER_ITEMS_COLUMNS} FROM sales_order_items WHERE order_id = ? ORDER BY id FOR UPDATE`,
        [id]
      );
      assertWorkbenchRevision(
        'sales-order',
        expectedRevision,
        currentRows[0] ?? null,
        currentItems
      );
    }

    assertSalesOrderEditable(currentOrder);
    await assertActiveSalesMaterials(connection, items);

    // Any active outbound document makes the order detail immutable. This
    // includes draft outbounds because their lines would otherwise go stale.
    const [outboundRows] = await connection.execute(
      `SELECT so.id, so.outbound_no, so.status
       FROM sales_outbound so
       WHERE so.deleted_at IS NULL
         AND so.status NOT IN ('cancelled', 'reversed')
         AND (
           so.order_id = ?
           OR EXISTS (
             SELECT 1
             FROM sales_outbound_items sobi
             WHERE sobi.outbound_id = so.id
               AND sobi.source_order_id = ?
           )
         )
       LIMIT 1`,
      [id, id]
    );
    if (outboundRows.length > 0) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(
        res,
        `订单已有${outboundRows[0].status === 'draft' ? '草稿' : '有效'}出库单 ${outboundRows[0].outbound_no || ''}，请先处理出库单后再编辑订单明细。`,
        'VALIDATION_ERROR',
        400
      );
    }

    const needsInventoryReconciliation = INVENTORY_RECONCILE_SALES_ORDER_STATUSES.includes(
      currentOrder.status
    );

    if (needsInventoryReconciliation) {
      await prepareGeneratedDocumentsForSalesOrderEdit(connection, id, currentOrder.order_no);
      await InventoryReservationService.releaseInventoryReservation(
        id,
        getAuthenticatedUserId(req),
        connection
      );
    }

    // Status is controlled by the order workflow and inventory reconciliation,
    // not by arbitrary values submitted by the edit form.
    order.status = currentOrder.status;

    // Keep the order update and reservation release in one transaction.
    let updatedOrder = await SalesDao.updateSalesOrder(id, order, items, connection);
    await connection.commit();
    transactionStarted = false;
    connection.release();
    connection = null;

    // Re-evaluate inventory-backed orders after their old reservations/plans
    // have been removed. This also permits deleting a line from a newly created
    // ready-to-ship order without leaving reservations for the deleted line.
    if (needsInventoryReconciliation || requestData.should_generate_plans) {
      const followUp = {};
      const savedRevision = updatedOrder.workbenchRevision;
      const guardedFollowUp =
        !!updatedOrder.workbenchRevisionSnapshot &&
        typeof savedRevision === 'string' &&
        /^[0-9a-f]{64}$/.test(savedRevision);
      const useFollowUpSnapshot = () => {
        const snapshot = followUp.workbenchRevisionSnapshot;
        if (!snapshot?.record || !Array.isArray(snapshot.rows)) return false;
        const { salesOrderMap } = require('../../../../utils/sales/salesFieldMap');
        updatedOrder = {
          ...salesOrderMap.toApi({ ...snapshot.record, items: snapshot.rows }),
          workbenchRevision: buildWorkbenchRevision('sales-order', snapshot.record, snapshot.rows),
          followUp,
        };
        Object.defineProperty(updatedOrder, 'workbenchRevisionSnapshot', { value: snapshot });
        return true;
      };
      try {
        logger.info(`编辑订单 ${id}，重新核对库存及后续单据`);
        const userInfo = getAuthenticatedUserInfo(req);

        const suggestedStatus = guardedFollowUp
          ? await autoGenerateFollowUpDocuments(id, items, userInfo, followUp, {
              workbenchRevision: savedRevision,
            })
          : await autoGenerateFollowUpDocuments(id, items, userInfo, followUp);
        updatedOrder.followUp = followUp;
        if (guardedFollowUp) {
          if (!useFollowUpSnapshot() && !['failed', 'superseded'].includes(followUp.status)) {
            Object.assign(followUp, {
              status: 'failed',
              code: 'FOLLOW_UP_GENERATION_FAILED',
              message: '订单已保存，但备货结果未返回完整单据，请重新读取最新明细核对。',
            });
          }
        } else if (suggestedStatus && suggestedStatus !== updatedOrder.status) {
          await SalesDao.updateSalesOrderStatus(id, suggestedStatus);
          updatedOrder.status = suggestedStatus;
        }

        logger.info(`订单 ${id} 的库存及生产/采购状态已重新计算: ${updatedOrder.status}`);
      } catch (planError) {
        logger.error('重新生成生产/采购计划失败:', planError);
        Object.assign(followUp, {
          status: 'failed',
          code: 'FOLLOW_UP_GENERATION_FAILED',
          message: `订单已保存，但备货处理失败：${planError.message}`,
        });
        updatedOrder.followUp = followUp;
        if (guardedFollowUp) {
          useFollowUpSnapshot();
        } else {
          updatedOrder.status = 'shortage';
          await SalesDao.updateSalesOrderStatus(id, 'shortage');
        }
      }
    }

    await desensitizeDataForUser(updatedOrder, req.user, 'view', req.userPermissions);
    ResponseHandler.success(
      res,
      updatedOrder,
      ['failed', 'superseded'].includes(updatedOrder.followUp?.status)
        ? updatedOrder.followUp.message
        : '订单更新成功'
    );
  } catch (error) {
    if (connection && transactionStarted) {
      await connection.rollback().catch(() => {});
    }
    logger.error('更新销售订单失败:', error);
    ResponseHandler.error(
      res,
      error.message || '更新销售订单失败',
      error.code || 'SERVER_ERROR',
      error.statusCode || 500,
      error
    );
  } finally {
    if (connection) connection.release();
  }
};

// 添加删除订单功能
const deleteSalesOrder = async (req, res) => {
  let connection;
  try {
    const { id } = req.params;

    connection = await getConnection();
    await connection.beginTransaction();

    // 1. 查询订单当前状态
    const [orderResult] = await connection.query(
      'SELECT id, order_no, status FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (orderResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '销售订单不存在');
    }

    const order = orderResult[0];
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to delete this sales order');
    }

    // 2. 仅允许删除草稿(draft)和待审核(pending)状态的订单
    const deletableStatuses = ['draft', 'pending'];
    if (!deletableStatuses.includes(order.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `无法删除状态为"${order.status}"的订单。仅草稿和待审核状态的订单可以删除。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 3. 检查是否存在关联的出库单
    const [outboundCheck] = await connection.query(
      'SELECT COUNT(*) as count FROM sales_outbound WHERE order_id = ? AND deleted_at IS NULL',
      [id]
    );
    if (outboundCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${outboundCheck[0].count} 条关联出库单，无法删除。请先删除相关出库单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 4. 检查是否存在关联的退货单
    const [returnCheck] = await connection.query(
      'SELECT COUNT(*) as count FROM sales_returns WHERE order_id = ? AND deleted_at IS NULL',
      [id]
    );
    if (returnCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${returnCheck[0].count} 条关联退货单，无法删除。请先处理相关退货单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 5. 检查是否存在关联的换货单
    const [exchangeCheck] = await connection.query(
      'SELECT COUNT(*) as count FROM sales_exchanges WHERE order_id = ? AND deleted_at IS NULL',
      [id]
    );
    if (exchangeCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${exchangeCheck[0].count} 条关联换货单，无法删除。请先处理相关换货单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 6. 删除前释放可能残留的 active 预留（draft/pending 通常无预留，防御性清理）
    await InventoryReservationService.releaseInventoryReservation(
      id,
      getAuthenticatedUserId(req),
      connection
    );

    // 7. 安全删除：先删除明细，再软删除主表
    await connection.query('DELETE FROM sales_order_items WHERE order_id = ?', [id]);
    // ✅ 软删除替代硬删除
    await softDelete(connection, 'sales_orders', 'id', id);

    await connection.commit();

    logger.info(`✅ 销售订单 ${order.order_no} (ID: ${id}) 已安全删除，原状态: ${order.status}`);

    return ResponseHandler.success(res, {
      message: '销售订单删除成功',
      id: parseInt(id),
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    logger.error('删除销售订单失败:', error);
    ResponseHandler.error(res, '删除销售订单失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

module.exports = {
  updateOrderStatus,
  createSalesOrder,
  updateSalesOrder,
  deleteSalesOrder,
};
