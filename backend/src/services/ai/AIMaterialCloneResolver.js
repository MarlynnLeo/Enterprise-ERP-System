const { pool } = require('../../config/db');
const { operationError } = require('../../utils/operationIdentity');
const { normalizeId } = require('../../utils/safeParseId');
const { nextCategoryCode } = require('../materialCodeService');
const { parseBomQuantity } = require('../../utils/bomQuantity');
const {
  getElectricalModelFeatures,
  hasElectricalVoltageToken,
} = require('./aiMaterialModelFeatures');
const {
  BOM_COLUMNS,
  BOM_DETAIL_INHERITANCE_COLUMNS,
  MATERIAL_REFERENCE_COLUMNS,
  qualifyColumns,
} = require('./aiSqlColumns');

function invalid(message, code = 'VALIDATION_ERROR', extra = {}, status = 400) {
  const error = operationError(message, status, code);
  error.extra = extra;
  throw error;
}

function connectionFrom(context) {
  const connection = context?.connection;
  if (!connection || connection === pool || typeof connection.query !== 'function') {
    throw new Error('物料克隆必须使用调用者的事务连接');
  }
  return connection;
}

const normalizedSpecs = (value) =>
  String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
function modelCore(value) {
  const electrical = getElectricalModelFeatures(value);
  let core = normalizedSpecs(electrical ? electrical.model : value).split(/\s+/)[0];
  const suffix =
    /(?:\([^)]*\)|[-_](?:YA|HD\d+|JH\d+|BF\d+|\d+(?:\.\d+)?(?:M|米)|Z|HQ|BR|PS|MS|SHKJ|BSD|MZ))$/;
  while (suffix.test(core)) {
    const base = core.replace(suffix, '');
    // HD6 can be a numeric base model as well as a customer suffix. Removing
    // the last numeric identity would merge HRF-HD6 and HRF-HD7 into HRF.
    if (!/\d/.test(base)) break;
    core = base;
  }
  return core;
}

function modelCores(value) {
  let core = modelCore(value);
  const cores = [core];
  const suffix = /(?:SHKJ|BSD|MZ|YA|HQ|BR|PS|MS|BF\d+|HD\d+|JH\d+|\d+(?:\.\d+)?(?:M|W|米)|Z)$/;
  while (suffix.test(core)) {
    const matchedSuffix = core.match(suffix);
    // A separated numeric W segment can be the model itself (K25-17W).
    // Compact features such as HRF-HD62YB2W still retain their interpretation.
    if (
      /^\d+(?:\.\d+)?W$/.test(matchedSuffix[0]) &&
      core[matchedSuffix.index - 1] &&
      !/[A-Z0-9]/.test(core[matchedSuffix.index - 1])
    )
      break;
    const base = core.replace(suffix, '').replace(/[-_]+$/, '');
    // Only add an interpretation with a retained numeric model identity.
    // The entire terminal number is consumed: SW2002W cannot become SW200,
    // and HRF-HD62 cannot become HRF-HD6 by splitting its numeric segment.
    if (!/\d/.test(base)) break;
    cores.push(base);
    core = base;
  }
  return cores;
}

function sharedPrefixLength(left, right) {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length++;
  return length;
}

function belongsToFamily(target, candidate) {
  // A similar prefix cannot establish a model family: KTC-50, KTC-51 and
  // KTC-500 require different BOMs. Keep letter/customer variants only when
  // both the series identifier and every numeric model segment agree.
  const numbers = (core) => (core.match(/\d+(?:\.\d+)?/g) || []).join('|');
  const series = (core) => core.slice(0, core.search(/\d/)).replace(/[-_]+$/, '');
  return modelCores(target).some((targetCore) =>
    modelCores(candidate).some((sourceCore) => {
      if (!targetCore || !sourceCore) return false;
      if (targetCore === sourceCore) return true;
      const targetNumbers = numbers(targetCore);
      return (
        Boolean(targetNumbers) &&
        targetNumbers === numbers(sourceCore) &&
        series(targetCore) === series(sourceCore)
      );
    })
  );
}

