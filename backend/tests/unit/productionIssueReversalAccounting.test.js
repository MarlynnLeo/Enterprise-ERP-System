jest.mock('../../src/models/finance', () => ({ reverseEntry: jest.fn() }));
jest.mock('../../src/config/db', () => ({ pool: {} }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

const { DatabaseSync } = require('node:sqlite');
const Closure = require('../../src/services/business/InventoryPostingReversalClosureService');
const Accounting = require('../../src/services/business/ProductionIssueReversalAccountingService');
const finance = require('../../src/models/finance');

describe('production issue reversal follows the existing completion accounting phase', () => {
  let fixture;
  let connection;
  let outbound;
  const reverse = (sourceNo = 'OUT-9', postingDocumentIds = [1]) =>
    Closure.reverseOutboundGLEntries(connection, sourceNo, 2, { outbound, postingDocumentIds });

  beforeEach(() => {
    jest.clearAllMocks();
    finance.reverseEntry.mockResolvedValue(99);
    fixture = new DatabaseSync(':memory:');
    fixture.exec(`
      CREATE TABLE production_plans (id INTEGER, status TEXT, code TEXT, deleted_at TEXT);
      INSERT INTO production_plans VALUES (10,'preparing','PLAN-10',NULL),(11,'preparing','PLAN-11',NULL);
      CREATE TABLE production_tasks (id INTEGER, plan_id INTEGER, status TEXT, code TEXT, deleted_at TEXT);
      INSERT INTO production_tasks VALUES (7,10,'material_issued','PT-7',NULL),(8,11,'material_partial_issued','PT-8',NULL);
      CREATE TABLE inventory_inbound (id INTEGER, inbound_type TEXT, reference_type TEXT,
        reference_id INTEGER, status TEXT, is_deleted INTEGER, deleted_at TEXT, inspection_id INTEGER);
      CREATE TABLE quality_inspections (id INTEGER, reference_id INTEGER, task_id INTEGER, deleted_at TEXT);
      CREATE TABLE inventory_posting_documents (id INTEGER, source_id INTEGER, source_no TEXT,
        source_type TEXT, posting_kind TEXT, finance_status TEXT, locked INTEGER);
      INSERT INTO inventory_posting_documents VALUES (1,9,'OUT-9','outbound','movement','reversed',1);
      CREATE TABLE inventory_posting_lines (id INTEGER, posting_document_id INTEGER, material_id INTEGER,
        location_id INTEGER, transaction_type TEXT, reference_no TEXT, signed_quantity NUMERIC,
        posted_quantity NUMERIC, posted_value NUMERIC, unit_cost NUMERIC);
      INSERT INTO inventory_posting_lines VALUES (11,1,17444,3,'production_outbound','OUT-9',-5,-5,25,2);
      CREATE TABLE inventory_ledger (id INTEGER, posting_document_id INTEGER, posting_line_id INTEGER,
        material_id INTEGER, location_id INTEGER, transaction_type TEXT, reference_no TEXT,
        quantity NUMERIC, unit_cost NUMERIC, total_value NUMERIC);
      INSERT INTO inventory_ledger VALUES (31,1,11,17444,3,'production_outbound','OUT-9',-5,5,25);
      CREATE TABLE gl_entries (id INTEGER, document_number TEXT, document_type TEXT, is_posted INTEGER,
        is_reversed INTEGER, reversal_entry_id INTEGER, transaction_type TEXT, transaction_id INTEGER);
    `);
    connection = {
      execute: jest.fn(async (sql, params = []) => [
        fixture.prepare(sql.replace(/\s+FOR UPDATE\b/g, '')).all(...params),
      ]),
    };
    outbound = {
      id: 9,
      outbound_no: 'OUT-9',
      reference_type: 'production_task',
      reference_id: 7,
      production_task_id: 7,
      status: 'completed',
    };
  });

  afterEach(() => fixture.close());

  test('positive 25-CNY material issue without GL uses complete actual ledger evidence before completion', async () => {
    expect(await reverse()).toEqual({
      reversedCount: 0,
      errors: [],
      deferredProductionCost: {
        accountingStage: 'production_completion_pending',
        sourceNo: 'OUT-9',
        postingDocumentIds: [1],
        ledgerIds: [31],
      },
    });
    expect(finance.reverseEntry).not.toHaveBeenCalled();
    expect(
      fixture.prepare('SELECT quantity,unit_cost,total_value FROM inventory_ledger').get()
    ).toMatchObject({ quantity: -5, unit_cost: 5, total_value: 25 });
    expect(connection.execute.mock.calls.every(([sql]) => /^\s*SELECT/.test(sql))).toBe(true);
  });

  test.each(['production_plan', 'batch_production_tasks'])(
    '%s issues verify every live production source before the no-GL phase',
    async (type) => {
      outbound.reference_type = type;
      outbound.reference_id = type === 'production_plan' ? 10 : null;
      outbound.source_task_ids = '[7,8]';
      expect(await reverse()).toMatchObject({
        reversedCount: 0,
        deferredProductionCost: { ledgerIds: [31] },
      });
    }
  );

  test('independently approved supplements retain their own complete posting and ledger proof', async () => {
    fixture.exec(`
      INSERT INTO inventory_posting_documents VALUES (2,9,'OUT-9-Sa','outbound_supplement','movement','approved',1);
      INSERT INTO inventory_posting_lines VALUES (12,2,17444,3,'production_outbound','OUT-9',-2,-2,10,2);
      INSERT INTO inventory_ledger VALUES (32,2,12,17444,3,'production_outbound','OUT-9',-2,5,10);
    `);
    expect(await reverse('OUT-9-Sa', [1, 2])).toMatchObject({
      deferredProductionCost: { sourceNo: 'OUT-9-Sa', postingDocumentIds: [2], ledgerIds: [32] },
    });
    fixture.exec('DELETE FROM inventory_ledger WHERE id=32');
    await expect(reverse('OUT-9-Sa', [1, 2])).rejects.toMatchObject({
      code: 'INVENTORY_POSTING_INCOMPLETE',
      statusCode: 409,
    });
  });

  test('manual positive issue without GL retains the required-voucher 409 guard', async () => {
    outbound.reference_type = 'manual';
    fixture.exec(
      "UPDATE inventory_posting_lines SET transaction_type='manual_out'; UPDATE inventory_ledger SET transaction_type='manual_out'"
    );
    await expect(reverse()).rejects.toMatchObject({
      code: 'INVENTORY_COST_VOUCHER_REQUIRED',
      statusCode: 409,
    });
    expect(finance.reverseEntry).not.toHaveBeenCalled();
  });

  test.each([
    'DELETE FROM inventory_ledger',
    "UPDATE inventory_posting_documents SET finance_status='pending'",
    'UPDATE inventory_posting_documents SET locked=0',
    'UPDATE inventory_posting_documents SET source_id=99',
    "UPDATE inventory_posting_lines SET transaction_type='manual_out'",
    'UPDATE inventory_posting_lines SET posted_quantity=NULL',
    'UPDATE inventory_posting_lines SET posted_value=NULL',
    'UPDATE inventory_ledger SET quantity=-4',
    'UPDATE inventory_ledger SET total_value=20',
    'UPDATE inventory_ledger SET unit_cost=0',
    'UPDATE inventory_ledger SET unit_cost=3',
    'UPDATE inventory_ledger SET material_id=1',
    'UPDATE inventory_ledger SET location_id=1',
    "UPDATE inventory_ledger SET reference_no='OUT-OTHER'",
    "UPDATE inventory_ledger SET transaction_type='manual_out'",
    "INSERT INTO inventory_posting_lines VALUES (12,1,17444,3,'production_outbound','OUT-9',-1,-1,5,5)",
    "INSERT INTO inventory_ledger VALUES (32,1,11,17444,3,'production_outbound','OUT-9',-5,5,25)",
  ])('incomplete or mismatched original evidence is rejected: %s', async (change) => {
    fixture.exec(change);
    await expect(reverse()).rejects.toMatchObject({
      code: 'INVENTORY_POSTING_INCOMPLETE',
      statusCode: 409,
    });
    expect(finance.reverseEntry).not.toHaveBeenCalled();
  });

  test.each(['inspection', 'warehousing', 'completed', 'unknown'])(
    'source task status %s cannot use the deferred-cost exception',
    async (status) => {
      fixture.prepare('UPDATE production_tasks SET status=? WHERE id=7').run(status);
      await expect(reverse()).rejects.toMatchObject({
        code: 'PRODUCTION_COST_PHASE_REACHED',
        statusCode: 409,
      });
    }
  );

  test.each([
    ['production_task', 7, null],
    ['production_plan', 10, null],
    ['inspection', null, 4],
  ])(
    'a confirmed %s production inbound prevents the pre-completion no-GL path',
    async (type, id, inspectionId) => {
      fixture
        .prepare("INSERT INTO inventory_inbound VALUES (1,'production',?,?,'confirmed',0,NULL,?)")
        .run(type, id, inspectionId);
      if (inspectionId) fixture.exec('INSERT INTO quality_inspections VALUES (4,7,7,NULL)');
      await expect(reverse()).rejects.toMatchObject({
        code: 'PRODUCTION_COST_PHASE_REACHED',
        statusCode: 409,
      });
    }
  );

  test.each(['draft', 'reversed', 'cancelled'])(
    '%s inbound has not incurred the completion accounting phase',
    async (status) => {
      fixture
        .prepare(
          "INSERT INTO inventory_inbound VALUES (1,'production','production_task',7,?,0,NULL,NULL)"
        )
        .run(status);
      expect(await reverse()).toMatchObject({ reversedCount: 0 });
    }
  );

  test.each([
    'PRODUCTION_MATERIAL',
    'PRODUCTION_LABOR',
    'PRODUCTION_OVERHEAD',
    'PRODUCTION_COMPLETE',
  ])('an existing %s task cost entry prevents a missing-GL shortcut', async (type) => {
    fixture
      .prepare("INSERT INTO gl_entries VALUES (50,'PT-7','production_cost_transfer',1,0,NULL,?,7)")
      .run(type);
    await expect(reverse()).rejects.toMatchObject({
      code: 'PRODUCTION_COST_PHASE_REACHED',
      statusCode: 409,
    });
  });

  test('legacy task-number cost vouchers are detected even without a transaction ID', async () => {
    fixture.exec(
      "INSERT INTO gl_entries VALUES (50,'PT-7-MATERIAL','production_cost_transfer',1,0,NULL,NULL,NULL)"
    );
    await expect(reverse()).rejects.toMatchObject({
      code: 'PRODUCTION_COST_PHASE_REACHED',
      statusCode: 409,
    });
  });

  test('historical source vouchers are still actually reversed', async () => {
    fixture.exec(
      "INSERT INTO gl_entries VALUES (51,'OUT-9','inventory_outbound',1,0,NULL,NULL,NULL)"
    );
    const verify = jest.spyOn(Accounting, 'verifyDeferredCost');
    try {
      expect(await reverse()).toEqual({ reversedCount: 1, errors: [] });
      expect(finance.reverseEntry).toHaveBeenCalledWith(
        51,
        expect.objectContaining({ created_by: 2 }),
        connection
      );
      expect(verify).not.toHaveBeenCalled();
    } finally {
      verify.mockRestore();
    }
  });
});
