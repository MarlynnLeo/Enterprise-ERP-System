/**
 * 安全配置
 * @description 系统安全相关配置
 * @author 系统
 * @date 2025-08-28
 */

const {
  ATTACHMENT_MAX_SIZE,
  ATTACHMENT_MIME_TYPES,
  ATTACHMENT_EXTENSIONS,
} = require('./fileUploadPolicy');

// 密码策略配置
const PASSWORD_POLICY = {
  minLength: 1,
  maxLength: 128,
  maxBcryptBytes: 72,
  minUniqueChars: 1,
  requireUppercase: false,
  requireLowercase: false,
  requireNumbers: false,
  requireSpecialChars: false,
  specialChars: '!@#$%^&*()_+-=[]{}|;:,.<>?',
  maxAttempts: 5, // 最大登录尝试次数（超过后锁定账户）
  lockoutDuration: 15 * 60 * 1000, // 锁定时间（毫秒）
  passwordHistory: 0, // 已关闭历史密码重复限制（与 PasswordSecurity 运行策略保持一致）
  passwordExpiryDays: 0, // 已关闭密码过期策略（与 PasswordSecurity 运行策略保持一致）
};

// JWT 配置
const JWT_CONFIG = {
  accessTokenExpiry: '2h', // 访问令牌过期时间（2小时）
  refreshTokenExpiry: '7d', // 刷新令牌过期时间
  issuer: 'erp-system',
  audience: 'erp-users',
  algorithm: 'HS256',
};

// 会话配置
const SESSION_CONFIG = {
  maxAge: 24 * 60 * 60 * 1000, // 24小时
  secure: process.env.NODE_ENV === 'production', // 生产环境使用 HTTPS
  httpOnly: true,
  sameSite: 'lax',
};

// 速率限制配置
const RATE_LIMIT_CONFIG = {
  // 全局限制 - 从环境变量读取，支持批量操作场景
  global: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000, // 默认15分钟
    max: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 10000, // 每用户限制；匿名请求按 IP 计数，可由部署环境覆盖
    message: {
      success: false,
      message: '请求过于频繁，请稍后再试',
      code: 'RATE_LIMIT_EXCEEDED',
    },
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => {
      // 跳过健康检查端点（含根路径别名）
      return (
        req.path === '/api/ping' ||
        req.path === '/api/health' ||
        req.path === '/ping' ||
        req.path === '/health'
      );
    },
  },

  // 登录限制 - 防止暴力破解
  login: {
    windowMs: 15 * 60 * 1000, // 15分钟
    max: 20, // 15分钟内最多20次登录尝试
    message: {
      success: false,
      message: '登录尝试次数过多，请15分钟后再试',
      code: 'AUTH_RATE_LIMIT_EXCEEDED',
    },
    skipSuccessfulRequests: true,
  },

  // Model requests have a separate per-user budget from ordinary ERP requests.
  ai: {
    windowMs: 60 * 1000,
    max: Math.max(1, Number.parseInt(process.env.AI_RATE_LIMIT_MAX_REQUESTS, 10) || 12),
    message: {
      success: false,
      message: 'AI 请求过于频繁，请稍后再试',
      code: 'AI_RATE_LIMIT_EXCEEDED',
    },
  },

  // 可疑活动检测配置（高级安全功能）
  suspiciousActivity: {
    enabled: process.env.ENABLE_SUSPICIOUS_ACTIVITY_DETECTION !== 'false',
    timeWindow: 60000, // 1分钟
    maxRequestsExternal: 200, // 外网IP每分钟最大请求数
    maxRequestsInternal: 1000, // 内网IP每分钟最大请求数
    maxWarnings: 3, // 最大警告次数后加入黑名单
    skipInDevelopment: true, // 开发环境跳过检查
  },

  // 文件上传限制
  upload: {
    windowMs: 60 * 60 * 1000, // 1小时
    max: 50, // 每个IP每小时最多50次上传
  },
};

// 文件上传安全配置
const FILE_UPLOAD_CONFIG = {
  maxFileSize: ATTACHMENT_MAX_SIZE,
  maxFiles: 10, // 最多10个文件
  allowedMimeTypes: [...ATTACHMENT_MIME_TYPES],
  allowedExtensions: [...ATTACHMENT_EXTENSIONS],
  uploadPath: './uploads/',
  tempPath: './temp/',
};

// 内容安全策略
// 生产与本地 PC nginx 均禁止 'unsafe-eval'（vue-i18n / 打印模板已使用 CSP-safe 实现）。
// 仅 NODE_ENV=development 且显式 ALLOW_CSP_UNSAFE_EVAL=true 时才放行 eval（例如某些调试工具）。
const allowUnsafeEval =
  process.env.NODE_ENV === 'development' && process.env.ALLOW_CSP_UNSAFE_EVAL === 'true';
const CSP_CONFIG = {
  directives: {
    defaultSrc: ["'self'"],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    scriptSrc: allowUnsafeEval ? ["'self'", "'unsafe-eval'"] : ["'self'"],
    imgSrc: ["'self'", 'data:', 'https:', 'blob:'],
    connectSrc: ["'self'", 'ws:', 'wss:'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com'],
    objectSrc: ["'none'"],
    mediaSrc: ["'self'"],
    frameSrc: ["'none'"],
    baseUri: ["'self'"],
    formAction: ["'self'"],
  },
  reportOnly: process.env.NODE_ENV === 'development',
};

// 安全头配置
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  // Applied per-request in app.js for HTTPS only
  // 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

// 输入验证配置
const INPUT_VALIDATION = {
  // 字符串长度限制
  maxStringLength: 1000,
  maxTextLength: 10000,

  // 数字范围限制
  maxInteger: Number.MAX_SAFE_INTEGER,
  minInteger: Number.MIN_SAFE_INTEGER,

  // 数组长度限制
  maxArrayLength: 1000,

  // 对象深度限制
  maxObjectDepth: 10,

  // 禁止的字符

  forbiddenChars: ['<script', '</script>', 'javascript:', 'vbscript:', 'onload=', 'onerror='],
};

// 审计日志配置
const AUDIT_CONFIG = {
  enabled: true,
  logLevel: 'info',
  includeRequestBody: false, // 不记录请求体以保护敏感信息
  includeResponseBody: false,
  sensitiveFields: ['password', 'token', 'secret', 'key', 'auth'],
  retentionDays: 90,
};

// 加密配置
const ENCRYPTION_CONFIG = {
  algorithm: 'aes-256-gcm',
  keyLength: 32,
  ivLength: 16,
  tagLength: 16,
  saltRounds: 12, // bcrypt 盐轮数
};

module.exports = {
  PASSWORD_POLICY,
  JWT_CONFIG,
  SESSION_CONFIG,
  RATE_LIMIT_CONFIG,
  FILE_UPLOAD_CONFIG,
  CSP_CONFIG,
  SECURITY_HEADERS,
  INPUT_VALIDATION,
  AUDIT_CONFIG,
  ENCRYPTION_CONFIG,
};
