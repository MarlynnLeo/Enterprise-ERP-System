/**
 * baseData.js
 * @description 路由定义文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const express = require('express');
const router = express.Router();
const baseDataController = require('../controllers/common/baseDataController');
const productCategoryController = require('../controllers/common/productCategoryController');
const { authenticateToken } = require('../middleware/authEnhanced');
const { requirePermission } = require('../middleware/requirePermission');
const {
  desensitizeSensitiveResponse,
  requirePriceMutationPermission,
} = require('../middleware/priceAccessControl');
const {
  PRICE_VIEW_PERMISSIONS,
  PRICE_UPDATE_PERMISSIONS,
  PRICE_EXPORT_PERMISSIONS,
} = require('../utils/desensitizer');
const { FileUploadMiddlewares } = require('../middleware/unifiedFileUpload');

const perms = {
  processTemplates: {
    view: [
      'basedata:processtemplates:view',
      'basedata:process-templates:view',
      'production:routes:view',
    ],
    create: [
      'basedata:processtemplates:create',
      'basedata:process-templates:create',
      'production:routes:create',
    ],
    update: [
      'basedata:processtemplates:update',
      'basedata:process-templates:update',
      'production:routes:update',
    ],
    delete: [
      'basedata:processtemplates:delete',
      'basedata:process-templates:delete',
      'production:routes:delete',
    ],
    export: [
      'basedata:processtemplates:export',
      'basedata:process-templates:export',
      'production:routes:export',
    ],
  },
  productCategories: {
    view: [
      'basedata:productcategories:view',
      'basedata:product-categories:view',
      'basedata:materials:view',
    ],
    create: ['basedata:productcategories:create', 'basedata:product-categories:create'],
    update: ['basedata:productcategories:update', 'basedata:product-categories:update'],
    delete: ['basedata:productcategories:delete', 'basedata:product-categories:delete'],
  },
  materialSources: {
    view: [
      'basedata:materialsources:view',
      'basedata:material-sources:view',
      'basedata:productcategories:view',
      'basedata:product-categories:view',
      'basedata:materials:view',
    ],
    create: [
      'basedata:materialsources:create',
      'basedata:material-sources:create',
      'basedata:productcategories:create',
      'basedata:product-categories:create',
    ],
    update: [
      'basedata:materialsources:update',
      'basedata:material-sources:update',
      'basedata:productcategories:update',
      'basedata:product-categories:update',
    ],
    delete: [
      'basedata:materialsources:delete',
      'basedata:material-sources:delete',
      'basedata:productcategories:delete',
      'basedata:product-categories:delete',
    ],
  },
  inspectionMethods: {
    view: [
      'basedata:inspectionmethods:view',
      'basedata:inspection-methods:view',
      'basedata:productcategories:view',
      'basedata:product-categories:view',
      'basedata:materials:view',
    ],
    create: [
      'basedata:inspectionmethods:create',
      'basedata:inspection-methods:create',
      'basedata:productcategories:create',
      'basedata:product-categories:create',
    ],
    update: [
      'basedata:inspectionmethods:update',
      'basedata:inspection-methods:update',
      'basedata:productcategories:update',
      'basedata:product-categories:update',
    ],
    delete: [
      'basedata:inspectionmethods:delete',
      'basedata:inspection-methods:delete',
      'basedata:productcategories:delete',
      'basedata:product-categories:delete',
    ],
  },
};

router.use(authenticateToken);
router.use(desensitizeSensitiveResponse('view'));
router.use(requirePriceMutationPermission('update'));

// 文件上传路由
router.post(
  '/upload',
  requirePermission('system:files:upload'),
  FileUploadMiddlewares.attachment,
  baseDataController.uploadFile
);

// 文件下载路由 - 支持内网环境下的文件下载
router.get(
  '/download-file',
  requirePermission('system:files:download'),
  baseDataController.downloadFile
);

// 物料管理路由
router.get(
  '/materials',
  requirePermission('basedata:materials:view'),
  baseDataController.getAllMaterials
);
router.get(
  '/materials/options',
  requirePermission('basedata:materials:view'),
  baseDataController.getMaterialOptions
);
router.get(
  '/materials/stats',
  requirePermission('basedata:materials:view'),
  baseDataController.getMaterialStats
); // 注册统计路由
router.get(
  '/materials/next-code',
  requirePermission('basedata:materials:create'),
  baseDataController.getNextMaterialCode
);
router.get(
  '/materials/latest',
  requirePermission('basedata:materials:create'),
  baseDataController.getLatestMaterialByCategory
);
// 添加物料导入模板下载路由（必须在:id路由之前）
router.get(
  '/materials/template',
  requirePermission('basedata:materials:import'),
  baseDataController.downloadMaterialTemplate
);
// 添加导入物料的路由（使用内存存储 - 文件上传方式）
router.post(
  '/materials/import-file',
  requirePermission('basedata:materials:import'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FileUploadMiddlewares.excel,
  baseDataController.importMaterials
);
// 添加导入物料的路由（JSON数据方式）
router.post(
  '/materials/import',
  requirePermission('basedata:materials:import'),
  requirePriceMutationPermission('update'),
  baseDataController.importMaterialsJson
);
// 添加导出物料的路由
router.post(
  '/materials/export',
  requirePermission('basedata:materials:export'),
  requirePermission(PRICE_EXPORT_PERMISSIONS),
  baseDataController.exportMaterials
);
router.get(
  '/materials/:id',
  requirePermission('basedata:materials:view'),
  baseDataController.getMaterialById
);
router.post(
  '/materials',
  requirePermission('basedata:materials:create'),
  requirePriceMutationPermission('update'),
  baseDataController.createMaterial
);
router.post(
  '/materials/batch',
  requirePermission('basedata:materials:view'),
  baseDataController.getMaterialsByIds
); // 批量获取物料
router.post(
  '/materials/batch-by-codes',
  requirePermission('basedata:materials:view'),
  baseDataController.getMaterialsByCodes
);
router.put(
  '/materials/:id',
  requirePermission('basedata:materials:update'),
  requirePriceMutationPermission('update'),
  baseDataController.updateMaterial
);
router.put(
  '/materials/:id/status',
  requirePermission('basedata:materials:update'),
  baseDataController.updateMaterialStatus
);
router.delete(
  '/materials/:id',
  requirePermission('basedata:materials:delete'),
  baseDataController.deleteMaterial
);

// 物料附件路由
router.get(
  '/materials/:id/attachments',
  requirePermission('basedata:materials:view'),
  baseDataController.getMaterialAttachments
);
router.post(
  '/materials/:id/attachments',
  requirePermission('basedata:materials:update'),
  FileUploadMiddlewares.attachment,
  baseDataController.uploadMaterialAttachment
);
router.delete(
  '/materials/attachments/:attachmentId',
  requirePermission('basedata:materials:delete'),
  baseDataController.deleteMaterialAttachment
);

// 🔥 物料价格历史路由
router.get(
  '/materials/:id/price-history',
  requirePermission(PRICE_VIEW_PERMISSIONS),
  baseDataController.getMaterialPriceHistory
);

// BOM管理路由
router.get(
  '/boms',
  // Production task screens consume BOM options as a read-only lookup;
  // granting task-view access avoids forcing production users into inventory/BOM admin roles.
  requirePermission([
    'basedata:boms:view',
    'inventory:outbound:view',
    'inventory:inbound:view',
    'production:tasks:view',
  ]),
  baseDataController.getAllBoms
);
router.get(
  '/boms/options',
  requirePermission('basedata:boms:view'),
  baseDataController.getBomOptions
);
router.get(
  '/boms/stats',
  requirePermission('basedata:boms:view'),
  baseDataController.getBomStats
);
// 添加BOM导出路由（必须在:id路由之前）
router.get(
  '/boms/export',
  requirePermission('basedata:boms:export'),
  requirePermission(PRICE_EXPORT_PERMISSIONS),
  baseDataController.exportBoms
);
// 添加BOM导入路由（使用内存存储）
router.post(
  '/boms/import',
  requirePermission('basedata:boms:import'),
  FileUploadMiddlewares.excel,
  baseDataController.importBoms
);
// 添加BOM导入模板下载路由
router.get(
  '/boms/template',
  requirePermission('basedata:boms:import'),
  baseDataController.downloadBomTemplate
);
// 添加BOM物料替换路由
router.post(
  '/boms/replace',
  requirePermission('basedata:boms:update'),
  baseDataController.replaceBom
);
// 添加零部件定位路由
router.get(
  '/boms/locate/:partCode',
  requirePermission('basedata:boms:view'),
  baseDataController.locatePart
);
// 检测循环引用（必须在:id路由之前）
router.get(
  '/boms/detect-circular',
  requirePermission('basedata:boms:view'),
  baseDataController.detectCircularReference
);
router.get(
  '/boms/:id',
  requirePermission('basedata:boms:view'),
  baseDataController.getBomById
);
router.get(
  '/boms/:id/details',
  requirePermission('basedata:boms:view'),
  baseDataController.getBomDetails
);
// BOM展开 - 获取所有层级物料（引用式BOM核心功能）
router.get(
  '/boms/:id/explode',
  requirePermission('basedata:boms:view'),
  baseDataController.explodeBom
);
// 刷新BOM缓存
router.post(
  '/boms/:id/refresh-cache',
  requirePermission('basedata:boms:update'),
  baseDataController.refreshBomCache
);
router.post(
  '/boms',
  requirePermission('basedata:boms:create'),
  baseDataController.createBom
);
router.put(
  '/boms/:id',
  requirePermission('basedata:boms:update'),
  baseDataController.updateBom
);
router.delete(
  '/boms/:id',
  requirePermission('basedata:boms:delete'),
  baseDataController.deleteBom
);
// 添加BOM审核路由
router.put(
  '/boms/:id/approve',
  requirePermission('basedata:boms:approve'),
  baseDataController.approveBom
);
// 添加BOM反审核路由
router.put(
  '/boms/:id/unapprove',
  requirePermission('basedata:boms:approve'),
  baseDataController.unapproveBom
);

// 获取物料的BOM信息
router.get(
  '/materials/:id/bom',
  requirePermission('basedata:boms:view'),
  baseDataController.getMaterialBom
);
// 获取物料的子BOM信息（引用式BOM）
router.get(
  '/materials/:materialId/sub-bom',
  requirePermission('basedata:boms:view'),
  baseDataController.getMaterialSubBom
);
// 根据产品ID获取BOM信息
router.get(
  '/products/:id/bom',
  requirePermission('basedata:boms:view'),
  baseDataController.getBomByProductId
);

// 客户管理路由
router.get(
  '/customers',
  requirePermission('basedata:customers:view'),
  baseDataController.getAllCustomers
);
// 客户统计接口（必须在:id路由之前）
router.get(
  '/customers/stats',
  requirePermission('basedata:customers:view'),
  baseDataController.getCustomerStats
);
// 客户导入模板下载路由（必须在:id路由之前）
router.get(
  '/customers/template',
  requirePermission('basedata:customers:import'),
  baseDataController.downloadCustomerTemplate
);
// 客户导出
router.post(
  '/customers/export',
  requirePermission('basedata:customers:export'),
  requirePermission(PRICE_EXPORT_PERMISSIONS),
  baseDataController.exportCustomers
);
// 客户导入（使用内存存储）
router.post(
  '/customers/import',
  requirePermission('basedata:customers:import'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  FileUploadMiddlewares.excel,
  baseDataController.importCustomers
);
router.get(
  '/customers/:id',
  requirePermission('basedata:customers:view'),
  baseDataController.getCustomerById
);
router.post(
  '/customers',
  requirePermission('basedata:customers:create'),
  requirePriceMutationPermission('update'),
  baseDataController.createCustomer
);
router.put(
  '/customers/:id',
  requirePermission('basedata:customers:update'),
  requirePriceMutationPermission('update'),
  baseDataController.updateCustomer
);
router.delete(
  '/customers/:id',
  requirePermission('basedata:customers:delete'),
  baseDataController.deleteCustomer
);

// 供应商管理路由
router.get(
  '/suppliers',
  requirePermission(['basedata:suppliers:view', 'basedata:materials:view']),
  baseDataController.getAllSuppliers
);
router.get(
  '/suppliers/options',
  requirePermission(['basedata:suppliers:view', 'basedata:materials:view']),
  baseDataController.getSupplierOptions
);
// 添加供应商导入模板下载路由（必须在:id路由之前）
router.get(
  '/suppliers/template',
  requirePermission('basedata:suppliers:import'),
  baseDataController.downloadSupplierTemplate
);
// 添加导入供应商的路由（使用内存存储）
router.post(
  '/suppliers/import',
  requirePermission('basedata:suppliers:import'),
  FileUploadMiddlewares.excel,
  baseDataController.importSuppliers
);
// 添加导出供应商的路由
router.post(
  '/suppliers/export',
  requirePermission('basedata:suppliers:export'),
  baseDataController.exportSuppliers
);
router.get(
  '/suppliers/:id',
  requirePermission('basedata:suppliers:view'),
  baseDataController.getSupplierById
);
router.get(
  '/suppliers/:id/metal-price-schemes',
  requirePermission('basedata:suppliers:view'),
  baseDataController.listSupplierMetalPriceSchemes
);
router.get(
  '/suppliers/:id/metal-price-schemes/:schemeId',
  requirePermission('basedata:suppliers:view'),
  baseDataController.getSupplierMetalPriceScheme
);
router.post(
  '/suppliers/:id/metal-price-schemes',
  requirePermission('basedata:suppliers:update'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  requirePriceMutationPermission('update'),
  baseDataController.saveSupplierMetalPriceScheme
);
router.put(
  '/suppliers/:id/metal-price-schemes/:schemeId',
  requirePermission('basedata:suppliers:update'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  requirePriceMutationPermission('update'),
  baseDataController.saveSupplierMetalPriceScheme
);
router.delete(
  '/suppliers/:id/metal-price-schemes/:schemeId',
  requirePermission('basedata:suppliers:update'),
  requirePermission(PRICE_UPDATE_PERMISSIONS),
  baseDataController.deleteSupplierMetalPriceScheme
);

router.post(
  '/suppliers',
  requirePermission('basedata:suppliers:create'),
  baseDataController.createSupplier
);
router.put(
  '/suppliers/:id',
  requirePermission('basedata:suppliers:update'),
  baseDataController.updateSupplier
);
router.delete(
  '/suppliers/:id',
  requirePermission('basedata:suppliers:delete'),
  baseDataController.deleteSupplier
);

// 产品分类管理路由
router.get(
  '/categories/template',
  requirePermission('basedata:categories:import'),
  baseDataController.downloadCategoryTemplate
);
router.get(
  '/categories/export',
  requirePermission('basedata:categories:export'),
  baseDataController.exportCategories
);
router.post(
  '/categories/import',
  requirePermission('basedata:categories:import'),
  FileUploadMiddlewares.excel,
  baseDataController.importCategories
);
router.post(
  '/categories/import-json',
  requirePermission('basedata:categories:import'),
  baseDataController.importCategoriesJson
);
router.get(
  '/categories',
  requirePermission([
    'basedata:categories:view',
    'basedata:materials:view',
    'inventory:report:view',
  ]),
  baseDataController.getAllCategories
);
router.get(
  '/categories/:id',
  requirePermission('basedata:categories:view'),
  baseDataController.getCategoryById
);
router.post(
  '/categories',
  requirePermission('basedata:categories:create'),
  baseDataController.createCategory
);
router.put(
  '/categories/:id',
  requirePermission('basedata:categories:update'),
  baseDataController.updateCategory
);
router.delete(
  '/categories/:id',
  requirePermission('basedata:categories:delete'),
  baseDataController.deleteCategory
);

// 产品单位管理路由
router.get(
  '/units',
  requirePermission(['basedata:units:view', 'basedata:materials:view', 'inventory:report:view']),
  baseDataController.getAllUnits
);
router.post(
  '/units/export',
  requirePermission('basedata:units:export'),
  baseDataController.exportUnits
);
router.get(
  '/units/stats',
  requirePermission('basedata:units:view'),
  baseDataController.getUnitStats
);
router.get(
  '/units/:id',
  requirePermission('basedata:units:view'),
  baseDataController.getUnitById
);
router.post(
  '/units',
  requirePermission('basedata:units:create'),
  baseDataController.createUnit
);
router.put(
  '/units/:id',
  requirePermission('basedata:units:update'),
  baseDataController.updateUnit
);
router.delete(
  '/units/:id',
  requirePermission('basedata:units:delete'),
  baseDataController.deleteUnit
);

// 库位管理路由
router.get(
  '/locations',
  requirePermission([
    'basedata:locations:view',
    'basedata:materials:view',
    'inventory:report:view',
  ]),
  baseDataController.getAllLocations
);
router.post(
  '/locations/export',
  requirePermission('basedata:locations:export'),
  baseDataController.exportLocations
);
router.get(
  '/locations/:id',
  requirePermission('basedata:locations:view'),
  baseDataController.getLocationById
);
router.post(
  '/locations',
  requirePermission('basedata:locations:create'),
  baseDataController.createLocation
);
router.put(
  '/locations/:id',
  requirePermission('basedata:locations:update'),
  baseDataController.updateLocation
);
router.delete(
  '/locations/:id',
  requirePermission('basedata:locations:delete'),
  baseDataController.deleteLocation
);

// 仓库管理路由
router.get(
  '/warehouses',
  requirePermission([
    'basedata:locations:view',
    'basedata:materials:view',
    'inventory:stock:view',
    'inventory:inbound:view',
    'inventory:outbound:view',
    'inventory:transfer:view',
    'purchase:receipts:view',
    'sales:outbound:view',
  ]),
  baseDataController.getWarehouses
);

// 工序模板管理路由
router.get(
  '/process-templates/material-options',
  requirePermission([
    ...perms.processTemplates.view,
    ...perms.processTemplates.create,
    ...perms.processTemplates.update,
  ]),
  baseDataController.getProcessMaterialOptions
);
router.get(
  '/process-templates',
  requirePermission(perms.processTemplates.view),
  baseDataController.getAllProcessTemplates
);
// 工序模板导出（必须在:id路由之前）
router.post(
  '/process-templates/export',
  requirePermission(perms.processTemplates.export),
  baseDataController.exportProcessTemplates
);
router.get(
  '/process-templates/:id',
  requirePermission(perms.processTemplates.view),
  baseDataController.getProcessTemplateById
);
router.post(
  '/process-templates',
  requirePermission(perms.processTemplates.create),
  baseDataController.createProcessTemplate
);
router.put(
  '/process-templates/:id',
  requirePermission(perms.processTemplates.update),
  baseDataController.updateProcessTemplate
);
router.put(
  '/process-templates/:id/status',
  requirePermission(perms.processTemplates.update),
  baseDataController.updateProcessTemplateStatus
);
router.delete(
  '/process-templates/:id',
  requirePermission(perms.processTemplates.delete),
  baseDataController.deleteProcessTemplate
);
router.get(
  '/products/:id/process-template',
  requirePermission(perms.processTemplates.view),
  baseDataController.getProcessTemplateByProductId
);

// 产品大类管理路由
router.get(
  '/product-categories',
  requirePermission(perms.productCategories.view),
  productCategoryController.getAllProductCategories
);
router.get(
  '/product-categories/options',
  requirePermission(perms.productCategories.view),
  productCategoryController.getProductCategoryOptions
);
router.get(
  '/product-categories/statistics',
  requirePermission(perms.productCategories.view),
  productCategoryController.getStatistics
);
router.get(
  '/product-categories/:id',
  requirePermission(perms.productCategories.view),
  productCategoryController.getProductCategoryById
);
router.post(
  '/product-categories',
  requirePermission(perms.productCategories.create),
  productCategoryController.createProductCategory
);
router.put(
  '/product-categories/:id',
  requirePermission(perms.productCategories.update),
  productCategoryController.updateProductCategory
);
router.delete(
  '/product-categories/:id',
  requirePermission(perms.productCategories.delete),
  productCategoryController.deleteProductCategory
);

// 物料来源管理路由
router.get(
  '/material-sources',
  requirePermission(perms.materialSources.view),
  baseDataController.getAllMaterialSources
);
router.get(
  '/material-sources/statistics',
  requirePermission(perms.materialSources.view),
  baseDataController.getMaterialSourceStatistics
);
router.get(
  '/material-sources/:id',
  requirePermission(perms.materialSources.view),
  baseDataController.getMaterialSourceById
);
router.post(
  '/material-sources',
  requirePermission(perms.materialSources.create),
  baseDataController.createMaterialSource
);
router.put(
  '/material-sources/:id',
  requirePermission(perms.materialSources.update),
  baseDataController.updateMaterialSource
);
router.delete(
  '/material-sources/:id',
  requirePermission(perms.materialSources.delete),
  baseDataController.deleteMaterialSource
);

// 检验方式管理路由
router.get(
  '/inspection-methods',
  requirePermission(perms.inspectionMethods.view),
  baseDataController.getAllInspectionMethods
);
router.get(
  '/inspection-methods/:id',
  requirePermission(perms.inspectionMethods.view),
  baseDataController.getInspectionMethodById
);
router.post(
  '/inspection-methods',
  requirePermission(perms.inspectionMethods.create),
  baseDataController.createInspectionMethod
);
router.put(
  '/inspection-methods/:id',
  requirePermission(perms.inspectionMethods.update),
  baseDataController.updateInspectionMethod
);
router.delete(
  '/inspection-methods/:id',
  requirePermission(perms.inspectionMethods.delete),
  baseDataController.deleteInspectionMethod
);

module.exports = router;
