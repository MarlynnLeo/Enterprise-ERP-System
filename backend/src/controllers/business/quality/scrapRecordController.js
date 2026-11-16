/**
 * 报废记录管理控制器
 * @description 处理报废记录的CRUD操作、审批流程、成本核算等
 */

const { logger } = require('../../../utils/logger');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const db = require('../../../config/db');
const pool = db.pool;
const QualityIntegrationService = require('../../../services/business/QualityIntegrationService');
const InboundTransactionService = require('../../../services/business/InboundTransactionService');
const DomainEventService = require('../../../services/business/DomainEventService');
const businessConfig = require('../../../config/businessConfig');
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const { getRequestActorLabel } = require('../../../utils/userUtils');

// 从统一配置获取状态常量
const STATUS = {
  SCRAP: businessConfig.status.scrap,
};

function resolveErrorStatus(error) {
  return Number(error?.httpStatus || error?.statusCode) || 500;
}

function sendControllerError(res, fallbackMessage, error) {
  const status = resolveErrorStatus(error);
  const code = error?.errorCode || error?.code || (status < 500 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
  const message = status < 500 && error?.message ? error.message : fallbackMessage;
  return ResponseHandler.error(res, message, code, status, error);
}

/**
 * 统一报废完成闭环处理（completeScrap 与 updateStatus('completed') 共用）：
 * 1) 写完成状态与报废成本
 * 2) 在库物料扣减库存；首检/过程/终检/来料未入库不良跳过良品库扣减
 * 3) 记录质量损失成本
 * 4) 若属于生产任务检验闭环，检查并推进任务/计划完工或解锁终检
 */
async function executeScrapCompletion(connection, record, effectiveCost) {
  await connection.query(
    `UPDATE scrap_records
        SET scrap_cost = ?, status = 'completed', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
    [effectiveCost, record.id]
  );

  const inventoryResult = await QualityIntegrationService.handleScrapInventory(record, connection);
  await QualityIntegrationService.recordQualityCost(
    {
      costType: 'scrap',
      referenceNo: record.scrap_no,
      materialCode: record.material_code,
      quantity: record.quantity,
      cost: effectiveCost,
      operator: record.created_by,
    },
    connection
  );

  let completionSync = { taskCompleted: false, eventId: null };
  if (inventoryResult?.taskId) {
    completionSync = await InboundTransactionService.syncProductionCompletionFromScrap(
      connection,
      inventoryResult.taskId
    );
  }
  return { inventoryResult, completionSync };
}

function dispatchDeferredEvent(eventId) {
  if (!eventId) return;
  setImmediate(() => {
    try {
      DomainEventService.dispatchSoon(eventId);
    } catch (err) {
      logger.warn(`报废闭环后派发完工事件失败: ${err.message}`);
    }
  });
}

/**
 * 获取报废记录列表
 */
const getScrapRecords = async (req, res) => {
  try {
    const {
      page = 1,
      pageSize = 10,
      scrapNo,
      ncpNo,
      materialCode,
      status,
      startDate,
      endDate,
    } = req.query;

    const pagination = parsePagination(page, pageSize, {
      defaultPageSize: 10,
      maxPageSize: 100,
    });

    const whereConditions = [];
    const queryParams = [];

    if (scrapNo) {
      whereConditions.push('sr.scrap_no LIKE ?');
      queryParams.push(`%${scrapNo}%`);
    }

    if (ncpNo) {
      whereConditions.push('sr.ncp_no LIKE ?');
      queryParams.push(`%${ncpNo}%`);
    }

    if (materialCode) {
      whereConditions.push('sr.material_code LIKE ?');
      queryParams.push(`%${materialCode}%`);
    }

    if (status) {
      whereConditions.push('sr.status = ?');
      queryParams.push(status);
    }

    if (startDate) {
      whereConditions.push('sr.created_at >= ?');
      queryParams.push(startDate);
    }

    if (endDate) {
      whereConditions.push('sr.created_at <= ?');
      queryParams.push(`${endDate} 23:59:59`);
    }

    const whereClause = whereConditions.length > 0 ? 'WHERE ' + whereConditions.join(' AND ') : '';

    // 查询总数
    const countQuery = `
      SELECT COUNT(*) as total
      FROM scrap_records sr
      ${whereClause}
    `;
    const [countResult] = await pool.query(countQuery, queryParams);
    const total = countResult[0].total;

    // 查询列表数据
    const dataQuery = appendPaginationSQL(
      `
      SELECT
        sr.*,
        ncp.inspection_no,
        ncp.defect_description,
        m.specs as material_specs
      FROM scrap_records sr
      LEFT JOIN nonconforming_products ncp ON sr.ncp_id = ncp.id
      LEFT JOIN materials m ON COALESCE(sr.material_id, ncp.material_id) = m.id
      ${whereClause}
      ORDER BY sr.created_at DESC
    `,
      pagination.limit,
      pagination.offset
    );
    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const [rows] = await pool.query(dataQuery, queryParams);

    return ResponseHandler.success(
      res,
      {
        data: rows,
        pagination: {
          total,
          current: pagination.page,
          pageSize: pagination.pageSize,
        },
      },
      '获取报废记录列表成功'
    );
  } catch (error) {
    logger.error('获取报废记录列表失败:', error);
    return ResponseHandler.error(res, '获取报废记录列表失败', 'OPERATION_ERROR', 500, error);
  }
};

/**
 * 获取报废记录详情
 */
const getScrapRecordById = async (req, res) => {
  try {
    const { id } = req.params;

    const query = `
      SELECT
        sr.*,
        ncp.inspection_no,
        ncp.inspection_id,
        ncp.defect_description,
        ncp.quantity as defect_quantity,
        m.specs as material_specs
      FROM scrap_records sr
      LEFT JOIN nonconforming_products ncp ON sr.ncp_id = ncp.id
      LEFT JOIN materials m ON COALESCE(sr.material_id, ncp.material_id) = m.id
      WHERE sr.id = ?
    `;

    const [rows] = await pool.query(query, [id]);

    if (rows.length === 0) {
      return ResponseHandler.error(res, '报废记录不存在', 'NOT_FOUND', 404);
    }

    return ResponseHandler.success(res, rows[0], '获取报废记录详情成功');
  } catch (error) {
    logger.error('获取报废记录详情失败:', error);
    return ResponseHandler.error(res, '获取报废记录详情失败', 'OPERATION_ERROR', 500, error);
  }
};

/**
 * 更新报废记录
 */
const updateScrapRecord = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { scrap_cost, scrap_date } = mapKeysToSnake(req.body || {});

    // 检查报废记录是否存在
    const [checkResult] = await connection.query(
      'SELECT id, scrap_no, ncp_id, status FROM scrap_records WHERE id = ? FOR UPDATE',
      [id]
    );

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报废记录不存在', 'NOT_FOUND', 404);
    }

    if (checkResult[0].status === STATUS.SCRAP.COMPLETED) {
      await connection.rollback();
      return ResponseHandler.error(res, '已完成的报废记录不能修改', 'VALIDATION_ERROR', 400);
    }

    // 更新报废记录
    await connection.query(
      `UPDATE scrap_records
       SET scrap_cost = ?, scrap_date = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [scrap_cost, scrap_date, id]
    );

    await connection.commit();
    return ResponseHandler.success(res, null, '报废记录更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新报废记录失败:', error);
    return ResponseHandler.error(res, '更新报废记录失败', 'OPERATION_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 审批报废
 */
const approveScrap = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { approved, approver } = req.body;

    // 检查报废记录是否存在
    const [checkResult] = await connection.query(
      'SELECT id, scrap_no, ncp_id, status FROM scrap_records WHERE id = ? FOR UPDATE',
      [id]
    );

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报废记录不存在', 'NOT_FOUND', 404);
    }

    if (checkResult[0].status !== 'pending') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能审批待审批状态的报废记录', 'VALIDATION_ERROR', 400);
    }

    // 更新审批状态
    const newStatus = approved ? 'approved' : 'rejected';
    const approvalDate = approved ? new Date().toISOString().slice(0, 10) : null;

    await connection.query(
      `UPDATE scrap_records
       SET status = ?, approver = ?, approval_date = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [newStatus, approver || getRequestActorLabel(req), approvalDate, id]
    );

    if (!approved && checkResult[0].ncp_id) {
      await connection.query(
        `UPDATE nonconforming_products
         SET status = 'processing',
             handled_quantity = 0,
             updated_by = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'completed' AND deleted_at IS NULL`,
        [approver || getRequestActorLabel(req), checkResult[0].ncp_id]
      );
      await connection.query(
        `INSERT INTO nonconforming_product_actions (ncp_id, action_type, action_description, action_by)
         VALUES (?, 'dispose', ?, ?)`,
        [
          checkResult[0].ncp_id,
          `报废记录 ${checkResult[0].scrap_no || id} 审批驳回，NCP退回处理中`,
          approver || getRequestActorLabel(req),
        ]
      );
    }

    await connection.commit();
    return ResponseHandler.success(res, null, approved ? '审批通过' : '审批拒绝');
  } catch (error) {
    await connection.rollback();
    logger.error('审批报废失败:', error);
    return ResponseHandler.error(res, '审批报废失败', 'OPERATION_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 完成报废
 */
const completeScrap = async (req, res) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { scrap_cost } = mapKeysToSnake(req.body || {});

    // 获取报废记录信息
    const [records] = await connection.query(
      'SELECT id, scrap_no, ncp_id, ncp_no, material_id, material_code, material_name, quantity, scrap_reason, scrap_date, scrap_cost, status, approver, approval_date, created_by, created_at, updated_at FROM scrap_records WHERE id = ? FOR UPDATE',
      [id]
    );

    if (records.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报废记录不存在', 'NOT_FOUND', 404);
    }

    const record = records[0];

    if (record.status === STATUS.SCRAP.COMPLETED) {
      await connection.rollback();
      return ResponseHandler.error(res, '该报废记录已完成', 'VALIDATION_ERROR', 400);
    }

    if (record.status !== STATUS.SCRAP.APPROVED) {
      await connection.rollback();
      return ResponseHandler.error(res, '只有审批通过的报废记录才能完成', 'VALIDATION_ERROR', 400);
    }

    const effectiveCost =
      scrap_cost != null && scrap_cost !== ''
        ? Number(scrap_cost)
        : Number(record.scrap_cost || 0);

    const { completionSync } = await executeScrapCompletion(connection, record, effectiveCost);

    await connection.commit();
    dispatchDeferredEvent(completionSync?.eventId);
    return ResponseHandler.success(res, null, '报废完成');
  } catch (error) {
    await connection.rollback();
    logger.error('完成报废失败:', error);
    return sendControllerError(res, '完成报废失败', error);
  } finally {
    connection.release();
  }
};

/**
 * 更新报废状态
 * 注意：当目标状态为 completed 时，必须触发库存扣减和质量成本记录，
 * 与 completeScrap 保持一致，避免绕过正规完成流程导致数据断链。
 */
const updateStatus = async (req, res) => {
  const connection = await pool.getConnection();
  let deferredEventId = null;
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { status } = req.body;

    const validStatuses = ['pending', 'approved', 'rejected', 'completed', 'cancelled'];
    if (!validStatuses.includes(status)) {
      await connection.rollback();
      return ResponseHandler.error(res, '无效的状态值', 'VALIDATION_ERROR', 400);
    }

    // 获取报废记录信息（completed 状态需要做额外处理）
    const [records] = await connection.query(
      'SELECT id, scrap_no, ncp_id, ncp_no, material_id, material_code, material_name, quantity, scrap_reason, scrap_date, scrap_cost, status, approver, approval_date, created_by, created_at, updated_at FROM scrap_records WHERE id = ? FOR UPDATE',
      [id]
    );
    if (records.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '报废记录不存在', 'NOT_FOUND', 404);
    }

    const record = records[0];

    if (record.status === STATUS.SCRAP.COMPLETED && status !== STATUS.SCRAP.COMPLETED) {
      await connection.rollback();
      return ResponseHandler.error(res, '已完成的报废记录不能变更状态', 'VALIDATION_ERROR', 400);
    }

    // 🔒 闭环保护：completed 状态必须走统一闭环处理
    if (status === 'completed') {
      if (record.status === STATUS.SCRAP.COMPLETED) {
        await connection.rollback();
        return ResponseHandler.error(res, '该报废记录已完成', 'VALIDATION_ERROR', 400);
      }
      if (record.status !== STATUS.SCRAP.APPROVED) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '只有审批通过的报废记录才能完成，请先审批',
          'VALIDATION_ERROR',
          400
        );
      }

      const { completionSync } = await executeScrapCompletion(
        connection,
        record,
        Number(record.scrap_cost || 0)
      );
      deferredEventId = completionSync?.eventId || null;

      logger.info(`Scrap record completed through status update: scrapNo=${record.scrap_no}`);
    } else {
      // 其他状态：直接更新
      await connection.query(
        `UPDATE scrap_records SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [status, id]
      );

      if (['rejected', 'cancelled'].includes(status) && record.ncp_id) {
        await connection.query(
          `UPDATE nonconforming_products
           SET status = 'processing',
               handled_quantity = 0,
               updated_by = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'completed' AND deleted_at IS NULL`,
          [getRequestActorLabel(req), record.ncp_id]
        );
        await connection.query(
          `INSERT INTO nonconforming_product_actions (ncp_id, action_type, action_description, action_by)
           VALUES (?, 'dispose', ?, ?)`,
          [
            record.ncp_id,
            `报废记录 ${record.scrap_no} 状态变更为 ${status}，NCP退回处理中`,
            getRequestActorLabel(req),
          ]
        );
      }
    }

    await connection.commit();
    dispatchDeferredEvent(deferredEventId);
    return ResponseHandler.success(res, null, '状态更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新报废状态失败:', error);
    return sendControllerError(res, '更新报废状态失败', error);
  } finally {
    connection.release();
  }
};

/**
 * 获取报废统计数据
 */
const getStatistics = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;

    let dateCondition = '';
    let queryParams = [];

    if (startDate && endDate) {
      dateCondition = 'WHERE created_at BETWEEN ? AND ?';
      queryParams = [startDate, `${endDate} 23:59:59`];
    }

    const query = `
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed,
        SUM(quantity) as total_quantity,
        SUM(scrap_cost) as total_cost
      FROM scrap_records
      ${dateCondition}
    `;

    const [rows] = await pool.query(query, queryParams);
    return ResponseHandler.success(res, rows[0], '获取报废统计数据成功');
  } catch (error) {
    logger.error('获取报废统计数据失败:', error);
    return ResponseHandler.error(res, '获取统计数据失败', 'OPERATION_ERROR', 500, error);
  }
};

module.exports = {
  getScrapRecords,
  getScrapRecordById,
  updateScrapRecord,
  approveScrap,
  completeScrap,
  updateStatus,
  getStatistics,
};
