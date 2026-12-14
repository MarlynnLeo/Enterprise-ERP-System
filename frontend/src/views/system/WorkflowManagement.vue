<template>
  <div class="module-page page-container">
    <PageHeader title="工作流模板" subtitle="配置业务单据的审批流程模板">
      <template #actions>
          <el-button v-permission="'system:workflow:use'" @click="$router?.push('/system/workflow-approvals')">我的审批</el-button>
          <el-button v-permission="'system:workflow:create'" type="primary" @click="openTemplateForm()">新建模板</el-button>
      </template>
    </PageHeader>

    <el-card class="data-card journal-card">
      <BusinessTable ref="templateTableRef" title="工作流模板" :loading="loading" class="table-row-click" :data="tableData" v-loading="loading" border stripe :batch-actions="batchActions" :batch-loading="saving || deletingId !== null" :batch-refresh="fetchData"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewTemplate(row))">
        <el-table-column prop="code" label="编码" width="210" />
        <el-table-column prop="name" label="名称" min-width="180" />
        <el-table-column prop="businessType" label="业务类型" width="140">
          <template #default="{ row }">{{ btLabel[row.businessType] || row.businessType }}</template>
        </el-table-column>
        <el-table-column prop="nodeCount" label="节点数" width="80" />
        <el-table-column prop="isActive" label="状态" width="80">
          <template #default="{ row }">
            <el-tag :type="row.isActive ? 'success' : 'info'" size="small">{{ row.isActive ? '启用' : '停用' }}</el-tag>
          </template>
        </el-table-column>
        <template #actions="{ row }">
            <div class="table-actions">

              <el-button size="small" v-permission="'system:workflow:edit'" @click="openTemplateForm(row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm title="确定删除？" @confirm="delTemplate(row.id)">
                <template #reference>
                  <el-button size="small" type="danger" v-permission="'system:workflow:delete'">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
      </BusinessTable>

      <div class="pagination-container">
        <el-pagination :page-sizes="PAGE_SIZE_OPTIONS"
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          @change="fetchData"
        />
      </div>
    </el-card>

    <AppDialog
      v-model="formVis"
      :title="form.id ? '编辑模板' : '新建模板'"
      mode="form"
      width="760px"
      :show-close="!saving"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
    >
      <el-form :model="form" :disabled="saving" label-width="100px">
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="编码" required>
              <el-input v-model="form.code" :disabled="!!form.id" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="名称" required>
              <el-input v-model="form.name" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="业务类型" required>
              <el-select v-model="form.businessType" class="w-full">
                <el-option v-for="(label, key) in btLabel" :key="key" :label="label" :value="key" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="启用">
              <el-switch v-model="form.isActive" :active-value="1" :inactive-value="0" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="2" />
        </el-form-item>

        <el-divider content-position="left">审批节点</el-divider>
        <div v-for="(node, index) in form.nodes" :key="index" class="workflow-node-row">
          <el-row :gutter="8" align="middle">
            <el-col :span="1">
              <span class="node-index">{{ index + 1 }}</span>
            </el-col>
            <el-col :span="7">
              <el-input v-model="node.nodeName" placeholder="节点名称" size="small" />
            </el-col>
            <el-col :span="5">
              <el-select v-model="node.approverType" size="small" class="w-full" disabled>
                <el-option label="系统角色" value="role" />
                <el-option label="发起人" value="self" />
                <el-option label="部门主管" value="manager" />
              </el-select>
            </el-col>
            <el-col :span="6">
              <el-select
                v-if="node.nodeType === 'approval' && node.approverType === 'role'"
                v-model="node.approverRoleCodes"
                multiple
                filterable
                collapse-tags
                collapse-tags-tooltip
                size="small"
                class="w-full"
                placeholder="选择系统角色"
              >
                <el-option
                  v-for="role in roleOptions"
                  :key="role.code"
                  :label="`${role.name}（${role.code}）`"
                  :value="role.code"
                />
              </el-select>
            </el-col>
            <el-col :span="3">
              <el-select v-model="node.multiApproveType" size="small" class="w-full">
                <el-option label="任一通过" value="any" />
                <el-option label="全部通过" value="all" />
                <el-option label="依次审批" value="sequential" />
              </el-select>
            </el-col>
            <el-col :span="2">
              <el-button link type="danger" size="small" @click="form.nodes.splice(index, 1)">删除</el-button>
            </el-col>
          </el-row>
          <div class="node-hint">换人只需调整该角色组成员，不用改审批模板</div>
          <div v-if="node.nodeType !== 'approval'" class="node-hint">{{ node.nodeType === 'start' ? '开始节点' : '结束节点' }}</div>
          <div v-else-if="node.allowSelfApproval" class="node-hint">当前配置允许发起人自审</div>
        </div>
        <el-button link type="primary" @click="addNode">+ 添加节点</el-button>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="formVis = false">取消</el-button>
        <el-button
          type="primary"
          v-permission="form.id ? 'system:workflow:edit' : 'system:workflow:create'"
          @click="saveTemplate"
          :loading="saving"
        >
          保存
        </el-button>
      </template>
        </AppDialog>

    <AppDialog
      v-model="detailVis"
      title="模板详情"
      mode="view"
      content-width="wide"
      :detail-source="templateTableRef"
      :detail-record="detail"
      :detail-loading="detailLoading || saving"
    >
      <template v-if="detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="名称">{{ detail.name || detail.title }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="detail.isActive ? 'success' : 'info'">{{ detail.isActive ? '启用' : '停用' }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="业务类型">{{ btLabel[detail.businessType] || detail.businessType }}</el-descriptions-item>
          <el-descriptions-item label="编码">{{ detail.code }}</el-descriptions-item>
        </el-descriptions>
        <h4 class="details-title">审批节点</h4>
        <el-timeline>
          <el-timeline-item v-for="node in (detail.nodes || [])" :key="node.id" type="primary">
            <strong>{{ node.nodeName || '未命名节点' }}</strong>
            <div class="node-meta">审批人: 系统角色 {{ formatApproverIds(node.approverIds) }}</div>
          </el-timeline-item>
        </el-timeline>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'

