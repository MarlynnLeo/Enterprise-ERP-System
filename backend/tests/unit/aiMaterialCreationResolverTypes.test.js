jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const { resolveMaterialCreation, resolveMaterialCreationReference } = require('../../src/services/ai/AIMaterialCreationResolver');
const UserDirectorySelectionService = require('../../src/services/UserDirectorySelectionService');
let database, connection, queries;
beforeEach(() => {
  database = new DatabaseSync(':memory:');
  queries = [];
  connection = { query: jest.fn(async (sql, parameters = []) => {
    queries.push(sql);
    return [database.prepare(sql.replace(/\s+FOR\s+(UPDATE|SHARE)\b/gi, '')).all(...parameters)];
  }) };
  database.exec(`
    CREATE TABLE coding_rules(id INTEGER PRIMARY KEY,business_type TEXT);
    CREATE TABLE material_sources(id INTEGER PRIMARY KEY,name TEXT,code TEXT,type TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE categories(id INTEGER PRIMARY KEY,name TEXT,code TEXT,parent_id INTEGER,level INTEGER,status INTEGER,deleted_at TEXT);
    CREATE TABLE units(id INTEGER PRIMARY KEY,name TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,real_name TEXT,status INTEGER);
    CREATE TABLE materials(id INTEGER PRIMARY KEY,code TEXT,name TEXT,specs TEXT,material_type TEXT,status INTEGER,deleted_at TEXT,category_id INTEGER,product_category_id INTEGER,unit_id INTEGER,material_source_id INTEGER);
    INSERT INTO coding_rules VALUES(1,'material');
    INSERT INTO units VALUES(1,'个',1,NULL);
    INSERT INTO material_sources VALUES(1,'自制','MAKE','internal',1,NULL),(2,'采购','PURCHASE','external',1,NULL),(3,'外协','OUTSOURCE','outsourced',1,NULL);
    INSERT INTO categories VALUES
      (1,'产成品','1',NULL,1,1,NULL),(2,'半成品','2',NULL,1,1,NULL),(3,'零部件','3',NULL,1,1,NULL),(4,'原材料','4',NULL,1,1,NULL),(5,'包装物','5',NULL,1,1,NULL),
      (11,'产品系列','100001',1,2,1,NULL),(21,'半成品系列','200001',2,2,1,NULL),
      (31,'通用件','300001',3,2,1,NULL),(41,'通用件','400001',4,2,1,NULL),(51,'包装系列','500001',5,2,1,NULL);
    INSERT INTO materials VALUES
      (101,'100001001','同系列成品','SHARED-10','finished_goods',1,NULL,11,1,1,1),
      (301,'300001001','同系列零部件','SHARED-10','component',1,NULL,31,3,1,2);
    ALTER TABLE materials ADD COLUMN manager_id INTEGER;
    INSERT INTO users VALUES(7,'inherited','原负责人',1),(8,'zhangsan','张三',1),(9,'shadow','zhangsan',1),
      (10,'zhangsan2','张三',1),(11,'disabled','停用负责人',0),(12,'lisi','李四',1);
  `);
});
afterEach(() => database.close());

test('an explicit name still resolves the unique same-type reference and inherits its real category', async () => {
  const plan = await resolveMaterialCreation({ specs: 'SHARED-10 CUSTOM', name: '新名字', materialType: 'component' }, connection, { lock: true });
  expect(plan.args).toMatchObject({ name: '新名字', referenceMaterialKeyword: '300001001', materialType: 'component' });
  expect(plan.materialDefinition).toMatchObject({ categoryId: 31, codePrefix: '300001', materialType: 'component',
    referenceAttributes: { category_id: 31, material_type: 'component' } });
  expect(plan.data.materialSource).toBe('采购');
  expect(queries[0]).toContain('coding_rules');
  expect(queries[0]).toContain('FOR UPDATE');
});

test('a reference-only lookup does not require a name, unit or BOM', async () => {
  const reference = await resolveMaterialCreationReference({ specs: 'SHARED-10 CUSTOM', materialType: 'component', unitName: '不存在的单位' }, connection);
  expect(reference.code).toBe('300001001');
  expect(queries.some(sql => /FROM units|coding_rules|bom_masters|bom_details/.test(sql))).toBe(false);
});

