const { operationError } = require('../../utils/operationIdentity');
const { hasPricePermission } = require('../../utils/desensitizer');
const { validatePrefix } = require('../materialCodeService');
const { materialInput } = require('../masterDataInput');
const { normalizeMaterialType, materialTypeLabel } = require('./AIMaterialCreationPolicy');
const UserDirectorySelectionService = require('../UserDirectorySelectionService');
const {
  isPurchasedSource,
  materialCatalogueScope,
  scoreMaterialCreationReference,
  loadMaterialSources,
  resolveMaterialSourceSelection,
} = require('./AIMaterialProcurementPolicy');

const REFERENCE_ATTRIBUTES = [
  'remark',
  'category_id',
  'product_category_id',
  'unit_id',
  'material_source_id',
  'inspection_method_id',
  'supplier_id',
  'location_id',
  'production_group_id',
  'manager_id',
  'safety_stock',
  'min_stock',
  'max_stock',
  'material_type',
  'material',
  'drawing_no',
  'color_code',
  'location_detail',
  'price',
  'cost_price',
  'tax_rate',
  'location_name',
  'status',
];

function invalid(message, code = 'VALIDATION_ERROR', extra = {}) {
  const error = operationError(message, 400, code);
  error.extra = extra;
  throw error;
}

function candidatesError(keyword, rows) {
  invalid(`参考型号【${keyword}】对应多个物料，请提供唯一参考物料编码`, 'AMBIGUOUS_MATERIAL', {
    candidates: rows.map(({ id, code, name, specs }) => ({ id, code, name, specs })),
  });
}

const normalizedText = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
async function resolveMaterialManager(keyword, connection, lock) {
  if (typeof keyword !== 'string' || !keyword.trim())
    invalid('请提供负责人真实账号或姓名', 'MATERIAL_MANAGER_INVALID');
  const value = keyword.trim();
  let userId;
  try {
    userId = await UserDirectorySelectionService.resolveExplicitUserSelection(value, {
      connection,
      lock,
    });
  } catch (error) {
    if (error.code === 'USER_SELECTION_AMBIGUOUS')
      invalid(
        `负责人【${value}】对应多个启用用户，请提供准确用户账号`,
        'MATERIAL_MANAGER_AMBIGUOUS',
        {
          managerCandidates: error.extra?.userCandidates || [],
        }
      );
    if (error.code === 'USER_SELECTION_NOT_FOUND')
      invalid(
        `负责人【${value}】不存在或已停用，请提供启用用户的真实账号或姓名`,
        'MATERIAL_MANAGER_NOT_FOUND'
      );
    if (error.code === 'USER_SELECTION_INVALID')
      invalid('所选负责人用户资料无效，请维护用户档案', 'MATERIAL_MANAGER_INVALID');
    throw error;
  }
  const [rows] = await connection.query(
    `SELECT id, username, real_name, status FROM users WHERE id = ? AND status = 1${lock ? ' FOR UPDATE' : ''}`,
    [userId]
  );
  if (rows.length !== 1)
    invalid(
      `负责人【${value}】不存在或已停用，请提供启用用户的真实账号或姓名`,
      'MATERIAL_MANAGER_NOT_FOUND'
    );
  const manager = rows[0];
  if (
    !Number.isSafeInteger(Number(manager.id)) ||
    Number(manager.id) <= 0 ||
    typeof manager.username !== 'string' ||
    !manager.username.trim()
  )
    invalid('所选负责人用户资料无效，请维护用户档案', 'MATERIAL_MANAGER_INVALID');
  return manager;
}

function requestedMaterialType(args) {
  if (args.materialType === undefined || args.materialType === null || args.materialType === '')
    return null;
  const type = normalizeMaterialType(args.materialType);
  if (!type)
    invalid('物料类型无效，请选择产成品、半成品、零部件、原材料或包装物', 'MATERIAL_TYPE_INVALID');
  return type;
}

