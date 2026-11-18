const { normalizeTaxRate, toNumber } = require('../../utils/money');
const SupplierMetalRangePriceService = require('./SupplierMetalRangePriceService');

function toPositiveNumber(value) {
  const number = toNumber(value, 0);
  return number > 0 ? number : 0;
}

function optionalInt(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function optionalString(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

async function runQuery(connection, sql, params = []) {
  const runner =
    typeof connection.execute === 'function'
      ? connection.execute.bind(connection)
      : connection.query.bind(connection);
  return runner(sql, params);
}

function makeEmptyResult(request = {}) {
  // 入参契约：HTTP/调用方只认 camel
  return {
    material_id: request.materialId ?? null,
    material_code: request.materialCode ?? null,
    supplier_id: request.supplierId ?? null,
    price: 0,
    unit_price: 0,
    tax_rate: 0,
    source: 'none',
    source_label: 'no_purchase_price',
    auto_fill: false,
  };
}

function makeResult(row, source) {
  const price = toPositiveNumber(row.price);
  return {
    material_id: row.material_id || null,
    material_code: row.material_code || null,
    supplier_id: row.supplier_id || null,
    price,
    unit_price: price,
    tax_rate: normalizeTaxRate(row.tax_rate, 0),
    source,
    source_label: source,
    auto_fill: price > 0,
    last_date: row.order_date || row.receipt_date || null,
    supplier_code: row.supplier_code || null,
    last_supplier: row.supplier_name || null,
    source_order_no: row.order_no || null,
    source_receipt_no: row.receipt_no || null,
  };
}

function buildWhereForMaterials(materialIds, materialCodes, alias) {
  const parts = [];
  const params = [];

  if (materialIds.length > 0) {
    parts.push(`${alias}.material_id IN (${materialIds.map(() => '?').join(',')})`);
    params.push(...materialIds);
  }

  if (materialCodes.length > 0) {
    parts.push(`${alias}.material_code IN (${materialCodes.map(() => '?').join(',')})`);
    params.push(...materialCodes);
  }

  return {
    clause: parts.length > 0 ? `(${parts.join(' OR ')})` : '1=0',
    params,
  };
}

function buildMaterialMasterWhere(materialIds, materialCodes) {
  const parts = [];
  const params = [];

  if (materialIds.length > 0) {
    parts.push(`id IN (${materialIds.map(() => '?').join(',')})`);
    params.push(...materialIds);
  }

  if (materialCodes.length > 0) {
    parts.push(`code IN (${materialCodes.map(() => '?').join(',')})`);
    params.push(...materialCodes);
  }

  return {
    clause: parts.length > 0 ? `(${parts.join(' OR ')})` : '1=0',
    params,
  };
}

class PurchasePriceService {
  static normalizeRequests(requests = []) {
    return requests
      .map((request, index) => ({
        index,
        key: `req:${index}`,
        materialId: optionalInt(request.materialId ?? request.material_id),
        materialCode: optionalString(request.materialCode ?? request.material_code),
        supplierId: optionalInt(request.supplierId ?? request.supplier_id),
        raw: request,
      }))
      .filter((request) => request.materialId || request.materialCode);
  }

  static indexRequests(requests) {
    const bySupplierMaterial = new Map();
    const byMaterial = new Map();

    for (const request of requests) {
      const materialKeys = [];
      if (request.materialId) materialKeys.push(`id:${request.materialId}`);
      if (request.materialCode) materialKeys.push(`code:${request.materialCode}`);

      for (const materialKey of materialKeys) {
        if (!byMaterial.has(materialKey)) byMaterial.set(materialKey, []);
        byMaterial.get(materialKey).push(request.key);

        if (request.supplierId) {
          const supplierKey = `${materialKey}:supplier:${request.supplierId}`;
          if (!bySupplierMaterial.has(supplierKey)) bySupplierMaterial.set(supplierKey, []);
          bySupplierMaterial.get(supplierKey).push(request.key);
        }
      }
    }

    return { bySupplierMaterial, byMaterial };
  }

  static applySupplierRow(row, source, state) {
    const materialKeys = [];
    if (row.material_id) materialKeys.push(`id:${row.material_id}`);
    if (row.material_code) materialKeys.push(`code:${row.material_code}`);

    for (const materialKey of materialKeys) {
      const keys = state.bySupplierMaterial.get(`${materialKey}:supplier:${row.supplier_id}`) || [];
      for (const key of keys) {
        if (state.unresolved.has(key)) {
          state.results.set(key, makeResult(row, source));
          state.unresolved.delete(key);
        }
      }
    }
  }

  static applyMaterialRow(row, source, state) {
    const materialKeys = [];
    if (row.material_id) materialKeys.push(`id:${row.material_id}`);
    if (row.material_code) materialKeys.push(`code:${row.material_code}`);

    for (const materialKey of materialKeys) {
      const keys = state.byMaterial.get(materialKey) || [];
      for (const key of keys) {
        if (state.unresolved.has(key)) {
          state.results.set(key, makeResult(row, source));
          state.unresolved.delete(key);
        }
      }
    }
  }

  static async resolvePurchasePrice(connection, request) {
    const prices = await this.resolvePurchasePrices(connection, [request]);
    return prices[0] || makeEmptyResult(request);
  }

  static async resolvePurchasePrices(connection, requests = []) {
    const normalized = this.normalizeRequests(requests);
    const defaults = requests.map((request) => makeEmptyResult(request));
    if (normalized.length === 0) return defaults;

    const results = new Map();
    const unresolved = new Set(normalized.map((request) => request.key));
    const { bySupplierMaterial, byMaterial } = this.indexRequests(normalized);
    const state = { results, unresolved, bySupplierMaterial, byMaterial };

    const materialIds = [
      ...new Set(normalized.map((request) => request.materialId).filter(Boolean)),
    ];
    const materialCodes = [
      ...new Set(normalized.map((request) => request.materialCode).filter(Boolean)),
    ];
    const supplierIds = [
      ...new Set(normalized.map((request) => request.supplierId).filter(Boolean)),
    ];

    if (supplierIds.length > 0) {
      await this.resolveMetalRangePrices(connection, normalized, state);
    }

    if (supplierIds.length > 0) {
      await this.resolveSupplierOrderHistory(
        connection,
        materialIds,
        materialCodes,
        supplierIds,
        state
      );
    }

    if (unresolved.size > 0 && supplierIds.length > 0) {
      await this.resolveSupplierReceiptHistory(
        connection,
        materialIds,
        materialCodes,
        supplierIds,
        state
      );
    }

    if (unresolved.size > 0) {
      await this.resolveGlobalOrderHistory(connection, materialIds, materialCodes, state);
    }

    if (unresolved.size > 0) {
      await this.resolveGlobalReceiptHistory(connection, materialIds, materialCodes, state);
    }

    if (unresolved.size > 0) {
      await this.resolveMaterialCost(connection, materialIds, materialCodes, state);
    }

    return requests.map((request, index) => {
      const normalizedRequest = normalized.find((item) => item.index === index);
      if (!normalizedRequest) return defaults[index];
      return results.get(normalizedRequest.key) || makeEmptyResult(request);
    });
  }

  static async resolveMetalRangePrices(connection, normalized, state) {
    const pending = normalized.filter(
      (request) => state.unresolved.has(request.key) && request.supplierId
    );
    if (pending.length === 0) return;

    const rangeResults = await SupplierMetalRangePriceService.resolveRangePrices(
      connection,
      pending.map((request) => ({
        ...(request.raw || {}),
        materialId: request.materialId,
        materialCode: request.materialCode,
        supplierId: request.supplierId,
      }))
    );

    pending.forEach((request, index) => {
      const result = rangeResults[index];
      if (result && result.auto_fill && Number(result.price) > 0) {
        state.results.set(request.key, result);
        state.unresolved.delete(request.key);
      }
    });
  }

  static async resolveSupplierOrderHistory(
    connection,
    materialIds,
    materialCodes,
    supplierIds,
    state
  ) {
    const materialWhere = buildWhereForMaterials(materialIds, materialCodes, 'poi');
    const supplierWhere = supplierIds.map(() => '?').join(',');
    const [rows] = await runQuery(
      connection,
      `
      SELECT
        ranked.material_id,
        ranked.material_code,
        ranked.supplier_id,
        ranked.price,
        ranked.tax_rate,
        ranked.order_no,
        ranked.order_date,
        ranked.supplier_code,
        ranked.supplier_name
      FROM (
        SELECT
          poi.id AS item_id,
          po.id AS order_id,
          poi.material_id,
          poi.material_code,
          po.supplier_id,
          poi.price,
          poi.tax_rate,
          po.order_no,
          po.order_date,
          s.code AS supplier_code,
          s.name AS supplier_name,
          ROW_NUMBER() OVER (
            PARTITION BY
              po.supplier_id,
              COALESCE(CAST(poi.material_id AS CHAR), ''),
              COALESCE(poi.material_code, '')
            ORDER BY po.order_date DESC, po.id DESC, poi.id DESC
          ) AS rn
        FROM purchase_order_items poi
        JOIN purchase_orders po ON poi.order_id = po.id
        LEFT JOIN suppliers s ON po.supplier_id = s.id
        WHERE ${materialWhere.clause}
          AND po.supplier_id IN (${supplierWhere})
          AND po.deleted_at IS NULL
          AND po.status NOT IN ('cancelled')
          AND poi.price > 0
      ) ranked
      WHERE ranked.rn = 1
      ORDER BY ranked.order_date DESC, ranked.order_id DESC, ranked.item_id DESC
      `,
      [...materialWhere.params, ...supplierIds]
    );

    for (const row of rows) {
      this.applySupplierRow(row, 'supplier_history', state);
    }
  }

  static async resolveSupplierReceiptHistory(
    connection,
    materialIds,
    materialCodes,
    supplierIds,
    state
  ) {
    const materialWhere = buildWhereForMaterials(materialIds, materialCodes, 'pri');
    const supplierWhere = supplierIds.map(() => '?').join(',');
    const [rows] = await runQuery(
      connection,
      `
      SELECT
        ranked.material_id,
        ranked.material_code,
        ranked.supplier_id,
        ranked.price,
        ranked.tax_rate,
        ranked.receipt_no,
        ranked.receipt_date,
        ranked.supplier_code,
        ranked.supplier_name
      FROM (
        SELECT
          pri.id AS item_id,
          pr.id AS receipt_id,
          pri.material_id,
          pri.material_code,
          pr.supplier_id,
          pri.price,
          COALESCE(
            poi_exact.tax_rate,
            (
              SELECT MAX(poi_fallback.tax_rate)
              FROM purchase_order_items poi_fallback
              WHERE poi_fallback.order_id = pr.order_id
                AND poi_fallback.material_id = pri.material_id
            )
          ) AS tax_rate,
          pr.receipt_no,
          pr.receipt_date,
          s.code AS supplier_code,
          pr.supplier_name,
          ROW_NUMBER() OVER (
            PARTITION BY
              pr.supplier_id,
              COALESCE(CAST(pri.material_id AS CHAR), ''),
              COALESCE(pri.material_code, '')
            ORDER BY pr.receipt_date DESC, pr.id DESC, pri.id DESC
          ) AS rn
        FROM purchase_receipt_items pri
        JOIN purchase_receipts pr ON pri.receipt_id = pr.id
        LEFT JOIN purchase_order_items poi_exact ON poi_exact.id = pri.order_item_id
        LEFT JOIN suppliers s ON pr.supplier_id = s.id
        WHERE ${materialWhere.clause}
          AND pr.supplier_id IN (${supplierWhere})
          AND pr.deleted_at IS NULL
          AND pr.status NOT IN ('cancelled')
          AND pri.price > 0
      ) ranked
      WHERE ranked.rn = 1
      ORDER BY ranked.receipt_date DESC, ranked.receipt_id DESC, ranked.item_id DESC
      `,
      [...materialWhere.params, ...supplierIds]
    );

    for (const row of rows) {
      this.applySupplierRow(row, 'supplier_receipt_history', state);
    }
  }

  static async resolveGlobalOrderHistory(connection, materialIds, materialCodes, state) {
    const materialWhere = buildWhereForMaterials(materialIds, materialCodes, 'poi');
    const [rows] = await runQuery(
      connection,
      `
      SELECT
        ranked.material_id,
        ranked.material_code,
        ranked.supplier_id,
        ranked.price,
        ranked.tax_rate,
        ranked.order_no,
        ranked.order_date,
        ranked.supplier_code,
        ranked.supplier_name
      FROM (
        SELECT
          poi.id AS item_id,
          po.id AS order_id,
          poi.material_id,
          poi.material_code,
          po.supplier_id,
          poi.price,
          poi.tax_rate,
          po.order_no,
          po.order_date,
          s.code AS supplier_code,
          s.name AS supplier_name,
          ROW_NUMBER() OVER (
            PARTITION BY
              COALESCE(CAST(poi.material_id AS CHAR), ''),
              COALESCE(poi.material_code, '')
            ORDER BY po.order_date DESC, po.id DESC, poi.id DESC
          ) AS rn
        FROM purchase_order_items poi
        JOIN purchase_orders po ON poi.order_id = po.id
        LEFT JOIN suppliers s ON po.supplier_id = s.id
        WHERE ${materialWhere.clause}
          AND po.supplier_id IS NOT NULL
          AND po.deleted_at IS NULL
          AND po.status NOT IN ('cancelled')
          AND poi.price > 0
      ) ranked
      WHERE ranked.rn = 1
      ORDER BY ranked.order_date DESC, ranked.order_id DESC, ranked.item_id DESC
      `,
      materialWhere.params
    );

    for (const row of rows) {
      this.applyMaterialRow(row, 'other_supplier_history', state);
    }
  }

  static async resolveGlobalReceiptHistory(connection, materialIds, materialCodes, state) {
    const materialWhere = buildWhereForMaterials(materialIds, materialCodes, 'pri');
    const [rows] = await runQuery(
      connection,
      `
      SELECT
        ranked.material_id,
        ranked.material_code,
        ranked.supplier_id,
        ranked.price,
        ranked.tax_rate,
        ranked.receipt_no,
        ranked.receipt_date,
        ranked.supplier_code,
        ranked.supplier_name
      FROM (
        SELECT
          pri.id AS item_id,
          pr.id AS receipt_id,
          pri.material_id,
          pri.material_code,
          pr.supplier_id,
          pri.price,
          COALESCE(
            poi_exact.tax_rate,
            (
              SELECT MAX(poi_fallback.tax_rate)
              FROM purchase_order_items poi_fallback
              WHERE poi_fallback.order_id = pr.order_id
                AND poi_fallback.material_id = pri.material_id
            )
          ) AS tax_rate,
          pr.receipt_no,
          pr.receipt_date,
          s.code AS supplier_code,
          pr.supplier_name,
          ROW_NUMBER() OVER (
            PARTITION BY
              COALESCE(CAST(pri.material_id AS CHAR), ''),
              COALESCE(pri.material_code, '')
            ORDER BY pr.receipt_date DESC, pr.id DESC, pri.id DESC
          ) AS rn
        FROM purchase_receipt_items pri
        JOIN purchase_receipts pr ON pri.receipt_id = pr.id
        LEFT JOIN purchase_order_items poi_exact ON poi_exact.id = pri.order_item_id
        LEFT JOIN suppliers s ON pr.supplier_id = s.id
        WHERE ${materialWhere.clause}
          AND pr.supplier_id IS NOT NULL
          AND pr.deleted_at IS NULL
          AND pr.status NOT IN ('cancelled')
          AND pri.price > 0
      ) ranked
      WHERE ranked.rn = 1
      ORDER BY ranked.receipt_date DESC, ranked.receipt_id DESC, ranked.item_id DESC
      `,
      materialWhere.params
    );

    for (const row of rows) {
      this.applyMaterialRow(row, 'other_supplier_receipt_history', state);
    }
  }

  static async resolveMaterialCost(connection, materialIds, materialCodes, state) {
    const materialWhere = buildMaterialMasterWhere(materialIds, materialCodes);
    const [rows] = await runQuery(
      connection,
      `
      SELECT
        id AS material_id,
        code AS material_code,
        NULL AS supplier_id,
        cost_price AS price,
        tax_rate
      FROM materials
      WHERE ${materialWhere.clause}
        AND deleted_at IS NULL
      `,
      materialWhere.params
    );

    for (const row of rows) {
      if (toPositiveNumber(row.price) > 0) {
        this.applyMaterialRow(row, 'material_cost', state);
      }
    }
  }
}

module.exports = PurchasePriceService;
