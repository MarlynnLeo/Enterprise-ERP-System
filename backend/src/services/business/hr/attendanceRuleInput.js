const invalid = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
};

function attendanceRuleValue(raw, { ruleKey, requireFields = false } = {}) {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      invalid('考勤规则必须是有效的JSON对象');
    }
  }
  if (!value || Array.isArray(value) || typeof value !== 'object' || !Object.keys(value).length) {
    invalid('考勤规则必须是非空JSON对象');
  }
  const numeric = new Set([
    'days',
    'fine',
    'amount',
    'min_minutes',
    'max_minutes',
    'count',
    'rate',
  ]);
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) invalid('考勤规则字段无效');
    if (numeric.has(key) || typeof item === 'number') {
      if (typeof item !== 'number' || !Number.isFinite(item) || item < 0 || item > 99999999.99)
        invalid(`考勤规则${key}必须是非负有效数值`);
      if (key === 'count' && !Number.isSafeInteger(item)) invalid('次数必须为非负整数');
      if (key === 'rate' && item > 1) invalid('费率必须介于0和1之间');
    } else if (key === 'cancel') {
      if (typeof item !== 'boolean') invalid('取消满勤标记必须为布尔值');
    } else if (!['string', 'boolean'].includes(typeof item)) {
      invalid(`考勤规则${key}必须是文本、数值或布尔值`);
    }
  }
  if (
    value.min_minutes !== undefined &&
    value.max_minutes !== undefined &&
    value.min_minutes > value.max_minutes
  ) {
    invalid('最短分钟数不能大于最长分钟数');
  }
  if (requireFields) {
    const fields = /^late_fine_tier[123]$/.test(ruleKey || '')
      ? ['min_minutes', 'max_minutes', 'fine']
      : {
          full_attendance_bonus: ['amount'],
          late_max_count: ['count'],
          late_cancel_allowance: ['cancel'],
          pension_personal_rate: ['rate'],
          housing_fund_personal_rate: ['rate'],
        }[ruleKey] || [];
    if (fields.some((field) => !Object.prototype.hasOwnProperty.call(value, field)))
      invalid('考勤规则缺少必需字段');
  }
  return { ...value };
}

module.exports = { attendanceRuleValue };
