/**
 * RequisitionAutoOrderService.js
 * @description 采购申请提交后自动生成采购订单的独立服务
 * @date 2026-04-22
 *
 * 从 purchaseRequisitionController.updateRequisitionStatus 中提取，
 * 供控制器和缺料自动请购共用。
 */

const { pool } = require('../../config/db');
const { logger } = require('../../utils/logger');
const { financeConfig } = require('../../config/financeConfig');
const PurchasePriceService = require('./PurchasePriceService');
const PurchaseOrderService = require('../PurchaseOrderService');
const {
  lineAmount,
  normalizeTaxRate,
  roundMoney,
  sumMoney,
  taxAmount: calculateTaxAmount,
  toNumber,
} = require('../../utils/money');
const { currentDateString } = require('../../utils/dateUtils');
const { firstValidUserId } = require('../../utils/userUtils');
const Precision = require('../../utils/precision');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');

/**
 * 采购申请提交后自动生成采购订单
 * @param {number} requisitionId - 采购申请ID
 * @param {object} [conn] - 数据库连接（可选，不传则自行获取）
 * @param {number} [actorId] - 提交人用户ID（当 created_by 为空时的责任人）
 * @returns {Array} 生成的采购订单列表
 */
async function generateOrdersFromRequisition(requisitionId, conn, actorId) {
  const useOwnConn = !conn;
  if (useOwnConn) conn = await pool.getConnection();

  const generatedOrders = [];
  try {
    if (useOwnConn) await conn.beginTransaction();

    logger.info(
      `Purchase requisition submitted; generating purchase orders: requisitionId=${requisitionId}`
    );

    // 获取采购申请的基本信息
    const [requisitionRows] = await conn.execute(
      `SELECT id, requisition_number, request_date, requester, contract_code,
              real_name, remarks, status, source_type, source_id, source_material_id,
              created_by, created_at, updated_at, deleted_at
       FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
      [requisitionId]
    );
    if (requisitionRows.length === 0) {
      throw new Error('采购申请不存在');
    }
    const requisition = requisitionRows[0];
    if (!['submitted', 'approved', 'completed'].includes(requisition.status))
      throw Object.assign(new Error('请先提交采购申请，再生成采购订单'), { statusCode: 400 });

    // 获取采购申请的物料项，关联物料表获取供应商信息和价格
    let [itemsRows] = await conn.execute(
      `SELECT
        pri.id, pri.requisition_id, pri.material_id, pri.material_code,
        pri.material_name, pri.specification, pri.unit, pri.unit_id, pri.quantity,
        m.supplier_id,
        m.code as m_code,
        m.name as m_name,
        m.specs as material_specs,
        m.unit_id as m_unit_id,
        COALESCE(m.cost_price, 0) as material_price,
        u.name as unit_name,
        s.id as s_supplier_id,
        s.name as supplier_name,
        s.contact_person as supplier_contact_person,
        s.contact_phone as supplier_contact_phone
      FROM purchase_requisition_items pri
      LEFT JOIN materials m ON pri.material_id = m.id AND m.deleted_at IS NULL
      LEFT JOIN units u ON m.unit_id = u.id AND u.deleted_at IS NULL
      LEFT JOIN suppliers s ON m.supplier_id = s.id AND s.deleted_at IS NULL
      WHERE pri.requisition_id = ?
      ORDER BY pri.id`,
      [requisitionId]
    );

    if (itemsRows.length === 0) {
      throw new Error(
        `采购申请 ${requisition.requisition_number || requisitionId} 没有物料项，不能自动生成采购订单`
      );
    }

    // 补全明细物料：历史脏数据可能只有 material_id 或只有编码/空字段
    for (const item of itemsRows) {
      if ((!item.material_id || !item.material_code || !item.material_name) && item.m_code) {
        item.material_code = item.material_code || item.m_code;
        item.material_name = item.material_name || item.m_name;
        item.unit_id = item.unit_id || item.m_unit_id;
      }
      if (!item.material_id && requisition.source_material_id) {
        item.material_id = requisition.source_material_id;
      }
      if (item.material_id && (!item.material_code || !item.material_name)) {
        const [[mat]] = await conn.execute(
          'SELECT id, code, name, specs, unit_id, supplier_id, cost_price FROM materials WHERE id = ? AND deleted_at IS NULL LIMIT 1',
          [item.material_id]
        );
        if (mat) {
          item.material_code = item.material_code || mat.code;
          item.material_name = item.material_name || mat.name;
          item.specification = item.specification || mat.specs || '';
          item.unit_id = item.unit_id || mat.unit_id;
          item.supplier_id = item.supplier_id || mat.supplier_id;
          item.m_code = item.m_code || mat.code;
          item.m_name = item.m_name || mat.name;
        }
      }
      if (!item.material_id || !item.material_code || !item.material_name) {
        const materialLabel = item.material_code || item.m_code || '所选物料';
        throw new Error(
          `采购申请 ${requisition.requisition_number || requisitionId} 的物料“${materialLabel}”资料不完整，请编辑申请单后重新选择有效物料`
        );
      }
      // 回写明细，避免下次再失败
      await conn.execute(
        `UPDATE purchase_requisition_items
         SET material_id = ?, material_code = ?, material_name = ?,
             specification = COALESCE(NULLIF(specification, ''), ?),
             unit_id = COALESCE(unit_id, ?)
         WHERE id = ?`,
        [
          item.material_id,
          item.material_code,
          item.material_name,
          item.specification || '',
          item.unit_id || null,
          item.id,
        ]
      );
    }

    // Submission retries and manual partial conversions share the same requisition
    // lock. Allocate only the unfulfilled quantity across its material lines.
    const [activeOrderItems] = await conn.execute(
      `SELECT poi.material_id, poi.quantity FROM purchase_order_items poi
       JOIN purchase_orders po ON po.id = poi.order_id
       WHERE po.requisition_id = ? AND po.deleted_at IS NULL AND po.status NOT IN ('cancelled', 'rejected')
       ORDER BY po.id, poi.id FOR UPDATE`,
      [requisitionId]
    );
    const allocated = new Map();
    for (const item of activeOrderItems)
      allocated.set(
        Number(item.material_id),
        Precision.add(allocated.get(Number(item.material_id)) || 0, Number(item.quantity) || 0)
      );
    itemsRows = itemsRows
      .map((item) => {
        const used = allocated.get(Number(item.material_id)) || 0;
        const required = Number(item.quantity) || 0;
        allocated.set(Number(item.material_id), Math.max(0, Precision.sub(used, required)));
        return {
          ...item,
          quantity: Math.max(0, Precision.round(Precision.sub(required, used), 6)),
        };
      })
      .filter((item) => item.quantity > 0);
    if (!itemsRows.length) {
      await PurchaseOrderService.syncRequisitionStatusFromOrders(conn, requisitionId);
      if (useOwnConn) await conn.commit();
      return [];
    }
    const materialIds = [...new Set(itemsRows.map((item) => Number(item.material_id)))].sort(
      (a, b) => a - b
    );
    await conn.query('SELECT id FROM materials WHERE id IN (?) ORDER BY id FOR SHARE', [
      materialIds,
    ]);

    const defaultTaxRate = normalizeTaxRate(financeConfig.get('tax.defaultVATRate', 0), 0);
    const resolvedPrices = await PurchasePriceService.resolvePurchasePrices(
      conn,
      itemsRows.map((item) => ({
        materialId: item.material_id,
        materialCode: item.material_code || item.m_code,
        supplierId: item.supplier_id,
      }))
    );

    const supplierIdsToLoad = [
      ...new Set(
        resolvedPrices
          .map((priceInfo) => Number(priceInfo?.supplier_id))
          .filter((supplierId) => Number.isInteger(supplierId) && supplierId > 0)
      ),
    ];
    const supplierDetails = new Map();
    if (supplierIdsToLoad.length > 0) {
      const [supplierRows] = await conn.execute(
        `SELECT id, name, contact_person, contact_phone
         FROM suppliers
         WHERE id IN (${supplierIdsToLoad.map(() => '?').join(',')}) AND deleted_at IS NULL`,
        supplierIdsToLoad
      );
      supplierRows.forEach((supplier) => {
        supplierDetails.set(Number(supplier.id), supplier);
      });
    }

    itemsRows.forEach((item, index) => {
      const priceInfo = resolvedPrices[index] || {};
      const resolvedSupplierId = item.supplier_id || priceInfo.supplier_id || null;
      const supplierDetail = resolvedSupplierId
        ? supplierDetails.get(Number(resolvedSupplierId))
        : null;
      const resolvedTaxRate = normalizeTaxRate(priceInfo.tax_rate, defaultTaxRate);
      item.resolved_supplier_id = resolvedSupplierId;
      item.resolved_supplier_name =
        item.supplier_name || supplierDetail?.name || priceInfo.last_supplier || null;
      item.resolved_supplier_contact_person =
        item.supplier_contact_person || supplierDetail?.contact_person || null;
      item.resolved_supplier_contact_phone =
        item.supplier_contact_phone || supplierDetail?.contact_phone || null;
      item.material_price = toNumber(priceInfo.price, 0);
      item.tax_rate = resolvedTaxRate;
      item.price_source = priceInfo.source || 'none';
    });

    // 按供应商分组物料。物料主数据没有供应商时，回退使用最近采购/入库历史中的供应商。
    const NO_SUPPLIER_KEY = '__no_supplier__';
    const itemsBySupplier = {};

    for (const item of itemsRows) {
      const groupKey = item.resolved_supplier_id || NO_SUPPLIER_KEY;
      if (!itemsBySupplier[groupKey]) {
        itemsBySupplier[groupKey] = {
          supplier_id: item.resolved_supplier_id || null,
          supplier_name: item.resolved_supplier_name || null,
          contact_person: item.resolved_supplier_contact_person || null,
          contact_phone: item.resolved_supplier_contact_phone || null,
          items: [],
        };
      }
      itemsBySupplier[groupKey].items.push(item);
    }

    if (itemsBySupplier[NO_SUPPLIER_KEY]) {
      const missingMaterials = itemsBySupplier[NO_SUPPLIER_KEY].items
        .map((item) => item.material_code || item.m_code || item.material_name || item.material_id)
        .join(', ');
      logger.warn(
        `Purchase requisition has materials without supplier history: requisitionId=${requisitionId}, materials=${missingMaterials}`
      );
    }

    const purchaseModel = require('../../models/purchase');

    // 为每个供应商生成采购订单
    for (const supplierId in itemsBySupplier) {
      const supplierData = itemsBySupplier[supplierId];
      const orderNo = await purchaseModel.generateOrderNo(conn);

      const calculatedItems = supplierData.items.map((item) => {
        const quantity = toNumber(item.quantity, 0);
        const price = toNumber(item.material_price, 0);
        const subtotal = lineAmount(quantity, price);
        const taxRate = normalizeTaxRate(item.tax_rate, defaultTaxRate);
        const itemTaxAmount = calculateTaxAmount(subtotal, taxRate);

        return {
          ...item,
          quantity,
          price,
          subtotal,
          tax_rate: taxRate,
          tax_amount: itemTaxAmount,
        };
      });
      const subtotal = sumMoney(calculatedItems.map((item) => item.subtotal));
      const taxAmountTotal = sumMoney(calculatedItems.map((item) => item.tax_amount));
      const totalAmount = roundMoney(subtotal + taxAmountTotal);

      // created_by 优先用申请单原始值，fallback 到提交人（actorId），
      // 兼容历史脏数据（早期录入时 created_by 可能为 NULL）。
      const createdBy = firstValidUserId(requisition.created_by, actorId);
      if (!createdBy) {
        throw new Error(
          `采购申请 ${requisition.requisition_number || requisitionId} 缺少责任人，不能自动生成采购订单（请确认申请单创建人或提交人信息）`
        );
      }

      const [orderResult] = await conn.execute(
        `INSERT INTO purchase_orders (
          order_no, order_date, supplier_id, supplier_name, contract_code,
          expected_delivery_date, contact_person, contact_phone,
          subtotal, tax_rate, tax_amount, total_amount, remarks, status, requisition_id, requisition_number, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderNo,
          currentDateString(),
          supplierData.supplier_id,
          supplierData.supplier_name || '待指定',
          requisition.contract_code || null,
          null,
          supplierData.contact_person,
          supplierData.contact_phone,
          subtotal,
          defaultTaxRate,
          taxAmountTotal,
          totalAmount,
          `由采购申请 ${requisition.requisition_number || requisitionId} 自动生成`,
          'draft',
          requisitionId,
          requisition.requisition_number,
          createdBy,
        ]
      );
      const orderId = orderResult.insertId;

      // 通过统一 API 插入订单明细（PurchaseOrderService 负责字段映射和校验）
      const orderItems = calculatedItems.map((item) => ({
        material_id: item.material_id,
        material_code: item.material_code || item.m_code,
        material_name: item.material_name || item.m_name,
        specification: item.material_specs || item.specification,
        unit_id: item.unit_id || item.m_unit_id,
        price: item.price,
        quantity: item.quantity,
        tax_rate: item.tax_rate,
        tax_amount: item.tax_amount,
        total_price: item.subtotal,
      }));
      await PurchaseOrderService.insertOrderItems(conn, orderId, orderItems);

      generatedOrders.push({
        order_id: orderId,
        order_no: orderNo,
        supplier_name: supplierData.supplier_name,
        total_amount: totalAmount,
        items_count: supplierData.items.length,
      });

      // 自动创建单据关联。关联失败会破坏采购申请到采购订单的闭环，必须回滚重试。
      const DocumentLinkService = require('./DocumentLinkService');
      await DocumentLinkService.tryAutoLink(
        DocType.PURCHASE_REQUISITION,
        requisitionId,
        requisition.requisition_number,
        DocType.PURCHASE_ORDER,
        orderId,
        orderNo,
        null,
        conn
      );

      logger.info(
        `Purchase order generated from requisition: orderNo=${orderNo}, supplierName=${supplierData.supplier_name}, itemCount=${supplierData.items.length}`
      );
    }

    await PurchaseOrderService.syncRequisitionStatusFromOrders(conn, requisitionId);

    logger.info(
      `Purchase requisition auto-order generation completed: requisitionId=${requisitionId}, orderCount=${generatedOrders.length}`
    );

    if (useOwnConn) await conn.commit();
    return generatedOrders;
  } catch (err) {
    if (useOwnConn) await conn.rollback();
    logger.error(`采购申请 ${requisitionId} 自动生成采购订单失败:`, err);
    throw err;
  } finally {
    if (useOwnConn) conn.release();
  }
}

module.exports = { generateOrdersFromRequisition };
