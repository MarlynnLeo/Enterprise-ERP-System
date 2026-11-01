import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, test, vi } from 'vitest'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { runBatchOperation } from '@/utils/batchOperations'
import { reversalUnavailableReason } from '@/views/finance/gl/entries/voucherPresentation'

const actionFor = (module, key, api, context) => createFinanceBatchActions(module, api, context).find(action => action.key === key)
const outcomes = results => results.map(({ key, status }) => [key, status])

describe('财务批量操作的业务边界', () => {
  test.each(['reconciliation', 'strategyFields'])('%s 写入响应丢失标为结果待核对，不能作为确定失败重试', async module => {
    const lostResponse = Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })
    const mutate = vi.fn(async id => { if ((id.transactionId ?? id) === 1) throw lostResponse; return {} })
    const api = module === 'reconciliation'
      ? { reconciliation: { cancelReconciliation: mutate } }
      : { getStrategyFields: async () => ({ data: [{ id: 1, isActive: 0 }, { id: 2, isActive: 0 }] }), toggleStrategyField: mutate }
    const action = actionFor(module, module === 'reconciliation' ? 'cancel' : 'enable', api, { getAccountId: () => 9 })
    const results = await runBatchOperation({ rows: [{ id: 1, isActive: 0 }, { id: 2, isActive: 0 }], action })
    expect(outcomes(results)).toEqual([['1', 'unknown'], ['2', 'success']])
    expect(results[0].message).toContain('核对')
  })

  test('同一凭证的多条分录只删除一次，失败后继续处理，已过账凭证跳过', async () => {
    const api = { deleteEntry: vi.fn(async id => { if (id === 2) throw new Error('凭证被占用') }) }
    const results = await runBatchOperation({
      rows: [{ id: 1, rowKey: '1:10' }, { id: 1, rowKey: '1:11' }, { id: 2 }, { id: 3, isPosted: true }, { id: 4 }],
      action: actionFor('entries', 'delete', api),
    })
    expect(api.deleteEntry.mock.calls).toEqual([[1], [2], [4]])
    expect(outcomes(results)).toEqual([['1', 'success'], ['2', 'failed'], ['3', 'skipped'], ['4', 'success']])
    expect(results[1].message).toContain('凭证被占用')
  })

  test('手工凭证批量冲销共用日期、期间和说明，业务或已冲销凭证跳过', async () => {
    const api = { reverseEntry: vi.fn() }
    const period = { id: 9, periodName: '2026-10', startDate: '2026-10-01', endDate: '2026-10-31' }
    const action = actionFor('entries', 'reverse', api, {
      canReverseEntry: row => !reversalUnavailableReason(row), reversalUnavailableReason,
      getOpenPeriods: () => [period], chooseDefaultReversalPeriod: () => ({ period, date: '2026-10-30' }),
      isDateInPeriod: (date, selected) => date >= selected.startDate && date <= selected.endDate,
    })
    const values = { entry_date: '2026-10-30', posting_date: '2026-10-30', period_id: '9', description: '  重复手工凭证  ' }
    expect(action.fields.find(field => field.key === 'period_id').options).toEqual([{ value: 9, label: '2026-10' }])
    expect(action.validate(values)).toBe('')
    expect(action.validate({ ...values, posting_date: '2026-11-01' })).toContain('所选期间内')
    expect(action.validate({ ...values, period_id: 10 })).toContain('开放的冲销期间')
    const results = await runBatchOperation({ rows: [
      { id: 1, isPosted: true, rowKey: '1:10' }, { id: 1, isPosted: true, rowKey: '1:11' },
      { id: 2, isPosted: true, documentType: 'purchase', transactionId: 2 },
      { id: 3, isPosted: true, isReversed: true }, { id: 4, isPosted: true },
    ], action, values })
    const payload = { entry_date: '2026-10-30', posting_date: '2026-10-30', period_id: 9, description: '重复手工凭证' }
    expect(api.reverseEntry.mock.calls).toEqual([[1, payload], [4, payload]])
    expect(outcomes(results)).toEqual([['1', 'success'], ['2', 'skipped'], ['3', 'skipped'], ['4', 'success']])
  })

  test.each([
    ['apPayments', 'voidPayment'], ['arReceipts', 'voidReceipt'], ['expenses', 'voidExpensePayment'],
  ])('%s 批量作废共用一个原因，并跳过非正常或未付款记录', async (module, method) => {
    const api = { [method]: vi.fn() }
    const normal = module === 'expenses' ? 'paid' : 'normal'
    const action = actionFor(module, module === 'expenses' ? 'void-payment' : 'void', api)
    expect(action.fields).toEqual([expect.objectContaining({ key: 'voidReason', required: true })])
    const results = await runBatchOperation({ rows: [{ id: 1, status: normal }, { id: 2, status: normal }, { id: 3, status: 'void' }],
      action, values: { voidReason: '  重复付款  ' } })
    expect(api[method].mock.calls).toEqual([[1, { voidReason: '重复付款' }], [2, { voidReason: '重复付款' }]])
    expect(outcomes(results)).toEqual([['1', 'success'], ['2', 'success'], ['3', 'skipped']])
  })

  test('首次增值税期初留抵必须逐期核对；明确的零留抵可以批量申报', async () => {
    const api = { tax: { submitReturn: vi.fn() } }
    const action = actionFor('taxReturns', 'submit', api)
    const results = await runBatchOperation({ rows: [
      { id: 1, status: '草稿', returnType: '增值税', openingInputCredit: null },
      { id: 2, status: '草稿', returnType: '增值税', openingInputCredit: 0 },
      { id: 3, status: '草稿', returnType: '所得税' },
      { id: 4, status: '已申报', returnType: '增值税', openingInputCredit: 0 },
    ], action, values: { declarationDate: '2026-10-30' } })
    expect(api.tax.submitReturn.mock.calls).toEqual([[2, { declarationDate: '2026-10-30' }], [3, { declarationDate: '2026-10-30' }]])
    expect(outcomes(results)).toEqual([['1', 'skipped'], ['2', 'success'], ['3', 'success'], ['4', 'skipped']])
    expect(results[0].message).toContain('期初留抵')
  })

  test('费用类型按子到父顺序删除勾选项，未勾选子类使父类失败且不能被误报成功', async () => {
    const api = { deleteExpenseCategory: vi.fn(async id => id === 1
      ? { data: { success: false, message: '仍有子类型' } } : { data: {} }) }
    const parent = { id: 1, children: [{ id: 2, parentId: 1, children: [{ id: 3, parentId: 2 }] }] }
    const rows = [parent, parent.children[0].children[0], { id: 4 }]
    const results = await runBatchOperation({ rows,
      action: actionFor('expenseCategories', 'delete', api, { getCategories: () => [parent, rows[2]] }) })
    expect(api.deleteExpenseCategory.mock.calls).toEqual([[3], [1], [4]])
    expect(outcomes(results)).toEqual([['1', 'failed'], ['3', 'success'], ['4', 'success']])
    expect(results[0].message).toContain('仍有子类型')
  })

  test('选中整支费用类型时，每个子类和父类仅删除一次', async () => {
    const api = { deleteExpenseCategory: vi.fn() }
    const rows = [{ id: 1 }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }]
    const results = await runBatchOperation({ rows, action: actionFor('expenseCategories', 'delete', api, { getCategories: () => rows }) })
    expect(api.deleteExpenseCategory.mock.calls).toEqual([[3], [2], [1]])
    expect(outcomes(results)).toEqual([['1', 'success'], ['2', 'success'], ['3', 'success']])
  })

  test('成本版本只批量取价或提交审核，不能批量生效多个版本', () => {
    const actions = createFinanceBatchActions('costVersions', {})
    expect(actions.map(action => action.key)).toEqual(['generate', 'submit'])
    expect(actions.every(action => !action.canRun({ id: 1, status: 'active' }))).toBe(true)
  })

  test('调拨驳回共用原因，并跳过已审核申请', async () => {
    const api = { bankTransactions: { rejectTransfer: vi.fn() } }
    const results = await runBatchOperation({ rows: [{ id: 1, status: 'pending' }, { id: 2, status: 'approved' }, { id: 3, status: 'pending' }],
      action: actionFor('bankTransfers', 'reject', api), values: { reason: '  账户不符  ' } })
    expect(api.bankTransactions.rejectTransfer.mock.calls).toEqual([[1, { reason: '账户不符' }], [3, { reason: '账户不符' }]])
    expect(outcomes(results)).toEqual([['1', 'success'], ['2', 'skipped'], ['3', 'success']])
  })

  test('补料原因批量启用保留名称、编码和成本口径', async () => {
    const api = { cost: { saveSupplementReason: vi.fn() } }
    await runBatchOperation({ rows: [
      { id: 1, reasonName: '工艺损耗', reasonCode: 'LOSS', isIncludedInCost: false, isActive: '0' },
      { id: 2, reason_name: '补料', reason_code: 'ADD', is_included_in_cost: '1', is_active: 0 },
    ], action: actionFor('supplementReasons', 'enable', api) })
    expect(api.cost.saveSupplementReason.mock.calls).toEqual([
      [{ id: 1, reason_name: '工艺损耗', reason_code: 'LOSS', is_included_in_cost: false, isActive: true }],
      [{ id: 2, reason_name: '补料', reason_code: 'ADD', is_included_in_cost: true, isActive: true }],
    ])
  })

  test('分摊规则批量禁用保留产品、成本中心及费率配置', async () => {
    const api = { cost: { saveAllocationRule: vi.fn() } }
    await runBatchOperation({ rows: [{ id: 1, name: '制费', allocationBase: 'labor_cost', rate: '1.5', productId: 9,
      productCategory: '线束', costCenterId: 7, priority: 30, effectiveDate: '2026-10-01T00:00:00.000Z', expiryDate: '2026-12-31T00:00:00.000Z', isActive: true }],
    action: actionFor('allocationRules', 'disable', api) })
    expect(api.cost.saveAllocationRule).toHaveBeenCalledExactlyOnceWith({ id: 1, name: '制费', allocation_base: 'labor_cost', rate: 1.5,
      product_id: 9, product_category: '线束', cost_center_id: 7, priority: 30, effective_date: '2026-10-01', expiry_date: '2026-12-31', is_active: false })
  })

  test('策略字段状态重试先核对服务端，不会把已成功启用的字段反向禁用', async () => {
    const latest = [{ id: 1, isActive: 0 }, { id: 2, isActive: 0 }]
    const api = { getStrategyFields: vi.fn(async () => ({ data: latest.map(row => ({ ...row })) })),
      toggleStrategyField: vi.fn(async id => {
        latest.find(row => row.id === id).isActive = 1
        if (id === 2) throw new Error('响应中断')
      }) }
    const action = actionFor('strategyFields', 'enable', api)
    const first = await runBatchOperation({ rows: latest.map(row => ({ ...row })), action })
    expect(outcomes(first)).toEqual([['1', 'success'], ['2', 'failed']])
    const retry = await runBatchOperation({ rows: first.filter(result => result.status === 'failed').map(result => result.row), action })
    expect(outcomes(retry)).toEqual([['2', 'success']])
    expect(api.toggleStrategyField.mock.calls).toEqual([[1], [2]])
    expect(api.getStrategyFields).toHaveBeenCalledTimes(2)
  })

  test('对账批量取消使用同一账户，单条业务失败不阻断后续取消', async () => {
    const account = vi.fn(() => 9)
    const api = { reconciliation: { cancelReconciliation: vi.fn(async ({ transactionId }) => transactionId === 1
      ? { data: { success: false, message: '账项已变更' } } : {}) } }
    const results = await runBatchOperation({ rows: [{ id: 1 }, { id: 2 }], action: actionFor('reconciliation', 'cancel', api, { getAccountId: account }) })
    expect(api.reconciliation.cancelReconciliation.mock.calls).toEqual([[{ transactionId: 1, accountId: 9 }], [{ transactionId: 2, accountId: 9 }]])
    expect(outcomes(results)).toEqual([['1', 'failed'], ['2', 'success']])
  })

  test('单勾选同步当前行；刷新后只重新勾选仍失败或跳过的最新对象', async () => {
    const scope = effectScope()
    const rows = ref([{ id: 1 }, { id: 2 }, { id: 3 }])
    const table = { setCurrentRow: vi.fn(), clearSelection: vi.fn(), toggleRowSelection: vi.fn() }
    const selection = scope.run(() => useFinanceBatchSelection(rows, ref(table)))
    selection.onBatchSelectionChange([rows.value[1]])
    expect(table.setCurrentRow).toHaveBeenCalledWith(rows.value[1])
    const original = [...rows.value]
    rows.value = [{ id: 2, refreshed: true }, { id: 3, refreshed: true }]
    await nextTick()
    expect(selection.checkedRows.value).toEqual([])
    await selection.handleBatchComplete({ results: [
      { row: original[0], status: 'success' }, { row: original[1], status: 'failed' }, { row: original[2], status: 'skipped' },
    ] })
    expect(table.clearSelection).toHaveBeenCalledOnce()
    expect(table.toggleRowSelection.mock.calls).toEqual([[rows.value[0], true], [rows.value[1], true]])
    expect(selection.checkedRows.value).toEqual(rows.value)
    scope.stop()
  })
})
