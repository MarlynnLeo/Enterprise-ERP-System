jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
const { pool } = require('../../src/config/db');
const ThemeService = require('../../src/services/auth/ThemeService');

test('direct service writes also force classic settings without relying on controller validation', async () => {
  pool.execute.mockResolvedValue([{ affectedRows: 1 }]);
  await ThemeService.saveUserThemeSettings(7, JSON.stringify({ preset: 'premium', theme: 'dark', primaryColor: '#FFFFFF', fontSize: 16 }));
  expect(pool.execute).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET theme_settings'), [
    JSON.stringify({ theme: 'light', preset: 'workspace', primaryColor: '#2563EB', fontSize: 16 }), 7,
  ]);
});

test('invalid raw service settings cannot persist a disabled preset', async () => {
  pool.execute.mockResolvedValue([{ affectedRows: 1 }]);
  await ThemeService.saveUserThemeSettings(8, '{invalid');
  const [stored, id] = pool.execute.mock.calls.at(-1)[1];
  expect(id).toBe(8);
  expect(JSON.parse(stored)).toEqual({ theme: 'light', preset: 'workspace', primaryColor: '#2563EB', fontSize: 14 });
});
