const { pool } = require('../../config/db');
const { normalizeId } = require('../../utils/safeParseId');
const { operationError } = require('../../utils/operationIdentity');
const BomExplosionService = require('../BomExplosionService');
const { resolveMaterialCreationReference } = require('./AIMaterialCreationResolver');
const {
  getMaterialCreationIntent,
  getMaterialCreationConstraints,
} = require('./aiMaterialCreateIntent');
const {
  selectMaterialCreationTool,
  getMaterialCreationToolChoices,
  normalizeMaterialType,
} = require('./AIMaterialCreationPolicy');
const {
  loadMaterialSources,
  isPurchasedSource,
  scoreMaterialCreationReference,
} = require('./AIMaterialProcurementPolicy');
const { MATERIAL_ROUTER_COLUMNS } = require('./aiSqlColumns');
const trustedCloneContinuations = new WeakSet();
const {
  getSemanticMaterialTarget,
  isGroundedMaterialReference,
} = require('./AIMaterialRequestPlanner');

// Only the agent's verified server-side continuation can mark this request.
// An imported or JSON-supplied flag does not carry this brand.
function markTrustedCloneContinuation(request) {
  trustedCloneContinuations.add(request);
}

function creationArgs(name, args) {
  const clone = name === 'clone_material_and_bom';
  return {
    specs: clone ? args.newSpecs : args.specs,
    ...((clone ? args.newCode : args.code) !== undefined
      ? { code: clone ? args.newCode : args.code }
      : {}),
    ...((clone ? args.newName : args.name) !== undefined
      ? { name: clone ? args.newName : args.name }
      : {}),
    ...((clone ? args.sourceProductKeyword : args.referenceMaterialKeyword) !== undefined
      ? {
          referenceMaterialKeyword: clone
            ? args.sourceProductKeyword
            : args.referenceMaterialKeyword,
        }
      : {}),
    ...Object.fromEntries(
      [
        'materialType',
        'categoryKeyword',
        'managerKeyword',
        'materialSourceType',
        'materialSource',
        'unitName',
        'safetyStock',
      ]
        .filter((field) => args[field] !== undefined)
        .map((field) => [field, args[field]])
    ),
  };
}

function toolArgs(name, input, original) {
  if (name === 'create_material') return input;
  return {
    newSpecs: input.specs,
    ...(input.code !== undefined ? { newCode: input.code } : {}),
    ...(input.name !== undefined ? { newName: input.name } : {}),
    ...(input.referenceMaterialKeyword !== undefined
      ? { sourceProductKeyword: input.referenceMaterialKeyword }
      : {}),
    ...Object.fromEntries(
      [
        'materialType',
        'categoryKeyword',
        'managerKeyword',
        'materialSourceType',
        'materialSource',
        'customMaterialKeyword',
        'customQuantity',
        'unitName',
        'safetyStock',
      ]
        .filter((field) => (input[field] ?? original[field]) !== undefined)
        .map((field) => [field, input[field] ?? original[field]])
    ),
  };
}

