const { pool } = require('../../config/db');
const materialService = require('../materialService');
const materialCodeService = require('../materialCodeService');
const bomService = require('../bomService');
const CodeGeneratorService = require('../business/CodeGeneratorService');
const PurchaseRequisitionService = require('../business/PurchaseRequisitionService');
const { getRequestActorLabel } = require('../../utils/userUtils');
const { hasPricePermission } = require('../../utils/desensitizer');
const { operationError } = require('../../utils/operationIdentity');
const { logger } = require('../../utils/logger');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const {
  resolveCloneReference,
  deriveCloneAdjustments,
  loadCloneWireLengthContext,
  nextCloneCode,
} = require('./AIMaterialCloneResolver');
const { buildCloneSpecificationReview } = require('./aiMaterialModelFeatures');
const { normalizeMaterialType, materialTypeLabel } = require('./AIMaterialCreationPolicy');
const {
  requireMaterial,
  resolveProductWithBom,
  findBomDetailItem,
  fetchBomDetails,
  findReferenceComponent,
  withoutDetailTree,
  replaceBomDetails,
  materialView,
  lineView,
  invalid,
} = require('./AIMutationTargets');

const fetchBomDetailItems = async (bomId, connection) =>
  (await fetchBomDetails(bomId, connection)).map(lineView);

function resolveContextPermissions(context) {
  if (Array.isArray(context?.userPermissions)) return context.userPermissions;
  if (Array.isArray(context?.user?.permissions)) return context.user.permissions;
  return null;
}

function hasExplicitPriceInput(args = {}) {
  return ['price', 'costPrice', 'cost_price'].some(
    (key) => args[key] !== undefined && args[key] !== null && args[key] !== ''
  );
}

