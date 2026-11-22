const { pool } = require('../config/db');
const appCache = require('../utils/appCache');
const { softDelete } = require('../utils/softDelete');
const { invalid } = require('./masterDataInput');
const REFERENCES = [
  ['bom_details', 'material_id', '该物料被BOM引用，不能删除'],
  ['bom_masters', 'product_id', '该物料有对应的BOM，不能删除'],
  ['inventory_ledger', 'material_id', '该物料有库存记录，不能删除'],
  ['purchase_order_items', 'material_id', '该物料已被采购订单引用，不能删除'],
  ['sales_order_items', 'material_id', '该物料已被销售订单引用，不能删除'],
  ['process_templates', 'product_id', '该物料已有工艺路线，不能删除'],
  ['production_plans', 'product_id', '该物料已有生产计划，不能删除'],
  ['production_tasks', 'product_id', '该物料已有生产任务，不能删除'],
  ['inventory_inbound_items', 'material_id', '该物料已有入库单，不能删除'],
  ['inventory_transfer_items', 'material_id', '该物料已有调拨单，不能删除'],
];
module.exports = async function deleteMaterialRecord(id) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[record]] = await connection.query(
      'SELECT id FROM materials WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (!record) invalid('物料不存在或已删除', 404);
    for (const [table, field, message] of REFERENCES) {
      const [[reference]] = await connection.query(
        `SELECT COUNT(*) AS count FROM ${table} WHERE ${field} = ?`,
        [id]
      );
      if (Number(reference.count)) invalid(message, 409);
    }
    await softDelete(connection, 'materials', 'id', id);
    await connection.execute(
      'UPDATE materials SET code = CONCAT(code, "_del_", id) WHERE id = ? AND code NOT LIKE "%_del_%"',
      [id]
    );
    await connection.commit();
    await Promise.all([
      appCache.deleteByPrefix('options:materials:'),
      appCache.del('stats:materials'),
    ]);
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
