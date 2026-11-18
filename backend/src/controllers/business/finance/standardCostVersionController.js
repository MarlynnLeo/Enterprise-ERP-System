const db = require('../../../config/db');
const { safeParseId } = require('../../../utils/safeParseId');
const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { getCurrentUserName } = require('../../../utils/userHelper');
const CodeGeneratorService = require('../../../services/business/CodeGeneratorService');
const BusinessError = require('../../../utils/BusinessError');
const { calculateMaterialCosts } = require('../../../services/business/BomCostValuationService');

/**
 * 标准成本版本状态常量
 */
const COST_VERSION_STATUS = {
  DRAFT: 'draft',
  PENDING: 'pending',
  ACTIVE: 'active',
  ARCHIVED: 'archived',
};

function parsePositiveInteger(value, fallback, max = 1000) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function assertMaxLength(fieldName, value, maxLength) {
  if (value !== null && value !== undefined && String(value).length > maxLength) {
    throw new Error(
      `${fieldName === 'version_no' ? '版本号' : fieldName === 'version_name' ? '版本名称' : '备注'}长度不能超过${maxLength}个字符`
    );
  }
}

function isBusinessError(error) {
  return (
    BusinessError.is(error) ||
    [
      'not found',
      'status',
      'cannot',
      'only',
      'exists',
      'length cannot exceed',
      '不存在',
      '状态',
      '不能',
      '只有',
      '已存在',
      '长度不能超过',
    ].some((message) => error.message?.includes(message))
  );
}

function handleVersionError(res, error, fallback) {
  const business = isBusinessError(error);
  return ResponseHandler.error(
    res,
    business ? error.message : fallback,
    business ? BusinessError.codeOf(error, 'VALIDATION_ERROR') : 'SERVER_ERROR',
    BusinessError.statusCodeOf(error, business ? 400 : 500)
  );
}

async function attachDraftCostSummaries(versions) {
  const drafts = versions.filter((version) =>
    [COST_VERSION_STATUS.DRAFT, COST_VERSION_STATUS.PENDING].includes(version.status)
  );
  if (!drafts.length) return;
  const versionIds = drafts.map((version) => version.id);
  const [[materials], [costs]] = await Promise.all([
    db.pool.execute(
      'SELECT id, code, name, specs FROM materials WHERE status = 1 AND deleted_at IS NULL ORDER BY code, id'
    ),
    db.pool.execute(
      `SELECT sc.version_id, sc.material_id, SUM(sc.standard_price) AS standard_price,
        COUNT(sc.id) AS cost_count, MAX(sc.source_type) AS source_type
       FROM standard_costs sc JOIN materials m ON m.id = sc.material_id
       WHERE sc.version_id IN (${versionIds.map(() => '?').join(',')})
         AND m.status = 1 AND m.deleted_at IS NULL
       GROUP BY sc.version_id, sc.material_id`,
      versionIds
    ),
  ]);
  const byVersion = new Map();
  for (const cost of costs) {
    const id = Number(cost.version_id);
    if (!byVersion.has(id)) byVersion.set(id, new Map());
    byVersion.get(id).set(Number(cost.material_id), cost);
  }
  for (const version of drafts) {
    const saved = byVersion.get(Number(version.id)) || new Map();
    const missingMaterials = [];
    let pricedCount = 0;
    let missingCount = 0;
    for (const material of materials) {
      const cost = saved.get(Number(material.id));
      const price = Number(cost?.standard_price);
      if (Number(cost?.cost_count) > 0 && Number.isFinite(price) && price > 0) {
        pricedCount++;
        continue;
      }
      missingCount++;
      if (missingMaterials.length >= 100) continue;
      missingMaterials.push({
        ...material,
        reason: !cost
          ? '尚未生成标准成本'
          : cost.source_type === 'rollup'
            ? 'BOM成本不完整，请核对BOM和子件单价后重新取价'
            : '标准成本缺价或不完整，请补价后重新取价',
      });
    }
    Object.assign(version, {
      costGenerated: saved.size > 0,
      complete: materials.length > 0 && missingCount === 0,
      materialCount: materials.length,
      insertedCount: saved.size,
      pricedCount,
      missingCount,
      missingMaterials,
    });
  }
}

