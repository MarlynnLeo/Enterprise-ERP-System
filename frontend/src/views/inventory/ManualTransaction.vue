<!--
/**
 * ManualTransaction.vue
 * @description 手工出入管理页面
 * @date 2025-11-01
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page manual-transaction-container">
    <PageHeader title="手工出入库" subtitle="管理手工出入库单据">
      <template #actions>
<el-button type="primary" :icon="Plus" v-permission="'inventory:manual:create'" @click="handleCreate">新建出入库单</el-button>
          <el-button type="warning" :icon="Refresh" v-permission="'inventory:manual:create'" @click="handleExchange">调货</el-button>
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
        <el-form-item label="单据编号">
          <el-input v-model="searchForm.transactionNo" placeholder="单据编号" clearable />
        </el-form-item>
        <el-form-item label="业务类型">
          <el-select v-model="searchForm.transactionType" placeholder="业务类型" clearable>
            <el-option
              v-for="item in businessTypes"
              :key="item.code"
              :label="item.name"
              :value="item.code"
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
        <el-form-item label="审核状态">
          <el-select v-model="searchForm.approvalStatus" placeholder="审核状态" clearable>
            <el-option label="待审核" value="pending" />
            <el-option label="已审核" value="approved" />
            <el-option label="已驳回" value="rejected" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.total || 0 }}</div>
        <div class="stat-label">单据总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.inCount || 0 }}</div>
        <div class="stat-label">入库单数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.outCount || 0 }}</div>
        <div class="stat-label">出库单数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.todayCount || 0 }}</div>
        <div class="stat-label">今日单据</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="手工出入库" :loading="loading" :batch-actions="batchActions" :batch-loading="manualTransactionDetailBusy" :batch-refresh="loadTableData"
        ref="manualTransactionTableRef"
        :data="tableData"
        :row-key="manualTransactionRecordKey"
        class="table-row-click w-full"
        v-loading="loading"
        border

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <el-table-column prop="transactionNo" label="单据编号" width="160" />
        <el-table-column label="业务类型" width="120">
          <template #default="{ row }">
            <el-tag :type="getBusinessTypeTag(row.businessTypeCode || row.transactionType)">
              {{ getBusinessTypeName(row.businessTypeCode || row.transactionType) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="materialNames" label="物料" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.materialNames || '无' }}
          </template>
        </el-table-column>
        <el-table-column prop="materialCodes" label="物料编码" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.materialCodes || '无' }}
          </template>
        </el-table-column>
        <el-table-column prop="materialSpecs" label="型号规格" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.materialSpecs || '无规格' }}
          </template>
        </el-table-column>
        <el-table-column prop="itemCount" label="明细数" width="80">
          <template #default="{ row }">
            {{ row.itemCount || 0 }}
          </template>
        </el-table-column>
        <el-table-column prop="transactionDate" label="业务日期" width="120" />
        <el-table-column prop="operatorName" label="操作人" width="100">
          <template #default="{ row }">
            {{ row.operatorName || row.operator || '未知' }}
          </template>
        </el-table-column>
        <el-table-column prop="approvalStatus" label="审核状态" width="120">
          <template #default="{ row }">
            <el-tag :type="getManualRowStatusMeta(row).type">
              {{ getManualRowStatusMeta(row).text }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="120" show-overflow-tooltip />
        <template #actions="{ row }">
            <div class="table-actions">
              <el-button
                v-if="canEditManualRow(row)"
                size="small"
                type="primary"
                v-permission="'inventory:manual:update'"
                @click="handleEdit(row)"
              >
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button
                v-if="row.approvalStatus === 'pending'"
                size="small"
                type="success"
                v-permission="'inventory:manual:approve'"
                @click="handleApprove(row)"
              >
                <el-icon><Check /></el-icon> 审核
              </el-button>
              <el-button
                v-if="canResubmitManualRow(row)"
                size="small"
                type="warning"
                v-permission="'inventory:manual:approve'"
                :loading="resubmittingTransactionNo === row.transactionNo"
                @click="handleResubmitFinance(row)"
              >
                <el-icon><RefreshRight /></el-icon> 重提财审
              </el-button>
              <el-button
                v-if="canDeleteManualRow(row) && canDelete"
                size="small"
                type="danger"
                v-permission="'inventory:manual:delete'"
                @click="handleDelete(row)"
              >
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </div>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.currentPage"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      :before-close="done => { if (!submitting) done() }"
      :title="dialogType === 'create' ? '新建出入库单' : '编辑出入库单'"
      mode="form"
      wide
    >
      <el-form
        ref="formRef"
        @submit.prevent="handleSubmit"
        :model="form"
        :rules="formRules"
        :disabled="submitting"
        label-width="100px"
      >
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="单据编号">
              <el-input v-model="form.transactionNo" placeholder="系统自动生成" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="业务类型" prop="transactionType">
              <el-select v-model="form.transactionType" placeholder="请选择业务类型" class="w-full">
                <el-option-group label="入库类型">
                  <el-option
                    v-for="item in inboundTypes"
                    :key="item.code"
                    :label="item.name"
                    :value="item.code"
                  />
                </el-option-group>
                <el-option-group label="出库类型">
                  <el-option
                    v-for="item in outboundTypes"
                    :key="item.code"
                    :label="item.name"
                    :value="item.code"
                  />
                </el-option-group>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="业务日期" prop="transactionDate">
              <el-date-picker
                v-model="form.transactionDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="操作人">
              <el-input v-model="form.operator" placeholder="系统自动填充" readonly />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="备注">
          <el-input
            v-model="form.remark"
            type="textarea"
            :rows="2"
            placeholder="请输入备注"
          />
        </el-form-item>

        <el-divider content-position="center">出入库明细</el-divider>

        <div class="materials-list">
          <el-table
            :data="form.items"
            border
            class="w-full"
            max-height="400"
            :header-cell-style="{ background: 'var(--color-bg-hover)', color: 'var(--color-text-regular)' }"
            empty-text="请添加物料，按 Enter 键快速录入"
            show-summary
            :summary-method="getSummaries"
          >
            <el-table-column label="序号" width="55" type="index" />

            <el-table-column label="物料编码" width="160" show-overflow-tooltip>
              <template #default="{ row, $index }">
                <el-autocomplete
                  :ref="(el) => setMaterialSelectRef(el, $index)"
                  v-model="row.materialCode"
                  placeholder="输入编码/名称/规格"
                  clearable
                  :fetch-suggestions="(query, callback) => fetchMaterialSuggestions(query, callback)"
                  @select="(item) => handleMaterialSelect(item, $index)"
                  @keydown.enter.prevent="handleMaterialEnter($index)"
                  @clear="handleMaterialClear($index)"
                  class="w-full"
                  :trigger-on-focus="true"
                  :debounce="300"
                  :hide-loading="false"
                  value-key="code"
                  :popper-append-to-body="false"
                >
                  <template #default="{ item }">
                    <div class="option-row gap-12">
                      <span class="option-row__code">{{ item.code }}</span>
                      <span class="option-row__name">{{ item.name }}</span>
                      <span v-if="item.specs" class="text-muted text-sm">{{ item.specs }}</span>
                    </div>
                  </template>
                </el-autocomplete>
              </template>
            </el-table-column>

            <el-table-column label="物料名称" min-width="160" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.materialName || '-' }}
              </template>
            </el-table-column>

            <el-table-column label="规格" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.specification || '-' }}
              </template>
            </el-table-column>

            <el-table-column label="单位" width="70" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.unitName || '-' }}
              </template>
            </el-table-column>

            <el-table-column label="仓库" width="140" show-overflow-tooltip>
              <template #default="{ row, $index }">
                <el-select
                  :ref="(el) => setLocationSelectRef(el, $index)"
                  v-model="row.locationId"
                  placeholder="选择仓库"
                  class="w-full"
                  @change="handleLocationChange($index)"
                  @keydown.enter.prevent="handleLocationEnter($index)"
                >
                  <el-option
                    v-for="item in locations"
                    :key="item.id"
                    :label="item.name"
                    :value="item.id"
                  />
                </el-select>
              </template>
            </el-table-column>

            <el-table-column label="库存" width="80">
              <template #default="{ row }">
                <span :class="row.stockQuantity > 0 ? 'text-success' : 'text-muted'">
                  {{ row.stockQuantity || 0 }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="数量" width="120">
              <template #default="{ row, $index }">
                <el-input-number
                  :ref="(el) => setQuantityInputRef(el, $index)"
                  v-model="row.quantity"
                  :min="0.01"
                  :precision="2"
                  :step="1"
                  :controls="false"
                  placeholder="数量"
                  class="w-full"
                  @keydown.enter.prevent="handleQuantityEnter($index)"
                />
              </template>
            </el-table-column>

            <el-table-column v-if="isInboundForm" label="单位成本" width="140">
              <template #default="{ row }">
                <el-input-number
                  v-model="row.unitCost"
                  :min="0.000001"
                  :precision="6"
                  :step="0.01"
                  :controls="false"
                  placeholder="必填"
                  class="w-full"
                />
              </template>
            </el-table-column>

            <el-table-column label="操作" min-width="60" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="{ $index }">
                <el-button
                  type="danger"
                  size="small"
                  @click="handleRemoveItem($index)"
                  v-permission="dialogType === 'create' ? 'inventory:manual:create' : 'inventory:manual:update'"
                >
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-form>

      <template #footer>
        <el-button :disabled="submitting" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" v-permission="dialogType === 'create' ? 'inventory:manual:create' : 'inventory:manual:update'" @click="handleSubmit" :loading="submitting">确定</el-button>
      </template>
        </AppDialog>

    <!-- 查看对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="出入库单详情"
      mode="view"
      content-width="wide"
      :detail-navigation="manualTransactionViewNavigation"
      :detail-source="manualTransactionTableRef"
      :detail-record="currentRecord.transactionNo ? currentRecord : null"
      :detail-loading="manualTransactionDetailBusy"
    >
      <div :aria-busy="viewLoading">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="单据编号">{{ currentRecord.transactionNo }}</el-descriptions-item>
        <el-descriptions-item label="业务类型">
          <el-tag :type="getBusinessTypeTag(currentRecord.businessTypeCode)">
            {{ getBusinessTypeName(currentRecord.businessTypeCode) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="业务日期">{{ currentRecord.transactionDate }}</el-descriptions-item>
        <el-descriptions-item label="操作人">{{ currentRecord.operatorName || currentRecord.operator || '未知' }}</el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ currentRecord.createdAt }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="1">{{ currentRecord.remark || '-' }}</el-descriptions-item>
      </el-descriptions>

      <el-divider>出入库明细</el-divider>

      <el-table :data="currentRecord.items || []" border class="w-full" table-layout="fixed">
        <el-table-column label="序号" width="60" type="index" />
        <el-table-column label="物料编码" width="130" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.materialCode }}
          </template>
        </el-table-column>
        <el-table-column label="物料名称" width="180" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.materialName }}
          </template>
        </el-table-column>
        <el-table-column label="规格" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.specification || '无规格' }}
          </template>
        </el-table-column>
        <el-table-column label="单位" width="80">
          <template #default="{ row }">
            {{ row.unitName }}
          </template>
        </el-table-column>
        <el-table-column label="仓库" width="120" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.locationName }}
          </template>
        </el-table-column>
        <el-table-column label="数量" width="100">
          <template #default="{ row }">
            {{ row.quantity }}
          </template>
        </el-table-column>
        <el-table-column label="单位成本" width="120">
          <template #default="{ row }">
            {{ row.unitCost ?? '-' }}
          </template>
        </el-table-column>
      </el-table>

      <InventoryApprovalPanel
        v-if="currentRecord.id || currentRecord.transactionNo"
        source-type="manual_transaction"
        :active="viewDialogVisible && !viewLoading"
        :source-id="currentRecord.id"
        :source-no="currentRecord.transactionNo"
        :prefetched="prefetchedManualApproval"
        @changed="handleManualApprovalChanged"
      />
      </div>

      <template #footer>
        <el-button
          v-if="canResubmitManualRow(currentRecord)"
          type="warning"
          v-permission="'inventory:manual:approve'"
          :loading="resubmittingTransactionNo === currentRecord.transactionNo"
          @click="handleResubmitFinance(currentRecord)"
        >
          重提财审
        </el-button>
        <el-button @click="viewDialogVisible = false">关闭</el-button>
      </template>
    </AppDialog>

    <!-- 调货对话框 -->
    <AppDialog
      v-model="exchangeDialogVisible"
      :close-on-press-escape="!exchangeSubmitting"
      :show-close="!exchangeSubmitting"
      :before-close="done => { if (!exchangeSubmitting) done() }"
      title="物料调货"
      mode="form"
      wide
    >
      <el-form
        ref="exchangeFormRef"
        @submit.prevent="handleExchangeSubmit"
        :model="exchangeForm"
        :rules="exchangeFormRules"
        :disabled="exchangeSubmitting"
        label-width="100px"
      >
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="业务日期" prop="transactionDate">
              <el-date-picker
                v-model="exchangeForm.transactionDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="调货原因" prop="remark">
              <el-input v-model="exchangeForm.remark" placeholder="请输入调货原因" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider>退回物料（入库）</el-divider>
        <el-row :gutter="20">
          <el-col :span="14">
            <el-form-item label="退回物料" prop="return_material_id">
              <el-select
                v-model="exchangeForm.return_material_id"
                filterable
                remote
                reserve-keyword
                placeholder="请输入物料编码或名称"
                :remote-method="debouncedSearchReturnMaterials"
                :loading="returnMaterialLoading"
                class="w-full"
                @change="handleReturnMaterialChange"
              >
                <el-option
                  v-for="item in returnMaterialOptions"
                  :key="item.id"
                  :label="`${item.code} - ${item.name}`"
                  :value="item.id"
                >
                  <div class="flex-between">
                    <span>{{ item.code }} - {{ item.name }}</span>
                    <span class="text-muted text-sm">{{ item.specs || '无规格' }}</span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="10">
            <el-form-item label="退回数量" prop="return_quantity">
              <el-input-number
                v-model="exchangeForm.return_quantity"
                :min="0.01"
                :precision="2"
                :step="1"
                :controls="false"
                placeholder="数量"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row v-if="exchangeForm.return_location_name" :gutter="20">
          <el-col :span="24">
            <el-alert
              :title="`退回仓库：${exchangeForm.return_location_name}`"
              type="info"
              :closable="false"
              show-icon
            />
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="退回单位成本" prop="return_unit_cost">
              <el-input-number
                v-model="exchangeForm.return_unit_cost"
                :min="0.000001"
                :precision="6"
                :step="0.01"
                :controls="false"
                placeholder="请输入真实单位成本"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider>补发物料（出库）</el-divider>
        <el-row :gutter="20">
          <el-col :span="14">
            <el-form-item label="补发物料" prop="issue_material_id">
              <el-select
                v-model="exchangeForm.issue_material_id"
                filterable
                remote
                reserve-keyword
                placeholder="请输入物料编码或名称"
                :remote-method="debouncedSearchIssueMaterials"
                :loading="issueMaterialLoading"
                class="w-full"
                @change="handleIssueMaterialChange"
              >
                <el-option
                  v-for="item in issueMaterialOptions"
                  :key="item.id"
                  :label="`${item.code} - ${item.name}`"
                  :value="item.id"
                >
                  <div class="flex-between">
                    <span>{{ item.code }} - {{ item.name }}</span>
                    <span class="text-muted text-sm">{{ item.specs || '无规格' }}</span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="10">
            <el-form-item label="补发数量" prop="issue_quantity">
              <el-input-number
                v-model="exchangeForm.issue_quantity"
                :min="0.01"
                :precision="2"
                :step="1"
                :controls="false"
                placeholder="数量"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row v-if="exchangeForm.issue_location_name" :gutter="20">
          <el-col :span="24">
            <el-alert
              :title="`补发仓库：${exchangeForm.issue_location_name}`"
              type="info"
              :closable="false"
              show-icon
            />
          </el-col>
        </el-row>
      </el-form>

      <template #footer>
        <el-button :disabled="exchangeSubmitting" @click="exchangeDialogVisible = false">取消</el-button>
        <el-button
          type="primary"
          v-permission="'inventory:manual:create'"
          :loading="exchangeSubmitting"
          :disabled="!canSubmitExchange"
          @click="handleExchangeSubmit"
        >
          确定
        </el-button>
        <div v-if="!canSubmitExchange" class="text-danger text-sm mt-sm">
          提示：请确保退回和补发物料都已设置默认仓库
        </div>
      </template>
        </AppDialog>

    <!-- 审核对话框 -->
    <AppDialog
      v-model="approvalDialogVisible"
      title="审核出入库单"
      mode="form"
      width="500px"
    >
      <el-descriptions :column="1" border>
        <el-descriptions-item label="单据编号">{{ approvalForm.transactionNo }}</el-descriptions-item>
        <el-descriptions-item label="业务类型">
          <el-tag :type="getBusinessTypeTag(approvalForm.business_type_code)">
            {{ getBusinessTypeName(approvalForm.business_type_code) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="业务日期">{{ approvalForm.transactionDate }}</el-descriptions-item>
        <el-descriptions-item label="操作人">{{ approvalForm.operator }}</el-descriptions-item>
        <el-descriptions-item label="明细数量">{{ approvalForm.item_count || 0 }} 条</el-descriptions-item>
      </el-descriptions>

      <el-form :model="approvalForm" label-width="80px" class="mt-20">
        <el-form-item label="审核备注">
          <el-input
            v-model="approvalForm.remark"
            type="textarea"
            :rows="3"
            placeholder="请输入审核备注（可选）"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="approvalDialogVisible = false">取消</el-button>
        <el-button type="danger" v-permission="'inventory:manual:approve'" :loading="approvalSubmitting" @click="handleReject">拒绝</el-button>
        <el-button type="success" v-permission="'inventory:manual:approve'" :loading="approvalSubmitting" @click="handleApproveConfirm">通过</el-button>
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
import { ref, reactive, onMounted, onActivated, onBeforeUnmount, onDeactivated, nextTick, computed, watch } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Refresh, Check, Delete, Edit, RefreshRight } from '@element-plus/icons-vue'
import { inventoryApi, baseDataApi, systemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import {
  getApprovalStatusColor,
  getApprovalStatusText as getApprovalStatusDictionaryText,
  getBusinessTypeCategoryColor
} from '@/constants/systemConstants'
import { searchMaterials } from '@/utils/searchConfig'
import { parseListData } from '@/utils/responseParser'
import { loadLocationOptions } from '@/utils/optionLoaders'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue'
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader'
const authStore = useAuthStore()

// 权限控制
const canDelete = computed(() => authStore.hasPermission('inventory:manual:delete'))

// 业务类型列表
const businessTypes = ref([])
const businessTypesMap = ref({})

// 搜索表单
const searchForm = reactive({
  materialName: '',
  transactionNo: '',
  transactionType: '',
  locationId: '',
  dateRange: [],
  approvalStatus: ''
})

// 表格数据
const tableData = ref([])
const manualTransactionTableRef = ref(null)
const manualTransactionRecordKey = item => item?.id ?? item?.transactionNo
const {
  previousItem: previousViewManualTransaction,
  nextItem: nextViewManualTransaction,
  hasPrevious: hasPreviousViewManualTransaction,
  hasNext: hasNextViewManualTransaction,
  setCurrentItem: setCurrentViewManualTransaction
} = useListDetailNavigation(tableData, {
  getItemKey: manualTransactionRecordKey
})
const loading = ref(false)

// 分页
const pagination = reactive({
  currentPage: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
})

// 统计数据
const stats = reactive({
  total: 0,
  inCount: 0,
  outCount: 0,
  todayCount: 0
})

// 对话框
const dialogVisible = ref(false)
const viewDialogVisible = ref(false)
const viewLoading = ref(false)
let viewRequestSequence = 0
let detailLoadedForSession = false
const deletingTransaction = ref(false)
const dialogType = ref('create')
const formRef = ref(null)
const submitting = ref(false)

// 审批对话框
const approvalDialogVisible = ref(false)
const approvalSubmitting = ref(false)
const approvalForm = reactive({
  id: null,
  transactionNo: '',
  business_type_code: '',
  transactionDate: '',
  operator: '',
  item_count: 0,
  remark: ''
})

// 表单数据
const form = reactive({
  transactionNo: '',
  transactionType: '',
  transactionDate: '',
  operator: '',
  remark: '',
  items: [] // 明细列表
})
const resubmittingTransactionNo = ref('')

// 当前查看的记录
const prefetchedManualApproval = ref(null)
const currentRecord = reactive({
  transactionNo: '',
  transactionType: '',
  material_code: '',
  material_name: '',
  quantity: 0,
  unit_name: '',
  location_name: '',
  transactionDate: '',
  operator: '',
  created_at: '',
  remark: ''
})

// 仓库列表
const locations = ref([])

// 组件引用管理
const materialSelectRefs = ref({})
const quantityInputRefs = ref({})
const locationSelectRefs = ref({})

// 设置物料选择框引用
const setMaterialSelectRef = (el, index) => {
  if (el) {
    materialSelectRefs.value[index] = el
  }
}

// 设置仓库选择框引用
const setLocationSelectRef = (el, index) => {
  if (el) {
    locationSelectRefs.value[index] = el
  }
}

// 设置数量输入框引用
const setQuantityInputRef = (el, index) => {
  if (el) {
    quantityInputRefs.value[index] = el
  }
}

// 表单验证规则
const formRules = {
  transactionType: [
    { required: true, message: '请选择业务类型', trigger: 'change' }
  ],
  transactionDate: [
    { required: true, message: '请选择业务日期', trigger: 'change' }
  ]
}

// 加载业务类型列表
const loadBusinessTypes = async () => {
  try {
    const res = await systemApi.getBusinessTypeDictionary()
    // axios拦截器已自动解包ResponseHandler格式
    const types = Array.isArray(res.data) ? res.data : []
    businessTypes.value = types

    // 创建映射表方便查找
    const map = {}
    types.forEach(item => {
      map[item.code] = item
    })
    businessTypesMap.value = map
  } catch (error) {
    console.error('加载业务类型失败:', error)
  }
}

// 入库类型业务类型
const inboundTypes = computed(() => {
  return businessTypes.value.filter(item => item.category === 'in')
})

// 出库类型业务类型
const outboundTypes = computed(() => {
  return businessTypes.value.filter(item => item.category === 'out')
})

const isInboundForm = computed(() => {
  const type = businessTypesMap.value[form.transactionType]
  return type?.category === 'in' || form.transactionType === 'in' || String(form.transactionType).includes('_in')
})

// 获取业务类型名称
const getBusinessTypeName = (code) => {
  // 优先使用 business_type_code，如果没有则兼容旧数据（将 'in'/'out' 转换为 'manual_in'/'manual_out'）
  let businessTypeCode = code
  if (code === 'in') businessTypeCode = 'manual_in'
  if (code === 'out') businessTypeCode = 'manual_out'
  return businessTypesMap.value[businessTypeCode]?.name || code
}

// 获取业务类型标签类型
const getBusinessTypeTag = (code) => {
  let businessTypeCode = code
  if (code === 'in') businessTypeCode = 'manual_in'
  if (code === 'out') businessTypeCode = 'manual_out'
  const category = businessTypesMap.value[businessTypeCode]?.category
  return getBusinessTypeCategoryColor(category)
}

// 获取审核状态文本
const getApprovalStatusText = (status) => {
  return getApprovalStatusDictionaryText(status) || '待审核'
}

// 获取审批状态标签类型
const getApprovalStatusTag = (status) => {
  return getApprovalStatusColor(status) || 'warning'
}

const getManualRowStatusMeta = (row) => {
  if (row?.approvalStatus === 'approved' && row?.financeStatus) {
    const map = {
      pending: { text: '已审·待财审', type: 'warning' },
      approved: { text: '已审·已过账', type: 'success' },
      rejected: { text: '财审驳回', type: 'danger' },
      reversed: { text: '财审反审', type: 'info' }
    }
    if (map[row.financeStatus]) return map[row.financeStatus]
  }
  return {
    text: getApprovalStatusText(row?.approvalStatus),
    type: getApprovalStatusTag(row?.approvalStatus)
  }
}

const isFinanceRejectedRow = (row) =>
  row?.approvalStatus === 'approved' && row?.financeStatus === 'rejected'
const canEditManualRow = (row) =>
  Boolean(row?.transactionNo) && (row?.approvalStatus === 'pending' || isFinanceRejectedRow(row))
const canDeleteManualRow = (row) =>
  Boolean(row?.transactionNo) && (row?.approvalStatus === 'pending' || isFinanceRejectedRow(row))
const canResubmitManualRow = (row) =>
  Boolean(row?.id && row?.transactionNo) && isFinanceRejectedRow(row)

// 加载仓库列表
const loadLocations = async () => {
  try {
    const locationList = await loadLocationOptions()
    // 过滤掉没有id的项
    locations.value = locationList.filter(item => item.id !== undefined && item.id !== null)
  } catch (error) {
    console.error('加载仓库列表失败:', error)
    ElMessage.error('加载仓库列表失败')
  }
}

// 添加物料行
const handleAddMaterialRow = () => {
  form.items.push({
    materialId: null,
    materialCode: '',
    materialName: '',
    specification: '',
    unitName: '',
    locationId: null,
    stockQuantity: 0,
    quantity: '',
    unitCost: null
  })

  // 聚焦到新行的物料编码输入框
  nextTick(() => {
    const newIndex = form.items.length - 1
    const materialSelect = materialSelectRefs.value[newIndex]
    if (materialSelect) {
      materialSelect.focus()
    }
  })
}

// 获取物料建议 - 使用统一搜索函数
const fetchMaterialSuggestions = async (query, callback) => {
  if (!query || query.length < 1) {
    callback([])
    return
  }

  try {
    // 使用统一的搜索函数
    const searchResults = await searchMaterials(baseDataApi, query.trim(), {
      includeAll: true
    })

    // 映射搜索结果为自动完成需要的格式
    const suggestions = searchResults.map(item => ({
      value: item.code || '无编码',
      id: item.id,
      code: item.code || '无编码',
      name: item.name || '未命名',
      specs: item.specification || item.specs || '',
      specification: item.specification || item.specs || '',
      unitName: item.unitName || '个',
      unitId: item.unitId,
      locationId: item.locationId || item.defaultLocationId || null,
      stockQuantity: item.stockQuantity || 0
    }))

    callback(suggestions)
  } catch (error) {
    console.error('搜索物料失败:', error)
    ElMessage.error('搜索物料失败')
    callback([])
  }
}

// 处理物料选择
const handleMaterialSelect = (item, index) => {
  form.items[index].materialId = item.id
  form.items[index].materialCode = item.code
  form.items[index].materialName = item.name
  form.items[index].specification = item.specs || item.specification || ''
  form.items[index].unitName = item.unitName
  form.items[index].locationId = item.locationId || null
  form.items[index].stockQuantity = item.stockQuantity || 0

  // 选择物料后，自动聚焦到仓库选择框
  nextTick(() => {
    const locationSelect = locationSelectRefs.value[index]
    if (locationSelect) {
      locationSelect.focus()
    }
  })
}

// 处理物料编码Enter键
const handleMaterialEnter = (index) => {
  // Enter键时，如果已选择物料，则聚焦到仓库选择框
  if (form.items[index].materialId) {
    nextTick(() => {
      const locationSelect = locationSelectRefs.value[index]
      if (locationSelect) {
        locationSelect.focus()
      }
    })
  }
}

// 处理物料清除
const handleMaterialClear = (index) => {
  form.items[index].materialId = null
  form.items[index].materialName = ''
  form.items[index].specification = ''
  form.items[index].unitName = ''
  form.items[index].locationId = null
  form.items[index].stockQuantity = 0
}

// 处理仓库变化 - 实时查询库存
const handleLocationChange = async (index) => {
  const item = form.items[index]
  if (item.materialId && item.locationId) {
    try {
      // 查询该仓库的库存
      const response = await inventoryApi.getStockByLocation({
        material_id: item.materialId,
        location_id: item.locationId
      })
      form.items[index].stockQuantity = response.data?.quantity || 0
    } catch (error) {
      console.error('查询库存失败:', error)
      form.items[index].stockQuantity = 0
    }
  }
}

// 处理仓库Enter键
const handleLocationEnter = (index) => {
  // 聚焦到数量输入框
  nextTick(() => {
    const quantityInput = quantityInputRefs.value[index]
    if (quantityInput) {
      quantityInput.focus()
    }
  })
}

// 处理数量Enter键
const handleQuantityEnter = (index) => {
  // 如果是最后一行，自动添加新行
  if (index === form.items.length - 1) {
    handleAddMaterialRow()
  } else {
    // 否则聚焦到下一行的物料编码输入框
    nextTick(() => {
      const nextMaterialSelect = materialSelectRefs.value[index + 1]
      if (nextMaterialSelect) {
        nextMaterialSelect.focus()
      }
    })
  }
}

// 明细表格合计方法
const getSummaries = (param) => {
  const { columns, data } = param
  return columns.map((column, index) => {
    if (index === 0) return '合计'
    if (column.label === '数量') {
      const total = data.reduce((sum, item) => {
        const val = Number(item.quantity)
        return sum + (Number.isNaN(val) ? 0 : val)
      }, 0)
      return total.toFixed(2)
    }
    return ''
  })
}

// 删除明细行
const handleRemoveItem = (index) => {
  form.items.splice(index, 1)
}

let listRequestSeq = 0
// 加载列表数据
const loadTableData = async () => {
  const requestSeq = ++listRequestSeq
  loading.value = true
  try {
    const params = {
      page: pagination.currentPage,
      pageSize: pagination.pageSize
    }

    // 只添加非空的查询参数
    if (searchForm.transactionNo) {
      params.transactionNo = searchForm.transactionNo
    }
    if (searchForm.materialName) {
      params.materialName = searchForm.materialName
    }
    if (searchForm.transactionType) {
      params.transactionType = searchForm.transactionType
    }
    if (searchForm.locationId) {
      params.locationId = searchForm.locationId
    }
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0]
      params.endDate = searchForm.dateRange[1]
    }
    if (searchForm.approvalStatus) {
      params.approvalStatus = searchForm.approvalStatus
    }

    const res = await inventoryApi.getManualTransactions(params)
    if (requestSeq !== listRequestSeq) return

    // axios拦截器已自动解包ResponseHandler格式
    const responseData = res.data
    tableData.value = responseData.items || []
    pagination.total = Number(responseData.total) || 0

    // 更新统计数据
    if (responseData.stats) {
      Object.assign(stats, responseData.stats)
    }
  } catch (error) {
    if (requestSeq !== listRequestSeq) return
    console.error('加载数据失败:', error)
    ElMessage.error('加载数据失败')
  } finally {
    if (requestSeq === listRequestSeq) {
      loading.value = false
    }
  }
}

// 查询
const handleSearch = () => {
  pagination.currentPage = 1
  loadTableData()
}

// 重置搜索
const resetSearch = () => {
  Object.assign(searchForm, {
    materialName: '',
    transactionNo: '',
    transactionType: '',
    locationId: '',
    dateRange: [],
    approvalStatus: ''
  })
  handleSearch()
}

// 分页变化
const handleSizeChange = (val) => {
  pagination.pageSize = val
  pagination.currentPage = 1
  loadTableData()
}

const handleCurrentChange = (val) => {
  pagination.currentPage = val
  loadTableData()
}

// 新建
const handleCreate = () => {
  if (submitting.value || exchangeSubmitting.value || !authStore.hasPermission('inventory:manual:create')) return
  dialogType.value = 'create'
  Object.assign(form, {
    transactionNo: '',
    transactionType: inboundTypes.value[0]?.code || '',
    transactionDate: formatLocalDate(new Date()),
    operator: authStore.realName || authStore.user?.username || '',
    remark: '',
    items: []
  })

  // 自动添加一行空白物料行
  handleAddMaterialRow()

  dialogVisible.value = true

  // 聚焦到第一行的物料编码输入框
  nextTick(() => {
    const firstMaterialSelect = materialSelectRefs.value[0]
    if (firstMaterialSelect) {
      firstMaterialSelect.focus()
    }
  })
}

const handleEdit = async (row) => {
  if (!row?.transactionNo || submitting.value || !authStore.hasPermission('inventory:manual:update')) return
  if (!canEditManualRow(row)) {
    ElMessage.warning('仅待审核或财务驳回且未入账的单据允许编辑')
    return
  }
  try {
    const res = await inventoryApi.getManualTransaction(row.transactionNo)
    const detail = res.data || {}
    dialogType.value = 'edit'
    Object.assign(form, {
      transactionNo: detail.transactionNo || row.transactionNo,
      transactionType: detail.businessTypeCode || detail.transactionType || '',
      transactionDate: formatLocalDate(detail.transactionDate || new Date()),
      operator: detail.operatorName || detail.operator || row.operatorName || '',
      remark: detail.remark || '',
      items: (detail.items || []).map(item => ({
        materialId: item.materialId,
        materialCode: item.materialCode || '',
        materialName: item.materialName || '',
        specification: item.specification || '',
        unitName: item.unitName || '',
        locationId: item.locationId || null,
        stockQuantity: 0,
        quantity: Number(item.quantity) || '',
        unitCost: item.unitCost !== null && item.unitCost !== undefined ? Number(item.unitCost) : null
      }))
    })
    if (!form.items.length) handleAddMaterialRow()
    dialogVisible.value = true
    await Promise.all(
      form.items.map(async (item) => {
        if (!item.materialId || !item.locationId) return
        try {
          const stockRes = await inventoryApi.getMaterialStock(item.materialId, item.locationId)
          item.stockQuantity = Number(stockRes.data?.stockQuantity ?? stockRes.data?.quantity ?? 0)
        } catch {
          item.stockQuantity = 0
        }
      })
    )
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '加载编辑数据失败'))
  }
}

// 查看
const handleView = async (row) => {
  if (!row?.transactionNo) return
  const request = ++viewRequestSequence
  const keepDetail = detailLoadedForSession
  viewDialogVisible.value = true
  viewLoading.value = true
  const source = tableData.value.find(item => item.transactionNo === row.transactionNo)
  try {
    const res = await inventoryApi.getManualTransaction(row.transactionNo)
    if (request !== viewRequestSequence || !viewDialogVisible.value) return
    const nextRecord = { ...(source || row), ...res.data, items: res.data?.items || [] }
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'manual_transaction',
      sourceId: nextRecord.id,
      sourceNo: nextRecord.transactionNo,
    })
    if (request !== viewRequestSequence || !viewDialogVisible.value) return
    // axios拦截器已自动解包ResponseHandler格式
    clearManualRecord()
    Object.assign(currentRecord, nextRecord)
    prefetchedManualApproval.value = approvalSnapshot
    setCurrentViewManualTransaction(source || row)
    detailLoadedForSession = true
    if (source) {
      Object.assign(source, currentRecord)
      manualTransactionTableRef.value?.setCurrentRow?.(source)
    }
  } catch (error) {
    if (request !== viewRequestSequence || !viewDialogVisible.value) return
    console.error('获取详情失败:', error)
    ElMessage.error('获取详情失败')
    if (!keepDetail) viewDialogVisible.value = false
  } finally {
    if (request === viewRequestSequence) viewLoading.value = false
  }
}

const clearManualRecord = () => {
  prefetchedManualApproval.value = null
  Object.keys(currentRecord).forEach(key => { delete currentRecord[key] })
  currentRecord.items = []
}
const clearManualDetail = () => {
  prefetchedManualApproval.value = null
  detailLoadedForSession = false
  viewRequestSequence += 1
  viewLoading.value = false
}
watch(viewDialogVisible, visible => { if (!visible) clearManualDetail() }, { flush: 'sync' })
onBeforeUnmount(clearManualDetail)
onDeactivated(() => { viewDialogVisible.value = false; clearManualDetail() })

const handleViewPrevious = () => {
  if (!manualTransactionDetailBusy.value && previousViewManualTransaction.value) handleView(previousViewManualTransaction.value)
}

const handleViewNext = () => {
  if (!manualTransactionDetailBusy.value && nextViewManualTransaction.value) handleView(nextViewManualTransaction.value)
}

const manualTransactionViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewManualTransaction.value,
  hasNext: hasNextViewManualTransaction.value,
  loading: manualTransactionDetailBusy.value,
  previous: handleViewPrevious,
  next: handleViewNext
}))

const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'inventory:manual:delete',
    getKey: row => row.transactionNo, getLabel: row => row.transactionNo,
    canRun: row => canDeleteManualRow(row), execute: row => inventoryApi.deleteManualTransaction(row.transactionNo) },
  { key: 'resubmit', label: '重提财审', type: 'warning', permission: 'inventory:manual:approve',
    getKey: row => row.transactionNo, getLabel: row => row.transactionNo,
    canRun: row => canResubmitManualRow(row),
    execute: row => inventoryApi.approveManualTransaction(row.id, { action: 'approve', remark: '财务驳回后重提审核' }) },
  ...['approve', 'reject'].map(action => ({ key: action, label: action === 'approve' ? '审核通过' : '驳回',
    type: action === 'approve' ? 'success' : 'warning', permission: 'inventory:manual:approve',
    getKey: row => row.transactionNo, getLabel: row => row.transactionNo, canRun: row => row.approvalStatus === 'pending',
    fields: [{ key: 'remark', label: '审核意见', type: 'textarea', required: action === 'reject' }],
    execute: (row, values) => inventoryApi.approveManualTransaction(row.id, { action, remark: values.remark }) }))
]
// 删除
const handleDelete = async (row) => {
  if (!row?.transactionNo || deletingTransaction.value || !canDelete.value) return
  if (!canDeleteManualRow(row)) {
    ElMessage.warning('仅待审核或财务驳回且未入账的单据允许删除')
    return
  }
  const transactionNo = row.transactionNo
  const financeRejected = isFinanceRejectedRow(row)
  deletingTransaction.value = true
  try {
    await ElMessageBox.confirm(
      financeRejected ? '该单据财务过账已被驳回且尚未正式入账，确定要删除吗？' : '确定要删除这个单据吗？',
      financeRejected ? '警告' : '提示',
      {
        confirmButtonText: financeRejected ? '确定删除' : '确定',
        cancelButtonText: '取消',
        type: 'warning',
        distinguishCancelAndClose: true
      }
    )
    await inventoryApi.deleteManualTransaction(transactionNo)
    ElMessage.success('删除成功')
    if (viewDialogVisible.value && currentRecord.transactionNo === transactionNo) viewDialogVisible.value = false
    await loadTableData()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    console.error('删除失败:', error)
    ElMessage.error(getApiErrorMessage(error, '删除失败'))
  } finally {
    deletingTransaction.value = false
  }
}

const handleResubmitFinance = async (row) => {
  if (!canResubmitManualRow(row) || resubmittingTransactionNo.value || approvalSubmitting.value) return
  if (!authStore.hasPermission('inventory:manual:approve')) {
    ElMessage.warning('您没有审核手工出入库单的权限')
    return
  }
  resubmittingTransactionNo.value = row.transactionNo
  try {
    await inventoryApi.approveManualTransaction(row.id, {
      action: 'approve',
      remark: '财务驳回后重提审核'
    })
    ElMessage.success('已重新提交财务过账审核，财务审核通过后正式入账')
    await handleManualApprovalChanged()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '重提财审失败'))
  } finally {
    resubmittingTransactionNo.value = ''
  }
}

const handleManualApprovalChanged = async () => {
  const transactionNo = currentRecord.transactionNo
  await loadTableData()
  if (transactionNo && viewDialogVisible.value && currentRecord.transactionNo === transactionNo) {
    await handleView({ transactionNo })
  }
}

// ==================== 审核相关 ====================

// 打开审核对话框
const handleApprove = (row) => {
  approvalForm.id = row.id
  approvalForm.transactionNo = row.transactionNo
  approvalForm.business_type_code = row.businessTypeCode || row.transactionType
  approvalForm.transactionDate = row.transactionDate
  approvalForm.operator = row.operatorName || row.operator || '未知'
  approvalForm.item_count = row.itemCount
  approvalForm.remark = ''
  approvalDialogVisible.value = true
}

// 审核通过
const handleApproveConfirm = async () => {
  if (approvalSubmitting.value) return
  try {
    approvalSubmitting.value = true
    await inventoryApi.approveManualTransaction(approvalForm.id, {
      action: 'approve',
      remark: approvalForm.remark
    })
    ElMessage.success('业务审批通过，已提交财务过账审核，财务审核通过后正式入账')
    approvalDialogVisible.value = false
    await handleManualApprovalChanged()
  } catch (error) {
    console.error('审核失败:', error)
    ElMessage.error('审核失败: ' + (getApiErrorMessage(error, '未知错误')))
  } finally {
    approvalSubmitting.value = false
  }
}

// 审核驳回
const handleReject = async () => {
  if (approvalSubmitting.value) return
  if (!String(approvalForm.remark || '').trim()) {
    ElMessage.warning('请填写驳回原因')
    return
  }
  try {
    approvalSubmitting.value = true
    await inventoryApi.approveManualTransaction(approvalForm.id, {
      action: 'reject',
      remark: approvalForm.remark
    })
    ElMessage.success('已驳回该单据')
    approvalDialogVisible.value = false
    await handleManualApprovalChanged()
  } catch (error) {
    console.error('驳回失败:', error)
    ElMessage.error('操作失败: ' + (getApiErrorMessage(error, '未知错误')))
  } finally {
    approvalSubmitting.value = false
  }
}

// ==================== 调货相关 ====================
// 调货对话框
const exchangeDialogVisible = ref(false)
const exchangeSubmitting = ref(false)
const manualTransactionDetailBusy = computed(() => viewLoading.value || loading.value ||
  deletingTransaction.value || approvalDialogVisible.value || approvalSubmitting.value ||
  dialogVisible.value || submitting.value || exchangeDialogVisible.value || exchangeSubmitting.value)
const exchangeFormRef = ref(null)

// 调货表单
const exchangeForm = reactive({
  transactionDate: '',
  remark: '',
  return_material_id: null,
  return_location_id: null,
  return_location_name: '',
  return_quantity: '',
  return_unit_cost: null,
  issue_material_id: null,
  issue_location_id: null,
  issue_location_name: '',
  issue_quantity: ''
})

// 调货表单验证规则
const exchangeFormRules = {
  transactionDate: [{ required: true, message: '请选择业务日期', trigger: 'change' }],
  remark: [{ required: true, message: '请输入调货原因', trigger: 'blur' }],
  return_material_id: [{ required: true, message: '请选择退回物料', trigger: 'change' }],
  return_quantity: [
    { required: true, message: '请输入退回数量', trigger: 'blur' },
    { type: 'number', min: 0.01, message: '数量必须大于0', trigger: 'blur' }
  ],
  return_unit_cost: [
    { required: true, message: '请输入退回单位成本', trigger: 'blur' },
    { type: 'number', min: 0.000001, message: '单位成本必须大于0', trigger: 'blur' }
  ],
  issue_material_id: [{ required: true, message: '请选择补发物料', trigger: 'change' }],
  issue_quantity: [
    { required: true, message: '请输入补发数量', trigger: 'blur' },
    { type: 'number', min: 0.01, message: '数量必须大于0', trigger: 'blur' }
  ]
}

// 调货表单是否可以提交
const canSubmitExchange = computed(() => {
  return exchangeForm.return_location_id && exchangeForm.issue_location_id
})

// 退回物料选项
const returnMaterialOptions = ref([])
const returnMaterialLoading = ref(false)

// 补发物料选项
const issueMaterialOptions = ref([])
const issueMaterialLoading = ref(false)

// 搜索退回物料
const searchReturnMaterials = async (query) => {
  if (!query) {
    returnMaterialOptions.value = []
    return
  }
  returnMaterialLoading.value = true
  try {
    const res = await baseDataApi.getMaterials({ keyword: query, page: 1, pageSize: 20 })
    // 使用统一解析器
    returnMaterialOptions.value = parseListData(res, { enableLog: false })
  } catch (error) {
    console.error('搜索物料失败:', error)
    ElMessage.error('搜索物料失败')
  } finally {
    returnMaterialLoading.value = false
  }
}

// 搜索补发物料
const searchIssueMaterials = async (query) => {
  if (!query) {
    issueMaterialOptions.value = []
    return
  }
  issueMaterialLoading.value = true
  try {
    const res = await baseDataApi.getMaterials({ keyword: query, page: 1, pageSize: 20 })
    // 使用统一解析器
    issueMaterialOptions.value = parseListData(res, { enableLog: false })
  } catch (error) {
    console.error('搜索物料失败:', error)
    ElMessage.error('搜索物料失败')
  } finally {
    issueMaterialLoading.value = false
  }
}

const debouncedSearchReturnMaterials = createDebouncedRemoteSearch(searchReturnMaterials)
const debouncedSearchIssueMaterials = createDebouncedRemoteSearch(searchIssueMaterials)

// 提取物料列表已统一使用 parseListData 解析器

// 自动填充仓库信息
const autoFillLocation = (material, formPrefix) => {
  if (material.locationId && material.locationName) {
    exchangeForm[`${formPrefix}_location_id`] = material.locationId
    exchangeForm[`${formPrefix}_location_name`] = material.locationName
  } else if (material.locationId) {
    const location = locations.value.find(l => l.id === material.locationId)
    if (location) {
      exchangeForm[`${formPrefix}_location_id`] = material.locationId
      exchangeForm[`${formPrefix}_location_name`] = location.name
    } else {
      ElMessage.warning('物料未设置默认仓库，请联系管理员')
      exchangeForm[`${formPrefix}_location_id`] = null
      exchangeForm[`${formPrefix}_location_name`] = ''
    }
  } else {
    ElMessage.warning('物料未设置默认仓库，请联系管理员')
    exchangeForm[`${formPrefix}_location_id`] = null
    exchangeForm[`${formPrefix}_location_name`] = ''
  }
}

// 退回物料变化
const handleReturnMaterialChange = (materialId) => {
  const material = returnMaterialOptions.value.find(m => m.id === materialId)
  if (material) {
    autoFillLocation(material, 'return')
  }
}

// 补发物料变化
const handleIssueMaterialChange = (materialId) => {
  const material = issueMaterialOptions.value.find(m => m.id === materialId)
  if (material) {
    autoFillLocation(material, 'issue')
  }
}

// 打开调货对话框
const handleExchange = () => {
  if (submitting.value || exchangeSubmitting.value || !authStore.hasPermission('inventory:manual:create')) return
  Object.assign(exchangeForm, {
    transactionDate: formatLocalDate(new Date()),
    remark: '',
    return_material_id: null,
    return_location_id: null,
    return_location_name: '',
    return_quantity: '',
    return_unit_cost: null,
    issue_material_id: null,
    issue_location_id: null,
    issue_location_name: '',
    issue_quantity: ''
  })
  returnMaterialOptions.value = []
  issueMaterialOptions.value = []
  exchangeDialogVisible.value = true
}

// 提交调货：从校验开始锁定表单，失败时保留原输入。
const handleExchangeSubmit = async () => {
  if (!exchangeFormRef.value || exchangeSubmitting.value || !exchangeDialogVisible.value || !authStore.hasPermission('inventory:manual:create')) return
  exchangeSubmitting.value = true
  try {
    let valid
    try { valid = await exchangeFormRef.value.validate() } catch { return }
    if (valid === false || !exchangeDialogVisible.value) return
    if (!canSubmitExchange.value) {
      ElMessage.error('退回和补发物料必须设置默认仓库，请联系管理员')
      return
    }
    if (['return_quantity', 'issue_quantity', 'return_unit_cost'].some(key => !Number.isFinite(Number(exchangeForm[key])) || Number(exchangeForm[key]) <= 0)) {
      ElMessage.warning('退回数量、补发数量和退回单位成本必须为大于零的有限数值')
      return
    }
    const data = {
      transactionDate: exchangeForm.transactionDate, remark: exchangeForm.remark,
      return_material_id: exchangeForm.return_material_id, return_location_id: exchangeForm.return_location_id,
      return_quantity: Number(exchangeForm.return_quantity), return_unit_cost: Number(exchangeForm.return_unit_cost),
      issue_material_id: exchangeForm.issue_material_id, issue_location_id: exchangeForm.issue_location_id,
      issue_quantity: Number(exchangeForm.issue_quantity)
    }
    const response = await inventoryApi.createExchange(data)
    ElMessage.success(`调货成功！退回单号：${response.data.returnTransactionNo}，补发单号：${response.data.issueTransactionNo}`)
    exchangeDialogVisible.value = false
    loadTableData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '调货失败'))
  } finally {
    exchangeSubmitting.value = false
  }
}

// 提交表单
const handleSubmit = async () => {
  const requiredPerm = dialogType.value === 'create' ? 'inventory:manual:create' : 'inventory:manual:update'
  if (!formRef.value || submitting.value || !dialogVisible.value || !authStore.hasPermission(requiredPerm)) return
  submitting.value = true
  try {
    let valid
    try { valid = await formRef.value.validate() } catch { return }
    if (valid === false || !dialogVisible.value) return
    if (!form.items?.length) {
      ElMessage.warning('请至少添加一条物料明细')
      return
    }
    for (const [index, item] of form.items.entries()) {
      if (!item.materialId || !item.locationId) {
        ElMessage.warning(`第${index + 1}行：请选择物料和仓库`)
        return
      }
      if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0) {
        ElMessage.warning(`第${index + 1}行：请输入大于零的有效数量`)
        return
      }
      if (isInboundForm.value && (!Number.isFinite(Number(item.unitCost)) || Number(item.unitCost) <= 0)) {
        ElMessage.warning(`第${index + 1}行：请输入大于0的真实单位成本`)
        return
      }
    }
    // 确认期间的表单数据和选择保持不变，网络请求使用同一份快照。
    const data = {
      transactionType: form.transactionType, transactionDate: form.transactionDate, remark: form.remark || '',
      items: form.items.map(item => ({ materialId: item.materialId, locationId: item.locationId,
        quantity: Number(item.quantity), unitCost: isInboundForm.value ? Number(item.unitCost) : null }))
    }
    if (!isInboundForm.value) {
      const messages = form.items.flatMap((item, index) => Number(item.quantity) > Number(item.stockQuantity)
        ? [`第${index + 1}行【${item.materialName}】：需要${item.quantity}，库存${item.stockQuantity}`] : [])
      if (messages.length) {
        try {
          await ElMessageBox.confirm(`以下物料库存不足：\n${messages.join('\n')}\n\n是否继续保存？（需审核通过后才会出库）`, '库存不足提示', {
            confirmButtonText: '继续保存', cancelButtonText: '取消', type: 'warning', dangerouslyUseHTMLString: false
          })
        } catch { return }
      }
    }
    if (!dialogVisible.value) return
    if (dialogType.value === 'edit' && form.transactionNo) {
      await inventoryApi.updateManualTransaction(form.transactionNo, data)
      ElMessage.success('更新成功')
    } else {
      await inventoryApi.createManualTransaction(data)
      ElMessage.success('创建成功，等待审核')
    }
    dialogVisible.value = false
    loadTableData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '提交失败'))
  } finally {
    submitting.value = false
  }
}

// 初始化
let activatedOnce = false
const refreshPageData = () => {
  loadBusinessTypes()
  loadLocations()
  loadTableData()
}
onMounted(() => {
  activatedOnce = true
  refreshPageData()
})
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true
    return
  }
  refreshPageData()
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

.manual-transaction-container {
  padding: 20px;
}

/* 修复表格内输入框宽度问题 */
:deep(.el-table .el-autocomplete) {
  width: 100% !important;
}

