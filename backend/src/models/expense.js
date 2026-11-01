/**
 * expense.js
 * @description 费用管理数据模型
 * @date 2026-01-17
 * @version 1.0.0
 */

const { logger } = require('../utils/logger');
const { softDelete } = require('../utils/softDelete');
const db = require('../config/db');
const { parsePagination, appendPaginationSQL } = require('../utils/safePagination');
const DocumentLinkService = require('../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../constants/documentLinkTypes');
const BudgetControlService = require('../services/business/BudgetControlService');
const VoucherReversalService = require('../services/finance/VoucherReversalService');
const { DOCUMENT_TYPES } = require('../constants/financeConstants');
const { currentDateString, toLocalDateString } = require('../utils/dateUtils');
const { isTruthyFlag } = require('../utils/finance/settlementMath');

function toDateString(value) {
  if (!value) return currentDateString();
  return toLocalDateString(value);
}

function validateBusinessDate(value, fieldName) {
  const dateString = toDateString(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) {
    throw new Error(`${fieldName}格式必须为YYYY-MM-DD`);
  }
  const [year, month, day] = dateString.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() + 1 !== month ||
    parsed.getUTCDate() !== day
  ) {
    throw new Error(`${fieldName}不是有效日期`);
  }
  return dateString;
}

function normalizePositiveAmount(value, fieldName) {
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`${fieldName}必须大于0`);
  }
  return Math.round(amount * 100) / 100;
}