/** Resolve the operation from the request and real master data, before reserving any code. */
async function resolveMaterialCreationRoute(name, args, context) {
  const request = context.req || context;
  if (typeof request.userPrompt !== 'string') return { name, args };
  const input = creationArgs(name, args);
  const semanticTarget = getSemanticMaterialTarget(request, input.specs);
  const intent = semanticTarget
    ? {
        bomAction: semanticTarget.bomAction,
        materialType: semanticTarget.fields.materialType,
        materialSourceType: semanticTarget.fields.materialSourceType,
      }
    : getMaterialCreationIntent(request.userPrompt, request.history || context.history);
  const choices = getMaterialCreationToolChoices(intent);
  if (choices.length === 1)
    return { name: choices[0], args: toolArgs(choices[0], input, args), intent };
  if (trustedCloneContinuations.has(request) || context.cloneReferenceHint)
    return {
      name: 'clone_material_and_bom',
      args: toolArgs('clone_material_and_bom', input, args),
      intent: { ...intent, bomAction: 'copy' },
      ...(context.cloneReferenceHint ? { cloneReferenceHint: context.cloneReferenceHint } : {}),
    };
  const connection = context.connection || pool;
  const constraints = getMaterialCreationConstraints(request.userPrompt, request.history);
  const requested = constraints.find((row) => row.specs === input.specs);
  const explicitlyReferenced = Boolean(
    semanticTarget?.explicitReference || requested?.referenceMaterialKeyword
  );
  let references;
  let ambiguity;
  try {
    const reference = await resolveMaterialCreationReference(input, connection, {
      context,
      required: false,
    });
    references = reference ? [reference] : [];
  } catch (error) {
    if (error.code !== 'AMBIGUOUS_MATERIAL' || !error.extra?.candidates?.length) throw error;
    ambiguity = error;
    const ids = error.extra.candidates
      .map((row) => normalizeId(row.id))
      .filter((id) => id !== null);
    const [rows] = await connection.query(
      `SELECT ${MATERIAL_ROUTER_COLUMNS} FROM materials WHERE id IN (?) ORDER BY id`,
      [ids]
    );
    references = rows;
  }
  if (!references.length)
    return { name: 'create_material', args: toolArgs('create_material', input, args), intent };
  const sources = await loadMaterialSources(
    connection,
    references.map((row) => row.material_source_id)
  );
  const bySource = new Map(sources.map((row) => [Number(row.id), row]));
  if (
    !explicitlyReferenced &&
    input.referenceMaterialKeyword &&
    !isGroundedMaterialReference(request, input.specs, input.referenceMaterialKeyword)
  ) {
    if (
      references.some(
        (row) =>
          scoreMaterialCreationReference(
            input.specs,
            row,
            bySource.get(Number(row.material_source_id))
          ) < 0
      )
    )
      throw operationError(
        '所选参考物料与目标型号无法核实，请使用真实同系列参考或明确指定参考编码',
        400,
        'MATERIAL_REFERENCE_MISMATCH'
      );
  }
  const needsBomRead = references.some(
    (row) =>
      !['component', 'raw_material', 'packaging'].includes(
        normalizeMaterialType(row.material_type)
      ) && !isPurchasedSource(bySource.get(Number(row.material_source_id)))
  );
  const boms = needsBomRead
    ? await BomExplosionService.getLatestApprovedBomMap(
        references.map((row) => Number(row.id)),
        connection
      )
    : new Map();
  if (
    needsBomRead &&
    explicitlyReferenced &&
    references.length === 1 &&
    !boms.has(Number(references[0].id))
  ) {
    const [drafts] = await connection.query(
      'SELECT id, product_id, version, status, approved_by FROM bom_masters ' +
        'WHERE product_id = ? AND status = 1 AND deleted_at IS NULL ' +
        'ORDER BY id DESC LIMIT 1',
      [references[0].id]
    );
    if (drafts.length) boms.set(Number(references[0].id), drafts[0]);
  }
  const selected = references.map((row) =>
    selectMaterialCreationTool(intent, {
      materialType: row.material_type,
      hasBom: boms.has(Number(row.id)),
      purchased: isPurchasedSource(bySource.get(Number(row.material_source_id))),
    })
  );
  if (new Set(selected).size !== 1 || (ambiguity && selected[0] !== 'clone_material_and_bom'))
    throw (
      ambiguity ||
      operationError('参考物料类型或BOM用途不唯一，请指定参考编码', 400, 'AMBIGUOUS_MATERIAL')
    );
  const targetName = selected[0];
  // Leave a manufacturing ambiguity to the established BOM resolver, which
  // can return its audited engineering candidate-selection receipt.
  if (ambiguity)
    return {
      name: targetName,
      args: toolArgs(targetName, input, args),
      archiveArgs: input,
      intent,
    };
  const reference = references[0];
  input.referenceMaterialKeyword = reference.code;
  return {
    name: targetName,
    args: toolArgs(targetName, input, args),
    archiveArgs: input,
    intent,
    ...(targetName === 'clone_material_and_bom'
      ? {
          cloneReferenceHint: {
            sourceId: Number(reference.id),
            bomId: Number(boms.get(Number(reference.id)).id),
            autoMatched: !explicitlyReferenced,
          },
        }
      : {}),
  };
}

module.exports = { resolveMaterialCreationRoute, markTrustedCloneContinuation };
