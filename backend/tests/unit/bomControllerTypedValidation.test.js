jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/services/bomService', () => ({
  createBom: jest.fn(),
  updateBom: jest.fn(),
  deleteBom: jest.fn(),
}));
jest.mock('../../src/utils/userHelper', () => ({ getCurrentUserName: jest.fn() }));
jest.mock('../../src/services/FileAccessService', () => ({
  normalizeUploadUrl: jest.fn(),
  findAccessRecord: jest.fn(),
  validateBusinessBinding: jest.fn(),
  authorizeMutation: jest.fn(),
  claimExistingUpload: jest.fn(),
  safeMarkDeleted: jest.fn(),
  removeLocalFile: jest.fn(),
}));
jest.mock('../../src/services/business/DLQService', () => ({
  recordSideEffectFailure: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { pool } = require('../../src/config/db');
const bomService = require('../../src/services/bomService');
const { getCurrentUserName } = require('../../src/utils/userHelper');
const FileAccessService = require('../../src/services/FileAccessService');
const bomController = require('../../src/controllers/common/basedata/bomController');

const originalNodeEnv = process.env.NODE_ENV;
const validationMessages = [
  'BOM明细数量必须为有效的正数',
  'BOM明细数量必须为有效的非负数',
  'BOM基数必须为有效的正数',
];
const typedErrors = [
  ['code only', { code: 'VALIDATION_ERROR' }],
  ['HTTP status only', { statusCode: 400 }],
  ['code and HTTP status', { code: 'VALIDATION_ERROR', statusCode: 400 }],
];

function failure(message, fields = {}) {
  return Object.assign(new Error(message), fields);
}

function request(attachment) {
  return {
    params: { id: '101' },
    user: { id: 7 },
    userPermissions: [],
    body: {
      bomData: { productId: 100, version: 'V1.0', attachment },
      details: [{ materialId: 201, quantity: 0.24, baseQuantity: 1, unitId: 1 }],
    },
  };
}

function response() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

function expectErrorResponse(res, message, statusCode = 400, errorCode = 'VALIDATION_ERROR') {
  expect(res.status).toHaveBeenCalledTimes(1);
  expect(res.status).toHaveBeenCalledWith(statusCode);
  expect(res.json).toHaveBeenCalledTimes(1);
  expect(res.json).toHaveBeenCalledWith({
    success: false,
    message,
    errorCode,
    code: errorCode,
    timestamp: expect.any(String),
  });
}

beforeAll(() => {
  process.env.NODE_ENV = 'production';
});

afterAll(() => {
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});

beforeEach(() => {
  jest.resetAllMocks();
  getCurrentUserName.mockResolvedValue('测试编辑员');
  pool.execute.mockResolvedValue([[{ attachment: null }]]);
  FileAccessService.normalizeUploadUrl.mockImplementation((value) => value || null);
  FileAccessService.findAccessRecord.mockResolvedValue({ business_type: null, business_id: null });
  FileAccessService.validateBusinessBinding.mockReturnValue({ valid: true, bound: false });
  FileAccessService.authorizeMutation.mockResolvedValue({ allowed: true });
  FileAccessService.claimExistingUpload.mockResolvedValue(undefined);
  bomService.deleteBom.mockResolvedValue(undefined);
});

describe.each(['createBom', 'updateBom'])('%s production HTTP response', (operation) => {
  test.each(
    validationMessages.flatMap((message) =>
      typedErrors.map(([label, fields]) => [message, label, fields])
    )
  )('returns the exact reason for %s with %s', async (message, _label, fields) => {
    bomService[operation].mockRejectedValue(failure(message, fields));
    const res = response();

    await bomController[operation](request(), res);

    expectErrorResponse(res, message);
    expect(bomService[operation]).toHaveBeenCalledTimes(1);
    expect(bomService.deleteBom).not.toHaveBeenCalled();
    expect(FileAccessService.claimExistingUpload).not.toHaveBeenCalled();
  });

  test('keeps an unexpected service failure as a generic HTTP 500 response', async () => {
    bomService[operation].mockRejectedValue(failure('数据库连接中断', { statusCode: 500 }));
    const res = response();

    await bomController[operation](request(), res);

    expectErrorResponse(res, '服务器内部错误，请稍后重试', 500, 'SERVER_ERROR');
  });

  test('does not downgrade an explicit server failure because its message contains validation keywords', async () => {
    bomService[operation].mockRejectedValue(
      failure('附件服务无效：关联记录不存在', { code: 'SERVER_ERROR', statusCode: 503 })
    );
    const res = response();

    await bomController[operation](request(), res);

    expectErrorResponse(res, '服务器内部错误，请稍后重试', 500, 'SERVER_ERROR');
  });

  test('keeps a successful request and its normal status code', async () => {
    bomService[operation].mockResolvedValue({ id: 101, product_id: 100, version: 'V1.0' });
    const res = response();

    await bomController[operation](request(), res);

    expect(res.status).toHaveBeenCalledWith(operation === 'createBom' ? 201 : 200);
    expect(res.json).toHaveBeenCalledWith({
      success: true,
      message: operation === 'createBom' ? '创建BOM成功' : '更新BOM成功',
      data: { id: 101, productId: 100, version: 'V1.0' },
      timestamp: expect.any(String),
    });
  });
});

describe('createBom wrapped and legacy failures', () => {
  test.each(
    validationMessages.flatMap((message) =>
      typedErrors.map(([label, fields]) => [message, label, fields])
    )
  )('retains the cause reason for %s with %s', async (message, _label, fields) => {
    bomService.createBom.mockRejectedValue(
      failure(`创建BOM失败: ${message}`, { cause: failure(message, fields) })
    );
    const res = response();

    await bomController.createBom(request(), res);

    expectErrorResponse(res, message);
  });

  test('strips the legacy prefix from a typed cause', async () => {
    bomService.createBom.mockRejectedValue(
      failure('创建BOM失败', {
        cause: failure(`创建BOM失败: ${validationMessages[0]}`, { code: 'VALIDATION_ERROR' }),
      })
    );
    const res = response();

    await bomController.createBom(request(), res);

    expectErrorResponse(res, validationMessages[0]);
  });

  test('retains the duplicate-key friendly response', async () => {
    bomService.createBom.mockRejectedValue(
      failure("Duplicate entry '100-V1.0' for key 'bom_version'", { code: 'ER_DUP_ENTRY' })
    );
    const res = response();

    await bomController.createBom(request(), res);

    expectErrorResponse(res, '该产品下版本号已存在，请更换版本号后重试');
  });

  test('retains the suggested next version for an existing version', async () => {
    const message = '该产品已存在版本「V1.0」，不能重复创建。建议使用新版本号：V1.1';
    bomService.createBom.mockRejectedValue(failure(`创建BOM失败: ${message}`));
    const res = response();

    await bomController.createBom(request(), res);

    expectErrorResponse(res, message);
  });

  test('keeps a wrapped unexpected service error at HTTP 500', async () => {
    bomService.createBom.mockRejectedValue(
      failure('创建BOM失败: 底层连接已断开', { cause: failure('底层连接已断开') })
    );
    const res = response();

    await bomController.createBom(request(), res);

    expectErrorResponse(res, '服务器内部错误，请稍后重试', 500, 'SERVER_ERROR');
  });

  test('still compensates a created BOM when its attachment claim fails', async () => {
    bomService.createBom.mockResolvedValue({ id: 101 });
    FileAccessService.claimExistingUpload.mockRejectedValue(
      failure('附件绑定拒绝', { code: 'VALIDATION_ERROR', statusCode: 400 })
    );
    const res = response();

    await bomController.createBom(request('/uploads/bom/test.pdf'), res);

    expectErrorResponse(res, '附件绑定拒绝');
    expect(bomService.deleteBom).toHaveBeenCalledWith(101);
  });
});

describe('updateBom attachment regression', () => {
  test('retains an invalid attachment response without calling the service', async () => {
    FileAccessService.normalizeUploadUrl.mockReturnValue(null);
    const res = response();

    await bomController.updateBom(request('https://invalid.example/test.pdf'), res);

    expectErrorResponse(res, 'BOM 附件必须是受控上传文件');
    expect(bomService.updateBom).not.toHaveBeenCalled();
  });

  test('retains an attachment ownership denial without calling the service', async () => {
    FileAccessService.authorizeMutation.mockResolvedValue({ allowed: false });
    const res = response();

    await bomController.updateBom(request('/uploads/bom/test.pdf'), res);

    expectErrorResponse(res, '无权使用其他用户上传的附件');
    expect(bomService.updateBom).not.toHaveBeenCalled();
  });

  test('still clears a saved attachment when its claim fails', async () => {
    bomService.updateBom.mockResolvedValue({ id: 101 });
    FileAccessService.claimExistingUpload.mockRejectedValue(
      failure('附件绑定拒绝', { code: 'VALIDATION_ERROR', statusCode: 400 })
    );
    const res = response();

    await bomController.updateBom(request('/uploads/bom/test.pdf'), res);

    expectErrorResponse(res, '附件绑定拒绝');
    expect(pool.execute).toHaveBeenCalledWith(
      'UPDATE bom_masters SET attachment = NULL, updated_at = NOW() WHERE id = ?',
      [101]
    );
    expect(bomService.deleteBom).not.toHaveBeenCalled();
  });
});
