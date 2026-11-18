'use strict';

const db = require('../../config/db');
const Decimal = require('decimal.js');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { safeParseId } = require('../../utils/safeParseId');
const { parsePagination, appendPaginationSQL } = require('../../utils/safePagination');
const { requirePositiveMoney } = require('../../utils/money');
const CodeGeneratorService = require('../business/CodeGeneratorService');
const PaymentApprovalGuard = require('./PaymentApprovalGuard');
const { prepareSettlementCurrency } = require('./settlementCurrency');
const {
  parseSettlementLine,
  assertWithinBalance,
  toCents,
  assertInvoiceSettlementsEligible,
} = require('../../utils/finance/settlementMath');

const APPROVAL_COLUMNS = `a.id, a.payment_ref, a.amount, a.threshold, a.approval_no,
  a.workflow_status, a.status, a.payment_id, a.supplier_id, a.invoice_id, a.invoice_ids,
  a.created_by, a.approved_by, a.created_at, a.approved_at, a.used_at, a.remark`;
const APPROVAL_JOINS = `LEFT JOIN suppliers s ON s.id = a.supplier_id
  LEFT JOIN users creator ON creator.id = a.created_by
  LEFT JOIN users reviewer ON reviewer.id = a.approved_by
  LEFT JOIN ap_payments payment ON payment.id = a.payment_id`;
const APPROVAL_DISPLAY = `${APPROVAL_COLUMNS}, s.name AS supplier_name,
  COALESCE(NULLIF(creator.real_name, ''), creator.username) AS created_by_name,
  COALESCE(NULLIF(reviewer.real_name, ''), reviewer.username) AS approved_by_name,
  payment.payment_number`;
const APPROVAL_STATUSES = new Set(['pending', 'approved', 'rejected', 'used']);
const present = (value) => value !== undefined && value !== null && value !== '';

function normalizeIds(values) {
  const source = Array.isArray(values) ? values : values == null ? [] : [values];
  if (!source.length || source.length > 100)
    throw approvalError('付款审批必须关联1至100张有效发票');
  return [...new Set(source.map((id) => safeParseId(id, '发票ID')))];
}

