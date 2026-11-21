/**
 * 密码安全策略工具
 */

const { logger } = require('./logger');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { PASSWORD_POLICY } = require('../config/security');

const COMMON_WEAK_PASSWORDS = new Set([
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '00000000',
  '11111111',
  '88888888',
  'password',
  'password1',
  'password123',
  'passw0rd',
  'admin',
  'admin123',
  'admin1234',
  'admin@123',
  'root1234',
  'qwerty',
  'qwerty123',
  'abc12345',
  'abc123456',
  'a1234567',
  'a12345678',
  'iloveyou',
]);

class PasswordSecurity {
  constructor() {
    this.config = {
      ...PASSWORD_POLICY,
      passwordExpiry: PASSWORD_POLICY.passwordExpiryDays * 24 * 60 * 60 * 1000,
    };
  }

  /**
   * 验证密码强度（至少 8 位、不超过 bcrypt 72 字节上限、至少包含 2 类字符、拒绝常见弱口令）
   * 仅作用于新增账号与修改/重置密码，不影响存量账号正常登录校验。
   */
  validatePasswordStrength(password) {
    if (typeof password !== 'string') {
      return {
        isValid: false,
        errors: ['密码格式无效'],
        strength: { level: 'weak', score: 0, text: '弱' },
      };
    }
    if (!password.trim()) {
      return {
        isValid: false,
        errors: ['密码不能为空'],
        strength: { level: 'weak', score: 0, text: '弱' },
      };
    }

    const errors = [];
    const minLength = this.config.minLength || 8;
    const maxBcryptBytes = this.config.maxBcryptBytes || 72;
    const minUniqueChars = this.config.minUniqueChars || 3;
    const minCharClasses = this.config.minCharClasses || 2;

    if (password.length < minLength) {
      errors.push(`密码长度不能少于 ${minLength} 位`);
    }
    if (Buffer.byteLength(password, 'utf8') > maxBcryptBytes) {
      errors.push(`密码长度不能超过 ${maxBcryptBytes} 字节`);
    }
    if (COMMON_WEAK_PASSWORDS.has(password.trim().toLowerCase())) {
      errors.push('密码过于简单，请勿使用常见弱口令');
    }
    if (new Set(password).size < minUniqueChars) {
      errors.push(`密码至少需要包含 ${minUniqueChars} 个不同字符`);
    }

    const charClasses = [
      /[A-Z]/.test(password),
      /[a-z]/.test(password),
      /\d/.test(password),
      /[^A-Za-z0-9]/.test(password),
    ].filter(Boolean).length;

    if (charClasses < minCharClasses) {
      errors.push('密码必须至少包含大写字母、小写字母、数字、特殊符号中的两类');
    }

    const strength = this.calculatePasswordStrength(password);
    return {
      isValid: errors.length === 0,
      errors,
      strength,
    };
  }

  /**
   * 计算密码强度
   */
  calculatePasswordStrength(password) {
    if (!password || typeof password !== 'string') return { level: 'weak', score: 0, text: '弱' };
    let score = 0;
    if (password.length >= 8) score += 25;
    if (password.length >= 12) score += 15;
    if (/[a-z]/.test(password)) score += 15;
    if (/[A-Z]/.test(password)) score += 15;
    if (/\d/.test(password)) score += 15;
    if (/[^A-Za-z0-9]/.test(password)) score += 15;
    if (COMMON_WEAK_PASSWORDS.has(password.trim().toLowerCase())) score = Math.min(score, 20);
    if (score >= 80) return { level: 'strong', score, text: '强' };
    if (score >= 55) return { level: 'medium', score, text: '中' };
    return { level: 'weak', score, text: '弱' };
  }

  /**
   * 生成安全密码（确保满足长度与多字符类别要求）
   */
  generateSecurePassword(length = 12) {
    const targetLength = Math.max(length, this.config.minLength || 8);
    const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const lower = 'abcdefghijklmnopqrstuvwxyz';
    const digits = '0123456789';
    const all = upper + lower + digits;
    const chars = [
      this.getRandomChar(upper),
      this.getRandomChar(lower),
      this.getRandomChar(digits),
    ];
    while (chars.length < targetLength) {
      chars.push(this.getRandomChar(all));
    }
    for (let i = chars.length - 1; i > 0; i -= 1) {
      const j = crypto.randomInt(0, i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }

  /**
   * 获取随机字符
   */
  getRandomChar(charset) {
    const randomIndex = crypto.randomInt(0, charset.length);
    return charset[randomIndex];
  }

  /**
   * 加密密码
   */
  async hashPassword(password) {
    // 密码强度验证已禁用 - 允许任意密码包括 123456
    const saltRounds = 12;
    return await bcrypt.hash(password, saltRounds);
  }

  /**
   * 验证密码
   */
  async verifyPassword(password, hashedPassword) {
    if (typeof password !== 'string' || typeof hashedPassword !== 'string') return false;
    return await bcrypt.compare(password, hashedPassword);
  }

  /**
   * 生成密码重置令牌
   */
  generateResetToken() {
    return crypto.randomBytes(32).toString('hex');
  }

  /**
   * 检查密码是否过期（已彻底关闭密码过期策略）
   */
  isPasswordExpired(_lastChangeDate, _expiresAt) {
    return false;
  }

  /**
   * 检查是否需要强制修改密码（已彻底关闭强制修改密码功能）
   */
  isPasswordChangeRequired(_user) {
    return false;
  }

  /**
   * 检查密码历史（已彻底取消历史密码重复限制）
   */
  async checkPasswordHistory(_userId, _newPassword, _connection) {
    return true;
  }

  /**
   * 保存密码历史（静默成功，无需执行历史冗余清理）
   */
  async savePasswordHistory(_userId, _passwordHash, _connection) {
    return true;
  }

  /**
   * 记录登录失败
   */
  async recordLoginFailure(username, ip, connection) {
    try {
      await connection.execute(
        'INSERT INTO login_attempts (username, ip_address, success, created_at) VALUES (?, ?, 0, NOW())',
        [username, ip]
      );
    } catch (error) {
      logger.error('记录登录失败失败:', error);
    }
  }

  /**
   * 检查账户是否被锁定
   */
  async isAccountLocked(username, connection) {
    try {
      const [attempts] = await connection.execute(
        `SELECT COUNT(*) as count
         FROM login_attempts
         WHERE username = ?
         AND success = 0
         AND created_at > DATE_SUB(NOW(), INTERVAL ? SECOND)`,
        [username, this.config.lockoutDuration / 1000]
      );

      return attempts[0].count >= this.config.maxAttempts;
    } catch (error) {
      logger.error('检查账户锁定状态失败:', error);
      return false;
    }
  }

  /**
   * 重置登录失败次数
   */
  async resetLoginFailures(username, connection) {
    try {
      await connection.execute('DELETE FROM login_attempts WHERE username = ?', [username]);
    } catch (error) {
      logger.error('重置登录失败次数失败:', error);
    }
  }
}

module.exports = new PasswordSecurity();
