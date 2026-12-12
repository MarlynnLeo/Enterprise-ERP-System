export const DEFAULT_THEME_PRESET_ID = 'workspace'
export const DEFAULT_FONT_SIZE = 14
export const ENABLED_THEME_PRESET_IDS = Object.freeze(['workspace', 'kacon', 'dark'])

// Archived palettes remain in source; curated unslop presets are enabled.
export const ALL_THEME_PRESET_LIST = Object.freeze([
  {
    id: 'default',
    name: '默认主题',
    description: '标准浅色界面，适合通用办公场景',
    primaryColor: '#409EFF',
    mode: 'light',
    icon: 'Brush'
  },
  {
    id: 'tech',
    name: '科技主题',
    description: '深色高对比界面，适合看板和监控场景',
    primaryColor: '#00C3FF',
    mode: 'dark',
    icon: 'Cpu'
  },
  {
    id: 'business',
    name: '商务主题',
    description: '稳重低饱和配色，适合经营管理场景',
    primaryColor: '#2C3E50',
    mode: 'light',
    icon: 'Briefcase'
  },
  {
    id: 'vibrant',
    name: '活力主题',
    description: '明快配色，适合高频协作和轻量工作台',
    primaryColor: '#FF6B6B',
    mode: 'light',
    icon: 'Promotion'
  },
  {
    id: 'nature',
    name: '自然主题',
    description: '低饱和绿色系，适合长时间浏览',
    primaryColor: '#51CF66',
    mode: 'light',
    icon: 'Pear'
  },
  {
    id: 'dark',
    name: '深色主题',
    description: '纯黑白深色界面，白色高亮，适合夜间和弱光环境',
    primaryColor: '#F4F4F5',
    mode: 'dark',
    icon: 'Moon',
    defaultPageSize: 25
  },
  {
    id: 'premium',
    name: 'Premium Editorial',
    description: '黑白高级杂志风，适合总控大屏和经营驾驶舱',
    // 不可用纯白作 EP 主色（按钮/链接会失效）；用高亮锌灰作可交互主色
    primaryColor: '#E4E4E7',
    mode: 'dark',
    icon: 'SuitcaseLine'
  },
  {
    id: 'professional',
    name: '专业主题',
    description: '企业级扁平化风格，强调清晰和稳定',
    primaryColor: '#1F4E79',
    mode: 'light',
    icon: 'SuitcaseLine'
  },
  {
    id: 'kacon',
    name: 'KACON品牌',
    description: 'KACON 品牌深翡翠绿，适合默认业务操作',
    primaryColor: '#15803D',
    mode: 'light',
    icon: 'OfficeBuilding',
    defaultPageSize: 25
  },
  {
    id: 'workspace',
    name: '经典主题',
    description: '黑白极简浅色界面，紧凑表格布局，适合日常业务操作',
    primaryColor: '#18181B',
    mode: 'light',
    icon: 'Briefcase',
    defaultPageSize: 25
  }
])

export const THEME_PRESET_LIST = Object.freeze(
  ENABLED_THEME_PRESET_IDS
    .map((id) => ALL_THEME_PRESET_LIST.find((preset) => preset.id === id))
    .filter(Boolean)
)

export const THEME_PRESETS = Object.freeze(
  Object.fromEntries(THEME_PRESET_LIST.map((preset) => [preset.id, preset]))
)

export const DEFAULT_THEME_SETTINGS = Object.freeze({
  theme: THEME_PRESETS[DEFAULT_THEME_PRESET_ID].mode,
  preset: DEFAULT_THEME_PRESET_ID,
  primaryColor: THEME_PRESETS[DEFAULT_THEME_PRESET_ID].primaryColor,
  fontSize: DEFAULT_FONT_SIZE
})

export const isThemePreset = (presetId) => typeof presetId === 'string' && Object.hasOwn(THEME_PRESETS, presetId)

export const getThemePreset = (presetId) => {
  return THEME_PRESETS[isThemePreset(presetId) ? presetId : DEFAULT_THEME_PRESET_ID]
}

