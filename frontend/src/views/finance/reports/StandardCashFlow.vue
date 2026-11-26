<!--
/**
 * StandardCashFlow.vue
 * @description 标准现金流量表（间接法）
 * @date 2026-01-31
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page report-container">
    <PageHeader title="现金流量表（间接法）" subtitle="经营活动间接法 · 期末现金与总账勾稽">
      <template #actions>
<el-button type="primary" :loading="loading" @click="generateReport" v-permission="'finance:reports:standard-cash-flow:view'">生成报表</el-button>
          <el-button v-permission="'finance:reports:standard-cash-flow:view'" @click="printReport" :loading="printing" :disabled="loading || !reportData.items?.length">打印报表</el-button>
          <el-button v-permission="'finance:reports:standard-cash-flow:view'" @click="exportExcel" :loading="exporting" :disabled="loading || !reportData.items?.length">导出Excel</el-button>
      </template>
    </PageHeader>

    <!-- 查询条件区域 -->
    <FinanceQueryCard
      :model="queryParams"
      :expanded="showAdvancedSearch"
      :loading="loading"
      :search-loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="generateReport"
      @reset="resetQuery"
    >
      <template #basic>
        <el-form-item label="开始日期" required>
          <el-date-picker
            v-model="queryParams.startDate"
            type="date"
            placeholder="选择开始日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"

          ></el-date-picker>
        </el-form-item>
        <el-form-item label="结束日期" required>
          <el-date-picker
            v-model="queryParams.endDate"
            type="date"
            placeholder="选择结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"

          ></el-date-picker>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="单位">
          <el-select v-model="queryParams.unit" placeholder="选择金额单位">
            <el-option label="元" :value="1"></el-option>
            <el-option label="千元" :value="1000"></el-option>
            <el-option label="万元" :value="10000"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <CashFlowReconciliationNotice :summary="reportData.summary" :unit-text="unitText" />

    <!-- 报表统计摘要 -->
    <div class="statistics-row" v-if="reportData.summary">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :class="{'positive': reportData.summary.operatingCashFlow > 0, 'negative': reportData.summary.operatingCashFlow < 0}">
          {{ formatAmount(reportData.summary.operatingCashFlow) }}
        </div>
        <div class="stat-label">经营活动现金流（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :class="{'positive': reportData.summary.investingCashFlow > 0, 'negative': reportData.summary.investingCashFlow < 0}">
          {{ formatAmount(reportData.summary.investingCashFlow) }}
        </div>
        <div class="stat-label">投资活动现金流（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :class="{'positive': reportData.summary.financingCashFlow > 0, 'negative': reportData.summary.financingCashFlow < 0}">
          {{ formatAmount(reportData.summary.financingCashFlow) }}
        </div>
        <div class="stat-label">筹资活动现金流（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :class="{'positive': reportData.summary.netCashIncrease > 0, 'negative': reportData.summary.netCashIncrease < 0}">
          {{ formatAmount(reportData.summary.netCashIncrease) }}
        </div>
        <div class="stat-label">现金净增加额（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatAmount(reportData.summary.endingCash) }}</div>
        <div class="stat-label">期末现金余额（{{ unitText }}）</div>
      </el-card>
    </div>

    <!-- 报表区域 -->
    <el-card class="data-card" v-loading="loading">
      <!-- 报表标题 -->
      <div class="report-header" v-if="reportData.items?.length">
        <div class="company-name">{{ companyName }}</div>
        <div class="report-title">现金流量表（间接法）</div>
        <div class="report-period">{{ formatReportPeriod() }}</div>
        <div class="report-unit">单位：{{ unitText }}</div>
      </div>

      <!-- 报表主体 -->
      <div class="report-body" v-if="reportData.items?.length">
        <table class="cash-flow-table">
          <caption v-if="selectionCount">
            <NativeTableSelectionSummary :count="selectionCount" @clear="clearSelection" />
          </caption>
          <thead>
            <tr>
              <NativeTableSelectionCell
                header
                :model-value="allSelected"
                :indeterminate="indeterminate"
                label="全选当前报表行"
                @update:model-value="toggleAllSelection"
              />
              <th class="row-num-column">行次</th>
              <th class="item-column">项目</th>
              <th class="amount-column">本期金额</th>
              <th class="amount-column" v-if="hasCompareData">上期金额</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="item in reportData.items"
              :key="item.id"
              :class="{
                'header-row': item.isHeader,
                'total-row': item.isTotal,
                'detail-row': item.level === 1
              }"
            >
              <NativeTableSelectionCell
                :model-value="isRowSelected(item)"
                :label="'选择报表行 ' + item.name"
                @update:model-value="toggleRowSelection(item, $event)"
              />
              <td class="row-num">{{ item.rowNum }}</td>
              <td class="item-name" :class="{'indent': item.level === 1}">{{ item.name }}</td>
              <td class="amount-cell" :class="{'negative': item.amount < 0}">
                {{ formatAmount(item.amount) }}
              </td>
              <td class="amount-cell" v-if="hasCompareData" :class="{'negative': item.compareAmount < 0}">
                {{ formatAmount(item.compareAmount) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 空状态 -->
      <EmptyState v-if="!loading && !reportData.items?.length" description="暂无数据，请选择日期范围后生成报表" />
    </el-card>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ReportHelper } from '@/utils/commonHelpers'
import CashFlowReconciliationNotice from './CashFlowReconciliationNotice.vue'
import { formatLocalDate } from '@/utils/format'
import { financeApi } from '@/api'
import printService from '@/services/printService'
import { loadExcelJS } from '@/utils/lazyVendors'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useGeneratedReport, formatReportAmount as formatAmount, validReportRange, downloadReportWorkbook } from './useGeneratedReport'
import NativeTableSelectionCell from '@/components/common/NativeTableSelectionCell.vue'
import NativeTableSelectionSummary from '@/components/common/NativeTableSelectionSummary.vue'
import { useNativeTableSelection } from '@/composables/useNativeTableSelection'

const defaultQuery = () => ({ startDate: formatLocalDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), endDate: formatLocalDate(new Date()), unit: 1 })
const queryParams = reactive(defaultQuery())
const showAdvancedSearch = ref(false)
const companyName = ref('')
const { reportData, reportQuery, loading, printing, exporting, clearReport, loadReport, withSnapshot, isActive } = useGeneratedReport(() => ({}))
const {
  selectionCount, isRowSelected, allSelected, indeterminate,
  toggleRowSelection, toggleAllSelection, clearSelection
} = useNativeTableSelection(() => reportData.value.items || [])
const unitText = computed(() => ReportHelper.getUnitText(reportQuery.value.unit))
const hasCompareData = computed(() => reportData.value.items?.some(item => item.compareAmount != null))
const generateReport = async () => {
  if (!validReportRange(queryParams.startDate, queryParams.endDate)) {
    ElMessage.warning('请选择有效的报表期间，开始日期不能晚于结束日期')
    return
  }
  try {
    const accepted = await loadReport(queryParams, params => financeApi.reports.getStandardCashFlow(params), data => {
      if (!Array.isArray(data?.items) || !data?.summary) throw new Error('现金流量表数据不完整')
      return data
    })
    if (accepted) {
      if (reportData.value.items.length) ElMessage.success('现金流量表（间接法）生成成功')
      else ElMessage.warning('未查询到数据，请检查日期范围')
    }
  } catch (error) {
    console.error('生成报表失败:', error)
    ElMessage.error('生成报表失败: ' + getApiErrorMessage(error, '未知错误'))
  }
}
const resetQuery = () => { clearReport(); Object.assign(queryParams, defaultQuery()) }
const formatReportPeriod = (query = reportQuery.value) => query.startDate && query.endDate ? `${query.startDate} 至 ${query.endDate}` : ''
const printReport = async () => {
  if (loading.value || !reportData.value.items?.length) return
  try {
    await withSnapshot('print', async ({ data, query }) => {
      const hasCompare = data.items.some(item => item.compareAmount != null)
      const html = await printService.generateByDefaultTemplate('finance', 'standard_cash_flow', {
        report_period: formatReportPeriod(query), unit_text: ReportHelper.getUnitText(query.unit),
        operating_cash_flow: formatAmount(data.summary.operatingCashFlow), investing_cash_flow: formatAmount(data.summary.investingCashFlow),
        financing_cash_flow: formatAmount(data.summary.financingCashFlow), net_cash_increase: formatAmount(data.summary.netCashIncrease), ending_cash: formatAmount(data.summary.endingCash),
        print_time: new Date().toLocaleString(),
        items: data.items.map((item, index) => ({ index: index + 1, row_num: item.rowNum || '', name: item.name || '', amount: formatAmount(item.amount), compare_amount: hasCompare ? formatAmount(item.compareAmount) : '' }))
      })
      if (isActive()) { printService.previewDocument(html); ElMessage.success('打印预览已打开') }
    })
  } catch (error) {
    console.error('打印现金流量表（间接法）失败:', error)
    if (isActive()) ElMessage.error('打印现金流量表（间接法）失败')
  }
}
const exportExcel = async () => {
  if (loading.value || !reportData.value.items?.length) return
  const company = companyName.value
  try {
    await withSnapshot('export', async ({ data, query }) => {
      const ExcelJS = await loadExcelJS()
      if (!isActive()) return
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('现金流量表（间接法）')
      const hasCompare = data.items.some(item => item.compareAmount != null)
      worksheet.columns = [{ key: 'rowNum', width: 8 }, { key: 'name', width: 50 }, { key: 'amount', width: 18 }, ...(hasCompare ? [{ key: 'compareAmount', width: 18 }] : [])]
      worksheet.addRow([company])
      worksheet.addRow(['现金流量表（间接法）'])
      worksheet.addRow([`报表期间：${formatReportPeriod(query)}`])
      worksheet.addRow([`单位：${ReportHelper.getUnitText(query.unit)}`])
      for (let row = 1; row <= 4; row++) {
        worksheet.mergeCells(`A${row}:${hasCompare ? 'D' : 'C'}${row}`)
        worksheet.getRow(row).alignment = { horizontal: 'center' }
      }
      worksheet.getRow(1).font = { bold: true, size: 16 }
      worksheet.getRow(2).font = { bold: true, size: 14 }
      worksheet.addRow([])
      worksheet.addRow(hasCompare ? ['行次', '项目', '本期金额', '上期金额'] : ['行次', '项目', '本期金额'])
      data.items.forEach(item => {
        const values = { rowNum: item.rowNum, name: item.name, amount: item.amount }
        if (hasCompare) values.compareAmount = item.compareAmount
        const row = worksheet.addRow(values)
        if (item.isHeader || item.isTotal) row.font = { bold: true }
        if (item.level === 1) row.getCell('name').alignment = { indent: 2 }
      })
      await downloadReportWorkbook(workbook, `现金流量表（间接法）_${query.startDate}_${query.endDate}.xlsx`, isActive)
      if (isActive()) ElMessage.success('导出成功')
    })
  } catch (error) {
    console.error('导出失败:', error)
    if (isActive()) ElMessage.error('导出失败')
  }
}
onMounted(() => {
  void printService.getCompanyInfo()
    .then(info => { if (isActive()) companyName.value = info.company_name || '' })
    .catch(() => { if (isActive()) companyName.value = '' })
  if (isActive()) void generateReport()
})
</script>

<style scoped>
.report-container {
  padding: 20px;
  background: var(--color-bg-hover);
  min-height: 100vh;
}

.header-card {
  margin-bottom: 16px;
  border-radius: 8px;
}

.title-section h2 {
  margin: 0 0 4px 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.search-card {
  margin-bottom: 16px;
  border-radius: 8px;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.statistics-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 16px;
  border-radius: 8px;
}

.stat-value {
  font-size: 20px;
  font-weight: bold;
  color: var(--color-text-primary);
  margin-bottom: 8px;
}

.stat-value.positive {
  color: var(--color-success);
}

.stat-value.negative {
  color: var(--color-danger);
}

.stat-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}


.report-header {
  text-align: center;
  margin-bottom: 24px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--color-border-lighter);
}

.company-name {
  font-size: 18px;
  font-weight: bold;
  color: var(--color-text-primary);
  margin-bottom: 8px;
}

.report-title {
  font-size: 16px;
  font-weight: bold;
  color: var(--color-text-regular);
  margin-bottom: 4px;
}

.report-period {
  font-size: 14px;
  color: var(--color-text-secondary);
}

.report-unit {
  font-size: 12px;
  color: var(--color-text-placeholder);
  margin-top: 4px;
}

.report-body {
  min-width: 0;
  overflow-x: auto;
}

.cash-flow-table {
  width: 100%;
  min-width: 640px;
  border-collapse: collapse;
  font-size: 14px;
}

.cash-flow-table th,
.cash-flow-table td {
  border: 1px solid var(--color-border-lighter);
  padding: 12px;
}

.cash-flow-table th {
  background: var(--color-bg-hover);
  font-weight: bold;
  text-align: center;
  color: var(--color-text-primary);
}

.row-num-column {
  width: 60px;
}

.item-column {
  text-align: left;
}

.amount-column {
  width: 150px;
  text-align: right;
}

.row-num {
  text-align: center;
  color: var(--color-text-secondary);
}

.item-name {
  text-align: left;
  color: var(--color-text-primary);
}

.item-name.indent {
  padding-left: 24px;
}

.amount-cell {
  text-align: right;
  white-space: nowrap;
  font-family: var(--font-ui);
  font-variant-numeric: tabular-nums;
  color: var(--color-text-primary);
}

.amount-cell.negative {
  color: var(--color-danger);
}

.header-row {
  background: var(--color-success-light);
}

.header-row .item-name {
  font-weight: bold;
  color: var(--color-success);
}

.total-row {
  background: var(--color-primary-light-9);
}

.total-row .item-name,
.total-row .amount-cell {
  font-weight: bold;
  color: var(--color-primary);
}

.detail-row:hover {
  background: var(--color-bg-light);
}

@media print {
  .header-card,
  .search-card,
  .header-actions {
    display: none;
  }

  .statistics-row {
    break-inside: avoid;
  }

  .report-container {
    background: var(--color-bg-base);
    padding: 0;
  }
}
</style>
