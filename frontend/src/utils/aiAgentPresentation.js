/**
 * AI 展示字典、业务导航和操作回执。
 * HTTP 响应由 API 边界统一转换为 camelCase；展示层只使用该契约。
 */
import { isAiOperationNotExecuted } from './aiOperationProtocol';
export const AI_TOOL_LABELS = Object.freeze({
  prepare_material_creation: '物料需求与参考核对',
  compare_product_boms: 'BOM用量对比',
  check_bom_stock_feasibility: '库存齐套估算',
  query_product_bom_details: 'BOM原始明细查询',
  query_product_bom_material: 'BOM累计用量查询',
  query_material_where_used: 'BOM父件反查',
  query_materials: '物料档案查询',
  clone_material_and_bom: '克隆物料与BOM草稿',
  update_bom_material_quantity: '修改BOM子件用量',
  replace_bom_material: '替换BOM零部件',
  add_bom_material: '新增BOM零部件',
  delete_bom_material: '移除BOM零部件',
  create_purchase_requisition: '创建采购申请草稿',
  create_material: '创建物料档案',
  query_finance_overview: '应收应付查询',
  query_product_cost_analysis: 'BOM物料成本查询',
  query_purchase_requisitions: '采购申请查询',
  delete_purchase_requisition: '删除采购申请',
  query_purchase_orders: '采购订单查询',
  query_purchase_receipts: '采购收料查询',
  query_quality_records: '来料检验查询',
  query_quality_inspections: '质量检验查询',
  query_nonconforming_actions: '不合格品处置查询',
  query_production_tasks: '生产任务查询',
  query_production_plans: '生产计划查询',
  query_production_reporting: '生产报工查询',
  query_equipment: '设备台账查询',
  query_inventory_stock: '库存查询',
  query_sales_orders: '销售订单查询',
  system_navigation: '业务页面导航',
});

export const MUTATION_TOOLS = Object.freeze([
  'update_bom_material_quantity',
  'delete_purchase_requisition',
  'clone_material_and_bom',
  'create_material',
  'replace_bom_material',
  'delete_bom_material',
  'add_bom_material',
  'create_purchase_requisition',
]);

const toolNames = (value) =>
  Array.isArray(value)
    ? value
    : String(value || '')
        .split(',')
        .map((tool) => tool.trim())
        .filter(Boolean);
export const isMutationTool = (value) =>
  toolNames(value).some((tool) => MUTATION_TOOLS.includes(tool));
export const formatToolDisplayName = (value) =>
  [...new Set(toolNames(value).map((tool) => AI_TOOL_LABELS[tool] || tool))].join(' · ') ||
  '业务查询结果';

// Only identical material reads share a card; differing filters, results and failures remain separate.
export function coalesceMaterialQueryResults(results) {
  const cards = [];
  const seen = new Map();
  for (const item of results) {
    const key = item?.tool === 'query_materials' ? JSON.stringify(item) : null;
    if (key !== null && seen.has(key)) cards[seen.get(key)].count++;
    else {
      if (key !== null) seen.set(key, cards.length);
      cards.push({ item, count: 1 });
    }
  }
  return cards;
}

export function formatAiRecordFields(value, { fieldLabel = key => key,
  cellValue = item => item === null || item === undefined || item === '' ? '—' : String(item),
  omittedField = () => false } = {}) {
  const fields = [];
  const add = (labels, item, key) => fields.push({ label: labels.join(' · '), value: cellValue(item, key) });
  const visit = (item, labels) => {
    if (Array.isArray(item)) {
      if (!item.length) fields.push({ label: labels.join(' · '), value: '无' });
      item.forEach((record, index) => visit(record, [...labels, `第 ${index + 1} 项`]));
    } else if (item && typeof item === 'object') {
      for (const [key, record] of Object.entries(item)) {
        if (omittedField(key)) continue;
        if (record !== null && typeof record === 'object') visit(record, [...labels, fieldLabel(key)]);
        else if (record !== undefined) add([...labels, fieldLabel(key)], record, key);
      }
    } else add(labels, item);
  };
  visit(value, []);
  return fields;
}

