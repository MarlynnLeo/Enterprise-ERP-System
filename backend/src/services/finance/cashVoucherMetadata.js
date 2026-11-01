'use strict';

const CASH_METADATA_FIELDS = Object.freeze([
  'department_id',
  'cost_center_id',
  'customer_id',
  'supplier_id',
  'employee_id',
  'employee_source',
  'project_id',
  'project_name',
  'settlement_method',
  'invoice_number',
]);

function metadataError(message) {
  return Object.assign(new Error(message), { statusCode: 400, code: 'INVALID_CASH_AUXILIARY' });
}

function readCashVoucherMetadata(value) {
  if (value == null || value === '') return {};
  let metadata = value;
  if (typeof value === 'string') {
    try {
      metadata = JSON.parse(value);
    } catch {
      throw metadataError('现金交易辅助核算数据格式无效，请重新编辑');
    }
  }
  if (!metadata || Array.isArray(metadata) || typeof metadata !== 'object') {
    throw metadataError('现金交易辅助核算数据必须是对象');
  }
  return Object.fromEntries(
    CASH_METADATA_FIELDS.filter((field) => metadata[field] !== undefined).map((field) => [
      field,
      metadata[field],
    ])
  );
}

function normalizeCashVoucherMetadata(input = {}, previous = null) {
  const metadata = {
    ...readCashVoucherMetadata(previous),
    ...readCashVoucherMetadata(input.voucher_metadata ?? input.voucherMetadata),
  };
  for (const field of CASH_METADATA_FIELDS) {
    const camel = field.replace(/_([a-z])/g, (_, character) => character.toUpperCase());
    if (input[field] !== undefined) metadata[field] = input[field];
    else if (input[camel] !== undefined) metadata[field] = input[camel];
  }
  for (const [field, value] of Object.entries(metadata)) {
    if (value == null || value === '') {
      metadata[field] = null;
      continue;
    }
    if (field.endsWith('_id')) {
      if (!['number', 'string'].includes(typeof value)) throw metadataError(`${field}必须是正整数`);
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id <= 0) throw metadataError(`${field}必须是正整数`);
      metadata[field] = id;
    } else {
      if (typeof value !== 'string') throw metadataError(`${field}必须是文本`);
      const text = value.trim();
      const maxLength = field === 'project_name' ? 200 : 50;
      if (text.length > maxLength) throw metadataError(`${field}长度不能超过${maxLength}`);
      metadata[field] = text || null;
    }
  }
  if (metadata.employee_source && !['hr', 'user'].includes(metadata.employee_source)) {
    throw metadataError('employee_source必须为hr或user');
  }
  return metadata;
}

function exposeCashVoucherMetadata(row) {
  if (!row) return row;
  const { voucher_metadata, voucherMetadata, ...rest } = row;
  const metadata = readCashVoucherMetadata(voucher_metadata ?? voucherMetadata);
  const fields = Object.fromEntries(
    CASH_METADATA_FIELDS.map((field) => [
      field.replace(/_([a-z])/g, (_, character) => character.toUpperCase()),
      metadata[field] ?? null,
    ])
  );
  return { ...rest, ...fields };
}

module.exports = {
  CASH_METADATA_FIELDS,
  readCashVoucherMetadata,
  normalizeCashVoucherMetadata,
  exposeCashVoucherMetadata,
};
