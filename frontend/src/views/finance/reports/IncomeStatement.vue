<!--
/**
 * IncomeStatement.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page report-container">
    <PageHeader title="利润表" subtitle="查看收入与利润状况">
      <template #actions>
<el-button type="primary" :loading="loading" @click="generateReport" v-permission="'finance:reports:view'">生成报表</el-button>
          <el-button v-permission="'finance:reports:view'" @click="printReport" :loading="printing" :disabled="loading || !reportData.length">打印报表</el-button>
          <el-button v-permission="'finance:reports:view'" @click="exportExcel" :loading="exporting" :disabled="loading || !reportData.length">导出Excel</el-button>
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
        <el-form-item label="比较期间">
          <el-checkbox v-model="queryParams.enableCompare">启用比较</el-checkbox>
        </el-form-item>
        <el-form-item v-if="queryParams.enableCompare" label="比较开始日期">
          <el-date-picker
            v-model="queryParams.compareStartDate"
            type="date"
            placeholder="选择比较开始日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"

          ></el-date-picker>
        </el-form-item>
        <el-form-item v-if="queryParams.enableCompare" label="比较结束日期">
          <el-date-picker
            v-model="queryParams.compareEndDate"
            type="date"
            placeholder="选择比较结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"

          ></el-date-picker>
        </el-form-item>
        <el-form-item label="单位">
          <el-select v-model="queryParams.unit" placeholder="选择金额单位">
            <el-option label="元" :value="1"></el-option>
            <el-option label="千元" :value="1000"></el-option>
            <el-option label="万元" :value="10000"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 报表区域 -->
    <el-card class="data-card" v-loading="loading">
      <div class="report-title" v-if="reportData.length">
        <h1>利润表</h1>
        <h3>{{ formatDateRange(reportQuery.startDate, reportQuery.endDate) }}</h3>
        <h4>单位：{{ unitText }}</h4>
      </div>

      <!-- 报表主体 -->
      <div class="report-body" v-if="reportData.length">
        <el-table
          :data="statementRows"
          data-no-auto-sort
          class="journal-table w-full"
          :show-header="true"
          border
          row-key="id"
        >
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="name" label="项目" width="280">
            <template #default="scope">
              <div :style="{ paddingLeft: `${scope.row.level * 16}px` }">{{ scope.row.name }}</div>
            </template>
          </el-table-column>
          <el-table-column label="行次" width="60">
            <template #default="scope">
              {{ scope.row.rowNum }}
            </template>
          </el-table-column>
          <el-table-column prop="amount" :label="formatDateRange(reportQuery.startDate, reportQuery.endDate)">
            <template #default="scope">
              {{ formatAmount(scope.row.amount) }}
            </template>
          </el-table-column>
          <el-table-column prop="ytdAmount" label="本年累计金额" v-if="hasYtdColumn">
            <template #default="scope">
              {{ formatAmount(scope.row.ytdAmount) }}
            </template>
          </el-table-column>
          <el-table-column prop="compareAmount" :label="formatDateRange(reportQuery.compareStartDate, reportQuery.compareEndDate)" v-if="reportQuery.enableCompare">
            <template #default="scope">
              {{ formatAmount(scope.row.compareAmount) }}
            </template>
          </el-table-column>
          <el-table-column label="变动" v-if="reportQuery.enableCompare">
            <template #default="scope">
              <span :class="getChangeClass(scope.row.amount - scope.row.compareAmount)">
                {{ formatAmount(scope.row.amount - scope.row.compareAmount) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="变动率(%)" v-if="reportQuery.enableCompare">
            <template #default="scope">
              <span :class="getChangeClass(scope.row.amount - scope.row.compareAmount)">
                {{ calculateChangeRate(scope.row.amount, scope.row.compareAmount) }}
              </span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <!-- 无数据提示 -->
      <div class="empty-tip" v-if="!loading && !reportData.length">
        <EmptyState description='请选择报表日期并点击"生成报表"按钮' />
      </div>
    </el-card>
  </div>
</template>

<script setup>
import { ref, reactive, computed } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { financeApi } from '@/api'
import printService from '@/services/printService'
import { loadExcelJS } from '@/utils/lazyVendors'
import { formatLocalDate } from '@/utils/format'
import { ReportHelper } from '@/utils/commonHelpers'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useGeneratedReport, formatReportAmount as formatAmount, requireReportRows, validReportRange, downloadReportWorkbook } from './useGeneratedReport'

const defaultQuery = () => ({
  startDate: formatLocalDate(new Date(new Date().getFullYear(), new Date().getMonth(), 1)),
  endDate: formatLocalDate(new Date()), enableCompare: false, compareStartDate: '', compareEndDate: '', unit: 1
})
const queryParams = reactive(defaultQuery())
const showAdvancedSearch = ref(false)
const { reportData, reportQuery, loading, printing, exporting, clearReport, loadReport, withSnapshot, isActive } = useGeneratedReport(() => [])
const statementRows = computed(() => flattenIncomeRows(reportData.value))
const hasYtdColumn = computed(() => statementRows.value.some(r => r.ytdAmount !== undefined))
const unitText = computed(() => ReportHelper.getUnitText(reportQuery.value.unit))
const generateReport = async () => {
  if (!validReportRange(queryParams.startDate, queryParams.endDate)) {
    ElMessage.warning('请选择有效的报表期间，开始日期不能晚于结束日期')
    return
  }
  if (queryParams.enableCompare && !validReportRange(queryParams.compareStartDate, queryParams.compareEndDate)) {
    ElMessage.warning('请选择有效的比较期间，开始日期不能晚于结束日期')
    return
  }
  try {
    const accepted = await loadReport(queryParams, params => financeApi.reports.getIncomeStatement({
      startDate: params.startDate, endDate: params.endDate, unit: params.unit,
      compareStartDate: params.enableCompare ? params.compareStartDate : '',
      compareEndDate: params.enableCompare ? params.compareEndDate : ''
    }), requireReportRows)
    if (accepted) {
      if (reportData.value.length) ElMessage.success('利润表生成成功')
      else ElMessage.warning('未查询到数据，请检查日期范围')
    }
  } catch (error) {
    console.error('获取利润表数据失败:', error)
    ElMessage.error('获取利润表数据失败: ' + getApiErrorMessage(error, '未知错误'))
  }
}
const resetQuery = () => { clearReport(); Object.assign(queryParams, defaultQuery()) }
const flattenIncomeRows = (rows, level = 0) => rows.flatMap(({ children, hasChildren: _hasChildren, ...item }) => [
  { ...item, level }, ...flattenIncomeRows(children || [], level + 1)
])
const printReport = async () => {
  if (loading.value || !reportData.value.length) return
  try {
    await withSnapshot('print', async ({ data, query }) => {
      const rows = flattenIncomeRows(data)
      const showYtd = rows.some(r => r.ytdAmount !== undefined)
      const html = await printService.generateByDefaultTemplate('finance', 'income_statement', {
        report_period: formatDateRange(query.startDate, query.endDate),
        compare_period: query.enableCompare ? formatDateRange(query.compareStartDate, query.compareEndDate) : (showYtd ? '本年累计' : ''),
        unit_text: ReportHelper.getUnitText(query.unit), print_time: new Date().toLocaleString(),
        items: rows.map((item, index) => ({
          index: index + 1, name: `${'  '.repeat(item.level)}${item.name || ''}`, row_num: item.rowNum || '',
          amount: formatAmount(item.amount),
          compare_amount: query.enableCompare ? formatAmount(item.compareAmount) : (showYtd ? formatAmount(item.ytdAmount) : ''),
          change_amount: query.enableCompare ? formatAmount(item.amount - item.compareAmount) : '',
          change_rate: query.enableCompare ? calculateChangeRate(item.amount, item.compareAmount) : ''
        }))
      })
      if (isActive()) { printService.previewDocument(html); ElMessage.success('打印预览已打开') }
    })
  } catch (error) {
    console.error('打印利润表失败:', error)
    if (isActive()) ElMessage.error('打印利润表失败')
  }
}
const exportExcel = async () => {
  if (loading.value || !reportData.value.length) return
  try {
    await withSnapshot('export', async ({ data, query }) => {
      const ExcelJS = await loadExcelJS()
      if (!isActive()) return
      const rows = flattenIncomeRows(data)
      const showYtd = rows.some(r => r.ytdAmount !== undefined)
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('利润表')
      worksheet.addRow(['利润表'])
      worksheet.addRow([`报表期间: ${formatDateRange(query.startDate, query.endDate)}`])
      worksheet.addRow([`单位: ${ReportHelper.getUnitText(query.unit)}`])
      worksheet.addRow([])
      const headers = ['项目', '行次', formatDateRange(query.startDate, query.endDate)]
      if (showYtd) headers.push('本年累计金额')
      if (query.enableCompare) headers.push(formatDateRange(query.compareStartDate, query.compareEndDate), '变动', '变动率(%)')
      worksheet.addRow(headers)
      rows.forEach(item => {
        const row = [`${'  '.repeat(item.level)}${item.name || ''}`, item.rowNum, formatAmount(item.amount)]
        if (showYtd) row.push(formatAmount(item.ytdAmount))
        if (query.enableCompare) row.push(formatAmount(item.compareAmount), formatAmount(item.amount - item.compareAmount), calculateChangeRate(item.amount, item.compareAmount))
        worksheet.addRow(row)
      })
      const extraCols = 1 + (showYtd ? 1 : 0) + (query.enableCompare ? 3 : 0)
      worksheet.columns = [{ width: 30 }, { width: 10 }, ...Array.from({ length: extraCols }, () => ({ width: 20 }))]
      await downloadReportWorkbook(workbook, `利润表_${query.startDate}_${query.endDate}.xlsx`, isActive)
    })
  } catch (error) {
    console.error('导出Excel失败:', error)
    if (isActive()) ElMessage.error('导出Excel失败')
  }
}
const formatDateRange = (start, end) => {
  if (!start || !end) return ''
  const label = value => { const [year, month, day] = value.split('-').map(Number); return `${year}年${month}月${day}日` }
  return `${label(start)} - ${label(end)}`
}
const calculateChangeRate = (current, compare) => {
  if (compare == null || Number(compare) === 0 || !Number.isFinite(Number(current)) || !Number.isFinite(Number(compare))) return 'N/A'
  return (((current - compare) / Math.abs(compare)) * 100).toFixed(2) + '%'
}
const getChangeClass = change => change > 0 ? 'positive-change' : change < 0 ? 'negative-change' : ''
</script>

<style scoped>
.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0 0 5px 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.header-actions {
  display: flex;
  gap: 10px;
}

/* .filter-card 和 .report-card 已在全局定义 */

.report-title {
  text-align: center;
  margin-bottom: var(--spacing-lg);
}

.report-title h1 {
  font-size: 24px;
  margin-bottom: 10px;
}

.report-title h3 {
  font-size: 16px;
  font-weight: normal;
  margin-bottom: 8px;
}

.report-title h4 {
  font-size: 14px;
  font-weight: normal;
  color: var(--color-text-regular);
}

.report-body {
  margin-top: var(--spacing-lg);
}

.positive-change {
  color: var(--color-success);
}

.negative-change {
  color: var(--color-danger);
}

.empty-tip {
  padding: 40px 0;
}

/* 打印样式 */
@media print {
  .filter-card,
  .header-actions {
    display: none;
  }

  .report-container {
    padding: 0;
  }

  .report-card {
    box-shadow: none;
    border: none;
  }
}
</style>
