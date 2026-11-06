const Decimal = require('decimal.js');
const {
  buildWorkbenchRevision,
  assertWorkbenchRevision,
} = require('../../src/utils/workbenchRevision');

const CONFLICT_MESSAGE = '单据已被更新，当前编辑内容仍保留，请重新读取最新明细后再保存。';
const APPROVED_AT = '2026-11-06T01:02:03.000Z';

const fixtures = [
  {
    kind: 'bom',
    collection: 'details',
    record: {
      id: 501,
      product_id: 900,
      version: 'V1',
      status: 1,
      remark: '完整结构',
      attachment: '/uploads/bom/example.pdf',
      approved_by: '测试审核员',
      approved_at: APPROVED_AT,
    },
    rows: [
      {
        id: 21,
        bom_id: 501,
        material_id: 901,
        position: 'R1',
        quantity: '0.2400',
        base_quantity: '1.0000',
        is_critical: 1,
        unit_id: 2,
        remark: '保留小数',
        level: 1,
        parent_id: 0,
        has_sub_bom: 0,
        ref_bom_id: null,
      },
      {
        id: 22,
        bom_id: 501,
        material_id: 902,
        position: 'R2',
        quantity: '0',
        base_quantity: 1,
        is_critical: 0,
        unit_id: 2,
        remark: '',
        level: 2,
        parent_id: 21,
        has_sub_bom: 1,
        ref_bom_id: 600,
      },
    ],
  },
  {
    kind: 'purchase-requisition',
    collection: 'materials',
    record: {
      id: 502,
      requisition_number: 'PR-20261106-001',
      request_date: '2026-11-06',
      requester: '测试申请人',
      real_name: '测试姓名',
      contract_code: 'C-PR',
      remarks: '采购申请',
      status: 'pending',
      source_type: 'manual',
      source_id: 81,
      approved_by: 7,
      approved_at: APPROVED_AT,
      approver: '审批人',
      approval_date: APPROVED_AT,
      workflow_instance_id: 10,
      workflow_status: 'active',
    },
    rows: [
      {
        id: 31,
        material_id: 901,
        material_code: 'M-901',
        material_name: '电阻',
        specification: '10K',
        unit: '个',
        unit_id: 2,
        quantity: '3.2500',
        estimated_price: '2.1250',
        required_date: '2026-11-10',
        remarks: '申请明细',
        ordered_quantity: '1.00',
        source_order_item_id: 80,
      },
      {
        id: 32,
        material_id: 902,
        material_code: 'M-902',
        material_name: '端子',
        specification: '2P',
        unit: '个',
        unit_id: 2,
        quantity: '2',
        estimated_price: '0',
        required_date: null,
        remarks: null,
      },
    ],
  },
  {
    kind: 'purchase-order',
    collection: 'items',
    record: {
      id: 503,
      order_no: 'PO-20261106-001',
      order_date: '2026-11-06',
      supplier_id: 44,
      supplier_name: '单据保存的供应商名',
      contract_code: 'C-PO',
      expected_delivery_date: '2026-11-10',
      contact_person: '测试联系人',
      contact_phone: '123',
      total_amount: '15.1250',
      subtotal: '13.0000',
      tax_amount: '2.1250',
      tax_rate: '13.00',
      remarks: '采购订单',
      status: 'draft',
      requisition_id: 502,
      requisition_number: 'PR-20261106-001',
      metal_symbol: 'CU',
      metal_price: '72000.00',
      metal_price_source: 'supplier',
      metal_price_date: '2026-11-06',
      metal_price_scheme_id: 19,
      approved_by: 7,
      approved_at: APPROVED_AT,
    },
    rows: [
      {
        id: 41,
        material_id: 901,
        material_code: 'M-901',
        material_name: '铜端子',
        specification: '2P',
        unit: '个',
        unit_id: 2,
        price: '3.1250',
        quantity: '2.0000',
        total: '6.2500',
        amount_excluding_tax: '5.5300',
        tax_rate: '13.00',
        tax_amount: '0.7200',
        unit_price: '3.1200',
        amount: '6.2400',
        delivery_date: '2026-11-10',
        remarks: '采购明细',
        metal_symbol: 'CU',
        metal_price: '72000.00',
        metal_price_min: '70000',
        metal_price_max: '75000',
        metal_price_band_label: '70000-75000',
        price_source: 'scheme',
        metal_price_scheme_id: 19,
        metal_price_item_id: 20,
        received_quantity: '1.00',
        warehoused_quantity: '0.5000',
        unqualified_quantity: '0.2500',
        requisition_item_id: 31,
      },
      { id: 42, material_id: 902, price: '0.000000012500', quantity: 1, total: '0.000000012500' },
    ],
  },
  {
    kind: 'sales-order',
    collection: 'items',
    record: {
      id: 504,
      order_no: 'SO-20261106-001',
      customer_id: 46,
      quotation_id: 59,
      contract_code: 'C-SO',
      total_amount: '26.0000',
      subtotal: '23.0000',
      tax_amount: '3.0000',
      tax_rate: '13',
      payment_terms: '月结',
      delivery_date: '2026-11-10',
      status: 'draft',
      invoice_status: 'not_invoiced',
      remarks: '销售订单',
      is_locked: 0,
      lock_reason: null,
      locked_by: null,
      locked_at: null,
      order_date: '2026-11-06',
      approved_by: 7,
      approved_at: APPROVED_AT,
    },
    rows: [
      {
        id: 51,
        material_id: 900,
        quantity: '2.0000',
        unit_price: '13.0000',
        amount: '26.0000',
        tax_percent: '13',
        remark: '销售明细',
        product_code: 'P-900',
        product_specs: 'KTC-50 BF06',
        discount_percent: '95.00',
        total_price: '24.7000',
        shipped_quantity: '1.00',
        quotation_item_id: 77,
      },
      { id: 52, material_id: 903, quantity: 1, unit_price: 0, amount: 0, tax_percent: 0 },
    ],
  },
];

