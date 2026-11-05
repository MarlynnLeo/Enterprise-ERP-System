jest.mock('dotenv', () => ({ config: jest.fn() }));
const initialLimit = process.env.DB_CONNECTION_LIMIT;
const initialIdle = process.env.DB_MAX_IDLE;

afterEach(() => {
  if (initialLimit === undefined) delete process.env.DB_CONNECTION_LIMIT;
  else process.env.DB_CONNECTION_LIMIT = initialLimit;
  if (initialIdle === undefined) delete process.env.DB_MAX_IDLE;
  else process.env.DB_MAX_IDLE = initialIdle;
});

test.each([
  ['10', undefined, 10],
  ['10', '30', 10],
  ['10', '0', 0],
  ['50', '15', 15],
])('caps idle connections for limit=%s and idle=%s', (limit, idle, expected) => {
  process.env.DB_CONNECTION_LIMIT = limit;
  if (idle === undefined) delete process.env.DB_MAX_IDLE;
  else process.env.DB_MAX_IDLE = idle;
  jest.isolateModules(() => {
    const { POOL_CONFIG } = require('../../src/config/database-config');
    expect(POOL_CONFIG.maxIdle).toBe(expected);
    expect(POOL_CONFIG.connectionLimit).toBe(Number(limit));
  });
});
