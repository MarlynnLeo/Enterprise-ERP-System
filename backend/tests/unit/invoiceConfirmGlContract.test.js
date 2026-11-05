/* global jest, beforeEach, describe, test, expect */
// Execute the real model methods: transaction guarantees cannot be established
// by searching a fixed number of source characters.
jest.mock('../../src/config/db', () => ({
  getConnection: jest.fn(),
  pool: { getConnection: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));
jest.mock('../../src/services/finance/VoucherReversalService', () => ({}));
jest.mock('../../src/services/finance/SettlementCashService', () => ({}));
jest.mock('../../src/utils/userUtils', () => ({ resolveActorUserId: jest.fn(async () => 8) }));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: { loadFromDatabase: jest.fn(), getAccountCode: (key) => key },
}));
jest.mock('../../src/config/financeConfig', () => ({
  financeConfig: { loadFromDatabase: jest.fn(), get: (_key, fallback) => fallback },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const links = require('../../src/services/business/DocumentLinkService');
const models = { ar: require('../../src/models/ar'), ap: require('../../src/models/ap') };
let connection, invoice, events;

beforeEach(() => {
  jest.clearAllMocks();
  events = [];
  invoice = {
    id: 6,
    invoice_number: 'INV-6',
    invoice_date: '2026-10-23',
    due_date: '2026-10-31',
    status: '草稿',
    customer_id: 12,
    supplier_id: 15,
    created_by: 7,
    total_amount: 100,
    amount_excluding_tax: 100,
    tax_amount: 0,
    tax_rate: 0,
    paid_amount: 0,
    balance_amount: 100,
    currency_code: 'CNY',
    exchange_rate: 1,
    items: [{ product_id: 3, material_id: 3, quantity: 1, unit_price: 100 }],
    gl_entry: {
      receivable_account_id: 1,
      income_account_id: 2,
      output_tax_account_id: 3,
      purchase_cost_account_id: 4,
      payable_account_id: 5,
      input_tax_account_id: 6,
    },
  };
  const execute = jest.fn(async (sql, values = []) => {
    if (/FROM (ar|ap)_invoices/.test(sql)) return [[{ ...invoice }]];
    if (sql.includes('FROM gl_periods')) return [[{ id: 2 }]];
    if (sql.includes('SELECT entry_number')) return [[{ entry_number: 'GL-77' }]];
    if (sql.includes('FROM gl_entries')) return [[]];
    if (/INSERT INTO (ar|ap)_invoices/.test(sql)) {
      events.push('insert-invoice');
      return [{ insertId: 6 }];
    }
    if (/INSERT INTO (ar|ap)_invoice_items/.test(sql)) return [{ affectedRows: 1 }];
    if (/UPDATE (ar|ap)_invoices/.test(sql)) {
      events.push('update-status');
      invoice.status = values[0];
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected confirmation query: ${sql}`);
  });
  connection = {
    execute,
    query: execute,
    release: jest.fn(),
    beginTransaction: jest.fn(async () => {
      events.push('begin');
    }),
    commit: jest.fn(async () => {
      events.push('commit');
    }),
    rollback: jest.fn(async () => {
      events.push('rollback');
    }),
  };
  db.getConnection.mockResolvedValue(connection);
  db.pool.getConnection.mockResolvedValue(connection);
  finance.createEntry.mockImplementation(async () => {
    events.push('create-gl');
    return 77;
  });
  links.createLink.mockImplementation(async () => {
    events.push('link-gl');
  });
});

describe.each(['ar', 'ap'])('%s confirmation shares a real transaction boundary', (kind) => {
  test('confirmation writes the posted voucher and source link before updating status and committing', async () => {
    await expect(models[kind].updateInvoiceStatus(6, '已确认', { updated_by: 8 })).resolves.toBe(
      true
    );
    expect(events).toEqual(['begin', 'create-gl', 'link-gl', 'update-status', 'commit']);
    expect(finance.createEntry).toHaveBeenCalledWith(
      expect.objectContaining({ document_number: 'INV-6', is_posted: 1, status: 'posted' }),
      expect.any(Array),
      connection,
      { allowFxRoundingAdjustment: true }
    );
    expect(links.createLink.mock.calls[0][0].source_type).toBe(`${kind}_invoice`);
    expect(links.createLink.mock.calls[0].at(-1)).toBe(connection);
    expect(connection.rollback).not.toHaveBeenCalled();
  });

  test.each(['voucher', 'link'])(
    '%s failure rolls back before the invoice status changes',
    async (failure) => {
      if (failure === 'voucher')
        finance.createEntry.mockRejectedValueOnce(new Error('voucher failure'));
      else links.createLink.mockRejectedValueOnce(new Error('link failure'));
      await expect(
        models[kind].updateInvoiceStatus(6, '已确认', { updated_by: 8 })
      ).rejects.toThrow(`${failure} failure`);
      expect(invoice.status).toBe('草稿');
      expect(events).not.toContain('update-status');
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.release).toHaveBeenCalledTimes(1);
    }
  );

  test('create-as-confirmed posts and links in the same transaction', async () => {
    await models[kind].createInvoice({ ...invoice, status: '已确认' });
    expect(events).toEqual(['begin', 'insert-invoice', 'create-gl', 'link-gl', 'commit']);
    expect(finance.createEntry.mock.calls[0][2]).toBe(connection);
    expect(links.createLink.mock.calls[0].at(-1)).toBe(connection);
  });

  test('repairing a confirmed invoice creates and links its voucher without changing invoice status', async () => {
    invoice.status = '已确认';
    await expect(models[kind].ensureConfirmationGlEntry(6)).resolves.toMatchObject({
      created: true,
      entryId: 77,
    });
    expect(events).toEqual(['begin', 'create-gl', 'link-gl', 'commit']);
    expect(invoice.status).toBe('已确认');
  });

  test('the repair entry point refuses a draft and performs no accounting write', async () => {
    await expect(models[kind].ensureConfirmationGlEntry(6)).resolves.toMatchObject({
      created: false,
      reason: 'not_posted_status',
    });
    expect(finance.createEntry).not.toHaveBeenCalled();
    expect(links.createLink).not.toHaveBeenCalled();
    expect(events).toEqual(['begin', 'rollback']);
  });
});
