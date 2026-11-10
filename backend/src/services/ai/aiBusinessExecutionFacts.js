const BUSINESS_ENTITY =
  /采购(?:申请|订单|单)|採購(?:申請|訂單|單)|请购(?:单)?|請購(?:單)?|销售(?:订单|出库|单)|銷售(?:訂單|出庫|單)|订单|訂單|物料|编码|編碼|BOM|库存|庫存|入库|入庫|出库|出庫|生产(?:计划|任务|报工)|生產(?:計劃|任務|報工)|报工|報工|检验单|檢驗單|不合格品|预算|預算|发票|發票|付款单|付款單|收款单|收款單|purchase\s+(?:requisition|order)|sales\s+order|inventory|material|production\s+(?:plan|task|report)|invoice/iu;
const WRITE_ACTION =
  /新增|添加|增加|创建|創建|建立|新建|生成|克隆|复制|複製|取消|关闭|關閉|撤销|撤銷|删除|刪除|作废|作廢|移除|替换|替換|修改|调整|調整|更新|提交|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬|投产|投產|create|cancel|close|void|delete|update|submit|approve|post|ship/iu;
const READ_OR_QUESTION =
  /^(?:(?:请|請|帮我|幫我|给我|給我|麻烦|麻煩|先|再|please|first)\s*)*(?:查询|查詢|查|查看|看|检索|檢索|审计|審計|检查|檢查|核对|核對|分析|解释|解釋|说明|說明|告诉|告訴|列出|列举|列舉|显示|顯示|展示|统计|統計|汇总|彙總|匯總|\b(?:query|view|check|list|show|display|count|summari[sz]e)\b)|[?？]|怎么|怎麼|如何|为什么|為什麼|什么|什麼|甚麼|哪些|哪个|哪個|多少|有没有|有沒有|有无|有無|是否|能否|能不能|可不可以|可以吗|可以嗎|如果|假如|假设|假設|^(?:(?:please|first)\s*)*(?:how|why|whether|if)\b/iu;
const NEGATED_ACTION =
  /不要|不需要|无需|無需|暂不|暫不|先不|(?:别|別)(?:再|先)?(?:创建|創建|新增|取消|关闭|關閉|撤销|撤銷|删|刪|改|提交|执行|執行)|不(?:取消|关闭|關閉|撤销|撤銷)|不能|无法|無法|\b(?:do\s+not|don['’]t|never|cannot|can['’]t|unable\s+to)\b/iu;
const STATE_CHANGE_ACTION = '(?:取消|关闭|關閉|撤销|撤銷)';
const DOCUMENT_REFERENCE = '(?:它|(?:这|這|该|該|上述)(?:张|張)?(?:单据|單據|订单|訂單|单|單))';
const REFERENTIAL_STATE_CHANGE = new RegExp(
  `^(?:(?:请|請|帮我|幫我|麻烦|麻煩|再|直接|please)\\s*)*(?:${STATE_CHANGE_ACTION}\\s*${DOCUMENT_REFERENCE}|(?:把|将|將)\\s*${DOCUMENT_REFERENCE}\\s*${STATE_CHANGE_ACTION}|(?:cancel|close|void)\\s+(?:it|(?:this|that)\\s+(?:order|document)))(?:吧|即可|就行)?[.!！]?$`,
  'iu'
);
const NON_REFERENTIAL_CONTEXT =
  /[?？]|怎么|怎麼|如何|为什么|為什麼|什么|什麼|甚麼|哪些|哪个|哪個|多少|有没有|有沒有|有无|有無|是否|能否|能不能|可不可以|可以吗|可以嗎|如果|假如|假设|假設|页面|頁面|弹窗|彈窗|窗口|提醒|通知|^(?:(?:please|first)\s*)*(?:how|why|whether|if)\b|(?:^|\s)(?:page|window|dialog|notification|reminder)(?=\s|$)/iu;
