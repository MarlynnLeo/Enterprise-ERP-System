const { logger } = require('../../utils/logger');
const { invoiceVoucherJoinSql } = require('../../services/finance/postingContext');
const db = require('../../config/db');
const { DOCUMENT_TYPE_MAPPING, INVOICE_STATUS } = require('../../constants/financeConstants');
const { parsePagination } = require('../../utils/safePagination');
const { toCents, fromCents } = require('../../utils/finance/settlementMath');
const { applyNormalizedInvoiceAmounts } = require('../../utils/finance/invoiceAmounts');
const { toInvoiceApi } = require('../../utils/finance/invoiceFieldMap');
const {
  resolveVoucherCurrency,
  resolveInvoiceUpdateCurrency,
  assertInvoiceCurrencyUnchanged,
} = require('../../services/finance/invoiceVoucherLines');

const {
  assertInvoiceItemsMatchTotal,
  normalizeInvoiceAmountPolicy,
  resolveInvoiceApprover,
  assertManualStatusTransition,
  createInvoiceConfirmationEntry,
} = require('./shared');

const methods = {
  /**
   * 创建应付账款发票
   */
  createInvoice: async (invoiceData, connection = null) => {
    // 使用事务确保数据一致性
    const conn = connection || (await db.pool.getConnection());
    try {
      if (!connection) {
        await conn.beginTransaction();
      }

      // 服务端权威重算未税/税额/价税合计
      Object.assign(invoiceData, resolveVoucherCurrency(invoiceData));
      applyNormalizedInvoiceAmounts(invoiceData);

      // 计算余额 - 确保使用正确的字段名
      const amountPolicy = normalizeInvoiceAmountPolicy(invoiceData);
      const balanceAmount = amountPolicy.totalAmount;
      invoiceData.total_amount = amountPolicy.totalAmount;
      assertInvoiceItemsMatchTotal(invoiceData.items, invoiceData.total_amount, invoiceData);

      // created_by 必须写入用于审计追溯
      const ownerId =
        invoiceData.created_by !== null &&
        invoiceData.created_by !== undefined &&
        invoiceData.created_by !== ''
          ? invoiceData.created_by
          : invoiceData.gl_entry?.created_by !== null &&
              invoiceData.gl_entry?.created_by !== undefined
            ? invoiceData.gl_entry.created_by
            : null;

      // 插入应付账款发票（含未税/税额/税率，供价税分离与账龄分析）
      const [result] = await conn.execute(
        `INSERT INTO ap_invoices
        (invoice_number, supplier_id, invoice_date, due_date,
         total_amount, amount_excluding_tax, tax_amount, tax_rate,
         paid_amount, balance_amount,
         currency_code, exchange_rate, status, terms, notes,
         supplier_invoice_number, source_type, source_id,
         created_by, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          invoiceData.invoice_number,
          invoiceData.supplier_id,
          invoiceData.invoice_date,
          invoiceData.due_date,
          amountPolicy.totalAmount,
          invoiceData.amount_excluding_tax ?? invoiceData.subtotal ?? null,
          invoiceData.tax_amount ?? null,
          invoiceData.tax_rate ?? null,
          0, // 初始已付金额为0
          balanceAmount,

          invoiceData.currency_code,
          invoiceData.exchange_rate,
          invoiceData.status || '草稿',
          invoiceData.terms ?? null,
          invoiceData.notes ?? null,
          invoiceData.supplier_invoice_number ?? null,
          invoiceData.source_type ?? null,
          invoiceData.source_id ?? null,
          ownerId,
          ownerId,
        ]
      );

      const invoiceId = result.insertId;

      // 批量插入发票明细项（1次SQL替代N次）
      if (invoiceData.items && Array.isArray(invoiceData.items) && invoiceData.items.length > 0) {
        const itemValues = invoiceData.items.map((item) => [
          invoiceId,
          item.material_id ?? null,
          item.description ?? null,
          item.quantity ?? null,
          item.unit_price ?? null,
          item.amount ?? null,
        ]);
        await conn.query(
          `INSERT INTO ap_invoice_items
           (invoice_id, material_id, description, quantity, unit_price, amount)
           VALUES ?`,
          [itemValues]
        );
      }

      // 已确认发票默认同步生成总账凭证；合并生成路径可 skip_gl_entry，由上层写一张合并凭证。
      if (invoiceData.status === INVOICE_STATUS.CONFIRMED) {
        if (!amountPolicy.isCreditNote && toCents(invoiceData.total_amount) <= 0) {
          throw new Error('发票金额必须大于0才能确认');
        }
        // 强制三单匹配时：来源为收货的 AP 须先有 confirmed 匹配单
        if (invoiceData.source_type === 'purchase_receipt' && invoiceData.source_id) {
          try {
            const ThreeWayMatchService = require('../../services/finance/ThreeWayMatchService');
            if (await ThreeWayMatchService.isMatchRequired()) {
              const ok = await ThreeWayMatchService.hasConfirmedMatchForReceipt(
                invoiceData.source_id
              );
              if (!ok) {
                throw new Error('已开启三单匹配强制：请先完成并确认 PO-收货-发票匹配，再确认应付');
              }
            }
          } catch (e) {
            if (e.message && e.message.includes('三单匹配')) throw e;
            // 表未建时忽略强制
          }
        }
        if (!invoiceData.skip_gl_entry) {
          await createInvoiceConfirmationEntry(
            conn,
            { ...invoiceData, id: invoiceId },
            invoiceData.created_by
          );
        }
      }

      if (!connection) {
        await conn.commit();
      }

      return invoiceId;
    } catch (error) {
      if (!connection) {
        await conn.rollback();
      }
      logger.error('创建应付账款发票失败:', {
        error: error.message,
        invoiceNumber: invoiceData.invoice_number,
        supplierId: invoiceData.supplier_id,
        totalAmount: invoiceData.total_amount,
        stack: error.stack,
      });
      throw error;
    } finally {
      if (!connection && conn) {
        conn.release();
      }
    }
  },

  /**
   * 按ID获取应付账款发票
   */
  getInvoiceById: async (id) => {
    // 查询发票主数据
    const [invoices] = await db.pool.execute(
      `SELECT a.id, a.invoice_number, a.supplier_invoice_number, a.supplier_id, a.invoice_date, a.due_date, a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate, a.paid_amount, a.balance_amount, a.currency_code, a.exchange_rate, a.status, a.terms, a.notes, a.created_at, a.updated_at, a.source_type, a.source_id, a.created_by, a.updated_by, a.approved_by, a.approved_at,
              DATE_FORMAT(a.invoice_date, '%Y-%m-%d') as invoice_date,
              DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_date,
              DATE_FORMAT(a.created_at, '%Y-%m-%d') as created_at,
              s.name as supplier_name,
              COALESCE(NULLIF(TRIM(approver.real_name), ''), approver.username) as approved_by_name,
              gle.id AS voucher_id,
              gle.voucher_word AS voucher_word,
              gle.voucher_number AS voucher_number,
              gle.entry_number AS voucher_entry_number
       FROM ap_invoices a
       LEFT JOIN suppliers s ON a.supplier_id = s.id
       LEFT JOIN users approver ON approver.id = a.approved_by
       ${invoiceVoucherJoinSql('ap')}
       WHERE a.id = ?`,
      [id]
    );

    if (invoices.length === 0) {
      return null;
    }

    const invoice = invoices[0];

    // 查询发票明细项（库列 snake；出参由 toInvoiceApi 统一 camel）
    const [items] = await db.pool.execute(
      `SELECT i.id, i.material_id, i.description, i.quantity, i.unit_price, i.amount,
              m.code AS material_code, m.name AS material_name, m.specs AS specification
       FROM ap_invoice_items i
       LEFT JOIN materials m ON i.material_id = m.id
       WHERE i.invoice_id = ?
       ORDER BY i.id ASC`,
      [id]
    );

    invoice.items = items;
    return toInvoiceApi(invoice, 'ap');
  },

  /**
   * 获取应付账款发票列表
   */
  getInvoices: async (filters = {}, page = 1, pageSize = 20) => {
    // 确保page和pageSize是数字
    const pagination = parsePagination(page, pageSize, {
      defaultPageSize: 20,
      maxPageSize: 100,
    });
    const numPage = pagination.page;
    const numPageSize = pagination.pageSize;

    // 优化：移除不必要的表存在性检查，直接使用JOIN查询
    // 如果suppliers表不存在，JOIN查询会自动处理

    const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };

    // 构建WHERE子句和参数
    let whereClause = 'WHERE 1=1';
    const params = [];

    // 添加过滤条件
    if (filters.payable_only) {
      whereClause += ' AND a.status IN (?, ?, ?) AND a.balance_amount > 0';
      params.push(INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.PARTIAL_PAID, INVOICE_STATUS.OVERDUE);
    }
    if (filters.keyword) {
      whereClause +=
        ' AND (a.invoice_number LIKE ? OR s.name LIKE ? OR a.supplier_invoice_number LIKE ?)';
      const keyword = `%${filters.keyword}%`;
      params.push(keyword, keyword, keyword);
    }
    if (filters.invoice_number) {
      whereClause += ' AND a.invoice_number LIKE ?';
      params.push(`%${filters.invoice_number}%`);
    }

    if (filters.supplier_id) {
      whereClause += ' AND a.supplier_id = ?';
      params.push(filters.supplier_id);
    }

    if (filters.supplier_invoice_number) {
      whereClause += ' AND a.supplier_invoice_number LIKE ?';
      params.push(`%${filters.supplier_invoice_number}%`);
    }

    // 供应商名称过滤条件
    if (filters.supplier_name) {
      whereClause += ' AND s.name LIKE ?';
      params.push(`%${filters.supplier_name}%`);
    }

    if (filters.start_date && filters.end_date) {
      whereClause += ' AND a.invoice_date BETWEEN ? AND ?';
      params.push(filters.start_date, filters.end_date);
    } else if (filters.start_date) {
      whereClause += ' AND a.invoice_date >= ?';
      params.push(filters.start_date);
    } else if (filters.end_date) {
      whereClause += ' AND a.invoice_date <= ?';
      params.push(filters.end_date);
    }

    if (filters.status) {
      whereClause += ' AND a.status = ?';
      params.push(filters.status);
    }
    if (scopeClause.where) {
      whereClause += scopeClause.where;
      params.push(...(scopeClause.params || []));
    }

    // 查询总记录数 - 使用统一的JOIN查询
    const countQuery = `
        SELECT COUNT(*) as total
        FROM ap_invoices a
        LEFT JOIN suppliers s ON a.supplier_id = s.id
        ${scopeClause.join || ''}
        ${whereClause}`;

    const [countResult] = await db.pool.execute(countQuery, params);
    const total = countResult[0].total;

    // 如果没有记录，直接返回空结果
    if (total === 0) {
      return {
        data: [],
        total: 0,
        page: numPage,
        pageSize: numPageSize,
      };
    }

    // 分页参数处理
    const offset = pagination.offset;

    // 列表 SQL 只选 snake 列；出参统一 toInvoiceApi（禁止 SQL 里 AS camel 双轨）
    // 附带关联采购订单，供发票号跳转
    const dataQuery = `
        SELECT a.id, a.invoice_number, a.supplier_invoice_number, a.supplier_id,
              s.name AS supplier_name,
              DATE_FORMAT(a.invoice_date, '%Y-%m-%d') AS invoice_date,
              DATE_FORMAT(a.due_date, '%Y-%m-%d') AS due_date,
              a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate,
              a.paid_amount, a.balance_amount, a.terms, a.source_type, a.source_id,
              a.status, a.currency_code, a.exchange_rate, a.approved_by, a.approved_at, a.created_by, a.updated_by,
              COALESCE(NULLIF(TRIM(approver.real_name), ''), approver.username) AS approved_by_name,
              DATE_FORMAT(a.created_at, '%Y-%m-%d') AS created_at,
              COALESCE(po_direct.id, pr.order_id, po_from_receipt.id) AS related_order_id,
              COALESCE(po_direct.order_no, pr.order_no, po_from_receipt.order_no) AS related_order_no,
              gle.id AS voucher_id,
              gle.voucher_word AS voucher_word,
              gle.voucher_number AS voucher_number,
              gle.entry_number AS voucher_entry_number
        FROM ap_invoices a
        LEFT JOIN suppliers s ON a.supplier_id = s.id
        LEFT JOIN users approver ON approver.id = a.approved_by
       ${invoiceVoucherJoinSql('ap')}
        LEFT JOIN purchase_orders po_direct
          ON a.source_type = 'purchase_order' AND a.source_id = po_direct.id AND po_direct.deleted_at IS NULL
        LEFT JOIN purchase_receipts pr
          ON a.source_type = 'purchase_receipt' AND a.source_id = pr.id AND pr.deleted_at IS NULL
        LEFT JOIN purchase_orders po_from_receipt
          ON pr.order_id = po_from_receipt.id AND po_from_receipt.deleted_at IS NULL
        ${scopeClause.join || ''}
        ${whereClause}
        ORDER BY a.invoice_date DESC, a.id DESC
        LIMIT ${numPageSize} OFFSET ${offset}`;

    const [rows] = await db.pool.query(dataQuery, params);

    return {
      data: (rows || []).map((row) => toInvoiceApi(row, 'ap')),
      total,
      page: numPage,
      pageSize: numPageSize,
    };
  },

  /**
   * 更新应付账款发票状态
   */
  updateInvoiceStatus: async (id, status, options = {}) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [invoices] = await connection.execute(
        `SELECT a.id, a.invoice_number, a.supplier_invoice_number, a.supplier_id, a.invoice_date, a.due_date, a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate, a.paid_amount, a.balance_amount, a.currency_code, a.exchange_rate, a.status, a.terms, a.notes, a.created_at, a.updated_at, a.source_type, a.source_id, a.created_by, a.updated_by, a.approved_by, a.approved_at, s.name as supplier_name
         FROM ap_invoices a
         LEFT JOIN suppliers s ON a.supplier_id = s.id
         WHERE a.id = ?
         FOR UPDATE`,
        [id]
      );

      if (invoices.length === 0) {
        await connection.rollback();
        return false;
      }

      const invoice = invoices[0];
      const approverId =
        invoice.status !== status
          ? await resolveInvoiceApprover(connection, invoice, options)
          : null;
      assertManualStatusTransition(invoice.status, status, invoice);

      if (invoice.status !== status && status === INVOICE_STATUS.CONFIRMED) {
        const amountPolicy = normalizeInvoiceAmountPolicy(invoice);
        if (!amountPolicy.isCreditNote && toCents(invoice.total_amount) <= 0) {
          throw new Error('发票金额必须大于0才能确认');
        }
        if (invoice.source_type === 'purchase_receipt' && invoice.source_id) {
          try {
            const ThreeWayMatchService = require('../../services/finance/ThreeWayMatchService');
            if (await ThreeWayMatchService.isMatchRequired()) {
              const ok = await ThreeWayMatchService.hasConfirmedMatchForReceipt(invoice.source_id);
              if (!ok) {
                throw new Error('已开启三单匹配强制：请先完成并确认 PO-收货-发票匹配，再确认应付');
              }
            }
          } catch (e) {
            if (e.message && e.message.includes('三单匹配')) throw e;
          }
        }
        await createInvoiceConfirmationEntry(connection, invoice, approverId);
      }

      // 已确认/逾期→取消：冲销关联确认凭证（未付款已在 assertManualStatusTransition 校验）
      if (
        invoice.status !== status &&
        status === INVOICE_STATUS.CANCELLED &&
        [INVOICE_STATUS.CONFIRMED, INVOICE_STATUS.OVERDUE].includes(invoice.status)
      ) {
        const VoucherReversalService = require('../../services/finance/VoucherReversalService');
        const { resolveActorUserId } = require('../../utils/userUtils');
        const voidedBy = await resolveActorUserId(
          connection,
          options.updated_by,
          options.created_by,
          invoice.created_by
        );
        try {
          await VoucherReversalService.reverseBusinessVouchers(connection, {
            sourceType: 'ap_invoice',
            sourceId: invoice.id,
            documentNumber: invoice.invoice_number,
            documentType: DOCUMENT_TYPE_MAPPING.PURCHASE_INVOICE,
            voidedBy,
            reason: `应付发票作废 ${invoice.invoice_number}`,
          });
        } catch (revErr) {
          // 历史数据可能无 GL 凭证；其余冲销失败必须阻断作废，避免账实不一致
          if (revErr.code !== 'VOUCHER_NOT_FOUND') {
            throw revErr;
          }
          logger.warn(`[AP] 作废时未找到可冲销凭证: ${revErr.message}`);
        }
      }

      if (invoice.status !== status) {
        await connection.execute(
          `UPDATE ap_invoices
              SET status = ?, updated_by = ?,
                  approved_by = CASE WHEN ? = ? THEN ? ELSE approved_by END,
                  approved_at = CASE WHEN ? = ? THEN NOW() ELSE approved_at END,
                  updated_at = NOW()
            WHERE id = ?`,
          [
            status,
            approverId,
            status,
            INVOICE_STATUS.CONFIRMED,
            approverId,
            status,
            INVOICE_STATUS.CONFIRMED,
            id,
          ]
        );
      }

      if (
        status === INVOICE_STATUS.CANCELLED ||
        status === 'cancelled' ||
        status === 'void' ||
        status === '作废'
      ) {
        const FinanceIntegrationService = require('../../services/external/FinanceIntegrationService');
        await FinanceIntegrationService.releaseInvoiceSourceOnCancel(connection, 'ap_invoices', id);
      }

      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      logger.error('更新应付账款发票状态失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 更新应付账款发票
   */
  updateInvoice: async (invoiceData) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [currentInvoice] = await connection.execute(
        `SELECT id, status, invoice_number, supplier_id, invoice_date, due_date,
                total_amount, amount_excluding_tax, tax_amount, tax_rate,
                paid_amount, balance_amount, currency_code, exchange_rate, terms, notes
         FROM ap_invoices
         WHERE id = ?
         FOR UPDATE`,
        [invoiceData.id]
      );
      if (currentInvoice.length === 0) {
        throw new Error('发票不存在');
      }

      const current = currentInvoice[0];
      if (current.status !== INVOICE_STATUS.DRAFT) {
        assertInvoiceCurrencyUnchanged(invoiceData, current);
        const hasFinancialChange =
          (invoiceData.total_amount !== undefined &&
            Math.abs(
              parseFloat(invoiceData.total_amount || 0) - parseFloat(current.total_amount || 0)
            ) > 0.01) ||
          (invoiceData.invoice_number && invoiceData.invoice_number !== current.invoice_number) ||
          (invoiceData.supplier_id &&
            Number(invoiceData.supplier_id) !== Number(current.supplier_id)) ||
          (invoiceData.invoice_date &&
            String(invoiceData.invoice_date) !== String(current.invoice_date)) ||
          (invoiceData.due_date && String(invoiceData.due_date) !== String(current.due_date)) ||
          (Array.isArray(invoiceData.items) && invoiceData.items.length > 0);

        if (hasFinancialChange) {
          throw new Error(
            `当前状态 "${current.status}" 已进入财务闭环，只能修改备注/供应商发票号；金额或明细调整请走红字或调整流程`
          );
        }

        await connection.execute(
          `UPDATE ap_invoices
           SET supplier_invoice_number = COALESCE(?, supplier_invoice_number),
               notes = ?,
               updated_by = COALESCE(?, updated_by),
               updated_at = NOW()
           WHERE id = ?`,
          [
            invoiceData.supplier_invoice_number || null,
            invoiceData.notes ?? null,
            invoiceData.updated_by ?? null,
            invoiceData.id,
          ]
        );

        await connection.commit();
        return true;
      }

      Object.assign(invoiceData, resolveInvoiceUpdateCurrency(invoiceData, current));
      if (invoiceData.items?.length) invoiceData.tax_amount = undefined;
      applyNormalizedInvoiceAmounts(invoiceData);
      const amountPolicy = normalizeInvoiceAmountPolicy(invoiceData);
      invoiceData.total_amount = amountPolicy.totalAmount;
      assertInvoiceItemsMatchTotal(invoiceData.items, invoiceData.total_amount, invoiceData);

      // 更新发票主数据（含未税/税额/税率，与 create 对称）
      await connection.execute(
        `UPDATE ap_invoices
         SET invoice_number = ?, supplier_invoice_number = ?, supplier_id = ?, invoice_date = ?,
             due_date = ?, total_amount = ?, amount_excluding_tax = ?, tax_amount = ?, tax_rate = ?,
             balance_amount = ?, currency_code = ?, exchange_rate = ?, terms = ?, notes = ?,
             updated_by = COALESCE(?, updated_by), updated_at = NOW()
         WHERE id = ?`,
        [
          invoiceData.invoice_number,
          invoiceData.supplier_invoice_number || null,
          invoiceData.supplier_id,
          invoiceData.invoice_date,
          invoiceData.due_date,
          invoiceData.total_amount,
          invoiceData.amount_excluding_tax ?? invoiceData.subtotal ?? null,
          invoiceData.tax_amount ?? null,
          invoiceData.tax_rate ?? null,
          fromCents(toCents(invoiceData.total_amount) - toCents(current.paid_amount)),
          invoiceData.currency_code,
          invoiceData.exchange_rate,
          invoiceData.terms ?? null,
          invoiceData.notes || null,
          invoiceData.updated_by ?? null,
          invoiceData.id,
        ]
      );

      // 草稿发票允许按当前提交重建明细
      if (invoiceData.items && Array.isArray(invoiceData.items)) {
        // 删除旧的明细项
        await connection.execute('DELETE FROM ap_invoice_items WHERE invoice_id = ?', [
          invoiceData.id,
        ]);

        if (invoiceData.items.length > 0) {
          // 批量插入新明细项（1次SQL替代N次）
          const itemValues = invoiceData.items.map((item) => [
            invoiceData.id,
            item.material_id,
            item.description || '',
            item.quantity,
            item.unit_price,
            item.amount,
          ]);
          await connection.query(
            `INSERT INTO ap_invoice_items
             (invoice_id, material_id, description, quantity, unit_price, amount)
             VALUES ?`,
            [itemValues]
          );
        }
      }

      // ===== 自动同步供应商发票号到税务发票 =====
      if (invoiceData.supplier_invoice_number) {
        // 通过 source_id 精确匹配（AP发票直接关联采购入库单）
        const [apSource] = await connection.execute(
          'SELECT source_type, source_id FROM ap_invoices WHERE id = ?',
          [invoiceData.id]
        );
        if (
          apSource.length > 0 &&
          apSource[0].source_type === 'purchase_receipt' &&
          apSource[0].source_id
        ) {
          const {
            TAX_RELATED_DOCUMENT_TYPES,
            taxRelatedDocumentTypeMatchList,
          } = require('../../constants/financeConstants');
          const receiptTaxTypes = taxRelatedDocumentTypeMatchList(
            TAX_RELATED_DOCUMENT_TYPES.PURCHASE_RECEIPT
          );
          const receiptTaxPlaceholders = receiptTaxTypes.map(() => '?').join(', ');
          const [syncResult] = await connection.execute(
            `UPDATE tax_invoices
             SET invoice_number = ?, updated_at = NOW()
             WHERE related_document_type IN (${receiptTaxPlaceholders})
               AND related_document_id = ?
               AND status = '未认证'
               AND gl_entry_id IS NULL`,
            [invoiceData.supplier_invoice_number, ...receiptTaxTypes, apSource[0].source_id]
          );
          if (syncResult.affectedRows > 0) {
            logger.info('[AP→Tax同步] 供应商发票号同步成功', {
              apInvoiceId: invoiceData.id,
              supplierInvoiceNumber: invoiceData.supplier_invoice_number,
              receiptId: apSource[0].source_id,
            });
          }
        }
      }

      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      logger.error('更新应付账款发票失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },
};

/**
 * 已确认类发票若缺少有效总账凭证则补建（不改业务状态机）。
 * 供运维修复 / 审计自愈使用；确认路径本身仍走 updateInvoiceStatus。
 */
methods.ensureConfirmationGlEntry = async (id, options = {}) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();
    const [invoices] = await connection.execute(
      `SELECT a.id, a.invoice_number, a.supplier_invoice_number, a.supplier_id, a.invoice_date, a.due_date, a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate, a.paid_amount, a.balance_amount, a.currency_code, a.exchange_rate, a.status, a.terms, a.notes, a.created_at, a.updated_at, a.source_type, a.source_id, a.created_by, a.updated_by, a.approved_by, a.approved_at, s.name as supplier_name
         FROM ap_invoices a
         LEFT JOIN suppliers s ON a.supplier_id = s.id
        WHERE a.id = ?
        FOR UPDATE`,
      [id]
    );
    if (!invoices.length) {
      await connection.rollback();
      return { created: false, reason: 'not_found' };
    }
    const invoice = invoices[0];
    const posted = [
      INVOICE_STATUS.CONFIRMED,
      INVOICE_STATUS.PARTIAL_PAID,
      INVOICE_STATUS.PAID,
      INVOICE_STATUS.OVERDUE,
      '已确认',
      '部分付款',
      '已付款',
      '已逾期',
    ];
    if (!posted.includes(invoice.status)) {
      await connection.rollback();
      return { created: false, reason: 'not_posted_status', status: invoice.status };
    }
    const result = await createInvoiceConfirmationEntry(
      connection,
      invoice,
      options.created_by || options.updated_by || invoice.created_by
    );
    await connection.commit();
    return {
      created: Boolean(result?.entryId),
      entryId: result?.entryId || null,
      entryNumber: result?.entryNumber || null,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

module.exports = methods;
