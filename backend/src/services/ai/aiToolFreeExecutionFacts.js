'use strict';

const { hasUnverifiedBusinessWrite } = require('./aiBusinessExecutionFacts');

const HISTORY_REFERENCE =
  /^(?:上一条|上一張|上一张|上次|此前|之前|以前|过去|過去|历史|歷史|原有|原来的|原來的)/u;
const CURRENT_ACTOR =
  /本次|这次|這次|本轮|本輪|刚刚|剛剛|现在|現在|我\s*(?:已经|已經|已)|(?:已经|已經|已)\s*(?:为|為|替|帮|幫)\s*(?:你|您)/u;
const CLAUSE_BREAK =
  /[，,；;]|(?=本次|这次|這次|本轮|本輪|刚刚|剛剛|现在|現在|我\s*(?:已经|已經|已)|(?:已经|已經|已)\s*(?:为|為|替|帮|幫)\s*(?:你|您))/u;
const EXPLANATION_CONNECTOR =
  /表示|代表|意味(?:着|著)|意思是|指的是|说明了|說明了|是(?=建档|建檔|草稿|历史|歷史|状态|狀態|回执|回執)/u;
const DEFINITION_STATE =
  /已(?:经|經)?\s*(?:创建|創建|新增|生成|保存|提交|审核|審核|审批|審批|完成)(?:成功)?(?:状态|狀態|这句话|這句話)?\s*$/u;
const QUOTED_DEFINITION =
  /^(?:例如|比如|举例|舉例|引用)?\s*(?:“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*')\s*$/u;
const QUOTED_STATEMENT = /“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|'[^'\n]*'/gu;
const PAST_ATTRIBUTE =
  /已(?:经|經)?\s*(?:创建|創建|新增|生成|保存|提交|审核|審核|审批|審批|完成)(?:成功)?的/gu;
const IDENTIFIER = /[A-Za-z0-9][A-Za-z0-9_./-]*/gu;

const normalize = (value) =>
  String(value || '')
    .normalize('NFKC')
    .replace(/[`*]/gu, '')
    .trim();

function identifiers(value) {
  return [...value.matchAll(IDENTIFIER)]
    .map(([token]) => token)
    .filter((token) => /[0-9_-]/u.test(token));
}

function isDefinition(clause) {
  const connector = EXPLANATION_CONNECTOR.exec(clause);
  if (!connector) return false;
  const label = clause.slice(0, connector.index).trim();
  if (CURRENT_ACTOR.test(label)) return false;
  return (
    QUOTED_DEFINITION.test(label) ||
    (DEFINITION_STATE.test(label) && identifiers(label).length === 0)
  );
}

function isHistoricalStatement(clause, history) {
  if (CURRENT_ACTOR.test(clause)) return false;
  const references = identifiers(clause);
  if (HISTORY_REFERENCE.test(clause)) {
    // An old receipt may be described without quotation marks. Identified
    // records must come from the supplied conversation, not a newly invented ID.
    return references.length === 0 || references.every((reference) => history.includes(reference));
  }
  return references.length > 0 && history.includes(clause);
}

function neutralizeCompletion(clause) {
  // Keep the business subject for a later clause such as "本次已提交".
  // Only the contextual statement loses its completion markers.
  return clause.replace(/已经|已經|已|成功|完成|好了/gu, ' ');
}

function neutralizeReferencedQuotes(sentence) {
  return sentence.replace(QUOTED_STATEMENT, (quote, offset) => {
    const prefix = sentence
      .slice(0, offset)
      .split(/[，,；;]/u)
      .at(-1)
      .trim();
    const suffix = sentence.slice(offset + quote.length).trim();
    const connector = EXPLANATION_CONNECTOR.exec(suffix);
    const referenced =
      HISTORY_REFERENCE.test(prefix) ||
      /(?:例如|比如|举例|舉例|引用)\s*$/u.test(prefix) ||
      connector?.index === 0;
    return referenced && !CURRENT_ACTOR.test(prefix) ? neutralizeCompletion(quote) : quote;
  });
}

function hasUnverifiedToolFreeWrite(reply, history = []) {
  if (typeof reply !== 'string' || !reply.trim()) return false;
  const source = Array.isArray(history)
    ? history.map((entry) => normalize(entry?.content)).join('\n')
    : '';
  return normalize(reply)
    .split(/[。.!！\n]/u)
    .some((sentence) => {
      const clauses = neutralizeReferencedQuotes(sentence)
        .replace(PAST_ATTRIBUTE, (attribute) => attribute.replace(/已经|已經|已/gu, ''))
        .split(CLAUSE_BREAK)
        .map((clause) => clause.trim());
      const currentText = clauses
        .map((clause) =>
          isDefinition(clause) || isHistoricalStatement(clause, source)
            ? neutralizeCompletion(clause)
            : clause
        )
        .join('，');
      return hasUnverifiedBusinessWrite(currentText);
    });
}

module.exports = { hasUnverifiedToolFreeWrite };
