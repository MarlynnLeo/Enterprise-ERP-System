<template>
  <div class="module-page base-data-list-page page-container">
    <!-- 页面头部卡片 -->
    <PageHeader title="工程变更管理 (ECN/ECO)" subtitle="管理产品、BOM、工艺的工程变更通知与变更订单">
      <template #actions>
        <el-button type="primary" v-permission="'basedata:ecn:create'" @click="openForm()">新建ECN</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      @search="searchList"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="变更标题">
          <el-input v-model="keyword" placeholder="变更标题" clearable @keyup.enter="searchList" @clear="searchList" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="状态">
          <el-select v-model="filterStatus" placeholder="全部" clearable @change="searchList">
            <el-option
              v-for="opt in ECN_STATUS_OPTIONS"
              :key="opt.value"
              :label="opt.label"
              :value="opt.value"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="tableRef" title="工程变更管理 (ECN/ECO)" :loading="loading" class="table-row-click" :data="tableData" v-loading="loading" border stripe :batch-actions="batchActions" :batch-loading="saving || actionLoading" :batch-refresh="fetchList"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewDetail(row))">
      <el-table-column prop="code" label="ECN编号" width="140" />
      <el-table-column prop="title" label="变更标题" min-width="200" show-overflow-tooltip />
      <el-table-column prop="type" label="类型" width="80">
        <template #default="{ row }"><el-tag size="small">{{ row.type === 'ecn' ? 'ECN' : 'ECO' }}</el-tag></template>
      </el-table-column>
      <el-table-column prop="priority" label="优先级" width="80">
        <template #default="{ row }">
          <el-tag :type="{ urgent:'danger', high:'warning', medium:'info', low:'info' }[row.priority] || 'info'" size="small">{{ { urgent:'紧急', high:'高', medium:'中', low:'低' }[row.priority] || row.priority }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="status" label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="getEcnStatusColor(row.status)" size="small">
            {{ getEcnStatusText(row.status) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="requestedByName" label="申请人" width="100" />
      <el-table-column prop="effectiveDate" label="生效日期" width="110" />
      <template #actions="{ row }">
          
          <!-- 草稿 → 提交审批 -->
          <el-button v-if="row.status === 'draft'" size="small" type="warning" v-permission="'basedata:ecn:update'" @click="submitForApproval(row)">
            <el-icon><Promotion /></el-icon> 提交审批
          </el-button>
          <el-button v-if="row.status === 'pending_approval'" size="small" type="warning" v-permission="'basedata:ecn:approve'" @click="openApprovalDialog(row)">
            审批
          </el-button>
          <!-- 已批准 → 开始实施 -->
          <el-button v-if="row.status === 'approved'" size="small" type="success" v-permission="'basedata:ecn:update'" @click="handleStatusChange(row, 'implementing')">
            <el-icon><VideoPlay /></el-icon> 开始实施
          </el-button>
          <!-- 实施中 → 标记完成 -->
          <el-button v-if="row.status === 'implementing'" size="small" type="success" v-permission="'basedata:ecn:update'" @click="handleStatusChange(row, 'completed')">
            <el-icon><CircleCheck /></el-icon> 标记完成
          </el-button>
          <!-- 已拒绝 → 退回草稿 -->
          <el-button v-if="row.status === 'rejected'" size="small" v-permission="'basedata:ecn:update'" @click="handleStatusChange(row, 'draft')">
            <el-icon><RefreshLeft /></el-icon> 退回草稿
          </el-button>
          <!-- 删除（草稿和已拒绝可删除） -->
          <el-popconfirm v-if="['draft', 'rejected', 'cancelled'].includes(row.status)" title="确定删除？" @confirm="handleDelete(row.id)" confirm-button-type="danger">
            <template #reference>
              <el-button size="small" type="danger" v-permission="'basedata:ecn:delete'">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </template>
          </el-popconfirm>
        </template>
      </BusinessTable>

      <div class="pagination-container">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next"
          @size-change="handleSizeChange"
          @current-change="fetchList"
        />
      </div>
    </el-card>

    <!-- 新建/编辑/查看 ECN 弹窗 -->
    <AppDialog
      v-model="formVis"
      :title="dialogTitle"
      :mode="isEditable ? 'form' : 'view'"
      :detail-source="tableRef"
      :detail-record="formData"
      :loading="detailLoading"
      :detail-loading="saving || actionLoading || approvalDialog.visible"
      width="800px"
      content-width="wide"
    >
      <el-form :model="formData" label-width="100px" :disabled="detailLoading || saving || actionLoading">
        <el-row :gutter="16">
          <el-col :span="8"><el-form-item label="标题" required><el-input v-model="formData.title" :disabled="!isEditable" /></el-form-item></el-col>
          <el-col :span="8"><el-form-item label="类型">
            <el-select v-model="formData.type" class="w-full" :disabled="!isEditable"><el-option label="ECN" value="ecn" /><el-option label="ECO" value="eco" /></el-select>
          </el-form-item></el-col>
          <el-col :span="8"><el-form-item label="优先级">
            <el-select v-model="formData.priority" class="w-full" :disabled="!isEditable">
              <el-option label="低" value="low" /><el-option label="中" value="medium" /><el-option label="高" value="high" /><el-option label="紧急" value="urgent" />
            </el-select>
          </el-form-item></el-col>
        </el-row>
        <el-form-item label="变更原因" required><el-input v-model="formData.reason" type="textarea" :rows="2" :disabled="!isEditable" /></el-form-item>
        <el-form-item label="变更描述"><el-input v-model="formData.description" type="textarea" :rows="2" :disabled="!isEditable" /></el-form-item>
        <el-form-item label="影响分析"><el-input v-model="formData.impactAnalysis" type="textarea" :rows="2" :disabled="!isEditable" /></el-form-item>
        <el-form-item label="生效日期"><el-date-picker v-model="formData.effectiveDate" type="date" value-format="YYYY-MM-DD" :disabled="!isEditable" /></el-form-item>

        <!-- 变更明细区域 -->
        <el-divider content-position="center">变更明细</el-divider>
        <div v-if="isEditable" class="mb-md">
          <el-button type="primary" size="small" v-permission="formData.id ? 'basedata:ecn:update' : 'basedata:ecn:create'" @click="addItem">+ 添加变更项</el-button>
        </div>
        <el-table v-if="formData.items && formData.items.length" :data="formData.items" border size="small">
          <el-table-column label="变更类型" width="150">
            <template #default="{ row }">
              <el-select v-if="isEditable" v-model="row.changeType" size="small" class="w-full">
                <el-option label="BOM新增物料" value="bom_add" />
                <el-option label="BOM移除物料" value="bom_remove" />
                <el-option label="BOM修改" value="bom_modify" />
                <el-option label="物料属性修改" value="material_modify" />
              </el-select>
              <span v-else>{{ changeTypeMap[row.changeType] || row.changeType }}</span>
            </template>
          </el-table-column>
          <el-table-column label="BOM" min-width="220">
            <template #default="{ row }">
              <el-select
                v-if="isEditable && ['bom_add','bom_remove','bom_modify'].includes(row.changeType)"
                v-model="row.bomId"
                filterable
                remote
                reserve-keyword
                :remote-method="searchBom"
                :loading="bomSearching"
                placeholder="搜索产品/BOM版本"
                size="small"
                class="w-full"
                @change="(val) => onBomSelect(row, val)"
                @focus="() => searchBom('')"
              >
                <el-option
                  v-if="row.bomId && !bomOptions.find(o => o.id === row.bomId)"
                  :key="row.bomId"
                  :label="row.bomLabel || '未命名BOM'"
                  :value="row.bomId"
                />
                <el-option
                  v-for="b in bomOptions"
                  :key="b.id"
                  :label="b.label"
                  :value="b.id"
                />
              </el-select>
              <span v-else>{{ row.bomLabel || (row.bomId ? '未命名BOM' : '-') }}</span>
            </template>
          </el-table-column>
          <!-- 物料搜索选择器 -->
          <el-table-column label="物料" min-width="220">
            <template #default="{ row }">
              <el-select
                v-if="isEditable"
                v-model="row.materialId"
                filterable
                remote
                reserve-keyword
                :remote-method="(q) => searchMaterial(q)"
                :loading="materialSearching"
                placeholder="搜索编码/名称"
                size="small"
                class="w-full"
                @change="(val) => onMaterialSelect(row, val)"
              >
                <!-- 如果已选但不在搜索结果中，保留已选项 -->
                <el-option
                  v-if="row.materialId && !materialOptions.find(o => o.id === row.materialId)"
                  :key="row.materialId"
                  :label="`${row.materialCode} ${row.materialName}`"
                  :value="row.materialId"
                />
                <el-option
                  v-for="m in materialOptions"
                  :key="m.id"
                  :label="`${m.code} ${m.name}`"
                  :value="m.id"
                />
              </el-select>
              <span v-else>{{ row.materialCode }} {{ row.materialName }}</span>
            </template>
          </el-table-column>
          <!-- 字段名 -->
          <el-table-column label="字段" width="120">
            <template #default="{ row }">
              <el-select v-if="isEditable && ['bom_modify','material_modify'].includes(row.changeType)" v-model="row.fieldName" size="small" class="w-full" placeholder="选择字段">
                <template v-if="row.changeType === 'bom_modify'">
                  <el-option label="数量" value="quantity" />
                  <el-option label="备注" value="remark" />
                </template>
                <template v-else>
                  <el-option label="名称" value="name" />
                  <el-option label="规格" value="specs" />
                  <el-option label="安全库存" value="safety_stock" />
                  <el-option label="单价" value="price" />
                </template>
              </el-select>
              <span v-else>{{ row.fieldName || '-' }}</span>
            </template>
          </el-table-column>
          <el-table-column label="变更前" width="100">
            <template #default="{ row }">
              <el-input v-if="isEditable" v-model="row.oldValue" size="small" />
              <span v-else>{{ row.oldValue }}</span>
            </template>
          </el-table-column>
          <el-table-column label="变更后" width="100">
            <template #default="{ row }">
              <el-input v-if="isEditable" v-model="row.newValue" size="small" />
              <span v-else>{{ row.newValue }}</span>
            </template>
          </el-table-column>
          <el-table-column v-if="isEditable" label="操作" min-width="80" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="{ $index }">
              <el-button size="small" type="danger" v-permission="formData.id ? 'basedata:ecn:update' : 'basedata:ecn:create'" @click="removeItem($index)">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
        <EmptyState v-else-if="!isEditable" description="暂无变更明细" :image-size="60" />
      </el-form>
      <template #footer>
        <el-button @click="formVis = false">关闭</el-button>
        <!-- 新建保存 -->
        <el-button v-if="!formData.id" type="primary" v-permission="'basedata:ecn:create'" @click="handleSave" :loading="saving">保存</el-button>
        <!-- 草稿状态下编辑保存 -->
        <el-button v-if="formData.id && formData.status === 'draft'" type="primary" v-permission="'basedata:ecn:update'" @click="handleUpdate" :loading="saving">保存修改</el-button>
      </template>
    </AppDialog>
    <BusinessApprovalDialog
      v-model="approvalDialog.visible"
      title="审批变更单"
      :loading="approvalDialog.loading"
      v-model:comment="approvalDialog.comment"
      :summary-items="ecnApprovalSummary"
      @approve="handleApproval('approve')"
      @reject="handleApproval('reject')"
    />
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, computed, onMounted, onBeforeUnmount, onDeactivated, toRefs, watch } from 'vue'
import { usePaginatedFetching } from '@/composables/useDataFetching'
import BusinessApprovalDialog from '@/components/workflow/BusinessApprovalDialog.vue'
import { useBusinessApproval } from '@/composables/useBusinessApproval'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ecnApi, baseDataApi, bomApi } from '@/api'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { searchBomOptions as fetchBomOptions } from '@/utils/optionLoaders'
import { Promotion, VideoPlay, CircleCheck, RefreshLeft, Delete } from '@element-plus/icons-vue'
import { getEcnStatusText, getEcnStatusColor, ECN_STATUS_OPTIONS } from '@/constants/systemConstants'

// 变更类型映射
const changeTypeMap = { bom_add:'BOM新增物料', bom_remove:'BOM移除物料', bom_modify:'BOM修改', material_modify:'物料属性修改', process_modify:'工艺修改', drawing_modify:'图纸修改' }

const { approvalDialog, openApprovalDialog, handleApproval } = useBusinessApproval({
  businessType: 'ecn',
  onSuccess: () => {
    closeCurrentDetail(approvalDialog.row?.id)
    return fetchList()
  }
})
const ecnApprovalSummary = computed(() => {
  const row = approvalDialog.row || {}
  return [
    { label: '变更单号', value: row.code || '-' },
    { label: '标题', value: row.title || '-' },
    { label: '申请人', value: row.requestedByName || '-' }
  ]
})
const saving = ref(false)
const actionLoading = ref(false)
const detailLoading = ref(false)
const tableRef = ref(null)
let detailRequest = 0
let detailReady = false
const keyword = ref('')
const filterStatus = ref('')
const { loading, data: tableData, pagination, fetchData: fetchPage, handleSizeChange } = usePaginatedFetching(
  query => ecnApi.getList({ ...query, keyword: keyword.value, status: filterStatus.value }),
  { pageSize: getThemeDefaultPageSize(20), errorMessage: '加载失败' }
)
const { current: page, pageSize, total } = toRefs(pagination)
const formVis = ref(false)
const formData = ref({})
watch(formVis, visible => {
  if (visible) return
  detailReady = false
  detailRequest++
  detailLoading.value = false
}, { flush: 'sync' })
const closeCurrentDetail = id => {
  if (formVis.value && String(formData.value.id) === String(id)) formVis.value = false
}

// 物料搜索相关
const materialSearching = ref(false)
const materialOptions = ref([])
const bomSearching = ref(false)
const bomOptions = ref([])
let searchTimer = null
let bomSearchTimer = null

const normalizeList = (response) => {
  const data = response?.data || response || {}
  return data.list || data.data || data || []
}

const searchBom = (query = '') => {
  if (bomSearchTimer) clearTimeout(bomSearchTimer)
  bomSearchTimer = setTimeout(async () => {
    bomSearching.value = true
    try {
      bomOptions.value = await fetchBomOptions(query)
    } catch {
      bomOptions.value = []
    } finally {
      bomSearching.value = false
    }
  }, 250)
}

const onBomSelect = async (row, bomId) => {
  const bom = bomOptions.value.find(o => o.id === bomId)
  if (bom) {
    row.bomLabel = bom.label
  }
  row.materialId = null
  row.materialCode = ''
  row.materialName = ''
  if (!bomId) return
  try {
    const res = await bomApi.getBomDetails(bomId)
    const details = normalizeList(res)
    materialOptions.value = details.map(d => ({
      id: d.materialId,
      code: d.materialCode,
      name: d.materialName
    })).filter(m => m.id)
  } catch {
    materialOptions.value = []
  }
}

// 物料远程搜索
const searchMaterial = (query) => {
  if (searchTimer) clearTimeout(searchTimer)
  if (!query || query.length < 1) { materialOptions.value = []; return }
  searchTimer = setTimeout(async () => {
    materialSearching.value = true
    try {
      const res = await baseDataApi.getMaterials({ keyword: query, page: 1, pageSize: 20 })
      materialOptions.value = normalizeList(res).map(m => ({
        id: m.id,
        code: m.code,
        name: m.name
      }))
    } catch { materialOptions.value = [] }
    finally { materialSearching.value = false }
  }, 300)
}

// 选中物料后自动填充编码和名称
const onMaterialSelect = (row, materialId) => {
  const m = materialOptions.value.find(o => o.id === materialId)
  if (m) {
    row.materialCode = m.code
    row.materialName = m.name
  }
}

// 弹窗标题
const dialogTitle = computed(() => {
  if (!formData.value.id) return '新建ECN'
  if (formData.value.status === 'draft') return 'ECN编辑 - ' + (formData.value.code || '')
  return 'ECN详情 - ' + (formData.value.code || '')
})

// 是否可编辑：新建或草稿状态
const isEditable = computed(() => !formData.value.id || formData.value.status === 'draft')

const fetchList = () => fetchPage()
const searchList = () => { page.value = 1; return fetchList() }

const resetSearch = () => {
  keyword.value = ''
  filterStatus.value = ''
  page.value = 1
  fetchList()
}

// 新建表单
const openForm = () => {
  detailRequest++
  detailLoading.value = false
  formData.value = { type: 'ecn', priority: 'medium', title: '', reason: '', items: [] }
  searchBom()
  formVis.value = true
  detailReady = true
}

// 查看详情
const viewDetail = async (row) => {
  if (saving.value || actionLoading.value || approvalDialog.visible) return
  const request = ++detailRequest
  formVis.value = true
  detailLoading.value = true
  try {
    const res = await ecnApi.getById(row.id)
    if (request !== detailRequest || !formVis.value) return
    const d = res.data || res
    formData.value = { ...d, items: d.items || [] }
    detailReady = true
  } catch {
    if (request === detailRequest) {
      if (!detailReady) formVis.value = false
      ElMessage.error('获取详情失败')
    }
  } finally { if (request === detailRequest) detailLoading.value = false }
}

// 保存新建
const handleSave = async () => {
  if (saving.value || detailLoading.value || actionLoading.value) return
  if (!formData.value.title) { ElMessage.warning('请输入标题'); return }
  if (!formData.value.reason) { ElMessage.warning('请输入变更原因'); return }
  saving.value = true
  try {
    await ecnApi.create(formData.value)
    ElMessage.success('ECN创建成功')
    formVis.value = false
    fetchList()
  } catch { ElMessage.error('创建失败') }
  finally { saving.value = false }
}

// 保存修改（草稿编辑）
const handleUpdate = async () => {
  if (saving.value || detailLoading.value || actionLoading.value) return
  if (!formData.value.title) { ElMessage.warning('请输入标题'); return }
  if (!formData.value.reason) { ElMessage.warning('请输入变更原因'); return }
  saving.value = true
  try {
    await ecnApi.update(formData.value.id, formData.value)
    ElMessage.success('保存成功')
    formVis.value = false
    fetchList()
  } catch { ElMessage.error('保存失败') }
  finally { saving.value = false }
}

// 提交审批
const submitForApproval = async (row) => {
  if (actionLoading.value || saving.value) return
  actionLoading.value = true
  try {
    await ElMessageBox.confirm('确定提交该ECN进行审批？', '提示', { type: 'warning' })
    // pending_approval starts the backend workflow; approval results are applied by its callback.
    await ecnApi.updateStatus(row.id, 'pending_approval')
    ElMessage.success('已提交审批')
    closeCurrentDetail(row.id)
    await fetchList()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, '提交审批失败'))
    }
  } finally { actionLoading.value = false }
}

