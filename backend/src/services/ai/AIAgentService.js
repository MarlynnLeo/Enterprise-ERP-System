const { logger } = require('../../utils/logger');
const { PermissionUtils } = require('../../utils/authUtils');
const { desensitizeDataForUser } = require('../../utils/desensitizer');
const PermissionService = require('../PermissionService');
const DataScopeService = require('../DataScopeService');
const UnifiedAIClient = require('./UnifiedAIClient');
const mutations = require('./AIBusinessMutationService');
const mutationOperations = require('./AIMutationOperationService');
const AuditLogService = require('../system/AuditLogService');
const { getRequestActorLabel } = require('../../utils/userUtils');
const {
  queryBom,
  whereUsed,
  compareBoms,
  checkBomStock,
  productCost,
} = require('./AIBomAnalysisService');
const { normalizeToolArguments } = require('./aiToolArguments');
const { parseMaterialCreateIntent, isMaterialCreateCommand } = require('./aiMaterialCreateIntent');
const { mapKeysToCamel } = require('../../utils/fieldMap');
const { normalizeId } = require('../../utils/safeParseId');

const MAX_TOOL_CALLS = 4;
const MAX_RESULT_CHARS = 48000;
const textField = (description) => ({ type: 'string', description, maxLength: 200 });
const keywordFields = { keyword: textField('单号、编码或名称；空字符串表示第一页') };
const failure = (message, code = 'VALIDATION_ERROR', extra = {}) => ({
  success: false,
  code,
  message,
  ...extra,
});
const validationError = (message) =>
  Object.assign(new Error(message), { code: 'VALIDATION_ERROR', statusCode: 400 });

function getAuthenticatedUser(req) {
  const rawUser = req?.user || (req?.id || req?.userId ? req : null);
  const rawUserId = rawUser?.id ?? rawUser?.userId;
  const userId = normalizeId(rawUserId);
  if (userId === null) return null;
  return { ...rawUser, id: userId };
}

// Read tools reuse the normal business entry points, including their scopes and field mappings.
// This adapter deliberately does not invoke HTTP or permit arbitrary controller/method selection.
async function readController(modulePath, method, args, request, query = {}) {
  const req = {
    user: request.user,
    userPermissions: request.userPermissions,
    authzScope: request.authzScope,
    headers: {},
    params: {},
    body: {},
    query: { page: 1, pageSize: 8, limit: 8, keyword: args.keyword || '', ...query },
  };
  let statusCode = 200;
  let body;
  const res = {
    status(value) {
      statusCode = value;
      return this;
    },
    json(value) {
      body = value;
      return this;
    },
  };
  const controllerPath = modulePath.startsWith('common/')
    ? `../../controllers/${modulePath}`
    : `../../controllers/business/${modulePath}`;
  await require(controllerPath)[method](req, res);
  if (statusCode >= 400 || !body || body.success === false) {
    return failure(
      body?.message || '业务查询失败，请到对应页面检查条件或稍后重试',
      body?.code || body?.errorCode || 'QUERY_FAILED'
    );
  }
  const data = await desensitizeDataForUser(
    body.data,
    request.user,
    'view',
    request.userPermissions
  );
  return {
    success: true,
    data,
    pagination: body.pagination,
    note: '仅展示当前筛选下第一页，汇总范围以返回数据为准',
  };
}

const PAGES = Object.freeze({
  BOM管理: ['/basedata/boms', 'basedata:boms:view'],
  物料管理: ['/basedata/materials', 'basedata:materials:view'],
  客户管理: ['/basedata/customers', 'basedata:customers:view'],
  供应商管理: ['/basedata/suppliers', 'basedata:suppliers:view'],
  采购申请: ['/purchase/requisitions', 'purchase:requisitions:view'],
  采购订单: ['/purchase/orders', 'purchase:orders:view'],
  采购收料: ['/purchase/receipts', 'purchase:receipts:view'],
  库存查询: ['/inventory/stock', 'inventory:stock:view'],
  库存入库: ['/inventory/inbound', 'inventory:inbound:view'],
  库存出库: ['/inventory/outbound', 'inventory:outbound:view'],
  库存盘点: ['/inventory/check', 'inventory:check:view'],
  生产计划: ['/production/plan', 'production:plans:view'],
  生产任务: ['/production/task', 'production:tasks:view'],
  生产报工: ['/production/report', 'production:reports:view'],
  设备台账: ['/equipment/list', 'production:equipment:view'],
  设备保养: ['/equipment/maintenance', 'production:equipment:view'],
  故障报修: ['/equipment/repair', 'production:equipment:view'],
  销售订单: ['/sales/orders', 'sales:orders:view'],
  来料检验: ['/quality/incoming', 'quality:inspections:view'],
  过程检验: ['/quality/process', 'quality:inspections:view'],
  成品检验: ['/quality/final', 'quality:inspections:view'],
  不合格品处置: ['/quality/nonconforming', 'quality:nonconforming:view'],
  应收账款: ['/finance/ar/invoices', 'finance:ar:view'],
  应付账款: ['/finance/ap/invoices', 'finance:ap:view'],
});

function navigation(pageName, req, requiresUserAction = false) {
  const page = PAGES[pageName];
  if (!page || !PermissionUtils.hasPermission(req.userPermissions, page[1]))
    return failure('没有该页面的访问权限', 'FORBIDDEN');
  return {
    success: true,
    type: 'navigation',
    targetRoute: page[0],
    ...(page[0] === '/production/report'
      ? { mobileTargetRoute: '/production/report/history' }
      : {}),
    targetName: pageName,
    requiresUserAction,
    executed: false,
    message: requiresUserAction
      ? '尚未执行修改，请在业务页面核对具体单据并提交；状态、审批和审计由业务流程处理'
      : '可以前往该业务页面查看',
  };
}

const readTool = (description, permission, modulePath, method, query, toolType) => ({
  description,
  permissions: [permission],
  fields: keywordFields,
  execute: async (args, req) => {
    const res = await readController(modulePath, method, args, req, query?.(args));
    if (res && res.success && toolType) {
      res.type = toolType;
    }
    return res;
  },
});
const productFields = { productKeyword: textField('准确产品编码') };

