const crypto = require('crypto');
const { pool } = require('../../config/db');
const {
  getAIConfig,
  assertAIConfigured,
  normalizeCompletionsUrl,
  getConfiguredOllamaOrigins,
  isAllowedOllamaOrigin,
  isDisallowedAiHostname,
} = require('../../config/aiConfig');
const { httpGet, httpPost } = require('../../utils/httpClient');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const { logger } = require('../../utils/logger');

const ENCRYPTED_KEY_PREFIX = 'enc:v1:';
const NON_PROD_FALLBACK_KEY_SEED = 'erp-dev-ai-settings-encryption-key-not-for-production';

function deriveAiSettingsEncryptionKey() {
  const secret =
    process.env.AI_SETTINGS_ENCRYPTION_KEY ||
    process.env.BACKUP_ENCRYPTION_KEY ||
    process.env.JWT_SECRET ||
    '';
  if (!secret.trim()) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'Production requires AI_SETTINGS_ENCRYPTION_KEY, BACKUP_ENCRYPTION_KEY, or JWT_SECRET to encrypt AI API keys at rest'
      );
    }
    return crypto.createHash('sha256').update(NON_PROD_FALLBACK_KEY_SEED, 'utf8').digest();
  }
  return crypto.createHash('sha256').update(secret.trim(), 'utf8').digest();
}

function encryptStoredApiKey(plaintext) {
  if (!plaintext) return '';
  if (String(plaintext).startsWith(ENCRYPTED_KEY_PREFIX)) return String(plaintext);
  const key = deriveAiSettingsEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENCRYPTED_KEY_PREFIX}${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptStoredApiKey(stored) {
  if (stored === undefined || stored === null || stored === '') return '';
  const text = String(stored);
  if (!text.startsWith(ENCRYPTED_KEY_PREFIX)) {
    // 兼容历史明文存储的密钥；下次保存时会自动升级为密文
    return text;
  }
  const parts = text.slice(ENCRYPTED_KEY_PREFIX.length).split(':');
  if (parts.length !== 3) {
    logger.warn('AI API 密钥密文格式异常，已忽略');
    return '';
  }
  try {
    const [ivHex, tagHex, dataHex] = parts;
    const key = deriveAiSettingsEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch (error) {
    logger.warn('AI API 密钥解密失败，请核查加密密钥配置或重新保存 AI 密钥', {
      code: error.code || 'DECRYPT_FAILED',
    });
    return '';
  }
}

const SETTINGS = Object.freeze({
  ai_provider: 'AI_PROVIDER',
  ai_api_url: 'AI_API_URL',
  ai_api_key: 'AI_API_KEY',
  ai_model: 'AI_MODEL',
  ai_temperature: 'AI_TEMPERATURE',
  ai_top_p: 'AI_TOP_P',
  ai_max_tokens: 'AI_MAX_TOKENS',
  ai_timeout_ms: 'AI_TIMEOUT_MS',
  ai_allow_remote: 'AI_ALLOW_REMOTE',
});

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400, code: 'VALIDATION_ERROR' });
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasUnsafeModelIdChars(value) {
  if (/[<>'"&]/.test(value)) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function hasAllowedJsonContentType(headers) {
  if (!headers || typeof headers !== 'object') return true;
  const raw = headers['content-type'] ?? headers['Content-Type'];
  if (raw === undefined || raw === null || raw === '') return true;
  return /\bapplication\/(?:[a-z0-9.+-]+\+)?json\b/i.test(String(raw));
}

function buildTestConnectionFailureMessage(response, config) {
  const status = Number.isInteger(response?.status) ? response.status : null;
  const errObj = isPlainObject(response?.data?.error) ? response.data.error : null;
  const errCode = typeof errObj?.code === 'string' ? errObj.code.trim().toLowerCase() : '';
  const errMsg = typeof errObj?.message === 'string' ? errObj.message : '';

  if (
    status === 404 &&
    (errCode === 'model_not_found' || /\bmodel\b.*(?:does not exist|not found)/i.test(errMsg))
  ) {
    return `模型「${config.model}」不存在，请点击「获取模型」重新选择可用模型（HTTP 404）`;
  }
  if (status === 401 || status === 403) {
    return `AI 认证失败（HTTP ${status}），请检查 API 密钥或模型访问权限`;
  }
  if (status === 429) {
    return 'AI 服务限流或额度不足（HTTP 429），请稍后重试';
  }
  return `AI 连接失败（HTTP ${status ?? '异常'} 或响应格式非预期 JSON 补全结构）`;
}

function validateUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid('请输入有效的 AI 接口地址');
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw invalid('AI 地址仅支持不含凭据、查询参数或片段的 HTTP/HTTPS 地址');
  }
  const allowedOrigins = getConfiguredOllamaOrigins(process.env);
  if (!isAllowedOllamaOrigin(url.href, allowedOrigins) && isDisallowedAiHostname(url.hostname)) {
    throw invalid('禁止将 AI 接口配置为环回地址、内网网段、云元数据或未授权内部容器地址');
  }
  return normalizeCompletionsUrl(url.href);
}

