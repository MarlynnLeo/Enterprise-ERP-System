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

  static _hasCompletedDraftClaim(text) {
    const completedClaim =
      /(?:已(?:经|在?第一时间)?(?:执行|实施|完成|启动|隔离|通知|验证|确认)|经[^。；;\n]{0,30}(?:调查|验证|检测|复测)[^。；;\n]{0,15}(?:确认|证实)|\balready\s+(?:implemented|completed|verified)\b)/gi;
    for (const match of text.matchAll(completedClaim)) {
      const before = text
        .slice(Math.max(0, match.index - 30), match.index)
        .replace(/[“”"'「」]/g, '');
      const after = text.slice(match.index + match[0].length);
      if (/(?:并非|不是|未曾|尚未|没有)\s*$/.test(before)) continue;
      if (/(?:不得|不能|不应|不要|禁止)(?:宣称|声称|称为|写成|表述为|标记为)?\s*$/.test(before))
        continue;
      if (/^经/.test(match[0]) && /(?:未|尚未|待|拟)(?:再|进行)?\s*$/.test(before)) continue;
      if (/^经/.test(match[0]) && /^(?:是否|可否|后再|后方可|后才能|后才)/.test(after)) continue;
      if (/\balready\b/i.test(match[0]) && /\b(?:not|never|not yet)(?:\s+been)?\s*$/i.test(before))
        continue;
      return true;
    }
    return false;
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
    if (proposalTexts.some((value) => this._hasCompletedDraftClaim(value))) {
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

    const systemPrompt = `你是浙江开控电气有限公司(KACON)的质量顾问，按8D、IATF 16949和ISO 9001生成完整待核实草稿，供原业务流程审核。
生成日期：${today}；问题发生日期：${dateFact}。已知事实以原输入为准，未知信息待核实。原因是待验证假设，措施是拟执行建议，实施和验证结果由业务人员填写。
只返回以下JSON对象，所有字段都保留：
{
  "title": "产品与缺陷纠正预防措施报告",
  "d1_team_leader": "真实名单中的纯姓名，未知留空",
  "d1_team_members": ["真实名单中的纯姓名，未知则空数组"],
  "d2_problem_description": "简述原输入现象、日期、数量，缺失事实标待确认",
  "d2_occurrence_date": "${occurrenceDate}",
  "d2_defect_type": "缺陷分类",
  "d3_containment_actions": ["拟24小时内隔离措施", "拟排查范围", "拟协调事项"],
  "d4_root_cause": "候选5-Why链：Why1→Why2→Why3→Why4→Why5→候选根因；每层注明待核查证据",
  "d4_analysis_method": "5why",
  "d4_contributing_factors": ["人因素", "机因素", "料因素", "法因素", "环因素"],
  "d5_corrective_actions": ["拟纠正措施与责任部门1", "拟纠正措施与责任部门2", "拟纠正措施与责任部门3"],
  "d5_target_date_days": 14,
  "d6_verification_method": "拟验证方法、待核准抽样方案、现行标准与周期",
  "d7_preventive_actions": ["拟同类产品横向排查", "拟流程预防措施"],
  "d7_standardization": "建议核实或修订的作业指导书、控制计划、检验标准和FMEA名称",
  "d8_summary": "待核实草稿，原因待验证，措施尚未实施",
  "d8_lessons_learned": "体系、流程与人员能力的拟复盘方向"
}

编写说明：
1. D1组长优先品质部或总经办；按实际名单选至少3个不同部门协作，无名单时组长留空、成员空数组。
2. 围绕一个主要候选原因给出完整5-Why初稿，每层约20字注明记录或实物核查方向；其余影响因素列入人/机/料/法/环，保持待验证状态。
3. D3和D5各至少3项，D7至少2项；措施对应候选原因并注明责任部门，每项约20-35字。正文合计约500-700字，所有D1-D8章节一次返回，各章不重复背景。
4. 不得编造工艺参数、验收阈值、测试结果或受控文件编号；只引用原输入已知内容与现行规范，参数和抽样方案待技术部核准。拟/建议措施不表述为已完成。`;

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

    const userPrompt = `请根据以下事实及真实负责人名单，按指定JSON生成完整8D待核实草稿。没有现场调查、实施及验证记录，所有原因和措施保持待核实状态。

${contextInfo}`;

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