function clone(value) {
  return structuredClone(value);
}

function camelNumericSnapshot(value) {
  if (Array.isArray(value)) return value.map(camelNumericSnapshot);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()),
        camelNumericSnapshot(item),
      ])
    );
  }
  return typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function expectConflict(action) {
  let actual;
  try {
    action();
  } catch (error) {
    actual = error;
  }
  expect(actual).toMatchObject({
    code: 'WORKBENCH_EDIT_CONFLICT',
    status: 409,
    statusCode: 409,
    message: CONFLICT_MESSAGE,
  });
}

describe.each(fixtures)(
  '$kind complete persisted revisions',
  ({ kind, collection, record, rows }) => {
    test('returns an opaque SHA-256 token and accepts exactly that baseline', () => {
      const revision = buildWorkbenchRevision(kind, record, rows);
      expect(revision).toMatch(/^[a-f\d]{64}$/);
      expect(assertWorkbenchRevision(kind, revision, record, rows)).toBe(revision);
      expect(assertWorkbenchRevision(kind, revision.toUpperCase(), record, rows)).toBe(revision);
    });

    test('normalizes raw snake/camel names and decimal strings without losing zero', () => {
      expect(
        buildWorkbenchRevision(kind, camelNumericSnapshot(record), camelNumericSnapshot(rows))
      ).toBe(buildWorkbenchRevision(kind, record, rows));
    });

    test('is independent of result ordering and reads a supplied complete collection', () => {
      const revision = buildWorkbenchRevision(kind, record, rows);
      expect(buildWorkbenchRevision(kind, record, [...rows].reverse())).toBe(revision);
      expect(buildWorkbenchRevision(kind, { ...record, [collection]: rows })).toBe(revision);
      expect(buildWorkbenchRevision(kind, { ...record, [collection]: [] }, rows)).toBe(revision);
    });

    test('does not mutate frozen input records or details', () => {
      const immutable = deepFreeze(clone({ record, rows }));
      buildWorkbenchRevision(kind, immutable.record, immutable.rows);
      expect(immutable).toEqual({ record, rows });
    });

    test('ignores audit metadata, lookup aliases and the revision itself', () => {
      const decoratedHead = {
        ...record,
        updated_at: '2026-11-07T00:00:00Z',
        updated_by: '另一编辑人',
        created_by: '另一个显示名',
        workbenchRevision: 'a'.repeat(64),
        workbench_revision: 'b'.repeat(64),
        resolved_supplier_name: '最新供应商名',
        resolved_customer_name: '最新客户名',
      };
      const decoratedRows = rows.map((row) => ({
        ...row,
        updated_at: '2026-11-07T00:00:00Z',
        created_by: '显示人名',
        stock_quantity: 999,
        stockQuantity: 888,
        resolved_material_name: '当前物料名',
        resolved_specification: '当前规格',
        resolved_unit_name: '当前单位',
        computed_unqualified_quantity: 100,
        workbenchRevision: 'c'.repeat(64),
        workbench_revision: 'd'.repeat(64),
      }));
      expect(buildWorkbenchRevision(kind, decoratedHead, decoratedRows)).toBe(
        buildWorkbenchRevision(kind, record, rows)
      );
    });

    test('detects real head/row identity changes, inserted rows and deleted rows', () => {
      const revision = buildWorkbenchRevision(kind, record, rows);
      const replacements = clone(rows);
      replacements[0].id += 100;
      for (const [head, details] of [
        [{ ...record, id: record.id + 1 }, rows],
        [record, replacements],
        [record, [...rows, { ...rows[0], id: 999 }]],
        [record, rows.slice(1)],
      ])
        expectConflict(() => assertWorkbenchRevision(kind, revision, head, details));
    });

    test('keeps the old-client opt-out limited to an absent expected revision', () => {
      expect(assertWorkbenchRevision(kind, undefined, null, null)).toBeUndefined();
      const revision = buildWorkbenchRevision(kind, record, rows);
      for (const value of [
        null,
        '',
        ' ',
        0,
        false,
        {},
        [],
        'invalid',
        '0'.repeat(64),
        'g'.repeat(64),
        revision.slice(1),
        revision + ' ',
        ' ' + revision,
      ]) {
        expectConflict(() => assertWorkbenchRevision(kind, value, record, rows));
      }
    });

    test('rejects a missing or incomplete persisted snapshot as a conflict', () => {
      const revision = buildWorkbenchRevision(kind, record, rows);
      for (const head of [null, undefined, {}, [], new Date(), { ...record, id: 0 }]) {
        expectConflict(() => assertWorkbenchRevision(kind, revision, head, rows));
      }
      for (const details of [
        null,
        {},
        undefined,
        [null],
        [{ ...rows[0], id: 0 }],
        [{ ...rows[0], id: Number.MAX_SAFE_INTEGER + 1 }],
        [rows[0], rows[0]],
      ]) {
        expectConflict(() => assertWorkbenchRevision(kind, revision, record, details));
      }
    });

    test('normalizes a timestamp Date and an ISO string to the same instant', () => {
      const revision = buildWorkbenchRevision(kind, record, rows);
      expect(
        buildWorkbenchRevision(kind, { ...record, approved_at: new Date(APPROVED_AT) }, rows)
      ).toBe(revision);
      expect(
        buildWorkbenchRevision(kind, { ...record, approved_at: '2026-11-06T09:02:03+08:00' }, rows)
      ).toBe(revision);
    });
  }
);

