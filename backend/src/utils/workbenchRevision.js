'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const Decimal = require('decimal.js');

// GET and PUT must supply a complete persisted snapshot, before lookup fields,
// display names or price masking replace any database value. Extend these
// whitelists when a table gains business columns: detail replacement deletes
// the entire old row, including tracking/source fields omitted by its INSERT.
const RevisionDecimal = Decimal.clone({ precision: 50 });
const CONFLICT_MESSAGE = '单据已被更新，当前编辑内容仍保留，请重新读取最新明细后再保存。';

function invalidSnapshot(message) {
  return Object.assign(new TypeError(message), {
    code: 'WORKBENCH_REVISION_INVALID_SNAPSHOT',
  });
}

function conflict() {
  return Object.assign(new Error(CONFLICT_MESSAGE), {
    code: 'WORKBENCH_EDIT_CONFLICT',
    status: 409,
    statusCode: 409,
  });
}

const snake = (key) => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
function read(record, keys) {
  for (const key of keys) {
    for (const variant of new Set([snake(key), key])) {
      if (Object.hasOwn(record, variant) && record[variant] !== undefined) return record[variant];
    }
  }
  return undefined;
}

function numeric(value, fallback = null) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!['number', 'string', 'bigint'].includes(typeof value) && !Decimal.isDecimal(value)) {
    throw invalidSnapshot('业务快照包含无效数值');
  }
  try {
    const result = new RevisionDecimal(typeof value === 'bigint' ? String(value) : value);
    if (!result.isFinite()) throw invalidSnapshot('业务快照包含非有限数值');
    return result.isZero() ? '0' : result.toFixed();
  } catch (error) {
    if (error.code === 'WORKBENCH_REVISION_INVALID_SNAPSHOT') throw error;
    throw invalidSnapshot('业务快照包含无法解析的数值');
  }
}

function identity(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    throw invalidSnapshot('业务快照编号精度无效');
  }
  const result = numeric(value);
  if (!result || !/^\d+$/.test(result) || result === '0') {
    throw invalidSnapshot('业务快照缺少真实持久编号');
  }
  return result;
}

function nullableId(value) {
  const result = numeric(value);
  return result === '0' ? null : result;
}

function text(value) {
  if (value === undefined || value === null) return '';
  if (!['string', 'number', 'boolean', 'bigint'].includes(typeof value)) {
    throw invalidSnapshot('业务快照包含无效文本');
  }
  return String(value);
}

function nullableText(value) {
  return value === undefined || value === null ? null : text(value);
}

function flag(value) {
  if (value === undefined || value === null || value === '' || value === false) return false;
  if (value === true) return true;
  if (typeof value === 'string' && /^(?:true|false)$/i.test(value.trim())) {
    return value.trim().toLowerCase() === 'true';
  }
  return numeric(value, '0') !== '0';
}

function localDate(value) {
  return [
    value.getFullYear(),
    String(value.getMonth() + 1).padStart(2, '0'),
    String(value.getDate()).padStart(2, '0'),
  ].join('-');
}

// Match the existing DATE DTO convention: Date uses local Y/M/D; SQL/DTO
// strings beginning YYYY-MM-DD retain that calendar date, without UTC shifts.
function calendarDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const result = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(result.getTime())) throw invalidSnapshot('业务快照包含无效日期');
  return localDate(result);
}

function timestamp(value) {
  if (value === undefined || value === null || value === '') return null;
  const result = value instanceof Date ? value : new Date(String(value).replace(' ', 'T'));
  if (!Number.isFinite(result.getTime())) throw invalidSnapshot('业务快照包含无效审核时间');
  return result.toISOString();
}

