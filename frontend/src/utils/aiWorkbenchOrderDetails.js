import { purchaseApi } from '@/api/purchase';
import { salesApi } from '@/api/sales';
import { parseDataObject } from '@/utils/responseParser';
import { requireWorkbenchRevision } from '@/utils/workbenchRevision';

const definitions = {
  'purchase-requisition': {
    label: '采购申请',
    permission: 'purchase:requisitions:update',
    date: 'requestDate',
    number: ['requisitionNumber', 'requisitionNo'],
    items: 'materials',
    statuses: ['draft', 'submitted', 'pending', 'approved', 'rejected'],
    load: (id) => purchaseApi.getRequisition(id),
    save: (id, data) => purchaseApi.updateRequisition(id, data),
  },
  'purchase-order': {
    label: '采购订单',
    permission: 'purchase:orders:update',
    date: 'orderDate',
    number: ['orderNo', 'orderNumber'],
    party: 'supplierId',
    items: 'items',
    statuses: ['draft'],
    load: (id) => purchaseApi.getOrder(id),
    save: (id, data) => purchaseApi.updateOrder(id, data),
  },
  'sales-order': {
    label: '销售订单',
    permission: 'sales:orders:update',
    date: 'orderDate',
    number: ['orderNo', 'orderNumber'],
    party: 'customerId',
    items: 'items',
    statuses: [
      'draft',
      'pending',
      'confirmed',
      'ready_to_ship',
      'shortage',
      'in_production',
      'in_procurement',
    ],
    load: (id) => salesApi.getOrderDetails(id),
    save: (id, data) => salesApi.updateOrder(id, data),
  },
};

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const clone = (value) => JSON.parse(JSON.stringify(value));
const field = (value, key) =>
  object(value) && Object.hasOwn(value, key)
    ? value[key]
    : value?.[key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)];
const flag = (value) => [true, 1, '1', 'true'].includes(value);
const validId = (value) =>
  ['string', 'number'].includes(typeof value) &&
  String(value).trim() !== '' &&
  Number.isSafeInteger(Number(value)) &&
  Number(value) > 0;
const fail = (message, code = 'WORKBENCH_ORDER_VALIDATION') => {
  throw Object.assign(new Error(message), { code });
};
const definition = (kind) => definitions[kind] || fail('暂不支持编辑此业务明细');

export const workbenchOrderLabel = (kind) => definitions[kind]?.label || '单据';
export const workbenchOrderPermission = (kind) => definitions[kind]?.permission || '';

// Blank or masked financial values remain unknown instead of becoming zero.
export function workbenchOrderNumber(value) {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return null;
  const normalized = String(value).trim().replace(/,/g, '');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return null;
  const result = Number(normalized);
  return Number.isFinite(result) ? result : null;
}

export function workbenchOrderTaxRate(value, fallback = 0.13) {
  const number = workbenchOrderNumber(typeof value === 'string' ? value.replace(/%$/, '') : value);
  const rate = number === null ? fallback : number > 1 ? number / 100 : number;
  return Number.isFinite(rate) ? Number(rate.toFixed(6)) : null;
}

export function workbenchOrderItems(kind, record) {
  const key = definitions[kind]?.items;
  const values =
    key && (record?.[key] ?? (kind === 'purchase-requisition' ? record?.items : undefined));
  if (!Array.isArray(values)) return [];
  return values.filter(object).map((item) => ({
    ...item,
    materialId: field(item, 'materialId'),
    materialCode: field(item, 'materialCode') ?? item.code ?? '',
    materialName: field(item, 'materialName') ?? item.name ?? '',
    specification: item.specification ?? item.specs ?? '',
    unit: item.unit ?? field(item, 'unitName') ?? '',
    unitId: field(item, 'unitId') ?? null,
    quantity: item.quantity ?? '',
    ...(kind === 'purchase-requisition'
      ? {}
      : {
          price: Object.hasOwn(item, 'price') ? item.price : (field(item, 'unitPrice') ?? null),
          unitPrice:
            Object.hasOwn(item, 'unitPrice') || Object.hasOwn(item, 'unit_price')
              ? field(item, 'unitPrice')
              : (item.price ?? null),
          taxRate: field(item, 'taxRate') ?? field(item, 'taxPercent'),
        }),
  }));
}

