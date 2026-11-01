<!--
/**
 * CashFlow.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page report-container">
    <PageHeader title="现金流量表" subtitle="查看现金流动情况">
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
        <el-form-item label="报表年月" required>
          <el-date-picker
            v-model="queryParams.reportMonth"
            type="month"
            placeholder="选择报表月份"
            format="YYYY年MM月"
            value-format="YYYY-MM"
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
    <!-- 报表统计信息 -->
    <div class="statistics-row" v-if="reportData.length">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatAmount(reportStats.totalIncome) }}</div>
        <div class="stat-label">本月总收入（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatAmount(reportStats.totalExpense) }}</div>
        <div class="stat-label">本月总支出（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatAmount(reportStats.netAmount) }}</div>
        <div class="stat-label">本月净额（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatAmount(reportStats.totalBalance) }}</div>
        <div class="stat-label">期末余额（{{ unitText }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ reportStats.accountCount }}</div>
        <div class="stat-label">账户数量</div>
      </el-card>
    </div>
    <!-- 报表区域 -->
    <el-card class="data-card" v-loading="loading">
      <!-- 报表标题 -->
      <div class="report-header" v-if="reportData.length">
        <div class="company-name">{{ companyName }}</div>
        <div class="report-title">出纳月报表</div>
        <div class="report-period">{{ formatReportPeriod(reportQuery.reportMonth) }}</div>
        <div class="report-unit">单位：{{ unitText }}</div>
      </div>
      <!-- 报表主体 -->
      <div class="report-body" v-if="reportData.length">
        <div class="report-table-scroll">
        <table class="cashier-table">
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
              <th class="item-column">项目</th>
              <th class="amount-column">上月结存</th>
              <th class="amount-column">本月共收</th>
              <th class="amount-column">本月共付</th>
              <th class="amount-column">本月结存</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in reportData" :key="item.id" :class="item.type">
              <NativeTableSelectionCell
                :model-value="isRowSelected(item)"
                :label="'选择报表行 ' + item.name"
                @update:model-value="toggleRowSelection(item, $event)"
              />
              <td class="item-name">{{ item.name }}</td>
              <td class="amount-cell">{{ formatAmount(item.lastMonthBalance) }}</td>
              <td class="amount-cell">{{ formatAmount(item.currentMonthIncome) }}</td>
              <td class="amount-cell">{{ formatAmount(item.currentMonthExpense) }}</td>
              <td class="amount-cell">{{ formatAmount(item.currentMonthBalance) }}</td>
            </tr>
          </tbody>
        </table>
        </div>
        <!-- 签名区域 -->
        <div class="signature-area">
          <div class="signature-item">
            <span class="signature-label">主管：</span>
            <span class="signature-line"></span>
          </div>
          <div class="signature-item">
            <span class="signature-label">会计：</span>
            <span class="signature-line"></span>
          </div>
          <div class="signature-item">
            <span class="signature-label">复核：</span>
            <span class="signature-line"></span>
          </div>
          <div class="signature-item">
            <span class="signature-label">出纳：</span>
            <span class="signature-line"></span>
          </div>
        </div>
      </div>
      <!-- 无数据提示 -->
      <div class="empty-tip" v-if="!loading && !reportData.length">
        <EmptyState description='请选择报表月份并点击"生成报表"按钮' />
      </div>
    </el-card>
  </div>
</template>
<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { financeApi } from '@/api'
import printService from '@/services/printService'
import { formatLocalMonth } from '@/utils/format'
import { ReportHelper } from '@/utils/commonHelpers'
import { loadExcelJS } from '@/utils/lazyVendors'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useGeneratedReport, formatReportAmount as formatAmount, requireReportRows, downloadReportWorkbook } from './useGeneratedReport'
import NativeTableSelectionCell from '@/components/common/NativeTableSelectionCell.vue'
import NativeTableSelectionSummary from '@/components/common/NativeTableSelectionSummary.vue'
import { useNativeTableSelection } from '@/composables/useNativeTableSelection'

const queryParams = reactive({ reportMonth: formatLocalMonth(new Date()), unit: 1 })
const showAdvancedSearch = ref(false)
const companyName = ref('')
const { reportData, reportQuery, loading, printing, exporting, clearReport, loadReport, withSnapshot, isActive } = useGeneratedReport(() => [])
const {
  selectionCount, isRowSelected, allSelected, indeterminate,
  toggleRowSelection, toggleAllSelection, clearSelection
} = useNativeTableSelection(reportData)
const unitText = computed(() => ReportHelper.getUnitText(reportQuery.value.unit))
const calculateReportStats = data => {
  const accounts = data.filter(item => item.type !== 'total')
  const sum = key => accounts.reduce((total, item) => total + Number(item[key] ?? 0), 0)
  const totalIncome = sum('currentMonthIncome')
  const totalExpense = sum('currentMonthExpense')
  return { totalIncome, totalExpense, netAmount: totalIncome - totalExpense, totalBalance: sum('currentMonthBalance'), accountCount: accounts.length }
}
const reportStats = computed(() => calculateReportStats(reportData.value))
const generateReport = async () => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(queryParams.reportMonth || '')) {
    ElMessage.warning('请选择有效的报表月份')
    return
  }
  try {
    const accepted = await loadReport(queryParams, params => {
      const [year, month] = params.reportMonth.split('-')
      const lastDay = new Date(Number(year), Number(month), 0).getDate()
      return financeApi.reports.getCashFlow({ startDate: `${year}-${month}-01`, endDate: `${year}-${month}-${String(lastDay).padStart(2, '0')}`, unit: params.unit })
    }, requireReportRows)
    if (accepted) ElMessage.success('现金流量表生成成功')
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '获取现金流量表数据失败'))
  }
}
const resetQuery = () => { clearReport(); Object.assign(queryParams, { reportMonth: formatLocalMonth(new Date()), unit: 1 }) }
const formatReportPeriod = month => {
  if (!month) return ''
  const [year, value] = month.split('-')
  return `${year}年${value}月`
}
const printReport = async () => {
  if (loading.value || !reportData.value.length) return
  try {
    await withSnapshot('print', async ({ data, query }) => {
      const stats = calculateReportStats(data)
      const html = await printService.generateByDefaultTemplate('finance', 'cash_flow_statement', {
        report_period: formatReportPeriod(query.reportMonth), unit_text: ReportHelper.getUnitText(query.unit),
        total_income: formatAmount(stats.totalIncome), total_expense: formatAmount(stats.totalExpense),
        net_amount: formatAmount(stats.netAmount), total_balance: formatAmount(stats.totalBalance), account_count: stats.accountCount,
        print_time: new Date().toLocaleString(),
        items: data.map((item, index) => ({
          index: index + 1, name: item.name || '', last_month_balance: formatAmount(item.lastMonthBalance),
          current_month_income: formatAmount(item.currentMonthIncome), current_month_expense: formatAmount(item.currentMonthExpense), current_month_balance: formatAmount(item.currentMonthBalance)
        }))
      })
      if (isActive()) { printService.previewDocument(html); ElMessage.success('打印预览已打开') }
    })
  } catch (error) {
    console.error('打印出纳月报表失败:', error)
    if (isActive()) ElMessage.error('打印出纳月报表失败')
  }
}
const exportExcel = async () => {
  if (loading.value || !reportData.value.length) return
  const company = companyName.value
  try {
    await withSnapshot('export', async ({ data, query }) => {
      const ExcelJS = await loadExcelJS()
      if (!isActive()) return
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('出纳月报表')
      worksheet.addRow([company])
      worksheet.addRow(['出纳月报表'])
      worksheet.addRow([formatReportPeriod(query.reportMonth)])
      worksheet.addRow([`单位: ${ReportHelper.getUnitText(query.unit)}`])
      worksheet.addRow([])
      worksheet.addRow(['项目', '上月结存', '本月共收', '本月共付', '本月结存'])
      data.forEach(item => worksheet.addRow([item.name, formatAmount(item.lastMonthBalance), formatAmount(item.currentMonthIncome), formatAmount(item.currentMonthExpense), formatAmount(item.currentMonthBalance)]))
      worksheet.columns = [{ width: 30 }, ...Array.from({ length: 4 }, () => ({ width: 18 }))]
      await downloadReportWorkbook(workbook, `出纳月报表_${query.reportMonth}.xlsx`, isActive)
    })
  } catch (error) {
    console.error('导出Excel失败:', error)
    if (isActive()) ElMessage.error('导出Excel失败')
  }
}
onMounted(async () => {
  try {
    const info = await printService.getCompanyInfo()
    if (isActive()) companyName.value = info.company_name || ''
  } catch { if (isActive()) companyName.value = '' }
})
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
/* 报表标题样式 */
.report-header {
  text-align: center;
  margin-bottom: 30px;
  padding: 20px 0;
}
.company-name {
  font-size: 18px;
  font-weight: bold;
  margin-bottom: 10px;
  color: var(--color-text-primary);
}
.report-title {
  font-size: 16px;
  font-weight: bold;
  margin-bottom: 8px;
  color: var(--color-text-primary);
}
.report-period {
  font-size: 14px;
  color: var(--color-text-regular);
}
/* 现金流量表表格样式 */
.report-table-scroll {
  min-width: 0;
  overflow-x: auto;
}
.cashier-table {
  width: 100%;
  min-width: 680px;
  border-collapse: collapse;
  margin-bottom: 30px;
  font-size: 12px;
}
.cashier-table th,
.cashier-table td {
  border: 1px solid var(--ds-black);
  padding: 8px;
  text-align: center;
  vertical-align: middle;
}
.cashier-table th {
  background-color: var(--color-bg-light);
  font-weight: var(--font-weight-bold);
  font-size: 13px;
}
.item-column {
  width: 200px;
}
.amount-column {
  width: 120px;
}
.cashier-table .item-name {
  text-align: left;
  padding-left: 12px;
}
.cashier-table .amount-cell {
  text-align: right;
  padding-right: 12px;
  white-space: nowrap;
  font-family: var(--font-ui);
  font-variant-numeric: tabular-nums;
}
.cash {
  background-color: var(--color-primary-light-9);
}
.bank {
  background-color: var(--color-bg-light);
}
/* 签名区域样式 */
.signature-area {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-around;
  gap: 20px 28px;
  margin-top: 40px;
  padding: 20px 0;
}
.signature-item {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 10px;
}
.signature-label {
  font-size: 14px;
  color: var(--color-text-primary);
}
.signature-line {
  width: 80px;
  height: 1px;
  border-bottom: 1px solid var(--color-text-primary);
}
.empty-tip {
  padding: 40px 0;
}
/* 打印样式 */
@media print {
  .filter-card,
  .header-actions,
  .page-header {
    display: none;
  }
  .report-container {
    padding: 0;
    margin: 0;
  }
  .report-card {
    box-shadow: none;
    border: none;
    margin: 0;
    padding: 0;
  }
  .cashier-table {
    font-size: 11px;
    page-break-inside: avoid;
  }
  .cashier-table th,
  .cashier-table td {
    padding: 6px;
  }
  .report-header {
    margin-bottom: var(--spacing-lg);
    padding: 10px 0;
  }
  .signature-area {
    margin-top: 30px;
    page-break-inside: avoid;
  }
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
