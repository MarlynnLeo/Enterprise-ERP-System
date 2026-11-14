const sharedMethods = require('./financeIntegration/sharedMethods');
const arMethods = require('./financeIntegration/arMethods');
const apMethods = require('./financeIntegration/apMethods');
const costAndTaxMethods = require('./financeIntegration/costAndTaxMethods');
const exchangeAndOutsourcedMethods = require('./financeIntegration/exchangeAndOutsourcedMethods');

class FinanceIntegrationService {
  static async requireApprovedInventoryPosting(connection, sourceType, sourceNo, sourceId = null) {
    return sharedMethods.requireApprovedInventoryPosting.call(
      this,
      connection,
      sourceType,
      sourceNo,
      sourceId
    );
  }

  static formatMaterialLabel(item) {
    return sharedMethods.formatMaterialLabel.call(this, item);
  }

  static resolveTaxAmount(baseAmount, explicitTaxAmount, taxRate) {
    return sharedMethods.resolveTaxAmount.call(this, baseAmount, explicitTaxAmount, taxRate);
  }

  static parsePaymentTermDays(raw, fallback = 30) {
    return sharedMethods.parsePaymentTermDays.call(this, raw, fallback);
  }

  static async resolvePartyPaymentTermDays(connection, options = {}) {
    return sharedMethods.resolvePartyPaymentTermDays.call(this, connection, options);
  }

  static formatPaymentTermsText(days) {
    return sharedMethods.formatPaymentTermsText.call(this, days);
  }

  static assertMoneyMatches(actual, expected, label) {
    return sharedMethods.assertMoneyMatches.call(this, actual, expected, label);
  }

  static async resolveAccountIds(keys) {
    return sharedMethods.resolveAccountIds.call(this, keys);
  }

  static async validateRequiredConfigs(keys) {
    return sharedMethods.validateRequiredConfigs.call(this, keys);
  }

  static async getAccountIdByKey(key) {
    return sharedMethods.getAccountIdByKey.call(this, key);
  }

  static async getCurrentPeriod(connection, date = null) {
    return sharedMethods.getCurrentPeriod.call(this, connection, date);
  }

  static async loadConfigurations() {
    return sharedMethods.loadConfigurations.call(this);
  }

  static async generateInvoiceNumber(prefix, connection) {
    return sharedMethods.generateInvoiceNumber.call(this, prefix, connection);
  }

  static async generateTaxInvoiceNumber(connection) {
    return sharedMethods.generateTaxInvoiceNumber.call(this, connection);
  }

  static async findExistingInvoiceBySource(
    connection,
    tableName,
    sourceType,
    sourceId,
    options = {}
  ) {
    return sharedMethods.findExistingInvoiceBySource.call(
      this,
      connection,
      tableName,
      sourceType,
      sourceId,
      options
    );
  }

  static async releaseInvoiceSourceOnCancel(connection, tableName, invoiceId) {
    return sharedMethods.releaseInvoiceSourceOnCancel.call(this, connection, tableName, invoiceId);
  }

  static async releaseStaleInactiveSource(connection, tableName, sourceType, sourceId) {
    return sharedMethods.releaseStaleInactiveSource.call(
      this,
      connection,
      tableName,
      sourceType,
      sourceId
    );
  }

  static async findExistingTaxInvoice(connection, relatedDocumentType, relatedDocumentId) {
    return sharedMethods.findExistingTaxInvoice.call(
      this,
      connection,
      relatedDocumentType,
      relatedDocumentId
    );
  }

  static async lockSourceDocument(connection, tableName, sourceId) {
    return sharedMethods.lockSourceDocument.call(this, connection, tableName, sourceId);
  }

  static async findExistingActiveGlEntry(connection, documentType, documentNumber) {
    return sharedMethods.findExistingActiveGlEntry.call(
      this,
      connection,
      documentType,
      documentNumber
    );
  }