test('reference lookup can return no match or retain the required-reference error', async () => {
  await expect(resolveMaterialCreationReference({ specs: 'UNKNOWN-900', name: '独立名称' }, connection)).resolves.toBeNull();
  await expect(resolveMaterialCreationReference({ specs: 'UNKNOWN-900' }, connection, { required: true }))
    .rejects.toMatchObject({ code: 'MATERIAL_NAME_REQUIRED', statusCode: 400 });
});

test.each([
  ['finished_goods', '产品系列', 11, '100001'], ['semi_finished', '半成品系列', 21, '200001'],
  ['component', '零部件 / 通用件', 31, '300001'], ['raw_material', '原材料 / 通用件', 41, '400001'],
  ['packaging', '包装系列', 51, '500001'],
])('%s creates a complete standalone definition from a real category without guessing a source', async (materialType, categoryKeyword, id, prefix) => {
  const plan = await resolveMaterialCreation({ name: '独立新物料', specs: 'UNRELATED-900', materialType, categoryKeyword }, connection);
  expect(plan.materialDefinition).toMatchObject({ categoryId: id, codePrefix: prefix, materialType,
    referenceAttributes: { category_id: id, material_type: materialType } });
  expect(plan.data.materialType).toBe(materialType);
  expect(plan.snapshot.category.id).toBe(id);
  expect(plan.materialDefinition.materialSourceId).toBeUndefined();
});

test('automatic references are filtered by canonical type, including legacy source aliases', async () => {
  database.prepare('UPDATE materials SET material_type=? WHERE id=?').run('finished', 101);
  const finished = await resolveMaterialCreationReference({ specs: 'SHARED-10 CUSTOM', materialType: 'finished_goods' }, connection);
  expect(finished.code).toBe('100001001');
  const component = await resolveMaterialCreationReference({ specs: 'SHARED-10 CUSTOM', materialType: 'component' }, connection);
  expect(component.code).toBe('300001001');
});

test('an explicit cross-type reference requires a real target category and cannot carry its old classification', async () => {
  const args = { specs: 'SHARED-10 CROSS', materialType: 'component', referenceMaterialKeyword: '100001001' };
  await expect(resolveMaterialCreationReference(args, connection)).rejects.toMatchObject({ code: 'MATERIAL_TYPE_REFERENCE_MISMATCH' });
  const plan = await resolveMaterialCreation({ ...args, categoryKeyword: '300001' }, connection);
  expect(plan.materialDefinition).toMatchObject({ categoryId: 31, productCategoryId: 3, codePrefix: '300001',
    referenceAttributes: { category_id: 31, product_category_id: 3, material_type: 'component' } });
  expect(plan.snapshot.referenceMaterial.code).toBe('100001001');
});

test('the same type and different sources remain independent choices', async () => {
  const plan = await resolveMaterialCreation({ specs: 'SHARED-10 SOURCE', materialType: 'component', materialSourceType: 'internal' }, connection);
  expect(plan.materialDefinition).toMatchObject({ materialType: 'component', materialSourceId: 1,
    referenceAttributes: { material_type: 'component', material_source_id: 1 } });
});

test.each([
  ['不存在的分类', 'MATERIAL_CATEGORY_NOT_FOUND'], ['通用件', 'MATERIAL_CATEGORY_AMBIGUOUS'],
  ['零部件', 'MATERIAL_CATEGORY_REQUIRED'], ['产成品 / 产品系列', 'MATERIAL_CATEGORY_TYPE_MISMATCH'],
])('category %s returns an actionable classification error', async (categoryKeyword, code) => {
  await expect(resolveMaterialCreation({ name: '新物料', specs: 'UNKNOWN-900', materialType: 'component', categoryKeyword }, connection))
    .rejects.toMatchObject({ code, statusCode: 400 });
});

