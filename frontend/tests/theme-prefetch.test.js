import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const loaded = vi.hoisted(() => ({ tech: vi.fn(), dark: vi.fn(), kacon: vi.fn() }))

let themeLoader
beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.doMock('@/assets/themes/pc/tech.css', () => { loaded.tech(); return {} })
  vi.doMock('@/assets/themes/pc/dark.css', () => { loaded.dark(); return {} })
  vi.doMock('@/assets/themes/pc/kacon.css', () => { loaded.kacon(); return {} })
  vi.stubGlobal('requestIdleCallback', vi.fn((cb) => cb()))
  themeLoader = await import('@/utils/themeLoader')
})

afterEach(() => vi.unstubAllGlobals())

describe('curated theme CSS loading', () => {
  test.each(['workspace', 'tech', 'missing', 'constructor', undefined])('resolves %s to the bundled classic CSS without loading archived palettes', async (preset) => {
    expect(await themeLoader.ensureThemeCss(preset)).toBe('workspace')
    expect(loaded.tech).not.toHaveBeenCalled()
    expect(loaded.dark).not.toHaveBeenCalled()
    expect(loaded.kacon).not.toHaveBeenCalled()
  })

  test('loads enabled alternate themes once on demand', async () => {
    expect(await themeLoader.ensureThemeCss('dark')).toBe('dark')
    expect(await themeLoader.ensureThemeCss('dark')).toBe('dark')
    expect(loaded.dark).toHaveBeenCalledTimes(1)

    expect(await themeLoader.ensureThemeCss('kacon')).toBe('kacon')
    expect(loaded.kacon).toHaveBeenCalledTimes(1)
    expect(loaded.tech).not.toHaveBeenCalled()
  })

  test('prefetches enabled alternate themes when saveData is off and skips when saveData is on', async () => {
    vi.stubGlobal('navigator', { connection: { saveData: true } })
    themeLoader.prefetchThemeCss('dark')
    themeLoader.prefetchThemeCss('tech')
    await vi.dynamicImportSettled()
    expect(requestIdleCallback).not.toHaveBeenCalled()
    expect(loaded.dark).not.toHaveBeenCalled()

    vi.stubGlobal('navigator', { connection: { saveData: false } })
    themeLoader.prefetchThemeCss('workspace')
    themeLoader.prefetchThemeCss('tech')
    expect(requestIdleCallback).not.toHaveBeenCalled()

    themeLoader.prefetchThemeCss('dark')
    themeLoader.prefetchThemeCss('dark')
    await vi.dynamicImportSettled()
    expect(requestIdleCallback).toHaveBeenCalledTimes(1)
    expect(loaded.dark).toHaveBeenCalledTimes(1)
    expect(loaded.tech).not.toHaveBeenCalled()
  })
})
