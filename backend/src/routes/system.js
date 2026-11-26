/**
 * system.js
 * @description 系统管理路由定义 - 纯路由映射，业务逻辑在 controller 中
 * @date 2025-10-17
 * @version 3.0.0
 */

const express = require('express');
const router = express.Router();
const systemController = require('../controllers/system/systemController');
const businessTypeController = require('../controllers/system/businessTypeController');
const { authenticateToken } = require('../middleware/authEnhanced');

const { requirePermission } = require('../middleware/requirePermission');
const {
  USER_OPTION_PERMISSIONS,
  DEPARTMENT_OPTION_PERMISSIONS,
} = require('../authorization/lookupPermissions');
const {
  validateRolePermissions,
  validateRoleInfo,
  validateMenuInfo,
  validateIdParam,
  createValidateIdParam,
} = require('../middleware/validateInput');

const validateUserIdParam = createValidateIdParam('userId');

// 所有路由都需要身份验证
router.use(authenticateToken);

// ========== 用户管理路由 ==========
// ✅ 安全修复：添加权限检查
router.get(
  '/users',
  requirePermission(['system:users:view', 'system:users']),
  systemController.getAllUsers
);

// 获取用户简单列表（无分页）- 用于下拉选择
router.get(
  '/users/list',
  requirePermission(USER_OPTION_PERMISSIONS),
  systemController.getUsersList
);

// ✅ 安全修复：用户管理操作添加权限检查
router.get(
  '/users/:id',
  validateIdParam,
  requirePermission(['system:users:view', 'system:users']),
  systemController.getUserById
);
router.post('/users', requirePermission('system:users:create'), systemController.createUser);
router.put(
  '/users/:id',
  validateIdParam,
  requirePermission('system:users:update'),
  systemController.updateUser
);
router.put(
  '/users/:id/status',
  validateIdParam,
  requirePermission('system:users:update'),
  systemController.updateUserStatus
);
router.put(
  '/users/:id/password/reset',
  validateIdParam,
  requirePermission('system:users:update'),
  systemController.resetUserPassword
);
router.put(
  '/users/:id/login/unlock',
  validateIdParam,
  requirePermission('system:users:update'),
  systemController.unlockUserLogin
);

// ========== 部门管理路由 ==========
// ✅ 安全修复：添加权限检查
// 获取部门列表（无分页，用于下拉选择）- 仅需登录
router.get(
  '/departments/list',
  requirePermission(DEPARTMENT_OPTION_PERMISSIONS),
  systemController.getAllDepartments
);
router.get(
  '/departments',
  requirePermission(DEPARTMENT_OPTION_PERMISSIONS),
  systemController.getAllDepartments
);
router.get(
  '/departments/:id',
  validateIdParam,
  requirePermission('system:departments'),
  systemController.getDepartmentById
);
router.post(
  '/departments',
  requirePermission('system:departments:create'),
  systemController.createDepartment
);
router.put(
  '/departments/:id',
  validateIdParam,
  requirePermission('system:departments:update'),
  systemController.updateDepartment
);
router.put(
  '/departments/:id/status',
  validateIdParam,
  requirePermission('system:departments:update'),
  systemController.updateDepartmentStatus
);
router.delete(
  '/departments/:id',
  validateIdParam,
  requirePermission('system:departments:delete'),
  systemController.deleteDepartment
);

// ========== 权限码注册表（permissions SSOT）==========
router.get(
  '/permission-codes',
  requirePermission('system:permissions'),
  systemController.getPermissionCodes
);

// ========== 角色管理路由 ==========
// ✅ 安全修复：添加权限检查
const ROLE_OPTION_PERMISSIONS = [
  'system:permissions',
  'system:users:view',
  'system:users:create',
  'system:users:update',
  'system:workflow:view',
  'system:workflow:create',
  'system:workflow:update',
];

// 获取角色列表（无分页，用于下拉选择）
router.get('/roles/list', requirePermission(ROLE_OPTION_PERMISSIONS), systemController.getRolesList);

router.get(
  '/role-access-profiles',
  requirePermission('system:permissions'),
  systemController.getRoleAccessProfiles
);
router.post(
  '/roles/apply-access-profiles',
  requirePermission('system:permissions:manage'),
  systemController.applyAllRoleAccessProfiles
);
router.post(
  '/roles/:id/apply-access-profile',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  systemController.applyRoleAccessProfile
);

router.get('/roles', requirePermission(ROLE_OPTION_PERMISSIONS), systemController.getAllRoles);
router.get(
  '/roles/:id',
  validateIdParam,
  requirePermission('system:permissions'),
  systemController.getRoleById
);

// ✅ 获取角色权限 - 添加权限检查和参数验证
router.get(
  '/roles/:id/permissions',
  validateIdParam,
  requirePermission('system:permissions'),
  systemController.getRolePermissions
);

// ✅ 更新角色权限 - 添加权限检查、参数验证、缓存清理和审计日志
router.put(
  '/roles/:id/permissions',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  validateRolePermissions,
  systemController.updateRolePermissions
);

// ✅ 创建角色 - 添加权限检查和参数验证
router.post(
  '/roles',
  requirePermission('system:permissions:manage'),
  validateRoleInfo,
  systemController.createRole
);

// ✅ 更新角色 - 添加权限检查、参数验证和ID验证
router.put(
  '/roles/:id',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  validateRoleInfo,
  systemController.updateRole
);

// ✅ 更新角色状态 - 添加权限检查和ID验证
router.put(
  '/roles/:id/status',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  systemController.updateRoleStatus
);

