jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/utils/responseHandler', () => ({
  ResponseHandler: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/bomService', () => ({}));
jest.mock('../../src/services/BomApprovalService', () => ({ approveBom: jest.fn() }));
jest.mock('../../src/services/BomExplosionService', () => ({
  updateHasSubBomFlag: jest.fn(),
  invalidateCache: jest.fn(),
}));
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));

const controller = require('../../src/controllers/common/basedata/bomController');
const approval = require('../../src/services/BomApprovalService');
const { pool } = require('../../src/config/db');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const explosion = require('../../src/services/BomExplosionService');
const DLQService = require('../../src/services/business/DLQService');

beforeEach(() => jest.resetAllMocks());

test('an inherited-component approval failure returns a business error without post-commit effects', async () => {
  const error = Object.assign(new Error('BOM子件【3012001071 · 防水微动开关】已停用'), {
    code: 'VALIDATION_ERROR',
    statusCode: 400,
  });
  approval.approveBom.mockRejectedValue(error);
  const response = {};
  await controller.approveBom({ params: { id: '10' }, user: { id: 7 } }, response);
  expect(approval.approveBom).toHaveBeenCalledWith(10, 7);
  expect(ResponseHandler.error).toHaveBeenCalledWith(
    response,
    error.message,
    'VALIDATION_ERROR',
    400,
    error
  );
  expect(ResponseHandler.success).not.toHaveBeenCalled();
  expect(pool.query).not.toHaveBeenCalled();
  expect(explosion.invalidateCache).not.toHaveBeenCalled();
});

test('cache invalidation and normal success run only after a validated approval returns', async () => {
  approval.approveBom.mockResolvedValue({ id: 10, productId: 100 });
  pool.query.mockResolvedValue([[{ product_id: 100 }]]);
  const response = {};
  await controller.approveBom({ params: { id: '10' }, user: { id: 7 } }, response);
  expect(approval.approveBom).toHaveBeenCalledWith(10, 7);
  expect(explosion.updateHasSubBomFlag).toHaveBeenCalledWith(100);
  expect(explosion.invalidateCache).toHaveBeenCalledWith(10);
  expect(ResponseHandler.success).toHaveBeenCalledWith(response, null, 'BOM审核成功');
});

test.each(['query', 'updateHasSubBomFlag', 'invalidateCache'])(
  'a committed approval keeps its success receipt if %s and its compensation record both fail',
  async (failedEffect) => {
    approval.approveBom.mockResolvedValue({ id: 10, productId: 100 });
    pool.query.mockResolvedValue([[{ product_id: 100 }]]);
    const effectError = new Error('synthetic post-commit failure');
    (failedEffect === 'query' ? pool.query : explosion[failedEffect]).mockRejectedValue(effectError);
    DLQService.recordSideEffectFailure.mockRejectedValue(new Error('synthetic queue failure'));
    const response = {};
    await controller.approveBom({ params: { id: '10' }, user: { id: 7 } }, response);
    expect(DLQService.recordSideEffectFailure).toHaveBeenCalledWith(
      'BOM:approvePostProcess',
      { bomId: 10 },
      effectError
    );
    expect(ResponseHandler.success).toHaveBeenCalledWith(response, null, 'BOM审核成功');
    expect(ResponseHandler.error).not.toHaveBeenCalled();
    expect(approval.approveBom).toHaveBeenCalledTimes(1);
  }
);
