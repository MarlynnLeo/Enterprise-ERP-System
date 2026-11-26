/**
 * equipmentController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { validateRequiredFields, validateEnum } = require('../../../utils/validationHelper');
const { handleError } = require('./shared/errorHandler');
const { softDelete } = require('../../../utils/softDelete');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { toLocalDateString } = require('../../../utils/dateUtils');

const parseOptionalEquipmentDate = (value, label) => {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && !value.trim()) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return toLocalDateString(trimmed);
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      const err = new Error(`${label}日期格式无效`);
      err.errorCode = 'VALIDATION_ERROR';
      err.httpStatus = 400;
      throw err;
    }
    return toLocalDateString(parsed);
  }
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    const err = new Error(`${label}日期格式无效`);
    err.errorCode = 'VALIDATION_ERROR';
    err.httpStatus = 400;
    throw err;
  }
  return toLocalDateString(parsed);
};
const {
  EQUIPMENT_STATUSES,
  normalizeEquipmentStatus,
  normalizeMaintenanceType,
  normalizeInspectionResult,
} = require('../../../utils/production/equipmentStatus');

const { pool } = require('../../../config/db');
const EquipmentRecordLifecycleService = require('../../../services/business/EquipmentRecordLifecycleService');

const handleDatabaseError = (error, res) => handleError(res, error);

const { parsePagination: safeParsePagination } = require('../../../utils/safePagination');

const parsePagination = (query = {}) =>
  safeParsePagination(query.page, query.pageSize ?? query.limit, {
    defaultPageSize: 10,
    maxPageSize: 100,
  });

const normalizeListStatus = (status) => (status && status !== 'all' ? status : '');

const sendPagedEquipmentRecords = (res, rows, total, page, pageSize) => {
  return ResponseHandler.paginated(res, rows, total, page, pageSize);
};

const normalizeEquipmentTypeStatus = (status) => (status && status !== 'all' ? status : '');

const updateEquipmentRecord = (kind) => async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const record = await EquipmentRecordLifecycleService.updateRecord(
      connection,
      kind,
      req.params.id,
      mapKeysToSnake(req.body || {}),
      req
    );
    await connection.commit();
    return ResponseHandler.success(res, record, '记录处理成功');
  } catch (error) {
    if (connection) await connection.rollback();
    return handleDatabaseError(error, res);
  } finally {
    if (connection) connection.release();
  }
};

exports.updateMaintenanceRecord = updateEquipmentRecord('maintenance');
exports.updateFailureRecord = updateEquipmentRecord('failure');

exports.getEquipmentTypes = async (req, res) => {
  try {
    const { page, pageSize, offset } = parsePagination(req.query);
    const search = req.query.search || req.query.keyword || '';
    const status = normalizeEquipmentTypeStatus(req.query.status);
    const conditions = [];
    const params = [];

    if (status) {
      conditions.push('et.status = ?');
      params.push(status);
    }

    if (search) {
      conditions.push(
        '(et.code LIKE ? OR et.name LIKE ? OR et.manufacturer LIKE ? OR et.description LIKE ?)'
      );
      const keyword = `%${search}%`;
      params.push(keyword, keyword, keyword, keyword);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [countResult] = await pool.query(
      `SELECT COUNT(*) AS total FROM equipment_types et ${whereClause}`,
      params
    );
    const [rows] = await pool.query(
      `SELECT et.*, COUNT(e.id) AS count
       FROM equipment_types et
       LEFT JOIN equipment e ON (e.model = et.name OR e.model = et.code) AND e.deleted_at IS NULL
       ${whereClause}
       GROUP BY et.id
       ORDER BY et.created_at DESC, et.id DESC
       LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );

    sendPagedEquipmentRecords(res, rows, countResult[0].total, page, pageSize);
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

exports.createEquipmentType = async (req, res) => {
  try {
    const code = String(req.body.code || '')
      .trim()
      .toUpperCase();
    const name = String(req.body.name || '').trim();
    const manufacturer = String(req.body.manufacturer || '').trim();
    const description = String(req.body.description || '').trim();
    const status = req.body.status || 'active';
    const userId = req.user?.id || req.user?.userId || null;

    if (!code || !name) {
      return ResponseHandler.error(res, '类别编码和类别名称为必填项', 'VALIDATION_ERROR', 400);
    }

    const [existing] = await pool.query(
      'SELECT id FROM equipment_types WHERE code = ? OR name = ? LIMIT 1',
      [code, name]
    );
    if (existing.length > 0) {
      return ResponseHandler.error(res, '设备类别编码或名称已存在', 'VALIDATION_ERROR', 400);
    }

    const [result] = await pool.query(
      `INSERT INTO equipment_types
       (code, name, manufacturer, description, status, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [code, name, manufacturer || null, description || null, status, userId, userId]
    );

    ResponseHandler.success(res, { id: result.insertId, code, name }, '设备类别创建成功', 201);
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 获取设备列表
 */
