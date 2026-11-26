/* global jest, beforeEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/finance/financeCache', () => ({
  KEYS: { SETTINGS_OPTIONS: 'finance:settings:business_options:v2' },
  TTL: { SETTINGS_OPTIONS: 300 },
  getOrSet: jest.fn(async (_key, fn) => fn()),
  invalidateSettings: jest.fn(),
}));

const db = require('../../src/config/db');
const { financeConfig } = require('../../src/config/financeConfig');
const financeSettingsController = require('../../src/controllers/business/finance/financeSettingsController');

beforeEach(() => {
  jest.clearAllMocks();
  financeConfig.clearCache();
});

test('merges built-in GL business document types over legacy DB gl.documentTypes override', async () => {
  db.pool.execute.mockResolvedValueOnce([
    [
      {
        value: JSON.stringify({
          gl: {
            documentTypes: ['收款凭证', '付款凭证', '转账凭证', '自定义凭证'],
          },
        }),
      },
    ],
  ]);

  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await financeSettingsController.getBusinessOptions({}, res);

  const payload = res.json.mock.calls[0][0].data;
  expect(payload.gl.documentTypes).toEqual(
    expect.arrayContaining([
      '收款凭证',
      '付款凭证',
      '转账凭证',
      '自定义凭证',
      'outsourced_issue',
      'outsourced_receipt',
      'inventory_inbound',
      'inventory_outbound',
      'sales_outbound',
      'purchase_invoice',
      'sales_invoice',
      'sales_collection',
      'invoice',
    ])
  );
  expect(new Set(payload.gl.documentTypes).size).toBe(payload.gl.documentTypes.length);
});
