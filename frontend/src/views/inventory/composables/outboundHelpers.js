import { formatQuantityNumber } from '@/utils/helpers/quantity'
import { getInboundOutboundStatusText, getInboundOutboundStatusColor, getInventoryTransactionTypeText, getInventoryTransactionTypeColor } from '@/constants/systemConstants'
import { getOutboundDisplayStatus as resolveOutboundDisplayStatus } from '@/utils/inventory/outboundDisplayStatus'

export const formatUnit = (row) => row?.unitName || row?.unit || ''
export const getTooltipContent = (row, selectedPlan) => {
  const planQty = formatQuantityNumber(selectedPlan?.quantity)
  const planUnit = selectedPlan?.unitName || ''
  const bomQty = formatQuantityNumber(row?.bomQuantity)
  const bomUnit = row?.unitName || row?.unit || ''
  return `生产计划数量：${planQty} ${planUnit}，BOM用量：${bomQty} ${bomUnit}`
}

export const BATCH_MATERIAL_QUERY_LIMIT = 100

export const BATCH_STOCK_QUERY_LIMIT = 50

export const chunkArray = (items, size) => {
      const chunks = []
      for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size))
      }
      return chunks
    }

export const getStatusType = (status) => {
      if (status === 'reversed') return 'info'
      return getInboundOutboundStatusColor(status)
    }

export const getStatusText = (status) => {
      if (status === 'reversed') return '已冲销'
      return getInboundOutboundStatusText(status)
    }

export const getOutboundStatusDisplay = (row) => resolveOutboundDisplayStatus(row, (status) => ({
      text: getStatusText(status),
      type: getStatusType(status),
    }))

export const outboundTypeAliases = {
      supplement: 'supplement',
      exchange: 'exchange',
      bom_issue: 'bom_issue',
      batch_issue: 'batch_issue',
      sales: 'sales_outbound',
      sales_outbound: 'sales_outbound',
      production: 'production_outbound',
      production_outbound: 'production_outbound',
      outsourced: 'outsourced_outbound',
      outsourced_outbound: 'outsourced_outbound',
      manual: 'manual',
      manual_out: 'manual',
      other: 'outbound',
      outbound: 'outbound'
    }

export const resolveOutboundTransactionType = (rowOrType) => {
      if (!rowOrType) return 'outbound'
      if (typeof rowOrType === 'object') {
        const row = rowOrType
        const type = row.outboundType
        if (type && type !== 'manual' && type !== 'other') {
          return outboundTypeAliases[type] || type
        }
        if (row.productionTaskId || row.referenceType === 'production_task' || row.productCode || row.productionPlanId) {
          return 'production_outbound'
        }
        if (row.salesOrderId || row.referenceType === 'sales_order' || row.customerId) {
          return 'sales_outbound'
        }
        if (row.referenceType === 'outsourced') {
          return 'outsourced_outbound'
        }
        return outboundTypeAliases[type] || 'outbound'
      }
      return outboundTypeAliases[rowOrType] || rowOrType || 'outbound'
    }

export const getOutboundTypeText = (rowOrType) =>
      getInventoryTransactionTypeText(resolveOutboundTransactionType(rowOrType)) || '出库'

export const getOutboundTypeTag = (rowOrType) =>
      getInventoryTransactionTypeColor(resolveOutboundTransactionType(rowOrType)) || 'info'

export const _calcCountdown = (outboundDate, status) => {
      if (status === 'completed') return { diffDays: null, terminal: 'completed' }
      if (status === 'reversed') return { diffDays: null, terminal: 'reversed' }
      if (status === 'cancelled') return { diffDays: null, terminal: 'cancelled' }
      if (!outboundDate) return { diffDays: null, terminal: 'unset' }

      const today = new Date()
      const outbound = new Date(outboundDate)
      today.setHours(0, 0, 0, 0)
      outbound.setHours(0, 0, 0, 0)
      return { diffDays: Math.ceil((outbound - today) / (1000 * 60 * 60 * 24)), terminal: null }
    }

export const getCountdownText = (outboundDate, status) => {
      const { diffDays, terminal } = _calcCountdown(outboundDate, status)
      if (terminal === 'completed') return '已完成'
      if (terminal === 'reversed') return '已冲销'
      if (terminal === 'cancelled') return '已取消'
      if (terminal === 'unset') return '未设置'
      if (diffDays < 0) return `逾${Math.abs(diffDays)}天`
      if (diffDays === 0) return '今天'
      if (diffDays === 1) return '明天'
      return `剩${diffDays}天`
    }

export const getCountdownType = (outboundDate, status) => {
      const { diffDays, terminal } = _calcCountdown(outboundDate, status)
      if (terminal === 'completed') return 'success'
      if (terminal === 'reversed' || terminal === 'cancelled' || terminal === 'unset') return 'info'
      if (diffDays < 0) return 'danger'
      if (diffDays <= 3) return 'warning'
      return 'success'
    }

export const _buildExpandedItems = (items) => {
      if (!items) return []
      return items.map((item, index) => {
        item.originalIndex = index
        item.isSubstitute = false
        return item
      })
    }
