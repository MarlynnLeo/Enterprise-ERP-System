import { expect, test, vi } from 'vitest'
import { performanceApi } from '@/api/enhanced'

const mocks = vi.hoisted(() => ({ post: vi.fn() }))
vi.mock('@/services/axiosInstance', () => ({ api: { post: mocks.post } }))

test('maps evaluation creation fields to the existing controller contract', async () => {
  await performanceApi.createEvaluation({
    periodId: 11, employeeId: 101, employeeName: '员工', departmentId: 4, evaluatorId: 77,
    items: [{ indicatorId: 7, indicatorName: '工作质量', weight: 40, targetValue: 90 }]
  })
  expect(mocks.post).toHaveBeenLastCalledWith('/enhanced/performance/evaluations', {
    period_id: 11, employee_id: 101, employee_name: '员工', department_id: 4, evaluator_id: 77,
    items: [{ indicator_id: 7, indicator_name: '工作质量', weight: 40, target_value: 90 }]
  })
})

test('sends nullable department, evaluator and target fields explicitly', async () => {
  await performanceApi.createEvaluation({ periodId: 11, employeeId: 101, employeeName: '员工', items: [{ indicatorId: 7, indicatorName: '工作质量', weight: 0 }] })
  expect(mocks.post).toHaveBeenLastCalledWith('/enhanced/performance/evaluations', expect.objectContaining({
    department_id: null, evaluator_id: null,
    items: [{ indicator_id: 7, indicator_name: '工作质量', weight: 0, target_value: null }]
  }))
})
