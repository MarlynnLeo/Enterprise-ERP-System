import { describe, expect, test } from 'vitest';
import {
  bomIsApproved,
  findWorkbenchRouteTarget,
  getWorkbenchTargets,
  liveWorkbenchBomResult,
  workbenchId,
  workbenchTarget,
} from '@/utils/aiWorkbenchTargets';

// Fixtures follow AIBusinessMutationService's committed receipts and
// AIBomAnalysisService/AI query results; no API or database is used here.
const items = (count) =>
  Array.from({ length: count }, (_, index) => ({
    id: 101 + index,
    materialId: 1001 + index,
    materialCode: `PART-${index + 1}`,
    materialName: `完整明细${index + 1}`,
    materialSpecs: `规格${index + 1}`,
    quantity: index === 3 ? 0 : index === 46 ? '0.2400' : 1,
    baseQuantity: index === 46 ? '0.0250' : 1,
    unitName: '米',
    parentId: index === 1 ? 101 : index === 2 ? 102 : 0,
    level: index === 2 ? 3 : index === 1 ? 2 : 1,
    hasSubBom: index === 0 || index === 40 ? 1 : 0,
    refBomId: index === 0 ? 5001 : index === 40 ? 5002 : null,
  }));
const committedClone = () => ({
  success: true,
  executed: true,
  type: 'material_cloned',
  operationId: '9e080692-ea2b-4d26-8873-4e4389989a9b',
  requiresUserAction: true,
  targetRoute: '/basedata/boms',
  data: {
    newMaterial: { id: 17431, code: '105224369', name: '脚踏开关', specs: 'HRF-HD62YB2-4M YYW' },
    sourceMaterial: { id: 16000, code: '105224014', name: '脚踏开关', specs: 'HRF-HD62YB2-4M' },
    referenceMother: { id: 16000, code: '105224014', autoMatched: true },
    sourceBomId: 4649,
    bomCloned: true,
    bomId: 5125,
    version: 'V1.1',
    status: 'draft',
    approvalStatus: 'unapproved',
    clonedDetailsCount: 47,
    detailsCount: 47,
    items: items(40),
  },
});
const bomReceipt = (data, extra = {}) => ({ success: true, type: 'bom', data, ...extra });
const fullBomRecord = (overrides = {}) => ({
  id: 5125,
  productId: 17431,
  productCode: '105224369',
  productName: '脚踏开关',
  productSpecs: 'HRF-HD62YB2-4M YYW',
  version: 'V1.1',
  status: 1,
  approved: 0,
  approvedBy: null,
  details: items(47),
  ...overrides,
});
const orderKinds = [
  {
    kind: 'purchase-order',
    tool: 'query_purchase_orders',
    type: 'purchase_orders',
    code: 'PO-402',
    id: 402,
  },
  {
    kind: 'sales-order',
    tool: 'query_sales_orders',
    type: 'sales_orders',
    code: 'SO-403',
    id: 403,
  },
];
const orderReceipt = (definition, data) => ({ success: true, type: definition.type, data });

describe('workbench identities use valid record IDs', () => {
  test.each([5125, '5125', ' 5125 ', '005125'])('normalizes a positive integer ID %j', (value) =>
    expect(workbenchId(value)).toBe(5125)
  );
  test.each([
    null,
    undefined,
    true,
    false,
    0,
    -1,
    1.5,
    '1e2',
    '5.1',
    '',
    Number.MAX_SAFE_INTEGER + 1,
  ])('rejects a missing or inexact record ID %j', (value) => expect(workbenchId(value)).toBe(0));
  test('a BOM product identity remains distinct from its BOM record ID', () => {
    const target = workbenchTarget({
      kind: 'bom',
      id: '5125',
      productId: '17431',
      code: ' 105224369 ',
      version: ' V1.1 ',
    });
    expect(target).toMatchObject({
      id: 5125,
      productId: 17431,
      code: '105224369',
      version: 'V1.1',
      key: 'bom:5125',
    });
    expect(target.key).not.toContain('17431');
    expect(workbenchTarget({ kind: 'bom', productId: 17431, code: '105224369' })).toMatchObject({
      id: 0,
      key: 'bom:product:17431',
    });
    expect(workbenchTarget({ kind: 'sales-order', id: 0, code: 'SO-403' })).toBeNull();
  });
});

