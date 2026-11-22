import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import postcss from 'postcss'
import { collectRootTokens } from '../../scripts/check-theme-tokens.mjs'
import {
  ALL_THEME_PRESET_LIST,
  DEFAULT_THEME_SETTINGS,
  getAccessibleTextColor,
  getSemanticContrastPalette,
  normalizePrimaryColor,
  normalizeThemeAppearance
} from '@/config/themePresets'

const themesDirectory = resolve(process.cwd(), 'src/assets/themes/pc')

const readTheme = (id) => readFileSync(resolve(themesDirectory, `${id}.css`), 'utf8')

const parseHexColor = (value) => {
  const match = value?.match(/^#([0-9a-f]{6})$/i)
  if (!match) return null
  return [0, 2, 4].map((index) => Number.parseInt(match[1].slice(index, index + 2), 16))
}

const relativeLuminance = (value) => {
  const rgb = parseHexColor(value)
  if (!rgb) return null

  return rgb.reduce((sum, channel, index) => {
    const normalized = channel / 255
    const linear = normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4
    return sum + linear * [0.2126, 0.7152, 0.0722][index]
  }, 0)
}

const contrastRatio = (foreground, background) => {
  const foregroundLuminance = relativeLuminance(foreground)
  const backgroundLuminance = relativeLuminance(background)
  if (foregroundLuminance === null || backgroundLuminance === null) return 0

  const lighter = Math.max(foregroundLuminance, backgroundLuminance)
  const darker = Math.min(foregroundLuminance, backgroundLuminance)
  return (lighter + 0.05) / (darker + 0.05)
}

const readToken = (tokens, token, seen = new Set()) => {
  if (seen.has(token)) return undefined
  seen.add(token)
  const value = tokens.get(token)
  if (/^#[0-9a-f]{6}$/i.test(value || '')) return value
  const reference = value?.match(/^var\(\s*(--[\w-]+)\s*\)$/)
  return reference ? readToken(tokens, reference[1], seen) : undefined
}

describe('theme system', () => {
  test.each(ALL_THEME_PRESET_LIST)('$id declares a scoped root and accessible primary text', (preset) => {
    const css = readTheme(preset.id)
    const token = css.match(/--color-on-primary:\s*(#[0-9a-fA-F]{6})/)

    expect(css).toContain(`:root[data-theme="${preset.id}"]`)
    expect(token?.[1]).toBeTruthy()
    // 对比度至少 4.5:1；允许主题用近黑（如 premium #09090B）替代纯黑
    expect(contrastRatio(token[1], preset.primaryColor)).toBeGreaterThanOrEqual(4.5)
  })

  test.each(ALL_THEME_PRESET_LIST)('normalizes persisted $id to enabled palette and preserves the chosen font', (preset) => {
    const enabled = ['workspace', 'kacon', 'dark'].includes(preset.id)
    expect(normalizeThemeAppearance({ preset: preset.id, theme: 'dark', primaryColor: '#123456', fontSize: 16 }))
      .toEqual({
        ...DEFAULT_THEME_SETTINGS,
        theme: enabled ? preset.mode : DEFAULT_THEME_SETTINGS.theme,
        preset: enabled ? preset.id : DEFAULT_THEME_SETTINGS.preset,
        primaryColor: enabled ? preset.primaryColor : DEFAULT_THEME_SETTINGS.primaryColor,
        fontSize: 16
      })
  })

  test('contrast helper supports light and dark custom colors', () => {
    expect(getAccessibleTextColor('#FFFFFF')).toBe('#000000')
    expect(getAccessibleTextColor('#050505')).toBe('#FFFFFF')
    expect(contrastRatio(getAccessibleTextColor('#409EFF'), '#409EFF')).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(getAccessibleTextColor('#FFFFFF'), '#FFFFFF')).toBeGreaterThanOrEqual(4.5)
  })

  test.each(ALL_THEME_PRESET_LIST)('$id preserves semantic contrast on surfaces and throughout button gradients', (preset) => {
    const tokens = collectRootTokens([postcss.parse(readTheme(preset.id))], preset.id)
    const surfaces = ['base', 'section', 'page', 'hover'].map((name) => readToken(tokens, `--color-bg-${name}`)).filter(Boolean)
    const mix = (left, right, weight) => `#${parseHexColor(left).map((channel, index) =>
      Math.round(channel * (1 - weight) + parseHexColor(right)[index] * weight).toString(16).padStart(2, '0')).join('')}`
    for (const type of ['primary', 'success', 'warning', 'danger', 'info']) {
      const color = readToken(tokens, `--color-${type}`)
      const palette = getSemanticContrastPalette(color, surfaces)
      for (const surface of surfaces) {
        for (const tint of [0, 0.12, 0.14]) {
          expect(contrastRatio(palette.text, mix(surface, color, tint)), `${preset.id} ${type} text on ${surface}`).toBeGreaterThanOrEqual(4.5)
        }
      }
      for (const fill of [color, palette.hover, palette.active]) {
        for (const step of [0, 0.25, 0.5, 0.75, 1]) {
          expect(contrastRatio(palette.on, mix(color, fill, step)), `${preset.id} ${type} fill`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  test.each(['dark', 'tech'])('%s keeps selected surfaces dark and readable', (id) => {
    const tokens = collectRootTokens([postcss.parse(readTheme(id))], id)
    const background = readToken(tokens, '--color-primary-light-9')
    expect(relativeLuminance(background)).toBeLessThan(0.05)
    expect(contrastRatio(readToken(tokens, '--color-text-primary'), background)).toBeGreaterThanOrEqual(4.5)
  })

  test.each(['default', 'business', 'vibrant'])('%s info tags use the contrast tone on their tinted background', (id) => {
    const tokens = collectRootTokens([
      postcss.parse(readTheme('theme-compat')),
      postcss.parse(readTheme(id))
    ], id)
    const surfaces = ['base', 'section', 'page', 'hover'].map((name) => readToken(tokens, `--color-bg-${name}`)).filter(Boolean)
    const info = readToken(tokens, '--color-info')
    tokens.set('--color-info-text', getSemanticContrastPalette(info, surfaces).text)
    const tint = parseHexColor(readToken(tokens, '--color-bg-base')).map((channel, index) =>
      Math.round(channel * 0.88 + parseHexColor(info)[index] * 0.12))
    const background = `#${tint.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
    expect(contrastRatio(readToken(tokens, '--theme-status-info-color'), background)).toBeGreaterThanOrEqual(4.6)
  })

  test('vibrant plain warning buttons retain readable text on the actual palette fill', () => {
    const tokens = collectRootTokens([postcss.parse(readTheme('vibrant'))], 'vibrant')
    const surfaces = ['base', 'section', 'page', 'hover'].map((name) => readToken(tokens, `--color-bg-${name}`)).filter(Boolean)
    const palette = getSemanticContrastPalette(readToken(tokens, '--color-warning'), surfaces)
    expect(contrastRatio(palette.text, readToken(tokens, '--color-warning-light'))).toBeGreaterThanOrEqual(4.6)
  })

  test('normalizes invalid primary colors instead of keeping stale derivatives', () => {
    expect(normalizePrimaryColor('red', '#51CF66')).toBe('#51CF66')
    expect(normalizePrimaryColor('#fff', '#51CF66')).toBe('#FFFFFF')
    expect(normalizePrimaryColor('', '#51CF66')).toBe('#51CF66')
    expect(normalizePrimaryColor('#aabbcc', '#51CF66')).toBe('#AABBCC')
    expect(normalizeThemeAppearance({ preset: 'nature', primaryColor: 'red' }).primaryColor).toBe('#2563EB')
  })

  test.each(ALL_THEME_PRESET_LIST)('$id keeps content text tokens readable', (preset) => {
    const css = readTheme(preset.id)
    const tokens = collectRootTokens([postcss.parse(css)], preset.id)
    const background = readToken(tokens, '--color-bg-base')
    const textTokens = [
      '--color-text-primary',
      '--color-text-regular',
      '--color-text-secondary',
      '--color-text-placeholder',
      '--color-text-muted'
    ]

    expect(background).toBeTruthy()
    textTokens.forEach((token) => {
      const value = readToken(tokens, token)
      expect(value, `${preset.id} is missing ${token}`).toBeTruthy()
      expect(contrastRatio(value, background), `${preset.id} ${token}`).toBeGreaterThanOrEqual(4.5)
    })
  })

  test('themes do not force text color or typography through broad descendants', () => {
    expect(readTheme('vibrant')).not.toMatch(/\.header\s+\*/)
    expect(readTheme('nature')).not.toMatch(/\.header\s+\*/)
    expect(readTheme('professional')).not.toMatch(/\[data-theme="professional"\]\s+\*/)
  })

  test('theme-components owns shared layout shell density for all themes', () => {
    const components = readFileSync(resolve(themesDirectory, 'theme-components.css'), 'utf8')
    // 布局/密度必须在 [data-theme] 共享壳，禁止只写在 kacon
    expect(components).toContain('[data-theme] .sidebar-menu')
    expect(components).toContain('[data-theme] .app-header')
    expect(components).toContain('[data-theme] .icon-button')
    expect(components).toContain('[data-theme] .user-info')
    expect(components).toContain('--shell-menu-icon-opacity')
    expect(components).toContain('[data-theme] .el-dropdown-menu')
    expect(components).toContain('[data-theme] .el-step__head.is-finish')
    expect(components).toContain('[data-theme] .el-tag--primary')
  })

  test('kacon keeps brand glass and does not solely own menu density', () => {
    const kacon = readTheme('kacon')
    expect(kacon).toContain('--kacon-glass-bg')
    expect(kacon).toContain('backdrop-filter')
    // 菜单水平内缩已上收到 theme-components
    expect(kacon).not.toMatch(/\[data-theme="kacon"\]\s+\.sidebar-menu\s*\{/)
    // 面包屑/表单标签/日期选中已上收
    expect(kacon).not.toMatch(/\[data-theme="kacon"\]\s+\.el-breadcrumb__inner/)
    expect(kacon).not.toMatch(/\[data-theme="kacon"\]\s+\.el-form-item__label/)
    expect(kacon).not.toMatch(/\[data-theme="kacon"\]\s+::-webkit-scrollbar/)
  })

  test('shared compatibility styles load once at startup', () => {
    const loader = readFileSync(resolve(process.cwd(), 'src/utils/themeLoader.js'), 'utf8')
    const main = readFileSync(resolve(process.cwd(), 'src/main.js'), 'utf8')

    expect(main).toContain('theme-compat.css')
    expect(main).toMatch(/import\s+['"]\.\/assets\/themes\/pc\/workspace\.css['"]/)
    expect(main).not.toMatch(/import\s+['"]\.\/assets\/themes\/pc\/(?:dark|tech|kacon)\.css['"]/)
    expect(loader).not.toContain('theme-compat-final.css')
  })

  test('startup mounts even when theme initialization rejects', () => {
    const main = readFileSync(resolve(process.cwd(), 'src/main.js'), 'utf8')

    expect(main).toMatch(/Promise\.allSettled\(\[\s*languageReady\s*,\s*themeReady\s*\]\)/)
    expect(main).toMatch(/status\s*===\s*['"]rejected['"]/)
    expect(main).toMatch(/\.finally\(\(\)\s*=>\s*\{\s*app\.mount\(['"]#app['"]\)/)
  })
})
