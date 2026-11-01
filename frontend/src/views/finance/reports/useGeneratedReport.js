import { onBeforeUnmount, ref } from 'vue'

// A report keeps the query that produced its amounts. Draft filters never relabel it.
export function useGeneratedReport(emptyData) {
  const reportData = ref(emptyData())
  const reportQuery = ref({})
  const loading = ref(false)
  const printing = ref(false)
  const exporting = ref(false)
  let revision = 0
  let disposed = false
  let generated = false
  const isActive = () => !disposed
  const clearReport = () => {
    revision += 1
    generated = false
    reportData.value = emptyData()
    reportQuery.value = {}
    loading.value = false
  }
  const loadReport = async (query, request, normalize = value => value) => {
    const current = ++revision
    const params = { ...query }
    generated = false
    reportData.value = emptyData()
    reportQuery.value = {}
    loading.value = true
    try {
      const response = await request(params)
      if (disposed || current !== revision) return false
      const data = normalize(response.data)
      reportData.value = data
      reportQuery.value = params
      generated = true
      return true
    } catch (error) {
      if (disposed || current !== revision) return false
      throw error
    } finally {
      if (!disposed && current === revision) loading.value = false
    }
  }
  const withSnapshot = async (kind, action) => {
    const busy = kind === 'print' ? printing : exporting
    if (disposed || loading.value || busy.value || !generated) return false
    // Capture before lazy imports, template generation or workbook writes can yield.
    const snapshot = JSON.parse(JSON.stringify({ data: reportData.value, query: reportQuery.value }))
    busy.value = true
    try {
      await action(snapshot)
      return !disposed
    } finally {
      busy.value = false
    }
  }
  onBeforeUnmount(() => { disposed = true; revision += 1 })
  return { reportData, reportQuery, loading, printing, exporting, clearReport, loadReport, withSnapshot, isActive }
}

// The financial report APIs already apply the requested unit.
export function formatReportAmount(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '-'
  return Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function requireReportRows(value) {
  if (!Array.isArray(value)) throw new Error('报表明细格式不正确，请重新生成')
  return value
}

export function validReportDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function validReportRange(start, end) {
  return validReportDate(start) && validReportDate(end) && start <= end
}

export async function downloadReportWorkbook(workbook, filename, isActive) {
  const buffer = await workbook.xlsx.writeBuffer()
  if (!isActive()) return
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}
