const BUSINESS_ENTITY =
  /采购(?:申请|订单|单)|採購(?:申請|訂單|單)|请购(?:单)?|請購(?:單)?|销售(?:订单|出库|单)|銷售(?:訂單|出庫|單)|物料|编码|編碼|BOM|库存|庫存|入库|入庫|出库|出庫|生产(?:计划|任务|报工)|生產(?:計劃|任務|報工)|报工|報工|检验单|檢驗單|不合格品|预算|預算|发票|發票|付款单|付款單|收款单|收款單|purchase\s+(?:requisition|order)|sales\s+order|inventory|material|production\s+(?:plan|task|report)|invoice/iu;
const WRITE_ACTION =
  /新增|添加|增加|创建|創建|建立|新建|生成|克隆|复制|複製|删除|刪除|作废|作廢|移除|替换|替換|修改|调整|調整|更新|提交|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬|投产|投產|create|delete|update|submit|approve|post|ship/iu;
const READ_OR_QUESTION =
  /^(?:(?:请|請|帮我|幫我|给我|給我|麻烦|麻煩|先|再)\s*)*(?:查询|查詢|查|查看|看|检索|檢索|审计|審計|检查|檢查|核对|核對|分析|解释|解釋|说明|說明|告诉|告訴)|[?？]|怎么|怎麼|如何|为什么|為什麼|是否|能否|能不能|可以吗|可以嗎|如果|假设|假設/iu;
const NEGATED_ACTION =
  /不要|不需要|无需|無需|暂不|暫不|先不|(?:别|別)(?:再|先)?(?:创建|創建|新增|删|刪|改|提交|执行|執行)|不能|无法|無法/iu;
const COMPLETED_ACTION =
  /(?:已经|已經|已)[^。.!！\n]{0,40}?(?:新增|添加|增加|创建|創建|建立|新建|生成|保存|克隆|复制|複製|删除|刪除|作废|作廢|移除|替换|替換|修改|调整|調整|更新|提交|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬|投产|投產|完成)(?:了)?(?!的)|(?:创建|創建|新增|生成|保存|删除|刪除|修改|调整|調整|提交|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬)\s*(?:已经|已經|已)?\s*(?:成功|完成|好了)|成功(?:地)?(?:创建|創建|新增|生成|保存|删除|刪除|修改|提交|审核|審核|审批|審批)|完成了|(?:successfully\s+(?:created|saved|deleted|updated|submitted|approved|posted|shipped))|(?:(?:created|saved|deleted|updated|submitted|approved|posted|shipped)\s+successfully)|(?:(?:has|have)\s+been\s+(?:created|saved|deleted|updated|submitted|approved|posted|shipped))/iu;

// This only selects truthful handoff wording. Authorization of actual writes
// remains in the per-tool intent, permission, scope and transaction checks.
function isBusinessMutationCommand(prompt) {
  if (typeof prompt !== 'string') return false;
  const value = prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ');
  return value.split(/[，,。；;\n]|然后|然後|并且|並且|同时|同時/u).some((clause) => {
    const text = clause.trim();
    return (
      BUSINESS_ENTITY.test(text) &&
      WRITE_ACTION.test(text) &&
      !READ_OR_QUESTION.test(text) &&
      !NEGATED_ACTION.test(text)
    );
  });
}

// A query or tool-free answer has no evidence of a new business write. Switch
// completion claims to the actual receipt rather than displaying an invented ID.
function hasUnverifiedBusinessWrite(reply) {
  if (typeof reply !== 'string') return false;
  return reply
    .split(/[。.!！\n]/u)
    .some((sentence) => BUSINESS_ENTITY.test(sentence) && COMPLETED_ACTION.test(sentence));
}

