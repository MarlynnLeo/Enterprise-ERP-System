const db = require('../../../config/db');
const SystemConfigService = require('../../system/SystemConfigService');
const apModel = require('../../../models/ap');
const { financeConfig } = require('../../../config/financeConfig');
const { resolveActorUserId } = require('../../../utils/userUtils');
const DocumentLinkService = require('../../business/DocumentLinkService');
const { pickLineMetadata, pickCommonLineMetadata } = require('../../finance/voucherLineMetadata');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
const { normalizeTaxRate, roundMoney, calculateLines } = require('../../../utils/money');
const {
  resolveUnitPrice,
  sqlUnitPriceExpr,
  sqlNonZeroUnitPrice,
} = require('../../../utils/unitPriceFields');
const {
  addDaysToDateString,
  currentDateString,
  toLocalDateString,
} = require('../../../utils/dateUtils');

// ==================== 采购模块集成 ====================

/**
 * 生成应付发票
 */
async function generateAPInvoiceFromPurchaseReceipt(purchaseReceipt, userId = null, options = {}) {
  // 默认关闭自动生成；手工接口传 force:true 可绕过开关
  const autoGenerate =
    options.force === true || (await SystemConfigService.get('auto_generate_ap_invoice', false));
  if (!autoGenerate) {
    return {
      skipped: true,
      message: '自动生成应付发票已关闭，请在会计凭证中选择「采购入库单」手工生成',
    };
  }

  const isExternalConn = !!options.connection;
  const connection = options.connection || (await db.pool.getConnection());
  try {
    if (!isExternalConn) await connection.beginTransaction();
    await this.requireApprovedInventoryPosting(
      connection,
      'purchase_receipt',
      purchaseReceipt.receipt_no,
      purchaseReceipt.id
    );
    await this.lockSourceDocument(connection, 'purchase_receipts', purchaseReceipt.id);

    const [receiptAmountRows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(pri.qualified_quantity * COALESCE(
            NULLIF(${sqlUnitPriceExpr('pri', 'purchase_receipt_items')}, 0),
            NULLIF(${sqlUnitPriceExpr('poi', 'purchase_order_items')}, 0),
            NULLIF(m.cost_price, 0),
            0
          )), 0), 2) AS subtotal
         FROM purchase_receipt_items pri
         LEFT JOIN purchase_receipts pr ON pri.receipt_id = pr.id
         LEFT JOIN purchase_orders po ON pr.order_id = po.id
         LEFT JOIN purchase_order_items poi ON poi.id = pri.order_item_id AND po.id = poi.order_id
         LEFT JOIN materials m ON pri.material_id = m.id
         WHERE pri.receipt_id = ?`,
      [purchaseReceipt.id]
    );
    const expectedSubtotalAmount = roundMoney(receiptAmountRows[0]?.subtotal || 0);
    const expectedTaxAmount = this.resolveTaxAmount(
      expectedSubtotalAmount,
      purchaseReceipt.total_tax_amount,
      purchaseReceipt.tax_rate
    );
    const expectedTotalAmount = roundMoney(expectedSubtotalAmount + expectedTaxAmount);

    const existingInvoice =
      (await this.findExistingInvoiceBySource(
        connection,
        'ap_invoices',
        'purchase_receipt',
        purchaseReceipt.id
      )) ||
      (await this.findExistingInvoiceBySource(
        connection,
        'ap_invoices',
        'inbound',
        purchaseReceipt.id
      ));
    if (existingInvoice) {
      this.assertMoneyMatches(existingInvoice.total_amount, expectedTotalAmount, '应付发票');
      await DocumentLinkService.tryAutoLink(
        DocType.PURCHASE_RECEIPT,
        purchaseReceipt.id,
        purchaseReceipt.receipt_no,
        DocType.AP_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        userId || null,
        connection
      );
      await connection.execute(
        "UPDATE purchase_receipts SET invoice_status = 'invoiced', updated_at = NOW() WHERE id = ? AND deleted_at IS NULL",
        [purchaseReceipt.id]
      );
      if (!isExternalConn) await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        amount: existingInvoice.total_amount,
        message: '应付发票已存在',
      };
    }

    // 已取消票仍占 uq_source 时先释放，否则 INSERT 会 Duplicate entry
    await this.releaseStaleInactiveSource(
      connection,
      'ap_invoices',
      'purchase_receipt',
      purchaseReceipt.id
    );

    // 批量解析科目ID（1次查询替代4次）
    const accountIds = await this.resolveAccountIds(['ACCOUNTS_PAYABLE', 'GR_IR']);
    const payableAccountId = accountIds.ACCOUNTS_PAYABLE;
    const purchaseCostAccountId = accountIds.GR_IR;
    await this.loadConfigurations();

    const invoiceNumber = await this.generateInvoiceNumber('AP', connection);

    let [receiptItems] = await connection.execute(
      `SELECT pri.material_id, pri.qualified_quantity as quantity,
                COALESCE(
                  NULLIF(${sqlUnitPriceExpr('pri', 'purchase_receipt_items')}, 0),
                  NULLIF(${sqlUnitPriceExpr('poi', 'purchase_order_items')}, 0),
                  NULLIF(m.cost_price, 0),
                  0
                ) AS price,
                COALESCE(
                  NULLIF(${sqlUnitPriceExpr('pri', 'purchase_receipt_items')}, 0),
                  NULLIF(${sqlUnitPriceExpr('poi', 'purchase_order_items')}, 0),
                  NULLIF(m.cost_price, 0),
                  0
                ) AS unit_price,
                m.name as material_name, m.code as material_code, m.specs as specs, u.name AS unit_name
         FROM purchase_receipt_items pri
         LEFT JOIN purchase_receipts pr ON pri.receipt_id = pr.id
         LEFT JOIN purchase_orders po ON pr.order_id = po.id
         LEFT JOIN purchase_order_items poi ON poi.id = pri.order_item_id AND po.id = poi.order_id
         LEFT JOIN materials m ON pri.material_id = m.id
         LEFT JOIN units u ON u.id = pri.unit_id
         WHERE pri.receipt_id = ?`,
      [purchaseReceipt.id]
    );

    if (receiptItems.length === 0) {
      await connection.rollback();
      throw new Error(
        `采购入库单 ${purchaseReceipt.receipt_no || '该采购入库单'} 没有明细，不能生成应付发票`
      );
    }

    // 预览确认覆盖（仅认 camelCase）
    const overrides =
      options.overrides && typeof options.overrides === 'object' ? options.overrides : null;
    if (Array.isArray(overrides?.items) && overrides.items.length) {
      receiptItems = overrides.items.map((raw) => {
        const unitPrice = parseFloat(raw.unit_price ?? raw.price) || 0;
        const qty = parseFloat(raw.quantity) || 0;
        return {
          material_id: raw.material_id || raw.product_id || null,
          quantity: qty,
          unit_name: raw.unit_name ?? raw.unitName ?? null,
          price: unitPrice,
          unit_price: unitPrice,
          material_name: raw.material_name || raw.product_name || raw.material_code || null,
          material_code: raw.material_code || null,
          specs: raw.specs || null,
          description: raw.description || null,
        };
      });
    }

    // 精度：整数分运算
    const subtotalAmount =
      receiptItems.reduce(
        (sum, item) =>
          sum +
          Math.round(
            (parseFloat(item.quantity) || 0) *
              (parseFloat(item.price || item.unit_price) || 0) *
              100
          ),
        0
      ) / 100;
    let taxRate = purchaseReceipt.tax_rate;
    if (overrides?.taxRate != null && overrides.taxRate !== '') {
      taxRate = normalizeTaxRate(overrides.taxRate, taxRate);
    }
    const taxAmount = this.resolveTaxAmount(
      subtotalAmount,
      overrides?.taxAmount ?? purchaseReceipt.total_tax_amount,
      taxRate
    );
    const totalAmount = roundMoney(subtotalAmount + taxAmount);
    if (subtotalAmount <= 0) {
      await connection.rollback();
      throw new Error(
        `采购入库单 ${purchaseReceipt.receipt_no || '该采购入库单'} 物料金额为0，不能生成应付发票`
      );
    }
    const invoiceDateStr = toLocalDateString(
      overrides?.invoiceDate || purchaseReceipt.receipt_date || currentDateString()
    );
    const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
    const createdBy = await resolveActorUserId(
      connection,
      userId,
      purchaseReceipt.created_by,
      financeConfig.get('system.defaultCreator', null)
    );

    const paymentTermDays = await this.resolvePartyPaymentTermDays(connection, {
      supplierId: purchaseReceipt.supplier_id || null,
    });
    const dueDateStr = addDaysToDateString(invoiceDateStr, paymentTermDays);

    // 进项税科目：覆盖 > 配置明细（222101），禁止静默落到总类
    let inputTaxAccountId = overrides?.accounts?.taxAccountId || null;
    if (!inputTaxAccountId) {
      try {
        const taxIds = await this.resolveAccountIds(['VAT_INPUT_TAX']);
        inputTaxAccountId = taxIds.VAT_INPUT_TAX;
      } catch {
        inputTaxAccountId = null;
      }
    }

    const invoiceData = {
      invoice_number: invoiceNumber,
      supplier_id: purchaseReceipt.supplier_id || null,
      invoice_date: invoiceDateStr,
      due_date: dueDateStr,
      total_amount: totalAmount,
      amount_excluding_tax: subtotalAmount,
      subtotal: subtotalAmount,
      tax_amount: taxAmount,
      tax_rate: taxRate,
      currency_code: 'CNY',
      exchange_rate: 1.0,
      status: '已确认',
      terms: this.formatPaymentTermsText(paymentTermDays),
      notes:
        overrides?.notes ||
        overrides?.description ||
        `由采购入库单 ${purchaseReceipt.receipt_no} 自动生成`,
      source_type: DocType.PURCHASE_RECEIPT,
      source_id: purchaseReceipt.id || null,
      supplier_name: purchaseReceipt.supplier_name || null,
      created_by: createdBy,
      skip_gl_entry: options.skipGlEntry === true,
      gl_entry: {
        ...pickLineMetadata(purchaseReceipt),
        period_id: currentPeriod?.id ?? null,
        payable_account_id: overrides?.accounts?.payableAccountId || payableAccountId,
        purchase_cost_account_id: overrides?.accounts?.costAccountId || purchaseCostAccountId,
        input_tax_account_id: inputTaxAccountId,
        created_by: createdBy,
        entry_lines: overrides?.entryLines || [],
      },
      items: receiptItems.map((item) => {
        const unitPrice = resolveUnitPrice(item);
        const qty = parseFloat(item.quantity || 0);
        return {
          material_id: item.material_id,
          material_name: item.material_name || item.material_code || '未命名物料',
          description: item.description || `采购物资 ${item.material_name || item.material_code}`,
          quantity: qty,
          unit_name: item.unit_name || null,
          price: unitPrice,
          unit_price: unitPrice,
          amount: Math.round(qty * unitPrice * 100) / 100,
        };
      }),
    };

    const invoiceId = await apModel.createInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.PURCHASE_RECEIPT,
      purchaseReceipt.id,
      purchaseReceipt.receipt_no,
      DocType.AP_INVOICE,
      invoiceId,
      invoiceNumber,
      createdBy,
      connection
    );
    await connection.execute(
      "UPDATE purchase_receipts SET invoice_status = 'invoiced', updated_at = NOW() WHERE id = ? AND deleted_at IS NULL",
      [purchaseReceipt.id]
    );
    if (!isExternalConn) await connection.commit();
    return {
      invoiceId,
      invoiceNumber,
      amount: totalAmount,
      currencyCode: 'CNY',
      exchangeRate: 1,
      voucherSource: {
        partyId: invoiceData.supplier_id,
        items: invoiceData.items,
        subtotal: subtotalAmount,
        taxAmount,
        commonMetadata: pickCommonLineMetadata(purchaseReceipt),
      },
    };
  } catch (error) {
    if (!isExternalConn) await connection.rollback();
    throw error;
  } finally {
    if (!isExternalConn) connection.release();
  }
}

/**
 * 从采购订单手工生成应付发票 + 会计凭证
 * 幂等键：source_type=purchase_order + source_id=orderId
 * @param {Object} purchaseOrder - 采购订单主表行
 * @param {number|null} userId
 * @param {Object} options - { force: true } 绕过 auto_generate 开关（手工入口必传）
 */
async function generateAPInvoiceFromPurchaseOrder(purchaseOrder, userId = null, options = {}) {
  const autoGenerate =
    options.force === true || (await SystemConfigService.get('auto_generate_ap_invoice', false));
  if (!autoGenerate) {
    return { skipped: true, message: '自动生成应付发票已关闭，请在会计凭证中手工选择入库单生成' };
  }

  // 例外路径：默认关闭订单级应付（专业路径=入库）
  const allowOrderLevel =
    options.allowOrderLevel === true ||
    (await SystemConfigService.get('enable_order_level_ap_invoice', false));
  if (!allowOrderLevel) {
    return {
      skipped: true,
      message:
        '订单级应付已禁用（专业路径：请按采购入库单开票）。例外请设置 enable_order_level_ap_invoice 或 allowOrderLevel',
    };
  }

  if (!purchaseOrder?.id) {
    throw new Error('采购订单 ID 缺失，不能生成应付发票');
  }

  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const [receiptRows] = await connection.execute(
      `SELECT id, receipt_no
           FROM purchase_receipts
          WHERE order_id = ?
            AND deleted_at IS NULL
            AND status = 'completed'
          ORDER BY receipt_no`,
      [purchaseOrder.id]
    );
    if (!receiptRows.length) {
      throw new Error(
        `订单 ${purchaseOrder.order_no || '该订单'} 尚无已完成采购入库单，不能生成应付凭证`
      );
    }
    for (const receipt of receiptRows) {
      await this.requireApprovedInventoryPosting(
        connection,
        'purchase_receipt',
        receipt.receipt_no,
        receipt.id
      );
    }
    await this.lockSourceDocument(connection, 'purchase_orders', purchaseOrder.id);

    const { INACTIVE_INVOICE_STATUSES } = require('../../../constants/financeConstants');
    const inactivePh = INACTIVE_INVOICE_STATUSES.map(() => '?').join(', ');
    const [receiptAp] = await connection.execute(
      `SELECT ap.id, ap.invoice_number, pr.receipt_no
         FROM purchase_receipts pr
         JOIN ap_invoices ap
           ON ap.source_type = 'purchase_receipt' AND ap.source_id = pr.id
          AND ap.status NOT IN (${inactivePh})
         WHERE pr.deleted_at IS NULL AND pr.order_id = ?
         LIMIT 1`,
      [...INACTIVE_INVOICE_STATUSES, purchaseOrder.id]
    );
    if (receiptAp.length) {
      await connection.rollback();
      throw new Error(
        `订单 ${purchaseOrder.order_no || '该订单'} 关联入库 ${receiptAp[0].receipt_no} ` +
          `已有入库级应付 ${receiptAp[0].invoice_number}，禁止再开订单级应付`
      );
    }

    // purchase_order_items 权威列 = price（见 unitPriceFields）
    const [orderAmountRows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(quantity * COALESCE(NULLIF(price, 0), 0)), 0), 2) AS subtotal
         FROM purchase_order_items
         WHERE order_id = ?`,
      [purchaseOrder.id]
    );
    const expectedSubtotalAmount = roundMoney(orderAmountRows[0]?.subtotal || 0);
    const expectedTaxAmount = this.resolveTaxAmount(
      expectedSubtotalAmount,
      purchaseOrder.tax_amount,
      purchaseOrder.tax_rate
    );
    const expectedTotalAmount = roundMoney(expectedSubtotalAmount + expectedTaxAmount);

    const existingInvoice = await this.findExistingInvoiceBySource(
      connection,
      'ap_invoices',
      'purchase_order',
      purchaseOrder.id
    );
    if (existingInvoice) {
      this.assertMoneyMatches(existingInvoice.total_amount, expectedTotalAmount, '应付发票');
      await DocumentLinkService.tryAutoLink(
        DocType.PURCHASE_ORDER,
        purchaseOrder.id,
        purchaseOrder.order_no,
        DocType.AP_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        userId || null,
        connection
      );

      const [existingGl] = await connection.execute(
        `SELECT id, entry_number FROM gl_entries
           WHERE document_number = ? AND COALESCE(is_reversed, 0) = 0
           ORDER BY id DESC LIMIT 1`,
        [existingInvoice.invoice_number]
      );
      await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        amount: existingInvoice.total_amount,
        entryId: existingGl?.[0]?.id || null,
        entryNumber: existingGl?.[0]?.entry_number || null,
        message: '应付发票已存在',
      };
    }

    // 采购订单级手工开票：借采购成本 / 贷应付账款（与确认应付发票凭证一致）
    const accountIds = await this.resolveAccountIds(['ACCOUNTS_PAYABLE', 'PURCHASE_COST']);
    const payableAccountId = accountIds.ACCOUNTS_PAYABLE;
    const purchaseCostAccountId = accountIds.PURCHASE_COST;
    await this.loadConfigurations();

    const invoiceNumber = await this.generateInvoiceNumber('AP', connection);

    const [orderItems] = await connection.execute(
      `SELECT poi.material_id,
                poi.quantity,
                ${sqlNonZeroUnitPrice('poi', 'purchase_order_items', 0)} AS price,
                ${sqlNonZeroUnitPrice('poi', 'purchase_order_items', 0)} AS unit_price,
                poi.tax_rate,
                m.name AS material_name,
                m.code AS material_code,
                m.specs AS specs
         FROM purchase_order_items poi
         LEFT JOIN materials m ON poi.material_id = m.id
         WHERE poi.order_id = ?`,
      [purchaseOrder.id]
    );

    if (orderItems.length === 0) {
      await connection.rollback();
      throw new Error(`采购订单 ${purchaseOrder.order_no || '该订单'} 没有明细，不能生成应付发票`);
    }

    const subtotalAmount =
      orderItems.reduce(
        (sum, item) =>
          sum + Math.round(parseFloat(item.quantity || 0) * resolveUnitPrice(item) * 100),
        0
      ) / 100;
    const taxRate = purchaseOrder.tax_rate ?? orderItems[0]?.tax_rate ?? 0;
    const taxAmount = this.resolveTaxAmount(subtotalAmount, purchaseOrder.tax_amount, taxRate);
    const totalAmount = roundMoney(subtotalAmount + taxAmount);

    if (subtotalAmount <= 0) {
      await connection.rollback();
      throw new Error(
        `采购订单 ${purchaseOrder.order_no || '该订单'} 物料金额为0，不能生成应付发票`
      );
    }

    const invoiceDateStr = toLocalDateString(
      purchaseOrder.order_date || purchaseOrder.delivery_date || currentDateString()
    );
    const paymentTermDays = await this.resolvePartyPaymentTermDays(connection, {
      supplierId: purchaseOrder.supplier_id || null,
      // PO 优先用自身 payment_term_days；无则回落供应商主数据/系统默认
      orderTerms:
        purchaseOrder.payment_term_days != null && purchaseOrder.payment_term_days !== ''
          ? purchaseOrder.payment_term_days
          : purchaseOrder.payment_terms || null,
    });
    const dueDateStr = addDaysToDateString(invoiceDateStr, paymentTermDays);
    const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
    const createdBy = await resolveActorUserId(
      connection,
      userId,
      purchaseOrder.created_by,
      purchaseOrder.creator,
      financeConfig.get('system.defaultCreator', null)
    );

    let supplierName = purchaseOrder.supplier_name || null;
    if (!supplierName && purchaseOrder.supplier_id) {
      const [supplierRows] = await connection.execute(
        'SELECT name FROM suppliers WHERE id = ? LIMIT 1',
        [purchaseOrder.supplier_id]
      );
      supplierName = supplierRows[0]?.name || null;
    }

    let inputTaxAccountId = null;
    try {
      const taxIds = await this.resolveAccountIds(['VAT_INPUT_TAX']);
      inputTaxAccountId = taxIds.VAT_INPUT_TAX;
    } catch {
      inputTaxAccountId = null;
    }

    const invoiceData = {
      invoice_number: invoiceNumber,
      supplier_id: purchaseOrder.supplier_id || null,
      invoice_date: invoiceDateStr,
      due_date: dueDateStr,
      total_amount: totalAmount,
      amount_excluding_tax: subtotalAmount,
      subtotal: subtotalAmount,
      tax_amount: taxAmount,
      tax_rate: taxRate,
      currency_code: 'CNY',
      exchange_rate: 1.0,
      status: '已确认',
      terms: this.formatPaymentTermsText(paymentTermDays),
      notes: options.force
        ? `由采购订单 ${purchaseOrder.order_no} 手工生成`
        : `由采购订单 ${purchaseOrder.order_no} 自动生成`,
      source_type: DocType.PURCHASE_ORDER,
      source_id: purchaseOrder.id || null,
      supplier_name: supplierName,
      created_by: createdBy,
      gl_entry: {
        period_id: currentPeriod?.id ?? null,
        payable_account_id: payableAccountId,
        purchase_cost_account_id: purchaseCostAccountId,
        input_tax_account_id: inputTaxAccountId,
        created_by: createdBy,
      },
      items: orderItems.map((item) => {
        const unitPrice = resolveUnitPrice(item);
        const qty = parseFloat(item.quantity || 0);
        return {
          material_id: item.material_id,
          material_name: item.material_name || item.material_code || '未命名物料',
          description: `采购物资 ${item.material_name || item.material_code}`,
          quantity: qty,
          price: unitPrice,
          unit_price: unitPrice,
          amount: Math.round(qty * unitPrice * 100) / 100,
        };
      }),
    };

    const invoiceId = await apModel.createInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.PURCHASE_ORDER,
      purchaseOrder.id,
      purchaseOrder.order_no,
      DocType.AP_INVOICE,
      invoiceId,
      invoiceNumber,
      createdBy,
      connection
    );

    const [glRows] = await connection.execute(
      `SELECT id, entry_number FROM gl_entries
         WHERE document_number = ? AND COALESCE(is_reversed, 0) = 0
         ORDER BY id DESC LIMIT 1`,
      [invoiceNumber]
    );

    await connection.commit();
    return {
      invoiceId,
      invoiceNumber,
      amount: totalAmount,
      entryId: glRows?.[0]?.id || null,
      entryNumber: glRows?.[0]?.entry_number || null,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * 生成采购红字发票
 */
async function generateAPCreditNoteFromPurchaseReturn(purchaseReturn, externalConn = null) {
  const autoGenerate = await SystemConfigService.get('auto_generate_ap_credit_note', false);
  if (!autoGenerate) return { skipped: true, message: '自动生成红字应付已关闭' };

  const isExternalConn = !!externalConn;
  const connection = externalConn || (await db.pool.getConnection());
  try {
    if (!isExternalConn) await connection.beginTransaction();
    await this.requireApprovedInventoryPosting(
      connection,
      'purchase_return',
      purchaseReturn.return_no
    );
    await this.lockSourceDocument(connection, 'purchase_returns', purchaseReturn.id);

    const existingInvoice = await this.findExistingInvoiceBySource(
      connection,
      'ap_invoices',
      'purchase_return',
      purchaseReturn.id
    );
    if (existingInvoice) {
      await DocumentLinkService.tryAutoLink(
        DocType.PURCHASE_RETURN,
        purchaseReturn.id,
        purchaseReturn.return_no,
        DocType.AP_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        purchaseReturn.created_by || null,
        connection
      );
      if (!isExternalConn) await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        amount: existingInvoice.total_amount,
        message: '采购红字发票已存在',
      };
    }

    // 批量解析科目ID（1次查询替代4次）
    const accountIds = await this.resolveAccountIds(['ACCOUNTS_PAYABLE', 'GR_IR']);
    const payableAccountId = accountIds.ACCOUNTS_PAYABLE;
    const purchaseCostAccountId = accountIds.GR_IR;
    await this.loadConfigurations();

    const invoiceNumber = await this.generateInvoiceNumber('AP', connection);

    const [returnItems] = await connection.execute(
      `SELECT pri.material_id,
                COALESCE(pri.material_name, m.name) AS material_name,
                COALESCE(pri.material_code, m.code) AS material_code,
                m.specs as specs,
                pri.return_quantity,
                COALESCE(source_item.tax_rate, poi.tax_rate, po.tax_rate, 0) AS tax_rate,
                COALESCE(
                  NULLIF(${sqlUnitPriceExpr('pri', 'purchase_return_items')}, 0),
                  NULLIF(${sqlUnitPriceExpr('poi', 'purchase_order_items')}, 0),
                  NULLIF(m.cost_price, 0),
                  0
                ) AS price,
                COALESCE(
                  NULLIF(${sqlUnitPriceExpr('pri', 'purchase_return_items')}, 0),
                  NULLIF(${sqlUnitPriceExpr('poi', 'purchase_order_items')}, 0),
                  NULLIF(m.cost_price, 0),
                  0
                ) AS unit_price
         FROM purchase_return_items pri
         LEFT JOIN purchase_returns pr ON pri.return_id = pr.id
         LEFT JOIN purchase_receipts prec ON pr.receipt_id = prec.id
         LEFT JOIN purchase_receipt_items source_item ON source_item.id = pri.receipt_item_id
         LEFT JOIN purchase_orders po ON prec.order_id = po.id
         LEFT JOIN purchase_order_items poi ON poi.id = source_item.order_item_id AND po.id = poi.order_id
         LEFT JOIN materials m ON pri.material_id = m.id
         WHERE pri.return_id = ?`,
      [purchaseReturn.id]
    );

    if (returnItems.length === 0) {
      if (!isExternalConn) await connection.rollback();
      throw new Error(
        `采购退货单 ${purchaseReturn.return_no || '该采购退货单'} 没有明细，不能生成红字应付发票`
      );
    }

    // ✅ 精度修复：整数运算
    const amounts = calculateLines(
      returnItems.map((item) => ({ ...item, quantity: item.return_quantity })),
      { defaultTaxRate: 0 }
    );
    const totalAmount = amounts.totalAmount;
    const creditNoteAmount = -Math.abs(totalAmount);
    if (totalAmount === 0) {
      if (!isExternalConn) await connection.rollback();
      throw new Error(
        `采购退货单 ${purchaseReturn.return_no || '该采购退货单'} 金额为0，不能生成红字应付发票`
      );
    }

    const invoiceDateStr = toLocalDateString(purchaseReturn.return_date || currentDateString());
    const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
    const createdBy = await resolveActorUserId(
      connection,
      purchaseReturn.created_by,
      financeConfig.get('system.defaultCreator', null)
    );

    const invoiceData = {
      invoice_number: invoiceNumber,
      supplier_id: purchaseReturn.supplier_id || null,
      invoice_date: invoiceDateStr,
      due_date: invoiceDateStr,
      total_amount: creditNoteAmount,
      amount_excluding_tax: -amounts.subtotal,
      tax_amount: -amounts.taxAmount,
      tax_rate: amounts.subtotal ? amounts.taxAmount / amounts.subtotal : 0,
      currency_code: 'CNY',
      exchange_rate: 1.0,
      status: '已确认',
      notes: `【红字发票】采购退货单 ${purchaseReturn.return_no} 冲减`,
      source_type: DocType.PURCHASE_RETURN,
      source_id: purchaseReturn.id || null,
      supplier_name: purchaseReturn.supplier_name || null,
      created_by: createdBy,
      gl_entry: {
        period_id: currentPeriod?.id ?? null,
        payable_account_id: payableAccountId,
        purchase_cost_account_id: purchaseCostAccountId,
        created_by: createdBy,
      },
      items: returnItems.map((item) => {
        const unitPrice = resolveUnitPrice(item);
        const qty = parseFloat(item.return_quantity || 0);
        return {
          material_id: item.material_id,
          material_name: item.material_name || item.material_code || '未命名物料',
          description: `退货冲减 ${item.material_name || item.material_code}`,
          quantity: -qty,
          price: unitPrice,
          unit_price: unitPrice,
          amount: -Math.round(qty * unitPrice * 100) / 100,
        };
      }),
    };

    const invoiceId = await apModel.createInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.PURCHASE_RETURN,
      purchaseReturn.id,
      purchaseReturn.return_no,
      DocType.AP_INVOICE,
      invoiceId,
      invoiceNumber,
      purchaseReturn.created_by || 0,
      connection
    );
    if (!isExternalConn) await connection.commit();
    return { invoiceId, invoiceNumber, amount: creditNoteAmount };
  } catch (error) {
    if (!isExternalConn) await connection.rollback();
    throw error;
  } finally {
    if (!isExternalConn) connection.release();
  }
}

module.exports = {
  generateAPInvoiceFromPurchaseReceipt,
  generateAPInvoiceFromPurchaseOrder,
  generateAPCreditNoteFromPurchaseReturn,
};
