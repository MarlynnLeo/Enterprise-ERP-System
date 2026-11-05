/**
 * 预算管理数据模型
 *
 * @module models/budget
 */

const db = require('../config/db');
const { logger } = require('../utils/logger');
const {
  budgetDetailActualAmountSql,
  budgetTotalActualAmountSql,
} = require('../utils/finance/budgetUsageSql');
const { isValidTransition, normalizeStatus } = require('../constants/statusRegistry');
const { safeParseId } = require('../utils/safeParseId');
const { requirePositiveMoney, roundMoney, sumMoney } = require('../utils/money');
const Precision = require('../utils/precision');
const { normalizeDateInput, normalizeOpeningAmount } = require('./finance/helpers');

const BUDGET_STATUS = {
  DRAFT: '草稿',
  PENDING: '待审批',
  APPROVED: '已审批',
  RUNNING: '执行中',
  COMPLETED: '已完成',
  CLOSED: '已关闭',
};

const BUDGET_STATUS_CODE = {
  DRAFT: 'draft',
  PENDING_APPROVAL: 'pending_approval',
  APPROVED: 'approved',
  EXECUTING: 'executing',
  COMPLETED: 'completed',
  CLOSED: 'closed',
};

const BUDGET_STATUS_BY_CODE = {
  [BUDGET_STATUS_CODE.DRAFT]: BUDGET_STATUS.DRAFT,
  [BUDGET_STATUS_CODE.PENDING_APPROVAL]: BUDGET_STATUS.PENDING,
  [BUDGET_STATUS_CODE.APPROVED]: BUDGET_STATUS.APPROVED,
  [BUDGET_STATUS_CODE.EXECUTING]: BUDGET_STATUS.RUNNING,
  [BUDGET_STATUS_CODE.COMPLETED]: BUDGET_STATUS.COMPLETED,
  [BUDGET_STATUS_CODE.CLOSED]: BUDGET_STATUS.CLOSED,
};

const getBudgetStatusCode = (status) => normalizeStatus('budget', status);
const getBudgetStatusValue = (status) =>
  BUDGET_STATUS_BY_CODE[getBudgetStatusCode(status)] || status;
const isBudgetStatus = (status, code) => getBudgetStatusCode(status) === code;

function createBudgetError(message, code = 'VALIDATION_ERROR', statusCode = 400) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

function assertBudgetTransition(currentStatus, nextStatus) {
  const currentCode = getBudgetStatusCode(currentStatus);
  const nextCode = getBudgetStatusCode(nextStatus);
  if (currentCode === nextCode) return;

  if (!isValidTransition('budget', currentCode, nextCode)) {
    throw createBudgetError(`不允许从"${currentStatus}"变更为"${nextStatus}"`);
  }
}

function validateBudgetDateRange(startDate, endDate) {
  let normalizedStartDate;
  let normalizedEndDate;
  try {
    normalizedStartDate = normalizeDateInput(startDate, '预算开始日期');
    normalizedEndDate = normalizeDateInput(endDate, '预算结束日期');
  } catch (error) {
    throw createBudgetError(error.message);
  }
  if (normalizedStartDate > normalizedEndDate) {
    throw createBudgetError('预算开始日期不能晚于结束日期');
  }
  return { startDate: normalizedStartDate, endDate: normalizedEndDate };
}

function normalizeOptionalBudgetId(value, fieldName) {
  if (value === null || value === undefined || value === '') return null;
  return safeParseId(value, fieldName);
}

function normalizeBudgetYear(value) {
  const year = safeParseId(value, '预算年度');
  if (year > 9999) throw createBudgetError('预算年度必须在1到9999之间');
  return year;
}

