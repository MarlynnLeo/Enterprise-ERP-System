const db = require('../../../config/db');
const financeModel = require('../../../models/finance');
const { financeConfig } = require('../../../config/financeConfig');
const { resolveActorUserId } = require('../../../utils/userUtils');
const DocumentLinkService = require('../../business/DocumentLinkService');
const { SALES_EXCHANGE_COLUMNS } = require('../../../utils/sales/salesSqlColumns');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
const { logger } = require('../../../utils/logger');
const { roundMoney } = require('../../../utils/money');
const { resolveUnitPrice } = require('../../../utils/unitPriceFields');
const { currentDateString, toLocalDateString } = require('../../../utils/dateUtils');

// ==================== 委外加工分录生成 ====================
// (外委发料分录在这一版本被精简或与当前无需防重复的核心功能保持一致)

// ==================== 销售换货差价分录生成 ====================
/**
 * 根据换货单生成差价财务分录
 * - 差价 = 0：等值换货，不生成凭证
 * - 差价 > 0（换出更贵）：借 应收账款，贷 销售收入
 * - 差价 < 0（退回更贵）：借 销售收入，贷 应收账款
 */
async function generateExchangeDifferenceEntry(salesExchange) {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const [[storedExchange]] = await connection.query(
      `SELECT ${SALES_EXCHANGE_COLUMNS} FROM sales_exchanges WHERE id=? AND deleted_at IS NULL FOR UPDATE`,
      [salesExchange.id]
    );
    if (!storedExchange || storedExchange.status !== 'completed')
      throw new Error('只有已完成的换货单可以生成差价凭证');
    salesExchange = storedExchange;
    const exchangeNo = salesExchange.exchange_no;
    await this.requireApprovedInventoryPosting(connection, 'sales_exchange', exchangeNo);
    const existingEntry = await this.findExistingActiveGlEntry(
      connection,
      'sales_exchange',
      exchangeNo
    );
    if (existingEntry) {
      await DocumentLinkService.tryAutoLink(
        DocType.SALES_EXCHANGE,
        salesExchange.id,
        exchangeNo,
        DocType.FINANCE_VOUCHER,
        existingEntry.id,
        existingEntry.entry_number,
        salesExchange.created_by || null,
        connection
      );
      await connection.commit();
      return {
        skipped: true,
        entryId: existingEntry.id,
        entryNumber: existingEntry.entry_number,
        message: 'Exchange difference voucher already exists',
      };
    }

    // Separate revenue and VAT using the saved line snapshot, including refunds.
    const [totals] = await connection.query(
      'SELECT item_type,SUM(amount) AS subtotal,SUM(COALESCE(tax_amount,0)) AS tax_amount FROM sales_exchange_items WHERE exchange_id=? GROUP BY item_type',
      [salesExchange.id]
    );
    const amounts = (type) => totals.find((row) => row.item_type === type) || {};
    const revenueDifference = roundMoney(
      Number(amounts('new').subtotal || 0) - Number(amounts('return').subtotal || 0)
    );
    const taxDifference = roundMoney(
      Number(amounts('new').tax_amount || 0) - Number(amounts('return').tax_amount || 0)
    );
    const differenceAmount = roundMoney(revenueDifference + taxDifference);
    if (differenceAmount !== roundMoney(salesExchange.difference_amount))
      throw new Error('换货抬头差价与明细价税合计不一致');

    // Equal gross values can still require a revenue/VAT reclassification.
    if (revenueDifference === 0 && taxDifference === 0) {
      logger.info(`换货单 ${exchangeNo} 为等值换货（差价=0），无需生成财务分录`);
      await connection.rollback();
      return null;
    }

    const absDiff = Math.abs(differenceAmount);

    const accountIds = await this.resolveAccountIds([
      'ACCOUNTS_RECEIVABLE',
      'SALES_REVENUE',
      ...(taxDifference ? ['VAT_OUTPUT_TAX'] : []),
    ]);
    const description = `销售换货${differenceAmount > 0 ? '补差价' : differenceAmount < 0 ? '退差价' : '价税调整'} - 换货单: ${exchangeNo}`;

    // 获取会计期间
    const now = toLocalDateString(salesExchange.exchange_date || currentDateString());
    const currentPeriod = await this.getCurrentPeriod(connection, now);

    const createdBy = salesExchange.created_by || 0;

    // 使用标准的 GL 分录模式（头表 + 明细表）
    const entryData = {
      period_id: currentPeriod?.id ?? null,
      entry_date: now,
      document_type: 'sales_exchange',
      document_number: exchangeNo,
      description: description,
      created_by: createdBy,
      status: 'posted',
      is_posted: 1,
      posting_method: 'automatic',
    };

    const entryItems = [
      [accountIds.ACCOUNTS_RECEIVABLE, differenceAmount],
      [accountIds.SALES_REVENUE, -revenueDifference],
      [accountIds.VAT_OUTPUT_TAX, -taxDifference],
    ]
      .filter(([, balance]) => balance !== 0)
      .map(([accountId, balance]) => ({
        account_id: accountId,
        customer_id: salesExchange.customer_id,
        debit_amount: Math.max(balance, 0),
        credit_amount: Math.max(-balance, 0),
        description,
      }));

    const entryId = await financeModel.createEntry(entryData, entryItems, connection);
    const [entries] = await connection.execute('SELECT entry_number FROM gl_entries WHERE id = ?', [
      entryId,
    ]);
    const entryNumber = entries.length > 0 ? entries[0].entry_number : null;
    await DocumentLinkService.tryAutoLink(
      DocType.SALES_EXCHANGE,
      salesExchange.id,
      exchangeNo,
      DocType.FINANCE_VOUCHER,
      entryId,
      entryNumber,
      createdBy,
      connection
    );

    await connection.commit();
    logger.info(
      `Sales exchange difference entry generated: exchangeNo=${exchangeNo}, type=${differenceAmount > 0 ? 'supplement' : 'refund'}, amount=${absDiff}`
    );
    return {
      entryId,
      exchangeNo,
      differenceAmount,
      type: differenceAmount > 0 ? 'supplement' : 'refund',
    };
  } catch (error) {
    await connection.rollback();
    logger.error(`换货差价分录生成失败 - ${salesExchange.exchange_no}:`, error.message);
    throw error;
  } finally {
    connection.release();
  }
}

