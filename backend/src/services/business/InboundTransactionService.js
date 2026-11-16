/**
 * InboundTransactionService.js
 * @description 入库核心事务服务，用于抽离Controller中庞大复杂的入库确认逻辑
 */

const { logger } = require('../../utils/logger');
const InventoryService = require('../InventoryService');
const { ENABLE_TRACEABILITY } = require('../../config/features');
const db = require('../../config/db');
const NonconformingProduct = require('../../models/nonconformingProduct');
const { validateTaskTransition } = require('./TaskLifecycleService');
const CostAccountingService = require('./CostAccountingService');
const ProductionLaborService = require('./ProductionLaborService');
const ProductionBatchTraceabilityService = require('./ProductionBatchTraceabilityService');
const ProductionReturnService = require('./ProductionReturnService');

const DLQService = require('./DLQService');
const AsyncTaskService = require('./AsyncTaskService');
const { resolveActorLabel } = require('../../utils/userUtils');
const BusinessError = require('../../utils/BusinessError');
const ScopeGuard = require('../../authorization/ScopeGuard');
const {
  INBOUND_TYPE_KEYS,
  DOCUMENT_REFERENCE_TYPES,
  QUALITY_INSPECTION_TYPES,
} = require('../../constants/documentReferences');

class InboundTransactionService {
  static async validateProductionSource(connection, inbound, items, req = null) {
    const isProduction = ['production', 'production_return'].includes(inbound.inbound_type);
    const referencesTask = inbound.reference_type === 'production_task';
    // Every task-linked HTTP operation uses the same authorization, including returns.
    if (!isProduction && (!req || !referencesTask)) return null;
    let taskId;
    if (inbound.inbound_type === 'production_return') {
      taskId = await ProductionReturnService.resolveTaskId(connection, inbound);
    } else {
      taskId = referencesTask ? Number(inbound.reference_id) : null;
      if (isProduction && inbound.inspection_id) {
        const [inspections] = await connection.execute(
          `SELECT COALESCE(task_id, reference_id) AS task_id FROM quality_inspections
            WHERE id = ? AND inspection_type = 'final' AND deleted_at IS NULL`,
          [inbound.inspection_id]
        );
        const inspectionTaskId = Number(inspections[0]?.task_id);
        if (!inspectionTaskId || (taskId && taskId !== inspectionTaskId)) {
          throw new BusinessError('生产入库关联任务与终检单不一致', null, 'VALIDATION_ERROR', 400);
        }
        taskId = inspectionTaskId;
      }
    }
    if (!Number.isSafeInteger(taskId) || taskId <= 0) {
      throw new BusinessError('生产入库必须关联有效生产任务', null, 'VALIDATION_ERROR', 400);
    }
    if (req) {
      await ScopeGuard.ensureAccess(
        connection,
        req,
        'production_task',
        taskId,
        '无权操作该生产任务',
        {
          lock: true,
        }
      );
    }
    if (!isProduction) return null;
    const [tasks] = await connection.execute(
      'SELECT id, code, product_id, quantity FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [taskId]
    );
    const task = tasks[0];
    if (!task)
      throw new BusinessError('关联的生产任务不存在或已删除', null, 'VALIDATION_ERROR', 400);
    if (
      inbound.inbound_type === 'production' &&
      items.some((item) => Number(item.material_id) !== Number(task.product_id))
    ) {
      throw new BusinessError('生产入库明细必须为关联任务的产品', null, 'VALIDATION_ERROR', 400);
    }
    return task;
  }

  /** 采购收货只能由采购收货领域检验放行，通用入库单不得承担采购收货。 */
  static assertGenericInboundSource(inbound = {}) {
    const inboundType = String(inbound.inbound_type || '')
      .trim()
      .toLowerCase();
    const referenceType = String(inbound.reference_type || '')
      .trim()
      .toLowerCase();
    const inspectionType = String(inbound.inspection_type || '')
      .trim()
      .toLowerCase();
    if (
      [INBOUND_TYPE_KEYS.PURCHASE, 'purchase_inbound', 'purchase_receipt'].includes(inboundType) ||
      [DOCUMENT_REFERENCE_TYPES.PURCHASE_ORDER, 'purchase_receipt', 'purchase_inbound'].includes(
        referenceType
      ) ||
      inspectionType === QUALITY_INSPECTION_TYPES.INCOMING
    ) {
      throw new BusinessError(
        '采购来料请通过采购收货单办理检验和完成入库，不能使用通用库存入库单',
        { route: '/purchase/receipts', buttonText: '前往采购收货' },
        'PURCHASE_RECEIPT_REQUIRED',
        400
      );
    }
  }

  static assertStandaloneInboundAccountingSource(inbound = {}) {
    if (
      String(inbound.inbound_type || INBOUND_TYPE_KEYS.OTHER)
        .trim()
        .toLowerCase() !== INBOUND_TYPE_KEYS.OTHER
    )
      return;
    throw new BusinessError(
      '其他入库缺少可核验的财务来源，不能确认入库。采购请通过采购收货办理，生产请通过终检放行办理；独立库存变动请到手工库存事务填写完整财务依据。',
      { route: '/inventory/manual-transaction', buttonText: '前往手工库存事务' },
      'INBOUND_FINANCE_SOURCE_REQUIRED',
      400
    );
  }

