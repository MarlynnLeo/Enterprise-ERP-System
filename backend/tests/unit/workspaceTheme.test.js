/* global jest, describe, test, expect */
jest.mock('../../src/services/auth/ThemeService', () => ({
  getUserThemeSettings: jest.fn(),
  saveUserThemeSettings: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));

const ThemeService = require('../../src/services/auth/ThemeService');
const { getUserTheme, saveUserTheme, resetUserTheme } = require('../../src/controllers/auth/themeController');
const { normalizeThemeSettings, getDefaultThemeSettings, THEME_PRESETS, ENABLED_THEME_PRESET_IDS, isThemePreset, validateThemeSettings } = require('../../src/config/themeConfig');

const createResponse = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

describe('workspace theme persistence', () => {
  test('keeps the stored workspace ID while exposing the classic theme name', () => {
    expect(THEME_PRESETS.workspace).toMatchObject({ id: 'workspace', name: '经典主题' });
  });
  test('saves and reads the mandatory classic theme with its fixed primary color', async () => {
    const theme = { preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 14 };
    const saveResponse = createResponse();
    await saveUserTheme({ user: { id: 7 }, body: theme }, saveResponse);

    expect(ThemeService.saveUserThemeSettings).toHaveBeenCalledWith(7, expect.any(String));
    expect(saveResponse.json).toHaveBeenCalledWith(expect.objectContaining({ data: theme }));

    const savedTheme = ThemeService.saveUserThemeSettings.mock.calls[0][1];
    expect(JSON.parse(savedTheme)).toEqual(theme);
    ThemeService.getUserThemeSettings.mockResolvedValueOnce(savedTheme);
    const readResponse = createResponse();
    await getUserTheme({ user: { id: 7 } }, readResponse);

    expect(readResponse.json).toHaveBeenCalledWith(expect.objectContaining({ data: theme }));
  });

  test('reset uses the classic default', async () => {
    const response = createResponse();
    await resetUserTheme({ user: { id: 7 } }, response);

    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      data: { preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 14 },
    }));
  });

  test.each(['null', '[]', 'true', '42', '"dark"', '{invalid'])('recovers corrupt stored settings %s', (settings) => {
    expect(normalizeThemeSettings(settings)).toEqual(getDefaultThemeSettings());
  });

  test('accepts old client colors and modes but normalizes them while preserving font size', async () => {
    const response = createResponse();
    await saveUserTheme({ user: { id: 7 }, body: {
      preset: 'workspace', theme: 'dark', primaryColor: '#abc', fontSize: 16,
    } }, response);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
      data: { preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 16 },
    }));
  });

  test('retains dormant definitions and enables only curated presets', () => {
    expect(THEME_PRESETS.premium.primaryColor).toBe('#E4E4E7');
    expect(ENABLED_THEME_PRESET_IDS).toEqual(['workspace', 'kacon', 'dark']);
    for (const preset of Object.keys(THEME_PRESETS)) {
      expect(isThemePreset(preset)).toBe(ENABLED_THEME_PRESET_IDS.includes(preset));
    }
    expect(normalizeThemeSettings({ preset: 'premium', primaryColor: '#FFFFFF', fontSize: 14 })).toEqual({
      preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 14,
    });
  });

  test('unknown and inherited preset names fall back to valid defaults', () => {
    expect(normalizeThemeSettings({ preset: 'constructor' })).toEqual(getDefaultThemeSettings());
    expect(normalizeThemeSettings({ preset: '__proto__', fontSize: null })).toEqual(getDefaultThemeSettings());
  });

  test.each(['   ', [], [16], {}, true])('normalizes malformed stored font size %p and rejects malformed API input', (fontSize) => {
    expect(normalizeThemeSettings({ preset: 'workspace', fontSize }).fontSize).toBe(14);
    expect(validateThemeSettings({ preset: 'workspace', theme: 'light', primaryColor: '#4263EB', fontSize })).toHaveProperty('fontSize');
  });

  test('ignores stale or malformed preset fields and allows changing font size alone', () => {
    expect(normalizeThemeSettings({ preset: ['workspace'] })).toEqual(getDefaultThemeSettings());
    expect(validateThemeSettings({ fontSize: 16 })).toEqual({});
    expect(validateThemeSettings(null)).toHaveProperty('themeSettings');
    expect(validateThemeSettings([])).toHaveProperty('themeSettings');
  });

  test.each(Object.keys(THEME_PRESETS))('preset %s persists only when enabled or falls back to workspace', async preset => {
    const response = createResponse();
    await saveUserTheme({ user: { id: 7 }, body: { preset, theme: 'dark', primaryColor: '#000000', fontSize: 18 } }, response);
    const saved = ThemeService.saveUserThemeSettings.mock.calls.at(-1)[1];
    const expectedPreset = ENABLED_THEME_PRESET_IDS.includes(preset)
      ? THEME_PRESETS[preset]
      : THEME_PRESETS.workspace;
    expect(JSON.parse(saved)).toEqual({
      preset: expectedPreset.id,
      theme: expectedPreset.mode,
      primaryColor: expectedPreset.primaryColor,
      fontSize: 18,
    });
  });

  test('legacy stored choices and out-of-range sizes normalize on read', async () => {
    ThemeService.getUserThemeSettings.mockResolvedValueOnce(JSON.stringify({ preset: 'tech', theme: 'dark', primaryColor: '#00C3FF', fontSize: 25 }));
    const response = createResponse();
    await getUserTheme({ user: { id: 7 } }, response);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ data: { preset: 'workspace', theme: 'light', primaryColor: '#2563EB', fontSize: 18 } }));
  });
});
