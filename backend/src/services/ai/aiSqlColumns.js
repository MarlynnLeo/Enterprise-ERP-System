const { logger } = require('../../utils/logger');

const BOM_COLUMNS =
  'id, product_id, version, status, remark, created_at, created_by, updated_at, updated_by, attachment, approved_by, approved_at, deleted_at';
const BOM_DETAIL_CORE_COLUMNS =
  'id, bom_id, material_id, quantity, base_quantity, unit_id, level, parent_id, has_sub_bom, ref_bom_id';
const BOM_DETAIL_INHERITANCE_COLUMNS =
  'id, bom_id, material_id, position, quantity, base_quantity, is_critical, unit_id, remark, level, parent_id, has_sub_bom, ref_bom_id';
const MATERIAL_BOM_SPECS_COLUMNS = 'id, code, name, specs, unit_id, status, deleted_at';
const MATERIAL_MINIMAL_COLUMNS = 'id, code, name, unit_id, status, deleted_at';
const MATERIAL_ROUTER_COLUMNS =
  'id, code, name, specs, status, deleted_at, category_id, product_category_id, unit_id, material_source_id, material_type';
const MATERIAL_REFERENCE_COLUMNS =
  'id, code, name, specs, status, remark, category_id, product_category_id, unit_id, material_source_id, inspection_method_id, supplier_id, location_id, production_group_id, manager_id, safety_stock, min_stock, max_stock, material_type, material, drawing_no, color_code, location_detail, price, cost_price, tax_rate, location_name, deleted_at';
const MATERIAL_SOURCE_COLUMNS = 'id, name, code, type, status, deleted_at';
const UNIT_COMMON_COLUMNS = 'id, name, status, deleted_at';
const UNIT_FULL_COLUMNS = 'id, name, code, status, deleted_at';
const CATEGORY_BASE_COLUMNS = 'id, parent_id, name, code, level, status, deleted_at';
const CATEGORY_WITH_TYPE_COLUMNS =
  'id, parent_id, name, code, level, status, deleted_at, material_type';
const DEPARTMENT_BASE_COLUMNS = 'id, name, status';
const DEPARTMENT_WITH_SOFT_DELETE_COLUMNS = 'id, name, status, deleted_at';
const SALES_ORDER_REFERENCE_COLUMNS = 'id, order_no, deleted_at';
const PURCHASE_REQUISITION_COLUMNS =
  'id, requisition_number, request_date, requester, contract_code, real_name, remarks, status, source_type, source_id, source_material_id, created_by, created_at, updated_at, deleted_at';
const PURCHASE_REQUISITION_ITEM_COLUMNS =
  'id, requisition_id, material_id, material_code, material_name, specification, unit, unit_id, quantity';

const DEPENDENCY_TABLE_COLUMNS = Object.freeze({
  categories: CATEGORY_BASE_COLUMNS,
  material_sources: MATERIAL_SOURCE_COLUMNS,
  locations: 'id, name, status, deleted_at',
  inspection_methods: 'id, name, status, deleted_at',
  suppliers: 'id, name, status, deleted_at',
  departments: DEPARTMENT_BASE_COLUMNS,
});

const missingColumnCache = {
  categoryMaterialType: new WeakSet(),
  departmentDeletedAt: new WeakSet(),
  materialSpecs: new WeakSet(),
  materialRemark: new WeakSet(),
  bomDetailInheritance: new WeakSet(),
  unitCode: new WeakSet(),
};

function isMissingColumnError(error, columnName) {
  if (!error) return false;
  const code = String(error.code || '');
  const message = String(error.message || '');
  const missingSignal =
    code === 'ER_BAD_FIELD_ERROR' || /Unknown column|no such column/i.test(message);
  return missingSignal && (!columnName || message.includes(columnName));
}

async function queryWithOptionalColumn(
  connection,
  cacheSet,
  primaryCols,
  fallbackCols,
  missingColumn,
  buildSql,
  params
) {
  const canCache = typeof connection === 'object' && connection !== null;
  const useFallback = canCache && cacheSet.has(connection);
  try {
    return await connection.query(buildSql(useFallback ? fallbackCols : primaryCols), params);
  } catch (error) {
    if (!useFallback && isMissingColumnError(error, missingColumn)) {
      if (typeof logger?.debug === 'function') {
        logger.debug(`Optional column ${missingColumn} unavailable; falling back to base columns`, {
          message: error.message,
        });
      }
      if (canCache) cacheSet.add(connection);
      return connection.query(buildSql(fallbackCols), params);
    }
    throw error;
  }
}

