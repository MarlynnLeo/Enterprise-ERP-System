/**
 * safeParseId.js
 * @description 安全解析请求参数中的 ID 值，防止 NaN 传入数据库
 */

/**
 * 安全解析 ID 参数
 * @param {*} value - 需要解析的值（通常来自 req.params.id 或 req.query.xxx）
 * @param {string} [fieldName='ID'] - 字段名称（用于错误提示）
 * @returns {number} 解析后的正整数
 * @throws {Error} 当值无效时抛出带 statusCode=400 的错误
 */
function normalizeId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function safeParseId(value, fieldName = 'ID') {
  const id = normalizeId(value);
  if (id === null) {
    const err = new Error(`${fieldName}参数无效`);
    err.statusCode = 400;
    err.code = 'VALIDATION_ERROR';
    throw err;
  }
  return id;
}

module.exports = { normalizeId, safeParseId };
