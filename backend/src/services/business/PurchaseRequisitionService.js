const { pool } = require('../../config/db');
const purchaseModel = require('../../models/purchase');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { mapKeysToSnake } = require('../../utils/fieldMap');
const { softDelete } = require('../../utils/softDelete');
const { getRequestActorLabel } = require('../../utils/userUtils');
const { normalizeId } = require('../../utils/safeParseId');
const { buildWorkbenchRevision } = require('../../utils/workbenchRevision');
const {
  normalizePurchaseDate,
  normalizeRequisitionMaterials,
  purchaseValidationError,
} = require('../../utils/purchase/purchaseValidation');

const forbidden = (message) =>
  Object.assign(new Error(message), { statusCode: 403, code: 'FORBIDDEN' });

function normalizeSource(data, materials) {
  const sourceType = data.source_type;
  const rawSourceId = data.source_id;
  const rawSourceMaterialId = data.source_material_id ?? data.material_id;
  if (!sourceType && rawSourceId == null && rawSourceMaterialId == null) return null;
  const sourceId = normalizeId(rawSourceId);
  const sourceMaterialId = normalizeId(rawSourceMaterialId);
  if (
    !['production_plan', 'sales_order'].includes(sourceType) ||
    sourceId === null ||
    sourceMaterialId === null
  )
    throw purchaseValidationError('请购来源类型、来源单据和来源物料必须完整且有效');
  if (!materials.some((line) => Number(line.material_id) === Number(sourceMaterialId)))
    throw purchaseValidationError('请购来源物料必须包含在申请明细中');
  return { sourceType, sourceId, sourceMaterialId };
}

