import { getApiErrorMessage } from '@/utils/errorHandler'
import { cloneDeep } from 'lodash-es'

export const batchRowKey = (row, index = 0) => String(row?.id ?? row?.code ?? row?.orderNo ?? row?.documentNo ?? row?.number ?? index)

export const batchRowLabel = (row, index = 0) => String(
  row?.code ?? row?.orderNo ?? row?.orderNumber ?? row?.invoiceNumber ?? row?.paymentNumber ??
  row?.receiptNumber ?? row?.outboundNo ?? row?.inboundNo ?? row?.transferNo ?? row?.checkNo ??
  row?.returnNo ?? row?.quotationNo ?? row?.name ?? row?.id ?? `第 ${index + 1} 条记录`
)

export function snapshotBatchRows(rows, getKey = batchRowKey) {
  const keys = new Set()
  return (rows || []).filter((row, index) => {
    const key = getKey(row, index)
    if (keys.has(key)) return false
    keys.add(key)
    return true
  }).map(row => cloneDeep(row))
}

// A lost response does not prove that a write was rolled back. Only actions
// with a server-side idempotency contract may offer an immediate retry.
export function isBatchOutcomeUnknown(error) {
  const status = Number(error?.response?.status ?? error?.status)
  if (status) return status >= 500 || status === 408
  return Boolean(error?.request ||
    ['ERR_NETWORK', 'NETWORK_ERROR', 'ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ERR_CANCELED'].includes(error?.code) ||
    error?.name === 'AbortError' || /^(Network Error|Failed to fetch|Load failed|timeout of .* exceeded)$/i.test(error?.message || ''))
}

const unknownMessage = '未能确认服务器处理结果，请刷新并核对单据状态及关联单据，确认未执行后再操作'
const applyBatchError = (result, error, action) => {
  result.status = isBatchOutcomeUnknown(error) && !action.retrySafe ? 'unknown' : 'failed'
  result.message = result.status === 'unknown' ? unknownMessage : getApiErrorMessage(error, '操作失败')
}

export function checkBatchResponse(response) {
  const data = response?.data ?? response
  if (response === false || response?.success === false || data?.success === false) {
    throw new Error(data?.message || response?.message || '操作失败')
  }
  return response
}

export function previewBatchOperation(rows, action) {
  return rows.map((row, index) => {
    const allowed = !action.canRun || action.canRun(row)
    return {
      row,
      key: String(action.getKey?.(row, index) ?? batchRowKey(row, index)),
      label: action.getLabel?.(row) || batchRowLabel(row, index),
      status: row._batchPreparationError ? 'failed' : allowed ? 'pending' : 'skipped',
      message: row._batchPreparationError || (allowed ? '' : (action.skipReason?.(row) || '当前状态不允许此操作'))
    }
  })
}

/** Execute API operations, never UI handlers. Every record gets a result. */
export async function runBatchOperation({ rows, action, values = {}, onProgress, concurrency = 1, rowKeys }) {
  const getKey = rowKeys ? (row, index) => rowKeys[index] ?? action.getKey?.(row, index) ?? batchRowKey(row, index) : action.getKey
  const results = previewBatchOperation(snapshotBatchRows(rows, getKey), { ...action, getKey })
  const pending = results.filter(result => result.status === 'pending')
  if (action.compareRows) pending.sort((left, right) => action.compareRows(left.row, right.row))
  let completed = results.length - pending.length
  const publish = () => onProgress?.(results.map(result => ({ ...result })), completed)
  publish()

  if (action.executeBatch && pending.length) {
    const batchSize = Math.max(1, Number(action.batchSize) || 100)
    if (pending.length > batchSize) {
      for (let start = 0; start < pending.length; start += batchSize) {
        const chunk = pending.slice(start, start + batchSize)
        const next = await runBatchOperation({ rows: chunk.map(result => result.row), rowKeys: chunk.map(result => result.key), action, values })
        for (const result of chunk) {
          const value = next.find(item => item.key === result.key)
          if (value) Object.assign(result, value)
          completed++
        }
        publish()
      }
      return results
    }
    try {
      const response = await action.executeBatch(pending.map(result => result.row), values)
      const data = response?.data ?? response
      const items = action.mapBatchResults?.(response, pending.map(result => result.row)) ??
        (Array.isArray(data) ? data : data?.results)
      const hasItemResults = Array.isArray(items) || Array.isArray(data?.successes) || Array.isArray(data?.failures)
      if (!hasItemResults) checkBatchResponse(response)
      const matchesKey = (candidate, key) => String(candidate?.id ?? candidate?.row?.id ?? candidate?.key ?? candidate) === key
      for (const result of pending) {
        const item = Array.isArray(items) ? items.find(candidate => matchesKey(candidate, result.key)) : undefined
        const failure = data?.failures?.find(candidate => matchesKey(candidate, result.key))
        const success = data?.successes?.some(candidate => matchesKey(candidate, result.key))
        const partial = Number(data?.failCount ?? data?.failedCount ?? 0) > 0
        if (item?.status === 'unknown') {
          result.status = 'unknown'
          result.message = item.message || unknownMessage
        } else if (item?.status === 'skipped') {
          result.status = 'skipped'
          result.message = item.message || '当前状态不允许此操作'
        } else if (failure || item?.success === false || item?.status === 'failed') {
          result.status = 'failed'
          result.message = failure?.message || failure?.error || item?.message || '操作失败'
        } else if (item?.success !== true && item?.status !== 'success' && !success && (hasItemResults || partial)) {
          result.status = 'unknown'
          result.message = '服务器未返回此记录的成功结果，请刷新后核对'
        } else {
          result.status = 'success'
          result.message = item?.message || '操作成功'
        }
        completed++
        publish()
      }
    } catch (error) {
      for (const result of pending) {
        applyBatchError(result, error, action)
        completed++
      }
      publish()
    }
    return results
  }

  let cursor = 0
  const worker = async () => {
    while (cursor < pending.length) {
      const result = pending[cursor++]
      try {
        const response = checkBatchResponse(await action.execute(result.row, values))
        const data = response?.data ?? response
        result.status = 'success'
        result.message = action.successMessage?.(response, result.row) ||
          (Array.isArray(data?.warnings) ? data.warnings.join('；') : '') || data?.message || '操作成功'
      } catch (error) {
        applyBatchError(result, error, action)
      }
      completed++
      publish()
    }
  }
  const workerCount = action.compareRows ? 1 : Math.max(1, concurrency)
  await Promise.all(Array.from({ length: Math.min(workerCount, pending.length) }, worker))
  return results
}
