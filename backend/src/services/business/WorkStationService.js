/**
 * WorkStationService.js
 * @description 工位管理服务
 * @date 2026-06-23
 */

const { pool } = require('../../config/db');
const { parsePagination } = require('../../utils/safePagination');
const { mapKeysToSnake } = require('../../utils/fieldMap');

class WorkStationService {
  /**
   * 获取工位列表
   */
  static async getList(params = {}) {
    const pagination = parsePagination(params.page, params.pageSize, {
      defaultPageSize: 20,
      maxPageSize: 100,
    });
    const { page, pageSize, offset } = pagination;
    const { lineCode, stationType, isActive, keyword } = params;

    let where = 'WHERE 1=1';
    const values = [];

    if (lineCode) {
      where += ' AND ws.line_code = ?';
      values.push(lineCode);
    }
    if (stationType) {
      where += ' AND ws.station_type = ?';
      values.push(stationType);
    }
    if (isActive !== undefined && isActive !== '') {
      where += ' AND ws.is_active = ?';
      values.push(parseInt(isActive, 10));
    }
    if (keyword) {
      where += ' AND (ws.code LIKE ? OR ws.name LIKE ?)';
      values.push(`%${keyword}%`, `%${keyword}%`);
    }

    const [[{ total }]] = await pool.query(
      `SELECT COUNT(*) as total FROM work_stations ws ${where}`,
      values
    );

    const [list] = await pool.query(
      `SELECT ws.id, ws.code, ws.name, ws.line_code, ws.line_name,
              ws.station_type, ws.capacity, ws.equipment_id, ws.is_active,
              ws.sort_order, ws.description, ws.created_at, ws.updated_at,
              e.name AS equipment_name
       FROM work_stations ws
       LEFT JOIN equipment e ON ws.equipment_id = e.id
       ${where}
       ORDER BY ws.sort_order ASC, ws.code ASC
       LIMIT ? OFFSET ?`,
      [...values, pageSize, offset]
    );

    return { list, total, page, pageSize };
  }

  /**
   * 获取工位详情
   */
  static async getById(id) {
    const [rows] = await pool.query(
      `SELECT ws.*, e.name AS equipment_name
       FROM work_stations ws
       LEFT JOIN equipment e ON ws.equipment_id = e.id
       WHERE ws.id = ?`,
      [id]
    );
    return rows[0] || null;
  }

