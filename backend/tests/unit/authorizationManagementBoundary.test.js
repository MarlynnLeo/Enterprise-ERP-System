// Exercise the production authorization/model/registry/profile/transaction code.
// Only database transport and external side effects are replaced; SQL writes
// affect a transaction copy so rejected grants must leave committed state intact.
jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/cache/CacheManager', () => ({
  get: jest.fn(),
  set: jest.fn(),
  delete: jest.fn(),
  deleteByPrefix: jest.fn(),
}));
jest.mock('../../src/socket', () => ({ disconnectUserSockets: jest.fn() }));
jest.mock('../../src/config/redisClient', () => ({
  getRedisClient: jest.fn().mockResolvedValue(null),
}));
jest.mock('../../src/utils/passwordSecurity', () => ({
  validatePasswordStrength: () => ({ isValid: true }),
  hashPassword: async () => 'hashed-new-password',
  savePasswordHistory: jest.fn(),
}));
jest.mock('../../src/services/auth/RefreshTokenService', () => ({
  revokeUserTokens: jest.fn(async (userId, connection) => {
    await connection.execute('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', [userId]);
  }),
}));
jest.mock('../../src/services/AuditService', () => ({
  AuditService: { log: jest.fn(), logFromRequest: jest.fn() },
  AuditAction: {},
  AuditModule: {},
}));
jest.mock('../../src/services/PermissionChangeService', () => ({}));
jest.mock('../../src/services/business/DLQService', () => ({}));
jest.mock('../../src/services/system/BackupService', () => ({}));

const { pool } = require('../../src/config/db');
const socket = require('../../src/socket');
const system = require('../../src/models/system');
const roleModel = require('../../src/models/role');
const controller = require('../../src/controllers/system/systemController');
const PermissionService = require('../../src/services/PermissionService');
const { COMMON_PERMISSIONS } = require('../../src/authorization/roleAccessProfiles');

const clone = (value) => JSON.parse(JSON.stringify(value));
const actor = { id: 7, tokenVersion: 2, permissions: ['*'] };
let state;
let transaction;
let connection;
let original;

