const { logger } = require('../../utils/logger');
const { invoiceVoucherJoinSql } = require('../../services/finance/postingContext');
const db = require('../../config/db');
const { DOCUMENT_TYPE_MAPPING, INVOICE_STATUS } = require('../../constants/financeConstants');
const { toCents } = require('../../utils/finance/settlementMath');
const { applyNormalizedInvoiceAmounts } = require('../../utils/finance/invoiceAmounts');
const { toInvoiceApi } = require('../../utils/finance/invoiceFieldMap');
const {
  resolveVoucherCurrency,
  resolveInvoiceUpdateCurrency,
  assertInvoiceCurrencyUnchanged,
} = require('../../services/finance/invoiceVoucherLines');

const {
  resolveInvoiceApprover,
  assertInvoiceItemsMatchTotal,
  normalizeInvoiceAmountPolicy,
  assertManualStatusTransition,
  createInvoiceConfirmationEntry,
} = require('./shared');

const methods = {
  /**
   * 创建应收账款发票
   */
  createInvoice: async (invoiceData, externalConnection = null) => {
    const isExternalTransaction = !!externalConnection;
    let connection = externalConnection;
    try {
      if (!isExternalTransaction) {
        connection = await db.getConnection();
        await connection.beginTransaction();
      }

      // 服务端权威重算未税/税额/价税合计，不信任前端 total_amount
      Object.assign(invoiceData, resolveVoucherCurrency(invoiceData));
      applyNormalizedInvoiceAmounts(invoiceData);

      // 计算余额
      const amountPolicy = normalizeInvoiceAmountPolicy(invoiceData);
      const balanceAmount = amountPolicy.totalAmount;
      assertInvoiceItemsMatchTotal(invoiceData.items, invoiceData.total_amount, invoiceData);

      // created_by 必须写入用于审计追溯（禁止只写 gl_entry.created_by）
      const ownerId =
        invoiceData.created_by !== null &&
        invoiceData.created_by !== undefined &&
        invoiceData.created_by !== ''
          ? invoiceData.created_by
          : invoiceData.gl_entry?.created_by !== null &&
              invoiceData.gl_entry?.created_by !== undefined
            ? invoiceData.gl_entry.created_by
            : null;

      // 插入应收账款发票（含未税/税额/税率）
      const [result] = await connection.query(
        `INSERT INTO ar_invoices
        (invoice_number, customer_id, invoice_date, due_date,
         total_amount, amount_excluding_tax, tax_amount, tax_rate,
         paid_amount, balance_amount,
         currency_code, exchange_rate, status, terms, notes,
         customer_invoice_number, source_type, source_id,
         created_by, updated_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          invoiceData.invoice_number,
          invoiceData.customer_id,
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
          invoiceData.terms || null,
          invoiceData.notes || null,
          invoiceData.customer_invoice_number || null,
          invoiceData.source_type || null,
          invoiceData.source_id || null,
          ownerId,
          ownerId,
        ]
      );

      const invoiceId = result.insertId;

      // 批量插入发票明细项（1次SQL替代N次）
      if (invoiceData.items && Array.isArray(invoiceData.items) && invoiceData.items.length > 0) {
        const itemValues = invoiceData.items.map((item) => [
          invoiceId,
          item.product_id || null,
          item.description || item.product_name || '',
          item.quantity || 0,
          item.unit_price || 0,
          item.amount || item.quantity * item.unit_price || 0,
        ]);
        await connection.query(
          `INSERT INTO ar_invoice_items
           (invoice_id, product_id, description, quantity, unit_price, amount)
           VALUES ?`,
          [itemValues]
        );
        logger.info(
          `[arModel] 已插入 ${invoiceData.items.length} 条发票明细 - 发票ID: ${invoiceId}`
        );
      }

      // 已确认发票默认同步生成总账凭证；合并生成路径可 skip_gl_entry，由上层写一张合并凭证。
      if (invoiceData.status === INVOICE_STATUS.CONFIRMED) {
        if (!amountPolicy.isCreditNote && toCents(invoiceData.total_amount) <= 0) {
          throw new Error('发票金额必须大于0才能确认');
        }
        if (!invoiceData.skip_gl_entry) {
          await createInvoiceConfirmationEntry(
            connection,
            { ...invoiceData, id: invoiceId },
            invoiceData.created_by
          );
        }
      }

      if (!isExternalTransaction) {
        await connection.commit();
      }

      return invoiceId;
    } catch (error) {
      logger.error('创建应收账款发票失败:', {
        error: error.message,
        invoiceNumber: invoiceData.invoice_number,
        customerId: invoiceData.customer_id,
        totalAmount: invoiceData.total_amount,
        stack: error.stack,
      });
      if (!isExternalTransaction && connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          logger.error('事务回滚失败:', rollbackError);
        }
      }
      throw error; // 仍然抛出错误，因为这是创建操作，需要让调用者知道失败
    } finally {
      if (!isExternalTransaction && connection) {
        try {
          connection.release();
        } catch {
          // 释放数据库连接失败
        }
      }
    }
  },

  /**
   * 获取应收账款发票列表
   */
  getInvoices: async (filters = {}, page = 1, pageSize = 20) => {
    let connection = null;

    // 限制一次获取的数据量
    const actualPageSize = Math.min(Math.max(parseInt(pageSize, 10) || 20, 1), 100);

    try {
      connection = await db.getConnection();

      const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };

      // 构建基本查询（附带关联销售订单，供发票号跳转）
      let query = `
        SELECT a.id, a.invoice_number, a.customer_id, c.name as customer_name,
               DATE_FORMAT(a.invoice_date, '%Y-%m-%d') as invoice_date,
               DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_date,
               a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate,
               a.paid_amount, a.balance_amount,
               a.status, a.currency_code, a.exchange_rate, a.terms, a.customer_invoice_number,
               a.source_type, a.source_id, a.approved_by, a.approved_at,
               a.created_by, a.updated_by,
               COALESCE(NULLIF(TRIM(approver.real_name), ''), approver.username) AS approved_by_name,
               COALESCE(so_direct.id, so_from_outbound.id) AS related_order_id,
               COALESCE(so_direct.order_no, so_from_outbound.order_no) AS related_order_no,
               gle.id AS voucher_id,
               gle.voucher_word AS voucher_word,
               gle.voucher_number AS voucher_number,
               gle.entry_number AS voucher_entry_number
        FROM ar_invoices a
        LEFT JOIN customers c ON a.customer_id = c.id
        LEFT JOIN users approver ON approver.id = a.approved_by
        LEFT JOIN sales_orders so_direct
          ON a.source_type = 'sales_order' AND a.source_id = so_direct.id AND so_direct.deleted_at IS NULL
        LEFT JOIN sales_outbound sob
          ON a.source_type = 'sales_outbound' AND a.source_id = sob.id AND sob.deleted_at IS NULL
        LEFT JOIN sales_orders so_from_outbound
          ON sob.order_id = so_from_outbound.id AND so_from_outbound.deleted_at IS NULL
        ${invoiceVoucherJoinSql('ar')}
        ${scopeClause.join || ''}
        WHERE 1=1
      `;
      const params = [];

      // 添加过滤条件
      if (filters.keyword) {
        query +=
          ' AND (a.invoice_number LIKE ? OR a.customer_invoice_number LIKE ? OR c.name LIKE ?)';
        const keyword = `%${filters.keyword}%`;
        params.push(keyword, keyword, keyword);
      }
      if (filters.invoice_number) {
        query += ' AND a.invoice_number LIKE ?';
        params.push(`%${filters.invoice_number}%`);
      }

      if (filters.customer_invoice_number) {
        query += ' AND a.customer_invoice_number LIKE ?';
        params.push(`%${filters.customer_invoice_number}%`);
      }

      if (filters.customer_id) {
        query += ' AND a.customer_id = ?';
        params.push(filters.customer_id);
      }

      if (filters.customer_name) {
        query += ' AND c.name LIKE ?';
        params.push(`%${filters.customer_name}%`);
      }

      if (filters.start_date && filters.end_date) {
        query += ' AND a.invoice_date BETWEEN ? AND ?';
        params.push(filters.start_date, filters.end_date);
      } else if (filters.start_date) {
        query += ' AND a.invoice_date >= ?';
        params.push(filters.start_date);
      } else if (filters.end_date) {
        query += ' AND a.invoice_date <= ?';
        params.push(filters.end_date);
      }

      if (filters.status) {
        query += ' AND a.status = ?';
        params.push(filters.status);
      }
      if (scopeClause.where) {
        query += scopeClause.where;
        params.push(...(scopeClause.params || []));
      }

      // 使用直接拼接进行分页（LIMIT/OFFSET已经过严格验证）
      const limit = parseInt(actualPageSize);
      const offset = parseInt((page - 1) * actualPageSize);
      query += ` ORDER BY a.invoice_date DESC, a.id DESC LIMIT ${limit} OFFSET ${offset}`;

      const [invoiceResults] = await connection.execute(query, params);
      const invoices = (invoiceResults || []).map((row) => toInvoiceApi(row, 'ar'));

      // 计算总记录数（与主查询使用同一筛选条件）
      let countQuery = `
        SELECT COUNT(*) as total
        FROM ar_invoices a
        LEFT JOIN customers c ON a.customer_id = c.id
        ${scopeClause.join || ''}
        WHERE 1=1
      `;
      const countParams = [];
      if (filters.keyword) {
        countQuery +=
          ' AND (a.invoice_number LIKE ? OR a.customer_invoice_number LIKE ? OR c.name LIKE ?)';
        const keyword = `%${filters.keyword}%`;
        countParams.push(keyword, keyword, keyword);
      }
      if (filters.invoice_number) {
        countQuery += ' AND a.invoice_number LIKE ?';
        countParams.push(`%${filters.invoice_number}%`);
      }
      if (filters.customer_invoice_number) {
        countQuery += ' AND a.customer_invoice_number LIKE ?';
        countParams.push(`%${filters.customer_invoice_number}%`);
      }
      if (filters.customer_id) {
        countQuery += ' AND a.customer_id = ?';
        countParams.push(filters.customer_id);
      }
      if (filters.customer_name) {
        countQuery += ' AND c.name LIKE ?';
        countParams.push(`%${filters.customer_name}%`);
      }
      if (filters.start_date && filters.end_date) {
        countQuery += ' AND a.invoice_date BETWEEN ? AND ?';
        countParams.push(filters.start_date, filters.end_date);
      } else if (filters.start_date) {
        countQuery += ' AND a.invoice_date >= ?';
        countParams.push(filters.start_date);
      } else if (filters.end_date) {
        countQuery += ' AND a.invoice_date <= ?';
        countParams.push(filters.end_date);
      }
      if (filters.status) {
        countQuery += ' AND a.status = ?';
        countParams.push(filters.status);
      }
      if (scopeClause.where) {
        countQuery += scopeClause.where;
        countParams.push(...(scopeClause.params || []));
      }

      const [countResult] = await connection.execute(countQuery, countParams);
      const total = countResult[0]?.total || 0;

      return {
        invoices,
        pagination: {
          total,
          page,
          pageSize: actualPageSize,
          totalPages: Math.ceil(total / actualPageSize),
        },
      };
    } catch (error) {
      logger.error('获取应收账款发票列表失败:', error);
      throw error;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 按ID获取应收账款发票
   */
  getInvoiceById: async (id) => {
    let connection = null;

    try {
      connection = await db.getConnection();

      const [invoices] = await connection.execute(
        `SELECT a.id, a.invoice_number, a.customer_id, c.name as customer_name,
                DATE_FORMAT(a.invoice_date, '%Y-%m-%d') as invoice_date,
                DATE_FORMAT(a.due_date, '%Y-%m-%d') as due_date,
                a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate,
                a.paid_amount, a.balance_amount,
                a.status, a.currency_code, a.exchange_rate, a.terms, a.notes,
                a.customer_invoice_number, a.source_type, a.source_id,
                a.approved_by, a.approved_at, a.created_by, a.updated_by,
                COALESCE(NULLIF(TRIM(approver.real_name), ''), approver.username) as approved_by_name,
                DATE_FORMAT(a.created_at, '%Y-%m-%d') as created_at,
                DATE_FORMAT(a.updated_at, '%Y-%m-%d') as updated_at,
                gle.id AS voucher_id,
                gle.voucher_word AS voucher_word,
                gle.voucher_number AS voucher_number,
                gle.entry_number AS voucher_entry_number
         FROM ar_invoices a
         LEFT JOIN customers c ON a.customer_id = c.id
         LEFT JOIN users approver ON approver.id = a.approved_by
         ${invoiceVoucherJoinSql('ar')}
         WHERE a.id = ?`,
        [id]
      );

      if (invoices.length === 0) {
        return null;
      }

      const invoice = invoices[0];
      const [items] = await connection.execute(
        `SELECT i.id, i.product_id, i.description, i.quantity, i.unit_price, i.amount,
                p.code AS product_code, p.name AS product_name, p.specs AS specification
         FROM ar_invoice_items i
         LEFT JOIN materials p ON i.product_id = p.id
         WHERE i.invoice_id = ?
         ORDER BY i.id ASC`,
        [id]
      );
      invoice.items = items;
      return toInvoiceApi(invoice, 'ar');
    } catch (error) {
      logger.error('查询应收账款发票详情失败:', error);
      throw error;
    } finally {
      if (connection) {
        connection.release();
      }
    }
  },

  /**
   * 更新应收账款发票状态
   */
  updateInvoiceStatus: async (id, status, options = {}) => {
    let connection = null;
    try {
      connection = await db.getConnection();
      await connection.beginTransaction();

      const [invoices] = await connection.execute(
        `SELECT a.id, a.invoice_number, a.customer_invoice_number, a.customer_id, a.invoice_date, a.due_date, a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate, a.paid_amount, a.balance_amount, a.currency_code, a.exchange_rate, a.status, a.terms, a.notes, a.source_type, a.source_id, a.created_by, a.updated_by, a.created_at, a.updated_at, a.approved_by, a.approved_at, c.name as customer_name
         FROM ar_invoices a
         LEFT JOIN customers c ON a.customer_id = c.id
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
        await createInvoiceConfirmationEntry(connection, invoice, approverId);
      }

      // 已确认/逾期→取消：冲销关联确认凭证（未收款已在 assertManualStatusTransition 校验）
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
            sourceType: 'ar_invoice',
            sourceId: invoice.id,
            documentNumber: invoice.invoice_number,
            documentType: DOCUMENT_TYPE_MAPPING.SALES_INVOICE,
            voidedBy,
            reason: `应收发票作废 ${invoice.invoice_number}`,
          });
        } catch (revErr) {
          // 历史数据可能无 GL 凭证；其余冲销失败必须阻断作废，避免账实不一致
          if (revErr.code !== 'VOUCHER_NOT_FOUND') {
            throw revErr;
          }
          logger.warn(`[AR] 作废时未找到可冲销凭证: ${revErr.message}`);
        }
      }

      if (invoice.status !== status) {
        await connection.execute(
          `UPDATE ar_invoices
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

      // 取消后释放 source 唯一键，允许同业务单据重新生成
      if (
        status === INVOICE_STATUS.CANCELLED ||
        status === 'cancelled' ||
        status === 'void' ||
        status === '作废'
      ) {
        const FinanceIntegrationService = require('../../services/external/FinanceIntegrationService');
        await FinanceIntegrationService.releaseInvoiceSourceOnCancel(connection, 'ar_invoices', id);
      }

      await connection.commit();

      return true;
    } catch (error) {
      logger.error('更新应收账款发票状态失败:', error);
      if (connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          logger.error('事务回滚失败:', rollbackError);
        }
      }
      throw error;
    } finally {
      if (connection) {
        try {
          connection.release();
        } catch (releaseError) {
          logger.error('释放数据库连接失败:', releaseError);
        }
      }
    }
  },

  /**
   * 更新应收账款发票
   * 草稿可维护完整发票；确认后只能维护备注/客户发票号，财务字段必须走调整流程。
   */
  updateInvoice: async (invoiceData) => {
    let connection = null;
    try {
      connection = await db.getConnection();
      await connection.beginTransaction();
      // 检查发票是否存在及状态
      const [existing] = await connection.execute(
        `SELECT id, status, invoice_number, customer_id, invoice_date, due_date,
                total_amount, amount_excluding_tax, tax_amount, tax_rate,
                paid_amount, balance_amount, currency_code, exchange_rate, terms, notes
         FROM ar_invoices
         WHERE id = ?
         FOR UPDATE`,
        [invoiceData.id]
      );
      if (existing.length === 0) {
        throw new Error('发票不存在');
      }

      const currentInvoice = existing[0];
      if (currentInvoice.status !== INVOICE_STATUS.DRAFT) {
        assertInvoiceCurrencyUnchanged(invoiceData, currentInvoice);
        const requestedTotal = invoiceData.total_amount;
        const hasFinancialChange =
          (requestedTotal !== undefined &&
            Math.abs(
              parseFloat(requestedTotal || 0) - parseFloat(currentInvoice.total_amount || 0)
            ) > 0.01) ||
          (invoiceData.invoice_number &&
            invoiceData.invoice_number !== currentInvoice.invoice_number) ||
          (invoiceData.customer_id &&
            Number(invoiceData.customer_id) !== Number(currentInvoice.customer_id)) ||
          (invoiceData.invoice_date &&
            String(invoiceData.invoice_date) !== String(currentInvoice.invoice_date)) ||
          (invoiceData.due_date &&
            String(invoiceData.due_date) !== String(currentInvoice.due_date)) ||
          (Array.isArray(invoiceData.items) && invoiceData.items.length > 0);

        if (hasFinancialChange) {
          throw new Error(
            `当前状态 "${currentInvoice.status}" 已进入财务闭环，只能修改备注/客户发票号；金额或明细调整请走红字或调整流程`
          );
        }

        await connection.execute(
          `UPDATE ar_invoices
           SET customer_invoice_number = COALESCE(?, customer_invoice_number),
               notes = ?,
               updated_by = COALESCE(?, updated_by),
               updated_at = NOW()
           WHERE id = ?`,
          [
            invoiceData.customer_invoice_number || null,
            invoiceData.notes ?? null,
            invoiceData.updated_by ?? null,
            invoiceData.id,
          ]
        );

        await connection.commit();
        return true;
      }

      if (![INVOICE_STATUS.DRAFT].includes(currentInvoice.status)) {
        throw new Error(`当前状态 "${existing[0].status}" 不允许编辑`);
      }

      const paidAmount = parseFloat(currentInvoice.paid_amount || 0);
      Object.assign(invoiceData, resolveInvoiceUpdateCurrency(invoiceData, currentInvoice));
      if (invoiceData.items?.length) invoiceData.tax_amount = undefined;
      applyNormalizedInvoiceAmounts(invoiceData);
      const amountPolicy = normalizeInvoiceAmountPolicy(invoiceData);
      const totalAmount = amountPolicy.totalAmount;
      const balanceAmount = totalAmount - paidAmount;
      assertInvoiceItemsMatchTotal(invoiceData.items, totalAmount, invoiceData);

      // 更新发票主表（含未税/税额/税率，与 create 对称）
      await connection.execute(
        `UPDATE ar_invoices SET
          invoice_number = ?,
          customer_invoice_number = ?,
          customer_id = ?,
          invoice_date = ?,
          due_date = ?,
          total_amount = ?,
          amount_excluding_tax = ?,
          tax_amount = ?,
          tax_rate = ?,
          balance_amount = ?,
          currency_code = ?,
          exchange_rate = ?,
          terms = ?,
          notes = ?,
          updated_by = COALESCE(?, updated_by),
          updated_at = NOW()
        WHERE id = ?`,
        [
          invoiceData.invoice_number,
          invoiceData.customer_invoice_number || null,
          invoiceData.customer_id,
          invoiceData.invoice_date,
          invoiceData.due_date,
          totalAmount,
          invoiceData.amount_excluding_tax ?? invoiceData.subtotal ?? null,
          invoiceData.tax_amount ?? null,
          invoiceData.tax_rate ?? null,
          balanceAmount,
          invoiceData.currency_code,
          invoiceData.exchange_rate,
          invoiceData.terms ?? null,
          invoiceData.notes || null,
          invoiceData.updated_by ?? null,
          invoiceData.id,
        ]
      );

      // 更新明细项: 先删除旧明细，再按当前提交重建
      if (invoiceData.items && Array.isArray(invoiceData.items)) {
        await connection.execute('DELETE FROM ar_invoice_items WHERE invoice_id = ?', [
          invoiceData.id,
        ]);

        if (invoiceData.items.length > 0) {
          const itemValues = invoiceData.items.map((item) => [
            invoiceData.id,
            item.product_id || null,
            item.description || '',
            item.quantity || 0,
            item.unit_price || 0,
            item.amount ||
              Math.round(
                (parseFloat(item.quantity) || 0) * (parseFloat(item.unit_price) || 0) * 100
              ) / 100,
          ]);
          await connection.query(
            `INSERT INTO ar_invoice_items
             (invoice_id, product_id, description, quantity, unit_price, amount)
             VALUES ?`,
            [itemValues]
          );
        }
      }

      // ===== 自动同步开票号码到税务发票（支持出库级 / 订单级） =====
      if (invoiceData.customer_invoice_number) {
        const [arSource] = await connection.execute(
          'SELECT source_type, source_id FROM ar_invoices WHERE id = ?',
          [invoiceData.id]
        );
        if (arSource.length > 0 && arSource[0].source_id) {
          const sourceType = arSource[0].source_type;
          const sourceId = arSource[0].source_id;
          let outboundIds = [];

          if (sourceType === 'sales_outbound') {
            outboundIds = [sourceId];
          } else if (sourceType === 'sales_order') {
            const [outbounds] = await connection.execute(
              `SELECT id FROM sales_outbound
               WHERE deleted_at IS NULL
                 AND (order_id = ? OR id IN (
                   SELECT outbound_id FROM sales_outbound_items WHERE source_order_id = ?
                 ))`,
              [sourceId, sourceId]
            );
            outboundIds = outbounds.map((o) => o.id);
          }

          for (const outboundId of outboundIds) {
            const {
              TAX_RELATED_DOCUMENT_TYPES,
              taxRelatedDocumentTypeMatchList,
            } = require('../../constants/financeConstants');
            const outboundTaxTypes = taxRelatedDocumentTypeMatchList(
              TAX_RELATED_DOCUMENT_TYPES.SALES_OUTBOUND
            );
            const outboundTaxPlaceholders = outboundTaxTypes.map(() => '?').join(', ');
            const [syncResult] = await connection.execute(
              `UPDATE tax_invoices
               SET invoice_number = ?, updated_at = NOW()
               WHERE related_document_type IN (${outboundTaxPlaceholders})
                 AND related_document_id = ?
                 AND status = '未认证'
                 AND gl_entry_id IS NULL`,
              [invoiceData.customer_invoice_number, ...outboundTaxTypes, outboundId]
            );
            if (syncResult.affectedRows > 0) {
              logger.info('[AR→Tax同步] 开票号码已同步到税务发票', {
                arInvoiceId: invoiceData.id,
                sourceType,
                customerInvoiceNumber: invoiceData.customer_invoice_number,
                outboundId,
              });
            }
          }
        }
      }

      await connection.commit();

      return true;
    } catch (error) {
      logger.error('更新应收账款发票失败:', error);
      if (connection) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          logger.warn('回滚应收账款发票事务失败:', rollbackError.message);
        }
      }
      throw error;
    } finally {
      if (connection) {
        try {
          connection.release();
        } catch (releaseError) {
          logger.warn('释放应收账款发票连接失败:', releaseError.message);
        }
      }
    }
  },
};

/**
 * 已确认类发票若缺少有效总账凭证则补建（不改业务状态机）。
 */
methods.ensureConfirmationGlEntry = async (id, options = {}) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();
    const [invoices] = await connection.execute(
      `SELECT a.id, a.invoice_number, a.customer_invoice_number, a.customer_id, a.invoice_date, a.due_date, a.total_amount, a.amount_excluding_tax, a.tax_amount, a.tax_rate, a.paid_amount, a.balance_amount, a.currency_code, a.exchange_rate, a.status, a.terms, a.notes, a.source_type, a.source_id, a.created_by, a.updated_by, a.created_at, a.updated_at, a.approved_by, a.approved_at, c.name as customer_name
         FROM ar_invoices a
         LEFT JOIN customers c ON a.customer_id = c.id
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