import { ElMessage } from 'element-plus/es/components/message/index'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { Edit, Delete } from '@element-plus/icons-vue'
import { workflowApi } from '@/api/workflow'
import { systemApi } from '@/api/system'
import { useAuthStore } from '@/stores/auth'


const loading = ref(false)
const saving = ref(false)
const authStore = useAuthStore()
const editing = ref(false)
const deletingId = ref(null)
let listVersion = 0
let editVersion = 0
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize())
const total = ref(0)
const tableData = ref([])
const templateTableRef = ref(null)
const detailLoading = ref(false)
let detailRequestSequence = 0
const formVis = ref(false)
const form = ref({ nodes: [] })
const detailVis = ref(false)
const detail = ref(null)

const btLabel = {
  purchase_order: '采购订单',
  hr_leave: '请假',
  hr_overtime: '加班',
  contract: '合同',
  ecn: '工程变更'
}

const roleOptions = ref([])

const normalizeApproverCodes = (value) => {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean)
  if (!value) return []
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value
    return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : []
  } catch {
    return String(value)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  }
}

const formatApproverIds = (value) => {
  const codes = normalizeApproverCodes(value)
  if (!codes.length) return '-'
  return codes
    .map((code) => {
      const role = roleOptions.value.find((item) => item.code === code || String(item.id) === String(code))
      return role ? `${role.name}（${role.code}）` : code
    })
    .join('、')
}

const toEditableNode = (node = {}) => ({
  ...node,
  nodeName: node.nodeName || '',
  nodeType: node.nodeType || 'approval',
  approverType: node.approverType || 'role',
  multiApproveType: node.multiApproveType || 'any',
  allowSelfApproval: node.allowSelfApproval === true || Number(node.allowSelfApproval) === 1,
  approverRoleCodes: normalizeApproverCodes(node.approverIds)
})

const toPayloadNode = (node, index) => ({
  ...node,
  nodeName: String(node.nodeName || '').trim(),
  nodeType: node.nodeType || 'approval',
  sequence: index,
  approverType: node.approverType || 'role',
  multiApproveType: node.multiApproveType || 'any',
  allowSelfApproval: Boolean(node.allowSelfApproval),
  approverIds: node.approverType === 'role' && Array.isArray(node.approverRoleCodes) ? [...node.approverRoleCodes] : null,
})

const validateForm = (payload) => {
  if (!String(payload.code || '').trim()) return '请填写模板编码'
  if (!String(payload.name || '').trim()) return '请填写模板名称'
  if (!payload.businessType) return '请选择业务类型'
  if (!Array.isArray(payload.nodes) || payload.nodes.length === 0) return '请至少添加一个审批节点'
  if (!payload.nodes.some(node => node.nodeType === 'approval')) return '请至少添加一个审批节点'

  const invalidNodeIndex = payload.nodes.findIndex((node) => !node.nodeName)
  if (invalidNodeIndex >= 0) return `第 ${invalidNodeIndex + 1} 个审批节点缺少名称`

  const missingApproverIndex = payload.nodes.findIndex((node) =>
    node.nodeType === 'approval' && node.approverType === 'role' && (!Array.isArray(node.approverIds) || node.approverIds.length === 0)
  )
  if (missingApproverIndex >= 0) return `第 ${missingApproverIndex + 1} 个审批节点需要选择系统角色`

  return ''
}

