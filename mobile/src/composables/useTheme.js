/** Theme state, local cache and serialized account persistence. */
import { ref, computed } from 'vue'
import { themes, defaultThemeName, getTheme } from '@/config/themes'
import api from '@/api'
import { extractApiData } from '@/utils/apiHelper'
import { applyAccessibleThemeColors } from '@/utils/themeContrast'

const STORAGE_KEY = 'theme_settings'
const DEFAULT_FONT_SIZE = 14
const isThemeName = (name) => themes.some((theme) => theme.name === name)
const semanticColors = ['primary', 'accent', 'success', 'warning', 'error', 'info']
const paletteFamilies = ['module', 'ds']
const paletteFamilyColors = ['blue', 'indigo', 'cyan', 'purple', 'green', 'red', 'yellow',
  'teal', 'orange', 'pink', 'gray', 'slate']
const correctedColorProperties = ['--color-primary-active', '--text-secondary', '--text-tertiary',
  ...semanticColors.flatMap(name => [`--color-${name}-text`, `--color-on-${name}`]),
  ...paletteFamilies.flatMap(family => paletteFamilyColors.map(name => `--${family}-${name}-text`))]
const paletteInputProperties = ['--bg-primary', '--bg-secondary', '--bg-tertiary',
  ...semanticColors.flatMap(name => [`--color-${name}`, `--color-${name}-bg`]),
  ...paletteFamilies.flatMap(family => paletteFamilyColors.map(name => `--${family}-${name}`))]

const readStoredSettings = () => {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

const normalizeFontSize = (value) => {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return DEFAULT_FONT_SIZE
  const size = Number(value)
  return Number.isFinite(size) ? Math.min(18, Math.max(12, Math.round(size))) : DEFAULT_FONT_SIZE
}

const buildThemeSettings = (themeName, sourceSettings = {}) => {
  const source = sourceSettings && typeof sourceSettings === 'object' && !Array.isArray(sourceSettings) ? sourceSettings : {}
  const hasExplicitPreset = typeof source.preset === 'string' && source.preset.trim() !== ''
  const resolvedName = isThemeName(themeName)
    ? themeName
    : hasExplicitPreset
      ? (isThemeName(source.preset) ? source.preset : defaultThemeName)
      : (isThemeName(source.theme) ? source.theme : defaultThemeName)
  const preset = getTheme(resolvedName)
  return {
    theme: preset.isDark ? 'dark' : 'light',
    preset: preset.name,
    primaryColor: preset.preview.primary.toUpperCase(),
    fontSize: normalizeFontSize(source.fontSize)
  }
}

const persistTheme = (settings) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
  } catch (error) {
    console.warn('[theme] Failed to cache theme settings:', error?.message || error)
  }
}

const currentSettings = ref(buildThemeSettings(null, readStoredSettings()))
const currentThemeName = computed(() => currentSettings.value.preset)
let appearanceRevision = 0
let loadRevision = 0
let sessionRevision = 0
let hasUnsyncedChanges = false
let saveQueue = Promise.resolve()
let sessionRequests = new AbortController()
let loadedForUser = null
let pendingUserLoad = null
let appliedPalette = null

const syncStyleProperty = (style, name, value) => {
  if (style.getPropertyValue(name) === value && !style.getPropertyPriority(name)) return
  if (value) style.setProperty(name, value)
  else style.removeProperty(name)
}

const readPaletteSources = (root) => ({
  inline: JSON.stringify(paletteInputProperties.map(name => [
    root.style.getPropertyValue(name), root.style.getPropertyPriority(name)
  ])),
  className: root.className,
  // Sheet identity changes when a link finishes loading; style text catches Vite/CSS updates.
  sheets: [...root.ownerDocument.querySelectorAll('style, link[rel~="stylesheet"]')].map(node => ({
    node,
    sheet: node.sheet,
    disabled: node.sheet?.disabled,
    media: node.getAttribute('media'),
    content: node.tagName === 'STYLE' ? node.textContent : node.getAttribute('href')
  }))
})

const paletteSourcesMatch = (first, second) => first.inline === second.inline
  && first.className === second.className && first.sheets.length === second.sheets.length
  && first.sheets.every((sheet, index) => {
    const next = second.sheets[index]
    return sheet.node === next.node && sheet.sheet === next.sheet && sheet.disabled === next.disabled
      && sheet.media === next.media && sheet.content === next.content
  })

