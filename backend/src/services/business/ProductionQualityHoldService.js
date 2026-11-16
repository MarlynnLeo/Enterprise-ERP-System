const BusinessError = require('../../utils/BusinessError');

const isReleased = (inspection) =>
  ['passed', 'conditional'].includes(inspection.first_article_result) &&
  ['passed', 'partial', 'completed'].includes(inspection.status) &&
  Number(inspection.production_can_continue) === 1 &&
  Number(inspection.inspector_id) > 0 &&
  Boolean(inspection.actual_date) &&
  (inspection.first_article_result !== 'conditional' ||
    Boolean(String(inspection.note || '').trim()));

async function releasedThroughRework(connection, inspections) {
  const releasedIds = new Set(inspections.filter(isReleased).map((row) => Number(row.id)));
  const heldInspections = inspections.filter(
    (row) =>
      !isReleased(row) &&
      (['failed', 'partial'].includes(row.status) ||
        ['failed', 'conditional'].includes(row.first_article_result))
  );
  if (!releasedIds.size || !heldInspections.length) return releasedIds;

  // Rework completion creates a new inspection and records this exact link.
  // Do not lock rework rows after the task/inspection locks: its completion path
  // locks the rework first. A not-yet-committed completion conservatively stays held.
  const [rows] = await connection.query(
    `SELECT ncp.id AS ncp_id, ncp.inspection_id AS source_inspection_id,
            ncp.quantity AS ncp_quantity, ncp.status AS ncp_status,
            rt.id AS rework_id, rt.status AS rework_status, rt.quantity AS rework_quantity,
            dl.target_id AS reinspection_id
       FROM nonconforming_products ncp
       LEFT JOIN rework_tasks rt ON rt.ncp_id = ncp.id AND rt.status <> 'cancelled'
       LEFT JOIN document_links dl ON dl.source_type = 'rework_task' AND dl.source_id = rt.id
         AND dl.target_type = 'quality_inspection'
      WHERE ncp.inspection_id IN (?) AND ncp.deleted_at IS NULL
      ORDER BY ncp.id, rt.id, dl.target_id`,
    [heldInspections.map((row) => row.id)]
  );
  const byId = new Map(inspections.map((row) => [Number(row.id), row]));
  const sources = new Map();
  const targetOwners = new Map();
  for (const row of rows) {
    const sourceId = Number(row.source_inspection_id);
    if (!sources.has(sourceId)) sources.set(sourceId, new Map());
    const ncps = sources.get(sourceId);
    if (!ncps.has(Number(row.ncp_id))) {
      ncps.set(Number(row.ncp_id), {
        quantity: Number(row.ncp_quantity),
        status: row.ncp_status,
        reworks: new Map(),
      });
    }
    const ncp = ncps.get(Number(row.ncp_id));
    if (!row.rework_id) continue;
    if (!ncp.reworks.has(Number(row.rework_id))) {
      ncp.reworks.set(Number(row.rework_id), {
        status: row.rework_status,
        quantity: Number(row.rework_quantity),
        targets: new Set(),
      });
    }
    if (row.reinspection_id) {
      const targetId = Number(row.reinspection_id);
      ncp.reworks.get(Number(row.rework_id)).targets.add(targetId);
      if (!targetOwners.has(targetId)) targetOwners.set(targetId, new Set());
      targetOwners.get(targetId).add(Number(row.rework_id));
    }
  }

  const resolve = (id, visiting = new Set()) => {
    if (releasedIds.has(id)) return true;
    if (visiting.has(id) || !byId.has(id) || !sources.has(id)) return false;
    const nextVisiting = new Set([...visiting, id]);
    const ncps = [...sources.get(id).values()];
    const original = byId.get(id);
    const failedQuantity =
      Number(original.unqualified_quantity) ||
      (original.status === 'failed' ? Number(original.quantity) : 0);
    if (
      failedQuantity > 0 &&
      ncps.reduce((sum, ncp) => sum + ncp.quantity, 0) + 0.000001 < failedQuantity
    )
      return false;
    const usedTargets = new Set();
    for (const ncp of ncps) {
      if (
        !Number.isFinite(ncp.quantity) ||
        ncp.quantity <= 0 ||
        ncp.status === 'cancelled' ||
        !ncp.reworks.size
      )
        return false;
      let reworked = 0;
      for (const rework of ncp.reworks.values()) {
        if (
          rework.status !== 'completed' ||
          !Number.isFinite(rework.quantity) ||
          rework.quantity <= 0
        )
          return false;
        const target = [...rework.targets].find((targetId) => {
          const inspection = byId.get(targetId);
          return (
            inspection &&
            targetOwners.get(targetId)?.size === 1 &&
            !usedTargets.has(targetId) &&
            Number(inspection.quantity) + 0.000001 >= rework.quantity &&
            resolve(targetId, nextVisiting)
          );
        });
        if (!target) return false;
        usedTargets.add(target);
        reworked += rework.quantity;
      }
      if (reworked + 0.000001 < ncp.quantity) return false;
    }
    releasedIds.add(id);
    return true;
  };
  for (const inspection of heldInspections) resolve(Number(inspection.id));
  return releasedIds;
}

