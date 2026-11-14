const db = require('../../../config/db');
const SystemConfigService = require('../../system/SystemConfigService');
const financeModel = require('../../../models/finance');
const taxModel = require('../../../models/tax');
const { financeConfig } = require('../../../config/financeConfig');
const { resolveActorUserId } = require('../../../utils/userUtils');
const DocumentLinkService = require('../../business/DocumentLinkService');
const SalesOutboundValuationService = require('../../business/SalesOutboundValuationService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
const {
  DOCUMENT_TYPES,
  TAX_RELATED_DOCUMENT_TYPES,
} = require('../../../constants/financeConstants');
const {
  normalizeTaxRate,
  roundMoney,
  taxAmount: calculateTaxAmount,
} = require('../../../utils/money');
const { resolveUnitPrice, sqlUnitPriceExpr } = require('../../../utils/unitPriceFields');
const { currentDateString, toLocalDateString } = require('../../../utils/dateUtils');

// ==================== 销售成本分录生成 ====================

/**
 * 生成销售成本结转分录
 */
async function generateCostEntryFromSalesOutbound(salesOutbound, _userId = null, options = {}) {
  // 合并应收凭证时可选跳过成本分录（成本与应收确认独立）
  if (options.skipCostEntry === true) {
    return { skipped: true, message: '已跳过销售成本凭证（合并应收路径）' };
  }
  // 默认关闭自动生成销售成本凭证
  const autoGenerate =
    options.force === true ||
    (await SystemConfigService.get('auto_generate_sales_cost_entry', false));
  if (!autoGenerate) return { skipped: true, message: '自动生成销售成本凭证已关闭' };

  const isExternalConn = !!options.connection;
  const connection = options.connection || (await db.pool.getConnection());
  try {
    if (!isExternalConn) await connection.beginTransaction();
    await this.requireApprovedInventoryPosting(
      connection,
      'sales_outbound',
      salesOutbound.outbound_no
    );
    await this.lockSourceDocument(connection, 'sales_outbound', salesOutbound.id);

    // 优先库存流水成本；无流水时回退出库明细 × 物料成本价（保证手工闭环可测）
    const [expectedCostRows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(ABS(il.quantity) * il.unit_cost), 0), 2) AS total_cost,
                SUM(CASE WHEN COALESCE(il.unit_cost, 0) <= 0 THEN 1 ELSE 0 END) AS invalid_cost_lines,
                COUNT(*) AS ledger_lines
           FROM inventory_ledger il
          WHERE il.reference_no = ?
            AND il.transaction_type = 'sales_outbound'
            AND il.quantity < 0`,
      [salesOutbound.outbound_no]
    );
    let expectedTotalCost = roundMoney(expectedCostRows[0]?.total_cost || 0);
    const ledgerLines = Number(expectedCostRows[0]?.ledger_lines || 0);
    if (
      ledgerLines > 0 &&
      Number(expectedCostRows[0]?.invalid_cost_lines || 0) > 0 &&
      expectedTotalCost <= 0
    ) {
      throw new Error(
        `销售出库单 ${salesOutbound.outbound_no || '该销售出库单'} 存在零成本库存流水，不能生成销售成本凭证`
      );
    }
    if (expectedTotalCost <= 0) {
      const [fallbackRows] = await connection.execute(
        `SELECT ROUND(COALESCE(SUM(
              COALESCE(soi.quantity, 0) * COALESCE(NULLIF(m.cost_price, 0), NULLIF(m.price, 0), 0)
            ), 0), 2) AS total_cost
           FROM sales_outbound_items soi
           LEFT JOIN materials m ON m.id = soi.product_id
           WHERE soi.outbound_id = ?`,
        [salesOutbound.id]
      );
      expectedTotalCost = roundMoney(fallbackRows[0]?.total_cost || 0);
    }

    const existingEntry = await this.findExistingActiveGlEntry(
      connection,
      'sales_outbound',
      salesOutbound.outbound_no
    );
    if (existingEntry) {
      this.assertMoneyMatches(existingEntry.total_debit, expectedTotalCost, '销售出库成本凭证借方');
      this.assertMoneyMatches(
        existingEntry.total_credit,
        expectedTotalCost,
        '销售出库成本凭证贷方'
      );
      await DocumentLinkService.tryAutoLink(
        DocType.SALES_OUTBOUND,
        salesOutbound.id,
        salesOutbound.outbound_no,
        DocType.FINANCE_VOUCHER,
        existingEntry.id,
        existingEntry.entry_number,
        salesOutbound.created_by || null,
        connection
      );
      if (!isExternalConn) await connection.commit();
      return {
        skipped: true,
        entryId: existingEntry.id,
        entryNumber: existingEntry.entry_number,
        message: '销售成本凭证已存在',
      };
    }

    // 批量解析科目ID（1次查询替代4次）
    const accountIds = await this.resolveAccountIds(['COST_OF_GOODS_SOLD', 'INVENTORY']);
    const cogsAccountId = accountIds.COST_OF_GOODS_SOLD;
    const inventoryAccountId = accountIds.INVENTORY;

    const [outboundItems] = await connection.execute(
      `SELECT soi.product_id, soi.quantity, m.name as material_name
         FROM sales_outbound_items soi
         LEFT JOIN materials m ON soi.product_id = m.id
         WHERE soi.outbound_id = ?`,
      [salesOutbound.id]
    );

    if (outboundItems.length === 0) {
      await connection.rollback();
      throw new Error(
        `销售出库单 ${salesOutbound.outbound_no || '该销售出库单'} 没有明细，不能生成销售成本凭证`
      );
    }

    // ✅ 精度修复：整数运算
    const totalCost = expectedTotalCost;
    if (totalCost <= 0) {
      await connection.rollback();
      throw new Error(
        `销售出库单 ${salesOutbound.outbound_no || '该销售出库单'} 成本为0，不能生成销售成本凭证`
      );
    }

    const outboundDate =
      salesOutbound.delivery_date ||
      salesOutbound.outbound_date ||
      salesOutbound.transaction_date ||
      currentDateString();
    const outboundDateStr = toLocalDateString(outboundDate);
    const currentPeriod = await this.getCurrentPeriod(connection, outboundDateStr);
    const createdBy = await resolveActorUserId(connection, salesOutbound.created_by);

    const entryData = {
      period_id: currentPeriod.id || null,
      entry_date: outboundDateStr,
      posting_date: outboundDateStr,
      document_type: DOCUMENT_TYPES.SALES_OUTBOUND,
      document_number: salesOutbound.outbound_no || null,
      description: `销售成本结转 - 销售出库单 ${salesOutbound.outbound_no}`,
      created_by: createdBy || null,
      status: 'posted',
      is_posted: 1,
      posting_method: 'automatic',
    };

    const entryItems = [
      {
        account_id: cogsAccountId,
        debit_amount: totalCost,
        credit_amount: 0,
        description: `销售成本 - ${salesOutbound.outbound_no}`,
      },
      {
        account_id: inventoryAccountId,
        debit_amount: 0,
        credit_amount: totalCost,
        description: `库存减少 - ${salesOutbound.outbound_no}`,
      },
    ];

    const entryId = await financeModel.createEntry(entryData, entryItems, connection);
    const [entries] = await connection.execute('SELECT entry_number FROM gl_entries WHERE id = ?', [
      entryId,
    ]);
    const entryNumber = entries.length > 0 ? entries[0].entry_number : null;
    await DocumentLinkService.tryAutoLink(
      DocType.SALES_OUTBOUND,
      salesOutbound.id,
      salesOutbound.outbound_no,
      DocType.FINANCE_VOUCHER,
      entryId,
      entryNumber,
      createdBy,
      connection
    );

    if (!isExternalConn) await connection.commit();

    return { entryId, entryNumber, amount: totalCost };
  } catch (error) {
    if (!isExternalConn) await connection.rollback();
    throw error;
  } finally {
    if (!isExternalConn) connection.release();
  }
}

// ==================== 税务发票生成 ====================

/**
 * 生成销项发票
 */
async function generateOutputTaxInvoiceFromSalesOutbound(
  salesOutbound,
  userId = null,
  options = {}
) {
  const autoGenerate =
    options.force === true ||
    (await SystemConfigService.get('auto_generate_output_tax_invoice', false));
  if (!autoGenerate) return { skipped: true, message: '自动生成销项发票已关闭' };

  const isExternalConn = !!options.connection;
  const connection = options.connection || (await db.pool.getConnection());
  try {
    if (!isExternalConn) await connection.beginTransaction();
    await this.requireApprovedInventoryPosting(
      connection,
      'sales_outbound',
      salesOutbound.outbound_no
    );
    await this.lockSourceDocument(connection, 'sales_outbound', salesOutbound.id);

    const existingInvoice = await this.findExistingTaxInvoice(
      connection,
      TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND,
      salesOutbound.id
    );
    if (existingInvoice) {
      await DocumentLinkService.tryAutoLink(
        DocType.SALES_OUTBOUND,
        salesOutbound.id,
        salesOutbound.outbound_no,
        DocType.TAX_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        userId || salesOutbound.created_by || null,
        connection
      );
      if (!isExternalConn) await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        totalAmount: existingInvoice.total_amount,
        message: '销项税票已存在',
      };
    }

    const invoiceNumber = await this.generateTaxInvoiceNumber(connection);

    const outboundItems = await SalesOutboundValuationService.getItems(connection, [
      salesOutbound.id,
    ]);
    const amounts = SalesOutboundValuationService.summarize(outboundItems);
    const amountExcludingTax = amounts.subtotal;
    await this.loadConfigurations();
    const taxRate =
      amountExcludingTax > 0 ? normalizeTaxRate(amounts.taxAmount / amountExcludingTax) : 0;
    const taxRatePercent = roundMoney(taxRate * 100); // 税务发票表使用百分比制
    const taxAmount = amounts.taxAmount;
    const totalAmount = roundMoney(amountExcludingTax + taxAmount);
    if (totalAmount <= 0) {
      await connection.rollback();
      throw new Error(
        `销售出库单 ${salesOutbound.outbound_no || '该销售出库单'} 金额为0，不能生成销项税务发票`
      );
    }

    const invoiceData = {
      invoice_type: '销项',
      invoice_number: invoiceNumber,
      invoice_code: null,
      invoice_date: toLocalDateString(
        salesOutbound.outbound_date || salesOutbound.delivery_date || currentDateString()
      ),
      customer_id: salesOutbound.customer_id || null,
      supplier_id: null,
      supplier_or_customer_name: salesOutbound.customer_name || null,
      supplier_tax_number: null,
      amount_excluding_tax: amountExcludingTax.toFixed(2),
      tax_rate: taxRatePercent,
      tax_amount: taxAmount.toFixed(2),
      total_amount: totalAmount.toFixed(2),
      status: '未认证',
      related_document_type: TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND,
      related_document_id: salesOutbound.id,
      remark: `自动生成 - 销售出库单: ${salesOutbound.outbound_no}`,
      created_by: await resolveActorUserId(connection, userId, salesOutbound.created_by),
    };

    const invoiceId = await taxModel.createTaxInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.SALES_OUTBOUND,
      salesOutbound.id,
      salesOutbound.outbound_no,
      DocType.TAX_INVOICE,
      invoiceId,
      invoiceNumber,
      invoiceData.created_by,
      connection
    );
    if (!isExternalConn) await connection.commit();
    return { invoiceId, invoiceNumber, totalAmount: totalAmount.toFixed(2) };
  } catch (error) {
    if (!isExternalConn) await connection.rollback();
    throw error;
  } finally {
    if (!isExternalConn) connection.release();
  }
}

/**
 * 生成进项发票
 */
async function generateInputTaxInvoiceFromPurchaseReceipt(
  purchaseReceipt,
  userId = null,
  options = {}
) {
  const autoGenerate =
    options.force === true ||
    (await SystemConfigService.get('auto_generate_input_tax_invoice', false));
  if (!autoGenerate) return { skipped: true, message: '自动生成进项发票已关闭' };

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

    const existingInvoice = await this.findExistingTaxInvoice(
      connection,
      TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT,
      purchaseReceipt.id
    );
    if (existingInvoice) {
      await DocumentLinkService.tryAutoLink(
        DocType.PURCHASE_RECEIPT,
        purchaseReceipt.id,
        purchaseReceipt.receipt_no,
        DocType.TAX_INVOICE,
        existingInvoice.id,
        existingInvoice.invoice_number,
        userId || purchaseReceipt.created_by || null,
        connection
      );
      if (!isExternalConn) await connection.commit();
      return {
        skipped: true,
        invoiceId: existingInvoice.id,
        invoiceNumber: existingInvoice.invoice_number,
        totalAmount: existingInvoice.total_amount,
        message: '进项税票已存在',
      };
    }

    const invoiceNumber = await this.generateTaxInvoiceNumber(connection);

    const [receiptItems] = await connection.execute(
      `SELECT pri.qualified_quantity,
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
                ) AS unit_price
         FROM purchase_receipt_items pri
         JOIN purchase_receipts pr ON pri.receipt_id = pr.id
         LEFT JOIN purchase_orders po ON pr.order_id = po.id
         LEFT JOIN purchase_order_items poi ON poi.id = pri.order_item_id AND po.id = poi.order_id
         LEFT JOIN materials m ON pri.material_id = m.id
         WHERE pri.receipt_id = ?`,
      [purchaseReceipt.id]
    );

    // ✅ 精度修复：整数运算
    const amountExcludingTax =
      receiptItems.reduce(
        (sum, item) =>
          sum + Math.round(parseFloat(item.qualified_quantity || 0) * resolveUnitPrice(item) * 100),
        0
      ) / 100;
    // 从财务设置获取税率（前端设置的小数格式，如 0.13 = 13%）
    await this.loadConfigurations();
    const taxRate = normalizeTaxRate(financeConfig.get('tax.defaultVATRate', 0.13), 0.13);
    const taxRatePercent = roundMoney(taxRate * 100); // 税务发票表使用百分比制
    const taxAmount = calculateTaxAmount(amountExcludingTax, taxRate);
    const totalAmount = roundMoney(amountExcludingTax + taxAmount);
    if (totalAmount <= 0) {
      await connection.rollback();
      throw new Error(
        `采购入库单 ${purchaseReceipt.receipt_no || '该采购入库单'} 金额为0，不能生成进项税务发票`
      );
    }

    const invoiceData = {
      invoice_type: '进项',
      invoice_number: invoiceNumber,
      invoice_code: null,
      invoice_date: toLocalDateString(purchaseReceipt.receipt_date || currentDateString()),
      supplier_id: purchaseReceipt.supplier_id || null,
      customer_id: null,
      supplier_or_customer_name: purchaseReceipt.supplier_name || null,
      supplier_tax_number: null,
      amount_excluding_tax: amountExcludingTax.toFixed(2),
      tax_rate: taxRatePercent,
      tax_amount: taxAmount.toFixed(2),
      total_amount: totalAmount.toFixed(2),
      status: '未认证',
      related_document_type: TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT,
      related_document_id: purchaseReceipt.id,
      remark: `自动生成 - 采购入库单: ${purchaseReceipt.receipt_no}`,
      created_by: await resolveActorUserId(connection, userId, purchaseReceipt.created_by),
    };

    const invoiceId = await taxModel.createTaxInvoice(invoiceData, connection);
    await DocumentLinkService.tryAutoLink(
      DocType.PURCHASE_RECEIPT,
      purchaseReceipt.id,
      purchaseReceipt.receipt_no,
      DocType.TAX_INVOICE,
      invoiceId,
      invoiceNumber,
      invoiceData.created_by,
      connection
    );
    if (!isExternalConn) await connection.commit();
    return { invoiceId, invoiceNumber, totalAmount: totalAmount.toFixed(2) };
  } catch (error) {
    if (!isExternalConn) await connection.rollback();
    throw error;
  } finally {
    if (!isExternalConn) connection.release();
  }
}

module.exports = {
  generateCostEntryFromSalesOutbound,
  generateOutputTaxInvoiceFromSalesOutbound,
  generateInputTaxInvoiceFromPurchaseReceipt,
};
