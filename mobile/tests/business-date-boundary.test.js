import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { getBusinessDate } from '@/utils/format'
import { getCurrentPeriod, getPeriodFromDate } from '@/utils/hrAttendance'
import { financeApi } from '@/api/modules/finance'

const client = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock('@/api/client', () => ({ default: client }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 0, 1, 0, 30))
})
afterEach(() => { vi.useRealTimers() })

test('business documents and HR period use the local calendar at a year boundary', () => {
  expect(getBusinessDate()).toBe('2026-01-01')
  expect(getCurrentPeriod()).toBe('2026-01')
  expect(getPeriodFromDate()).toBe('2026-01')
  expect(getPeriodFromDate('2025-12-31')).toBe('2025-12')
})

test('default balance sheet date includes today in the local calendar', () => {
  financeApi.getBalanceSheet()
  expect(client.get).toHaveBeenCalledWith('/finance/reports/balance-sheet', { params: { reportDate: '2026-01-01' } })
})

test.each([
  ['getIncomeStatement', '/finance/reports/income-statement'],
  ['getCashFlowStatement', '/finance/reports/cash-flow'],
])('%s uses a coherent local month range', (method, endpoint) => {
  financeApi[method]()
  expect(client.get).toHaveBeenCalledWith(endpoint, { params: { startDate: '2026-01-01', endDate: '2026-01-01' } })
})

test('explicit report dates remain caller-controlled', () => {
  financeApi.getIncomeStatement({ startDate: '2025-12-01', endDate: '2025-12-31' })
  expect(client.get).toHaveBeenCalledWith('/finance/reports/income-statement', { params: { startDate: '2025-12-01', endDate: '2025-12-31' } })
})

test('legacy reversal action defaults entry and posting dates to the local business day', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  financeApi.rejectEntry(12, '错误凭证冲销')
  expect(client.post).toHaveBeenCalledWith('/finance/entries/12/reverse', { entryDate: '2026-01-01', postingDate: '2026-01-01', description: '错误凭证冲销' })
})
