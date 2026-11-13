# 业务对象授权子审计（2026-11-03）

本报告是全站权限审计的业务对象与 DataScope 子报告。审计遵循用户已确认的规则：业务数据按功能/动作权限共享，保留生产车间任务的现有部门限制；不重新启用角色行级隔离，不操作生产数据库。确认的生产任务范围旁路已修复，26 组隔离/mock 测试共 237 项通过，15 个修改后的业务/授权源文件 ESLint 通过。

## 授权模型与覆盖矩阵

| 对象/路径 | 当前真实边界 | 本次覆盖与结论 |
| --- | --- | --- |
| DataScopeService、26 个 resourcePolicies | 角色 data_scope 固定 ALL；缺失 scope、无用户、未知 policy 仍失败关闭；owner 是审计归属 | 读取服务、注册表、角色固定 ALL 的证据与测试。普通跨部门业务访问不是本项目的 IDOR。 |
| ProductionTaskScope | 从当前数据库用户/部门读取车间；manager 对应唯一部门优先，随后 plan、product 回退；生产管理/其他部门/超级管理员保持共享 | 真实 resolver + SQLite 验证列表/详情一致、伪造 req 部门/管理员标记无效、重复部门名拒绝、子组精确部门、异常树/禁用/不存在用户拒绝。 |
| ScopeGuard | 单对象先检查独立 taskscope；共享读/角色 ALL 不绕过 taskscope；批量逐对象校验、全部通过才放行 | 原有 ScopeGuard 与批量测试通过；新增入口全部通过同一守卫生成 SQL 或拒绝对象。 |
| 任务 CRUD/状态/完成/BOM、工序、报工/报工导出 | 功能权限 + 生产任务范围；服务按任务绑定工序/报工对象 | 检查 task/process/report 控制器和测试；列表、统计、详情、导出保留已有 scope。未扩展功能权限。 |
| 齐套单查/批查、验证日志、装配看板 | 功能权限 + 生产任务范围 | 修复遗漏的 taskscope；验证日志 count/rows 同范围；看板驻站任务/操作人/产品信息在 SQL 内过滤，共享工位字典保留。 |
| 排程计算、冲突、甘特、日历影响与重排 | 功能权限 + 生产任务范围 | 修复 taskId 快照读、read SQL、有效 groups 批量对象、数字转换不一致、隐式全量候选；排程事务锁后复核对象。 |
| 生产仪表盘/趋势、计划导出关联任务 | 计划保持共享；任务派生信息使用生产任务范围 | 四类仪表盘任务/工序/报工/数量汇总和三个趋势模式受控；计划导出只附带有权任务编号。 |
| 库存出库/BOM/批量/反转/审批/任务退料来源 | 库存动作权限 + 已有源对象/审批职责约束 | 检查 outboundHelpers 的任务/父计划/子任务/批量 guard；原有出库、审批、批量过账、调拨测试通过。 |
| 车间退料草稿、终检转入库、计划取消 | 所关联/所改变生产任务均须在范围内 | 修复入库类型跳过来源检查、终检转换缺少任务检查、共享计划取消未经检查的子任务。 |
| 合同、ECN、DocumentLink/增强文档、工作流 | 各业务动作权限；工作流实例共享是明确产品规则，审批/撤回仍按 assignment/发起人检查 | 审阅相应 controller/services，原有 DocumentLink/增强文档授权测试通过。工作流 initiator/approver 使用当前登录身份；不将共享实例读误报为 IDOR。 |
| lookupPermissions | lookup:read 给普通角色，即已登录的共享查找；响应敏感字段依赖具体路由及脱敏 | 确认此规则有明确注释；没有擅自改成部门隔离。具体路由字段审计由主报告覆盖。 |
| 生产任务附件 | FileAccessService 的 production_task descriptor 调 ScopeGuard.assertAccess | 只读复核，独立 taskscope 在附件访问中仍生效；文件域未在本子任务修改。 |

当前共享规则证据：[DataScopeService.js](F:/ERP/backend/src/services/DataScopeService.js:8)、[system.js](F:/ERP/backend/src/models/system.js:262)、[RoleAccessService.js](F:/ERP/backend/src/services/RoleAccessService.js:41)、[禁用行级迁移](F:/ERP/backend/migrations/20260820000003_disable_row_level_data_scopes.js)、[lookupPermissions.js](F:/ERP/backend/src/authorization/lookupPermissions.js:4)。生产范围实现在 [ProductionTaskScope.js](F:/ERP/backend/src/authorization/ProductionTaskScope.js:17)；共享不能跳过它的入口在 [ScopeGuard.js](F:/ERP/backend/src/authorization/ScopeGuard.js:116)。

## 确认并已修复的漏洞

### DS-01 — 高：批量排程校验对象与实际修改对象不一致

