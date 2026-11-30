<!--
/**
 * AssetsList.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page assets-container">
    <PageHeader title="资产台账" subtitle="管理固定资产与折旧">
      <template #actions>
<el-button v-permission="'finance:assets:create'" type="primary" :icon="Plus" @click="showAddDialog">新增资产</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="searchAssets"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="资产编号">
          <el-input  v-model="searchForm.assetCode" placeholder="输入资产编号" clearable ></el-input>
        </el-form-item>
        <el-form-item label="资产名称">
          <el-input  v-model="searchForm.assetName" placeholder="输入资产名称" clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="类别">
          <el-select  v-model="searchForm.categoryId" placeholder="选择类别" clearable>
            <el-option
              v-for="item in categoryOptions"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select  v-model="searchForm.status" placeholder="选择状态" clearable>
            <el-option label="在用" value="in_use"></el-option>
            <el-option label="闲置" value="idle"></el-option>
            <el-option label="维修" value="under_repair"></el-option>
            <el-option label="报废" value="disposed"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ assetStats.total || 0 }}</div>
        <div class="stat-label">资产总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(assetStats.totalValue) }}</div>
        <div class="stat-label">资产原值合计</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value value-text">{{ formatCurrency(assetStats.netValue) }}</div>
        <div class="stat-label">资产净值合计</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ assetStats.inUseCount || 0 }}</div>
        <div class="stat-label">在用资产</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>固定资产序时台账</strong>
          <TableInteractionHelp content="序时管理固定资产卡片与生命周期变动，单击选中行，双击查看资产详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              type="primary"
              size="small"
              :icon="Plus"
              v-permission="'finance:assets:create'"
              @click="showAddDialog"
            >
              新增资产
            </el-button>
            <el-button
              size="small"
              :disabled="!selectedAsset"
              @click="goToDetail(selectedAsset.id)"
            >
              查看详情
            </el-button>
            <el-button
              v-if="selectedAsset && !isDisposed(selectedAsset.status) && selectedAsset.auditStatus !== 'approved'"
              v-permission="'finance:assets:update'"
              size="small"
              type="warning"
              plain
              :icon="Edit"
              @click="handleEdit(selectedAsset)"
            >
              编辑
            </el-button>
            <el-button
              v-if="selectedAsset && selectedAsset.auditStatus !== 'approved' && !isDisposed(selectedAsset.status)"
              v-permission="'finance:assets:update'"
              :loading="auditLoading"
              size="small"
              type="success"
              plain
              :icon="Check"
              @click="handleAudit(selectedAsset, 'approve')"
            >
              审核
            </el-button>
            <el-button
              v-if="selectedAsset && canUnauditAsset(selectedAsset)"
              v-permission="'finance:assets:update'"
              :loading="auditLoading"
              size="small"
              type="info"
              plain
              @click="handleMoreCommand('unaudit', selectedAsset)"
            >
              反审核
            </el-button>
            <el-button
              v-if="selectedAsset && canImpairAsset(selectedAsset)"
              v-permission="'finance:assets:update'"
              size="small"
              type="danger"
              plain
              @click="handleMoreCommand('impairment', selectedAsset)"
            >
              资产减值
            </el-button>
            <el-button
              v-if="selectedAsset && canFinanceOperateAsset(selectedAsset)"
              v-permission="'finance:assets:update'"
              size="small"
              type="primary"
              plain
              @click="handleMoreCommand('transfer', selectedAsset)"
            >
              资产调拨
            </el-button>
            <el-button
              v-if="selectedAsset && canFinanceOperateAsset(selectedAsset)"
              v-permission="'finance:assets:update'"
              size="small"
              type="warning"
              plain
              @click="handleMoreCommand('split', selectedAsset)"
            >
              资产拆分
            </el-button>
            <el-button
              v-if="selectedAsset && canFinanceOperateAsset(selectedAsset)"
              v-permission="'finance:assets:execute'"
              size="small"
              type="danger"
              plain
              @click="handleMoreCommand('dispose', selectedAsset)"
            >
              资产处置
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadAssets"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadAssets"
            :loading="loading || mutationBusy"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || mutationBusy) || busy" @click="loadAssets">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedAsset">
            <span>已选资产：<strong>{{ selectedAsset.assetCode }}</strong></span>
            <span>名称：<strong>{{ selectedAsset.assetName }}</strong></span>
            <span>类别：{{ selectedAsset.categoryName || '-' }}</span>
            <span>原值：<strong>{{ formatCurrency(selectedAsset.originalValue) }}</strong></span>
            <span>净值：<strong class="value-text">{{ formatCurrency(selectedAsset.netValue) }}</strong></span>
            <span v-if="selectedAsset.department">部门：{{ selectedAsset.department }}</span>
            <span>
              状态：
              <el-tag :type="getStatusType(selectedAsset.status)" size="small">
                {{ getStatusText(selectedAsset.status) }}
              </el-tag>
            </span>
            <span>
              审核状态：
              <el-tag :type="selectedAsset.auditStatus === 'approved' ? 'success' : 'info'" size="small">
                {{ selectedAsset.auditStatus === 'approved' ? '已审核' : '待审核' }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 项固定资产</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <TableSkeleton v-if="loading && assetList.length === 0" />
        <el-table
          v-show="!(loading && assetList.length === 0)"
          ref="assetTableRef"
          :data="assetList"
          stripe
          border
          highlight-current-row
          v-loading="loading"
          class="journal-table table-row-click w-full"
          show-overflow-tooltip
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无固定资产数据" />
          </template>
          <el-table-column prop="assetCode" label="资产编号" width="180" show-overflow-tooltip>
            <template #default="scope">
              <el-link type="primary" class="cell-link" @click.stop="goToDetail(scope.row.id)">{{ scope.row.assetCode }}</el-link>
            </template>
          </el-table-column>
          <el-table-column prop="assetName" label="资产名称" min-width="160" show-overflow-tooltip></el-table-column>
          <el-table-column prop="categoryName" label="类别" width="110" show-overflow-tooltip></el-table-column>
          <el-table-column prop="purchaseDate" label="购入日期" width="110">
            <template #default="scope">
              {{ formatDate(scope.row.purchaseDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="originalValue" label="原值" width="120" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.originalValue) }}
            </template>
          </el-table-column>
          <el-table-column prop="netValue" label="净值" width="120" align="right">
            <template #default="scope">
              <span class="value-text">{{ formatCurrency(scope.row.netValue) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="location" label="存放地点" width="120" show-overflow-tooltip />
          <el-table-column prop="department" label="使用部门" width="110" show-overflow-tooltip />
          <el-table-column prop="responsible" label="责任人" width="100" show-overflow-tooltip />
          <el-table-column prop="status" label="状态" width="90" align="center">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)" size="small">
                {{ getStatusText(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="auditStatus" label="审核状态" width="95" align="center">
            <template #default="scope">
              <el-tag v-if="scope.row.auditStatus === 'approved'" type="success" size="small">已审核</el-tag>
              <el-tag v-else type="info" size="small">待审核</el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页资产汇总：</span>
        <span>本页资产 <strong>{{ pageTotals.count }} 项</strong></span>
        <span>原值合计 <strong>{{ formatCurrency(pageTotals.original) }}</strong></span>
        <span>净值合计 <strong class="value-text">{{ formatCurrency(pageTotals.net) }}</strong></span>
      </div>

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

    <!-- 添加/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      mode="form"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
      :show-close="!saveLoading"
      width="650px"
    >
      <el-form :model="assetForm" :rules="assetRules" ref="assetFormRef" label-width="100px">
        <el-form-item label="资产编号" prop="assetCode">
          <el-input v-model="assetForm.assetCode" :disabled="Boolean(assetForm.id)" placeholder="请输入资产编号，留空将自动生成" clearable>
            <template #append v-if="!assetForm.id">
              <el-button v-permission="'finance:assets:create'" @click="generateCode">自动获取</el-button>
            </template>
          </el-input>
        </el-form-item>
        <el-form-item label="资产名称" prop="assetName">
          <el-input v-model="assetForm.assetName" placeholder="请输入资产名称"></el-input>
        </el-form-item>
        <el-form-item label="资产类别" prop="categoryId">
          <el-select v-model="assetForm.categoryId" placeholder="请选择资产类别" class="w-full" @change="onCategoryChange">
            <el-option
              v-for="item in categoryOptions"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="购入日期" prop="purchaseDate">
              <el-date-picker
                v-model="assetForm.purchaseDate"
                type="date"
                placeholder="选择购入日期"
                format="YYYY-MM-DD"
                value-format="YYYY-MM-DD"
                class="w-full"
              ></el-date-picker>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="原值" prop="originalValue">
              <el-input v-model="assetForm.originalValue" placeholder="请输入原值" class="w-full">
                <template #prepend>¥</template>
              </el-input>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="取得凭证" prop="acquisitionEntryItemId">
          <AssetCostSourcePicker v-model="assetForm.acquisitionEntryItemId" />
        </el-form-item>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="使用年限" prop="usefulLife">
              <el-input v-model="assetForm.usefulLife" placeholder="请输入年限" class="w-full">
                <template #append>年</template>
              </el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="残值率" prop="salvageRate">
              <el-input v-model="assetForm.salvageRate" placeholder="请输入残值率" class="w-full">
                <template #append>%</template>
              </el-input>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="折旧方法" prop="depreciationMethod">
          <el-radio-group v-model="assetForm.depreciationMethod">
            <el-radio value="straight_line">直线法</el-radio>
            <el-radio value="double_declining">双倍余额递减法</el-radio>
            <el-radio value="sum_of_years">年数总和法</el-radio>
            <el-radio value="no_depreciation">不计提折旧</el-radio>
          </el-radio-group>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="存放地点" prop="location">
              <el-input v-model="assetForm.location" placeholder="请输入存放地点"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="使用部门" prop="department">
              <el-select v-model="assetForm.department" placeholder="请选择部门" class="w-full">
                <el-option
                  v-for="item in departmentOptions"
                  :key="item.id"
                  :label="item.name"
                  :value="item.name"
                ></el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="责任人" prop="responsible">
              <el-input v-model="assetForm.responsible" placeholder="请输入责任人"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="状态" prop="status">
              <el-select v-model="assetForm.status" placeholder="请选择状态" class="w-full">
                <el-option label="在用" value="in_use"></el-option>
                <el-option label="闲置" value="idle"></el-option>
                <el-option label="维修" value="under_repair"></el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="备注" prop="notes">
          <el-input
            v-model="assetForm.notes"
            type="textarea"
            :rows="3"
            placeholder="请输入备注信息"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="assetForm.id ? 'finance:assets:update' : 'finance:assets:create'" type="primary" @click="saveAsset" :loading="saveLoading">确认</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 资产调拨对话框 -->
    <AppDialog
      v-model="transferDialogVisible"
      :title="transferDialogTitle"
      mode="form"
      :close-on-click-modal="!transferLoading"
      :close-on-press-escape="!transferLoading"
      :show-close="!transferLoading"
      width="650px"
    >
      <el-form :model="transferForm" :rules="transferRules" ref="transferFormRef" label-width="100px">
        <el-form-item label="资产编号" prop="assetCode">
          <el-input v-model="transferForm.assetCode" placeholder="请输入资产编号" readonly></el-input>
        </el-form-item>
        <el-form-item label="资产名称" prop="assetName">
          <el-input v-model="transferForm.assetName" placeholder="请输入资产名称" readonly></el-input>
        </el-form-item>
        <el-form-item label="原部门" prop="originalDepartment">
          <el-input v-model="transferForm.originalDepartment" placeholder="请输入原部门" readonly></el-input>
        </el-form-item>
        <el-form-item label="原责任人" prop="originalResponsible">
          <el-input v-model="transferForm.originalResponsible" placeholder="请输入原责任人" readonly></el-input>
        </el-form-item>
        <el-form-item label="原存放地点" prop="originalLocation">
          <el-input v-model="transferForm.originalLocation" placeholder="请输入原存放地点" readonly></el-input>
        </el-form-item>
        <el-form-item label="新部门" prop="newDepartment">
          <el-select v-model="transferForm.newDepartment" placeholder="请选择新部门" class="w-full">
            <el-option
              v-for="item in departmentOptions"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="新责任人" prop="newResponsible">
          <el-input v-model="transferForm.newResponsible" placeholder="请输入新责任人"></el-input>
        </el-form-item>
        <el-form-item label="新存放地点" prop="newLocation">
          <el-input v-model="transferForm.newLocation" placeholder="请输入新存放地点"></el-input>
        </el-form-item>
        <el-form-item label="调拨日期" prop="transferDate">
          <el-date-picker
            v-model="transferForm.transferDate"
            type="date"
            placeholder="选择调拨日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="调拨原因" prop="transferReason">
          <el-input v-model="transferForm.transferReason" placeholder="请输入调拨原因"></el-input>
        </el-form-item>
        <el-form-item label="备注" prop="notes">
          <el-input
            v-model="transferForm.notes"
            type="textarea"
            :rows="3"
            placeholder="请输入备注信息"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="transferLoading" @click="transferDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:update'" type="primary" @click="submitTransfer" :loading="transferLoading">确认</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 资产处置对话框 -->
    <AppDialog
      v-model="disposeDialogVisible"
      title="资产处置"
      mode="form"
      :close-on-click-modal="!disposeLoading"
      :close-on-press-escape="!disposeLoading"
      :show-close="!disposeLoading"
      width="500px"
    >
      <el-form :model="disposeForm" :rules="disposeRules" ref="disposeFormRef" label-width="100px">
        <el-form-item label="资产编号">
          <span>{{ disposeForm.assetCode }}</span>
        </el-form-item>
        <el-form-item label="资产名称">
          <span>{{ disposeForm.assetName }}</span>
        </el-form-item>
        <el-form-item label="当前净值">
          <span class="value-text">{{ formatCurrency(disposeForm.netValue) }}</span>
        </el-form-item>
        <el-form-item label="处置方式" prop="disposeType">
          <el-select v-model="disposeForm.disposeType" placeholder="请选择处置方式" class="w-full">
            <el-option label="报废" value="scrap"></el-option>
            <el-option label="变卖" value="sale"></el-option>
            <el-option label="损毁" value="damage"></el-option>
            <el-option label="其他" value="other"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="处置金额" prop="disposeAmount">
          <el-input-number v-model="disposeForm.disposeAmount" :precision="2" :min="0" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item v-if="Number(disposeForm.disposeAmount || 0) > 0" label="收款账户" prop="bankAccountId">
          <el-select v-model="disposeForm.bankAccountId" placeholder="请选择实际收款人民币银行账户" filterable class="w-full">
            <el-option
              v-for="account in bankAccountOptions"
              :key="account.id"
              :label="`${account.accountName}（CNY${account.accountNumber ? '，' + account.accountNumber : ''}）`"
              :value="account.id"
            />
          </el-select>
        </el-form-item>
        <div style="margin-bottom: 15px; text-align: right; color: var(--color-text-secondary); font-size: 13px;">
          预计处置损益: <span :class="disposeProfitLoss >= 0 ? 'value-text' : 'danger-text'">{{ disposeProfitLoss >= 0 ? '+' : '' }}{{ formatCurrency(disposeProfitLoss) }}</span>
        </div>
        <el-form-item label="处置日期" prop="disposeDate">
          <el-date-picker
            v-model="disposeForm.disposeDate"
            type="date"
            placeholder="选择处置日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="处置原因" prop="reason">
          <el-input
            v-model="disposeForm.reason"
            type="textarea"
            :rows="3"
            placeholder="请输入处置原因"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="disposeLoading" @click="disposeDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:execute'" type="danger" @click="submitDispose" :loading="disposeLoading">确认处置</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 资产拆分对话框 -->
    <AppDialog
      v-model="splitDialogVisible"
      title="资产拆分"
      mode="form"
      :close-on-click-modal="!splitLoading"
      :close-on-press-escape="!splitLoading"
      :show-close="!splitLoading"
      width="500px"
    >
      <el-form :model="splitForm" :rules="splitRules" ref="splitFormRef" label-width="110px">
        <el-form-item label="原资产编号">
          <span>{{ splitForm.assetCode }}</span>
        </el-form-item>
        <el-form-item label="原资产名称">
          <span>{{ splitForm.assetName }}</span>
        </el-form-item>
        <el-form-item label="资产总原值">
          <span class="value-text">{{ formatCurrency(splitForm.originalValue) }}</span>
        </el-form-item>
        <el-form-item label="拆分金额" prop="splitCost">
          <el-input-number v-model="splitForm.splitCost" :precision="2" :min="0.01" :max="splitForm.originalValue - 0.01" class="w-full"></el-input-number>
          <div style="font-size: 12px; color: var(--color-text-secondary); margin-top: 4px;">拆出部分的价值，剩余原值将被扣除</div>
        </el-form-item>
        <el-form-item label="新资产名称" prop="newAssetName">
          <el-input v-model="splitForm.newAssetName" placeholder="默认为：原名称-拆分X"></el-input>
        </el-form-item>
        <el-form-item label="新使用部门">
          <el-select v-model="splitForm.departmentId" placeholder="选填，默认同原资产" class="w-full" clearable>
            <el-option
              v-for="item in departmentOptions"
              :key="item.id"
              :label="item.name"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="新存放地点">
          <el-input v-model="splitForm.locationId" placeholder="选填，默认同原资产"></el-input>
        </el-form-item>
        <el-form-item label="新责任人">
          <el-input v-model="splitForm.custodian" placeholder="选填，默认同原资产"></el-input>
        </el-form-item>
        <el-form-item label="拆分原因" prop="reason">
          <el-input
            v-model="splitForm.reason"
            type="textarea"
            :rows="2"
            placeholder="请输入资产拆分的原因"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="splitLoading" @click="splitDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:update'" type="primary" @click="submitSplit" :loading="splitLoading">确认拆分</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 计提减值对话框 -->
    <AppDialog
      v-model="impairmentDialogVisible"
      title="计提资产减值"
      mode="form"
      :close-on-click-modal="!submitImpairmentLoading"
      :close-on-press-escape="!submitImpairmentLoading"
      :show-close="!submitImpairmentLoading"
      width="500px"
    >
      <el-form :model="impairmentForm" :rules="impairmentRules" ref="impairmentFormRef" label-width="100px">
        <el-alert
          title="当前资产净值"
          :description="'¥ ' + formatCurrency(impairmentForm.netValue)"
          type="warning"
          :closable="false"
          class="mb-20"
        />
        <el-form-item label="减值金额" prop="impairmentAmount">
          <el-input-number v-model="impairmentForm.impairmentAmount" :min="0.01" :max="impairmentForm.netValue" :precision="2" :step="100" class="w-full" />
        </el-form-item>
        <el-form-item label="减值日期" prop="impairmentDate">
          <el-date-picker v-model="impairmentForm.impairmentDate" type="date" value-format="YYYY-MM-DD" class="w-full" />
        </el-form-item>
        <el-form-item label="减值原因" prop="reason">
          <el-input v-model="impairmentForm.reason" type="textarea" :rows="3" placeholder="请输入发生减值的原因（如：损坏、技术淘汰等）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button :disabled="submitImpairmentLoading" @click="impairmentDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:update'" type="danger" @click="submitImpairment" :loading="submitImpairmentLoading">确认计提</el-button>
        </div>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableSkeleton from '@/components/common/TableSkeleton.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { formatLocalDate } from '@/utils/format';
import { parsePaginatedData, parseListData, parseDataObject } from '@/utils/responseParser';

import { ref, reactive, computed, onMounted, onActivated, watch } from 'vue';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, Edit, Check, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api';
import AssetCostSourcePicker from './AssetCostSourcePicker.vue';
import { loadAssetCategoryOptions } from './loadAssetCategoryOptions';
import { formatDate, formatCurrency } from '@/utils/helpers/formatters';
import { loadDepartmentOptions as loadCachedDepartmentOptions } from '@/utils/optionLoaders';
import { getApiErrorMessage } from '@/utils/errorHandler'
import { isActiveBaseCurrencyBank, baseCurrencyBankError } from '../components/baseCurrencyBankAccounts';


const router = useRouter();

// 数据加载状态
const loading = ref(false);
const showAdvancedSearch = ref(false);
const saveLoading = ref(false);
const transferLoading = ref(false);
const auditLoading = ref(false);
const validateAction = async (formRef, busy) => {
  if (!formRef.value || busy.value) return false;
  busy.value = true;
  try {
    const valid = await formRef.value.validate();
    if (valid) return true;
  } catch { /* Field errors are displayed by the form. */ }
  busy.value = false;
  return false;
};
const assetTableRef = ref(null);
const selectedAsset = ref(null);

// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize(10));
const currentPage = ref(1);

const pageTotals = computed(() => {
  let original = 0;
  let net = 0;
  for (const a of assetList.value) {
    original += Number(a.originalValue || 0);
    net += Number(a.netValue || 0);
  }
  return {
    count: assetList.value.length,
    original,
    net,
  };
});

const handleRowSelect = (row) => {
  selectedAsset.value = row;
};
const handleRowClick = (row) => {
  selectedAsset.value = row;
};
const handleRowDblClick = (row) => {
  selectedAsset.value = row;
  goToDetail(row.id);
};

// 表单相关
const dialogVisible = ref(false);
const formRequests = usePageRequestScope({ onLeave: () => { dialogVisible.value = false; } });
watch(dialogVisible, visible => { if (!visible) formRequests.start('edit'); }, { flush: 'sync' });
const dialogTitle = ref('新增固定资产');
const assetFormRef = ref(null);

// 调拨对话框
const transferDialogVisible = ref(false);
const transferDialogTitle = ref('资产调拨');
const transferFormRef = ref(null);
const transferForm = reactive({
  assetId: null,
  assetCode: '',
  assetName: '',
  originalDepartment: '',
  originalResponsible: '',
  originalLocation: '',
  newDepartment: '',
  newResponsible: '',
  newLocation: '',
  transferDate: formatLocalDate(new Date()),
  transferReason: '',
  notes: ''
});

