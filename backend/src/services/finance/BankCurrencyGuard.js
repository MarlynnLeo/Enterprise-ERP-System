/** Business flows without an FX calculation must use their CNY bank ledger. */
function assertCnyBankAccount(bankAccount, operation) {
  const currency = String(bankAccount.currency_code || 'CNY')
    .trim()
    .toUpperCase();
  if (currency !== 'CNY') {
    throw Object.assign(new Error(`${operation}仅支持人民币（CNY）银行账户，请选择人民币账户`), {
      code: 'NON_CNY_BANK_ACCOUNT',
      statusCode: 400,
    });
  }
}

module.exports = { assertCnyBankAccount };