function execute(sql, params = [], current = transaction || state) {
  const query = sql.replace(/\s+/g, ' ').trim();
  const id = Number(params[0]);
  const byId = (table, value) => table.find((row) => row.id === Number(value));
  const rolesForUser = (userId) =>
    current.userRoles
      .filter((row) => row.user_id === Number(userId))
      .map((row) => byId(current.roles, row.role_id))
      .filter(Boolean);
  const permissionsForRole = (roleId) =>
    current.rolePermissions
      .filter((row) => row.role_id === Number(roleId))
      .map((row) => byId(current.permissions, row.permission_id))
      .filter((row) => row?.status === 1);
  const write = () => [{ affectedRows: 1 }];

  if (query.startsWith('SELECT COUNT(*)') && query.includes('FROM user_roles')) {
    return [
      [
        {
          count: rolesForUser(id).filter((role) => role.status === 1 && role.is_super_admin === 1)
            .length,
        },
      ],
    ];
  }
  if (query.startsWith('SELECT r.id, r.code, r.name FROM roles')) {
    return [clone(rolesForUser(id).filter((role) => role.status === 1))];
  }
  if (query.startsWith('SELECT r.id, r.code, r.status')) return [clone(rolesForUser(id))];
  if (query.startsWith('SELECT DISTINCT rp.role_id')) {
    return [
      params.flatMap((roleId) =>
        permissionsForRole(roleId).map((permission) => ({
          role_id: Number(roleId),
          permission: permission.code,
        }))
      ),
    ];
  }
  if (query.startsWith('SELECT p.code FROM permissions')) return [clone(permissionsForRole(id))];
  if (query.startsWith('SELECT code FROM permissions WHERE status'))
    return [clone(current.permissions.filter((row) => row.status === 1))];
  if (query.startsWith('SELECT id FROM permissions WHERE code'))
    return [clone(current.permissions.filter((row) => row.code === params[0]))];
  if (query.startsWith('SELECT') && query.includes('FROM users WHERE id = ?')) {
    return [clone(current.users.filter((row) => row.id === id))];
  }
  if (
    query.startsWith('SELECT') &&
    query.includes('FROM users') &&
    query.includes('LOWER(username)')
  ) {
    return [clone(current.users.filter((row) => row.username === params[0]))];
  }
  if (query.startsWith('SELECT') && query.includes('FROM users WHERE username')) return [[]];
  if (query.startsWith('SELECT DISTINCT user_id FROM user_roles')) {
    return [clone(current.userRoles.filter((row) => params.map(Number).includes(row.role_id)))];
  }
  if (query.startsWith('SELECT role_id FROM user_roles'))
    return [clone(current.userRoles.filter((row) => row.user_id === id))];
  if (query.startsWith('SELECT') && query.includes('FROM roles')) {
    let rows = current.roles;
    if (query.includes('WHERE name = ?'))
      rows = rows.filter((row) => row.name === params[0] && row.id !== Number(params[1]));
    else if (query.includes('WHERE code = ?'))
      rows = rows.filter((row) => row.code === params[0] && row.id !== Number(params[1]));
    else if (query.includes('WHERE id IN'))
      rows = rows.filter((row) => params.map(Number).includes(row.id));
    else if (query.includes('WHERE id = ?')) rows = rows.filter((row) => row.id === id);
    return [clone(rows)];
  }
  if (query.startsWith('SELECT COUNT(*)') && query.includes('FROM role_menus')) {
    return [[{ total: current.roleMenus.filter((row) => row.role_id === id).length }]];
  }
  if (query.startsWith('SELECT DISTINCT role_id FROM role_menus')) {
    return [
      [
        ...new Set(
          current.roleMenus
            .filter((row) => params.map(Number).includes(row.menu_id))
            .map((row) => row.role_id)
        ),
      ].map((role_id) => ({ role_id })),
    ];
  }
  if (query.startsWith('SELECT menu_id FROM role_menus'))
    return [clone(current.roleMenus.filter((row) => row.role_id === id))];
  if (query.startsWith('SELECT') && query.includes('FROM menus')) {
    let rows = current.menus;
    if (query.includes('WHERE id IN'))
      rows = rows.filter((row) => params.map(Number).includes(row.id));
    else if (query.includes('WHERE permission IN'))
      rows = rows.filter((row) => params.includes(row.permission));
    else if (query.includes('WHERE id = ?')) rows = rows.filter((row) => row.id === id);
    else if (query.includes('WHERE path = ?'))
      rows = rows.filter((row) => row.path === params[0] && row.id !== Number(params[1]));
    if (query.includes('AND status = 1')) rows = rows.filter((row) => row.status === 1);
    return [clone(rows)];
  }
  if (query.startsWith('INSERT INTO permissions')) {
    const permissionId = current.permissions.length + 1;
    current.permissions.push({ id: permissionId, code: params[0], status: 1 });
    return [{ insertId: permissionId, affectedRows: 1 }];
  }
  if (query.startsWith('DELETE FROM role_permissions')) {
    current.rolePermissions = current.rolePermissions.filter((row) => row.role_id !== id);
    return write();
  }
  if (query.startsWith('INSERT INTO role_permissions')) {
    for (let i = 0; i < params.length; i += 2) {
      current.rolePermissions.push({
        role_id: Number(params[i]),
        permission_id: Number(params[i + 1]),
      });
    }
    return write();
  }
  if (query.startsWith('DELETE FROM role_menus')) {
    current.roleMenus = current.roleMenus.filter((row) => row.role_id !== id);
    return write();
  }
  if (query.startsWith('INSERT INTO role_menus')) {
    for (let i = 0; i < params.length; i += 2)
      current.roleMenus.push({ role_id: Number(params[i]), menu_id: Number(params[i + 1]) });
    return write();
  }
  if (query.startsWith('DELETE FROM user_roles')) {
    current.userRoles = current.userRoles.filter((row) => row.user_id !== id);
    return write();
  }
  if (query.startsWith('INSERT INTO user_roles')) {
    current.userRoles.push({ user_id: id, role_id: Number(params[1]) });
    return write();
  }
  if (query.startsWith('INSERT INTO roles')) {
    const roleId = Math.max(...current.roles.map((row) => row.id)) + 1;
    current.roles.push({
      id: roleId,
      name: params[0],
      code: params[1],
      description: params[2],
      status: params[3],
      data_scope: params[4],
      is_super_admin: 0,
    });
    return [{ insertId: roleId, affectedRows: 1 }];
  }
  if (query.startsWith('UPDATE roles SET data_scope')) {
    byId(current.roles, params[1]).data_scope = params[0];
    return write();
  }
  if (query.startsWith('UPDATE roles SET status')) {
    byId(current.roles, params[1]).status = params[0];
    return write();
  }
  if (query.startsWith('UPDATE roles SET name')) {
    Object.assign(byId(current.roles, params[5]), {
      name: params[0],
      code: params[1],
      description: params[2],
      status: params[3],
      data_scope: params[4],
    });
    return write();
  }
  if (query.startsWith('UPDATE menus SET permission = ?')) {
    Object.assign(byId(current.menus, params[2]), {
      permission: params[0],
      permission_id: params[1],
    });
    return write();
  }
  if (query.startsWith('UPDATE menus SET permission_id')) {
    byId(current.menus, params[1]).permission_id = params[0];
    return write();
  }
  if (query.startsWith('UPDATE menus SET parent_id')) {
    if (query.includes('WHERE permission = ? OR id = ?')) {
      Object.assign(byId(current.menus, params[11]), {
        parent_id: params[0],
        name: params[1],
        path: params[2],
        component: params[3],
        icon: params[4],
        type: params[5],
        visible: params[6],
        status: params[7],
        sort_order: params[8],
        permission: params[9],
      });
    } else {
      Object.assign(byId(current.menus, params[11]), {
        parent_id: params[0],
        name: params[1],
        path: params[2],
        component: params[3],
        redirect: params[4],
        icon: params[5],
        permission: params[6],
        type: params[7],
        visible: params[8],
        status: params[9],
        sort_order: params[10],
      });
    }
    return write();
  }
  if (query.startsWith('UPDATE users SET token_version')) {
    current.users
      .filter((row) => params.map(Number).includes(row.id))
      .forEach((row) => {
        row.token_version++;
      });
    return write();
  }
  if (query.startsWith('UPDATE users SET real_name')) {
    const row = byId(current.users, params[9]);
    Object.assign(row, {
      real_name: params[0],
      email: params[1],
      phone: params[2],
      department_id: params[3],
      position: params[4],
      role: params[5],
      signature_code: params[6],
      status: params[7],
    });
    if (params[8]) row.token_version++;
    return write();
  }
  if (query.startsWith('UPDATE users SET password')) {
    const row = byId(current.users, params[1]);
    Object.assign(row, {
      password: params[0],
      token_version: row.token_version + 1,
      failed_login_attempts: 0,
      locked_until: null,
    });
    return write();
  }
  if (query.startsWith('UPDATE users SET status')) {
    const row = byId(current.users, params[2]);
    row.status = params[0];
    if (params[1]) row.token_version++;
    return write();
  }
  if (query.startsWith('UPDATE users SET failed_login_attempts')) {
    Object.assign(
      current.users.find((row) => row.username === params[0]),
      { failed_login_attempts: 0, locked_until: null }
    );
    return write();
  }
  if (query.startsWith('UPDATE refresh_tokens')) {
    current.revokedRefreshUsers.push(id);
    return write();
  }
  throw new Error(`Unhandled controlled SQL: ${query}`);
}

