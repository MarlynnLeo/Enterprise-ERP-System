// Use the real MySQL engine and column types without modifying business tables.
// Unique ordinary fixture tables support MySQL's repeated CTE references; the
// executor rewrites table identifiers only, preserving the real column types.
if (!/(test|uat)/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Pending purchase integration requires an isolated test/UAT database');
}

const mysql = require('mysql2/promise');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  getPendingRequisitionQtyByMaterial,
} = require('../../src/services/business/PendingPurchaseCoverageService');

const tables = {
  purchase_requisitions: ['id', 'status', 'deleted_at'],
  purchase_requisition_items: ['id', 'requisition_id', 'material_id', 'quantity'],
  purchase_orders: ['id', 'requisition_id', 'status', 'deleted_at'],
  purchase_order_items: ['id', 'order_id', 'material_id', 'quantity'],
  purchase_receipts: ['id', 'receipt_no', 'order_id', 'status'],
  purchase_returns: ['id', 'return_no', 'receipt_id', 'status'],
  inventory_ledger: [
    'id',
    'material_id',
    'transaction_type',
    'reference_type',
    'reference_no',
    'quantity',
    'purchase_order_id',
    'receipt_id',
    'receipt_no',
    'reversal_of_ledger_id',
  ],
};
const created = new Set();
const fixturePrefix = `audit_prcov_${crypto.randomBytes(6).toString('hex')}_`;
const fixtureTables = Object.fromEntries(
  Object.keys(tables).map((table) => [table, `${fixturePrefix}${table}`])
);
const originalRowCounts = {};
let connection;
let rawConnection;
let connectionId;
let ready = false;
let isolatedConnection = false;

function fixtureSQL(sql) {
  // Tokenize strings, quoted identifiers and comments so table-like text in a
  // value or alias is never rewritten. Only FROM/JOIN/INTO/UPDATE targets map.
  const tokens =
    sql.match(
      /\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|''|[^'])*'|"(?:\\.|""|[^"])*"|`(?:``|[^`])*`|[A-Za-z_][A-Za-z0-9_$]*|./g
    ) || [];
  let tableExpected = false;
  return tokens
    .map((token) => {
      if (/^\s+$|^--|^\/\*/.test(token)) return token;
      if (tableExpected) {
        tableExpected = false;
        const name = token.startsWith('`') ? token.slice(1, -1).replace(/``/g, '`') : token;
        const mapped = fixtureTables[name.toLowerCase()];
        return mapped ? mysql.escapeId(mapped) : token;
      }
      if (/^(FROM|JOIN|INTO|UPDATE)$/i.test(token)) tableExpected = true;
      return token;
    })
    .join('');
}

