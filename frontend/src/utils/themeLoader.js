/**
 * Classic workspace CSS is bundled by main.js; enabled alternate presets load on demand.
 * Archived palettes are never loaded.
 */
import { DEFAULT_THEME_PRESET_ID, isThemePreset } from '@/config/themePresets'

const THEME_STYLE_LOADERS = Object.freeze({
  dark: () => import('@/assets/themes/pc/dark.css'),
  kacon: () => import('@/assets/themes/pc/kacon.css')
})

const loadedThemePromises = new Map()
const scheduledPrefetches = new Set()

export async function ensureThemeCss(presetId) {
  const target = isThemePreset(presetId) ? presetId : DEFAULT_THEME_PRESET_ID
  if (target === DEFAULT_THEME_PRESET_ID) {
    return DEFAULT_THEME_PRESET_ID
  }

  const loader = Object.hasOwn(THEME_STYLE_LOADERS, target) ? THEME_STYLE_LOADERS[target] : null
  if (!loader) {
    return DEFAULT_THEME_PRESET_ID
  }

  let pending = loadedThemePromises.get(target)
  if (!pending) {
    pending = Promise.resolve()
      .then(() => loader())
      .then(() => target)
      .catch((error) => {
        loadedThemePromises.delete(target)
        throw error
      })
    loadedThemePromises.set(target, pending)
  }

  return pending
}

export function prefetchThemeCss(presetId) {
  if (!isThemePreset(presetId) || presetId === DEFAULT_THEME_PRESET_ID) return
  if (loadedThemePromises.has(presetId) || scheduledPrefetches.has(presetId)) return
  if (typeof navigator !== 'undefined' && navigator?.connection?.saveData) return

  scheduledPrefetches.add(presetId)
  const run = () => {
    ensureThemeCss(presetId).catch(() => {
      scheduledPrefetches.delete(presetId)
    })
  }

  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run)
  } else {
    setTimeout(run, 120)
  }
}
