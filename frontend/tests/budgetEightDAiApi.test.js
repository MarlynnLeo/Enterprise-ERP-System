import { beforeEach, describe, expect, test, vi } from 'vitest'
import axios from 'axios'
vi.mock('@/services/axiosInstance', () => ({ api: { get: vi.fn(), post: vi.fn() } }))

import { api } from '@/services/axiosInstance'
import { financeApi } from '@/api/finance'
import { eightDReportApi } from '@/api/quality'
import { API_CONFIG } from '@/config/app'
import { requestWithRetry } from '@/utils/requestRetry'

beforeEach(() => vi.clearAllMocks())
const budgetCases = [
  ['getAiRecommendation', { year: 2027 }, '/finance/budgets/ai/recommendation'],
  ['getAiAnomalies', 21, '/finance/budgets/21/ai/anomalies'],
  ['getAiOptimization', 21, '/finance/budgets/21/ai/optimization'],
  ['getAiYearComparison', { year1: 2025, year2: 2026 }, '/finance/budgets/ai/year-comparison'],
  ['getAiComprehensiveReport', 21, '/finance/budgets/21/ai/comprehensive-report'],
]

describe('预算与8D AI 超时/取消API契约 F7', () => {
  test('8D detail loads preserve the existing endpoint and forward optional cancellation', async () => {
    const config = { signal: new AbortController().signal }
    await eightDReportApi.getReportById(81, config)
    expect(api.get).toHaveBeenCalledWith('/quality/eight-d-reports/81', config)
  })
  test.each(budgetCases)('%s uses a shared total-time budget and forwards caller cancellation', async (method, argument, endpoint) => {
    const controller = new AbortController()
    await financeApi.budgets[method](argument, { signal: controller.signal })
    expect(api.get).toHaveBeenCalledWith(endpoint, expect.objectContaining({
      signal: controller.signal, timeout: API_CONFIG.longTimeoutMs,
      headers: expect.objectContaining({ 'X-AI-Timeout-Ms': 90000 }),
    }))
    if (typeof argument === 'object') expect(api.get.mock.calls[0][1].params).toEqual(argument)
  })

  test('8D uses the same long HTTP timeout, with an explicit caller signal', async () => {
    const controller = new AbortController()
    const data = { problemDescription: '客户反馈裂纹', occurrenceDate: '2026-10-20' }
    await eightDReportApi.aiAnalyze(data, { signal: controller.signal })
    expect(api.post).toHaveBeenCalledWith('/quality/eight-d-reports/ai-analyze', data, expect.objectContaining({
      signal: controller.signal, timeout: API_CONFIG.longTimeoutMs, headers: { 'X-AI-Timeout-Ms': 90000 },
    }))
  })

  test.each(['budget', '8D'])('%s shorter HTTP timeouts also shorten backend work and preserve other headers', async (kind) => {
    const config = { timeout: 30000, signal: new AbortController().signal, headers: { 'X-Correlation-Id': 'fixture' } }
    if (kind === 'budget') await financeApi.budgets.getAiRecommendation({ year: 2027 }, config)
    else await eightDReportApi.aiAnalyze({ problemDescription: '客户反馈裂纹' }, config)
    const sent = (kind === 'budget' ? api.get : api.post).mock.calls[0].at(-1)
    expect(sent).toMatchObject({ timeout: 30000, signal: config.signal, headers: { 'X-Correlation-Id': 'fixture', 'X-AI-Timeout-Ms': 29000 } })
  })

  test.each(budgetCases)('F7 client transport for %s never restarts the backend after its total deadline', async (method, argument) => {
    await financeApi.budgets[method](argument, { retry: 2, retryDelay: 0 })
    const sent = api.get.mock.calls[0][1]
    const error = Object.assign(new Error('AI分析超过总等待时间'), { response: { status: 504 } })
    const adapter = vi.fn().mockRejectedValue(error)
    await expect(requestWithRetry(adapter, { retry: API_CONFIG.retryCount, ...sent, method: 'get' }, axios)).rejects.toBe(error)
    expect(adapter).toHaveBeenCalledOnce()
  })

  test.each([
    ['invalid model result', { response: { status: 502 } }],
    ['network timeout', { code: 'ETIMEDOUT' }],
  ])('F7 client transport preserves the final %s without another model request', async (_kind, details) => {
    await financeApi.budgets.getAiRecommendation({ year: 2027 }, { retry: 2, retryDelay: 0 })
    const sent = api.get.mock.calls[0][1]
    const error = Object.assign(new Error('fixture analysis failure'), details)
    const adapter = vi.fn().mockRejectedValue(error)
    await expect(requestWithRetry(adapter, { retry: API_CONFIG.retryCount, ...sent, method: 'get' }, axios)).rejects.toBe(error)
    expect(adapter).toHaveBeenCalledOnce()
  })
})