beforeEach(() => {
  jest.clearAllMocks();
  const codes = [
    ...new Set([
      ...COMMON_PERMISSIONS,
      'system:permissions:manage',
      'system:users:create',
      'system:users:update',
      'basedata:boms:view',
      'basedata:bom:view',
      'finance:ap:approve',
    ]),
  ];
  state = {
    users: [7, 8, 9].map((id) => ({
      id,
      username: `user${id}`,
      password: 'original-password',
      status: 1,
      token_version: 2,
      department_id: null,
      position: null,
      real_name: `User ${id}`,
      failed_login_attempts: 5,
      locked_until: '2099-01-01',
    })),
    roles: [
      {
        id: 1,
        name: 'Manager',
        code: 'custom_manager',
        status: 1,
        is_super_admin: 0,
        data_scope: 1,
      },
      {
        id: 2,
        name: 'Finance',
        code: 'finance_manager',
        status: 1,
        is_super_admin: 0,
        data_scope: 1,
      },
      { id: 3, name: 'Target', code: 'custom_target', status: 1, is_super_admin: 0, data_scope: 1 },
    ],
    permissions: codes.map((code, index) => ({ id: index + 1, code, status: 1 })),
    userRoles: [
      { user_id: 7, role_id: 1 },
      { user_id: 8, role_id: 3 },
      { user_id: 9, role_id: 2 },
    ],
    rolePermissions: [],
    roleMenus: [
      { role_id: 3, menu_id: 10 },
      { role_id: 2, menu_id: 11 },
    ],
    menus: [
      {
        id: 10,
        name: 'BOM',
        permission: 'basedata:bom:view',
        type: 1,
        path: null,
        parent_id: null,
        status: 1,
      },
      {
        id: 11,
        name: 'Finance approval',
        permission: 'finance:ap:approve',
        type: 2,
        path: null,
        parent_id: null,
        status: 1,
      },
    ],
    revokedRefreshUsers: [],
  };
  const assign = (roleId, permissionCodes) => {
    for (const code of permissionCodes)
      state.rolePermissions.push({
        role_id: roleId,
        permission_id: state.permissions.find((row) => row.code === code).id,
      });
  };
  assign(1, [
    ...COMMON_PERMISSIONS,
    'system:permissions:manage',
    'system:users:create',
    'system:users:update',
    'basedata:boms:view',
  ]);
  assign(2, ['finance:ap:approve']);
  assign(3, ['lookup:read', 'basedata:bom:view']);
  original = clone(state);
  transaction = null;
  connection = {
    execute: jest.fn(async (sql, params) => execute(sql, params)),
    beginTransaction: jest.fn(async () => {
      transaction = clone(state);
    }),
    commit: jest.fn(async () => {
      state = clone(transaction);
      transaction = null;
    }),
    rollback: jest.fn(async () => {
      transaction = null;
    }),
    release: jest.fn(),
  };
  pool.getConnection.mockResolvedValue(connection);
  pool.execute.mockImplementation(async (sql, params) => execute(sql, params, state));
});

