/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/services/AuditService', () => ({ AuditService: {}, AuditAction: {}, AuditModule: {} }));
const { pool } = require('../../src/config/db');
const workflowController = require('../../src/controllers/business/workflowController');
const notificationController = require('../../src/controllers/system/notificationRuleController');
const { alerts } = require('../../src/controllers/business/enhancedModulesController');
const resDouble = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });

beforeEach(() => { jest.clearAllMocks(); });

describe('system pagination through real controller field mapping and SQL', () => {
  test.each([
    ['templates', (req, res) => workflowController.getTemplates(req, res)],
    ['initiated', (req, res) => workflowController.getMyInitiated(req, res)],
    ['pending', (req, res) => workflowController.getMyPending(req, res)],
    ['notification rules', (req, res) => notificationController.getRules(req, res)],
  ])('%s honors the HTTP pageSize after camel-to-snake normalization', async (_name, call) => {
    pool.query.mockResolvedValueOnce([[{ total: 500 }]]).mockResolvedValueOnce([[]]);
    const res = resDouble();
    await call({ query: { page: '3', pageSize: '50' }, user: { id: 7 } }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(pool.query.mock.calls[1][0]).toMatch(/LIMIT 50 OFFSET 100/);
  });
});

describe('business alert partial updates preserve other configuration', () => {
  test('a switch changes only is_active without resetting recipients, conditions or intervals', async () => {
    pool.query.mockResolvedValueOnce([{ affectedRows: 1 }]);
    const res = resDouble();
    await alerts.update({ body: { isActive: 0 }, params: { id: 9 } }, res);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query).toHaveBeenCalledWith('UPDATE business_alerts SET is_active=? WHERE id=?', [0, 9]);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  test('editing a serialized SQL JSON value does not double encode it', async () => {
    pool.query.mockResolvedValueOnce([{ affectedRows: 1 }]);
    await alerts.update({ body: { conditionParams: '{"threshold":10}', notifyRoles: '["finance"]' }, params: { id: 9 } }, resDouble());
    expect(pool.query.mock.calls[0][1]).toEqual(['{"threshold":10}', '["finance"]', 9]);
  });

  test.each([0, -1, 1.5, null, '', 'invalid', 2147483648])('rejects invalid interval %s before any write', async value => {
    const res = resDouble();
    await alerts.update({ body: { checkIntervalMinutes: value }, params: { id: 9 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(pool.query).not.toHaveBeenCalled();
  });

  test.each([{ severity: 'urgent' }, { notifyRoles: '{"id":1}' }, { conditionParams: 'broken-json' }, { isActive: 2 }, {}])('rejects invalid alert payload %j', async body => {
    const res = resDouble();
    await alerts.update({ body, params: { id: 9 } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
