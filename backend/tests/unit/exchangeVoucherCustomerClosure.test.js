jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/models/ar', () => ({}));
jest.mock('../../src/models/ap', () => ({}));
jest.mock('../../src/models/tax', () => ({}));
jest.mock('../../src/services/InventoryPostingService', () => ({}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ tryAutoLink: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const Service = require('../../src/services/external/FinanceIntegrationService');
const { normalizeEntryItems, assertEntryAuxiliaries } = require('../../src/utils/finance/entryDataIntegrity');

afterEach(() => jest.restoreAllMocks());

test.each([
  { name: 'supplement', returned: 35.12, added: 50, returnTax: 4.57, newTax: 3, gross: 13.31 },
  { name: 'refund', returned: 35, added: 20, returnTax: 4.55, newTax: 1.2, gross: -18.35 },
  { name: 'equal gross with VAT reclassification', returned: 100, added: 113, returnTax: 13, newTax: 0, gross: 0 },
])('$name carries the stored customer through the actual GL auxiliary guard', async (scenario) => {
  const exchange = { id: 7, exchange_no: 'EX-7', customer_id: 19, created_by: 5,
    status: 'completed', exchange_date: '2026-10-25', difference_amount: scenario.gross };
  const query = jest.fn(async (sql, params) => {
    if (sql.includes('FROM sales_exchanges')) return [[exchange]];
    if (sql.includes('FROM sales_exchange_items')) return [[
      { item_type: 'return', subtotal: scenario.returned, tax_amount: scenario.returnTax },
      { item_type: 'new', subtotal: scenario.added, tax_amount: scenario.newTax },
    ]];
    if (sql.includes('FROM customers')) return [[{ id: 19 }]];
    if (sql.includes('SELECT entry_number')) return [[{ entry_number: 'GL-71' }]];
    throw new Error(`Unexpected query: ${sql} ${params}`);
  });
  const connection = { query, execute: query, beginTransaction: jest.fn(),
    commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
  db.pool.getConnection.mockResolvedValue(connection);
  jest.spyOn(Service, 'requireApprovedInventoryPosting').mockResolvedValue();
  jest.spyOn(Service, 'findExistingActiveGlEntry').mockResolvedValue(null);
  jest.spyOn(Service, 'getCurrentPeriod').mockResolvedValue({ id: 13 });
  jest.spyOn(Service, 'resolveAccountIds').mockResolvedValue({ ACCOUNTS_RECEIVABLE: 1122,
    SALES_REVENUE: 6001, VAT_OUTPUT_TAX: 2221 });
  finance.createEntry.mockImplementation(async (_header, items, conn) => {
    const normalized = normalizeEntryItems(items);
    await assertEntryAuxiliaries(conn, normalized, [{ id: 1122, has_customer: 1 },
      { id: 6001, has_customer: 1 }, { id: 2221, has_customer: 1 }]);
    expect(normalized.every(line => line.customer_id === 19)).toBe(true);
    expect(normalized.filter(line => line.account_id === 1122).reduce((sum, line) =>
      sum + line.debit_amount - line.credit_amount, 0)).toBe(scenario.gross);
    return 71;
  });
  await expect(Service.generateExchangeDifferenceEntry({ id: 7, customer_id: 999 }))
    .resolves.toMatchObject({ entryId: 71, differenceAmount: scenario.gross });
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
});
