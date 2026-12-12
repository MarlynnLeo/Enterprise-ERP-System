/**
 * AI预算分析服务 - 基于统一 OpenAI-compatible AI 配置
 *
 * 功能矩阵：
 * 1. 预算编制建议 - 基于历史数据+AI分析推荐预算
 * 2. 异常检测 - AI识别执行率异常并给出专业解读
 * 3. 预算优化建议 - AI给出资金调配和管理优化方案
 * 4. 年度对比分析 - AI对比两个年度的预算执行差异
 * 5. 综合报告生成 - 一键生成完整的AI分析报告
 *
 * 增强特性：
 * - 内存缓存（30分钟有效期），避免重复调用浪费Token
 * - Token用量追踪，每次调用记录消耗
 * - 指数退避重试 + 请求限流
 *
 * @module services/business/BudgetAIService
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const UnifiedAIClient = require('../ai/UnifiedAIClient');
const AiSettingsService = require('../ai/AiSettingsService');
const { AIAnalysisRequestContext } = require('./AIAnalysisRequestContext');
const {
  budgetDetailActualAmountSql,
  budgetDepartmentExpression,
} = require('../../utils/finance/budgetUsageSql');
const { hasPricePermissionFromPermissions } = require('../../utils/desensitizer');
const { normalizeStatus } = require('../../constants/statusRegistry');
const BusinessError = require('../../utils/BusinessError');
const Precision = require('../../utils/precision');
const { mapKeysToSnake } = require('../../utils/fieldMap');
const { currentDateString } = require('../../utils/dateUtils');
const crypto = require('crypto');

// 速率限制配置
const RATE_LIMIT_CONFIG = {
  maxRetries: 3, // 最大重试次数
  baseDelayMs: 3000, // 基础等待时间（3秒）
  maxDelayMs: 30000, // 最大等待时间（30秒）
  minRequestIntervalMs: 1500, // 请求最小间隔（1.5秒）
};

// 缓存配置
const CACHE_TTL_MS = 30 * 60 * 1000; // 缓存有效期30分钟

class BudgetAIService {
  // ==================== 基础设施 ====================

  // Check before reading cached financial prose or fetching amounts for a model.
  static _assertPriceAccess(authorization) {
    if (!hasPricePermissionFromPermissions(authorization?.permissions, 'view')) {
      throw new BusinessError('AI预算分析需要金额查看权限', null, 'FORBIDDEN', 403);
    }
  }

  // 上次请求时间戳，用于控制请求频率
  static _lastRequestTime = 0;

  // 内存缓存 Map<string, { data, timestamp }>
  static _cache = new Map();

  // 累计Token用量统计
  static _totalUsage = {
    prompt_tokens: 0,
    completion_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    call_count: 0,
  };

  /**
   * 延迟指定毫秒
   */
  static _sleep(ms, context) {
    return context.sleep(ms);
  }

  /**
   * 请求间隔限流
   */
  static async _throttle(context) {
    context.assertActive();
    const now = Date.now();
    const elapsed = now - this._lastRequestTime;
    if (elapsed < RATE_LIMIT_CONFIG.minRequestIntervalMs) {
      const waitTime = RATE_LIMIT_CONFIG.minRequestIntervalMs - elapsed;
      logger.info(`[AI限流] 距上次请求仅${elapsed}ms，等待${waitTime}ms...`);
      await this._sleep(waitTime, context);
    }
    this._lastRequestTime = Date.now();
  }

  static _execute(context, ...args) {
    return context.run(() => db.pool.execute(...args));
  }

  static async _dataCacheKey(scope, data, context) {
    const config = await context.run(() => AiSettingsService.getRuntimeConfig());
    // The digest includes credentials and access settings without logging them.
    const canonical = (value) => {
      if (Array.isArray(value)) return value.map(canonical);
      if (value instanceof Date) return value.toISOString();
      if (value && typeof value === 'object')
        return Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])])
        );
      return value;
    };
    const fingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify(canonical([data, config])))
      .digest('hex');
    return `${scope}:${fingerprint}`;
  }

  static async _setAnalysisCache(key, response, scope, data, context) {
    // A settings edit while the provider is running must not bind a response
    // to the previous configuration's cache key.
    if (key === (await this._dataCacheKey(scope, data, context))) {
      context.assertActive();
      this._setCache(key, response);
    }
  }

  /**
   * 缓存读取
   * @param {string} key - 缓存键
   * @returns {Object|null} 缓存数据或null
   */
  static _getCache(key) {
    const entry = this._cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
      this._cache.delete(key);
      return null;
    }
    logger.info(`[AI缓存] 命中缓存: ${key}`);
    return entry.data;
  }

  /**
   * 缓存写入
   */
  static _setCache(key, data) {
    this._cache.set(key, { data, timestamp: Date.now() });
    // 清理过期缓存并限制最大缓存条目数，防止长周期运行内存增长
    const now = Date.now();
    for (const [k, v] of this._cache.entries()) {
      if (now - v.timestamp > CACHE_TTL_MS) {
        this._cache.delete(k);
      }
    }
    while (this._cache.size > 200) {
      const oldestKey = this._cache.keys().next().value;
      if (oldestKey === undefined) break;
      this._cache.delete(oldestKey);
    }
  }

  /**
   * 获取Token用量统计
   */
  static getUsageStats() {
    return { ...this._totalUsage };
  }

  // ==================== 核心AI调用 ====================

  /**
   * 调用统一 AI 大模型（含指数退避重试、请求限流、Token追踪）
   * @param {string} systemPrompt - 系统提示词
   * @param {string} userPrompt - 用户消息（包含数据）
   * @returns {Promise<{content: string, usage: Object}>} AI回复内容和Token用量
   */
  static async callAI(systemPrompt, userPrompt, requestOptions = {}) {
    const context = AIAnalysisRequestContext.from(requestOptions);
    try {
      for (let attempt = 0; attempt <= RATE_LIMIT_CONFIG.maxRetries; attempt++) {
        try {
          context.assertActive();
          await this._throttle(context);

          const result = await context.run(() =>
            UnifiedAIClient.createChatCompletion({
              serviceName: 'Budget AI service',
              messages: [
                {
                  role: 'system',
                  content: `${systemPrompt}\n当前业务日期：${currentDateString()}。金额单位为人民币元；不得将未提供的业务进度、原因或实施结果写成事实。`,
                },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.3,
              stream: false,
              retries: 0,
              deadline: context.deadline,
              timeoutMs: context.remainingMs(),
              signal: context.signal,
            })
          );
          const { content, usage, model, provider } = result;

          this._totalUsage.prompt_tokens += usage.prompt_tokens || 0;
          this._totalUsage.completion_tokens += usage.completion_tokens || 0;
          this._totalUsage.reasoning_tokens += usage.reasoning_tokens || 0;
          this._totalUsage.total_tokens += usage.total_tokens || 0;
          this._totalUsage.call_count += 1;

          logger.info(
            `[AI] 调用成功 | Provider:${provider} | 模型:${model} | Token: 输入${usage.prompt_tokens} 输出${usage.completion_tokens} 总计${usage.total_tokens}`
          );
          return { content, usage, model };
        } catch (error) {
          context.assertActive();
          if (error.status === 429 && attempt < RATE_LIMIT_CONFIG.maxRetries) {
            const jitter = crypto.randomInt(0, 1000);
            const delayMs = Math.min(
              RATE_LIMIT_CONFIG.baseDelayMs * Math.pow(2, attempt) + jitter,
              RATE_LIMIT_CONFIG.maxDelayMs
            );
            logger.warn(
              `[AI] 触发速率限制(429)，第${attempt + 1}次重试，等待${Math.round(delayMs)}ms...`
            );
            await this._sleep(delayMs, context);
            continue;
          }

          if (
            attempt < RATE_LIMIT_CONFIG.maxRetries &&
            (error.code === 'ECONNRESET' ||
              error.code === 'ETIMEDOUT' ||
              error.code === 'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC')
          ) {
            logger.warn(`[AI] 网络异常或超时，第${attempt + 1}次重试...`);
            await this._sleep(RATE_LIMIT_CONFIG.baseDelayMs, context);
            continue;
          }

          logger.error('AI调用异常:', error.message);
          throw error;
        }
      }
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }

  /**
   * 从AI回复中提取JSON
   */
  static extractJSON(text) {
    try {
      return JSON.parse(text);
    } catch (e) {
      const jsonMatch = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[1]);
      }
      const braceMatch = text.match(/\{[\s\S]*\}/);
      if (braceMatch) {
        return JSON.parse(braceMatch[0]);
      }
      throw new Error('无法从AI回复中提取JSON', { cause: e });
    }
  }

  static _invalidAIResult(message) {
    return new BusinessError(message, null, 'INVALID_AI_RESULT', 502);
  }

  static _parseAIResult(text) {
    let result;
    try {
      result = this.extractJSON(text);
    } catch {
      throw this._invalidAIResult('AI预算分析结果格式无效，请重新分析');
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw this._invalidAIResult('AI预算分析结果格式无效，请重新分析');
    }
    return mapKeysToSnake(result);
  }

  static _assertBudgetId(budgetId) {
    if (!Number.isSafeInteger(budgetId) || budgetId <= 0) {
      throw new BusinessError('请选择有效的预算', null, 'VALIDATION_ERROR', 400);
    }
  }

  static _assertBudgetExists(budgetInfo) {
    if (!budgetInfo.length) throw new BusinessError('预算不存在', null, 'NOT_FOUND', 404);
  }

  static _requiredAIText(value, label) {
    if (typeof value !== 'string' || !value.trim()) {
      throw this._invalidAIResult(`AI返回的${label}不完整，请重新分析`);
    }
    return value.trim();
  }

  static _optionalAIText(value, label) {
    if (value === undefined) return '';
    if (typeof value !== 'string')
      throw this._invalidAIResult(`AI返回的${label}格式无效，请重新分析`);
    return value.trim();
  }

  static _aiTextList(value, label) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) throw this._invalidAIResult(`AI返回的${label}格式无效，请重新分析`);
    return value.map((item) => this._requiredAIText(item, label));
  }

  static _aiObjectList(value, label, { required = false } = {}) {
    if (value === undefined && !required) return [];
    if (
      !Array.isArray(value) ||
      (required && !value.length) ||
      value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))
    ) {
      throw this._invalidAIResult(`AI返回的${label}格式无效，请重新分析`);
    }
    return value;
  }

  static _validatedScore(value, label) {
    if (!Number.isInteger(value) || value < 0 || value > 100) {
      throw this._invalidAIResult(`AI返回的${label}必须为0到100的整数，请重新分析`);
    }
    return value;
  }

  static _validatedEnum(value, allowed, label) {
    if (!allowed.includes(value)) throw this._invalidAIResult(`AI返回的${label}无效，请重新分析`);
    return value;
  }

  static _healthLevel(score) {
    if (score >= 90) return '健康';
    if (score >= 70) return '良好';
    if (score >= 50) return '一般';
    if (score >= 30) return '需关注';
    return '风险';
  }

  static _executionData(details) {
    return details.map((detail) => {
      const rawBudget = Number(detail.budget_amount);
      const rawUsed = Number(detail.actual_used);
      if (!Number.isFinite(rawBudget) || !Number.isFinite(rawUsed) || rawBudget < 0) {
        throw new BusinessError(
          '预算执行金额存在无效数据，请先复核预算明细',
          null,
          'DATA_INTEGRITY_ERROR',
          409
        );
      }
      const budget = Precision.round2(rawBudget);
      const used = Precision.round2(rawUsed);
      return {
        detail_id: detail.id,
        code: detail.account_code,
        name: detail.account_name,
        department: detail.department_name || '全公司',
        budget,
        used,
        remaining: Precision.sub(budget, used),
        rate: budget > 0 ? this._roundRate(Precision.div(used, budget) * 100) : 0,
      };
    });
  }

  static _matchExecutionRow(item, executionData, { allowName = false } = {}) {
    const matches = executionData.filter((row) => {
      if (allowName) {
        const suppliedId = item.budget_detail_id != null;
        const suppliedCode = item.account_code != null;
        const suppliedAccount = item.account != null;
        const suppliedName = item.account_name != null;
        const suppliedDepartment = item.department != null && item.department !== '';
        if (!suppliedId && !suppliedCode && !suppliedAccount && !suppliedName) return false;
        if (suppliedId && !['number', 'string'].includes(typeof item.budget_detail_id))
          return false;
        if (suppliedId && String(row.detail_id) !== String(item.budget_detail_id).trim())
          return false;
        if (
          suppliedCode &&
          (typeof item.account_code !== 'string' || String(row.code) !== item.account_code.trim())
        )
          return false;
        if (
          suppliedName &&
          (typeof item.account_name !== 'string' || row.name !== item.account_name.trim())
        )
          return false;
        if (
          suppliedDepartment &&
          (typeof item.department !== 'string' || row.department !== item.department.trim())
        )
          return false;
        return (
          !suppliedAccount ||
          (typeof item.account === 'string' && this._isExecutionLabel(item.account, row))
        );
      }
      if (item.budget_detail_id != null)
        return String(row.detail_id) === String(item.budget_detail_id);
      const identityMatches =
        typeof item.account_code === 'string'
          ? String(row.code) === item.account_code.trim()
          : allowName && typeof item.account === 'string' && row.name === item.account.trim();
      return identityMatches && (!item.department || row.department === item.department);
    });
    if (matches.length !== 1) {
      throw this._invalidAIResult('AI分析科目或部门无法唯一对应预算明细，请重新分析');
    }
    return matches[0];
  }

  static _isExecutionLabel(value, row) {
    const normalize = (text) => String(text).trim().replace(/（/g, '(').replace(/）/g, ')');
    const label = normalize(value);
    return [
      row.name,
      row.name + '（' + row.department + '）',
      row.code + '-' + row.name + '（' + row.department + '）',
    ].some((expected) => label === normalize(expected));
  }

  static _baselineAnomaly(row) {
    let severity;
    let type;
    let diagnosis;
    if (row.used > row.budget) {
      severity = row.budget === 0 || row.rate > 120 ? '严重' : '警告';
      type = '超支';
      diagnosis = `已使用${row.used}，超过预算${row.budget}，超支${Precision.sub(row.used, row.budget)}；具体业务原因待复核。`;
    } else if (row.rate > 90) {
      severity = '警告';
      type = '偏高';
      diagnosis = `当前执行率${row.rate}%，可用余额${row.remaining}，需关注后续支出。`;
    } else if (row.budget > 5000 && row.rate < 15) {
      severity = '警告';
      type = '偏低';
      diagnosis = `当前执行率${row.rate}%，应结合预算周期复核费用计划与入账情况。`;
    } else {
      return null;
    }
    return {
      severity,
      type,
      diagnosis,
      suggestion: '复核已过账账簿、预算依据和后续业务计划，并由业务负责人处理。',
    };
  }

  static _validateAnomalies(items, executionData) {
    const seen = new Set();
    const anomalies = this._aiObjectList(items, '异常明细').map((item) => {
      const row = this._matchExecutionRow(item, executionData);
      if (seen.has(row)) throw this._invalidAIResult('AI异常明细科目或部门重复，请重新分析');
      seen.add(row);
      const severity = this._validatedEnum(item.severity, ['严重', '警告', '提示'], '异常等级');
      const type = this._validatedEnum(item.type, ['超支', '偏高', '偏低', '异常波动'], '异常类型');
      const baseline = this._baselineAnomaly(row);
      if (!baseline && type === '超支')
        throw this._invalidAIResult('AI超支结论与实际账簿不符，请重新分析');
      return {
        budget_detail_id: row.detail_id,
        account_code: row.code,
        account_name: row.name,
        department: row.department,
        budget_amount: row.budget,
        used_amount: row.used,
        execution_rate: row.rate,
        severity: baseline?.severity || severity,
        type: baseline?.type || type,
        diagnosis: this._requiredAIText(item.diagnosis, '异常诊断'),
        suggestion: this._requiredAIText(item.suggestion, '异常处理建议'),
        source: baseline ? 'ai_and_system' : 'ai',
      };
    });
    for (const row of executionData) {
      const baseline = this._baselineAnomaly(row);
      if (!seen.has(row) && baseline)
        anomalies.push({
          budget_detail_id: row.detail_id,
          account_code: row.code,
          account_name: row.name,
          department: row.department,
          budget_amount: row.budget,
          used_amount: row.used,
          execution_rate: row.rate,
          ...baseline,
          source: 'system',
        });
    }
    return anomalies;
  }

  static _budgetDistribution(executionData) {
    const tight = executionData.filter((row) => row.used > row.budget || row.rate > 90);
    const loose = executionData.filter((row) => !tight.includes(row) && row.rate < 15);
    return {
      tight: {
        count: tight.length,
        total_shortfall: Precision.sumRound2(
          ...tight.map((row) => Math.max(Precision.sub(row.used, row.budget), 0))
        ),
      },
      normal: { count: executionData.length - tight.length - loose.length },
      loose: {
        count: loose.length,
        total_surplus: Precision.sumRound2(
          ...loose.map((row) => Math.max(Math.min(row.remaining, row.budget), 0))
        ),
      },
    };
  }

  static _reportMetricDefinitions() {
    return {
      total_budget: { title: '预算总额' },
      total_used: { title: '已使用金额' },
      overall_execution_rate: { title: '整体执行率', percent: true },
      total_overspend_amount: { title: '超支金额合计' },
      overspend_item_rate: { title: '超支明细占比', percent: true },
      budget_amount: { title: '预算金额', detail: true },
      used_amount: { title: '已使用金额', detail: true },
      remaining_amount: { title: '可用预算余额', detail: true },
      execution_rate: { title: '执行率', detail: true, percent: true },
      overspend_rate: { title: '超支率', detail: true, percent: true },
      overspend_amount: { title: '超支金额', detail: true },
      budget_share: { title: '预算金额占比', detail: true, percent: true },
    };
  }

  static _reportMetricFacts(executionData) {
    const totalBudget = Precision.sumRound2(...executionData.map((item) => item.budget));
    const totalUsed = Precision.sumRound2(...executionData.map((item) => item.used));
    const overspendRows = executionData.filter((item) => item.used > item.budget);
    const totalOverspend = Precision.sumRound2(
      ...overspendRows.map((item) => Precision.sub(item.used, item.budget))
    );
    const baselines = executionData.map((item) => this._baselineAnomaly(item)).filter(Boolean);
    const riskStatus = baselines.some((item) => item.severity === '严重')
      ? '危险'
      : baselines.length
        ? '警告'
        : '正常';
    return { totalBudget, totalUsed, overspendRows, totalOverspend, riskStatus };
  }

  static _verifiedReportMetric(
    type,
    row,
    executionData,
    facts = this._reportMetricFacts(executionData)
  ) {
    const definition = this._reportMetricDefinitions()[type];
    const { totalBudget, totalUsed, overspendRows, totalOverspend } = facts;
    const percent = (numerator, denominator) =>
      denominator > 0
        ? this._roundRate(Precision.mul(Precision.div(numerator, denominator), 100))
        : null;
    let value;
    switch (type) {
      case 'total_budget':
        value = totalBudget;
        break;
      case 'total_used':
        value = totalUsed;
        break;
      case 'overall_execution_rate':
        value = percent(totalUsed, totalBudget);
        break;
      case 'total_overspend_amount':
        value = totalOverspend;
        break;
      case 'overspend_item_rate':
        value = percent(overspendRows.length, executionData.length);
        break;
      case 'budget_amount':
        value = row.budget;
        break;
      case 'used_amount':
        value = row.used;
        break;
      case 'remaining_amount':
        value = row.remaining;
        break;
      case 'execution_rate':
        value = percent(row.used, row.budget);
        break;
      case 'overspend_rate':
        value = percent(Math.max(Precision.sub(row.used, row.budget), 0), row.budget);
        break;
      case 'overspend_amount':
        value = Math.max(Precision.sub(row.used, row.budget), 0);
        break;
      case 'budget_share':
        value = percent(row.budget, totalBudget);
        break;
      default:
        throw this._invalidAIResult('AI报告指标类型无效，请重新分析');
    }
    const baseline = row ? this._baselineAnomaly(row) : null;
    const severity = baseline?.severity;
    let status = severity === '严重' ? '危险' : severity ? '警告' : '正常';
    if (
      !row &&
      ['overall_execution_rate', 'total_overspend_amount', 'overspend_item_rate'].includes(type)
    ) {
      status = facts.riskStatus;
    }
    if (value === null) status = '警告';
    return {
      label: (row ? row.name + '（' + row.department + '）' : '') + definition.title,
      value: value === null ? '不适用（零预算）' : definition.percent ? String(value) + '%' : value,
      status,
    };
  }

  static _validateReportMetric(metric, executionData, facts) {
    const label = this._requiredAIText(metric.label, '章节指标名称');
    if (
      !['number', 'string'].includes(typeof metric.value) ||
      (typeof metric.value === 'number' && !Number.isFinite(metric.value))
    ) {
      throw this._invalidAIResult('AI报告指标值格式无效，请重新分析');
    }
    this._validatedEnum(metric.status, ['正常', '警告', '危险'], '章节指标状态');
    const definitions = this._reportMetricDefinitions();
    if (metric.metric_type !== undefined) {
      const type = this._validatedEnum(
        metric.metric_type,
        Object.keys(definitions),
        '章节指标类型'
      );
      if (definitions[type].detail) {
        return this._verifiedReportMetric(
          type,
          this._matchExecutionRow(metric, executionData, { allowName: true }),
          executionData,
          facts
        );
      }
      if (
        metric.budget_detail_id != null ||
        metric.account_code != null ||
        metric.account != null ||
        metric.department != null
      ) {
        throw this._invalidAIResult('AI全局指标不应绑定单项预算明细，请重新分析');
      }
      return this._verifiedReportMetric(type, null, executionData, facts);
    }
    // Older providers omitted identities and used display labels. Only exact
    // known labels are facts; abbreviations or qualitative scores are omitted.
    const globalAliases = {
      预算总额: 'total_budget',
      已使用金额: 'total_used',
      整体执行率: 'overall_execution_rate',
      全公司综合执行率: 'overall_execution_rate',
      超支金额合计: 'total_overspend_amount',
      超支明细占比: 'overspend_item_rate',
      超支科目数量占比: 'overspend_item_rate',
    };
    if (Object.hasOwn(globalAliases, label))
      return this._verifiedReportMetric(globalAliases[label], null, executionData, facts);
    const matches = [];
    for (const [type, definition] of Object.entries(definitions)) {
      if (!definition.detail) continue;
      const suffixes = type === 'overspend_rate' ? ['超支率', '超支幅度'] : [definition.title];
      for (const row of executionData) {
        if (
          suffixes.some(
            (suffix) =>
              label.endsWith(suffix) && this._isExecutionLabel(label.slice(0, -suffix.length), row)
          )
        )
          matches.push({ type, row });
      }
    }
    return matches.length === 1
      ? this._verifiedReportMetric(matches[0].type, matches[0].row, executionData, facts)
      : null;
  }

  static _reportFactMetrics(executionData, facts = this._reportMetricFacts(executionData)) {
    const metrics = [
      'total_budget',
      'total_used',
      'overall_execution_rate',
      'total_overspend_amount',
      'overspend_item_rate',
    ].map((type) => this._verifiedReportMetric(type, null, executionData, facts));
    for (const row of executionData) {
      metrics.push(this._verifiedReportMetric('execution_rate', row, executionData, facts));
      if (row.used > row.budget)
        metrics.push(
          this._verifiedReportMetric(
            row.budget > 0 ? 'overspend_rate' : 'used_amount',
            row,
            executionData,
            facts
          )
        );
      if (this._baselineAnomaly(row)?.type === '偏低')
        metrics.push(this._verifiedReportMetric('remaining_amount', row, executionData, facts));
    }
    return metrics;
  }

  static _validateComprehensiveReport(result, executionData) {
    const healthScore = this._validatedScore(result.health_score, '健康度评分');
    const metricFacts = this._reportMetricFacts(executionData);
    const seen = new Set();
    const anomalies = this._aiObjectList(result.anomalies, '报告异常明细').map((item) => {
      const row = this._matchExecutionRow(item, executionData, { allowName: true });
      if (seen.has(row)) throw this._invalidAIResult('AI报告异常科目或部门重复，请重新分析');
      seen.add(row);
      const baseline = this._baselineAnomaly(row);
      const severity = this._validatedEnum(item.severity, ['严重', '警告', '提示'], '报告异常等级');
      return {
        account: row.name,
        account_code: row.code,
        budget_detail_id: row.detail_id,
        department: row.department,
        severity: baseline?.severity || severity,
        issue: this._requiredAIText(item.issue, '报告异常说明'),
        action: this._requiredAIText(item.action, '报告异常行动'),
        budget_amount: row.budget,
        used_amount: row.used,
        execution_rate: row.rate,
      };
    });
    for (const row of executionData) {
      const baseline = this._baselineAnomaly(row);
      if (!seen.has(row) && baseline)
        anomalies.push({
          account: row.name,
          account_code: row.code,
          budget_detail_id: row.detail_id,
          department: row.department,
          severity: baseline.severity,
          issue: baseline.diagnosis,
          action: baseline.suggestion,
          budget_amount: row.budget,
          used_amount: row.used,
          execution_rate: row.rate,
        });
    }
    let omittedMetrics = false;
    const report = {
      executive_summary: this._requiredAIText(result.executive_summary, '管理层摘要'),
      health_score: healthScore,
      health_level: this._healthLevel(healthScore),
      sections: this._aiObjectList(result.sections, '报告章节', { required: true }).map(
        (section) => ({
          title: this._requiredAIText(section.title, '报告章节标题'),
          content: this._requiredAIText(section.content, '报告章节内容'),
          key_metrics: this._aiObjectList(section.key_metrics, '章节指标')
            .map((metric) => {
              const verified = this._validateReportMetric(metric, executionData, metricFacts);
              if (!verified) omittedMetrics = true;
              return verified;
            })
            .filter(Boolean),
        })
      ),
      anomalies,
      action_plan: this._aiObjectList(result.action_plan, '报告行动计划').map((action) => ({
        priority: this._validatedEnum(action.priority, ['紧急', '重要', '一般'], '行动优先级'),
        action: this._requiredAIText(action.action, '行动计划'),
        expected_effect: this._requiredAIText(action.expected_effect, '行动预期效果'),
        timeline: this._requiredAIText(action.timeline, '行动时间节点'),
      })),
      outlook: this._requiredAIText(result.outlook, '未来展望'),
    };
    if (omittedMetrics)
      report.sections.push({
        title: '预算执行事实',
        content:
          '金额、执行率及超支率根据本次已过账账簿和实际预算明细计算。具体业务原因、措施和效果须结合实际证据核实。',
        key_metrics: this._reportFactMetrics(executionData, metricFacts),
      });
    return report;
  }

  static _validateComparisonResult(result, comparisonData) {
    const seen = new Set();
    return {
      overall_comparison: this._requiredAIText(result.overall_comparison, '年度对比分析'),
      key_changes: this._aiObjectList(result.key_changes, '年度变化明细').map((item) => {
        const code = this._requiredAIText(item.account_code, '年度变化科目');
        const row = comparisonData.find((value) => String(value.code) === code);
        if (!row || seen.has(code))
          throw this._invalidAIResult('AI年度变化科目不存在或重复，请重新分析');
        seen.add(code);
        return {
          account_code: row.code,
          account_name: row.name,
          change_type: this._validatedEnum(
            item.change_type,
            ['大幅增长', '大幅下降', '趋势逆转', '基本稳定'],
            '年度变化类型'
          ),
          description: this._requiredAIText(item.description, '年度变化说明'),
        };
      }),
      trend_insights: this._aiTextList(result.trend_insights, '年度趋势洞察'),
      recommendations: this._aiTextList(result.recommendations, '年度改进建议'),
    };
  }

  static _validatedMoney(value, label, { allowNegative = false } = {}) {
    if (
      !['number', 'string'].includes(typeof value) ||
      (typeof value === 'string' &&
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) ||
      !Number.isFinite(Number(value))
    ) {
      throw this._invalidAIResult(`AI返回的${label}不是有效金额，请重新分析`);
    }
    const amount = Precision.round2(Number(value));
    if (
      (!allowNegative && Number(value) < 0) ||
      !Number.isSafeInteger(Precision.mul(amount, 100))
    ) {
      throw this._invalidAIResult(`AI返回的${label}超出有效金额范围，请重新分析`);
    }
    return amount;
  }

  static _recommendationMoneyText(text, amounts) {
    return text.replace(
      /([+-]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(万元|亿元)/g,
      (_match, number, unit) => {
        const amount = Number(number.replaceAll(',', ''));
        const scaled = Precision.round2(Precision.mul(amount, unit === '万元' ? 10000 : 100000000));
        if (amounts.has(scaled)) return `${scaled}元`;
        // The provider may append 万元 to the original yuan value while leaving
        // the structured recommendation correct. Keep the verified value.
        if (amounts.has(Precision.round2(amount))) return `${amount}元`;
        throw this._invalidAIResult('AI预算说明中的金额无法对应历史支出或建议金额，请重新分析');
      }
    );
  }

  static _validateRecommendations(items, accountsSummary) {
    if (!Array.isArray(items) || !items.length)
      throw this._invalidAIResult('AI预算建议明细为空或格式无效，请重新分析');
    const seen = new Set();
    return items.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw this._invalidAIResult(`AI预算建议第${index + 1}项格式无效，请重新分析`);
      }
      const code = this._requiredAIText(item.account_code, `第${index + 1}项会计科目`);
      const account = accountsSummary.find((value) => String(value.code) === code);
      if (!account || seen.has(code))
        throw this._invalidAIResult('AI预算建议科目不在历史数据中或重复，请重新分析');
      seen.add(code);
      const amount = this._validatedMoney(item.recommended_budget, `第${index + 1}项建议预算`);
      if (amount <= 0) throw this._invalidAIResult('AI建议预算金额必须大于零，请重新分析');
      const spending = Object.values(account.spending);
      const average = Precision.round2(Precision.sumRound2(...spending) / spending.length);
      return {
        account_code: account.code,
        account_name: account.name,
        recommended_budget: amount,
        historical_avg: average,
        growth_rate:
          average > 0 ? this._roundRate((Precision.div(amount, average) - 1) * 100) : null,
        confidence: this._validatedEnum(item.confidence ?? '中', ['高', '中', '低'], '建议置信度'),
        reasoning: this._optionalAIText(item.reasoning, '预算建议理由'),
      };
    });
  }

  static _validateAdjustments(items = [], executionData) {
    if (!Array.isArray(items)) throw this._invalidAIResult('AI预算调配明细格式无效，请重新分析');
    const outgoing = new Map();
    const normalized = items.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw this._invalidAIResult(`AI预算调配第${index + 1}项格式无效，请重新分析`);
      }
      const amount = this._validatedMoney(item.suggested_amount, `第${index + 1}项调配金额`, {
        allowNegative: true,
      });
      const matches = executionData.filter((row) =>
        item.budget_detail_id != null
          ? String(row.detail_id) === String(item.budget_detail_id)
          : String(row.code) === String(item.account_code) &&
            (!item.department || row.department === item.department)
      );
      if (matches.length !== 1) {
        throw this._invalidAIResult('AI调配科目或部门无法唯一对应预算明细，请重新分析');
      }
      const row = matches[0];
      const direction = amount < 0 ? '调出' : '调入';
      if (item.direction && item.direction !== direction) {
        throw this._invalidAIResult('AI调配方向与金额不一致，请重新分析');
      }
      if (amount < 0) {
        const key = executionData.indexOf(row);
        const total = Precision.add(outgoing.get(key) || 0, Math.abs(amount));
        if (total > Math.max(Math.min(Precision.round2(row.remaining), row.budget), 0)) {
          throw this._invalidAIResult(`AI建议从${row.name}调出金额超过可调余额，请重新分析`);
        }
        outgoing.set(key, total);
      }
      return {
        ...item,
        budget_detail_id: row.detail_id,
        account_code: row.code,
        account_name: row.name,
        department: row.department,
        current_budget: row.budget,
        execution_rate: row.rate,
        suggested_amount: amount,
        direction,
      };
    });
    if (Precision.sumRound2(...normalized.map((item) => item.suggested_amount)) !== 0) {
      throw this._invalidAIResult('AI调配资金不平衡：调入与调出总额必须相等，请重新分析');
    }
    return normalized;
  }

  // ==================== 业务功能 ====================

  /**
   * 生成预算编制建议
   */
  static async generateBudgetRecommendation(
    targetYear,
    departmentId = null,
    authorization = {},
    requestOptions = {}
  ) {
    this._assertPriceAccess(authorization);
    if (
      !Number.isInteger(targetYear) ||
      targetYear < 1903 ||
      targetYear > 9999 ||
      (departmentId !== null && (!Number.isSafeInteger(departmentId) || departmentId <= 0))
    ) {
      throw new BusinessError('请选择有效的预算年度和部门', null, 'VALIDATION_ERROR', 400);
    }
    const context = AIAnalysisRequestContext.from(requestOptions);

    try {
      // 1. 获取历史数据
      const lookbackYears = 3;
      const startYear = targetYear - lookbackYears;

      let historicalQuery = `
                SELECT
                    ga.id as account_id, ga.account_code, ga.account_name,
                    YEAR(ge.entry_date) as year,
                    SUM(gei.debit_amount) as total_debit,
                    SUM(gei.credit_amount) as total_credit
                FROM gl_entry_items gei
                JOIN gl_entries ge ON gei.entry_id = ge.id
                JOIN gl_accounts ga ON gei.account_id = ga.id
                LEFT JOIN cost_centers cc_budget_ai ON cc_budget_ai.id = gei.cost_center_id
                WHERE YEAR(ge.entry_date) >= ? AND YEAR(ge.entry_date) < ?
                    AND ga.account_type IN ('费用', '成本', 'expense', 'cost')
                    AND ga.is_active = true
                    AND ge.is_posted = 1
                    AND COALESCE(ge.document_type, '') NOT IN ('profit_loss_transfer', 'year_end_transfer')
            `;
      const params = [startYear, targetYear];

      if (departmentId) {
        historicalQuery += ' AND cc_budget_ai.department_id = ?';
        params.push(departmentId);
      }

      historicalQuery +=
        ' GROUP BY ga.id, ga.account_code, ga.account_name, YEAR(ge.entry_date) ORDER BY ga.account_code, year';

      const [historicalData] = await this._execute(context, historicalQuery, params);

      // 按科目整理数据
      const accountMap = {};
      historicalData.forEach((row) => {
        if (!accountMap[row.account_id]) {
          accountMap[row.account_id] = {
            account_code: row.account_code,
            account_name: row.account_name,
            yearly_spending: {},
          };
        }
        // Refunds/reversals remain signed; closing transfers are excluded in SQL.
        const amount = Precision.sub(
          this._toNumber(row.total_debit),
          this._toNumber(row.total_credit)
        );
        accountMap[row.account_id].yearly_spending[row.year] = Precision.round2(amount);
      });

      const accountsSummary = Object.values(accountMap).map((a) => ({
        code: a.account_code,
        name: a.account_name,
        spending: a.yearly_spending,
      }));

      if (accountsSummary.length === 0) {
        return {
          target_year: targetYear,
          ai_model: null,
          recommendations: [],
          ai_summary:
            '没有找到历史支出数据，无法生成预算建议。请确保系统中有过去几年的会计分录记录。',
          data_source: '无可用数据',
          usage: null,
        };
      }
      const cacheKey = await this._dataCacheKey(
        `recommendation:${targetYear}:${departmentId || 'all'}`,
        historicalData,
        context
      );
      const cached = this._getCache(cacheKey);
      if (cached) return cached;

      // 2. 构建AI提示词
      const systemPrompt = `你是一位资深的企业财务预算分析师，擅长根据历史财务数据制定预算方案。
请根据提供的历史支出数据，为目标年度生成详细的预算编制建议。
输入及输出金额一律使用人民币元，金额原值不得附上万元/亿元单位。未出现的年度表示没有可用记录，不代表支出为零。增长率、成本变化和预算调整是待业务审核的建议，不得当成已知经营事实。

你必须返回标准JSON格式（不要包含markdown代码块标记），结构如下：
{
  "total_recommended_budget": 数字,
  "overall_analysis": "对整体预算形势的分析（100-200字）",
  "recommendations": [
    {
      "account_code": "科目代码",
      "account_name": "科目名称",
      "recommended_budget": 数字,
      "historical_avg": 数字（历史年平均支出）,
      "growth_rate": 数字（百分比，如5.2）,
      "confidence": "高/中/低",
      "reasoning": "具体分析理由（50-100字）"
    }
  ],
  "risk_warnings": ["风险提示1", "风险提示2"],
  "optimization_tips": ["优化建议1", "优化建议2"],
  "trend_analysis": "整体趋势分析（80-120字，描述支出趋势走向）"
}`;

      const userPrompt = `请为${targetYear}年编制预算建议。

历史支出数据（${startYear}-${targetYear - 1}年）：
${JSON.stringify(accountsSummary, null, 2)}

${departmentId ? `仅针对部门ID: ${departmentId}` : '全公司范围'}

请综合考虑：
1. 各科目的年度增长趋势
2. 异常波动的合理调整
3. 行业通用的预算编制经验
4. 风险预留和优化空间`;

      // 3. 调用AI
      logger.info(`[AI预算建议] 开始为${targetYear}年生成建议，${accountsSummary.length}个科目...`);
      const {
        content: aiResponse,
        usage,
        model,
      } = await this.callAI(systemPrompt, userPrompt, context);
      const result = this._parseAIResult(aiResponse);
      const recommendations = this._validateRecommendations(
        result.recommendations,
        accountsSummary
      );
      const totalRecommended = this._validatedMoney(
        Precision.sumRound2(...recommendations.map((r) => r.recommended_budget)),
        '建议预算总额'
      );
      const knownAmounts = new Set([
        totalRecommended,
        ...recommendations.flatMap((row) => [row.recommended_budget, row.historical_avg]),
        ...accountsSummary.flatMap((account) => Object.values(account.spending)),
      ]);
      const moneyText = (text) => this._recommendationMoneyText(text, knownAmounts);
      for (const recommendation of recommendations)
        recommendation.reasoning = moneyText(recommendation.reasoning);
      const availableYears = new Set(historicalData.map((row) => Number(row.year)));

      const response = {
        target_year: targetYear,
        department_id: departmentId,
        analysis_period: `${startYear}-${targetYear - 1}`,
        ai_model: model,
        total_recommended_budget: totalRecommended,
        amount_unit: '元',
        overall_analysis: moneyText(this._requiredAIText(result.overall_analysis, '预算整体分析')),
        trend_analysis: moneyText(this._optionalAIText(result.trend_analysis, '支出趋势分析')),
        recommendations,
        risk_warnings: this._aiTextList(result.risk_warnings, '风险提示').map(moneyText),
        optimization_tips: this._aiTextList(result.optimization_tips, '优化建议').map(moneyText),
        summary: {
          total_accounts: recommendations.length,
          high_confidence: recommendations.filter((r) => r.confidence === '高').length,
          medium_confidence: recommendations.filter((r) => r.confidence === '中').length,
          low_confidence: recommendations.filter((r) => r.confidence === '低').length,
        },
        data_source: `${accountsSummary.length}个科目，${startYear}-${targetYear - 1}查询窗口，实际覆盖${availableYears.size}个年度`,
        usage,
      };

      await this._setAnalysisCache(
        cacheKey,
        response,
        `recommendation:${targetYear}:${departmentId || 'all'}`,
        historicalData,
        context
      );
      return response;
    } catch (error) {
      logger.error('AI预算建议生成失败:', error);
      throw error;
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }

  /**
   * 预算异常检测
   */
  static async detectAnomalies(budgetId, authorization = {}, requestOptions = {}) {
    this._assertPriceAccess(authorization);
    this._assertBudgetId(budgetId);
    const context = AIAnalysisRequestContext.from(requestOptions);

    try {
      // 1. 获取预算执行数据
      const [details] = await this._execute(
        context,
        `
                SELECT
                    bd.*, ga.account_code, ga.account_name,
                    d.name as department_name,
                    ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} as actual_used,
                    CASE WHEN bd.budget_amount > 0
                        THEN ROUND((${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} / bd.budget_amount) * 100, 2)
                        ELSE 0 END as execution_rate
                FROM budget_details bd
                JOIN budgets b ON b.id = bd.budget_id
                LEFT JOIN gl_accounts ga ON bd.account_id = ga.id
                LEFT JOIN departments d ON bd.department_id = d.id
                WHERE bd.budget_id = ?
                ORDER BY execution_rate DESC
            `,
        [budgetId]
      );

      const [budgetInfo] = await this._execute(
        context,
        'SELECT budget_name, budget_year, total_amount, department_id, start_date, end_date, status, approval_status, updated_at FROM budgets WHERE id = ?',
        [budgetId]
      );
      this._assertBudgetExists(budgetInfo);

      if (details.length === 0) {
        return {
          budget_id: budgetId,
          ai_model: null,
          anomalies: [],
          ai_summary: '该预算没有明细数据，无法进行异常检测。',
          summary: { total: 0, critical: 0, warning: 0, info: 0 },
          usage: null,
        };
      }
      const cacheKey = await this._dataCacheKey(
        `anomalies:${budgetId}`,
        [budgetInfo, details],
        context
      );
      const cached = this._getCache(cacheKey);
      if (cached) return cached;

      // 2. 整理数据
      const executionData = this._executionData(details);

      // 3. 构建AI提示词
      const systemPrompt = `你是一位资深的企业财务风控分析师，擅长从预算执行数据中发现异常和风险。
请分析以下预算执行数据，找出所有异常项目并给出专业的诊断和建议。

你必须返回标准JSON格式（不要包含markdown代码块标记），结构如下：
{
  "overall_assessment": "整体评价（100-150字，包含关键数据指标）",
  "risk_score": 0-100的整数（整体风险评分，越高越危险），
  "anomalies": [
    {
      "budget_detail_id": 预算明细的detail_id,
      "account_code": "科目代码",
      "account_name": "科目名称",
      "department": "部门",
      "budget_amount": 数字,
      "used_amount": 数字,
      "execution_rate": 数字,
      "severity": "严重/警告/提示",
      "type": "超支/偏高/偏低/异常波动",
      "diagnosis": "异常原因诊断（30-60字）",
      "suggestion": "改进建议（30-60字）"
    }
  ],
  "management_advice": ["管理层建议1", "管理层建议2"],
  "normal_items_summary": "正常项目的概括说明（30-50字）"
}

异常判定标准：
- 严重：执行率>120% 或 大额科目执行率>100%
- 警告：执行率>90% 或 执行率<15%且预算金额>5000
- 提示：明显偏离平均水平的项目`;

      const budgetName = budgetInfo[0]?.budget_name || '未知预算';
      const userPrompt = `预算名称: ${budgetName}
预算总额: ¥${budgetInfo[0]?.total_amount || 0}

预算执行明细（共${executionData.length}项）：
${JSON.stringify(executionData, null, 2)}

请仔细分析每个科目的执行情况，重点关注：
1. 执行率异常偏高或偏低的项目
2. 大额预算的执行风险
3. 同部门不同科目之间的不协调
4. 可能导致年度超支的隐患`;

      // 4. 调用AI
      logger.info(`[AI异常检测] 开始检测预算#${budgetId}，${executionData.length}个明细项...`);
      const {
        content: aiResponse,
        usage,
        model,
      } = await this.callAI(systemPrompt, userPrompt, context);
      const result = this._parseAIResult(aiResponse);
      const anomalies = this._validateAnomalies(result.anomalies, executionData);

      const rates = executionData.map((d) => d.rate);
      const mean = rates.length > 0 ? rates.reduce((a, b) => a + b, 0) / rates.length : 0;

      const response = {
        budget_id: budgetId,
        budget_name: budgetName,
        ai_model: model,
        risk_score: this._validatedScore(result.risk_score, '风险评分'),
        statistics: {
          mean_execution_rate: Math.round(mean * 100) / 100,
          total_items: details.length,
          max_rate: Math.max(...rates),
          min_rate: Math.min(...rates),
        },
        overall_assessment: this._requiredAIText(result.overall_assessment, '整体风险评价'),
        normal_items_summary: this._optionalAIText(result.normal_items_summary, '正常项目说明'),
        anomalies,
        management_advice: this._aiTextList(result.management_advice, '管理层建议'),
        // 散点图数据：每个明细的 { 预算金额, 执行率, 科目名 }
        scatter_data: executionData.map((d) => ({
          name: d.name,
          budget: d.budget,
          rate: d.rate,
          department: d.department,
        })),
        summary: {
          total: anomalies.length,
          critical: anomalies.filter((a) => a.severity === '严重').length,
          warning: anomalies.filter((a) => a.severity === '警告').length,
          info: anomalies.filter((a) => a.severity === '提示').length,
        },
        usage,
      };

      await this._setAnalysisCache(
        cacheKey,
        response,
        `anomalies:${budgetId}`,
        [budgetInfo, details],
        context
      );
      return response;
    } catch (error) {
      logger.error('AI异常检测失败:', error);
      throw error;
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }

  /**
   * 预算优化建议
   */
  static async optimizeBudgetAllocation(budgetId, authorization = {}, requestOptions = {}) {
    this._assertPriceAccess(authorization);
    this._assertBudgetId(budgetId);
    const context = AIAnalysisRequestContext.from(requestOptions);

    try {
      // 1. 获取数据
      const [details] = await this._execute(
        context,
        `
                SELECT
                    bd.*, ga.account_code, ga.account_name,
                    d.name as department_name,
                    ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} as actual_used,
                    CASE WHEN bd.budget_amount > 0
                        THEN ROUND((${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} / bd.budget_amount) * 100, 2)
                        ELSE 0 END as execution_rate
                FROM budget_details bd
                JOIN budgets b ON b.id = bd.budget_id
                LEFT JOIN gl_accounts ga ON bd.account_id = ga.id
                LEFT JOIN departments d ON bd.department_id = d.id
                WHERE bd.budget_id = ?
            `,
        [budgetId]
      );

      const [budgetInfo] = await this._execute(
        context,
        'SELECT budget_name, budget_year, total_amount, department_id, start_date, end_date, status, approval_status, updated_at FROM budgets WHERE id = ?',
        [budgetId]
      );
      this._assertBudgetExists(budgetInfo);

      if (details.length === 0) {
        return {
          budget_id: budgetId,
          ai_model: null,
          health_score: 0,
          health_level: '无数据',
          ai_analysis: '该预算没有明细数据，无法进行优化分析。',
          adjustments: [],
          usage: null,
        };
      }
      const cacheKey = await this._dataCacheKey(
        `optimization:${budgetId}`,
        [budgetInfo, details],
        context
      );
      const cached = this._getCache(cacheKey);
      if (cached) return cached;

      // 2. 整理数据
      const executionData = this._executionData(details);

      const totalBudget = Precision.sumRound2(...executionData.map((d) => d.budget));
      const totalUsed = Precision.sumRound2(...executionData.map((d) => d.used));

      // 3. 构建AI提示词
      const systemPrompt = `你是一位资深的企业财务优化顾问，擅长预算资金调配和效率优化。
请分析预算执行数据，给出预算健康度评分和资金优化调配方案。

你必须返回标准JSON格式（不要包含markdown代码块标记），结构如下：
{
  "health_score": 0-100的整数,
  "health_level": "健康/良好/一般/需关注/风险",
  "overall_analysis": "整体诊断（150-250字，包含关键问题和亮点）",
  "distribution": {
    "tight": { "count": 数字, "total_shortfall": 数字 },
    "normal": { "count": 数字 },
    "loose": { "count": 数字, "total_surplus": 数字 }
  },
  "adjustments": [
    {
      "direction": "调入/调出",
      "budget_detail_id": 预算明细的detail_id,
      "account_code": "科目代码",
      "account_name": "科目名称",
      "department": "部门",
      "current_budget": 数字,
      "execution_rate": 数字,
      "suggested_amount": 数字（调入为正，调出为负）,
      "reason": "调配理由（30-50字）",
      "priority": "高/中/低"
    }
  ],
  "strategic_suggestions": [
    {
      "title": "建议标题",
      "content": "具体建议内容（50-100字）",
      "impact": "高/中/低"
    }
  ]
}

健康度评分标准：
- 90-100: 预算执行良好，无明显风险
- 70-89: 总体正常，个别科目需关注
- 50-69: 存在问题，需要调整
- 30-49: 问题较多，需要干预
- 0-29: 严重偏离，需全面检视`;

      const budgetName = budgetInfo[0]?.budget_name || '未知预算';
      const userPrompt = `预算名称: ${budgetName}
预算年度: ${budgetInfo[0]?.budget_year || ''}
预算周期: ${budgetInfo[0]?.start_date || ''} 至 ${budgetInfo[0]?.end_date || ''}
预算总额: ¥${totalBudget.toFixed(2)}
已使用: ¥${totalUsed.toFixed(2)}（总体执行率: ${totalBudget > 0 ? ((totalUsed / totalBudget) * 100).toFixed(1) : 0}%）

预算执行明细（共${executionData.length}项）：
${JSON.stringify(executionData, null, 2)}

请给出：
1. 预算整体健康度评分和诊断
2. 具体的资金调配方案（从宽裕科目调出到紧张科目）
3. 管理层面的战略建议`;

      // 4. 调用AI
      logger.info(`[AI优化建议] 开始分析预算#${budgetId}...`);
      const {
        content: aiResponse,
        usage,
        model,
      } = await this.callAI(systemPrompt, userPrompt, context);
      const result = this._parseAIResult(aiResponse);
      const adjustments = this._validateAdjustments(result.adjustments, executionData);
      const healthScore = this._validatedScore(result.health_score, '健康度评分');

      const response = {
        budget_id: budgetId,
        budget_name: budgetName,
        ai_model: model,
        health_score: healthScore,
        health_level: this._healthLevel(healthScore),
        overall_analysis: this._requiredAIText(result.overall_analysis, '预算整体诊断'),
        distribution: this._budgetDistribution(executionData),
        transferable_amount: adjustments
          .filter((a) => a.suggested_amount < 0)
          .reduce((s, a) => Precision.add(s, Math.abs(a.suggested_amount)), 0),
        shortfall_amount: adjustments
          .filter((a) => a.suggested_amount > 0)
          .reduce((s, a) => Precision.add(s, a.suggested_amount), 0),
        adjustments,
        strategic_suggestions: this._aiObjectList(result.strategic_suggestions, '战略建议').map(
          (item) => ({
            title: this._requiredAIText(item.title, '战略建议标题'),
            content: this._requiredAIText(item.content, '战略建议内容'),
            impact: this._validatedEnum(item.impact, ['高', '中', '低'], '战略建议影响'),
          })
        ),
        // 桑基图数据
        sankey_data: this._buildSankeyData(adjustments),
        summary: {
          total_budget: totalBudget,
          total_used: totalUsed,
          overall_rate: totalBudget > 0 ? Math.round((totalUsed / totalBudget) * 10000) / 100 : 0,
        },
        usage,
      };

      await this._setAnalysisCache(
        cacheKey,
        response,
        `optimization:${budgetId}`,
        [budgetInfo, details],
        context
      );
      return response;
    } catch (error) {
      logger.error('AI预算优化分析失败:', error);
      throw error;
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }

  /**
   * 构建桑基图数据
   */
  static _buildSankeyData(adjustments) {
    if (!adjustments || adjustments.length === 0) return null;
    const validated = adjustments.map((item, index) => ({
      ...item,
      suggested_amount: this._validatedMoney(item.suggested_amount, `第${index + 1}项调配金额`, {
        allowNegative: true,
      }),
    }));
    if (Precision.sumRound2(...validated.map((item) => item.suggested_amount)) !== 0) {
      throw this._invalidAIResult('AI调配资金不平衡，无法生成资金流图');
    }
    const sources = validated.filter((item) => item.suggested_amount < 0);
    const targets = validated.filter((item) => item.suggested_amount > 0);
    if (!sources.length || !targets.length) return null;

    const label = (item, direction) =>
      `${item.account_name}${item.department ? ` · ${item.department}` : ''}(${direction})`;
    const nodes = [
      ...new Set([
        ...sources.map((item) => label(item, '调出')),
        ...targets.map((item) => label(item, '调入')),
      ]),
    ].map((name) => ({ name }));
    const links = [];
    // Allocate whole cents; each source and target keeps its exact validated total.
    const targetCents = targets.map((item) => Precision.mul(item.suggested_amount, 100));
    let targetIndex = 0;
    for (const source of sources) {
      let available = Precision.mul(Math.abs(source.suggested_amount), 100);
      while (available > 0 && targetIndex < targets.length) {
        const cents = Math.min(available, targetCents[targetIndex]);
        if (cents > 0) {
          links.push({
            source: label(source, '调出'),
            target: label(targets[targetIndex], '调入'),
            value: cents / 100,
          });
          available -= cents;
          targetCents[targetIndex] -= cents;
        }
        if (targetCents[targetIndex] === 0) targetIndex++;
      }
    }
    return { nodes, links };
  }

  static _toNumber(value) {
    const number = parseFloat(value);
    return Number.isFinite(number) ? number : 0;
  }

  static _roundMoney(value) {
    return Math.round(this._toNumber(value) * 100) / 100;
  }

  static _roundRate(value) {
    return Math.round(this._toNumber(value) * 100) / 100;
  }

  static _percentChange(previous, current) {
    const oldValue = this._toNumber(previous);
    const newValue = this._toNumber(current);
    if (oldValue === 0 && newValue === 0) return 0;
    if (oldValue === 0) return 100;
    return this._roundRate(((newValue - oldValue) / Math.abs(oldValue)) * 100);
  }

  static _buildYearComparisonSummary(comparisonData) {
    const summary = comparisonData.reduce(
      (acc, row) => {
        acc.year1_total_budget += this._toNumber(row.y1_budget);
        acc.year1_total_used += this._toNumber(row.y1_used);
        acc.year2_total_budget += this._toNumber(row.y2_budget);
        acc.year2_total_used += this._toNumber(row.y2_used);
        return acc;
      },
      {
        year1_total_budget: 0,
        year1_total_used: 0,
        year2_total_budget: 0,
        year2_total_used: 0,
        total_accounts: comparisonData.length,
      }
    );

    summary.year1_total_budget = this._roundMoney(summary.year1_total_budget);
    summary.year1_total_used = this._roundMoney(summary.year1_total_used);
    summary.year2_total_budget = this._roundMoney(summary.year2_total_budget);
    summary.year2_total_used = this._roundMoney(summary.year2_total_used);
    summary.budget_change_rate = this._percentChange(
      summary.year1_total_budget,
      summary.year2_total_budget
    );
    summary.used_change_rate = this._percentChange(
      summary.year1_total_used,
      summary.year2_total_used
    );
    summary.year1_execution_rate =
      summary.year1_total_budget > 0
        ? this._roundRate((summary.year1_total_used / summary.year1_total_budget) * 100)
        : 0;
    summary.year2_execution_rate =
      summary.year2_total_budget > 0
        ? this._roundRate((summary.year2_total_used / summary.year2_total_budget) * 100)
        : 0;

    return summary;
  }

  static _buildYearComparisonFallback(year1, year2, comparisonData, reason, usage = null) {
    const summary = this._buildYearComparisonSummary(comparisonData);
    const changedRows = comparisonData
      .map((row) => {
        const budgetDelta = this._roundMoney(
          this._toNumber(row.y2_budget) - this._toNumber(row.y1_budget)
        );
        const usedDelta = this._roundMoney(
          this._toNumber(row.y2_used) - this._toNumber(row.y1_used)
        );
        const rateDelta = this._roundRate(
          this._toNumber(row.y2_rate) - this._toNumber(row.y1_rate)
        );
        return {
          account_code: row.code,
          account_name: row.name,
          budgetDelta,
          usedDelta,
          rateDelta,
        };
      })
      .sort(
        (a, b) =>
          Math.abs(b.budgetDelta) +
          Math.abs(b.usedDelta) -
          Math.abs(a.budgetDelta) -
          Math.abs(a.usedDelta)
      )
      .slice(0, 8);

    const keyChanges = changedRows.map((row) => {
      let changeType = '基本稳定';
      const dominantDelta =
        Math.abs(row.budgetDelta) >= Math.abs(row.usedDelta) ? row.budgetDelta : row.usedDelta;
      if (dominantDelta > 0) changeType = '增长';
      if (dominantDelta < 0) changeType = '下降';
      if (Math.abs(row.rateDelta) >= 20) changeType = '执行率波动';

      return {
        account_code: row.account_code,
        account_name: row.account_name,
        change_type: changeType,
        description: `预算变动 ${row.budgetDelta}，实际执行变动 ${row.usedDelta}，执行率变动 ${row.rateDelta} 个百分点。`,
      };
    });

    const budgetDirection = summary.budget_change_rate >= 0 ? '增长' : '下降';
    const usedDirection = summary.used_change_rate >= 0 ? '增长' : '下降';

    return {
      year1,
      year2,
      ai_model: null,
      overall_comparison: `AI分析暂不可用，已根据系统预算数据生成本地年度对比。预算总额${budgetDirection}${Math.abs(summary.budget_change_rate)}%，实际执行${usedDirection}${Math.abs(summary.used_change_rate)}%。`,
      key_changes: keyChanges,
      trend_insights: [
        `年度预算执行率从 ${summary.year1_execution_rate}% 变为 ${summary.year2_execution_rate}%。`,
        `本地分析覆盖 ${summary.total_accounts} 个预算科目，优先展示金额或执行率变化较大的项目。`,
      ],
      recommendations: [
        '对金额变化较大的科目复核预算编制依据和实际业务驱动因素。',
        '对执行率明显偏离的科目补充原因说明，并在下一轮预算编制中调整口径。',
      ],
      comparison_data: comparisonData,
      summary,
      usage,
      fallback: true,
      fallback_reason: reason || 'AI响应无法解析为标准JSON',
    };
  }

  /**
   * 年度对比分析
   */
  static _selectComparisonBudgetIds(rows) {
    const versions = new Map();
    const eligibleStatuses = new Set(['approved', 'executing', 'completed', 'closed']);
    const dateKey = (value) =>
      value instanceof Date
        ? `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
        : String(value || '').slice(0, 10);
    for (const row of rows) {
      if (
        !['年度预算', 'annual'].includes(row.budget_type) ||
        !eligibleStatuses.has(normalizeStatus('budget', row.budget_status)) ||
        !['已通过', 'approved'].includes(row.approval_status)
      )
        continue;
      const id = Number(row.budget_id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      // The schema has no revision pointer. A named budget in the same year,
      // department and period is one family; different named budgets are additive.
      const family = JSON.stringify([
        row.budget_year,
        String(row.budget_name).trim().toLowerCase(),
        row.budget_department_id ?? null,
        dateKey(row.start_date),
        dateKey(row.end_date),
      ]);
      const approvedAt =
        row.approved_at instanceof Date
          ? row.approved_at.getTime()
          : Date.parse(String(row.approved_at || '')) || 0;
      const previous = versions.get(family);
      if (
        !previous ||
        approvedAt > previous.approvedAt ||
        (approvedAt === previous.approvedAt && id > previous.id)
      ) {
        versions.set(family, { id, approvedAt });
      }
    }
    return [...versions.values()].map((version) => version.id).sort((a, b) => a - b);
  }

  static _aggregateYearComparison(rows, actualAmounts, year1, year2) {
    const accounts = new Map();
    for (const row of rows) {
      const key = String(row.account_id);
      const account = accounts.get(key) || {
        code: row.account_code || key,
        name: row.account_name || '未命名科目',
        y1_budget: 0,
        y1_used: 0,
        y1_rate: 0,
        y2_budget: 0,
        y2_used: 0,
        y2_rate: 0,
      };
      const year = Number(row.budget_year);
      if (year !== year1 && year !== year2) continue;
      const field = year === year1 ? 'y1_budget' : 'y2_budget';
      account[field] = Precision.add(account[field], this._toNumber(row.budget_amount));
      accounts.set(key, account);
    }
    for (const row of actualAmounts) {
      const account = accounts.get(String(row.account_id));
      const year = Number(row.budget_year);
      if (!account || (year !== year1 && year !== year2)) continue;
      const field = year === year1 ? 'y1_used' : 'y2_used';
      account[field] = Precision.add(account[field], this._toNumber(row.actual_used));
    }
    for (const account of accounts.values()) {
      for (const prefix of ['y1', 'y2']) {
        account[`${prefix}_budget`] = Precision.round2(account[`${prefix}_budget`]);
        account[`${prefix}_used`] = Precision.round2(account[`${prefix}_used`]);
        account[`${prefix}_rate`] =
          account[`${prefix}_budget`] > 0
            ? Precision.round(
                Precision.mul(
                  Precision.div(account[`${prefix}_used`], account[`${prefix}_budget`]),
                  100
                ),
                2
              )
            : 0;
      }
    }
    return [...accounts.values()].sort((a, b) => String(a.code).localeCompare(String(b.code)));
  }

  static async compareYearlyBudgets(year1, year2, authorization = {}, requestOptions = {}) {
    this._assertPriceAccess(authorization);
    if (
      ![year1, year2].every((year) => Number.isInteger(year) && year >= 1900 && year <= 9999) ||
      year1 === year2
    ) {
      throw new BusinessError('请选择两个不同的有效年度', null, 'VALIDATION_ERROR', 400);
    }
    const context = AIAnalysisRequestContext.from(requestOptions);
    try {
      // Annual budgets only: drafts, rejected approvals, monthly/project budgets
      // cannot be combined with the approved annual baseline.
      const [data] = await this._execute(
        context,
        `
                SELECT
                    b.id as budget_id, b.budget_year, b.budget_name, b.budget_type,
                    b.department_id as budget_department_id, b.start_date, b.end_date,
                    b.status as budget_status, b.approval_status, b.approved_at,
                    bd.account_id,
                    ga.account_code, ga.account_name,
                    bd.budget_amount
                FROM budget_details bd
                JOIN budgets b ON bd.budget_id = b.id
                LEFT JOIN gl_accounts ga ON bd.account_id = ga.id
                WHERE b.budget_year IN (?, ?)
                  AND b.budget_type IN ('年度预算', 'annual')
                  AND b.status IN ('已审批', '执行中', '已完成', '已关闭', 'approved', 'executing', 'completed', 'closed')
                  AND b.approval_status IN ('已通过', 'approved')
                ORDER BY ga.account_code, b.budget_year
            `,
        [year1, year2]
      );

      const budgetIds = this._selectComparisonBudgetIds(data);
      const selectedIds = new Set(budgetIds);
      const selectedRows = data.filter((row) => selectedIds.has(Number(row.budget_id)));
      const comparisonScope = {
        budget_type: '年度预算',
        effective_budget_count: budgetIds.length,
        replaced_budget_count: new Set(data.map((row) => row.budget_id)).size - budgetIds.length,
        description:
          '仅比较已通过审批的年度预算；同名、同部门、同周期的预算使用最近审批记录，其余独立预算和部门累计汇总。实际支出按已过账账簿计一次，执行率按累计已用金额除以累计预算计算。',
      };
      if (selectedRows.length === 0) {
        return {
          year1,
          year2,
          ai_model: null,
          comparison_data: [],
          comparison_scope: comparisonScope,
          summary: this._buildYearComparisonSummary([]),
          overall_comparison: '没有找到这两个年度可比较的已审批年度预算。',
          usage: null,
        };
      }

      // EXISTS prevents a ledger row from being counted again when several
      // effective budgets share an account, department or overlapping dates.
      const departmentExpr = budgetDepartmentExpression('b_usage', 'bd_usage');
      const [actualAmounts] = await this._execute(
        context,
        `
        SELECT YEAR(ge.entry_date) as budget_year, gei.account_id,
               SUM(COALESCE(gei.debit_amount, 0) - COALESCE(gei.credit_amount, 0)) as actual_used
        FROM gl_entry_items gei
        JOIN gl_entries ge ON ge.id = gei.entry_id
        LEFT JOIN cost_centers cc_budget_compare ON cc_budget_compare.id = gei.cost_center_id
        WHERE ge.entry_date >= ? AND ge.entry_date <= ?
          AND ge.is_posted = 1
          AND COALESCE(ge.document_type, '') NOT IN ('profit_loss_transfer', 'year_end_transfer')
          AND EXISTS (
            SELECT 1 FROM budget_details bd_usage
            JOIN budgets b_usage ON b_usage.id = bd_usage.budget_id
            WHERE b_usage.id IN (${budgetIds.map(() => '?').join(',')})
              AND bd_usage.account_id = gei.account_id
              AND YEAR(ge.entry_date) = b_usage.budget_year
              AND ge.entry_date BETWEEN b_usage.start_date AND b_usage.end_date
              AND (${departmentExpr} IS NULL OR cc_budget_compare.department_id = ${departmentExpr})
          )
        GROUP BY YEAR(ge.entry_date), gei.account_id
      `,
        [`${Math.min(year1, year2)}-01-01`, `${Math.max(year1, year2)}-12-31`, ...budgetIds]
      );
      const comparisonData = this._aggregateYearComparison(
        selectedRows,
        actualAmounts,
        year1,
        year2
      );
      // A new approval or ledger posting changes this fingerprint immediately.
      const cacheKey = await this._dataCacheKey(
        `comparison:${year1}:${year2}`,
        [budgetIds, comparisonData],
        context
      );
      const cached = this._getCache(cacheKey);
      if (cached) return cached;

      const systemPrompt = `你是一位资深的企业财务分析师，擅长预算年度对比分析。
分析两个年度的预算和实际执行数据，找出关键变化和趋势。

你必须返回标准JSON格式（不要包含markdown代码块标记），结构如下：
{
  "overall_comparison": "总体对比分析（150-200字，包含关键指标变化）",
  "key_changes": [
    {
      "account_code": "科目代码",
      "account_name": "科目名称",
      "change_type": "大幅增长/大幅下降/趋势逆转/基本稳定",
      "description": "变化描述（40-60字）"
    }
  ],
  "trend_insights": ["趋势洞察1", "趋势洞察2"],
  "recommendations": ["改进建议1", "改进建议2"]
}`;

      const userPrompt = `请对比${year1}年和${year2}年的预算执行情况：

口径：${comparisonScope.description}

${JSON.stringify(comparisonData, null, 2)}

字段说明：y1_=第一年, y2_=第二年, budget=预算, used=实际使用, rate=执行率

请分析：
1. 两年间的显著变化
2. 预算编制是否越来越准确
3. 哪些科目需要特别关注
4. 整体趋势研判`;

      logger.info(`[AI年度对比] 开始对比${year1}年和${year2}年...`);
      let result;
      let usage = null;
      let model = null;
      try {
        const aiResult = await this.callAI(systemPrompt, userPrompt, context);
        usage = aiResult.usage;
        model = aiResult.model;
        result = this._validateComparisonResult(
          this._parseAIResult(aiResult.content),
          comparisonData
        );
      } catch (aiError) {
        // Cancellation and expiry stop the request; they are not cached analyses.
        context.assertActive();
        if (aiError.name === 'AbortError' || aiError.code === 'AI_DEADLINE_EXCEEDED') throw aiError;
        logger.warn('AI年度对比分析降级为本地数据分析:', aiError.message);
        const response = {
          ...this._buildYearComparisonFallback(
            year1,
            year2,
            comparisonData,
            aiError.message,
            usage
          ),
          comparison_scope: comparisonScope,
        };
        await this._setAnalysisCache(
          cacheKey,
          response,
          `comparison:${year1}:${year2}`,
          [budgetIds, comparisonData],
          context
        );
        return response;
      }

      const summary = this._buildYearComparisonSummary(comparisonData);

      const response = {
        year1,
        year2,
        ai_model: model,
        overall_comparison: result.overall_comparison || '',
        key_changes: result.key_changes || [],
        trend_insights: result.trend_insights || [],
        recommendations: result.recommendations || [],
        comparison_data: comparisonData, // 图表用原始数据
        comparison_scope: comparisonScope,
        summary,
        usage,
      };

      await this._setAnalysisCache(
        cacheKey,
        response,
        `comparison:${year1}:${year2}`,
        [budgetIds, comparisonData],
        context
      );
      return response;
    } catch (error) {
      logger.error('AI年度对比分析失败:', error);
      throw error;
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }

  /**
   * 综合报告生成 - 一键生成完整的AI分析报告
   */
  static async generateComprehensiveReport(budgetId, authorization = {}, requestOptions = {}) {
    this._assertPriceAccess(authorization);
    this._assertBudgetId(budgetId);
    const context = AIAnalysisRequestContext.from(requestOptions);

    try {
      // 获取预算完整数据
      const [budgetInfo] = await this._execute(
        context,
        'SELECT id, budget_no, budget_name, budget_year, budget_type, department_id, start_date, end_date, total_amount, used_amount, remaining_amount, status, approval_status, description, created_by, approved_by, approved_at, created_at, updated_at FROM budgets WHERE id = ?',
        [budgetId]
      );
      this._assertBudgetExists(budgetInfo);

      const [details] = await this._execute(
        context,
        `
                SELECT
                    bd.*, ga.account_code, ga.account_name,
                    d.name as department_name,
                    ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} as actual_used,
                    CASE WHEN bd.budget_amount > 0
                        THEN ROUND((${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} / bd.budget_amount) * 100, 2)
                        ELSE 0 END as execution_rate
                FROM budget_details bd
                JOIN budgets b ON b.id = bd.budget_id
                LEFT JOIN gl_accounts ga ON bd.account_id = ga.id
                LEFT JOIN departments d ON bd.department_id = d.id
                WHERE bd.budget_id = ?
                ORDER BY execution_rate DESC
            `,
        [budgetId]
      );

      if (details.length === 0) {
        return {
          budget_id: budgetId,
          ai_model: null,
          report: { summary: '该预算没有明细数据，无法生成综合报告。' },
          usage: null,
        };
      }
      const cacheKey = await this._dataCacheKey(
        `comprehensive:${budgetId}`,
        [budgetInfo, details],
        context
      );
      const cached = this._getCache(cacheKey);
      if (cached) return cached;

      const executionData = this._executionData(details);

      const totalBudget = Precision.sumRound2(...executionData.map((d) => d.budget));
      const totalUsed = Precision.sumRound2(...executionData.map((d) => d.used));

      const systemPrompt = `你是一位资深的企业CFO顾问，需要为管理层撰写一份专业的预算分析综合报告。
报告需要全面、数据驱动、可操作。

以下是已过账账簿和预算事实。原因分析必须标为待核实假设，措施必须称为建议，实际实施与效果须经业务负责人核实和审核。
不得宣称已调账、已部署控制、已完成调整；不得仅凭余额断言现金闲置、计划延期、内控缺位或预算虚高。
不得编造业务量、时间进度、可削减额度、回报或未来结果。预算周期本身不能证明当前计划进度。
执行率=已使用金额/预算金额×100%；超支率=max(已使用金额-预算金额,0)/预算金额×100%。
例如预算300、已使用360，执行率120%，超支率20%，两者必须区分。
预算为0时不得除零；显示无预算支出金额，比例不适用。超支明细占比=超支明细数/总明细数×100%，同科目不同部门是不同明细。
身份字段必须完整、准确地来自同一条输入明细，不得拼接简称或虚构科目。相同科目在不同部门必须用detail_id或完整code+department区分。
key_metrics仅允许下列metric_type：
- 全局：total_budget、total_used、overall_execution_rate、total_overspend_amount、overspend_item_rate；三个身份字段必须为JSON null。
- 单项：budget_amount、used_amount、remaining_amount、execution_rate、overspend_rate、overspend_amount、budget_share；必须带真实budget_detail_id、account_code、department。
指标的value与label将由系统根据事实核验；不要生成“健康度”“预算偏差度”“沉淀现金”等账簿无法证明的评分或指标。

你必须返回标准JSON格式（不要包含markdown代码块标记），结构如下：
{
  "executive_summary": "管理层摘要（100-150字，包含关键指标和核心结论）",
  "health_score": 0-100整数,
  "health_level": "健康/良好/一般/需关注/风险",
  "sections": [
    {
      "title": "章节标题",
      "content": "章节内容（60-100字）",
      "key_metrics": [
        { "label": "整体执行率", "metric_type": "overall_execution_rate", "budget_detail_id": null, "account_code": null, "department": null, "value": "按公式计算的百分比", "status": "正常/警告/危险" },
        { "label": "单项超支率", "metric_type": "overspend_rate", "budget_detail_id": 输入明细的detail_id, "account_code": "输入明细的code", "department": "输入明细的department", "value": "按公式计算的百分比", "status": "正常/警告/危险" }
      ]
    }
  ],
  "anomalies": [
    {
      "budget_detail_id": 输入明细的detail_id,
      "account_code": "输入明细的code",
      "department": "输入明细的department",
      "account": "输入明细的完整name，单独填写纯科目名",
      "severity": "严重/警告/提示",
      "issue": "问题描述",
      "action": "建议行动"
    }
  ],
  "action_plan": [
    {
      "priority": "紧急/重要/一般",
      "action": "行动描述",
      "expected_effect": "预期效果",
      "timeline": "时间节点"
    }
  ],
  "outlook": "未来展望（60-80字，建议与待核实事项）"
}
一次输出完整初稿，正文总计600-900汉字。sections保留3-4个不同主题，每章key_metrics最多2项；指标直接引用输入事实，不反复推导。action_plan保留2-3个具体建议；没有真实异常时anomalies返回空数组。各章节避免重复罗列全部明细，保留全部JSON字段。`;

      const budget = budgetInfo[0];
      const userPrompt = `请为以下预算生成综合分析报告：

预算名称: ${budget.budget_name}
预算年度: ${budget.budget_year}
预算周期: ${budget.start_date} 至 ${budget.end_date}
预算总额: ¥${totalBudget.toFixed(2)}
已使用: ¥${totalUsed.toFixed(2)}
整体执行率: ${totalBudget > 0 ? ((totalUsed / totalBudget) * 100).toFixed(1) : 0}%

预算执行明细（共${executionData.length}项）：
${JSON.stringify(executionData, null, 2)}

请全面分析并生成一份管理层可参考的综合报告，包含：
1. 管理层摘要
2. 各维度深入分析（执行率、风险、效率）
3. 异常项清单和处置建议
4. 后续行动计划
5. 未来展望`;

      logger.info(`[AI综合报告] 开始生成预算#${budgetId}的综合报告...`);
      const {
        content: aiResponse,
        usage,
        model,
      } = await this.callAI(systemPrompt, userPrompt, context);
      const result = this._validateComprehensiveReport(
        this._parseAIResult(aiResponse),
        executionData
      );

      const response = {
        budget_id: budgetId,
        budget_name: budget.budget_name,
        budget_year: budget.budget_year,
        ai_model: model,
        generated_at: new Date().toISOString(),
        report: result,
        execution_data: executionData,
        summary: {
          total_budget: totalBudget,
          total_used: totalUsed,
          overall_rate: totalBudget > 0 ? Math.round((totalUsed / totalBudget) * 10000) / 100 : 0,
          total_items: executionData.length,
        },
        usage,
      };

      await this._setAnalysisCache(
        cacheKey,
        response,
        `comprehensive:${budgetId}`,
        [budgetInfo, details],
        context
      );
      return response;
    } catch (error) {
      logger.error('AI综合报告生成失败:', error);
      throw error;
    } finally {
      if (context !== requestOptions) context.dispose();
    }
  }
}

module.exports = BudgetAIService;