async function assertVersionComplete(connection, id) {
  const [rows] = await connection.execute(
    `SELECT m.id, m.code, m.name, SUM(sc.standard_price) AS standard_price, COUNT(sc.id) AS cost_count
     FROM materials m LEFT JOIN standard_costs sc ON sc.material_id = m.id AND sc.version_id = ?
     WHERE m.status = 1 AND m.deleted_at IS NULL GROUP BY m.id, m.code, m.name`,
    [id]
  );
  if (!rows.length)
    throw new BusinessError('成本版本没有有效物料或成本明细', null, 'VALIDATION_ERROR');
  const missing = rows.filter(
    (row) =>
      !Number(row.cost_count) ||
      !Number.isFinite(Number(row.standard_price)) ||
      Number(row.standard_price) <= 0
  );
  if (missing.length)
    throw new BusinessError(
      `成本版本存在缺价或不完整物料（${missing
        .slice(0, 8)
        .map((row) => row.code)
        .join('、')}），请补齐成本后重新生成并提交`,
      null,
      'INCOMPLETE_STANDARD_COST'
    );
}

const standardCostVersionController = {
  /**
   * 获取成本版本列表
   */
  getVersions: async (req, res) => {
    try {
      const { page = 1, pageSize = 20, status } = req.query;
      const pageNumber = parsePositiveInteger(page, 1);
      const pageSizeNumber = parsePositiveInteger(pageSize, 20, 100);
      const offset = (pageNumber - 1) * pageSizeNumber;

      let whereClause = '1=1';
      const params = [];
      if (status) {
        whereClause += ' AND status = ?';
        params.push(status);
      }

      const [countResult] = await db.pool.execute(
        `SELECT COUNT(*) as total FROM standard_cost_versions WHERE ${whereClause}`,
        params
      );

      const [list] = await db.pool.execute(
        `SELECT id, version_no, version_name, status, effective_date, expiry_date, remark, created_by, approved_by, approved_at, created_at, updated_at FROM standard_cost_versions
         WHERE ${whereClause}
         ORDER BY created_at DESC
         LIMIT ${pageSizeNumber} OFFSET ${offset}`,
        params
      );

      await attachDraftCostSummaries(list);

      ResponseHandler.success(res, {
        list,
        total: countResult[0].total,
        page: pageNumber,
        pageSize: pageSizeNumber,
      });
    } catch (error) {
      logger.error('获取成本版本列表失败:', error);
      ResponseHandler.error(res, '获取成本版本列表失败，请稍后重试', 'SERVER_ERROR', 500);
    }
  },

  /**
   * 新建成本版本草稿
   */
  createVersion: async (req, res) => {
    try {
      const { version_name, effective_date, expiry_date, remark } = mapKeysToSnake(req.body || {});
      let { version_no } = req.body;
      const created_by = await getCurrentUserName(req);

      if (!version_name || !effective_date) {
        return ResponseHandler.error(res, '版本名称和生效日期不能为空', 'VALIDATION_ERROR', 400);
      }

      version_no = version_no || (await CodeGeneratorService.nextCode('cost_version'));
      assertMaxLength('version_no', version_no, 50);
      assertMaxLength('version_name', version_name, 100);
      assertMaxLength('remark', remark, 255);

      const [existing] = await db.pool.execute(
        'SELECT id FROM standard_cost_versions WHERE version_no = ?',
        [version_no]
      );
      if (existing.length > 0) {
        return ResponseHandler.error(res, '版本号已存在', 'VALIDATION_ERROR', 400);
      }

      const [result] = await db.pool.execute(
        `INSERT INTO standard_cost_versions
         (version_no, version_name, status, effective_date, expiry_date, remark, created_by)
         VALUES (?, ?, 'draft', ?, ?, ?, ?)`,
        [version_no, version_name, effective_date, expiry_date || null, remark || '', created_by]
      );

      ResponseHandler.success(res, {
        id: result.insertId,
        version_no,
        message: '成本版本创建成功',
      });
    } catch (error) {
      logger.error('创建成本版本失败:', error);
      handleVersionError(res, error, '创建成本版本失败，请稍后重试');
    }
  },

  /**
   * 提交完整成本草稿进行审批
   */
  submitVersion: async (req, res) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const id = safeParseId(req.params.id, '版本ID');
      const [version] = await connection.execute(
        'SELECT status FROM standard_cost_versions WHERE id = ? FOR UPDATE',
        [id]
      );
      if (version.length === 0) {
        await connection.rollback();
        return ResponseHandler.error(res, '成本版本不存在或已被删除', 'NOT_FOUND', 404);
      }
      if (version[0].status !== COST_VERSION_STATUS.DRAFT) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '只有草稿状态的成本版本可以提交',
          'VALIDATION_ERROR',
          400
        );
      }
      await assertVersionComplete(connection, id);
      await connection.execute('UPDATE standard_cost_versions SET status = ? WHERE id = ?', [
        COST_VERSION_STATUS.PENDING,
        id,
      ]);
      await connection.commit();
      ResponseHandler.success(res, { message: '成本版本已提交审批' });
    } catch (error) {
      await connection.rollback();
      logger.error('提交成本版本审批失败:', error);
      handleVersionError(res, error, '提交成本版本审批失败，请稍后重试');
    } finally {
      connection.release();
    }
  },

  /**
   * 独立审核并启用成本版本
   */
  approveVersion: async (req, res) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const id = safeParseId(req.params.id, '版本ID');
      const approved_by = await getCurrentUserName(req);

      const [version] = await connection.execute(
        'SELECT status, effective_date, created_by FROM standard_cost_versions WHERE id = ? FOR UPDATE',
        [id]
      );
      if (version.length === 0) throw new Error('成本版本不存在或已被删除');
      if (version[0].status !== COST_VERSION_STATUS.PENDING)
        throw new Error('成本版本当前不是待审批状态');
      if (String(version[0].created_by || '') === String(approved_by || '')) {
        throw new BusinessError('标准成本版本制单人与审批人必须分离', null, 'VALIDATION_ERROR');
      }

      await assertVersionComplete(connection, id);

      // 锁定并归档当前生效版本。
      await connection.execute(
        'SELECT id FROM standard_cost_versions WHERE status = ? FOR UPDATE',
        [COST_VERSION_STATUS.ACTIVE]
      );
      await connection.execute('UPDATE standard_cost_versions SET status = ? WHERE status = ?', [
        COST_VERSION_STATUS.ARCHIVED,
        COST_VERSION_STATUS.ACTIVE,
      ]);
      await connection.execute(
        'UPDATE standard_costs SET status = ?, is_active = 0 WHERE status = ? AND version_id IS NOT NULL',
        [COST_VERSION_STATUS.ARCHIVED, COST_VERSION_STATUS.ACTIVE]
      );

      // 将当前版本设为 active
      const [approvalUpdate] = await connection.execute(
        'UPDATE standard_cost_versions SET status = ?, approved_by = ?, approved_at = NOW() WHERE id = ? AND status = ?',
        [COST_VERSION_STATUS.ACTIVE, approved_by, id, COST_VERSION_STATUS.PENDING]
      );
      if (approvalUpdate.affectedRows !== 1) {
        throw new Error('标准成本版本状态已变更，请刷新后重试');
      }

      await connection.execute(
        'UPDATE standard_costs SET status = ?, is_active = 1, effective_date = ? WHERE version_id = ?',
        [COST_VERSION_STATUS.ACTIVE, version[0].effective_date, id]
      );

      await connection.commit();
      ResponseHandler.success(res, { message: '成本版本已审批并启用' });
    } catch (error) {
      await connection.rollback();
      logger.error('审批成本版本失败:', error);
      handleVersionError(res, error, '审批成本版本失败，请稍后重试');
    } finally {
      connection.release();
    }
  },

  /**
   * 按已完成采购价和已审核BOM生成成本草稿
   */
  generateCostsFromPurchase: async (req, res) => {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();
      const id = safeParseId(req.params.id);
      const operator = await getCurrentUserName(req);

      const [version] = await connection.execute(
        'SELECT status FROM standard_cost_versions WHERE id = ? FOR UPDATE',
        [id]
      );
      if (version.length === 0) throw new Error('成本版本不存在或已被删除');
      if (version[0].status !== COST_VERSION_STATUS.DRAFT)
        throw new Error('只有草稿状态的成本版本可以生成成本明细');

      // 采购单价按实际采购数量加权；没有采购历史时使用主数据成本/价格。
      const [materials] = await connection.execute(`
        SELECT m.id, m.code, m.name, m.specs, COALESCE(
          (SELECT SUM(poi.price * poi.quantity) / NULLIF(SUM(poi.quantity), 0) FROM purchase_order_items poi
           JOIN purchase_orders po ON poi.order_id = po.id
           WHERE poi.material_id = m.id AND po.status = 'completed'
           AND po.deleted_at IS NULL AND poi.quantity > 0 AND poi.price > 0
           AND po.created_at >= DATE_SUB(NOW(), INTERVAL 3 MONTH)),
          NULLIF(m.cost_price, 0),
          NULLIF(m.price, 0),
          0
        ) as suggested_price
        FROM materials m WHERE m.status = 1 AND m.deleted_at IS NULL
      `);
      if (!materials.length)
        throw new BusinessError('没有有效物料可生成成本明细', null, 'VALIDATION_ERROR');
      const values = await calculateMaterialCosts(
        connection,
        materials.map((material) => material.id),
        { materialPrices: materials }
      );
      const missingMaterials = new Map();
      const incompleteMaterials = [];
      let hasIsFrozenColumn = true;
      try {
        const [frozenRows] = await connection.execute(
          'SELECT id FROM standard_costs WHERE version_id = ? AND COALESCE(is_frozen, 0) = 1 LIMIT 1 FOR UPDATE',
          [id]
        );
        if (Array.isArray(frozenRows) && frozenRows.length > 0) {
          throw new BusinessError('该版本包含已冻结的标准成本记录，禁止物理删除');
        }
      } catch (frozenCheckError) {
        if (
          frozenCheckError instanceof BusinessError ||
          (!String(frozenCheckError?.message || '').includes('is_frozen') &&
            frozenCheckError?.code !== 'ER_BAD_FIELD_ERROR')
        ) {
          throw frozenCheckError;
        }
        hasIsFrozenColumn = false;
      }

      if (hasIsFrozenColumn) {
        await connection.execute(
          "DELETE FROM standard_costs WHERE version_id = ? AND COALESCE(is_frozen, 0) = 0 AND COALESCE(status, 'draft') = 'draft'",
          [id]
        );
      } else {
        await connection.execute(
          "DELETE FROM standard_costs WHERE version_id = ? AND COALESCE(status, 'draft') = 'draft'",
          [id]
        );
      }
      let pricedCount = 0;
      for (const material of materials) {
        const valuation = values.get(Number(material.id));
        const complete = valuation.complete && valuation.cost > 0;
        valuation.missingMaterials.forEach((item) =>
          missingMaterials.set(`${item.id}:${item.reason}`, item)
        );
        if (!complete && !valuation.missingMaterials.length)
          missingMaterials.set(String(material.id), {
            id: material.id,
            code: material.code,
            name: material.name,
            reason: '成本不大于0',
          });
        if (!complete) {
          incompleteMaterials.push({
            id: material.id,
            code: material.code,
            name: material.name,
            specs: material.specs,
            reason:
              valuation.missingMaterials
                .slice(0, 8)
                .map((item) => `${item.code}：${item.reason}`)
                .join('；') || '成本不大于0',
          });
        }
        const finalCost = complete ? valuation.cost : 0;

        await connection.execute(
          `
          INSERT INTO standard_costs (version_id, material_id, cost_element, standard_price, effective_date, status, is_active, source_type, operator)
          VALUES (?, ?, 'material', ?, CURDATE(), 'draft', 0, ?, ?)
        `,
          [id, material.id, finalCost, valuation.sourceType || 'purchase_average', operator]
        );
        if (complete) pricedCount++;
      }

      await connection.commit();
      const complete = materials.length > 0 && missingMaterials.size === 0;
      ResponseHandler.success(res, {
        message: complete
          ? `已生成${materials.length}条标准成本明细`
          : `已保存成本草稿，${incompleteMaterials.length}项物料缺价或不完整，请补齐后重新取价`,
        complete,
        insertedCount: materials.length,
        materialCount: materials.length,
        pricedCount,
        missingCount: incompleteMaterials.length,
        incompleteMaterials: incompleteMaterials.slice(0, 100),
        missingMaterials: [...missingMaterials.values()],
      });
    } catch (error) {
      await connection.rollback();
      logger.error('生成标准成本明细失败:', error);
      handleVersionError(res, error, '生成标准成本明细失败，请稍后重试');
    } finally {
      connection.release();
    }
  },
};

module.exports = standardCostVersionController;
