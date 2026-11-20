'use strict';

const decimalOrNull = (value) => {
  if (value == null || String(value).trim() === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) {
    const error = new Error('检验测量值必须是有效数字');
    error.statusCode = 400;
    error.code = 'VALIDATION_ERROR';
    throw error;
  }
  return number;
};

const QUALITATIVE_SYMBOL_RE = /^[√✓×✗]$/;

function hasExplicitQualitativeMetadata(item = {}) {
  if (!item || typeof item !== 'object') return false;
  const standardText = [
    item.standard,
    item.criteria,
    item.requirement,
    item.inspectionStandard,
    item.inspection_standard,
  ].some((v) => v != null && String(v).trim() !== '');
  const itemType = String(item.type ?? item.itemType ?? item.item_type ?? '').trim();
  return standardText || Boolean(itemType);
}

function fixedMeasurements(item = {}) {
  const { isNumericInspectionItem } = require('./inspectionMeasurement');
  if (hasExplicitQualitativeMetadata(item) && !isNumericInspectionItem(item)) {
    return [null, null, null, null, null, null];
  }
  return Array.from({ length: 6 }, (_, index) => {
    const raw = item[`measure_${index + 1}`] ?? item[`measure${index + 1}`];
    if (typeof raw === 'string' && QUALITATIVE_SYMBOL_RE.test(raw.trim())) {
      return null;
    }
    return decimalOrNull(raw);
  });
}

function parseActualSummaryNumbers(actual) {
  const raw = String(actual ?? '').trim();
  if (!raw) return [];
  const rangeMatch = raw.match(
    /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*-\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))$/
  );
  if (rangeMatch) {
    return [decimalOrNull(rangeMatch[1]), decimalOrNull(rangeMatch[2])].filter((v) => v != null);
  }
  const single = decimalOrNull(raw);
  return single != null ? [single] : [];
}

function assertMeasurementVerdict(item, fail) {
  const {
    parseInspectionStandard,
    compareInspectionMeasurement,
  } = require('./inspectionMeasurement');
  const rule = parseInspectionStandard(item);
  if (rule.mode !== 'numeric') return;
  const values = [
    ...fixedMeasurements(item),
    ...(item.measurements || []).map((m) =>
      decimalOrNull(
        m !== null && typeof m === 'object'
          ? (m.measured_value ?? m.measuredValue ?? m.value ?? null)
          : m
      )
    ),
  ].filter((value) => value != null);
  const actual = item.actual_value ?? item.actualValue;
  if (actual != null && String(actual).trim() !== '') {
    values.push(...parseActualSummaryNumbers(actual));
  }
  if (!values.length) {
    const error = new Error('数值检验项目必须填写有效实测值后才能结案');
    error.statusCode = 400;
    error.code = 'VALIDATION_ERROR';
    throw error;
  }
  if (
    values.some((value) => compareInspectionMeasurement(item, value).qualified === false) &&
    !fail
  ) {
    const error = new Error(
      `检验项目“${item.item_name || item.itemName || ''}”实测值超差，不能判定合格`
    );
    error.statusCode = 400;
    error.code = 'VALIDATION_ERROR';
    throw error;
  }
}

module.exports = { decimalOrNull, fixedMeasurements, assertMeasurementVerdict };
