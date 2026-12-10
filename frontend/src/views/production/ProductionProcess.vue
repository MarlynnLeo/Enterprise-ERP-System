<!--
/**
 * ProductionProcess.vue
 * @description 生产过程管理页面
 * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page production-process-container">
    <PageHeader title="生产过程" subtitle="管理生产工序与进度" />

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      @search="handleSearch"
      @reset="handleRefresh"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchForm.keyword"
            placeholder="物料名称"
            clearable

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
        <el-form-item label="负责人">
          <el-select v-model="searchForm.manager" placeholder="请选择" clearable @change="handleManagerChange">
            <el-option
              v-for="item in managers"
              :key="item"
              :label="item"
              :value="item"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.total || 0 }}</div>
        <div class="stat-label">任务总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.pending || 0 }}</div>
        <div class="stat-label">未开始</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.preparing || 0 }}</div>
        <div class="stat-label">配料中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.materialIssued || 0 }}</div>
        <div class="stat-label">已发料</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.inProgress || 0 }}</div>
        <div class="stat-label">生产中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ taskStats.completed || 0 }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="生产过程管理" :loading="loading"
        ref="processTableRef"
        :data="taskList"
        :batch-actions="batchActions"
        :batch-refresh="fetchTaskList"
        :batch-loading="submittingCompletion || submittingReturn"
        border
        class="w-full"
        v-loading="loading"
        :fit="true"
        row-key="id"
        label-key="code"
        @row-open="openProcessDetails"
      >

        <!-- 主表格内容 -->
        <el-table-column prop="code" label="任务编号" min-width="140" />
        <el-table-column prop="productCode" label="物料编码" min-width="140" />
        <el-table-column prop="productName" label="产品名称" min-width="180" />
        <el-table-column prop="planCode" label="关联单据" min-width="140">
          <template #default="scope">
            <template v-if="scope.row.planCode">
              {{ scope.row.planCode }}
            </template>
            <span v-else>无关联计划</span>
          </template>
        </el-table-column>
        <el-table-column prop="quantity" label="生产数量" min-width="90">
          <template #default="scope">
            {{ formatQuantity(scope.row.quantity) }}
          </template>
        </el-table-column>
        <el-table-column prop="startDate" label="开始日期" min-width="120">
          <template #default="scope">
            {{ formatDate(scope.row.startDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="expectedEndDate" label="预计结束日期" min-width="120">
          <template #default="scope">
            {{ formatDate(scope.row.expectedEndDate) }}
          </template>
        </el-table-column>
        <el-table-column label="倒计时" min-width="110">
          <template #default="scope">
            <span
              class="countdown-text"
              :class="getCountdownClass(scope.row.expectedEndDate, scope.row.status)"
            >
              {{ getCountdown(scope.row.expectedEndDate, scope.row.status) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="manager" label="负责人" min-width="100" />
        <el-table-column prop="status" label="状态" min-width="110">
          <template #default="scope">
            <el-tag
              :type="getTaskStatusType(scope.row.status)"
              :class="getTaskStatusClass(scope.row.status)"
            >
              {{ getTaskStatusText(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">
            <el-button
              v-if="canStartTask(scope.row)"
              size="small"
              type="success"
              @click="handleStartTask(scope.row)"
              v-permission="'production:tasks:update'"
            >
              开始
            </el-button>
            <el-button
              v-if="scope.row.status === 'in_progress'"
              size="small"
              type="primary"
              @click="handleCompleteTask(scope.row)"
              v-permission="'production:tasks:update'"
            >
              完工
            </el-button>
            <el-button
              v-if="canRequestMaterial(scope.row)"
              size="small"
              type="danger"
              plain
              @click="handleApplyParts(scope.row)"
              v-permission="['production:supplement:create', 'production:process:update']"
            >
              补料
            </el-button>
            <el-button
              v-if="canRequestMaterial(scope.row)"
              size="small"
              type="warning"
              plain
              @click="handleApplyExchange(scope.row)"
              v-permission="['production:exchange:create', 'production:process:update']"
            >
              换料
            </el-button>
            <el-button
              v-if="canReturnMaterial(scope.row)"
              size="small"
              type="warning"
              @click="handleReturnMaterial(scope.row)"
              v-permission="['production:process:update', 'inventory:inbound:create', 'production:exchange:create', 'production:supplement:create']"
            >
              退料
            </el-button>
            <el-button
              size="small"
              :type="hasInstructionDocs(scope.row) ? 'warning' : 'info'"
              :plain="!hasInstructionDocs(scope.row)"
              @click="viewTaskInstructionDocs(scope.row)"
              v-permission="'production:process:view'"
            >
              指导书
            </el-button>
            <el-button
              size="small"
              type="danger"
              plain
              @click="router.push({ path: '/production/anomaly', query: { taskId: scope.row.id } })"
              v-permission="'production:anomaly:create'"
            >
              上报异常
            </el-button>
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

    <AppDialog
      v-model="processDetailsVisible"
      title="生产工序详情"
      mode="view"
      width="1100px"
      :loading="loading"
      :detail-source="processTableRef"
      :detail-record="currentProcessTask"
      :detail-loading="modalVisible || processReportVisible || instructionDocsVisible || allInstructionDocsVisible || previewVisible || completionDialogVisible || applyPartsVisible || applyExchangeVisible || returnMaterialVisible"
    >
      <div v-if="currentProcessTask" class="process-detail">
        <p>{{ currentProcessTask.code }} · {{ currentProcessTask.productName }}</p>
        <h4>工序列表</h4>
        <el-table :data="currentProcessTask.processes" border empty-text="暂无工序">
          <el-table-column prop="processName" label="工序名称" min-width="150" />
          <el-table-column label="实际开始时间" width="170">
            <template #default="scope">{{ formatDateTime(scope.row.actualStartTime) }}</template>
          </el-table-column>
          <el-table-column label="实际结束时间" width="170">
            <template #default="scope">{{ formatDateTime(scope.row.actualEndTime) }}</template>
          </el-table-column>
          <el-table-column label="进度" min-width="220">
            <template #default="scope">
              <el-progress :percentage="scope.row.progress || 0" :status="getProgressStatus(scope.row.progress)" />
            </template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)">{{ getStatusText(scope.row.status) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="350" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="scope">
              <el-button
                v-if="scope.row.status === 'pending' && canStartProcess(currentProcessTask)"
                v-permission="'production:process:update'"
                size="small"
                type="success"
                :disabled="loading"
                @click="handleQuickStart(scope.row, currentProcessTask)"
              >开始</el-button>
              <el-button
                v-if="scope.row.status === 'in_progress' && canCompleteProcess(currentProcessTask)"
                v-permission="'production:reports:create'"
                size="small"
                type="warning"
                :disabled="loading"
                @click="openProcessReportDialog(scope.row, currentProcessTask)"
              >报工</el-button>
              <el-button
                v-if="scope.row.status === 'in_progress' && canCompleteProcess(currentProcessTask)"
                v-permission="'production:process:update'"
                size="small"
                type="success"
                :disabled="loading"
                @click="handleQuickComplete(scope.row, currentProcessTask)"
              >完成</el-button>
              <el-button
                v-permission="'production:process:update'"
                size="small"
                type="primary"
                :disabled="loading"
                @click="showUpdateModal(scope.row, currentProcessTask)"
              >更新</el-button>
              <el-button
                v-permission="'production:process:view'"
                size="small"
                :type="hasInstructionDocs(currentProcessTask) ? 'success' : 'info'"
                :plain="!hasInstructionDocs(currentProcessTask)"
                :disabled="loading"
                @click="viewInstructionDocs(scope.row, currentProcessTask)"
              >查看指导书</el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <template #footer>
        <el-button @click="processDetailsVisible = false">关闭</el-button>
      </template>
    </AppDialog>

    <!-- 查看单个工序作业指导书对话框 -->
    <AppDialog
      v-model="instructionDocsVisible"
      :loading="instructionDocsLoading"
      :title="`${currentProcessName} - 作业指导书`"
      mode="view"
      content-width="wide"
    >
      <div :aria-busy="instructionDocsLoading">
      <pre v-if="currentSopContent" class="process-sop-text">{{ currentSopContent }}</pre>
      <div v-if="currentInstructionDocs.length > 0">
        <el-table :data="currentInstructionDocs" border class="table-row-click w-full"
      @row-dblclick="(row, column, event) => handleTableRowView(row, column, event, () => openInstructionDoc(row))">
          <el-table-column prop="name" label="文件名称" min-width="200" />
          <el-table-column label="上传时间" width="180">
            <template #default="scope">
              {{ scope.row.uploadTime ? dayjs(scope.row.uploadTime).format('YYYY-MM-DD HH:mm') : '-' }}
            </template>
          </el-table-column>
        </el-table>
      </div>
      <EmptyState v-else-if="!currentSopContent" description="该任务工序未配置作业指导书" />
      </div>
      <template #footer>
        <el-button @click="instructionDocsVisible = false">关闭</el-button>
      </template>
    </AppDialog>

    <!-- 查看任务所有工序作业指导书对话框 -->
    <AppDialog
      v-model="allInstructionDocsVisible"
      :loading="allInstructionDocsLoading"
      title="作业指导书"
      mode="view"
      content-width="wide"
    >
      <div :aria-busy="allInstructionDocsLoading">
      <div v-if="allProcessInstructionDocs.length > 0">
        <el-table
          :data="allProcessInstructionDocs"
          border
          class="table-row-click w-full"
          @row-dblclick="(row, column, event) => handleTableRowView(row, column, event, () => openInstructionDoc(row))"
        >
          <el-table-column prop="processName" label="工序名称" width="120" />
          <el-table-column prop="name" label="文件名称" min-width="200" />
          <el-table-column label="上传时间" width="180">
            <template #default="scope">
              {{ scope.row.uploadTime ? dayjs(scope.row.uploadTime).format('YYYY-MM-DD HH:mm') : '-' }}
            </template>
          </el-table-column>
        </el-table>
      </div>
      <EmptyState v-else description="暂无作业指导书" />
      </div>
      <template #footer>
        <el-button @click="allInstructionDocsVisible = false">关闭</el-button>
      </template>
    </AppDialog>

    <!-- 文件预览对话框 -->
    <AppDialog
      v-model="previewVisible"
      mode="preview"
      :title="previewFileName"
      :close-on-click-modal="false"
    >
      <VueOfficeDocx
        v-if="previewFileType === '.docx' || previewFileType === '.doc'"
        :src="previewFileUrl"
        class="preview-fill"
        @rendered="handleDocRendered"
        @error="handleDocError"
      />
      <VueOfficeExcel
        v-else-if="previewFileType === '.xlsx' || previewFileType === '.xls'"
        :src="previewFileUrl"
        class="preview-fill"
        @rendered="handleDocRendered"
        @error="handleDocError"
      />
      <iframe
        v-else
        :src="previewFileUrl"
        class="iframe-full"
        frameborder="0"
      ></iframe>
      <template #footer>
        <el-button @click="previewVisible = false">关闭</el-button>
        <el-button type="primary" @click="downloadFile">下载文件</el-button>
      </template>
    </AppDialog>

    <!-- 更新进度弹窗 -->
    <AppDialog
      v-model="modalVisible"
      title="更新生产进度"
      mode="form"
      width="600px"
    >
      <el-form
        ref="formRef"
        :model="formData"
        :rules="rules"
        label-width="120px"
      >
        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="工序名称" prop="processName">
              <el-input v-model="formData.processName" disabled />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="当前状态" prop="status">
              <el-select v-model="formData.status" placeholder="请选择状态" class="w-full">
                <el-option label="未开始" value="pending" v-if="formData.progress === 0" />
                <el-option label="生产中" value="in_progress" v-if="formData.progress < 100" />
                <el-option label="已完成" value="completed" v-if="formData.progress === 100" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="进度" prop="progress">
              <el-slider
                v-model="formData.progress"
                :min="0"
                :max="100"
                :step="5"
                show-input
                :disabled="formData.status === 'completed'"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20" v-if="showActualStartTimeInput">
          <el-col :span="24">
            <el-form-item label="实际开始时间" prop="actualStartTime">
              <el-date-picker
                v-model="formData.actualStartTime"
                type="datetime"
                value-format="YYYY-MM-DD HH:mm:ss"
                placeholder="选择实际开始时间"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20" v-if="formData.status === 'completed'">
          <el-col :span="24">
            <el-form-item label="实际结束时间" prop="actualEndTime">
              <el-date-picker
                v-model="formData.actualEndTime"
                type="datetime"
                value-format="YYYY-MM-DD HH:mm:ss"
                placeholder="选择实际结束时间"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="备注" prop="remarks">
              <el-input
                v-model="formData.remarks"
                type="textarea"
                placeholder="请输入备注信息"
                :rows="4"
              />
            </el-form-item>
          </el-col>
        </el-row>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="modalVisible = false">取消</el-button>
          <el-button type="primary" @click="handleModalOk">确定</el-button>
        </div>
      </template>
        </AppDialog>

    <!-- 工序报工对话框 -->
    <AppDialog
      v-model="processReportVisible"
      :loading="processReportLoading || processReportSubmitting"
      title="工序报工"
      mode="form"
      width="560px"
    >
      <el-form :model="processReportForm" label-width="110px">
        <el-form-item label="任务编号">
          <el-input :model-value="processReportForm.taskCode" disabled />
        </el-form-item>
        <el-form-item label="产品 / 工序">
          <el-input :model-value="`${processReportForm.productName} · ${processReportForm.processName}`" disabled />
        </el-form-item>
        <el-form-item label="报工额度">
          <el-tag type="info">
            计划 {{ formatQuantity(processReportForm.planQuantity) }} · 已报 {{ formatQuantity(processReportForm.reportedQuantity) }} · 剩余可报 {{ formatQuantity(processReportForm.remainingQuantity) }}
          </el-tag>
        </el-form-item>
        <el-form-item label="本次完成数量" required>
          <el-input-number
            v-model="processReportForm.completedQuantity"
            :min="1"
            :max="Math.max(1, processReportForm.remainingQuantity)"
            :precision="2"
            controls-position="right"
            class="w-full"
            @change="handleProcessReportQtyChange"
          />
        </el-form-item>
        <el-form-item label="合格数量" required>
          <el-input-number
            v-model="processReportForm.qualifiedQuantity"
            :min="0"
            :max="Math.max(0, Number(processReportForm.completedQuantity) || 0)"
            :precision="2"
            controls-position="right"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="实际工时 (h)">
          <el-input-number
            v-model="processReportForm.workHours"
            :min="0"
            :max="9999"
            :precision="2"
            :step="0.5"
            controls-position="right"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="报工日期" required>
          <el-date-picker
            v-model="processReportForm.reportDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择报工日期"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="processReportForm.remarks"
            type="textarea"
            :rows="2"
            placeholder="可选，报满剩余数量后将自动完成本工序"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button :disabled="processReportSubmitting" @click="processReportVisible = false">取消</el-button>
          <el-button
            type="primary"
            :loading="processReportSubmitting"
            :disabled="processReportLoading || processReportSubmitting || processReportForm.remainingQuantity <= 0"
            @click="submitProcessReport"
          >
            提交报工
          </el-button>
        </div>
      </template>
    </AppDialog>

    <!-- 完工登记对话框 -->
    <AppDialog
      v-model="completionDialogVisible"
      title="完工登记"
      mode="form"
      width="500px"
    >
      <el-form :model="completionForm" label-width="120px">
        <el-form-item label="任务编号">
          <el-input v-model="completionForm.taskCode" disabled />
        </el-form-item>
        <el-form-item label="产品名称">
          <el-input v-model="completionForm.productName" disabled />
        </el-form-item>
        <el-form-item label="订单数量">
          <el-input :value="completionForm.totalQuantity" disabled />
        </el-form-item>
        <el-form-item label="已完工数量">
          <el-input :value="completionForm.completedQuantity" disabled />
        </el-form-item>
        <el-form-item label="剩余数量">
          <el-input :value="remainingQuantity" disabled />
        </el-form-item>
        <el-form-item v-if="remainingQuantity > 0" label="本次完工数量" required>
          <el-input-number
            v-model="completionForm.quantity"
            :min="1"
            :max="remainingQuantity"
            :precision="0"
          />
        </el-form-item>
        <el-form-item v-else label="完工说明">
          <el-tag type="success">
            各工序已累计报工满额（{{ completionForm.completedQuantity }} / {{ completionForm.totalQuantity }}），可直接确认流转待检
          </el-tag>
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="completionForm.remark"
            type="textarea"
            :rows="2"
            placeholder="可选，如：急单先完工100件"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="completionDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="submitCompletion" :loading="submittingCompletion">
            确认完工
          </el-button>
        </div>
      </template>
        </AppDialog>

    <!-- 补料申请对话框 -->
    <AppDialog
      v-model="applyPartsVisible"
      :loading="applyPartsLoading || submittingApply"
      title="零部件补料申请"
      mode="form"
      width="600px"
    >
      <el-form :model="applyPartsForm" :rules="applyPartsRules" ref="applyPartsFormRef" label-width="100px">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="任务编号">
              <el-input v-model="applyPartsForm.taskCode" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="产品名称">
              <el-input v-model="applyPartsForm.productName" disabled />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="补料物料" prop="materialId">
          <!-- 替换为 BOM 表格选择 -->
          <div class="bom-selection-area" v-if="bomList.length > 0">
            <p class="bom-tip">请从BOM清单中选择，或搜索其他物料：</p>
            <el-table
              :data="bomList"
              border
              size="small"
              highlight-current-row
              @current-change="handleBomSelect"
              :aria-busy="applyPartsLoading"
              class="preview-scroll-box"
            >
              <el-table-column prop="materialCode" label="编码" width="120" />
              <el-table-column prop="materialName" label="名称" min-width="120" />
              <el-table-column prop="materialSpecs" label="规格" width="100" show-overflow-tooltip />
              <el-table-column prop="stockQuantity" label="库存" width="80">
                <template #default="{ row }">{{ Number(row.stockQuantity) }}</template>
              </el-table-column>
            </el-table>
          </div>

          <el-select
            v-model="applyPartsForm.materialId"
            filterable
            remote
            reserve-keyword
            placeholder="搜索物料（如不在BOM中）"
            :remote-method="debouncedSearchMaterials"
            :loading="materialLoading"
            class="w-full"
            @change="handleMaterialChange"
          >
            <el-option
              v-for="item in materialOptions"
              :key="item.id"
              :label="item.label"
              :value="item.id"
            />
          </el-select>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="补料数量" prop="quantity">
              <el-input-number
                v-model="applyPartsForm.quantity"
                :min="0.01"
                :precision="2"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="单位">
              <el-input v-model="applyPartsForm.unitName" disabled placeholder="自动获取" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="补料原因" prop="reason">
          <el-select v-model="applyPartsForm.reason" placeholder="请选择原因" class="w-full" allow-create filterable>
            <el-option
              v-for="item in supplementReasonOptions"
              :key="item.id"
              :label="item.reasonName"
              :value="item.reasonName"
            />
          </el-select>
        </el-form-item>

        <!-- ✅ 来料不良时：纯提示，无需操作 -->
        <el-alert
          v-if="isDefectiveReason"
          title="系统将自动生成不良退回入库单，退回至隔离区仓库"
          type="success"
          :closable="false"
          show-icon
          class="mb-12"
        />

        <el-form-item label="详细说明">
          <el-input
            v-model="applyPartsForm.remark"
            type="textarea"
            :rows="2"
            placeholder="请详细描述补料原因"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="applyPartsVisible = false" size="large">取消</el-button>
          <el-button type="primary" @click="submitApplyParts" :loading="submittingApply" size="large">
            提交申请
          </el-button>
        </div>
      </template>
        </AppDialog>

    <!-- 换料申请对话框 -->
    <AppDialog
      v-model="applyExchangeVisible"
      :loading="applyExchangeLoading || submittingExchange"
      title="零部件换料申请"
      mode="form"
      width="600px"
    >
      <el-form :model="applyExchangeForm" :rules="applyExchangeRules" ref="applyExchangeFormRef" label-width="100px">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="任务编号">
              <el-input v-model="applyExchangeForm.taskCode" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="产品名称">
              <el-input v-model="applyExchangeForm.productName" disabled />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="退下物料" prop="fromMaterialId">
          <el-select
            v-model="applyExchangeForm.fromMaterialId"
            filterable
            remote
            reserve-keyword
            placeholder="选择原物料"
            :remote-method="debouncedSearchMaterials"
            :loading="materialLoading"
            class="w-full"
            @change="handleExchangeFromMaterialChange"
          >
            <el-option
              v-for="item in materialOptions"
              :key="`from-${item.id}`"
              :label="item.label"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="换上物料" prop="toMaterialId">
          <el-select
            v-model="applyExchangeForm.toMaterialId"
            filterable
            remote
            reserve-keyword
            placeholder="选择替换物料"
            :remote-method="debouncedSearchMaterials"
            :loading="materialLoading"
            class="w-full"
            @change="handleExchangeToMaterialChange"
          >
            <el-option
              v-for="item in materialOptions"
              :key="`to-${item.id}`"
              :label="item.label"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="换料数量" prop="quantity">
              <el-input-number v-model="applyExchangeForm.quantity" :min="0.01" :precision="2" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="退回仓库" prop="returnLocationId">
              <el-select v-model="applyExchangeForm.returnLocationId" filterable class="w-full" placeholder="选择退回仓库">
                <el-option
                  v-for="item in returnLocationOptions"
                  :key="item.id"
                  :label="item.name || item.locationName || item.warehouseName"
                  :value="item.id"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="换料原因" prop="reason">
          <el-select v-model="applyExchangeForm.reason" placeholder="请选择原因" class="w-full" allow-create filterable>
            <el-option
              v-for="item in supplementReasonOptions"
              :key="item.id"
              :label="item.reasonName"
              :value="item.reasonName"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="详细说明">
          <el-input v-model="applyExchangeForm.remark" type="textarea" :rows="2" placeholder="请说明为何换料" />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="applyExchangeVisible = false" size="large">取消</el-button>
          <el-button type="primary" @click="submitApplyExchange" :loading="submittingExchange" size="large">
            提交申请
          </el-button>
        </div>
      </template>
    </AppDialog>

    <!-- 退料对话框 -->
    <AppDialog
      v-model="returnMaterialVisible"
      :loading="returnMaterialLoading || submittingReturn"
      title="生产退料"
      mode="form"
      width="850px"
    >
      <el-form :model="returnMaterialForm" :rules="returnMaterialRules" ref="returnMaterialFormRef" label-width="100px">
        <el-form-item label="任务编号">
          <el-input v-model="returnMaterialForm.taskCode" disabled />
        </el-form-item>
        <el-form-item label="产品名称">
          <el-input v-model="returnMaterialForm.productName" disabled />
        </el-form-item>

        <!-- BOM物料列表（勾选要退的物料） -->
        <el-form-item label="选择物料">
          <el-table
            v-if="returnBomList.length > 0"
            ref="returnBomTableRef"
            :data="returnBomList"
            size="small"
            max-height="250"
            @selection-change="handleReturnSelectionChange"
            class="w-full"
          >
            <el-table-column type="selection" width="40" />
            <el-table-column prop="materialCode" label="编码" width="120" />
            <el-table-column prop="materialName" label="名称" min-width="120" />
            <el-table-column prop="materialSpecs" label="规格" width="100" />
            <el-table-column prop="unitUsage" label="BOM用量" width="80" />
            <el-table-column label="退料数量" width="120">
              <template #default="scope">
                <el-input-number
                  v-model="scope.row.returnQty"
                  :min="0"
                  :precision="2"
                  size="small"
                  controls-position="right"
                  class="w-full"
                />
              </template>
            </el-table-column>
          </el-table>
          <EmptyState v-else description="该任务无BOM数据" :image-size="40" />
          <div v-if="returnItems.length > 0" class="return-hint">
            已选择 {{ returnItems.length }} 种物料退料
          </div>
        </el-form-item>

        <el-form-item label="备注">
          <el-input
            v-model="returnMaterialForm.remark"
            type="textarea"
            :rows="2"
            placeholder="退料原因说明"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="returnMaterialVisible = false" size="large">取消</el-button>
          <el-button type="primary" @click="submitReturnMaterial" :loading="submittingReturn" size="large">
            确认退料
          </el-button>
        </div>
      </template>
        </AppDialog>

  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { processSnapshotInstructions } from '@/utils/productProcessRoute'
import { defineAsyncComponent, ref, reactive, onMounted, onActivated, onBeforeUnmount, onDeactivated, watch, computed } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'

import dayjs from 'dayjs'
import { formatDate, formatDateTime } from '@/utils/helpers/dateUtils'
// 格式化数量：去除尾零，整数不显示小数点
const formatQuantity = (val) => {
  if (val === null || val === undefined || val === '') return '-'
  const num = Number(val)
  if (isNaN(num)) return val
  return num % 1 === 0 ? num.toFixed(0) : parseFloat(num.toFixed(2)).toString()
}
import { baseDataApi, commonApi, financeApi, inventoryApi, productionApi } from '@/api'
import { parseListData } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { getProductionStatusText, getProductionStatusColor } from '@/constants/systemConstants'

// 工序状态标签（统一调用配置中心）
const getStatusType = (status) => getProductionStatusColor(status)
const getStatusText = (status) => getProductionStatusText(status)
import { useAuthStore } from '@/stores/auth'
import { buildResourceUrl } from '@/config/app'
// 权限store
const authStore = useAuthStore()
const router = useRouter()
const canStartTask = row => ['material_issued', 'material_partial_issued'].includes(row.status)
const batchActions = [{
  key: 'start', label: '开始', type: 'success', permission: 'production:tasks:update',
  canRun: canStartTask,
  skipReason: () => '仅已发料或部分发料且未开始的任务可以开始',
  execute: row => productionApi.updateProductionTaskStatus(row.id, { status: 'in_progress' }),
  successMessage: response => {
    const warnings = (response?.data ?? response)?.warnings
    return `任务已开始${Array.isArray(warnings) && warnings.length ? `；${warnings.join('；')}` : ''}`
  }
}]
const BATCH_MATERIAL_QUERY_LIMIT = 100
const chunkArray = (items, size) => {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

// 统一解析后端返回的业务警告并展示给用户
const showBusinessWarnings = (res) => {
  const data = res?.data || res
  if (data?.warnings && Array.isArray(data.warnings)) {
    data.warnings.forEach((msg, idx) => {
      setTimeout(() => {
        ElMessage.warning({ message: msg, duration: 10000, showClose: true })
      }, (idx + 1) * 600)
    })
  }
}

// 导入样式
import '@vue-office/docx/lib/v3/index.css'
import '@vue-office/excel/lib/v3/index.css'

const VueOfficeDocx = defineAsyncComponent(() => import('@vue-office/docx/lib/v3/index.js'))
const VueOfficeExcel = defineAsyncComponent(() => import('@vue-office/excel/lib/v3/index.js'))

// 数据定义
const loading = ref(false)
const taskList = ref([])
const processTableRef = ref(null)
const processDetailsVisible = ref(false)
const processDetailTaskId = ref(null)
const currentProcessTask = computed(() => processDetailTaskId.value == null ? null
  : taskList.value.find(task => String(task.id) === String(processDetailTaskId.value)) || null)
const closeProcessDetails = () => {
  processDetailsVisible.value = false
  processDetailTaskId.value = null
}
const openProcessDetails = (row) => {
  if (loading.value || !row || !taskList.value.some(task => String(task.id) === String(row.id))) return
  processDetailTaskId.value = row.id
  processDetailsVisible.value = true
}
watch(processDetailsVisible, open => { if (!open) processDetailTaskId.value = null }, { flush: 'sync' })
watch(currentProcessTask, task => { if (!task) closeProcessDetails() }, { flush: 'sync' })
watch(() => authStore.user?.id, closeProcessDetails, { flush: 'sync' })
onDeactivated(closeProcessDetails)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize())
const total = ref(0)

// 搜索表单
const searchForm = ref({
  keyword: '',  // 合并的搜索关键词（任务编号/产品名称/产品编码）
  manager: '',
  dateRange: []  // 时间范围
})

// 负责人列表
const managers = ref([])

// 统计数据
const taskStats = ref({
  total: 0,
  pending: 0,
  preparing: 0,
  materialIssued: 0,
  inProgress: 0,
  completed: 0,
  cancelled: 0
})

// 表单相关
const modalVisible = ref(false)
const formRef = ref()
const formData = ref({
  id: '',
  processName: '',
  status: '',
  progress: 0,
  taskStatus: '',
  actualStartTime: null,
  actualEndTime: null,
  remarks: ''
})

const rules = {
  status: [{ required: true, message: '请选择状态', trigger: 'change' }],
  progress: [{ required: true, message: '请设置进度', trigger: 'change' }],
  actualStartTime: [{ required: true, message: '请选择实际开始时间', trigger: 'change' }]
}

// 完工对话框相关
const completionDialogVisible = ref(false)
const submittingCompletion = ref(false)
const completionForm = ref({
  taskId: null,
  taskCode: '',
  productName: '',
  totalQuantity: 0,
  completedQuantity: 0,
  quantity: 0,
  remark: ''
})

const remainingQuantity = computed(() => (
  Number(completionForm.value.totalQuantity || 0) - Number(completionForm.value.completedQuantity || 0)
))

// 补料申请相关逻辑
const applyPartsVisible = ref(false)
const { loading: applyPartsLoading, begin: beginApplyParts } = useDialogLoadSession(applyPartsVisible)
const submittingApply = ref(false)
const materialLoading = ref(false)
const materialOptions = ref([])
const applyPartsFormRef = ref()
const applyPartsForm = ref({
  taskId: null,
  taskCode: '',
  productName: '',
  materialId: null,
  quantity: 1,
  unitId: null,
  unitName: '',
  reason: '',
  remark: '',
  returnDefective: true,
  returnLocationId: null // 隔离区仓库ID
})

// 计算属性：是否是来料不良原因
const isDefectiveReason = computed(() => {
  const reason = applyPartsForm.value.reason
  return reason && reason.includes('来料不良')
})

// 仓库列表
const warehouseList = ref([])
const returnLocationOptions = computed(() => warehouseList.value || [])

// Read both lists before committing a new task's form.
const loadMaterialFormOptions = async (taskId) => {
  const [bom, locations] = await Promise.all([
    productionApi.getTaskBom(taskId),
    baseDataApi.getLocations({ page: 1, pageSize: 50 })
  ])
  return { bom: parseListData(bom, { enableLog: false }), locations: parseListData(locations, { enableLog: false }) }
}

const applyPartsRules = {
  materialId: [{ required: true, message: '请选择物料', trigger: 'change' }],
  quantity: [{ required: true, message: '请输入数量', trigger: 'blur' }],
  reason: [{ required: true, message: '请选择或输入原因', trigger: 'change' }]
}

// BOM 数据
const bomList = ref([])

// 打开补料对话框
const handleApplyParts = async (row) => {
  if (submittingApply.value || submittingExchange.value) return
  applyExchangeVisible.value = false
  const session = beginApplyParts()
  if (!session) return
  const nextForm = {
    taskId: row.id,
    taskCode: row.code,
    productName: row.productName,
    materialId: null,
    quantity: 1,
    unitId: null,
    unitName: '',
    reason: '',
    remark: '',
    returnDefective: true,
    returnLocationId: null
  }
  try {
    const options = await loadMaterialFormOptions(row.id)
    if (!session.isCurrent()) return
    nextForm.returnLocationId = options.locations.find(location => location.type === 'quarantine')?.id || null
    applyPartsForm.value = nextForm
    materialOptions.value = []
    bomList.value = options.bom
    warehouseList.value = options.locations
  } catch (error) {
    if (session.isCurrent()) {
      applyPartsVisible.value = false
      ElMessage.error(getApiErrorMessage(error, '加载补料资料失败，请重试'))
    }
  } finally { session.finish() }
}

// 补料原因列表
const supplementReasonOptions = ref([])

// 获取补料原因
const fetchSupplementReasons = async () => {
    if (typeof financeApi?.cost?.getSupplementReasons !== 'function') return
    try {
        const res = await financeApi.cost.getSupplementReasons()
        supplementReasonOptions.value = parseListData(res, { enableLog: false })
    } catch (error) {
        console.error('获取补料原因失败', error)
    }
}

onMounted(() => {
    fetchSupplementReasons()
})

// 处理BOM表格选择
const handleBomSelect = (row) => {
  if (!row) return

  // 将选中的BOM项添加到下拉选项中，并选中
  const option = {
    id: row.materialId,
    label: `${row.materialCode} - ${row.materialName} (${row.materialSpecs || '-'})`,
    unitId: row.unitId,
    unitName: row.unitName
  }

  // 检查是否已存在
  const exists = materialOptions.value.find(opts => opts.id === option.id)
  if (!exists) {
    materialOptions.value.push(option)
  }

  applyPartsForm.value.materialId = row.materialId
  applyPartsForm.value.unitId = row.unitId
  applyPartsForm.value.unitName = row.unitName
}

// 搜索物料
let materialSearchRequest = 0
onBeforeUnmount(() => { materialSearchRequest += 1 })
const searchMaterials = async (query) => {
  const request = ++materialSearchRequest
  const forParts = applyPartsVisible.value
  const owner = forParts ? applyPartsForm.value : applyExchangeForm.value
  const isCurrent = () => request === materialSearchRequest && (forParts
    ? applyPartsVisible.value && applyPartsForm.value === owner
    : applyExchangeVisible.value && applyExchangeForm.value === owner)
  if (!query) {
    materialOptions.value = []
    materialLoading.value = false
    return
  }

  try {
    materialLoading.value = true
    const res = await baseDataApi.getMaterials({
      page: 1,
      limit: 20,
      search: query,
      status: 1
    })
    if (!isCurrent()) return

    // 解析返回结构，兼容 paginated response
    const items = parseListData(res, { enableLog: false })

    materialOptions.value = items.map(item => {
      const normalized = {
        id: item.id,
        code: item.code || item.materialCode || '',
        name: item.name || item.materialName || '',
        label: `${item.code} - ${item.name} (${item.specs || '-'})`,
        unitId: item.unitId,
        unitName: item.unitName
      }
      if (normalized.id != null) materialDisplayMap.set(Number(normalized.id), normalized)
      return normalized
    })
  } catch (error) {
    if (isCurrent()) console.error('搜索物料失败', error)
  } finally {
    if (request === materialSearchRequest) materialLoading.value = false
  }
}
const debouncedSearchMaterials = createDebouncedRemoteSearch(searchMaterials)

// 选择物料后自动填充单位
const handleMaterialChange = (val) => {
  const selected = materialOptions.value.find(item => item.id === val)
  if (selected) {
    applyPartsForm.value.unitId = selected.unitId
    applyPartsForm.value.unitName = selected.unitName
  }
}

// 提交补料申请
const submitApplyParts = async () => {
  if (applyPartsLoading.value || submittingApply.value || !applyPartsVisible.value) return
  if (!applyPartsFormRef.value) return

  await applyPartsFormRef.value.validate(async (valid) => {
    if (valid) {
      try {
        submittingApply.value = true

        // 步骤1：生成补料出库单（新料发出）
        const payload = {
          outbound_date: dayjs().format('YYYY-MM-DD'),
          status: 'draft',
          outbound_type: 'supplement',
          production_task_id: applyPartsForm.value.taskId,
          force_excess: true,
          issue_reason: applyPartsForm.value.reason,
          remark: `【补料申请】${applyPartsForm.value.remark || applyPartsForm.value.reason}`,
          items: [
            {
              materialId: applyPartsForm.value.materialId,
              quantity: applyPartsForm.value.quantity,
              unitId: applyPartsForm.value.unitId,
              remark: applyPartsForm.value.remark
            }
          ]
        }

        await inventoryApi.createOutbound(payload)

        let successMsg = '补料申请已提交，生成的出库单为草稿状态，请联系仓库审核。'

        // 步骤2：来料不良 → 自动生成不良退回入库单（直接退入隔离区）
        if (isDefectiveReason.value && applyPartsForm.value.returnLocationId) {
          try {
            const currentUser = authStore.user?.realName || authStore.user?.name || authStore.realName || ''
            if (!currentUser) {
              ElMessage.error('无法识别当前登录用户，请重新登录后再操作')
              return
            }

            const inboundPayload = {
              inbound_date: dayjs().format('YYYY-MM-DD'),
              location_id: applyPartsForm.value.returnLocationId,
              status: 'draft',
              operator: currentUser,
              inbound_type: 'defective_return',
              reference_type: 'production_task',
              reference_id: applyPartsForm.value.taskId,
              reference_no: applyPartsForm.value.taskCode,
              remark: `【不良退回】产线退回来料不良物料，关联补料申请。${applyPartsForm.value.remark || ''}`,
              items: [
                {
                  material_id: applyPartsForm.value.materialId,
                  quantity: applyPartsForm.value.quantity,
                  unit_id: applyPartsForm.value.unitId,
                  location_id: applyPartsForm.value.returnLocationId, // 明确把退回舱位传给明细，防止后端只查明细仓位时丢失
                  remark: `来料不良退回 - ${applyPartsForm.value.remark || '待质检处置'}`
                }
              ]
            }

            await inventoryApi.createInbound(inboundPayload)

            // 新流程：此步骤仅发起退回隔离区的入库单草稿，不越权直接生成 NCP
            // 等待库管确认收货后，由后端服务自动抛出进料检验单(IQA)，再由检验定性抛出 NCP。
            successMsg = '补料申请已提交！不良品收货通知已发送至入库管理，等待库管入库后将由品质部门处理。'
          } catch (returnError) {
            console.error('创建不良退回单失败:', returnError)
            successMsg = '补料出库单已生成，但退回单创建失败，请手动到入库管理创建。'
          }
        }

        ElMessage.success(successMsg)
        applyPartsVisible.value = false
      } catch (error) {
        console.error('补料申请提交失败:', error)
        console.error('后端返回:', error.response?.data)
        const backendMessage = getApiErrorMessage(error, '提交失败')
        ElMessage.error(backendMessage)
      } finally {
        submittingApply.value = false
      }
    }
  })
}

const applyExchangeVisible = ref(false)
const { loading: applyExchangeLoading, begin: beginApplyExchange } = useDialogLoadSession(applyExchangeVisible)
const submittingExchange = ref(false)
const applyExchangeFormRef = ref()
const applyExchangeForm = ref({
  taskId: null,
  taskCode: '',
  productName: '',
  fromMaterialId: null,
  fromUnitId: null,
  toMaterialId: null,
  toUnitId: null,
  quantity: 1,
  returnLocationId: null,
  reason: '',
  remark: ''
})
watch([applyPartsVisible, applyExchangeVisible], () => {
  materialSearchRequest += 1
  materialLoading.value = false
}, { flush: 'sync' })
const applyExchangeRules = {
  fromMaterialId: [{ required: true, message: '请选择退下物料', trigger: 'change' }],
  toMaterialId: [{ required: true, message: '请选择换上物料', trigger: 'change' }],
  quantity: [{ required: true, message: '请输入数量', trigger: 'blur' }],
  returnLocationId: [{ required: true, message: '请选择退回仓库', trigger: 'change' }],
  reason: [{ required: true, message: '请选择或输入原因', trigger: 'change' }]
}

const handleApplyExchange = async (row) => {
  if (submittingExchange.value || submittingApply.value) return
  applyPartsVisible.value = false
  const session = beginApplyExchange()
  if (!session) return
  const nextForm = {
    taskId: row.id,
    taskCode: row.code,
    productName: row.productName,
    fromMaterialId: null,
    fromUnitId: null,
    toMaterialId: null,
    toUnitId: null,
    quantity: 1,
    returnLocationId: null,
    reason: '',
    remark: ''
  }
  try {
    const options = await loadMaterialFormOptions(row.id)
    if (!session.isCurrent()) return
    nextForm.returnLocationId = options.locations.find(location => location.type === 'quarantine')?.id || options.locations[0]?.id || null
    applyExchangeForm.value = nextForm
    materialOptions.value = []
    bomList.value = options.bom
    warehouseList.value = options.locations
  } catch (error) {
    if (session.isCurrent()) {
      applyExchangeVisible.value = false
      ElMessage.error(getApiErrorMessage(error, '加载换料资料失败，请重试'))
    }
  } finally { session.finish() }
}

const materialDisplayMap = reactive(new Map())

const handleExchangeFromMaterialChange = (materialId) => {
  const selected = materialOptions.value.find((item) => item.id === materialId) || materialDisplayMap.get(Number(materialId))
  applyExchangeForm.value.fromUnitId = selected?.unitId || null
  if (selected) materialDisplayMap.set(Number(materialId), selected)
}

const handleExchangeToMaterialChange = (materialId) => {
  const selected = materialOptions.value.find((item) => item.id === materialId) || materialDisplayMap.get(Number(materialId))
  applyExchangeForm.value.toUnitId = selected?.unitId || null
  if (selected) materialDisplayMap.set(Number(materialId), selected)
}

const submitApplyExchange = async () => {
  if (applyExchangeLoading.value || submittingExchange.value || !applyExchangeVisible.value) return
  if (!applyExchangeFormRef.value) return
  await applyExchangeFormRef.value.validate(async (valid) => {
    if (!valid || submittingExchange.value) return
    try {
      submittingExchange.value = true
      await productionApi.createMaterialRequest(applyExchangeForm.value.taskId, {
        requestType: 'exchange',
        toMaterialId: applyExchangeForm.value.toMaterialId,
        toUnitId: applyExchangeForm.value.toUnitId || undefined,
        fromMaterialId: applyExchangeForm.value.fromMaterialId,
        fromUnitId: applyExchangeForm.value.fromUnitId || undefined,
        returnLocationId: applyExchangeForm.value.returnLocationId,
        quantity: applyExchangeForm.value.quantity,
        reason: applyExchangeForm.value.reason,
        remark: applyExchangeForm.value.remark || ''
      })
      ElMessage.success('换料申请已提交：新料出库草稿和原物料退回草稿已生成，请联系仓库确认。')
      applyExchangeVisible.value = false
    } catch (error) {
      const backendMessage = getApiErrorMessage(error, '提交失败')
      ElMessage.error(backendMessage)
    } finally {
      submittingExchange.value = false
    }
  })
}

// 获取生产任务列表
let taskListRequestSeq = 0
const fetchTaskList = async () => {
  const reqSeq = ++taskListRequestSeq
  try {
    loading.value = true

    // 查询参数，只获取已发料、进行中和已完成的任务
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      keyword: searchForm.value.keyword,  // 合并搜索关键词
      manager: searchForm.value.manager,
      // 只显示已发料及之后状态的任务（这些任务才有生产过程）
      // 使用数据库实际的状态值（下划线命名）
      statusList: 'material_issued,material_partial_issued,in_progress,inspection,warehousing,completed'
    }

    // 添加时间范围参数
    if (searchForm.value.dateRange && searchForm.value.dateRange.length === 2) {
      params.startDate = searchForm.value.dateRange[0]
      params.endDate = searchForm.value.dateRange[1]
    }

    const response = await productionApi.getProductionTasks(params)
    if (reqSeq !== taskListRequestSeq) return

    // 使用统一解析器处理数据
    const tasks = parseListData(response, { enableLog: false })

    // 确保每个任务都有processes数组
    taskList.value = tasks.map(task => ({
      ...task,
      processes: task.processes || []
    }))

    total.value = response.data?.total || tasks.length

    // 统计字段遵循 API 的 camelCase，任务状态值仍使用下划线枚举
    taskStats.value = response.data.statistics || {
      total: 0,
      pending: 0,
      preparing: 0,
      materialIssued: 0,
      inProgress: 0,
      completed: 0,
      cancelled: 0
    }
  } catch (error) {
    if (reqSeq !== taskListRequestSeq) return
    console.error('获取生产任务列表失败:', error)
    ElMessage.error('获取生产任务列表失败')
  } finally {
    if (reqSeq === taskListRequestSeq) loading.value = false
  }
}

// 任务状态颜色复用
const getTaskStatusType = getStatusType

// 任务状态自定义样式类 - 用于生产中/待检验的特殊颜色
const getTaskStatusClass = (status) => {
  // 生产中状态 - 深蓝色
  if (status === 'in_progress') {
    return 'status-in-progress'
  }
  // 待检验状态 - 紫色
  if (status === 'inspection') {
    return 'status-inspection'
  }
  return ''
}

// 任务状态文本（统一消费领域状态字典）
const getTaskStatusText = (status) => getProductionStatusText(status)

// 计算倒计时
const getCountdown = (expectedEndDate, status) => {
  // 如果任务已完成或已取消，不显示倒计时
  if (status === 'completed' || status === 'done' || status === 'cancelled' || status === 'cancel') {
    return '-'
  }

  if (!expectedEndDate) {
    return '-'
  }

  const now = new Date()
  const endDate = new Date(expectedEndDate)

  // 计算时间差（毫秒）
  const diff = endDate - now

  // 如果已经过期
  if (diff < 0) {
    const absDiff = Math.abs(diff)
    const days = Math.floor(absDiff / (1000 * 60 * 60 * 24))
    const hours = Math.floor((absDiff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))

    if (days > 0) {
      return `逾期${days}天`
    } else if (hours > 0) {
      return `逾期${hours}小时`
    } else {
      return '逾期'
    }
  }

  // 计算剩余天数和小时
  const days = Math.floor(diff / (1000 * 60 * 60 * 24))
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))

  if (days > 0) {
    return `剩余${days}天`
  } else if (hours > 0) {
    return `剩余${hours}小时`
  } else {
    return '即将到期'
  }
}

// 倒计时语义 class（替代行内颜色）
const getCountdownClass = (expectedEndDate, status) => {
  if (status === 'completed' || status === 'done' || status === 'cancelled' || status === 'cancel') {
    return 'text-muted'
  }
  if (!expectedEndDate) return 'text-muted'

  const now = new Date()
  const endDate = new Date(expectedEndDate)
  const diff = endDate - now
  if (diff < 0) return 'text-danger'

  const days = Math.floor(diff / (1000 * 60 * 60 * 24))
  if (days < 1) return 'text-warning'
  if (days < 3) return 'text-warning'
  return 'text-success'
}

// 获取负责人列表
const fetchManagers = async () => {
  try {
    const response = await productionApi.getTaskManagers()
    // 拦截器已解包，response.data 就是业务数据
    managers.value = response.data || []
  } catch (error) {
    console.error('获取负责人列表失败:', error)
    managers.value = []
  }
}

// 处理负责人选择变化
const handleManagerChange = () => {
  currentPage.value = 1
  fetchTaskList()
}

// 事件处理
const handleSearch = () => {
  currentPage.value = 1
  fetchTaskList()
}

const handleRefresh = () => {
  searchForm.value.keyword = ''
  searchForm.value.manager = ''
  searchForm.value.dateRange = []
  currentPage.value = 1
  fetchTaskList()
}

const handleSizeChange = (val) => {
  currentPage.value = 1
  pageSize.value = val
  fetchTaskList()
}

const handleCurrentChange = (val) => {
  currentPage.value = val
  fetchTaskList()
}

const showActualStartTimeInput = ref(false)
const modalSubmitting = ref(false)

const showUpdateModal = (record, task) => {
  showActualStartTimeInput.value = !record.actualStartTime
  formData.value = {
    id: record.id,
    processName: record.processName,
    status: record.status,
    progress: record.progress,
    taskStatus: task?.status || '',
    actualStartTime: record.actualStartTime ? dayjs(record.actualStartTime).format('YYYY-MM-DD HH:mm:ss') : null,
    actualEndTime: record.actualEndTime ? dayjs(record.actualEndTime).format('YYYY-MM-DD HH:mm:ss') : null,
    remarks: ''
  }
  modalVisible.value = true
}

// 查看任务的作业指导书
const instructionDocsVisible = ref(false)
const instructionDocsLoading = ref(false)
const instructionSession = useDialogLoadSession(instructionDocsVisible, instructionDocsLoading)
const currentInstructionDocs = ref([])
const currentProcessName = ref('')
const currentSopContent = ref('')

// 查看任务的所有工序指导书
const allProcessInstructionDocs = ref([])
const allInstructionDocsVisible = ref(false)
const allInstructionDocsLoading = ref(false)
const allInstructionSession = useDialogLoadSession(allInstructionDocsVisible, allInstructionDocsLoading)

/**
 * 公共函数：获取产品工序模板的工序列表
 * @param {Object} taskOrProcess - 包含 product_id 或 productId 的对象
 * @returns {Array|null} 工序列表，失败返回 null
 */