// Keep the original model features, while requiring a real family relationship.
// A plain family mother takes precedence over a different customer's suffix.
function scoreMotherProduct(targetSpecs, material) {
  const targetFull = normalizedSpecs(targetSpecs);
  const sourceFull = normalizedSpecs(material?.specs);
  if (!belongsToFamily(targetFull, sourceFull)) return -1;
  if (targetFull === sourceFull) return 10000;
  const targetElectrical = getElectricalModelFeatures(targetFull);
  const sourceElectrical = getElectricalModelFeatures(sourceFull);
  const target = targetElectrical ? targetElectrical.model : targetFull;
  const source = sourceElectrical ? sourceElectrical.model : sourceFull;
  if (
    targetElectrical &&
    sourceElectrical &&
    target === source &&
    targetElectrical.supply === sourceElectrical.supply &&
    targetElectrical.voltage === sourceElectrical.voltage
  )
    return 10000;
  const ignored = /^(YA|HD\d+|JH\d+|BF\d+|\d+(?:\.\d+)?M|\d+(?:\.\d+)?米|Z|HQ|BR|PS|MS|SHKJ)$/i;
  const tokens = target.split(/[\s\-_/]+/).filter((token) => token && !ignored.test(token));
  const sourceTokens = source.split(/[\s\-_/]+/).filter(Boolean);
  let score = sharedPrefixLength(target, source) * 20;
  for (const token of tokens) {
    if (sourceTokens.includes(token)) score += 60 * token.length;
    else if (source.includes(token)) score += 30 * token.length;
  }
  for (let index = 0; index < target.length - 1; index++) {
    if (source.includes(target.slice(index, index + 2))) score += 5;
  }
  score -= Math.abs(target.length - source.length) * 2;
  if (/开关|成品/.test(material?.name || '')) score += 100;
  // Customer variants retain their base product category. Give KTC-50 BSD
  // the same category preference as KTC-50 so its matching customer BOM can
  // win; covers and bases in a component category still receive no preference.
  // modelCore retains the complete numeric model identity, including KTC-500.
  if (sourceFull && normalizedSpecs(material?.category_name) === modelCore(sourceFull))
    score += 400;
  const remainder = target.slice(source.length);
  // A complete numeric mother also applies when its compact letter feature
  // precedes more suffixes: HRF-HD62YB2 + W BF901 or WBF901. The family check
  // above retains numeric identity; a leading number cannot gain preference.
  if (
    target.startsWith(source) &&
    remainder &&
    (/^[\s\-_]/.test(remainder) ||
      /^[A-Z]/.test(remainder) ||
      modelCores(target).includes(modelCore(source)))
  )
    score += 300;
  if (targetElectrical) {
    // Preserve the complete model, including colour/customer features, before
    // considering supply and an exact voltage. Voltage distance has no score.
    if (target === source) score += 4000;
    if (sourceElectrical?.supply === targetElectrical.supply) {
      score += 1000;
      if (sourceElectrical.voltage === targetElectrical.voltage) score += 2000;
    }
  }
  return score;
}

function locationScope(context) {
  // Material archives are a shared catalogue. CUSTOM warehouse restrictions,
  // when present in the freshly authorized context, also apply to references.
  if (Number(context?.authzScope?.type) !== 5) return { sql: '', params: [] };
  const ids = [...new Set((context.authzScope.locationIds || []).map(Number))].filter(
    (id) => Number.isSafeInteger(id) && id > 0
  );
  return ids.length
    ? { sql: ` AND m.location_id IN (${ids.map(() => '?').join(',')})`, params: ids }
    : { sql: ' AND 1 = 0', params: [] };
}

function ambiguity(keyword, candidates, extra = {}) {
  invalid(`参考型号【${keyword}】存在同等候选，请提供参考物料编码`, 'AMBIGUOUS_MATERIAL', {
    candidates: candidates
      .slice(0, 15)
      .map(({ id, code, name, specs }) => ({ id, code, name, specs })),
    ...(candidates.length > 15 ? { hasMoreCandidates: true } : {}),
    ...extra,
  });
}