const TOOLS = Object.freeze({
  query_product_bom_material: {
    description: '查询已审核 BOM 单台累计用量',
    permissions: ['basedata:boms:view'],
    fields: { ...productFields, targetMaterialKeyword: textField('可选子物料过滤词') },
    required: ['productKeyword'],
    execute: queryBom,
  },
  query_material_where_used: {
    description: '查子物料的直接父级已审核 BOM',
    permissions: ['basedata:boms:view'],
    fields: { materialKeyword: textField('准确子物料编码') },
    required: ['materialKeyword'],
    execute: whereUsed,
  },
  compare_product_boms: {
    description: '按物料和单位汇总后比对两个已审核 BOM',
    permissions: ['basedata:boms:view'],
    fields: {
      productKeywordA: textField('产品 A 编码'),
      productKeywordB: textField('产品 B 编码'),
    },
    required: ['productKeywordA', 'productKeywordB'],
    execute: compareBoms,
  },
  check_bom_stock_feasibility: {
    description: '按叶子物料及全仓可用库存估算齐套情况',
    permissions: ['basedata:boms:view', 'inventory:stock:view'],
    fields: {
      ...productFields,
      planQuantity: { type: 'number', minimum: 0.000001, maximum: 100000000 },
    },
    required: ['productKeyword'],
    execute: checkBomStock,
  },
  query_product_cost_analysis: {
    description: '按已维护成本核算 BOM 叶子物料成本，缺价明确标注',
    permissions: ['basedata:boms:view', 'finance:cost:view'],
    fields: productFields,
    required: ['productKeyword'],
    execute: productCost,
  },
  query_materials: readTool(
    '查询物料主数据档案（编码、名称、规格型号、分类、单位、安全库存等）',
    'basedata:materials:view',
    'common/basedata/materialController',
    'getAllMaterials',
    (args) => ({ search: args.keyword || '' }),
    'materials_list'
  ),
  query_inventory_stock: readTool(
    '查询库存第一页',
    'inventory:stock:view',
    'inventory/inventoryStockController',
    'getStockList',
    (args) => ({ search: args.keyword || '' })
  ),
  query_production_tasks: readTool(
    '查询当前权限内生产任务',
    'production:tasks:view',
    'production/taskController',
    'getProductionTasks'
  ),
  query_production_plans: readTool(
    '查询当前权限内生产计划',
    'production:plans:view',
    'production/planController',
    'getProductionPlans'
  ),
  query_production_reporting: {
    ...readTool(
      '按操作工或任务 ID 查询报工第一页',
      'production:reports:view',
      'production/reportController',
      'getReportDetail'
    ),
    fields: { operator: textField('操作工姓名'), taskId: { type: 'integer', minimum: 1 } },
    execute: async (args, req) => ({
      ...(await readController('production/reportController', 'getReportDetail', {}, req, args)),
      targetRoute: '/production/report',
      mobileTargetRoute: '/production/report/history',
    }),
  },
  query_equipment: readTool(
    '查询当前权限内车间设备台账（设备编号、名称、型号、安装位置、运行状态、负责人）',
    'production:equipment:view',
    'production/equipmentController',
    'getEquipmentList',
    (args) => ({ search: args.keyword || '' }),
    'equipment_list'
  ),
  query_sales_orders: readTool(
    '查询销售订单第一页',
    'sales:orders:view',
    'sales/salesOrderController',
    'getSalesOrders',
    (args) => ({ search: args.keyword || '' }),
    'sales_orders'
  ),
  query_purchase_orders: readTool(
    '查询采购订单第一页',
    'purchase:orders:view',
    'purchase/purchaseOrderController',
    'getOrders',
    undefined,
    'purchase_orders'
  ),
  query_purchase_requisitions: readTool(
    '查询采购申请第一页',
    'purchase:requisitions:view',
    'purchase/purchaseRequisitionController',
    'getRequisitions',
    undefined,
    'purchase_requisitions'
  ),
  query_purchase_receipts: readTool(
    '按收料单号查询第一页',
    'purchase:receipts:view',
    'purchase/purchaseReceiptController',
    'getReceipts',
    (args) => ({ receiptNo: args.keyword || '' }),
    'purchase_receipts'
  ),
  query_quality_records: readTool(
    '查询当前权限内来料检验',
    'quality:inspections:view',
    'quality/inspectionController',
    'getIncomingInspections'
  ),
  query_quality_inspections: {
    description: '查询来料、过程或最终检验',
    permissions: ['quality:inspections:view'],
    fields: { ...keywordFields, type: { type: 'string', enum: ['incoming', 'process', 'final'] } },
    execute: async (args, req) => {
      const type = args.type || 'incoming';
      const result = await readController(
        'quality/inspectionController',
        {
          incoming: 'getIncomingInspections',
          process: 'getProcessInspections',
          final: 'getFinalInspections',
        }[type],
        args,
        req
      );
      return { ...result, targetRoute: `/quality/${type}`, inspectionType: type };
    },
  },
  query_nonconforming_actions: readTool(
    '查询不合格品处置第一页',
    'quality:nonconforming:view',
    'quality/nonconformingProductController',
    'getList'
  ),
  query_finance_overview: {
    description: '查询应收应付第一页；不得将局部结果称为全公司总额',
    permissions: ['finance:ar:view', 'finance:ap:view'],
    fields: keywordFields,
    execute: async (args, req) => {
      const receivables = await readController('finance/arController', 'getInvoices', args, req);
      if (!receivables.success) return receivables;
      const payables = await readController('finance/apController', 'getInvoices', args, req);
      if (!payables.success) return payables;
      return { success: true, type: 'finance_overview', data: { receivables, payables } };
    },
  },
  system_navigation: {
    description: '提供已有业务页面入口',
    permissions: [],
    fields: { pageName: { type: 'string', enum: Object.keys(PAGES) } },
    required: ['pageName'],
    execute: (args, req) => navigation(args.pageName, req),
  },
  clone_material_and_bom: {
    mutation: true,
    description: '根据明确的参考物料及其BOM，在同一事务中创建新物料和待审核BOM草稿',
    permissions: ['basedata:boms:create', 'basedata:materials:create'],
    fields: {
      newSpecs: textField('新型号规格，如 HRF-M5B-5M HD01 或 HRF-HD6P2LYBH26 YA'),
      sourceProductKeyword: textField('明确参考源物料编码或唯一完整规格型号'),
      newCode: textField('可选目标物料编码；未提供时使用物料编码规则'),
      newName: textField('可选的新物料名称；未提供时继承源物料名称'),
      customMaterialKeyword: textField('可选需定制用量的子物料关键字，如 电缆、线 或 电缆线'),
      customQuantity: { type: 'number', minimum: 0.0001, maximum: 100000 },
    },
    required: ['newSpecs', 'sourceProductKeyword'],
    execute: mutations.cloneMaterialAndBom,
  },
  replace_bom_material: {
    mutation: true,
    description:
      '替换已有成品 BOM 中的某个零部件/子物料（如把踏板嫩蓝替换为踏板嫩黄，或换成和HRF-M5Y里面一样的微动，支持跨产品穿透参考）',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('待修改的准确成品物料编码或唯一完整规格型号'),
      oldMaterialKeyword: textField(
        '需替换的原零部件编码、名称或规格关键词，例如 微动、微动开关 或 踏板嫩蓝'
      ),
      newMaterialKeyword: textField(
        '替换后的新零部件编码、名称或规格（若已提供 referenceProductKeyword 则填所需零部件类型，如 微动）'
      ),
      referenceProductKeyword: textField(
        '可选参考来源成品型号或物料编码（如“HRF-M5Y”，当用户说“换成和XXX里面一样”时填入该型号，系统将穿透其全阶BOM提取该零件）'
      ),
      quantity: { type: 'number', minimum: 0.0001, maximum: 100000 },
    },
    required: ['productKeyword', 'oldMaterialKeyword', 'newMaterialKeyword'],
    execute: mutations.replaceBomMaterial,
  },
  delete_bom_material: {
    mutation: true,
    description: '从已有成品 BOM 中删除/移除指定的某个零部件子物料',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('准确成品物料编码或唯一完整规格型号'),
      materialKeyword: textField('需从 BOM 中删除移除的子物料编码、名称或规格，例如 踏板嫩蓝'),
    },
    required: ['productKeyword', 'materialKeyword'],
    execute: mutations.deleteBomMaterial,
  },
  update_bom_material_quantity: {
    mutation: true,
    description: '调整已有成品 BOM 中某项子物料的单台用量（用量传 0 等同于从 BOM 中移除该子件）',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('准确成品物料编码或唯一完整规格型号'),
      materialKeyword: textField('需修改的子物料编码、名称或规格'),
      newQuantity: { type: 'number', minimum: 0, maximum: 100000 },
    },
    required: ['productKeyword', 'materialKeyword', 'newQuantity'],
    execute: mutations.updateBomMaterialQuantity,
  },
  create_material: {
    mutation: true,
    description:
      '新增物料、加编码或建料号：生成建档预览，用户确认后自动编码并创建物料档案。仅给新型号时可核验唯一基础型号继承名称和分类',
    permissions: ['basedata:materials:create'],
    fields: {
      name: {
        ...textField('可选物料名称；未提供时从唯一精确基础型号或指定参考物料继承'),
        maxLength: 100,
      },
      specs: textField('规格型号，例如 HRF-M5B-5M HD01'),
      code: {
        ...textField(
          '可选指定物料编码；参考物料有分类时按分类前缀加三位序号，否则使用系统编码规则'
        ),
        maxLength: 50,
      },
      referenceMaterialKeyword: textField(
        '可选参考物料的唯一编码或完整型号；只用于名称、分类、单位、来源及仓库的建档参考'
      ),
      unitName: textField('可选计量单位，如 个、台、米、张、套'),
      safetyStock: { type: 'number', minimum: 0, maximum: 99999999999 },
    },
    required: ['specs'],
    execute: mutations.createMaterial,
  },
  add_bom_material: {
    mutation: true,
    description: '向已有成品 BOM 中添加/新增一个零部件子物料（若已存在该子件则自动累加合并用量）',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('准确目标成品物料编码或唯一完整规格型号'),
      materialKeyword: textField('需添加的新零部件编码、名称或规格，例如 标示条 或 3002018010'),
      quantity: { type: 'number', minimum: 0.0001, maximum: 100000 },
    },
    required: ['productKeyword', 'materialKeyword'],
    execute: mutations.addBomMaterial,
  },
  create_purchase_requisition: {
    mutation: true,
    description: '根据物料编码/品名与数量，创建新的采购申请单（草稿状态）',
    permissions: ['purchase:requisitions:create'],
    fields: {
      materialKeyword: textField('需申购的物料编码、品名或规格，例如 踏板嫩黄 或 3001023022'),
      quantity: { type: 'number', minimum: 0.0001, maximum: 1000000 },
      remarks: textField('可选申购原因或备注说明'),
    },
    required: ['materialKeyword', 'quantity'],
    execute: mutations.createPurchaseRequisition,
  },
  delete_purchase_requisition: {
    mutation: true,
    description: '作废/删除指定单号的草稿状态采购申请单',
    permissions: ['purchase:requisitions:delete'],
    fields: {
      requisitionNumber: textField('采购申请单号，例如 PR202611030001'),
    },
    required: ['requisitionNumber'],
    execute: mutations.deletePurchaseRequisition,
  },
});

