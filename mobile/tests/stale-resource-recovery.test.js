import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { reloadForStaleResources } from '@/utils/staleResources'

const reload = vi.fn()
beforeEach(() => {
  sessionStorage.clear()
  reload.mockReset()
  vi.stubGlobal('window', { location: { reload } })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('mobile shared stale resource recovery', () => {
  test('route and component failures share a single reload for the browser session', () => {
    expect(reloadForStaleResources()).toBe(true)
    expect(reloadForStaleResources()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  test.each(['getItem', 'setItem'])('blocked %s offers manual recovery without reloading in a loop', method => {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('storage denied') })
    expect(reloadForStaleResources()).toBe(false)
    expect(reloadForStaleResources()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})
