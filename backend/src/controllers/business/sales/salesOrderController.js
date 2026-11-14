const queryController = require('./order/queryController');
const mutationController = require('./order/mutationController');
const lockAndImportController = require('./order/lockAndImportController');

module.exports = {
  getSalesOrderOperators: queryController.getSalesOrderOperators,
  getSalesOrders: queryController.getSalesOrders,
  getSalesOrderStatistics: queryController.getSalesOrderStatistics,
  getSalesOrder: queryController.getSalesOrder,
  updateOrderStatus: mutationController.updateOrderStatus,
  createSalesOrder: mutationController.createSalesOrder,
  updateSalesOrder: mutationController.updateSalesOrder,
  deleteSalesOrder: mutationController.deleteSalesOrder,
  lockOrder: lockAndImportController.lockOrder,
  unlockOrder: lockAndImportController.unlockOrder,
  getOrderLockStatus: lockAndImportController.getOrderLockStatus,
  exportOrders: lockAndImportController.exportOrders,
  importOrders: lockAndImportController.importOrders,
  downloadOrderTemplate: lockAndImportController.downloadOrderTemplate,
  getOrderUnshippedItems: queryController.getOrderUnshippedItems,
};