/** Caller must hold the task row lock before locking its quality evidence. */
async function getTaskFirstArticleReleaseState(connection, task) {
  const [inspections] = await connection.query(
    `SELECT id, inspection_no, status, first_article_result, production_can_continue,
            inspector_id, actual_date, note, quantity, unqualified_quantity
       FROM quality_inspections
      WHERE inspection_type = 'first_article'
        AND (task_id = ? OR (task_id IS NULL AND reference_id = ?))
        AND deleted_at IS NULL AND (status IS NULL OR status <> 'cancelled')
      ORDER BY id FOR UPDATE`,
    [task.id, task.id]
  );
  const releasedIds = await releasedThroughRework(connection, inspections);
  return { inspections, releasedIds };
}

async function getReleasedTaskFirstArticleIds(connection, taskId) {
  return (await getTaskFirstArticleReleaseState(connection, { id: taskId })).releasedIds;
}

async function assertTaskQualityReleased(connection, task) {
  const { inspections, releasedIds } = await getTaskFirstArticleReleaseState(connection, task);
  const qualityPause = /首检|质量/.test(String(task.pause_reason || ''));
  const blocked = inspections.some((inspection) => {
    if (releasedIds.has(Number(inspection.id))) return false;
    // A new task may run its first sample while the initial inspection is pending.
    // A quality hold, failed result, or conditional decision needs explicit release.
    return (
      qualityPause ||
      ['failed', 'partial', 'passed', 'completed'].includes(inspection.status) ||
      ['failed', 'conditional', 'passed'].includes(inspection.first_article_result)
    );
  });
  if (blocked || (qualityPause && !inspections.some(isReleased))) {
    const error = new BusinessError(
      '首检尚未质量放行，不能开始或恢复生产；请先完成复检或登记有依据的条件放行',
      null,
      'QUALITY_RELEASE_REQUIRED',
      400
    );
    error.code = error.errorCode;
    error.statusCode = error.httpStatus;
    throw error;
  }
}

/**
 * 判定处于 partial/failed 状态的过程检验是否已通过合法不良品闭环处置（返工复检通过 / 批准让步接收 / 完成报废）
 * 仅用于 process 检验；pending / in_progress 状态一律维持阻塞。
 */
