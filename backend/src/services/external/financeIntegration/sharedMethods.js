const db = require('../../../config/db');
const { financeConfig } = require('../../../config/financeConfig');
const InventoryPostingService = require('../../InventoryPostingService');
const { logger } = require('../../../utils/logger');
const { taxRelatedDocumentTypeMatchList } = require('../../../constants/financeConstants');
const {
  normalizeTaxRate,
  roundMoney,
  taxAmount: calculateTaxAmount,
} = require('../../../utils/money');
const {
  resolveTaxRate,
  sqlUnitPriceExpr,
  sqlTaxRateExpr,
} = require('../../../utils/unitPriceFields');
const { currentDateString, toLocalDateString } = require('../../../utils/dateUtils');

async function requireApprovedInventoryPosting(connection, sourceType, sourceNo, sourceId = null) {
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
    const receipt = await require('../../business/PurchaseReceiptPostingSourceService').resolve(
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

function formatMaterialLabel(item) {
  const code = item.material_code || item.product_code || '';
  const name = item.material_name || item.product_name || '';
  const specs = item.specs || item.specification || '';
  const label = [code, name, specs].filter(Boolean).join(' ');
  return label || '未命名物料';
}

function resolveTaxAmount(baseAmount, explicitTaxAmount, taxRate) {
  if (explicitTaxAmount !== null && explicitTaxAmount !== undefined && explicitTaxAmount !== '') {
    return roundMoney(explicitTaxAmount);
  }
  return calculateTaxAmount(baseAmount, normalizeTaxRate(taxRate, 0));
}

/**
 * 解析付款/收款账期（天）
 * 优先级：显式覆盖 > 往来单位 payment_term_days > 订单 payment_terms 文本 > 系统默认
 */
function parsePaymentTermDays(raw, fallback = 30) {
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

async function resolvePartyPaymentTermDays(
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

function formatPaymentTermsText(days) {
  const n = this.parsePaymentTermDays(days, 30);
  if (n === 0) return '货到付款';
  return `${n}天付款`;
}

function assertMoneyMatches(actual, expected, label) {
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
async function resolveAccountIds(keys) {
  const { accountingConfig } = require('../../../config/accountingConfig');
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
  const [rows] = await db.pool.execute(
    `SELECT id, account_code, is_active FROM gl_accounts WHERE account_code IN (${placeholders}) ORDER BY is_active DESC, id ASC`,
    uniqueCodes
  );

  // 3. 构建编码→ID映射（优先选用激活科目）
  const codeToId = {};
  for (const row of rows) {
    if (row.is_active || !codeToId[row.account_code]) {
      codeToId[row.account_code] = row.id;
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
async function validateRequiredConfigs(keys) {
  await this.resolveAccountIds(keys);
}

/**
 * 获取会计科目ID（单个查询，保留兼容性）
 */
async function getAccountIdByKey(key) {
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
async function getCurrentPeriod(connection, date = null) {
  const targetDate = date ? toLocalDateString(date) : currentDateString();
  const [periods] = await connection.execute(
    'SELECT id FROM gl_periods WHERE is_closed = 0 AND start_date <= ? AND end_date >= ?',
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
async function loadConfigurations() {
  await financeConfig.loadFromDatabase(db);
}

/**
 * 生成业务单据编号
 */
async function generateInvoiceNumber(prefix, connection) {
  const CodeGeneratorService = require('../../business/CodeGeneratorService');
  const businessType = prefix === 'AR' ? 'ar_invoice' : 'ap_invoice';
  return await CodeGeneratorService.nextCode(businessType, connection);
}

/**
 * 税务发票编号（编码规则 tax_invoice，禁止业务侧硬编码「待补录-」）
 * 真票号可在认证后通过 updateTaxInvoiceNumber 回写
 */
async function generateTaxInvoiceNumber(connection) {
  const CodeGeneratorService = require('../../business/CodeGeneratorService');
  return await CodeGeneratorService.nextCode('tax_invoice', connection);
}

/**
 * 来源单据幂等查询：
 * - 仅「有效」发票阻止重生（已取消/作废不算）
 * - 配合 UNIQUE(source_type,source_id)：取消时应释放 source（见 releaseSourceOnCancel）
 * @param {object} [options]
 * @param {boolean} [options.includeInactive=false] 为 true 时含作废（仅诊断用）
 */
async function findExistingInvoiceBySource(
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

  const { INACTIVE_INVOICE_STATUSES } = require('../../../constants/financeConstants');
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

  const params = includeInactive ? [sourceType, sourceId] : [sourceType, sourceId, ...inactiveList];

  const [rows] = await connection.execute(sql, params);
  return rows[0] || null;
}

/**
 * 发票取消/作废后释放来源唯一键，允许同业务单据重新生成
 */
async function releaseInvoiceSourceOnCancel(connection, tableName, invoiceId) {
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
async function releaseStaleInactiveSource(connection, tableName, sourceType, sourceId) {
  if (!sourceId || !tableName) return 0;
  const stale = await this.findExistingInvoiceBySource(
    connection,
    tableName,
    sourceType,
    sourceId,
    { includeInactive: true }
  );
  if (!stale) return 0;

  const { INACTIVE_INVOICE_STATUSES } = require('../../../constants/financeConstants');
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

async function findExistingTaxInvoice(connection, relatedDocumentType, relatedDocumentId) {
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
async function lockSourceDocument(connection, tableName, sourceId) {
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

async function findExistingActiveGlEntry(connection, documentType, documentNumber) {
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

async function getMaterialCostById(connection, materialIds) {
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
async function getOutsourcedIssueCost(connection, processingNo) {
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
async function getOutsourcedReceiptCostAllocation(connection, receipt, items) {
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
async function refreshSalesOrderInvoiceStatus(connection, orderId) {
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

module.exports = {
  requireApprovedInventoryPosting,
  formatMaterialLabel,
  resolveTaxAmount,
  parsePaymentTermDays,
  resolvePartyPaymentTermDays,
  formatPaymentTermsText,
  assertMoneyMatches,
  resolveAccountIds,
  validateRequiredConfigs,
  getAccountIdByKey,
  getCurrentPeriod,
  loadConfigurations,
  generateInvoiceNumber,
  generateTaxInvoiceNumber,
  findExistingInvoiceBySource,
  releaseInvoiceSourceOnCancel,
  releaseStaleInactiveSource,
  findExistingTaxInvoice,
  lockSourceDocument,
  findExistingActiveGlEntry,
  getMaterialCostById,
  getOutsourcedIssueCost,
  getOutsourcedReceiptCostAllocation,
  refreshSalesOrderInvoiceStatus,
};
