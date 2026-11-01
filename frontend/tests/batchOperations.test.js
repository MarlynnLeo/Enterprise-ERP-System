import { describe, expect, test, vi } from 'vitest'
import { isBatchOutcomeUnknown, runBatchOperation, snapshotBatchRows } from '@/utils/batchOperations'

describe('batch API execution', () => {
  test('isolates nested quantities and details in the confirmed selection snapshot', () => {
    const rows = [{ id: 1, items: [{ quantity: 5 }], date: new Date('2026-10-31') }]
    const snapshot = snapshotBatchRows(rows)
    snapshot[0].items[0].quantity = 2
    expect(rows[0].items[0].quantity).toBe(5)
    rows[0].items.push({ quantity: 9 })
    expect(snapshot[0].items).toHaveLength(1)
    expect(snapshot[0].date).toEqual(rows[0].date)
  })

  test.each([
    { code: 'ERR_NETWORK' }, { code: 'ECONNABORTED' }, { code: 'ERR_CANCELED' },
    { response: { status: 504 } }, { response: { status: 500 } }, { request: {} }
  ])('keeps a lost write response out of the ordinary failure retry queue: %j', async error => {
    const results = await runBatchOperation({ rows: [{ id: 1 }, { id: 2 }], action: {
      execute: async row => { if (row.id === 1) throw error; return { success: true } }
    } })
    expect(results.map(result => result.status)).toEqual(['unknown', 'success'])
    expect(results[0].message).toContain('核对')
  })

  test('allows safe retries only for actions with an idempotent write contract', async () => {
    expect(isBatchOutcomeUnknown({ response: { status: 409 }, request: {} })).toBe(false)
    const results = await runBatchOperation({ rows: [{ id: 1 }], action: {
      retrySafe: true, execute: async () => { throw { code: 'ERR_NETWORK' } }
    } })
    expect(results[0].status).toBe('failed')
  })

  test('preserves explicit item outcomes despite a failed batch summary and does not guess omitted outcomes', async () => {
    const results = await runBatchOperation({ rows: [1, 2, 3, 4].map(id => ({ id })), action: {
      executeBatch: async () => ({ success: false, data: { results: [
        { id: 1, success: true }, { id: 2, success: false, message: '已有下游单据' },
        { id: 3, status: 'skipped', message: '已作废' }
      ] } })
    } })
    expect(results.map(result => result.status)).toEqual(['success', 'failed', 'skipped', 'unknown'])
    expect(results[1].message).toBe('已有下游单据')
  })

  test('deletes selected children before their parents and preserves the result display order', async () => {
    const rows = [{ id: 1, depth: 0 }, { id: 2, depth: 1 }, { id: 3, depth: 2 }]
    const remaining = new Set(rows.map(row => row.id))
    const execute = vi.fn(async row => {
      if (rows.some(child => child.depth > row.depth && remaining.has(child.id))) throw new Error('仍有子节点')
      await Promise.resolve()
      remaining.delete(row.id)
      return { success: true }
    })
    const results = await runBatchOperation({ rows, concurrency: 3,
      action: { execute, compareRows: (left, right) => right.depth - left.depth } })
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([3, 2, 1])
    expect(results.map(result => result.key)).toEqual(['1', '2', '3'])
    expect(results.every(result => result.status === 'success')).toBe(true)
    expect(remaining.size).toBe(0)
  })

  test('supports an action key for records without ids and splits large bulk calls', async () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({ document: `D${index}` }))
    const executeBatch = vi.fn(async items => ({ data: { results: items.map(row => ({ key: row.document, success: true })) } }))
    const results = await runBatchOperation({ rows, action: { getKey: row => row.document, executeBatch, batchSize: 2 } })
    expect(executeBatch.mock.calls.map(([items]) => items.length)).toEqual([2, 2, 1])
    expect(results.map(result => result.key)).toEqual(['D0', 'D1', 'D2', 'D3', 'D4'])
    expect(results.every(result => result.status === 'success')).toBe(true)
  })

  test('uses a deduplicated snapshot and continues after a record fails', async () => {
    const rows = [{ id: 1, status: 'draft' }, { id: 2, status: 'draft' }, { id: 3, status: 'completed' }]
    const snapshot = snapshotBatchRows([...rows, rows[0]])
    rows[0].status = 'completed'
    const execute = vi.fn(async row => {
      if (row.id === 1) throw new Error('有关联单据')
      return { success: true }
    })
    const results = await runBatchOperation({ rows: snapshot, action: { canRun: row => row.status === 'draft', execute } })
    expect(execute.mock.calls.map(([row]) => row.id)).toEqual([1, 2])
    expect(results.map(({ status }) => status)).toEqual(['failed', 'success', 'skipped'])
    expect(results[0].message).toBe('有关联单据')
  })

  test('treats business failure responses as failures and passes shared form values', async () => {
    const execute = vi.fn(async row => row.id === 1 ? { data: { success: false, message: '状态已变化' } } : { success: true })
    const values = { voidReason: '重复单据' }
    const results = await runBatchOperation({ rows: [{ id: 1 }, { id: 2 }], action: { execute }, values })
    expect(results.map(result => result.status)).toEqual(['failed', 'success'])
    expect(results[0].message).toBe('状态已变化')
    expect(execute).toHaveBeenNthCalledWith(2, { id: 2 }, values)
  })

  test('maps partial results from an existing bulk endpoint without rerunning successes', async () => {
    const executeBatch = vi.fn(async () => ({ data: {
      successCount: 1, failCount: 1, successes: [{ id: 1 }], failures: [{ id: 2, message: '审批流程未配置' }]
    } }))
    const results = await runBatchOperation({ rows: [{ id: 1 }, { id: 2 }], action: { executeBatch } })
    expect(executeBatch).toHaveBeenCalledOnce()
    expect(results.map(result => result.status)).toEqual(['success', 'failed'])
    expect(results[1].message).toBe('审批流程未配置')
  })

  test('keeps explicitly successful result items successful when a bulk response also reports failures', async () => {
    const executeBatch = vi.fn(async () => ({ data: {
      failCount: 1, results: [{ id: 1, success: true, message: '已提交' }, { id: 2, success: false, message: '锁定' }]
    } }))
    const results = await runBatchOperation({ rows: [{ id: 1 }, { id: 2 }], action: { executeBatch } })
    expect(results.map(result => result.status)).toEqual(['success', 'failed'])
    expect(results.map(result => result.message)).toEqual(['已提交', '锁定'])
  })

  test('preserves the original result keys when executing only a retry subset without record ids', async () => {
    const results = await runBatchOperation({ rows: [{ name: 'B' }], rowKeys: ['1'], action: { execute: vi.fn() } })
    expect(results).toMatchObject([{ key: '1', label: 'B', status: 'success' }])
  })

  test('waits for every worker and records warnings without abandoning later records', async () => {
    const execute = vi.fn(async row => {
      if (row.id === 2) throw new Error('库存不足')
      return { data: { success: true, warnings: ['需要复核扫码'] } }
    })
    const results = await runBatchOperation({ rows: [1, 2, 3, 4].map(id => ({ id })), action: { execute }, concurrency: 2 })
    expect(execute).toHaveBeenCalledTimes(4)
    expect(results.filter(result => result.status === 'success')).toHaveLength(3)
    expect(results[3].message).toBe('需要复核扫码')
  })
})