// 调拨表单验证规则
const transferRules = {
  newDepartment: [{ required: true, message: '请选择调拨部门', trigger: 'change' }],
  newResponsible: [{ required: true, message: '请输入新责任人', trigger: 'blur' }],
  newLocation: [{ required: true, message: '请输入新存放地点', trigger: 'blur' }],
  transferDate: [{ required: true, message: '请选择调拨日期', trigger: 'change' }]
};

// 处置对话框
const disposeDialogVisible = ref(false);
const disposeLoading = ref(false);
const disposeFormRef = ref(null);
const disposeForm = reactive({
  assetId: null,
  assetCode: '',
  assetName: '',
  netValue: 0,
  disposeType: 'scrap',
  disposeAmount: 0,
  bankAccountId: null,
  disposeDate: formatLocalDate(new Date()),
  reason: ''
});
const bankAccountOptions = ref([]);

// 处置损益计算
const disposeProfitLoss = computed(() => {
  return (disposeForm.disposeAmount || 0) - (disposeForm.netValue || 0);
});

// 处置表单验证规则
const disposeRules = {
  disposeType: [{ required: true, message: '请选择处置方式', trigger: 'change' }],
  disposeDate: [{ required: true, message: '请选择处置日期', trigger: 'change' }],
  reason: [{ required: true, message: '请输入处置原因', trigger: 'blur' }],
  bankAccountId: [
    {
      validator: (_rule, value, callback) => {
        if (Number(disposeForm.disposeAmount || 0) > 0 && !value) {
          callback(new Error('请选择收款银行账户'));
          return;
        }
        callback();
      },
      trigger: 'change'
    }
  ]
};