function validateArguments(tool, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false;
  if (
    (tool.required || []).some(
      (key) => args[key] === undefined || (typeof args[key] === 'string' && !args[key].trim())
    )
  )
    return false;
  return Object.entries(args).every(([key, value]) => {
    const field = tool.fields[key];
    if (!field) return false;
    if (field.enum) return field.enum.includes(value);
    if (field.type === 'string')
      return typeof value === 'string' && value.length <= field.maxLength;
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (field.type !== 'integer' || Number.isSafeInteger(value)) &&
      (field.minimum === undefined || value >= field.minimum) &&
      (field.maximum === undefined || value <= field.maximum)
    );
  });
}

function cleanAgentReply(text, isToolCallPhase = true) {
  if (!text) return '';
  let cleaned = String(text)
    .replace(/<[^\w>]*DSML[^\w>]*calls>[\s\S]*?<\/[^\w>]*DSML[^\w>]*calls>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*invoke[\s\S]*?<\/[^\w>]*DSML[^\w>]*invoke>/gi, '')
    .replace(/<[^\w>]*DSML[^\w>]*parameter[\s\S]*?<\/[^\w>]*DSML[^\w>]*parameter>/gi, '')
    .replace(/<[^\w>]*DSML[\s\S]*?>/gi, '')
    .replace(/<\/?[a-zA-Z0-9_-]+:?[a-zA-Z0-9_-]*\s+[^>]*invoke[^>]*>/gi, '')
    .replace(/<\/?[a-zA-Z0-9_-]+:?[a-zA-Z0-9_-]*\s+[^>]*parameter[^>]*>/gi, '')
    .replace(/<[|｜][\s\S]*?[|｜]>/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '');
  if (isToolCallPhase) {
    cleaned = cleaned.replace(/\{[\s\S]*?"tool":[\s\S]*?"args":[\s\S]*?\}/gi, '');
  }
  return cleaned.trim();
}

const MUTATION_LABELS = Object.freeze({
  clone_material_and_bom: '物料与BOM克隆结果',
  create_material: '物料建档结果',
  replace_bom_material: 'BOM子物料替换结果',
  delete_bom_material: 'BOM子物料移除结果',
  update_bom_material_quantity: 'BOM子物料用量调整结果',
  add_bom_material: 'BOM子物料添加结果',
  create_purchase_requisition: '采购申请创建结果',
  delete_purchase_requisition: '采购申请删除结果',
});
const MUTATION_TOOLS = new Set(
  Object.entries(TOOLS)
    .filter(([, tool]) => tool.mutation === true)
    .map(([name]) => name)
);

function formatMoney(value, digits = 2, missing = '-', grouping = false) {
  if (typeof value === 'string' && value.includes('*')) return value;
  if (
    value === null ||
    value === undefined ||
    (typeof value === 'string' && !value.trim()) ||
    !['number', 'string'].includes(typeof value) ||
    !Number.isFinite(Number(value))
  )
    return missing;
  const number = Number(value);
  return `¥${
    grouping
      ? number.toLocaleString('zh-CN', {
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
        })
      : number.toFixed(digits)
  }`;
}

function renderCandidateFallback(result) {
  const candidates = result?.candidates || result?.data?.candidates;
  if (!Array.isArray(candidates)) return '';
  const seen = new Set();
  const lines = [];
  for (const candidate of candidates) {
    const code = String(candidate?.code || candidate?.materialCode || '').trim();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    lines.push(
      `- **${code}** · ${candidate.name || candidate.materialName || '-'}（${candidate.specs || '-'}）`
    );
  }
  if (!lines.length) return '';
  return `\n\n候选物料，请使用唯一编码继续查询：\n\n${lines.join('\n')}${result.hasMoreCandidates ? '\n\n候选尚未全部返回，请补充更准确的编码或规格。' : ''}`;
}

