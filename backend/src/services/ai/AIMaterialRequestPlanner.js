const { pool } = require('../../config/db');
const { operationError } = require('../../utils/operationIdentity');
const { materialCatalogueScope, isPurchasedSource } = require('./AIMaterialProcurementPolicy');
const {
  getMaterialCreationConstraints,
  normalizeCreationPrompt,
  getMaterialCreationIntent,
  hasExplicitBomCreationRequest,
} = require('./aiMaterialCreateIntent');
const { normalizeMaterialType, selectMaterialCreationTool } = require('./AIMaterialCreationPolicy');
const {
  trustedMaterialRequestContinuation,
  materialRequestCancelled,
} = require('./aiMaterialRequestContinuation');

// This authority exists only inside one server-owned model conversation. It
// cannot be supplied by a request body, imported transcript or model JSON.
const conversations = new WeakMap();
const sourceText = (value) =>
  normalizeCreationPrompt(String(value ?? ''))
    .normalize('NFKC')
    .trim()
    .replace(/\s+/gu, ' ');
const canonical = (value) => sourceText(value).toUpperCase();
const creationNames = new Set(['create_material', 'clone_material_and_bom']);
const optionalFields = [
  'name',
  'code',
  'unitName',
  'safetyStock',
  'materialType',
  'categoryKeyword',
  'managerKeyword',
  'materialSourceType',
  'materialSource',
  'customMaterialKeyword',
  'customQuantity',
];
const literalFields = [
  'name',
  'code',
  'unitName',
  'categoryKeyword',
  'managerKeyword',
  'materialSource',
  'customMaterialKeyword',
];
const text = (description) => ({ type: 'string', maxLength: 200, description });

const fields = {
  instructionEvidence: {
    type: 'string',
    minLength: 1,
    maxLength: 1000,
    description:
      '新增时引用当前用户完整办理句；续答时引用当前短答原话（如“自己做的”），不能引用旧任务替代本句。查询、解释、取消、感谢不用于新增。',
  },
  specs: text('要保存的新规格完整值，保留全部空格、大小写、米数与后缀；不能截取母件型号。'),
  requestedSpecs: {
    type: 'array',
    minItems: 1,
    maxItems: 6,
    uniqueItems: true,
    items: text('本次原话中一个完整的新规格'),
    description:
      '批量请求的全部完整新规格，避免先建一个就结束；单项可省略。每项均须对应原话并分别核验。',
  },
  bomAction: {
    type: 'string',
    enum: ['auto', 'archive', 'copy'],
    description:
      'auto按真实参考和物料类型决定；archive用户只要档案或BOM以后维护；copy用户明确要复制BOM。类型和采购/自制/外协来源分别处理。',
  },
  searchKeywords: {
    type: 'array',
    minItems: 1,
    maxItems: 4,
    uniqueItems: true,
    items: text(
      '用户给出的参考编码、母型号、名称或型号系列，用于读取实际目录候选；不要把新后缀作为母型号。'
    ),
    description: '按原话语义提炼的参考检索词，不代表已选择参考；服务端返回真实候选后再选择。',
  },
  referenceMaterialKeyword: text(
    '仅用户明确指定的原参考编码或完整型号；未指定时省略，先取得真实候选。'
  ),
  name: text('用户明确要求的新物料名称；未指定时省略并继承真实参考。'),
  code: text('仅用户明确指定的新编码；参考编码不填此项，未指定由数据库发号。'),
  unitName: text('用户明确指定的计量单位原值；未指定时继承参考。'),
  safetyStock: {
    type: 'number',
    minimum: 0,
    maximum: 1000000000,
    description: '用户明确指定的安全库存。',
  },
  materialType: {
    type: 'string',
    enum: ['finished_goods', 'semi_finished', 'component', 'raw_material', 'packaging'],
    description:
      '从用户明确的物料用途/类型语义提取；未明确时省略，按真实候选主档继承，不能按首位或分类祖先名称猜测。',
  },
  categoryKeyword: text(
    '用户明确选择分类时提取原话里的名称、编码或完整路径；“沿用参考分类”省略，但“沿用3001003/塑胶件”仍提取命名目标，不把动作词当分类名，不臆造分类编码。'
  ),
  managerKeyword: text('用户明确指定的负责人真实姓名或账号；未指定则继承参考。'),
  materialSourceType: {
    type: 'string',
    enum: ['external', 'internal', 'outsourced'],
    description:
      '用户明确说买来/外购为external，自己生产为internal，交给外厂加工为outsourced；未明确时省略并继承真实来源。',
  },
  materialSource: text('用户明确指定的来源基础资料名称或代码，未指定时省略。'),
  materialSourceEvidence: text(
    '续答中改变采购/自制/外协来源时，引用当前原话的完整短句，如“自己做的”；旧来源不代表本句要求。'
  ),
  materialTypeEvidence: text(
    '续答中改变物料类型时引用当前原话的完整短句；未修改时保留原已核验类型。'
  ),
  bomActionEvidence: text(
    '续答中改变只建档/复制BOM要求时引用当前原话，其他字段补答不改变原BOM要求。'
  ),
  safetyStockEvidence: text(
    '续答用口语改变安全库存时引用当前原话完整短句；没有新要求时保留原库存。'
  ),
  customQuantityEvidence: text('续答用口语改变子件单台用量时引用当前原话完整短句。'),
  customMaterialKeyword: text('用户明确要求调整绝对单台用量的BOM子件原话名称或编码。'),
  customQuantity: {
    type: 'number',
    minimum: 0.0001,
    maximum: 100000,
    description: '仅明确指定子件绝对单台用量时使用；型号米数不直接填写此项。',
  },
  specsBase: text(
    '只在用户用口语描述新型号时填写原话中的完整母型号，例如在原型号后加DH；服务端计算变体，不能凭空创造型号。'
  ),
  specsSuffix: text('用户明确要追加的完整型号后缀原值。'),
  specsSeparator: {
    type: 'string',
    enum: [' ', '-', '/', '.', ''],
    description: '追加后缀的分隔符；独立版本后缀默认空格。',
  },
  specsFind: text('用户明确要替换的原型号片段，例如0M；必须在母型号中恰好出现一次。'),
  specsReplace: text('用户明确指定的替换片段，例如5M。'),
};