// 拆分对话框
const splitDialogVisible = ref(false);
const splitLoading = ref(false);
const splitFormRef = ref(null);
const splitForm = reactive({
  assetId: null,
  assetCode: '',
  assetName: '',
  originalValue: 0,
  splitCost: 0,
  newAssetName: '',
  departmentId: '',
  locationId: '',
  custodian: '',
  reason: ''
});

// 拆分表单验证规则
const splitRules = {
  splitCost: [{ required: true, message: '请输入拆分金额', trigger: 'blur' }]
};

// 减值对话框
const impairmentDialogVisible = ref(false);
const submitImpairmentLoading = ref(false);
const mutationBusy = computed(() => saveLoading.value || auditLoading.value || transferLoading.value || disposeLoading.value || splitLoading.value || submitImpairmentLoading.value);
const impairmentFormRef = ref(null);
const impairmentForm = reactive({
  assetId: null,
  netValue: 0,
  impairmentAmount: 0,
  impairmentDate: '',
  reason: ''
});
const impairmentRules = {
  impairmentAmount: [{ required: true, message: '请输入减值金额', trigger: 'blur' }],
  impairmentDate: [{ required: true, message: '请选择减值日期', trigger: 'change' }],
  reason: [{ required: true, message: '请输入减值原因', trigger: 'blur' }]
};