// 状态变更
const handleStatusChange = async (row, status) => {
  if (actionLoading.value || saving.value) return
  actionLoading.value = true
  const statusTexts = { implementing: '开始实施', completed: '标记完成', draft: '退回草稿' }
  try {
    await ElMessageBox.confirm(`确定将该ECN${statusTexts[status] || '变更状态'}？`, '提示', { type: 'warning' })
    await ecnApi.updateStatus(row.id, status)
    ElMessage.success('操作成功')
    closeCurrentDetail(row.id)
    await fetchList()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, '状态更新失败'))
    }
  } finally { actionLoading.value = false }
}

// 删除
const handleDelete = async (id) => {
  if (actionLoading.value || saving.value) return
  actionLoading.value = true
  try {
    await ecnApi.delete(id)
    ElMessage.success('删除成功')
    closeCurrentDetail(id)
    await fetchList()
  } catch { ElMessage.error('删除失败') }
  finally { actionLoading.value = false }
}

// 变更明细 — 添加行
const addItem = () => {
  if (!formData.value.items) formData.value.items = []
  formData.value.items.push({
    changeType: 'bom_modify',
    bomId: null,
    bomLabel: '',
    materialId: null,
    materialCode: '',
    materialName: '',
    fieldName: '',
    oldValue: '',
    newValue: '',
    remark: ''
  })
}

