/** 服务端权威的大额付款审批校验。 */

const SystemConfigService = require('../system/SystemConfigService');
const { logger } = require('../../utils/logger');

class PaymentApprovalGuard {
  static async getThreshold() {
    const v = await SystemConfigService.get('ap_payment_approval_threshold', 50000);
    const n = Number(v);
    return Number.isFinite(n) ? n : 50000;
  }

  /**
   * @param {object} opts
   * @param {number} opts.amount
   * @param {number} [opts.approvalId]
   * @param {string} [opts.approvalNo]
   * @param {number} [opts.supplierId]
   * @param {number[]} [opts.invoiceIds]
   * @param {boolean} [opts.serverAdminOverride] 服务端校验过的管理员例外
   * @param {object} [opts.connection]
   */
  static async assertPayable(opts = {}) {
    const amount = Math.abs(Number(opts.amount || 0));
    const threshold = await this.getThreshold();
    let requiresApproval = amount > threshold;
    let approvalReasonMessage = `付款金额 ${amount} 超过审批阈值 ${threshold}，必须先完成服务端付款审批`;

    if (!requiresApproval) {
      const rawInvoiceIds = Array.isArray(opts.invoiceIds)
        ? opts.invoiceIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)
        : [];
      const uniqueInvoiceIds = [...new Set(rawInvoiceIds)];

      if (uniqueInvoiceIds.length > 0 && (opts.invoices || opts.connection)) {
        const itemAllocByInvoiceId = new Map();
        if (Array.isArray(opts.paymentItems)) {
          for (const item of opts.paymentItems) {
            const invId = Number(item?.invoice_id || item?.invoiceId || 0);
            if (!invId) continue;
            const lineAmt = Math.abs(
              Number(item.amount ?? item.payment_amount ?? 0) +
                Number(item.discount_amount ?? item.discountAmount ?? 0)
            );
            itemAllocByInvoiceId.set(invId, (itemAllocByInvoiceId.get(invId) || 0) + lineAmt);
          }
        }

        let invoiceRows = [];
        if (opts.invoices instanceof Map) {
          invoiceRows = uniqueInvoiceIds.map((id) => opts.invoices.get(id)).filter(Boolean);
        } else if (Array.isArray(opts.invoices)) {
          invoiceRows = opts.invoices;
        } else if (opts.connection) {
          const placeholders = uniqueInvoiceIds.map(() => '?').join(',');
          const [queriedRows] = await opts.connection.execute(
            `SELECT i.id, i.invoice_number, i.total_amount, i.paid_amount, i.currency_code, i.exchange_rate,
                    COALESCE((
                      SELECT SUM(COALESCE(pi.base_settlement_amount, pi.amount + COALESCE(pi.discount_amount, 0)))
                        FROM ap_payment_items pi
                        INNER JOIN ap_payments p ON p.id = pi.payment_id
                       WHERE pi.invoice_id = i.id
                         AND COALESCE(p.status, '已确认') NOT IN ('已作废', 'void', 'cancelled', '已取消')
                    ), 0) AS cumulative_paid_base
               FROM ap_invoices i
              WHERE i.id IN (${placeholders})
              FOR UPDATE`,
            uniqueInvoiceIds
          );
          invoiceRows = Array.isArray(queriedRows) ? queriedRows : [];
        }

        for (const inv of invoiceRows) {
          const invId = Number(inv.id);
          const rate = Number(inv.exchange_rate || 1);
          const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
          const invoiceBaseTotal =
            Math.round(Math.abs(Number(inv.total_amount || 0)) * safeRate * 100) / 100;
          const priorPaidBase =
            inv.cumulative_paid_base !== undefined && inv.cumulative_paid_base !== null
              ? Math.round(Math.abs(Number(inv.cumulative_paid_base)) * 100) / 100
              : Math.round(Math.abs(Number(inv.paid_amount || 0)) * safeRate * 100) / 100;
          const currentNativeAlloc = itemAllocByInvoiceId.has(invId)
            ? itemAllocByInvoiceId.get(invId)
            : uniqueInvoiceIds.length === 1
              ? amount / safeRate
              : 0;
          const currentBaseAlloc =
            uniqueInvoiceIds.length === 1 && !itemAllocByInvoiceId.has(invId)
              ? amount
              : Math.round(currentNativeAlloc * safeRate * 100) / 100;
          const cumulativeBasePaid = Math.round((priorPaidBase + currentBaseAlloc) * 100) / 100;

          if (invoiceBaseTotal > threshold || cumulativeBasePaid > threshold) {
            requiresApproval = true;
            approvalReasonMessage = `关联应付发票（${inv.invoice_number || invId}）总额 ${invoiceBaseTotal} 或累计付款额 ${cumulativeBasePaid} 超过审批阈值 ${threshold}，禁止拆单绕过服务端付款审批`;
            break;
          }
        }
      }
    }

