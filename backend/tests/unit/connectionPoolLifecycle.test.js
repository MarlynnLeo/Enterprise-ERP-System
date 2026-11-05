jest.mock('mysql2/promise', () => ({ createPool: jest.fn() }));
const mysql = require('mysql2/promise');
const factory = require('../../src/database/ConnectionPoolFactory');

let connection;
let pool;
let manager;

beforeEach(() => {
  jest.useFakeTimers();
  connection = {
    threadId: 10,
    ping: jest.fn().mockResolvedValue(undefined),
    release: jest.fn(),
    destroy: jest.fn(),
    rollback: jest.fn(() => new Promise(() => {})),
  };
  mysql.createPool.mockReturnValue({
    on: jest.fn(),
    getConnection: jest.fn().mockResolvedValue(connection),
    end: jest.fn().mockResolvedValue(undefined),
  });
  ({ pool, manager } = factory.createPool('lifecycle-test', {}, { maxConnectionHoldTime: 100 }));
});

afterEach(async () => {
  await factory.closeAll();
  jest.useRealTimers();
});

test('failed health probes return their connection immediately', async () => {
  connection.ping.mockRejectedValue(new Error('ping failed'));
  const release = connection.release;
  await manager._healthCheck();
  expect(release).toHaveBeenCalledTimes(1);
  expect(manager.activeConnections.size).toBe(0);
  expect(manager.failedChecks).toBe(1);
});

test('reclaim destroys the timed out connection even when rollback would never settle', async () => {
  const destroy = connection.destroy;
  await pool.getConnection();
  await jest.advanceTimersByTimeAsync(101);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(manager.activeConnections.size).toBe(0);
  expect(manager.getStats().autoReclaimed).toBe(1);
});

test('explicit destruction cancels reclamation and is idempotent', async () => {
  const destroy = connection.destroy;
  const acquired = await pool.getConnection();
  acquired.destroy();
  acquired.destroy();
  await jest.advanceTimersByTimeAsync(101);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(manager.activeConnections.size).toBe(0);
  expect(manager.getStats().autoReclaimed).toBe(0);
});

test('ordinary release cancels reclamation and is idempotent', async () => {
  const release = connection.release;
  const destroy = connection.destroy;
  const acquired = await pool.getConnection();
  acquired.release();
  acquired.release();
  await jest.advanceTimersByTimeAsync(101);
  expect(release).toHaveBeenCalledTimes(1);
  expect(destroy).not.toHaveBeenCalled();
  expect(manager.activeConnections.size).toBe(0);
});

test('a timed out acquisition returns its late connection instead of leaking it', async () => {
  let resolveAcquisition;
  const rawPool = { on: jest.fn(), end: jest.fn().mockResolvedValue(),
    getConnection: jest.fn(() => new Promise((resolve) => { resolveAcquisition = resolve; })) };
  mysql.createPool.mockReturnValue(rawPool);
  const late = factory.createPool('late-acquire', {}, { acquireTimeout: 10 });
  const pending = late.pool.getConnection();
  const rejection = expect(pending).rejects.toThrow('获取连接超时');
  await jest.advanceTimersByTimeAsync(11);
  await rejection;
  resolveAcquisition(connection);
  await Promise.resolve();
  await Promise.resolve();
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(late.manager.activeConnections.size).toBe(0);
});

test('shutdown rejects new acquisitions and destroys a connection arriving after close', async () => {
  let resolveAcquisition;
  const rawPool = { on: jest.fn(), end: jest.fn().mockResolvedValue(),
    getConnection: jest.fn(() => new Promise((resolve) => { resolveAcquisition = resolve; })) };
  mysql.createPool.mockReturnValue(rawPool);
  const closing = factory.createPool('closing-acquire', {});
  const pending = closing.pool.getConnection();
  const rejection = expect(pending).rejects.toThrow('已关闭');
  await closing.manager.close();
  resolveAcquisition(connection);
  await rejection;
  expect(connection.destroy).toHaveBeenCalledTimes(1);
  expect(closing.manager.activeConnections.size).toBe(0);
  await expect(closing.pool.getConnection()).rejects.toThrow('已关闭');
});

test('a failed release destroys the session and cannot leave an active transaction reusable', async () => {
  const failure = new Error('release failed');
  const release = connection.release;
  const destroy = connection.destroy;
  release.mockImplementation(() => { throw failure; });
  const acquired = await pool.getConnection();
  expect(() => acquired.release()).toThrow(failure);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(manager.activeConnections.size).toBe(0);
  acquired.release();
  expect(release).toHaveBeenCalledTimes(1);
});
