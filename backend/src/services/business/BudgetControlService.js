/**
 * 预算控制服务
 *
 * 提供预算控制、预算检查、预算预警等功能
 *
 * @module services/business/BudgetControlService
 */

const budgetModel = require('../../models/budget');
const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const BusinessError = require('../../utils/BusinessError');
const { roundMoney } = require('../../utils/money');
const { toLocalDateString } = require('../../utils/dateUtils');
const {
  budgetDepartmentExpression,
  budgetDetailActualAmountSql,
} = require('../../utils/finance/budgetUsageSql');

class BudgetControlService {
  /**
   * 生成预算编号（防并发冲突：基于MAX编号+1）
   * @param {number} year - 年度
   * @returns {Promise<string>} 预算编号
   */
  static async generateBudgetNo(year, connection = null) {
    try {
      const CodeGeneratorService = require('./CodeGeneratorService');
      // 优先统一编码引擎（并发安全）
      try {
        return await CodeGeneratorService.nextCode('budget', connection);
      } catch (codeError) {
        if (!/编码规则未配置/.test(codeError.message || '')) {
          throw codeError;
        }
        logger.warn('budget 编码规则未配置，回退到事务内序号生成');
      }

      const conn = connection || db.pool;
      const prefix = `BG${year}`;
      const [result] = await conn.execute(
        `SELECT MAX(budget_no) as max_no FROM budgets WHERE budget_no LIKE ? FOR UPDATE`,
        [`${prefix}%`]
      );

      let nextSeq = 1;
      if (result[0].max_no) {
        const currentSeq = parseInt(String(result[0].max_no).replace(prefix, ''), 10);
        nextSeq = (currentSeq || 0) + 1;
      }

      return `${prefix}${String(nextSeq).padStart(3, '0')}`;
    } catch (error) {
      logger.error('生成预算编号失败:', error);
      throw error;
    }
  }

  /**
   * 检查预算是否充足
   * @param {number} accountId - 会计科目ID
   * @param {number} departmentId - 部门ID（可选）
   * @param {number} amount - 金额
   * @param {Date} date - 日期
   * @returns {Promise<Object>} 检查结果
   */
  static async checkBudgetAvailability(
    accountId,
    departmentId,
    amount,
    date,
    connection = null,
    excludeEntryId = null,
    { allowZeroAmount = false } = {}
  ) {
    try {
      const conn = connection || db.pool;
      const requestedAmount = Number.parseFloat(amount);
      if (
        !Number.isFinite(requestedAmount) ||
        requestedAmount < 0 ||
        (!allowZeroAmount && requestedAmount === 0)
      ) {
        return {
          available: false,
          reason: '预算占用金额必须大于0',
          budget: null,
        };
      }

      const normalizedDepartmentId = departmentId ? Number.parseInt(departmentId, 10) : null;
      const departmentExpr = budgetDepartmentExpression('b', 'bd');

      // 查找适用的预算
      let query = `
        SELECT
          b.id as budget_id,
          b.budget_no,
          b.budget_name,
          bd.id as detail_id,
          bd.budget_amount,
          bd.used_amount as cached_used_amount,
          bd.remaining_amount as cached_remaining_amount,
          bd.warning_threshold,
          ${departmentExpr} as effective_department_id,
          ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd', excludeEntryId })} as actual_used,
          COALESCE(
            (
              SELECT SUM(be.execution_amount)
              FROM budget_execution be
              WHERE be.budget_detail_id = bd.id
                AND be.gl_entry_id IS NULL
            ), 0
          ) as reserved_amount
        FROM budgets b
        JOIN budget_details bd ON b.id = bd.budget_id
        WHERE b.status IN ('已审批', '执行中')
          AND bd.account_id = ?
          AND b.start_date <= ?
          AND b.end_date >= ?
      `;

      const params = [accountId, date, date];

      if (normalizedDepartmentId) {
        query += ` AND (${departmentExpr} = ? OR ${departmentExpr} IS NULL)`;
        params.push(normalizedDepartmentId);
      }

      query += ` ORDER BY
        CASE WHEN ${departmentExpr} IS NULL THEN ${normalizedDepartmentId ? '1 ELSE 0' : '0 ELSE 1'} END,
        b.budget_year DESC,
        b.start_date DESC`;
      if (connection) {
        query += ' FOR UPDATE';
      }

      const [budgets] = await conn.execute(query, params);

      if (budgets.length === 0) {
        return {
          available: false,
          reason: '未找到适用的预算',
          budget: null,
          matchedBudgets: [],
        };
      }

      let primaryBudget = budgets[0];
      let highestUsageRate = 0;
      let highestWarningLevel = 'low';
      let needWarning = false;

      for (const b of budgets) {
        if (!normalizedDepartmentId && b.effective_department_id) {
          return {
            available: false,
            reason: '该科目存在部门预算，请选择费用归属成本中心',
            budget: b,
            matchedBudgets: budgets,
          };
        }
        const budgetAmount = roundMoney(Number.parseFloat(b.budget_amount) || 0);
        const usedAmount = roundMoney(
          (Number.parseFloat(b.actual_used) || 0) + (Number.parseFloat(b.reserved_amount) || 0)
        );
        const remainingAmount = roundMoney(budgetAmount - usedAmount);
        b.used_amount = usedAmount;
        b.remaining_amount = remainingAmount;

        if (remainingAmount < roundMoney(requestedAmount)) {
          return {
            available: false,
            reason: '预算余额不足',
            budget: b,
            matchedBudgets: budgets,
            shortage: roundMoney(requestedAmount - remainingAmount),
          };
        }

        const rate = budgetAmount > 0 ? ((usedAmount + requestedAmount) / budgetAmount) * 100 : 0;
        const threshold = Number.parseFloat(b.warning_threshold) || 80;
        const level = rate >= threshold ? 'high' : rate >= threshold - 10 ? 'medium' : 'low';
        b._usageRate = rate;
        b._warningLevel = level;
        b._needWarning = rate >= threshold;

        if (rate >= highestUsageRate) {
          highestUsageRate = rate;
          primaryBudget = b;
        }
        if (level === 'high' || (level === 'medium' && highestWarningLevel === 'low')) {
          highestWarningLevel = level;
        }
        if (b._needWarning) {
          needWarning = true;
        }
      }

      return {
        available: true,
        budget: primaryBudget,
        matchedBudgets: budgets,
        usageRate: highestUsageRate,
        warningLevel: highestWarningLevel,
        needWarning,
      };
    } catch (error) {
      logger.error('检查预算可用性失败:', error);
      throw error;
    }
  }

