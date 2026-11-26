/**
 * 8D报告控制器（P0重构版）
 * @description 8D问题解决报告的CRUD操作、阶段门控、状态流转
 * 8D方法论步骤: D1团队 → D2问题描述 → D3临时措施 → D4根因分析 → D5纠正措施 → D6实施验证 → D7预防措施 → D8总结关闭
 *
 * 流程阶段:
 *   draft → d1_d3(立案) → [初审] → d4_d7(整改) → [结案审核] → d8(总结) → completed → closed
 */

const { logger } = require('../../../utils/logger');
const { ResponseHandler } = require('../../../utils/responseHandler');
const db = require('../../../config/db');
const { softDelete } = require('../../../utils/softDelete');
const pool = db.pool;
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const EightDAIService = require('../../../services/business/EightDAIService');
const { AIAnalysisRequestContext } = require('../../../services/business/AIAnalysisRequestContext');
const { EightDNcpLinkService } = require('../../../services/business/EightDNcpLinkService');
const { getCurrentUserName } = require('../../../utils/userHelper');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { isValidDateOnly } = require('../../../utils/dateOnly');

// ===================== 辅助工具 =====================

const JSON_FIELDS = [
  'd1_team_members',
  'd3_containment_actions',
  'd4_contributing_factors',
  'd5_corrective_actions',
  'd7_preventive_actions',
  'd7_standardization',
  'd3_attachments',
  'd5_attachments',
  'd6_attachments',
];

const parseJsonFields = (record) => {
  if (!record) return record;

  for (const field of JSON_FIELDS) {
    if (record[field] && typeof record[field] === 'string') {
      try {
        record[field] = JSON.parse(record[field]);
      } catch {
        /* 保留原始值 */
      }
    }
  }

  return record;
};

const serializeJsonFields = (data) => {
  for (const field of JSON_FIELDS) {
    if (data[field] && typeof data[field] !== 'string') {
      data[field] = JSON.stringify(data[field]);
    }
  }
};

const hasListValue = (value) => {
  if (Array.isArray(value))
    return value.length > 0 && value.every((item) => typeof item === 'string' && item.trim());
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || trimmed === '[]') return false;
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) && hasListValue(parsed);
    } catch {
      return !trimmed.startsWith('[') && !trimmed.startsWith('{');
    }
  }
  return false;
};

