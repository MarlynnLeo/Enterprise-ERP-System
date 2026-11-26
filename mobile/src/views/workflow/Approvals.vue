<!--
  我的审批 — 移动端
  对接 /api/workflow/my/pending | initiated | approve
-->
<template>
  <div class="approvals-page">
    <van-nav-bar title="我的审批" left-arrow @click-left="$router.back()" fixed placeholder />

    <van-tabs v-model:active="activeTab" sticky offset-top="46" @change="onTabChange">
      <van-tab title="待我审批" name="pending" :disabled="actionBusy" />
      <van-tab title="我发起的" name="initiated" :disabled="actionBusy" />
    </van-tabs>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list
        v-model:loading="loading"
        :finished="finished"
        finished-text="没有更多了"
        @load="loadMore"
      >
        <van-button v-if="loadError" block :loading="loading" @click="fetchPage(true)">加载失败，点击重试</van-button>
        <van-empty v-if="!loading && list.length === 0" description="暂无数据" />

        <div
          v-for="row in list"
          :key="rowKey(row)"
          class="approval-card"
          @click="openDetail(row)"
        >
          <div class="card-title">{{ row.title || '未命名审批' }}</div>
          <div class="card-meta">
            <span>{{ btLabel[row.businessType] || row.businessType || '-' }}</span>
            <span>{{ row.businessCode || '' }}</span>
          </div>
          <div class="card-meta">
            <span v-if="activeTab === 'pending'">发起人：{{ row.initiatorName || '-' }}</span>
            <span v-else>
              状态：{{ sLabel[row.instanceStatus || row.status] || row.instanceStatus || row.status || '-' }}
            </span>
          </div>
          <div v-if="activeTab === 'pending'" class="card-actions" @click.stop>
            <van-button v-permission="'system:workflow:use'" :disabled="actionBusy || loading" size="small" type="success" @click="openAction(row, 'approve')">
              通过
            </van-button>
            <van-button v-permission="'system:workflow:use'" :disabled="actionBusy || loading" size="small" type="danger" plain @click="openAction(row, 'reject')">
              拒绝
            </van-button>
          </div>
          <div v-else-if="canWithdraw(row)" class="card-actions" @click.stop>
            <van-button v-permission="'system:workflow:use'" :disabled="actionBusy || loading" size="small" type="warning" plain @click="onWithdraw(row)">
              撤回
            </van-button>
          </div>
        </div>
      </van-list>
    </van-pull-refresh>

    <van-popup v-model:show="detailVis" position="bottom" round :style="{ height: '70%' }">
      <div class="detail-panel" v-if="detail">
        <h3>{{ detail.title || '审批详情' }}</h3>
        <van-cell title="状态" :value="sLabel[detail.status] || detail.status" />
        <van-cell title="发起人" :value="detail.initiatorName || '-'" />
        <van-cell title="单据编号" :value="detail.businessCode || '-'" />
        <van-cell title="业务类型" :value="btLabel[detail.businessType] || detail.businessType" />
        <div class="nodes-title">审批节点</div>
        <van-steps direction="vertical" :active="activeNodeIndex">
          <van-step v-for="node in detail.nodes || []" :key="node.id">
            <h4>{{ node.nodeName || '节点' }}</h4>
            <p>{{ nLabel[node.status] || node.status }} · {{ node.approverName || '' }}</p>
            <p v-for="item in node.approvers || []" :key="item.id" class="comment">
              {{ item.approverName || item.approverId }} · {{ nLabel[item.status] || item.status }}
              <span v-if="item.comment"> · {{ item.comment }}</span>
            </p>
            <p v-if="node.comment" class="comment">{{ node.comment }}</p>
          </van-step>
        </van-steps>
      </div>
    </van-popup>

    <van-dialog
      v-model:show="actionVis"
      :title="actionType === 'approve' ? '审批通过' : '审批拒绝'"
      show-cancel-button
      :before-close="onSubmitAction"
    >
      <van-field
        :disabled="saving"
        v-model="comment"
        rows="3"
        autosize
        type="textarea"
        placeholder="审批意见（可选）"
      />
    </van-dialog>
  </div>
