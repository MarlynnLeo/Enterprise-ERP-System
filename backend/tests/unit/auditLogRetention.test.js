/* global beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: {
    execute: jest.fn(),
    query: jest.fn(),
  },
}));

jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const { pool } = require('../../src/config/db');
const ScheduledTaskService = require('../../src/services/business/ScheduledTaskService');

describe('ScheduledTaskService.executeAuditLogRetention', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('deletes expired ACTIVITY heartbeat logs in bounded batches until exhausted', async () => {
    pool.execute
      .mockResolvedValueOnce([{ affectedRows: 5000 }])
      .mockResolvedValueOnce([{ affectedRows: 120 }]);

    const result = await ScheduledTaskService.executeAuditLogRetention(90, 5000, 10);

    expect(pool.execute).toHaveBeenCalledTimes(2);
    const [sql, params] = pool.execute.mock.calls[0];
    expect(sql).toContain("WHERE action = 'ACTIVITY' AND created_at < ?");
    expect(sql).toContain('LIMIT 5000');
    expect(params[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(result).toMatchObject({ deletedTotal: 5120, batches: 2 });
  });

  test('stops at maxBatches even when full batches keep deleting', async () => {
    pool.execute.mockResolvedValue([{ affectedRows: 100 }]);

    const result = await ScheduledTaskService.executeAuditLogRetention(30, 100, 3);

    expect(pool.execute).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({ deletedTotal: 300, batches: 3 });
  });
});