function invalid(message, code = 'MATERIAL_REQUEST_MISMATCH', extra) {
  const error = operationError(message, 400, code);
  if (extra) error.extra = extra;
  throw error;
}

function beginMaterialModelPlanning(request, materialContinuation) {
  const currentTargets = getMaterialCreationConstraints(request.userPrompt, request.history);
  let continuation = trustedMaterialRequestContinuation(materialContinuation, request);
  if (
    continuation &&
    currentTargets.some(
      (target) =>
        !continuation.targets.some(
          (previous) => canonical(previous.specs) === canonical(target.specs)
        )
    )
  )
    continuation = null;
  conversations.set(request, {
    prompt: sourceText(request.userPrompt),
    userId: request.user.id,
    targets: new Map(),
    continuation,
    requestedSpecs: new Map(
      (currentTargets.length ? currentTargets : continuation?.targets || []).map((target) => [
        canonical(target.specs),
        sourceText(target.specs),
      ])
    ),
  });
}

function conversation(request) {
  const state = conversations.get(request);
  return state &&
    state.userId === request?.user?.id &&
    state.prompt === sourceText(request.userPrompt)
    ? state
    : null;
}

function getSemanticMaterialTargets(request) {
  const state = conversation(request);
  return state
    ? [...state.targets.values()]
        .filter((target) => !target.completed)
        .map((target) => ({
          specs: target.specs,
          ...target.fields,
          ...(target.explicitReference
            ? { referenceMaterialKeyword: target.explicitReference }
            : {}),
          ...(target.requiresCategoryChoice ? { requiresCategoryChoice: true } : {}),
          bomAction: target.bomAction,
        }))
    : [];
}

function getSemanticMaterialTarget(request, specs) {
  return conversation(request)?.targets.get(canonical(specs)) || null;
}

function getMaterialRequestDialogue(request) {
  return conversation(request)?.continuation || null;
}

function pendingMaterialRequest(request) {
  const state = conversation(request);
  if (!state || materialRequestCancelled(withoutQuotes(state.prompt))) return null;
  const targets = getSemanticMaterialTargets(request);
  const inherited = !state.targets.size ? state.continuation?.targets : null;
  if (!targets.length && !inherited?.length) return null;
  return {
    version: 1,
    userId: state.userId,
    originalPrompt: (state.continuation
      ? state.continuation.originalPrompt + '\n' + state.prompt
      : state.prompt
    ).slice(0, 16000),
    targets: targets.length ? targets : inherited,
  };
}

function getUnpreparedSemanticSpecs(request) {
  const state = conversation(request);
  return state
    ? [...state.requestedSpecs].filter(([key]) => !state.targets.has(key)).map(([, specs]) => specs)
    : [];
}

const prohibitedInstruction = (value) =>
  /(?:不要|(?<!分)(?:别|別)|暂不|暫不|先不|无需|無需|不需要)\s*(?:再|帮我|幫我)?\s*(?:新增|新建|建档|建檔|创建物料|創建物料|建立档案|建立檔案|开料号|開料號)/u.test(
    value
  ) ||
  /只查|只查询|只查詢|仅查询|僅查詢|只看|只解释|只解釋|只是(?:想)?(?:问|問|了解|知道|解释|解釋)/u.test(
    value
  );
const withoutQuotes = (value) =>
  value.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ');
const regexLiteral = (value) =>
  value.replace(/[.*+?^{}()|[\]\\]/gu, '\\$&').replace(/\$/gu, '\\$&');
function literalOccurrence(value, sources) {
  const pattern = new RegExp(regexLiteral(sourceText(value)), 'iu');
  for (const source of sources) {
    const match = source.match(pattern);
    if (match) return match[0];
  }
  return null;
}