function approvalError(message, code = 'PAYMENT_APPROVAL_INVALID', statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function invoiceIdsForRow(row) {
  let ids;
  try {
    ids = typeof row.invoice_ids === 'string' ? JSON.parse(row.invoice_ids) : row.invoice_ids;
  } catch {
    throw approvalError('付款审批中的发票范围无效，请核对原申请', 'PAYMENT_APPROVAL_INVALID', 409);
  }
  if (ids != null && !Array.isArray(ids)) throw approvalError('付款审批中的发票范围无效');
  const values = [...(ids || []), ...(row.invoice_id ? [row.invoice_id] : [])];
  return values.length
    ? normalizeIds([...new Set(values.map((value) => safeParseId(value, '发票ID')))])
    : [];
}

async function requireActor(connection, actorId) {
  const id = safeParseId(actorId, '操作人ID');
  const [[user]] = await connection.execute(
    'SELECT id FROM users WHERE id = ? AND status = 1 FOR UPDATE',
    [id]
  );
  if (!user) throw approvalError('操作会话已失效，请重新登录', 'UNAUTHORIZED', 401);
  return id;
}

async function ensureInvoiceAccess(connection, invoiceIds, request) {
  if (!request) return;
  for (const id of [...invoiceIds].sort((left, right) => left - right)) {
    await ScopeGuard.ensureAccess(
      connection,
      request,
      'ap_invoice',
      id,
      '无权访问付款审批关联发票',
      { lock: true }
    );
  }
}

async function boundInvoices(connection, invoiceIds, supplierId, request) {
  await ensureInvoiceAccess(connection, invoiceIds, request);
  const [rows] = await connection.execute(
    `SELECT id, invoice_number, supplier_id, currency_code, exchange_rate, total_amount,
            paid_amount, balance_amount, status
       FROM ap_invoices WHERE id IN (${invoiceIds.map(() => '?').join(',')}) ORDER BY id FOR UPDATE`,
    invoiceIds
  );
  if (rows.length !== invoiceIds.length)
    throw approvalError('付款审批关联的发票不存在', 'NOT_FOUND', 404);
  const resolvedSupplierId = safeParseId(
    present(supplierId) ? supplierId : rows[0].supplier_id,
    '供应商ID'
  );
  if (rows.some((row) => Number(row.supplier_id) !== resolvedSupplierId)) {
    throw approvalError('付款审批的供应商与关联发票不一致');
  }
  for (const row of rows) {
    try {
      assertInvoiceSettlementsEligible(row.status, `发票 ${row.invoice_number}`);
    } catch (error) {
      throw approvalError(error.message, 'VALIDATION_ERROR');
    }
  }
  return { rows, supplierId: resolvedSupplierId };
}

async function assertAmountAvailable(connection, invoices, supplierId, amount) {
  if (invoices.some((row) => Number(row.balance_amount) <= 0)) {
    throw approvalError('付款审批关联发票已无待付款余额');
  }
  let availableBase;
  if (invoices.every((row) => String(row.currency_code || 'CNY').toUpperCase() === 'CNY')) {
    availableBase = invoices.reduce((sum, row) => sum.plus(row.balance_amount), new Decimal(0));
  } else {
    const total = invoices.reduce((sum, row) => sum.plus(row.balance_amount), new Decimal(0));
    const fx = await prepareSettlementCurrency(
      connection,
      'ap',
      {
        supplier_id: supplierId,
        total_amount: total.toFixed(2),
        exchange_rate: invoices[0].exchange_rate,
      },
      invoices.map((row) => ({ invoice_id: Number(row.id), amount: row.balance_amount })),
      { requireBankAccount: false }
    );
    availableBase = new Decimal(fx.baseAmount);
  }
  if (new Decimal(amount).gt(availableBase))
    throw approvalError('付款审批金额超过关联发票待付本位币金额');
}

async function linkedInvoices(connection, rows, scopeClause = {}) {
  const ids = [...new Set(rows.flatMap(invoiceIdsForRow))];
  if (!ids.length) return new Map();
  const [invoices] = await connection.execute(
    `SELECT i.id, i.invoice_number, i.supplier_id, i.currency_code, i.exchange_rate,
            i.balance_amount, i.status
       FROM ap_invoices i ${scopeClause.join || ''}
      WHERE i.id IN (${ids.map(() => '?').join(',')})${scopeClause.where || ''}`,
    [...ids, ...(scopeClause.params || [])]
  );
  return new Map(
    invoices.map((row) => [
      Number(row.id),
      {
        id: row.id,
        invoiceNumber: row.invoice_number,
        supplierId: row.supplier_id,
        currencyCode: row.currency_code || 'CNY',
        exchangeRate: Number(row.exchange_rate ?? 1),
        balanceAmount: Number(row.balance_amount),
        status: row.status,
      },
    ])
  );
}

function toApprovalApi(row, invoiceMap) {
  const invoiceIds = invoiceIdsForRow(row);
  const invoices = invoiceIds.map((id) => invoiceMap.get(id)).filter(Boolean);
  return {
    id: row.id,
    approvalNo: row.approval_no,
    paymentRef: row.payment_ref,
    amount: Number(row.amount),
    threshold: Number(row.threshold),
    approvalCurrencyCode: 'CNY',
    status: row.used_at ? 'used' : row.status,
    workflowStatus: row.workflow_status,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    invoiceId: row.invoice_id,
    invoiceIds,
    invoices,
    invoicesAvailable: invoices.length === invoiceIds.length,
    createdBy: row.created_by,
    createdByName: row.created_by_name,
    approvedBy: row.approved_by,
    approvedByName: row.approved_by_name,
    createdAt: row.created_at,
    approvedAt: row.approved_at,
    usedAt: row.used_at,
    paymentId: row.payment_id,
    paymentNumber: row.payment_number,
    remark: row.remark,
  };
}

async function paymentContext(connection, input, request) {
  if (!present(input.amount)) return null;
  const invoiceId = safeParseId(input.invoiceId, '发票ID');
  let line;
  try {
    line = parseSettlementLine({ amount: input.amount, discountAmount: input.discountAmount });
  } catch (error) {
    throw approvalError(error.message, 'VALIDATION_ERROR');
  }
  const bound = await boundInvoices(connection, [invoiceId], input.supplierId, request);
  const invoice = bound.rows[0];
  try {
    assertWithinBalance(line.settlementCents, toCents(invoice.balance_amount), '付款核销金额');
  } catch (error) {
    throw approvalError(error.message, 'VALIDATION_ERROR');
  }
  const fx = await prepareSettlementCurrency(
    connection,
    'ap',
    {
      total_amount: line.cashAmount,
      supplier_id: bound.supplierId,
      currency_code: input.currencyCode,
      exchange_rate: input.exchangeRate,
    },
    [{ invoice_id: invoiceId, amount: line.cashAmount, discount_amount: line.discountAmount }],
    { requireBankAccount: false }
  );
  const threshold = await PaymentApprovalGuard.getThreshold();
  const baseAmount = Number(fx.baseAmount);
  const invoiceRate = Number(fx.exchangeRate || invoice.exchange_rate || 1) || 1;
  const invoiceBaseTotal =
    Math.round(Math.abs(Number(invoice.total_amount || 0)) * invoiceRate * 100) / 100;
  const priorPaidBase =
    Math.round(Math.abs(Number(invoice.paid_amount || 0)) * invoiceRate * 100) / 100;
  const cumulativeBasePaid = Math.round((priorPaidBase + baseAmount) * 100) / 100;
  return {
    invoiceId,
    invoiceIds: [invoiceId],
    supplierId: bound.supplierId,
    amount: line.cashAmount,
    discountAmount: line.discountAmount,
    currencyCode: fx.currencyCode,
    exchangeRate: Number(fx.exchangeRate),
    baseAmount,
    approvalCurrencyCode: 'CNY',
    threshold,
    required:
      baseAmount > threshold || invoiceBaseTotal > threshold || cumulativeBasePaid > threshold,
  };
}

class PaymentApprovalService {
  static async create(input = {}, actorId, connection = null, request = null) {
    const amount = requirePositiveMoney(input.amount, '审批金额');
    const invoiceIds = normalizeIds(input.invoiceIds || input.invoice_ids || input.invoiceId);
    const conn = connection || (await db.pool.getConnection());
    const ownsTransaction = !connection;
    try {
      if (ownsTransaction) await conn.beginTransaction();
      const createdBy = await requireActor(conn, actorId);
      const bound = await boundInvoices(
        conn,
        invoiceIds,
        input.supplierId ?? input.supplier_id,
        request
      );
      await assertAmountAvailable(conn, bound.rows, bound.supplierId, amount);
      const approvalNo = present(input.approvalNo ?? input.approval_no)
        ? String(input.approvalNo ?? input.approval_no).trim()
        : await CodeGeneratorService.nextCode('payment_approval', conn);
      if (!approvalNo || approvalNo.length > 100)
        throw approvalError('付款审批单号不能为空且最多100个字符');
      const threshold = await PaymentApprovalGuard.getThreshold();
      const [existing] = await conn.execute(
        'SELECT id FROM finance_payment_approvals WHERE approval_no = ? LIMIT 1 FOR UPDATE',
        [approvalNo]
      );
      if (existing.length) throw approvalError('付款审批单号已存在', 'CONFLICT', 409);
      const [result] = await conn.execute(
        `INSERT INTO finance_payment_approvals
        (payment_ref, amount, threshold, approval_no, workflow_status, status,
         supplier_id, invoice_id, invoice_ids, created_by, remark)
       VALUES (?, ?, ?, ?, 'pending', 'pending', ?, ?, ?, ?, ?)`,
        [
          input.paymentRef || input.payment_ref || null,
          amount,
          threshold,
          approvalNo,
          bound.supplierId,
          invoiceIds[0] || null,
          JSON.stringify(invoiceIds),
          createdBy,
          input.remark || null,
        ]
      );
      if (ownsTransaction) await conn.commit();
      return {
        id: result.insertId,
        approvalNo,
        status: 'pending',
        amount,
        threshold,
        supplierId: bound.supplierId,
        invoiceIds,
        approvalCurrencyCode: 'CNY',
      };
    } catch (error) {
      if (ownsTransaction) await conn.rollback();
      throw error;
    } finally {
      if (ownsTransaction) conn.release();
    }
  }

  static async list(
    input = {},
    { scopeClause = {}, invoiceScopeClause = {}, request = null } = {}
  ) {
    const pagination = parsePagination(input.page, input.pageSize || input.limit);
    if (present(input.status) && !APPROVAL_STATUSES.has(input.status))
      throw approvalError('付款审批状态无效');
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const context = await paymentContext(connection, input, request);
      let where = 'WHERE 1=1';
      const params = [];
      const status = input.status || (context ? 'approved' : null);
      if (status) {
        where += " AND (CASE WHEN a.used_at IS NOT NULL THEN 'used' ELSE a.status END) = ?";
        params.push(status);
      }
      const supplierId =
        context?.supplierId ||
        (present(input.supplierId) ? safeParseId(input.supplierId, '供应商ID') : null);
      if (supplierId) {
        where += ' AND a.supplier_id = ?';
        params.push(supplierId);
      }
      const keyword = typeof input.keyword === 'string' ? input.keyword.trim() : '';
      if (keyword) {
        where += ` AND (a.approval_no LIKE ? OR EXISTS (
          SELECT 1 FROM suppliers keyword_supplier
          WHERE keyword_supplier.id = a.supplier_id AND keyword_supplier.name LIKE ?
        ))`;
        params.push(`%${keyword}%`, `%${keyword}%`);
      }
      const invoiceId =
        context?.invoiceId ||
        (present(input.invoiceId) ? safeParseId(input.invoiceId, '发票ID') : null);
      if (invoiceId) {
        where += " AND (a.invoice_id = ? OR JSON_CONTAINS(COALESCE(a.invoice_ids, '[]'), ?, '$'))";
        params.push(invoiceId, String(invoiceId));
      }
      if (context) {
        where += ` AND a.status = 'approved' AND a.used_at IS NULL AND a.amount = ?
          AND (a.invoice_id IS NULL OR a.invoice_id = ?)
          AND (JSON_LENGTH(COALESCE(a.invoice_ids, '[]')) = 0 OR
               (JSON_LENGTH(a.invoice_ids) = 1 AND JSON_CONTAINS(a.invoice_ids, ?, '$')))`;
        params.push(context.baseAmount, context.invoiceId, String(context.invoiceId));
      }
      if (scopeClause.where) {
        where += scopeClause.where;
        params.push(...(scopeClause.params || []));
      }
      const from = `FROM finance_payment_approvals a ${scopeClause.join || ''}`;
      const [[count]] = await connection.execute(
        `SELECT COUNT(*) AS total ${from} ${where}`,
        params
      );
      const [rows] = await connection.execute(
        appendPaginationSQL(
          `SELECT ${APPROVAL_DISPLAY} ${from} ${APPROVAL_JOINS} ${where} ORDER BY a.created_at DESC, a.id DESC`,
          pagination.limit,
          pagination.offset
        ),
        params
      );
      const invoiceMap = await linkedInvoices(connection, rows, invoiceScopeClause);
      await connection.commit();
      return {
        list: rows.map((row) => toApprovalApi(row, invoiceMap)),
        total: Number(count.total),
        page: pagination.page,
        pageSize: pagination.pageSize,
        context,
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  static async getById(id, { scopeClause = {}, invoiceScopeClause = {} } = {}) {
    const approvalId = safeParseId(id, '付款审批ID');
    const [rows] = await db.pool.execute(
      `SELECT ${APPROVAL_DISPLAY} FROM finance_payment_approvals a ${scopeClause.join || ''}
       ${APPROVAL_JOINS} WHERE a.id = ?${scopeClause.where || ''}`,
      [approvalId, ...(scopeClause.params || [])]
    );
    if (!rows.length) return null;
    return toApprovalApi(rows[0], await linkedInvoices(db.pool, rows, invoiceScopeClause));
  }

  static async approve(id, actorId, remark = '', request = null) {
    id = safeParseId(id, '付款审批ID');
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const approverId = await requireActor(connection, actorId);
      if (request)
        await ScopeGuard.ensureAccess(
          connection,
          request,
          'ap_payment_approval',
          id,
          '无权审核该付款审批',
          { lock: true }
        );
      const [[approval]] = await connection.execute(
        'SELECT id, payment_ref, amount, threshold, approval_no, workflow_status, approved_by, skip_approval, remark, created_at, status, payment_id, supplier_id, invoice_id, invoice_ids, approved_at, created_by, used_at FROM finance_payment_approvals WHERE id = ? FOR UPDATE',
        [id]
      );
      if (!approval) throw approvalError('付款审批记录不存在', 'NOT_FOUND', 404);
      if (approval.status !== 'pending')
        throw approvalError(`当前审批状态 ${approval.status} 不允许审核`, 'INVALID_STATUS', 409);
      if (approval.created_by && Number(approval.created_by) === Number(approverId)) {
        throw approvalError('付款申请人与财务审核人必须分离', 'SEPARATION_OF_DUTIES', 403);
      }
      const invoiceIds = invoiceIdsForRow(approval);
      if (!invoiceIds.length)
        throw approvalError(
          '该付款审批未绑定有效发票，请重新申请',
          'PAYMENT_APPROVAL_INVALID',
          409
        );
      const bound = await boundInvoices(connection, invoiceIds, approval.supplier_id, request);
      await assertAmountAvailable(connection, bound.rows, bound.supplierId, approval.amount);
      const [updated] = await connection.execute(
        `UPDATE finance_payment_approvals
            SET status = 'approved', workflow_status = 'approved', approved_by = ?,
                approved_at = NOW(), remark = COALESCE(?, remark)
          WHERE id = ? AND status = 'pending'`,
        [approverId, remark || null, id]
      );
      if (!updated.affectedRows)
        throw approvalError('付款审批状态已改变，请刷新重试', 'INVALID_STATUS', 409);
      await connection.commit();
      return { id: Number(id), status: 'approved', approvedBy: approverId };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  static async reject(id, actorId, remark = '', request = null) {
    id = safeParseId(id, '付款审批ID');
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const approverId = await requireActor(connection, actorId);
      if (request)
        await ScopeGuard.ensureAccess(
          connection,
          request,
          'ap_payment_approval',
          id,
          '无权驳回该付款审批',
          { lock: true }
        );
      const [[approval]] = await connection.execute(
        'SELECT id, payment_ref, amount, threshold, approval_no, workflow_status, approved_by, skip_approval, remark, created_at, status, payment_id, supplier_id, invoice_id, invoice_ids, approved_at, created_by, used_at FROM finance_payment_approvals WHERE id = ? FOR UPDATE',
        [id]
      );
      if (!approval) throw approvalError('付款审批记录不存在', 'NOT_FOUND', 404);
      if (approval.status !== 'pending')
        throw approvalError(`当前审批状态 ${approval.status} 不允许驳回`, 'INVALID_STATUS', 409);
      if (approval.created_by && Number(approval.created_by) === Number(approverId)) {
        throw approvalError('付款申请人与财务审核人必须分离', 'SEPARATION_OF_DUTIES', 403);
      }
      await ensureInvoiceAccess(connection, invoiceIdsForRow(approval), request);
      const [updated] = await connection.execute(
        `UPDATE finance_payment_approvals
            SET status = 'rejected', workflow_status = 'rejected', approved_by = ?,
                approved_at = NOW(), remark = ?
          WHERE id = ? AND status = 'pending'`,
        [approverId, remark || null, id]
      );
      if (!updated.affectedRows)
        throw approvalError('付款审批状态已改变，请刷新重试', 'INVALID_STATUS', 409);
      await connection.commit();
      return { id: Number(id), status: 'rejected', rejectedBy: approverId };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = PaymentApprovalService;