function assertRejectedTransaction() {
  expect(connection.rollback).toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(state).toEqual(original);
  expect(socket.disconnectUserSockets).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalled();
}

test('ordinary manager cannot assign finance_manager to himself', async () => {
  await expect(system.updateUser(7, { roleIds: [1, 2] }, { actor })).rejects.toMatchObject({
    statusCode: 403,
  });
  assertRejectedTransaction();
});

test('ordinary manager cannot create an account assigned finance_manager', async () => {
  await expect(
    system.createUser(
      { username: 'new_finance', password: 'New-password', roleIds: [2] },
      { actor }
    )
  ).rejects.toMatchObject({ statusCode: 403 });
  assertRejectedTransaction();
});

test.each([1, 0])(
  'ordinary manager cannot reset a privileged account password (status %s)',
  async (status) => {
    state.users.find((row) => row.id === 9).status = status;
    original = clone(state);
    await expect(system.resetUserPassword(9, 'New-password', { actor })).rejects.toMatchObject({
      statusCode: 403,
    });
    assertRejectedTransaction();
  }
);

test('disabled finance roles cannot bypass the target-user ceiling', async () => {
  state.roles.find((row) => row.id === 2).status = 0;
  state.users.find((row) => row.id === 9).status = 0;
  original = clone(state);
  await expect(system.updateUserStatus(9, 1, { actor })).rejects.toMatchObject({ statusCode: 403 });
  assertRejectedTransaction();
});

test('legal subset role assignment commits and revokes sessions only after commit', async () => {
  await system.updateUser(7, { roleIds: [1, 3] }, { actor });
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(state.userRoles).toContainEqual({ user_id: 7, role_id: 3 });
  expect(state.users.find((row) => row.id === 7).token_version).toBe(3);
  expect(state.revokedRefreshUsers).toEqual([7]);
  expect(socket.disconnectUserSockets).toHaveBeenCalledWith(7, 'user_authorization_changed');
  expect(socket.disconnectUserSockets.mock.invocationCallOrder[0]).toBeGreaterThan(
    connection.commit.mock.invocationCallOrder[0]
  );
});

test('super-admin can reset a more privileged account', async () => {
  state.roles[0].is_super_admin = 1;
  await system.resetUserPassword(9, 'New-password', { actor });
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(state.users.find((row) => row.id === 9).password).toBe('hashed-new-password');
  expect(state.users.find((row) => row.id === 9).token_version).toBe(3);
  expect(state.revokedRefreshUsers).toEqual([9]);
});

test('role menu assignment rolls back the actual SSOT permission and menu writes on an excessive grant', async () => {
  await expect(roleModel.setRoleMenus(3, [10, 11], { actor })).rejects.toMatchObject({
    statusCode: 403,
  });
  expect(
    connection.execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO role_permissions'))
  ).toBe(true);
  assertRejectedTransaction();
});

test('role menu assignment accepts a held alias and commits the lookup supplement', async () => {
  await expect(roleModel.setRoleMenus(3, [10], { actor })).resolves.toBe(true);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(await PermissionService.getRoleEffectivePermissions(state.roles[2], pool)).toEqual(
    expect.arrayContaining(['basedata:bom:view', 'basedata:boms:view', 'lookup:read'])
  );
  expect(state.users.find((row) => row.id === 8).token_version).toBe(3);
});

test('managed-profile supplemental grants are checked even with no selected menus', async () => {
  await expect(roleModel.setRoleMenus(2, [], { actor })).rejects.toMatchObject({ statusCode: 403 });
  assertRejectedTransaction();
});