function normalizedCategoryKeyword(value, sources) {
  if (typeof value !== 'string' || !sourceText(value)) return undefined;
  const literal = sourceText(value);
  const quoted = sources.some((source) =>
    [...source.matchAll(/“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"]*)"|'([^']*)'/gu)].some(
      (match) => canonical(match.slice(1).find((part) => part !== undefined)) === canonical(literal)
    )
  );
  if (quoted) return literal;
  // Only a complete reference-inheritance directive omits the category. A
  // named target after "沿用" still selects that category and must survive.
  if (
    /^(?:(?:沿用|继承|繼承|保留|保持)\s*(?:(?:参考|參考|母件|原来|原來|原有|现有|現有|原|物料|档案|檔案|主数据|主數據|分类|分類|的|一致|相同|原样|原樣|不变|不變)\s*)*|(?:同|跟)(?:参考|參考|母件)\s*(?:物料|档案|檔案|的|分类|分類|一致|相同)*|不改|不变|不變)$/u.test(
      literal
    )
  )
    return undefined;
  const named = literal.replace(/^(?:沿用|继承|繼承|采用|採用|使用)\s*/u, '');
  return literalOccurrence(named, sources) || named;
}

function validateRequestedTarget(args, request, state) {
  if (state.continuation && !state.continuation.canMutateForCurrentTurn)
    invalid('当前补答仅要求查询、解释、感谢或取消，未执行新增', 'MUTATION_INTENT_REQUIRED');
  let instruction = sourceText(args.instructionEvidence);
  if (
    state.continuation &&
    !canonical(state.prompt).includes(canonical(instruction)) &&
    canonical(state.continuation.originalPrompt).includes(canonical(instruction))
  ) {
    const answerEvidence = [
      'materialSourceEvidence',
      'materialTypeEvidence',
      'bomActionEvidence',
      'safetyStockEvidence',
      'customQuantityEvidence',
    ]
      .map((field) => args[field])
      .find(
        (value) =>
          typeof value === 'string' &&
          sourceText(value) &&
          canonical(state.prompt).includes(canonical(value))
      );
    if (answerEvidence) instruction = sourceText(answerEvidence);
  }
  if (
    instruction.length < (state.continuation ? 1 : 4) ||
    !canonical(state.prompt).includes(canonical(instruction))
  )
    invalid('未能将物料办理意图对应到当前用户原话，请重新理解本次请求');
  // These are explicit exclusions, not a list of permitted command phrases.
  // Questions such as "能帮我建一个吗" remain ordinary actionable requests.
  const activePrompt = withoutQuotes(state.prompt);
  const readThenCreate =
    /(?:然后|然後|随后|隨後|并|並|再)\s*(?:请|請|帮我|幫我|给我|給我)?\s*(?:新增|新建|建档|建檔|创建|創建|建立|开|開)/u.test(
      activePrompt
    );
  if (
    prohibitedInstruction(instruction) ||
    (prohibitedInstruction(activePrompt) && !readThenCreate) ||
    (/^(?:(?:请|請|帮我|幫我|麻烦|麻煩)\s*)?(?:查询|查詢|查看|检索|檢索|检查|檢查)/u.test(
      activePrompt
    ) &&
      /结果|結果|记录|記錄|状态|狀態|流程|原因/u.test(activePrompt) &&
      !readThenCreate) ||
    (/之前|上次|原话|原話|曾经|曾經/u.test(activePrompt) &&
      /为什么|為什麼|为啥|為啥|解释|解釋|失败|失敗|原因/u.test(activePrompt) &&
      !/[，,。；;]\s*(?:现在|現在|这次|這次|重新|继续|繼續|请|請|帮我|幫我)[^，,。；;]{0,30}(?:新增|新建|建档|建檔|创建|創建|建立|开|開)/u.test(
        activePrompt
      ))
  )
    invalid('当前原话仅要求查询、解释或明确不建档，未执行新增', 'MUTATION_INTENT_REQUIRED');
  const quotedExamples = [
    ...state.prompt.matchAll(/“([^”]*)”|「([^」]*)」|『([^』]*)』|"([^"]*)"|'([^']*)'/gu),
  ].map((match) => match.slice(1).find((value) => value !== undefined));
  if (quotedExamples.some((value) => canonical(value).includes(canonical(instruction))))
    invalid('引用的旧请求或示例不能作为当前新增指令', 'MUTATION_INTENT_REQUIRED');
  const constraints = getMaterialCreationConstraints(request.userPrompt, request.history);
  const inherited = constraints.find((target) => canonical(target.specs) === canonical(args.specs));
  const textSources = [state.prompt];
  const pending = state.continuation?.targets.find(
    (target) => canonical(target.specs) === canonical(args.specs)
  );
  if (pending) textSources.push(sourceText(state.continuation.originalPrompt));
  // Established unfinished-task continuations keep their original literal
  // target. Arbitrary historical examples do not become new write authority.
  if (inherited) {
    const previous = request.history?.findLast((entry) => entry.role === 'user');
    if (previous) textSources.push(sourceText(previous.content));
  }
  const includes = (value) =>
    textSources.some((valueText) => canonical(valueText).includes(canonical(value)));
  let specs = sourceText(args.specs);
  const composing = args.specsBase !== undefined;
  if (composing) {
    if (!includes(args.specsBase)) invalid('原型号无法对应到用户给出的物料');
    let composed = literalOccurrence(args.specsBase, textSources);
    if ((args.specsFind === undefined) !== (args.specsReplace === undefined))
      invalid('型号替换必须同时给出原片段和新片段');
    if (args.specsFind !== undefined) {
      if (!includes(args.specsFind) || !includes(args.specsReplace))
        invalid('型号替换片段与用户原话不一致');
      const findPattern = new RegExp(regexLiteral(sourceText(args.specsFind)), 'giu');
      if ([...composed.matchAll(findPattern)].length !== 1) invalid('原型号中待替换片段不唯一');
      composed = composed.replace(findPattern, literalOccurrence(args.specsReplace, textSources));
    }
    if (args.specsSuffix !== undefined) {
      if (!includes(args.specsSuffix)) invalid('新型号后缀与用户原话不一致');
      composed += (args.specsSeparator ?? ' ') + literalOccurrence(args.specsSuffix, textSources);
    }
    if (args.specsFind === undefined && args.specsSuffix === undefined)
      invalid('请说明新型号相对原型号的具体变化');
    if (canonical(composed) !== canonical(specs)) invalid('新型号与用户要求的变体不一致');
    specs = sourceText(composed);
  } else {
    if (!includes(specs) && !pending) invalid('新规格无法对应到用户原话，未创建物料');
    if (constraints.length && !inherited) invalid('新规格与原请求的完整型号不一致，未创建物料');
    specs = pending ? sourceText(pending.specs) : literalOccurrence(specs, textSources);
  }
  if (!specs || specs.length > 200) invalid('新规格需为完整的1至200字符');
  for (const field of literalFields) {
    if (
      args[field] !== undefined &&
      !includes(args[field]) &&
      canonical(pending?.[field]) !== canonical(args[field])
    )
      invalid('字段【' + field + '】未由用户明确提供，请保留真实参考值');
  }
  if (args.referenceMaterialKeyword && !includes(args.referenceMaterialKeyword))
    invalid('指定参考无法对应用户原话，请先读取真实候选');
  if (args.code && canonical(args.code) === canonical(args.referenceMaterialKeyword))
    invalid('不能把参考编码当作新编码');
  return specs;
}

