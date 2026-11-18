/**
 * 预算分析服务
 *
 * 提供预算执行分析、预算差异分析等功能
 *
 * @module services/business/BudgetAnalysisService
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const { budgetDetailActualAmountSql } = require('../../utils/finance/budgetUsageSql');

class BudgetAnalysisService {
  /**
   * 获取预算执行率分析
   * @param {number} budgetId - 预算ID
   * @returns {Promise<Object>} 分析结果
   */
  static async getBudgetExecutionAnalysis(budgetId) {
    try {
      // 获取预算主表信息
      const [budgets] = await db.pool.execute(
        `
        SELECT id, budget_no, budget_name, budget_year, budget_type, department_id, start_date, end_date, total_amount, used_amount, remaining_amount, status, approval_status, description, created_by, approved_by, approved_at, created_at, updated_at FROM budgets WHERE id = ?
      `,
        [budgetId]
      );

      if (budgets.length === 0) {
        throw new Error('预算不存在');
      }

      const budget = budgets[0];

      // 获取预算明细及执行情况（实时从gl_entries计算实际金额）
      const [details] = await db.pool.execute(
        `
        SELECT
          bd.*,
          a.account_code as account_code,
          a.account_name as account_name,
          d.name as department_name,
          ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} as actual_used,
          ROUND(
            ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })}
            / NULLIF(bd.budget_amount, 0) * 100, 2
          ) as execution_rate
        FROM budget_details bd
        JOIN budgets b ON b.id = bd.budget_id
        LEFT JOIN gl_accounts a ON bd.account_id = a.id
        LEFT JOIN departments d ON bd.department_id = d.id
        WHERE bd.budget_id = ?
        ORDER BY execution_rate DESC
      `,
        [budgetId]
      );

      // 用实时数据覆盖used_amount
      const processedDetails = details.map((d) => ({
        ...d,
        used_amount: parseFloat(d.actual_used) || 0,
        remaining_amount: parseFloat(d.budget_amount || 0) - (parseFloat(d.actual_used) || 0),
      }));

      // 计算总体执行率
      const totalBudgetAmount = processedDetails.reduce(
        (sum, d) => sum + parseFloat(d.budget_amount),
        0
      );
      const totalUsedAmount = processedDetails.reduce(
        (sum, d) => sum + parseFloat(d.used_amount),
        0
      );
      const overallExecutionRate =
        totalBudgetAmount > 0 ? (totalUsedAmount / totalBudgetAmount) * 100 : 0;

      // 分类统计
      const overBudget = processedDetails.filter((d) => d.execution_rate > 100);
      const nearBudget = processedDetails.filter(
        (d) => d.execution_rate >= 80 && d.execution_rate <= 100
      );
      const normalBudget = processedDetails.filter((d) => d.execution_rate < 80);

      return {
        budget: budget,
        overallExecutionRate: overallExecutionRate.toFixed(2),
        totalBudgetAmount: totalBudgetAmount,
        totalUsedAmount: totalUsedAmount,
        totalRemainingAmount: totalBudgetAmount - totalUsedAmount,
        details: processedDetails,
        statistics: {
          overBudget: overBudget.length,
          nearBudget: nearBudget.length,
          normalBudget: normalBudget.length,
        },
      };
    } catch (error) {
      logger.error('获取预算执行率分析失败:', error);
      throw error;
    }
  }

  /**
   * 获取预算差异分析
   * @param {number} budgetId - 预算ID
   * @param {string} startDate - 开始日期
   * @param {string} endDate - 结束日期
   * @returns {Promise<Object>} 分析结果
   */
  static async getBudgetVarianceAnalysis(budgetId, startDate, endDate) {
    try {
      // 获取预算主表以取日期范围
      const [budgets] = await db.pool.execute(
        'SELECT id, budget_no, budget_name, budget_year, budget_type, department_id, start_date, end_date, total_amount, used_amount, remaining_amount, status, approval_status, description, created_by, approved_by, approved_at, created_at, updated_at FROM budgets WHERE id = ?',
        [budgetId]
      );
      if (budgets.length === 0) throw new Error('预算不存在');
      const budget = budgets[0];

      const hasPeriodRange =
        startDate &&
        endDate &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(startDate)) &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(endDate));
      const periodActualSql = hasPeriodRange
        ? budgetDetailActualAmountSql({
            budgetAlias: 'b',
            detailAlias: 'bd',
            startDateExpr: '?',
            endDateExpr: '?',
          })
        : budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' });
      const detailParams = hasPeriodRange ? [startDate, endDate, budgetId] : [budgetId];

      // 获取预算明细（带实时实际金额与期间实际金额）
      const [details] = await db.pool.execute(
        `
        SELECT
          bd.*,
          a.account_code as account_code,
          a.account_name as account_name,
          d.name as department_name,
          ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })} as actual_used,
          ${periodActualSql} as period_actual_used
        FROM budget_details bd
        JOIN budgets b ON b.id = bd.budget_id
        LEFT JOIN gl_accounts a ON bd.account_id = a.id
        LEFT JOIN departments d ON bd.department_id = d.id
        WHERE bd.budget_id = ?
      `,
        detailParams
      );

      // 批量获取所有明细的执行记录笔数（消除 N+1）
      const analysisResults = [];
      let execMap = new Map();
      if (details.length > 0 && hasPeriodRange) {
        const detailIds = details.map((d) => d.id);
        const detailPh = detailIds.map(() => '?').join(',');
        const [allExecs] = await db.pool.execute(
          `SELECT budget_detail_id,
                  SUM(execution_amount) as period_amount,
                  COUNT(*) as execution_count
           FROM budget_execution
           WHERE budget_detail_id IN (${detailPh})
             AND execution_date >= ? AND execution_date <= ?
           GROUP BY budget_detail_id`,
          [...detailIds, startDate, endDate]
        );
        execMap = new Map(allExecs.map((r) => [r.budget_detail_id, r]));
      }

      for (const detail of details) {
        const exec = execMap.get(detail.id) || { period_amount: 0, execution_count: 0 };
        const actualUsed = hasPeriodRange
          ? parseFloat(detail.period_actual_used) || 0
          : parseFloat(detail.actual_used) || 0;
        const periodAmount = parseFloat(detail.period_actual_used ?? exec.period_amount) || 0;
        const executionCount = exec.execution_count || 0;

        // 计算差异（使用实时数据）
        const variance = parseFloat(detail.budget_amount) - actualUsed;
        const varianceRate =
          detail.budget_amount > 0 ? (variance / parseFloat(detail.budget_amount)) * 100 : 0;

        analysisResults.push({
          ...detail,
          used_amount: actualUsed,
          total_used_amount: parseFloat(detail.actual_used) || 0,
          remaining_amount: parseFloat(detail.budget_amount) - actualUsed,
          period_amount: periodAmount,
          execution_count: executionCount,
          variance: variance,
          variance_rate: varianceRate.toFixed(2),
          status: variance < 0 ? '超支' : variance < detail.budget_amount * 0.2 ? '接近' : '正常',
        });
      }

      return {
        budgetId: budgetId,
        period: {
          startDate: startDate || budget.start_date,
          endDate: endDate || budget.end_date,
        },
        details: analysisResults,
      };
    } catch (error) {
      logger.error('获取预算差异分析失败:', error);
      throw error;
    }
  }

  /**
   * 获取部门预算对比分析
   * @param {number} budgetYear - 预算年度
   * @param {string|null} budgetType - 预算类型（可选；未指定时同部门优先取年度预算避免年/季/月3倍叠加）
   * @returns {Promise<Array>} 分析结果
   */
  static async getDepartmentBudgetComparison(budgetYear, budgetType = null) {
    try {
      const params = [budgetYear];
      let typeFilter = `AND (
            b.budget_type = '年度预算'
            OR NOT EXISTS (
              SELECT 1 FROM budgets b_ann
              WHERE b_ann.budget_year = b.budget_year
                AND b_ann.budget_type = '年度预算'
                AND b_ann.status IN ('已审批', '执行中', '已完成')
                AND COALESCE(b_ann.department_id, 0) = COALESCE(b.department_id, 0)
            )
          )`;
      if (budgetType) {
        typeFilter = 'AND b.budget_type = ?';
        params.push(budgetType);
      }

      const [departments] = await db.pool.execute(
        `
        SELECT
          d.id,
          d.name as department_name,
          SUM(bd.budget_amount) as total_budget,
          SUM(${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })}) as total_used,
          SUM(bd.budget_amount - ${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })}) as total_remaining,
          ROUND(
            SUM(${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })})
            / NULLIF(SUM(bd.budget_amount), 0) * 100,
            2
          ) as execution_rate
        FROM budgets b
        JOIN budget_details bd ON bd.budget_id = b.id
        JOIN departments d ON d.id = COALESCE(bd.department_id, b.department_id)
        WHERE b.budget_year = ?
          AND b.status IN ('已审批', '执行中', '已完成')
          ${typeFilter}
        GROUP BY d.id, d.name
        HAVING total_budget > 0
        ORDER BY execution_rate DESC
      `,
        params
      );

      return departments;
    } catch (error) {
      logger.error('获取部门预算对比分析失败:', error);
      throw error;
    }
  }

  /**
   * 获取科目预算趋势分析
   * @param {number} accountId - 会计科目ID
   * @param {number} startYear - 开始年度
   * @param {number} endYear - 结束年度
   * @param {string|null} budgetType - 预算类型（可选）
   * @returns {Promise<Array>} 趋势数据
   */
  static async getAccountBudgetTrend(accountId, startYear, endYear, budgetType = null) {
    try {
      const params = [accountId, startYear, endYear];
      let typeFilter = `AND (
            b.budget_type = '年度预算'
            OR NOT EXISTS (
              SELECT 1 FROM budgets b_ann
              JOIN budget_details bd_ann ON bd_ann.budget_id = b_ann.id
              WHERE b_ann.budget_year = b.budget_year
                AND b_ann.budget_type = '年度预算'
                AND b_ann.status IN ('已审批', '执行中', '已完成')
                AND bd_ann.account_id = bd.account_id
            )
          )`;
      if (budgetType) {
        typeFilter = 'AND b.budget_type = ?';
        params.push(budgetType);
      }

      const [trends] = await db.pool.execute(
        `
        SELECT
          b.budget_year,
          SUM(bd.budget_amount) as budget_amount,
          SUM(${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })}) as used_amount,
          ROUND(
            SUM(${budgetDetailActualAmountSql({ budgetAlias: 'b', detailAlias: 'bd' })})
            / NULLIF(SUM(bd.budget_amount), 0) * 100,
            2
          ) as execution_rate
        FROM budgets b
        JOIN budget_details bd ON b.id = bd.budget_id
        WHERE bd.account_id = ?
          AND b.budget_year >= ?
          AND b.budget_year <= ?
          AND b.status IN ('已审批', '执行中', '已完成')
          ${typeFilter}
        GROUP BY b.budget_year
        ORDER BY b.budget_year
      `,
        params
      );

      return trends;
    } catch (error) {
      logger.error('获取科目预算趋势分析失败:', error);
      throw error;
    }
  }
}

module.exports = BudgetAnalysisService;