async function getClosedTaskProcessInspectionIds(connection, processInspections = []) {
  const heldInspections = processInspections.filter(
    (row) => row.inspection_type === 'process' && ['partial', 'failed'].includes(row.status)
  );
  const closedIds = new Set();
  if (!heldInspections.length) return closedIds;

  const heldIds = heldInspections.map((row) => Number(row.id)).filter((id) => id > 0);
  if (!heldIds.length) return closedIds;

  const [rows] = await connection.query(
    `SELECT ncp.id AS ncp_id,
            ncp.inspection_id AS source_inspection_id,
            ncp.quantity AS ncp_quantity,
            ncp.handled_quantity AS ncp_handled_quantity,
            ncp.disposition AS ncp_disposition,
            ncp.concession_status AS ncp_concession_status,
            ncp.status AS ncp_status,
            rt.id AS rework_id,
            rt.status AS rework_status,
            rt.quantity AS rework_quantity,
            dl.target_id AS reinspection_id,
            reinsp.status AS reinspection_status,
            reinsp.quantity AS reinspection_quantity,
            reinsp.unqualified_quantity AS reinspection_unqualified_quantity,
            sr.id AS scrap_id,
            sr.status AS scrap_status,
            sr.quantity AS scrap_quantity
       FROM nonconforming_products ncp
       LEFT JOIN rework_tasks rt
         ON rt.ncp_id = ncp.id
        AND rt.status <> 'cancelled'
       LEFT JOIN document_links dl
         ON dl.source_type = 'rework_task'
        AND dl.source_id = rt.id
        AND dl.target_type = 'quality_inspection'
       LEFT JOIN quality_inspections reinsp
         ON reinsp.id = dl.target_id
        AND reinsp.deleted_at IS NULL
       LEFT JOIN scrap_records sr
         ON sr.ncp_id = ncp.id
        AND sr.status <> 'cancelled'
      WHERE ncp.inspection_id IN (?)
        AND ncp.deleted_at IS NULL
      ORDER BY ncp.id, rt.id, dl.target_id, sr.id`,
    [heldIds]
  );

  const ncpsBySource = new Map();
  const reworkTargetOwners = new Map();
  for (const row of rows) {
    const sourceId = Number(row.source_inspection_id);
    if (!heldIds.includes(sourceId)) continue;
    if (!ncpsBySource.has(sourceId)) ncpsBySource.set(sourceId, new Map());
    const sourceNcps = ncpsBySource.get(sourceId);
    const ncpId = Number(row.ncp_id);
    if (!sourceNcps.has(ncpId)) {
      sourceNcps.set(ncpId, {
        quantity: Number(row.ncp_quantity) || 0,
        handledQuantity: Number(row.ncp_handled_quantity) || 0,
        disposition: row.ncp_disposition,
        concessionStatus: row.ncp_concession_status,
        status: row.ncp_status,
        reworks: new Map(),
        scraps: new Map(),
      });
    }
    const ncp = sourceNcps.get(ncpId);
    if (row.rework_id) {
      const reworkId = Number(row.rework_id);
      if (!ncp.reworks.has(reworkId)) {
        ncp.reworks.set(reworkId, {
          status: row.rework_status,
          quantity: Number(row.rework_quantity) || 0,
          reinspections: new Map(),
        });
      }
      if (row.reinspection_id) {
        const reinspId = Number(row.reinspection_id);
        ncp.reworks.get(reworkId).reinspections.set(reinspId, {
          id: reinspId,
          status: row.reinspection_status,
          quantity: Number(row.reinspection_quantity) || 0,
          unqualifiedQuantity: Number(row.reinspection_unqualified_quantity) || 0,
        });
        if (!reworkTargetOwners.has(reinspId)) reworkTargetOwners.set(reinspId, new Set());
        reworkTargetOwners.get(reinspId).add(reworkId);
      }
    }
    if (row.scrap_id) {
      const scrapId = Number(row.scrap_id);
      if (!ncp.scraps.has(scrapId)) {
        ncp.scraps.set(scrapId, {
          status: row.scrap_status,
          quantity: Number(row.scrap_quantity) || 0,
        });
      }
    }
  }

  const computeClosedNcpQuantity = (ncp) => {
    if (!Number.isFinite(ncp.quantity) || ncp.quantity <= 0) return 0;
    if (['pending', 'cancelled'].includes(ncp.status)) return 0;

    if (ncp.disposition === 'use_as_is') {
      if (
        ncp.concessionStatus === 'approved' &&
        ['processing', 'completed', 'closed'].includes(ncp.status)
      ) {
        return Math.min(ncp.quantity, ncp.handledQuantity > 0 ? ncp.handledQuantity : ncp.quantity);
      }
      return 0;
    }

    if (ncp.disposition === 'scrap') {
      if (!['completed', 'closed'].includes(ncp.status) || !ncp.scraps.size) return 0;
      const scraps = [...ncp.scraps.values()];
      if (scraps.some((sr) => sr.status !== 'completed' || sr.quantity <= 0)) return 0;
      const scrapped = scraps.reduce((sum, sr) => sum + sr.quantity, 0);
      return Math.min(ncp.quantity, scrapped);
    }

    if (ncp.disposition === 'rework') {
      if (!['completed', 'closed'].includes(ncp.status) || !ncp.reworks.size) return 0;
      const usedTargets = new Set();
      let reworked = 0;
      for (const rework of ncp.reworks.values()) {
        if (rework.status !== 'completed' || !Number.isFinite(rework.quantity) || rework.quantity <= 0) {
          return 0;
        }
        const matched = [...rework.reinspections.values()].find((reinsp) => {
          const reinspClosed =
            (['passed', 'completed'].includes(reinsp.status) && reinsp.unqualifiedQuantity <= 0) ||
            closedIds.has(reinsp.id);
          return (
            reinspClosed &&
            reworkTargetOwners.get(reinsp.id)?.size === 1 &&
            !usedTargets.has(reinsp.id) &&
            reinsp.quantity + 0.000001 >= rework.quantity
          );
        });
        if (!matched) return 0;
        usedTargets.add(matched.id);
        reworked += rework.quantity;
      }
      return Math.min(ncp.quantity, reworked);
    }

    return 0;
  };

  // 若存在返工复检后再次局部返工的多跳链表，迭代收敛直至无新增关闭的过程检验
  let changed = true;
  while (changed) {
    changed = false;
    for (const inspection of heldInspections) {
      const inspectionId = Number(inspection.id);
      if (closedIds.has(inspectionId)) continue;
      const sourceNcps = ncpsBySource.get(inspectionId);
      if (!sourceNcps || !sourceNcps.size) continue;

      const unqualified = Number(inspection.unqualified_quantity);
      const requiredQty =
        Number.isFinite(unqualified) && unqualified > 0
          ? unqualified
          : Number(inspection.quantity) || 0;
      if (requiredQty <= 0) continue;

      const closedQty = [...sourceNcps.values()].reduce(
        (sum, ncp) => sum + computeClosedNcpQuantity(ncp),
        0
      );
      if (closedQty + 0.000001 >= requiredQty) {
        closedIds.add(inspectionId);
        changed = true;
      }
    }
  }

  return closedIds;
}