function categoryAncestors(categoryId, byId) {
  const ancestors = [];
  const visited = new Set();
  let category = byId.get(Number(categoryId));
  while (category && !visited.has(Number(category.id))) {
    visited.add(Number(category.id));
    ancestors.unshift(category);
    category = byId.get(Number(category.parent_id));
  }
  return ancestors;
}

function categoryPath(categoryId, byId) {
  return categoryAncestors(categoryId, byId)
    .map((category) => category.name)
    .join(' / ');
}

function categoryResolution(keyword, categories, byId) {
  if (!keyword) return null;
  const key = canonical(keyword);
  const codes = categories.filter((category) => canonical(category.code) === key);
  const segments = sourceText(keyword)
    .split(/\s*(?:>|›|→|\/|／)\s*/u)
    .filter(Boolean);
  const matches = codes.length
    ? codes
    : categories.filter((category) => {
        if (canonical(category.name) === key) return true;
        if (segments.length < 2) return false;
        const tail = categoryAncestors(category.id, byId).slice(-segments.length);
        return (
          tail.length === segments.length &&
          tail.every((part, index) =>
            [part.code, part.name].some((value) => canonical(value) === canonical(segments[index]))
          )
        );
      });
  const selected = matches.length === 1 ? matches[0] : null;
  const ancestors = selected ? categoryAncestors(selected.id, byId) : [];
  return {
    keyword,
    unique: Boolean(
      selected && Number(selected.level) >= 2 && selected.parent_id && !ancestors[0]?.parent_id
    ),
    matches: matches.map((category) => ({
      code: category.code,
      name: category.name,
      path: categoryPath(category.id, byId),
      level: category.level,
    })),
  };
}

const escapedLike = (value) => '%' + value.replace(/[!%_]/gu, (char) => '!' + char) + '%';

function comparableReferenceCandidates(candidates, targetFields, specs) {
  let peers = candidates.filter((row) => canonical(row.specs) === canonical(specs));
  const constraints = [
    (row) =>
      !targetFields.materialType ||
      normalizeMaterialType(row.materialType) === normalizeMaterialType(targetFields.materialType),
    (row) =>
      !targetFields.materialSourceType ||
      row.materialSourceType === targetFields.materialSourceType,
    (row) =>
      !targetFields.categoryKeyword ||
      [row.categoryCode, row.categoryName, row.categoryPath].some(
        (value) => canonical(value) === canonical(targetFields.categoryKeyword)
      ),
    (row) => !targetFields.name || canonical(row.name) === canonical(targetFields.name),
    (row) => !targetFields.unitName || canonical(row.unitName) === canonical(targetFields.unitName),
  ];
  for (const constraint of constraints) {
    const matches = peers.filter(constraint);
    if (matches.length) peers = matches;
  }
  return peers;
}

function materialReferenceChoice(candidates, targetFields, specs) {
  const prefixes = candidates.filter(
    (row) => canonical(specs).startsWith(canonical(row.specs)) && canonical(row.specs)
  );
  const length = prefixes.reduce(
    (maximum, row) => Math.max(maximum, canonical(row.specs).length),
    0
  );
  const closest = prefixes.find((row) => canonical(row.specs).length === length);
  return closest ? comparableReferenceCandidates(candidates, targetFields, closest.specs) : [];
}

