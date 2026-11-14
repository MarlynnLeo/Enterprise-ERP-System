const { ResponseHandler } = require('../../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../../utils/fieldMap');
const { logger } = require('../../../../utils/logger');
const db = require('../../../../config/db');
const InventoryReservationService = require('../../../../services/InventoryReservationService');
const ExcelJS = require('exceljs');
const { softDelete } = require('../../../../utils/softDelete');
const { getAuthenticatedUserId } = require('../../../../utils/authContext');
const ScopeGuard = require('../../../../authorization/ScopeGuard');
const { generateSalesOrderNo } = require('../salesShared');
const { generateProductionAndPurchasePlans } = require('../salesPackingController');
const { canAccessSalesOrder, getAuthenticatedUserInfo } = require('./shared');

// 添加总体销售统计数据接口
const lockOrder = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { lock_reason } = mapKeysToSnake(req.body || {});
    const userId = getAuthenticatedUserId(req);

    // 检查订单是否存在
    const [orderResult] = await connection.execute(
      'SELECT id, order_no, customer_id, quotation_id, contract_code, total_amount, payment_terms, delivery_date, status, invoice_status, remarks, created_by, created_at, updated_at, is_locked, locked_at, locked_by, lock_reason, tax_rate, tax_amount, subtotal, deleted_at FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (orderResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResult[0];

    // 检查订单是否已经锁定
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to lock this sales order');
    }

    if (order.is_locked) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单已经锁定，无法重复锁定', 'VALIDATION_ERROR', 400);
    }

    // 检查订单状态是否允许锁定 - 只允许生产中和采购中的订单锁定
    const allowedStatuses = ['in_production', 'in_procurement'];

    if (!allowedStatuses.includes(order.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `订单状态为"${order.status}"，不允许锁定。只有"生产中"和"采购中"的订单才能锁定库存。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 获取订单物料项
    const [itemsResult] = await connection.execute(
      'SELECT id, order_id, material_id, quantity, unit_price, amount, tax_percent, remark, product_code, product_specs FROM sales_order_items WHERE order_id = ?',
      [id]
    );

    // 预留库存
    const reservationResult = await InventoryReservationService.reserveInventoryForOrder(
      id,
      order.order_no,
      itemsResult,
      userId,
      connection
    );

    if (!reservationResult.success) {
      await connection.rollback();
      logger.warn(
        '🔒 锁定订单失败 - 库存不足详情:',
        JSON.stringify({
          orderId: id,
          insufficientItems: reservationResult.insufficientItems,
          reservations: reservationResult.reservations,
        })
      );
      return ResponseHandler.error(res, '库存不足，无法锁定订单', 'VALIDATION_ERROR', 400);
    }

    // 更新订单锁定状态
    await connection.execute(
      `
      UPDATE sales_orders
      SET is_locked = TRUE, locked_at = NOW(), locked_by = ?, lock_reason = ?, updated_at = NOW()
      WHERE id = ? AND deleted_at IS NULL
        `,
      [userId, lock_reason || '手动锁定', id]
    );

    await connection.commit();

    // 返回详细的锁定结果
    return ResponseHandler.success(res, {
      success: reservationResult.success,
      message: reservationResult.fullSuccess ? '订单锁定成功' : '订单部分锁定成功',
      data: {
        orderId: id,
        fullSuccess: reservationResult.fullSuccess,
        partialSuccess: reservationResult.partialSuccess,
        reservations: reservationResult.reservations,
        insufficientItems: reservationResult.insufficientItems,
      },
    });
  } catch (error) {
    await connection.rollback();
    logger.error('锁定订单失败:', error);
    ResponseHandler.error(res, '锁定订单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 解锁销售订单
 * @param {Object} req - 请求对象
 * @param {Object} res - 响应对象
 */
const unlockOrder = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const userId = getAuthenticatedUserId(req);

    // 检查订单是否存在
    const [orderResult] = await connection.execute(
      'SELECT id, order_no, customer_id, quotation_id, contract_code, total_amount, payment_terms, delivery_date, status, invoice_status, remarks, created_by, created_at, updated_at, is_locked, locked_at, locked_by, lock_reason, tax_rate, tax_amount, subtotal, deleted_at FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (orderResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResult[0];

    // 检查订单是否已经锁定
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to unlock this sales order');
    }

    if (!order.is_locked) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单未锁定，无需解锁', 'VALIDATION_ERROR', 400);
    }

    // 释放库存预留
    const releaseResult = await InventoryReservationService.releaseInventoryReservation(
      id,
      userId,
      connection
    );

    // 更新订单锁定状态
    await connection.execute(
      `
      UPDATE sales_orders
      SET is_locked = FALSE, locked_at = NULL, locked_by = NULL, lock_reason = NULL, updated_at = NOW()
      WHERE id = ? AND deleted_at IS NULL
        `,
      [id]
    );

    await connection.commit();

    return ResponseHandler.success(
      res,
      {
        orderId: id,
        releaseResult: releaseResult,
      },
      '订单解锁成功'
    );
  } catch (error) {
    await connection.rollback();
    logger.error('解锁订单失败:', error);
    ResponseHandler.error(res, '解锁订单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取订单锁定状态和预留信息
 * @param {Object} req - 请求对象
 * @param {Object} res - 响应对象
 */
const getOrderLockStatus = async (req, res) => {
  try {
    const { id } = req.params;

    // 获取订单锁定信息
    const [orderResult] = await db.pool.execute(
      `
      SELECT so.*, COALESCE(NULLIF(TRIM(u.real_name), ''), u.username) as locked_by_name
      FROM sales_orders so
      LEFT JOIN users u ON so.locked_by = u.id
      WHERE so.id = ? AND so.deleted_at IS NULL
        `,
      [id]
    );

    if (orderResult.length === 0) {
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResult[0];

    // 获取预留信息
    const reservations = await InventoryReservationService.getOrderReservations(id);

    return ResponseHandler.success(res, {
      orderId: id,
      isLocked: order.is_locked,
      lockedAt: order.locked_at,
      lockedBy: order.locked_by,
      lockedByName: order.locked_by_name,
      lockReason: order.lock_reason,
      reservations: reservations,
    });
  } catch (error) {
    logger.error('获取订单锁定状态失败:', error);
    ResponseHandler.error(res, '获取订单锁定状态失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取装箱单列表
 */
const exportOrders = async (req, res) => {
  try {
    const { search = '', status = '', startDate = '', endDate = '' } = req.body;

    const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'sales_order_owner_scope',
      accessMode: 'read',
    });

    // 构建查询条件
    let whereClause = 'WHERE so.deleted_at IS NULL';
    const params = [];

    if (search) {
      whereClause += ' AND (so.order_no LIKE ? OR c.name LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }

    if (status) {
      whereClause += ' AND so.status = ?';
      params.push(status);
    }

    if (startDate) {
      whereClause += ' AND DATE(so.created_at) >= ?';
      params.push(startDate);
    }

    if (endDate) {
      whereClause += ' AND DATE(so.created_at) <= ?';
      params.push(endDate);
    }

    whereClause += scopeClause.where;
    params.push(...scopeClause.params);

    const connection = await db.pool.getConnection();

    try {
      // 获取订单数据
      const [orders] = await connection.query(
        `
      SELECT
      so.order_no as '订单编号',
        c.name as '客户名称',
        DATE(so.created_at) as '订单日期',
        so.delivery_date as '交货日期',
        so.total_amount as '订单金额',
        CASE so.status
            WHEN 'draft' THEN '草稿'
            WHEN 'confirmed' THEN '已确认'
            WHEN 'in_production' THEN '生产中'
            WHEN 'completed' THEN '已完成'
            WHEN 'cancelled' THEN '已取消'
            ELSE so.status
      END as '订单状态',
        so.remarks as '备注',
        so.created_at as '创建时间'
        FROM sales_orders so
        LEFT JOIN customers c ON so.customer_id = c.id
        ${scopeClause.join}
        ${whereClause}
        ORDER BY so.created_at DESC
        LIMIT 1000
      `,
        params
      );

      // 使用 ExcelJS 创建Excel文件
      const ExcelJS = require('exceljs');
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('销售订单');

      // 设置列，注意 key 必须与 SQL 查询的 AS 别名完全一致
      worksheet.columns = [
        { header: '订单编号', key: '订单编号', width: 20 },
        { header: '客户名称', key: '客户名称', width: 25 },
        { header: '订单日期', key: '订单日期', width: 15 },
        { header: '交货日期', key: '交货日期', width: 15 },
        { header: '订单金额', key: '订单金额', width: 15 },
        { header: '订单状态', key: '订单状态', width: 15 },
        { header: '备注', key: '备注', width: 30 },
        { header: '创建时间', key: '创建时间', width: 20 },
      ];

      // 添加数据行
      orders.forEach((order) => {
        worksheet.addRow(order);
      });

      // 生成Excel文件
      const excelBuffer = await workbook.xlsx.writeBuffer();

      // 设置响应头
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      const filename = `sales_orders_${new Date().toISOString().slice(0, 10)}.xlsx`;
      res.setHeader(
        'Content-Disposition',
        `attachment; filename = "${filename}"; filename *= UTF - 8''${encodeURIComponent('销售订单_' + new Date().toISOString().slice(0, 10) + '.xlsx')} `
      );

      res.send(excelBuffer);
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('导出销售订单失败:', error);
    ResponseHandler.error(res, '导出销售订单失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 导入销售订单
 */
const importOrders = async (req, res) => {
  try {
    // 记录当前用户信息
    logger.info('📥 导入订单 - 当前用户信息:', {
      id: req.user?.id,
      username: req.user?.username,
      real_name: req.user?.real_name,
    });

    if (!req.file) {
      return ResponseHandler.error(res, '请选择要导入的文件', 'VALIDATION_ERROR', 400);
    }

    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(req.file.buffer);

    const worksheet = workbook.worksheets[0];
    const data = [];
    const headers = [];

    worksheet.getRow(1).eachCell((cell, colNumber) => {
      headers[colNumber - 1] = cell.value;
    });

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // 跳过表头
      const rowData = {};
      row.eachCell((cell, colNumber) => {
        rowData[headers[colNumber - 1]] = cell.value;
      });
      data.push(rowData);
    });

    if (!data || data.length === 0) {
      return ResponseHandler.error(res, '导入文件为空或格式不正确', 'VALIDATION_ERROR', 400);
    }

    const connection = await db.pool.getConnection();
    let successCount = 0;
    let errorCount = 0;
    const errors = [];
    const warnings = [];

    try {
      await connection.beginTransaction();

      // 按客户+合同编码分组处理订单
      const ordersByCustomer = {};

      // 先验证所有数据并按客户+合同编码分组
      for (let i = 0; i < data.length; i++) {
        const row = data[i];
        const rowNum = i + 2;

        try {
          // 验证必填字段
          if (!row['客户编码']) {
            errors.push(`第${rowNum} 行: 客户编码为必填项`);
            errorCount++;
            continue;
          }

          // 验证产品信息（编码或规格至少填一个）
          if (!row['产品编码'] && !row['产品规格']) {
            errors.push(`第${rowNum} 行: 产品编码或产品规格至少填写一个`);
            errorCount++;
            continue;
          }

          // 验证数量
          const quantity = parseFloat(row['数量']) || 0;
          if (!Number.isSafeInteger(quantity) || quantity <= 0) {
            errors.push(`第${rowNum} 行: 数量必须为正整数`);
            errorCount++;
            continue;
          }

          // 单价可以为空，默认为0
          const unitPrice = parseFloat(row['单价']) || 0;

          // 按客户编码+合同编码分组（不同客户或不同合同的订单分开）
          const customerCode = row['客户编码'];
          const contractCode = row['合同编码'] || '';
          const groupKey = `${customerCode}_${contractCode} `;

          if (!ordersByCustomer[groupKey]) {
            // 处理交货日期
            let deliveryDate;
            if (row['交货日期']) {
              // 如果Excel中填写了交货日期，就使用表格中的日期
              const originalDate = new Date(row['交货日期']);
              deliveryDate = originalDate.toISOString().split('T')[0];
            } else {
              // 如果Excel中没有填写交货日期，默认使用当前日期+21天（3周）
              const defaultDate = new Date();
              defaultDate.setDate(defaultDate.getDate() + 21);
              deliveryDate = defaultDate.toISOString().split('T')[0];
            }

            ordersByCustomer[groupKey] = {
              customerCode: customerCode,
              contractCode: contractCode,
              deliveryDate: deliveryDate,
              remarks: row['备注'] || '',
              items: [],
            };
          }

          // 添加订单明细
          ordersByCustomer[groupKey].items.push({
            productCode: row['产品编码'] || '',
            productSpecs: row['产品规格'] || '',
            quantity: quantity,
            unitPrice: unitPrice, // 可以为0
            amount: require('../../../../utils/money').lineAmount(quantity, unitPrice),
            remark: row['备注'] || '', // 添加产品级别的备注
            rowNum: rowNum,
          });
        } catch (error) {
          logger.error(`验证第${rowNum} 行数据失败: `, error);
          errors.push(`第${rowNum} 行: ${error.message} `);
          errorCount++;
        }
      }

      // 处理每个分组的订单（按客户+合同编码分组）
      for (const [, orderData] of Object.entries(ordersByCustomer)) {
        try {
          // 通过客户编码查找客户ID
          const [customers] = await connection.query(
            'SELECT id FROM customers WHERE code = ? AND deleted_at IS NULL',
            [orderData.customerCode]
          );

          if (customers.length === 0) {
            // 标记该客户的所有行为错误
            orderData.items.forEach((item) => {
              errors.push(
                `第${item.rowNum} 行: 找不到客户编码"${orderData.customerCode}"，请确认客户编码是否正确`
              );
              errorCount++;
            });
            continue;
          }

          // 计算订单总金额
          const totalAmount = require('../../../../utils/money').sumMoney(
            orderData.items.map((item) => item.amount)
          );

          // 生成订单编号
          const orderNo = await generateSalesOrderNo(connection);

          // 插入销售订单主记录
          const [orderResult] = await connection.query(
            `
            INSERT INTO sales_orders(
          order_no, customer_id, contract_code, delivery_date,
          total_amount, subtotal, tax_amount, tax_rate, status, remarks, created_by, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NOW())
          `,
            [
              orderNo,
              customers[0].id,
              orderData.contractCode,
              orderData.deliveryDate,
              totalAmount,
              totalAmount,
              'draft',
              orderData.remarks,
              getAuthenticatedUserId(req),
            ]
          );

          const orderId = orderResult.insertId;

          // 插入订单明细
          for (const item of orderData.items) {
            let materialId = null;
            const productCodeForStorage = item.productCode || '';
            const productSpecsForStorage = item.productSpecs || '';

            // 根据产品编码或规格查找物料
            if (item.productCode) {
              const [materials] = await connection.query(
                'SELECT id FROM materials WHERE code = ?',
                [item.productCode]
              );
              if (materials.length > 0) {
                materialId = materials[0].id;
                logger.info(`✅ 找到物料: 编码 = ${item.productCode}, ID = ${materialId} `);
              } else {
                logger.warn(`⚠️ 未找到产品编码 ${item.productCode} 对应的物料，将自动创建物料记录`);

                // 获取默认的物料来源ID（外购）
                const [defaultSource] = await connection.query(`
                  SELECT id FROM material_sources WHERE type = 'external' AND status = 1 ORDER BY sort LIMIT 1
        `);
                const defaultSourceId = defaultSource.length > 0 ? defaultSource[0].id : null;

                // 自动创建物料记录（名称和规格使用产品编码，设置默认物料来源）
                const [createResult] = await connection.query(
                  `
                  INSERT INTO materials(name, specs, material_source_id, created_at, updated_at)
      VALUES(?, ?, ?, NOW(), NOW())
                `,
                  [item.productCode, item.productCode, defaultSourceId]
                );

                materialId = createResult.insertId;
                logger.info(
                  `✅ 已自动创建物料: ID = ${materialId}, 名称 = ${item.productCode}, 规格 = ${item.productCode}, 物料来源ID = ${defaultSourceId || '未设置'} `
                );
              }
            } else if (item.productSpecs) {
              const [materials] = await connection.query(
                'SELECT id FROM materials WHERE specs = ?',
                [item.productSpecs]
              );
              if (materials.length > 0) {
                materialId = materials[0].id;
                logger.info(`✅ 找到物料: 规格 = ${item.productSpecs}, ID = ${materialId} `);
              } else {
                logger.warn(
                  `⚠️ 未找到产品规格 ${item.productSpecs} 对应的物料，将自动创建物料记录`
                );

                // 获取默认的物料来源ID（外购）
                const [defaultSource] = await connection.query(`
                  SELECT id FROM material_sources WHERE type = 'external' AND status = 1 ORDER BY sort LIMIT 1
        `);
                const defaultSourceId = defaultSource.length > 0 ? defaultSource[0].id : null;

                // 自动创建物料记录（名称和规格使用产品规格，设置默认物料来源）
                const [createResult] = await connection.query(
                  `
                  INSERT INTO materials(name, specs, material_source_id, created_at, updated_at)
      VALUES(?, ?, ?, NOW(), NOW())
                `,
                  [item.productSpecs, item.productSpecs, defaultSourceId]
                );

                materialId = createResult.insertId;
                logger.info(
                  `✅ 已自动创建物料: ID = ${materialId}, 名称 = ${item.productSpecs}, 规格 = ${item.productSpecs}, 物料来源ID = ${defaultSourceId || '未设置'} `
                );
              }
            }

            // 如果仍然没有物料ID（既没有编码也没有规格），记录警告
            if (!materialId) {
              logger.warn(
                `📝 订单明细暂无物料ID：产品编码 = ${productCodeForStorage || '无'}，产品规格 = ${productSpecsForStorage || '无'}，数量 = ${item.quantity}，单价 = ${item.unitPrice} `
              );
            }

            // 插入订单明细（允许material_id为NULL）
            await connection.query(
              `
              INSERT INTO sales_order_items(
        order_id, material_id, quantity, unit_price, amount, remark, product_code, product_specs
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
            `,
              [
                orderId,
                materialId, // 可以为NULL
                item.quantity,
                item.unitPrice,
                item.amount,
                item.remark || '',
                productCodeForStorage,
                productSpecsForStorage,
              ]
            );
          }

          // 导入完成后立即进行库存检查并设置正确状态
          logger.info(`🔍 导入订单后进行库存检查 - 订单ID: ${orderId}, 订单号: ${orderNo} `);

          // 获取订单明细进行库存检查
          const [orderItems] = await connection.execute(
            `SELECT soi.*, m.name as material_name, m.code as material_code, ms.type as source_type
             FROM sales_order_items soi
             LEFT JOIN materials m ON soi.material_id = m.id
             LEFT JOIN material_sources ms ON m.material_source_id = ms.id
             WHERE soi.order_id = ? `,
            [orderId]
          );

          // 如果订单没有任何明细项（这种情况理论上不应该发生，因为我们刚刚插入了明细）
          if (orderItems.length === 0) {
            // ✅ 软删除替代硬删除
            await softDelete(connection, 'sales_orders', 'id', orderId);
            const errorMsg = `订单 ${orderNo} 没有明细项，已删除`;
            logger.error(errorMsg);
            errors.push(errorMsg);
            errorCount++;
            continue; // 跳过这个订单
          }

          logger.info(`✅ 订单 ${orderNo} 共有 ${orderItems.length} 个明细项`);

          if (orderItems.length > 0) {
            const insufficientItems = [];
            let hasIncompleteMaterial = false; // 标记是否有物料信息不完整

            for (const item of orderItems) {
              if (item.material_id) {
                // 验证物料信息是否完整
                const [materialInfo] = await connection.execute(
                  'SELECT code, category_id, unit_id, material_source_id FROM materials WHERE id = ?',
                  [item.material_id]
                );

                if (materialInfo.length > 0) {
                  const material = materialInfo[0];
                  const isComplete =
                    material.code &&
                    material.category_id &&
                    material.unit_id &&
                    material.material_source_id;

                  if (!isComplete) {
                    hasIncompleteMaterial = true;
                    logger.warn(
                      `⚠️  物料信息不完整: ${item.material_name} (编码: ${
                        material.code || '无'
                      }, 分类:${material.category_id || '无'}, 单位:${material.unit_id || '无'}, 来源:${material.material_source_id || '无'})`
                    );
                    continue; // 跳过此物料，不检查库存
                  }
                }

                // 检查库存
                const [stockResult] = await connection.execute(
                  `SELECT COALESCE(SUM(current_quantity), 0) as current_quantity
                   FROM v_batch_stock
                   WHERE material_id = ? `,
                  [item.material_id]
                );

                const currentStock = parseFloat(stockResult[0]?.current_quantity || 0);
                const requiredQuantity = parseFloat(item.quantity);

                logger.info(
                  `📦 物料 ${item.material_name} (${item.material_code}): 需要${requiredQuantity}, 库存${currentStock} `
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
                    `❌ 库存不足: ${item.material_name}, 缺少${requiredQuantity - currentStock} `
                  );
                } else {
                  logger.info(`✅ 库存充足: ${item.material_name} `);
                }
              }
            }

            // 根据库存检查结果设置正确状态
            let finalStatus = 'draft';

            // 如果有物料信息不完整，保持草稿状态
            if (hasIncompleteMaterial) {
              finalStatus = 'draft';
              logger.warn(
                `⚠️  订单 ${orderNo} 包含物料信息不完整的明细，状态设置为: draft，请补充物料信息后再确认订单`
              );
            } else if (insufficientItems.length > 0) {
              logger.info(`⚠️  发现 ${insufficientItems.length} 个物料库存不足`);

              // 自动生成生产计划或采购申请
              try {
                await generateProductionAndPurchasePlans(
                  connection,
                  orderId,
                  insufficientItems,
                  getAuthenticatedUserInfo(req)
                );

                // 根据物料来源类型决定状态
                const hasInternal = insufficientItems.some(
                  (item) => item.source_type === 'internal'
                );
                const hasExternal = insufficientItems.some(
                  (item) => item.source_type === 'external'
                );

                if (hasInternal) {
                  finalStatus = 'in_production';
                  logger.info(`🔄 状态设置为: ${finalStatus} (因有自产物料库存不足)`);
                } else if (hasExternal) {
                  finalStatus = 'in_procurement';
                  logger.info(`🔄 状态设置为: ${finalStatus} (因有外购物料库存不足)`);
                }
              } catch (planError) {
                logger.error('自动生成生产计划/采购申请失败:', planError);
                finalStatus = 'shortage';
                warnings.push(`订单 ${orderNo} 已导入，但备货处理失败：${planError.message}`);
              }
            } else {
              // 库存充足，可以直接发货
              finalStatus = 'ready_to_ship';
              logger.info(`🔄 状态设置为: ${finalStatus} (库存充足)`);
            }

            // 更新订单状态
            await connection.execute(
              'UPDATE sales_orders SET status = ?, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL',
              [finalStatus, orderId]
            );

            logger.info(`✅ 订单 ${orderNo} 状态已设置为: ${finalStatus} `);
          }

          successCount += orderData.items.length;
        } catch (error) {
          logger.error(
            `处理客户编码"${orderData.customerCode}"、合同编码"${orderData.contractCode}"的订单失败: `,
            error
          );
          // 标记该分组的所有行为错误
          orderData.items.forEach((item) => {
            errors.push(`第${item.rowNum} 行: ${error.message} `);
            errorCount++;
          });
        }
      }

      await connection.commit();

      return ResponseHandler.success(
        res,
        {
          successCount,
          errorCount,
          errors: errors.slice(0, 10), // 只返回前10个错误
          warnings,
        },
        `导入完成，成功${successCount} 条，失败${errorCount} 条`
      );
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('导入销售订单失败:', error);
    ResponseHandler.error(res, '导入销售订单失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 下载销售订单导入模板
 */
const downloadOrderTemplate = async (req, res) => {
  try {
    logger.info('收到销售订单导入模板下载请求');

    // 准备模板数据
    const templateData = [
      {
        客户编码: 'C001',
        合同编码: 'HT2025001',
        产品编码: 'PROD001',
        产品规格: '10*20*30mm',
        数量: 10,
        单价: 100,
        交货日期: '2025-09-15',
        订单金额: 1000,
        备注: '示例订单备注',
      },
      {
        客户编码: 'C001',
        合同编码: 'HT2025001',
        产品编码: '',
        产品规格: '不锈钢板材 厚度5mm',
        数量: 5,
        单价: 200,
        交货日期: '2025-09-15',
        订单金额: 1000,
        备注: '可以只填产品编码或产品规格',
      },
    ];

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('销售订单导入模板');

    worksheet.columns = [
      { header: '客户编码', key: '客户编码', width: 15 },
      { header: '合同编码', key: '合同编码', width: 15 },
      { header: '产品编码', key: '产品编码', width: 15 },
      { header: '产品规格', key: '产品规格', width: 25 },
      { header: '数量', key: '数量', width: 10 },
      { header: '单价', key: '单价', width: 12 },
      { header: '交货日期', key: '交货日期', width: 15 },
      { header: '订单金额', key: '订单金额', width: 15 },
      { header: '备注', key: '备注', width: 30 },
    ];
    worksheet.addRows(templateData);

    const excelBuffer = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    const filename = 'sales_order_import_template.xlsx';
    res.setHeader(
      'Content-Disposition',
      `attachment; filename = "${filename}"; filename *= UTF - 8''${encodeURIComponent('销售订单导入模板.xlsx')} `
    );

    logger.info('销售订单导入模板下载成功，文件大小:', excelBuffer.length);
    res.send(excelBuffer);
  } catch (error) {
    logger.error('下载销售订单导入模板失败:', error);
    ResponseHandler.error(res, '下载销售订单导入模板失败', 'SERVER_ERROR', 500, error);
  }
};

module.exports = {
  lockOrder,
  unlockOrder,
  getOrderLockStatus,
  exportOrders,
  importOrders,
  downloadOrderTemplate,
};
