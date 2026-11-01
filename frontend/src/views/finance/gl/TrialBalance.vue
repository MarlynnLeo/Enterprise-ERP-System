<template>
  <div class="module-page trial-balance-page">
    <PageHeader title="试算平衡" subtitle="按会计期间核对总账科目的借贷发生额与余额">
      <template #actions>
<el-button v-permission="'finance:reports:view'" :disabled="!tableData.length" @click="exportData">
          <el-icon><Download /></el-icon>
          导出
        </el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard
      :model="filters"
      :loading="loading"
      @search="fetchData"
      @reset="resetFilters"
    >
      <template #basic>
        <el-form-item label="会计期间">
          <el-select
            v-model="filters.period_id"
            placeholder="选择会计期间"
            clearable
            filterable
            style="width: 220px"
          >
            <el-option
              v-for="item in periods"
              :key="item.id"
              :label="item.periodName"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card">
      <el-alert
        v-if="summary"
        :title="summary.isBalanced ? '试算平衡：借贷平衡' : '试算不平衡：请检查凭证数据'"
        :type="summary.isBalanced ? 'success' : 'error'"
        :closable="false"
        show-icon
        class="mb-4"
      />
      <el-alert
        v-if="hasOpeningAdjustments"
        title="本期启用的期初余额单独列示，不计入凭证发生额；期末余额包含该启用金额。"
        type="info"
        :closable="false"
        show-icon
        class="mb-4"
      />

      <div class="table-container">
        <el-table
          v-loading="loading"
          :data="tableData"
          border
          class="w-full"
          show-summary
          :summary-method="getSummaries"
          height="max(260px, calc(100vh - 400px))"
        >
          <el-table-column type="selection" width="45" fixed="left" />
          <template #empty>
            <EmptyState description="暂无数据" />
          </template>
          <el-table-column prop="accountCode" label="科目编码" width="120" sortable />
          <el-table-column prop="accountName" label="科目名称" min-width="180" />
          <el-table-column prop="accountType" label="科目类型" width="100" />
          <el-table-column prop="isDebit" label="余额方向" width="100">
            <template #default="{ row }">
              <el-tag :type="row.isDebit ? 'success' : 'warning'" size="small">
                {{ row.isDebit ? '借' : '贷' }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column label="期初余额">
            <el-table-column prop="openingDebitAmount" label="借方" width="150">
              <template #default="{ row }">
                {{ formatAmountOrEmpty(row.openingDebitAmount) }}
              </template>
            </el-table-column>
            <el-table-column prop="openingCreditAmount" label="贷方" width="150">
              <template #default="{ row }">
                {{ formatAmountOrEmpty(row.openingCreditAmount) }}
              </template>
            </el-table-column>
          </el-table-column>

          <el-table-column v-if="hasOpeningAdjustments" label="本期启用期初余额">
            <el-table-column prop="openingAdjustmentDebit" label="借方" width="150">
              <template #default="{ row }">{{ formatAmountOrEmpty(row.openingAdjustmentDebit) }}</template>
            </el-table-column>
            <el-table-column prop="openingAdjustmentCredit" label="贷方" width="150">
              <template #default="{ row }">{{ formatAmountOrEmpty(row.openingAdjustmentCredit) }}</template>
            </el-table-column>
          </el-table-column>

          <el-table-column label="本期发生额">
            <el-table-column prop="totalDebit" label="借方" width="150">
              <template #default="{ row }">
                {{ formatMoney(row.totalDebit) }}
              </template>
            </el-table-column>
            <el-table-column prop="totalCredit" label="贷方" width="150">
              <template #default="{ row }">
                {{ formatMoney(row.totalCredit) }}
              </template>
            </el-table-column>
          </el-table-column>

          <el-table-column label="期末余额">
            <el-table-column prop="debitBalance" label="借方" width="150">
              <template #default="{ row }">
                <span :class="{ 'text-muted': Number(row.debitBalance) === 0 }">
                  {{ formatMoney(row.debitBalance) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="creditBalance" label="贷方" width="150">
              <template #default="{ row }">
                <span :class="{ 'text-muted': Number(row.creditBalance) === 0 }">
                  {{ formatMoney(row.creditBalance) }}
                </span>
              </template>
            </el-table-column>
          </el-table-column>
        </el-table>
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Download } from '@element-plus/icons-vue'
import { financeApi } from '@/api'
import { formatCurrency, formatLocalDate } from '@/utils/format'
import { loadExcelJS } from '@/utils/lazyVendors'
import { parseDataObject } from '@/utils/responseParser'

const loading = ref(false)
const tableData = ref([])
const periods = ref([])
const filters = ref({ period_id: '' })
const summary = ref(null)
const loadedPeriod = ref(null)
let querySequence = 0
const hasOpeningAdjustments = computed(() => tableData.value.some(row =>
  row.openingAdjustmentDebit > 0 || row.openingAdjustmentCredit > 0
))

const toNumber = value => Number.parseFloat(value) || 0
const formatMoney = value => formatCurrency(value, '¥')
const formatAmountOrEmpty = value => (Math.abs(toNumber(value)) > 0.001 ? formatMoney(value) : '')

const normalizeTrialBalanceRows = rows => rows
  .map(row => {
    const openingBalance = toNumber(row.openingBalance)
    const openingDebit = row.isDebit ? openingBalance : -openingBalance

    return {
      ...row,
      openingDebitAmount: openingDebit > 0 ? openingDebit : 0,
      openingCreditAmount: openingDebit < 0 ? Math.abs(openingDebit) : 0,
      openingAdjustmentDebit: toNumber(row.openingAdjustmentDebit),
      openingAdjustmentCredit: toNumber(row.openingAdjustmentCredit),
      totalDebit: toNumber(row.totalDebit),
      totalCredit: toNumber(row.totalCredit),
      debitBalance: toNumber(row.debitBalance),
      creditBalance: toNumber(row.creditBalance)
    }
  })
  .filter(row => {
    const values = [
      row.openingDebitAmount,
      row.openingCreditAmount,
      row.openingAdjustmentDebit,
      row.openingAdjustmentCredit,
      row.totalDebit,
      row.totalCredit,
      row.debitBalance,
      row.creditBalance
    ]
    return values.some(value => Math.abs(value) > 0.001)
  })

const periodLabel = (period) => period?.periodName || period?.period_name || ''

const periodDate = (period, camel, snake) => {
  const value = period?.[camel] ?? period?.[snake]
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const selectDefaultPeriod = () => {
  const list = periods.value
  if (!list.length) return null

  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  const nameHints = [`${year}年${String(month).padStart(2, '0')}月`, `${year}年${month}月`]

  const currentMonth = list.find((period) => {
    const start = periodDate(period, 'startDate', 'start_date')
    if (start && start.getFullYear() === year && start.getMonth() + 1 === month) {
      return true
    }
    const label = periodLabel(period)
    return nameHints.some((hint) => label.includes(hint))
  })
  if (currentMonth) return currentMonth

  return list.find((period) => {
    const start = periodDate(period, 'startDate', 'start_date')
    const end = periodDate(period, 'endDate', 'end_date')
    return start && end && now >= start && now <= end
  }) || list[0]
}

const fetchPeriods = async () => {
  try {
    const res = await financeApi.periods.getList()
    const data = parseDataObject(res, { enableLog: false }) || {}
    periods.value = data.periods || data.list || []

    const defaultPeriod = selectDefaultPeriod()
    if (defaultPeriod) {
      filters.value.period_id = defaultPeriod.id
      await fetchData()
    }
  } catch (error) {
    console.error('获取会计期间失败:', error)
    ElMessage.error(getApiErrorMessage(error, '获取会计期间失败'))
  }
}

const fetchData = async () => {
  if (!filters.value.period_id) return

  const sequence = ++querySequence
  const periodId = filters.value.period_id
  const period = periods.value.find(item => String(item.id) === String(periodId))
  loading.value = true
  try {
    const res = await financeApi.reports.getTrialBalance({ period_id: periodId })
    if (sequence !== querySequence) return
    const data = parseDataObject(res, { enableLog: false }) || {}

    tableData.value = normalizeTrialBalanceRows(data.trialBalance || data.list || [])
    loadedPeriod.value = period ? { ...period } : null
    summary.value = {
      ...(data.summary || {}),
      isBalanced: Boolean(data.isBalanced)
    }
  } catch (error) {
    if (sequence !== querySequence) return
    console.error('获取试算平衡失败:', error)
    ElMessage.error(getApiErrorMessage(error, '获取数据失败'))
  } finally {
    if (sequence === querySequence) loading.value = false
  }
}

const resetFilters = () => {
  querySequence++
  loading.value = false
  filters.value.period_id = ''
  tableData.value = []
  summary.value = null
  loadedPeriod.value = null
}

onBeforeUnmount(() => { querySequence++ })

const sumBy = (data, property) => data.reduce((total, row) => total + toNumber(row[property]), 0)

const getSummaries = ({ columns, data }) => {
  const sums = []

  columns.forEach((column, index) => {
    if (index === 0) {
      sums[index] = '合计'
      return
    }

    const totalFields = [
      'openingDebitAmount',
      'openingCreditAmount',
      'openingAdjustmentDebit',
      'openingAdjustmentCredit',
      'totalDebit',
      'totalCredit',
      'debitBalance',
      'creditBalance'
    ]

    sums[index] = totalFields.includes(column.property) ? formatMoney(sumBy(data, column.property)) : ''
  })

  return sums
}

const exportData = async () => {
  if (!tableData.value.length) {
    ElMessage.warning('暂无数据可导出')
    return
  }

  const exportRows = tableData.value.map(row => ({ ...row }))
  const includeAdjustments = hasOpeningAdjustments.value
  const periodName = periodLabel(loadedPeriod.value) || '未指定期间'
  try {
    const ExcelJS = await loadExcelJS()
    const workbook = new ExcelJS.Workbook()
    const worksheet = workbook.addWorksheet('试算平衡')
    worksheet.mergeCells(includeAdjustments ? 'A1:L1' : 'A1:J1')
    const titleCell = worksheet.getCell('A1')
    titleCell.value = `试算平衡（${periodName}）`
    titleCell.font = { size: 16, bold: true }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }

    worksheet.addRow([
      '科目编码',
      '科目名称',
      '科目类型',
      '余额方向',
      '期初借方',
      '期初贷方',
      ...(includeAdjustments ? ['本期启用借方', '本期启用贷方'] : []),
      '本期借方',
      '本期贷方',
      '期末借方',
      '期末贷方'
    ])

    exportRows.forEach(row => {
      worksheet.addRow([
        row.accountCode,
        row.accountName,
        row.accountType,
        row.isDebit ? '借' : '贷',
        row.openingDebitAmount || '',
        row.openingCreditAmount || '',
        ...(includeAdjustments ? [row.openingAdjustmentDebit || '', row.openingAdjustmentCredit || ''] : []),
        row.totalDebit || '',
        row.totalCredit || '',
        row.debitBalance || '',
        row.creditBalance || ''
      ])
    })

    worksheet.addRow([
      '合计',
      '',
      '',
      '',
      sumBy(exportRows, 'openingDebitAmount'),
      sumBy(exportRows, 'openingCreditAmount'),
      ...(includeAdjustments ? [sumBy(exportRows, 'openingAdjustmentDebit'), sumBy(exportRows, 'openingAdjustmentCredit')] : []),
      sumBy(exportRows, 'totalDebit'),
      sumBy(exportRows, 'totalCredit'),
      sumBy(exportRows, 'debitBalance'),
      sumBy(exportRows, 'creditBalance')
    ])

    worksheet.columns.forEach((column, index) => {
      column.width = index === 1 ? 24 : 14
    })
    worksheet.eachRow(row => {
      row.eachCell(cell => {
        cell.border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' }
        }
      })
    })

    const buffer = await workbook.xlsx.writeBuffer()
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const url = window.URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `试算平衡_${periodName}_${formatLocalDate(new Date())}.xlsx`
    link.click()
    window.URL.revokeObjectURL(url)

    ElMessage.success('导出成功')
  } catch (error) {
    console.error('导出失败:', error)
    ElMessage.error('导出失败: ' + (getApiErrorMessage(error, '未知错误')))
  }
}

onMounted(() => {
  fetchPeriods()
})
</script>

<style scoped>
/* 根节点交给 .module-page（padding:0 + data-card 间距），勿再套 app-container */
.table-container {
  width: 100%;
}

.text-muted {
  color: var(--color-text-secondary);
}
</style>
