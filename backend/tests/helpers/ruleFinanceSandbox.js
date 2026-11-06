const { DatabaseSync } = require('node:sqlite');

function createRuleFinanceSandbox() {
  const database = new DatabaseSync(':memory:');
  const executions = [];
  const connections = [];
  const faults = {};
  database.function('CURDATE', () => '2026-11-06');
  database.exec(`
    CREATE TABLE materials(id INTEGER PRIMARY KEY,code TEXT,name TEXT,specs TEXT,price REAL,cost_price REAL,
      status INTEGER DEFAULT 1,deleted_at TEXT,product_category_id INTEGER,category_id INTEGER,
      material_source_id INTEGER,inspection_method_id INTEGER,supplier_id INTEGER,production_group_id INTEGER,
      manager_id INTEGER,location_detail TEXT,safety_stock REAL,unit_id INTEGER DEFAULT 1,location_id INTEGER,
      drawing_no TEXT,color_code TEXT,material_type TEXT,min_stock REAL,max_stock REAL,remark TEXT,
      created_at TEXT,updated_at TEXT,location_name TEXT,tax_rate REAL);
    CREATE TABLE units(id INTEGER PRIMARY KEY,name TEXT,status INTEGER DEFAULT 1,deleted_at TEXT);
    CREATE TABLE bom_masters(id INTEGER PRIMARY KEY,product_id INTEGER,version TEXT,status INTEGER DEFAULT 1,
      approved_by TEXT,approved_at TEXT,deleted_at TEXT,remark TEXT,created_at TEXT,created_by TEXT,
      updated_at TEXT,updated_by TEXT,attachment TEXT);
    CREATE TABLE bom_details(id INTEGER PRIMARY KEY,bom_id INTEGER,material_id INTEGER,quantity REAL,
      base_quantity REAL DEFAULT 1,parent_id INTEGER DEFAULT 0,level INTEGER DEFAULT 1,
      has_sub_bom INTEGER DEFAULT 0,ref_bom_id INTEGER,unit_id INTEGER DEFAULT 1);
    CREATE TABLE standard_cost_versions(id INTEGER PRIMARY KEY,version_no TEXT,version_name TEXT,status TEXT,
      effective_date TEXT,expiry_date TEXT,remark TEXT,created_by TEXT,approved_by TEXT,approved_at TEXT,
      created_at TEXT,updated_at TEXT);
    CREATE TABLE standard_costs(id INTEGER PRIMARY KEY AUTOINCREMENT,version_id INTEGER,material_id INTEGER,
      product_id INTEGER,cost_element TEXT,standard_price REAL,effective_date TEXT,expiry_date TEXT,
      status TEXT,is_active INTEGER,source_type TEXT,operator TEXT);
    CREATE TABLE purchase_orders(id INTEGER PRIMARY KEY,status TEXT,created_at TEXT,deleted_at TEXT);
    CREATE TABLE purchase_order_items(id INTEGER PRIMARY KEY,order_id INTEGER,material_id INTEGER,
      price REAL,quantity REAL,unit_id INTEGER,unit TEXT);
    CREATE TABLE product_pricing(id INTEGER PRIMARY KEY AUTOINCREMENT,product_id INTEGER,cost_price REAL,
      suggested_price REAL,profit_margin REAL,version INTEGER,is_active INTEGER,effective_date TEXT,
      remarks TEXT,created_by INTEGER,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE product_pricing_strategies(id INTEGER PRIMARY KEY AUTOINCREMENT,pricing_id INTEGER,
      field_id INTEGER,field_value REAL);
    CREATE TABLE pricing_strategy_fields(id INTEGER PRIMARY KEY,field_name TEXT,field_label TEXT,
      field_type TEXT,unit TEXT,sort_order INTEGER,is_active INTEGER,is_additive INTEGER,deleted_at TEXT);
    CREATE TABLE user_pricing_settings(user_id INTEGER,settings_json TEXT);
    CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,real_name TEXT);
    CREATE TABLE bom_material_price_adjustments(id INTEGER PRIMARY KEY,product_id INTEGER,material_id INTEGER,
      original_price REAL,adjusted_price REAL,adjustment_reason TEXT,version INTEGER,is_active INTEGER);
    CREATE TABLE test_pricing_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,connection_id INTEGER,body TEXT);
    INSERT INTO materials(id,code,name,specs,cost_price,price) VALUES
      (1,'P-1','合成产品','TEST-P',0,0),(2,'C-2','合成子件','TEST-C',10,20);
    INSERT INTO units VALUES(1,'个',1,NULL);
    INSERT INTO users VALUES(7,'maker','制单员'),(8,'reviewer','审核员');
    INSERT INTO standard_cost_versions(id,version_no,version_name,status,effective_date,created_by)
      VALUES(41,'CV-TEST','合成成本版本','draft','2026-11-06','maker');
    INSERT INTO pricing_strategy_fields VALUES(7,'pack','包装','amount','元',1,1,1,NULL),
      (8,'waste','损耗','percentage','%',2,1,1,NULL),(9,'memo','信息','amount','元',3,1,0,NULL);
  `);

  async function execute(sql, parameters = [], connection = null) {
    let query = sql
      .replace(/\s+FOR\s+(?:UPDATE|SHARE)\b/gi, '')
      .replace(/DATE_SUB\(NOW\(\), INTERVAL 3 MONTH\)/gi, "date('2026-11-06','-3 months')")
      .replace(/NOW\(\)/gi, 'CURRENT_TIMESTAMP');
    let values = [];
    if (/VALUES\s+\?/i.test(query) && Array.isArray(parameters[0]?.[0])) {
      const rows = parameters[0];
      query = query.replace(
        /VALUES\s+\?/i,
        `VALUES ${rows.map((row) => `(${row.map(() => '?').join(',')})`).join(',')}`
      );
      values = rows.flat();
    } else {
      let index = 0;
      query = query.replace(/\?/g, () => {
        const value = parameters[index++];
        if (Array.isArray(value)) {
          values.push(...value);
          return value.map(() => '?').join(',');
        }
        values.push(value === undefined ? null : value);
        return '?';
      });
    }
    executions.push({ sql, connectionId: connection?.id ?? null, active: !!connection?.active });
    const failure = faults.query?.(query, values);
    if (failure) throw failure;
    const statement = database.prepare(query);
    if (/^\s*(SELECT|WITH)/i.test(query)) return [statement.all(...values)];
    const result = statement.run(...values);
    return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
  }
  const getConnection = async () => {
    const connection = { id: connections.length + 1, active: false };
    connection.query = (sql, values) => execute(sql, values, connection);
    connection.execute = connection.query;
    connection.beginTransaction = async () => {
      database.exec('BEGIN');
      connection.active = true;
    };
    connection.commit = async () => {
      database.exec('COMMIT');
      connection.active = false;
    };
    connection.rollback = async () => {
      if (connection.active) database.exec('ROLLBACK');
      connection.active = false;
    };
    connection.release = () => {};
    connections.push(connection);
    return connection;
  };
  const pool = {
    query: (sql, values) => execute(sql, values),
    execute: (sql, values) => execute(sql, values),
    getConnection,
  };
  const recordAudit = async (parameters, connection) => {
    if (faults.audit) throw new Error('Synthetic required audit failure');
    await (connection || pool).query(
      'INSERT INTO test_pricing_audit(connection_id,body) VALUES (?,?)',
      [connection?.id ?? null, JSON.stringify(parameters)]
    );
  };
  function seedBom({
    id = 11,
    productId = 1,
    quantity = 3,
    baseQuantity = 1,
    status = 1,
    approvedBy = 'reviewer',
    approvedAt = '2026-11-05',
    componentId = 2,
    parentId = 0,
    hasSubBom = 0,
    refBomId = null,
  } = {}) {
    database
      .prepare(
        'INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at) VALUES (?,?,?,?,?,?)'
      )
      .run(id, productId, `V${id}`, status, approvedBy, approvedAt);
    database
      .prepare(
        'INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,parent_id,has_sub_bom,ref_bom_id) VALUES (?,?,?,?,?,?,?,?)'
      )
      .run(id * 10, id, componentId, quantity, baseQuantity, parentId, hasSubBom, refBomId);
  }
  const snapshot = () =>
    Object.fromEntries(
      [
        'materials',
        'standard_cost_versions',
        'standard_costs',
        'product_pricing',
        'product_pricing_strategies',
        'test_pricing_audit',
      ].map((table) => [table, database.prepare(`SELECT * FROM ${table} ORDER BY id`).all()])
    );
  return {
    database,
    executions,
    connections,
    faults,
    pool,
    getConnection,
    recordAudit,
    seedBom,
    snapshot,
    close: () => database.close(),
  };
}

module.exports = { createRuleFinanceSandbox };
