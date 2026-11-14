/**
 * ap.js
 * @description 统一模型入口（已按领域拆分为 ap/ 子模块）
 */

const invoiceMethods = require('./ap/invoiceMethods');
const paymentMethods = require('./ap/paymentMethods');
const queryMethods = require('./ap/queryMethods');

const apModel = {
  ...invoiceMethods,
  ...paymentMethods,
  ...queryMethods,
};

module.exports = apModel;
