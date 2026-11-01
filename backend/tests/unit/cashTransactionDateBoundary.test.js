jest.mock('../../src/utils/dateUtils', () => ({ currentDateString: () => '2026-10-25' }));

const { validationResult } = require('express-validator');
const {
  createCashTransactionValidation,
  updateCashTransactionValidation,
} = require('../../src/middleware/validation/cashTransactionValidation');

async function validate(transactionDate, rules = createCashTransactionValidation) {
  const req = {
    params: { id: '7' },
    body: { type: 'income', transactionDate, amount: 10, category: 'other_income', description: '日期核对' },
  };
  for (const rule of rules) await rule.run(req);
  return validationResult(req).array();
}

test.each([[createCashTransactionValidation], [updateCashTransactionValidation]])(
  'local business date remains valid before UTC midnight for create and update',
  async (rules) => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-24T18:00:00.000Z'));
    try {
      expect(await validate('2026-10-25', rules)).toEqual([]);
      expect(await validate('2026-10-24', rules)).toEqual([]);
      expect(await validate('2026-10-26', rules)).toEqual([
        expect.objectContaining({ path: 'transactionDate', msg: '交易日期不能是未来日期' }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  }
);

test.each(['2026-02-30', '2026-10-25T00:00:00Z', '2026-13-01', '', null])(
  'invalid business calendar date %p cannot be accepted',
  async (value) => {
    expect(await validate(value)).toEqual([
      expect.objectContaining({ path: 'transactionDate' }),
    ]);
  }
);
