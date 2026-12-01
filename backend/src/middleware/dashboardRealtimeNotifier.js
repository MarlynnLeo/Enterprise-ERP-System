const { getIO } = require('../socket');

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const DEFAULT_DEBOUNCE_MS = 300;
const READONLY_ACTION_SUFFIX_RE = /\/(?:search|query|preview|export|validate|check)\/?$/i;

const DASHBOARD_DOMAIN_RULES = [
  { prefix: '/api/inventory', domains: ['inventory', 'production', 'purchase', 'sales', 'finance'] },
  { prefix: '/api/production', domains: ['production', 'inventory', 'finance'] },
  { prefix: '/api/purchase', domains: ['purchase', 'inventory', 'finance'] },
  { prefix: '/api/sales', domains: ['sales', 'inventory', 'finance'] },
  { prefix: '/api/quality', domains: ['quality', 'production'] },
  { prefix: '/api/finance', domains: ['finance'] },
  { prefix: '/api/contracts', domains: ['finance', 'purchase', 'sales'] },
  {
    prefix: '/api/base-data',
    domains: ['inventory', 'production', 'purchase', 'sales', 'quality', 'finance'],
  },
  {
    prefix: '/api/ai-agent/mutations',
    domains: ['inventory', 'production', 'purchase', 'sales', 'quality', 'finance'],
  },
];

function getRequestPath(req) {
  return String(req?.originalUrl || req?.url || '').split('?')[0] || '/';
}

function resolveAffectedDashboardDomains(requestPath = '') {
  const normalizedPath = String(requestPath || '').trim().toLowerCase();
  if (!normalizedPath || READONLY_ACTION_SUFFIX_RE.test(normalizedPath)) {
    return [];
  }
  const matched = DASHBOARD_DOMAIN_RULES.find(
    (rule) => normalizedPath === rule.prefix || normalizedPath.startsWith(`${rule.prefix}/`)
  );
  return matched ? [...matched.domains] : [];
}

/**
 * 创建数据概览实时变更广播中间件。
 * 对所有成功的业务写请求按影响域合批防抖，通过 Socket.IO 广播 dataoverview:updated 事件。
 */
function createDashboardRealtimeNotifier({
  debounceMs = DEFAULT_DEBOUNCE_MS,
  getSocketServer = getIO,
} = {}) {
  const pendingDomains = new Set();
  let flushTimer = null;

  const clearPending = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingDomains.clear();
  };

  const flushPending = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingDomains.size === 0) return false;
    const domains = Array.from(pendingDomains);
    pendingDomains.clear();

    const io = typeof getSocketServer === 'function' ? getSocketServer() : null;
    if (!io || typeof io.emit !== 'function') return false;

    io.emit('dataoverview:updated', {
      domains,
      timestamp: Date.now(),
    });
    return true;
  };

  const scheduleDomains = (domains) => {
    if (!Array.isArray(domains) || domains.length === 0) return;
    domains.forEach((domain) => pendingDomains.add(domain));
    if (flushTimer) return;
    if (debounceMs <= 0) {
      flushPending();
      return;
    }
    flushTimer = setTimeout(() => {
      flushPending();
    }, debounceMs);
    flushTimer.unref?.();
  };

  const middleware = (req, res, next) => {
    if (!MUTATION_METHODS.has(req.method)) {
      return next();
    }
    const domains = resolveAffectedDashboardDomains(getRequestPath(req));
    if (domains.length === 0) {
      return next();
    }

    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 400) {
        scheduleDomains(domains);
      }
    });
    return next();
  };

  middleware.flushPending = flushPending;
  middleware.clearPending = clearPending;
  return middleware;
}

const dashboardRealtimeNotifier = createDashboardRealtimeNotifier();

module.exports = dashboardRealtimeNotifier;
module.exports.createDashboardRealtimeNotifier = createDashboardRealtimeNotifier;
module.exports.resolveAffectedDashboardDomains = resolveAffectedDashboardDomains;
