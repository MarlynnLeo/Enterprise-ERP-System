const shared = require('./ledger/shared');
const transactionController = require('./ledger/transactionController');
const exportController = require('./ledger/exportController');
const reportAndPeriodController = require('./ledger/reportAndPeriodController');
const ledgerQueryController = require('./ledger/ledgerQueryController');

module.exports = {
  _insertInventoryLedgerLocal: shared._insertInventoryLedgerLocal,
  _getStockStatistics: shared._getStockStatistics,
  getTransactionList: transactionController.getTransactionList,
  getTransactionStats: transactionController.getTransactionStats,
  exportInventoryReport: exportController.exportInventoryReport,
  exportTransactionReport: exportController.exportTransactionReport,
  getInventoryReport: reportAndPeriodController.getInventoryReport,
  calculatePeriodInventory: reportAndPeriodController.calculatePeriodInventory,
  getInventoryLedger: ledgerQueryController.getInventoryLedger,
  getMaterialLedger: ledgerQueryController.getMaterialLedger,
  getMovements: ledgerQueryController.getMovements,
};