function normalizeBudgetDetails(details = []) {
  if (!Array.isArray(details)) throw createBudgetError('预算明细必须为数组');
  const seenDetailKeys = new Set();

  return details.map((detail, index) => {
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) {
      throw createBudgetError(`第${index + 1}行预算明细格式无效`);
    }
    const accountId = safeParseId(detail.account_id, `第${index + 1}行预算明细会计科目`);
    const budgetAmount = requirePositiveMoney(detail.budget_amount, `第${index + 1}行预算金额`);
    const thresholdInput = detail.warning_threshold ?? 80;
    const warningThreshold = Number(thresholdInput);
    if (
      !['number', 'string'].includes(typeof thresholdInput) ||
      (typeof thresholdInput === 'string' && !thresholdInput.trim()) ||
      !Number.isFinite(warningThreshold) ||
      warningThreshold < 0 ||
      warningThreshold > 100
    ) {
      throw createBudgetError(`第${index + 1}行预警阈值必须在0到100之间`);
    }

    const departmentId = normalizeOptionalBudgetId(
      detail.department_id,
      `第${index + 1}行预算明细部门`
    );
    const detailKey = `${accountId}:${departmentId || 'all'}`;
    if (seenDetailKeys.has(detailKey)) {
      throw createBudgetError(`第${index + 1}行预算明细和前面行的科目/部门重复`);
    }
    seenDetailKeys.add(detailKey);

    return {
      account_id: accountId,
      department_id: departmentId,
      budget_amount: budgetAmount,
      warning_threshold: Precision.round2(thresholdInput),
      description: detail.description || null,
    };
  });
}

function getBudgetTotalAmount(totalAmount, normalizedDetails) {
  const amount =
    normalizedDetails.length > 0
      ? sumMoney(normalizedDetails.map((detail) => detail.budget_amount))
      : totalAmount;
  if (amount === null || amount === undefined || amount === '') {
    throw createBudgetError('预算总额必须为有效金额');
  }
  try {
    return normalizeOpeningAmount(amount, '预算总额');
  } catch (error) {
    throw createBudgetError(error.message);
  }
}

async function assertBudgetReferences(connection, details, departmentId) {
  const references = [
    [
      'gl_accounts',
      'is_active = 1',
      details.map((detail) => detail.account_id),
      '预算明细会计科目',
    ],
    [
      'departments',
      'status = 1',
      [departmentId, ...details.map((detail) => detail.department_id)],
      '预算部门',
    ],
  ];
  for (const [table, activeCondition, referencedIds, label] of references) {
    const ids = [...new Set(referencedIds.filter((id) => id !== null))].sort((a, b) => a - b);
    if (!ids.length) continue;
    const [rows] = await connection.execute(
      `SELECT id FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')}) AND ${activeCondition}
       ORDER BY id LOCK IN SHARE MODE`,
      ids
    );
    const available = new Set(rows.map((row) => Number(row.id)));
    if (ids.some((id) => !available.has(id))) {
      throw createBudgetError(`${label}不存在或已停用，请刷新后重新选择`);
    }
  }
}

function parseLimit(value, defaultValue = 20) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return defaultValue;
  return Math.min(parsed, 100);
}

function parseOffset(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed < 0) return 0;
  return parsed;
}

function buildBudgetListFilter(filters = {}) {
  let sql = '';
  const params = [];

  for (const field of ['budget_year', 'budget_type']) {
    if (filters[field]) {
      sql += ` AND b.${field} = ?`;
      params.push(filters[field]);
    }
  }
  if (filters.status) {
    sql += ' AND b.status = ?';
    params.push(getBudgetStatusValue(filters.status));
  }
  if (filters.department_id) {
    sql += ` AND (
      b.department_id = ?
      OR EXISTS (
        SELECT 1 FROM budget_details bd_filter
        WHERE bd_filter.budget_id = b.id AND bd_filter.department_id = ?
      )
    )`;
    params.push(filters.department_id, filters.department_id);
  }
  if (filters.keyword) {
    sql += ' AND (b.budget_no LIKE ? OR b.budget_name LIKE ?)';
    const keyword = `%${filters.keyword}%`;
    params.push(keyword, keyword);
  }
  return { sql, params };
}

