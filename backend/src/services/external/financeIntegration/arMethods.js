const db = require('../../../config/db');
const SystemConfigService = require('../../system/SystemConfigService');
const arModel = require('../../../models/ar');
const { financeConfig } = require('../../../config/financeConfig');
const { resolveActorUserId } = require('../../../utils/userUtils');
const DocumentLinkService = require('../../business/DocumentLinkService');
const SalesReturnValuationService = require('../../business/SalesReturnValuationService');
const SalesOutboundValuationService = require('../../business/SalesOutboundValuationService');
const {
  pickLineMetadata,
  resolveCommonLineMetadata,
} = require('../../finance/voucherLineMetadata');
const {
  resolveVoucherCurrency,
  resolveSameVoucherCurrency,
} = require('../../finance/invoiceVoucherLines');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
const { normalizeTaxRate, roundMoney, calculateLines } = require('../../../utils/money');
const { resolveUnitPrice } = require('../../../utils/unitPriceFields');
const {
  addDaysToDateString,
  currentDateString,
  toLocalDateString,
} = require('../../../utils/dateUtils');

/**
 * 从销售出库单按交货量生成应收发票（专业 ERP：invoice what you ship）
 * 幂等键：source_type=sales_outbound + source_id=outboundId
 */
async function generateARInvoiceFromSalesOutbound(
  outboundData,
  salesOrders = [],
  userId = null,
  options = {}
) {
  // 默认关闭自动生成；手工接口传 force:true 可绕过开关
  const autoGenerate =
    options.force === true || (await SystemConfigService.get('auto_generate_ar_invoice', false));
  if (!autoGenerate) {
    return {
      skipped: true,
      message: '自动生成应收发票已关闭，请在会计凭证中选择「销售出库单」手工生成',
    };
  }

  const outboundId = outboundData?.id;
  if (!outboundId) {
    throw new Error('出库单 ID 缺失，不能生成应收发票');
  }

  // options.connection：合并生成等外层事务；由外层 commit/rollback
  const isExternalConn = !!options.connection;
  const connection = options.connection || (await db.pool.getConnection());
  try {
    if (!isExternalConn) await connection.beginTransaction();
    await this.requireApprovedInventoryPosting(
      connection,
      'sales_outbound',
      outboundData.outbound_no
    );
    await this.lockSourceDocument(connection, 'sales_outbound', outboundId);

    const existingInvoice = await this.findExistingInvoiceBySource(
      connection,
      'ar_invoices',
      'sales_outbound',
      outboundId
    );
    if (existingInvoice) {
      if (!isExternalConn) await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        amount: existingInvoice.total_amount,
        message: '出库应收发票已存在',
      };
    }

    // 已取消应收仍占 uq_source 时先释放
    await this.releaseStaleInactiveSource(connection, 'ar_invoices', 'sales_outbound', outboundId);

    // 若仍存在按整单 SO 开的旧票（历史路径），跳过自动按出库开票，避免双重应收
    let orderList = Array.isArray(salesOrders) ? salesOrders.filter((o) => o?.id) : [];
    const itemRows = await SalesOutboundValuationService.getItems(connection, [outboundId]);

    if (!itemRows.length) {
      await connection.rollback();
      throw new Error(`出库单 ${outboundData.outbound_no || '该出库单'} 无明细，不能生成应收`);
    }

    // 使用实际出库成交价和各来源订单明细税率。
    const orderIds = [
      ...new Set(
        itemRows
          .map((r) => Number(r.source_order_id || r.header_order_id))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];
    if (orderIds.length === 0 && orderList.length) {
      orderList.forEach((o) => orderIds.push(Number(o.id)));
    }
    if (!orderIds.length) throw new Error('销售出库缺少来源订单，不能确定客户、币种和汇率');

    if (orderIds.length) {
      const [sourceOrders] = await connection.execute(
        `SELECT so.*, c.name AS customer_name FROM sales_orders so
           LEFT JOIN customers c ON c.id = so.customer_id
           WHERE so.id IN (${orderIds.map(() => '?').join(',')}) AND so.deleted_at IS NULL`,
        orderIds
      );
      if (sourceOrders.length !== new Set(orderIds).size) {
        throw new Error('销售出库的来源订单不完整，不能确定客户、币种和汇率');
      }
      orderList = sourceOrders;
    }
    for (const order of orderList) {
      const legacy = await this.findExistingInvoiceBySource(
        connection,
        'ar_invoices',
        'sales_order',
        order.id
      );
      if (
        legacy &&
        !['cancelled', '已取消', 'void', '作废'].includes(String(legacy.status || ''))
      ) {
        if (!isExternalConn) await connection.commit();
        return {
          skipped: true,
          invoiceId: legacy.id,
          invoiceNumber: legacy.invoice_number,
          amount: legacy.total_amount,
          message:
            `订单 ${order.order_no || '该订单'} 已有历史订单级应收（${legacy.invoice_number}），` +
            `为避免双重应收已跳过出库开票。专业路径应按出库量开票：请将旧票作废/红冲后，` +
            `再在「会计凭证→销售出库单」生成出库级应收。`,
          legacySource: 'sales_order',
          legacyInvoiceId: legacy.id,
        };
      }
    }

    const sourceCurrency = resolveSameVoucherCurrency(orderList);
    const commonMetadata = resolveCommonLineMetadata(orderList);
    const sourceCustomers = [
      ...new Set(orderList.map((order) => Number(order.customer_id)).filter(Boolean)),
    ];
    if (sourceCustomers.length > 1) throw new Error('同一出库单存在不同客户，请按客户分别生成应收');
    if (!sourceCustomers.length || orderList.some((order) => !Number(order.customer_id))) {
      throw new Error('销售来源订单缺少客户信息，不能生成应收凭证');
    }

    const valued = SalesOutboundValuationService.summarize(itemRows);
    let taxRate = valued.subtotal > 0 ? normalizeTaxRate(valued.taxAmount / valued.subtotal) : 0;
    let sourceTaxAmount = valued.taxAmount;

    const invoiceItems = [];
    let subtotalCents = 0;
    for (const row of itemRows) {
      const qty = parseFloat(row.quantity) || 0;
      if (qty <= 0) continue;
      const unitPrice = Number(row.unit_price) || 0;
      if (unitPrice <= 0) {
        await connection.rollback();
        throw new Error(
          `出库单 ${outboundData.outbound_no || outboundId} 物料“${row.material_code || '所选物料'}”缺少有效单价`
        );
      }
      const lineCents = Math.round(qty * unitPrice * 100);
      subtotalCents += lineCents;
      invoiceItems.push({
        product_id: row.material_id,
        product_name: row.material_name || row.material_code || '未命名物料',
        description: `销售出库 ${outboundData.outbound_no || outboundId} ${row.material_name || row.material_code || ''}`,
        quantity: qty,
        unit_name: row.unit_name || null,
        unit_price: unitPrice,
        amount: lineCents / 100,
        tax_rate: row.tax_percent,
        tax_amount: row.tax_amount,
      });
    }

    if (!invoiceItems.length) {
      await connection.rollback();
      throw new Error(`出库单 ${outboundData.outbound_no || '该出库单'} 无可开票数量`);
    }

    // 预览确认覆盖（仅认 camelCase：items / taxRate / taxAmount / invoiceDate / notes / accounts）
    const overrides =
      options.overrides && typeof options.overrides === 'object' ? options.overrides : null;
    if (Array.isArray(overrides?.items) && overrides.items.length) {
      sourceTaxAmount = null;
      invoiceItems.length = 0;
      subtotalCents = 0;
      for (const raw of overrides.items) {
        const qty = parseFloat(raw.quantity) || 0;
        const unitPrice = parseFloat(raw.unit_price ?? raw.unitPrice ?? raw.price) || 0;
        if (qty <= 0 || unitPrice < 0) continue;
        const lineCents = Math.round(qty * unitPrice * 100);
        subtotalCents += lineCents;
        const materialId = raw.product_id || raw.material_id || null;
        invoiceItems.push({
          product_id: materialId,
          product_name:
            raw.product_name ||
            raw.material_name ||
            raw.material_code ||
            raw.material_name ||
            raw.material_code ||
            '手工调整行',
          description: raw.description || `销售出库 ${outboundData.outbound_no || outboundId}`,
          quantity: qty,
          unit_name: raw.unit_name ?? raw.unitName ?? null,
          unit_price: unitPrice,
          amount: lineCents / 100,
        });
      }
      if (!invoiceItems.length) {
        await connection.rollback();
        throw new Error(
          `出库单 ${outboundData.outbound_no || outboundId} 覆盖明细无效，不能生成应收`
        );
      }
    }
    if (overrides?.taxRate != null && overrides.taxRate !== '') {
      taxRate = normalizeTaxRate(overrides.taxRate, taxRate);
      sourceTaxAmount = null;
    }

    const subtotalAmount = subtotalCents / 100;
    const taxAmount = this.resolveTaxAmount(
      subtotalAmount,
      overrides?.taxAmount ?? sourceTaxAmount,
      taxRate
    );
    const totalAmount = roundMoney(subtotalAmount + taxAmount);

    const accountIds = await this.resolveAccountIds(['ACCOUNTS_RECEIVABLE', 'SALES_REVENUE']);
    await this.loadConfigurations();
    const invoiceNumber = await this.generateInvoiceNumber('AR', connection);

    const invoiceDateStr = overrides?.invoiceDate
      ? toLocalDateString(overrides.invoiceDate)
      : currentDateString();
    const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
    const primaryOrder = orderList[0] || null;
    const createdBy = await resolveActorUserId(
      connection,
      userId,
      outboundData.created_by,
      primaryOrder?.created_by,
      financeConfig.get('system.defaultCreator', null)
    );

    const customerId =
      sourceCustomers[0] || outboundData.customer_id || primaryOrder?.customer_id || null;
    const customerName = primaryOrder?.customer_name || outboundData.customer_name || null;
    const paymentTermDays = await this.resolvePartyPaymentTermDays(connection, {
      customerId,
      orderTerms: primaryOrder?.payment_terms || null,
    });
    const dueDateStr = addDaysToDateString(invoiceDateStr, paymentTermDays);

    // 销项税科目：覆盖 > 配置明细（222102），禁止静默落到总类
    let outputTaxAccountId = overrides?.accounts?.taxAccountId || null;
    if (!outputTaxAccountId) {
      try {
        const taxIds = await this.resolveAccountIds(['VAT_OUTPUT_TAX']);
        outputTaxAccountId = taxIds.VAT_OUTPUT_TAX;
      } catch {
        outputTaxAccountId = null;
      }
    }

    const orderNos = orderList
      .map((o) => o.order_no)
      .filter(Boolean)
      .join(',');
    const defaultNotes = `由销售出库 ${outboundData.outbound_no || outboundId}${orderNos ? ` (订单 ${orderNos})` : ''} 按交货量自动生成`;
    const invoiceData = {
      invoice_number: invoiceNumber,
      customer_id: customerId,
      invoice_date: invoiceDateStr,
      due_date: dueDateStr,
      total_amount: totalAmount,
      amount_excluding_tax: subtotalAmount,
      subtotal: subtotalAmount,
      tax_amount: taxAmount,
      tax_rate: taxRate,
      ...sourceCurrency,
      status: '已确认',
      terms: this.formatPaymentTermsText(paymentTermDays),
      notes: overrides?.notes || overrides?.description || defaultNotes,
      source_type: DocType.SALES_OUTBOUND,
      source_id: outboundId,
      customer_name: customerName,
      created_by: createdBy,
      // 合并凭证：发票仍创建，跳过单票总账，由上层写一张合并分录
      skip_gl_entry: options.skipGlEntry === true,
      gl_entry: {
        ...commonMetadata,
        period_id: currentPeriod?.id ?? null,
        receivable_account_id:
          overrides?.accounts?.receivableAccountId || accountIds.ACCOUNTS_RECEIVABLE,
        income_account_id: overrides?.accounts?.incomeAccountId || accountIds.SALES_REVENUE,
        output_tax_account_id: outputTaxAccountId,
        created_by: createdBy,
        entry_lines: overrides?.entryLines || [],
      },
      items: invoiceItems,
    };

    const invoiceId = await arModel.createInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.SALES_OUTBOUND,
      outboundId,
      outboundData.outbound_no,
      DocType.AR_INVOICE,
      invoiceId,
      invoiceNumber,
      createdBy,
      connection
    );

    for (const oid of orderIds) {
      await this.refreshSalesOrderInvoiceStatus(connection, oid);
    }

    if (!isExternalConn) await connection.commit();
    return {
      invoiceId,
      invoiceNumber,
      amount: totalAmount,
      source: 'sales_outbound',
      currencyCode: sourceCurrency.currency_code,
      exchangeRate: sourceCurrency.exchange_rate,
      voucherSource: {
        partyId: customerId,
        items: invoiceItems,
        subtotal: subtotalAmount,
        taxAmount,
        commonMetadata,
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
 * 从销售订单自动生成应收发票（例外路径）
 * 专业主路径应为出库开票；若该订单已有出库级有效 AR，禁止再开订单级票，防双重应收。
 */
async function generateARInvoiceFromSalesOrder(salesOrder, userId = null, options = {}) {
  // 默认关闭自动生成；手工接口传 force:true 可绕过开关
  const autoGenerate =
    options.force === true || (await SystemConfigService.get('auto_generate_ar_invoice', false));
  if (!autoGenerate) {
    return {
      skipped: true,
      message: '自动生成应收发票已关闭，请在会计凭证中选择「销售出库单」手工生成',
    };
  }

  // 例外路径需显式 allowOrderLevel=true（或配置 enable_order_level_ar_invoice）
  const allowOrderLevel =
    options.allowOrderLevel === true ||
    (await SystemConfigService.get('enable_order_level_ar_invoice', false));
  if (!allowOrderLevel) {
    return {
      skipped: true,
      message:
        '订单级应收已禁用（专业路径：请按销售出库单开票）。如需例外请设置 enable_order_level_ar_invoice 或传 allowOrderLevel',
    };
  }

  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const [outboundRows] = await connection.execute(
      `SELECT DISTINCT so.outbound_no
           FROM sales_outbound so
          WHERE so.deleted_at IS NULL
            AND so.status IN ('completed', 'partial_completed')
            AND (
              so.order_id = ?
              OR EXISTS (
                SELECT 1
                  FROM sales_outbound_items soi
                 WHERE soi.outbound_id = so.id
                   AND soi.source_order_id = ?
              )
            )
          ORDER BY so.outbound_no`,
      [salesOrder.id, salesOrder.id]
    );
    if (!outboundRows.length) {
      throw new Error(
        `订单 ${salesOrder.order_no || '该订单'} 尚无已完成销售出库单，不能生成收入凭证`
      );
    }
    for (const outbound of outboundRows) {
      await this.requireApprovedInventoryPosting(
        connection,
        'sales_outbound',
        outbound.outbound_no
      );
    }
    await this.lockSourceDocument(connection, 'sales_orders', salesOrder.id);

    // 若订单关联出库已有有效 AR，禁止订单级开票
    const { INACTIVE_INVOICE_STATUSES } = require('../../../constants/financeConstants');
    const inactivePh = INACTIVE_INVOICE_STATUSES.map(() => '?').join(', ');
    const [outboundAr] = await connection.execute(
      `SELECT ar.id, ar.invoice_number, so.outbound_no
         FROM sales_outbound so
         JOIN ar_invoices ar
           ON ar.source_type = 'sales_outbound' AND ar.source_id = so.id
          AND ar.status NOT IN (${inactivePh})
         WHERE so.deleted_at IS NULL
           AND (so.order_id = ? OR so.id IN (
             SELECT outbound_id FROM sales_outbound_items WHERE source_order_id = ?
           ))
         LIMIT 1`,
      [...INACTIVE_INVOICE_STATUSES, salesOrder.id, salesOrder.id]
    );
    if (outboundAr.length) {
      await connection.rollback();
      throw new Error(
        `订单 ${salesOrder.order_no || '该订单'} 关联出库 ${outboundAr[0].outbound_no} ` +
          `已有出库级应收 ${outboundAr[0].invoice_number}，禁止再开订单级应收（防双重确认收入）`
      );
    }

    const [orderAmountRows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(quantity * unit_price), 0), 2) AS subtotal
         FROM sales_order_items
         WHERE order_id = ?`,
      [salesOrder.id]
    );
    const expectedSubtotalAmount = roundMoney(orderAmountRows[0]?.subtotal || 0);
    const expectedTaxAmount = this.resolveTaxAmount(
      expectedSubtotalAmount,
      salesOrder.tax_amount,
      salesOrder.tax_rate
    );
    const expectedTotalAmount = roundMoney(expectedSubtotalAmount + expectedTaxAmount);

    const existingInvoice = await this.findExistingInvoiceBySource(
      connection,
      'ar_invoices',
      'sales_order',
      salesOrder.id
    );
    if (existingInvoice) {
      this.assertMoneyMatches(existingInvoice.total_amount, expectedTotalAmount, '应收发票');
      await DocumentLinkService.tryAutoLink(
        DocType.SALES_ORDER,
        salesOrder.id,
        salesOrder.order_no,
        DocType.AR_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        null,
        connection
      );
      await this.refreshSalesOrderInvoiceStatus(connection, salesOrder.id);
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
        message: '应收发票已存在',
      };
    }

    // 批量解析科目ID（1次查询替代4次）
    const accountIds = await this.resolveAccountIds(['ACCOUNTS_RECEIVABLE', 'SALES_REVENUE']);
    const receivableAccountId = accountIds.ACCOUNTS_RECEIVABLE;
    const incomeAccountId = accountIds.SALES_REVENUE;

    await this.loadConfigurations();

    const invoiceNumber = await this.generateInvoiceNumber('AR', connection);

    const [orderItems] = await connection.execute(
      `SELECT soi.material_id, soi.quantity, soi.unit_price,
                m.name as material_name, m.code as material_code, m.specs as specs, u.name AS unit_name
         FROM sales_order_items soi
         LEFT JOIN materials m ON soi.material_id = m.id
         LEFT JOIN units u ON u.id = soi.unit_id
         WHERE soi.order_id = ?`,
      [salesOrder.id]
    );

    if (orderItems.length === 0) {
      await connection.rollback();
      throw new Error(`销售订单 ${salesOrder.order_no || '该订单'} 没有明细，不能生成应收发票`);
    }

    // ✅ 精度修复：使用整数运算避免浮点累加误差（与 GLService 对齐）
    const subtotalAmount =
      orderItems.reduce((sum, item) => {
        return sum + Math.round(parseFloat(item.quantity || 0) * resolveUnitPrice(item) * 100);
      }, 0) / 100;
    const taxAmount = this.resolveTaxAmount(
      subtotalAmount,
      salesOrder.tax_amount,
      salesOrder.tax_rate
    );
    const totalAmount = roundMoney(subtotalAmount + taxAmount);

    const invoiceDateStr = currentDateString();
    const paymentTermDays = await this.resolvePartyPaymentTermDays(connection, {
      customerId: salesOrder.customer_id || null,
      orderTerms: salesOrder.payment_terms || null,
    });
    const dueDateStr = addDaysToDateString(invoiceDateStr, paymentTermDays);
    const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
    const createdBy = await resolveActorUserId(
      connection,
      userId,
      salesOrder.created_by,
      financeConfig.get('system.defaultCreator', null)
    );

    const invoiceData = {
      invoice_number: invoiceNumber,
      customer_id: salesOrder.customer_id || null,
      invoice_date: invoiceDateStr,
      due_date: dueDateStr,
      total_amount: totalAmount,
      amount_excluding_tax: subtotalAmount,
      subtotal: subtotalAmount,
      tax_amount: taxAmount,
      tax_rate: salesOrder.tax_rate ?? null,
      ...resolveVoucherCurrency(salesOrder),
      status: '已确认',
      terms: this.formatPaymentTermsText(paymentTermDays),
      notes: options.force
        ? `由销售订单 ${salesOrder.order_no} 手工生成`
        : `由销售订单 ${salesOrder.order_no} 自动生成`,
      source_type: DocType.SALES_ORDER,
      source_id: salesOrder.id || null,
      customer_name: salesOrder.customer_name || null,
      created_by: createdBy,
      gl_entry: {
        ...pickLineMetadata(salesOrder),
        period_id: currentPeriod?.id ?? null,
        receivable_account_id: receivableAccountId,
        income_account_id: incomeAccountId,
        created_by: createdBy,
      },
    };

    const invoiceItems = orderItems.map((item) => {
      const unitPrice = resolveUnitPrice(item);
      const qty = parseFloat(item.quantity || 0);
      return {
        product_id: item.material_id,
        product_name: item.material_name || item.material_code || '未命名物料',
        description: `销售商品 ${item.material_name || item.material_code}`,
        quantity: qty,
        unit_name: item.unit_name || null,
        price: unitPrice,
        unit_price: unitPrice,
        amount: Math.round(qty * unitPrice * 100) / 100,
      };
    });

    invoiceData.items = invoiceItems;
    const invoiceId = await arModel.createInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.SALES_ORDER,
      salesOrder.id,
      salesOrder.order_no,
      DocType.AR_INVOICE,
      invoiceId,
      invoiceNumber,
      createdBy,
      connection
    );
    await this.refreshSalesOrderInvoiceStatus(connection, salesOrder.id);

    // 查询同步生成的会计凭证，便于前端展示（提交前查，连接仍可用）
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
 * 生成销售红字发票
 */
async function generateARCreditNoteFromSalesReturn(salesReturn, options = {}) {
  const autoGenerate =
    options.force === true ||
    (await SystemConfigService.get('auto_generate_ar_credit_note', false));
  if (!autoGenerate) return { skipped: true, message: '自动生成红字应收已关闭' };

  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();
    await this.requireApprovedInventoryPosting(connection, 'sales_return', salesReturn.return_no);
    await this.lockSourceDocument(connection, 'sales_returns', salesReturn.id);

    const existingInvoice = await this.findExistingInvoiceBySource(
      connection,
      'ar_invoices',
      'sales_return',
      salesReturn.id
    );
    if (existingInvoice) {
      await DocumentLinkService.tryAutoLink(
        DocType.SALES_RETURN,
        salesReturn.id,
        salesReturn.return_no,
        DocType.AR_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        salesReturn.created_by || null,
        connection
      );
      await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        amount: existingInvoice.total_amount,
        message: '销售红字发票已存在',
      };
    }

    // 批量解析科目ID（1次查询替代4次）
    const accountIds = await this.resolveAccountIds(['ACCOUNTS_RECEIVABLE', 'SALES_REVENUE']);
    const receivableAccountId = accountIds.ACCOUNTS_RECEIVABLE;
    const incomeAccountId = accountIds.SALES_REVENUE;

    let customerId = salesReturn.customer_id;
    let customerName = salesReturn.customer_name;
    let sourceOrder = null;
    if (salesReturn.order_id) {
      const [orderRows] = await connection.execute(
        `SELECT so.*, c.name AS customer_name
           FROM sales_orders so
           LEFT JOIN customers c ON so.customer_id = c.id
           WHERE so.id = ?`,
        [salesReturn.order_id]
      );
      if (orderRows.length > 0) {
        sourceOrder = orderRows[0];
        customerId = orderRows[0].customer_id;
        customerName = orderRows[0].customer_name || customerName;
      } else {
        throw new Error('销售退货来源订单不存在，无法确定原单币种和汇率');
      }
    }
    const sourceCurrency = resolveVoucherCurrency(sourceOrder || salesReturn);
    if (!customerId) {
      await connection.rollback();
      throw new Error(
        `销售退货单 ${salesReturn.return_no || '该销售退货单'} 缺少客户信息，不能生成红字应收发票`
      );
    }

    await this.loadConfigurations();

    const invoiceNumber = await this.generateInvoiceNumber('AR', connection);

    const returnItems = (
      await SalesReturnValuationService.getItems(connection, [salesReturn.id])
    ).map((item) => ({ ...item, material_id: item.product_id, return_quantity: item.quantity }));

    if (returnItems.length === 0) {
      await connection.rollback();
      throw new Error(
        `销售退货单 ${salesReturn.return_no || '该销售退货单'} 没有物料明细，不能生成红字应收发票`
      );
    }

    const totalAmount = SalesReturnValuationService.total(returnItems);
    const returnAmounts = calculateLines(returnItems);
    const creditNoteAmount = -Math.abs(totalAmount);
    if (totalAmount === 0) {
      await connection.rollback();
      throw new Error(
        `销售退货单 ${salesReturn.return_no || '该销售退货单'} 退货金额为0，不能生成红字应收发票`
      );
    }

    const invoiceDateStr = toLocalDateString(salesReturn.return_date || currentDateString());
    const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
    const createdBy = await resolveActorUserId(
      connection,
      salesReturn.created_by,
      financeConfig.get('system.defaultCreator', null)
    );

    const invoiceData = {
      invoice_number: invoiceNumber,
      customer_id: customerId || null,
      invoice_date: invoiceDateStr,
      due_date: invoiceDateStr,
      total_amount: creditNoteAmount,
      amount_excluding_tax: -Math.abs(returnAmounts.subtotal),
      tax_amount: -Math.abs(returnAmounts.taxAmount),
      tax_rate:
        returnAmounts.subtotal > 0
          ? normalizeTaxRate(returnAmounts.taxAmount / returnAmounts.subtotal)
          : 0,
      ...sourceCurrency,
      status: '已确认',
      notes: `【红字发票】销售退货单 ${salesReturn.return_no} 冲减`,
      source_type: DocType.SALES_RETURN,
      source_id: salesReturn.id || null,
      customer_name: customerName || null,
      created_by: createdBy,
      gl_entry: {
        period_id: currentPeriod?.id ?? null,
        receivable_account_id: receivableAccountId,
        income_account_id: incomeAccountId,
        output_tax_account_id:
          returnAmounts.taxAmount > 0
            ? (await this.resolveAccountIds(['VAT_OUTPUT_TAX'])).VAT_OUTPUT_TAX
            : null,
        created_by: createdBy,
      },
      items: returnItems.map((item) => ({
        product_id: item.material_id,
        product_name: item.material_name || item.material_code || '未命名物料',
        description: `退货冲减 ${item.material_name || item.material_code}`,
        quantity: -parseFloat(item.return_quantity || 0),
        unit_price: parseFloat(item.unit_price || 0),
        amount: -Math.abs(item.amount),
        tax_rate: item.tax_percent,
        tax_amount: -Math.abs(item.tax_amount),
      })),
    };

    const invoiceId = await arModel.createInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.SALES_RETURN,
      salesReturn.id,
      salesReturn.return_no,
      DocType.AR_INVOICE,
      invoiceId,
      invoiceNumber,
      salesReturn.created_by || 0,
      connection
    );
    await connection.commit();
    return { invoiceId, invoiceNumber, amount: creditNoteAmount };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  generateARInvoiceFromSalesOutbound,
  generateARInvoiceFromSalesOrder,
  generateARCreditNoteFromSalesReturn,
};