  /**
   * 执行完整的入库确认逻辑
   * @param {Object} connection 数据库连接事务对象
   * @param {Number} inboundId 入库单ID
   * @param {String} operator 操作人
   * @param {Object} inboundData 入库主表数据
   * @param {Number|null} businessApprovedById 当前业务完成操作人的认证用户ID
   */
  static async confirmInbound(
    connection,
    inboundId,
    operator,
    inboundData,
    businessApprovedById = null
  ) {
    this.assertGenericInboundSource(inboundData);
    logger.info(`开始分离核心入库处理，入库单ID: ${inboundId}`);

    // 获取入库单信息
    const [inboundInfo] = await connection.execute(
      'SELECT id, inbound_no, inbound_date, inbound_type, reference_type, reference_id, reference_no, location_id, status, total_amount, total_amount_unit, operator, inspection_id, inspection_no, remark, created_at, updated_at, created_by, updated_by, is_deleted FROM inventory_inbound WHERE id = ? AND is_deleted = 0 FOR UPDATE',
      [inboundId]
    );

    if (!inboundInfo.length) {
      throw new BusinessError('入库单不存在', null, 'NOT_FOUND', 404);
    }
    this.assertGenericInboundSource(inboundInfo[0]);
    this.assertStandaloneInboundAccountingSource(inboundInfo[0]);
    // Use the locked business document as the source of truth, including on retries.
    inboundData = inboundInfo[0];

    // 获取入库单明细
    const [inboundItems] = await connection.execute(
      `SELECT ii.*, m.code as material_code, m.name as material_name
       FROM inventory_inbound_items ii
       LEFT JOIN materials m ON ii.material_id = m.id
       WHERE ii.inbound_id = ?`,
      [inboundId]
    );

    const inspection_id = inboundInfo.length > 0 ? inboundInfo[0].inspection_id : null;

    if (inboundItems.length === 0) {
      logger.error('入库单没有物料项, ID:', inboundId);
      throw new Error('入库单没有物料项');
    }

    const productionTask = await this.validateProductionSource(
      connection,
      inboundData,
      inboundItems
    );
    await require('./FinalInspectionReleaseService').validate(
      connection,
      inboundData,
      inboundItems
    );
    const returnAvailability = await ProductionReturnService.validate(
      connection,
      inboundData,
      inboundItems
    );

    // 根据入库类型确定库存交易类型
    const inboundType = inboundData.inbound_type || 'other';
    const transactionTypeMap = {
      production: 'production_inbound',
      production_return: 'production_return',
      outsourced: 'outsourced_inbound',
      sales_return: 'sales_return',
      defective_return: 'defective_return',
      other: 'inbound',
    };
    const transactionType = transactionTypeMap[inboundType] || 'inbound';

    let productionUnitCost = null;
    if (inboundType === 'production') {
      const taskId = productionTask.id;

      // Repair legacy auto-reports that were created with zero hours before
      // calculating cost. This remains idempotent when a valid report exists.
      await ProductionLaborService.ensureTaskReport(connection, taskId);

      // 入库确认阶段只预计算并保存成本，用于冻结过账快照；生产成本总账
      // 必须等该入库单完成财务审批后，由 INVENTORY_POSTING_APPROVED 事件生成。
      const costResult = await CostAccountingService.calculateActualCost(taskId, connection, {
        postToGL: false,
        requireInventoryApproval: false,
      });
      productionUnitCost = Number(costResult?.actualCost?.unitCost) || 0;
      if (productionUnitCost <= 0) {
        throw new Error('生产任务实际单位成本无效，不能完成成品入库');
      }
    }

    logger.info('入库交易类型:', { inbound_type: inboundType, transaction_type: transactionType });

    for (const item of inboundItems) {
      if (!item.material_id) {
        logger.error('物料ID为空');
        throw new Error('请选择物料');
      }

      // 获取物料的基础信息单位和仓库
      const matInfo = await InventoryService.getMaterialInfo(item.material_id, connection);
      const unitId = item.unit_id || matInfo.unitId;
      const itemLocationId = item.location_id || inboundData.location_id || matInfo.locationId;

      if (!unitId) {
        logger.error(`物料 ${item.material_id} 没有单位`);
        throw new Error(`物料 ${matInfo.code || '所选物料'} 没有配置计量单位`);
      }

      const currentStock = await InventoryService.getCurrentStock(
        item.material_id,
        itemLocationId,
        connection,
        false,
        false
      );

      const beforeQuantity = currentStock;
      const afterQuantity = beforeQuantity + parseFloat(item.quantity);

      // 处理批次溯源：判断是否产线退料或不良退回，追溯原始批次
      let finalBatchNumber = item.batch_number;
      if (!finalBatchNumber) {
        if (inboundType === 'defective_return' && inboundData.reference_id) {
          try {
            // reference_id 可能是出库单ID或生产任务ID
            // 策略1: 按出库单ID查出单号，再从台账匹配批次
            const [outboundRows] = await connection.execute(
              `SELECT outbound_no FROM inventory_outbound WHERE id = ? AND deleted_at IS NULL LIMIT 1`,
              [inboundData.reference_id]
            );

            if (outboundRows.length > 0) {
              const outboundNo = outboundRows[0].outbound_no;
              const [ledgerRows] = await connection.execute(
                `SELECT batch_number
                 FROM inventory_ledger
                 WHERE reference_no = ?
                   AND material_id = ?
                   AND quantity < 0
                   AND batch_number IS NOT NULL
                   AND batch_number != ''
                 ORDER BY created_at DESC
                 LIMIT 1`,
                [outboundNo, item.material_id]
              );
              if (ledgerRows.length > 0) {
                finalBatchNumber = ledgerRows[0].batch_number;
                logger.info(
                  `Batch trace resolved from outbound ${outboundNo}: batchNumber=${finalBatchNumber}`
                );
              }
            }

            // 策略2: 如果策略1未命中，按生产任务ID查出所有关联出库单号
            if (!finalBatchNumber) {
              const [taskOutbounds] = await connection.execute(
                `SELECT outbound_no FROM inventory_outbound
                 WHERE production_task_id = ?
                    OR (reference_type = 'production_task' AND reference_id = ?)
                 LIMIT 10`,
                [inboundData.reference_id, inboundData.reference_id]
              );

              for (const ob of taskOutbounds) {
                const [ledgerRows] = await connection.execute(
                  `SELECT batch_number
                   FROM inventory_ledger
                   WHERE reference_no = ?
                     AND material_id = ?
                     AND quantity < 0
                     AND batch_number IS NOT NULL
                     AND batch_number != ''
                   ORDER BY created_at DESC
                   LIMIT 1`,
                  [ob.outbound_no, item.material_id]
                );
                if (ledgerRows.length > 0) {
                  finalBatchNumber = ledgerRows[0].batch_number;
                  logger.info(
                    `Batch trace resolved from production outbound ${ob.outbound_no}: batchNumber=${finalBatchNumber}`
                  );
                  break;
                }
              }
            }

            if (!finalBatchNumber) {
              logger.warn(
                `Batch trace not found: referenceId=${inboundData.reference_id}, materialId=${item.material_id}`
              );
            }
          } catch (traceErr) {
            logger.error('Batch trace resolution failed', traceErr);
            throw traceErr;
          }
        }

        if (!finalBatchNumber) {
          throw new Error(
            `入库明细缺少可追溯批次号：入库单 ${inboundData.inbound_no}，物料“${item.material_code || item.material_name || '所选物料'}”`
          );
        }

        // 回写明细
        await connection.execute(
          'UPDATE inventory_inbound_items SET batch_number = ? WHERE id = ?',
          [finalBatchNumber, item.id]
        );
      }

      const sideEffectItem = inboundItems.find((row) => row.id === item.id);
      if (sideEffectItem) {
        sideEffectItem.batch_number = finalBatchNumber;
      }

      logger.info('入库库存变动:', {
        material_id: item.material_id,
        location_id: itemLocationId,
        before: beforeQuantity,
        add: item.quantity,
        after: afterQuantity,
      });

      let resolvedUnitCost =
        inboundType === 'production' ? productionUnitCost : Number(matInfo.costPrice) || 0;
      if (inboundType === 'production_return') {
        const source = returnAvailability.records.find(
          (record) =>
            Number(record.material_id) === Number(item.material_id) &&
            Number(record.location_id) === Number(itemLocationId) &&
            record.batch_number === finalBatchNumber
        );
        resolvedUnitCost = Number(source?.unit_cost) || 0;
      } else if (['sales_return', 'defective_return'].includes(inboundType)) {
        const [sourceCosts] = await connection.execute(
          `SELECT unit_cost
             FROM inventory_ledger
            WHERE material_id = ?
              AND batch_number = ?
              AND quantity < 0
              AND COALESCE(unit_cost, 0) > 0
            ORDER BY id DESC
            LIMIT 1`,
          [item.material_id, finalBatchNumber]
        );
        resolvedUnitCost = Number(sourceCosts[0]?.unit_cost) || 0;
      }
      if (resolvedUnitCost <= 0) {
        throw new Error(
          `入库单 ${inboundData.inbound_no} 的物料 ${item.material_code || '所选物料'} 缺少可证明的正数单位成本，不能入库`
        );
      }

      // 记录库存台账（幂等：同一入库明细只入一次）
      await InventoryService.updateStock(
        {
          materialId: item.material_id,
          locationId: itemLocationId,
          quantity: parseFloat(item.quantity),
          transactionType: transactionType,
          referenceNo: inboundData.inbound_no,
          referenceType: 'inbound',
          sourceId: inboundId,
          operator: operator,
          businessApprovedById,
          businessApprovedBy: operator,
          remark: inboundData.remark || '',
          unitId: unitId,
          batchNumber: finalBatchNumber,
          transactionDate: inboundData.inbound_date,
          unitCost: resolvedUnitCost,
          sourceLineKey: `inbound:${inboundId}:item:${item.id}`,
          idempotencyKey: `inbound_confirm:${inboundData.inbound_no}:item:${item.id}`,
        },
        connection
      );

      // 根据入库类型确定追溯触发类型
      const traceTypeMap = {
        production: 'production',
        production_return: 'production_return',
        defective_return: 'defective_return',
        outsourced: 'purchase',
        sales_return: 'sales_return',
        other: 'inbound',
      };
      const traceTriggerType = traceTypeMap[inboundType] || 'inbound';

      // 追溯数据载荷
      const tracePayload = {
        inbound_no: inboundData.inbound_no,
        material_id: item.material_id,
        quantity: parseFloat(item.quantity),
        batch_no: finalBatchNumber,
        source_type: inboundType,
        reference_id: inboundData.reference_id || null,
        operator,
      };

      // 采用死信队列包裹器处理
      DLQService.runWithRetry(`CreateTraceability_${item.material_id}`, tracePayload, async () => {
        logger.info(
          `Traceability build scheduled: inboundNo=${inboundData.inbound_no}, type=${traceTriggerType}`
        );
        await AsyncTaskService.createTraceabilityAsync(traceTriggerType, tracePayload);
      });
    }

    await this.syncProductionCompletion(connection, inboundInfo[0], inboundItems, inspection_id);

    // 标准业务链：质检/业务引用 → 入库单
    const DocumentChainService = require('./DocumentChainService');
    const linkActor =
      businessApprovedById ||
      (inboundData && (inboundData.updated_by || inboundData.created_by)) ||
      null;
    await DocumentChainService.afterInventoryInboundConfirmed(
      {
        id: inboundId,
        inbound_no: inboundData.inbound_no || inboundInfo[0]?.inbound_no,
        inspection_id,
        inspection_no: inboundInfo[0]?.inspection_no || null,
        reference_type: inboundData.reference_type || inboundInfo[0]?.reference_type,
        reference_id: inboundData.reference_id || inboundInfo[0]?.reference_id,
        reference_no: inboundData.reference_no || inboundInfo[0]?.reference_no,
      },
      linkActor,
      connection
    );

    // 异步创建成品入库追溯记录及NCP生成（无阻塞副流）
    this._handleSideEffects(inboundId, inboundInfo[0], inboundItems, inspection_id, operator);
  }