const field = (key, normalize = text, aliases = []) => ({
  key,
  normalize,
  keys: [key, ...aliases],
});
const number = (key, aliases = []) => field(key, numeric, aliases);
const id = (key, aliases = []) => field(key, nullableId, aliases);
const count = (key) => field(key, (value) => numeric(value, '0'));
const date = (key, aliases = []) => field(key, calendarDate, aliases);
const approvalFields = [
  id('approvedBy'),
  field('approvedAt', timestamp),
  field('approver'),
  field('approvalDate', timestamp),
  id('workflowInstanceId'),
  field('workflowStatus'),
];
const trackingFields = [
  'orderedQuantity',
  'receivedQuantity',
  'warehousedQuantity',
  'inspectedQuantity',
  'qualifiedQuantity',
  'unqualifiedQuantity',
  'allocatedQuantity',
  'reservedQuantity',
  'shippedQuantity',
  'deliveredQuantity',
  'returnedQuantity',
  'cancelledQuantity',
].map(count);
const sourceFields = [
  field('sourceType'),
  ...[
    'sourceId',
    'sourceMaterialId',
    'sourceOrderId',
    'sourceOrderItemId',
    'orderItemId',
    'requisitionItemId',
    'quotationItemId',
    'contractItemId',
    'planId',
    'taskId',
    'productionPlanId',
    'productionTaskId',
  ].map((key) => id(key)),
];
const materialFields = [
  id('materialId'),
  field('materialCode'),
  field('materialName'),
  field('specification', text, ['specs']),
  field('unit'),
  id('unitId'),
];
const metalFields = [
  field('metalSymbol'),
  number('metalPrice'),
  number('metalPriceMin'),
  number('metalPriceMax'),
  field('metalPriceBandLabel'),
  field('priceSource'),
  id('metalPriceSchemeId'),
  id('metalPriceItemId'),
];

const SCHEMAS = Object.freeze({
  bom: {
    collections: ['details', 'items'],
    head: [
      id('productId'),
      field('version'),
      // The application typeCast exposes TINYINT(1) as boolean. Locked reads
      // must CAST status to preserve archived=2; accept legacy 0/1 booleans.
      field('status', (value) => numeric(typeof value === 'boolean' ? Number(value) : value)),
      field('remark', text, ['remarks']),
      // Historical BOM schemas store an actor name/username. Non-null
      // presence controls approved revisions even when the stored text is ''.
      field('attachment'),
      field('approvedBy', nullableText),
      field('approvedAt', timestamp),
    ],
    rows: [
      id('bomId'),
      id('materialId'),
      field('position'),
      count('quantity'),
      field('baseQuantity', (value) => numeric(value, '1')),
      field('isCritical', flag),
      id('unitId'),
      field('remark', text, ['remarks']),
      field('level', (value) => numeric(value, '1') || '1'),
      id('parentId'),
      field('hasSubBom', flag),
      id('refBomId'),
    ],
  },
  'purchase-requisition': {
    collections: ['materials', 'items'],
    head: [
      field('requisitionNumber', text, ['requisitionNo']),
      date('requestDate'),
      field('requester'),
      field('realName'),
      field('contractCode'),
      field('remarks', text, ['remark']),
      field('status'),
      ...sourceFields,
      ...approvalFields,
    ],
    rows: [
      ...materialFields,
      count('quantity'),
      number('estimatedPrice'),
      date('requiredDate'),
      field('remarks', text, ['remark']),
      ...trackingFields,
      ...sourceFields,
    ],
  },
  'purchase-order': {
    collections: ['items'],
    head: [
      field('orderNo', text, ['orderNumber']),
      date('orderDate'),
      id('supplierId'),
      field('supplierName'),
      field('contractCode'),
      date('expectedDeliveryDate', ['deliveryDate']),
      field('contactPerson'),
      field('contactPhone'),
      number('totalAmount'),
      number('subtotal'),
      number('taxAmount'),
      number('taxRate'),
      field('remarks', text, ['remark', 'notes']),
      field('status'),
      id('requisitionId'),
      field('requisitionNumber', text, ['requisitionNo']),
      field('metalSymbol'),
      number('metalPrice'),
      field('metalPriceSource'),
      date('metalPriceDate'),
      id('metalPriceSchemeId'),
      ...approvalFields,
    ],
    rows: [
      ...materialFields,
      number('price', ['unitPrice']),
      count('quantity'),
      number('total', ['totalPrice']),
      number('amountExcludingTax'),
      number('amount'),
      // Some older schemas also retain unit_price/amount columns. They are
      // independent persisted values, not DTO aliases of price/total.
      number('unitPrice'),
      number('taxRate'),
      number('taxAmount'),
      date('deliveryDate'),
      field('remarks', text, ['remark']),
      ...metalFields,
      ...trackingFields,
      ...sourceFields,
    ],
  },
  'sales-order': {
    collections: ['items'],
    head: [
      field('orderNo', text, ['orderNumber']),
      id('customerId'),
      id('quotationId'),
      field('contractCode'),
      number('totalAmount'),
      number('subtotal'),
      number('taxAmount'),
      number('taxRate'),
      field('paymentTerms'),
      date('deliveryDate'),
      field('status'),
      field('invoiceStatus'),
      field('remarks', text, ['remark', 'notes']),
      field('isLocked', flag),
      field('lockReason'),
      id('lockedBy'),
      field('lockedAt', timestamp),
      date('orderDate', ['createdAt']),
      ...approvalFields,
    ],
    rows: [
      id('materialId'),
      count('quantity'),
      number('unitPrice', ['price']),
      number('amount'),
      number('taxPercent', ['taxRate']),
      field('remark', text, ['remarks']),
      field('productCode'),
      field('productSpecs'),
      number('discountPercent'),
      number('totalPrice'),
      ...trackingFields,
      ...sourceFields,
    ],
  },
});