// 数据列表
const assetList = ref([]);
const categoryOptions = ref([]);
const departmentOptions = ref([]);

// 资产统计信息
const assetStats = reactive({
  total: 0,
  totalValue: 0,
  netValue: 0,
  inUseCount: 0,
  idleCount: 0,
  underRepairCount: 0
});

// 搜索表单
const searchForm = reactive({
  assetCode: '',
  assetName: '',
  categoryId: '',
  status: ''
});

// 资产表单
const assetForm = reactive({
  id: null,
  acquisitionEntryItemId: null,
  assetCode: '',
  assetName: '',
  categoryId: null,
  purchaseDate: formatLocalDate(new Date()),
  originalValue: 0,
  netValue: 0,
  usefulLife: 5,
  salvageRate: 5.0,
  depreciationMethod: 'straight_line',
  location: '',
  department: '',
  responsible: '',
  status: 'in_use',
  notes: ''
});

// 表单验证规则
const assetRules = {
  acquisitionEntryItemId: [{ required: true, message: '请选择取得成本凭证明细', trigger: 'change' }],
  /* assetCode 设置为非必填，后端自动生成如果在前端没提供的情况下 */
  assetCode: [],
  assetName: [
    { required: true, message: '请输入资产名称', trigger: 'blur' }
  ],
  categoryId: [
    { required: true, message: '请选择资产类别', trigger: 'change' }
  ],
  purchaseDate: [
    { required: true, message: '请选择购入日期', trigger: 'change' }
  ],
  originalValue: [
    { required: true, message: '请输入资产原值', trigger: 'blur' }
  ],
  usefulLife: [
    { required: true, message: '请输入预计使用年限', trigger: 'blur' }
  ],
  depreciationMethod: [
    { required: true, message: '请选择折旧方法', trigger: 'change' }
  ],
  location: [
    { required: true, message: '请输入存放地点', trigger: 'blur' }
  ],
  department: [
    { required: true, message: '请选择使用部门', trigger: 'change' }
  ],
  status: [
    { required: true, message: '请选择资产状态', trigger: 'change' }
  ]
};

import { getAssetStatusText, getAssetStatusColor } from '@/constants/systemConstants'

// 获取状态类型
const getStatusType = (status) => {
  return getAssetStatusColor(status);
};

// 获取状态文本
const getStatusText = (status) => {
  return getAssetStatusText(status);
};

// 判断资产是否已处置（任何形式）
const isDisposed = (status) => {
  return ['disposed', 'sold', 'transferred', 'donated', '报废', '已处置', '已出售', '已转让', '已捐赠'].includes(status);
};

const isApprovedAsset = (row) => row?.auditStatus === 'approved';

const canFinanceOperateAsset = (row) => {
  return isApprovedAsset(row) && !isDisposed(row?.status);
};

const canImpairAsset = (row) => {
  return canFinanceOperateAsset(row) && ['in_use', 'idle', '在用', '闲置'].includes(row?.status);
};

const canUnauditAsset = (row) => {
  return isApprovedAsset(row) && !isDisposed(row?.status);
};


// 加载资产列表
let assetsListRequestSeq = 0;
const loadAssets = async () => {
  const requestSeq = ++assetsListRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value,
      assetCode: searchForm.assetCode,
      assetName: searchForm.assetName,
      categoryId: searchForm.categoryId,
      status: searchForm.status
    };

    const response = await financeApi.getAssets(params);
    if (requestSeq !== assetsListRequestSeq) return;

    // 使用统一的响应解析工具
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });

    // 处理返回的日期格式和字段映射
    list.forEach(asset => {
      // 日期格式化
      if (asset.purchaseDate || asset.acquisitionDate) {
        asset.purchaseDate = formatDate(asset.purchaseDate || asset.acquisitionDate);
      }

      // 字段映射适配
      asset.assetCode = asset.assetCode || '';
      asset.assetName = asset.assetName || '';
      asset.categoryName = asset.categoryName || '';
      asset.originalValue = asset.originalValue !== undefined ? asset.originalValue : (asset.acquisitionCost !== undefined ? asset.acquisitionCost : (asset.acquisitionCost || 0));
      asset.netValue = asset.netValue !== undefined ? asset.netValue : (asset.currentValue !== undefined ? asset.currentValue : (asset.currentValue || 0));
      asset.location = asset.location || asset.locationId || asset.locationName || '';
      asset.department = asset.department || asset.departmentId || asset.departmentName || '';
      asset.responsible = asset.responsible || asset.custodian || '';
      asset.auditStatus = asset.auditStatus || 'draft';
    });

    assetList.value = list;
    total.value = totalCount;

    if (selectedAsset.value?.id) {
      selectedAsset.value =
        assetList.value.find((item) => item.id === selectedAsset.value.id) ||
        assetList.value[0] ||
        null;
    } else if (assetList.value.length > 0) {
      selectedAsset.value = assetList.value[0];
    } else {
      selectedAsset.value = null;
    }

    // 加载资产统计信息
    loadAssetStats();
  } catch (error) {
    console.error('加载资产列表失败:', error);
    ElMessage.error('加载资产列表失败');
    assetList.value = [];
    selectedAsset.value = null;
    total.value = 0;
  } finally {
    loading.value = false;
  }
};