describe('BOM targets follow complete committed and query result identities', () => {
  test.each([
    { isConsensus: true, is_consensus: false },
    { isConsensus: false, is_consensus: true },
  ])('conflicting legacy consensus aliases retain the unresolved guard (%#)', flags => {
    const receipt = { ...committedClone(), ...flags };
    expect(getWorkbenchTargets(receipt, 'clone_material_and_bom')).toEqual([]);
  });

  test('a committed clone targets only its new BOM and material, independently of the 40-row receipt preview', () => {
    const receipt = committedClone();
    const original = structuredClone(receipt);
    expect(getWorkbenchTargets(receipt, 'clone_material_and_bom')).toEqual([
      expect.objectContaining({
        kind: 'bom',
        id: 5125,
        productId: 17431,
        code: '105224369',
        version: 'V1.1',
      }),
    ]);
    expect(receipt).toEqual(original);
    expect(receipt.data.items).toHaveLength(40);
    expect(receipt.data.detailsCount).toBe(47);
  });

  test('a legacy explicit newBomId takes precedence over the referenced source BOM ID', () => {
    const receipt = committedClone();
    receipt.data.newBomId = 5125;
    receipt.data.bomId = 4649;
    expect(getWorkbenchTargets(receipt, 'clone_material_and_bom')).toEqual([
      expect.objectContaining({ id: 5125, productId: 17431, code: '105224369' }),
    ]);
  });

  test.each(['hasBom', 'bomExists', 'bomCloned'])(
    'a false %s flag cannot expose a claimed BOM as editable',
    (key) => {
      const receipt = committedClone();
      receipt.data[key] = false;
      expect(getWorkbenchTargets(receipt, 'clone_material_and_bom')).toEqual([]);
    }
  );

  test('single BOM query resolves its product when the real read receipt has no BOM ID', () => {
    expect(
      getWorkbenchTargets(
        bomReceipt({
          product: { id: 17431, code: '105224369', name: '脚踏开关' },
          totalItems: 47,
          items: items(40),
        }),
        'query_product_bom_material'
      )
    ).toEqual([
      expect.objectContaining({ kind: 'bom', id: 0, productId: 17431, code: '105224369' }),
    ]);
  });

  test('single legacy BOM uses its exact snake-case BOM and product identity', () => {
    expect(
      getWorkbenchTargets(
        bomReceipt({
          bom_id: 5125,
          product_id: 17431,
          product_code: '105224369',
          product_name: '脚踏开关',
          version: 'V1.1',
          items: items(47),
        }),
        'query_product_bom_material'
      )
    ).toEqual([
      expect.objectContaining({
        kind: 'bom',
        id: 5125,
        productId: 17431,
        code: '105224369',
        version: 'V1.1',
      }),
    ]);
  });

  test('multi-product BOM arrays retain each nested or legacy flat product group', () => {
    const receipt = bomReceipt([
      {
        product_code: '105224369',
        product_id: 17431,
        product_name: '产品甲',
        bom_id: 5125,
        version: 'V1.1',
        items: items(47),
      },
      {
        product: { id: 17432, code: '105224370', name: '产品乙' },
        bomId: 5126,
        version: 'V1.2',
        items: items(45),
      },
    ]);
    expect(getWorkbenchTargets(receipt, 'query_product_bom_material')).toEqual([
      expect.objectContaining({ id: 5125, productId: 17431, code: '105224369', version: 'V1.1' }),
      expect.objectContaining({ id: 5126, productId: 17432, code: '105224370', version: 'V1.2' }),
    ]);
  });

  test('flat product collections do not use material child IDs as BOM identities', () => {
    expect(
      getWorkbenchTargets(
        bomReceipt({
          products: [
            { bomId: 5125, productId: 17431, productCode: '105224369', version: 'V1.1' },
            { bomId: 5126, productId: 17432, productCode: '105224370', version: 'V1.2' },
          ],
          items: [{ id: 991, materialCode: 'PART-1' }],
        }),
        'query_product_bom_material'
      )
    ).toEqual([
      expect.objectContaining({ id: 5125, productId: 17431, code: '105224369' }),
      expect.objectContaining({ id: 5126, productId: 17432, code: '105224370' }),
    ]);
  });

  test.each(['camel', 'snake'])(
    'comparison retains both precise product targets for %s data',
    (style) => {
      const data =
        style === 'camel'
          ? {
              productA: { id: 17431, code: '105224369' },
              productB: { id: 17432, code: '105224370' },
            }
          : {
              product_a: { id: 17431, code: '105224369' },
              product_b: { id: 17432, code: '105224370' },
            };
      const receipt = {
        success: true,
        type: 'bom_comparison',
        data: { ...data, sameCount: 1, differences: [{ materialId: 991 }] },
      };
      expect(getWorkbenchTargets(receipt, 'compare_product_boms')).toEqual([
        expect.objectContaining({ kind: 'bom', id: 0, productId: 17431, code: '105224369' }),
        expect.objectContaining({ kind: 'bom', id: 0, productId: 17432, code: '105224370' }),
      ]);
    }
  );

  test('where-used reads the real directParents field and deduplicates repeated parent BOMs', () => {
    const receipt = {
      success: true,
      type: 'where_used',
      data: {
        material: { id: 991, code: 'CHILD-991' },
        directParents: [
          { product_id: 17431, product_code: '105224369', bom_id: 5125, version: 'V1.1' },
          { product_id: 17431, product_code: '105224369', bom_id: 5125, version: 'V1.1' },
          { product_id: 17432, product_code: '105224370', bom_id: 5126, version: 'V1.2' },
        ],
      },
    };
    expect(getWorkbenchTargets(receipt, 'query_material_where_used')).toEqual([
      expect.objectContaining({ id: 5125, productId: 17431, code: '105224369', version: 'V1.1' }),
      expect.objectContaining({ id: 5126, productId: 17432, code: '105224370', version: 'V1.2' }),
    ]);
  });

  test('mixed tool envelopes keep independent order and new BOM targets', () => {
    expect(
      getWorkbenchTargets([
        { tool: 'clone_material_and_bom', result: committedClone() },
        {
          tool: 'query_sales_orders',
          result: { success: true, data: [{ id: 403, orderNo: 'SO-403' }] },
        },
        {
          tool: 'query_inventory_stock',
          result: { success: true, data: [{ id: 991, materialCode: 'PART-1' }] },
        },
      ])
    ).toEqual([
      expect.objectContaining({ kind: 'bom', id: 5125, code: '105224369' }),
      expect.objectContaining({ kind: 'sales-order', id: 403, code: 'SO-403' }),
    ]);
  });

  test.each([
    { success: false },
    { executed: false },
    { type: 'mutation_preview', executed: false },
    { type: 'mutation_preview', executed: true },
    { type: 'operation_recovery', executed: true },
    { type: 'operation_recovery', executed: undefined },
    { executed: undefined },
    { candidates: [{ id: 16000, code: '105224014' }] },
    { isConsensus: true },
    { is_consensus: true },
  ])('rejects an uncommitted, ambiguous or recovery clone result (%j)', (override) => {
    expect(
      getWorkbenchTargets({ ...committedClone(), ...override }, 'clone_material_and_bom')
    ).toEqual([]);
  });

  test('BOM consensus/candidates inside the data cannot select a product for editing', () => {
    for (const extra of [
      { isConsensus: true },
      { is_consensus: true },
      { candidates: [{ code: 'OTHER' }] },
    ]) {
      expect(
        getWorkbenchTargets(
          bomReceipt({
            product: { id: 17431, code: '105224369' },
            items: items(47),
            ...extra,
          }),
          'query_product_bom_material'
        )
      ).toEqual([]);
    }
  });
});

