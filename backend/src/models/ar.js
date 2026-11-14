/**
 * ar.js
 * @description 统一模型入口（已按领域拆分为 ar/ 子模块）
 */

const invoiceMethods = require('./ar/invoiceMethods');
const receiptMethods = require('./ar/receiptMethods');
const queryMethods = require('./ar/queryMethods');

const arModel = {
  ...invoiceMethods,
  ...receiptMethods,
  ...queryMethods,
};

module.exports = arModel;
