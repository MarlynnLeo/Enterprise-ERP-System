import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import {
  formatSettlementAmount,
  matchingSettlementBanks,
  settlementCurrency,
  settlementValidationError,
  toBaseCnyAmount,
} from '@/views/finance/components/settlementCurrency'
import { getIconComponent } from '@/utils/menuIcons'
import SettlementDashboard from '@/views/finance/components/SettlementDashboard.vue'

const mocks = vi.hoisted(() => ({
  getARDashboard: vi.fn(),
  getAPDashboard: vi.fn(),
  error: vi.fn(),
}))

vi.mock('@/api/finance', () => ({
  financeApi: {
    getARSettlementDashboard: mocks.getARDashboard,
    getAPSettlementDashboard: mocks.getAPDashboard,
  },
}))
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { error: mocks.error },
}))

let wrapper

beforeEach(() => {
  vi.clearAllMocks()
  const payload = { data: { asOf: '2026-11-26', summary: { openCount: 1, openBalance: 500 }, details: [] } }
  mocks.getARDashboard.mockResolvedValue(payload)
  mocks.getAPDashboard.mockResolvedValue(payload)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
})

describe('Frontend audit remediation regressions', () => {
  test('toBaseCnyAmount handles explicit baseAmount, CNY passthrough, USD rate rounding, and invalid rates', () => {
    expect(settlementCurrency({ currencyCode: ' usd ' })).toBe('USD')
    expect(toBaseCnyAmount(100, { currencyCode: 'CNY' })).toBe(100)
    expect(toBaseCnyAmount(100, { currencyCode: 'USD', exchangeRate: 7.245 })).toBe(724.5)
    expect(toBaseCnyAmount(100, { currencyCode: 'USD', exchangeRate: 7.245 }, 712.34)).toBe(712.34)
    expect(toBaseCnyAmount(100, { currencyCode: 'USD', exchangeRate: 0 })).toBe(0)
    expect(formatSettlementAmount(1234.5, 'USD')).toBe('US$1,234.50')
  })

  test('matchingSettlementBanks and settlementValidationError enforce same-currency bank settlements', () => {
    const accounts = [
      { id: 1, currencyCode: 'CNY' },
      { id: 2, currencyCode: 'USD' },
    ]
    expect(matchingSettlementBanks(accounts, { currencyCode: 'USD' })).toEqual([{ id: 2, currencyCode: 'USD' }])
    expect(settlementValidationError({ currencyCode: 'USD', exchangeRate: 0, paymentMethod: 'bank_transfer', bankAccountId: 2 }, accounts)).toContain('汇率')
    expect(settlementValidationError({ currencyCode: 'USD', exchangeRate: 7.1, paymentMethod: 'cash', bankAccountId: 2 }, accounts)).toContain('银行')
    expect(settlementValidationError({ currencyCode: 'USD', exchangeRate: 7.1, paymentMethod: 'bank_transfer', bankAccountId: 1 }, accounts)).toContain('USD')
    expect(settlementValidationError({ currencyCode: 'USD', exchangeRate: 7.1, paymentMethod: 'bank_transfer', bankAccountId: 2 }, accounts)).toBe('')
  })

  test('menuIcons.getIconComponent resolves real icon components instead of shadowed placeholder string', () => {
    const icon = getIconComponent('icon-home')
    expect(icon).toBeTruthy()
    expect(typeof icon).not.toBe('string')
    expect(getIconComponent('')).toBeNull()
  })

  test('SettlementDashboard renders AR/AP specific paid and balance column labels', async () => {
    const mountSide = async (side) => {
      wrapper = mount(SettlementDashboard, {
        props: { side },
        global: {
          directives: { loading: () => {} },
          stubs: {
            FinanceQueryCard: true,
            EmptyState: true,
            VoucherDetailModal: true,
            ElInput: true,
            ElFormItem: true,
            ElDatePicker: true,
            ElLink: true,
            ElRow: { template: '<div><slot /></div>' },
            ElCol: { template: '<div><slot /></div>' },
            ElCard: { template: '<div><slot name="header" /><slot /></div>' },
            ElTag: { template: '<span><slot /></span>' },
            ElButton: { template: '<button><slot /></button>' },
            ElTable: { template: '<div><slot /></div>' },
            ElTableColumn: {
              props: ['label', 'prop'],
              template: '<div class="col-header">{{ label }}</div>',
            },
          },
        },
      })
      await flushPromises()
      return wrapper.findAll('.col-header').map((node) => node.text())
    }

    const arLabels = await mountSide('ar')
    expect(arLabels).toContain('已收金额')
    expect(arLabels).toContain('未收金额')
    wrapper.unmount()

    const apLabels = await mountSide('ap')
    expect(apLabels).toContain('已付金额')
    expect(apLabels).toContain('未付金额')
  })
})