  /**
   * 创建工位
   */
  static async create(rawData = {}) {
    const data = mapKeysToSnake(rawData);
    const {
      code,
      name,
      line_code,
      line_name,
      station_type,
      capacity,
      equipment_id,
      is_active,
      sort_order,
      description,
    } = data;
    const trimmedCode = String(code ?? '').trim();
    const trimmedName = String(name ?? '').trim();
    if (!trimmedCode || !trimmedName) {
      const err = new Error('工位编码和名称不能为空');
      err.statusCode = 400;
      throw err;
    }
    const [dup] = await pool.query('SELECT id FROM work_stations WHERE code = ?', [trimmedCode]);
    if (dup.length > 0) {
      const err = new Error(`工位编码 "${trimmedCode}" 已存在`);
      err.statusCode = 400;
      throw err;
    }
    const [result] = await pool.query(
      `INSERT INTO work_stations (code, name, line_code, line_name, station_type, capacity, equipment_id, is_active, sort_order, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        trimmedCode,
        trimmedName,
        line_code || null,
        line_name || null,
        station_type || 'assembly',
        capacity || 1,
        equipment_id || null,
        is_active !== undefined ? (Number(is_active) ? 1 : 0) : 1,
        sort_order || 0,
        description || null,
      ]
    );
    return this.getById(result.insertId);
  }

  /**
   * 更新工位
   */
  static async update(id, rawData = {}) {
    const existing = await this.getById(id);
    if (!existing) {
      const err = new Error('工位不存在');
      err.statusCode = 404;
      throw err;
    }
    const data = mapKeysToSnake(rawData);
    if (data.code !== undefined) {
      data.code = String(data.code ?? '').trim();
      if (!data.code) {
        const err = new Error('工位编码不能为空');
        err.statusCode = 400;
        throw err;
      }
      const [dup] = await pool.query('SELECT id FROM work_stations WHERE code = ? AND id <> ?', [
        data.code,
        id,
      ]);
      if (dup.length > 0) {
        const err = new Error(`工位编码 "${data.code}" 已存在`);
        err.statusCode = 400;
        throw err;
      }
    }
    if (data.name !== undefined) {
      data.name = String(data.name ?? '').trim();
      if (!data.name) {
        const err = new Error('工位名称不能为空');
        err.statusCode = 400;
        throw err;
      }
    }
    if (data.equipment_id === '') data.equipment_id = null;
    if (data.is_active !== undefined) data.is_active = Number(data.is_active) ? 1 : 0;

    const fields = [];
    const values = [];
    const allowedFields = [
      'code',
      'name',
      'line_code',
      'line_name',
      'station_type',
      'capacity',
      'equipment_id',
      'is_active',
      'sort_order',
      'description',
    ];

    for (const field of allowedFields) {
      if (data[field] !== undefined) {
        fields.push(`${field} = ?`);
        values.push(data[field]);
      }
    }

    if (fields.length === 0) return existing;

    values.push(id);
    await pool.query(`UPDATE work_stations SET ${fields.join(', ')} WHERE id = ?`, values);
    return this.getById(id);
  }

  /**
   * 删除工位
   */
  static async delete(id) {
    // 过滤已软删除的生产任务，避免废单残留工序永久锁死工位
    const [[{ count }]] = await pool.query(
      `SELECT COUNT(*) as count
       FROM production_processes pp
       JOIN production_tasks pt ON pt.id = pp.task_id AND pt.deleted_at IS NULL
       WHERE pp.station_id = ? AND pp.status IN ('pending', 'in_progress')`,
      [id]
    );
    if (count > 0) {
      throw new Error('该工位有正在执行的装配任务，无法删除');
    }
    const [delResult] = await pool.query('DELETE FROM work_stations WHERE id = ?', [id]);
    if (delResult.affectedRows === 0) {
      const err = new Error('工位不存在');
      err.statusCode = 404;
      throw err;
    }
    return { success: true };
  }

  /**
   * 获取所有产线
   */
  static async getLines() {
    const [rows] = await pool.query(
      `SELECT DISTINCT line_code, line_name, COUNT(*) as station_count
       FROM work_stations
       WHERE line_code IS NOT NULL AND is_active = 1
       GROUP BY line_code, line_name
       ORDER BY line_code`
    );
    return rows;
  }

  /**
   * 获取工位实时状态 (空闲/忙碌，按生产任务车间范围过滤工单信息)
   */
  static async getStationStatus(reqOrScope = null) {
    const ScopeGuard = require('../../authorization/ScopeGuard');
    let scope = { join: '', where: ' AND 1 = 0', params: [] };
    if (reqOrScope && typeof reqOrScope === 'object') {
      if ('where' in reqOrScope || 'join' in reqOrScope || 'params' in reqOrScope) {
        scope = {
          join: reqOrScope.join || '',
          where: reqOrScope.where || '',
          params: Array.isArray(reqOrScope.params) ? reqOrScope.params : [],
        };
      } else {
        scope = await ScopeGuard.applyListScope(reqOrScope, 'production_task', {
          tableAlias: 'pt',
          ownerAlias: 'work_station_status_task_owner_scope',
          accessMode: 'read',
        });
      }
    }

    const [rows] = await pool.query(
      `SELECT ws.id, ws.code, ws.name, ws.line_code, ws.line_name, ws.station_type,
              CASE WHEN ats.id IS NOT NULL THEN 'busy' ELSE 'idle' END AS current_status,
              ats.task_id AS current_task_id,
              ats.task_code AS current_task_code,
              ats.process_name AS current_step_name,
              u.real_name AS current_operator
       FROM work_stations ws
       LEFT JOIN (
         SELECT sp.id, sp.station_id, sp.task_id, sp.process_name, sp.operator_id,
                pt.code AS task_code
           FROM production_processes sp
           JOIN production_tasks pt ON pt.id = sp.task_id AND pt.deleted_at IS NULL
           ${scope.join || ''}
          WHERE sp.status = 'in_progress'${scope.where || ''}
       ) ats ON ws.id = ats.station_id
       LEFT JOIN users u ON ats.operator_id = u.id
       WHERE ws.is_active = 1
       ORDER BY ws.sort_order ASC, ws.code ASC`,
      scope.params || []
    );
    return rows;
  }
}

module.exports = WorkStationService;
