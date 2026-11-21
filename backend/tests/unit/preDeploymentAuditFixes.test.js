/* global afterEach, describe, expect, jest, test */

const fs = require('node:fs');
const path = require('node:path');

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
  query: jest.fn(),
  getClient: jest.fn(),
  getConnection: jest.fn(),
  closeDatabaseResources: jest.fn(),
  registerShutdownHandler: jest.fn(),
}));

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('Pre-deployment audit P0/P1/P2 fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('P0-2 & P1-3: ScheduledTaskService local year-month & re-entrancy lock', () => {
    const ScheduledTaskService = require('../../src/services/business/ScheduledTaskService');

    test('computes previous calendar month without UTC+8 day rollback', () => {
      // 模拟东八区每月1日 02:00（即使系统在 UTC+8，也不应错算为上上个月）
      const dec1 = new Date(2026, 11, 1, 2, 0, 0);
      expect(ScheduledTaskService.getPreviousYearMonth(dec1)).toBe('2026-11');

      const jan1 = new Date(2027, 0, 1, 2, 0, 0);
      expect(ScheduledTaskService.getPreviousYearMonth(jan1)).toBe('2026-12');

      const oct31 = new Date(2026, 9, 31, 0, 30, 0);
      expect(ScheduledTaskService.formatLocalYearMonth(oct31)).toBe('2026-10');
    });

    test('runExclusive prevents overlapping execution of the same scheduled job', async () => {
      let releaseFirst;
      const firstGate = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      let executions = 0;

      const firstRun = ScheduledTaskService.runExclusive('testJob', async () => {
        executions += 1;
        await firstGate;
      });
      // 第二次在第一次未结束时触发，应直接跳过
      await ScheduledTaskService.runExclusive('testJob', async () => {
        executions += 1;
      });
      expect(executions).toBe(1);

      releaseFirst();
      await firstRun;

      // 第一次完成后再次触发应正常执行
      await ScheduledTaskService.runExclusive('testJob', async () => {
        executions += 1;
      });
      expect(executions).toBe(2);
    });
  });

  describe('P0-3: Prometheus middleware bounded route cardinality', () => {
    const prometheusMiddleware = require('../../src/middleware/prometheusMiddleware');
    const { normalizeRouteLabel } = prometheusMiddleware;

    test('uses Express route template when matched', () => {
      expect(
        normalizeRouteLabel({ baseUrl: '/api/purchase', route: { path: '/orders/:id' } }, 200)
      ).toBe('/api/purchase/orders/:id');
      expect(normalizeRouteLabel({ baseUrl: '/api/sales', route: { path: '/' } }, 200)).toBe(
        '/api/sales'
      );
    });

    test('collapses arbitrary 404 scanner paths into __unmatched__', () => {
      expect(normalizeRouteLabel({ originalUrl: '/wp-admin/install.php?a=1' }, 404)).toBe(
        '__unmatched__'
      );
      expect(normalizeRouteLabel({ originalUrl: '/api/random-probe-928374' }, 404)).toBe(
        '__unmatched__'
      );
    });

    test('bounds static uploads and unmatched non-404 paths', () => {
      expect(normalizeRouteLabel({ originalUrl: '/uploads/attachments/a.pdf' }, 200)).toBe(
        '/uploads/*'
      );
      expect(normalizeRouteLabel({ originalUrl: '/api/health' }, 200)).toBe('/api/health');
      expect(normalizeRouteLabel({ originalUrl: '/some/unmatched/error' }, 403)).toBe('__other__');
    });
  });

  describe('P1-1: Redis unlimited bounded reconnect & rateLimiter failure recovery', () => {
    test('Redis reconnectStrategy keeps reconnecting with capped 10s backoff beyond 10 attempts', async () => {
      const originalEnabled = process.env.REDIS_ENABLED;
      process.env.REDIS_ENABLED = 'true';
      let capturedStrategy;

      jest.resetModules();
      jest.doMock('redis', () => ({
        createClient: jest.fn((opts) => {
          capturedStrategy = opts.socket.reconnectStrategy;
          return {
            isOpen: true,
            on: jest.fn(),
            connect: jest.fn().mockResolvedValue(),
            quit: jest.fn().mockResolvedValue(),
          };
        }),
      }));
      jest.doMock('../../src/utils/logger', () => ({
        logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      }));

      try {
        const { getRedisClient, closeRedis } = require('../../src/config/redisClient');
        await getRedisClient();
        expect(typeof capturedStrategy).toBe('function');
        expect(capturedStrategy(1)).toBe(500);
        expect(capturedStrategy(11)).toBe(5500);
        expect(capturedStrategy(50)).toBe(10000);
        expect(capturedStrategy(1000)).toBe(10000);
        await closeRedis();
      } finally {
        if (originalEnabled === undefined) delete process.env.REDIS_ENABLED;
        else process.env.REDIS_ENABLED = originalEnabled;
        jest.resetModules();
      }
    });

    test('rateLimiter recovers after transient init failure instead of staying permanently 503', async () => {
      const savedEnv = { ...process.env };
      process.env.NODE_ENV = 'production';
      delete process.env.RATE_LIMIT_ALLOW_MEMORY_FALLBACK;

      jest.resetModules();
      const getRedisClient = jest
        .fn()
        .mockRejectedValueOnce(new Error('transient redis restart'))
        .mockResolvedValueOnce({
          sendCommand: jest.fn().mockResolvedValue([1, 60000]),
        });
      jest.doMock('../../src/config/redisClient', () => ({ getRedisClient }));
      jest.doMock('rate-limit-redis', () => ({
        RedisStore: jest.fn().mockImplementation(() => ({
          init: jest.fn(),
          increment: jest.fn().mockResolvedValue({ totalHits: 1, resetTime: new Date() }),
          decrement: jest.fn(),
          resetKey: jest.fn(),
        })),
      }));
      jest.doMock('../../src/utils/logger', () => ({
        logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      }));

      try {
        process.env.JWT_SECRET = 'prod-strong-jwt-secret-key-at-least-32-bytes-long-aaa';
        process.env.JWT_REFRESH_SECRET = 'prod-strong-refresh-secret-key-at-least-32-bytes-bbb';
        const { initLimiters, uploadLimiter } = require('../../src/middleware/rateLimiter');
        expect(typeof uploadLimiter).toBe('function');
        await expect(initLimiters()).rejects.toThrow(/Production rate limiting requires Redis/);
        // 第二次重试（Redis 恢复后）应能成功自愈，而非永久卡在首次 rejected Promise
        await expect(initLimiters()).resolves.toBeUndefined();
      } finally {
        process.env = savedEnv;
        jest.resetModules();
      }
    });
  });

  describe('P1-2: Production JWT & CSRF secret validation', () => {
    test('jwtEnhanced rejects identical access/refresh secrets and placeholder secrets in production', () => {
      const savedEnv = { ...process.env };
      try {
        process.env.NODE_ENV = 'production';
        process.env.JWT_SECRET = 'a'.repeat(40);
        process.env.JWT_REFRESH_SECRET = 'a'.repeat(40);
        jest.resetModules();
        expect(() => require('../../src/config/jwtEnhanced')).toThrow(/must differ/);

        process.env.JWT_SECRET = 'CHANGE_ME_USE_CRYPTO_RANDOM_BYTES_123456';
        process.env.JWT_REFRESH_SECRET = 'b'.repeat(40);
        jest.resetModules();
        expect(() => require('../../src/config/jwtEnhanced')).toThrow(/placeholder/);
      } finally {
        process.env = savedEnv;
        jest.resetModules();
      }
    });

    test('csrfEnhanced rejects short or placeholder CSRF_SECRET in production', () => {
      const savedEnv = { ...process.env };
      try {
        process.env.NODE_ENV = 'production';
        process.env.CSRF_SECRET = 'too-short-secret';
        jest.resetModules();
        expect(() => require('../../src/middleware/csrfEnhanced')).toThrow(/at least 32 bytes/);

        process.env.CSRF_SECRET = 'CHANGE_ME_USE_CRYPTO_RANDOM_BYTES_123456';
        jest.resetModules();
        expect(() => require('../../src/middleware/csrfEnhanced')).toThrow(/placeholder/);
      } finally {
        process.env = savedEnv;
        jest.resetModules();
      }
    });
  });

  describe('P1-3: InboundTransactionService registers all DLQ replay handlers', () => {
    test('static DLQ handlers are registered for every inbound side-effect', () => {
      jest.resetModules();
      jest.doMock('../../src/config/db', () => ({
        pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
        query: jest.fn(),
        getClient: jest.fn(),
        getConnection: jest.fn(),
      }));
      try {
        const DLQService = require('../../src/services/business/DLQService');
        require('../../src/services/business/InboundTransactionService');
        for (const taskName of [
          'Inventory:CreateTraceability',
          'Inventory:InboundInspectionTraceability',
          'Inventory:ProductionBatchRelationships',
          'Inventory:DefectiveReturnCreateNcp',
        ]) {
          expect(DLQService.handlers.has(taskName)).toBe(true);
        }
      } finally {
        jest.resetModules();
      }
    });
  });

  describe('P0-1 / P1-6 / P2-1 / P2-3: Infrastructure & Nginx deployment hardening contracts', () => {
    test('Nginx configs restore real client IP, disable server_tokens, and allow 50m uploads', () => {
      const frontendNginx = fs.readFileSync(path.join(REPO_ROOT, 'frontend/nginx.conf'), 'utf8');
      const mobileNginx = fs.readFileSync(path.join(REPO_ROOT, 'mobile/nginx.conf'), 'utf8');
      const gatewayNginx = fs.readFileSync(
        path.join(REPO_ROOT, 'deploy/device-gateway/nginx.conf'),
        'utf8'
      );
      const httpsExample = fs.readFileSync(
        path.join(REPO_ROOT, 'deploy/device-gateway/e-kacon-https.conf.example'),
        'utf8'
      );

      for (const content of [frontendNginx, mobileNginx]) {
        expect(content).toContain('server_tokens off;');
        expect(content).toContain('real_ip_header X-Forwarded-For;');
        expect(content).toContain('real_ip_recursive on;');
        expect(content).toContain('map $realip_remote_addr $trusted_forwarded_proto_peer');
      }

      expect(gatewayNginx).toContain('server_tokens off;');
      expect(gatewayNginx).toContain('client_max_body_size 50m;');
      expect(gatewayNginx).toContain('proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;');
      expect(gatewayNginx).toContain('map $realip_remote_addr $trusted_forwarded_proto_peer');
      expect(gatewayNginx).toContain('location /assets/');
      expect(gatewayNginx).not.toContain('192.168.1.251');

      expect(httpsExample).toContain('client_max_body_size 50m;');
      expect(httpsExample).toContain('Strict-Transport-Security');
    });

    test('docker-compose.yml sets logging limits, memory caps, stop_grace_period, Redis maxmemory, and Dockerfile drops --expose-gc', () => {
      const compose = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.yml'), 'utf8');
      const dockerfile = fs.readFileSync(path.join(REPO_ROOT, 'backend/Dockerfile'), 'utf8');

      expect(compose).toContain('max-size: "20m"');
      expect(compose).toContain('mem_limit:');
      expect(compose).toContain('stop_grace_period: 60s');
      expect(compose).toContain('--maxmemory 256mb');
      expect(compose).toContain('DB_CONNECTION_LIMIT=${DB_CONNECTION_LIMIT:-25}');
      expect(dockerfile).not.toContain('--expose-gc');
    });
  });
});