// ==================== 委外加工模块集成 ====================

/**
 * 外委发料自动生成会计分录
 * 借：委托加工物资 (OUTSOURCED_MATERIALS)
 * 贷：原材料 (RAW_MATERIALS)
 *
 * @param {Object} processing - 加工单数据（含 processing_no, id 等）
 * @param {Array} materials - 物料明细（含 material_id, material_name, quantity, unit_price 等）
 * @returns {Object} { success, entryId } 或 { skipped, message }
 */
async function generateOutsourcedIssueEntry(
  processing,
  materials,
  externalConnection = null,
  options = {}
) {
  if (options.deferUntilInventoryApproval === true) {
    return { success: true, deferred: true, message: '库存过账待财务审核后生成委外发料凭证' };
  }
  const connection = externalConnection || (await db.pool.getConnection());
  const shouldManageTransaction = !externalConnection;
  try {
    if (shouldManageTransaction) {
      await connection.beginTransaction();
    }
    await this.requireApprovedInventoryPosting(
      connection,
      'outsourced_processing_material',
      processing.processing_no
    );

    const existingEntry = await this.findExistingActiveGlEntry(
      connection,
      'outsourced_issue',
      processing.processing_no
    );
    if (existingEntry) {
      await DocumentLinkService.tryAutoLink(
        DocType.OUTSOURCED_PROCESSING,
        processing.id,
        processing.processing_no,
        DocType.FINANCE_VOUCHER,
        existingEntry.id,
        existingEntry.entry_number,
        processing.created_by || null,
        connection
      );
      if (shouldManageTransaction) {
        await connection.commit();
      }
      return {
        success: true,
        skipped: true,
        entryId: existingEntry.id,
        entryNumber: existingEntry.entry_number,
        message: '外委发料凭证已存在',
      };
    }

    // 批量解析科目ID（1次查询）
    const accountIds = await this.resolveAccountIds(['OUTSOURCED_MATERIALS', 'RAW_MATERIALS']);
    const outsourcedAccountId = accountIds.OUTSOURCED_MATERIALS;
    const rawMaterialAccountId = accountIds.RAW_MATERIALS;

    const materialCostById = await this.getMaterialCostById(
      connection,
      (materials || []).map((item) => item.material_id)
    );

    // 发料后优先使用实际 FIFO 出库台账成本，避免基础资料成本价为 0 时凭证金额错误。
    const issueCost = await this.getOutsourcedIssueCost(connection, processing.processing_no);
    let totalAmount;
    if (issueCost.ledgerLines > 0) {
      if (issueCost.invalidCostLines > 0) {
        throw new Error(
          `委外加工单 ${processing.processing_no || '该委外加工单'} 存在零成本发料台账，不能生成外委发料凭证`
        );
      }
      totalAmount = issueCost.totalCost;
    } else {
      // 保留无库存台账调用场景的兼容回退；正常确认流程会命中上面的台账成本。
      totalAmount =
        (materials || []).reduce((sum, item) => {
          const unitCost =
            resolveUnitPrice(item) || materialCostById.get(Number(item.material_id)) || 0;
          return sum + Math.round(parseFloat(item.quantity || 0) * unitCost * 100);
        }, 0) / 100;
    }

    if (totalAmount <= 0) {
      if (shouldManageTransaction) {
        await connection.rollback();
      }
      throw new Error(
        `委外加工单 ${processing.processing_no || '该委外加工单'} 发料金额为0，不能生成外委发料凭证`
      );
    }

    // 获取会计期间
    const now = toLocalDateString(
      processing.issue_date || processing.processing_date || currentDateString()
    );
    const currentPeriod = await this.getCurrentPeriod(connection, now);
    const createdBy = processing.created_by || 0;

    // 构建 GL 分录
    const entryData = {
      period_id: currentPeriod.id || null,
      entry_date: now,
      posting_date: now,
      document_type: 'outsourced_issue',
      document_number: processing.processing_no,
      description: `外委发料 - 加工单: ${processing.processing_no}`,
      status: 'posted',
      is_posted: 1,
      created_by: createdBy,
    };

    const entryItems = [
      {
        account_id: outsourcedAccountId,
        debit_amount: totalAmount,
        credit_amount: 0,
        description: `委托加工物资增加 - ${processing.processing_no}`,
      },
      {
        account_id: rawMaterialAccountId,
        debit_amount: 0,
        credit_amount: totalAmount,
        description: `原材料减少（外委发料） - ${processing.processing_no}`,
      },
    ];

    const entryId = await financeModel.createEntry(entryData, entryItems, connection);
    const [entries] = await connection.execute('SELECT entry_number FROM gl_entries WHERE id = ?', [
      entryId,
    ]);
    const entryNumber = entries[0]?.entry_number || null;
    await DocumentLinkService.tryAutoLink(
      DocType.OUTSOURCED_PROCESSING,
      processing.id,
      processing.processing_no,
      DocType.FINANCE_VOUCHER,
      entryId,
      entryNumber,
      createdBy,
      connection
    );
    if (shouldManageTransaction) {
      await connection.commit();
    }

    logger.info(
      `Outsourced issue GL entry generated: processingNo=${processing.processing_no}, amount=${totalAmount}`
    );
    return { success: true, entryId, entryNumber, amount: totalAmount };
  } catch (error) {
    if (shouldManageTransaction) {
      await connection.rollback();
    }
    logger.error(`外委发料分录生成失败 - ${processing.processing_no}:`, error.message);
    throw error;
  } finally {
    if (shouldManageTransaction) {
      connection.release();
    }
  }
}

