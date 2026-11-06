import { getWebAiToolRoute } from '@/utils/aiAgentPresentation';

export const WORKBENCH_KINDS = Object.freeze({
  '/basedata/boms': 'bom',
  '/purchase/requisitions': 'purchase-requisition',
  '/purchase/orders': 'purchase-order',
  '/sales/orders': 'sales-order',
});

export const workbenchId = (value) => {
  if (!['number', 'string'].includes(typeof value) || !/^\d+$/.test(String(value).trim())) return 0;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
};
const text = (value) => (['string', 'number'].includes(typeof value) ? String(value).trim() : '');
const identity = (value) => text(value).normalize('NFKC').toUpperCase();
const object = (value) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
// Normalize legacy receipts at this boundary; a restrictive consensus flag
// survives conflicting aliases so an unresolved candidate never becomes editable.
const camel = (value) => Object.entries(object(value)).reduce((normalized, [key, item]) => {
  const field = key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
  if (field === 'isConsensus') normalized[field] = normalized[field] || item;
  else if (!Object.hasOwn(normalized, field) || key === field) normalized[field] = item;
  return normalized;
}, {});
const keys = (value) =>
  value.id ? `${value.kind}:${value.id}` : `${value.kind}:product:${value.productId || value.code}`;

export function workbenchTarget(value) {
  if (!value || !Object.values(WORKBENCH_KINDS).includes(value.kind)) return null;
  const target = {
    ...value,
    id: workbenchId(value.id),
    productId: workbenchId(value.productId),
    code: text(value.code),
    name: text(value.name),
    version: text(value.version),
  };
  if (!target.id && !(target.kind === 'bom' && (target.productId || target.code))) return null;
  target.key = keys(target);
  target.label = [target.code || target.name || `记录 ${target.id}`, target.version]
    .filter(Boolean)
    .join(' · ');
  return target;
}

export function getWorkbenchTargets(result, tool = '', args = {}) {
  const found = new Map();
  const add = (value) => {
    const target = workbenchTarget(value);
    if (target) {
      const previous = found.get(target.key);
      found.set(
        target.key,
        previous
          ? workbenchTarget({
              ...target,
              code: target.code || previous.code,
              name: target.name || previous.name,
              version: target.version || previous.version,
              restrictions: {
                ...previous.restrictions,
                ...target.restrictions,
                ...Object.fromEntries(
                  Object.entries(previous.restrictions || {}).filter(([, flag]) =>
                    [true, 1, '1', 'true'].includes(flag)
                  )
                ),
              },
            })
          : target
      );
    }
  };
  const inspect = (rawReceipt, name, parameters) => {
    const receipt = camel(rawReceipt);
    if (
      !receipt ||
      receipt.success !== true ||
      receipt.executed === false ||
      (receipt.operationId && receipt.executed !== true) ||
      receipt.isConsensus ||
      receipt.candidates?.length ||
      ['mutation_preview', 'operation_recovery', 'purchase_requisition_deleted'].includes(
        receipt.type
      )
    )
      return;
    const route = getWebAiToolRoute(name, parameters, receipt);
    const kind = WORKBENCH_KINDS[route];
    if (!kind) return;
    const data = camel(receipt.data);
    if (data.isConsensus || data.candidates?.length || data.status === 'deleted' || data.deletedAt)
      return;
    if (kind === 'bom') {
      const groups = Array.isArray(receipt.data) ? receipt.data : [receipt.data];
      for (const value of groups) {
        const group = camel(value);
        if (
          group.isConsensus ||
          group.candidates?.length ||
          group.hasBom === false ||
          group.bomExists === false ||
          group.bomCloned === false ||
          group.status === 'deleted'
        )
          continue;
        const product = camel(group.newMaterial || group.product);
        const directId = workbenchId(group.newBomId || group.bomId);
        if (directId || product.id || product.code || group.productId || group.productCode)
          add({
            kind,
            id: directId,
            productId: product.id || group.productId,
            code: product.code || group.productCode,
            name: product.name || group.productName,
            version: group.version,
          });
        for (const suffix of ['A', 'B']) {
          const compared = camel(group[`product${suffix}`]);
          if (compared.id || compared.code)
            add({
              kind,
              id: group[`bomId${suffix}`],
              productId: compared.id,
              code: compared.code,
              name: compared.name,
            });
        }
        for (const collection of ['products', 'parents', 'directParents']) {
          for (const row of Array.isArray(group[collection]) ? group[collection] : []) {
            const parent = camel(row);
            if (parent.isConsensus || parent.candidates?.length || parent.hasBom === false)
              continue;
            const parentProduct = camel(parent.product);
            add({
              kind,
              id: parent.bomId,
              productId:
                parent.productId || parentProduct.id || (collection === 'products' ? parent.id : 0),
              code: parent.productCode || parentProduct.code || parent.code,
              name: parent.productName || parentProduct.name || parent.name,
              version: parent.version,
            });
          }
        }
      }
      return;
    }
    const addDocument = (value) => {
      const row = camel(value);
      const numberKeys =
        kind === 'purchase-requisition'
          ? ['requisitionNumber', 'requisitionNo']
          : ['orderNo', 'orderNumber'];
      const code =
        numberKeys
          .map((key) => row[key])
          .find((value) => typeof value === 'string' && value.trim())
          ?.trim() || '';
      const explicitId = kind === 'purchase-requisition' ? row.requisitionId : row.orderId;
      const parentId = workbenchId(explicitId);
      const materialDetail = [
        'materialId',
        'materialCode',
        'materialName',
        'quantity',
        'price',
        'unitPrice',
        'itemId',
        'detailId',
      ].some((key) => Object.hasOwn(row, key));
      // A material-detail ID must never become an order/requisition ID.
      if (
        !code ||
        (explicitId != null && !parentId) ||
        (materialDetail && !parentId) ||
        row.status === 'deleted' ||
        row.deletedAt
      )
        return;
      add({
        kind,
        id: parentId || row.id,
        code,
        restrictions: Object.fromEntries(
          [
            'isLocked',
            'hasDraftOutbound',
            'hasEffectiveOutbound',
            'isFullyOrdered',
            'isPartiallyOrdered',
          ]
            .filter((key) => row[key] != null)
            .map((key) => [key, row[key]])
        ),
        name:
          kind === 'purchase-requisition'
            ? '采购申请'
            : kind === 'purchase-order'
              ? '采购订单'
              : '销售订单',
      });
    };
    addDocument(data);
    const collections = ['list', 'rows', 'orders', 'requisitions', 'data'];
    if (!data.orderNo && !data.orderNumber && !data.requisitionNumber && !data.requisitionNo)
      collections.push('items');
    for (const collection of collections) {
      for (const row of Array.isArray(data[collection]) ? data[collection] : []) addDocument(row);
    }
    if (Array.isArray(receipt.data)) for (const row of receipt.data) addDocument(row);
  };
  if (Array.isArray(result)) {
    for (const entry of result) inspect(entry?.result, entry?.tool || tool, entry?.args || args);
  } else inspect(result, tool, args);
  return [...found.values()];
}

