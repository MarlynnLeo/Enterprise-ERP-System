const { createAiMaterialSandbox, selfScope } = require('./aiMaterialSandbox');

// Extension for other business flows. The existing material matrix fixture is
// unchanged; all added business data belongs to this SQLite memory database.
function createAiOtherBusinessSandbox() {
  const sandbox = createAiMaterialSandbox();
  const db = sandbox.database;
  const schema = (table, columns) => {
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(table);
    if (!exists) db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY AUTOINCREMENT)`);
    const names = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((field) => field.name)
    );
    for (const [column, type] of Object.entries(columns)) {
      if (!names.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  };
  const insert = (table, row) => {
    const names = Object.keys(row);
    db.prepare(
      `INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`
    ).run(...Object.values(row));
  };
  const auditFields = {
    created_by: 'INTEGER',
    updated_by: 'INTEGER',
    created_at: 'TEXT',
    updated_at: 'TEXT',
    deleted_at: 'TEXT',
  };
  const columnTypes = (names, type = 'TEXT') =>
    Object.fromEntries(names.split(' ').map((name) => [name, type]));
  db.function('CONCAT', { varargs: true }, (...values) => values.join(''));
  db.function('LEAST', { varargs: true }, (...values) => Math.min(...values.map(Number)));
  db.function('GREATEST', { varargs: true }, (...values) => Math.max(...values.map(Number)));
  db.function('DATE_FORMAT', (value, format) =>
    value == null
      ? null
      : String(value)
          .replace('T', ' ')
          .slice(0, format.includes('%H') ? 19 : 10)
  );
  db.function('JSON_CONTAINS', (container, value) => {
    try {
      return Number(JSON.parse(container).includes(JSON.parse(String(value))));
    } catch {
      return 0;
    }
  });
  db.function('JSON_VALID', (value) => {
    if (value == null) return 0;
    try {
      JSON.parse(String(value));
      return 1;
    } catch {
      return 0;
    }
  });
  db.function('JSON_QUOTE', (value) => JSON.stringify(value == null ? '' : String(value)));
  db.function('regexp', (pattern, value) => Number(new RegExp(pattern).test(String(value || ''))));

  schema('materials', { ...auditFields });
  schema('users', { deleted_at: 'TEXT', signature_code: 'TEXT' });
  schema('departments', { code: 'TEXT', parent_id: 'INTEGER' });
  schema('suppliers', columnTypes('code contact_person contact_phone'));
  schema('customers', {
    ...columnTypes('code name contact_person contact_phone address'),
    ...auditFields,
  });
  schema('roles', { status: 'INTEGER', is_super_admin: 'INTEGER' });
  schema('user_roles', { user_id: 'INTEGER', role_id: 'INTEGER' });
  schema('inventory_stock_balances', {
    material_id: 'INTEGER',
    location_id: 'INTEGER',
    quantity: 'REAL',
    batch_number: 'TEXT',
    updated_at: 'TEXT',
  });
  schema('inventory_outbound', {
    production_task_id: 'INTEGER',
    reference_id: 'INTEGER',
    order_id: 'INTEGER',
    ...columnTypes('reference_type source_task_ids status outbound_no outbound_date'),
    ...auditFields,
  });
  schema('sales_outbound', { order_id: 'INTEGER', status: 'TEXT', related_orders: 'TEXT', ...auditFields });
  schema('sales_outbound_items', {
    outbound_id: 'INTEGER',
    product_id: 'INTEGER',
    source_order_id: 'INTEGER',
    quantity: 'REAL',
    price: 'REAL',
    amount: 'REAL',
    source_order_no: 'TEXT',
  });
  schema('sales_orders', {
    customer_id: 'INTEGER',
    is_locked: 'INTEGER',
    locked_by: 'INTEGER',
    total_amount: 'REAL',
    ...columnTypes('status delivery_date contract_code remarks locked_at lock_reason'),
    ...auditFields,
  });
  schema('sales_order_items', {
    order_id: 'INTEGER',
    material_id: 'INTEGER',
    unit_id: 'INTEGER',
    quantity: 'REAL',
    unit_price: 'REAL',
    ...columnTypes('product_code product_specs remark'),
  });
  schema('purchase_orders', {
    supplier_id: 'INTEGER',
    total_amount: 'REAL',
    ...columnTypes(
      'order_no order_date supplier_name expected_delivery_date delivery_date contract_code remarks'
    ),
    ...auditFields,
  });
  schema('purchase_requisition_items', {
    estimated_price: 'REAL',
    remarks: 'TEXT',
    created_at: 'TEXT',
    updated_at: 'TEXT',
  });
  schema('purchase_order_items', {
    order_id: 'INTEGER',
    material_id: 'INTEGER',
    unit_id: 'INTEGER',
    quantity: 'REAL',
    unit_price: 'REAL',
    received_quantity: 'REAL',
    warehoused_quantity: 'REAL',
    ...columnTypes('material_code material_name specification remark'),
  });
  schema('purchase_receipts', {
    order_id: 'INTEGER',
    supplier_id: 'INTEGER',
    warehouse_id: 'INTEGER',
    inspection_id: 'INTEGER',
    total_amount: 'REAL',
    ...columnTypes(
      'receipt_no receipt_date order_no supplier_name warehouse_name status operator remarks'
    ),
    ...auditFields,
  });
  schema('purchase_receipt_items', {
    receipt_id: 'INTEGER',
    material_id: 'INTEGER',
    qualified_quantity: 'REAL',
    quantity: 'REAL',
    unqualified_quantity: 'REAL',
    unit_id: 'INTEGER',
    unit_price: 'REAL',
    ...columnTypes('material_code material_name specification unit batch_number'),
  });
  schema('production_plans', {
    product_id: 'INTEGER',
    department_id: 'INTEGER',
    bom_id: 'INTEGER',
    quantity: 'REAL',
    pushed_quantity: 'REAL',
    ...columnTypes(
      'code name start_date end_date delivery_date status remark contract_code bom_version'
    ),
    ...auditFields,
  });
  schema('production_plan_materials', {
    plan_id: 'INTEGER',
    material_id: 'INTEGER',
    required_quantity: 'REAL',
  });
  schema('production_tasks', {
    plan_id: 'INTEGER',
    product_id: 'INTEGER',
    cost_center_id: 'INTEGER',
    quantity: 'REAL',
    completed_quantity: 'REAL',
    progress: 'REAL',
    ...columnTypes(
      'code start_date expected_end_date actual_start_time actual_end_date status manager remarks'
    ),
    ...auditFields,
  });
  schema('production_processes', {
    task_id: 'INTEGER',
    sequence: 'INTEGER',
    quantity: 'REAL',
    progress: 'REAL',
    standard_hours: 'REAL',
    station_id: 'INTEGER',
    template_detail_id: 'INTEGER',
    ...columnTypes(
      'process_name status description remarks process_snapshot planned_start_time planned_end_time actual_start_time actual_end_time'
    ),
    ...auditFields,
  });
  schema('production_reports', {
    task_id: 'INTEGER',
    process_id: 'INTEGER',
    qualified_quantity: 'REAL',
    defective_quantity: 'REAL',
    actual_hours: 'REAL',
    ...columnTypes('report_no process_name operator_name report_time remarks'),
    ...auditFields,
  });
  schema('quality_inspections', {
    material_id: 'INTEGER',
    product_id: 'INTEGER',
    reference_id: 'INTEGER',
    inspector_id: 'INTEGER',
    quantity: 'REAL',
    qualified_quantity: 'REAL',
    unqualified_quantity: 'REAL',
    sample_quantity: 'REAL',
    ...columnTypes(
      'inspection_no inspection_type product_name product_code reference_no batch_no planned_date inspection_date status unit result inspector'
    ),
    ...auditFields,
  });
  schema('process_inspection_punch_records', { inspection_id: 'INTEGER' });
  schema('nonconforming_products', {
    material_id: 'INTEGER',
    inspection_id: 'INTEGER',
    quantity: 'REAL',
    handled_quantity: 'REAL',
    ...columnTypes(
      'ncp_no material_code material_name batch_no unit defect_type defect_description severity disposition status responsible_person'
    ),
    ...auditFields,
  });
  schema('equipment', {
    is_active: 'INTEGER',
    ...columnTypes(
      'code name model manufacturer purchase_date inspection_date next_inspection_date location status responsible_person description specs'
    ),
    ...auditFields,
  });
  const invoiceColumns = {
    customer_id: 'INTEGER',
    supplier_id: 'INTEGER',
    source_id: 'INTEGER',
    approved_by: 'INTEGER',
    total_amount: 'REAL',
    amount_excluding_tax: 'REAL',
    tax_amount: 'REAL',
    tax_rate: 'REAL',
    paid_amount: 'REAL',
    balance_amount: 'REAL',
    exchange_rate: 'REAL',
    ...columnTypes(
      'invoice_number customer_invoice_number supplier_invoice_number invoice_date due_date status currency_code terms source_type approved_at'
    ),
    ...auditFields,
  };
  schema('ar_invoices', invoiceColumns);
  schema('ap_invoices', invoiceColumns);
  schema('document_links', {
    source_id: 'INTEGER',
    target_id: 'INTEGER',
    ...columnTypes('source_type target_type'),
  });
  schema('gl_entries', {
    is_reversed: 'INTEGER',
    ...columnTypes('voucher_word voucher_number entry_number'),
  });

  insert('departments', { id: 20, name: '生产部', code: '10005', parent_id: null, status: 1 });
  insert('departments', { id: 10, name: '测试车间A', code: '1000510', parent_id: 20, status: 1 });
  insert('departments', { id: 11, name: '测试车间B', code: '1000511', parent_id: 20, status: 1 });
  db.prepare('UPDATE users SET department_id=20,signature_code=? WHERE id=7').run('AUD-SIGN-7');
  db.prepare('UPDATE suppliers SET code=?,contact_person=?,contact_phone=? WHERE id=1').run(
    'SUP-AUD',
    '测试联系人',
    '00000000'
  );
  insert('customers', {
    id: 1,
    code: 'CUSTOMER-AUD',
    name: '测试客户',
    contact_person: '测试客户联系人',
    contact_phone: '00000000',
    address: '测试送货地址',
  });
  const profiles = [
    {
      id: 601,
      code: 'AUD-FG-01',
      name: '测试成品',
      specs: 'AUD-FINISHED',
      unit_id: 1,
      category_id: 14,
      material_type: 'finished',
      material_source_id: 1,
      location_id: 1,
      quantity: 12,
    },
    {
      id: 602,
      code: 'AUD-WIRE-01',
      name: '测试线材',
      specs: 'AUD-WIRE-4C',
      unit_id: 2,
      category_id: 22,
      material_type: 'raw',
      material_source_id: 2,
      location_id: 2,
      quantity: 5,
    },
    {
      id: 603,
      code: 'AUD-SHELL-01',
      name: '测试外壳',
      specs: 'AUD-SHELL-BF',
      unit_id: 1,
      category_id: 21,
      material_type: 'component',
      material_source_id: 2,
      location_id: 2,
      quantity: 30,
    },
  ];
  for (const { quantity, ...profile } of profiles) {
    sandbox.insertMaterial({
      ...profile,
      status: 1,
      supplier_id: 1,
      min_stock: 10,
      max_stock: 100,
      cost_price: 2,
      production_group_id: 10,
      created_at: '2026-11-05 08:00:00',
      updated_at: '2026-11-05 08:00:00',
    });
    insert('inventory_ledger', {
      material_id: profile.id,
      location_id: profile.location_id,
      transaction_type: 'other_inbound',
      quantity,
      before_quantity: 0,
      after_quantity: quantity,
      operator: 'operator',
      batch_number: 'AUD-LOT',
      updated_at: '2026-11-06 12:00:00',
    });
    insert('inventory_stock_balances', {
      material_id: profile.id,
      location_id: profile.location_id,
      quantity,
      batch_number: 'AUD-LOT',
      updated_at: '2026-11-06 12:00:00',
    });
  }
  insert('inventory_ledger', {
    material_id: 602,
    location_id: 1,
    transaction_type: 'other_inbound',
    quantity: 2,
    before_quantity: 0,
    after_quantity: 2,
    operator: 'operator',
    batch_number: 'AUD-LOT-2',
    updated_at: '2026-11-06 12:00:00',
  });
  insert('inventory_stock_balances', {
    material_id: 602,
    location_id: 1,
    quantity: 2,
    batch_number: 'AUD-LOT-2',
    updated_at: '2026-11-06 12:00:00',
  });

  for (let index = 1; index <= 3; index += 1) {
    const materialId = 600 + index;
    const owner = index === 2 ? 8 : 7;
    const department = index === 2 ? 11 : 10;
    const createdAt =
      index === 1 ? '2026-11-05 08:00:00' : `2026-11-06 ${index === 2 ? '10' : '18'}:00:00`;
    const suffix = String(index).padStart(2, '0');
    insert('sales_orders', {
      id: 700 + index,
      order_no: `SO-AUD-${suffix}`,
      customer_id: 1,
      status: ['draft', 'confirmed', 'completed'][index - 1],
      total_amount: index * 20,
      contract_code: `CONTRACT-AUD-${suffix}`,
      created_by: owner,
      created_at: createdAt,
      updated_at: createdAt,
      delivery_date: '2026-11-10',
      is_locked: 0,
    });
    insert('sales_order_items', {
      order_id: 700 + index,
      material_id: materialId,
      quantity: index * 2,
      unit_price: 10,
      product_code: profiles[index - 1].code,
      product_specs: profiles[index - 1].specs,
    });
    insert('purchase_orders', {
      id: 800 + index,
      order_no: `PO-AUD-${suffix}`,
      order_date: createdAt.slice(0, 10),
      supplier_id: 1,
      status: ['pending', 'approved', 'completed'][index - 1],
      total_amount: index * 30,
      created_by: owner,
      created_at: createdAt,
      updated_at: createdAt,
    });
    insert('purchase_order_items', {
      order_id: 800 + index,
      material_id: materialId,
      material_code: profiles[index - 1].code,
      material_name: profiles[index - 1].name,
      specification: profiles[index - 1].specs,
      unit_id: profiles[index - 1].unit_id,
      quantity: index * 3,
      unit_price: 10,
      received_quantity: index * 2,
      warehoused_quantity: index,
    });
    insert('purchase_receipts', {
      id: 900 + index,
      receipt_no: `RC-AUD-${suffix}`,
      receipt_date: createdAt.slice(0, 10),
      order_id: 800 + index,
      order_no: `PO-AUD-${suffix}`,
      supplier_id: 1,
      warehouse_id: 2,
      inspection_id: 1400 + index,
      status: ['draft', 'inspected', 'completed'][index - 1],
      operator: 'operator',
      total_amount: index * 20,
      created_by: owner,
      created_at: createdAt,
      updated_at: createdAt,
    });
    insert('purchase_receipt_items', {
      receipt_id: 900 + index,
      material_id: materialId,
      quantity: 10,
      qualified_quantity: 8,
      unqualified_quantity: 2,
      unit_id: profiles[index - 1].unit_id,
      unit: index === 2 ? '米' : '个',
      unit_price: 2,
    });
    insert('production_plans', {
      id: 1100 + index,
      code: `PP-AUD-${suffix}`,
      name: `测试生产计划${suffix}`,
      product_id: materialId,
      department_id: department,
      status: ['draft', 'in_progress', 'completed'][index - 1],
      quantity: 20 + index,
      pushed_quantity: 10,
      start_date: '2026-11-05',
      end_date: '2026-11-10',
      delivery_date: '2026-11-10',
      created_by: owner,
      created_at: createdAt,
    });
    insert('production_tasks', {
      id: 1200 + index,
      code: `TASK-AUD-${suffix}`,
      plan_id: 1100 + index,
      product_id: materialId,
      status: ['in_progress', 'completed', 'pending'][index - 1],
      manager: index === 2 ? '测试车间B' : '测试车间A',
      quantity: 20 + index,
      completed_quantity: index * 4,
      progress: 20,
      created_by: owner,
      created_at: createdAt,
      start_date: '2026-11-05',
      expected_end_date: '2026-11-10',
    });
    insert('production_processes', {
      id: 1250 + index,
      task_id: 1200 + index,
      process_name: '测试装配',
      sequence: 1,
      quantity: 20 + index,
      standard_hours: 0.1,
      status: 'in_progress',
      progress: 20,
    });
    insert('production_reports', {
      id: 1300 + index,
      report_no: `REPORT-AUD-${suffix}`,
      task_id: 1200 + index,
      process_id: 1250 + index,
      process_name: '测试装配',
      operator_name: index === 2 ? '测试操作工二' : '测试操作工一',
      qualified_quantity: index * 4,
      defective_quantity: 2,
      actual_hours: 1.5,
      report_time: createdAt,
      created_by: owner,
      created_at: createdAt,
    });
    for (const [offset, type, prefix] of [
      [0, 'incoming', 'IQC'],
      [10, 'process', 'IPQC'],
      [20, 'final', 'FQC'],
    ]) {
      insert('quality_inspections', {
        id: 1400 + offset + index,
        inspection_no: `${prefix}-AUD-${suffix}`,
        inspection_type: type,
        material_id: materialId,
        product_id: materialId,
        reference_id: 1200 + index,
        reference_no: `PO-AUD-${suffix}`,
        inspector_id: owner,
        quantity: 100,
        qualified_quantity: 98,
        unqualified_quantity: 2,
        sample_quantity: 10,
        planned_date: createdAt.slice(0, 10),
        inspection_date: createdAt.slice(0, 10),
        status: 'completed',
        unit: index === 2 ? '米' : '个',
        created_by: owner,
        created_at: createdAt,
      });
    }
    insert('nonconforming_products', {
      id: 1500 + index,
      ncp_no: `NCP-AUD-${suffix}`,
      material_id: materialId,
      inspection_id: 1400 + index,
      material_code: profiles[index - 1].code,
      material_name: profiles[index - 1].name,
      quantity: 2,
      handled_quantity: 0,
      unit: index === 2 ? '米' : '个',
      defect_type: '测试外观',
      defect_description: '合成测试缺陷',
      severity: 'minor',
      disposition: 'rework',
      status: ['pending', 'processing', 'completed'][index - 1],
      created_by: owner,
      created_at: createdAt,
    });
    insert('equipment', {
      id: 1600 + index,
      code: `EQ-AUD-${suffix}`,
      name: `测试设备${suffix}`,
      model: `AUD-EQUIPMENT-${suffix}`,
      status: ['normal', 'maintenance', 'fault'][index - 1],
      location: index === 2 ? '测试车间B' : '测试车间A',
      responsible_person: '测试设备员',
      is_active: 1,
      created_at: createdAt,
    });
    for (const side of ['ar', 'ap']) {
      insert(`${side}_invoices`, {
        id: (side === 'ar' ? 1700 : 1710) + index,
        invoice_number: `${side.toUpperCase()}-AUD-${suffix}`,
        customer_id: 1,
        supplier_id: 1,
        customer_invoice_number: `CUST-INVOICE-${suffix}`,
        supplier_invoice_number: `SUP-INVOICE-${suffix}`,
        invoice_date: createdAt.slice(0, 10),
        due_date: '2026-11-30',
        total_amount: index * 20,
        amount_excluding_tax: index * 18,
        tax_amount: index * 2,
        tax_rate: 0.13,
        paid_amount: index * 5,
        balance_amount: index * 15,
        currency_code: 'CNY',
        exchange_rate: 1,
        status: 'confirmed',
        source_type: side === 'ar' ? 'sales_order' : 'purchase_order',
        source_id: (side === 'ar' ? 700 : 800) + index,
        created_by: owner,
        created_at: createdAt,
      });
    }
  }
  insert('purchase_requisitions', {
    id: 1801,
    requisition_number: 'PR-AUD-DRAFT',
    request_date: '2026-11-06',
    requester: 'operator',
    status: 'draft',
    created_by: 7,
  });
  insert('purchase_requisitions', {
    id: 1802,
    requisition_number: 'PR-AUD-APPROVED',
    request_date: '2026-11-06',
    requester: 'operator',
    status: 'approved',
    created_by: 7,
  });
  for (const requisitionId of [1801, 1802])
    insert('purchase_requisition_items', {
      requisition_id: requisitionId,
      material_id: 602,
      material_code: 'AUD-WIRE-01',
      material_name: '测试线材',
      specification: 'AUD-WIRE-4C',
      unit: '米',
      unit_id: 2,
      quantity: 13,
    });
  sandbox.scopes.set(7, { ...selfScope(7), type: 1 });
  sandbox.scopes.set(8, { ...selfScope(8), type: 1 });

  const adaptSql = (sql) =>
    sql.replace(/DATE_ADD\((\?),\s*INTERVAL\s+1\s+DAY\)/giu, "datetime($1, '+1 day')");
  const capturedQueries = [];
  const wrap = (target) => {
    const query = target.query.bind(target);
    target.query = (sql, parameters = []) => {
      capturedQueries.push({ sql, parameters: [...parameters] });
      return query(adaptSql(sql), parameters);
    };
    target.execute = target.query;
    return target;
  };
  const getConnection = sandbox.pool.getConnection.bind(sandbox.pool);
  wrap(sandbox.pool);
  sandbox.pool.getConnection = async () => wrap(await getConnection());
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all()
    .map(({ name }) => name)
    .filter((name) => !['ai_operations', 'test_ai_audit'].includes(name));
  const snapshot = () =>
    Object.fromEntries(
      tables.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()])
    );
  return { ...sandbox, profiles, capturedQueries, snapshot, tables };
}

module.exports = { createAiOtherBusinessSandbox };
