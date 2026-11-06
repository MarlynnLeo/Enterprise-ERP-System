const { DatabaseSync } = require('node:sqlite');

const finishedFamilies = [
  {
    id: 1,
    code: '100302001',
    model: 'KTC-50',
    name: '测试温度控制器',
    categoryId: 11,
    variants: ['KTC-50 BF06', 'KTC-50 BF07', 'KTC-50 BF08'],
  },
  {
    id: 2,
    code: '100201001',
    model: 'HRF-M5B',
    name: '测试脚踏开关',
    categoryId: 12,
    variants: ['HRF-M5B 3M HD01', 'HRF-M5B-5M HD02', 'HRF-M5B 10米 BF03'],
  },
  {
    id: 3,
    code: '100202001',
    model: 'HRF-HD6',
    name: '测试组合开关成品',
    categoryId: 13,
    variants: ['HRF-HD6 BF01', 'HRF-HD6 HQ', 'HRF-HD6 YA'],
  },
  {
    id: 4,
    code: '100401001',
    model: 'TEST-SW200',
    name: '测试按钮成品',
    categoryId: 14,
    variants: ['TEST-SW200 BF01', 'TEST-SW200 BF02', 'TEST-SW200 YA'],
  },
];

const componentFamilies = [
  {
    id: 101,
    code: '30010110012501',
    model: 'PVC-CAP',
    name: '测试塑料上盖',
    categoryId: 21,
    unitId: 1,
    variants: ['PVC-CAP BF01', 'PVC-CAP BF02', 'PVC-CAP BF03'],
  },
  {
    id: 102,
    code: '300201001',
    model: 'RVV-4C',
    name: '测试RVV电缆',
    categoryId: 22,
    unitId: 2,
    variants: ['RVV-4C 2M', 'RVV-4C 5M', 'RVV-4C 10M'],
  },
  {
    id: 103,
    code: '300301001',
    model: 'TEST-SCREW-M4',
    name: '测试紧固螺丝',
    categoryId: 23,
    unitId: 1,
    variants: ['TEST-SCREW-M4 ZINC', 'TEST-SCREW-M4 SS', 'TEST-SCREW-M4 BRASS'],
  },
];

const businessTables = [
  'materials',
  'bom_masters',
  'bom_details',
  'purchase_requisitions',
  'purchase_requisition_items',
  'inventory_ledger',
  'inventory_inbound',
  'inventory_inbound_items',
];
const selfScope = (id = 7) => ({
  type: 4,
  userId: id,
  departmentId: 10,
  departmentIds: [],
  locationIds: [],
});

/**
 * Real SQL and transactions, with only the mysql2 packet/locking dialect adapted.
 * This file intentionally has no Jest dependency so standalone model probes can
 * reuse it while their application service dependencies are injected separately.
 */