// 加载资产类别选项
const loadCategoryOptions = async () => {
  try {
    categoryOptions.value = await loadAssetCategoryOptions(financeApi);
  } catch (error) {
    console.error('加载资产类别列表失败:', error);
    ElMessage.error('加载资产类别列表失败');
    categoryOptions.value = [];
  }
};

// 加载部门选项
const loadDepartmentOptions = async () => {
  try {
    departmentOptions.value = await loadCachedDepartmentOptions();
  } catch (error) {
    console.error('加载部门列表失败:', error);
    ElMessage.error('加载部门列表失败');
    departmentOptions.value = [];
  }
};

const loadBankAccountOptions = async () => {
  try {
    const response = await financeApi.getAssetDisposalAccounts();
    bankAccountOptions.value = parseListData(response, { enableLog: false }).filter(isActiveBaseCurrencyBank);
  } catch (error) {
    console.error('加载银行账户失败:', error);
    bankAccountOptions.value = [];
  }
};

// 加载资产统计信息
const loadAssetStats = async () => {
  try {
    const response = await financeApi.getAssetStats();
    const statsData = parseDataObject(response, { enableLog: false });
    if (statsData) {
      Object.assign(assetStats, statsData);
    }
  } catch (error) {
    console.error('加载资产统计信息失败:', error);
  }
};

// 搜索资产
const searchAssets = () => {
  currentPage.value = 1;
  loadAssets();
};

// 重置搜索条件
const resetSearch = () => {
  searchForm.assetCode = '';
  searchForm.assetName = '';
  searchForm.categoryId = '';
  searchForm.status = '';
  searchAssets();
};

// 新增资产
const showAddDialog = () => {
  if (mutationBusy.value) return;
  formRequests.start('edit');
  dialogTitle.value = '新增固定资产';
  resetAssetForm();
  dialogVisible.value = true;
};

// 根据所选类别自动获取编号，并同步类别的默认设置
const onCategoryChange = () => {
  if (!assetForm.id && assetForm.categoryId) {
    // 自动获取编号
    if (!assetForm.assetCode) generateCode();

    // 同步类别默认设置
    const category = categoryOptions.value.find(c => c.id === assetForm.categoryId);
    if (category) {
      const usefulLife = category.defaultUsefulLife;
      if (usefulLife) assetForm.usefulLife = usefulLife;

      const salvageRate = category.defaultSalvageRate;
      if (salvageRate !== undefined) assetForm.salvageRate = Number(salvageRate);

      const depMethod = category.defaultDepreciationMethod;
      if (depMethod) {
        // 数据库返回的是中文，前端表单需要英文 key
        const methodMap = {
          '直线法': 'straight_line',
          '双倍余额递减法': 'double_declining',
          '年数总和法': 'sum_of_years',
          '不计提': 'no_depreciation',
          '工作量法': 'workload'
        };
        assetForm.depreciationMethod = methodMap[depMethod] || depMethod;
      }
    }
  }
};

// 获取自动生成的编号
const generateCode = async () => {
  const categoryId = assetForm.categoryId;
  try {
    const params = categoryId ? { categoryId } : {};
    const res = await financeApi.generateAssetCode(params);
    if (!dialogVisible.value || assetForm.id || assetForm.categoryId !== categoryId) return;
    if (res.data && res.data.code) {
      assetForm.assetCode = res.data.code;
      ElMessage.success('自动生成编号成功');
    }
  } catch {
    ElMessage.error('自动生成编号失败');
  }
};

// 详情页跳转
const goToDetail = (id) => {
  router.push(`/finance/assets/detail/${id}`);
};

// 编辑资产
const handleEdit = async (row) => {
  if (mutationBusy.value) return;
  if (row.auditStatus === 'approved' || isDisposed(row.status)) return;
  const isCurrent = formRequests.start('edit');

  try {
    const response = await financeApi.getAsset(row.id);
    if (!isCurrent()) return;
    const asset = response.data;

    resetAssetForm();

    // 处理日期格式
    if (asset.purchaseDate) {
      asset.purchaseDate = formatDate(asset.purchaseDate);
    }

    // 确保数值字段为数字类型
    if (asset.originalValue) asset.originalValue = parseFloat(asset.originalValue);
    if (asset.netValue) asset.netValue = parseFloat(asset.netValue);
    if (asset.usefulLife) asset.usefulLife = parseInt(asset.usefulLife);
    if (asset.salvageRate) asset.salvageRate = parseFloat(asset.salvageRate);
    if (asset.categoryId) asset.categoryId = parseInt(asset.categoryId);

    // 填充表单数据
    Object.assign(assetForm, asset);
    dialogTitle.value = '编辑固定资产';
    dialogVisible.value = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取资产详情失败:', error);
    ElMessage.error('获取资产详情失败');
  }
};

// 下拉菜单命令分发
const handleMoreCommand = (command, row) => {
  if (mutationBusy.value) return;
  if (['impairment', 'transfer', 'split', 'dispose'].includes(command) && !canFinanceOperateAsset(row)) {
    ElMessage.warning('资产审核通过后才能执行该操作');
    return;
  }
  if (command === 'impairment' && !canImpairAsset(row)) {
    ElMessage.warning('只有在用或闲置资产可以计提减值');
    return;
  }
  if (command === 'unaudit' && !canUnauditAsset(row)) {
    ElMessage.warning('当前资产不能反审核');
    return;
  }

  switch (command) {
    case 'impairment': handleImpairment(row); break;
    case 'transfer': handleTransfer(row); break;
    case 'split': handleSplit(row); break;
    case 'dispose': handleDispose(row); break;
    case 'unaudit': handleAudit(row, 'reject'); break;
  }
};

