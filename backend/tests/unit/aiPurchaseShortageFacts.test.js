/* global expect, test */
const { derivePurchaseShortageFacts } = require('../../src/services/ai/aiPurchaseShortageFacts');

const stock = (extras = {}) => ({
  materialCode: '300101001',
  quantity: 5,
  unitName: '米',
  ...extras,
});
const complete = (rows = [stock()], pagination = {}) => ({
  success: true,
  data: rows,
  pagination: {
    total: rows.length,
    page: 1,
    pageSize: 100,
    totalPages: rows.length ? 1 : 0,
    ...pagination,
  },
});
const derive = (prompt = '需求20米', rows = [stock()], pagination = {}, options) =>
  derivePurchaseShortageFacts(prompt, complete(rows, pagination), options);

test.each([
  '需求20米，不足的帮我请购',
  '按20米的需求补缺口',
  '按照20m的需求补缺口',
  '型号KTC-50 BF06，需求20米',
  '需求量：20米',
  '需求数量为20米',
  '需要20米',
  '需求２０米',
  '需求20，然后请购不足的数量',
  '需求20帮我请购不足的数量',
  '需求20米，不需要我再次确认',
])('uses the one explicit original demand without model arithmetic: %s', (prompt) => {
  expect(derive(prompt)).toMatchObject({
    success: true,
    materialCode: '300101001',
    unit: '米',
    requiredQuantity: 20,
    stockQuantity: 5,
    shortageQuantity: 15,
  });
});

test.each([
  ['需求3米', 5, 0],
  ['需求5米', 5, 0],
  ['需求0米', 5, 0],
  ['需求0.3米', '0.1', 0.2],
  ['需求0.3米', '0.2', 0.1],
  ['需求20.005米', 5, 15.01],
  ['需求3米', '2.999', 0.01],
  ['需求0.00001米', 0, 0.01],
  ['需求20米', -5, 25],
])(
  'calculates exact decimal demand %s minus stock %s and rounds shortages upward',
  (prompt, quantity, shortageQuantity) => {
    expect(derive(prompt, [stock({ quantity })])).toMatchObject({
      success: true,
      shortageQuantity,
    });
  }
);

test.each([
  [{ quantity: 50, availableQuantity: 5 }, 15],
  [{ quantity: 50, availableQuantity: 0 }, 20],
  [{ quantity: 5, availableQuantity: null }, 15],
  [{ quantity: 5 }, 15],
])(
  'prefers supplied available quantities and otherwise uses the returned balance: %j',
  (quantities, shortageQuantity) => {
    expect(derive('需求20米', [stock(quantities)])).toMatchObject({
      success: true,
      shortageQuantity,
    });
  }
);

test('sums all locations for one exact material and accepts only synonymous units', () => {
  expect(
    derive('需求20米', [
      stock({ id: 'M_L1', quantity: '2.25' }),
      stock({ id: 'M_L2', quantity: '2.75', unitName: 'm' }),
    ])
  ).toMatchObject({ success: true, stockQuantity: 5, shortageQuantity: 15 });
});

test.each(['array', 'list', 'items', 'nested', 'flat'])(
  'accepts actual complete inventory payload shape %s',
  (shape) => {
    const result = complete();
    if (shape === 'list' || shape === 'items') result.data = { [shape]: result.data };
    if (shape === 'nested') {
      result.data = { list: result.data, pagination: result.pagination };
      delete result.pagination;
    }
    if (shape === 'flat') {
      result.data = { list: result.data, ...result.pagination };
      delete result.pagination;
    }
    expect(derivePurchaseShortageFacts('需求20米', result)).toMatchObject({
      success: true,
      shortageQuantity: 15,
    });
  }
);