function createAiMaterialSandbox() {
  const database = new DatabaseSync(':memory:');
  const sqlExecutions = [];
  const connections = [];
  const permissions = new Map([
    [7, ['*']],
    [8, ['*']],
  ]);
  const scopes = new Map([
    [7, selfScope(7)],
    [8, selfScope(8)],
  ]);
  const faults = {};
  const actor = {
    user: { id: 7, username: 'operator', realName: '测试员', tokenVersion: 0 },
    method: 'POST',
  };
  let transactionQueue = Promise.resolve();
  let closed = false;

  database.function('FROM_UNIXTIME', (seconds) => new Date(Number(seconds) * 1000).toISOString());
  database.function('UNIX_TIMESTAMP', (value) => {
    const milliseconds = Date.parse(value);
    return Number.isFinite(milliseconds) ? milliseconds / 1000 : null;
  });
  database.exec(`
    CREATE TABLE units (id INTEGER PRIMARY KEY,name TEXT,code TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY AUTOINCREMENT,code TEXT UNIQUE,name TEXT,specs TEXT,
      unit_id INTEGER,supplier_id INTEGER,category_id INTEGER,product_category_id INTEGER,
      material_source_id INTEGER,inspection_method_id INTEGER,location_id INTEGER,production_group_id INTEGER,
      manager_id INTEGER,status INTEGER,remark TEXT,safety_stock REAL DEFAULT 0,min_stock REAL,max_stock REAL,
      material_type TEXT,material TEXT,drawing_no TEXT,color_code TEXT,location_detail TEXT,
      price REAL,cost_price REAL,tax_rate REAL,location_name TEXT,deleted_at TEXT);
    CREATE TABLE categories (id INTEGER PRIMARY KEY,parent_id INTEGER,name TEXT,code TEXT,level INTEGER,status INTEGER,deleted_at TEXT);
    CREATE TABLE coding_rules (id INTEGER PRIMARY KEY,business_type TEXT);
    CREATE TABLE material_sources (id INTEGER PRIMARY KEY,name TEXT,code TEXT,type TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE locations (id INTEGER PRIMARY KEY,name TEXT,code TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY,name TEXT,status INTEGER DEFAULT 1,deleted_at TEXT);
    CREATE TABLE inspection_methods (id INTEGER PRIMARY KEY,name TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE departments (id INTEGER PRIMARY KEY,name TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY AUTOINCREMENT,product_id INTEGER,version TEXT,status INTEGER,
      remark TEXT,attachment TEXT,created_by TEXT,updated_by TEXT,approved_by TEXT,approved_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP,deleted_at TEXT,
      UNIQUE(product_id,version));
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY AUTOINCREMENT,bom_id INTEGER,material_id INTEGER,
      position TEXT,quantity REAL,base_quantity REAL DEFAULT 1,is_critical INTEGER DEFAULT 0,unit_id INTEGER,
      remark TEXT,level INTEGER DEFAULT 1,parent_id INTEGER DEFAULT 0,has_sub_bom INTEGER DEFAULT 0,ref_bom_id INTEGER);
    CREATE TABLE bom_explosion_cache (bom_id INTEGER);
    CREATE TABLE users (id INTEGER PRIMARY KEY,username TEXT,real_name TEXT,avatar TEXT,status INTEGER,token_version INTEGER,department_id INTEGER);
    CREATE TABLE purchase_requisitions (id INTEGER PRIMARY KEY AUTOINCREMENT,requisition_number TEXT UNIQUE,
      request_date TEXT,requester TEXT,contract_code TEXT,real_name TEXT,remarks TEXT,status TEXT,source_type TEXT,
      source_id INTEGER,source_material_id INTEGER,created_by INTEGER,created_at TEXT,updated_at TEXT,deleted_at TEXT);
    CREATE TABLE purchase_requisition_items (id INTEGER PRIMARY KEY AUTOINCREMENT,requisition_id INTEGER,
      material_id INTEGER,material_code TEXT,material_name TEXT,specification TEXT,unit TEXT,unit_id INTEGER,quantity REAL);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY,requisition_id INTEGER,status TEXT,deleted_at TEXT);
    CREATE TABLE sales_orders (id INTEGER PRIMARY KEY,order_no TEXT,deleted_at TEXT);
    CREATE TABLE inventory_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT,material_id INTEGER NOT NULL,
      location_id INTEGER NOT NULL,transaction_type TEXT NOT NULL,transaction_no TEXT,reference_no TEXT,
      reference_type TEXT,quantity REAL NOT NULL,before_quantity REAL NOT NULL,after_quantity REAL NOT NULL,
      unit_id INTEGER,batch_number TEXT,operator TEXT NOT NULL,remark TEXT,unit_cost REAL,total_value REAL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE inventory_inbound (id INTEGER PRIMARY KEY AUTOINCREMENT,inbound_no TEXT UNIQUE,
      inbound_date TEXT,inbound_type TEXT,location_id INTEGER,status TEXT,operator TEXT,remark TEXT,
      created_by INTEGER,is_deleted INTEGER DEFAULT 0,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE inventory_inbound_items (id INTEGER PRIMARY KEY AUTOINCREMENT,inbound_id INTEGER,
      material_id INTEGER,material_code TEXT,material_name TEXT,specification TEXT,quantity REAL,
      unit TEXT,unit_id INTEGER,location_id INTEGER,batch_number TEXT,remark TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE ai_operations (id TEXT PRIMARY KEY,user_id INTEGER NOT NULL,auth_version TEXT NOT NULL,scope_hash TEXT NOT NULL,
      tool_name TEXT NOT NULL,args_json TEXT NOT NULL,snapshot_json TEXT NOT NULL,snapshot_hash TEXT NOT NULL,preview_json TEXT NOT NULL,
      confirmation_token TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',response_json TEXT,expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,completed_at TEXT);
    CREATE TABLE test_ai_audit (id INTEGER PRIMARY KEY AUTOINCREMENT,operation_id TEXT,outcome TEXT,connection_id INTEGER,body TEXT);
    INSERT INTO coding_rules VALUES (1,'material');
    INSERT INTO users VALUES (7,'operator','测试员',NULL,1,0,10),(8,'other','测试其他员',NULL,1,0,10);
    INSERT INTO units VALUES (1,'个','PCS',1,NULL),(2,'米','M',1,NULL),(3,'kg','KG',1,NULL);
    INSERT INTO categories VALUES (1,NULL,'测试成品','10',1,1,NULL),(2,NULL,'测试零件','30',1,1,NULL);
    INSERT INTO material_sources VALUES (1,'测试自制','SELF','internal',1,NULL),(2,'测试外购','BUY','external',1,NULL);
    INSERT INTO locations VALUES (1,'测试成品库','FINISHED',1,NULL),(2,'测试零件库','PARTS',1,NULL);
    INSERT INTO suppliers VALUES (1,'测试供应商',1,NULL);
    INSERT INTO inspection_methods VALUES (1,'测试全检',1,NULL);
    INSERT INTO departments VALUES (1,'测试生产组',1,NULL);
  `);

  function insertMaterial(profile) {
    const columns = Object.keys(profile);
    database
      .prepare(
        `INSERT INTO materials (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`
      )
      .run(...Object.values(profile));
  }
  for (const family of finishedFamilies) {
    database
      .prepare('INSERT INTO categories VALUES (?,1,?,?,2,1,NULL)')
      .run(family.categoryId, `测试${family.model}分类`, family.code.slice(0, -3));
    insertMaterial({
      id: family.id,
      code: family.code,
      name: family.name,
      specs: family.model,
      unit_id: 1,
      category_id: family.categoryId,
      product_category_id: 1,
      material_source_id: 1,
      location_id: 1,
      inspection_method_id: 1,
      production_group_id: 1,
      manager_id: 7,
      status: 1,
      safety_stock: 3,
      min_stock: 2,
      max_stock: 20,
      material_type: 'finished',
      drawing_no: `TEST-${family.model}`,
      price: 12.5,
      cost_price: 8,
      tax_rate: 0.13,
    });
  }
  for (const family of componentFamilies) {
    database
      .prepare('INSERT INTO categories VALUES (?,2,?,?,2,1,NULL)')
      .run(family.categoryId, `测试${family.model}分类`, family.code.slice(0, -3));
    insertMaterial({
      id: family.id,
      code: family.code,
      name: family.name,
      specs: family.model,
      unit_id: family.unitId,
      category_id: family.categoryId,
      product_category_id: 2,
      material_source_id: 2,
      location_id: 2,
      inspection_method_id: 1,
      supplier_id: 1,
      production_group_id: 1,
      manager_id: 7,
      status: 1,
      safety_stock: 5,
      min_stock: 2,
      max_stock: 50,
      material_type: 'component',
      drawing_no: `TEST-${family.model}`,
      material: '测试合成材质',
      color_code: 'TEST-GRAY',
      location_detail: '测试零件架 A1',
      price: 1.5,
      cost_price: 1,
      tax_rate: 0.13,
    });
  }
  insertMaterial({
    id: 104,
    code: 'TEST-ALT',
    name: '测试替代零件',
    specs: 'ALT-1',
    unit_id: 1,
    status: 1,
  });
  insertMaterial({
    id: 105,
    code: 'TEST-POWDER',
    name: '测试填充原料',
    specs: 'POWDER-1',
    unit_id: 3,
    status: 1,
  });
  insertMaterial({
    id: 201,
    code: 'TEST-ASSEMBLY',
    name: '测试装配组件',
    specs: 'ASSEMBLY-1',
    unit_id: 1,
    status: 1,
  });
  database.exec(`
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,created_by,updated_by)
      VALUES (500,201,'SUB-V1',2,'测试审核员','2026-11-01','operator','operator');
    INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (50001,500,105,0,1,3,1,0),(50002,500,103,2,1,1,1,0);
  `);
  for (const family of finishedFamilies) {
    const bomId = 100 + family.id;
    const parentId = 10000 + family.id * 10;
    database
      .prepare(
        'INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,created_by,updated_by) VALUES (?,?,?,2,?,?,?,?)'
      )
      .run(bomId, family.id, 'V1.0', '测试审核员', '2026-11-02', 'operator', 'operator');
    const insertDetail = database.prepare(
      'INSERT INTO bom_details (id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id,has_sub_bom,ref_bom_id) VALUES (?,?,?,?,?,?,?,?,?,?)'
    );
    insertDetail.run(parentId, bomId, 201, 3, 1, 1, 1, 0, 1, 500);
    insertDetail.run(parentId + 1, bomId, 102, 6, 2, 2, 2, parentId, 0, null);
    insertDetail.run(parentId + 2, bomId, 101, 0, 1, 1, 1, 0, 0, null);
    insertDetail.run(parentId + 3, bomId, 103, 4, 2, 1, 1, 0, 0, null);
    database.prepare('INSERT INTO bom_explosion_cache VALUES (?)').run(bomId);
  }

  // Formal inventory is a sum of signed ledger movements, never an archive
  // property. Seed both a receipt and an issue so copying the closing balance
  // or either historical movement into a new material is observable.
  const insertLedger = database.prepare(`INSERT INTO inventory_ledger
    (material_id,location_id,transaction_type,transaction_no,reference_no,reference_type,
     quantity,before_quantity,after_quantity,unit_id,batch_number,operator,remark,unit_cost,total_value)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insertInbound = database.prepare(`INSERT INTO inventory_inbound
    (inbound_no,inbound_date,inbound_type,location_id,status,operator,remark,created_by)
    VALUES (?,?,?,?,'completed','operator','合成测试历史入库',7)`);
  const insertInboundItem = database.prepare(`INSERT INTO inventory_inbound_items
    (inbound_id,material_id,material_code,material_name,specification,quantity,unit_id,location_id,batch_number,remark)
    VALUES (?,?,?,?,?,?,?,?,?,'合成测试历史入库明细')`);
  for (const [index, family] of [...finishedFamilies, ...componentFamilies].entries()) {
    const source = database.prepare('SELECT * FROM materials WHERE id=?').get(family.id);
    const received = source.unit_id === 2 ? 150.5 : 40 + index * 10;
    const issued = source.unit_id === 2 ? 7.25 : 3 + index;
    const inboundNo = `TEST-IN-${family.code}`;
    const outboundNo = `TEST-OUT-${family.code}`;
    const batch = `TEST-BATCH-${family.code}`;
    const receipt = insertInbound.run(inboundNo, '2026-11-01', 'other', source.location_id);
    insertInboundItem.run(
      Number(receipt.lastInsertRowid),
      source.id,
      source.code,
      source.name,
      source.specs,
      received,
      source.unit_id,
      source.location_id,
      batch
    );
    insertLedger.run(
      source.id,
      source.location_id,
      'other_inbound',
      inboundNo,
      inboundNo,
      'inbound',
      received,
      0,
      received,
      source.unit_id,
      batch,
      'operator',
      '合成测试历史入库',
      source.cost_price,
      received * source.cost_price
    );
    insertLedger.run(
      source.id,
      source.location_id,
      'other_outbound',
      outboundNo,
      outboundNo,
      'outbound',
      -issued,
      received,
      received - issued,
      source.unit_id,
      batch,
      'operator',
      '合成测试历史出库',
      source.cost_price,
      -issued * source.cost_price
    );
  }

  async function executeSql(sql, parameters = [], connectionId = null) {
    if (closed) throw new Error('Sandbox is closed');
    let query = sql
      .replace(/\s+FOR\s+(UPDATE|SHARE)\b/gi, '')
      .replace(/NOW\(\)/gi, 'CURRENT_TIMESTAMP');
    const values = [];
    let index = 0;
    query = query.replace(/\?/g, () => {
      const value = parameters[index++];
      if (Array.isArray(value)) {
        values.push(...value);
        return value.map(() => '?').join(',');
      }
      values.push(
        value instanceof Date
          ? value.toISOString()
          : typeof value === 'boolean'
            ? Number(value)
            : value === undefined
              ? null
              : value
      );
      return '?';
    });
    sqlExecutions.push({ sql: query, connectionId });
    const injected = faults.query?.(query, values);
    if (injected) throw injected;
    const statement = database.prepare(query);
    if (/^\s*SELECT/i.test(query)) return [statement.all(...values)];
    const result = statement.run(...values);
    return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
  }

  function newConnection() {
    let unlock;
    const connection = { id: connections.length + 1, active: false };
    connection.query = (sql, values) => executeSql(sql, values, connection.id);
    connection.execute = connection.query;
    connection.beginTransaction = async () => {
      const previous = transactionQueue;
      transactionQueue = new Promise((resolve) => {
        unlock = resolve;
      });
      await previous;
      database.exec('BEGIN IMMEDIATE');
      connection.active = true;
    };
    connection.commit = async () => {
      database.exec('COMMIT');
      connection.active = false;
      unlock?.();
      unlock = null;
      if (faults.commitResponseLost) {
        faults.commitResponseLost = false;
        throw Object.assign(new Error('Synthetic commit acknowledgement lost'), {
          code: 'ECONNRESET',
        });
      }
    };
    connection.rollback = async () => {
      if (connection.active) database.exec('ROLLBACK');
      connection.active = false;
      unlock?.();
      unlock = null;
    };
    connection.release = async () => {};
    connection.destroy = connection.rollback;
    connections.push(connection);
    return connection;
  }
  const pool = {
    query: (sql, values) => executeSql(sql, values),
    execute: (sql, values) => executeSql(sql, values),
    getConnection: async () => newConnection(),
  };
  const businessSnapshot = () =>
    Object.fromEntries(
      businessTables.map((table) => [
        table,
        database.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
      ])
    );
  const businessWrites = () =>
    sqlExecutions.filter(({ sql }) =>
      /^\s*(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+`?(?:materials|bom_masters|bom_details|purchase_requisitions|purchase_requisition_items|inventory_ledger|inventory_inbound|inventory_inbound_items)\b/i.test(
        sql
      )
    );
  const recordAudit = async (parameters, connection) => {
    await (connection || pool).execute(
      'INSERT INTO test_ai_audit (operation_id,outcome,connection_id,body) VALUES (?,?,?,?)',
      [
        parameters.response_body?.operationId || null,
        parameters.response_body?.outcome || null,
        connection?.id || null,
        JSON.stringify(parameters),
      ]
    );
  };

  return {
    database,
    pool,
    actor,
    permissions,
    scopes,
    faults,
    connections,
    sqlExecutions,
    finishedFamilies: finishedFamilies.map((family) => ({ ...family, bomId: 100 + family.id })),
    componentFamilies: componentFamilies.map((family) => ({ ...family })),
    businessSnapshot,
    businessWrites,
    recordAudit,
    insertMaterial,
    async close() {
      if (closed) return;
      for (const connection of connections) if (connection.active) await connection.rollback();
      database.close();
      closed = true;
    },
  };
}

module.exports = { createAiMaterialSandbox, finishedFamilies, componentFamilies, selfScope };