function renderBusinessResultFallback(results) {
  if (!Array.isArray(results) || !results.length) return '已为您查询完成，未检索到相关业务记录。';

  const parts = [];
  for (const item of results) {
    const { tool } = item;
    const result = mapKeysToCamel(item.result);
    const data = result?.data || result || {};
    const items = Array.isArray(data) ? data : data.items || data.list || [];

    if (!result?.success) {
      parts.push(
        `### 业务操作未完成\n\n${result?.message || '操作失败，请稍后重试。'}${renderCandidateFallback(result)}`
      );
      continue;
    }
    if (MUTATION_TOOLS.has(tool)) {
      let markdown = `### ${MUTATION_LABELS[tool]}\n\n${result.message}\n\n`;
      if (tool === 'create_material' && result.type === 'mutation_preview') {
        if (data.referenceMaterial)
          markdown += `建档参考：${data.referenceMaterial.code} · ${data.referenceMaterial.name}（${data.referenceMaterial.specs}）。\n\n`;
        markdown += `新型号：${data.specs}；单位：${data.unit}。${data.codeRule}\n\n核对下方预览后点击“确认执行”，系统将创建物料并返回编码。\n\n`;
      }
      if (data.newMaterial)
        markdown += `物料：${data.newMaterial.code} · ${data.newMaterial.name}（${data.newMaterial.specs || '-'}）\n\n`;
      if (data.requisitionNumber) markdown += `申请单号：${data.requisitionNumber}\n\n`;
      if (data.status === 'draft') markdown += '状态：草稿待审核。\n\n';
      if (data.oldQuantity !== undefined)
        markdown += `子物料：${data.materialCode} · ${data.materialName}，单台用量 ${data.oldQuantity} → ${data.newQuantity} ${data.unit || ''}。\n\n`;
      if (data.oldMaterial && data.newMaterial)
        markdown += `替换：${data.oldMaterial.code} · ${data.oldMaterial.name} → ${data.newMaterial.code} · ${data.newMaterial.name}。\n\n`;
      if (data.addedMaterial)
        markdown += `子物料：${data.addedMaterial.code} · ${data.addedMaterial.name}，单台用量 ${data.finalQuantity} ${data.addedMaterial.unit || ''}。\n\n`;
      if (data.removedMaterial)
        markdown += `移除：${data.removedMaterial.code} · ${data.removedMaterial.name}。\n\n`;
      parts.push(markdown.trim());
      continue;
    }
    if (tool === 'query_production_tasks') {
      if (!items.length) {
        parts.push('### 生产工单查询结果\n\n暂无相关生产工单记录。');
        continue;
      }
      let md = `### 生产工单执行进度汇总\n\n共查询到 **${items.length}** 条生产工单：\n\n`;
      md += `| 工单编号 | 产品名称 | 规格型号 | 状态 | 计划批号 |\n`;
      md += `| :--- | :--- | :--- | :--- | :--- |\n`;
      for (const t of items.slice(0, 12)) {
        md += `| ${t.code || t.taskCode || '-'} | ${t.productName || '-'} | ${t.specification || t.specs || '-'} | ${t.status || '-'} | ${t.planCode || '-'} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_inventory_stock') {
      if (!items.length) {
        parts.push('### 原料库存查询结果\n\n暂无相关库存记录。');
        continue;
      }
      let md = `### 原料实时库存汇总\n\n共检索到 **${items.length}** 种物料库存：\n\n`;
      md += `| 物料编码 | 物料名称 | 规格型号 | 当前库存 | 单位 |\n`;
      md += `| :--- | :--- | :--- | :--- | :--- |\n`;
      for (const m of items.slice(0, 12)) {
        md += `| ${m.materialCode || m.code || '-'} | ${m.materialName || m.name || '-'} | ${m.specification || m.specs || '-'} | ${m.quantity ?? m.stockQuantity ?? m.stockQty ?? 0} | ${m.unitName || m.unit || '件'} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_product_bom_material') {
      const d = result?.data || {};
      const bomItems = d.items || [];
      let md = `### BOM 多级正向展开穿透结果\n\n`;
      md += `**产品编码**：${d.product?.code || '-'} · **产品名称**：${d.product?.name || '-'} (${d.product?.specs || '标准规格'})\n\n`;
      md += `子物料总项数：**${d.totalItems ?? bomItems.length}** 项（BOM状态：已审核生效）\n\n`;
      if (bomItems.length) {
        md += `| 序号 | 子件编码 | 物料名称 | 规格型号 | 单台用量 | 单位 |\n`;
        md += `| :---: | :--- | :--- | :--- | :---: | :---: |\n`;
        for (let i = 0; i < Math.min(bomItems.length, 12); i++) {
          const it = bomItems[i];
          md += `| ${i + 1} | ${it.materialCode || it.code || '-'} | ${it.materialName || it.name || '-'} | ${it.specs || '-'} | ${it.quantity} | ${it.unit || '件'} |\n`;
        }
        if (bomItems.length > 12) {
          md += `\n*注：上表仅预览前 12 项，完整返回的 ${bomItems.length} 项子件见本条查询回执明细。*\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_sales_orders') {
      const orders = Array.isArray(data) ? data : data.list || data.items || [];
      if (!orders.length) {
        parts.push('### 客户销售订单交付跟踪\n\n未检索到符合条件的客户销售订单。');
      } else {
        let md = `### 客户销售订单交付跟踪（共检索到 **${orders.length}** 笔订单）\n\n`;
        const statusMap = {
          in_production: '生产中',
          processing: '生产中',
          pending: '待审核',
          draft: '草稿',
          confirmed: '已确认',
          ready_to_ship: '待发货',
          shipped: '已发货',
          completed: '已完成',
          delivered: '已交付',
          cancelled: '已取消',
        };
        for (let idx = 0; idx < Math.min(orders.length, 3); idx++) {
          const order = orders[idx];
          const statusText = statusMap[order.status] || order.status || '处理中';
          md += `#### 订单 ${idx + 1}：${order.orderNo || '-'} · 客户：${order.customerName || order.customer || '-'}\n\n`;
          md += `| 订单总额 | 合同编号 | 下单日期 | 承诺交期 | 订单状态 |\n`;
          md += `| :--- | :--- | :--- | :--- | :--- |\n`;
          md += `| ${formatMoney(order.totalAmount, 2, '-', true)} | ${order.contractCode || '-'} | ${order.orderDate || '-'} | **${order.deliveryDate || '-'}** | ${statusText} |\n\n`;

          const orderItems = order.items || [];
          if (orderItems.length) {
            md += `**产品与物料明细清单（共 ${orderItems.length} 项）：**\n\n`;
            md += `| 序号 | 物料编码 | 物料名称 | 规格型号 | 订货数量 | 单位 | 实时库存 | 单价 | 金额 |\n`;
            md += `| :---: | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: |\n`;
            for (let i = 0; i < Math.min(orderItems.length, 15); i++) {
              const it = orderItems[i];
              const price = formatMoney(it.unitPrice);
              const total = formatMoney(it.amount ?? it.totalPrice);
              md += `| ${i + 1} | **${it.materialCode || it.code || '-'}** | ${it.materialName || it.name || '-'} | ${it.specification || it.specs || '-'} | **${it.quantity}** | ${it.unitName || it.unit || '个'} | ${it.stockQuantity ?? 0} | ${price} | ${total} |\n`;
            }
            if (orderItems.length > 15) {
              md += `\n*注：上表仅预览前 15 项，完整返回的 ${orderItems.length} 项明细见本条查询回执。*\n`;
            }
            md += '\n';
          }
        }
        parts.push(md);
      }
    } else if (tool === 'check_bom_stock_feasibility') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(
          `### 生产齐套性验算未能完成\n\n${result?.message || '请核对产品型号或BOM状态。'}`
        );
        continue;
      }
      let md = `### 生产齐套性与缺料瓶颈验算\n\n`;
      md += `**成品**：${d.product?.code || '-'} · ${d.product?.name || '-'} (${d.product?.specs || '-'})\n\n`;
      md += `| 计划排产数量 | 最大可生产套数 | 叶子物料总数 | 短缺物料项数 |\n`;
      md += `| :---: | :---: | :---: | :---: |\n`;
      md += `| **${d.planQuantity ?? 1}** | **${d.maxProducibleSets ?? 0}** | ${d.totalItems ?? 0} | **${d.shortageCount ?? 0}** |\n\n`;
      const shortages = d.shortages || [];
      if (shortages.length) {
        md += `**短缺物料缺口明细（共 ${shortages.length} 项）：**\n\n`;
        md += `| 物料编码 | 物料名称 | 规格型号 | 单台用量 | 需求总数 | 可用库存 | 缺料数量 |\n`;
        md += `| :--- | :--- | :--- | :---: | :---: | :---: | :---: |\n`;
        for (const s of shortages.slice(0, 12)) {
          md += `| ${s.materialCode || s.code || '-'} | ${s.materialName || s.name || '-'} | ${s.specs || '-'} | ${s.quantity} | ${s.required} | ${s.available} | **${s.shortage}** |\n`;
        }
      } else {
        md += `当前全仓可用库存充足，无短缺物料。`;
      }
      parts.push(md);
    } else if (tool === 'compare_product_boms') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(`### BOM 对比未能完成\n\n${result?.message || '请核对两款产品的编码或型号。'}`);
        continue;
      }
      let md = `### BOM 架构两两深度对比\n\n`;
      md += `- **产品 A**：${d.productA?.code || '-'} · ${d.productA?.name || '-'} (${d.productA?.specs || '-'})\n`;
      md += `- **产品 B**：${d.productB?.code || '-'} · ${d.productB?.name || '-'} (${d.productB?.specs || '-'})\n`;
      md += `- **对比摘要**：相同子件 **${d.sameCount ?? 0}** 项，差异子件 **${d.differenceCount ?? 0}** 项\n\n`;
      const diffs = d.differences || [];
      if (diffs.length) {
        md += `| 物料编码 | 物料名称 | 规格型号 | A 用量 | B 用量 | 差异 (A-B) |\n`;
        md += `| :--- | :--- | :--- | :---: | :---: | :---: |\n`;
        for (const df of diffs.slice(0, 15)) {
          md += `| ${df.materialCode || '-'} | ${df.materialName || '-'} | ${df.specs || '-'} | ${df.quantityA ?? 0} | ${df.quantityB ?? 0} | **${df.difference ?? 0}** |\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_product_cost_analysis') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(`### 物料成本核算未能完成\n\n${result?.message || '请核对产品型号或BOM状态。'}`);
        continue;
      }
      let md = `### BOM 已维护物料成本核算\n\n`;
      md += `**成品**：${d.product?.code || '-'} · ${d.product?.name || '-'} (${d.product?.specs || '-'})\n\n`;
      md += `| 已知物料成本合计 | 未维护价格项数 | 价格是否完整 |\n`;
      md += `| :---: | :---: | :---: |\n`;
      md += `| **${formatMoney(d.knownMaterialCost, 4, '未维护')}** | ${d.missingPriceCount ?? 0} 项 | ${d.complete ? '完整' : '存在缺价项'} |\n\n`;
      const costItems = d.items || [];
      if (costItems.length) {
        md += `| 物料编码 | 物料名称 | 单台用量 | 维护单价 | 金额小计 |\n`;
        md += `| :--- | :--- | :---: | :---: | :---: |\n`;
        for (const ci of costItems.slice(0, 12)) {
          const uc = formatMoney(ci.unitCost, 4, '未维护');
          const sub = formatMoney(ci.subtotal, 4, '—');
          md += `| ${ci.materialCode || '-'} | ${ci.materialName || '-'} | ${ci.quantity} ${ci.unit || ''} | ${uc} | ${sub} |\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_material_where_used') {
      const d = result?.data || {};
      if (!result?.success) {
        parts.push(`### BOM 逆向溯源反查未能完成\n\n${result?.message || '请核对子物料编码。'}`);
        continue;
      }
      const parents = d.directParents || [];
      const productCount =
        d.productCount ?? new Set(parents.map((p) => p.productId ?? p.productCode)).size;
      const bomCount =
        d.bomCount ??
        d.totalCount ??
        new Set(parents.map((p) => p.bomId ?? `${p.productCode}:${p.version}`)).size;
      const referenceCount = d.referenceCount ?? parents.length;
      let md = `### BOM 逆向溯源反查结果\n\n`;
      md += `**子物料**：${d.material?.code || '-'} · ${d.material?.name || '-'} (${d.material?.specs || '-'})，**${productCount}** 个产品的 **${bomCount}** 份当前有效已审核 BOM 中共有 **${referenceCount}** 处直接引用：\n\n`;
      if (parents.length) {
        md += `| 父级成品编码 | 父级成品名称 | 成品规格 | BOM版本 | 单台用量 |\n`;
        md += `| :--- | :--- | :--- | :---: | :---: |\n`;
        for (const p of parents.slice(0, 15)) {
          md += `| **${p.productCode || '-'}** | ${p.productName || '-'} | ${p.productSpecs || '-'} | ${p.version || '-'} | ${p.quantity} ${p.unit || p.unitName || ''} |\n`;
        }
      }
      parts.push(md);
    } else if (tool === 'query_finance_overview') {
      const arList = result?.data?.receivables?.data?.list || result?.data?.receivables?.data || [];
      const apList = result?.data?.payables?.data?.list || result?.data?.payables?.data || [];
      let md = `### 财务应收应付账款概览\n\n`;
      md += `- **应收账款当前页记录数**：**${Array.isArray(arList) ? arList.length : 0}** 笔 · [前往应收账款](/finance/ar/invoices)\n`;
      md += `- **应付账款当前页记录数**：**${Array.isArray(apList) ? apList.length : 0}** 笔 · [前往应付账款](/finance/ap/invoices)\n`;
      parts.push(md);
    } else if (tool === 'query_materials') {
      if (!items.length) {
        parts.push('### 物料主数据查询结果\n\n未检索到符合条件的物料档案。');
        continue;
      }
      let md = `### 物料主数据档案汇总\n\n共检索到 **${items.length}** 条物料档案：\n\n`;
      md += `| 物料编码 | 物料名称 | 规格型号 | 单位 | 安全库存 | 当前库存 |\n`;
      md += `| :--- | :--- | :--- | :---: | :---: | :---: |\n`;
      for (const m of items.slice(0, 12)) {
        md += `| **${m.code || '-'}** | ${m.name || '-'} | ${m.specs || m.specification || '-'} | ${m.unitName || m.unit || '个'} | ${m.safetyStock ?? 0} | ${m.stockQuantity ?? 0} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_equipment') {
      if (!items.length) {
        parts.push('### 车间设备台账查询结果\n\n未检索到符合条件的设备记录。');
        continue;
      }
      let md = `### 车间设备台账汇总\n\n共检索到 **${items.length}** 台设备记录：\n\n`;
      md += `| 设备编号 | 设备名称 | 规格型号 | 安装位置 | 运行状态 | 负责人 |\n`;
      md += `| :--- | :--- | :--- | :--- | :---: | :--- |\n`;
      for (const eq of items.slice(0, 12)) {
        md += `| **${eq.code || '-'}** | ${eq.name || '-'} | ${eq.model || eq.specs || '-'} | ${eq.location || '-'} | ${eq.status || '-'} | ${eq.responsiblePerson || '-'} |\n`;
      }
      parts.push(md);
    } else {
      if (result?.success === false) {
        parts.push(`### 操作未能完成\n\n${result.message || '请检查参数或权限后重试。'}`);
        continue;
      }
      const toolTitleMap = {
        query_production_plans: '主生产计划 (MPS) 查询结果',
        query_production_reporting: '车间生产报工查询结果',
        query_purchase_orders: '采购订单查询结果',
        query_purchase_requisitions: '采购申请单查询结果',
        query_purchase_receipts: '采购到货收料查询结果',
        query_quality_records: '来料质量检验查询结果',
        query_quality_inspections: '质量检验综合查询结果',
        query_nonconforming_actions: '不合格品处置记录查询结果',
      };
      const title = toolTitleMap[tool] || '业务数据查询结果';
      if (!items.length) {
        parts.push(`### ${title}\n\n暂无符合条件的相关业务记录。`);
        continue;
      }
      let md = `### ${title}\n\n共检索到 **${items.length}** 条业务记录：\n\n`;
      md += `| 单据/编码 | 名称/对象 | 规格/关联单号 | 数量/合格数/金额 | 状态 |\n`;
      md += `| :--- | :--- | :--- | :---: | :--- |\n`;
      for (const row of items.slice(0, 12)) {
        const colCode =
          row.code ||
          row.orderNo ||
          row.orderNumber ||
          row.requisitionNumber ||
          row.receiptNo ||
          row.inspectionNo ||
          row.reportNo ||
          row.planCode ||
          row.taskCode ||
          row.id ||
          '-';
        const colName =
          row.productName ||
          row.materialName ||
          row.supplierName ||
          row.operatorName ||
          row.name ||
          '-';
        const colSpec =
          row.specification ||
          row.specs ||
          row.purchaseOrderNo ||
          row.batchNo ||
          row.batchNumber ||
          row.requester ||
          '-';
        const colQty =
          row.quantity ??
          row.planQuantity ??
          row.qualifiedQuantity ??
          row.defectiveQuantity ??
          (row.totalAmount !== undefined ? formatMoney(row.totalAmount) : undefined) ??
          '-';
        const colStatus =
          row.status || row.result || row.inspectionResult || row.disposition || '-';
        md += `| **${colCode}** | ${colName} | ${colSpec} | ${colQty} | ${colStatus} |\n`;
      }
      parts.push(md);
    }
  }

  return parts.join('\n\n');
}

const READ_AUDIT_TABLES = Object.freeze({
  query_product_bom_material: 'materials',
  compare_product_boms: 'materials',
  check_bom_stock_feasibility: 'materials',
  query_product_cost_analysis: 'materials',
  query_material_where_used: 'bom_masters',
  query_materials: 'materials',
  query_inventory_stock: 'inventory_ledger',
  query_production_tasks: 'production_tasks',
  query_production_plans: 'production_plans',
  query_production_reporting: 'production_reports',
  query_equipment: 'equipment',
  query_sales_orders: 'sales_orders',
  query_purchase_orders: 'purchase_orders',
  query_purchase_requisitions: 'purchase_requisitions',
  query_purchase_receipts: 'purchase_receipts',
  query_quality_records: 'quality_inspections',
  query_quality_inspections: 'quality_inspections',
  query_nonconforming_actions: 'nonconforming_products',
  query_finance_overview: 'ar_invoices',
  system_navigation: 'menus',
});

async function auditReadTool(name, args, result, request) {
  const data = result?.data || {};
  const rows = Array.isArray(data)
    ? data
    : [
        data.items,
        data.list,
        data.rows,
        data.materials,
        data.tasks,
        data.orders,
        data.inspections,
        data.requisitions,
        data.receipts,
      ].find(Array.isArray) || [];
  const targetIds =
    name === 'query_material_where_used'
      ? (data.directParents || []).map((item) => item.bomId)
      : [
          data.product?.id,
          data.productA?.id,
          data.productB?.id,
          data.id,
          ...rows.map((item) => item.id),
        ];
  try {
    await AuditLogService.log({
      request_id: request.req?.requestId || request.requestId,
      operator_id: request.user.id,
      operator_name: getRequestActorLabel(request),
      module: 'AI_AGENT',
      action: `QUERY_${name.replace(/^query_/, '')}`,
      target_table: READ_AUDIT_TABLES[name],
      target_id: [...new Set(targetIds.filter((id) => id != null))].join(',') || null,
      request_body: { tool: name, args },
      response_status: result?.success ? 200 : 400,
      response_body: {
        tool: name,
        success: result?.success === true,
        executed: false,
        type: result?.type,
        code: result?.code || null,
        outcome: result?.success ? 'read' : 'failed',
        targetRoute: result?.targetRoute,
      },
      method: 'POST',
      path: '/api/ai-agent/chat',
      ip_address: request.req?.ip,
      user_agent: request.req?.headers?.['user-agent'],
    });
  } catch (error) {
    logger.error('AI查询审计未写入数据库', { tool: name, code: error.code });
  }
}

function executionEnvelope(results) {
  return {
    toolUsed: results.map((item) => item.tool).join(', '),
    toolArgs: results.length === 1 ? results[0].args : results.map((item) => item.args),
    toolResult: results.length === 1 ? results[0].result : results,
  };
}

function untilAborted(work, signal) {
  return new Promise((resolve, reject) => {
    const finish = (callback, value) => {
      signal.removeEventListener('abort', aborted);
      callback(value);
    };
    const aborted = () => finish(reject, signal.reason);
    // Always consume a late result/rejection after the caller has disconnected.
    work.then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error)
    );
    if (signal.aborted) aborted();
    else signal.addEventListener('abort', aborted, { once: true });
  });
}

