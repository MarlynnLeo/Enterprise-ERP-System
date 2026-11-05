const knex = require('knex')(require('../../knexfile').test);
const migration = require('../../migrations/20261104000200_restore_invoice_voucher_relations');

describe('legacy invoice voucher backfill', () => {
  let trx;
  let transaction;
  let tableNames;
  const tables = ['document_links', 'gl_entries', 'ar_invoices', 'ap_invoices'];

  beforeEach(async () => {
    const prefix = `audit_iv_${process.pid}_${Date.now()}_`;
    tableNames = Object.fromEntries(tables.map((table) => [table, `${prefix}${table}`]));
    // Separate fixture tables permit repeated reads in MySQL subqueries without
    // touching ERP records. Their collations deliberately model older schemas.
    for (const table of ['ar_invoices', 'ap_invoices']) {
      await knex.raw(
        `CREATE TABLE ?? (
        id INT PRIMARY KEY, invoice_number VARCHAR(64), created_by INT
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
        [tableNames[table]]
      );
    }
    await knex.raw(
      `CREATE TABLE ?? (
      id INT PRIMARY KEY, document_number VARCHAR(64), document_type VARCHAR(32),
      entry_number VARCHAR(64), is_reversed TINYINT
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`,
      [tableNames.gl_entries]
    );
    await knex.raw(
      `CREATE TABLE ?? (
      id INT AUTO_INCREMENT PRIMARY KEY, source_type VARCHAR(32), source_id INT,
      source_code VARCHAR(64), target_type VARCHAR(32), target_id INT,
      target_code VARCHAR(64), link_type VARCHAR(32), remark VARCHAR(128), created_by INT,
      UNIQUE KEY relation (source_type, source_id, target_type, target_id, link_type)
    ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
      [tableNames.document_links]
    );
    transaction = await knex.transaction();
    trx = (table) => transaction(tableNames[table]);
    trx.raw = (sql, bindings) =>
      transaction.raw(
        sql.replace(
          /\b(ar_invoices|ap_invoices|gl_entries|document_links)\b/g,
          (table) => tableNames[table]
        ),
        bindings
      );
  });

  afterEach(async () => {
    try {
      await transaction?.rollback();
    } finally {
      for (const table of tables) await knex.raw('DROP TABLE IF EXISTS ??', [tableNames[table]]);
      transaction = undefined;
    }
  });
  afterAll(() => knex.destroy());

  const invoice = (id, number) => ({ id, invoice_number: number, created_by: 1 });
  const voucher = (id, number, reversed = 0) => ({
    id,
    document_number: number,
    document_type: 'invoice',
    entry_number: `V-${id}`,
    is_reversed: reversed,
  });
  const link = (sourceType, sourceId, targetId) => ({
    source_type: sourceType,
    source_id: sourceId,
    target_type: 'finance_voucher',
    target_id: targetId,
    link_type: 'generate',
    remark: '业务创建',
  });

  test('restores unambiguous AR/AP relationships across collations and is idempotent', async () => {
    await trx('ar_invoices').insert(invoice(1, 'AR-ONLY'));
    await trx('ap_invoices').insert(invoice(1, 'AP-ONLY'));
    await trx('gl_entries').insert([voucher(10, 'AR-ONLY'), voucher(11, 'AP-ONLY')]);
    await migration.up(trx);
    const first = await trx('document_links').orderBy('id');
    expect(first.map((row) => [row.source_type, row.source_id, row.target_id]).sort()).toEqual([
      ['ap_invoice', 1, 11],
      ['ar_invoice', 1, 10],
    ]);
    await migration.up(trx);
    expect(await trx('document_links').orderBy('id')).toEqual(first);
  });

  test('skips numbers shared across AR/AP and multiple active voucher candidates', async () => {
    await trx('ar_invoices').insert([invoice(1, 'SHARED'), invoice(2, 'MULTIPLE')]);
    await trx('ap_invoices').insert(invoice(1, 'SHARED'));
    await trx('gl_entries').insert([
      voucher(10, 'SHARED'),
      voucher(11, 'MULTIPLE'),
      voucher(12, 'MULTIPLE'),
    ]);
    await migration.up(trx);
    expect(await trx('document_links')).toEqual([]);
  });

  test('ignores reversed candidates and preserves exact number identity', async () => {
    await trx('ar_invoices').insert([invoice(1, 'CURRENT'), invoice(2, 'Case-Sensitive')]);
    await trx('gl_entries').insert([
      voucher(10, 'CURRENT', 1),
      voucher(11, 'CURRENT'),
      voucher(12, 'case-sensitive'),
    ]);
    await migration.up(trx);
    expect(await trx('document_links').select('source_id', 'target_id')).toEqual([
      { source_id: 1, target_id: 11 },
    ]);
  });

  test('preserves authoritative links and never takes a renamed invoice voucher', async () => {
    await trx('ar_invoices').insert([
      invoice(1, 'ALREADY-LINKED'),
      invoice(2, 'RENAMED'),
      invoice(3, 'OLD-NUMBER'),
    ]);
    await trx('gl_entries').insert([
      voucher(10, 'ALREADY-LINKED'),
      voucher(11, 'ORIGINAL-NUMBER'),
      voucher(12, 'OLD-NUMBER'),
    ]);
    await trx('document_links').insert([link('ar_invoice', 1, 11), link('ar_invoice', 2, 12)]);
    const before = await trx('document_links').orderBy('id');
    await migration.up(trx);
    expect(await trx('document_links').orderBy('id')).toEqual(before);
  });

  test('rollback removes only links created by this backfill', async () => {
    await trx('ar_invoices').insert(invoice(1, 'RESTORE'));
    await trx('gl_entries').insert([voucher(10, 'RESTORE'), voucher(11, 'BUSINESS')]);
    await trx('document_links').insert(link('ap_invoice', 2, 11));
    const original = await trx('document_links');
    await migration.up(trx);
    expect(await trx('document_links')).toHaveLength(2);
    await migration.down(trx);
    expect(await trx('document_links')).toEqual(original);
  });
});