</template>

<script setup>
defineOptions({ name: 'WorkflowApprovals' })

import { ref, computed, onBeforeUnmount, onActivated, onDeactivated, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showSuccessToast, showConfirmDialog } from 'vant'
import { workflowApi } from '@/api/modules/workflow'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useAuthStore } from '@/stores/auth'
import { useNotificationSummary } from '@/composables/useNotificationSummary'

const route = useRoute()
const router = useRouter()
const authStore = useAuthStore()
const { refreshNotificationSummary } = useNotificationSummary()

const activeTab = ref('pending')
const list = ref([])
const loading = ref(false)
const finished = ref(false)
const refreshing = ref(false)
const page = ref(1)
const pageSize = 20

const detailVis = ref(false)
const detail = ref(null)
const actionVis = ref(false)
const actionType = ref('approve')
const actionRow = ref(null)
const comment = ref('')
const saving = ref(false)
const withdrawing = ref(false)
const actionBusy = computed(() => saving.value || withdrawing.value)
const loadError = ref(false)
let listVersion = 0
let listRequestRunning = false
let detailVersion = 0
let deepLinkVersion = 0

const btLabel = {
  purchase_order: '采购订单',
  purchase_requisition: '采购请购',
  expense: '费用报销',
  scrap: '报废审批',
  leave: '请假',
  hr_leave: '请假',
  hr_overtime: '加班',
  sales_order: '销售订单',
  sales_return: '销售退货',
  contract: '合同',
  ecn: '工程变更',
  production_plan: '生产计划',
  overtime: '加班',
}

const sLabel = {
  running: '进行中',
  in_progress: '审批中',
  approved: '已通过',
  rejected: '已拒绝',
  withdrawn: '已撤回',
  cancelled: '已取消',
  completed: '已完成',
  pending: '待处理',
}

const nLabel = {
  waiting: '等待前序',
  pending: '待处理',
  in_progress: '审批中',
  approved: '已通过',
  rejected: '已拒绝',
  skipped: '已跳过',
  timeout: '已超时',
}

const activeNodeIndex = computed(() => {
  const nodes = detail.value?.nodes || []
  const idx = nodes.findIndex((n) => n.status === 'in_progress')
  return idx >= 0 ? idx : Math.max(0, nodes.length - 1)
})

/**
 * pending 列表来自 workflow_instance_nodes：row.id = nodeId，row.instanceId = 实例
 * initiated 列表来自 workflow_instances：row.id = 实例 id
 */
function instanceIdOf(row) {
  if (!row) return null
  if (activeTab.value === 'pending') return row.instanceId || null
  return row.id || row.instanceId || null
}

function nodeIdOf(row) {
  if (!row) return null
  // 待审行 id 即审批节点 id。
  return row.nodeId || row.id || row.currentNodeId || null
}

function rowKey(row) {
  if (activeTab.value === 'pending') {
    return `n-${row.id || row.nodeId}-${row.instanceId || ''}`
  }
  return `i-${row.id || row.instanceId}`
}

function canWithdraw(row) {
  const st = row.status || row.instanceStatus
  return st === 'running' || st === 'pending' || st === 'in_progress'
}

function extractList(body) {
  // mobile client 已解包 ResponseHandler → res.data = { list, total, ... }
  const data = body?.data ?? body
  if (Array.isArray(data)) return { items: data, total: data.length }
  return {
    items: data?.list || data?.items || data?.rows || [],
    total: data?.total ?? 0,
  }
}

