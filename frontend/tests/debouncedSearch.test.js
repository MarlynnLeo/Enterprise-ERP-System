import { effectScope } from 'vue'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'

describe('createDebouncedRemoteSearch', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('runs immediately on empty query and debounces non-empty queries', async () => {
    vi.useFakeTimers()
    const handler = vi.fn(async (q) => `ok:${q}`)
    const scope = effectScope()
    const search = scope.run(() => createDebouncedRemoteSearch(handler, 250))

    await expect(search('')).resolves.toBe('ok:')
    expect(handler).toHaveBeenCalledExactlyOnceWith('')

    const pendingA = search('A')
    const pendingB = search('AB')
    expect(handler).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(249)
    expect(handler).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1)
    await expect(pendingB).resolves.toBe('ok:AB')
    expect(handler).toHaveBeenCalledTimes(2)
    expect(handler).toHaveBeenLastCalledWith('AB')
    expect(pendingA).toBeInstanceOf(Promise)
    scope.stop()
  })

  test('cancels pending timer when effect scope disposes', async () => {
    vi.useFakeTimers()
    const handler = vi.fn()
    const scope = effectScope()
    const search = scope.run(() => createDebouncedRemoteSearch(handler, 250))

    search('delayed')
    scope.stop()
    await vi.advanceTimersByTimeAsync(300)
    expect(handler).not.toHaveBeenCalled()
  })
})
