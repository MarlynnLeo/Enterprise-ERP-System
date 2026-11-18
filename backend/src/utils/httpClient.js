/**
 * httpClient.js
 * @description 基于原生 https/http 模块的 HTTP 请求工具
 *
 * 背景：axios + follow-redirects 在当前网络环境下发起 HTTPS 请求时
 *       TLS 握手不稳定（ECONNRESET），而 Node.js 原生 https 模块始终正常。
 *       本模块提供统一的 httpGet / httpPost 方法替代 axios 对外部服务的调用。
 *
 * @date 2026-06-11
 * @version 1.0.0
 */

const https = require('https');
const http = require('http');
const dns = require('dns');
const net = require('net');

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_RETRIES = 3;
const RETRY_BASE_DELAY_MS = 1000;

const stripIpv6Brackets = (host = '') =>
  String(host || '')
    .trim()
    .replace(/^\[|\]$/g, '');

const createSsrfError = (message) => {
  const error = new Error(message);
  error.code = 'SSRF_BLOCKED';
  error.statusCode = 400;
  return error;
};

const isPrivateOrReservedIpv4 = (ip) => {
  if (net.isIP(ip) !== 4) return false;
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / 云元数据
  if (a === 127) return true; // 127.0.0.0/8 Loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-local / 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmarking
  if (a >= 224) return true; // 224.0.0.0/4 Multicast & 240.0.0.0/4 Reserved/Broadcast
  return false;
};

const parseIpv6Words = (ip) => {
  if (net.isIP(ip) !== 6) return null;
  const parts = ip.split('::');
  if (parts.length > 2) return null;
  const expandSide = (side) => {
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
    const words = expandSide(parts[0]);
    return words.length === 8 ? words : null;
  }
  const left = expandSide(parts[0]);
  const right = expandSide(parts[1]);
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array(missing).fill(0), ...right];
};

const wordsToIpv4 = (hi, lo) => `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;

const isPrivateOrReservedIp = (rawIp) => {
  const ip = stripIpv6Brackets(rawIp).split('%')[0];
  const version = net.isIP(ip);
  if (version === 4) return isPrivateOrReservedIpv4(ip);
  if (version !== 6) return false;

  const words = parseIpv6Words(ip);
  if (!words) return true;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words;
  const firstSixZero = w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0;
  // :: unspecified or ::1 loopback
  if (firstSixZero && w6 === 0 && (w7 === 0 || w7 === 1)) return true;
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  }
  // IPv4-compatible ::a.b.c.d
  if (firstSixZero) {
    return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  }
  // 64:ff9b::/96 NAT64
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return isPrivateOrReservedIpv4(wordsToIpv4(w6, w7));
  }
  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 Link-Local
  if ((w0 & 0xffc0) === 0xfec0) return true; // fec0::/10 Site-Local
  if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 Multicast
  return false;
};

const normalizeAllowedOrigins = (allowedOrigins = []) => {
  const set = new Set();
  const list = Array.isArray(allowedOrigins) ? allowedOrigins : [...allowedOrigins];
  for (const item of list) {
    if (typeof item !== 'string' || !item.trim()) continue;
    try {
      const parsed = new URL(item.trim());
      if (['http:', 'https:'].includes(parsed.protocol)) {
        set.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries.
    }
  }
  return set;
};

const isDisallowedHostname = (rawHostname) => {
  const clean = stripIpv6Brackets(rawHostname).replace(/\.+$/, '').toLowerCase();
  if (!clean) return true;
  if (clean.includes('%')) return true;
  const ipVersion = net.isIP(clean);
  if (ipVersion !== 0) {
    return isPrivateOrReservedIp(clean);
  }
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal')
  ) {
    return true;
  }
  // 阻断无点号内部容器/主机名（如 redis, mysql, backend, metadata）
  if (!clean.includes('.')) {
    return true;
  }
  // 十进制/十六进制变形 IP 防御（全数字标签）
  if (/^\d+$/.test(clean) || /^0x[0-9a-f]+$/i.test(clean)) {
    return true;
  }
  return false;
};

const assertSafeOutboundUrl = (urlOrString, { allowedOrigins = [] } = {}) => {
  const url = urlOrString instanceof URL ? urlOrString : new URL(String(urlOrString));
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw createSsrfError(`禁止使用非 HTTP/HTTPS 协议: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw createSsrfError('禁止在目标 URL 中携带认证凭据');
  }
  const allowedSet = normalizeAllowedOrigins(allowedOrigins);
  if (allowedSet.has(url.origin)) {
    return { url, bypassedByAllowedOrigin: true };
  }
  if (isDisallowedHostname(url.hostname)) {
    throw createSsrfError('禁止访问环回地址、内网网段、云元数据或内部容器地址');
  }
  return { url, bypassedByAllowedOrigin: false };
};

