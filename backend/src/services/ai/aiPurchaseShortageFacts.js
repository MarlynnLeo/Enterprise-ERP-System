'use strict';

const Decimal = require('decimal.js');
const Quantity = Decimal.clone({ precision: 80 });
const NUMBER = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:[eE][+-]?\\d+)?';
const UNIT_GROUPS = [
  ['米', 'm'],
  ['kg', '公斤', '千克'],
  ['个', '個', '件', '只', '台', '臺', 'pcs'],
];
const COMMON_UNITS = [
  '毫米',
  '厘米',
  '立方米',
  '平方米',
  '公斤',
  '千克',
  '克',
  '吨',
  '噸',
  '箱',
  '盒',
  '包',
  '袋',
  '卷',
  '套',
  '组',
  '組',
  '桶',
  '瓶',
  '升',
  '根',
];
const SAFETY_TARGET =
  /(?:补足|補足|补齐|補齊|补到|補到|补至|補至)\s*(?:到|至)?\s*(?:安全库存|安全庫存|最低库存|最低庫存)/u;
const reject = (code, message, materialCode) => ({
  success: false,
  code,
  message,
  ...(materialCode ? { materialCode } : {}),
});
const text = (value) => (typeof value === 'string' ? value.trim().normalize('NFKC') : '');
const unitKey = (value) => {
  const normalized = text(value).toLowerCase();
  return UNIT_GROUPS.find((group) => group.includes(normalized))?.[0] || normalized;
};
const decimal = (value) => {
  if (
    !['string', 'number'].includes(typeof value) ||
    !new RegExp(`^${NUMBER}$`, 'u').test(String(value).trim())
  )
    return null;
  const parsed = new Quantity(value);
  return parsed.isFinite() ? parsed : null;
};
const integer = (value) => {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

function getRows(result) {
  const data = result?.data ?? result;
  const rows = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : data?.items;
  if (
    !Array.isArray(rows) ||
    rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row))
  ) {
    return reject('STOCK_DATA_INVALID', '库存查询未返回有效的物料明细，不能计算请购缺口');
  }
  const page = result?.pagination ?? data?.pagination ?? data;
  const total = integer(page?.total);
  const pageNumber = integer(page?.page);
  const pageSize = integer(page?.pageSize);
  if (total === null || !pageNumber || !pageSize) {
    return reject(
      'STOCK_PAGINATION_INVALID',
      '库存查询缺少有效的总条数、页码或每页条数，请获取完整库存结果'
    );
  }
  const expectedPages = Math.ceil(total / pageSize);
  if (page.totalPages !== undefined && integer(page.totalPages) !== expectedPages) {
    return reject('STOCK_PAGINATION_INVALID', '库存查询分页信息不一致，不能确认库存结果完整');
  }
  if (pageNumber !== 1 || expectedPages > 1 || total > rows.length) {
    return reject(
      'STOCK_PAGE_INCOMPLETE',
      `库存查询仅返回第${pageNumber}页的${rows.length}条明细（共${total}条），请获取完整库存结果后计算缺口`
    );
  }
  if (total !== rows.length || rows.length > pageSize) {
    return reject(
      'STOCK_PAGINATION_INVALID',
      '库存查询总条数与返回明细不一致，不能确认库存结果完整'
    );
  }
  return { rows };
}

function readUnit(value, stockUnits) {
  const trimmed = value.trimStart();
  const leading = value.length - trimmed.length;
  if (
    !trimmed ||
    /^[，,。.;；\n!?！？()（）]/u.test(trimmed) ||
    /^(?:的(?:需求|用量)|然后|然後|不足|不够|不夠|补|補|请购|請購|采购|採購|就|再|先|帮我|幫我|麻烦|麻煩|并|並|生成|创建|創建)/u.test(
      trimmed
    )
  ) {
    return { unit: '', consumed: 0 };
  }
  const english = /^[A-Za-z]+(?:\/[A-Za-z\p{Script=Han}]+)?/u.exec(trimmed);
  if (english) return { unit: english[0], consumed: leading + english[0].length };
  const known = [...new Set([...UNIT_GROUPS.flat(), ...COMMON_UNITS, ...stockUnits])]
    .filter(Boolean)
    .sort((left, right) => right.length - left.length)
    .find((unit) => trimmed.startsWith(unit));
  if (known) {
    const compound = /^\/[A-Za-z\p{Script=Han}]+/u.exec(trimmed.slice(known.length));
    const unit = known + (compound?.[0] || '');
    return { unit, consumed: leading + unit.length };
  }
  const unknown = /^[\p{Script=Han}]+/u.exec(trimmed);
  return { unit: unknown?.[0] || '', consumed: leading + (unknown?.[0].length || 0) };
}