async function voltageVariantReferenceSelection(targetSpecs, candidates, context) {
  const target = getElectricalModelFeatures(targetSpecs);
  if (!target?.model || candidates.length < 2 || candidates.length > 15) return null;
  const features = candidates.map((candidate) => getElectricalModelFeatures(candidate.specs));
  if (
    features.some(
      (feature) =>
        !feature ||
        feature.model !== target.model ||
        feature.supply !== target.supply ||
        feature.voltage === target.voltage
    ) ||
    new Set(features.map((feature) => feature.voltage)).size !== candidates.length ||
    new Set(candidates.map((candidate) => normalizedSpecs(candidate.specs))).size !==
      candidates.length
  )
    return null;
  const requiredAttributes = [
    'name',
    'category_id',
    'unit_id',
    'material_source_id',
    'material_type',
  ];
  const sameAttributes = [
    ...requiredAttributes,
    'category_name',
    'product_category_id',
    'unit_name',
    'color_code',
  ];
  if (
    candidates.some(
      (candidate) =>
        normalizeId(candidate.id) === null ||
        normalizeId(candidate.bom_id) === null ||
        requiredAttributes.some(
          (field) => !Object.prototype.hasOwnProperty.call(candidate, field)
        ) ||
        sameAttributes.some((field) => candidate[field] !== candidates[0][field])
    )
  )
    return null;
  const selected = candidates.slice(0, 15);
  const bomIds = selected.map((candidate) => normalizeId(candidate.bom_id));
  if (new Set(bomIds).size !== selected.length) return null;
  const connection = connectionFrom(context);
  const [details] = await connection.query(
    `SELECT ${qualifyColumns(BOM_DETAIL_INHERITANCE_COLUMNS, 'bd')}, m.code AS material_code, m.name AS material_name, ` +
      'm.specs AS material_specs, u.name AS unit_name ' +
      'FROM bom_details bd LEFT JOIN materials m ON m.id = bd.material_id ' +
      'LEFT JOIN units u ON u.id = bd.unit_id ' +
      'WHERE bd.bom_id IN (' +
      bomIds.map(() => '?').join(',') +
      ') ORDER BY bd.bom_id, bd.level, bd.id FOR SHARE',
    bomIds
  );
  return {
    type: 'voltage_variant_draft',
    targetSpecs: String(targetSpecs ?? ''),
    candidates: selected.map((candidate) => {
      const bomId = normalizeId(candidate.bom_id);
      const lines = details.filter((detail) => normalizeId(detail.bom_id) === bomId);
      return {
        id: normalizeId(candidate.id),
        code: candidate.code,
        name: candidate.name,
        specs: candidate.specs,
        bomId,
        detailsCount: lines.length,
        voltageComponents: lines
          .filter((detail) =>
            hasElectricalVoltageToken(
              String(detail.material_name ?? '') + ' ' + String(detail.material_specs ?? '')
            )
          )
          .map((detail) => ({
            materialId: normalizeId(detail.material_id),
            code: detail.material_code ?? '',
            name: detail.material_name ?? '',
            specs: detail.material_specs ?? '',
            quantity: detail.quantity,
            baseQuantity: detail.base_quantity ?? 1,
            unit: detail.unit_name ?? '',
            refBomId: normalizeId(detail.ref_bom_id),
          })),
      };
    }),
  };
}

async function findBestMotherProduct(targetSpecs, context) {
  const connection = connectionFrom(context);
  const scope = locationScope(context);
  const [rows] = await connection.query(
    `SELECT ${qualifyColumns(MATERIAL_REFERENCE_COLUMNS, 'm')}, u.name AS unit_name, bm.id AS bom_id, c.name AS category_name
     FROM materials m
     JOIN bom_masters bm ON bm.product_id = m.id
       AND bm.deleted_at IS NULL AND bm.approved_by IS NOT NULL
     LEFT JOIN units u ON u.id = m.unit_id AND u.status = 1 AND u.deleted_at IS NULL
     LEFT JOIN categories c ON c.id = m.category_id AND c.status = 1 AND c.deleted_at IS NULL
     WHERE m.status = 1 AND m.deleted_at IS NULL${scope.sql}
       AND bm.id = (
         SELECT newer.id FROM bom_masters newer WHERE newer.product_id = bm.product_id
           AND newer.deleted_at IS NULL AND newer.approved_by IS NOT NULL
         ORDER BY newer.approved_at DESC, newer.id DESC LIMIT 1
       )
     ORDER BY m.id`,
    scope.params
  );
  const scored = rows
    .map((row) => ({ ...row, score: scoreMotherProduct(targetSpecs, row) }))
    .filter((row) => row.score >= 0)
    .sort((left, right) => right.score - left.score || Number(left.id) - Number(right.id));
  if (!scored.length) return null;
  const best = scored.filter((row) => row.score === scored[0].score);
  if (best.length > 1) {
    const referenceSelection = await voltageVariantReferenceSelection(targetSpecs, best, context);
    ambiguity(targetSpecs, best, referenceSelection ? { referenceSelection } : {});
  }
  return scored[0];
}

async function findExplicitReference(keyword, context) {
  const connection = connectionFrom(context);
  const scope = locationScope(context);
  const escaped = keyword.replace(/[=%_]/g, '=$&');
  const [rows] = await connection.query(
    `SELECT ${qualifyColumns(MATERIAL_REFERENCE_COLUMNS, 'm')}, u.name AS unit_name FROM materials m
     LEFT JOIN units u ON u.id = m.unit_id AND u.status = 1 AND u.deleted_at IS NULL
     WHERE m.status = 1 AND m.deleted_at IS NULL${scope.sql}
       AND (m.code = ? OR m.specs = ? OR m.name = ?
         OR m.code LIKE ? ESCAPE '=' OR m.specs LIKE ? ESCAPE '=' OR m.name LIKE ? ESCAPE '=')
     ORDER BY (m.code = ?) DESC, (m.specs = ?) DESC, (m.name = ?) DESC, m.id LIMIT 16`,
    [
      ...scope.params,
      keyword,
      keyword,
      keyword,
      `${escaped}%`,
      `${escaped}%`,
      `%${escaped}%`,
      keyword,
      keyword,
      keyword,
    ]
  );
  const exact = (field) =>
    rows.filter((row) => normalizedSpecs(row[field]) === normalizedSpecs(keyword));
  const matches = exact('code').length
    ? exact('code')
    : exact('specs').length
      ? exact('specs')
      : exact('name').length
        ? exact('name')
        : rows;
  if (!matches.length) invalid(`参考物料【${keyword}】不存在或已停用，请核对原参考编码或完整型号`);
  if (matches.length > 1) ambiguity(keyword, matches);
  return matches[0];
}

