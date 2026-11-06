// Input must be the authorized server history projection, in chronological
// order. This module only projects observed BOM facts for model context; it
// neither resolves a new target nor authorizes or executes a business action.
const MUTATION_TYPES = Object.freeze({
  clone_material_and_bom: 'material_cloned',
  replace_bom_material: 'bom_material_replaced',
  delete_bom_material: 'bom_material_deleted',
  update_bom_material_quantity: 'bom_quantity_updated',
  add_bom_material: 'bom_material_added',
});
const QUERY_TYPES = Object.freeze({
  query_product_bom_details: 'bom_details',
  query_product_bom_material: 'bom',
});
const BOM_CONTEXT_TOOLS = Object.freeze([
  ...Object.keys(MUTATION_TYPES),
  ...Object.keys(QUERY_TYPES),
]);
const INCOMPLETE_STATUSES = new Set([
  'pending',
  'preview',
  'awaiting_confirmation',
  'failed',
  'cancelled',
  'canceled',
  'expired',
  'recovery',
]);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => (isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined);

function positiveId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^\d+$/.test(value.trim())) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function textField(value, maxLength) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length > maxLength) return null;
  for (const character of text) {
    const code = character.codePointAt(0);
    if (code < 32 || code === 127) return null;
  }
  return text;
}

function productView(product) {
  const id = positiveId(own(product, 'id'));
  const code = textField(own(product, 'code'), 128);
  if (id === null || !code) return null;
  return {
    id,
    code,
    name: textField(own(product, 'name'), 300) || '',
    specs: textField(own(product, 'specs'), 1000) || '',
  };
}

function receiptEntries(message) {
  if (Array.isArray(message.toolResult)) return message.toolResult;
  if (Array.isArray(message.toolResults)) return message.toolResults;
  return isObject(message.toolResult)
    ? [{ tool: message.toolUsed, result: message.toolResult }]
    : [];
}

function approvalStatus(data, tool) {
  const observed = new Set();
  if (['approved', 'unapproved'].includes(data.approvalStatus)) observed.add(data.approvalStatus);
  if (data.status === 'draft' || data.bomStatus === 'draft' || data.isDraft === true)
    observed.add('unapproved');
  if (data.status === 'approved' || data.bomStatus === 'approved' || data.isDraft === false)
    observed.add('approved');
  // A successful, nonconsensus cumulative query uses approved BOMs. That tool
  // does not return a version or BOM identity, so those remain unknown.
  if (tool === 'query_product_bom_material') observed.add('approved');
  return observed.size === 1 ? [...observed][0] : null;
}

function receiptContext(entry) {
  if (!isObject(entry)) return null;
  const tool = own(entry, 'tool');
  if (typeof tool !== 'string') return null;
  const mutation = Object.hasOwn(MUTATION_TYPES, tool);
  if (!mutation && !Object.hasOwn(QUERY_TYPES, tool)) return null;
  const expectedType = mutation ? MUTATION_TYPES[tool] : QUERY_TYPES[tool];
  const result = own(entry, 'result');
  const data = own(result, 'data');
  if (
    !isObject(result) ||
    !isObject(data) ||
    result.success !== true ||
    result.type !== expectedType ||
    result.failed ||
    result.pending ||
    result.restricted ||
    result.awaitingConfirmation ||
    result.isConsensus ||
    data.isConsensus ||
    INCOMPLETE_STATUSES.has(result.status) ||
    INCOMPLETE_STATUSES.has(data.status) ||
    (Object.hasOwn(result, 'transactionCommitted') && result.transactionCommitted !== true) ||
    (mutation && result.executed !== true) ||
    [result.candidates, data.candidates, data.products, data.variants].some(
      (values) => Array.isArray(values) && values.length > 1
    )
  )
    return null;

  // Never use toolArgs, sourceMaterial, referenceMother or a text reply as the
  // current product. A clone's target is specifically its committed newMaterial.
  const product = productView(
    tool === 'clone_material_and_bom' ? own(data, 'newMaterial') : own(data, 'product')
  );
  if (!product || (tool === 'clone_material_and_bom' && data.bomCloned === false)) return null;
  const bomId = positiveId(own(data, 'bomId'));
  if ((mutation || tool === 'query_product_bom_details') && bomId === null) return null;
  return {
    mutation,
    context: {
      product,
      bomId,
      version: textField(own(data, 'version'), 100) || null,
      approvalStatus: approvalStatus(data, tool),
      sourceTool: tool,
    },
  };
}

function observeBomConversationContext(messages) {
  if (!Array.isArray(messages)) return { observed: false, context: null };
  let latest = null;
  let observed = false;
  for (const message of messages) {
    if (
      !isObject(message) ||
      message.role !== 'assistant' ||
      message.failed ||
      message.pending ||
      message.restricted ||
      message.imported
    )
      continue;
    const receipts = receiptEntries(message).map(receiptContext).filter(Boolean);
    if (!receipts.length) continue;
    // A source BOM read in the same response must not replace the product just
    // created or modified. Several successful target products are ambiguous.
    const mutations = receipts.filter((receipt) => receipt.mutation);
    const targets = mutations.length ? mutations : receipts;
    const identities = new Set(
      targets.map(({ context }) => `${context.product.id}:${context.product.code}`)
    );
    observed = true;
    latest = identities.size === 1 ? targets[targets.length - 1].context : null;
  }
  return { observed, context: latest };
}

function buildBomConversationContext(messages) {
  return observeBomConversationContext(messages).context;
}

module.exports = { BOM_CONTEXT_TOOLS, observeBomConversationContext, buildBomConversationContext };
