/**
 * bomController.js - BOM管理
 * 从 baseDataController.js 拆分
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { getCurrentUserName } = require('../../../utils/userHelper');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const { safeParseId } = require('../../../utils/safeParseId');
const { assertWorkbenchRevision } = require('../../../utils/workbenchRevision');
const DLQService = require('../../../services/business/DLQService');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const FileAccessService = require('../../../services/FileAccessService');
const { pool } = require('../../../config/db');

const bomService = require('../../../services/bomService');
const BomApprovalService = require('../../../services/BomApprovalService');

async function prepareBomAttachment(req, attachment, allowedBomId = null) {
  if (!attachment) return { normalized: null, needsClaim: false };
  const normalized = FileAccessService.normalizeUploadUrl(attachment);
  if (!normalized) {
    const error = new Error('BOM 附件必须是受控上传文件');
    error.code = 'INVALID_FILE_REFERENCE';
    throw error;
  }

  const record = await FileAccessService.findAccessRecord(normalized);
  if (!record) {
    const error = new Error('BOM 附件缺少访问元数据，请重新上传');
    error.code = 'FILE_ACCESS_RECORD_NOT_FOUND';
    throw error;
  }
  const binding = FileAccessService.validateBusinessBinding(
    record.business_type,
    record.business_id
  );
  if (!binding.valid) {
    const error = new Error('BOM 附件授权元数据无效，请重新上传');
    error.code = binding.reason;
    throw error;
  }
  if (binding.bound) {
    if (binding.businessType !== 'bom' || Number(binding.businessId) !== Number(allowedBomId)) {
      const error = new Error('该附件已绑定到其他业务对象，禁止复用');
      error.code = 'FILE_ACCESS_BINDING_CONFLICT';
      throw error;
    }
    return { normalized, needsClaim: false };
  }

  const mutation = await FileAccessService.authorizeMutation({
    userId: req.user?.id,
    fileUrl: normalized,
    req,
    userPermissions: req.userPermissions,
  });
  if (!mutation.allowed) {
    const error = new Error('无权使用其他用户上传的附件');
    error.code = 'FILE_ACCESS_OWNER_MISMATCH';
    throw error;
  }
  return { normalized, needsClaim: true };
}

async function cleanupUnusedBomAttachment(fileUrl) {
  const normalized = FileAccessService.normalizeUploadUrl(fileUrl);
  if (!normalized) return;
  const [[usage]] = await pool.execute(
    `SELECT COUNT(*) AS count
       FROM bom_masters
      WHERE attachment = ? AND deleted_at IS NULL`,
    [normalized]
  );
  if (Number(usage?.count || 0) === 0) {
    await FileAccessService.safeMarkDeleted(normalized);
    FileAccessService.removeLocalFile(normalized);
  }
}

const bomController = {
  async getBomOptions(req, res) {
    try {
      const pageSize = Math.min(
        Math.max(parseInt(req.query.limit || req.query.pageSize, 10) || 50, 1),
        100
      );
      const options = await bomService.getBomOptions({
        keyword: req.query.keyword || req.query.search || '',
        includeHistory: req.query.includeHistory === 'true' || req.query.includeHistory === true,
        pageSize,
      });

      ResponseHandler.success(res, options, '获取BOM选项成功');
    } catch (error) {
      logger.error('获取BOM选项失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getAllBoms(req, res) {
    try {
      const { page = 1, pageSize = 10, ...filters } = req.query;
      // HTTP camel → service snake
      const serviceFilters = mapKeysToSnake(filters);

      const result = await bomService.getAllBoms(
        parseInt(page) || 1,
        parseInt(pageSize) || 10,
        serviceFilters
      );
      ResponseHandler.paginated(
        res,
        result.data,
        result.pagination.total,
        result.pagination.page,
        result.pagination.pageSize,
        '获取BOM列表成功'
      );
    } catch (error) {
      logger.error('获取BOM列表失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getBomById(req, res) {
    try {
      const bom = await bomService.getBomById(req.params.id, { includeWorkbenchRevision: true });
      if (bom) {
        ResponseHandler.success(res, bom, '获取BOM详情成功');
      } else {
        ResponseHandler.error(res, 'BOM不存在', 'NOT_FOUND', 404);
      }
    } catch (error) {
      logger.error('获取BOM详情失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async createBom(req, res) {
    let createdBomId = null;
    try {
      // 兼容两种数据格式；HTTP camel → snake
      let bomData, details;
      if (req.body.bomData && req.body.details) {
        bomData = mapKeysToSnake(req.body.bomData);
        details = Array.isArray(req.body.details)
          ? req.body.details.map((d) => mapKeysToSnake(d))
          : req.body.details;
      } else {
        const { details: detailsArray, ...restData } = req.body;
        bomData = mapKeysToSnake(restData);
        details = Array.isArray(detailsArray)
          ? detailsArray.map((d) => mapKeysToSnake(d))
          : detailsArray;
      }

      // 控制器级输入校验（只认 snake 内部）
      if (!bomData || !bomData.product_id) {
        return ResponseHandler.error(res, '请选择产品', 'VALIDATION_ERROR', 400);
      }
      if (!bomData.version || !String(bomData.version).trim()) {
        return ResponseHandler.error(res, '版本号为必填项', 'VALIDATION_ERROR', 400);
      }
      if (!details || !Array.isArray(details) || details.length === 0) {
        return ResponseHandler.error(res, 'BOM明细不能为空', 'VALIDATION_ERROR', 400);
      }

      // 注入当前操作人真实姓名
      const currentUser = await getCurrentUserName(req);
      bomData.created_by = currentUser;
      bomData.updated_by = currentUser;

      const preparedAttachment = await prepareBomAttachment(req, bomData.attachment);
      bomData.attachment = preparedAttachment.normalized;

      const newBom = await bomService.createBom(bomData, details);
      createdBomId = newBom.id;
      if (preparedAttachment.needsClaim) {
        await FileAccessService.claimExistingUpload({
          req,
          userPermissions: req.userPermissions,
          fileUrl: preparedAttachment.normalized,
          businessType: 'bom',
          businessId: newBom.id,
          source: 'bom_attachment',
          uploadedBy: req.user?.id,
          isPublic: 0,
          metadata: { bomId: newBom.id },
        });
      }
      ResponseHandler.success(res, newBom, '创建BOM成功', 201);
    } catch (error) {
      if (createdBomId) {
        try {
          await bomService.deleteBom(createdBomId);
        } catch (cleanupError) {
          logger.error('BOM附件绑定失败后的BOM补偿删除失败:', cleanupError);
        }
      }
      logger.error('创建BOM失败:', error);
      // 参数/业务校验类错误返回 400，避免前端只看到笼统 500
      // createBom 会包装为「创建BOM失败: xxx」，以及 MySQL 唯一键冲突
      const raw = error.cause?.message || error.message || '创建BOM失败';
      const msg = String(raw).replace(/^创建BOM失败:\s*/, '');
      const isDup =
        error.code === 'ER_DUP_ENTRY' || /Duplicate entry|已存在版本|不能重复/.test(msg);
      const hasServerStatus =
        Number.isInteger(error.statusCode) && error.statusCode >= 500 && error.statusCode <= 599;
      const isValidation =
        !hasServerStatus &&
        (error.code === 'VALIDATION_ERROR' ||
          error.statusCode === 400 ||
          error.cause?.code === 'VALIDATION_ERROR' ||
          error.cause?.statusCode === 400 ||
          isDup ||
          /不能为空|必填|无效|未维护|循环|不存在|已删除/.test(msg));
      ResponseHandler.error(
        res,
        isDup && !/已存在版本/.test(msg) ? '该产品下版本号已存在，请更换版本号后重试' : msg,
        isValidation ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
        isValidation ? 400 : 500,
        error
      );
    }
  },

  async updateBom(req, res) {
    let updatedBomId = null;
    try {
      // 兼容两种数据格式；HTTP camel → snake
      let bomData, details;
      if (req.body.bomData && req.body.details) {
        bomData = mapKeysToSnake(req.body.bomData);
        details = Array.isArray(req.body.details)
          ? req.body.details.map((d) => mapKeysToSnake(d))
          : req.body.details;
      } else {
        const { details: detailsArray, ...restData } = req.body;
        bomData = mapKeysToSnake(restData);
        details = Array.isArray(detailsArray)
          ? detailsArray.map((d) => mapKeysToSnake(d))
          : detailsArray;
      }

      // Accept the revision beside a nested bomData envelope as well as in
      // bomData. Property presence preserves explicit null/empty values.
      const revisionSources =
        req.body.bomData && req.body.details ? [req.body.bomData, req.body] : [req.body];
      for (const source of revisionSources) {
        const revisionKey = Object.hasOwn(source, 'workbenchRevision')
          ? 'workbenchRevision'
          : Object.hasOwn(source, 'workbench_revision')
            ? 'workbench_revision'
            : null;
        if (revisionKey) {
          bomData.workbench_revision = source[revisionKey];
          break;
        }
      }

      // 控制器级输入校验
      if (!details || !Array.isArray(details) || details.length === 0) {
        return ResponseHandler.error(res, 'BOM明细不能为空', 'VALIDATION_ERROR', 400);
      }

      // 注入当前操作人真实姓名
      const currentUser = await getCurrentUserName(req);
      bomData.updated_by = currentUser;

      const bomId = Number(req.params.id);
      if (!Number.isInteger(bomId) || bomId <= 0) {
        return ResponseHandler.error(res, 'BOM参数无效', 'VALIDATION_ERROR', 400);
      }
      const [[existingBom]] = await pool.execute(
        'SELECT attachment FROM bom_masters WHERE id = ? AND deleted_at IS NULL',
        [bomId]
      );
      if (!existingBom) {
        assertWorkbenchRevision('bom', bomData.workbench_revision, null, []);
        return ResponseHandler.notFound(res, 'BOM不存在');
      }
      const preparedAttachment = await prepareBomAttachment(req, bomData.attachment, bomId);
      bomData.attachment = preparedAttachment.normalized;

      const updatedBom = await bomService.updateBom(req.params.id, bomData, details, {
        includeWorkbenchRevision: true,
      });
      updatedBomId = updatedBom.id;
      if (preparedAttachment.needsClaim) {
        try {
          await FileAccessService.claimExistingUpload({
            req,
            userPermissions: req.userPermissions,
            fileUrl: preparedAttachment.normalized,
            businessType: 'bom',
            businessId: updatedBom.id,
            source: 'bom_attachment',
            uploadedBy: req.user?.id,
            isPublic: 0,
            metadata: { bomId: updatedBom.id },
          });
        } catch (claimError) {
          const { pool } = require('../../../config/db');
          await pool.execute(
            'UPDATE bom_masters SET attachment = NULL, updated_at = NOW() WHERE id = ?',
            [updatedBom.id]
          );
          throw claimError;
        }
      }
      if (
        existingBom.attachment &&
        FileAccessService.normalizeUploadUrl(existingBom.attachment) !==
          preparedAttachment.normalized
      ) {
        await cleanupUnusedBomAttachment(existingBom.attachment);
      }
      ResponseHandler.success(res, updatedBom, '更新BOM成功');
    } catch (error) {
      logger.error('更新BOM失败:', { bomId: updatedBomId || req.params.id, error: error.message });
      const hasServerStatus =
        Number.isInteger(error.statusCode) && error.statusCode >= 500 && error.statusCode <= 599;
      const isWorkbenchConflict = !hasServerStatus && error.code === 'WORKBENCH_EDIT_CONFLICT';
      const isValidation =
        !hasServerStatus &&
        !isWorkbenchConflict &&
        (error.code === 'VALIDATION_ERROR' ||
          error.statusCode === 400 ||
          /附件|无权|无效|不存在|绑定/.test(error.message || ''));
      ResponseHandler.error(
        res,
        error.message,
        isWorkbenchConflict
          ? 'WORKBENCH_EDIT_CONFLICT'
          : isValidation
            ? 'VALIDATION_ERROR'
            : 'SERVER_ERROR',
        isWorkbenchConflict ? 409 : isValidation ? 400 : 500,
        error
      );
    }
  },

  async deleteBom(req, res) {
    try {
      const bomId = Number(req.params.id);
      if (!Number.isInteger(bomId) || bomId <= 0) {
        return ResponseHandler.error(res, 'BOM参数无效', 'VALIDATION_ERROR', 400);
      }
      const [[existingBom]] = await pool.execute(
        'SELECT attachment FROM bom_masters WHERE id = ? AND deleted_at IS NULL',
        [bomId]
      );
      if (!existingBom) return ResponseHandler.notFound(res, 'BOM不存在');
      await bomService.deleteBom(bomId);
      if (existingBom.attachment) await cleanupUnusedBomAttachment(existingBom.attachment);
      ResponseHandler.success(res, null, '删除BOM成功', 204);
    } catch (error) {
      logger.error('删除BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getBomStats(req, res) {
    try {
      const { pool: dbPool } = require('../../../config/db');

      // 统计：「已审核」基于 approved_by 字段（非 status），与前端 UI 对齐
      const [bomResult] = await dbPool.query(`
        SELECT
          COUNT(*) as total,
          SUM(CASE WHEN approved_by IS NOT NULL THEN 1 ELSE 0 END) as active,
          SUM(CASE WHEN approved_by IS NULL THEN 1 ELSE 0 END) as inactive,
          (SELECT COUNT(*) FROM bom_details) as detailsCount,
          (SELECT COALESCE(SUM(sc.standard_price), 0) FROM standard_costs sc
           JOIN bom_masters bm ON sc.product_id = bm.product_id WHERE bm.status != 2) as totalCost
        FROM bom_masters
        WHERE status != 2 AND deleted_at IS NULL
      `);

      ResponseHandler.success(res, bomResult[0], '获取BOM统计成功');
    } catch (error) {
      logger.error('获取BOM统计失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async replaceBom(req, res) {
    try {
      const { oldMaterialCode, newMaterialCode } = req.body;
      if (!oldMaterialCode || !newMaterialCode) {
        return ResponseHandler.error(
          res,
          '必须提供被替换和用于替换的物料编码',
          'VALIDATION_ERROR',
          400
        );
      }

      const bomService = require('../../../services/bomService');
      const result = await bomService.replaceBom(oldMaterialCode, newMaterialCode);

      ResponseHandler.success(
        res,
        result,
        result.message || `成功在 ${result.bomsCount} 个BOM中替换了 ${result.affectedRows} 条明细`
      );
    } catch (error) {
      logger.error('替换BOM物料失败:', error);
      ResponseHandler.error(
        res,
        error.message,
        error.code || 'SERVER_ERROR',
        error.statusCode || 500,
        error
      );
    }
  },

  async exportBoms(req, res) {
    try {
      const ImportExportService = require('../../../services/importExportService');
      const workbook = await ImportExportService.exportBoms(req.query);

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename=boms_${Date.now()}.xlsx`);

      await workbook.xlsx.write(res);
      res.end();
    } catch (error) {
      logger.error('导出BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async importBoms(req, res) {
    try {
      if (!req.file) {
        return ResponseHandler.error(res, '请上传Excel文件', 'VALIDATION_ERROR', 400);
      }

      const ImportExportService = require('../../../services/importExportService');
      const result = await ImportExportService.importBoms(req.file.buffer);

      ResponseHandler.success(
        res,
        result,
        `导入完成，成功${result.success}条，失败${result.failed}条`
      );
    } catch (error) {
      logger.error('导入BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async downloadBomTemplate(req, res) {
    try {
      const ImportExportService = require('../../../services/importExportService');
      const workbook = await ImportExportService.downloadBomTemplate();

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', 'attachment; filename=bom_import_template.xlsx');

      await workbook.xlsx.write(res);
      res.end();
    } catch (error) {
      logger.error('下载BOM模板失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async approveBom(req, res) {
    try {
      const { pool } = require('../../../config/db');
      const bomId = safeParseId(req.params.id);
      if (!Number.isInteger(bomId) || bomId <= 0) {
        return ResponseHandler.error(res, 'BOM参数无效', 'VALIDATION_ERROR', 400);
      }

      // Only a complete, valid current dependency graph may become approved.
      await BomApprovalService.approveBom(bomId, getAuthenticatedUserId(req));

      // 审核后触发关键后处理（与 createBom/deleteBom 保持一致）
      try {
        const BomExplosionService = require('../../../services/BomExplosionService');
        const [bomInfo] = await pool.query(
          'SELECT product_id FROM bom_masters WHERE id = ? AND deleted_at IS NULL',
          [bomId]
        );
        if (bomInfo.length > 0) {
          // 更新该产品在其他BOM中的 has_sub_bom 标记
          await BomExplosionService.updateHasSubBomFlag(bomInfo[0].product_id);
          // 级联失效自身及所有祖先BOM的缓存
          await BomExplosionService.invalidateCache(bomId);
        }
      } catch (e) {
        try {
          await DLQService.recordSideEffectFailure('BOM:approvePostProcess', { bomId }, e);
        } catch (recordError) {
          logger.error('BOM已审核，但后处理补偿记录失败', {
            bomId,
            cause: e.message,
            error: recordError.message,
          });
        }
      }

      ResponseHandler.success(res, null, 'BOM审核成功');
    } catch (error) {
      logger.error('BOM审核失败:', error);
      ResponseHandler.error(
        res,
        error.message,
        error.code || 'SERVER_ERROR',
        error.statusCode || 500,
        error
      );
    }
  },

  async getLatestBomByProductId(req, res) {
    try {
      const { productId } = req.params;
      const { status } = req.query;
      const result = await bomService.getLatestBomByProductId(productId, status);
      ResponseHandler.success(res, result, '获取产品BOM成功');
    } catch (error) {
      logger.error('获取产品BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getBomDetails(req, res) {
    try {
      const details = await bomService.getBomDetails(req.params.id);
      ResponseHandler.success(res, details, '获取BOM明细成功');
    } catch (error) {
      logger.error('获取BOM明细失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getMultiLevelBomDetails(req, res) {
    try {
      const tree = await bomService.getMultiLevelBomDetails(req.params.id);
      ResponseHandler.success(res, tree, '获取多级BOM结构成功');
    } catch (error) {
      logger.error('获取多级BOM结构失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async explodeBom(req, res) {
    try {
      const { id } = req.params;
      const { quantity = 1, useCache = true } = req.query;

      const BomExplosionService = require('../../../services/BomExplosionService');

      // 获取BOM信息
      const bom = await bomService.getBomById(id);
      if (!bom) {
        return ResponseHandler.error(res, 'BOM不存在', 'NOT_FOUND', 404);
      }

      const result = await BomExplosionService.explodeBom(
        bom.product_id,
        parseInt(id),
        parseFloat(quantity),
        useCache !== 'false'
      );

      ResponseHandler.success(
        res,
        {
          bom_id: parseInt(id),
          product_id: bom.product_id,
          product_name: bom.product_name,
          version: bom.version,
          quantity: parseFloat(quantity),
          explosion: result,
          total_materials: result.length,
          max_level: result.length > 0 ? Math.max(...result.map((r) => r.level)) : 0,
        },
        '展开BOM成功'
      );
    } catch (error) {
      logger.error('展开BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async detectCircularReference(req, res) {
    try {
      const { productId, materialId } = req.query;

      if (!productId || !materialId) {
        return ResponseHandler.error(res, '缺少必要参数', 'VALIDATION_ERROR', 400);
      }

      const BomExplosionService = require('../../../services/BomExplosionService');
      const result = await BomExplosionService.detectCircularReference(
        parseInt(productId),
        parseInt(materialId)
      );

      ResponseHandler.success(res, result, '检测完成');
    } catch (error) {
      logger.error('检测循环引用失败', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getMaterialSubBom(req, res) {
    try {
      const { materialId } = req.params;

      const BomExplosionService = require('../../../services/BomExplosionService');
      const result = await BomExplosionService.getMaterialSubBom(parseInt(materialId));

      if (!result) {
        return ResponseHandler.success(res, null, '该物料没有子BOM');
      }

      ResponseHandler.success(res, result, '获取子BOM成功');
    } catch (error) {
      logger.error('获取物料子BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async refreshBomCache(req, res) {
    try {
      const { id } = req.params;

      const BomExplosionService = require('../../../services/BomExplosionService');

      // 先使缓存失效
      await BomExplosionService.invalidateCache(parseInt(id));

      const bom = await bomService.getBomById(id);
      if (!bom) {
        return ResponseHandler.error(res, 'BOM不存在', 'NOT_FOUND', 404);
      }

      const result = await BomExplosionService.explodeBom(
        bom.product_id,
        parseInt(id),
        1,
        false // 不使用缓存，强制重新展开
      );

      ResponseHandler.success(
        res,
        {
          bom_id: parseInt(id),
          total_materials: result.length,
          max_level: result.length > 0 ? Math.max(...result.map((r) => r.level)) : 0,
        },
        'BOM缓存已刷新'
      );
    } catch (error) {
      logger.error('刷新BOM缓存失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async unapproveBom(req, res) {
    let connection;
    let transactionStarted = false;
    try {
      const { pool } = require('../../../config/db');
      const bomId = safeParseId(req.params.id);
      if (!Number.isInteger(bomId) || bomId <= 0) {
        return ResponseHandler.error(res, 'BOM参数无效', 'VALIDATION_ERROR', 400);
      }

      connection = await pool.getConnection();
      await connection.beginTransaction();
      transactionStarted = true;

      const [bomInfo] = await connection.query(
        'SELECT id, product_id, version, status, approved_by FROM bom_masters WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [bomId]
      );
      if (!bomInfo || bomInfo.length === 0) {
        await connection.rollback();
        transactionStarted = false;
        return ResponseHandler.error(res, 'BOM不存在或已删除', 'NOT_FOUND', 404);
      }

      const bom = bomInfo[0];
      if (Number(bom.status) === 2) {
        await connection.rollback();
        transactionStarted = false;
        return ResponseHandler.error(
          res,
          '历史归档版本BOM不能反审核，请操作当前版本',
          'VALIDATION_ERROR',
          400
        );
      }
      if (bom.approved_by === null || bom.approved_by === undefined) {
        await connection.rollback();
        transactionStarted = false;
        return ResponseHandler.error(res, '该BOM尚未审核，无需反审核', 'VALIDATION_ERROR', 400);
      }

      const productId = Number(bom.product_id);

      // 校验未被其他已审核父级BOM引用
      const [parentRefs] = await connection.query(
        `SELECT bm.id, bm.version, p.code AS product_code
         FROM bom_details bd
         INNER JOIN bom_masters bm ON bm.id = bd.bom_id
         LEFT JOIN materials p ON p.id = bm.product_id
         WHERE bm.deleted_at IS NULL
           AND bm.status != 2
           AND bm.approved_by IS NOT NULL
           AND bm.id != ?
           AND (
             bd.ref_bom_id = ?
             OR (
               bd.ref_bom_id IS NULL
               AND bd.has_sub_bom = 1
               AND bd.material_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM bom_masters other
                 WHERE other.product_id = ?
                   AND other.id != ?
                   AND other.status = 1
                   AND other.approved_by IS NOT NULL
                   AND other.deleted_at IS NULL
               )
             )
           )
         LIMIT 1
         FOR SHARE`,
        [bomId, bomId, productId, productId, bomId]
      );
      if (parentRefs.length > 0) {
        await connection.rollback();
        transactionStarted = false;
        const parentLabel = `${parentRefs[0].product_code || parentRefs[0].id}(${parentRefs[0].version})`;
        return ResponseHandler.error(
          res,
          `该BOM已被已审核父级BOM「${parentLabel}」引用，不能反审核`,
          'VALIDATION_ERROR',
          400
        );
      }

      // 校验未被未完结的生产计划引用
      const [activePlans] = await connection.query(
        `SELECT id, code FROM production_plans
         WHERE bom_id = ?
           AND deleted_at IS NULL
           AND status NOT IN ('completed', 'cancelled')
         LIMIT 1
         FOR SHARE`,
        [bomId]
      );
      if (activePlans.length > 0) {
        await connection.rollback();
        transactionStarted = false;
        return ResponseHandler.error(
          res,
          `该BOM已被未完结的生产计划「${activePlans[0].code || activePlans[0].id}」引用，不能反审核`,
          'VALIDATION_ERROR',
          400
        );
      }

      // 校验未被未完结的生产任务引用
      const [activeTasks] = await connection.query(
        `SELECT pt.id, pt.code
         FROM production_tasks pt
         LEFT JOIN production_plans pp ON pp.id = pt.plan_id
         WHERE pt.deleted_at IS NULL
           AND pt.status NOT IN ('completed', 'cancelled')
           AND (
             pp.bom_id = ?
             OR (
               pt.plan_id IS NULL
               AND pt.product_id = ?
               AND NOT EXISTS (
                 SELECT 1 FROM bom_masters other
                 WHERE other.product_id = ?
                   AND other.id != ?
                   AND other.status = 1
                   AND other.approved_by IS NOT NULL
                   AND other.deleted_at IS NULL
               )
             )
           )
         LIMIT 1
         FOR SHARE`,
        [bomId, productId, productId, bomId]
      );
      if (activeTasks.length > 0) {
        await connection.rollback();
        transactionStarted = false;
        return ResponseHandler.error(
          res,
          `该BOM已被未完结的生产任务「${activeTasks[0].code || activeTasks[0].id}」引用，不能反审核`,
          'VALIDATION_ERROR',
          400
        );
      }

      await connection.query(
        'UPDATE bom_masters SET status = 0, approved_at = NULL, approved_by = NULL WHERE id = ? AND deleted_at IS NULL',
        [bomId]
      );

      await connection.commit();
      transactionStarted = false;

      // 反审后触发关键后处理
      try {
        const BomExplosionService = require('../../../services/BomExplosionService');
        if (productId) {
          // 反审后该产品可能不再有已审核BOM，更新 has_sub_bom 标记
          await BomExplosionService.updateHasSubBomFlag(productId);
          // 级联失效自身及所有祖先BOM的缓存
          await BomExplosionService.invalidateCache(bomId);
        }
      } catch (e) {
        await DLQService.recordSideEffectFailure('BOM:unapprovePostProcess', { bomId }, e);
      }

      ResponseHandler.success(res, null, 'BOM反审核成功');
    } catch (error) {
      if (connection && transactionStarted) {
        try {
          await connection.rollback();
        } catch {
          // ignore rollback error
        }
      }
      logger.error('BOM反审核失败', error);
      ResponseHandler.error(
        res,
        error.message,
        error.code || 'SERVER_ERROR',
        error.statusCode || 500,
        error
      );
    } finally {
      if (connection) connection.release();
    }
  },

  async getMaterialBom(req, res) {
    try {
      const materialId = safeParseId(req.params.materialId || req.params.id, 'materialId');

      // 查询该物料作为产品的BOM
      const { pool } = require('../../../config/db');
      const [results] = await pool.query(
        `
        SELECT
          b.id,
          b.version,
          CASE WHEN b.approved_by IS NOT NULL THEN 1 ELSE 0 END as is_approved,
          b.approved_by,
          b.approved_at,
          m.code as product_code,
          m.name as product_name
        FROM bom_masters b
        INNER JOIN materials m ON b.product_id = m.id
        WHERE b.product_id = ? AND b.deleted_at IS NULL
        ORDER BY b.version DESC
      `,
        [materialId]
      );

      ResponseHandler.success(res, results, '获取物料BOM成功');
    } catch (error) {
      if (error.statusCode === 400) {
        return ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
      }
      logger.error('获取物料BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },

  async getBomByProductId(req, res) {
    try {
      const { productId } = req.params;

      // 查询该产品的最新BOM
      const { pool } = require('../../../config/db');
      const [results] = await pool.query(
        `
        SELECT
          b.id,
          b.version,
          CASE WHEN b.approved_by IS NOT NULL THEN 1 ELSE 0 END as is_approved,
          b.approved_by,
          b.approved_at,
          m.code as product_code,
          m.name as product_name
        FROM bom_masters b
        INNER JOIN materials m ON b.product_id = m.id
        WHERE b.product_id = ? AND b.deleted_at IS NULL
        ORDER BY b.version DESC
        LIMIT 1
      `,
        [productId]
      );

      if (results.length === 0) {
        return ResponseHandler.error(res, '未找到该产品的BOM', 'NOT_FOUND', 404);
      }

      // 获取BOM详情
      const bom = await bomService.getBomById(results[0].id, { includeWorkbenchRevision: true });

      ResponseHandler.success(res, bom, '获取产品BOM成功');
    } catch (error) {
      logger.error('根据产品ID获取BOM失败:', error);
      ResponseHandler.error(res, error.message, 'SERVER_ERROR', 500, error);
    }
  },
};

module.exports = bomController;