const headChanges = {
  bom: {
    product_id: 901,
    version: 'V2',
    status: 0,
    remark: '新版备注',
    attachment: '/other.pdf',
    approved_by: '另一审核员',
    approved_at: '2026-11-07T01:02:03Z',
  },
  'purchase-requisition': {
    requisition_number: 'PR-002',
    request_date: '2026-11-07',
    requester: '另一申请人',
    real_name: '另一持久姓名',
    contract_code: 'C-NEW',
    remarks: '新版备注',
    status: 'approved',
    source_type: 'plan',
    source_id: 82,
    approved_by: 8,
    workflow_status: 'complete',
  },
  'purchase-order': {
    order_no: 'PO-002',
    order_date: '2026-11-07',
    supplier_id: 45,
    supplier_name: '修改持久供应商名',
    contract_code: 'C-NEW',
    expected_delivery_date: '2026-11-11',
    contact_person: '另一联系人',
    contact_phone: '456',
    total_amount: '16.125',
    subtotal: 14,
    tax_amount: 3,
    tax_rate: 9,
    remarks: '新版备注',
    status: 'approved',
    requisition_id: 600,
    requisition_number: 'PR-002',
    metal_symbol: 'AL',
    metal_price: 73000,
    metal_price_source: 'market',
    metal_price_date: '2026-11-07',
    metal_price_scheme_id: 21,
    approved_by: 8,
  },
  'sales-order': {
    order_no: 'SO-002',
    customer_id: 47,
    quotation_id: 60,
    contract_code: 'C-NEW',
    total_amount: 27,
    subtotal: 24,
    tax_amount: 4,
    tax_rate: 9,
    payment_terms: '现结',
    delivery_date: '2026-11-11',
    status: 'approved',
    invoice_status: 'invoiced',
    remarks: '新版备注',
    is_locked: 1,
    lock_reason: '已领料',
    locked_by: 8,
    locked_at: APPROVED_AT,
    order_date: '2026-11-07',
    approved_by: 8,
  },
};

