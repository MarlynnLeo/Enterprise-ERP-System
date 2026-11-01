'use strict';

const db = require('../../config/db');
const { accountingConfig } = require('../../config/accountingConfig');
const { getEntryOptions } = require('./EntryOptionsService');

async function getCashEntryOptions() {
  await accountingConfig.loadFromDatabase(db);
  const { accounts, ...references } = await getEntryOptions();
  const account = (key) =>
    accounts.find((row) => row.accountCode === accountingConfig.getAccountCode(key)) || null;
  return {
    ...references,
    accounts: {
      cash: account('CASH'),
      income: { sales: account('SALES_REVENUE'), otherIncome: account('OTHER_REVENUE') },
      expense: {
        purchaseExpense: account('PURCHASE_COST'),
        financeFee: account('FINANCE_EXPENSE'),
        default: account('ADMIN_EXPENSE'),
      },
    },
  };
}

module.exports = { getCashEntryOptions };