// A completion marker belongs to the following write verb. Only grammatical
// prefixes such as "已按参考BOM生成" may carry an intervening argument, and
// that argument cannot cross a clause boundary into status advice.
const COMPLETED_ACTION =
  /(?:已经|已經|已)\s*(?:(?:为|為|帮|幫|替)(?:你|您)\s*)?(?:(?:按(?:照)?|根据|根據|将|將|把|对|對)[^，,。；;!！\n]{0,40}?)?(?:(?:自动|自動|完整|全部|直接|重新|批量|同步|成功(?:地)?)\s*)*(?<completedAction>新增|添加|增加|创建|創建|建立|新建|生成|保存|克隆|复制|複製|取消|关闭|關閉|撤销|撤銷|删除|刪除|作废|作廢|移除|替换|替換|修改|调整|調整|更新|提交|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬|投产|投產|完成)(?:了)?(?!的)|(?:创建|創建|新增|生成|保存|取消|关闭|關閉|撤销|撤銷|删除|刪除|修改|调整|調整|提交|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬)\s*(?:已经|已經|已)?\s*(?:成功|完成|好了)|成功(?:地)?(?:创建|創建|新增|生成|保存|取消|关闭|關閉|撤销|撤銷|删除|刪除|修改|提交|审核|審核|审批|審批)|完成了|(?:successfully\s+(?:created|saved|cancelled|canceled|closed|voided|deleted|updated|submitted|approved|posted|shipped))|(?:(?:created|saved|cancelled|canceled|closed|voided|deleted|updated|submitted|approved|posted|shipped)\s+successfully)|(?:(?:has|have)\s+been\s+(?:created|saved|cancelled|canceled|closed|voided|deleted|updated|submitted|approved|posted|shipped))/iu;
const NEGATED_COMPLETION_SUFFIX =
  /(?:尚未|还未|還未|并未|並未|未(?:能|曾|成功)?|没有|沒有|没(?:有|能)?|沒(?:有|能)?|无法|無法|不能|不(?:曾|能|会|會)?|never|not(?:\s+yet)?)\s*$/iu;
const PENDING_STAGE_ACTION =
  '检验|檢驗|审核|審核|审批|審批|入库|入庫|出库|出庫|发货|發貨|过账|過賬|投产|投產|提交';
const PENDING_STAGE = new RegExp(
  `(?:尚待|等待|等候|待)\\s*(?:${PENDING_STAGE_ACTION})(?:\\s*(?:/|、|和|及|或|与|與)\\s*(?:${PENDING_STAGE_ACTION}))*`,
  'giu'
);
const EXISTING_STATUS_MARKER = '已(?:经|經)?(?:审核|審核|审批|審批|提交|取消|完成|关闭|關閉|批准)';
const EXISTING_STATUS_VALUE = new RegExp(`^${EXISTING_STATUS_MARKER}$`, 'iu');
const EXISTING_DOCUMENT_STATUS = new RegExp(
  `(?:已(?:经|經)?|尚未|未|待)(?:审核|審核|审批|審批|提交|取消|完成|关闭|關閉|批准)(?:的)?(?=\\s*(?:${BUSINESS_ENTITY.source}))`,
  'giu'
);
const STATUS_ATTRIBUTE = new RegExp(
  `${EXISTING_STATUS_MARKER}(?=\\s*(?:状态|狀態|(?:${BUSINESS_ENTITY.source})\\s*(?:数量|數量|总数|總數|数|數)))`,
  'giu'
);
const STATUS_CONTEXT_VALUE = new RegExp(
  `((?:状态|狀態)\\s*(?:为|為|是|[:：=])?\\s*|(?:均|皆|都)(?:为|為|是)\\s*|(?:处于|處於|(?:显示|顯示)(?:为|為|是)?)\\s*)(${EXISTING_STATUS_MARKER})`,
  'giu'
);
const COUNTED_STATUS_ATTRIBUTE = new RegExp(
  `(\\d+\\s*(?:张|張|条|條|份|单|單)\\s*)(${EXISTING_STATUS_MARKER})(?=\\s*(?:${BUSINESS_ENTITY.source}))`,
  'giu'
);

function maskExistingStatusReferences(text) {
  let headers = null;
  const tables = text
    .split('\n')
    .map((line) => {
      if (!/^\s*\|/u.test(line)) {
        headers = null;
        return line;
      }
      const cells = line
        .trim()
        .replace(/^\||\|$/gu, '')
        .split('|')
        .map((cell) => cell.trim());
      if (cells.every((cell) => /^:?-{3,}:?$/u.test(cell))) return line;
      if (!headers) {
        headers = cells;
        return line;
      }
      return `|${cells
        .map((cell, index) =>
          /状态|狀態|\bstatus\b/iu.test(headers[index] || '') && EXISTING_STATUS_VALUE.test(cell)
            ? ' '.repeat(cell.length)
            : cell
        )
        .join('|')}|`;
    })
    .join('\n');
  // Only the status marker is neutralized. Keep the subject and surrounding
  // text so a later "我已审核了订单" or "已将...更新" is still checked.
  const maskValue = (_match, prefix, value) => prefix + ' '.repeat(value.length);
  return tables
    .replace(STATUS_ATTRIBUTE, (attribute) => ' '.repeat(attribute.length))
    .replace(STATUS_CONTEXT_VALUE, maskValue)
    .replace(COUNTED_STATUS_ATTRIBUTE, maskValue);
}