:deep(.el-table .el-autocomplete .el-input__wrapper) {
  width: 100% !important;
  min-width: 100px;
}

:deep(.el-table .el-autocomplete .el-input__inner) {
  width: 100% !important;
  min-width: 100px;
}

/* 修复表格内 el-input 输入框宽度问题 */
:deep(.el-table .el-input) {
  width: 100% !important;
}

:deep(.el-table .el-input__wrapper) {
  width: 100% !important;
}

:deep(.el-table .el-input__inner) {
  width: 100% !important;
}

/* 修复表格内 el-select 下拉框宽度问题 */
:deep(.el-table .el-select) {
  width: 100% !important;
}

:deep(.el-table .el-select .el-input__wrapper) {
  width: 100% !important;
}

:deep(.el-table .el-select .el-input__inner) {
  width: 100% !important;
}

/* 物料列表样式 */
.materials-list {
  margin-top: 10px;
}

.materials-list :deep(.el-table__header) {
  font-weight: 600;
}

.materials-list :deep(.el-table__empty-text) {
  color: var(--color-text-secondary);
  font-size: 13px;
}

/* 自动完成下拉框样式优化 */
:deep(.el-autocomplete-suggestion) {
  max-width: 500px;
}

:deep(.el-autocomplete-suggestion__wrap) {
  max-height: 300px;
}
</style>