// 变更明细 — 删除行
const removeItem = (index) => {
  formData.value.items.splice(index, 1)
}

onBeforeUnmount(() => {
  detailRequest++
  if (searchTimer) clearTimeout(searchTimer)
  if (bomSearchTimer) clearTimeout(bomSearchTimer)
})
onDeactivated(() => { formVis.value = false; detailRequest++ })

onMounted(fetchList)
const batchActions = [
  { key: 'submit', label: '提交审批', type: 'warning', permission: 'basedata:ecn:update', canRun: row => row.status === 'draft', execute: row => ecnApi.updateStatus(row.id, 'pending_approval') },
  { key: 'start', label: '开始实施', type: 'success', permission: 'basedata:ecn:update', canRun: row => row.status === 'approved', execute: row => ecnApi.updateStatus(row.id, 'implementing') },
  { key: 'complete', label: '标记完成', type: 'success', permission: 'basedata:ecn:update', canRun: row => row.status === 'implementing', execute: row => ecnApi.updateStatus(row.id, 'completed') },
  { key: 'draft', label: '退回草稿', permission: 'basedata:ecn:update', canRun: row => row.status === 'rejected', execute: row => ecnApi.updateStatus(row.id, 'draft') },
  { key: 'delete', label: '删除', type: 'danger', permission: 'basedata:ecn:delete', canRun: row => ['draft', 'rejected', 'cancelled'].includes(row.status), execute: row => ecnApi.delete(row.id) }
]
</script>

<style scoped>
.pagination-container {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}
</style>
