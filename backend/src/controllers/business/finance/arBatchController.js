/**
 * AR 批量收款
 * 默认原子事务：任一失败整批回滚
 */

const arModel = require('../../../models/ar');
const db = require('../../../config/db');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const CodeGeneratorService = require('../../../services/business/CodeGeneratorService');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { isValidDateOnly } = require('../../../utils/dateOnly');
const { currentDateString } = require('../../../models/finance/helpers');
const financeCache = require('../../../utils/finance/financeCache');
const {
  SETTLEMENT_ELIGIBLE_STATUSES,
  parseSettlementLine,
  assertWithinBalance,
  toCents,
} = require('../../../utils/finance/settlementMath');

/**
 * 批量收款
 * POST /finance/ar/receipts/batch
 * body.atomic !== false 时整批同一事务
 */
const batchReceipts = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { receipts, receiptDate, paymentMethod, bankAccountId, notes } = req.body;
    const createdBy = getAuthenticatedUserId(req);
    const atomic = req.body?.atomic !== false;

    if (!receipts || !Array.isArray(receipts) || receipts.length === 0) {
      return ResponseHandler.error(res, '请提供收款明细', 'VALIDATION_ERROR', 400);
    }

    if (
      !(await ScopeGuard.denyUnlessAllAccess(
        res,
        connection,
        req,
        'ar_invoice',
        receipts.map((item) => item?.invoiceId),
        '批量收款包含无权访问或不存在的发票'
      ))
    )
      return;

    const normalizedReceiptDate =
      receiptDate === undefined || receiptDate === null || receiptDate === ''
        ? currentDateString()
        : String(receiptDate).slice(0, 10);
    if (!isValidDateOnly(normalizedReceiptDate)) {
      return ResponseHandler.error(
        res,
        '请提供有效的收款日期（YYYY-MM-DD）',
        'VALIDATION_ERROR',
        400
      );
    }

    const batchNumber = await CodeGeneratorService.nextCode('ar_receipt_batch');
    const results = [];
    const errors = [];

    if (atomic) {
      await connection.beginTransaction();
    }

    try {
      for (const item of receipts) {
        const processSingleItem = async () => {
          const invoice = await arModel.getInvoiceById(item.invoiceId);
          if (!invoice) {
            throw new Error('发票不存在或已被删除');
          }
          if (!SETTLEMENT_ELIGIBLE_STATUSES.includes(invoice.status)) {
            throw new Error(
              `发票 ${invoice.invoiceNumber || item.invoiceId} 当前状态为"${invoice.status}"，不能直接收款`
            );
          }

          const line = parseSettlementLine({
            amount: item.amount,
            discount_amount: item.discountAmount ?? 0,
          });
          assertWithinBalance(
            line.settlementCents,
            toCents(invoice.balanceAmount || invoice.balance || 0),
            `发票 ${invoice.invoiceNumber || item.invoiceId} 收款核销金额`
          );

          const receiptNumber = await CodeGeneratorService.nextCode(
            'ar_receipt',
            atomic ? connection : null
          );

          const receiptData = {
            receipt_number: receiptNumber,
            customer_id: invoice.customerId,
            customer_name: invoice.customerName,
            receipt_date: normalizedReceiptDate,
            total_amount: item.amount,
            currency_code: invoice.currencyCode || 'CNY',
            exchange_rate: invoice.exchangeRate ?? 1,
            payment_method: paymentMethod,
            bank_account_id: bankAccountId,
            notes: notes || `批量收款 - ${batchNumber}`,
            created_by: createdBy,
          };

          const receiptItems = [
            {
              invoice_id: item.invoiceId,
              amount: item.amount,
              discount_amount: item.discountAmount ?? 0,
            },
          ];

          const receiptId = await arModel.createReceipt(
            receiptData,
            receiptItems,
            atomic ? connection : null
          );

          results.push({
            invoiceId: item.invoiceId,
            receiptId,
            success: true,
          });
        };

        if (atomic) {
          await processSingleItem();
        } else {
          try {
            await processSingleItem();
          } catch (itemError) {
            logger.warn('[批量收款] 非原子模式下单笔失败:', {
              invoiceId: item?.invoiceId,
              error: itemError.message,
            });
            errors.push({
              invoiceId: item?.invoiceId,
              success: false,
              error: itemError.message || '收款失败',
            });
          }
        }
      }

      if (atomic) {
        await connection.commit();
      } else if (results.length === 0 && errors.length > 0) {
        return ResponseHandler.error(
          res,
          errors[0].error || '批量收款失败',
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
        await financeCache.invalidateAging('ar');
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
          ? `批量收款部分完成: 成功 ${results.length} 笔，失败 ${errors.length} 笔`
          : `批量收款完成: 成功 ${results.length} 笔`
      );
    } catch (error) {
      if (atomic) {
        await connection.rollback();
      }
      logger.error('批量收款失败:', error);
      return ResponseHandler.error(
        res,
        error.message || '批量收款失败',
        'VALIDATION_ERROR',
        400,
        error
      );
    }
  } catch (error) {
    logger.error('批量收款失败:', error);
    return ResponseHandler.error(res, '批量收款失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

module.exports = {
  batchReceipts,
};
