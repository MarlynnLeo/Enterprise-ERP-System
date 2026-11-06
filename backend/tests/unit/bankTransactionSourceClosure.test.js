jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: {
    loadFromDatabase: jest.fn(),
    getAccountCode: (key) => key,
  },
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ nextCode: jest.fn() }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));
jest.mock('../../src/services/finance/VoucherReversalService', () => ({
  reverseBusinessVouchers: jest.fn(),
}));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const reversals = require('../../src/services/finance/VoucherReversalService');
const BankTransaction = require('../../src/models/cash/Transaction');

function scenario(overrides = {}, evidence = {}) {
  const transaction = {
    id: 701,
    transaction_number: 'BANK-701',
    bank_account_id: 2,
    transaction_date: '2026-10-23',
    transaction_type: '取款',
    amount: 100,
    status: 'approved',
    is_reconciled: false,
    created_by: 1,
    gl_entry_id: 901,
    ...overrides,
  };
  const accounts = new Map(
    [2, 3, 9].map((id) => [
      id,
      {
        id,
        account_name: `Bank ${id}`,
        currency_code: 'CNY',
        current_balance: 900,
        is_active: 1,
      },
    ])
  );
  const entry = {
    id: 901,
    document_type: 'payment',
    document_number: 'BANK-701',
    is_reversed: 0,
    reversal_entry_id: null,
    ...evidence.entry,
  };
  const connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(async (sql, values = []) => {
      if (sql.startsWith('SELECT bank_account_id FROM bank_transactions')) {
        return [[{ bank_account_id: evidence.initialAccountId || transaction.bank_account_id }]];
      }
      if (sql.includes('FROM bank_accounts')) return [[{ ...accounts.get(Number(values[0])) }]];
      if (sql.includes('FROM bank_transactions bt')) return [[{ ...transaction }]];
      if (sql.includes('FROM document_links')) return [evidence.links || []];
      for (const [table, key] of [
        ['ap_payments', 'ap'],
        ['ar_receipts', 'ar'],
        ['expenses', 'expense'],
        ['fund_transfer_requests', 'transfer'],
      ]) {
        if (sql.includes(`FROM ${table}`)) return [evidence[key] ? [{ id: 11 }] : []];
      }
      if (sql.includes('FROM bank_transactions WHERE gl_entry_id')) {
        return [evidence.shared ? [{ id: 702 }] : []];
      }
      if (sql.includes('FROM gl_entries')) {
        return [sql.includes('WHERE document_type') ? [] : [{ ...entry, entry_number: 'GL-901' }]];
      }
      if (sql.includes('FROM gl_periods') || sql.includes('FROM gl_accounts')) return [[{ id: 1 }]];
      if (sql.startsWith('UPDATE bank_accounts')) {
        accounts.get(Number(values[2])).current_balance += values[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE bank_transactions')) {
        if (sql.includes("SET status = 'void'")) transaction.status = 'void';
        else if (sql.includes("SET status = 'pending'")) transaction.status = 'pending';
        else if (sql.includes("SET status = 'approved'")) transaction.status = 'approved';
        else if (sql.includes("SET status = 'rejected'")) transaction.status = 'rejected';
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('DELETE FROM bank_transactions')) return [{ affectedRows: 1 }];
      if (sql.includes('INSERT INTO bank_transactions')) return [{ insertId: 703 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  return { transaction, accounts, connection };
}

const writes = (connection) =>
  connection.execute.mock.calls.filter(([sql]) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql));

beforeEach(() => {
  jest.clearAllMocks();
  finance.createEntry.mockResolvedValue(901);
  reversals.reverseBusinessVouchers.mockResolvedValue([{ entryId: 902, entryNumber: 'GL-902' }]);
});

describe('business-generated bank journals cannot be voided independently', () => {
  test.each([
    ['AP', { related_invoice_id: 11, related_invoice_type: 'AP' }, {}],
    ['AR', { related_invoice_id: 12, related_invoice_type: 'AR' }, {}],
    ['tax original/reversal', { tax_return_id: 13 }, {}],
    ['asset disposal marker', { category: '资产处置' }, {}],
    [
      'source document link',
      {},
      {
        links: [
          {
            source_type: 'expense',
            source_id: 11,
            target_type: 'bank_transaction',
            target_id: 701,
          },
        ],
      },
    ],
    [
      'voucher business link',
      {},
      {
        links: [
          {
            source_type: 'asset_disposal',
            source_id: 11,
            target_type: 'finance_voucher',
            target_id: 901,
          },
        ],
      },
    ],
    [
      'additional voucher attached to a manual bank journal',
      {},
      {
        links: [
          {
            source_type: 'bank_transaction',
            source_id: 701,
            target_type: 'finance_voucher',
            target_id: 999,
          },
        ],
      },
    ],
    ['legacy AP without links', {}, { ap: true }],
    ['legacy AR without links', {}, { ar: true }],
    ['expense payment FK/reference', {}, { expense: true }],
    ['fund transfer OUT', { transaction_number: 'TRANSFER-OUT' }, { transfer: true }],
    ['fund transfer IN', { transaction_number: 'TRANSFER-IN' }, { transfer: true }],
    ['AR reversal', { transaction_number: 'RCPT-VOID' }, { ar: true }],
    [
      'expense reversal without links',
      { transaction_number: 'EXP-PAY-VOID', reference_number: 'EXP-1' },
      { expense: true },
    ],
    ['legacy transfer GL', {}, { entry: { document_type: 'transfer' } }],
    ['unlinked business GL', {}, { entry: { document_number: 'BUSINESS-1' } }],
    [
      'unlinked business GL source',
      {},
      { entry: { transaction_type: 'ap_payment', transaction_id: 11 } },
    ],
    ['business reversal GL', {}, { entry: { document_number: 'R-PAY-1' } }],
    ['shared GL', {}, { shared: true }],
    ['already reversed GL', {}, { entry: { is_reversed: 1, reversal_entry_id: 902 } }],
  ])(
    '%s is rejected before balance, voucher, or status writes',
    async (_label, transaction, evidence) => {
      const { connection, accounts } = scenario(transaction, evidence);
      await expect(BankTransaction.voidApprovedTransaction(701, 2, '撤销')).rejects.toMatchObject({
        code: 'BUSINESS_BANK_TRANSACTION',
        statusCode: 400,
      });
      expect(writes(connection)).toEqual([]);
      expect(accounts.get(2).current_balance).toBe(900);
      expect(reversals.reverseBusinessVouchers).not.toHaveBeenCalled();
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
    }
  );

  test.each([
    ['payment', '取款', 'payment', 1000],
    ['receipt', '存款', 'receipt', 800],
  ])(
    'a manual bank %s reverses its own balance and voucher once',
    async (_label, type, documentType, balance) => {
      const { connection, transaction, accounts } = scenario(
        { transaction_type: type },
        {
          entry: { document_type: documentType },
          links: [
            {
              source_type: 'bank_transaction',
              source_id: 701,
              target_type: 'finance_voucher',
              target_id: 901,
            },
          ],
        }
      );
      await expect(BankTransaction.voidApprovedTransaction(701, 2, '撤销')).resolves.toMatchObject({
        success: true,
        newBalance: balance,
        reversalEntryId: 902,
      });
      expect(accounts.get(2).current_balance).toBe(balance);
      expect(transaction.status).toBe('void');
      expect(reversals.reverseBusinessVouchers).toHaveBeenCalledTimes(1);
      expect(connection.commit).toHaveBeenCalledTimes(1);
      expect(
        connection.execute.mock.calls.find(([sql]) => sql.includes('FROM gl_entries'))[0]
      ).toMatch(/FOR UPDATE/);

      await expect(BankTransaction.voidApprovedTransaction(701, 2, '重复撤销')).rejects.toThrow(
        /仅已审核/
      );
      expect(accounts.get(2).current_balance).toBe(balance);
      expect(reversals.reverseBusinessVouchers).toHaveBeenCalledTimes(1);
    }
  );
});

describe('account locks precede all bank journal mutations', () => {
  const updateData = {
    bank_account_id: 2,
    updated_by: 2,
    transaction_date: '2026-10-23',
    transaction_type: '取款',
    amount: 100,
  };
  test.each([
    [
      'create',
      'draft',
      () =>
        BankTransaction.createBankTransaction({
          ...updateData,
          transaction_number: 'NEW-1',
          created_by: 1,
        }),
    ],
    ['update', 'draft', () => BankTransaction.updateBankTransaction(701, updateData)],
    ['delete', 'draft', () => BankTransaction.deleteBankTransaction(701)],
    ['submit', 'draft', () => BankTransaction.submitForAudit(701)],
    ['approve', 'pending', () => BankTransaction.approveTransaction(701, 2)],
    ['reject', 'pending', () => BankTransaction.rejectTransaction(701, 2, '驳回')],
    ['void', 'approved', () => BankTransaction.voidApprovedTransaction(701, 2, '撤销')],
  ])('%s acquires the account before locking or writing a journal', async (action, status, run) => {
    const { connection } = scenario({
      status,
      ...(action === 'approve' ? { gl_entry_id: null } : {}),
    });
    await run();
    const calls = connection.execute.mock.calls.map(([sql]) => sql);
    const accountLock = calls.findIndex(
      (sql) => sql.includes('FROM bank_accounts') && sql.includes('FOR UPDATE')
    );
    const journalLock = calls.findIndex(
      (sql) => sql.includes('FROM bank_transactions bt') && sql.includes('FOR UPDATE')
    );
    const firstWrite = calls.findIndex((sql) => /^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql));
    expect(accountLock).toBeGreaterThanOrEqual(0);
    if (journalLock >= 0) expect(accountLock).toBeLessThan(journalLock);
    expect(accountLock).toBeLessThan(firstWrite);
  });

  test('changing accounts locks both in ascending order', async () => {
    const { connection } = scenario({ status: 'draft', bank_account_id: 9 });
    await BankTransaction.updateBankTransaction(701, { ...updateData, bank_account_id: 3 });
    const lockedIds = connection.execute.mock.calls
      .filter(([sql]) => sql.includes('FROM bank_accounts') && sql.includes('FOR UPDATE'))
      .map(([, values]) => values[0]);
    expect(lockedIds).toEqual([3, 9]);
  });

  test.each(['update', 'approve', 'void'])(
    '%s rejects an account changed while waiting for the lock',
    async (action) => {
      const { connection } = scenario(
        { bank_account_id: 3, status: action === 'update' ? 'draft' : 'approved' },
        { initialAccountId: 2 }
      );
      const run =
        action === 'update'
          ? () => BankTransaction.updateBankTransaction(701, updateData)
          : action === 'approve'
            ? () => BankTransaction.approveTransaction(701, 2)
            : () => BankTransaction.voidApprovedTransaction(701, 2, '撤销');
      await expect(run()).rejects.toMatchObject({ code: 'BANK_TRANSACTION_CHANGED' });
      expect(writes(connection)).toEqual([]);
      expect(connection.rollback).toHaveBeenCalledTimes(1);
    }
  );
});

describe('manual bank journal aliases use the existing storage enum', () => {
  const aliases = [
    ['income', '存款'],
    ['deposit', '存款'],
    ['收入', '存款'],
    ['expense', '取款'],
    ['withdrawal', '取款'],
    ['支出', '取款'],
    ['transfer_in', '转入'],
    ['transfer_out', '转出'],
    ['interest', '利息'],
    ['fee', '费用'],
    [' INCOME ', '存款'],
  ];
  const base = {
    bank_account_id: 2,
    created_by: 1,
    updated_by: 2,
    transaction_number: 'BANK-ALIAS',
    transaction_date: '2026-11-06',
    amount: 100,
  };
  test.each(aliases)(
    'create %s stores %s as a draft without changing balance',
    async (alias, expected) => {
      const { connection, accounts } = scenario({ status: 'draft', gl_entry_id: null });
      const result = await BankTransaction.createBankTransaction({
        ...base,
        transaction_type: alias,
      });
      expect(result).toMatchObject({ transactionType: expected, newBalance: 900 });
      const insert = connection.execute.mock.calls.find(([sql]) =>
        sql.includes('INSERT INTO bank_transactions')
      );
      expect(insert[1][3]).toBe(expected);
      expect(insert[1][13]).toBe('draft');
      expect(accounts.get(2).current_balance).toBe(900);
      expect(finance.createEntry).not.toHaveBeenCalled();
    }
  );
  test.each(aliases)(
    'update %s stores %s without changing unposted balance',
    async (alias, expected) => {
      const { connection } = scenario({ status: 'draft' });
      const result = await BankTransaction.updateBankTransaction(701, {
        ...base,
        transaction_type: alias,
      });
      expect(result.transactionType).toBe(expected);
      const update = connection.execute.mock.calls.find(([sql]) =>
        /^UPDATE bank_transactions SET/.test(sql)
      );
      expect(update[1][2]).toBe(expected);
      expect(finance.createEntry).not.toHaveBeenCalled();
    }
  );
  test.each(['transfer', 'other', '其他', 'fake', '', null, ['income']])(
    'invalid type %j is a 400 before any journal write',
    async (type) => {
      const { connection } = scenario({ status: 'draft' });
      await expect(
        BankTransaction.createBankTransaction({ ...base, transaction_type: type })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
      expect(writes(connection)).toEqual([]);
      expect(connection.commit).not.toHaveBeenCalled();
    }
  );
  test.each(['update', 'submit', 'approve'])(
    '%s rejects an existing directionless journal before any write',
    async (action) => {
      const { connection } = scenario({
        transaction_type: '其他',
        status: action === 'approve' ? 'pending' : 'draft',
        gl_entry_id: null,
      });
      const run =
        action === 'update'
          ? () => BankTransaction.updateBankTransaction(701, { ...base, transaction_type: '其他' })
          : action === 'submit'
            ? () => BankTransaction.submitForAudit(701)
            : () => BankTransaction.approveTransaction(701, 2);
      await expect(run()).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
      expect(writes(connection)).toEqual([]);
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(finance.createEntry).not.toHaveBeenCalled();
    }
  );
  test('an existing directionless draft can be corrected to a valid inflow', async () => {
    const { connection } = scenario({
      transaction_type: '其他',
      status: 'draft',
      gl_entry_id: null,
    });
    const result = await BankTransaction.updateBankTransaction(701, {
      ...base,
      transaction_type: '存款',
    });
    expect(result.transactionType).toBe('存款');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
  test.each(['update', 'approve'])(
    '%s cannot put a manual journal on a USD bank account',
    async (action) => {
      const { connection, accounts } = scenario({
        status: action === 'update' ? 'draft' : 'pending',
        gl_entry_id: null,
      });
      accounts.get(2).currency_code = 'USD';
      await expect(
        action === 'update'
          ? BankTransaction.updateBankTransaction(701, { ...base, transaction_type: 'income' })
          : BankTransaction.approveTransaction(701, 2)
      ).rejects.toMatchObject({ code: 'NON_CNY_BANK_ACCOUNT', statusCode: 400 });
      expect(writes(connection)).toEqual([]);
      expect(finance.createEntry).not.toHaveBeenCalled();
    }
  );
});