- 规则：OWASP API1:2023 / CWE-639（业务对象授权），EXPRESS-INPUT-001（输入规范化）。
- 前置条件：非超级管理员的生产子部门账号，具有 `production:tasks:update`，至少有一个可访问任务；目标任务可排程。
- 原证据：controller 根据 `hasTaskIds ? taskIds : groups.flatMap(...)` 检查对象，却同时向服务传递两个字段；`SchedulingService.batchSchedule` 优先 `groups`。可提交 `taskIds:[8]`、`groups:[{taskIds:[99]}]`，仅检查本车间 8，实际排程他车间 99。另一路径先以 `Number('8e1') === 80` 检查，随后 `parseInt('8e1') === 8` 写入另一个对象。
- 影响：已授予本车间排程功能的用户可修改其他车间任务/工序计划。
- 修复：按服务实际优先级选有效 groups，统一以 Number 传递已验证 ID；服务在锁定 task 后再次执行请求授权回调，显式 `lock:true` 对范围查询使用 `FOR UPDATE` 当前读，避免 MySQL REPEATABLE READ 旧快照；失败回滚整个事务。
- 位置：[productionScheduleController.js](F:/ERP/backend/src/controllers/business/production/productionScheduleController.js:598)、[scheduleMethods.js](F:/ERP/backend/src/services/business/scheduling/scheduleMethods.js:515)。
- 验证：`productionSchedulingAuthorization.test.js` 的 groups 混合 payload、数字转换一致性拒绝/对照用例，修复前失败、修复后通过。

### DS-02 — 高：省略任务 ID 的日历重排自动跨车间修改任务

- 规则：OWASP API1:2023 / CWE-863。
- 前置条件：生产子部门账号具备当前路由的日历更新权限，其他车间存在日历范围内可重排任务。
- 原证据：controller 只检查显式 `criteria.taskIds`，省略/空数组时检查零对象；服务用 `analysis.tasks.filter(reschedulable)` 自动选择全库候选。
- 影响：无需猜测任务 ID 即可对其他车间任务重新排程。
- 修复：影响分析、候选 SQL、候选锁定查询均使用服务器生成的任务范围；显式 mixed batch 全部拒绝；锁定后逐对象以 `FOR UPDATE` 范围当前读再次检查，授权变化时拒绝并回滚。
- 位置：[productionScheduleController.js](F:/ERP/backend/src/controllers/business/production/productionScheduleController.js:571)、[calendarMethods.js](F:/ERP/backend/src/services/business/scheduling/calendarMethods.js:215)。
- 验证：`schedulingScopeSql.test.js` 执行真实 SQL，确认省略 taskIds 只修改任务 8，任务 99 不变；混合 batch、锁后权限变化拒绝。

### DS-03 — 中：任务辅助读取、日志、看板与统计绕过车间范围

- 规则：OWASP API1:2023 / CWE-200。
- 前置条件：生产子部门账号具有相应读取功能权限。齐套和验证日志路径可凭 `production:tasks:view`，装配看板可凭 `production:process:view` 等已有路由权限；甘特/日历影响/仪表盘/导出按各自原权限。
- 原证据：齐套 controller 直接调用 `checkByTask/checkBatch`；验证日志 SQL 仅按用户提供的 task/operator/result 条件；装配看板查询全任务；甘特、冲突、日历影响、任务快照计算缺少请求 scope；仪表盘任务派生汇总和计划导出 task_codes 同样未限制。
- 影响：获得其他车间任务的 BOM 需求/库存齐套情况、扫码结果与人员、工序执行进度、生产计划时间、产量/质量统计及任务编号。
- 修复：单对象/批量调用前守卫；日志 count 与 rows 同范围且在分页前；看板先构造受控驻站工序投影；排程与仪表盘 SQL 在 GROUP/HAVING/分页前过滤；计划共享行保留，但子任务编号只来自授权范围。
- 位置：[productionAssistController.js](F:/ERP/backend/src/controllers/business/productionAssistController.js:28)、[AssemblyVerificationService.js](F:/ERP/backend/src/services/business/AssemblyVerificationService.js:134)、[AssemblyExecutionService.js](F:/ERP/backend/src/services/business/AssemblyExecutionService.js:105)、[dashboardController.js](F:/ERP/backend/src/controllers/business/production/dashboardController.js:25)、[exportController.js](F:/ERP/backend/src/controllers/business/production/exportController.js:50)、[ganttMethods.js](F:/ERP/backend/src/services/business/scheduling/ganttMethods.js:9)。
- 验证：原版辅助接口 12 个测试中 11 个失败，原版排程 controller 8 个测试全部失败；SQL fixture 原版日志总数为 4（授权活动任务应为 2），看板包含他车间 99。修复后拒绝/允许、count/rows 分页、驻站信息、三种趋势、计划导出参数顺序均通过。

### DS-04 — 高：共享计划取消未经校验的其他车间子任务

- 规则：OWASP API1:2023 / CWE-863。
- 前置条件：生产子部门账号有现有计划取消/更新动作权限；可访问共享计划，该计划有关联的其他车间未完成任务。
- 原证据：`updateProductionPlanStatus` 只检查 production_plan，随后 `UPDATE production_tasks SET status='cancelled' WHERE plan_id=? ...` 改全部未完成子任务。
- 影响：跨车间取消任务并影响生产状态。
- 修复：取消前锁定全部将改变的子任务，按 production_task 批量守卫以 `lock:true` 当前读验证，任一拒绝则在任何计划/任务 DML 前回滚。
- 位置：[planController.js](F:/ERP/backend/src/controllers/business/production/planController.js:899)。
- 验证：`productionPlanCancellationScope.test.js` 检查混车间子任务整批拒绝、无 DML、回滚；允许对照保持计划/任务同事务取消。

