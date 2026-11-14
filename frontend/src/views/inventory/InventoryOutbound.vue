<!--
/**
 * InventoryOutbound.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page inventory-outbound-container">
    <PageHeader title="出库管理" subtitle="管理出库单据与记录">
      <template #actions>
<el-button type="primary" :icon="Plus" v-permission="'inventory:outbound:create'" @click="handleAdd">新建出库单</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="handleSearch"
      @reset="handleResetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input v-model="searchKeyword" placeholder="物料名称" clearable @keyup.enter="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="出库单号">
          <el-input v-model="searchForm.outboundNo" placeholder="出库单号" clearable @keyup.enter="handleSearch" />
        </el-form-item>
        <el-form-item label="仓库">
          <el-select v-model="searchForm.locationId" placeholder="全部仓库" clearable filterable>
            <el-option v-for="location in locations" :key="location.id" :label="location.name" :value="location.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="生产组">
          <el-select v-model="productionGroupFilter" placeholder="生产组" clearable>
            <el-option v-for="group in productionGroupList" :key="group.id" :label="group.name" :value="group.id" />
          </el-select>
        </el-form-item>

        <el-form-item label="状态">
          <el-select v-model="statusFilter" placeholder="状态" clearable>
            <el-option v-for="item in statusOptions" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="时间范围">
          <el-date-picker v-model="dateRange" type="daterange" range-separator="至" start-placeholder="开始日期"
            end-placeholder="结束日期" format="YYYY-MM-DD" value-format="YYYY-MM-DD" clearable />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.total || 0 }}</div>
        <div class="stat-label">出库单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.draftCount || 0 }}</div>
        <div class="stat-label">草稿状态</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.confirmedCount || 0 }}</div>
        <div class="stat-label">已确认</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.partialCompletedCount || 0 }}</div>
        <div class="stat-label">部分完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.completedCount || 0 }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.reversedCount || 0 }}</div>
        <div class="stat-label">已冲销</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ outboundStats.cancelledCount || 0 }}</div>
        <div class="stat-label">已取消</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <InventoryBatchApproval
        :selected-rows="selectedOutbounds"
        source-type="outbound"
        source-no-key="outboundNo"
        :disabled="loading"
        @clear="clearSelection"
        @changed="handleApprovalChanged"
      />
      <BusinessTable title="出库管理" :loading="loading" :batch-actions="batchActions" :batch-loading="outboundDetailBusy" :batch-refresh="fetchOutboundList" ref="outboundTableRef" :data="outboundList" row-key="id" border class="table-row-click w-full" v-loading="loading"
        @selection-change="handleSelectionChange"
      @row-open="(row, column, event) => column?.type !== 'selection' && handleTableRowView(row, column, event, () => handleView(row))">
        <template #empty>
          <EmptyState description="暂无出库单数据" />
        </template>
        <el-table-column type="selection" width="55" fixed="left" :selectable="() => !loading"></el-table-column>
        <el-table-column prop="outboundNo" label="出库单号" min-width="145" show-overflow-tooltip></el-table-column>
        <el-table-column prop="materialCode" label="物料编码" min-width="110" show-overflow-tooltip>
          <template #default="scope">
            {{ scope.row.materialCode || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="materialName" label="物料名称" min-width="140" show-overflow-tooltip />
        <el-table-column prop="materialSpecs" label="型号规格" min-width="150" show-overflow-tooltip>
          <template #default="scope">
            {{ scope.row.materialSpecs || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="outboundDate" label="出库日期" min-width="110" show-overflow-tooltip>
          <template #default="scope">
            {{ formatDate(scope.row.outboundDate) }}
          </template>
        </el-table-column>

        <el-table-column prop="status" label="状态" column-key="status" :width="outboundColumnWidths.status"
          align="center" header-align="center" class-name="content-fit-column" header-class-name="content-fit-column">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">
              {{ getStatusText(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column v-if="authStore.canViewInventoryApproval" prop="financeStatus" label="审核状态" min-width="110" align="center">
          <template #default="scope">
            <el-tag v-if="scope.row.financeStatus" :type="getOutboundStatusDisplay(scope.row).type">
              {{ getOutboundStatusDisplay(scope.row).text }}
            </el-tag>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="类型" column-key="type" :width="outboundColumnWidths.type"
          align="center" header-align="center" class-name="content-fit-column" header-class-name="content-fit-column">
          <template #default="scope">
            <el-tag size="small" :type="getOutboundTypeTag(scope.row)">
              {{ getOutboundTypeText(scope.row) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="firstItemQuantity" label="首项数量" width="90" show-overflow-tooltip>
          <template #default="scope">
            {{ formatQuantityNumber(scope.row.firstItemQuantity) }}
          </template>
        </el-table-column>
        <el-table-column prop="locationName" label="仓库" min-width="100" show-overflow-tooltip />
        <el-table-column label="生产组" min-width="90" show-overflow-tooltip>
          <template #default="scope">
            {{ scope.row.productionGroupName || scope.row.productionGroupNames || '-' }}
          </template>
        </el-table-column>
        <el-table-column label="操作人" min-width="80" show-overflow-tooltip>
          <template #default="scope">
            {{ scope.row.operatorName || scope.row.operator }}
          </template>
        </el-table-column>
        <el-table-column prop="createdAtFormatted" label="创建时间" min-width="110" show-overflow-tooltip>
          <template #default="scope">
            {{ formatDate(scope.row.createdAt) }}
          </template>
        </el-table-column>
        <el-table-column label="倒计时" min-width="100" show-overflow-tooltip>
          <template #default="scope">
            <el-tag :type="getCountdownType(scope.row.outboundDate, scope.row.status)" size="small">
              {{ getCountdownText(scope.row.outboundDate, scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="remarks" label="备注" min-width="200" show-overflow-tooltip></el-table-column>
        <template #actions="scope">
            <TableRowActions>
            <!-- 详情/审核按钮 -->
            <el-button v-if="!scope.detail" size="small" type="primary"
              v-permission="'inventory:outbound:view'"
              @click="handleView(scope.row)">
              <el-icon><ViewIcon /></el-icon> {{ ['completed', 'partial_completed'].includes(scope.row.status) && scope.row.financeStatus === 'pending' ? '审核' : '详情' }}
            </el-button>
            <!-- 草稿和已确认状态显示编辑按钮 -->
            <el-button v-if="scope.row.status === 'draft' || scope.row.status === 'confirmed'" size="small"
              @click="handleEdit(scope.row)"
              v-permission="'inventory:outbound:update'">
              <el-icon><Edit /></el-icon> 编辑
            </el-button>
            <!-- 部分完成状态显示补发按钮 -->
            <el-button v-if="scope.row.status === 'partial_completed'" size="small" type="warning"
              v-permission="'inventory:outbound:update'"
              @click="handleSupplementIssue(scope.row)">
              <el-icon><RefreshRight /></el-icon> 补发
            </el-button>
            <el-popconfirm v-if="scope.row.status === 'draft'" title="确定要删除该出库单吗？此操作无法恢复。"
              @confirm="handleDelete(scope.row)" confirm-button-type="danger">
              <template #reference>
                <el-button v-permission="'inventory:outbound:delete'" size="small" type="danger">
                  <el-icon><Delete /></el-icon> 删除
                </el-button>
              </template>
            </el-popconfirm>
            <el-popconfirm v-if="scope.row.status === 'draft'" title="确定要确认该出库单吗？" @confirm="handleUpdateStatus(scope.row, 'confirmed')">
              <template #reference>
                <el-button v-permission="'inventory:outbound:update'" size="small" type="success" :loading="updatingOutboundId === scope.row.id" :disabled="updatingOutboundId !== null">
                  <el-icon><Check /></el-icon> 确认
                </el-button>
              </template>
            </el-popconfirm>
            <el-popconfirm v-if="scope.row.status === 'confirmed'" title="确定要完成该出库单吗？" @confirm="handleUpdateStatus(scope.row, 'completed')">
              <template #reference>
                <el-button v-permission="'inventory:outbound:update'" size="small" type="primary" :loading="updatingOutboundId === scope.row.id" :disabled="updatingOutboundId !== null">
                  <el-icon><Finished /></el-icon> 完成
                </el-button>
              </template>
            </el-popconfirm>
            <el-popconfirm v-if="['draft', 'confirmed'].includes(scope.row.status) && authStore.hasPermission('inventory:outbound:update')" title="确定要取消该出库单吗？" @confirm="handleUpdateStatus(scope.row, 'cancelled')">
              <template #reference>
                <el-button v-permission="'inventory:outbound:cancel'" size="small" type="warning" :loading="updatingOutboundId === scope.row.id" :disabled="updatingOutboundId !== null">
                  <el-icon><Close /></el-icon> 取消
                </el-button>
              </template>
            </el-popconfirm>

            <!-- 已完成/部分完成状态显示撤销按钮 -->
            <el-button v-if="scope.row.status === 'completed' || scope.row.status === 'partial_completed'" size="small" type="danger"
              v-permission="'inventory:outbound:cancel'"
              :disabled="cancellingOutboundId === scope.row.id"
              :loading="cancellingOutboundId === scope.row.id"
              :title="scope.row.financeStatus === 'approved' ? '已完成财务审核，提交撤销申请需经财务审批' : '未完成财务审核，直接撤销出库并冲回库存'"
              @click="handleCancelOutbound(scope.detail ? currentOutbound : scope.row)">
              <el-icon><RefreshLeft /></el-icon> 撤销
            </el-button>

            <!-- 非草稿状态显示打印按钮 -->
            <el-button v-if="!scope.detail && scope.row.status !== 'draft'" size="small" type="success" v-permission="'inventory:outbound:view'" @click="handlePrint(scope.row)">
              <el-icon><Printer /></el-icon> 打印
            </el-button>
            </TableRowActions>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false" :disabled="false" :background="true" layout="total, sizes, prev, pager, next, jumper"
          :total="Number(total)" @size-change="handleSizeChange" @current-change="handleCurrentChange" />
      </div>
    </el-card>

    <!-- 新增/编辑/补发出库单对话框 -->
    <AppDialog :loading="editLoading"
      v-model="dialogVisible"
      :title="dialogType === 'add' ? '新增出库单' : dialogType === 'supplement' ? '补发出库单' : '编辑出库单'"
      mode="form"
      width="1020px"
    >
      <div :aria-busy="editLoading" class="min-h-form">
      <el-form ref="outboundFormRef" :model="outboundForm" :rules="outboundRules" :disabled="submitting" label-width="120px">
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="生产任务" prop="productionTaskId">
              <el-select v-model="outboundForm.productionTaskId" placeholder="选择生产任务" class="w-full"
                :disabled="dialogType === 'supplement'"
                @change="handleProductionPlanChange" clearable filterable>
                <el-option v-for="item in productionPlanOptions" :key="item.id"
                  :label="`${item.code} - ${item.name} (${item.quantity}${item.unitName || ''})`" :value="item.id">
                  <span class="option-code">{{ item.code }}</span>
                  <span class="option-name">{{ item.name }}</span>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="出库单号">
              <el-input v-model="outboundForm.outboundNo" placeholder="系统自动生成" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="出库日期" prop="outboundDate">
              <el-date-picker v-model="outboundForm.outboundDate" type="date" value-format="YYYY-MM-DD" placeholder="选择日期" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="操作人" prop="operator">
              <el-input v-model="outboundForm.operator" placeholder="系统自动填充当前用户姓名" readonly />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="备注" prop="remarks">
          <el-input v-model="outboundForm.remarks" type="textarea" placeholder="请输入备注" :rows="2" />
        </el-form-item>

        <el-divider content-position="center">出库明细</el-divider>

        <el-table :data="expandedTableData" border class="w-full"
          :header-cell-style="{ background: 'var(--color-bg-hover)', color: 'var(--color-text-regular)' }" empty-text="请添加出库物料">
          <el-table-column label="序号" width="55">
            <template #default="scope">
              <span v-if="!scope.row.isSubstitute">{{ scope.row.originalIndex + 1 }}</span>
              <span v-else class="tree-indent">└</span>
            </template>
          </el-table-column>

          <el-table-column label="物料编码" min-width="120" show-overflow-tooltip>
            <template #default="scope">
              <!-- 真实出库明细 -->
              <span v-if="scope.row.isSubstitute" class="text-success">
                {{ scope.row.materialCode }}
              </span>
              <!-- 来自生产计划的物料(只读) -->
              <span v-else-if="scope.row.isFromPlan">
                {{ scope.row.materialCode }}
              </span>
              <!-- 手动添加的物料(可编辑) -->
              <el-autocomplete v-else-if="dialogType !== 'view'"
                :ref="(el) => setMaterialSelectRef(el, scope.row.originalIndex)" v-model="scope.row.materialCode"
                placeholder="输入编码/名称/规格" clearable
                :fetch-suggestions="(query, callback) => fetchMaterialSuggestions(query, callback, scope.row.originalIndex)"
                @select="(item) => handleMaterialSelectAutocomplete(item, scope.row.originalIndex)"
                @keydown.enter.prevent="handleMaterialEnter(scope.row.originalIndex)"
                @clear="handleMaterialClear(scope.row.originalIndex)" class="w-full" :trigger-on-focus="true"
                :debounce="300" :hide-loading="false" :popper-append-to-body="false" value-key="code">
                <template #default="{ item }">
                  <div class="option-row">
                    <span class="option-row__code">
                      {{ item.code }}
                    </span>
                    <span class="option-row__name">
                      {{ item.name }}
                    </span>
                    <span class="option-row__meta">
                      {{ item.specs }}
                    </span>
                    <span class="option-row__stock">
                      库存: {{ item.stockQuantity || 0 }}
                    </span>
                  </div>
                </template>
              </el-autocomplete>
              <!-- 查看模式 -->
              <span v-else>
                {{ scope.row.materialCode }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="物料名称" min-width="120" show-overflow-tooltip>
            <template #default="scope">
              <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
                {{ scope.row.materialName }}
                <el-tag v-if="scope.row.isSubstitute" type="success" size="small" class="ml-sm">替代</el-tag>
              </span>
            </template>
          </el-table-column>

          <el-table-column label="规格" min-width="160" show-overflow-tooltip>
            <template #default="scope">
              <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
                {{ scope.row.specification || '无规格' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="单位" min-width="70" show-overflow-tooltip>
            <template #default="scope">
              <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
                {{ formatUnit(scope.row) }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="出库库位" min-width="100" show-overflow-tooltip>
            <template #default="scope">
              <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
                {{ scope.row.locationName || '' }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="库存" min-width="80" show-overflow-tooltip>
            <template #default="scope">
              <span
                :class="scope.row.isSubstitute ? 'is-substitute-sm' : ((dialogType === 'supplement' && (scope.row.stockQuantity || 0) <= 0) ? 'text-stock-low' : '')">
                {{ scope.row.stockQuantity || 0 }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="出库数量" min-width="70">
            <template #default="scope">
              <div v-if="scope.row.isSubstitute" class="is-substitute-sm">
                {{ scope.row.quantity }}
              </div>
              <el-input v-else-if="dialogType !== 'view'"
                :ref="(el) => setQuantityInputRef(el, scope.row.originalIndex)"
                v-model="outboundForm.items[scope.row.originalIndex].quantity"
                type="text"
                size="small"
                @blur="validateOutboundQuantity(outboundForm.items[scope.row.originalIndex])"
                @keydown.enter="handleQuantityEnter(scope.row.originalIndex)"
                placeholder="数量" />
              <span v-else>{{ scope.row.quantity }}</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" min-width="80" fixed="right" v-if="dialogType !== 'view'" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="scope">
              <el-button v-if="!scope.row.isSubstitute" type="danger" size="small"
                @click="handleRemoveItem(scope.row.originalIndex)"
                v-permission="dialogType === 'add' ? 'inventory:outbound:create' : 'inventory:outbound:update'">
                删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <div class="add-material mt-10" v-if="dialogType !== 'view' && dialogType !== 'supplement'">
          <el-button type="primary" v-permission="dialogType === 'add' ? 'inventory:outbound:create' : 'inventory:outbound:update'" @click="handleAddItem">
            <el-icon>
              <Plus />
            </el-icon>添加物料
          </el-button>
        </div>
      </el-form>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button v-if="dialogType !== 'view'" type="primary" v-permission="dialogType === 'add' ? 'inventory:outbound:create' : 'inventory:outbound:update'" @click="() => handleSubmit()" :loading="submitting">
            保存
          </el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 查看出库单对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="出库单详情"
      mode="view"
      width="1020px"
      :detail-navigation="outboundViewNavigation"
      :detail-source="outboundTableRef"
      :detail-record="currentOutbound.id ? currentOutbound : null"
      :detail-loading="outboundDetailBusy"
    >
      <div :aria-busy="viewLoading" class="min-h-form">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="出库单号">{{ currentOutbound.outboundNo }}</el-descriptions-item>
        <el-descriptions-item label="出库类型">
          <el-tag size="small" :type="getOutboundTypeTag(currentOutbound)">
            {{ getOutboundTypeText(currentOutbound) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="出库日期">{{ formatDate(currentOutbound.outboundDate) }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(currentOutbound.status)">
            {{ getStatusText(currentOutbound.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="操作人">{{ currentOutbound.operatorName || currentOutbound.operator
          }}</el-descriptions-item>
        <el-descriptions-item label="生产计划" v-if="currentOutbound.productionTaskCode || currentOutbound.productionPlanCode">
          {{ currentOutbound.productionTaskCode || currentOutbound.productionPlanCode }} - {{ currentOutbound.productionTaskProductName || currentOutbound.productionPlanName || '' }}
        </el-descriptions-item>
        <el-descriptions-item label="备注" :span="(currentOutbound.productionTaskCode || currentOutbound.productionPlanCode) ? 1 : 2">
          {{ currentOutbound.remarks || '无' }}
        </el-descriptions-item>
      </el-descriptions>

      <el-divider>出库明细</el-divider>

      <el-table :data="viewExpandedTableData" border class="w-full detail-table">
        <el-table-column label="序号" width="55">
          <template #default="scope">
            <span v-if="!scope.row.isSubstitute">{{ scope.row.originalIndex + 1 }}</span>
            <span v-else class="tree-indent">└</span>
          </template>
        </el-table-column>
        <el-table-column label="物料编码" width="110" show-overflow-tooltip>
          <template #default="scope">
            <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
              {{ scope.row.materialCode }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="物料名称" min-width="120" show-overflow-tooltip>
          <template #default="scope">
            <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
              {{ scope.row.materialName }}
              <el-tag v-if="scope.row.isSubstitute" type="success" size="small" class="ml-sm">替代</el-tag>
            </span>
          </template>
        </el-table-column>
        <el-table-column label="规格" min-width="140" show-overflow-tooltip>
          <template #default="scope">
            <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
              {{ scope.row.specification || '无规格' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="单位" width="80" show-overflow-tooltip>
          <template #default="scope">
            <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
              {{ formatUnit(scope.row) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="数量" width="80" show-overflow-tooltip>
          <template #default="scope">
            <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
              {{ formatQuantityNumber(scope.row.quantity) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="出库库位" width="100" fixed="right">
          <template #default="scope">
            <span :class="scope.row.isSubstitute ? 'is-substitute' : ''">
              {{ scope.row.locationName || '' }}
            </span>
          </template>
        </el-table-column>
      </el-table>
      <InventoryApprovalPanel
        ref="inventoryApprovalPanelRef"
        v-if="Boolean(currentOutbound.id)"
        source-type="outbound"
        :active="viewDialogVisible && !viewLoading"
        :source-id="currentOutbound.id"
        :source-no="currentOutbound.outboundNo"
        @changed="handleApprovalChanged"
      />
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button v-if="canResubmitOutbound" type="warning" :loading="resubmittingOutbound" :disabled="outboundDetailBusy && !resubmittingOutbound" @click="handleResubmitOutbound('completed')">重新提交审核</el-button>
          <el-button @click="viewDialogVisible = false">关闭</el-button>
          <el-button v-if="currentOutbound.id" v-permission="'inventory:outbound:view'" type="primary" :loading="printLoading" :disabled="outboundDetailBusy" @click="handlePrintDetail">打印</el-button>
        </div>
      </template>
    </AppDialog>

    <!-- 选择物料对话框 -->
    <AppDialog
      v-model="materialDialogVisible"
      :loading="loadingMaterials"
      title="选择物料"
      mode="form"
      wide
    >
      <div class="material-search">
        <el-input v-model="materialSearchKeyword" placeholder="搜索物料编码/名称" @keyup.enter="searchMaterialsInDialog">
          <template #append>
            <el-button @click="searchMaterialsInDialog" aria-label="搜索物料">
              <el-icon>
                <SearchIcon />
              </el-icon>
            </el-button>
          </template>
        </el-input>
      </div>

      <el-table :data="materialList" border class="w-full" height="400px" @row-click="handleSelectMaterial"
        :aria-busy="loadingMaterials">
        <el-table-column prop="code" label="物料编码" width="120" />
        <el-table-column prop="name" label="物料名称" />
        <el-table-column prop="specification" label="规格" width="240" />
        <el-table-column prop="unitName" label="单位" width="80" />
        <el-table-column label="默认库位" width="120">
          <template #default="scope">
            <span>{{ scope.row.locationName || '' }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="stockQuantity" label="库存数量" width="100" />
      </el-table>
        </AppDialog>

    <!-- 打印预览对话框 -->
    <AppDialog
      v-model="printDialogVisible"
      title="打印预览"
      mode="view"
      content-width="wide"
    >
      <div class="print-preview">
        <div ref="printContent" class="print-content">
          <div class="print-header">
            <h2>出库单</h2>
            <div class="print-info">
              <div>单号: {{ printData.outboundNo }}</div>
              <div>日期: {{ formatDate(printData.outboundDate) }}</div>
            </div>
          </div>

          <div class="print-warehouse">
            <span>出库仓库: {{ printData.locationName || '' }}</span>
          </div>

          <table class="print-table">
            <thead>
              <tr>
                <th>序号</th>
                <th>物料编码</th>
                <th>物料名称</th>
                <th>规格</th>
                <th>单位</th>
                <th>数量</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(item, index) in printExpandedTableData" :key="index"
                :class="item.isSubstitute ? 'is-substitute' : ''">
                <td>
                  <span v-if="!item.isSubstitute">{{ item.originalIndex + 1 }}</span>
                  <span v-else class="tree-indent">└</span>
                </td>
                <td>{{ item.materialCode }}</td>
                <td>
                  {{ item.materialName }}
                  <span v-if="item.isSubstitute" class="is-substitute-sm">[替代]</span>
                </td>
                <td>{{ item.specification || '-' }}</td>
                <td>{{ item.unitName || item.unit || '' }}</td>
                <td>{{ formatQuantityNumber(item.quantity) }}</td>
              </tr>
            </tbody>
          </table>

          <div class="print-footer">
            <div>
              <span>备注: {{ printData.remarks || '无' }}</span>
            </div>
            <div class="print-signatures">
              <div>
                <span>操作人: {{ printData.operatorName || printData.operator || '' }}</span>
              </div>
              <div>
                <span>签收人: ________________</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="printDialogVisible = false">取消</el-button>
          <el-button v-permission="'inventory:outbound:view'" type="primary" :loading="printLoading" @click="printOutbound">确认打印</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 浮动批量操作栏 -->
    <Transition name="slide-up">
      <div v-if="selectedOutbounds.length > 0" class="floating-batch-bar">
        <div class="batch-info">
          <el-icon><SelectIcon /></el-icon>
          <span>已选中 <strong>{{ selectedOutbounds.length }}</strong> 个出库单</span>
        </div>
        <div class="batch-buttons">
          <el-button type="primary" v-permission="'inventory:outbound:view'" @click="handleBatchPrint">
            <el-icon>
              <Printer />
            </el-icon> 批量打印
          </el-button>
          <el-button @click="clearSelection">
            <el-icon>
              <Close />
            </el-icon> 清空选择
          </el-button>
        </div>
      </div>
    </Transition>
  </div>
</template>

<script>
import { Search as SearchIcon, Plus, Printer, Select as SelectIcon, Close, Edit, Delete, RefreshRight, Check, Finished, RefreshLeft, View as ViewIcon } from '@element-plus/icons-vue'
import TableRowActions from '@/components/common/TableRowActions.vue'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue'
import InventoryBatchApproval from '@/components/inventory/InventoryBatchApproval.vue'
import { useInventoryOutbound } from './composables/useInventoryOutbound'

export default {
  name: 'InventoryOutbound',
  components: {
    SearchIcon,
    Plus,
    Printer,
    SelectIcon,
    Close,
    Edit,
    Delete,
    RefreshRight,
    Check,
    Finished,
    RefreshLeft,
    ViewIcon,
    TableRowActions,
    InventoryApprovalPanel,
    InventoryBatchApproval
  },
  setup() {
    return useInventoryOutbound()
  },
}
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

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.material-search {
  margin-bottom: 15px;
}

.print-preview {
  padding: 20px;
}

.print-content {
  max-height: 400px;
  overflow-y: auto;
}

.print-header {
  margin-bottom: var(--spacing-lg);
  text-align: center;
}

.print-info {
  display: flex;
  justify-content: space-between;
}

.print-warehouse {
  margin-bottom: var(--spacing-lg);
  text-align: center;
}

.print-table {
  width: 100%;
  border-collapse: collapse;
}

.print-table th,
.print-table td {
  padding: 8px;
  text-align: left;
}

.print-footer {
  margin-top: var(--spacing-lg);
  text-align: right;
}

.print-signatures {
  display: flex;
  justify-content: space-between;
}

.form-tip {
  font-size: 12px;
  color: var(--color-text-secondary);
  margin-top: 4px;
  line-height: 1.2;
}

/* 详情表格文本溢出处理 */
.detail-table :deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 隐藏数字输入框的上下箭头 */
:deep(.el-input__inner[type="text"]) {
  -moz-appearance: textfield;
  appearance: textfield;
}

:deep(.el-input__inner[type="text"]::-webkit-outer-spin-button),
:deep(.el-input__inner[type="text"]::-webkit-inner-spin-button) {
  -webkit-appearance: none;
  appearance: none;
  margin: 0;
}

/* 操作列样式 - 与采购申请页面保持一致 */
.el-table .el-button+.el-button {
  margin-left: 8px;
}
</style>
