jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/ar', () => ({ voidReceipt: jest.fn() }));
jest.mock('../../src/models/ap', () => ({ voidPayment: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));

const db = require('../../src/config/db');
const models = { ar: require('../../src/models/ar'), ap: require('../../src/models/ap') };
const controllers = {
  ar: require('../../src/controllers/business/finance/arController'),
  ap: require('../../src/controllers/business/finance/apController'),
};
const BusinessError = require('../../src/utils/BusinessError');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const { safeParseId } = require('../../src/utils/safeParseId');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });
const request = (id = '1', reason = '重复登记') => ({
  params: { id },
  body: { voidReason: reason },
  user: { id: 2 },
});

describe.each([
  ['ar', 'voidReceipt', '收款记录'],
  ['ap', 'voidPayment', '付款记录'],
])('%s settlement void input boundary', (kind, action, label) => {
  beforeEach(() => jest.clearAllMocks());

  test.each(['null', 'abc', '0', '-1', '1.2', null, undefined, '9007199254740992'])(
    'invalid id %j returns the real 400 contract before any mutation',
    async (id) => {
      const res = response();
      const req = request();
      req.params.id = id;
      await controllers[kind][action](req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0]).toMatchObject({
        success: false,
        errorCode: 'VALIDATION_ERROR',
        code: 'VALIDATION_ERROR',
        message: `请选择有效的${label}`,
      });
      expect(models[kind][action]).not.toHaveBeenCalled();
      expect(db.pool.getConnection).not.toHaveBeenCalled();
    }
  );

  test.each([null, '', 4, [], {}])(
    'invalid void reason %j is a 400 instead of a trim TypeError',
    async (reason) => {
      const res = response();
      await controllers[kind][action](request('1', reason), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].code).toBe('VALIDATION_ERROR');
      expect(models[kind][action]).not.toHaveBeenCalled();
    }
  );

  test('a valid record forwards the real actor and trimmed reason once', async () => {
    const res = response();
    models[kind][action].mockResolvedValueOnce(true);
    await controllers[kind][action](request('1', '  重复登记  '), res);
    expect(models[kind][action]).toHaveBeenCalledTimes(1);
    expect(models[kind][action]).toHaveBeenCalledWith(1, { voided_by: 2, void_reason: '重复登记' });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json.mock.calls[0][0].success).toBe(true);
  });

  test('a structured permission failure keeps its 403 and code', async () => {
    const res = response();
    models[kind][action].mockRejectedValueOnce(
      new BusinessError('无权作废该记录', null, 'FORBIDDEN', 403)
    );
    await controllers[kind][action](request(), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json.mock.calls[0][0].code).toBe('FORBIDDEN');
  });

  test('an unclassified model/database failure remains a 500', async () => {
    const res = response();
    models[kind][action].mockRejectedValueOnce(new Error('connection lost'));
    await controllers[kind][action](request(), res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json.mock.calls[0][0].code).toBe('SERVER_ERROR');
  });
});

test('the shared response handler keeps safeParseId validation visible in production', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const res = response();
    let error;
    try {
      safeParseId('null', '收款记录ID');
    } catch (caught) {
      error = caught;
    }
    BusinessError.handleError(res, error, '作废失败', ResponseHandler);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0]).toMatchObject({
      message: '请选择有效的收款记录',
      code: 'VALIDATION_ERROR',
      errorCode: 'VALIDATION_ERROR',
    });
    expect(res.json.mock.calls[0][0].error).toBeUndefined();
  } finally {
    process.env.NODE_ENV = originalNodeEnv;
  }
});