function normalizeOptionalPositiveInteger(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${fieldName}必须是正整数`);
  }
  return parsed;
}

async function getCostCenterDepartmentId(connection, costCenterId) {
  if (!costCenterId) return null;
  const [rows] = await connection.execute(
    'SELECT department_id FROM cost_centers WHERE id = ? AND (is_active = 1 OR is_active IS NULL) LIMIT 1',
    [costCenterId]
  );
  if (rows.length === 0) {
    throw new Error('成本中心不存在或已停用');
  }
  return rows[0].department_id || null;
}

async function generateExpensePaymentTransactionNumber(connection) {
  const { CodeGenerators } = require('../utils/codeGenerator');
  return await CodeGenerators.generateExpensePaymentCode(connection);
}

async function getEntryNumberById(connection, entryId) {
  if (!entryId) return null;
  const [entries] = await connection.execute('SELECT entry_number FROM gl_entries WHERE id = ?', [
    entryId,
  ]);
  return entries[0]?.entry_number || null;
}

async function linkExpensePaymentDocuments({
  connection,
  expense,
  expenseId,
  bankTransactionId,
  bankTransactionNumber,
  glEntryId,
  createdBy,
}) {
  if (bankTransactionId) {
    await DocumentLinkService.tryAutoLink(
      DocType.EXPENSE,
      expenseId,
      expense.expense_number,
      DocType.BANK_TRANSACTION,
      bankTransactionId,
      bankTransactionNumber,
      createdBy || null,
      connection
    );
  }

  if (!glEntryId) return;

  const glEntryNumber = await getEntryNumberById(connection, glEntryId);
  await DocumentLinkService.tryAutoLink(
    DocType.EXPENSE,
    expenseId,
    expense.expense_number,
    DocType.FINANCE_VOUCHER,
    glEntryId,
    glEntryNumber,
    createdBy || null,
    connection
  );

  if (bankTransactionId) {
    await DocumentLinkService.tryAutoLink(
      DocType.BANK_TRANSACTION,
      bankTransactionId,
      bankTransactionNumber,
      DocType.FINANCE_VOUCHER,
      glEntryId,
      glEntryNumber,
      createdBy || null,
      connection
    );
  }
}

async function getExistingExpensePaymentResult(connection, expense) {
  if (!expense.payment_transaction_id) return null;

  // 调用者已锁费用单；幂等返回不修改账户或流水，不再反序锁流水 -> 账户。
  const [transactions] = await connection.execute(
    `SELECT bt.id, bt.transaction_number, bt.amount, bt.gl_entry_id,
            ba.current_balance, ge.entry_number
     FROM bank_transactions bt
     LEFT JOIN bank_accounts ba ON ba.id = bt.bank_account_id
     LEFT JOIN gl_entries ge ON ge.id = bt.gl_entry_id
     WHERE bt.id = ?
     LIMIT 1`,
    [expense.payment_transaction_id]
  );

  if (transactions.length === 0) {
    throw new Error('费用已标记付款，但关联银行流水不存在，请先修复数据');
  }

  return {
    success: true,
    reused: true,
    transactionNumber: transactions[0].transaction_number,
    transactionId: transactions[0].id,
    glEntryId: transactions[0].gl_entry_id || null,
    glEntryNumber: transactions[0].entry_number || null,
    newBankBalance:
      transactions[0].current_balance !== undefined && transactions[0].current_balance !== null
        ? parseFloat(transactions[0].current_balance)
        : null,
    budgetControl: null,
  };
}

/**
 * 费用管理模块数据库操作
 */
const expenseModel = {
  /**
   * 补齐费用模块默认分类数据，表结构由 Knex migration 管理。
   */
  async initTables() {
    const connection = await db.getConnection();
    try {
      // 表结构由 migrations/20260312000009_baseline_misc_tables.js 管理
      // 仅检查是否需要插入预设数据
      const [categories] = await connection.query(
        'SELECT COUNT(*) as count FROM expense_categories'
      );
      if (categories[0].count === 0) {
        await this.insertDefaultCategories(connection);
      }

      logger.info('费用管理表初始化成功');
      return { success: true };
    } catch (error) {
      logger.error('初始化费用管理表失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 插入预设费用类型
   */
  async insertDefaultCategories(connection) {
    const defaultCategories = [
      // 认证费用
      {
        code: 'CERT',
        name: '认证费用',
        parent_id: null,
        sort_order: 1,
        description: '各类资质认证费用',
      },
      {
        code: 'CERT_ISO',
        name: 'ISO认证',
        parent_code: 'CERT',
        sort_order: 1,
        description: 'ISO体系认证费用',
      },
      {
        code: 'CERT_PROD',
        name: '产品认证',
        parent_code: 'CERT',
        sort_order: 2,
        description: '产品认证费用',
      },
      {
        code: 'CERT_SYS',
        name: '体系认证',
        parent_code: 'CERT',
        sort_order: 3,
        description: '管理体系认证费用',
      },

      // 模具费用
      {
        code: 'MOLD',
        name: '模具费用',
        parent_id: null,
        sort_order: 2,
        description: '生产模具相关费用',
      },
      {
        code: 'MOLD_DEV',
        name: '模具开发',
        parent_code: 'MOLD',
        sort_order: 1,
        description: '新模具开发费用',
      },
      {
        code: 'MOLD_REPAIR',
        name: '模具维修',
        parent_code: 'MOLD',
        sort_order: 2,
        description: '模具维修保养费用',
      },
      {
        code: 'MOLD_DEPREC',
        name: '模具折旧',
        parent_code: 'MOLD',
        sort_order: 3,
        description: '模具折旧费用',
      },

      // 设备费用
      {
        code: 'EQUIP',
        name: '设备费用',
        parent_id: null,
        sort_order: 3,
        description: '非固定资产设备费用',
      },
      {
        code: 'EQUIP_PURCH',
        name: '设备采购',
        parent_code: 'EQUIP',
        sort_order: 1,
        description: '小型设备采购费用',
      },
      {
        code: 'EQUIP_REPAIR',
        name: '设备维修',
        parent_code: 'EQUIP',
        sort_order: 2,
        description: '设备维修保养费用',
      },
      {
        code: 'EQUIP_RENT',
        name: '设备租赁',
        parent_code: 'EQUIP',
        sort_order: 3,
        description: '设备租赁费用',
      },

      // 办公费用
      {
        code: 'OFFICE',
        name: '办公费用',
        parent_id: null,
        sort_order: 4,
        description: '日常办公开销',
      },
      {
        code: 'OFFICE_SUPPLY',
        name: '办公用品',
        parent_code: 'OFFICE',
        sort_order: 1,
        description: '办公用品采购',
      },
      {
        code: 'OFFICE_COMM',
        name: '通讯费',
        parent_code: 'OFFICE',
        sort_order: 2,
        description: '电话网络等通讯费用',
      },
      {
        code: 'OFFICE_UTIL',
        name: '水电费',
        parent_code: 'OFFICE',
        sort_order: 3,
        description: '水电燃气费用',
      },

      // 差旅费用
      {
        code: 'TRAVEL',
        name: '差旅费用',
        parent_id: null,
        sort_order: 5,
        description: '出差相关费用',
      },
      {
        code: 'TRAVEL_TRANS',
        name: '交通费',
        parent_code: 'TRAVEL',
        sort_order: 1,
        description: '机票火车票等',
      },
      {
        code: 'TRAVEL_HOTEL',
        name: '住宿费',
        parent_code: 'TRAVEL',
        sort_order: 2,
        description: '酒店住宿费用',
      },
      {
        code: 'TRAVEL_MEAL',
        name: '餐饮补贴',
        parent_code: 'TRAVEL',
        sort_order: 3,
        description: '出差餐饮补贴',
      },

      // 其他费用
      {
        code: 'OTHER',
        name: '其他费用',
        parent_id: null,
        sort_order: 6,
        description: '其他杂项费用',
      },
      {
        code: 'OTHER_TRAIN',
        name: '培训费',
        parent_code: 'OTHER',
        sort_order: 1,
        description: '员工培训费用',
      },
      {
        code: 'OTHER_CONSULT',
        name: '咨询费',
        parent_code: 'OTHER',
        sort_order: 2,
        description: '咨询服务费用',
      },
      {
        code: 'OTHER_MISC',
        name: '其他',
        parent_code: 'OTHER',
        sort_order: 3,
        description: '其他杂项费用',
      },
    ];

    const categoryIdByCode = new Map();
    for (const cat of defaultCategories) {
      const parentId = cat.parent_code ? categoryIdByCode.get(cat.parent_code) : null;
      if (cat.parent_code && !parentId) {
        throw new Error(`预设费用类型父级不存在: ${cat.parent_code}`);
      }
      await connection.query(
        'INSERT INTO expense_categories (code, name, parent_id, sort_order, description) VALUES (?, ?, ?, ?, ?)',
        [cat.code, cat.name, parentId, cat.sort_order, cat.description]
      );
      const [[created]] = await connection.query(
        'SELECT id FROM expense_categories WHERE code = ? ORDER BY id DESC LIMIT 1',
        [cat.code]
      );
      categoryIdByCode.set(cat.code, created.id);
    }
    logger.info('预设费用类型插入成功');
  },

  // ==================== 费用类型管理 ====================

  /**
   * 获取费用类型列表
   */
  async getExpenseCategories(filters = {}) {
    try {
      let sql = `
        SELECT
          c.id, c.name, c.code, c.parent_id, c.description, c.status, c.sort_order, c.created_at, c.updated_at, c.gl_account_code, c.deleted_at,
          pc.name as parent_name
        FROM expense_categories c
        LEFT JOIN expense_categories pc ON c.parent_id = pc.id
        WHERE c.deleted_at IS NULL
      `;
      const params = [];

      if (filters.status !== undefined) {
        sql += ' AND c.status = ?';
        params.push(filters.status);
      }

      if (filters.parentId !== undefined) {
        if (filters.parentId === null || filters.parentId === 'null') {
          sql += ' AND c.parent_id IS NULL';
        } else {
          sql += ' AND c.parent_id = ?';
          params.push(filters.parentId);
        }
      }

      sql += ' ORDER BY c.sort_order, c.id';

      const [rows] = await db.pool.execute(sql, params);
      return rows;
    } catch (error) {
      logger.error('获取费用类型列表失败:', error);
      throw error;
    }
  },

  /**
   * 获取费用类型树形结构
   */
  async getExpenseCategoryTree(includeInactive = false) {
    try {
      const [rows] = await db.pool.execute(`
        SELECT id, name, code, parent_id, description, status, sort_order, created_at, updated_at, gl_account_code, deleted_at FROM expense_categories
        WHERE ${includeInactive ? '1 = 1' : 'status = 1'} AND deleted_at IS NULL
        ORDER BY sort_order, id
      `);

      // 构建树形结构
      const buildTree = (items, parentId = null) => {
        return items
          .filter((item) => item.parent_id === parentId)
          .map((item) => ({
            ...item,
            children: buildTree(items, item.id),
          }));
      };

      return buildTree(rows);
    } catch (error) {
      logger.error('获取费用类型树形结构失败:', error);
      throw error;
    }
  },

  /**
   * 创建费用类型
   */
  async validateExpenseCategoryAccount(code) {
    if (!code) return;
    const [accounts] = await db.pool.execute(
      'SELECT id, parent_id, is_active FROM gl_accounts WHERE account_code = ?',
      [code]
    );
    let account = accounts[0];
    const visited = new Set();
    while (account) {
      if (!isTruthyFlag(account.is_active) || visited.has(account.id)) break;
      visited.add(account.id);
      if (!account.parent_id) return;
      const [parents] = await db.pool.execute(
        'SELECT id, parent_id, is_active FROM gl_accounts WHERE id = ?',
        [account.parent_id]
      );
      account = parents[0];
    }
    throw Object.assign(new Error('费用科目不存在或科目及上级科目未启用'), {
      code: 'VALIDATION_ERROR',
    });
  },

  async createExpenseCategory(data) {
    try {
      await this.validateExpenseCategoryAccount(data.gl_account_code);
      const [result] = await db.pool.execute(
        `INSERT INTO expense_categories (code, name, parent_id, description, status, sort_order, gl_account_code)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          data.code,
          data.name,
          data.parent_id || null,
          data.description || '',
          data.status ?? 1,
          data.sort_order || 0,
          data.gl_account_code || null,
        ]
      );
      return { id: result.insertId, ...data };
    } catch (error) {
      logger.error('创建费用类型失败:', error);
      throw error;
    }
  },

  /**
   * 更新费用类型
   */
  async updateExpenseCategory(id, data) {
    try {
      await this.validateExpenseCategoryAccount(data.gl_account_code);
      const fields = [];
      const params = [];
      if (data.gl_account_code !== undefined) {
        fields.push('gl_account_code = ?');
        params.push(data.gl_account_code || null);
      }

      if (data.name !== undefined) {
        fields.push('name = ?');
        params.push(data.name);
      }
      if (data.code !== undefined) {
        fields.push('code = ?');
        params.push(data.code);
      }
      if (data.parent_id !== undefined) {
        fields.push('parent_id = ?');
        params.push(data.parent_id);
      }
      if (data.description !== undefined) {
        fields.push('description = ?');
        params.push(data.description);
      }
      if (data.status !== undefined) {
        fields.push('status = ?');
        params.push(data.status);
      }
      if (data.sort_order !== undefined) {
        fields.push('sort_order = ?');
        params.push(data.sort_order);
      }

      if (fields.length === 0) {
        return { success: true, message: '无需更新' };
      }

      params.push(id);
      await db.pool.execute(
        `UPDATE expense_categories SET ${fields.join(', ')} WHERE id = ?`,
        params
      );
      return { success: true };
    } catch (error) {
      logger.error('更新费用类型失败:', error);
      throw error;
    }
  },

  /**
   * 删除费用类型
   */
  async deleteExpenseCategory(id) {
    try {
      // 检查是否有子类型
      const [children] = await db.pool.execute(
        'SELECT COUNT(*) as count FROM expense_categories WHERE parent_id = ? AND deleted_at IS NULL',
        [id]
      );
      if (children[0].count > 0) {
        throw new Error('该类型下存在子类型，无法删除');
      }

      // 检查是否有关联的费用记录
      const [expenses] = await db.pool.execute(
        'SELECT COUNT(*) as count FROM expenses WHERE category_id = ? AND deleted_at IS NULL',
        [id]
      );
      if (expenses[0].count > 0) {
        throw new Error('该类型下存在费用记录，无法删除');
      }

      // ✅ 软删除替代硬删除
      await softDelete(db.pool, 'expense_categories', 'id', id);
      return { success: true };
    } catch (error) {
      logger.error('删除费用类型失败:', error);
      throw error;
    }
  },

  // ==================== 费用记录管理 ====================

  /**
   * 生成费用编号 — 使用统一编码引擎
   */
  async generateExpenseNumber(connection) {
    try {
      const { CodeGenerators } = require('../utils/codeGenerator');
      return await CodeGenerators.generateExpenseCode(connection);
    } catch (error) {
      logger.error('生成费用编号失败:', error);
      throw error;
    }
  },

  /**
   * 创建费用记录
   */
  async createExpense(data) {
    try {
      const expenseNumber = data.expense_number || (await this.generateExpenseNumber());
      const amount = normalizePositiveAmount(data.amount, '费用金额');
      const expenseDate = validateBusinessDate(data.expense_date, '费用日期');

      const [result] = await db.pool.execute(
        `INSERT INTO expenses (
          expense_number, category_id, title, amount, expense_date,
          payee, invoice_number, description, attachment_path,
          status, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          expenseNumber,
          data.category_id,
          data.title,
          amount,
          expenseDate,
          data.payee || null,
          data.invoice_number || null,
          data.description || null,
          data.attachment_path || null,
          'draft',
          data.created_by,
        ]
      );

      return { id: result.insertId, expense_number: expenseNumber };
    } catch (error) {
      logger.error('创建费用记录失败:', error);
      throw error;
    }
  },

  /**
   * 获取费用列表
   */
  async getExpenses(filters = {}, page = 1, pageSize = 20) {
    try {
      const scopeClause = filters.scopeClause || { join: '', where: '', params: [] };
      let whereClause = 'WHERE e.deleted_at IS NULL';
      const params = [];

      if (filters.category_id) {
        whereClause += ' AND e.category_id = ?';
        params.push(filters.category_id);
      }

      if (filters.status) {
        whereClause += ' AND e.status = ?';
        params.push(filters.status);
      }

      if (filters.startDate) {
        whereClause += ' AND e.expense_date >= ?';
        params.push(filters.startDate);
      }

      if (filters.endDate) {
        whereClause += ' AND e.expense_date <= ?';
        params.push(filters.endDate);
      }

      if (filters.keyword) {
        whereClause += ' AND (e.title LIKE ? OR e.expense_number LIKE ? OR e.payee LIKE ?)';
        const kw = `%${filters.keyword}%`;
        params.push(kw, kw, kw);
      }

      if (scopeClause.where) {
        whereClause += scopeClause.where;
        params.push(...(scopeClause.params || []));
      }

      // 获取总数
      const [countResult] = await db.pool.execute(
        `SELECT COUNT(*) as total FROM expenses e ${scopeClause.join || ''} ${whereClause}`,
        params
      );
      // MySQL BigInt 返回字符串，需转换为数字
      const total = parseInt(countResult[0].total, 10) || 0;

      // 获取列表 — 使用安全分页工具
      const { limit: safeLimit, offset: safeOffset } = parsePagination(page, pageSize);
      const paginatedSql = appendPaginationSQL(
        `SELECT
          e.*,
          c.name as category_name,
          c.code as category_code,
          pc.name as parent_category_name,
          u.real_name as created_by_name,
          au.real_name as approved_by_name,
          bt.gl_entry_id as gl_entry_id,
          bt.gl_entry_id as glEntryId,
          ge.voucher_word as voucher_word,
          ge.voucher_word as voucherWord,
          ge.voucher_number as voucher_number,
          ge.voucher_number as voucherNumber,
          ge.entry_number as voucher_entry_number,
          ge.entry_number as voucherEntryNumber,
          CASE
            WHEN ge.voucher_word IS NOT NULL AND ge.voucher_number IS NOT NULL THEN CONCAT(ge.voucher_word, '-', LPAD(ge.voucher_number, 4, '0'))
            WHEN ge.voucher_number IS NOT NULL THEN CAST(ge.voucher_number AS CHAR)
            ELSE ge.entry_number
          END as voucher_display_number,
          CASE
            WHEN ge.voucher_word IS NOT NULL AND ge.voucher_number IS NOT NULL THEN CONCAT(ge.voucher_word, '-', LPAD(ge.voucher_number, 4, '0'))
            WHEN ge.voucher_number IS NOT NULL THEN CAST(ge.voucher_number AS CHAR)
            ELSE ge.entry_number
          END as voucherDisplayNumber
        FROM expenses e
        LEFT JOIN expense_categories c ON e.category_id = c.id
        LEFT JOIN expense_categories pc ON c.parent_id = pc.id
        LEFT JOIN users u ON e.created_by = u.id
        LEFT JOIN users au ON e.approved_by = au.id
        LEFT JOIN bank_transactions bt ON e.payment_transaction_id = bt.id
        LEFT JOIN gl_entries ge ON bt.gl_entry_id = ge.id
        ${scopeClause.join || ''}
        ${whereClause}
        ORDER BY e.created_at DESC`,
        safeLimit,
        safeOffset
      );
      const [rows] = await db.pool.execute(paginatedSql, params);

      return { data: rows, total, page, pageSize };
    } catch (error) {
      logger.error('获取费用列表失败:', error);
      throw error;
    }
  },

  /**
   * 获取费用详情
   */
  async getExpenseById(id) {
    try {
      const [rows] = await db.pool.execute(
        `SELECT
          e.*,
          c.name as category_name,
          c.code as category_code,
          pc.name as parent_category_name,
          u.real_name as created_by_name,
          su.real_name as submitted_by_name,
          au.real_name as approved_by_name,
          ba.account_name as payment_bank_account_name,
          bt.transaction_number as payment_transaction_number,
          bt.gl_entry_id as payment_gl_entry_id,
          ge.entry_number as payment_voucher_number
        FROM expenses e
        LEFT JOIN expense_categories c ON e.category_id = c.id
        LEFT JOIN expense_categories pc ON c.parent_id = pc.id
        LEFT JOIN users u ON e.created_by = u.id
        LEFT JOIN users su ON e.submitted_by = su.id
        LEFT JOIN users au ON e.approved_by = au.id
        LEFT JOIN bank_accounts ba ON e.payment_bank_account_id = ba.id
        LEFT JOIN bank_transactions bt ON e.payment_transaction_id = bt.id
        LEFT JOIN gl_entries ge ON bt.gl_entry_id = ge.id
        WHERE e.id = ?`,
        [id]
      );

      return rows[0] || null;
    } catch (error) {
      logger.error('获取费用详情失败:', error);
      throw error;
    }
  },

  /**
   * 更新费用记录
   */
  async updateExpense(id, data) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      // 只有草稿和驳回状态可以编辑
      const [current] = await connection.execute(
        'SELECT status FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (!current[0] || !['draft', 'rejected'].includes(current[0].status)) {
        throw new Error('当前状态不允许编辑');
      }

      const fields = [];
      const params = [];

      const allowedFields = [
        'category_id',
        'title',
        'amount',
        'expense_date',
        'payee',
        'invoice_number',
        'description',
        'attachment_path',
      ];
      for (const field of allowedFields) {
        if (data[field] !== undefined) {
          fields.push(`${field} = ?`);
          if (field === 'amount') {
            params.push(normalizePositiveAmount(data[field], '费用金额'));
          } else if (field === 'expense_date') {
            params.push(validateBusinessDate(data[field], '费用日期'));
          } else {
            params.push(data[field]);
          }
        }
      }

      if (fields.length === 0) {
        await connection.commit();
        return { success: true, message: '无需更新' };
      }

      // 如果是驳回状态被编辑，重置为草稿
      if (current[0].status === 'rejected') {
        fields.push('status = ?');
        params.push('draft');
      }

      params.push(id);
      await connection.execute(`UPDATE expenses SET ${fields.join(', ')} WHERE id = ?`, params);
      await connection.commit();
      return { success: true };
    } catch (error) {
      await connection.rollback();
      logger.error('更新费用记录失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 提交审批
   */
  async submitExpense(id, userId) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [current] = await connection.execute(
        'SELECT status FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (!current[0] || !['draft', 'rejected'].includes(current[0].status)) {
        throw new Error('当前状态不允许提交审批');
      }

      await connection.execute(
        "UPDATE expenses SET status = 'pending', submitted_by = ?, submitted_at = NOW() WHERE id = ?",
        [userId, id]
      );
      await connection.commit();
      return { success: true };
    } catch (error) {
      await connection.rollback();
      logger.error('提交审批失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 审批费用
   */
  async approveExpense(id, userId, action, remark = '') {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [current] = await connection.execute(
        'SELECT status, created_by, submitted_by FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (!current[0] || current[0].status !== 'pending') {
        throw new Error('当前状态不允许审批');
      }

      // 职责分离(SoD)：不允许审批自己创建或提交的费用单，防止自审自批
      if (userId !== null && userId !== undefined) {
        const approverId = Number(userId);
        const creatorId = Number(current[0].created_by);
        const submitterId = Number(current[0].submitted_by);
        if (approverId === creatorId || approverId === submitterId) {
          throw new Error('不能审批自己创建或提交的费用单');
        }
      }

      const newStatus = action === 'approve' ? 'approved' : 'rejected';
      const [approvalResult] = await connection.execute(
        "UPDATE expenses SET status = ?, approved_by = ?, approved_at = NOW(), approval_remark = ? WHERE id = ? AND status = 'pending'",
        [newStatus, userId, remark, id]
      );
      if (approvalResult.affectedRows !== 1) {
        throw new Error('费用状态已变更，请刷新后重试');
      }
      await connection.commit();
      return { success: true, status: newStatus };
    } catch (error) {
      await connection.rollback();
      logger.error('审批费用失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 付款处理
   * 包含：银行交易记录、银行余额更新、会计凭证生成
   */
  async payExpense(id, paymentData) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      // 1. 验证费用状态
      const [current] = await connection.execute(
        'SELECT id, expense_number, category_id, title, amount, expense_date, payee, invoice_number, description, attachment_path, status, submitted_by, submitted_at, approved_by, approved_at, approval_remark, paid_at, payment_bank_account_id, payment_transaction_id, created_by, created_at, updated_at, dingtalk_instance_id, dingtalk_status, dingtalk_result, dingtalk_submit_time, deleted_at FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (!current[0]) {
        throw new Error('费用记录不存在');
      }
      if (current[0].status === 'paid') {
        const existingPayment = await getExistingExpensePaymentResult(connection, current[0]);
        if (existingPayment) {
          await connection.commit();
          return existingPayment;
        }
        throw new Error('费用已付款，但缺少关联银行流水，请先修复数据');
      }
      if (current[0].status !== 'approved') {
        throw new Error('只有已审批的费用可以付款');
      }
      const expense = current[0];
      const paymentDate = validateBusinessDate(paymentData.payment_date, '付款日期');

      // 2. 验证银行账户
      if (!paymentData.bank_account_id) {
        throw new Error('请选择付款账户');
      }
      const [bankAccounts] = await connection.execute(
        'SELECT id, account_number, account_name, bank_name, branch_name, currency_code, current_balance, opening_balance, account_type, is_active, contact_person, contact_phone, notes, created_at, updated_at, created_by, updated_by, last_transaction_date FROM bank_accounts WHERE id = ? AND is_active = 1 FOR UPDATE',
        [paymentData.bank_account_id]
      );
      if (bankAccounts.length === 0) {
        throw new Error('付款账户不存在或已停用');
      }
      const bankAccount = bankAccounts[0];

      if (String(bankAccount.currency_code || 'CNY').toUpperCase() !== 'CNY') {
        throw new Error('费用按人民币记账，当前不能使用非人民币账户付款');
      }

      // 检查余额是否足够
      const expenseAmount = normalizePositiveAmount(expense.amount, '费用金额');
      if (parseFloat(bankAccount.current_balance) < expenseAmount) {
        throw new Error(
          `账户余额不足，当前余额: ${bankAccount.current_balance}, 需付款: ${expense.amount}`
        );
      }

      const [existingBankTransactions] = await connection.execute(
        `SELECT id, transaction_number
         FROM bank_transactions
         WHERE reference_number = ?
           AND transaction_type = '费用'
           AND COALESCE(status, 'approved') = 'approved'
           AND NOT EXISTS (SELECT 1 FROM gl_entries ge
             WHERE ge.id = bank_transactions.gl_entry_id AND COALESCE(ge.is_reversed, 0) = 1)
         LIMIT 1
         FOR UPDATE`,
        [expense.expense_number]
      );
      if (existingBankTransactions.length > 0) {
        throw new Error(
          `费用付款银行流水已存在，不能重复付款: ${existingBankTransactions[0].transaction_number}`
        );
      }

      const [existingVoucherEntries] = await connection.execute(
        `SELECT id, entry_number
         FROM gl_entries
         WHERE document_number = ?
           AND document_type = ?
           AND COALESCE(is_reversed, 0) = 0
         LIMIT 1
         FOR UPDATE`,
        [expense.expense_number, DOCUMENT_TYPES.EXPENSE]
      );
      if (existingVoucherEntries.length > 0) {
        throw new Error(
          `费用付款凭证已存在，不能重复付款: ${existingVoucherEntries[0].entry_number}`
        );
      }

      // 3. 生成交易流水号
      const txNumber = await generateExpensePaymentTransactionNumber(connection, paymentDate);

      // 4. 创建银行交易记录
      const [bankTransactionResult] = await connection.execute(
        `INSERT INTO bank_transactions
                (transaction_number, bank_account_id, transaction_date, transaction_type,
                amount, reference_number, description, is_reconciled, related_party, status, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txNumber,
          paymentData.bank_account_id,
          paymentDate,
          '费用', // 交易类型
          expenseAmount,
          expense.expense_number,
          `费用付款: ${expense.title}`,
          false, // 未对账
          expense.payee || '内部费用',
          'approved',
          paymentData.created_by || null,
        ]
      );
      const bankTransactionId = bankTransactionResult.insertId;
      let glEntryId = null;
      let expenseAccountId = null;
      let budgetControlResult = null;
      const costCenterId = normalizeOptionalPositiveInteger(
        paymentData.cost_center_id,
        '成本中心ID'
      );
      // 预算部门：优先显式 department_id，其次成本中心映射
      let budgetDepartmentId = normalizeOptionalPositiveInteger(
        paymentData.department_id,
        '部门ID'
      );
      if (!budgetDepartmentId && costCenterId) {
        budgetDepartmentId = await getCostCenterDepartmentId(connection, costCenterId);
      }

      // 5. 更新银行账户余额
      const newBalance = parseFloat(bankAccount.current_balance) - expenseAmount;
      await connection.execute(
        'UPDATE bank_accounts SET current_balance = current_balance - ?, last_transaction_date = ? WHERE id = ?',
        [expenseAmount, paymentDate, paymentData.bank_account_id]
      );

      // 6. 更新费用状态
      await connection.execute(
        `UPDATE expenses SET
                status = 'paid',
                paid_at = ?,
                payment_bank_account_id = ?,
                payment_transaction_id = ?
                WHERE id = ?`,
        [paymentDate, paymentData.bank_account_id, bankTransactionId, id]
      );

      // 7. 生成会计凭证（如果需要）
      try {
        const financeModel = require('./finance');

        // 获取费用类型以确定借方科目
        const [categories] = await connection.execute(
          'SELECT id, name, code, parent_id, description, status, sort_order, created_at, updated_at, gl_account_code, deleted_at FROM expense_categories WHERE id = ?',
          [expense.category_id]
        );

        // 使用 accountingConfig 获取科目编码，避免硬编码
        const { accountingConfig } = require('../config/accountingConfig');
        await accountingConfig.loadFromDatabase(db);
        let debitAccountCode = accountingConfig.getAccountCode('ADMIN_EXPENSE'); // 管理费用
        if (categories.length > 0 && categories[0].gl_account_code) {
          debitAccountCode = categories[0].gl_account_code;
        }
        const creditAccountCode = accountingConfig.getAccountCode('BANK_DEPOSIT');

        // 查找对应的借方科目
        const [debitAccounts] = await connection.execute(
          'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = 1',
          [debitAccountCode]
        );

        // 查找银行存款科目
        const [creditAccounts] = await connection.execute(
          'SELECT id FROM gl_accounts WHERE account_code = ? AND is_active = 1',
          [creditAccountCode]
        );

        if (debitAccounts.length > 0 && creditAccounts.length > 0) {
          // A department budget must reject an unassigned expense before the
          // GL auxiliary validator obscures the actionable cost-center error.
          if (!budgetDepartmentId) {
            const budgetCheck = await BudgetControlService.checkBudgetAvailability(
              debitAccounts[0].id,
              null,
              expenseAmount,
              paymentDate,
              connection
            );
            if (budgetCheck.budget && !budgetCheck.available) throw new Error(budgetCheck.reason);
          }
          // 获取当前会计期间
          const [periods] = await connection.execute(
            `SELECT id FROM gl_periods
             WHERE start_date <= ? AND end_date >= ? AND is_closed = 0
             ORDER BY start_date DESC LIMIT 1`,
            [paymentDate, paymentDate]
          );

          if (periods.length > 0) {
            const entryData = {
              entry_date: paymentDate,
              posting_date: paymentDate,
              document_type: DOCUMENT_TYPES.EXPENSE,
              document_number: expense.expense_number,
              period_id: periods[0].id,
              description: `费用付款: ${expense.title}`,
              // created_by 必须是用户 ID（数字）；禁止写 'system' 字符串
              created_by:
                paymentData.created_by ||
                paymentData.paid_by ||
                expense.approved_by ||
                expense.created_by ||
                null,
              status: 'posted',
              is_posted: 1,
            };

            const entryItems = [
              {
                account_id: debitAccounts[0].id,
                debit_amount: expenseAmount,
                credit_amount: 0,
                cost_center_id: costCenterId,
                department_id: budgetDepartmentId,
                description: `费用: ${expense.title}`,
              },
              {
                account_id: creditAccounts[0].id,
                debit_amount: 0,
                credit_amount: expenseAmount,
                description: `银行付款: ${bankAccount.account_name}`,
              },
            ];

            expenseAccountId = debitAccounts[0].id;
            glEntryId = await financeModel.createEntry(entryData, entryItems, connection);
            await connection.execute('UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?', [
              glEntryId,
              bankTransactionId,
            ]);
            logger.info(`[费用付款] 会计凭证已生成: ${expense.expense_number}`);
          } else {
            throw new Error(`没有开放的会计期间，无法生成费用付款凭证: ${expense.expense_number}`);
          }
        } else {
          throw new Error(
            `会计科目缺失，无法生成费用付款凭证: 借方科目(${debitAccountCode || '未配置'})找到${debitAccounts.length}个, 贷方科目(${creditAccountCode || '未配置'})找到${creditAccounts.length}个`
          );
        }
      } catch (entryError) {
        logger.error(`[费用付款] 会计凭证生成失败: ${entryError.message}`);
        throw new Error(`费用付款凭证生成失败: ${entryError.message}`, { cause: entryError });
      }

      if (expenseAccountId) {
        budgetControlResult = await BudgetControlService.executeBudgetControl(
          {
            accountId: expenseAccountId,
            departmentId: budgetDepartmentId,
            amount: expenseAmount,
            date: paymentDate,
            documentType: 'expense_payment',
            documentId: id,
            documentNo: expense.expense_number,
            glEntryId,
            description: `费用付款: ${expense.title}`,
            userId: paymentData.created_by || null,
            skipIfNoBudget: true,
          },
          connection
        );
      }

      await linkExpensePaymentDocuments({
        connection,
        expense,
        expenseId: id,
        bankTransactionId,
        bankTransactionNumber: txNumber,
        glEntryId,
        createdBy: paymentData.created_by || null,
      });

      await connection.commit();
      logger.info(
        `[费用付款] 付款成功: 费用ID=${id}, 金额=${expenseAmount}, 银行账户余额=${newBalance}`
      );

      return {
        success: true,
        transactionNumber: txNumber,
        transactionId: bankTransactionId,
        glEntryId,
        newBankBalance: newBalance,
        budgetControl: budgetControlResult,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('付款处理失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 删除费用记录
   */
  async deleteExpense(id) {
    try {
      const [current] = await db.pool.execute(
        'SELECT status FROM expenses WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      if (!current[0] || !['draft', 'rejected', 'cancelled'].includes(current[0].status)) {
        throw new Error('当前状态不允许删除');
      }

      // ✅ 软删除替代硬删除
      await softDelete(db.pool, 'expenses', 'id', id);
      return { success: true };
    } catch (error) {
      logger.error('删除费用记录失败:', error);
      throw error;
    }
  },

  /**
   * 取消费用
   */
  async cancelExpense(id) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [current] = await connection.execute(
        'SELECT status FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (!current[0]) {
        throw new Error('费用记录不存在');
      }
      if (current[0].status === 'paid') {
        throw new Error('已付款的费用无法取消');
      }
      if (current[0].status === 'cancelled') {
        await connection.commit();
        return { success: true };
      }

      await connection.execute(
        "UPDATE expenses SET status = 'cancelled', updated_at = NOW() WHERE id = ?",
        [id]
      );
      await connection.commit();
      return { success: true };
    } catch (error) {
      await connection.rollback();
      logger.error('取消费用失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 获取费用统计
   */
  async getExpenseStats(filters = {}) {
    try {
      let whereClause = 'WHERE deleted_at IS NULL';
      const params = [];

      if (filters.startDate) {
        whereClause += ' AND expense_date >= ?';
        params.push(filters.startDate);
      }

      if (filters.endDate) {
        whereClause += ' AND expense_date <= ?';
        params.push(filters.endDate);
      }

      // 总体统计
      const [overview] = await db.pool.execute(
        `SELECT
          COUNT(*) as total_count,
          SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_count,
          SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approved_count,
          SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) as paid_count,
          SUM(CASE WHEN status != 'cancelled' THEN amount ELSE 0 END) as total_amount,
          SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END) as pending_amount,
          SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END) as approved_amount,
          SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END) as paid_amount
        FROM expenses ${whereClause}`,
        params
      );

      // 按类型统计
      const [byCategory] = await db.pool.execute(
        `SELECT
          c.id,
          c.name as category_name,
          c.code as category_code,
          COUNT(e.id) as count,
          SUM(e.amount) as amount
        FROM expense_categories c
        LEFT JOIN expenses e ON c.id = e.category_id AND e.status != 'cancelled'
          ${filters.startDate ? 'AND e.expense_date >= ?' : ''}
          ${filters.endDate ? 'AND e.expense_date <= ?' : ''}
        WHERE c.parent_id IS NULL AND c.status = 1 AND c.deleted_at IS NULL
        GROUP BY c.id
        ORDER BY amount DESC`,
        params
      );

      // 月度趋势（最近6个月）
      const [monthlyTrend] = await db.pool.execute(
        `SELECT
          DATE_FORMAT(expense_date, '%Y-%m') as month,
          COUNT(*) as count,
          SUM(amount) as amount
        FROM expenses
        WHERE status != 'cancelled' AND deleted_at IS NULL
          AND expense_date >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)
        GROUP BY DATE_FORMAT(expense_date, '%Y-%m')
        ORDER BY month`
      );

      return {
        overview: overview[0],
        byCategory,
        monthlyTrend,
      };
    } catch (error) {
      logger.error('获取费用统计失败:', error);
      throw error;
    }
  },

  // ==================== 钉钉审批集成 ====================

  /**
   * 根据钉钉实例ID获取费用记录
   * @param {string} instanceId 钉钉审批实例ID
   */
  async getExpenseByDingtalkInstanceId(instanceId) {
    try {
      const [rows] = await db.pool.execute(
        'SELECT id, expense_number, category_id, title, amount, expense_date, payee, invoice_number, description, attachment_path, status, submitted_by, submitted_at, approved_by, approved_at, approval_remark, paid_at, payment_bank_account_id, payment_transaction_id, created_by, created_at, updated_at, dingtalk_instance_id, dingtalk_status, dingtalk_result, dingtalk_submit_time, deleted_at FROM expenses WHERE dingtalk_instance_id = ? AND deleted_at IS NULL',
        [instanceId]
      );
      return rows[0] || null;
    } catch (error) {
      logger.error('根据钉钉实例ID获取费用失败:', error);
      throw error;
    }
  },

  /**
   * 保存钉钉审批实例ID
   * @param {number} expenseId 费用ID
   * @param {string} instanceId 钉钉审批实例ID
   */
  async saveDingtalkInstanceId(expenseId, instanceId) {
    try {
      await db.pool.execute(
        `UPDATE expenses SET
                    dingtalk_instance_id = ?,
                    dingtalk_status = 'RUNNING',
                    dingtalk_submit_time = NOW()
                WHERE id = ?`,
        [instanceId, expenseId]
      );
      return { success: true };
    } catch (error) {
      logger.error('保存钉钉实例ID失败:', error);
      throw error;
    }
  },

  /**
   * 从钉钉回调更新费用状态（受状态机约束，禁止改动已付款）
   * @param {number} expenseId 费用ID
   * @param {Object} data 更新数据
   */
  async updateExpenseFromDingtalk(expenseId, data) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [rows] = await connection.execute(
        'SELECT id, status FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [expenseId]
      );
      if (!rows[0]) {
        throw new Error('费用记录不存在');
      }

      const currentStatus = rows[0].status;
      if (currentStatus === 'paid') {
        throw new Error('已付款费用不允许通过钉钉回调修改状态');
      }

      const allowedFromPending = new Set(['approved', 'rejected', 'cancelled', 'pending']);
      if (data.status !== undefined) {
        if (currentStatus === 'pending' && !allowedFromPending.has(data.status)) {
          throw new Error(`钉钉回调不允许将费用从 ${currentStatus} 改为 ${data.status}`);
        }
        if (currentStatus !== 'pending' && data.status !== currentStatus) {
          // 非待审状态只允许同步钉钉元数据，不允许改业务状态
          delete data.status;
        }
      }

      const fields = [];
      const params = [];

      if (data.status !== undefined) {
        fields.push('status = ?');
        params.push(data.status);
      }
      if (data.dingtalk_status !== undefined) {
        fields.push('dingtalk_status = ?');
        params.push(data.dingtalk_status);
      }
      if (data.dingtalk_result !== undefined) {
        fields.push('dingtalk_result = ?');
        params.push(data.dingtalk_result);
      }
      if (data.approved_at !== undefined) {
        fields.push('approved_at = ?');
        params.push(data.approved_at);
      }
      if (data.approved_by !== undefined) {
        fields.push('approved_by = ?');
        params.push(data.approved_by);
      }

      if (fields.length === 0) {
        await connection.commit();
        return { success: true };
      }

      params.push(expenseId);
      await connection.execute(`UPDATE expenses SET ${fields.join(', ')} WHERE id = ?`, params);
      await connection.commit();

      logger.info('[Dingtalk] Expense status updated', {
        expenseId,
        status: data.status,
        approvedBy: data.approved_by,
        approvedAt: data.approved_at,
      });
      return { success: true };
    } catch (error) {
      await connection.rollback();
      logger.error('从钉钉更新费用状态失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },

  /**
   * 作废已付款费用：冲销银行流水与总账，状态回退为已审批
   */
  async voidExpensePayment(id, voidData = {}) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const voidedBy = Number.parseInt(voidData.voided_by, 10);
      if (!Number.isInteger(voidedBy) || voidedBy <= 0) {
        throw new Error('voided_by must be a positive integer');
      }
      const voidReason = String(voidData.void_reason || '').trim();
      if (!voidReason) {
        throw new Error('请填写作废原因');
      }

      const [rows] = await connection.execute(
        `SELECT id, expense_number, title, amount, status, payment_bank_account_id, payment_transaction_id
         FROM expenses WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
        [id]
      );
      if (!rows[0]) {
        throw new Error('费用记录不存在');
      }
      const expense = rows[0];
      if (expense.status !== 'paid') {
        throw new Error('仅已付款费用可以作废付款');
      }

      const bankTransactionId = expense.payment_transaction_id;
      let reversalBankTransactionId = null;
      let originalBankEntryId = null;
      if (bankTransactionId) {
        // 先定位并锁账户，再锁流水。定位读可能来自 RR 快照，锁后须核对归属。
        let bankAccountId = expense.payment_bank_account_id;
        if (!bankAccountId) {
          const [locations] = await connection.execute(
            'SELECT bank_account_id FROM bank_transactions WHERE id = ?',
            [bankTransactionId]
          );
          bankAccountId = locations[0]?.bank_account_id;
        }
        if (!bankAccountId) throw new Error('关联银行流水不存在，无法作废付款');
        const [accounts] = await connection.execute(
          'SELECT id FROM bank_accounts WHERE id = ? FOR UPDATE',
          [bankAccountId]
        );
        if (accounts.length === 0) throw new Error('付款账户不存在');

        const [bankTxs] = await connection.execute(
          `SELECT id, transaction_number, bank_account_id, amount, is_reconciled, gl_entry_id
           FROM bank_transactions WHERE id = ? FOR UPDATE`,
          [bankTransactionId]
        );
        if (bankTxs.length === 0) {
          throw new Error('关联银行流水不存在，无法作废付款');
        }
        const bankTx = bankTxs[0];
        if (Number(bankTx.bank_account_id) !== Number(bankAccountId)) {
          throw new Error('关联银行流水账户已变更，请刷新后重试');
        }
        originalBankEntryId = bankTx.gl_entry_id;
        if (isTruthyFlag(bankTx.is_reconciled)) {
          throw new Error('关联银行流水已对账，请先取消对账后再作废付款');
        }

        const reversalDate = currentDateString();
        const reversalNumber = `${bankTx.transaction_number}-VOID`;
        const [reversalBankTransaction] = await connection.execute(
          `INSERT INTO bank_transactions
           (transaction_number, bank_account_id, transaction_date, transaction_type,
            amount, reference_number, description, is_reconciled, related_party, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            reversalNumber,
            bankTx.bank_account_id,
            reversalDate,
            '转入',
            bankTx.amount,
            expense.expense_number,
            `冲销费用付款 - 原因: ${voidReason}`,
            false,
            '内部费用',
            'approved',
            voidedBy,
          ]
        );
        reversalBankTransactionId = reversalBankTransaction.insertId;
        await DocumentLinkService.createLink(
          {
            source_type: DocType.BANK_TRANSACTION,
            source_id: bankTx.id,
            source_code: bankTx.transaction_number,
            target_type: DocType.BANK_TRANSACTION,
            target_id: reversalBankTransactionId,
            target_code: reversalNumber,
            link_type: 'related',
            remark: `费用付款冲销: ${expense.expense_number}`,
            created_by: voidedBy,
          },
          connection
        );
        await connection.execute(
          'UPDATE bank_accounts SET current_balance = current_balance + ?, last_transaction_date = ? WHERE id = ?',
          [bankTx.amount, reversalDate, bankTx.bank_account_id]
        );
      }

      const reversedEntries = await VoucherReversalService.reverseBusinessVouchers(connection, {
        sourceType: 'expense',
        sourceId: expense.id,
        documentNumber: expense.expense_number,
        documentType: DOCUMENT_TYPES.EXPENSE,
        voidedBy,
        reason: `冲销费用付款 - 原因: ${voidReason}`,
      });
      if (reversalBankTransactionId) {
        const reversed =
          reversedEntries.find(
            (entry) => Number(entry.originalEntryId) === Number(originalBankEntryId)
          ) || (reversedEntries.length === 1 ? reversedEntries[0] : null);
        if (!reversed) throw new Error('费用冲销流水缺少对应的冲销凭证');
        await connection.execute('UPDATE bank_transactions SET gl_entry_id = ? WHERE id = ?', [
          reversed.entryId,
          reversalBankTransactionId,
        ]);
      }

      await connection.execute(
        `UPDATE expenses SET
           status = 'approved',
           paid_at = NULL,
           payment_bank_account_id = NULL,
           payment_transaction_id = NULL
         WHERE id = ?`,
        [id]
      );

      await connection.commit();
      logger.info(`[费用付款作废] expense#${id} ${expense.expense_number}`);
      return { success: true };
    } catch (error) {
      await connection.rollback();
      logger.error('作废费用付款失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  },
};

module.exports = expenseModel;
