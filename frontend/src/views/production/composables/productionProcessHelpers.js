import { processSnapshotInstructions } from '@/utils/productProcessRoute'
import { ElMessage } from 'element-plus/es/components/message/index'

export const formatQuantity = (val) => {
  if (val === null || val === undefined || val === '') return '-'
  const num = Number(val)
  if (isNaN(num)) return val
  return num % 1 === 0 ? num.toFixed(0) : parseFloat(num.toFixed(2)).toString()
}

export const chunkArray = (items, size) => {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

export const showBusinessWarnings = (res) => {
  const data = res?.data || res
  if (data?.warnings && Array.isArray(data.warnings)) {
    data.warnings.forEach((msg, idx) => {
      setTimeout(() => {
        ElMessage.warning({ message: msg, duration: 10000, showClose: true })
      }, (idx + 1) * 600)
    })
  }
}

export const getTaskStatusClass = (status) => {
  // 生产中状态 - 深蓝色
  if (status === 'in_progress') {
    return 'status-in-progress'
  }
  // 待检验状态 - 紫色
  if (status === 'inspection') {
    return 'status-inspection'
  }
  return ''
}

export const getTaskStatusText = (status) => {
  const statusMap = {
    pending: '待开始',
    preparing: '配料中',
    material_issued: '已发料',
    material_partial_issued: '部分发料',
    in_progress: '生产中',
    inspection: '待检验',
    warehousing: '入库中',
    completed: '已完成'
  }
  return statusMap[status] || status
}

export const getCountdown = (expectedEndDate, status) => {
  // 如果任务已完成或已取消，不显示倒计时
  if (status === 'completed' || status === 'done' || status === 'cancelled' || status === 'cancel') {
    return '-'
  }

  if (!expectedEndDate) {
    return '-'
  }

  const now = new Date()
  const endDate = new Date(expectedEndDate)

  // 计算时间差（毫秒）
  const diff = endDate - now

  // 如果已经过期
  if (diff < 0) {
    const absDiff = Math.abs(diff)
    const days = Math.floor(absDiff / (1000 * 60 * 60 * 24))
    const hours = Math.floor((absDiff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))

    if (days > 0) {
      return `逾期${days}天`
    } else if (hours > 0) {
      return `逾期${hours}小时`
    } else {
      return '逾期'
    }
  }

  // 计算剩余天数和小时
  const days = Math.floor(diff / (1000 * 60 * 60 * 24))
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))

  if (days > 0) {
    return `剩余${days}天`
  } else if (hours > 0) {
    return `剩余${hours}小时`
  } else {
    return '即将到期'
  }
}

export const getCountdownClass = (expectedEndDate, status) => {
  if (status === 'completed' || status === 'done' || status === 'cancelled' || status === 'cancel') {
    return 'text-muted'
  }
  if (!expectedEndDate) return 'text-muted'

  const now = new Date()
  const endDate = new Date(expectedEndDate)
  const diff = endDate - now
  if (diff < 0) return 'text-danger'

  const days = Math.floor(diff / (1000 * 60 * 60 * 24))
  if (days < 1) return 'text-warning'
  if (days < 3) return 'text-warning'
  return 'text-success'
}

export const extractInstructionDocs = (process) => {
  const instructions = processSnapshotInstructions(process)
  return [...instructions.instructionDocs, ...instructions.sopImages.map((url, index) => ({ url, name: 'SOP图片 ' + (index + 1) }))]
}

export const processStartableTaskStatuses = new Set(['material_issued', 'material_partial_issued', 'in_progress'])

export const getProgressStatus = (progress) => {
  if (progress === 100) return 'success'
  if (progress > 50) return 'warning'
  return ''
}
