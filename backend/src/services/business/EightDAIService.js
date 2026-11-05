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
        const result = await context.run(() => UnifiedAIClient.createChatCompletion({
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
        }));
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
      throw new Error('AI回复内容为空');
    }

    // 1. 过滤思考标签与多余控制字符
    let cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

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
        const repaired = cleaned
          .replace(/\/\/[^\n\r]*/g, '')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/,(\s*[}\]])/g, '$1')
          .replace(/[^\x20-\x7E\t\r\n\u00A0-\uFFFF]/g, '');

        return JSON.parse(repaired);
      } catch (e2) {
        logger.error('[8D-AI] JSON解析及修复均失败. 原始内容:\n', text);
        throw new Error('无法从AI回复中提取有效JSON结构: ' + e2.message, { cause: e2 });
      }
    }
  }

  static _validateReport(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BusinessError('AI未返回有效的8D报告内容，请重试', null, 'INVALID_AI_RESULT', 502);
    }
    const result = mapKeysToSnake(raw);
    const textFields = ['d2_problem_description', 'd4_root_cause', 'd6_verification_method',
      'd7_standardization', 'd8_summary', 'd8_lessons_learned'];
    const actionFields = ['d3_containment_actions', 'd5_corrective_actions', 'd7_preventive_actions'];
    const invalid = textFields.filter((field) => typeof result[field] !== 'string' || !result[field].trim());
    for (const field of actionFields) {
      if (!Array.isArray(result[field]) || !result[field].length ||
          result[field].some((value) => typeof value !== 'string' || !value.trim())) invalid.push(field);
    }
    for (const field of ['d1_team_members', 'd4_contributing_factors']) {
      if (result[field] !== undefined && (!Array.isArray(result[field]) ||
          result[field].some((value) => typeof value !== 'string' || !value.trim()))) invalid.push(field);
    }
    for (const field of ['title', 'd1_team_leader', 'd2_defect_type', 'd4_analysis_method']) {
      if (result[field] !== undefined && typeof result[field] !== 'string') invalid.push(field);
    }
    if (result.d5_target_date_days !== undefined && (!Number.isInteger(result.d5_target_date_days) || result.d5_target_date_days < 1 || result.d5_target_date_days > 365)) invalid.push('d5_target_date_days');
    if (invalid.length) {
      throw new BusinessError(`AI返回的8D报告章节不完整（${[...new Set(invalid.map((field) => field.slice(0, 2).toUpperCase()))].join('、')}），请重新生成`, null, 'INVALID_AI_RESULT', 502);
    }
    for (const [field, value] of Object.entries(result)) {
      if (typeof value === 'string') result[field] = value.trim();
      if (Array.isArray(value)) result[field] = value.map((item) => typeof item === 'string' ? item.trim() : item);
    }
    return result;
  }

  static _resolveOccurrenceDate(problemDescription, suppliedDate) {
    if (suppliedDate !== undefined && suppliedDate !== null && suppliedDate !== '') {
      if (!isValidDateOnly(suppliedDate)) {
        throw new BusinessError('问题发生日期必须为有效的YYYY-MM-DD日期', null, 'VALIDATION_ERROR', 400);
      }
      return suppliedDate;
    }
    const matches = [...problemDescription.matchAll(/(?<!\d)(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})(?:日)?(?!\d)/g)];
    const dates = new Set(matches.map((match) => `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`).filter(isValidDateOnly));
    return dates.size === 1 ? [...dates][0] : '';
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
      usersListStr,
      occurrenceDate: suppliedOccurrenceDate,
    } = params;

    if (typeof problemDescription !== 'string' || problemDescription.trim().length < 5) {
      throw new Error('请输入至少5个字的问题描述');
    }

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

你需要根据客户投诉或内部发现的质量问题，生成面向客户的专业级8D纠正预防措施报告。

报告生成日期：${today}。问题发生日期：${dateFact}。生成日期与发生日期是两个不同字段。

请严格返回以下JSON格式（不要包含任何markdown代码块标记，直接输出JSON）：
{
  "title": "简明专业的报告标题（格式：[产品类型][缺陷]纠正预防措施报告，15-30字）",
  "d1_team_leader": "张三（仅输出纯数字或纯汉字的人名，绝对不允许带任何括号、职务或部门名）",
  "d1_team_members": ["李四", "王五", "赵六（数组内每个元素必须是纯粹的姓名，绝对不要在名字后面追加任何括号或部门）"],
  "d2_problem_description": "结构化的问题描述，必须包含5W2H要素：What(具体缺陷现象)、When(已知发生日期:${dateFact})、Where(发现环节-客户端/出货检验/过程巡检)、Who(发现人-客户/QC)、Why(影响-功能/安全/外观)、How(缺陷表现形式)、How many(影响数量/批次)",
  "d2_occurrence_date": "${occurrenceDate}",
  "d2_defect_type": "缺陷分类",
  "d3_containment_actions": ["24小时内可执行的紧急遏制措施1", "措施2", "措施3（至少3条，含隔离/排查/通知客户等）"],
  "d4_root_cause": "根本原因分析，使用5-Why逐层深入：Why1→Why2→Why3→Why4→Why5→根因结论。必须区分直接原因与根本原因",
  "d4_analysis_method": "5why",
  "d4_contributing_factors": ["人(Man)-操作相关因素", "机(Machine)-设备/工装因素", "料(Material)-原材料因素", "法(Method)-工艺/标准因素", "环(Environment)-环境因素"],
  "d5_corrective_actions": ["针对根因的永久纠正措施1(需具体到责任部门)", "措施2", "措施3"],
  "d5_target_date_days": 14,
  "d6_verification_method": "验证方案描述（含验证方法、抽样方案、判定标准、验证周期，但不含最终结果——因为尚未实施验证）",
  "d7_preventive_actions": ["横向展开预防措施1(防止类似问题在其他产线/产品重现)", "措施2"],
  "d7_standardization": "需要修订或新增的文件清单：包括作业指导书(WI)、控制计划(CP)、检验标准、FMEA更新等",
  "d8_summary": "总结概要（100-200字：问题概述→原因→采取的措施→预期效果→后续监控计划）",
  "d8_lessons_learned": "经验教训（从体系/流程/人员能力三个维度总结，并提出改善方向）"
}

