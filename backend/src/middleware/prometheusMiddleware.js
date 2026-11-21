/**
 * Prometheus 监控中间件
 * @description 自动记录 HTTP 请求指标，并限制路由标签基数防止公网 404 扫描引发 OOM
 * @date 2025-12-30
 */

const prometheusService = require('../services/monitoring/PrometheusService');

const STATIC_BOUNDED_ROUTES = new Set([
  '/',
  '/api',
  '/ping',
  '/api/ping',
  '/health',
  '/api/health',
  '/metrics',
  '/csrf-token',
  '/api/csrf-token',
  '/favicon.ico',
  '/robots.txt',
]);

/**
 * 归一化路由标签：
 * 1. 优先使用 Express 路由匹配模板（req.baseUrl + req.route.path），确保基数严格有界；
 * 2. 对未命中路由的 404 扫描统一折叠为 __unmatched__，防止任意随机路径撑爆指标内存；
 * 3. 对静态资源与少量已知系统路径收敛为固定模板，其余未匹配路径归入 __other__。
 */
const normalizeRouteLabel = (req, statusCode = 200) => {
  if (req?.route?.path !== undefined && req.route.path !== null) {
    const routePath = Array.isArray(req.route.path)
      ? String(req.route.path[0] || '')
      : String(req.route.path);
    const baseUrl = String(req.baseUrl || '').replace(/\/+$/, '');
    const normalizedRoutePath =
      routePath === '/' ? (baseUrl ? '' : '/') : routePath.startsWith('/') ? routePath : `/${routePath}`;
    return `${baseUrl}${normalizedRoutePath}` || '/';
  }

  const rawPath = String(req?.originalUrl || req?.url || req?.path || '').split('?')[0];
  if (STATIC_BOUNDED_ROUTES.has(rawPath)) {
    return rawPath;
  }
  if (rawPath.startsWith('/uploads/')) {
    return '/uploads/*';
  }
  if (rawPath.startsWith('/api-docs')) {
    return '/api-docs/*';
  }
  if (Number(statusCode) === 404) {
    return '__unmatched__';
  }
  return '__other__';
};

/**
 * Prometheus 监控中间件
 * 记录每个 HTTP 请求的指标
 */
const prometheusMiddleware = (req, res, next) => {
  const startTime = Date.now();

  // 监听响应完成事件（此时 Express 已完成路由匹配，req.route 已就绪）
  res.on('finish', () => {
    const duration = (Date.now() - startTime) / 1000; // 转换为秒
    const method = req.method;
    const statusCode = res.statusCode;
    const route = normalizeRouteLabel(req, statusCode);

    // 记录 HTTP 请求指标
    prometheusService.recordHttpRequest(method, route, statusCode, duration);

    // 如果是错误响应，记录错误指标
    if (statusCode >= 400) {
      const errorType = statusCode >= 500 ? 'server_error' : 'client_error';
      const errorCode = statusCode.toString();
      prometheusService.recordError(errorType, errorCode);
    }
  });

  next();
};

prometheusMiddleware.normalizeRouteLabel = normalizeRouteLabel;

module.exports = prometheusMiddleware;
