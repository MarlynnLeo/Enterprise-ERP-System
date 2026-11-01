jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({}));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ tryAutoLink: jest.fn() }));
jest.mock('../../src/utils/userUtils', () => ({ resolveActorUserId: jest.fn().mockResolvedValue(7) }));

const db = require('../../src/config/db');
const assets = require('../../src/models/assets');

const transfer = {
  assetId: 3, newDepartment: 3, newResponsible: 'New keeper', newLocation: 'New room',
  transferDate: '2026-10-25', transferReason: 'UI transfer audit', notes: '', created_by: 7,
};

function connectionFor({ logError } = {}) {
  const query = jest.fn(async (sql) => {
    if (sql.includes('FROM fixed_assets')) return [[{
      id: 3, asset_code: 'FA-3', department_id: 1, custodian: 'Original keeper',
      location_id: 'Original room', status: '在用', audit_status: 'approved',
    }]];
    if (sql.startsWith('SHOW TABLES')) return [[{ asset_transfers: 'asset_transfers' }]];
    if (sql.includes('INSERT INTO asset_change_logs') && logError) throw logError;
    return [{ insertId: 5, affectedRows: 1 }];
  });
  return { query, execute: query, beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
}

test('a committed transfer exposes department, keeper and location changes with the actual actor', async () => {
  const connection = connectionFor();
  db.pool.getConnection.mockResolvedValue(connection);
  await expect(assets.transferAsset(transfer)).resolves.toBe(true);
  const logs = connection.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO asset_change_logs'));
  expect(logs.map(([, params]) => params)).toEqual([
    [3, '调拨', '7', '使用部门', '1', '3', 'UI transfer audit'],
    [3, '调拨', '7', '责任人', 'Original keeper', 'New keeper', 'UI transfer audit'],
    [3, '调拨', '7', '存放地点', 'Original room', 'New room', 'UI transfer audit'],
  ]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
});

test('an audit log write failure rolls back the transfer and its history together', async () => {
  const connection = connectionFor({ logError: new Error('audit storage unavailable') });
  db.pool.getConnection.mockResolvedValue(connection);
  await expect(assets.transferAsset(transfer)).rejects.toThrow('audit storage unavailable');
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
});