  /**
   * 执行预算控制（扣减预算）
   * @param {Object} params - 参数
   * @returns {Promise<Object>} 执行结果
   */
  static async executeBudgetControl(params, externalConnection = null) {
    const connection = externalConnection || (await db.pool.getConnection());
    const ownsTransaction = !externalConnection;

    try {
      if (ownsTransaction) {
        await connection.beginTransaction();
      }

      const {
        accountId,
        departmentId,
        amount,
        date,
        documentType,
        documentId,
        documentNo,
        glEntryId,
        description,
        userId,
        skipIfNoBudget = false,
      } = params;

      // 检查预算可用性
      const checkResult = await this.checkBudgetAvailability(
        accountId,
        departmentId,
        amount,
        date,
        connection,
        glEntryId
      );

      if (!checkResult.available) {
        if (skipIfNoBudget && !checkResult.budget) {
          if (ownsTransaction) {
            await connection.commit();
          }
          logger.info('未找到适用预算，跳过预算控制', {
            accountId,
            departmentId,
            amount,
            documentType,
            documentId,
          });
          return {
            success: true,
            skipped: true,
            reason: checkResult.reason,
          };
        }
        throw new BusinessError(checkResult.reason);
      }

      const targets =
        Array.isArray(checkResult.matchedBudgets) && checkResult.matchedBudgets.length > 0
          ? checkResult.matchedBudgets
          : [checkResult.budget];

      let firstExecutionId = null;
      for (const budget of targets) {
        // 更新预算明细的已使用金额
        await budgetModel.updateBudgetDetailUsedAmount(budget.detail_id, amount, connection);

        // 同步更新主表的已使用金额和剩余金额（先算 remaining_amount 以兼容标准 SQL 与 MySQL）
        await connection.execute(
          `UPDATE budgets SET
             remaining_amount = total_amount - (COALESCE(used_amount, 0) + ?),
             used_amount = COALESCE(used_amount, 0) + ?
           WHERE id = ?`,
          [amount, amount, budget.budget_id]
        );

        // 创建预算执行记录
        const executionId = await budgetModel.createBudgetExecution(
          {
            budget_id: budget.budget_id,
            budget_detail_id: budget.detail_id,
            execution_date: date,
            execution_amount: amount,
            document_type: documentType,
            document_id: documentId,
            document_no: documentNo,
            gl_entry_id: glEntryId,
            description: description,
            created_by: userId,
          },
          connection
        );
        if (firstExecutionId === null) firstExecutionId = executionId;

        // 如果需要预警，创建预警记录
        const budgetNeedWarning =
          budget._needWarning !== undefined ? budget._needWarning : checkResult.needWarning;
        const budgetWarningLevel = budget._warningLevel || checkResult.warningLevel;
        const budgetUsageRate =
          budget._usageRate !== undefined ? budget._usageRate : checkResult.usageRate;
        if (budgetNeedWarning) {
          await budgetModel.createBudgetWarning(
            {
              budget_id: budget.budget_id,
              budget_detail_id: budget.detail_id,
              warning_type: '接近预算',
              warning_level: budgetWarningLevel === 'high' ? '高' : '中',
              warning_message: `预算 ${budget.budget_no} 使用率已达 ${Number(budgetUsageRate || 0).toFixed(2)}%`,
            },
            connection
          );
        }
      }

      if (ownsTransaction) {
        await connection.commit();
      }

      logger.info('预算控制执行成功', { executionId: firstExecutionId, amount });

      return {
        success: true,
        executionId: firstExecutionId,
        usageRate: checkResult.usageRate,
      };
    } catch (error) {
      if (ownsTransaction) {
        await connection.rollback();
      }
      logger.error('执行预算控制失败:', error);
      throw error;
    } finally {
      if (ownsTransaction) {
        connection.release();
      }
    }
  }