class AIAgentService {
  static async executeTool(name, args, req) {
    const user = getAuthenticatedUser(req);
    if (!user) return failure('请先登录', 'UNAUTHORIZED');
    if (!Object.hasOwn(TOOLS, name)) return failure('不支持的工具', 'UNKNOWN_TOOL');
    const tool = TOOLS[name];
    args = normalizeToolArguments(name, args);
    if (!validateArguments(tool, args)) return failure('工具参数不符合要求');
    const permissions = await PermissionService.getUserPermissions(user.id, true);
    if (!PermissionUtils.hasAllPermissions(permissions, tool.permissions))
      return failure('当前账号没有该业务权限', 'FORBIDDEN');
    const context = { req, user, userPermissions: permissions, history: req?.history || [] };
    await DataScopeService.attachRequestScope(context);
    try {
      if (req?.signal?.aborted) throw req.signal.reason;
      const result = mapKeysToCamel(
        MUTATION_TOOLS.has(name)
          ? await mutationOperations.prepare(name, args, context)
          : await tool.execute(args, context)
      );
      if (JSON.stringify(result).length > MAX_RESULT_CHARS)
        return failure('结果过多，请缩小查询条件', 'RESULT_TOO_LARGE');
      if (!MUTATION_TOOLS.has(name)) await auditReadTool(name, args, result, context);
      return result;
    } catch (error) {
      if (req?.signal?.aborted) throw req.signal.reason;
      logger.error('AI 业务工具执行失败', {
        tool: name,
        userId: user.id,
        code: error.code || 'QUERY_FAILED',
      });
      const recovery = {
        operationId: error.operationId,
        transactionCommitted: error.transactionCommitted,
      };
      if ([400, 401, 403, 404, 409].includes(error.statusCode))
        return mapKeysToCamel(
          failure(error.message, error.code || 'VALIDATION_ERROR', {
            ...error.extra,
            ...recovery,
          })
        );
      if (error.code === 'ER_DUP_ENTRY')
        return failure('编码或版本已存在，请刷新后重试', 'CONFLICT', recovery);
      if (error.operationId && error.transactionCommitted === null) {
        return failure(
          '提交结果尚未确认，请使用“核对结果”恢复原操作',
          error.code || 'OPERATION_FAILED',
          recovery
        );
      }
      return failure('业务操作失败，请到业务页面检查数据或稍后重试', 'OPERATION_FAILED', recovery);
    }
  }

