jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/NotificationService', () => ({
  notifyByPermissions: jest.fn().mockResolvedValue({ inserted: 1 }),
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generatePurchaseRequisitionCode: jest.fn().mockResolvedValue('PR-SECOND') },
}));
jest.mock('../../src/config/businessRulesConfig', () => ({
  getModuleRules: jest.fn().mockResolvedValue({
    autoCreatePROnIssueShortage: true,
    autoSubmitPROnIssueShortage: false,
  }),
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const {
  getPendingRequisitionQtyByMaterial,
} = require('../../src/services/business/PendingPurchaseCoverageService');
const {
  createRequisitionFromOutboundShortage,
} = require('../../src/services/business/ShortageRequisitionService');

let fixture;
let connection;
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.function('NOW', () => '2026-11-10 10:00:00');
  fixture.function('GREATEST', { varargs: true }, (...values) => Math.max(...values));
  fixture.function('LEAST', { varargs: true }, (...values) => Math.min(...values));
  fixture.exec(`
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT, unit_id INTEGER,
      min_stock REAL, location_id INTEGER, supplier_id INTEGER, status INTEGER, deleted_at TEXT);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, status INTEGER);
    CREATE TABLE purchase_requisitions (id INTEGER PRIMARY KEY, requisition_number TEXT, request_date TEXT,
      requester TEXT, real_name TEXT, remarks TEXT, status TEXT, source_type TEXT, source_id INTEGER,
      source_material_id INTEGER, created_by INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE purchase_requisition_items (id INTEGER PRIMARY KEY, requisition_id INTEGER, material_id INTEGER,
      material_code TEXT, material_name TEXT, specification TEXT, unit TEXT, unit_id INTEGER, quantity REAL);
    CREATE TABLE purchase_orders (id INTEGER PRIMARY KEY, order_no TEXT, requisition_id INTEGER, status TEXT, deleted_at TEXT);
    CREATE TABLE purchase_order_items (id INTEGER PRIMARY KEY, order_id INTEGER, material_id INTEGER,
      quantity REAL, received_quantity REAL, warehoused_quantity REAL);
    CREATE TABLE purchase_receipts (id INTEGER PRIMARY KEY, receipt_no TEXT, order_id INTEGER, status TEXT, deleted_at TEXT);
    CREATE TABLE purchase_receipt_items (id INTEGER PRIMARY KEY, receipt_id INTEGER, order_item_id INTEGER,
      material_id INTEGER, quantity REAL, received_quantity REAL, qualified_quantity REAL);
    CREATE TABLE purchase_returns (id INTEGER PRIMARY KEY, return_no TEXT, receipt_id INTEGER, status TEXT,
      source_type TEXT, deleted_at TEXT);
    CREATE TABLE purchase_return_items (id INTEGER PRIMARY KEY, return_id INTEGER, receipt_item_id INTEGER,
      material_id INTEGER, return_quantity REAL);
    CREATE TABLE inventory_posting_documents (id INTEGER PRIMARY KEY, source_type TEXT, source_id INTEGER, source_no TEXT,
      posting_kind TEXT, finance_status TEXT, original_posting_document_id INTEGER);
    CREATE TABLE inventory_posting_lines (id INTEGER PRIMARY KEY, posting_document_id INTEGER, material_id INTEGER,
      source_line_key TEXT, signed_quantity REAL, transaction_type TEXT, reference_type TEXT, reference_no TEXT, payload_json TEXT);
    CREATE TABLE inventory_ledger (id INTEGER PRIMARY KEY, material_id INTEGER, location_id INTEGER,
      transaction_type TEXT, reference_type TEXT, reference_no TEXT, quantity REAL, purchase_order_id INTEGER,
      receipt_id INTEGER, receipt_no TEXT, posting_document_id INTEGER, posting_line_id INTEGER, reversal_of_ledger_id INTEGER);
    INSERT INTO units VALUES (1, '个');
    INSERT INTO materials VALUES (7, 'RAW-7', '原料', '标准', 1, 10, 1, NULL, 1, NULL);
    INSERT INTO purchase_requisitions (id, requisition_number, status) VALUES (1, 'PR-FIRST', 'completed');
    INSERT INTO purchase_requisition_items (id, requisition_id, material_id, quantity) VALUES (1, 1, 7, 12);
    INSERT INTO purchase_orders VALUES (1, 'PO-FIRST', 1, 'completed', NULL);
    INSERT INTO purchase_order_items VALUES (1, 1, 7, 12, 12, 12);
    INSERT INTO purchase_receipts VALUES (1, 'RC-FIRST', 1, 'completed', NULL);
    INSERT INTO purchase_receipt_items VALUES (1, 1, 1, 7, 12, 12, 12);
    INSERT INTO inventory_posting_documents VALUES (1, 'purchase_receipt', 1, 'RC-FIRST', 'movement', 'approved', NULL);
    INSERT INTO inventory_posting_lines VALUES (1, 1, 7, 'receipt-1', 12, 'purchase_inbound', 'purchase_receipt', 'RC-FIRST', '{}');
    INSERT INTO inventory_ledger VALUES (1, 7, 1, 'purchase_inbound', 'purchase_receipt', 'RC-FIRST', 12, 1, 1, 'RC-FIRST', 1, 1, NULL);
  `);
  connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(async (sql, params = []) => {
      if (sql.includes('FROM information_schema.COLUMNS')) return [[]];
      const statement = fixture.prepare(sql);
      if (statement.columns().length) return [statement.all(...params)];
      const result = statement.run(...params);
      return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => fixture.close());

test('completed requisitions already received and posted are not forever classified as pending purchase', async () => {
  const coverage = await getPendingRequisitionQtyByMaterial(connection, [7]);
  expect(coverage.get(7) || 0).toBe(0);
});

test('a full stock scan stays within MySQL bind limits even with many requested materials', async () => {
  const materialIds = Array.from({ length: 20000 }, (_, index) => index + 1);
  const coverage = await getPendingRequisitionQtyByMaterial(connection, materialIds);
  expect(coverage.get(7) || 0).toBe(0);
  expect(connection.execute.mock.calls.every(([, params]) => params.length <= 65535)).toBe(true);
});

test('creates the second replenishment after the first posted purchase was consumed and deduplicates that new draft', async () => {
  expect(await pending()).toBe(0);

  const second = await createRequisitionFromOutboundShortage(connection, {
    outboundId: 201,
    outboundNo: 'OUT-201',
    operator: 'system',
    shortageItems: [
      {
        material_id: 7,
        material_code: 'RAW-7',
        material_name: '原料',
        unit_id: 1,
        unit_name: '个',
        shortage_quantity: 10,
      },
    ],
  });

  expect(second).toEqual(
    expect.objectContaining({ created: true, requisitionNo: 'PR-SECOND' })
  );
  expect(fixture.prepare('SELECT COUNT(*) AS total FROM purchase_requisitions').get().total).toBe(
    2
  );
  expect(
    fixture
      .prepare('SELECT quantity FROM purchase_requisition_items WHERE requisition_id = ?')
      .get(second.requisitionId).quantity
  ).toBe(10);

  const repeated = await createRequisitionFromOutboundShortage(connection, {
    outboundId: 202,
    outboundNo: 'OUT-202',
    operator: 'system',
    shortageItems: [
      {
        material_id: 7,
        material_code: 'RAW-7',
        material_name: '原料',
        unit_id: 1,
        unit_name: '个',
        shortage_quantity: 10,
      },
    ],
  });
  expect(repeated).toEqual(
    expect.objectContaining({ created: false, reason: 'already_covered_by_pending_pr' })
  );
  expect(fixture.prepare('SELECT COUNT(*) AS total FROM purchase_requisitions').get().total).toBe(
    2
  );
});

async function pending() {
  return (await getPendingRequisitionQtyByMaterial(connection, [7])).get(7) || 0;
}

function unpostReceipt() {
  fixture.exec('DELETE FROM inventory_ledger');
}

function returnDocument(status = 'completed') {
  fixture
    .prepare('INSERT INTO purchase_returns VALUES (1, ?, 1, ?, ?, NULL)')
    .run('RT-FIRST', status, 'warehouse');
  fixture.exec('INSERT INTO purchase_return_items VALUES (1, 1, 1, 7, 3)');
}

function returnMovement(id = 2, quantity = -3) {
  fixture
    .prepare(
      `INSERT INTO inventory_ledger
    (id, material_id, location_id, transaction_type, reference_type, reference_no, quantity)
    VALUES (?, 7, 1, 'purchase_return', 'purchase_return', 'RT-FIRST', ?)`
    )
    .run(id, quantity);
}

test.each(['draft', 'submitted', 'approved'])(
  'retains the quantity of an unconverted %s requisition',
  async (status) => {
    unpostReceipt();
    fixture.exec('DELETE FROM purchase_receipts; DELETE FROM purchase_orders');
    fixture.prepare('UPDATE purchase_requisitions SET status = ?').run(status);
    expect(await pending()).toBe(12);
  }
);

test('completed only means converted to an order and keeps all quantity while that order has not received stock', async () => {
  unpostReceipt();
  fixture.exec(
    "UPDATE purchase_orders SET status = 'approved'; UPDATE purchase_order_items SET received_quantity = 0, warehoused_quantity = 0; UPDATE purchase_receipts SET status = 'draft'"
  );
  expect(await pending()).toBe(12);
});

test.each(['draft', 'inspected', 'completed'])(
  'an unposted %s receipt is still pending, including completed warehouse counters',
  async (status) => {
    unpostReceipt();
    fixture.prepare('UPDATE purchase_receipts SET status = ?').run(status);
    fixture.exec("UPDATE inventory_posting_documents SET finance_status = 'pending'");
    fixture
      .prepare('UPDATE purchase_order_items SET warehoused_quantity = ?')
      .run(status === 'completed' ? 12 : 0);
    expect(await pending()).toBe(12);
  }
);

test('subtracts only the actually posted partial receipt from a converted requisition', async () => {
  fixture.exec(`UPDATE inventory_ledger SET quantity = 4;
    UPDATE purchase_receipt_items SET quantity = 4, received_quantity = 4, qualified_quantity = 4;
    UPDATE purchase_order_items SET received_quantity = 4, warehoused_quantity = 4;
    UPDATE inventory_posting_lines SET signed_quantity = 4;`);
  expect(await pending()).toBe(8);
});

test('multiple order and receipt records do not duplicate posted material quantities', async () => {
  fixture.exec(`UPDATE purchase_order_items SET quantity = 5, received_quantity = 5, warehoused_quantity = 5;
    UPDATE purchase_receipt_items SET quantity = 5, received_quantity = 5, qualified_quantity = 5;
    UPDATE inventory_ledger SET quantity = 5;
    UPDATE inventory_posting_lines SET signed_quantity = 5;
    INSERT INTO purchase_orders VALUES (2, 'PO-OTHER', 1, 'completed', NULL);
    INSERT INTO purchase_order_items VALUES (2, 2, 7, 7, 7, 7);
    INSERT INTO purchase_receipts VALUES (2, 'RC-OTHER', 2, 'completed', NULL);
    INSERT INTO purchase_receipt_items VALUES (2, 2, 2, 7, 7, 7, 7);
    INSERT INTO inventory_posting_documents VALUES (2, 'purchase_receipt', 2, 'RC-OTHER', 'movement', 'pending', NULL);`);
  expect(await pending()).toBe(7);
});

test('uses the actual open-order remainder when a historical order exceeds its original requisition', async () => {
  fixture.exec(
    "UPDATE purchase_orders SET status = 'warehousing'; UPDATE purchase_order_items SET quantity = 18"
  );
  expect(await pending()).toBe(6);
});

test('does not discard open-order quantity when its historical requisition was edited downward', async () => {
  fixture.exec(
    'UPDATE purchase_requisition_items SET quantity = 8; UPDATE inventory_ledger SET quantity = 4'
  );
  expect(await pending()).toBe(8);
});

test('counts unconverted request quantity and unreceived order quantity without counting conversion twice', async () => {
  fixture.exec(
    'UPDATE purchase_order_items SET quantity = 5; UPDATE inventory_ledger SET quantity = 4'
  );
  expect(await pending()).toBe(8);
});

test.each(['cancelled', 'rejected'])(
  'a %s order has no future quantity and retains only actually fulfilled stock',
  async (status) => {
    fixture.prepare('UPDATE purchase_orders SET status = ?').run(status);
    fixture.exec('UPDATE inventory_ledger SET quantity = 4');
    expect(await pending()).toBe(8);
  }
);

test('a deleted order has no future quantity without erasing recorded receipt stock', async () => {
  fixture.exec("UPDATE purchase_orders SET deleted_at = '2026-11-10'");
  expect(await pending()).toBe(0);
});

test('a historical receipt still fulfils the request if its order line is unavailable', async () => {
  fixture.exec('DELETE FROM purchase_order_items');
  expect(await pending()).toBe(0);
});

test('a cancelled historical order does not require an unused future quantity to read its posted fulfilment', async () => {
  fixture.exec(
    "UPDATE purchase_orders SET status = 'cancelled'; UPDATE purchase_order_items SET quantity = NULL"
  );
  expect(await pending()).toBe(0);
});

test('refuses an unknown quantity on an active order instead of guessing its future supply', async () => {
  fixture.exec('UPDATE purchase_order_items SET quantity = NULL');
  await expect(pending()).rejects.toMatchObject({
    errorCode: 'PENDING_PURCHASE_INTEGRITY',
    httpStatus: 409,
  });
});

test('duplicate material request lines are aggregated once before deducting receipts', async () => {
  fixture.exec(
    'UPDATE purchase_requisition_items SET quantity = 5; INSERT INTO purchase_requisition_items (id, requisition_id, material_id, quantity) VALUES (2, 1, 7, 7)'
  );
  expect(await pending()).toBe(0);
});

test('does not let a fulfilled historical requisition hide a new draft for the same material', async () => {
  fixture.exec(
    "INSERT INTO purchase_requisitions (id, requisition_number, status) VALUES (2, 'PR-NEW', 'draft'); INSERT INTO purchase_requisition_items (id, requisition_id, material_id, quantity) VALUES (2, 2, 7, 5)"
  );
  expect(await pending()).toBe(5);
});

test.each(['cancelled', 'rejected'])(
  'a %s requisition does not reserve procurement quantity',
  async (status) => {
    fixture.prepare('UPDATE purchase_requisitions SET status = ?').run(status);
    expect(await pending()).toBe(0);
  }
);

test('a deleted requisition does not reserve procurement quantity', async () => {
  fixture.exec("UPDATE purchase_requisitions SET deleted_at = '2026-11-10'");
  expect(await pending()).toBe(0);
});

test('cancelling an unreceived order leaves its still-active request available for a new order', async () => {
  unpostReceipt();
  fixture.exec(
    "UPDATE purchase_orders SET status = 'cancelled'; UPDATE purchase_receipts SET status = 'cancelled'; UPDATE purchase_requisitions SET status = 'submitted'"
  );
  expect(await pending()).toBe(12);
});

test.each(['draft', 'cancelled', 'completed'])(
  'an unposted %s return does not undo completed procurement',
  async (status) => {
    returnDocument(status);
    expect(await pending()).toBe(0);
  }
);

test('a posted return restores only its actual quantity as pending replacement coverage', async () => {
  returnDocument();
  returnMovement();
  fixture.exec(
    "UPDATE purchase_orders SET status = 'warehousing'; UPDATE purchase_order_items SET received_quantity = 9, warehoused_quantity = 9"
  );
  expect(await pending()).toBe(3);
});

test('FIFO return splits count once without multiplying by receipt or request item joins', async () => {
  returnDocument();
  returnMovement(2, -1);
  returnMovement(3, -2);
  fixture.exec('INSERT INTO purchase_receipt_items VALUES (2, 1, 1, 7, 0, 0, 0)');
  expect(await pending()).toBe(3);
});

test('a recorded receipt reversal removes that receipt from fulfilled procurement', async () => {
  fixture.exec(
    "INSERT INTO inventory_ledger (id, material_id, location_id, transaction_type, reference_type, reference_no, quantity, reversal_of_ledger_id) VALUES (2, 7, 1, 'purchase_inbound_cancel', 'purchase_receipt_reversal', 'RC-FIRST', -12, 1)"
  );
  expect(await pending()).toBe(12);
});

test('a recorded return reversal restores fulfilled procurement without relying on the header status', async () => {
  returnDocument('cancelled');
  returnMovement();
  fixture.exec(
    "INSERT INTO inventory_ledger (id, material_id, location_id, transaction_type, reference_type, reference_no, quantity, reversal_of_ledger_id) VALUES (3, 7, 1, 'purchase_return_cancel', 'purchase_return_reversal', 'RT-FIRST', 3, 2)"
  );
  expect(await pending()).toBe(0);
});

test.each([
  [null, 'RC-FIRST', null, 'inbound', 'RC-FIRST'],
  [null, null, null, 'purchase_inbound', 'RC-FIRST'],
  [null, null, 1, 'purchase_order', 'PO-FIRST'],
])(
  'reads an existing legacy ledger source through stored receipt/order identifiers (%s, %s, %s)',
  async (receiptId, receiptNo, orderId, referenceType, referenceNo) => {
    fixture
      .prepare(
        'UPDATE inventory_ledger SET receipt_id = ?, receipt_no = ?, purchase_order_id = ?, reference_type = ?, reference_no = ?'
      )
      .run(receiptId, receiptNo, orderId, referenceType, referenceNo);
    expect(await pending()).toBe(0);
  }
);

test('keeps exact fractional remaining quantities', async () => {
  fixture.exec(
    'UPDATE purchase_requisition_items SET quantity = 0.3; UPDATE purchase_order_items SET quantity = 0.3; UPDATE inventory_ledger SET quantity = 0.1'
  );
  expect(await pending()).toBe(0.2);
});

test('refuses conflicting stored order and receipt identifiers rather than guessing their source', async () => {
  fixture.exec(
    "INSERT INTO purchase_orders VALUES (2, 'PO-CONFLICT', 1, 'completed', NULL); UPDATE inventory_ledger SET purchase_order_id = 2"
  );
  await expect(pending()).rejects.toMatchObject({
    errorCode: 'PENDING_PURCHASE_INTEGRITY',
    httpStatus: 409,
  });
});

test('refuses net returns exceeding the known posted receipt quantity', async () => {
  returnDocument();
  returnMovement(2, -13);
  await expect(pending()).rejects.toMatchObject({
    errorCode: 'PENDING_PURCHASE_INTEGRITY',
    httpStatus: 409,
  });
});

test('does not treat a missing source request quantity as zero', async () => {
  fixture.exec('UPDATE purchase_requisition_items SET quantity = NULL');
  await expect(pending()).rejects.toMatchObject({
    errorCode: 'PENDING_PURCHASE_INTEGRITY',
    httpStatus: 409,
  });
});

test.each(['ER_LOCK_DEADLOCK', 'ER_TABLEACCESS_DENIED_ERROR', 'PROTOCOL_CONNECTION_LOST'])(
  'does not open a second purchase when actual-posting lookup fails with %s',
  async (code) => {
    unpostReceipt();
    fixture.exec('UPDATE purchase_requisition_items SET quantity = 3');
    const failure = Object.assign(new Error('过账来源查询不可用'), { code });
    const execute = connection.execute.getMockImplementation();
    connection.execute.mockImplementation((sql, params) =>
      sql.includes('purchase_returns') ? Promise.reject(failure) : execute(sql, params)
    );

    await expect(
      createRequisitionFromOutboundShortage(connection, {
        outboundId: 203,
        outboundNo: 'OUT-203',
        operator: 'system',
        shortageItems: [
          {
            material_id: 7,
            material_code: 'RAW-7',
            material_name: '原料',
            unit_id: 1,
            unit_name: '个',
            shortage_quantity: 5,
          },
        ],
      })
    ).rejects.toBe(failure);

    expect(fixture.prepare('SELECT COUNT(*) AS total FROM purchase_requisitions').get().total).toBe(
      1
    );
  }
);
