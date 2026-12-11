/**
 * ErpSqlGuard.js
 * @description Kacon ERP/MES MySQL 8.x 安全查询与受控写入护栏引擎（原生移植自 F:\kacon bot）
 * 严格遵循企业数据库规则：
 * - 只读查询：仅允许 SELECT / WITH / SHOW / DESCRIBE / DESC / EXPLAIN，严禁 SELECT *、多语句、写操作与 DDL，自动补 LIMIT 50
 * - 受控写入：仅允许 INSERT / UPDATE / DELETE / REPLACE，严禁 DDL 与多语句，UPDATE/DELETE 强制顶层 WHERE 条件
 */

const { pool } = require('../../config/db');

const MAX_READ_ROWS = 100;
const DEFAULT_READ_LIMIT = 50;

function stripTrailingSemicolons(sql) {
  return String(sql || '')
    .trim()
    .replace(/;+\s*$/u, '')
    .trim();
}

function stripSqlLiteralsAndComments(sql) {
  return String(sql || '')
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/'(?:\\.|''|[^'])*'/g, "''")
    .replace(/"(?:\\.|""|[^"])*"/g, '""')
    .trim();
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

function validateSafeQuery(sql) {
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
  const isShowCreate = /^show\s+create\b/i.test(normalized);

  const forbiddenPatterns = [
    /\bdelete\b/i,
    /\btruncate\b/i,
    /\bdrop\b/i,
    /\bupdate\b/i,
    /\binsert\b/i,
    /\balter\b/i,
    /\brename\b/i,
    ...(!isShowCreate ? [/\bcreate\b/i] : []),
    /\bgrant\b/i,
    /\brevoke\b/i,
    /\bshutdown\b/i,
    /\bcall\b/i,
    /\binto\s+(outfile|dumpfile)\b/i,
    /\bload_file\b/i,
  ];

  for (const pattern of forbiddenPatterns) {
    if (pattern.test(lower)) {
      return {
        valid: false,
        reason: `安全策略拦截：严禁执行数据修改或结构变更指令 (${pattern.source})`,
      };
    }
  }

  if (!/^(select|with|show|describe|desc|explain)\b/i.test(normalized)) {
    return {
      valid: false,
      reason: '只允许执行 SELECT / WITH / SHOW / DESCRIBE / EXPLAIN 查询',
    };
  }

  if (/\bselect\s+(?:distinct\s+)?\*/i.test(normalized)) {
    return {
      valid: false,
      reason: '规范要求：禁止使用 SELECT *，必须明确指定查询字段（例如 SELECT id, name, status）',
    };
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

  const matchOp = /^(insert|update|delete|replace)\b/i.exec(normalized);
  if (!matchOp) {
    return {
      valid: false,
      reason: '写入工具仅支持 INSERT / UPDATE / DELETE / REPLACE 语句',
    };
  }

  const operation = matchOp[1].toUpperCase();
  if (operation === 'UPDATE' || operation === 'DELETE') {
    const whereTail = extractTopLevelTailAfterWhere(normalized);
    if (!whereTail) {
      return {
        valid: false,
        reason: `规范要求：${operation} 语句必须包含明确的顶层 WHERE 条件，禁止全表操作`,
      };
    }
  }

  return { valid: true, operation };
}

function prepareSafeQuerySql(sql) {
  const withoutTrailingSemicolons = stripTrailingSemicolons(sql);
  const stripped = stripSqlLiteralsAndComments(withoutTrailingSemicolons);
  if (
    /^(select|with)\b/i.test(stripped) &&
    !hasTopLevelKeyword(stripped, /\blimit\b/i) &&
    !hasTopLevelKeyword(stripped, /\b(for\s+(update|share)|lock\s+in\s+share\s+mode)\b/i)
  ) {
    return `${withoutTrailingSemicolons} LIMIT ${DEFAULT_READ_LIMIT}`;
  }
  return withoutTrailingSemicolons;
}

function formatErpSqlError(errorMessage, fallback = 'ERP SQL 执行失败') {
  const msg = String(errorMessage || fallback);
  if (/You have an error in your SQL syntax/i.test(msg)) {
    return `${msg}（提示：请检查 MySQL 8.x 保留字如 rows、rank、groups、system 是否误用作未加反引号的别名，建议改用 row_count 或反引号包裹）`;
  }
  if (/Table '.*' doesn't exist|未找到表/i.test(msg)) {
    return `${msg}（提示：请先调用 erp_list_tables 搜索真实表名，再用 erp_describe_table 核对字段）`;
  }
  return msg;
}

class ErpSqlGuard {
  static async getTables(keyword = '', dbPool = pool) {
    let sql =
      'SELECT table_name, table_rows, data_length, table_comment FROM information_schema.tables WHERE table_schema = DATABASE()';
    const params = [];
    const term = typeof keyword === 'string' ? keyword.trim() : '';
    if (term) {
      const like = `%${term}%`;
      sql += ' AND (table_name LIKE ? OR table_comment LIKE ?)';
      params.push(like, like);
    }
    sql += ' ORDER BY table_name ASC LIMIT 100';

    const [rows] = await dbPool.query(sql, params);
    const tables = (Array.isArray(rows) ? rows : []).map((row) => ({
      name: row.table_name || row.TABLE_NAME,
      rows: Number(row.table_rows ?? row.TABLE_ROWS ?? 0),
      sizeBytes: Number(row.data_length ?? row.DATA_LENGTH ?? 0),
      comment: row.table_comment || row.TABLE_COMMENT || '',
    }));
    return { ok: true, tableCount: tables.length, tables };
  }

  static async describeTable(tableName, dbPool = pool) {
    const trimmed = String(tableName || '').trim();
    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      return { ok: false, tableName: trimmed, error: '非法表名，仅支持字母、数字和下划线' };
    }
    const [rows] = await dbPool.query(
      'SELECT column_name, column_type, is_nullable, column_comment FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position ASC',
      [trimmed]
    );
    const columns = (Array.isArray(rows) ? rows : []).map((row) => ({
      name: String(row.column_name ?? row.COLUMN_NAME),
      type: String(row.column_type ?? row.COLUMN_TYPE),
      nullable: String(row.is_nullable ?? row.IS_NULLABLE),
      comment: row.column_comment || row.COLUMN_COMMENT || '',
    }));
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
      ? `SELECT name, COUNT(*) AS plan_count, SUM(quantity) AS total_quantity, MIN(start_date) AS earliest_start, MAX(end_date) AS latest_end FROM production_plans ${whereClause} GROUP BY name ORDER BY plan_count DESC LIMIT ?`
      : `SELECT id, code, name, quantity, pushed_quantity, status, start_date, end_date, delivery_date, contract_code FROM production_plans ${whereClause} ORDER BY id DESC LIMIT ?`;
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

  static async executeSafeQuery(sql, dbPool = pool) {
    const started = Date.now();
    const check = validateSafeQuery(sql);
    if (!check.valid) {
      return { ok: false, error: check.reason, executionTimeMs: 0 };
    }
    try {
      const finalSql = prepareSafeQuerySql(sql);
      const [rows, fields] = await dbPool.query(finalSql);
      const rawRows = Array.isArray(rows) ? rows : [];
      const truncated = rawRows.length > MAX_READ_ROWS;
      const slicedRows = truncated ? rawRows.slice(0, MAX_READ_ROWS) : rawRows;
      const columns = Array.isArray(fields) ? fields.map((f) => f.name) : [];
      return {
        ok: true,
        sql: finalSql,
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
    }
  }

  static async executeWriteQuery(sql, dbPool = pool) {
    const started = Date.now();
    const check = validateWriteQuery(sql);
    if (!check.valid || !check.operation) {
      return { ok: false, error: check.reason, executionTimeMs: 0 };
    }
    try {
      const cleanSql = stripTrailingSemicolons(sql);
      const [header] = await dbPool.query(cleanSql);
      return {
        ok: true,
        operation: check.operation,
        sql: cleanSql,
        affectedRows: Number(header?.affectedRows ?? 0),
        insertId: header?.insertId !== undefined ? Number(header.insertId) : null,
        changedRows: header?.changedRows !== undefined ? Number(header.changedRows) : null,
        executionTimeMs: Date.now() - started,
      };
    } catch (error) {
      return {
        ok: false,
        operation: check.operation,
        error: formatErpSqlError(error.message, 'ERP 数据库写入失败'),
        executionTimeMs: Date.now() - started,
      };
    }
  }
}

module.exports = {
  ErpSqlGuard,
  stripTrailingSemicolons,
  stripSqlLiteralsAndComments,
  hasTopLevelKeyword,
  extractTopLevelTailAfterWhere,
  validateSafeQuery,
  validateWriteQuery,
  prepareSafeQuerySql,
  formatErpSqlError,
};