function publicConfig(config) {
  return {
    provider: config.provider,
    apiUrl: config.apiUrl,
    baseUrl: config.apiUrl.replace(/\/(?:chat\/)?completions$/, ''),
    model: config.model,
    hasApiKey: Boolean(config.apiKey),
    maskedApiKey: config.apiKey ? '********' : '',
    temperature: config.temperature,
    topP: config.topP,
    maxTokens: config.maxTokens,
    timeoutMs: config.timeoutMs,
    allowRemote: config.remoteAllowed,
  };
}

function mergeConfig(current, payload, { modelsOnly = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    throw invalid('配置格式无效');
  const config = { ...current };
  config.apiUrl = validateUrl(payload.baseUrl ?? payload.apiUrl ?? current.apiUrl);
  for (const field of modelsOnly ? ['provider'] : ['provider', 'model']) {
    if (payload[field] !== undefined) {
      if (
        typeof payload[field] !== 'string' ||
        !payload[field].trim() ||
        payload[field].length > 200 ||
        /[\r\n]/.test(payload[field])
      ) {
        throw invalid(`${field} 格式无效`);
      }
      config[field] = payload[field].trim();
    }
  }
  const numericLimits = modelsOnly
    ? { timeoutMs: [1000, 180000] }
    : { temperature: [0, 2], topP: [0, 1], maxTokens: [1, 131072], timeoutMs: [1000, 180000] };
  for (const [field, [min, max]] of Object.entries(numericLimits)) {
    const value = payload[field] ?? current[field];
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (!['temperature', 'topP'].includes(field) && !Number.isInteger(value))
    ) {
      throw invalid(`${field} 必须在 ${min} 至 ${max} 范围内`);
    }
    config[field] = value;
  }
  if (payload.allowRemote !== undefined && typeof payload.allowRemote !== 'boolean')
    throw invalid('allowRemote 必须为布尔值');
  if (payload.clearApiKey !== undefined && typeof payload.clearApiKey !== 'boolean')
    throw invalid('clearApiKey 必须为布尔值');
  config.remoteAllowed = payload.allowRemote ?? current.remoteAllowed;
  const suppliedKey = payload.apiKey;
  if (
    suppliedKey !== undefined &&
    (typeof suppliedKey !== 'string' || suppliedKey.length > 4096 || /[\r\n]/.test(suppliedKey))
  ) {
    throw invalid('API 密钥格式无效');
  }
  const replacement = suppliedKey?.trim();
  const hasReplacement = Boolean(
    replacement && !replacement.includes('***') && !replacement.includes('...')
  );
  // Saved credentials are bound to their destination, including connection tests.
  if (
    current.apiKey &&
    !hasReplacement &&
    !payload.clearApiKey &&
    new URL(config.apiUrl).origin !== new URL(current.apiUrl).origin
  ) {
    throw invalid('更换 AI 服务地址时，请重新填写该服务的 API 密钥');
  }
  config.apiKey = payload.clearApiKey ? '' : hasReplacement ? replacement : current.apiKey;
  return getAIConfig({
    AI_PROVIDER: config.provider,
    AI_API_URL: config.apiUrl,
    AI_MODEL: config.model,
    AI_API_KEY: config.apiKey,
    AI_TEMPERATURE: String(config.temperature),
    AI_TOP_P: String(config.topP),
    AI_MAX_TOKENS: String(config.maxTokens),
    AI_TIMEOUT_MS: String(config.timeoutMs),
    AI_ALLOW_REMOTE: String(config.remoteAllowed),
  });
}

function probeOptions(config) {
  return {
    timeout: Math.min(config.timeoutMs, 15000),
    retries: 0,
    maxResponseBytes: 1024 * 1024,
    disallowPrivateNetwork: true,
    allowedOrigins: Array.isArray(config.allowedOrigins)
      ? config.allowedOrigins
      : getConfiguredOllamaOrigins(process.env),
    headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
  };
}

function modelsError(message = '模型列表获取失败，请检查地址、网络和服务配置') {
  return Object.assign(new Error(message), {
    statusCode: 503,
    code: 'AI_MODELS_DISCOVERY_FAILED',
  });
}

class AiSettingsService {
  // Database settings are authoritative; environment settings remain deployment defaults.
  static async getRuntimeConfig(connection = pool, lock = false) {
    const keys = Object.keys(SETTINGS);
    const [rows] = await connection.query(
      `SELECT \`key\`, \`value\` FROM system_settings WHERE \`key\` IN (${keys.map(() => '?').join(',')})${lock ? ' FOR UPDATE' : ''}`,
      keys
    );
    const overrides = {};
    for (const row of rows) {
      if (Object.hasOwn(SETTINGS, row.key)) {
        overrides[SETTINGS[row.key]] =
          row.key === 'ai_api_key' ? decryptStoredApiKey(row.value) : row.value;
      }
    }
    return getAIConfig(overrides);
  }

  static async getConfig() {
    return publicConfig(await this.getRuntimeConfig());
  }

