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
        <el-table-column label="关联单据" min-width="140">
          <template #default="scope">
            <template v-if="scope.row.planCode">
              {{ scope.row.planCode }}
            </template>
            <span v-else>无关联计划</span>
          </template>
        </el-table-column>
        <el-table-column label="生产数量" min-width="90">
          <template #default="scope">
            {{ formatQuantity(scope.row.quantity) }}
          </template>
        </el-table-column>
        <el-table-column label="开始日期" min-width="120">
          <template #default="scope">
            {{ formatDate(scope.row.startDate) }}
          </template>
        </el-table-column>
        <el-table-column label="预计结束日期" min-width="120">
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
        <el-table-column label="状态" min-width="110">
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
              v-permission="'production:process:update'"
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
              v-permission="'production:process:update'"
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
      :detail-loading="modalVisible || instructionDocsVisible || allInstructionDocsVisible || previewVisible || completionDialogVisible || applyPartsVisible || applyExchangeVisible || returnMaterialVisible"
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
          <el-table-column label="操作" min-width="320" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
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

        <el-row :gutter="20" v-if="!formData.actualStartTime">
          <el-col :span="24">
            <el-form-item label="实际开始时间" prop="actualStartTime">
              <el-date-picker
                v-model="formData.actualStartTime"
                type="datetime"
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
        <el-form-item label="本次完工数量" required>
          <el-input-number
            v-model="completionForm.quantity"
            :min="1"
            :max="remainingQuantity"
            :precision="0"

          />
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
            :remote-method="searchMaterials"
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
            :remote-method="searchMaterials"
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
            :remote-method="searchMaterials"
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
import { handleTableRowView } from '@/utils/tableRowView'
import dayjs from 'dayjs'
import { formatDate, formatDateTime } from '@/utils/helpers/dateUtils'
import { useProductionProcess } from './composables/useProductionProcess'

const {
  getStatusType,
  getStatusText,
  router,
  canStartTask,
  batchActions,
  VueOfficeDocx,
  VueOfficeExcel,
  loading,
  taskList,
  processTableRef,
  processDetailsVisible,
  currentProcessTask,
  openProcessDetails,
  currentPage,
  pageSize,
  total,
  searchForm,
  managers,
  taskStats,
  modalVisible,
  formRef,
  formData,
  rules,
  completionDialogVisible,
  submittingCompletion,
  completionForm,
  remainingQuantity,
  fetchTaskList,
  getTaskStatusType,
  handleManagerChange,
  handleSearch,
  handleRefresh,
  handleSizeChange,
  handleCurrentChange,
  showUpdateModal,
  instructionDocsVisible,
  instructionDocsLoading,
  currentInstructionDocs,
  currentProcessName,
  currentSopContent,
  allProcessInstructionDocs,
  allInstructionDocsVisible,
  allInstructionDocsLoading,
  viewInstructionDocs,
  viewTaskInstructionDocs,
  handleQuickStart,
  handleQuickComplete,
  previewVisible,
  previewFileUrl,
  previewFileName,
  previewFileType,
  openInstructionDoc,
  downloadFile,
  handleDocRendered,
  handleDocError,
  hasInstructionDocs,
  canStartProcess,
  canCompleteProcess,
  handleModalOk,
  handleStartTask,
  handleCompleteTask,
  submitCompletion,
  canRequestMaterial,
  canReturnMaterial,
  returnBomTableRef,
  returnMaterialRules,
  handleReturnSelectionChange,
  formatQuantity,
  getTaskStatusClass,
  getTaskStatusText,
  getCountdown,
  getCountdownClass,
  getProgressStatus,
  applyPartsVisible,
  submittingApply,
  applyPartsFormRef,
  applyPartsLoading,
  applyPartsForm,
  supplementReasonOptions,
  bomList,
  materialOptions,
  applyPartsRules,
  isDefectiveReason,
  returnLocationOptions,
  handleApplyParts,
  handleBomSelect,
  materialLoading,
  searchMaterials,
  handleMaterialChange,
  submitApplyParts,
  applyExchangeVisible,
  submittingExchange,
  applyExchangeLoading,
  applyExchangeFormRef,
  applyExchangeForm,
  applyExchangeRules,
  handleApplyExchange,
  handleExchangeFromMaterialChange,
  handleExchangeToMaterialChange,
  submitApplyExchange,
  returnMaterialVisible,
  returnMaterialLoading,
  submittingReturn,
  returnItems,
  returnBomList,
  returnMaterialFormRef,
  returnMaterialForm,
  handleReturnMaterial,
  submitReturnMaterial,
  warehouseList,
} = useProductionProcess()

defineExpose({
  warehouseList,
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
