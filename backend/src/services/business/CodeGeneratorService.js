/**
 * CodeGeneratorService.js
 * @description 统一编码规则引擎 — 并发安全的单据编号生成
 * @date 2026-04-21
 */

const { pool } = require('../../config/db');
const { parsePagination, appendPaginationSQL } = require('../../utils/safePagination');

const dayjs = require('dayjs');

const RULE_COLUMNS =
  'id, business_type, name, prefix, date_format, `separator`, sequence_length, reset_cycle, initial_value, step, description, is_active, created_at, updated_at';
const NUMBERING_FIELDS = [
  'prefix',
  'date_format',
  'separator',
  'sequence_length',
  'reset_cycle',
  'initial_value',
  'step',
];
const NUMERIC_FIELDS = new Set(['sequence_length', 'initial_value', 'step']);

function ruleError(message, statusCode = 400) {
  return Object.assign(new Error(message), {
    statusCode,
    code: statusCode === 404 ? 'NOT_FOUND' : statusCode === 409 ? 'CONFLICT' : 'VALIDATION_ERROR',
  });
}

class CodeGeneratorService {
  /**
   * 生成下一个编号（并发安全）
   * @param {string} businessType - 业务类型（对应 coding_rules.business_type）
   * @param {Object} [conn] - 可选的数据库连接（用于事务内调用）
   * @returns {Promise<string>} 生成的编号
   */
  async nextCode(businessType, conn = null) {
    const allocate = async (db) => {
      // 与改规则/删除共用规则行锁，直到本次发号事务结束才释放。
      const [[rule]] = await db.query(
        `SELECT ${RULE_COLUMNS} FROM coding_rules WHERE business_type = ? FOR UPDATE`,
        [businessType]
      );
      if (!rule) {
        throw ruleError(
          `编码规则未配置: ${businessType}，请先在「系统管理 → 编码规则」中配置该业务类型的编码规则`,
          409
        );
      }
      if (Number(rule.is_active) !== 1)
        throw ruleError(
          `编码规则已停用: ${businessType}，请先在「系统管理 → 编码规则」中启用原规则`,
          409
        );
      this._validateNumbering(rule);

      const now = dayjs();
      const periodKey = this._getPeriodKey(rule.reset_cycle, now);
      const [res] = await db.query(
        `INSERT INTO coding_sequences (business_type, period_key, current_value)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE current_value = LAST_INSERT_ID(current_value + ?)`,
        [businessType, periodKey, rule.initial_value, rule.step]
      );
      // 直接读取本次查询的 OK 包，避免连接池换连接后读到别人的流水号。
      const currentVal = res.affectedRows === 1 ? rule.initial_value : Number(res.insertId);
      return this._formatCode(rule, currentVal, now);
    };
    // conn 由调用方的业务事务持有；不能在这里 begin/commit，以免提交外层事务。
    return conn ? allocate(conn) : this._withTransaction(allocate);
  }

  /**
   * 预览编号格式（不消耗序列号）
   */
  async previewCode(businessType) {
    const [[rule]] = await pool.query(
      'SELECT id, business_type, name, prefix, date_format, `separator`, sequence_length, reset_cycle, initial_value, step, description, is_active, created_at, updated_at FROM coding_rules WHERE business_type = ? AND is_active = 1',
      [businessType]
    );
    if (!rule) return null;

    const now = dayjs();
    const periodKey = this._getPeriodKey(rule.reset_cycle, now);
    const [[seq]] = await pool.query(
      'SELECT current_value FROM coding_sequences WHERE business_type = ? AND period_key = ?',
      [businessType, periodKey]
    );
    const nextVal = this._nextSequenceValue(rule, seq?.current_value);
    return this._formatCode(rule, nextVal, now);
  }

  // ==================== 规则 CRUD ====================

