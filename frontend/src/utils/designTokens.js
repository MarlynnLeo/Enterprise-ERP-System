const FALLBACK_COLORS = Object.freeze({
  primary: '#2563EB',
  success: '#047857',
  warning: '#B45309',
  danger: '#DC2626',
  info: '#5E554A',
  textPrimary: '#1F1B16',
  textSecondary: '#3D362E',
  textMuted: '#5E554A',
  border: '#DFD8CC',
  borderLight: '#ECE6DA',
  surface: '#FDFBF7',
  page: '#F7F4EE',
  overlay: 'rgba(31, 27, 22, 0.92)',
  white: '#FFFFFF',
  black: '#1F1B16',
  purple: '#4F46E5',
  orange: '#C2410C',
  pink: '#9F1239',
  cyan: '#0E7490'
})

const CSS_TOKEN_MAP = Object.freeze({
  primary: '--color-primary',
  success: '--color-success',
  warning: '--color-warning',
  danger: '--color-danger',
  info: '--color-info',
  textPrimary: '--color-text-primary',
  textSecondary: '--color-text-regular',
  textMuted: '--color-text-secondary',
  border: '--color-border-base',
  borderLight: '--color-border-lighter',
  surface: '--color-bg-base',
  page: '--color-bg-page',
  purple: '--ds-purple',
  orange: '--ds-orange',
  pink: '--ds-pink',
  cyan: '--ds-cyan'
})

export const cssVar = (token) => `var(${CSS_TOKEN_MAP[token] || token})`

export const getCssTokenValue = (token, fallback = FALLBACK_COLORS[token]) => {
  if (typeof window === 'undefined' || !window.document?.documentElement) {
    return fallback
  }

  const cssName = CSS_TOKEN_MAP[token] || token
  const value = window
    .getComputedStyle(window.document.documentElement)
    .getPropertyValue(cssName)
    .trim()

  return value || fallback
}

export const getChartPalette = () => [
  getCssTokenValue('primary'),
  getCssTokenValue('success'),
  getCssTokenValue('warning'),
  getCssTokenValue('info'),
  getCssTokenValue('orange'),
  getCssTokenValue('cyan'),
  getCssTokenValue('danger'),
  getCssTokenValue('purple')
]

export const alphaColor = (token, alpha = 1) => {
  const value = getCssTokenValue(token)
  const normalizedAlpha = Math.max(0, Math.min(1, Number(alpha)))

  if (/^#[0-9a-f]{6}$/i.test(value)) {
    const red = parseInt(value.slice(1, 3), 16)
    const green = parseInt(value.slice(3, 5), 16)
    const blue = parseInt(value.slice(5, 7), 16)
    return `rgba(${red}, ${green}, ${blue}, ${normalizedAlpha})`
  }

  if (/^rgb\(/i.test(value)) {
    return value.replace(/^rgb\((.*)\)$/i, `rgba($1, ${normalizedAlpha})`)
  }

  return value
}

export const getStatusColor = (status) => {
  const map = {
    success: 'success',
    completed: 'success',
    passed: 'success',
    warning: 'warning',
    pending: 'warning',
    processing: 'primary',
    info: 'info',
    error: 'danger',
    danger: 'danger',
    failed: 'danger',
    cancelled: 'info'
  }

  return getCssTokenValue(map[status] || status || 'primary')
}

export const chartTheme = () => ({
  text: getCssTokenValue('textSecondary'),
  axis: getCssTokenValue('border'),
  splitLine: getCssTokenValue('borderLight'),
  surface: getCssTokenValue('surface'),
  tooltipBg: FALLBACK_COLORS.overlay,
  tooltipText: FALLBACK_COLORS.white,
  palette: getChartPalette()
})