### DS-05 — 中/高：生产任务关联入库路径遗漏来源授权

- 规则：OWASP API1:2023 / CWE-863。
- 前置条件：生产子部门账号有补料/换料申请功能，或终检转入库路由允许的质检/入库功能权限。
- 原证据：`validateProductionSource` 仅处理 production/production_return，`defective_return/exchange_return` 草稿虽绑定 production_task 却跳过检查；`createInboundFromQuality` 创建终检入库草稿并推进任务至 warehousing，没有 production_task 授权，且可能先返回已有入库 ID。
- 影响：中：为其他车间任务伪造退回草稿。高：通过终检转入库修改其他车间任务的入库流程状态。
- 修复：其他入库类型只要绑定 production_task，HTTP 来源校验必须检查该任务；终检关联 task 在读取已有入库/创建/推进前检查。正常非生产采购边界与普通入库仍保留。
- 位置：[InboundTransactionService.js](F:/ERP/backend/src/services/business/InboundTransactionService.js:28)、[inventoryInboundController.js](F:/ERP/backend/src/controllers/business/inventory/inventoryInboundController.js:851)。
- 验证：`inboundAuditRegression.test.js` 两类草稿越权均 403 且零 SQL 写入；本车间允许且强制 draft。`inventoryInboundPurchaseBoundary.test.js` 的终检跨车间拒绝在已有入库查询/DML 前发生，原有正常终检对照仍通过。

## 修改文件与测试

业务源码修改 13 个文件：productionAssistController、assemblyExecutionController、productionScheduleController、dashboardController、exportController、planController、inventoryInboundController、AssemblyExecutionService、AssemblyVerificationService、InboundTransactionService、scheduling/calendarMethods、ganttMethods、scheduleMethods。另修改授权入口 ScopeGuard/ProductionTaskScope 两个文件，提供显式锁定范围当前读。没有修改用户/角色/auth、路由权限注册、文件访问或 socket。

新增 7 个测试文件：`productionAssistAuthorization.test.js`、`assemblyReadScopeSql.test.js`、`productionSchedulingAuthorization.test.js`、`schedulingScopeSql.test.js`、`productionDashboardExportScope.test.js`、`productionPlanCancellationScope.test.js`、`productionTaskScopeResolver.test.js`；扩展两个现有入库测试和 `productionTaskScopeGuard.test.js`，增加锁定范围 SQL/参数透传契约。

在 `F:\ERP\backend` 执行：

```powershell
node .\node_modules\jest\bin\jest.js --runInBand --testPathPatterns 'DataScopeService|ScopeGuard|productionTaskScopeResolver|productionAssistAuthorization|assemblyReadScopeSql|productionSchedulingAuthorization|schedulingScopeSql|productionDashboardExportScope|productionPlanCancellationScope|inboundAuditRegression|inventoryInboundPurchaseBoundary|productionProcessScope|productionReportScope|productionBoardScopeAndMetrics|inventoryApprovalAccess|inventoryPostingBatchAuthorization|inventoryTransferAuthorization|outboundBomAuthorization|outboundStatusAuthorization|enhancedDocumentsAuthorization|DocumentLinkService.authorization|shopFloorMaterialRequest|inventoryInboundCreateActor|productionPlanStatusAggregation'
```

结果：26 suites / 237 tests 全部通过。修改后的 15 个业务/授权源码文件经 `node .\node_modules\eslint\bin\eslint.js <files>` 检查通过；`git diff --check` 通过。新测试与源码已按仓库 Prettier 格式整理。所有新增数据库行为测试使用内存 SQLite，连接模块 mock；不连接/修改生产数据库。

## 限制与未验证风险

1. 若将来重新启用 DEPT/SELF/CUSTOM，需要重新审计整条授权矩阵。当前 DataScope 的 departmentColumn 列表规则使用资源部门，而单记录还回退创建者部门，潜在不一致在当前强制 ALL 的产品配置下不触发。没有以此改变现在的共享策略。
2. 部分既有任务/报工/库存写路径在授权检查后才锁父任务；管理者恰好在两者之间重新分配任务时可能出现范围变化窗口。本次排程和计划取消已显式锁后范围当前读；其余路径未构造完整并发复现，此项是待验证风险，不计入上述确认漏洞。
3. SQLite 验证实际过滤逻辑、参数顺序与拒绝/回滚控制流；额外契约测试断言范围查询生成 `FOR UPDATE` 当前读。它们不等于验证了部署 MySQL 的 MVCC/锁竞争行为，也不代替索引、执行计划和全系统验收；没有尝试在用户生产环境复现实验。
4. lookup 字典、合同/财务/工作流实例共享属于已明确的业务规则，不能把共享读当作漏洞；敏感字段与具体功能权限仍由全站主审计独立覆盖。
