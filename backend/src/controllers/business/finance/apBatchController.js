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

    const batchNumber = await CodeGeneratorService.nextCode('ap_payment_batch');
    const results = [];
    const errors = [];

    if (atomic) {
      await connection.beginTransaction();
    }

    try {
      for (const item of payments) {
        const processSingleItem = async () => {
          const invoice = await apModel.getInvoiceById(item.invoiceId);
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

          const paymentData = {
            payment_number: paymentNumber,
            supplier_id: invoice.supplierId,
            supplier_name: invoice.supplierName,
            payment_date: paymentDate,
            total_amount: item.amount,
            payment_method: paymentMethod,
            bank_account_id: bankAccountId,
            notes: notes || `批量付款 - ${batchNumber}`,
            created_by: createdBy,
            approval_id: item.approvalId || req.body.approvalId || null,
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
