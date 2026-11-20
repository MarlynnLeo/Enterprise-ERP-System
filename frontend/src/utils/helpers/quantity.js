/**
 * 数量相关的工具函数
 */

const quantityNumberFormatter = new Intl.NumberFormat('zh-CN', {
  useGrouping: false,
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
});

/** Display stored quantities without units or loss of their six-decimal precision. */
export const formatQuantityNumber = (value) => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? quantityNumberFormatter.format(number) : '-';
};

/**
 * 解析数量值，将各种格式的数量统一转换为数字类型
 * @param {*} value - 要解析的数量值，可以是数字、字符串或null/undefined
 * @returns {number|null} - 解析后的数字或null(如果无法解析)
 */
export const parseQuantity = (value) => {
  // 处理空值
  if (value === undefined || value === null || value === '') {
    return null;
  }

  // 处理0值
  if (value === 0 || value === '0') {
    return 0;
  }

  // 处理数字类型
  if (typeof value === 'number') {
    return isNaN(value) ? null : value;
  }

  // 处理字符串类型
  if (typeof value === 'string') {
    // 如果已经包含单位"件"
    if (value.includes('件')) {
      const parsed = parseFloat(value.replace(/[^0-9.]/g, ''));
      return isNaN(parsed) ? null : parsed;
    } else {
      // 处理可能包含千分位逗号的字符串
      const parsed = parseFloat(value.replace(/,/g, ''));
      return isNaN(parsed) ? null : parsed;
    }
  }

  return null;
};

/**
 * 格式化数量，将数字转换为带千分位的字符串（不带单位）
 * @param {*} value - 要格式化的数量值，可以是数字、字符串或null/undefined
 * @param {string} unit - 可选的单位，如果提供则附加到数字后面
 * @returns {string} - 格式化后的字符串，例如"1,000"或"1,000 件"
 */
export const formatQuantity = (value, unit = null) => {
  // 处理空值
  if (value === undefined || value === null || value === '') {
    return '';
  }

  // 解析数量
  const num = parseQuantity(value);
  if (num === null) {
    return '';
  }

  // 格式化数字 - 整数，无小数点
  const formatted = new Intl.NumberFormat('zh-CN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0
  }).format(num);

  // 如果提供了单位，则附加；否则只返回数字
  return unit ? `${formatted} ${unit}` : formatted;
};

/**
 * 从数组中根据ID查找相关项并获取其数量
 * @param {Array} items - 要搜索的数组
 * @param {number|string} id - 要查找的ID
 * @param {string} idField - ID字段名，默认为'id'
 * @param {string} quantityField - 数量字段名，默认为'quantity'
 * @returns {number|null} - 解析后的数量值或null
 */
export const getQuantityFromRelatedItem = (items, id, idField = 'id', quantityField = 'quantity') => {
  if (!id || !items || !Array.isArray(items) || items.length === 0) {
    return null;
  }

  // 使用字符串比较确保ID类型一致性
  const relatedItem = items.find(item => String(item[idField]) === String(id));
  if (!relatedItem) {
    return null;
  }

  return parseQuantity(relatedItem[quantityField]);
};

const QUANTITY_MICRO_SCALE = 1_000_000;
const PURCHASE_STEP_IN_MICRO = 10_000; // 10^(6-2)：采购申请数量最多支持 2 位小数
const MICRO_SAFE_ABS_LIMIT = 1_000_000_000;

const toSafeQuantityNumber = (value) => {
  const parsed = parseQuantity(value);
  return parsed !== null && Number.isFinite(parsed) ? parsed : 0;
};

const toMicroQuantity = (value) => {
  const num = toSafeQuantityNumber(value);
  if (Math.abs(num) > MICRO_SAFE_ABS_LIMIT) return null;
  return Math.round(num * QUANTITY_MICRO_SCALE);
};

/**
 * 安全地比较两个数量，解决浮点数精度问题
 * @param {*} a - 第一个数量值
 * @param {*} b - 第二个数量值
 * @param {string} operator - 比较操作符，支持: '>', '<', '>=', '<=', '=='
 * @param {number} decimals - 比较精度小数位数，默认6位（与后端物料需求精度对齐）
 * @returns {boolean} - 比较结果
 */
export const compareQuantities = (a, b, operator = '>=', decimals = 6) => {
  const numA = toSafeQuantityNumber(a);
  const numB = toSafeQuantityNumber(b);
  const canScale =
    Number.isInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 6 &&
    Math.abs(numA) <= MICRO_SAFE_ABS_LIMIT &&
    Math.abs(numB) <= MICRO_SAFE_ABS_LIMIT;
  const factor = canScale ? 10 ** decimals : 1;
  const preciseA = canScale ? Math.round(numA * factor) : numA;
  const preciseB = canScale ? Math.round(numB * factor) : numB;

  switch (operator) {
    case '>': return preciseA > preciseB;
    case '<': return preciseA < preciseB;
    case '>=': return preciseA >= preciseB;
    case '<=': return preciseA <= preciseB;
    case '==': return preciseA === preciseB;
    default: return false;
  }
};

/**
 * 计算采购申请数量，消除 JS 浮点减法/加法尾差并规整到采购申请支持的 2 位小数。
 * 若真实缺口包含 2 位以后小数（如 BOM 折算或 3 位小数库存），按 0.01 向上取整以足额覆盖需求。
 * @param {Object} params
 * @param {*} [params.requiredQty=0] - 需求数量
 * @param {*} [params.stockQty=0] - 当前库存数量
 * @param {*} [params.minStock=0] - 最小库存数量
 * @returns {number} - 规范化后的采购数量（最多 2 位小数，无缺口返回 0）
 */
export const calculatePurchaseRequestQuantity = ({
  requiredQty = 0,
  stockQty = 0,
  minStock = 0,
} = {}) => {
  const reqMicro = toMicroQuantity(requiredQty);
  const stockMicro = toMicroQuantity(stockQty);
  const minMicro = toMicroQuantity(minStock);

  if (reqMicro !== null && stockMicro !== null && minMicro !== null) {
    const targetMicro = Math.max(reqMicro, minMicro);
    const needMicro = Math.max(0, targetMicro - stockMicro);
    if (needMicro <= 0) return 0;
    const needCents = Math.floor((needMicro + PURCHASE_STEP_IN_MICRO - 1) / PURCHASE_STEP_IN_MICRO);
    return needCents / 100;
  }

  const target = Math.max(toSafeQuantityNumber(requiredQty), toSafeQuantityNumber(minStock));
  const need = Math.max(0, target - toSafeQuantityNumber(stockQty));
  if (need <= 0) return 0;
  return Math.ceil(need * 100) / 100;
};
