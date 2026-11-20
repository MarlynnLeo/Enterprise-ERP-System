'use strict';

const BusinessError = require('../../utils/BusinessError');
const invalid = (message) => new BusinessError(message, null, 'VALIDATION_ERROR', 400);
const scopeId = (value) => (value == null || value === '' ? null : Number(value));

/** Task output and the quantities processed at each step are different facts. */
class ProductionReportQuantityService {
  static reportingConflictCondition() {
    return `(EXISTS (SELECT 1 FROM production_reports task_report
      WHERE task_report.task_id = pt.id AND task_report.process_id IS NULL AND task_report.completed_quantity > 0)
      AND EXISTS (SELECT 1 FROM production_reports process_report
      WHERE process_report.task_id = pt.id AND process_report.process_id IS NOT NULL AND process_report.completed_quantity > 0))`;
  }

  static outputCondition() {
    return `(NOT ${this.reportingConflictCondition()} AND (pr.process_id IS NULL OR pr.process_id = (
      SELECT output_process.id FROM production_processes output_process
      WHERE output_process.task_id = pt.id AND output_process.status <> 'cancelled'
      ORDER BY output_process.sequence DESC, output_process.id DESC LIMIT 1)))`;
  }

  static async read(connection, taskId, { excludeReportId = null, lock = true } = {}) {
    const locking = lock ? ' FOR UPDATE' : '';
    const [processes] = await connection.query(
      `SELECT id, quantity, status, sequence, progress FROM production_processes
        WHERE task_id = ? ORDER BY sequence, id${locking}`,
      [taskId]
    );
    const [rows] = await connection.query(
      `SELECT process_id, COALESCE(SUM(completed_quantity), 0) as total_reported,
              COALESCE(SUM(qualified_quantity), 0) AS qualified_quantity,
              COALESCE(SUM(defective_quantity), 0) AS defective_quantity,
              COALESCE(SUM(work_hours), 0) AS total_work_hours, COUNT(*) AS report_count
         FROM production_reports WHERE task_id = ?${excludeReportId == null ? '' : ' AND id != ?'}
         GROUP BY process_id${locking}`,
      excludeReportId == null ? [taskId] : [taskId, excludeReportId]
    );
    const scopes = new Map(rows.map((row) => [scopeId(row.process_id), row]));
    const hasTaskReports = Number(scopes.get(null)?.total_reported || 0) > 0;
    const hasProcessReports = rows.some(
      (row) => scopeId(row.process_id) !== null && Number(row.total_reported) > 0
    );
    if (hasTaskReports && hasProcessReports) {
      throw invalid('任务报工与工序报工已混用，请先核对并统一已有报工的工序归属');
    }

    const reworkQualifiedByProcess = new Map();
    const activeProcesses = (Array.isArray(processes) ? processes : []).filter(
      (row) => row.status !== 'cancelled'
    );
    const hasDefectiveProcessReport = rows.some(
      (row) => scopeId(row.process_id) !== null && Number(row.defective_quantity || 0) > 0
    );
    if (activeProcesses.length > 1 && hasDefectiveProcessReport) {
      try {
        const [rawReworkRows] = await connection.query(
          `SELECT COALESCE(src_qi.process_id, reinsp.process_id) AS process_id,
                  COALESCE(SUM(reinsp.qualified_quantity), 0) AS rework_qualified
             FROM quality_inspections reinsp
             JOIN document_links dl
               ON dl.target_type = 'quality_inspection'
              AND dl.target_id = reinsp.id
              AND dl.source_type = 'rework_task'
             JOIN rework_tasks rt
               ON rt.id = dl.source_id
              AND rt.status = 'completed'
             JOIN nonconforming_products ncp
               ON ncp.id = rt.ncp_id
              AND ncp.deleted_at IS NULL
             LEFT JOIN quality_inspections src_qi
               ON src_qi.id = ncp.inspection_id
              AND src_qi.deleted_at IS NULL
            WHERE reinsp.deleted_at IS NULL
              AND reinsp.status IN ('passed', 'partial', 'completed')
              AND (reinsp.task_id = ? OR src_qi.task_id = ? OR src_qi.reference_id = ?)
            GROUP BY COALESCE(src_qi.process_id, reinsp.process_id)`,
          [taskId, taskId, taskId]
        );
        for (const rRow of Array.isArray(rawReworkRows) ? rawReworkRows : []) {
          const pid = scopeId(rRow.process_id);
          if (pid !== null) {
            reworkQualifiedByProcess.set(pid, Number(rRow.rework_qualified) || 0);
          }
        }
      } catch (reworkErr) {
        if (
          reworkErr?.code !== 'ER_NO_SUCH_TABLE' &&
          !/no such table|Unexpected SQL/i.test(String(reworkErr?.message || ''))
        ) {
          throw reworkErr;
        }
      }
    }

    return { processes, scopes, hasTaskReports, hasProcessReports, reworkQualifiedByProcess };
  }

