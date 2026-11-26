/**
 * uiPreferenceController.js
 * @description 用户表格/弹窗字段个性化配置控制器
 */

const { ResponseHandler } = require('../../utils/responseHandler');
const { logger } = require('../../utils/logger');
const UiPreferenceService = require('../../services/auth/UiPreferenceService');

exports.getUserUiPreferences = async (req, res) => {
  try {
    const userId = req.user.id;
    const scopeKey = typeof req.query?.scopeKey === 'string' ? req.query.scopeKey : null;
    const data = await UiPreferenceService.getUserPreferences(userId, scopeKey);

    if (scopeKey && scopeKey.trim()) {
      return ResponseHandler.success(res, { scopeKey: scopeKey.trim(), config: data }, '获取界面配置成功');
    }
    return ResponseHandler.success(res, { preferences: data }, '获取界面配置成功');
  } catch (error) {
    if (error.code === 'UI_PREFERENCE_INVALID') {
      return ResponseHandler.validationError(res, error.message);
    }
    logger.error('[UiPreference] 获取界面配置失败:', error.message);
    return ResponseHandler.error(res, '获取界面配置失败', 'SERVER_ERROR', 500);
  }
};

exports.saveUserUiPreference = async (req, res) => {
  try {
    const userId = req.user.id;
    const { scopeKey, config } = req.body || {};
    const saved = await UiPreferenceService.saveUserPreference(userId, scopeKey, config);
    return ResponseHandler.success(res, saved, '保存界面配置成功');
  } catch (error) {
    if (error.code === 'UI_PREFERENCE_INVALID' || error.code === 'UI_PREFERENCE_LIMIT') {
      return ResponseHandler.validationError(res, error.message);
    }
    if (error.code === 'USER_NOT_FOUND') {
      return ResponseHandler.error(res, error.message, 'NOT_FOUND', 404);
    }
    logger.error('[UiPreference] 保存界面配置失败:', error.message);
    return ResponseHandler.error(res, '保存界面配置失败', 'SERVER_ERROR', 500);
  }
};

exports.resetUserUiPreference = async (req, res) => {
  try {
    const userId = req.user.id;
    const scopeKey = typeof req.query?.scopeKey === 'string'
      ? req.query.scopeKey
      : req.body?.scopeKey;
    const result = await UiPreferenceService.resetUserPreference(userId, scopeKey);
    return ResponseHandler.success(res, result, '已恢复默认配置');
  } catch (error) {
    if (error.code === 'UI_PREFERENCE_INVALID') {
      return ResponseHandler.validationError(res, error.message);
    }
    logger.error('[UiPreference] 重置界面配置失败:', error.message);
    return ResponseHandler.error(res, '重置界面配置失败', 'SERVER_ERROR', 500);
  }
};