function referenceCopiesBom(candidate, targetFields, bomAction) {
  return (
    selectMaterialCreationTool(
      { ...targetFields, bomAction },
      {
        materialType: candidate.materialType,
        purchased: candidate.isPurchased ?? candidate.materialSourceType === 'external',
        hasBom: candidate.hasApprovedBom,
      }
    ) === 'clone_material_and_bom'
  );
}

function unmentionedReferenceFeatures(candidate, specs, prompt) {
  const standard = /^(?:YA|HD\d+|JH\d+|BF\d+|\d+(?:\.\d+)?(?:M|W)|Z|HQ|BR|PS|MS|SHKJ)$/iu;
  const extras = sourceText(candidate.specs)
    .split(/\s+/u)
    .slice(1)
    .flatMap((token) => token.split(/[()（）/_+]+/u))
    .filter((token) => /[A-Za-z]/u.test(token) && token.length > 1);
  return [
    ...new Set(
      extras.filter(
        (token) =>
          !standard.test(token) &&
          !canonical(specs).includes(canonical(token)) &&
          !canonical(prompt).includes(canonical(token))
      )
    ),
  ];
}

async function loadMaterialCreationContext(args, context) {
  const connection = context.connection || pool;
  const scope = materialCatalogueScope(context, 'm');
  const keywords = [
    ...new Set(
      [args.referenceMaterialKeyword, ...(args.searchKeywords || [])]
        .filter((value) => typeof value === 'string' && value.trim())
        .map(sourceText)
    ),
  ];
  const terms = keywords.map(
    () => "(m.code = ? OR m.specs = ? OR m.specs LIKE ? ESCAPE '!' OR m.name LIKE ? ESCAPE '!')"
  );
  const params = keywords.flatMap((value) => [
    value,
    value,
    escapedLike(value),
    escapedLike(value),
  ]);
  const keywordSlots = keywords.map(() => '?').join(',');
  const [rows] = await connection.query(
    'SELECT m.id, m.code, m.name, m.specs, m.material_type, m.category_id, m.unit_id, ' +
      'm.material_source_id, c.code AS category_code, c.name AS category_name, ' +
      'u.name AS unit_name, s.code AS source_code, s.name AS source_name, s.type AS source_type ' +
      'FROM materials m LEFT JOIN categories c ON c.id = m.category_id AND c.status = 1 AND c.deleted_at IS NULL ' +
      'LEFT JOIN units u ON u.id = m.unit_id AND u.status = 1 AND u.deleted_at IS NULL ' +
      'LEFT JOIN material_sources s ON s.id = m.material_source_id AND s.status = 1 AND s.deleted_at IS NULL ' +
      'WHERE m.status = 1 AND m.deleted_at IS NULL' +
      scope.sql +
      ' AND (' +
      terms.join(' OR ') +
      ') ORDER BY CASE WHEN m.code IN (' +
      keywordSlots +
      ') THEN 0 WHEN m.specs IN (' +
      keywordSlots +
      ') THEN 1 ELSE 2 END, m.id LIMIT 121',
    [...scope.params, ...params, ...keywords, ...keywords]
  );
  const [categories] = await connection.query(
    'SELECT id, code, name, parent_id, level FROM categories WHERE status = 1 AND deleted_at IS NULL ORDER BY id'
  );
  const byId = new Map(categories.map((category) => [Number(category.id), category]));
  const exact = new Set(keywords.map(canonical));
  const ordered = rows
    .map((row) => ({
      row,
      rank: exact.has(canonical(row.code)) ? 3 : exact.has(canonical(row.specs)) ? 2 : 1,
    }))
    .sort((left, right) => right.rank - left.rank || Number(left.row.id) - Number(right.row.id));
  // Include different kinds/sources before filling nearby variants. A shared
  // specification is not proof that the rows serve the same business purpose.
  const selected = [];
  const groups = new Set();
  for (const entry of ordered) {
    const group = [entry.row.material_type, entry.row.category_id, entry.row.source_type].join(':');
    if (entry.rank >= 2 || !groups.has(group)) {
      selected.push(entry.row);
      groups.add(group);
    }
    if (selected.length >= 20) break;
  }
  for (const entry of ordered) {
    if (selected.length >= 20) break;
    if (!selected.some((row) => row.id === entry.row.id)) selected.push(entry.row);
  }
  const ids = selected.map((row) => Number(row.id));
  const [boms] = ids.length
    ? await connection.query(
        'SELECT id, product_id, version, approved_by FROM bom_masters WHERE status = 1 AND deleted_at IS NULL ' +
          'AND product_id IN (' +
          ids.map(() => '?').join(',') +
          ') ORDER BY id DESC',
        ids
      )
    : [[]];
  const candidates = selected.map((row) => {
    const ownBoms = boms.filter((bom) => Number(bom.product_id) === Number(row.id));
    const approved = ownBoms.find((bom) => bom.approved_by != null);
    return {
      id: Number(row.id),
      code: row.code,
      name: row.name,
      specs: row.specs,
      materialType: normalizeMaterialType(row.material_type) || row.material_type || null,
      categoryCode: row.category_code,
      categoryName: row.category_name,
      categoryPath: categoryPath(row.category_id, byId),
      unitName: row.unit_name,
      materialSource: row.source_name,
      materialSourceType: row.source_type,
      isPurchased: isPurchasedSource({
        code: row.source_code,
        name: row.source_name,
        type: row.source_type,
        status: 1,
        deleted_at: null,
      }),
      hasApprovedBom: Boolean(approved),
      approvedBomId: approved?.id ?? null,
      hasEnabledBom: ownBoms.length > 0,
      canInheritRequiredFields: Boolean(row.category_code && row.unit_name && row.source_name),
    };
  });
  const categoryKeywords = [args.categoryKeyword, args.name, ...keywords]
    .filter(Boolean)
    .map(canonical);
  const matchingCategories = categories
    .filter((category) =>
      categoryKeywords.some(
        (keyword) =>
          canonical(category.code) === keyword || canonical(category.name).includes(keyword)
      )
    )
    .slice(0, 12)
    .map((category) => ({
      code: category.code,
      name: category.name,
      path: categoryPath(category.id, byId),
      level: category.level,
    }));
  return {
    candidates,
    categories: matchingCategories,
    ...(args.categoryKeyword
      ? { categoryResolution: categoryResolution(args.categoryKeyword, categories, byId) }
      : {}),
    hasMoreCandidates: rows.length > 120 || ordered.length > candidates.length,
    note: '候选按检索相关性展示，排序不代表已经选定参考。按名称、真实类型、完整分类、来源、型号和BOM共同核对；分类树名称和编码首位不作为物料类型依据。',
  };
}

