/**
 * AssemblyVerificationService.js
 * @description 扫码防错服务 — 验证装配物料正确性
 */

const { pool } = require('../../config/db');
const BusinessError = require('../../utils/BusinessError');
const { jsonArray } = require('../../utils/productProcessDefinition');
const { parsePagination } = require('../../utils/safePagination');

class AssemblyVerificationService {
  /**
   * 验证扫码物料是否匹配生产任务 BOM
   * @param {Object} data - { taskId, scannedBarcode, station }
   * @param {number} operatorId - 操作人ID
   */
  static async verify(data, operatorId, connection = pool) {
    const { taskId, processId, scannedBarcode, station } = data;

    // 1. 获取任务 + BOM
    const [tasks] = await connection.query(
      'SELECT id, product_id, code FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
      [taskId]
    );
    if (tasks.length === 0) throw new Error('生产任务不存在');

    // 2. 通过条码查找物料（按物料编码匹配）
    const [materials] = await connection.query(
      'SELECT id, code, name FROM materials WHERE code = ? AND deleted_at IS NULL LIMIT 1',
      [scannedBarcode]
    );

    if (materials.length === 0) {
      // 物料不存在，直接返回失败（material_id NOT NULL 约束不允许写入空值）
      return { result: 'fail', reason: '未识别的物料条码', material: null };
    }

    const material = materials[0];

    let bomCheck;
    if (processId) {
      const [processes] = await connection.query(
        'SELECT process_snapshot FROM production_processes WHERE id = ? AND task_id = ?',
        [processId, taskId]
      );
      if (!processes.length)
        throw new BusinessError('工序不属于该生产任务', null, 'INVALID_VERIFICATION_PROCESS', 400);
      const snapshot =
        typeof processes[0].process_snapshot === 'string'
          ? JSON.parse(processes[0].process_snapshot)
          : processes[0].process_snapshot;
      const expected = jsonArray(snapshot?.materials).find(
        (row) => Number(row.material_id) === Number(material.id)
      );
      bomCheck = expected ? [{ bom_detail_id: null, unit_quantity: expected.quantity }] : [];
    } else {
      [bomCheck] = await connection.query(
        'SELECT bd.id AS bom_detail_id, bd.quantity AS unit_quantity FROM bom_details bd JOIN bom_masters bm ON bm.id = bd.bom_id WHERE bm.product_id = ? AND bd.material_id = ? AND bm.status = 1 AND bm.deleted_at IS NULL',
        [tasks[0].product_id, material.id]
      );
    }

    if (bomCheck.length === 0) {
      // 物料不在 BOM 中
      const log = await this._saveLog(
        {
          taskId,
          processId,
          materialId: material.id,
          scannedBarcode,
          expectedBarcode: material.code,
          result: 'fail',
          failReason: `物料 ${material.code}(${material.name}) 不在指定的工序用料中`,
          operatorId,
          station,
        },
        connection
      );
      return {
        result: 'fail',
        reason: `物料 ${material.name} 不在指定的工序用料中`,
        material: { id: material.id, code: material.code, name: material.name },
        log,
      };
    }

    // 4. 验证通过
    const log = await this._saveLog(
      {
        taskId,
        processId,
        materialId: material.id,
        scannedBarcode,
        expectedBarcode: material.code,
        result: 'pass',
        failReason: null,
        operatorId,
        station,
        bomDetailId: bomCheck[0].bom_detail_id,
      },
      connection
    );

    return {
      result: 'pass',
      material: { id: material.id, code: material.code, name: material.name },
      bomQuantity: bomCheck[0].unit_quantity,
      log,
    };
  }

  /** 保存验证日志 */
  static async _saveLog(data, connection = pool) {
    const [result] = await connection.query(
      `INSERT INTO assembly_verification_logs
       (task_id, process_id, bom_detail_id, material_id, scanned_barcode, expected_barcode, result, fail_reason, operator_id, station)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.taskId,
        data.processId || null,
        data.bomDetailId || null,
        data.materialId,
        data.scannedBarcode,
        data.expectedBarcode,
        data.result,
        data.failReason,
        data.operatorId,
        data.station || null,
      ]
    );
    return { id: result.insertId, result: data.result };
  }

  /** 查询验证日志 */
  static async getLogs(params = {}, scope = { join: '', where: ' AND 1 = 0', params: [] }) {
    const { page, pageSize, offset } = parsePagination(params.page, params.pageSize);
    const { taskId, operatorId, result } = params;
    let where = 'WHERE 1=1';
    const values = [];

    if (taskId) {
      where += ' AND avl.task_id = ?';
      values.push(taskId);
    }
    if (operatorId) {
      where += ' AND avl.operator_id = ?';
      values.push(operatorId);
    }
    if (result) {
      where += ' AND avl.result = ?';
      values.push(result);
    }
    // The same server-generated scope must precede counts and pagination.
    where += scope.where;
    values.push(...scope.params);

    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) as total FROM assembly_verification_logs avl
       JOIN production_tasks pt ON pt.id = avl.task_id AND pt.deleted_at IS NULL
       ${scope.join} ${where}`,
      values
    );

    const [list] = await pool.query(
      `SELECT avl.*, m.code AS material_code, m.name AS material_name,
              u.real_name AS operator_name, pt.code AS task_code
       FROM assembly_verification_logs avl
       LEFT JOIN materials m ON avl.material_id = m.id
       LEFT JOIN users u ON avl.operator_id = u.id
       JOIN production_tasks pt ON avl.task_id = pt.id AND pt.deleted_at IS NULL
       ${scope.join}
       ${where}
       ORDER BY avl.created_at DESC, avl.id DESC
       LIMIT ? OFFSET ?`,
      [...values, pageSize, offset]
    );

    return { list, total, page, pageSize };
  }
}

module.exports = AssemblyVerificationService;
