import { describe, expect, test } from 'vitest'
import {
  getInboundDisplayStatus,
  getInboundSingleStatus,
  getOutboundDisplayStatus,
  getOutboundSingleStatus
} from '../src/utils/inventory/outboundDisplayStatus.js'

const getBusinessStatusDisplay = (status) => ({
  draft: { text: '草稿', type: 'info' },
  confirmed: { text: '确认', type: 'warning' },
  partial_completed: { text: '部分', type: 'warning' },
  reversed: { text: '已冲销', type: 'info' },
  completed: { text: '完成', type: 'success' },
}[status] || { text: status || '', type: 'info' })

describe('outbound display status', () => {
  test.each([
    [{ status: 'completed', financeStatus: 'pending' }, { text: '未审核', type: 'warning' }],
    [{ status: 'partial_completed', financeStatus: 'pending' }, { text: '未审核', type: 'warning' }],
    [{ status: 'completed', financeStatus: 'approved' }, { text: '已审', type: 'success' }],
    [{ status: 'completed', financeStatus: 'rejected' }, { text: '已驳回', type: 'danger' }],
  ])('uses one finance status for completed outbound rows: %#', (row, expected) => {
    expect(getOutboundDisplayStatus(row, getBusinessStatusDisplay)).toEqual(expected)
  })

  test.each([
    [{ status: 'draft' }, { text: '草稿', type: 'info' }],
    [{ status: 'confirmed' }, { text: '确认', type: 'warning' }],
    [{ status: 'reversed' }, { text: '已冲销', type: 'info' }],
    [{ status: 'completed' }, { text: '完成', type: 'success' }],
  ])('keeps the business status when no finance status replaces it: %#', (row, expected) => {
    expect(getOutboundDisplayStatus(row, getBusinessStatusDisplay)).toEqual(expected)
  })

  test('single-line status renders one unified tag for approval users on completed rows and keeps active/unprivileged states pure', () => {
    expect(
      getOutboundSingleStatus({ status: 'completed', financeStatus: 'approved' }, getBusinessStatusDisplay, true)
    ).toEqual({ text: '已审', type: 'success' })

    expect(
      getOutboundSingleStatus({ status: 'completed', financeStatus: 'pending' }, getBusinessStatusDisplay, true)
    ).toEqual({ text: '未审核', type: 'warning' })

    expect(
      getOutboundSingleStatus({ status: 'completed', financeStatus: 'rejected' }, getBusinessStatusDisplay, true)
    ).toEqual({ text: '已驳回', type: 'danger' })

    expect(
      getOutboundSingleStatus({ status: 'partial_completed', financeStatus: 'pending' }, getBusinessStatusDisplay, true)
    ).toEqual({ text: '部分', type: 'warning' })

    expect(
      getOutboundSingleStatus({ status: 'completed', financeStatus: 'approved' }, getBusinessStatusDisplay, false)
    ).toEqual({ text: '完成', type: 'success' })

    expect(
      getInboundDisplayStatus({ status: 'completed', financeStatus: 'pending' }, getBusinessStatusDisplay)
    ).toEqual({ text: '未审核', type: 'warning' })

    expect(
      getInboundSingleStatus({ status: 'completed', financeStatus: 'approved' }, getBusinessStatusDisplay, true)
    ).toEqual({ text: '已审', type: 'success' })

    expect(
      getInboundSingleStatus({ status: 'reversed' }, getBusinessStatusDisplay, true)
    ).toEqual({ text: '已冲销', type: 'info' })
  })
})
