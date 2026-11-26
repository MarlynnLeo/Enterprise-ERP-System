const { pool } = require('../config/db');
const { softDelete } = require('../utils/softDelete');
const { simpleInput, invalid } = require('./masterDataInput');

async function transaction(action) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await action(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
async function lockTree(connection) {
  const [rows] = await connection.query(
    'SELECT id, parent_id, level FROM categories WHERE deleted_at IS NULL ORDER BY id FOR UPDATE'
  );
  return new Map(rows.map((row) => [Number(row.id), row]));
}
function normalize(input, create) {
  const data = simpleInput(input, create, { codeRequired: true });
  if (data.remark === undefined && data.description !== undefined) {
    data.remark = String(data.description ?? '').trim();
  }
  if (data.parent_id !== undefined) {
    data.parent_id = Number(data.parent_id || 0);
    if (!Number.isSafeInteger(data.parent_id) || data.parent_id < 0) invalid('上级分类无效');
  }
  if (
    data.sort !== undefined &&
    (!Number.isSafeInteger(Number(data.sort)) || Number(data.sort) < 0)
  )
    invalid('排序须为非负整数');
  return data;
}
function parentLevel(tree, parentId, ownId) {
  const visited = new Set(ownId ? [Number(ownId)] : []);
  let next = Number(parentId || 0);
  while (next) {
    if (visited.has(next)) invalid('不能将自己或下级分类设为上级');
    visited.add(next);
    const current = tree.get(next);
    if (!current) invalid('上级分类不存在或已删除');
    next = Number(current.parent_id || 0);
  }
  return parentId ? Number(tree.get(Number(parentId)).level) + 1 : 1;
}

async function create(input) {
  const data = normalize(input, true);
  return transaction(async (connection) => {
    const tree = await lockTree(connection);
    const parentId = data.parent_id || 0;
    const level = parentLevel(tree, parentId);
    const result = {
      name: data.name,
      code: data.code,
      parent_id: parentId,
      level,
      sort: Number(data.sort || 0),
      status: data.status,
      remark: data.remark || '',
    };
    const [{ insertId }] = await connection.query(
      'INSERT INTO categories (name, code, parent_id, level, sort, status, remark) VALUES (?, ?, ?, ?, ?, ?, ?)',
      Object.values(result)
    );
    return { id: insertId, ...result };
  });
}
async function update(id, input) {
  const data = normalize(input, false);
  return transaction(async (connection) => {
    const tree = await lockTree(connection);
    const existing = tree.get(Number(id));
    if (!existing) invalid('分类不存在或已删除', 404);
    const parentId =
      data.parent_id === undefined ? Number(existing.parent_id || 0) : data.parent_id;
    const level = parentLevel(tree, parentId, id);
    const patch = {
      name: data.name,
      code: data.code,
      parent_id: data.parent_id,
      level,
      sort: data.sort,
      status: data.status,
      remark: data.remark,
    };
    const fields = Object.entries(patch).filter(([, value]) => value !== undefined);
    await connection.query(
      `UPDATE categories SET ${fields.map(([key]) => `${key} = ?`).join(', ')} WHERE id = ? AND deleted_at IS NULL`,
      [...fields.map(([, value]) => value), id]
    );
    // Recompute the moved subtree from its parent so stale levels cannot spread.
    const queue = [{ id: Number(id), level }];
    const visited = new Set([Number(id)]);
    while (queue.length) {
      const parent = queue.shift();
      for (const child of tree.values()) {
        if (Number(child.parent_id) !== parent.id) continue;
        const childId = Number(child.id);
        if (visited.has(childId)) invalid('现有分类层级存在循环，请先修复');
        visited.add(childId);
        await connection.query(
          'UPDATE categories SET level = ? WHERE id = ? AND deleted_at IS NULL',
          [parent.level + 1, childId]
        );
        queue.push({ id: childId, level: parent.level + 1 });
      }
    }
    const [[updated]] = await connection.query(
      'SELECT id, parent_id, name, code, level, sort, status, remark, created_at, updated_at FROM categories WHERE id = ? AND deleted_at IS NULL',
      [id]
    );
    return updated;
  });
}
async function remove(id) {
  return transaction(async (connection) => {
    const tree = await lockTree(connection);
    if (!tree.has(Number(id))) invalid('分类不存在或已删除', 404);
    if ([...tree.values()].some((row) => Number(row.parent_id) === Number(id)))
      invalid('该分类下有子分类，不能删除', 409);
    const [[references]] = await connection.query(
      'SELECT COUNT(*) AS count FROM materials WHERE category_id = ? OR product_category_id = ?',
      [id, id]
    );
    if (Number(references.count)) invalid('该分类下有关联的物料，不能删除', 409);
    await softDelete(connection, 'categories', 'id', id);
    return true;
  });
}
module.exports = { create, update, remove };