async function lockCloneNamespace(source, connection) {
  // One common namespace lock precedes mother/category locks. This avoids two
  // clone writers holding different mothers while each waits for the other's
  // prefix scan. The caller retains every row lock until its own commit.
  await connection.query("SELECT id FROM coding_rules WHERE business_type = 'material' FOR UPDATE");
  if (source.category_id) {
    await connection.query('SELECT id FROM categories WHERE id = ? FOR UPDATE', [
      source.category_id,
    ]);
  }
}

async function resolveCloneReference(input, context, { lock = false } = {}) {
  const connection = connectionFrom(context);
  const args = {
    ...input,
    newSpecs: String(input.newSpecs || '')
      .trim()
      .replace(/\s+/g, ' '),
  };
  if (!args.newSpecs) invalid('请提供完整的新规格型号');
  const storedHint = context.cloneReferenceHint;
  let hint = null;
  if (storedHint !== undefined && storedHint !== null) {
    const sourceId = normalizeId(storedHint.sourceId);
    const bomId = normalizeId(storedHint.bomId);
    const hasSourceSpecs = Object.hasOwn(storedHint, 'sourceSpecs');
    if (
      sourceId === null ||
      bomId === null ||
      (hasSourceSpecs &&
        (typeof storedHint.sourceSpecs !== 'string' || !storedHint.sourceSpecs.trim()))
    ) {
      invalid('原操作的母件或BOM记录无效，请重新处理', 'OPERATION_TARGET_CHANGED', {}, 409);
    }
    hint = {
      sourceId,
      bomId,
      autoMatched: storedHint.autoMatched === true,
      ...(hasSourceSpecs ? { sourceSpecs: normalizedSpecs(storedHint.sourceSpecs) } : {}),
    };
  }
  const keyword = String(args.sourceProductKeyword || '').trim();
  const autoMatched = hint ? hint.autoMatched : !keyword;
  let selected;
  if (keyword) {
    try {
      selected = await findExplicitReference(keyword, context);
    } catch (error) {
      if (hint && ['VALIDATION_ERROR', 'AMBIGUOUS_MATERIAL'].includes(error.code)) {
        invalid('原操作的参考物料已变化或不可用，请重新核对', 'OPERATION_TARGET_CHANGED', {}, 409);
      }
      throw error;
    }
  } else if (hint) {
    const scope = locationScope(context);
    const [rows] = await connection.query(
      `SELECT ${qualifyColumns(MATERIAL_REFERENCE_COLUMNS, 'm')}, u.name AS unit_name FROM materials m
       LEFT JOIN units u ON u.id = m.unit_id AND u.status = 1 AND u.deleted_at IS NULL
       WHERE m.id = ? AND m.status = 1 AND m.deleted_at IS NULL${scope.sql}`,
      [hint.sourceId, ...scope.params]
    );
    selected = rows[0];
  } else {
    selected = await findBestMotherProduct(args.newSpecs, context);
  }
  if (hint && normalizeId(selected?.id) !== hint.sourceId) {
    invalid('原操作的参考母件已变化或不可用，请重新核对', 'OPERATION_TARGET_CHANGED', {}, 409);
  }
  if (!selected) {
    invalid(
      `未找到与【${args.newSpecs}】同族且有有效BOM的母件，请提供参考型号或创建首版BOM`,
      'CLONE_REFERENCE_REQUIRED'
    );
  }
  if (lock) await lockCloneNamespace(selected, connection);
  const scope = locationScope(context);
  const [sources] = await connection.query(
    `SELECT ${qualifyColumns(MATERIAL_REFERENCE_COLUMNS, 'm')}, u.name AS unit_name FROM materials m
     LEFT JOIN units u ON u.id = m.unit_id AND u.status = 1 AND u.deleted_at IS NULL
     WHERE m.id = ? AND m.status = 1 AND m.deleted_at IS NULL${scope.sql}${lock ? ' FOR UPDATE' : ''}`,
    [selected.id, ...scope.params]
  );
  const source = sources[0];
  // A rolled-back candidate read cannot hold locks during model selection.
  // Recheck its complete specification after locking the actual source row.
  if (
    !source ||
    (autoMatched && !belongsToFamily(args.newSpecs, source.specs)) ||
    (hint?.sourceSpecs !== undefined && normalizedSpecs(source.specs) !== hint.sourceSpecs)
  ) {
    invalid(
      '参考物料已发生变化或不在当前可用范围，请重新核对',
      'OPERATION_TARGET_CHANGED',
      {},
      409
    );
  }
  const [boms] = await connection.query(
    `SELECT ${BOM_COLUMNS} FROM bom_masters WHERE product_id = ? AND deleted_at IS NULL
       ${hint ? 'AND id = ?' : ''}
       ${autoMatched ? 'AND approved_by IS NOT NULL' : 'AND (status = 1 OR approved_by IS NOT NULL)'}
     ORDER BY ${autoMatched ? 'approved_at DESC, id DESC' : '(status = 1) DESC, id DESC'}
     LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [source.id, ...(hint ? [hint.bomId] : [])]
  );
  if (hint && !boms.length) {
    invalid('原操作的参考BOM已变化或不可用，请重新核对', 'OPERATION_TARGET_CHANGED', {}, 409);
  }
  if (!boms.length)
    invalid(`参考物料【${source.code}】未维护${autoMatched ? '有效已审核' : '可用的'}BOM`);
  args.sourceProductKeyword = source.code;
  return {
    args,
    source,
    bom: boms[0],
    bomId: boms[0].id,
    autoMatched,
    score: autoMatched ? scoreMotherProduct(args.newSpecs, source) : null,
    snapshot: { sourceMaterial: source, sourceBom: boms[0] },
  };
}

const lineValue = (line, snake, camel, legacy) => line[snake] ?? line[camel] ?? line[legacy] ?? '';
const lineCode = (line) => lineValue(line, 'material_code', 'materialCode', 'm_code');
const lineName = (line) => lineValue(line, 'material_name', 'materialName', 'm_name');
const lineSpecs = (line) => lineValue(line, 'material_specs', 'specs', 'm_specs');
const lineUnit = (line) => lineValue(line, 'unit_name', 'unit', 'u_name');

const hasCustomQuantity = (args) =>
  args.customQuantity !== undefined && args.customQuantity !== null && args.customQuantity !== '';
const isMetreUnit = (line) => /^(米|m|meters?|metres?)$/i.test(String(lineUnit(line)).trim());

function modelWireLength(specs) {
  const match =
    String(specs || '').match(/(?:^|[-_\s])(\d+(?:\.\d+)?)M\b/i) ||
    String(specs || '').match(/(\d+(?:\.\d+)?)米/);
  return match ? Number(match[1]) : null;
}

function wireKind(line) {
  const name = String(lineName(line)).trim();
  const label = name.replace(/[（(][^）)]*[）)]/g, '').trim();
  const text = label || String(lineSpecs(line)).trim();
  if (!/电缆|线缆|电线|线材|电源线|导线|拖链线|线束|\b(?:T?RVV[P]?|wire|cable)/i.test(text))
    return 'other';
  const accessory =
    /锁头|接头|接线鼻|端子|连接器|线扣|护线|护套|套管|线夹|夹头|固定夹|扎带|标签|线槽|胶带|线架|线盘|线轴|线卡/i;
  const cableNoun = /(?:电缆(?:线|屏蔽线)?|线缆|电线|线材|电源线|导线|拖链线|线束|wire|cable)$/i;
  if (accessory.test(label) && !cableNoun.test(label)) return 'accessory';
  if (
    /开关盒|(?:内部|内接|内连|柜内|机内|箱内|板内|板间).*(?:电缆|电线|接线|连接线|导线|连线|短线|线束)|跳线|连接短线/.test(
      `${label} ${lineSpecs(line)}`
    )
  )
    return 'internal';
  return /电缆|线缆|电源线|主线|外接线|拖链线|\b(?:T?RVV[P]?|cable)/i.test(text) ? 'main' : 'wire';
}

function ambiguousWireLines(lines) {
  invalid('BOM存在多个可调整的主线材，请明确子件编码及单台用量', 'AMBIGUOUS_BOM_MATERIAL', {
    candidates: lines.slice(0, 15).map((line) => ({
      id: line.id,
      materialCode: lineCode(line),
      materialName: lineName(line),
      specs: lineSpecs(line),
      unit: lineUnit(line),
    })),
  });
}

function adjustmentLines(details, keyword) {
  if (keyword) {
    const kw = normalizedSpecs(keyword);
    const values = (line) => [lineCode(line), lineName(line), lineSpecs(line)].map(normalizedSpecs);
    const numericCode = /^\d+$/.test(kw);
    const exact = details.filter((line) =>
      numericCode ? normalizedSpecs(lineCode(line)) === kw : values(line).includes(kw)
    );
    let matches = exact.length
      ? exact
      : numericCode
        ? []
        : details.filter((line) =>
            [lineName(line), lineSpecs(line)]
              .map(normalizedSpecs)
              .some((value) => value.includes(kw))
          );
    if (
      !exact.length &&
      /^(?:主)?(?:电缆(?:线)?|线缆|电线|线材|导线|主线|T?RVV[P]?|wire|cable)$/i.test(kw)
    ) {
      matches = matches.filter((line) => !['other', 'accessory'].includes(wireKind(line)));
      const main = matches.filter((line) => wireKind(line) === 'main');
      if (main.length) matches = main;
    }
    if (!matches.length) invalid(`BOM中未找到定制子件【${keyword}】`);
    if (matches.length > 1)
      invalid(`定制子件【${keyword}】对应多个BOM位置，请指定唯一子件`, 'AMBIGUOUS_BOM_MATERIAL');
    return matches;
  }
  const main = details.filter((line) => wireKind(line) === 'main');
  const candidates = main.length ? main : details.filter((line) => wireKind(line) === 'wire');
  if (candidates.length > 1) ambiguousWireLines(candidates);
  return candidates;
}

function fixedComponentLength(line) {
  const text = `${lineName(line)} ${lineSpecs(line)}`;
  const lengths = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:M(?![A-Z0-9²³])|米)/gi)].map((match) =>
    Number(match[1])
  );
  const unique = [...new Set(lengths)];
  return unique.length === 1 ? unique[0] : null;
}

function canReuseFixedLength(line, nominalLength) {
  return (
    /^(条|根|个|只|pcs?|pieces?|ea|each)$/i.test(String(lineUnit(line)).trim()) &&
    fixedComponentLength(line) === nominalLength
  );
}

function sampleDependencies(samples) {
  const ids = (key) =>
    [
      ...new Set(samples.map((sample) => normalizeId(sample[key])).filter((id) => id !== null)),
    ].sort((left, right) => left - right);
  return {
    bomIds: ids('bomId'),
    detailIds: ids('detailId'),
    productIds: ids('productId'),
    materialIds: ids('materialId'),
  };
}

function approvedLengthSample(row) {
  if (row.approved_by === null || row.approved_by === undefined || !isMetreUnit(row)) return null;
  const nominalLength = modelWireLength(row.product_specs);
  const quantity = parseBomQuantity(row.quantity, { allowZero: true });
  const baseQuantity = Number(row.base_quantity ?? 1);
  if (
    nominalLength === null ||
    nominalLength <= 0 ||
    quantity === null ||
    !Number.isFinite(baseQuantity) ||
    baseQuantity <= 0
  )
    return null;
  const singleQuantity = quantity / baseQuantity;
  const allowance = Number((singleQuantity - nominalLength).toFixed(4));
  if (!Number.isFinite(allowance) || allowance < 0) return null;
  return {
    bomId: normalizeId(row.bom_id),
    detailId: normalizeId(row.detail_id),
    productId: normalizeId(row.product_id),
    productCode: row.product_code,
    productSpecs: row.product_specs,
    materialId: normalizeId(row.material_id),
    materialCode: row.material_code,
    quantity,
    baseQuantity,
    singleQuantity,
    nominalLength,
    allowance,
    unit: lineUnit(row),
    approvedBy: row.approved_by,
    approvedAt: row.approved_at ?? null,
  };
}

async function loadCloneWireLengthContext(reference, sourceDetails, args, context) {
  const nominalLength = modelWireLength(args.newSpecs);
  const sourceSpecs = String(reference?.source?.specs || '');
  const result = {
    sourceSpecs,
    nominalLength,
    allowance: 0,
    inferredQuantity: nominalLength,
    rule: 'nominal_model_length',
    reason: `按型号名义线长${nominalLength}米调整主线材，未推导额外领料余量`,
    samples: [],
    dependencies: sampleDependencies([]),
  };
  if (hasCustomQuantity(args)) {
    return {
      ...result,
      inferredQuantity: null,
      rule: 'explicit_quantity',
      reason: '按明确指定的单台用量调整，保留原计量单位',
    };
  }
  if (nominalLength === null) {
    return {
      ...result,
      rule: 'no_model_length',
      reason: '新型号未指定线长，完整沿用参考BOM',
    };
  }
  const connection = connectionFrom(context);
  const [line] = adjustmentLines(sourceDetails, String(args.customMaterialKeyword || '').trim());
  if (!line) {
    return {
      ...result,
      inferredQuantity: null,
      rule: 'no_external_cable',
      reason:
        nominalLength === 0
          ? '沿用参考BOM，不删除内部连接线及附件'
          : '参考BOM未含可按型号调整的主线材，其他明细原样复制',
    };
  }
  result.materialCode = lineCode(line);
  result.materialId = normalizeId(line.material_id ?? line.materialId);
  if (!isMetreUnit(line)) {
    return canReuseFixedLength(line, nominalLength)
      ? {
          ...result,
          inferredQuantity: null,
          rule: 'fixed_length_component',
          reason: `型号${nominalLength}米与原成品线缆规格一致，沿用原计件用量`,
        }
      : result;
  }
  if (!['main', 'wire'].includes(wireKind(line)) || nominalLength <= 0) return result;
  const sourceSample = approvedLengthSample({
    ...line,
    bom_id: reference.bom?.id ?? reference.bomId,
    detail_id: line.id,
    product_id: reference.source?.id,
    product_code: reference.source?.code,
    product_specs: sourceSpecs,
    material_code: lineCode(line),
    approved_by: reference.bom?.approved_by,
    approved_at: reference.bom?.approved_at,
  });
  if (sourceSample) {
    return {
      ...result,
      allowance: sourceSample.allowance,
      inferredQuantity: Number((nominalLength + sourceSample.allowance).toFixed(4)),
      rule: 'approved_source_length',
      reason: `沿用已审核参考BOM的${sourceSample.allowance}米领料余量`,
      samples: [sourceSample],
      dependencies: sampleDependencies([sourceSample]),
    };
  }
  if (result.materialId === null || !sourceSpecs) return result;
  const family = modelCore(sourceSpecs);
  const scope = locationScope(context);
  const [rows] = await connection.query(
    `SELECT bm.id AS bom_id, bd.id AS detail_id,
            m.id AS product_id, m.code AS product_code, m.specs AS product_specs,
            bd.material_id, component.code AS material_code,
            bd.quantity, bd.base_quantity, u.name AS unit_name,
            bm.approved_by, bm.approved_at
     FROM materials m
     JOIN bom_masters bm ON bm.product_id = m.id
       AND bm.deleted_at IS NULL AND bm.approved_by IS NOT NULL
     JOIN bom_details bd ON bd.bom_id = bm.id AND bd.material_id = ?
     JOIN materials component ON component.id = bd.material_id
       AND component.status = 1 AND component.deleted_at IS NULL
     LEFT JOIN units u ON u.id = bd.unit_id AND u.status = 1 AND u.deleted_at IS NULL
     WHERE m.status = 1 AND m.deleted_at IS NULL${scope.sql}
       AND m.specs LIKE ? ESCAPE '='
       AND bm.id = (
         SELECT newer.id FROM bom_masters newer WHERE newer.product_id = bm.product_id
           AND newer.deleted_at IS NULL AND newer.approved_by IS NOT NULL
         ORDER BY newer.approved_at DESC, newer.id DESC LIMIT 1
       )
     ORDER BY m.id, bd.id FOR SHARE`,
    [result.materialId, ...scope.params, `${family.replace(/[=%_]/g, '=$&')}%`]
  );
  const counts = new Map();
  for (const row of rows) counts.set(row.bom_id, (counts.get(row.bom_id) || 0) + 1);
  const samples = rows
    .filter((row) => {
      const standard = normalizedSpecs(row.product_specs).match(
        /^(.+?)[-_\s]\d+(?:\.\d+)?(?:M|米)$/
      );
      return (
        standard &&
        standard[1] === family &&
        normalizeId(row.material_id) === result.materialId &&
        row.material_code === result.materialCode &&
        counts.get(row.bom_id) === 1
      );
    })
    .map(approvedLengthSample)
    .filter(Boolean)
    .sort((left, right) => left.bomId - right.bomId || left.detailId - right.detailId);
  if (!samples.length) return result;
  const allowances = [...new Set(samples.map((sample) => sample.allowance))];
  if (allowances.length !== 1) {
    return { ...result, reason: '同系列已审核标准样本的领料余量不一致，按型号名义线长调整' };
  }
  return {
    ...result,
    allowance: allowances[0],
    inferredQuantity: Number((nominalLength + allowances[0]).toFixed(4)),
    rule: 'approved_family_length',
    reason: `沿用同系列、同线材已审核标准BOM的${allowances[0]}米领料余量`,
    samples,
    dependencies: sampleDependencies(samples),
  };
}

function deriveCloneAdjustments(sourceDetails, args, wireLengthContext = null) {
  const details = sourceDetails.map((line) => ({ ...line }));
  const keyword = String(args.customMaterialKeyword || '').trim();
  const explicitQuantity = hasCustomQuantity(args);
  const wireLength = explicitQuantity
    ? Number(args.customQuantity)
    : modelWireLength(args.newSpecs);
  if (
    wireLength !== null &&
    (!Number.isFinite(wireLength) || wireLength < 0 || (explicitQuantity && wireLength === 0))
  )
    invalid('定制子件用量必须大于0');
  if (keyword && wireLength === null) invalid('定制子件请同时提供单台用量或新型号的线长');
  const targets = wireLength === null ? [] : adjustmentLines(details, keyword);
  const selected = keyword ? targets[0] : null;
  if (wireLength === 0 && targets.length) {
    invalid('0M型号请参照不含主电缆的BOM；删除线材请使用BOM删除功能');
  }
  const adjustments = [];
  for (const line of targets) {
    if ((!selected || !explicitQuantity) && !isMetreUnit(line)) {
      if (!explicitQuantity && canReuseFixedLength(line, wireLength)) continue;
      invalid(
        `线材【${lineCode(line)}】单位不是米，请选择对应长度的线材编码，或明确该子件的单台用量`,
        'CLONE_WIRE_UNIT_MISMATCH'
      );
    }
    const base = Number(line.base_quantity ?? line.baseQuantity ?? 1);
    if (!Number.isFinite(base) || base <= 0) invalid('参考BOM子件基数无效');
    const oldQuantity = parseBomQuantity(line.quantity, { allowZero: true });
    if (oldQuantity === null) invalid('参考BOM子件用量无效');
    const inferredQuantity =
      !explicitQuantity &&
      wireLengthContext?.nominalLength === wireLength &&
      Number.isFinite(wireLengthContext.inferredQuantity) &&
      wireLengthContext.inferredQuantity > 0 &&
      (!wireLengthContext.materialCode || wireLengthContext.materialCode === lineCode(line))
        ? wireLengthContext.inferredQuantity
        : wireLength;
    if (Math.abs(oldQuantity / base - inferredQuantity) < 1e-8) continue;
    line.quantity = inferredQuantity * base;
    adjustments.push({
      materialCode: lineCode(line),
      materialName: lineName(line),
      oldQty: oldQuantity / base,
      newQty: inferredQuantity,
      unit: lineUnit(line),
    });
  }
  if (explicitQuantity && !selected && !targets.length)
    invalid('未找到可调整的线材，请指定定制子物料编码');
  return {
    details,
    adjustments,
    wireLength,
    wireLengthContext,
    args: {
      ...args,
      ...(selected ? { customMaterialKeyword: lineCode(selected) || keyword } : {}),
    },
  };
}

function getCloneCodePattern(code) {
  const sourceCode = String(code || '').trim();
  if (/^\d{7,12}$/.test(sourceCode)) {
    const digits = sourceCode.length > 8 ? 3 : 2;
    return { prefix: sourceCode.slice(0, -digits), digits };
  }
  const match = sourceCode.match(/^(.*?)(\d{2,4})$/);
  return match ? { prefix: match[1], digits: match[2].length } : null;
}

async function nextCloneCode(source, connection, specifiedCode) {
  connectionFrom({ connection });
  if (specifiedCode !== undefined && specifiedCode !== null && typeof specifiedCode !== 'string')
    invalid('新物料编码格式无效');
  let code = String(specifiedCode || '').trim();
  if (code.length > 50) invalid('新物料编码不能超过50个字符');
  if (!code) {
    await lockCloneNamespace(source, connection);
    const [categories] = source.category_id
      ? await connection.query(
          'SELECT id, code FROM categories WHERE id = ? AND status = 1 AND deleted_at IS NULL FOR UPDATE',
          [source.category_id]
        )
      : [[]];
    const categoryPrefix = categories[0]?.code;
    const sourceCode = String(source.code || '').trim();
    const categoryNumber =
      categoryPrefix &&
      sourceCode.startsWith(categoryPrefix) &&
      /^\d{3}$/.test(sourceCode.slice(categoryPrefix.length));
    // A real category prefix defines its own three-digit namespace even for
    // long component codes. A four-digit guess could cross into its neighbour.
    if (categoryNumber) {
      code = await nextCategoryCode(source.category_id, categoryPrefix, connection);
    } else {
      const pattern = getCloneCodePattern(sourceCode);
      if (pattern?.prefix) {
        const [rows] = await connection.query(
          `SELECT code FROM materials WHERE code >= ? AND code <= ? AND LENGTH(code) = ?
           ORDER BY code DESC FOR UPDATE`,
          [
            `${pattern.prefix}${'0'.repeat(pattern.digits)}`,
            `${pattern.prefix}${'9'.repeat(pattern.digits)}`,
            pattern.prefix.length + pattern.digits,
          ]
        );
        const maximum = rows.reduce((value, row) => {
          const suffix = String(row.code).slice(pattern.prefix.length);
          return new RegExp(`^\\d{${pattern.digits}}$`).test(suffix)
            ? Math.max(value, Number(suffix))
            : value;
        }, 0);
        if (maximum >= 10 ** pattern.digits - 1) {
          invalid(
            '参考物料的编码序号已用完，请维护编码规则或指定新编码',
            'MATERIAL_CODE_EXHAUSTED',
            {},
            409
          );
        }
        code = pattern.prefix + String(maximum + 1).padStart(pattern.digits, '0');
      } else code = `${source.code}_COPY`;
    }
  }
  if (!code || code.length > 50) invalid('自动编码超出字段长度，请指定新物料编码');
  const [existing] = await connection.query(
    'SELECT id, code FROM materials WHERE code = ? FOR UPDATE',
    [code]
  );
  if (existing.length)
    invalid(`目标物料编码【${code}】已存在，请指定其它编码`, 'MATERIAL_CODE_EXISTS', {}, 409);
  return code;
}

module.exports = {
  findBestMotherProduct,
  resolveCloneReference,
  deriveCloneAdjustments,
  loadCloneWireLengthContext,
  nextCloneCode,
  getCloneCodePattern,
  scoreMotherProduct,
};
