function parseJsonParameter(raw) {
  return JSON.parse(raw, (_key, item) => {
    if (typeof item === 'number' && !Number.isFinite(item))
      throw new Error('Invalid DSML numeric parameter');
    return item;
  });
}

function parseParameterValue(raw, attributes, schema) {
  const typeMarkers = [...attributes.matchAll(/(?:^|\s)string\b/giu)];
  const typeAttributes = [
    ...attributes.matchAll(/(?:^|\s)string\s*=\s*(?:"([^"]*)"|'([^']*)')/giu),
  ];
  if (typeMarkers.length !== typeAttributes.length || typeAttributes.length > 1)
    throw new Error('Invalid DSML parameter type');
  if (typeAttributes.length) {
    const stringType = typeAttributes[0][1] ?? typeAttributes[0][2];
    if (stringType === 'true') return raw;
    if (stringType !== 'false') throw new Error('Invalid DSML parameter type');
    const value = parseJsonParameter(raw);
    if (typeof value === 'string') throw new Error('Invalid DSML non-string parameter');
    return value;
  }
  if (schema?.type === 'string') return raw;
  if (schema?.type === 'array' || schema?.type === 'object') {
    const value = parseJsonParameter(raw);
    if (
      (schema.type === 'array' && !Array.isArray(value)) ||
      (schema.type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value)))
    )
      throw new Error('Invalid DSML structured parameter');
    return value;
  }
  // Older providers omit the type attribute. Retain their scalar format while
  // honoring explicit string metadata for numeric material/document codes.
  if (/^-?\d+(\.\d+)?$/u.test(raw)) {
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error('Invalid DSML numeric parameter');
    return value;
  }
  return raw === 'true' ? true : raw === 'false' ? false : raw;
}

function parseDSMLToolCalls(content, tools = []) {
  if (typeof content !== 'string' || !content) return [];
  const calls = [];
  const schemas = new Map(
    tools.map((tool) => [tool.function?.name, tool.function?.parameters?.properties || {}])
  );
  const invoke =
    /<[|｜]DSML[|｜]\s*invoke\s+name="([^"]+)">([\s\S]*?)<\/[|｜]DSML[|｜]\s*invoke>/gi;
  const parameter =
    /<[|｜]DSML[|｜]\s*parameter\s+name="([^"]+)"([^>]*)>([\s\S]*?)<\/[|｜]DSML[|｜]\s*parameter>/gi;
  for (const match of content.matchAll(invoke)) {
    const args = Object.create(null);
    const properties = schemas.get(match[1]) || {};
    for (const field of match[2].matchAll(parameter)) {
      if (Object.hasOwn(args, field[1])) throw new Error('Duplicate DSML parameter');
      args[field[1]] = parseParameterValue(field[3].trim(), field[2], properties[field[1]]);
    }
    calls.push({
      id: `dsml_${Date.now()}_${calls.length + 1}`,
      type: 'function',
      function: { name: match[1], arguments: JSON.stringify(args) },
    });
  }
  return calls;
}

module.exports = { parseDSMLToolCalls };