const fetchProcessTemplateProcesses = async (task) => {
  const response = await productionApi.getProductionProcesses({ taskId: task.id, pageSize: 100 })
  return parseListData(response, { enableLog: false })
}

const extractInstructionDocs = (process) => {
  const instructions = processSnapshotInstructions(process)
  return [...instructions.instructionDocs, ...instructions.sopImages.map((url, index) => ({ url, name: 'SOP图片 ' + (index + 1) }))]
}

const viewInstructionDocs = async (process) => {
  const session = instructionSession.begin()
  if (!session) return
  try {
    const { data } = await productionApi.getProductionProcess(process.id)
    if (!session.isCurrent()) return
    currentProcessName.value = process.processName || ''
    currentInstructionDocs.value = extractInstructionDocs(data)
    currentSopContent.value = processSnapshotInstructions(data).sopContent
  } catch (error) {
    if (session.isCurrent()) {
      instructionDocsVisible.value = false
      ElMessage.error(getApiErrorMessage(error, '读取任务作业要求失败'))
    }
  } finally {
    session.finish()
  }
}

// 查看任务所有工序的作业指导书
const viewTaskInstructionDocs = async (task) => {
  const session = allInstructionSession.begin()
  if (!session) return
  try {
    const processes = await fetchProcessTemplateProcesses(task)
    if (!session.isCurrent()) return

    // 收集所有工序的作业指导书
    const allDocs = []
    processes.forEach(process => {
      const docs = extractInstructionDocs(process)
      docs.forEach(doc => {
        allDocs.push({ processName: process.processName, ...doc })
      })
    })

    if (allDocs.length > 0) {
      allProcessInstructionDocs.value = allDocs
    } else {
      allInstructionDocsVisible.value = false
      ElMessage.info('该任务的工序暂无作业指导书')
    }
  } catch (error) {
    if (!session.isCurrent()) return
    allInstructionDocsVisible.value = false
    console.error('获取作业指导书失败:', error)
    ElMessage.info('该产品暂无作业指导书')
  } finally {
    session.finish()
  }
}

