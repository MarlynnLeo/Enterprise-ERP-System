/**
 * 8D报告 AI 智能分析服务（专业深度优化版）
 * @description 基于统一 OpenAI-compatible AI 配置，针对浙江开控电气有限公司(KACON)的成品质量问题
 *              生成符合 IATF 16949 标准的专业级8D报告
 *
 * 核心优化：
 * 1. D1 团队基于公司真实部门结构（品质部/技术部/生产部/采购部等）
 * 2. D2 保留已知发生日期，未知日期留空
 * 3. D6 实施结果留空（尚未验证），仅生成验证方法和验证计划
 * 4. 提示词深度优化，贴合电气/工控产品制造场景
 *
 * @module services/business/EightDAIService
 */

const { logger } = require('../../utils/logger');
const UnifiedAIClient = require('../ai/UnifiedAIClient');
const { AIAnalysisRequestContext } = require('./AIAnalysisRequestContext');
const { isValidDateOnly } = require('../../utils/dateOnly');
const { mapKeysToSnake } = require('../../utils/fieldMap');
const BusinessError = require('../../utils/BusinessError');
const crypto = require('crypto');

// 速率限制
const RATE_LIMIT = {
  maxRetries: 3,
  baseDelayMs: 2000,
  maxDelayMs: 20000,
  minRequestIntervalMs: 1000,
};

// ===================== 公司背景常量 =====================

class EightDAIService {
  static _lastRequestTime = 0;

  /**
   * 延迟工具
   */
  static _sleep(ms, context) {
    return context.sleep(ms);
  }

  /**
   * 请求限流
   */
  static async _throttle(context) {
    context.assertActive();
    const now = Date.now();
    const elapsed = now - this._lastRequestTime;
    if (elapsed < RATE_LIMIT.minRequestIntervalMs) {
      await this._sleep(RATE_LIMIT.minRequestIntervalMs - elapsed, context);
    }
    this._lastRequestTime = Date.now();
  }

  /**
   * 获取当日日期字符串（YYYY-MM-DD 格式）
   */
  static _getToday() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /**
   * 调用统一 AI（含重试机制）
   * @param {string} systemPrompt - 系统提示词
   * @param {string} userPrompt - 用户消息
   * @returns {Promise<{content: string, usage: Object}>}
   */
  static async callAI(systemPrompt, userPrompt, requestOptions = {}) {
    const context = AIAnalysisRequestContext.from(requestOptions);
    try {
      for (let attempt = 0; attempt <= RATE_LIMIT.maxRetries; attempt++) {
        try {
          context.assertActive();
          await this._throttle(context);
          const result = await context.run(() =>
            UnifiedAIClient.createChatCompletion({
              serviceName: '8D AI service',
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.35,
              topP: 0.95,
              retries: 0,
              deadline: context.deadline,
              timeoutMs: context.remainingMs(),
              signal: context.signal,
            })
          );
          const { content, usage, model, provider } = result;
          logger.info(`[8D-AI] Provider:${provider} | 模型:${model} | Token:${usage.total_tokens}`);
          return { content, usage, model };
        } catch (error) {
          context.assertActive();
          const retryable =
            error.status === 429 ||
            error.status >= 500 ||
            ['ECONNRESET', 'ETIMEDOUT'].includes(error.code);
          if (!retryable || attempt === RATE_LIMIT.maxRetries) throw error;
          const delay = Math.min(
            RATE_LIMIT.baseDelayMs * 2 ** attempt + crypto.randomInt(0, 1000),
            RATE_LIMIT.maxDelayMs
          );
          await this._sleep(delay, context);
        }
      }
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }

  /**
   * 从AI回复中提取JSON（高容错深度解析）
   */
  static extractJSON(text) {
    if (!text || typeof text !== 'string') {
      throw new BusinessError('AI回复内容为空，请重新生成8D报告', null, 'INVALID_AI_RESULT', 502);
    }

    // 1. 过滤思考标签与多余控制字符
    let cleaned = text.replace(/^\s*(?:<think>[\s\S]*?<\/think>\s*)+/i, '').trim();

    // 2. 提取 Markdown 代码块或大括号包裹的 JSON
    const jsonMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (jsonMatch) {
      cleaned = jsonMatch[1].trim();
    } else {
      const firstBrace = cleaned.indexOf('{');
      const lastBrace = cleaned.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
        cleaned = cleaned.substring(firstBrace, lastBrace + 1);
      }
    }

    // 3. 优先尝试直接解析
    try {
      return JSON.parse(cleaned);
    } catch {
      // 4. 容错修复：移除注释、尾随逗号、不可打印字符
      try {
        return JSON.parse(this._repairJSON(cleaned));
      } catch {
        logger.error('[8D-AI] JSON解析及修复均失败');
        throw new BusinessError(
          'AI回复不是有效的8D报告JSON，请重新生成',
          null,
          'INVALID_AI_RESULT',
          502
        );
      }
    }
  }

