const { EventEmitter } = require('events');
const {
  createDashboardRealtimeNotifier,
  resolveAffectedDashboardDomains,
} = require('../../src/middleware/dashboardRealtimeNotifier');

describe('dashboardRealtimeNotifier middleware', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('maps API mutation routes to affected dashboard domains and skips read-only POST actions', () => {
    expect(resolveAffectedDashboardDomains('/api/inventory/transactions')).toEqual(
      expect.arrayContaining(['inventory', 'production', 'purchase', 'sales', 'finance'])
    );
    expect(resolveAffectedDashboardDomains('/api/quality/inspections/12')).toEqual([
      'quality',
      'production',
    ]);
    expect(resolveAffectedDashboardDomains('/api/finance/receipts')).toEqual(['finance']);
    expect(resolveAffectedDashboardDomains('/api/production/tasks/export')).toEqual([]);
    expect(resolveAffectedDashboardDomains('/api/auth/login')).toEqual([]);
  });

  test('debounces concurrent successful mutations and ignores GET or failed responses', () => {
    jest.useFakeTimers();
    const emit = jest.fn();
    const notifier = createDashboardRealtimeNotifier({
      debounceMs: 300,
      getSocketServer: () => ({ emit }),
    });

    const sendRequest = (method, originalUrl, statusCode) => {
      const res = new EventEmitter();
      res.statusCode = statusCode;
      const next = jest.fn();
      notifier({ method, originalUrl }, res, next);
      expect(next).toHaveBeenCalledTimes(1);
      res.emit('finish');
    };

    sendRequest('GET', '/api/production/tasks', 200);
    sendRequest('POST', '/api/quality/inspections', 400);
    expect(emit).not.toHaveBeenCalled();

    sendRequest('POST', '/api/quality/inspections', 201);
    sendRequest('PUT', '/api/finance/vouchers/5', 200);
    expect(emit).not.toHaveBeenCalled();

    jest.advanceTimersByTime(300);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      'dataoverview:updated',
      expect.objectContaining({
        domains: expect.arrayContaining(['quality', 'production', 'finance']),
        timestamp: expect.any(Number),
      })
    );

    notifier.clearPending();
  });
});