export function canEditWorkbenchOrder(kind, record) {
  const config = definitions[kind];
  if (!config || !object(record) || !validId(record.id) || !config.statuses.includes(record.status))
    return false;
  if (kind === 'purchase-requisition') {
    return !flag(field(record, 'isFullyOrdered')) && !flag(field(record, 'isPartiallyOrdered'));
  }
  return (
    kind !== 'sales-order' ||
    (!flag(field(record, 'isLocked')) && !flag(field(record, 'hasDraftOutbound')))
  );
}

export function assertCompleteWorkbenchOrder(kind, record, expectedId = record?.id) {
  const config = definition(kind);
  if (
    !object(record) ||
    !validId(record.id) ||
    !validId(expectedId) ||
    Number(record.id) !== Number(expectedId)
  ) {
    fail('单据身份不完整或目标已改变，请重新读取完整单据', 'WORKBENCH_ORDER_INCOMPLETE');
  }
  const date = field(record, config.date);
  const values =
    record[config.items] ?? (kind === 'purchase-requisition' ? record.items : undefined);
  if (
    !config.number.some((key) => String(field(record, key) ?? '').trim()) ||
    typeof record.status !== 'string' ||
    !record.status ||
    typeof date !== 'string' ||
    !date.trim() ||
    !Number.isFinite(Date.parse(date)) ||
    (config.party && field(record, config.party) === undefined) ||
    !Array.isArray(values)
  ) {
    fail('单据头或完整明细缺失，请重新读取完整单据', 'WORKBENCH_ORDER_INCOMPLETE');
  }
  const ids = new Set();
  for (const row of values) {
    const parentId = field(row, kind === 'purchase-requisition' ? 'requisitionId' : 'orderId');
    if (
      !object(row) ||
      !validId(row.id) ||
      ids.has(Number(row.id)) ||
      (parentId != null && Number(parentId) !== Number(record.id))
    ) {
      fail('原明细身份不完整或不属于当前单据，请重新读取', 'WORKBENCH_ORDER_INCOMPLETE');
    }
    ids.add(Number(row.id));
  }
  for (const key of ['detailsCount', 'itemsCount', 'materialsCount', 'totalItems']) {
    const count = field(record, key);
    if (count != null && workbenchOrderNumber(count) !== values.length) {
      fail('当前明细数量不完整，请重新读取完整单据', 'WORKBENCH_ORDER_INCOMPLETE');
    }
  }
  if (flag(record.truncated) || flag(record.resultTruncated) || flag(record.hasMore)) {
    fail('当前结果已截取，请重新读取完整单据', 'WORKBENCH_ORDER_INCOMPLETE');
  }
  requireWorkbenchRevision(record);
  return record;
}

export async function loadWorkbenchOrder(kind, id) {
  if (!validId(id)) fail('请选择有效单据', 'WORKBENCH_ORDER_INCOMPLETE');
  const record = parseDataObject(await definition(kind).load(Number(id)), { enableLog: false });
  assertCompleteWorkbenchOrder(kind, record, id);
  return record;
}

export function createWorkbenchOrderItem(kind, defaultTaxRate = 0.13) {
  definition(kind);
  return {
    materialId: null,
    materialCode: '',
    materialName: '',
    specification: '',
    unit: '',
    unitId: null,
    quantity: '',
    ...(kind === 'purchase-requisition'
      ? {}
      : { price: null, unitPrice: null, taxRate: defaultTaxRate }),
  };
}