function schemaFor(kind) {
  if (!Object.hasOwn(SCHEMAS, kind)) throw new TypeError(`不支持的工作台单据类型：${kind}`);
  return SCHEMAS[kind];
}

function project(record, fields) {
  return Object.fromEntries(
    fields.map(({ key, normalize, keys }) => [key, normalize(read(record, keys))])
  );
}

function snapshotRows(record, rows, schema) {
  if (rows !== undefined) {
    if (!Array.isArray(rows)) throw invalidSnapshot('业务快照明细必须为完整数组');
    return rows;
  }
  for (const key of schema.collections) {
    if (Array.isArray(record[key])) return record[key];
  }
  throw invalidSnapshot('业务快照没有完整持久明细');
}

function buildWorkbenchRevision(kind, record, rows) {
  const schema = schemaFor(kind);
  if (!record || typeof record !== 'object' || Array.isArray(record) || record instanceof Date) {
    throw invalidSnapshot('业务快照主记录不存在');
  }
  const recordId = identity(read(record, ['id']));
  const seen = new Set();
  const details = snapshotRows(record, rows, schema)
    .map((row) => {
      if (!row || typeof row !== 'object' || Array.isArray(row) || row instanceof Date) {
        throw invalidSnapshot('业务快照包含无效明细');
      }
      const rowId = identity(read(row, ['id']));
      if (seen.has(rowId)) throw invalidSnapshot('业务快照包含重复明细编号');
      seen.add(rowId);
      return { id: rowId, ...project(row, schema.rows) };
    })
    .sort((left, right) => new RevisionDecimal(left.id).comparedTo(right.id));
  return createHash('sha256')
    .update(
      JSON.stringify({
        schema: 1,
        kind,
        head: { id: recordId, ...project(record, schema.head) },
        rows: details,
      })
    )
    .digest('hex');
}

function assertWorkbenchRevision(kind, expected, record, rows) {
  // Only an absent field is the legacy opt-out; explicit null/blank/bad input
  // must fail before any mutation rather than silently disabling protection.
  if (expected === undefined) return undefined;
  if (typeof expected !== 'string' || !/^[a-f\d]{64}$/i.test(expected)) throw conflict();
  let current;
  try {
    current = buildWorkbenchRevision(kind, record, rows);
  } catch (error) {
    if (error.code === 'WORKBENCH_REVISION_INVALID_SNAPSHOT') throw conflict();
    throw error;
  }
  if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(current, 'hex'))) throw conflict();
  return current;
}

module.exports = { buildWorkbenchRevision, assertWorkbenchRevision };
