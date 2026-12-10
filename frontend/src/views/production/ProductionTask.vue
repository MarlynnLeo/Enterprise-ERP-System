<!--
/**
 * ProductionTask.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page production-task-container">
    <PageHeader title="生产任务" subtitle="管理生产任务分配与执行">
      <template #actions>
<el-button type="primary" :icon="Plus" v-permission="'production:tasks:create'" @click="showCreateModal">创建任务</el-button>
          <el-button
            type="success"
            :icon="SetUp"
            :disabled="selectedTasks.length === 0"
            v-permission="'production:tasks:update'"
            @click="openBatchScheduleDialog"
          >
            一键排程 ({{ selectedTasks.length }})
          </el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchForm.keyword"
            placeholder="物料名称"
            clearable
            @keyup.enter="fetchTaskList"
          />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="时间范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"

            clearable
          />
        </el-form-item>
        <el-form-item label="任务状态">
          <el-select v-model="searchForm.status" placeholder="状态" clearable>
            <el-option label="未开始" value="pending" />
            <el-option label="分配中" value="allocated" />
            <el-option label="配料中" value="preparing" />
            <el-option label="发料中" value="material_issuing" />
            <el-option label="已发料" value="material_issued" />
            <el-option label="部分发料" value="material_partial_issued" />
            <el-option label="生产中" value="in_progress" />
            <el-option label="已暂停" value="paused" />
            <el-option label="待检验" value="inspection" />
            <el-option label="入库中" value="warehousing" />
            <el-option label="已完成" value="completed" />
            <el-option label="已取消" value="cancelled" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计卡片区域 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.total }}</div>
        <div class="stat-label">总任务数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.pending }}</div>
        <div class="stat-label">未开始</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.preparing }}</div>
        <div class="stat-label">配料中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.material_issued }}</div>
        <div class="stat-label">已发料</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.in_progress }}</div>
        <div class="stat-label">生产中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.completed }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
    </div>

    <!-- 数据表格区域 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="生产任务管理" :loading="loading"
        ref="taskTableRef"
        :data="taskList"
        :batch-actions="batchActions"
        :batch-refresh="fetchTaskList"
        :batch-loading="deletingTask || batchScheduleLoading || materialIssueLoading || shopRequestSaving"
        border
        class="table-row-click w-full"
        v-loading="loading"
        @selection-change="handleSelectionChange"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => showTaskDetail(row))">
        <el-table-column type="selection" width="45" :selectable="isBatchScheduleSelectable" />
        <template #empty>
          <EmptyState description="暂无生产任务数据" />
        </template>

        <el-table-column prop="code" label="任务编号" width="130" show-overflow-tooltip />
        <el-table-column prop="productCode" label="物料编码" width="120" show-overflow-tooltip />
        <el-table-column prop="productName" label="产品名称" min-width="130" show-overflow-tooltip />
        <el-table-column prop="specs" label="规格型号" min-width="150" show-overflow-tooltip />
        <el-table-column prop="contractCode" label="合同编码" width="130" show-overflow-tooltip>
          <template #default="scope">
            {{ scope.row.contractCode || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="quantity" label="数量" width="80">
          <template #default="scope">
            {{ displayQuantity(scope.row.quantity) }}
          </template>
        </el-table-column>
        <el-table-column prop="startDate" label="开始日期" width="100" show-overflow-tooltip>
          <template #default="scope">
            <template v-if="scope.row.startDate">
              {{ dayjs(scope.row.startDate).format('YYYY-MM-DD') }}
            </template>
            <el-tag v-else size="small" type="warning">待排程</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="发料时间" width="110" show-overflow-tooltip>
          <template #default="scope">
            <span v-if="scope.row.materialIssuedAt || scope.row.actualStartTime">
              {{ dayjs(scope.row.materialIssuedAt || scope.row.actualStartTime).format('YYYY-MM-DD') }}
            </span>
            <span v-else class="text-secondary">未发料</span>
          </template>
        </el-table-column>
        <el-table-column prop="expectedEndDate" label="预计结束" width="100" show-overflow-tooltip>
          <template #default="scope">
            <template v-if="scope.row.expectedEndDate">
              {{ dayjs(scope.row.expectedEndDate).format('YYYY-MM-DD') }}
            </template>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column prop="manager" label="生产组" width="100" show-overflow-tooltip />
        <el-table-column prop="status" label="状态" width="110">
          <template #default="scope">
            <el-tag
              :type="getStatusType(scope.row.status)"
              :class="getStatusClass(scope.row.status)"
            >
              {{ getStatusText(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">
              <!-- 查看按钮 -->

              <!-- 编辑按钮 - 只在发料前显示 -->
              <el-button v-permission="'production:tasks:update'"
                v-if="scope.row.status === 'pending' || scope.row.status === 'allocated' || scope.row.status === 'preparing'"
                size="small"
                type="primary"
                plain
                @click="handleEdit(scope.row)"
              >
                编辑
              </el-button>
              <!-- 发料按钮：未发料前均可生成出库单，不强制先排程 -->
              <el-button v-permission="'production:tasks:update'"
                v-if="(scope.row.status === 'pending' || scope.row.status === 'allocated' || scope.row.status === 'preparing') && Number(scope.row.hasOutboundDocument) !== 1 && canIssueMaterials"
                size="small"
                type="warning"
                @click="showMaterialIssueDialog(scope.row)"
              >
                发料
              </el-button>
              <!-- 排程按钮：未开工前（含待发料、发料中、已发料）均可单条排程或调整排程 -->
              <el-button v-permission="'production:tasks:update'"
                v-if="isBatchScheduleSelectable(scope.row)"
                size="small"
                type="success"
                plain
                @click="openSingleScheduleDialog(scope.row)"
              >
                {{ scope.row.startDate ? '调整排程' : '排程' }}
              </el-button>
              <el-button
                v-if="canRequestMaterial(scope.row)"
                v-permission="['production:supplement:create', 'production:process:update']"
                size="small"
                type="danger"
                plain
                @click="openShopRequest(scope.row, 'supplement')"
              >
                补料
              </el-button>
              <el-button
                v-if="canRequestMaterial(scope.row)"
                v-permission="['production:exchange:create', 'production:process:update']"
                size="small"
                type="warning"
                plain
                @click="openShopRequest(scope.row, 'exchange')"
              >
                换料
              </el-button>
              <!-- 删除按钮 - 只有未执行任务可以删除 -->
              <el-popconfirm
                v-if="canDeleteTask(scope.row)"
                title="确定要删除该生产任务吗？此操作无法恢复。"
                @confirm="handleDelete(scope.row)"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button v-permission="'production:tasks:delete'"
                    size="small"
                    type="danger"
                  >
                    删除
                  </el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
          :current-page="currentPage"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :page-size="pageSize"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(total, 0)"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 创建/编辑任务对话框 -->
    <AppDialog
      v-model="modalVisible"
      :loading="formPreparing || planPreparing"
      :title="modalTitle"
      mode="form"
      width="800px"
      @closed="resetTaskForm"
    >
      <el-form
        ref="formRef"
        :model="formData"
        :rules="rules"
        label-width="100px"
        @keydown="taskFormKeydown"
      >
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="任务编号" prop="code">
              <el-input v-model="formData.code" disabled :placeholder="modalTitle === '新建生产任务' ? '系统自动生成' : ''" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="生产组" prop="manager">
              <el-select
                v-model="formData.manager"
                placeholder="请选择生产组"
                filterable
                allow-create
                default-first-option
                class="w-full"
              >
                <el-option
                  v-for="group in productionUsers.filter(g => g && g.name)"
                  :key="group.id || group.name"
                  :label="group.name"
                  :value="group.name"
                >
                  <span class="option-code">{{ group.name }}</span>
                  <span class="option-name">{{ group.code }}</span>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="生产计划" prop="planId">
              <el-select
                v-model="formData.planId"
                placeholder="请输入计划编号或产品名称搜索"
                class="w-full"
                @change="handlePlanChange"
                filterable
                remote
                reserve-keyword
                default-first-option
                :remote-method="debouncedSearchPlans"
                :loading="planSearchLoading"
                @focus="handlePlanSelectFocus"
              >
                <el-option
                  v-for="plan in filteredPlanList.filter(p => p && p.id != null)"
                  :key="plan.id"
                  :label="`${plan.code} - ${plan.productName}`"
                  :value="plan.id"
                >
                  <div class="flex-between">
                    <span>{{ plan.code }}</span>
                    <span class="meta-md">{{ plan.productName }} ({{ plan.status }})</span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="产品名称">
              <el-input v-model="formData.productName" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="生产数量" prop="quantity">
              <el-input-number
                v-model="formData.quantity"
                :min="0.0001"
                :max="maxTaskQuantity > 0 ? maxTaskQuantity : undefined"
                :precision="4"
                :controls="false"
                :disabled="!formData.productId && !formData.planId"
                class="w-full"
                placeholder="请输入生产数量"
                @change="onScheduleParamsChange"
              />
              <span v-if="selectedPlanRecord" class="meta-md">
                计划总量 {{ selectedPlanRecord.quantity }}，当前可下推上限 {{ maxTaskQuantity ?? selectedPlanRecord.remainingQuantity }}
              </span>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20" v-if="formData.productId">
          <el-col :span="24">
            <el-form-item label="产品工艺" prop="processTemplateId">
              <el-select
                v-model="formData.processTemplateId"
                placeholder="该产品暂无启用工艺"
                class="w-full"
                @change="handleProcessTemplateChange"
                :loading="processTemplateLoading"
                :disabled="Boolean(formData.id) && !['pending', 'allocated', 'preparing'].includes(formData.status)"
              >
                <el-option
                  v-for="template in processTemplateList.filter(t => t && t.id)"
                  :key="template.id"
                  :label="routeOptionLabel(template)"
                  :value="template.id"
                >
                  <div class="flex-between">
                    <span>{{ routeOptionLabel(template) }}</span>
                    <span class="meta-md">{{ (template.details || []).length }}个工序</span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider content-position="center">时间安排</el-divider>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="开始时间" prop="startDate">
              <el-date-picker
                v-model="formData.startDate"
                type="datetime"
                placeholder="选择开始时间"
                class="w-full"
                format="YYYY-MM-DD HH:mm"
                value-format="YYYY-MM-DD HH:mm"
                :default-time="new Date(2026, 0, 1, 8, 0, 0)"
                @change="onScheduleParamsChange"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="预计结束">
              <el-input
                :model-value="scheduleInfo.estimatedEndTime || formData.expectedEndDate || '-'"
                disabled
                placeholder="自动计算"
              >
                <template #prefix>
                  <el-icon><Clock /></el-icon>
                </template>
              </el-input>
            </el-form-item>
          </el-col>
        </el-row>

        <!-- 排程信息面板 -->
        <el-row :gutter="20" v-if="scheduleInfo.totalMinutes > 0">
          <el-col :span="24">
            <el-alert
              type="info"
              :closable="false"
              show-icon
            >
              <template #title>
                <span>⏱ 预计耗时：<b>{{ scheduleInfo.totalHours }}小时</b>（{{ scheduleInfo.totalMinutes }}分钟）</span>
                <span class="ml-16">📅 预计结束：<b>{{ scheduleInfo.estimatedEndTime }}</b></span>
              </template>
            </el-alert>
          </el-col>
        </el-row>

        <!-- 冲突提醒 -->
        <el-row :gutter="20" v-if="conflictInfo.hasConflict" class="mt-8">
          <el-col :span="24">
            <el-alert type="warning" :closable="false" show-icon>
              <template #title>⚠️ 时间冲突检测</template>
              <template #default>
                <div v-for="(c, i) in conflictInfo.conflicts" :key="i" class="mt-sm text-md">
                  <span>• 任务 <b>{{ c.taskCode }}</b>（{{ c.productName }} {{ c.quantity }}件）占用 {{ c.occupiedFrom }} ~ {{ c.occupiedTo }}</span>
                  <span class="text-warning-ml">重叠 {{ c.overlapMinutes }}分钟</span>
                  <el-button size="small" type="primary" link @click="applySuggestedStart(c.suggestedStart)" class="ml-sm">
                    采纳建议 → {{ c.suggestedStart }}
                  </el-button>
                </div>
              </template>
            </el-alert>
          </el-col>
        </el-row>

        <el-row :gutter="20" class="mt-8">
          <el-col :span="24">
            <el-form-item label="备注" prop="remarks">
              <el-input
                v-model="formData.remarks"
                type="textarea"
                :rows="3"
                placeholder="请输入备注信息"
              />
            </el-form-item>
          </el-col>
        </el-row>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="handleModalCancel">取消</el-button>
          <el-button type="primary" v-permission="taskSubmitPermission" :loading="taskSubmitting" :disabled="formPreparing || planPreparing || taskSubmitting" @click="handleModalOk">确认</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 任务详情对话框 -->
    <AppDialog
      v-model="detailVisible"
      title="任务详情"
      mode="view"
      content-width="wide"
      :detail-navigation="taskDetailNavigation"
      :detail-source="taskTableRef"
      :detail-record="taskDetail"
      :detail-loading="loading"
    >
      <el-descriptions :column="2" border>
        <el-descriptions-item label="任务编号">{{ taskDetail.code }}</el-descriptions-item>
        <el-descriptions-item label="产品名称">{{ taskDetail.productName }}</el-descriptions-item>
        <el-descriptions-item label="产品编码">{{ taskDetail.productCode || '-' }}</el-descriptions-item>
        <el-descriptions-item label="规格型号">{{ taskDetail.specs || '-' }}</el-descriptions-item>
        <el-descriptions-item label="关联单据">
          <template v-if="taskDetail.planId">
            {{ planList.find(plan => String(plan.id) === String(taskDetail.planId))?.code || '未找到计划' }}
          </template>
          <template v-else>无关联计划</template>
        </el-descriptions-item>
        <el-descriptions-item label="生产数量">
          {{ displayQuantity(taskDetail.quantity) }}
        </el-descriptions-item>
        <el-descriptions-item label="生产组">{{ taskDetail.manager || '-' }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag
            :type="getStatusType(taskDetail.status)"
            :class="getStatusClass(taskDetail.status)"
          >
            {{ getStatusText(taskDetail.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="开始日期">{{ taskDetail.startDate }}</el-descriptions-item>
        <el-descriptions-item label="预计结束日期">{{ taskDetail.expectedEndDate }}</el-descriptions-item>
        <el-descriptions-item label="实际结束日期">{{ taskDetail.actualEndDate }}</el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ taskDetail.createdAt }}</el-descriptions-item>
        <el-descriptions-item label="更新时间">{{ taskDetail.updatedAt }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ taskDetail.remarks || '-' }}</el-descriptions-item>
      </el-descriptions>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="detailVisible = false">关闭</el-button>
          <el-button v-permission="'production:tasks:view'" type="primary" @click="printTaskDetail" v-if="taskDetail.id">打印任务单</el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 排程对话框（支持单条排程与一键批量排程） -->
    <AppDialog
      v-model="batchScheduleVisible"
      :title="batchTaskList.length === 1 ? '安排排程' : '一键排程'"
      mode="form"
      width="800px"
    >
      <el-alert type="info" :closable="false" class="mb-12">
        <template #title>同一生产组的任务按顺序串行排程；不同生产组可并行生产</template>
      </el-alert>

      <!-- 开始时间 -->
      <el-form :inline="true" class="mb-12">
        <el-form-item label="排程起始时间">
          <el-date-picker
            v-model="batchStartTime"
            type="datetime"
            placeholder="第一个任务的开始时间"
            format="YYYY-MM-DD HH:mm"
            value-format="YYYY-MM-DD HH:mm"
            :default-time="new Date(2026, 0, 1, 8, 0, 0)"
            class="w-220"
            @change="batchResult = []"
          />
        </el-form-item>
      </el-form>

      <!-- 按生产组分Tab -->
      <el-tabs v-model="activeBatchGroup" type="card">
        <el-tab-pane
          v-for="(group, gIdx) in batchGroupedTasks"
          :key="group.name"
          :label="`${group.name} (${group.tasks.length})`"
          :name="group.name"
        >
          <el-table :data="group.tasks" border size="small" max-height="350">
            <el-table-column label="顺序" width="55">
              <template #default="{ $index }">
                <span class="text-primary-bold">{{ $index + 1 }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="code" label="任务编号" width="150" />
            <el-table-column prop="productName" label="产品" min-width="120" show-overflow-tooltip />
            <el-table-column label="数量" width="70">
              <template #default="{ row }">{{ displayQuantity(row.quantity) }}</template>
            </el-table-column>
            <el-table-column label="调整" width="100">
              <template #default="{ $index }">
                <el-button-group>
                  <el-button size="small" :disabled="$index === 0" @click="moveGroupTask(gIdx, $index, -1)">↑</el-button>
                  <el-button size="small" :disabled="$index === group.tasks.length - 1" @click="moveGroupTask(gIdx, $index, 1)">↓</el-button>
                </el-button-group>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>

      <!-- 排程结果预览 -->
      <div v-if="batchResult.length > 0" class="mt-12">
        <el-divider content-position="center">排程结果</el-divider>
        <!-- 汇总警告 -->
        <div v-if="batchResult.some(r => r.warning || r.deliveryStatus === 'overdue')" class="mb-sm">
          <el-alert
            v-if="batchResult.filter(r => r.warning).length > 0"
            :title="`⚠️ ${batchResult.filter(r => r.warning).length} 个任务缺少工时数据，排程时间不准确（按默认1天排程）`"
            type="warning"
            :closable="false"
            show-icon
            class="mb-6"
          />
          <el-alert
            v-if="batchResult.filter(r => r.deliveryStatus === 'overdue').length > 0"
            :title="`🔴 ${batchResult.filter(r => r.deliveryStatus === 'overdue').length} 个任务超出客户交期！`"
            type="error"
            :closable="false"
            show-icon
          />
        </div>
        <el-table :data="batchResult" border size="small">
          <el-table-column label="#" width="45">
            <template #default="{ $index }">{{ $index + 1 }}</template>
          </el-table-column>
          <el-table-column prop="code" label="任务编号" width="150" />
          <el-table-column prop="productName" label="产品" min-width="100" show-overflow-tooltip />
          <el-table-column prop="manager" label="生产组" width="90" />
          <el-table-column label="耗时" width="80">
            <template #default="{ row }">
              <span>{{ row.totalHours }}h</span>
              <el-icon v-if="row.warning" class="icon-warning-ml" :title="row.warning"><WarningFilled /></el-icon>
            </template>
          </el-table-column>
          <el-table-column prop="startTime" label="开始时间" width="150" />
          <el-table-column prop="endTime" label="结束时间" width="150" />
          <el-table-column label="交期" width="120">
            <template #default="{ row }">
              <template v-if="row.deliveryDate">
                <el-tag v-if="row.deliveryStatus === 'ok'" type="success" size="small">OK</el-tag>
                <el-tag v-else type="danger" size="small">超{{ row.overdueDays }}天</el-tag>
              </template>
              <span v-else class="text-secondary">—</span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template #footer>
        <template v-if="batchResult.length > 0">
          <el-button type="primary" @click="batchScheduleVisible = false">完成</el-button>
        </template>
        <template v-else>
          <el-button :disabled="batchScheduleLoading" @click="batchScheduleVisible = false">取消</el-button>
          <el-button
            type="success"
            v-permission="'production:tasks:update'"
            :loading="batchScheduleLoading"
            :disabled="batchScheduleLoading"
            @click="executeBatchSchedule"
          >
            确认排程
          </el-button>
        </template>
      </template>
        </AppDialog>

    <!-- 发料对话框 -->
    <AppDialog
      v-model="materialIssueDialogVisible"
      title="生产任务发料"
      mode="form"
      width="500px"
      :close-on-click-modal="!materialIssueLoading"
      :close-on-press-escape="!materialIssueLoading"
      :show-close="!materialIssueLoading"
    >
      <el-form :model="materialIssueForm" :disabled="materialIssueLoading" label-width="100px" @keydown="issueFormKeydown">
        <el-form-item label="任务编号">
          <el-input v-model="materialIssueForm.taskCode" disabled />
        </el-form-item>
        <el-form-item label="产品名称">
          <el-input v-model="materialIssueForm.productName" disabled />
        </el-form-item>
        <el-form-item label="生产数量">
          <el-input v-model="materialIssueForm.quantity" disabled />
        </el-form-item>
        <el-form-item label="发料时间" required>
          <el-date-picker
            v-model="materialIssueForm.issueDate"
            type="date"
            placeholder="选择发料日期"
            class="w-full"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="materialIssueLoading" @click="materialIssueDialogVisible = false">取消</el-button>
          <el-button v-if="canIssueMaterials" type="primary" v-permission="'production:tasks:update'" @click="handleMaterialIssue" :loading="materialIssueLoading">
            确认发料
          </el-button>
        </span>
      </template>
        </AppDialog>

    <AppDialog
      v-model="shopRequestVisible"
      :title="shopRequestType === 'exchange' ? '零部件换料申请' : '零部件补料申请'"
      mode="form"
      width="560px"
    >
      <el-form :model="shopRequestForm" :rules="shopRequestRules" ref="shopRequestFormRef" label-width="100px">
        <el-form-item label="任务编号">
          <el-input v-model="shopRequestForm.taskCode" disabled />
        </el-form-item>
        <el-form-item v-if="shopRequestType === 'exchange'" label="退下物料" prop="fromMaterialId">
          <el-select
            v-model="shopRequestForm.fromMaterialId"
            filterable
            remote
            reserve-keyword
            placeholder="选择原物料"
            :remote-method="debouncedSearchShopMaterials"
            :loading="shopMaterialLoading"
            class="w-full"
            @change="(id) => onShopMaterialChange('from', id)"
          >
            <el-option v-for="item in shopMaterialOptions" :key="`from-${item.id}`" :label="item.label" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item :label="shopRequestType === 'exchange' ? '换上物料' : '补料物料'" prop="toMaterialId">
          <el-select
            v-model="shopRequestForm.toMaterialId"
            filterable
            remote
            reserve-keyword
            placeholder="选择物料"
            :remote-method="debouncedSearchShopMaterials"
            :loading="shopMaterialLoading"
            class="w-full"
            @change="(id) => onShopMaterialChange('to', id)"
          >
            <el-option v-for="item in shopMaterialOptions" :key="`to-${item.id}`" :label="item.label" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="数量" prop="quantity">
          <el-input-number v-model="shopRequestForm.quantity" :min="0.01" :precision="2" class="w-full" />
        </el-form-item>
        <el-form-item v-if="shopRequestType === 'exchange'" label="退回仓库" prop="returnLocationId">
          <el-select v-model="shopRequestForm.returnLocationId" filterable class="w-full" placeholder="选择退回仓库">
            <el-option v-for="item in shopLocations" :key="item.id" :label="item.name || item.locationName" :value="item.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="原因" prop="reason">
          <el-select v-model="shopRequestForm.reason" allow-create filterable class="w-full" placeholder="请选择或输入原因">
            <el-option v-for="item in shopReasonOptions" :key="item.id || item.reasonName" :label="item.reasonName" :value="item.reasonName" />
          </el-select>
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="shopRequestForm.remark" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="shopRequestVisible = false">取消</el-button>
        <el-button type="primary" :loading="shopRequestSaving" @click="submitShopRequest">提交申请</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { useAiBusinessHandoff } from '@/utils/aiBusinessHandoff'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { handleTableRowView } from '@/utils/tableRowView'
import { useProductProcessSelection } from '@/composables/useProductProcessSelection'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { routeOptionLabel } from '@/utils/productProcessRoute'
import { ref, computed, onMounted, onBeforeUnmount, onActivated, onDeactivated, watch } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { baseDataApi, financeApi, inventoryApi, productionApi } from '@/api'
import dayjs from 'dayjs'
import { Plus, Clock, SetUp, WarningFilled } from '@element-plus/icons-vue'
import { parseQuantity, formatQuantity, getQuantityFromRelatedItem } from '@/utils/helpers/quantity'
import { parseDataObject, parseListData, parseResponseData } from '@/utils/responseParser'
import { loadDepartmentOptions } from '@/utils/optionLoaders'
import { useFormKeyboardNav } from '@/composables/useFormKeyboardNav'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import printService from '@/services/printService'
import { useAuthStore } from '@/stores/auth'
import { getApiErrorMessage } from '@/utils/errorHandler'

// 获取当前登录用户
const authStore = useAuthStore()
const canIssueMaterials = computed(() =>
  authStore.hasPermission('inventory:outbound:create') &&
  (authStore.hasPermission('production:tasks:update') || authStore.hasPermission('production:tasks:view'))
)
const canRequestMaterial = (row) =>
  ['material_issued', 'material_partial_issued', 'in_progress'].includes(row?.status)
const canDeleteTask = row => ['pending', 'allocated'].includes(row.status) && Number(row.hasOutboundDocument) !== 1
const batchActions = [{
  key: 'delete', label: '删除', type: 'danger', permission: 'production:tasks:delete',
  canRun: canDeleteTask,
  skipReason: () => '仅未执行且未生成出库单的任务可以删除',
  execute: row => productionApi.deleteProductionTask(row.id),
  onComplete: ({ successes }) => {
    if (detailVisible.value && successes.some(result => String(result.row.id) === String(taskDetail.value.id))) detailVisible.value = false
  }
}]
// ✅ 键盘导航：Enter 跳转下一字段
const { onFormKeydown: taskFormKeydown } = useFormKeyboardNav(() => handleModalOk())
const { onFormKeydown: issueFormKeydown } = useFormKeyboardNav(() => handleMaterialIssue())

// 状态和数据
const loading = ref(false)
const taskListRequests = usePageRequestScope({ onLeave: () => { loading.value = false } })
const deletingTask = ref(false)
const taskTableRef = ref(null)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize())
const total = ref(0)
const taskList = ref([])
const planList = ref([])              // 生产计划缓存
const filteredPlanList = ref([])      // 远程搜索结果
const planSearchLoading = ref(false)  // 搜索加载状态
const modalVisible = ref(false)
const { loading: formPreparing, begin: beginFormPreparation } = useDialogLoadSession(modalVisible)
const planPreparing = ref(false)
const taskSubmitting = ref(false)
let activeFormSession = null
let preparedPlanId
let originalPlanId
let originalTaskQuantity = 0
let taskPageActive = true
let formPlanRequest = 0
let planSearchRequest = 0
let planListRequest = 0
let productionUsersRequest = 0
const modalTitle = ref('新建生产任务')
const formRef = ref(null)
const productionUsers = ref([]) // 生产组选项，与物料的默认生产组分开维护

// 发料对话框相关
const materialIssueDialogVisible = ref(false)
const materialIssueLoading = ref(false)
const materialIssueForm = ref({
  taskId: null,
  taskCode: '',
  productName: '',
  quantity: '',
  issueDate: dayjs().format('YYYY-MM-DD')
})
const currentTaskForIssue = ref(null)

const shopRequestVisible = ref(false)
const shopRequestSaving = ref(false)
const shopRequestType = ref('supplement')
const shopRequestFormRef = ref()
const shopMaterialLoading = ref(false)
const shopMaterialOptions = ref([])
const shopLocations = ref([])
const shopReasonOptions = ref([])
const shopRequestForm = ref({
  taskId: null,
  taskCode: '',
  fromMaterialId: null,
  fromUnitId: null,
  toMaterialId: null,
  toUnitId: null,
  quantity: 1,
  returnLocationId: null,
  reason: '',
  remark: ''
})
const shopRequestRules = {
  fromMaterialId: [{ required: true, message: '请选择退下物料', trigger: 'change' }],
  toMaterialId: [{ required: true, message: '请选择物料', trigger: 'change' }],
  quantity: [{ required: true, message: '请输入数量', trigger: 'blur' }],
  returnLocationId: [{ required: true, message: '请选择退回仓库', trigger: 'change' }],
  reason: [{ required: true, message: '请填写原因', trigger: 'change' }]
}

const searchShopMaterials = async (keyword) => {
  if (!keyword) {
    shopMaterialOptions.value = []
    return
  }
  shopMaterialLoading.value = true
  try {
    const res = await baseDataApi.getMaterials({ keyword, page: 1, pageSize: 30 })
    const list = parseListData(res, { enableLog: false })
    shopMaterialOptions.value = list.map((item) => ({
      id: item.id,
      unitId: item.unitId,
      label: `${item.code || ''} ${item.name || item.materialName || ''}`.trim()
    }))
  } catch {
    shopMaterialOptions.value = []
  } finally {
    shopMaterialLoading.value = false
  }
}
const debouncedSearchShopMaterials = createDebouncedRemoteSearch(searchShopMaterials)

const onShopMaterialChange = (target, materialId) => {
  const selected = shopMaterialOptions.value.find((item) => item.id === materialId)
  if (target === 'from') shopRequestForm.value.fromUnitId = selected?.unitId || null
  else shopRequestForm.value.toUnitId = selected?.unitId || null
}

const openShopRequest = async (row, type) => {
  shopRequestType.value = type
  shopRequestForm.value = {
    taskId: row.id,
    taskCode: row.code,
    fromMaterialId: null,
    fromUnitId: null,
    toMaterialId: null,
    toUnitId: null,
    quantity: 1,
    returnLocationId: shopLocations.value[0]?.id || null,
    reason: type === 'exchange' ? '规格替换' : '补料',
    remark: ''
  }
  shopRequestVisible.value = true
  try {
    const [locRes, reasonRes] = await Promise.allSettled([
      baseDataApi.getLocations({ page: 1, pageSize: 50 }),
      financeApi.cost.getSupplementReasons()
    ])
    if (locRes.status === 'fulfilled') {
      shopLocations.value = parseListData(locRes.value, { enableLog: false })
      if (!shopRequestForm.value.returnLocationId && shopLocations.value[0]) {
        shopRequestForm.value.returnLocationId = shopLocations.value[0].id
      }
    }
    if (reasonRes.status === 'fulfilled') {
      shopReasonOptions.value = parseListData(reasonRes.value, { enableLog: false })
    }
  } catch {
    /* ignore */
  }
}

