/**
 * KaconErpTools.js
 * @description 内置 Kacon Bot 8 大 ERP/MES 读写工具集与企业级权限/审计守卫
 * 安全边界：
 * - 查询类工具：联动 PermissionService 与 desensitizer 校验角色表级与价格列级权限，屏蔽系统内部凭证表
 * - 业务 API 写入工具：透传当前登录用户 JWT、真实客户端 IP、请求 ID 与取消信号，走 ERP 原生 RBAC 与业务审计
 * - 直接写 SQL 工具：仅限管理员 + 禁写核心安全/审计/法定总账表 + 界面二次确认 + 事务影响行数上限自动回滚 + AuditLogService 全量审计留痕
 */

const crypto = require('crypto');
const http = require('http');
const { pool } = require('../../config/db');
const { normalizeId } = require('../../utils/safeParseId');
const { operationError, payloadHash, parseStoredJson } = require('../../utils/operationIdentity');
const { resolvePriceViewCapabilities } = require('../../utils/desensitizer');
const PermissionService = require('../PermissionService');
const AuditLogService = require('../system/AuditLogService');
const {
  ErpSqlGuard,
  DEFAULT_MAX_WRITE_AFFECTED_ROWS,
  validateWriteQuery,
  stripTrailingSemicolons,
} = require('./ErpSqlGuard');

const WRITE_SQL_CONFIRM_TTL_MS = 15 * 60 * 1000;
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const CONCURRENCY_SAFE_TOOLS = new Set([
  'erp_get_current_user',
  'erp_query_production_plans',
  'erp_list_tables',
  'erp_describe_table',
  'erp_execute_readonly_sql',
]);

const ERP_SYSTEM_PROMPT = `你是 Kacon ERP / MES 企业级智能助手，已原生内置在 Kacon ERP 系统中，直接连接 MySQL 8.x 数据库（mes）与 ERP 后端业务接口。

工作原则（必须严格遵守）：
1. **数据必须真实查库，严禁编造或猜测数字**。凡是涉及物料、规格型号、BOM、库存、销售订单/出库/销售额、采购、生产计划/任务、工单、质检、设备异常、财务、人员的问题，必须直接调用工具查询真实数据。
2. **先探表再写 SQL，禁止凭空猜表名或字段名**：
   - 不确定表名时，先调用 \`erp_list_tables\`（支持英文表名或中文注释搜索，例如搜索 \`sales\`、\`销售\`、\`inventory\`、\`bom\`、\`material\`）。可同时并发查询多张候选表结构。
   - 写查询 SQL 前，调用 \`erp_describe_table\` 核对准确列名、类型与中文注释。
   - 使用 \`erp_execute_readonly_sql\` 执行安全的只读查询（严禁 \`SELECT *\` 或 \`t.*\`，必须显式列出字段；注意 MySQL 8.x 保留字如 \`rows\`、\`groups\`、\`rank\`、\`system\` 不可直接作未加反引号的别名，应改用 \`row_count\`、\`order_count\` 等；查询软删除表时注意 \`deleted_at IS NULL\` 及排除已取消/作废单据）。
   - 查型号（如 \`HRF-HD62YB MR\`）时，注意在 \`materials\` 的 \`specs\` / \`name\` / \`code\` 或销售明细表对应型号字段用模糊匹配与精确匹配核对，避免因为空格、横杠或别名漏查。
   - 若工具返回权限不足（例如当前非管理员员工无财务/单价查看权限），请如实告知用户权限限制，不要反复重试被拦截的敏感字段。
3. **业务写入优先走正式接口，直接写 SQL 仅限管理员且需确认**：
   - 新增物料优先使用 \`erp_create_material\`；其他标准业务写操作优先使用 \`erp_call_backend_api\`（会自动以当前登录员工的 JWT 执行完整 RBAC 权限与业务校验）。
   - 仅当没有合适业务接口且当前用户为管理员时，才可使用 \`erp_execute_write_sql\`（核心安全/权限/审计/总账凭证表严禁直写）：执行 \`UPDATE\` / \`DELETE\` 前必须先用 \`erp_execute_readonly_sql\` 查出受影响记录并告知用户，严禁使用 \`WHERE 1=1\` 等恒真条件；该工具会生成**待确认卡片**交由管理员在界面点击「确认执行」（单次默认超过 100 行会自动回滚保护）。
4. **回答专业清晰**：
   - 用简洁中文回复，金额统一保留两位小数并标注单位（如 ¥ / 元），数量标注单位，重要汇总优先使用 Markdown 表格呈现。
   - 若查询结果为空，说明已检索的表与条件，并给出可进一步排查的方向。`;

