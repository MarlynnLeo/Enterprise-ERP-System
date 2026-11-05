jest.mock('../../src/services/business/DocumentLinkService', () => ({}));

const { DatabaseSync } = require('node:sqlite');
const { invoiceVoucherJoinSql } = require('../../src/services/finance/postingContext');

describe('invoice voucher identity', () => {
  let database;
  beforeEach(() => {
    database = new DatabaseSync(':memory:');
    database.exec(`
      CREATE TABLE ar_invoices (id INTEGER, invoice_number TEXT);
      CREATE TABLE ap_invoices (id INTEGER, invoice_number TEXT);
      CREATE TABLE gl_entries (id INTEGER, document_number TEXT, voucher_word TEXT,
        voucher_number TEXT, entry_number TEXT, is_reversed INTEGER);
      CREATE TABLE document_links (source_type TEXT, source_id INTEGER, target_type TEXT, target_id INTEGER);
      INSERT INTO ar_invoices VALUES (1, 'SAME-NUMBER'), (2, 'NO-VOUCHER');
      INSERT INTO ap_invoices VALUES (1, 'SAME-NUMBER');
      INSERT INTO gl_entries VALUES
        (8, 'SAME-NUMBER', '记', '8', 'AR-VOUCHER', 0),
        (9, 'SAME-NUMBER', '记', '9', 'AP-VOUCHER', 0),
        (10, 'SAME-NUMBER', '记', '10', 'REVERSED', 1);
      INSERT INTO document_links VALUES
        ('ar_invoice', 1, 'finance_voucher', 8),
        ('ar_invoice', 1, 'finance_voucher', 10),
        ('ap_invoice', 1, 'finance_voucher', 9);
    `);
  });
  afterEach(() => database.close());

  const read = (side) => database.prepare(`SELECT a.id, gle.entry_number
    FROM ${side}_invoices a ${invoiceVoucherJoinSql(side)} ORDER BY a.id`).all();

  test('AR and AP with identical printed numbers resolve their own active voucher', () => {
    expect(read('ar')[0].entry_number).toBe('AR-VOUCHER');
    expect(read('ap')[0].entry_number).toBe('AP-VOUCHER');
    expect(read('ar')[1].entry_number).toBeNull();
  });

  test('renumbering an invoice keeps its typed voucher relationship intact', () => {
    database.exec("UPDATE ar_invoices SET invoice_number = 'RENAMED' WHERE id = 1");
    expect(read('ar')[0].entry_number).toBe('AR-VOUCHER');
  });
});