describe('order and requisition targets never identify a material detail as its document', () => {
  test.each(orderKinds)(
    '$kind reads document arrays and paginated lists without nested child IDs',
    (definition) => {
      const rows = [
        {
          id: definition.id,
          orderNo: definition.code,
          items: [{ id: 991, orderId: definition.id, materialId: 1001 }],
        },
        {
          id: definition.id + 10,
          orderNo: `${definition.code}-B`,
          items: [{ id: 992, orderId: definition.id + 10, materialId: 1002 }],
        },
      ];
      for (const data of [rows, { list: rows }, { items: rows }]) {
        expect(getWorkbenchTargets(orderReceipt(definition, data), definition.tool)).toEqual([
          expect.objectContaining({
            kind: definition.kind,
            id: definition.id,
            code: definition.code,
          }),
          expect.objectContaining({
            kind: definition.kind,
            id: definition.id + 10,
            code: `${definition.code}-B`,
          }),
        ]);
      }
    }
  );

  test.each(orderKinds)(
    '$kind preserves a parent orderNumber alias instead of overwriting it from child items',
    (definition) => {
      expect(
        getWorkbenchTargets(
          orderReceipt(definition, {
            id: definition.id,
            orderNumber: definition.code,
            items: [
              {
                id: 991,
                orderId: definition.id,
                materialId: 1001,
                materialCode: 'PART-1',
                quantity: 2,
              },
            ],
          }),
          definition.tool
        )
      ).toEqual([
        expect.objectContaining({
          kind: definition.kind,
          id: definition.id,
          code: definition.code,
        }),
      ]);
    }
  );

  test.each(orderKinds)(
    '$kind uses an explicit child orderId instead of its own material line ID',
    (definition) => {
      expect(
        getWorkbenchTargets(
          orderReceipt(definition, [
            {
              id: 991,
              orderId: definition.id,
              orderNo: definition.code,
              materialId: 1001,
              materialCode: 'PART-1',
              quantity: 2,
            },
          ]),
          definition.tool
        )
      ).toEqual([
        expect.objectContaining({
          kind: definition.kind,
          id: definition.id,
          code: definition.code,
        }),
      ]);
    }
  );

  test.each(orderKinds)(
    '$kind refuses a material line carrying only a copied document number and child ID',
    (definition) => {
      expect(
        getWorkbenchTargets(
          orderReceipt(definition, [
            {
              id: 991,
              orderNo: definition.code,
              materialId: 1001,
              materialCode: 'PART-1',
              quantity: 2,
            },
          ]),
          definition.tool
        )
      ).toEqual([]);
    }
  );

  test('purchase requisition master rows preserve both number aliases and exclude nested materials', () => {
    expect(
      getWorkbenchTargets(
        {
          success: true,
          type: 'purchase_requisitions',
          data: [
            { id: 401, requisitionNumber: 'PR-401', materials: [{ id: 991, requisitionId: 401 }] },
            {
              requisitionId: 402,
              requisitionNo: 'PR-402',
              items: [{ id: 992, requisitionId: 402 }],
            },
          ],
        },
        'query_purchase_requisitions'
      )
    ).toEqual([
      expect.objectContaining({ kind: 'purchase-requisition', id: 401, code: 'PR-401' }),
      expect.objectContaining({ kind: 'purchase-requisition', id: 402, code: 'PR-402' }),
    ]);
  });

  test('committed requisition creation targets its parent and never scans its material item IDs', () => {
    expect(
      getWorkbenchTargets(
        {
          success: true,
          executed: true,
          type: 'purchase_requisition_created',
          data: {
            requisitionId: 401,
            requisitionNumber: 'PR-401',
            status: 'draft',
            items: [{ id: 991, requisitionId: 401, materialCode: 'PART-1', quantity: 2 }],
          },
        },
        'create_purchase_requisition'
      )
    ).toEqual([expect.objectContaining({ kind: 'purchase-requisition', id: 401, code: 'PR-401' })]);
  });

  test('requisition material rows require their explicit parent ID, not just a copied number', () => {
    const line = {
      id: 991,
      requisitionNumber: 'PR-401',
      materialId: 1001,
      materialCode: 'PART-1',
      quantity: 2,
    };
    expect(
      getWorkbenchTargets({ success: true, data: [line] }, 'query_purchase_requisitions')
    ).toEqual([]);
    expect(
      getWorkbenchTargets(
        { success: true, data: [{ ...line, requisitionId: 401 }] },
        'query_purchase_requisitions'
      )
    ).toEqual([expect.objectContaining({ id: 401, code: 'PR-401' })]);
  });

  test('an empty document number does not authorize the material row ID', () => {
    expect(
      getWorkbenchTargets(
        { success: true, data: [{ id: 991, requisitionNumber: ' ' }] },
        'query_purchase_requisitions'
      )
    ).toEqual([]);
  });

  test('a deleted purchase requisition receipt never becomes an editable target', () => {
    expect(
      getWorkbenchTargets(
        {
          success: true,
          executed: true,
          type: 'purchase_requisition_deleted',
          data: { requisitionId: 401, requisitionNumber: 'PR-401', status: 'deleted' },
        },
        'delete_purchase_requisition'
      )
    ).toEqual([]);
  });
});

