const { parseDSMLToolCalls } = require('./AIProtocol');

const { assertAIConfigured } = require('../../config/aiConfig');
const { httpPost } = require('../../utils/httpClient');

const normalizeUsage = (usage = {}) => ({
  prompt_tokens: usage.prompt_tokens || 0,
  completion_tokens: usage.completion_tokens || 0,
  reasoning_tokens: usage.reasoning_tokens || 0,
  total_tokens: usage.total_tokens || 0,
});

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
    timeoutMs,
    deadline,
    signal,
  }) {
    const startedAt = Date.now();
    const requestedTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : Infinity;
    const callerDeadline = Math.min(
      Number.isFinite(deadline) ? deadline : Infinity,
      startedAt + requestedTimeout
    );
    const config = assertAIConfigured(serviceName, await loadRuntimeConfig(callerDeadline, signal));
    const callDeadline = Math.min(callerDeadline, startedAt + config.timeoutMs);
    assertActive(callDeadline, signal);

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

    const headers = {
      Accept: stream ? 'text/event-stream' : 'application/json',
      'Content-Type': 'application/json',
    };

    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }

    let response;
    try {
      response = await httpPost(config.apiUrl, payload, {
        headers,
        timeout: Math.min(config.timeoutMs, requestedTimeout),
        deadline: callDeadline,
        signal,
        retries,
      });
    } catch (netErr) {
      if (
        ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN'].includes(
          netErr.code
        )
      ) {
        const err = new Error(
          `AI 服务网络连接异常 (${netErr.code || netErr.message})，请检查网络或稍后重试`
        );
        err.code = netErr.code || 'UPSTREAM_NETWORK_RESET';
        err.statusCode = 503;
        err.originalError = netErr;
        throw err;
      }
      throw netErr;
    }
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

    const message = response.data?.choices?.[0]?.message || {};
    const content = typeof message.content === 'string' ? message.content : '';
    let toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (!toolCalls.length && tools?.length) {
      try {
        toolCalls = parseDSMLToolCalls(content);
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

    return {
      content,
      toolCalls,
      usage: normalizeUsage(response.data?.usage),
      model: response.data?.model || model || config.model,
      provider: config.provider,
      raw: response.data,
    };
  }
}

module.exports = UnifiedAIClient;
