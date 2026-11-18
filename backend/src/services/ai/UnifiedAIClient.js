const { randomUUID } = require('crypto');
const { parseDSMLToolCalls } = require('./AIProtocol');

const { assertAIConfigured } = require('../../config/aiConfig');
const { httpPost } = require('../../utils/httpClient');
const { logger } = require('../../utils/logger');

// Only metadata needed to verify a provider call is logged. Values supplied by
// a provider or an error are bounded identifiers/counters, never response text.
const logIdentifier = (value) =>
  typeof value === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/u.test(value) &&
  !/^https?:\/\//iu.test(value)
    ? value
    : null;
const logServiceName = (value) =>
  typeof value === 'string' && /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,127}$/u.test(value) ? value : null;
const logTokenCount = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
const logUsage = (usage) => ({
  prompt_tokens: logTokenCount(usage?.prompt_tokens),
  completion_tokens: logTokenCount(usage?.completion_tokens),
  reasoning_tokens: logTokenCount(
    usage?.reasoning_tokens ?? usage?.completion_tokens_details?.reasoning_tokens
  ),
  total_tokens: logTokenCount(usage?.total_tokens),
});
const logStatus = (value) =>
  Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
const logErrorCode = (error, response, phase, config) => {
  if (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/u.test(error.code))
    return error.code;
  if (error?.name === 'AbortError') return 'ABORT_ERR';
  if (response?.status === 429) return 'AI_PROVIDER_RATE_LIMIT';
  if (response && (response.status < 200 || response.status >= 300))
    return 'AI_PROVIDER_HTTP_ERROR';
  if (phase === 'response_validation') return 'AI_PROVIDER_INVALID_RESPONSE';
  if (phase === 'configuration' && config && !config.enabled) return 'AI_NOT_CONFIGURED';
  if (phase === 'validation') return 'AI_INVALID_REQUEST';
  return 'AI_REQUEST_FAILED';
};
const logModelCall = (level, message, meta) => {
  try {
    logger[level](message, meta);
  } catch {
    // Logging must not alter a successful call or replace its original error.
  }
};

const createAIError = (message, response = {}) => {
  const error = new Error(message);
  error.status = response.status;
  error.data = response.data;
  return error;
};

const cancellationError = (signal) => {
  if (signal.reason instanceof Error && signal.reason.name !== 'AbortError') return signal.reason;
  const error = new Error('AI 请求已取消');
  error.name = 'AbortError';
  error.code = 'ABORT_ERR';
  return error;
};

const deadlineError = () => {
  const error = new Error('AI 请求超时');
  error.code = 'ETIMEDOUT';
  return error;
};

const assertActive = (deadline, signal) => {
  if (signal?.aborted) throw cancellationError(signal);
  if (Date.now() >= deadline) throw deadlineError();
};

// Settings retrieval is read-only. Stop waiting on cancellation and consume any
// late settlement without allowing it to start a provider request.
const loadRuntimeConfig = (deadline, signal) =>
  new Promise((resolve, reject) => {
    let timer;
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      callback(value);
    };
    const onAbort = () => settle(reject, cancellationError(signal));
    try {
      assertActive(deadline, signal);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (Number.isFinite(deadline))
        timer = setTimeout(
          () => settle(reject, deadlineError()),
          Math.max(1, deadline - Date.now())
        );
      Promise.resolve(require('./AiSettingsService').getRuntimeConfig()).then(
        (config) => {
          try {
            assertActive(deadline, signal);
            settle(resolve, config);
          } catch (error) {
            settle(reject, error);
          }
        },
        (error) => settle(reject, error)
      );
    } catch (error) {
      settle(reject, error);
    }
  });

