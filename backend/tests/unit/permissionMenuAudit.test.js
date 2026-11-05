const { findMissingRoleMenuPermissions } = require('../../src/authorization/permissionMenuAudit');

test('shared navigation containers excluded by a managed profile are not missing runtime grants', async () => {
  const connection = {
    query: jest.fn().mockResolvedValue([
      [
        { role_id: 84, code: 'user', is_super_admin: 0, menu_id: 70, permission: 'production' },
        {
          role_id: 84,
          code: 'user',
          is_super_admin: 0,
          menu_id: 71,
          permission: 'production:plans',
        },
      ],
    ]),
  };
  expect(await findMissingRoleMenuPermissions(connection)).toEqual([]);
});

test('missing exact actions remain findings for managed and custom roles', async () => {
  const rows = [
    {
      role_id: 84,
      code: 'user',
      is_super_admin: 0,
      menu_id: 72,
      permission: 'production:plans:view',
    },
    {
      role_id: 85,
      code: 'custom_auditor',
      is_super_admin: 0,
      menu_id: 73,
      permission: 'finance:ap:approve',
    },
  ];
  expect(
    await findMissingRoleMenuPermissions({ query: jest.fn().mockResolvedValue([rows]) })
  ).toEqual(rows);
});

test('only the protected super-admin flag exempts a role from stored grants', async () => {
  const rows = [
    {
      role_id: 86,
      code: 'custom_super',
      is_super_admin: 1,
      menu_id: 73,
      permission: 'finance:ap:approve',
    },
    {
      role_id: 87,
      code: 'admin',
      is_super_admin: 0,
      menu_id: 73,
      permission: 'finance:ap:approve',
    },
  ];
  expect(
    await findMissingRoleMenuPermissions({ query: jest.fn().mockResolvedValue([rows]) })
  ).toEqual([rows[1]]);
});
