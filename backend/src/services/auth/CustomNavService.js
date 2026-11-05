const { pool } = require('../../config/db');

const MAX_CUSTOM_NAV_LIMIT = 12;
const MAX_PATH_LENGTH = 255;

function normalizeCustomNav(paths) {
  if (!Array.isArray(paths)) {
    throw Object.assign(new Error('常用导航配置必须为路径数组'), { code: 'CUSTOM_NAV_INVALID' });
  }
  const normalized = paths.map((value) => {
    if (typeof value !== 'string') {
      throw Object.assign(new Error('常用导航路径必须为字符串'), { code: 'CUSTOM_NAV_INVALID' });
    }
    const navPath = value.trim();
    if (navPath.length > MAX_PATH_LENGTH || !/^\/(?!\/)[A-Za-z0-9/_-]*$/.test(navPath)) {
      throw Object.assign(new Error('常用导航必须为有效的站内菜单路径'), {
        code: 'CUSTOM_NAV_INVALID',
      });
    }
    return navPath;
  });
  const unique = [...new Set(normalized)];
  if (unique.length > MAX_CUSTOM_NAV_LIMIT) {
    throw Object.assign(new Error(`常用导航最多设置 ${MAX_CUSTOM_NAV_LIMIT} 项`), {
      code: 'CUSTOM_NAV_INVALID',
    });
  }
  return unique;
}

class CustomNavService {
  static async getUserCustomNav(userId) {
    const [rows] = await pool.execute('SELECT custom_nav FROM users WHERE id = ?', [userId]);
    if (!rows.length) return undefined;
    const raw = rows[0].custom_nav;
    // null means never configured/reset; [] is an explicitly empty selection.
    if (raw == null) return null;
    return normalizeCustomNav(typeof raw === 'string' ? JSON.parse(raw) : raw);
  }

  static async saveUserCustomNav(userId, paths) {
    const normalized = paths === null ? null : normalizeCustomNav(paths);
    const [result] = await pool.execute(
      'UPDATE users SET custom_nav = ?, updated_at = NOW() WHERE id = ?',
      [normalized === null ? null : JSON.stringify(normalized), userId]
    );
    return result.affectedRows > 0 ? normalized : undefined;
  }
}

module.exports = CustomNavService;