// 快捷开始工序
const handleQuickStart = async (row, task) => {
  if (!canStartProcess(task)) {
    ElMessage.warning('任务必须先完成发料，才能开始工序')
    return
  }

  try {
    loading.value = true
    const now = dayjs().format('YYYY-MM-DD HH:mm:ss')
    await productionApi.updateProductionProcess(row.id, {
      status: 'in_progress',
      actualStartTime: now,
      progress: 0
    })
    ElMessage.success('工序已开始')
    await fetchTaskList()
  } catch (error) {
    console.error('开始工序失败:', error)
    ElMessage.error(`操作失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    loading.value = false
  }
}

// 工序报工弹窗状态与逻辑
const processReportVisible = ref(false)
const processReportLoading = ref(false)
const processReportSubmitting = ref(false)
let processReportSeq = 0
const processReportForm = ref({
  taskId: null,
  taskCode: '',
  productName: '',
  processId: null,
  processName: '',
  unitStandardHours: 0,
  planQuantity: 0,
  reportedQuantity: 0,
  remainingQuantity: 0,
  completedQuantity: 0,
  qualifiedQuantity: 0,
  workHours: 0,
  reportDate: dayjs().format('YYYY-MM-DD'),
  remarks: ''
})

const calcSuggestedWorkHours = (qty, unitHours) => {
  const q = Number(qty) || 0
  const h = Number(unitHours) || 0
  if (q <= 0 || h <= 0) return 0
  return Number((q * h).toFixed(2))
}

const handleProcessReportQtyChange = (val) => {
  const qty = Number(val) || 0
  processReportForm.value.qualifiedQuantity = qty
  if (processReportForm.value.unitStandardHours > 0) {
    processReportForm.value.workHours = calcSuggestedWorkHours(qty, processReportForm.value.unitStandardHours)
  }
}

const openProcessReportDialog = async (row, task) => {
  if (!row || !task) return
  if (!authStore.hasPermission('production:reports:create')) {
    ElMessage.warning('无权提交工序报工')
    return
  }
  const reqSeq = ++processReportSeq
  const unitHours = Number(row.standardHours ?? row.standard_hours ?? 0) || 0
  const fallbackQty = Number(row.quantity ?? task.quantity ?? 0) || 0
  processReportForm.value = {
    taskId: task.id,
    taskCode: task.code || '',
    productName: task.productName || '',
    processId: row.id,
    processName: row.processName || row.process_name || '',
    unitStandardHours: unitHours,
    planQuantity: fallbackQty,
    reportedQuantity: 0,
    remainingQuantity: fallbackQty,
    completedQuantity: fallbackQty,
    qualifiedQuantity: fallbackQty,
    workHours: calcSuggestedWorkHours(fallbackQty, unitHours),
    reportDate: dayjs().format('YYYY-MM-DD'),
    remarks: ''
  }
  processReportVisible.value = true
  processReportLoading.value = true
  try {
    const res = await productionApi.getTaskReportStats(task.id, { processId: row.id })
    if (reqSeq !== processReportSeq || !processReportVisible.value) return
    const stats = res?.data || res || {}
    const planQuantity = Number(stats.planQuantity ?? stats.plan_quantity ?? fallbackQty) || 0
    const reportedQuantity = Number(stats.reportedQuantity ?? stats.reported_quantity ?? 0) || 0
    const remainingQuantity = Math.max(0, Number(stats.remainingQuantity ?? stats.remaining_quantity ?? (planQuantity - reportedQuantity)) || 0)
    processReportForm.value.planQuantity = planQuantity
    processReportForm.value.reportedQuantity = reportedQuantity
    processReportForm.value.remainingQuantity = remainingQuantity
    processReportForm.value.completedQuantity = remainingQuantity
    processReportForm.value.qualifiedQuantity = remainingQuantity
    processReportForm.value.workHours = calcSuggestedWorkHours(remainingQuantity, unitHours)
  } catch (error) {
    if (reqSeq !== processReportSeq) return
    ElMessage.error(`获取工序报工额度失败：${getApiErrorMessage(error, '请稍后重试')}`)
    processReportVisible.value = false
  } finally {
    if (reqSeq === processReportSeq) processReportLoading.value = false
  }
}

const submitProcessReport = async () => {
  if (processReportLoading.value || processReportSubmitting.value) return
  const form = processReportForm.value
  const completedQuantity = Number(form.completedQuantity)
  const qualifiedQuantity = Number(form.qualifiedQuantity)
  const workHours = Number(form.workHours)
  if (!Number.isFinite(completedQuantity) || completedQuantity <= 0) {
    ElMessage.warning('本次完成数量必须大于0')
    return
  }
  if (completedQuantity > form.remainingQuantity + 0.000001) {
    ElMessage.warning('本次完成数量不能超过剩余可报工数量')
    return
  }
  if (!Number.isFinite(qualifiedQuantity) || qualifiedQuantity < 0 || qualifiedQuantity > completedQuantity) {
    ElMessage.warning('合格数量必须在 0 到本次完成数量之间')
    return
  }
  if (!Number.isFinite(workHours) || workHours < 0) {
    ElMessage.warning('实际工时不能为负数')
    return
  }
  if (!form.reportDate) {
    ElMessage.warning('请选择报工日期')
    return
  }
  const operatorName = authStore.user?.realName || authStore.user?.name || authStore.realName || ''
  if (!operatorName) {
    ElMessage.error('无法识别当前登录用户，请重新登录后再报工')
    return
  }

  processReportSubmitting.value = true
  try {
    const res = await productionApi.createProductionReport({
      task_id: form.taskId,
      expected_reported_quantity: form.reportedQuantity,
      process_id: form.processId,
      process_name: form.processName,
      operator_name: operatorName,
      report_time: form.reportDate,
      report_quantity: completedQuantity,
      completed_quantity: completedQuantity,
      qualified_quantity: qualifiedQuantity,
      defective_quantity: Number((completedQuantity - qualifiedQuantity).toFixed(4)),
      unqualified_quantity: Number((completedQuantity - qualifiedQuantity).toFixed(4)),
      work_hours: workHours,
      remarks: form.remarks || ''
    })
    const payload = res?.data || res || {}
    const nextStatus = payload.taskStatus || payload.task_status
    if (nextStatus === 'inspection') {
      ElMessage.success('报工成功！工序已完成，任务已流转至待检验状态')
    } else if (completedQuantity >= form.remainingQuantity) {
      ElMessage.success('报工成功！该工序已完成')
    } else {
      ElMessage.success('工序报工提交成功')
    }
    showBusinessWarnings(res)
    processReportVisible.value = false
    await fetchTaskList()
  } catch (error) {
    console.error('工序报工失败:', error)
    ElMessage.error(`报工失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    processReportSubmitting.value = false
  }
}

// 快捷完成工序
const handleQuickComplete = async (row, task) => {
  if (!canCompleteProcess(task)) {
    ElMessage.warning('任务必须处于生产中，才能完成工序')
    return
  }

  try {
    loading.value = true
    const now = dayjs().format('YYYY-MM-DD HH:mm:ss')
    const res = await productionApi.updateProductionProcess(row.id, {
      status: 'completed',
      progress: 100,
      actualEndTime: now
    })
    ElMessage.success('工序已完成')
    showBusinessWarnings(res)
    await fetchTaskList()
  } catch (error) {
    console.error('完成工序失败:', error)
    await handleProcessUpdateError(error, '完成工序失败', { processRow: row, task })
  } finally {
    loading.value = false
  }
}

/** 工序更新失败：优先展示后端业务提示，支持跳转检验单或直接打开工序报工 */
const handleProcessUpdateError = async (error, fallback = '操作失败', context = {}) => {
  const data = error?.response?.data || {}
  const message = getApiErrorMessage(error, fallback)
  const action = data.action
  const code = data.errorCode || data.code

  if (
    code === 'PROCESS_REPORT_REQUIRED' &&
    context.processRow &&
    context.task &&
    authStore.hasPermission('production:reports:create')
  ) {
    ElMessage.warning('该工序尚未报工，请先提交工序报工（报满后将自动完成工序）')
    await openProcessReportDialog(context.processRow, context.task)
    return
  }

  if (code === 'OPEN_INSPECTIONS' || action?.route) {
    try {
      await ElMessageBox.confirm(message, '无法完成工序', {
        type: 'warning',
        confirmButtonText: action?.buttonText || '去处理检验单',
        cancelButtonText: '关闭',
        distinguishCancelAndClose: true,
      })
      if (action?.route) {
        router.push(action.route)
      }
    } catch {
      // 用户关闭
    }
    return
  }

  ElMessage.error(message)
}

// 文件预览相关状态
const previewVisible = ref(false)
const previewFileUrl = ref('')
const previewFileName = ref('')
const previewFileType = ref('')
const originalFileUrl = ref('')

// 打开文件预览
const openInstructionDoc = (doc) => {
  if (doc && doc.url) {
    const fileUrl = buildResourceUrl(doc.url)
    if (!fileUrl) {
      ElMessage.warning('作业指导书地址不可用')
      return
    }

    originalFileUrl.value = fileUrl

    const fileName = doc.name || doc.url
    const ext = fileName.substring(fileName.lastIndexOf('.')).toLowerCase()

    previewFileName.value = doc.name || '作业指导书'
    previewFileType.value = ext
    previewFileUrl.value = fileUrl
    previewVisible.value = true
  }
}

// 下载文件
const downloadFile = async () => {
  try {
    const fileUrl = originalFileUrl.value || previewFileUrl.value
    if (!fileUrl) return

    const response = await commonApi.downloadResource(fileUrl)

    const blob = new Blob([response.data])
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = previewFileName.value
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.URL.revokeObjectURL(url)

    ElMessage.success('文件下载成功')
  } catch (error) {
    console.error('文件下载失败:', error)
    ElMessage.error(`文件下载失败：${getApiErrorMessage(error, '请稍后重试')}`)
  }
}

// 文档渲染回调
const handleDocRendered = () => {
  // 文档渲染成功
}

const handleDocError = () => {
  ElMessage.error('文档加载失败，请尝试下载到本地查看')
}

// 检查任务是否有作业指导书(简化判断,有产品ID就认为可能有)
const hasInstructionDocs = (task) => {
  return !!(task.productId)
}

const processStartableTaskStatuses = new Set(['material_issued', 'material_partial_issued', 'in_progress'])
const canStartProcess = (task) => processStartableTaskStatuses.has(task?.status)
const canCompleteProcess = (task) => task?.status === 'in_progress'

const handleModalOk = async () => {
  if (modalSubmitting.value) return
  modalSubmitting.value = true
  try {
    await formRef.value.validate()

    // 检查状态和进度是否匹配
    if (formData.value.status === 'completed' && formData.value.progress !== 100) {
      ElMessage.warning('已完成状态下进度必须为100%')
      return
    }

    if (formData.value.status === 'pending' && formData.value.progress > 0) {
      ElMessage.warning('未开始状态下进度必须为0%')
      return
    }

    if (formData.value.status === 'in_progress' && !processStartableTaskStatuses.has(formData.value.taskStatus)) {
      ElMessage.warning('任务必须先完成发料，才能开始工序')
      return
    }

    if (formData.value.status === 'completed' && formData.value.taskStatus !== 'in_progress') {
      ElMessage.warning('任务必须处于生产中，才能完成工序')
      return
    }

    // 如果状态是已完成，但是没有设置实际结束时间，则使用当前时间
    if (formData.value.status === 'completed' && !formData.value.actualEndTime) {
      formData.value.actualEndTime = new Date()
    }

    const data = {
      status: formData.value.status,
      progress: formData.value.progress,
      actualStartTime: formData.value.actualStartTime ? dayjs(formData.value.actualStartTime).format('YYYY-MM-DD HH:mm:ss') : null,
      actualEndTime: formData.value.actualEndTime ? dayjs(formData.value.actualEndTime).format('YYYY-MM-DD HH:mm:ss') : null,
      remarks: formData.value.remarks
    }

    const res = await productionApi.updateProductionProcess(formData.value.id, data)
    ElMessage.success('进度更新成功')
    modalVisible.value = false
    showBusinessWarnings(res)
    fetchTaskList()
  } catch (error) {
    console.error('更新进度失败:', error)
    await handleProcessUpdateError(error, '更新进度失败')
  } finally {
    modalSubmitting.value = false
  }
}

// 监听进度变化自动更改状态（统一使用下划线命名）
watch(() => formData.value.progress, (newValue) => {
  if (newValue === 0) {
    formData.value.status = 'pending'
  } else if (newValue === 100) {
    formData.value.status = 'completed'
  } else {
    formData.value.status = 'in_progress'
  }
})

// 添加进度状态函数
const getProgressStatus = (progress) => {
  if (progress === 100) return 'success'
  if (progress > 50) return 'warning'
  return ''
}

// 开始任务
const handleStartTask = async (row) => {
  try {
    loading.value = true
    await productionApi.updateProductionTaskStatus(row.id, { status: 'in_progress' })
    ElMessage.success('任务已开始')
    fetchTaskList()
  } catch (error) {
    console.error('开始任务失败:', error)
    ElMessage.error(`开始任务失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    loading.value = false
  }
}

// 完工任务 - 打开完工对话框
const handleCompleteTask = (row) => {
  // 校验：必须完成所有工序才能完工
  if (row.processes && row.processes.length > 0) {
    // 检查是否有未完成的工序 (状态不是 completed 且不是 cancelled)
    const uncompletedProcesses = row.processes.filter(p => p.status !== 'completed' && p.status !== 'cancelled')

    if (uncompletedProcesses.length > 0) {
      ElMessage.warning(`存在 ${uncompletedProcesses.length} 个未完成的工序，请先完成所有工序后再进行任务完工。`)
      return
    }
  }

  // 初始化完工表单数据
  completionForm.value = {
    taskId: row.id,
    taskCode: row.code,
    productName: row.productName,
    totalQuantity: Number(row.quantity) || 0,
    completedQuantity: Number(row.completedQuantity) || 0,
    quantity: (Number(row.quantity) || 0) - (Number(row.completedQuantity) || 0), // 默认填入剩余数量
    remark: ''
  }
  completionDialogVisible.value = true
}

// 提交完工
const submitCompletion = async () => {
  const isAlreadyFullReported =
    remainingQuantity.value <= 0 &&
    completionForm.value.totalQuantity > 0 &&
    completionForm.value.completedQuantity >= completionForm.value.totalQuantity

  if (!isAlreadyFullReported && completionForm.value.quantity <= 0) {
    ElMessage.warning('请输入有效的完工数量')
    return
  }

  if (!isAlreadyFullReported && completionForm.value.quantity > remainingQuantity.value) {
    ElMessage.warning('完工数量不能超过剩余数量')
    return
  }

  submittingCompletion.value = true

  try {
    // 调用后端完工API，传入本次完工数量（工序已满额报工时传 confirmFullReported）
    const res = await productionApi.completeTask(completionForm.value.taskId, {
      quantity: isAlreadyFullReported ? 0 : completionForm.value.quantity,
      confirmFullReported: isAlreadyFullReported,
      remark: completionForm.value.remark
    })

    const newCompleted = isAlreadyFullReported
      ? completionForm.value.completedQuantity
      : completionForm.value.completedQuantity + completionForm.value.quantity
    const isFullComplete = newCompleted >= completionForm.value.totalQuantity

    if (isFullComplete) {
      ElMessage.success('全部完工！任务已进入待检验状态')
    } else {
      ElMessage.success(`本次完工 ${completionForm.value.quantity} 件，累计完工 ${newCompleted} 件`)
    }

    showBusinessWarnings(res)

    completionDialogVisible.value = false
    fetchTaskList()
  } catch (error) {
    console.error('完工失败:', error)
    ElMessage.error(`完工失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    submittingCompletion.value = false
  }
}

const canRequestMaterial = (row) =>
  ['material_issued', 'material_partial_issued', 'in_progress'].includes(row.status)

// 判断是否可以退料
const canReturnMaterial = (row) => {
  // 待检验、入库中、已完成状态的任务均可退料
  return ['inspection', 'warehousing', 'completed'].includes(row.status)
}

// ====== 退料相关状态 ======
const returnMaterialVisible = ref(false)
const { loading: returnMaterialLoading, begin: beginReturnMaterial } = useDialogLoadSession(returnMaterialVisible)
const submittingReturn = ref(false)
const returnMaterialFormRef = ref()
const returnBomTableRef = ref()
const returnBomList = ref([])
const returnItems = ref([])
const returnMaterialForm = ref({
  taskId: null,
  taskCode: '',
  productName: '',
  remark: ''
})
const returnMaterialRules = {}

// 处理退料 - 弹出退料对话框
const handleReturnMaterial = async (row) => {
  if (submittingReturn.value) return
  const session = beginReturnMaterial()
  if (!session) return
  const nextForm = {
    taskId: row.id,
    taskCode: row.code,
    productName: row.productName,
    remark: ''
  }
  try {
    const bomRes = await productionApi.getTaskBom(row.id)
    if (!session.isCurrent()) return
    const list = parseListData(bomRes, { enableLog: false })
    returnMaterialForm.value = nextForm
    returnItems.value = []
    returnBomList.value = list.map(item => ({ ...item, returnQty: 0 }))
  } catch (err) {
    if (session.isCurrent()) {
      returnMaterialVisible.value = false
      ElMessage.error(getApiErrorMessage(err, '加载退料资料失败，请重试'))
    }
  } finally { session.finish() }
}

// BOM表格勾选变化
const handleReturnSelectionChange = (selection) => {
  returnItems.value = selection
}


// 提交退料（多物料）
const submitReturnMaterial = async () => {
  if (returnMaterialLoading.value || submittingReturn.value || !returnMaterialVisible.value) return
  // 过滤出退料数量 > 0 的勾选项
  const validItems = returnItems.value.filter(item => item.returnQty > 0)

  if (validItems.length === 0) {
    ElMessage.warning('请勾选要退的物料并填写退料数量')
    return
  }

  try {
    submittingReturn.value = true
    const currentUser = authStore.user?.realName || authStore.user?.name || authStore.realName || ''
    if (!currentUser) {
      ElMessage.error('无法识别当前登录用户，请重新登录后再操作')
      return
    }

    const materialLocations = {}
    let firstLocationId = null
    const materialIds = [...new Set(validItems.map(item => item.materialId).filter(Boolean))]
    try {
      const materials = []
      for (const chunk of chunkArray(materialIds, BATCH_MATERIAL_QUERY_LIMIT)) {
        const materialsRes = await baseDataApi.getMaterialsByIds(chunk)
        materials.push(...parseListData(materialsRes, { enableLog: false }))
      }
      const locationMap = new Map(materials.map(mat => [Number(mat.id), mat.locationId || null]))
      for (const item of validItems) {
        const locationId = locationMap.get(Number(item.materialId)) || null
        materialLocations[item.materialId] = locationId
        if (!firstLocationId && locationId) firstLocationId = locationId
      }
    } catch {
      for (const item of validItems) {
        materialLocations[item.materialId] = null
      }
    }

    const payload = {
      inbound_date: dayjs().format('YYYY-MM-DD'),
      location_id: firstLocationId,
      status: 'draft',
      operator: currentUser,
      inbound_type: 'production_return',
      reference_type: 'production_task',
      reference_id: returnMaterialForm.value.taskId,
      reference_no: returnMaterialForm.value.taskCode,
      remark: `【生产退料】${returnMaterialForm.value.remark || '剩余物料退回仓库'}`,
      items: validItems.map(item => ({
        material_id: item.materialId,
        quantity: item.returnQty,
        unit_id: item.unitId,
        location_id: materialLocations[item.materialId] || firstLocationId,
        remark: returnMaterialForm.value.remark || '生产退料'
      }))
    }

    await inventoryApi.createInbound(payload)
    ElMessage.success(`退料入库单已创建（${validItems.length} 种物料），请通知仓库确认入库。`)
    returnMaterialVisible.value = false
  } catch (error) {
    console.error('退料失败:', error)
    const msg = getApiErrorMessage(error, '退料失败')
    ElMessage.error(msg)
  } finally {
    submittingReturn.value = false
  }
}

// 生命周期钩子
let mountedReady = false
onMounted(() => {
  mountedReady = true
  // 加载数据
  fetchTaskList()

  // 获取负责人列表
  fetchManagers()
})
onActivated(() => {
  if (!mountedReady) return
  fetchTaskList()
})

</script>

<style scoped>
.process-sop-text { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }

.preview-fill {
  height: 100%;
}
.iframe-full {
  width: 100%;
  height: 100%;
  border: none;
}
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

/* 工序详情 */
.process-detail {
  padding: 20px;
  background-color: var(--el-fill-color-lighter);
}

.process-detail h4 {
  margin: 0 0 15px 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

/* 操作列按钮间距 */
.el-table .el-button + .el-button {
  margin-left: 8px;
}

/* 倒计时样式 */
.countdown-text {
  font-weight: 600;
  font-size: 14px;
}

/* 对话框底部按钮 */
.dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}


:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 表格单元格不换行 */
:deep(.el-table__cell .cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 搜索表单不换行 */
.search-form {
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
}

.search-form .el-form-item {
  flex-shrink: 0;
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