test.each([
  ['型号KTC-50 BF06，帮我补缺口', 'DEMAND_QUANTITY_REQUIRED'],
  ['库存不足的帮我请购', 'DEMAND_QUANTITY_REQUIRED'],
  ['需求20米，另一个需求3米', 'DEMAND_QUANTITY_AMBIGUOUS'],
  ['需求20米，按20米的需求', 'DEMAND_QUANTITY_AMBIGUOUS'],
  ['需求20-30米', 'DEMAND_QUANTITY_AMBIGUOUS'],
  ['需求20米、30米', 'DEMAND_QUANTITY_AMBIGUOUS'],
  ['需求20和30米', 'DEMAND_QUANTITY_AMBIGUOUS'],
  ['需求-3米', 'DEMAND_QUANTITY_INVALID'],
  ['不需要20米', 'DEMAND_QUANTITY_AMBIGUOUS'],
  ['需求20米，改为30米', 'DEMAND_QUANTITY_AMBIGUOUS'],
])('refuses nonunique or missing demand rather than guessing: %s', (prompt, code) => {
  expect(derive(prompt)).toMatchObject({ success: false, code });
});

test('does not read model remarks or other options as demand', () => {
  expect(derive('型号KTC-50 BF06，帮我请购', [stock()], {}, { remarks: '需求20米' })).toMatchObject(
    { success: false, code: 'DEMAND_QUANTITY_REQUIRED' }
  );
});

test.each([
  [{ total: 2, pageSize: 1, totalPages: 2 }, 'STOCK_PAGE_INCOMPLETE'],
  [{ page: 2 }, 'STOCK_PAGE_INCOMPLETE'],
  [{ total: 2, totalPages: 1 }, 'STOCK_PAGE_INCOMPLETE'],
  [{ total: 0, totalPages: 0 }, 'STOCK_PAGINATION_INVALID'],
  [{ totalPages: 2 }, 'STOCK_PAGINATION_INVALID'],
  [{ page: 0 }, 'STOCK_PAGINATION_INVALID'],
  [{ pageSize: 0 }, 'STOCK_PAGINATION_INVALID'],
  [{ total: null }, 'STOCK_PAGINATION_INVALID'],
])('requires a complete consistent first page: %j', (pagination, code) => {
  expect(derive('需求20米', [stock()], pagination)).toMatchObject({ success: false, code });
});

test('cannot infer completeness from a bare array or malformed tool result', () => {
  expect(derivePurchaseShortageFacts('需求20米', { success: true, data: [stock()] })).toMatchObject(
    { success: false, code: 'STOCK_PAGINATION_INVALID' }
  );
  expect(derivePurchaseShortageFacts('需求20米', { success: false, data: [] })).toMatchObject({
    success: false,
    code: 'STOCK_QUERY_FAILED',
  });
  expect(derivePurchaseShortageFacts('需求20米', { success: true, data: '5' })).toMatchObject({
    success: false,
    code: 'STOCK_DATA_INVALID',
  });
});

test('selects an explicitly named exact code among other complete stock codes', () => {
  const rows = [
    stock(),
    stock({ materialCode: '3001010010', quantity: 90 }),
    stock({ materialCode: '300101002', quantity: 50 }),
  ];
  expect(derive('编码300101001，需求20米', rows)).toMatchObject({
    success: true,
    materialCode: '300101001',
    stockQuantity: 5,
    shortageQuantity: 15,
  });
  expect(derive('先查300101001库存，需求20米', rows)).toMatchObject({
    success: true,
    materialCode: '300101001',
    stockQuantity: 5,
  });
});

test.each([
  ['需求20米', [stock(), stock({ materialCode: 'OTHER' })], 'STOCK_MATERIAL_AMBIGUOUS'],
  ['编码300101，需求20米', [stock()], 'STOCK_MATERIAL_NOT_FOUND'],
  [
    '编码300101001和编码OTHER，需求20米',
    [stock(), stock({ materialCode: 'OTHER' })],
    'STOCK_MATERIAL_AMBIGUOUS',
  ],
  [
    '需求20米',
    [stock({ materialCode: '20' }), stock({ materialCode: '30' })],
    'STOCK_MATERIAL_AMBIGUOUS',
  ],
  ['需求20米', [stock({ materialCode: undefined })], 'STOCK_MATERIAL_CODE_MISSING'],
])('rejects ambiguous material identity without prefix matching: %s', (prompt, rows, code) => {
  expect(derive(prompt, rows)).toMatchObject({ success: false, code });
});

