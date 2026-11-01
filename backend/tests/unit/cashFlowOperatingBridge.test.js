const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const db = require('../../src/config/db');
const reports = require('../../src/services/business/FinancialReportsService');
const { accountingConfig } = require('../../src/config/accountingConfig');

let fixture;
let entryId;
const accounts = [
  ['1002', '银行', '资产', 1],
  ['1122', '应收', '资产', 1],
  ['1123', '预付', '资产', 1],
  ['1221', '其他应收', '资产', 1],
  ['1403', '原材料', '资产', 1],
  ['4001', '生产成本', '成本', 1],
  ['1601', '固定资产', '资产', 1],
  ['1602', '累计折旧', '资产', 0],
  ['1603', '资产减值准备', '资产', 0],
  ['1604', '在建工程', '资产', 1],
  ['1606', '固定资产清理', '资产', 1],
  ['2202', '应付', '负债', 0],
  ['220201', '暂估应付', '负债', 0],
  ['2203', '预收', '负债', 0],
  ['2211', '薪酬', '负债', 0],
  ['222101001', '进项税', '负债', 0],
  ['222101005', '销项税', '负债', 0],
  ['2241', '其他应付', '负债', 0],
  ['5001', '收入', '收入', 0],
  ['5301', '处置收益', '收入', 0],
  ['5602', '管理费用', '费用', 1],
];

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE system_settings (key TEXT, value TEXT);
    CREATE TABLE gl_accounts (
      id INTEGER PRIMARY KEY, account_code TEXT, account_name TEXT, account_type TEXT,
      parent_id INTEGER, is_debit INTEGER, is_active INTEGER, currency_code TEXT,
      opening_balance_date TEXT, opening_debit NUMERIC, opening_credit NUMERIC
    );
    CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_date TEXT, is_posted INTEGER, document_type TEXT, document_number TEXT);
    CREATE TABLE gl_entry_items (
      id INTEGER PRIMARY KEY, entry_id INTEGER, line_number INTEGER, account_id INTEGER,
      debit_amount NUMERIC, credit_amount NUMERIC, invoice_number TEXT
    );
    CREATE TABLE document_links (source_type TEXT, source_id INTEGER, target_type TEXT, target_id INTEGER);
    CREATE TABLE ar_receipts (id INTEGER PRIMARY KEY);
    CREATE TABLE ar_receipt_items (receipt_id INTEGER, invoice_id INTEGER);
    CREATE TABLE ar_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT);
    CREATE TABLE ap_payments (id INTEGER PRIMARY KEY);
    CREATE TABLE ap_payment_items (payment_id INTEGER, invoice_id INTEGER);
    CREATE TABLE ap_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, invoice_date TEXT,
      source_type TEXT, source_id INTEGER, supplier_id INTEGER);
    CREATE TABLE purchase_receipts (id INTEGER PRIMARY KEY, receipt_no TEXT, supplier_id INTEGER,
      status TEXT, deleted_at TEXT);
    CREATE TABLE inventory_posting_documents (id INTEGER PRIMARY KEY, source_no TEXT,
      source_id INTEGER, source_type TEXT, posting_kind TEXT, finance_status TEXT, locked INTEGER);
    CREATE TABLE inventory_posting_lines (id INTEGER PRIMARY KEY, posting_document_id INTEGER,
      material_id INTEGER, reference_no TEXT, posted_quantity NUMERIC, posted_value NUMERIC,
      transaction_type TEXT, signed_quantity NUMERIC);
  `);
  for (const [code, name, type, direction] of accounts) {
    fixture
      .prepare(`INSERT INTO gl_accounts VALUES (?, ?, ?, ?, NULL, ?, 1, 'CNY', NULL, ?, 0)`)
      .run(Number(code), code, name, type, direction, code === '1002' ? 1000 : 0);
  }
  entryId = 0;
  accountingConfig.clearCache();
  const read = async (sql, params = []) => {
    if (!/^\s*SELECT\b/i.test(sql)) throw new Error('Report regression only permits SELECT');
    return [fixture.prepare(sql).all(...params)];
  };
  const connection = { execute: read, query: read, release() {} };
  db.pool.execute.mockImplementation(read);
  db.pool.getConnection.mockResolvedValue(connection);
});

afterEach(() => fixture.close());

function post(
  lines,
  documentType = 'business',
  { date = '2026-10-20', invoiceNumber = null } = {}
) {
  const debit = lines.reduce((sum, [, dr]) => sum + Math.round((dr || 0) * 100), 0);
  const credit = lines.reduce((sum, [, , cr]) => sum + Math.round((cr || 0) * 100), 0);
  expect(debit).toBe(credit);
  const id = ++entryId;
  fixture
    .prepare('INSERT INTO gl_entries VALUES (?, ?, 1, ?, ?)')
    .run(id, date, documentType, invoiceNumber);
  lines.forEach(([code, dr = 0, cr = 0], index) => {
    fixture
      .prepare(
        `INSERT INTO gl_entry_items (entry_id, line_number, account_id, debit_amount, credit_amount)
      VALUES (?, ?, ?, ?, ?)`
      )
      .run(id, index + 1, Number(code), dr, cr);
  });
  if (invoiceNumber)
    fixture
      .prepare('UPDATE gl_entry_items SET invoice_number=? WHERE entry_id=?')
      .run(invoiceNumber, id);
  return id;
}

async function expectFlows(operating, investing = 0) {
  const report = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
  expect(report.summary).toMatchObject({
    operatingCashFlow: operating,
    investingCashFlow: investing,
    financingCashFlow: 0,
    netCashIncrease: operating + investing,
    reconciliationDifference: 0,
    isReconciled: true,
  });
  expect(report.summary.endingCash).toBe(1000 + operating + investing);
  return report;
}

describe('indirect cash flow from real posted, balanced GL SQL', () => {
  test('fully collected VAT sale includes the tax collected', async () => {
    post(
      [
        ['1122', 113],
        ['5001', 0, 100],
        ['222101005', 0, 13],
      ],
      'invoice',
      { invoiceNumber: 'SALE-VAT' }
    );
    post(
      [
        ['1002', 113],
        ['1122', 0, 113],
      ],
      'collection',
      { invoiceNumber: 'SALE-VAT' }
    );
    const result = await expectFlows(113);
    expect(result.items.find((row) => row.code === 'TAXES_CHANGE').amount).toBe(13);
  });

  test('uncollected VAT sale has no cash flow', async () => {
    post([
      ['1122', 113],
      ['5001', 0, 100],
      ['222101005', 0, 13],
    ]);
    await expectFlows(0);
  });

  test('inventory purchases include input VAT even for a credit-normal tax account', async () => {
    post(
      [
        ['1403', 100],
        ['222101001', 13],
        ['2202', 0, 113],
      ],
      'invoice',
      { invoiceNumber: 'STOCK-VAT' }
    );
    post(
      [
        ['2202', 113],
        ['1002', 0, 113],
      ],
      'payment',
      { invoiceNumber: 'STOCK-VAT' }
    );
    await expectFlows(-113);
  });

  test('tax payments are operating outflows', async () => {
    post([
      ['222101005', 13],
      ['1002', 0, 13],
    ]);
    await expectFlows(-13);
  });

  test('payroll accrual and partial payment use the actual cash paid', async () => {
    post([
      ['5602', 80],
      ['2211', 0, 80],
    ]);
    post([
      ['2211', 50],
      ['1002', 0, 50],
    ]);
    await expectFlows(-50);
  });

  test('advances and other operating balances affect cash before P&L', async () => {
    post([
      ['1123', 40],
      ['1002', 0, 40],
    ]);
    post([
      ['1002', 30],
      ['2203', 0, 30],
    ]);
    post([
      ['1221', 12],
      ['1002', 0, 12],
    ]);
    post([
      ['1002', 7],
      ['2241', 0, 7],
    ]);
    await expectFlows(-15);
  });

  test('depreciation reversals retain their sign', async () => {
    post([
      ['5602', 20],
      ['1602', 0, 20],
    ]);
    post([
      ['1602', 5],
      ['5602', 0, 5],
    ]);
    const result = await expectFlows(0);
    expect(result.items.find((row) => row.code === 'DEPRECIATION').amount).toBe(15);
  });

  test('capitalized depreciation in CIP and WIP creates no cash', async () => {
    post([
      ['1604', 20],
      ['1602', 0, 20],
    ]);
    post([
      ['4001', 10],
      ['1602', 0, 10],
    ]);
    const result = await expectFlows(0);
    expect(result.summary.noncashAdjustmentEntryIds).toEqual([1]);
  });

  test('asset impairment provision is a noncash adjustment', async () => {
    post([
      ['5602', 30],
      ['1603', 0, 30],
    ]);
    await expectFlows(0);
  });

  test('disposal removes retirement depreciation and gain from operating cash', async () => {
    post(
      [
        ['1606', 80],
        ['1602', 20],
        ['1601', 0, 100],
      ],
      'asset_disposal'
    );
    post(
      [
        ['1002', 90],
        ['1606', 0, 90],
      ],
      'asset_disposal_receipt'
    );
    post(
      [
        ['1606', 10],
        ['5301', 0, 10],
      ],
      'asset_disposal_gain'
    );
    await expectFlows(0, 90);
  });

  test('noncash receivable writeoff cancels the loss', async () => {
    post([
      ['5602', 5],
      ['1122', 0, 5],
    ]);
    await expectFlows(0);
  });

  test('closing transfers do not erase the operating profit or create cash', async () => {
    post([
      ['1002', 100],
      ['5001', 0, 100],
    ]);
    post(
      [
        ['5001', 100],
        ['5301', 0, 100],
      ],
      'profit_loss_transfer'
    );
    await expectFlows(100);
  });

  test('asset acquisitions through AP retain a source-classification warning', async () => {
    const id = post([
      ['1601', 100],
      ['2202', 0, 100],
    ]);
    const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
    expect(result.summary).toMatchObject({
      operatingCashFlow: 0,
      netCashIncrease: 0,
      isReconciled: false,
      ambiguousEntryIds: [id],
    });
  });

  test('cross-period asset AP settlement follows the original invoice to investing cash', async () => {
    post(
      [
        ['1601', 100],
        ['2202', 0, 100],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'ASSET-INV-1' }
    );
    const paymentId = post(
      [
        ['2202', 100],
        ['1002', 0, 100],
      ],
      'payment',
      { invoiceNumber: 'ASSET-INV-1' }
    );
    const result = await expectFlows(0, -100);
    expect(result.summary.settlementClassificationEntryIds).toEqual([paymentId]);
  });

  test('cross-period AP without invoice attribution remains unclassified, never silently operating', async () => {
    post(
      [
        ['1601', 100],
        ['2202', 0, 100],
      ],
      'asset_acquisition',
      { date: '2026-09-20' }
    );
    const id = post(
      [
        ['2202', 100],
        ['1002', 0, 100],
      ],
      'payment'
    );
    const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
    expect(result.summary).toMatchObject({
      operatingCashFlow: 0,
      investingCashFlow: 0,
      netCashIncrease: -100,
      reconciliationDifference: -100,
      isReconciled: false,
      ambiguousEntryIds: [id],
    });
  });

  test('an operating invoice is not reclassified because the same AP account holds an asset invoice', async () => {
    post(
      [
        ['1601', 100],
        ['2202', 0, 100],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'ASSET-INV' }
    );
    post(
      [
        ['1403', 50],
        ['2202', 0, 50],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'STOCK-INV' }
    );
    post(
      [
        ['2202', 50],
        ['1002', 0, 50],
      ],
      'payment',
      { invoiceNumber: 'STOCK-INV' }
    );
    await expectFlows(-50);
  });

  test('same-period asset accrual and cash payment reconcile through the invoice purpose', async () => {
    post(
      [
        ['1601', 100],
        ['2202', 0, 100],
      ],
      'invoice',
      { invoiceNumber: 'ASSET-INV' }
    );
    post(
      [
        ['2202', 100],
        ['1002', 0, 100],
      ],
      'payment',
      { invoiceNumber: 'ASSET-INV' }
    );
    await expectFlows(0, -100);
  });

  test('deferred asset disposal proceeds follow their AR source across periods', async () => {
    post(
      [
        ['1122', 100],
        ['1601', 0, 100],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'SALE-ASSET' }
    );
    post(
      [
        ['1002', 100],
        ['1122', 0, 100],
      ],
      'collection',
      { invoiceNumber: 'SALE-ASSET' }
    );
    await expectFlows(0, 100);
  });

  test('mixed asset and tax invoice settlement does not invent a cash allocation', async () => {
    post(
      [
        ['1601', 100],
        ['222101001', 13],
        ['2202', 0, 113],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'MIXED-ASSET' }
    );
    const id = post(
      [
        ['2202', 113],
        ['1002', 0, 113],
      ],
      'payment',
      { invoiceNumber: 'MIXED-ASSET' }
    );
    const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
    expect(result.summary).toMatchObject({
      operatingCashFlow: 0,
      netCashIncrease: -113,
      reconciliationDifference: -113,
      isReconciled: false,
      ambiguousEntryIds: [id],
    });
  });

  test.each([null, 'MISSING-OPENING-INVOICE'])(
    'imported opening AP with no original voucher stays unclassified (%s)',
    async (invoiceNumber) => {
      const id = post(
        [
          ['2202', 100],
          ['1002', 0, 100],
        ],
        'payment',
        { invoiceNumber }
      );
      const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
      expect(result.summary).toMatchObject({
        operatingCashFlow: 0,
        investingCashFlow: 0,
        netCashIncrease: -100,
        reconciliationDifference: -100,
        isReconciled: false,
        ambiguousEntryIds: [id],
      });
    }
  );

  test('a different operating invoice does not prove the source of an opening AP payment', async () => {
    post(
      [
        ['1403', 50],
        ['2202', 0, 50],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'KNOWN-OPERATING' }
    );
    const id = post(
      [
        ['2202', 100],
        ['1002', 0, 100],
      ],
      'payment',
      { invoiceNumber: 'MISSING-OPENING' }
    );
    const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
    expect(result.summary).toMatchObject({
      operatingCashFlow: 0,
      netCashIncrease: -100,
      reconciliationDifference: -100,
      isReconciled: false,
      ambiguousEntryIds: [id],
    });
  });

  test('legacy collection with no line invoice metadata follows its business link', async () => {
    post(
      [
        ['1122', 100],
        ['5001', 0, 100],
      ],
      'sales_invoice',
      { date: '2026-09-20', invoiceNumber: 'LINKED-SALE' }
    );
    const id = post(
      [
        ['1002', 40],
        ['1122', 0, 40],
      ],
      'sales_collection'
    );
    fixture.exec(`INSERT INTO ar_receipts VALUES (1);
      INSERT INTO ar_invoices VALUES (1,'LINKED-SALE');
      INSERT INTO ar_receipt_items VALUES (1,1);`);
    fixture
      .prepare('INSERT INTO document_links VALUES (?,?,?,?)')
      .run('ar_receipt', 1, 'finance_voucher', id);
    await expectFlows(40);
  });

  test.each([0, 13])(
    'GR/IR with tax %s cannot prove an asset or operating purchase',
    async (tax) => {
      post(
        [
          ['220201', 100],
          ['222101001', tax],
          ['2202', 0, 100 + tax],
        ],
        'invoice',
        { date: '2026-09-20', invoiceNumber: 'UNKNOWN-GRIR' }
      );
      const id = post(
        [
          ['2202', 100 + tax],
          ['1002', 0, 100 + tax],
        ],
        'payment',
        { invoiceNumber: 'UNKNOWN-GRIR' }
      );
      const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
      expect(result.summary).toMatchObject({
        operatingCashFlow: 0,
        netCashIncrease: -(100 + tax),
        reconciliationDifference: -(100 + tax),
        isReconciled: false,
        ambiguousEntryIds: [id],
      });
    }
  );

  test('GR/IR follows the exact approved receipt cost voucher before reporting operating payment', async () => {
    post(
      [
        ['1403', 100],
        ['220201', 0, 100],
      ],
      'inventory_inbound',
      { date: '2026-09-10' }
    );
    fixture.prepare('UPDATE gl_entries SET document_number=? WHERE id=1').run('GR1-M5-L9');
    post(
      [
        ['220201', 100],
        ['222101001', 13],
        ['2202', 0, 113],
      ],
      'invoice',
      { date: '2026-09-20', invoiceNumber: 'PROVEN-GRIR' }
    );
    post(
      [
        ['2202', 113],
        ['1002', 0, 113],
      ],
      'payment',
      { invoiceNumber: 'PROVEN-GRIR' }
    );
    fixture.exec(`INSERT INTO ap_invoices VALUES (1,'PROVEN-GRIR','2026-09-20','purchase_receipt',1,3);
      INSERT INTO purchase_receipts VALUES (1,'GR1',3,'completed',NULL);
      INSERT INTO inventory_posting_documents VALUES (1,'GR1',1,'purchase_receipt','movement','approved',1);
      INSERT INTO inventory_posting_lines VALUES (9,1,5,'GR1',1,100,'purchase_inbound',1);`);
    await expectFlows(-113);
    fixture.exec('UPDATE inventory_posting_lines SET posted_value=101');
    const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
    expect(result.summary).toMatchObject({
      operatingCashFlow: 0,
      isReconciled: false,
      ambiguousEntryIds: [3],
    });
  });

  test.each([100, 200])(
    'legacy GR/IR voucher %s covers the combined frozen material lines exactly once',
    async (bookedCost) => {
      post(
        [
          ['1403', bookedCost],
          ['220201', 0, bookedCost],
        ],
        'inventory_inbound',
        { date: '2026-09-10' }
      );
      fixture.prepare('UPDATE gl_entries SET document_number=? WHERE id=1').run('GR1-M5');
      post(
        [
          ['220201', 200],
          ['222101001', 26],
          ['2202', 0, 226],
        ],
        'invoice',
        { date: '2026-09-20', invoiceNumber: 'LEGACY-GRIR' }
      );
      post(
        [
          ['2202', 226],
          ['1002', 0, 226],
        ],
        'payment',
        { invoiceNumber: 'LEGACY-GRIR' }
      );
      fixture.exec(`INSERT INTO ap_invoices VALUES (1,'LEGACY-GRIR','2026-09-20','purchase_receipt',1,3);
      INSERT INTO purchase_receipts VALUES (1,'GR1',3,'completed',NULL);
      INSERT INTO inventory_posting_documents VALUES (1,'GR1',1,'purchase_receipt','movement','approved',1);
      INSERT INTO inventory_posting_lines VALUES (9,1,5,'GR1',1,100,'purchase_inbound',1);
      INSERT INTO inventory_posting_lines VALUES (10,1,5,'GR1',1,100,'purchase_inbound',1);`);
      const result = await reports.generateCashFlowStatement('2026-10-01', '2026-10-23');
      expect(result.summary).toMatchObject({
        operatingCashFlow: bookedCost === 200 ? -226 : 0,
        netCashIncrease: -226,
        reconciliationDifference: bookedCost === 200 ? 0 : -226,
        isReconciled: bookedCost === 200,
        ambiguousEntryIds: bookedCost === 200 ? [] : [3],
      });
    }
  );
});