const hasTextValue = (value) => typeof value === 'string' && Boolean(value.trim());
const VERIFICATION_RESULTS = ['pass', 'fail', 'pending'];
const ACTION_FIELDS = [
  'd1_team_members',
  'd3_containment_actions',
  'd4_contributing_factors',
  'd5_corrective_actions',
  'd7_preventive_actions',
];
const DATE_FIELDS = [
  'd2_occurrence_date',
  'd3_effective_date',
  'd5_target_date',
  'target_close_date',
];
const TIME_FIELDS = [
  'initiated_at',
  'd3_deadline',
  ...Array.from({ length: 8 }, (_, index) => `d${index + 1}_completed_at`),
];
const normalizeReportDates = (data) => {
  for (const field of [...DATE_FIELDS, ...TIME_FIELDS]) {
    const value = data[field];
    if (value === undefined) continue;
    if (value === null || (typeof value === 'string' && !value.trim())) {
      data[field] = null;
      continue;
    }
    const dateOnly = DATE_FIELDS.includes(field);
    if (typeof value === 'string' && isValidDateOnly(value)) {
      data[field] = dateOnly ? value : `${value} 00:00:00`;
      continue;
    }
    if (
      !(value instanceof Date) &&
      (typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(value) ||
        !isValidDateOnly(value.slice(0, 10)))
    ) {
      return `${field.slice(0, 2).toUpperCase()}日期格式无效，请使用有效日期`;
    }
    const parsed = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(parsed.getTime())) return '报告日期或时间无效';
    if (dateOnly) {
      data[field] =
        `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
    } else {
      data[field] =
        typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
          ? value
          : parsed;
    }
  }
  return null;
};
const validateReportInput = (data) => {
  if (
    data.d6_verification_result !== undefined &&
    !VERIFICATION_RESULTS.includes(data.d6_verification_result)
  ) {
    return 'D6验证结果必须为待验证、通过或未通过';
  }
  for (const field of ACTION_FIELDS) {
    const value = data[field];
    if (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0) ||
      value === '[]'
    )
      continue;
    if (!hasListValue(value))
      return `${field.slice(0, 2).toUpperCase()}章节内容必须为有效的文字列表`;
  }
  return normalizeReportDates(data);
};

const comparableField = (field, value) => {
  if (value === null || value === undefined || value === '') return null;
  if (JSON_FIELDS.includes(field)) {
    let items = value;
    if (typeof items === 'string') {
      try {
        items = JSON.parse(items);
      } catch {
        items = items.split(/\r?\n/);
      }
    }
    if (Array.isArray(items) && !items.length) return null;
    return JSON.stringify(
      Array.isArray(items)
        ? items.map((item) => (typeof item === 'string' ? item.trim() : item))
        : items
    );
  }
  if (field.endsWith('_at') || field.endsWith('_date')) {
    const date = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(date.getTime())) {
      if (field.endsWith('_date')) {
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      }
      return date.toISOString();
    }
  }
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
};

const getApprovedContentChanges = (existing, data) => {
  const phase1Approved =
    Boolean(existing.phase1_approved_at) || ['d4_d7', 'd8'].includes(existing.current_phase);
  const phase2Approved = Boolean(existing.phase2_approved_at) || existing.current_phase === 'd8';
  const initialFacts = [
    'title',
    'ncp_id',
    'ncp_no',
    'inspection_id',
    'inspection_no',
    'material_id',
    'material_code',
    'material_name',
    'supplier_id',
    'supplier_name',
  ];
  return Object.keys(data).filter((field) => {
    const protectedField =
      (phase1Approved && (/^d[1-3]_/.test(field) || initialFacts.includes(field))) ||
      (phase2Approved && /^d[4-7]_/.test(field));
    return (
      protectedField &&
      comparableField(field, data[field]) !== comparableField(field, existing[field])
    );
  });
};

/**
 * 生成8D报告编号 — 使用统一编码引擎
 */
const generateReportNo = async (connection) => {
  const { CodeGenerators } = require('../../../utils/codeGenerator');
  return CodeGenerators.generate8DReportCode(connection);
};

/**
 * 插入8D操作审计日志
 */
const insertAuditLog = async (conn, reportId, action, oldPhase, newPhase, comments, operator) => {
  try {
    await conn.query(
      `INSERT INTO eight_d_logs (report_id, action, old_phase, new_phase, comments, operator) VALUES (?, ?, ?, ?, ?, ?)`,
      [reportId, action, oldPhase, newPhase, comments, operator]
    );
  } catch (error) {
    logger.error(`[8D] 写入审计日志失败 (ReportID: ${reportId}):`, error.message);
    throw error;
  }
};

/**
 * 阶段门控校验：检查指定阶段的必填字段是否已填写
 * @param {Object} report - 报告数据
 * @param {String} targetPhase - 目标阶段
 * @returns {{ pass: boolean, missing: string[] }}
 */
const validatePhaseGate = (report, targetPhase) => {
  const missing = [];

  if (['d1_d3', 'd4_d7', 'd8', 'completed'].includes(targetPhase)) {
    // 进入D1-D3阶段或更高，D1-D3必填
    if (!hasTextValue(report.d1_team_leader)) missing.push('D1-团队组长');
    if (!hasTextValue(report.d2_problem_description)) missing.push('D2-问题描述');
    if (!hasListValue(report.d3_containment_actions)) missing.push('D3-临时遏制措施');
    if (!hasTextValue(report.title)) missing.push('报告标题');
  }

  if (['d4_d7', 'd8', 'completed'].includes(targetPhase)) {
    // 进入D4-D7阶段或更高，D4-D7必填
    if (!hasTextValue(report.d4_root_cause)) missing.push('D4-根本原因');
    if (!hasListValue(report.d5_corrective_actions)) missing.push('D5-纠正措施');
    if (!hasTextValue(report.d6_implementation_results)) missing.push('D6-实施结果');
    if (!hasTextValue(report.d6_verification_method)) missing.push('D6-验证方法');
    if (report.d6_verification_result !== 'pass') missing.push('D6-验证结果(需验证通过)');
    if (!hasListValue(report.d7_preventive_actions)) missing.push('D7-预防措施');
  }

  if (targetPhase === 'd8' || targetPhase === 'completed') {
    // 进入D8/完成阶段，D8总结必填
    if (!hasTextValue(report.d8_summary)) missing.push('D8-总结');
  }

  return { pass: missing.length === 0, missing };
};

// ===================== CRUD 操作 =====================

/**
 * 获取8D报告列表
 */
const getReports = async (req, res) => {
  try {
    const q = req.query || {};
    const {
      page = 1,
      pageSize = 10,
      status,
      priority,
      keyword,
      startDate,
      endDate,
    } = q;
    const ncp_no = q.ncp_no ?? q.ncpNo;
    const current_phase = q.current_phase ?? q.currentPhase;

    let sql =
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE deleted_at IS NULL';
    const params = [];

    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }
    if (current_phase) {
      sql += ' AND current_phase = ?';
      params.push(current_phase);
    }
    if (priority) {
      sql += ' AND priority = ?';
      params.push(priority);
    }
    if (ncp_no) {
      sql += ' AND ncp_no LIKE ?';
      params.push(`%${ncp_no}%`);
    }
    if (keyword) {
      sql +=
        ' AND (report_no LIKE ? OR title LIKE ? OR material_name LIKE ? OR supplier_name LIKE ? OR owner LIKE ? OR initiated_by LIKE ?)';
      params.push(
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`
      );
    }
    if (startDate) {
      sql += ' AND created_at >= ?';
      params.push(startDate);
    }
    if (endDate) {
      sql += ' AND created_at <= ?';
      params.push(endDate + ' 23:59:59');
    }

    // 获取总数 — 使用子查询包裹，避免依赖 SELECT * 替换
    const [countResult] = await pool.query(
      `SELECT COUNT(*) as total FROM (${sql}) as _count_t`,
      params
    );
    const total = countResult[0].total;

    // 分页 — 使用安全分页工具
    const {
      limit: safeLimit,
      offset: safeOffset,
      page: safePage,
      pageSize: safePageSize,
    } = parsePagination(page, pageSize, {
      defaultPageSize: 10,
      maxPageSize: 100,
    });
    sql = appendPaginationSQL(sql + ' ORDER BY created_at DESC', safeLimit, safeOffset);

    const [rows] = await pool.query(sql, params);

    return ResponseHandler.success(res, {
      list: rows,
      total,
      page: safePage,
      pageSize: safePageSize,
    });
  } catch (error) {
    logger.error('获取8D报告列表失败:', error);
    return ResponseHandler.error(res, '获取8D报告列表失败', 'OPERATION_ERROR', 500, error);
  }
};

