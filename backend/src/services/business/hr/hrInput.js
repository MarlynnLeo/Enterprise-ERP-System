const { mapKeysToSnake } = require('../../../utils/fieldMap');

const invalid = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  throw error;
};
const dateIsValid = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  new Date(value).toISOString().slice(0, 10) === value;
const validPeriod = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(value || ''));
const nonNegative = (value, label, maximum = 99999999.99) => {
  if (value === null || value === '' || typeof value === 'boolean')
    invalid(`${label}必须为有效数值`);
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > maximum) invalid(`${label}超出有效范围`);
  return number;
};
const positiveId = (value, label) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) invalid(`请选择有效的${label}`);
  return number;
};

function employeeInput(body, { create = false } = {}) {
  const data = mapKeysToSnake(body || {});
  const result = {};
  for (const [field, label, max] of [
    ['employee_no', '工号', 50],
    ['name', '姓名', 100],
  ]) {
    if (data[field] !== undefined || create) {
      const text = String(data[field] ?? '').trim();
      if (!text || text.length > max) invalid(`${label}不能为空且不能超过${max}个字符`);
      if (field !== 'employee_no' || create) result[field] = text;
    }
  }
  for (const [field, label] of [
    ['department_id', '部门'],
    ['user_id', '系统用户'],
  ]) {
    if (data[field] !== undefined)
      result[field] =
        data[field] === null || data[field] === '' ? null : positiveId(data[field], label);
  }
  if (data.id_card !== undefined) {
    result.id_card = String(data.id_card || '').trim() || null;
    if (result.id_card?.length > 50) invalid('身份证号不能超过50个字符');
  }
  for (const field of ['join_date', 'leave_date']) {
    if (data[field] !== undefined) {
      if (data[field] && !dateIsValid(String(data[field]))) invalid('请填写有效的入职或离职日期');
      result[field] = data[field] || null;
    }
  }
  if (result.join_date && result.leave_date && result.leave_date < result.join_date)
    invalid('离职日期不能早于入职日期');
  for (const [field, label] of Object.entries({
    base_salary: '基本工资',
    split_base_salary: '拆分基数',
    position_allowance: '职位补贴',
    housing_allowance: '住房补贴',
    meal_allowance: '餐补',
    overtime_rate: '加班时薪',
  })) {
    if (data[field] !== undefined) result[field] = nonNegative(data[field], label);
  }
  if (data.employment_status !== undefined) {
    const status = data.employment_status === 'resigned' ? 'left' : data.employment_status;
    if (!['active', 'left', 'probation'].includes(status)) invalid('员工状态无效');
    result.employment_status = status;
  }
  if (data.insurance_type !== undefined) {
    const aliases = {
      有社保有公积金: '有社有公',
      有社保无公积金: '有社无公',
      无社保无公积金: '无社无公',
    };
    const type = aliases[data.insurance_type] || data.insurance_type;
    if (!['有社有公', '有社无公', '无社无公'].includes(type)) invalid('社保公积金类型无效');
    result.insurance_type = type;
  }
  return result;
}

function attendanceInput(body) {
  const input = mapKeysToSnake(body || {});
  if (!validPeriod(input.period)) invalid('请提供有效的考勤月份，格式 YYYY-MM');
  if (!Array.isArray(input.records) || input.records.length === 0 || input.records.length > 1000)
    invalid('请提供1至1000条考勤记录');
  const ids = new Set();
  const records = input.records.map((row) => {
    const record = { employee_id: positiveId(row?.employee_id, '员工') };
    if (ids.has(record.employee_id)) invalid('考勤记录包含重复员工');
    ids.add(record.employee_id);
    for (const [field, label, max] of [
      ['days_in_month', '计薪天数', 31],
      ['leave_days', '请假天数', 31],
      ['vacation_days', '休假天数', 31],
      ['overtime_hours', '加班小时', 999.99],
    ]) {
      record[field] = nonNegative(row[field], label, max);
    }
    if (record.days_in_month <= 0) invalid('计薪天数必须大于0');
    if (![true, false, 0, 1].includes(row.full_attendance)) invalid('全勤标记必须为布尔值');
    record.full_attendance = Boolean(row.full_attendance);
    record.remark = String(row.remark ?? '').trim();
    if (record.remark.length > 1000) invalid('考勤说明不能超过1000个字符');
    return record;
  });
  return { period: input.period, records };
}

module.exports = { employeeInput, attendanceInput, validPeriod, dateIsValid };
