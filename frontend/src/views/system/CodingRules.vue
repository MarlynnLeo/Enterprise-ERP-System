<template>
  <div class="module-page page-container">
    <!-- 页面头部卡片 -->
    <PageHeader title="编码规则" subtitle="配置各业务单据的自动编号规则，默认采用两位年份和三位递增流水号">
      <template #actions>
<el-button type="primary" :icon="Plus" :disabled="mutationBusy" v-permission="'system:settings:edit'" @click="openForm()">新增规则</el-button>
      </template>
    </PageHeader>
    <!-- 搜索区域 -->
    <FinanceQueryCard
      @search="filterList"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="规则名称">
          <el-input v-model="keyword" placeholder="规则名称" clearable @keyup.enter="filterList" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="重置周期">
          <el-select v-model="filterCycle" placeholder="全部" clearable @change="filterList">
            <el-option v-for="(l,k) in cycleLabel" :key="k" :label="l" :value="k" />
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
        <el-tag type="info" size="small">共 {{ filteredData.length }} 条</el-tag>
      </template>
    </FinanceQueryCard>
    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" show-icon>
      <el-button :loading="loading" @click="fetchList">重新加载</el-button>
    </el-alert>
    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="编码规则管理" :loading="loading" :data="filteredData" v-loading="loading" border stripe :batch-actions="batchActions" :batch-loading="mutationBusy" :batch-refresh="fetchList"
        :row-class-name="({row}) => row.isActive ? '' : 'row-disabled'"
        class="w-full">
        <el-table-column prop="businessType" label="业务类型" width="180">
          <template #default="{ row }">
            <span class="code-text">{{ row.businessType }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="name" label="规则名称" min-width="130" />
        <el-table-column label="编码规则" min-width="200">
          <template #default="{ row }">
            <div class="rule-pattern">
              <el-tag v-if="row.prefix" size="small" type="primary" class="rule-tag">{{ row.prefix }}</el-tag>
              <span v-if="row.prefix" class="rule-sep">{{ row.separator || '' }}</span>
              <el-tag v-if="row.dateFormat" size="small" type="warning" class="rule-tag">{{ row.dateFormat }}</el-tag>
              <span v-if="row.dateFormat" class="rule-sep">{{ row.separator || '' }}</span>
              <el-tag size="small" type="info" class="rule-tag">{{ '0'.repeat(row.sequenceLength || 3) }}</el-tag>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="resetCycle" label="重置周期" width="100">
          <template #default="{ row }">
            <el-tag :type="cycleType[row.resetCycle]" size="small" effect="plain">{{ cycleLabel[row.resetCycle] }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="preview" label="下一个编号" width="200">
          <template #default="{ row }">
            <span class="preview-code">{{ row.preview || '--' }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="isActive" label="状态" width="75">
          <template #default="{ row }">
            <el-tag :type="row.isActive ? 'success' : 'danger'" size="small" effect="dark">{{ row.isActive ? '启用' : '停用' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="description" label="说明" min-width="140" show-overflow-tooltip />
        <template #actions="{ row }">
            <div class="table-actions">
              <el-button size="small" type="primary" :disabled="mutationBusy" v-permission="'system:settings:edit'" @click="openForm(row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button size="small" type="warning" :disabled="mutationBusy" v-permission="'system:settings:view'" @click="openSequences(row)">
                <el-icon><List /></el-icon> 序列
              </el-button>
              <el-button size="small" type="danger" :disabled="mutationBusy || hasIssuedSequences(row)" :title="hasIssuedSequences(row) ? '已发号规则不能删除，请编辑并停用' : '仅未发号规则可以删除'" v-permission="'system:settings:edit'" @click="handleDelete(row)">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </div>
          </template>
      </BusinessTable>
    </el-card>
    <!-- 新增/编辑弹窗 -->
    <AppDialog
      v-model="formVis"
      wide
      :before-close="beforeClose"
      :loading="saving"
      :title="form.id ? '编辑编码规则' : '新增编码规则'"
      mode="form"
    >
      <el-alert v-if="formError" :title="formError" type="error" :closable="false" show-icon />
      <el-alert v-if="numberingLocked" title="该规则已发号，编号配置和历史流水必须保留。可修改名称、说明或停用；仅未发号规则可以删除。" type="info" :closable="false" show-icon />
      <el-form :model="form" :rules="formRules" ref="formRef" label-width="100px" :disabled="saving" :inert="saving">
        <el-form-item label="业务类型" prop="businessType">
          <el-select
            v-if="!form.id"
            v-model="form.businessType"
            filterable
            allow-create
            default-first-option
            placeholder="选择系统单据或输入自定义英文标识（如 inventory_posting）"
            class="w-full"
            @change="handlePresetSelect"
          >
            <el-option-group v-for="group in presetGroups" :key="group.label" :label="group.label">
              <el-option
                v-for="item in group.options"
                :key="item.value"
                :label="`${item.name} (${item.value})`"
                :value="item.value"
              />
            </el-option-group>
          </el-select>
          <el-input v-else v-model="form.businessType" disabled />
        </el-form-item>
        <el-form-item label="规则名称" prop="name">
          <el-input v-model="form.name" placeholder="如 存货过账单" />
        </el-form-item>
        <el-row :gutter="16">
          <el-col :xs="24" :sm="12">
            <el-form-item label="前缀" prop="prefix">
              <el-input v-model="form.prefix" :disabled="numberingLocked" placeholder="PST" />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="日期格式">
              <el-input v-if="numberingLocked" :model-value="form.dateFormat || '无'" disabled />
              <el-select v-else v-model="form.dateFormat" :empty-values="[null, undefined]" :value-on-clear="''" class="w-full" clearable placeholder="选择格式">
                <el-option label="无" value="" />
                <el-option label="YYYYMMDD (20261012)" value="YYYYMMDD" />
                <el-option label="YYYYMM (202610)" value="YYYYMM" />
                <el-option label="YYYY (2026)" value="YYYY" />
                <el-option label="YYMMDD (261012)" value="YYMMDD" />
                <el-option label="YYMM (2610)" value="YYMM" />
                <el-option label="YY (26)" value="YY" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="分隔符">
              <el-input v-if="numberingLocked" :model-value="form.separator || '无'" disabled />
              <el-select v-else v-model="form.separator" :empty-values="[null, undefined]" class="w-full">
                <el-option label="无" value="" />
                <el-option label="-" value="-" />
                <el-option label="_" value="_" />
                <el-option label="/" value="/" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :xs="24" :sm="12">
            <el-form-item label="流水号位数">
              <el-input v-if="numberingLocked" :model-value="form.sequenceLength" disabled />
              <el-input-number v-else v-model="form.sequenceLength" :precision="0" :min="1" :max="10" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="重置周期">
              <el-input v-if="numberingLocked" :model-value="cycleLabel[form.resetCycle] || form.resetCycle" disabled />
              <el-select v-else v-model="form.resetCycle" class="w-full">
                <el-option v-for="(l,k) in cycleLabel" :key="k" :label="l" :value="k" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="起始值">
              <el-input v-if="numberingLocked" :model-value="form.initialValue" disabled />
              <el-input-number v-else v-model="form.initialValue" :precision="0" :min="0" :max="2147483647" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="步长">
              <el-input v-if="numberingLocked" :model-value="form.step" disabled />
              <el-input-number v-else v-model="form.step" :precision="0" :min="1" :max="2147483647" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="说明">
          <el-input v-model="form.description" type="textarea" :rows="2" placeholder="规则用途说明（选填）" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.isActive" :active-value="1" :inactive-value="0" />
        </el-form-item>
        <!-- 实时预览 -->
        <el-form-item label="编号预览">
          <div class="live-preview">
            <span class="preview-code large">{{ livePreview }}</span>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="closeForm" :disabled="saving">
          <el-icon><Close /></el-icon> 取消
        </el-button>
        <el-button type="primary" v-permission="'system:settings:edit'" @click="handleSave" :disabled="formMissing" :loading="saving">
          <el-icon><Check /></el-icon> 保存
        </el-button>
      </template>
    </AppDialog>
    <!-- 序列详情抽屉 -->
    <el-drawer v-model="seqVis" :title="`序列详情 — ${seqType}`" size="450px" append-to-body>
      <div v-if="seqLoading" v-loading="true" style="height:100px" />
      <el-alert v-else-if="seqError" :title="seqError" type="error" :closable="false" show-icon>
        <el-button @click="openSequences({ businessType: seqType })">重新加载</el-button>
      </el-alert>
      <template v-else>
        <EmptyState v-if="!sequences.length" description="暂无序列记录" />
        <el-descriptions v-for="s in sequences" :key="s.id" :column="1" border size="small" class="seq-item">
          <el-descriptions-item label="周期键">
            <span class="code-text">{{ s.periodKey }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="当前值">
            <span style="font-size:18px;font-weight:bold;color:var(--color-primary)">{{ s.currentValue }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="更新时间">{{ s.updatedAt }}</el-descriptions-item>
        </el-descriptions>
        <div style="margin-top:16px;text-align:center">
          <el-popconfirm title="确定重置该业务类型的所有序列？此操作不可撤销！" confirm-button-text="确认重置"
            cancel-button-text="取消" @confirm="handleResetSeq">
            <template #reference>
              <el-button type="danger" size="small" :disabled="seqLoading || resettingSequence || sequences.length > 0" v-permission="'system:settings:edit'">
                <el-icon><RefreshLeft /></el-icon> 重置全部序列
              </el-button>
            </template>
          </el-popconfirm>
        </div>
        <el-alert v-if="sequences.length" title="已发号流水必须保留，防止历史单号重复；新周期由编码规则自动起号。" type="info" :closable="false" show-icon />
      </template>
    </el-drawer>
  </div>
</template>
<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
import { useAuthStore } from '@/stores/auth'
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Edit, Delete, List, Check, Close, RefreshLeft } from '@element-plus/icons-vue'
import { codingRuleApi } from '@/api/enhanced'
import dayjs from 'dayjs'

const loading = ref(false)
const authStore = useAuthStore()
const loadError = ref('')
const saving = ref(false)
const deleting = ref(false)
const resettingSequence = ref(false)
const mutationBusy = computed(() => saving.value || deleting.value || resettingSequence.value)
let listVersion = 0
let sequenceVersion = 0
const tableData = ref([])
const formVis = ref(false)
const formRef = ref()
const form = ref({})
const formError = ref('')
const formMissing = ref(false)
const hasIssuedSequences = row => row?.hasIssuedSequences === true || Number(row?.hasIssuedSequences) > 0
const numberingLocked = computed(() => Boolean(form.value.id) && hasIssuedSequences(form.value))
const { dirty, markSaved, confirmDiscard, beforeClose } = useUnsavedChanges(form, { enabled: () => formVis.value, busy: mutationBusy })
let disposed = false
onBeforeUnmount(() => { disposed = true; listVersion += 1; sequenceVersion += 1 })
const closeForm = async () => { if (await confirmDiscard()) formVis.value = false }
const keyword = ref('')
const filterCycle = ref('')
const cycleLabel = { none: '不重置', daily: '每日', monthly: '每月', yearly: '每年' }
const cycleType = { none: 'info', daily: 'primary', monthly: 'warning', yearly: 'success' }

const presetGroups = [
  {
    label: '财务与存货凭证',
    options: [
      { value: 'inventory_posting', name: '存货过账单', prefix: 'PST', dateFormat: 'YYYYMMDD', separator: '-', sequenceLength: 4, resetCycle: 'daily', description: '存货过账凭证编号（借贷平衡核算）' },
      { value: 'inventory_posting_reversal', name: '存货冲销单', prefix: 'RPST', dateFormat: 'YYYYMMDD', separator: '-', sequenceLength: 4, resetCycle: 'daily', description: '存货冲销过账凭证编号' },
      { value: 'ar_invoice', name: '应收发票', prefix: 'AR', dateFormat: 'YYYYMMDD', separator: '-', sequenceLength: 4, resetCycle: 'daily', description: '应收账款发票编号' },
      { value: 'ap_invoice', name: '应付发票', prefix: 'AP', dateFormat: 'YYYYMMDD', separator: '-', sequenceLength: 4, resetCycle: 'daily', description: '应付账款发票编号' },
      { value: 'ap_match', name: '采购三单匹配', prefix: 'APM', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '采购订单、收货单与应付发票三单匹配编号' },
      { value: 'finance_voucher', name: '记账凭证', prefix: 'V', dateFormat: 'YYMM', separator: '', sequenceLength: 3, resetCycle: 'monthly', description: '财务记账凭证号' },
    ],
  },
  {
    label: '仓储与物流',
    options: [
      { value: 'inventory_inbound', name: '入库单', prefix: 'IN', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '标准入库单号' },
      { value: 'inventory_outbound', name: '出库单', prefix: 'OUT', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '标准出库单号' },
      { value: 'inventory_transfer', name: '调拨单', prefix: 'TF', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '库位/仓库调拨单号' },
      { value: 'inventory_check', name: '盘点单', prefix: 'IC', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '库存盘点单号' },
      { value: 'inventory_adjustment', name: '库存调整单', prefix: 'TZ', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '库存手工调整单号' },
    ],
  },
  {
    label: '采购与销售',
    options: [
      { value: 'purchase_order', name: '采购订单', prefix: 'PO', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '采购订单编号' },
      { value: 'purchase_receipt', name: '采购收货单', prefix: 'RCV', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '采购收货入库单号' },
      { value: 'sales_order', name: '销售订单', prefix: 'SO', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '销售订单编号' },
      { value: 'sales_outbound', name: '销售出库单', prefix: 'SOB', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily', description: '销售出货单号' },
    ],
  },
]

const presetMap = new Map()
presetGroups.forEach((group) => {
  group.options.forEach((item) => {
    presetMap.set(item.value, item)
  })
})

const handlePresetSelect = (value) => {
  if (saving.value || disposed) return
  const item = presetMap.get(value)
  if (item) {
    if (!form.value.name) form.value.name = item.name
    if (!form.value.prefix) form.value.prefix = item.prefix
    if (item.dateFormat !== undefined) form.value.dateFormat = item.dateFormat
    if (item.separator !== undefined) form.value.separator = item.separator
    if (item.sequenceLength !== undefined) form.value.sequenceLength = item.sequenceLength
    if (item.resetCycle !== undefined) form.value.resetCycle = item.resetCycle
    if (item.description && !form.value.description) form.value.description = item.description
  }
}

const formRules = {
  businessType: [{ required: true, message: '请输入业务类型', trigger: 'blur' }],
  name: [{ required: true, message: '请输入规则名称', trigger: 'blur' }],
}
// 筛选后的数据
const filteredData = computed(() => {
  let list = tableData.value
  if (keyword.value) {
    const kw = keyword.value.toLowerCase()
    list = list.filter(r =>
      (r.businessType || '').toLowerCase().includes(kw) ||
      (r.name || '').toLowerCase().includes(kw) ||
      (r.prefix || '').toLowerCase().includes(kw)
    )
  }
  if (filterCycle.value) {
    list = list.filter(r => r.resetCycle === filterCycle.value)
  }
  return list
})
// 实时预览
const livePreview = computed(() => {
  const f = form.value
  const parts = []
  const sep = f.separator || ''
  if (f.prefix) parts.push(f.prefix)
  if (f.dateFormat) {
    parts.push(dayjs().format(f.dateFormat))
  }
  parts.push(String(f.initialValue ?? 1).padStart(f.sequenceLength || 3, '0'))
  return parts.join(sep)
})
const filterList = () => { if (loadError.value) fetchList() }
const resetSearch = () => {
  keyword.value = ''
  filterCycle.value = ''
}
const fetchList = async () => {
  const version = ++listVersion
  loading.value = true
  loadError.value = ''
  try {
    const list = []
    let page = 1
    while (true) {
      const res = await codingRuleApi.getList({ page, pageSize: 100 })
      if (disposed || version !== listVersion) return
      const d = res.data || res
      const rows = d.list || d || []
      list.push(...rows)
      if (!rows.length || list.length >= (d.total ?? rows.length)) break
      page += 1
    }
    // 后端随列表返回预览；按页取齐所有规则后再筛选。
    tableData.value = list
  } catch (error) {
    if (disposed || version !== listVersion) return
    tableData.value = []
    loadError.value = getApiErrorMessage(error, '编码规则加载失败，请重新加载')
    ElMessage.error(loadError.value)
  }
  finally { if (version === listVersion) loading.value = false }
}
const openForm = (row) => {
  if (mutationBusy.value || disposed || !authStore.hasPermission('system:settings:edit')) return
  formError.value = ''
  formMissing.value = false
  form.value = row
    ? { ...row }
    : {
        businessType: '', name: '', prefix: '', dateFormat: 'YYMMDD',
        separator: '', sequenceLength: 3, resetCycle: 'daily',
        initialValue: 1, step: 1, isActive: 1, description: ''
      }
  formVis.value = true
  markSaved()
}
const handleSave = async () => {
  if (mutationBusy.value || formMissing.value || !formVis.value || disposed || !authStore.hasPermission('system:settings:edit')) return
  saving.value = true
  let submittedForm
  try {
    if (formRef.value) {
      try { await formRef.value.validate() } catch { return }
    }
    if (disposed || !formVis.value || !authStore.hasPermission('system:settings:edit')) return
    submittedForm = JSON.parse(JSON.stringify(form.value))
    if (!numberingLocked.value) {
      const allowedFormats = {
        none: ['', 'YYYYMMDD', 'YYMMDD', 'YYYYMM', 'YYMM', 'YYYY', 'YY'],
        daily: ['YYYYMMDD', 'YYMMDD'],
        monthly: ['YYYYMMDD', 'YYMMDD', 'YYYYMM', 'YYMM'],
        yearly: ['YYYYMMDD', 'YYMMDD', 'YYYYMM', 'YYMM', 'YYYY', 'YY']
      }
      if (!allowedFormats[submittedForm.resetCycle]?.includes(submittedForm.dateFormat)) {
        return ElMessage.warning('日期格式必须覆盖重置周期，避免新周期重复使用历史单号')
      }
      for (const [field, label, min, max] of [['sequenceLength', '流水号位数', 1, 10], ['initialValue', '起始值', 0, 2147483647], ['step', '步长', 1, 2147483647]]) {
        const value = submittedForm[field]
        if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) return ElMessage.warning(`${label}必须是${min}至${max}之间的整数`)
      }
    }
    if (submittedForm.id) await codingRuleApi.update(submittedForm.id, submittedForm)
    else await codingRuleApi.create(submittedForm)
    if (disposed) return
    ElMessage.success('保存成功')
    formError.value = ''
    markSaved(submittedForm)
    if (!dirty.value) formVis.value = false
    fetchList()
  } catch (e) {
    if (disposed) return
    formError.value = getApiErrorMessage(e, '保存失败')
    ElMessage.error(formError.value)
    const status = e?.response?.status
    if (status === 404) formMissing.value = true
    if (status === 404 || status === 409) {
      await fetchList()
      if (!disposed && !loadError.value && submittedForm?.id && String(form.value.id) === String(submittedForm.id)) {
        const latest = tableData.value.find(row => String(row.id) === String(submittedForm.id))
        if (!latest) formMissing.value = true
        else {
          const { name, description, isActive } = form.value
          form.value = { ...latest, name, description, isActive }
          markSaved(latest)
        }
      }
    }
  }
  finally { saving.value = false }
}
const handleDelete = async (row) => {
  if (mutationBusy.value || disposed || !authStore.hasPermission('system:settings:edit')) return
  if (hasIssuedSequences(row)) return ElMessage.warning('已发号规则不能删除，请编辑并停用，历史编号配置和流水必须保留')
  deleting.value = true
  const id = row.id
  try {
    await ElMessageBox.confirm(`确定删除未发号的编码规则「${row.name}」(${row.businessType})？已发号规则应编辑并停用。`, '删除确认', {
      type: 'warning', confirmButtonText: '确定删除', cancelButtonText: '取消'
    })
    if (disposed || !authStore.hasPermission('system:settings:edit')) return
    await codingRuleApi.delete(id)
    if (disposed) return
    ElMessage.success('删除成功')
    fetchList()
  } catch (error) {
    if (!disposed && error !== 'cancel' && error !== 'close') {
      console.error('删除编码规则失败:', error)
      ElMessage.error(getApiErrorMessage(error, '删除失败'))
      if ([404, 409].includes(error?.response?.status)) await fetchList()
    }
  } finally { deleting.value = false }
}
// 序列抽屉
const seqVis = ref(false)
const seqLoading = ref(false)
const seqError = ref('')
const seqType = ref('')
const sequences = ref([])
const openSequences = async (row) => {
  if (mutationBusy.value || disposed || !authStore.hasPermission('system:settings:view')) return
  const version = ++sequenceVersion
  seqType.value = row.businessType
  seqVis.value = true
  seqLoading.value = true
  seqError.value = ''
  sequences.value = []
  try {
    const res = await codingRuleApi.getSequences(row.businessType)
    if (disposed || version !== sequenceVersion || !seqVis.value) return
    sequences.value = res.data || res || []
  } catch (error) {
    if (!disposed && version === sequenceVersion && seqVis.value) {
      sequences.value = []
      seqError.value = getApiErrorMessage(error, '序列加载失败，请重试')
    }
  }
  finally { if (version === sequenceVersion) seqLoading.value = false }
}
const handleResetSeq = async () => {
  if (mutationBusy.value || seqLoading.value || seqError.value || !seqVis.value || disposed || !authStore.hasPermission('system:settings:edit')) return
  if (sequences.value.length) return ElMessage.warning('已发号的序列不能重置，避免重复单号')
  resettingSequence.value = true
  const businessType = seqType.value
  try {
    await codingRuleApi.resetSequence({ businessType })
    if (disposed) return
    ElMessage.success('序列已重置')
    sequences.value = []
    fetchList()
  } catch (e) { if (!disposed) ElMessage.error(getApiErrorMessage(e, '重置失败')) }
  finally { resettingSequence.value = false }
}
onMounted(fetchList)
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'system:settings:edit', canRun: row => !hasIssuedSequences(row), skipReason: () => '已发号规则不能删除，请编辑并停用', execute: row => codingRuleApi.delete(row.id) }
]
</script>
<style scoped>
.code-text {
  font-family: var(--font-ui);
  color: var(--color-text-regular);
  font-size: 13px;
}
.rule-pattern {
  display: flex;
  align-items: center;
  gap: 2px;
}
.business-type-cell { display: flex; flex-direction: column; gap: 2px; }
.business-type-name { font-weight: 500; color: var(--el-text-color-primary, #303133); }
.business-type-code { font-size: 11px; color: var(--el-text-color-secondary, #909399); }
.rule-tag {
  font-family: var(--font-ui);
  letter-spacing: 0.5px;
}
.rule-sep {
  color: var(--color-text-secondary);
  font-family: var(--font-ui);
  margin: 0 1px;
}
.preview-code {
  font-family: var(--font-ui);
  color: var(--color-primary);
  font-weight: 600;
  font-size: 13px;
  letter-spacing: 0.5px;
}
.preview-code.large {
  font-size: 18px;
}
.live-preview {
  background: var(--color-bg-hover);
  border: 1px dashed var(--color-border-base);
  border-radius: var(--radius-base, 6px);
  padding: var(--spacing-md) var(--spacing-lg);
  text-align: center;
}
.seq-item {
  margin-bottom: var(--spacing-md);
}
:deep(.row-disabled) {
  opacity: 0.55;
}
</style>
