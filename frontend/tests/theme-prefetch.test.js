import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const loaded = vi.hoisted(() => ({ tech: vi.fn(), dark: vi.fn() }))

let themeLoader
beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.doMock('@/assets/themes/pc/tech.css', () => { loaded.tech(); return {} })
  vi.doMock('@/assets/themes/pc/dark.css', () => { loaded.dark(); return {} })
  vi.stubGlobal('requestIdleCallback', vi.fn())
  themeLoader = await import('@/utils/themeLoader')
})

afterEach(() => vi.unstubAllGlobals())

describe('classic theme CSS loading', () => {
  test.each(['workspace', 'tech', 'dark', 'kacon', 'missing', 'constructor', undefined])('resolves %s to the bundled classic CSS without loading archived palettes', async (preset) => {
    expect(await themeLoader.ensureThemeCss(preset)).toBe('workspace')
    expect(loaded.tech).not.toHaveBeenCalled()
    expect(loaded.dark).not.toHaveBeenCalled()
    expect(requestIdleCallback).not.toHaveBeenCalled()
  })

  test.each([false, true])('keeps prefetch disabled with data saving set to %s', async (saveData) => {
    vi.stubGlobal('navigator', { hardwareConcurrency: 2, deviceMemory: 2, connection: { saveData } })
    for (const preset of ['workspace', 'tech', 'dark', 'kacon', 'missing']) {
      themeLoader.prefetchThemeCss(preset)
      themeLoader.prefetchThemeCss(preset)
    }
    await vi.dynamicImportSettled()
    expect(requestIdleCallback).not.toHaveBeenCalled()
    expect(loaded.tech).not.toHaveBeenCalled()
    expect(loaded.dark).not.toHaveBeenCalled()
  })
})
