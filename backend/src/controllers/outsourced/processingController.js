const shared = require('./processing/shared');
const orderController = require('./processing/orderController');
const receiptQueryController = require('./processing/receiptQueryController');
const receiptMutationController = require('./processing/receiptMutationController');

module.exports = {
  getOutsourcedSupplierOptions: orderController.getOutsourcedSupplierOptions,
  getOutsourcedMaterialOptions: orderController.getOutsourcedMaterialOptions,
  getOutsourcedReceiptWarehouseOptions: receiptQueryController.getOutsourcedReceiptWarehouseOptions,
  getOutsourcedReceiptProcessingOptions:
    receiptQueryController.getOutsourcedReceiptProcessingOptions,
  getOutsourcedReceiptProcessingDetail: receiptQueryController.getOutsourcedReceiptProcessingDetail,
  getProcessings: orderController.getProcessings,
  getProcessing: orderController.getProcessing,
  createProcessing: orderController.createProcessing,
  updateProcessing: orderController.updateProcessing,
  deleteProcessing: orderController.deleteProcessing,
  updateProcessingStatus: orderController.updateProcessingStatus,
  getReceipts: receiptQueryController.getReceipts,
  getReceipt: receiptQueryController.getReceipt,
  receiveReceiptWithInspection: receiptQueryController.receiveReceiptWithInspection,
  createReceipt: receiptMutationController.createReceipt,
  updateReceipt: receiptMutationController.updateReceipt,
  updateReceiptStatus: receiptMutationController.updateReceiptStatus,
  PROCESSING_STATUS_TRANSITIONS: shared.PROCESSING_STATUS_TRANSITIONS,
  RECEIPT_STATUS_TRANSITIONS: shared.RECEIPT_STATUS_TRANSITIONS,
  classifyStatusUpdateError: shared.classifyStatusUpdateError,
  normalizeReceiptItems: shared.normalizeReceiptItems,
  validateReceiptItems: shared.validateReceiptItems,
  getProcessingValidationError: shared.getProcessingValidationError,
  validateProcessingReferences: shared.validateProcessingReferences,
  getIncompleteReceiptProductCount: shared.getIncompleteReceiptProductCount,
  getMaterialWarehouseContext: shared.getMaterialWarehouseContext,
  resolveReceiptItemsForPosting: shared.resolveReceiptItemsForPosting,
};
