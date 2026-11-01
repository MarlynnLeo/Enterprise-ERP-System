/* global beforeEach, afterEach, describe, test, expect, jest */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/config/globalConfig', () => ({ updateAccountCodes: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const { AccountingConfig, accountingConfig } = require('../../src/config/accountingConfig');
const db = require('../../src/config/db');
const globalConfig = require('../../src/config/globalConfig');
const costConfig = require('../../src/controllers/business/finance/costConfigController');

let fixture, connection, config;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const stored = () => JSON.parse(fixture.prepare('SELECT value FROM system_settings').get().value);
const setStored = values => fixture.prepare('UPDATE system_settings SET value=?').run(JSON.stringify(values));
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT COLLATE NOCASE, is_active INTEGER, parent_id INTEGER);
    CREATE TABLE system_settings (key TEXT PRIMARY KEY, value TEXT, description TEXT, updated_at TEXT);
    INSERT INTO gl_accounts VALUES (1, 'PC-1', 1, NULL), (2, 'WIP-1', 1, NULL), (3, 'DISABLED', 0, NULL),
      (4, 'PARENT', 1, NULL), (5, 'CHILD', 1, 4);
  `);
  fixture.prepare('INSERT INTO system_settings (key, value) VALUES (?, ?)').run('accounting.account_codes',
    JSON.stringify({ PRODUCTION_COST: 'PC-1', WORK_IN_PROCESS: 'WIP-1', WIP: 'WIP-1', SALES_REVENUE: 'CUSTOM-SALES' }));
  const execute = async (sql, params = []) => {
    const query = sql.replace(/ FOR UPDATE/g, '');
    if (/INSERT INTO system_settings/.test(query)) {
      const next = JSON.parse(params[0]);
      fixture.prepare('UPDATE system_settings SET value=?').run(JSON.stringify(next));
      return [{ affectedRows: 1 }];
    }
    return [fixture.prepare(query).all(...params)];
  };
  connection = {
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')),
    release: jest.fn(), execute: jest.fn(execute),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  db.pool.execute.mockImplementation(execute);
  config = new AccountingConfig();
  accountingConfig.clearCache();
});
afterEach(() => fixture.close());

describe('production and period-end WIP account configuration', () => {
  test('a partial alias update keeps all existing mappings and updates both aliases after commit', async () => {
    await config.saveToDatabase(db, { WIP: ' CHILD ' });
    expect(stored()).toMatchObject({ PRODUCTION_COST: 'PC-1', WORK_IN_PROCESS: 'CHILD', WIP: 'CHILD', SALES_REVENUE: 'CUSTOM-SALES' });
    expect(config.getAccountCode('WIP')).toBe('CHILD');
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(globalConfig.updateAccountCodes).toHaveBeenCalledWith(expect.objectContaining({ WORK_IN_PROCESS: 'CHILD' }));
  });

  test('an existing invalid mapping can be read and diagnosed without changing the database', async () => {
    setStored({ PRODUCTION_COST: 'PC-1', WORK_IN_PROCESS: 'PC-1', WIP: 'PC-1' });
    const before = stored();
    await config.loadFromDatabase(db);
    expect(config.getAccountCode('WORK_IN_PROCESS')).toBe('PC-1');
    expect(stored()).toEqual(before);
    const res = response();
    await costConfig.getClosingAccounts({}, res);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: {
      productionCostCode: 'PC-1', workInProcessCode: 'PC-1', wipCode: 'PC-1',
    } }));
  });

  test('a legacy single WIP alias is used instead of the default account without rewriting the stored value', async () => {
    setStored({ PRODUCTION_COST: 'PC-1', WIP: 'WIP-1' });
    await config.loadFromDatabase(db);
    expect(config.getAccountCode('WORK_IN_PROCESS')).toBe('WIP-1');
    expect(stored()).not.toHaveProperty('WORK_IN_PROCESS');
  });

  test.each([
    { WORK_IN_PROCESS: 'PC-1' }, { WIP: 'pc-1' },
    { PRODUCTION_COST: 'WIP-1' }, { WORK_IN_PROCESS: 'DISABLED' },
    { WORK_IN_PROCESS: 'PARENT' }, { WORK_IN_PROCESS: 'MISSING' },
  ])('rejects a shared, inactive, parent or missing posting account atomically: %j', async changes => {
    const before = stored();
    await expect(config.saveToDatabase(db, changes)).rejects.toMatchObject({ httpStatus: 400 });
    expect(stored()).toEqual(before);
    expect(connection.execute.mock.calls.some(([sql]) => /INSERT|UPDATE system_settings/.test(sql))).toBe(false);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(globalConfig.updateAccountCodes).not.toHaveBeenCalled();
  });

  test.each([null, [], { WIP: 1409 }, { WIP: '' }, { WIP: false }, { WIP: {} },
    { WIP: 'WIP-1', WORK_IN_PROCESS: 'CHILD' }])('rejects invalid payloads before starting a transaction: %j', async payload => {
    await expect(config.saveToDatabase(db, payload)).rejects.toMatchObject({ httpStatus: 400 });
    expect(db.pool.getConnection).not.toHaveBeenCalled();
  });

  test('an unrelated partial change cannot conceal an inherited invalid production/WIP mapping', async () => {
    setStored({ PRODUCTION_COST: 'PC-1', WORK_IN_PROCESS: 'PC-1', WIP: 'PC-1' });
    await expect(config.saveToDatabase(db, { SALES_REVENUE: 'NEW-SALES' })).rejects.toMatchObject({ httpStatus: 400 });
    expect(stored()).not.toHaveProperty('SALES_REVENUE');
  });

  test('the cost endpoint persists only its two account choices, preserving unrelated mappings', async () => {
    const res = response();
    await costConfig.saveClosingAccounts({ body: { productionCostCode: 'PC-1', workInProcessCode: 'CHILD', SALES_REVENUE: 'UNAUTHORIZED-CHANGE' } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(stored()).toMatchObject({ WORK_IN_PROCESS: 'CHILD', WIP: 'CHILD', SALES_REVENUE: 'CUSTOM-SALES' });
  });

  test('the cost endpoint reports validation failures as HTTP 400 with a usable correction message', async () => {
    const res = response();
    await costConfig.saveClosingAccounts({ body: { productionCostCode: 'PC-1', workInProcessCode: 'PC-1' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('不能与生产成本科目相同') }));
  });
});
