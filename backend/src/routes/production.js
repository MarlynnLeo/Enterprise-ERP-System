/**
 * production.js
 * @description 路由定义文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const express = require('express');
const router = express.Router();
// 更新：使用重构后的生产控制器（向后兼容）
const productionController = require('../controllers/business/production');
const scheduleController = require('../controllers/business/production/productionScheduleController');
const materialRequestController = require('../controllers/business/production/materialRequestController');
const { authenticateToken } = require('../middleware/authEnhanced');
const { requirePermission } = require('../middleware/requirePermission');
const {
  desensitizeSensitiveResponse,
  requirePriceMutationPermission,
} = require('../middleware/priceAccessControl');

const CALENDAR_VIEW_PERMISSIONS = [
  'production:calendar',
  'production:calendar:view',
  'production:tasks:view',
];
const CALENDAR_UPDATE_PERMISSIONS = ['production:calendar:update', 'production:tasks:update'];

const TASK_READ_PERMISSIONS = [
  'production:tasks:view',
  'production:tasks',
  'production:data-view',
  'dataoverview:production',
  'dataoverview:production:view',
  'production:reports:create',
  'production:process:view',
  'inventory:outbound:view',
  'inventory:inbound:view',
  'quality:inspections:view',
  'quality:inspections:create',
  'quality:process:view',
  'quality:process',
  'quality:first-article:view',
  'quality:final:view',
];

const PROCESS_READ_PERMISSIONS = [
  'production:process:view',
  'production:process',
  'production:tasks:view',
  'production:reports:create',
  'quality:inspections:view',
  'quality:inspections:create',
  'quality:process:view',
  'quality:process',
  'quality:first-article:view',
  'quality:final:view',
];

// 应用认证中间件
router.use(authenticateToken);
router.use(desensitizeSensitiveResponse('view'));
router.use(requirePriceMutationPermission('update'));

// 仪表盘数据接口
const PRODUCTION_OVERVIEW_PERMISSIONS = [
  'production:data-view',
  'dataoverview:production',
  'dataoverview:production:view',
  'production:plans:view',
  'production:tasks:view',
  'production:reports:view',
];

router.get(
  '/dashboard/statistics',
  requirePermission(PRODUCTION_OVERVIEW_PERMISSIONS),
  productionController.getDashboardStatistics
);
router.get(
  '/dashboard/trends',
  requirePermission(PRODUCTION_OVERVIEW_PERMISSIONS),
  productionController.getDashboardTrends
);
router.get(
  '/dashboard/process-completion',
  requirePermission(PRODUCTION_OVERVIEW_PERMISSIONS),
  productionController.getProcessCompletionRates
);
router.get(
  '/dashboard/pending-tasks',
  requirePermission([
    'production:data-view',
    'dataoverview:production',
    'dataoverview:production:view',
    'production:tasks:view',
    'production:plans:view',
  ]),
  productionController.getPendingTasks
);
// 仪表盘生产计划接口 - 所有用户都可访问
router.get(
  '/dashboard/plans',
  requirePermission([
    'dashboard',
    'production:data-view',
    'dataoverview:production',
    'dataoverview:production:view',
    'production:plans:view',
  ]),
  productionController.getDashboardProductionPlans
);

// ===== 排程与冲突检测接口 =====
router.get(
  '/scheduling/standard-hours/:productId',
  requirePermission('production:tasks:view'),
  scheduleController.getStandardHours
);
router.post(
  '/scheduling/calculate',
  requirePermission('production:tasks:view'),
  scheduleController.calculateSchedule
);
router.post(
  '/scheduling/check-conflicts',
  requirePermission('production:tasks:view'),
  scheduleController.checkConflicts
);
router.get(
  '/scheduling/calendar',
  requirePermission(CALENDAR_VIEW_PERMISSIONS),
  scheduleController.getDefaultCalendar
);
router.get(
  '/scheduling/calendars',
  requirePermission(CALENDAR_VIEW_PERMISSIONS),
  scheduleController.getCalendars
);
router.put(
  '/scheduling/calendars/:id',
  requirePermission(CALENDAR_UPDATE_PERMISSIONS),
  scheduleController.updateCalendar
);
router.post(
  '/scheduling/calendars/:id/default',
  requirePermission(CALENDAR_UPDATE_PERMISSIONS),
  scheduleController.setDefaultCalendar
);

// ===== 日历覆盖日期 API =====
router.get(
  '/scheduling/calendar-overrides',
  requirePermission(CALENDAR_VIEW_PERMISSIONS),
  scheduleController.getCalendarOverrides
);
router.post(
  '/scheduling/calendar-overrides',
  requirePermission(CALENDAR_UPDATE_PERMISSIONS),
  scheduleController.saveCalendarOverrides
);
router.delete(
  '/scheduling/calendar-overrides/:date',
  requirePermission(CALENDAR_UPDATE_PERMISSIONS),
  scheduleController.deleteCalendarOverride
);
router.post(
  '/scheduling/calendar-impact',
  requirePermission(CALENDAR_VIEW_PERMISSIONS),
  scheduleController.analyzeCalendarImpact
);
router.post(
  '/scheduling/calendar-impact/recalculate',
  requirePermission(CALENDAR_UPDATE_PERMISSIONS),
  scheduleController.recalculateCalendarImpact
);

// 批量排程与甘特图
router.post(
  '/scheduling/batch',
  requirePermission('production:tasks:update'),
  scheduleController.batchSchedule
);
router.get(
  '/scheduling/gantt',
  requirePermission('production:gantt'),
  scheduleController.getGanttData
);

// 生产计划相关接口
router.get(
  '/plans',
  requirePermission('production:plans:view'),
  productionController.getProductionPlans
);
router.post(
  '/plans/material-summary',
  requirePermission('production:plans:view'),
  productionController.getPlansMaterialSummary
);
router.get(
  '/plans/:id',
  requirePermission('production:plans:view'),
  productionController.getProductionPlanById
);
router.post(
  '/plans',
  requirePermission('production:plans:create'),
  productionController.createProductionPlan
);
router.put(
  '/plans/:id',
  requirePermission('production:plans:update'),
  productionController.updateProductionPlan
);
router.put(
  '/plans/:id/status',
  requirePermission([
    'production:plans:update',
    'production:plans:cancel',
    'production:plans:close',
  ]),
  productionController.updateProductionPlanStatus
);
router.delete(
  '/plans/:id',
  requirePermission('production:plans:delete'),
  productionController.deleteProductionPlan
);
// 导出生产计划数据
router.get(
  '/export',
  requirePermission('production:plans:export'),
  productionController.exportProductionData
);

// 计算物料需求
router.post(
  '/calculate-materials',
  requirePermission([
    'production:plans:view',
    'production:mrp',
    'production:mrp:view',
    'inventory:outbound:view',
    'inventory:inbound:view',
  ]),
  productionController.calculateMaterials
);
router.get(
  '/calculate-materials/:bomId',
  requirePermission(['production:plans:view', 'production:mrp', 'production:mrp:view']),
  productionController.calculateMaterialsByBomId
);

// 直接获取产品BOM信息
router.get(
  '/product-bom/:productId',
  requirePermission([
    'production:plans:view',
    'production:mrp',
    'production:mrp:view',
    'inventory:outbound:view',
  ]),
  productionController.getBomByProductId
);

// 获取当天的最大序号
router.get(
  '/today-sequence',
  requirePermission('production:plans:view'),
  productionController.getTodayMaxSequence
);

// 获取生产计划物料清单
router.get(
  '/plans/:id/materials',
  requirePermission('production:plans:view'),
  productionController.getPlanMaterials
);

// 获取所有生产计划的缺料统计
router.get(
  '/material-shortage-summary',
  requirePermission([
    'production:shortage',
    'production:plans:view',
    'production:mrp',
    'production:mrp:view',
  ]),
  productionController.getMaterialShortageSummary
);

// 生产任务相关路由
router.get(
  '/tasks/managers',
  requirePermission('production:tasks:view'),
  productionController.getProductionTaskManagers
);
router.get(
  '/tasks/generate-code',
  requirePermission('production:tasks:create'),
  productionController.generateTaskCode
);
router.get(
  '/tasks',
  requirePermission(TASK_READ_PERMISSIONS),
  productionController.getProductionTasks
);
router.get(
  '/tasks/:id',
  requirePermission(TASK_READ_PERMISSIONS),
  productionController.getProductionTaskById
);
router.post(
  '/tasks',
  requirePermission('production:tasks:create'),
  productionController.createProductionTask
);
router.put(
  '/tasks/:id',
  requirePermission('production:tasks:update'),
  productionController.updateProductionTask
);
router.delete(
  '/tasks/:id',
  requirePermission('production:tasks:delete'),
  productionController.deleteProductionTask
);
router.post(
  '/tasks/:id/progress',
  requirePermission('production:tasks:update'),
  productionController.updateProductionTaskProgress
);
router.put(
  '/tasks/:id/status',
  requirePermission('production:tasks:update'),
  productionController.updateProductionTaskStatus
);
router.post(
  '/tasks/:id/complete',
  requirePermission('production:tasks:update'),
  productionController.completeTask
);
router.get(
  '/tasks/:id/bom',
  requirePermission('production:tasks:view'),
  productionController.getProductionTaskBom
);
router.post(
  '/tasks/:id/material-requests',
  requirePermission([
    'production:supplement:create',
    'production:exchange:create',
    'production:process:update',
  ]),
  materialRequestController.create
);

// 生产过程相关路由
router.get(
  '/processes',
  requirePermission(PROCESS_READ_PERMISSIONS),
  productionController.getProcesses
);
router.get(
  '/processes/:id',
  requirePermission(PROCESS_READ_PERMISSIONS),
  productionController.getProcessById
);
router.put(
  '/processes/:id',
  requirePermission('production:process:update'),
  productionController.updateProcess
);
router.post(
  '/processes',
  requirePermission('production:process:create'),
  productionController.createProcess
);
router.delete(
  '/processes/:id',
  requirePermission('production:process:delete'),
  productionController.deleteProcess
);

// 生产报工相关路由
router.get(
  '/reports/summary',
  requirePermission('production:reports:view'),
  productionController.getReportSummary
);
router.get(
  '/reports/detail',
  requirePermission('production:reports:view'),
  productionController.getReportDetail
);
router.get(
  '/reports/export',
  requirePermission('production:reports:view'),
  productionController.exportReport
);
router.get(
  '/reports/statistics',
  requirePermission('production:reports:view'),
  productionController.getReportStatistics
);
router.get(
  '/reports/task/:taskId/stats',
  requirePermission(['production:reports:view', 'production:reports:create']),
  productionController.getTaskReportStats
);
router.get(
  '/reports/task/:taskId/processes',
  requirePermission(['production:reports:view', 'production:reports:create']),
  productionController.getTaskProcesses
);
router.post(
  '/reports',
  requirePermission('production:reports:create'),
  productionController.createReport
);
router.get(
  '/reports/:id',
  requirePermission('production:reports:view'),
  productionController.getReportById
);
router.put(
  '/reports/:id',
  requirePermission('production:reports:update'),
  productionController.updateReport
);
router.delete(
  '/reports/:id',
  requirePermission('production:reports:delete'),
  productionController.deleteReport
);

module.exports = router;
