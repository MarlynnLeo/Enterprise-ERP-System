/** The classic theme is bundled by main.js; disabled palettes are never loaded. */
import { DEFAULT_THEME_PRESET_ID } from '@/config/themePresets'

export async function ensureThemeCss() {
  return DEFAULT_THEME_PRESET_ID
}

// Compatibility for existing callers. There are no alternate themes to prefetch.
export function prefetchThemeCss() {}
