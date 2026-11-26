const OverheadAllocationService = require('../../../services/business/OverheadAllocationService');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { safeParseId } = require('../../../utils/safeParseId');
const BusinessError = require('../../../utils/BusinessError');
const { mapKeysToSnake } = require('../../../utils/fieldMap');

class OverheadAllocationController {
  /**
   * 获取分摊配置列表
   */
  static async getConfigs(req, res) {
    try {
      const rawIsActive = req.query.is_active ?? req.query.isActive;
      const rawIsGlobal = req.query.is_global ?? req.query.isGlobal;
      const filters = {
        isActive:
          rawIsActive !== undefined
            ? rawIsActive === '1' || rawIsActive === 'true' || rawIsActive === true
            : undefined,
        costCenterId: req.query.cost_center_id ?? req.query.costCenterId,
        allocationBase: req.query.allocation_base ?? req.query.allocationBase,
        productId: req.query.product_id ?? req.query.productId,
        isGlobal:
          rawIsGlobal !== undefined
            ? rawIsGlobal === '1' || rawIsGlobal === 'true' || rawIsGlobal === true
            : undefined,
      };
      const configs = await OverheadAllocationService.getConfigs(filters);
      ResponseHandler.success(res, configs, '获取分摊配置列表成功');
    } catch (error) {
      if (BusinessError.is(error)) {
        return BusinessError.handleError(res, error, '获取分摊配置列表失败', ResponseHandler);
      }
      ResponseHandler.error(
        res,
        '获取分摊配置列表失败',
        'FETCH_OVERHEAD_ALLOCATION_FAILED',
        500,
        error
      );
    }
  }

  /**
   * 创建分摊配置
   */
  static async createConfig(req, res) {
    try {
      const payload = mapKeysToSnake(req.body || {});
      const result = await OverheadAllocationService.createConfig(payload);
      ResponseHandler.success(res, result, '创建分摊配置成功', 201);
    } catch (error) {
      if (BusinessError.is(error)) {
        return BusinessError.handleError(res, error, '创建分摊配置失败', ResponseHandler);
      }
      ResponseHandler.error(
        res,
        '创建分摊配置失败',
        'CREATE_OVERHEAD_ALLOCATION_FAILED',
        500,
        error
      );
    }
  }

  /**
   * 更新分摊配置
   */
  static async updateConfig(req, res) {
    try {
      let id;
      try {
        id = safeParseId(req.params.id, '配置ID');
      } catch {
        return ResponseHandler.error(res, '无效的配置ID', 'VALIDATION_ERROR', 400);
      }
      const payload = mapKeysToSnake(req.body || {});
      const result = await OverheadAllocationService.updateConfig(id, payload);
      ResponseHandler.success(res, result, '更新分摊配置成功');
    } catch (error) {
      if (BusinessError.is(error)) {
        return BusinessError.handleError(res, error, '更新分摊配置失败', ResponseHandler);
      }
      ResponseHandler.error(
        res,
        '更新分摊配置失败',
        'UPDATE_OVERHEAD_ALLOCATION_FAILED',
        500,
        error
      );
    }
  }

  /**
   * 删除分摊配置
   */
  static async deleteConfig(req, res) {
    try {
      let id;
      try {
        id = safeParseId(req.params.id, '配置ID');
      } catch {
        return ResponseHandler.error(res, '无效的配置ID', 'VALIDATION_ERROR', 400);
      }
      const result = await OverheadAllocationService.deleteConfig(id);
      ResponseHandler.success(res, result, '删除分摊配置成功');
    } catch (error) {
      if (BusinessError.is(error)) {
        return BusinessError.handleError(res, error, '删除分摊配置失败', ResponseHandler);
      }
      ResponseHandler.error(
        res,
        '删除分摊配置失败',
        'DELETE_OVERHEAD_ALLOCATION_FAILED',
        500,
        error
      );
    }
  }

  /**
   * 获取所有分摊基础选项
   */
  static async getAllocationBases(req, res) {
    try {
      const bases = OverheadAllocationService.getAllocationBaseOptions();
      ResponseHandler.success(res, bases, '获取分摊基础选项成功');
    } catch (error) {
      ResponseHandler.error(
        res,
        '获取分摊基础选型失败',
        'FETCH_ALLOCATION_BASES_FAILED',
        500,
        error
      );
    }
  }
}

module.exports = OverheadAllocationController;