function queryCategories(connection, whereAndOrderSql, params) {
  return queryWithOptionalColumn(
    connection,
    missingColumnCache.categoryMaterialType,
    CATEGORY_WITH_TYPE_COLUMNS,
    CATEGORY_BASE_COLUMNS,
    'material_type',
    (cols) => `SELECT ${cols} FROM categories WHERE ${whereAndOrderSql}`,
    params
  );
}

function queryMaterialDependency(connection, table, id, inheritedInspection, suffix) {
  if (table === 'departments') {
    return queryWithOptionalColumn(
      connection,
      missingColumnCache.departmentDeletedAt,
      DEPARTMENT_WITH_SOFT_DELETE_COLUMNS,
      DEPARTMENT_BASE_COLUMNS,
      'deleted_at',
      (cols) =>
        `SELECT ${cols} FROM departments WHERE id = ?${inheritedInspection ? '' : ' AND status = 1'}${suffix}`,
      [id]
    );
  }
  const cols = DEPENDENCY_TABLE_COLUMNS[table];
  if (!cols) {
    throw new Error(`Unsupported dependency table: ${table}`);
  }
  return connection.query(
    `SELECT ${cols} FROM ${table} WHERE id = ?${inheritedInspection ? '' : ' AND status = 1'}${suffix}`,
    [id]
  );
}

function queryBomMaterials(connection, materialIds) {
  return queryWithOptionalColumn(
    connection,
    missingColumnCache.materialSpecs,
    MATERIAL_BOM_SPECS_COLUMNS,
    MATERIAL_MINIMAL_COLUMNS,
    'specs',
    (cols) => `SELECT ${cols} FROM materials WHERE id IN (?) ORDER BY id`,
    [materialIds]
  );
}

function queryUnits(connection, whereAndOrderSql, params) {
  return queryWithOptionalColumn(
    connection,
    missingColumnCache.unitCode,
    UNIT_FULL_COLUMNS,
    UNIT_COMMON_COLUMNS,
    'code',
    (cols) => `SELECT ${cols} FROM units WHERE ${whereAndOrderSql}`,
    params
  );
}

function queryMaterialWithUnit(connection, id, lock = false) {
  return queryWithOptionalColumn(
    connection,
    missingColumnCache.materialRemark,
    MATERIAL_REFERENCE_COLUMNS,
    MATERIAL_BOM_SPECS_COLUMNS,
    'remark',
    (cols) =>
      `SELECT ${qualifyColumns(cols, 'm')}, u.name AS unit_name FROM materials m
       LEFT JOIN units u ON m.unit_id = u.id
       WHERE m.id = ? AND m.status = 1 AND m.deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    [id]
  );
}

function queryBomDetailsWithUnits(connection, bomId, lock = false) {
  return queryWithOptionalColumn(
    connection,
    missingColumnCache.bomDetailInheritance,
    BOM_DETAIL_INHERITANCE_COLUMNS,
    BOM_DETAIL_CORE_COLUMNS,
    'position',
    (cols) =>
      `SELECT ${qualifyColumns(cols, 'bd')}, m.code AS material_code, m.name AS material_name, m.specs AS material_specs,
              m.status AS material_status, m.deleted_at AS material_deleted_at,
              u.name AS unit_name, u.status AS unit_status, u.deleted_at AS unit_deleted_at
       FROM bom_details bd LEFT JOIN materials m ON bd.material_id = m.id
       LEFT JOIN units u ON bd.unit_id = u.id
       WHERE bd.bom_id = ? ORDER BY bd.level, bd.id${lock ? ' FOR UPDATE' : ''}`,
    [bomId]
  );
}

function qualifyColumns(columns, alias, exclude = []) {
  const excluded = new Set(exclude);
  return String(columns)
    .split(',')
    .map((column) => column.trim())
    .filter((column) => column && !excluded.has(column))
    .map((column) => `${alias}.${column}`)
    .join(', ');
}

module.exports = {
  BOM_COLUMNS,
  qualifyColumns,
  BOM_DETAIL_CORE_COLUMNS,
  BOM_DETAIL_INHERITANCE_COLUMNS,
  MATERIAL_MINIMAL_COLUMNS,
  MATERIAL_ROUTER_COLUMNS,
  MATERIAL_REFERENCE_COLUMNS,
  MATERIAL_SOURCE_COLUMNS,
  UNIT_COMMON_COLUMNS,
  UNIT_FULL_COLUMNS,
  SALES_ORDER_REFERENCE_COLUMNS,
  PURCHASE_REQUISITION_COLUMNS,
  PURCHASE_REQUISITION_ITEM_COLUMNS,
  queryCategories,
  queryMaterialDependency,
  queryMaterialWithUnit,
  queryBomMaterials,
  queryBomDetailsWithUnits,
  queryUnits,
};
