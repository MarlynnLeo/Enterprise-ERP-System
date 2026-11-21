const {
  DATA_YEAR_ROUTE_MODES,
  parseDataYear,
  buildDataYearBounds,
  normalizeScopePath,
  hasExplicitTimeFilter,
  buildDateRangeSql,
  dataYearScopeMiddleware,
} = require('../../src/middleware/dataYearScope');
const { createCorsOptions } = require('../../src/config/cors');

function createMockRes() {
  const headers = {};
  return {
    headers,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
  };
}

describe('dataYearScope middleware & helpers', () => {
  describe('parseDataYear & buildDataYearBounds', () => {
    it('parses valid 4-digit years and rejects invalid or all values', () => {
      expect(parseDataYear('2026')).toBe(2026);
      expect(parseDataYear(2021)).toBe(2021);
      expect(parseDataYear(' 2025 ')).toBe(2025);
      expect(parseDataYear('all')).toBeNull();
      expect(parseDataYear('ALL')).toBeNull();
      expect(parseDataYear('')).toBeNull();
      expect(parseDataYear(null)).toBeNull();
      expect(parseDataYear(undefined)).toBeNull();
      expect(parseDataYear('1999')).toBeNull();
      expect(parseDataYear('2101')).toBeNull();
      expect(parseDataYear('2026-01-01')).toBeNull();
    });

    it('builds exact year calendar bounds', () => {
      expect(buildDataYearBounds('2026')).toEqual({
        year: 2026,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        nextYearStart: '2027-01-01',
        startDateTime: '2026-01-01 00:00:00',
        endDateTime: '2027-01-01 00:00:00',
        startMonth: '2026-01',
        endMonth: '2026-12',
      });
      expect(buildDataYearBounds('all')).toBeNull();
    });
  });

  describe('normalizeScopePath & hasExplicitTimeFilter', () => {
    it('strips /api prefix, query string, duplicate slashes, and trailing slash', () => {
      expect(normalizeScopePath('/api/purchase/orders?page=1')).toBe('/purchase/orders');
      expect(normalizeScopePath('/api/sales/orders/')).toBe('/sales/orders');
      expect(normalizeScopePath('//api//finance/entries/')).toBe('/finance/entries');
      expect(normalizeScopePath('/purchase/orders')).toBe('/purchase/orders');
    });

    it('detects explicit date/period/year filters', () => {
      expect(hasExplicitTimeFilter({})).toBe(false);
      expect(hasExplicitTimeFilter({ page: '1', status: 'draft' })).toBe(false);
      expect(hasExplicitTimeFilter({ startDate: '2025-01-01' })).toBe(true);
      expect(hasExplicitTimeFilter({ end_date: '2025-12-31' })).toBe(true);
      expect(hasExplicitTimeFilter({ periodId: '12' })).toBe(true);
      expect(hasExplicitTimeFilter({ period: '2025-06' })).toBe(true);
      expect(hasExplicitTimeFilter({ budgetYear: '2025' })).toBe(true);
      expect(hasExplicitTimeFilter({ allYears: 'true' })).toBe(true);
    });
  });

  describe('buildDateRangeSql', () => {
    it('builds index-friendly DATE bounds without YEAR() function', () => {
      const result = buildDateRangeSql('po.order_date', '2026-01-01', '2026-12-31');
      expect(result.sql).toBe(' AND po.order_date >= ? AND po.order_date <= ?');
      expect(result.params).toEqual(['2026-01-01', '2026-12-31']);
      expect(result.sql).not.toMatch(/YEAR\(/i);
    });

    it('builds index-friendly DATETIME bounds with DATE_ADD upper bound', () => {
      const result = buildDateRangeSql('so.created_at', '2026-01-01', '2026-12-31', {
        isDateTime: true,
      });
      expect(result.sql).toBe(
        ' AND so.created_at >= ? AND so.created_at < DATE_ADD(?, INTERVAL 1 DAY)'
      );
      expect(result.params).toEqual(['2026-01-01 00:00:00', '2026-12-31']);
    });

    it('returns empty sql when neither bound is provided', () => {
      expect(buildDateRangeSql('po.order_date', '', '')).toEqual({ sql: '', params: [] });
    });
  });

  describe('dataYearScopeMiddleware', () => {
    it('does nothing when X-Data-Year is absent or set to all (backward compatible)', () => {
      for (const headers of [{}, { 'x-data-year': 'all' }]) {
        const req = {
          method: 'GET',
          path: '/api/purchase/orders',
          query: { page: '1' },
          headers,
        };
        const res = createMockRes();
        const next = jest.fn();

        dataYearScopeMiddleware(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.dataYear).toBeNull();
        expect(req.dataYearApplied).toBe(false);
        expect(req.query).toEqual({ page: '1' });
        expect(res.headers['x-applied-data-year']).toBeUndefined();
      }
    });

    it('injects camel date bounds for allowlisted camel routes', () => {
      const req = {
        method: 'GET',
        path: '/api/purchase/orders',
        query: { page: '1' },
        headers: { 'x-data-year': '2026' },
      };
      const res = createMockRes();
      const next = jest.fn();

      dataYearScopeMiddleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(req.dataYearApplied).toBe(true);
      expect(req.query.startDate).toBe('2026-01-01');
      expect(req.query.endDate).toBe('2026-12-31');
      expect(req.query.start_date).toBeUndefined();
      expect(res.headers['x-applied-data-year']).toBe('2026');
    });

    it('injects both camel and snake date bounds for dual-mode routes', () => {
      const req = {
        method: 'GET',
        path: '/api/finance/entries',
        query: {},
        headers: { 'x-data-year': '2025' },
      };
      const res = createMockRes();
      const next = jest.fn();

      dataYearScopeMiddleware(req, res, next);

      expect(req.dataYearApplied).toBe(true);
      expect(req.query).toEqual({
        startDate: '2025-01-01',
        endDate: '2025-12-31',
        start_date: '2025-01-01',
        end_date: '2025-12-31',
      });
      expect(res.headers['x-applied-data-year']).toBe('2025');
    });

    it('injects budgetYear for /finance/budgets', () => {
      const req = {
        method: 'GET',
        path: '/api/finance/budgets',
        query: {},
        headers: { 'x-data-year': '2024' },
      };
      const res = createMockRes();
      const next = jest.fn();

      dataYearScopeMiddleware(req, res, next);

      expect(req.dataYearApplied).toBe(true);
      expect(req.query).toEqual({ budgetYear: '2024', budget_year: '2024' });
      expect(res.headers['x-applied-data-year']).toBe('2024');
    });

    it.each([
      '/api/materials',
      '/api/customers',
      '/api/suppliers',
      '/api/bom',
      '/api/inventory/stock',
      '/api/inventory/low-stock',
      '/api/purchase/orders/123',
      '/api/sales/orders/456',
      '/api/finance/accounts',
      '/api/finance/ap/invoices/unpaid',
      '/api/finance/ar/invoices/overdue',
      '/api/purchase/outsourced-receipts/options/processings',
      '/api/workflows/tasks/my/pending',
    ])('never restricts master data, real-time stock, detail, or picker route %s', (path) => {
      const req = {
        method: 'GET',
        path,
        query: { page: '1' },
        headers: { 'x-data-year': '2026' },
      };
      const res = createMockRes();
      const next = jest.fn();

      dataYearScopeMiddleware(req, res, next);

      expect(req.dataYearApplied).toBe(false);
      expect(req.query).toEqual({ page: '1' });
      expect(res.headers['x-applied-data-year']).toBeUndefined();
    });

    it('respects explicit page date/period filters without overwriting', () => {
      const req = {
        method: 'GET',
        path: '/api/purchase/orders',
        query: { startDate: '2024-03-01', endDate: '2024-03-31' },
        headers: { 'x-data-year': '2026' },
      };
      const res = createMockRes();
      const next = jest.fn();

      dataYearScopeMiddleware(req, res, next);

      expect(req.dataYearApplied).toBe(false);
      expect(req.query).toEqual({ startDate: '2024-03-01', endDate: '2024-03-31' });
      expect(res.headers['x-applied-data-year']).toBeUndefined();
    });

    it('ignores non-GET requests and lets query.dataYear override X-Data-Year header', () => {
      const postReq = {
        method: 'POST',
        path: '/api/purchase/orders',
        query: {},
        headers: { 'x-data-year': '2026' },
      };
      dataYearScopeMiddleware(postReq, createMockRes(), jest.fn());
      expect(postReq.dataYearApplied).toBe(false);
      expect(postReq.query).toEqual({});

      const overrideReq = {
        method: 'GET',
        path: '/api/purchase/orders',
        query: { dataYear: 'all' },
        headers: { 'x-data-year': '2026' },
      };
      dataYearScopeMiddleware(overrideReq, createMockRes(), jest.fn());
      expect(overrideReq.dataYear).toBeNull();
      expect(overrideReq.dataYearApplied).toBe(false);
      expect(overrideReq.query.startDate).toBeUndefined();
    });

    it('exposes X-Data-Year in CORS allowedHeaders and X-Applied-Data-Year in exposedHeaders', () => {
      const corsOptions = createCorsOptions();
      expect(corsOptions.allowedHeaders).toContain('X-Data-Year');
      expect(corsOptions.exposedHeaders).toContain('X-Applied-Data-Year');
      expect(DATA_YEAR_ROUTE_MODES.size).toBeGreaterThanOrEqual(60);
    });
  });
});