/**
 * 获取8D报告详情
 */
const getReportById = async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await pool.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    if (rows.length === 0) {
      return ResponseHandler.error(res, '8D报告不存在', 'NOT_FOUND', 404);
    }

    const report = parseJsonFields(rows[0]);

    return ResponseHandler.success(res, report);
  } catch (error) {
    logger.error('获取8D报告详情失败:', error);
    return ResponseHandler.error(res, '获取8D报告详情失败', 'OPERATION_ERROR', 500, error);
  }
};

/**
 * 获取8D报告的流转与审批日志
 */
const getReportLogs = async (req, res) => {
  try {
    const { id } = req.params;
    const [logs] = await pool.query(
      'SELECT id, report_id, action, old_phase, new_phase, comments, operator, created_at FROM eight_d_logs WHERE report_id = ? ORDER BY created_at ASC',
      [id]
    );
    return ResponseHandler.success(res, logs);
  } catch (error) {
    logger.error('获取8D报告日志失败:', error);
    return ResponseHandler.error(res, '获取8D报告日志失败', 'OPERATION_ERROR', 500, error);
  }
};

/**
 * 创建8D报告（完整字段版）
 */
const createReport = async (req, res) => {
  let conn;
  try {
    const data = mapKeysToSnake(req.body || {});
    if (!hasTextValue(data.title)) {
      return ResponseHandler.error(res, '报告标题不能为空', 'VALIDATION_ERROR', 400);
    }
    const invalidInput = validateReportInput(data);
    if (invalidInput) return ResponseHandler.error(res, invalidInput, 'VALIDATION_ERROR', 400);

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const reportNo = await generateReportNo(conn);
    const createdBy = await getCurrentUserName(req);
    const linkedNcp = await EightDNcpLinkService.prepareCreate(conn, data);

    serializeJsonFields(data);

    const now = new Date();

    // 使用键值对动态构建 INSERT，杜绝列数/值数不匹配
    const insertMap = {
      report_no: reportNo,
      title: data.title,
      ncp_id: data.ncp_id || null,
      ncp_no: data.ncp_no || null,
      inspection_id: data.inspection_id || null,
      inspection_no: data.inspection_no || null,
      material_id: data.material_id || null,
      material_code: data.material_code || null,
      material_name: data.material_name || null,
      supplier_id: data.supplier_id || null,
      supplier_name: data.supplier_name || null,
      priority: data.priority || 'medium',
      status: 'draft',
      current_phase: 'draft',
      initiated_by: data.initiated_by || createdBy,
      initiated_at: data.initiated_at || now,
      owner: data.owner || data.d1_team_leader || createdBy,
      owner_department: data.owner_department || null,
      customer_contact: data.customer_contact || null,
      target_close_date: data.target_close_date || null,
      d3_deadline: data.d3_deadline || null,
      d1_team_leader: data.d1_team_leader || createdBy,
      d1_team_members: data.d1_team_members || '[]',
      d1_completed_at: data.d1_completed_at || null,
      d2_problem_description: data.d2_problem_description || null,
      d2_occurrence_date: data.d2_occurrence_date || null,
      d2_quantity_affected: data.d2_quantity_affected || null,
      d2_defect_type: data.d2_defect_type || null,
      d2_responsible_person: data.d2_responsible_person || null,
      d2_completed_at: data.d2_completed_at || null,
      d3_containment_actions: data.d3_containment_actions || '[]',
      d3_effective_date: data.d3_effective_date || null,
      d3_responsible_person: data.d3_responsible_person || null,
      d3_completed_at: data.d3_completed_at || null,
      d4_root_cause: data.d4_root_cause || null,
      d4_analysis_method: data.d4_analysis_method || null,
      d4_contributing_factors: data.d4_contributing_factors || '[]',
      d4_responsible_person: data.d4_responsible_person || null,
      d4_completed_at: data.d4_completed_at || null,
      d5_corrective_actions: data.d5_corrective_actions || '[]',
      d5_responsible_person: data.d5_responsible_person || null,
      d5_target_date: data.d5_target_date || null,
      d5_completed_at: data.d5_completed_at || null,
      d6_implementation_results: data.d6_implementation_results || null,
      d6_verification_method: data.d6_verification_method || null,
      d6_verification_result: data.d6_verification_result || 'pending',
      d6_responsible_person: data.d6_responsible_person || null,
      d6_completed_at: data.d6_completed_at || null,
      d7_preventive_actions: data.d7_preventive_actions || '[]',
      d7_standardization: data.d7_standardization || null,
      d7_responsible_person: data.d7_responsible_person || null,
      d7_completed_at: data.d7_completed_at || null,
      d8_summary: data.d8_summary || null,
      d8_lessons_learned: data.d8_lessons_learned || null,
      d8_team_recognition: data.d8_team_recognition || null,
      d8_responsible_person: data.d8_responsible_person || null,
      d8_completed_at: data.d8_completed_at || null,
      d3_attachments: data.d3_attachments || '[]',
      d5_attachments: data.d5_attachments || '[]',
      d6_attachments: data.d6_attachments || '[]',
      created_by: createdBy,
      created_at: now,
    };

    const columns = Object.keys(insertMap);
    const values = Object.values(insertMap);
    const placeholders = columns.map(() => '?').join(', ');
    const insertSql = `INSERT INTO eight_d_reports (${columns.join(', ')}) VALUES (${placeholders})`;

    const [result] = await conn.query(insertSql, values);

    await insertAuditLog(conn, result.insertId, 'create', null, 'draft', '新建8D报告', createdBy);
    await EightDNcpLinkService.markCreated(conn, linkedNcp, reportNo, createdBy, result.insertId);

    await conn.commit();

    return ResponseHandler.success(
      res,
      {
        id: result.insertId,
        report_no: reportNo,
      },
      '8D报告创建成功'
    );
  } catch (error) {
    if (conn) await conn.rollback();
    if (error.isEightDNcpLinkError) {
      return ResponseHandler.error(res, error.message, error.errorCode, error.statusCode);
    }
    logger.error('创建8D报告失败:', error);
    return ResponseHandler.error(res, '创建8D报告失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 更新8D报告（分步骤更新 + 阶段门控）
 */
const updateReport = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;
    const data = mapKeysToSnake(req.body || {});

    if (data.status !== undefined || data.current_phase !== undefined) {
      return ResponseHandler.error(
        res,
        '流程状态请通过提交/审核/完成接口变更',
        'VALIDATION_ERROR',
        400
      );
    }
    const invalidInput = validateReportInput(data);
    if (invalidInput) return ResponseHandler.error(res, invalidInput, 'VALIDATION_ERROR', 400);

    conn = await pool.getConnection();
    await conn.beginTransaction();

    // 检查报告是否存在
    const [existing] = await conn.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D报告不存在', 'NOT_FOUND', 404);
    }

    if (!['draft', 'in_progress'].includes(existing[0].status)) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `当前状态"${existing[0].status}"不允许编辑`,
        'VALIDATION_ERROR',
        400
      );
    }
    const approvedChanges = getApprovedContentChanges(existing[0], data);
    if (approvedChanges.length) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        '已审核章节不能修改，请保留原值并编辑当前阶段内容',
        'VALIDATION_ERROR',
        400
      );
    }

    const ncpLink = await EightDNcpLinkService.prepareUpdate(conn, existing[0], data, id);

    serializeJsonFields(data);

    // 构建动态更新SQL — 白名单字段
    const allowedFields = [
      'title',
      'priority',
      'ncp_id',
      'ncp_no',
      'inspection_id',
      'inspection_no',
      'material_id',
      'material_code',
      'material_name',
      'supplier_id',
      'supplier_name',
      'initiated_by',
      'initiated_at',
      'owner',
      'owner_department',
      'customer_contact',
      'target_close_date',
      'd3_deadline',
      'd1_team_leader',
      'd1_team_members',
      'd1_completed_at',
      'd2_problem_description',
      'd2_occurrence_date',
      'd2_quantity_affected',
      'd2_defect_type',
      'd2_responsible_person',
      'd2_completed_at',
      'd3_containment_actions',
      'd3_effective_date',
      'd3_responsible_person',
      'd3_completed_at',
      'd4_root_cause',
      'd4_analysis_method',
      'd4_contributing_factors',
      'd4_responsible_person',
      'd4_completed_at',
      'd5_corrective_actions',
      'd5_responsible_person',
      'd5_target_date',
      'd5_completed_at',
      'd6_implementation_results',
      'd6_verification_method',
      'd6_verification_result',
      'd6_responsible_person',
      'd6_completed_at',
      'd7_preventive_actions',
      'd7_standardization',
      'd7_responsible_person',
      'd7_completed_at',
      'd8_summary',
      'd8_lessons_learned',
      'd8_team_recognition',
      'd8_responsible_person',
      'd8_completed_at',
      'd3_attachments',
      'd5_attachments',
      'd6_attachments',
    ];

    const updates = [];
    const values = [];

    for (const field of allowedFields) {
      if (data[field] !== undefined) {
        updates.push(`${field} = ?`);
        values.push(data[field]);
      }
    }

    if (updates.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '没有可更新的字段', 'VALIDATION_ERROR', 400);
    }

    values.push(id);
    await conn.query(`UPDATE eight_d_reports SET ${updates.join(', ')} WHERE id = ?`, values);

    const currentPhase = existing[0].current_phase;
    const newPhase = data.current_phase || currentPhase;
    const userName = await getCurrentUserName(req);
    await insertAuditLog(conn, id, 'update', currentPhase, newPhase, '更新了报告内容', userName);
    if (ncpLink.changed) {
      await EightDNcpLinkService.markAssociationChanged(
        conn,
        ncpLink.linkedNcp,
        existing[0].report_no || id,
        userName,
        Number(id)
      );
    }

    await conn.commit();
    return ResponseHandler.success(res, null, '8D报告更新成功');
  } catch (error) {
    if (conn) await conn.rollback();
    if (error.isEightDNcpLinkError) {
      return ResponseHandler.error(res, error.message, error.errorCode, error.statusCode);
    }
    logger.error('更新8D报告失败:', error);
    return ResponseHandler.error(res, '更新8D报告失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 提交审核（含阶段门控校验）
 */
const submitReview = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D report not found', 'NOT_FOUND', 404);
    }

    const report = existing[0];

    if (!['in_progress', 'draft'].includes(report.status)) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `Current status "${report.status}" cannot be submitted for review`,
        'VALIDATION_ERROR',
        400
      );
    }

    if (!['draft', 'd1_d3'].includes(report.current_phase)) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        'Current phase cannot be submitted for D1-D3 review',
        'VALIDATION_ERROR',
        400
      );
    }

    parseJsonFields(report);

    const gate = validatePhaseGate(report, 'd1_d3');
    if (!gate.pass) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `Missing required fields: ${gate.missing.join(', ')}`,
        'VALIDATION_ERROR',
        400
      );
    }

    await conn.query('UPDATE eight_d_reports SET status = ?, current_phase = ? WHERE id = ?', [
      'review',
      'd1_d3',
      id,
    ]);

    const userName = await getCurrentUserName(req);
    await insertAuditLog(
      conn,
      id,
      'submit_review',
      report.current_phase,
      'd1_d3',
      'Submitted D1-D3 review',
      userName
    );

    await conn.commit();
    return ResponseHandler.success(res, null, 'Submitted for review');
  } catch (error) {
    if (conn) await conn.rollback();
    logger.error('提交审核失败:', error);
    return ResponseHandler.error(res, '提交审核失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 审核 8D 报告（支持初审 D1-D3 和结案审核 D4-D7）
 */
const reviewReport = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;
    const { approved, comments } = mapKeysToSnake(req.body || {});
    if (typeof approved !== 'boolean') {
      return ResponseHandler.error(res, '审核结果必须为布尔值', 'VALIDATION_ERROR', 400);
    }
    const reviewer = await getCurrentUserName(req);

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D report not found', 'NOT_FOUND', 404);
    }

    const report = existing[0];

    if (report.status !== 'review') {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        'Only reports in review status can be reviewed',
        'VALIDATION_ERROR',
        400
      );
    }
    if (!['d1_d3', 'd4_d7'].includes(report.current_phase)) {
      await conn.rollback();
      return ResponseHandler.error(res, '当前阶段不支持初审或结案审核', 'VALIDATION_ERROR', 400);
    }

    const reviewerNormalized = reviewer ? String(reviewer).trim() : '';
    const reviewerUserId = req.user?.id ? String(req.user.id).trim() : '';
    const creatorCandidates = [report.created_by, report.initiated_by]
      .filter((v) => v !== null && v !== undefined && String(v).trim() !== '')
      .map((v) => String(v).trim());
    const isSameActor =
      creatorCandidates.length > 0 &&
      creatorCandidates.some(
        (actor) =>
          (reviewerNormalized && actor === reviewerNormalized) ||
          (reviewerUserId && actor === reviewerUserId)
      );
    if (isSameActor) {
      let isSuperAdmin = Array.isArray(req.userPermissions) && req.userPermissions.includes('*');
      if (!isSuperAdmin && req.user?.id) {
        const PermissionService = require('../../../services/PermissionService');
        if (typeof PermissionService.isAdmin === 'function') {
          isSuperAdmin = Boolean(await PermissionService.isAdmin(req.user.id));
        } else if (typeof PermissionService.getUserPermissions === 'function') {
          const perms = await PermissionService.getUserPermissions(req.user.id);
          isSuperAdmin = Array.isArray(perms) && perms.includes('*');
        }
      }
      if (!isSuperAdmin) {
        await conn.rollback();
        return ResponseHandler.error(
          res,
          '职责分离限制：8D报告制单人或发起人不能自行审核报告',
          'SEPARATION_OF_DUTIES',
          403
        );
      }
    }

    if (approved) {
      parseJsonFields(report);
      const gate = validatePhaseGate(report, report.current_phase);
      if (!gate.pass) {
        await conn.rollback();
        return ResponseHandler.error(
          res,
          `以下必填项未完成：${gate.missing.join('、')}`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    let newStatus, newPhase, msg;

    if (report.current_phase === 'd1_d3') {
      if (approved) {
        newStatus = 'in_progress';
        newPhase = 'd4_d7';
        msg = 'D1-D3 review approved';
        await conn.query(
          `UPDATE eight_d_reports SET status = ?, current_phase = ?, phase1_approved_by = ?, phase1_approved_at = NOW(), review_comments = ? WHERE id = ?`,
          [newStatus, newPhase, reviewer, comments || '', id]
        );
      } else {
        newStatus = 'in_progress';
        newPhase = 'd1_d3';
        msg = 'D1-D3 review rejected';
        await conn.query(
          `UPDATE eight_d_reports SET status = ?, current_phase = ?, review_comments = ? WHERE id = ?`,
          [newStatus, newPhase, comments || '', id]
        );
      }
    } else if (report.current_phase === 'd4_d7') {
      if (approved) {
        newStatus = 'in_progress';
        newPhase = 'd8';
        msg = 'D4-D7 review approved';
        await conn.query(
          `UPDATE eight_d_reports SET status = ?, current_phase = ?, phase2_approved_by = ?, phase2_approved_at = NOW(), reviewed_by = ?, reviewed_at = NOW(), review_comments = ? WHERE id = ?`,
          [newStatus, newPhase, reviewer, reviewer, comments || '', id]
        );
      } else {
        newStatus = 'in_progress';
        newPhase = 'd4_d7';
        msg = 'D4-D7 review rejected';
        await conn.query(
          `UPDATE eight_d_reports SET status = ?, current_phase = ?, review_comments = ? WHERE id = ?`,
          [newStatus, newPhase, comments || '', id]
        );
      }
    }

    await insertAuditLog(
      conn,
      id,
      approved ? 'review_approve' : 'review_reject',
      report.current_phase,
      newPhase,
      comments || msg,
      reviewer
    );
    await conn.commit();

    return ResponseHandler.success(res, null, msg);
  } catch (error) {
    if (conn) await conn.rollback();
    logger.error('审核8D报告失败:', error);
    return ResponseHandler.error(res, '审核8D报告失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 提交结案审核（D4-D7 阶段完成后提交）
 */
const submitPhase2Review = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D report not found', 'NOT_FOUND', 404);
    }

    const report = existing[0];

    if (report.current_phase !== 'd4_d7') {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        'Current phase is not D4-D7 and cannot be submitted for close review',
        'VALIDATION_ERROR',
        400
      );
    }

    if (report.status !== 'in_progress') {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `Current status "${report.status}" cannot be submitted for close review`,
        'VALIDATION_ERROR',
        400
      );
    }

    parseJsonFields(report);

    const gate = validatePhaseGate(report, 'd4_d7');
    if (!gate.pass) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `Missing required fields: ${gate.missing.join(', ')}`,
        'VALIDATION_ERROR',
        400
      );
    }

    await conn.query('UPDATE eight_d_reports SET status = ?, current_phase = ? WHERE id = ?', [
      'review',
      'd4_d7',
      id,
    ]);

    const userName = await getCurrentUserName(req);
    await insertAuditLog(
      conn,
      id,
      'submit_phase2_review',
      report.current_phase,
      'd4_d7',
      'Submitted D4-D7 review',
      userName
    );

    await conn.commit();
    return ResponseHandler.success(res, null, 'Submitted for close review');
  } catch (error) {
    if (conn) await conn.rollback();
    logger.error('提交结案审核失败:', error);
    return ResponseHandler.error(res, '提交结案审核失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 完成 8D 报告（D8 总结后关闭）
 */
const completeReport = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D报告不存在', 'NOT_FOUND', 404);
    }

    const report = existing[0];

    if (report.current_phase !== 'd8' || report.status !== 'in_progress') {
      await conn.rollback();
      return ResponseHandler.error(res, '当前阶段不是D8，不能完成报告', 'VALIDATION_ERROR', 400);
    }

    if (!hasTextValue(report.d8_summary)) {
      await conn.rollback();
      return ResponseHandler.error(res, '请先填写D8总结内容', 'VALIDATION_ERROR', 400);
    }

    parseJsonFields(report);
    const gate = validatePhaseGate(report, 'completed');
    if (!gate.pass) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `以下必填项未完成：${gate.missing.join('、')}`,
        'VALIDATION_ERROR',
        400
      );
    }

    await conn.query('UPDATE eight_d_reports SET status = ?, current_phase = ? WHERE id = ?', [
      'completed',
      'completed',
      id,
    ]);

    const userName = await getCurrentUserName(req);
    await insertAuditLog(
      conn,
      id,
      'complete',
      report.current_phase,
      'completed',
      '标记报告为完成',
      userName
    );
    await EightDNcpLinkService.markCompleted(conn, report, userName);

    await conn.commit();

    return ResponseHandler.success(res, null, '报告已完成，等待最终验证与关闭');
  } catch (error) {
    if (conn) await conn.rollback();
    if (error.isEightDNcpLinkError) {
      return ResponseHandler.error(res, error.message, error.errorCode, error.statusCode);
    }
    logger.error('完成8D报告失败:', error);
    return ResponseHandler.error(res, '完成报告失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 关闭8D报告（归档）
 */
const closeReport = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT id, report_no, title, ncp_id, ncp_no, inspection_id, inspection_no, material_id, material_code, material_name, supplier_id, supplier_name, priority, status, current_phase, d1_team_leader, d1_team_members, d1_completed_at, d2_problem_description, d2_occurrence_date, d2_quantity_affected, d2_defect_type, d2_responsible_person, d2_completed_at, d3_containment_actions, d3_effective_date, d3_responsible_person, d3_completed_at, d4_root_cause, d4_analysis_method, d4_contributing_factors, d4_responsible_person, d4_completed_at, d5_corrective_actions, d5_responsible_person, d5_target_date, d5_completed_at, d6_implementation_results, d6_verification_method, d6_verification_result, d6_responsible_person, d6_completed_at, d7_preventive_actions, d7_standardization, d7_responsible_person, d7_completed_at, d8_summary, d8_lessons_learned, d8_team_recognition, d8_responsible_person, d8_completed_at, reviewed_by, reviewed_at, review_comments, phase1_approved_by, phase1_approved_at, phase2_approved_by, phase2_approved_at, created_by, initiated_by, initiated_at, owner, owner_department, customer_contact, target_close_date, d3_deadline, created_at, updated_at, d3_attachments, d5_attachments, d6_attachments, deleted_at FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D报告不存在', 'NOT_FOUND', 404);
    }

    const report = existing[0];

    if (report.status !== 'completed' || report.current_phase !== 'completed') {
      await conn.rollback();
      return ResponseHandler.error(res, '只有已完成的报告才能关闭归档', 'VALIDATION_ERROR', 400);
    }
    parseJsonFields(report);
    const gate = validatePhaseGate(report, 'completed');
    if (!gate.pass) {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        `以下必填项未完成：${gate.missing.join('、')}`,
        'VALIDATION_ERROR',
        400
      );
    }

    const userName = await getCurrentUserName(req);
    await EightDNcpLinkService.closeLinkedNcp(conn, report, userName);

    await conn.query('UPDATE eight_d_reports SET status = ?, current_phase = ? WHERE id = ?', [
      'closed',
      'closed',
      id,
    ]);
    await insertAuditLog(conn, id, 'close', 'completed', 'closed', '归档关闭8D报告', userName);

    await conn.commit();

    return ResponseHandler.success(res, null, '8D报告已归档关闭');
  } catch (error) {
    if (conn) await conn.rollback();
    if (error.isEightDNcpLinkError) {
      return ResponseHandler.error(res, error.message, error.errorCode, error.statusCode);
    }
    logger.error('关闭8D报告失败:', error);
    return ResponseHandler.error(res, '关闭8D报告失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 删除8D报告
 */
const deleteReport = async (req, res) => {
  let conn;
  try {
    const { id } = req.params;

    conn = await pool.getConnection();
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT id, status FROM eight_d_reports WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );
    if (existing.length === 0) {
      await conn.rollback();
      return ResponseHandler.error(res, '8D report not found', 'NOT_FOUND', 404);
    }

    if (existing[0].status !== 'draft') {
      await conn.rollback();
      return ResponseHandler.error(
        res,
        'Only draft reports can be deleted',
        'VALIDATION_ERROR',
        400
      );
    }

    await softDelete(conn, 'eight_d_reports', 'id', id);
    await conn.commit();
    return ResponseHandler.success(res, null, '8D report deleted');
  } catch (error) {
    if (conn) await conn.rollback();
    logger.error('删除8D报告失败:', error);
    return ResponseHandler.error(res, '删除8D报告失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (conn) conn.release();
  }
};

/**
 * 获取 8D 报告统计数据
 */
const getStatistics = async (req, res) => {
  try {
    const [stats] = await pool.query(`
            SELECT
                COUNT(*) as total,
                SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as draft_count,
                SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) as in_progress_count,
                SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END) as review_count,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_count,
                SUM(CASE WHEN status = 'closed' THEN 1 ELSE 0 END) as closed_count,
                SUM(CASE WHEN priority = 'critical' THEN 1 ELSE 0 END) as critical_count,
                SUM(CASE WHEN priority = 'high' THEN 1 ELSE 0 END) as high_count,
                SUM(CASE WHEN target_close_date IS NOT NULL AND target_close_date < CURDATE() AND status NOT IN ('completed', 'closed') THEN 1 ELSE 0 END) as overdue_count
            FROM eight_d_reports
            WHERE deleted_at IS NULL
        `);

    return ResponseHandler.success(res, stats[0]);
  } catch (error) {
    logger.error('获取8D报告统计失败:', error);
    return ResponseHandler.error(res, '获取统计失败', 'OPERATION_ERROR', 500, error);
  }
};

/**
 * AI智能分析 — 根据问题描述自动生成8D报告内容
 */
const aiAnalyze = async (req, res) => {
  const context = AIAnalysisRequestContext.forHttp(req, res);
  try {
    const {
      problemDescription,
      materialName,
      supplierName,
      defectType,
      quantityAffected,
      priority,
      occurrenceDate,
    } = req.body;

    if (typeof problemDescription !== 'string' || !problemDescription.trim()) {
      return ResponseHandler.error(res, '请输入问题描述', 'VALIDATION_ERROR', 400);
    }
    if (problemDescription.length > 2000) {
      return ResponseHandler.error(res, '问题描述长度不能超过2000个字符', 'VALIDATION_ERROR', 400);
    }
    const optionalTextFields = [
      ['物料名称', materialName],
      ['供应商名称', supplierName],
      ['缺陷类型', defectType],
      ['优先级', priority],
      ['发生日期', occurrenceDate],
    ];
    for (const [label, val] of optionalTextFields) {
      if (val !== undefined && val !== null && String(val).length > 200) {
        return ResponseHandler.error(res, `${label}长度不能超过200个字符`, 'VALIDATION_ERROR', 400);
      }
    }

    const userName = await context.run(() => getCurrentUserName(req));
    logger.info(`[8D-AI] 用户 ${userName} 请求AI分析`);

    // 获取真实的部门负责人名单作为AI的上下文 (保障关联真实且精确)
    const [deptManagers] = await context.run(() =>
      pool.query(
        `SELECT d.name as dept_name, u.id as manager_id, u.real_name as manager_name
             FROM departments d
             INNER JOIN users u ON d.manager_id = u.id
             WHERE d.status = 1 AND u.status = 1
               AND COALESCE(u.employee_status, 'active') = 'active'
               AND u.real_name IS NOT NULL AND TRIM(u.real_name) <> ''`
      )
    );

    // 整理为准确的部门负责人字符串，例如："品质部负责人：张三 \n 技术部负责人：李四"
    const usersListStr = deptManagers
      .map((d) => `${d.dept_name}负责人：${d.manager_name}`)
      .join('\n');

    const result = await context.run(() =>
      EightDAIService.generateFullReport(
        {
          problemDescription,
          materialName,
          supplierName,
          defectType,
          quantityAffected,
          priority,
          occurrenceDate,
          usersListStr, // 传递真实花名册
          teamDirectory: deptManagers,
        },
        context
      )
    );

    return ResponseHandler.success(res, result, 'AI分析完成');
  } catch (error) {
    if (req.aborted || res.destroyed || res.writableEnded) return;
    logger.error('AI分析8D报告失败:', error);
    const msg = error.message || 'AI分析失败，请稍后重试';
    return ResponseHandler.error(
      res,
      msg,
      error.errorCode || 'OPERATION_ERROR',
      error.httpStatus || 500,
      error
    );
  } finally {
    context.dispose();
  }
};

module.exports = {
  getReports,
  getReportById,
  createReport,
  updateReport,
  submitReview,
  submitPhase2Review,
  reviewReport,
  completeReport,
  closeReport,
  deleteReport,
  getStatistics,
  getReportLogs,
  aiAnalyze,
};