  /**
   * 冲回/释放已作废业务单据的预算执行与已用额度
   */
  static async reverseBudgetControl(params = {}, externalConnection = null) {
    const connection = externalConnection || (await db.pool.getConnection());
    const ownsTransaction = !externalConnection;

    try {
      if (ownsTransaction) {
        await connection.beginTransaction();
      }

      const {
        documentType,
        documentId,
        documentNo,
        glEntryId = null,
        reversalGlEntryId = null,
        reversalDate = null,
        description = null,
        userId = null,
      } = params;

      const voidDocType = `${documentType || 'document'}_void`;
      const [existingVoidRows] = await connection.execute(
        `SELECT id
           FROM budget_execution
          WHERE document_type = ?
            AND document_id = ?
          LIMIT 1
          FOR UPDATE`,
        [voidDocType, documentId || 0]
      );
      if (Array.isArray(existingVoidRows) && existingVoidRows.length > 0) {
        if (ownsTransaction) await connection.commit();
        return { success: true, skipped: true, reversedCount: 0 };
      }

      const conditions = [];
      const queryParams = [];
      if (documentType && documentId) {
        conditions.push('(document_type = ? AND document_id = ?)');
        queryParams.push(documentType, documentId);
      }
      if (glEntryId) {
        conditions.push('(gl_entry_id = ?)');
        queryParams.push(glEntryId);
      }
      if (conditions.length === 0) {
        if (ownsTransaction) await connection.commit();
        return { success: true, skipped: true, reversedCount: 0 };
      }

      const [executions] = await connection.execute(
        `SELECT id, budget_id, budget_detail_id, execution_date, execution_amount, document_no
           FROM budget_execution
          WHERE (${conditions.join(' OR ')})
            AND execution_amount > 0
          FOR UPDATE`,
        queryParams
      );

      if (!Array.isArray(executions) || executions.length === 0) {
        if (ownsTransaction) await connection.commit();
        return { success: true, skipped: true, reversedCount: 0 };
      }

      const execDate = reversalDate || toLocalDateString(new Date());
      let reversedCount = 0;

      for (const exec of executions) {
        const amount = Number.parseFloat(exec.execution_amount) || 0;
        if (amount <= 0) continue;

        await budgetModel.updateBudgetDetailUsedAmount(exec.budget_detail_id, -amount, connection);

        await connection.execute(
          `UPDATE budgets
              SET remaining_amount = total_amount - GREATEST(0, COALESCE(used_amount, 0) - ?),
                  used_amount = GREATEST(0, COALESCE(used_amount, 0) - ?)
            WHERE id = ?`,
          [amount, amount, exec.budget_id]
        );

        await budgetModel.createBudgetExecution(
          {
            budget_id: exec.budget_id,
            budget_detail_id: exec.budget_detail_id,
            execution_date: execDate,
            execution_amount: -amount,
            document_type: voidDocType,
            document_id: documentId || null,
            document_no: documentNo || exec.document_no || null,
            gl_entry_id: reversalGlEntryId || null,
            description: description || `作废冲回预算执行 #${exec.id}`,
            created_by: userId || null,
          },
          connection
        );
        reversedCount += 1;
      }

      if (ownsTransaction) {
        await connection.commit();
      }
      return { success: true, reversedCount };
    } catch (error) {
      if (ownsTransaction) {
        await connection.rollback();
      }
      logger.error('冲回预算执行失败:', error);
      throw error;
    } finally {
      if (ownsTransaction) {
        connection.release();
      }
    }
  }
}

module.exports = BudgetControlService;
