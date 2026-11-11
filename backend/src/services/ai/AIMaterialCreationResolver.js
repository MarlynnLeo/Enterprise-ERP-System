const { operationError } = require('../../utils/operationIdentity');
const { validatePrefix } = require('../materialCodeService');
const { materialInput } = require('../masterDataInput');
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

async function resolveReference(args, connection, lock, context) {
  const suffix = lock ? ' FOR UPDATE' : '';
  const scope = materialCatalogueScope(context);
  const exactModels = async (specs) => {
    const [rows] = await connection.query(
      `SELECT * FROM materials WHERE specs = ? AND status = 1
       AND deleted_at IS NULL${scope.sql} ORDER BY id LIMIT 16${suffix}`,
      [specs, ...scope.params]
    );
    if (rows.length > 1) candidatesError(specs, rows);
    return rows[0] || null;
  };
  if (args.referenceMaterialKeyword) {
    const [rows] = await connection.query(
      `SELECT * FROM materials WHERE code = ? AND status = 1
       AND deleted_at IS NULL${scope.sql}${suffix}`,
      [args.referenceMaterialKeyword, ...scope.params]
    );
    const reference = rows[0] || (await exactModels(args.referenceMaterialKeyword));
    if (!reference) invalid('参考物料不存在或已停用，请提供有效参考编码或完整型号');
    return reference;
  }
  // A name supplied by the user is sufficient for an independent new archive.
  // Model-only requests first use the longest exact space-separated base.
  if (args.name && !context.requirePurchasedCreation) return null;
  const parts = args.specs.split(/\s+/);
  for (let length = parts.length - 1; length > 0; length -= 1) {
    const reference = await exactModels(parts.slice(0, length).join(' '));
    if (reference) return reference;
  }
  // Components can share a model family without having their own BOM. Do not
  // lock the catalogue scan; acquire only the unique selected reference row.
  const [rows] = await connection.query(
    `SELECT * FROM materials WHERE status = 1 AND deleted_at IS NULL${scope.sql} ORDER BY id`,
    scope.params
  );
  const sourceRows = await loadMaterialSources(
    connection,
    rows.map((row) => row.material_source_id)
  );
  const sources = new Map(sourceRows.map((row) => [Number(row.id), row]));
  const scored = rows
    .map((row) => ({
      row,
      score: scoreMaterialCreationReference(
        args.specs,
        row,
        sources.get(Number(row.material_source_id))
      ),
    }))
    .filter(({ score }) => score >= 0)
    .sort((left, right) => right.score - left.score || Number(left.row.id) - Number(right.row.id));
  if (scored.length) {
    const best = scored.filter(({ score }) => score === scored[0].score).map(({ row }) => row);
    if (best.length > 1) candidatesError(args.specs, best);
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
      scoreMaterialCreationReference(args.specs, references[0], refreshedSources[0]) < 0
    )
      invalid('参考物料已发生变化，请重新处理', 'OPERATION_TARGET_CHANGED');
    return references[0];
  }
  invalid(
    '请补充物料名称，或提供一个参考物料编码/完整型号，即可自动新增物料编码',
    'MATERIAL_NAME_REQUIRED'
  );
}

async function resolveMaterialCreation(input, connection, { lock = false, context = {} } = {}) {
  const args = { ...input };
  for (const field of ['name', 'specs', 'code', 'unitName', 'referenceMaterialKeyword']) {
    if (typeof args[field] === 'string') {
      args[field] = args[field].trim();
      if (!args[field] && field !== 'specs') delete args[field];
    }
  }
  if (typeof args.specs !== 'string') invalid('请提供完整的新规格型号');
  args.specs = args.specs.replace(/\s+/g, ' ');
  if (!args.specs) invalid('请提供完整的新规格型号');
  if (args.name?.length > 100 || args.code?.length > 50) invalid('物料名称或编码超过业务字段长度');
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
  const reference = await resolveReference(args, connection, lock, context);
  const selectedSource = await resolveMaterialSourceSelection(args, reference, connection, {
    lock,
  });
  const presentation = {};
  const materialDefinition = {};
  if (reference) {
    args.referenceMaterialKeyword = reference.code;
    args.name ||= reference.name;
    snapshot.referenceMaterial = reference;
    try {
      materialDefinition.referenceAttributes = materialInput(
        Object.fromEntries(
          REFERENCE_ATTRIBUTES.filter((field) => reference[field] !== undefined).map((field) => [
            field,
            reference[field],
          ])
        )
      );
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
    if (reference.manager_id) {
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
    : '创建物料档案';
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
      ...presentation,
    },
  };
}

module.exports = { resolveMaterialCreation };
