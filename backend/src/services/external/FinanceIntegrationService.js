const db = require('../../config/db');
const SystemConfigService = require('../system/SystemConfigService');
const arModel = require('../../models/ar');
const apModel = require('../../models/ap');
const financeModel = require('../../models/finance');
const taxModel = require('../../models/tax');
const { financeConfig } = require('../../config/financeConfig');
const { resolveActorUserId } = require('../../utils/userUtils');
const DocumentLinkService = require('../business/DocumentLinkService');
const InventoryPostingService = require('../InventoryPostingService');
const SalesReturnValuationService = require('../business/SalesReturnValuationService');
const SalesOutboundValuationService = require('../business/SalesOutboundValuationService');
const {
  pickLineMetadata,
  pickCommonLineMetadata,
  resolveCommonLineMetadata,
} = require('../finance/voucherLineMetadata');
const {
  resolveVoucherCurrency,
  resolveSameVoucherCurrency,
} = require('../finance/invoiceVoucherLines');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../constants/documentLinkTypes');
const { logger } = require('../../utils/logger');
const {
  DOCUMENT_TYPES,
  TAX_RELATED_DOCUMENT_TYPES,
  taxRelatedDocumentTypeMatchList,
} = require('../../constants/financeConstants');
const {
  normalizeTaxRate,
  roundMoney,
  taxAmount: calculateTaxAmount,
  calculateLines,
} = require('../../utils/money');
const {
  resolveUnitPrice,
  resolveTaxRate,
  sqlUnitPriceExpr,
  sqlTaxRateExpr,
  sqlNonZeroUnitPrice,
} = require('../../utils/unitPriceFields');
const {
  addDaysToDateString,
  currentDateString,
  toLocalDateString,
} = require('../../utils/dateUtils');

// 表级单价列（SQL 只允许用这些表达式，禁止在 purchase_* 上写 unit_price）
// 采购订单/入库: price；销售订单: unit_price；销售出库: price

class FinanceIntegrationService {
  static async requireApprovedInventoryPosting(connection, sourceType, sourceNo, sourceId = null) {
    if (sourceType === 'purchase_receipt') {
      const { movement } = await InventoryPostingService.getApprovalBySource(
        {
          sourceType,
          sourceId,
          sourceNo,
        },
        connection
      );
      if (!movement || movement.finance_status !== 'approved' || Number(movement.locked) !== 1) {
        throw Object.assign(new Error(`采购收货单 ${sourceNo} 尚无已锁定的财务过账记录`), {
          code: 'INVENTORY_POSTING_REQUIRED',
          statusCode: 409,
        });
      }
      const approved = await InventoryPostingService.requireApprovedForTransaction(connection, {
        posting_document_id: movement.id,
        reference_no: sourceNo,
      });
      const receipt = await require('../business/PurchaseReceiptPostingSourceService').resolve(
        connection,
        approved
      );
      if (receipt?.receiptId !== Number(sourceId) || receipt.receiptNo !== sourceNo) {
        throw Object.assign(new Error('采购收货凭证与财务审核来源不一致'), {
          code: 'POSTING_SOURCE_CHANGED',
          statusCode: 409,
        });
      }
      return approved;
    }
    return InventoryPostingService.requireApprovedForTransaction(connection, {
      reference_type: sourceType,
      reference_no: sourceNo,
    });
  }

  static formatMaterialLabel(item) {
    const code = item.material_code || item.product_code || '';
    const name = item.material_name || item.product_name || '';
    const specs = item.specs || item.specification || '';
    const label = [code, name, specs].filter(Boolean).join(' ');
    return label || '未命名物料';
  }

  static resolveTaxAmount(baseAmount, explicitTaxAmount, taxRate) {
    if (explicitTaxAmount !== null && explicitTaxAmount !== undefined && explicitTaxAmount !== '') {
      return roundMoney(explicitTaxAmount);
    }
    return calculateTaxAmount(baseAmount, normalizeTaxRate(taxRate, 0));
  }

