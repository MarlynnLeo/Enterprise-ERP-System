const PurchaseOrderQuantityService = require('../../src/services/business/PurchaseOrderQuantityService');

const connectionFor = ({ orders, inspections = [], receipts = [], returns = [] }) => ({
  query: jest.fn(async (sql, params = []) => {
    if (/SELECT\b[\s\S]*\bFROM purchase_order_items\b/.test(sql) && !sql.includes('JOIN')) return [orders];
    if (sql.includes('FROM quality_inspections WHERE')) return [inspections];
    if (sql.includes('FROM purchase_receipt_items ri JOIN purchase_receipts'))
      return [receipts.filter(receipt => receipt.status !== 'cancelled' && (!params[1] || Number(receipt.id) !== Number(params[1])))];
    if (sql.includes('FROM purchase_return_items rti')) return [returns];
    throw new Error(`Unexpected query: ${sql}`);
  }),
});

describe('purchase quantity sources', () => {
  test('counts a delivery once and keeps repeated material lines separate', async () => {
    const result = await PurchaseOrderQuantityService.read(connectionFor({
      orders: [{ id: 1, material_id: 10, quantity: 4 }, { id: 2, material_id: 10, quantity: 6 }],
      inspections: [
        { id: 7, material_id: 10, purchase_order_item_id: 1, status: 'passed', quantity: 4, qualified_quantity: 4, unqualified_quantity: 0 },
        { id: 8, material_id: 10, purchase_order_item_id: 2, status: 'pending', quantity: 5, qualified_quantity: 0 },
      ],
      receipts: [{ order_item_id: 1, material_id: 10, inspection_id: 7, status: 'completed', qualified_quantity: 4 }],
      returns: [{ order_item_id: 1, material_id: 10, return_quantity: 1 }],
    }), 20);
    expect(result.lines.get(1)).toMatchObject({ received: 3, reserved: 3, inspected: 4, qualified: 4, returned: 1 });
    expect(result.lines.get(2)).toMatchObject({ received: 5, reserved: 5, inspected: 0, qualified: 0 });
  });

  test('failed inspection releases quantity and drafts do not double-reserve a later arrival', async () => {
    const result = await PurchaseOrderQuantityService.read(connectionFor({
      orders: [{ id: 1, material_id: 10, quantity: 5 }],
      inspections: [{ id: 7, material_id: 10, purchase_order_item_id: 1, status: 'failed', quantity: 3, qualified_quantity: 0, unqualified_quantity: 3 }],
      receipts: [
        { order_item_id: 1, material_id: 10, inspection_id: 7, status: 'draft', received_quantity: 3, qualified_quantity: 0 },
        { order_item_id: 1, material_id: 10, status: 'inspected', qualified_quantity: 2 },
      ],
    }), 20);
    expect(result.lines.get(1)).toMatchObject({ received: 2, reserved: 2, inspected: 3, qualified: 0, unqualified: 3 });
  });

  test('an independent pending draft reserves actual received quantity without advancing order receipt totals', async () => {
    const result = await PurchaseOrderQuantityService.read(connectionFor({
      orders: [{ id: 1, material_id: 10, quantity: 5 }],
      receipts: [{ id: 11, order_item_id: 1, material_id: 10, status: 'draft', received_quantity: 4, qualified_quantity: 0 }],
    }), 20);
    expect(result.lines.get(1)).toMatchObject({ received: 0, reserved: 4, inspected: 0, qualified: 0 });
  });

  test('a draft bound to a pending inspection reserves the delivery once', async () => {
    const result = await PurchaseOrderQuantityService.read(connectionFor({
      orders: [{ id: 1, material_id: 10, quantity: 5 }],
      inspections: [{ id: 7, material_id: 10, purchase_order_item_id: 1, status: 'pending', quantity: 4, qualified_quantity: 0 }],
      receipts: [{ id: 11, inspection_id: 7, order_item_id: 1, material_id: 10, status: 'draft', received_quantity: 4, qualified_quantity: 0 }],
    }), 20);
    expect(result.lines.get(1)).toMatchObject({ received: 4, reserved: 4, qualified: 0 });
  });

  test('editing excludes its own draft while retaining other active draft reservations', async () => {
    const connection = connectionFor({
      orders: [{ id: 1, material_id: 10, quantity: 5 }],
      receipts: [
        { id: 11, order_item_id: 1, material_id: 10, status: 'draft', received_quantity: 4, qualified_quantity: 0 },
        { id: 12, order_item_id: 1, material_id: 10, status: 'draft', received_quantity: 1, qualified_quantity: 0 },
      ],
    });
    const result = await PurchaseOrderQuantityService.read(connection, 20, { receiptId: 11 });
    expect(result.lines.get(1)).toMatchObject({ received: 0, reserved: 1 });
    const [sql, params] = connection.query.mock.calls.find(([query]) => query.includes('FROM purchase_receipt_items ri JOIN purchase_receipts'));
    expect(sql).toContain('r.id <> ?');
    expect(params).toEqual([20, 11, 11]);
  });

  test('cancelling an independent draft releases its reservation without inventing received quantity', async () => {
    const result = await PurchaseOrderQuantityService.read(connectionFor({
      orders: [{ id: 1, material_id: 10, quantity: 5 }],
      receipts: [{ id: 11, order_item_id: 1, material_id: 10, status: 'cancelled', received_quantity: 4, qualified_quantity: 0 }],
    }), 20);
    expect(result.lines.get(1)).toMatchObject({ received: 0, reserved: 0 });
  });

  test('ambiguous legacy inspections cannot silently update all matching order lines', async () => {
    await expect(PurchaseOrderQuantityService.read(connectionFor({
      orders: [{ id: 1, material_id: 10 }, { id: 2, material_id: 10 }],
      inspections: [{ id: 7, material_id: 10, status: 'pending', quantity: 2 }],
    }), 20)).rejects.toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' });
  });
});