describe('workbench route selection is exact', () => {
  const targets = [
    workbenchTarget({ kind: 'bom', id: 5125, productId: 17431, code: '105224369' }),
    workbenchTarget({ kind: 'bom', id: 4649, productId: 16000, code: '105224014' }),
    workbenchTarget({ kind: 'sales-order', id: 403, code: 'SO-403' }),
    workbenchTarget({ kind: 'purchase-order', id: 402, code: 'PO-402' }),
    workbenchTarget({ kind: 'purchase-requisition', id: 401, code: 'PR-401' }),
  ];
  test('an explicit BOM ID selects the new BOM even if the keyword names its source', () => {
    expect(
      findWorkbenchRouteTarget(
        { path: '/basedata/boms', query: { bomId: '5125', keyword: '105224014' } },
        targets
      )
    ).toBe(targets[0]);
  });
  test('only an explicit BOM route ID can create a direct target; productId alone cannot', () => {
    expect(
      findWorkbenchRouteTarget({ path: '/basedata/boms', query: { bomId: 17431 } }, targets)
    ).toMatchObject({ kind: 'bom', id: 17431 });
    expect(
      findWorkbenchRouteTarget({ path: '/basedata/boms', query: { productId: 17431 } }, targets)
    ).toBeNull();
  });
  test.each([
    { path: '/sales/orders', query: { orderId: '403' }, index: 2 },
    { path: '/purchase/orders', query: { orderId: '402' }, index: 3 },
    { path: '/purchase/requisitions', query: { requisitionId: '401' }, index: 4 },
  ])('uses the right parent ID key for $path', ({ path, query, index }) => {
    expect(findWorkbenchRouteTarget({ path, query }, targets)).toBe(targets[index]);
  });
  test('exact code lookup normalizes width and case but never guesses from a prefix', () => {
    expect(
      findWorkbenchRouteTarget(
        { path: '/sales/orders', query: { orderNo: ' ｓｏ－４０３ ' } },
        targets
      )
    ).toBe(targets[2]);
    expect(
      findWorkbenchRouteTarget(
        { path: '/basedata/boms', query: { keyword: '１０５２２４３６９' } },
        targets
      )
    ).toBe(targets[0]);
    expect(
      findWorkbenchRouteTarget({ path: '/sales/orders', query: { orderNo: 'SO-40' } }, targets)
    ).toBeNull();
    expect(
      findWorkbenchRouteTarget({ path: '/basedata/boms', query: { keyword: '105224' } }, targets)
    ).toBeNull();
  });
  test('missing, malformed and unsupported route identities never select the first unrelated document', () => {
    for (const route of [
      '/basedata/boms',
      { path: '/sales/orders', query: { orderId: '1e2' } },
      { path: '/purchase/requisitions', query: { orderId: 401 } },
      { path: '/sales/orders', query: { keyword: 'PO-402' } },
      { path: '/inventory/stock', query: { orderId: 403 } },
    ])
      expect(findWorkbenchRouteTarget(route, targets)).toBeNull();
  });
});

