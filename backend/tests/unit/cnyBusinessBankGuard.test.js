jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn(), reverseEntry: jest.fn() }));
jest.mock('../../src/models/tax', () => ({}));
jest.mock('../../src/services/finance/VATReturnService', () => ({ assertSnapshot: jest.fn() }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({
  tryAutoLink: jest.fn(),
  createLink: jest.fn(),
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn().mockResolvedValue('CNY-GUARD-1'),
}));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: {
    loadFromDatabase: jest.fn(),
    getAccountCode: (key) => key,
  },
}));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const codeGenerator = require('../../src/services/business/CodeGeneratorService');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../src/constants/documentLinkTypes');
const { normalizeEntryItems } = require('../../src/utils/finance/entryDataIntegrity');
const tax = require('../../src/controllers/business/finance/taxController');
const assets = require('../../src/models/assets');

function scenario(currency) {
  const state = {
    bank: {
      id: 7,
      account_name: 'Selected account',
      currency_code: currency,
      is_active: 1,
      current_balance: 1000,
      opening_balance: 1000,
    },
    tax: {
      id: 11,
      return_period: '2026-10',
      return_type: '增值税',
      status: '已申报',
      tax_payable: 100,
    },
    asset: {
      id: 1,
      asset_code: 'FA-1',
      asset_name: 'Machine',
      acquisition_cost: 500,
      accumulated_depreciation: 0,
      impairment_amount: 0,
      status: '在用',
      audit_status: 'approved',
    },
    journals: [],
    entries: [],
    bankTransaction: {
      id: 501,
      transaction_number: 'TAX-501',
      bank_account_id: 7,
      amount: 100,
      is_reconciled: 0,
      gl_entry_id: 901,
    },
  };
  const connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(async (sql, values = []) => {
      if (sql.includes('FROM tax_ledger_locks')) return [[{ id: 1 }]];
      if (sql.includes('FROM tax_returns')) return [[{ ...state.tax }]];
      if (sql.includes('FROM fixed_assets')) return [[{ ...state.asset }]];
      if (sql.includes('FROM gl_periods')) return [[{ id: 1 }]];
      if (sql.includes('FROM tax_account_config')) return [[]];
      if (sql.includes('FROM gl_accounts'))
        return [[{ id: values[0] === 'BANK_DEPOSIT' ? 1002 : 1601 }]];
      if (sql.includes('MAX(CAST(SUBSTRING(entry_number')) return [[{ max_seq: 0 }]];
      if (sql.includes('SELECT id FROM bank_transactions')) return [[]];
      if (sql.includes('FROM bank_accounts')) return [[{ ...state.bank }]];
      if (sql.includes('FROM bank_transactions') && sql.includes('AS movement')) {
        return [
          [
            {
              movement: state.journals.reduce(
                (sum, row) =>
                  sum + (['存款', '转入'].includes(row.type) ? row.amount : -row.amount),
                0
              ),
              last_transaction_date: '2026-10-23',
            },
          ],
        ];
      }
      if (sql.includes('FROM bank_transactions') && sql.includes('WHERE tax_return_id =')) {
        return [[{ id: 501, bank_account_id: 7 }]];
      }
      if (sql.includes('FROM bank_transactions') && sql.includes('WHERE id =')) {
        return [[{ ...state.bankTransaction }]];
      }
      if (sql.includes('INSERT INTO bank_transactions')) {
        state.journals.push({ type: values[3], amount: values[4] });
        return [{ insertId: 500 + state.journals.length }];
      }
      if (sql.includes('UPDATE bank_accounts')) {
        state.bank.current_balance = sql.includes('current_balance = current_balance +')
          ? state.bank.current_balance + values[0]
          : values[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('UPDATE fixed_assets')) state.asset.status = values[0];
      else if (sql.includes('UPDATE tax_returns') && sql.includes('SET status')) {
        state.tax.status = sql.includes("SET status = '已申报'") ? '已申报' : values[0];
      } else if (!sql.includes('UPDATE tax_returns') && !sql.includes('UPDATE bank_transactions')) {
        throw new Error(`Unexpected SQL: ${sql}`);
      }
      return [{ affectedRows: 1 }];
    }),
  };
  connection.query = connection.execute;
  db.pool.getConnection.mockResolvedValue(connection);
  finance.createEntry.mockImplementation(async (header, items) => {
    state.entries.push({ header, items: normalizeEntryItems(items) });
    return 900 + state.entries.length;
  });
  return { state, connection };
}