  static async run(input) {
    const activeReq = input.req || input.request;
    const controller = new AbortController();
    const progress = { results: [], calls: [] };
    const deadline = Date.now() + 100000;
    const ended = () => {
      if (!controller.signal.aborted)
        controller.abort(Object.assign(new Error('请求已结束'), { code: 'ABORT_ERR' }));
    };
    const responseClosed = () => {
      if (!activeReq?.res?.writableEnded) ended();
    };
    const externallyAborted = () => controller.abort(input.signal.reason);
    const timer = setTimeout(
      () =>
        controller.abort(
          Object.assign(new Error('AI处理已达到时间上限'), {
            code: 'AI_DEADLINE_EXCEEDED',
            statusCode: 503,
          })
        ),
      100000
    );
    timer.unref?.();
    activeReq?.once?.('aborted', ended);
    activeReq?.res?.once?.('close', responseClosed);
    input.signal?.addEventListener('abort', externallyAborted, { once: true });
    if (activeReq?.aborted || activeReq?.res?.destroyed) ended();
    if (input.signal?.aborted) externallyAborted();
    try {
      return await untilAborted(
        this.runWithinDeadline({ ...input, deadline, signal: controller.signal, progress }),
        controller.signal
      );
    } catch (error) {
      if (error?.code === 'AI_DEADLINE_EXCEEDED' && progress.results.length) {
        const results = [
          ...progress.results,
          ...progress.calls.slice(progress.results.length).map((call) => ({
            tool: call.function.name,
            args: null,
            result: failure('本项处理已超时，请重新查询', 'AI_DEADLINE_EXCEEDED', {
              executed: false,
            }),
          })),
        ];
        return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
      }
      throw error;
    } finally {
      clearTimeout(timer);
      activeReq?.removeListener?.('aborted', ended);
      activeReq?.res?.removeListener?.('close', responseClosed);
      input.signal?.removeEventListener('abort', externallyAborted);
    }
  }