describe('live BOM results preserve full quantities and the actual business approval rule', () => {
  test.each([
    [{ approvedBy: 7, approved: 0, status: 1 }, true],
    [{ approved_by: 7, approved: 0, status: 2 }, true],
    [{ approvedBy: 0 }, true],
    [{ approvedBy: null, approved: 1 }, true],
    [{ approved_by: null, approved: true }, true],
    [{ approved: 1 }, true],
    [{ approved: '1' }, true],
    [{ approved: true }, true],
    [{ status: 1 }, false],
    [{ approved: 0, status: 'approved' }, false],
  ])('approval follows the original form actor-or-flag rule (%j)', (record, expected) => {
    expect(bomIsApproved(record)).toBe(expected);
  });

  test('the refreshed BOM returns all 47 rows, inherited zero and exact quantity/base values without changing its source', () => {
    const record = fullBomRecord();
    const original = structuredClone(record);
    const target = getWorkbenchTargets(committedClone(), 'clone_material_and_bom')[0];
    const live = liveWorkbenchBomResult(record, target);
    expect(live).toMatchObject({
      success: true,
      type: 'bom',
      data: {
        bomId: 5125,
        version: 'V1.1',
        status: 'draft',
        approvalStatus: 'unapproved',
        product: { id: 17431, code: '105224369', specs: 'HRF-HD62YB2-4M YYW' },
        totalItems: 47,
      },
    });
    expect(live.data.items).toHaveLength(47);
    expect(live.data.items[3].unitQty).toBe(0);
    expect(live.data.items[46]).toMatchObject({
      materialCode: 'PART-47',
      quantity: '0.2400',
      baseQuantity: '0.0250',
    });
    expect(live.data.items[46].unitQty).toBeCloseTo(9.6, 8);
    expect(live.data.items[1]).toMatchObject({ parentId: 101, level: 2 });
    expect(live.data.items[2]).toMatchObject({ parentId: 102, level: 3 });
    expect(live.data.items[0]).toMatchObject({ hasSubBom: 1, refBomId: 5001 });
    expect(live.data.items[40]).toMatchObject({ hasSubBom: 1, refBomId: 5002 });
    expect(record).toEqual(original);
  });

  test('the refreshed new version uses its server ID/version and unapproved actor instead of the old target', () => {
    const target = workbenchTarget({
      kind: 'bom',
      id: 5125,
      productId: 17431,
      code: '105224369',
      version: 'V1.1',
    });
    const live = liveWorkbenchBomResult(
      fullBomRecord({ id: 6125, version: 'V1.2', approvedBy: null, approved: 0 }),
      target
    );
    expect(live.data).toMatchObject({
      bomId: 6125,
      version: 'V1.2',
      status: 'draft',
      approvalStatus: 'unapproved',
      totalItems: 47,
    });
  });

  test('snake-case BOM rows preserve material, unit, parent and decimal fields', () => {
    const record = fullBomRecord({
      details: [
        {
          id: 147,
          material_id: 1047,
          material_code: '3006001083',
          material_name: '黑色内部线',
          material_specs: '短线',
          unit_name: '米',
          quantity: '0.2400',
          base_quantity: '1.0000',
          parent_id: 101,
          level: 2,
          has_sub_bom: 1,
          ref_bom_id: 5001,
        },
      ],
    });
    expect(
      liveWorkbenchBomResult(record, { productId: 17431, code: '105224369' }).data.items
    ).toEqual([
      expect.objectContaining({
        materialId: 1047,
        materialCode: '3006001083',
        materialName: '黑色内部线',
        specs: '短线',
        unit: '米',
        unitQty: 0.24,
        parentId: 101,
        refBomId: 5001,
      }),
    ]);
  });
});
