/**
 * UiPreferenceService.js
 * @description 按用户独立持久化表格列与弹窗表单字段显示/排序偏好
 */

const { pool } = require('../../config/db');

const MAX_SCOPE_KEY_LENGTH = 180;
const MAX_SECTIONS_PER_SCOPE = 8;
const MAX_ITEMS_PER_SECTION = 120;
const MAX_SCOPES_PER_USER = 500;
const SCOPE_KEY_PATTERN = /^[\w:/.\-\u4e00-\u9fff()（）]+$/;
const SECTION_KEY_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;

function createPreferenceError(message, code = 'UI_PREFERENCE_INVALID', statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function normalizeScopeKey(rawScopeKey) {
  if (typeof rawScopeKey !== 'string') {
    throw createPreferenceError('scopeKey 必须为非空字符串');
  }
  const trimmed = rawScopeKey.trim();
  if (!trimmed || trimmed.length > MAX_SCOPE_KEY_LENGTH || !SCOPE_KEY_PATTERN.test(trimmed)) {
    throw createPreferenceError('scopeKey 格式不合法');
  }
  return trimmed;
}

function parseJsonValue(rawValue) {
  if (rawValue === null || rawValue === undefined) return null;
  if (typeof rawValue === 'string') {
    try {
      return JSON.parse(rawValue);
    } catch {
      throw createPreferenceError('存储的界面配置损坏', 'UI_PREFERENCE_CORRUPTED', 500);
    }
  }
  return rawValue;
}

function normalizeSectionItems(rawItems, sectionKey) {
  if (!Array.isArray(rawItems)) {
    throw createPreferenceError(`配置区块 ${sectionKey} 必须为数组`);
  }
  if (rawItems.length > MAX_ITEMS_PER_SECTION) {
    throw createPreferenceError(`单个配置区块最多包含 ${MAX_ITEMS_PER_SECTION} 个字段`);
  }
  const seen = new Set();
  const normalized = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const entry = rawItems[i];
    if (!entry || typeof entry !== 'object') {
      throw createPreferenceError(`字段配置项 #${i + 1} 格式无效`);
    }
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (!key || key.length > 100) {
      throw createPreferenceError(`字段 key 无效`);
    }
    if (seen.has(key)) continue;
    seen.add(key);

    if (typeof entry.visible !== 'boolean') {
      throw createPreferenceError(`字段 ${key} 的 visible 必须为布尔值`);
    }
    const orderValue = Number(entry.order);
    if (!Number.isInteger(orderValue) || orderValue < 0 || orderValue > 999) {
      throw createPreferenceError(`字段 ${key} 的 order 必须为 0~999 的整数`);
    }
    normalized.push({
      key,
      visible: entry.visible,
      order: orderValue,
    });
  }
  normalized.sort((a, b) => a.order - b.order);
  return normalized.map((item, index) => ({
    key: item.key,
    visible: item.visible,
    order: index,
  }));
}

function normalizePreferenceConfig(rawConfig) {
  const parsed = parseJsonValue(rawConfig);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw createPreferenceError('界面配置格式必须为对象');
  }
  const rawSections = parsed.sections;
  if (!rawSections || typeof rawSections !== 'object' || Array.isArray(rawSections)) {
    throw createPreferenceError('缺少有效的 sections 配置');
  }
  const entries = Object.entries(rawSections);
  if (entries.length === 0 || entries.length > MAX_SECTIONS_PER_SCOPE) {
    throw createPreferenceError(`sections 数量需在 1~${MAX_SECTIONS_PER_SCOPE} 之间`);
  }
  const sections = {};
  for (const [sectionKey, rawItems] of entries) {
    if (!SECTION_KEY_PATTERN.test(sectionKey)) {
      throw createPreferenceError(`配置区块名称不合法: ${sectionKey}`);
    }
    sections[sectionKey] = normalizeSectionItems(rawItems, sectionKey);
  }
  return {
    version: 1,
    sections,
  };
}

class UiPreferenceService {
  static async getUserPreferences(userId, rawScopeKey = null) {
    if (rawScopeKey !== null && rawScopeKey !== undefined && String(rawScopeKey).trim() !== '') {
      const scopeKey = normalizeScopeKey(String(rawScopeKey));
      const [rows] = await pool.execute(
        'SELECT scope_key, config_json FROM user_ui_preferences WHERE user_id = ? AND scope_key = ? LIMIT 1',
        [userId, scopeKey]
      );
      if (rows.length === 0) return null;
      return normalizePreferenceConfig(rows[0].config_json);
    }

    const [rows] = await pool.execute(
      'SELECT scope_key, config_json FROM user_ui_preferences WHERE user_id = ? ORDER BY id ASC',
      [userId]
    );
    const result = {};
    for (const row of rows) {
      result[row.scope_key] = normalizePreferenceConfig(row.config_json);
    }
    return result;
  }

  static async saveUserPreference(userId, rawScopeKey, rawConfig) {
    const scopeKey = normalizeScopeKey(rawScopeKey);
    const normalizedConfig = normalizePreferenceConfig(rawConfig);

    const [userRows] = await pool.execute('SELECT id FROM users WHERE id = ? LIMIT 1', [userId]);
    if (userRows.length === 0) {
      throw createPreferenceError('用户不存在', 'USER_NOT_FOUND', 404);
    }

    const [countRows] = await pool.execute(
      'SELECT COUNT(*) AS total, MAX(CASE WHEN scope_key = ? THEN 1 ELSE 0 END) AS hasScope FROM user_ui_preferences WHERE user_id = ?',
      [scopeKey, userId]
    );
    const total = Number(countRows[0]?.total || 0);
    const hasScope = Number(countRows[0]?.hasScope || 0) === 1;
    if (!hasScope && total >= MAX_SCOPES_PER_USER) {
      throw createPreferenceError(`单用户界面配置项上限为 ${MAX_SCOPES_PER_USER} 个`, 'UI_PREFERENCE_LIMIT', 400);
    }

    const serialized = JSON.stringify(normalizedConfig);
    try {
      await pool.execute(
        `INSERT INTO user_ui_preferences (user_id, scope_key, config_json)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE config_json = VALUES(config_json), updated_at = CURRENT_TIMESTAMP`,
        [userId, scopeKey, serialized]
      );
    } catch (error) {
      if (error.errno === 1452 || error.code === 'ER_NO_REFERENCED_ROW_2') {
        throw createPreferenceError('用户不存在', 'USER_NOT_FOUND', 404);
      }
      throw error;
    }

    return {
      scopeKey,
      config: normalizedConfig,
    };
  }

  static async resetUserPreference(userId, rawScopeKey) {
    const scopeKey = normalizeScopeKey(rawScopeKey);
    await pool.execute(
      'DELETE FROM user_ui_preferences WHERE user_id = ? AND scope_key = ?',
      [userId, scopeKey]
    );
    return { scopeKey, config: null };
  }
}

UiPreferenceService.normalizeScopeKey = normalizeScopeKey;
UiPreferenceService.normalizePreferenceConfig = normalizePreferenceConfig;

module.exports = UiPreferenceService;