function hasBusinessToolProtocol(reply) {
  return (
    typeof reply === 'string' &&
    /DSML|<[|｜]|<\/?(?:tool_call|function_call|invoke|parameter)\b|"(?:tool|tool_calls|function_call)"\s*:|^\s*(?:```(?:json|xml|javascript)?\s*)?(?:\{\s*(?:"[^"\n]*"\s*:|\})|\[\s*(?:\{|"|\d|true\b|false\b|null\b|\]))/iu.test(
      reply
    )
  );
}

const SOURCE_REFERENCE =
  /参考|參考|参照|參照|来源|來源|母件|引用|子\s*BOM|子件\s*BOM|原(?:有|来|來|物料|编码|編碼|BOM)|旧|舊|历史|歷史|之前|此前|上次|source|reference|previous|original|historical/iu;
const NEW_TARGET = /新(?:增|建|的)?|目标|目標|生成|new|created/iu;
const CURRENT_BOM_REFERENCE =
  /(?:新(?:增|建|的)?\s*BOM|新草稿|新增(?:的)?(?:物料|编码)|new\s+(?:BOM|draft))/iu;
const CREATED_CODE_CLAIM =
  /(?:已经|已經|已)[^，,。；;\n]{0,24}?(?:创建|創建|新增|生成)(?:了)?(?!的)|(?:创建|創建|新增|生成)\s*(?:已|已经|已經)?\s*(?:成功|完成|好了)|成功(?:地)?(?:创建|創建|新增|生成)|\b(?:successfully\s+created|created\s+successfully|has\s+been\s+created)\b/iu;
const DRAFT_CONFLICT =
  /(?:已经|已經|已)\s*(?:审核|審核|审批|審批|生效|投产|投產|过账|過賬|提交(?:审核|審核|审批|審批))|(?:审核|審核|审批|審批)\s*(?:已|已经|已經)?\s*(?:通过|通過|成功|完成)|\b(?:approved|posted)\b|可(?:以)?\s*直接投产/giu;

const identity = (value) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).normalize('NFKC').trim().toUpperCase()
    : '';

function collectReceiptIdentifiers(value, identifiers, bomIdentifiers) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (child && typeof child === 'object') {
      collectReceiptIdentifiers(child, identifiers, bomIdentifiers);
      continue;
    }
    if (/(?:code|number|no)$/iu.test(key) && identity(child)) identifiers.add(identity(child));
    if (/bom(?:id|code|number|no)$/iu.test(key) && identity(child))
      bomIdentifiers.add(identity(child));
  }
}

function isSourceReference(clause, index, label) {
  return (
    !NEW_TARGET.test(label) && SOURCE_REFERENCE.test(clause.slice(Math.max(0, index - 18), index))
  );
}

function lastContextIndex(text, pattern) {
  let index = -1;
  for (const match of text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`)))
    index = match.index;
  return index;
}