function normalizeSpecsText(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

async function mutateBom(type, args, context, change) {
  const { product, bomId } = await resolveProductWithBom(
    args.productKeyword,
    context.connection,
    true,
    args.bomId
  );
  let receipt;
  const saved = await bomService.mutateBom(
    bomId,
    getRequestActorLabel(context),
    async (details) => {
      const changed = await change(details);
      receipt = changed.receipt;
      return changed.details;
    },
    { connection: context.connection, subBomMap: context.bomReferenceMap }
  );
  context.afterCommit.push(() => bomService._asyncRecalcStandardCost(product.id));
  const items = await fetchBomDetailItems(saved.id, context.connection);
  return {
    success: true,
    type,
    executed: true,
    requiresUserAction: true,
    message: `已保存${materialTypeLabel(product.material_type)}【${product.code}】BOM草稿 ${saved.version}，请在BOM页面审核后生效`,
    data: {
      product: materialView(product),
      bomId: saved.id,
      version: saved.version,
      status: 'draft',
      approvalStatus: 'unapproved',
      draftDerived: Boolean(saved.draftDerived),
      ...receipt,
      itemsCount: items.length,
      items: items.slice(0, 40),
    },
    targetRoute: '/basedata/boms',
    targetName: 'BOM管理',
  };
}

const mutations = {
  async cloneMaterialAndBom(args, context) {
    const connection = context.connection;
    const reference =
      context.cloneReference || (await resolveCloneReference(args, context, { lock: true }));
    const source = reference.source;
    const [sources] = await connection.query(
      'SELECT * FROM materials WHERE id = ? AND status = 1 AND deleted_at IS NULL FOR SHARE',
      [source.id]
    );
    if (!sources.length) invalid('参考物料不存在或已停用');
    const sourceMaterial = sources[0];
    const [boms] = await connection.query(
      'SELECT * FROM bom_masters WHERE id = ? AND product_id = ? AND (status = 1 OR approved_by IS NOT NULL) AND deleted_at IS NULL FOR SHARE',
      [reference.bomId, source.id]
    );
    if (!boms.length) invalid('参考BOM不存在、已删除或没有可复制的有效版本');
    const [sourceDetails] = await connection.query(
      `SELECT bd.*, m.code AS material_code, m.name AS material_name, m.specs AS material_specs,
                u.name AS unit_name FROM bom_details bd
         LEFT JOIN materials m ON bd.material_id = m.id
         LEFT JOIN units u ON bd.unit_id = u.id
         WHERE bd.bom_id = ? ORDER BY bd.level, bd.id`,
      [boms[0].id]
    );
    const wireLengthContext =
      reference.wireLengthContext ||
      (await loadCloneWireLengthContext(reference, sourceDetails, args, context));
    const { details, adjustments } = deriveCloneAdjustments(sourceDetails, args, wireLengthContext);
    const specificationReview =
      reference.specificationReview ||
      buildCloneSpecificationReview(args.newSpecs, sourceMaterial.specs, details);
    const reviewRemark = specificationReview ? `；${specificationReview.message}` : '';
    const canUpdatePrice = await hasPricePermission(
      context?.user,
      'update',
      resolveContextPermissions(context)
    );
    if (hasExplicitPriceInput(args) && !canUpdatePrice) {
      throw operationError(
        '当前账号无价格维护权限，禁止设置物料单价或成本价',
        403,
        'PRICE_PERMISSION_REQUIRED'
      );
    }
    const definition = context.materialDefinition;
    const code = definition?.codePrefix
      ? args.newCode ||
        (await materialCodeService.nextCategoryCode(
          definition.categoryId,
          definition.codePrefix,
          connection
        ))
      : await nextCloneCode(sourceMaterial, connection, args.newCode);
    const isSpecChange =
      normalizeSpecsText(args.newSpecs) !== normalizeSpecsText(sourceMaterial.specs);
    const shouldResetClonedPrices = !canUpdatePrice || isSpecChange;
    const clonePayload = {
      ...sourceMaterial,
      ...(definition?.referenceAttributes || {}),
      code,
      name: args.newName || sourceMaterial.name,
      specs: args.newSpecs,
      remark: `参照物料 ${sourceMaterial.code} 创建${reviewRemark}`,
      status: 1,
    };
    if (shouldResetClonedPrices) {
      if (Object.hasOwn(sourceMaterial, 'price')) clonePayload.price = 0;
      else delete clonePayload.price;
      if (Object.hasOwn(sourceMaterial, 'cost_price')) clonePayload.cost_price = 0;
      else delete clonePayload.cost_price;
    }
    const material = await materialService.createMaterial(clonePayload, { connection });
    const [materialUnits] = await connection.query(
      'SELECT id, name FROM units WHERE id = ? AND status = 1 AND deleted_at IS NULL FOR SHARE',
      [material.unit_id]
    );
    if (materialUnits.length !== 1) invalid('新物料计量单位不存在或已停用');
    const actor = getRequestActorLabel(context);
    const savedBom = await bomService.createBom(
      {
        product_id: material.id,
        version: boms[0].version || 'V1.1',
        status: 1,
        created_by: actor,
        updated_by: actor,
        remark: `参照BOM ${boms[0].id} 创建${reviewRemark}`,
      },
      details,
      {
        connection,
        subBomMap: context.bomReferenceMap,
        allowZeroQuantity: true,
        draftInheritance: reference.draftInheritance,
      }
    );
    context.afterCommit.push(() => bomService.afterCreateBom(savedBom));
    const items = await fetchBomDetailItems(savedBom.id, connection);
    return {
      success: true,
      type: 'material_cloned',
      executed: true,
      requiresUserAction: true,
      message:
        `已参照【${sourceMaterial.code}】创建${materialTypeLabel(material.material_type)}【${material.code}】及BOM草稿，请审核后生效` +
        (reference.zeroQuantityCount
          ? `；原BOM中有 ${reference.zeroQuantityCount} 条零用量明细，已原样保留，请在业务审核时核对`
          : '') +
        reviewRemark +
        (reference.bomDependencyReview ? `；${reference.bomDependencyReview.message}` : ''),
      data: {
        newMaterial: {
          ...materialView(material),
          unit: materialUnits[0].name,
          safetyStock: material.safety_stock,
          materialType:
            normalizeMaterialType(material.material_type) || material.material_type || null,
        },
        sourceMaterial: {
          ...materialView(sourceMaterial),
          unit: source.unit_name || '',
          materialType:
            normalizeMaterialType(sourceMaterial.material_type) ||
            sourceMaterial.material_type ||
            null,
        },
        sourceBomId: boms[0].id,
        referenceMother: {
          ...materialView(sourceMaterial),
          unit: source.unit_name || '',
          autoMatched: reference.autoMatched,
        },
        bomCloned: true,
        bomCreated: true,
        bomId: savedBom.id,
        version: savedBom.version,
        status: 'draft',
        approvalStatus: 'unapproved',
        draftDerived: false,
        clonedDetailsCount: items.length,
        detailsCount: items.length,
        items: items.slice(0, 40),
        adjustments,
        adjustmentNote: wireLengthContext.reason,
        ...(specificationReview ? { specificationReview } : {}),
        ...(reference.bomDependencyReview
          ? {
              bomDependencyReview: reference.bomDependencyReview,
              warnings: [reference.bomDependencyReview.message],
            }
          : {}),
      },
      targetRoute: '/basedata/boms',
      targetName: 'BOM管理',
    };
  },

  async createMaterial(args, context) {
    const connection = context.connection;
    const canUpdatePrice = await hasPricePermission(
      context?.user,
      'update',
      resolveContextPermissions(context)
    );
    if (hasExplicitPriceInput(args) && !canUpdatePrice) {
      throw operationError(
        '当前账号无价格维护权限，禁止设置物料单价或成本价',
        403,
        'PRICE_PERMISSION_REQUIRED'
      );
    }
    const [units] = await connection.query(
      'SELECT id, name FROM units WHERE name = ? AND status = 1 AND deleted_at IS NULL',
      [args.unitName || '个']
    );
    if (units.length !== 1) invalid('计量单位不存在、已停用或不唯一，请维护单位档案');
    const [duplicates] = await connection.query(
      'SELECT code FROM materials WHERE name = ? AND specs = ? AND deleted_at IS NULL LIMIT 1',
      [args.name, args.specs]
    );
    if (duplicates.length) invalid(`同名同规格物料【${duplicates[0].code}】已存在`);
    const definition = context.materialDefinition;
    const inheritedAttributes = { ...(definition?.referenceAttributes || {}) };
    if (!canUpdatePrice) {
      delete inheritedAttributes.price;
      delete inheritedAttributes.cost_price;
    }
    const code =
      args.code ||
      (definition?.codePrefix
        ? await materialCodeService.nextCategoryCode(
            definition.categoryId,
            definition.codePrefix,
            connection
          )
        : await CodeGeneratorService.nextCode('material', connection));
    const material = await materialService.createMaterial(
      {
        ...inheritedAttributes,
        code,
        name: args.name,
        specs: args.specs,
        unit_id: units[0].id,
        safety_stock: args.safetyStock ?? definition?.referenceAttributes?.safety_stock ?? 0,
        status: 1,
        remark: 'AI助手建档',
        ...Object.fromEntries(
          Object.entries({
            material_type: definition?.materialType ?? args.materialType,
            category_id: definition?.categoryId,
            product_category_id: definition?.productCategoryId,
            material_source_id: definition?.materialSourceId,
            location_id: definition?.locationId,
          }).filter(([, value]) => value !== undefined)
        ),
      },
      { connection }
    );
    return {
      success: true,
      type: 'material_created',
      executed: true,
      requiresUserAction: false,
      message: `${materialTypeLabel(material.material_type)}【${material.code} · ${material.name}】创建成功`,
      data: {
        ...materialView(material),
        unit: units[0].name,
        safetyStock: material.safety_stock,
        status: 1,
        materialType:
          normalizeMaterialType(material.material_type) || material.material_type || null,
        bomCreated: false,
        ...(definition?.presentation
          ? {
              ...definition.presentation,
              codeRule: args.code
                ? '使用指定物料编码'
                : definition.codePrefix
                  ? `分类前缀 ${definition.codePrefix} + 三位序号`
                  : '系统物料编码规则自动分配',
            }
          : {}),
      },
      targetRoute: '/basedata/materials',
      targetName: '物料管理',
    };
  },

  async updateBomMaterialQuantity(args, context) {
    return mutateBom('bom_quantity_updated', args, context, (details) => {
      const target = findBomDetailItem(details, args.materialKeyword);
      const oldQuantity = Number(target.quantity) / Number(target.base_quantity || 1);
      const next = args.newQuantity === 0 ? withoutDetailTree(details, target) : details;
      target.quantity = args.newQuantity * Number(target.base_quantity || 1);
      return {
        details: next,
        receipt: {
          material: {
            code: target.material_code,
            name: target.material_name,
            specs: target.material_specs || '',
          },
          materialCode: target.material_code,
          materialName: target.material_name,
          oldQuantity,
          newQuantity: args.newQuantity,
          unit: target.unit_name || '',
        },
      };
    });
  },

  async deleteBomMaterial(args, context) {
    return mutateBom('bom_material_deleted', args, context, (details) => {
      const target = findBomDetailItem(details, args.materialKeyword);
      const next = withoutDetailTree(details, target);
      return {
        details: next,
        receipt: {
          removedMaterial: {
            code: target.material_code,
            name: target.material_name,
            specs: target.material_specs || '',
            quantity: Number(target.quantity),
            unit: target.unit_name || '',
          },
          remainingCount: next.length,
        },
      };
    });
  },

  async addBomMaterial(args, context) {
    const material = await requireMaterial(args.materialKeyword, context.connection, true);
    const quantity = args.quantity ?? 1;
    return mutateBom('bom_material_added', args, context, (details) => {
      const existing = details.filter((line) => Number(line.material_id) === Number(material.id));
      if (existing.length > 1)
        invalid('该子物料已在BOM多处使用，请在BOM页面指定位置后修改', 'AMBIGUOUS_BOM_MATERIAL');
      const target = existing[0];
      if (target && Number(target.unit_id) !== Number(material.unit_id))
        invalid('BOM子物料单位与主数据不一致，请先核对单位');
      if (target)
        target.quantity = Number(target.quantity) + quantity * Number(target.base_quantity || 1);
      else
        details.push({
          material_id: material.id,
          quantity,
          base_quantity: 1,
          unit_id: material.unit_id,
          parent_id: 0,
          level: 1,
        });
      const finalQuantity = target
        ? Number(target.quantity) / Number(target.base_quantity || 1)
        : quantity;
      return {
        details,
        receipt: {
          addedMaterial: {
            ...materialView(material),
            quantity: finalQuantity,
            unit: material.unit_name || '',
          },
          actionMode: target ? 'merged' : 'added',
          finalQuantity,
        },
      };
    });
  },

  async replaceBomMaterial(args, context) {
    const reference = args.referenceProductKeyword
      ? await findReferenceComponent(
          args.referenceProductKeyword,
          args.newMaterialKeyword,
          context.connection,
          true
        )
      : null;
    const material =
      reference?.material ||
      (await requireMaterial(args.newMaterialKeyword, context.connection, true));
    return mutateBom('bom_material_replaced', args, context, (details) => {
      const replacement = replaceBomDetails(details, args, material);
      return {
        details: replacement.details,
        receipt: {
          ...replacement.receipt,
          referenceProduct: reference ? materialView(reference.product) : null,
        },
      };
    });
  },

  async createPurchaseRequisition(args, context) {
    const material = await requireMaterial(args.materialKeyword, context.connection, true);
    const requisition = await PurchaseRequisitionService.create(
      {
        materials: [{ materialId: material.id, quantity: args.quantity }],
        remarks: args.remarks || 'AI助手申请采购',
      },
      context,
      { connection: context.connection }
    );
    return {
      success: true,
      type: 'purchase_requisition_created',
      executed: true,
      requiresUserAction: true,
      message: `采购申请【${requisition.requisition_number}】已创建为草稿，请核对并提交生成采购订单`,
      data: {
        requisitionId: requisition.id,
        requisitionNumber: requisition.requisition_number,
        status: requisition.status,
        requester: requisition.real_name || requisition.requester,
        remarks: requisition.remarks,
        items: requisition.materials,
      },
      targetRoute: '/purchase/requisitions',
      targetName: '采购申请',
    };
  },

  async deletePurchaseRequisition(args, context) {
    const requisition = await PurchaseRequisitionService.delete(args.requisitionNumber, context, {
      byNumber: true,
      connection: context.connection,
    });
    return {
      success: true,
      type: 'purchase_requisition_deleted',
      executed: true,
      requiresUserAction: false,
      message: `采购申请【${requisition.requisition_number}】已删除`,
      data: {
        requisitionId: requisition.id,
        requisitionNumber: requisition.requisition_number,
        status: 'deleted',
      },
      targetRoute: '/purchase/requisitions',
      targetName: '采购申请',
    };
  },
};

async function runAfterCommit(callbacks) {
  for (const callback of callbacks) {
    try {
      await callback();
    } catch (error) {
      logger.warn('AI业务已提交，后台成本更新待重试', { code: error.code || 'SIDE_EFFECT_FAILED' });
    }
  }
}

async function inTransaction(write, args, request = {}) {
  const ownConnection = !request.connection;
  let connection = request.connection;
  if (!connection) {
    try {
      connection = await pool.getConnection();
    } catch (error) {
      error.transactionCommitted = null;
      throw error;
    }
  }
  const afterCommit = request.afterCommit || [];
  let commitAttempted = false;
  let discardConnection = false;
  let result;
  try {
    if (ownConnection) await connection.beginTransaction();
    result = await write(args, { ...request, connection, afterCommit });
    if (ownConnection) {
      commitAttempted = true;
      await connection.commit();
    }
  } catch (error) {
    if (ownConnection) {
      try {
        await connection.rollback();
        error.transactionCommitted = commitAttempted ? null : false;
      } catch (rollbackError) {
        discardConnection = true;
        logger.error('AI业务事务回滚失败', { code: rollbackError.code || 'ROLLBACK_FAILED' });
        error.transactionCommitted = null;
      }
    }
    throw error;
  } finally {
    if (ownConnection) {
      await releaseTransactionConnection(connection, {
        discard: discardConnection,
        logContext: 'AI业务',
      });
    }
  }
  if (ownConnection) await runAfterCommit(afterCommit);
  return result;
}

module.exports = {
  ...Object.fromEntries(
    Object.entries(mutations).map(([name, write]) => [
      name,
      (args, context) => inTransaction(write, args, context),
    ])
  ),
  runAfterCommit,
};