async function resolveMaterialCategory(keyword, connection, lock) {
  if (typeof keyword !== 'string' || !keyword.trim())
    invalid('请提供真实的具体物料分类编码或名称', 'MATERIAL_CATEGORY_REQUIRED');
  const text = keyword.trim();
  const suffix = lock ? ' FOR UPDATE' : '';
  const find = async (value) => {
    const [rows] = await connection.query(
      `SELECT * FROM categories WHERE status = 1 AND deleted_at IS NULL AND (code = ? OR name = ?) ORDER BY id${suffix}`,
      [value, value]
    );
    const codes = rows.filter((row) => normalizedText(row.code) === normalizedText(value));
    return codes.length ? codes : rows;
  };
  const ancestry = async (category) => {
    const path = [category];
    const visited = new Set([Number(category.id)]);
    let current = category;
    while (current.parent_id) {
      const parentId = Number(current.parent_id);
      if (!Number.isSafeInteger(parentId) || parentId <= 0 || visited.has(parentId))
        invalid('物料分类的上级关系无效或存在循环，请维护分类资料', 'MATERIAL_CATEGORY_INVALID');
      visited.add(parentId);
      const [parents] = await connection.query(
        `SELECT * FROM categories WHERE id = ? AND status = 1 AND deleted_at IS NULL${suffix}`,
        [parentId]
      );
      if (parents.length !== 1)
        invalid('所选物料分类的上级分类不存在或已停用', 'MATERIAL_CATEGORY_INVALID');
      current = parents[0];
      path.unshift(current);
    }
    return path;
  };
  let rows = await find(text);
  let segments = null;
  if (!rows.length) {
    const parts = text.split(/\s*(?:>|›|→|\/|／)\s*/).filter(Boolean);
    if (parts.length > 1) {
      segments = parts;
      rows = await find(parts[parts.length - 1]);
    }
  }
  const matches = [];
  for (const category of rows) {
    const path = await ancestry(category);
    if (segments) {
      const tail = path.slice(-segments.length);
      if (
        tail.length !== segments.length ||
        tail.some(
          (row, index) =>
            ![row.code, row.name].some(
              (value) => normalizedText(value) === normalizedText(segments[index])
            )
        )
      )
        continue;
    }
    matches.push({ category, path });
  }
  if (!matches.length)
    invalid(
      `物料分类【${text}】不存在或已停用，请提供真实分类编码或完整路径`,
      'MATERIAL_CATEGORY_NOT_FOUND'
    );
  if (matches.length > 1)
    invalid(
      `物料分类【${text}】不唯一，请提供具体分类编码或完整路径`,
      'MATERIAL_CATEGORY_AMBIGUOUS',
      {
        categoryCandidates: matches.map(({ category, path }) => ({
          code: category.code,
          name: category.name,
          path: path.map((row) => row.name).join(' / '),
        })),
      }
    );
  const selected = matches[0];
  if (Number(selected.category.level) < 2 || !selected.category.parent_id)
    invalid('请选择具体的二级或下级物料分类，不能使用顶级分类', 'MATERIAL_CATEGORY_REQUIRED');
  validatePrefix(selected.category.code);
  // Catalogue folders are also used for product families: real component,
  // semi-finished and raw-material records can live beneath a folder named
  // "成品". Only dedicated material-type metadata is a type constraint;
  // neither a display name nor a generic category `type` establishes one.
  selected.materialType =
    selected.path
      .map((row) => normalizeMaterialType(row.material_type))
      .filter(Boolean)
      .at(-1) || null;
  return selected;
}