const resolveSafeDnsLookup = async (
  url,
  { allowedOrigins = [], lookupFn = dns.promises.lookup } = {}
) => {
  const { bypassedByAllowedOrigin } = assertSafeOutboundUrl(url, { allowedOrigins });
  if (bypassedByAllowedOrigin) return null;

  const cleanHost = stripIpv6Brackets(url.hostname);
  if (net.isIP(cleanHost) !== 0) {
    return null;
  }

  const resolved = await lookupFn(cleanHost, { all: true, verbatim: true });
  const records = Array.isArray(resolved) ? resolved : resolved ? [resolved] : [];
  if (records.length === 0) {
    const notFound = new Error(`getaddrinfo ENOTFOUND ${cleanHost}`);
    notFound.code = 'ENOTFOUND';
    throw notFound;
  }
  for (const record of records) {
    if (!record?.address || isPrivateOrReservedIp(record.address)) {
      throw createSsrfError('目标域名解析到受限的内网、环回或元数据地址，已阻断请求');
    }
  }

  return (_hostname, lookupOpts, callback) => {
    const cb = typeof lookupOpts === 'function' ? lookupOpts : callback;
    const opts = typeof lookupOpts === 'object' && lookupOpts !== null ? lookupOpts : {};
    if (opts.all) {
      cb(
        null,
        records.map((r) => ({ address: r.address, family: r.family || net.isIP(r.address) }))
      );
      return;
    }
    const chosen =
      (opts.family === 4 || opts.family === 6
        ? records.find((r) => (r.family || net.isIP(r.address)) === opts.family)
        : null) || records[0];
    cb(null, chosen.address, chosen.family || net.isIP(chosen.address));
  };
};

/**
 * 发起 HTTP/HTTPS 请求
 * @param {string} method - GET / POST / PUT / DELETE
 * @param {string} urlString - 完整 URL
 * @param {Object} [options={}]
 * @param {Object} [options.params] - URL 查询参数
 * @param {Object} [options.data] - 请求体（自动 JSON 序列化）
 * @param {Object} [options.headers] - 自定义请求头
 * @param {number} [options.timeout] - 整个调用的超时毫秒数（包括重试和退避）
 * @param {number} [options.deadline] - 上层调用的绝对期限（Date.now() 毫秒）
 * @param {AbortSignal} [options.signal] - 取消信号
 * @param {boolean} [options.rejectUnauthorized] - 是否验证 SSL 证书（默认 true）
 * @param {number} [options.retries] - 重试次数（默认 MAX_RETRIES）
 * @param {number} [options.maxResponseBytes] - 最大响应体字节数（默认 5MB）
 * @returns {Promise<{status: number, data: any, headers: Object}>}
 */