function extractDemand(prompt, stockUnits) {
  if (!prompt)
    return reject('DEMAND_QUANTITY_REQUIRED', '请在原始请求中明确唯一的需求数量，例如“需求20米”');
  const candidates = [];
  const labels = SAFETY_TARGET.test(prompt)
    ? '(?:需求(?:数量|量)?|需要(?:数量)?|需用|用量|安全库存|安全庫存|最低库存|最低庫存)'
    : '(?:需求(?:数量|量)?|需要(?:数量)?|需用|用量)';
  const prefix = new RegExp(`${labels}\\s*(?:为|為|是|到|至|[:=])?\\s*(${NUMBER})(?![\\d.])`, 'gu');
  for (const match of prompt.matchAll(prefix)) {
    const remainder = prompt.slice(match.index + match[0].length);
    const parsedUnit = readUnit(remainder, stockUnits);
    const tail = remainder.slice(parsedUnit.consumed);
    const range = new RegExp(`^\\s*(?:[-~～—/]|到|至|或|和|及|与|與|、)\\s*${NUMBER}`, 'u');
    const isRange = range.test(tail) || range.test(remainder);
    candidates.push({
      value: match[1],
      unit: parsedUnit.unit,
      start: match.index,
      end: match.index + match[0].length + parsedUnit.consumed,
      isRange,
    });
  }
  const suffix = new RegExp(
    `(?:按照|按|根据|根據|依照)\\s*(${NUMBER})(?![\\d.])\\s*([^，,。;；\\n]*?)\\s*(?:的)?需求`,
    'gu'
  );
  for (const match of prompt.matchAll(suffix)) {
    const rawUnit = match[2].trim().replace(/的$/u, '').trim();
    candidates.push({
      value: match[1],
      unit: rawUnit,
      start: match.index,
      end: match.index + match[0].length,
      isRange: /\d/u.test(rawUnit),
    });
  }
  if (!candidates.length && SAFETY_TARGET.test(prompt)) return { safetyStock: true, demand: null };
  if (candidates.length !== 1 || candidates.some((candidate) => candidate.isRange)) {
    return reject(
      candidates.length ? 'DEMAND_QUANTITY_AMBIGUOUS' : 'DEMAND_QUANTITY_REQUIRED',
      candidates.length
        ? '原始请求包含多个需求数量或数量范围，请明确本次唯一的物料和需求数量'
        : '原始请求没有明确的需求数量，不能使用型号数字或模型备注推算请购量'
    );
  }
  const demand = candidates[0];
  const required = decimal(demand.value);
  if (!required || required.lt(0))
    return reject('DEMAND_QUANTITY_INVALID', '需求数量必须为有效的非负数');
  if (
    /(?:不|不要|无需|無需|别|別)\s*$/u.test(prompt.slice(0, demand.start)) ||
    new RegExp(`(?:改为|改為|改成|调整为|調整為)\\s*${NUMBER}`, 'u').test(prompt)
  ) {
    return reject(
      'DEMAND_QUANTITY_AMBIGUOUS',
      '原始请求包含否定或修改数量，请重新明确当前唯一的需求数量'
    );
  }
  return { demand, required };
}

function materialCode(row) {
  const value = row.materialCode ?? row.code;
  return typeof value === 'string'
    ? value.trim()
    : Number.isSafeInteger(value) && value >= 0
      ? String(value)
      : '';
}

