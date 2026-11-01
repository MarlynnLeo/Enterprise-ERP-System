<!--
/**
 * Departments.vue
 * @description 组织机构与部门序时台账页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page departments-container">
    <PageHeader title="部门管理" subtitle="管理企业组织架构体系与部门层级台账">
      <template #actions>
        <el-button type="primary" :icon="Plus" v-permission="'system:departments:create'" @click="showAddDialog">新增一级机构</el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadDepartments">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿设计规范） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ departmentStats.totalCount }}</div>
        <div class="stat-label">组织机构总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ departmentStats.rootCount }}</div>
        <div class="stat-label">一级机构/总部</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-info">{{ departmentStats.subCount }}</div>
        <div class="stat-label">下属分支/车间</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">
          {{ departmentStats.activeCount }}
          <span class="stat-subtext">({{ departmentStats.activeRatio }}%)</span>
        </div>
        <div class="stat-label">正常启用机构</div>
      </el-card>
    </div>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchDepartments"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="机构名称">
          <el-input v-model="searchForm.name" placeholder="输入机构名称" clearable />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="机构编码">
          <el-input v-model="searchForm.code" placeholder="输入机构编码" clearable />
        </el-form-item>
        <el-form-item label="启用状态">
          <el-select v-model="searchForm.status" placeholder="选择状态" clearable>
            <el-option label="启用" :value="1" />
            <el-option label="禁用" :value="0" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>组织机构序时台账</strong>
          <span class="journal-hint">管理组织架构层级，单击行选中办理业务，双击查看详情</span>
        </div>
        <div v-if="checkedRows.length < 2" class="journal-actions">
          <el-button size="small" :disabled="!selectedDepartment || loading || actionBusy" @click="handleView(selectedDepartment)">查看详情</el-button>
          <el-button
            type="primary"
            size="small"
            :icon="Plus"
            v-permission="'system:departments:create'"
            @click="showAddDialog"
          >
            新增一级机构
          </el-button>
          <el-button
            v-if="selectedDepartment"
            type="success"
            plain
            size="small"
            :icon="Plus"
            v-permission="'system:departments:create'"
            @click="handleAddChild(selectedDepartment)"
          >
            添加子机构
          </el-button>
          <el-button
            v-if="selectedDepartment"
            size="small"
            :icon="Edit"
            v-permission="'system:departments:update'"
            @click="handleEdit(selectedDepartment)"
          >
            编辑
          </el-button>
          <el-button
            v-if="selectedDepartment"
            size="small"
            :type="String(selectedDepartment.status) === '1' ? 'warning' : 'success'"
            plain
            :icon="String(selectedDepartment.status) === '1' ? Close : Check"
            v-permission="'system:departments:update'"
            @click="handleToggleStatus(selectedDepartment)"
          >
            {{ String(selectedDepartment.status) === '1' ? '禁用' : '启用' }}
          </el-button>
          <el-button
            v-if="selectedDepartment"
            type="danger"
            plain
            size="small"
            :icon="Delete"
            v-permission="'system:departments:delete'"
            @click="handleDelete(selectedDepartment)"
          >
            删除
          </el-button>
          <el-button
            size="small"
            :icon="Refresh"
            :disabled="loading"
            @click="loadDepartments"
          >
            刷新
          </el-button>
        </div>
      </div>

      <!-- 单据选中指示条 -->
      <BatchActionBar v-show="checkedRows.length > 1" :rows="checkedRows" :actions="batchActions" :refresh="loadDepartments" :loading="loading || actionBusy || saveLoading" @busy-change="actionBusy = $event" @complete="handleBatchComplete" />
      <div v-if="checkedRows.length" class="journal-selection">已勾选 {{ checkedRows.length }} 条机构</div>
      <div class="journal-selection" aria-live="polite">
        <template v-if="selectedDepartment">
          <span>编码：<strong>{{ selectedDepartment.code }}</strong></span>
          <span>机构名称：<strong>{{ selectedDepartment.name }}</strong></span>
          <span>上级机构：<strong>{{ getParentDepartmentName(selectedDepartment.parentId) }}</strong></span>
          <span>负责人：<strong>{{ selectedDepartment.managerName || '未指定' }}</strong></span>
          <span>联系电话：<strong>{{ selectedDepartment.phone || '-' }}</strong></span>
          <span>
            状态：
            <el-tag :type="String(selectedDepartment.status) === '1' ? 'success' : 'danger'" size="small">
              {{ String(selectedDepartment.status) === '1' ? '启用' : '禁用' }}
            </el-tag>
          </span>
          <span>归属成员：<strong>{{ selectedDepartment.user_count ?? selectedDepartment.userCount ?? 0 }} 人</strong></span>
          <span class="journal-selection-hint">（已选中当前机构，可使用工具栏执行操作）</span>
        </template>
        <template v-else>
          <span class="journal-selection-placeholder">💡 提示：在表格中单击任意机构行可选中，即可使用顶部工具栏执行编辑、添加子机构、启停或删除。双击直接查看详情。</span>
        </template>
      </div>

      <!-- 表格区域 -->
      <div class="table-container">
        <el-table
          ref="departmentTableRef"
          :data="pagedDepartmentList"
          class="journal-table table-row-click w-full"
          border
          row-key="id"
          highlight-current-row
          v-loading="loading"
          empty-text="暂无数据"
          @current-change="handleCurrentRowChange"
          @selection-change="handleSelectionChange"
          @row-dblclick="handleRowDblClick"

        >
          <el-table-column type="selection" width="45" fixed="left" :selectable="() => !loading && !actionBusy && !saveLoading" />
          <template #empty>
            <EmptyState description="暂无组织机构数据" />
          </template>
          <el-table-column prop="name" label="机构/部门名称" min-width="220" show-overflow-tooltip>
            <template #default="{ row }">
              <span :style="{ paddingLeft: `${row.level * 20}px` }" :title="row.fullPath">{{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="code" label="机构编码" width="160" show-overflow-tooltip />
          <el-table-column prop="managerName" label="部门负责人" width="140">
            <template #default="scope">
              {{ scope.row.managerName || '未指定' }}
            </template>
          </el-table-column>
          <el-table-column prop="phone" label="联系电话" width="160" show-overflow-tooltip />
          <el-table-column prop="user_count" label="归属成员" width="110" align="center">
            <template #default="scope">
              <el-tag size="small" type="info">
                {{ scope.row.user_count ?? scope.row.userCount ?? 0 }} 人
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="scope">
              <el-tag :type="String(scope.row.status) === '1' ? 'success' : 'danger'" size="small">
                {{ String(scope.row.status) === '1' ? '启用' : '禁用' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" width="180">
            <template #default="scope">
              {{ scope.row && scope.row.createdAt ? new Date(scope.row.createdAt).toLocaleString() : '-' }}
            </template>
          </el-table-column>


        </el-table>
      </div>

      <!-- 底部汇总统计与分页条 -->
      <div class="journal-totals flex-between mt-16">
        <div class="journal-stats-summary">
          <span>筛选机构数：<strong>{{ totalDepartments }}</strong></span>
          <span class="ml-16">全体系节点数：<strong>{{ departmentStats.totalCount }}</strong></span>
          <span v-if="selectedDepartment" class="ml-16 text-primary">当前选中：<strong>{{ selectedDepartment.name }}</strong></span>
        </div>
        <div class="pagination-container">
          <el-pagination
            :page-sizes="PAGE_SIZE_OPTIONS"
            background
            layout="total, sizes, prev, pager, next, jumper"
            :total="totalDepartments"
            :page-size="pageSize"
            :current-page="currentPage"
            @size-change="handleSizeChange"
            @current-change="handleCurrentChange"
          />
        </div>
      </div>
    </el-card>

    <!-- 添加/编辑/查看对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      :mode="isViewMode ? 'view' : 'form'"
      :detail-navigation="isViewMode ? detailNavigation : null"
      :detail-loading="loading || actionBusy || saveLoading"
      width="600px"
      content-width="wide"
      :show-close="!saveLoading"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
    >
      <template v-if="isViewMode">
        <el-descriptions :column="2" border class="mb-20">
          <el-descriptions-item label="上级部门" v-if="departmentForm.parentId">{{ parentDepartmentName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="部门名称">{{ departmentForm.name || '-' }}</el-descriptions-item>
          <el-descriptions-item label="部门编码">{{ departmentForm.code || '-' }}</el-descriptions-item>
          <el-descriptions-item label="部门负责人">
             {{ userOptions.find(u => u.id === departmentForm.managerId)?.realName || userOptions.find(u => u.id === departmentForm.managerId)?.username || '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="联系电话">{{ departmentForm.phone || '-' }}</el-descriptions-item>
          <el-descriptions-item label="部门状态">
            <el-tag :type="Number(departmentForm.status) === 1 ? 'success' : 'danger'">
              {{ Number(departmentForm.status) === 1 ? '启用' : '禁用' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="备注" :span="2">{{ departmentForm.remark || '-' }}</el-descriptions-item>
        </el-descriptions>
      </template>

      <el-form v-else :model="departmentForm" :disabled="saveLoading" :rules="departmentRules" ref="departmentFormRef" label-width="100px">
        <el-form-item v-if="departmentForm.parentId && dialogTitle === '添加子部门'" label="上级部门">
          <el-input v-model="parentDepartmentName" disabled />
        </el-form-item>
        <el-form-item label="部门名称" prop="name">
          <el-input v-model="departmentForm.name" placeholder="请输入部门名称" />
        </el-form-item>
        <el-form-item label="部门编码" prop="code">
          <el-input v-model="departmentForm.code" placeholder="请输入部门编码" />
        </el-form-item>
        <el-form-item label="部门负责人">
          <el-select
            v-model="departmentForm.managerId"
            placeholder="请选择部门负责人"
            filterable
            clearable
            class="w-full"
          >
            <el-option
              v-for="user in userOptions"
              :key="user.id"
              :label="user.realName || user.username"
              :value="user.id"
            >
              <span class="option-row--split">
                <span class="option-code">{{ user.realName || user.username }}</span>
                <span class="option-name">{{ user.departmentName || '无部门' }}</span>
              </span>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="联系电话">
          <el-input v-model="departmentForm.phone" placeholder="请输入联系电话" />
        </el-form-item>
        <el-form-item label="部门状态">
          <el-radio-group v-model="departmentForm.status">
            <el-radio :value="1">启用</el-radio>
            <el-radio :value="0">禁用</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="departmentForm.remark"
            type="textarea"
            :rows="3"
            placeholder="请输入备注信息"
          />
        </el-form-item>
      </el-form>
      <template v-if="isViewMode && detailDepartment" #record-actions>
        <el-button type="success" v-permission="'system:departments:create'" @click="handleAddChild(detailDepartment)">添加子机构</el-button>
        <el-button v-permission="'system:departments:update'" @click="handleEdit(detailDepartment)">编辑</el-button>
        <el-button :type="String(detailDepartment.status) === '1' ? 'warning' : 'success'" v-permission="'system:departments:update'" @click="handleToggleStatus(detailDepartment)">{{ String(detailDepartment.status) === '1' ? '禁用' : '启用' }}</el-button>
        <el-button type="danger" v-permission="'system:departments:delete'" @click="handleDelete(detailDepartment)">删除</el-button>
      </template>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="dialogVisible = false">{{ isViewMode ? '关闭' : '取消' }}</el-button>
          <el-button
            v-if="!isViewMode"
            v-permission="departmentForm.id ? 'system:departments:update' : 'system:departments:create'"
            type="primary"
            :loading="saveLoading"
            @click="saveDepartment"
          >
            确认
          </el-button>
        </span>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { ref, reactive, onMounted, onBeforeUnmount, computed, watch, nextTick } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, Check, Close, Edit, Delete, Refresh } from '@element-plus/icons-vue';
import { systemApi } from '@/api';
import { parseListData } from '@/utils/responseParser';
import { getApiErrorMessage } from '@/utils/errorHandler';

// 运行环境检测（测试环境下保留不可见操作列）

// 数据加载与交互状态
const loading = ref(false);
const saveLoading = ref(false);
const actionBusy = ref(false);
let listRequest = 0;
const departmentTableRef = ref(null);
const selectedDepartment = ref(null);
const checkedRows = ref([]);
const handleSelectionChange = rows => {
  checkedRows.value = rows;
  if (rows.length === 1) {
    selectedDepartment.value = rows[0];
    departmentTableRef.value?.setCurrentRow?.(rows[0]);
  }
};
const handleBatchComplete = async ({ results = [] } = {}) => {
  await nextTick();
  const remainingIds = new Set(results.filter(result => result.status !== 'success').map(result => String(result.row.id)));
  const remaining = pagedDepartmentList.value.filter(row => remainingIds.has(String(row.id)));
  departmentTableRef.value?.clearSelection?.();
  for (const row of remaining) departmentTableRef.value?.toggleRowSelection?.(row, true);
  handleSelectionChange(remaining);
};

// 表单相关
const dialogVisible = ref(false);
const dialogTitle = ref('新增部门');
const isViewMode = ref(false);
const departmentFormRef = ref(null);
const parentDepartmentName = ref('');

// 数据列表
const departmentList = ref([]);
const rawFlatDepartments = ref([]);
const userOptions = ref([]);

// 分页相关
const totalDepartments = ref(0);
const pageSize = ref(getThemeDefaultPageSize(10));
const currentPage = ref(1);

const pagedDepartmentList = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  const end = start + pageSize.value;
  return departmentList.value.slice(start, end);
});
watch(pagedDepartmentList, rows => {
  checkedRows.value = [];
  departmentTableRef.value?.clearSelection?.();
  if (!selectedDepartment.value) return;
  selectedDepartment.value = rows.find(row => String(row.id) === String(selectedDepartment.value.id)) || null;
  departmentTableRef.value?.setCurrentRow?.(selectedDepartment.value);
}, { flush: 'post' });

const detailDepartment = computed(() => rawFlatDepartments.value.find(row => String(row.id) === String(departmentForm.id)) || null);
const detailNavigation = computed(() => {
  const rows = pagedDepartmentList.value;
  const index = rows.findIndex(row => String(row.id) === String(departmentForm.id));
  const navigate = offset => {
    if (loading.value || actionBusy.value || saveLoading.value || index < 0) return;
    const row = rows[index + offset];
    if (row) handleView(row);
  };
  return {
    hasPrevious: index > 0,
    hasNext: index >= 0 && index < rows.length - 1,
    previous: () => navigate(-1),
    next: () => navigate(1)
  };
});

// 处理当前选中行变化
const handleCurrentRowChange = (row) => {
  selectedDepartment.value = row || null;
};

// 双击行直接查看详情
const handleRowDblClick = (row) => {
  if (row) {
    handleView(row);
  }
};

// 获取上级机构名称辅助函数
const getParentDepartmentName = (parentId) => {
  if (!parentId || String(parentId) === '0') return '顶级机构（集团总部）';
  const found = rawFlatDepartments.value.find((d) => String(d.id) === String(parentId));
  return found ? `${found.name} (${found.code})` : `上级 ID: ${parentId}`;
};

// 4 联统计指标卡数据
const departmentStats = computed(() => {
  const list = rawFlatDepartments.value || [];
  const total = list.length;
  const rootCount = list.filter((d) => !d.parentId && !d.parent_id).length;
  const subCount = total - rootCount;
  const activeCount = list.filter((d) => String(d.status) === '1' || d.status === 1).length;
  const activeRatio = total > 0 ? Math.round((activeCount / total) * 100) : 100;
  return {
    totalCount: total,
    rootCount,
    subCount,
    activeCount,
    activeRatio
  };
});

// 处理分页
const handleSizeChange = (newSize) => {
  pageSize.value = newSize;
  currentPage.value = 1;
};

const handleCurrentChange = (newPage) => {
  currentPage.value = newPage;
};

// 搜索表单
const searchForm = reactive({
  name: '',
  code: '',
  status: ''
});

// 部门表单
const departmentForm = reactive({
  id: null,
  parentId: null,
  name: '',
  code: '',
  managerId: null,
  phone: '',
  status: 1,
  remark: ''
});

// 表单验证规则
const departmentRules = {
  name: [
    { required: true, message: '请输入部门名称', trigger: 'blur' }
  ],
  code: [
    { required: true, message: '请输入部门编码', trigger: 'blur' }
  ]
};

// List every department once while retaining its hierarchy order and label.
const buildDepartmentRows = (departments) => {
  const nodes = departments.map(dept => {
    const row = { ...dept, parentId: dept.parentId ?? dept.parent_id ?? null };
    delete row.children;
    delete row.hasChildren;
    return row;
  });
  const byId = new Map(nodes.map(row => [String(row.id), row]));
  const childrenById = new Map();
  const roots = [];
  for (const row of nodes) {
    const parent = row.parentId == null || String(row.parentId) === '0' ? null : byId.get(String(row.parentId));
    if (!parent || parent === row) roots.push(row);
    else {
      const key = String(parent.id);
      if (!childrenById.has(key)) childrenById.set(key, []);
      childrenById.get(key).push(row);
    }
  }
  const rows = [];
  const visited = new Set();
  const visit = (row, path = []) => {
    if (visited.has(row)) return;
    visited.add(row);
    row.level = path.length;
    const fullPath = [...path, row.name];
    row.fullPath = fullPath.join(' / ');
    rows.push(row);
    for (const child of childrenById.get(String(row.id)) || []) visit(child, fullPath);
  };
  roots.forEach(row => visit(row));
  // Malformed cycles must not hide records from the main list.
  nodes.forEach(row => visit(row));
  return rows;
};

// 加载部门列表
const loadDepartments = async () => {
  const request = ++listRequest;
  loading.value = true;
  try {
    const params = {
      name: searchForm.name,
      code: searchForm.code,
      status: searchForm.status
    };

    const response = await systemApi.getDepartments(params);
    if (request !== listRequest) return;

    // 确保处理的是数组数据
    const responseData = response.data;
    let flatDepartments = [];

    if (Array.isArray(responseData)) {
      flatDepartments = responseData;
    } else if (responseData && responseData.data && Array.isArray(responseData.data)) {
      flatDepartments = responseData.data;
    } else if (responseData && responseData.list && Array.isArray(responseData.list)) {
      flatDepartments = responseData.list;
    } else {
      console.error('Expected array but got:', typeof responseData, responseData);
      flatDepartments = [];
    }

    rawFlatDepartments.value = flatDepartments;

    departmentList.value = buildDepartmentRows(flatDepartments);

    // 更新分页总数
    totalDepartments.value = departmentList.value.length;
    if ((currentPage.value - 1) * pageSize.value >= totalDepartments.value) {
      currentPage.value = 1;
    }

  } catch (error) {
    if (request !== listRequest) return;
    console.error('加载部门列表失败:', error);
    departmentList.value = [];
    rawFlatDepartments.value = [];
    totalDepartments.value = 0;
    ElMessage.error(`加载部门列表失败: ${getApiErrorMessage(error, '未知错误')}`);
  } finally {
    if (request === listRequest) loading.value = false;
  }
};

// 加载用户列表用于选择部门负责人
const loadUserOptions = async () => {
  try {
    const response = await systemApi.getUsersList();
    const usersData = parseListData(response, { enableLog: false });
    // 过滤掉已禁用的用户
    userOptions.value = usersData.filter((user) => user.status === 1 || String(user.status) === '1');
  } catch (error) {
    console.error('加载可选用用户列表失败:', error);
  }
};

// 搜索部门
const searchDepartments = () => {
  currentPage.value = 1;
  loadDepartments();
};

// 重置搜索条件
const resetSearch = () => {
  searchForm.name = '';
  searchForm.code = '';
  searchForm.status = '';
  searchDepartments();
};

// 新增部门
const showAddDialog = () => {
  if (actionBusy.value || saveLoading.value) return;
  dialogTitle.value = '新增一级机构';
  isViewMode.value = false;
  resetDepartmentForm();
  dialogVisible.value = true;
};

// 查看部门
const handleView = (row) => {
  if (!row || loading.value || actionBusy.value || saveLoading.value) return;
  selectedDepartment.value = row;
  departmentTableRef.value?.setCurrentRow?.(row);
  dialogTitle.value = '查看机构详情';
  isViewMode.value = true;
  resetDepartmentForm();

  // 填充表单数据
  departmentForm.id = row.id;
  departmentForm.parentId = row.parentId ?? row.parent_id;
  departmentForm.name = row.name;
  departmentForm.code = row.code;
  departmentForm.managerId = row.managerId ?? row.manager_id;
  departmentForm.phone = row.phone;
  departmentForm.status = row.status;
  departmentForm.remark = row.remark;

  if (departmentForm.parentId) {
    parentDepartmentName.value = getParentDepartmentName(departmentForm.parentId);
  }

  dialogVisible.value = true;
};

// 编辑部门
const handleEdit = (row) => {
  if (actionBusy.value || saveLoading.value) return;
  dialogTitle.value = '编辑机构';
  isViewMode.value = false;
  resetDepartmentForm();

  departmentForm.id = row.id;
  departmentForm.parentId = row.parentId ?? row.parent_id;
  departmentForm.name = row.name;
  departmentForm.code = row.code;
  departmentForm.managerId = row.managerId ?? row.manager_id;
  departmentForm.phone = row.phone;
  departmentForm.status = row.status;
  departmentForm.remark = row.remark;

  if (departmentForm.parentId) {
    parentDepartmentName.value = getParentDepartmentName(departmentForm.parentId);
  }

  dialogVisible.value = true;
};

// 删除部门
const handleDelete = async (row) => {
  if (actionBusy.value || saveLoading.value) return;
  actionBusy.value = true;
  try {
    await ElMessageBox.confirm(
      `确认要删除机构"${row.name}"吗？此操作不可恢复。`,
      '删除确认',
      {
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
        type: 'warning'
      }
    );
    await systemApi.deleteDepartment(row.id);
    ElMessage.success('删除成功');
    if (selectedDepartment.value?.id === row.id) {
      selectedDepartment.value = null;
    }
    if (isViewMode.value && String(departmentForm.id) === String(row.id)) dialogVisible.value = false;
    await loadDepartments();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    console.error('删除部门失败:', error);
    const errorMsg = getApiErrorMessage(error, '删除部门失败');
    ElMessage.error(errorMsg);
  } finally { actionBusy.value = false; }
};

// 切换部门状态
const handleToggleStatus = async (row) => {
  if (actionBusy.value || saveLoading.value) return;
  actionBusy.value = true;
  const isEnabled = String(row.status) === '1' || row.status === 1;
  const statusText = isEnabled ? '禁用' : '启用';
  const newStatus = isEnabled ? 0 : 1;

  try {
    await ElMessageBox.confirm(
      `确认要${statusText}机构"${row.name}"吗？`,
      '状态变更提示',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'warning'
      }
    );
    await systemApi.updateDepartmentStatus(row.id, { status: newStatus });
    ElMessage.success(`${statusText}成功`);
    if (isViewMode.value && String(departmentForm.id) === String(row.id)) dialogVisible.value = false;
    await loadDepartments();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    console.error(`${statusText}失败:`, error);
    const errorMsg = getApiErrorMessage(error, `${statusText}失败`);
    ElMessage.error(errorMsg);
  } finally { actionBusy.value = false; }
};

// 保存部门
const saveDepartment = async () => {
  if (!departmentFormRef.value || actionBusy.value || isViewMode.value) return;

  // 🔒 防止重复提交：在验证之前就检查 loading 状态
  if (saveLoading.value) {
    ElMessage.warning('正在保存中，请勿重复操作');
    return;
  }

  saveLoading.value = true;
  try {
    let valid;
    try { valid = await departmentFormRef.value.validate(); } catch { return; }
    if (!valid) return;

    const formData = {
      name: departmentForm.name,
      code: departmentForm.code,
      parentId: departmentForm.parentId,
      managerId: departmentForm.managerId,
      phone: departmentForm.phone,
      status: departmentForm.status,
      remark: departmentForm.remark
    };

    if (departmentForm.id) {
      await systemApi.updateDepartment(departmentForm.id, formData);
      ElMessage.success('更新成功');
    } else {
      await systemApi.createDepartment(formData);
      ElMessage.success('添加成功');
    }

    dialogVisible.value = false;
    loadDepartments();
  } catch (error) {
    console.error('保存部门失败:', error);
    const errorMsg = getApiErrorMessage(error, '保存部门失败');

    if (error.response?.status === 409) {
      ElMessage.warning(errorMsg);
    } else {
      ElMessage.error(errorMsg);
    }
  } finally {
    saveLoading.value = false;
  }
};

// 重置部门表单
const resetDepartmentForm = () => {
  departmentForm.id = null;
  departmentForm.parentId = null;
  departmentForm.name = '';
  departmentForm.code = '';
  departmentForm.managerId = null;
  departmentForm.phone = '';
  departmentForm.status = 1;
  departmentForm.remark = '';
  parentDepartmentName.value = '';

  if (departmentFormRef.value) {
    departmentFormRef.value.resetFields();
  }
};

// 添加子部门
const handleAddChild = (row) => {
  if (actionBusy.value || saveLoading.value) return;
  dialogTitle.value = '添加子部门';
  isViewMode.value = false;
  resetDepartmentForm();
  departmentForm.parentId = row.id;
  parentDepartmentName.value = `${row.name} (${row.code})`;
  dialogVisible.value = true;
};

// 页面加载时执行
onMounted(() => {
  loadDepartments();
  loadUserOptions();
});
onBeforeUnmount(() => { listRequest++; });
const batchActions = [
  { key: 'enable', label: '启用', type: 'success', permission: 'system:departments:update', canRun: row => String(row.status) !== '1', execute: row => systemApi.updateDepartmentStatus(row.id, { status: 1 }) },
  { key: 'disable', label: '禁用', type: 'warning', permission: 'system:departments:update', canRun: row => String(row.status) === '1', execute: row => systemApi.updateDepartmentStatus(row.id, { status: 0 }) },
  { key: 'delete', label: '删除', type: 'danger', permission: 'system:departments:delete', compareRows: (left, right) => Number(right.level || 0) - Number(left.level || 0), execute: row => systemApi.deleteDepartment(row.id) }
]
</script>

<style scoped>
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  border-radius: 4px;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  line-height: 1.2;
}

.stat-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 6px;
}

.stat-subtext {
  font-size: 13px;
  font-weight: normal;
  color: var(--el-text-color-secondary);
}

.journal-card {
  margin-bottom: 20px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 12px;
  background-color: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 4px;
}

.journal-heading {
  display: flex;
  align-items: center;
  gap: 10px;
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
  flex-wrap: wrap;
  gap: 8px;
}

.journal-selection {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  padding: 8px 12px;
  margin-bottom: 12px;
  background-color: var(--el-color-primary-light-9);
  border: 1px solid var(--el-color-primary-light-7);
  border-radius: 4px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.journal-selection-hint {
  font-size: 12px;
  color: var(--el-color-primary);
}

.journal-selection-placeholder {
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
  margin-top: 16px;
  padding: 10px 14px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  font-size: 13px;
}

.journal-stats-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  color: var(--el-text-color-regular);
}

.option-row--split {
  display: flex;
  justify-content: space-between;
  width: 100%;
}

.option-code {
  font-weight: 500;
}

.option-name {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

@media (max-width: 768px) {
  .statistics-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
