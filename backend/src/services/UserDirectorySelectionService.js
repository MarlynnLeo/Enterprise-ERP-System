const { normalizeUsername } = require('../utils/usernameSecurity');
const { operationError } = require('../utils/operationIdentity');

function ambiguous(keyword, users) {
  const error = operationError(
    `目录选项【${keyword}】对应多个用户，请提供准确账号`,
    400,
    'USER_SELECTION_AMBIGUOUS'
  );
  error.extra = {
    userCandidates: users.map((user) => ({
      username: user.username,
      name: user.real_name || user.username,
    })),
  };
  throw error;
}

/** Resolve an explicitly requested directory option, never the current actor or authorization owner. */
async function resolveExplicitUserSelection(keyword, { connection, lock = false } = {}) {
  if (typeof keyword !== 'string' || !keyword.trim())
    throw operationError('请提供真实用户账号或姓名', 400, 'USER_SELECTION_INVALID');
  if (!connection || typeof connection.query !== 'function')
    throw new TypeError('用户目录选择需要当前数据库连接');
  const value = keyword.trim();
  const username = normalizeUsername(value);
  const suffix = lock ? ' FOR UPDATE' : '';
  let selected;
  if (username) {
    // Use the same canonical account key as authentication. An inactive account
    // must not become a different person merely because their name matches it.
    const [accounts] = await connection.query(
      `SELECT id, username, real_name, status FROM users WHERE LOWER(username) = ? ORDER BY id${suffix}`,
      [username]
    );
    if (accounts.length > 1) ambiguous(value, accounts);
    if (accounts.length === 1) selected = accounts[0];
  }
  if (!selected) {
    const [directoryRows] = await connection.query(
      `SELECT id, username, real_name, status FROM users WHERE status = 1 AND real_name = ? ORDER BY id${suffix}`,
      [value]
    );
    // Names are directory filters, not identity keys. Preserve exact label
    // matching even if the database collation ignores case or trailing spaces.
    const candidates = directoryRows.filter((user) => user.real_name === value);
    if (candidates.length > 1) ambiguous(value, candidates);
    selected = candidates[0];
  }
  if (!selected || Number(selected.status) !== 1)
    throw operationError(`用户目录选项【${value}】不存在或已停用`, 400, 'USER_SELECTION_NOT_FOUND');
  const id = Number(selected.id);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw operationError('所选用户目录资料无效', 400, 'USER_SELECTION_INVALID');
  return id;
}

module.exports = { resolveExplicitUserSelection };
