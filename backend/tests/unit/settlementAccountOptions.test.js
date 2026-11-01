jest.mock('../../src/models/cash/Account', () => ({ getBankAccounts: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));

const BankAccountModel = require('../../src/models/cash/Account');
const {
  createSettlementAccountsHandler,
  getExpensePaymentAccounts,
  getTaxPaymentAccounts,
  getAssetDisposalAccounts,
} = require('../../src/controllers/business/finance/settlementAccountsController');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });

test.each(['收款', '付款'])(
  '%s only returns active matching-currency account identifiers',
  async (label) => {
    BankAccountModel.getBankAccounts.mockResolvedValue({
      accounts: [
        {
          id: 4,
          account_name: 'USD bank',
          account_number: '1234',
          bank_name: 'Bank',
          currency_code: 'USD',
          current_balance: 800,
          contact_phone: 'private',
        },
      ],
      total: 1,
    });
    const res = response();
    await createSettlementAccountsHandler(label)(
      { query: { currencyCode: 'USD', page: '1', pageSize: '20' } },
      res
    );
    expect(BankAccountModel.getBankAccounts).toHaveBeenLastCalledWith(
      expect.objectContaining({
        is_active: true,
        currency_code: 'USD',
        page: 1,
        pageSize: 20,
      })
    );
    expect(res.json.mock.calls[0][0].data.list).toEqual([
      {
        id: 4,
        accountName: 'USD bank',
        accountNumber: '1234',
        bankName: 'Bank',
        currencyCode: 'USD',
      },
    ]);
  }
);

test.each([getExpensePaymentAccounts, getTaxPaymentAccounts, getAssetDisposalAccounts])(
  'CNY business options use business currency, support limit pagination and exclude private fields',
  async (handler) => {
    BankAccountModel.getBankAccounts.mockResolvedValue({ accounts: [{
      id: 8, account_name: '人民币账户', account_number: '8888', bank_name: '银行',
      currency_code: 'CNY', current_balance: 900, contact_phone: 'private',
    }], total: 101 });
    const res = response();
    await handler({ query: { page: '2', limit: '100' } }, res);
    expect(BankAccountModel.getBankAccounts).toHaveBeenLastCalledWith(expect.objectContaining({
      is_active: true, currency_code: 'CNY', page: 2, pageSize: 100,
    }));
    const payload = res.json.mock.calls[0][0];
    expect(payload.data.list).toEqual([{
      id: 8, accountName: '人民币账户', accountNumber: '8888', bankName: '银行', currencyCode: 'CNY',
    }]);
    expect(JSON.stringify(payload)).not.toContain('private');
    expect(JSON.stringify(payload)).not.toContain('balance');
    BankAccountModel.getBankAccounts.mockClear();
    const invalid = response();
    await handler({ query: { currencyCode: 'USD' } }, invalid);
    expect(invalid.status).toHaveBeenCalledWith(400);
    expect(BankAccountModel.getBankAccounts).not.toHaveBeenCalled();
  }
);

test.each(['EUR', ['USD'], { code: 'USD' }])(
  'invalid currency %j cannot trigger account reads',
  async (currencyCode) => {
    BankAccountModel.getBankAccounts.mockClear();
    const res = response();
    await createSettlementAccountsHandler('付款')({ query: { currencyCode } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(BankAccountModel.getBankAccounts).not.toHaveBeenCalled();
  }
);