// Decimal multiplication and half-up rounding match money.calculateLines on
// the server; summing cents avoids floating-point drift in document totals.
const MAX_CENTS = 999999999999999;
const MAX_CENTS_DIGITS = String(MAX_CENTS);
function decimalParts(value) {
  const [coefficient, exponent = '0'] = String(value).toLowerCase().split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  return {
    digits: (whole + fraction).replace(/^0+/, '') || '0',
    scale: fraction.length - Number(exponent),
  };
}
function multiplyDigits(first, second) {
  if (first === '0' || second === '0') return '0';
  const digits = Array(first.length + second.length).fill(0);
  for (let i = first.length - 1; i >= 0; i--) {
    for (let j = second.length - 1; j >= 0; j--) {
      const position = i + j + 1;
      const value = Number(first[i]) * Number(second[j]) + digits[position];
      digits[position] = value % 10;
      digits[position - 1] += Math.floor(value / 10);
    }
  }
  return digits.join('').replace(/^0+/, '') || '0';
}
function productCents(first, second) {
  const a = decimalParts(first);
  const b = decimalParts(second);
  let cents = multiplyDigits(a.digits, b.digits);
  if (cents === '0') return 0;
  const discarded = a.scale + b.scale - 2;
  let roundUp = false;
  if (discarded > 0) {
    const kept = cents.length - discarded;
    roundUp = kept >= 0 && cents[kept] >= '5';
    cents = kept > 0 ? cents.slice(0, kept) : '0';
  } else {
    cents += '0'.repeat(-discarded);
  }
  if (
    cents.length > MAX_CENTS_DIGITS.length ||
    (cents.length === MAX_CENTS_DIGITS.length && cents > MAX_CENTS_DIGITS)
  )
    return MAX_CENTS + 1;
  return Number(cents) + Number(roundUp);
}
const money = (cents) => Number(cents) / 100;

export function workbenchOrderAmounts(kind, rows, defaultTaxRate = 0.13) {
  if (kind === 'purchase-requisition')
    return { subtotal: null, taxAmount: null, totalAmount: null, lines: [] };
  let subtotal = 0;
  let tax = 0;
  const lines = rows.map((row) => {
    if (!object(row)) return null;
    const quantity = workbenchOrderNumber(row.quantity);
    const price = workbenchOrderNumber(kind === 'sales-order' ? row.unitPrice : row.price);
    const rate = workbenchOrderTaxRate(row.taxRate, defaultTaxRate);
    if (
      quantity === null ||
      quantity <= 0 ||
      price === null ||
      price < 0 ||
      rate === null ||
      rate < 0 ||
      rate > 1
    )
      return null;
    const amountCents = productCents(quantity, price);
    if (amountCents > MAX_CENTS) return null;
    const taxCents = productCents(money(amountCents), rate);
    if (taxCents > MAX_CENTS) return null;
    // Each addition stays below the safe integer limit, including overflow.
    subtotal = Math.min(MAX_CENTS + 1, subtotal + amountCents);
    tax = Math.min(MAX_CENTS + 1, tax + taxCents);
    return {
      quantity,
      price,
      taxRate: rate,
      amount: money(amountCents),
      taxAmount: money(taxCents),
    };
  });
  const invalid = lines.some((line) => line === null) || subtotal + tax > MAX_CENTS;
  return {
    subtotal: invalid ? null : money(subtotal),
    taxAmount: invalid ? null : money(tax),
    totalAmount: invalid ? null : money(subtotal + tax),
    lines,
  };
}

function synchronizeAliases(row, key, value) {
  row[key] = value;
  const snake = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  if (Object.hasOwn(row, snake)) row[snake] = value;
}

