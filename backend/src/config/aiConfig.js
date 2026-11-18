const net = require('net');

const DEFAULT_AI_PROVIDER = 'nvidia';
const DEFAULT_AI_API_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
const DEFAULT_AI_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_AI_TIMEOUT_MS = 90000;
const DEFAULT_AI_MAX_TOKENS = 8192;
const DEFAULT_AI_TEMPERATURE = 0.7;
const DEFAULT_AI_TOP_P = 0.95;
const REMOTE_AI_PROVIDERS = new Set(['nvidia', 'openai', 'siliconflow', 'zhipu', 'remote']);

const parsePositiveInt = (value, fallback) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const parseNumber = (value, fallback) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const readString = (value) => (typeof value === 'string' ? value.trim() : '');
const isTruthyEnv = (value) => ['1', 'true', 'yes', 'on'].includes(readString(value).toLowerCase());

const stripIpv6Brackets = (host = '') => readString(host).replace(/^\[|\]$/g, '');

const isPrivateOrReservedIpv4 = (ip) => {
  if (net.isIP(ip) !== 4) return false;
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255))
    return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
};

const parseIpv6Words = (ip) => {
  if (net.isIP(ip) !== 6) return null;
  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const expand = (side) => {
    if (!side) return [];
    const words = [];
    for (const token of side.split(':')) {
      if (token.includes('.')) {
        const octets = token.split('.').map((n) => Number.parseInt(n, 10));
        words.push(((octets[0] << 8) | octets[1]) >>> 0, ((octets[2] << 8) | octets[3]) >>> 0);
      } else {
        words.push(Number.parseInt(token, 16));
      }
    }
    return words;
  };
  if (parts.length === 1) {
    const words = expand(parts[0]);
    return words.length === 8 ? words : null;
  }
  const left = expand(parts[0]);
  const right = expand(parts[1]);
  const missing = 8 - left.length - right.length;
  return missing < 0 ? null : [...left, ...Array(missing).fill(0), ...right];
};

const wordsToIpv4 = (hi, lo) => `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;

const isPrivateOrReservedAiIp = (rawIp) => {
  const ip = stripIpv6Brackets(rawIp).split('%')[0];
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIpv4(ip);
  if (version !== 6) return false;
  const words = parseIpv6Words(ip);
  if (!words) return true;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
  const firstSixZero = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0;
  if (firstSixZero && w6 === 0 && (w7 === 0 || w7 === 1)) return true;
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  }
  if (firstSixZero) return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  }
  if ((w0 & 0xfe00) === 0xfc00) return true;
  if ((w0 & 0xffc0) === 0xfe80 || (w0 & 0xffc0) === 0xfec0) return true;
  if ((w0 & 0xff00) === 0xff00) return true;
  return false;
};

const isDisallowedAiHostname = (rawHostname) => {
  const clean = stripIpv6Brackets(rawHostname).replace(/\.+$/, '').toLowerCase();
  if (!clean || clean.includes('%')) return true;
  if (net.isIP(clean) !== 0) return isPrivateOrReservedAiIp(clean);
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal')
  ) {
    return true;
  }
  if (!clean.includes('.')) return true;
  if (/^\d+$/.test(clean) || /^0x[0-9a-f]+$/i.test(clean)) return true;
  return false;
};

const getConfiguredOllamaOrigins = (baseEnv = process.env) => {
  const origins = new Set();
  const rawHost = readString(baseEnv?.OLLAMA_HOST);
  if (rawHost) {
    const candidate = /^https?:\/\//i.test(rawHost) ? rawHost : `http://${rawHost}`;
    try {
      const parsed = new URL(candidate);
      if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore invalid OLLAMA_HOST environment value.
    }
  }
  const rawApiUrl = readString(baseEnv?.OLLAMA_API_URL);
  if (rawApiUrl) {
    try {
      const parsed = new URL(rawApiUrl);
      if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore invalid OLLAMA_API_URL environment value.
    }
  }
  return [...origins];
};

const isAllowedOllamaOrigin = (urlString, allowedOrigins = getConfiguredOllamaOrigins()) => {
  try {
    const parsed = new URL(readString(urlString));
    return new Set(allowedOrigins).has(parsed.origin);
  } catch {
    return false;
  }
};

const isAllowedAiEndpointUrl = (urlString, allowedOrigins = getConfiguredOllamaOrigins()) => {
  let parsed;
  try {
    parsed = new URL(readString(urlString));
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return false;
  }
  if (isAllowedOllamaOrigin(parsed.href, allowedOrigins)) {
    return true;
  }
  return !isDisallowedAiHostname(parsed.hostname);
};