/**
 * 外委收货入库自动生成会计分录
 * 借：库存商品 (INVENTORY_GOODS)  — 物料成本 + 加工费
 * 贷：委托加工物资 (OUTSOURCED_MATERIALS)  — 原物料成本
 * 贷：应付账款 (ACCOUNTS_PAYABLE)  — 加工费部分
 *
 * @param {Object} receipt - 入库单数据（含 receipt_no, processing_id 等）
 * @param {Array} items - 入库明细（含 product_id, actual_quantity, unit_price, total_price 等）
 * @returns {Object} { success, entryId } 或 { skipped, message }
 */
async function generateOutsourcedReceiptEntry(
  receipt,
  items,
  externalConnection = null,
  options = {}
) {
  if (String(receipt?.status || '').trim() === 'cancelled') {
    return { success: true, skipped: true, message: '委外入库单已取消，跳过生成凭证' };
  }
  if (options.deferUntilInventoryApproval === true) {
    return { success: true, deferred: true, message: '库存过账待财务审核后生成委外入库凭证' };
  }
  const connection = externalConnection || (await db.pool.getConnection());
  const shouldManageTransaction = !externalConnection;
  try {
    if (shouldManageTransaction) {
      await connection.beginTransaction();
    }
    await this.requireApprovedInventoryPosting(
      connection,
      'outsourced_processing_receipt',
      receipt.receipt_no
    );

    // 批量解析科目ID（1次查询）
    const accountIds = await this.resolveAccountIds([
      'INVENTORY_GOODS',
      'OUTSOURCED_MATERIALS',
      'ACCOUNTS_PAYABLE',
    ]);
    const inventoryAccountId = accountIds.INVENTORY_GOODS;
    const outsourcedAccountId = accountIds.OUTSOURCED_MATERIALS;
    const payableAccountId = accountIds.ACCOUNTS_PAYABLE;

    const receiptNo = receipt.receipt_no || `OPR-${receipt.processing_id}`;
    const receiptId = receipt.id || receipt.receipt_id || null;
    const createdBy = await resolveActorUserId(
      connection,
      receipt.created_by,
      receipt.operator,
      financeConfig.get('system.defaultCreator', null)
    );

    const existingEntry = await this.findExistingActiveGlEntry(
      connection,
      'outsourced_receipt',
      receiptNo
    );
    if (existingEntry) {
      await DocumentLinkService.tryAutoLink(
        DocType.OUTSOURCED_RECEIPT,
        receiptId,
        receiptNo,
        DocType.FINANCE_VOUCHER,
        existingEntry.id,
        existingEntry.entry_number,
        createdBy,
        connection
      );
      if (shouldManageTransaction) {
        await connection.commit();
      }
      return {
        success: true,
        skipped: true,
        entryId: existingEntry.id,
        entryNumber: existingEntry.entry_number,
        message: '委外入库凭证已存在',
      };
    }

    const costAllocation = await this.getOutsourcedReceiptCostAllocation(
      connection,
      receipt,
      items
    );
    const materialCost = costAllocation.allocatedMaterialCost;
    const totalProcessingFee = costAllocation.processingFee;
    const totalInventoryValue = costAllocation.totalInventoryValue;

    if (totalInventoryValue <= 0) {
      if (shouldManageTransaction) {
        await connection.rollback();
      }
      throw new Error(`委外入库单 ${receiptNo} 入库价值为0，不能生成委外入库凭证`);
    }

    // 获取会计期间
    const now = toLocalDateString(
      receipt.receipt_date || receipt.created_at || currentDateString()
    );
    const currentPeriod = await this.getCurrentPeriod(connection, now);

    // 构建 GL 分录
    const entryData = {
      period_id: currentPeriod.id || null,
      entry_date: now,
      posting_date: now,
      document_type: 'outsourced_receipt',
      document_number: receiptNo,
      description: `外委收货入库 - 入库单: ${receiptNo}`,
      status: 'posted',
      is_posted: 1,
      created_by: createdBy,
    };

    const entryItems = [
      // 借：库存商品（物料成本 + 加工费）
      {
        account_id: inventoryAccountId,
        debit_amount: totalInventoryValue,
        credit_amount: 0,
        description: `库存商品增加（委外入库） - ${receiptNo}`,
      },
    ];

    // 贷：委托加工物资（物料成本部分）
    if (materialCost > 0) {
      entryItems.push({
        account_id: outsourcedAccountId,
        debit_amount: 0,
        credit_amount: materialCost,
        description: `委托加工物资减少 - ${receiptNo}`,
      });
    }

    // 贷：应付账款（加工费部分）
    if (totalProcessingFee > 0) {
      entryItems.push({
        account_id: payableAccountId,
        debit_amount: 0,
        credit_amount: totalProcessingFee,
        description: `应付加工费 - ${receiptNo}`,
      });
    }

    const entryId = await financeModel.createEntry(entryData, entryItems, connection);
    const [entries] = await connection.execute('SELECT entry_number FROM gl_entries WHERE id = ?', [
      entryId,
    ]);
    const entryNumber = entries[0]?.entry_number || null;
    await DocumentLinkService.tryAutoLink(
      DocType.OUTSOURCED_RECEIPT,
      receiptId,
      receiptNo,
      DocType.FINANCE_VOUCHER,
      entryId,
      entryNumber,
      createdBy,
      connection
    );
    if (shouldManageTransaction) {
      await connection.commit();
    }

    logger.info(
      `Outsourced receipt GL entry generated: receiptNo=${receiptNo}, materialCost=${materialCost}, processingFee=${totalProcessingFee}`
    );
    return {
      success: true,
      entryId,
      entryNumber,
      materialCost,
      processingFee: totalProcessingFee,
      totalValue: totalInventoryValue,
    };
  } catch (error) {
    if (shouldManageTransaction) {
      await connection.rollback();
    }
    logger.error(`委外入库分录生成失败 - ${receipt.receipt_no}:`, error.message);
    throw error;
  } finally {
    if (shouldManageTransaction) {
      connection.release();
    }
  }
}

module.exports = {
  generateExchangeDifferenceEntry,
  generateOutsourcedIssueEntry,
  generateOutsourcedReceiptEntry,
};