  /**
   * 汇总指定生产任务在首检/过程检验/终检链路中已完成的报废数量。
   */
  static async getTaskCompletedScrapQuantity(connection, taskId) {
    if (!taskId) return 0;
    const [scrapRows] = await connection.query(
      `SELECT COALESCE(SUM(sr.quantity), 0) AS scrap_quantity
         FROM scrap_records sr
         JOIN nonconforming_products ncp
           ON ncp.id = sr.ncp_id
          AND ncp.deleted_at IS NULL
         JOIN quality_inspections qi
           ON qi.id = ncp.inspection_id
          AND qi.deleted_at IS NULL
        WHERE sr.status = 'completed'
          AND qi.inspection_type IN ('first_article', 'process', 'final')
          AND (qi.task_id = ? OR qi.reference_id = ?)`,
      [taskId, taskId]
    );
    return parseFloat(scrapRows[0]?.scrap_quantity) || 0;
  }

  /**
   * 当质量报废在生产入库之后（或全部报废无须入库时）完成，
   * 重新核算并推进关联生产任务与生产计划的完工闭环状态。
   */
  static async syncProductionCompletionFromScrap(connection, taskId) {
    if (!taskId) return { taskCompleted: false, eventId: null };

    const [taskResult] = await connection.query(
      `SELECT id, plan_id, code, status, quantity, product_id
         FROM production_tasks
        WHERE id = ? AND deleted_at IS NULL
        FOR UPDATE`,
      [taskId]
    );
    if (taskResult.length === 0) return { taskCompleted: false, eventId: null };

    const task = taskResult[0];
    if (['completed', 'cancelled'].includes(task.status)) {
      return { taskCompleted: task.status === 'completed', eventId: null };
    }

    const [warehousedRows] = await connection.query(
      `SELECT COALESCE(SUM(items.quantity), 0) AS total_qty
         FROM inventory_inbound ii
         JOIN inventory_inbound_items items ON ii.id = items.inbound_id
        WHERE COALESCE(ii.is_deleted, 0) = 0
          AND ii.deleted_at IS NULL
          AND ii.inbound_type = 'production'
          AND ii.status = 'completed'
          AND (
            ii.reference_id = ?
            OR ii.inspection_id IN (
              SELECT id FROM quality_inspections
               WHERE (task_id = ? OR reference_id = ?)
                 AND inspection_type = 'final'
                 AND deleted_at IS NULL
            )
          )
          AND (items.material_id = ? OR ? IS NULL)
        FOR UPDATE`,
      [taskId, taskId, taskId, task.product_id, task.product_id]
    );
    const totalWarehoused = parseFloat(warehousedRows[0]?.total_qty) || 0;
    const totalScrapped = await this.getTaskCompletedScrapQuantity(connection, taskId);
    const planQty = parseFloat(task.quantity) || 0;
    const totalAccounted = totalWarehoused + totalScrapped;
    const isFullComplete =
      planQty <= 0 ? totalAccounted > 0 : totalAccounted + 0.0001 >= planQty;

    if (!isFullComplete) {
      try {
        const ProductProcessExecutionService = require('./ProductProcessExecutionService');
        await ProductProcessExecutionService.finishIfReady(connection, taskId);
      } catch (promoteErr) {
        if (promoteErr.code !== 'OPEN_INSPECTIONS') throw promoteErr;
      }
      return { taskCompleted: false, eventId: null };
    }

    // 仅允许处于检验中或入库中的任务因报废补足尾差而闭环；
    // 若仍在生产中且已报废满额、且工序/前置检验已关闭，则先推进至 inspection 再闭环。
    let currentStatus = task.status;
    if (currentStatus === 'in_progress' && totalWarehoused <= 0) {
      const { promoteTaskToInspection } = require('./TaskLifecycleService');
      try {
        const promoted = await promoteTaskToInspection(connection, taskId, {
          setCompletedQuantityToPlan: false,
          requireOpenInspectionClear: true,
        });
        currentStatus = promoted.status;
      } catch (err) {
        if (err.code === 'OPEN_INSPECTIONS') {
          return { taskCompleted: false, eventId: null };
        }
        throw err;
      }
    }

    if (!['warehousing', 'inspection'].includes(currentStatus)) {
      return { taskCompleted: false, eventId: null };
    }

    const transition = validateTaskTransition(currentStatus, 'completed');
    if (!transition.valid) {
      return { taskCompleted: false, eventId: null };
    }

    await connection.execute(
      `UPDATE production_tasks
          SET status = 'completed',
              progress = 100,
              completed_at = COALESCE(completed_at, NOW()),
              actual_end_date = COALESCE(actual_end_date, CURDATE()),
              updated_at = NOW()
        WHERE id = ? AND deleted_at IS NULL`,
      [taskId]
    );

    if (task.plan_id) {
      const { syncPlanStatus } = require('./TaskLifecycleService');
      await syncPlanStatus(task.plan_id, connection);
    }

    logger.info(
      `质量报废闭环完成任务 ${task.code || taskId}: warehoused=${totalWarehoused}, scrapped=${totalScrapped}, plan=${planQty}`
    );

    let eventId = null;
    if (totalWarehoused > 0) {
      const [latestInbound] = await connection.query(
        `SELECT ii.inbound_no
           FROM inventory_inbound ii
          WHERE COALESCE(ii.is_deleted, 0) = 0
            AND ii.deleted_at IS NULL
            AND ii.inbound_type = 'production'
            AND ii.status = 'completed'
            AND (
              ii.reference_id = ?
              OR ii.inspection_id IN (
                SELECT id FROM quality_inspections
                 WHERE (task_id = ? OR reference_id = ?)
                   AND inspection_type = 'final'
                   AND deleted_at IS NULL
              )
            )
          ORDER BY ii.id DESC
          LIMIT 1`,
        [taskId, taskId, taskId]
      );
      try {
        const DomainEventService = require('./DomainEventService');
        eventId = await DomainEventService.enqueue(
          'PRODUCTION_TASK_COMPLETED',
          {
            taskId,
            taskCode: task.code || taskId,
            isFullComplete: true,
            inboundNo: latestInbound[0]?.inbound_no || null,
          },
          {
            connection,
            aggregateType: 'production_task',
            aggregateId: taskId,
            dedupKey: `PRODUCTION_TASK_COMPLETED:${taskId}`,
          }
        );
      } catch (emitErr) {
        logger.warn(`质量报废后入队成本事件失败: ${emitErr.message}`);
      }
    }

    return { taskCompleted: true, eventId };
  }