async function fetchPage(reset = false) {
  if (!reset && listRequestRunning) return false
  const version = ++listVersion
  const tab = activeTab.value
  listRequestRunning = true
  loadError.value = false
  if (reset) {
    page.value = 1
    finished.value = false
    list.value = []
  }
  loading.value = true
  try {
    const params = { page: page.value, pageSize }
    const res =
      tab === 'pending'
        ? await workflowApi.getMyPending(params)
        : await workflowApi.getMyInitiated(params)
    if (version !== listVersion || tab !== activeTab.value) return false
    const { items, total } = extractList(res.data)
    if (!Array.isArray(items)) throw new Error('审批列表响应不完整')
    if (reset) list.value = items
    else list.value = list.value.concat(items)
    if (items.length < pageSize || (total > 0 && list.value.length >= total)) finished.value = true
    else page.value += 1
    return true
  } catch (e) {
    if (version !== listVersion || tab !== activeTab.value) return false
    loadError.value = true
    showToast(getApiErrorMessage(e, '加载失败'))
    finished.value = true
    return false
  } finally {
    if (version === listVersion) {
      listRequestRunning = false
      loading.value = false
      refreshing.value = false
    }
  }
}

function loadMore() {
  if (finished.value) return
  fetchPage(false)
}

function onRefresh() {
  fetchPage(true)
}

function onTabChange() {
  detailVersion += 1
  deepLinkVersion += 1
  actionVis.value = false
  actionRow.value = null
  detailVis.value = false
  detail.value = null
  fetchPage(true)
}

async function openDetail(row) {
  if (actionBusy.value) return false
  const instanceId = instanceIdOf(row)
  if (!instanceId) return false
  detail.value = null
  detailVis.value = false
  const version = ++detailVersion
  try {
    const res = await workflowApi.getInstanceById(instanceId)
    // client 已解包，res.data 即为实例对象
    if (version !== detailVersion) return false
    const record = res.data?.data || res.data
    if (String(record?.id) !== String(instanceId)) throw new Error('审批详情与所选实例不一致')
    detail.value = record
    detailVis.value = true
    return true
  } catch (e) {
    if (version !== detailVersion) return false
    showToast(getApiErrorMessage(e, '加载详情失败'))
    return false
  }
}

function openAction(row, type) {
  if (actionBusy.value || loading.value || activeTab.value !== 'pending' || !authStore.hasPermission('system:workflow:use')) return
  if (!['approve', 'reject'].includes(type) || !instanceIdOf(row) || !nodeIdOf(row)) return
  actionRow.value = { ...row, instanceId: instanceIdOf(row), nodeId: nodeIdOf(row) }
  actionType.value = type
  comment.value = ''
  actionVis.value = true
}

async function onSubmitAction(action) {
  if (actionBusy.value) return false
  if (action === 'cancel') return true
  if (!authStore.hasPermission('system:workflow:use') || activeTab.value !== 'pending') return false
  const row = actionRow.value
  if (!row) return true
  const instanceId = row.instanceId
  const nodeId = row.nodeId
  if (!instanceId || !nodeId) {
    showToast('缺少审批节点信息')
    return false
  }
  saving.value = true
  const type = actionType.value
  const submittedComment = comment.value
  try {
    await workflowApi.approveNode(instanceId, {
      action: type,
      comment: submittedComment || undefined,
      nodeId,
    })
    showSuccessToast(type === 'approve' ? '已通过' : '已拒绝')
    actionVis.value = false
    actionRow.value = null
    detailVersion += 1
    detail.value = null
    detailVis.value = false
    await fetchPage(true)
    void refreshNotificationSummary({ force: true })
    return true
  } catch (e) {
    showToast(getApiErrorMessage(e, '提交失败'))
    return false
  } finally {
    saving.value = false
  }
}

async function onWithdraw(row) {
  if (actionBusy.value || activeTab.value !== 'initiated' || !canWithdraw(row) || !authStore.hasPermission('system:workflow:use')) return
  const instanceId = row.id || row.instanceId
  if (!instanceId) return
  withdrawing.value = true
  try {
    await showConfirmDialog({ title: '确认撤回', message: '撤回后需重新发起审批' })
    await workflowApi.withdrawWorkflow(instanceId)
    showSuccessToast('已撤回')
    detailVersion += 1
    detail.value = null
    detailVis.value = false
    await fetchPage(true)
    void refreshNotificationSummary({ force: true })
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') showToast(getApiErrorMessage(e, '撤回失败'))
  } finally {
    withdrawing.value = false
  }
}

/** 从通知 deep link 进入：?instanceId=&action=approve|reject */
let isPageActive = true
let activatedOnce = false

