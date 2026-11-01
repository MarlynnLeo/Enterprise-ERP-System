import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import api from '@/api'

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline })
  return { promise, resolve, reject }
}

describe('mobile theme runtime', () => {
  let themeModule
  beforeEach(async () => {
    vi.resetModules()
    vi.resetAllMocks()
    localStorage.clear()
    document.documentElement.removeAttribute('style')
    document.documentElement.removeAttribute('data-theme')
    api.post.mockResolvedValue({})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    themeModule = await import('@/composables/useTheme')
    themeModule.initTheme()
  })

  test('uses the workspace palette color for state, DOM, cache and server settings', async () => {
    const theme = themeModule.useTheme()
    expect(await theme.setTheme('workspace')).toBe(true)
    expect(theme.currentTheme.value.preview.primary).toBe('#2563EB')
    expect(document.documentElement.dataset.theme).toBe('workspace')
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#2563EB')
    expect(JSON.parse(localStorage.getItem('theme_settings')).primaryColor).toBe('#2563EB')
    expect(api.post).toHaveBeenCalledWith('/auth/theme', {
      preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 14
    }, { signal: expect.any(AbortSignal) })
    expect(theme.availableThemes.value.map(preset => preset.name)).toEqual(['workspace'])
    expect(theme.isDark.value).toBe(false)
    expect(document.documentElement.style.colorScheme).toBe('light')
  })

  test.each(['kacon', 'dark', 'tech', 'premium', 'nature', 'default', 'business', 'professional', 'vibrant'])('migrates inactive cached %s before displaying the app', preset => {
    localStorage.setItem('theme_settings', JSON.stringify({ preset, theme: 'dark', primaryColor: '#FF0000', fontSize: 16 }))
    document.documentElement.classList.add('dark', 'van-theme-dark')
    themeModule.initTheme()
    expect(document.documentElement.dataset.theme).toBe('workspace')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.classList.contains('van-theme-dark')).toBe(false)
    expect(document.documentElement.classList.contains('van-theme-light')).toBe(true)
    expect(JSON.parse(localStorage.getItem('theme_settings'))).toEqual({
      preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 16
    })
  })

  test('initializes and switches when storage access throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    vi.resetModules()
    themeModule = await import('@/composables/useTheme')
    expect(() => themeModule.initTheme()).not.toThrow()
    expect(await themeModule.useTheme().setTheme('workspace')).toBe(true)
    expect(document.documentElement.dataset.theme).toBe('workspace')
  })

  test('keeps the latest choice when an older server read finishes later', async () => {
    const response = deferred()
    api.get.mockReturnValueOnce(response.promise)
    const read = themeModule.loadThemeFromServer()
    await flushPromises()
    await themeModule.useTheme().setTheme('workspace')
    response.resolve({ data: { data: { preset: 'dark' } } })
    expect(await read).toBe(false)
    expect(themeModule.useTheme().currentThemeName.value).toBe('workspace')
  })

  test('serializes account writes without delaying the visual switch', async () => {
    const firstResponse = deferred()
    api.post.mockReturnValueOnce(firstResponse.promise)
    const theme = themeModule.useTheme()
    const first = theme.setTheme('workspace')
    await flushPromises()
    const second = theme.setTheme('workspace', { settings: { fontSize: 16 } })
    await flushPromises()
    expect(document.documentElement.dataset.theme).toBe('workspace')
    expect(api.post).toHaveBeenCalledTimes(1)
    firstResponse.resolve({})
    await Promise.all([first, second])
    expect(api.post.mock.calls.map(([, settings]) => settings.preset)).toEqual(['workspace', 'workspace'])
  })

  test('ignores responses and pending saves from an ended account session', async () => {
    const response = deferred()
    api.get.mockReturnValueOnce(response.promise)
    const read = themeModule.loadThemeFromServer()
    await flushPromises()
    const firstSave = deferred()
    api.post.mockReturnValueOnce(firstSave.promise)
    const first = themeModule.useTheme().setTheme('workspace')
    await flushPromises()
    const second = themeModule.useTheme().setTheme('workspace', { settings: { fontSize: 16 } })
    themeModule.resetThemeForSession()
    response.resolve({ data: { preset: 'premium' } })
    firstSave.resolve({})
    expect(await read).toBe(false)
    expect(await first).toBe(false)
    expect(await second).toBe(false)
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('theme_settings')).toBeNull()
    expect(api.post.mock.calls[0][2].signal.aborted).toBe(true)
    expect(api.get.mock.calls[0][1].signal.aborted).toBe(true)
    expect(themeModule.useTheme().currentThemeName.value).toBe('workspace')
    expect(document.documentElement.dataset.theme).toBe('workspace')
  })

  test('new-account preferences load independently of a canceled old-account save', async () => {
    const oldSave = deferred()
    api.post.mockReturnValueOnce(oldSave.promise)
    const update = themeModule.useTheme().setTheme('workspace', { settings: { primaryColor: '#123456', fontSize: 18 } })
    await flushPromises()
    themeModule.resetThemeForSession()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#2563EB')
    expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('14px')
    api.get.mockResolvedValueOnce({ data: { preset: 'workspace' } })
    expect(await themeModule.loadThemeFromServer()).toBe(true)
    oldSave.resolve({})
    expect(await update).toBe(false)
    expect(themeModule.useTheme().currentThemeName.value).toBe('workspace')
  })

  test('restores the classic theme and discards a custom cached color while preserving font size', async () => {
    localStorage.setItem('theme_settings', JSON.stringify({ preset: 'workspace', primaryColor: '#abc', fontSize: 16 }))
    themeModule.initTheme()
    expect(themeModule.useTheme().currentThemeName.value).toBe('workspace')
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#2563EB')
    expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('16px')
  })

  test.each(['   ', [], [16], {}])('recovers malformed cached font size %p', (fontSize) => {
    localStorage.setItem('theme_settings', JSON.stringify({ preset: 'workspace', fontSize }))
    themeModule.initTheme()
    expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('14px')
  })

  test.each(['default', 'tech', 'business', 'vibrant', 'nature', 'dark', 'premium', 'professional', 'kacon', 'constructor', 'unknown', ['workspace']])('does not switch or save an unregistered selection %p', async (preset) => {
    await themeModule.useTheme().setTheme('workspace', { syncServer: false })
    expect(await themeModule.useTheme().setTheme(preset)).toBe(false)
    expect(themeModule.useTheme().currentThemeName.value).toBe('workspace')
    expect(api.post).not.toHaveBeenCalled()
  })

  test('coalesces per-account loads and reuses only a successful result', async () => {
    const response = deferred()
    api.get.mockReturnValueOnce(response.promise)
    const first = themeModule.loadThemeForUser(7)
    const second = themeModule.loadThemeForUser(7)
    await flushPromises()
    expect(api.get).toHaveBeenCalledTimes(1)
    response.resolve({ data: { preset: 'workspace' } })
    expect(await first).toBe(true)
    expect(await second).toBe(true)
    expect(await themeModule.loadThemeForUser(7)).toBe(true)
    expect(api.get).toHaveBeenCalledTimes(1)
  })

  test('retries a failed account load instead of setting a global loaded flag', async () => {
    api.get.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { preset: 'workspace' } })
    expect(await themeModule.loadThemeForUser(7)).toBe(false)
    expect(await themeModule.loadThemeForUser(7)).toBe(true)
    expect(api.get).toHaveBeenCalledTimes(2)
  })

  test('forces old server presets and custom colors to classic while preserving font size', async () => {
    api.get.mockResolvedValueOnce({ data: { preset: 'tech', theme: 'light', primaryColor: '#112233', fontSize: 16 } })
    expect(await themeModule.loadThemeFromServer()).toBe(true)
    expect(themeModule.useTheme().isDark.value).toBe(false)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#2563EB')
    expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('16px')
    expect(document.documentElement.style.getPropertyValue('--color-on-primary')).toBe('#FFFFFF')
  })

  test('cannot change the fixed classic primary color through custom settings', async () => {
    await themeModule.useTheme().setTheme('workspace', { settings: { primaryColor: '#fff' } })
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#2563EB')
    expect(document.documentElement.style.getPropertyValue('--color-on-primary')).toBe('#FFFFFF')
  })
})