async function resolveMaterialCreationReference(
  args,
  connection,
  { lock = false, context = {}, required = false, resolvedCategory = null } = {}
) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const scope = materialCatalogueScope(context);
  const category =
    resolvedCategory ||
    (args.categoryKeyword
      ? await resolveMaterialCategory(args.categoryKeyword, connection, lock)
      : null);
  const requestedType = requestedMaterialType(args);
  if (requestedType && category?.materialType && requestedType !== category.materialType)
    invalid(
      `所选分类【${category.category.name}】属于${materialTypeLabel(category.materialType)}，与请求的${materialTypeLabel(requestedType)}不一致`,
      'MATERIAL_CATEGORY_TYPE_MISMATCH'
    );
  const targetType = requestedType || category?.materialType;
  const compatible = (row) =>
    !targetType || normalizeMaterialType(row.material_type) === targetType;
  const exactModels = async (specs, filterType = true) => {
    const [rows] = await connection.query(
      `SELECT * FROM materials WHERE specs = ? AND status = 1
       AND deleted_at IS NULL${scope.sql} ORDER BY id${suffix}`,
      [specs, ...scope.params]
    );
    const matches = filterType ? rows.filter(compatible) : rows;
    if (matches.length > 1) candidatesError(specs, matches);
    return matches[0] || null;
  };
  const keyword = String(args.referenceMaterialKeyword ?? args.sourceProductKeyword ?? '').trim();
  if (keyword) {
    const [rows] = await connection.query(
      `SELECT * FROM materials WHERE code = ? AND status = 1
       AND deleted_at IS NULL${scope.sql}${suffix}`,
      [keyword, ...scope.params]
    );
    const reference = rows[0] || (await exactModels(keyword, false));
    if (!reference) invalid('参考物料不存在或已停用，请提供有效参考编码或完整型号');
    const effectiveType = requestedType || normalizeMaterialType(reference.material_type);
    if (category?.materialType && effectiveType && effectiveType !== category.materialType)
      invalid(
        `所选分类【${category.category.name}】明确限定为${materialTypeLabel(category.materialType)}，与${materialTypeLabel(effectiveType)}不一致`,
        'MATERIAL_CATEGORY_TYPE_MISMATCH'
      );
    if (!compatible(reference) && !category)
      invalid(
        `参考物料【${reference.code}】的类型为${materialTypeLabel(reference.material_type)}，不能直接沿用为${materialTypeLabel(targetType)}；请提供目标物料的真实具体分类编码或路径`,
        'MATERIAL_TYPE_REFERENCE_MISMATCH',
        {
          referenceMaterial: { code: reference.code, materialType: reference.material_type },
          requestedMaterialType: targetType,
        }
      );
    return reference;
  }
  const specs = String(args.specs ?? args.newSpecs ?? '')
    .trim()
    .replace(/\s+/g, ' ');
  if (!specs && !required) return null;
  const exact = specs ? await exactModels(specs) : null;
  if (exact) return exact;
  const parts = specs.split(/\s+/);
  for (let length = parts.length - 1; length > 0; length -= 1) {
    const reference = await exactModels(parts.slice(0, length).join(' '));
    if (reference) return reference;
  }
  // Components can share a model family without having their own BOM. Do not
  // lock the catalogue scan; acquire only the unique selected reference row.
  const [catalogue] = await connection.query(
    `SELECT * FROM materials WHERE status = 1 AND deleted_at IS NULL${scope.sql} ORDER BY id`,
    scope.params
  );
  const rows = catalogue.filter(compatible);
  const sourceRows = await loadMaterialSources(
    connection,
    rows.map((row) => row.material_source_id)
  );
  const sources = new Map(sourceRows.map((row) => [Number(row.id), row]));
  const scored = rows
    .map((row) => ({
      row,
      score: scoreMaterialCreationReference(
        specs,
        row,
        sources.get(Number(row.material_source_id))
      ),
    }))
    .filter(({ score }) => score >= 0)
    .sort((left, right) => right.score - left.score || Number(left.row.id) - Number(right.row.id));
  if (scored.length) {
    const best = scored.filter(({ score }) => score === scored[0].score).map(({ row }) => row);
    if (best.length > 1) candidatesError(specs, best);
    if (!lock) return best[0];
    const [references] = await connection.query(
      `SELECT * FROM materials WHERE id = ? AND status = 1 AND deleted_at IS NULL${scope.sql} FOR UPDATE`,
      [best[0].id, ...scope.params]
    );
    const refreshedSources = await loadMaterialSources(
      connection,
      references.map((row) => row.material_source_id)
    );
    if (
      !references.length ||
      !compatible(references[0]) ||
      scoreMaterialCreationReference(specs, references[0], refreshedSources[0]) < 0
    )
      invalid('参考物料已发生变化，请重新处理', 'OPERATION_TARGET_CHANGED');
    return references[0];
  }
  if (!required) return null;
  invalid(
    '请补充物料名称，或提供一个参考物料编码/完整型号，即可自动新增物料编码',
    'MATERIAL_NAME_REQUIRED'
  );
}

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

