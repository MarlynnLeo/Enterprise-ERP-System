<!--
/**
 * SalesOutbound.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page outbound-container">
    <!-- 页面标题 -->
    <PageHeader title="销售出库管理" subtitle="管理销售出库单据">
      <template #actions>
<el-button type="primary" :icon="Plus" v-permission="'sales:outbound:create'" @click="showCreateDialog">增加出库单</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :loading="loading"
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchQuery"
            placeholder="物料名称"
            @keyup.enter="handleSearch"
            clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="出库状态">
          <el-select v-model="statusFilter" placeholder="出库状态" clearable @change="handleSearch">
            <el-option
              v-for="item in outboundStatuses"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="日期范围">
          <el-date-picker
            v-model="dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            @change="handleSearch"
            value-format="YYYY-MM-DD"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>
    <!-- 统计卡片 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === ''" @click="resetStatusFilter" @keydown.enter.self.prevent="resetStatusFilter" @keydown.space.self.prevent="resetStatusFilter">
        <div class="stat-value">{{ outboundStats.total }}</div>
        <div class="stat-label">全部出库单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'draft'" @click="setStatusFilter('draft')" @keydown.enter.self.prevent="setStatusFilter('draft')" @keydown.space.self.prevent="setStatusFilter('draft')">
        <div class="stat-value">{{ outboundStats.draft }}</div>
        <div class="stat-label">草稿</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'processing'" @click="setStatusFilter('processing')" @keydown.enter.self.prevent="setStatusFilter('processing')" @keydown.space.self.prevent="setStatusFilter('processing')">
        <div class="stat-value">{{ outboundStats.processing }}</div>
        <div class="stat-label">处理中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'completed'" @click="setStatusFilter('completed')" @keydown.enter.self.prevent="setStatusFilter('completed')" @keydown.space.self.prevent="setStatusFilter('completed')">
        <div class="stat-value">{{ outboundStats.completed }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'cancelled'" @click="setStatusFilter('cancelled')" @keydown.enter.self.prevent="setStatusFilter('cancelled')" @keydown.space.self.prevent="setStatusFilter('cancelled')">
        <div class="stat-value">{{ outboundStats.cancelled }}</div>
        <div class="stat-label">已取消</div>
      </el-card>
    </div>
    <!-- 出库单表格 -->
    <el-card class="data-card journal-card">
      <InventoryBatchApproval
        :selected-rows="selectedApprovalRows"
        source-type="sales_outbound"
        source-no-key="outboundNo"
        :disabled="loading"
        @clear="clearApprovalSelection"
        @changed="handleApprovalChanged"
      />
      <BusinessTable title="销售出库管理" :loading="loading" :batch-actions="batchActions" :batch-refresh="refreshBatchOutbounds"
        ref="approvalTableRef"
        :data="outbounds"
        row-key="id"
        border
        class="table-row-click w-full"
        v-loading="loading"
        @selection-change="handleApprovalSelectionChange"
        @row-open="(row, column, event) => column?.type !== 'selection' && handleTableRowView(row, column, event, () => showDetails(row))">
        <el-table-column v-if="canBatchApprove" type="selection" width="48" fixed="left" :selectable="isApprovalSelectable" />
        <el-table-column prop="outboundNo" label="出库单号" width="150" fixed />
        <el-table-column label="关联订单" width="200">
          <template #default="scope">
            <!-- 判断是否为多订单：检查order_nos是否包含逗号，或者related_orders数组长度大于1 -->
            <div v-if="scope.row.isMultiOrder || (scope.row.orderNos && String(scope.row.orderNos).includes(',')) || (Array.isArray(scope.row.relatedOrders) && scope.row.relatedOrders.length > 1)">
              <el-popover placement="top-start" width="280" trigger="click">
                <template #reference>
                  <el-tag size="small" type="success" class="cursor-pointer">
                    多订单
                  </el-tag>
                </template>
                <div>
                  <div class="font-weight-700 mb-sm">关联订单列表</div>
                  <!-- 优先显示 related_order_details 数组（包含完整订单信息） -->
                  <div v-if="Array.isArray(scope.row.relatedOrderDetails) && scope.row.relatedOrderDetails.length > 0">
                    <div v-for="(order, index) in scope.row.relatedOrderDetails" :key="index" class="cell-ellipsis-mb">
                      <strong>{{ order.orderNo }}</strong>
                      <span v-if="order.customerName" class="text-regular ml-sm">{{ order.customerName }}</span>
                    </div>
                  </div>

                  <!-- 其次显示 order_nos 字符串拆分 -->
                  <div v-else-if="scope.row.orderNos && typeof scope.row.orderNos === 'string'">
                    <div v-for="(no, index) in scope.row.orderNos.split(',')" :key="index" class="cell-ellipsis-mb">
                      <strong>{{ no.trim() }}</strong>
                    </div>
                  </div>

                  <!-- 显示单个 order_no -->
                  <div v-else-if="scope.row.orderNo">
                    <div class="mb-xs">
                      <strong>{{ scope.row.orderNo }}</strong>
                    </div>
                  </div>

                  <!-- 如果都没有，显示提示信息 -->
                  <div v-else>
                    <div class="text-muted text-sm">
                      暂无订单详情
                    </div>
                  </div>
                </div>
              </el-popover>
            </div>
            <div v-else-if="scope.row.orderNo || scope.row.orderNos" class="text-primary nowrap cell-ellipsis">
              <i class="el-icon-document"></i>
              <span :title="scope.row.orderNo || scope.row.orderNos">{{ scope.row.orderNo || scope.row.orderNos }}</span>
            </div>
            <div v-else class="text-gray-500">
              无关联订单
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="customerName" label="客户名称" min-width="200" />
        <el-table-column prop="contractCode" label="合同编码" width="450" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.contractCode || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="deliveryDate" label="出库日期" width="120">
          <template #default="scope">
            {{ formatDate(scope.row.deliveryDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">{{ getStatusText(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">

            <el-button
              v-if="scope.row.status === 'draft'"
              size="small"
              type="primary"
              @click="showEditDialog(scope.row)"
              v-permission="'sales:outbound:update'"
            >
              编辑
            </el-button>
            <el-button
              v-if="scope.row.status === 'draft'"
              size="small"
              type="danger"
              :loading="deleteLoadingId === scope.row.id"
              :disabled="deleteLoadingId !== null && deleteLoadingId !== scope.row.id"
              @click="handleDelete(scope.row)"
              v-permission="'sales:outbound:delete'">
              删除
            </el-button>
            <el-button
              v-if="scope.row.status === 'draft'"
              size="small"
              type="primary"
              v-permission="'sales:outbound:update'"
              :disabled="statusUpdating"
              @click="handleStatusChange(scope.row, 'processing')"
            >
              开始处理
            </el-button>
            <el-button
              v-if="scope.row.status === 'processing'"
              size="small"
              type="primary"
              v-permission="'sales:outbound:update'"
              :disabled="statusUpdating"
              @click="handleStatusChange(scope.row, 'completed')"
            >
              完成
            </el-button>
            <el-button
              v-if="canResubmitOutbound(scope.row)"
              v-permission="'sales:outbound:update'"
              size="small" type="warning" :loading="statusUpdating"
              @click="handleStatusChange(scope.row, 'completed')"
            >重新提交出库审核</el-button>
            <el-button
              v-if="['draft', 'processing'].includes(scope.row.status)"
              size="small"
              type="warning"
              v-permission="'sales:outbound:update'"
              :disabled="statusUpdating"
              @click="handleStatusChange(scope.row, 'cancelled')"
            >
              取消
            </el-button>
            <el-button
              v-if="scope.row.status === 'completed'"
              size="small"
              type="success"
              @click="printOutbound(scope.row)"
            >
              打印
            </el-button>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="outboundPagination.current"
          v-model:page-size="outboundPagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="outboundPagination.total"
          @size-change="handleOutboundSizeChange"
          @current-change="handleOutboundPageChange"
        >
        </el-pagination>
      </div>
    </el-card>
    <!-- 出库单详情对话框 -->
    <AppDialog
      v-model="detailsVisible"
      title="出库单详情"
      mode="view"
      content-width="wide"
      width="880px"
      :detail-navigation="salesOutboundViewNavigation"
      :detail-source="approvalTableRef"
      :detail-record="currentOutbound"
      :detail-loading="detailsLoading || statusUpdating"
    >
      <div :aria-busy="detailsLoading" class="min-h-form">
      <div v-if="currentOutbound" class="outbound-detail-content">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="出库单号">{{ currentOutbound.outboundNo }}</el-descriptions-item>
          <el-descriptions-item label="关联订单号">{{ currentOutbound.orderNos || currentOutbound.orderNo || '-' }}</el-descriptions-item>
          <el-descriptions-item label="客户名称">{{ currentOutbound.customerName }}</el-descriptions-item>
          <el-descriptions-item label="合同编码">{{ currentOutbound.contractCode || '-' }}</el-descriptions-item>
          <el-descriptions-item label="出库日期">{{ formatDate(currentOutbound.deliveryDate) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(currentOutbound.status)">{{ getStatusText(currentOutbound.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="创建时间" :span="2">{{ formatDate(currentOutbound.createdAt) }}</el-descriptions-item>
        </el-descriptions>

        <InventoryApprovalPanel
          v-if="currentOutbound?.id || currentOutbound?.outboundNo"
          source-type="sales_outbound"
          :active="detailsVisible && !detailsLoading"
          :source-id="currentOutbound.id"
          :source-no="currentOutbound.outboundNo"
          :prefetched="prefetchedOutboundApproval"
          @changed="handleApprovalChanged"
        />

        <el-divider>出库明细</el-divider>

        <el-table :data="currentOutbound.items || []" class="w-full" border stripe table-layout="fixed">
          <el-table-column type="index" label="序号" width="55" align="center" />
          <el-table-column label="物料编码" width="120" show-overflow-tooltip>
            <template #default="{ row }">
              <span class="font-medium">{{ row.materialCode || row.productCode || row.code || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="物料名称" width="160" show-overflow-tooltip>
            <template #default="{ row }">
              <span>{{ row.materialName || row.productName || row.name || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="规格" min-width="220" show-overflow-tooltip>
            <template #default="{ row }">
              <span>{{ row.specification || row.specs || row.productSpecs || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="出库数量" width="95" align="right" header-align="right">
            <template #default="{ row }">
              <span class="font-bold text-primary">{{ row.quantity != null ? row.quantity : '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="单位" width="70" align="center">
            <template #default="{ row }">
              <span>{{ row.unitName || row.unit || row.unit_name || '-' }}</span>
            </template>
          </el-table-column>
        </el-table>
      </div>
      </div>
      <template #footer>
        <el-button @click="detailsVisible = false">关闭</el-button>
      </template>
    </AppDialog>
    <!-- 创建/编辑出库单对话框 -->
    <AppDialog :loading="dialogLoading"
      v-model="dialogVisible"
      :title="dialogType === 'create' ? '创建出库单' : '编辑出库单'"
      mode="form"
      wide
    >
      <div :aria-busy="dialogLoading" class="min-h-form">
      <el-form :model="outboundForm" ref="outboundFormRef" :rules="rules" label-width="100px">
        <el-form-item label="关联订单">
          <div class="multi-order-container">
            <el-select
              v-model="selectedOrderId"
              placeholder="选择订单后自动添加（支持搜索订单号/客户名称/合同编码）"
              @change="handleAddOrder"
              filterable
              class="w-full"
              clearable
            >
              <el-option
                v-for="order in availableOrders"
                :key="order.id"
                :label="`${order.orderNo} - ${order.customer || ''} ${order.contractCode ? '- ' + order.contractCode : ''} (${getOrderStatusText(order.status)})`"
                :value="order.id"
              />
            </el-select>
          </div>
          <!-- 显示已关联的订单 -->
          <div v-if="outboundForm.relatedOrders.length > 0" class="mt-10 w-full">
            <el-tag
              v-for="order in outboundForm.relatedOrders"
              :key="order.id"
              type="primary"
              effect="plain"
              class="mr-sm mb-5"
            >
              {{ order.orderNo }}
              <span v-if="order.customer">({{ order.customer }})</span>
            </el-tag>
          </div>
        </el-form-item>
        <el-form-item label="客户信息" prop="customerId">
          <div class="flex-gap">
            <el-select
              v-model="outboundForm.customerId"
              placeholder="请输入客户名称或编码进行搜索"
              filterable
              remote
              :remote-method="debouncedSearchCustomers"
              :loading="customerLoading"
              class="flex-1"
              @change="handleCustomerChange"
              clearable
            >
              <el-option
                v-for="customer in customerOptions"
                :key="customer.id"
                :label="`${customer.name}${customer.code ? ' (' + customer.code + ')' : ''}`"
                :value="customer.id"
              >
                <span class="option-code">{{ customer.name }}</span>
                <span v-if="customer.code" class="option-name">{{ customer.code }}</span>
              </el-option>
            </el-select>
            <el-button type="primary" @click="openCustomerProductsDialog" :disabled="!outboundForm.customerId">
              查询产品
            </el-button>
          </div>
        </el-form-item>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="联系人">
              <el-input v-model="outboundForm.contact" placeholder="联系人" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="联系电话">
              <el-input v-model="outboundForm.phone" placeholder="联系电话" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="收货地址">
          <el-input v-model="outboundForm.address" placeholder="收货地址" type="textarea" :rows="2" />
        </el-form-item>
        <el-form-item label="出库日期" prop="deliveryDate">
          <el-date-picker
            v-model="outboundForm.deliveryDate"
            type="date"
            placeholder="选择出库日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>

        <!-- 出库明细 -->
        <el-form-item label="出库明细">
          <div class="materials-table-container">

            <el-table
              :data="outboundForm.items"
              border
              class="w-full"
              table-layout="fixed"
              :header-cell-style="{ background: 'var(--color-bg-hover)', color: 'var(--color-text-regular)' }"
              empty-text="请选择订单或客户产品，添加待发货明细"
            >
              <el-table-column type="selection" width="55" />
              <el-table-column label="来源订单" width="130">
                <template #default="{ row }">
                  <div v-if="row.sourceOrders && row.sourceOrders.length > 1">
                    <el-popover placement="top" width="300" trigger="hover">
                      <template #reference>
                        <el-tag size="small" type="success">
                          {{ row.sourceOrders.length }}个订单
                        </el-tag>
                      </template>
                      <div>
                        <div v-for="source in row.sourceOrders" :key="source.id" class="mb-xs">
                          <strong>{{ source.orderNo }}</strong>: {{ source.quantity }}个
                        </div>
                      </div>
                    </el-popover>
                  </div>
                  <div v-else>
                    {{ row.orderNo }}
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="物料编码" min-width="130" show-overflow-tooltip>
                <template #default="{ row }">
                  <span>{{ row.materialCode || row.productCode || row.code || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="物料名称" min-width="160" show-overflow-tooltip>
                <template #default="{ row }">
                  <span>{{ row.productName || row.materialName || row.name || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="规格" min-width="140" show-overflow-tooltip>
                <template #default="{ row }">
                  <span>{{ row.specification || row.specs || row.productSpecs || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="订单总量" width="90">
                <template #default="{ row }">
                  <div>
                    <span class="text-primary font-weight-700">{{ row.orderQuantity || row.quantity }}</span>
                    <div v-if="row.sourceOrders && row.sourceOrders.length > 1" class="meta-xs">
                      合并{{ row.sourceOrders.length }}单
                    </div>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="已发货" width="80">
                <template #default="{ row }">
                  <span class="text-warning font-weight-700">{{ row.shippedQuantity || 0 }}</span>
                </template>
              </el-table-column>
              <el-table-column label="剩余" width="80">
                <template #default="{ row }">
                  <span class="text-danger font-weight-700">{{ row.remainingQuantity || row.quantity }}</span>
                </template>
              </el-table-column>
              <el-table-column label="发货数量" width="120">
                <template #default="{ row, $index }">
                  <el-input
                    v-model="row.quantity"
                    size="small"
                    @blur="validateQuantity(row, $index)"
                    @input="validateQuantity(row, $index)"
                    placeholder="数量"
                  />
                </template>
              </el-table-column>
              <el-table-column label="单位" width="70" align="center">
                <template #default="{ row }">
                  <span>{{ row.unitName || row.unit || row.unit_name || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="库存" width="80">
                <template #default="{ row }">
                  <span :class="row.stockQuantity == null ? '' : row.stockQuantity > 0 ? 'text-stock-ok' : 'text-stock-low'">
                    {{ row.stockQuantity ?? '-' }}
                  </span>
                </template>
              </el-table-column>
              <el-table-column label="操作" min-width="100" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
                <template #default="{ $index }">
                  <el-button
                    type="danger"
                    size="small"
                    @click="removeItem($index)"

                    v-permission="dialogType === 'create' ? 'sales:outbound:create' : 'sales:outbound:update'">
                    删除
                  </el-button>
                </template>
              </el-table-column>
            </el-table>

          </div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input type="textarea" v-model="outboundForm.remarks" />
        </el-form-item>
      </el-form>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button type="primary" v-permission="dialogType === 'create' ? 'sales:outbound:create' : 'sales:outbound:update'" :loading="submittingOutbound || validatingOutbound" @click="submitOutbound">确认</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 客户产品查询对话框 -->
    <AppDialog
      v-model="customerProductsDialogVisible"
      :loading="customerProductsLoading"
      title="客户产品查询"
      mode="form"
      wide
    >
      <div v-if="currentCustomer">
        <el-alert
          :title="`正在查询客户：${currentCustomer.name} 的所有订单产品`"
          type="info"
          :closable="false"
          show-icon
          class="mb-15"
        />

        <!-- 搜索区域 -->
        <el-card class="search-card mb-15">
          <el-form :inline="true" class="search-form">
            <el-form-item label="搜索">
              <el-input
                v-model="productSearchQuery"
                placeholder="请输入合同编码、产品编码或产品规格进行搜索"
                @keyup.enter="searchCustomerProducts"
                @clear="searchCustomerProducts"
                clearable
              >
                <template #append>
                  <el-button @click="searchCustomerProducts" :loading="customerProductsLoading" aria-label="搜索客户产品">
                    <el-icon><Search /></el-icon>
                  </el-button>
                </template>
              </el-input>
            </el-form-item>
            <el-form-item>
              <el-button @click="resetProductSearch">
                <el-icon><Refresh /></el-icon> 重置
              </el-button>
            </el-form-item>
          </el-form>
        </el-card>

        <el-table
          :data="customerProducts"
          data-no-auto-sort
          border
          class="w-full"
          :aria-busy="customerProductsLoading"
          :header-cell-style="{ background: 'var(--color-bg-hover)', color: 'var(--color-text-regular)' }"
          @selection-change="handleProductSelectionChange"
        >
          <el-table-column type="selection" width="55" />
          <el-table-column label="订单号" width="130">
            <template #default="{ row }">
              <span :title="row.orderNos || row.orderNo">
                {{ (row.orderNos || row.orderNo || '').length > 12 ?
                    (row.orderNos || row.orderNo || '').substring(0, 12) + '...' :
                    (row.orderNos || row.orderNo || '') }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="合同编码" width="120">
            <template #default="{ row }">
              <span :title="row.contractCodes || ''">
                {{ (row.contractCodes || '').length > 10 ?
                    (row.contractCodes || '').substring(0, 10) + '...' :
                    (row.contractCodes || '') }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="物料编码" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">
              <span>{{ row.materialCode || row.productCode || row.code || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="物料名称" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">
              <span>{{ row.materialName || row.productName || row.name || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="规格" min-width="120" show-overflow-tooltip>
            <template #default="{ row }">
              <span>{{ row.specification || row.specs || row.productSpecs || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="remainingQuantity" label="剩余数量" width="100">
            <template #default="{ row }">
              <el-tag type="warning" v-if="row.remainingQuantity > 0">{{ row.remainingQuantity }}</el-tag>
              <el-tag type="success" v-else>已完成</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="stockQuantity" label="库存数量" width="100">
            <template #default="{ row }">
              <el-tag :type="row.stockQuantity >= row.remainingQuantity ? 'success' : 'danger'">
                {{ Number(row.stockQuantity || 0).toFixed(1) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="单位" width="80" align="center">
            <template #default="{ row }">
              <span>{{ row.unitName || row.unit || row.unit_name || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="发货数量" width="90">
            <template #default="{ row }">
              <el-input
                v-model="row.selectedQuantity"
                size="small"
                @blur="validateSelectedQuantity(row)"
                @input="validateSelectedQuantity(row)"
                placeholder="0"
              />
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="customerProductsDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="addSelectedProductsToOutbound" :disabled="selectedProducts.length === 0">
            添加选中产品 ({{ selectedProducts.length }})
          </el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { useDialogFormSession } from '@/composables/useDialogFormSession'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { parseListData, parseResponseData } from '@/utils/responseParser';
import { formatDate } from '@/utils/helpers/dateUtils'
import dayjs from 'dayjs'
import { ref, computed, onMounted, watch, onBeforeUnmount, onDeactivated } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { useAuthStore } from '@/stores/auth'
import { canMaintainMaterialPrices, MASKED_PRICE } from '@/utils/priceVisibility'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { salesApi, inventoryApi } from '@/api'
import { usePaginatedFetching, useFormSubmit } from '@/composables/useDataFetching'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import printService from '@/services/printService'
import { Search, Refresh, Plus } from '@element-plus/icons-vue'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue'
import InventoryBatchApproval from '@/components/inventory/InventoryBatchApproval.vue'
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader'
const authStore = useAuthStore()
let detailRequestSequence = 0
let detailLoadedForSession = false
const pageRequests = usePageRequestScope({
  onResume: () => { void Promise.allSettled([fetchOrders(), fetchStats()]) }
})
const canResubmitOutbound = row => Boolean(row?.id) && authStore.hasPermission('sales:outbound:update') &&
  row.status === 'completed' && row.financeStatus === 'rejected' && [true, 1].includes(row.canResubmitInventory)
const refreshBatchOutbounds = () => Promise.all([fetchOutbounds(), fetchStats()])
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'sales:outbound:delete',
    canRun: row => row.status === 'draft', execute: row => salesApi.deleteOutbound(row.id) },
  ...[
    { key: 'process', label: '开始处理', status: 'processing', states: ['draft'] },
    { key: 'complete', label: '完成出库', status: 'completed', states: ['processing'] },
    { key: 'cancel', label: '取消', status: 'cancelled', states: ['draft', 'processing'], type: 'warning' }
  ].map(action => ({ ...action, type: action.type || 'primary', permission: 'sales:outbound:update',
    canRun: row => action.states.includes(row.status), execute: row => salesApi.updateOutbound(row.id, { status: action.status }) })),
  { key: 'resubmit', label: '重新提交出库审核', type: 'warning', permission: 'sales:outbound:update',
    canRun: canResubmitOutbound, execute: row => salesApi.updateOutbound(row.id, { status: 'completed' }) }
]
import { getCommonStatusText } from '@/constants/systemConstants'
import { getApiErrorMessage } from '@/utils/errorHandler'
// 状态变量
const approvalTableRef = ref(null)
const selectedApprovalRows = ref([])
const canBatchApprove = computed(() => authStore.canViewInventoryApproval && authStore.canApproveInventoryApproval)
const isApprovalSelectable = row => Boolean(
  canBatchApprove.value && !loading.value && row?.id && row.status === 'completed' &&
  (!row.financeStatus || row.financeStatus === 'pending')
)
const clearApprovalSelection = () => {
  selectedApprovalRows.value = []
  approvalTableRef.value?.clearSelection?.()
}
const handleApprovalSelectionChange = rows => {
  selectedApprovalRows.value = rows.filter(isApprovalSelectable)
}
const orders = ref([])
const deleteLoadingId = ref(null)
const searchQuery = ref('')
const statusFilter = ref('')
const dateRange = ref([])
const dialogVisible = ref(false)
const dialogLoading = ref(false)
const outboundEditor = useDialogLoadSession(dialogVisible, dialogLoading)
onDeactivated(() => { dialogVisible.value = false; outboundEditor.invalidate() })
const detailsVisible = ref(false)
const detailsLoading = ref(false)
const dialogType = ref('create')
const outboundFormRef = ref(null)
const currentOutbound = ref(null)
const prefetchedOutboundApproval = ref(null)
// 客户产品查询相关
const customerProductsDialogVisible = ref(false)
const customerProductsLoading = ref(false)
const customerProducts = ref([])
const selectedProducts = ref([])
const currentCustomer = ref(null)
const productSearchQuery = ref('')
// 客户搜索相关
const customerOptions = ref([])
const customerLoading = ref(false)
// 表单数据
const outboundForm = ref({
  orderId: '',
  customerId: '',
  customerName: '',
  contact: '',
  phone: '',
  address: '',
  deliveryDate: '',
  status: 'draft',
  items: [],
  remarks: '',
  relatedOrders: [] // 新增：关联的多个订单
})
// 多订单相关变量
const selectedOrderId = ref('')
// 表单验证规则
const rules = {
  customerId: [
    { required: true, message: '请选择客户', trigger: 'change' }
  ],
  deliveryDate: [
    { required: true, message: '请选择出库日期', trigger: 'change' }
  ]
}
// 出库单统计数据
const outboundStats = ref({
  total: 0,
  draft: 0,
  processing: 0,
  completed: 0,
  cancelled: 0
})
import { getSalesStatusText, getSalesStatusColor } from '@/constants/systemConstants'
// 状态映射
// 获取状态文本和颜色
const getStatusText = (status) => getSalesStatusText(status)
const getStatusType = (status) => getSalesStatusColor(status)
// 状态过滤选项（仅用于搜索过滤）
const outboundStatuses = [
  { value: 'draft', label: getSalesStatusText('draft') },
  { value: 'processing', label: getSalesStatusText('processing') },
  { value: 'completed', label: getSalesStatusText('completed') },
  { value: 'cancelled', label: getSalesStatusText('cancelled') }
]
// 已在上面使用统一常量定义了状态映射函数，删除重复定义
// 格式化日期
// formatDate: 使用公共实现
// 获取全量出库单统计数据
const fetchStats = async () => {
  const current = pageRequests.start('statistics')
  if (!current()) return
  try {
    const response = await salesApi.getOutboundStats();
    if (!current()) return
    const stats = parseResponseData(response, {});
    outboundStats.value = {
      total: Number(stats.total) || 0,
      draft: Number(stats.draft) || 0,
      processing: Number(stats.processing) || 0,
      completed: Number(stats.completed) || 0,
      cancelled: Number(stats.cancelled) || 0
    };
  } catch (error) {
    if (!current()) return
    console.error('获取出库单统计数据失败:', error);
    ElMessage.error(getApiErrorMessage(error, '获取出库单统计数据失败'));
  }
}
// 使用统一的分页数据获取Hook
const {
  loading,
  data: outbounds,
  pagination: outboundPagination,
  fetchData: fetchOutbounds,
  handlePageChange: handleOutboundPageChange,
  handleSizeChange: handleOutboundSizeChange
} = usePaginatedFetching(
  async (params) => {
    clearApprovalSelection()
    // 构建搜索参数
    const searchParams = {
      search: searchQuery.value,
      status: statusFilter.value
    }
    // 添加日期范围参数
    if (dateRange.value?.length === 2) {
      searchParams.startDate = dayjs(dateRange.value[0]).format('YYYY-MM-DD')
      searchParams.endDate = dayjs(dateRange.value[1]).format('YYYY-MM-DD')
    }
    const response = await salesApi.getOutbounds({ ...searchParams, ...params });
    // 使用统一解析器
    const data = parseListData(response, { enableLog: false });
    // 统计数据由 fetchStats 独立获取全量数据
    // 直接返回响应，让 usePaginatedFetching 处理数据结构
    return {
      ...response,
      data: {
        items: data,
        total: response.data?.total || data.length,
        statusStats: response.data?.statusStats
      }
    };
  },
  {
    pageSize: getThemeDefaultPageSize(10),
    immediate: true
  }
);
watch([searchQuery, statusFilter, dateRange], clearApprovalSelection, { deep: true, flush: 'sync' })
watch(outbounds, clearApprovalSelection, { flush: 'sync' })
watch(canBatchApprove, allowed => { if (!allowed) clearApprovalSelection() }, { flush: 'sync' })
const {
  previousItem: previousViewOutbound,
  nextItem: nextViewOutbound,
  hasPrevious: hasPreviousViewOutbound,
  hasNext: hasNextViewOutbound,
  setCurrentItem: setCurrentViewOutbound
} = useListDetailNavigation(outbounds)
// 搜索方法
const handleSearch = () => {
  outboundPagination.current = 1
  fetchOutbounds()
}
// 重置搜索方法
const resetSearch = () => {
  searchQuery.value = ''
  statusFilter.value = ''
  dateRange.value = []
  outboundPagination.current = 1
  fetchOutbounds()
}
// 获取订单列表
const fetchOrders = async () => {
  const current = pageRequests.start('orders')
  if (!current()) return
  try {
    // 获取可以发货的订单（包括已确认、生产中、可发货等状态）
    const response = await salesApi.getOrders({
      pageSize: 200,
      allYears: true
    }, { headers: { 'X-Data-Year': 'all' } })
    if (!current()) return
    // 使用统一解析器
    const allOrders = parseListData(response, { enableLog: false })
    // 过滤出可发货的订单
    const shippableStatuses = ['confirmed', 'in_production', 'ready_to_ship', 'partial_shipped']
    const filteredOrders = allOrders.filter(order =>
      shippableStatuses.includes(order.status) || !order.status
    )

    orders.value = filteredOrders
  } catch (error) {
    if (!current()) return
    console.error('获取订单列表失败:', error)
    orders.value = []
  }
}
onMounted(() => { void Promise.allSettled([fetchOrders(), fetchStats()]) })
// 查看详情
const showDetails = async (row) => {
  if (!row?.id || !authStore.hasPermission('sales:outbound:view')) return
  const request = ++detailRequestSequence
  const keepDetail = detailLoadedForSession
  detailsVisible.value = true
  detailsLoading.value = true

  try {
    const response = await salesApi.getOutbound(row.id)
    if (request !== detailRequestSequence || !detailsVisible.value) return
    const data = parseResponseData(response, null)
    if (!data?.id) throw new Error('出库单详情为空')
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'sales_outbound',
      sourceId: data.id,
      sourceNo: data.outboundNo,
    })
    if (request !== detailRequestSequence || !detailsVisible.value) return
    prefetchedOutboundApproval.value = approvalSnapshot
    currentOutbound.value = { ...data, items: data.items || [] }
    detailLoadedForSession = true
    setCurrentViewOutbound(row)
  } catch {
    if (request !== detailRequestSequence || !detailsVisible.value) return
    ElMessage.error('获取出库单详情失败')
    if (!keepDetail) detailsVisible.value = false
  } finally {
    if (request === detailRequestSequence) detailsLoading.value = false
  }
}

const clearOutboundDetail = () => {
  prefetchedOutboundApproval.value = null
  detailLoadedForSession = false
  detailRequestSequence += 1
  detailsLoading.value = false
}
watch(detailsVisible, visible => { if (!visible) clearOutboundDetail() }, { flush: 'sync' })
onBeforeUnmount(() => { clearApprovalSelection(); clearOutboundDetail() })
onDeactivated(() => { clearApprovalSelection(); detailsVisible.value = false; clearOutboundDetail() })

const refreshOutbound = async (id, context = detailRequestSequence) => {
  await Promise.all([fetchOutbounds(), fetchStats()])
  if (id && detailsVisible.value && context === detailRequestSequence && currentOutbound.value?.id === id) await showDetails({ id })
}
const handleApprovalChanged = () => refreshOutbound(currentOutbound.value?.id)

const handleViewPrevious = () => {
  if (previousViewOutbound.value) showDetails(previousViewOutbound.value)
}

const handleViewNext = () => {
  if (nextViewOutbound.value) showDetails(nextViewOutbound.value)
}

const salesOutboundViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewOutbound.value,
  hasNext: hasNextViewOutbound.value,
  loading: detailsLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}))
// 显示创建对话框
const showCreateDialog = () => {
  outboundEditor.invalidate()
  // 检查是否有可发货状态的订单
  if (orders.value.length === 0) {
    ElMessage.warning('当前没有可发货的订单，请先确认订单状态')
    return
  }

  dialogType.value = 'create'
  outboundForm.value = {
    orderId: '',
    customerId: '',
    customerName: '',
    contact: '',
    phone: '',
    address: '',
    deliveryDate: dayjs().format('YYYY-MM-DD'),
    status: 'draft', // 默认为草稿状态，用户不可修改
    items: [],
    remarks: '',
    relatedOrders: []
  }

  // 重置多订单相关变量
  selectedOrderId.value = ''

  dialogVisible.value = true
}
const fetchOutboundStock = async (items) => {
  const stockInfo = new Map()
  const codes = [...new Set(items.map(item => item.materialCode || item.productCode).filter(Boolean))]
  try {
    for (let offset = 0; offset < codes.length; offset += 100) {
      const response = await inventoryApi.getMaterialsWithStock({ codes: codes.slice(offset, offset + 100).join(',') })
      for (const material of parseResponseData(response, [])) {
        stockInfo.set(Number(material.id || material.materialId), Number(material.stockQuantity ?? material.quantity ?? 0))
      }
    }
  } catch { ElMessage.warning('库存查询失败，请在处理出库前核实库存') }
  return stockInfo
}
// 显示编辑对话框
const showEditDialog = async (row) => {
  dialogType.value = 'edit'
  const session = outboundEditor.begin()
  if (!session) return
  try {
    const response = await salesApi.getOutbound(row.id)
    if (!session.isCurrent()) return
    const data = response.data || response
    const stockInfo = await fetchOutboundStock(data.items || [])
    if (!session.isCurrent()) return
    const details = data.relatedOrderDetails || []
    const relatedOrders = details.length
      ? details.map(order => ({ ...order, id: Number(order.id), customer: order.customerName || data.customerName, customerId: data.customerId }))
      : data.orderId ? [{ id: Number(data.orderId), orderNo: data.orderNo, customer: data.customerName, customerId: data.customerId }] : []
    const items = (data.items || []).map(item => ({
      ...item, materialId: item.materialId || item.productId,
      orderId: item.sourceOrderId || data.orderId, sourceOrderId: item.sourceOrderId || data.orderId,
      orderNo: item.sourceOrderNo || data.orderNo, orderQuantity: Number(item.orderedQuantity ?? item.quantity),
      remainingQuantity: Number(item.remainingQuantity ?? item.quantity),
      shippedQuantity: Number(item.shippedQuantity || 0),
      quantity: Number(item.quantity), unitPrice: item.unitPrice,
      stockQuantity: stockInfo.get(Number(item.materialId || item.productId)),
    }))
    if (data.customerId) {
      customerOptions.value = [{ id: Number(data.customerId), name: data.customerName }]
      currentCustomer.value = { id: Number(data.customerId), name: data.customerName }
    }
    outboundForm.value = {
      id: data.id, orderId: data.orderId, customerId: data.customerId || '',
      customerName: data.customerName, contact: data.contactPerson || '', phone: data.contactPhone || '',
      address: data.deliveryAddress || '', deliveryDate: data.deliveryDate, status: data.status,
      remarks: data.remarks || '', relatedOrders, items,
    }
  } catch (error) {
    if (!session.isCurrent()) return
    ElMessage.error(getApiErrorMessage(error, '获取出库单详情失败'))
    dialogVisible.value = false
  } finally { session.finish() }
}
// 移除明细项
const removeItem = (index) => {
  outboundForm.value.items.splice(index, 1)
}
// 使用统一的表单提交Hook
const {
  submitting: validatingOutbound,
  beginSubmission: beginOutboundSubmission,
  captureSession: captureOutboundSubmission,
} = useDialogFormSession({
  get modelValue() { return dialogVisible.value },
  get editData() { return `${dialogType.value}:${outboundForm.value.id ?? ''}` },
});
const { loading: submittingOutbound, submit: submitOutboundForm } = useFormSubmit(
  async (formData) => {
    if (dialogType.value === 'create') {
      return await salesApi.createOutbound(formData);
    } else {
      return await salesApi.updateOutbound(outboundForm.value.id, formData);
    }
  },
  {
    captureSession: captureOutboundSubmission,
    successMessage: () => dialogType.value === 'create' ? '出库单创建成功' : '出库单更新成功',
    onSuccess: async () => {
      dialogVisible.value = false;
      await Promise.all([fetchOutbounds(), fetchStats()]);
    }
  }
);
// 提交出库单
const submitOutbound = async () => {
  if (!outboundFormRef.value || submittingOutbound.value) return;
  const session = beginOutboundSubmission();
  if (!session) return;
  try {
    const valid = await new Promise((resolve) => {
      outboundFormRef.value.validate((valid) => resolve(valid));
    });
    if (!valid || !session.isCurrent()) return;
    // 过滤掉无效的物料项（数量为0或没有ID的项）
    const validItems = outboundForm.value.items.filter(item =>
      (item.materialId || item.productId) &&
      item.quantity > 0 &&
      !isNaN(item.quantity)
    );
    if (validItems.length === 0) {
      ElMessage.warning('请至少添加一个有效的物料项（数量大于0）');
      return;
    }
    if (outboundForm.value.relatedOrders.length === 0) {
      ElMessage.warning('请至少添加一个关联订单');
      return;
    }
    if (validItems.some(item => !Number.isSafeInteger(Number(item.quantity)))) {
      ElMessage.warning('发货数量必须为正整数');
      return;
    }
    // 同一来源订单的同一物料可能有多行，提交前合计验证。
    const quantityGroups = new Map();
    for (const item of validItems) {
      const sourceId = item.sourceOrderId || item.orderId || outboundForm.value.relatedOrders[0]?.id;
      const key = `${sourceId}:${item.materialId || item.productId}`;
      const group = quantityGroups.get(key) || { quantity: 0, remaining: Number(item.remainingQuantity ?? item.orderQuantity), code: item.materialCode };
      group.quantity += Number(item.quantity);
      quantityGroups.set(key, group);
    }
    const excessiveGroups = [...quantityGroups.values()].filter(group => group.quantity > group.remaining);
    if (excessiveGroups.length > 0) {
      ElMessage.warning(
        `同一订单物料的发货合计超过剩余数量：${excessiveGroups.map(group => group.code).join(', ')}`
      );
      return;
    }
    // 构建提交数据（仅 camel，与 salesOutboundMap.fromApi 对齐）
    const canUpdatePrice =
      typeof authStore?.hasPermission === 'function' &&
      canMaintainMaterialPrices((code) => authStore.hasPermission(code));
    const submitData = {
      deliveryDate: outboundForm.value.deliveryDate,
      orderId:
        outboundForm.value.relatedOrders.length === 1
          ? outboundForm.value.relatedOrders[0].id
          : null,
      relatedOrders: outboundForm.value.relatedOrders.map((order) => order.id),
      isMultiOrder: outboundForm.value.relatedOrders.length > 1,
      status: outboundForm.value.status || 'draft',
      remarks: outboundForm.value.remarks || '',
      items: validItems.map((item) => {
        const hasEditablePrice =
          canUpdatePrice &&
          item.unitPrice !== MASKED_PRICE &&
          item.unitPrice !== null &&
          item.unitPrice !== undefined &&
          item.unitPrice !== '' &&
          Number.isFinite(Number(item.unitPrice));
        return {
          productId: item.productId || item.materialId,
          materialId: item.materialId || item.productId,
          unitId: item.unitId,
          quantity: item.quantity,
          ...(hasEditablePrice ? { unitPrice: Number(item.unitPrice) } : {}),
          remarks: item.remarks || '',
          sourceOrderId: item.sourceOrderId || item.orderId || (outboundForm.value.relatedOrders.length === 1 ? outboundForm.value.relatedOrders[0].id : null),
          sourceOrderNo: item.orderNo
        };
      })
    };
    await submitOutboundForm(submitData);
  } catch {
    /* Validation displays field errors; the shared submit handler reports write failures. */
  } finally {
    session.finish();
  }
};
// 处理删除
const handleDelete = (row) => {
  if (deleteLoadingId.value !== null) return
  ElMessageBox.confirm('确定要删除该出库单吗？', '提示', {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    type: 'warning'
  }).then(async () => {
    deleteLoadingId.value = row.id
    try {
      await salesApi.deleteOutbound(row.id)
      ElMessage.success('删除成功')
      await Promise.all([fetchOutbounds(), fetchStats()])
    } catch {
      ElMessage.error('删除出库单失败')
    } finally {
      deleteLoadingId.value = null
    }
  }).catch(() => {})
}
// 验证发货数量
const validateQuantity = (row, _index) => {
  // 确保数量是有效数字
  if (isNaN(row.quantity) || row.quantity < 0) {
    ElMessage.warning('发货数量必须是有效的正数')
    row.quantity = 0
    return
  }

  // 检查是否超过订单数量
  const remaining = row.remainingQuantity ?? row.orderQuantity
  if (row.quantity > remaining) {
    ElMessage.warning(`发货数量不能超过可发货数量 ${remaining}`)
    row.quantity = remaining
  }

  // 检查库存（只在有库存信息时提醒）
  if (row.stockQuantity !== undefined && row.stockQuantity >= 0 && row.quantity > row.stockQuantity) {
    ElMessage.warning(`${row.materialCode} 库存不足，当前库存：${row.stockQuantity}，建议检查库存后再发货`)
  }
}
// 获取订单状态文本
const getOrderStatusText = (status) => getCommonStatusText(status) || "未知"
// 多订单管理方法
const handleAddOrder = () => {
  // 选择订单后自动添加，提升操作便利性
  if (selectedOrderId.value) {
    addOrderToOutbound()
  }
}
const addOrderToOutbound = async () => {
  const orderId = Number(selectedOrderId.value)
  if (!orderId) return ElMessage.warning('请先选择要添加的订单')
  if (outboundForm.value.relatedOrders.some(order => Number(order.id) === orderId)) return ElMessage.warning('该订单已经添加过了')
  try {
    const response = await salesApi.getOrderUnshippedItems(orderId)
    const order = response.data || response
    if (!Array.isArray(order.items)) throw new Error('订单物料响应格式异常')
    if (!order.items.length) return ElMessage.warning(`订单 ${order.orderNo} 已无待发货物料`)
    if (outboundForm.value.relatedOrders.some(source => Number(source.customerId) !== Number(order.customerId))) {
      return ElMessage.warning('同一出库单只能选择同一客户的订单')
    }
    const stockInfo = await fetchOutboundStock(order.items)
    const lines = order.items.map(item => ({
      materialId: item.materialId, productId: item.materialId, materialCode: item.materialCode, productName: item.materialName,
      specification: item.specification, unitName: item.unitName, unitId: item.unitId,
      orderQuantity: Number(item.orderedQuantity), shippedQuantity: Number(item.shippedQuantity || 0),
      remainingQuantity: Number(item.remainingQuantity), quantity: Number(item.remainingQuantity),
      unitPrice: item.unitPrice, stockQuantity: stockInfo.get(Number(item.materialId)) ?? item.stockQuantity,
      orderId, sourceOrderId: orderId, orderNo: order.orderNo, shippingStatus: item.shippingStatus,
    }))
    outboundForm.value.relatedOrders.push({
      id: orderId, orderNo: order.orderNo, customer: order.customerName, customerId: order.customerId,
      contractCode: order.contractCode || '', contact: order.contactPerson, phone: order.contactPhone, address: order.deliveryAddress,
    })
    outboundForm.value.items.push(...lines)
    outboundForm.value.customerId = Number(order.customerId)
    outboundForm.value.customerName = order.customerName
    outboundForm.value.contact = order.contactPerson || ''
    outboundForm.value.phone = order.contactPhone || ''
    currentCustomer.value = { id: Number(order.customerId), name: order.customerName }
    customerOptions.value = [currentCustomer.value]
    selectedOrderId.value = ''
    ElMessage.success(`已添加订单 ${order.orderNo}，包含 ${lines.length} 个待发货物料`)
  } catch (error) { ElMessage.error(getApiErrorMessage(error, '添加订单失败')) }
}
// 计算属性：获取唯一客户数量
const _uniqueCustomers = computed(() => {
  const customers = new Set()
  outboundForm.value.relatedOrders.forEach(order => {
    if (order.customer) {
      customers.add(order.customer)
    }
  })
  return Array.from(customers)
})
// 可用订单计算属性 - 实现同一客户过滤
const availableOrders = computed(() => {
  if (!orders.value || orders.value.length === 0) {
    return []
  }

  // 如果没有已选择的订单，显示所有订单
  if (outboundForm.value.relatedOrders.length === 0) {
    return orders.value
  }

  // 如果已经选择了订单，只显示同一客户的订单
  const selectedCustomerIds = [...new Set(outboundForm.value.relatedOrders.map(order => order.customerId))]

  // 如果只有一个客户，过滤显示同一客户的订单
  if (selectedCustomerIds.length === 1) {
    const currentCustomerId = selectedCustomerIds[0]
    return orders.value.filter(order =>
      order.customerId === currentCustomerId &&
      !outboundForm.value.relatedOrders.find(relatedOrder => relatedOrder.id === order.id)
    )
  }

  // 如果有多个客户，显示所有未选择的订单
  return orders.value.filter(order =>
    !outboundForm.value.relatedOrders.find(relatedOrder => relatedOrder.id === order.id)
  )
})
// 客户信息显示和过滤相关函数
const _getCustomerDisplayText = () => {
  if (outboundForm.value.relatedOrders.length === 0) {
    return '请先添加订单'
  } else if (outboundForm.value.relatedOrders.length === 1) {
    return outboundForm.value.relatedOrders[0].customer
  } else {
    // 多订单情况，显示客户名称
    const uniqueCustomerNames = [...new Set(outboundForm.value.relatedOrders.map(order => order.customer))]
    if (uniqueCustomerNames.length === 1) {
      return `${uniqueCustomerNames[0]} (${outboundForm.value.relatedOrders.length}个订单)`
    } else {
      return `多客户发货 (${outboundForm.value.relatedOrders.length}个订单)`
    }
  }
}
const _getCurrentCustomerId = () => {
  if (outboundForm.value.relatedOrders.length === 0) {
    return null
  }
  // 检查是否只有一个客户
  const uniqueCustomerIds = [...new Set(outboundForm.value.relatedOrders.map(order => order.customerId))]
  return uniqueCustomerIds.length === 1 ? uniqueCustomerIds[0] : null
}
// 客户搜索相关函数
const searchCustomers = async (query) => {
  if (!query || query.trim().length < 1) {
    customerOptions.value = []
    return
  }

  customerLoading.value = true
  try {
    // 调用客户搜索API，支持客户编码和名称搜索
    const response = await salesApi.getCustomers({
      keyword: query.trim(),
      searchFields: ['name', 'code'], // 同时搜索名称和编码
      limit: 20
    })

    const customers = parseResponseData(response, [])

    // 过滤结果，确保包含搜索关键词
    customerOptions.value = customers.filter(customer => {
      const searchTerm = query.trim().toLowerCase()
      const customerName = (customer.name || '').toLowerCase()
      const customerCode = (customer.code || '').toLowerCase()
      return customerName.includes(searchTerm) || customerCode.includes(searchTerm)
    })
  } catch {
    ElMessage.error('搜索客户失败')
    customerOptions.value = []
  } finally {
    customerLoading.value = false
  }
}
const debouncedSearchCustomers = createDebouncedRemoteSearch(searchCustomers)
const handleCustomerChange = async (customerId) => {
  if (!customerId) {
    outboundForm.value.customerName = ''
    outboundForm.value.contact = ''
    outboundForm.value.phone = ''
    outboundForm.value.address = ''
    currentCustomer.value = null
    return
  }
  try {
    // 先从当前选项中查找
    let selectedCustomer = customerOptions.value.find(c => c.id === customerId)
    // 如果没找到，可能是编辑模式，需要重新获取客户详情
    if (!selectedCustomer) {
      const response = await salesApi.getCustomer(customerId)
      selectedCustomer = parseResponseData(response)
    }
    if (selectedCustomer) {
      outboundForm.value.customerName = selectedCustomer.name || ''
      // 自动读取联系人和联系电话
      outboundForm.value.contact = selectedCustomer.contactPerson || ''
      outboundForm.value.phone = selectedCustomer.contactPhone || ''
      outboundForm.value.address = selectedCustomer.deliveryAddress || ''
      // 设置当前客户信息用于产品查询
      currentCustomer.value = {
        id: selectedCustomer.id,
        name: selectedCustomer.name,
        code: selectedCustomer.code || ''
      }
    }
  } catch {
    ElMessage.error('获取客户详情失败')
  }
}
// 客户产品查询相关函数
const openCustomerProductsDialog = async () => {
  // 检查是否已选择客户
  if (!currentCustomer.value?.id) {
    ElMessage.error('请先选择客户')
    return
  }

  customerProductsDialogVisible.value = true
  await fetchCustomerProducts()
}
const fetchCustomerProducts = async (searchKeyword = '') => {
  if (!currentCustomer.value?.id) {
    ElMessage.error('客户信息不完整')
    return
  }
  customerProductsLoading.value = true
  try {
    // 调用后端API获取客户所有订单的产品明细，支持搜索
    const params = { search: searchKeyword.trim() }
    const response = await salesApi.getCustomerOrderProducts(currentCustomer.value.id, params)
    const products = parseResponseData(response, [])

    // 为每个产品添加选择数量字段，默认为剩余发货数量
    customerProducts.value = products.map(product => ({
      ...product,
      selectedQuantity: Number(product.remainingQuantity) || 0
    }))

    const searchText = searchKeyword ? `（搜索："${searchKeyword}"）` : ''
    ElMessage.success(`获取到 ${products.length} 个产品${searchText}`)
  } catch (error) {
    console.error('获取客户产品失败:', error)
    ElMessage.error('获取客户产品失败: ' + (getApiErrorMessage(error, '未知错误')))
    customerProducts.value = []
  } finally {
    customerProductsLoading.value = false
  }
}
const handleProductSelectionChange = (selection) => {
  selectedProducts.value = selection
}
// 搜索客户产品
const searchCustomerProducts = async () => {
  await fetchCustomerProducts(productSearchQuery.value)
}
// 重置产品搜索
const resetProductSearch = async () => {
  productSearchQuery.value = ''
  await fetchCustomerProducts()
}
const validateSelectedQuantity = (row) => {
  // 确保输入的是整数
  const selectedQty = parseInt(row.selectedQuantity) || 0
  const remainingQty = Number(row.remainingQuantity) || 0
  const stockQty = Number(row.stockQuantity) || 0

  // 如果输入的不是整数，自动转换为整数
  if (row.selectedQuantity !== selectedQty.toString()) {
    row.selectedQuantity = selectedQty
  }

  // 检查是否为负数
  if (selectedQty < 0) {
    row.selectedQuantity = 0
    ElMessage.warning('发货数量不能为负数')
    return
  }

  // 检查是否超过剩余数量
  if (selectedQty > remainingQty) {
    row.selectedQuantity = Math.floor(remainingQty)
    ElMessage.warning(`发货数量不能超过剩余数量 ${Math.floor(remainingQty)}`)
    return
  }

  // 检查是否超过库存数量
  if (selectedQty > stockQty) {
    ElMessage.warning(`发货数量不能超过库存数量 ${stockQty}`)
  }
}
const addSelectedProductsToOutbound = async () => {
  const products = selectedProducts.value.filter(product => Number(product.selectedQuantity) > 0)
  if (!products.length) return ElMessage.warning('请选择产品并填写发货数量')
  const nextItems = outboundForm.value.items.map(item => ({ ...item }))
  const nextOrders = outboundForm.value.relatedOrders.map(order => ({ ...order }))
  for (const product of products) {
    let remaining = Number(product.selectedQuantity)
    if (!Number.isSafeInteger(remaining) || remaining <= 0) return ElMessage.warning('发货数量必须为正整数')
    for (const source of product.orderDetails || []) {
      if (remaining <= 0) break
      const orderId = Number(source.orderId)
      const existing = nextItems.find(item => Number(item.materialId) === Number(product.materialId) && Number(item.sourceOrderId || item.orderId) === orderId)
      const available = Math.max(0, Number(source.remainingQuantity) - Number(existing?.quantity || 0))
      const quantity = Math.min(remaining, available)
      if (!quantity) continue
      if (existing) existing.quantity = Number(existing.quantity) + quantity
      else nextItems.push({
        materialId: product.materialId, productId: product.materialId,
        materialCode: product.materialCode, productName: product.materialName, specification: product.specification,
        orderQuantity: Number(source.orderedQuantity), remainingQuantity: Number(source.remainingQuantity),
        shippedQuantity: Number(source.shippedQuantity || 0), quantity, unitId: product.unitId, unitName: product.unitName,
        unitPrice: source.unitPrice, stockQuantity: product.stockQuantity, sourceOrderId: orderId, orderId, orderNo: source.orderNo,
      })
      if (!nextOrders.some(order => Number(order.id) === orderId)) nextOrders.push({
        id: orderId, orderNo: source.orderNo, customerId: currentCustomer.value.id,
        customer: currentCustomer.value.name, contractCode: source.contractCode || '',
      })
      remaining -= quantity
    }
    if (remaining > 0) return ElMessage.warning(`商品 ${product.materialCode} 可分配数量不足，请扣除出库单内已选数量`)
  }
  outboundForm.value.items = nextItems
  outboundForm.value.relatedOrders = nextOrders
  selectedProducts.value = []
  customerProductsDialogVisible.value = false
  ElMessage.success('产品已按来源订单添加，成交价已保留')
}
// 在出库成功时记录追溯 (已移至后端由 InventoryTraceabilityService 自动接管)
// 修改出库单状态函数
const statusUpdating = ref(false)
const handleStatusChange = async (row, status) => {
  // 防止重复请求
  if (!row?.id || statusUpdating.value || !authStore.hasPermission('sales:outbound:update')) {
    return
  }
  // 检查状态转换的合法性
  const validTransitions = {
    'draft': ['processing', 'cancelled'],
    'processing': ['completed', 'cancelled'],
    'completed': [],
    'cancelled': []
  };
  const retry = status === 'completed' && canResubmitOutbound(row)
  if (!retry && !validTransitions[row.status]?.includes(status)) {
    ElMessage.warning(`当前状态 "${row.status}" 不能转换为 "${status}"`)
    return
  }
  statusUpdating.value = true
  const context = detailRequestSequence
  try {
    if (status === 'cancelled' || retry) {
      try {
        await ElMessageBox.confirm(retry ? '重新提交已驳回的销售出库，等待财务审核？' : '确定要取消此出库单吗？', retry ? '重新提交出库审核' : '确认操作', {
          confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning'
        })
      } catch { return }
    }
    if (!authStore.hasPermission('sales:outbound:update') || (retry ? !canResubmitOutbound(row) : !validTransitions[row.status]?.includes(status))) return
    await salesApi.updateOutbound(row.id, { status })
    for (const record of [row, currentOutbound.value, ...outbounds.value]) {
      if (record?.id !== row.id) continue
      record.status = status
      if (status === 'completed') { record.financeStatus = 'pending'; record.canResubmitInventory = false }
    }
    ElMessage.success(retry ? '已重新提交出库审核' : `出库单状态已更新为${getStatusText(status)}`)
    await refreshOutbound(row.id, context)
  } catch (error) {
    console.error('状态更新失败:', error)
    const errorData = error.response?.data
    const errorMsg = getApiErrorMessage(error, '状态更新失败')

    // 处理库存相关错误
    if (error.response?.status === 400) {
      // 检查是否是库存不足的错误
      if (errorMsg.includes('库存不足') || errorMsg.includes('没有库存记录')) {
        const materialCode = errorData?.materialCode
        const materialName = errorData?.materialName
        const required = errorData?.required
        const available = errorData?.available
        let detailMsg = errorMsg
        if (materialCode && materialName && required !== undefined && available !== undefined) {
          detailMsg = `物料 ${materialCode}(${materialName}) 库存不足！需要数量：${required}，可用库存：${available}`
        } else if (materialCode && materialName && errorMsg.includes('没有库存记录')) {
          detailMsg = `物料 ${materialCode}(${materialName}) 在任何库位都没有库存记录，无法完成出库操作`
        }
        ElMessageBox.alert(detailMsg, '库存不足', {
          confirmButtonText: '确定',
          type: 'warning',
          dangerouslyUseHTMLString: false
        })
      } else {
        ElMessage.error(errorMsg)
      }
    } else {
      ElMessage.error(errorMsg)
    }
  } finally {
    statusUpdating.value = false
  }
}
// 重置状态过滤器
const resetStatusFilter = () => {
  statusFilter.value = ''
  outboundPagination.current = 1
  fetchOutbounds()
}
// 设置状态过滤器
const setStatusFilter = (status) => {
  statusFilter.value = status
  outboundPagination.current = 1
  fetchOutbounds()
}
// 打印出库单
const printOutbound = async (row) => {
  try {
    const response = await salesApi.getOutbound(row.id)
    currentOutbound.value = response.data
    const outbound = currentOutbound.value || {}
    const items = (outbound.items || []).map((item, index) => ({
      index: index + 1,
      product_code: item.productCode || item.materialCode || '',
      product_name: item.productName || item.materialName || '',
      specification: item.specification || item.specs || '-',
      quantity: item.quantity ?? item.actualQuantity ?? 0,
      unit_name: item.unitName || item.unit || '',
      batch_no: item.batchNo || '',
      remark: item.remark || item.remarks || ''
    }))

    const html = await printService.generateByDefaultTemplate('sales', 'sales_outbound', {
      ...outbound,
      delivery_date: formatDate(outbound.deliveryDate) || '',
      contact: outbound.contactPerson || '',
      phone: outbound.contactPhone || '',
      address: outbound.deliveryAddress || '',
      remarks: outbound.remarks || outbound.remark || '',
      print_time: new Date().toLocaleString(),
      items
    })

    printService.previewDocument(html)
    ElMessage.success('销售出库单打印预览已打开')
  } catch (error) {
    ElMessage.error('打印失败: ' + (getApiErrorMessage(error, '未知错误')))
    console.error('打印出库单失败:', error)
  }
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
  gap: var(--spacing-base);
}
.outbound-detail {
  padding: 16px;
}
.materials-table-container {
  margin-bottom: var(--spacing-base);
  width: 100%;
  overflow-x: auto;
}
.add-material {
  margin-top: 10px;
  text-align: right;
}
.mt-4 {
  margin-top: var(--spacing-base);
}
/* 删除打印相关样式 */
@media print {
  .print-dialog {
    box-shadow: none;
    width: 100%;
  }

  .el-button,
  .el-dialog__header,
  .el-dialog__footer {
    display: none !important;
  }

  .el-dialog__body {
    padding: 0 !important;
  }

  .print-content {
    margin: 0;
    padding: 10px;
    box-shadow: none;
  }
}
/* 多订单样式 */
.multi-order-container {
  display: flex;
  align-items: center;
  width: 100%;
}
.related-orders {
  border: 1px dashed var(--color-border-base);
  border-radius: var(--radius-sm);
  padding: 10px;
  background-color: var(--color-bg-hover);
}
.multi-customer-info {
  width: 100%;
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
/* 出库单详情对话框样式 */
.outbound-detail-content {
  padding: 10px 0;
}
.outbound-detail-content :deep(.el-descriptions) {
  background: var(--color-bg-section);
  border-radius: 8px;
  padding: 12px;
}
.outbound-detail-content :deep(.el-descriptions__label) {
  font-weight: 500;
  color: var(--color-text-secondary);
  background: var(--color-bg-hover);
}
.outbound-detail-content :deep(.el-descriptions__content) {
  color: var(--color-text-primary);
}
.outbound-detail-content :deep(.el-divider) {
  margin: 20px 0 16px 0;
}
.outbound-detail-content :deep(.el-table) {
  border-radius: 8px;
  overflow: hidden;
}
.outbound-detail-content :deep(.el-table th) {
  background: var(--color-bg-hover) !important;
  color: var(--color-text-secondary);
  font-weight: 600;
  font-size: 13px;
}
.outbound-detail-content :deep(.el-table td) {
  font-size: 13px;
  color: var(--color-text-regular);
}
</style>