test('disabled and soft-deleted explicit categories are rejected instead of inventing an ID', async () => {
  database.exec('UPDATE categories SET status=0 WHERE id=31');
  await expect(resolveMaterialCreation({ name: '新物料', specs: 'UNKNOWN-900', categoryKeyword: '300001' }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_CATEGORY_NOT_FOUND' });
  database.exec("UPDATE categories SET status=1,deleted_at='2026-11-12' WHERE id=31");
  await expect(resolveMaterialCreation({ name: '新物料', specs: 'UNKNOWN-900', categoryKeyword: '300001' }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_CATEGORY_NOT_FOUND' });
});

test('unknown types are rejected and existing-model duplicate validation remains active', async () => {
  await expect(resolveMaterialCreation({ name: '新物料', specs: 'UNKNOWN-900', materialType: 'invented' }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_TYPE_INVALID' });
  await expect(resolveMaterialCreation({ specs: 'SHARED-10', materialType: 'component' }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_ALREADY_EXISTS' });
});

test('an explicitly selected manager resolves a real name to a stable account and persisted ID', async () => {
  const directory = jest.spyOn(UserDirectorySelectionService, 'resolveExplicitUserSelection');
  const plan = await resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: ' 李四 ' }, connection, { lock: true });
  expect(plan.args.managerKeyword).toBe('lisi');
  expect(plan.snapshot.manager).toMatchObject({ id: 12, username: 'lisi', real_name: '李四' });
  expect(plan.materialDefinition).toMatchObject({ managerId: 12, referenceAttributes: { manager_id: 12 } });
  expect(plan.data.manager).toBe('李四');
  expect(directory).toHaveBeenCalledWith('李四', { connection, lock: true });
  expect(queries.find(sql => sql.includes('FROM users WHERE id = ? AND status = 1'))).toContain('FOR UPDATE');
  expect(queries.every(sql => /^SELECT\b/.test(sql.trim()))).toBe(true);
});

test('an exact manager account takes precedence over another users identical display name', async () => {
  const plan = await resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: 'zhangsan' }, connection);
  expect(plan.materialDefinition.managerId).toBe(8);
  expect(plan.args.managerKeyword).toBe('zhangsan');
});

test('duplicate manager names require a real account and return only actual candidates', async () => {
  await expect(resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: '张三' }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_MANAGER_AMBIGUOUS', statusCode: 400,
      extra: { managerCandidates: [{ username: 'zhangsan', name: '张三' }, { username: 'zhangsan2', name: '张三' }] } });
});

test.each(['不存在的负责人', 'disabled', '停用负责人'])('manager %s cannot select a missing or disabled user', async managerKeyword => {
  await expect(resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_MANAGER_NOT_FOUND', statusCode: 400 });
});

test('an explicit manager replaces even an inactive reference manager without altering user permissions', async () => {
  database.exec('UPDATE materials SET manager_id=7 WHERE id=301; UPDATE users SET status=0 WHERE id=7');
  const plan = await resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: 'lisi' }, connection);
  expect(plan.materialDefinition).toMatchObject({ managerId: 12, referenceAttributes: { manager_id: 12 } });
  expect(plan.snapshot.manager.id).toBe(12);
  expect(plan.data.manager).toBe('李四');
  expect(database.prepare('SELECT status FROM users WHERE id=7').get().status).toBe(0);
});

test('an inherited manager remains unchanged when the request selects no new manager', async () => {
  database.exec('UPDATE materials SET manager_id=7 WHERE id=301');
  const plan = await resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component' }, connection);
  expect(plan.materialDefinition).toMatchObject({ managerId: 7, referenceAttributes: { manager_id: 7 } });
  expect(plan.data.manager).toBe('原负责人');
  expect(plan.args).not.toHaveProperty('managerKeyword');
});

test('manager names become stable accounts across a confirm-time display-name change', async () => {
  const first = await resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: '李四' }, connection);
  database.exec("UPDATE users SET real_name='改名后的负责人' WHERE id=12");
  const confirmed = await resolveMaterialCreation(first.args, connection, { lock: true });
  expect(confirmed.materialDefinition.managerId).toBe(12);
  expect(confirmed.args.managerKeyword).toBe('lisi');
});

test('the authoritative account selector uses the same Unicode and case normalization as authentication', async () => {
  const id = await UserDirectorySelectionService.resolveExplicitUserSelection('ＺＨＡＮＧＳＡＮ', { connection });
  expect(id).toBe(8);
});

test('an inactive exact account cannot fall back to another users identical directory name', async () => {
  database.exec("UPDATE users SET real_name='disabled' WHERE id=9");
  await expect(resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: 'disabled' }, connection))
    .rejects.toMatchObject({ code: 'MATERIAL_MANAGER_NOT_FOUND', statusCode: 400 });
});

test('the business resolver rechecks the directory-selected ID before using an inactive manager', async () => {
  database.exec('UPDATE users SET status=0 WHERE id=12');
  jest.spyOn(UserDirectorySelectionService, 'resolveExplicitUserSelection').mockResolvedValueOnce(12);
  await expect(resolveMaterialCreation({ specs: 'SHARED-10 MANAGER', materialType: 'component', managerKeyword: '李四' }, connection, { lock: true }))
    .rejects.toMatchObject({ code: 'MATERIAL_MANAGER_NOT_FOUND', statusCode: 400 });
});
