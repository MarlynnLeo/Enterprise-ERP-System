/**
 * 公共工具函数库
 * @description 提供日期格式化、状态映射、数字格式化等通用功能
 * @author ERP开发团队
 * @date 2025-01-27
 */

/**
 * 日期格式化工具
 * 注意: 推荐使用 @/utils/helpers/dateUtils 中的函数
 * 这里保留是为了向后兼容
 */
import * as dateUtils from './helpers/dateUtils';
import { useFinanceStore } from '@/stores/finance';

let financeStore = null;
const getFinanceStore = () => {
  if (!financeStore) {
    try {
      financeStore = useFinanceStore();
    } catch {
      // Pinia might not be ready
    }
  }
  return financeStore;
};

export const DateFormatter = {
  /**
   * 格式化为日期字符串 (YYYY-MM-DD)
   * @param {String|Date} date - 日期
   * @returns {String} 格式化后的日期字符串
   */
  toDate(date) {
    return dateUtils.formatDate(date) || '';
  },

  /**
   * 格式化为日期时间字符串 (YYYY-MM-DD HH:mm:ss)
   * @param {String|Date} date - 日期时间
   * @returns {String} 格式化后的日期时间字符串
   */
  toDateTime(date) {
    return dateUtils.formatDateTime(date) || '';
  },

  /**
   * 格式化为时间字符串 (HH:mm:ss)
   * @param {String|Date} date - 日期时间
   * @returns {String} 格式化后的时间字符串
   */
  toTime(date) {
    return dateUtils.formatTime(date) || '';
  },

  /**
   * 相对时间格式化 (如: 1小时前)
   * @param {String|Date} date - 日期时间
   * @returns {String} 相对时间描述
   */
  toRelative(date) {
    return dateUtils.formatRelativeTime(date) || '';
  }
};

/**
 * 数字格式化工具
 */
export const NumberFormatter = {
  /**
   * 格式化为货币
   * @param {Number} value - 数值
   * @param {String} currency - 货币符号
   * @param {Number} decimals - 小数位数
   * @returns {String} 格式化后的货币字符串
   */
  toCurrency(value, currency, decimals = 2) {
    if (value === null || value === undefined || value === '') return '';
    const num = parseFloat(value);
    if (isNaN(num)) return '';

    // 如果没有提供货币符号，尝试从 store 获取
    if (!currency) {
      const store = getFinanceStore();
      currency = store?.currencySymbol || '¥';
    }

    return `${currency}${num.toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  },

  /**
   * 格式化为百分比
   * @param {Number} value - 数值
   * @param {Number} decimals - 小数位数
   * @returns {String} 格式化后的百分比字符串
   */
  toPercent(value, decimals = 2) {
    if (value === null || value === undefined || value === '') return '';
    const num = parseFloat(value);
    if (isNaN(num)) return '';
    return `${(num * 100).toFixed(decimals)}%`;
  },

  /**
   * 格式化为千分位
   * @param {Number} value - 数值
   * @param {Number} decimals - 小数位数
   * @returns {String} 格式化后的数字字符串
   */
  toThousands(value, decimals = 2) {
    if (value === null || value === undefined || value === '') return '';
    const num = parseFloat(value);
    if (isNaN(num)) return '';
    return num.toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  },

  /**
   * 格式化文件大小 (保留用于向后兼容)
   * @param {Number} bytes - 字节数
   * @returns {String} 格式化后的文件大小
   */
  toFileSize(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(2)} ${sizes[i]}`;
  },

  /**
   * 数字转中文大写金额
   * @param {Number} n - 金额数值
   * @returns {String} 中文大写金额
   */
  digitUppercase(n) {
    const fraction = ['角', '分'];
    const digit = [
      '零', '壹', '贰', '叁', '肆',
      '伍', '陆', '柒', '捌', '玖'
    ];
    const unit = [
      ['元', '万', '亿'],
      ['', '拾', '佰', '仟']
    ];
    const head = n < 0 ? '欠' : '';
    n = Math.abs(n);
    let s = '';
    for (let i = 0; i < fraction.length; i++) {
      s += (digit[Math.floor(n * 10 * Math.pow(10, i)) % 10] + fraction[i]).replace(/零./, '');
    }
    s = s || '整';
    n = Math.floor(n);
    for (let i = 0; i < unit[0].length && n > 0; i++) {
      let p = '';
      for (let j = 0; j < unit[1].length && n > 0; j++) {
        p = digit[n % 10] + unit[1][j] + p;
        n = Math.floor(n / 10);
      }
      s = p.replace(/(零.)*零$/, '').replace(/^$/, '零') + unit[0][i] + s;
    }
    return head + s.replace(/(零.)*零元/, '元')
      .replace(/(零.)+/g, '零')
      .replace(/^整$/, '零元整');
  }
};