  static async runWithinDeadline({
    userPrompt,
    history = [],
    req,
    request,
    deadline,
    signal,
    progress,
  }) {
    const activeReq = req || request;
    const user = getAuthenticatedUser(activeReq);
    if (!user) {
      throw Object.assign(new Error('请先登录'), { statusCode: 401, code: 'UNAUTHORIZED' });
    }
    if (typeof userPrompt !== 'string' || !userPrompt.trim() || userPrompt.length > 8000)
      throw validationError('提问需为 1 至 8000 字符');
    if (
      !Array.isArray(history) ||
      history.length > 40 ||
      history.some(
        (entry) =>
          !entry ||
          !['user', 'assistant'].includes(entry.role) ||
          typeof entry.content !== 'string' ||
          entry.content.length > 8000
      ) ||
      history.reduce((sum, entry) => sum + entry.content.length, 0) > 64000
    )
      throw validationError('对话历史格式或长度无效');
    const permissions = await PermissionService.getUserPermissions(user.id, true);
    if (signal.aborted) throw signal.reason;
    const directCreation = parseMaterialCreateIntent(userPrompt.trim());
    if (directCreation) {
      const call = {
        id: 'material-create-intent',
        type: 'function',
        function: {
          name: 'create_material',
          arguments: JSON.stringify(directCreation),
        },
      };
      if (progress) progress.calls = [call];
      const result = await this.executeTool('create_material', directCreation, {
        ...activeReq,
        user,
        signal,
      });
      const results = progress?.results || [];
      results.push({ tool: 'create_material', args: directCreation, result });
      return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
    }
    const tools = Object.entries(TOOLS)
      .filter(([, tool]) => PermissionUtils.hasAllPermissions(permissions, tool.permissions))
      .map(([name, tool]) => ({
        type: 'function',
        function: {
          name,
          description: tool.description,
          parameters: {
            type: 'object',
            properties: tool.fields,
            required: tool.required || [],
            additionalProperties: false,
          },
        },
      }));
    const messages = [
      {
        role: 'system',
        content:
          '你是ERP业务助手。业务事实通过当前账号授权的查询工具获取，用户明确要求变更时使用对应写工具生成预览，等待用户通过确认按钮提交。预览尚未执行，禁止把预览描述为已写入。\n' +
          '物料和BOM写入必须指定唯一目标编码或完整型号；缺少目标或存在候选歧义时说明所缺信息，禁止猜测或选择全库最近记录。\n' +
          '用户说“加编码/新增物料/建料号”时使用create_material，不得只查询已有型号后宣称不能新增。只给完整新型号也可直接生成预览，由工具核验唯一基础型号；无需用户补充税率、负责人、生产组或BOM等非必填信息。建档在确认后创建主档，不是待审核BOM草稿。\n' +
          '克隆必须有明确的sourceProductKeyword，新规格填newSpecs；定制用量需同时指定customMaterialKeyword和customQuantity。\n' +
          'BOM写操作和克隆只保存待审核草稿，审核后生效；请购单创建为草稿，删除仅适用于草稿。不得将保存草稿描述为已审核或已投产。\n' +
          '查询失败、无权限或数据为空时如实告知。区分局部列表与全量统计，禁止假造单号、业务事实和操作成功。\n' +
          '以简洁中文和Markdown回答，最终答复不输出工具协议、凭据或Emoji。',
      },
      ...history.map(({ role, content }) => ({ role, content })),
      { role: 'user', content: userPrompt.trim() },
    ];
    if (signal.aborted) throw signal.reason;
    const initial = await UnifiedAIClient.createChatCompletion({
      serviceName: 'ERP Agent',
      messages,
      tools,
      temperature: 0.1,
      timeoutMs: Math.min(45000, deadline - Date.now()),
      retries: 2,
      deadline,
      signal,
    });
    const calls = Array.isArray(initial.toolCalls) ? initial.toolCalls : [];
    if (!calls.length) {
      const creationRequested = isMaterialCreateCommand(userPrompt);
      const canCreate =
        !creationRequested ||
        PermissionUtils.hasAllPermissions(
          await PermissionService.getUserPermissions(user.id, true),
          TOOLS.create_material.permissions
        );
      return {
        reply: creationRequested
          ? canCreate
            ? '尚未生成物料建档预览。请提供完整新型号，以及物料名称或一个参考物料编码。'
            : '当前账号没有物料新增权限，无法生成建档预览。'
          : cleanAgentReply(initial.content, false),
        toolUsed: null,
      };
    }
    if (calls.length > MAX_TOOL_CALLS)
      return { reply: '本次查询涉及过多操作，请拆分为最多四项业务查询。', toolUsed: null };
    if (progress) progress.calls = calls;
    const results = progress?.results || [];
    const executionReq = { ...activeReq, user, signal };
    for (const call of calls) {
      if (signal.aborted || Date.now() >= deadline)
        throw (
          signal.reason ||
          Object.assign(new Error('AI处理已达到时间上限'), {
            code: 'AI_DEADLINE_EXCEEDED',
            statusCode: 503,
          })
        );
      let args;
      try {
        args = normalizeToolArguments(call.function.name, JSON.parse(call.function.arguments));
      } catch {
        args = null;
      }
      const result = await this.executeTool(call.function.name, args, executionReq);
      results.push({ tool: call.function.name, args, result });
    }
    const execution = executionEnvelope(results);
    if (results.every(({ result }) => result.type === 'navigation')) {
      return {
        ...execution,
        reply: results
          .map(
            ({ result }) => `${result.message}。[前往${result.targetName}](${result.targetRoute})`
          )
          .join('\n\n'),
      };
    }
    // Confirmation credentials are returned only to the requesting client.
    // A preview is rendered deterministically and never sent to another model call.
    if (
      results.some(
        ({ tool, result }) =>
          MUTATION_TOOLS.has(tool) || result.type === 'mutation_preview' || result.operationId
      )
    ) {
      return { ...execution, reply: renderBusinessResultFallback(results) };
    }
    // A direct creation request may need a read before its write arguments are
    // known. Permit one bounded creation-planning phase; ordinary read requests
    // retain the tool-free summary, and credentials never reach another model.
    if (
      isMaterialCreateCommand(userPrompt) &&
      calls.some((call) => call.function.name === 'query_materials') &&
      !/BOM|复制|複製|克隆/iu.test(userPrompt)
    ) {
      if (results.some(({ result }) => !result.success) || results.length >= MAX_TOOL_CALLS) {
        return { ...execution, reply: renderBusinessResultFallback(results) };
      }
      const currentPermissions = await PermissionService.getUserPermissions(user.id, true);
      if (signal.aborted) throw signal.reason;
      const creation = TOOLS.create_material;
      const creationTools = PermissionUtils.hasAllPermissions(
        currentPermissions,
        creation.permissions
      )
        ? [
            {
              type: 'function',
              function: {
                name: 'create_material',
                description: creation.description,
                parameters: {
                  type: 'object',
                  properties: creation.fields,
                  required: creation.required,
                  additionalProperties: false,
                },
              },
            },
          ]
        : [];
      if (!creationTools.length) {
        results.push({
          tool: 'create_material',
          args: null,
          result: failure('当前账号没有物料新增权限', 'FORBIDDEN'),
        });
        return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
      }
      if (deadline - Date.now() <= 500 || signal.aborted) {
        return { ...execution, reply: renderBusinessResultFallback(results) };
      }
      let continuation;
      try {
        continuation = await UnifiedAIClient.createChatCompletion({
          serviceName: 'ERP Agent material creation',
          messages: [
            ...messages,
            {
              role: 'assistant',
              content: cleanAgentReply(initial.content) || null,
              tool_calls: calls,
            },
            ...results.map((item, index) => ({
              role: 'tool',
              tool_call_id: calls[index].id,
              content: JSON.stringify(item.result),
            })),
            {
              role: 'system',
              content:
                '当前用户明确要求新增物料编码，查询只是建档前的资料核验。请调用create_material生成预览，完整新型号必须保留所有后缀。只给型号时name可省略，由工具核验基础型号；有明确参考时传唯一编码。此工具已按账号权限提供，不能宣称只能查询。若确实缺少用户要求的业务信息，只询问所缺字段，禁止编造新增成功。',
            },
          ],
          tools: creationTools,
          temperature: 0.1,
          timeoutMs: Math.min(45000, deadline - Date.now()),
          retries: 2,
          deadline,
          signal,
        });
      } catch (error) {
        if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
        logger.warn('AI物料建档规划未完成', { code: error.code });
        return {
          ...execution,
          reply: `${renderBusinessResultFallback(results)}\n\n建档预览尚未生成，请重试新增请求。`,
        };
      }
      const nextCalls = Array.isArray(continuation.toolCalls) ? continuation.toolCalls : [];
      if (
        nextCalls.length > MAX_TOOL_CALLS - results.length ||
        nextCalls.some((call) => call.function.name !== 'create_material')
      ) {
        return {
          ...execution,
          reply: `${renderBusinessResultFallback(results)}\n\n本次建档规划超出操作范围，请拆分新增请求。`,
        };
      }
      if (!nextCalls.length) {
        return {
          ...execution,
          reply:
            '物料查询已完成，尚未生成建档预览。请重新发送新增请求，包含完整新型号，以及物料名称或一个参考物料编码。',
        };
      }
      if (progress) progress.calls = [...calls, ...nextCalls];
      for (const call of nextCalls) {
        if (signal.aborted || Date.now() >= deadline)
          throw (
            signal.reason ||
            Object.assign(new Error('AI处理已达到时间上限'), {
              code: 'AI_DEADLINE_EXCEEDED',
              statusCode: 503,
            })
          );
        let args;
        try {
          args = normalizeToolArguments(call.function.name, JSON.parse(call.function.arguments));
        } catch {
          args = null;
        }
        const result = await this.executeTool(call.function.name, args, executionReq);
        results.push({ tool: call.function.name, args, result });
      }
      return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
    }
    const cleanedInitialContent = cleanAgentReply(initial.content) || null;
    const summaryMessages = [
      ...messages,
      {
        role: 'system',
        content:
          '工具调用已经结束，请根据每项工具的success、status、approvalStatus和draftDerived如实总结。\n' +
          '当前总结阶段不再调用工具，并不表示账号只有查询权限；只有工具返回FORBIDDEN才能声称缺少对应业务权限。\n' +
          '请根据上述返回的真实数据，用专业、严谨、清晰的自然中文向用户陈述建档或查询结果。\n' +
          '【销售订单格式特别要求】：若包含客户销售订单或交付跟踪数据（query_sales_orders），严禁输出大段原始未排版的 JSON，必须使用和 BOM 多级展开一样清晰美观的 Markdown 表格呈现订单信息及订单内部的产品/物料明细（表头包含：序号、物料编码、物料名称、规格型号、订货数量、单位、实时库存、单价、金额）！\n' +
          '【严厉禁令】：\n' +
          '1. 严禁输出任何 <|DSML|...>、<｜DSML｜...>、XML 标签、JSON 指令或工具调用代码！\n' +
          '2. 严禁输出任何 Emoji 表情符号，保持严谨清爽的制造业商务风格。\n' +
          '3. 最终只输出面向终端用户的自然中文陈述与 Markdown 表格。',
      },
      { role: 'assistant', content: cleanedInitialContent, tool_calls: calls },
      ...results.map((item, index) => ({
        role: 'tool',
        tool_call_id: calls[index].id,
        content: JSON.stringify(item.result),
      })),
    ];
    const remainingMs = deadline - Date.now();
    if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
    if (remainingMs <= 500 || signal.aborted) {
      return { ...execution, reply: renderBusinessResultFallback(results) };
    }

    let final = null;
    try {
      final = await UnifiedAIClient.createChatCompletion({
        serviceName: 'ERP Agent summary',
        messages: summaryMessages,
        temperature: 0.1,
        timeoutMs: Math.min(45000, remainingMs),
        retries: 2,
        deadline,
        signal,
      });
    } catch (summaryErr) {
      if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
      logger.warn('AI Agent 总结回复生成失败，降级为业务结果直出模板', {
        error: summaryErr.message,
        code: summaryErr.code,
      });
    }

    let finalReply = cleanAgentReply(final?.content);
    if (!finalReply) {
      finalReply = renderBusinessResultFallback(results);
    }

    return {
      reply: finalReply,
      ...execution,
    };
  }
}

AIAgentService.TOOLS = TOOLS;
AIAgentService.PAGES = PAGES;
AIAgentService.validateArguments = validateArguments;
AIAgentService.renderBusinessResultFallback = renderBusinessResultFallback;

module.exports = AIAgentService;