const request = (method, urlString, options = {}) => {
  const normalizedMethod = String(method || 'GET').toUpperCase();
  const {
    params,
    data,
    headers = {},
    timeout = DEFAULT_TIMEOUT_MS,
    deadline,
    signal,
    rejectUnauthorized = true,
    retries: configuredRetries,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    disallowPrivateNetwork = false,
    allowedOrigins = [],
    lookupFn,
  } = options;
  const safeToRetry = ['GET', 'HEAD', 'OPTIONS'].includes(normalizedMethod);
  const parsedRetries = Number.parseInt(configuredRetries, 10);
  const retries = Number.isInteger(parsedRetries)
    ? Math.min(Math.max(parsedRetries, 0), 5)
    : safeToRetry
      ? MAX_RETRIES
      : 0;

  const executeWithRetry = async () => {
    const startedAt = Date.now();
    const url = new URL(urlString);
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error(`Unsupported protocol for HTTP request: ${url.protocol}`);
    }
    if (
      signal &&
      (typeof signal.addEventListener !== 'function' ||
        typeof signal.removeEventListener !== 'function')
    ) {
      throw new TypeError('HTTP signal must be an AbortSignal');
    }

    // 追加查询参数；请求目标的诊断信息不包含查询参数或凭据。
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      });
    }
    const body = data ? (typeof data === 'string' ? data : JSON.stringify(data)) : null;
    const isHttps = url.protocol === 'https:';
    const transport = isHttps ? https : http;
    const safeRequestTarget = `${url.origin}${url.pathname}`;
    const safeMaxResponseBytes = Math.max(
      1,
      Number.parseInt(maxResponseBytes, 10) || DEFAULT_MAX_RESPONSE_BYTES
    );
    const parsedTimeout = Number(timeout);
    const totalTimeout =
      Number.isFinite(parsedTimeout) && parsedTimeout > 0
        ? Math.min(parsedTimeout, 2147483647)
        : DEFAULT_TIMEOUT_MS;
    const expiresAt = Math.min(
      startedAt + totalTimeout,
      Number.isFinite(deadline) ? deadline : Infinity
    );
    const controller = new AbortController();
    const cancellation = controller.signal;
    const timeoutError = () => {
      const error = new Error(
        `HTTP 请求超时 (${totalTimeout}ms): ${normalizedMethod} ${safeRequestTarget}`
      );
      error.code = 'ETIMEDOUT';
      return error;
    };
    const abortOnDeadline = () => controller.abort(timeoutError());
    const abortFromCaller = () => {
      if (signal.reason instanceof Error && signal.reason.name !== 'AbortError') {
        controller.abort(signal.reason);
        return;
      }
      const error = new Error(`HTTP 请求已取消: ${normalizedMethod} ${safeRequestTarget}`);
      error.name = 'AbortError';
      error.code = 'ABORT_ERR';
      controller.abort(error);
    };
    const remainingTime = () => {
      if (Date.now() >= expiresAt && !cancellation.aborted) abortOnDeadline();
      if (cancellation.aborted) throw cancellation.reason;
      return Math.max(1, Math.ceil(expiresAt - Date.now()));
    };

    const requestHeaders = { ...headers };
    if (body) {
      requestHeaders['Content-Type'] =
        requestHeaders['Content-Type'] ||
        (typeof data === 'string'
          ? 'application/x-www-form-urlencoded; charset=UTF-8'
          : 'application/json');
      requestHeaders['Content-Length'] = Buffer.byteLength(body);
    }

    const doRequest = (remainingMs, pinnedLookup = null) =>
      new Promise((resolve, reject) => {
        let response;
        let settled = false;
        const settle = (callback, value) => {
          if (settled) return;
          settled = true;
          cancellation.removeEventListener('abort', onAbort);
          callback(value);
        };
        const onAbort = () => {
          settle(reject, cancellation.reason);
          req?.destroy(cancellation.reason);
          response?.destroy(cancellation.reason);
        };
        if (cancellation.aborted) {
          settle(reject, cancellation.reason);
          return;
        }

        const reqOptions = {
          method: normalizedMethod,
          hostname: stripIpv6Brackets(url.hostname),
          path: url.pathname + url.search,
          port: url.port || (isHttps ? 443 : 80),
          headers: requestHeaders,
          timeout: remainingMs,
        };

        if (pinnedLookup) {
          reqOptions.lookup = pinnedLookup;
        }

        if (isHttps) {
          reqOptions.rejectUnauthorized = rejectUnauthorized;
        }

        const req = transport.request(reqOptions, (res) => {
          response = res;
          const chunks = [];
          let receivedBytes = 0;
          res.on('data', (chunk) => {
            if (settled) return;
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            receivedBytes += buffer.length;
            if (receivedBytes > safeMaxResponseBytes) {
              const error = new Error(
                `HTTP response too large (${receivedBytes} bytes): ${normalizedMethod} ${safeRequestTarget}`
              );
              error.code = 'HTTP_RESPONSE_TOO_LARGE';
              settle(reject, error);
              res.destroy(error);
              req.destroy(error);
              return;
            }
            chunks.push(buffer);
          });
          res.on('error', (error) => settle(reject, error));
          res.on('end', () => {
            if (settled) return;
            const rawBody = Buffer.concat(chunks).toString('utf8');
            let parsedData;
            try {
              parsedData = rawBody ? JSON.parse(rawBody) : null;
            } catch {
              // 非 JSON 响应，返回原始字符串
              parsedData = rawBody;
            }
            settle(resolve, {
              status: res.statusCode,
              data: parsedData,
              headers: res.headers,
            });
          });
        });

        req.on('error', (error) => settle(reject, error));
        req.on('timeout', abortOnDeadline);
        cancellation.addEventListener('abort', onAbort, { once: true });
        if (cancellation.aborted) {
          onAbort();
          return;
        }

        if (body) req.write(body);
        req.end();
      });

    const waitBeforeRetry = (delayMs) =>
      new Promise((resolve, reject) => {
        if (cancellation.aborted) {
          reject(cancellation.reason);
          return;
        }
        const onAbort = () => {
          clearTimeout(backoff);
          cancellation.removeEventListener('abort', onAbort);
          reject(cancellation.reason);
        };
        const backoff = setTimeout(() => {
          cancellation.removeEventListener('abort', onAbort);
          resolve();
        }, delayMs);
        cancellation.addEventListener('abort', onAbort, { once: true });
        if (cancellation.aborted) onAbort();
      });

    let deadlineTimer;
    try {
      if (signal?.aborted) abortFromCaller();
      else signal?.addEventListener('abort', abortFromCaller, { once: true });
      const remainingMs = remainingTime();
      // Socket inactivity timeouts are insufficient for slow streams or DNS/TLS.
      // This timer spans every attempt and every retry delay.
      deadlineTimer = setTimeout(abortOnDeadline, remainingMs);
      if (disallowPrivateNetwork) {
        assertSafeOutboundUrl(url, { allowedOrigins });
      }
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const pinnedLookup = disallowPrivateNetwork
            ? await resolveSafeDnsLookup(url, { allowedOrigins, lookupFn })
            : null;
          const result = await doRequest(remainingTime(), pinnedLookup);
          remainingTime();
          return result;
        } catch (error) {
          remainingTime();
          if (
            error.code === 'HTTP_RESPONSE_TOO_LARGE' ||
            error.code === 'SSRF_BLOCKED' ||
            attempt === retries
          ) {
            throw error;
          }
          await waitBeforeRetry(RETRY_BASE_DELAY_MS * (attempt + 1));
        }
      }
    } finally {
      clearTimeout(deadlineTimer);
      signal?.removeEventListener('abort', abortFromCaller);
    }
  };

  return executeWithRetry();
};

/**
 * GET 请求
 * @param {string} url - 完整 URL
 * @param {Object} [options] - 同 request options（不含 data）
 * @returns {Promise<{status: number, data: any, headers: Object}>}
 */
const httpGet = (url, options = {}) => request('GET', url, options);

/**
 * POST 请求
 * @param {string} url - 完整 URL
 * @param {Object} [data] - 请求体
 * @param {Object} [options] - 同 request options（不含 data）
 * @returns {Promise<{status: number, data: any, headers: Object}>}
 */
const httpPost = (url, data, options = {}) => request('POST', url, { ...options, data });

module.exports = {
  request,
  httpGet,
  httpPost,
  DEFAULT_MAX_RESPONSE_BYTES,
  isPrivateOrReservedIp,
  isDisallowedHostname,
  assertSafeOutboundUrl,
  resolveSafeDnsLookup,
};