function normalizeSourcePlanIds(rawPlanIds) {
  if (!Array.isArray(rawPlanIds)) return [];
  const uniqueIds = [];
  const seen = new Set();
  for (const raw of rawPlanIds) {
    const id = normalizeId(raw);
    if (id !== null && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  return uniqueIds;
}

function isMissingDocumentLinksError(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.sqlMessage || error?.message || '');
  return (code === 'ER_NO_SUCH_TABLE' || /no such table/i.test(message)) && /document_links/i.test(message);
}

async function findSourceRequisition(connection, source, lock = false) {
  if (!source) return null;
  const [rows] = await connection.execute(
    `SELECT id FROM purchase_requisitions
     WHERE source_type = ? AND source_id = ? AND source_material_id = ?
       AND status NOT IN ('cancelled', 'rejected') AND deleted_at IS NULL
     ORDER BY id DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [source.sourceType, source.sourceId, source.sourceMaterialId]
  );
  return rows[0] || null;
}

const PurchaseRequisitionService = {
  async getById(id, connection = pool) {
    const ownsConnection = connection === pool;
    const readConnection = ownsConnection ? await pool.getConnection() : connection;
    let transactionStarted = false;
    try {
      if (ownsConnection) {
        await readConnection.beginTransaction();
        transactionStarted = true;
      }
      const [rows] = await readConnection.execute(
        'SELECT * FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR SHARE',
        [id]
      );
      let record = null;
      if (rows.length) {
        const [items] = await readConnection.execute(
          `SELECT ri.*, m.specs AS material_specs,
              m.supplier_id AS resolved_supplier_id, s.name AS resolved_supplier_name
       FROM purchase_requisition_items ri
       LEFT JOIN materials m ON ri.material_id = m.id
       LEFT JOIN suppliers s ON m.supplier_id = s.id
       WHERE ri.requisition_id = ? ORDER BY ri.id FOR SHARE`,
          [id]
        );
        record = {
          ...rows[0],
          workbenchRevision: buildWorkbenchRevision('purchase-requisition', rows[0], items),
          materials: items.map((item) => ({
            ...item,
            specification: item.material_specs || item.specification || '',
            supplier_id:
              (Object.hasOwn(item, 'resolved_supplier_id')
                ? item.resolved_supplier_id
                : item.supplier_id) || null,
            supplier_name:
              (Object.hasOwn(item, 'resolved_supplier_name')
                ? item.resolved_supplier_name
                : item.supplier_name) || '暂无设置供应商',
          })),
        };
      }
      if (ownsConnection) {
        await readConnection.commit();
        transactionStarted = false;
      }
      return record;
    } catch (error) {
      if (transactionStarted) await readConnection.rollback();
      throw error;
    } finally {
      if (ownsConnection) readConnection.release();
    }
  },

  async create(input, request, { connection: externalConnection } = {}) {
    const data = mapKeysToSnake(input || {});
    const connection = externalConnection || (await pool.getConnection());
    const ownsTransaction = !externalConnection;
    let source;
    try {
      if (ownsTransaction) await connection.beginTransaction();
      const materials = await normalizeRequisitionMaterials(
        connection,
        data.materials ?? data.items
      );
      source = normalizeSource(data, materials);
      const sourcePlanIds = normalizeSourcePlanIds(data.source_plan_ids);
      if (
        source &&
        !(await ScopeGuard.assertAccess(connection, request, source.sourceType, source.sourceId, {
          accessMode: 'read',
        }))
      )
        throw forbidden('无权为该来源单据创建采购申请');

      let linkedPlans = [];
      if (sourcePlanIds.length > 0) {
        for (const planId of sourcePlanIds) {
          if (
            !(await ScopeGuard.assertAccess(connection, request, 'production_plan', planId, {
              accessMode: 'read',
            }))
          ) {
            throw forbidden('无权为该来源生产计划创建采购申请');
          }
        }
        const placeholders = sourcePlanIds.map(() => '?').join(',');
        const [planRows] = await connection.execute(
          `SELECT id, code FROM production_plans WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
          sourcePlanIds
        );
        linkedPlans = planRows || [];
      }

      if (!source && linkedPlans.length === 1 && materials.length === 1) {
        source = {
          sourceType: 'production_plan',
          sourceId: Number(linkedPlans[0].id),
          sourceMaterialId: Number(materials[0].material_id),
        };
      }

      const effectiveSourceType =
        source?.sourceType || (linkedPlans.length === 1 ? 'production_plan' : null);
      const effectiveSourceId =
        source?.sourceId || (linkedPlans.length === 1 ? Number(linkedPlans[0].id) : null);
      const effectiveSourceMaterialId = source?.sourceMaterialId || null;
      const existing = await findSourceRequisition(connection, source, true);
      if (existing) {
        if (
          !(await ScopeGuard.assertAccess(
            connection,
            request,
            'purchase_requisition',
            existing.id,
            { accessMode: 'read' }
          ))
        )
          throw forbidden('无权访问已存在的采购申请');
        const requisition = await this.getById(existing.id, connection);
        if (ownsTransaction) await connection.commit();
        return { ...requisition, already_exists: true };
      }

      const requester = data.requester || getRequestActorLabel(request);
      let realName = data.real_name || request.user?.real_name || request.user?.realName || '';
      if (!realName && requester) {
        const [users] = await connection.execute('SELECT real_name FROM users WHERE username = ?', [
          requester,
        ]);
        realName = users[0]?.real_name || '';
      }
      const requestDate = normalizePurchaseDate(data.request_date || new Date(), '请购日期');
      let remarks = data.remarks ?? '';
      const salesSource =
        typeof remarks === 'string' && remarks.match(/由销售订单\s*(\d+)\s*自动生成/);
      if (salesSource) {
        const salesOrderId = Number(salesSource[1]);
        if (
          !(await ScopeGuard.assertAccess(connection, request, 'sales_order', salesOrderId, {
            accessMode: 'read',
          }))
        )
          throw forbidden('无权为该销售订单创建采购申请');
        const [orders] = await connection.execute(
          'SELECT order_no FROM sales_orders WHERE id = ? AND deleted_at IS NULL',
          [salesOrderId]
        );
        if (!orders.length) throw purchaseValidationError('销售订单不存在，无法创建来源采购申请');
        remarks = remarks.replace(
          /由销售订单\s*\d+\s*自动生成/,
          `由销售订单 ${orders[0].order_no} 自动生成`
        );
      }
      const requisitionNumber = await purchaseModel.generateRequisitionNo(connection);
      const owner = ScopeGuard.tryStampOwner(request, 'purchase_requisition');
      const [result] = await connection.execute(
        `INSERT INTO purchase_requisitions
         (requisition_number, request_date, requester, contract_code, real_name, remarks, status,
          source_type, source_id, source_material_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [
          requisitionNumber,
          requestDate,
          requester,
          data.contract_code || null,
          realName,
          remarks,
          effectiveSourceType,
          effectiveSourceId,
          effectiveSourceMaterialId,
          owner.created_by,
        ]
      );
      for (const line of materials) {
        await connection.execute(
          `INSERT INTO purchase_requisition_items
           (requisition_id, material_id, material_code, material_name, specification, unit, unit_id, quantity)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            result.insertId,
            line.material_id,
            line.material_code,
            line.material_name,
            line.specification,
            line.unit,
            line.unit_id,
            line.quantity,
          ]
        );
      }
      const plansToLink = [...linkedPlans];
      if (
        source?.sourceType === 'production_plan' &&
        source?.sourceId &&
        !plansToLink.some((p) => Number(p.id) === Number(source.sourceId))
      ) {
        const [singlePlanRows] = await connection.execute(
          'SELECT id, code FROM production_plans WHERE id = ? AND deleted_at IS NULL LIMIT 1',
          [source.sourceId]
        );
        if (singlePlanRows[0]) plansToLink.push(singlePlanRows[0]);
      }
      if (plansToLink.length > 0) {
        try {
          for (const plan of plansToLink) {
            await connection.execute(
              `INSERT IGNORE INTO document_links
               (source_type, source_id, source_code, target_type, target_id, target_code, link_type, remark, created_by)
               VALUES ('production_plan', ?, ?, 'purchase_requisition', ?, ?, 'generate', ?, ?)`,
              [
                Number(plan.id),
                plan.code || null,
                result.insertId,
                requisitionNumber,
                '生产计划缺料汇总生成采购申请',
                owner.created_by || null,
              ]
            );
          }
        } catch (linkError) {
          if (!isMissingDocumentLinksError(linkError)) throw linkError;
        }
      }
      const requisition = await this.getById(result.insertId, connection);
      if (ownsTransaction) await connection.commit();
      return requisition;
    } catch (error) {
      if (ownsTransaction) await connection.rollback();
      if (source && error.code === 'ER_DUP_ENTRY') {
        const existing = await findSourceRequisition(connection, source);
        if (existing) {
          if (
            !(await ScopeGuard.assertAccess(
              connection,
              request,
              'purchase_requisition',
              existing.id,
              { accessMode: 'read' }
            ))
          )
            throw forbidden('无权访问已存在的采购申请');
          return { ...(await this.getById(existing.id, connection)), already_exists: true };
        }
      }
      throw error;
    } finally {
      if (ownsTransaction) connection.release();
    }
  },

  async delete(identifier, request, { byNumber = false, connection: externalConnection } = {}) {
    const resolvedIdentifier = byNumber ? identifier : normalizeId(identifier);
    if (
      byNumber
        ? typeof identifier !== 'string' || !identifier.trim() || identifier.length > 50
        : resolvedIdentifier === null
    )
      throw purchaseValidationError('请指定有效的采购申请');
    const connection = externalConnection || (await pool.getConnection());
    const ownsTransaction = !externalConnection;
    try {
      if (ownsTransaction) await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT id, requisition_number, status FROM purchase_requisitions
         WHERE ${byNumber ? 'requisition_number' : 'id'} = ? AND deleted_at IS NULL FOR UPDATE`,
        [resolvedIdentifier]
      );
      if (!rows.length) throw purchaseValidationError('采购申请不存在', 404);
      const requisition = rows[0];
      if (
        !(await ScopeGuard.assertAccess(
          connection,
          request,
          'purchase_requisition',
          requisition.id
        ))
      )
        throw forbidden('无权删除该采购申请');
      if (requisition.status !== 'draft')
        throw purchaseValidationError('只能删除草稿状态的采购申请');
      const [orders] = await connection.execute(
        "SELECT id FROM purchase_orders WHERE requisition_id = ? AND deleted_at IS NULL AND (status IS NULL OR status <> 'cancelled') LIMIT 1 FOR UPDATE",
        [requisition.id]
      );
      if (orders.length) throw purchaseValidationError('采购申请已关联采购订单，不能删除');
      await softDelete(connection, 'purchase_requisitions', 'id', requisition.id);
      if (ownsTransaction) await connection.commit();
      return requisition;
    } catch (error) {
      if (ownsTransaction) await connection.rollback();
      throw error;
    } finally {
      if (ownsTransaction) connection.release();
    }
  },
};

module.exports = PurchaseRequisitionService;