  static async getMaterialCostById(connection, materialIds) {
    return sharedMethods.getMaterialCostById.call(this, connection, materialIds);
  }

  static async getOutsourcedIssueCost(connection, processingNo) {
    return sharedMethods.getOutsourcedIssueCost.call(this, connection, processingNo);
  }

  static async getOutsourcedReceiptCostAllocation(connection, receipt, items) {
    return sharedMethods.getOutsourcedReceiptCostAllocation.call(this, connection, receipt, items);
  }

  static async refreshSalesOrderInvoiceStatus(connection, orderId) {
    return sharedMethods.refreshSalesOrderInvoiceStatus.call(this, connection, orderId);
  }

  static async generateARInvoiceFromSalesOutbound(
    outboundData,
    salesOrders = [],
    userId = null,
    options = {}
  ) {
    return arMethods.generateARInvoiceFromSalesOutbound.call(
      this,
      outboundData,
      salesOrders,
      userId,
      options
    );
  }

  static async generateARInvoiceFromSalesOrder(salesOrder, userId = null, options = {}) {
    return arMethods.generateARInvoiceFromSalesOrder.call(this, salesOrder, userId, options);
  }

  static async generateARCreditNoteFromSalesReturn(salesReturn, options = {}) {
    return arMethods.generateARCreditNoteFromSalesReturn.call(this, salesReturn, options);
  }

  static async generateAPInvoiceFromPurchaseReceipt(purchaseReceipt, userId = null, options = {}) {
    return apMethods.generateAPInvoiceFromPurchaseReceipt.call(
      this,
      purchaseReceipt,
      userId,
      options
    );
  }

  static async generateAPInvoiceFromPurchaseOrder(purchaseOrder, userId = null, options = {}) {
    return apMethods.generateAPInvoiceFromPurchaseOrder.call(this, purchaseOrder, userId, options);
  }

  static async generateAPCreditNoteFromPurchaseReturn(purchaseReturn, externalConn = null) {
    return apMethods.generateAPCreditNoteFromPurchaseReturn.call(
      this,
      purchaseReturn,
      externalConn
    );
  }

  static async generateCostEntryFromSalesOutbound(salesOutbound, _userId = null, options = {}) {
    return costAndTaxMethods.generateCostEntryFromSalesOutbound.call(
      this,
      salesOutbound,
      _userId,
      options
    );
  }

  static async generateOutputTaxInvoiceFromSalesOutbound(
    salesOutbound,
    userId = null,
    options = {}
  ) {
    return costAndTaxMethods.generateOutputTaxInvoiceFromSalesOutbound.call(
      this,
      salesOutbound,
      userId,
      options
    );
  }

  static async generateInputTaxInvoiceFromPurchaseReceipt(
    purchaseReceipt,
    userId = null,
    options = {}
  ) {
    return costAndTaxMethods.generateInputTaxInvoiceFromPurchaseReceipt.call(
      this,
      purchaseReceipt,
      userId,
      options
    );
  }

  static async generateExchangeDifferenceEntry(salesExchange) {
    return exchangeAndOutsourcedMethods.generateExchangeDifferenceEntry.call(this, salesExchange);
  }

  static async generateOutsourcedIssueEntry(
    processing,
    materials,
    externalConnection = null,
    options = {}
  ) {
    return exchangeAndOutsourcedMethods.generateOutsourcedIssueEntry.call(
      this,
      processing,
      materials,
      externalConnection,
      options
    );
  }

  static async generateOutsourcedReceiptEntry(
    receipt,
    items,
    externalConnection = null,
    options = {}
  ) {
    if (String(receipt?.status || '').trim() === 'cancelled') {
      return { success: true, skipped: true, message: '委外入库单已取消，跳过生成凭证' };
    }
    return exchangeAndOutsourcedMethods.generateOutsourcedReceiptEntry.call(
      this,
      receipt,
      items,
      externalConnection,
      options
    );
  }
}

module.exports = FinanceIntegrationService;
