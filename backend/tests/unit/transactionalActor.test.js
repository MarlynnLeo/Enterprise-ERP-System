jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const actorService = require('../../src/services/auth/TransactionalActorService');
const DataScopeService = require('../../src/services/DataScopeService');
let database;
let connection;

beforeEach(() => {
  jest.clearAllMocks();
  DataScopeService.clearDataScopeCache();
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, real_name TEXT, avatar TEXT,
      department_id INTEGER, status INTEGER, token_version INTEGER);
    CREATE TABLE roles(id INTEGER PRIMARY KEY, code TEXT, name TEXT, status INTEGER,
      is_super_admin INTEGER, data_scope INTEGER);
    CREATE TABLE user_roles(user_id INTEGER,role_id INTEGER);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,code TEXT,status INTEGER);
    CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER);
    CREATE TABLE role_data_departments(role_id INTEGER,department_id INTEGER);
    CREATE TABLE role_data_locations(role_id INTEGER,location_id INTEGER);
    CREATE TABLE departments(id INTEGER PRIMARY KEY,parent_id INTEGER);
    INSERT INTO users VALUES(7,'current-user','当前操作人',NULL,9,1,3);
    INSERT INTO roles VALUES(4,'custom-test','测试角色',1,0,5);
    INSERT INTO user_roles VALUES(7,4);
    INSERT INTO permissions VALUES(6,'production:supplement:create',1);
    INSERT INTO role_permissions VALUES(4,6);
    INSERT INTO role_data_departments VALUES(4,9),(4,10);
    INSERT INTO role_data_locations VALUES(4,12),(4,13);
    INSERT INTO departments VALUES(9,NULL),(10,9);
  `);
  connection = {
    execute: jest.fn(async (sql, parameters = []) => [
      database.prepare(sql.replace(/\s+FOR\s+UPDATE\b/gi, '')).all(...parameters),
    ]),
  };
});

afterEach(() => database.close());

test('loads current identity, permissions, departments and locations on the transaction connection', async () => {
  const principal = await actorService.lockActor(connection, { id: 7, tokenVersion: 3 });
  expect(principal).toMatchObject({
    user: {
      id: 7,
      tokenVersion: 3,
      username: 'current-user',
      realName: '当前操作人',
      departmentId: 9,
    },
    permissions: ['production:supplement:create'],
    scope: { type: 5, userId: 7, departmentIds: [9, 10], locationIds: [12, 13] },
  });
  const context = actorService.buildRequestContext(
    {
      user: { id: 99, tokenVersion: 0, realName: '旧操作人' },
      userPermissions: ['*'],
      authzScope: { type: 1 },
    },
    principal
  );
  expect(context.user.id).toBe(7);
  expect(context.user.realName).toBe('当前操作人');
  expect(context.userPermissions).toEqual(['production:supplement:create']);
  expect(context.authzScope.locationIds).toEqual([12, 13]);
  expect(pool.execute).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
});

test('rejects a revoked version before reading privileges or scopes', async () => {
  await expect(
    actorService.lockActor(connection, { id: 7, tokenVersion: 2 })
  ).rejects.toMatchObject({
    statusCode: 401,
    code: 'UNAUTHORIZED',
  });
  expect(connection.execute).toHaveBeenCalledTimes(1);
});

test('loads recursive department scopes on the supplied connection', async () => {
  database.exec('UPDATE roles SET data_scope=2 WHERE id=4');
  const principal = await actorService.lockActor(connection, { id: 7, tokenVersion: 3 });
  expect(principal.scope.departmentIds).toEqual([9, 10]);
  expect(pool.execute).not.toHaveBeenCalled();
});

test('rejects a disabled user even if the version still matches', async () => {
  database.exec('UPDATE users SET status=0 WHERE id=7');
  await expect(
    actorService.lockActor(connection, { id: 7, tokenVersion: 3 })
  ).rejects.toMatchObject({ statusCode: 401 });
});

test('a missing stored authentication version cannot be guessed as version zero', async () => {
  database.exec('UPDATE users SET token_version=NULL WHERE id=7');
  await expect(
    actorService.lockActor(connection, { id: 7, tokenVersion: 0 })
  ).rejects.toMatchObject({ statusCode: 401 });
});

test.each([undefined, null, true, '3', -1, 3.5, NaN])(
  'requires an explicit numeric authenticated version: %s',
  async (tokenVersion) => {
    await expect(actorService.lockActor(connection, { id: 7, tokenVersion })).rejects.toMatchObject(
      {
        statusCode: 401,
        code: 'UNAUTHORIZED',
      }
    );
    expect(connection.execute).not.toHaveBeenCalled();
  }
);

test('does not coerce a boolean principal into user 1', () => {
  expect(() => actorService.normalizeActor({ id: true, tokenVersion: 3 })).toThrow(
    '操作会话已失效'
  );
});
