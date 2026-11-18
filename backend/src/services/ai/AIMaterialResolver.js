const { pool } = require('../../config/db');
const { materialCatalogueScope } = require('./AIMaterialProcurementPolicy');
const MAX_CANDIDATES = 15;
const failure = (message, code = 'VALIDATION_ERROR', extra = {}) => ({
  success: false,
  code,
  message,
  ...extra,
});

async function findMaterial(keyword, options = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) return failure('请输入物料编码或规格型号');

  // 1. 查询匹配物料（包含精确匹配、前缀/包含匹配），并连表判断是否有已审核 BOM
  // 预留 context.authzScope 库位过滤能力
  const executor = options.connection || pool;
  const scopeContext =
    options.context || (options.authzScope ? { authzScope: options.authzScope } : null);
  const scope = materialCatalogueScope(scopeContext, 'm');
  const [matchedCandidates] = await executor.query(
    `SELECT m.id, m.code, m.name, m.specs, m.unit_id, u.name AS unit_name,
            COUNT(DISTINCT bm.id) AS bom_count
     FROM materials m
     LEFT JOIN units u ON m.unit_id = u.id AND u.status = 1 AND u.deleted_at IS NULL
     LEFT JOIN bom_masters bm ON bm.product_id = m.id AND bm.deleted_at IS NULL AND bm.approved_by IS NOT NULL
     WHERE m.deleted_at IS NULL AND m.status = 1${scope.sql}
       AND (m.code = ? OR m.specs = ? OR m.name = ? OR m.specs LIKE ? OR m.code LIKE ? OR m.name LIKE ?)
     GROUP BY m.id, m.code, m.name, m.specs, m.unit_id, u.name
     ORDER BY 
       (m.code = ?) DESC,
       (m.specs = ?) DESC,
       (m.name = ?) DESC,
       (bom_count > 0) DESC,
       (m.code LIKE '1%') DESC,
       m.id ASC
     LIMIT ${MAX_CANDIDATES + 1}`,
    [...scope.params, kw, kw, kw, `${kw}%`, `${kw}%`, `%${kw}%`, kw, kw, kw]
  );

  if (!matchedCandidates || matchedCandidates.length === 0) {
    return failure(`未找到与「${kw}」匹配的物料，请核对物料编码或规格型号`);
  }
  const candidates = matchedCandidates.slice(0, MAX_CANDIDATES);
  const hasMoreCandidates = matchedCandidates.length > MAX_CANDIDATES;
  const candidateMetadata = { candidatesComplete: !hasMoreCandidates, hasMoreCandidates };
  const exactCode = candidates.filter(
    (item) => String(item.code).toLowerCase() === kw.toLowerCase()
  );
  // An explicit code identifies the requested material even when it has no BOM.
  // A prefix variant with a BOM is a different product, never a substitute.
  if (exactCode.length === 1) {
    return { success: true, material: exactCode[0], isAutoSelected: false };
  }

  // Mutation targets must be unique. Ranking is a read-side recommendation,
  // never sufficient authority to select a different material for a write.
  if (options.strict) {
    const exactText = candidates.filter((item) =>
      [item.specs, item.name].some(
        (value) =>
          String(value || '')
            .trim()
            .toLowerCase() === kw.toLowerCase()
      )
    );
    const matches = exactCode.length ? exactCode : exactText.length ? exactText : candidates;
    if (matches.length === 1) return { success: true, material: matches[0] };
    return failure(`物料「${kw}」匹配到多个候选，请指定唯一物料编码`, 'AMBIGUOUS_MATERIAL', {
      candidates: matches,
      ...candidateMetadata,
    });
  }

  // 2. 多维度匹配度加权打分
  const scored = candidates.map((c) => {
    let score = 0;
    const hasBom = Number(c.bom_count) > 0;
    const isExactCode = c.code.toLowerCase() === kw.toLowerCase();
    const isExactSpecs = (c.specs || '').trim().toLowerCase() === kw.toLowerCase();
    const isExactName = (c.name || '').trim().toLowerCase() === kw.toLowerCase();
    const isProduct = c.code.startsWith('1'); // 成品（如 105 开头）

    if (isExactCode) score += 1000;
    if (isExactSpecs) score += 500;
    if (isExactName) score += 300;
    if (hasBom) score += 250;
    if (isProduct) score += 200;
    const cleanSpecs = (c.specs || '').trim();
    if (!isExactSpecs && cleanSpecs.toLowerCase().startsWith(kw.toLowerCase())) {
      const extraLen = Math.max(0, cleanSpecs.length - kw.length);
      const lenBonus = Math.max(10, 80 - extraLen * 8);
      score += lenBonus;
    }

    return { ...c, hasBom, isProduct, score };
  });

  scored.sort((a, b) => b.score - a.score);

  // Preserve exact model/name matches before ranking prefix variants. BOM
  // availability influences ranking, but must not discard unverified candidates.
  const exactSpecs = scored.filter(
    (item) => (item.specs || '').trim().toLowerCase() === kw.toLowerCase()
  );
  const exactNames = scored.filter(
    (item) => (item.name || '').trim().toLowerCase() === kw.toLowerCase()
  );
  const poolCandidates = exactCode.length
    ? scored.filter((item) => exactCode.some((exact) => exact.id === item.id))
    : exactSpecs.length
      ? exactSpecs
      : exactNames.length
        ? exactNames
        : scored;

  const top1 = poolCandidates[0];
  const top2 = poolCandidates[1];

  // 判定是否具备压倒性优势（唯一候选、或第 1 名得分显著高于第 2 名，例如第 1 名是完全匹配且有 BOM 的成品，第 2 名只是零件或带后缀变体）
  const isDecisive = !hasMoreCandidates && (!top2 || top1.score - top2.score >= 120);

  if (isDecisive) {
    return {
      success: true,
      material: top1,
      alternatives: poolCandidates.slice(1, 6),
      isAutoSelected: Boolean(top2),
      ...candidateMetadata,
    };
  }

  // 存在多个无法单方面决定的候选物料时：整理出匹配度最高的前 5 个候选清晰列出，供用户核对点选
  const candidateListStr = poolCandidates
    .slice(0, 5)
    .map(
      (c, i) =>
        `${i + 1}. 【${c.code}】${c.name}（规格: ${c.specs || '-'}）${c.hasBom ? ' [已建BOM]' : ''}`
    )
    .join('\n');

  return failure(
    `型号「${kw}」匹配到多个高吻合度物料，请根据需要指定具体物料编码或完整型号：\n${candidateListStr}`,
    'AMBIGUOUS_MATERIAL',
    { candidates: poolCandidates, ...candidateMetadata }
  );
}

module.exports = { findMaterial };