// 审核/反审核资产
const handleAudit = async (row, action) => {
  if (auditLoading.value || batchBusy.value || !row || isDisposed(row.status)) return;
  auditLoading.value = true;
  const actionText = action === 'approve' ? '审核' : '反审核';
  try {
    await ElMessageBox.confirm(
      `确定要${actionText}资产 "${row.assetName}" 吗？${action === 'approve' ? '审核后将不可编辑。' : '反审核后可以重新编辑。'}`,
      `确认${actionText}`,
      { type: 'warning' }
    );
    await financeApi.auditAsset(row.id, { action });
    ElMessage.success(`${row.assetName} ${actionText}成功`);
    await loadAssets();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    console.error(`${actionText}失败:`, error);
    ElMessage.error(getApiErrorMessage(error, `${actionText}失败`));
  } finally {
    auditLoading.value = false;
  }
};

// 处理资产调拨
const handleTransfer = (row) => {
  if (!canFinanceOperateAsset(row)) {
    ElMessage.warning('资产审核通过后才能调拨');
    return;
  }
  // 填充调拨表单数据
  transferForm.assetId = row.id;
  transferForm.assetCode = row.assetCode;
  transferForm.assetName = row.assetName;
  transferForm.originalDepartment = row.department;
  transferForm.originalResponsible = row.responsible;
  transferForm.originalLocation = row.location;
  transferForm.newDepartment = '';
  transferForm.newResponsible = '';
  transferForm.newLocation = '';
  transferForm.transferDate = formatLocalDate(new Date());
  transferForm.transferReason = '';
  transferForm.notes = '';

  // 显示调拨对话框
  transferDialogVisible.value = true;
};

// 提交资产调拨
const submitTransfer = async () => {
  if (!await validateAction(transferFormRef, transferLoading)) return;
      try {
        await financeApi.transferAsset(transferForm.assetId, { ...transferForm });
        ElMessage.success('资产调拨成功');
        transferDialogVisible.value = false;
        loadAssets(); // 重新加载资产列表
      } catch (error) {
        console.error('资产调拨失败:', error);
        ElMessage.error(getApiErrorMessage(error, '资产调拨失败'));
      } finally {
        transferLoading.value = false;
      }
};

// 处理资产拆分
const handleSplit = (row) => {
  if (!canFinanceOperateAsset(row)) {
    ElMessage.warning('资产审核通过后才能拆分');
    return;
  }
  splitForm.assetId = row.id;
  splitForm.assetCode = row.assetCode;
  splitForm.assetName = row.assetName;
  splitForm.originalValue = row.originalValue || 0;
  splitForm.splitCost = 0;
  splitForm.newAssetName = '';
  splitForm.departmentId = '';
  splitForm.locationId = '';
  splitForm.custodian = '';
  splitForm.reason = '';

  splitDialogVisible.value = true;
};

// 提交资产拆分
const submitSplit = async () => {
  if (!await validateAction(splitFormRef, splitLoading)) return;
  try {
      if (!Number.isFinite(Number(splitForm.splitCost)) || Number(splitForm.splitCost) <= 0 || Number(splitForm.splitCost) >= Number(splitForm.originalValue)) {
        ElMessage.warning('拆分金额必须大于0且小于原资产总原值');
        return;
      }
      try {
        await financeApi.splitAsset(splitForm.assetId, {
          splitCost: Number(splitForm.splitCost),
          newAssetName: splitForm.newAssetName,
          departmentId: splitForm.departmentId || null,
          locationId: splitForm.locationId || null,
          custodian: splitForm.custodian,
          reason: splitForm.reason,
        });
        ElMessage.success('资产拆分成功');
        splitDialogVisible.value = false;
        loadAssets(); // 重新加载资产列表
      } catch (error) {
        console.error('资产拆分失败:', error);
        ElMessage.error(getApiErrorMessage(error, '资产拆分失败'));
      }
  } finally {
    splitLoading.value = false;
  }
};

// 处理资产减值
const handleImpairment = (row) => {
  if (!canImpairAsset(row)) {
    ElMessage.warning('只有已审核且在用或闲置的资产可以计提减值');
    return;
  }
  impairmentForm.assetId = row.id;
  impairmentForm.netValue = row.netValue || 0;
  impairmentForm.impairmentAmount = 0;
  impairmentForm.impairmentDate = formatLocalDate(new Date());
  impairmentForm.reason = '';

  impairmentDialogVisible.value = true;
};

// 提交资产减值
const submitImpairment = async () => {
  if (!await validateAction(impairmentFormRef, submitImpairmentLoading)) return;
  try {
      if (!Number.isFinite(Number(impairmentForm.impairmentAmount)) || Number(impairmentForm.impairmentAmount) <= 0) {
        ElMessage.warning('减值金额必须大于0');
        return;
      }
      if (impairmentForm.impairmentAmount > impairmentForm.netValue) {
        ElMessage.error('减值金额不能大于当前净值');
        return;
      }

      try {
        await financeApi.impairAsset(impairmentForm.assetId, {
          impairmentAmount: Number(impairmentForm.impairmentAmount),
          impairmentDate: impairmentForm.impairmentDate,
          reason: impairmentForm.reason,
        });
        ElMessage.success('减值计提成功');
        impairmentDialogVisible.value = false;
        loadAssets(); // 重新加载资产列表
      } catch (error) {
        ElMessage.error(getApiErrorMessage(error, '减值计提失败'));
      }
  } finally {
    submitImpairmentLoading.value = false;
  }
};

// 处理资产处置
const handleDispose = (row) => {
  if (!canFinanceOperateAsset(row)) {
    ElMessage.warning('资产审核通过后才能处置');
    return;
  }
  disposeForm.assetId = row.id;
  disposeForm.assetCode = row.assetCode;
  disposeForm.assetName = row.assetName;
  disposeForm.netValue = row.netValue || 0;
  disposeForm.disposeType = 'scrap';
  disposeForm.disposeAmount = 0;
  disposeForm.bankAccountId = null;
  disposeForm.disposeDate = formatLocalDate(new Date());
  disposeForm.reason = '';

  if (bankAccountOptions.value.length === 0) {
    loadBankAccountOptions();
  }
  disposeDialogVisible.value = true;
};

