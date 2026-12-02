jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn().mockResolvedValue([[]]) } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/NotificationService', () => ({ notifyByPermissions: jest.fn() }));

const fs = require('node:fs');
const path = require('node:path');
const db = require('../../src/config/db');
const InventoryAlertService = require('../../src/services/business/InventoryAlertService');
const ScheduledTaskService = require('../../src/services/business/ScheduledTaskService');
const businessRulesConfig = require('../../src/config/businessRulesConfig');

describe('low-stock auto purchase requisition retirement', () => {
  afterEach(() => {
    ScheduledTaskService.stopAllTasks();
  });

  test('ScheduledTaskService does not schedule or expose low-stock auto requisition tasks', () => {
    expect(ScheduledTaskService.scheduleLowStockAlertCheck).toBeUndefined();
    expect(ScheduledTaskService.executeLowStockAlertManually).toBeUndefined();

    ScheduledTaskService.startAllTasks();
    const status = ScheduledTaskService.getTaskStatus();
    expect(status.lowStockAlertCheck).toBeUndefined();
  });

  test('InventoryAlertService retains stock/expiry alerts without auto-creating purchase requisitions', () => {
    expect(InventoryAlertService.checkLowStockAndCreateRequisition).toBeUndefined();
    expect(InventoryAlertService.sendLowStockNotification).toBeUndefined();
    expect(typeof InventoryAlertService.checkBatchExpiry).toBe('function');
    expect(typeof InventoryAlertService.checkStockAfterChange).toBe('function');
  });

  test('businessRulesConfig removes and strips legacy autoCreatePR setting', async () => {
    expect(businessRulesConfig.DEFAULT_BUSINESS_RULES.purchase.autoCreatePR).toBeUndefined();
    businessRulesConfig.clearCache();
    db.pool.execute.mockResolvedValueOnce([
      [{ value: JSON.stringify({ purchase: { autoCreatePR: true, leadTimeDays: 12 } }) }],
    ]);

    const purchaseRules = await businessRulesConfig.getModuleRules('purchase');
    expect(purchaseRules.autoCreatePR).toBeUndefined();
    expect(purchaseRules.leadTimeDays).toBe(12);
  });

  test('inventory routes no longer register low-stock auto requisition endpoints', () => {
    const routeSrc = fs.readFileSync(
      path.join(__dirname, '../../src/routes/inventory.js'),
      'utf8'
    );
    expect(routeSrc).not.toContain('/alerts/low-stock/auto-requisition');
    expect(routeSrc).not.toContain('/alerts/low-stock/check');
    expect(routeSrc).toContain('/alerts/batch-expiry/check');
  });
});