const submitShopRequest = async () => {
  if (!shopRequestFormRef.value || shopRequestSaving.value) return
  await shopRequestFormRef.value.validate(async (valid) => {
    if (!valid || shopRequestSaving.value) return
    if (shopRequestType.value === 'exchange' && !shopRequestForm.value.fromMaterialId) {
      ElMessage.warning('请选择退下物料')
      return
    }
    shopRequestSaving.value = true
    try {
      const requestType = shopRequestType.value === 'exchange' ? 'exchange' : 'supplement'
      const payload = {
        requestType,
        toMaterialId: shopRequestForm.value.toMaterialId,
        toUnitId: shopRequestForm.value.toUnitId || undefined,
        quantity: shopRequestForm.value.quantity,
        reason: shopRequestForm.value.reason,
        remark: shopRequestForm.value.remark || ''
      }
      if (requestType === 'exchange') {
        payload.fromMaterialId = shopRequestForm.value.fromMaterialId
        payload.fromUnitId = shopRequestForm.value.fromUnitId || undefined
        payload.returnLocationId = shopRequestForm.value.returnLocationId
      }
      await productionApi.createMaterialRequest(shopRequestForm.value.taskId, payload)
      ElMessage.success(requestType === 'exchange'
        ? '换料申请已提交，等待仓库确认出库和新料/退回入库'
        : '补料申请已提交，等待仓库确认出库')
      shopRequestVisible.value = false
    } catch (error) {
      ElMessage.error(getApiErrorMessage(error, '提交失败'))
    } finally {
      shopRequestSaving.value = false
    }
  })
}

