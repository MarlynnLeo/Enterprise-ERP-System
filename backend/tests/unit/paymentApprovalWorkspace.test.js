jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/services/system/SystemConfigService', () => ({ get: jest.fn() }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  ensureAccess: jest.fn(),
  denyUnlessAccess: jest.fn(),
  applyListScope: jest.fn(),
  stampOwner: jest.fn((req) => ({ created_by: req.user.id })),
}));
jest.mock('../../src/models/ap', () => ({ getInvoiceById: jest.fn(), createPayment: jest.fn() }));
jest.mock('../../src/services/finance/SettlementRequestService', () => ({ begin: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const Config = require('../../src/services/system/SystemConfigService');
const Codes = require('../../src/services/business/CodeGeneratorService');
const Service = require('../../src/services/finance/PaymentApprovalService');
const Guard = require('../../src/services/finance/PaymentApprovalGuard');
const apModel = require('../../src/models/ap');
const controller = require('../../src/controllers/business/finance/apController');
const SettlementRequest = require('../../src/services/finance/SettlementRequestService');
const request = (id = 1) => ({ user: { id }, query: {}, body: {}, params: {} });
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

describe('the existing payment approval workflow has a complete workspace contract', () => {
  let fixture;
  let connection;
  const valid = { amount: 60000, supplierId: 9, invoiceIds: [1], remark: '采购付款' };
  function approval(id, status, amount = 60000, invoiceIds = [1], owner = 1, extra = {}) {
    fixture
      .prepare(
        `INSERT INTO finance_payment_approvals
      (id, approval_no, amount, threshold, status, workflow_status, supplier_id,
       invoice_id, invoice_ids, created_by, approved_by, created_at, used_at, payment_id)
      VALUES (?, ?, ?, 50000, ?, ?, 9, ?, ?, ?, ?, '2026-11-06', ?, ?)`
      )
      .run(
        id,
        `PA-${id}`,
        amount,
        status,
        status,
        invoiceIds[0] ?? null,
        JSON.stringify(invoiceIds),
        owner,
        status === 'pending' ? null : 2,
        extra.usedAt || null,
        extra.paymentId || null
      );
  }
  beforeEach(() => {
    jest.clearAllMocks();
    Config.get.mockResolvedValue(50000);
    Codes.nextCode.mockResolvedValue('PA-AUTO-1');
    ScopeGuard.ensureAccess.mockResolvedValue(1);
    ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
    ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: '', params: [] });
    SettlementRequest.begin.mockResolvedValue(null);
    fixture = new DatabaseSync(':memory:');
    fixture.function('JSON_CONTAINS', (json, candidate, _path) => {
      const ids = JSON.parse(json || '[]');
      return Array.isArray(ids) && ids.includes(JSON.parse(candidate)) ? 1 : 0;
    });
    fixture.function('JSON_LENGTH', (json) => JSON.parse(json || '[]').length);
    const invoiceExtra = [
      'supplier_invoice_number',
      'invoice_date',
      'due_date',
      'amount_excluding_tax',
      'tax_amount',
      'tax_rate',
      'currency_code',
      'exchange_rate',
      'terms',
      'notes',
      'source_type',
      'source_id',
      'updated_by',
      'created_at',
      'updated_at',
      'approved_by',
      'approved_at',
    ];
    const voucherExtra = [
      'description',
      'cost_center_id',
      'project_id',
      'created_at',
      'updated_at',
      'currency_code',
      'exchange_rate',
      'customer_id',
      'employee_id',
      'department_id',
      'quantity',
      'unit_name',
      'unit_price',
      'foreign_amount',
      'base_rounding_adjustment',
      'settlement_method',
      'invoice_number',
      'project_name',
      'employee_source',
    ];
    fixture.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, status INTEGER, username TEXT, real_name TEXT);
      INSERT INTO users VALUES (1,1,'creator','申请人'),(2,1,'reviewer','审核人'),(3,0,'disabled','停用用户');
      CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO suppliers VALUES (9,'Supplier A'),(10,'Supplier B');
      CREATE TABLE ap_payments (id INTEGER PRIMARY KEY, payment_number TEXT, currency_code TEXT,
        exchange_rate NUMERIC, status TEXT);
      CREATE TABLE ap_payment_items (id INTEGER PRIMARY KEY, payment_id INTEGER, invoice_id INTEGER,
        amount NUMERIC, discount_amount NUMERIC, base_settlement_amount NUMERIC);
      CREATE TABLE ap_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT, supplier_id INTEGER,
        total_amount NUMERIC, paid_amount NUMERIC, balance_amount NUMERIC, status TEXT,
        created_by INTEGER, ${invoiceExtra.map((column) => `${column} TEXT`).join(',')});
      INSERT INTO ap_invoices (id,invoice_number,supplier_id,total_amount,paid_amount,balance_amount,
        status,currency_code,exchange_rate,created_by) VALUES
        (1,'INV-1',9,100000,0,100000,'已确认','CNY',1,1),
        (2,'INV-2',9,100000,0,100000,'已确认','CNY',1,2),
        (3,'INV-3',10,100000,0,100000,'已确认','CNY',1,1),
        (4,'USD-4',9,10000,0,10000,'已确认','USD',7,1);
      CREATE TABLE finance_payment_approvals (id INTEGER PRIMARY KEY,
        payment_ref TEXT, amount NUMERIC, threshold NUMERIC, approval_no TEXT, workflow_status TEXT,
        status TEXT, payment_id INTEGER, supplier_id INTEGER, invoice_id INTEGER, invoice_ids TEXT,
        created_by INTEGER, approved_by INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        approved_at TEXT, used_at TEXT, remark TEXT, skip_approval INTEGER DEFAULT 0);
      CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, document_type TEXT, document_number TEXT,
        is_posted INTEGER, is_reversed INTEGER, reversal_entry_id INTEGER);
      INSERT INTO gl_entries VALUES (501,'invoice','USD-4',1,0,NULL);
      CREATE TABLE document_links (source_type TEXT, source_id INTEGER, target_type TEXT, target_id INTEGER);
      CREATE TABLE gl_entry_items (id INTEGER PRIMARY KEY, entry_id INTEGER, line_number INTEGER,
        account_id INTEGER, debit_amount NUMERIC, credit_amount NUMERIC, supplier_id INTEGER,
        ${voucherExtra.map((column) => `${column} TEXT`).join(',')});
      INSERT INTO gl_entry_items (id,entry_id,line_number,account_id,debit_amount,credit_amount,supplier_id,
        currency_code,exchange_rate,foreign_amount,invoice_number)
        VALUES (701,501,1,22,0,70000,9,'USD',7,10000,'USD-4');
    `);
    const execute = async (sql, values = []) => {
      const normalized = sql
        .replace(/\s+(?:FOR UPDATE|LOCK IN SHARE MODE)\b/gi, '')
        .replace(/NOW\(\)/g, 'CURRENT_TIMESTAMP');
      const statement = fixture.prepare(normalized);
      if (/^\s*SELECT\b/.test(normalized)) return [statement.all(...values)];
      const result = statement.run(...values);
      return [{ affectedRows: Number(result.changes), insertId: Number(result.lastInsertRowid) }];
    };
    connection = {
      execute: jest.fn(execute),
      query: jest.fn(execute),
      beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
      commit: jest.fn(async () => fixture.exec('COMMIT')),
      rollback: jest.fn(async () => fixture.exec('ROLLBACK')),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(connection);
    db.pool.execute.mockImplementation(execute);
    db.pool.query.mockImplementation(execute);
    apModel.getInvoiceById.mockResolvedValue({
      id: 1,
      invoiceNumber: 'INV-1',
      supplierId: 9,
      supplierName: 'Supplier A',
      balanceAmount: 100000,
      status: '已确认',
      currencyCode: 'CNY',
    });
  });
  afterEach(() => fixture.close());

  test('creates a bound pending record with server numbering, threshold and the real actor', async () => {
    const result = await Service.create(
      { ...valid, createdBy: 2, threshold: 0, status: 'approved', approved: true },
      1,
      null,
      request()
    );
    expect(result).toMatchObject({
      approvalNo: 'PA-AUTO-1',
      status: 'pending',
      amount: 60000,
      threshold: 50000,
      supplierId: 9,
      invoiceIds: [1],
      approvalCurrencyCode: 'CNY',
    });
    expect(Codes.nextCode).toHaveBeenCalledWith('payment_approval', connection);
    expect(
      fixture
        .prepare(
          'SELECT status, created_by, approved_by, threshold, supplier_id FROM finance_payment_approvals'
        )
        .get()
    ).toMatchObject({
      status: 'pending',
      created_by: 1,
      approved_by: null,
      threshold: 50000,
      supplier_id: 9,
    });
    expect(ScopeGuard.ensureAccess).toHaveBeenCalledWith(
      connection,
      expect.any(Object),
      'ap_invoice',
      1,
      expect.any(String),
      { lock: true }
    );
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('a caller-owned transaction retains ownership of commit and rollback', async () => {
    await connection.beginTransaction();
    await Service.create({ ...valid, approvalNo: 'PA-CALLER' }, 1, connection, request());
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).not.toHaveBeenCalled();
    await connection.rollback();
    expect(
      fixture.prepare('SELECT COUNT(*) AS total FROM finance_payment_approvals').get().total
    ).toBe(0);
  });

  test.each([
    { amount: -60000 },
    { invoiceIds: [] },
    { invoiceIds: ['fake'] },
    { supplierId: 10 },
    { invoiceIds: [1, 3] },
    { amount: 100000.01 },
  ])('invalid bound application %j never creates an approval', async (invalid) => {
    await expect(Service.create({ ...valid, ...invalid }, 1, null, request())).rejects.toThrow();
    expect(
      fixture.prepare('SELECT COUNT(*) AS total FROM finance_payment_approvals').get().total
    ).toBe(0);
  });

  test('invoice scope denial rolls back creation before any insert', async () => {
    ScopeGuard.ensureAccess.mockRejectedValueOnce(
      Object.assign(new Error('无权访问'), { code: 'FORBIDDEN', statusCode: 403 })
    );
    await expect(Service.create(valid, 1, null, request())).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(
      fixture.prepare('SELECT COUNT(*) AS total FROM finance_payment_approvals').get().total
    ).toBe(0);
  });

  test('a disabled actor cannot silently fall back to another enabled user', async () => {
    await expect(Service.create(valid, 3, null, request(3))).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(
      fixture.prepare('SELECT COUNT(*) AS total FROM finance_payment_approvals').get().total
    ).toBe(0);
  });

  test('duplicate explicit approval numbers are a conflict rather than ambiguous records', async () => {
    await Service.create({ ...valid, approvalNo: 'PA-DUP' }, 1);
    await expect(Service.create({ ...valid, approvalNo: 'PA-DUP' }, 1)).rejects.toMatchObject({
      code: 'CONFLICT',
      statusCode: 409,
    });
    expect(
      fixture.prepare('SELECT COUNT(*) AS total FROM finance_payment_approvals').get().total
    ).toBe(1);
  });

  test('list and detail expose the same supplier, invoice, reviewer and consumed state', async () => {
    approval(1, 'pending');
    approval(2, 'approved');
    approval(3, 'rejected');
    approval(4, 'approved', 60000, [1], 1, { usedAt: '2026-11-06', paymentId: 99 });
    fixture.prepare('INSERT INTO ap_payments (id,payment_number) VALUES (?,?)').run(99, 'PAY-99');
    const result = await Service.list({ status: 'used', invoiceId: 1 });
    expect(result.list).toHaveLength(1);
    expect(result.list[0]).toMatchObject({
      id: 4,
      status: 'used',
      paymentNumber: 'PAY-99',
      supplierName: 'Supplier A',
      invoiceIds: [1],
      createdByName: '申请人',
      approvedByName: '审核人',
      invoices: [{ id: 1, invoiceNumber: 'INV-1', currencyCode: 'CNY' }],
    });
    const detail = await Service.getById(4);
    expect(detail).toEqual(result.list[0]);
    expect(result.context).toBeNull();
  });

  test('data scope filters both approvals and their linked invoice details', async () => {
    approval(1, 'pending', 60000, [1], 1);
    approval(2, 'pending', 60000, [2], 2);
    const result = await Service.list(
      {},
      {
        scopeClause: { where: ' AND a.created_by = ?', params: [1] },
        invoiceScopeClause: { where: ' AND i.created_by = ?', params: [2] },
      }
    );
    expect(result.total).toBe(1);
    expect(result.list[0]).toMatchObject({ id: 1, invoices: [], invoicesAvailable: false });
    expect(
      await Service.getById(2, { scopeClause: { where: ' AND a.created_by = ?', params: [1] } })
    ).toBeNull();
  });

  test('approval-number keyword filters both the count and the requested page', async () => {
    approval(1, 'pending');
    approval(2, 'pending');
    approval(20, 'pending');

    const first = await Service.list({ keyword: '  PA-2  ', page: 1, pageSize: 1 });
    const second = await Service.list({ keyword: 'PA-2', page: 2, pageSize: 1 });

    expect(first).toMatchObject({ total: 2, page: 1, pageSize: 1, list: [{ id: 20 }] });
    expect(second).toMatchObject({ total: 2, page: 2, pageSize: 1, list: [{ id: 2 }] });
  });

  test('supplier keyword remains inside the approval data scope', async () => {
    approval(1, 'pending');
    approval(2, 'pending', 60000, [3], 2);
    approval(3, 'pending', 60000, [3], 1);
    fixture.exec('UPDATE finance_payment_approvals SET supplier_id = 10 WHERE id IN (2,3)');

    const result = await Service.list(
      { keyword: '  Supplier B  ' },
      { scopeClause: { where: ' AND a.created_by = ?', params: [1] } }
    );

    expect(result).toMatchObject({
      total: 1,
      list: [{ id: 3, supplierName: 'Supplier B', invoiceIds: [3] }],
    });
  });

  test('a quoted search is treated as a keyword rather than SQL', async () => {
    approval(1, 'pending');
    const result = await Service.list({ keyword: "' OR 1=1 --" });

    expect(result).toMatchObject({ total: 0, list: [] });
    expect(await Service.list({ keyword: '   ' })).toMatchObject({ total: 1 });
  });

  test('candidate context calculates the authoritative CNY cash amount and exact invoice scope', async () => {
    approval(1, 'pending');
    approval(2, 'approved');
    approval(3, 'approved', 60001);
    approval(4, 'used', 60000, [1], 1, { usedAt: '2026-11-06' });
    approval(5, 'approved', 60000, [1, 2]);
    approval(6, 'approved', 60000, [2]);
    const result = await Service.list(
      { invoiceId: 1, amount: 60000, discountAmount: 1000, currencyCode: 'CNY', exchangeRate: 1 },
      { request: request() }
    );
    expect(result.context).toMatchObject({
      invoiceId: 1,
      supplierId: 9,
      amount: 60000,
      discountAmount: 1000,
      currencyCode: 'CNY',
      exchangeRate: 1,
      baseAmount: 60000,
      threshold: 50000,
      required: true,
    });
    expect(result.list.map((row) => row.id)).toEqual([2]);
    expect(
      connection.execute.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/.test(sql))
    ).toBe(false);
  });

  test('USD context uses the existing original voucher conversion without requiring an account for preview', async () => {
    approval(1, 'approved', 63000, [4]);
    approval(2, 'approved', 9000, [4]);
    const result = await Service.list(
      { invoiceId: 4, amount: 9000, currencyCode: 'USD', exchangeRate: 7 },
      { request: request() }
    );
    expect(result.context).toMatchObject({
      amount: 9000,
      currencyCode: 'USD',
      baseAmount: 63000,
      required: true,
    });
    expect(result.list.map((row) => row.id)).toEqual([1]);
  });

  test('USD final settlement includes the original one-cent tail in threshold and candidates', async () => {
    Config.get.mockResolvedValue(3.5);
    fixture.exec(`UPDATE ap_invoices SET total_amount=1, paid_amount=0.5, balance_amount=0.5, exchange_rate=7.005 WHERE id=4;
      UPDATE gl_entry_items SET credit_amount=7.01, exchange_rate=7.005, foreign_amount=1 WHERE id=701;
      INSERT INTO ap_payments (id,payment_number,currency_code,exchange_rate,status) VALUES (99,'USD-PREV','USD',7.005,'normal');
      INSERT INTO ap_payment_items VALUES (99,99,4,0.5,0,3.5);`);
    approval(1, 'approved', 3.51, [4]);
    approval(2, 'approved', 3.5, [4]);
    const result = await Service.list({
      invoiceId: 4,
      amount: 0.5,
      currencyCode: 'USD',
      exchangeRate: 7.005,
    });
    expect(result.context).toMatchObject({ baseAmount: 3.51, threshold: 3.5, required: true });
    expect(result.list.map((row) => row.id)).toEqual([1]);
  });

  test('applicants cannot approve or reject their own application', async () => {
    approval(1, 'pending');
    await expect(Service.approve(1, 1, '', request())).rejects.toMatchObject({
      code: 'SEPARATION_OF_DUTIES',
      statusCode: 403,
    });
    await expect(Service.reject(1, 1, '', request())).rejects.toMatchObject({
      code: 'SEPARATION_OF_DUTIES',
      statusCode: 403,
    });
    expect(
      fixture.prepare('SELECT status FROM finance_payment_approvals WHERE id=1').get().status
    ).toBe('pending');
  });

  test('an independent reviewer approves once with both approval and invoice scope inside the transaction', async () => {
    approval(1, 'pending');
    expect(await Service.approve(1, 2, '通过', request(2))).toMatchObject({
      status: 'approved',
      approvedBy: 2,
    });
    expect(
      fixture.prepare('SELECT status,approved_by FROM finance_payment_approvals WHERE id=1').get()
    ).toMatchObject({ status: 'approved', approved_by: 2 });
    expect(ScopeGuard.ensureAccess.mock.calls.map((call) => call[2])).toEqual([
      'ap_payment_approval',
      'ap_invoice',
    ]);
    await expect(Service.approve(1, 2, '', request(2))).rejects.toMatchObject({ statusCode: 409 });
  });

  test('an approval scope denial preserves the original pending row', async () => {
    approval(1, 'pending');
    ScopeGuard.ensureAccess.mockRejectedValueOnce(
      Object.assign(new Error('无权审核'), { code: 'FORBIDDEN', statusCode: 403 })
    );
    await expect(Service.approve(1, 2, '', request(2))).rejects.toMatchObject({ statusCode: 403 });
    expect(
      fixture.prepare('SELECT status FROM finance_payment_approvals WHERE id=1').get().status
    ).toBe('pending');
  });

  test('the HTTP list returns a paginated authoritative context to the payment form', async () => {
    const req = request();
    req.query = { invoiceId: '1', amount: '60000', page: '1', pageSize: '10' };
    const res = response();
    await controller.getPaymentApprovals(req, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({
      success: true,
      data: {
        list: [],
        page: 1,
        pageSize: 10,
        context: { baseAmount: 60000, required: true, threshold: 50000 },
      },
    });
  });

  test('HTTP client approval flags cannot create a trusted override, including for an administrator', async () => {
    apModel.createPayment.mockImplementationOnce(async (data) => {
      await Guard.assertPayable({
        amount: data.total_amount,
        approvalNo: data.approval_no,
        supplierId: data.supplier_id,
        invoiceIds: [1],
        serverAdminOverride: data.server_admin_override === true,
        connection,
      });
      return 123;
    });
    const req = request();
    req.user.isAdmin = true;
    req.body = {
      invoiceId: 1,
      amount: 60000,
      paymentMethod: '现金',
      paymentNumber: 'PAY-FORGED',
      approvalNo: 'CLIENT-FORGED',
      workflowStatus: 'approved',
      approved: true,
      skipApproval: true,
      server_admin_override: true,
      serverAdminOverride: true,
    };
    const res = response();
    await controller.createPayment(req, res);
    expect(apModel.createPayment.mock.calls[0][0].server_admin_override).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(409);
    expect(fixture.prepare('SELECT COUNT(*) AS total FROM ap_payments').get().total).toBe(0);
  });
});