function response() {
  return {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    setHeader() {},
  };
}
const payTax = (res) =>
  tax.payTaxReturn(
    {
      params: { id: '11' },
      body: {
        paymentDate: '2026-10-23',
        bankAccountId: 7,
      },
      user: { id: 2 },
    },
    res
  );
const disposeAsset = (amount = 100) =>
  assets.disposeAsset(1, {
    disposal_date: '2026-10-23',
    disposal_method: '出售',
    disposal_amount: amount,
    bank_account_id: 7,
    created_by: 2,
  });
const writes = (connection) =>
  connection.execute.mock.calls.filter(([sql]) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql));

beforeEach(() => {
  jest.clearAllMocks();
  finance.reverseEntry.mockResolvedValue(902);
});

describe('CNY tax and asset amounts cannot change a foreign currency account', () => {
  test.each(['USD', 'TWD', 'eur'])('tax payment rejects %s before any write', async (currency) => {
    const { state, connection } = scenario(currency);
    const res = response();
    await payTax(res);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/税款缴纳.*人民币/);
    expect(writes(connection)).toEqual([]);
    expect(state.bank.current_balance).toBe(1000);
    expect(state.tax.status).toBe('已申报');
    expect(state.journals).toEqual([]);
    expect(finance.createEntry).not.toHaveBeenCalled();
    expect(codeGenerator.nextCode).not.toHaveBeenCalled();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  test.each(['USD', 'TWD', 'eur'])(
    'asset disposal rejects %s before asset, GL, or bank writes',
    async (currency) => {
      const { state, connection } = scenario(currency);
      await expect(disposeAsset()).rejects.toMatchObject({
        code: 'NON_CNY_BANK_ACCOUNT',
        statusCode: 400,
      });
      expect(writes(connection)).toEqual([]);
      expect(state.bank.current_balance).toBe(1000);
      expect(state.asset.status).toBe('在用');
      expect(state.journals).toEqual([]);
      expect(finance.createEntry).not.toHaveBeenCalled();
      expect(codeGenerator.nextCode).not.toHaveBeenCalled();
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
    }
  );

  test.each(['CNY', ' cny '])(
    'tax payment on %p preserves CNY cash/GL closure',
    async (currency) => {
      const { state, connection } = scenario(currency);
      const res = response();
      await payTax(res);
      expect(res.statusCode).toBe(200);
      expect(state.bank.current_balance).toBe(900);
      expect(state.tax.status).toBe('已缴纳');
      expect(state.journals).toEqual([{ type: '费用', amount: 100 }]);
      expect(state.entries).toHaveLength(1);
      expect(state.entries[0].items.map((row) => row.currency_code)).toEqual(['CNY', 'CNY']);
      const calls = connection.execute.mock.calls.map(([sql]) => sql);
      const accountLock = calls.findIndex(
        (sql) => sql.includes('FROM bank_accounts') && sql.includes('FOR UPDATE')
      );
      const periodLock = calls.findIndex(
        (sql) => sql.includes('FROM gl_periods') && sql.includes('FOR SHARE')
      );
      expect(periodLock).toBeGreaterThan(accountLock);
      expect(connection.commit).toHaveBeenCalledTimes(1);
    }
  );

  test('CNY asset disposal records balanced CNY vouchers and one receipt', async () => {
    const { state, connection } = scenario('CNY');
    await expect(disposeAsset()).resolves.toMatchObject({ success: true, bankTransactionId: 501 });
    expect(state.bank.current_balance).toBe(1100);
    expect(state.asset.status).toBe('已出售');
    expect(state.journals).toEqual([{ type: '存款', amount: 100 }]);
    expect(state.entries).toHaveLength(3);
    for (const entry of state.entries) {
      expect(entry.items.every((row) => row.currency_code === 'CNY')).toBe(true);
      expect(entry.items.reduce((sum, row) => sum + row.debit_amount - row.credit_amount, 0)).toBe(
        0
      );
    }
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('a disposal with no proceeds needs no bank currency conversion', async () => {
    const { state, connection } = scenario('USD');
    await expect(disposeAsset(0)).resolves.toMatchObject({
      success: true,
      bankTransactionId: null,
    });
    expect(state.bank.current_balance).toBe(1000);
    expect(state.journals).toEqual([]);
    expect(connection.execute.mock.calls.some(([sql]) => sql.includes('FROM bank_accounts'))).toBe(
      false
    );
  });
});

describe('tax payment cancellation follows the account before journal lock order', () => {
  const cancel = (res) =>
    tax.voidTaxReturnPayment(
      { params: { id: '11' }, body: { void_reason: '撤销缴款' }, user: { id: 2 } },
      res
    );

  function paidScenario() {
    const fixture = scenario('CNY');
    fixture.state.tax.status = '已缴纳';
    fixture.state.tax.tax_paid = 100;
    fixture.state.bank.current_balance = 900;
    fixture.state.journals.push({ type: '费用', amount: 100 });
    return fixture;
  }

  test('locks the account first, then current-reads the journal before reversing payment', async () => {
    const { state, connection } = paidScenario();
    const res = response();
    await cancel(res);
    expect(res.statusCode).toBe(200);
    expect(state.bank.current_balance).toBe(1000);
    expect(state.tax.status).toBe('已申报');
    expect(finance.reverseEntry).toHaveBeenCalledWith(901, expect.any(Object), connection);
    const calls = connection.execute.mock.calls.map(([sql]) => sql);
    const accountLock = calls.findIndex(
      (sql) => sql.includes('FROM bank_accounts') && sql.includes('FOR UPDATE')
    );
    const journalLock = calls.findIndex(
      (sql) => sql.includes('FROM bank_transactions') && sql.includes('FOR UPDATE')
    );
    expect(accountLock).toBeGreaterThan(0);
    expect(accountLock).toBeLessThan(journalLock);
    expect(DocumentLinkService.createLink).toHaveBeenCalledWith(
      expect.objectContaining({
        source_type: DocType.BANK_TRANSACTION,
        source_id: 501,
        source_code: 'TAX-501',
        target_type: DocType.BANK_TRANSACTION,
        target_id: 502,
        target_code: 'TAX-501-VOID',
        link_type: 'related',
        created_by: 2,
      }),
      connection
    );
    expect(connection.execute).toHaveBeenCalledWith(
      'UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?',
      [902, 502]
    );
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('a failed reversal trace link rolls back rather than committing unpaired approved bank rows', async () => {
    const { state, connection } = paidScenario();
    DocumentLinkService.createLink.mockRejectedValueOnce(new Error('reversal trace unavailable'));
    const res = response();
    await cancel(res);
    expect(res.statusCode).toBe(500);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(state.tax.status).toBe('已缴纳');
    expect(connection.execute.mock.calls.some(([sql]) => sql.includes("SET status = '已申报'"))).toBe(false);
  });

  test('a changed bank account is rejected before reversal or any writes', async () => {
    const { state, connection } = paidScenario();
    state.bankTransaction.bank_account_id = 8;
    const res = response();
    await cancel(res);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/流水已变更/);
    expect(writes(connection)).toEqual([]);
    expect(state.bank.current_balance).toBe(900);
    expect(finance.reverseEntry).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
  });
});
