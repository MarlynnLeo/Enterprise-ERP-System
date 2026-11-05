jest.mock('../../src/services/business/DocumentLinkService', () => ({
  createLink: jest.fn(),
}));

const {
  getOpenPeriodIdByDate,
  getAccountIdByCode,
  linkDocumentToVoucher,
} = require('../../src/services/finance/postingContext');
const {
  resolveOpenPeriodForDates,
  assertAccountsAvailableForOpeningBalances,
} = require('../../src/models/finance/helpers');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES } = require('../../src/constants/documentLinkTypes');

describe('shared financial posting context', () => {
  const connection = { execute: jest.fn() };
  const period = {
    id: 2,
    period_name: '2026-11',
    start_date: '2026-11-01',
    end_date: '2026-11-30',
    is_closed: 0,
    is_locked: 0,
    status: 'open',
  };

  beforeEach(() => jest.clearAllMocks());

  test('reads and shares the current open period lock until posting finishes', async () => {
    connection.execute.mockResolvedValueOnce([[period]]);
    await expect(getOpenPeriodIdByDate(connection, '2026-11-04')).resolves.toBe(2);
    expect(connection.execute).toHaveBeenCalledWith(
      expect.stringMatching(/LIMIT 1 LOCK IN SHARE MODE$/),
      ['2026-11-04', '2026-11-04']
    );
  });

  test.each([{ is_closed: 1 }, { is_locked: '1' }, { status: 'locked' }, { status: 'closed' }])(
    'refuses a closed or locked period %p',
    async (flags) => {
      connection.execute.mockResolvedValueOnce([[{ ...period, ...flags }]]);
      await expect(getOpenPeriodIdByDate(connection, '2026-11-04')).rejects.toMatchObject({
        httpStatus: 400,
      });
    }
  );

  test('rejects impossible calendar dates before querying a period', async () => {
    await expect(getOpenPeriodIdByDate(connection, '2026-02-30')).rejects.toThrow();
    expect(connection.execute).not.toHaveBeenCalled();
  });

  test('only configured active accounts can be used and deactivation waits for posting', async () => {
    await expect(getAccountIdByCode(connection, '', '银行存款')).rejects.toMatchObject({
      httpStatus: 400,
    });
    expect(connection.execute).not.toHaveBeenCalled();
    connection.execute.mockResolvedValueOnce([[{ id: 8 }]]).mockResolvedValueOnce([[]]);
    await expect(getAccountIdByCode(connection, '1002', '银行存款')).resolves.toBe(8);
    expect(connection.execute).toHaveBeenCalledWith(
      expect.stringContaining('is_active = 1 LIMIT 1 LOCK IN SHARE MODE'),
      ['1002']
    );
    await expect(getAccountIdByCode(connection, 'disabled', '银行存款')).rejects.toMatchObject({
      httpStatus: 400,
    });
  });

  test('voucher links use the source transaction and actual persisted entry number', async () => {
    connection.execute.mockResolvedValueOnce([[{ entry_number: 'JV-008' }]]);
    await expect(linkDocumentToVoucher(connection, 'ap_invoice', 7, 'AP-007', 8, 9)).resolves.toBe(
      'JV-008'
    );
    expect(DocumentLinkService.createLink).toHaveBeenCalledWith(
      {
        source_type: 'ap_invoice',
        source_id: 7,
        source_code: 'AP-007',
        target_type: DOCUMENT_LINK_TYPES.FINANCE_VOUCHER,
        target_id: 8,
        target_code: 'JV-008',
        link_type: 'generate',
        created_by: 9,
      },
      connection
    );
  });

  test('a required voucher link propagates the original SQL failure to its transaction owner', async () => {
    const failure = Object.assign(new Error('required link write failed'), {
      code: 'ER_SIGNAL_EXCEPTION',
    });
    connection.execute.mockResolvedValueOnce([[{ entry_number: 'JV-008' }]]);
    DocumentLinkService.createLink.mockRejectedValueOnce(failure);
    await expect(linkDocumentToVoucher(connection, 'ap_invoice', 7, 'AP-007', 8, 9)).rejects.toBe(
      failure
    );
  });

  test('a missing voucher cannot create an orphan document relation', async () => {
    connection.execute.mockResolvedValueOnce([[]]);
    await expect(
      linkDocumentToVoucher(connection, 'ap_invoice', 7, 'AP-007', 8, 9)
    ).rejects.toMatchObject({ errorCode: 'VOUCHER_NOT_FOUND' });
    expect(DocumentLinkService.createLink).not.toHaveBeenCalled();
  });

  test.each([null, true, [7], '7junk'])(
    'invalid required source ID %p is rejected before SQL',
    async (sourceId) => {
      await expect(
        linkDocumentToVoucher(connection, 'ap_invoice', sourceId, 'AP-007', 8, 9)
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(connection.execute).not.toHaveBeenCalled();
      expect(DocumentLinkService.createLink).not.toHaveBeenCalled();
    }
  );

  test.each([null, 2])(
    'a locked reversal period is rejected with explicit period %p',
    async (id) => {
      connection.execute.mockResolvedValueOnce([[{ ...period, is_locked: 1 }]]);
      await expect(
        resolveOpenPeriodForDates(connection, id, '2026-11-04', '2026-11-04')
      ).rejects.toThrow('已锁定');
      expect(connection.execute.mock.calls[0][0]).toContain('FOR UPDATE');
    }
  );

  test.each(['7junk', '7.2', Number.MAX_SAFE_INTEGER + 1])(
    'opening balances cannot truncate invalid account %p',
    async (id) => {
      await expect(assertAccountsAvailableForOpeningBalances(connection, [id])).rejects.toThrow(
        '正整数'
      );
      expect(connection.execute).not.toHaveBeenCalled();
    }
  );
});
