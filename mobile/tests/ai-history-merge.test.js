import { describe, expect, it } from 'vitest'
import { mergeMobileAiHistoryMessages, normalizeMobileAiHistoryMessage } from '@/utils/aiHistory'
import { normalizeMobileAiReceipts } from '@/constants/aiConstants'

const A = '64708927-2a73-41d7-968b-d67e1632e16a'
const B = '64708927-2a73-41d7-968b-d67e1632e16b'
const TOKEN = 'a'.repeat(64)
const FRESH_TOKEN = 'c'.repeat(64)
const unknownState = { code: 'unknown', label: '执行结果待核实' }
const preview = (operationId, token = TOKEN) => ({ success: true, type: 'mutation_preview', executed: false,
  operationId, confirmationToken: token, expiresAt: new Date(Date.now() + 60000).toISOString(),
  message: '核对原采购申请', data: { materialKeyword: 'MAT-1', quantity: 3 } })
const message = (results, extra = {}) => normalizeMobileAiHistoryMessage({
  id: '102', clientMessageId: A, role: 'assistant', content: '采购申请预览',
  toolUsed: results.map(() => 'create_purchase_requisition').join(', '),
  toolResult: results.map(result => ({ tool: 'create_purchase_requisition', result })),
  ...extra,
})
const markUnknown = receipt => Object.assign(receipt, { outcomeUnknown: true,
  state: { ...unknownState }, error: '网络中断。请先核对原操作的结果。' })

describe('mobile AI operation state during history merging', () => {
  it.each([undefined, FRESH_TOKEN])('keeps an unknown preview locked even when history supplies token %s', token => {
    const current = message([preview(A)])
    markUnknown(current.receipts[0])
    const result = preview(A, token)
    if (token === undefined) delete result.confirmationToken
    const incoming = message([result], { content: '历史刷新后的预览' })
    const receipt = mergeMobileAiHistoryMessages([current], [incoming])[0].receipts[0]
    expect(receipt.outcomeUnknown).toBe(true)
    expect(receipt.state).toEqual(unknownState)
    expect(receipt.error).toBe(current.receipts[0].error)
    expect(receipt.confirmationToken).toBe('')
    expect(current.receipts[0].confirmationToken).toBe(TOKEN)
  })

  it('preserves unknown state only for its matching operation while merging other receipts', () => {
    const current = message([preview(A), preview(B)])
    markUnknown(current.receipts[0])
    const first = preview(A); const second = preview(B)
    delete first.confirmationToken; delete second.confirmationToken
    const merged = mergeMobileAiHistoryMessages([current], [message([first, second], { content: '新的完整正文' })])[0]
    expect(merged.content).toBe('新的完整正文')
    expect(merged.receipts[0]).toMatchObject({ operationId: A, outcomeUnknown: true, confirmationToken: '', state: unknownState })
    expect(merged.receipts[1]).toMatchObject({ operationId: B, outcomeUnknown: false, confirmationToken: TOKEN })
  })

  it('keeps an unknown outcome until an operation request verifies even a completed history receipt', () => {
    const current = message([preview(A)])
    markUnknown(current.receipts[0])
    const completed = { success: true, executed: true, type: 'purchase_requisition_created', operationId: A,
      data: { requisitionId: 91, requisitionNumber: 'PR-91', status: 'draft' } }
    const receipt = mergeMobileAiHistoryMessages([current], [message([completed])])[0].receipts[0]
    expect(receipt.result.executed).toBe(true)
    expect(receipt.outcomeUnknown).toBe(true)
    expect(receipt.state).toEqual(unknownState)
    expect(receipt.error).toBe(current.receipts[0].error)
    expect(receipt.confirmationToken).toBe('')
  })

  it('does not resurrect an unknown flag after a real operation receipt verified its pending preview', () => {
    const current = message([preview(A)])
    markUnknown(current.receipts[0])
    Object.assign(current.receipts[0], normalizeMobileAiReceipts({ toolUsed: 'create_purchase_requisition',
      toolResult: preview(A, FRESH_TOKEN) })[0])
    const persisted = preview(A); delete persisted.confirmationToken
    const receipt = mergeMobileAiHistoryMessages([current], [message([persisted])])[0].receipts[0]
    expect(receipt.outcomeUnknown).toBe(false)
    expect(receipt.state.code).toBe('pending')
    expect(receipt.error).toBe('')
    expect(receipt.confirmationToken).toBe(FRESH_TOKEN)
  })

  it('applies restricted-history redaction before preserving any unknown receipt state', () => {
    const current = message([preview(A)])
    markUnknown(current.receipts[0])
    const restricted = normalizeMobileAiHistoryMessage({ id: '102', clientMessageId: A, role: 'assistant',
      content: '当前权限不可查看这条记录', restricted: true })
    const merged = mergeMobileAiHistoryMessages([current], [restricted])[0]
    expect(merged.content).toBe(restricted.content)
    expect(merged.receipts).toEqual([])
    expect(JSON.stringify(merged)).not.toContain(TOKEN)
    expect(JSON.stringify(merged)).not.toContain('MAT-1')
  })
})