async function prepareMaterialCreation(args, context) {
  const request = context.req;
  const state = conversation(request);
  if (!state) invalid('需求理解只能来自当前服务器模型会话', 'MATERIAL_MODEL_CONTEXT_REQUIRED');
  const specs = validateRequestedTarget(args, request, state);
  if (state.targets.get(canonical(specs))?.completed)
    invalid('该型号已在本次请求中完成新增，不重复建立档案', 'MATERIAL_TARGET_ALREADY_CREATED');
  const requested = getMaterialCreationConstraints(request.userPrompt, request.history).find(
    (target) => canonical(target.specs) === canonical(specs)
  );
  const intent = getMaterialCreationIntent(request.userPrompt, request.history);
  const previousTarget = state.continuation?.targets.find(
    (target) => canonical(target.specs) === canonical(specs)
  );
  const currentIntent = getMaterialCreationIntent(request.userPrompt);
  const currentEvidence = (field) =>
    typeof args[field] === 'string' &&
    sourceText(args[field]).length > 0 &&
    canonical(state.prompt).includes(canonical(args[field]));
  const currentLiteral = (value) =>
    typeof value === 'number'
      ? [...state.prompt.matchAll(/\d+(?:\.\d+)?/gu)].some((match) => Number(match[0]) === value)
      : canonical(state.prompt).includes(canonical(value));
  const declaredNow = Object.fromEntries(
    optionalFields
      .filter((field) => args[field] !== undefined)
      .filter((field) => {
        if (!previousTarget || canonical(previousTarget[field]) === canonical(args[field]))
          return true;
        if (field === 'materialSourceType')
          return (
            currentIntent.sourceType === args[field] || currentEvidence('materialSourceEvidence')
          );
        if (field === 'materialType')
          return (
            currentIntent.materialType === args[field] || currentEvidence('materialTypeEvidence')
          );
        if (field === 'safetyStock' || field === 'customQuantity')
          return (
            currentLiteral(args[field]) &&
            (currentEvidence(field + 'Evidence') ||
              (field === 'safetyStock'
                ? /安全库存|安全庫存|safetyStock/iu.test(state.prompt)
                : /用量|线长|線長|customQuantity/iu.test(state.prompt)))
          );
        return currentLiteral(args[field]);
      })
      .map((field) => [field, args[field]])
  );
  const targetFields = {
    ...Object.fromEntries(
      optionalFields
        .filter((field) => previousTarget?.[field] !== undefined)
        .map((field) => [field, previousTarget[field]])
    ),
    ...declaredNow,
  };
  const previous = request.history?.findLast((entry) => entry.role === 'user');
  for (const field of literalFields) {
    if (targetFields[field] !== undefined)
      targetFields[field] =
        literalOccurrence(targetFields[field], [state.prompt, sourceText(previous?.content)]) ||
        targetFields[field];
  }
  for (const field of optionalFields) {
    if (field !== 'categoryKeyword' && requested?.[field] !== undefined)
      targetFields[field] = requested[field];
  }
  const categorySources = [
    state.prompt,
    sourceText(previous?.content),
    sourceText(state.continuation?.originalPrompt),
  ];
  const declaredCategory = normalizedCategoryKeyword(targetFields.categoryKeyword, categorySources);
  const parsedCategory = normalizedCategoryKeyword(requested?.categoryKeyword, categorySources);
  const currentCategoryAnswer =
    previousTarget &&
    declaredNow.categoryKeyword !== undefined &&
    currentLiteral(declaredNow.categoryKeyword) &&
    canonical(previousTarget.categoryKeyword) !== canonical(declaredNow.categoryKeyword);
  const selectedCategory =
    currentCategoryAnswer ||
    requested?.categoryKeyword === undefined ||
    canonical(declaredCategory) === canonical(parsedCategory)
      ? declaredCategory
      : parsedCategory;
  if (selectedCategory === undefined) delete targetFields.categoryKeyword;
  else targetFields.categoryKeyword = selectedCategory;
  if (intent.materialType) targetFields.materialType = intent.materialType;
  if (intent.sourceType) targetFields.materialSourceType = intent.sourceType;
  let bomAction = previousTarget?.bomAction || args.bomAction || 'auto';
  if (previousTarget && currentEvidence('bomActionEvidence'))
    bomAction = args.bomAction || bomAction;
  if (hasExplicitBomCreationRequest(request.userPrompt, request.history)) bomAction = 'copy';
  if (
    /(?:只|仅|僅)(?:要|需要|需)?(?:建档|建檔|建立档案|建立檔案|建物料档案|建物料檔案)|(?:不要|(?<!分)(?:别|別)|无需|無需|不需要|不复制|不複製)\s*(?:复制|複製|创建|創建)?\s*BOM|BOM\s*(?:以后|以後|后续|後續|稍后|稍後|下次|另行)\s*(?:维护|維護|补|補|再)/iu.test(
      withoutQuotes(state.prompt)
    )
  )
    bomAction = 'archive';
  const parsedReference = requested?.referenceMaterialKeyword || null;
  let explicitReference =
    parsedReference ||
    args.referenceMaterialKeyword ||
    previousTarget?.referenceMaterialKeyword ||
    null;
  const declared = args.requestedSpecs || [specs];
  if (args.specsBase) {
    const parsedTargets = getMaterialCreationConstraints(request.userPrompt, request.history);
    // A literal-field parser can include the surrounding conversational
    // transformation in its sole "model" span. The model's independently
    // verified base/change replaces that span rather than creating a backlog.
    if (parsedTargets.length === 1 && canonical(parsedTargets[0].specs) !== canonical(specs))
      state.requestedSpecs.delete(canonical(parsedTargets[0].specs));
    if (canonical(args.specsBase) !== canonical(specs))
      state.requestedSpecs.delete(canonical(args.specsBase));
  }
  for (const declaredSpecs of declared) {
    const literal = literalOccurrence(declaredSpecs, [state.prompt]);
    if (!literal && canonical(declaredSpecs) !== canonical(specs))
      invalid('批量新型号无法对应用户原话，请核对完整需求');
    state.requestedSpecs.set(canonical(declaredSpecs), literal || specs);
  }
  const facts = await loadMaterialCreationContext(
    {
      ...args,
      categoryKeyword: targetFields.categoryKeyword,
      referenceMaterialKeyword: explicitReference,
      searchKeywords: [...(args.searchKeywords || []), args.referenceMaterialKeyword].filter(
        Boolean
      ),
    },
    context
  );
  const matchingReference = (keyword) =>
    facts.candidates.find((row) =>
      [row.code, row.specs].some((value) => canonical(value) === canonical(keyword))
    );
  if (
    parsedReference &&
    !matchingReference(parsedReference) &&
    args.referenceMaterialKeyword &&
    matchingReference(args.referenceMaterialKeyword)
  ) {
    const remainder = canonical(parsedReference).slice(
      canonical(args.referenceMaterialKeyword).length
    );
    // Prefer the model's catalog-verified complete reference when a literal
    // parser included adjacent prose in the same field. A shorter code/model
    // prefix or an unrelated reference can never replace the user's selection.
    if (
      canonical(parsedReference).startsWith(canonical(args.referenceMaterialKeyword)) &&
      /^[^\p{L}\p{N}._/+*()（）\s-]|^[\p{Script=Han}]/u.test(remainder)
    )
      explicitReference = args.referenceMaterialKeyword;
  }
  if (
    explicitReference &&
    !facts.candidates.some((row) =>
      [row.code, row.specs].some((value) => canonical(value) === canonical(explicitReference))
    )
  )
    invalid('指定参考不存在、已停用或不在当前授权范围', 'MATERIAL_REFERENCE_NOT_FOUND');
  const referenceChoice = !explicitReference
    ? materialReferenceChoice(facts.candidates, targetFields, specs)
    : [];
  const engineeringChoices = !explicitReference
    ? facts.candidates.filter(
        (candidate) =>
          referenceCopiesBom(candidate, targetFields, bomAction) &&
          unmentionedReferenceFeatures(candidate, specs, state.prompt).length
      )
    : [];
  const hasPlainEngineeringReference = facts.candidates.some(
    (candidate) =>
      referenceCopiesBom(candidate, targetFields, bomAction) &&
      !unmentionedReferenceFeatures(candidate, specs, state.prompt).length
  );
  state.targets.set(canonical(specs), {
    specs,
    fields: targetFields,
    bomAction,
    explicitReference,
    requiresCategoryChoice: Boolean(facts.categoryResolution && !facts.categoryResolution.unique),
    categoryResolution: facts.categoryResolution,
    candidates: new Map(
      facts.candidates.map((candidate) => [canonical(candidate.code), candidate])
    ),
  });
  return {
    success: true,
    executed: false,
    type: 'material_creation_context',
    data: {
      requested: { specs, ...targetFields, bomAction },
      ...facts,
      ...(facts.categoryResolution && !facts.categoryResolution.unique
        ? {
            requiresCategoryChoice: true,
            categoryChoiceReason:
              '指定分类未对应真实唯一的具体分类，请根据返回的实际分类候选补充分类编码或完整路径；不能忽略该要求沿用参考分类。',
          }
        : {}),
      ...(referenceChoice.length > 1
        ? {
            requiresReferenceChoice: true,
            referenceChoices: referenceChoice,
            referenceChoiceReason:
              '同一完整参考规格存在多个真实档案，现有名称、类型、来源、分类和单位仍不能唯一选择；请向用户确认参考编码，不能自行选择。',
          }
        : {}),
      ...(engineeringChoices.length && !hasPlainEngineeringReference
        ? {
            requiresReferenceChoice: true,
            referenceChoices: engineeringChoices,
            referenceChoiceReason:
              '当前可用BOM参考含新需求未指定的附加配置；不能自行带入。请明确有效参考或补充原档案缺少的真实资料。',
          }
        : {}),
    },
    message: '需求与真实参考资料已核对，尚未创建物料',
  };
}