class UnifiedAIClient {
  /**
   * Calls an OpenAI-compatible chat completions endpoint.
   *
   * NVIDIA NIM, OpenAI-compatible Ollama, and similar providers share this shape.
   */
  static async createChatCompletion({
    serviceName = 'AI service',
    model,
    messages,
    temperature,
    topP,
    maxTokens,
    stream = false,
    retries = 2,
    tools,
    toolChoice,
    parallelToolCalls,
    timeoutMs,
    deadline,
    signal,
    requestId,
  }) {
    const startedAt = Date.now();
    const correlationId =
      typeof requestId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/u.test(requestId)
        ? requestId
        : randomUUID();
    const callId = randomUUID();
    let config;
    let response;
    let providerStartedAt;
    let phase = 'configuration';
    const logContext = () => ({
      requestId: correlationId,
      callId,
      serviceName: logServiceName(serviceName),
      provider: logIdentifier(config?.provider),
      requestedModel: logIdentifier(model || config?.model),
    });
    try {
      const requestedTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Infinity;
      const callerDeadline = Math.min(
        Number.isFinite(deadline) ? deadline : Infinity,
        startedAt + requestedTimeout
      );
      config = await loadRuntimeConfig(callerDeadline, signal);
      assertAIConfigured(serviceName, config);
      const callDeadline = Math.min(callerDeadline, startedAt + config.timeoutMs);
      assertActive(callDeadline, signal);

      phase = 'validation';
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error('AI messages must be a non-empty array');
      }

      const payload = {
        model: model || config.model,
        messages,
        max_tokens: maxTokens ?? config.maxTokens,
        temperature: temperature ?? config.temperature,
        top_p: topP ?? config.topP,
        stream,
      };
      if (Array.isArray(tools) && tools.length) payload.tools = tools;
      if (toolChoice !== undefined) {
        const named =
          toolChoice?.type === 'function' &&
          tools?.some((tool) => tool.function?.name === toolChoice.function?.name);
        if (!['auto', 'none', 'required'].includes(toolChoice) && !named)
          throw new Error('AI tool choice must reference an available function');
        payload.tool_choice = toolChoice;
      }
      if (parallelToolCalls !== undefined) {
        if (typeof parallelToolCalls !== 'boolean')
          throw new Error('AI parallel tool calls must be boolean');
        payload.parallel_tool_calls = parallelToolCalls;
      }

      const headers = {
        Accept: stream ? 'text/event-stream' : 'application/json',
        'Content-Type': 'application/json',
      };

      if (config.apiKey) {
        headers.Authorization = `Bearer ${config.apiKey}`;
      }

      phase = 'request';
      providerStartedAt = Date.now();
      logModelCall('info', 'AI 模型调用开始', {
        event: 'ai_model_call_started',
        ...logContext(),
      });
      try {
        response = await httpPost(config.apiUrl, payload, {
          headers,
          timeout: Math.min(config.timeoutMs, requestedTimeout),
          deadline: callDeadline,
          signal,
          retries,
          disallowPrivateNetwork: Boolean(config.disallowPrivateNetwork),
          allowedOrigins: Array.isArray(config.allowedOrigins) ? config.allowedOrigins : [],
        });
      } catch (netErr) {
        if (
          [
            'ECONNRESET',
            'ETIMEDOUT',
            'ECONNREFUSED',
            'EPIPE',
            'ENOTFOUND',
            'EAI_AGAIN',
            'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC',
          ].includes(netErr.code)
        ) {
          const err = new Error(
            `AI 服务网络连接异常 (${netErr.code || netErr.message})，请检查网络或稍后重试`
          );
          err.code = netErr.code || 'UPSTREAM_NETWORK_RESET';
          err.statusCode = 503;
          // A corrupted TLS record is a transport failure. The existing analysis
          // retry loop may retry it only within the caller's original deadline.
          if (netErr.code === 'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC') err.status = 503;
          err.originalError = netErr;
          throw err;
        }
        throw netErr;
      }
      phase = 'response';
      assertActive(callDeadline, signal);

      if (response.status === 429) {
        throw createAIError('AI provider rate limit exceeded', response);
      }

      if (response.status < 200 || response.status >= 300) {
        const errorBody =
          typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
        throw createAIError(
          `AI provider API error: HTTP ${response.status} - ${errorBody}`,
          response
        );
      }

      phase = 'response_validation';
      const message = response.data?.choices?.[0]?.message || {};
      const content = typeof message.content === 'string' ? message.content : '';
      let toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (!toolCalls.length && tools?.length) {
        try {
          toolCalls = parseDSMLToolCalls(content, tools);
        } catch {
          throw createAIError('AI provider returned malformed tool calls', response);
        }
      }
      const advertised = new Set((tools || []).map((tool) => tool.function?.name).filter(Boolean));
      if (
        toolCalls.some(
          (call) =>
            !call ||
            call.type !== 'function' ||
            typeof call.id !== 'string' ||
            !call.id.trim() ||
            call.id.length > 256 ||
            typeof call.function?.name !== 'string' ||
            !call.function.name.trim() ||
            (advertised.size > 0 && !advertised.has(call.function.name)) ||
            typeof call.function?.arguments !== 'string'
        ) ||
        new Set(toolCalls.map((call) => call.id)).size !== toolCalls.length
      ) {
        throw createAIError('AI provider returned malformed tool calls', response);
      }
      if (!content.trim() && !(tools?.length && toolCalls.length)) {
        throw createAIError('AI provider returned empty content', response);
      }

      const result = {
        content,
        toolCalls,
        usage: logUsage(response.data?.usage),
        model: response.data?.model || model || config.model,
        provider: config.provider,
        raw: response.data,
      };
      logModelCall('info', 'AI 模型调用完成', {
        event: 'ai_model_call_completed',
        ...logContext(),
        returnedModel: logIdentifier(response.data?.model),
        status: logStatus(response.status),
        durationMs: Math.max(0, Date.now() - providerStartedAt),
        usage: logUsage(response.data?.usage),
        toolNames: [...new Set(toolCalls.map((call) => call.function.name))].filter(
          (name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(name)
        ),
      });
      return result;
    } catch (error) {
      logModelCall('warn', 'AI 模型调用失败', {
        event: 'ai_model_call_failed',
        ...logContext(),
        returnedModel: logIdentifier(response?.data?.model),
        phase,
        code: logErrorCode(error, response, phase, config),
        status:
          logStatus(error?.status) || logStatus(error?.statusCode) || logStatus(response?.status),
        durationMs: Math.max(0, Date.now() - (providerStartedAt ?? startedAt)),
      });
      throw error;
    }
  }
}

module.exports = UnifiedAIClient;
