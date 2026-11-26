let echartsPromise = null
let chartJsPromise = null

/**
 * 按需加载统一 ECharts 入口（保留 performanceMode 预处理与 DPR 策略），
 * 避免未展示图表的页面在路由首跳同步拉取 750KB+ 图表库。
 */
export const loadEcharts = () => {
  if (!echartsPromise) {
    echartsPromise = import('@/utils/echartsCore').then((mod) => mod.echarts || mod.default)
  }
  return echartsPromise
}

/**
 * 按需加载统一 Chart.js 入口（保留 chartCore 默认动画关闭与低端机 DPR 策略）。
 */
export const loadChartJS = () => {
  if (!chartJsPromise) {
    chartJsPromise = import('@/utils/chartCore').then((mod) => mod.default || mod)
  }
  return chartJsPromise
}
