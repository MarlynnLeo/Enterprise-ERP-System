const { DatabaseSync } = require('node:sqlite');
const createKnex = require('knex');
const registerAiMenus = require('../../migrations/20261104000100_register_ai_agent_menus');
const removeBasedataAiMenu = require('../../migrations/20261116000100_remove_basedata_ai_agent_menu');

let fixture;
let knex;

function createSqliteKnex(db) {
  const compiler = createKnex({ client: 'sqlite3', useNullAsDefault: true });
  compiler.client.runner = (builder) => ({
    run: async () => {
      const query = builder.toSQL();
      const statement = db.prepare(query.sql);
      if (query.method === 'select') return statement.all(...query.bindings);
      if (query.method === 'first') return statement.get(...query.bindings);
      const result = statement.run(...query.bindings);
      return query.method === 'insert' ? [Number(result.lastInsertRowid)] : Number(result.changes);
    },
  });
  const instance = (...args) => compiler(...args);
  instance.fn = compiler.fn;
  instance.destroy = () => compiler.destroy();
  instance.schema = {
    hasTable: async (tableName) => {
      const row = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName);
      return Boolean(row);
    },
  };
  instance.transaction = async (callback) => {
    db.exec('BEGIN');
    try {
      const result = await callback(instance);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return instance;
}

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE menus (id INTEGER PRIMARY KEY AUTOINCREMENT, parent_id INTEGER, name TEXT,
      path TEXT UNIQUE, component TEXT, icon TEXT, permission TEXT, permission_id INTEGER,
      type INTEGER, visible INTEGER, status INTEGER, sort_order INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE permissions (id INTEGER PRIMARY KEY, code TEXT, status INTEGER);
    CREATE TABLE roles (id INTEGER PRIMARY KEY, code TEXT, status INTEGER, is_super_admin INTEGER);
    CREATE TABLE role_menus (role_id INTEGER, menu_id INTEGER, created_at TEXT, UNIQUE(role_id,menu_id));
    CREATE TABLE user_menus (user_id INTEGER, menu_id INTEGER, created_at TEXT, UNIQUE(user_id,menu_id));
    CREATE TABLE role_permissions (role_id INTEGER, permission_id INTEGER);
    INSERT INTO menus (id,path,name,type,visible,status) VALUES
      (5,'/basedata','基础数据',0,1,1),
      (6,'/basedata/materials','物料管理',1,1,1),
      (9,'/system','系统管理',0,1,1);
    INSERT INTO menus (id,parent_id,path,name,permission,permission_id,type,visible,status)
      VALUES (2444,9,'/system/ai-config','AI 引擎管理','system:settings',NULL,1,1,1);
    INSERT INTO permissions VALUES (40,'system:settings:read',1),(41,'basedata:materials:view',1);
    INSERT INTO roles VALUES (1,'admin',1,1),(2,'user',1,0);
    INSERT INTO role_permissions VALUES (2,40);
    INSERT INTO role_menus (role_id,menu_id) VALUES (1,5),(1,6),(2,5),(2,6),(2,2444);
  `);
  knex = createSqliteKnex(fixture);
});

afterEach(async () => {
  await knex.destroy();
  fixture.close();
});

const rows = (sql) => fixture.prepare(sql).all();

test('removes /basedata/ai-agent and its menu grants while keeping /system/ai-config and permissions', async () => {
  await registerAiMenus.up(knex);
  const aiMenu = rows("SELECT id FROM menus WHERE path='/basedata/ai-agent'")[0];
  expect(aiMenu).toBeDefined();

  fixture.exec(`
    INSERT INTO user_menus (user_id, menu_id) VALUES (10, ${aiMenu.id}), (10, 6);
    INSERT INTO menus (id, parent_id, path, name, type, visible, status)
      VALUES (9999, ${aiMenu.id}, '/basedata/custom-child', '自定义子项', 1, 1, 1);
  `);
  const permissionsBefore = rows('SELECT * FROM role_permissions ORDER BY role_id, permission_id');

  await removeBasedataAiMenu.up(knex);

  expect(rows("SELECT id FROM menus WHERE path='/basedata/ai-agent'")).toEqual([]);
  expect(rows(`SELECT * FROM role_menus WHERE menu_id=${aiMenu.id}`)).toEqual([]);
  expect(rows(`SELECT * FROM user_menus WHERE menu_id=${aiMenu.id}`)).toEqual([]);
  expect(rows('SELECT user_id, menu_id FROM user_menus ORDER BY menu_id')).toEqual([
    { user_id: 10, menu_id: 6 },
  ]);
  expect(rows('SELECT id, parent_id FROM menus WHERE id=9999')).toEqual([
    { id: 9999, parent_id: 5 },
  ]);
  expect(rows("SELECT id, path FROM menus WHERE path='/system/ai-config'")).toEqual([
    { id: 2444, path: '/system/ai-config' },
  ]);
  expect(rows("SELECT id, path FROM menus WHERE path='/basedata'")).toEqual([
    { id: 5, path: '/basedata' },
  ]);
  expect(rows('SELECT * FROM role_permissions ORDER BY role_id, permission_id')).toEqual(
    permissionsBefore
  );

  // Idempotent on repeat execution and safe when the menu is already absent.
  await expect(removeBasedataAiMenu.up(knex)).resolves.toBeUndefined();
  expect(rows("SELECT id FROM menus WHERE path='/basedata/ai-agent'")).toEqual([]);
});

test('no-ops cleanly when menus table is absent', async () => {
  fixture.exec('DROP TABLE menus');
  await expect(removeBasedataAiMenu.up(knex)).resolves.toBeUndefined();
});
