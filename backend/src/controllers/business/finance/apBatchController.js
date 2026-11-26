/**
 * AP 批量付款
 * 默认原子事务：任一失败整批回滚
 */

const apModel = require('../../../models/ap');
const db = require('../../../config/db');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const CodeGeneratorService = require('../../../services/business/CodeGeneratorService');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { isValidDateOnly } = require('../../../utils/dateOnly');
const { currentDateString } = require('../../../models/finance/helpers');
const PaymentApprovalGuard = require('../../../services/finance/PaymentApprovalGuard');
const financeCache = require('../../../utils/finance/financeCache');
const {
  SETTLEMENT_ELIGIBLE_STATUSES,
  parseSettlementLine,
  assertWithinBalance,
  toCents,
} = require('../../../utils/finance/settlementMath');

/**
 * 批量付款
 * POST /finance/ap/payments/batch
 * body.atomic !== false 时整批同一事务
 */
const batchPayments = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { payments, paymentDate, paymentMethod, bankAccountId, notes } = req.body;
    const createdBy = getAuthenticatedUserId(req);
    const atomic = req.body?.atomic !== false;

    if (!payments || !Array.isArray(payments) || payments.length === 0) {
      return ResponseHandler.error(res, '请提供付款明细', 'VALIDATION_ERROR', 400);
    }

    if (
      !(await ScopeGuard.denyUnlessAllAccess(
        res,
        connection,
        req,
        'ap_invoice',
        payments.map((item) => item?.invoiceId),
        '批量付款包含无权访问或不存在的发票'
      ))
    )
      return;

    const normalizedPaymentDate =
      paymentDate === undefined || paymentDate === null || paymentDate === ''
        ? currentDateString()
        : String(paymentDate).slice(0, 10);
    if (!isValidDateOnly(normalizedPaymentDate)) {
      return ResponseHandler.error(
        res,
        '请提供有效的付款日期（YYYY-MM-DD）',
        'VALIDATION_ERROR',
        400
      );
    }

    const batchNumber = await CodeGeneratorService.nextCode('ap_payment_batch');
    const results = [];
    const errors = [];

    if (atomic) {
      await connection.beginTransaction();
    }

    try {
      // 防拆单绕过大额审批：按同一供应商累计本批本位币总金额做整体阈值校验，
      // 强制要求同一供应商多笔批量付款绑定同一个覆盖全部发票与总金额的批次 approvalId
      const supplierBatchTotals = new Map();
      const loadedInvoices = new Map();
      for (const item of payments) {
        const inv = await apModel.getInvoiceById(item?.invoiceId);
        if (inv) {
          loadedInvoices.set(item.invoiceId, inv);
          const rate =
            String(inv.currencyCode || 'CNY').toUpperCase() === 'CNY'
              ? 1
              : Number(inv.exchangeRate || 1);
          const baseAmt = Math.round((Number(item.amount) || 0) * rate * 100) / 100;
          const itemApprovalId = Number(item.approvalId || req.body.approvalId || 0) || null;
          const group = supplierBatchTotals.get(inv.supplierId) || {
            supplierId: inv.supplierId,
            totalBaseAmount: 0,
            invoiceIds: [],
            approvalIds: new Set(),
            hasMissingApproval: false,
            approvalId: null,
            verifiedBatchApprovalId: null,
            firstPaymentId: null,
          };
          if (itemApprovalId) group.approvalIds.add(itemApprovalId);
          else group.hasMissingApproval = true;
          group.totalBaseAmount = Math.round((group.totalBaseAmount + baseAmt) * 100) / 100;
          group.invoiceIds.push(Number(item.invoiceId));
          supplierBatchTotals.set(inv.supplierId, group);
        }
      }
      for (const group of supplierBatchTotals.values()) {
        if (group.invoiceIds.length > 1) {
          if (
            group.approvalIds.size > 1 ||
            (group.approvalIds.size === 1 && group.hasMissingApproval && !req.body.approvalId)
          ) {
            throw Object.assign(
              new Error('同一供应商多笔批量付款必须绑定同一批次付款审批单，不能混用或部分缺省审批'),
              { statusCode: 400, code: 'PAYMENT_APPROVAL_MISMATCH' }
            );
          }
          group.approvalId = group.approvalIds.size === 1 ? [...group.approvalIds][0] : null;
          const batchApproval = await PaymentApprovalGuard.assertPayable({
            connection,
            supplierId: group.supplierId,
            amount: group.totalBaseAmount,
            approvalId: group.approvalId,
            invoiceIds: group.invoiceIds,
          });
          if (batchApproval?.required && batchApproval?.approvalId) {
            if (!atomic) {
              throw Object.assign(
                new Error('需要大额批次审批的同一供应商批量付款必须以原子事务模式提交'),
                { statusCode: 400, code: 'PAYMENT_APPROVAL_ATOMIC_REQUIRED' }
              );
            }
            group.verifiedBatchApprovalId = batchApproval.approvalId;
          }
        }
      }

      for (const item of payments) {
        const processSingleItem = async () => {
          const invoice = loadedInvoices.get(item.invoiceId) || (await apModel.getInvoiceById(item.invoiceId));
          if (!invoice) {
            throw new Error('发票不存在或已被删除');
          }
          if (!SETTLEMENT_ELIGIBLE_STATUSES.includes(invoice.status)) {
            throw new Error(
              `发票 ${invoice.invoiceNumber || item.invoiceId} 当前状态为"${invoice.status}"，不能直接付款`
            );
          }

          const line = parseSettlementLine({
            amount: item.amount,
            discount_amount: item.discountAmount ?? 0,
          });
          assertWithinBalance(
            line.settlementCents,
            toCents(invoice.balanceAmount || invoice.balance || 0),
            `发票 ${invoice.invoiceNumber || item.invoiceId} 付款核销金额`
          );

          const paymentNumber = await CodeGeneratorService.nextCode(
            'ap_payment',
            atomic ? connection : null
          );

          const supplierGroup = supplierBatchTotals.get(invoice.supplierId);
          const batchVerifiedApprovalId = supplierGroup?.verifiedBatchApprovalId || null;
          const paymentData = {
            payment_number: paymentNumber,
            supplier_id: invoice.supplierId,
            supplier_name: invoice.supplierName,
            payment_date: normalizedPaymentDate,
            total_amount: item.amount,
            currency_code: invoice.currencyCode || 'CNY',
            exchange_rate: invoice.exchangeRate ?? 1,
            payment_method: paymentMethod,
            bank_account_id: bankAccountId,
            notes: notes || `批量付款 - ${batchNumber}`,
            created_by: createdBy,
            approval_id: batchVerifiedApprovalId || item.approvalId || req.body.approvalId || null,
            ...(batchVerifiedApprovalId ? { _batchApprovalVerified: true } : {}),
          };

          const paymentItems = [
            {
              invoice_id: item.invoiceId,
              amount: item.amount,
              discount_amount: item.discountAmount ?? 0,
            },
          ];

          const paymentId = await apModel.createPayment(
            paymentData,
            paymentItems,
            atomic ? connection : null
          );
          if (supplierGroup && !supplierGroup.firstPaymentId) {
            supplierGroup.firstPaymentId = paymentId;
          }

          results.push({
            invoiceId: item.invoiceId,
            paymentId,
            success: true,
          });
        };

        if (atomic) {
          await processSingleItem();
        } else {
          try {
            await processSingleItem();
          } catch (itemError) {
            logger.warn('[批量付款] 非原子模式下单笔失败:', {
              invoiceId: item?.invoiceId,
              error: itemError.message,
            });
            errors.push({
              invoiceId: item?.invoiceId,
              success: false,
              error: itemError.message || '付款失败',
            });
          }
        }
      }

      if (atomic) {
        for (const group of supplierBatchTotals.values()) {
          if (group.verifiedBatchApprovalId && group.firstPaymentId) {
            const [consumeResult] = await connection.execute(
              `UPDATE finance_payment_approvals
               SET status = 'used', used_at = NOW(), payment_id = ?
               WHERE id = ? AND status = 'approved' AND used_at IS NULL`,
              [group.firstPaymentId, group.verifiedBatchApprovalId]
            );
            if (!consumeResult || consumeResult.affectedRows !== 1) {
              throw Object.assign(
                new Error('付款审批单已被使用或状态已变更，请刷新后重试'),
                { statusCode: 400, code: 'PAYMENT_APPROVAL_CONSUME_FAILED' }
              );
            }
          }
        }
        await connection.commit();
      } else if (results.length === 0 && errors.length > 0) {
        return ResponseHandler.error(
          res,
          errors[0].error || '批量付款失败',
          'VALIDATION_ERROR',
          400,
          {
            batchNumber,
            atomic,
            successCount: 0,
            errorCount: errors.length,
            results,
            errors,
          }
        );
      }

      if (results.length > 0) {
        await financeCache.invalidateAging('ap');
      }

      return ResponseHandler.success(
        res,
        {
          batchNumber,
          atomic,
          successCount: results.length,
          errorCount: errors.length,
          results,
          errors,
        },
        errors.length > 0
          ? `批量付款部分完成: 成功 ${results.length} 笔，失败 ${errors.length} 笔`
          : `批量付款完成: 成功 ${results.length} 笔`
      );
    } catch (error) {
      if (atomic) {
        await connection.rollback();
      }
      logger.error('批量付款失败:', error);
      return ResponseHandler.error(
        res,
        error.message || '批量付款失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  } catch (error) {
    logger.error('批量付款失败:', error);
    return ResponseHandler.error(res, '批量付款失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

module.exports = {
  batchPayments,
};
