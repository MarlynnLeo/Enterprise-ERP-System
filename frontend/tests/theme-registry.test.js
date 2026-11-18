import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import {
  ALL_THEME_PRESET_LIST,
  DEFAULT_THEME_SETTINGS,
  ENABLED_THEME_PRESET_IDS as frontendEnabledIds,
  THEME_PRESETS,
  THEME_PRESET_LIST,
  isThemePreset,
  normalizeThemeAppearance
} from '@/config/themePresets'
import { themes as mobileThemes } from '../../mobile/src/config/themes.js'

const require = createRequire(import.meta.url)
const {
  ENABLED_THEME_PRESET_IDS,
  THEME_PRESETS: backendThemes,
  isThemePreset: isBackendThemePreset,
  normalizeThemeSettings
} = require('../../backend/src/config/themeConfig.js')
const readCss = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const readColor = (css, token) => css.match(new RegExp(`${token}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1]?.toUpperCase()

describe('theme registry consistency across clients and persistence', () => {
  test('curated unslop presets are enabled consistently on desktop, mobile and the server', () => {
    const ids = THEME_PRESET_LIST.map((theme) => theme.id).sort()
    expect(ids).toEqual(['dark', 'kacon', 'workspace'])
    expect([...frontendEnabledIds].sort()).toEqual(ids)
    expect(mobileThemes.map((theme) => theme.name).sort()).toEqual(ids)
    expect([...ENABLED_THEME_PRESET_IDS].sort()).toEqual(ids)
  })

  test.each(ALL_THEME_PRESET_LIST)('$id has consistent enabled status and migration across desktop and persistence', ({ id }) => {
    const enabled = ['workspace', 'kacon', 'dark'].includes(id)
    expect(isThemePreset(id)).toBe(enabled)
    expect(isBackendThemePreset(id)).toBe(enabled)
    const saved = { preset: id, theme: 'dark', primaryColor: '#abc', fontSize: 16 }
    const expectedPreset = enabled ? THEME_PRESETS[id] : DEFAULT_THEME_SETTINGS
    const expected = {
      ...DEFAULT_THEME_SETTINGS,
      theme: enabled ? expectedPreset.mode : DEFAULT_THEME_SETTINGS.theme,
      preset: enabled ? expectedPreset.id : DEFAULT_THEME_SETTINGS.preset,
      primaryColor: enabled ? expectedPreset.primaryColor : DEFAULT_THEME_SETTINGS.primaryColor,
      fontSize: 16
    }
    expect(normalizeThemeAppearance(saved)).toEqual(expected)
    expect(normalizeThemeSettings(saved)).toEqual(expected)
  })

  test.each(ALL_THEME_PRESET_LIST)('retains the $id palette definitions and stylesheets', (preset) => {
    expect(backendThemes[preset.id].name).toBe(preset.name)
    expect(backendThemes[preset.id].mode).toBe(preset.mode)
    expect(readColor(readCss(`../src/assets/themes/pc/${preset.id}.css`), '--color-primary')).toBe(preset.primaryColor)
    expect(readColor(readCss(`../../mobile/src/styles/themes/${preset.id}.css`), '--color-primary')).toBe(preset.primaryColor)
  })

  test.each(THEME_PRESET_LIST)('$id has consistent mode, primary color and stylesheet', (preset) => {
    const mobileTheme = mobileThemes.find((theme) => theme.name === preset.id)
    expect(mobileTheme.label).toBe(preset.name)
    expect(backendThemes[preset.id].name).toBe(preset.name)
    const pcCss = readCss(`../src/assets/themes/pc/${preset.id}.css`)
    const mobileCss = readCss(`../../mobile/src/styles/themes/${preset.id}.css`)
    expect(mobileTheme.isDark).toBe(preset.mode === 'dark')
    expect(backendThemes[preset.id].mode).toBe(preset.mode)
    expect(mobileTheme.preview.primary.toUpperCase()).toBe(preset.primaryColor.toUpperCase())
    if (preset.id !== 'kacon' || !process.env.DEFAULT_THEME_PRIMARY_COLOR) {
      expect(backendThemes[preset.id].primaryColor.toUpperCase()).toBe(preset.primaryColor.toUpperCase())
    }
    expect(readColor(pcCss, '--color-primary')).toBe(preset.primaryColor.toUpperCase())
    expect(readColor(mobileCss, '--color-primary')).toBe(preset.primaryColor.toUpperCase())
    expect(readColor(mobileCss, '--color-accent')).toBe(mobileTheme.preview.accent.toUpperCase())
    expect(readColor(mobileCss, '--bg-primary')).toBe(mobileTheme.preview.bg.toUpperCase())
  })

  test('preserves the classic workspace identity as default', () => {
    const preset = THEME_PRESET_LIST.find((theme) => theme.id === 'workspace')
    expect(preset.name).toBe('经典主题')
    expect(preset.description).toBe('清晰紧凑的表格布局，适合日常业务操作')
    expect(mobileThemes.find((theme) => theme.name === 'workspace').description).toBe(preset.description)
  })

  test('mobile primary buttons consume the custom-color contrast token', () => {
    const mobileBase = readCss('../../mobile/src/styles/themes/_base.css')
    expect(mobileBase).toMatch(/--van-button-primary-color:\s*var\(--color-on-primary\)/)
  })
})