test.each([
  ['需求20m', '米'],
  ['需求20米', 'M'],
  ['需求20公斤', 'kg'],
  ['需求20千克', '公斤'],
  ['需求20KG', '千克'],
  ['需求20件', '个'],
  ['需求20只', '台'],
  ['需求20pcs', '件'],
  ['需求20套', '套'],
])('accepts exact units or the explicit same-unit aliases: %s / %s', (prompt, unitName) => {
  expect(derive(prompt, [stock({ unitName })])).toMatchObject({
    success: true,
    unit: unitName,
    shortageQuantity: 15,
  });
});

test.each([
  ['需求20箱', '个'],
  ['需求20mm', '米'],
  ['需求20克', 'kg'],
  ['需求20米/卷', '米'],
])('does not convert packages, lengths or weights automatically: %s / %s', (prompt, unitName) => {
  expect(derive(prompt, [stock({ unitName })])).toMatchObject({
    success: false,
    code: 'DEMAND_UNIT_MISMATCH',
  });
});

test('rejects absent and inconsistent stock units', () => {
  expect(derive('需求20米', [stock({ unitName: '' })])).toMatchObject({
    success: false,
    code: 'STOCK_UNIT_MISSING',
  });
  expect(derive('需求20米', [stock(), stock({ unitName: 'kg' })])).toMatchObject({
    success: false,
    code: 'STOCK_UNIT_MISMATCH',
  });
  expect(derive('需求20米', [stock({ unit: 'kg', unitName: '米' })])).toMatchObject({
    success: false,
    code: 'STOCK_UNIT_MISMATCH',
  });
});

test.each(['', ' ', 'bad', '5m', '0x10', true, [], {}, NaN, Infinity])(
  'never turns invalid stock %j into zero',
  (quantity) => {
    expect(derive('需求20米', [stock({ quantity })])).toMatchObject({
      success: false,
      code: 'STOCK_QUANTITY_INVALID',
    });
  }
);

test('rejects missing quantities and invalid preferred available quantities', () => {
  expect(derive('需求20米', [stock({ quantity: undefined })])).toMatchObject({
    success: false,
    code: 'STOCK_QUANTITY_MISSING',
  });
  expect(derive('需求20米', [stock({ quantity: 5, availableQuantity: 'invalid' })])).toMatchObject({
    success: false,
    code: 'STOCK_QUANTITY_INVALID',
  });
});

test('rejects duplicate stock rows and quantities that cannot safely be saved', () => {
  expect(derive('需求20米', [stock({ id: 'ROW' }), stock({ id: 'ROW' })])).toMatchObject({
    success: false,
    code: 'STOCK_ROWS_DUPLICATED',
  });
  expect(derive('需求100000000米', [stock({ quantity: 0 })])).toMatchObject({
    success: false,
    code: 'SHORTAGE_QUANTITY_OUT_OF_RANGE',
  });
});

test('inconsistent identity fields and duplicated other rows cannot establish a complete stock result', () => {
  expect(derive('需求20米', [stock({ code: 'OTHER' })])).toMatchObject({
    success: false,
    code: 'STOCK_MATERIAL_AMBIGUOUS',
  });
  expect(
    derive('编码300101001，需求20米', [
      stock({ id: 'ONE' }),
      stock({ id: 'OTHER', materialCode: 'OTHER' }),
      stock({ id: 'OTHER', materialCode: 'OTHER' }),
    ])
  ).toMatchObject({ success: false, code: 'STOCK_ROWS_DUPLICATED' });
});

test.each(['补足安全库存', '补足最低库存', '补到最低库存', '補足安全庫存'])(
  'uses consistent real minStock only for an explicit target: %s',
  (prompt) => {
    expect(
      derive(prompt, [stock({ minStock: '20.005' }), stock({ quantity: 0, minStock: '20.005' })])
    ).toMatchObject({
      success: true,
      requiredQuantity: 20.005,
      stockQuantity: 5,
      shortageQuantity: 15.01,
    });
  }
);

test('an explicit demand takes precedence over a safety target and generic shortages do not imply it', () => {
  expect(derive('需求3米，补足安全库存', [stock({ minStock: 20 })])).toMatchObject({
    success: true,
    requiredQuantity: 3,
    shortageQuantity: 0,
  });
  expect(derive('帮我补缺口', [stock({ minStock: 20 })])).toMatchObject({
    success: false,
    code: 'DEMAND_QUANTITY_REQUIRED',
  });
});

