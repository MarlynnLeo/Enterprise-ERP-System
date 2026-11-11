const {
  outboundReconciliationValue,
  postedBatchValuation,
} = require('../../src/utils/inventoryReconciliationValuation');

test('posted batch value includes adjustments once and preserves the movement direction', () => {
  expect(
    postedBatchValuation(
      [
        { id: 1, quantity: 10, total_value: 100 },
        { id: 2, quantity: -5, total_value: -75 },
      ],
      [{ ledger_id: 2, value_delta: 50 }]
    )
  ).toEqual({ quantity: 5, totalValue: 75 });
});

test('an adjustment belonging to a different batch is rejected', () => {
  expect(() =>
    postedBatchValuation(
      [{ id: 1, quantity: 10, total_value: 100 }],
      [{ ledger_id: 2, value_delta: 50 }]
    )
  ).toThrow();
});

test('quantity reconciliation keeps the already posted cost instead of a later source price', () => {
  expect(
    outboundReconciliationValue({ quantity: 9420, totalValue: 94.2, changeQuantity: -2660 })
  ).toMatchObject({
    unitCost: 0.01,
    totalValue: 26.6,
    remainingQuantity: 6760,
    remainingValue: 67.6,
  });
});

test('consuming the whole batch carries its exact posted cents', () => {
  expect(
    outboundReconciliationValue({ quantity: 181600, totalValue: 18869.3, changeQuantity: -181600 })
  ).toMatchObject({ totalValue: 18869.3, remainingQuantity: 0, remainingValue: 0 });
});

test('partial removal uses decimal proportional value and half-up currency rounding', () => {
  expect(
    outboundReconciliationValue({ quantity: 3, totalValue: 0.05, changeQuantity: -1 })
  ).toMatchObject({ totalValue: 0.02, remainingQuantity: 2, remainingValue: 0.03 });
});

test.each([
  { quantity: 10, totalValue: -20, changeQuantity: -5 },
  { quantity: 10, totalValue: 0, changeQuantity: -5 },
  { quantity: 10, totalValue: 20, changeQuantity: -11 },
  { quantity: 0, totalValue: 20, changeQuantity: -1 },
  { quantity: 10, totalValue: 20, changeQuantity: 1 },
  { quantity: 10, totalValue: null, changeQuantity: -1 },
])('unsafe or unpriced reconciliation is rejected: %j', (input) => {
  expect(() => outboundReconciliationValue(input)).toThrow();
});
