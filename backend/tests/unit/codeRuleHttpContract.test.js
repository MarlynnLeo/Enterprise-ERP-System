/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/services/AuditService', () => ({ AuditService: {}, AuditAction: {}, AuditModule: {} }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({ createRule: jest.fn(), updateRule: jest.fn(), deleteRule: jest.fn(), resetSequence: jest.fn() }));
const generator = require('../../src/services/business/CodeGeneratorService');
const { codingRules } = require('../../src/controllers/business/enhancedModulesController');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
beforeEach(() => { jest.resetAllMocks(); });

describe('coding rule HTTP business status', () => {
  test.each([
    ['create', 'createRule', 409, 'CONFLICT'], ['update', 'updateRule', 409, 'CONFLICT'],
    ['deleteRule', 'deleteRule', 409, 'CONFLICT'], ['update', 'updateRule', 404, 'NOT_FOUND'],
    ['deleteRule', 'deleteRule', 404, 'NOT_FOUND'], ['create', 'createRule', 400, 'VALIDATION_ERROR'],
    ['resetSequence', 'resetSequence', 400, 'VALIDATION_ERROR'],
  ])('%s retains the %s failure as HTTP %s', async (handler, method, statusCode, code) => {
    generator[method].mockRejectedValueOnce(Object.assign(new Error('历史流水必须保留，请停用原规则'), { statusCode, code }));
    const res = response();
    await codingRules[handler]({ body: { businessType: 'purchase_order' }, params: { id: 5 } }, res);
    expect(res.status).toHaveBeenCalledWith(statusCode);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: false, code, message: expect.stringContaining('历史流水') }));
  });
  test('camel case UI fields reach the service without resetting omitted fields', async () => {
    generator.updateRule.mockResolvedValueOnce({ id: 5, is_active: 0, has_issued_sequences: 1 });
    const res = response();
    await codingRules.update({ body: { isActive: 0 }, params: { id: 5 } }, res);
    expect(generator.updateRule).toHaveBeenCalledWith(5, { is_active: 0 });
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { id: 5, isActive: 0, hasIssuedSequences: 1 } }));
  });
});
