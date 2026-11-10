<!--
/**
 * TaxAccountConfig.vue
 * @description 税务科目配置序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page tax-account-config-container">
    <PageHeader title="税务科目配置" subtitle="进销项税与税务相关会计科目映射规则">
      <template #actions>
        <el-button v-permission="'finance:tax:create'" type="primary" :icon="Plus" :disabled="submitLoading || deletingId !== null || batchBusy" @click="handleAdd">
          新增配置
        </el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadData">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ configStats.totalCount }}</div>
        <div class="stat-label">配置规则总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ configStats.inputCount }}</div>
        <div class="stat-label">进项税规则</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ configStats.outputCount }}</div>
        <div class="stat-label">销项税规则</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ configStats.boundCount }}</div>
        <div class="stat-label">已映射会计科目</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>税务科目配置序时台账</strong>
          <TableInteractionHelp content="维护进销项税与总账科目绑定规则。单击行选中配置，双击快速打开编辑对话框" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:tax:create'"
              type="primary"
              size="small"
              :icon="Plus"
              :disabled="submitLoading || deletingId !== null || batchBusy" @click="handleAdd"
            >
              新增配置
            </el-button>
            <el-button
              v-if="selectedConfig"
              v-permission="'finance:tax:update'"
              size="small"
              :icon="Edit"
              :disabled="submitLoading || deletingId !== null" @click="handleEdit(selectedConfig)"
            >
              编辑配置
            </el-button>
            <el-button
              v-if="selectedConfig"
              v-permission="'finance:tax:delete'"
              type="danger"
              plain
              size="small"
              :icon="Delete"
              :disabled="submitLoading || deletingId !== null"
              :loading="deletingId === selectedConfig.id"
              @click="handleDelete(selectedConfig)"
            >
              删除
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadData"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadData"
            :loading="loading || submitLoading || deletingId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || submitLoading || deletingId !== null) || busy" @click="loadData">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedConfig">
            <span>配置键：<strong>{{ selectedConfig.configKey }}</strong></span>
            <span>配置名称：<strong>{{ selectedConfig.configName }}</strong></span>
            <span>科目代码：<strong>{{ selectedConfig.accountCode || '-' }}</strong></span>
            <span>科目名称：<strong>{{ selectedConfig.accountName || '-' }}</strong></span>
            <span>说明：{{ selectedConfig.description || '-' }}</span>
          </template>
          <span class="journal-count">共 {{ configs.length }} 条规则</span>
        </div>
      </div>

      <!-- 主表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="configTableRef"
          :data="configs"
          v-loading="loading"
          class="journal-table table-row-click w-full"
          border
          stripe
          highlight-current-row
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无税务科目配置数据" />
          </template>
          <el-table-column prop="configKey" label="配置键" width="220" />
          <el-table-column prop="configName" label="配置名称" width="220" />
          <el-table-column prop="accountCode" label="科目代码" width="160" />
          <el-table-column prop="accountName" label="科目名称" width="220" />
          <el-table-column prop="description" label="说明" min-width="200" show-overflow-tooltip />

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前配置规则：<strong>{{ pageTotals.count }} 项</strong></span>
        <span>已绑定总账科目：<strong>{{ pageTotals.boundCount }} 项</strong></span>
      </div>
    </el-card>

    <AppDialog
      v-model="dialogVisible"
      :close-on-click-modal="!submitLoading"
      :close-on-press-escape="!submitLoading"
      :show-close="!submitLoading"
      :title="dialogTitle"
      mode="form"
      width="600px"
      @closed="handleDialogClose"
    >
      <el-form
        ref="formRef"
        :model="formData"
        :rules="formRules"
        label-width="120px"
      >
        <el-form-item label="配置键" prop="configKey">
          <el-input v-model="formData.configKey" :disabled="isEdit" placeholder="例如：VAT_INPUT_TAX" />
        </el-form-item>
        <el-form-item label="配置名称" prop="configName">
          <el-input v-model="formData.configName" placeholder="例如：进项税额" />
        </el-form-item>
        <el-form-item label="会计科目" prop="accountId">
          <el-select
            v-model="formData.accountId"
            filterable
            placeholder="请选择会计科目"
            class="w-full"
          >
            <el-option
              v-for="account in accounts"
              :key="account.id"
              :label="`${account.code || account.accountCode} - ${account.name || account.accountName}`"
              :value="account.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="说明" prop="description">
          <el-input
            v-model="formData.description"
            type="textarea"
            :rows="3"
            placeholder="请输入说明"
          />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button
          v-permission="formData.id ? 'finance:tax:update' : 'finance:tax:create'"
          type="primary"
          @click="handleSubmit"
          :loading="submitLoading"
        >
          确定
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
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Edit, Delete, Refresh } from '@element-plus/icons-vue'
import { financeApi } from '@/api'

const configTableRef = ref(null)
const selectedConfig = ref(null)

const loading = ref(false)
const configs = ref([])
const accounts = ref([])

const dialogVisible = ref(false)
const dialogTitle = ref('新增配置')
const isEdit = ref(false)
const submitLoading = ref(false)
const deletingId = ref(null)
const formRef = ref(null)

const formData = reactive({
  id: null,
  configKey: '',
  configName: '',
  accountId: null,
  description: ''
})

const formRules = {
  configKey: [{ required: true, message: '请输入配置键', trigger: 'blur' }],
  configName: [{ required: true, message: '请输入配置名称', trigger: 'blur' }],
  accountId: [{ required: true, message: '请选择会计科目', trigger: 'change' }]
}

const configStats = computed(() => {
  const rows = configs.value || []
  return {
    totalCount: rows.length,
    inputCount: rows.filter(r => (r.configKey || '').includes('INPUT') || (r.configName || '').includes('进项')).length,
    outputCount: rows.filter(r => (r.configKey || '').includes('OUTPUT') || (r.configName || '').includes('销项')).length,
    boundCount: rows.filter(r => r.accountId || r.accountCode).length
  }
})

const pageTotals = computed(() => {
  const rows = configs.value || []
  return {
    count: rows.length,
    boundCount: rows.filter(r => r.accountId || r.accountCode).length
  }
})

function handleRowSelect(row) {
  selectedConfig.value = row || null
}

function handleRowClick(row) {
  selectedConfig.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    handleEdit(row)
  }
}

const resetFormData = () => {
  Object.assign(formData, {
    id: null,
    configKey: '',
    configName: '',
    accountId: null,
    description: ''
  })
}

const loadData = async () => {
  loading.value = true
  try {
    const response = await financeApi.tax.getAccountConfig()
    const data = response.data || response
    configs.value = Array.isArray(data) ? data : (data.items || [])
    if (selectedConfig.value) {
      selectedConfig.value = configs.value.find(c => c.id === selectedConfig.value.id) || null
    }
  } catch (error) {
    console.error('加载税务科目配置失败:', error)
    ElMessage.error(getApiErrorMessage(error, '加载失败'))
  } finally {
    loading.value = false
  }
}

const loadAccounts = async () => {
  try {
    const response = await financeApi.accounts.getList()
    const data = response.data || response
    accounts.value = data.accounts || data.items || (Array.isArray(data) ? data : [])
  } catch (error) {
    console.error('加载会计科目失败:', error)
    ElMessage.error(getApiErrorMessage(error, '加载会计科目失败'))
  }
}

const handleAdd = () => {
  if (submitLoading.value || deletingId.value !== null || batchBusy.value) return
  isEdit.value = false
  dialogTitle.value = '新增配置'
  resetFormData()
  dialogVisible.value = true
}

const handleEdit = (row) => {
  if (submitLoading.value || deletingId.value !== null || batchBusy.value) return
  isEdit.value = true
  dialogTitle.value = '编辑配置'
  Object.assign(formData, {
    id: row.id,
    configKey: row.configKey || '',
    configName: row.configName || '',
    accountId: row.accountId || null,
    description: row.description || ''
  })
  dialogVisible.value = true
}

const handleDelete = async (row) => {
  if (!row?.id || submitLoading.value || deletingId.value !== null || batchBusy.value) return
  deletingId.value = row.id
  try {
    await ElMessageBox.confirm(
      `确认删除配置 "${row.configName}" 吗？`,
      '确认删除',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )

    await financeApi.tax.deleteAccountConfig(row.id)
    ElMessage.success('删除成功')
    await loadData()
  } catch (error) {
    if (error !== 'cancel') {
      console.error('删除配置失败:', error)
      ElMessage.error(getApiErrorMessage(error, '删除失败'))
    }
  } finally {
    deletingId.value = null
  }
}

const handleSubmit = async () => {
  if (!formRef.value || submitLoading.value || deletingId.value !== null || batchBusy.value) return
  submitLoading.value = true
  try {
    if (!(await formRef.value.validate().catch(() => false))) return

    const payload = {
      configKey: formData.configKey,
      configName: formData.configName,
      accountId: formData.accountId,
      description: formData.description
    }

    if (isEdit.value) {
      await financeApi.tax.updateAccountConfig(formData.id, payload)
    } else {
      await financeApi.tax.createAccountConfig(payload)
    }

    ElMessage.success(isEdit.value ? '更新成功' : '创建成功')
    dialogVisible.value = false
    await loadData()
  } catch (error) {
    if (error !== 'cancel') {
      console.error('提交失败:', error)
      ElMessage.error(getApiErrorMessage(error, '操作失败'))
    }
  } finally {
    submitLoading.value = false
  }
}

const handleDialogClose = () => {
  if (dialogVisible.value) return
  formRef.value?.resetFields()
  resetFormData()
}

onMounted(() => {
  loadData()
  loadAccounts()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(configs, configTableRef)
const batchActions = createFinanceBatchActions('taxAccounts', financeApi)
</script>

<style scoped>
.tax-account-config-container {
  padding: 20px;
}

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

</style>