test('creating a managed role without menu selections cannot obtain hidden profile grants', async () => {
  await expect(
    system.createRole({ name: 'New accountant', code: 'accountant', menuIds: [] }, { actor })
  ).rejects.toMatchObject({ statusCode: 403 });
  expect(connection.execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO roles'))).toBe(
    true
  );
  assertRejectedTransaction();
});

test('enabling a role with permissions outside the actor ceiling rolls back status and tokens', async () => {
  state.roles[1].status = 0;
  original = clone(state);
  await expect(system.updateRoleStatus(2, 1, { actor })).rejects.toMatchObject({ statusCode: 403 });
  assertRejectedTransaction();
});

test('disabling a more privileged role cannot bypass the protected-account management boundary', async () => {
  await expect(system.updateRoleStatus(2, 0, { actor })).rejects.toMatchObject({ statusCode: 403 });
  assertRejectedTransaction();
  await expect(system.resetUserPassword(9, 'New-password', { actor })).rejects.toMatchObject({
    statusCode: 403,
  });
  assertRejectedTransaction();
});

test('editing a shared menu cannot indirectly add a new finance permission', async () => {
  await expect(
    system.updateMenu(
      10,
      { name: 'Finance instead', permission: 'finance:ap:approve', type: 2 },
      { actor }
    )
  ).rejects.toMatchObject({ statusCode: 403 });
  assertRejectedTransaction();
});

function response() {
  return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}

test('HTTP profile reset checks actual generated profile grants and rolls back before revocation', async () => {
  const res = response();
  const req = { params: { id: '2' }, body: {}, user: actor, headers: {} };
  // This read endpoint is independent of the tested profile writer.
  jest.spyOn(system, 'getRoleById').mockResolvedValue(clone(state.roles[1]));
  await controller.applyRoleAccessProfile(req, res);
  expect(res.status).toHaveBeenCalledWith(403);
  assertRejectedTransaction();
});

test('HTTP import cannot activate a high permission through a disabled assigned menu', async () => {
  state.menus[1].status = 0;
  state.roleMenus.push({ role_id: 3, menu_id: 11 });
  original = clone(state);
  const res = response();
  await controller.importMenus(
    {
      params: {},
      user: actor,
      headers: {},
      body: {
        menus: [{ name: 'Finance approval', permission: 'finance:ap:approve', type: 2, status: 1 }],
      },
    },
    res
  );
  expect(res.status).toHaveBeenCalledWith(403);
  assertRejectedTransaction();
});

test('HTTP unlock cannot clear lock state on a more privileged identity', async () => {
  const res = response();
  jest.spyOn(system, 'getUserById').mockResolvedValue(clone(state.users[2]));
  await controller.unlockUserLogin(
    { params: { id: '9' }, body: {}, user: actor, headers: {} },
    res
  );
  expect(res.status).toHaveBeenCalledWith(403);
  assertRejectedTransaction();
});

test('HTTP unlock uses the authorized transaction and permits a legal target', async () => {
  const res = response();
  jest.spyOn(system, 'getUserById').mockResolvedValue(clone(state.users[1]));
  await controller.unlockUserLogin(
    { params: { id: '8' }, body: {}, user: actor, headers: {} },
    res
  );
  expect(res.status).toHaveBeenCalledWith(200);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(state.users[1].failed_login_attempts).toBe(0);
  expect(state.users[1].locked_until).toBeNull();
  expect(pool.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE users'))).toBe(false);
});

test.each(['updateUser', 'updateUserStatus', 'updateRoleStatus', 'updateMenuStatus'])(
  '%s rejects boolean target IDs before acquiring a transaction',
  async (method) => {
    await expect(system[method](true, method === 'updateUser' ? {} : 1, { actor })).rejects.toThrow(
      /invalid .* id/
    );
    expect(pool.getConnection).not.toHaveBeenCalled();
    expect(connection.execute).not.toHaveBeenCalled();
    expect(state).toEqual(original);
  }
);

test.each([
  { roleIds: [true] },
  { roleIds: [false] },
  { department_id: true },
  { department_id: false },
])(
  'createUser rejects invalid role or department identity %p without any user write',
  async (invalid) => {
    await expect(
      system.createUser(
        { username: 'invalid_identity', password: 'Test-password', ...invalid },
        { actor }
      )
    ).rejects.toThrow(/invalid id|positive integer/);
    expect(state).toEqual(original);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.execute.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO users'))).toBe(
      false
    );
  }
);