// 工序模板相关
const originalTaskProcess = ref({ taskId: null, productId: null, templateId: null })

// ===== 排程相关状态 =====
const scheduleInfo = ref({
  totalMinutes: 0,
  totalHours: '0',
  estimatedEndTime: '',
  processSchedule: [],
})
const conflictInfo = ref({
  hasConflict: false,
  conflicts: [],
})
let scheduleDebounceTimer = null
let scheduleRequest = 0
const invalidateSchedule = () => { scheduleRequest += 1; clearTimeout(scheduleDebounceTimer) }
const invalidateTaskForm = () => {
  invalidateSchedule()
  invalidateProcessTemplates?.()
  formPlanRequest += 1
  planListRequest += 1
  productionUsersRequest += 1
  planSearchRequest += 1
  planPreparing.value = false
  planSearchLoading.value = false
}
watch(modalVisible, open => { if (!open) invalidateTaskForm() }, { flush: 'sync' })
onBeforeUnmount(() => { taskPageActive = false; invalidateTaskForm() })
onDeactivated(() => { taskPageActive = false; invalidateTaskForm(); modalVisible.value = false })
onActivated(() => {
  taskPageActive = true
  void fetchTaskList()
})

// ===== 批量排程相关状态 =====
const selectedTasks = ref([])
const batchScheduleVisible = ref(false)
const batchScheduleLoading = ref(false)
const batchStartTime = ref(null)
const batchTaskList = ref([])
const batchResult = ref([])
const activeBatchGroup = ref('')

