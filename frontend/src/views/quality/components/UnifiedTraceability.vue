<template>
  <div class="unified-traceability module-page">
    <PageHeader title="批次追溯查询" subtitle="支持输入物料编码、物料名称或直接选择批次号，自动识别成品/原材料并展示完整追溯链路" />

    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      :search-loading="loading"
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料编码/名称">
          <el-autocomplete
            v-model="searchForm.materialCode"
            :fetch-suggestions="queryMaterialSuggestions"
            :trigger-on-focus="true"
            clearable
            placeholder="输入编码/名称/规格检索（如 105224289）"
            class="trace-material-input"
            @select="handleSelectMaterialSuggestion"
            @clear="handleClearMaterial"
          >
            <template #default="{ item }">
              <div class="trace-suggestion-item">
                <div class="trace-suggestion-main">
                  <span class="font-weight-700">{{ item.materialCode }}</span>
                  <span class="trace-suggestion-name">{{ item.materialName || '-' }}</span>
                  <span v-if="item.specification" class="text-muted text-sm">({{ item.specification }})</span>
                </div>
                <div class="trace-suggestion-sub text-muted text-sm">
                  共 {{ item.batchCount }} 个批次 · 最新 {{ item.latestBatch }}
                </div>
              </div>
            </template>
          </el-autocomplete>
        </el-form-item>
        <el-form-item label="批次号">
          <el-select
            v-model="searchForm.batchNumber"
            filterable
            allow-create
            default-first-option
            clearable
            :loading="batchOptionsLoading"
            placeholder="选择或输入批次号（留空可按物料列出批次）"
            class="trace-batch-select"
            @focus="ensureBatchOptionsLoaded"
            @change="handleBatchSelectChange"
          >
            <el-option
              v-for="opt in batchOptions"
              :key="`${opt.materialCode}_${opt.batchNumber}`"
              :label="opt.batchNumber"
              :value="opt.batchNumber"
            >
              <div class="trace-batch-option">
                <span class="font-weight-700">{{ opt.batchNumber }}</span>
                <span class="text-muted text-sm">
                  <template v-if="opt.materialCode && opt.materialCode !== searchForm.materialCode">
                    {{ opt.materialCode }} ·
                  </template>
                  入库 {{ Number(opt.originalQuantity || 0) }} / 当前 {{ Number(opt.currentQuantity || 0) }}
                </span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
        <el-button type="success" @click="exportReport" :disabled="!hasData">
          <el-icon><Download /></el-icon> 导出报告
        </el-button>
      </template>
    </FinanceQueryCard>

    <!-- 最近批次 -->
    <div class="test-cases mt-10">
      <div class="flex-row mb-sm">
        <span class="text-regular text-sm">最近批次: </span>
        <el-button
          size="small"
          type="success"
          plain
          @click="() => loadLatestBatches({ silent: false })"
          class="ml-sm"
        >
          <el-icon><Refresh /></el-icon> 刷新最新批次
        </el-button>
      </div>
      <el-button
        v-for="batch in latestBatches"
        :key="batch.id"
        size="small"
        type="primary"
        plain
        class="chip-gap"
        @click="loadLatestBatch(batch)"
      >
        {{ batch.label }}
      </el-button>
    </div>

    <!-- 按物料/关键字检索到多个批次时的候选选择列表 -->
    <el-card v-if="candidateBatches.length > 0 && !traceabilityData" class="stack-card mt-10">
      <template #header>
        <div class="flex-between">
          <span>匹配到 {{ candidateBatches.length }} 个可追溯批次（点击「查看追溯」即可展开完整链路）</span>
          <el-button size="small" @click="candidateBatches = []">收起列表</el-button>
        </div>
      </template>
      <el-table :data="candidateBatches" border stripe class="journal-table w-full">
        <el-table-column prop="materialCode" label="物料编码" width="135" />
        <el-table-column prop="materialName" label="物料名称" min-width="160" show-overflow-tooltip />
        <el-table-column prop="specification" label="规格型号" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.specification || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="batchNumber" label="批次号" min-width="175">
          <template #default="{ row }">
            <el-tag type="primary" class="cursor-pointer" @click="selectCandidateBatch(row)">
              {{ row.batchNumber }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="type" label="类型" width="100">
          <template #default="{ row }">
            <el-tag :type="row.type === 'product' ? 'success' : 'info'" size="small">
              {{ row.type === 'product' ? '成品批次' : '原材料批次' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="originalQuantity" label="入库数量" width="100">
          <template #default="{ row }">
            {{ Number(row.originalQuantity || 0) }} {{ row.unit || '' }}
          </template>
        </el-table-column>
        <el-table-column prop="currentQuantity" label="当前库存" width="115">
          <template #default="{ row }">
            <span :class="getQuantityClass(row.currentQuantity)">
              {{ Number(row.currentQuantity || 0) }} {{ row.unit || '' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="lastTransactionAt" label="最近流转时间" width="170">
          <template #default="{ row }">
            {{ formatDateTime(row.lastTransactionAt || row.createdAt) }}
          </template>
        </el-table-column>
        <el-table-column label="操作" width="100" fixed="right" class-name="operation-column" header-class-name="operation-column-header">
          <template #default="{ row }">
            <el-button size="small" type="primary" @click="selectCandidateBatch(row)">
              查看追溯
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <!-- 追溯结果展示 -->
    <div v-if="traceabilityData" class="traceability-results">
      <!-- 原材料关联BOM清单 (位于基本信息卡片上方) -->
      <el-card v-if="traceabilityData.bom_components && traceabilityData.bom_components.length > 0" class="stack-card-pair">
        <template #header>
          <span>组成 BOM 清单</span>
        </template>
        <el-table :data="traceabilityData.bom_components" border stripe class="journal-table w-full">
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="rawMaterialCode" label="物料编码" min-width="120" />
          <el-table-column prop="rawMaterialName" label="物料名称" min-width="150" />
          <el-table-column prop="specification" label="规格型号" min-width="120" />
          <el-table-column prop="consumedQuantity" label="单套用量" width="100" />
          <el-table-column prop="unit" label="单位" width="80" />
          <el-table-column prop="supplierName" label="供应商" min-width="120">
            <template #default="{ row }">
              <span v-if="row.supplierName">{{ row.supplierName }}</span>
              <span v-else class="text-muted">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="purchaseDate" label="采购时间" min-width="150">
            <template #default="{ row }">
              <span v-if="row.purchaseDate">{{ formatDateTime(row.purchaseDate) }}</span>
              <span v-else class="text-muted">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="rawMaterialBatch" label="流转记录/消耗说明" min-width="180">
            <template #default="{ row }">
              <el-tag
                v-if="row.rawMaterialBatch && row.rawMaterialBatch !== '-'"
                type="primary"
                class="cursor-pointer"
                @click="navigateToTrace(row.rawMaterialCode, row.rawMaterialBatch)"
              >{{ row.rawMaterialBatch }}</el-tag>
              <span v-else class="text-muted">标准材料</span>
            </template>
          </el-table-column>
        </el-table>
      </el-card>

      <!-- 批次基本信息 -->
      <el-card class="batch-info-card stack-card">
        <template #header>
          <div class="flex-between">
            <span>{{ traceabilityData.type === 'material' ? '原材料' : '成品' }}批次基本信息</span>
            <el-tag :type="traceabilityData.type === 'material' ? 'info' : 'success'">
              {{ traceabilityData.type === 'material' ? '原材料批次' : '成品批次' }}
            </el-tag>
          </div>
        </template>
        <el-descriptions :column="3" border>
          <el-descriptions-item label="物料编码">
            {{ traceabilityData.batch_info.materialCode || '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="物料名称">
            {{ traceabilityData.batch_info.materialName || '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="批次号">
            <el-tag type="primary">
              {{ traceabilityData.batch_info.batchNumber || '-' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="规格型号">
            {{ traceabilityData.batch_info.specification || '-' }}
          </el-descriptions-item>
          <el-descriptions-item label="原始数量">
            {{ traceabilityData.batch_info.original_quantity || 0 }} {{ traceabilityData.batch_info.unit || '' }}
          </el-descriptions-item>
          <el-descriptions-item label="当前数量">
            <span :class="getQuantityClass(traceabilityData.batch_info.current_quantity)">
              {{ traceabilityData.batch_info.current_quantity || 0 }} {{ traceabilityData.batch_info.unit || '' }}
            </span>
          </el-descriptions-item>
          <el-descriptions-item v-if="traceabilityData.batch_info.supplierName" label="供应商">
            {{ traceabilityData.batch_info.supplierName }}
          </el-descriptions-item>
          <el-descriptions-item label="入库时间">
            {{ formatDateTime(traceabilityData.batch_info.receipt_date || traceabilityData.batch_info.production_date) }}
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(traceabilityData.batch_info.status)">
              {{ getStatusText(traceabilityData.batch_info.status) }}
            </el-tag>
          </el-descriptions-item>
        </el-descriptions>
      </el-card>

      <!-- 追溯链路步骤 -->
      <el-card v-if="traceabilityData.steps && traceabilityData.steps.length > 0" class="stack-card">
        <template #header>
          <span>追溯链路步骤</span>
        </template>
        <el-timeline>
          <el-timeline-item
            v-for="step in traceabilityData.steps"
            :key="step.id"
            :type="getStepStatusType(step.status)"
            :timestamp="formatDateTime(step.startTime)"
            placement="top"
          >
            <el-card shadow="hover">
              <div class="flex-between">
                <span class="font-weight-700">{{ step.step_name }}</span>
                <el-tag :type="getStepStatusType(step.status)" size="small">
                  {{ getStepStatusText(step.status) }}
                </el-tag>
              </div>
              <div v-if="step.referenceNo" class="meta-line">
                单据号: {{ step.referenceNo }}
              </div>
              <div v-if="step.quantity" class="meta-line-sm">
                数量: {{ step.quantity }} {{ step.unit || '' }}
              </div>
              <div v-if="step.operator" class="meta-line-sm">
                操作人: {{ step.operator }}
              </div>
              <div v-if="step.location" class="meta-line-sm">
                位置: {{ step.location }}
              </div>
              <div v-if="step.remarks" class="meta-line-muted">
                备注: {{ step.remarks }}
              </div>
            </el-card>
          </el-timeline-item>
        </el-timeline>
      </el-card>

      <!-- 原材料消耗信息(支持全链路展示) -->
      <el-card v-if="traceabilityData.raw_materials && traceabilityData.raw_materials.length > 0" class="stack-card">
        <template #header>
          <span>原材料消耗信息</span>
        </template>
        <el-table :data="traceabilityData.raw_materials" border stripe class="journal-table w-full">
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="rawMaterialCode" label="原材料编码" min-width="120" />
          <el-table-column prop="rawMaterialName" label="原材料名称" min-width="150" />
          <el-table-column prop="rawMaterialBatch" label="批次号" min-width="150">
            <template #default="{ row }">
              <el-tag
                v-if="row.rawMaterialBatch && row.rawMaterialBatch !== '-'"
                type="primary"
                class="cursor-pointer"
                @click="navigateToTrace(row.rawMaterialCode, row.rawMaterialBatch)"
              >
                {{ row.rawMaterialBatch }}
              </el-tag>
              <span v-else class="text-muted">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="supplierName" label="供应商" min-width="120" />
          <el-table-column prop="consumedQuantity" label="消耗数量" width="100" />
          <el-table-column prop="specification" label="规格" min-width="120" />
          <el-table-column prop="receiptDate" label="入库时间" width="160" :formatter="(row) => formatDateTime(row.receiptDate)" />
        </el-table>
      </el-card>

      <!-- 销售记录(支持全链路展示) -->
      <el-card v-if="traceabilityData.sales_records && traceabilityData.sales_records.length > 0" class="stack-card">
        <template #header>
          <span>销售去向记录</span>
        </template>
        <el-table :data="traceabilityData.sales_records" border stripe class="journal-table w-full">
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="outboundNo" label="出库单号" min-width="150" />
          <el-table-column v-if="traceabilityData.type !== 'product'" label="制成成品" min-width="150">
            <template #default="{ row }">
              <div>
                {{ row.productName }}<span v-if="row.productSpecification" class="text-muted text-sm ml-4">({{ row.productSpecification }})</span>
              </div>
              <el-tag v-if="row.productBatch" size="small" type="info" class="mt-4">
                批次 {{ row.productBatch }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="customerName" label="客户名称" min-width="150" />
          <el-table-column prop="allocatedQuantity" label="消耗/销售量" width="100" />
          <el-table-column prop="deliveryDate" label="交货时间" width="160" :formatter="(row) => formatDateTime(row.deliveryDate)" />
        </el-table>
      </el-card>

      <!-- 追溯汇总 -->
      <el-card v-if="traceabilityData.summary" class="stack-card">
        <template #header>
          <span>追溯汇总</span>
        </template>
        <el-row :gutter="20">
          <el-col :span="6" v-if="traceabilityData.summary.raw_material_batches !== undefined">
            <el-statistic title="原材料批次数" :value="traceabilityData.summary.raw_material_batches" />
          </el-col>
          <el-col :span="6" v-if="traceabilityData.summary.total_sales !== undefined">
            <el-statistic title="总销售数量" :value="traceabilityData.summary.total_sales" />
          </el-col>
          <el-col :span="6" v-if="traceabilityData.summary.customers_count !== undefined">
            <el-statistic title="客户数量" :value="traceabilityData.summary.customers_count" />
          </el-col>
          <el-col :span="6" v-if="traceabilityData.summary.remaining_quantity !== undefined">
            <el-statistic title="剩余数量" :value="traceabilityData.summary.remaining_quantity" />
          </el-col>
        </el-row>
      </el-card>
    </div>

    <!-- 空状态 -->
    <EmptyState
      v-else-if="candidateBatches.length === 0"
      description="输入物料编码/名称（无需记忆批次号）或直接点击上方最近批次即可查询追溯"
      :image-size="200"
    />
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Refresh, Download } from '@element-plus/icons-vue'
import { qualityApi } from '@/api/quality'
import {
  getCommonStatusText,
  getCommonStatusColor,
  getProductionStatusText,
  getProductionStatusColor,
  getQualityStatusText,
  getQualityStatusColor,
  getWorkflowStatusText,
  getWorkflowStatusColor
} from '@/constants/systemConstants'
import dayjs from 'dayjs'
import { formatDateTime } from '@/utils/helpers/dateUtils'
const route = useRoute()

// 搜索表单
const searchForm = ref({
  materialCode: '',
  batchNumber: ''
})

// 加载状态
const loading = ref(false)

// 追溯数据
const traceabilityData = ref(null)
const hasData = computed(() => !!traceabilityData.value)

const latestBatches = ref([])
const batchOptions = ref([])
const batchOptionsLoading = ref(false)
const candidateBatches = ref([])

const normalizeBatchList = (response) => {
  if (!response) return []
  if (Array.isArray(response.data)) return response.data
  if (Array.isArray(response.data?.list)) return response.data.list
  return []
}

const fetchTraceableBatches = async (params = {}) => {
  const response = await qualityApi.traceability.getLatestBatches({ limit: 50, ...params })
  return normalizeBatchList(response)
}

const queryMaterialSuggestions = async (queryString, cb) => {
  try {
    const kw = String(queryString || '').trim()
    const list = await fetchTraceableBatches(kw ? { keyword: kw, limit: 40 } : { limit: 25 })
    const grouped = new Map()
    for (const row of list) {
      const code = row.materialCode
      if (!code) continue
      if (!grouped.has(code)) {
        grouped.set(code, {
          value: code,
          materialCode: code,
          materialName: row.materialName || '',
          specification: row.specification || '',
          latestBatch: row.batchNumber || '',
          batchCount: 0,
          batches: []
        })
      }
      const entry = grouped.get(code)
      entry.batchCount += 1
      entry.batches.push(row)
    }
    cb([...grouped.values()])
  } catch {
    cb([])
  }
}

const handleSelectMaterialSuggestion = (item) => {
  if (!item?.materialCode) return
  searchForm.value.materialCode = item.materialCode
  batchOptions.value = item.batches || []
  if (batchOptions.value.length === 1) {
    searchForm.value.batchNumber = batchOptions.value[0].batchNumber
    candidateBatches.value = []
    void handleSearch()
  } else {
    if (!batchOptions.value.some((b) => b.batchNumber === searchForm.value.batchNumber)) {
      searchForm.value.batchNumber = ''
    }
    traceabilityData.value = null
    candidateBatches.value = batchOptions.value
  }
}

const handleClearMaterial = () => {
  batchOptions.value = []
  candidateBatches.value = []
}

const ensureBatchOptionsLoaded = async () => {
  const code = String(searchForm.value.materialCode || '').trim()
  batchOptionsLoading.value = true
  try {
    let batches = []
    if (code) {
      batches = await fetchTraceableBatches({ materialCode: code, limit: 50 })
      if (batches.length === 0) {
        batches = await fetchTraceableBatches({ keyword: code, limit: 50 })
      }
    } else {
      batches = await fetchTraceableBatches({ limit: 25 })
    }
    batchOptions.value = batches
  } catch {
    batchOptions.value = []
  } finally {
    batchOptionsLoading.value = false
  }
}

const handleBatchSelectChange = (selectedBatch) => {
  if (!selectedBatch) return
  const matched = batchOptions.value.find((opt) => opt.batchNumber === selectedBatch)
  if (matched?.materialCode) {
    searchForm.value.materialCode = matched.materialCode
  }
  if (String(searchForm.value.materialCode || '').trim()) {
    void handleSearch()
  }
}

const selectCandidateBatch = (row) => {
  if (!row?.materialCode || !row?.batchNumber) return
  searchForm.value.materialCode = row.materialCode
  searchForm.value.batchNumber = row.batchNumber
  candidateBatches.value = []
  void handleSearch()
}

const executeUnifiedQuery = async (materialCode, batchNumber) => {
  const response = await qualityApi.traceability.getUnified({
    materialCode,
    batchNumber
  })
  const resultData = response.data
  if (resultData) {
    candidateBatches.value = []
    parseTraceabilityData(resultData)
    ElMessage.success(response._message || '追溯查询成功')
  } else {
    traceabilityData.value = null
    ElMessage.error(response._message || '未找到该批次的追溯信息，请检查是否存在或已被消耗。')
  }
}

// 查询追溯（支持：1. 编码+批次精确查询；2. 仅填物料编码/名称自动发现批次；3. 仅填批次号反查物料）
const handleSearch = async () => {
  const materialInput = String(searchForm.value.materialCode || '').trim()
  const batchInput = String(searchForm.value.batchNumber || '').trim()

  if (!materialInput && !batchInput) {
    ElMessage.warning('请输入物料编码/名称或批次号')
    return
  }

  loading.value = true
  try {
    // 场景1：未填写批次号（或未填写物料编码），自动检索匹配的批次
    if (!batchInput || !materialInput) {
      let matches = []
      if (materialInput && !batchInput) {
        matches = await fetchTraceableBatches({ materialCode: materialInput, limit: 50 })
        if (matches.length === 0) {
          matches = await fetchTraceableBatches({ keyword: materialInput, limit: 50 })
        }
      } else if (!materialInput && batchInput) {
        const kwMatches = await fetchTraceableBatches({ keyword: batchInput, limit: 50 })
        const exactBatch = kwMatches.filter((b) => b.batchNumber === batchInput)
        matches = exactBatch.length > 0 ? exactBatch : kwMatches
      }

      if (matches.length === 0) {
        traceabilityData.value = null
        candidateBatches.value = []
        ElMessage.warning(`未找到与「${materialInput || batchInput}」相关的批次流水记录`)
        return
      }

      batchOptions.value = matches
      if (matches.length === 1) {
        searchForm.value.materialCode = matches[0].materialCode
        searchForm.value.batchNumber = matches[0].batchNumber
        await executeUnifiedQuery(matches[0].materialCode, matches[0].batchNumber)
        return
      }

      traceabilityData.value = null
      candidateBatches.value = matches
      ElMessage.info(`找到 ${matches.length} 个关联批次，请点击对应批次查看完整追溯`)
      return
    }

    // 场景2：物料与批次号均已填写，直接查询（若用户输入的是物料名称而非编码，自动尝试解析为编码）
    try {
      await executeUnifiedQuery(materialInput, batchInput)
    } catch (directError) {
      if (directError?.response?.status === 404) {
        const fallbackMatches = await fetchTraceableBatches({ keyword: batchInput, limit: 20 })
        const matched = fallbackMatches.find(
          (b) =>
            b.batchNumber === batchInput &&
            (b.materialCode === materialInput ||
              String(b.materialName || '').includes(materialInput))
        )
        if (matched) {
          searchForm.value.materialCode = matched.materialCode
          await executeUnifiedQuery(matched.materialCode, matched.batchNumber)
          return
        }
      }
      throw directError
    }
  } catch (error) {
    traceabilityData.value = null
    ElMessage.error(`查询失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    loading.value = false
  }
}

// 解析追溯数据
const parseTraceabilityData = (data) => {
  // 判断是原材料还是成品
  // 如果有product_code或chain_no字段,说明是成品追溯链
  const isProduct = data.isProduct || data.productCode || data.chainNo || data.productBatch || data.product || data.type === 'product'

  if (isProduct) {
    // 成品追溯数据 - 来自getFullChain的返回

    // ✅ 优先使用后端返回的 production_materials（包含完整的采购日期和供应商信息）
    let rawMaterials = []

    if (data.productionMaterials && data.productionMaterials.length > 0) {
      // 使用新的完整原材料信息
      rawMaterials = data.productionMaterials.map(m => ({
        rawMaterialCode: m.rawMaterialCode,
        rawMaterialName: m.rawMaterialName,
        rawMaterialBatch: m.rawMaterialBatch || '-',
        supplierName: m.supplierName || '-',
        consumedQuantity: m.consumedQuantity || 0,
        specification: m.specification || '-',
        receiptDate: m.receiptDate || '-'
      }))
    } else if (data.steps) {
      // 备用：从steps中提取原材料消耗信息
      data.steps.forEach((step) => {
        // 🔥 只从 MATERIAL_ISSUE 步骤中提取原材料消耗信息
        if (step.stepType === 'MATERIAL_ISSUE' && step.materials && step.materials.length > 0) {
          step.materials.forEach(m => {
            rawMaterials.push({
              rawMaterialCode: m.materialCode,
              rawMaterialName: m.materialName,
              rawMaterialBatch: m.batchNumber || '-',
              supplierName: m.supplierName || '-',
              consumedQuantity: m.quantity || 0,
              specification: m.specification || '-',
              receiptDate: m.usageTime || '-'
            })
          })
        }
      })
    }

    // 如果没有从上述方式获取到原材料,则使用BOM组件作为备选
    if (rawMaterials.length === 0 && data.bomComponents) {
      data.bomComponents.forEach(comp => {
        rawMaterials.push({
          rawMaterialCode: comp.rawMaterialCode,
          rawMaterialName: comp.rawMaterialName,
          rawMaterialBatch: comp.rawMaterialBatch || '-',
          supplierName: comp.supplierName || '-',
          consumedQuantity: comp.quantity || 0,
          specification: comp.specification || '-',
          receiptDate: comp.purchaseDate || '-'
        })
      })
    }

    const productBatchInfo = data.batchInfo || data.productBatch || data.product || {}
    const salesSource = Array.isArray(data.salesRecords) ? data.salesRecords : []
    const salesSteps = salesSource.length > 0
      ? salesSource
      : (Array.isArray(data.steps) ? data.steps.filter(s => s.stepType === 'SALES_OUT') : [])

    traceabilityData.value = {
      type: 'product',
      batch_info: {
        materialCode: productBatchInfo.materialCode || data.productCode || searchForm.value.materialCode,
        materialName: productBatchInfo.materialName || data.productName || '-',
        batchNumber: productBatchInfo.batchNumber || data.batchNumber || data.productBatch || searchForm.value.batchNumber,
        specification: productBatchInfo.specification || data.productSpecs || '-',
        original_quantity: productBatchInfo.originalQuantity || data.inventoryInfo?.originalQuantity || 0,
        current_quantity: productBatchInfo.currentQuantity || data.inventoryInfo?.currentQuantity || 0,
        production_date: productBatchInfo.receiptDate || data.productionDate,
        status: data.status || 'active',
        unit: productBatchInfo.unit || data.inventoryInfo?.unit || '个'
      },
      steps: (data.steps || []).map(s => ({
        ...s,
        step_name: s.stepName || '-',
        startTime: s.startTime || s.createdAt
      })),
      raw_materials: rawMaterials,
      sales_records: salesSteps.map(s => ({
        outboundNo: s.outboundNo || s.referenceNo,
        customerName: s.customerName || s.remarks || '未知客户',
        allocatedQuantity: s.allocatedQuantity || 0,
        deliveryDate: s.salesCreatedAt || s.deliveryDate || s.startTime
      })),
      summary: {
        raw_material_batches: rawMaterials.length,
        total_sales: data.traceabilitySummary?.totalSales ?? salesSteps.reduce((sum, s) => sum + (Number(s.allocatedQuantity ?? s.quantity) || 0), 0),
        customers_count: data.traceabilitySummary?.customersCount ?? new Set(salesSteps.map(s => s.customerName || s.remarks)).size,
        remaining_quantity: data.traceabilitySummary?.remainingQuantity ?? productBatchInfo.currentQuantity ?? data.inventoryInfo?.currentQuantity ?? 0
      }
    }
  } else {
    // 原材料追溯数据 - 及正向追踪成品流向
    const batchInfo = data.batchInfo || data || {}

    // 整合出入库流水与成品组装追踪（Timeline展示）
    const combinedSteps = [];

    if (data.transactionHistory && data.transactionHistory.length > 0) {
       combinedSteps.push(...data.transactionHistory.map((t, index) => ({
          id: t.id || globalThis.crypto?.randomUUID?.() || `transaction_${t.referenceNo || index}`,
          step_name: t.transactionType === 'inbound' || t.transactionType === 'purchase_inbound' ? '采购入库' :
                     (t.transactionType === 'production_inbound' ? '生产入库' :
                     (t.transactionType === 'outbound' || t.transactionType === 'sales_outbound' ? '出库发料/销售' : '库存流转')),
          status: 'completed',
          referenceNo: t.referenceNo,
          quantity: t.quantity,
          unit: t.unit || batchInfo.unit,
          operator: t.operator,
          location: t.locationName,
          remarks: t.remark,
          startTime: t.createdAt,
          createdAt: t.createdAt
       })));
    }

    if (data.steps && data.steps.length > 0) {
       combinedSteps.push(...data.steps.map((s, index) => ({
          id: s.id || globalThis.crypto?.randomUUID?.() || `trace_step_${s.referenceNo || index}`,
          step_name: s.stepName || (s.stepType === 'SALES_OUT' ? '成品销售发货' : '装配为成品'),
          status: s.status || 'completed',
          referenceNo: s.referenceNo,
          quantity: s.quantity,
          unit: s.unit || batchInfo.unit,
          operator: s.operator || '系统追溯',
          location: s.location || [s.productName, s.productBatch ? `批次 ${s.productBatch}` : '', s.productSpecification ? `(${s.productSpecification})` : ''].filter(Boolean).join(' ') || '-',
          remarks: s.remarks,
          startTime: s.startTime || s.createdAt,
          createdAt: s.createdAt || s.startTime
       })));
    }

    // 按时间升序排序
    combinedSteps.sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());

    // 扩展销售去向记录(卡片表格)
    let salesRecords = [];
    if (data.steps && data.steps.length > 0) {
      salesRecords = data.steps.filter(s => s.stepType === 'SALES_OUT').map(s => ({
         outboundNo: s.referenceNo,
         customerName: s.remarks,
         allocatedQuantity: s.quantity,
         deliveryDate: s.createdAt || s.startTime,
         productName: s.productName,
         productCode: s.productCode,
         productBatch: s.productBatch,
         productSpecification: s.productSpecification
      }));
    }
    if (data.transactionHistory && data.transactionHistory.length > 0) {
      const transactionSales = data.transactionHistory
        .filter(t => t.transactionType === 'sales_outbound')
        .map(t => {
          const customerMatch = String(t.remark || '').match(/客户[:：]\s*(.+)$/)
          return {
            outboundNo: t.referenceNo,
            customerName: customerMatch?.[1] || t.remark || '未知客户',
            allocatedQuantity: Math.abs(Number(t.quantity) || 0),
            deliveryDate: t.createdAt,
            productName: batchInfo.materialName,
            productCode: batchInfo.materialCode,
            productSpecification: batchInfo.specification
          }
        })
      const existingKeys = new Set(salesRecords.map(s => `${s.outboundNo || ''}_${s.customerName || ''}`))
      transactionSales.forEach(record => {
        const key = `${record.outboundNo || ''}_${record.customerName || ''}`
        if (!existingKeys.has(key)) {
          salesRecords.push(record)
        }
      })
    }

    traceabilityData.value = {
      type: 'material',
      batch_info: {
        materialCode: batchInfo.materialCode || searchForm.value.materialCode || '-',
        materialName: batchInfo.materialName || '-',
        batchNumber: batchInfo.batchNumber || searchForm.value.batchNumber || '-',
        specification: batchInfo.specification || '-',
        original_quantity: batchInfo.originalQuantity || 0,
        current_quantity: batchInfo.currentQuantity || 0,
        receipt_date: batchInfo.receiptDate || '-',
        supplierName: batchInfo.supplierName || '',
        status: batchInfo.status || 'active',
        unit: batchInfo.unit || '个'
      },
      steps: combinedSteps,
      sales_records: salesRecords,
      bom_components: data.bomComponents || [],
      summary: salesRecords.length > 0 ? {
        total_sales: salesRecords.reduce((sum, s) => sum + (Number(s.allocatedQuantity) || 0), 0),
        customers_count: new Set(salesRecords.map(s => s.customerName)).size
      } : null
    }
  }

}

// 跳转到指定物料+批次的追溯页面
const navigateToTrace = (materialCode, batchNumber) => {
  if (!materialCode || !batchNumber) return
  searchForm.value.materialCode = materialCode
  searchForm.value.batchNumber = batchNumber
  handleSearch()
}

// 重置搜索
const resetSearch = () => {
  searchForm.value.materialCode = ''
  searchForm.value.batchNumber = ''
  batchOptions.value = []
  candidateBatches.value = []
  traceabilityData.value = null
}

const loadLatestBatch = (batch) => {
  searchForm.value.materialCode = batch.materialCode
  searchForm.value.batchNumber = batch.batchNumber
  candidateBatches.value = []
  handleSearch()
}

// 获取最新批次
const loadLatestBatches = async ({ silent = false } = {}) => {
  try {
    const response = await qualityApi.traceability.getLatestBatches({ limit: 8 })
    const batches = normalizeBatchList(response)
    if (batches.length) {
      latestBatches.value = batches.map((batch, index) => ({
        id: index + 1,
        label: batch.materialName
          ? `${batch.materialCode} (${batch.materialName}) - ${batch.batchNumber}`
          : `${batch.materialCode} - ${batch.batchNumber}`,
        materialCode: batch.materialCode,
        batchNumber: batch.batchNumber
      }))
      if (!silent) {
        ElMessage.success('已加载最新批次')
      }
    }
  } catch {
    latestBatches.value = []
    if (!silent) {
      ElMessage.error('获取最新批次失败')
    }
  }
}

// 导出报告
const exportReport = async () => {
  if (!traceabilityData.value) {
    ElMessage.warning('请先查询追溯信息')
    return
  }
  if (!searchForm.value.batchNumber) {
    ElMessage.warning('请输入批次号')
    return
  }

  try {
    const response = await qualityApi.traceability.exportReport({
      materialCode: searchForm.value.materialCode,
      batchNumber: searchForm.value.batchNumber,
      direction: traceabilityData.value.type === 'product' ? 'backward' : 'forward'
    })

    const blob = response.data
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `追溯报告_${searchForm.value.materialCode}_${searchForm.value.batchNumber}_${dayjs().format('YYYYMMDDHHmmss')}.xlsx`
    link.click()
    window.URL.revokeObjectURL(url)

    ElMessage.success('报告导出成功')
  } catch {
    ElMessage.error('导出报告失败')
  }
}

// 格式化日期时间
// formatDateTime: 使用公共实现


// 获取数量样式
const getQuantityClass = (quantity) => {
  const qty = Number(quantity) || 0
  if (qty === 0) return 'quantity-zero'
  if (qty < 10) return 'quantity-low'
  return 'quantity-normal'
}

// 获取批次追溯状态类型与文本（优先消费领域状态字典）
const resolveTraceStatusText = (status) => {
  if (!status) return ''
  const common = getCommonStatusText(status)
  if (common && common !== status) return common
  const prod = getProductionStatusText(status)
  if (prod && prod !== status) return prod
  const qual = getQualityStatusText(status)
  if (qual && qual !== status) return qual
  return getWorkflowStatusText(status)
}

const resolveTraceStatusColor = (status) => {
  if (!status) return 'info'
  const common = getCommonStatusText(status)
  if (common && common !== status) return getCommonStatusColor(status)
  const prod = getProductionStatusText(status)
  if (prod && prod !== status) return getProductionStatusColor(status)
  const qual = getQualityStatusText(status)
  if (qual && qual !== status) return getQualityStatusColor(status)
  return getWorkflowStatusColor(status)
}

const getStatusType = (status) => resolveTraceStatusColor(status)
const getStatusText = (status) => resolveTraceStatusText(status)
const getStepStatusType = (status) => resolveTraceStatusColor(status)
const getStepStatusText = (status) => resolveTraceStatusText(status)

// 监听路由参数变化实现自动查询（支持带批次号直接查，或仅带物料编码自动匹配批次）
watch(
  () => route.query,
  (query) => {
    if (query.materialCode || query.batchNumber) {
      searchForm.value.materialCode = query.materialCode || ''
      searchForm.value.batchNumber = query.batchNumber || ''
      setTimeout(() => {
        handleSearch()
      }, 100)
    }
  },
  { immediate: true }
)

onMounted(() => {
  void loadLatestBatches({ silent: true })
})
</script>

<style scoped>
.unified-traceability {
  padding: 20px;
}

.page-header {
  margin-bottom: 20px;
}

.page-header h2 {
  margin: 0 0 10px 0;
  color: var(--color-text-primary);
}

.page-header p {
  margin: 0;
  color: var(--color-text-regular);
  font-size: 14px;
}

.search-card {
  margin-bottom: 20px;
}

.search-section {
  padding: 10px 0;
}

.test-cases {
  padding: 10px;
  background: var(--color-bg-hover);
  border-radius: var(--radius-sm);
}

.trace-material-input {
  width: 280px;
}

.trace-batch-select {
  width: 280px;
}

.trace-suggestion-item {
  padding: 4px 0;
  line-height: 1.4;
}

.trace-suggestion-main {
  display: flex;
  align-items: center;
  gap: 6px;
}

.trace-suggestion-name {
  color: var(--color-text-regular);
}

.trace-suggestion-sub {
  font-size: 12px;
}

.trace-batch-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.quantity-zero {
  color: var(--color-danger);
  font-weight: bold;
}

.quantity-low {
  color: var(--color-warning);
  font-weight: bold;
}

.quantity-normal {
  color: var(--color-success);
  font-weight: bold;
}

.batch-info-card :deep(.el-descriptions__label) {
  font-weight: 500;
}

.traceability-results {
  animation: fadeIn 0.3s;
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
