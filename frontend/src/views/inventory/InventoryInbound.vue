<!--
/**
 * InventoryInbound.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page inventory-inbound-container">
    <PageHeader title="入库管理" subtitle="管理入库单据与记录">
      <template #actions>
<el-button v-if="canCreate" type="primary" :icon="Plus" @click="handleCreate">新建入库单</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input v-model="searchForm.materialName" placeholder="物料名称" clearable @keyup.enter="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="全部状态" clearable>
            <el-option v-for="status in ['draft', 'confirmed', 'completed', 'reversed', 'cancelled']" :key="status" :label="getStatusText(status)" :value="status" />
          </el-select>
        </el-form-item>
        <el-form-item label="入库类型">
          <el-select v-model="searchForm.inboundType" placeholder="全部类型" clearable>
            <el-option v-for="item in inboundTypeFilterOptions" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="authStore.canViewInventoryApproval" label="财务审核">
          <el-select v-model="searchForm.financeStatus" placeholder="全部审核状态" clearable>
            <el-option v-for="item in financeStatusOptions" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="入库单号">
          <el-input v-model="searchForm.inboundNo" placeholder="入库单号" clearable />
        </el-form-item>
        <el-form-item label="仓库">
          <el-select v-model="searchForm.locationId" placeholder="仓库" clearable>
            <el-option
              v-for="item in locations"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="日期范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inboundStats.total || 0 }}</div>
        <div class="stat-label">入库单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inboundStats.draftCount || 0 }}</div>
        <div class="stat-label">草稿状态</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inboundStats.confirmedCount || 0 }}</div>
        <div class="stat-label">已确认</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inboundStats.completedCount || 0 }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inboundStats.reversedCount || 0 }}</div>
        <div class="stat-label">已冲销</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inboundStats.cancelledCount || 0 }}</div>
        <div class="stat-label">已取消</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <InventoryBatchApproval
        :selected-rows="selectedInbounds"
        source-type="inbound"
        source-no-key="inboundNo"
        :disabled="loading"
        @clear="clearInboundSelection"
        @changed="handleApprovalChanged"
      />
      <BusinessTable title="入库管理" :loading="loading" :batch-actions="batchActions" :batch-loading="inboundDetailBusy" :batch-refresh="loadInbounds"
        ref="inboundTableRef"
        :data="tableData"
        row-key="id"
        class="table-row-click w-full"
        v-loading="loading"
        border
        @selection-change="handleInboundSelectionChange"
      @row-open="(row, column, event) => column?.type !== 'selection' && handleTableRowView(row, column, event, () => handleView(row.id))">
        <template #empty>
          <EmptyState description="暂无入库单数据" />
        </template>
        <el-table-column type="selection" width="55" fixed="left" :selectable="() => !loading" />
        <el-table-column prop="inboundNo" label="入库单号" width="135" />
        <el-table-column prop="inboundType" label="入库类型" width="110" align="center" header-align="center" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="inbound-type-label">{{ getInboundTypeText(row.inboundType) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="materialCode" label="物料编码" width="120">
          <template #default="{ row }">
            <span v-if="row.materialCode">{{ row.materialCode }}</span>
            <span v-else-if="row.itemsCount > 1" class="text-muted">多个物料</span>
            <span v-else class="text-disabled">-</span>
          </template>
        </el-table-column>
        <el-table-column prop="materialName" label="物料名称" width="157" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.materialName">{{ row.materialName }}</span>
            <span v-else-if="row.itemsCount > 1" class="text-muted">多个物料</span>
            <span v-else class="text-disabled">-</span>
          </template>
        </el-table-column>
        <el-table-column prop="materialSpecs" label="型号规格" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.materialSpecs || row.specification">{{ row.materialSpecs || row.specification }}</span>
            <span v-else class="text-disabled">-</span>
          </template>
        </el-table-column>
        <el-table-column prop="firstItemQuantity" label="数量" width="80">
          <template #default="{ row }">
            <span v-if="row.firstItemQuantity">{{ row.firstItemQuantity }}</span>
            <span v-else-if="row.totalQuantity" class="text-primary" :title="`总数量：${row.totalQuantity}`">{{ row.totalQuantity }}</span>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column prop="inboundDate" label="入库日期" width="100" />
        <el-table-column prop="locationName" label="仓库" width="100" />
        <el-table-column prop="status" label="状态" column-key="status" width="96"
          align="center" header-align="center">
          <template #default="{ row }">
            <el-tag :type="getSingleStatusDisplay(row).type">
              {{ getSingleStatusDisplay(row).text }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="operatorName" label="操作人" width="80">
          <template #default="scope">
            {{ scope.row.operatorName || scope.row.operator || '未知' }}
          </template>
        </el-table-column>
        <el-table-column prop="remarks" label="备注" width="180" show-overflow-tooltip />
        <template #actions="{ row, detail }">
            <TableRowActions>
              <el-button
                v-if="!detail"
                size="small"
                type="primary"
                v-permission="'inventory:inbound:view'"
                @click="handleView(row.id)"
              >
                <el-icon><ViewIcon /></el-icon> {{ row.status === 'completed' && row.financeStatus === 'pending' ? '审核' : '详情' }}
              </el-button>
              <el-button v-if="canEditInbound(row)" size="small" type="primary" @click="handleEdit(detail ? currentInbound : row)">编辑</el-button>
              <el-popconfirm
                v-if="row.status === 'draft'"
                title="确定要删除该入库单吗？此操作无法恢复。"
                @confirm="handleDeleteInbound(detail ? currentInbound : row)"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button
                    size="small"
                    type="danger"
                    v-permission="'inventory:inbound:delete'"
                  >
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="row.status === 'draft' && canProgressInbound(row)"
                title="确定要确认该入库单吗？"
                @confirm="handleUpdateStatus(row.id, 'confirmed')"
              >
                <template #reference>
                  <el-button
                    size="small"
                    type="success"
                    v-permission="'inventory:inbound:update'"
                  >
                    <el-icon><Check /></el-icon> 确认
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="row.status === 'confirmed' && canProgressInbound(row)"
                title="确定要完成该入库单吗？"
                @confirm="handleUpdateStatus(row.id, 'completed')"
              >
                <template #reference>
                  <el-button
                    size="small"
                    type="primary"
                    v-permission="'inventory:inbound:update'"
                  >
                    <el-icon><Finished /></el-icon> 完成
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="['draft', 'confirmed'].includes(row.status)"
                title="确定要取消该入库单吗？"
                @confirm="handleUpdateStatus(row.id, 'cancelled')"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button
                    size="small"
                    type="danger"
                    v-permission="'inventory:inbound:update'"
                  >
                    <el-icon><Close /></el-icon> 取消
                  </el-button>
                </template>
              </el-popconfirm>
              <el-button
                v-if="row.status === 'completed' && row.financeStatus === 'approved'"
                size="small"
                type="danger"
                v-permission="'inventory:inbound:update'"
                :loading="inboundActionBusy"
                @click="handleReverseInbound(detail ? currentInbound : row)"
              >
                <el-icon><RefreshLeft /></el-icon> 撤销
              </el-button>
            </TableRowActions>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
          :current-page="pagination.currentPage"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :page-size="pagination.pageSize"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
        >
        </el-pagination>
      </div>
    </el-card>
    <!-- 新建/编辑入库单对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="getDialogTitle"
      mode="form"
      wide
    >
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-width="100px"
      >
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="入库类型" prop="inboundType">
              <el-select
                v-model="form.inboundType"
                :disabled="sourceLocked || (dialogType === 'edit' && form.inboundType === 'other')"
                placeholder="请选择入库类型"
                class="w-full"
                @change="handleInboundTypeChange"
              >
                <el-option
                  v-for="item in inboundTypeOptions"
                  :key="item.value"
                  :label="item.label"
                  :value="item.value"
                />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="入库日期" prop="inboundDate">
              <el-date-picker
                v-model="form.inboundDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="仓库" prop="locationId">
              <el-select
                v-model="form.locationId"
                placeholder="请选择仓库"
                class="w-full"
                @change="handleLocationChange"
              >
                <el-option
                  v-for="item in locations"
                  :key="item.id"
                  :label="item.name"
                  :value="item.id"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-alert
          v-if="inboundTypeNotice"
          :title="inboundTypeNotice"
          :type="form.inboundType === 'other' ? 'warning' : 'info'"
          :closable="false"
          show-icon
          class="mb-12"
        />
        <!-- 生产入库 / 生产退料时显示关联任务选择 -->
        <el-row :gutter="20" v-if="['production', 'production_return'].includes(form.inboundType)">
          <el-col :span="16">
            <el-form-item label="关联任务" prop="referenceNo">
              <el-input
                v-model="form.referenceNo"
                placeholder="点击选择生产任务"
                readonly
                @click="openTaskSelectDialog"
              >
                <template #append>
                  <el-button :disabled="sourceLocked" @click="openTaskSelectDialog">选择任务</el-button>
                </template>
              </el-input>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="任务产品" v-if="selectedTask">
              <span>{{ selectedTask.productName }}</span>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="操作人" prop="operator">
              <el-input v-model="form.operator" placeholder="系统自动填充当前用户姓名" readonly />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="备注">
              <el-input
                v-model="form.remarks"
                type="textarea"
                :rows="1"
                placeholder="请输入备注"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider>{{ form.inboundType === 'production_return' ? '退料明细' : '入库明细' }}</el-divider>
        <el-table
          :data="form.items"
          border
          class="w-full"
          :header-cell-style="{ background: 'var(--color-bg-hover)', color: 'var(--color-text-regular)' }"
          empty-text="请添加入库物料"
        >
          <el-table-column label="物料编码" width="160">
            <template #default="{ row, $index }">
              <el-autocomplete
                :ref="(el) => setMaterialSelectRef(el, $index)"
                v-model="row.materialCode"
                placeholder="输入编码/名称/规格"
                clearable
                :fetch-suggestions="(query, callback) => fetchMaterialSuggestions(query, callback, $index)"
                @select="(item) => handleMaterialSelect(item, $index)"
                @keydown.enter.prevent="handleMaterialEnter($index)"
                @clear="handleMaterialClear($index)"
                class="w-full"
                :trigger-on-focus="true"
                :debounce="300"
                :hide-loading="false"
                :popper-append-to-body="false"
                value-key="code"
              >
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
            </template>
          </el-table-column>
          <el-table-column label="物料名称" prop="materialName" width="140" show-overflow-tooltip />
          <el-table-column label="规格" prop="specification" width="140" show-overflow-tooltip />
          <el-table-column label="数量" width="120">
            <template #default="{ row, $index }">
              <el-input
                :ref="(el) => setQuantityInputRef(el, $index)"
                v-model="row.quantity"
                @blur="normalizeInboundRowQuantity(row)"
                @keydown.enter="handleQuantityEnter($index)"
                placeholder="数量"
                size="small"
              />
            </template>
          </el-table-column>
          <el-table-column label="单位" prop="unitName" width="70" />
          <el-table-column label="批次号" width="150">
            <template #default="{ row }">
              <el-input
                v-model="row.batchNo"
                placeholder="请输入批次号"
                size="small"
              />
            </template>
          </el-table-column>
          <el-table-column label="备注" width="150">
            <template #default="{ row }">
              <el-input
                v-model="row.remarks"
                placeholder="请输入备注"
                size="small"
                maxlength="200"
                clearable />
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="80" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="{ $index }">
              <el-button
                type="danger"
                size="small"
                @click="handleRemoveItem($index)"
                v-permission="dialogType === 'create' ? 'inventory:inbound:create' : 'inventory:inbound:update'"
              >
                删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="add-material mt-10">
          <el-button
            type="primary"
            v-permission="dialogType === 'create' ? 'inventory:inbound:create' : 'inventory:inbound:update'"
            @click="handleAddItem"
          >
            <el-icon><Plus /></el-icon>添加物料
          </el-button>
        </div>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button
            type="primary"
            v-permission="dialogType === 'create' ? 'inventory:inbound:create' : 'inventory:inbound:update'"
            @click="handleSubmit"
            :loading="submitLoading"
          >
            确定
          </el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 查看入库单对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="入库单详情"
      mode="view"
      content-width="wide"
      :detail-navigation="inboundViewNavigation"
      :detail-source="inboundTableRef"
      :detail-record="currentInbound.id ? currentInbound : null"
      :detail-loading="inboundDetailBusy"
    >
      <div :aria-busy="viewLoading">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="入库单号">{{ currentInbound.inboundNo }}</el-descriptions-item>
        <el-descriptions-item label="入库类型">{{ getInboundTypeText(currentInbound.inboundType) }}</el-descriptions-item>
        <el-descriptions-item label="入库日期">{{ currentInbound.inboundDate }}</el-descriptions-item>
        <el-descriptions-item label="仓库">{{ currentInbound.locationName }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(currentInbound.status)">
            {{ getStatusText(currentInbound.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item v-if="authStore.canViewInventoryApproval && currentInbound.financeStatus" label="财务审核">
          <el-tag size="small" :type="getInboundStatusDisplay(currentInbound).type">
            {{ getInboundStatusDisplay(currentInbound).text }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="操作人">{{ currentInbound.operatorName || currentInbound.operator || '未知' }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="authStore.canViewInventoryApproval && currentInbound.financeStatus ? 1 : 2">{{ currentInbound.remarks }}</el-descriptions-item>
      </el-descriptions>
      <el-divider>入库明细</el-divider>
      <el-table :data="currentInbound.items" border class="w-full" table-layout="fixed">
        <el-table-column prop="materialCode" label="物料编码" width="120" />
        <el-table-column prop="materialName" label="物料名称" min-width="150" />
        <el-table-column prop="quantity" label="数量" width="100" />
        <el-table-column prop="unitName" label="单位" width="80" />
        <el-table-column prop="batchNo" label="批次号" width="200" />
        <el-table-column prop="remarks" label="备注" min-width="150" />
      </el-table>
      <InventoryApprovalPanel
        v-if="Boolean(currentInbound.id)"
        source-type="inbound"
        :active="viewDialogVisible && !viewLoading"
        :source-id="currentInbound.id"
        :source-no="currentInbound.inboundNo"
        :prefetched="prefetchedInboundApproval"
        @changed="handleApprovalChanged"
      />
      </div>
      <template #footer>
        <el-button @click="viewDialogVisible = false">关闭</el-button>
        <el-button v-if="canResubmitInbound" type="warning" :loading="resubmittingInbound" :disabled="inboundDetailBusy && !resubmittingInbound" @click="handleResubmitInbound('completed')">重新提交审核</el-button>
        <el-button type="primary" v-permission="'inventory:inbound:view'" @click="handlePrintInbound" :loading="printLoading" :disabled="inboundDetailBusy || !currentInbound.id">打印</el-button>
      </template>
    </AppDialog>
    <!-- 生产任务选择对话框 -->
    <AppDialog
      v-model="productionTaskDialogVisible"
      :loading="taskLoading || taskMaterialLoading"
      :title="form.inboundType === 'production' ? '选择生产任务与终检放行单' : '选择生产任务（生产退料）'"
      mode="form"
      wide
    >
      <el-form :inline="true" class="search-form" :model="{ keyword: taskSearchKeyword }">
        <el-form-item label="任务编号/产品">
          <el-input
            v-model="taskSearchKeyword"
            placeholder="输入任务编号或产品名称"
            clearable
            @keyup.enter="searchProductionTasks" />
        </el-form-item>
        <el-form-item>
          <el-button type="primary" @click="searchProductionTasks">查询</el-button>
        </el-form-item>
      </el-form>
      <el-table
        :data="productionTasks"
        :aria-busy="taskLoading"
        border
        class="w-full"
        @row-click="handleTaskRowClick"
        highlight-current-row
      >
        <el-table-column prop="code" label="任务编号" width="150" />
        <el-table-column prop="productCode" label="产品编码" width="130" />
        <el-table-column prop="productName" label="产品名称" min-width="180" show-overflow-tooltip />
        <el-table-column prop="quantity" label="生产数量" width="100" />
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getTaskStatusType(row.status)">{{ getTaskStatusText(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="100" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
          <template #default="{ row }">
            <el-button type="primary" size="small" @click.stop="selectTask(row)">选择</el-button>
          </template>
        </el-table-column>
      </el-table>
      <!-- 选中任务后显示领料记录 -->
      <template v-if="pickerTask && form.inboundType === 'production'">
        <el-divider>任务 {{ pickerTask.code }} 的终检放行依据</el-divider>
        <el-alert v-if="!releaseSources.length && !taskMaterialLoading" title="该任务暂无可入库的终检放行数量" type="warning" :closable="false" />
        <el-select v-else v-model="selectedInspectionId" placeholder="请选择终检放行单" :loading="taskMaterialLoading" class="w-full">
          <el-option v-for="source in releaseSources" :key="source.id" :value="source.id" :label="`${source.inspectionNo} · 批次 ${source.batchNo || '-'} · 可入库 ${source.availableQuantity}`" />
        </el-select>
      </template>
      <template v-if="pickerTask && form.inboundType === 'production_return'">
        <el-divider>任务 {{ pickerTask.code }} 的领料记录</el-divider>
        <el-alert
          v-if="taskMaterialRecords.length === 0 && !taskMaterialLoading"
          title="该任务暂无领料记录"
          type="warning"
          :closable="false"
        />
        <el-table
          v-else
          :data="taskMaterialRecords"
          data-no-auto-sort
          :aria-busy="taskMaterialLoading"
          border
          class="w-full"
          @selection-change="handleReturnMaterialSelection"
        >
          <el-table-column type="selection" width="55" :selectable="checkReturnSelectable" />
          <el-table-column prop="materialCode" label="物料编码" width="130" />
          <el-table-column prop="materialName" label="物料名称" min-width="150" show-overflow-tooltip />
          <el-table-column prop="materialSpecs" label="规格" width="150" show-overflow-tooltip />
          <el-table-column prop="issuedQuantity" label="领料数量" width="100" />
          <el-table-column prop="returnedQuantity" label="已退数量" width="100">
            <template #default="{ row }">
              <span :class="row.returnedQuantity > 0 ? 'text-warning' : ''">
                {{ row.returnedQuantity || 0 }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="maxReturnableQuantity" label="可退数量" width="100">
            <template #default="{ row }">
              <span :class="row.maxReturnableQuantity > 0 ? 'text-success' : 'text-muted'">
                {{ row.maxReturnableQuantity }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="defaultLocationName" label="退料仓库" width="120">
            <template #default="{ row }">
              <span>{{ row.defaultLocationName || '未设置' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="退料数量" width="120">
            <template #default="{ row }">
              <el-input-number
                v-model="row.returnQuantity"
                :min="0"
                :max="row.maxReturnableQuantity"
                :precision="2"
                size="small"
                :disabled="row.maxReturnableQuantity <= 0"
              />
            </template>
          </el-table-column>
        </el-table>
      </template>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="productionTaskDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="confirmTaskSelection" :disabled="!pickerTask || taskMaterialLoading">确认选择</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, onMounted, onBeforeUnmount, onDeactivated, computed, nextTick, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Check, Finished, Close, Delete, RefreshLeft, View as ViewIcon } from '@element-plus/icons-vue'
import { inventoryApi, baseDataApi, productionApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useDictionaryStore } from '@/stores/dictionary'
import { tokenManager } from '@/utils/unifiedStorage'
import {
  getInboundOutboundStatusText,
  getInboundOutboundStatusColor,
  getInventoryInboundTypeText,
  getProductionStatusText,
  getProductionStatusColor,
} from '@/constants/systemConstants'
import { searchMaterials } from '@/utils/searchConfig'
import { parseListData, parsePaginatedData, parseResponseData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { loadLocationOptions } from '@/utils/optionLoaders'
import {
  getInboundDisplayStatus as resolveInboundDisplayStatus,
  getInboundSingleStatus,
} from '@/utils/inventory/outboundDisplayStatus'
import printService from '@/services/printService'
import TableRowActions from '@/components/common/TableRowActions.vue'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue'
import InventoryBatchApproval from '@/components/inventory/InventoryBatchApproval.vue'
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader'
const route = useRoute()
// 权限store
const authStore = useAuthStore()
const dictionaryStore = useDictionaryStore()
let lastHandledReturnKey = ''
const pageRequests = usePageRequestScope({
  onResume: () => initializePage(),
  onLeave: () => { loading.value = false; lastHandledReturnKey = '' }
})
const getCurrentUserDisplayName = () => {
  const currentUser = authStore.user || tokenManager.getUser()
  return currentUser?.realName || currentUser?.name || currentUser?.username || ''
}
// 权限计算属性
const canCreate = computed(() => authStore.hasPermission && authStore.hasPermission('inventory:inbound:create'));
const canUpdate = computed(() => Boolean(authStore.hasPermission?.('inventory:inbound:update')))
const canBatchApprove = computed(() => Boolean(authStore.canViewInventoryApproval && authStore.canApproveInventoryApproval))
const isLegacyPurchaseInbound = (inbound) => String(inbound?.inboundType || '').toLowerCase() === 'purchase'
const canProgressInbound = (inbound) => !isLegacyPurchaseInbound(inbound) && String(inbound?.inboundType || '').toLowerCase() !== 'other'
const canEditInbound = (inbound) => canUpdate.value && ['draft', 'confirmed'].includes(inbound?.status) && !isLegacyPurchaseInbound(inbound)
// 搜索表单
const searchForm = reactive({
  materialName: '',
  inboundNo: '',
  locationId: '',
  inboundType: '',
  financeStatus: '',
  status: '',
  dateRange: []
})
const financeStatusOptions = [
  { value: 'pending', label: '待财审' },
  { value: 'approved', label: '财审已审' },
  { value: 'rejected', label: '财审驳回' },
  { value: 'reversed', label: '财审反审' },
]
// 表格数据
const tableData = ref([])
const {
  previousItem: previousViewInbound,
  nextItem: nextViewInbound,
  hasPrevious: hasPreviousViewInbound,
  hasNext: hasNextViewInbound,
  setCurrentItem: setCurrentViewInbound
} = useListDetailNavigation(tableData)
const loading = ref(false)
const inboundTableRef = ref(null)
const selectedInbounds = ref([])
const canSelectInbound = (row) => !loading.value && canBatchApprove.value && row.status === 'completed' &&
  (!row.financeStatus || row.financeStatus === 'pending')
const handleInboundSelectionChange = (selection) => {
  selectedInbounds.value = selection.filter(canSelectInbound)
}
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'inventory:inbound:delete',
    canRun: row => row.status === 'draft',
    executeBatch: rows => inventoryApi.batchDeleteInbound(rows.map(row => row.id)) },
  ...[
    { key: 'confirm', label: '确认', status: 'confirmed', states: ['draft'], requiresProgressable: true },
    { key: 'complete', label: '完成入库', status: 'completed', states: ['confirmed'], requiresProgressable: true },
    { key: 'cancel', label: '取消', status: 'cancelled', states: ['draft', 'confirmed'], type: 'danger' }
  ].map(action => ({ ...action, type: action.type || 'success', permission: 'inventory:inbound:update',
    canRun: row => action.states.includes(row.status) && (!action.requiresProgressable || canProgressInbound(row)),
    execute: row => inventoryApi.updateInboundStatus(row.id, action.status) })),
  { key: 'resubmit', label: '重新提交财务审核', type: 'warning', permission: 'inventory:inbound:update',
    canRun: row => row.status === 'completed' && row.financeStatus === 'rejected',
    execute: row => inventoryApi.updateInboundStatus(row.id, 'completed') }
]
const clearInboundSelection = () => {
  selectedInbounds.value = []
  inboundTableRef.value?.clearSelection?.()
}
watch(searchForm, clearInboundSelection, { deep: true, flush: 'sync' })
watch(tableData, clearInboundSelection, { flush: 'sync' })
watch(canBatchApprove, clearInboundSelection)
// 添加响应式分页对象
const pagination = reactive({
  currentPage: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
})
// 对话框相关
const dialogVisible = ref(false)
const dialogType = ref('create')
const viewDialogVisible = ref(false)
const viewLoading = ref(false)
const prefetchedInboundApproval = ref(null)
const editingInbound = ref(false)
const inboundActionBusy = ref(false)
const submitLoading = ref(false)
const formRef = ref(null)
const form = reactive({
  id: null,
  inboundDate: '',
  locationId: '',
  operator: '',
  remarks: '',
  status: 'draft',
  items: [],
  // 新增字段：入库类型和关联单据
  inboundType: 'production',
  referenceType: null,
  referenceId: null,
  referenceNo: null,
  inspectionId: null,
  inspectionNo: '',
})
const sourceLocked = computed(() => dialogType.value === 'edit' && Boolean(form.inspectionId))
const inboundTypeDefinitions = Object.freeze([
  { value: 'production', dictionaryCode: 'production_inbound', fallbackLabel: '生产入库', creatable: true },
  { value: 'production_return', dictionaryCode: 'production_return', fallbackLabel: '生产退料', creatable: true },
  { value: 'defective_return', dictionaryCode: 'defective_return', fallbackLabel: '不良退回', creatable: true },
  { value: 'outsourced', dictionaryCode: 'outsourced_inbound', fallbackLabel: '委外入库', creatable: true },
  { value: 'sales_return', dictionaryCode: 'sales_return', fallbackLabel: '销售退货', creatable: true },
  { value: 'other', dictionaryCode: 'inbound', fallbackLabel: '其他入库', creatable: false },
  { value: 'purchase', dictionaryCode: 'purchase_inbound', fallbackLabel: '采购入库', creatable: false },
])
const resolveInboundTypeItems = (includeNonCreatable = false) => {
  const configured = dictionaryStore.groups.inventory_transaction || []
  const defs = includeNonCreatable
    ? inboundTypeDefinitions
    : inboundTypeDefinitions.filter((item) => item.creatable)
  if (!dictionaryStore.isLoaded || configured.length === 0) {
    return defs.map((item) => ({ value: item.value, label: item.fallbackLabel }))
  }
  const configuredByCode = new Map(configured.map((item) => [item.code, item]))
  return defs.flatMap((definition) => {
    const item = configuredByCode.get(definition.dictionaryCode)
    return item ? [{ value: definition.value, label: item.name }] : []
  })
}
const inboundTypeFilterOptions = computed(() => resolveInboundTypeItems(true))
// 新建入口仅保留可闭环入库类型，独立无源单入库统一归口至“手工出入库”；编辑历史“其他入库”时保留当前值回显。
const inboundTypeOptions = computed(() => {
  const base = resolveInboundTypeItems(false)
  if (dialogType.value === 'edit' && form.inboundType && !base.some((item) => item.value === form.inboundType)) {
    const fallbackDef = inboundTypeDefinitions.find((item) => item.value === form.inboundType)
    return [...base, { value: form.inboundType, label: getInboundTypeText(form.inboundType) || fallbackDef?.fallbackLabel || form.inboundType }]
  }
  return base
})
const inboundTypeNotice = computed(() => {
  if (form.inboundType === 'other') {
    return '历史“其他入库”草稿缺少财务来源，不能确认入库；独立库存变动请到“手工出入库”办理，当前草稿仅支持取消或删除。'
  }
  if (['sales_return', 'defective_return'].includes(form.inboundType)) {
    return '退货/不良退回完成入库时需校验原出库批次与可证明成本，请填写准确批次号（不良退回可按原单追溯）。'
  }
  if (form.inboundType === 'outsourced') {
    return '委外入库完成时需提供批次号；正式委外加工按委外单收货流程办理，如仅补录批次请确认物料成本已维护。'
  }
  return ''
})
const getDefaultInboundType = () =>
  inboundTypeOptions.value.find((item) => item.value === 'production')?.value ||
  inboundTypeOptions.value[0]?.value ||
  'production'
// 生产退料相关
const productionTaskDialogVisible = ref(false)
const productionTasks = ref([])
const taskSearchKeyword = ref('')
const taskLoading = ref(false)
const selectedTask = ref(null)
const pickerTask = ref(null)
const pickerProduct = ref(null)
const releaseSources = ref([])
const selectedInspectionId = ref(null)
const committedRelease = ref(null)
let taskSelectionSequence = 0
let viewRequestSequence = 0
let detailLoadedForSession = false
let editRequestSequence = 0
const taskMaterialRecords = ref([])
const taskMaterialLoading = ref(false)
// 当前查看的入库单
const currentInbound = reactive({
  id: null,
  inboundNo: '',
  inboundDate: '',
  locationName: '',
  status: '',
  financeStatus: null,
  operator: '',
  operatorName: '',
  remarks: '',
  items: []
})
const resubmittingInbound = ref(false)
const canResubmitInbound = computed(() => viewDialogVisible.value && !viewLoading.value && Boolean(currentInbound.id) &&
  canUpdate.value && currentInbound.status === 'completed' && currentInbound.financeStatus === 'rejected')
// 基础数据
const locations = ref([])
const units = ref([])
// 表单验证规则
const rules = {
  inboundDate: [
    { required: true, message: '请选择入库日期', trigger: 'change' }
  ],
  locationId: [
    { required: true, message: '请选择仓库', trigger: 'change' }
  ],
  operator: [
    { required: true, message: '请输入操作人', trigger: 'blur' }
  ]
}
// 入库单统计数据
const inboundStats = reactive({
  total: 0,
  draftCount: 0,
  confirmedCount: 0,
  completedCount: 0,
  reversedCount: 0,
  cancelledCount: 0
});
// 获取状态类型
const getStatusType = (status) => {
  if (status === 'reversed') return 'info'
  return getInboundOutboundStatusColor(status) || 'info'
};
// 获取状态文本
const getStatusText = (status) => {
  if (status === 'reversed') return '已冲销'
  return getInboundOutboundStatusText(status) || status
};
const getInboundStatusDisplay = (row) => resolveInboundDisplayStatus(row, (status) => ({
  text: getStatusText(status),
  type: getStatusType(status),
}))
const getSingleStatusDisplay = (row) =>
  getInboundSingleStatus(
    row,
    (status) => ({ text: getStatusText(status), type: getStatusType(status) }),
    authStore.canViewInventoryApproval
  )
// 获取入库类型文本
const getInboundTypeText = (type) => getInventoryInboundTypeText(type) || type || '未知'
// 加载仓库列表
const loadLocations = async () => {
  const isCurrent = pageRequests.start('locations')
  if (!isCurrent()) return
  try {
    const options = await loadLocationOptions();
    if (!isCurrent()) return
    locations.value = options;
    if (locations.value.length === 0) {
      ElMessage.warning('未找到可用的仓库，请先在基础数据中添加仓库');
    }
  } catch (error) {
    if (!isCurrent()) return
    console.error('加载仓库数据失败:', error);
    ElMessage.error('加载仓库数据失败: ' + (getApiErrorMessage(error, '未知错误')));
    locations.value = [];
  }
};
// 加载单位数据
const loadUnits = async () => {
  const isCurrent = pageRequests.start('units')
  if (!isCurrent()) return []
  try {
    const response = await baseDataApi.getUnits({ status: 1 }); // 只获取启用的单位
    if (!isCurrent()) return []
    units.value = parseListData(response, { enableLog: false });
    return units.value;
  } catch (error) {
    if (!isCurrent()) return []
    console.error('加载单位数据失败:', error);
    ElMessage.error('加载单位数据失败');
    return [];
  }
};
// 加载入库单列表
const loadInbounds = async () => {
  const isCurrent = pageRequests.start('list')
  if (!isCurrent()) return
  clearInboundSelection()
  loading.value = true;
  try {
    const params = {
      page: pagination.currentPage,
      pageSize: pagination.pageSize,
      materialName: searchForm.materialName,
      inboundNo: searchForm.inboundNo,
      locationId: searchForm.locationId,
      inboundType: searchForm.inboundType || undefined,
      financeStatus: searchForm.financeStatus || undefined,
      status: searchForm.status,
      startDate: searchForm.dateRange && searchForm.dateRange[0] ? searchForm.dateRange[0] : '',
      endDate: searchForm.dateRange && searchForm.dateRange[1] ? searchForm.dateRange[1] : ''
    };
    const response = await inventoryApi.getInboundList(params);
    if (!isCurrent()) return
    const { list, total } = parsePaginatedData(response);
    tableData.value = list;
    pagination.total = Math.max(total, 0);
    updateStats(isCurrent);
  } catch (error) {
    if (!isCurrent()) return
    console.error('加载入库单失败:', error);
    ElMessage.error('加载入库单失败');
    tableData.value = [];
    pagination.total = 0;
  } finally {
    if (isCurrent()) loading.value = false;
  }
};
// 搜索处理
const handleSearch = () => {
  pagination.currentPage = 1;
  loadInbounds();
};
// 新建入库单
const handleCreate = () => {
  if (!canCreate.value || submitLoading.value) return
  editRequestSequence += 1
  dialogType.value = 'create'
  form.id = null
  form.inboundDate = formatLocalDate(new Date())
  form.locationId = ''
  form.inboundType = getDefaultInboundType()
  form.referenceType = null
  form.referenceId = null
  form.referenceNo = null
  form.inspectionId = null
  form.inspectionNo = ''
  selectedTask.value = null
  committedRelease.value = null
  selectedReturnMaterials.value = []
  // 设置当前用户为操作人（使用真实姓名）
  form.operator = getCurrentUserDisplayName()

  form.remarks = ''
  form.status = 'draft'
  form.items = []
  dialogVisible.value = true
}

const handleEdit = async (row) => {
  if (!row?.id || !canEditInbound(row) || submitLoading.value) return
  const id = row.id
  const request = ++editRequestSequence
  const fromDetail = row === currentInbound
  const viewContext = viewRequestSequence
  const isCurrent = () => request === editRequestSequence &&
    (!fromDetail || (viewDialogVisible.value && viewContext === viewRequestSequence))
  editingInbound.value = true
  try {
    const data = parseResponseData(await inventoryApi.getInboundDetail(id))
    if (!isCurrent() || !data || !canEditInbound(data)) return
    dialogType.value = 'edit'
    Object.assign(form, {
      id: data.id, inboundDate: formatLocalDate(data.inboundDate), locationId: data.locationId,
      inboundType: data.inboundType, status: data.status,
      referenceType: data.referenceType || null, referenceId: data.referenceId || null,
      referenceNo: data.referenceNo || null, inspectionId: data.inspectionId || null,
      inspectionNo: data.inspectionNo || '', operator: data.operator || getCurrentUserDisplayName(),
      remarks: data.remarks || '', items: (data.items || []).map(item => ({ ...item })),
    })
    selectedTask.value = null
    committedRelease.value = null
    selectedReturnMaterials.value = []
    viewDialogVisible.value = false
    dialogVisible.value = true
    await nextTick()
    formRef.value?.clearValidate?.()
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '获取待编辑入库单失败'))
  } finally {
    if (request === editRequestSequence) editingInbound.value = false
  }
}
// ========== 打印功能 ==========
const printLoading = ref(false)
const inboundDetailBusy = computed(() => viewLoading.value || loading.value ||
  editingInbound.value || inboundActionBusy.value || dialogVisible.value ||
  submitLoading.value || resubmittingInbound.value || printLoading.value)
const handlePrintInbound = async () => {
  if (!viewDialogVisible.value || inboundDetailBusy.value || !currentInbound.id || !authStore.hasPermission?.('inventory:inbound:view')) return
  printLoading.value = true
  try {
    // 业务侧只传 camel；printService 展开 snake 模板占位
    const printData = {
      inboundNo: currentInbound.inboundNo || '',
      inboundDate: currentInbound.inboundDate || '',
      inboundType: getInboundTypeText(currentInbound.inboundType) || '其他入库',
      supplierName: currentInbound.supplierName || '',
      locationName: currentInbound.locationName || '',
      remarks: currentInbound.remarks || '',
      remark: currentInbound.remarks || '',
      operator: currentInbound.operatorName || currentInbound.operator || '',
      items: (currentInbound.items || []).map((item, idx) => ({
        index: idx + 1,
        materialCode: item.materialCode || '',
        materialName: item.materialName || '',
        specification: item.specification || '',
        quantity: parseFloat(item.quantity || 0).toFixed(2),
        unitName: item.unitName || '',
        remarks: item.remarks || '',
        remark: item.remarks || ''
      }))
    }
    const html = await printService.generateByDefaultTemplate('inventory', 'inbound', printData)
    printService.previewDocument(html)
  } catch (error) {
    console.error('打印入库单失败:', error)
    ElMessage.error('打印失败: ' + (getApiErrorMessage(error, '未知错误')))
  } finally {
    printLoading.value = false
  }
}
// 查看入库单
const clearInboundDetail = () => {
  prefetchedInboundApproval.value = null
  Object.keys(currentInbound).forEach(key => { delete currentInbound[key] })
  Object.assign(currentInbound, { id: null, inboundNo: '', status: '', financeStatus: null, items: [] })
}
const handleView = async (id) => {
  if (!id) return
  const request = ++viewRequestSequence
  const keepDetail = detailLoadedForSession
  viewDialogVisible.value = true
  viewLoading.value = true
  try {
    const res = await inventoryApi.getInboundDetail(id)
    if (request !== viewRequestSequence || !viewDialogVisible.value) return
    // 后端使用 ResponseHandler.success 返回，统一由 parser 解包
    const inboundData = parseResponseData(res)
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'inbound',
      sourceId: inboundData?.id,
      sourceNo: inboundData?.inboundNo,
    })
    if (request !== viewRequestSequence || !viewDialogVisible.value) return
    clearInboundDetail()
    Object.assign(currentInbound, inboundData)
    prefetchedInboundApproval.value = approvalSnapshot
    setCurrentViewInbound({ id })
    detailLoadedForSession = true
    const row = tableData.value.find((item) => String(item.id) === String(id))
    if (row) {
      Object.assign(row, inboundData)
      inboundTableRef.value?.setCurrentRow?.(row)
    }
  } catch (error) {
    if (request !== viewRequestSequence) return
    console.error('获取入库单详情失败:', error)
    ElMessage.error('获取入库单详情失败')
    if (!keepDetail) viewDialogVisible.value = false
  } finally {
    if (request === viewRequestSequence) viewLoading.value = false
  }
}

const handleViewPrevious = () => {
  if (!inboundDetailBusy.value && previousViewInbound.value) handleView(previousViewInbound.value.id)
}

const handleViewNext = () => {
  if (!inboundDetailBusy.value && nextViewInbound.value) handleView(nextViewInbound.value.id)
}

const inboundViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewInbound.value,
  hasNext: hasNextViewInbound.value,
  loading: inboundDetailBusy.value,
  previous: handleViewPrevious,
  next: handleViewNext
}))
// 更新入库单状态
const handleUpdateStatus = async (id, newStatus) => {
  if (!canUpdate.value || inboundActionBusy.value) return
  inboundActionBusy.value = true
  try {
    // 确保使用正确的参数格式
    await inventoryApi.updateInboundStatus(id, { newStatus });
    // 追溯记录由底层 batch_relationships 统一管理，此处只更新入库状态。
    ElMessage.success('状态更新成功');
    // 刷新数据
    await loadInbounds();
    if (viewDialogVisible.value && String(currentInbound.id) === String(id)) await handleView(id);
  } catch (error) {
    console.error('状态更新失败:', error);
    ElMessage.error(getApiErrorMessage(error, '状态更新失败'));
  } finally {
    inboundActionBusy.value = false
  }
}

const handleDeleteInbound = async (row) => {
  const id = row?.id
  if (!id || inboundActionBusy.value || !authStore.hasPermission?.('inventory:inbound:delete') || row.status !== 'draft') return
  inboundActionBusy.value = true
  try {
    await inventoryApi.deleteInbound(id)
    ElMessage.success('入库单删除成功')
    if (viewDialogVisible.value && String(currentInbound.id) === String(id)) viewDialogVisible.value = false
    await loadInbounds()
  } catch (error) {
    console.error('删除入库单失败:', error)
    ElMessage.error(getApiErrorMessage(error, '删除入库单失败'))
  } finally {
    inboundActionBusy.value = false
  }
}

const handleReverseInbound = async (row) => {
  const id = row?.id
  if (!id || inboundActionBusy.value || !canUpdate.value || row.status !== 'completed' || row.financeStatus !== 'approved') return
  inboundActionBusy.value = true
  try {
    await ElMessageBox.confirm(
      `入库单 ${row.inboundNo || id} 已完成财务审核入账。撤销将提交反审核申请，待财务审核通过后冲回库存并回滚关联状态。确定继续吗？`,
      '撤销入库确认',
      { confirmButtonText: '提交反审核申请', cancelButtonText: '取消', type: 'warning' }
    )
    await inventoryApi.updateInboundStatus(id, { newStatus: 'reversed' })
    ElMessage.success('撤销申请已提交，待财务审核后冲销库存')
    await loadInbounds()
    if (viewDialogVisible.value && String(currentInbound.id) === String(id)) await handleView(id)
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    console.error('提交入库反审核失败:', error)
    ElMessage.error(getApiErrorMessage(error, '提交入库反审核失败'))
  } finally {
    inboundActionBusy.value = false
  }
}

const handleResubmitInbound = async (status) => {
  if (!currentInbound.id || status !== 'completed' || !canResubmitInbound.value || resubmittingInbound.value) return
  const id = currentInbound.id
  resubmittingInbound.value = true
  try {
    await inventoryApi.updateInboundStatus(id, { newStatus: 'completed' })
    ElMessage.success('已重新提交财务审核')
    if (currentInbound.id === id) currentInbound.financeStatus = 'pending'
    await loadInbounds()
    if (viewDialogVisible.value && currentInbound.id === id) await handleView(id)
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '重新提交审核失败'))
  } finally {
    resubmittingInbound.value = false
  }
}

const handleApprovalChanged = async () => {
  const id = currentInbound.id
  await loadInbounds()
  if (viewDialogVisible.value && currentInbound.id === id) await handleView(id)
}

watch(viewDialogVisible, visible => { if (!visible) { detailLoadedForSession = false; prefetchedInboundApproval.value = null; viewRequestSequence += 1; editRequestSequence += 1; viewLoading.value = false; editingInbound.value = false } }, { flush: 'sync' })
watch(dialogVisible, visible => { if (!visible) { editRequestSequence += 1; editingInbound.value = false } }, { flush: 'sync' })
const invalidateInboundRequests = () => { clearInboundSelection(); viewRequestSequence += 1; taskSelectionSequence += 1; editRequestSequence += 1; viewLoading.value = false; editingInbound.value = false; clearInboundDetail() }
onBeforeUnmount(invalidateInboundRequests)
onDeactivated(() => { invalidateInboundRequests(); viewDialogVisible.value = false; dialogVisible.value = false; productionTaskDialogVisible.value = false })
// 组件引用管理
const materialSelectRefs = ref({})
const quantityInputRefs = ref({})
// 设置物料选择框引用
const setMaterialSelectRef = (el, index) => {
  if (el) {
    materialSelectRefs.value[index] = el
  }
}
// 设置数量输入框引用
const setQuantityInputRef = (el, index) => {
  if (el) {
    quantityInputRefs.value[index] = el
  }
}
// 添加物料项
const handleAddItem = () => {
  form.items.push({
    materialId: '',
    materialCode: '',
    materialName: '',
    specification: '',
    quantity: '',
    unitName: '',
    unitId: '',
    batchNo: '',
    remarks: ''
  })
  // 聚焦到新添加行的物料输入框
  nextTick(() => {
    const newIndex = form.items.length - 1
    const materialInput = materialSelectRefs.value[newIndex]
    if (materialInput) {
      materialInput.focus()
    }
  })
}
// 删除物料项
const handleRemoveItem = (index) => {
  form.items.splice(index, 1)
}
// 获取物料建议列表
const fetchMaterialSuggestions = async (queryString, callback) => {
  // 如果查询字符串为空,返回空数组
  if (!queryString || queryString.trim().length === 0) {
    callback([])
    return
  }
  try {
    // 使用统一的搜索函数
    const searchResults = await searchMaterials(baseDataApi, queryString.trim(), {
      includeAll: true
    })
    // 映射搜索结果为自动完成需要的格式
    const suggestions = searchResults.map(item => ({
      value: item.code || '无编码', // value 用于显示在输入框中
      id: item.id,
      code: item.code || '无编码',
      name: item.name || '未命名',
      specs: item.specification || item.specs || '',
      unitName: item.unitName || '个',
      unitId: item.unitId,
      stockQuantity: item.stockQuantity ?? item.stockQuantity ?? 0
    }))
    callback(suggestions)
  } catch {
    ElMessage.error('搜索物料失败')
    callback([])
  }
}
// 处理物料选择
const handleMaterialSelect = (item, index) => {
  const materialId = Number(item.id)
  if (!materialId || isNaN(materialId)) {
    console.error('物料ID无效:', item.id)
    ElMessage.error('所选物料无效，请重新选择')
    return
  }
  form.items[index].materialId = materialId
  form.items[index].materialCode = item.code
  form.items[index].materialName = item.name
  form.items[index].specification = item.specs
  form.items[index].unitName = item.unitName
  form.items[index].unitId = item.unitId
  // 选择物料后，自动聚焦到数量输入框
  nextTick(() => {
    const quantityInput = quantityInputRefs.value[index]
    if (quantityInput) {
      quantityInput.focus()
    }
  })
}
// 处理物料输入框回车
const handleMaterialEnter = (index) => {
  // 如果已选择物料，跳转到数量输入框
  if (form.items[index].materialId) {
    const quantityInput = quantityInputRefs.value[index]
    if (quantityInput) {
      quantityInput.focus()
    }
  }
}
// 处理物料清除
const handleMaterialClear = (index) => {
  form.items[index].materialId = ''
  form.items[index].materialCode = ''
  form.items[index].materialName = ''
  form.items[index].specification = ''
  form.items[index].unitName = ''
  form.items[index].unitId = ''
}
// 处理数量输入框回车
const handleQuantityEnter = (index) => {
  // 如果是最后一行，添加新行
  if (index === form.items.length - 1) {
    handleAddItem()
  } else {
    // 否则跳转到下一行的物料输入框
    const nextMaterialInput = materialSelectRefs.value[index + 1]
    if (nextMaterialInput) {
      nextMaterialInput.focus()
    }
  }
}
// 仓库选择变化
const normalizeInboundRowQuantity = (row) => {
  if (!row) return
  const num = Number(row.quantity)
  row.quantity = Number.isFinite(num) && num >= 0 ? Number(num.toFixed(6)) : 0
}
const handleLocationChange = () => {
  if (!form.locationId) return
  form.items.forEach((item) => {
    if (!item.locationId) {
      item.locationId = form.locationId
    }
  })
}
// 入库类型变化
const handleInboundTypeChange = () => {
  if (sourceLocked.value) return
  taskSelectionSequence += 1
  // 清空关联信息和明细
  form.referenceType = null
  form.referenceId = null
  form.referenceNo = null
  form.items = []
  selectedTask.value = null
  pickerTask.value = null
  committedRelease.value = null
  form.inspectionId = null
  form.inspectionNo = ''
  selectedReturnMaterials.value = []
  taskMaterialRecords.value = []
}
// 计算对话框标题
const getDialogTitle = computed(() => {
  if (dialogType.value === 'create') {
    if (form.inboundType === 'production_return') {
      return '新建退料单'
    }
    return '新建入库单'
  }
  return '编辑入库单'
})
// 打开生产任务选择对话框
const openTaskSelectDialog = async () => {
  if (sourceLocked.value) return
  taskSelectionSequence += 1
  productionTaskDialogVisible.value = true
  taskSearchKeyword.value = ''
  pickerTask.value = null
  pickerProduct.value = null
  taskMaterialRecords.value = []
  releaseSources.value = []
  selectedInspectionId.value = null
  selectedReturnMaterials.value = []
  await searchProductionTasks()
}
// 搜索生产任务
const searchProductionTasks = async () => {
  try {
    taskLoading.value = true
    const response = await productionApi.getProductionTasks({
      keyword: taskSearchKeyword.value,
      status: 'in_progress,material_issued,completed',
      limit: 50
    })
    productionTasks.value = response.data?.list || response.data || []
  } catch (error) {
    console.error('查询生产任务失败:', error)
    productionTasks.value = []
  } finally {
    taskLoading.value = false
  }
}
// 点击任务行
const handleTaskRowClick = (row) => {
  selectTask(row)
}
// 选择任务
const selectTask = async (task) => {
  const request = ++taskSelectionSequence
  pickerTask.value = null
  pickerProduct.value = null
  selectedReturnMaterials.value = []
  taskMaterialRecords.value = []
  releaseSources.value = []
  selectedInspectionId.value = null
  taskMaterialLoading.value = true
  try {
    const taskData = parseResponseData(await productionApi.getProductionTask(task.id))
    if (request !== taskSelectionSequence || !productionTaskDialogVisible.value) return
    pickerTask.value = taskData
    if (form.inboundType === 'production') {
      const [releaseResponse, productResponse] = await Promise.all([
        inventoryApi.getTaskReleaseSources(taskData.id),
        baseDataApi.getMaterial(taskData.productId),
      ])
      if (request !== taskSelectionSequence || !productionTaskDialogVisible.value) return
      releaseSources.value = parseListData(releaseResponse, { enableLog: false })
      pickerProduct.value = parseResponseData(productResponse)
    } else {
      await loadTaskMaterialRecords(taskData.id, request)
    }
  } catch (error) {
    if (request !== taskSelectionSequence) return
    pickerTask.value = null
    ElMessage.error(getApiErrorMessage(error, '获取生产任务来源失败'))
  } finally {
    if (request === taskSelectionSequence) taskMaterialLoading.value = false
  }
}
// 加载任务领料记录
const loadTaskMaterialRecords = async (taskId, request = taskSelectionSequence) => {
  try {
    taskMaterialLoading.value = true
    const response = await inventoryApi.getTaskMaterialIssueRecords(taskId,
      dialogType.value === 'edit' && form.id ? { excludeInboundId: form.id } : undefined)
    if (request !== taskSelectionSequence) return
    const data = parseResponseData(response)
    taskMaterialRecords.value = (data?.records || []).map(r => ({
      ...r,
      batchNo: r.batchNo ?? r.batchNumber,
      issuedQuantity: Number(r.issuedQuantity || 0),
      returnedQuantity: Number(r.returnedQuantity || 0),
      maxReturnableQuantity: Number(r.maxReturnableQuantity || 0),
      returnQuantity: Math.max(0, Number(r.maxReturnableQuantity || 0)),
    }))
  } catch (error) {
    if (request !== taskSelectionSequence) return
    console.error('获取领料记录失败:', error)
    taskMaterialRecords.value = []
  } finally {
    if (request === taskSelectionSequence) taskMaterialLoading.value = false
  }
}
// 检查是否可选择退料
const checkReturnSelectable = (row) => {
  return (row.maxReturnableQuantity || 0) > 0
}
// 处理退料物料选择
const selectedReturnMaterials = ref([])
const handleReturnMaterialSelection = (selection) => {
  selectedReturnMaterials.value = selection
}
// 确认任务选择
const confirmTaskSelection = () => {
  if (!pickerTask.value || taskMaterialLoading.value) {
    ElMessage.warning('请先选择一个生产任务')
    return
  }
  const task = pickerTask.value
  if (form.inboundType === 'production') {
    const release = releaseSources.value.find(source => String(source.id) === String(selectedInspectionId.value))
    const product = pickerProduct.value
    if (!release || !(Number(release.availableQuantity) > 0) || !product?.id || !product.unitId ||
      (release.productId && Number(release.productId) !== Number(product.id))) {
      ElMessage.warning('请选择有效的终检放行单及任务产品')
      return
    }
    selectedTask.value = { ...task }
    committedRelease.value = { ...release }
    form.referenceType = 'production_task'
    form.referenceId = task.id
    form.referenceNo = task.code
    form.inspectionId = release.id
    form.inspectionNo = release.inspectionNo
    form.items = [{
      materialId: product.id, materialCode: product.code, materialName: product.name,
      specification: product.specs || '', unitId: product.unitId, unitName: product.unitName || '',
      quantity: Number(release.availableQuantity), batchNo: release.batchNo || '',
      locationId: form.locationId, remarks: '',
    }]
    productionTaskDialogVisible.value = false
    return
  }
  // 获取选中的退料物料
  const returnItems = selectedReturnMaterials.value.filter(row => taskMaterialRecords.value.includes(row))
  if (returnItems.length === 0) {
    ElMessage.warning('请至少选择一个物料并设置退料数量')
    return
  }
  if (returnItems.some(item => !Number.isFinite(Number(item.returnQuantity)) || Number(item.returnQuantity) <= 0)) {
    ElMessage.warning('退料数量必须为大于零的有限数值')
    return
  }
  if (returnItems.some(item => Number(item.returnQuantity) > Number(item.maxReturnableQuantity))) {
    ElMessage.warning('退料数量不能超过该批次的可退数量')
    return
  }
  selectedTask.value = { ...task }
  // 设置关联信息
  form.referenceType = 'production_task'
  form.referenceId = selectedTask.value.id
  form.referenceNo = selectedTask.value.code
  // 自动设置表单仓库：优先使用有默认仓库的物料，否则使用仓库列表第一个
  const locationsWithDefault = returnItems.map(i => i.defaultLocationId).filter(Boolean)
  if (locationsWithDefault.length > 0) {
    form.locationId = locationsWithDefault[0]
  } else if (locations.value.length > 0) {
    form.locationId = locations.value[0].id
  }
  // 构建退料明细（使用物料的默认仓库，没有则使用表单仓库）
  form.items = returnItems.map(item => ({
    materialId: item.materialId,
    materialCode: item.materialCode,
    materialName: item.materialName,
    specification: item.materialSpecs,
    quantity: item.returnQuantity,
    maxReturnableQuantity: item.maxReturnableQuantity,
    unitName: item.unitName,
    unitId: item.unitId || null,
    batchNo: item.batchNo || '',
    locationId: item.defaultLocationId || form.locationId,
    remarks: `生产退料 - 任务${selectedTask.value.code}`
  }))
  productionTaskDialogVisible.value = false
  ElMessage.success(`已选择${returnItems.length}个物料进行退料`)
}
// 获取任务状态类型
const getTaskStatusType = (status) => getProductionStatusColor(status) || 'info'
// 获取任务状态文字
const getTaskStatusText = (status) => getProductionStatusText(status) || status || '未知'
// 提交表单
const handleSubmit = async () => {
  if (!formRef.value || submitLoading.value || !dialogVisible.value) return
  if (dialogType.value === 'create' ? !canCreate.value : !canEditInbound(form)) return
  const mode = dialogType.value
  const id = form.id
  const request = editRequestSequence
  const isCurrent = () => dialogVisible.value && request === editRequestSequence && dialogType.value === mode && form.id === id

  submitLoading.value = true
  try {
    if (await formRef.value.validate() === false || !isCurrent()) return

    if (form.items.length === 0) {
      ElMessage.warning('请至少添加一个物料项')
      return
    }

    if (form.items.some(item => !Number.isSafeInteger(Number(item.materialId)) || Number(item.materialId) <= 0 ||
      !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)) {
      ElMessage.warning('物料及入库数量无效，数量必须为大于零的有限数值')
      return
    }
    if (form.inboundType === 'production' && !sourceLocked.value) {
      const task = selectedTask.value
      const release = committedRelease.value
      if (!task || !release || Number(form.referenceId) !== Number(task.id) || form.referenceType !== 'production_task' ||
        Number(form.inspectionId) !== Number(release.id) || form.items.length !== 1 ||
        Number(form.items[0].materialId) !== Number(task.productId) ||
        Number(form.items[0].quantity) > Number(release.availableQuantity) ||
        (Number(task.quantity) > 0 && Number(form.items[0].quantity) > Number(task.quantity))) {
        ElMessage.warning('生产入库必须关联任务产品及有效终检放行数量')
        return
      }
    }
    if (form.inboundType === 'production_return' && (!form.referenceId || form.referenceType !== 'production_task' ||
      form.items.some(item => item.maxReturnableQuantity != null && Number(item.quantity) > Number(item.maxReturnableQuantity)))) {
      ElMessage.warning('生产退料必须关联原任务，且不能超过该批次的可退数量')
      return
    }

    // 确保所有物料项有 unitId / unitName
    for (const item of form.items) {
      if (!item.unitId) {
        ElMessage.warning('存在物料没有指定单位，请检查')
        return
      }

      // 确保有 unitName
      if (!item.unitName && item.unitId) {
        const unit = units.value.find(u => u.id === item.unitId)
        if (unit) {
          item.unitName = unit.name
        }
      }
    }

    // 纯 camel 提交（后端 inventoryInboundMap.fromApi）
    const submitData = {
      inboundDate: form.inboundDate,
      locationId: form.locationId,
      operator: form.operator,
      remarks: form.remarks,
      status: form.status,
      inboundType: form.inboundType,
      referenceType: form.referenceType,
      referenceId: form.referenceId,
      referenceNo: form.referenceNo,
      inspectionId: form.inspectionId,
      inspectionNo: form.inspectionNo,
      items: form.items.map(item => ({
        materialId: item.materialId,
        quantity: Number(item.quantity) || 0,
        unitId: item.unitId,
        batchNo: String(item.batchNo || '').trim(),
        locationId: item.locationId || form.locationId,
        remarks: item.remarks
      }))
    };

    // 根据对话框类型决定是创建还是更新
    if (mode === 'create') {
      await inventoryApi.createInbound(submitData)
      ElMessage.success('入库单创建成功')
    } else {
      await inventoryApi.updateInbound(id, submitData)
      ElMessage.success('入库单更新成功')
    }
    // 追溯关系由后端入库流程统一写入 batch_relationships，前端不再重复发起旧追溯接口。

    if (isCurrent()) dialogVisible.value = false
    handleSearch()
  } catch (error) {
    console.error('提交失败:', error)
    ElMessage.error(getApiErrorMessage(error, '提交失败'))
  } finally {
    submitLoading.value = false
  }
}
// 分页处理
const handleSizeChange = (val) => {
  pagination.pageSize = val;
  pagination.currentPage = 1;
  loadInbounds();
};
const handleCurrentChange = (val) => {
  pagination.currentPage = val;
  loadInbounds();
};
// 重置搜索
const resetSearch = () => {
  searchForm.materialName = '';
  searchForm.inboundNo = '';
  searchForm.locationId = '';
  searchForm.inboundType = '';
  searchForm.financeStatus = '';
  searchForm.status = '';
  searchForm.dateRange = [];
  pagination.currentPage = 1;
  loadInbounds();
};
// 更新统计数据 - 从服务端获取真实统计
const updateStats = async (isListCurrent = () => true) => {
  const isLatestStats = pageRequests.start('statistics')
  const isCurrent = () => isListCurrent() && isLatestStats()
  if (!isCurrent()) return
  try {
    const params = {
      materialName: searchForm.materialName || undefined,
      inboundNo: searchForm.inboundNo || undefined,
      locationId: searchForm.locationId || undefined,
      inboundType: searchForm.inboundType || undefined,
      financeStatus: searchForm.financeStatus || undefined,
      status: searchForm.status || undefined
    };
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }
    const response = await inventoryApi.getInboundStatistics(params);
    if (!isCurrent()) return
    const stats = parseResponseData(response, {});
    inboundStats.total = Number(stats.total) || 0;
    inboundStats.draftCount = Number(stats.draftCount) || 0;
    inboundStats.confirmedCount = Number(stats.confirmedCount) || 0;
    inboundStats.completedCount = Number(stats.completedCount) || 0;
    inboundStats.reversedCount = Number(stats.reversedCount) || 0;
    inboundStats.cancelledCount = Number(stats.cancelledCount) || 0;
  } catch (error) {
    if (!isCurrent()) return
    console.error('获取统计数据失败:', error);
    // 失败时使用当前分页的数据作为fallback
    inboundStats.total = pagination.total;
  }
};
const initializePage = async () => {
  const isCurrent = pageRequests.start('initialize')
  if (!isCurrent()) return
  try {
    await dictionaryStore.fetchDictionary()
    if (!isCurrent()) return
    await loadLocations();
    if (!isCurrent()) return
    await Promise.all([loadUnits(), loadInbounds()]);
    if (!isCurrent()) return
    // 检查是否从生产工序页面跳转过来（退料操作）
    if (route.query.action === 'return' && route.query.taskId) {
      await tryHandleProductionReturnRoute()
    }
  } catch (error) {
    if (!isCurrent()) return
    console.error('页面初始化失败:', error)
    ElMessage.error('页面初始化失败')
  }
};
onMounted(initializePage);
// 处理从生产工序页面跳转过来的退料
const handleReturnFromProduction = async (taskId, taskCode) => {
  // 打开新建对话框
  handleCreate()
  // 设置为生产退料类型
  form.inboundType = 'production_return'
  form.referenceType = 'production_task'
  form.referenceId = parseInt(taskId)
  form.referenceNo = taskCode
  // 加载任务领料记录
  await loadTaskMaterialRecords(taskId)
  // 如果有领料记录，自动添加到明细
  if (taskMaterialRecords.value.length > 0) {
    // 默认选择所有可退的物料（使用物料的默认仓库）
    const returnItems = taskMaterialRecords.value.filter(r => r.maxReturnableQuantity > 0)
    // 自动设置表单仓库：优先使用有默认仓库的物料，否则使用仓库列表第一个
    const locationsWithDefault = returnItems.map(i => i.defaultLocationId).filter(Boolean)
    if (locationsWithDefault.length > 0) {
      // 使用第一个有默认仓库的物料的仓库
      form.locationId = locationsWithDefault[0]
    } else if (locations.value.length > 0) {
      // 没有任何物料有默认仓库，使用仓库列表第一个
      form.locationId = locations.value[0].id
    }
    form.items = returnItems.map(item => ({
      materialId: item.materialId,
      materialCode: item.materialCode,
      materialName: item.materialName,
      specification: item.materialSpecs,
      quantity: item.maxReturnableQuantity,
      unitName: item.unitName,
      unitId: item.unitId || null,
      batchNo: item.batchNo || '',
      locationId: item.defaultLocationId || form.locationId,
      remarks: `生产退料 - 任务${taskCode}`
    }))
    // 设置选中的任务
    selectedTask.value = {
      id: taskId,
      code: taskCode
    }
    ElMessage.success(`已自动加载任务 ${taskCode} 的可退物料`)
  } else {
    ElMessage.warning('该任务暂无可退的领料记录')
  }
}

async function tryHandleProductionReturnRoute() {
  if (route.query.action !== 'return' || !route.query.taskId) return
  const returnKey = `${route.query.taskId}:${route.query.taskCode || ''}`
  if (lastHandledReturnKey === returnKey) return
  lastHandledReturnKey = returnKey
  await handleReturnFromProduction(route.query.taskId, route.query.taskCode)
}

watch(
  () => [route.query.action, route.query.taskId, route.query.taskCode],
  ([action, taskId]) => {
    if (action === 'return' && taskId) {
      tryHandleProductionReturnRoute()
    } else if (!action) {
      lastHandledReturnKey = ''
    }
  }
)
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
}
.table-toolbar {
  margin-bottom: 10px;
}
.material-info {
  margin-top: 4px;
  color: var(--color-text-regular);
  font-size: 12px;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
.inbound-type-label {
  color: var(--color-text-secondary);
  font-size: 13px;
}
.mb-12 {
  margin-bottom: 12px;
}
</style>