const budgetModel = {
  // ==================== 预算主表操作 ====================

  /**
   * 创建预算
   * @param {Object} budgetData - 预算数据
   * @param {Array} details - 预算明细数组
   * @param {Object} connection - 数据库连接（可选）
   * @returns {Promise<number>} 预算ID
   */
  createBudget: async (budgetData, details = [], connection = null) => {
    const conn = connection || (await db.pool.getConnection());
    const useTransaction = !connection;

    try {
      if (useTransaction) await conn.beginTransaction();

      const {
        budget_no,
        budget_name,
        budget_year,
        budget_type,
        department_id,
        start_date,
        end_date,
        total_amount,
        description,
        created_by,
      } = budgetData;
      const { startDate, endDate } = validateBudgetDateRange(start_date, end_date);
      const normalizedDetails = normalizeBudgetDetails(details);
      const resolvedTotalAmount = getBudgetTotalAmount(total_amount, normalizedDetails);
      const departmentId = normalizeOptionalBudgetId(department_id, '预算部门');
      const createdBy = normalizeOptionalBudgetId(created_by, '预算创建人');
      const budgetYear = normalizeBudgetYear(budget_year);
      await assertBudgetReferences(conn, normalizedDetails, departmentId);

      // 插入预算主表
      const [result] = await conn.execute(
        `
        INSERT INTO budgets (
          budget_no, budget_name, budget_year, budget_type, department_id,
          start_date, end_date, total_amount, status, description, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          budget_no,
          budget_name,
          budgetYear,
          budget_type || '年度预算',
          departmentId,
          startDate,
          endDate,
          resolvedTotalAmount,
          BUDGET_STATUS.DRAFT,
          description || null,
          createdBy,
        ]
      );

      const budgetId = result.insertId;

      // 插入预算明细
      if (normalizedDetails.length > 0) {
        for (const detail of normalizedDetails) {
          await conn.execute(
            `
            INSERT INTO budget_details (
              budget_id, account_id, department_id, budget_amount,
              warning_threshold, description
            ) VALUES (?, ?, ?, ?, ?, ?)
          `,
            [
              budgetId,
              detail.account_id,
              detail.department_id,
              detail.budget_amount,
              detail.warning_threshold,
              detail.description,
            ]
          );
        }
      }

      if (useTransaction) await conn.commit();

      logger.info('预算创建成功', { budgetId, budget_no });
      return budgetId;
    } catch (error) {
      if (useTransaction) await conn.rollback();
      logger.error('创建预算失败:', error);
      throw error;
    } finally {
      if (useTransaction) conn.release();
    }
  },

  /**
   * 获取预算列表
   * @param {Object} filters - 筛选条件
   * @returns {Promise<Array>} 预算列表
   */
  getBudgets: async (filters = {}) => {
    try {
      let query = `
        SELECT
          b.*,
          d.name as department_name,
          u.real_name as creator_name,
          ${budgetTotalActualAmountSql({ budgetAlias: 'b' })} as real_used_amount
        FROM budgets b
        LEFT JOIN departments d ON b.department_id = d.id
        LEFT JOIN users u ON b.created_by = u.id
        WHERE 1=1
      `;

      const { sql, params } = buildBudgetListFilter(filters);
      query += sql;

      query += ' ORDER BY b.created_at DESC';

      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
      if (filters.limit) {
        const limitNum = parseLimit(filters.limit);
        const offsetNum = parseOffset(filters.offset);
        query += ` LIMIT ${limitNum} OFFSET ${offsetNum}`;
      }

      const [budgets] = await db.pool.execute(query, params);

      // 用实时计算的real_used_amount覆盖主表的used_amount
      const processedBudgets = budgets.map((b) => {
        const usedAmount = roundMoney(b.real_used_amount);
        return {
          ...b,
          used_amount: usedAmount,
          remaining_amount: Precision.sub(roundMoney(b.total_amount), usedAmount),
        };
      });

      return processedBudgets;
    } catch (error) {
      logger.error('获取预算列表失败:', error);
      throw error;
    }
  },

  /**
   * 获取预算总数
   * @param {Object} filters - 筛选条件
   * @returns {Promise<number>} 总数
   */
  getBudgetsCount: async (filters = {}) => {
    try {
      const { sql, params } = buildBudgetListFilter(filters);
      const [result] = await db.pool.execute(
        `SELECT COUNT(*) as total FROM budgets b WHERE 1=1${sql}`,
        params
      );
      return result[0].total;
    } catch (error) {
      logger.error('获取预算总数失败:', error);
      throw error;
    }
  },

  /** 汇总全部筛选结果，不受列表分页影响；已用金额与列表使用同一实时凭证口径。 */
  getBudgetsSummary: async (filters = {}) => {
    try {
      const { sql, params } = buildBudgetListFilter(filters);
      const [rows] = await db.pool.execute(
        `SELECT
          COUNT(*) AS total_count,
          COALESCE(SUM(CASE WHEN b.status IN (?, ?) THEN 1 ELSE 0 END), 0) AS executing_count,
          COALESCE(SUM(b.total_amount), 0) AS total_amount,
          COALESCE(SUM(${budgetTotalActualAmountSql({ budgetAlias: 'b' })}), 0) AS used_amount
        FROM budgets b WHERE 1=1${sql}`,
        [BUDGET_STATUS.RUNNING, BUDGET_STATUS_CODE.EXECUTING, ...params]
      );
      const row = rows[0] || {};
      return {
        totalCount: Number(row.total_count || 0),
        executingCount: Number(row.executing_count || 0),
        totalAmount: Number(row.total_amount || 0),
        usedAmount: Number(row.used_amount || 0),
      };
    } catch (error) {
      logger.error('获取预算汇总失败:', error);
      throw error;
    }
  },

  /**
   * 根据ID获取预算详情
   * @param {number} id - 预算ID
   * @returns {Promise<Object>} 预算详情
   */
  getBudgetById: async (id) => {
    try {
      const [budgets] = await db.pool.execute(
        `
        SELECT
          b.*,
          d.name as department_name,
          u.real_name as creator_name,
          approver.real_name as approver_name
        FROM budgets b
        LEFT JOIN departments d ON b.department_id = d.id
        LEFT JOIN users u ON b.created_by = u.id
        LEFT JOIN users approver ON b.approved_by = approver.id
        WHERE b.id = ?
      `,
        [id]
      );

      if (budgets.length === 0) return null;

      const budget = budgets[0];

      // 获取预算明细，同时实时计算实际执行金额
      const [details] = await db.pool.execute(
        `
        SELECT
          bd.*,
          a.account_code,
          a.account_name,
          d.name as department_name,
          ${budgetDetailActualAmountSql({ budgetAlias: 'b2', detailAlias: 'bd' })} as actual_amount
        FROM budget_details bd
        JOIN budgets b2 ON b2.id = bd.budget_id
        LEFT JOIN gl_accounts a ON bd.account_id = a.id
        LEFT JOIN departments d ON bd.department_id = d.id
        WHERE bd.budget_id = ?
        ORDER BY bd.id
      `,
        [id]
      );

      // 用实时数据覆盖used_amount和remaining_amount
      budget.details = details.map((item) => {
        const actual = roundMoney(item.actual_amount);
        const budgetAmt = roundMoney(item.budget_amount);
        return {
          ...item,
          used_amount: actual,
          remaining_amount: Precision.sub(budgetAmt, actual),
        };
      });

      // 主表也同步
      const totalUsed = sumMoney(budget.details.map((item) => item.used_amount));
      budget.used_amount = totalUsed;
      budget.remaining_amount = Precision.sub(roundMoney(budget.total_amount), totalUsed);

      return budget;
    } catch (error) {
      logger.error('获取预算详情失败:', error);
      throw error;
    }
  },

  /**
   * 更新预算
   * @param {number} id - 预算ID
   * @param {Object} budgetData - 预算数据
   * @returns {Promise<boolean>} 是否成功
   */
  updateBudget: async (id, budgetData, details = null) => {
    const budgetId = safeParseId(id, '预算ID');
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [budgets] = await connection.execute(
        'SELECT id, status, created_by FROM budgets WHERE id = ? FOR UPDATE',
        [budgetId]
      );

      if (budgets.length === 0) {
        throw createBudgetError('预算不存在', 'NOT_FOUND', 404);
      }

      if (!isBudgetStatus(budgets[0].status, BUDGET_STATUS_CODE.DRAFT)) {
        throw createBudgetError('只有草稿状态的预算允许修改');
      }

      const {
        budget_name,
        budget_year,
        budget_type,
        department_id,
        start_date,
        end_date,
        total_amount,
        description,
      } = budgetData;
      const { startDate, endDate } = validateBudgetDateRange(start_date, end_date);
      let normalizedDetails;
      const replaceDetails = details !== null;
      if (replaceDetails) {
        normalizedDetails = normalizeBudgetDetails(details);
      } else {
        const [storedDetails] = await connection.execute(
          'SELECT account_id, department_id, budget_amount, warning_threshold, description FROM budget_details WHERE budget_id = ? ORDER BY id',
          [budgetId]
        );
        normalizedDetails = normalizeBudgetDetails(storedDetails);
      }
      const resolvedTotalAmount = getBudgetTotalAmount(total_amount, normalizedDetails);
      const departmentId = normalizeOptionalBudgetId(department_id, '预算部门');
      const budgetYear = normalizeBudgetYear(budget_year);
      await assertBudgetReferences(connection, normalizedDetails, departmentId);

      const [result] = await connection.execute(
        `
        UPDATE budgets
        SET budget_name = ?, budget_year = ?, budget_type = ?, department_id = ?,
            start_date = ?, end_date = ?, total_amount = ?, description = ?
        WHERE id = ?
      `,
        [
          budget_name,
          budgetYear,
          budget_type,
          departmentId,
          startDate,
          endDate,
          resolvedTotalAmount,
          description ?? null,
          budgetId,
        ]
      );

      if (replaceDetails) {
        await connection.execute('DELETE FROM budget_details WHERE budget_id = ?', [budgetId]);
        for (const detail of normalizedDetails) {
          await connection.execute(
            `INSERT INTO budget_details
              (budget_id, account_id, department_id, budget_amount, warning_threshold, description)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              budgetId,
              detail.account_id,
              detail.department_id,
              detail.budget_amount,
              detail.warning_threshold,
              detail.description,
            ]
          );
        }
      }

      await connection.commit();
      logger.info('预算更新成功', { id });
      return result.affectedRows > 0;
    } catch (error) {
      await connection.rollback();
      logger.error('更新预算失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 删除预算
   * @param {number} id - 预算ID
   * @returns {Promise<boolean>} 是否成功
   */
  deleteBudget: async (id) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [budgets] = await connection.execute(
        'SELECT id, status FROM budgets WHERE id = ? FOR UPDATE',
        [id]
      );

      if (budgets.length === 0) {
        throw createBudgetError('预算不存在', 'NOT_FOUND', 404);
      }

      if (!isBudgetStatus(budgets[0].status, BUDGET_STATUS_CODE.DRAFT)) {
        throw createBudgetError('只有草稿状态的预算允许删除');
      }

      // 级联删除关联数据
      await connection.execute('DELETE FROM budget_warnings WHERE budget_id = ?', [id]);
      await connection.execute('DELETE FROM budget_execution WHERE budget_id = ?', [id]);
      await connection.execute('DELETE FROM budget_details WHERE budget_id = ?', [id]);
      const [result] = await connection.execute('DELETE FROM budgets WHERE id = ?', [id]);

      await connection.commit();
      logger.info('预算及关联数据删除成功', { id });
      return result.affectedRows > 0;
    } catch (error) {
      await connection.rollback();
      logger.error('删除预算失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 更新预算状态
   * @param {number} id - 预算ID
   * @param {string} status - 新状态
   * @param {Object} extraData - 额外数据（如审批人、审批时间）
   * @returns {Promise<boolean>} 是否成功
   */
  updateBudgetStatus: async (id, status, extraData = {}) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [budgets] = await connection.execute(
        'SELECT id, status, created_by FROM budgets WHERE id = ? FOR UPDATE',
        [id]
      );

      if (budgets.length === 0) {
        throw createBudgetError('预算不存在', 'NOT_FOUND', 404);
      }

      const normalizedStatus = getBudgetStatusValue(status);

      assertBudgetTransition(budgets[0].status, normalizedStatus);

      if (
        extraData.approved_by &&
        Number(budgets[0].created_by) === Number(extraData.approved_by)
      ) {
        throw createBudgetError('预算制单人与审批人必须分离');
      }

      if (isBudgetStatus(normalizedStatus, BUDGET_STATUS_CODE.PENDING_APPROVAL)) {
        const [detailCount] = await connection.execute(
          'SELECT COUNT(*) AS count FROM budget_details WHERE budget_id = ?',
          [id]
        );
        if ((detailCount[0]?.count || 0) === 0) {
          throw createBudgetError('预算没有明细项，无法提交审批');
        }
      }

      let query = 'UPDATE budgets SET status = ?';
      const params = [normalizedStatus];

      if (extraData.approval_status) {
        query += ', approval_status = ?';
        params.push(extraData.approval_status);
      }

      if (extraData.approved_by) {
        query += ', approved_by = ?, approved_at = NOW()';
        params.push(extraData.approved_by);
      }

      if (isBudgetStatus(normalizedStatus, BUDGET_STATUS_CODE.PENDING_APPROVAL)) {
        query += ', approved_by = NULL, approved_at = NULL';
      }

      query += ' WHERE id = ?';
      params.push(id);

      const [result] = await connection.execute(query, params);

      await connection.commit();
      logger.info('预算状态更新成功', { id, status: normalizedStatus });
      return result.affectedRows > 0;
    } catch (error) {
      await connection.rollback();
      logger.error('更新预算状态失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  // ==================== 预算明细操作 ====================

  /**
   * 更新预算明细的已使用金额
   * @param {number} detailId - 明细ID
   * @param {number} amount - 金额
   * @param {Object} connection - 数据库连接（可选）
   * @returns {Promise<boolean>} 是否成功
   */
  updateBudgetDetailUsedAmount: async (detailId, amount, connection = null) => {
    const conn = connection || db.pool;

    try {
      const [result] = await conn.execute(
        `
        UPDATE budget_details
        SET remaining_amount = budget_amount - (COALESCE(used_amount, 0) + ?),
            used_amount = COALESCE(used_amount, 0) + ?
        WHERE id = ?
      `,
        [amount, amount, detailId]
      );

      logger.info('预算明细已使用金额更新成功', { detailId, amount });
      return result.affectedRows > 0;
    } catch (error) {
      logger.error('更新预算明细已使用金额失败:', error);
      throw error;
    }
  },

  /**
   * 获取预算明细
   * @param {number} budgetId - 预算ID
   * @returns {Promise<Array>} 明细列表
   */
  getBudgetDetails: async (budgetId) => {
    try {
      const [details] = await db.pool.execute(
        `
        SELECT
          bd.*,
          a.account_code,
          a.account_name,
          d.name as department_name
        FROM budget_details bd
        LEFT JOIN gl_accounts a ON bd.account_id = a.id
        LEFT JOIN departments d ON bd.department_id = d.id
        WHERE bd.budget_id = ?
        ORDER BY bd.id
      `,
        [budgetId]
      );

      return details;
    } catch (error) {
      logger.error('获取预算明细失败:', error);
      throw error;
    }
  },

  // ==================== 预算执行操作 ====================

  /**
   * 创建预算执行记录
   * @param {Object} executionData - 执行数据
   * @param {Object} connection - 数据库连接（可选）
   * @returns {Promise<number>} 执行ID
   */
  createBudgetExecution: async (executionData, connection = null) => {
    const conn = connection || db.pool;

    try {
      const {
        budget_id,
        budget_detail_id,
        execution_date,
        execution_amount,
        document_type,
        document_id,
        document_no,
        gl_entry_id,
        description,
        created_by,
      } = executionData;

      const [result] = await conn.execute(
        `
        INSERT INTO budget_execution (
          budget_id, budget_detail_id, execution_date, execution_amount,
          document_type, document_id, document_no, gl_entry_id, description, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
        [
          budget_id,
          budget_detail_id,
          execution_date,
          execution_amount,
          document_type,
          document_id,
          document_no,
          gl_entry_id,
          description,
          created_by,
        ]
      );

      logger.info('预算执行记录创建成功', { executionId: result.insertId });
      return result.insertId;
    } catch (error) {
      logger.error('创建预算执行记录失败:', error);
      throw error;
    }
  },

  /**
   * 获取预算执行记录
   * @param {number} budgetId - 预算ID
   * @returns {Promise<Array>} 执行记录列表
   */
  getBudgetExecutions: async (budgetId) => {
    try {
      const [executions] = await db.pool.execute(
        `
        SELECT
          be.*,
          bd.account_id,
          a.account_code,
          a.account_name,
          u.real_name as creator_name
        FROM budget_execution be
        LEFT JOIN budget_details bd ON be.budget_detail_id = bd.id
        LEFT JOIN gl_accounts a ON bd.account_id = a.id
        LEFT JOIN users u ON be.created_by = u.id
        WHERE be.budget_id = ?
        ORDER BY be.execution_date DESC, be.created_at DESC
      `,
        [budgetId]
      );

      return executions;
    } catch (error) {
      logger.error('获取预算执行记录失败:', error);
      throw error;
    }
  },

  // ==================== 预算预警操作 ====================

  /**
   * 创建预算预警
   * @param {Object} warningData - 预警数据
   * @returns {Promise<number>} 预警ID
   */
  createBudgetWarning: async (warningData, connection = null) => {
    const conn = connection || db.pool;
    try {
      const { budget_id, budget_detail_id, warning_type, warning_level, warning_message } =
        warningData;

      const [result] = await conn.execute(
        `
        INSERT INTO budget_warnings (
          budget_id, budget_detail_id, warning_type, warning_level, warning_message
        ) VALUES (?, ?, ?, ?, ?)
      `,
        [budget_id, budget_detail_id, warning_type, warning_level, warning_message]
      );

      logger.info('预算预警创建成功', { warningId: result.insertId });
      return result.insertId;
    } catch (error) {
      logger.error('创建预算预警失败:', error);
      throw error;
    }
  },

  /**
   * 获取预算预警列表
   * @param {Object} filters - 筛选条件
   * @returns {Promise<Array>} 预警列表
   */
  getBudgetWarnings: async (filters = {}) => {
    try {
      let query = `
        SELECT
          bw.*,
          b.budget_no,
          b.budget_name
        FROM budget_warnings bw
        LEFT JOIN budgets b ON bw.budget_id = b.id
        WHERE 1=1
      `;

      const params = [];

      if (filters.budget_id) {
        query += ' AND bw.budget_id = ?';
        params.push(filters.budget_id);
      }

      if (filters.is_read !== undefined) {
        query += ' AND bw.is_read = ?';
        params.push(filters.is_read);
      }

      query += ' ORDER BY bw.created_at DESC';

      const [warnings] = await db.pool.execute(query, params);

      return warnings;
    } catch (error) {
      logger.error('获取预算预警列表失败:', error);
      throw error;
    }
  },

  /**
   * 标记预警为已读
   * @param {number} id - 预警ID
   * @returns {Promise<boolean>} 是否成功
   */
  markWarningAsRead: async (id) => {
    try {
      const [result] = await db.pool.execute(
        'UPDATE budget_warnings SET is_read = TRUE WHERE id = ?',
        [id]
      );

      return result.affectedRows > 0;
    } catch (error) {
      logger.error('标记预警为已读失败:', error);
      throw error;
    }
  },
  /**
   * 获取预算执行分析
   * @param {number} budgetId - 预算ID
   * @returns {Promise<Object>} 预算执行分析报告
   */
  getBudgetAnalysis: async (budgetId) => {
    try {
      // 1. 获取预算主表信息
      const [budgets] = await db.pool.query(
        'SELECT id, budget_no, budget_name, budget_year, budget_type, department_id, start_date, end_date, total_amount, used_amount, remaining_amount, status, approval_status, description, created_by, approved_by, approved_at, created_at, updated_at FROM budgets WHERE id = ?',
        [budgetId]
      );
      if (budgets.length === 0) {
        throw new Error('预算不存在');
      }
      const budget = budgets[0];

      // 2. 获取预算明细，同时实时计算实际发生额（基于日期范围查询凭证明细表）
      const [details] = await db.pool.query(
        `
        SELECT
          bd.*,
          a.account_code,
          a.account_name,
          ${budgetDetailActualAmountSql({ budgetAlias: 'b2', detailAlias: 'bd' })} as actual_amount_calc
        FROM budget_details bd
        JOIN budgets b2 ON b2.id = bd.budget_id
        LEFT JOIN gl_accounts a ON bd.account_id = a.id
        WHERE bd.budget_id = ?
      `,
        [budgetId]
      );

      // 3. 处理数据，计算差异和执行率
      const analysisDetails = details.map((item) => {
        // 使用实时计算的实际金额，如果想用缓存的 used_amount 也可以
        const actualAmount = roundMoney(item.actual_amount_calc);
        const budgetAmount = roundMoney(item.budget_amount);
        const variance = Precision.sub(budgetAmount, actualAmount);
        const executionRate = Precision.mul(Precision.div(actualAmount, budgetAmount), 100);

        return {
          ...item,
          budget_amount: budgetAmount,
          actual_amount: actualAmount,
          variance: variance,
          execution_rate: Precision.round2(executionRate),
          status: executionRate > 100 ? 'over_budget' : executionRate > 80 ? 'warning' : 'normal',
        };
      });

      // 4. 计算汇总数据
      const summary = {
        total_budget: sumMoney(analysisDetails.map((item) => item.budget_amount)),
        total_actual: sumMoney(analysisDetails.map((item) => item.actual_amount)),
      };

      summary.total_variance = Precision.sub(summary.total_budget, summary.total_actual);
      summary.total_execution_rate = Precision.mul(
        Precision.div(summary.total_actual, summary.total_budget),
        100
      );

      return {
        budget,
        details: analysisDetails,
        summary,
      };
    } catch (error) {
      logger.error('获取预算执行分析失败:', error);
      throw error;
    }
  },
};

budgetModel.BUDGET_STATUS_CODE = BUDGET_STATUS_CODE;
budgetModel.getBudgetStatusCode = getBudgetStatusCode;
budgetModel.getBudgetStatusValue = getBudgetStatusValue;
budgetModel.isBudgetStatus = isBudgetStatus;

module.exports = budgetModel;