  /**
   * 解析付款/收款账期（天）
   * 优先级：显式覆盖 > 往来单位 payment_term_days > 订单 payment_terms 文本 > 系统默认
   */
  static parsePaymentTermDays(raw, fallback = 30) {
    if (raw === null || raw === undefined || raw === '') return fallback;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return Math.min(3650, Math.floor(raw));
    }
    const text = String(raw).trim();
    if (/^\d+$/.test(text)) {
      return Math.min(3650, parseInt(text, 10));
    }
    // 常见写法：30天 / 月结30天 / Net 30 / 货到30天付款
    const m = text.match(/(\d+)\s*天/) || text.match(/net\s*(\d+)/i) || text.match(/(\d+)/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n >= 0) return Math.min(3650, n);
    }
    // fallback 显式为 null 时表示「无法解析」
    return fallback;
  }

  static async resolvePartyPaymentTermDays(
    connection,
    { supplierId = null, customerId = null, orderTerms = null } = {}
  ) {
    const fallback = financeConfig.get('invoice.defaultPaymentTermDays', 30);
    // 订单级账期优先（数字天或文本条款）
    if (orderTerms !== null && orderTerms !== undefined && orderTerms !== '') {
      const fromOrder = this.parsePaymentTermDays(orderTerms, null);
      // parse 失败时 fallback 会返回默认；仅当能解析出有效值时采用订单
      if (fromOrder != null && Number.isFinite(fromOrder)) {
        // 若 orderTerms 是纯文本且无法解析，parse 会返回 fallback；用显式检测区分
        if (
          typeof orderTerms === 'number' ||
          /^\d+$/.test(String(orderTerms).trim()) ||
          /(\d+)\s*天|net\s*\d+/i.test(String(orderTerms))
        ) {
          return fromOrder;
        }
      }
    }
    try {
      if (supplierId) {
        const [rows] = await connection.execute(
          'SELECT payment_term_days FROM suppliers WHERE id = ? LIMIT 1',
          [supplierId]
        );
        if (rows[0]?.payment_term_days != null && rows[0].payment_term_days !== '') {
          return this.parsePaymentTermDays(rows[0].payment_term_days, fallback);
        }
      }
      if (customerId) {
        const [rows] = await connection.execute(
          'SELECT payment_term_days FROM customers WHERE id = ? LIMIT 1',
          [customerId]
        );
        if (rows[0]?.payment_term_days != null && rows[0].payment_term_days !== '') {
          return this.parsePaymentTermDays(rows[0].payment_term_days, fallback);
        }
      }
    } catch (e) {
      // 列未迁移时降级，不阻断开票
      if (e.code !== 'ER_BAD_FIELD_ERROR') {
        logger.warn('[FinanceIntegration] 读取往来账期失败', { message: e.message });
      }
    }
    if (orderTerms) {
      return this.parsePaymentTermDays(orderTerms, fallback);
    }
    return this.parsePaymentTermDays(fallback, 30);
  }

  static formatPaymentTermsText(days) {
    const n = this.parsePaymentTermDays(days, 30);
    if (n === 0) return '货到付款';
    return `${n}天付款`;
  }

  static assertMoneyMatches(actual, expected, label) {
    const actualCents = Math.round((parseFloat(actual) || 0) * 100);
    const expectedCents = Math.round((parseFloat(expected) || 0) * 100);
    if (Math.abs(actualCents - expectedCents) > 1) {
      throw new Error(
        `${label}金额不一致: 已存在=${(actualCents / 100).toFixed(2)}, 应生成=${(expectedCents / 100).toFixed(2)}`
      );
    }
  }

  /**
   * 批量解析会计科目ID（1次查询替代 N+1）
   * @param {string[]} keys - 科目配置键名数组，如 ['ACCOUNTS_RECEIVABLE', 'SALES_REVENUE']
   * @returns {Object} key → accountId 的映射，例如 { ACCOUNTS_RECEIVABLE: 12, SALES_REVENUE: 15 }
   * @throws {Error} 如果任何科目缺少配置或不存在
   */
  static async resolveAccountIds(keys, options = {}) {
    const { accountingConfig } = require('../../config/accountingConfig');
    const LeafAccountResolver = require('../finance/LeafAccountResolver');
    const currencyCode = String(options.currencyCode || 'CNY')
      .trim()
      .toUpperCase();
    // 0. 确保从数据库加载最新科目配置
    try {
      await accountingConfig.loadFromDatabase(db);
    } catch {
      // 保持后备配置继续
    }

    // 1. 从配置中解析出所有科目编码
    const keyToCode = {};
    for (const key of keys) {
      const code = accountingConfig.getAccountCode(key);
      if (!code) {
        throw new Error(`缺少必需的财务配置: ${key}，请先在财务设置中配置`);
      }
      keyToCode[key] = code;
    }

    // 2. 批量查询所有科目ID（优先匹配启用状态 is_active = 1）
    const uniqueCodes = [...new Set(Object.values(keyToCode))];
    const placeholders = uniqueCodes.map(() => '?').join(',');
    let rows;
    try {
      [rows] = await db.pool.execute(
        `SELECT a.id, a.account_code, a.is_active,
                (SELECT COUNT(*) FROM gl_accounts c WHERE c.parent_id = a.id AND c.is_active = 1) AS active_children
           FROM gl_accounts a
          WHERE a.account_code IN (${placeholders})
          ORDER BY a.is_active DESC, a.id ASC`,
        uniqueCodes
      );
    } catch {
      [rows] = await db.pool.execute(
        `SELECT id, account_code, is_active FROM gl_accounts WHERE account_code IN (${placeholders}) ORDER BY is_active DESC, id ASC`,
        uniqueCodes
      );
    }

    // 3. 构建编码→ID映射（优先选用激活科目；若命中父科目则自动下钻最末级明细科目）
    const codeToId = {};
    for (const row of rows) {
      if (row.is_active || !codeToId[row.account_code]) {
        if (Number(row.active_children) > 0 && options.allowParent !== true) {
          const leaf = await LeafAccountResolver.resolveLeafAccount(db.pool, {
            accountId: row.id,
            currencyCode,
            excludeCodes: String(row.account_code).trim() === '2202' ? ['220201'] : [],
          });
          codeToId[row.account_code] = leaf ? leaf.id : row.id;
        } else {
          codeToId[row.account_code] = row.id;
        }
      }
    }

    // 4. 对未命中或未激活的科目，尝试从 gl_account_mappings 智能回退
    const missingKeys = keys.filter((k) => !codeToId[keyToCode[k]]);
    if (missingKeys.length > 0) {
      try {
        const [mappingRows] = await db.pool.execute(
          `SELECT gam.mapping_key, gam.account_id, ga.is_active, ga.account_code
           FROM gl_account_mappings gam
           JOIN gl_accounts ga ON gam.account_id = ga.id
           WHERE ga.is_active = 1`
        );
        const keyAliases = {
          COST_OF_GOODS_SOLD: ['COST_OF_SALES', 'SALES_COST', 'COST_OF_GOODS_SOLD'],
          SALES_COST: ['COST_OF_SALES', 'SALES_COST', 'COST_OF_GOODS_SOLD'],
          INVENTORY: ['FINISHED_GOODS', 'INVENTORY_FINISHED', 'INVENTORY_GOODS', 'INVENTORY'],
          FINISHED_GOODS: ['FINISHED_GOODS', 'INVENTORY_FINISHED', 'INVENTORY_GOODS'],
          RAW_MATERIALS: ['RAW_MATERIALS', 'INVENTORY_RAW'],
          ACCOUNTS_RECEIVABLE: ['ACCOUNTS_RECEIVABLE'],
          ACCOUNTS_PAYABLE: ['ACCOUNTS_PAYABLE'],
          SALES_REVENUE: ['SALES_REVENUE'],
          PRODUCTION_COST: ['PRODUCTION_COST', 'WIP_ACCOUNT', 'MATERIAL_COST'],
        };
        for (const k of missingKeys) {
          const aliases = keyAliases[k] || [k];
          const matched = mappingRows.find((m) => aliases.includes(m.mapping_key));
          if (matched) {
            codeToId[keyToCode[k]] = matched.account_id;
          }
        }
      } catch (fallbackError) {
        logger.warn(
          '[FinanceIntegrationService] gl_account_mappings fallback failed:',
          fallbackError.message
        );
      }
    }

    // 5. 校验并构建返回结果
    const result = {};
    for (const key of keys) {
      const code = keyToCode[key];
      if (!codeToId[code]) {
        throw new Error(`相关的财务科目不存在或未启用: ${code}，请前往会计科目页面配置后再试！`);
      }
      result[key] = codeToId[code];
    }

    return result;
  }

  /**
   * 验证必需的财务配置（委托给 resolveAccountIds）
   */
  static async validateRequiredConfigs(keys) {
    await this.resolveAccountIds(keys);
  }

  /**
   * 获取会计科目ID（单个查询，保留兼容性）
   */
  static async getAccountIdByKey(key) {
    try {
      const result = await this.resolveAccountIds([key]);
      return result[key] || null;
    } catch {
      return null;
    }
  }

  /**
   * 获取当前打开的会计期间
   */
  static async getCurrentPeriod(connection, date = null) {
    const targetDate = date ? toLocalDateString(date) : currentDateString();
    const [periods] = await connection.execute(
      'SELECT id FROM gl_periods WHERE is_closed = 0 AND COALESCE(is_locked, 0) = 0 AND start_date <= ? AND end_date >= ?',
      [targetDate, targetDate]
    );

    if (periods.length === 0) {
      throw new Error(`找不到包含日期 ${targetDate} 的已打开会计期间`);
    }

    return periods[0];
  }

  /**
   * 加载系统配置到内存
   */
  static async loadConfigurations() {
    await financeConfig.loadFromDatabase(db);
  }

  /**
   * 生成业务单据编号
   */
  static async generateInvoiceNumber(prefix, connection) {
    const CodeGeneratorService = require('../business/CodeGeneratorService');
    const businessType = prefix === 'AR' ? 'ar_invoice' : 'ap_invoice';
    return await CodeGeneratorService.nextCode(businessType, connection);
  }

  /**
   * 税务发票编号（编码规则 tax_invoice，禁止业务侧硬编码「待补录-」）
   * 真票号可在认证后通过 updateTaxInvoiceNumber 回写
   */
  static async generateTaxInvoiceNumber(connection) {
    const CodeGeneratorService = require('../business/CodeGeneratorService');
    return await CodeGeneratorService.nextCode('tax_invoice', connection);
  }

  /**
   * 来源单据幂等查询：
   * - 仅「有效」发票阻止重生（已取消/作废不算）
   * - 配合 UNIQUE(source_type,source_id)：取消时应释放 source（见 releaseSourceOnCancel）
   * @param {object} [options]
   * @param {boolean} [options.includeInactive=false] 为 true 时含作废（仅诊断用）
   */
  static async findExistingInvoiceBySource(
    connection,
    tableName,
    sourceType,
    sourceId,
    options = {}
  ) {
    if (!sourceId) return null;
    const allowedTables = {
      ar_invoices: 'invoice_number',
      ap_invoices: 'invoice_number',
    };
    const invoiceNumberColumn = allowedTables[tableName];
    if (!invoiceNumberColumn) {
      throw new Error(`不支持的发票幂等表: ${tableName}`);
    }

    const { INACTIVE_INVOICE_STATUSES } = require('../../constants/financeConstants');
    const includeInactive = options.includeInactive === true;
    const inactiveList = [...INACTIVE_INVOICE_STATUSES];
    const inactivePh = inactiveList.map(() => '?').join(', ');

    const sql = includeInactive
      ? `SELECT id, ${invoiceNumberColumn} AS invoice_number, total_amount, status
         FROM ${tableName}
         WHERE source_type = ? AND source_id = ?
         ORDER BY id DESC LIMIT 1 FOR UPDATE`
      : `SELECT id, ${invoiceNumberColumn} AS invoice_number, total_amount, status
         FROM ${tableName}
         WHERE source_type = ? AND source_id = ?
           AND status NOT IN (${inactivePh})
         ORDER BY id DESC LIMIT 1 FOR UPDATE`;

    const params = includeInactive
      ? [sourceType, sourceId]
      : [sourceType, sourceId, ...inactiveList];

    const [rows] = await connection.execute(sql, params);
    return rows[0] || null;
  }

  /**
   * 发票取消/作废后释放来源唯一键，允许同业务单据重新生成
   */
  static async releaseInvoiceSourceOnCancel(connection, tableName, invoiceId) {
    const allowed = new Set(['ar_invoices', 'ap_invoices']);
    if (!allowed.has(tableName) || !invoiceId) return;
    await connection.execute(
      `UPDATE ${tableName}
       SET source_id = NULL,
           notes = CONCAT(COALESCE(notes, ''), CASE WHEN COALESCE(notes,'') = '' THEN '' ELSE ' | ' END,
             '[source released on cancel ', DATE_FORMAT(NOW(), '%Y-%m-%d %H:%i'), ']'),
           updated_at = NOW()
       WHERE id = ?
         AND source_id IS NOT NULL`,
      [invoiceId]
    );
  }

  /**
   * 生成前清理：已取消/作废票仍占用 source_id 时释放 uq_source，避免
   * Duplicate entry 'purchase_receipt-xxx' for key 'uq_source'
   * （手工改 status 或旧数据未走 release 时会出现）
   */
  static async releaseStaleInactiveSource(connection, tableName, sourceType, sourceId) {
    if (!sourceId || !tableName) return 0;
    const stale = await this.findExistingInvoiceBySource(
      connection,
      tableName,
      sourceType,
      sourceId,
      { includeInactive: true }
    );
    if (!stale) return 0;

    const { INACTIVE_INVOICE_STATUSES } = require('../../constants/financeConstants');
    const status = String(stale.status || '');
    const inactive = INACTIVE_INVOICE_STATUSES.some(
      (s) => String(s).toLowerCase() === status.toLowerCase()
    );
    // 仅释放无效票；有效票由调用方走 skipped 分支
    if (!inactive) return 0;

    await this.releaseInvoiceSourceOnCancel(connection, tableName, stale.id);

    // 同步来源单据开票状态，避免列表被 invoice_status=invoiced 挡住
    if (sourceType === 'purchase_receipt') {
      await connection.execute(
        `UPDATE purchase_receipts
         SET invoice_status = 'uninvoiced', updated_at = NOW()
         WHERE id = ? AND deleted_at IS NULL`,
        [sourceId]
      );
    } else if (sourceType === 'sales_outbound') {
      // 出库表未必有 invoice_status；忽略失败
      try {
        await connection.execute(
          `UPDATE sales_outbound SET updated_at = NOW() WHERE id = ? AND deleted_at IS NULL`,
          [sourceId]
        );
      } catch {
        /* optional column */
      }
    }

    logger.info('[FinanceIntegration] 已释放作废票占用的来源唯一键', {
      tableName,
      sourceType,
      sourceId,
      invoiceId: stale.id,
      invoiceNumber: stale.invoice_number,
      status: stale.status,
    });
    return 1;
  }

  static async findExistingTaxInvoice(connection, relatedDocumentType, relatedDocumentId) {
    if (!relatedDocumentId) return null;
    const types = taxRelatedDocumentTypeMatchList(relatedDocumentType);
    if (types.length === 0) return null;
    const placeholders = types.map(() => '?').join(', ');
    const [rows] = await connection.execute(
      `SELECT id, invoice_number, total_amount, status
       FROM tax_invoices
       WHERE related_document_type IN (${placeholders})
         AND related_document_id = ?
         AND COALESCE(status, '') <> '已作废'
       LIMIT 1
       FOR UPDATE`,
      [...types, relatedDocumentId]
    );
    return rows[0] || null;
  }

  /**
   * 锁定业务来源单据，序列化集成生成（无来源行时唯一索引仍兜底）
   */
  static async lockSourceDocument(connection, tableName, sourceId) {
    const allowed = new Set([
      'sales_orders',
      'purchase_orders',
      'purchase_receipts',
      'sales_outbound', // 表名单数，与 baseline 一致
      'sales_returns',
      'purchase_returns',
    ]);
    if (!allowed.has(tableName) || !sourceId) return;
    await connection.execute(`SELECT id FROM ${tableName} WHERE id = ? FOR UPDATE`, [sourceId]);
  }

  static async findExistingActiveGlEntry(connection, documentType, documentNumber) {
    if (!documentNumber) return null;
    const [rows] = await connection.execute(
      `SELECT ge.id, ge.entry_number,
              ROUND(COALESCE(SUM(gei.debit_amount), 0), 2) AS total_debit,
              ROUND(COALESCE(SUM(gei.credit_amount), 0), 2) AS total_credit
       FROM gl_entries ge
       LEFT JOIN gl_entry_items gei ON gei.entry_id = ge.id
       WHERE ge.document_type = ?
         AND ge.document_number = ?
         AND COALESCE(ge.is_reversed, 0) = 0
       GROUP BY ge.id, ge.entry_number
       LIMIT 1
       FOR UPDATE`,
      [documentType, documentNumber]
    );
    return rows[0] || null;
  }

  static async getMaterialCostById(connection, materialIds) {
    const ids = [
      ...new Set(
        (materialIds || [])
          .map((id) => Number.parseInt(id, 10))
          .filter((id) => Number.isInteger(id) && id > 0)
      ),
    ];
    if (ids.length === 0) return new Map();

    const placeholders = ids.map(() => '?').join(',');
    const [rows] = await connection.query(
      `SELECT id, COALESCE(NULLIF(cost_price, 0), NULLIF(price, 0), 0) AS unit_cost
       FROM materials
       WHERE id IN (${placeholders})
       FOR UPDATE`,
      ids
    );

    return new Map(rows.map((row) => [Number(row.id), Number.parseFloat(row.unit_cost || 0)]));
  }

  /**
   * 读取外委发料实际发生的库存成本。
   *
   * 委外发料会先由 InventoryService 按 FIFO 拆批写入 inventory_ledger，
   * 因此这里应以出库台账的 unit_cost 为准，而不是只读取 materials.cost_price。
   * 后者在历史导入物料上可能为 0，但台账仍然保存了可用成本。
   */
  static async getOutsourcedIssueCost(connection, processingNo) {
    if (!processingNo) {
      return { totalCost: 0, ledgerLines: 0, invalidCostLines: 0 };
    }

    const [rows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(ABS(quantity) * unit_cost), 0), 2) AS total_cost,
              SUM(CASE WHEN COALESCE(unit_cost, 0) <= 0 THEN 1 ELSE 0 END) AS invalid_cost_lines,
              COUNT(*) AS ledger_lines
         FROM inventory_ledger
        WHERE reference_no = ?
          AND transaction_type = 'outsourced_outbound'
          AND quantity < 0`,
      [processingNo]
    );

    return {
      totalCost: roundMoney(rows[0]?.total_cost || 0),
      ledgerLines: Number(rows[0]?.ledger_lines || 0),
      invalidCostLines: Number(rows[0]?.invalid_cost_lines || 0),
    };
  }

  /**
   * 计算委外入库本次应结转的材料成本和逐行入库成本。
   *
   * 材料成本在所有成品足量入库后只应结转一次，因此分批入库按
   * 本次累计实收数量相对计划总数量的增量进行分摊。加工费则按
   * 入库明细的加工单价直接计入成品成本。
   */
  static async getOutsourcedReceiptCostAllocation(connection, receipt, items) {
    const processingId = Number(receipt?.processing_id || 0);
    const receiptId = Number(receipt?.id || receipt?.receipt_id || 0);
    const normalizedItems = Array.isArray(items) ? items : [];
    const currentQuantity = normalizedItems.reduce(
      (sum, item) => sum + Math.max(Number(item.actual_quantity || 0), 0),
      0
    );

    if (!processingId || currentQuantity <= 0) {
      throw new Error('委外入库缺少有效加工单或实收数量');
    }

    const [productRows] = await connection.execute(
      `SELECT product_id, quantity
         FROM outsourced_processing_products
        WHERE processing_id = ?`,
      [processingId]
    );
    const plannedQuantity = productRows.reduce(
      (sum, row) => sum + Math.max(Number(row.quantity || 0), 0),
      0
    );
    if (plannedQuantity <= 0) {
      throw new Error(`委外加工单 ${receipt.processing_no || '该委外加工单'} 没有有效成品计划数量`);
    }

    const priorParams = [processingId];
    let receiptExclusion = '';
    if (receiptId > 0) {
      receiptExclusion = ' AND opr.id <> ?';
      priorParams.push(receiptId);
    }
    const [priorRows] = await connection.execute(
      `SELECT COALESCE(SUM(opri.actual_quantity), 0) AS received_quantity
         FROM outsourced_processing_receipt_items opri
         INNER JOIN outsourced_processing_receipts opr
           ON opr.id = opri.receipt_id
        WHERE opr.processing_id = ?
          AND opr.status IN ('confirmed', 'completed')
          ${receiptExclusion}`,
      priorParams
    );
    const priorQuantity = Math.max(Number(priorRows[0]?.received_quantity || 0), 0);

    let materialCost = 0;
    const issueCost = await this.getOutsourcedIssueCost(connection, receipt.processing_no);
    if (issueCost.ledgerLines > 0) {
      if (issueCost.invalidCostLines > 0) {
        throw new Error(
          `委外加工单 ${receipt.processing_no || processingId} 存在零成本发料台账，不能生成委外入库凭证`
        );
      }
      materialCost = issueCost.totalCost;
    }

    if (materialCost <= 0) {
      const [materialRows] = await connection.execute(
        `SELECT material_id, quantity
           FROM outsourced_processing_materials
          WHERE processing_id = ?`,
        [processingId]
      );
      const materialCostById = await this.getMaterialCostById(
        connection,
        materialRows.map((item) => item.material_id)
      );
      materialCost = materialRows.reduce(
        (sum, item) =>
          sum + Number(item.quantity || 0) * (materialCostById.get(Number(item.material_id)) || 0),
        0
      );
    }
    materialCost = roundMoney(materialCost);

    const previousRatio = Math.min(priorQuantity / plannedQuantity, 1);
    const currentRatio = Math.min((priorQuantity + currentQuantity) / plannedQuantity, 1);
    const allocatedMaterialCost = roundMoney(
      roundMoney(materialCost * currentRatio) - roundMoney(materialCost * previousRatio)
    );
    const processingFee = roundMoney(
      normalizedItems.reduce(
        (sum, item) => sum + Number(item.actual_quantity || 0) * Number(item.unit_price || 0),
        0
      )
    );

    const materialUnitCost = materialCost / plannedQuantity;
    const materialCostByItemId = new Map();
    for (const item of normalizedItems) {
      const quantity = Math.max(Number(item.actual_quantity || 0), 0);
      const itemMaterialCost = Number((materialUnitCost * quantity).toFixed(6));
      const unitCost =
        quantity > 0 ? Number((materialUnitCost + Number(item.unit_price || 0)).toFixed(6)) : 0;
      materialCostByItemId.set(Number(item.id), {
        materialCost: itemMaterialCost,
        unitCost,
      });
    }

    return {
      materialCost,
      allocatedMaterialCost,
      processingFee,
      totalInventoryValue: roundMoney(allocatedMaterialCost + processingFee),
      materialCostByItemId,
    };
  }

  // ==================== 销售模块集成 ====================

  /**
   * 刷新销售订单开票状态（按已确认 AR 金额 vs 订单金额）
   */
  static async refreshSalesOrderInvoiceStatus(connection, orderId) {
    if (!orderId) return;
    // 明细：unit_price + tax_percent；表头：tax_rate / tax_amount / total_amount
    const itemPriceCol = sqlUnitPriceExpr(null, 'sales_order_items'); // unit_price
    const itemTaxCol = sqlTaxRateExpr(null, 'sales_order_items'); // tax_percent
    const [orderRows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(quantity * ${itemPriceCol}), 0), 2) AS subtotal,
              MAX(${itemTaxCol}) AS tax_percent
       FROM sales_order_items
       WHERE order_id = ?`,
      [orderId]
    );
    const [taxRows] = await connection.execute(
      `SELECT tax_rate, tax_amount, total_amount, subtotal
       FROM sales_orders WHERE id = ? LIMIT 1`,
      [orderId]
    );
    const subtotal = roundMoney(orderRows[0]?.subtotal || taxRows[0]?.subtotal || 0);
    const taxAmount = this.resolveTaxAmount(
      subtotal,
      taxRows[0]?.tax_amount,
      resolveTaxRate(taxRows[0], resolveTaxRate(orderRows[0], 0))
    );
    // 优先用表头 total_amount（已含税），否则 subtotal+税
    const headerTotal = roundMoney(taxRows[0]?.total_amount || 0);
    const orderTotal = headerTotal > 0 ? headerTotal : roundMoney(subtotal + taxAmount);

    const [arRows] = await connection.execute(
      `SELECT ROUND(COALESCE(SUM(total_amount), 0), 2) AS invoiced
       FROM ar_invoices
       WHERE (
         (source_type = 'sales_order' AND source_id = ?)
         OR (
           source_type = 'sales_outbound'
           AND source_id IN (
             SELECT id FROM sales_outbound
             WHERE deleted_at IS NULL
               AND (order_id = ? OR id IN (
                 SELECT outbound_id FROM sales_outbound_items WHERE source_order_id = ?
               ))
           )
         )
       )
       AND status NOT IN ('cancelled', '已取消', 'void', '作废')`,
      [orderId, orderId, orderId]
    );
    const invoiced = roundMoney(arRows[0]?.invoiced || 0);
    let invoiceStatus = 'not_invoiced';
    if (invoiced > 0.01 && orderTotal > 0 && invoiced + 0.01 < orderTotal) {
      invoiceStatus = 'partial';
    } else if (invoiced + 0.01 >= orderTotal && orderTotal > 0) {
      invoiceStatus = 'invoiced';
    } else if (invoiced > 0.01) {
      invoiceStatus = 'invoiced';
    }
    await connection.execute(
      `UPDATE sales_orders SET invoice_status = ?, updated_at = NOW() WHERE id = ?`,
      [invoiceStatus, orderId]
    );
  }

  /**
   * 从销售出库单按交货量生成应收发票（专业 ERP：invoice what you ship）
   * 幂等键：source_type=sales_outbound + source_id=outboundId
   */
  static async generateARInvoiceFromSalesOutbound(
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
      await this.releaseStaleInactiveSource(
        connection,
        'ar_invoices',
        'sales_outbound',
        outboundId
      );

      // 若仍存在按整单 SO 开的旧票（历史路径），跳过自动按出库开票，避免双重应收
      let orderList = Array.isArray(salesOrders) ? salesOrders.filter((o) => o?.id) : [];
      const itemRows = await SalesOutboundValuationService.getItems(connection, [outboundId]);

      if (!itemRows.length) {
        if (!isExternalConn) await connection.rollback();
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
      if (sourceCustomers.length > 1)
        throw new Error('同一出库单存在不同客户，请按客户分别生成应收');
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
          if (!isExternalConn) await connection.rollback();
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
        if (!isExternalConn) await connection.rollback();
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
          if (!isExternalConn) await connection.rollback();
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
  static async generateARInvoiceFromSalesOrder(salesOrder, userId = null, options = {}) {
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
      const { INACTIVE_INVOICE_STATUSES } = require('../../constants/financeConstants');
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
         LEFT JOIN units u ON u.id = m.unit_id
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
  static async generateARCreditNoteFromSalesReturn(salesReturn, options = {}) {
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

      await this.releaseStaleInactiveSource(
        connection,
        'ar_invoices',
        'sales_return',
        salesReturn.id
      );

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

  // ==================== 采购模块集成 ====================

  /**
   * 生成应付发票
   */
  static async generateAPInvoiceFromPurchaseReceipt(purchaseReceipt, userId = null, options = {}) {
    if (
      Number(purchaseReceipt?.total_amount ?? NaN) === 0 &&
      Number(purchaseReceipt?.total_amount_excluding_tax ?? 0) === 0 &&
      /Replacement receipt/i.test(String(purchaseReceipt?.remarks || ''))
    ) {
      return {
        skipped: true,
        message: '不良品换货入库单金额为0，无需生成应付发票',
      };
    }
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
        if (!isExternalConn) await connection.rollback();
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
        if (!isExternalConn) await connection.rollback();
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

      const sourceCurrency = await this.resolvePurchaseCurrencySafe(
        connection,
        'purchase_orders',
        purchaseReceipt.order_id,
        purchaseReceipt
      );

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
        ...sourceCurrency,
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
  static async generateAPInvoiceFromPurchaseOrder(purchaseOrder, userId = null, options = {}) {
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

      const { INACTIVE_INVOICE_STATUSES } = require('../../constants/financeConstants');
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
        throw new Error(
          `采购订单 ${purchaseOrder.order_no || '该订单'} 没有明细，不能生成应付发票`
        );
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

      const poCurrency = await this.resolvePurchaseCurrencySafe(
        connection,
        'purchase_orders',
        purchaseOrder.id,
        purchaseOrder
      );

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
        ...poCurrency,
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
  static async generateAPCreditNoteFromPurchaseReturn(purchaseReturn, externalConn = null) {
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

      await this.releaseStaleInactiveSource(
        connection,
        'ap_invoices',
        'purchase_return',
        purchaseReturn.id
      );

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
                ) AS unit_price,
                COALESCE(poi.tax_rate, po.tax_rate, 0) AS tax_rate,
                prec.order_id AS source_order_id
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

      const returnOrderId = returnItems[0]?.source_order_id || purchaseReturn.order_id || null;
      const returnCurrency = await this.resolvePurchaseCurrencySafe(
        connection,
        'purchase_orders',
        returnOrderId,
        purchaseReturn
      );
      let returnInputTaxAccountId = null;
      if (Math.abs(amounts.taxAmount) > 0.0001) {
        try {
          const taxIds = await this.resolveAccountIds(['VAT_INPUT_TAX']);
          returnInputTaxAccountId = taxIds.VAT_INPUT_TAX;
        } catch {
          returnInputTaxAccountId = null;
        }
      }

      const invoiceData = {
        invoice_number: invoiceNumber,
        supplier_id: purchaseReturn.supplier_id || null,
        invoice_date: invoiceDateStr,
        due_date: invoiceDateStr,
        total_amount: creditNoteAmount,
        amount_excluding_tax: -amounts.subtotal,
        tax_amount: -amounts.taxAmount,
        tax_rate: amounts.subtotal ? normalizeTaxRate(amounts.taxAmount / amounts.subtotal) : 0,
        ...returnCurrency,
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
          input_tax_account_id: returnInputTaxAccountId,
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

  // ==================== 销售成本分录生成 ====================

  /**
   * 生成销售成本结转分录
   */
  static async generateCostEntryFromSalesOutbound(salesOutbound, _userId = null, options = {}) {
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

      // 优先库存流水成本（含库存重估差额）；无流水时回退出库明细 × 物料成本价（保证手工闭环可测）
      let expectedCostRows;
      try {
        [expectedCostRows] = await connection.execute(
          `SELECT ROUND(COALESCE(SUM(COALESCE(ABS(il.total_value), ABS(il.quantity) * il.unit_cost) - COALESCE(va.value_delta, 0)), 0), 2) AS total_cost,
                  SUM(CASE WHEN COALESCE(ABS(il.total_value), ABS(il.quantity) * il.unit_cost, 0) - COALESCE(va.value_delta, 0) <= 0 THEN 1 ELSE 0 END) AS invalid_cost_lines,
                  COUNT(*) AS ledger_lines
             FROM inventory_ledger il
             LEFT JOIN (
               SELECT ledger_id, SUM(value_delta) AS value_delta
               FROM inventory_valuation_adjustments
               GROUP BY ledger_id
             ) va ON va.ledger_id = il.id
            WHERE il.reference_no = ?
              AND il.transaction_type = 'sales_outbound'
              AND il.quantity < 0`,
          [salesOutbound.outbound_no]
        );
      } catch (err) {
        if (!/inventory_valuation_adjustments/i.test(err?.message || '')) throw err;
        [expectedCostRows] = await connection.execute(
          `SELECT ROUND(COALESCE(SUM(ABS(il.quantity) * il.unit_cost), 0), 2) AS total_cost,
                  SUM(CASE WHEN COALESCE(il.unit_cost, 0) <= 0 THEN 1 ELSE 0 END) AS invalid_cost_lines,
                  COUNT(*) AS ledger_lines
             FROM inventory_ledger il
            WHERE il.reference_no = ?
              AND il.transaction_type = 'sales_outbound'
              AND il.quantity < 0`,
          [salesOutbound.outbound_no]
        );
      }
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
        this.assertMoneyMatches(
          existingEntry.total_debit,
          expectedTotalCost,
          '销售出库成本凭证借方'
        );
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
      const [entries] = await connection.execute(
        'SELECT entry_number FROM gl_entries WHERE id = ?',
        [entryId]
      );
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
  static async generateOutputTaxInvoiceFromSalesOutbound(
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
  static async generateInputTaxInvoiceFromPurchaseReceipt(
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
            sum +
            Math.round(parseFloat(item.qualified_quantity || 0) * resolveUnitPrice(item) * 100),
          0
        ) / 100;
      // 优先使用采购入库单头税率，无显式税率时回退财务设置默认增值税率
      await this.loadConfigurations();
      const defaultVatRate = financeConfig.get('tax.defaultVATRate', 0.13);
      const taxRate =
        purchaseReceipt.tax_rate != null && purchaseReceipt.tax_rate !== ''
          ? normalizeTaxRate(purchaseReceipt.tax_rate, defaultVatRate)
          : normalizeTaxRate(defaultVatRate, 0.13);
      const taxRatePercent = roundMoney(taxRate * 100); // 税务发票表使用百分比制
      const taxAmount = calculateTaxAmount(amountExcludingTax, taxRate);
      const totalAmount = roundMoney(amountExcludingTax + taxAmount);
      if (totalAmount <= 0) {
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

  // ==================== 委外加工分录生成 ====================
  // (外委发料分录在这一版本被精简或与当前无需防重复的核心功能保持一致)

  // ==================== 销售换货差价分录生成 ====================
  /**
   * 根据换货单生成差价财务分录
   * - 差价 = 0：等值换货，不生成凭证
   * - 差价 > 0（换出更贵）：借 应收账款，贷 销售收入
   * - 差价 < 0（退回更贵）：借 销售收入，贷 应收账款
   */
  static async generateExchangeDifferenceEntry(salesExchange) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [[storedExchange]] = await connection.query(
        'SELECT * FROM sales_exchanges WHERE id=? AND deleted_at IS NULL FOR UPDATE',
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
      const [entries] = await connection.execute(
        'SELECT entry_number FROM gl_entries WHERE id = ?',
        [entryId]
      );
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

      let arInvoiceId = null;
      let arInvoiceNumber = null;
      if (differenceAmount !== 0 && typeof arModel?.createInvoice === 'function') {
        const existingArInvoice = await this.findExistingInvoiceBySource(
          connection,
          'ar_invoices',
          'sales_exchange',
          salesExchange.id
        );
        if (existingArInvoice) {
          this.assertMoneyMatches(
            existingArInvoice.total_amount,
            differenceAmount,
            '换货差价应收单'
          );
          arInvoiceId = existingArInvoice.id;
          arInvoiceNumber = existingArInvoice.invoice_number;
        } else {
          await this.releaseStaleInactiveSource(
            connection,
            'ar_invoices',
            'sales_exchange',
            salesExchange.id
          );
          arInvoiceNumber = await this.generateInvoiceNumber(
            differenceAmount > 0 ? 'AR' : 'CN',
            connection
          );
          const paymentTermDays = await this.resolvePartyPaymentTermDays(connection, {
            customerId: salesExchange.customer_id || null,
          });
          const dueDateStr = differenceAmount > 0 ? addDaysToDateString(now, paymentTermDays) : now;
          arInvoiceId = await arModel.createInvoice(
            {
              invoice_number: arInvoiceNumber,
              customer_id: salesExchange.customer_id,
              invoice_date: now,
              due_date: dueDateStr,
              total_amount: differenceAmount,
              amount_excluding_tax: revenueDifference,
              subtotal: revenueDifference,
              tax_amount: taxDifference,
              tax_rate: 0,
              currency_code: 'CNY',
              exchange_rate: 1.0,
              status: '已确认',
              terms:
                differenceAmount > 0
                  ? this.formatPaymentTermsText(paymentTermDays)
                  : '换货退差价冲抵',
              notes: description,
              source_type: 'sales_exchange',
              source_id: salesExchange.id,
              created_by: createdBy,
              skip_gl_entry: true,
              items: [
                {
                  description,
                  quantity: differenceAmount > 0 ? 1 : -1,
                  unit_price: Math.abs(revenueDifference),
                  amount: revenueDifference,
                  tax_rate: 0,
                  tax_amount: taxDifference,
                },
              ],
            },
            connection
          );
        }
        if (arInvoiceId) {
          await DocumentLinkService.tryAutoLink(
            DocType.SALES_EXCHANGE,
            salesExchange.id,
            exchangeNo,
            DocType.AR_INVOICE,
            arInvoiceId,
            arInvoiceNumber,
            createdBy,
            connection
          );
          await DocumentLinkService.tryAutoLink(
            DocType.AR_INVOICE,
            arInvoiceId,
            arInvoiceNumber,
            DocType.FINANCE_VOUCHER,
            entryId,
            entryNumber,
            createdBy,
            connection
          );
        }
      }

      await connection.commit();
      logger.info(
        `Sales exchange difference entry generated: exchangeNo=${exchangeNo}, type=${differenceAmount > 0 ? 'supplement' : 'refund'}, amount=${absDiff}`
      );
      return {
        entryId,
        arInvoiceId,
        arInvoiceNumber,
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
  static async generateOutsourcedIssueEntry(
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
      const [entries] = await connection.execute(
        'SELECT entry_number FROM gl_entries WHERE id = ?',
        [entryId]
      );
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
  static async generateOutsourcedReceiptEntry(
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

      // 批量解析科目ID：加工费未开票阶段优先记入应付暂估 GR_IR（与采购入库暂估口径一致），回退 ACCOUNTS_PAYABLE
      let accountIds;
      let payableAccountId;
      try {
        accountIds = await this.resolveAccountIds([
          'INVENTORY_GOODS',
          'OUTSOURCED_MATERIALS',
          'GR_IR',
        ]);
        payableAccountId = accountIds.GR_IR || accountIds.ACCOUNTS_PAYABLE;
      } catch {
        accountIds = await this.resolveAccountIds([
          'INVENTORY_GOODS',
          'OUTSOURCED_MATERIALS',
          'ACCOUNTS_PAYABLE',
        ]);
        payableAccountId = accountIds.ACCOUNTS_PAYABLE;
      }
      if (!payableAccountId) {
        const fallbackIds = await this.resolveAccountIds(['ACCOUNTS_PAYABLE']);
        payableAccountId = fallbackIds.ACCOUNTS_PAYABLE;
      }
      const inventoryAccountId = accountIds.INVENTORY_GOODS;
      const outsourcedAccountId = accountIds.OUTSOURCED_MATERIALS;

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

      // 贷：应付暂估 / 应付账款（加工费部分，必须携带委外商 supplier_id 以满足供应商辅助核算闭环）
      if (totalProcessingFee > 0) {
        let supplierId = Number(receipt.supplier_id || 0) || null;
        if (!supplierId && (receiptId || receipt.processing_id)) {
          const [supRows] = await connection.execute(
            `SELECT COALESCE(opr.supplier_id, op.supplier_id) AS supplier_id
               FROM outsourced_processing_receipts opr
               LEFT JOIN outsourced_processings op ON op.id = opr.processing_id
              WHERE opr.id = ? OR op.id = ?
              LIMIT 1`,
            [receiptId || 0, receipt.processing_id || 0]
          );
          supplierId = Number(supRows?.[0]?.supplier_id || 0) || null;
        }
        if (!supplierId && receipt.processing_id) {
          const [opRows] = await connection.execute(
            'SELECT supplier_id FROM outsourced_processings WHERE id = ? LIMIT 1',
            [receipt.processing_id]
          );
          supplierId = Number(opRows?.[0]?.supplier_id || 0) || null;
        }
        if (!supplierId) {
          throw new Error(`委外入库单 ${receiptNo} 缺少有效供应商(委外商)，不能生成应付加工费分录`);
        }
        entryItems.push({
          account_id: payableAccountId,
          supplier_id: supplierId,
          debit_amount: 0,
          credit_amount: totalProcessingFee,
          description: `应付委外加工费（暂估） - ${receiptNo}`,
        });
      }

      const entryId = await financeModel.createEntry(entryData, entryItems, connection);
      const [entries] = await connection.execute(
        'SELECT entry_number FROM gl_entries WHERE id = ?',
        [entryId]
      );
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

  /**
   * 从委外加工入库单生成应付发票（闭环：冲销委外加工费 GR/IR 暂估，挂供应商应付账款子账）
   * 借：应付暂估 (GR_IR) / 贷：应付账款 (ACCOUNTS_PAYABLE, supplier_id)
   */
  static async generateAPInvoiceFromOutsourcedReceipt(
    outsourcedReceipt,
    userId = null,
    options = {}
  ) {
    const autoGenerate =
      options.force === true || (await SystemConfigService.get('auto_generate_ap_invoice', false));
    if (!autoGenerate) {
      return {
        skipped: true,
        message: '自动生成应付发票已关闭，请手工生成委外加工应付发票',
      };
    }

    const isExternalConn = !!options.connection;
    const connection = options.connection || (await db.pool.getConnection());
    try {
      if (!isExternalConn) await connection.beginTransaction();

      const receiptId = Number(outsourcedReceipt?.id || outsourcedReceipt?.receipt_id || 0);
      if (!Number.isInteger(receiptId) || receiptId <= 0) {
        throw new Error('无效的委外入库单ID');
      }

      const [receiptRows] = await connection.execute(
        `SELECT opr.id, opr.receipt_no, opr.processing_id, opr.processing_no,
                COALESCE(opr.supplier_id, op.supplier_id) AS supplier_id,
                COALESCE(opr.supplier_name, op.supplier_name) AS supplier_name,
                opr.receipt_date, opr.operator, opr.status
           FROM outsourced_processing_receipts opr
           LEFT JOIN outsourced_processings op ON op.id = opr.processing_id
          WHERE opr.id = ?
          FOR UPDATE`,
        [receiptId]
      );
      const receipt = receiptRows[0];
      if (!receipt || String(receipt.status || '').trim() === 'cancelled') {
        throw new Error('委外入库单不存在或已取消');
      }
      if (!['confirmed', 'completed'].includes(String(receipt.status || '').trim())) {
        throw new Error(`委外入库单 ${receipt.receipt_no} 尚未确认入库，不能生成应付发票`);
      }
      if (!receipt.supplier_id) {
        throw new Error(`委外入库单 ${receipt.receipt_no} 缺少有效供应商(委外商)，不能生成应付发票`);
      }

      await this.requireApprovedInventoryPosting(
        connection,
        'outsourced_processing_receipt',
        receipt.receipt_no,
        receipt.id
      );

      const [receiptItems] = await connection.execute(
        `SELECT opri.id, opri.product_id, opri.product_code, opri.product_name,
                opri.unit, opri.unit_id, opri.actual_quantity, opri.unit_price
           FROM outsourced_processing_receipt_items opri
          WHERE opri.receipt_id = ?`,
        [receipt.id]
      );
      if (!receiptItems.length) {
        throw new Error(`委外入库单 ${receipt.receipt_no} 没有成品明细，不能生成应付发票`);
      }

      const costAllocation = await this.getOutsourcedReceiptCostAllocation(
        connection,
        receipt,
        receiptItems
      );
      const subtotalAmount = roundMoney(costAllocation.processingFee || 0);
      if (!(subtotalAmount > 0)) {
        if (!isExternalConn) await connection.commit();
        return {
          skipped: true,
          amount: 0,
          message: `委外入库单 ${receipt.receipt_no} 加工费为0，无需生成应付发票`,
        };
      }

      const existingInvoice = await this.findExistingInvoiceBySource(
        connection,
        'ap_invoices',
        DocType.OUTSOURCED_RECEIPT,
        receipt.id
      );
      if (existingInvoice) {
        this.assertMoneyMatches(existingInvoice.total_amount, subtotalAmount, '委外应付发票');
        await DocumentLinkService.tryAutoLink(
          DocType.OUTSOURCED_RECEIPT,
          receipt.id,
          receipt.receipt_no,
          DocType.AP_INVOICE,
          existingInvoice.id,
          existingInvoice.invoice_number,
          userId || null,
          connection
        );
        await connection
          .execute(
            "UPDATE outsourced_processing_receipts SET invoice_status = 'invoiced', updated_at = NOW() WHERE id = ?",
            [receipt.id]
          )
          .catch(() => {});
        if (!isExternalConn) await connection.commit();
        return {
          skipped: true,
          invoiceId: existingInvoice.id,
          invoiceNumber: existingInvoice.invoice_number,
          amount: existingInvoice.total_amount,
          message: '委外应付发票已存在',
        };
      }

      await this.releaseStaleInactiveSource(
        connection,
        'ap_invoices',
        DocType.OUTSOURCED_RECEIPT,
        receipt.id
      );

      const accountIds = await this.resolveAccountIds(['ACCOUNTS_PAYABLE', 'GR_IR']);
      await this.loadConfigurations();
      const invoiceNumber = await this.generateInvoiceNumber('AP', connection);
      const invoiceDateStr = toLocalDateString(
        options.invoiceDate || receipt.receipt_date || currentDateString()
      );
      const currentPeriod = await this.getCurrentPeriod(connection, invoiceDateStr);
      const createdBy = await resolveActorUserId(
        connection,
        userId,
        receipt.operator,
        financeConfig.get('system.defaultCreator', null)
      );
      const paymentTermDays = await this.resolvePartyPaymentTermDays(connection, {
        supplierId: receipt.supplier_id,
      });
      const dueDateStr = addDaysToDateString(invoiceDateStr, paymentTermDays);

      const invoiceItems = receiptItems
        .map((item) => {
          const qty = parseFloat(item.actual_quantity) || 0;
          const unitPrice = parseFloat(item.unit_price) || 0;
          const amount = roundMoney(qty * unitPrice);
          return {
            material_id: item.product_id || null,
            material_name: item.product_name || item.product_code || '委外加工成品',
            description: `委外加工费 - ${item.product_name || item.product_code || receipt.receipt_no}`,
            quantity: qty,
            unit_name: item.unit || null,
            price: unitPrice,
            unit_price: unitPrice,
            amount,
          };
        })
        .filter((item) => item.amount > 0);

      const outsourcedMeta = await this.resolveOutsourcedMetaSafe(
        connection,
        receipt.processing_id,
        receipt,
        options
      );
      const outsourcedTaxRate = outsourcedMeta.taxRate;
      const outsourcedTaxAmount = this.resolveTaxAmount(
        subtotalAmount,
        options.taxAmount,
        outsourcedTaxRate
      );
      const outsourcedTotalAmount = roundMoney(subtotalAmount + outsourcedTaxAmount);
      let outsourcedInputTaxAccountId = null;
      if (outsourcedTaxAmount > 0.0001) {
        try {
          const taxIds = await this.resolveAccountIds(['VAT_INPUT_TAX']);
          outsourcedInputTaxAccountId = taxIds.VAT_INPUT_TAX;
        } catch {
          outsourcedInputTaxAccountId = null;
        }
      }

      const invoiceData = {
        invoice_number: invoiceNumber,
        supplier_id: receipt.supplier_id,
        invoice_date: invoiceDateStr,
        due_date: dueDateStr,
        total_amount: outsourcedTotalAmount,
        amount_excluding_tax: subtotalAmount,
        subtotal: subtotalAmount,
        tax_amount: outsourcedTaxAmount,
        tax_rate: outsourcedTaxRate,
        currency_code: outsourcedMeta.currency_code,
        exchange_rate: outsourcedMeta.exchange_rate,
        status: '已确认',
        terms: this.formatPaymentTermsText(paymentTermDays),
        notes: `由委外入库单 ${receipt.receipt_no} 生成委外加工费应付发票`,
        source_type: DocType.OUTSOURCED_RECEIPT,
        source_id: receipt.id,
        supplier_name: receipt.supplier_name || null,
        created_by: createdBy,
        skip_gl_entry: options.skipGlEntry === true,
        gl_entry: {
          period_id: currentPeriod?.id ?? null,
          payable_account_id: accountIds.ACCOUNTS_PAYABLE,
          purchase_cost_account_id: accountIds.GR_IR,
          input_tax_account_id: outsourcedInputTaxAccountId,
          created_by: createdBy,
        },
        items:
          invoiceItems.length > 0
            ? invoiceItems
            : [
                {
                  material_id: null,
                  material_name: `委外加工费(${receipt.receipt_no})`,
                  description: `委外加工费 - ${receipt.receipt_no}`,
                  quantity: 1,
                  unit_name: '批',
                  price: subtotalAmount,
                  unit_price: subtotalAmount,
                  amount: subtotalAmount,
                },
              ],
      };

      const invoiceId = await apModel.createInvoice(invoiceData, connection);
      await DocumentLinkService.tryAutoLink(
        DocType.OUTSOURCED_RECEIPT,
        receipt.id,
        receipt.receipt_no,
        DocType.AP_INVOICE,
        invoiceId,
        invoiceNumber,
        createdBy,
        connection
      );
      await connection
        .execute(
          "UPDATE outsourced_processing_receipts SET invoice_status = 'invoiced', updated_at = NOW() WHERE id = ?",
          [receipt.id]
        )
        .catch(() => {});

      if (!isExternalConn) await connection.commit();
      return {
        invoiceId,
        invoiceNumber,
        amount: outsourcedTotalAmount,
        currencyCode: outsourcedMeta.currency_code,
        exchangeRate: outsourcedMeta.exchange_rate,
      };
    } catch (error) {
      if (!isExternalConn) await connection.rollback();
      throw error;
    } finally {
      if (!isExternalConn) connection.release();
    }
  }

  static async resolvePurchaseCurrencySafe(connection, tableName, orderId, fallbackDoc = null) {
    if (fallbackDoc?.currency_code && String(fallbackDoc.currency_code).trim()) {
      return resolveVoucherCurrency(fallbackDoc);
    }
    if (connection && Number.isInteger(Number(orderId)) && Number(orderId) > 0) {
      try {
        const [rows] = await connection.execute(
          `SELECT currency_code, exchange_rate FROM ${tableName} WHERE id = ? LIMIT 1`,
          [Number(orderId)]
        );
        if (Array.isArray(rows) && rows[0]?.currency_code) {
          return resolveVoucherCurrency(rows[0]);
        }
      } catch {
        // 兼容未迁移或精简测试表
      }
    }
    return { currency_code: 'CNY', exchange_rate: 1.0 };
  }

  static async resolveOutsourcedMetaSafe(connection, processingId, receipt = {}, options = {}) {
    let rawTaxRate = options.taxRate ?? receipt.tax_rate ?? null;
    let currencyObj =
      receipt?.currency_code && String(receipt.currency_code).trim()
        ? resolveVoucherCurrency(receipt)
        : null;

    if (connection && Number.isInteger(Number(processingId)) && Number(processingId) > 0) {
      try {
        const [rows] = await connection.execute(
          'SELECT currency_code, exchange_rate, tax_rate FROM outsourced_processings WHERE id = ? LIMIT 1',
          [Number(processingId)]
        );
        const row = Array.isArray(rows) ? rows[0] : null;
        if (row) {
          if (!currencyObj && row.currency_code) {
            currencyObj = resolveVoucherCurrency(row);
          }
          if (rawTaxRate == null && row.tax_rate != null) {
            rawTaxRate = row.tax_rate;
          }
        }
      } catch {
        // 兼容未迁移或精简测试表
      }
    }

    return {
      ...(currencyObj || { currency_code: 'CNY', exchange_rate: 1.0 }),
      taxRate: rawTaxRate != null ? normalizeTaxRate(rawTaxRate, 0) : 0,
    };
  }
}

module.exports = FinanceIntegrationService;