export function findWorkbenchRouteTarget(route, targets = []) {
  const path = typeof route === 'string' ? route : route?.path;
  const kind = WORKBENCH_KINDS[path];
  if (!kind) return null;
  const query = object(route?.query);
  const id = workbenchId(
    kind === 'bom'
      ? query.bomId
      : kind === 'purchase-requisition'
        ? query.requisitionId
        : query.orderId
  );
  const code = text(query.orderNo || query.keyword);
  return (
    targets.find(
      (target) =>
        target.kind === kind &&
        (id ? target.id === id : code && identity(target.code) === identity(code))
    ) || (id ? workbenchTarget({ kind, id, code }) : null)
  );
}

export function bomIsApproved(record) {
  return (
    (record?.approvedBy ?? record?.approved_by) != null || [true, 1, '1'].includes(record?.approved)
  );
}

export function liveWorkbenchBomResult(record, target) {
  const details = Array.isArray(record?.details) ? record.details : [];
  const items = details.map((value) => {
    const row = camel(value);
    const quantity = Number(row.quantity),
      base = Number(row.baseQuantity ?? 1);
    return {
      ...row,
      materialCode: row.materialCode || row.code,
      materialName: row.materialName || row.name,
      specs: row.materialSpecs || row.specs || row.specification,
      unit: row.unitName || row.unit,
      unitQty:
        Number.isFinite(quantity) && Number.isFinite(base) && base > 0
          ? quantity / base
          : undefined,
    };
  });
  return {
    success: true,
    type: 'bom',
    data: {
      bomId: record.id,
      version: record.version,
      ...(Number(record.status) === 2 ? { bomStatus: '已归档' } : {}),
      status: bomIsApproved(record) ? 'approved' : 'draft',
      approvalStatus: bomIsApproved(record) ? 'approved' : 'unapproved',
      product: {
        id: record.productId || target.productId,
        code: record.productCode || target.code,
        name: record.productName || target.name,
        specs: record.productSpecs || record.specs || record.specification,
      },
      totalItems: details.length,
      items,
    },
  };
}