async function handleDeepLinkQuery() {
  if (!isPageActive || route.path !== '/workflow/approvals') return
  const version = ++deepLinkVersion
  const instanceId = route.query.instanceId || route.query.id
  if (!instanceId) { await fetchPage(true); return }
  const wantAction = route.query.action === 'reject' ? 'reject' : route.query.action === 'approve' ? 'approve' : null
  activeTab.value = 'pending'
  await fetchPage(true)
  if (version !== deepLinkVersion) return
  let row = list.value.find((r) => String(instanceIdOf(r)) === String(instanceId))
  if (!row) {
    // 不在当前页待审列表时，仍打开详情
    detailVis.value = false
    detail.value = null
    const detailRequest = ++detailVersion
    try {
      const res = await workflowApi.getInstanceById(instanceId)
      if (version !== deepLinkVersion || detailRequest !== detailVersion) return
      const record = res.data?.data || res.data
      if (String(record?.id) !== String(instanceId)) throw new Error('审批详情与所选实例不一致')
      detail.value = record
      detailVis.value = true
      // 构造可操作行（若有当前节点）
      const nodes = detail.value?.nodes || []
      const userId = authStore.user?.id || authStore.user?.userId
      const current = nodes.find(n => n.status === 'in_progress' && userId && (
        (n.approvers || []).some(item => String(item.approverId) === String(userId) && item.status === 'pending')
        || (!(n.approvers || []).length && String(n.approverId) === String(userId))
      ))
      if (current && wantAction) {
        row = {
          id: current.id || current.nodeId,
          nodeId: current.id || current.nodeId,
          instanceId: instanceId,
          title: detail.value?.title,
        }
      }
    } catch (e) {
      if (version !== deepLinkVersion || detailRequest !== detailVersion) return
      showToast(getApiErrorMessage(e, '未找到审批实例'))
      return
    }
  } else {
    await openDetail(row)
  }
  if (version !== deepLinkVersion) return
  if (row && wantAction) {
    openAction(row, wantAction)
  }
  // 清掉 query，避免返回时重复弹窗
  const query = { ...route.query }
  delete query.instanceId
  delete query.id
  delete query.action
  await router.replace({ path: route.path, query }).catch(() => {})
}

watch(() => [route.query.instanceId || route.query.id, route.query.action], (value, previous) => {
  if (!isPageActive || route.path !== '/workflow/approvals') return
  if (!previous || value[0]) handleDeepLinkQuery()
}, { immediate: true })
watch(detailVis, visible => { if (!visible) detailVersion += 1 }, { flush: 'sync' })
onActivated(() => {
  isPageActive = true
  if (!activatedOnce) {
    activatedOnce = true
    return
  }
  fetchPage(true)
  if (route.path === '/workflow/approvals' && (route.query.instanceId || route.query.id)) {
    handleDeepLinkQuery()
  }
})
onDeactivated(() => {
  isPageActive = false
  listVersion += 1
  detailVersion += 1
  deepLinkVersion += 1
})
onBeforeUnmount(() => {
  isPageActive = false
  listVersion += 1
  detailVersion += 1
  deepLinkVersion += 1
})
</script>

<style scoped>
.approvals-page {
  min-height: 100vh;
  background: var(--bg-primary, #f5f6f8);
  padding-bottom: 24px;
}
.approval-card {
  margin: 10px 12px;
  padding: 12px 14px;
  background: var(--bg-secondary, #fff);
  border-radius: 10px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06);
}
.card-title {
  font-weight: 600;
  font-size: 15px;
  margin-bottom: 6px;
  color: var(--text-primary, #1a1a1a);
}
.card-meta {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary, #888);
  margin-top: 4px;
}
.card-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  justify-content: flex-end;
}
.detail-panel {
  padding: 16px;
}
.detail-panel h3 {
  margin: 0 0 12px;
  font-size: 16px;
}
.nodes-title {
  margin: 16px 0 8px;
  font-weight: 600;
}
.comment {
  color: var(--text-secondary);
  font-size: 12px;
}
</style>
