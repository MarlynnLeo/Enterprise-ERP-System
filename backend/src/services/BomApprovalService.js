const { pool } = require('../config/db');
const { normalizeId } = require('../utils/safeParseId');
const { operationError } = require('../utils/operationIdentity');
const { releaseTransactionConnection } = require('../utils/transactionConnection');
const { loadWriteDependencies } = require('./ai/AIMutationBomDependencies');

async function approveBom(bomId, actorId) {
  bomId = normalizeId(bomId);
  actorId = normalizeId(actorId);
  if (bomId === null || actorId === null)
    throw operationError('BOM或审核人参数无效', 400, 'VALIDATION_ERROR');
  const connection = await pool.getConnection();
  let discard = false;
  let commitAttempted = false;
  try {
    await connection.beginTransaction();
    const [boms] = await connection.query(
      `SELECT id, product_id, version, status, remark, attachment, approved_by, approved_at,
              created_by, updated_by, created_at, updated_at, deleted_at
         FROM bom_masters
        WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
      [bomId]
    );
    if (boms.length !== 1) throw operationError('BOM不存在或已删除', 404, 'NOT_FOUND');
    if (Number(boms[0].status) === 2)
      throw operationError('历史版本BOM不能审核，请使用当前版本', 400, 'VALIDATION_ERROR');
    const [products] = await connection.query(
      'SELECT id, code, name FROM materials WHERE id = ? AND status = 1 AND deleted_at IS NULL FOR UPDATE',
      [boms[0].product_id]
    );
    if (products.length !== 1)
      throw operationError('BOM对应的产品主档不存在或已停用', 400, 'VALIDATION_ERROR');
    const [details] = await connection.query(
      'SELECT id, bom_id, material_id, quantity, base_quantity, unit_id, level, parent_id, has_sub_bom, ref_bom_id FROM bom_details WHERE bom_id = ? ORDER BY level, id FOR UPDATE',
      [bomId]
    );
    // Approval checks the actual pinned references that production will use;
    // an active newer child cannot conceal an inactive older referenced BOM.
    const dependencies = await loadWriteDependencies(details, connection, {
      lock: true,
      allowZeroQuantity: true,
      rootSelectionMode: 'stored',
      requireApprovedReferences: true,
    });
    const graphLines = [
      ...details,
      ...dependencies.snapshot.structures.flatMap((row) => row.details),
    ];
    if (graphLines.some((line) => Number(line.material_id) === Number(boms[0].product_id)))
      throw operationError('BOM存在循环引用，不能审核', 400, 'VALIDATION_ERROR');
    await connection.execute(
      'UPDATE bom_masters SET status = 1, approved_at = NOW(), approved_by = ? WHERE id = ? AND deleted_at IS NULL',
      [actorId, bomId]
    );
    commitAttempted = true;
    await connection.commit();
    return { id: bomId, productId: Number(boms[0].product_id) };
  } catch (error) {
    discard = commitAttempted;
    try {
      await connection.rollback();
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    await releaseTransactionConnection(connection, {
      discard,
      logContext: 'BOM审核',
      metadata: { bomId },
    });
  }
}

module.exports = { approveBom };
