/* global afterEach, beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ tryAutoLink: jest.fn() }));
jest.mock('../../src/config/accountingConfig', () => ({ accountingConfig: {} }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() } }));

const Tax = require('../../src/services/business/TaxAccountingService');
const finance = require('../../src/models/finance');
const { normalizeEntryItems, assertEntryAuxiliaries } = require('../../src/utils/finance/entryDataIntegrity');

describe('tax voucher auxiliary source data', () => {
  let connection;
  beforeEach(() => {
    jest.clearAllMocks();
    connection = { execute: jest.fn().mockResolvedValue([{ affectedRows: 1 }]), query: jest.fn(async (_sql, ids) => [ids.map(id => ({ id }))]) };
    jest.spyOn(Tax, 'resolveTaxAccountId').mockImplementation(async (_conn, keys) => ({ VAT_INPUT_TAX: 2221, VAT_OUTPUT_TAX: 2222, ACCOUNTS_PAYABLE: 2202, ACCOUNTS_RECEIVABLE: 1122, SALES_REVENUE: 5001, RAW_MATERIALS: 1403 }[keys[0]]));
    jest.spyOn(Tax, 'reuseLinkedTaxVoucher').mockResolvedValue(null);
    jest.spyOn(Tax, 'getCurrentPeriodId').mockResolvedValue(1);
    jest.spyOn(Tax, 'generateEntryNumber').mockResolvedValue('VAT-11');
    jest.spyOn(Tax, 'getInputTaxLinkedVoucherMode').mockResolvedValue(null);
    jest.spyOn(Tax, 'getOutputTaxLinkedVoucherMode').mockResolvedValue(null);
    finance.createEntry.mockImplementation(async (_entry, lines, conn) => {
      await assertEntryAuxiliaries(conn, normalizeEntryItems(lines), [{ id: 2202, has_supplier: 1 }, { id: 1122, has_customer: 1 }]);
      return 77;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  test.each([
    ['generateInputTaxEntry', 'supplier_id', 44],
    ['generateOutputTaxEntry', 'customer_id', 33],
  ])('%s retains invoice party and invoice number on every generated line', async (method, field, party) => {
    const invoice = { id: 11, invoice_date: '2026-10-23', invoice_number: 'TAX-11', amount_excluding_tax: 100, tax_amount: 13, total_amount: 113, [field]: party };
    await expect(Tax[method](invoice, 2, connection)).resolves.toMatchObject({ entryId: 77 });
    const [, lines] = finance.createEntry.mock.calls[0];
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(line).toMatchObject({ [field]: party, invoice_number: 'TAX-11' });
    expect(lines.reduce((sum, line) => sum + line.debit_amount, 0)).toBe(113);
    expect(lines.reduce((sum, line) => sum + line.credit_amount, 0)).toBe(113);
  });

  test.each(['generateInputTaxEntry', 'generateOutputTaxEntry'])('%s cannot invent the missing invoice party', async method => {
    const invoice = { id: 11, invoice_date: '2026-10-23', invoice_number: 'TAX-11', amount_excluding_tax: 100, tax_amount: 13, total_amount: 113 };
    await expect(Tax[method](invoice, 2, connection)).rejects.toThrow(/供应商|客户/);
    expect(connection.execute).not.toHaveBeenCalled();
  });
});
