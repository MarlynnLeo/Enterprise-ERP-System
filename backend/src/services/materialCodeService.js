const { pool } = require('../config/db');
const { operationError } = require('../utils/operationIdentity');

function validatePrefix(prefix) {
  if (typeof prefix !== 'string' || !/^[A-Za-z0-9-]{1,47}$/.test(prefix)) {
    throw operationError('物料分类编码前缀无效', 400, 'VALIDATION_ERROR');
  }
}

// Reading the next number never reserves it. Deleted records still own their
// unique code, so both the form and a confirmed AI operation must include them.
async function getNextSequence(prefix, connection = pool, { lock = false } = {}) {
  validatePrefix(prefix);
  const [rows] = await connection.query(
    `SELECT code FROM materials WHERE code LIKE ? AND LENGTH(code) = ?
     ORDER BY code DESC${lock ? ' FOR UPDATE' : ''}`,
    [`${prefix}%`, prefix.length + 3]
  );
  const maximum = rows.reduce((max, row) => {
    const suffix = String(row.code).slice(prefix.length);
    return /^\d{3}$/.test(suffix) ? Math.max(max, Number(suffix)) : max;
  }, 0);
  if (maximum >= 999) {
    throw operationError(
      '该分类的三位物料序号已用完，请维护分类编码规则',
      409,
      'MATERIAL_CODE_EXHAUSTED'
    );
  }
  return maximum + 1;
}

// The caller owns the business transaction. The classification row is the
// serialization point; the current-read code scan also sees committed writers
// using the normal material form. No sequence is consumed by a preview.
async function nextCategoryCode(categoryId, prefix, connection) {
  validatePrefix(prefix);
  if (!connection || connection === pool) {
    throw new Error('分类发号必须在物料写入事务中执行');
  }
  const [categories] = await connection.query(
    `SELECT id, code FROM categories WHERE id = ? AND status = 1
     AND deleted_at IS NULL FOR UPDATE`,
    [categoryId]
  );
  if (categories.length !== 1 || categories[0].code !== prefix) {
    throw operationError('物料分类编码已发生变化，请重新生成预览', 409, 'OPERATION_TARGET_CHANGED');
  }
  return (
    prefix + String(await getNextSequence(prefix, connection, { lock: true })).padStart(3, '0')
  );
}

module.exports = { getNextSequence, nextCategoryCode, validatePrefix };
