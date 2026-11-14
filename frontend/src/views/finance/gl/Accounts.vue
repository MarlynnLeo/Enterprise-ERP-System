<!--
/**
 * Accounts.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page accounts-container">
    <PageHeader title="会计科目" subtitle="管理会计科目与账户">
      <template #actions>
<el-button
          type="primary"
          :icon="Plus"
          @click="showAddDialog"
          v-permission="'finance:accounts:create'">
          新增科目
        </el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchAccounts"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="科目编码">
          <el-input  v-model="searchForm.account_code" placeholder="输入科目编码" clearable ></el-input>
        </el-form-item>
        <el-form-item label="科目名称">
          <el-input  v-model="searchForm.account_name" placeholder="输入科目名称" clearable ></el-input>
        </el-form-item>
        <el-form-item label="科目类型">
          <el-select v-model="searchForm.account_type" placeholder="选择科目类型" clearable>
            <el-option label="资产" value="资产"></el-option>
            <el-option label="负债" value="负债"></el-option>
            <el-option label="所有者权益" value="所有者权益"></el-option>
            <el-option label="收入" value="收入"></el-option>
            <el-option label="成本" value="成本"></el-option>
            <el-option label="费用" value="费用"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ accountStats.totalCount }}</div>
        <div class="stat-label">科目总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ accountStats.activeCount }}</div>
        <div class="stat-label">正常启用科目</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ accountStats.debitCount }}</div>
        <div class="stat-label">资产/成本/费用类</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-warning">{{ accountStats.creditCount }}</div>
        <div class="stat-label">负债/权益/收入类</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>会计科目序时台账</strong>
          <TableInteractionHelp content="维护企业会计科目体系、核算属性与借贷方向。勾选可多选，单击行选中科目办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              type="primary"
              size="small"
              :icon="Plus"
              @click="showAddDialog"
              v-permission="'finance:accounts:create'"
            >
              新增科目
            </el-button>
            <el-button
              v-if="selectedAccount && !selectedAccount.isActive && canUpdate"
              v-permission="'finance:accounts:update'"
              type="warning"
              plain
              size="small"
              :icon="Edit"
              @click="handleEdit(selectedAccount)"
            >
              编辑科目
            </el-button>
            <el-button
              v-if="selectedAccount && selectedAccount.isActive && canCreate"
              v-permission="'finance:accounts:create'"
              type="success"
              plain
              size="small"
              :icon="Plus"
              @click="addChild(selectedAccount)"
            >
              添加子科目
            </el-button>
            <el-popconfirm
              v-if="selectedAccount && canUpdate"
              :title="selectedAccount.isActive ? '确定要禁用该会计科目吗？' : '确定要启用该会计科目吗？'"
              @confirm="handleToggleStatus(selectedAccount)"
              :confirm-button-type="selectedAccount.isActive ? 'danger' : 'success'"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:accounts:update'"
                  :disabled="loading || saveLoading || togglingId !== null"
                  :loading="togglingId === selectedAccount.id"
                  :type="selectedAccount.isActive ? 'danger' : 'success'"
                  plain
                  size="small"
                >
                  {{ selectedAccount.isActive ? '禁用科目' : '启用科目' }}
                </el-button>
              </template>
            </el-popconfirm>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadAccounts"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadAccounts"
            :loading="loading || saveLoading || togglingId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saveLoading || togglingId !== null) || busy" @click="loadAccounts">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedAccount">
            <span>已选科目：<strong>{{ selectedAccount.accountCode }}</strong></span>
            <span>名称：<strong>{{ selectedAccount.accountName }}</strong></span>
            <span>类型：<strong>{{ selectedAccount.accountType }}</strong></span>
            <span>方向：<strong>{{ selectedAccount.isDebit ? '借' : '贷' }}</strong></span>
            <span>
              状态：
              <el-tag :type="selectedAccount.isActive ? 'success' : 'info'" size="small">
                {{ selectedAccount.isActive ? '启用' : '禁用' }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 个科目</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="accountTableRef"
          :data="accountList"
          class="journal-table table-row-click w-full"
          row-key="id"
          border
          stripe
          highlight-current-row
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          v-loading="loading"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left" :selectable="() => (!loading) && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无会计科目数据" />
          </template>
          <el-table-column prop="accountCode" label="科目编码" min-width="220">
            <template #default="{ row }">
              <span :style="{ paddingLeft: `${row.level * 20}px` }" :title="row.fullPath">{{ row.accountCode }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="accountName" label="科目名称" min-width="180" show-overflow-tooltip />
          <el-table-column prop="accountType" label="科目类型" width="130" align="center" />
          <el-table-column label="借/贷方向" width="100" align="center">
            <template #default="scope">
              {{ scope.row.isDebit ? '借' : '贷' }}
            </template>
          </el-table-column>
          <el-table-column prop="description" label="描述" min-width="200" show-overflow-tooltip />
          <el-table-column label="辅助核算" width="220">
            <template #default="scope">
              <el-tag v-if="scope.row.hasCustomer" size="small" type="warning" class="mr-1">客户</el-tag>
              <el-tag v-if="scope.row.hasSupplier" size="small" type="info" class="mr-1">供应商</el-tag>
              <el-tag v-if="scope.row.hasEmployee" size="small" type="success" class="mr-1">员工</el-tag>
              <el-tag v-if="scope.row.hasDepartment" size="small" type="primary" class="mr-1">部门</el-tag>
              <el-tag v-if="scope.row.hasProject" size="small" type="danger" class="mr-1">项目</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="100" align="center">
            <template #default="scope">
              <el-tag :type="scope.row.isActive ? 'success' : 'info'" size="small">
                {{ scope.row.isActive ? '启用' : '禁用' }}
              </el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页科目：<strong>{{ accountList.length }} 个</strong></span>
        <span>科目总计：<strong>{{ total }} 个</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-wrapper">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(parseInt(total) || 0, 0)"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 添加/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      mode="form"
      width="600px"
      :show-close="!saveLoading"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
    >
      <el-form :model="accountForm" :rules="accountRules" ref="accountFormRef" :disabled="saveLoading" label-width="100px">
        <el-form-item label="科目编码" prop="accountCode">
          <el-input v-model="accountForm.accountCode" placeholder="请输入科目编码" :disabled="!isAdding"></el-input>
        </el-form-item>
        <el-form-item label="科目名称" prop="accountName">
          <el-input v-model="accountForm.accountName" placeholder="请输入科目名称"></el-input>
        </el-form-item>
        <el-form-item label="科目类型" prop="accountType">
          <el-select v-model="accountForm.accountType" placeholder="请选择科目类型" class="w-full" @change="handleAccountTypeChange">
            <el-option label="资产" value="资产"></el-option>
            <el-option label="负债" value="负债"></el-option>
            <el-option label="所有者权益" value="所有者权益"></el-option>
            <el-option label="收入" value="收入"></el-option>
            <el-option label="成本" value="成本"></el-option>
            <el-option label="费用" value="费用"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="借/贷方向" prop="isDebit">
          <el-radio-group v-model="accountForm.isDebit">
            <el-radio :value="true">借</el-radio>
            <el-radio :value="false">贷</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="父科目" prop="parentId" v-if="isAdding">
          <el-cascader
            v-model="accountForm.parentId"
            :options="accountOptions"
            :props="{
              checkStrictly: true,
              value: 'id',
              label: 'fullName',
              emitPath: false
            }"
            placeholder="请选择父科目"
            clearable
            class="w-full"
          >
          </el-cascader>
        </el-form-item>
        <el-form-item label="辅助核算">
          <div style="display: flex; gap: 15px; flex-wrap: wrap;">
            <el-checkbox v-model="accountForm.hasCustomer">客户核算</el-checkbox>
            <el-checkbox v-model="accountForm.hasSupplier">供应商核算</el-checkbox>
            <el-checkbox v-model="accountForm.hasEmployee">员工核算</el-checkbox>
            <el-checkbox v-model="accountForm.hasDepartment">部门核算</el-checkbox>
            <el-checkbox v-model="accountForm.hasProject">项目核算</el-checkbox>
          </div>
        </el-form-item>
        <el-form-item label="状态" prop="isActive">
          <el-switch v-model="accountForm.isActive" active-text="启用" inactive-text="禁用"></el-switch>
        </el-form-item>
        <el-form-item label="描述" prop="description">
          <el-input
            v-model="accountForm.description"
            type="textarea"
            :rows="3"
            placeholder="请输入描述"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="accountForm.id ? 'finance:accounts:update' : 'finance:accounts:create'" type="primary" @click="saveAccount" :loading="saveLoading">确认</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { parseListData } from '@/utils/responseParser';
import { buildAccountTree, filterAccountTree } from '@/utils/accountTree';

import { ref, reactive, computed, onMounted, nextTick, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { getApiErrorMessage } from '@/utils/errorHandler';
import { Plus, Edit, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api';
import { useAuthStore } from '@/stores/auth'


// 权限store
const authStore = useAuthStore()

// 权限计算属性（修复：之前未定义导致 TypeError: Cannot convert object to primitive value）
const canCreate = computed(() => authStore.hasPermission('finance:accounts:create'));
const canUpdate = computed(() => authStore.hasPermission('finance:accounts:update'));

// 数据加载状态
const loading = ref(false);
const saveLoading = ref(false);
const togglingId = ref(null);
let accountLoadVersion = 0;

// 分页相关
const pageSize = ref(getThemeDefaultPageSize(10));
const currentPage = ref(1);

// 表单相关
const dialogVisible = ref(false);
const dialogTitle = ref('新增会计科目');
const isAdding = ref(true);
const accountFormRef = ref(null);

// 会计科目列表
const accountTree = ref([]);
const accountOptions = computed(() => accountTree.value);
const accountTableRef = ref(null);
const selectedAccount = ref(null);

// 统计卡片指标
const accountStats = computed(() => {
  let totalCount = 0;
  let activeCount = 0;
  let debitCount = 0;
  let creditCount = 0;

  const traverse = (nodes) => {
    nodes.forEach(node => {
      totalCount += 1;
      if (node.isActive) activeCount += 1;
      if (['资产', '成本', '费用'].includes(node.accountType)) {
        debitCount += 1;
      } else {
        creditCount += 1;
      }
      if (node.children && node.children.length) {
        traverse(node.children);
      }
    });
  };
  traverse(accountTree.value || []);

  return { totalCount, activeCount, debitCount, creditCount };
});

// 行选择与双击交互
const handleRowSelect = (row) => {
  selectedAccount.value = row || null;
};
const handleRowClick = (row) => {
  selectedAccount.value = row || null;
};
const handleRowDblClick = (row) => {
  selectedAccount.value = row || null;
  if (!row) return;
  if (!row.isActive && canUpdate.value) {
    handleEdit(row);
  } else if (row.isActive && canCreate.value) {
    addChild(row);
  }
};

// 搜索表单
const searchForm = reactive({
  account_code: '',
  account_name: '',
  account_type: ''
});
const appliedSearch = ref({ ...searchForm });
const flattenAccountRows = (nodes, level = 0, parentPath = []) => nodes.flatMap(node => {
  const { children, ...record } = node;
  const path = [...parentPath, record.accountName];
  return [
    { ...record, level, fullPath: path.join(' / ') },
    ...flattenAccountRows(children || [], level + 1, path)
  ];
});
const filteredAccounts = computed(() => flattenAccountRows(filterAccountTree(accountTree.value, appliedSearch.value)));
const total = computed(() => filteredAccounts.value.length);
const accountList = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  return filteredAccounts.value.slice(start, start + pageSize.value);
});
watch(accountList, rows => {
  if (!selectedAccount.value) return;
  selectedAccount.value = rows.find(row => String(row.id) === String(selectedAccount.value.id)) || null;
  accountTableRef.value?.setCurrentRow?.(selectedAccount.value);
}, { flush: 'post' });

// 会计科目表单初始构造
const createInitialAccountForm = () => ({
  id: null,
  accountCode: '',
  accountName: '',
  accountType: '资产',
  parentId: null,
  isDebit: true,
  isActive: true,
  description: '',
  hasCustomer: false,
  hasSupplier: false,
  hasEmployee: false,
  hasDepartment: false,
  hasProject: false,
});

// 会计科目表单
const accountForm = reactive(createInitialAccountForm());

// 表单验证规则
const accountRules = {
  accountCode: [
    { required: true, message: '请输入科目编码', trigger: 'blur' },
    { min: 1, max: 20, message: '长度在1到20个字符', trigger: 'blur' }
  ],
  accountName: [
    { required: true, message: '请输入科目名称', trigger: 'blur' },
    { min: 1, max: 100, message: '长度在1到100个字符', trigger: 'blur' }
  ],
  accountType: [
    { required: true, message: '请选择科目类型', trigger: 'change' }
  ]
};

// 切换科目类型时自动推荐借贷方向
const handleAccountTypeChange = (val) => {
  if (isAdding.value) {
    const debitTypes = ['资产', '成本', '费用'];
    accountForm.isDebit = debitTypes.includes(val);
  }
};

// 加载会计科目列表
const loadAccounts = async () => {
  const version = ++accountLoadVersion;
  loading.value = true;
  try {
    // Keep the complete hierarchy for the parent selector and search context.
    const response = await financeApi.accounts.getOptions();
    if (version !== accountLoadVersion) return;
    accountTree.value = buildAccountTree(parseListData(response, { enableLog: false }));
    currentPage.value = Math.min(currentPage.value, Math.max(1, Math.ceil(total.value / pageSize.value)));
  } catch (error) {
    if (version !== accountLoadVersion) return;
    console.error('加载会计科目失败:', error);
    ElMessage.error('加载会计科目失败');
    accountTree.value = [];
    selectedAccount.value = null;
  } finally {
    if (version === accountLoadVersion) loading.value = false;
  }
};

// 搜索会计科目
const searchAccounts = async () => {
  appliedSearch.value = { ...searchForm };
  currentPage.value = 1;
  if (!accountTree.value.length && !loading.value) await loadAccounts();
};

// 重置搜索条件
const resetSearch = () => {
  Object.keys(searchForm).forEach(key => {
    searchForm[key] = '';
  });
  searchAccounts();
};

// 重置表单
const resetAccountForm = () => {
  Object.assign(accountForm, createInitialAccountForm());
  if (accountFormRef.value) {
    accountFormRef.value.clearValidate();
  }
};

// 新增会计科目
const showAddDialog = () => {
  if (saveLoading.value || togglingId.value !== null || !canCreate.value) return;
  dialogTitle.value = '新增会计科目';
  isAdding.value = true;
  resetAccountForm();
  dialogVisible.value = true;
  nextTick(() => {
    accountFormRef.value?.clearValidate();
  });
};

// 编辑会计科目
const handleEdit = (row) => {
  if (!row?.id || loading.value || saveLoading.value || togglingId.value !== null || !canUpdate.value) return;
  if (row.isActive) {
    ElMessage.warning('该科目处于启用在用状态，已锁定禁止编辑；如需修改，请先禁用科目');
    return;
  }
  dialogTitle.value = '编辑会计科目';
  isAdding.value = false;
  resetAccountForm();
  Object.assign(accountForm, {
    id: row.id,
    accountCode: row.accountCode || '',
    accountName: row.accountName || '',
    accountType: row.accountType || '资产',
    parentId: row.parentId || null,
    isDebit: row.isDebit !== undefined ? Boolean(row.isDebit) : true,
    isActive: row.isActive !== undefined ? Boolean(row.isActive) : false,
    description: row.description || '',
    hasCustomer: Boolean(row.hasCustomer),
    hasSupplier: Boolean(row.hasSupplier),
    hasEmployee: Boolean(row.hasEmployee),
    hasDepartment: Boolean(row.hasDepartment),
    hasProject: Boolean(row.hasProject),
  });
  dialogVisible.value = true;
  nextTick(() => {
    accountFormRef.value?.clearValidate();
  });
};

// 添加子科目
const addChild = (row) => {
  if (!row?.id || loading.value || saveLoading.value || togglingId.value !== null || !canCreate.value) return;
  if (!row.isActive) {
    ElMessage.warning('已禁用的科目不能添加子科目，请先启用该科目');
    return;
  }
  dialogTitle.value = '添加子科目';
  isAdding.value = true;
  resetAccountForm();
  accountForm.parentId = row.id;
  if (row.accountType) accountForm.accountType = row.accountType;
  if (row.isDebit !== undefined) accountForm.isDebit = Boolean(row.isDebit);
  dialogVisible.value = true;
  nextTick(() => {
    accountFormRef.value?.clearValidate();
  });
};

// 切换会计科目状态
const handleToggleStatus = async (row) => {
  if (!row?.id || loading.value || saveLoading.value || togglingId.value !== null || !canUpdate.value) return;
  togglingId.value = row.id;
  const statusText = row.isActive ? '禁用' : '启用';
  const newStatus = !row.isActive;

  try {
    await financeApi.accounts.updateStatus(row.id, { is_active: newStatus });
    row.isActive = newStatus;
    ElMessage.success(`${statusText}成功`);
    await loadAccounts();
  } catch (error) {
    console.error(`${statusText}失败:`, error);
    ElMessage.error(getApiErrorMessage(error, `${statusText}失败`));
  } finally {
    togglingId.value = null;
  }
};

// 保存会计科目
const saveAccount = async () => {
  if (!accountFormRef.value || saveLoading.value || togglingId.value !== null
    || !(accountForm.id ? canUpdate.value : canCreate.value)) return;
  saveLoading.value = true;
  try {
    if (!(await accountFormRef.value.validate().catch(() => false))) return;
      try {
        const payload = {
          accountCode: accountForm.accountCode,
          accountName: accountForm.accountName,
          accountType: accountForm.accountType,
          parentId: accountForm.parentId || null,
          isDebit: accountForm.isDebit,
          isActive: accountForm.isActive,
          description: accountForm.description,
          hasCustomer: accountForm.hasCustomer ? 1 : 0,
          hasSupplier: accountForm.hasSupplier ? 1 : 0,
          hasEmployee: accountForm.hasEmployee ? 1 : 0,
          hasDepartment: accountForm.hasDepartment ? 1 : 0,
          hasProject: accountForm.hasProject ? 1 : 0,
        };
        if (accountForm.id) {
          // 更新
          await financeApi.accounts.update(accountForm.id, payload);
          ElMessage.success('更新成功');
        } else {
          // 新增
          await financeApi.accounts.create(payload);
          ElMessage.success('添加成功');
        }
        dialogVisible.value = false;
        await loadAccounts();
      } catch (error) {
        console.error('保存会计科目失败:', error);
        ElMessage.error(getApiErrorMessage(error, '保存会计科目失败'));
      }
  } finally {
    saveLoading.value = false;
  }
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
};

// 页面加载时执行
onMounted(() => {
  loadAccounts();
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(accountList, accountTableRef)
const batchActions = createFinanceBatchActions('accounts', financeApi)
</script>

<style scoped>
/* 序时簿风格统一样式 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 12px 0;
}

.stat-value {
  font-size: 20px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  line-height: 1.3;
}

.stat-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.journal-card {
  margin-bottom: 16px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 4px;
  margin-bottom: 12px;
  gap: 12px;
}

.journal-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.journal-heading strong {
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.journal-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.journal-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.journal-selection {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-color-primary-light-9, var(--color-primary-light-9));
  border-left: 4px solid var(--el-color-primary);
  border-radius: 0 4px 4px 0;
  margin-bottom: 12px;
  font-size: 13px;
}

.journal-count {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.journal-totals {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: center;
  padding: 10px 16px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  margin-top: 12px;
  font-size: 13px;
}

.journal-pagination-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.account-tree-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}

.account-tree-hint {
  color: var(--color-text-secondary);
  font-size: 13px;
}

.account-tree-actions {
  display: flex;
  flex-shrink: 0;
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

.table-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.action-btn-wrapper {
  display: inline-flex;
}

</style>