function preserveSemanticMaterialArguments(name, args, request) {
  if (!creationNames.has(name) || !args || typeof args !== 'object') return null;
  const clone = name === 'clone_material_and_bom';
  const specsField = clone ? 'newSpecs' : 'specs';
  const target = getSemanticMaterialTarget(request, args[specsField]);
  if (!target) {
    if (getSemanticMaterialTargets(request).length)
      invalid('操作目标不在本次已核验需求中，未创建物料');
    return null;
  }
  if (target.completed) invalid('该型号已完成新增，不重复执行', 'MATERIAL_TARGET_ALREADY_CREATED');
  if (target.requiresCategoryChoice)
    invalid(
      '物料分类【' +
        target.fields.categoryKeyword +
        '】尚未核验为真实唯一的具体分类，请指定分类编码或完整路径后继续建档',
      'MATERIAL_CATEGORY_CHOICE_REQUIRED',
      { categoryCandidates: target.categoryResolution?.matches || [] }
    );
  const result = { [specsField]: target.specs };
  for (const field of optionalFields) {
    if (target.fields[field] === undefined) continue;
    const key =
      field === 'name' && clone ? 'newName' : field === 'code' && clone ? 'newCode' : field;
    result[key] = target.fields[field];
  }
  const referenceField = clone ? 'sourceProductKeyword' : 'referenceMaterialKeyword';
  const reference = target.explicitReference || args[referenceField];
  if (reference) {
    if (!target.explicitReference) {
      const candidates = [...target.candidates.values()];
      const modelMatches = comparableReferenceCandidates(candidates, target.fields, reference);
      const selected =
        target.candidates.get(canonical(reference)) ||
        (modelMatches.length === 1 ? modelMatches[0] : null);
      if (!selected && modelMatches.length <= 1)
        invalid('参考未由当前真实候选核验，未创建物料', 'MATERIAL_REFERENCE_MISMATCH');
      const peers = selected
        ? comparableReferenceCandidates(candidates, target.fields, selected.specs)
        : modelMatches;
      if (peers.length > 1)
        invalid(
          '参考规格【' +
            (selected?.specs || reference) +
            '】对应多个真实物料档案，请指定参考编码后继续建档',
          'AMBIGUOUS_MATERIAL',
          { candidates: peers }
        );
      if (referenceCopiesBom(selected, target.fields, target.bomAction)) {
        const features = unmentionedReferenceFeatures(
          selected,
          target.specs,
          conversation(request).prompt
        );
        if (features.length)
          invalid(
            '参考物料【' +
              selected.code +
              '】含未指定的附加配置【' +
              features.join('、') +
              '】，请明确有效参考后再复制BOM',
            'MATERIAL_REFERENCE_CHOICE_REQUIRED',
            { candidates: [selected], unmentionedFeatures: features }
          );
      }
      result[referenceField] = selected.code;
    } else result[referenceField] = reference;
  }
  return result;
}

function semanticMaterialMutationRequested(request, name, args) {
  const target = getSemanticMaterialTarget(request, args?.newSpecs ?? args?.specs);
  return Boolean(
    target &&
    !target.completed &&
    !target.requiresCategoryChoice &&
    creationNames.has(name) &&
    (target.bomAction === 'auto' ||
      name === (target.bomAction === 'copy' ? 'clone_material_and_bom' : 'create_material'))
  );
}

function isGroundedMaterialReference(request, specs, code) {
  return Boolean(getSemanticMaterialTarget(request, specs)?.candidates.has(canonical(code)));
}

function completeSemanticMaterialTarget(request, args) {
  const target = getSemanticMaterialTarget(request, args?.newSpecs ?? args?.specs);
  if (target) target.completed = true;
}

module.exports = {
  fields,
  beginMaterialModelPlanning,
  prepareMaterialCreation,
  loadMaterialCreationContext,
  getSemanticMaterialTargets,
  getSemanticMaterialTarget,
  preserveSemanticMaterialArguments,
  semanticMaterialMutationRequested,
  isGroundedMaterialReference,
  completeSemanticMaterialTarget,
  getUnpreparedSemanticSpecs,
  getMaterialRequestDialogue,
  pendingMaterialRequest,
};
