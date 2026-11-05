const ProductionMaterialRequestService = require('../../../services/business/ProductionMaterialRequestService');
const { ResponseHandler } = require('../../../utils/responseHandler');
const BusinessError = require('../../../utils/BusinessError');
const { logger } = require('../../../utils/logger');

async function create(req, res) {
  try {
    const key = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'];
    const result = await ProductionMaterialRequestService.create(req, req.params.id, req.body, key);
    return ResponseHandler.success(
      res,
      result,
      result.replayed ? '已返回原申请结果' : '申请草稿已创建，等待仓库确认',
      result.replayed ? 200 : 201
    );
  } catch (error) {
    const status = BusinessError.statusCodeOf(error);
    const code = BusinessError.codeOf(error);
    // Preserve commit uncertainty: a transport failure during COMMIT is never
    // proof of rollback. The client retries the same frozen payload and key.
    const transactionCommitted = Object.hasOwn(error, 'transactionCommitted')
      ? error.transactionCommitted
      : null;
    const response = {
      status(value) {
        res.status(value);
        return this;
      },
      json(body) {
        return res.json({ ...body, data: { transactionCommitted } });
      },
    };
    logger.error('创建生产补料/换料申请失败', { code, status, transactionCommitted });
    return ResponseHandler.error(
      response,
      status < 500 ? error.message : '申请结果暂时无法确认，请使用原申请重试',
      code,
      status,
      error
    );
  }
}

module.exports = { create };