/**
 * 统一过滤任务下尚未关闭的首检与过程检验（单一事实来源）：
 * - 首检按条件放行或返工复检闭环放行
 * - 过程检验在 partial/failed 且不合格量全部完成合规处置闭环后解除阻塞
 */
async function filterOpenTaskInspections(connection, taskId, openInspections = []) {
  if (!Array.isArray(openInspections) || openInspections.length === 0) return [];
  let remaining = openInspections;

  if (remaining.some((row) => row.inspection_type === 'first_article')) {
    const releasedFirstIds = await getReleasedTaskFirstArticleIds(connection, taskId);
    remaining = remaining.filter(
      (row) => row.inspection_type !== 'first_article' || !releasedFirstIds.has(Number(row.id))
    );
  }

  const heldProcesses = remaining.filter(
    (row) => row.inspection_type === 'process' && ['partial', 'failed'].includes(row.status)
  );
  if (heldProcesses.length > 0) {
    const closedProcessIds = await getClosedTaskProcessInspectionIds(connection, remaining);
    remaining = remaining.filter(
      (row) => row.inspection_type !== 'process' || !closedProcessIds.has(Number(row.id))
    );
  }

  return remaining;
}

/** Batch-load open first-article/process inspections keyed by task ID for list views. */
async function findOpenTaskInspectionsMap(connection, taskIds = []) {
  const resultMap = new Map();
  const ids = [...new Set(taskIds.map((id) => Number(id)).filter((id) => id > 0))];
  if (!ids.length) return resultMap;

  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await connection.query(
    `SELECT id, task_id, reference_id, inspection_no, inspection_type, status,
            first_article_result, production_can_continue, inspector_id, actual_date,
            note, quantity, unqualified_quantity, process_id, process_name
     FROM quality_inspections
     WHERE (task_id IN (${placeholders}) OR (task_id IS NULL AND reference_id IN (${placeholders})))
       AND inspection_type IN ('first_article', 'process')
       AND deleted_at IS NULL
       AND (status IS NULL OR status <> 'cancelled')
     ORDER BY CASE inspection_type WHEN 'first_article' THEN 0 WHEN 'process' THEN 1 ELSE 2 END, id ASC`,
    [...ids, ...ids]
  );

  const byTask = new Map();
  for (const row of rows) {
    const tid = Number(row.task_id || row.reference_id);
    if (!tid) continue;
    if (!byTask.has(tid)) byTask.set(tid, []);
    byTask.get(tid).push(row);
  }

  for (const [tid, taskInspections] of byTask.entries()) {
    const firstArticles = taskInspections.filter((item) => item.inspection_type === 'first_article');
    const releasedFirstIds = firstArticles.length
      ? await releasedThroughRework(connection, firstArticles)
      : new Set();
    const processInspections = taskInspections.filter((item) => item.inspection_type === 'process');
    const closedProcessIds = processInspections.length
      ? await getClosedTaskProcessInspectionIds(connection, processInspections)
      : new Set();

    const open = taskInspections.filter((item) => {
      if (item.inspection_type === 'first_article') {
        return !['passed', 'completed'].includes(item.status) && !releasedFirstIds.has(Number(item.id));
      }
      return !['passed', 'completed'].includes(item.status) && !closedProcessIds.has(Number(item.id));
    });
    if (open.length > 0) {
      resultMap.set(tid, open);
    }
  }

  return resultMap;
}

module.exports = {
  assertTaskQualityReleased,
  getReleasedTaskFirstArticleIds,
  getClosedTaskProcessInspectionIds,
  filterOpenTaskInspections,
  isReleased,
  releasedThroughRework,
  findOpenTaskInspectionsMap,
};
