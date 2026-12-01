<!--
/**
 * ProductCategories.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page base-data-list-page product-categories-container">
    <PageHeader title="物料类型" subtitle="管理物料类型、物料来源与检验方式">
      <template #actions>
        <el-dropdown v-if="canCreateCategory || canCreateSource || canCreateInspection" @command="handleDropdownCommand" trigger="click">
          <el-button type="primary">
            <el-icon><Plus /></el-icon> 新增
            <el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="canCreateCategory" command="category">
                <el-icon><Plus /></el-icon> 新增物料类型
              </el-dropdown-item>
              <el-dropdown-item v-if="canCreateSource" command="source">
                <el-icon><Plus /></el-icon> 新增物料来源
              </el-dropdown-item>
              <el-dropdown-item v-if="canCreateInspection" command="inspection">
                <el-icon><Plus /></el-icon> 新增检验方式
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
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
        <el-form-item label="类型名称">
          <el-input  v-model="searchForm.name" placeholder="请输入类型名称" clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="类型编码">
          <el-input  v-model="searchForm.code" placeholder="请输入类型编码" clearable ></el-input>
        </el-form-item>
        <el-form-item label="状态">
          <el-select  v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option :value="1" label="启用"></el-option>
            <el-option :value="0" label="禁用"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.total || 0 }}</div>
        <div class="stat-label">类型总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.parentCategories || 0 }}</div>
        <div class="stat-label">父类型</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.childCategories || 0 }}</div>
        <div class="stat-label">子类型</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.active || 0 }}</div>
        <div class="stat-label">启用状态</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.inactive || 0 }}</div>
        <div class="stat-label">禁用状态</div>
      </el-card>
    </div>

    <!-- 表格区域 -->
    <el-card class="data-card journal-card">
      <template #header>
        <div class="card-header">
          <span>数据管理</span>
          <el-radio-group v-model="viewType" size="small">
            <el-radio-button value="categories">物料类型</el-radio-button>
            <el-radio-button value="sources">物料来源</el-radio-button>
            <el-radio-button value="inspections">检验方式</el-radio-button>
          </el-radio-group>
        </div>
      </template>

      <!-- 物料类型表格 -->
      <div v-if="viewType === 'categories'">
        <BusinessTable title="物料类型管理" :loading="loading" :batch-actions="categoryBatchActions" :batch-loading="submitLoading" :batch-refresh="refreshBatchCategories"
          v-loading="loading"
          :data="tableData"
          row-key="id"
          border
          class="w-full"
        >
        <el-table-column prop="name" label="类型名称" :width="hasSearchFilters ? 200 : 220">
          <template #default="{ row }">
            <span :style="{ paddingLeft: `${Math.max(0, Number(row.level || 1) - 1) * 20}px` }" :title="row.fullPath">{{ row.name }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="code" label="类型编码" width="150"></el-table-column>
        <el-table-column prop="parentName" label="父类型" width="180">
          <template #default="scope">
            {{ scope.row.parentName || '顶级类型' }}
          </template>
        </el-table-column>
        <el-table-column prop="level" label="层级" width="80"></el-table-column>
        <el-table-column prop="sort" label="排序" width="100"></el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="scope">
            <el-tag :type="Number(scope.row.status) === 1 ? 'success' : 'danger'">
              {{ Number(scope.row.status) === 1 ? '启用' : '禁用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="描述"></el-table-column>
        <template #actions="scope">
            <TableRowActions
              :row="scope.row"
              :can-add="canCreateCategory && Number(scope.row.status) === 1"
              :can-update="canUpdateCategory"
              :can-delete="canDeleteCategory"
              resource-label="该物料类型"
              @add="handleAdd"
              @edit="handleEdit"
              @enable="handleToggleStatus"
              @disable="handleToggleStatus"
              @delete="handleDelete"
            />
          </template>
      </BusinessTable>

      <!-- 物料类型分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="categoryPagination.current"
          v-model:page-size="categoryPagination.size"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(parseInt(categoryPagination.total) || 0, 0)"
          @size-change="handleCategorySizeChange"
          @current-change="handleCategoryPageChange"
        />
      </div>
      </div>

      <!-- 物料来源表格 -->
      <div v-if="viewType === 'sources'">
        <BusinessTable title="物料类型管理" :loading="sourceLoading" :batch-actions="sourceBatchActions" :batch-loading="sourceSubmitLoading" :batch-refresh="loadSourceData"
          v-loading="sourceLoading"
          :data="sourceTableData"
          border
          class="w-full"
        >
          <el-table-column prop="name" label="来源名称" width="200"></el-table-column>
          <el-table-column prop="code" label="来源编码" width="150"></el-table-column>
          <el-table-column prop="type" label="来源类型" width="120">
            <template #default="scope">
              <el-tag :type="sourceTypeMap[scope.row.type]?.tag || 'info'">
                {{ sourceTypeMap[scope.row.type]?.label || scope.row.type || '-' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="sort" label="排序" width="100"></el-table-column>
          <el-table-column prop="status" label="状态" width="100">
            <template #default="scope">
              <el-tag :type="Number(scope.row.status) === 1 ? 'success' : 'danger'">
                {{ Number(scope.row.status) === 1 ? '启用' : '禁用' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="description" label="描述"></el-table-column>
          <template #actions="scope">
              <TableRowActions
                :row="scope.row"
                :can-update="canUpdateSource"
                :can-delete="canDeleteSource"
                resource-label="该物料来源"
                @edit="handleEditSource"
                @enable="handleToggleSourceStatus"
                @disable="handleToggleSourceStatus"
                @delete="handleDeleteSource"
              />
            </template>
        </BusinessTable>

        <!-- 分页 -->
        <div class="pagination-container">
          <el-pagination
            background
            layout="total, sizes, prev, pager, next, jumper"
            v-model:current-page="sourcePagination.current"
            v-model:page-size="sourcePagination.size"
            :total="sourcePagination.total"
            :page-sizes="PAGE_SIZE_OPTIONS"
            @size-change="handleSourceSizeChange"
            @current-change="handleSourcePageChange"
          />
        </div>
      </div>

      <!-- 检验方式表格 -->
      <div v-if="viewType === 'inspections'">
        <BusinessTable title="物料类型管理" :loading="inspectionLoading" :batch-actions="inspectionBatchActions" :batch-loading="inspectionSubmitLoading" :batch-refresh="loadInspectionData"
          v-loading="inspectionLoading"
          :data="inspectionTableData"
          border
          class="w-full"
        >
          <el-table-column prop="name" label="方式名称" width="200"></el-table-column>
          <el-table-column prop="code" label="方式编码" width="150"></el-table-column>
          <el-table-column prop="sort" label="排序" width="100"></el-table-column>
          <el-table-column prop="status" label="状态" width="100">
            <template #default="scope">
              <el-tag :type="Number(scope.row.status) === 1 ? 'success' : 'danger'">
                {{ Number(scope.row.status) === 1 ? '启用' : '禁用' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="description" label="描述"></el-table-column>
          <template #actions="scope">
              <TableRowActions
                :row="scope.row"
                :can-update="canUpdateInspection"
                :can-delete="canDeleteInspection"
                resource-label="该检验方式"
                @edit="handleEditInspection"
                @enable="handleToggleInspectionStatus"
                @disable="handleToggleInspectionStatus"
                @delete="handleDeleteInspection"
              />
            </template>
        </BusinessTable>

        <!-- 分页 -->
        <div class="pagination-container">
          <el-pagination
            background
            layout="total, sizes, prev, pager, next, jumper"
            v-model:current-page="inspectionPagination.current"
            v-model:page-size="inspectionPagination.size"
            :total="inspectionPagination.total"
            :page-sizes="PAGE_SIZE_OPTIONS"
            @size-change="handleInspectionSizeChange"
            @current-change="handleInspectionPageChange"
          />
        </div>
      </div>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      mode="form"
      width="600px"
      :before-close="handleDialogClose"
    >
      <el-form
        ref="formRef"
        :model="formData"
        :rules="formRules"
        label-width="100px"
      >
        <el-form-item label="父类型" prop="parentId">
          <el-tree-select
            v-model="formData.parentId"
            :data="categoryOptions"
            :props="{ value: 'id', label: 'name', children: 'children' }"
            placeholder="请选择父类型（不选则为顶级类型）"
            clearable
            filterable
            check-strictly
            :render-after-expand="true"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="类型名称" prop="name">
          <el-input v-model="formData.name" placeholder="请输入类型名称"></el-input>
        </el-form-item>
        <el-form-item label="类型编码" prop="code">
          <el-input v-model="formData.code" placeholder="请输入类型编码"></el-input>
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <el-input-number v-model="formData.sort" :min="0" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="formData.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">禁用</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="描述" prop="remark">
          <el-input
            v-model="formData.remark"
            type="textarea"
            :rows="3"
            placeholder="请输入描述"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="handleDialogClose">取消</el-button>
          <el-button type="primary" @click="handleSubmit" :loading="submitLoading">
            确定
          </el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 物料来源新增/编辑对话框 -->
    <AppDialog
      v-model="sourceDialogVisible"
      :title="sourceDialogTitle"
      mode="form"
      width="600px"
      :before-close="handleSourceDialogClose"
    >
      <el-form
        ref="sourceFormRef"
        :model="sourceFormData"
        :rules="sourceFormRules"
        label-width="100px"
      >
        <el-form-item label="来源名称" prop="name">
          <el-input v-model="sourceFormData.name" placeholder="请输入来源名称"></el-input>
        </el-form-item>
        <el-form-item label="来源编码" prop="code">
          <el-input v-model="sourceFormData.code" placeholder="请输入来源编码"></el-input>
        </el-form-item>
        <el-form-item label="来源类型" prop="type">
          <el-radio-group v-model="sourceFormData.type">
            <el-radio value="internal">内部</el-radio>
            <el-radio value="external">外部</el-radio>
            <el-radio value="outsourced">外协</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <el-input-number v-model="sourceFormData.sort" :min="0" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="sourceFormData.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">禁用</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="描述" prop="description">
          <el-input
            v-model="sourceFormData.description"
            type="textarea"
            :rows="3"
            placeholder="请输入描述"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="handleSourceDialogClose">取消</el-button>
          <el-button type="primary" @click="handleSourceSubmit" :loading="sourceSubmitLoading">
            确定
          </el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 检验方式新增/编辑对话框 -->
    <AppDialog
      v-model="inspectionDialogVisible"
      :title="inspectionDialogTitle"
      mode="form"
      width="600px"
      :before-close="handleInspectionDialogClose"
    >
      <el-form
        ref="inspectionFormRef"
        :model="inspectionFormData"
        :rules="inspectionFormRules"
        label-width="100px"
      >
        <el-form-item label="方式名称" prop="name">
          <el-input v-model="inspectionFormData.name" placeholder="请输入检验方式名称"></el-input>
        </el-form-item>
        <el-form-item label="方式编码" prop="code">
          <el-input v-model="inspectionFormData.code" placeholder="请输入检验方式编码"></el-input>
        </el-form-item>
        <el-form-item label="排序" prop="sort">
          <el-input-number v-model="inspectionFormData.sort" :min="0" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-radio-group v-model="inspectionFormData.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">禁用</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="描述" prop="description">
          <el-input
            v-model="inspectionFormData.description"
            type="textarea"
            :rows="3"
            placeholder="请输入描述"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="handleInspectionDialogClose">取消</el-button>
          <el-button type="primary" @click="handleInspectionSubmit" :loading="inspectionSubmitLoading">
            确定
          </el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { parsePaginatedData } from '@/utils/responseParser';
import { ref, reactive, onMounted, watch, computed } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index';
import { Plus, ArrowDown } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth';
import { baseDataApi } from '@/api/baseData';
import TableRowActions from '@/components/common/TableRowActions.vue';
// 权限store
const authStore = useAuthStore()
const canCreateCategory = computed(() => authStore.hasPermission('basedata:productcategories:create'))
const canUpdateCategory = computed(() => authStore.hasPermission('basedata:productcategories:update'))
const canDeleteCategory = computed(() => authStore.hasPermission('basedata:productcategories:delete'))
const canCreateSource = computed(() => authStore.hasPermission('basedata:materialsources:create'))
const canUpdateSource = computed(() => authStore.hasPermission('basedata:materialsources:update'))
const canDeleteSource = computed(() => authStore.hasPermission('basedata:materialsources:delete'))
const canCreateInspection = computed(() => authStore.hasPermission('basedata:inspectionmethods:create'))
const canUpdateInspection = computed(() => authStore.hasPermission('basedata:inspectionmethods:update'))
const canDeleteInspection = computed(() => authStore.hasPermission('basedata:inspectionmethods:delete'))

const sourceTypeMap = {
  internal: { label: '内部', tag: 'success' },
  external: { label: '外部', tag: 'warning' },
  outsourced: { label: '外协', tag: 'info' }
}

// ==================== 通用工具函数 ====================

// 使用统一响应解析器，保持向后兼容的返回格式

const parsePagedResponse = (response) => {
  const { list, total } = parsePaginatedData(response);
  return { data: list, total };
};

// 通用对话框关闭函数

const closeDialog = (dialogRef, formRefValue) => {
  dialogRef.value = false;
  formRefValue.value?.resetFields();
};

// 通用分页处理函数
const createPaginationHandlers = (pagination, loadFn) => {
  return {
    handleSizeChange: (val) => {
      pagination.size = val;
      pagination.current = 1;
      loadFn();
    },
    handlePageChange: (val) => {
      pagination.current = val;
      loadFn();
    }
  };
};

// ==================== 响应式数据 ====================
const loading = ref(false);
const submitLoading = ref(false);
const tableData = ref([]);
const categoryOptions = ref([]);
const categoryOptionsLoaded = ref(false);
const stats = ref({});
const viewType = ref('categories'); // 视图切换：categories 或 sources

// 搜索表单
const searchForm = reactive({
  name: '',
  code: '',
  status: undefined
});

// 对话框相关
const dialogVisible = ref(false);
const dialogTitle = ref('');
const isEdit = ref(false);
const currentId = ref(null);

// 物料来源对话框相关
const sourceDialogVisible = ref(false);
const sourceDialogTitle = ref('');
const sourceIsEdit = ref(false);
const sourceCurrentId = ref(null);
const sourceSubmitLoading = ref(false);

// 物料来源数据相关
const sourceLoading = ref(false);
const sourceTableData = ref([]);
const sourcePagination = reactive({
  current: 1,
  size: getThemeDefaultPageSize(),
  total: 0
});

// 物料类型分页数据
const categoryPagination = reactive({
  current: 1,
  size: getThemeDefaultPageSize(),
  total: 0
});

const flattenCategoryRows = (nodes, parentPath = []) => nodes.flatMap(node => {
  const row = { ...node };
  delete row.children;
  delete row.hasChildren;
  const path = [...parentPath, row.name];
  row.level = Number(row.level) || path.length;
  row.fullPath = parentPath.length ? path.join(' / ') : [row.parentName, row.name].filter(Boolean).join(' / ');
  return [row, ...flattenCategoryRows(node.children || [], path)];
});

// 计算属性：是否有搜索过滤条件

const hasSearchFilters = computed(() => {
  return !!(searchForm.name || searchForm.code || searchForm.status !== undefined);
});

// 表单数据
const formData = reactive({
  parentId: 0,
  name: '',
  code: '',
  sort: 0,
  status: 1,
  remark: ''
});

// 表单引用
const formRef = ref(null);
const sourceFormRef = ref(null);

// 表单验证规则
const formRules = {
  name: [
    { required: true, message: '请输入类型名称', trigger: 'blur' },
    { min: 1, max: 100, message: '长度在 1 到 100 个字符', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入类型编码', trigger: 'blur' },
    { min: 1, max: 50, message: '长度在 1 到 50 个字符', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_-]+$/, message: '编码只能包含字母、数字、下划线和横线', trigger: 'blur' }
  ],
  sort: [
    { required: true, message: '请输入排序', trigger: 'blur' },
    { type: 'number', min: 0, message: '排序必须大于等于0', trigger: 'blur' }
  ]
};

// 物料来源表单数据
const sourceFormData = reactive({
  name: '',
  code: '',
  type: 'internal',
  sort: 0,
  status: 1,
  remark: ''
});

// 物料来源表单验证规则
const sourceFormRules = {
  name: [
    { required: true, message: '请输入来源名称', trigger: 'blur' },
    { min: 1, max: 100, message: '长度在 1 到 100 个字符', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入来源编码', trigger: 'blur' },
    { min: 1, max: 50, message: '长度在 1 到 50 个字符', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_-]+$/, message: '编码只能包含字母、数字、下划线和横线', trigger: 'blur' }
  ],
  type: [
    { required: true, message: '请选择来源类型', trigger: 'change' }
  ],
  sort: [
    { required: true, message: '请输入排序', trigger: 'blur' },
    { type: 'number', min: 0, message: '排序必须大于等于0', trigger: 'blur' }
  ]
};


// 检验方式相关状态
const inspectionDialogVisible = ref(false);
const inspectionDialogTitle = ref('');
const inspectionIsEdit = ref(false);
const inspectionCurrentId = ref(null);
const inspectionSubmitLoading = ref(false);

const inspectionLoading = ref(false);
const inspectionTableData = ref([]);
const inspectionPagination = reactive({
  current: 1,
  size: getThemeDefaultPageSize(),
  total: 0
});

const inspectionFormData = reactive({
  name: '',
  code: '',
  sort: 0,
  status: 1,
  remark: ''
});

const inspectionFormRef = ref(null);

const inspectionFormRules = {
  name: [
    { required: true, message: '请输入方式名称', trigger: 'blur' },
    { min: 1, max: 100, message: '长度在 1 到 100 个字符', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入方式编码', trigger: 'blur' },
    { min: 1, max: 50, message: '长度在 1 到 50 个字符', trigger: 'blur' },
    { pattern: /^[A-Za-z0-9_-]+$/, message: '编码只能包含字母、数字、下划线和横线', trigger: 'blur' }
  ],
  sort: [
    { required: true, message: '请输入排序', trigger: 'blur' },
    { type: 'number', min: 0, message: '排序必须大于等于0', trigger: 'blur' }
  ]
};

// 生命周期
onMounted(() => {
  loadAllData();
});

const loadData = async () => {
  try {
    loading.value = true;

    // Paginate every category record, including child categories.
    const params = {
      name: searchForm.name || undefined,
      code: searchForm.code || undefined,
      status: searchForm.status,
      page: categoryPagination.current,
      pageSize: categoryPagination.size
    };
    const response = await baseDataApi.getProductCategories(params);
    const { data, total } = parsePagedResponse(response);
    tableData.value = flattenCategoryRows(data);
    categoryPagination.total = total || tableData.value.length;

    // 同时加载分类选项
    await loadCategoryOptions();
  } catch (error) {
    console.error('加载物料类型数据失败:', error);
    ElMessage.error('加载数据失败');
  } finally {
    loading.value = false;
  }
};

const loadCategoryOptions = async (force = false) => {
  if (categoryOptionsLoaded.value && !force) return;
  try {
    const response = await baseDataApi.getProductCategoryOptions();
    // 拦截器已解包，response.data 就是业务数据
    categoryOptions.value = buildTreeOptions(response.data || []);
    categoryOptionsLoaded.value = true;
  } catch (error) {
    console.error('加载分类选项失败:', error);
  }
};

const buildTreeOptions = (data, parentId = 0) => {
  const targetParent = Number(parentId || 0);
  const tree = [];
  for (const item of data) {
    if (Number(item.parentId || 0) === targetParent) {
      const node = {
        id: item.id,
        name: item.name,
        children: buildTreeOptions(data, item.id)
      };
      tree.push(node);
    }
  }
  return tree;
};


// 加载检验方式数据
const loadInspectionData = async () => {
  try {
    inspectionLoading.value = true;
    const params = {
      name: searchForm.name || undefined,
      code: searchForm.code || undefined,
      status: searchForm.status,
      page: inspectionPagination.current,
      pageSize: inspectionPagination.size
    };

    const response = await baseDataApi.getInspectionMethods(params);
    const { data, total } = parsePagedResponse(response);

    inspectionTableData.value = data;
    inspectionPagination.total = total || data.length;
  } catch (error) {
    console.error('加载检验方式数据失败:', error);
    ElMessage.error('加载检验方式失败');
  } finally {
    inspectionLoading.value = false;
  }
};

// 统一加载所有数据
const loadAllData = async () => {
  try {
    loading.value = true;
    // 并行加载数据和统计信息，提高效率
    await Promise.all([
      loadData(),
      loadStatistics()
    ]);
  } catch (error) {
    console.error('加载数据失败:', error);
  } finally {
    loading.value = false;
  }
};

const loadStatistics = async () => {
  try {
    const response = await baseDataApi.getProductCategoryStats();
    // 拦截器已解包，response.data 就是业务数据
    stats.value = response.data || {};
  } catch (error) {
    console.error('加载统计数据失败:', error);
    // 设置默认值，避免显示错误
    stats.value = {
      total: 0,
      parentCategories: 0,
      childCategories: 0,
      active: 0,
      inactive: 0
    };
  }
};

const loadCurrentViewData = () => {
  if (viewType.value === 'sources') {
    return loadSourceData();
  }
  if (viewType.value === 'inspections') {
    return loadInspectionData();
  }
  return loadData();
};

const handleSearch = () => {
  categoryPagination.current = 1;
  sourcePagination.current = 1;
  inspectionPagination.current = 1;
  loadCurrentViewData();
};

const resetSearch = () => {
  Object.assign(searchForm, {
    name: '',
    code: '',
    status: undefined
  });
  categoryPagination.current = 1;
  sourcePagination.current = 1;
  inspectionPagination.current = 1;
  loadCurrentViewData();
};

const handleAdd = (parentRow = null) => {
  isEdit.value = false;
  currentId.value = null;
  dialogTitle.value = '新增物料类型';

  Object.assign(formData, {
    parentId: parentRow ? parentRow.id : 0,
    name: '',
    code: '',
    sort: 0,
    status: 1,
    remark: ''
  });

  dialogVisible.value = true;
};

const handleEdit = (row) => {
  isEdit.value = true;
  currentId.value = row.id;
  dialogTitle.value = '编辑物料类型';

  Object.assign(formData, {
    parentId: row.parentId || 0,
    name: row.name,
    code: row.code,
    sort: row.sort,
    status: row.status,
    remark: row.remark ?? row.description ?? ''
  });

  dialogVisible.value = true;
};

const handleDelete = async (row) => {
  if (submitLoading.value) return;
  submitLoading.value = true;
  try {
    await baseDataApi.deleteProductCategory(row.id);
    ElMessage.success('删除成功');
    categoryOptionsLoaded.value = false;
    loadAllData();
  } catch (error) {
    console.error('删除失败:', error);
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  } finally {
    submitLoading.value = false;
  }
};

const handleSubmit = async () => {
  if (submitLoading.value) return;
  submitLoading.value = true;
  try {
    await formRef.value.validate();

    if (isEdit.value) {
      await baseDataApi.updateProductCategory(currentId.value, formData);
      ElMessage.success('更新成功');
    } else {
      await baseDataApi.createProductCategory(formData);
      ElMessage.success('创建成功');
    }

    dialogVisible.value = false;
    categoryOptionsLoaded.value = false;
    // 操作成功后重新加载所有数据
    loadAllData();
  } catch (error) {
    console.error('提交失败:', error);
    ElMessage.error(getApiErrorMessage(error, '操作失败'));
  } finally {
    submitLoading.value = false;
  }
};

const handleDialogClose = () => {
  closeDialog(dialogVisible, formRef);
};

// 物料类型：切换状态（确认已在模板 el-popconfirm 处理）
const handleToggleStatus = async (row) => {
  if (submitLoading.value) return;
  const newStatus = Number(row.status) === 1 ? 0 : 1;
  const statusText = newStatus === 1 ? '启用' : '禁用';
  submitLoading.value = true;
  try {
    await baseDataApi.updateProductCategory(row.id, { ...row, status: newStatus });
    ElMessage.success(`${statusText}成功`);
    categoryOptionsLoaded.value = false;
    loadAllData();
  } catch (error) {
    console.error('状态切换失败:', error);
    ElMessage.error(getApiErrorMessage(error, '操作失败'));
  } finally {
    submitLoading.value = false;
  }
};


// 检验方式操作方法
const handleInspectionSizeChange = (val) => {
  inspectionPagination.size = val;
  inspectionPagination.current = 1;
  loadInspectionData();
};
const handleInspectionPageChange = (val) => {
  inspectionPagination.current = val;
  loadInspectionData();
};

const handleAddInspection = () => {
  inspectionIsEdit.value = false;
  inspectionCurrentId.value = null;
  inspectionDialogTitle.value = '新增检验方式';
  Object.assign(inspectionFormData, { name: '', code: '', sort: 0, status: 1, description: '' });
  inspectionDialogVisible.value = true;
};

const handleEditInspection = (row) => {
  inspectionIsEdit.value = true;
  inspectionCurrentId.value = row.id;
  inspectionDialogTitle.value = '编辑检验方式';
  Object.assign(inspectionFormData, { name: row.name, code: row.code, sort: row.sort, status: row.status, description: row.description || '' });
  inspectionDialogVisible.value = true;
};

const handleToggleInspectionStatus = async (row) => {
  if (inspectionSubmitLoading.value) return;
  const newStatus = Number(row.status) === 1 ? 0 : 1;
  const statusText = newStatus === 1 ? '启用' : '禁用';
  inspectionSubmitLoading.value = true;
  try {
    await baseDataApi.updateInspectionMethod(row.id, { ...row, status: newStatus });
    ElMessage.success(`${statusText}成功`);
    loadInspectionData();
  } catch (error) {
    console.error('状态切换失败:', error);
    ElMessage.error(getApiErrorMessage(error, '操作失败'));
  } finally {
    inspectionSubmitLoading.value = false;
  }
};

const handleDeleteInspection = async (row) => {
  if (inspectionSubmitLoading.value) return;
  inspectionSubmitLoading.value = true;
  try {
    await baseDataApi.deleteInspectionMethod(row.id);
    ElMessage.success('删除成功');
    loadInspectionData();
  } catch (error) {
    console.error('删除失败:', error);
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  } finally {
    inspectionSubmitLoading.value = false;
  }
};

const handleInspectionSubmit = async () => {
  if (inspectionSubmitLoading.value) return;
  inspectionSubmitLoading.value = true;
  try {
    await inspectionFormRef.value.validate();
    if (inspectionIsEdit.value) {
      await baseDataApi.updateInspectionMethod(inspectionCurrentId.value, inspectionFormData);
      ElMessage.success('更新成功');
    } else {
      await baseDataApi.createInspectionMethod(inspectionFormData);
      ElMessage.success('创建成功');
    }
    inspectionDialogVisible.value = false;
    loadInspectionData();
  } catch (error) {
    console.error('提交失败:', error);
    ElMessage.error(getApiErrorMessage(error, '保存检验方式失败'));
  } finally {
    inspectionSubmitLoading.value = false;
  }
};

const handleInspectionDialogClose = () => {
  closeDialog(inspectionDialogVisible, inspectionFormRef);
};

// 下拉菜单处理
const handleDropdownCommand = (command) => {
  if (command === 'category') {
    handleAdd(); // 调用原有的新增物料类型方法
  } else if (command === 'source') {
    handleAddSource(); // 调用新增物料来源方法
  } else if (command === 'inspection') {
    handleAddInspection(); // 调用新增检验方式方法
  }
};

// 物料来源相关方法
const handleAddSource = () => {
  sourceIsEdit.value = false;
  sourceCurrentId.value = null;
  sourceDialogTitle.value = '新增物料来源';

  // 重置表单数据
  Object.assign(sourceFormData, {
    name: '',
    code: '',
    type: 'internal',
    sort: 0,
    status: 1,
    description: ''
  });

  sourceDialogVisible.value = true;
};

const handleSourceSubmit = async () => {
  if (sourceSubmitLoading.value) return;
  sourceSubmitLoading.value = true;
  try {
    await sourceFormRef.value.validate();

    if (sourceIsEdit.value) {
      await baseDataApi.updateMaterialSource(sourceCurrentId.value, sourceFormData);
      ElMessage.success('更新物料来源成功');
    } else {
      await baseDataApi.createMaterialSource(sourceFormData);
      ElMessage.success('创建物料来源成功');
    }

    sourceDialogVisible.value = false;
    loadSourceData(); // 重新加载数据
  } catch (error) {
    console.error('提交失败:', error);
    ElMessage.error(getApiErrorMessage(error, '操作失败'));
  } finally {
    sourceSubmitLoading.value = false;
  }
};

const handleSourceDialogClose = () => {
  closeDialog(sourceDialogVisible, sourceFormRef);
};

// 物料来源数据加载
const loadSourceData = async () => {
  try {
    sourceLoading.value = true;
    const params = {
      name: searchForm.name || undefined,
      code: searchForm.code || undefined,
      status: searchForm.status,
      page: sourcePagination.current,
      pageSize: sourcePagination.size
    };

    const response = await baseDataApi.getMaterialSources(params);
    const { data, total } = parsePagedResponse(response);

    sourceTableData.value = data;
    sourcePagination.total = total;
  } catch (error) {
    console.error('加载物料来源数据失败:', error);
    ElMessage.error('加载物料来源数据失败');
  } finally {
    sourceLoading.value = false;
  }
};

// 分页处理
const { handleSizeChange: handleSourceSizeChange, handlePageChange: handleSourcePageChange } =
  createPaginationHandlers(sourcePagination, loadSourceData);

const { handleSizeChange: handleCategorySizeChange, handlePageChange: handleCategoryPageChange } =
  createPaginationHandlers(categoryPagination, loadData);

// 物料来源编辑
const handleEditSource = (row) => {
  sourceIsEdit.value = true;
  sourceCurrentId.value = row.id;
  sourceDialogTitle.value = '编辑物料来源';

  Object.assign(sourceFormData, {
    name: row.name,
    code: row.code,
    type: row.type,
    sort: row.sort,
    status: row.status,
    description: row.description || ''
  });

  sourceDialogVisible.value = true;
};

// 物料来源：删除
const handleDeleteSource = async (row) => {
  if (sourceSubmitLoading.value) return;
  sourceSubmitLoading.value = true;
  try {
    await baseDataApi.deleteMaterialSource(row.id);
    ElMessage.success('删除成功');
    loadSourceData();
  } catch (error) {
    console.error('删除失败:', error);
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  } finally {
    sourceSubmitLoading.value = false;
  }
};

// 物料来源：切换状态
const handleToggleSourceStatus = async (row) => {
  if (sourceSubmitLoading.value) return;
  const newStatus = Number(row.status) === 1 ? 0 : 1;
  const statusText = newStatus === 1 ? '启用' : '禁用';
  sourceSubmitLoading.value = true;
  try {
    await baseDataApi.updateMaterialSource(row.id, { ...row, status: newStatus });
    ElMessage.success(`${statusText}成功`);
    loadSourceData();
  } catch (error) {
    console.error('状态切换失败:', error);
    ElMessage.error(getApiErrorMessage(error, '操作失败'));
  } finally {
    sourceSubmitLoading.value = false;
  }
};

// 监听视图切换
watch(viewType, (newType) => {
  if (newType === 'sources') {
    loadSourceData();
  } else if (newType === 'inspections') {
    loadInspectionData();
  }
});
const createTypeBatchActions = (resource, update, remove) => [
  { key: 'enable', label: '启用', type: 'success', permission: `basedata:${resource}:update`, canRun: row => Number(row.status) !== 1, execute: row => update(row.id, { ...row, status: 1 }) },
  { key: 'disable', label: '禁用', type: 'warning', permission: `basedata:${resource}:update`, canRun: row => Number(row.status) === 1, execute: row => update(row.id, { ...row, status: 0 }) },
  { key: 'delete', label: '删除', type: 'danger', permission: `basedata:${resource}:delete`, canRun: row => Number(row.status) !== 1, compareRows: (left, right) => Number(right.level || 0) - Number(left.level || 0), execute: row => remove(row.id) }
]
const refreshBatchCategories = () => {
  categoryOptionsLoaded.value = false
  return loadAllData()
}
const categoryBatchActions = createTypeBatchActions('productcategories', (id, data) => baseDataApi.updateProductCategory(id, data), id => baseDataApi.deleteProductCategory(id))
const sourceBatchActions = createTypeBatchActions('materialsources', (id, data) => baseDataApi.updateMaterialSource(id, data), id => baseDataApi.deleteMaterialSource(id))
const inspectionBatchActions = createTypeBatchActions('inspectionmethods', (id, data) => baseDataApi.updateInspectionMethod(id, data), id => baseDataApi.deleteInspectionMethod(id))
</script>

<style scoped>
.dialog-footer {
  text-align: right;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.sources-placeholder {
  padding: 40px 20px;
  text-align: center;
}

.sources-placeholder .el-empty__description p {
  margin: 5px 0;
  color: var(--color-text-regular);
}

.view-switch-card {
  margin-bottom: var(--spacing-lg);
}

.view-content {
  padding: 10px 0;
}

.view-description {
  margin: 0 0 15px 0;
  color: var(--color-text-regular);
  font-size: 14px;
}

.sources-summary {
  display: flex;
  gap: 30px;
  flex-wrap: wrap;
}

.source-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.source-label {
  font-weight: 500;
  color: var(--color-text-primary);
}

.source-count {
  color: var(--color-text-regular);
  font-size: 14px;
}
</style>
