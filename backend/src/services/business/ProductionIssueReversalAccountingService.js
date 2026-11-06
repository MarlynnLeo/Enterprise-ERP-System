'use strict';

const {
  PRODUCTION_PLAN_STATUS_FLOW,
  PRODUCTION_TASK_STATUS_FLOW,
} = require('../../constants/systemConstants');

const fail = (message, code) => {
  throw Object.assign(new Error(message), { code, statusCode: 409 });
};
const positiveId = (value) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const receivedStatuses = new Set([
  'inspection',
  'quality_passed',
  'warehousing',
  'completed',
  'warehoused',
]);
const costTypes = [
  'PRODUCTION_MATERIAL',
  'PRODUCTION_LABOR',
  'PRODUCTION_OVERHEAD',
  'PRODUCTION_COMPLETE',
];

/** Production material GL is generated at approved completion, not at issue. */
class ProductionIssueReversalAccountingService {
  static async verifyDeferredCost(connection, { outbound, sourceNo, postingDocumentIds } = {}) {
    if (
      !outbound ||
      !positiveId(outbound.id) ||
      typeof sourceNo !== 'string' ||
      !sourceNo ||
      !['production_task', 'production_plan', 'batch_production_tasks'].includes(
        outbound.reference_type
      ) ||
      !Array.isArray(postingDocumentIds) ||
      !postingDocumentIds.length ||
      postingDocumentIds.some((id) => !positiveId(id))
    ) {
      return null;
    }

    const taskIds = new Set();
    const planIds = new Set();
    const sourceCodes = new Set();
    let tasks;
    if (outbound.reference_type === 'production_plan') {
      const planId = positiveId(outbound.reference_id);
      if (!planId) fail('生产发料缺少有效来源计划', 'POSTING_SOURCE_CHANGED');
      const [[plan]] = await connection.execute(
        'SELECT id, status, code FROM production_plans WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [planId]
      );
      if (!plan) fail('生产发料来源计划不存在', 'POSTING_SOURCE_CHANGED');
      this.assertBeforeCompletion(plan, PRODUCTION_PLAN_STATUS_FLOW);
      planIds.add(planId);
      if (plan.code) sourceCodes.add(plan.code);
      [tasks] = await connection.execute(
        'SELECT id, plan_id, status, code FROM production_tasks WHERE plan_id = ? AND deleted_at IS NULL ORDER BY id FOR UPDATE',
        [planId]
      );
    } else {
      let ids;
      if (outbound.reference_type === 'production_task') {
        ids = [positiveId(outbound.reference_id || outbound.production_task_id)];
      } else {
        try {
          ids =
            typeof outbound.source_task_ids === 'string'
              ? JSON.parse(outbound.source_task_ids)
              : outbound.source_task_ids;
        } catch {
          ids = null;
        }
      }
      if (!Array.isArray(ids) || !ids.length || ids.some((id) => !positiveId(id)))
        fail('生产发料缺少完整来源任务', 'POSTING_SOURCE_CHANGED');
      ids = [...new Set(ids.map(Number))];
      [tasks] = await connection.execute(
        `SELECT id, plan_id, status, code FROM production_tasks
          WHERE id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL ORDER BY id FOR UPDATE`,
        ids
      );
      if (tasks.length !== ids.length) fail('部分生产发料来源任务不存在', 'POSTING_SOURCE_CHANGED');
    }
    for (const task of tasks) {
      this.assertBeforeCompletion(task);
      taskIds.add(Number(task.id));
      if (positiveId(task.plan_id)) planIds.add(Number(task.plan_id));
      if (task.code) sourceCodes.add(task.code);
    }

    const inboundClauses = [];
    const inboundParams = [];
    if (taskIds.size) {
      const placeholders = [...taskIds].map(() => '?').join(',');
      inboundClauses.push(
        `(ib.reference_type IN ('production_task','production') AND ib.reference_id IN (${placeholders}))`,
        `qi.reference_id IN (${placeholders})`,
        `qi.task_id IN (${placeholders})`
      );
      inboundParams.push(...taskIds, ...taskIds, ...taskIds);
    }
    if (planIds.size) {
      inboundClauses.push(
        `(ib.reference_type = 'production_plan' AND ib.reference_id IN (${[...planIds].map(() => '?').join(',')}))`
      );
      inboundParams.push(...planIds);
    }
    const [inbounds] = await connection.execute(
      `SELECT ib.id FROM inventory_inbound ib
         LEFT JOIN quality_inspections qi ON qi.id = ib.inspection_id AND qi.deleted_at IS NULL
        WHERE ib.inbound_type = 'production' AND COALESCE(ib.is_deleted,0) = 0 AND ib.deleted_at IS NULL
          AND ib.status NOT IN ('draft','cancelled','reversed')
          AND (${inboundClauses.join(' OR ')}) LIMIT 1 FOR UPDATE`,
      inboundParams
    );
    if (inbounds.length)
      fail('来源生产已进入入库阶段，不能按尚未结转成本的发料撤销', 'PRODUCTION_COST_PHASE_REACHED');

    const costClauses = [];
    const costParams = [];
    if (taskIds.size) {
      costClauses.push(
        `(transaction_type IN (${costTypes.map(() => '?').join(',')}) AND transaction_id IN (${[...taskIds].map(() => '?').join(',')}))`
      );
      costParams.push(...costTypes, ...taskIds);
    }
    const costNumbers = [...sourceCodes].flatMap((code) => [
      code,
      ...costTypes.map((type) => `${String(code).slice(0, 30)}-${type.replace('PRODUCTION_', '')}`),
    ]);
    if (costNumbers.length) {
      costClauses.push(
        `(document_type IN ('production_cost_transfer','PRODUCTION_MATERIAL') AND document_number IN (${costNumbers.map(() => '?').join(',')}))`
      );
      costParams.push(...costNumbers);
    }
    if (costClauses.length) {
      const [costEntries] = await connection.execute(
        `SELECT id FROM gl_entries WHERE COALESCE(is_reversed,0) = 0
          AND (${costClauses.join(' OR ')}) LIMIT 1 FOR UPDATE`,
        costParams
      );
      if (costEntries.length)
        fail('来源生产已有成本凭证，不能按尚未结转成本的发料撤销', 'PRODUCTION_COST_PHASE_REACHED');
    }

    const [rows] = await connection.execute(
      `SELECT d.id AS posting_id, d.source_id, d.source_type, d.posting_kind, d.finance_status, d.locked,
              l.id AS line_id, l.material_id, l.location_id, l.transaction_type, l.reference_no,
              l.signed_quantity, l.posted_quantity, l.posted_value,
              il.id AS ledger_id, il.material_id AS ledger_material_id, il.location_id AS ledger_location_id,
              il.transaction_type AS ledger_transaction_type, il.reference_no AS ledger_reference_no,
              il.quantity AS ledger_quantity, il.unit_cost AS ledger_unit_cost, il.total_value AS ledger_value
         FROM inventory_posting_documents d
         JOIN inventory_posting_lines l ON l.posting_document_id = d.id
         LEFT JOIN inventory_ledger il ON il.posting_document_id = d.id AND il.posting_line_id = l.id
        WHERE d.id IN (${postingDocumentIds.map(() => '?').join(',')}) AND d.source_no = ?
        ORDER BY d.id, l.id, il.id FOR UPDATE`,
      [...postingDocumentIds.map(Number), sourceNo]
    );
    if (!rows.length || new Set(rows.map((row) => Number(row.posting_id))).size !== 1)
      fail('生产发料缺少唯一原始过账记录，已阻止反审核', 'INVENTORY_POSTING_INCOMPLETE');
    const lineIds = new Set();
    for (const row of rows) {
      if (
        row.posting_kind !== 'movement' ||
        !['outbound', 'outbound_supplement', 'production_outbound'].includes(row.source_type) ||
        (row.source_id != null && Number(row.source_id) !== Number(outbound.id)) ||
        !['approved', 'reversed'].includes(row.finance_status) ||
        Number(row.locked) !== 1 ||
        row.transaction_type !== 'production_outbound' ||
        lineIds.has(Number(row.line_id)) ||
        !positiveId(row.ledger_id) ||
        row.ledger_transaction_type !== 'production_outbound' ||
        Number(row.ledger_material_id) !== Number(row.material_id) ||
        Number(row.ledger_location_id) !== Number(row.location_id) ||
        row.ledger_reference_no !== row.reference_no ||
        row.posted_quantity == null ||
        row.posted_value == null ||
        row.ledger_value == null ||
        !Number.isFinite(Number(row.signed_quantity)) ||
        !(Number(row.signed_quantity) < 0) ||
        !Number.isFinite(Number(row.posted_quantity)) ||
        !Number.isFinite(Number(row.ledger_quantity)) ||
        !Number.isFinite(Number(row.posted_value)) ||
        !Number.isFinite(Number(row.ledger_value)) ||
        !Number.isFinite(Number(row.ledger_unit_cost)) ||
        !(Number(row.ledger_unit_cost) > 0) ||
        Math.abs(Number(row.signed_quantity) - Number(row.posted_quantity)) > 0.000001 ||
        Math.abs(Number(row.posted_quantity) - Number(row.ledger_quantity)) > 0.000001 ||
        Math.abs(Math.abs(Number(row.posted_value)) - Math.abs(Number(row.ledger_value))) > 0.005 ||
        Math.abs(
          Math.abs(Number(row.ledger_quantity)) * Number(row.ledger_unit_cost) -
            Math.abs(Number(row.ledger_value))
        ) > 0.005
      ) {
        fail('生产发料原始过账与台账不完整或不一致，已阻止反审核', 'INVENTORY_POSTING_INCOMPLETE');
      }
      lineIds.add(Number(row.line_id));
    }
    return {
      accountingStage: 'production_completion_pending',
      sourceNo,
      postingDocumentIds: [...new Set(rows.map((row) => Number(row.posting_id)))],
      ledgerIds: rows.map((row) => Number(row.ledger_id)),
    };
  }

  static assertBeforeCompletion(source, statusFlow = PRODUCTION_TASK_STATUS_FLOW) {
    if (!Object.hasOwn(statusFlow, source.status) || receivedStatuses.has(source.status))
      fail(
        `来源生产单据 ${source.code || source.id} 已进入 ${source.status} 阶段`,
        'PRODUCTION_COST_PHASE_REACHED'
      );
  }
}

module.exports = ProductionIssueReversalAccountingService;
