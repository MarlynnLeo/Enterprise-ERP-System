import { describe, expect, test, vi } from 'vitest'
import { collectApiPages } from '@/utils/apiHelper'
import { findExactScanMatch } from '@/utils/scanLookup'

const response = (list, total) => ({ data: { list, total } })
describe('mobile complete lookup pagination', () => {
  test('collects all smaller server pages, deduplicates and preserves filters', async () => {
    const fetch = vi.fn().mockImplementation(async ({ page }) => response([{ id: page, code: `MAT-${page}` }], 5))
    const rows = await collectApiPages(fetch, { status: 'in_progress', pageSize: 100 })
    expect(rows.map(item => item.id)).toEqual([1, 2, 3, 4, 5])
    expect(fetch).toHaveBeenLastCalledWith({ status: 'in_progress', page: 5, pageSize: 100, limit: 100 })
  })

  test('finds the exact scan identity after an endpoint caps its requested page', async () => {
    const fetch = vi.fn().mockImplementation(async ({ page }) => response([{ id: page, code: page === 5 ? 'MAT-5' : `X-MAT-${page}` }], 5))
    expect(await findExactScanMatch(fetch, 'MAT-5')).toEqual({ id: 5, code: 'MAT-5' })
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  test.each(['collect', 'scan'])('%s stops a repeated page without an infinite request loop', async mode => {
    const fetch = vi.fn().mockResolvedValue(response([{ id: 1, code: 'OTHER' }], 100))
    const result = mode === 'collect' ? await collectApiPages(fetch) : await findExactScanMatch(fetch, 'TARGET')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result).toEqual(mode === 'collect' ? [{ id: 1, code: 'OTHER' }] : null)
  })

  test.each(['collect', 'scan'])('%s stops paging when its page or account leaves', async mode => {
    let current = true
    const fetch = vi.fn().mockImplementation(async () => { current = false; return response([{ id: 1, code: 'TARGET' }], 5) })
    const result = mode === 'collect' ? await collectApiPages(fetch, {}, () => current) : await findExactScanMatch(fetch, 'TARGET', { isCurrent: () => current })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(result).toEqual(mode === 'collect' ? [] : null)
  })
})