function hasConflictingSummaryTable(
  text,
  identifiers,
  bomIdentifiers,
  newCodes,
  newBomIdentifiers,
  sourceRows
) {
  let headers = null;
  for (const line of text.split('\n')) {
    if (!/^\s*\|/u.test(line)) {
      headers = null;
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\||\|$/gu, '')
      .split('|')
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-{3,}:?$/u.test(cell))) continue;
    if (!headers) {
      headers = cells;
      continue;
    }
    if (
      headers.some((label) => SOURCE_REFERENCE.test(label)) &&
      !headers.some((label) => CURRENT_BOM_REFERENCE.test(label))
    )
      sourceRows.add(line);
    for (let index = 0; index < headers.length; index++) {
      const label = headers[index];
      if (SOURCE_REFERENCE.test(label)) continue;
      const codeColumn = /编码|編碼|料号|料號|\bcode\b|单号|單號/iu.test(label);
      const bomColumn =
        /^\s*(?:新|新增|目标|目標)?\s*BOM\s*(?:ID|编号|編號|编码|編碼|号|號)?\s*$/iu.test(label);
      if (!codeColumn && !bomColumn) continue;
      const match = /^[【[(_“「『"']*([A-Za-z0-9][A-Za-z0-9_./-]*)/u.exec(cells[index] || '');
      if (!match) continue;
      const expected = bomColumn
        ? NEW_TARGET.test(label) && newBomIdentifiers.size
          ? newBomIdentifiers
          : bomIdentifiers
        : NEW_TARGET.test(label) && newCodes.size
          ? newCodes
          : identifiers;
      if (!expected.has(identity(match[1]))) return true;
    }
  }
  return false;
}

// Successful writes may truthfully say "created" or "saved". Only reject
// explicit identifiers or approval claims that contradict their current receipts.
function hasConflictingBusinessSummary(reply, results) {
  if (typeof reply !== 'string' || !Array.isArray(results)) return false;
  const identifiers = new Set();
  const bomIdentifiers = new Set();
  const newCodes = new Set();
  const newBomIdentifiers = new Set();
  let hasDraft = false;
  for (const { tool, result } of results) {
    collectReceiptIdentifiers(result, identifiers, bomIdentifiers);
    if (result?.success !== true || result.executed !== true) continue;
    const data = result.data || {};
    if (['clone_material_and_bom', 'create_material'].includes(tool)) {
      const code = identity(data.newMaterial?.code ?? data.code);
      if (code) newCodes.add(code);
    }
    if (identity(data.bomId)) newBomIdentifiers.add(identity(data.bomId));
    if (data.status === 'draft' || data.approvalStatus === 'unapproved') hasDraft = true;
  }
  const text = reply.normalize('NFKC').replace(/[`*]/gu, '');
  const sourceRows = new Set();
  if (
    hasConflictingSummaryTable(
      text,
      identifiers,
      bomIdentifiers,
      newCodes,
      newBomIdentifiers,
      sourceRows
    )
  )
    return true;
  // Source-only table rows retain their header context for approval wording.
  const contextualText = text
    .split('\n')
    .map((line) => (sourceRows.has(line) ? `来源：${line}` : line))
    .join('\n');
  const clauses = contextualText.split(/[，,。；;！!？?\n]|\.(?=\s|$)|但是|然而|\bbut\b/iu);
  for (const clause of clauses) {
    const codePattern =
      /((?:新(?:物料)?|新增(?:的)?(?:物料)?|目标(?:物料)?|目標(?:物料)?)?(?:编码|編碼|料号|料號)|\b(?:new\s+)?(?:material\s+)?code\b)\s*(?:为|為|是|[:：=])?\s*[【[(_“「『"']*([A-Za-z0-9][A-Za-z0-9_./-]*)/giu;
    for (const match of clause.matchAll(codePattern)) {
      if (isSourceReference(clause, match.index, match[1])) continue;
      const createdCode = NEW_TARGET.test(match[1]) || CREATED_CODE_CLAIM.test(clause);
      const expected = createdCode && newCodes.size ? newCodes : identifiers;
      if (!expected.has(identity(match[2]))) return true;
    }
    const bomPattern =
      /((?:新(?:增|建|的)?|目标|目標)?\s*BOM)\s*(?:(?:ID|编号|編號|编码|編碼|号|號)\s*)?(?:为|為|是|[:：#=])?\s*[【[(_“「『"']*(\d+)(?!\d)/giu;
    for (const match of clause.matchAll(bomPattern)) {
      const after = clause.slice(match.index + match[0].length);
      if (/^\s*(?:条|條|项|項|个|個|层|層|份|种|種)/u.test(after)) continue;
      if (isSourceReference(clause, match.index, match[1])) continue;
      const expected =
        NEW_TARGET.test(match[1]) && newBomIdentifiers.size ? newBomIdentifiers : bomIdentifiers;
      if (!expected.has(identity(match[2]))) return true;
    }
    const documentPattern =
      /((?:申请|申請|请购|請購)?(?:单号|單號)|采购申请|採購申請|请购单|請購單|\b(?:purchase\s+requisition|requisition\s+number)\b)\s*(?:为|為|是|[:：=])?\s*[【[(_“「『"']*([A-Za-z0-9][A-Za-z0-9_./-]*)/giu;
    for (const match of clause.matchAll(documentPattern)) {
      if (isSourceReference(clause, match.index, match[1])) continue;
      if (!identifiers.has(identity(match[2]))) return true;
    }
    if (!hasDraft) continue;
    for (const match of clause.matchAll(DRAFT_CONFLICT)) {
      const before = clause.slice(0, match.index);
      const after = clause.slice(match.index + match[0].length);
      if (
        /^(?:审核|審核|审批|審批)\s*(?:通过|通過|成功|完成)\s*$/u.test(match[0]) &&
        /^\s*[后後]/u.test(after)
      )
        continue;
      if (
        /(?:尚未|未|没有|沒有|并未|並未|并非|並非|不表示|不能(?:说|說|称|稱)|不得(?:说|說|称|稱)|禁止(?:说|說|称|稱))[^，,。;；]{0,16}$/u.test(
          before
        ) ||
        /(?:审核|審核|审批|審批)(?:通过|通過)?后[^，,。;；]{0,12}$/u.test(before)
      )
        continue;
      if (
        lastContextIndex(before, SOURCE_REFERENCE) > lastContextIndex(before, CURRENT_BOM_REFERENCE)
      )
        continue;
      if (
        /^的?(?:参考|參考|来源|來源|母件|子\s*BOM|子件\s*BOM|原|旧|舊|历史|歷史)/iu.test(
          clause.slice(match.index + match[0].length)
        )
      )
        continue;
      return true;
    }
  }
  return false;
}

module.exports = {
  isBusinessMutationCommand,
  hasUnverifiedBusinessWrite,
  hasBusinessToolProtocol,
  hasConflictingBusinessSummary,
};