// 按生产组分组的任务列表
const batchGroupedTasks = computed(() => {
  const groups = {}
  for (const task of batchTaskList.value) {
    const g = task.manager || '未分配'
    if (!groups[g]) groups[g] = []
    groups[g].push(task)
  }
  return Object.entries(groups).map(([name, tasks]) => ({ name, tasks }))
})

// 表单数据和规则
const formData = ref({
  code: '',
  planId: undefined,
  productId: '',
  productName: '',
  quantity: '',
  processTemplateId: undefined,  // 工序模板ID
  startDate: null,
  expectedEndDate: null,
  manager: '',
  remarks: ''
})
const { processTemplateList, processTemplateLoading, fetchProductProcessTemplates, selectProcessTemplate, applyProcessSelection, invalidateProcessTemplates } = useProductProcessSelection(formData)

const taskSubmitPermission = computed(() =>
  formData.value.id ? 'production:tasks:update' : 'production:tasks:create'
)

const selectedPlanRecord = computed(() => {
  if (!formData.value.planId) return null
  return [...planList.value, ...filteredPlanList.value].find(
    plan => plan && String(plan.id) === String(formData.value.planId)
  ) || null
})

const maxTaskQuantity = computed(() => {
  const plan = selectedPlanRecord.value
  if (!plan) return undefined
  const remaining = Math.max(0, Number(plan.remainingQuantity) || 0)
  const editCredit = formData.value.id && String(formData.value.planId) === String(originalPlanId)
    ? (Number(originalTaskQuantity) || 0)
    : 0
  return Number((remaining + editCredit).toFixed(4))
})

const rules = {
  planId: [{ required: false, message: '请选择生产计划', trigger: 'change' }],
  quantity: [{
    required: true,
    validator: (_rule, value, callback) => {
      const num = Number(value)
      if (!Number.isFinite(num) || num <= 0) {
        callback(new Error('请输入大于 0 的生产数量'))
        return
      }
      if (maxTaskQuantity.value !== undefined && num > maxTaskQuantity.value + 0.00001) {
        callback(new Error(`生产数量不能超过当前计划可下推上限(${maxTaskQuantity.value})`))
        return
      }
      callback()
    },
    trigger: ['blur', 'change']
  }],
  startDate: [{ required: true, message: '请选择开始日期', trigger: 'change' }],
  expectedEndDate: [{ required: true, message: '请选择预计结束日期', trigger: 'change' }],
  manager: [{ required: true, message: '请选择生产组', trigger: 'change' }]
}

// 搜索表单
const searchForm = ref({
  keyword: '',  // 合并的搜索关键词（任务编号/产品/物料）
  status: '',
  dateRange: []  // 时间范围
})
useAiBusinessHandoff((query, reload) => {
  searchForm.value.keyword = query.keyword
  searchForm.value.status = query.status
  searchForm.value.dateRange = query.dateRange
  currentPage.value = query.page
  if (query.pageSize) pageSize.value = query.pageSize
  if (reload) { taskListRequests.invalidate(); void fetchTaskList() }
})

// 统计数据
const taskStats = ref({
  total: 0,
  pending: 0,
  preparing: 0,
  material_issued: 0,
  in_progress: 0,
  completed: 0,
  cancelled: 0
})

// 检查数量是否有效
const isQuantityValid = (quantity) => {
  return quantity !== null && quantity !== undefined && quantity !== '' || quantity === 0
}

// 格式化显示数量
const displayQuantity = (quantity) => {
  return isQuantityValid(quantity) ? formatQuantity(quantity) : '-'
}

