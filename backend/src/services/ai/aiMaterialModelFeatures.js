const normalizedSpecs = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();

// A voltage unit identifies the complete preceding number, including compact
// component specifications such as PL440VAC. A bare V is useful for review,
// but cannot establish the supply type of an automatic reference.
const voltageTokenPattern =
  /(?<![\d.])(?:(?<![A-Z])(AC|DC)[\s_-]*(\d+(?:\.\d+)?)[\s_-]*V|(\d+(?:\.\d+)?)[\s_-]*V(?:[\s_-]*(AC|DC))?)(?![A-Z0-9.])/g;
const voltageRangePattern =
  /(?<![\d._-])(?:(?:AC|DC)[\s_-]*)?\d+(?:\.\d+)?\s*[-/～~至]\s*\d+(?:\.\d+)?[\s_-]*V/;
const mixedSupplyPattern = /(?:AC\s*[/&+]\s*DC|DC\s*[/&+]\s*AC)/;

function voltageTokens(specs) {
  return [...normalizedSpecs(specs).matchAll(voltageTokenPattern)].map((match) => ({
    index: match.index,
    text: match[0],
    voltage: Number(match[2] ?? match[3]),
    supply: match[1] ?? match[4] ?? null,
  }));
}

function hasElectricalVoltageToken(specs) {
  return voltageTokens(specs).length > 0;
}

function getElectricalModelFeatures(specs) {
  const normalized = normalizedSpecs(specs);
  const tokens = voltageTokens(normalized);
  if (
    tokens.length !== 1 ||
    !tokens[0].supply ||
    !Number.isFinite(tokens[0].voltage) ||
    tokens[0].voltage <= 0 ||
    voltageRangePattern.test(normalized) ||
    mixedSupplyPattern.test(normalized)
  )
    return null;
  const token = tokens[0];
  const beforeToken = normalized.slice(0, token.index);
  const afterToken = normalized.slice(token.index + token.text.length);
  // AC440VDC and 440V AC DC do not identify one unambiguous supply.
  if (
    /(?:^|[^A-Z0-9])(AC|DC)[\s_-]*$/.test(beforeToken) ||
    /^[\s_-]*(AC|DC)(?=$|[^A-Z0-9])/.test(afterToken)
  )
    return null;
  const before = beforeToken.replace(/[\s_-]+$/, '');
  const after = afterToken.replace(/^[\s_-]+/, '');
  const model = [before, after]
    .filter(Boolean)
    .join(' ')
    .replace(/\(\s*\)|（\s*）/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (voltageTokens(model).length) return null;
  return { model, voltage: token.voltage, supply: token.supply };
}

const detailValue = (detail, fields) => {
  for (const field of fields) {
    if (detail[field] !== undefined && detail[field] !== null) return detail[field];
  }
  return '';
};

function voltageReviewComponents(details) {
  return (Array.isArray(details) ? details : [])
    .map((detail) => ({
      code: detailValue(detail, ['material_code', 'materialCode', 'm_code', 'code']),
      name: detailValue(detail, ['material_name', 'materialName', 'm_name', 'name']),
      specs: detailValue(detail, ['material_specs', 'materialSpecs', 'specs', 'm_specs']),
      quantity: detail.quantity,
      unit: detailValue(detail, ['unit_name', 'unit', 'u_name']),
    }))
    .filter((component) =>
      hasElectricalVoltageToken(String(component.name) + ' ' + String(component.specs))
    );
}

function buildCloneSpecificationReview(targetSpecs, sourceSpecs, details) {
  const target = getElectricalModelFeatures(targetSpecs);
  const source = getElectricalModelFeatures(sourceSpecs);
  if (
    !target?.model ||
    !source?.model ||
    target.model !== source.model ||
    (target.voltage === source.voltage && target.supply === source.supply)
  )
    return null;
  const sourceText = String(sourceSpecs ?? '');
  const targetText = String(targetSpecs ?? '');
  return {
    type: 'voltage_variant',
    sourceSpecs: sourceText,
    targetSpecs: targetText,
    sourceVoltage: source.voltage,
    targetVoltage: target.voltage,
    supply: target.supply,
    sourceSupply: source.supply,
    targetSupply: target.supply,
    components: voltageReviewComponents(details),
    message:
      '电压变体草稿：参考' +
      source.voltage +
      'V' +
      source.supply +
      '，目标' +
      target.voltage +
      'V' +
      target.supply +
      '；创建时完整沿用参考电气子件，目标配置尚未验证，业务审核需核对电压相关子件。',
  };
}

module.exports = {
  getElectricalModelFeatures,
  hasElectricalVoltageToken,
  buildCloneSpecificationReview,
};
