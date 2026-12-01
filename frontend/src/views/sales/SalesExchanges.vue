<!--
/**
 * SalesExchanges.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page outbound-container">
    <!-- 页面标题 -->
    <PageHeader title="销售换货" subtitle="管理销售换货与处理">
      <template #actions>
<el-button v-permission="'sales:exchanges:create'" type="primary" :icon="Plus" @click="handleCreate">新增换货单</el-button>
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
        <el-form-item label="换货状态">
          <el-select v-model="statusFilter" placeholder="换货状态" clearable @change="handleSearch" class="w-full">
            <el-option
              v-for="item in exchangeStatuses"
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
            value-format="YYYY-MM-DD"
            @change="handleSearch"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>
    <!-- 统计卡片 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.total }}</div>
        <div class="stat-label">全部换货</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.pending }}</div>
        <div class="stat-label">待处理</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.processing }}</div>
        <div class="stat-label">处理中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.completed }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.rejected }}</div>
        <div class="stat-label">已拒绝</div>
      </el-card>
    </div>
    <!-- 换货单表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="销售换货管理" :loading="loading" :batch-actions="batchActions" :batch-refresh="fetchData"
        ref="exchangeTableRef"
        :data="exchangeRecords"
        border
        class="table-row-click w-full"
        v-loading="loading"
        table-layout="fixed"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <el-table-column prop="exchangeNo" label="换货单号" width="150" fixed />
        <el-table-column prop="orderNo" label="原订单号" width="150" />
        <el-table-column prop="customerName" label="客户名称" min-width="150" />
        <el-table-column prop="exchangeDate" label="换货日期" width="120">
          <template #default="scope">
            {{ formatDate(scope.row.exchangeDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="reason" label="换货原因" min-width="150" />
        <el-table-column prop="returnAmount" label="退回金额" width="110">
          <template #default="scope">
            <span class="text-success">{{ formatCurrency(scope.row.returnAmount) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="newAmount" label="换出金额" width="110">
          <template #default="scope">
            <span class="text-primary">{{ formatCurrency(scope.row.newAmount) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="differenceAmount" label="差价" width="110">
          <template #default="scope">
            <span
              class="font-weight-700"
              :class="scope.row.differenceAmount > 0 ? 'amount-positive' : scope.row.differenceAmount < 0 ? 'amount-negative' : 'amount-zero'"
            >
              {{ formatSignedCurrency(scope.row.differenceAmount) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">{{ getStatusText(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">

            <!-- 待处理状态：可以开始处理 -->
            <el-button
              v-if="canResubmitExchange(scope.row)"
              size="small" type="warning" v-permission="'sales:exchanges:update'"
              :loading="statusUpdating"
              @click="handleComplete(scope.row)"
            >重新提交审批</el-button>
            <el-button
              v-if="scope.row.status === 'pending'"
              size="small"
              type="primary"
              v-permission="'sales:exchanges:update'"
              :disabled="statusUpdating"
              @click="handleProcess(scope.row)"
            >
              开始处理
            </el-button>
            <!-- 处理中状态：可以完成或拒绝 -->
            <template v-if="scope.row.status === 'processing'">
              <el-button
                size="small"
                type="success"
                v-permission="'sales:exchanges:update'"
                :disabled="statusUpdating"
                @click="handleComplete(scope.row)"
              >
                完成
              </el-button>
              <el-button
                size="small"
                type="danger"
                v-permission="'sales:exchanges:update'"
                :disabled="statusUpdating"
                @click="handleReject(scope.row)"
              >
                拒绝
              </el-button>
            </template>
            <!-- 已拒绝状态：可以编辑 -->
            <el-button
              v-if="scope.row.status === 'pending'"
              size="small"
              @click="handleEdit(scope.row)"

              v-permission="'sales:exchanges:update'">
              编辑
            </el-button>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(total, 0)"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        >
        </el-pagination>
      </div>
    </el-card>
    <!-- 创建/编辑换货单对话框 -->
    <AppDialog :loading="dialogLoading"
      v-model="dialogVisible"
      :title="dialogTitle"
      mode="form"
      wide
      :before-close="handleDialogClose"
    >
      <div :aria-busy="dialogLoading">
      <el-form
        ref="exchangeFormRef"
        :model="exchangeForm"
        :rules="exchangeRules"
        label-width="120px"
      >
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="原订单号" prop="orderNo">
              <div class="flex-gap-8 w-full">
                <el-input
                  v-model="exchangeForm.orderNo"
                  placeholder="请选择已完成出库的订单"
                  readonly
                  class="flex-1-min0"
                />
                <el-button type="primary" @click="openOrderDialog" class="flex-shrink-0">选择订单</el-button>
                <span v-if="exchangeForm.customerName" class="is-substitute-sm flex-shrink-0">
                  <el-icon><Check /></el-icon>
                </span>
              </div>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="客户名称" prop="customerName">
              <el-input v-model="exchangeForm.customerName" readonly />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="换货日期" prop="exchangeDate">
              <el-date-picker
                v-model="exchangeForm.exchangeDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="选择换货日期"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="联系电话" prop="contactPhone">
              <el-input v-model="exchangeForm.contactPhone" placeholder="请输入联系电话" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20" v-if="selectedOrderInfo">
          <el-col :span="24">
            <el-form-item label="出库信息">
              <el-tag type="success" size="small" class="mr-sm">
                <el-icon><Check /></el-icon> 已完成出库
              </el-tag>
              <span class="text-muted text-sm">
                出库日期：{{ selectedOrderInfo.deliveryDate || '未知' }}
              </span>
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="换货原因" prop="reason">
          <el-input
            v-model="exchangeForm.reason"
            placeholder="请输入换货原因"
          />
        </el-form-item>
        <el-form-item label="退回商品">
          <div class="section-label">
            从已出库的商品中选择需要退回的商品
          </div>
          <el-table :data="exchangeForm.returnItems" border class="w-full">
            <el-table-column prop="productCode" label="产品编码" width="120" />
            <el-table-column prop="productName" label="产品名称" min-width="150" />
            <el-table-column prop="specification" label="规格" min-width="120" />
            <el-table-column prop="originalQuantity" label="可退换数量" width="120" />
            <el-table-column prop="returnQuantity" label="退回数量" width="120">
              <template #default="scope">
                <el-input
                  v-model="scope.row.returnQuantity"
                  placeholder="退回数量"
                />
              </template>
            </el-table-column>
            <el-table-column label="单价" width="100">
              <template #default="scope">
                <span class="text-muted">{{ formatCurrency(scope.row.unitPrice) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="税率" width="80">
              <template #default="scope">{{ Number((Number(scope.row.taxPercent || 0) * 100).toFixed(4)) }}%</template>
            </el-table-column>
            <el-table-column label="含税金额" width="110">
              <template #default="scope">
                <span class="text-success">{{ formatExchangeLineAmount(scope.row.returnQuantity, scope.row.unitPrice, scope.row.taxPercent) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="returnReason" label="退回原因" min-width="150">
              <template #default="scope">
                <el-input
                  v-model="scope.row.returnReason"
                  placeholder="退回原因"
                />
              </template>
            </el-table-column>
            <el-table-column label="操作" min-width="80" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="scope">
                <el-button
                  size="small"
                  type="danger"
                  @click="removeReturnItem(scope.$index)"

                  v-permission="isEdit ? 'sales:exchanges:update' : 'sales:exchanges:create'">
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-form-item>
        <el-form-item label="换出商品">
          <div class="section-label">
            选择要发给客户的新商品
            <el-button type="primary" size="small" @click="openProductDialog" class="ml-10">
              <el-icon><Plus /></el-icon> 添加商品
            </el-button>
          </div>
          <el-table :data="exchangeForm.newItems" border class="w-full">
            <el-table-column prop="productCode" label="产品编码" width="120" />
            <el-table-column prop="productName" label="产品名称" min-width="150" />
            <el-table-column prop="specification" label="规格" min-width="120" />
            <el-table-column prop="unitName" label="单位" width="80" />
            <el-table-column prop="newQuantity" label="换出数量" width="120">
              <template #default="scope">
                <el-input
                  v-model="scope.row.newQuantity"
                  placeholder="换出数量"
                />
              </template>
            </el-table-column>
            <el-table-column label="单价" width="100">
              <template #default="scope">
                <span class="text-muted">{{ formatCurrency(scope.row.unitPrice) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="税率" width="80">
              <template #default="scope">{{ Number((Number(scope.row.taxPercent || 0) * 100).toFixed(4)) }}%</template>
            </el-table-column>
            <el-table-column label="含税金额" width="110">
              <template #default="scope">
                <span class="text-primary">{{ formatExchangeLineAmount(scope.row.newQuantity, scope.row.unitPrice, scope.row.taxPercent) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="newReason" label="换出说明" min-width="150">
              <template #default="scope">
                <el-input
                  v-model="scope.row.newReason"
                  placeholder="换出说明"
                />
              </template>
            </el-table-column>
            <el-table-column label="操作" min-width="80" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="scope">
                <el-button
                  size="small"
                  type="danger"
                  @click="removeNewItem(scope.$index)"

                  v-permission="isEdit ? 'sales:exchanges:update' : 'sales:exchanges:create'">
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-form-item>
        <!-- 金额汇总 -->
        <el-form-item label="含税金额汇总">
          <div class="flex-gap-24">
            <span>退回总价: <span class="text-success font-weight-700">{{ formatCurrency(calcReturnTotal()) }}</span></span>
            <span>换出总价: <span class="text-primary font-weight-700">{{ formatCurrency(calcNewTotal()) }}</span></span>
            <span>差价: <span
              class="font-weight-700 text-lg-bold"
              :class="calcDifference() > 0 ? 'amount-positive' : calcDifference() < 0 ? 'amount-negative' : 'amount-zero'"
            >
              {{ formatSignedCurrency(calcDifference()) }}
            </span></span>
            <el-tag v-if="calcDifference() === 0" type="success" size="small">等值换货</el-tag>
            <el-tag v-else-if="calcDifference() > 0" type="danger" size="small">客户需补差价</el-tag>
            <el-tag v-else type="warning" size="small">需退客户差价</el-tag>
          </div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="exchangeForm.remark"
            type="textarea"
            :rows="2"
            placeholder="请输入备注信息"
          />
        </el-form-item>
      </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="handleDialogClose">取消</el-button>
          <el-button v-permission="isEdit ? 'sales:exchanges:update' : 'sales:exchanges:create'" type="primary" @click="handleSubmit" :loading="submitLoading">保存</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 查看换货单详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="换货单详情"
      mode="view"
      content-width="wide"
      :detail-navigation="exchangeViewNavigation"
      :detail-source="exchangeTableRef"
      :detail-record="currentExchange"
      :detail-loading="detailDialogLoading || statusUpdating"
    >
      <div :aria-busy="detailDialogLoading">
      <el-descriptions :column="3" border v-if="currentExchange">
        <el-descriptions-item label="换货单号">{{ currentExchange.exchangeNo || '未生成换货单号' }}</el-descriptions-item>
        <el-descriptions-item label="原订单号">{{ currentExchange.orderNo }}</el-descriptions-item>
        <el-descriptions-item label="客户名称">{{ currentExchange.customerName }}</el-descriptions-item>
        <el-descriptions-item label="换货日期">{{ formatDate(currentExchange.exchangeDate) }}</el-descriptions-item>
        <el-descriptions-item label="联系电话">{{ currentExchange.contactPhone || '-' }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(currentExchange.status)">{{ getStatusText(currentExchange.status) }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="换货原因" :span="3">{{ currentExchange.exchangeReason || '-' }}</el-descriptions-item>
        <el-descriptions-item label="退回金额">
          <span class="text-success font-weight-700">{{ formatCurrency(currentExchange.returnAmount) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="换出金额">
          <span class="text-primary font-weight-700">{{ formatCurrency(currentExchange.newAmount) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="差价">
          <span
            class="font-weight-700"
            :class="(parseFloat(currentExchange.differenceAmount || 0)) > 0 ? 'amount-positive' : (parseFloat(currentExchange.differenceAmount || 0)) < 0 ? 'amount-negative' : 'amount-zero'"
          >
            {{ formatSignedCurrency(currentExchange.differenceAmount) }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="备注" :span="3">{{ currentExchange.remark || currentExchange.remarks || '-' }}</el-descriptions-item>
      </el-descriptions>
      <!-- 退回商品表格 -->
      <div class="products-section">
        <div class="products-title return-title">
          <el-icon><ArrowDown /></el-icon>
          退回商品清单
        </div>
        <el-table
          :data="getReturnItems(currentExchange?.items || [])"
          border
          class="w-full"
          :empty-text="'暂无退回商品'"
        >
          <el-table-column prop="productCode" label="产品编码" width="120" />
          <el-table-column prop="productName" label="产品名称" min-width="150" />
          <el-table-column prop="specification" label="规格" min-width="120" />
          <el-table-column prop="originalQuantity" label="原订单数量" width="110">
            <template #default="scope">
              {{ formatQuantity(scope.row.originalQuantity) }}
            </template>
          </el-table-column>
          <el-table-column prop="quantity" label="退回数量" width="100">
            <template #default="scope">
              <span class="return-quantity">{{ formatQuantity(scope.row.quantity) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="单价" width="100">
            <template #default="scope">
              {{ formatCurrency(scope.row.unitPrice) }}
            </template>
          </el-table-column>
          <el-table-column label="税额" width="100">
            <template #default="scope">{{ formatCurrency(scope.row.taxAmount ?? 0) }}</template>
          </el-table-column>
          <el-table-column label="含税金额" width="110">
            <template #default="scope">
              <span class="text-success">{{ formatCurrency(scope.row.totalAmount ?? scope.row.amount) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="reason" label="退回原因" min-width="150" />
          <el-table-column prop="unitName" label="单位" width="80" />
        </el-table>
      </div>
      <!-- 换出商品表格 -->
      <div class="products-section">
        <div class="products-title exchange-title">
          <el-icon><ArrowUp /></el-icon>
          换出商品清单
        </div>
        <el-table
          :data="getExchangeItems(currentExchange?.items || [])"
          border
          class="w-full"
          table-layout="fixed"
          :empty-text="'暂无换出商品'"
        >
          <el-table-column prop="productCode" label="产品编码" width="120" />
          <el-table-column prop="productName" label="产品名称" min-width="150" />
          <el-table-column prop="specification" label="规格" min-width="120" />
          <el-table-column prop="quantity" label="换出数量" width="100">
            <template #default="scope">
              <span class="exchange-quantity">{{ formatQuantity(scope.row.quantity) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="单价" width="100">
            <template #default="scope">
              {{ formatCurrency(scope.row.unitPrice) }}
            </template>
          </el-table-column>
          <el-table-column label="税额" width="100">
            <template #default="scope">{{ formatCurrency(scope.row.taxAmount ?? 0) }}</template>
          </el-table-column>
          <el-table-column label="含税金额" width="110">
            <template #default="scope">
              <span class="text-primary">{{ formatCurrency(scope.row.totalAmount ?? scope.row.amount) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="reason" label="换出原因" min-width="150" />
          <el-table-column prop="unitName" label="单位" width="80" />
        </el-table>
      </div>

      <InventoryApprovalPanel
        v-if="currentExchange?.id || currentExchange?.exchangeNo"
        source-type="sales_exchange"
        :active="detailDialogVisible && !detailDialogLoading"
        :source-id="currentExchange.id"
        :source-no="currentExchange.exchangeNo"
        :prefetched="prefetchedExchangeApproval"
        @changed="handleApprovalChanged"
      />
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="detailDialogVisible = false">关闭</el-button>
        </span>
      </template>
    </AppDialog>
    <!-- 商品选择对话框 -->
    <AppDialog
      v-model="productDialogVisible"
      title="选择商品"
      mode="form"
      wide
    >
      <div class="mb-md">
        <el-input
          v-model="productDialog.keyword"
          placeholder="搜索商品编码、名称"
          class="w-300"
          @keyup.enter="loadProducts"
        />
        <el-button type="primary" @click="loadProducts">搜索</el-button>
      </div>
      <el-table
        :data="productDialog.list"
        border
        class="w-full"
        @selection-change="handleProductSelection"
      >
        <el-table-column type="selection" width="55" />
        <el-table-column prop="code" label="物料编码" width="120" />
        <el-table-column prop="name" label="物料名称" min-width="140" />
        <el-table-column prop="specification" label="规格" min-width="140" />
        <el-table-column prop="unitName" label="单位" width="80" />
        <el-table-column prop="stockQuantity" label="库存数量" width="100">
          <template #default="{ row }">
            <span :class="row.stockQuantity > 0 ? 'text-stock-ok' : 'text-stock-low'">
              {{ row.stockQuantity }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="locationName" label="库位" width="100" />
      </el-table>
      <div class="mt-md text-center">
        <el-pagination
          v-model:current-page="productDialog.page"
          v-model:page-size="productDialog.pageSize"
          layout="total, sizes, prev, pager, next"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="productDialog.total"
          @current-change="loadProducts"
          @size-change="onProductPageSize"
        />
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="productDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="confirmProductSelection">确定</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 选择订单对话框 -->
    <AppDialog
      v-model="orderDialog.visible"
      :loading="orderPicker.loading.value"
      title="选择已完成出库的订单"
      mode="form"
      wide
    >
      <div class="flex-gap-8-mb">
        <el-input
          v-model="orderDialog.keyword"
          placeholder="按订单号/客户名搜索已出库订单"
          clearable
          @keyup.enter="loadCompletedOrders" />
        <el-button type="primary" @click="loadCompletedOrders">查询</el-button>
      </div>
      <el-table :data="orderDialog.list" border height="380">
        <el-table-column prop="orderNo" label="订单号" width="160" />
        <el-table-column prop="customerName" label="客户名称" min-width="140" />
        <el-table-column prop="deliveryDate" label="出库日期" width="120">
          <template #default="{ row }">
            {{ formatDate(row.deliveryDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="status" label="出库状态" width="100">
          <template #default>
            <el-tag type="success">已完成</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="120" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
          <template #default="{ row }">
            <el-button size="small" type="primary" @click="selectOrder(row)">选择</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div class="pagination-container mt-md">
        <el-pagination
          v-model:current-page="orderDialog.page"
          v-model:page-size="orderDialog.pageSize"
          layout="total, sizes, prev, pager, next"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="orderDialog.total"
          @current-change="loadCompletedOrders"
          @size-change="onOrderPageSizeChange"
        />
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="orderDialog.visible = false">关闭</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import { toRef } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { parseListData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { formatDate } from '@/utils/helpers/dateUtils'
import { formatCurrency } from '@/utils/helpers/formatters'
import 'dayjs'
import { ref, onMounted, onActivated, computed, watch, onBeforeUnmount, onDeactivated } from 'vue'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { useAuthStore } from '@/stores/auth'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { salesApi, baseDataApi } from '@/api'
import { Plus, Check, ArrowDown, ArrowUp } from '@element-plus/icons-vue'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue'
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader'
const authStore = useAuthStore()
const statusUpdating = ref(false)
let detailRequestSequence = 0
let detailLoadedForSession = false
let listRequestSequence = 0
const canResubmitExchange = row => Boolean(row?.id) && authStore.hasPermission('sales:exchanges:update') &&
  row.status === 'completed' && row.financeStatus === 'rejected' && [true, 1].includes(row.canResubmitInventory)
const loading = ref(false)
const exchangeRecords = ref([])
const {
  previousItem: previousViewExchange,
  nextItem: nextViewExchange,
  hasPrevious: hasPreviousViewExchange,
  hasNext: hasNextViewExchange,
  setCurrentItem: setCurrentViewExchange
} = useListDetailNavigation(exchangeRecords)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(10))
const total = ref(0)
const searchQuery = ref('')
const statusFilter = ref('')
const dateRange = ref([])
const isBlankAmount = (value) => value === null || value === undefined || value === ''
const toMoneyNumber = (value) => {
  if (isBlankAmount(value)) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}
const formatSignedCurrency = (value) => {
  const number = toMoneyNumber(value)
  if (number === null) return '-'
  return `${number > 0 ? '+' : ''}${formatCurrency(number)}`
}
const exchangeTaxRate = value => Number(value) > 1 ? Number(value) / 100 : Number(value || 0)
const exchangeLineTotal = (quantity, unitPrice, taxPercent = 0) => {
  const qty = toMoneyNumber(quantity)
  const price = toMoneyNumber(unitPrice)
  if (qty === null || price === null) return 0
  const rate = exchangeTaxRate(taxPercent)
  const cents = Math.round((qty * price + Number.EPSILON) * 100)
  return (cents + Math.round(cents * rate + Number.EPSILON)) / 100
}
const formatExchangeLineAmount = (quantity, unitPrice, taxPercent) => formatCurrency(exchangeLineTotal(quantity, unitPrice, taxPercent))
// 对话框相关
const dialogVisible = ref(false)
const dialogLoading = ref(false)
const exchangeEditor = useDialogLoadSession(dialogVisible, dialogLoading)
onDeactivated(() => { dialogVisible.value = false; exchangeEditor.invalidate() })
const detailDialogVisible = ref(false)
const detailDialogLoading = ref(false)
const dialogTitle = ref('')
const isEdit = ref(false)
const submitLoading = ref(false)
const exchangeFormRef = ref()
// 当前查看的换货单
const currentExchange = ref(null)
const prefetchedExchangeApproval = ref(null)
const exchangeTableRef = ref(null)
// 订单选项
const orderOptions = ref([])
// 选中的订单信息
const selectedOrderInfo = ref(null)
// 订单选择对话框
const orderDialog = ref({
  visible: false,
  keyword: '',
  page: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0,
  list: []
})
const orderPicker = useDialogLoadSession(toRef(orderDialog.value, 'visible'))
onDeactivated(() => { orderDialog.value.visible = false; orderPicker.invalidate() })
// 换货单表单
const exchangeForm = ref({
  id: '',
  orderNo: '',
  outboundId: null,
  customerName: '',
  contactPhone: '',
  exchangeDate: '',
  reason: '',
  remark: '',
  returnItems: [], // 退回的商品
  newItems: []     // 换出的新商品
})
// 商品选择对话框
const productDialogVisible = ref(false)
const productDialog = ref({
  keyword: '',
  page: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0,
  list: []
})
const selectedProducts = ref([])
// 表单验证规则
const exchangeRules = {
  orderNo: [
    { required: true, message: '请选择原订单', trigger: 'change' }
  ],
  customerName: [
    { required: true, message: '客户名称不能为空', trigger: 'blur' }
  ],
  exchangeDate: [
    { required: true, message: '请选择换货日期', trigger: 'change' }
  ],
  reason: [
    { required: true, message: '请输入换货原因', trigger: 'blur' }
  ]
}
// 换货单统计数据
const exchangeStats = ref({
  total: 0,
  pending: 0,
  processing: 0,
  completed: 0,
  rejected: 0
})
import { getSalesStatusColor, getSalesStatusText } from '@/constants/systemConstants'
// 状态映射 - 动态绑定统一配置中心
const normalizeExchangeStatus = value => ({ 待处理: 'pending', 处理中: 'processing', 已完成: 'completed', 已拒绝: 'rejected' }[value] || value)
const exchangeStatuses = [{ value: 'pending', label: '待处理' }, { value: 'processing', label: '处理中' }, { value: 'completed', label: '已完成' }, { value: 'rejected', label: '已拒绝' }]
// 获取状态类型
const getStatusType = (status) => {
  return getSalesStatusColor(status) || 'info'
}
// 获取状态文本
const getStatusText = (status) => {
  return getSalesStatusText(status) || status
}
// 计算退回商品总价
const calcReturnTotal = () => {
  return (exchangeForm.value.returnItems || []).reduce((sum, item) => {
    return sum + Math.round(exchangeLineTotal(item.returnQuantity, item.unitPrice, item.taxPercent) * 100)
  }, 0) / 100
}
// 计算换出商品总价
const calcNewTotal = () => {
  return (exchangeForm.value.newItems || []).reduce((sum, item) => {
    return sum + Math.round(exchangeLineTotal(item.newQuantity, item.unitPrice, item.taxPercent) * 100)
  }, 0) / 100
}
// 计算差价
const calcDifference = () => {
  return Math.round((calcNewTotal() - calcReturnTotal()) * 100) / 100
}
// 计算统计数据
const calculateExchangeStats = () => {
  const stats = {
    total: exchangeRecords.value.length,
    pending: 0,
    processing: 0,
    completed: 0,
    rejected: 0
  }

  exchangeRecords.value.forEach(record => {
    if (record.status === 'pending') stats.pending++
    else if (record.status === 'processing') stats.processing++
    else if (record.status === 'completed') stats.completed++
    else if (record.status === 'rejected') stats.rejected++
  })

  exchangeStats.value = stats
}
// 搜索方法
const handleSearch = () => {
  currentPage.value = 1
  fetchData()
}
// 重置搜索方法
const resetSearch = () => {
  searchQuery.value = ''
  statusFilter.value = ''
  dateRange.value = []
  currentPage.value = 1
  fetchData()
}
// 获取换货单数据
const exchangeListRequests = usePageRequestScope({ onLeave: () => { loading.value = false } })
const fetchData = async () => {
  const isCurrent = exchangeListRequests.start('list')
  if (!isCurrent()) return
  const request = ++listRequestSequence
  loading.value = true
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      search: searchQuery.value,
      status: statusFilter.value,
      startDate: dateRange.value?.[0] || '',
      endDate: dateRange.value?.[1] || ''
    }
    const response = await salesApi.getExchanges(params)
    if (!isCurrent() || request !== listRequestSequence) return
    if (response?.data) {
      // 使用统一解析器
      const items = parseListData(response, { enableLog: false })
      exchangeRecords.value = items.map(item => ({
        id: item.id,
        exchangeNo: item.exchangeNo,
        orderNo: item.orderNo,
        customerName: item.customerName,
        contactPhone: item.contactPhone,
        exchangeDate: item.exchangeDate,
        reason: item.exchangeReason || item.reason,
        status: normalizeExchangeStatus(item.status),
        canResubmitInventory: Boolean(item.canResubmitInventory),
        financeStatus: item.financeStatus,
        remark: item.remarks || item.remark,
        returnAmount: isBlankAmount(item.returnAmount) ? null : item.returnAmount,
        newAmount: isBlankAmount(item.newAmount) ? null : item.newAmount,
        differenceAmount: isBlankAmount(item.differenceAmount) ? null : item.differenceAmount,
        items: item.items || []
      }))
      total.value = response.data.total || exchangeRecords.value.length
      calculateExchangeStats()
      if (response.data.statusStats) {
        const stats = response.data.statusStats
        exchangeStats.value = Object.fromEntries(['pending', 'processing', 'completed', 'rejected'].map(status => [status, Number(stats[status] || 0)]))
        exchangeStats.value.total = ['pending', 'processing', 'completed', 'rejected', 'cancelled'].reduce((sum, status) => sum + Number(stats[status] || 0), 0)
      }
    } else {
      throw new Error('API响应数据格式错误')
    }
  } catch (error) {
    if (!isCurrent() || request !== listRequestSequence) return
    console.error('获取换货单数据失败:', error)
    ElMessage.error('获取换货单数据失败')
    // 清空数据
    exchangeRecords.value = []
    total.value = 0
  } finally {
    if (isCurrent() && request === listRequestSequence) loading.value = false
  }
}
// 在组件挂载时获取数据
let exchangesActivatedOnce = false
onMounted(() => {
  fetchData()
})
onActivated(() => {
  if (!exchangesActivatedOnce) {
    exchangesActivatedOnce = true
    return
  }
  fetchData()
})
// 创建新换货单
const handleCreate = () => {
  exchangeEditor.invalidate()
  isEdit.value = false
  dialogTitle.value = '新增换货单'
  resetForm()
  dialogVisible.value = true
}
// 编辑换货单
const handleEdit = async (row) => {
  detailDialogVisible.value = false
  const session = exchangeEditor.begin()
  if (!session) return
  isEdit.value = true
  dialogTitle.value = '编辑换货单'
  try {
    // 调用API获取完整的换货单详情（包括退回商品和换出商品）
    const response = await salesApi.getExchange(row.id)
    if (!session.isCurrent()) return
    const exchangeData = response.data || response
    // 填充表单数据
    exchangeForm.value = {
      id: exchangeData.id,
      orderNo: exchangeData.orderNo,
      outboundId: exchangeData.outboundId ?? null,
      customerName: exchangeData.customerName,
      contactPhone: exchangeData.contactPhone || '',
      exchangeDate: exchangeData.exchangeDate,
      reason: exchangeData.exchangeReason,
      remark: exchangeData.remarks || exchangeData.remark || '',
      items: exchangeData.items || []
    }
    // 分离退回商品和换出商品
    exchangeForm.value.returnItems = (exchangeData.items || [])
      .filter(item => item.itemType === 'return')
      .map(item => ({
        productCode: item.productCode,
        productName: item.productName,
        specification: item.specification || '',
        originalQuantity: item.returnableQuantity ?? item.originalQuantity ?? 0,
        returnQuantity: item.returnQuantity || item.quantity || 0,
        taxPercent: item.taxPercent ?? 0,
        returnReason: item.reason || item.returnReason || '',
        unitName: item.unitName || '',
        unitPrice: isBlankAmount(item.unitPrice ?? item.price) ? null : (item.unitPrice ?? item.price)
      }))
    exchangeForm.value.newItems = (exchangeData.items || [])
      .filter(item => item.itemType === 'new')
      .map(item => ({
        productCode: item.productCode,
        productName: item.productName,
        specification: item.specification || '',
        newQuantity: item.newQuantity || item.quantity || 0,
        taxPercent: item.taxPercent ?? 0,
        newReason: item.reason || item.newReason || '',
        unitName: item.unitName || '',
        unitPrice: isBlankAmount(item.unitPrice ?? item.price) ? null : (item.unitPrice ?? item.price)
      }))
  } catch (error) {
    if (!session.isCurrent()) return
    console.error('获取换货单详情失败:', error)
    ElMessage.error('获取换货单详情失败')
    dialogVisible.value = false
  } finally {
    session.finish()
  }
}
// 查看换货单详情
const handleView = async (row) => {
  if (!row?.id || !authStore.hasPermission('sales:exchanges:view')) return
  const request = ++detailRequestSequence
  const keepDetail = detailLoadedForSession
  detailDialogVisible.value = true
  detailDialogLoading.value = true
  try {
    // 调用API获取完整的换货单详情
    const response = await salesApi.getExchange(row.id)
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    // 使用response.data，这是实际的数据
    const exchangeData = response.data || response
    if (!exchangeData?.id) throw new Error('换货单详情为空')
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'sales_exchange',
      sourceId: exchangeData.id,
      sourceNo: exchangeData.exchangeNo,
    })
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    prefetchedExchangeApproval.value = approvalSnapshot
    // 直接使用后端返回的数据，同时保留驼峰命名的字段用于显示
    currentExchange.value = {
      ...exchangeData,
      status: normalizeExchangeStatus(exchangeData.status),
      // 保留原始字段名
      exchangeNo: exchangeData.exchangeNo,
      orderNo: exchangeData.orderNo,
      customerName: exchangeData.customerName,
      contactPhone: exchangeData.contactPhone,
      exchangeDate: exchangeData.exchangeDate,
      reason: exchangeData.exchangeReason,
      remark: exchangeData.remarks || exchangeData.remark,
      items: exchangeData.items || []
    }
    setCurrentViewExchange(row)
    detailLoadedForSession = true
  } catch (error) {
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    console.error('获取换货单详情失败:', error)
    ElMessage.error('获取换货单详情失败')
    if (!keepDetail) detailDialogVisible.value = false
  } finally {
    if (request === detailRequestSequence) detailDialogLoading.value = false
  }
}

const clearExchangeDetail = () => {
  prefetchedExchangeApproval.value = null
  detailLoadedForSession = false
  detailRequestSequence += 1
  detailDialogLoading.value = false
}
watch(detailDialogVisible, visible => { if (!visible) clearExchangeDetail() }, { flush: 'sync' })
onBeforeUnmount(() => { clearExchangeDetail(); listRequestSequence += 1 })
onDeactivated(() => { detailDialogVisible.value = false; clearExchangeDetail() })

const refreshExchange = async (id, context = detailRequestSequence) => {
  await fetchData()
  if (id && detailDialogVisible.value && context === detailRequestSequence && currentExchange.value?.id === id) await handleView({ id })
}
const handleApprovalChanged = () => refreshExchange(currentExchange.value?.id)

const handleViewPrevious = () => {
  if (previousViewExchange.value) handleView(previousViewExchange.value)
}

const handleViewNext = () => {
  if (nextViewExchange.value) handleView(nextViewExchange.value)
}

const exchangeViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewExchange.value,
  hasNext: hasNextViewExchange.value,
  loading: detailDialogLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}))
// 处理换货单
const batchActions = [
  { key: 'process', label: '开始处理', type: 'primary', permission: 'sales:exchanges:update',
    canRun: row => row.status === 'pending', execute: row => salesApi.updateExchangeStatus(row.id, 'processing') },
  { key: 'complete', label: '完成换货', type: 'success', permission: 'sales:exchanges:update',
    canRun: row => row.status === 'processing', execute: row => salesApi.updateExchangeStatus(row.id, 'completed') },
  { key: 'resubmit', label: '重新提交库存审核', type: 'warning', permission: 'sales:exchanges:update',
    canRun: canResubmitExchange, execute: row => salesApi.updateExchangeStatus(row.id, 'completed') },
  { key: 'reject', label: '拒绝', type: 'warning', permission: 'sales:exchanges:update',
    canRun: row => row.status === 'processing', fields: [{ key: 'reason', label: '拒绝原因', type: 'textarea', required: true }],
    execute: (row, values) => salesApi.updateExchange(row.id, { status: 'rejected', remarks: `${row.remark || ''}\n拒绝原因：${values.reason}` }) }
]
const handleProcess = async (row) => {
  if (!row?.id || row.status !== 'pending' || statusUpdating.value || !authStore.hasPermission('sales:exchanges:update')) return
  statusUpdating.value = true
  const context = detailRequestSequence
  try {
    await ElMessageBox.confirm('确定要处理此换货单吗？', '提示', { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' })
    if (row.status !== 'pending' || !authStore.hasPermission('sales:exchanges:update')) return
    await salesApi.updateExchangeStatus(row.id, 'processing')
    row.status = 'processing'
    ElMessage.success(`换货单 ${row.exchangeNo} 已开始处理`)
    await refreshExchange(row.id, context)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '处理失败'))
  } finally { statusUpdating.value = false }
}
// 完成换货单
const handleComplete = async (row) => {
  const retry = canResubmitExchange(row)
  if (!row?.id || (row.status !== 'processing' && !retry) || statusUpdating.value || !authStore.hasPermission('sales:exchanges:update')) return
  statusUpdating.value = true
  const context = detailRequestSequence
  try {
    await ElMessageBox.confirm(retry ? '重新提交已驳回的库存过账，等待财务审核？' : '确认完成这个换货单吗？完成后将无法修改。', retry ? '重新提交审批' : '确认完成', { confirmButtonText: '确认', cancelButtonText: '取消', type: 'success' })
    if (!authStore.hasPermission('sales:exchanges:update') || (retry ? !canResubmitExchange(row) : row.status !== 'processing')) return
    await salesApi.updateExchangeStatus(row.id, 'completed')
    for (const record of [row, currentExchange.value, ...exchangeRecords.value]) {
      if (record?.id !== row.id) continue
      record.status = 'completed'
      record.financeStatus = 'pending'
      record.canResubmitInventory = false
    }
    ElMessage.success(retry ? '库存过账已重新提交，待财务审核' : `换货单 ${row.exchangeNo} 已完成`)
    await refreshExchange(row.id, context)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '完成失败'))
  } finally { statusUpdating.value = false }
}
// 拒绝换货单
const handleReject = async (row) => {
  if (!row?.id || row.status !== 'processing' || statusUpdating.value || !authStore.hasPermission('sales:exchanges:update')) return
  statusUpdating.value = true
  const context = detailRequestSequence
  try {
    const { value } = await ElMessageBox.prompt('请输入拒绝原因', '拒绝换货', {
      confirmButtonText: '确认拒绝', cancelButtonText: '取消', inputPattern: /\S+/, inputErrorMessage: '拒绝原因不能为空',
    })
    if (row.status !== 'processing' || !authStore.hasPermission('sales:exchanges:update')) return
    await salesApi.updateExchange(row.id, { status: 'rejected', remarks: `${row.remark || ''}\n拒绝原因：${value}` })
    row.status = 'rejected'
    ElMessage.success('换货单已拒绝')
    await refreshExchange(row.id, context)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '拒绝失败'))
  } finally { statusUpdating.value = false }
}
const resetForm = () => {
  exchangeForm.value = {
    id: '',
    orderNo: '',
    outboundId: null,
    customerName: '',
    contactPhone: '',
    exchangeDate: '',
    reason: '',
    remark: '',
    returnItems: [],
    newItems: []
  }
  // 清空选中的订单信息
  selectedOrderInfo.value = null
  orderOptions.value = []
  if (exchangeFormRef.value) {
    exchangeFormRef.value.resetFields()
  }
}
// 关闭对话框
const handleDialogClose = () => {
  dialogVisible.value = false
}
// 打开订单选择对话框
const openOrderDialog = async () => {
  orderDialog.value.visible = true
  orderDialog.value.page = 1
  orderDialog.value.keyword = ''
  await loadCompletedOrders()
}
// 加载已完成出库的订单
const loadCompletedOrders = async () => {
  const session = orderPicker.begin()
  if (!session) return
  try {
    const params = {
      page: orderDialog.value.page,
      pageSize: orderDialog.value.pageSize,
      search: orderDialog.value.keyword || undefined,
      status: 'completed', // 只查询已完成的出库单
      allYears: true
    }
    const response = await salesApi.getOutbounds(params, { headers: { 'X-Data-Year': 'all' } })
    if (!session.isCurrent()) return
    const data = response.data || {}
    const items = parseListData(response, { enableLog: false })
    // 从出库单中提取唯一的订单信息
    const uniqueOrders = new Map()
    items.forEach(outbound => {
      const sources = outbound.relatedOrderDetails?.length ? outbound.relatedOrderDetails : [{ id: outbound.orderId, orderNo: outbound.orderNo, customerName: outbound.customerName }]
      sources.forEach(source => {
        const orderKey = `${outbound.id}:${source.id}`
        if (source.id && !uniqueOrders.has(orderKey)) {
          uniqueOrders.set(orderKey, {
            id: orderKey, orderId: Number(source.id), orderNo: source.orderNo,
            customerName: source.customerName || outbound.customerName,
            deliveryDate: outbound.deliveryDate, contactPhone: outbound.contactPhone,
            outboundId: outbound.id,
          })
        }
      })
    })
    orderDialog.value.list = Array.from(uniqueOrders.values())
    orderDialog.value.total = Number(data.total ?? orderDialog.value.list.length ?? 0)
  } catch (error) {
    if (!session.isCurrent()) return
    console.error('获取已完成出库订单失败:', error)
    ElMessage.error('获取订单数据失败')
  } finally {
    session.finish()
  }
}
// 订单页面大小变化
const onOrderPageSizeChange = async (size) => {
  orderDialog.value.pageSize = size
  orderDialog.value.page = 1
  await loadCompletedOrders()
}
// 选择订单
const selectOrder = async (row) => {
  try {
    // 设置表单数据
    exchangeForm.value.orderNo = row.orderNo
    exchangeForm.value.outboundId = row.outboundId ?? null
    exchangeForm.value.customerName = row.customerName
    exchangeForm.value.contactPhone = row.contactPhone
    // 设置选中的订单信息
    selectedOrderInfo.value = {
      deliveryDate: row.deliveryDate,
      outboundId: row.outboundId
    }
    // 获取出库单详情以获取商品信息
    if (row.outboundId) {
      const response = await salesApi.getOutbound(row.outboundId)
      // 拦截器已解包，response.data 就是业务数据
      if (response.data?.items) {
        exchangeForm.value.contactPhone = response.data.contactPhone || row.contactPhone || ''
        const groups = new Map()
        for (const item of response.data.items.filter(item => Number(item.sourceOrderId || response.data.orderId) === Number(row.orderId))) {
          const productCode = item.productCode || item.materialCode
          const group = groups.get(productCode) || {
            productCode, productName: item.productName || item.materialName,
            specification: item.specification || item.specs || '',
            originalQuantity: 0, returnQuantity: 1, returnReason: '',
            unitName: item.unit || item.unitName, taxPercent: item.taxPercent ?? 0,
            shippedQuantity: 0, shippedAmount: 0,
          }
          group.originalQuantity += Number(item.returnableQuantity || 0)
          group.shippedQuantity += Number(item.quantity || 0)
          group.shippedAmount += Number(item.quantity || 0) * Number(item.unitPrice ?? item.price ?? 0)
          groups.set(productCode, group)
        }
        exchangeForm.value.returnItems = [...groups.values()].filter(item => item.originalQuantity > 0).map(item => ({
          ...item, unitPrice: Math.round(item.shippedAmount / item.shippedQuantity * 10000) / 10000,
        }))
      }
    }
    // 如果没有获取到商品信息，提示用户
    if (!exchangeForm.value.returnItems || exchangeForm.value.returnItems.length === 0) {
      ElMessage.warning('该订单已无可退换数量，请选择其他出库单')
      exchangeForm.value.returnItems = []
    }
    // 关闭对话框
    orderDialog.value.visible = false
    ElMessage.success(`已选择订单：${row.orderNo}`)
  } catch (error) {
    console.error('选择订单失败:', error)
    ElMessage.error('获取订单详情失败')
  }
}
// 删除退回商品
const removeReturnItem = (index) => {
  exchangeForm.value.returnItems.splice(index, 1)
}
// 删除换出商品
const removeNewItem = (index) => {
  exchangeForm.value.newItems.splice(index, 1)
}
// 打开商品选择对话框
const openProductDialog = () => {
  productDialogVisible.value = true
  productDialog.value.page = 1
  loadProducts()
}
// 加载商品列表
const loadProducts = async () => {
  const params = {
    page: productDialog.value.page,
    pageSize: productDialog.value.pageSize,
    search: productDialog.value.keyword || undefined,
    status: 1
  }
  try {
    // 物料接口同时提供销售价和库存；库存列表的 unitPrice 是成本价。
    const response = await baseDataApi.getMaterials(params)
    // 处理响应数据
    const data = response.data || {}
    const items = parseListData(response, { enableLog: false })
    productDialog.value.list = items.map(item => ({
      id: item.materialId || item.id,
      code: item.materialCode || item.code,
      name: item.materialName || item.name,
      specification: item.specification || item.specs || '',
      unitName: item.unitName || '个',
      stockQuantity: item.stockQuantity ?? 0,
      locationName: item.locationName || '',
      price: isBlankAmount(item.price) ? null : item.price,
      taxPercent: exchangeTaxRate(item.taxRate ?? item.taxPercent),
    }))
    productDialog.value.total = parseInt(data.total) || items.length
  } catch (error) {
    console.error('加载商品列表失败:', error)
    ElMessage.error('加载商品列表失败')
    productDialog.value.list = []
    productDialog.value.total = 0
  }
}
// 商品选择变化
const handleProductSelection = (selection) => {
  selectedProducts.value = selection
}
// 分页大小变化
const onProductPageSize = (size) => {
  productDialog.value.pageSize = size
  productDialog.value.page = 1
  loadProducts()
}
// 确认商品选择
const confirmProductSelection = () => {
  if (selectedProducts.value.length === 0) {
    ElMessage.warning('请选择至少一个商品')
    return
  }
  // 添加选中的商品到换出商品列表
  selectedProducts.value.forEach(product => {
    // 检查是否已经存在
    const exists = exchangeForm.value.newItems.find(item => item.productCode === product.code)
    if (!exists) {
      exchangeForm.value.newItems.push({
        productCode: product.code,
        productName: product.name,
        specification: product.specification,
        unitName: product.unitName,
        newQuantity: 1,
        newReason: '',
        unitPrice: isBlankAmount(product.price) ? null : product.price,
        taxPercent: product.taxPercent,
      })
    }
  })
  productDialogVisible.value = false
  ElMessage.success(`已添加 ${selectedProducts.value.length} 个商品`)
}
// 提交表单
const handleSubmit = async () => {
  if (!exchangeFormRef.value || !dialogVisible.value || submitLoading.value || dialogLoading.value || !authStore.hasPermission(isEdit.value ? 'sales:exchanges:update' : 'sales:exchanges:create')) return
  submitLoading.value = true
  try {
    await exchangeFormRef.value.validate()
    // 验证退回商品
    if (exchangeForm.value.returnItems.length === 0) {
      ElMessage.warning('请至少添加一个退回商品')
      return
    }
    // 验证退回商品数量
    for (const item of exchangeForm.value.returnItems) {
      if (!Number.isSafeInteger(Number(item.returnQuantity)) || Number(item.returnQuantity) <= 0) {
        ElMessage.error(`请输入有效的退回数量：${item.productName}`)
        return
      }
      if (parseFloat(item.returnQuantity) > parseFloat(item.originalQuantity)) {
        ElMessage.error(`退回数量不能超过原订单数量：${item.productName}`)
        return
      }
    }
    // 验证换出商品
    if (exchangeForm.value.newItems.length === 0) {
      ElMessage.warning('请至少添加一个换出商品')
      return
    }
    // 验证换出商品数量
    for (const item of exchangeForm.value.newItems) {
      if (!Number.isSafeInteger(Number(item.newQuantity)) || Number(item.newQuantity) <= 0) {
        ElMessage.error(`请输入有效的换出数量：${item.productName}`)
        return
      }
    }
    submitLoading.value = true
    try {
      if (isEdit.value) {
        // 更新现有换货单
        await salesApi.updateExchange(exchangeForm.value.id, exchangeForm.value)
        ElMessage.success('换货单更新成功')
      } else {
        // 创建新换货单
        const response = await salesApi.createExchange(exchangeForm.value)
        ElMessage.success('换货单创建成功')
        // 如果后端返回了新创建的换货单信息，可以在这里处理
        if (response.data) {
          // 可以在这里添加额外的处理逻辑
        }
      }
      // 刷新数据
      await fetchData()
      dialogVisible.value = false
      resetForm()
    } catch (apiError) {
      console.error('API调用失败:', apiError)
      ElMessage.error(getApiErrorMessage(apiError, '操作失败'))
    }
  } catch (error) {
    console.error('表单验证失败:', error)
  } finally {
    submitLoading.value = false
  }
}
// 处理每页显示数量变化
const handleSizeChange = (val) => {
  currentPage.value = 1
  pageSize.value = val
  fetchData()
}
// 处理当前页码变化
const handleCurrentChange = (val) => {
  currentPage.value = val
  fetchData()
}
// 格式化数量显示
const formatQuantity = (quantity) => {
  if (quantity === null || quantity === undefined) return '-'
  const num = parseFloat(quantity)
  if (isNaN(num)) return '-'
  // 如果是整数，显示为整数；如果是小数，保留必要的小数位
  return num % 1 === 0 ? num.toString() : num.toFixed(2).replace(/\.?0+$/, '')
}
// 获取退回商品列表
const getReturnItems = (items) => {
  return items.filter(item => item.itemType === 'return')
}
// 获取换出商品列表
const getExchangeItems = (items) => {
  return items.filter(item => item.itemType === 'new')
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
.operation-group {
  display: flex;
  gap: 4px;
}
.el-dialog .el-descriptions,
.app-dialog-view-body .el-descriptions {
  margin-bottom: var(--spacing-lg);
}
/* 商品区域样式 */
.products-section {
  margin: 20px 0;
}
.return-title {
  background-color: var(--color-primary-light-9);
  color: var(--ds-blue);
  border-left: 4px solid var(--ds-blue-strong);
}
.exchange-title {
  background-color: var(--ds-red-bg);
  color: var(--ds-red-strong);
  border-left: 4px solid var(--ds-red);
}
/* 数量样式 */
.return-quantity {
  color: var(--ds-green);
  font-weight: 600;
}
.exchange-quantity {
  color: var(--ds-red-strong);
  font-weight: 600;
}
/* 对话框内容防撑宽：依赖 AppDialog / dialog-system SSOT */
.app-dialog-form-body :deep(.el-form),
.app-dialog-view-body :deep(.el-form) {
  overflow-x: hidden;
}
.app-dialog-form-body :deep(.el-table),
.app-dialog-view-body :deep(.el-table) {
  table-layout: fixed;
}
/* 响应式设计 */
@media (max-width: 768px) {
  .statistics-row {
    flex-direction: column;
  }
  .stat-card {
    min-width: auto;
  }
  .search-form {
    flex-direction: column;
  }
  .search-form .el-form-item {
    width: 100%;
  }
  .page-header {
    flex-direction: column;
    gap: var(--spacing-base);
    align-items: flex-start;
  }
  .el-dialog:not(.is-fullscreen) {
    width: 95% !important;
    margin: 0 !important; /* 与全站居中一致，勿再用 5vh 偏上 */
  }
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
