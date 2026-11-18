const {
  desensitizeData,
  desensitizeDataForUser,
  isSensitiveFieldName,
  classifySensitiveField,
  resolvePriceViewCapabilities,
} = require('../../src/utils/desensitizer');

describe('desensitizer field-level price', () => {
  test('classify material price and metal scheme fields', () => {
    expect(classifySensitiveField('price')).toBe('sales');
    expect(classifySensitiveField('salePrice')).toBe('sales');
    expect(classifySensitiveField('costPrice')).toBe('purchase');
    expect(classifySensitiveField('purchase_price')).toBe('purchase');
    expect(classifySensitiveField('processing_fee')).toBe('purchase');
    expect(classifySensitiveField('processingFee')).toBe('purchase');
    expect(classifySensitiveField('prices')).toBe('general');
    expect(isSensitiveFieldName('prices')).toBe(true);
    expect(isSensitiveFieldName('processing_fee')).toBe(true);
    expect(isSensitiveFieldName('processingFee')).toBe(true);
    expect(classifySensitiveField('taxRate')).toBe('general');
    expect(classifySensitiveField('name')).toBe(null);
  });

  test('采购与销售价格查看权限严格隔离，财务拥有双侧权限', () => {
    const purchaseCaps = resolvePriceViewCapabilities([
      'purchase:price:view',
      'basedata:materials:view',
    ]);
    expect(purchaseCaps.purchase).toBe(true);
    expect(purchaseCaps.sales).toBe(false);
    expect(purchaseCaps.general).toBe(true);

    const salesCaps = resolvePriceViewCapabilities(['sales:price:view', 'basedata:materials:view']);
    expect(salesCaps.sales).toBe(true);
    expect(salesCaps.purchase).toBe(false);
    expect(salesCaps.general).toBe(true);

    const financeCaps = resolvePriceViewCapabilities(['finance:price:view']);
    expect(financeCaps.sales).toBe(true);
    expect(financeCaps.purchase).toBe(true);
    expect(financeCaps.general).toBe(true);
  });

  test('warehouse: no price caps', () => {
    const caps = resolvePriceViewCapabilities([
      'basedata:materials:view',
      'inventory:outbound:view',
    ]);
    expect(caps.sales).toBe(false);
    expect(caps.purchase).toBe(false);
    expect(caps.general).toBe(false);
  });

  test('desensitize material for purchaser: sees costPrice, masks sales price', () => {
    const row = { id: 1, code: 'M1', name: '物料', price: 30, costPrice: 17.5, taxRate: 0.13 };
    const caps = resolvePriceViewCapabilities(['purchase:price:view']);
    desensitizeData(row, caps);
    expect(row.costPrice).toBe(17.5);
    expect(row.price).toBe('***');
    expect(row.taxRate).toBe(0.13);
    expect(row.name).toBe('物料');
  });

  test('desensitize material for salesperson: sees sales price, masks costPrice and processingFee', () => {
    const row = {
      id: 1,
      code: 'M1',
      name: '物料',
      price: 30,
      costPrice: 17.5,
      processingFee: 1.2,
      taxRate: 0.13,
    };
    const caps = resolvePriceViewCapabilities(['sales:price:view']);
    desensitizeData(row, caps);
    expect(row.price).toBe(30);
    expect(row.costPrice).toBe('***');
    expect(row.processingFee).toBe('***');
    expect(row.taxRate).toBe(0.13);
  });

  test('salesperson views sales order without seeing embedded purchase cost; purchaser views purchase order without seeing sales price', async () => {
    const salesOrder = {
      orderNo: 'SO-1',
      totalAmount: 300,
      items: [{ materialId: 1, unitPrice: 30, amount: 300, costPrice: 17.5 }],
    };
    await desensitizeDataForUser(salesOrder, { id: 1 }, 'sales_view', ['sales:price:view']);
    expect(salesOrder.totalAmount).toBe(300);
    expect(salesOrder.items[0].unitPrice).toBe(30);
    expect(salesOrder.items[0].costPrice).toBe('***');

    const purchaseOrder = {
      orderNo: 'PO-1',
      supplierId: 9,
      totalAmount: 175,
      items: [
        { materialId: 1, price: 17.5, unitPrice: 17.5, salePrice: 30, warehousedQuantity: 0 },
      ],
    };
    await desensitizeDataForUser(purchaseOrder, { id: 2 }, 'purchase_view', [
      'purchase:price:view',
    ]);
    expect(purchaseOrder.totalAmount).toBe(175);
    expect(purchaseOrder.items[0].price).toBe(17.5);
    expect(purchaseOrder.items[0].unitPrice).toBe(17.5);
    expect(purchaseOrder.items[0].salePrice).toBe('***');
  });

  test('desensitize metal scheme prices and processing_fee for warehouse', () => {
    const row = {
      id: 1,
      material_code: 'M1',
      processing_fee: 1.2,
      prices: { '22000-23000': 18.5 },
    };
    desensitizeData(row, false);
    expect(row.processing_fee).toBe('***');
    expect(row.prices).toBe('***');
  });

  test('desensitize material for warehouse', () => {
    const row = { id: 1, code: 'M1', name: '物料', price: 30, costPrice: 17.5, taxRate: 0.13 };
    desensitizeData(row, false);
    expect(row.price).toBe('***');
    expect(row.costPrice).toBe('***');
    expect(row.taxRate).toBe('***');
    expect(row.name).toBe('物料');
  });

  test('warehouse cannot see supplier total spent in purchase statistics', () => {
    const row = { supplierName: '供应商', totalSpent: 12345.67 };
    desensitizeData(row, false);
    expect(row.totalSpent).toBe('***');
  });

  test('boolean true keeps all (backward compatible)', () => {
    const row = { price: 1, costPrice: 2 };
    desensitizeData(row, true);
    expect(row.price).toBe(1);
    expect(row.costPrice).toBe(2);
  });

  test('admin wildcard sees all', () => {
    const row = { price: 30, costPrice: 17.5 };
    const caps = resolvePriceViewCapabilities(['*']);
    desensitizeData(row, caps);
    expect(row.price).toBe(30);
    expect(row.costPrice).toBe(17.5);
  });
});