// 提交资产处置
const submitDispose = async () => {
  if (!await validateAction(disposeFormRef, disposeLoading)) return;
  try {
  if (Number(disposeForm.disposeAmount) > 0 && baseCurrencyBankError(bankAccountOptions.value, disposeForm.bankAccountId)) {
    ElMessage.warning('请选择可用的人民币银行账户');
    return;
  }

  if (!Number.isFinite(Number(disposeForm.disposeAmount)) || Number(disposeForm.disposeAmount) < 0) {
    ElMessage.warning('处置金额必须为非负数');
    return;
  }
    const disposeMethodMap = {
      scrap: '报废',
      sale: '出售',
      damage: '报废',
      other: '其他'
    };
    const payload = {
      disposalMethod: disposeMethodMap[disposeForm.disposeType] || '其他',
      disposalAmount: disposeForm.disposeAmount,
      bankAccountId: disposeForm.bankAccountId,
      disposalDate: disposeForm.disposeDate,
      disposalReason: disposeForm.reason,
    };
    await financeApi.disposeAsset(disposeForm.assetId, payload);
    ElMessage.success('资产处置成功');
    disposeDialogVisible.value = false;
    loadAssets(); // 重新加载资产列表
  } catch (error) {
    console.error('资产处置失败:', error);
    const msg = getApiErrorMessage(error, '请稍后重试');
    ElMessage.error('资产处置失败: ' + msg);
  } finally {
    disposeLoading.value = false;
  }
};

// 保存资产
const saveAsset = async () => {
  if (!await validateAction(assetFormRef, saveLoading)) return;
  try {
      if (!Number.isFinite(Number(assetForm.originalValue)) || Number(assetForm.originalValue) <= 0) {
        ElMessage.warning('资产原值必须大于0');
        return;
      }
      if (!Number.isInteger(Number(assetForm.usefulLife)) || Number(assetForm.usefulLife) <= 0) {
        ElMessage.warning('使用年限必须为正整数');
        return;
      }
      if (!Number.isFinite(Number(assetForm.salvageRate)) || Number(assetForm.salvageRate) < 0 || Number(assetForm.salvageRate) > 100) {
        ElMessage.warning('残值率必须在0到100之间');
        return;
      }
      try {
        // 如果是新增，设置初始净值等于原值
        if (!assetForm.id) {
          assetForm.netValue = assetForm.originalValue;
        }

        // 准备提交的数据
        const data = Object.fromEntries([
          'assetCode', 'assetName', 'categoryId', 'purchaseDate', 'originalValue',
          'netValue', 'usefulLife', 'salvageRate', 'depreciationMethod', 'location',
          'department', 'responsible', 'status', 'notes', 'acquisitionEntryItemId',
        ].map(key => [key, assetForm[key]]));

        if (assetForm.id) {
          // 更新
          await financeApi.updateAsset(assetForm.id, data);
          ElMessage.success('更新成功');
        } else {
          // 新增
          await financeApi.createAsset(data);
          ElMessage.success('添加成功');
        }
        dialogVisible.value = false;
        loadAssets();
      } catch (error) {
        console.error('保存资产失败:', error);
        ElMessage.error(getApiErrorMessage(error, '保存资产失败'));
      }
  } finally {
    saveLoading.value = false;
  }
};

// 重置资产表单
const resetAssetForm = () => {
  if (assetFormRef.value) assetFormRef.value.resetFields();
  assetForm.id = null;
  assetForm.acquisitionEntryItemId = null;
  assetForm.assetCode = '';
  assetForm.assetName = '';
  assetForm.categoryId = null;
  assetForm.purchaseDate = formatLocalDate(new Date());
  assetForm.originalValue = 0;
  assetForm.netValue = 0;
  assetForm.usefulLife = 5;
  assetForm.salvageRate = 5.0;
  assetForm.depreciationMethod = 'straight_line';
  assetForm.location = '';
  assetForm.department = '';
  assetForm.responsible = '';
  assetForm.status = 'in_use';
  assetForm.notes = '';

  assetFormRef.value?.clearValidate();
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  loadAssets();
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
  loadAssets();
};

// 页面加载时执行
let activatedOnce = false;
onMounted(() => {
  loadAssets();
  loadCategoryOptions();
  loadDepartmentOptions();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadAssets();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(assetList, assetTableRef)
const batchActions = createFinanceBatchActions('assets', financeApi, { isDisposed, canUnauditAsset })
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

.value-text {
  color: var(--el-color-success);
  font-weight: bold;
}

.danger-text {
  color: var(--el-color-danger);
  font-weight: bold;
}

/* 序时簿容器与工具栏样式 */
.journal-card {
  margin-top: 16px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background-color: var(--el-fill-color-light, #f8fafc);
  border: 1px solid var(--el-border-color-lighter, #ebeef5);
  border-radius: 4px;
  margin-bottom: 12px;
}

.journal-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}

.journal-heading strong {
  font-size: 15px;
  color: var(--el-text-color-primary, #303133);
}

.journal-hint {
  font-size: 13px;
  color: var(--el-text-color-secondary, #909399);
}

.journal-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.journal-selection {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 8px 16px;
  background-color: var(--el-color-primary-light-9, #ecf5ff);
  border: 1px dashed var(--el-color-primary-light-5, #a0cfff);
  border-radius: 4px;
  margin-bottom: 12px;
  font-size: 13px;
}

.journal-selection strong {
  color: var(--el-color-primary, #409eff);
}

.journal-count {
  margin-left: auto;
  color: var(--el-text-color-secondary, #909399);
}

.journal-totals {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 12px 16px;
  background-color: var(--el-fill-color-lighter, #fafafa);
  border-top: 1px solid var(--el-border-color-lighter, #ebeef5);
  font-size: 13px;
  margin-top: 12px;
}

.journal-pagination-note {
  margin-left: auto;
  color: var(--el-text-color-placeholder, #c0c4cc);
}

</style>

<style>
/* 资产列表表格统一样式 - 单元格不换行，超出省略 */
.assets-container .el-table .el-table__cell > .cell {
  white-space: nowrap !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
}

.assets-container .el-table .cell-link {
  display: inline !important;
  max-width: 100% !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}
</style>
