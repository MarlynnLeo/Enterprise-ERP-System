/* global describe, expect, test */

const PasswordSecurity = require('../../src/utils/passwordSecurity');

describe('PasswordSecurity policy (hardened production baseline)', () => {
  test.each([
    [null, '密码格式无效'],
    [{ value: 'not-a-string' }, '密码格式无效'],
    ['', '密码不能为空'],
    ['   ', '密码不能为空'],
  ])('rejects invalid/empty password input %#', (password, expectedError) => {
    const result = PasswordSecurity.validatePasswordStrength(password);

    expect(result.isValid).toBe(false);
    expect(result.errors.join(' ')).toContain(expectedError);
  });

  test.each([
    ['123456', '不能少于 8 位'],
    ['a', '不能少于 8 位'],
    ['admin', '不能少于 8 位'],
    ['12345678', '弱口令'],
    ['admin123', '弱口令'],
    ['aaaaaaaa', '不同字符'],
    ['abcdefgh', '两类'],
    ['中'.repeat(25), '超过 72 字节'],
  ])('rejects weak or non-compliant password %s', (password, expectedError) => {
    const result = PasswordSecurity.validatePasswordStrength(password);
    expect(result.isValid).toBe(false);
    expect(result.errors.join(' ')).toContain(expectedError);
  });

  test.each(['Kacon2026', 'Erp#9821', 'factory_2026!', 'correct horse 2026'])(
    'accepts compliant strong password: %s',
    (password) => {
      expect(PasswordSecurity.validatePasswordStrength(password)).toEqual(
        expect.objectContaining({ isValid: true, errors: [] })
      );
    }
  );

  test('generateSecurePassword always produces a compliant password', () => {
    for (let i = 0; i < 10; i += 1) {
      const generated = PasswordSecurity.generateSecurePassword();
      expect(generated.length).toBeGreaterThanOrEqual(12);
      expect(PasswordSecurity.validatePasswordStrength(generated).isValid).toBe(true);
    }
  });

  test('allows hashing and verifying passwords including legacy accounts', async () => {
    const passwords = ['123456', 'Kacon2026', 'correct horse 2026'];
    for (const password of passwords) {
      const hash = await PasswordSecurity.hashPassword(password);
      await expect(PasswordSecurity.verifyPassword(password, hash)).resolves.toBe(true);
    }
  });

  test('never requires forced password change or flags as expired', () => {
    expect(PasswordSecurity.isPasswordExpired(new Date('2020-01-01'))).toBe(false);
    expect(PasswordSecurity.isPasswordChangeRequired({ force_password_change: 1 })).toBe(false);
  });
});