const fetchData = async () => {
  const version = ++listVersion
  loading.value = true
  try {
    const res = await workflowApi.getTemplates({ page: page.value, pageSize: pageSize.value })
    if (version !== listVersion) return
    const data = res.data || res
    tableData.value = data.list || []
    total.value = data.total || 0
  } catch {
    if (version !== listVersion) return
    tableData.value = []
    total.value = 0
    ElMessage.error('加载工作流模板失败')
  } finally {
    if (version === listVersion) loading.value = false
  }
}



const addNode = () => {
  if (saving.value) return
  form.value.nodes.push({
    nodeName: '',
    nodeType: 'approval',
    approverType: 'role',
    multiApproveType: 'any',
    allowSelfApproval: false,
    sequence: form.value.nodes.length,
    approverRoleCodes: []
  })
}

const loadRoles = async () => {
  try {
    const res = await systemApi.getRolesList()
    const payload = res.data || res || []
    const list = Array.isArray(payload) ? payload : payload.list || payload.records || []
    roleOptions.value = list.filter((role) => role?.code)
  } catch {
    roleOptions.value = []
  }
}

const openTemplateForm = async (row) => {
  if (saving.value || deletingId.value !== null) return
  if (!authStore.hasPermission(row?.id ? 'system:workflow:edit' : 'system:workflow:create')) return
  const version = ++editVersion
  editing.value = true
  if (row) {
    try {
      const res = await workflowApi.getTemplateById(row.id)
      if (version !== editVersion) return
      const data = res.data || res
      if (String(data.id) !== String(row.id) || !Array.isArray(data.nodes)) throw new Error('模板详情不完整，请重试')
      form.value = { ...data, nodes: (data.nodes || []).map(toEditableNode) }
    } catch (error) {
      if (version === editVersion) ElMessage.error(getApiErrorMessage(error, '加载编辑模板失败，请重试'))
      return
    } finally {
      if (version === editVersion) editing.value = false
    }
  } else {
    form.value = { code: '', name: '', businessType: '', isActive: 1, description: '', nodes: [] }
    addNode()
    editing.value = false
  }
  formVis.value = true
}

const saveTemplate = async () => {
  if (saving.value || editing.value || !authStore.hasPermission(form.value.id ? 'system:workflow:edit' : 'system:workflow:create')) return
  const payload = {
    ...form.value,
    code: String(form.value.code || '').trim(),
    name: String(form.value.name || '').trim(),
    nodes: (form.value.nodes || []).map(toPayloadNode)
  }
  const error = validateForm(payload)
  if (error) {
    ElMessage.warning(error)
    return
  }

  saving.value = true
  try {
    if (payload.id) await workflowApi.updateTemplate(payload.id, payload)
    else await workflowApi.createTemplate(payload)
    ElMessage.success('保存成功')
    formVis.value = false
    await fetchData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存失败'))
  } finally {
    saving.value = false
  }
}

const viewTemplate = async (row) => {
  if (!row?.id) return
  const request = ++detailRequestSequence
  detailVis.value = true
  detailLoading.value = true
  try {
    const res = await workflowApi.getTemplateById(row.id)
    if (request !== detailRequestSequence || !detailVis.value) return
    detail.value = res.data || res
    detailReady = true
  } catch {
    if (request !== detailRequestSequence || !detailVis.value) return
    ElMessage.error('获取详情失败')
    if (!detailReady) detailVis.value = false
  } finally {
    if (request === detailRequestSequence) detailLoading.value = false
  }
}

let detailReady = false
watch(detailVis, visible => { if (!visible) { detailRequestSequence++; detailLoading.value = false; detailReady = false } }, { flush: 'sync' })
onBeforeUnmount(() => { detailRequestSequence++; listVersion++; editVersion++ })

const delTemplate = async (id) => {
  if (saving.value || deletingId.value !== null || !authStore.hasPermission('system:workflow:delete')) return
  deletingId.value = id
  try {
    await workflowApi.deleteTemplate(id)
    ElMessage.success('已删除')
    if (String(detail.value?.id) === String(id)) detailVis.value = false
    tableData.value = tableData.value.filter(row => String(row.id) !== String(id))
    await fetchData()
  } catch {
    ElMessage.error('删除失败')
  } finally {
    deletingId.value = null
  }
}

onMounted(async () => {
  await loadRoles()
  await fetchData()
})
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'system:workflow:delete', execute: row => workflowApi.deleteTemplate(row.id) }
]
</script>

<style scoped>
.workflow-node-row {
  margin-bottom: 8px;
}

.node-index {
  display: inline-block;
  line-height: 32px;
}

.node-hint,
.node-meta {
  color: var(--color-text-secondary);
  font-size: 12px;
}
</style>