test.each(
  fixtures.flatMap((fixture) =>
    Object.entries(headChanges[fixture.kind]).map(([field, value]) => ({
      ...fixture,
      field,
      value,
    }))
  )
)('$kind detects a persisted head change: $field', ({ kind, record, rows, field, value }) => {
  const revision = buildWorkbenchRevision(kind, record, rows);
  expectConflict(() =>
    assertWorkbenchRevision(kind, revision, { ...record, [field]: value }, rows)
  );
});

const rowChanges = {
  bom: {
    bom_id: 600,
    material_id: 902,
    position: 'R3',
    quantity: '0.245',
    base_quantity: 2,
    is_critical: 0,
    unit_id: 3,
    remark: '新版行',
    level: 2,
    parent_id: 22,
    has_sub_bom: 1,
    ref_bom_id: 601,
  },
  'purchase-requisition': {
    material_id: 902,
    material_code: 'M-NEW',
    material_name: '持久新名',
    specification: '20K',
    unit: '箱',
    unit_id: 3,
    quantity: '3.5',
    estimated_price: 3,
    required_date: '2026-11-11',
    remarks: '新版行',
  },
  'purchase-order': {
    material_id: 902,
    material_code: 'M-NEW',
    material_name: '持久新名',
    specification: '3P',
    unit: '箱',
    unit_id: 3,
    price: 4,
    quantity: 3,
    total: 12,
    amount_excluding_tax: 11,
    amount: 7,
    unit_price: 5,
    tax_rate: 9,
    tax_amount: 1,
    delivery_date: '2026-11-11',
    remarks: '新版行',
    metal_symbol: 'AL',
    metal_price: 73000,
    metal_price_min: 71000,
    metal_price_max: 76000,
    metal_price_band_label: '71000-76000',
    price_source: 'manual',
    metal_price_scheme_id: 21,
    metal_price_item_id: 22,
  },
  'sales-order': {
    material_id: 901,
    quantity: 3,
    unit_price: 14,
    amount: 42,
    tax_percent: 9,
    remark: '新版行',
    product_code: 'P-NEW',
    product_specs: 'KTC-50 BF07',
    discount_percent: 90,
    total_price: 23.4,
  },
};

test.each(
  fixtures.flatMap((fixture) =>
    Object.entries(rowChanges[fixture.kind]).map(([field, value]) => ({
      ...fixture,
      field,
      value,
    }))
  )
)('$kind detects a persisted detail change: $field', ({ kind, record, rows, field, value }) => {
  const revision = buildWorkbenchRevision(kind, record, rows);
  const nextRows = clone(rows);
  nextRows[0][field] = value;
  expectConflict(() => assertWorkbenchRevision(kind, revision, record, nextRows));
});

