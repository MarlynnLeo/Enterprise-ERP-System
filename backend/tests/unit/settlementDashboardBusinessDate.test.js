jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({}));
jest.mock('../../src/config/accountingConfig', () => ({ accountingConfig: {} }));
jest.mock('../../src/config/financeConfig', () => ({ financeConfig: {} }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({}));
jest.mock('../../src/services/finance/VoucherReversalService', () => ({}));
jest.mock('../../src/services/finance/SettlementCashService', () => ({}));
jest.mock('../../src/utils/dateUtils', () => ({
  ...jest.requireActual('../../src/utils/dateUtils'),
  currentDateString: jest.fn(() => '2026-10-25'),
}));

const db = require('../../src/config/db');
const ar = require('../../src/models/ar');
const ap = require('../../src/models/ap');

test.each([['ar', ar], ['ap', ap]])(
  '%s settlement dashboard displays the business date before UTC midnight',
  async (side, model) => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-24T18:00:00.000Z'));
    db.pool.execute.mockResolvedValue([[]]);
    try {
      const result = await model.getSettlementDashboard();
      expect(result.side).toBe(side);
      expect(result.asOf).toBe('2026-10-25');
    } finally {
      jest.useRealTimers();
      jest.clearAllMocks();
    }
  }
);