const OPENAI_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'erp_get_current_user',
      description:
        '读取当前已登录企业 ERP 员工的身份信息（ID、用户名、姓名、角色、部门、是否管理员及价格查看权限），用于确认当前操作人或权限范围。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_query_production_plans',
      description:
        '从 mes.production_plans 实时查询生产计划。支持按产品/计划单号关键词搜索、按状态过滤，或按产品分组汇总当前排产产品清单。',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description: '产品名称或计划编号关键词，例如 "脚踏开关"、"PP2612"。不传则不限关键字。',
          },
          status: {
            type: 'string',
            description:
              '计划状态过滤：draft、confirmed、preparing、material_issued、inspection、warehousing、completed、cancelled。',
          },
          groupByProduct: {
            type: 'boolean',
            description: '是否按产品名称分组统计排产批次数和总计划数量。',
          },
          limit: {
            type: 'integer',
            description: '最多返回的记录条数（1-100，默认 30）。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_list_tables',
      description:
        '检索当前用户有权限查看的 ERP/MES 数据库（mes）业务表列表（含英文表名、估算行数、中文表说明），支持按英文表名或中文业务关键词搜索。',
      parameters: {
        type: 'object',
        properties: {
          keyword: {
            type: 'string',
            description:
              '搜索关键词，如 "sales"、"销售"、"material"、"bom"、"inventory"、"purchase"、"production"。留空返回前 100 张表。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_describe_table',
      description:
        '读取指定 MES 业务表的字段名称、数据类型、可空性与中文列注释。在编写查询或写入 SQL 前调用以确保字段 100% 准确。',
      parameters: {
        type: 'object',
        properties: {
          tableName: {
            type: 'string',
            description: '目标表名，例如 "sales_orders"、"sales_order_items"、"materials"。',
          },
        },
        required: ['tableName'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_execute_readonly_sql',
      description:
        '在 MySQL 8.x 数据库（mes）上执行安全的只读 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN 查询（严禁 SELECT * 或 t.*，受当前用户角色与价格权限约束）。',
      parameters: {
        type: 'object',
        properties: {
          sql: {
            type: 'string',
            description: '只读 SQL 语句。必须显式列出查询字段（禁止 SELECT * 及 t.*），建议加 WHERE 和 LIMIT。',
          },
        },
        required: ['sql'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_create_material',
      description:
        '通过 ERP 正式业务接口 POST /api/base-data/materials 新增一条物料记录，自动使用当前登录用户权限并走完整业务校验。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '物料编码（必填，最多 50 字符）。' },
          name: { type: 'string', description: '物料名称（必填）。' },
          specs: { type: 'string', description: '规格型号。' },
          categoryId: { type: 'integer', description: '物料分类 ID (category_id)。' },
          unitId: { type: 'integer', description: '计量单位 ID (unit_id)。' },
          materialSourceId: { type: 'integer', description: '物料来源 ID (material_source_id)。' },
          safetyStock: { type: 'number', description: '安全库存数量。' },
          price: { type: 'number', description: '参考单价。' },
          remark: { type: 'string', description: '备注说明。' },
        },
        required: ['code', 'name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_call_backend_api',
      description:
        '以当前登录用户的 JWT 身份调用 ERP 后端 REST API（GET/POST/PUT/PATCH/DELETE），路径必须以 /api/ 开头，完整受 ERP RBAC 权限校验保护。',
      parameters: {
        type: 'object',
        properties: {
          method: {
            type: 'string',
            enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
            description: 'HTTP 请求方法。',
          },
          path: {
            type: 'string',
            description: '以 /api/ 开头的后端接口路径，例如 "/api/base-data/materials"。',
          },
          body: {
            type: 'object',
            description: 'POST/PUT/PATCH 请求的 JSON 请求体。',
          },
        },
        required: ['method', 'path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'erp_execute_write_sql',
      description:
        '提交一条受控 DML 写 SQL（INSERT / UPDATE / DELETE / REPLACE）等待管理员在页面点击「确认执行」。仅限管理员；严禁 DDL 与核心安全/总账表；UPDATE/DELETE 必须带非恒真顶层 WHERE 条件且须先查明影响范围。',
      parameters: {
        type: 'object',
        properties: {
          sql: {
            type: 'string',
            description: 'DML 写入 SQL 语句。UPDATE / DELETE 必须带明确的业务 WHERE 条件（禁止 WHERE 1=1）。',
          },
          reason: {
            type: 'string',
            description: '本次数据修改的业务原因说明（审计与确认卡片展示用）。',
          },
          affectedSummary: {
            type: 'string',
            description: '根据前置只读查询得出的影响范围摘要（如受影响单号与记录数）。',
          },
          maxAffectedRows: {
            type: 'integer',
            description: '可选：单次允许修改的最大行数阈值（1-500，默认 100；超出将自动事务回滚）。',
          },
        },
        required: ['sql', 'reason'],
      },
    },
  },
];

function presentToolCall(name, args = {}) {
  switch (name) {
    case 'erp_get_current_user':
      return { title: '读取当前 ERP 登录员工信息', kind: 'read' };
    case 'erp_query_production_plans':
      return {
        title: args.keyword
          ? `查询生产计划：${String(args.keyword).slice(0, 40)}`
          : args.groupByProduct
            ? '汇总排产产品清单'
            : '查询最新生产计划',
        kind: 'search',
      };
    case 'erp_list_tables':
      return {
        title: args.keyword
          ? `检索业务表：${String(args.keyword).slice(0, 40)}`
          : '列出 MES 业务表清单',
        kind: 'search',
      };
    case 'erp_describe_table':
      return {
        title: `读取表结构：${String(args.tableName || '').slice(0, 50)}`,
        kind: 'read',
      };
    case 'erp_execute_readonly_sql':
      return { title: '执行只读 SQL 查询', kind: 'read' };
    case 'erp_create_material':
      return {
        title: `新增物料：${String(args.name || '')} (${String(args.code || '')})`.slice(0, 64),
        kind: 'edit',
      };
    case 'erp_call_backend_api':
      return {
        title: `调用 ERP 接口：${String(args.method || 'GET').toUpperCase()} ${String(args.path || '').slice(0, 60)}`,
        kind: String(args.method || 'GET').toUpperCase() === 'GET' ? 'fetch' : 'edit',
      };
    case 'erp_execute_write_sql':
      return {
        title: `生成写 SQL 确认单：${String(args.reason || '数据写入').slice(0, 48)}`,
        kind: 'edit',
      };
    default:
      return { title: `调用工具：${name}`, kind: 'read' };
  }
}

function getRequestUserId(req) {
  const id = normalizeId(req?.user?.id ?? req?.user?.userId);
  if (id === null) throw operationError('请先登录', 401, 'UNAUTHORIZED');
  return id;
}

function extractClientIp(req) {
  const xff = req?.headers?.['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim().slice(0, 64);
  }
  const realIp = req?.headers?.['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim().slice(0, 64);
  }
  return String(req?.ip || req?.socket?.remoteAddress || '127.0.0.1').slice(0, 64);
}

async function resolveAccessContext(req, dbPool = pool) {
  if (req && req._aiAccessContext) return req._aiAccessContext;
  const userId = getRequestUserId(req);
  const isAdmin = Boolean(await PermissionService.isAdmin(userId, dbPool));
  let permissions = Array.isArray(req?.userPermissions) ? req.userPermissions : null;

  if (!isAdmin && !permissions) {
    if (typeof PermissionService.getUserPermissions === 'function') {
      permissions = (await PermissionService.getUserPermissions(userId)) || [];
    } else if (typeof PermissionService.getUserRolePermissions === 'function') {
      permissions = (await PermissionService.getUserRolePermissions(userId, dbPool)) || [];
    } else {
      permissions = [];
    }
  }

  const priceCapabilities = isAdmin
    ? { all: true, sales: true, purchase: true, general: true }
    : resolvePriceViewCapabilities(permissions || []);

  const ctx = {
    userId,
    isAdmin,
    permissions: isAdmin ? ['*'] : permissions || [],
    priceCapabilities,
  };
  if (req && typeof req === 'object') {
    req._aiAccessContext = ctx;
  }
  return ctx;
}

function extractCallerBearerToken(req) {
  const authHeader = req?.headers?.authorization || req?.headers?.Authorization;
  if (typeof authHeader === 'string' && /^Bearer\s+\S+/i.test(authHeader.trim())) {
    return authHeader.trim();
  }
  const cookieToken = req?.cookies?.accessToken;
  if (typeof cookieToken === 'string' && cookieToken.trim()) {
    return `Bearer ${cookieToken.trim()}`;
  }
  const rawCookie = req?.headers?.cookie;
  if (typeof rawCookie === 'string') {
    const match = /(?:^|;\s*)accessToken=([^;]+)/i.exec(rawCookie);
    if (match?.[1]) {
      return `Bearer ${decodeURIComponent(match[1])}`;
    }
  }
  return null;
}

function validateInternalApiPath(rawPath) {
  if (typeof rawPath !== 'string') {
    throw operationError('API 路径必须为字符串', 400, 'VALIDATION_ERROR');
  }
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/api/') || trimmed.startsWith('//') || /^\/api\/ai-agent\b/i.test(trimmed)) {
    throw operationError(
      '仅允许调用以 /api/ 开头的 ERP 业务接口，且不允许递归调用 /api/ai-agent',
      400,
      'VALIDATION_ERROR'
    );
  }
  if (/[\r\n\0]/.test(trimmed) || trimmed.includes('..')) {
    throw operationError('API 路径包含非法字符', 400, 'VALIDATION_ERROR');
  }
  return trimmed;
}

function callInternalErpApi(req, method, rawPath, body, options = {}) {
  const { signal } = options;
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('请求已取消'), { code: 'ABORT_ERR', name: 'AbortError' }));
  }

  const normalizedMethod = String(method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(normalizedMethod)) {
    return Promise.reject(
      operationError(`不支持的 HTTP 方法: ${normalizedMethod}`, 400, 'VALIDATION_ERROR')
    );
  }
  const path = validateInternalApiPath(rawPath);
  const bearer = extractCallerBearerToken(req);
  if (!bearer) {
    return Promise.reject(
      operationError('未检测到当前登录用户的有效令牌，无法调用 ERP 业务接口', 401, 'UNAUTHORIZED')
    );
  }

  const port = Number(process.env.PORT) || 8080;
  const headers = {
    Authorization: bearer,
    Accept: 'application/json',
    'X-Forwarded-For': extractClientIp(req),
  };

  const requestId = req?.headers?.['x-request-id'];
  if (typeof requestId === 'string' && requestId.trim() && !/[\r\n]/.test(requestId)) {
    headers['X-Request-Id'] = requestId.trim().slice(0, 128);
  }
  const userAgent = req?.headers?.['user-agent'];
  if (typeof userAgent === 'string' && userAgent.trim() && !/[\r\n]/.test(userAgent)) {
    headers['User-Agent'] = userAgent.trim().slice(0, 256);
  }
  const dataYear = req?.headers?.['x-data-year'];
  if (typeof dataYear === 'string' && /^\d{4}$/.test(dataYear.trim())) {
    headers['X-Data-Year'] = dataYear.trim();
  }

  let payloadText = null;
  if (body !== undefined && !['GET', 'HEAD'].includes(normalizedMethod)) {
    payloadText = typeof body === 'string' ? body : JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payloadText, 'utf8');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      fn(val);
    };

    const request = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: normalizedMethod,
        headers,
        timeout: 15000,
      },
      (response) => {
        const chunks = [];
        let totalBytes = 0;
        const maxBytes = 512 * 1024;
        response.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes <= maxBytes) chunks.push(chunk);
        });
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = text;
          try {
            parsed = text ? JSON.parse(text) : {};
          } catch {
            // keep text
          }
          finish(resolve, { status: response.statusCode || 500, data: parsed });
        });
      }
    );

    const onAbort = () => {
      const abortErr = Object.assign(new Error('请求已取消'), { code: 'ABORT_ERR', name: 'AbortError' });
      request.destroy(abortErr);
      finish(reject, abortErr);
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    request.on('timeout', () => {
      request.destroy(new Error(`调用内部 ERP 接口超时 (${path})`));
    });
    request.on('error', (err) => {
      if (err?.code === 'ABORT_ERR') {
        finish(reject, err);
        return;
      }
      finish(reject, new Error(`调用 ERP 接口失败 (${path}): ${err.message}`));
    });
    if (payloadText !== null) request.write(payloadText);
    request.end();
  });
}