test.each(fixtures.filter(({ kind }) => kind !== 'bom'))(
  '$kind protects tracking and source columns that detail replacement could reset',
  ({ kind, record, rows }) => {
    const revision = buildWorkbenchRevision(kind, record, rows);
    const tracked = [
      'ordered_quantity',
      'received_quantity',
      'warehoused_quantity',
      'inspected_quantity',
      'qualified_quantity',
      'unqualified_quantity',
      'allocated_quantity',
      'reserved_quantity',
      'shipped_quantity',
      'delivered_quantity',
      'returned_quantity',
      'cancelled_quantity',
    ];
    const references = [
      'source_id',
      'source_material_id',
      'source_order_id',
      'source_order_item_id',
      'order_item_id',
      'requisition_item_id',
      'quotation_item_id',
      'contract_item_id',
      'plan_id',
      'task_id',
      'production_plan_id',
      'production_task_id',
    ];
    for (const field of [...tracked, ...references, 'source_type']) {
      const nextRows = clone(rows);
      nextRows[0][field] = field === 'source_type' ? 'new-source' : 99;
      expectConflict(() => assertWorkbenchRevision(kind, revision, record, nextRows));
    }
  }
);

test('BOM approval accepts actor names and distinguishes null from an explicit empty actor', () => {
  const { record, rows } = fixtures[0];
  const revision = buildWorkbenchRevision('bom', record, rows);
  expect(assertWorkbenchRevision('bom', revision, record, rows)).toBe(revision);
  const numericActor = buildWorkbenchRevision('bom', { ...record, approved_by: 7 }, rows);
  expect(
    buildWorkbenchRevision('bom', { ...record, approvedBy: '7', approved_by: undefined }, rows)
  ).toBe(numericActor);
  const unapproved = buildWorkbenchRevision('bom', { ...record, approved_by: null }, rows);
  expect(buildWorkbenchRevision('bom', { ...record, approved_by: undefined }, rows)).toBe(
    unapproved
  );
  expectConflict(() =>
    assertWorkbenchRevision('bom', unapproved, { ...record, approved_by: '' }, rows)
  );
});

test('BOM legacy boolean statuses normalize to 0/1 while archived=2 and real IDs stay distinct', () => {
  const { record, rows } = fixtures[0];
  for (const [boolean, status] of [
    [false, 0],
    [true, 1],
  ]) {
    expect(buildWorkbenchRevision('bom', { ...record, status: boolean }, rows)).toBe(
      buildWorkbenchRevision('bom', { ...record, status }, rows)
    );
  }
  const archived = buildWorkbenchRevision('bom', { ...record, status: 2 }, rows);
  expectConflict(() =>
    assertWorkbenchRevision('bom', archived, { ...record, status: false }, rows)
  );
  expectConflict(() => assertWorkbenchRevision('bom', archived, { ...record, status: true }, rows));
  expectConflict(() => assertWorkbenchRevision('bom', archived, { ...record, id: true }, rows));
});

test('BOM defaults preserve valid zero quantities and canonicalize nullable form fields', () => {
  const record = { id: 1, product_id: 2, version: 'V1', status: 1 };
  const sparse = [{ id: 10, bom_id: 1, material_id: 3, quantity: 0 }];
  const defaults = [
    {
      ...sparse[0],
      base_quantity: 1,
      level: 1,
      parent_id: 0,
      has_sub_bom: 0,
      is_critical: 0,
      remark: '',
      position: '',
      unit_id: null,
      ref_bom_id: null,
    },
  ];
  const revision = buildWorkbenchRevision('bom', record, sparse);
  expect(buildWorkbenchRevision('bom', record, defaults)).toBe(revision);
  expect(
    buildWorkbenchRevision('bom', record, [
      {
        ...defaults[0],
        base_quantity: null,
        level: null,
        parent_id: null,
        has_sub_bom: false,
        is_critical: 'false',
        remark: null,
      },
    ])
  ).toBe(revision);
  expectConflict(() =>
    assertWorkbenchRevision('bom', revision, record, [{ ...defaults[0], quantity: 1 }])
  );
  expectConflict(() =>
    assertWorkbenchRevision('bom', revision, record, [{ ...defaults[0], base_quantity: 0 }])
  );
});