beforeAll(async () => {
  // Jest's shared teardown closes the application pools before this file's
  // afterAll hook. Keep fixture ownership on a separate connection so cleanup
  // and unchanged-business-table checks still run against the real engine.
  rawConnection = await mysql.createConnection({
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
    charset: 'utf8mb4',
  });
  const [[session]] = await rawConnection.query(
    'SELECT CONNECTION_ID() AS id, DATABASE() AS db_name'
  );
  if (session.db_name !== process.env.DB_NAME || !/(test|uat)/i.test(session.db_name)) {
    throw new Error(
      'Coverage fixtures require a connection bound to the isolated test/UAT database'
    );
  }
  isolatedConnection = true;
  connectionId = Number(session.id);
  connection = {
    query: (sql, params) => rawConnection.query(fixtureSQL(sql), params),
    execute: (sql, params) => rawConnection.execute(fixtureSQL(sql), params),
  };
  for (const [table, columns] of Object.entries(tables)) {
    const [[count]] = await rawConnection.query(
      `SELECT COUNT(*) AS total FROM ${mysql.escapeId(table)}`
    );
    originalRowCounts[table] = String(count.total);
    const [metadata] = await connection.execute(
      `SELECT COLUMN_NAME, COLUMN_TYPE, CHARACTER_SET_NAME, COLLATION_NAME
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
      [table]
    );
    const byName = new Map(metadata.map((column) => [column.COLUMN_NAME, column]));
    const definitions = columns.map((name) => {
      const column = byName.get(name);
      if (!column) throw new Error(`Missing coverage fixture column: ${table}.${name}`);
      const encoding = column.CHARACTER_SET_NAME
        ? ` CHARACTER SET ${mysql.escapeId(column.CHARACTER_SET_NAME)} COLLATE ${mysql.escapeId(column.COLLATION_NAME)}`
        : '';
      return `${mysql.escapeId(name)} ${column.COLUMN_TYPE}${encoding} ${name === 'id' ? 'NOT NULL PRIMARY KEY' : 'NULL'}`;
    });
    await connection.query(
      `CREATE TABLE ${mysql.escapeId(fixtureTables[table])} (${definitions.join(', ')}) ENGINE=InnoDB`
    );
    created.add(table);
  }
  ready = true;
}, 30000);

beforeEach(async () => {
  if (!ready || created.size !== Object.keys(tables).length)
    throw new Error('Isolated coverage fixtures are not ready');
  const [[session]] = await connection.query('SELECT CONNECTION_ID() AS id');
  if (Number(session.id) !== connectionId) throw new Error('Coverage fixture connection changed');
  for (const table of created) await connection.query(`DELETE FROM ${mysql.escapeId(table)}`);
  const statements = [
    "INSERT INTO purchase_requisitions (id, status) VALUES (1, 'completed')",
    'INSERT INTO purchase_requisition_items (id, requisition_id, material_id, quantity) VALUES (1, 1, 7, 12)',
    "INSERT INTO purchase_orders (id, requisition_id, status) VALUES (1, 1, 'completed')",
    'INSERT INTO purchase_order_items (id, order_id, material_id, quantity) VALUES (1, 1, 7, 12)',
    "INSERT INTO purchase_receipts (id, receipt_no, order_id, status) VALUES (1, 'RC-FIRST', 1, 'completed')",
    "INSERT INTO inventory_ledger (id, material_id, transaction_type, reference_type, reference_no, quantity, purchase_order_id, receipt_id, receipt_no) VALUES (1, 7, 'purchase_inbound', 'purchase_receipt', 'RC-FIRST', 12, 1, 1, 'RC-FIRST')",
  ];
  for (const sql of statements) await connection.query(sql);
});

afterAll(async () => {
  const failures = [];
  const afterCounts = {};
  let remaining = [];
  try {
    if (isolatedConnection) {
      for (const table of created) {
        const fixture = fixtureTables[table];
        if (!fixture.startsWith(fixturePrefix) || Object.hasOwn(tables, fixture))
          throw new Error('Unsafe fixture cleanup target');
        try {
          await rawConnection.query(`DROP TABLE IF EXISTS ${mysql.escapeId(fixture)}`);
        } catch (error) {
          failures.push(error);
        }
      }
      for (const table of Object.keys(originalRowCounts)) {
        const [[count]] = await rawConnection.query(
          `SELECT COUNT(*) AS total FROM ${mysql.escapeId(table)}`
        );
        afterCounts[table] = String(count.total);
      }
      const [rows] = await rawConnection.execute(
        `SELECT TABLE_NAME FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${Object.values(fixtureTables)
          .map(() => '?')
          .join(',')})`,
        Object.values(fixtureTables)
      );
      remaining = rows.map((row) => row.TABLE_NAME);
      const evidenceDir = path.resolve(__dirname, '../../../tmp/full-site-audit-20261110/backend');
      fs.mkdirSync(evidenceDir, { recursive: true });
      fs.writeFileSync(
        path.join(evidenceDir, 'mysql-replenishment-fixture-final.json'),
        JSON.stringify(
          {
            fixturePrefix,
            actualSchema: process.env.DB_NAME,
            createdTables: [...created].map((table) => fixtureTables[table]),
            originalRowCountsBefore: originalRowCounts,
            originalRowCountsAfter: afterCounts,
            originalRowCountsUnchanged:
              JSON.stringify(originalRowCounts) === JSON.stringify(afterCounts),
            remainingFixtureTables: remaining,
            cleanupErrorCodes: failures.map((error) => error.code || 'DROP_FAILED'),
          },
          null,
          2
        )
      );
      expect(afterCounts).toEqual(originalRowCounts);
      expect(remaining).toEqual([]);
      if (failures.length) throw failures[0];
    }
  } finally {
    rawConnection?.destroy();
  }
}, 30000);

async function pending(materialIds = [7]) {
  return (await getPendingRequisitionQtyByMaterial(connection, materialIds)).get(7) || 0;
}

test('posted receipt remains fulfilled after its stock was consumed', async () => {
  await connection.query(
    "INSERT INTO inventory_ledger (id, material_id, transaction_type, reference_type, reference_no, quantity) VALUES (2, 7, 'production_outbound', 'outbound', 'OUT-CONSUME', -12)"
  );
  expect(await pending()).toBe(0);
});

test('a completed receipt without ledger posting retains its pending supply', async () => {
  await connection.query('DELETE FROM inventory_ledger');
  expect(await pending()).toBe(12);
});

test('a partial posted receipt preserves only the actual remaining supply', async () => {
  await connection.query('UPDATE inventory_ledger SET quantity = 4');
  expect(await pending()).toBe(8);
});

test('an over-converted historical order retains its actual open remainder', async () => {
  await connection.query("UPDATE purchase_orders SET status = 'warehousing'");
  await connection.query('UPDATE purchase_order_items SET quantity = 18');
  expect(await pending()).toBe(6);
});

test('a cancelled unreceived order leaves the active request ready for conversion again', async () => {
  await connection.query('DELETE FROM inventory_ledger');
  await connection.query("UPDATE purchase_orders SET status = 'cancelled'");
  await connection.query("UPDATE purchase_requisitions SET status = 'submitted'");
  expect(await pending()).toBe(12);
});

test('posted returns restore actual replacement quantity', async () => {
  await connection.query(
    "INSERT INTO purchase_returns (id, return_no, receipt_id, status) VALUES (1, 'RT-FIRST', 1, 'completed')"
  );
  await connection.query(
    "INSERT INTO inventory_ledger (id, material_id, transaction_type, reference_type, reference_no, quantity) VALUES (2, 7, 'purchase_return', 'purchase_return', 'RT-FIRST', -3)"
  );
  expect(await pending()).toBe(3);
});

test('an explicit return reversal restores fulfilled procurement', async () => {
  await connection.query(
    "INSERT INTO purchase_returns (id, return_no, receipt_id, status) VALUES (1, 'RT-FIRST', 1, 'cancelled')"
  );
  await connection.query(
    "INSERT INTO inventory_ledger (id, material_id, transaction_type, reference_type, reference_no, quantity) VALUES (2, 7, 'purchase_return', 'purchase_return', 'RT-FIRST', -3)"
  );
  await connection.query(
    "INSERT INTO inventory_ledger (id, material_id, transaction_type, reference_type, reference_no, quantity, reversal_of_ledger_id) VALUES (3, 7, 'purchase_return_cancel', 'purchase_return_reversal', 'RT-FIRST', 3, 2)"
  );
  expect(await pending()).toBe(0);
});

test('an explicit receipt reversal removes fulfilled procurement', async () => {
  await connection.query(
    "INSERT INTO inventory_ledger (id, material_id, transaction_type, reference_type, reference_no, quantity, reversal_of_ledger_id) VALUES (2, 7, 'purchase_inbound_cancel', 'purchase_receipt_reversal', 'RC-FIRST', -12, 1)"
  );
  expect(await pending()).toBe(12);
});

test('legacy receipt references preserve their actual MySQL character set and collation', async () => {
  await connection.query(
    "UPDATE inventory_ledger SET purchase_order_id = NULL, receipt_id = NULL, receipt_no = NULL, reference_type = 'inbound'"
  );
  expect(await pending()).toBe(0);
});

test('fulfilled history does not hide a new draft of the same material', async () => {
  await connection.query("INSERT INTO purchase_requisitions (id, status) VALUES (2, 'draft')");
  await connection.query(
    'INSERT INTO purchase_requisition_items (id, requisition_id, material_id, quantity) VALUES (2, 2, 7, 5)'
  );
  expect(await pending()).toBe(5);
});

test('fractional quantities are kept using real MySQL decimal aggregates', async () => {
  await connection.query('UPDATE purchase_requisition_items SET quantity = 0.3');
  await connection.query('UPDATE purchase_order_items SET quantity = 0.3');
  await connection.query('UPDATE inventory_ledger SET quantity = 0.1');
  expect(await pending()).toBe(0.2);
});

test('large material selections stay inside real MySQL prepared-statement limits', async () => {
  expect(await pending(Array.from({ length: 20000 }, (_, index) => index + 1))).toBe(0);
});