  static assertCanReport(context, task, processId, quantity) {
    const id = scopeId(processId);
    if (id !== null && (!Number.isSafeInteger(id) || id <= 0)) throw invalid('报工工序无效');
    const process = id === null ? null : context.processes.find((row) => Number(row.id) === id);
    if (id !== null && (!process || process.status === 'cancelled')) {
      throw invalid('报工工序不属于当前生产任务或已取消');
    }
    if ((id === null && context.hasProcessReports) || (id !== null && context.hasTaskReports)) {
      throw invalid('同一任务不能混用任务报工和工序报工，请保持已有报工的计量方式');
    }
    const limit = Number(process?.quantity ?? task.quantity);
    const used = Number(context.scopes.get(id)?.total_reported || 0);
    if (!(limit > 0) || used + quantity > limit + 0.000001) {
      throw invalid(
        `累计报工数量不能超过${process ? '工序' : '任务'}数量，剩余可报工 ${Math.max(0, limit - used)}`
      );
    }

    // 存在 sequence 更小的非取消前序工序时，强制校验当前工序累计报工不得超过紧邻前序工序的累计合格数量（含关联复检合格返工数）
    if (id !== null && process) {
      const activeProcesses = (context.processes || []).filter((row) => row.status !== 'cancelled');
      const predecessors = activeProcesses.filter(
        (row) => Number(row.sequence) < Number(process.sequence)
      );
      if (predecessors.length > 0) {
        const immediatePrev = predecessors[predecessors.length - 1];
        const prevId = scopeId(immediatePrev.id);
        const prevScope = context.scopes.get(prevId);
        const prevReported = Number(prevScope?.total_reported || 0);
        if (prevReported <= 0 && immediatePrev.status !== 'completed') {
          throw new BusinessError('请先完成前序工序', null, 'PREVIOUS_PROCESS_REQUIRED', 409);
        }
        if (prevReported > 0 || immediatePrev.status !== 'completed') {
          const prevQualified = Number(prevScope?.qualified_quantity || 0);
          const prevReworkQualified = Number(context.reworkQualifiedByProcess?.get(prevId) || 0);
          const maxFromPrev = prevQualified + prevReworkQualified;
          if (used + quantity > maxFromPrev + 0.000001) {
            throw invalid(
              `累计报工数量不能超过前序工序合格数量(${maxFromPrev})，剩余可报工 ${Math.max(0, maxFromPrev - used)}`
            );
          }
        }
      }
    }
  }

  static assertExpectedQuantity(context, processId, expected) {
    if (
      !['number', 'string'].includes(typeof expected) ||
      !/^\d+(?:\.\d{1,4})?$/.test(String(expected).trim()) ||
      !Number.isFinite(Number(expected))
    ) {
      throw invalid('请先重新读取当前已报工数量后再提交');
    }
    const current = Number(context.scopes.get(scopeId(processId))?.total_reported || 0);
    if (Math.abs(current - Number(expected)) > 0.000001) {
      throw new BusinessError(
        '已报工数量已变化，请重新加载报工额度并核对记录，避免重复报工',
        null,
        'CONFLICT',
        409
      );
    }
  }

  static assertCorrection(context, oldProcessId, oldQuantity, nextProcessId, nextQuantity) {
    const oldId = scopeId(oldProcessId);
    if (oldId === null) return;
    const process = context.processes.find((row) => Number(row.id) === oldId);
    if (
      process?.status === 'completed' &&
      (oldId !== scopeId(nextProcessId) || Number(nextQuantity) < Number(oldQuantity) - 0.000001)
    ) {
      throw invalid('已完成工序的报工不能减少产量、删除或更换工序，避免破坏后续工序依据');
    }
  }

  static summarize(context, task, selectedProcessId) {
    const active = context.processes.filter((row) => row.status !== 'cancelled');
    const last = active[active.length - 1];
    const outputId = context.hasProcessReports ? scopeId(last?.id) : null;
    const output = context.scopes.get(outputId) || {};
    const totalReported = Number(output.total_reported || 0);
    const selectedId = selectedProcessId === undefined ? outputId : scopeId(selectedProcessId);
    const selected = context.scopes.get(selectedId) || {};
    const process = active.find((row) => Number(row.id) === selectedId);
    const planQuantity = Number(process?.quantity ?? task.quantity) || 0;
    const reportedQuantity = Number(selected.total_reported || 0);
    const progress =
      context.hasProcessReports && active.length
        ? Math.round(
            (active.reduce(
              (sum, row) =>
                sum +
                (row.status === 'completed'
                  ? 1
                  : Math.min(
                      1,
                      Number(context.scopes.get(Number(row.id))?.total_reported || 0) /
                        (Number(row.quantity) || Number(task.quantity) || 1)
                    )),
              0
            ) /
              active.length) *
              100
          )
        : Math.min(100, Math.round((totalReported / (Number(task.quantity) || 1)) * 100));
    return {
      totalReported,
      progress,
      planQuantity,
      reportedQuantity,
      selected,
      outputProcessId: outputId,
      reportingMode: context.hasProcessReports ? 'process' : 'task',
      totalWorkHours: [...context.scopes.values()].reduce(
        (sum, row) => sum + Number(row.total_work_hours || 0),
        0
      ),
      reportCount: [...context.scopes.values()].reduce(
        (sum, row) => sum + Number(row.report_count || 0),
        0
      ),
    };
  }
}

module.exports = ProductionReportQuantityService;
