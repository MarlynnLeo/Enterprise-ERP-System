<!--
/**
 * BalanceSheet.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page report-container">
    <PageHeader title="资产负债表" subtitle="查看资产负债状况">
      <template #actions>
<el-button type="primary" :loading="loading" @click="generateReport" v-permission="'finance:reports:view'">生成报表</el-button>
          <el-button v-permission="'finance:reports:view'" @click="printReport" :loading="printing" :disabled="loading || !reportData.summary">打印报表</el-button>
          <el-button v-permission="'finance:reports:view'" @click="exportExcel" :loading="exporting" :disabled="loading || !reportData.summary">导出Excel</el-button>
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
        <el-form-item label="报表日期" required>
          <el-date-picker
            v-model="queryParams.reportDate"
            type="date"
            placeholder="选择报表日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"

          ></el-date-picker>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="比较日期">
          <el-date-picker
            v-model="queryParams.compareDate"
            type="date"
            placeholder="选择比较日期"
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
      <div class="report-title" v-if="reportData.summary">
        <h1>资产负债表</h1>
        <h3>{{ formatDate(reportQuery.reportDate) }}</h3>
        <h4>单位：{{ unitText }}</h4>
      </div>

      <el-alert
        v-if="reportData.summary && reportData.summary.isBalanced === false"
        type="error"
        show-icon
        :closable="false"
        title="资产负债表借贷不平衡预警"
        :description="`资产总计与负债和所有者权益总计存在差额：${formatAmount(reportData.summary.balanceDifference ?? reportData.summary.balanceDiff)}，请核查未结账损益、期初余额或手工调整凭证。`"
        style="margin-bottom: 16px"
      />

      <!-- 报表主体 -->
      <div class="report-body" v-if="reportData.summary">
        <el-row :gutter="20">
          <el-col :xs="24" :lg="12">
            <div class="report-section">
              <h3>资产</h3>
              <el-table
                :data="assetData"
                data-no-auto-sort
                class="journal-table w-full"
                :show-header="true"
                border
                row-key="id"
              >
                <el-table-column type="selection" width="45" fixed="left" />
                <el-table-column prop="name" label="资产" min-width="220">
                  <template #default="scope">
                    <div :style="{ paddingLeft: `${scope.row.level * 16}px` }">{{ scope.row.name }}</div>
                  </template>
                </el-table-column>
                <el-table-column label="行次" width="60" align="center">
                  <template #default="scope">
                    {{ scope.row.rowNum }}
                  </template>
                </el-table-column>
                <el-table-column prop="amount" label="期末余额" min-width="140" align="right">
                  <template #default="scope">
                    {{ formatAmount(scope.row.amount) }}
                  </template>
                </el-table-column>
                <el-table-column prop="yearBeginningAmount" label="年初余额" min-width="140" align="right" v-if="!reportQuery.compareDate && hasYearBeginning">
                  <template #default="scope">
                    {{ formatAmount(scope.row.yearBeginningAmount) }}
                  </template>
                </el-table-column>
                <el-table-column prop="compareAmount" label="期初余额" min-width="140" align="right" v-if="reportQuery.compareDate">
                  <template #default="scope">
                    {{ formatAmount(scope.row.compareAmount) }}
                  </template>
                </el-table-column>
                <el-table-column label="变动" min-width="140" align="right" v-if="reportQuery.compareDate">
                  <template #default="scope">
                    <span :class="getChangeClass(scope.row.change)">
                      {{ formatAmount(scope.row.change) }}
                    </span>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </el-col>

          <el-col :xs="24" :lg="12">
            <div class="report-section">
              <h3>负债和所有者权益</h3>
              <el-table
                :data="liabilityEquityData"
                data-no-auto-sort
                class="journal-table w-full"
                :show-header="true"
                border
                row-key="id"
              >
                <el-table-column type="selection" width="45" fixed="left" />
                <el-table-column prop="name" label="负债和所有者权益" min-width="220">
                  <template #default="scope">
                    <div :style="{ paddingLeft: `${scope.row.level * 16}px` }">{{ scope.row.name }}</div>
                  </template>
                </el-table-column>
                <el-table-column label="行次" width="60" align="center">
                  <template #default="scope">
                    {{ scope.row.rowNum }}
                  </template>
                </el-table-column>
                <el-table-column prop="amount" label="期末余额" min-width="140" align="right">
                  <template #default="scope">
                    {{ formatAmount(scope.row.amount) }}
                  </template>
                </el-table-column>
                <el-table-column prop="yearBeginningAmount" label="年初余额" min-width="140" align="right" v-if="!reportQuery.compareDate && hasYearBeginning">
                  <template #default="scope">
                    {{ formatAmount(scope.row.yearBeginningAmount) }}
                  </template>
                </el-table-column>
                <el-table-column prop="compareAmount" label="期初余额" min-width="140" align="right" v-if="reportQuery.compareDate">
                  <template #default="scope">
                    {{ formatAmount(scope.row.compareAmount) }}
                  </template>
                </el-table-column>
                <el-table-column label="变动" min-width="140" align="right" v-if="reportQuery.compareDate">
                  <template #default="scope">
                    <span :class="getChangeClass(scope.row.change)">
                      {{ formatAmount(scope.row.change) }}
                    </span>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </el-col>
        </el-row>
      </div>

      <!-- 无数据提示 -->
      <div class="empty-tip" v-if="!loading && !reportData.summary">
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
import { formatDate } from '@/utils/helpers/dateUtils'
import { useGeneratedReport, formatReportAmount as formatAmount, validReportDate, downloadReportWorkbook } from './useGeneratedReport'

const queryParams = reactive({ reportDate: formatLocalDate(new Date()), compareDate: '', unit: 1 })
const showAdvancedSearch = ref(false)
const { reportData, reportQuery, loading, printing, exporting, clearReport, loadReport, withSnapshot, isActive } = useGeneratedReport(() => ({}))
const assetData = computed(() => flattenBalanceRows(reportData.value.assets?.items || [], '资产'))
const liabilityEquityData = computed(() => flattenBalanceRows([
  ...(reportData.value.liabilities?.items || []), ...(reportData.value.equity?.items || [])
], '负债和所有者权益'))
const hasYearBeginning = computed(() =>
  assetData.value.some((r) => r.yearBeginningAmount !== undefined) ||
  liabilityEquityData.value.some((r) => r.yearBeginningAmount !== undefined)
)
const unitText = computed(() => ReportHelper.getUnitText(reportQuery.value.unit))

const generateReport = async () => {
  if (!validReportDate(queryParams.reportDate) || (queryParams.compareDate && !validReportDate(queryParams.compareDate))) {
    ElMessage.warning('请选择有效的报表日期和比较日期')
    return
  }
  try {
    await loadReport(queryParams, params => financeApi.reports.getBalanceSheet(params), data => {
      if (!data?.summary || !['assets', 'liabilities', 'equity'].every(key => Array.isArray(data[key]?.items))) {
        throw new Error('资产负债表数据不完整')
      }
      return data
    })
  } catch (error) {
    console.error('获取资产负债表数据失败:', error)
    ElMessage.error('获取资产负债表数据失败')
  }
}
const resetQuery = () => {
  clearReport()
  Object.assign(queryParams, { reportDate: formatLocalDate(new Date()), compareDate: '', unit: 1 })
}
const flattenBalanceRows = (rows, side, level = 0) => rows.flatMap(({ children, hasChildren: _hasChildren, ...item }) => [
  { ...item, side, level }, ...flattenBalanceRows(children || [], side, level + 1)
])
const printReport = async () => {
  if (loading.value || !reportData.value.summary) return
  try {
    await withSnapshot('print', async ({ data, query }) => {
      const rows = [...flattenBalanceRows(data.assets.items, '资产'), ...flattenBalanceRows([...data.liabilities.items, ...data.equity.items], '负债和所有者权益')]
      const showYearBeginning = !query.compareDate && rows.some(r => r.yearBeginningAmount !== undefined)
      const html = await printService.generateByDefaultTemplate('finance', 'balance_sheet', {
        report_date: formatDate(query.reportDate),
        compare_date: query.compareDate ? formatDate(query.compareDate) : (showYearBeginning ? '年初余额' : ''),
        unit_text: ReportHelper.getUnitText(query.unit),
        total_assets: formatAmount(data.summary.assetsTotal ?? data.summary.totalAssets),
        total_liabilities_equity: formatAmount(data.summary.liabilitiesAndEquityTotal ?? data.summary.totalLiabilitiesEquity ?? data.summary.liabilitiesEquityTotal),
        print_time: new Date().toLocaleString(),
        items: rows.map((item, index) => ({
          index: index + 1, side: item.side,
          name: `${'  '.repeat(item.level)}${item.name || ''}`, row_num: item.rowNum || '',
          amount: formatAmount(item.amount),
          compare_amount: query.compareDate
            ? formatAmount(item.compareAmount)
            : (showYearBeginning ? formatAmount(item.yearBeginningAmount) : ''),
          change_amount: query.compareDate
            ? formatAmount(item.change)
            : (showYearBeginning && item.amount != null && item.yearBeginningAmount != null
                ? formatAmount(Number(item.amount) - Number(item.yearBeginningAmount))
                : '')
        }))
      })
      if (isActive()) { printService.previewDocument(html); ElMessage.success('打印预览已打开') }
    })
  } catch (error) {
    console.error('打印资产负债表失败:', error)
    if (isActive()) ElMessage.error('打印资产负债表失败')
  }
}
const exportExcel = async () => {
  if (loading.value || !reportData.value.summary) return
  try {
    await withSnapshot('export', async ({ data, query }) => {
      const ExcelJS = await loadExcelJS()
      if (!isActive()) return
      const assetRows = flattenBalanceRows(data.assets.items, '资产')
      const liabilityEquityRows = flattenBalanceRows([...data.liabilities.items, ...data.equity.items], '负债和所有者权益')
      const showYearBeginning = !query.compareDate && [...assetRows, ...liabilityEquityRows].some(r => r.yearBeginningAmount !== undefined)
      const colSpan = query.compareDate ? 'F' : (showYearBeginning ? 'D' : 'C')
      const workbook = new ExcelJS.Workbook()
      const worksheet = workbook.addWorksheet('资产负债表')
      worksheet.addRow(['资产负债表'])
      worksheet.addRow([`报表日期: ${formatDate(query.reportDate)}`])
      worksheet.addRow([`单位: ${ReportHelper.getUnitText(query.unit)}`])
      if (query.compareDate) worksheet.addRow([`比较日期: ${formatDate(query.compareDate)}`])
      for (let row = 1; row <= (query.compareDate ? 4 : 3); row++) {
        worksheet.mergeCells(`A${row}:${colSpan}${row}`)
        worksheet.getRow(row).alignment = { horizontal: 'center' }
      }
      worksheet.getRow(1).font = { size: 16, bold: true }
      for (const [title, items] of [['资产', assetRows], ['负债和所有者权益', liabilityEquityRows]]) {
        worksheet.addRow([])
        const headers = query.compareDate
          ? [title, '行次', '期末余额', '期初余额', '变动', '变动率(%)']
          : showYearBeginning
            ? [title, '行次', '期末余额', '年初余额']
            : [title, '行次', '期末余额']
        worksheet.addRow(headers)
        items.forEach(item => {
          const row = [`${'  '.repeat(item.level)}${item.name || ''}`, item.rowNum, formatAmount(item.amount)]
          if (query.compareDate) row.push(formatAmount(item.compareAmount), formatAmount(item.change), item.changePercent ?? 'N/A')
          else if (showYearBeginning) row.push(formatAmount(item.yearBeginningAmount))
          worksheet.addRow(row)
        })
      }
      const extraCols = query.compareDate ? 4 : (showYearBeginning ? 2 : 1)
      worksheet.columns = [{ width: 30 }, { width: 10 }, ...Array.from({ length: extraCols }, () => ({ width: 18 }))]
      await downloadReportWorkbook(workbook, `资产负债表_${query.reportDate}.xlsx`, isActive)
    })
  } catch (error) {
    console.error('导出Excel失败:', error)
    if (isActive()) ElMessage.error('导出Excel失败')
  }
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

.report-section {
  margin-bottom: var(--spacing-lg);
}

.report-section h3 {
  margin-bottom: 10px;
  font-size: 16px;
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
