function appendTransactionTypeFilter(whereParts, params, alias, transactionType) {
  if (!transactionType) return;
  const qualifiedColumn = alias ? `${alias}.transaction_type` : 'transaction_type';
  if (Array.isArray(transactionType)) {
    const normalizedTypes = transactionType.filter(Boolean);
    if (!normalizedTypes.length) return;
    whereParts.value += ` AND ${qualifiedColumn} IN (${normalizedTypes.map(() => '?').join(',')})`;
    params.push(...normalizedTypes);
    return;
  }
  whereParts.value += ` AND ${qualifiedColumn} = ?`;
  params.push(transactionType);
}

module.exports = { appendTransactionTypeFilter };
