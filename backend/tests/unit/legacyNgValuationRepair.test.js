const { buildLegacyNgValuationPlan } = require('../../src/utils/legacyNgValuationRepair');

function facts() {
  const original = {
    id: 1,
    material_id: 7,
    location_id: 1,
    transaction_type: 'initial_import',
    reference_type: 'import_adjustment',
    reference_no: 'NG-STK-7-1',
    batch_number: 'NG-OPEN-202608',
    quantity: '10.000',
    before_quantity: '0.000',
    after_quantity: '10.000',
    unit_cost: '5.000000',
    total_value: '50.00',
    posting_document_id: 1,
    posting_line_id: 1,
  };
  const reconciliation = {
    id: 2,
    material_id: 7,
    location_id: 1,
    transaction_type: 'adjustment',
    reference_type: 'inventory_reconciliation',
    reference_no: 'NG-RECON-7-1',
    batch_number: 'NG-OPEN-202608',
    quantity: '-5.000',
    before_quantity: '10.000',
    after_quantity: '5.000',
    unit_cost: '15.000000',
    total_value: '75.00',
    posting_document_id: 2,
    posting_line_id: 2,
  };
  const documents = [original, reconciliation].map((r) => ({
    id: r.posting_document_id,
    is_legacy: 1,
    locked: 1,
    finance_status: 'approved',
    source_no: r.reference_no,
    source_type: r.reference_type,
    posting_kind: 'movement',
    total_quantity: String(Math.abs(Number(r.quantity))),
    total_value: r.total_value,
  }));
  const lines = [original, reconciliation].map((r) => ({
    id: r.posting_line_id,
    posting_document_id: r.posting_document_id,
    reference_no: r.reference_no,
    posted_quantity: r.quantity,
    posted_value: r.total_value,
  }));
  return {
    year: 2026,
    storedAnomalies: [
      {
        id: 1,
        material_id: 7,
        location_id: 1,
        material_code: 'M007',
        closing_quantity: '5.000',
        closing_value: '-25.00',
        is_frozen: 0,
      },
    ],
    tables: {
      inventory_ledger: [original, reconciliation],
      inventory_stock_balances: [
        { material_id: 7, location_id: 1, batch_number: 'NG-OPEN-202608', quantity: '5.000' },
      ],
      inventory_valuation_adjustments: [],
    },
    documents: {
      inventory_posting_documents: documents,
      inventory_posting_lines: lines,
      gl_entries: [],
    },
  };
}

test('a uniquely proved reconciliation is restored to the existing posted batch cost', () => {
  const plan = buildLegacyNgValuationPlan(facts());
  expect(plan.unresolved).toEqual([]);
  expect(plan.repairs[0]).toMatchObject({
    ledgerId: 2,
    sourceLedgerId: 1,
    newPostedValue: '25.00',
    valueDelta: '50.000000',
    currentQuantity: '5.000000',
    expectedClosingValue: '25.00',
  });
});

test.each([
  [
    'duplicate import',
    (f) => f.tables.inventory_ledger.push({ ...f.tables.inventory_ledger[0], id: 3 }),
  ],
  [
    'wrong batch',
    (f) => {
      f.tables.inventory_ledger[1].batch_number = 'OTHER';
    },
  ],
  [
    'pending source',
    (f) => {
      f.documents.inventory_posting_documents[1].finance_status = 'pending';
    },
  ],
  [
    'nonlegacy source',
    (f) => {
      f.documents.inventory_posting_documents[1].is_legacy = 0;
    },
  ],
  [
    'changed frozen amount',
    (f) => {
      f.documents.inventory_posting_lines[1].posted_value = 74;
    },
  ],
  [
    'changed before quantity',
    (f) => {
      f.tables.inventory_ledger[1].before_quantity = 9;
    },
  ],
  [
    'existing correction',
    (f) => f.tables.inventory_valuation_adjustments.push({ ledger_id: 2, value_delta: 1 }),
  ],
  [
    'changed current stock',
    (f) => {
      f.tables.inventory_stock_balances[0].quantity = 4;
    },
  ],
  [
    'frozen year',
    (f) => {
      f.storedAnomalies[0].is_frozen = 1;
    },
  ],
])('unproven or already reviewed evidence is blocked: %s', (_, mutate) => {
  const input = facts();
  mutate(input);
  const plan = buildLegacyNgValuationPlan(input);
  expect(plan.repairs).toEqual([]);
  expect(plan.unresolved).toHaveLength(1);
});

test('a linked GL entry requires a separate accounting correction instead of automatic repair', () => {
  const input = facts();
  input.documents.gl_entries.push({ id: 10 });
  expect(() => buildLegacyNgValuationPlan(input)).toThrow('总账');
});

test('positive stock whose whole value was wrongly deducted is identified with the same unique source proof', () => {
  const input = facts();
  input.storedAnomalies = [];
  input.tables.materials = [{ id: 7, code: 'M007' }];
  input.tables.inventory_year_end_balances = [
    {
      id: 1,
      year: 2026,
      material_id: 7,
      location_id: 1,
      closing_quantity: 5,
      closing_value: 0,
      is_frozen: 0,
    },
  ];
  input.tables.inventory_ledger[1].total_value = 50;
  input.documents.inventory_posting_documents[1].total_value = 50;
  input.documents.inventory_posting_lines[1].posted_value = 50;
  input.tables.inventory_stock_balances[0].total_value = -0.001;
  expect(buildLegacyNgValuationPlan(input).repairs[0]).toMatchObject({
    newPostedValue: '25.00',
    valueDelta: '25.000000',
    expectedClosingValue: '25.00',
  });
});

test('later genuine movement is preserved while only the wrong reconciliation cost is corrected', () => {
  const input = facts();
  input.tables.inventory_ledger.push({
    id: 3,
    material_id: 7,
    location_id: 1,
    quantity: -3,
    total_value: 15,
    transaction_type: 'production_outbound',
  });
  input.tables.inventory_stock_balances[0].quantity = 2;
  input.storedAnomalies[0].closing_quantity = 2;
  input.storedAnomalies[0].closing_value = -40;
  expect(buildLegacyNgValuationPlan(input).repairs[0]).toMatchObject({
    valueDelta: '50.000000',
    currentQuantity: '2.000000',
    expectedClosingValue: '10.00',
  });
});
