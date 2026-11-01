const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { dateIsValid } = require('./hrInput');

function invalid(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}
function text(value, label, max = 100, required = false) {
  const result = String(value ?? '').trim();
  if ((required && !result) || result.length > max)
    invalid(`${label}不能为空且不能超过${max}个字符`);
  return result;
}
function number(value, label, { optional = false, min = 0, max = 100 } = {}) {
  if (value === '' || value === null || value === undefined) {
    if (optional) return null;
    invalid(`请填写${label}`);
  }
  const result = Number(value);
  if (typeof value === 'boolean' || !Number.isFinite(result) || result < min || result > max)
    invalid(`${label}超出有效范围`);
  return result;
}
function positiveId(value, label) {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) invalid(`请选择有效的${label}`);
  return result;
}
function indicatorInput(body, create) {
  const data = mapKeysToSnake(body || {});
  const result = {
    name: text(data.name, '指标名称', 100, true),
    category: data.category || 'other',
    description: text(data.description, '指标描述', 10000),
    unit: text(data.unit, '计量单位', 20),
    target_value: number(data.target_value, '目标值', {
      optional: true,
      min: -99999999999,
      max: 99999999999,
    }),
    weight: number(data.weight ?? 0, '权重'),
    scoring_method: data.scoring_method || 'manual',
    formula: text(data.formula, '评分公式', 10000),
    is_active: data.is_active === undefined ? 1 : Number(data.is_active),
  };
  if (create) result.code = text(data.code, '指标编码', 50, true);
  if (
    !['work_quality', 'work_quantity', 'work_attitude', 'skill', 'other'].includes(result.category)
  )
    invalid('指标分类无效');
  if (!['manual', 'auto', 'formula'].includes(result.scoring_method)) invalid('评分方式无效');
  if (![0, 1].includes(result.is_active)) invalid('启用状态无效');
  return result;
}
function periodInput(body) {
  const data = mapKeysToSnake(body || {});
  const result = {
    name: text(data.name, '周期名称', 100, true),
    type: data.type || 'quarterly',
    start_date: data.start_date,
    end_date: data.end_date,
  };
  if (!['monthly', 'quarterly', 'semi_annual', 'annual'].includes(result.type))
    invalid('周期类型无效');
  if (
    !dateIsValid(result.start_date) ||
    !dateIsValid(result.end_date) ||
    result.end_date < result.start_date
  )
    invalid('请填写有效且先后顺序正确的起止日期');
  return result;
}
function evaluationInput(body, userId) {
  const data = mapKeysToSnake(body || {});
  const result = {
    period_id: positiveId(data.period_id, '考核周期'),
    employee_id: positiveId(data.employee_id, '员工'),
    evaluator_id: positiveId(data.evaluator_id || userId, '考核人'),
  };
  if (!Array.isArray(data.items) || !data.items.length || data.items.length > 100)
    invalid('请选择1至100个考核指标');
  result.items = data.items.map((item) => ({
    indicator_id: positiveId(item.indicator_id, '考核指标'),
    weight: item.weight === undefined ? undefined : number(item.weight, '权重'),
  }));
  if (new Set(result.items.map((item) => item.indicator_id)).size !== result.items.length)
    invalid('考核指标不能重复');
  return result;
}
function scoreInput(body) {
  const data = mapKeysToSnake(body || {});
  if (data.status && data.status !== 'completed') invalid('评分保存后状态须为已完成');
  if (!['S', 'A', 'B', 'C', 'D'].includes(data.grade)) invalid('请选择有效的绩效等级');
  if (!Array.isArray(data.items) || data.items.length > 100) invalid('考核明细无效');
  const items = data.items.map((item) => ({
    id: positiveId(item.id, '考核明细'),
    final_score: number(item.final_score, '最终评分'),
    self_score: number(item.self_score, '自评分', { optional: true }),
    manager_score: number(item.manager_score, '主管评分', { optional: true }),
    actual_value: number(item.actual_value, '实际值', {
      optional: true,
      min: -99999999999,
      max: 99999999999,
    }),
    remark: text(item.remark, '指标备注', 10000),
  }));
  if (new Set(items.map((item) => item.id)).size !== items.length) invalid('考核明细不能重复');
  return {
    items,
    grade: data.grade,
    total_score: number(data.total_score, '总分'),
    evaluator_comment: text(data.evaluator_comment, '考核评语', 10000),
  };
}

module.exports = { invalid, positiveId, indicatorInput, periodInput, evaluationInput, scoreInput };
