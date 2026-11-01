import { describe, expect, test } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import financeRoutes from '@/router/modules/finance'
import { buildVoucherLedgerTarget } from '@/views/finance/gl/entries/ledgerNavigation'
import { buildJournalRows } from '@/views/finance/gl/entries/journalGrid'

const router = createRouter({ history: createMemoryHistory(), routes: [{ ...financeRoutes, path: '/finance' }] })

describe('凭证联查账簿路由与业务范围', () => {
  test.each([
    [{ accountCode: '1002' }, 'general', {}],
    [{ accountCode: '1001' }, 'cash', {}],
    [{ accountCode: '222101' }, 'vat', {}],
    [{ accountCode: '2202', supplierId: 73 }, 'payable', { supplierId: 73 }],
    [{ accountCode: '1403', materialId: 92 }, 'quantity', { materialId: 92 }],
  ])('列表分录保留标识并联查已注册的 %s 账簿', (item, type, dimension) => {
    const [row] = buildJournalRows([{ id: 1, entryDate: '2026-10-30', items: [{ id: 12, accountId: 88, ...item }] }])
    const target = buildVoucherLedgerTarget(row, { entryDate: row.entryDate })
    expect(router.resolve(target).name).toBe(`finance-ledger-${type}`)
    expect(target.query).toEqual({ accountId: 88, startMonth: '2026-10', endMonth: '2026-10', ...dimension })
  })

  test('所选会计期间优先于凭证日期，缺少科目时不能打开无范围账簿', () => {
    expect(buildVoucherLedgerTarget({ accountId: 8 }, { entryDate: '2026-09-30', startDate: '2026-10-01', endDate: '2026-12-31' }).query)
      .toEqual({ accountId: 8, startMonth: '2026-10', endMonth: '2026-12' })
    expect(buildVoucherLedgerTarget({ accountCode: '1001' })).toBeNull()
    expect(buildVoucherLedgerTarget()).toBeNull()
  })
})
