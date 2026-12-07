/**
 * InventoryCostService.js
 * @description 库存成本自动化服务
 * @date 2025-08-27
 * @version 2.0.0
 */

const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const financeModel = require('../../models/finance');
const {
  DOCUMENT_TYPE_MAPPING,
  ENTRY_NUMBER_PREFIX,
  ERROR_MESSAGES,
} = require('../../constants/financeConstants');
const { accountingConfig } = require('../../config/accountingConfig');
const { currentDateString, toLocalDateString } = require('../../utils/dateUtils');
const { financeConfig } = require('../../config/financeConfig');
const Precision = require('../../utils/precision');
const InventoryPostingService = require('../InventoryPostingService');
const { pickLineMetadata } = require('../finance/voucherLineMetadata');
const {
  buildCostDocumentNumber,
  costDocumentValue,
} = require('../../utils/inventoryCostDocumentIdentity');

/**
 * 库存成本自动化服务
 * 处理库存变动时的成本分录自动生成
 */
class InventoryCostService {
  static buildCostDocumentNumber(transaction, direction) {
    return buildCostDocumentNumber(transaction, direction);
  }

  static async assertNoAmbiguousLegacyCostEntry(connection, transaction, direction, documentType) {
    const value = costDocumentValue(transaction, direction);
    if (value.length <= 50) return;
    const legacy = await this.findExistingActiveGlEntry(
      connection,
      documentType,
      value.slice(0, 50)
    );
    if (legacy) {
      throw new Error('历史库存成本凭证编号被截断，无法唯一关联过账明细，请先核对历史凭证');
    }
  }

  static calculateTotalCost(transaction, quantity, unitCost) {
    const value = transaction.total_value;
    if (value !== null && value !== undefined) {
      if (!Number.isFinite(Number(value))) throw new Error('库存过账金额无效，不能生成成本凭证');
      return Precision.round2(Math.abs(Number(value)));
    }
    return Precision.round2(Precision.mul(quantity, unitCost));
  }

