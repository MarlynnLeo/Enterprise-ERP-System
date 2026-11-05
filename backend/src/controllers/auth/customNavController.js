const { ResponseHandler } = require('../../utils/responseHandler');
const { logger } = require('../../utils/logger');
const CustomNavService = require('../../services/auth/CustomNavService');

exports.getUserCustomNav = async (req, res) => {
  try {
    const paths = await CustomNavService.getUserCustomNav(req.user.id);
    if (paths === undefined) return ResponseHandler.error(res, '用户不存在', 'NOT_FOUND', 404);
    return ResponseHandler.success(res, paths, '获取常用导航设置成功');
  } catch (error) {
    logger.error('[CustomNav] 获取常用导航失败:', error.message);
    return ResponseHandler.error(res, '获取常用导航设置失败', 'SERVER_ERROR', 500);
  }
};

async function save(req, res, paths, message) {
  try {
    const saved = await CustomNavService.saveUserCustomNav(req.user.id, paths);
    if (saved === undefined) return ResponseHandler.error(res, '用户不存在', 'NOT_FOUND', 404);
    return ResponseHandler.success(res, saved, message);
  } catch (error) {
    if (error.code === 'CUSTOM_NAV_INVALID') {
      return ResponseHandler.validationError(res, error.message);
    }
    logger.error('[CustomNav] 保存常用导航失败:', error.message);
    return ResponseHandler.error(res, '保存常用导航设置失败', 'SERVER_ERROR', 500);
  }
}

exports.saveUserCustomNav = (req, res) =>
  save(
    req,
    res,
    Array.isArray(req.body) ? req.body : (req.body?.navPaths ?? undefined),
    '保存常用导航设置成功'
  );

exports.resetUserCustomNav = (req, res) => save(req, res, null, '重置常用导航设置成功');
