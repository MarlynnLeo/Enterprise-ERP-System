function budgetDepartmentExpression(budgetAlias = 'b', detailAlias = 'bd') {
  return `COALESCE(${detailAlias}.department_id, ${budgetAlias}.department_id)`;
}

function budgetDepartmentPredicate(
  budgetAlias = 'b',
  detailAlias = 'bd',
  costCenterAlias = 'cc_budget',
  itemAlias = 'gei'
) {
  const departmentExpr = budgetDepartmentExpression(budgetAlias, detailAlias);
  return `(
                ${departmentExpr} IS NULL
                OR COALESCE(${itemAlias}.department_id, ${costCenterAlias}.department_id) = ${departmentExpr}
              )`;
}

function budgetDetailActualAmountSql({
  budgetAlias = 'b',
  detailAlias = 'bd',
  costCenterAlias = 'cc_budget',
  excludeEntryId = null,
  startDateExpr = null,
  endDateExpr = null,
} = {}) {
  const excludedId = Number(excludeEntryId);
  const excludeCurrentEntry =
    Number.isSafeInteger(excludedId) && excludedId > 0 ? `AND ge.id <> ${excludedId}` : '';
  const startExpr = startDateExpr || `${budgetAlias}.start_date`;
  const endExpr = endDateExpr || `${budgetAlias}.end_date`;
  return `COALESCE(
            (
              SELECT SUM(COALESCE(gei.debit_amount, 0) - COALESCE(gei.credit_amount, 0))
              FROM gl_entry_items gei
              JOIN gl_entries ge ON gei.entry_id = ge.id
              LEFT JOIN cost_centers ${costCenterAlias} ON ${costCenterAlias}.id = gei.cost_center_id
              WHERE gei.account_id = ${detailAlias}.account_id
                ${excludeCurrentEntry}
                AND ge.entry_date BETWEEN ${startExpr} AND ${endExpr}
                AND ge.is_posted = 1
                AND COALESCE(ge.document_type, '') NOT IN ('profit_loss_transfer', 'year_end_transfer')
                AND COALESCE(ge.document_type, '') NOT IN ('损益结转', '年度结转')
                AND ${budgetDepartmentPredicate(budgetAlias, detailAlias, costCenterAlias)}
            ), 0
          )`;
}

function budgetTotalActualAmountSql({
  budgetAlias = 'b',
  detailAlias = 'bd_usage',
  costCenterAlias = 'cc_budget_usage',
} = {}) {
  return `COALESCE(
            (
              SELECT SUM(COALESCE(gei.debit_amount, 0) - COALESCE(gei.credit_amount, 0))
              FROM budget_details ${detailAlias}
              JOIN gl_entry_items gei ON gei.account_id = ${detailAlias}.account_id
              JOIN gl_entries ge ON gei.entry_id = ge.id
              LEFT JOIN cost_centers ${costCenterAlias} ON ${costCenterAlias}.id = gei.cost_center_id
              WHERE ${detailAlias}.budget_id = ${budgetAlias}.id
                AND ge.entry_date BETWEEN ${budgetAlias}.start_date AND ${budgetAlias}.end_date
                AND ge.is_posted = 1
                AND COALESCE(ge.document_type, '') NOT IN ('profit_loss_transfer', 'year_end_transfer')
                AND COALESCE(ge.document_type, '') NOT IN ('损益结转', '年度结转')
                AND ${budgetDepartmentPredicate(budgetAlias, detailAlias, costCenterAlias)}
            ), 0
          )`;
}

module.exports = {
  budgetDepartmentExpression,
  budgetDetailActualAmountSql,
  budgetTotalActualAmountSql,
};