  static _repairJSON(text) {
    let result = '';
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index++) {
      const character = text[index];
      if (inString) {
        result += character;
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
      } else if (character === '"') {
        inString = true;
        result += character;
      } else if (character === '/' && text[index + 1] === '/') {
        while (index + 1 < text.length && !/[\r\n]/.test(text[index + 1])) index++;
        result += ' ';
      } else if (character === '/' && text[index + 1] === '*') {
        const end = text.indexOf('*/', index + 2);
        if (end < 0) throw new Error('Unclosed JSON comment');
        index = end + 1;
        result += ' ';
      } else if (!/[^\x20-\x7E\t\r\n\u00A0-\uFFFF]/.test(character)) {
        result += character;
      }
    }
    let repaired = '';
    inString = false;
    escaped = false;
    for (let index = 0; index < result.length; index++) {
      const character = result[index];
      if (!inString && character === ',') {
        let next = index + 1;
        while (/\s/.test(result[next] || '') && next < result.length) next++;
        if (result[next] === ']' || result[next] === '}') continue;
      }
      repaired += character;
      if (inString && escaped) escaped = false;
      else if (inString && character === '\\') escaped = true;
      else if (character === '"') inString = !inString;
    }
    return repaired;
  }

  static _teamDirectory(params) {
    if (params.teamDirectory !== undefined) {
      if (!Array.isArray(params.teamDirectory)) {
        throw new BusinessError('部门负责人名单格式无效，请重试', null, 'VALIDATION_ERROR', 400);
      }
      return params.teamDirectory
        .filter(
          (person) =>
            person && typeof person.manager_name === 'string' && person.manager_name.trim()
        )
        .map((person) => ({
          name: person.manager_name.trim(),
          department: typeof person.dept_name === 'string' ? person.dept_name.trim() : '',
        }));
    }
    if (typeof params.usersListStr !== 'string') return [];
    return params.usersListStr
      .split(/\r?\n/)
      .map((line) => {
        const match = line.trim().match(/^(.+?)负责人[：:]\s*(.+)$/);
        return match ? { department: match[1].trim(), name: match[2].trim() } : null;
      })
      .filter(Boolean);
  }

  static _resolveTeam(result, directory) {
    if (!directory.length)
      return {
        leader: '',
        members: [],
        warnings: ['当前没有可用的部门负责人名单，D1团队请在保存草稿前按实际人员补齐。'],
      };
    const names = new Set(directory.map((person) => person.name));
    const normalize = (value) => {
      const name = String(value || '').trim();
      if (!name) return '';
      if (names.has(name)) return name;
      const withoutLabel = name
        .replace(/^[^：:]+负责人[：:]\s*/, '')
        .replace(/\s*[（(][^）)]*[）)]\s*$/, '')
        .trim();
      if (names.has(withoutLabel)) return withoutLabel;
      throw new BusinessError(
        'AI生成的D1团队人员不在实际负责人名单中，请重新生成',
        null,
        'INVALID_AI_RESULT',
        502
      );
    };
    const leader = normalize(result.d1_team_leader);
    const members = [
      ...new Set(
        (result.d1_team_members || []).map(normalize).filter((name) => name && name !== leader)
      ),
    ];
    return { leader, members, warnings: [] };
  }

  static _validateReport(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BusinessError('AI未返回有效的8D报告内容，请重试', null, 'INVALID_AI_RESULT', 502);
    }
    const result = mapKeysToSnake(raw);
    const textFields = [
      'd2_problem_description',
      'd4_root_cause',
      'd6_verification_method',
      'd7_standardization',
      'd8_summary',
      'd8_lessons_learned',
    ];
    const actionFields = [
      'd3_containment_actions',
      'd5_corrective_actions',
      'd7_preventive_actions',
    ];
    const invalid = textFields.filter(
      (field) => typeof result[field] !== 'string' || !result[field].trim()
    );
    for (const field of actionFields) {
      if (
        !Array.isArray(result[field]) ||
        !result[field].length ||
        result[field].some((value) => typeof value !== 'string' || !value.trim())
      )
        invalid.push(field);
    }
    for (const field of ['d1_team_members', 'd4_contributing_factors']) {
      if (
        result[field] !== undefined &&
        (!Array.isArray(result[field]) ||
          result[field].some((value) => typeof value !== 'string' || !value.trim()))
      )
        invalid.push(field);
    }
    for (const field of ['title', 'd1_team_leader', 'd2_defect_type', 'd4_analysis_method']) {
      if (result[field] !== undefined && typeof result[field] !== 'string') invalid.push(field);
    }
    if (
      result.d5_target_date_days !== undefined &&
      (!Number.isInteger(result.d5_target_date_days) ||
        result.d5_target_date_days < 1 ||
        result.d5_target_date_days > 365)
    )
      invalid.push('d5_target_date_days');
    if (invalid.length) {
      throw new BusinessError(
        `AI返回的8D报告章节不完整（${[...new Set(invalid.map((field) => field.slice(0, 2).toUpperCase()))].join('、')}），请重新生成`,
        null,
        'INVALID_AI_RESULT',
        502
      );
    }
    for (const [field, value] of Object.entries(result)) {
      if (typeof value === 'string') result[field] = value.trim();
      if (Array.isArray(value))
        result[field] = value.map((item) => (typeof item === 'string' ? item.trim() : item));
    }
    return result;
  }

  static _resolveOccurrenceDate(problemDescription, suppliedDate) {
    if (suppliedDate !== undefined && suppliedDate !== null && suppliedDate !== '') {
      if (!isValidDateOnly(suppliedDate)) {
        throw new BusinessError(
          '问题发生日期必须为有效的YYYY-MM-DD日期',
          null,
          'VALIDATION_ERROR',
          400
        );
      }
      return suppliedDate;
    }
    const matches = [
      ...problemDescription.matchAll(/(?<!\d)(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})(?:日)?(?!\d)/g),
    ];
    const dates = new Set(
      matches
        .map((match) => `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`)
        .filter(isValidDateOnly)
    );
    return dates.size === 1 ? [...dates][0] : '';
  }

  // The model has no shop-floor evidence. Keep observations sourced to the
  // supplied problem, and treat all generated causes/actions as proposals.
  static _draftFactDescription(params, occurrenceDate) {
    const lines = [`已知问题（原始描述）：${params.problemDescription.trim()}`];
    if (typeof params.materialName === 'string' && params.materialName.trim()) {
      lines.push(`涉及产品/物料：${params.materialName.trim()}`);
    }
    lines.push(`发生日期：${occurrenceDate || '待确认'}`);
    lines.push(
      `影响数量：${
        params.quantityAffected !== undefined && params.quantityAffected !== null
          ? `${Number(params.quantityAffected)} 件`
          : '待确认'
      }`
    );
    lines.push(
      '5W2H补充：发现环节、发现人员、批次、试验条件和影响以原始描述为准；未提供的信息待业务核实。'
    );
    return lines.join('\n');
  }

  static _validateDraftProposals(result, params) {
    const fields = [
      'd3_containment_actions',
      'd4_root_cause',
      'd4_contributing_factors',
      'd5_corrective_actions',
      'd6_verification_method',
      'd7_preventive_actions',
      'd7_standardization',
      'd8_lessons_learned',
    ];
    const proposalTexts = fields.flatMap((field) =>
      Array.isArray(result[field])
        ? result[field]
        : typeof result[field] === 'string'
          ? [result[field]]
          : []
    );
    const completedClaim =
      /(?:已(?:经|在?第一时间)?(?:执行|实施|完成|启动|隔离|通知|验证|确认)|经[^。；;\n]{0,30}(?:调查|验证|检测|复测)[^。；;\n]{0,15}(?:确认|证实)|\balready\s+(?:implemented|completed|verified)\b)/i;
    if (proposalTexts.some((value) => completedClaim.test(value))) {
      throw new BusinessError(
        'AI草稿将未核实的调查或措施写成已完成，请重新生成待核实提案',
        null,
        'INVALID_AI_RESULT',
        502
      );
    }

    const source = ['problemDescription', 'materialName', 'supplierName', 'defectType']
      .map((field) => (typeof params[field] === 'string' ? params[field] : ''))
      .join('\n');
    const engineeringSetting =
      /(?<![\dA-Za-z])([+-]?\d+(?:\.\d+)?)(?:\s*(±|\+\/-|[-~～–至])\s*(\d+(?:\.\d+)?))?\s*(℃|°[CF]|MPa|N[·.]m|rpm|mm|μm|µm|mA|mV|mΩ|Ω|V|A|Hz)(?![A-Za-z])/gi;
    const settingKey = (match) => {
      const modifier = match[2]
        ? `${['±', '+/-'].includes(match[2]) ? '±' : '-'}${Number(match[3])}`
        : '';
      return `${Number(match[1])}${modifier}:${match[4].toLowerCase().replace('°c', '℃')}`;
    };
    const suppliedSettings = new Set([...source.matchAll(engineeringSetting)].map(settingKey));
    const documentIdPattern = /\b(?:WI|CP|SOP|QSP|PFMEA|FMEA|KACON)[-_][A-Z0-9][A-Z0-9_-]*\b/g;
    const suppliedDocumentIds = new Set(source.match(documentIdPattern) || []);
    for (const text of proposalTexts) {
      for (const match of text.matchAll(engineeringSetting)) {
        if (!suppliedSettings.has(settingKey(match))) {
          throw new BusinessError(
            'AI草稿包含未提供的工艺或验收参数，请依据现行规范重新生成',
            null,
            'INVALID_AI_RESULT',
            502
          );
        }
      }
      const documentIds = text.match(documentIdPattern) || [];
      if (documentIds.some((id) => !suppliedDocumentIds.has(id))) {
        throw new BusinessError(
          'AI草稿包含未提供的受控文件编码，请核实文件名称后重新生成',
          null,
          'INVALID_AI_RESULT',
          502
        );
      }
    }
  }

  // ==================== 核心业务方法 ====================

  /**
   * 一键生成8D报告全部内容（专业深度优化版）
   * @param {Object} params - 参数
   * @param {string} params.problemDescription - 问题描述（必填）
   * @param {string} [params.materialName] - 物料名称
   * @param {string} [params.supplierName] - 供应商名称
   * @param {string} [params.defectType] - 缺陷类型
   * @param {number} [params.quantityAffected] - 影响数量
   * @param {string} [params.priority] - 优先级
   * @param {string} [params.usersListStr] - 真实公司员工花名册
   * @returns {Promise<Object>} 生成的8D报告内容
   */
  static async generateFullReport(params, requestOptions = {}) {
    const {
      problemDescription,
      materialName,
      supplierName,
      defectType,
      quantityAffected,
      priority,
      occurrenceDate: suppliedOccurrenceDate,
    } = params;

    if (typeof problemDescription !== 'string' || problemDescription.trim().length < 5) {
      throw new BusinessError('请输入至少5个字的问题描述', null, 'VALIDATION_ERROR', 400);
    }
    if (
      quantityAffected !== undefined &&
      quantityAffected !== null &&
      (!['number', 'string'].includes(typeof quantityAffected) ||
        (typeof quantityAffected === 'string' &&
          !/^\d+(?:\.\d+)?$/.test(quantityAffected.trim())) ||
        !Number.isFinite(Number(quantityAffected)) ||
        Number(quantityAffected) < 0)
    ) {
      throw new BusinessError('影响数量必须为有效的非负数', null, 'VALIDATION_ERROR', 400);
    }

    const directory = this._teamDirectory(params);

    const today = this._getToday();
    const occurrenceDate = this._resolveOccurrenceDate(problemDescription, suppliedOccurrenceDate);
    const dateFact = occurrenceDate || '未知，发生日期留空，在问题描述中注明待确认';

    const systemPrompt = `你是浙江开控电气有限公司(KACON品牌)的资深质量管理总监，精通8D问题解决方法论、IATF 16949和ISO 9001标准。
公司主营工业电气控制元件（脚踏开关、按钮开关、行程开关等），产品面向全球工业客户。

公司组织架构（真实部门）：
- 品质部：负责IQC来料检验、IPQC过程检验、FQC成品检验、客诉处理
- 技术部：负责产品设计、工艺开发、技术标准制定、FMEA分析
- 生产部：负责产线管理、设备维护、生产排程、车间现场管理
- 采购部：负责供应商管理、来料质量协调、供应商审核
- 仓储部：负责原材料和成品出入库管理、先进先出(FIFO)
- 总经办：负责质量体系管理、管理评审、资源协调

生产车间：脚踏组A、脚踏组B、行程组、新产品组、B系列组

你需要根据客户投诉或内部发现的质量问题，生成专业级8D待核实草稿。根因分析是待验证假设，措施是待实施建议；团队核实事实并完成原业务审核后再形成对客户报告。

报告生成日期：${today}。问题发生日期：${dateFact}。生成日期与发生日期是两个不同字段。

请严格返回以下JSON格式（不要包含任何markdown代码块标记，直接输出JSON）：
{
  "title": "简明专业的报告标题（格式：[产品类型][缺陷]纠正预防措施报告，15-30字）",
  "d1_team_leader": "名单中的真实姓名；没有名单时留空",
  "d1_team_members": ["名单中的真实姓名；没有名单时返回空数组"],
  "d2_problem_description": "简要复述输入的现象、已知发生日期:${dateFact}及数量；未知人物、地点、批次和测试条件只标待确认，不填补细节",
  "d2_occurrence_date": "${occurrenceDate}",
  "d2_defect_type": "缺陷分类",
  "d3_containment_actions": ["24小时内可执行的紧急遏制措施1", "措施2", "措施3（至少3条，含隔离/排查/通知客户等）"],
  "d4_root_cause": "待验证假设，使用5-Why逐层深入：Why1→Why2→Why3→Why4→Why5→候选根因。区分直接原因与根本原因，每层说明应核查的记录或实物证据，不得称已调查确认",
  "d4_analysis_method": "5why",
  "d4_contributing_factors": ["人(Man)-操作相关因素", "机(Machine)-设备/工装因素", "料(Material)-原材料因素", "法(Method)-工艺/标准因素", "环(Environment)-环境因素"],
  "d5_corrective_actions": ["针对根因的永久纠正措施1(需具体到责任部门)", "措施2", "措施3"],
  "d5_target_date_days": 14,
  "d6_verification_method": "精炼的待核准验证计划（验证方法、抽样方案、现行判定标准及周期；尚未实施，不写结果）",
  "d7_preventive_actions": ["横向展开预防措施1(防止类似问题在其他产线/产品重现)", "措施2"],
  "d7_standardization": "建议核实或修订的文件名称：作业指导书、控制计划、检验标准、FMEA等。编号仅引用原输入已有编号，未知编号留待核实",
  "d8_summary": "简要草稿状态：问题待核实、原因待验证、措施尚未实施，不重复全文，不宣称调查、隔离、整改或客户响应已完成",
  "d8_lessons_learned": "拟复盘方向（从体系/流程/人员能力三个维度提出待核实改善方向，不得把推测写成已证实教训）"
}

硬性要求：
1. D1团队组长和成员必须从下文【公司部门负责人名单】中挑选真实的员工姓名填充，【极其重要】输出必须仅仅是干干净净的姓名（如：张三），不要、严禁在姓名后面增加任何括号、部门名或冒号（绝不能输出类似“李四(品质部)”或“生产部主管：王五”这种格式，这会导致系统崩溃，只能输出“李四”）。
2. D2发生日期以输入业务事实为准：${dateFact}。未知日期不得编造，也不得用报告生成日期补齐；其他未知事实标注待确认。
3. D3遏制措施至少3条，且必须是24小时内可落地执行的动作
4. D4根因分析必须体现逐层递进的5-Why逻辑链，明确所有原因均为待验证假设
5. D4促成因素必须按人/机/料/法/环五大维度分析
6. D5纠正措施必须与D4根因一一对应
7. D6只提供验证方案和方法，明确说明"待实施验证"，不要编造验证结果数据
8. D7必须包含横向展开（同类产品/工序排查）和文件标准化两部分
9. 所有措施必须具体、可量化、可追溯，避免"加强管理""提高意识"等空话
10. 不得编造工艺参数、测试结果、批次号、受控文件编码或已完成动作。未提供的绝对温度、压力、尺寸、电气阈值等只说明依据现行规范，由技术部核准；可以提出待核准的抽样批数和整改期限。
11. D3、D5、D7只写建议/拟执行动作；D6为待核准验证计划；D8必须写尚未实施，不得出现“已完成整改”“经调查确认”“彻底消除了隐患”等无事实依据的结案说法。
12. 语言风格：严谨专业、措施具体，并清楚区分已知事实、原因假设和行动计划。
13. 初稿内容精炼，正文合计约1200-1600汉字（不含JSON字段名）。D4保留完整5-Why及待核查证据，每条措施控制在60字内；D6约120-180字，D8状态摘要约40字。避免各章节重复背景和未经核实的长篇细节，返回全部字段的完整JSON。`;

    // 构建上下文信息
    let contextInfo = `【客户投诉/质量问题描述】\n${problemDescription}`;
    if (materialName) contextInfo += `\n【涉及产品/物料】${materialName}`;
    if (supplierName) contextInfo += `\n【投诉客户】${supplierName}`;
    if (defectType) contextInfo += `\n【初步缺陷分类】${defectType}`;
    if (quantityAffected !== undefined && quantityAffected !== null)
      contextInfo += `\n【影响数量】${quantityAffected} 件`;
    contextInfo += `\n【问题发生日期】${dateFact}\n【报告生成日期】${today}`;
    if (priority) {
      const priorityMap = { low: '一般', medium: '重要', high: '紧急', critical: '特急(停线级)' };
      contextInfo += `\n【紧急程度】${priorityMap[priority] || priority}`;
    }
    const rosterText = directory
      .map((person) => `${person.department}负责人：${person.name}`)
      .join('\n');
    contextInfo += `\n\n【公司当前各部门实际负责人名单(请从以下名单中抽取组长和成员)】\n${rosterText || '未提供可用名单：D1团队组长留空、成员返回空数组，等待人工指派，不得编造姓名。'}`;

    const userPrompt = `请根据以下质量问题信息，为浙江开控电气有限公司(KACON)生成一份专业的8D待核实草稿。
原输入是已知事实；原因、措施和验证方案由团队核实。没有现场调查和实施记录，不得宣称已完成调查或整改，也不得编造工艺参数或文件编号。

${contextInfo}

特别注意：
1. D1团队组长必须从提供名单的"品质部"或"总经办"负责人中挑选其真实姓名，团队成员也必须从名单里的各个部门负责人中挑选真名，同时涵盖3个以上的不同部门。【最重要的铁律】：只需输出纯姓名字符串，不要带上任何职务、括号、修饰词！！
2. D2使用已知问题发生日期 ${dateFact}，保留原始追溯事实。
3. D3遏制措施须立即可执行：如对在库成品100%全检、暂停发货、向客户发出质量预警通知等
4. D4因果分析提出需要逐层验证的假设和证据，尚未调查的管理体系问题必须写为候选原因
5. D6验证方法要明确但不包含结果数据（注明"待纠正措施实施后执行验证"）
6. 措施中所涉及的部门请使用公司实际部门名称
7. 除输入已提供的参数外，不输出绝对工艺/验收参数；参照现行产品规范，待技术部核准。D8保留尚未实施与待验证状态。`;

    logger.info(
      `[8D-AI] 开始生成专业级8D报告 | 公司:KACON | 日期:${today} | 描述长度:${problemDescription.length}字`
    );

    const context = AIAnalysisRequestContext.from(requestOptions);
    try {
      const { content, usage, model } = await this.callAI(systemPrompt, userPrompt, context);
      const result = this._validateReport(this.extractJSON(content));
      const team = this._resolveTeam(result, directory);
      this._validateDraftProposals(result, params);
      const factDescription = this._draftFactDescription(params, occurrenceDate);
      const rootCause = /^待核实假设/.test(result.d4_root_cause)
        ? result.d4_root_cause
        : `待核实假设（须根据现场记录和实物逐项验证）：\n${result.d4_root_cause}`;

      // 规范化返回数据 —— 确保所有字段有合理默认值
      return {
        success: true,
        generated_at: new Date().toISOString(),
        warnings: [
          ...team.warnings,
          '根因与促成因素是待验证假设，请依据现场记录和实物核实。',
          'D3、D5、D7措施尚未实施，D6须补真实验证记录；D8结案总结待业务核实后完善。',
        ],
        data: {
          title: result.title || `成品质量问题纠正预防措施报告-${today}`,
          // D1 - 团队（基于公司真实部门）
          d1_team_leader: team.leader,
          d1_team_members: team.members,
          // D2 - 发生日期来自输入业务事实，未知时留空
          d2_problem_description: factDescription,
          d2_defect_type: result.d2_defect_type || defectType || '',
          d2_occurrence_date: occurrenceDate,
          // D3 - 遏制措施
          d3_containment_actions: Array.isArray(result.d3_containment_actions)
            ? result.d3_containment_actions
            : [],
          // D4 - 根因分析
          d4_root_cause: rootCause,
          d4_analysis_method: result.d4_analysis_method || '5why',
          d4_contributing_factors: Array.isArray(result.d4_contributing_factors)
            ? result.d4_contributing_factors.map((value) =>
                value.startsWith('待核实因素：') ? value : `待核实因素：${value}`
              )
            : [],
          // D5 - 纠正措施
          d5_corrective_actions: Array.isArray(result.d5_corrective_actions)
            ? result.d5_corrective_actions
            : [],
          d5_target_date_days: result.d5_target_date_days || 14,
          // D6 - 验证方法（仅方法，不含结果——因为尚未实施）
          d6_verification_method: result.d6_verification_method || '',
          d6_implementation_results: '', // 显式留空——待纠正措施实施后填写
          d6_verification_result: 'pending', // 显式标记为待验证
          // D7 - 预防措施
          d7_preventive_actions: Array.isArray(result.d7_preventive_actions)
            ? result.d7_preventive_actions
            : [],
          d7_standardization: result.d7_standardization || '',
          // D8 - 总结
          d8_summary: `本报告为待核实草稿。\n${factDescription}\n根因为待验证假设，建议措施尚未实施。需团队核实原因、执行措施并填写真实D6验证记录后，再完善D8结案总结。`,
          d8_lessons_learned: `拟复盘方向（待根因验证后核实）：\n${result.d8_lessons_learned}`,
        },
        usage,
        model,
      };
    } catch (error) {
      logger.error('[8D-AI] 生成8D报告失败:', error.message);
      throw error;
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }
}

module.exports = EightDAIService;