const isRemoteProvider = (provider, apiUrl = '', allowedOrigins = getConfiguredOllamaOrigins()) => {
  const normalizedProvider = readString(provider).toLowerCase();
  const normalizedUrl = readString(apiUrl).toLowerCase();
  if (REMOTE_AI_PROVIDERS.has(normalizedProvider)) {
    return true;
  }
  if (isAllowedOllamaOrigin(apiUrl, allowedOrigins)) {
    return false;
  }
  const isRemoteUrl =
    /^https?:\/\//.test(normalizedUrl) &&
    !/\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/.test(normalizedUrl);
  return isRemoteUrl;
};

const inferProvider = (env = process.env) => {
  const explicitProvider = readString(env.AI_PROVIDER).toLowerCase();
  if (explicitProvider) return explicitProvider;

  const hasUnifiedRemoteConfig = Boolean(
    readString(env.AI_API_URL) || readString(env.AI_API_KEY) || readString(env.NVIDIA_API_KEY)
  );

  if (!hasUnifiedRemoteConfig && readString(env.OLLAMA_API_URL) && readString(env.OLLAMA_MODEL)) {
    return 'ollama';
  }

  return DEFAULT_AI_PROVIDER;
};

const normalizeCompletionsUrl = (url = '') => {
  const trimmed = readString(url).replace(/\/+$/, '');
  if (!trimmed) return '';
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  if (trimmed.endsWith('/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
};

const getAIConfig = (overrides = {}) => {
  const env = { ...process.env, ...overrides };
  const allowedOrigins = getConfiguredOllamaOrigins(process.env);
  const provider = inferProvider(env);
  const isOllama = provider === 'ollama';
  const rawApiUrl =
    readString(env.AI_API_URL) || (isOllama ? readString(env.OLLAMA_API_URL) : DEFAULT_AI_API_URL);
  const apiUrl = normalizeCompletionsUrl(rawApiUrl);
  const urlAllowed = Boolean(apiUrl) && isAllowedAiEndpointUrl(apiUrl, allowedOrigins);
  const model =
    readString(env.AI_MODEL) || (isOllama ? readString(env.OLLAMA_MODEL) : DEFAULT_AI_MODEL);
  const apiKey = Object.hasOwn(overrides, 'AI_API_KEY')
    ? readString(overrides.AI_API_KEY)
    : readString(env.AI_API_KEY) || readString(env.NVIDIA_API_KEY);
  const requiresApiKey = !isOllama;
  const remote = isRemoteProvider(provider, apiUrl, allowedOrigins);
  const remoteAllowed = isTruthyEnv(env.AI_ALLOW_REMOTE);

  return {
    provider,
    enabled: Boolean(
      apiUrl && urlAllowed && model && (!requiresApiKey || apiKey) && (!remote || remoteAllowed)
    ),
    apiUrl,
    urlAllowed,
    allowedOrigins,
    disallowPrivateNetwork: true,
    model,
    apiKey,
    requiresApiKey,
    remote,
    remoteAllowed,
    timeoutMs: parsePositiveInt(env.AI_TIMEOUT_MS || env.OLLAMA_TIMEOUT_MS, DEFAULT_AI_TIMEOUT_MS),
    maxTokens: parsePositiveInt(env.AI_MAX_TOKENS, DEFAULT_AI_MAX_TOKENS),
    temperature: parseNumber(env.AI_TEMPERATURE, DEFAULT_AI_TEMPERATURE),
    topP: parseNumber(env.AI_TOP_P, DEFAULT_AI_TOP_P),
  };
};

const assertAIConfigured = (serviceName = 'AI service', config = getAIConfig()) => {
  if (config.apiUrl && config.urlAllowed === false) {
    const error = new Error(
      `${serviceName} 地址受限：禁止访问环回地址、内网网段、云元数据或未授权本地容器地址`
    );
    error.code = 'SSRF_BLOCKED';
    error.statusCode = 400;
    throw error;
  }
  if (!config.enabled) {
    const missing = [];
    if (!config.apiUrl) missing.push('AI_API_URL');
    if (!config.model) missing.push('AI_MODEL');
    if (config.requiresApiKey && !config.apiKey) missing.push('AI_API_KEY or NVIDIA_API_KEY');
    if (config.remote && !config.remoteAllowed) missing.push('AI_ALLOW_REMOTE=true');

    throw new Error(`${serviceName} is not configured. Missing: ${missing.join(', ')}`);
  }
  return config;
};

const getAIModel = () => getAIConfig().model || null;

// Backward-compatible aliases for older imports.
const getOllamaConfig = getAIConfig;
const assertOllamaConfigured = assertAIConfigured;

module.exports = {
  getAIConfig,
  assertAIConfigured,
  getAIModel,
  normalizeCompletionsUrl,
  isRemoteProvider,
  getConfiguredOllamaOrigins,
  isAllowedOllamaOrigin,
  isAllowedAiEndpointUrl,
  isDisallowedAiHostname,
  isPrivateOrReservedAiIp,
  getOllamaConfig,
  assertOllamaConfigured,
};
