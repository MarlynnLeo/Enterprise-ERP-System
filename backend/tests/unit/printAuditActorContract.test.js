'use strict';

jest.mock('../../src/models/printModel', () => ({
  createPrintSetting: jest.fn(), updatePrintSetting: jest.fn(),
  createPrintTemplate: jest.fn(), updatePrintTemplate: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/utils/responseHandler', () => ({ ResponseHandler: { success: jest.fn(), error: jest.fn() } }));
const model = require('../../src/models/printModel');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const controller = require('../../src/controllers/common/printController');

describe('print audit actor columns', () => {
  beforeEach(() => jest.clearAllMocks());
  test.each([
    ['createPrintSetting', 'created_by', false],
    ['updatePrintSetting', 'updated_by', true],
    ['createPrintTemplate', 'created_by', false],
    ['updatePrintTemplate', 'updated_by', true],
  ])('%s stores the authenticated numeric user ID', async (method, field, update) => {
    model[method].mockResolvedValue(update ? true : { id: 9 });
    const body = { name: '隔离测试模板', module: 'sales', template_type: 'sales_order', [field]: 999 };
    const req = { body, params: { id: '9' }, user: { id: 90, username: 'PA1792867055220' } };
    await controller[method](req, {});
    const data = model[method].mock.calls[0][update ? 1 : 0];
    expect(data[field]).toBe(90);
    expect(ResponseHandler.error).not.toHaveBeenCalled();
    expect(ResponseHandler.success).toHaveBeenCalledTimes(1);
  });
});