exports.getEquipmentList = async (req, res) => {
  try {
    const { page, pageSize, offset } = parsePagination(req.query);
    const { code = '', name = '', location = '' } = req.query;
    const search = String(req.query.keyword || req.query.search || '').trim();
    const status = normalizeEquipmentStatus(normalizeListStatus(req.query.status));

    // 构建查询条件
    const conditions = ['deleted_at IS NULL'];
    const params = [];

    if (search) {
      conditions.push('(code LIKE ? OR name LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }

    if (code) {
      conditions.push('code LIKE ?');
      params.push(`%${code}%`);
    }

    if (name) {
      conditions.push('name LIKE ?');
      params.push(`%${name}%`);
    }

    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }

    if (location) {
      conditions.push('location LIKE ?');
      params.push(`%${location}%`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // 查询总数
    const [countResult] = await pool.query(
      `SELECT COUNT(*) as total FROM equipment ${whereClause}`,
      params
    );
    const total = countResult[0].total;

    // 查询分页数据
    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const [rows] = await pool.query(
      `SELECT id, code, name, model, manufacturer, purchase_date, inspection_date, next_inspection_date, location, status, responsible_person, description, specs, created_at, updated_at, is_active, deleted_at FROM equipment ${whereClause} ORDER BY created_at DESC LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );

    sendPagedEquipmentRecords(res, rows, total, page, pageSize);
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

exports.getMaintenanceRecords = async (req, res) => {
  try {
    const { page, pageSize, offset } = parsePagination(req.query);
    const search = req.query.search || req.query.keyword || '';
    const equipment_id = req.query.equipment_id ?? req.query.equipmentId ?? '';
    const requestedStatus = normalizeListStatus(req.query.status);
    const status = requestedStatus === 'planned' ? 'pending' : requestedStatus;
    const conditions = [];
    const params = [];

    if (equipment_id) {
      conditions.push('em.equipment_id = ?');
      params.push(equipment_id);
    }

    if (status) {
      conditions.push('em.status = ?');
      params.push(status);
    }

    if (search) {
      conditions.push(
        '(e.name LIKE ? OR e.code LIKE ? OR em.maintenance_type LIKE ? OR em.maintenance_staff LIKE ? OR em.description LIKE ? OR em.parts_replaced LIKE ? OR em.remarks LIKE ?)'
      );
      const keyword = `%${search}%`;
      params.push(keyword, keyword, keyword, keyword, keyword, keyword, keyword);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [countResult] = await pool.query(
      `SELECT COUNT(*) as total
       FROM equipment_maintenance em
       JOIN equipment e ON e.id = em.equipment_id AND e.deleted_at IS NULL
       ${whereClause}`,
      params
    );
    const [rows] = await pool.query(
      `SELECT em.*, em.maintenance_staff AS maintenance_person, e.name AS equipmentName, e.code AS equipmentCode
       FROM equipment_maintenance em
       JOIN equipment e ON e.id = em.equipment_id AND e.deleted_at IS NULL
       ${whereClause}
       ORDER BY em.maintenance_date DESC, em.id DESC
       LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );

    sendPagedEquipmentRecords(res, rows, countResult[0].total, page, pageSize);
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

exports.getFailureRecords = async (req, res) => {
  try {
    const { page, pageSize, offset } = parsePagination(req.query);
    const search = req.query.search || req.query.keyword || '';
    const equipment_id = req.query.equipment_id ?? req.query.equipmentId ?? '';
    const status = normalizeListStatus(req.query.status);
    const conditions = [];
    const params = [];

    if (equipment_id) {
      conditions.push('ef.equipment_id = ?');
      params.push(equipment_id);
    }

    if (status) {
      conditions.push('ef.repair_status = ?');
      params.push(status);
    }

    if (search) {
      conditions.push(
        '(e.name LIKE ? OR e.code LIKE ? OR ef.failure_type LIKE ? OR ef.description LIKE ? OR ef.reported_by LIKE ?)'
      );
      const keyword = `%${search}%`;
      params.push(keyword, keyword, keyword, keyword, keyword);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [countResult] = await pool.query(
      `SELECT COUNT(*) as total
       FROM equipment_failure ef
       JOIN equipment e ON e.id = ef.equipment_id AND e.deleted_at IS NULL
       ${whereClause}`,
      params
    );
    const [rows] = await pool.query(
      `SELECT ef.*, ef.repair_status AS status, e.name AS equipmentName, e.code AS equipmentCode
       FROM equipment_failure ef
       JOIN equipment e ON e.id = ef.equipment_id AND e.deleted_at IS NULL
       ${whereClause}
       ORDER BY ef.failure_date DESC, ef.id DESC
       LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );

    sendPagedEquipmentRecords(res, rows, countResult[0].total, page, pageSize);
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

exports.getInspectionRecords = async (req, res) => {
  try {
    const { page, pageSize, offset } = parsePagination(req.query);
    const search = req.query.search || req.query.keyword || '';
    const equipment_id = req.query.equipment_id ?? req.query.equipmentId ?? '';
    const status = normalizeInspectionResult(normalizeListStatus(req.query.status));
    const conditions = [];
    const params = [];

    if (equipment_id) {
      conditions.push('ei.equipment_id = ?');
      params.push(equipment_id);
    }

    if (status) {
      conditions.push('ei.inspection_result = ?');
      params.push(status);
    }

    if (search) {
      conditions.push(
        '(e.name LIKE ? OR e.code LIKE ? OR ei.inspector LIKE ? OR ei.inspection_type LIKE ? OR ei.inspection_items LIKE ? OR ei.abnormal_items LIKE ? OR ei.action_taken LIKE ? OR ei.remarks LIKE ?)'
      );
      const keyword = `%${search}%`;
      params.push(keyword, keyword, keyword, keyword, keyword, keyword, keyword, keyword);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const [countResult] = await pool.query(
      `SELECT COUNT(*) as total
       FROM equipment_inspection ei
       JOIN equipment e ON e.id = ei.equipment_id AND e.deleted_at IS NULL
       ${whereClause}`,
      params
    );
    const [rows] = await pool.query(
      `SELECT ei.*, ei.inspection_result AS status, ei.inspection_result AS result, ei.inspection_date AS checkDate, ei.inspector AS checker,
              COALESCE(NULLIF(ei.action_taken, ''), NULLIF(ei.abnormal_items, ''), NULLIF(ei.inspection_items, ''), ei.remarks, '') AS resultDesc,
              e.name AS equipmentName, e.code AS equipmentCode
       FROM equipment_inspection ei
       JOIN equipment e ON e.id = ei.equipment_id AND e.deleted_at IS NULL
       ${whereClause}
       ORDER BY ei.inspection_date DESC, ei.id DESC
       LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );

    sendPagedEquipmentRecords(res, rows, countResult[0].total, page, pageSize);
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 获取设备详情
 */
exports.getEquipmentById = async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await pool.query(
      'SELECT id, code, name, model, manufacturer, purchase_date, inspection_date, next_inspection_date, location, status, responsible_person, description, specs, created_at, updated_at, is_active, deleted_at FROM equipment WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    if (rows.length === 0) {
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    // 获取设备维护记录
    const [maintenanceRecords] = await pool.query(
      'SELECT id, equipment_id, maintenance_type, maintenance_date, completed_date, maintenance_staff AS maintenance_person, next_maintenance_date, remarks, description, parts_replaced, cost, status, created_at, updated_at FROM equipment_maintenance WHERE equipment_id = ? ORDER BY maintenance_date DESC',
      [id]
    );

    // 获取设备故障记录
    const [failureRecords] = await pool.query(
      'SELECT id, equipment_id, failure_date, failure_type, description, reported_by, repair_status, resolution, resolved_date, resolved_by, downtime_hours, repair_cost, remarks, created_at, updated_at FROM equipment_failure WHERE equipment_id = ? ORDER BY failure_date DESC',
      [id]
    );

    // 获取设备检查记录
    const [inspectionRecords] = await pool.query(
      'SELECT id, equipment_id, inspection_date, inspector, inspection_result AS result, inspection_type, inspection_items, abnormal_items, action_taken, remarks, next_inspection_date, created_at, updated_at FROM equipment_inspection WHERE equipment_id = ? ORDER BY inspection_date DESC',
      [id]
    );

    // 获取设备附件
    const [attachments] = await pool.query(
      'SELECT id, equipment_id, file_name, file_path, file_type, file_size, description, upload_time, uploader FROM equipment_attachment WHERE equipment_id = ?',
      [id]
    );

    // 获取设备备件
    const [spareParts] = await pool.query(
      'SELECT id, equipment_id, part_name, part_code, specification, model_number, manufacturer, quantity, unit, unit_price, min_stock, location, remarks, created_at, updated_at FROM equipment_spare_part WHERE equipment_id = ?',
      [id]
    );

    const equipment = {
      ...rows[0],
      maintenanceRecords,
      failureRecords,
      inspectionRecords,
      attachments,
      spareParts,
    };

    ResponseHandler.success(res, equipment, '操作成功');
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 创建设备
 */
exports.createEquipment = async (req, res) => {
  try {
    const {
      code,
      name,
      model,
      manufacturer,
      purchase_date,
      inspection_date,
      next_inspection_date,
      location,
      status,
      responsible_person,
      specs,
      description,
    } = mapKeysToSnake(req.body || {});

    // 检查必填字段
    if (!code || !name) {
      return ResponseHandler.error(res, '设备编号和设备名称为必填项', 'VALIDATION_ERROR', 400);
    }

    const equipmentStatus = normalizeEquipmentStatus(status || 'normal');
    if (!EQUIPMENT_STATUSES.includes(equipmentStatus)) {
      return ResponseHandler.error(res, '无效的设备状态', 'VALIDATION_ERROR', 400);
    }

    // 检查设备编号是否已存在
    const [existingEquipment] = await pool.query(
      'SELECT id FROM equipment WHERE code = ? AND deleted_at IS NULL',
      [code]
    );

    if (existingEquipment.length > 0) {
      return ResponseHandler.error(res, '设备编号已存在', 'VALIDATION_ERROR', 400);
    }

    const formattedPurchaseDate = parseOptionalEquipmentDate(purchase_date, '购买日期');
    const formattedInspectionDate = parseOptionalEquipmentDate(inspection_date, '检验日期');
    const formattedNextInspectionDate = parseOptionalEquipmentDate(next_inspection_date, '下次检验日期');

    // 插入设备数据
    const [result] = await pool.query(
      `INSERT INTO equipment (
        code, name, model, manufacturer,
        purchase_date, inspection_date, next_inspection_date, location, status, responsible_person, specs, description
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        code,
        name,
        model,
        manufacturer,
        formattedPurchaseDate,
        formattedInspectionDate,
        formattedNextInspectionDate,
        location,
        equipmentStatus,
        responsible_person,
        specs,
        description,
      ]
    );

    ResponseHandler.success(
      res,
      {
        success: true,
        message: '设备创建成功',
        data: {
          id: result.insertId,
          code,
          name,
        },
      },
      '创建成功',
      201
    );
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 更新设备信息
 */
exports.updateEquipment = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      model,
      manufacturer,
      purchase_date,
      inspection_date,
      next_inspection_date,
      location,
      status,
      responsible_person,
      specs,
      description,
    } = mapKeysToSnake(req.body || {});

    const equipmentStatus = normalizeEquipmentStatus(status);
    if (!EQUIPMENT_STATUSES.includes(equipmentStatus)) {
      return ResponseHandler.error(res, '无效的设备状态', 'VALIDATION_ERROR', 400);
    }

    // 检查设备是否存在
    const [existingEquipment] = await pool.query(
      'SELECT id FROM equipment WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    if (existingEquipment.length === 0) {
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    const formattedPurchaseDate = parseOptionalEquipmentDate(purchase_date, '购买日期');
    const formattedInspectionDate = parseOptionalEquipmentDate(inspection_date, '检验日期');
    const formattedNextInspectionDate = parseOptionalEquipmentDate(next_inspection_date, '下次检验日期');

    // 更新设备数据
    await pool.query(
      `UPDATE equipment SET
        name = ?,
        model = ?,
        manufacturer = ?,
        purchase_date = ?,
        inspection_date = ?,
        next_inspection_date = ?,
        location = ?,
        status = ?,
        responsible_person = ?,
        specs = ?,
        description = ?
      WHERE id = ? AND deleted_at IS NULL`,
      [
        name,
        model,
        manufacturer,
        formattedPurchaseDate,
        formattedInspectionDate,
        formattedNextInspectionDate,
        location,
        equipmentStatus,
        responsible_person,
        specs,
        description,
        id,
      ]
    );

    ResponseHandler.success(res, null, '设备信息更新成功');
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 删除设备
 */
exports.deleteEquipment = async (req, res) => {
  try {
    const { id } = req.params;

    // 检查设备是否存在
    const [existingEquipment] = await pool.query(
      'SELECT id FROM equipment WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    if (existingEquipment.length === 0) {
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    const deletedRows = await softDelete(pool, 'equipment', 'id', id);
    if (deletedRows === 0) {
      return ResponseHandler.error(res, '设备删除失败，设备可能已被删除', 'NOT_FOUND', 404);
    }

    ResponseHandler.success(res, null, '设备删除成功');
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 更新设备状态
 */
exports.updateEquipmentStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const status = normalizeEquipmentStatus(req.body.status);

    if (!status) {
      return ResponseHandler.error(res, '状态不能为空', 'VALIDATION_ERROR', 400);
    }

    // 检查设备是否存在
    const [existingEquipment] = await pool.query(
      'SELECT id FROM equipment WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    if (existingEquipment.length === 0) {
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    // ✅ 安全修复：添加状态白名单校验，防止任意状态值注入
    if (!EQUIPMENT_STATUSES.includes(status)) {
      return ResponseHandler.error(
        res,
        `无效的设备状态: "${status}"，允许的状态: ${EQUIPMENT_STATUSES.join(', ')}`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 更新设备状态
    const [updateResult] = await pool.query(
      'UPDATE equipment SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL',
      [status, id]
    );

    if (updateResult.affectedRows === 0) {
      return ResponseHandler.error(res, '状态更新失败，设备可能已被删除', 'NOT_FOUND', 404);
    }

    ResponseHandler.success(res, null, '设备状态更新成功');
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 获取设备状态统计
 */
exports.getEquipmentStats = async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'normal' THEN 1 ELSE 0 END) as normal,
        SUM(CASE WHEN status = 'maintenance' THEN 1 ELSE 0 END) as maintenance,
        SUM(CASE WHEN status = 'repair' THEN 1 ELSE 0 END) as repair,
        SUM(CASE WHEN status = 'scrapped' THEN 1 ELSE 0 END) as scrapped
      FROM equipment
      WHERE deleted_at IS NULL
    `);

    ResponseHandler.success(res, rows[0], '操作成功');
  } catch (error) {
    handleDatabaseError(error, res);
  }
};

/**
 * 添加设备维护记录
 */
exports.addMaintenanceRecord = async (req, res) => {
  let connection;
  try {
    const { equipment_id } = req.params;
    const input = mapKeysToSnake(req.body || {});
    const { maintenance_type, maintenance_date, status } = input;

    const maintenanceType = normalizeMaintenanceType(maintenance_type);
    const maintenanceStatus = !status || status === 'planned' ? 'pending' : status;
    if (
      !['routine', 'preventive', 'corrective'].includes(maintenanceType) ||
      !['pending', 'in_progress', 'completed'].includes(maintenanceStatus) ||
      !maintenance_date
    ) {
      return ResponseHandler.error(
        res,
        '请提供有效的维护类型、日期和状态',
        'VALIDATION_ERROR',
        400
      );
    }

    const prepared = EquipmentRecordLifecycleService.prepareCreation('maintenance', {
      ...input,
      maintenance_type: maintenanceType,
      status: maintenanceStatus,
    });
    const { description, cost, completed_date, remarks, parts_replaced, next_maintenance_date } =
      prepared;
    const staff = prepared.maintenance_staff || prepared.maintenance_person || null;

    connection = await pool.getConnection();
    await connection.beginTransaction();
    // 锁定设备，避免建单与设备归档交错。
    const [existingEquipment] = await connection.query(
      'SELECT id, status FROM equipment WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [equipment_id]
    );

    if (existingEquipment.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    // 插入维护记录
    EquipmentRecordLifecycleService.assertCanStart(existingEquipment[0], maintenanceStatus);
    const [result] = await connection.query(
      `INSERT INTO equipment_maintenance (
        equipment_id, maintenance_type, maintenance_date, maintenance_staff,
        description, cost, parts_replaced, next_maintenance_date, status, remarks, completed_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        equipment_id,
        maintenanceType,
        maintenance_date,
        staff,
        description,
        cost,
        parts_replaced,
        next_maintenance_date,
        maintenanceStatus,
        remarks,
        completed_date || null,
      ]
    );

    await EquipmentRecordLifecycleService.syncEquipmentMasterStatus(
      connection,
      'maintenance',
      existingEquipment[0],
      maintenanceStatus,
      result.insertId
    );

    await EquipmentRecordLifecycleService.auditRecord(
      connection,
      'maintenance',
      result.insertId,
      null,
      { ...prepared, equipment_id, maintenance_staff: staff },
      req
    );
    await connection.commit();
    ResponseHandler.success(
      res,
      {
        success: true,
        message: '维护记录添加成功',
        data: {
          id: result.insertId,
        },
      },
      '创建成功',
      201
    );
  } catch (error) {
    if (connection) await connection.rollback();
    handleDatabaseError(error, res);
  } finally {
    if (connection) connection.release();
  }
};

/**
 * 添加设备故障记录
 */
exports.addFailureRecord = async (req, res) => {
  let connection;
  try {
    const { equipment_id } = req.params;
    const {
      failure_date,
      failure_type,
      description,
      reported_by,
      repair_status,
      resolution,
      resolved_date,
      resolved_by,
      downtime_hours,
      repair_cost,
      remarks,
    } = EquipmentRecordLifecycleService.prepareCreation('failure', {
      ...mapKeysToSnake(req.body || {}),
      failure_date: req.body?.failure_date || req.body?.failureDate || new Date(),
      repair_status: req.body?.repair_status || req.body?.repairStatus || 'reported',
    });

    connection = await pool.getConnection();
    await connection.beginTransaction();

    // 检查设备是否存在
    const [existingEquipment] = await connection.query(
      'SELECT id, status FROM equipment WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [equipment_id]
    );

    if (existingEquipment.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    // 插入故障记录
    EquipmentRecordLifecycleService.assertCanStart(existingEquipment[0], repair_status);
    const [result] = await connection.query(
      `INSERT INTO equipment_failure (
        equipment_id, failure_date, failure_type, description, reported_by,
        repair_status, resolution, resolved_date, resolved_by, downtime_hours, repair_cost, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        equipment_id,
        failure_date || new Date(),
        failure_type,
        description,
        reported_by,
        repair_status || 'reported',
        resolution,
        resolved_date,
        resolved_by,
        downtime_hours,
        repair_cost,
        remarks,
      ]
    );

    await EquipmentRecordLifecycleService.syncEquipmentMasterStatus(
      connection,
      'failure',
      existingEquipment[0],
      repair_status || 'reported',
      result.insertId
    );

    await EquipmentRecordLifecycleService.auditRecord(
      connection,
      'failure',
      result.insertId,
      null,
      {
        equipment_id,
        failure_date,
        failure_type,
        description,
        reported_by,
        repair_status,
        resolution,
        resolved_date,
        resolved_by,
        downtime_hours,
        repair_cost,
        remarks,
      },
      req
    );
    await connection.commit();
    ResponseHandler.success(
      res,
      {
        success: true,
        message: '故障记录添加成功',
        data: {
          id: result.insertId,
        },
      },
      '创建成功',
      201
    );
  } catch (error) {
    if (connection) await connection.rollback();
    handleDatabaseError(error, res);
  } finally {
    if (connection) connection.release();
  }
};

/**
 * 添加设备检查记录
 */
exports.addInspectionRecord = async (req, res) => {
  let connection;
  try {
    const { equipment_id } = req.params;
    const body = mapKeysToSnake(req.body || {});

    const inspectionResult = normalizeInspectionResult(body.result || body.inspection_result);
    if (
      !['pass', 'conditional_pass', 'fail'].includes(inspectionResult) ||
      !body.inspection_date ||
      !body.inspector
    ) {
      return ResponseHandler.error(
        res,
        '请提供有效的检查日期、检查人和检查结果',
        'VALIDATION_ERROR',
        400
      );
    }
    const inspection = EquipmentRecordLifecycleService.prepareInspection({
      ...body,
      inspection_result: inspectionResult,
    });

    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [existingEquipment] = await connection.query(
      'SELECT id FROM equipment WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [equipment_id]
    );

    if (existingEquipment.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '设备不存在', 'NOT_FOUND', 404);
    }

    // 插入检查记录
    const [result_insert] = await connection.query(
      `INSERT INTO equipment_inspection (
        equipment_id, inspection_date, inspector, inspection_type,
        inspection_items, inspection_result, abnormal_items, action_taken, next_inspection_date, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        equipment_id,
        inspection.inspection_date,
        inspection.inspector,
        inspection.inspection_type,
        inspection.inspection_items,
        inspectionResult,
        inspection.abnormal_items,
        inspection.action_taken,
        inspection.next_inspection_date,
        inspection.remarks,
      ]
    );

    // 补录历史检查不能覆盖更新的设备检查日程。
    await connection.query(
      `UPDATE equipment SET
         next_inspection_date = CASE WHEN inspection_date IS NULL OR inspection_date <= ?
           THEN COALESCE(?, next_inspection_date) ELSE next_inspection_date END,
         inspection_date = GREATEST(COALESCE(inspection_date, ?), ?), updated_at = NOW()
       WHERE id = ? AND deleted_at IS NULL`,
      [
        inspection.inspection_date,
        inspection.next_inspection_date,
        inspection.inspection_date,
        inspection.inspection_date,
        equipment_id,
      ]
    );
    await connection.commit();
    ResponseHandler.success(
      res,
      {
        success: true,
        message: '检查记录添加成功',
        data: {
          id: result_insert.insertId,
        },
      },
      '创建成功',
      201
    );
  } catch (error) {
    if (connection) await connection.rollback();
    handleDatabaseError(error, res);
  } finally {
    if (connection) connection.release();
  }
};

/**
 * 批量导入设备
 */
exports.importEquipment = async (req, res) => {
  try {
    const { equipments } = req.body;
    const MAX_EQUIPMENT_IMPORT_ROWS = 500;

    if (!equipments || !Array.isArray(equipments) || equipments.length === 0) {
      return ResponseHandler.error(res, '请提供有效的设备数据', 'VALIDATION_ERROR', 400);
    }

    if (equipments.length > MAX_EQUIPMENT_IMPORT_ROWS) {
      return ResponseHandler.error(
        res,
        `单次批量导入设备不能超过 ${MAX_EQUIPMENT_IMPORT_ROWS} 条`,
        'VALIDATION_ERROR',
        400
      );
    }

    let successCount = 0;
    let failedCount = 0;
    const errors = [];

    // 开始事务
    const connection = await pool.getConnection();
    await connection.beginTransaction();

    try {
      for (let i = 0; i < equipments.length; i++) {
        const equipment = mapKeysToSnake(equipments[i] || {});
        equipment.status = normalizeEquipmentStatus(equipment.status || 'normal');

        try {
          // 使用统一验证工具验证必填字段
          const validationError = validateRequiredFields(equipment, ['code', 'name'], {
            code: '设备编号',
            name: '设备名称',
          });

          if (validationError) {
            errors.push(`第${i + 1}行：${validationError.message}`);
            failedCount++;
            continue;
          }

          // 检查设备编号是否已存在
          const [existingEquipment] = await connection.query(
            'SELECT id FROM equipment WHERE code = ? AND deleted_at IS NULL',
            [equipment.code]
          );

          if (existingEquipment.length > 0) {
            errors.push(`第${i + 1}行：设备编号 ${equipment.code} 已存在`);
            failedCount++;
            continue;
          }

          // 使用统一验证工具验证状态值
          const statusError = validateEnum(equipment.status, EQUIPMENT_STATUSES, '设备状态');

          if (statusError) {
            errors.push(`第${i + 1}行：${statusError.message}`);
            failedCount++;
            continue;
          }

          // 插入设备数据
          const insertQuery = `
            INSERT INTO equipment (
              code, name, model, manufacturer, purchase_date,
              inspection_date, next_inspection_date, location,
              status, responsible_person, specs, description,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
          `;

          const insertParams = [
            equipment.code,
            equipment.name,
            equipment.model || '',
            equipment.manufacturer || '',
            equipment.purchase_date || null,
            equipment.inspection_date || null,
            equipment.next_inspection_date || null,
            equipment.location || '',
            equipment.status || 'normal',
            equipment.responsible_person || '',
            equipment.specs || '',
            equipment.description || '',
          ];

          await connection.query(insertQuery, insertParams);
          successCount++;
        } catch (itemError) {
          logger.error(`导入第${i + 1}行设备失败:`, itemError);
          errors.push(`第${i + 1}行：${itemError.message}`);
          failedCount++;
        }
      }

      // 提交事务
      await connection.commit();

      return ResponseHandler.success(
        res,
        {
          total: equipments.length,
          success: successCount,
          failed: failedCount,
          errors: errors,
        },
        `导入完成：成功 ${successCount} 条，失败 ${failedCount} 条`
      );
    } catch (transactionError) {
      // 回滚事务
      await connection.rollback();
      throw transactionError;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('批量导入设备失败:', error);
    ResponseHandler.error(res, '批量导入设备失败', 'SERVER_ERROR', 500, error);
  }
};
