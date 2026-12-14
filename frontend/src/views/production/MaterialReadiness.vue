<template>
  <div class="module-page page-container">
    <PageHeader title="物料齐套检查" subtitle="检查生产任务所需 BOM 物料的库存充足情况" />

    <FinanceQueryCard
      search-label="检查齐套"
      :search-loading="loading"
      @search="checkReadiness"
      @reset="resetReadiness"
    >
      <template #basic>
        <el-form-item label="生产任务">
          <el-select
            v-model="taskId"
            filterable
            remote
            clearable
            reserve-keyword
            placeholder="输入任务编号或产品名称搜索"
            :remote-method="searchTasks"
            :loading="searchingTasks"
            class="form-control-lg"
          >
            <el-option
              v-for="task in taskOptions"
              :key="task.id"
              :label="`${task.code} - ${task.productName || '未知产品'}`"
              :value="task.id"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card">
      <template v-if="result">
        <el-alert
          :title="result.ready ? '物料齐套 — 可以开始生产' : (result.totalItems === 0 && result.message ? result.message : `存在缺料 — ${result.shortageItems} 种物料不足`)"
          :type="result.ready ? 'success' : 'warning'"
          :closable="false"
          show-icon
          class="mb-md"
        />

        <el-descriptions :column="3" border size="small" class="mb-md">
          <el-descriptions-item label="任务编号">{{ result.taskCode }}</el-descriptions-item>
          <el-descriptions-item label="计划数量">{{ result.taskQuantity }}</el-descriptions-item>
          <el-descriptions-item label="BOM 物料数">{{ result.totalItems }}</el-descriptions-item>
        </el-descriptions>

        <el-table class="journal-table" :data="result.details" border stripe>
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="materialCode" label="物料编码" width="140" />
          <el-table-column prop="materialName" label="物料名称" min-width="180" />
          <el-table-column prop="unit" label="单位" width="60" align="center" />
          <el-table-column prop="unitQuantity" label="BOM 单位用量" width="120" align="right" />
          <el-table-column prop="requiredQty" label="需求量" width="100" align="right">
            <template #default="{ row }">{{ row.requiredQty.toFixed(2) }}</template>
          </el-table-column>
          <el-table-column prop="availableQty" label="库存量" width="100" align="right">
            <template #default="{ row }">{{ row.availableQty.toFixed(2) }}</template>
          </el-table-column>
          <el-table-column prop="shortageQty" label="缺料量" width="100" align="right">
            <template #default="{ row }">
              <span class="font-weight-600" :class="row.shortageQty > 0 ? 'text-danger' : 'text-success'">
                {{ row.shortageQty.toFixed(2) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="purchasingQty" label="采购中" width="100" align="right">
            <template #default="{ row }">
              <span :class="Number(row.purchasingQty) > 0 ? 'font-weight-600' : 'text-muted'">
                {{ Number(row.purchasingQty || 0).toFixed(2) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="isReady" label="状态" width="80" align="center">
            <template #default="{ row }">
              <el-tag :type="row.isReady ? 'success' : 'danger'" size="small">{{ row.isReady ? '充足' : '缺料' }}</el-tag>
            </template>
          </el-table-column>
        </el-table>
      </template>

      <EmptyState v-if="!result && !loading" description="选择生产任务开始检查" />
    </el-card>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { productionAssistApi } from '@/api/productionAssist'
import { productionApi } from '@/api'
import { parseListData } from '@/utils/responseParser'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'

const taskId = ref('')
const loading = ref(false)
const searchingTasks = ref(false)
const taskOptions = ref([])
const result = ref(null)

let taskSearchSeq = 0
const executeTaskSearch = async (keyword = '') => {
  const seq = ++taskSearchSeq
  searchingTasks.value = true
  try {
    const res = await productionApi.getProductionTasks({
      keyword: String(keyword || '').trim() || undefined,
      page: 1,
      pageSize: 50
    }, { headers: { 'X-Data-Year': 'all' } })
    if (seq === taskSearchSeq) taskOptions.value = parseListData(res, { enableLog: false })
  } catch {
    if (seq === taskSearchSeq) taskOptions.value = []
  } finally {
    if (seq === taskSearchSeq) searchingTasks.value = false
  }
}
const searchTasks = createDebouncedRemoteSearch(executeTaskSearch)

onMounted(() => { void executeTaskSearch('') })

const resetReadiness = () => {
  taskId.value = ''
  result.value = null
  void executeTaskSearch('')
}

const checkReadiness = async () => {
  if (!taskId.value) return ElMessage.warning('请选择生产任务')
  loading.value = true
  result.value = null
  try {
    const res = await productionAssistApi.checkReadiness(taskId.value)
    result.value = res.data || res
  } catch (err) {
    ElMessage.error(getApiErrorMessage(err, '检查失败'))
  } finally {
    loading.value = false
  }
}
</script>
