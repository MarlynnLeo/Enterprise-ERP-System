/**
 * ErpSqlGuard.js
 * @description Kacon ERP/MES MySQL 8.x 企业级安全查询与受控写入护栏引擎
 * 安全能力：
 * 1. 词法级字符串/注释剥离（覆盖 '...'、"..."、反斜杠转义、-- 行注释、# 行注释、/* *\/ 块注释）
 * 2. 只读护栏：禁止 SELECT * 及 alias.*、多语句、写操作/DDL、阻塞函数（SLEEP/BENCHMARK/GET_LOCK）；支持连接级 READ ONLY 事务与 MAX_EXECUTION_TIME 超时
 * 3. 表级与列级权限隔离：屏蔽系统凭证/密钥/会话内部表；按登录用户角色与价格权限（desensitizer）拦截财务/薪资表及单价金额敏感列，并对返回结果做二次脱敏
 * 4. 写入护栏：严禁核心安全/审计/总账法定表直写，拦截 WHERE 1=1 等恒真条件，并在事务内执行影响行数上限熔断自动回滚
 */

const { pool } = require('../../config/db');
const {
  SALES_PRICE_FIELDS,
  PURCHASE_COST_FIELDS,
  SENSITIVE_FIELDS,
  desensitizeData,
} = require('../../utils/desensitizer');

const MAX_READ_ROWS = 100;
const DEFAULT_READ_LIMIT = 50;
const DEFAULT_MAX_WRITE_AFFECTED_ROWS = 100;
const READ_QUERY_MAX_EXECUTION_MS = 8000;

// 任何角色均禁止通过 AI SQL 直接读取的系统内部凭证/会话/配置表
const RESTRICTED_READ_TABLES = new Set([
  'ai_operations',
  'ai_chat_messages',
  'ai_chat_timelines',
  'system_settings',
  'user_sessions',
  'refresh_tokens',
  'password_resets',
  'login_attempts',
  'business_operation_requests',
  'sys_failed_jobs',
  'knex_migrations',
  'knex_migrations_lock',
]);

// 仅管理员或具备完整财务/价格权限可查询的财务、成本与薪资敏感表模式
const FINANCE_AND_HR_SENSITIVE_TABLE_PATTERNS = [
  /^gl_/i,
  /^ap_/i,
  /^ar_/i,
  /^bank_/i,
  /^cash_/i,
  /^finance_/i,
  /^budget/i,
  /^cost_/i,
  /^actual_costs$/i,
  /^tax_/i,
  /^vat_/i,
  /salary|salaries|payroll|wage/i,
];

// 即使管理员也严禁通过 AI 直接写 SQL 篡改的安全、审计、迁移与法定账务表
const PROTECTED_WRITE_TABLES = new Set([
  ...RESTRICTED_READ_TABLES,
  'users',
  'roles',
  'permissions',
  'role_permissions',
  'user_roles',
  'menus',
  'role_menus',
  'audit_logs',
  'gl_entries',
  'gl_entry_items',
  'gl_periods',
  'gl_opening_balances',
  'inventory_ledger',
  'inventory_stock_balances',
]);

// 严禁在任何 SQL 中读取的凭证/哈希敏感列名
const CREDENTIAL_COLUMN_PATTERN =
  /\b(password|password_hash|passwd|confirmation_token|refresh_token|access_token|api_key|secret_key|private_key|two_factor_secret|token_version)\b/i;