// API函数
// 获取任务列表
const fetchTaskList = async () => {
  const isCurrent = taskListRequests.start('list')
  if (!isCurrent()) return
  try {
    loading.value = true
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      keyword: searchForm.value.keyword,
      status: searchForm.value.status
    }

    // 添加时间范围参数
    if (searchForm.value.dateRange && searchForm.value.dateRange.length === 2) {
      params.startDate = searchForm.value.dateRange[0]
      params.endDate = searchForm.value.dateRange[1]
    }

    const response = await productionApi.getProductionTasks(params)
    if (!isCurrent()) return

    // 兼容解包：拦截器可能已解包（response 就是业务数据），也可能未解包（response.data 是业务数据）
    const responseData = response?.data?.items ? response.data
                       : response?.items ? response
                       : response?.data || response || {}

    // 确保日期字段和产品名称正确映射
    const items = responseData?.items || responseData?.list || []
    taskList.value = items.map(item => {
      // 特殊处理数量字段
      let quantity = parseQuantity(item.quantity);

      if (quantity === null) {
        // 如果任务数量为空，尝试从关联的生产计划中获取数量
        if (item.planId) {
          quantity = getQuantityFromRelatedItem(planList.value, item.planId);
        }
      }

      // 确保0值不会丢失
      if (quantity === 0) {
        quantity = 0; // 确保是数值0而不是其他假值
      }

      // 后端已输出 camel（productionTaskMap.toApi）
      const mappedItem = {
        ...item,
        startDate: item.startDate,
        expectedEndDate: item.expectedEndDate,
        actualEndDate: item.actualEndDate,
        actualStartTime: item.actualStartTime,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        productName: item.productName || '无关联产品',
        productCode: item.productCode || '',
        specs: item.specification || item.specs || '',
        contractCode: item.contractCode || '',
        quantity: quantity
      }

      return mappedItem
    })

    total.value = responseData?.total || 0

    // 更新统计数据（使用后端返回的统计信息）
    updateTaskStats(responseData?.statistics)
  } catch (error) {
    if (!isCurrent()) return
    console.error('获取生产任务列表失败:', error)
    ElMessage.error(`获取生产任务列表失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    if (isCurrent()) loading.value = false
  }
}

// 获取自动生成的任务编号
const getTaskCode = async (isCurrent = () => taskPageActive) => {
  try {
    const response = await productionApi.generateTaskCode()
    return isCurrent() ? response.data.code : null
  } catch (error) {
    if (!isCurrent()) return null
    console.error('获取任务编号失败:', error)
    ElMessage.error(`获取任务编号失败：${getApiErrorMessage(error, '请稍后重试')}`)
    return null
  }
}

// 获取计划列表
const fetchPlanList = async (isCurrent = () => taskPageActive) => {
  const request = ++planListRequest
  try {
    // 只加载少量计划用于缓存，远程搜索会按需加载
    const response = await productionApi.getProductionPlans({
      page: 1,
      pageSize: 50
    }, { headers: { 'X-Data-Year': 'all' } })

    // 使用统一解析器
    if (!isCurrent() || request !== planListRequest) return
    const planItems = parseListData(response, { enableLog: false })
    planList.value = planItems
      .filter(plan => plan.id !== null && plan.id !== undefined)
      .map(plan => formatPlanItem(plan))

    // 同步到过滤结果
    filteredPlanList.value = [...planList.value]

    } catch (error) {
    if (!isCurrent() || request !== planListRequest) return
    console.error('获取生产计划列表失败:', error)
    ElMessage.error('获取生产计划列表失败')
  }
}

// 格式化计划数据
const formatPlanItem = (plan) => {
  const quantity = parseQuantity(plan.quantity);
  const pushedQuantity = parseQuantity(plan.pushedQuantity) || 0;
  const remainingQuantity = Math.max(0, Number(((Number(quantity) || 0) - (Number(pushedQuantity) || 0)).toFixed(4)));
  return {
    id: plan.id,
    code: plan.code,
    productId: plan.productId,
    productName: plan.productName || '未知产品',
    quantity: quantity,
    pushedQuantity,
    remainingQuantity,
    startDate: plan.startDate,
    endDate: plan.endDate,
    status: plan.status
  }
}

// 远程搜索生产计划
const searchPlans = async (query) => {
  const session = activeFormSession
  const form = formData.value
  const request = ++planSearchRequest
  const isCurrent = () => session?.isCurrent() && taskPageActive && request === planSearchRequest && formData.value === form
  if (!isCurrent()) return
  if (!query || query.length < 1) {
    // 没有搜索关键字时显示缓存数据
    filteredPlanList.value = planList.value.slice(0, 50)
    planSearchLoading.value = false
    return
  }

  planSearchLoading.value = true
  try {
    const response = await productionApi.getProductionPlans({
      page: 1,
      pageSize: 50,
      keyword: query.trim()
    }, { headers: { 'X-Data-Year': 'all' } })
    if (!isCurrent()) return

    const planItems = parseListData(response, { enableLog: false })
    filteredPlanList.value = planItems
      .filter(plan => plan.id !== null && plan.id !== undefined)
      .map(plan => formatPlanItem(plan))

    // 更新缓存
    filteredPlanList.value.forEach(item => {
      if (!planList.value.find(p => p.id === item.id)) {
        planList.value.push(item)
      }
    })
  } catch (error) {
    if (!isCurrent()) return
    console.error('搜索生产计划失败:', error)
    filteredPlanList.value = []
  } finally {
    if (isCurrent()) planSearchLoading.value = false
  }
}
const debouncedSearchPlans = createDebouncedRemoteSearch(searchPlans)

// 计划下拉框获得焦点时加载初始数据
const handlePlanSelectFocus = async () => {
  if (filteredPlanList.value.length) return
  const session = activeFormSession
  const form = formData.value
  const request = ++planSearchRequest
  const isCurrent = () => session?.isCurrent() && taskPageActive && request === planSearchRequest && formData.value === form
  if (!isCurrent()) return
  if (filteredPlanList.value.length === 0) {
    planSearchLoading.value = true
    try {
      const response = await productionApi.getProductionPlans({
        page: 1,
        pageSize: 50
      }, { headers: { 'X-Data-Year': 'all' } })
      if (!isCurrent()) return
      const planItems = parseListData(response, { enableLog: false })
      filteredPlanList.value = planItems
        .filter(plan => plan.id !== null && plan.id !== undefined)
        .map(plan => formatPlanItem(plan))

      // 更新缓存
      filteredPlanList.value.forEach(item => {
        if (!planList.value.find(p => p.id === item.id)) {
          planList.value.push(item)
        }
      })
    } catch (error) {
      if (isCurrent()) console.error('加载生产计划列表失败:', error)
    } finally {
      if (isCurrent()) planSearchLoading.value = false
    }
  }
}

import { getProductionStatusText, getProductionStatusColor } from '@/constants/systemConstants'
// 状态相关
const getStatusType = (status) => {
  return getProductionStatusColor(status)
}

const getStatusText = (status) => {
  return getProductionStatusText(status)
}

// 获取状态自定义样式类
const getStatusClass = (status) => {
  if (status === 'in_progress') return 'status-in-progress'
  if (status === 'inspection') return 'status-inspection'
  return ''
}

// 分页处理
const handleSizeChange = (val) => {
  currentPage.value = 1
  pageSize.value = val
  fetchTaskList()
}

const handleCurrentChange = (val) => {
  currentPage.value = val
  fetchTaskList()
}

// 表单处理
const emptyTaskSchedule = () => ({
  schedule: { totalMinutes: 0, totalHours: '0', estimatedEndTime: '', processSchedule: [] },
  conflicts: { hasConflict: false, conflicts: [] },
})
const beginTaskForm = () => {
  if (!taskPageActive) return null
  const session = beginFormPreparation()
  if (!session) return null
  invalidateTaskForm()
  activeFormSession = session
  return session
}
const commitTaskForm = (draft, title, selection, groups, original, schedule = emptyTaskSchedule()) => {
  formData.value = draft
  preparedPlanId = draft.planId
  modalTitle.value = title
  applyProcessSelection?.(selection, draft)
  productionUsers.value = groups
  originalTaskProcess.value = original
  scheduleInfo.value = schedule.schedule
  conflictInfo.value = schedule.conflicts
}
const showCreateModal = async () => {
  const session = beginTaskForm()
  if (!session) return
  try {
    const [taskCode, groups] = await Promise.all([
      getTaskCode(session.isCurrent),
      productionUsers.value.length ? [...productionUsers.value] : fetchProductionUsers(session.isCurrent, false),
    ])
    if (!session.isCurrent()) return
    if (!taskCode) { modalVisible.value = false; return }
    originalPlanId = undefined
    originalTaskQuantity = 0
    commitTaskForm({
      code: taskCode, planId: undefined, productId: '', productName: '', quantity: '',
      processTemplateId: undefined, startDate: null, expectedEndDate: null, manager: '', remarks: '',
    }, '新建生产任务', null, groups || [], { taskId: null, productId: null, templateId: null })
  } catch (error) {
    if (session.isCurrent()) {
      modalVisible.value = false
      ElMessage.error(getApiErrorMessage(error, '初始化生产任务失败'))
    }
  } finally { session.finish() }
}

const handleEdit = async (record) => {
  const session = beginTaskForm()
  if (!session) return
  try {
    if (!planList.value.length || (record.planId && !planList.value.some(plan => String(plan.id) === String(record.planId)))) {
      await fetchPlanList(session.isCurrent)
      if (!session.isCurrent()) return
    }
    const relatedPlan = planList.value.find(plan => String(plan.id) === String(record.planId))
    originalPlanId = record.planId ? Number(record.planId) : undefined
    originalTaskQuantity = parseQuantity(record.quantity) || 0
    const draft = {
      ...record, code: record.code || record.taskCode || '',
      planId: record.planId ? Number(record.planId) : undefined,
      productId: record.productId || relatedPlan?.productId || '',
      productName: record.productName || relatedPlan?.productName || '',
      quantity: parseQuantity(record.quantity), manager: record.manager || '',
      startDate: record.plannedStartTime || record.startDate ? dayjs(record.plannedStartTime || record.startDate).format('YYYY-MM-DD HH:mm') : null,
      expectedEndDate: record.expectedEndDate || null, remarks: record.remarks || '',
    }
    const original = { taskId: record.id, productId: draft.productId, templateId: record.processTemplateId || null }
    const [selection, groupData] = await Promise.all([
      fetchProductProcessTemplates(draft.productId, {
        preserveId: record.processTemplateId || null, preserveSelection: true,
        commit: false, isCurrent: session.isCurrent,
      }),
      fetchProductionGroupByProduct(draft.productId, record.manager, { isCurrent: session.isCurrent, commit: false }),
    ])
    if (!session.isCurrent()) return
    draft.processTemplateId = selection?.templateId ?? record.processTemplateId
    draft.manager = groupData.manager
    const schedule = await doScheduleCalculation({ form: draft, process: original, isCurrent: session.isCurrent, commit: false })
    if (!session.isCurrent()) return
    commitTaskForm(draft, '编辑生产任务', selection, groupData.groups, original, schedule || emptyTaskSchedule())
  } catch (error) {
    if (session.isCurrent()) {
      modalVisible.value = false
      ElMessage.error(getApiErrorMessage(error, '加载生产任务失败'))
    }
  } finally { session.finish() }
}

const handleModalOk = async () => {
  if (!formRef.value || !modalVisible.value || formPreparing.value || planPreparing.value || taskSubmitting.value) return
  if (!authStore.hasPermission(taskSubmitPermission.value)) {
    ElMessage.error('无权提交生产任务')
    return
  }

  taskSubmitting.value = true
  try {
    await formRef.value.validate()

    // 纯 camel 提交（后端 productionTaskMap.fromApi）
    const payload = {
      planId: formData.value.planId,
      productId: formData.value.productId,
      quantity: formData.value.quantity,
      startDate: formData.value.startDate || null,
      expectedEndDate: scheduleInfo.value.estimatedEndTime
        ? scheduleInfo.value.estimatedEndTime.split(' ')[0]
        : (formData.value.expectedEndDate ? dayjs(formData.value.expectedEndDate).format('YYYY-MM-DD') : null),
      manager: formData.value.manager,
      remarks: formData.value.remarks,
      processTemplateId: formData.value.processTemplateId
    }

    if (formData.value.id) {
      // 编辑模式
      await productionApi.updateProductionTask(formData.value.id, payload)
      ElMessage.success('生产任务更新成功')
    } else {
      // 创建模式
      await productionApi.createProductionTask(payload)
      ElMessage.success('生产任务创建成功')
    }

    modalVisible.value = false
    await fetchTaskList()
    // 统计数据已在 fetchTaskList 中更新
  } catch (error) {
    console.error('提交表单失败:', error)
    ElMessage.error(getApiErrorMessage(error, '提交表单失败'))
  } finally {
    taskSubmitting.value = false
  }
}

const handleModalCancel = () => {
  modalVisible.value = false
}
const resetTaskForm = () => {
  if (modalVisible.value) return
  formRef.value?.resetFields()
  // 重置排程信息
  scheduleInfo.value = { totalMinutes: 0, totalHours: '0', estimatedEndTime: '', processSchedule: [] }
  conflictInfo.value = { hasConflict: false, conflicts: [] }
}

const handleDelete = async (row) => {
  if (deletingTask.value) return
  deletingTask.value = true
  try {
    await productionApi.deleteProductionTask(row.id)
    ElMessage.success('删除成功')
    if (detailVisible.value && String(taskDetail.value.id) === String(row.id)) detailVisible.value = false
    await fetchTaskList()
  } catch (error) {
    console.error('删除生产任务失败:', error)
    ElMessage.error('删除失败: ' + (getApiErrorMessage(error, '未知错误')))
  } finally {
    deletingTask.value = false
  }
}

// ===== 排程方法 =====

/**
 * 当排程参数变化时触发（开始时间、数量、产品、生产组）
 * 自动计算工时并检测冲突
 */
const onScheduleParamsChange = () => {
  if (!modalVisible.value || !taskPageActive || formPreparing.value || planPreparing.value) return
  // 防抖：避免频繁请求
  scheduleRequest += 1
  if (scheduleDebounceTimer) clearTimeout(scheduleDebounceTimer)
  scheduleDebounceTimer = setTimeout(() => {
    doScheduleCalculation()
  }, 500)
}

const doScheduleCalculation = async ({
  form = formData.value, process = originalTaskProcess.value,
  isCurrent: ownsSession = () => modalVisible.value && taskPageActive, commit = true,
} = {}) => {
  const request = ++scheduleRequest
  const { productId, quantity, startDate, manager, processTemplateId, id } = form
  const isCurrent = () => ownsSession() && request === scheduleRequest && (!commit || formData.value === form)
    && form.productId === productId && form.quantity === quantity && form.startDate === startDate
    && form.manager === manager && form.processTemplateId === processTemplateId
  const finish = result => {
    if (!isCurrent()) return
    if (commit) {
      scheduleInfo.value = result.schedule
      conflictInfo.value = result.conflicts
    }
    return result
  }
  if (!productId || !quantity || !startDate) return finish(emptyTaskSchedule())
  try {
    const calcRes = await productionApi.calculateSchedule({
      productId, quantity: parseFloat(quantity), startTime: startDate, processTemplateId,
      taskId: id && process.taskId === id && Number(process.productId) === Number(productId)
        && Number(process.templateId || 0) === Number(processTemplateId || 0) ? id : undefined,
    })
    if (!isCurrent()) return
    const data = calcRes.data || calcRes
    if (data.warning) return finish(emptyTaskSchedule())
    const nextSchedule = {
      totalMinutes: data.totalMinutes || 0, totalHours: data.totalHours || '0',
      estimatedEndTime: data.estimatedEndTime || '', processSchedule: data.processSchedule || [],
    }
    let nextConflicts = { hasConflict: false, conflicts: [] }
    if (manager && data.estimatedEndTime) {
      const conflictRes = await productionApi.checkScheduleConflicts({
        manager, startTime: startDate, endTime: data.estimatedEndTime, excludeTaskId: id || null,
      })
      if (!isCurrent()) return
      const cData = conflictRes.data || conflictRes
      nextConflicts = { hasConflict: cData.hasConflict || false, conflicts: cData.conflicts || [] }
    }
    return finish({ schedule: nextSchedule, conflicts: nextConflicts })
  } catch (error) {
    if (isCurrent()) console.error('排程计算失败:', error)
  }
}

/**
 * 采纳建议的开始时间
 */
const applySuggestedStart = (suggestedTime) => {
  if (suggestedTime) {
    // 只取到分钟
    formData.value.startDate = suggestedTime.substring(0, 16)
    onScheduleParamsChange()
  }
}

// ===== 批量排程方法 =====

const batchSchedulableStatuses = new Set([
  'pending',
  'allocated',
  'preparing',
  'material_issuing',
  'material_partial_issued',
  'material_issued',
])
const isBatchScheduleSelectable = (row) => {
  return Boolean(row) && batchSchedulableStatuses.has(row.status)
}

/** 表格多选变化 */
const handleSelectionChange = (rows) => {
  selectedTasks.value = rows.filter(isBatchScheduleSelectable)
}

/** 打开单条任务排程对话框（复用排程弹窗与接口） */
const openSingleScheduleDialog = (row) => {
  if (!isBatchScheduleSelectable(row)) {
    ElMessage.warning('只能对未开工、未报工、未检验的任务排程')
    return
  }
  detailVisible.value = false
  batchTaskList.value = [{ ...row }]
  batchStartTime.value = row.startDate
    ? `${String(row.startDate).slice(0, 10)} 08:00`
    : `${dayjs().format('YYYY-MM-DD')} 08:00`
  batchResult.value = []
  activeBatchGroup.value = row.manager || '未分配'
  batchScheduleVisible.value = true
}

/** 打开一键排程对话框 */
const openBatchScheduleDialog = () => {
  // 复制选中的任务到排序列表
  const schedulableTasks = selectedTasks.value.filter(isBatchScheduleSelectable)
  if (schedulableTasks.length === 0) {
    ElMessage.warning('请选择未开工、未报工、未检验的任务排程')
    return
  }

  batchTaskList.value = schedulableTasks.map(t => ({ ...t }))
  batchStartTime.value = dayjs().format('YYYY-MM-DD') + ' 08:00'
  batchResult.value = []
  // 默认选中第一个组的 Tab
  const firstGroup = batchTaskList.value[0]?.manager || '未分配'
  activeBatchGroup.value = firstGroup
  batchScheduleVisible.value = true
}

/** 组内任务上移/下移 */
const moveGroupTask = (groupIdx, taskIdx, direction) => {
  const group = batchGroupedTasks.value[groupIdx]
  if (!group) return
  const newIdx = taskIdx + direction
  if (newIdx < 0 || newIdx >= group.tasks.length) return

  // 在 batchTaskList 中找到对应的两个任务交换
  const taskA = group.tasks[taskIdx]
  const taskB = group.tasks[newIdx]
  const idxA = batchTaskList.value.findIndex(t => t.id === taskA.id)
  const idxB = batchTaskList.value.findIndex(t => t.id === taskB.id)
  if (idxA >= 0 && idxB >= 0) {
    const list = [...batchTaskList.value]
    const temp = list[idxA]
    list[idxA] = list[idxB]
    list[idxB] = temp
    batchTaskList.value = list
  }
  batchResult.value = []
}

/** 执行批量排程（按生产组并行排程） */
const executeBatchSchedule = async () => {
  if (batchScheduleLoading.value || batchResult.value.length > 0) return
  if (!authStore.hasPermission('production:tasks:update')) {
    ElMessage.error('无权执行批量排程')
    return
  }
  if (!batchStartTime.value) {
    ElMessage.warning('请选择排程起始时间')
    return
  }
  if (batchTaskList.value.length === 0) {
    ElMessage.warning('没有待排程的任务')
    return
  }

  batchScheduleLoading.value = true
  try {
    // 按生产组一次性提交，后端在同一事务中完成整批排程
    const groups = batchGroupedTasks.value
    const scheduleGroups = groups.map(group => ({
      name: group.name,
      taskIds: group.tasks.map(t => t.id),
    }))
    const res = await productionApi.batchSchedule({
      groups: scheduleGroups,
      startTime: batchStartTime.value,
    })
    const data = res.data || res
    const allResults = Array.isArray(data.scheduled) ? data.scheduled : []

    if (allResults.length > 0) {
      batchResult.value = allResults
      ElMessage.success(`成功排程 ${allResults.length} 个任务（${groups.length} 个生产组）`)
      fetchTaskList()
    } else {
      ElMessage.warning('排程结果为空')
    }
  } catch (error) {
    console.error('批量排程失败:', error)
    ElMessage.error('批量排程失败: ' + (getApiErrorMessage(error, '未知错误')))
  } finally {
    batchScheduleLoading.value = false
  }
}

const detailVisible = ref(false)
const taskDetail = ref({})

// 详情弹窗复用当前列表页的记录顺序和列表操作权限/状态判断。
const {
  previousItem: previousTask,
  nextItem: nextTask,
  hasPrevious: hasPreviousTask,
  hasNext: hasNextTask,
  setCurrentItem: setCurrentTask
} = useListDetailNavigation(taskList)

const viewPreviousTask = () => {
  if (!loading.value && previousTask.value) showTaskDetail(previousTask.value)
}

const viewNextTask = () => {
  if (!loading.value && nextTask.value) showTaskDetail(nextTask.value)
}

const taskDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousTask.value,
  hasNext: hasNextTask.value,
  loading: loading.value,
  previous: viewPreviousTask,
  next: viewNextTask
}))

const showTaskDetail = (record) => {
  setCurrentTask(record)
  // 处理数量字段
  const quantity = parseQuantity(record.quantity);

  taskDetail.value = {
    ...record,
    quantity: quantity,
    startDate: record.startDate ? dayjs(record.startDate).format('YYYY-MM-DD') : '-',
    expectedEndDate: record.expectedEndDate ? dayjs(record.expectedEndDate).format('YYYY-MM-DD') : '-',
    actualEndDate: record.actualEndDate ? dayjs(record.actualEndDate).format('YYYY-MM-DD') : '-',
    createdAt: record.createdAt ? dayjs(record.createdAt).format('YYYY-MM-DD HH:mm') : '-',
    updatedAt: record.updatedAt ? dayjs(record.updatedAt).format('YYYY-MM-DD HH:mm') : '-'
  }

  detailVisible.value = true
}

watch(taskList, rows => {
  if (!detailVisible.value) return
  const current = rows.find(row => String(row.id) === String(taskDetail.value.id))
  if (current) showTaskDetail(current)
})

// 生产计划选择处理
const handlePlanChange = async (planId) => {
  if (!activeFormSession?.isCurrent() || formPreparing.value || !taskPageActive) return
  const request = ++formPlanRequest
  const session = activeFormSession
  const form = formData.value
  form.planId = planId || undefined
  const isCurrent = () => taskPageActive && session.isCurrent() && request === formPlanRequest && formData.value === form && String(form.planId || '') === String(planId || '')
  invalidateSchedule()
  invalidateProcessTemplates?.()
  if (!planId) {
    Object.assign(form, { productId: '', productName: '', quantity: '', manager: '', processTemplateId: undefined })
    preparedPlanId = undefined
    applyProcessSelection?.(null, form)
    const empty = emptyTaskSchedule()
    scheduleInfo.value = empty.schedule
    conflictInfo.value = empty.conflicts
    planPreparing.value = false
    return
  }
  const selectedPlan = [...planList.value, ...filteredPlanList.value].find(plan => String(plan.id) === String(planId))
  if (!selectedPlan) { form.planId = preparedPlanId; planPreparing.value = false; return }
  planPreparing.value = true
  try {
    const [selection, groupData] = await Promise.all([
      fetchProductProcessTemplates(selectedPlan.productId, { commit: false, isCurrent }),
      fetchProductionGroupByProduct(selectedPlan.productId, '', { commit: false, isCurrent }),
    ])
    if (!isCurrent()) return
    const defaultQuantity = Number(selectedPlan.remainingQuantity) > 0
      ? selectedPlan.remainingQuantity
      : (selectedPlan.remainingQuantity === 0 ? 0 : selectedPlan.quantity)
    const draft = { ...form, productId: selectedPlan.productId, productName: selectedPlan.productName,
      quantity: defaultQuantity, manager: groupData.manager, processTemplateId: selection?.templateId }
    const schedule = await doScheduleCalculation({ form: draft, isCurrent, commit: false })
    if (!isCurrent()) return
    commitTaskForm(draft, modalTitle.value, selection, groupData.groups, originalTaskProcess.value, schedule || emptyTaskSchedule())
  } catch (error) {
    if (isCurrent()) {
      form.planId = preparedPlanId
      ElMessage.error(getApiErrorMessage(error, '加载生产计划工艺失败'))
    }
  } finally {
    if (request === formPlanRequest) planPreparing.value = false
  }
}

// 获取产品关联的工序模板
const handleProcessTemplateChange = (id) => {
  selectProcessTemplate(id)
  onScheduleParamsChange()
}

// 重置搜索方法
const handleReset = () => {
  searchForm.value.keyword = '';
  searchForm.value.status = '';
  searchForm.value.dateRange = [];
  handleSearch();
};

// 搜索方法
const handleSearch = () => {
  currentPage.value = 1;
  fetchTaskList();
};

// 更新统计数据（从后端返回的数据中获取）
const updateTaskStats = (statistics) => {
  if (statistics) {
    taskStats.value = {
      total: Number(statistics.total) || 0,
      pending: Number(statistics.pending) || 0,
      preparing: Number(statistics.preparing) || 0,
      material_issued: Number(statistics.materialIssued ?? statistics.material_issued) || 0,
      in_progress: Number(statistics.in_progress) || Number(statistics.inProgress) || 0,
      completed: Number(statistics.completed) || 0,
      cancelled: Number(statistics.cancelled) || 0
    };
  }
};

// 显示发料对话框
const showMaterialIssueDialog = (row) => {
  if (materialIssueLoading.value) return
  detailVisible.value = false
  currentTaskForIssue.value = { ...row }
  materialIssueForm.value = {
    taskId: row.id,
    taskCode: row.code,
    productName: row.productName,
    quantity: displayQuantity(row.quantity),
    issueDate: dayjs().format('YYYY-MM-DD')
  }
  materialIssueDialogVisible.value = true
}

// 处理发料
const handleMaterialIssue = async () => {
  if (materialIssueLoading.value) return
  if (!canIssueMaterials.value) {
    ElMessage.error('无权执行发料')
    return
  }
  if (!materialIssueForm.value.issueDate) {
    ElMessage.warning('请选择发料时间')
    return
  }

  const task = { ...currentTaskForIssue.value }
  const issueDate = materialIssueForm.value.issueDate
  if (!task.id) {
    ElMessage.warning('请先选择生产任务')
    return
  }

  try {
    materialIssueLoading.value = true

    const productId = task.productId
    const taskQuantity = task.quantity

    // 1. 获取产品的BOM信息
    const bomRes = await productionApi.getProductBom(productId)
    if (!bomRes.data || !bomRes.data.id) {
      ElMessage.error('该产品没有BOM，无法生成出库单')
      return
    }

    const bom = bomRes.data

    // 2. 计算物料需求
    const materialsRes = await productionApi.calculateMaterials({
      productId: productId,
      bomId: bom.id,
      quantity: Number(taskQuantity),
      forceAnalysis: true
    })

    if (!materialsRes.data || materialsRes.data.length === 0) {
      ElMessage.warning('该产品BOM没有物料明细')
      return
    }

    // 3. 准备出库单数据（操作人取当前登录用户，禁止写 system）
    const currentUser =
      authStore.user?.realName || authStore.user?.name || authStore.realName || ''
    if (!currentUser) {
      ElMessage.error('无法识别当前登录用户，请重新登录后再发料')
      return
    }
    const outboundData = {
      outboundDate: issueDate,
      outboundType: 'bom_issue',
      operator: currentUser,
      remark: `生产任务 ${task.code} 发料`,
      status: 'draft',
      productionTaskId: task.id,
      items: materialsRes.data.map(material => ({
        materialId: material.materialId || material.id,
        quantity: material.requiredQuantity,
        unitId: material.unitId,
        remark: `任务${task.code}所需`
      }))
    }

    // 4. 创建出库单（支持超额确认重试）
    await submitOutbound(outboundData, task)

  } catch (error) {
    console.error('发料失败:', error)
    console.error('错误详情:', error.response?.data)
    ElMessage.error(`发料失败: ${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    materialIssueLoading.value = false
  }
}

// 提交出库单，支持超额领料确认重试
const submitOutbound = async (outboundData, task) => {
  try {
    const outboundRes = await inventoryApi.createOutbound(outboundData)

    const outboundPayload = parseResponseData(outboundRes, {})
    if (outboundPayload?.id || outboundRes.data?.success || outboundRes.success) {
      ElMessage.success(`出库单创建成功！单号：${outboundPayload?.outboundNo || ''}`)
      materialIssueDialogVisible.value = false

      // 更新生产任务状态为配料中 (preparing/material_issuing)
      try {
        await productionApi.updateProductionTaskStatus(task.id, { status: 'preparing' })
      } catch {
      }

      // 刷新任务列表
      await fetchTaskList()
    } else {
      throw new Error(outboundRes.data.message || '创建出库单失败')
    }
  } catch (error) {
    // 超额领料需要用户确认（后端 ResponseHandler 字段为 errorCode，兼容历史 code）
    const errorData = error.response?.data || {}
    const errorCode = errorData.errorCode || errorData.code
    if (errorCode === 'EXCESS_ISSUE' && !outboundData.allowExcess) {
      const excessItems = errorData.details || []
      const excessDesc = excessItems.map(item =>
        `• ${item.materialName || item.materialCode || item.code || '未命名物料'}：${item.message || `超出 ${item.excessQty}`}`
      ).join('\n')

      try {
        await ElMessageBox.confirm(
          `检测到以下物料存在超额领料：\n\n${excessDesc}\n\n是否确认允许超额领料？`,
          '超额领料确认',
          { confirmButtonText: '确认超额领料', cancelButtonText: '取消', type: 'warning', distinguishCancelAndClose: true }
        )
      } catch (confirmationError) {
        if (confirmationError !== 'cancel' && confirmationError !== 'close') throw confirmationError
        ElMessage.info('已取消超额领料')
        return
      }
      // 仅确认交互的取消属于用户取消，重试请求失败由外层展示实际原因。
      await submitOutbound({
        ...outboundData,
        allowExcess: true,
        issueReason: `生产任务 ${task.code} 超额领料（已确认）`
      }, task)
      return
    }
    // 其他错误向上抛出
    throw error
  }
}

// 添加打印任务单方法 - 使用打印模板服务
const printTaskDetail = async () => {
  try {
    const task = taskDetail.value;

    // 获取关联计划编号
    const relatedPlanCode = task.planId
      ? (planList.value.find(plan => String(plan.id) === String(task.planId))?.code || '未找到计划')
      : '-';

    // 准备打印数据
    const printData = {
      code: task.code || '-',
      productName: task.productName || '-',
      productCode: task.productCode || '-',
      specs: task.specs || '-',
      relatedPlanCode: relatedPlanCode,
      quantity: task.quantity !== null && task.quantity !== undefined && task.quantity !== '' || task.quantity === 0 ? formatQuantity(task.quantity) : '-',
      manager: task.manager || '-',
      startDate: task.startDate || '-',
      expectedEndDate: task.expectedEndDate || '-',
      actualEndDate: task.actualEndDate || '-',
      statusText: getStatusText(task.status),
      remarks: task.remarks || '无'
    };

    // 业务 camel；printService 自动展开 snake 模板占位
    const htmlContent = await printService.generateByDefaultTemplate('production', 'production_task', {
      ...printData,
      taskNo: printData.code,
      productName: printData.productName,
      productCode: printData.productCode,
      specification: printData.specs,
      planNo: relatedPlanCode,
      plannedQuantity: printData.quantity,
      responsiblePerson: printData.manager,
      startDate: printData.startDate,
      dueDate: printData.expectedEndDate,
      status: printData.statusText,
      remarks: printData.remarks,
      remark: printData.remarks,
      printTime: new Date().toLocaleString(),
      items: []
    });

    printService.previewDocument(htmlContent);

  } catch (error) {
    ElMessage.error('打印失败: ' + (getApiErrorMessage(error, '未知错误')));
  }
}

// 根据产品ID获取物料的生产组信息
const fetchProductionGroupByProduct = async (productId, assignedManager = '', {
  isCurrent: ownsSession = () => activeFormSession?.isCurrent() && taskPageActive, commit = true,
} = {}) => {
  const form = formData.value
  const isCurrent = () => ownsSession() && (!commit || (formData.value === form && String(form.productId) === String(productId)))
  let groups = [...productionUsers.value]
  if (!groups.length) groups = await fetchProductionUsers(isCurrent, false) || []
  if (!isCurrent()) return null
  let manager = assignedManager && assignedManager !== '未分配' ? assignedManager : ''
  if (productId && !manager) {
    try {
      const response = await baseDataApi.getMaterial(productId)
      if (!isCurrent()) return null
      const product = parseDataObject(response, { enableLog: false })
      if (product?.productionGroupId) {
        const departments = await loadDepartmentOptions()
        if (!isCurrent()) return null
        const productionGroup = departments.find(dept => String(dept.id) === String(product.productionGroupId))
        if (productionGroup) {
          if (!groups.some(group => String(group.id) === String(productionGroup.id))) groups = [...groups, productionGroup]
          manager = productionGroup.name
        }
      } else ElMessage.warning('该物料未设置默认生产组，请手动选择生产组')
    } catch {
      if (isCurrent()) ElMessage.warning('获取物料默认生产组失败，请手动选择生产组')
    }
  }
  if (!isCurrent()) return null
  if (commit) {
    productionUsers.value = groups
    form.manager = manager
  }
  return { groups, manager }
}

// 获取生产部下的子部门；页面缓存与表单准备请求各自校验归属。
const fetchProductionUsers = async (isCurrent = () => taskPageActive, commit = true) => {
  const request = ++productionUsersRequest
  try {
    const departments = (await loadDepartmentOptions()).filter(dept => dept && dept.name)
    if (!isCurrent()) return
    const productionDept = departments.find(dept =>
      dept.name === '生产部' || dept.name === '生产中心' || dept.name.includes('生产')
    )
    const children = productionDept ? departments.filter(dept => String(dept.parentId) === String(productionDept.id)) : []
    const groups = (children.length ? children : departments).map(dept => ({ id: dept.id, name: dept.name, code: dept.code || '' }))
    if (commit && request === productionUsersRequest) productionUsers.value = groups
    return groups
  } catch (error) {
    if (isCurrent()) console.error('获取生产组失败:', error)
    return []
  }
}

onMounted(async () => {
  const isCurrent = taskListRequests.start('initialize');
  try {
    loading.value = true;
    // 先获取所有计划列表，再获取任务列表
    await fetchPlanList();
    if (!taskPageActive || !isCurrent()) return;
    await fetchTaskList();
    if (!taskPageActive || !isCurrent()) return;
    if (!modalVisible.value) await fetchProductionUsers();
  } catch {
    if (taskPageActive && isCurrent()) ElMessage.error('加载数据失败，请刷新页面重试');
  } finally {
    if (isCurrent()) loading.value = false;
  }
})
</script>

<style scoped>
.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0 0 5px 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.task-detail {
  padding: 20px;
}

/* 操作列样式 - 与库存出库页面保持一致 */
.el-table .el-button + .el-button {
  margin-left: 8px;
}

.danger {
  color: var(--color-danger);
}


/* 表格单元格超出内容省略显示 */
:deep(.el-table .el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 表格单元格内的内容也要省略 */
:deep(.el-table .cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 确保表格列不换行 */
:deep(.el-table__body-wrapper .el-table__cell .cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  word-break: keep-all;
}

/* 自定义状态标签颜色 */
/* 生产中 - 深蓝色 */
.status-in-progress {
  --el-tag-bg-color: var(--color-primary) !important;
  --el-tag-border-color: var(--color-primary) !important;
  --el-tag-text-color: var(--color-on-primary) !important;
  background-color: var(--color-primary) !important;
  border-color: var(--color-primary) !important;
  color: var(--color-on-primary) !important;
}

/* 待检验 - 紫色 */
.status-inspection {
  --inspection-status-color: color-mix(in srgb, var(--color-primary) 60%, var(--color-danger));
  --el-tag-bg-color: var(--inspection-status-color) !important;
  --el-tag-border-color: var(--inspection-status-color) !important;
  --el-tag-text-color: var(--color-on-primary) !important;
  background-color: var(--inspection-status-color) !important;
  border-color: var(--inspection-status-color) !important;
  color: var(--color-on-primary) !important;
}
</style>
