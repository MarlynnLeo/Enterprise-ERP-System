/**
 * 数据处理工具函数
 */

/**
 * 确保值不是数组，如果是数组则返回第一个元素
 * @param {any} value - 要处理的值
 * @param {any} defaultValue - 默认值
 * @returns {any} 处理后的值
 */
export function ensureNotArray(value, defaultValue = null) {
  if (Array.isArray(value)) {
    return value.length > 0 ? value[0] : defaultValue;
  }
  return value;
}

/**
 * 确保ID值是有效的数字
 * @param {any} value - 要处理的值
 * @param {number} defaultValue - 默认值
 * @returns {number|null} 处理后的ID值
 */
export function ensureValidId(value, defaultValue = null) {
  // 先确保不是数组
  const singleValue = ensureNotArray(value, defaultValue);

  // 转换为数字
  const numValue = Number(singleValue);

  // 检查是否为有效数字
  if (isNaN(numValue) || numValue <= 0) {
    return defaultValue;
  }

  return numValue;
}
