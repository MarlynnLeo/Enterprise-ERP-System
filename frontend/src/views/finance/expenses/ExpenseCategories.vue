<!--
/**
 * ExpenseCategories.vue
 * @description 费用类别序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page expense-categories-container">
    <PageHeader title="费用类别" subtitle="维护费用分类、子类型和启停状态">
      <template #actions>
        <el-button v-permission="'finance:expenses:create'" type="primary" :icon="Plus" @click="handleAdd(null)">
          新增一级类型
        </el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="fetchCategories">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ categoryStats.totalCount }}</div>
        <div class="stat-label">总分类数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ categoryStats.parentCount }}</div>
        <div class="stat-label">一级大类</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ categoryStats.childCount }}</div>
        <div class="stat-label">明细子类</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ categoryStats.activeCount }}</div>
        <div class="stat-label">正常启用类</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>费用类别序时台账</strong>
          <TableInteractionHelp content="维护费用层级分类、记账科目绑定与启停状态。单击行选中类别，双击快速打开编辑对话框" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:expenses:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="handleAdd(null)"
            >
              新增一级类型
            </el-button>
            <el-button
              v-if="selectedCategory"
              v-permission="'finance:expenses:update'"
              size="small"
              :icon="Edit"
              @click="handleEdit(selectedCategory)"
            >
              编辑类型
            </el-button>
            <el-button
              v-if="selectedCategory && !selectedCategory.parentId"
              v-permission="'finance:expenses:create'"
              type="success"
              plain
              size="small"
              :icon="Plus"
              @click="handleAdd(selectedCategory.id)"
            >
              添加子类
            </el-button>
            <el-button
              v-if="selectedCategory"
              v-permission="'finance:expenses:delete'"
              type="danger"
              plain
              size="small"
              :icon="Delete"
              :disabled="hasCategoryChildren(selectedCategory) || saving || Boolean(pendingCategoryId)"
              :title="hasCategoryChildren(selectedCategory) ? '请先删除子类型' : ''"
              @click="handleDelete(selectedCategory)"
            >
              删除
            </el-button>
            <el-button
              v-permission="'system:settings:update'"
              size="small"
              @click="handleInit"
            >
              初始化预设
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="fetchCategories"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="fetchCategories"
            :loading="loading || saving || initializing || Boolean(pendingCategoryId)"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saving || initializing || Boolean(pendingCategoryId)) || busy" @click="fetchCategories">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedCategory">
            <span>类型名称：<strong>{{ selectedCategory.name }}</strong></span>
            <span>编码：<strong>{{ selectedCategory.code }}</strong></span>
            <span>记账科目：<strong>{{ selectedCategory.glAccountCode || '未绑定（使用默认）' }}</strong></span>
            <span>层级：<strong>{{ selectedCategory.level + 1 }} 级</strong></span>
            <span>
              状态：
              <el-tag :type="Number(selectedCategory.status) === 1 ? 'success' : 'info'" size="small">
                {{ Number(selectedCategory.status) === 1 ? '启用中' : '已停用' }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ categoryStats.totalCount }} 项</span>
        </div>
      </div>

      <!-- 主表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="categoryTableRef" data-no-auto-sort
          v-loading="loading"
          :data="categoryList"
          class="journal-table table-row-click w-full"
          row-key="id"
          border
          stripe
          highlight-current-row
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left" :selectable="() => (!loading) && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无费用类型数据">
              <el-button v-permission="'system:settings:update'" type="primary" @click="handleInit">
                初始化预设类型
              </el-button>
            </EmptyState>
          </template>
          <el-table-column prop="name" label="类型名称" min-width="200">
            <template #default="{ row }">
              <span :class="{ 'parent-category': !row.parentId }" :style="{ paddingLeft: `${row.level * 20}px` }" :title="row.fullPath">{{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="code" label="类型编码" width="150" />
          <el-table-column prop="glAccountCode" label="记账科目" width="130" />
          <el-table-column prop="description" label="描述" min-width="200" show-overflow-tooltip />
          <el-table-column prop="sortOrder" label="排序" width="80" />
          <el-table-column prop="status" label="状态" width="100">
            <template #default="{ row }">
              <el-switch
                v-permission="'finance:expenses:update'"
                v-model="row.status"
                :active-value="1"
                :inactive-value="0"
                :disabled="Boolean(pendingCategoryId) || saving || initializing || batchBusy || checkedRows.length > 1"
                @change="handleToggleStatus(row)"
              />
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>费用类别总计：<strong>{{ categoryStats.totalCount }} 项</strong></span>
        <span>一级大类：<strong>{{ categoryStats.parentCount }} 个</strong></span>
        <span>明细子类：<strong>{{ categoryStats.childCount }} 个</strong></span>
        <span>正常启用：<strong>{{ categoryStats.activeCount }} 个</strong></span>
      </div>
    </el-card>

    <AppDialog
      v-model="dialogVisible"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      :title="dialogMode === 'add' ? '新增费用类型' : '编辑费用类型'"
      mode="form"
      width="500px"
      :close-on-click-modal="false"
    >
      <el-form ref="categoryFormRef" :model="categoryForm" :rules="categoryRules" label-width="100px" :disabled="saving">
        <el-form-item label="类型编码" prop="code">
          <el-input v-model="categoryForm.code" placeholder="如 CERT_ISO" :disabled="dialogMode === 'edit'" />
        </el-form-item>
        <el-form-item label="类型名称" prop="name">
          <el-input v-model="categoryForm.name" placeholder="请输入类型名称" />
        </el-form-item>
        <el-form-item label="上级类型">
          <el-select v-model="categoryForm.parentId" placeholder="无（一级类型）" clearable class="w-full">
            <el-option
              v-for="cat in parentCategories"
              :key="cat.id"
              :label="cat.name"
              :value="cat.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="categoryForm.description" type="textarea" :rows="2" placeholder="类型描述" />
        </el-form-item>
        <el-form-item label="记账科目" prop="glAccountCode">
          <el-select v-model="categoryForm.glAccountCode" filterable clearable placeholder="留空使用默认费用科目" class="w-full">
            <el-option v-for="account in accountOptions" :key="account.id" :value="account.accountCode" :label="`${account.accountCode} - ${account.accountName}`" />
          </el-select>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="categoryForm.sortOrder" :min="0" :max="999" />
        </el-form-item>
        <el-form-item label="状态">
          <el-switch v-model="categoryForm.status" :active-value="1" :inactive-value="0" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button
          v-permission="dialogMode === 'edit' ? 'finance:expenses:update' : 'finance:expenses:create'"
          type="primary"
          :loading="saving"
          @click="handleSave"
        >
          保存
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Edit, Delete, Refresh } from '@element-plus/icons-vue'
import { financeApi } from '@/api'
import { parseListData } from '@/utils/responseParser'

const categoryTableRef = ref(null)
const selectedCategory = ref(null)

const loading = ref(false)
const saving = ref(false)
const pendingCategoryId = ref(null)
const initializing = ref(false)
const categoryList = ref([])
const accountOptions = ref([])

const flattenCategories = (nodes, parentPath = [], parentId = null) => (nodes || []).flatMap(node => {
  const row = { ...node, parentId: node.parentId ?? parentId }
  delete row.children
  delete row.hasChildren
  const path = [...parentPath, row.name]
  row.level = parentPath.length
  row.fullPath = path.join(' / ')
  row.hasSubcategories = Boolean(node.children?.length)
  return [row, ...flattenCategories(node.children, path, row.id)]
})

const categoryStats = computed(() => {
  const allNodes = categoryList.value
  const parents = allNodes.filter(c => !c.parentId)
  const children = allNodes.filter(c => c.parentId)
  const active = allNodes.filter(c => Number(c.status) === 1)
  return {
    totalCount: allNodes.length,
    parentCount: parents.length,
    childCount: children.length,
    activeCount: active.length
  }
})

function handleRowSelect(row) {
  selectedCategory.value = row || null
}

function handleRowClick(row) {
  selectedCategory.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    handleEdit(row)
  }
}

const loadAccounts = async () => {
  const rows = parseListData(await financeApi.accounts.getOptions(), { enableLog: false })
  const byId = new Map(rows.map(account => [Number(account.id), account]))
  const enabled = (account, visited = new Set()) => {
    if (!account || !Number(account.isActive) || visited.has(Number(account.id))) return false
    visited.add(Number(account.id))
    return !account.parentId || enabled(byId.get(Number(account.parentId)), visited)
  }
  accountOptions.value = rows.filter(account => enabled(account) && /^(5|6)/.test(account.accountCode))
}

const dialogVisible = ref(false)
const dialogMode = ref('add')
const categoryFormRef = ref(null)
const categoryForm = reactive({
  id: null,
  code: '',
  name: '',
  parentId: null,
  description: '',
  glAccountCode: '',
  sortOrder: 0,
  status: 1
})

const categoryRules = computed(() => ({
  code: dialogMode.value === 'edit' ? [] : [
    { required: true, message: '请输入类型编码', trigger: 'blur' },
    {
      pattern: /^[A-Z][A-Z0-9_]*$/,
      message: '编码需以大写字母开头，仅支持大写字母、数字和下划线',
      trigger: 'blur'
    }
  ],
  name: [{ required: true, message: '请输入类型名称', trigger: 'blur' }]
}))

const parentCategories = computed(() => categoryList.value.filter(cat => !cat.parentId))

const resetForm = (parentId = null) => {
  Object.assign(categoryForm, {
    id: null,
    code: '',
    name: '',
    parentId: parentId,
    description: '',
    glAccountCode: '',
    sortOrder: 0,
    status: 1
  })
}

const fetchCategories = async () => {
  loading.value = true
  try {
    const res = await financeApi.getExpenseCategories({ tree: 'true', includeInactive: 'true' })
    categoryList.value = flattenCategories(parseListData(res, { enableLog: false }))
    if (selectedCategory.value) {
      selectedCategory.value = categoryList.value.find(c => String(c.id) === String(selectedCategory.value.id)) || null
    }
  } catch (error) {
    console.error('获取费用类型失败:', error)
    ElMessage.error(getApiErrorMessage(error, '获取费用类型失败'))
  } finally {
    loading.value = false
  }
}

const handleInit = async () => {
  if (initializing.value) return
  initializing.value = true
  try {
    await ElMessageBox.confirm('将初始化预设费用类型数据，确定继续吗？', '初始化确认', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'info'
    })

    loading.value = true
    await financeApi.initExpenseCategories()
    ElMessage.success('初始化成功')
    await fetchCategories()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error('初始化失败: ' + (getApiErrorMessage(error, '未知错误')))
    }
  } finally {
    loading.value = false
    initializing.value = false
  }
}

const handleAdd = async (parentId = null) => {
  dialogMode.value = 'add'
  resetForm(parentId)
  dialogVisible.value = true
  await nextTick()
  categoryFormRef.value?.clearValidate()
}

const handleEdit = async (row) => {
  dialogMode.value = 'edit'
  Object.assign(categoryForm, {
    id: row.id,
    code: row.code,
    name: row.name,
    parentId: row.parentId,
    description: row.description || '',
    glAccountCode: row.glAccountCode || '',
    sortOrder: row.sortOrder || 0,
    status: Number(row.status ?? 1)
  })
  dialogVisible.value = true
  await nextTick()
  categoryFormRef.value?.clearValidate()
}

const buildPayload = () => ({
  code: categoryForm.code,
  name: categoryForm.name,
  parentId: categoryForm.parentId,
  description: categoryForm.description,
  glAccountCode: categoryForm.glAccountCode || null,
  sortOrder: categoryForm.sortOrder,
  status: categoryForm.status
})

const handleSave = async () => {
  if (saving.value || !categoryFormRef.value) return
  saving.value = true
  try {
    if (!(await categoryFormRef.value.validate().catch(() => false))) return

    if (dialogMode.value === 'add') {
      await financeApi.createExpenseCategory(buildPayload())
    } else {
      await financeApi.updateExpenseCategory(categoryForm.id, buildPayload())
    }

    ElMessage.success(dialogMode.value === 'add' ? '创建成功' : '更新成功')
    dialogVisible.value = false
    await fetchCategories()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error('保存失败: ' + (getApiErrorMessage(error, '未知错误')))
    }
  } finally {
    saving.value = false
  }
}

const handleToggleStatus = async (row) => {
  if (pendingCategoryId.value || batchBusy.value) return
  pendingCategoryId.value = row.id
  const previousStatus = row.status === 1 ? 0 : 1
  try {
    await financeApi.updateExpenseCategory(row.id, { status: row.status })
    ElMessage.success(row.status === 1 ? '已启用' : '已禁用')
  } catch (error) {
    row.status = previousStatus
    ElMessage.error('操作失败: ' + (getApiErrorMessage(error, '未知错误')))
  } finally {
    pendingCategoryId.value = null
  }
}

const hasCategoryChildren = row => Boolean(row && (row.hasSubcategories || row.children?.length || categoryList.value.some(item => String(item.parentId) === String(row.id))))

const handleDelete = async (row) => {
  if (!row?.id || pendingCategoryId.value || batchBusy.value) return
  if (hasCategoryChildren(row)) {
    ElMessage.warning('该类型下存在子类型，请先删除子类型')
    return
  }
  pendingCategoryId.value = row.id
  try {
    await ElMessageBox.confirm(
      `确定要删除费用类型 "${row.name}" 吗？`,
      '删除确认',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )

    await financeApi.deleteExpenseCategory(row.id)
    ElMessage.success('删除成功')
    await fetchCategories()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error('删除失败: ' + (getApiErrorMessage(error, '未知错误')))
    }
  } finally {
    pendingCategoryId.value = null
  }
}

onMounted(() => {
  fetchCategories()
  loadAccounts().catch(error => ElMessage.error(getApiErrorMessage(error, '加载费用科目失败')))
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(categoryList, categoryTableRef)
const batchActions = createFinanceBatchActions('expenseCategories', financeApi, { getCategories: () => categoryList.value })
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

.parent-category {
  font-weight: 600;
  color: var(--el-color-primary);
}

</style>