test.each(['补足安全库存到20米', '补足最低库存20米'])(
  'uses an explicitly provided target rather than a different stored minimum: %s',
  (prompt) => {
    expect(derive(prompt, [stock({ minStock: 10 })])).toMatchObject({
      success: true,
      requiredQuantity: 20,
      shortageQuantity: 15,
    });
  }
);

test('requires consistent valid minStock in every selected stock row', () => {
  expect(derive('补足安全库存', [stock()])).toMatchObject({
    success: false,
    code: 'SAFETY_STOCK_TARGET_MISSING',
  });
  expect(derive('补足安全库存', [stock({ minStock: -1 })])).toMatchObject({
    success: false,
    code: 'SAFETY_STOCK_TARGET_MISSING',
  });
  expect(derive('补足安全库存', [stock({ minStock: 20 }), stock({ minStock: 30 })])).toMatchObject({
    success: false,
    code: 'SAFETY_STOCK_TARGET_AMBIGUOUS',
  });
  expect(derive('不要补足安全库存', [stock({ minStock: 20 })])).toMatchObject({
    success: false,
    code: 'DEMAND_QUANTITY_AMBIGUOUS',
  });
});

const verifiedOptions = () => ({
  queryKeyword: '300101001',
  referenceMaterial: { code: '300101001', unitName: '米' },
});
test('an empty complete stock page needs a verified exact material reference', () => {
  expect(derive('需求20米', [])).toMatchObject({
    success: false,
    code: 'INVENTORY_REFERENCE_REQUIRED',
  });
  const result = derive('编码300101001，需求20米', [], {}, verifiedOptions());
  expect(result).toMatchObject({
    success: true,
    materialCode: '300101001',
    stockQuantity: 0,
    shortageQuantity: 20,
  });
  expect(result.note).toContain('当前授权查询范围没有库存余额记录');
});

test.each([
  { queryKeyword: '300101', referenceMaterial: { code: '300101001', unit: '米' } },
  { queryKeyword: '300101001 ', referenceMaterial: { code: '300101001', unit: '米' } },
  { queryKeyword: '300101001', referenceMaterial: { code: '300101001' } },
  {
    queryKeyword: '300101001',
    referenceMaterial: { code: '300101001', materialCode: 'OTHER', unit: '米' },
  },
])('never uses an incompatible zero-stock reference: %j', (options) => {
  expect(derive('需求20米', [], {}, options)).toMatchObject({
    success: false,
    code: 'INVENTORY_REFERENCE_INVALID',
  });
});

test('verified zero stock cannot override incomplete pagination or a different explicit original code', () => {
  expect(derive('需求20米', [], { total: 1, totalPages: 1 }, verifiedOptions())).toMatchObject({
    success: false,
    code: 'STOCK_PAGE_INCOMPLETE',
  });
  expect(derive('编码OTHER，需求20米', [], {}, verifiedOptions())).toMatchObject({
    success: false,
    code: 'STOCK_MATERIAL_NOT_FOUND',
  });
});

test('the reference code comparison is literal and a stock reference cannot supply a missing demand', () => {
  expect(
    derive(
      '需求20米',
      [],
      {},
      { queryKeyword: '300101001', referenceMaterial: { code: ' 300101001 ', unit: '米' } }
    )
  ).toMatchObject({ success: false, code: 'INVENTORY_REFERENCE_INVALID' });
  expect(
    derive(
      '补缺口',
      [],
      {},
      {
        ...verifiedOptions(),
        referenceMaterial: { ...verifiedOptions().referenceMaterial, remarks: '需求20米' },
      }
    )
  ).toMatchObject({ success: false, code: 'DEMAND_QUANTITY_REQUIRED' });
});

test('facts preserve inputs and describe only the current authorized book-stock scope', () => {
  const result = complete();
  const before = structuredClone(result);
  const facts = derivePurchaseShortageFacts('需求20米', result);
  expect(result).toEqual(before);
  expect(facts.note).toContain('授权查询范围');
  expect(facts.note).toContain('账面库存');
  expect(facts).not.toHaveProperty('saved');
});
