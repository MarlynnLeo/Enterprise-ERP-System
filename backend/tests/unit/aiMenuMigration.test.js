const { DatabaseSync } = require('node:sqlite');
const createKnex = require('knex');
const migration = require('../../migrations/20261104000100_register_ai_agent_menus');
let fixture;
let knex;

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE menus (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, name TEXT,
      path TEXT UNIQUE, component TEXT, icon TEXT, permission TEXT, permission_id INTEGER,
      type INTEGER, visible INTEGER, status INTEGER, sort_order INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE permissions (id INTEGER PRIMARY KEY, code TEXT, status INTEGER);
    CREATE TABLE roles (id INTEGER PRIMARY KEY, code TEXT, status INTEGER, is_super_admin INTEGER);
    CREATE TABLE role_menus (role_id INTEGER, menu_id INTEGER, created_at TEXT, UNIQUE(role_id,menu_id));
    CREATE TABLE role_permissions (role_id INTEGER, permission_id INTEGER);
    INSERT INTO menus (id,path,name,type,status) VALUES (5,'/basedata','基础数据',0,1),(9,'/system','系统管理',0,1);
    INSERT INTO menus (id,parent_id,path,name,permission,permission_id,type,status)
      VALUES (2444,9,'/system/ai-config','AI 引擎管理','system:settings',NULL,1,1);
    INSERT INTO permissions VALUES (40,'system:settings:read',1),(41,'basedata:boms:view',1);
    INSERT INTO roles VALUES (1,'admin',1,1),(2,'user',1,0),(3,'custom_settings_reader',1,0),
      (4,'custom_bom_reader',1,0),(5,'admin',1,0),(6,'disabled_reader',0,0);
    INSERT INTO role_permissions VALUES (2,40),(3,40),(4,41),(6,40);
    INSERT INTO role_menus (role_id,menu_id) VALUES (2,5),(4,5),(2,2444),(5,2444);
  `);
  // Execute Knex's actual generated SQLite SQL in an isolated database; no
  // application database, credentials, transport mocks or migration runner.
  const compiler = createKnex({ client: 'sqlite3', useNullAsDefault: true });
  compiler.client.runner = (builder) => ({
    run: async () => {
      const query = builder.toSQL();
      const statement = fixture.prepare(query.sql);
      if (query.method === 'select') return statement.all(...query.bindings);
      if (query.method === 'first') return statement.get(...query.bindings);
      const result = statement.run(...query.bindings);
      return query.method === 'insert' ? [Number(result.lastInsertRowid)] : Number(result.changes);
    },
  });
  knex = (...args) => compiler(...args);
  knex.fn = compiler.fn;
  knex.destroy = () => compiler.destroy();
  knex.transaction = async (callback) => {
    fixture.exec('BEGIN');
    try {
      const result = await callback(knex);
      fixture.exec('COMMIT');
      return result;
    } catch (error) {
      fixture.exec('ROLLBACK');
      throw error;
    }
  };
});

afterEach(async () => {
  await knex.destroy();
  fixture.close();
});

const rows = (sql) => fixture.prepare(sql).all();

test('repairs the manual settings menu and registers chat without granting business permissions', async () => {
  const permissions = rows('SELECT * FROM role_permissions ORDER BY role_id');
  await migration.up(knex);
  expect(
    rows("SELECT id,permission,permission_id FROM menus WHERE path='/system/ai-config'")
  ).toEqual([{ id: 2444, permission: 'system:settings:read', permission_id: 40 }]);
  expect(
    rows("SELECT permission,permission_id FROM menus WHERE path='/basedata/ai-agent'")
  ).toEqual([{ permission: null, permission_id: null }]);
  expect(rows('SELECT * FROM role_permissions ORDER BY role_id')).toEqual(permissions);
  expect(rows('SELECT role_id FROM role_menus WHERE menu_id=2444 ORDER BY role_id')).toEqual([
    { role_id: 1 },
    { role_id: 3 },
  ]);
  expect(
    rows(
      "SELECT rm.role_id FROM role_menus rm JOIN menus m ON m.id=rm.menu_id WHERE m.path='/basedata/ai-agent' ORDER BY rm.role_id"
    )
  ).toEqual([{ role_id: 1 }, { role_id: 2 }, { role_id: 4 }]);
});

test('rerunning keeps menu identities and does not duplicate assignments', async () => {
  await migration.up(knex);
  const menus = rows('SELECT id,path,permission,permission_id FROM menus ORDER BY id');
  const assignments = rows('SELECT role_id,menu_id FROM role_menus ORDER BY role_id,menu_id');
  await migration.up(knex);
  expect(rows('SELECT id,path,permission,permission_id FROM menus ORDER BY id')).toEqual(menus);
  expect(rows('SELECT role_id,menu_id FROM role_menus ORDER BY role_id,menu_id')).toEqual(
    assignments
  );
});

test('missing required settings authority aborts and rolls back instead of inventing a grant', async () => {
  fixture.exec('DELETE FROM permissions WHERE id=40');
  await expect(migration.up(knex)).rejects.toThrow('permission is unavailable');
  expect(rows("SELECT id FROM menus WHERE path='/basedata/ai-agent'")).toEqual([]);
  expect(rows('SELECT permission_id FROM menus WHERE id=2444')).toEqual([{ permission_id: null }]);
});

test('missing parent does not partially apply navigation changes', async () => {
  fixture.exec('DELETE FROM menus WHERE id=9');
  await expect(migration.up(knex)).rejects.toThrow('parent is missing');
  expect(rows("SELECT id FROM menus WHERE path='/basedata/ai-agent'")).toEqual([]);
});