/**
 * 通用工具函数
 */
export const CommonUtils = {
  /**
   * 防抖函数
   * @param {Function} func - 要防抖的函数
   * @param {number} delay - 延迟时间（毫秒）
   * @returns {Function} 防抖后的函数
   */
  debounce(func, delay = 300) {
    let timeoutId;
    return function (...args) {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => func.apply(this, args), delay);
    };
  }
};

/**
 * 报表工具函数
 * 提供财务报表通用功能
 */
export const ReportHelper = {
  /**
   * 金额单位选项
   */
  unitOptions: [
    { label: '元', value: 1 },
    { label: '千元', value: 1000 },
    { label: '万元', value: 10000 }
  ],

  /**
   * 获取单位显示文本
   * @param {number} unit - 金额单位值 (1=元, 1000=千元, 10000=万元)
   * @returns {string} 单位文本
   */
  getUnitText(unit) {
    switch (unit) {
      case 1: return '元';
      case 1000: return '千元';
      case 10000: return '万元';
      default: return '元';
    }
  },

  /**
   * 格式化报表金额
   * @param {number} amount - 金额
   * @param {number} decimals - 小数位数
   * @param {boolean} showSign - 是否显示正负号
   * @returns {string} 格式化后的金额字符串
   */
  formatReportAmount(amount, decimals = 2, showSign = false) {
    if (amount === null || amount === undefined) return '-';
    const num = parseFloat(amount);
    if (isNaN(num)) return '-';

    const formatted = num.toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    if (showSign && num > 0) {
      return '+' + formatted;
    }
    return formatted;
  },

  /**
   * 获取金额变动的CSS类
   * @param {number} amount - 金额
   * @returns {string} CSS类名
   */
  getAmountClass(amount) {
    if (amount === null || amount === undefined) return '';
    const num = parseFloat(amount);
    if (num > 0) return 'amount-positive';
    if (num < 0) return 'amount-negative';
    return '';
  },

  /**
   * 计算变动率
   * @param {number} current - 当前值
   * @param {number} compare - 对比值
   * @returns {string} 变动率百分比字符串
   */
  calculateChangeRate(current, compare) {
    if (!compare || compare === 0) return '-';
    const change = ((current - compare) / Math.abs(compare)) * 100;
    return change.toFixed(2) + '%';
  },

  /**
   * 格式化日期范围
   * @param {string} startDate - 开始日期
   * @param {string} endDate - 结束日期
   * @returns {string} 格式化的日期范围
   */
  formatDateRange(startDate, endDate) {
    const formatDate = (d) => {
      if (!d) return '';
      const date = new Date(d);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    return `${formatDate(startDate)} 至 ${formatDate(endDate)}`;
  }
};

export const debounce = CommonUtils.debounce.bind(CommonUtils);

// 统一错误处理：委托 errorHandler（审计 F-P1-4）
import { handleApiError } from './errorHandler'
export { handleApiError }

export default {
  DateFormatter,
  NumberFormatter,
  CommonUtils,
  ReportHelper,
  handleApiError,
  debounce
};