function selectMaterial(prompt, rows, demand) {
  if (
    rows.some(
      (row) =>
        row.materialCode !== undefined &&
        row.code !== undefined &&
        String(row.materialCode) !== String(row.code)
    )
  ) {
    return reject('STOCK_MATERIAL_AMBIGUOUS', '库存记录的编码字段不一致，不能唯一确认请购物料');
  }
  const codes = new Set(rows.map(materialCode));
  if (codes.has(''))
    return reject('STOCK_MATERIAL_CODE_MISSING', '库存明细缺少完整物料编码，不能确认请购对象');
  if (!codes.size)
    return reject(
      'STOCK_MATERIAL_NOT_FOUND',
      '完整库存查询没有物料明细，不能将未查到的物料假定为零库存'
    );
  const explicit = [
    ...prompt.matchAll(
      /(?:物料编码|物料編碼|编码|編碼|料号|料號)\s*(?:为|為|是|[:=])?\s*[“「『"']?([A-Za-z0-9][A-Za-z0-9_./-]*)/gu
    ),
  ].map((match) => match[1]);
  const explicitCodes = [...new Set(explicit)];
  if (explicitCodes.length > 1)
    return reject('STOCK_MATERIAL_AMBIGUOUS', '原始请求包含多个完整物料编码，请明确本次请购对象');
  if (explicitCodes.length === 1)
    return codes.has(explicitCodes[0])
      ? { code: explicitCodes[0] }
      : reject(
          'STOCK_MATERIAL_NOT_FOUND',
          `完整库存结果没有指定编码“${explicitCodes[0]}”，不能使用前缀或其他型号替代`,
          explicitCodes[0]
        );
  const mentioned = [...codes].filter((code) => {
    const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matcher = new RegExp(`(?<![A-Za-z0-9_./-])${escaped}(?![A-Za-z0-9_./-])`, 'gu');
    return [...prompt.matchAll(matcher)].some(
      (match) => !demand || match.index < demand.start || match.index >= demand.end
    );
  });
  if (mentioned.length === 1) return { code: mentioned[0] };
  if (mentioned.length > 1 || codes.size > 1)
    return reject(
      'STOCK_MATERIAL_AMBIGUOUS',
      '库存结果包含多个物料编码且没有唯一指向，请明确完整物料编码'
    );
  return { code: [...codes][0] };
}

function emptyStockReference(options) {
  const reference = options?.referenceMaterial;
  if (!reference || typeof reference !== 'object' || Array.isArray(reference))
    return reject(
      'INVENTORY_REFERENCE_REQUIRED',
      '完整库存页没有余额记录，请先核实唯一的完整物料编码和计量单位，不能直接假定任意物料为零库存'
    );
  const code = reference.materialCode ?? reference.code;
  if (
    typeof code !== 'string' ||
    !code ||
    code !== code.trim() ||
    typeof options.queryKeyword !== 'string' ||
    options.queryKeyword !== code
  )
    return reject(
      'INVENTORY_REFERENCE_INVALID',
      '零库存核验必须使用与已核实物料完全相同的完整编码，不能使用型号、名称或编码前缀'
    );
  if (
    reference.materialCode !== undefined &&
    reference.code !== undefined &&
    String(reference.materialCode) !== String(reference.code)
  )
    return reject(
      'INVENTORY_REFERENCE_INVALID',
      '已核实物料包含不一致的编码字段，不能确认零库存身份'
    );
  const unit = text(reference.unit) || text(reference.unitName);
  if (
    !unit ||
    (text(reference.unit) &&
      text(reference.unitName) &&
      unitKey(reference.unit) !== unitKey(reference.unitName))
  )
    return reject(
      'INVENTORY_REFERENCE_INVALID',
      '已核实物料缺少一致有效的计量单位，不能据此计算零库存缺口',
      code
    );
  return { row: { materialCode: code, unit, quantity: 0 } };
}

function safetyStockQuantity(prompt, rows, code) {
  const matched = SAFETY_TARGET.exec(prompt);
  if (!matched || /(?:不|不要|无需|無需|别|別)\s*$/u.test(prompt.slice(0, matched.index)))
    return reject(
      'DEMAND_QUANTITY_AMBIGUOUS',
      '请明确是否按当前物料的安全库存或最低库存补足',
      code
    );
  const targets = rows.map((row) => decimal(row.minStock));
  if (targets.some((target) => !target || target.lt(0)))
    return reject(
      'SAFETY_STOCK_TARGET_MISSING',
      '当前物料没有有效的最低库存目标，请明确需求数量或维护最低库存',
      code
    );
  if (targets.some((target) => !target.eq(targets[0])))
    return reject(
      'SAFETY_STOCK_TARGET_AMBIGUOUS',
      '同一物料的库存记录包含不同最低库存目标，不能据此自动请购',
      code
    );
  return { required: targets[0] };
}

/**
 * Derive a purchase shortage from the original demand and complete stock results.
 * The caller supplies referenceMaterial from a successful, complete query_materials
 * result after verifying one exact code and its unit. This helper only validates
 * the supplied facts; authorization and business writes remain with the caller.
 */
function derivePurchaseShortageFacts(userPrompt, inventoryResult, options = {}) {
  if ([false, 0].includes(inventoryResult?.success))
    return reject('STOCK_QUERY_FAILED', '库存查询未成功，不能据此计算请购缺口');
  const loaded = getRows(inventoryResult);
  if (!loaded.rows) return loaded;
  let emptyReference = false;
  if (!loaded.rows.length) {
    const verified = emptyStockReference(options);
    if (!verified.row) return verified;
    loaded.rows = [verified.row];
    emptyReference = true;
  }
  const prompt = text(userPrompt);
  const extracted = extractDemand(
    prompt,
    loaded.rows.flatMap((row) => [text(row.unit), text(row.unitName)])
  );
  if (extracted.success === false) return extracted;
  const identities = loaded.rows
    .map((row) => row.id)
    .filter((id) => id !== undefined && id !== null && id !== '')
    .map(String);
  if (new Set(identities).size !== identities.length)
    return reject('STOCK_ROWS_DUPLICATED', '库存明细包含重复记录，不能确认完整库存数量');
  const selected = selectMaterial(prompt, loaded.rows, extracted.demand);
  if (selected.success === false) return selected;
  const rows = loaded.rows.filter((row) => materialCode(row) === selected.code);
  let stock = new Quantity(0);
  let unit = '';
  let usedAvailable = false;
  for (const row of rows) {
    const rawUnit = text(row.unit) || text(row.unitName);
    if (!rawUnit)
      return reject(
        'STOCK_UNIT_MISSING',
        '库存物料缺少计量单位，不能核对需求与库存数量',
        selected.code
      );
    if (text(row.unit) && text(row.unitName) && unitKey(row.unit) !== unitKey(row.unitName))
      return reject(
        'STOCK_UNIT_MISMATCH',
        '同一库存记录的单位字段不一致，请核对计量单位',
        selected.code
      );
    if (unit && unitKey(unit) !== unitKey(rawUnit))
      return reject(
        'STOCK_UNIT_MISMATCH',
        '同一物料的库存记录使用不同计量单位，不能直接汇总',
        selected.code
      );
    unit ||= rawUnit;
    const hasAvailable = row.availableQuantity !== undefined && row.availableQuantity !== null;
    const rawQuantity = hasAvailable ? row.availableQuantity : row.quantity;
    if (rawQuantity === undefined || rawQuantity === null)
      return reject(
        'STOCK_QUANTITY_MISSING',
        '库存明细缺少可用数量和库存数量，不能假定库存为零',
        selected.code
      );
    const quantity = decimal(rawQuantity);
    if (!quantity)
      return reject(
        'STOCK_QUANTITY_INVALID',
        '库存数量必须为有效数值，不能按零库存处理',
        selected.code
      );
    stock = stock.plus(quantity);
    usedAvailable ||= hasAvailable;
  }
  if (extracted.demand?.unit && unitKey(extracted.demand.unit) !== unitKey(unit))
    return reject(
      'DEMAND_UNIT_MISMATCH',
      `需求单位“${extracted.demand.unit}”与库存单位“${unit}”不一致，不自动换算包装或计量倍率`,
      selected.code
    );
  const target = extracted.safetyStock
    ? safetyStockQuantity(prompt, rows, selected.code)
    : extracted;
  if (!target.required) return target;
  const required = target.required;
  const shortage = Quantity.max(required.minus(stock), 0).toDecimalPlaces(2, Decimal.ROUND_CEIL);
  if (
    required.gt(Number.MAX_SAFE_INTEGER) ||
    stock.abs().gt(Number.MAX_SAFE_INTEGER) ||
    shortage.gt('99999999.99')
  )
    return reject(
      'SHORTAGE_QUANTITY_OUT_OF_RANGE',
      '需求或缺口数量超出可安全保存的请购数量范围，请拆分并核对需求',
      selected.code
    );
  return {
    success: true,
    materialCode: selected.code,
    unit,
    requiredQuantity: required.toNumber(),
    stockQuantity: stock.toNumber(),
    shortageQuantity: shortage.toNumber(),
    note: shortage.eq(0)
      ? '当前授权查询范围的账面库存已满足明确目标，缺口为0，不应生成请购。'
      : `${emptyReference ? '当前授权查询范围没有库存余额记录，依据已核实的唯一完整编码按账面库存0计算。' : `依据当前授权查询范围的账面库存计算${usedAvailable ? '，优先采用查询返回的可用数量' : ''}。`}按${extracted.safetyStock ? '明确的最低库存目标' : '原始明确需求'}减库存得出缺口，并按请购两位小数向上取整。`,
  };
}

module.exports = { derivePurchaseShortageFacts };