  static resolvePostingActorId(posting) {
    const id = Number(posting?.finance_approved_by);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error('库存过账缺少可追溯的财务审核人，不能生成成本凭证');
    }
    // The reviewer remains the author even if their account was disabled after
    // approval. Do not substitute another active user during asynchronous replay.
    return id;
  }

  static calculateMacFromBalances(balances, fallbackUnitCost) {
    const totals = (balances || []).reduce(
      (result, balance) => ({
        quantity: Precision.add(result.quantity, parseFloat(balance.quantity) || 0),
        value: Precision.add(result.value, parseFloat(balance.total_value) || 0),
      }),
      { quantity: 0, value: 0 }
    );

    if (totals.quantity > 0 && totals.value > 0) {
      return Precision.div(totals.value, totals.quantity);
    }
    return parseFloat(fallbackUnitCost) || 0;
  }

  static isProductionIssueTransaction(transaction = {}) {
    const transactionType = transaction.transaction_type || transaction.transactionType;
    const referenceType = transaction.reference_type || transaction.referenceType;
    return (
      transactionType === 'production_outbound' ||
      referenceType === 'production_task' ||
      referenceType === 'production_plan' ||
      referenceType === 'batch_production_tasks'
    );
  }

  static isSalesOutboundTransaction(transaction = {}) {
    const transactionType = transaction.transaction_type || transaction.transactionType;
    const referenceType = transaction.reference_type || transaction.referenceType;
    return transactionType === 'sales_outbound' || referenceType === 'sales_outbound';
  }

  static resolveAccountingType(transaction = {}) {
    const transactionType = transaction.transaction_type || transaction.transactionType;
    const referenceType = transaction.reference_type || transaction.referenceType;
    // A reference identifies the owning document (for example a generic inbound
    // or a two-sided exchange); the movement carries its accounting direction.
    const accountingTypes = new Set([
      'purchase_inbound',
      'purchase_receipt',
      'purchase_return',
      'production_inbound',
      'production_outbound',
      'sales_outbound',
      'sales_return',
      'sales_exchange_return',
      'sales_exchange_out',
      'manual_in',
      'manual_out',
      'adjustment_in',
      'adjustment_out',
      'check_in',
      'check_out',
      'inventory_check',
      'check',
    ]);
    return accountingTypes.has(transactionType)
      ? transactionType
      : referenceType || transactionType;
  }

  /**
   * 库存入库时自动生成成本分录
   * @param {Object} transaction 库存交易记录
   * @param {Object} context 上下文信息 { userId, periodId }
   * @returns {Promise<Object>} 分录创建结果
   */
  static async generateInboundCostEntry(transaction, context = {}) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const posting = await InventoryPostingService.requireApprovedForTransaction(
        connection,
        transaction
      );
      const userId = this.resolvePostingActorId(posting);

      // 1. 验证并获取物料信息
      const material = await this.getMaterialInfo(connection, transaction.material_id);
      const accountingDate = toLocalDateString(
        transaction.transaction_date || transaction.date || currentDateString()
      );
      const documentNumber = this.buildCostDocumentNumber(transaction, 'IN');
      await this.assertNoAmbiguousLegacyCostEntry(
        connection,
        transaction,
        'IN',
        DOCUMENT_TYPE_MAPPING.INVENTORY_INBOUND
      );
      const existingEntry = await this.findExistingActiveGlEntry(
        connection,
        DOCUMENT_TYPE_MAPPING.INVENTORY_INBOUND,
        documentNumber
      );
      if (existingEntry) {
        await connection.commit();
        return {
          skipped: true,
          entryId: existingEntry.id,
          entryNumber: existingEntry.entry_number,
          message: 'Inventory inbound cost entry already exists',
        };
      }

      // 2. 计算成本
      // ✅ 优先使用流水传入的实际账单价格 (如采购价/生产成本价)，若无则回退至移动加权平均价或静态参考价
      const inboundUnitCost =
        transaction.unit_cost !== undefined
          ? parseFloat(transaction.unit_cost)
          : parseFloat(material.cost_price || 0);
      const inboundQty = parseFloat(transaction.quantity) || 0;
      const totalCost = this.calculateTotalCost(transaction, inboundQty, inboundUnitCost);

      if (!(inboundQty > 0)) {
        throw new Error(`物料 ${material.code} 入库数量必须大于 0，不能生成成本分录`);
      }
      if (!(totalCost > 0)) {
        throw new Error(
          `物料 ${material.code} 入库成本必须大于 0，请先维护采购单价、入库单价或物料成本价`
        );
      }

      // ==========================================
      // [新增] 实施移动加权平均成本 (MAC) 闭环更新
      // ==========================================
      const oldCostPrice = parseFloat(material.cost_price || 0);
      let newMac = inboundUnitCost;

      // MAC and GL must share the approval/source locks in this transaction.
      // A deadlock can roll back the entire transaction; propagate every SQL
      // failure so the durable finance event retries from the approval gate.
      const [stockBalances] = await connection.execute(
        `SELECT quantity, total_value
           FROM inventory_stock_balances
          WHERE material_id = ?
          FOR UPDATE`,
        [transaction.material_id]
      );
      newMac = this.calculateMacFromBalances(stockBalances, inboundUnitCost);

      if (newMac > 0) {
        await connection.execute(
          'UPDATE materials SET cost_price = ? WHERE id = ? AND deleted_at IS NULL',
          [newMac.toFixed(4), transaction.material_id]
        );
        logger.info(
          `Material ${material.code} MAC updated: oldUnitCost=${oldCostPrice}, inboundUnitCost=${inboundUnitCost}, inboundQuantity=${inboundQty}, newUnitCost=${newMac.toFixed(4)}`
        );
      }

      // 3. 获取当前会计期间
      const periodId =
        context.periodId || (await this.getCurrentPeriodId(connection, accountingDate));

      // 4. 生成分录编号
      const entryNumber = await this.generateEntryNumber(connection, ENTRY_NUMBER_PREFIX.INVENTORY);

      // 5. 获取会计科目ID
      const referenceType = this.resolveAccountingType(transaction);
      const inventoryAccountId = await this.getInventoryAccountId(
        connection,
        transaction.material_id,
        referenceType
      );
      const sourceAccountId = await this.getSourceAccountId(connection, referenceType);

      // 7. 准备分录数据
      const entryData = {
        entry_number: entryNumber,
        entry_date: accountingDate,
        posting_date: accountingDate,
        document_type: DOCUMENT_TYPE_MAPPING.INVENTORY_INBOUND,
        document_number: documentNumber,
        period_id: periodId,
        description: `库存入库 - ${material.name} (${material.code})`,
        created_by: userId,
        status: 'posted',
        is_posted: 1,
      };

      // 8. 准备分录明细
      const lineMetadata = {
        ...pickLineMetadata(transaction),
        quantity: Math.abs(inboundQty),
        unit_name: transaction.quantity_unit_name || transaction.unit || null,
        unit_price: transaction.unit_cost == null ? null : inboundUnitCost,
      };
      const entryItems = [
        // 借：库存商品/原材料
        {
          ...lineMetadata,
          account_id: inventoryAccountId,
          debit_amount: totalCost,
          credit_amount: 0,
          currency_code: financeConfig.get('invoice.defaultCurrency', 'CNY'),
          exchange_rate: 1,
          description: `入库 - ${material.name} ${transaction.quantity}${transaction.unit || '个'}`,
        },
        // 贷：应付账款/银行存款（根据入库类型）
        {
          ...lineMetadata,
          account_id: sourceAccountId,
          debit_amount: 0,
          credit_amount: totalCost,
          currency_code: financeConfig.get('invoice.defaultCurrency', 'CNY'),
          exchange_rate: 1,
          description: `入库来源 - ${material.name}`,
        },
      ];

      // 9. 创建会计分录
      const entryId = await financeModel.createEntry(entryData, entryItems, connection);

      await connection.commit();

      logger.debug(
        `库存入库成本分录创建成功: ${entryNumber}, 物料: ${material.name}, 金额: ${totalCost}`
      );

      return {
        entryId,
        entryNumber,
        totalCost,
        message: '库存入库成本分录生成成功',
      };
    } catch (error) {
      await this.rollbackAfterFailure(connection, error);
      logger.error('生成库存入库成本分录失败:', {
        error: error.message,
        transaction,
        stack: error.stack,
      });
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 库存出库时自动生成成本分录
   * @param {Object} transaction 库存交易记录
   * @param {Object} context 上下文信息 { userId, periodId }
   * @returns {Promise<Object>} 分录创建结果
   */
  static async generateOutboundCostEntry(transaction, context = {}) {
    if (this.isProductionIssueTransaction(transaction)) {
      return {
        skipped: true,
        message: 'Production material issue is posted by CostAccountingService',
      };
    }
    if (this.isSalesOutboundTransaction(transaction)) {
      return {
        skipped: true,
        message: 'Sales outbound cost is posted by FinanceIntegrationService',
      };
    }

    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const posting = await InventoryPostingService.requireApprovedForTransaction(
        connection,
        transaction
      );
      const userId = this.resolvePostingActorId(posting);

      // 1. 验证并获取物料信息
      const material = await this.getMaterialInfo(connection, transaction.material_id);
      const accountingDate = toLocalDateString(
        transaction.transaction_date || transaction.date || currentDateString()
      );
      const documentNumber = this.buildCostDocumentNumber(transaction, 'OUT');
      await this.assertNoAmbiguousLegacyCostEntry(
        connection,
        transaction,
        'OUT',
        DOCUMENT_TYPE_MAPPING.INVENTORY_OUTBOUND
      );
      const existingEntry = await this.findExistingActiveGlEntry(
        connection,
        DOCUMENT_TYPE_MAPPING.INVENTORY_OUTBOUND,
        documentNumber
      );
      if (existingEntry) {
        await connection.commit();
        return {
          skipped: true,
          entryId: existingEntry.id,
          entryNumber: existingEntry.entry_number,
          message: 'Inventory outbound cost entry already exists',
        };
      }

      // 2. 计算成本
      // ✅ 出库同理，优先取透传价格，若无则取当下材料已被 MAC 算法维护好的 cost_price 移动加权均价
      const unitCost =
        transaction.unit_cost !== undefined
          ? parseFloat(transaction.unit_cost)
          : parseFloat(material.cost_price || 0);
      if (!(unitCost > 0)) {
        throw new Error(`物料 ${material.code} 出库单位成本必须大于 0，请先维护物料成本价`);
      }
      const totalCost = this.calculateTotalCost(
        transaction,
        Math.abs(parseFloat(transaction.quantity) || 0),
        unitCost
      );

      if (!(totalCost > 0)) {
        throw new Error(`物料 ${material.code} 出库总成本必须大于 0，不能生成成本分录`);
      }

      // 3. 获取当前会计期间
      const periodId =
        context.periodId || (await this.getCurrentPeriodId(connection, accountingDate));

      // 4. 生成分录编号
      const entryNumber = await this.generateEntryNumber(connection, ENTRY_NUMBER_PREFIX.INVENTORY);

      // 5. 获取会计科目ID
      const referenceType = this.resolveAccountingType(transaction);
      const costAccountId = await this.getCostAccountId(connection, referenceType);
      const inventoryAccountId = await this.getInventoryAccountId(
        connection,
        transaction.material_id,
        referenceType
      );

      // 7. 准备分录数据
      const entryData = {
        entry_number: entryNumber,
        entry_date: accountingDate,
        posting_date: accountingDate,
        document_type: DOCUMENT_TYPE_MAPPING.INVENTORY_OUTBOUND,
        document_number: documentNumber,
        period_id: periodId,
        description: `库存出库 - ${material.name} (${material.code})`,
        created_by: userId,
        status: 'posted',
        is_posted: 1,
      };

      // 8. 准备分录明细
      const lineMetadata = {
        ...pickLineMetadata(transaction),
        quantity: Math.abs(Number(transaction.quantity)),
        unit_name: transaction.quantity_unit_name || transaction.unit || null,
        unit_price: transaction.unit_cost == null ? null : unitCost,
      };
      const entryItems = [
        // 借：销售成本/生产成本（根据出库类型）
        {
          ...lineMetadata,
          account_id: costAccountId,
          debit_amount: totalCost,
          credit_amount: 0,
          currency_code: financeConfig.get('invoice.defaultCurrency', 'CNY'),
          exchange_rate: 1,
          description: `出库成本 - ${material.name} ${Math.abs(transaction.quantity)}${transaction.unit || '个'}`,
        },
        // 贷：库存商品/原材料
        {
          ...lineMetadata,
          account_id: inventoryAccountId,
          debit_amount: 0,
          credit_amount: totalCost,
          currency_code: financeConfig.get('invoice.defaultCurrency', 'CNY'),
          exchange_rate: 1,
          description: `出库 - ${material.name}`,
        },
      ];

      // 8. 创建会计分录
      const entryId = await financeModel.createEntry(entryData, entryItems, connection);

      await connection.commit();

      logger.debug(
        `库存出库成本分录创建成功: ${entryNumber}, 物料: ${material.name}, 金额: ${totalCost}`
      );

      return {
        entryId,
        entryNumber,
        totalCost,
        message: '库存出库成本分录生成成功',
      };
    } catch (error) {
      await this.rollbackAfterFailure(connection, error);
      logger.error('生成库存出库成本分录失败:', {
        error: error.message,
        transaction,
        stack: error.stack,
      });
      throw error;
    } finally {
      connection.release();
    }
  }

  // ==================== 私有辅助方法 ====================

  static async rollbackAfterFailure(connection, originalError) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      // A lost connection can also reject ROLLBACK. Preserve the original
      // failure for retry diagnostics and always release the connection.
      logger.error('库存成本分录事务回滚失败:', {
        error: rollbackError.message,
        originalError: originalError.message,
      });
    }
  }

  /**
   * 获取物料信息
   * @private
   */
  static async getMaterialInfo(connection, materialId) {
    const [materials] = await connection.execute(
      'SELECT id, name, code, price, cost_price FROM materials WHERE id = ? AND deleted_at IS NULL',
      [materialId]
    );

    if (materials.length === 0) {
      throw new Error('所选物料不存在或已停用');
    }

    return materials[0];
  }

  static async findExistingActiveGlEntry(connection, documentType, documentNumber) {
    if (!documentType || !documentNumber) return null;

    const [entries] = await connection.execute(
      `SELECT id, entry_number
       FROM gl_entries
       WHERE document_type = ?
         AND document_number = ?
         AND COALESCE(is_reversed, 0) = 0
       LIMIT 1
       FOR UPDATE`,
      [documentType, documentNumber]
    );

    return entries[0] || null;
  }

  /**
   * 获取当前会计期间ID
   * @private
   */
  static async getCurrentPeriodId(connection, date = currentDateString()) {
    const today = toLocalDateString(date);

    const [periods] = await connection.execute(
      'SELECT id FROM gl_periods WHERE start_date <= ? AND end_date >= ? AND COALESCE(is_closed, 0) = 0 AND COALESCE(is_locked, 0) = 0 LIMIT 1',
      [today, today]
    );

    if (periods.length === 0) {
      throw new Error(ERROR_MESSAGES.PERIOD_NOT_FOUND);
    }

    return periods[0].id;
  }

  /**
   * 获取库存科目ID
   * @private
   */
  static async getInventoryAccountId(connection, materialId = null, referenceType = null) {
    // Purchase receipts and their returns use the same configured inventory
    // classification so a return reverses the account recognized at receipt.
    await accountingConfig.loadFromDatabase(db);
    let accountKey = ['purchase_inbound', 'purchase_receipt', 'purchase_return'].includes(
      referenceType
    )
      ? 'RAW_MATERIALS'
      : 'INVENTORY_GOODS';

    // 盘点/手工调整类业务按物料主数据属性区分原材料与库存商品，避免原材料盘盈/盘亏误挂库存商品
    if (
      materialId &&
      ['check', 'inventory_check', 'check_in', 'check_out', 'adjustment_in', 'adjustment_out', 'manual_in', 'manual_out'].includes(
        referenceType
      )
    ) {
      try {
        const [matRows] = await connection.execute(
          'SELECT material_type FROM materials WHERE id = ? LIMIT 1',
          [materialId]
        );
        const matType = String(matRows?.[0]?.material_type || '').toLowerCase();
        if (matType === 'raw' || matType === 'raw_material' || matType.includes('原')) {
          accountKey = 'RAW_MATERIALS';
        }
      } catch {
        // 保持默认科目兜底
      }
    }

    const accountCode = accountingConfig.getAccountCode(accountKey);

    const [accounts] = await connection.execute(
      'SELECT id FROM gl_accounts WHERE account_code = ? LIMIT 1',
      [accountCode]
    );

    if (accounts.length === 0) {
      throw new Error(`${ERROR_MESSAGES.ACCOUNT_NOT_FOUND}: ${accountCode}`);
    }

    return accounts[0].id;
  }

  /**
   * 获取来源科目ID（入库时的贷方科目）
   * @private
   */
  static async getSourceAccountId(connection, referenceType) {
    // 从配置中获取科目编码
    await accountingConfig.loadFromDatabase(db);

    let accountKey;

    switch (referenceType) {
      case 'purchase_inbound':
      case 'purchase_receipt':
        accountKey = 'GR_IR'; // 应付暂估 / GR_IR
        break;
      case 'production_inbound':
        accountKey = 'PRODUCTION_COST'; // 生产成本
        break;
      case 'sales_return':
      case 'sales_exchange_return':
      case 'sales_exchange':
        accountKey = 'SALES_COST'; // 销售退货入库冲回主营业务成本
        break;
      case 'manual_in':
      case 'adjustment_in':
      case 'check':
      case 'inventory_check':
      case 'check_in': {
        const candidateKeys = [
          'PENDING_PROPERTY_LOSS',
          'INVENTORY_GAIN_LOSS',
          'MANUFACTURING_EXPENSE',
          'NON_OPERATING_INCOME',
          'ADMIN_EXPENSE',
        ];
        for (const candidateKey of candidateKeys) {
          const candidateCode = accountingConfig.getAccountCode(candidateKey);
          if (!candidateCode) continue;
          const [matched] = await connection.execute(
            'SELECT id FROM gl_accounts WHERE account_code = ? LIMIT 1',
            [candidateCode]
          );
          if (matched.length > 0) {
            return matched[0].id;
          }
        }
        accountKey = 'MANUFACTURING_EXPENSE';
        break;
      }
      default:
        accountKey = 'ACCOUNTS_PAYABLE'; // 默认应付账款
    }

    const accountCode = accountingConfig.getAccountCode(accountKey);

    const [accounts] = await connection.execute(
      'SELECT id FROM gl_accounts WHERE account_code = ? LIMIT 1',
      [accountCode]
    );

    if (accounts.length === 0) {
      throw new Error(`${ERROR_MESSAGES.ACCOUNT_NOT_FOUND}: ${accountCode}`);
    }

    return accounts[0].id;
  }

  /**
   * 获取成本科目ID（出库时的借方科目）
   * @private
   */
  static async getCostAccountId(connection, referenceType) {
    // 从配置中获取科目编码
    await accountingConfig.loadFromDatabase(db);

    let accountKey;

    switch (referenceType) {
      case 'purchase_return':
        accountKey = 'GR_IR'; // 采购退货出库借方科目：应付暂估
        break;
      case 'sales_outbound':
      case 'sales_exchange_out':
      case 'sales_exchange':
      case 'sale':
      case 'outbound': // 添加通用出库类型
        accountKey = 'SALES_COST'; // 销售成本
        break;
      case 'production_outbound':
        accountKey = 'PRODUCTION_COST'; // 生产成本
        break;
      case 'manual_out':
      case 'adjustment_out':
        accountKey = 'MANUFACTURING_EXPENSE'; // 制造费用
        break;
      case 'check':
      case 'inventory_check':
      case 'check_out': {
        const candidateKeys = [
          'PENDING_PROPERTY_LOSS',
          'INVENTORY_GAIN_LOSS',
          'ADMIN_EXPENSE',
          'MANUFACTURING_EXPENSE',
        ];
        for (const candidateKey of candidateKeys) {
          const candidateCode = accountingConfig.getAccountCode(candidateKey);
          if (!candidateCode) continue;
          const [matched] = await connection.execute(
            'SELECT id FROM gl_accounts WHERE account_code = ? LIMIT 1',
            [candidateCode]
          );
          if (matched.length > 0) {
            return matched[0].id;
          }
        }
        accountKey = 'MANUFACTURING_EXPENSE';
        break;
      }
      default:
        accountKey = 'SALES_COST'; // 默认销售成本
    }

    const accountCode = accountingConfig.getAccountCode(accountKey);

    const [accounts] = await connection.execute(
      'SELECT id FROM gl_accounts WHERE account_code = ? LIMIT 1',
      [accountCode]
    );

    if (accounts.length === 0) {
      throw new Error(`${ERROR_MESSAGES.ACCOUNT_NOT_FOUND}: ${accountCode}`);
    }

    return accounts[0].id;
  }

  /**
   * 生成分录编号
   * @private
   */
  static async generateEntryNumber(connection, prefix) {
    const dateStr = currentDateString().replace(/-/g, '');

    const likePrefix = `${prefix}${dateStr}`;
    // 取序号部分的数值最大值（而非字典序/末3位），避免超 999 后重号或截断
    const [result] = await connection.execute(
      `SELECT MAX(CAST(SUBSTRING(entry_number, ?) AS UNSIGNED)) AS max_seq
       FROM gl_entries WHERE entry_number LIKE ? FOR UPDATE`,
      [likePrefix.length + 1, `${likePrefix}%`]
    );

    const maxSeq = result[0].max_seq || 0;
    const nextNo = `${likePrefix}${String(maxSeq + 1).padStart(3, '0')}`;

    return nextNo;
  }

  /**
   * 盘亏非正常损失进项税额转出（财税准则：借 待处理流动资产损溢 190101 / 贷 应交增值税-进项税额转出 222101007）
   */
  static async createAbnormalLossVatTransferEntry(
    connection,
    { lossCostAmount, vatRate = 0.13, periodDate, documentNo, departmentId = null, userId = null }
  ) {
    const costAmt = Math.round((Number(lossCostAmount) || 0) * 100) / 100;
    const rate = Number(vatRate) || 0;
    const transferOutTax = Math.round(costAmt * rate * 100) / 100;
    if (!(costAmt > 0) || !(transferOutTax > 0)) {
      return null;
    }

    await accountingConfig.loadFromDatabase(db);
    const LeafAccountResolver = require('../finance/LeafAccountResolver');
    const pendingLossAccountId = await LeafAccountResolver.resolveLeafAccountId(connection, {
      accountCode: accountingConfig.getAccountCode('PENDING_PROPERTY_LOSS') || '190101',
      currencyCode: 'CNY',
      label: '待处理财产损溢',
    });
    const vatTransferOutAccountId = await LeafAccountResolver.resolveLeafAccountId(connection, {
      accountCode: accountingConfig.getAccountCode('VAT_INPUT_TRANSFER_OUT') || '222101007',
      currencyCode: 'CNY',
      label: '应交增值税-进项税额转出',
    });

    const dateStr = toLocalDateString(periodDate || currentDateString());
    const [periods] = await connection.execute(
      `SELECT id FROM gl_periods
        WHERE ? BETWEEN start_date AND end_date
          AND COALESCE(is_closed, 0) = 0
          AND COALESCE(is_locked, 0) = 0
        ORDER BY id DESC LIMIT 1`,
      [dateStr]
    );
    const periodId = periods?.[0]?.id || null;
    const entryNumber = await this.generateEntryNumber(connection, 'IVT');
    const { resolveActorUserId } = require('../../utils/userUtils');
    const { DOCUMENT_TYPE_MAPPING } = require('../../constants/financeConstants');
    const actorId = await resolveActorUserId(connection, userId);

    const financeModel = require('../../models/finance');
    return await financeModel.createEntry(
      {
        voucher_word: '转',
        entry_number: entryNumber,
        entry_date: dateStr,
        posting_date: dateStr,
        period_id: periodId,
        document_type: DOCUMENT_TYPE_MAPPING.INVENTORY_CHECK || 'inventory_check',
        document_number: documentNo || entryNumber,
        transaction_type: 'INVENTORY_ABNORMAL_LOSS_VAT_TRANSFER',
        description: `盘亏非正常损失进项税额转出 (${documentNo || entryNumber})`,
        created_by: actorId,
        posted_by: actorId,
        status: 'posted',
        is_posted: 1,
      },
      [
        {
          account_id: pendingLossAccountId,
          debit_amount: transferOutTax,
          credit_amount: 0,
          department_id: departmentId,
          description: '非正常损失转入待处理财产损溢（进项税转出）',
        },
        {
          account_id: vatTransferOutAccountId,
          debit_amount: 0,
          credit_amount: transferOutTax,
          description: '盘亏非正常损失进项税额转出',
        },
      ],
      connection
    );
  }
}

module.exports = InventoryCostService;
