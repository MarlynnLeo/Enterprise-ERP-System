'use strict';
const db = require('../../../config/db');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const CreditNoteRefundService = require('../../../services/finance/CreditNoteRefundService');
const CounterpartyOffsetService = require('../../../services/finance/CounterpartyOffsetService');
const financeCache = require('../../../utils/finance/financeCache');

const refund = (kind) => async (req, res) => {
  try {
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        db.pool,
        req,
        `${kind}_invoice`,
        req.body.invoiceId,
        '无权操作该红字发票'
      ))
    )
      return;
    const result = await CreditNoteRefundService.create(
      kind,
      req.body,
      getAuthenticatedUserId(req)
    );
    await financeCache.invalidateAging(kind);
    return ResponseHandler.success(
      res,
      result,
      '退款已登记，银行流水及凭证已生成',
      result.replayed ? 200 : 201
    );
  } catch (error) {
    return ResponseHandler.error(res, error.message || '退款登记失败', 'VALIDATION_ERROR', 400);
  }
};
const RedLetterTaxService = require('../../../services/finance/RedLetterTaxService');
const redLetter = (action) => async (req, res) => {
  try {
    const data = action === 'originals' ? req.query : req.body;
    if (!['ar', 'ap'].includes(data.kind))
      return ResponseHandler.error(res, '发票类型无效', 'VALIDATION_ERROR', 400);
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        db.pool,
        req,
        `${data.kind}_invoice`,
        data.invoiceId,
        '无权操作该红字发票'
      ))
    )
      return;
    const result =
      action === 'originals'
        ? await RedLetterTaxService.originals(data.kind, data.invoiceId)
        : await RedLetterTaxService.create(data, getAuthenticatedUserId(req));
    if (action !== 'originals') {
      await financeCache.invalidateAging(data.kind);
    }
    return ResponseHandler.success(
      res,
      result,
      '操作成功',
      action === 'originals' || result.replayed ? 200 : 201
    );
  } catch (error) {
    return ResponseHandler.error(res, error.message || '红字税票操作失败', 'VALIDATION_ERROR', 400);
  }
};
const offsetTargets = (kind) => async (req, res) => {
  try {
    const creditInvoiceId = req.query.creditInvoiceId ?? req.query.invoiceId;
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        db.pool,
        req,
        `${kind}_invoice`,
        creditInvoiceId,
        '无权查看该红字发票可冲抵单据'
      ))
    )
      return;
    const list = await CounterpartyOffsetService.getOffsetTargets(kind, creditInvoiceId);
    return ResponseHandler.success(res, list, '获取可冲抵蓝字发票成功');
  } catch (error) {
    return ResponseHandler.error(res, error.message || '获取可冲抵发票失败', 'VALIDATION_ERROR', 400);
  }
};

const offsetCreditNote = (kind) => async (req, res) => {
  try {
    const creditInvoiceId = req.body.creditInvoiceId ?? req.body.invoiceId;
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        db.pool,
        req,
        `${kind}_invoice`,
        creditInvoiceId,
        '无权操作该红字发票'
      ))
    )
      return;
    const result = await CounterpartyOffsetService.offsetCreditNote(
      kind,
      req.body,
      getAuthenticatedUserId(req)
    );
    await financeCache.invalidateAging(kind);
    return ResponseHandler.success(res, result, '红蓝发票内部对冲核销完成', 201);
  } catch (error) {
    return ResponseHandler.error(res, error.message || '红蓝发票对冲失败', 'VALIDATION_ERROR', 400);
  }
};

const listAdvances = (kind) => async (req, res) => {
  try {
    const list = await CounterpartyOffsetService.listAdvances(kind, req.query);
    return ResponseHandler.success(res, list, '获取预收/预付列表成功');
  } catch (error) {
    return ResponseHandler.error(res, error.message || '获取预收/预付列表失败', 'VALIDATION_ERROR', 400);
  }
};

const createAdvance = (kind) => async (req, res) => {
  try {
    const result = await CounterpartyOffsetService.createAdvance(
      kind,
      req.body,
      getAuthenticatedUserId(req)
    );
    await financeCache.invalidateAging(kind);
    return ResponseHandler.success(
      res,
      result,
      kind === 'ar' ? '预收款已登记并生成记账凭证' : '预付款已登记并生成记账凭证',
      201
    );
  } catch (error) {
    return ResponseHandler.error(res, error.message || '预收/预付登记失败', 'VALIDATION_ERROR', 400);
  }
};

const applyAdvance = (kind) => async (req, res) => {
  try {
    const result = await CounterpartyOffsetService.applyAdvanceToInvoice(
      kind,
      req.params.id,
      req.body,
      getAuthenticatedUserId(req)
    );
    await financeCache.invalidateAging(kind);
    return ResponseHandler.success(
      res,
      result,
      kind === 'ar' ? '预收冲应收核销完成' : '预付冲应付核销完成',
      201
    );
  } catch (error) {
    return ResponseHandler.error(res, error.message || '预收/预付核销失败', 'VALIDATION_ERROR', 400);
  }
};

const reconciliationStatement = (kind) => async (req, res) => {
  try {
    const result = await CounterpartyOffsetService.getReconciliationStatement(kind, req.query);
    return ResponseHandler.success(res, result, '生成往来对账单成功');
  } catch (error) {
    return ResponseHandler.error(res, error.message || '生成往来对账单失败', 'VALIDATION_ERROR', 400);
  }
};

module.exports = {
  refundAR: refund('ar'),
  refundAP: refund('ap'),
  redLetterOriginals: redLetter('originals'),
  createRedLetter: redLetter('create'),
  offsetTargetsAR: offsetTargets('ar'),
  offsetTargetsAP: offsetTargets('ap'),
  offsetCreditNoteAR: offsetCreditNote('ar'),
  offsetCreditNoteAP: offsetCreditNote('ap'),
  listAdvancesAR: listAdvances('ar'),
  listAdvancesAP: listAdvances('ap'),
  createAdvanceAR: createAdvance('ar'),
  createAdvanceAP: createAdvance('ap'),
  applyAdvanceAR: applyAdvance('ar'),
  applyAdvanceAP: applyAdvance('ap'),
  statementAR: reconciliationStatement('ar'),
  statementAP: reconciliationStatement('ap'),
};