async function createPendingWriteSqlOperation({
  sql,
  reason,
  affectedSummary,
  maxAffectedRows,
  req,
  dbPool = pool,
}) {
  const userId = getRequestUserId(req);
  const isAdmin = await PermissionService.isAdmin(userId, dbPool);
  if (!isAdmin) {
    return {
      ok: false,
      error:
        '安全策略拦截：直接写 SQL（erp_execute_write_sql）仅限管理员账号操作。普通员工请使用 erp_create_material 或 erp_call_backend_api 走业务权限接口。',
    };
  }

  const check = validateWriteQuery(sql);
  if (!check.valid || !check.operation) {
    return { ok: false, error: check.reason || '写 SQL 未通过安全护栏校验' };
  }

  const safeRowCap =
    Number.isInteger(maxAffectedRows) && maxAffectedRows >= 1 && maxAffectedRows <= 500
      ? maxAffectedRows
      : DEFAULT_MAX_WRITE_AFFECTED_ROWS;

  const cleanSql = stripTrailingSemicolons(sql);
  const cleanReason = String(reason || '').trim().slice(0, 300) || '管理员受控 SQL 写入';
  const cleanSummary = String(affectedSummary || '').trim().slice(0, 500);
  const operationId = crypto.randomUUID();
  const confirmationToken = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + WRITE_SQL_CONFIRM_TTL_MS);

  const argsPayload = {
    sql: cleanSql,
    operation: check.operation,
    targetTable: check.targetTable || null,
    reason: cleanReason,
    affectedSummary: cleanSummary,
    maxAffectedRows: safeRowCap,
  };
  const previewPayload = {
    type: 'write_sql_confirmation',
    operationId,
    operation: check.operation,
    targetTable: check.targetTable || null,
    sql: cleanSql,
    reason: cleanReason,
    affectedSummary: cleanSummary,
    maxAffectedRows: safeRowCap,
    requiresDeleteWarning: check.operation === 'DELETE',
    expiresAt: expiresAt.toISOString(),
  };

  await dbPool.query(
    `INSERT INTO ai_operations (
      id, user_id, auth_version, scope_hash, tool_name,
      args_json, snapshot_json, snapshot_hash, preview_json,
      confirmation_token, status, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [
      operationId,
      userId,
      'admin:v2',
      payloadHash({ userId, role: 'admin' }),
      'erp_execute_write_sql',
      JSON.stringify(argsPayload),
      JSON.stringify({ sql: cleanSql, operation: check.operation, targetTable: check.targetTable }),
      payloadHash({ sql: cleanSql, operation: check.operation }),
      JSON.stringify(previewPayload),
      confirmationToken,
      expiresAt,
    ]
  );

  return {
    ok: true,
    pendingConfirmation: true,
    pendingOperation: {
      operationId,
      confirmationToken,
      toolName: 'erp_execute_write_sql',
      operation: check.operation,
      targetTable: check.targetTable || null,
      sql: cleanSql,
      reason: cleanReason,
      affectedSummary: cleanSummary,
      maxAffectedRows: safeRowCap,
      requiresDeleteWarning: check.operation === 'DELETE',
      status: 'pending',
      expiresAt: expiresAt.toISOString(),
    },
    message:
      '已生成待管理员确认的 SQL 执行卡片（尚未写入数据库），请在对话框确认卡片中核对 SQL 与影响范围后点击「确认执行」。',
  };
}

function tokensEqual(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function writeOperationAuditLog({ req, userId, operationId, args, result, finalStatus }) {
  try {
    await AuditLogService.log({
      request_id: req?.headers?.['x-request-id'] || operationId,
      operator_id: userId,
      operator_name: req?.user?.username || req?.user?.realName || `user:${userId}`,
      module: 'AI_AGENT',
      action: `AI_SQL_${result.operation || args.operation || 'WRITE'}`,
      method: req?.method || 'POST',
      path: req?.originalUrl || `/api/ai-agent/operations/${operationId}/confirm`,
      target_table: result.targetTable || args.targetTable || 'mes',
      target_id: operationId,
      new_payload: {
        operationId,
        status: finalStatus,
        operation: result.operation || args.operation,
        targetTable: result.targetTable || args.targetTable || null,
        reason: args.reason || '',
        affectedSummary: args.affectedSummary || '',
        sql: args.sql,
        affectedRows: result.affectedRows ?? 0,
        insertId: result.insertId ?? null,
        rolledBack: Boolean(result.rolledBack),
        error: result.ok ? null : result.error,
      },
      ip_address: extractClientIp(req),
      user_agent: req?.headers?.['user-agent'] || null,
      response_status: result.ok ? 200 : 400,
    });
  } catch {
    // AuditLogService 内部已有本地 ndjson 兜底，此处不覆盖原始业务回执
  }
}

async function confirmWriteSqlOperation(operationId, confirmationToken, req, dbPool = pool) {
  if (!UUID_PATTERN.test(String(operationId || ''))) {
    throw operationError('操作单号格式无效', 400, 'VALIDATION_ERROR');
  }
  const userId = getRequestUserId(req);
  const isAdmin = await PermissionService.isAdmin(userId, dbPool);
  if (!isAdmin) {
    throw operationError('仅管理员账号可确认执行直接写 SQL 操作', 403, 'FORBIDDEN');
  }

  const [rows] = await dbPool.query(
    `SELECT id, user_id, tool_name, args_json, preview_json, confirmation_token, status, response_json, expires_at, completed_at
     FROM ai_operations WHERE id = ? LIMIT 1`,
    [operationId]
  );
  const op = rows?.[0];
  if (!op || Number(op.user_id) !== userId) {
    throw operationError('未找到该待确认操作单或无权访问', 404, 'NOT_FOUND');
  }
  if (op.tool_name !== 'erp_execute_write_sql') {
    throw operationError('该操作单不支持此确认流程', 400, 'VALIDATION_ERROR');
  }
  if (!tokensEqual(op.confirmation_token, String(confirmationToken || ''))) {
    throw operationError('确认凭据无效，请刷新页面后重试', 403, 'INVALID_CONFIRMATION_TOKEN');
  }

  if (op.status === 'completed') {
    return parseStoredJson(op.response_json) || { operationId, status: 'completed' };
  }
  if (op.status === 'cancelled') {
    throw operationError('该写 SQL 操作已取消，无法再次执行', 409, 'OPERATION_CANCELLED');
  }
  if (op.status !== 'pending') {
    throw operationError('该操作正在执行中或状态已变更，请勿重复提交', 409, 'OPERATION_IN_PROGRESS');
  }
  if (op.expires_at && new Date(op.expires_at).getTime() < Date.now()) {
    await dbPool.query(
      `UPDATE ai_operations SET status = 'expired', completed_at = NOW() WHERE id = ? AND status = 'pending'`,
      [operationId]
    );
    throw operationError('确认单已过期（超过 15 分钟），请重新向 AI 发起操作', 409, 'OPERATION_EXPIRED');
  }

  const [claim] = await dbPool.query(
    `UPDATE ai_operations SET status = 'executing' WHERE id = ? AND user_id = ? AND status = 'pending'`,
    [operationId, userId]
  );
  if (!claim?.affectedRows) {
    throw operationError('该操作已被处理，请勿重复点击', 409, 'OPERATION_ALREADY_CLAIMED');
  }

  const args = parseStoredJson(op.args_json) || {};
  const result = await ErpSqlGuard.executeWriteQuery(args.sql, dbPool, {
    maxAffectedRows: args.maxAffectedRows || DEFAULT_MAX_WRITE_AFFECTED_ROWS,
  });
  const finalStatus = result.ok ? 'completed' : 'failed';
  const receipt = {
    operationId,
    status: finalStatus,
    operation: result.operation || args.operation,
    targetTable: result.targetTable || args.targetTable || null,
    sql: args.sql,
    reason: args.reason || '',
    affectedRows: result.affectedRows ?? 0,
    insertId: result.insertId ?? null,
    changedRows: result.changedRows ?? null,
    rolledBack: Boolean(result.rolledBack),
    executionTimeMs: result.executionTimeMs ?? 0,
    error: result.ok ? null : result.error,
    completedAt: new Date().toISOString(),
  };

  await dbPool.query(
    `UPDATE ai_operations SET status = ?, response_json = ?, completed_at = NOW() WHERE id = ?`,
    [finalStatus, JSON.stringify(receipt), operationId]
  );

  await writeOperationAuditLog({
    req,
    userId,
    operationId,
    args,
    result,
    finalStatus,
  });

  if (!result.ok) {
    throw operationError(result.error || '写 SQL 执行失败', 400, 'SQL_WRITE_FAILED');
  }
  return receipt;
}

async function cancelWriteSqlOperation(operationId, req, dbPool = pool) {
  if (!UUID_PATTERN.test(String(operationId || ''))) {
    throw operationError('操作单号格式无效', 400, 'VALIDATION_ERROR');
  }
  const userId = getRequestUserId(req);
  const [rows] = await dbPool.query(
    `SELECT id, user_id, status FROM ai_operations WHERE id = ? LIMIT 1`,
    [operationId]
  );
  const op = rows?.[0];
  if (!op || Number(op.user_id) !== userId) {
    throw operationError('未找到该待确认操作单', 404, 'NOT_FOUND');
  }
  if (op.status === 'cancelled') {
    return { operationId, status: 'cancelled' };
  }
  if (op.status !== 'pending') {
    throw operationError('仅待确认状态的操作可取消', 409, 'OPERATION_NOT_PENDING');
  }
  const receipt = { operationId, status: 'cancelled', completedAt: new Date().toISOString() };
  await dbPool.query(
    `UPDATE ai_operations SET status = 'cancelled', response_json = ?, completed_at = NOW() WHERE id = ? AND status = 'pending'`,
    [JSON.stringify(receipt), operationId]
  );
  return receipt;
}

async function getWriteSqlOperation(operationId, req, dbPool = pool) {
  if (!UUID_PATTERN.test(String(operationId || ''))) {
    throw operationError('操作单号格式无效', 400, 'VALIDATION_ERROR');
  }
  const userId = getRequestUserId(req);
  const [rows] = await dbPool.query(
    `SELECT id, user_id, tool_name, preview_json, status, response_json, expires_at, completed_at
     FROM ai_operations WHERE id = ? LIMIT 1`,
    [operationId]
  );
  const op = rows?.[0];
  if (!op || Number(op.user_id) !== userId) {
    throw operationError('未找到该操作记录', 404, 'NOT_FOUND');
  }
  return {
    operationId: op.id,
    toolName: op.tool_name,
    status: op.status,
    preview: parseStoredJson(op.preview_json),
    result: parseStoredJson(op.response_json),
    expiresAt: op.expires_at,
    completedAt: op.completed_at,
  };
}

async function executeTool(name, rawArgs = {}, context = {}) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  const { req, signal, dbPool = pool, internalApiCaller = callInternalErpApi } = context;

  switch (name) {
    case 'erp_get_current_user': {
      const accessCtx = await resolveAccessContext(req, dbPool);
      const [rows] = await dbPool.query(
        'SELECT id, employee_no, username, real_name, email, role, department, position FROM users WHERE id = ? LIMIT 1',
        [accessCtx.userId]
      );
      const userRow = rows?.[0] || {};
      return {
        ok: true,
        authenticated: true,
        user: {
          id: accessCtx.userId,
          employeeNo: userRow.employee_no || null,
          username: userRow.username || req?.user?.username || null,
          realName: userRow.real_name || req?.user?.realName || null,
          role: userRow.role || req?.user?.role || null,
          department: userRow.department || null,
          position: userRow.position || null,
          email: userRow.email || null,
          isAdmin: accessCtx.isAdmin,
          priceCapabilities: accessCtx.priceCapabilities,
        },
      };
    }

    case 'erp_query_production_plans':
      return ErpSqlGuard.queryProductionPlans(args, dbPool);

    case 'erp_list_tables': {
      const accessCtx = await resolveAccessContext(req, dbPool);
      return ErpSqlGuard.getTables(args.keyword, dbPool, accessCtx);
    }

    case 'erp_describe_table': {
      const accessCtx = await resolveAccessContext(req, dbPool);
      return ErpSqlGuard.describeTable(args.tableName, dbPool, accessCtx);
    }

    case 'erp_execute_readonly_sql': {
      const accessCtx = await resolveAccessContext(req, dbPool);
      return ErpSqlGuard.executeSafeQuery(args.sql, dbPool, accessCtx);
    }

    case 'erp_create_material': {
      if (!args.code || !args.name) {
        return { ok: false, error: '新增物料必须提供 code（物料编码）和 name（物料名称）' };
      }
      const payload = {
        code: String(args.code).trim(),
        name: String(args.name).trim(),
        status: 1,
      };
      if (args.specs !== undefined) payload.specs = args.specs;
      if (args.categoryId !== undefined) payload.category_id = args.categoryId;
      if (args.unitId !== undefined) payload.unit_id = args.unitId;
      if (args.materialSourceId !== undefined) payload.material_source_id = args.materialSourceId;
      if (args.safetyStock !== undefined) payload.safety_stock = args.safetyStock;
      if (args.price !== undefined) payload.price = args.price;
      if (args.remark !== undefined) payload.remark = args.remark;

      const res = await internalApiCaller(req, 'POST', '/api/base-data/materials', payload, {
        signal,
      });
      if (res.status < 200 || res.status >= 300) {
        const msg = res.data?.message || res.data?.error || `HTTP ${res.status}`;
        return { ok: false, status: res.status, error: `新增物料失败 (HTTP ${res.status}): ${msg}` };
      }
      return { ok: true, status: res.status, material: res.data?.data ?? res.data };
    }

    case 'erp_call_backend_api': {
      const res = await internalApiCaller(req, args.method, args.path, args.body, { signal });
      if (res.status < 200 || res.status >= 300) {
        const msg = res.data?.message || res.data?.error || `HTTP ${res.status}`;
        return { ok: false, status: res.status, error: `ERP API 错误 (HTTP ${res.status}): ${msg}` };
      }
      return { ok: true, status: res.status, response: res.data };
    }

    case 'erp_execute_write_sql':
      return createPendingWriteSqlOperation({
        sql: args.sql,
        reason: args.reason,
        affectedSummary: args.affectedSummary,
        maxAffectedRows: args.maxAffectedRows,
        req,
        dbPool,
      });

    default:
      return { ok: false, error: `未知工具: ${name}` };
  }
}

module.exports = {
  ERP_SYSTEM_PROMPT,
  OPENAI_TOOLS,
  CONCURRENCY_SAFE_TOOLS,
  presentToolCall,
  resolveAccessContext,
  executeTool,
  validateInternalApiPath,
  callInternalErpApi,
  confirmWriteSqlOperation,
  cancelWriteSqlOperation,
  getWriteSqlOperation,
};
