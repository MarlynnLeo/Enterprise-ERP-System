jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/sessionRevocation', () => ({ disconnectUserSessions: jest.fn(), revokeRoleSessionsInTransaction: jest.fn(), revokeUserSockets: jest.fn() }));
jest.mock('../../src/services/PermissionRegistry', () => ({ syncRolePermissionsFromMenus: jest.fn() }));
jest.mock('../../src/services/RoleAccessService', () => ({ applyRole: jest.fn(async () => ({ skipped: 'custom' })) }));
jest.mock('../../src/services/PermissionService', () => ({ clearUserPermissionsCache: jest.fn() }));
const { pool } = require('../../src/config/db');
const system = require('../../src/models/system');

test.each([null, 999])('the saved role ID cannot be overwritten by request id %s', async id => {
  const connection = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    execute: jest.fn(async sql => sql.startsWith('INSERT INTO roles') ? [{ insertId: 79 }] : [[]]),
  };
  pool.getConnection.mockResolvedValueOnce(connection);
  const role = await system.createRole({ id, name: '隔离角色', code: 'ui_isolated_role', status: 1, menuIds: [] });
  expect(role.id).toBe(79);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});