export const normalizePrimaryColor = (value, fallback = THEME_PRESETS[DEFAULT_THEME_PRESET_ID].primaryColor) => {
  if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) return fallback
  const color = value.toUpperCase()
  return color.length === 4
    ? `#${[...color.slice(1)].map((channel) => channel.repeat(2)).join('')}`
    : color
}

const parseHexColor = (value) => {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    return null
  }

  return [1, 3, 5].map((index) => Number.parseInt(value.slice(index, index + 2), 16))
}

const relativeLuminance = (rgb) => {
  const channels = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })

  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

export const getAccessibleTextColor = (backgroundColor) => {
  const background = parseHexColor(backgroundColor)
  if (!background) return '#FFFFFF'

  const backgroundLuminance = relativeLuminance(background)
  const blackLuminance = 0
  const whiteContrast = 1.05 / (backgroundLuminance + 0.05)
  const blackContrast =
    (Math.max(backgroundLuminance, blackLuminance) + 0.05) /
    (Math.min(backgroundLuminance, blackLuminance) + 0.05)

  return blackContrast >= whiteContrast ? '#000000' : '#FFFFFF'
}

// A brand fill and text on a pale surface need different tones. Derive the text
// against every real theme surface, including the tinted status/selection fill.
export const getSemanticContrastPalette = (color, surfaceColors = []) => {
  const rgb = parseHexColor(color) || [64, 158, 255]
  const toHex = (channels) => `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('').toUpperCase()}`
  const mix = (left, right, amount) => left.map((channel, index) => channel + (right[index] - channel) * amount)
  const contrast = (left, right) => {
    const a = relativeLuminance(left)
    const b = relativeLuminance(right)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  const surfaces = surfaceColors.map(parseHexColor).filter(Boolean)
  if (!surfaces.length) surfaces.push([255, 255, 255])
  const backgrounds = surfaces.flatMap((surface) => [surface, mix(surface, rgb, 0.14)])
  const minimumContrast = (candidate) => Math.min(...backgrounds.map((background) => contrast(candidate, background)))
  const black = [0, 0, 0]
  const white = [255, 255, 255]
  const target = minimumContrast(black) >= minimumContrast(white) ? black : white
  let text = rgb
  // Round each candidate before checking: serialized CSS must meet the target.
  for (let step = 0; step <= 100 && minimumContrast(text) < 4.6; step++) {
    text = mix(rgb, target, step / 100).map(Math.round)
  }
  const on = getAccessibleTextColor(toHex(rgb))
  const fillTarget = on === '#000000' ? white : black
  return {
    text: toHex(text),
    on,
    hover: toHex(mix(rgb, fillTarget, 0.12)),
    active: toHex(mix(rgb, fillTarget, 0.2))
  }
}

const normalizeFontSize = (value) => {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '') return DEFAULT_FONT_SIZE
  const fontSize = Number(value)
  if (!Number.isFinite(fontSize)) {
    return DEFAULT_FONT_SIZE
  }

  return Math.min(18, Math.max(12, Math.round(fontSize)))
}

export const normalizeThemeAppearance = (appearance = {}) => {
  const source = appearance && typeof appearance === 'object' && !Array.isArray(appearance) ? appearance : {}
  const hasExplicitPreset = typeof source.preset === 'string' && source.preset.trim() !== ''
  const presetId = hasExplicitPreset
    ? (isThemePreset(source.preset) ? source.preset : DEFAULT_THEME_PRESET_ID)
    : (isThemePreset(source.theme) ? source.theme : DEFAULT_THEME_PRESET_ID)
  const preset = getThemePreset(presetId)

  // 全站默认密集表字号 14（与主题 CSS SSOT 一致）
  const fontSize = normalizeFontSize(source.fontSize ?? DEFAULT_FONT_SIZE)

  return {
    ...DEFAULT_THEME_SETTINGS,
    theme: preset.mode,
    preset: preset.id,
    primaryColor: preset.primaryColor,
    fontSize
  }
}
