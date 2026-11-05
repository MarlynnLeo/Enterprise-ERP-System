function parseDSMLToolCalls(content) {
  if (typeof content !== 'string' || !content) return [];
  const calls = [];
  const invoke =
    /<[|｜]DSML[|｜]\s*invoke\s+name="([^"]+)">([\s\S]*?)<\/[|｜]DSML[|｜]\s*invoke>/gi;
  const parameter =
    /<[|｜]DSML[|｜]\s*parameter\s+name="([^"]+)"(?:\s+[^>]*)?>([\s\S]*?)<\/[|｜]DSML[|｜]\s*parameter>/gi;
  for (const match of content.matchAll(invoke)) {
    const args = Object.create(null);
    for (const field of match[2].matchAll(parameter)) {
      if (Object.hasOwn(args, field[1])) throw new Error('Duplicate DSML parameter');
      const raw = field[2].trim();
      args[field[1]] = /^-?\d+(\.\d+)?$/.test(raw)
        ? Number(raw)
        : raw === 'true'
          ? true
          : raw === 'false'
            ? false
            : raw;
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