    if (!requiresApproval) {
      return { required: false, threshold, allowed: true };
    }

    if (opts.serverAdminOverride === true) {
      return { required: true, threshold, allowed: true, adminOverride: true };
    }

    const approvalId = Number(opts.approvalId || opts.approval_id || 0);
    const approvalNo = String(opts.approvalNo || opts.approval_no || '').trim();
    if (!approvalId && !approvalNo) {
      const error = new Error(approvalReasonMessage);
      error.code = 'PAYMENT_APPROVAL_REQUIRED';
      error.statusCode = 400;
      error.threshold = threshold;
      throw error;
    }

    const connection = opts.connection;
    if (!connection) throw new Error('大额付款审批校验必须在付款事务连接中执行');
    const [rows] = await connection.execute(
      `SELECT id, payment_ref, amount, threshold, approval_no, workflow_status, approved_by, skip_approval, remark, created_at, status, payment_id, supplier_id, invoice_id, invoice_ids, approved_at, created_by, used_at FROM finance_payment_approvals
        WHERE status = 'approved' AND used_at IS NULL
          AND (${approvalId ? 'id = ?' : 'approval_no = ?'})
        LIMIT 1 FOR UPDATE`,
      [approvalId || approvalNo]
    );
    const approval = rows[0];
    if (!approval) {
      const error = new Error('付款审批不存在、未通过或已被使用');
      error.code = 'PAYMENT_APPROVAL_INVALID';
      error.statusCode = 409;
      throw error;
    }
    if (Math.round(Number(approval.amount) * 100) !== Math.round(amount * 100)) {
      throw new Error('付款金额与审批金额不一致');
    }
    if (approval.supplier_id && Number(approval.supplier_id) !== Number(opts.supplierId)) {
      throw new Error('付款供应商与审批供应商不一致');
    }
    const requestedInvoiceIds = new Set((opts.invoiceIds || []).map(Number));
    const approvedInvoiceIds = (() => {
      try {
        const parsed = JSON.parse(approval.invoice_ids || '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    })();
    if (approval.invoice_id) approvedInvoiceIds.push(Number(approval.invoice_id));
    const uniqueApprovedInvoiceIds = new Set(approvedInvoiceIds.map(Number));
    if (
      uniqueApprovedInvoiceIds.size &&
      (requestedInvoiceIds.size !== uniqueApprovedInvoiceIds.size ||
        [...uniqueApprovedInvoiceIds].some((id) => !requestedInvoiceIds.has(id)))
    ) {
      throw new Error('付款发票范围与审批范围不一致');
    }
    if (!approval.approved_by) throw new Error('付款审批缺少有效审核人');
    logger.info('[PaymentApprovalGuard] approved record validated', {
      approvalId: approval.id,
      amount,
    });
    return { required: true, threshold, allowed: true, approvalId: approval.id };
  }
}

module.exports = PaymentApprovalGuard;