export function buildWorkbenchOrderPayload(kind, record, rows, options = {}) {
  assertCompleteWorkbenchOrder(kind, record, options.expectedId ?? record?.id);
  if (options.readonly || !canEditWorkbenchOrder(kind, record))
    fail('当前单据不可编辑', 'WORKBENCH_ORDER_READONLY');
  const config = definition(kind);
  if (config.party && !validId(field(record, config.party)))
    fail(`${config.label}的往来单位资料不完整`);
  if (!Array.isArray(rows) || !rows.length) fail('请至少保留一项明细');
  const original = new Map(workbenchOrderItems(kind, record).map((row) => [Number(row.id), row]));
  const seen = new Set();
  const defaultTaxRate = workbenchOrderTaxRate(
    field(record, 'taxRate'),
    options.defaultTaxRate ?? 0.13
  );
  const amounts = workbenchOrderAmounts(kind, rows, defaultTaxRate);
  const items = rows.map((row, index) => {
    if (!object(row)) fail(`第 ${index + 1} 行明细无效`);
    const existing = row.id !== undefined && row.id !== null && row.id !== '';
    if (
      existing &&
      (!validId(row.id) || !original.has(Number(row.id)) || seen.has(Number(row.id)))
    ) {
      fail(`第 ${index + 1} 行明细身份已改变`, 'WORKBENCH_ORDER_IDENTITY');
    }
    if (existing) seen.add(Number(row.id));
    const result = clone({ ...(existing ? original.get(Number(row.id)) : {}), ...row });
    delete result._workbenchKey;
    delete result._resolvedMaterialDisplay;
    delete result.materialDisplay;
    if (!existing) delete result.id;
    else result.id = original.get(Number(row.id)).id;
    const materialId = field(row, 'materialId');
    if (!validId(materialId)) fail(`第 ${index + 1} 行请选择有效物料`);
    const quantity = workbenchOrderNumber(row.quantity);
    if (
      quantity === null ||
      quantity <= 0 ||
      (kind === 'sales-order' && !Number.isSafeInteger(quantity))
    ) {
      fail(`第 ${index + 1} 行数量必须为${kind === 'sales-order' ? '正整数' : '有效的正数'}`);
    }
    synchronizeAliases(result, 'materialId', materialId);
    synchronizeAliases(result, 'quantity', quantity);
    for (const key of ['materialCode', 'materialName', 'unitId'])
      synchronizeAliases(result, key, field(result, key));
    if (kind !== 'purchase-requisition') {
      const price = workbenchOrderNumber(kind === 'sales-order' ? row.unitPrice : row.price);
      if (price === null || price < 0 || (kind === 'purchase-order' && price === 0)) {
        fail(
          `第 ${index + 1} 行${kind === 'purchase-order' ? '采购单价必须大于0' : '销售单价必须为有效的非负数'}`
        );
      }
      const line = amounts.lines[index];
      if (!line || amounts.totalAmount === null) fail('数量、单价、税率或金额无效，请检查明细');
      result.price = line.price;
      synchronizeAliases(result, 'unitPrice', line.price);
      synchronizeAliases(result, 'taxRate', line.taxRate);
      synchronizeAliases(result, 'taxPercent', line.taxRate);
      synchronizeAliases(result, 'taxAmount', line.taxAmount);
      synchronizeAliases(result, 'totalPrice', line.amount);
      result.amount = line.amount;
      if (Object.hasOwn(result, 'total_amount'))
        result.total_amount = Number((line.amount + line.taxAmount).toFixed(2));
    }
    return result;
  });
  const payload = clone(record);
  payload.workbenchRevision = requireWorkbenchRevision(record);
  delete payload.workbench_revision;
  payload[config.items] = items;
  for (const key of ['items', 'materials', 'orderItems', 'materialItems']) {
    if (Array.isArray(payload[key])) payload[key] = items;
  }
  for (const key of ['detailsCount', 'itemsCount', 'materialsCount', 'totalItems']) {
    if (field(payload, key) != null) synchronizeAliases(payload, key, items.length);
  }
  if (kind !== 'purchase-requisition') {
    for (const key of ['subtotal', 'taxAmount', 'totalAmount'])
      synchronizeAliases(payload, key, amounts[key]);
  }
  // Workflow side effects stay in the existing server edit rules.
  delete payload.shouldGeneratePlans;
  delete payload.should_generate_plans;
  return payload;
}

export async function saveWorkbenchOrder(kind, record, rows, options = {}) {
  const payload = buildWorkbenchOrderPayload(kind, record, rows, options);
  const response = await definition(kind).save(Number(record.id), payload);
  if (response?.success === false || response?.data?.success === false) {
    const outcome = response?.data?.success === false ? response.data : response;
    fail(outcome.message || '保存明细失败', outcome.code || 'WORKBENCH_ORDER_SAVE_FAILED');
  }
  return parseDataObject(response, { enableLog: false });
}