  static async syncProductionCompletion(connection, inboundData, inboundItems, inspection_id) {
    if (inboundData.inbound_type !== 'production') return;

    // 解析任务 ID：优先检验单，其次入库 reference
    let taskId = null;
    if (inspection_id) {
      const [inspections] = await connection.query(
        `SELECT reference_id, COALESCE(qualified_quantity, 0) AS qualified_quantity
         FROM quality_inspections
         WHERE id = ? AND inspection_type = 'final' AND deleted_at IS NULL FOR UPDATE`,
        [inspection_id]
      );
      if (inspections.length === 0 || !inspections[0].reference_id) return;
      taskId = inspections[0].reference_id;
    } else if (
      inboundData.reference_type === 'production_task' ||
      inboundData.reference_type === 'production'
    ) {
      taskId = Number(inboundData.reference_id) || null;
    }
    if (!taskId) return;

    const [taskResult] = await connection.query(
      `SELECT id, plan_id, code, status, quantity, product_id
       FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
      [taskId]
    );
    if (taskResult.length === 0) {
      throw new Error('成品入库关联的生产任务不存在或已被删除');
    }

    const task = taskResult[0];
    const planQty = parseFloat(task.quantity) || 0;

    // Business completion stages inventory for finance approval. Count completed
    // documents plus this document only; unrelated confirmed drafts have no movement.
    const currentInboundId = Number(inboundData.id);
    if (!Number.isInteger(currentInboundId) || currentInboundId <= 0) {
      throw new Error('生产入库单ID无效，无法同步任务完成数量');
    }
    const [warehousedRows] = await connection.query(
      `SELECT COALESCE(SUM(ii.quantity), 0) AS total_qty
       FROM inventory_inbound_items ii
       JOIN inventory_inbound ib ON ib.id = ii.inbound_id
       WHERE ib.inbound_type = 'production'
         AND COALESCE(ib.is_deleted, 0) = 0
         AND ib.deleted_at IS NULL
         AND (ib.status = 'completed' OR ib.id = ?)
         AND (
           ib.reference_id = ?
           OR ib.inspection_id IN (
             SELECT id FROM quality_inspections
             WHERE reference_id = ? AND inspection_type = 'final' AND deleted_at IS NULL
           )
         )
         AND (ii.material_id = ? OR ? IS NULL) FOR UPDATE`,
      [currentInboundId, taskId, taskId, task.product_id, task.product_id]
    );
    const totalWarehoused = parseFloat(warehousedRows[0]?.total_qty) || 0;

    // 放行上限包括终检合格品及单独批准的让步数量，原检验结论保持不变。
    const [qualifiedRows] = await connection.query(
      `SELECT COALESCE(SUM(COALESCE(qualified_quantity, 0)), 0) AS q,
              (SELECT COALESCE(SUM(LEAST(ncp.quantity, COALESCE(ncp.handled_quantity, 0))), 0)
                 FROM nonconforming_products ncp
                 JOIN quality_inspections source ON source.id = ncp.inspection_id
                WHERE source.reference_id = ? AND source.inspection_type = 'final'
                  AND source.deleted_at IS NULL AND ncp.deleted_at IS NULL
                  AND source.status IN ('partial', 'failed', 'completed')
                  AND ncp.disposition = 'use_as_is' AND ncp.concession_status = 'approved'
                  AND ncp.status IN ('processing', 'completed', 'closed')) AS concession_quantity
       FROM quality_inspections
       WHERE reference_id = ?
         AND inspection_type = 'final'
         AND deleted_at IS NULL
         AND status IN ('passed', 'partial', 'completed')`,
      [taskId, taskId]
    );
    const totalQualified = parseFloat(qualifiedRows[0]?.q) || 0;
    const totalConcession = parseFloat(qualifiedRows[0]?.concession_quantity) || 0;
    const totalReleased = totalQualified + totalConcession;
    if (totalReleased <= 0) throw new Error('生产任务没有有效终检放行数量，禁止过账');
    const qtyCap = Math.min(planQty || totalReleased, totalReleased);

    // 本单数量不得把累计推过 cap（ε=0.0001）
    if (qtyCap > 0 && totalWarehoused > qtyCap + 0.0001) {
      throw new Error(`生产入库累计数量 ${totalWarehoused} 超过任务/终检上限 ${qtyCap}，禁止过账`);
    }

    // 入库 90/100 若剩余数量已完成报废（入库 + 报废 >= 计划数），则任务同样闭环完工。
    const totalScrapped = await this.getTaskCompletedScrapQuantity(connection, taskId);
    const completionQuantity = planQty || qtyCap;
    const totalAccounted = totalWarehoused + totalScrapped;
    const isFullComplete =
      completionQuantity <= 0
        ? totalAccounted > 0
        : totalAccounted + 0.0001 >= completionQuantity;

    let targetStatus = isFullComplete ? 'completed' : 'warehousing';
    // 若仍处于 inspection，至少推进到 warehousing
    if (!isFullComplete && ['inspection', 'in_progress', 'material_issued'].includes(task.status)) {
      targetStatus = 'warehousing';
    }

    if (task.status !== targetStatus && task.status !== 'completed') {
      const transition = validateTaskTransition(task.status, targetStatus);
      if (!transition.valid && targetStatus === 'completed') {
        // 允许 inspection/warehousing → completed 的中间态：先到 warehousing 再 completed
        const toWh = validateTaskTransition(task.status, 'warehousing');
        if (toWh.valid) {
          await connection.execute(
            `UPDATE production_tasks
             SET status = 'warehousing', updated_at = NOW()
             WHERE id = ? AND deleted_at IS NULL`,
            [taskId]
          );
          const t2 = validateTaskTransition('warehousing', 'completed');
          if (!t2.valid) {
            throw new Error(`生产入库无法完成任务 ${task.code}: ${t2.message}`);
          }
        } else if (!transition.valid) {
          throw new Error(`生产入库无法完成任务 ${task.code}: ${transition.message}`);
        }
      } else if (!transition.valid) {
        // warehousing 目标：用 promote 软路径
        const { promoteTaskToward } = require('./TaskLifecycleService');
        await promoteTaskToward(connection, taskId, targetStatus, {
          requireOpenInspectionClear: false,
        });
        targetStatus = null; // already promoted
      }

      if (targetStatus) {
        const sets = ['status = ?', 'updated_at = NOW()'];
        const params = [targetStatus];
        if (targetStatus === 'completed') {
          sets.push('completed_at = COALESCE(completed_at, NOW())');
          sets.push('actual_end_date = COALESCE(actual_end_date, CURDATE())');
        }
        params.push(taskId);
        await connection.execute(
          `UPDATE production_tasks SET ${sets.join(', ')} WHERE id = ? AND deleted_at IS NULL`,
          params
        );
      }
    } else if (task.status === 'completed') {
      await connection.execute(
        `UPDATE production_tasks
         SET completed_at = COALESCE(completed_at, NOW()),
             actual_end_date = COALESCE(actual_end_date, CURDATE())
         WHERE id = ? AND deleted_at IS NULL`,
        [taskId]
      );
    }

    if (task.plan_id) {
      const { syncPlanStatus } = require('./TaskLifecycleService');
      await syncPlanStatus(task.plan_id, connection);
    }

    logger.info(
      `生产入库 ${inboundData.inbound_no} 同步任务 ${task.code || taskId}: warehoused=${totalWarehoused}/${completionQuantity}, scrapped=${totalScrapped}, released=${qtyCap}, full=${isFullComplete}`
    );

    // 仅在完全完工时：同事务入队 DomainEvent（对齐销售/采购，可 DLQ 重放）
    if (isFullComplete || task.status === 'completed' || targetStatus === 'completed') {
      try {
        const DomainEventService = require('./DomainEventService');
        const eventId = await DomainEventService.enqueue(
          'PRODUCTION_TASK_COMPLETED',
          {
            taskId,
            taskCode: task.code || taskId,
            isFullComplete: true,
            inboundNo: inboundData.inbound_no,
          },
          {
            connection,
            aggregateType: 'production_task',
            aggregateId: taskId,
            dedupKey: `PRODUCTION_TASK_COMPLETED:${taskId}`,
          }
        );
        // 提交后由调用方 dispatch；此处登记到 connection 钩子不可用时用 setImmediate 安全派发
        setImmediate(() => {
          try {
            DomainEventService.dispatchSoon(eventId);
          } catch (e) {
            logger.warn(`生产完工事件派发失败: ${e.message}`);
          }
        });
      } catch (emitErr) {
        logger.warn(`生产入库后入队成本事件失败: ${emitErr.message}`);
      }
    }
  }

  /**
   * Compatibility wrapper for callers that used to reverse immediately.
   * The actual ledger reversal and production-task closure happen only after
   * the finance approval of the generated reversal posting.
   */
  static async reverseInbound(connection, inboundId, operator, inboundData) {
    const inboundNo = inboundData.inbound_no;
    if (!inboundNo) {
      throw new Error('入库单号缺失，无法冲销');
    }

    const InventoryPostingService = require('../InventoryPostingService');
    const posting = await InventoryPostingService.requireApprovedForTransaction(connection, {
      reference_no: inboundNo,
      reference_type: 'inbound',
    });
    return InventoryPostingService.requestReversal(
      posting.id,
      { label: await resolveActorLabel(null, operator) },
      `冲销入库单 ${inboundNo}`,
      {
        sourceType: 'inbound',
        sourceId: inboundId,
        sourceNo: inboundNo,
        referenceType: inboundData.reference_type,
        referenceId: inboundData.reference_id,
        productionTaskId: inboundData.reference_id,
      },
      connection
    );
  }

  static async createProductionBatchRelationships(inboundId, operator = null) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await ProductionBatchTraceabilityService.createForInbound(
        connection,
        inboundId,
        operator
      );
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      logger.error('建立生产入库批次关系失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 异步处理周边的副作用：如追溯链创建，及不良品NCP单自动生成
   */
  static _handleSideEffects(inboundId, inboundData, inboundItems, inspection_id, operator = null) {
    const shouldCreateTrace =
      ENABLE_TRACEABILITY &&
      inspection_id &&
      inboundItems.length > 0 &&
      inboundItems[0].material_id;

    if (shouldCreateTrace) {
      DLQService.runWithRetry(
        `产品入库追溯记录创建-${inboundData.inbound_no}`,
        { inboundId, inboundData, inspection_id },
        async () => {
          try {
            for (const item of inboundItems) {
              try {
                let productCode = item.material_code;
                let productName = item.material_name;

                if (!productCode || !productName) {
                  const conn = await db.pool.getConnection();
                  try {
                    const [materialInfo] = await conn.execute(
                      'SELECT code, name FROM materials WHERE id = ? AND deleted_at IS NULL',
                      [item.material_id]
                    );
                    if (materialInfo.length > 0) {
                      productCode = materialInfo[0].code;
                      productName = materialInfo[0].name;
                    } else {
                      continue;
                    }
                  } finally {
                    conn.release();
                  }
                }

                if (!item.batch_number) {
                  throw new Error(
                    `产品入库追溯缺少批次号：入库单 ${inboundData.inbound_no}，物料“${productCode || '所选物料'}”`
                  );
                }
                const batchNumber = item.batch_number;

                if (inspection_id) {
                  const conn = await db.pool.getConnection();
                  try {
                    await conn.execute(
                      'UPDATE quality_inspections SET traceability_batch = ? WHERE id = ? AND deleted_at IS NULL',
                      [batchNumber, inspection_id]
                    );
                  } finally {
                    conn.release();
                  }
                }
              } catch (itemTraceError) {
                logger.error(`为物料 ${item.material_id} 创建入库追溯记录失败:`, itemTraceError);
                throw itemTraceError;
              }
            }
          } catch (traceError) {
            logger.error('异步创建产品入库追溯记录失败:', traceError);
            throw traceError;
          }
        }
      );
    }

    // 建立原料→成品批次追溯关系；生产任务/计划状态已在主事务中同步完成
    if (inboundData.inbound_type === 'production' && inspection_id) {
      DLQService.runWithRetry(
        'Inventory:ProductionBatchRelationships',
        { inboundId, inbound_no: inboundData.inbound_no, operator },
        () => this.createProductionBatchRelationships(inboundId, operator)
      );
    }

    // 处理缺陷退货直接生成NCP
    if (inboundData.inbound_type === 'defective_return') {
      DLQService.runWithRetry(
        `生成退料不良NCP单-${inboundData.inbound_no}`,
        { inboundItems, inbound_no: inboundData.inbound_no },
        async () => {
          const connection = await db.pool.getConnection();
          try {
            await connection.beginTransaction();
            for (const item of inboundItems) {
              const ncpNo = await NonconformingProduct.generateNcpNo();
              let unitName = 'pcs';
              if (item.unit_id) {
                const [unitRows] = await connection.execute(
                  'SELECT name FROM units WHERE id = ? AND deleted_at IS NULL',
                  [item.unit_id]
                );
                if (unitRows.length > 0 && unitRows[0].name) unitName = unitRows[0].name;
              }

              let locationName = '隔离区';
              if (inboundData.location_id) {
                const [locRows] = await connection.execute(
                  'SELECT name FROM locations WHERE id = ? AND deleted_at IS NULL',
                  [inboundData.location_id]
                );
                if (locRows.length > 0) locationName = locRows[0].name;
              }

              let supplierId = null;
              let supplierName = null;
              try {
                const [supplierRows] = await connection.query(
                  `
                SELECT r.supplier_id, COALESCE(s.name, r.supplier_name) AS supplier_name
                FROM purchase_receipts r
                JOIN purchase_receipt_items ri ON r.id = ri.receipt_id
                LEFT JOIN suppliers s ON r.supplier_id = s.id
                WHERE ri.material_id = ?
                ORDER BY r.created_at DESC
                LIMIT 1
              `,
                  [item.material_id]
                );
                if (supplierRows.length > 0) {
                  supplierId = supplierRows[0].supplier_id;
                  supplierName = supplierRows[0].supplier_name;
                }
              } catch (err) {
                logger.error('查询供应商信息失败:', err);
                throw err;
              }

              await connection.query(
                `
              INSERT INTO nonconforming_products (
                ncp_no, inspection_id, inspection_no, material_id, material_code, material_name,
                batch_no, quantity, unit, defect_type, defect_description, severity,
                supplier_id, supplier_name, disposition, current_location, isolation_area,
                responsible_party, note, created_by, status
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `,
                [
                  ncpNo,
                  null,
                  null,
                  item.material_id,
                  item.material_code || '',
                  item.material_name || '',
                  null,
                  item.quantity,
                  unitName,
                  'incoming_defect',
                  `【自动登记】产线退回来料不良。退库单 ${inboundData.inbound_no}，原始流: ${inboundData.reference_no || '无'}`,
                  'minor',
                  supplierId,
                  supplierName,
                  'pending',
                  locationName,
                  locationName,
                  supplierId ? 'supplier' : 'unknown',
                  `退料不良自动单-入库: ${inboundData.inbound_no}`,
                  await resolveActorLabel(null, inboundData.operator, operator),
                  'pending',
                ]
              );

              logger.info(
                `Nonconforming product record generated from return inbound: inboundNo=${inboundData.inbound_no}, ncpNo=${ncpNo}`
              );
            }
            await connection.commit();
          } catch (e) {
            await connection.rollback();
            logger.error(`退料入库单生成NCP失败:`, e);
            throw e;
          } finally {
            connection.release();
          }
        }
      );
    }

    // Sales reservations run from INVENTORY_POSTING_APPROVED after the formal
    // ledger is committed. Business completion alone has no available stock.
  }
}

DLQService.registerHandler('Inventory:ProductionBatchRelationships', ({ inboundId, operator }) =>
  InboundTransactionService.createProductionBatchRelationships(inboundId, operator)
);

module.exports = InboundTransactionService;
