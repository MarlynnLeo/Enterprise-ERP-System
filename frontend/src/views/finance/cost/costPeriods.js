const closedFlag = value => {
  if ([false, 0, '0', 'false'].includes(value)) return false
  if ([true, 1, '1', 'true'].includes(value)) return true
  return null
}

export const normalizeCostPeriods = response => {
  const rows = response?.data?.periods ?? response?.data
  if (!Array.isArray(rows)) throw new Error('会计期间数据不完整，请重新加载')
  return rows.map(period => ({
    ...period,
    periodName: period.periodName ?? period.period_name ?? '未命名期间',
    isClosed: closedFlag(period.isClosed ?? period.is_closed),
  }))
}

export const isOpenCostPeriod = period => Boolean(period?.id) && period.isClosed === false

export const costPeriodLabel = period => `${period.periodName}${
  period.isClosed === true ? '（已关闭）' : period.isClosed === false ? '' : '（状态未知）'
}`