  async getRules(params = {}) {
    const { keyword, page = 1, page_size: pageSize = 50 } = params;
    const pagination = parsePagination(page, pageSize, { defaultPageSize: 50, maxPageSize: 100 });
    let where = 'WHERE 1=1';
    const values = [];

    if (keyword) {
      where += ' AND (cr.business_type LIKE ? OR cr.name LIKE ?)';
      values.push(`%${keyword}%`, `%${keyword}%`);
    }

    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) AS total FROM coding_rules cr ${where}`,
      values
    );
    // 一次性 LEFT JOIN 序列表，避免前端逐条请求预览（消除 N+1）
    const listSql = appendPaginationSQL(
      `SELECT cr.*, cs.current_value AS _seq_current,
         EXISTS(SELECT 1 FROM coding_sequences history WHERE history.business_type = cr.business_type) AS has_issued_sequences
       FROM coding_rules cr
       LEFT JOIN coding_sequences cs
         ON cs.business_type = cr.business_type
         AND cs.period_key = (
           CASE cr.reset_cycle
             WHEN 'daily'   THEN DATE_FORMAT(NOW(), '%Y%m%d')
             WHEN 'monthly' THEN DATE_FORMAT(NOW(), '%Y%m')
             WHEN 'yearly'  THEN DATE_FORMAT(NOW(), '%Y')
             ELSE 'default'
           END
         )
       ${where} ORDER BY cr.business_type`,
      pagination.limit,
      pagination.offset
    );
    const [rows] = await pool.query(listSql, values);

    // 在后端直接计算预览编号，前端无需再逐条请求
    const now = dayjs();
    for (const rule of rows) {
      const nextVal = this._nextSequenceValue(rule, rule._seq_current);
      rule.preview = this._formatCode(rule, nextVal, now);
    }

    return { list: rows, total, page: pagination.page, pageSize: pagination.pageSize };
  }

  async getRuleById(id, db = pool) {
    const [[rule]] = await db.query(
      `SELECT ${RULE_COLUMNS}, EXISTS(SELECT 1 FROM coding_sequences history WHERE history.business_type = coding_rules.business_type) AS has_issued_sequences FROM coding_rules WHERE id = ?`,
      [id]
    );
    return rule || null;
  }

  async updateRule(id, data) {
    this._validateId(id);
    return this._withTransaction(async (db) => {
      const current = await this._lockRuleById(db, id);
      const { rule, numberingChanged } = this._prepareRule(data, current);
      const issued = await this._hasIssuedSequences(db, current.business_type);
      if (issued && numberingChanged) {
        throw ruleError(
          '该规则已发号，不能修改编号配置；可修改名称、说明或停用规则，历史流水必须保留',
          409
        );
      }
      await db.query(
        'UPDATE coding_rules SET name = ?, prefix = ?, date_format = ?, `separator` = ?, sequence_length = ?, reset_cycle = ?, initial_value = ?, step = ?, description = ?, is_active = ? WHERE id = ?',
        [
          rule.name,
          rule.prefix,
          rule.date_format,
          rule.separator,
          rule.sequence_length,
          rule.reset_cycle,
          rule.initial_value,
          rule.step,
          rule.description,
          rule.is_active,
          id,
        ]
      );
      return this.getRuleById(id, db);
    });
  }

  async createRule(data) {
    const { rule } = this._prepareRule(data);
    try {
      return await this._withTransaction(async (db) => {
        // 先占业务类型唯一键，与同类型发号/删除串行；发现孤立历史时回滚本次创建。
        const [result] = await db.query(
          'INSERT INTO coding_rules (business_type, name, prefix, date_format, `separator`, sequence_length, reset_cycle, initial_value, step, description, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [
            rule.business_type,
            rule.name,
            rule.prefix,
            rule.date_format,
            rule.separator,
            rule.sequence_length,
            rule.reset_cycle,
            rule.initial_value,
            rule.step,
            rule.description,
            rule.is_active,
          ]
        );
        if (await this._hasIssuedSequences(db, rule.business_type)) {
          throw ruleError(
            '该业务类型存在历史流水，不能新建编码规则；请恢复原规则并保留原编号配置',
            409
          );
        }
        return this.getRuleById(result.insertId, db);
      });
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY')
        throw ruleError('该业务类型的编码规则已存在，请编辑现有规则', 409);
      throw error;
    }
  }

  async deleteRule(id) {
    this._validateId(id);
    return this._withTransaction(async (db) => {
      const rule = await this._lockRuleById(db, id);
      if (await this._hasIssuedSequences(db, rule.business_type)) {
        throw ruleError(
          '该规则已发号，不能删除；请编辑并停用规则，历史编号配置和流水必须保留',
          409
        );
      }
      await db.query('DELETE FROM coding_rules WHERE id = ?', [id]);
      return { success: true };
    });
  }

  async resetSequence(businessType, periodKey) {
    const [rows] = await pool.query(
      'SELECT id FROM coding_sequences WHERE business_type = ?' +
        (periodKey ? ' AND period_key = ?' : '') +
        ' LIMIT 1',
      periodKey ? [businessType, periodKey] : [businessType]
    );
    if (rows.length) {
      throw ruleError('已发号的序列不能重置，以免重复使用历史单号；请使用规则的自动周期切换');
    }
    return { success: true };
  }

  /** 获取某条规则关联的序列信息 */
  async getSequences(businessType) {
    const [rows] = await pool.query(
      'SELECT id, business_type, period_key, current_value, updated_at FROM coding_sequences WHERE business_type = ? ORDER BY period_key DESC',
      [businessType]
    );
    return rows;
  }

  // ==================== 内部方法 ====================

  async _withTransaction(work) {
    const connection = await pool.getConnection();
    let started = false;
    try {
      await connection.beginTransaction();
      started = true;
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (error) {
      if (started) {
        try {
          await connection.rollback();
        } catch {
          /* 保留原始错误，由调用方处理失败 */
        }
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  _validateId(id) {
    if (
      !/^[1-9]\d*$/.test(String(id)) ||
      !Number.isSafeInteger(Number(id)) ||
      Number(id) > 2147483647
    ) {
      throw ruleError('请选择有效的编码规则');
    }
  }

  async _lockRuleById(db, id) {
    const [[rule]] = await db.query(
      `SELECT ${RULE_COLUMNS} FROM coding_rules WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (!rule) throw ruleError('编码规则不存在或已被删除', 404);
    return rule;
  }

  async _hasIssuedSequences(db, businessType) {
    // 必须当前锁读。RR 下普通 SELECT 的旧快照可能漏掉刚结束的发号事务。
    const [rows] = await db.query(
      'SELECT id FROM coding_sequences WHERE business_type = ? LIMIT 1 FOR UPDATE',
      [businessType]
    );
    return rows.length > 0;
  }

  _prepareRule(data = {}, current = null) {
    const rule = {
      prefix: '',
      date_format: 'YYMMDD',
      separator: '',
      sequence_length: 3,
      reset_cycle: 'daily',
      initial_value: 1,
      step: 1,
      description: null,
      is_active: 1,
      ...current,
    };
    for (const field of [
      'business_type',
      'name',
      ...NUMBERING_FIELDS,
      'description',
      'is_active',
    ]) {
      if (Object.prototype.hasOwnProperty.call(data, field)) rule[field] = data[field];
    }
    if (
      typeof rule.business_type !== 'string' ||
      !rule.business_type.trim() ||
      rule.business_type.trim().length > 50
    )
      throw ruleError('业务类型不能为空且不能超过50个字符');
    rule.business_type = rule.business_type.trim();
    if (current && rule.business_type !== current.business_type)
      throw ruleError('已有规则的业务类型不能修改');
    if (typeof rule.name !== 'string' || !rule.name.trim() || rule.name.trim().length > 100)
      throw ruleError('规则名称不能为空且不能超过100个字符');
    rule.name = rule.name.trim();
    if (![0, 1, '0', '1', true, false].includes(rule.is_active)) throw ruleError('启用状态无效');
    rule.is_active = Number(rule.is_active);
    if (rule.description != null && typeof rule.description !== 'string')
      throw ruleError('规则说明格式无效');
    rule.description = rule.description || null;

    const numberingChanged =
      !current ||
      NUMBERING_FIELDS.some((field) => {
        if (
          NUMERIC_FIELDS.has(field) &&
          (typeof rule[field] === 'number' ||
            (typeof rule[field] === 'string' && /^\d+$/.test(rule[field])))
        ) {
          return Number(rule[field]) !== Number(current[field]);
        }
        return rule[field] !== current[field];
      });
    // 旧规则即使配置不规范也仍能停用；只有新建/更改编号配置才执行完整编号校验。
    if (numberingChanged || (current && !Number(current.is_active) && rule.is_active))
      this._validateNumbering(rule);
    else {
      for (const field of NUMBERING_FIELDS) rule[field] = current[field];
    }
    return { rule, numberingChanged };
  }

  _validateNumbering(rule) {
    for (const [field, label, max] of [
      ['prefix', '前缀', 20],
      ['date_format', '日期格式', 20],
      ['separator', '分隔符', 5],
    ]) {
      if (typeof rule[field] !== 'string' || rule[field].length > max)
        throw ruleError(`${label}格式无效`);
    }
    const formats = ['', 'YYYYMMDD', 'YYYYMM', 'YYYY', 'YYMMDD', 'YYMM', 'YY'];
    if (!formats.includes(rule.date_format))
      throw ruleError('日期格式无效，请选择受支持的日期格式');
    const cycleFormats = {
      none: formats,
      daily: ['YYYYMMDD', 'YYMMDD'],
      monthly: ['YYYYMMDD', 'YYMMDD', 'YYYYMM', 'YYMM'],
      yearly: formats.filter(Boolean),
    };
    if (!Object.prototype.hasOwnProperty.call(cycleFormats, rule.reset_cycle))
      throw ruleError('重置周期无效');
    if (!cycleFormats[rule.reset_cycle].includes(rule.date_format))
      throw ruleError('日期格式必须覆盖重置周期，避免新周期重复使用历史单号');
    for (const [field, label, min, max] of [
      ['sequence_length', '流水号位数', 1, 10],
      ['initial_value', '起始值', 0, 2147483647],
      ['step', '步长', 1, 2147483647],
    ]) {
      const value = rule[field];
      if (
        !(typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) ||
        !Number.isSafeInteger(Number(value)) ||
        Number(value) < min ||
        Number(value) > max
      )
        throw ruleError(`${label}必须是${min}至${max}之间的整数`);
      rule[field] = Number(value);
    }
  }

  _nextSequenceValue(rule, currentValue) {
    return currentValue == null
      ? Number(rule.initial_value ?? 1)
      : Number(currentValue) + Number(rule.step ?? 1);
  }

  _getPeriodKey(resetCycle, now = dayjs()) {
    switch (resetCycle) {
      case 'daily':
        return now.format('YYYYMMDD');
      case 'monthly':
        return now.format('YYYYMM');
      case 'yearly':
        return now.format('YYYY');
      case 'none':
      default:
        return 'default';
    }
  }

  _formatCode(rule, sequenceValue, now = dayjs()) {
    const parts = [];
    const sep = rule.separator || '';

    // 前缀
    if (rule.prefix) parts.push(rule.prefix);

    // 日期部分
    if (rule.date_format) {
      const dateStr = now.format(rule.date_format);
      parts.push(dateStr);
    }

    // 流水号
    const seqStr = String(sequenceValue).padStart(rule.sequence_length, '0');
    parts.push(seqStr);

    return parts.join(sep);
  }
}

module.exports = new CodeGeneratorService();