// ✅ 删除角色 - 添加权限检查和ID验证
router.delete(
  '/roles/:id',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  systemController.deleteRole
);

// ========== 权限诊断工具 ==========
// ✅ 诊断用户权限（仅管理员可用）
router.get(
  '/permissions/diagnose/:userId',
  validateUserIdParam,
  requirePermission('system:permissions'),
  systemController.diagnosePermissions
);

// ✅ 刷新用户权限缓存（仅管理员可用）
router.post(
  '/permissions/refresh/:id',
  validateIdParam,
  requirePermission('system:permissions'),
  systemController.refreshPermissions
);

// ========== 菜单管理路由 ==========
// ✅ 安全修复：添加权限检查
router.get('/menus', requirePermission('system:permissions'), systemController.getAllMenus);

// 直接从数据库获取菜单数据 - 需要权限管理权限
router.get(
  '/menus/direct',
  requirePermission('system:permissions'),
  systemController.getMenusDirect
);

// ✅ 获取菜单详情 - 添加权限检查和ID验证
router.get(
  '/menus/:id',
  validateIdParam,
  requirePermission('system:permissions'),
  systemController.getMenuById
);

// ✅ 创建菜单 - 添加权限检查和参数验证
router.post(
  '/menus',
  requirePermission('system:permissions:manage'),
  validateMenuInfo,
  systemController.createMenu
);

// ✅ 更新菜单 - 添加权限检查、参数验证和ID验证
router.put(
  '/menus/:id',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  validateMenuInfo,
  systemController.updateMenu
);

router.put(
  '/menus/:id/status',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  systemController.updateMenuStatus
);

// ✅ 删除菜单 - 添加权限检查和ID验证
router.delete(
  '/menus/:id',
  validateIdParam,
  requirePermission('system:permissions:manage'),
  systemController.deleteMenu
);

// ✅ 导入菜单数据 - 批量导入菜单权限配置
router.post(
  '/menus/import',
  requirePermission('system:permissions:manage'),
  systemController.importMenus
);

// ✅ 新增: 系统设置相关端点（来自 systemRoutes.js）
router.get('/settings', requirePermission('system:settings:read'), systemController.getSettings);

router.put(
  '/settings',
  requirePermission('system:settings:write'),
  systemController.updateSettings
);

// ✅ 新增: 会计科目配置管理端点
router.get(
  '/accounting/account-codes',
  requirePermission('system:settings:read'),
  systemController.getAccountingCodes
);

router.put(
  '/accounting/account-codes',
  requirePermission('system:settings:write'),
  systemController.updateAccountingCodes
);

// ✅ 新增: 系统信息端点
router.get('/info', requirePermission('system:settings:read'), systemController.getSystemInfo);

// ✅ 新增: 系统日志端点
router.get('/logs', requirePermission('system:logs'), systemController.getSystemLogs);

// 异步副作用失败任务（死信队列）运维入口
router.get('/failed-jobs', requirePermission('system:monitor'), systemController.getFailedJobs);
router.post(
  '/failed-jobs/retry',
  requirePermission('system:admin'),
  systemController.retryFailedJobs
);
router.put(
  '/failed-jobs/:id/resolve',
  validateIdParam,
  requirePermission('system:admin'),
  systemController.resolveFailedJob
);

// ✅ 新增: 数据库备份端点
router.post('/backup', requirePermission('system:backup:create'), systemController.createBackup);

router.get('/backups', requirePermission('system:backup:view'), systemController.getBackups);

router.get(
  '/backups/:filename/verify',
  requirePermission('system:backup:view'),
  systemController.verifyBackup
);

router.get(
  '/backups/:filename',
  requirePermission('system:backup:download'),
  systemController.downloadBackup
);

// ⚠️ SQL执行端点已移除（安全原因）
// 如需执行SQL查询，请使用数据库管理工具或创建专门的API端点
// 原端点: POST /exec-sql (已禁用)

// ========== 业务类型管理路由 ==========
// 业务页面与管理页面读取同一张 business_types 表；消费端只需登录。
router.get('/business-types/dictionary', businessTypeController.getActiveBusinessTypeDictionary);
router.get(
  '/business-types',
  requirePermission('system:business-types'),
  businessTypeController.getAllBusinessTypes
);
router.get(
  '/business-types/groups',
  requirePermission('system:business-types'),
  businessTypeController.getBusinessTypeGroups
);
router.get(
  '/business-types/category/:category',
  requirePermission('system:business-types'),
  businessTypeController.getBusinessTypesByCategory
);
router.put(
  '/business-types/sort',
  requirePermission('system:business-types:update'),
  businessTypeController.updateSortOrder
);
router.get(
  '/business-types/:id',
  validateIdParam,
  requirePermission('system:business-types'),
  businessTypeController.getBusinessTypeById
);
router.post(
  '/business-types',
  requirePermission('system:business-types:create'),
  businessTypeController.createBusinessType
);
router.put(
  '/business-types/:id',
  validateIdParam,
  requirePermission('system:business-types:update'),
  businessTypeController.updateBusinessType
);
router.delete(
  '/business-types/:id',
  validateIdParam,
  requirePermission('system:business-types:delete'),
  businessTypeController.deleteBusinessType
);

// ========== 前端错误上报 ==========
// 接收前端 errorReporter 上报的客户端错误（仅需登录，无需额外权限）
router.post('/client-errors', systemController.receiveClientError);

module.exports = router;