// This only selects truthful handoff wording. Authorization of actual writes
// remains in the per-tool intent, permission, scope and transaction checks.
function isBusinessMutationCommand(prompt) {
  if (typeof prompt !== 'string') return false;
  const value = prompt
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, ' ')
    .replace(EXISTING_DOCUMENT_STATUS, (status) => ' '.repeat(status.length));
  let previousBusinessContext = false;
  return value.split(/[，,。；;\n]|然后|然後|并且|並且|同时|同時|\bthen\b/iu).some((clause) => {
    const text = clause.trim();
    if (!text) return false;
    const hasEntity = BUSINESS_ENTITY.test(text);
    // A document reference inherits only the adjacent business subject.
    // Questions, conditions and intervening non-business clauses reset it.
    const referentialAction = previousBusinessContext && REFERENTIAL_STATE_CHANGE.test(text);
    previousBusinessContext =
      hasEntity && !NON_REFERENTIAL_CONTEXT.test(text) && !NEGATED_ACTION.test(text);
    return (
      (hasEntity || referentialAction) &&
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
  const normalized = reply.normalize('NFKC').replace(/[`*]/gu, '');
  return maskExistingStatusReferences(normalized)
    .split(/[。.!！\n]/u)
    .some((sentence) => {
      if (!BUSINESS_ENTITY.test(sentence)) return false;
      // "已交足待检验/入库" names pending stages, not completed actions.
      // Mask those stages locally so "已将订单从待审核更新为完成"
      // and later current write claims remain visible to the completion check.
      const actionable = sentence.replace(PENDING_STAGE, (stage) => ' '.repeat(stage.length));
      for (const match of actionable.matchAll(new RegExp(COMPLETED_ACTION.source, 'giu'))) {
        const actionIndex =
          match.index +
          (match.groups?.completedAction ? match[0].lastIndexOf(match.groups.completedAction) : 0);
        // "已逾期…未完成" describes an outstanding order. Negation belongs
        // to that action only: a later "已创建采购订单" must still be blocked.
        if (
          NEGATED_COMPLETION_SUFFIX.test(
            actionable.slice(Math.max(0, actionIndex - 24), actionIndex)
          )
        )
          continue;
        return true;
      }
      return false;
    });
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
const SUMMARY_CODE_CLAIM =
  /((?:新(?:物料)?|新增(?:的)?(?:物料)?|目标(?:物料)?|目標(?:物料)?)?(?:编码|編碼|料号|料號)|\b(?:new\s+)?(?:material\s+)?code\b)\s*(?:为|為|是|[:：=])?\s*[【[(_“「『"'`]*([A-Za-z0-9][A-Za-z0-9_./-]*)/giu;
const SPECIFICATION_LABEL =
  /^(?:(?:新(?:增|建|的)?|目标|目標|当前|當前)(?:物料|成品)?\s*)?(?:规格(?:\s*[/／]?\s*型号)?|規格(?:\s*[/／]?\s*型號)?|型号|型號|specs|specification|model(?:\s+number)?)\s*$/iu;
const SPECIFICATION_SOURCE = new RegExp(
  `${SOURCE_REFERENCE.source}|模板|範本|范本|原(?:规格|規格|型号|型號)|template`,
  'iu'
);
const SPECIFICATION_CLAIM =
  /((?:新(?:增|建|的)?(?:物料|成品)?|目标(?:物料|成品)?|目標(?:物料|成品)?)?(?:规格(?:型号)?|規格(?:型號)?|型号|型號|\b(?:specs|specification|model(?:\s+number)?)\b))\s*(?:为|為|是|[:：=])\s*(?:`([^`\n]+)`|[“"「『]([^”"」』\n]+)[”"」』]|([A-Za-z0-9][A-Za-z0-9._/+*()（）-]*(?:[ \t]+[A-Za-z0-9][A-Za-z0-9._/+*()（）-]*)*))/giu;
const DRAFT_CONFLICT =
  /(?:已经|已經|已)\s*(?:审核|審核|审批|審批|生效|投产|投產|过账|過賬|提交(?:审核|審核|审批|審批))|(?:审核|審核|审批|審批)\s*(?:已|已经|已經)?\s*(?:通过|通過|成功|完成)|\b(?:approved|posted)\b|可(?:以)?\s*直接投产/giu;

const identity = (value) =>
  typeof value === 'string' || typeof value === 'number'
    ? String(value).normalize('NFKC').trim().toUpperCase()
    : '';
const specificationIdentity = (value) =>
  identity(value)
    .replace(/^[`“"「『']|[`”"」』']$/gu, '')
    .replace(/\s+/gu, ' ');

function hasConflictingCreatedSpecifications(reply, specifications) {
  if (!specifications.size) return false;
  const text = reply.normalize('NFKC').replace(/\*/gu, '');
  for (const block of text.split(/\n\s*\n|(?=^#{1,6}\s)/mu)) {
    const heading = /^#{1,6}\s+([^\n]+)/u.exec(block)?.[1];
    if (heading && SPECIFICATION_SOURCE.test(heading) && !NEW_TARGET.test(heading)) continue;
    const claims = [...block.matchAll(SUMMARY_CODE_CLAIM)];
    for (const match of block.matchAll(SPECIFICATION_CLAIM)) {
      const target = claims.filter((claim) => claim.index < match.index).at(-1);
      if (!target || !specifications.has(identity(target[2]))) continue;
      if (isSourceReference(block, target.index, target[1])) continue;
      const before = block.slice(0, match.index);
      if (lastContextIndex(before, SPECIFICATION_SOURCE) > target.index) continue;
      const clause = before.split(/[，,。；;！!？?\n]/u).at(-1);
      if (/如果|假设|假設|例如|比如|举例|舉例|假如|\bif\b|for example/iu.test(clause)) continue;
      const expected = specifications.get(identity(target[2]));
      let asserted = specificationIdentity(match[2] ?? match[3] ?? match[4]);
      // A sentence-ending period outside quoted specifications is punctuation.
      if (match[4] && asserted !== expected) asserted = asserted.replace(/\.$/u, '');
      if (asserted !== expected) return true;
    }
  }
  return false;
}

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
  sourceRows,
  specifications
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
    const targetCodes = cells.flatMap((cell, index) => {
      const label = headers[index] || '';
      if (!/编码|編碼|料号|料號|\bcode\b/iu.test(label) || SPECIFICATION_SOURCE.test(label))
        return [];
      const match = /^[【[(_“「『"']*([A-Za-z0-9][A-Za-z0-9_./-]*)/u.exec(cell);
      const code = identity(match?.[1]);
      return specifications.has(code) ? [code] : [];
    });
    const targets = new Set(targetCodes);
    if (targets.size === 1) {
      const expected = specifications.get([...targets][0]);
      if (
        cells.some(
          (cell, index) =>
            SPECIFICATION_LABEL.test(headers[index] || '') &&
            !SPECIFICATION_SOURCE.test(headers[index] || '') &&
            cell &&
            !/^[-—]$/u.test(cell) &&
            specificationIdentity(cell) !== expected
        )
      )
        return true;
    }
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
// explicit identifiers, target specifications or approval claims that contradict
// their current receipts. Template references and ordinary explanations remain.
function hasConflictingBusinessSummary(reply, results) {
  if (typeof reply !== 'string' || !Array.isArray(results)) return false;
  const identifiers = new Set();
  const bomIdentifiers = new Set();
  const newCodes = new Set();
  const newBomIdentifiers = new Set();
  const specifications = new Map();
  let hasDraft = false;
  for (const { tool, result } of results) {
    collectReceiptIdentifiers(result, identifiers, bomIdentifiers);
    if (result?.success !== true || result.executed !== true) continue;
    const data = result.data || {};
    if (['clone_material_and_bom', 'create_material'].includes(tool)) {
      const code = identity(data.newMaterial?.code ?? data.code);
      if (code) newCodes.add(code);
      const specs = specificationIdentity(data.newMaterial?.specs ?? data.specs);
      if (code && specs) specifications.set(code, specs);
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
      sourceRows,
      specifications
    )
  )
    return true;
  if (hasConflictingCreatedSpecifications(reply, specifications)) return true;
  // Source-only table rows retain their header context for approval wording.
  const contextualText = text
    .split('\n')
    .map((line) => (sourceRows.has(line) ? `来源：${line}` : line))
    .join('\n');
  const clauses = contextualText.split(/[，,。；;！!？?\n]|\.(?=\s|$)|但是|然而|\bbut\b/iu);
  for (const clause of clauses) {
    for (const match of clause.matchAll(SUMMARY_CODE_CLAIM)) {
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
