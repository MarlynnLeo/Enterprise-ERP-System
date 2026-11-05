jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/cache/CacheManager', () => ({ get: jest.fn(), set: jest.fn() }));

const { pool } = require('../../src/config/db');
const cache = require('../../src/services/cache/CacheManager');
const AuthorizationManagement = require('../../src/services/AuthorizationManagementService');
const PermissionService = require('../../src/services/PermissionService');

let connection;
let user;
let roles;
let grants;
const actor = { id: 7, tokenVersion: 4, permissions: ['*'], isAdmin: true };

beforeEach(() => {
  jest.clearAllMocks();
  pool.execute.mockImplementation(() => {
    throw new Error('Unexpected non-transaction read');
  });
  user = { id: 7, status: 1, token_version: 4 };
  roles = [
    { id: 1, code: 'custom_manager', status: 1, is_super_admin: 0 },
    { id: 2, code: 'finance_manager', status: 1, is_super_admin: 0 },
    { id: 3, code: 'custom_target', status: 1, is_super_admin: 0 },
  ];
  grants = new Map([
    [1, ['system:permissions:manage', 'system:users:update', 'basedata:boms:view']],
    [2, ['finance:ap:approve']],
    [3, ['basedata:bom:view']],
  ]);
  connection = {
    execute: jest.fn(async (sql, params) => {
      const query = sql.replace(/\s+/g, ' ').trim();
      if (query.startsWith('SELECT id, status, token_version FROM users'))
        return [[user].filter(Boolean)];
      if (query.startsWith('SELECT COUNT(*) as count')) {
        return [[{ count: roles[0].status === 1 && roles[0].is_super_admin === 1 ? 1 : 0 }]];
      }
      if (query.startsWith('SELECT r.id, r.code, r.name FROM roles')) return [[roles[0]]];
      if (query.startsWith('SELECT DISTINCT rp.role_id')) {
        return [
          params.flatMap((id) =>
            (grants.get(Number(id)) || []).map((permission) => ({ role_id: id, permission }))
          ),
        ];
      }
      if (query.startsWith('SELECT p.code FROM permissions')) {
        return [(grants.get(Number(params[0])) || []).map((code) => ({ code }))];
      }
      if (query.startsWith('SELECT r.id, r.code, r.status')) return [[roles[1]]];
      if (query.startsWith('SELECT id, code, status, is_super_admin FROM roles')) {
        return [roles.filter((role) => !params.length || params.map(Number).includes(role.id))];
      }
      throw new Error(`Unexpected query: ${query}`);
    }),
  };
});

test('actor permissions come from locked database state and ignore JWT permission claims and caches', async () => {
  const context = await AuthorizationManagement.loadActor(
    connection,
    actor,
    'system:permissions:manage'
  );
  expect(context.isSuperAdmin).toBe(false);
  expect(context.permissions).toContain('basedata:bom:view');
  expect(context.permissions).not.toContain('*');
  expect(connection.execute).toHaveBeenCalledWith(
    'SELECT id, status, token_version FROM users WHERE id = ? FOR UPDATE',
    [7]
  );
  expect(pool.execute).not.toHaveBeenCalled();
  expect(cache.get).not.toHaveBeenCalled();
});

test.each([true, false, [], {}, '7junk', Number.MAX_SAFE_INTEGER + 1])(
  'invalid actor ID %p is rejected before a database read',
  async (id) => {
    await expect(
      AuthorizationManagement.loadActor(connection, { ...actor, id }, 'system:permissions:manage')
    ).rejects.toMatchObject({ code: 'FORBIDDEN', statusCode: 403 });
    expect(connection.execute).not.toHaveBeenCalled();
  }
);