test('decimal normalization handles exponents, Decimal objects, bigint and precise string IDs', () => {
  const record = { id: '90071992547409931', product_id: 2, version: 'V1', status: 1 };
  const rows = [
    {
      id: '90071992547409933',
      bom_id: record.id,
      material_id: 3,
      quantity: '0.000000012500',
      base_quantity: 1,
    },
    {
      id: '90071992547409932',
      bom_id: record.id,
      material_id: 4,
      quantity: '1.00',
      base_quantity: 1,
    },
  ];
  const revision = buildWorkbenchRevision('bom', record, rows);
  const equivalent = [
    { ...rows[1], quantity: 1n, base_quantity: '1.000' },
    { ...rows[0], quantity: new Decimal('1.25e-8'), base_quantity: 1n },
  ];
  expect(buildWorkbenchRevision('bom', { ...record, id: BigInt(record.id) }, equivalent)).toBe(
    revision
  );
  expectConflict(() =>
    assertWorkbenchRevision('bom', revision, record, [
      { ...rows[0], quantity: '0.000000012501' },
      rows[1],
    ])
  );
});

test.each(fixtures.filter(({ kind }) => kind !== 'bom'))(
  '$kind canonicalizes DATE objects using the existing calendar-date convention',
  ({ kind, record, rows }) => {
    const dateField = kind === 'purchase-requisition' ? 'request_date' : 'order_date';
    const revision = buildWorkbenchRevision(kind, record, rows);
    expect(
      buildWorkbenchRevision(kind, { ...record, [dateField]: new Date(2026, 10, 6, 8, 30) }, rows)
    ).toBe(revision);
    expect(
      buildWorkbenchRevision(kind, { ...record, [dateField]: '2026-11-06 08:30:00' }, rows)
    ).toBe(revision);
  }
);

test('sales order created_at is only a calendar-date fallback when order_date is absent', () => {
  const { record, rows } = fixtures[3];
  const revision = buildWorkbenchRevision('sales-order', record, rows);
  expect(
    buildWorkbenchRevision(
      'sales-order',
      {
        ...record,
        order_date: undefined,
        created_at: '2026-11-06 09:10:11',
      },
      rows
    )
  ).toBe(revision);
  expect(
    buildWorkbenchRevision(
      'sales-order',
      {
        ...record,
        created_at: '2027-01-01 23:59:59',
      },
      rows
    )
  ).toBe(revision);
});

test('raw snake fields take precedence over lookup or DTO camel aliases', () => {
  const { record, rows } = fixtures[2];
  const revision = buildWorkbenchRevision('purchase-order', record, rows);
  expect(
    buildWorkbenchRevision(
      'purchase-order',
      { ...record, supplierName: '查询显示名' },
      rows.map((row, index) =>
        index === 0 ? { ...row, materialName: '查询显示名', unitId: 999 } : row
      )
    )
  ).toBe(revision);
});

test('incomplete builds fail visibly instead of fabricating a valid empty baseline', () => {
  const { record, rows } = fixtures[0];
  for (const action of [
    () => buildWorkbenchRevision('bom', record),
    () => buildWorkbenchRevision('bom', record, null),
    () => buildWorkbenchRevision('bom', null, rows),
    () => buildWorkbenchRevision('bom', record, [{ ...rows[0], id: -1 }]),
    () => buildWorkbenchRevision('bom', record, [{ ...rows[0], id: 1.5 }]),
    () => buildWorkbenchRevision('bom', record, [{ ...rows[0], quantity: Infinity }]),
    () => buildWorkbenchRevision('bom', record, [{ ...rows[0], quantity: 'NaN' }]),
    () => buildWorkbenchRevision('bom', record, [{ ...rows[0], quantity: {} }]),
    () => buildWorkbenchRevision('bom', { ...record, approved_at: 'bad-time' }, rows),
  ]) {
    let error;
    try {
      action();
    } catch (actual) {
      error = actual;
    }
    expect(error).toMatchObject({ code: 'WORKBENCH_REVISION_INVALID_SNAPSHOT' });
  }
  expect(buildWorkbenchRevision('bom', record, [])).toMatch(/^[a-f\d]{64}$/);
});

test('an unsupported kind remains a programming error', () => {
  expect(() => buildWorkbenchRevision('unknown', { id: 1 }, [])).toThrow(TypeError);
  expect(() => assertWorkbenchRevision('unknown', 'a'.repeat(64), { id: 1 }, [])).toThrow(
    TypeError
  );
});