async function resolveMaterialCreation(input, connection, { lock = false, context = {} } = {}) {
  const args = { ...input };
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
  for (const field of [
    'name',
    'specs',
    'code',
    'unitName',
    'referenceMaterialKeyword',
    'materialType',
    'categoryKeyword',
    'managerKeyword',
  ]) {
    if (typeof args[field] === 'string') {
      args[field] = args[field].trim();
      if (!args[field] && field !== 'specs') delete args[field];
    }
  }
  if (typeof args.specs !== 'string') invalid('请提供完整的新规格型号');
  args.specs = args.specs.replace(/\s+/g, ' ');
  if (!args.specs) invalid('请提供完整的新规格型号');
  if (args.name?.length > 100 || args.code?.length > 50) invalid('物料名称或编码超过业务字段长度');
  const requestedType = requestedMaterialType(args);
  if (requestedType) args.materialType = requestedType;
  const snapshot = {};
  const suffix = lock ? ' FOR UPDATE' : '';
  if (lock) {
    // Clone and standalone archive creation share the namespace lock before
    // taking reference material/category locks in either operation.
    await connection.query(
      "SELECT id FROM coding_rules WHERE business_type = 'material' FOR UPDATE"
    );
  }
  if (!args.name || args.referenceMaterialKeyword) {
    const [existing] = await connection.query(
      `SELECT id, code, name, specs FROM materials WHERE specs = ?
       AND deleted_at IS NULL ORDER BY id LIMIT 16${suffix}`,
      [args.specs]
    );
    if (existing.length) {
      invalid(
        `型号【${args.specs}】已存在，对应物料编码【${existing[0].code}】，无需重复建档`,
        'MATERIAL_ALREADY_EXISTS',
        {
          candidates: existing,
        }
      );
    }
    snapshot.existingModels = existing;
  }
  const selectedCategory = args.categoryKeyword
    ? await resolveMaterialCategory(args.categoryKeyword, connection, lock)
    : null;
  const reference = await resolveMaterialCreationReference(args, connection, {
    lock,
    context,
    required: !args.name || Boolean(context.requirePurchasedCreation),
    resolvedCategory: selectedCategory,
  });
  const selectedSource = await resolveMaterialSourceSelection(args, reference, connection, {
    lock,
  });
  const selectedManager = Object.hasOwn(args, 'managerKeyword')
    ? await resolveMaterialManager(args.managerKeyword, connection, lock)
    : null;
  const presentation = {};
  const materialDefinition = {};
  if (reference) {
    args.referenceMaterialKeyword = reference.code;
    args.name ||= reference.name;
    snapshot.referenceMaterial = reference;
    const isSpecChange =
      context.materialCreationMode === 'clone' ||
      normalizedText(args.specs) !== normalizedText(reference.specs);
    const shouldStripInheritedPrices = !canUpdatePrice || isSpecChange;
    try {
      const inheritedEntries = REFERENCE_ATTRIBUTES.filter((field) => {
        if (reference[field] === undefined) return false;
        if (shouldStripInheritedPrices && (field === 'price' || field === 'cost_price')) {
          return false;
        }
        return true;
      }).map((field) => [field, reference[field]]);
      materialDefinition.referenceAttributes = materialInput(Object.fromEntries(inheritedEntries));
    } catch (error) {
      invalid(`参考物料属性无效：${error.message}`);
    }
    presentation.referenceMaterial = {
      code: reference.code,
      name: reference.name,
      specs: reference.specs || '',
      unit: '',
    };
    const dependencies = [
      ['category_id', 'categories', '物料分类', 'category', 'categoryId'],
      ['product_category_id', 'categories', '产品大类', 'productCategory', 'productCategoryId'],
      ['material_source_id', 'material_sources', '物料来源', 'materialSource', 'materialSourceId'],
      ['location_id', 'locations', '仓库', 'location', 'locationId'],
      [
        'inspection_method_id',
        'inspection_methods',
        '检验方式',
        'inspectionMethod',
        'inspectionMethodId',
      ],
      ['supplier_id', 'suppliers', '供应商', 'supplier', 'supplierId'],
      ['production_group_id', 'departments', '生产组', 'productionGroup', 'productionGroupId'],
    ];
    for (const [field, table, label, display, target] of dependencies) {
      if (!reference[field]) continue;
      if (selectedCategory && field === 'category_id') continue;
      if (
        selectedCategory &&
        field === 'product_category_id' &&
        Number(selectedCategory.category.id) !== Number(reference.category_id)
      )
        continue;
      if (field === 'material_source_id' && selectedSource) continue;
      // Existing imports still reference historical inspection methods. Their
      // undeleted identity can be inherited from this exact reference without
      // inventing a replacement inspection rule. Explicit selections retain
      // the active-record requirement, as do the other reference dictionaries.
      const inheritedInspection =
        field === 'inspection_method_id' &&
        !Object.hasOwn(args, 'inspectionMethodId') &&
        !Object.hasOwn(args, 'inspection_method_id');
      // Tables and field names are from the fixed list above, never tool input.
      const [rows] = await connection.query(
        `SELECT * FROM ${table} WHERE id = ?${inheritedInspection ? '' : ' AND status = 1'}${suffix}`,
        [reference[field]]
      );
      if (
        rows.length !== 1 ||
        rows[0].deleted_at != null ||
        (inheritedInspection && ![0, 1].includes(Number(rows[0].status)))
      )
        invalid(`参考物料的${label}不存在或已停用，请先维护基础资料`);
      snapshot[display] = rows[0];
      materialDefinition[target] = rows[0].id;
      presentation[display] = rows[0].name;
      if (inheritedInspection && Number(rows[0].status) === 0) {
        presentation.inspectionMethodWarning = `沿用参考物料【${reference.code}】的历史检验方式【${rows[0].name}】（已停用），未改变原检验规则，请核对该档案的检验设置`;
      }
      if (field === 'category_id') {
        if (Number(rows[0].level) < 2 || !rows[0].parent_id) {
          invalid('参考物料须归属具体的二级或下级分类，请先维护物料分类');
        }
        validatePrefix(rows[0].code);
        materialDefinition.codePrefix = rows[0].code;
      }
    }
    if (reference.manager_id && !selectedManager) {
      const [managers] = await connection.query(
        `SELECT id, username, real_name, status FROM users WHERE id = ? AND status = 1${suffix}`,
        [reference.manager_id]
      );
      if (managers.length !== 1) invalid('参考物料的负责人不存在或已停用，请先维护用户资料');
      snapshot.manager = managers[0];
      materialDefinition.managerId = managers[0].id;
      presentation.manager = managers[0].real_name || managers[0].username;
    }
    const [referenceUnits] = await connection.query(
      `SELECT * FROM units WHERE id = ? AND status = 1 AND deleted_at IS NULL${suffix}`,
      [reference.unit_id]
    );
    if (referenceUnits.length !== 1) invalid('参考物料的计量单位不存在或已停用，请先维护单位档案');
    snapshot.referenceUnit = referenceUnits[0];
    presentation.referenceMaterial.unit = referenceUnits[0].name;
    args.unitName ||= referenceUnits[0].name;
  }
  if (selectedManager) {
    args.managerKeyword = selectedManager.username;
    snapshot.manager = selectedManager;
    materialDefinition.managerId = selectedManager.id;
    materialDefinition.referenceAttributes = {
      ...materialDefinition.referenceAttributes,
      manager_id: selectedManager.id,
    };
    presentation.manager = selectedManager.real_name || selectedManager.username;
  }
  if (selectedCategory) {
    const { category, path } = selectedCategory;
    // Keep the validated catalogue relationship when the user selects the
    // reference's same category. For a new category use the normal material
    // form's level3/level2/current selection, not the display-tree root.
    const inheritedProductCategory =
      Number(reference?.category_id) === Number(category.id) ? snapshot.productCategory : null;
    const productCategory = inheritedProductCategory || path[2] || path[1] || category;
    snapshot.category = category;
    snapshot.categoryPath = path;
    snapshot.productCategory = productCategory;
    materialDefinition.categoryId = category.id;
    materialDefinition.productCategoryId = productCategory.id;
    materialDefinition.codePrefix = category.code;
    materialDefinition.referenceAttributes = {
      ...materialDefinition.referenceAttributes,
      category_id: category.id,
      product_category_id: productCategory.id,
    };
    presentation.category = category.name;
    presentation.productCategory = productCategory.name;
    args.categoryKeyword = category.code;
  }
  const finalType =
    requestedType ||
    normalizeMaterialType(reference?.material_type) ||
    reference?.material_type ||
    selectedCategory?.materialType;
  if (finalType) {
    // Legacy catalogue values can be preserved internally without injecting
    // an unknown value into the public tool's canonical type enumeration.
    const canonicalType = normalizeMaterialType(finalType);
    if (canonicalType) args.materialType = canonicalType;
    snapshot.materialType = finalType;
    materialDefinition.materialType = finalType;
    materialDefinition.referenceAttributes = {
      ...materialDefinition.referenceAttributes,
      material_type: finalType,
    };
    presentation.materialType = finalType;
  }
  if (selectedSource) {
    snapshot.materialSource = selectedSource;
    materialDefinition.materialSourceId = selectedSource.id;
    presentation.materialSource = selectedSource.name;
    materialDefinition.referenceAttributes = {
      ...materialDefinition.referenceAttributes,
      material_source_id: selectedSource.id,
    };
  }
  if (
    context.requirePurchasedCreation &&
    (!isPurchasedSource(snapshot.materialSource) ||
      !reference ||
      scoreMaterialCreationReference(args.specs, reference, snapshot.materialSource) < 0)
  ) {
    invalid('参考物料的采购来源已变化，请重新核对建档请求', 'OPERATION_TARGET_CHANGED');
  }
  if (!args.name || args.name.length > 100)
    invalid('请提供不超过100字的物料名称', 'MATERIAL_NAME_REQUIRED');
  args.unitName ||= '个';
  const [units] = await connection.query(
    `SELECT * FROM units WHERE name = ? AND status = 1 AND deleted_at IS NULL
     ORDER BY id${suffix}`,
    [args.unitName]
  );
  if (units.length !== 1) invalid('计量单位不存在、已停用或不唯一，请维护单位档案');
  snapshot.unit = units[0];
  materialDefinition.unitId = units[0].id;
  args.unitName = units[0].name;
  let requestedAttributes;
  try {
    requestedAttributes = materialInput({
      unit_id: units[0].id,
      ...(args.safetyStock !== undefined ? { safety_stock: args.safetyStock } : {}),
    });
    if (context.materialCreationMode === 'clone')
      materialDefinition.referenceAttributes = {
        ...materialDefinition.referenceAttributes,
        ...requestedAttributes,
      };
  } catch (error) {
    invalid(`新物料属性无效：${error.message}`);
  }
  if (args.safetyStock !== undefined) args.safetyStock = requestedAttributes.safety_stock;
  snapshot.materialAttributes = {
    unit_id: units[0].id,
    safety_stock:
      args.safetyStock !== undefined
        ? args.safetyStock
        : Object.hasOwn(materialDefinition.referenceAttributes || {}, 'safety_stock')
          ? materialDefinition.referenceAttributes.safety_stock
          : 0,
  };
  const [duplicates] = await connection.query(
    `SELECT id, code FROM materials WHERE name = ? AND COALESCE(specs, '') = ?
     AND deleted_at IS NULL ORDER BY id${suffix}`,
    [args.name, args.specs]
  );
  if (duplicates.length)
    invalid(`同名同规格物料【${duplicates[0].code}】已存在`, 'MATERIAL_ALREADY_EXISTS');
  snapshot.duplicates = duplicates;
  if (args.code) {
    const [codes] = await connection.query(`SELECT id FROM materials WHERE code = ?${suffix}`, [
      args.code,
    ]);
    if (codes.length) invalid('目标物料编码已存在');
    snapshot.codes = codes;
  }
  const codeRule = args.code
    ? '使用指定物料编码'
    : materialDefinition.codePrefix
      ? `分类前缀 ${materialDefinition.codePrefix} + 三位序号，自动分配`
      : '按系统物料编码规则自动分配';
  presentation.codeRule = codeRule;
  presentation.bomAction = isPurchasedSource(snapshot.materialSource)
    ? '创建采购物料档案，无需BOM'
    : `创建${materialTypeLabel(finalType)}档案，本次不复制BOM`;
  materialDefinition.presentation = presentation;
  return {
    args,
    snapshot,
    materialDefinition,
    data: {
      code: args.code || '自动生成',
      name: args.name,
      specs: args.specs,
      unit: units[0].name,
      safetyStock: args.safetyStock ?? materialDefinition.referenceAttributes?.safety_stock ?? 0,
      status: 1,
      bomCreated: false,
      ...presentation,
    },
  };
}

module.exports = { resolveMaterialCreation, resolveMaterialCreationReference };