test.each([[true], [false], [[3]]])(
  'invalid target user ID %p cannot select another account',
  async (id) => {
    await expect(
      AuthorizationManagement.assertTargetUser(connection, { isSuperAdmin: false }, id)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(connection.execute).not.toHaveBeenCalled();
  }
);

test.each([[[true]], [[false]], [['3junk']], [[Number.MAX_SAFE_INTEGER + 1]]])(
  'invalid role IDs %p cannot be silently converted or discarded',
  async (ids) => {
    await expect(
      AuthorizationManagement.snapshotRoles(connection, { isSuperAdmin: false }, ids)
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(connection.execute).not.toHaveBeenCalled();
  }
);

test.each([
  ['missing user', null, actor],
  ['disabled user', { id: 7, status: 0, token_version: 4 }, actor],
  ['revoked version', { id: 7, status: 1, token_version: 5 }, actor],
  ['missing actor version', { id: 7, status: 1, token_version: 4 }, { id: 7 }],
  ['invalid actor version', { id: 7, status: 1, token_version: 4 }, { id: 7, tokenVersion: 'NaN' }],
  ['boolean actor version', { id: 7, status: 1, token_version: 1 }, { id: 7, tokenVersion: true }],
  ['negative actor version', { id: 7, status: 1, token_version: -1 }, { id: 7, tokenVersion: -1 }],
])('%s is rejected before permissions are read', async (_name, storedUser, principal) => {
  user = storedUser;
  await expect(
    AuthorizationManagement.loadActor(connection, principal, 'system:permissions:manage')
  ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  expect(connection.execute).toHaveBeenCalledTimes(1);
});

test('revoked management permission is rejected even when the actor claims wildcard permission', async () => {
  grants.set(1, ['basedata:boms:view']);
  await expect(
    AuthorizationManagement.loadActor(connection, actor, 'system:permissions:manage')
  ).rejects.toMatchObject({ statusCode: 403 });
});

test('role assignment accepts equivalent aliases but rejects finance and protected super-admin grants', async () => {
  const context = await AuthorizationManagement.loadActor(connection, actor, 'system:users:update');
  await expect(
    AuthorizationManagement.assertRoleAssignment(connection, context, [roles[2]])
  ).resolves.toBeUndefined();
  await expect(
    AuthorizationManagement.assertRoleAssignment(connection, context, [roles[1]])
  ).rejects.toMatchObject({ statusCode: 403 });
  roles[1].is_super_admin = 1;
  await expect(
    AuthorizationManagement.assertRoleAssignment(connection, context, [roles[1]])
  ).rejects.toMatchObject({ statusCode: 403 });
});

test('disabled privileged roles still protect a target account from password reset and reactivation', async () => {
  roles[1].status = 0;
  const context = await AuthorizationManagement.loadActor(connection, actor, 'system:users:update');
  await expect(
    AuthorizationManagement.assertTargetUser(connection, context, 8)
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(
    connection.execute.mock.calls.some(([sql]) => sql.includes('ORDER BY r.id FOR UPDATE'))
  ).toBe(true);
});

test('before/after ceilings reject implied permissions introduced indirectly by a grant', async () => {
  grants.set(1, ['system:permissions:manage', 'todo:collaborate']);
  const context = await AuthorizationManagement.loadActor(
    connection,
    actor,
    'system:permissions:manage'
  );
  const before = await AuthorizationManagement.snapshotRoles(connection, context, [3]);
  grants.set(3, ['todo:collaborate', 'finance:payments:void']);
  await expect(
    AuthorizationManagement.assertRoleChanges(connection, context, before, [3])
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(await PermissionService.getRoleEffectivePermissions(roles[2], connection)).toEqual(
    expect.arrayContaining([
      'finance:payments:void',
      'finance:ap:update',
      'finance:ap:invoices:update',
    ])
  );
});

test('before/after ceilings permit retained high permissions while rejecting newly enabled high permissions', async () => {
  grants.set(3, ['finance:ap:approve']);
  const context = await AuthorizationManagement.loadActor(
    connection,
    actor,
    'system:permissions:manage'
  );
  const before = await AuthorizationManagement.snapshotRoles(connection, context, [3]);
  await expect(
    AuthorizationManagement.assertRoleChanges(connection, context, before, [3])
  ).resolves.toBeUndefined();
  roles[2].status = 0;
  const disabledBefore = await AuthorizationManagement.snapshotRoles(connection, context, [3]);
  roles[2].status = 1;
  await expect(
    AuthorizationManagement.assertRoleChanges(connection, context, disabledBefore, [3])
  ).rejects.toMatchObject({ statusCode: 403 });
});

test('protected database super-admin marking grants management authority', async () => {
  roles[0].is_super_admin = 1;
  const context = await AuthorizationManagement.loadActor(
    connection,
    actor,
    'system:permissions:manage'
  );
  expect(context.permissions).toEqual(['*']);
  await expect(
    AuthorizationManagement.assertRoleAssignment(connection, context, [roles[1]])
  ).resolves.toBeUndefined();
});

test.each(['remove grant', 'disable role', 'delete role'])(
  '%s cannot remove authority outside the actor ceiling',
  async (change) => {
    grants.set(3, ['finance:ap:approve']);
    const context = await AuthorizationManagement.loadActor(
      connection,
      actor,
      'system:permissions:manage'
    );
    const before = await AuthorizationManagement.snapshotRoles(connection, context, [3]);
    if (change === 'remove grant') grants.set(3, []);
    if (change === 'disable role') roles[2].status = 0;
    if (change === 'delete role') roles = roles.filter((role) => role.id !== 3);
    await expect(
      AuthorizationManagement.assertRoleChanges(connection, context, before, [3])
    ).rejects.toMatchObject({ statusCode: 403 });
  }
);

test('an actor can revoke permissions that fall within their own authorization ceiling', async () => {
  const context = await AuthorizationManagement.loadActor(
    connection,
    actor,
    'system:permissions:manage'
  );
  const before = await AuthorizationManagement.snapshotRoles(connection, context, [3]);
  grants.set(3, []);
  await expect(
    AuthorizationManagement.assertRoleChanges(connection, context, before, [3])
  ).resolves.toBeUndefined();
});
