/**
 * assets.js
 * @description 统一模型入口（已按领域拆分为 assets/ 子模块）
 */

const assetCrudMethods = require('./assets/assetCrudMethods');
const depreciationMethods = require('./assets/depreciationMethods');
const lifecycleMethods = require('./assets/lifecycleMethods');

const assetsModel = {
  ...assetCrudMethods,
  ...depreciationMethods,
  ...lifecycleMethods,
};

module.exports = assetsModel;
