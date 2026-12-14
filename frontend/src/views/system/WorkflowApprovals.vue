<template>
  <div class="module-page page-container">
    <PageHeader title="我的审批" subtitle="集中处理待我审批的工作流单据与查看我发起的审批进度">
      <template #actions>
        <el-button
          v-permission="'system:workflow'"
          @click="$router.push('/system/workflow')"
        >
          工作流模板配置
        </el-button>
      </template>
    </PageHeader>

    <el-card class="data-card journal-card">
      <el-tabs v-model="activeTab" @tab-change="handleTabChange">
        <el-tab-pane label="待我审批" name="pending" />
        <el-tab-pane label="我发起的" name="initiated" />
      </el-tabs>

      <BusinessTable
        ref="approvalTableRef"
        :title="activeTab === 'pending' ? '待我审批' : '我发起的审批'"
        :loading="loading"
        class="table-row-click"
        :data="tableData"
        v-loading="loading"
        border
        stripe
        :batch-refresh="fetchData"
        @row-open="(row, column, event) => handleTableRowView(row, column, event, () => openDetail(row))"
      >
        <el-table-column prop="title" label="审批标题" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">{{ row.title || '未命名审批' }}</template>
        </el-table-column>
        <el-table-column prop="businessType" label="业务类型" width="130">
          <template #default="{ row }">{{ btLabel[row.businessType] || row.businessType || '-' }}</template>
        </el-table-column>
        <el-table-column prop="businessCode" label="单据编号" width="170">
          <template #default="{ row }">{{ row.businessCode || '-' }}</template>
        </el-table-column>
        <el-table-column v-if="activeTab === 'pending'" prop="initiatorName" label="发起人" width="120">
          <template #default="{ row }">{{ row.initiatorName || '-' }}</template>
        </el-table-column>
        <el-table-column v-if="activeTab === 'pending'" prop="nodeName" label="当前节点" width="140">
          <template #default="{ row }">{{ row.nodeName || '-' }}</template>
        </el-table-column>
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <el-tag :type="statusTagType(row.instanceStatus || row.status)" size="small">
              {{ sLabel[row.instanceStatus || row.status] || row.instanceStatus || row.status || '-' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="发起时间" width="170">
          <template #default="{ row }">{{ formatTime(row.createdAt || row.created_at) }}</template>
        </el-table-column>

        <template #actions="{ row }">
          <div class="table-actions">
            <template v-if="activeTab === 'pending'">
              <el-button
                size="small"
                type="primary"
                v-permission="'system:workflow:use'"
                :disabled="actionBusy"
                @click="openActionDialog(row, 'approve')"
              >
                通过
              </el-button>
              <el-button
                size="small"
                type="danger"
                v-permission="'system:workflow:use'"
                :disabled="actionBusy"
                @click="openActionDialog(row, 'reject')"
              >
                拒绝
              </el-button>
            </template>
            <template v-else-if="canWithdraw(row)">
              <el-popconfirm title="撤回后需重新发起审批，确认撤回？" @confirm="handleWithdraw(row)">
                <template #reference>
                  <el-button
                    size="small"
                    type="danger"
                    v-permission="'system:workflow:use'"
                    :disabled="actionBusy"
                  >
                    撤回
                  </el-button>
                </template>
              </el-popconfirm>
            </template>
          </div>
        </template>
      </BusinessTable>

      <div class="pagination-container">
        <el-pagination
          :page-sizes="PAGE_SIZE_OPTIONS"
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          @change="fetchData"
        />
      </div>
    </el-card>

    <AppDialog
      v-model="detailVis"
      title="审批流程详情"
      mode="view"
      content-width="wide"
      :detail-source="approvalTableRef"
      :detail-record="detail"
      :detail-loading="detailLoading"
    >
      <template v-if="detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="审批标题">{{ detail.title || '-' }}</el-descriptions-item>
          <el-descriptions-item label="当前状态">
            <el-tag :type="statusTagType(detail.status)" size="small">
              {{ sLabel[detail.status] || detail.status || '-' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="业务类型">
            {{ btLabel[detail.businessType] || detail.businessType || '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="单据编号">{{ detail.businessCode || '-' }}</el-descriptions-item>
          <el-descriptions-item label="发起人">{{ detail.initiatorName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="发起时间">{{ formatTime(detail.createdAt || detail.created_at) }}</el-descriptions-item>
        </el-descriptions>

        <h4 class="details-title">审批节点轨迹</h4>
        <el-timeline>
          <el-timeline-item
            v-for="node in detail.nodes || []"
            :key="node.id"
            :type="node.status === 'approved' ? 'success' : node.status === 'rejected' ? 'danger' : 'primary'"
          >
            <strong>{{ node.nodeName || '审批节点' }}</strong>
            <div class="node-meta">
              状态：{{ nLabel[node.status] || node.status || '-' }}
              <span v-if="node.approverName"> · 审批人：{{ node.approverName }}</span>
            </div>
            <div v-for="item in node.approvers || []" :key="item.id" class="node-meta">
              {{ item.approverName || item.approverId }} · {{ nLabel[item.status] || item.status }}
              <span v-if="item.comment"> · 意见：{{ item.comment }}</span>
            </div>
            <div v-if="node.comment" class="node-meta">意见：{{ node.comment }}</div>
          </el-timeline-item>
        </el-timeline>
      </template>
    </AppDialog>

    <AppDialog
      v-model="actionVis"
      :title="actionType === 'approve' ? '审批通过' : '审批拒绝'"
      mode="form"
      width="520px"
      :show-close="!saving"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
    >
      <el-form label-width="88px" :disabled="saving">
        <el-form-item label="关联单据">
          <span>{{ actionRow?.businessCode || actionRow?.title || '-' }}</span>
        </el-form-item>
        <el-form-item label="审批意见">
          <el-input
            v-model="comment"
            type="textarea"
            :rows="3"
            placeholder="请输入审批意见（可选）"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="actionVis = false">取消</el-button>
        <el-button
          :type="actionType === 'approve' ? 'primary' : 'danger'"
          :loading="saving"
          @click="submitAction"
        >
          {{ actionType === 'approve' ? '确认通过' : '确认拒绝' }}
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus/es/components/message/index'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { workflowApi } from '@/api/workflow'
import { useAuthStore } from '@/stores/auth'

const authStore = useAuthStore()
const activeTab = ref('pending')
const loading = ref(false)
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize())
const total = ref(0)
const tableData = ref([])
const approvalTableRef = ref(null)

const detailVis = ref(false)
const detailLoading = ref(false)
const detail = ref(null)

const actionVis = ref(false)
const actionType = ref('approve')
const actionRow = ref(null)
const comment = ref('')
const saving = ref(false)
const withdrawing = ref(false)
const actionBusy = computed(() => saving.value || withdrawing.value)

let listSeq = 0
let detailSeq = 0

const btLabel = {
  purchase_order: '采购订单',
  purchase_requisition: '采购请购',
  expense: '费用报销',
  scrap: '报废审批',
  leave: '请假',
  hr_leave: '请假',
  hr_overtime: '加班',
  overtime: '加班',
  sales_order: '销售订单',
  sales_return: '销售退货',
  contract: '合同',
  ecn: '工程变更',
  production_plan: '生产计划'
}

const sLabel = {
  running: '进行中',
  in_progress: '审批中',
  approved: '已通过',
  rejected: '已拒绝',
  withdrawn: '已撤回',
  cancelled: '已取消',
  completed: '已完成',
  pending: '待处理'
}

const nLabel = {
  waiting: '等待前序',
  pending: '待处理',
  in_progress: '审批中',
  approved: '已通过',
  rejected: '已拒绝',
  skipped: '已跳过',
  timeout: '已超时'
}

const statusTagType = (status) => {
  if (status === 'approved' || status === 'completed') return 'success'
  if (status === 'rejected') return 'danger'
  if (status === 'withdrawn' || status === 'cancelled') return 'info'
  return 'warning'
}

const formatTime = (val) => (val ? dayjs(val).format('YYYY-MM-DD HH:mm') : '-')

const instanceIdOf = (row) => {
  if (!row) return null
  if (activeTab.value === 'pending') return row.instanceId || null
  return row.id || row.instanceId || null
}

const nodeIdOf = (row) => {
  if (!row) return null
  return row.nodeId || row.id || row.currentNodeId || null
}

const canWithdraw = (row) => {
  const st = row?.status || row?.instanceStatus
  return st === 'running' || st === 'pending' || st === 'in_progress'
}

const extractList = (res) => {
  const payload = res?.data ?? res
  const inner = payload?.data ?? payload
  if (Array.isArray(inner)) return { list: inner, total: inner.length }
  return {
    list: inner?.list || inner?.items || inner?.rows || [],
    total: Number(inner?.total ?? 0)
  }
}

const fetchData = async () => {
  const seq = ++listSeq
  const tab = activeTab.value
  loading.value = true
  try {
    const params = { page: page.value, pageSize: pageSize.value }
    const res =
      tab === 'pending'
        ? await workflowApi.getMyPending(params)
        : await workflowApi.getMyInitiated(params)
    if (seq !== listSeq || tab !== activeTab.value) return
    const parsed = extractList(res)
    tableData.value = parsed.list
    total.value = parsed.total
  } catch (error) {
    if (seq !== listSeq || tab !== activeTab.value) return
    tableData.value = []
    total.value = 0
    ElMessage.error(getApiErrorMessage(error, '加载审批记录失败'))
  } finally {
    if (seq === listSeq) loading.value = false
  }
}

const handleTabChange = () => {
  page.value = 1
  detailVis.value = false
  detail.value = null
  actionVis.value = false
  actionRow.value = null
  void fetchData()
}

const openDetail = async (row) => {
  const instanceId = instanceIdOf(row)
  if (!instanceId) return
  const seq = ++detailSeq
  detailVis.value = true
  detailLoading.value = true
  try {
    const res = await workflowApi.getInstanceById(instanceId)
    if (seq !== detailSeq || !detailVis.value) return
    const payload = res?.data ?? res
    detail.value = payload?.data ?? payload
  } catch (error) {
    if (seq !== detailSeq || !detailVis.value) return
    detailVis.value = false
    ElMessage.error(getApiErrorMessage(error, '加载审批详情失败'))
  } finally {
    if (seq === detailSeq) detailLoading.value = false
  }
}

watch(
  detailVis,
  (visible) => {
    if (!visible) {
      detailSeq++
      detailLoading.value = false
    }
  },
  { flush: 'sync' }
)

const openActionDialog = (row, type) => {
  if (actionBusy.value || !authStore.hasPermission('system:workflow:use')) return
  const instanceId = instanceIdOf(row)
  const nodeId = nodeIdOf(row)
  if (!instanceId || !nodeId) {
    ElMessage.warning('缺少审批节点信息')
    return
  }
  actionRow.value = { ...row, instanceId, nodeId }
  actionType.value = type
  comment.value = ''
  actionVis.value = true
}

const submitAction = async () => {
  if (saving.value || !actionRow.value) return
  saving.value = true
  try {
    await workflowApi.approveNode(actionRow.value.instanceId, {
      action: actionType.value,
      nodeId: actionRow.value.nodeId,
      comment: String(comment.value || '').trim() || undefined
    })
    ElMessage.success(actionType.value === 'approve' ? '审批已通过' : '审批已拒绝')
    actionVis.value = false
    actionRow.value = null
    detailVis.value = false
    detail.value = null
    await fetchData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '审批提交失败'))
  } finally {
    saving.value = false
  }
}

const handleWithdraw = async (row) => {
  if (actionBusy.value || !canWithdraw(row) || !authStore.hasPermission('system:workflow:use')) return
  const instanceId = row.id || row.instanceId
  if (!instanceId) return
  withdrawing.value = true
  try {
    await workflowApi.withdrawWorkflow(instanceId)
    ElMessage.success('已撤回审批')
    detailVis.value = false
    detail.value = null
    await fetchData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '撤回失败'))
  } finally {
    withdrawing.value = false
  }
}

onMounted(() => {
  void fetchData()
})

onBeforeUnmount(() => {
  listSeq++
  detailSeq++
})
</script>

<style scoped>
.details-title {
  margin: 16px 0 12px;
}

.node-meta {
  color: var(--color-text-secondary);
  font-size: 12px;
  margin-top: 4px;
}
</style>
