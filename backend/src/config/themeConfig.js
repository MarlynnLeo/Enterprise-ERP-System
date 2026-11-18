const DEFAULT_THEME_PRESET_ID = 'workspace';
const DEFAULT_FONT_SIZE = 14;
const THEME_MODES = Object.freeze(['light', 'dark']);
const ENABLED_THEME_PRESET_IDS = Object.freeze(['workspace', 'kacon', 'dark']);

// Retain dormant preset definitions so they can be restored later. Only the
// curated unslop presets (classic slate, KACON emerald, dark slate) are enabled.
const THEME_PRESETS = Object.freeze({
  default: Object.freeze({
    id: 'default',
    name: '默认主题',
    primaryColor: '#409EFF',
    mode: 'light',
  }),
  tech: Object.freeze({
    id: 'tech',
    name: '科技主题',
    primaryColor: '#00C3FF',
    mode: 'dark',
  }),
  business: Object.freeze({
    id: 'business',
    name: '商务主题',
    primaryColor: '#2C3E50',
    mode: 'light',
  }),
  vibrant: Object.freeze({
    id: 'vibrant',
    name: '活力主题',
    primaryColor: '#FF6B6B',
    mode: 'light',
  }),
  nature: Object.freeze({
    id: 'nature',
    name: '自然主题',
    primaryColor: '#51CF66',
    mode: 'light',
  }),
  dark: Object.freeze({
    id: 'dark',
    name: '深色主题',
    primaryColor: '#60A5FA',
    mode: 'dark',
  }),
  premium: Object.freeze({
    id: 'premium',
    name: 'Premium Editorial',
    primaryColor: '#E4E4E7',
    mode: 'dark',
  }),
  professional: Object.freeze({
    id: 'professional',
    name: '专业主题',
    primaryColor: '#1F4E79',
    mode: 'light',
  }),
  kacon: Object.freeze({
    id: 'kacon',
    name: 'KACON品牌',
    primaryColor: process.env.DEFAULT_THEME_PRIMARY_COLOR || '#15803D',
    mode: 'light',
  }),
  workspace: Object.freeze({
    id: 'workspace',
    name: '经典主题',
    primaryColor: '#2563EB',
    mode: 'light',
  }),
});

const DEFAULT_THEME_SETTINGS = Object.freeze({
  theme: THEME_PRESETS[DEFAULT_THEME_PRESET_ID].mode,
  preset: DEFAULT_THEME_PRESET_ID,
  primaryColor: THEME_PRESETS[DEFAULT_THEME_PRESET_ID].primaryColor,
  fontSize: DEFAULT_FONT_SIZE,
});

const getDefaultThemeSettings = () => ({ ...DEFAULT_THEME_SETTINGS });

const isThemePreset = (presetId) =>
  typeof presetId === 'string' && ENABLED_THEME_PRESET_IDS.includes(presetId);

const normalizeFontSize = (value) => {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '')
    return DEFAULT_FONT_SIZE;
  const fontSize = Number(value);

  if (!Number.isFinite(fontSize)) {
    return DEFAULT_FONT_SIZE;
  }

  return Math.min(18, Math.max(12, Math.round(fontSize)));
};

const parseThemeSettings = (settings) => {
  if (typeof settings === 'string') {
    try {
      settings = JSON.parse(settings);
    } catch {
      return {};
    }
  }

  return settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {};
};

const normalizeThemeSettings = (settings) => {
  const source = parseThemeSettings(settings);
  const hasExplicitPreset = typeof source.preset === 'string' && source.preset.trim() !== '';
  const presetId = hasExplicitPreset
    ? (isThemePreset(source.preset) ? source.preset : DEFAULT_THEME_PRESET_ID)
    : (isThemePreset(source.theme) ? source.theme : DEFAULT_THEME_PRESET_ID);
  const preset = THEME_PRESETS[presetId] || THEME_PRESETS[DEFAULT_THEME_PRESET_ID];

  return {
    ...DEFAULT_THEME_SETTINGS,
    theme: preset.mode,
    preset: preset.id,
    primaryColor: preset.primaryColor,
    fontSize: normalizeFontSize(source.fontSize),
  };
};

const validateThemeSettings = (settings) => {
  const source = parseThemeSettings(settings);
  const errors = {};

  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    errors.themeSettings = '主题设置格式错误';
    return errors;
  }

  // Archived presets and custom colors from older clients are accepted and
  // normalized to the active curated palette; fontSize is strictly validated.
  if (!Object.hasOwn(source, 'fontSize')) return errors;
  const fontSize = Number(source.fontSize);
  if (
    !['number', 'string'].includes(typeof source.fontSize) ||
    !Number.isFinite(fontSize) ||
    fontSize < 12 ||
    fontSize > 18
  ) {
    errors.fontSize = '字体大小必须在 12 到 18 之间';
  }

  return errors;
};

module.exports = {
  DEFAULT_FONT_SIZE,
  DEFAULT_THEME_PRESET_ID,
  DEFAULT_THEME_SETTINGS,
  ENABLED_THEME_PRESET_IDS,
  THEME_MODES,
  THEME_PRESETS,
  getDefaultThemeSettings,
  isThemePreset,
  normalizeThemeSettings,
  validateThemeSettings,
};
