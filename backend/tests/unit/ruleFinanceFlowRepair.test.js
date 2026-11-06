/* global afterEach, beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
  getConnection: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), debug: jest.fn(), warn: jest.fn() },
}));
jest.mock('../../src/utils/userHelper', () => ({
  getCurrentUserName: jest.fn(async (req) => req.user.username),
}));
jest.mock('../../src/utils/dateUtils', () => ({ currentDateString: () => '2026-11-06' }));
jest.mock('../../src/services/AuditService', () => ({
  AuditService: { log: jest.fn(), logFromRequest: jest.fn() },
  AuditAction: { UPDATE: 'update' },
  AuditModule: { PRICING: 'pricing' },
}));

const db = require('../../src/config/db');
const costs = require('../../src/controllers/business/finance/standardCostVersionController');
const pricing = require('../../src/controllers/business/finance/pricingController');
const { AuditService } = require('../../src/services/AuditService');
const { createRuleFinanceSandbox } = require('../helpers/ruleFinanceSandbox');
let sandbox;
const actor = {
  user: { id: 7, username: 'maker' },
  params: { id: '41', productId: '1' },
  query: {},
  body: {},
};
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const invoke = async (controller, method, request = actor) => {
  const res = response();
  await controller[method](request, res);
  return { status: res.status.mock.lastCall[0], body: res.json.mock.lastCall[0] };
};
const priceRequest = (body = {}) => ({
  ...actor,
  body: {
    productId: 2,
    costPrice: 125,
    suggestedPrice: 200,
    profitMargin: 60,
    strategies: [],
    effectiveDate: '2026-11-06',
    ...body,
  },
});
beforeEach(() => {
  jest.clearAllMocks();
  sandbox = createRuleFinanceSandbox();
  db.pool.query.mockImplementation(sandbox.pool.query);
  db.pool.execute.mockImplementation(sandbox.pool.execute);
  db.pool.getConnection.mockImplementation(sandbox.getConnection);
  db.getConnection.mockImplementation(sandbox.getConnection);
  AuditService.log.mockImplementation(sandbox.recordAudit);
  AuditService.logFromRequest.mockImplementation(async (...args) => sandbox.recordAudit(args));
});
afterEach(() => sandbox.close());

test('standard costs select the latest approved BOM and exclude newer drafts and deleted versions', async () => {
  sandbox.seedBom({ id: 11, quantity: 2, status: 2, approvedAt: '2026-11-01' });
  sandbox.seedBom({ id: 12, quantity: 3, approvedAt: '2026-11-04' });
  sandbox.seedBom({ id: 13, quantity: 100, approvedBy: null, approvedAt: null });
  sandbox.seedBom({ id: 14, quantity: 50, approvedAt: '2026-11-05' });
  sandbox.database.exec("UPDATE bom_masters SET deleted_at='2026-11-05' WHERE id=14");
  const result = await invoke(costs, 'generateCostsFromPurchase');
  expect(result.status).toBe(200);
  expect(
    sandbox.database.prepare('SELECT standard_price FROM standard_costs WHERE material_id=1').get()
      .standard_price
  ).toBe(30);
});

test('standard and pricing costs divide BOM quantities by their per-unit base', async () => {
  sandbox.seedBom({ quantity: 20, baseQuantity: 10 });
  expect((await invoke(costs, 'generateCostsFromPurchase')).status).toBe(200);
  expect(
    sandbox.database.prepare('SELECT standard_price FROM standard_costs WHERE material_id=1').get()
      .standard_price
  ).toBe(20);
  const calculated = await invoke(pricing, 'calculateBomCost');
  const preview = await invoke(pricing, 'getBomDetails');
  expect(calculated.status).toBe(200);
  expect(calculated.body.data.cost).toBe(20);
  expect(preview.body.data.totalCost).toBe(20);
});

test('purchase averaging uses purchased quantity as weight', async () => {
  sandbox.database.exec("INSERT INTO purchase_orders VALUES(1,'completed','2026-11-01',NULL)");
  sandbox.database.exec(
    "INSERT INTO purchase_order_items VALUES(1,1,2,10,1,1,'个'),(2,1,2,20,9,1,'个')"
  );
  expect((await invoke(costs, 'generateCostsFromPurchase')).status).toBe(200);
  expect(
    sandbox.database.prepare('SELECT standard_price FROM standard_costs WHERE material_id=2').get()
      .standard_price
  ).toBe(19);
});

test('missing component prices remain visible and prevent incomplete version submission and approval', async () => {
  sandbox.seedBom();
  sandbox.database.exec(
    "INSERT INTO materials(id,code,name,cost_price,price) VALUES(3,'C-MISSING','缺价子件',0,0)"
  );
  sandbox.database.exec(
    'INSERT INTO bom_details(id,bom_id,material_id,quantity) VALUES(111,11,3,1)'
  );
  const generated = await invoke(costs, 'generateCostsFromPurchase');
  expect(generated.status).toBe(200);
  expect(generated.body.data).toMatchObject({
    complete: false,
    missingMaterials: expect.arrayContaining([expect.objectContaining({ code: 'C-MISSING' })]),
  });
  expect((await invoke(costs, 'submitVersion')).status).toBe(400);
  sandbox.database.exec("UPDATE standard_cost_versions SET status='pending' WHERE id=41");
  expect(
    (await invoke(costs, 'approveVersion', { ...actor, user: { id: 8, username: 'reviewer' } }))
      .status
  ).toBe(400);
  expect(
    sandbox.database.prepare('SELECT status FROM standard_cost_versions WHERE id=41').get().status
  ).toBe('pending');
});

test('draft completeness is restored from saved costs and cleared only after successful repricing', async () => {
  sandbox.seedBom();
  sandbox.database.exec(
    "INSERT INTO materials(id,code,name,cost_price,price) VALUES(3,'C-MISSING','缺价子件',0,0)"
  );
  sandbox.database.exec(
    'INSERT INTO bom_details(id,bom_id,material_id,quantity) VALUES(111,11,3,1)'
  );
  const generated = (await invoke(costs, 'generateCostsFromPurchase')).body.data;
  expect(generated).toMatchObject({
    complete: false,
    missingCount: 2,
    incompleteMaterials: expect.arrayContaining([
      expect.objectContaining({ code: 'P-1' }),
      expect.objectContaining({ code: 'C-MISSING' }),
    ]),
  });
  const reopened = await invoke(costs, 'getVersions');
  expect(reopened.status).toBe(200);
  expect(reopened.body.data.list[0]).toMatchObject({
    id: 41,
    status: 'draft',
    complete: false,
    costGenerated: true,
    materialCount: 3,
    insertedCount: 3,
    pricedCount: 1,
    missingCount: 2,
    missingMaterials: expect.arrayContaining([expect.objectContaining({ code: 'C-MISSING' })]),
  });
  sandbox.database.exec('UPDATE materials SET cost_price=5 WHERE id=3');
  expect((await invoke(costs, 'getVersions')).body.data.list[0].complete).toBe(false);
  expect((await invoke(costs, 'generateCostsFromPurchase')).body.data.complete).toBe(true);
  expect((await invoke(costs, 'getVersions')).body.data.list[0]).toMatchObject({
    status: 'draft',
    complete: true,
    costGenerated: true,
    pricedCount: 3,
    missingCount: 0,
    missingMaterials: [],
  });
});

test('new cost draft reports ungenerated coverage and ignores inactive and deleted materials', async () => {
  sandbox.database.exec(
    "INSERT INTO materials(id,code,name,status,deleted_at) VALUES(3,'INACTIVE','停用',0,NULL),(4,'DELETED','已删除',1,'2026-11-05')"
  );
  expect((await invoke(costs, 'getVersions')).body.data.list[0]).toMatchObject({
    complete: false,
    costGenerated: false,
    materialCount: 2,
    insertedCount: 0,
    pricedCount: 0,
    missingCount: 2,
    missingMaterials: [
      expect.objectContaining({ code: 'C-2', reason: '尚未生成标准成本' }),
      expect.objectContaining({ code: 'P-1', reason: '尚未生成标准成本' }),
    ],
  });
});

test('draft missing-cost details are bounded while completeness and missing counts cover every material', async () => {
  const insert = sandbox.database.prepare(
    'INSERT INTO materials(id,code,name,cost_price,price) VALUES(?,?,?,?,?)'
  );
  for (let id = 3; id <= 115; id++) insert.run(id, `M-${id}`, '合成缺价物料', 0, 0);
  const listed = (await invoke(costs, 'getVersions')).body.data.list[0];
  expect(listed).toMatchObject({ complete: false, materialCount: 115, missingCount: 115 });
  expect(listed.missingMaterials).toHaveLength(100);
});

test('the maker cannot approve a cost version and receives a business rejection', async () => {
  sandbox.database.exec("UPDATE standard_cost_versions SET status='pending' WHERE id=41");
  expect((await invoke(costs, 'approveVersion')).status).toBe(400);
});

test('pricing cannot persist a price and cost markup that disagree', async () => {
  const before = sandbox.snapshot();
  const result = await invoke(pricing, 'createPricing', priceRequest({ profitMargin: 100 }));
  expect(result.status).toBe(400);
  expect(sandbox.snapshot()).toEqual(before);
});

test('pricing validates additive strategy cost before persisting the final markup', async () => {
  const result = await invoke(
    pricing,
    'createPricing',
    priceRequest({
      costPrice: 100,
      suggestedPrice: 220,
      profitMargin: 100,
      strategies: [{ fieldId: 7, fieldValue: 10 }],
    })
  );
  expect(result.status).toBe(200);
  expect(
    sandbox.database
      .prepare('SELECT cost_price,suggested_price,profit_margin FROM product_pricing')
      .get()
  ).toMatchObject({ cost_price: 100, suggested_price: 220, profit_margin: 100 });
  const inconsistent = await invoke(
    pricing,
    'createPricing',
    priceRequest({
      costPrice: 100,
      suggestedPrice: 200,
      profitMargin: 100,
      strategies: [{ fieldId: 7, fieldValue: 10 }],
    })
  );
  expect(inconsistent.status).toBe(400);
});

test('packaging and percentage strategies enter the adjusted cost base while informational fields do not', async () => {
  const result = await invoke(
    pricing,
    'createPricing',
    priceRequest({
      costPrice: 100,
      suggestedPrice: 230,
      profitMargin: 100,
      strategies: [
        { fieldId: 7, fieldValue: 10 },
        { fieldId: 8, fieldValue: 5 },
        { fieldId: 9, fieldValue: 90 },
      ],
    })
  );
  expect(result.status).toBe(200);
  const audit = JSON.parse(
    sandbox.database.prepare('SELECT body FROM test_pricing_audit').get().body
  );
  expect(audit.newValue).toMatchObject({ adjusted_cost: 115, profit_margin: 100 });
});

test('required pricing audit failure rolls back price, version and strategies as one transaction', async () => {
  const before = sandbox.snapshot();
  sandbox.faults.audit = true;
  const result = await invoke(pricing, 'createPricing', priceRequest());
  expect(result.status).toBe(500);
  expect(sandbox.snapshot()).toEqual(before);
});

test('complete cost draft submits, separates review, archives the previous version and supplies frozen pricing cost', async () => {
  sandbox.seedBom();
  sandbox.database.exec(
    "INSERT INTO standard_cost_versions(id,version_no,status,effective_date,created_by) VALUES(40,'OLD','active','2026-01-01','old')"
  );
  sandbox.database.exec(
    "INSERT INTO standard_costs(version_id,material_id,standard_price,is_active,status,effective_date) VALUES(40,1,90,1,'active','2026-01-01'),(40,2,30,1,'active','2026-01-01')"
  );
  expect((await invoke(costs, 'generateCostsFromPurchase')).body.data.complete).toBe(true);
  expect((await invoke(costs, 'submitVersion')).status).toBe(200);
  expect(
    sandbox.database.prepare('SELECT status FROM standard_cost_versions WHERE id=41').get().status
  ).toBe('pending');
  expect(
    (await invoke(costs, 'approveVersion', { ...actor, user: { id: 8, username: 'reviewer' } }))
      .status
  ).toBe(200);
  expect(
    sandbox.database
      .prepare('SELECT status,approved_by FROM standard_cost_versions WHERE id=41')
      .get()
  ).toMatchObject({ status: 'active', approved_by: 'reviewer' });
  expect(
    sandbox.database.prepare('SELECT status FROM standard_cost_versions WHERE id=40').get().status
  ).toBe('archived');
  expect(
    sandbox.database
      .prepare('SELECT SUM(is_active) AS count FROM standard_costs WHERE version_id=40')
      .get().count
  ).toBe(0);
  const result = await invoke(pricing, 'calculateBomCost');
  expect(result.body.data).toMatchObject({ cost: 30, costType: 'frozen_standard', complete: true });
});

test.each([
  [0.01, 1, 0.1],
  [2.5, 1, 25],
  [20, 10, 20],
])(
  'BOM quantity %s base %s yields per-product cost %s',
  async (quantity, baseQuantity, expected) => {
    sandbox.seedBom({ quantity, baseQuantity });
    expect((await invoke(pricing, 'calculateBomCost')).body.data.cost).toBe(expected);
    expect((await invoke(pricing, 'getBomDetails')).body.data.totalCost).toBe(expected);
  }
);

test('inline assemblies multiply each base once and preview counts the parent subtree once', async () => {
  sandbox.database.exec(
    "INSERT INTO materials(id,code,name,cost_price,price) VALUES(3,'ASM','内联组件',99,99)"
  );
  sandbox.seedBom({ componentId: 3, quantity: 3 });
  sandbox.database.exec(
    'INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,parent_id,level) VALUES(111,11,2,20,10,110,2)'
  );
  expect((await invoke(costs, 'generateCostsFromPurchase')).status).toBe(200);
  expect(
    sandbox.database.prepare('SELECT standard_price FROM standard_costs WHERE material_id=1').get()
      .standard_price
  ).toBe(60);
  expect((await invoke(pricing, 'calculateBomCost')).body.data.cost).toBe(60);
  const preview = (await invoke(pricing, 'getBomDetails')).body.data;
  expect(preview.totalCost).toBe(60);
  expect(preview.details.find((line) => line.materialId === 2)).toMatchObject({
    quantity: 6,
    subtotal: 60,
  });
});

test('explicit approved sub-BOM references retain their version when a newer approved sub-BOM exists', async () => {
  sandbox.database.exec(
    "INSERT INTO materials(id,code,name,cost_price,price) VALUES(3,'ASM','引用组件',0,0)"
  );
  sandbox.seedBom({
    id: 31,
    productId: 3,
    quantity: 20,
    baseQuantity: 10,
    approvedAt: '2026-11-01',
  });
  sandbox.seedBom({ id: 32, productId: 3, quantity: 50, approvedAt: '2026-11-05' });
  sandbox.seedBom({ componentId: 3, quantity: 3, hasSubBom: 1, refBomId: 31 });
  expect((await invoke(costs, 'generateCostsFromPurchase')).status).toBe(200);
  expect(
    sandbox.database.prepare('SELECT standard_price FROM standard_costs WHERE material_id=1').get()
      .standard_price
  ).toBe(60);
  expect((await invoke(pricing, 'calculateBomCost')).body.data.cost).toBe(60);
  expect((await invoke(pricing, 'getBomDetails')).body.data.totalCost).toBe(60);
});

test.each([null, 31])(
  'required sub-BOM %s cannot silently use the assembly fallback price when unapproved',
  async (refBomId) => {
    sandbox.database.exec(
      "INSERT INTO materials(id,code,name,cost_price,price) VALUES(3,'ASM','缺少已审核BOM的组件',99,99)"
    );
    sandbox.seedBom({ id: 31, productId: 3, approvedBy: null, approvedAt: null });
    sandbox.seedBom({ componentId: 3, hasSubBom: 1, refBomId });
    const result = await invoke(costs, 'generateCostsFromPurchase');
    expect(result.body.data.complete).toBe(false);
    expect(result.body.data.missingMaterials.some((item) => item.reason.includes('未审核'))).toBe(
      true
    );
    expect((await invoke(costs, 'submitVersion')).status).toBe(400);
  }
);

test('zero legacy BOM usage contributes no cost and does not require a price', async () => {
  sandbox.seedBom();
  sandbox.database.exec(
    'INSERT INTO bom_details(id,bom_id,material_id,quantity) VALUES(111,11,999,0)'
  );
  const result = await invoke(costs, 'generateCostsFromPurchase');
  expect(result.body.data.complete).toBe(true);
  expect(result.body.data.missingMaterials).toEqual([]);
  expect(
    sandbox.database.prepare('SELECT standard_price FROM standard_costs WHERE material_id=1').get()
      .standard_price
  ).toBe(30);
});

test('cyclic approved BOMs produce incomplete drafts and cannot be published using a fallback price', async () => {
  sandbox.seedBom({ productId: 1, componentId: 2 });
  sandbox.seedBom({ id: 21, productId: 2, componentId: 1 });
  const result = await invoke(costs, 'generateCostsFromPurchase');
  expect(result.body.data.complete).toBe(false);
  expect(result.body.data.missingMaterials.some((item) => item.reason.includes('循环'))).toBe(true);
  expect((await invoke(costs, 'submitVersion')).status).toBe(400);
});

test.each(['empty', 'legacy partial'])(
  '%s cost versions cannot be submitted or approved without complete material coverage',
  async (type) => {
    if (type === 'legacy partial')
      sandbox.database.exec(
        "INSERT INTO standard_costs(version_id,material_id,standard_price,status,is_active) VALUES(41,1,10,'draft',0)"
      );
    expect((await invoke(costs, 'submitVersion')).status).toBe(400);
    sandbox.database.exec("UPDATE standard_cost_versions SET status='pending' WHERE id=41");
    expect(
      (await invoke(costs, 'approveVersion', { ...actor, user: { id: 8, username: 'reviewer' } }))
        .status
    ).toBe(400);
  }
);

test('invalid BOM bases remain incomplete and preview returns a business error', async () => {
  sandbox.seedBom({ baseQuantity: 0 });
  expect((await invoke(costs, 'generateCostsFromPurchase')).body.data.complete).toBe(false);
  expect((await invoke(pricing, 'getBomDetails')).status).toBe(400);
});

test('cost regeneration failure restores previous draft values instead of leaving a partial overwrite', async () => {
  sandbox.seedBom();
  sandbox.database.exec(
    "INSERT INTO standard_costs(version_id,material_id,standard_price,status,is_active) VALUES(41,1,99,'draft',0),(41,2,88,'draft',0)"
  );
  const before = sandbox.snapshot();
  sandbox.faults.query = (sql, values) =>
    /INSERT INTO standard_costs/i.test(sql) && values[1] === 2
      ? new Error('Synthetic cost detail failure')
      : null;
  expect((await invoke(costs, 'generateCostsFromPurchase')).status).toBe(500);
  expect(sandbox.snapshot()).toEqual(before);
});

test('no active materials returns a clear business error without overwriting the draft', async () => {
  sandbox.database.exec('UPDATE materials SET status=0');
  const before = sandbox.snapshot();
  expect((await invoke(costs, 'generateCostsFromPurchase')).status).toBe(400);
  expect(sandbox.snapshot()).toEqual(before);
});

test.each([
  [{ fieldId: 99, fieldValue: 10 }],
  [{ fieldId: 7, fieldValue: -1 }],
  [{ fieldId: 7, fieldValue: null }],
  [{ fieldId: 7.5, fieldValue: 10 }],
  [{ fieldId: 7, fieldValue: Infinity }],
  [
    { fieldId: 7, fieldValue: 10 },
    { fieldId: 7, fieldValue: 5 },
  ],
])('invalid strategy %j cannot create a pricing version', async (strategies) => {
  const before = sandbox.snapshot();
  expect((await invoke(pricing, 'createPricing', priceRequest({ strategies }))).status).toBe(400);
  expect(sandbox.snapshot()).toEqual(before);
});

function seedPricingStrategy() {
  sandbox.database.exec(
    'INSERT INTO product_pricing(id,product_id,cost_price,suggested_price,profit_margin,version,is_active) VALUES(1,2,100,220,100,1,1)'
  );
  sandbox.database.exec(
    'INSERT INTO product_pricing_strategies(pricing_id,field_id,field_value) VALUES(1,7,10)'
  );
}

test('omitting strategies retains the existing strategy in the next pricing version', async () => {
  seedPricingStrategy();
  expect(
    (
      await invoke(
        pricing,
        'createPricing',
        priceRequest({ profitMargin: 48.15, strategies: undefined })
      )
    ).status
  ).toBe(200);
  expect(
    sandbox.database
      .prepare('SELECT field_id,field_value FROM product_pricing_strategies WHERE pricing_id=2')
      .all()
  ).toEqual([expect.objectContaining({ field_id: 7, field_value: 10 })]);
});

test('an explicit empty strategy array clears current strategies and keeps their history', async () => {
  seedPricingStrategy();
  expect((await invoke(pricing, 'createPricing', priceRequest())).status).toBe(200);
  expect(
    sandbox.database
      .prepare('SELECT COUNT(*) AS count FROM product_pricing_strategies WHERE pricing_id=2')
      .get().count
  ).toBe(0);
  expect(
    sandbox.database
      .prepare('SELECT COUNT(*) AS count FROM product_pricing_strategies WHERE pricing_id=1')
      .get().count
  ).toBe(1);
});

test('selling below strategy-adjusted cost follows the existing per-user cost-price setting', async () => {
  const request = priceRequest({
    costPrice: 100,
    suggestedPrice: 110,
    profitMargin: -8.33,
    strategies: [{ fieldId: 7, fieldValue: 20 }],
  });
  expect((await invoke(pricing, 'createPricing', request)).status).toBe(400);
  sandbox.database.exec(
    'INSERT INTO user_pricing_settings VALUES(7,\'{"allowCostPrice":true,"minProfitMargin":-100}\')'
  );
  expect((await invoke(pricing, 'createPricing', request)).status).toBe(200);
});

test('successful pricing persists its required audit on the same active transaction as the price', async () => {
  expect((await invoke(pricing, 'createPricing', priceRequest())).status).toBe(200);
  const audit = sandbox.database.prepare('SELECT * FROM test_pricing_audit').get();
  expect(audit.connection_id).toBe(sandbox.connections[0].id);
  const writes = sandbox.executions.filter((row) => /^\s*(INSERT|UPDATE)/i.test(row.sql));
  expect(writes.every((row) => row.active && row.connectionId === audit.connection_id)).toBe(true);
});