const applyThemeToDOM = (settings) => {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const isDark = settings.theme === 'dark'
  const activeClasses = isDark ? ['dark', 'van-theme-dark'] : ['light', 'van-theme-light']
  const inactiveClasses = isDark ? ['light', 'van-theme-light'] : ['dark', 'van-theme-dark']
  const paletteKey = `${settings.preset}:${settings.primaryColor}:${settings.theme}`
  const paletteChanged = root !== appliedPalette?.root || paletteKey !== appliedPalette?.key
    || root.getAttribute('data-theme') !== settings.preset
    || inactiveClasses.some((name) => root.classList.contains(name))
    || activeClasses.some((name) => !root.classList.contains(name))

  if (root.getAttribute('data-theme') !== settings.preset) root.setAttribute('data-theme', settings.preset)
  for (const name of inactiveClasses) {
    if (root.classList.contains(name)) root.classList.remove(name)
  }
  for (const name of activeClasses) {
    if (!root.classList.contains(name)) root.classList.add(name)
  }
  syncStyleProperty(root.style, 'color-scheme', isDark ? 'dark' : 'light')
  const themeColorMeta = document.querySelector('meta[name="theme-color"]')
  if (themeColorMeta && themeColorMeta.getAttribute('content') !== settings.primaryColor) {
    themeColorMeta.setAttribute('content', settings.primaryColor)
  }
  syncStyleProperty(root.style, '--font-size-base', `${settings.fontSize}px`)
  syncStyleProperty(root.style, '--color-primary', settings.primaryColor)
  const sources = readPaletteSources(root)
  // Reuse the palette for matching preferences, while repairing every derived token.
  if (paletteChanged || !paletteSourcesMatch(appliedPalette.sources, sources)) {
    for (const name of correctedColorProperties) syncStyleProperty(root.style, name, '')
    applyAccessibleThemeColors(root, settings.primaryColor, getTheme(settings.preset).preview.bg)
    appliedPalette = {
      root, key: paletteKey, sources,
      corrections: correctedColorProperties.map(name => [name, root.style.getPropertyValue(name)])
    }
  }
  for (const [name, value] of appliedPalette.corrections) {
    syncStyleProperty(root.style, name, value)
  }
}

export const useTheme = () => {
  const setTheme = async (themeName, options = {}) => {
    if (!isThemeName(themeName)) return false
    const { syncServer = true, settings: sourceSettings } = options
    const settings = buildThemeSettings(themeName, {
      fontSize: currentSettings.value.fontSize,
      ...sourceSettings
    })
    const revision = ++appearanceRevision
    const session = sessionRevision
    const signal = sessionRequests.signal
    currentSettings.value = settings
    applyThemeToDOM(settings)
    persistTheme(settings)
    if (!syncServer) return true

    hasUnsyncedChanges = true
    const task = saveQueue.then(async () => {
      if (session !== sessionRevision) return false
      await api.post('/auth/theme', settings, { signal })
      return session === sessionRevision
    })
    saveQueue = task.catch(() => {})
    try {
      const synced = await task
      if (synced && revision === appearanceRevision) hasUnsyncedChanges = false
      return synced
    } catch (error) {
      if (session !== sessionRevision) return false
      console.warn('[theme] Failed to sync theme settings:', error?.message || error)
      return false
    }
  }

  const setFontSize = (fontSize, options = {}) => {
    return setTheme(currentSettings.value.preset, {
      ...options,
      settings: {
        ...options.settings,
        fontSize
      }
    })
  }

  const resetTheme = (options = {}) => {
    return setTheme(defaultThemeName, {
      ...options,
      settings: { fontSize: DEFAULT_FONT_SIZE }
    })
  }

  return {
    currentTheme: computed(() => getTheme(currentThemeName.value)),
    currentThemeName,
    fontSize: computed(() => currentSettings.value.fontSize),
    availableThemes: computed(() => themes),
    isDark: computed(() => currentSettings.value.theme === 'dark'),
    setTheme,
    setFontSize,
    resetTheme
  }
}

export const initTheme = () => {
  const settings = buildThemeSettings(null, readStoredSettings())
  currentSettings.value = settings
  applyThemeToDOM(settings)
  persistTheme(settings)
}

export const loadThemeFromServer = async () => {
  const revision = appearanceRevision
  const load = ++loadRevision
  const session = sessionRevision
  const signal = sessionRequests.signal
  const isCurrent = () => revision === appearanceRevision && load === loadRevision && session === sessionRevision
  try {
    await saveQueue
    if (!isCurrent() || hasUnsyncedChanges) return false
    const response = await api.get('/auth/theme', { signal })
    if (!isCurrent()) return false
    const serverSettings = extractApiData(response, {})
    const hasExplicitPreset = typeof serverSettings?.preset === 'string' && serverSettings.preset.trim() !== ''
    const preset = hasExplicitPreset
      ? (isThemeName(serverSettings.preset) ? serverSettings.preset : defaultThemeName)
      : (isThemeName(serverSettings?.theme) ? serverSettings.theme : defaultThemeName)
    await useTheme().setTheme(preset, { syncServer: false, settings: serverSettings })
    return true
  } catch (error) {
    if (session !== sessionRevision) return false
    console.warn('[theme] Failed to load server theme settings:', error?.message || error)
    return false
  }
}

export const resetThemeForSession = () => {
  sessionRequests.abort()
  sessionRequests = new AbortController()
  saveQueue = Promise.resolve()
  loadedForUser = null
  pendingUserLoad = null
  sessionRevision++
  appearanceRevision++
  loadRevision++
  hasUnsyncedChanges = false
  currentSettings.value = buildThemeSettings(defaultThemeName)
  applyThemeToDOM(currentSettings.value)
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage can be disabled; invalidating in-memory work still isolates sessions.
  }
}

export const loadThemeForUser = (userId) => {
  if (userId == null) return Promise.resolve(false)
  if (loadedForUser === userId) return Promise.resolve(true)
  if (pendingUserLoad?.userId === userId) return pendingUserLoad.promise
  const request = { userId, session: sessionRevision, promise: null }
  request.promise = loadThemeFromServer().then((loaded) => {
    if (request.session !== sessionRevision) return false
    if (loaded) loadedForUser = userId
    return loaded
  }).finally(() => {
    if (pendingUserLoad === request) pendingUserLoad = null
  })
  pendingUserLoad = request
  return request.promise
}
