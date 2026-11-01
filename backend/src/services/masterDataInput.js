function invalid(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}
function requiredText(value, label, max = 100) {
  const result = String(value ?? '').trim();
  if (!result || result.length > max) invalid(`${label}不能为空且不能超过${max}个字符`);
  return result;
}
function status(value) {
  const result = value === 'active' ? 1 : value === 'inactive' ? 0 : Number(value);
  if (value === null || value === '' || ![0, 1].includes(result)) invalid('启用状态无效');
  return result;
}
function paymentTerm(value, fallback = 30) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (typeof value === 'boolean' || !Number.isInteger(number) || number < 0 || number > 3650)
    invalid('账期须为0至3650的整数天数');
  return number;
}
function simpleInput(data = {}, create = false, { codeRequired = false } = {}) {
  const result = { ...data };
  if (create || data.name !== undefined) result.name = requiredText(data.name, '名称');
  if (codeRequired && (create || data.code !== undefined))
    result.code = requiredText(data.code, '编码', 50);
  else if (data.code !== undefined) result.code = String(data.code ?? '').trim() || null;
  if (data.status !== undefined) result.status = status(data.status);
  else if (create) result.status = 1;
  return result;
}
const MATERIAL_FIELDS = new Set([
  'code',
  'name',
  'specs',
  'status',
  'remark',
  'category_id',
  'product_category_id',
  'unit_id',
  'material_source_id',
  'inspection_method_id',
  'supplier_id',
  'location_id',
  'production_group_id',
  'manager_id',
  'safety_stock',
  'min_stock',
  'max_stock',
  'material_type',
  'material',
  'drawing_no',
  'color_code',
  'location_detail',
  'price',
  'cost_price',
  'tax_rate',
  'location_name',
]);
function materialInput(input = {}, create = false) {
  const result = {};
  for (const [key, value] of Object.entries(input)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) invalid(`非法字段名: ${key}`);
    if (MATERIAL_FIELDS.has(key) && value !== undefined) result[key] = value === '' ? null : value;
  }
  for (const field of ['code', 'name'])
    if (create || Object.hasOwn(result, field))
      result[field] = requiredText(
        result[field],
        field === 'code' ? '物料编码' : '物料名称',
        field === 'code' ? 50 : 100
      );
  if (result.status !== undefined) result.status = status(result.status);
  for (const field of [...MATERIAL_FIELDS].filter((key) => key.endsWith('_id'))) {
    if (
      result[field] != null &&
      (!Number.isSafeInteger(Number(result[field])) || Number(result[field]) <= 0)
    )
      invalid('请选择有效的基础资料');
  }
  for (const field of [
    'safety_stock',
    'min_stock',
    'max_stock',
    'price',
    'cost_price',
    'tax_rate',
  ]) {
    if (result[field] != null) {
      const number = Number(result[field]);
      if (
        typeof result[field] === 'boolean' ||
        !Number.isFinite(number) ||
        number < 0 ||
        number > (field === 'tax_rate' ? 1 : 99999999999)
      )
        invalid('库存、价格或税率超出有效范围');
      result[field] = number;
    }
  }
  if (!Object.keys(result).length) invalid('没有可保存的有效物料字段');
  return result;
}
module.exports = { invalid, requiredText, status, paymentTerm, simpleInput, materialInput };