export function formatAiRecordDetails(value, { title = '', ...options } = {}) {
  const lines = formatAiRecordFields(value, options).map(field => `${field.label}：${field.value.replace(/\n/g, '\n  ')}`);
  return [...(title ? [title] : []), ...lines].join('\n');
}

// 保留已存在的跨端页面别名；禁止把远程或协议相对 URL 交给路由器。
export const AI_WEB_ROUTE_ALIASES = Object.freeze({
  '/quality/nonconformance': '/quality/nonconforming',
  '/equipment/repair': '/equipment/maintenance',
});
export function resolveWebAiRoute(rawRoute) {
  if (typeof rawRoute !== 'string') return '';
  const route = rawRoute.trim();
  if (!/^\/(?!\/)/.test(route) || /[\\\\\u0000-\u001f]/.test(route)) return '';
  const boundary = route.search(/[?#]/);
  const path = boundary < 0 ? route : route.slice(0, boundary);
  return (AI_WEB_ROUTE_ALIASES[path] || path) + (boundary < 0 ? '' : route.slice(boundary));
}

export const AI_TOOL_ROUTES = Object.freeze({
  compare_product_boms: '/basedata/boms',
  check_bom_stock_feasibility: '/basedata/boms',
  query_product_bom_details: '/basedata/boms',
  query_product_bom_material: '/basedata/boms',
  query_material_where_used: '/basedata/boms',
  query_materials: '/basedata/materials',
  clone_material_and_bom: '/basedata/boms',
  update_bom_material_quantity: '/basedata/boms',
  replace_bom_material: '/basedata/boms',
  add_bom_material: '/basedata/boms',
  delete_bom_material: '/basedata/boms',
  create_material: '/basedata/materials',
  create_purchase_requisition: '/purchase/requisitions',
  query_purchase_requisitions: '/purchase/requisitions',
  delete_purchase_requisition: '/purchase/requisitions',
  query_purchase_orders: '/purchase/orders',
  query_purchase_receipts: '/purchase/receipts',
  query_quality_records: '/quality/incoming',
  query_quality_inspections: '/quality/incoming',
  query_nonconforming_actions: '/quality/nonconforming',
  query_production_tasks: '/production/task',
  query_production_plans: '/production/plan',
  query_production_reporting: '/production/report',
  query_equipment: '/equipment/list',
  query_inventory_stock: '/inventory/stock',
  query_sales_orders: '/sales/orders',
});

export function getWebAiToolRoute(tool, args = {}, result = {}) {
  if (result.targetRoute !== undefined) return resolveWebAiRoute(result.targetRoute);
  const name = toolNames(tool)[0];
  if (name === 'query_quality_inspections') {
    const input = Array.isArray(args) ? args[0] : args;
    const type = result.inspectionType || input?.type || 'incoming';
    return (
      { incoming: '/quality/incoming', process: '/quality/process', final: '/quality/final' }[
        type
      ] || '/quality/incoming'
    );
  }
  return AI_TOOL_ROUTES[name] || '';
}

export const AI_QUICK_PROMPTS = Object.freeze([
  {
    category: 'BOM对比',
    color: 'purple',
    title: '对比产品物料用量',
    prompt: '对比一下 105205043 和 105205049 这两款脚踏开关的BOM有什么区别',
  },
  {
    category: '齐套估算',
    color: 'emerald',
    title: '检查库存与缺料',
    prompt: '如果我要生产 100 台 105205043 脚踏开关，当前库存够不够？缺哪些物料？',
  },
  {
    category: '应收应付',
    color: 'blue',
    title: '查询应收应付账款',
    prompt: '查询当前应收应付账款，注明筛选条件和结果范围',
  },
  {
    category: '物料成本',
    color: 'amber',
    title: '核算已维护物料成本',
    prompt: '查询产品 105205043 的BOM物料成本，标明未维护价格的物料',
  },
  {
    category: '采购收料',
    color: 'emerald',
    title: '查询采购到货收料',
    prompt: '查询最近的采购到货收料单',
  },
  {
    category: '质量处置',
    color: 'purple',
    title: '查看不合格品处置',
    prompt: '查询最近的不合格品处置记录',
  },
  {
    category: '生产计划',
    color: 'blue',
    title: '查看生产计划进度',
    prompt: '查询当前进行中的生产计划及进度',
  },
  {
    category: '生产报工',
    color: 'amber',
    title: '查看车间报工记录',
    prompt: '查询车间最新的生产报工记录',
  },
]);

export function extractBusinessEntities(toolArgs) {
  const items = Array.isArray(toolArgs) ? toolArgs : toolArgs ? [toolArgs] : [];
  const materials = new Set();
  const products = new Set();
  const requisitions = new Set();
  const numbers = [];
  const otherKeywords = new Set();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    for (const key of ['materialKeyword', 'targetMaterialKeyword', 'customMaterialKeyword']) {
      if (item[key]) materials.add(String(item[key]).trim());
    }
    for (const [key, prefix] of [
      ['oldMaterialKeyword', '原物料'],
      ['newMaterialKeyword', '新物料'],
    ]) {
      if (item[key]) materials.add(`${prefix}: ${String(item[key]).trim()}`);
    }
    for (const keyword of Array.isArray(item.oldMaterialKeywords) ? item.oldMaterialKeywords : []) {
      if (typeof keyword === 'string' && keyword.trim()) materials.add(`原物料: ${keyword.trim()}`);
    }
    for (const key of [
      'productKeyword',
      'sourceProductKeyword',
      'referenceProductKeyword',
      'productKeywordA',
      'productKeywordB',
    ]) {
      if (item[key]) products.add(String(item[key]).trim());
    }
    if (item.newSpecs) products.add(`新规格: ${item.newSpecs}`);
    if (item.specs && item.name) materials.add(`${item.name} (${item.specs})`);
    if (item.newCode) materials.add(`新编码: ${item.newCode}`);
    if (item.requisitionNumber) requisitions.add(String(item.requisitionNumber).trim());
    if (item.planQuantity !== undefined) numbers.push(`计划数量: ${item.planQuantity}`);
    if (item.newQuantity !== undefined) numbers.push(`单台用量: ${item.newQuantity}`);
    if (item.quantity !== undefined && item.newQuantity === undefined)
      numbers.push(`数量/用量: ${item.quantity}`);
    if (item.materialId) materials.add(String(item.materialId));
    if (item.keyword) otherKeywords.add(String(item.keyword).trim());
  }
  return {
    materials: [...materials],
    products: [...products],
    requisitions: [...requisitions],
    numbers,
    otherKeywords: [...otherKeywords],
  };
}

export function formatArgsToBusinessTags(toolArgs) {
  const entities = extractBusinessEntities(toolArgs);
  return [
    ...entities.materials.map((value) => (value.includes(':') ? value : `物料: ${value}`)),
    ...entities.products.map((value) => (value.includes(':') ? value : `产品: ${value}`)),
    ...entities.requisitions.map((value) => `单据: ${value}`),
    ...entities.numbers,
    ...entities.otherKeywords.map((value) => `检索词: ${value}`),
  ];
}

export function getToolExecutionState(result, operationStates = {}) {
  if (Array.isArray(result)) {
    const states = result.map((item) => getToolExecutionState(item?.result, operationStates));
    if (states.some((state) => state.code === 'processing'))
      return { code: 'processing', label: '处理中', tone: 'info' };
    const failed = states.filter((state) => state.code === 'failed').length;
    if (failed)
      return {
        code: 'failed',
        label: failed === states.length ? '未完成' : '部分未完成',
        tone: 'danger',
      };
    if (states.some((state) => state.code === 'confirmation'))
      return { code: 'confirmation', label: '含待确认操作，尚未执行', tone: 'warning' };
    if (states.some((state) => state.code === 'pending'))
      return { code: 'pending', label: '待业务操作', tone: 'warning' };
    if (states.some((state) => state.code === 'draft'))
      return { code: 'draft', label: '含待处理草稿', tone: 'warning' };
    if (!states.length || states.some((state) => state.code === 'returned')) {
      return { code: 'returned', label: '已返回', tone: 'info' };
    }
    return {
      code: 'completed',
      label: result.some((item) => item?.result?.executed === true) ? '已完成' : '查询完成',
      tone: 'success',
    };
  }
  if (result?.type === 'operation_pending')
    return { code: 'processing', label: '处理中', tone: 'info' };
  if (isAiOperationNotExecuted(result)) return { code: 'failed', label: '未执行', tone: 'danger' };
  if (
    result?.operationId &&
    result.success === false &&
    result.transactionCommitted === null &&
    !['unavailable', 'rejected'].includes(operationStates[result.operationId]?.outcome)
  ) {
    return { code: 'returned', label: '执行结果待核实', tone: 'info' };
  }
  if (result?.success === false) return { code: 'failed', label: '未完成', tone: 'danger' };
  if (result?.operationId && result.executed !== true) {
    const operation = operationStates[result.operationId];
    if (operation?.busy) {
      return {
        code: 'returned',
        label: operation.action === 'confirming' ? '正在确认提交' : '正在核对结果',
        tone: 'info',
      };
    }
    if (operation?.outcome === 'unavailable')
      return { code: 'failed', label: '操作记录不可用', tone: 'danger' };
    if (operation?.outcome === 'rejected')
      return {
        code: 'failed',
        label:
          operation.errorCode === 'OPERATION_EXPIRED' ? '未执行，预览已过期' : '未执行，预览已失效',
        tone: 'danger',
      };
    if (operation?.outcome === 'unknown')
      return { code: 'returned', label: '执行结果待核实', tone: 'info' };
  }
  if (result?.type === 'operation_recovery') {
    return { code: 'returned', label: '结果待核实', tone: 'info' };
  }
  if (result?.type === 'mutation_preview' && result?.executed === false) {
    return { code: 'confirmation', label: '待确认，尚未执行', tone: 'warning' };
  }
  if (result?.success === true && result.type === 'bom_details') {
    const data = result.data || {};
    if (data.bomStatus === 'draft' || data.approvalStatus === 'unapproved' || data.isDraft === true)
      return { code: 'draft', label: '查询完成 · 草稿未审核', tone: 'warning' };
    return {
      code: 'completed',
      label:
        data.bomStatus === 'approved' || data.approvalStatus === 'approved'
          ? '查询完成 · 已审核'
          : '查询完成',
      tone: 'success',
    };
  }
  if (result?.executed === false || result?.type === 'navigation') {
    return { code: 'pending', label: '待业务操作', tone: 'warning' };
  }
  if (result?.executed === true && result?.requiresUserAction === true) {
    return {
      code: 'draft',
      label: result.type === 'purchase_requisition_created' ? '已保存，待提交' : '已保存，待审核',
      tone: 'warning',
    };
  }
  if (result?.success === true) {
    return {
      code: 'completed',
      label: result.executed === true ? '已完成' : '查询完成',
      tone: 'success',
    };
  }
  return { code: 'returned', label: '已返回', tone: 'info' };
}

const shown = (value) =>
  value === undefined || value === null || value === '' ? '—' : String(value);
const materialText = (material) =>
  [material?.code, material?.name, material?.specs].filter(Boolean).join(' · ') || '—';
const quantityText = (value, unit) => `${shown(value)}${unit ? ` ${unit}` : ''}`;

export function buildMutationDetail({ toolUsed, toolResult, operatorName = '当前用户' }) {
  if (
    !isMutationTool(toolUsed) ||
    toolResult?.success === false ||
    toolResult?.executed !== true ||
    toolResult?.type === 'navigation'
  )
    return null;
  const tool = toolNames(toolUsed)[0];
  const data = toolResult.data || {};
  const target = materialText(data.product);
  const draft = data.status === 'draft' || data.approvalStatus === 'unapproved' ? '草稿 · ' : '';
  if (tool === 'replace_bom_material') {
    const originals =
      Array.isArray(data.oldMaterials) && data.oldMaterials.length
        ? data.oldMaterials
        : [data.oldMaterial];
    return {
      action: 'BOM零部件替换',
      target,
      before: originals
        .map(
          (material) =>
            `${materialText(material)} (${quantityText(material?.quantity, material?.unit)})`
        )
        .join('；'),
      after: `${draft}${materialText(data.newMaterial)} (合计 ${quantityText(data.finalQuantity, data.newMaterial?.unit)})`,
    };
  }
  if (tool === 'delete_bom_material')
    return {
      action: 'BOM零部件移除',
      target,
      before: materialText(data.removedMaterial),
      after: `${draft}已移除，剩余 ${shown(data.remainingCount)} 项`,
    };
  if (tool === 'add_bom_material')
    return {
      action: 'BOM零部件新增',
      target,
      before: data.actionMode === 'merged' ? 'BOM已有该子件' : 'BOM原无该子件',
      after: `${draft}${materialText(data.addedMaterial)} (${quantityText(data.finalQuantity, data.addedMaterial?.unit)})`,
    };
  if (tool === 'update_bom_material_quantity')
    return {
      action: 'BOM用量精确改写',
      target: `${shown(data.product?.code)} → ${shown(data.material?.code)}`,
      before: quantityText(data.oldQuantity, data.unit),
      after: draft + quantityText(data.newQuantity, data.unit),
      productName: data.product?.name,
      materialName: data.material?.name,
    };
  if (tool === 'delete_purchase_requisition')
    return {
      action: '采购申请作废',
      target: shown(data.requisitionNumber),
      before: '采购申请',
      after: data.status === 'deleted' ? '已删除' : shown(data.status),
      operator: data.requester || operatorName,
    };
  if (tool === 'create_purchase_requisition')
    return {
      action: '采购申请创建',
      target: shown(data.requisitionNumber),
      before: '无申请单',
      after: `已创建${data.status === 'draft' ? '草稿' : ''}，${data.items?.length || 0} 项物料`,
      operator: data.requester || operatorName,
    };
  if (tool === 'clone_material_and_bom')
    return {
      action: '智能克隆物料/BOM',
      target: shown(data.newMaterial?.code),
      before: materialText(data.sourceMaterial),
      after: `${draft}${materialText(data.newMaterial)} · BOM #${shown(data.bomId)}`,
    };
  if (tool === 'create_material')
    return {
      action: '物料主数据建档',
      target: shown(data.code),
      before: '未建档',
      after: materialText(data),
    };
  return null;
}

export function generateNaturalSummary({ toolUsed, toolArgs, toolResult }) {
  if (typeof toolResult?.message === 'string' && toolResult.message) return toolResult.message;
  const state = getToolExecutionState(toolResult);
  const detail = buildMutationDetail({ toolUsed, toolResult });
  if (detail) return `${detail.action}：${detail.target}，${detail.after}`;
  const tags = formatArgsToBusinessTags(toolArgs);
  return `${formatToolDisplayName(toolUsed)}：${state.label}${tags.length ? `（${tags.join('，')}）` : ''}`;
}

export function createReceiptLogEntry({
  toolUsed,
  toolArgs,
  toolResult,
  operatorName = '当前用户',
  id,
}) {
  if (!toolUsed) return null;
  const state = getToolExecutionState(toolResult);
  return {
    id: id || `rcpt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    time: new Date().toLocaleString('zh-CN', { hour12: false }),
    tool: toolUsed,
    isMutation: isMutationTool(toolUsed),
    status: state.code,
    statusLabel: state.label,
    statusTone: state.tone,
    summary: generateNaturalSummary({ toolUsed, toolArgs, toolResult }),
    mutationDetail: buildMutationDetail({ toolUsed, toolResult, operatorName }),
    args: toolArgs || {},
    operator: operatorName,
    operationId: toolResult?.operationId || '',
  };
}

export function createReceiptLogEntries(payload) {
  if (!Array.isArray(payload.toolResult)) {
    const entry = createReceiptLogEntry(payload);
    return entry ? [entry] : [];
  }
  return payload.toolResult
    .slice(0, 4)
    .map((item, index) =>
      createReceiptLogEntry({
        toolUsed: item.tool,
        toolArgs: item.args,
        toolResult: item.result,
        operatorName: payload.operatorName,
        id: `${payload.id}-${index}`,
      })
    )
    .filter(Boolean);
}
