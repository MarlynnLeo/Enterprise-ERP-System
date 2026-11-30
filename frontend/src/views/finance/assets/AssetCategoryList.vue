<!--
/**
 * AssetCategoryList.vue
 * @description 资产类别序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page category-container">
    <PageHeader title="资产类别" subtitle="管理资产分类与折旧属性参数">
      <template #actions>
        <el-button v-permission="'finance:assets:create'" type="primary" :icon="Plus" @click="showAddDialog">新增类别</el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadCategories">刷新</el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard
      :loading="loading"
      @search="loadCategories"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="类别名称">
          <el-input v-model="searchKeyword" placeholder="筛选当前页名称/编码" clearable @clear="loadCategories" @keyup.enter="loadCategories"></el-input>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ categoryStats.totalCount }}</div>
        <div class="stat-label">类别总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ categoryStats.straightLineCount }}</div>
        <div class="stat-label">直线法分类</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ categoryStats.withAssetsCount }}</div>
        <div class="stat-label">有在账资产分类</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ categoryStats.totalAssets }}</div>
        <div class="stat-label">关联资产总数</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>资产类别序时台账</strong>
          <TableInteractionHelp content="管理固定资产分类、折旧年限与折旧方法。单击行选中类别，双击快速打开编辑对话框" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:assets:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="showAddDialog"
            >
              新增类别
            </el-button>
            <el-button
              v-if="selectedCategory"
              v-permission="'finance:assets:update'"
              size="small"
              :icon="Edit"
              @click="handleEdit(selectedCategory)"
            >
              编辑类别
            </el-button>
            <el-popconfirm
              v-if="selectedCategory"
              title="确定删除此类别吗？"
              @confirm="handleDelete(selectedCategory.id)"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:assets:delete'"
                  type="danger"
                  plain
                  size="small"
                  :icon="Delete"
                  :disabled="selectedCategory.assetCount > 0 || deletingId === selectedCategory.id"
                  :loading="deletingId === selectedCategory.id"
                  :title="selectedCategory.assetCount > 0 ? '该类别下有资产，不可删除' : ''"
                >
                  删除类别
                </el-button>
              </template>
            </el-popconfirm>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadCategories"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadCategories"
            :loading="loading || saveLoading || deletingId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saveLoading || deletingId !== null) || busy" @click="loadCategories">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedCategory">
            <span>类别编码：<strong>{{ selectedCategory.code }}</strong></span>
            <span>类别名称：<strong>{{ selectedCategory.name }}</strong></span>
            <span>折旧年限：<strong>{{ selectedCategory.defaultUsefulLife }} 年</strong></span>
            <span>折旧方法：<strong>{{ getDepreciationMethodText(selectedCategory.defaultDepreciationMethod) }}</strong></span>
            <span>残值率：<strong>{{ selectedCategory.defaultSalvageRate }}%</strong></span>
            <span>
              资产数量：
              <el-tag size="small" :type="selectedCategory.assetCount > 0 ? 'success' : 'info'">
                {{ selectedCategory.assetCount || 0 }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 类</span>
        </div>
      </div>

      <!-- 表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="categoryTableRef"
          :data="filteredCategoryList"
          class="journal-table table-row-click w-full"
          border
          stripe
          highlight-current-row
          v-loading="loading"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无资产分类数据" />
          </template>
          <el-table-column prop="code" label="类别编码" width="130" show-overflow-tooltip></el-table-column>
          <el-table-column prop="name" label="类别名称" width="180" show-overflow-tooltip></el-table-column>
          <el-table-column prop="defaultUsefulLife" label="折旧年限" width="100">
            <template #default="scope">
              {{ scope.row.defaultUsefulLife }} 年
            </template>
          </el-table-column>
          <el-table-column prop="defaultDepreciationMethod" label="折旧方法" width="140">
            <template #default="scope">
              {{ getDepreciationMethodText(scope.row.defaultDepreciationMethod) }}
            </template>
          </el-table-column>
          <el-table-column prop="defaultSalvageRate" label="残值率" width="100">
            <template #default="scope">
              {{ scope.row.defaultSalvageRate }}%
            </template>
          </el-table-column>
          <el-table-column prop="description" label="描述" min-width="180" show-overflow-tooltip></el-table-column>
          <el-table-column prop="assetCount" label="资产数量" width="100">
            <template #default="scope">
              <el-tag v-if="scope.row.assetCount > 0" type="success" size="small">{{ scope.row.assetCount }}</el-tag>
              <span v-else class="text-muted">0</span>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前页分类：<strong>{{ pageTotals.count }} 个</strong></span>
        <span>关联资产总数：<strong>{{ pageTotals.assetCount }} 项</strong></span>
        <span>平均折旧年限：<strong>{{ pageTotals.avgLife }} 年</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination :page-sizes="PAGE_SIZE_OPTIONS"
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="total"
          :page-size="pageSize"
          :current-page="currentPage"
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
      width="500px"
    >
      <el-form :model="categoryForm" :rules="categoryRules" ref="categoryFormRef" label-width="100px">
        <el-form-item label="类别名称" prop="name">
          <el-input v-model="categoryForm.name" placeholder="请输入类别名称"></el-input>
        </el-form-item>
        <el-form-item label="类别编码" prop="code">
          <el-input v-model="categoryForm.code" placeholder="请输入类别编码"></el-input>
        </el-form-item>
        <el-form-item label="折旧年限" prop="defaultUsefulLife">
          <el-input-number v-model="categoryForm.defaultUsefulLife" :min="1" :max="50" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item label="折旧方法" prop="defaultDepreciationMethod">
          <el-select v-model="categoryForm.defaultDepreciationMethod" placeholder="请选择折旧方法" class="w-full">
            <el-option label="直线法" value="straight_line"></el-option>
            <el-option label="双倍余额递减法" value="double_declining"></el-option>
            <el-option label="年数总和法" value="sum_of_years"></el-option>
            <el-option label="不计提折旧" value="no_depreciation"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="默认残值率" prop="defaultSalvageRate">
          <el-input-number
            v-model="categoryForm.defaultSalvageRate"
            :precision="2"
            :min="0"
            :max="30"
            :step="0.5"
            class="w-full"
          ></el-input-number>
        </el-form-item>
        <el-form-item label="描述" prop="description">
          <el-input
            v-model="categoryForm.description"
            type="textarea"
            :rows="3"
            placeholder="请输入描述信息"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="categoryForm.id ? 'finance:assets:update' : 'finance:assets:create'" type="primary" @click="saveCategory" :loading="saveLoading">确认</el-button>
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
import { ref, reactive, onMounted, onActivated, computed } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Plus, Edit, Delete, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { ensureInteger, normalizePaginationData } from '@/utils/helpers/typeUtils';
import { getApiErrorMessage } from '@/utils/errorHandler'

const categoryTableRef = ref(null);
const selectedCategory = ref(null);

// 数据加载状态
const loading = ref(false);
const saveLoading = ref(false);

// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize(10));
const currentPage = ref(1);

// 表单相关
const dialogVisible = ref(false);
const dialogTitle = ref('新增资产类别');
const deletingId = ref(null);
const categoryFormRef = ref(null);

// 数据列表
const categoryList = ref([]);
const searchKeyword = ref('');

// 搜索过滤
const filteredCategoryList = computed(() => {
  if (!searchKeyword.value) return categoryList.value;
  const keyword = searchKeyword.value.toLowerCase();
  return categoryList.value.filter(item =>
    (item.name && item.name.toLowerCase().includes(keyword)) ||
    (item.code && item.code.toLowerCase().includes(keyword))
  );
});

const categoryStats = computed(() => {
  const rows = categoryList.value || [];
  return {
    totalCount: total.value || rows.length,
    straightLineCount: rows.filter(r => r.defaultDepreciationMethod === 'straight_line').length,
    withAssetsCount: rows.filter(r => Number(r.assetCount) > 0).length,
    totalAssets: rows.reduce((sum, r) => sum + (Number(r.assetCount) || 0), 0)
  };
});

const pageTotals = computed(() => {
  const rows = filteredCategoryList.value || [];
  const count = rows.length;
  const totalAssets = rows.reduce((sum, r) => sum + (Number(r.assetCount) || 0), 0);
  const totalLife = rows.reduce((sum, r) => sum + (Number(r.defaultUsefulLife) || 0), 0);
  return {
    count,
    assetCount: totalAssets,
    avgLife: count > 0 ? (totalLife / count).toFixed(1) : 0
  };
});

function handleRowSelect(row) {
  selectedCategory.value = row || null;
}

function handleRowClick(row) {
  selectedCategory.value = row || null;
}

function handleRowDblClick(row) {
  if (row) {
    handleEdit(row);
  }
}

const resetSearch = () => {
  searchKeyword.value = '';
  loadCategories();
};

// 类别表单
const categoryForm = reactive({
  id: null,
  name: '',
  code: '',
  defaultUsefulLife: 5,
  defaultDepreciationMethod: 'straight_line',
  defaultSalvageRate: 5.0,
  description: ''
});

// 表单验证规则
const categoryRules = {
  name: [
    { required: true, message: '请输入类别名称', trigger: 'blur' },
    { min: 2, max: 50, message: '长度在 2 到 50 个字符', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入类别编码', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_-]{2,20}$/, message: '编码只能包含字母、数字、下划线和短横线', trigger: 'blur' }
  ],
  defaultUsefulLife: [
    { required: true, message: '请输入默认折旧年限', trigger: 'blur' }
  ],
  defaultDepreciationMethod: [
    { required: true, message: '请选择默认折旧方法', trigger: 'change' }
  ]
};

// 获取折旧方法文本
const getDepreciationMethodText = (method) => {
  const methodMap = {
    straight_line: '直线法',
    double_declining: '双倍余额递减法',
    sum_of_years: '年数总和法',
    no_depreciation: '不计提折旧'
  };
  return methodMap[method] || method;
};

// 加载资产类别列表
let categoryListRequestSeq = 0;
const loadCategories = async () => {
  const requestSeq = ++categoryListRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value
    };

    const response = await financeApi.getAssetCategories(params);
    if (requestSeq !== categoryListRequestSeq) return;

    // 使用类型安全工具处理分页数据
    const paginationData = normalizePaginationData(response);
    categoryList.value = paginationData.items;
    total.value = paginationData.total;
    if (selectedCategory.value) {
      selectedCategory.value = categoryList.value.find(item => item.id === selectedCategory.value.id) || null;
    }
  } catch (error) {
    if (requestSeq !== categoryListRequestSeq) return;
    console.error('加载资产类别列表失败:', error);
    ElMessage.error('加载资产类别列表失败');
    categoryList.value = []; // 错误时也确保是空数组
    total.value = 0; // 确保是数字类型
  } finally {
    if (requestSeq === categoryListRequestSeq) {
      loading.value = false;
    }
  }
};

// 新增类别
const showAddDialog = () => {
  if (saveLoading.value || deletingId.value !== null) return;
  dialogTitle.value = '新增资产类别';
  resetCategoryForm();
  dialogVisible.value = true;
};

// 编辑类别
const handleEdit = async (row) => {
  if (saveLoading.value || deletingId.value !== null) return;
  dialogTitle.value = '编辑资产类别';
  resetCategoryForm();
  // 填充表单数据
  Object.assign(categoryForm, Object.fromEntries(Object.keys(categoryForm).map(key => [key, row[key] ?? categoryForm[key]])));
  dialogVisible.value = true;
};

// 删除类别
const handleDelete = async (id) => {
  if (deletingId.value !== null || categoryList.value.find(item => item.id === id)?.assetCount > 0) return;
  deletingId.value = id;
  try {
    await financeApi.deleteAssetCategory(id);
    ElMessage.success('删除成功');
    loadCategories();
  } catch (error) {
    console.error('删除资产类别失败:', error);
    ElMessage.error(getApiErrorMessage(error, '删除资产类别失败'));
  } finally {
    deletingId.value = null;
  }
};

// 保存类别
const saveCategory = async () => {
  if (!categoryFormRef.value || saveLoading.value) return;
  saveLoading.value = true;
  try {
    const valid = await categoryFormRef.value.validate().catch(() => false);
    if (!valid) return;
    if (!Number.isInteger(Number(categoryForm.defaultUsefulLife)) || Number(categoryForm.defaultUsefulLife) < 1 || Number(categoryForm.defaultUsefulLife) > 50) {
      ElMessage.warning('默认折旧年限必须为1到50年的整数');
      return;
    }
    if (!Number.isFinite(Number(categoryForm.defaultSalvageRate)) || Number(categoryForm.defaultSalvageRate) < 0 || Number(categoryForm.defaultSalvageRate) > 100) {
      ElMessage.warning('默认残值率必须在0到100之间');
      return;
    }
      try {
        // 准备提交的数据
        const data = { ...categoryForm };

        if (categoryForm.id) {
          // 更新
          await financeApi.updateAssetCategory(categoryForm.id, data);
          ElMessage.success('更新成功');
        } else {
          // 新增
          await financeApi.createAssetCategory(data);
          ElMessage.success('添加成功');
        }
        dialogVisible.value = false;
        loadCategories();
      } catch (error) {
        console.error('保存资产类别失败:', error);
        ElMessage.error(getApiErrorMessage(error, '保存资产类别失败'));
      }
  } finally {
    saveLoading.value = false;
  }
};

// 重置类别表单
const resetCategoryForm = () => {
  categoryFormRef.value?.resetFields();
  categoryForm.id = null;
  categoryForm.name = '';
  categoryForm.code = '';
  categoryForm.defaultUsefulLife = 5;
  categoryForm.defaultDepreciationMethod = 'straight_line';
  categoryForm.defaultSalvageRate = 5.0;
  categoryForm.description = '';

  categoryFormRef.value?.clearValidate();
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = ensureInteger(size, 10);
  currentPage.value = 1;
  loadCategories();
};

const handleCurrentChange = (page) => {
  currentPage.value = ensureInteger(page, 1);
  loadCategories();
};

// 页面加载时执行
let activatedOnce = false;
onMounted(() => {
  loadCategories();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadCategories();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(filteredCategoryList, categoryTableRef)
const batchActions = createFinanceBatchActions('assetCategories', financeApi)
</script>

<style scoped>
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 12px 8px;
}

.stat-value {
  font-size: 22px;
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
  margin-top: 12px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 6px;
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
  align-items: center;
  gap: 8px;
}

.journal-selection {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  padding: 8px 12px;
  margin-bottom: 10px;
  background-color: var(--el-color-primary-light-9);
  border-radius: 4px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.journal-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.table-container {
  overflow-x: auto;
}

.journal-table :deep(.el-table__row) {
  cursor: pointer;
}

.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  font-size: 13px;
}

.journal-pagination-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.pagination-container {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}

</style>