// 严禁调用的 MySQL 阻塞/锁/系统函数
const FORBIDDEN_FUNCTION_PATTERN =
  /\b(sleep|benchmark|get_lock|release_lock|release_all_locks|is_free_lock|is_used_lock|master_pos_wait|source_pos_wait|wait_for_executed_gtid_set|wait_until_sql_thread_after_gtids)\s*\(/i;

function toSnakeCase(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

const ALL_PRICE_SQL_COLUMNS = new Set(
  [...SENSITIVE_FIELDS, 'salary', 'base_salary', 'net_salary', 'bonus', 'wage'].map(toSnakeCase)
);
const SALES_PRICE_SQL_COLUMNS = new Set([...SALES_PRICE_FIELDS].map(toSnakeCase));
const PURCHASE_COST_SQL_COLUMNS = new Set([...PURCHASE_COST_FIELDS].map(toSnakeCase));
const HR_SALARY_SQL_COLUMNS = new Set(['salary', 'base_salary', 'net_salary', 'bonus', 'wage']);

function stripTrailingSemicolons(sql) {
  return String(sql || '')
    .trim()
    .replace(/;+\s*$/u, '')
    .trim();
}

/**
 * 词法状态机：安全剥离单双引号字符串字面量与 -- / # / /* *\/ 注释，保留反引号标识符内容
 */
function stripSqlLiteralsAndComments(sql) {
  const input = String(sql || '');
  let out = '';
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    const next = input[i + 1] || '';

    // -- 行注释
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && input[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    // # 行注释（MySQL 特有）
    if (ch === '#') {
      i += 1;
      while (i < len && input[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    // /* ... */ 块注释
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    // 单引号或双引号字符串字面量（支持反斜杠转义与重复引号转义）
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (input[i] === '\\') {
          i += 2;
          continue;
        }
        if (input[i] === quote) {
          if (input[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += quote === "'" ? "''" : '""';
      continue;
    }

    // 反引号包裹的标识符：去掉反引号保留标识符文本，防止用 `users` 或 `password` 绕过正则边界
    if (ch === '`') {
      i += 1;
      let ident = '';
      while (i < len) {
        if (input[i] === '`') {
          if (input[i + 1] === '`') {
            ident += '`';
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        ident += input[i];
        i += 1;
      }
      out += ` ${ident} `;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out.trim();
}

function hasTopLevelKeyword(strippedSql, keywordRegex) {
  let depth = 0;
  let topLevel = '';
  for (let index = 0; index < strippedSql.length; index += 1) {
    const ch = strippedSql[index];
    if (ch === '(') {
      depth += 1;
      topLevel += ' ';
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      topLevel += ' ';
      continue;
    }
    topLevel += depth === 0 ? ch : ' ';
  }
  return keywordRegex.test(topLevel);
}

function extractTopLevelTailAfterWhere(strippedSql) {
  let depth = 0;
  const lower = strippedSql.toLowerCase();
  for (let index = 0; index < lower.length; index += 1) {
    const ch = lower[index];
    if (ch === '(') {
      depth += 1;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && lower.startsWith('where', index)) {
      const prev = index === 0 ? '' : lower[index - 1];
      const next = lower[index + 5] || '';
      if (!/[a-z0-9_$]/u.test(prev) && !/[a-z0-9_$]/u.test(next)) {
        return strippedSql
          .slice(index + 5)
          .replace(/;+\s*$/u, '')
          .trim();
      }
    }
  }
  return null;
}

/**
 * 提取 SQL 中引用的所有候选表名（覆盖 FROM / JOIN / UPDATE / INTO / TABLE / DESCRIBE / DESC / SHOW CREATE TABLE）
 * 同时排除 WITH CTE 临时别名
 */
function extractReferencedTables(strippedSql) {
  const cteNames = new Set();
  const cteRegex = /\b(?:with(?:\s+recursive)?|,)\s+([a-zA-Z0-9_]+)\s+as\s*\(/gi;
  let cteMatch;
  while ((cteMatch = cteRegex.exec(strippedSql)) !== null) {
    cteNames.add(cteMatch[1].toLowerCase());
  }

  const tables = new Set();
  const tableRegex =
    /\b(?:from|join|update|into|describe|desc|table)\s+(?:([a-zA-Z0-9_]+)\s*\.\s*)?([a-zA-Z0-9_]+)\b/gi;
  let match;
  while ((match = tableRegex.exec(strippedSql)) !== null) {
    const schema = match[1] ? match[1].toLowerCase() : '';
    const table = match[2].toLowerCase();
    if (schema === 'information_schema' || schema === 'performance_schema' || schema === 'mysql' || schema === 'sys') {
      tables.add(`${schema}.${table}`);
      continue;
    }
    if (!cteNames.has(table) && !['select', 'where', 'set', 'values', 'dual'].includes(table)) {
      tables.add(table);
    }
  }
  return [...tables];
}

function isFinanceOrHrSensitiveTable(tableName) {
  const lower = String(tableName || '').toLowerCase();
  return FINANCE_AND_HR_SENSITIVE_TABLE_PATTERNS.some((pattern) => pattern.test(lower));
}

function isRestrictedReadTable(tableName) {
  const lower = String(tableName || '').toLowerCase();
  if (lower.startsWith('mysql.') || lower.startsWith('performance_schema.') || lower.startsWith('sys.')) {
    return true;
  }
  if (lower.startsWith('information_schema.')) {
    return true;
  }
  return RESTRICTED_READ_TABLES.has(lower);
}

function hasWildcardProjection(normalizedStrippedSql) {
  // 1. SELECT * 或 SELECT DISTINCT *
  if (/\bselect\s+(?:distinct\s+)?\*(?!\w)/i.test(normalizedStrippedSql)) {
    return true;
  }
  // 2. 表别名通配符：SELECT m.* 或 SELECT id, m.*
  if (/\b[a-zA-Z0-9_]+\s*\.\s*\*/.test(normalizedStrippedSql)) {
    return true;
  }
  // 3. 逗号后裸通配符：SELECT id, * FROM ...
  if (/,\s*\*(?:\s*(?:,|\bfrom\b|$))/i.test(normalizedStrippedSql)) {
    return true;
  }
  return false;
}

function isTautologicalWhere(whereTail) {
  // 去除末尾 ORDER BY / LIMIT 后再检查条件本体
  const core = String(whereTail || '')
    .replace(/\b(?:order\s+by|limit)\b[\s\S]*$/i, '')
    .trim()
    .replace(/^\(+|\)+$/g, '')
    .trim();
  if (!core) return true;
  if (/^(?:1\s*=\s*1|true|1|''\s*=\s*''|""\s*=\s*""|not\s+false)$/i.test(core)) {
    return true;
  }
  const eqNums = /^(\d+)\s*=\s*(\d+)$/.exec(core);
  if (eqNums && eqNums[1] === eqNums[2]) {
    return true;
  }
  if (/\bor\s*\(?\s*(?:1\s*=\s*1|true)\s*\)?(?:\s|$)/i.test(core)) {
    return true;
  }
  return false;
}

function checkReadAccessPolicy(strippedSql, accessContext = {}) {
  const isAdmin = accessContext.isAdmin === true;
  const priceCaps = accessContext.priceCapabilities || {
    all: isAdmin,
    sales: isAdmin,
    purchase: isAdmin,
    general: isAdmin,
  };

  if (CREDENTIAL_COLUMN_PATTERN.test(strippedSql)) {
    return {
      allowed: false,
      reason: '安全策略拦截：严禁查询密码哈希、会话令牌或密钥等敏感认证字段',
    };
  }

  const tables = extractReferencedTables(strippedSql);
  for (const table of tables) {
    if (isRestrictedReadTable(table)) {
      return {
        allowed: false,
        reason: `安全策略拦截：禁止直接查询系统内部安全表 (${table})；表结构探索请使用 erp_list_tables / erp_describe_table`,
      };
    }
    if (table === 'users' && !isAdmin) {
      return {
        allowed: false,
        reason:
          '安全策略拦截：普通员工不可直接查询 users 系统账号表（如需查看当前登录身份请调用 erp_get_current_user）',
      };
    }
    if (!isAdmin && !priceCaps.all && isFinanceOrHrSensitiveTable(table)) {
      return {
        allowed: false,
        reason: `权限不足：当前账号无财务/薪资敏感表 (${table}) 查看权限`,
      };
    }
  }

  // 列级价格/金额权限校验（防止通过 SUM(total_amount) AS cnt 绕过结果行字段名脱敏）
  if (!isAdmin && !priceCaps.all) {
    const tableSet = new Set(tables);
    const hasPurchaseTable = tables.some((t) =>
      /^(purchase_|supplier_|ap_|subcontract|outsourc|cost_)/i.test(t)
    );
    const hasSalesTable = tables.some((t) => /^(sales_|customer_|ar_|quotation)/i.test(t));
    const tokens = strippedSql.toLowerCase().match(/\b[a-z][a-z0-9_]*\b/g) || [];
    for (const token of tokens) {
      if (tableSet.has(token) || !ALL_PRICE_SQL_COLUMNS.has(token)) continue;
      let permitted;
      if (HR_SALARY_SQL_COLUMNS.has(token)) {
        permitted = false;
      } else if (PURCHASE_COST_SQL_COLUMNS.has(token)) {
        permitted = Boolean(priceCaps.purchase);
      } else if (SALES_PRICE_SQL_COLUMNS.has(token)) {
        permitted =
          hasPurchaseTable && !hasSalesTable
            ? Boolean(priceCaps.purchase)
            : Boolean(priceCaps.sales);
      } else if (hasPurchaseTable && !hasSalesTable) {
        permitted = Boolean(priceCaps.purchase);
      } else if (hasSalesTable && !hasPurchaseTable) {
        permitted = Boolean(priceCaps.sales);
      } else {
        permitted = Boolean(priceCaps.sales && priceCaps.purchase);
      }
      if (!permitted) {
        return {
          allowed: false,
          reason: `权限不足：当前账号无价格/金额敏感字段 (${token}) 查看权限，请仅查询数量、状态或进度字段`,
        };
      }
    }
  }

  return { allowed: true };
}

function validateSafeQuery(sql, accessContext = null) {
  const clean = String(sql || '').trim();
  if (!clean) {
    return { valid: false, reason: 'SQL 查询不能为空' };
  }

  const stripped = stripSqlLiteralsAndComments(clean);
  if (/;[\s\S]+\S/u.test(stripped)) {
    return { valid: false, reason: '禁止执行多条复合 SQL 语句' };
  }

  const normalized = stripTrailingSemicolons(stripped);
  const lower = normalized.toLowerCase();
  const isShowCreate = /^show\s+create\s+table\b/i.test(normalized);

  const forbiddenPatterns = [
    /\bdelete\b/i,
    /\btruncate\b/i,
    /\bdrop\b/i,
    /\bupdate\b/i,
    /\binsert\b/i,
    /\breplace\b/i,
    /\balter\b/i,
    /\brename\b/i,
    ...(!isShowCreate ? [/\bcreate\b/i] : []),
    /\bgrant\b/i,
    /\brevoke\b/i,
    /\bshutdown\b/i,
    /\bcall\b/i,
    /\bhandler\b/i,
    /\bset\b/i,
    /\binto\s+(outfile|dumpfile|@)/i,
    /\bload_file\b/i,
    /\bfor\s+(update|share)\b/i,
    /\block\s+in\s+share\s+mode\b/i,
  ];

  for (const pattern of forbiddenPatterns) {
    if (pattern.test(lower)) {
      return {
        valid: false,
        reason: `安全策略拦截：严禁执行数据修改、加锁或结构变更指令 (${pattern.source})`,
      };
    }
  }

  if (FORBIDDEN_FUNCTION_PATTERN.test(lower)) {
    return {
      valid: false,
      reason: '安全策略拦截：严禁调用 SLEEP / BENCHMARK / GET_LOCK 等阻塞或锁函数',
    };
  }

  if (!/^(select|with|show|describe|desc|explain)\b/i.test(normalized)) {
    return {
      valid: false,
      reason: '只允许执行 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN 查询',
    };
  }

  if (hasWildcardProjection(normalized)) {
    return {
      valid: false,
      reason: '规范要求：禁止使用 SELECT * 或表别名 t.*，必须明确列出所需字段（例如 SELECT id, code, name）',
    };
  }

  if (accessContext) {
    const policy = checkReadAccessPolicy(normalized, accessContext);
    if (!policy.allowed) {
      return { valid: false, reason: policy.reason };
    }
  } else {
    // 默认即使未传上下文，也拦截凭证敏感列与内部安全表
    const basePolicy = checkReadAccessPolicy(normalized, { isAdmin: true });
    if (!basePolicy.allowed) {
      return { valid: false, reason: basePolicy.reason };
    }
  }

  return { valid: true };
}

function validateWriteQuery(sql) {
  const clean = String(sql || '').trim();
  if (!clean) {
    return { valid: false, reason: 'SQL 语句不能为空' };
  }

  const stripped = stripSqlLiteralsAndComments(clean);
  if (/;[\s\S]+\S/u.test(stripped)) {
    return { valid: false, reason: '安全拦截：禁止一次执行多条复合 SQL 语句' };
  }

  const normalized = stripTrailingSemicolons(stripped);
  const lower = normalized.toLowerCase();

  const forbiddenDdl = [
    /\bdrop\b/i,
    /\btruncate\b/i,
    /\balter\b/i,
    /\bcreate\b/i,
    /\brename\b/i,
    /\bgrant\b/i,
    /\brevoke\b/i,
    /\bshutdown\b/i,
    /\bcall\b/i,
    /\binto\s+(outfile|dumpfile)\b/i,
    /\bload_file\b/i,
  ];

  for (const pattern of forbiddenDdl) {
    if (pattern.test(lower)) {
      return {
        valid: false,
        reason: `安全策略拦截：严禁执行结构破坏或系统级指令 (${pattern.source})`,
      };
    }
  }

  if (FORBIDDEN_FUNCTION_PATTERN.test(lower)) {
    return {
      valid: false,
      reason: '安全策略拦截：严禁调用 SLEEP / BENCHMARK / GET_LOCK 等系统阻塞函数',
    };
  }

  const matchOp = /^(insert|update|delete|replace)\b/i.exec(normalized);
  if (!matchOp) {
    return {
      valid: false,
      reason: '写入工具仅支持 INSERT / UPDATE / DELETE / REPLACE 语句',
    };
  }

  const operation = matchOp[1].toUpperCase();
  const tables = extractReferencedTables(normalized);
  const targetTable = tables[0] || null;

  for (const table of tables) {
    if (PROTECTED_WRITE_TABLES.has(table) || table.includes('.')) {
      return {
        valid: false,
        reason: `安全策略拦截：核心安全、审计与法定账务表 (${table}) 严禁通过 AI 直接写 SQL 修改，请使用系统正式业务流程`,
      };
    }
  }

  if (CREDENTIAL_COLUMN_PATTERN.test(normalized)) {
    return {
      valid: false,
      reason: '安全策略拦截：严禁通过 SQL 直接写入密码、密钥或令牌字段',
    };
  }

  if (operation === 'UPDATE' || operation === 'DELETE') {
    const whereTail = extractTopLevelTailAfterWhere(normalized);
    if (!whereTail) {
      return {
        valid: false,
        reason: `规范要求：${operation} 语句必须包含明确的顶层 WHERE 条件，禁止全表操作`,
      };
    }
    if (isTautologicalWhere(whereTail)) {
      return {
        valid: false,
        reason: `安全策略拦截：${operation} 语句禁止使用恒真 WHERE 条件（如 WHERE 1=1 / WHERE true），必须指定具体业务过滤条件`,
      };
    }
  }

  return { valid: true, operation, targetTable };
}

function injectSelectTimeoutHint(sql, timeoutMs = READ_QUERY_MAX_EXECUTION_MS) {
  if (!/^select\s+/i.test(sql) || /^select\s*\/\*\+/i.test(sql)) {
    return sql;
  }
  return sql.replace(/^select\s+/i, (prefix) => `${prefix}/*+ MAX_EXECUTION_TIME(${timeoutMs}) */ `);
}

function prepareSafeQuerySql(sql, { withTimeoutHint = false } = {}) {
  const withoutTrailingSemicolons = stripTrailingSemicolons(sql);
  const stripped = stripSqlLiteralsAndComments(withoutTrailingSemicolons);
  let prepared = withoutTrailingSemicolons;
  if (
    /^(select|with)\b/i.test(stripped) &&
    !hasTopLevelKeyword(stripped, /\blimit\b/i) &&
    !hasTopLevelKeyword(stripped, /\b(for\s+(update|share)|lock\s+in\s+share\s+mode)\b/i)
  ) {
    prepared = `${withoutTrailingSemicolons} LIMIT ${DEFAULT_READ_LIMIT}`;
  }
  return withTimeoutHint ? injectSelectTimeoutHint(prepared) : prepared;
}

function formatErpSqlError(errorMessage, fallback = 'ERP SQL 执行失败') {
  const msg = String(errorMessage || fallback);
  if (/Query execution was interrupted, maximum statement execution time exceeded/i.test(msg)) {
    return '查询超时（超过 8 秒自动中止），请添加索引字段过滤条件、缩小时间范围或减小 LIMIT 后重试';
  }
  if (/You have an error in your SQL syntax/i.test(msg)) {
    return `${msg}（提示：请检查 MySQL 8.x 保留字如 rows、rank、groups、system 是否误用作未加反引号的别名，建议改用 row_count 或反引号包裹）`;
  }
  if (/Table '.*' doesn't exist|未找到表/i.test(msg)) {
    return `${msg}（提示：请先调用 erp_list_tables 搜索真实表名，再用 erp_describe_table 核对字段）`;
  }
  return msg;
}

class ErpSqlGuard {
  static async getTables(keyword = '', dbPool = pool, accessContext = {}) {
    const isAdmin = accessContext.isAdmin === true;
    const priceCaps = accessContext.priceCapabilities || { all: isAdmin };

    let sql =
      'SELECT table_name, table_rows, data_length, table_comment FROM information_schema.tables WHERE table_schema = DATABASE()';
    const params = [];
    const term = typeof keyword === 'string' ? keyword.trim() : '';
    if (term) {
      const like = `%${term}%`;
      sql += ' AND (table_name LIKE ? OR table_comment LIKE ?)';
      params.push(like, like);
    }
    sql += ' ORDER BY table_name ASC LIMIT 120';

    const [rows] = await dbPool.query(sql, params);
    const tables = (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        name: String(row.table_name || row.TABLE_NAME || ''),
        rows: Number(row.table_rows ?? row.TABLE_ROWS ?? 0),
        sizeBytes: Number(row.data_length ?? row.DATA_LENGTH ?? 0),
        comment: row.table_comment || row.TABLE_COMMENT || '',
      }))
      .filter((item) => {
        const lower = item.name.toLowerCase();
        if (!lower || RESTRICTED_READ_TABLES.has(lower)) return false;
        if (lower === 'users' && !isAdmin) return false;
        if (!isAdmin && !priceCaps.all && isFinanceOrHrSensitiveTable(lower)) return false;
        return true;
      })
      .slice(0, 100);

    return { ok: true, tableCount: tables.length, tables };
  }

  static async describeTable(tableName, dbPool = pool, accessContext = {}) {
    const trimmed = String(tableName || '').trim();
    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      return { ok: false, tableName: trimmed, error: '非法表名，仅支持字母、数字和下划线' };
    }
    const lower = trimmed.toLowerCase();
    const isAdmin = accessContext.isAdmin === true;
    const priceCaps = accessContext.priceCapabilities || { all: isAdmin };

    if (RESTRICTED_READ_TABLES.has(lower)) {
      return { ok: false, tableName: trimmed, error: `安全策略拦截：禁止读取系统内部表 ${trimmed} 的结构` };
    }
    if (lower === 'users' && !isAdmin) {
      return { ok: false, tableName: trimmed, error: '权限不足：普通员工不可查看 users 系统账号表结构' };
    }
    if (!isAdmin && !priceCaps.all && isFinanceOrHrSensitiveTable(lower)) {
      return { ok: false, tableName: trimmed, error: `权限不足：当前账号无财务/薪资表 ${trimmed} 查看权限` };
    }

    const [rows] = await dbPool.query(
      'SELECT column_name, column_type, is_nullable, column_comment FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position ASC',
      [trimmed]
    );
    const columns = (Array.isArray(rows) ? rows : [])
      .map((row) => ({
        name: String(row.column_name ?? row.COLUMN_NAME),
        type: String(row.column_type ?? row.COLUMN_TYPE),
        nullable: String(row.is_nullable ?? row.IS_NULLABLE),
        comment: row.column_comment || row.COLUMN_COMMENT || '',
      }))
      .filter((col) => !CREDENTIAL_COLUMN_PATTERN.test(col.name));

    if (columns.length === 0) {
      return { ok: false, tableName: trimmed, error: `未找到表 ${trimmed}` };
    }
    return { ok: true, tableName: trimmed, columns };
  }

  static async queryProductionPlans(options = {}, dbPool = pool) {
    const started = Date.now();
    const rawLimit = Number(options.limit);
    const safeLimit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(1, Math.trunc(rawLimit)), 100)
      : 30;
    const conditions = ['deleted_at IS NULL'];
    const params = [];

    if (typeof options.keyword === 'string' && options.keyword.trim()) {
      const kw = `%${options.keyword.trim()}%`;
      conditions.push('(name LIKE ? OR code LIKE ?)');
      params.push(kw, kw);
    }
    if (typeof options.status === 'string' && options.status.trim()) {
      conditions.push('status = ?');
      params.push(options.status.trim());
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const groupByProduct = Boolean(options.groupByProduct);
    const sql = groupByProduct
      ? `SELECT /*+ MAX_EXECUTION_TIME(${READ_QUERY_MAX_EXECUTION_MS}) */ name, COUNT(*) AS plan_count, SUM(quantity) AS total_quantity, MIN(start_date) AS earliest_start, MAX(end_date) AS latest_end FROM production_plans ${whereClause} GROUP BY name ORDER BY plan_count DESC LIMIT ?`
      : `SELECT /*+ MAX_EXECUTION_TIME(${READ_QUERY_MAX_EXECUTION_MS}) */ id, code, name, quantity, pushed_quantity, status, start_date, end_date, delivery_date, contract_code FROM production_plans ${whereClause} ORDER BY id DESC LIMIT ?`;
    params.push(safeLimit);

    try {
      const [rows, fields] = await dbPool.query(sql, params);
      const resultRows = Array.isArray(rows) ? rows : [];
      const columns = Array.isArray(fields) ? fields.map((f) => f.name) : [];
      return {
        ok: true,
        database: 'mes',
        table: 'production_plans',
        groupedByProduct: groupByProduct,
        columns,
        rows: resultRows,
        rowCount: resultRows.length,
        executionTimeMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatErpSqlError(error.message, '查询 ERP 生产计划失败'),
        executionTimeMs: Date.now() - started,
      };
    }
  }

  static async executeSafeQuery(sql, dbPool = pool, accessContext = null) {
    const started = Date.now();
    const check = validateSafeQuery(sql, accessContext);
    if (!check.valid) {
      return { ok: false, error: check.reason, executionTimeMs: 0 };
    }

    const displaySql = prepareSafeQuerySql(sql, { withTimeoutHint: false });
    const executableSql = prepareSafeQuerySql(sql, { withTimeoutHint: true });
    let conn = null;

    try {
      let rows;
      let fields;
      if (typeof dbPool.getConnection === 'function') {
        conn = await dbPool.getConnection();
        await conn.query('START TRANSACTION READ ONLY');
        try {
          [rows, fields] = await conn.query(executableSql);
        } finally {
          await conn.query('ROLLBACK').catch(() => {});
        }
      } else {
        [rows, fields] = await dbPool.query(executableSql);
      }

      const rawRows = Array.isArray(rows) ? rows : [];
      const truncated = rawRows.length > MAX_READ_ROWS;
      let slicedRows = truncated ? rawRows.slice(0, MAX_READ_ROWS) : rawRows;

      // 结果集二次脱敏兜底（纵深防御）
      if (accessContext && !accessContext.isAdmin && accessContext.priceCapabilities && !accessContext.priceCapabilities.all) {
        slicedRows = desensitizeData(slicedRows, accessContext.priceCapabilities);
      }

      const columns = Array.isArray(fields) ? fields.map((f) => f.name) : [];
      return {
        ok: true,
        sql: displaySql,
        columns,
        rows: slicedRows,
        rowCount: rawRows.length,
        truncated,
        executionTimeMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        error: formatErpSqlError(error.message, 'ERP 只读查询失败'),
        executionTimeMs: Date.now() - started,
      };
    } finally {
      if (conn && typeof conn.release === 'function') {
        conn.release();
      }
    }
  }

  static async executeWriteQuery(sql, dbPool = pool, options = {}) {
    const started = Date.now();
    const maxAffectedRows =
      Number.isInteger(options.maxAffectedRows) && options.maxAffectedRows > 0
        ? options.maxAffectedRows
        : DEFAULT_MAX_WRITE_AFFECTED_ROWS;

    const check = validateWriteQuery(sql);
    if (!check.valid || !check.operation) {
      return { ok: false, error: check.reason, executionTimeMs: 0 };
    }

    const cleanSql = stripTrailingSemicolons(sql);
    let conn = null;

    try {
      if (typeof dbPool.getConnection === 'function') {
        conn = await dbPool.getConnection();
        await conn.beginTransaction();
        const [header] = await conn.query(cleanSql);
        const affectedRows = Number(header?.affectedRows ?? 0);
        if (affectedRows > maxAffectedRows) {
          await conn.rollback();
          return {
            ok: false,
            operation: check.operation,
            targetTable: check.targetTable,
            affectedRows,
            rolledBack: true,
            error: `安全熔断：本次 ${check.operation} 实际影响 ${affectedRows} 行，超过单次安全上限（${maxAffectedRows} 行），事务已自动回滚。请收窄 WHERE 条件分批处理。`,
            executionTimeMs: Date.now() - started,
          };
        }
        await conn.commit();
        return {
          ok: true,
          operation: check.operation,
          targetTable: check.targetTable,
          sql: cleanSql,
          affectedRows,
          insertId: header?.insertId !== undefined ? Number(header.insertId) : null,
          changedRows: header?.changedRows !== undefined ? Number(header.changedRows) : null,
          executionTimeMs: Date.now() - started,
        };
      }

      // 兼容轻量测试桩（无 getConnection 时）
      const [header] = await dbPool.query(cleanSql);
      const affectedRows = Number(header?.affectedRows ?? 0);
      if (affectedRows > maxAffectedRows) {
        return {
          ok: false,
          operation: check.operation,
          targetTable: check.targetTable,
          affectedRows,
          rolledBack: true,
          error: `安全熔断：本次 ${check.operation} 实际影响 ${affectedRows} 行，超过单次安全上限（${maxAffectedRows} 行）`,
          executionTimeMs: Date.now() - started,
        };
      }
      return {
        ok: true,
        operation: check.operation,
        targetTable: check.targetTable,
        sql: cleanSql,
        affectedRows,
        insertId: header?.insertId !== undefined ? Number(header.insertId) : null,
        changedRows: header?.changedRows !== undefined ? Number(header.changedRows) : null,
        executionTimeMs: Date.now() - started,
      };
    } catch (error) {
      if (conn && typeof conn.rollback === 'function') {
        await conn.rollback().catch(() => {});
      }
      return {
        ok: false,
        operation: check.operation,
        targetTable: check.targetTable,
        error: formatErpSqlError(error.message, 'ERP 数据库写入失败'),
        executionTimeMs: Date.now() - started,
      };
    } finally {
      if (conn && typeof conn.release === 'function') {
        conn.release();
      }
    }
  }
}

module.exports = {
  ErpSqlGuard,
  RESTRICTED_READ_TABLES,
  PROTECTED_WRITE_TABLES,
  DEFAULT_MAX_WRITE_AFFECTED_ROWS,
  stripTrailingSemicolons,
  stripSqlLiteralsAndComments,
  hasTopLevelKeyword,
  extractTopLevelTailAfterWhere,
  extractReferencedTables,
  validateSafeQuery,
  validateWriteQuery,
  prepareSafeQuerySql,
  formatErpSqlError,
};