  static async saveConfig(payload = {}) {
    const connection = await pool.getConnection();
    let config;
    let discardConnection = false;
    try {
      await connection.beginTransaction();
      config = mergeConfig(await this.getRuntimeConfig(connection, true), payload);
      const encryptedApiKey = config.apiKey ? encryptStoredApiKey(config.apiKey) : '';
      const values = [
        config.provider,
        config.apiUrl,
        encryptedApiKey,
        config.model,
        String(config.temperature),
        String(config.topP),
        String(config.maxTokens),
        String(config.timeoutMs),
        String(config.remoteAllowed),
      ];
      await connection.query(
        `INSERT INTO system_settings (\`key\`, \`value\`, \`description\`, \`created_at\`, \`updated_at\`)
         VALUES ${values.map(() => '(?, ?, ?, NOW(), NOW())').join(',')}
         ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`), \`updated_at\` = NOW()`,
        Object.keys(SETTINGS).flatMap((key, index) => [key, values[index], 'AI 服务配置'])
      );
      await connection.commit();
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        discardConnection = true;
        logger.warn('AI 配置事务回滚未确认', { code: rollbackError.code || 'ROLLBACK_FAILED' });
      }
      throw error;
    } finally {
      await releaseTransactionConnection(connection, {
        discard: discardConnection,
        logContext: 'AI 配置事务',
      });
    }
    return { success: true, message: 'AI 配置已保存，将用于后续请求', data: publicConfig(config) };
  }

  static async testConnection(payload = {}) {
    const config = mergeConfig(await this.getRuntimeConfig(), payload);
    assertAIConfigured('AI 连接测试', config);
    const started = Date.now();
    const options = probeOptions(config);
    try {
      const response = await httpPost(
        config.apiUrl,
        {
          model: config.model,
          messages: [{ role: 'user', content: '请回复：API连接成功' }],
          max_tokens: 64,
          temperature: 0.1,
          top_p: config.topP,
        },
        options
      );
      const validEnvelope =
        response.status >= 200 &&
        response.status < 300 &&
        hasAllowedJsonContentType(response.headers) &&
        isPlainObject(response.data) &&
        Array.isArray(response.data.choices) &&
        response.data.choices.length > 0 &&
        isPlainObject(response.data.choices[0]) &&
        isPlainObject(response.data.choices[0].message);
      const reply = validEnvelope ? response.data.choices[0].message.content : null;
      const connected =
        validEnvelope &&
        typeof reply === 'string' &&
        Boolean(reply.trim()) &&
        !/^\s*<(?:!doctype|html|head|body|script|xml)\b/i.test(reply);
      return {
        connected,
        statusCode: Number.isInteger(response.status) ? response.status : undefined,
        latencyMs: Date.now() - started,
        reply: connected ? reply.trim().slice(0, 200) : '',
        availableModels: [],
        message: connected
          ? 'AI 连接成功'
          : buildTestConnectionFailureMessage(response, config),
      };
    } catch (error) {
      if (error?.code === 'SSRF_BLOCKED') {
        throw invalid(error.message || '禁止访问环回地址、内网网段或未授权的本地地址');
      }
      return {
        connected: false,
        latencyMs: Date.now() - started,
        availableModels: [],
        message: 'AI 连接失败，请检查地址、网络和服务配置',
      };
    }
  }

  static async fetchModels(payload = {}) {
    const config = mergeConfig(await this.getRuntimeConfig(), payload, { modelsOnly: true });
    if (config.requiresApiKey && !config.apiKey) throw invalid('请填写 AI API 密钥后获取模型列表');
    if (config.remote && !config.remoteAllowed) throw invalid('请先开启远程 AI 调用后获取模型列表');

    const started = Date.now();
    let response;
    try {
      response = await httpGet(`${publicConfig(config).baseUrl}/models`, probeOptions(config));
    } catch (error) {
      if (error?.code === 'SSRF_BLOCKED') {
        throw invalid(error.message || '禁止访问环回地址、内网网段或未授权的本地地址');
      }
      throw modelsError();
    }
    if (!(response.status >= 200 && response.status < 300)) {
      throw modelsError(`模型列表获取失败（HTTP ${response.status}）`);
    }
    if (
      !hasAllowedJsonContentType(response.headers) ||
      !isPlainObject(response.data) ||
      !Array.isArray(response.data.data)
    ) {
      throw modelsError('AI 服务返回的模型列表格式无效');
    }

    const availableModels = [
      ...new Set(
        response.data.data
          .filter((entry) => isPlainObject(entry))
          .map((entry) => entry.id)
          .filter(
            (id) =>
              typeof id === 'string' && id.trim() && id.length <= 200 && !hasUnsafeModelIdChars(id)
          )
          .map((id) => id.trim())
      ),
    ].slice(0, 200);
    return {
      connected: true,
      statusCode: response.status,
      latencyMs: Date.now() - started,
      availableModels,
      message: availableModels.length ? '模型列表已获取' : 'AI 服务已连接，但未返回可用模型',
    };
  }

  static async fetchAvailableModels(payload = {}) {
    return this.fetchModels(payload);
  }
}

module.exports = AiSettingsService;