硬性要求：
1. D1团队组长和成员必须从下文【公司部门负责人名单】中挑选真实的员工姓名填充，【极其重要】输出必须仅仅是干干净净的姓名（如：张三），不要、严禁在姓名后面增加任何括号、部门名或冒号（绝不能输出类似“李四(品质部)”或“生产部主管：王五”这种格式，这会导致系统崩溃，只能输出“李四”）。
2. D2发生日期以输入业务事实为准：${dateFact}。未知日期不得编造，也不得用报告生成日期补齐；其他未知事实标注待确认。
3. D3遏制措施至少3条，且必须是24小时内可落地执行的动作
4. D4根因分析必须体现逐层递进的5-Why逻辑链
5. D4促成因素必须按人/机/料/法/环五大维度分析
6. D5纠正措施必须与D4根因一一对应
7. D6只提供验证方案和方法，明确说明"待实施验证"，不要编造验证结果数据
8. D7必须包含横向展开（同类产品/工序排查）和文件标准化两部分
9. 所有措施必须具体、可量化、可追溯，避免"加强管理""提高意识"等空话
10. 语言风格：严谨专业、面向客户可呈现，体现KACON作为专业电气制造商的专业水准`;

    // 构建上下文信息
    let contextInfo = `【客户投诉/质量问题描述】\n${problemDescription}`;
    if (materialName) contextInfo += `\n【涉及产品/物料】${materialName}`;
    if (supplierName) contextInfo += `\n【投诉客户】${supplierName}`;
    if (defectType) contextInfo += `\n【初步缺陷分类】${defectType}`;
    if (quantityAffected) contextInfo += `\n【影响数量】${quantityAffected} 件/批`;
    contextInfo += `\n【问题发生日期】${dateFact}\n【报告生成日期】${today}`;
    if (priority) {
      const priorityMap = { low: '一般', medium: '重要', high: '紧急', critical: '特急(停线级)' };
      contextInfo += `\n【紧急程度】${priorityMap[priority] || priority}`;
    }
    if (usersListStr) {
      contextInfo += `\n\n【公司当前各部门实际负责人名单(请从以下名单中抽取组长和成员)】\n${usersListStr}`;
    }

    const userPrompt = `请根据以下质量问题信息，为浙江开控电气有限公司(KACON)生成一份专业的8D纠正预防措施报告。
此报告将直接呈送给投诉客户，代表公司的质量管控水平和问题处理态度，请确保内容专业严谨。

${contextInfo}

特别注意：
1. D1团队组长必须从提供名单的"品质部"或"总经办"负责人中挑选其真实姓名，团队成员也必须从名单里的各个部门负责人中挑选真名，同时涵盖3个以上的不同部门。【最重要的铁律】：只需输出纯姓名字符串，不要带上任何职务、括号、修饰词！！
2. D2使用已知问题发生日期 ${dateFact}，保留原始追溯事实。
3. D3遏制措施须立即可执行：如对在库成品100%全检、暂停发货、向客户发出质量预警通知等
4. D4因果分析要追溯到管理体系层面的根本原因，而不仅仅是操作层面
5. D6验证方法要明确但不包含结果数据（注明"待纠正措施实施后执行验证"）
6. 措施中所涉及的部门请使用公司实际部门名称`;

    logger.info(
      `[8D-AI] 开始生成专业级8D报告 | 公司:KACON | 日期:${today} | 描述长度:${problemDescription.length}字`
    );

    const context = AIAnalysisRequestContext.from(requestOptions);
    try {
      const { content, usage, model } = await this.callAI(systemPrompt, userPrompt, context);
      const result = this._validateReport(this.extractJSON(content));

      // 规范化返回数据 —— 确保所有字段有合理默认值
      return {
        success: true,
        generated_at: new Date().toISOString(),
        data: {
          title: result.title || `成品质量问题纠正预防措施报告-${today}`,
          // D1 - 团队（基于公司真实部门）
          d1_team_leader: result.d1_team_leader || '',
          d1_team_members: Array.isArray(result.d1_team_members) ? result.d1_team_members : [],
          // D2 - 发生日期来自输入业务事实，未知时留空
          d2_problem_description: result.d2_problem_description,
          d2_defect_type: result.d2_defect_type || defectType || '',
          d2_occurrence_date: occurrenceDate,
          // D3 - 遏制措施
          d3_containment_actions: Array.isArray(result.d3_containment_actions)
            ? result.d3_containment_actions
            : [],
          // D4 - 根因分析
          d4_root_cause: result.d4_root_cause || '',
          d4_analysis_method: result.d4_analysis_method || '5why',
          d4_contributing_factors: Array.isArray(result.d4_contributing_factors)
            ? result.d4_contributing_factors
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
          d8_summary: result.d8_summary || '',
          d8_lessons_learned: result.d8_lessons_learned || '',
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
