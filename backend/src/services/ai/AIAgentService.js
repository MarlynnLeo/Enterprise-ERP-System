const { logger } = require('../../utils/logger');
const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { PermissionUtils } = require('../../utils/authUtils');
const { desensitizeDataForUser } = require('../../utils/desensitizer');
const PermissionService = require('../PermissionService');
const DataScopeService = require('../DataScopeService');
const UnifiedAIClient = require('./UnifiedAIClient');
const mutations = require('./AIBusinessMutationService');
const mutationOperations = require('./AIMutationOperationService');
const { recoverCloneReference, verifiedCloneReferenceHint } = require('./aiCloneReferenceRecovery');
const { isTrustedCloneCandidateContinuation } = require('./aiCloneCandidateContinuation');
const AuditLogService = require('../system/AuditLogService');
const { getRequestActorLabel } = require('../../utils/userUtils');
const {
  queryBom,
  queryBomDetails,
  whereUsed,
  compareBoms,
  checkBomStock,
  productCost,
} = require('./AIBomAnalysisService');
const { normalizeToolArguments } = require('./aiToolArguments');
const { requestAbortError } = require('./aiRequestAbort');
const {
  parseMaterialCreateIntent,
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
  isMaterialCreateCommand,
  getMaterialCreationIntent,
  getMaterialCreationToolChoices,
  isExplicitMutationRequest,
} = require('./aiMaterialCreateIntent');
const {
  resolveMaterialCreationRoute,
  markTrustedCloneContinuation,
} = require('./AIMaterialCreationRouter');
const materialRequestPlanner = require('./AIMaterialRequestPlanner');
const normalizedMutationResults = new WeakMap();
const { mapKeysToCamel } = require('../../utils/fieldMap');
const { normalizeId } = require('../../utils/safeParseId');
const {
  isBusinessMutationCommand,
  hasUnverifiedBusinessWrite,
  hasBusinessToolProtocol,
  hasConflictingBusinessSummary,
} = require('./aiBusinessExecutionFacts');
const { derivePurchaseShortageFacts } = require('./aiPurchaseShortageFacts');
const { buildBomConversationContext } = require('./aiBomConversationContext');
const { hasUnverifiedToolFreeWrite } = require('./aiToolFreeExecutionFacts');
const { currentDateString } = require('../../utils/dateUtils');
const { getStatusLabel } = require('../../constants/purchaseConstants');

const MAX_TOOL_CALLS = 4;
const MAX_MATERIAL_TOOL_CALLS = 6;
const MAX_MATERIAL_PLANNING_ROUNDS = 2;
const MAX_SEMANTIC_MATERIAL_TOOL_CALLS = 12;
const MATERIAL_CREATION_WRITE_BUDGET_MS = 5000;
const MAX_BOM_TOOL_CALLS = 10;
const BOM_EDIT_TOOLS = new Set([
  'replace_bom_material',
  'delete_bom_material',
  'update_bom_material_quantity',
  'add_bom_material',
]);
const MAX_RESULT_CHARS = 48000;
const textField = (description) => ({ type: 'string', description, maxLength: 200 });
const paginationFields = {
  page: { type: 'integer', minimum: 1, maximum: 1000000, description: '页码，默认第一页' },
  pageSize: { type: 'integer', minimum: 1, maximum: 100, description: '每页条数，默认8条' },
};
const keywordFields = {
  keyword: textField('单号、编码或名称；空字符串表示当前页'),
  ...paginationFields,
};
const materialClassificationFields = {
  materialType: {
    type: 'string',
    enum: ['finished_goods', 'semi_finished', 'component', 'raw_material', 'packaging'],
    description:
      '用户明确要求的物料类型：成品、半成品、零部件、原材料或包装物；未明确时从真实参考主档继承',
  },
  categoryKeyword: textField(
    '用户明确选择的物料分类编码、完整名称或分类路径；后台核对真实分类并按其编码规则发号'
  ),
  managerKeyword: textField(
    '可选用户明确指定的负责人姓名或账号；后台核对真实启用用户，未指定时继承参考'
  ),
};
const dateFields = {
  startDate: { type: 'string', format: 'date', maxLength: 10, description: '开始日期 YYYY-MM-DD' },
  endDate: { type: 'string', format: 'date', maxLength: 10, description: '结束日期 YYYY-MM-DD' },
};
const listFilterFields = {
  status: textField('业务状态代码，以业务数据实际状态为准'),
  ...dateFields,
};
const failure = (message, code = 'VALIDATION_ERROR', extra = {}) => ({
  success: false,
  code,
  message,
  ...extra,
});
const validationError = (message) =>
  Object.assign(new Error(message), { code: 'VALIDATION_ERROR', statusCode: 400 });

const plannedToolArguments = (name, args, request) => {
  const normalized = normalizeToolArguments(name, args);
  return (
    materialRequestPlanner.preserveSemanticMaterialArguments(name, normalized, request) ??
    preserveMaterialCreationArguments(name, normalized, request?.userPrompt, request?.history)
  );
};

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
    query: {
      page: args.page ?? 1,
      pageSize: args.pageSize ?? 8,
      limit: args.pageSize ?? 8,
      keyword: args.keyword || '',
      ...args,
      ...query,
    },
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
  let controllerData = body.data;
  if (modulePath === 'purchase/purchaseRequisitionController' && method === 'getRequisitions') {
    // The public requisition API keeps both detail aliases for its business pages.
    // Remove only identical aliases here, before masking can make different prices equal.
    const compactRequisition = (row) =>
      Array.isArray(row?.items) &&
      Array.isArray(row?.materials) &&
      isDeepStrictEqual(row.items, row.materials)
        ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'materials'))
        : row;
    controllerData = Array.isArray(controllerData)
      ? controllerData.map(compactRequisition)
      : controllerData && typeof controllerData === 'object'
        ? Object.fromEntries(
            Object.entries(controllerData).map(([key, value]) => [
              key,
              ['items', 'list'].includes(key) && Array.isArray(value)
                ? value.map(compactRequisition)
                : value,
            ])
          )
        : controllerData;
  }
  const queriedData = await desensitizeDataForUser(
    controllerData,
    request.user,
    'view',
    request.userPermissions
  );
  // The purchase endpoint historically exposes the same page as list and
  // items. Keep one copy so nested order lines do not double the model input.
  const data =
    modulePath === 'purchase/purchaseOrderController' &&
    method === 'getOrders' &&
    Array.isArray(queriedData?.list) &&
    Array.isArray(queriedData?.items)
      ? Object.fromEntries(Object.entries(queriedData).filter(([key]) => key !== 'items'))
      : queriedData;
  const pageData = body.pagination || body.data?.pagination || body.data;
  const pagination =
    pageData &&
    Number.isSafeInteger(Number(pageData.total)) &&
    Number(pageData.total) >= 0 &&
    Number.isSafeInteger(Number(pageData.page)) &&
    Number(pageData.page) > 0 &&
    Number.isSafeInteger(Number(pageData.pageSize)) &&
    Number(pageData.pageSize) > 0
      ? {
          total: Number(pageData.total),
          page: Number(pageData.page),
          pageSize: Number(pageData.pageSize),
          totalPages: Math.ceil(Number(pageData.total) / Number(pageData.pageSize)),
        }
      : body.pagination;
  const purchaseSummary = data?.overdueSummary;
  const note = purchaseSummary
    ? `按${purchaseSummary.asOfDate}核对；统计覆盖当前筛选和账号可见范围的全部匹配订单，明细仅展示第${pagination?.page ?? req.query.page}页。${purchaseSummary.criteria || ''}未设置交期的订单无法判断逾期，不能视为按期完成。`
    : `仅展示当前筛选下第${pagination?.page ?? req.query.page}页，汇总范围以返回数据为准`;
  return {
    success: true,
    data,
    pagination,
    note,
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

const readTool = (description, permission, modulePath, method, query, toolType, filters = {}) => ({
  description,
  permissions: [permission],
  fields: { ...keywordFields, ...filters },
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
  prepare_material_creation: {
    description:
      '先理解当前新增物料需求并读取真实参考候选，不执行写入。支持口语、型号后缀/片段变更、五类物料和三种来源；调用后根据真实候选继续create_material或clone_material_and_bom。只问流程、查资料、引用失败或取消任务不调用。',
    permissions: ['basedata:materials:create'],
    fields: materialRequestPlanner.fields,
    required: ['instructionEvidence', 'specs', 'bomAction', 'searchKeywords'],
    execute: materialRequestPlanner.prepareMaterialCreation,
  },
  query_product_bom_details: {
    description:
      '读取物料当前启用的BOM明细，支持成品、半成品和零部件的BOM，包含未审核草稿；默认最新版本，也可按BOM编号读取。返回真实行编码、原数量和基数，不展开或累计子BOM',
    permissions: ['basedata:boms:view'],
    fields: {
      productKeyword: textField('准确物料编码或唯一完整型号，后续修改沿用当前会话中的目标物料'),
      bomId: { type: 'integer', minimum: 1, description: '可选BOM编号，必须属于目标物料且启用' },
      targetMaterialKeyword: textField(
        '可选子物料编码、名称或规格过滤词；省略则读取当前页全部明细'
      ),
      ...paginationFields,
      pageSize: {
        ...paginationFields.pageSize,
        default: 100,
        description: '每页条数，默认100条，上限100条；有后续页时可继续查询',
      },
    },
    required: ['productKeyword'],
    execute: queryBomDetails,
  },
  query_product_bom_material: {
    description: '查询已审核 BOM 单台累计用量；查看或修改未审核草稿请使用query_product_bom_details',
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
    '查询库存，支持页码、仓库和库存状态；明确物料编码使用materialCode精确查询，keyword用于名称、规格或编码片段搜索；默认第一页',
    'inventory:stock:view',
    'inventory/inventoryStockController',
    'getStockList',
    (args) => ({ search: args.materialCode ? '' : args.keyword || '' }),
    undefined,
    {
      ...dateFields,
      materialCode: textField('准确完整物料编码；只查询该编码，不包含编码前缀相同的其他物料'),
      stockStatus: { type: 'string', enum: ['normal', 'low', 'zero', 'negative'] },
      locationId: { type: 'integer', minimum: 1 },
    }
  ),
  query_production_tasks: readTool(
    '查询当前权限内生产任务',
    'production:tasks:view',
    'production/taskController',
    'getProductionTasks',
    undefined,
    undefined,
    listFilterFields
  ),
  query_production_plans: readTool(
    '查询当前权限内生产计划',
    'production:plans:view',
    'production/planController',
    'getProductionPlans',
    undefined,
    undefined,
    listFilterFields
  ),
  query_production_reporting: {
    ...readTool(
      '按单号、操作工或任务 ID 和日期查询报工，支持页码；默认第一页',
      'production:reports:view',
      'production/reportController',
      'getReportDetail'
    ),
    fields: {
      ...keywordFields,
      ...dateFields,
      operator: textField('操作工姓名'),
      taskId: { type: 'integer', minimum: 1 },
    },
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
    'equipment_list',
    { status: textField('设备运行状态') }
  ),
  query_sales_orders: readTool(
    '查询销售订单，支持页码、状态和日期；默认第一页',
    'sales:orders:view',
    'sales/salesOrderController',
    'getSalesOrders',
    (args) => ({ search: args.keyword || '' }),
    'sales_orders',
    listFilterFields
  ),
  query_purchase_orders: readTool(
    '查询采购订单和逾期未完成情况，支持分页、供应商、状态与下单日期。overdue=true只展示交期早于截止日且未完成/未取消的订单；统计覆盖全部匹配范围，默认返回轻量订单摘要。',
    'purchase:orders:view',
    'purchase/purchaseOrderController',
    'getOrders',
    (args) => (args.includeItems === true ? {} : { view: 'summary' }),
    'purchase_orders',
    {
      ...listFilterFields,
      status: textField(
        '采购状态代码，如approved、partial_received、completed、cancelled；逾期不是状态代码，使用overdue字段'
      ),
      supplierId: { type: 'integer', minimum: 1, description: '可选供应商ID' },
      overdue: {
        type: 'boolean',
        description: 'true只查逾期未完成订单；省略或false查询全部并返回逾期统计',
      },
      asOfDate: {
        type: 'string',
        format: 'date',
        maxLength: 10,
        description: '逾期核对截止日 YYYY-MM-DD；未指定时省略，由服务按当前业务日期计算',
      },
      includeItems: {
        type: 'boolean',
        description: '仅明确查看订单内物料明细时设true，并按准确订单号缩小范围；默认轻量订单摘要',
      },
    }
  ),
  query_purchase_requisitions: readTool(
    '查询采购申请及每张单据的完整items明细（含真实明细行ID、物料、数量、已采购量、备注、已维护估价和当前物料供应商），支持页码、状态和日期；默认第一页。查看某张申请或刚创建草稿的完整明细时，keyword使用准确申请单号；返回的items已包含整单所有明细，不必再按其中物料编码扩大查询。估价未维护为null，受价格权限控制；分页仅分申请单，不拆分单内明细',
    'purchase:requisitions:view',
    'purchase/purchaseRequisitionController',
    'getRequisitions',
    undefined,
    'purchase_requisitions',
    listFilterFields
  ),
  query_purchase_receipts: readTool(
    '按收料单号、状态和日期查询，支持页码；默认第一页',
    'purchase:receipts:view',
    'purchase/purchaseReceiptController',
    'getReceipts',
    (args) => ({ receiptNo: args.keyword || '' }),
    'purchase_receipts',
    listFilterFields
  ),
  query_quality_records: readTool(
    '查询当前权限内来料检验',
    'quality:inspections:view',
    'quality/inspectionController',
    'getIncomingInspections',
    undefined,
    undefined,
    listFilterFields
  ),
  query_quality_inspections: {
    description: '查询来料、过程或最终检验',
    permissions: ['quality:inspections:view'],
    fields: {
      ...keywordFields,
      ...listFilterFields,
      type: { type: 'string', enum: ['incoming', 'process', 'final'] },
    },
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
    '查询不合格品处置，支持页码、状态和日期；默认第一页',
    'quality:nonconforming:view',
    'quality/nonconformingProductController',
    'getList',
    undefined,
    undefined,
    listFilterFields
  ),
  query_finance_overview: {
    description: '查询应收应付当前页，支持页码、状态和日期；不得将局部结果称为全公司总额',
    permissions: ['finance:ar:view', 'finance:ap:view'],
    fields: { ...keywordFields, ...listFilterFields },
    execute: async (args, req) => {
      const receivables = await readController('finance/arController', 'getInvoices', args, req);
      if (!receivables.success) return receivables;
      const payables = await readController('finance/apController', 'getInvoices', args, req);
      if (!payables.success) return payables;
      return {
        success: true,
        type: 'finance_overview',
        data: { receivables, payables },
        note: `应收和应付分别展示当前筛选下第${args.page ?? 1}页，汇总范围以返回数据为准`,
      };
    },
  },
  system_navigation: {
    description: '提供已有业务页面入口',
    permissions: [],
    fields: { pageName: { type: 'string', enum: Object.keys(PAGES) } },
    required: ['pageName'],
    execute: (args, req) =>
      navigation(args.pageName, req, isBusinessMutationCommand(req.req?.userPrompt)),
  },
  clone_material_and_bom: {
    mutation: true,
    description:
      '创建物料并复制完整BOM草稿，支持成品、半成品和需要BOM的零部件；用户明确要求复制BOM时使用。普通建档由后台根据真实物料类型和BOM资料统一选择流程，不因自制或外协就强制复制BOM；纯型号米数按真实参考资料推导',
    permissions: ['basedata:boms:create', 'basedata:materials:create'],
    fields: {
      ...materialClassificationFields,
      newSpecs: textField('新型号规格，如 HRF-M5B-5M HD01 或 HRF-HD6P2LYBH26 YA'),
      unitName: textField('仅用户明确要求时修改新物料计量单位；未指定时继承真实参考单位'),
      safetyStock: {
        type: 'number',
        minimum: 0,
        maximum: 1000000000,
        description: '仅用户明确要求时设置新物料安全库存；未指定时继承参考',
      },
      sourceProductKeyword: textField(
        '可选参考母件编码或完整型号；未指定时按新型号自动匹配同系列已审核BOM母件'
      ),
      newCode: textField('仅用户明确指定时填写目标物料编码；否则省略，由数据库沿母件编码前缀顺延'),
      newName: textField('可选的新物料名称；未提供时继承源物料名称'),
      customMaterialKeyword: textField(
        '可选明确指定绝对单台用量的子物料关键字，如 电缆、线 或 电缆线'
      ),
      customQuantity: {
        type: 'number',
        description:
          '仅用户明确要求子物料的绝对单台用量时填写；型号中的米数由后台按参考BOM和同系列可信资料推导，纯型号请求省略此字段',
        minimum: 0.0001,
        maximum: 100000,
      },
      materialSourceType: {
        type: 'string',
        enum: ['external', 'internal', 'outsourced'],
        description:
          '仅用户明确指定时填写采购external、自制internal或外协outsourced；未明确时省略并核对真实参考来源，不能因没有BOM猜采购',
      },
      materialSource: textField('仅用户明确指定时填写基础资料中的物料来源名称或代码'),
    },
    required: ['newSpecs'],
    execute: mutations.cloneMaterialAndBom,
  },
  replace_bom_material: {
    mutation: true,
    description:
      '替换物料当前BOM（可为未审核草稿）中的子件，支持成品、半成品和零部件BOM。多个原子件换为同一新子件时用oldMaterialKeywords一次原子替换；支持穿透参考，保留用量和工程行信息',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('待修改的准确物料编码或唯一完整规格型号'),
      bomId: {
        type: 'integer',
        minimum: 1,
        description: '可选目标BOM编号；已查明细时填写返回的bomId，确保修改同一版本',
      },
      oldMaterialKeyword: textField(
        '单个原零部件编码、名称或规格关键词；多个原子件时改用oldMaterialKeywords'
      ),
      oldMaterialKeywords: {
        type: 'array',
        description:
          '需一起替换的多个原子件编码或唯一名称，例如["踏板嫩黄","踏板嫩蓝"]；优先使用BOM查询返回的真实编码',
        items: { ...textField('一个原子件编码或唯一名称'), minLength: 1 },
        minItems: 1,
        maxItems: 20,
        uniqueItems: true,
      },
      allOccurrences: {
        type: 'boolean',
        description:
          '用户要求所列原编码在当前BOM的全部位置都替换时设为true；仅支持精确物料编码，分别保留各位置、备注和用量。默认要求唯一原明细',
      },
      newMaterialKeyword: textField(
        '替换后的新零部件编码、名称或规格（若已提供 referenceProductKeyword 则填所需零部件类型，如 微动）'
      ),
      referenceProductKeyword: textField(
        '可选参考来源成品型号或物料编码（如“HRF-M5Y”，当用户说“换成和XXX里面一样”时填入该型号，系统将穿透其全阶BOM提取该零件）'
      ),
      quantity: {
        type: 'number',
        description:
          '可选指定每个原子件替换后的单台用量；用户未要求改用量时省略，保留各原用量和基数，总用量不变',
        minimum: 0.0001,
        maximum: 100000,
      },
    },
    required: ['productKeyword', 'newMaterialKeyword'],
    requiredOneOf: ['oldMaterialKeyword', 'oldMaterialKeywords'],
    execute: mutations.replaceBomMaterial,
  },
  delete_bom_material: {
    mutation: true,
    description: '从已有物料BOM中删除或移除指定子物料，支持成品、半成品和零部件BOM',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('准确物料编码或唯一完整规格型号'),
      bomId: {
        type: 'integer',
        minimum: 1,
        description: '可选目标BOM编号，必须属于目标物料且启用；省略选择最新启用版本',
      },
      materialKeyword: textField('需从 BOM 中删除移除的子物料编码、名称或规格，例如 踏板嫩蓝'),
    },
    required: ['productKeyword', 'materialKeyword'],
    execute: mutations.deleteBomMaterial,
  },
  update_bom_material_quantity: {
    mutation: true,
    description:
      '调整已有物料BOM中某项子物料的单台用量，支持成品、半成品和零部件BOM；用量0等同移除该子件',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('准确物料编码或唯一完整规格型号'),
      bomId: {
        type: 'integer',
        minimum: 1,
        description: '可选目标BOM编号，必须属于目标物料且启用；省略选择最新启用版本',
      },
      materialKeyword: textField('需修改的子物料编码、名称或规格'),
      newQuantity: {
        type: 'number',
        description: '目标单台用量，由业务工具保持原基数并换算保存；0表示移除该子件',
        minimum: 0,
        maximum: 100000,
      },
    },
    required: ['productKeyword', 'materialKeyword', 'newQuantity'],
    execute: mutations.updateBomMaterialQuantity,
  },
  create_material: {
    mutation: true,
    description:
      '通用物料建档，支持成品、半成品、零部件、原材料、包装物以及采购、自制、外协来源。后台从真实参考继承类型与分类，不要求零部件必须采购或必须有BOM。明确只建档时不复制BOM；明确复制BOM用clone_material_and_bom；向已有BOM添加现有零件用add_bom_material',
    permissions: ['basedata:materials:create'],
    fields: {
      ...materialClassificationFields,
      name: {
        ...textField('可选物料名称；未提供时从唯一精确基础型号或指定参考物料继承'),
        maxLength: 100,
      },
      specs: textField('规格型号，例如 HRF-M5B-5M HD01'),
      code: {
        ...textField(
          '仅用户明确指定时填写物料编码；否则省略，由数据库按分类前缀加三位序号或系统编码规则生成'
        ),
        maxLength: 50,
      },
      referenceMaterialKeyword: textField(
        '可选参考物料的唯一编码或完整型号；继承名称、分类、单位、来源、仓库及已维护的档案属性，不复制库存余额和BOM'
      ),
      unitName: textField('可选计量单位，如 个、台、米、张、套'),
      safetyStock: { type: 'number', minimum: 0, maximum: 99999999999 },
      materialSourceType: {
        type: 'string',
        enum: ['external', 'internal', 'outsourced'],
        description:
          '仅用户明确指定来源时填写：采购external、自制internal、外协outsourced；未指定时省略，从真实参考主数据继承。不能因没有BOM填external',
      },
      materialSource: textField('仅用户明确指定时填写基础资料中的物料来源名称或代码'),
    },
    required: ['specs'],
    execute: mutations.createMaterial,
  },
  add_bom_material: {
    mutation: true,
    description:
      '向已有物料BOM添加一个现有子物料，支持成品、半成品和零部件BOM；已有同一子件时按真实明细合并用量。建立新零件档案使用create_material',
    permissions: ['basedata:boms:update'],
    fields: {
      productKeyword: textField('准确目标物料编码或唯一完整规格型号'),
      bomId: {
        type: 'integer',
        minimum: 1,
        description: '可选目标BOM编号，必须属于目标物料且启用；省略选择最新启用版本',
      },
      materialKeyword: textField('需添加的新零部件编码、名称或规格，例如 标示条 或 3002018010'),
      quantity: {
        type: 'number',
        description: '本次新增的单台用量；该子件已存在时累加，缺省为1',
        minimum: 0.0001,
        maximum: 100000,
      },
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
      quantity: { type: 'number', minimum: 0.01, maximum: 1000000, multipleOf: 0.01 },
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
  if (
    tool.requiredOneOf &&
    (tool.requiredOneOf.filter((key) => Object.hasOwn(args, key)).length !== 1 ||
      !tool.requiredOneOf.some((key) =>
        Array.isArray(args[key])
          ? args[key].length > 0
          : typeof args[key] === 'string' && args[key].trim()
      ))
  )
    return false;
  if (args.startDate && args.endDate && args.startDate > args.endDate) return false;
  return Object.entries(args).every(([key, value]) => {
    const field = tool.fields[key];
    if (!field) return false;
    if (field.enum) return field.enum.includes(value);
    if (field.type === 'boolean') return typeof value === 'boolean';
    if (field.type === 'array') {
      return (
        Array.isArray(value) &&
        (field.minItems === undefined || value.length >= field.minItems) &&
        (field.maxItems === undefined || value.length <= field.maxItems) &&
        (!field.uniqueItems || new Set(value).size === value.length) &&
        field.items?.type === 'string' &&
        value.every(
          (item) => typeof item === 'string' && item.trim() && item.length <= field.items.maxLength
        )
      );
    }
    if (field.type === 'string') {
      if (typeof value !== 'string' || value.length > field.maxLength) return false;
      if (field.format === 'date') {
        if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
        const date = new Date(`${value}T00:00:00.000Z`);
        return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
      }
      return true;
    }
    return (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      (field.type !== 'integer' || Number.isSafeInteger(value)) &&
      (field.multipleOf === undefined ||
        Math.abs(value / field.multipleOf - Math.round(value / field.multipleOf)) < 0.000001) &&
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

function hasUnexpectedSummaryToolPlan(response) {
  if (response?.toolCalls?.length) return true;
  const content = response?.content;
  if (typeof content !== 'string') return false;
  const isDirective = (value) => {
    if (Array.isArray(value)) return value.some(isDirective);
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value.tool_calls) && value.tool_calls.length) return true;
    if (value.function_call && typeof value.function_call === 'object') return true;
    if (value.type === 'function' && value.function && typeof value.function === 'object')
      return true;
    const hasArguments = Object.hasOwn(value, 'arguments') || Object.hasOwn(value, 'args');
    return (
      hasArguments &&
      (typeof value.tool === 'string' ||
        (typeof value.name === 'string' && Object.hasOwn(TOOLS, value.name)))
    );
  };
  try {
    return isDirective(JSON.parse(content.trim()));
  } catch {
    // A natural response or a Markdown block is not a standalone JSON value.
  }
  let foundDirective = false;
  const outsideJson = content.replace(/```(?:json)?\s*([\s\S]*?)```/giu, (block, raw) => {
    try {
      if (isDirective(JSON.parse(raw.trim()))) foundDirective = true;
      // Business JSON may contain literal protocol examples in record fields.
      return '';
    } catch {
      return block;
    }
  });
  return (
    foundDirective ||
    /<[|｜]\s*DSML[|｜]|<\/?(?:tool_call|function_call|invoke|parameter)\b/iu.test(outsideJson)
  );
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

function requestedMutations(prompt, history) {
  const creationChoices = getMaterialCreationToolChoices(
    getMaterialCreationIntent(prompt, history)
  );
  return [...MUTATION_TOOLS].filter((name) => {
    if (!isExplicitMutationRequest(prompt, name, history)) return false;
    if (['clone_material_and_bom', 'create_material'].includes(name))
      return creationChoices.includes(name);
    return true;
  });
}

function toolDefinition(name) {
  const tool = TOOLS[name];
  return {
    type: 'function',
    function: {
      name,
      description: tool.description,
      parameters: {
        type: 'object',
        properties: tool.fields,
        required: tool.required || [],
        ...(tool.requiredOneOf
          ? { oneOf: tool.requiredOneOf.map((key) => ({ required: [key] })) }
          : {}),
        additionalProperties: false,
      },
    },
  };
}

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
  results = results?.filter((entry) => entry.tool !== 'prepare_material_creation');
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
      if (data.specificationReview?.message && !markdown.includes(data.specificationReview.message))
        markdown += `${data.specificationReview.message}\n\n`;
      if (data.bomDependencyReview?.message && !markdown.includes(data.bomDependencyReview.message))
        markdown += `${data.bomDependencyReview.message}\n\n`;
      if (data.oldQuantity !== undefined)
        markdown += `子物料：${data.materialCode} · ${data.materialName}，单台用量 ${data.oldQuantity} → ${data.newQuantity} ${data.unit || ''}。\n\n`;
      if (Array.isArray(data.oldMaterials) && data.oldMaterials.length > 1 && data.newMaterial)
        markdown += `替换：${data.oldMaterials.map((material) => `${material.code} · ${material.name}`).join('、')} → ${data.newMaterial.code} · ${data.newMaterial.name}，替换后总单台用量 ${data.finalQuantity} ${data.newMaterial.unit || ''}。\n\n`;
      else if (data.oldMaterial && data.newMaterial)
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
      let md = `### 原料实时库存汇总\n\n本页返回 **${items.length}** 条库存记录：\n\n`;
      md += `| 物料编码 | 物料名称 | 规格型号 | 当前库存 | 单位 |\n`;
      md += `| :--- | :--- | :--- | :--- | :--- |\n`;
      for (const m of items.slice(0, 12)) {
        md += `| ${m.materialCode || m.code || '-'} | ${m.materialName || m.name || '-'} | ${m.specification || m.specs || '-'} | ${m.quantity ?? m.stockQuantity ?? m.stockQty ?? 0} | ${m.unitName || m.unit || '件'} |\n`;
      }
      parts.push(md);
    } else if (tool === 'query_product_bom_details') {
      const d = result?.data || {};
      const bomItems = d.items || [];
      const approval = d.approvalStatus === 'approved' ? '已审核' : '草稿待审核';
      let md = `### BOM 明细查询\n\n`;
      md += `**成品**：${d.product?.code || '-'} · ${d.product?.name || '-'}（${d.product?.specs || '-'}）\n\n`;
      md += `BOM **${d.bomId || '-'}** · ${d.version || '-'} · **${approval}**。共 ${d.totalItems ?? bomItems.length} 项，本页 ${bomItems.length} 项。\n\n`;
      if (bomItems.length) {
        md +=
          '| 子件编码 | 物料名称 | 规格型号 | 单台用量 | 单位 |\n| :--- | :--- | :--- | :---: | :---: |\n';
        for (const item of bomItems.slice(0, 12)) {
          md += `| ${item.materialCode || '-'} | ${item.materialName || '-'} | ${item.specs || '-'} | ${item.unitQuantity ?? '-'} | ${item.unit || '-'} |\n`;
        }
        if (bomItems.length > 12) md += '\n完整本页明细见查询回执。\n';
      }
      if (d.hasMore) md += `\n当前第 ${d.page} / ${d.totalPages} 页，还有后续明细。\n`;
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
    } else if (tool === 'query_purchase_orders') {
      const data = result?.data || {};
      const statistics = data.statistics || {};
      const summary = data.overdueSummary || {};
      const total = result.pagination?.total ?? data.total ?? items.length;
      const cell = (value) =>
        String(value ?? '-')
          .replace(/\|/g, '\\|')
          .replace(/\r?\n/g, ' ');
      let md = `### 采购订单${summary.filteredToOverdue ? '逾期核对' : '查询结果'}\n\n`;
      if (summary.asOfDate) md += `核对日期：${summary.asOfDate}。\n\n`;
      if (Number.isSafeInteger(statistics.overdueCount)) {
        md += `当前筛选和账号可见范围内，逾期未完成订单 **${statistics.overdueCount}** 张`;
        if (Number.isSafeInteger(statistics.pendingDeliveryOverdueCount)) {
          md += `；其中未交足 **${statistics.pendingDeliveryOverdueCount}** 张`;
        }
        if (Number.isSafeInteger(statistics.receivedButOpenOverdueCount)) {
          md += `，已交足、待检验或入库结案 **${statistics.receivedButOpenOverdueCount}** 张`;
        }
        md += '。\n\n';
        if (statistics.unknownFulfillmentOverdueCount > 0) {
          md += `另有 **${statistics.unknownFulfillmentOverdueCount}** 张逾期订单缺少有效明细，交付情况无法判断。\n\n`;
        }
        const missingDates =
          statistics.openMissingDeliveryDateCount ?? statistics.missingDeliveryDateCount;
        if (missingDates > 0) {
          md += `还有 **${missingDates}** 张未完成订单未设置交期，无法判断是否逾期。\n\n`;
        }
      }
      md += `本次列表匹配 **${total}** 张，当前页返回 **${items.length}** 张。\n\n`;
      if (items.length) {
        md += '| 订单号 | 供应商 | 交期 | 逾期天数 | 交付情况 | 状态 |\n';
        md += '| :--- | :--- | :--- | ---: | :--- | :--- |\n';
        const stages = {
          pending_delivery: '未交足',
          received_but_open: '已交足，待检验或入库结案',
          no_items: '缺少明细，交付情况待核对',
          invalid_items: '明细数量异常，交付情况待核对',
          completed: '已完成',
          cancelled: '已取消',
          awaiting_delivery: '未交足',
          awaiting_completion: '已交足，待结案',
          unknown: '缺少有效明细',
        };
        for (const order of items.slice(0, 12)) {
          const stage =
            stages[order.fulfillmentStage] || order.fulfillmentStage || '请查看订单明细';
          md += `| ${cell(order.orderNo || order.orderNumber)} | ${cell(order.supplierName)} | ${cell(order.expectedDeliveryDate || order.deliveryDate || '未设置')} | ${cell(order.overdueDays ?? '-')} | ${cell(stage)} | ${cell(getStatusLabel(order.status))} |\n`;
        }
        if (items.length > 12) md += '\n表格仅预览当前页前12张，完整当前页见查询回执。\n';
      } else {
        md +=
          total > 0
            ? '当前页没有记录，可返回前面的有效页查看明细。'
            : '当前列表没有符合筛选条件的订单。';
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
          row.ncpNo ||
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

  const notes = [
    ...new Set(
      results.filter(({ result }) => result.success && result.note).map(({ result }) => result.note)
    ),
  ];
  return [...parts, ...notes.map((note) => `> ${note}`)].join('\n\n');
}

const READ_AUDIT_TABLES = Object.freeze({
  prepare_material_creation: 'materials',
  query_product_bom_details: 'bom_masters',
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
    name === 'query_product_bom_details'
      ? [data.bomId]
      : name === 'query_material_where_used'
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

function executionEntry(tool, args, result) {
  const actual = result && normalizedMutationResults.get(result);
  return { tool: actual?.tool || tool, args: actual?.args || args, result };
}

function executionEnvelope(results) {
  results = results.filter((entry) => entry.tool !== 'prepare_material_creation');
  if (!results.length) return { toolUsed: null, toolArgs: null, toolResult: null };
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
    const aborted = () => finish(reject, requestAbortError(signal.reason));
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
  static async continueSemanticMaterialCreation({
    initial,
    messages,
    calls,
    results,
    executionReq,
    requestId,
    deadline,
    signal,
    progress,
  }) {
    const planningMessages = [
      ...messages,
      {
        role: 'assistant',
        content: cleanAgentReply(initial.content) || null,
        tool_calls: [...calls],
      },
      ...results.map((entry, index) => ({
        role: 'tool',
        tool_call_id: calls[index].id,
        content: JSON.stringify(entry.result),
      })),
    ];
    let clarification = '';
    for (let round = 0; round < 6; round += 1) {
      if (signal.aborted) throw signal.reason;
      if (
        deadline - Date.now() <= MATERIAL_CREATION_WRITE_BUDGET_MS ||
        results.length >= MAX_SEMANTIC_MATERIAL_TOOL_CALLS
      )
        break;
      const permissions = await PermissionService.getUserPermissions(executionReq.user.id, true);
      const targets = materialRequestPlanner.getSemanticMaterialTargets(executionReq);
      const unprepared = materialRequestPlanner.getUnpreparedSemanticSpecs(executionReq);
      const names = [
        'prepare_material_creation',
        'create_material',
        'clone_material_and_bom',
        'query_materials',
        'query_product_bom_details',
      ].filter(
        (name) =>
          PermissionUtils.hasAllPermissions(permissions, TOOLS[name].permissions) &&
          (!MUTATION_TOOLS.has(name) ||
            targets.some(
              (target) =>
                !target.requiresCategoryChoice &&
                (target.bomAction === 'auto' ||
                  name ===
                    (target.bomAction === 'copy' ? 'clone_material_and_bom' : 'create_material'))
            ))
      );
      if (!PermissionUtils.hasAllPermissions(permissions, TOOLS.create_material.permissions))
        return { ...executionEnvelope(results), reply: '当前账号没有物料建档权限，未执行新增。' };
      let response;
      try {
        response = await UnifiedAIClient.createChatCompletion({
          serviceName: 'ERP Agent material understanding',
          requestId,
          messages: [
            ...planningMessages,
            {
              role: 'system',
              content:
                '根据当前用户原话和已经返回的真实目录完成需求理解。服务端已核实的需求：' +
                JSON.stringify(targets) +
                '；本次尚未核验的型号：' +
                JSON.stringify(unprepared) +
                '。\n' +
                'prepare_material_creation只查询，不表示完成。根据候选名称、真实主档类型、完整分类路径、来源、型号以及BOM选择唯一业务参考，然后实际调用create_material或clone_material_and_bom。不能按编码首位或分类祖先名称判类型，不选列表首项，不丢失口语明确指定的字段。新型号以已核实specs为准，不能退回母型号。没有指定的新编码由数据库发号。\n' +
                '分类沿用参考时继承参考真实分类；用户在沿用后明确给出分类名称或编码时仍是指定目标分类，不能忽略。指定分类与参考分类不同不代表参考不能用于继承其它属性；目标分类必须由真实目录核验，无法唯一对应时只澄清分类。补答给出的分类编码不能误作物料参考编码。\n' +
                '批量请求中每个新型号分别调用prepare_material_creation核验，再逐项建档；已返回成功回执的型号不能再准备或重复创建，不遗漏其他型号。\n' +
                '用户只建档或BOM以后维护时用create_material；明确要求复制BOM时用clone_material_and_bom，任意类型均支持。普通零件/原料/包装物独立建档，普通成品/半成品由后台核对真实参考BOM。若同型号不同用途仍无法唯一选择，简洁说明需要区分的真实候选；只问缺少的业务信息，不增加执行确认。不要将查不到BOM猜成采购，也不要要求补非必填字段。\n' +
                '上一步仅需求字段或检索条件校验失败且没有写操作时，可重新调用prepare_material_creation纠正理解。已失败、已完成或结果未知的写操作不能重试新增。最终只依据真实业务回执说明成功；停用子件保留到可信待审核草稿并说明审核前处理。',
            },
          ],
          tools: names.map(toolDefinition),
          temperature: 0.1,
          parallelToolCalls: targets.length > 1,
          timeoutMs: Math.min(30000, deadline - Date.now() - MATERIAL_CREATION_WRITE_BUDGET_MS),
          retries: 0,
          deadline,
          signal,
        });
      } catch (error) {
        if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
        logger.warn('AI物料需求理解未完成', { requestId, code: error.code });
        break;
      }
      const nextCalls = Array.isArray(response.toolCalls) ? response.toolCalls : [];
      if (!nextCalls.length) {
        const cleaned = cleanAgentReply(response.content, false);
        if (!hasUnverifiedBusinessWrite(cleaned)) clarification = cleaned;
        break;
      }
      if (
        nextCalls.some((call) => !names.includes(call?.function?.name)) ||
        nextCalls.length > MAX_SEMANTIC_MATERIAL_TOOL_CALLS - results.length
      )
        break;
      planningMessages.push({
        role: 'assistant',
        content: cleanAgentReply(response.content) || null,
        tool_calls: nextCalls,
      });
      for (const call of nextCalls) {
        if (signal.aborted || Date.now() >= deadline)
          throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
        let args;
        let result;
        try {
          args = plannedToolArguments(
            call.function.name,
            JSON.parse(call.function.arguments),
            executionReq
          );
          result = await this.executeTool(call.function.name, args, executionReq);
        } catch (error) {
          if (signal.aborted) throw signal.reason;
          result = failure(error.message, error.code || 'VALIDATION_ERROR', {
            ...error.extra,
            executed: false,
          });
        }
        calls.push(call);
        results.push(executionEntry(call.function.name, args, result));
        if (progress) {
          progress.calls = calls;
          progress.activeMutation = null;
        }
        planningMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
        if (MUTATION_TOOLS.has(call.function.name) || result.operationId) {
          if (
            result.success === true &&
            (result.executed === true || result.type === 'mutation_preview')
          ) {
            materialRequestPlanner.completeSemanticMaterialTarget(executionReq, args);
            if (
              materialRequestPlanner.getSemanticMaterialTargets(executionReq).length ||
              materialRequestPlanner.getUnpreparedSemanticSpecs(executionReq).length
            )
              continue;
          }
          await recoverCloneReference({
            messages,
            calls,
            results,
            executionReq,
            requestId,
            deadline,
            signal,
            progress,
            executeTool: (name, input, request) => this.executeTool(name, input, request),
          });
          return {
            ...executionEnvelope(results),
            reply: await this.summarizeCommittedBusinessResults({
              messages,
              calls,
              results,
              requestId,
              deadline,
              signal,
            }),
          };
        }
      }
    }
    if (
      results.some(
        (entry) => entry.result.executed === true || entry.result.type === 'mutation_preview'
      )
    ) {
      const pending = [
        ...materialRequestPlanner
          .getSemanticMaterialTargets(executionReq)
          .map((target) => target.specs),
        ...materialRequestPlanner.getUnpreparedSemanticSpecs(executionReq),
      ];
      return {
        ...executionEnvelope(results),
        reply:
          (await this.summarizeCommittedBusinessResults({
            messages,
            calls,
            results,
            requestId,
            deadline,
            signal,
          })) + (pending.length ? '\n\n尚未完成的型号：' + pending.join('、') : ''),
      };
    }
    return {
      ...executionEnvelope(results),
      reply: clarification
        ? '尚未创建物料。\n\n' + clarification
        : '本次物料需求尚未完成核实，未创建物料或BOM草稿。',
      ...(materialRequestPlanner.pendingMaterialRequest(executionReq)
        ? { pendingMaterialRequest: materialRequestPlanner.pendingMaterialRequest(executionReq) }
        : {}),
    };
  }

  static async continueMaterialCreation({
    initial,
    messages,
    calls,
    results,
    executionReq,
    requestedMutationNames,
    requestedCreationTool,
    creationConstraints,
    requestId,
    deadline,
    signal,
    progress,
  }) {
    const requestedSpecs = creationConstraints.length === 1 ? creationConstraints[0].specs : null;
    const completeSingleTarget =
      typeof requestedSpecs === 'string' &&
      /[A-Za-z]/u.test(requestedSpecs) &&
      parseMaterialCreateIntent(`新增编码，型号 ${requestedSpecs}`)?.specs === requestedSpecs;
    const incomplete = () => ({
      ...executionEnvelope(results),
      reply: `${renderBusinessResultFallback(results)}\n\n${
        creationConstraints.length && (creationConstraints.length > 1 || completeSingleTarget)
          ? '尚未完成新增操作，未创建物料编码或BOM草稿。'
          : '尚未完成新增操作，请提供完整新型号；有指定参考时一并提供参考编码。'
      }`,
    });
    const completed = async () => {
      await recoverCloneReference({
        messages,
        calls,
        results,
        executionReq,
        requestId,
        deadline,
        signal,
        progress,
        executeTool: (name, args, request) => this.executeTool(name, args, request),
      });
      return {
        ...executionEnvelope(results),
        reply: await this.summarizeCommittedBusinessResults({
          messages,
          calls,
          results,
          requestId,
          deadline,
          signal,
        }),
      };
    };
    const readNames = [
      'query_materials',
      'query_product_bom_details',
      'query_product_bom_material',
    ];
    const alternativeCreation =
      requestedMutationNames.includes('clone_material_and_bom') &&
      requestedMutationNames.includes('create_material');
    const planningMessages = [
      ...messages,
      {
        role: 'assistant',
        content: cleanAgentReply(initial.content) || null,
        tool_calls: [...calls],
      },
      ...results.map((entry, index) => ({
        role: 'tool',
        tool_call_id: calls[index].id,
        content: JSON.stringify(entry.result),
      })),
    ];
    const reservedWrites = Math.max(1, creationConstraints.length);
    let phaseMutationNames = [];
    for (let round = 0; round < MAX_MATERIAL_PLANNING_ROUNDS; round += 1) {
      if (results.some(({ result }) => result.success !== true)) return incomplete();
      if (signal.aborted) throw signal.reason;
      if (deadline - Date.now() <= 500 || results.length >= MAX_MATERIAL_TOOL_CALLS)
        return incomplete();
      const permissions = await PermissionService.getUserPermissions(executionReq.user.id, true);
      if (signal.aborted) throw signal.reason;
      phaseMutationNames = requestedMutationNames.filter((name) =>
        PermissionUtils.hasAllPermissions(permissions, TOOLS[name].permissions)
      );
      if (
        !phaseMutationNames.length ||
        (!alternativeCreation && phaseMutationNames.length !== requestedMutationNames.length)
      ) {
        results.push({
          tool: requestedCreationTool,
          args: null,
          result: failure('当前账号没有该新增操作所需的业务权限', 'FORBIDDEN', { executed: false }),
        });
        return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
      }
      const permittedReads = readNames.filter((name) =>
        PermissionUtils.hasAllPermissions(permissions, TOOLS[name].permissions)
      );
      const phaseNames = [...phaseMutationNames, ...permittedReads];
      const planningBudgetMs = deadline - Date.now() - MATERIAL_CREATION_WRITE_BUDGET_MS;
      if (planningBudgetMs <= 500) break;
      let continuation;
      try {
        continuation = await UnifiedAIClient.createChatCompletion({
          serviceName: 'ERP Agent material creation',
          requestId,
          messages: [
            ...planningMessages,
            {
              role: 'system',
              content:
                `当前用户明确要求新增，已经返回的查询仅供核验，尚未创建编码或BOM。完整用户字段必须保留：${JSON.stringify(creationConstraints)}。\n` +
                '请继续调用建档工具；确有必要时可继续查询真实物料或BOM资料，不能把仅查询作为完成。来源未知时让后台按真实主数据核实，不能因查不到BOM推断为采购，不能自行添加external来源或推算编码。没有指定参考时不得从近似查询列表任取首行。保留完整型号的空格、米数及全部字母后缀，不增加额外确认。只有真实必填信息缺失或参考歧义时才询问，按实际回执说明结果。',
            },
          ],
          tools: phaseNames.map(toolDefinition),
          temperature: 0.1,
          timeoutMs: Math.min(30000, planningBudgetMs),
          retries: 0,
          deadline,
          signal,
        });
      } catch (error) {
        if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
        logger.warn('AI物料新增规划未完成', { requestId, code: error.code });
        return incomplete();
      }
      if (signal.aborted) throw signal.reason;
      const nextCalls = Array.isArray(continuation?.toolCalls) ? continuation.toolCalls : [];
      if (!nextCalls.length) break;
      if (
        nextCalls.some((call) => !phaseNames.includes(call?.function?.name)) ||
        nextCalls.filter((call) => MUTATION_TOOLS.has(call.function.name)).length > reservedWrites
      )
        return incomplete();
      const onlyReads = nextCalls.every((call) => !MUTATION_TOOLS.has(call.function.name));
      if (nextCalls.length > MAX_MATERIAL_TOOL_CALLS - results.length) {
        if (onlyReads) break;
        return incomplete();
      }
      // Further model queries cannot consume the budget needed for the actual
      // request. The business resolver performs its own authoritative reads.
      if (onlyReads && results.length + nextCalls.length + reservedWrites > MAX_MATERIAL_TOOL_CALLS)
        break;
      planningMessages.push({
        role: 'assistant',
        content: cleanAgentReply(continuation.content) || null,
        tool_calls: nextCalls,
      });
      for (const call of nextCalls) {
        if (signal.aborted || Date.now() >= deadline)
          throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
        let args;
        let argumentFailure;
        try {
          args = plannedToolArguments(
            call.function.name,
            JSON.parse(call.function.arguments),
            executionReq
          );
        } catch (error) {
          args = null;
          if (error.code === 'MATERIAL_REQUEST_MISMATCH')
            argumentFailure = failure(error.message, error.code, { executed: false });
        }
        calls.push(call);
        if (progress) progress.calls = calls;
        const result =
          argumentFailure || (await this.executeTool(call.function.name, args, executionReq));
        const entry = executionEntry(call.function.name, args, result);
        results.push(entry);
        if (progress) progress.activeMutation = null;
        planningMessages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
        // A failed or unknown commit is never followed by another creation.
        if (MUTATION_TOOLS.has(call.function.name) || result.success !== true) {
          if (onlyReads) return incomplete();
          if (result.success !== true || reservedWrites === 1) return completed();
        }
      }
      if (!onlyReads) return completed();
    }
    if (
      !completeSingleTarget ||
      !results.some(({ tool, result }) => tool === 'query_materials' && result.success === true) ||
      results.some(
        ({ tool, result }) =>
          result.success !== true || MUTATION_TOOLS.has(tool) || result.operationId
      ) ||
      results.length >= MAX_MATERIAL_TOOL_CALLS ||
      signal.aborted ||
      deadline - Date.now() <= 500
    )
      return incomplete();
    const name = phaseMutationNames.includes(requestedCreationTool)
      ? requestedCreationTool
      : phaseMutationNames[0];
    if (!name) return incomplete();
    // Recover only the original, uniquely specified task after real reads and
    // model participation. No queried candidate becomes an implicit reference;
    // permissions, source resolution, transactions and durable operation IDs
    // remain enforced by the same business execution path as a model tool call.
    let args;
    let argumentFailure;
    try {
      args = plannedToolArguments(
        name,
        {
          [name === 'clone_material_and_bom' ? 'newSpecs' : 'specs']: creationConstraints[0].specs,
        },
        executionReq
      );
    } catch (error) {
      args = null;
      argumentFailure = failure(error.message, error.code || 'VALIDATION_ERROR', {
        executed: false,
      });
    }
    const call = {
      id: `material-creation-recovery-${requestId}-${calls.length}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    };
    calls.push(call);
    if (progress) progress.calls = calls;
    const result = argumentFailure || (await this.executeTool(name, args, executionReq));
    results.push(executionEntry(name, args, result));
    if (progress) progress.activeMutation = null;
    return completed();
  }

  static async finishUnsupportedBusinessChange({
    initial,
    messages,
    tools,
    calls,
    results,
    executionReq,
    requestId,
    deadline,
    signal,
    progress,
  }) {
    const envelope = () => (results.length ? executionEnvelope(results) : { toolUsed: null });
    const incomplete = (content = '') => ({
      ...envelope(),
      reply: `本次尚未执行业务操作。${
        results.some(({ result }) => result.success !== true)
          ? `\n\n${renderBusinessResultFallback(results)}`
          : content && !hasUnverifiedBusinessWrite(content) && !hasBusinessToolProtocol(content)
            ? `\n\n${cleanAgentReply(content, false)}`
            : '请在对应业务页面核对具体单据并办理。'
      }`,
    });
    const navigations = () =>
      results.filter(({ result }) => result.success === true && result.type === 'navigation');
    const completedNavigation = () => ({
      ...envelope(),
      reply: navigations()
        .map(({ result }) => `${result.message}。[前往${result.targetName}](${result.targetRoute})`)
        .join('\n\n'),
    });
    if (results.some(({ result }) => result.success !== true)) return incomplete();
    if (navigations().length) return completedNavigation();
    const navigationTool = tools.find((tool) => tool.function.name === 'system_navigation');
    if (!navigationTool || calls.length >= MAX_TOOL_CALLS || deadline - Date.now() <= 500)
      return incomplete();
    if (signal.aborted) throw signal.reason;

    let continuation;
    try {
      continuation = await UnifiedAIClient.createChatCompletion({
        serviceName: 'ERP Agent business navigation',
        requestId,
        messages: [
          ...messages,
          {
            role: 'assistant',
            content: cleanAgentReply(initial.content) || null,
            ...(calls.length ? { tool_calls: calls } : {}),
          },
          ...results.map((item, index) => ({
            role: 'tool',
            tool_call_id: calls[index].id,
            content: JSON.stringify(item.result),
          })),
          {
            role: 'system',
            content:
              '用户要求办理业务变更，当前没有该业务的可执行写工具，以上结果只证明已经读取数据，本次业务操作尚未执行。请按用户业务选择system_navigation提供已有页面入口，由工具核验访问权限；不增加额外AI确认，不宣称已经取消、关闭、提交或审核。没有相应入口或确实缺少必要业务信息时简要说明。',
          },
        ],
        tools: [navigationTool],
        temperature: 0.1,
        timeoutMs: Math.min(45000, deadline - Date.now()),
        retries: 2,
        deadline,
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      logger.warn('AI 业务页面导航规划未完成', { requestId, code: error.code });
      return incomplete();
    }
    const nextCalls = Array.isArray(continuation.toolCalls) ? continuation.toolCalls : [];
    if (!nextCalls.length) return incomplete(continuation.content);
    if (
      nextCalls.length > MAX_TOOL_CALLS - calls.length ||
      nextCalls.some((call) => call?.function?.name !== 'system_navigation')
    )
      return incomplete();
    if (progress) progress.calls = [...calls, ...nextCalls];
    for (const call of nextCalls) {
      if (signal.aborted || Date.now() >= deadline)
        throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
      let args;
      try {
        args = JSON.parse(call.function.arguments);
      } catch {
        args = null;
      }
      const result = await this.executeTool('system_navigation', args, executionReq);
      results.push({ tool: 'system_navigation', args, result });
    }
    if (results.some(({ result }) => result.success !== true)) return incomplete();
    return navigations().length ? completedNavigation() : incomplete();
  }

  static async summarizeCommittedBusinessResults({
    messages,
    calls,
    results,
    requestId,
    deadline,
    signal,
  }) {
    const writes = results.filter(({ tool }) => MUTATION_TOOLS.has(tool));
    const materialCreation = writes.some(({ tool }) =>
      ['clone_material_and_bom', 'create_material'].includes(tool)
    );
    const fallback = renderBusinessResultFallback(materialCreation ? writes : results);
    if (
      writes.some(
        ({ result }) => result.data?.bomDependencyReview?.requiresResolutionBeforeApproval === true
      )
    )
      return fallback;
    if (
      !writes.length ||
      calls.length !== results.length ||
      results.some(({ result }) => result?.success !== true) ||
      writes.some(
        ({ result }) =>
          result.executed !== true ||
          result.transactionCommitted === null ||
          result.transactionCommitted === false ||
          ['mutation_preview', 'mutation_pending'].includes(result.type)
      )
    )
      return fallback;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 500 || signal.aborted) return fallback;
    try {
      const final = await UnifiedAIClient.createChatCompletion({
        serviceName: 'ERP Agent summary',
        requestId,
        messages: [
          ...messages,
          {
            role: 'system',
            content:
              '本次工具执行已经结束。仅根据以下真实业务回执，用简洁自然的中文回答用户，不再规划、调用工具或要求重新执行。\n' +
              '总结阶段不提供工具不表示账号只有查询权限；不能把已经成功执行的本次业务描述为无写入权限或尚未执行。\n' +
              '物料编码、完整型号、参考母件、BOM编号、版本及明细数量必须使用回执原值，不能自行生成编码或改变结果。回执只有已执行的成功操作。\n' +
              '新增任务优先回答最终建档回执；中间查询只是核验资料，不先逐次罗列0条、2条等查询结果，不把新增任务写成查询已完成。\n' +
              'status=draft或approvalStatus=unapproved表示新BOM或请购单尚未审核；可以如实说已创建或已保存草稿，并说明业务审核后生效，不得宣称已审核、已生效或已投产。来源母件BOM已审核和历史回执可以正常描述，但不改变本次新草稿状态。\n' +
              '用户没有明确指定绝对子物料单台用量时，型号米数由后台按参考BOM与同系列可信资料推导；只解释回执中的实际用量和基数，不将型号米数直接写成单台用量。\n' +
              '回执含specificationReview时，原文保留其message，说明参考电气子件与目标规格仍需业务审核；不能将复制草稿说成已适配或已验证目标电压。\n' +
              '回执含bomDependencyReview时，原文保留其message，明确成品已建档、BOM仍为待审核草稿，历史停用子件须在审核前维护或替换；不能将其描述为已处理停用状态或可直接生产。\n' +
              '保留实际业务事实，避免重复原始JSON。最终只输出自然中文和必要的Markdown，不输出工具协议、指令、XML、JSON或Emoji。',
          },
          { role: 'assistant', content: null, tool_calls: calls },
          ...results.map((item, index) => ({
            role: 'tool',
            tool_call_id: calls[index].id,
            content: JSON.stringify(item.result),
          })),
        ],
        temperature: 0.1,
        timeoutMs: Math.min(45000, remainingMs),
        retries: 2,
        deadline,
        signal,
      });
      const reply = cleanAgentReply(final?.content);
      if (
        signal.aborted ||
        !reply ||
        final?.toolCalls?.length ||
        hasBusinessToolProtocol(final?.content) ||
        hasConflictingBusinessSummary(reply, results)
      )
        return fallback;
      const reviewText = (value) =>
        value
          .normalize('NFKC')
          .replace(/[^\p{L}\p{N}]/gu, '')
          .toUpperCase();
      const reviewNotes = writes
        .flatMap(({ result }) => [
          result.data?.specificationReview?.message,
          result.data?.bomDependencyReview?.message,
        ])
        .filter(
          (message) =>
            typeof message === 'string' &&
            message &&
            !reviewText(reply).includes(reviewText(message))
        );
      return reviewNotes.length ? `${reply}\n\n${[...new Set(reviewNotes)].join('\n\n')}` : reply;
    } catch (error) {
      try {
        logger.warn('AI Agent 业务总结未完成，返回原执行回执', {
          requestId,
          code: error.code,
        });
      } catch {
        // Logging cannot turn a committed operation into a failed response.
      }
      return fallback;
    }
  }

  static async runBomEditing({
    initial,
    messages,
    tools,
    executionReq,
    requestId,
    deadline,
    signal,
    progress,
  }) {
    const calls = [];
    const results = [];
    const conversation = [...messages];
    const availableNames = new Set(tools.map((tool) => tool.function.name));
    const bomPins = new Map();
    const bomPinKey = (value) =>
      typeof value === 'string' ? value.trim().normalize('NFKC').toLowerCase() : '';
    let response = initial;
    if (progress) {
      progress.calls = calls;
      progress.results = results;
    }
    const unfinished = (detail = '') => ({
      ...executionEnvelope(results),
      reply: `${results.length ? renderBusinessResultFallback(results) : '本次BOM操作尚未执行。'}\n\n${detail || '本次BOM变更尚未保存，请根据返回的信息继续。'}`,
    });
    while (calls.length < MAX_BOM_TOOL_CALLS) {
      if (signal.aborted || Date.now() >= deadline)
        throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
      const rawCalls = Array.isArray(response?.toolCalls) ? response.toolCalls : [];
      if (!rawCalls.length) {
        const reply = cleanAgentReply(response?.content, false);
        if (
          reply &&
          !hasUnverifiedBusinessWrite(reply) &&
          !hasBusinessToolProtocol(response?.content)
        )
          return { ...executionEnvelope(results), reply: `本次BOM变更尚未保存。${reply}` };
        return unfinished();
      }
      if (
        rawCalls.length > MAX_BOM_TOOL_CALLS - calls.length ||
        rawCalls.some(
          (call) =>
            typeof call?.function?.name !== 'string' || typeof call.function.arguments !== 'string'
        )
      )
        return unfinished('本次BOM操作规划未完成，请根据已有查询结果继续。');
      const batch = rawCalls.map((call, index) => ({
        id: `bom-step-${calls.length + index + 1}`,
        type: 'function',
        function: { name: call.function.name, arguments: call.function.arguments },
      }));
      if (progress) progress.calls = [...calls, ...batch];
      conversation.push({
        role: 'assistant',
        content: cleanAgentReply(response?.content) || null,
        tool_calls: batch,
      });
      const batchEntries = [];
      for (const call of batch) {
        if (signal.aborted || Date.now() >= deadline)
          throw signal.reason || requestAbortError({ code: 'AI_DEADLINE_EXCEEDED' });
        let args = null;
        let result;
        try {
          args = plannedToolArguments(
            call.function.name,
            JSON.parse(call.function.arguments),
            executionReq
          );
          if (
            BOM_EDIT_TOOLS.has(call.function.name) &&
            args &&
            typeof args === 'object' &&
            !Array.isArray(args) &&
            !Object.hasOwn(args, 'bomId')
          ) {
            const bomId = bomPins.get(bomPinKey(args.productKeyword));
            if (bomId !== undefined) args = { ...args, bomId };
          }
        } catch (error) {
          result = failure(
            error.message || '工具参数不符合要求',
            error.code || 'VALIDATION_ERROR',
            { executed: false }
          );
        }
        if (!result) {
          try {
            result = availableNames.has(call.function.name)
              ? await this.executeTool(call.function.name, args, executionReq)
              : failure('本次提问未提供这项业务工具，未执行操作', 'TOOL_NOT_AVAILABLE', {
                  executed: false,
                });
          } catch (error) {
            if (signal.aborted || ['ABORT_ERR', 'AI_DEADLINE_EXCEEDED'].includes(error?.code))
              throw error;
            const active = progress?.activeMutation;
            result = failure(
              error?.statusCode < 500 ? error.message : '业务工具暂时无法执行，请稍后继续',
              error?.code || 'TOOL_EXECUTION_FAILED',
              {
                executed: false,
                ...(error?.operationId || active?.operationId
                  ? {
                      operationId: error?.operationId || active.operationId,
                      transactionCommitted: null,
                    }
                  : {}),
              }
            );
          }
        }
        const entry = executionEntry(call.function.name, args, result);
        calls.push(call);
        results.push(entry);
        batchEntries.push(entry);
        if (call.function.name === 'query_product_bom_details') {
          const target = buildBomConversationContext([
            { role: 'assistant', toolUsed: call.function.name, toolResult: result },
          ]);
          if (target) {
            for (const keyword of [target.product.code, args?.productKeyword]) {
              const key = bomPinKey(keyword);
              if (key) bomPins.set(key, target.bomId);
            }
          }
        }
        conversation.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        if (progress) progress.activeMutation = null;
        if (
          MUTATION_TOOLS.has(call.function.name) &&
          (result.transactionCommitted === null ||
            ['mutation_pending', 'operation_recovery'].includes(result.type))
        ) {
          for (const pending of batch.slice(batchEntries.length)) {
            const skipped = {
              tool: pending.function.name,
              args: null,
              result: failure(
                '前一操作结果尚未确认，未执行后续操作',
                'PREVIOUS_OPERATION_UNKNOWN',
                { executed: false }
              ),
            };
            calls.push(pending);
            results.push(skipped);
            batchEntries.push(skipped);
          }
          break;
        }
      }
      // A committed batch is summarized from its actual writes. Earlier lookups
      // and rejected plans did not change the BOM and are not failed business receipts.
      const committed = batchEntries.some(
        ({ tool, result }) =>
          MUTATION_TOOLS.has(tool) &&
          (result.executed === true ||
            result.transactionCommitted === null ||
            ['mutation_preview', 'mutation_pending', 'operation_recovery'].includes(result.type))
      );
      if (committed) {
        const summaryIndices = batchEntries
          .map((entry, index) =>
            MUTATION_TOOLS.has(entry.tool) || entry.result.success !== true ? index : -1
          )
          .filter((index) => index >= 0);
        const writes = summaryIndices.map((index) => batchEntries[index]);
        const writeCalls = summaryIndices.map((index) => batch[index]);
        return {
          ...executionEnvelope(writes),
          reply: await this.summarizeCommittedBusinessResults({
            messages,
            calls: writeCalls,
            results: writes,
            requestId,
            deadline,
            signal,
          }),
        };
      }
      if (calls.length >= MAX_BOM_TOOL_CALLS || deadline - Date.now() <= 500) return unfinished();
      try {
        response = await UnifiedAIClient.createChatCompletion({
          serviceName: 'ERP Agent BOM planning',
          requestId,
          messages: [
            ...conversation,
            {
              role: 'system',
              content:
                '继续根据工具的真实结果理解用户当前的BOM变更，允许继续查询、筛选候选，再执行写工具。\n' +
                '刚创建或修改的BOM可能是未审核草稿，请用query_product_bom_details读取；NO_APPROVED_BOM只表示没有已审核版本，不表示不能编辑现有草稿。\n' +
                '已读取具体BOM明细时，把返回的bomId填入写工具以修改同一版本。\n' +
                '选用与原子件适用系列及单位一致的替换物料，候选不唯一时只询问所缺信息。多个原子件换为同一新子件时，在replace_bom_material的oldMaterialKeywords中列出所有原编码，一次执行；需要替换某编码全部工程位置时设allOccurrences=true；未要求改用量时省略quantity。\n' +
                '已经失败且未执行的工具计划可以根据返回原因修正；不得声称尚未执行的变更已完成，不增加额外确认步骤。',
            },
          ],
          tools,
          temperature: 0.1,
          timeoutMs: Math.min(45000, deadline - Date.now()),
          retries: 2,
          deadline,
          signal,
        });
      } catch (error) {
        if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
        logger.warn('AI BOM后续规划未完成', { requestId, code: error.code });
        return unfinished();
      }
    }
    return unfinished();
  }

  static async preparePurchaseShortage({
    userPrompt,
    calls,
    results,
    executionReq,
    deadline,
    signal,
    progress,
    reservedWrites,
  }) {
    const ensureActive = () => {
      if (signal.aborted || Date.now() >= deadline)
        throw (
          signal.reason ||
          Object.assign(new Error('AI处理已达到时间上限'), {
            code: 'AI_DEADLINE_EXCEEDED',
            statusCode: 503,
          })
        );
    };
    const rows = (result) => {
      const data = result?.data;
      const list = Array.isArray(data) ? data : data?.list || data?.items;
      return Array.isArray(list) ? list : [];
    };
    const read = async (name, args) => {
      ensureActive();
      // Reserve the requested writes within the same four-tool budget.
      if (results.length + reservedWrites >= MAX_TOOL_CALLS) return null;
      calls.push({
        id: `purchase-stock-verification-${calls.length}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      });
      if (progress) progress.calls = calls;
      const result = await this.executeTool(name, args, executionReq);
      const entry = { tool: name, args, result };
      results.push(entry);
      ensureActive();
      return entry;
    };
    const stockEntries = results.filter(({ tool }) => tool === 'query_inventory_stock');
    if (!stockEntries.length)
      return failure('尚未核实库存，未创建采购申请', 'INVENTORY_READ_REQUIRED');
    if (stockEntries.length !== 1)
      return failure(
        '按缺口请购需要唯一物料的完整库存，请分别提供完整编码及本次需求数量',
        'INVENTORY_TARGET_AMBIGUOUS'
      );
    let entry = stockEntries[0];
    const normalizedPrompt = userPrompt.normalize('NFKC');
    const mentions = (term) => {
      if (typeof term !== 'string' || !term.trim()) return false;
      const escaped = term
        .trim()
        .normalize('NFKC')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![A-Za-z0-9_./-])${escaped}(?![A-Za-z0-9_./-])`, 'u').test(
        normalizedPrompt
      );
    };
    if (
      !mentions(entry.args?.keyword) &&
      !rows(entry.result).some((row) => mentions(row.materialCode ?? row.code))
    )
      return failure(
        '库存查询对象没有对应原请求中的物料编码或型号，未创建采购申请，请指定唯一物料',
        'INVENTORY_TARGET_MISMATCH'
      );
    let facts = derivePurchaseShortageFacts(userPrompt, entry.result);
    const allLocations =
      /(?:全部|所有|整体|整體|全)(?:的)?(?:仓库|倉庫|库位|庫位|仓|倉|库存|庫存)|总库存|總庫存|跨仓|跨倉/u.test(
        normalizedPrompt
      );
    const requestedLocations = [
      ...normalizedPrompt.matchAll(
        /(?:仓库|倉庫|库位|庫位)\s*(?:ID|id|编号|編號|号|號)?\s*(?:为|為|是|[:：=])?\s*(\d+)(?!\d)/gu
      ),
    ].map((match) => Number(match[1]));
    const locationId = entry.args?.locationId;
    const explicitLocation =
      locationId &&
      !allLocations &&
      (requestedLocations.includes(locationId) ||
        rows(entry.result).some((row) => {
          if (Number(row.locationId) !== locationId || !mentions(row.locationName)) return false;
          const escaped = row.locationName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return !new RegExp(
            `(?:不要|别|別|不|无需|無需|排除|除了)[^，,。;；\\n]{0,12}${escaped}`,
            'u'
          ).test(normalizedPrompt);
        }));
    const hasStockFilter =
      ['stockStatus', 'startDate', 'endDate'].some((key) => entry.args?.[key] !== undefined) ||
      Boolean(locationId && !explicitLocation);
    if (facts.code === 'STOCK_PAGE_INCOMPLETE' || hasStockFilter) {
      const explicitCodes = [
        ...new Set(
          [
            ...userPrompt
              .normalize('NFKC')
              .matchAll(
                /(?:物料编码|物料編碼|编码|編碼|料号|料號)\s*(?:为|為|是|[:=])?\s*[“「『"']?([A-Za-z0-9][A-Za-z0-9_./-]*)/gu
              ),
          ].map((match) => match[1])
        ),
      ];
      const keyword = entry.args?.keyword?.trim();
      const code =
        explicitCodes.length === 1
          ? explicitCodes[0]
          : rows(entry.result).some((row) => (row.materialCode ?? row.code) === keyword)
            ? keyword
            : null;
      if (!code)
        return failure(
          '库存结果尚不完整或带有库存状态/日期筛选，无法唯一核实物料，未创建采购申请',
          'INVENTORY_RESULT_INCOMPLETE'
        );
      // Status and update-date filters cannot establish all current balances.
      const refreshed = await read('query_inventory_stock', {
        keyword: code,
        page: 1,
        pageSize: 100,
        ...(explicitLocation ? { locationId } : {}),
      });
      if (!refreshed)
        return failure(
          '库存补查将超过本次四项操作上限，未创建采购申请，请拆分请求',
          'INVENTORY_RESULT_INCOMPLETE'
        );
      entry = refreshed;
      if (!entry.result.success) return entry.result;
      facts = derivePurchaseShortageFacts(userPrompt, entry.result);
    }
    if (facts.code === 'INVENTORY_REFERENCE_REQUIRED') {
      const keyword = entry.args?.keyword?.trim();
      if (!keyword) return facts;
      const referenceEntry = await read('query_materials', {
        keyword,
        page: 1,
        pageSize: 100,
      });
      if (!referenceEntry)
        return failure(
          '零库存物料核验将超过本次四项操作上限，未创建采购申请，请拆分请求',
          'INVENTORY_REFERENCE_REQUIRED'
        );
      if (!referenceEntry.result.success) return referenceEntry.result;
      const referenceRows = rows(referenceEntry.result);
      const page = referenceEntry.result.pagination;
      if (
        page?.page !== 1 ||
        page.total !== referenceRows.length ||
        page.pageSize < referenceRows.length ||
        page.totalPages > 1
      )
        return failure(
          '物料主数据结果不完整，无法核实零库存对象，未创建采购申请',
          'INVENTORY_RESULT_INCOMPLETE'
        );
      const references = referenceRows.filter((row) => (row.materialCode ?? row.code) === keyword);
      if (references.length !== 1)
        return failure(
          '未找到唯一且完全匹配的物料编码，不能将任意型号或前缀当作零库存请购',
          'INVENTORY_TARGET_MISMATCH'
        );
      facts = derivePurchaseShortageFacts(userPrompt, entry.result, {
        queryKeyword: keyword,
        referenceMaterial: references[0],
      });
    }
    if (!facts.success)
      return failure(
        facts.message,
        ['STOCK_PAGE_INCOMPLETE', 'STOCK_PAGINATION_INVALID'].includes(facts.code)
          ? 'INVENTORY_RESULT_INCOMPLETE'
          : facts.code
      );
    if (!mentions(facts.materialCode)) {
      const keyword = entry.args?.keyword?.trim().normalize('NFKC');
      const exactIdentity = rows(entry.result).some(
        (row) =>
          (row.materialCode ?? row.code) === facts.materialCode &&
          [row.specification, row.specs, row.materialName, row.name].some(
            (value) => typeof value === 'string' && value.trim().normalize('NFKC') === keyword
          )
      );
      if (!keyword || !mentions(keyword) || !exactIdentity)
        return failure(
          '查询结果与原请求中的完整编码、型号或名称不一致，未创建采购申请',
          'INVENTORY_TARGET_MISMATCH'
        );
    }
    const calculation = `物料${facts.materialCode}：需求${facts.requiredQuantity}${facts.unit}，查询库存${facts.stockQuantity}${facts.unit}，请购缺口${facts.shortageQuantity}${facts.unit}。`;
    facts.note = `${calculation}${facts.note}`;
    if (facts.shortageQuantity === 0) facts.note += '无需创建采购申请，未创建请购草稿。';
    entry.result = {
      ...entry.result,
      note: `${entry.result.note || ''} ${facts.note}`.trim(),
      inventoryShortage: facts,
    };
    return facts;
  }

  static async executeTool(name, args, req) {
    const user = getAuthenticatedUser(req);
    if (!user) return failure('请先登录', 'UNAUTHORIZED');
    if (!Object.hasOwn(TOOLS, name)) return failure('不支持的工具', 'UNKNOWN_TOOL');
    const originalTool = name;
    let tool = TOOLS[name];
    try {
      args = plannedToolArguments(name, args, req);
    } catch (error) {
      return failure(error.message, error.code || 'VALIDATION_ERROR', {
        ...error.extra,
        executed: false,
      });
    }
    if (!validateArguments(tool, args)) return failure('工具参数不符合要求');
    const permissions = await PermissionService.getUserPermissions(user.id, true);
    const context = { req, user, userPermissions: permissions, history: req?.history || [] };
    let scopeAttached = false;
    if (['clone_material_and_bom', 'create_material'].includes(name)) {
      if (!PermissionUtils.hasAllPermissions(permissions, TOOLS.create_material.permissions))
        return failure('当前账号没有物料建档权限', 'FORBIDDEN', { executed: false });
      if (
        typeof req?.userPrompt === 'string' &&
        !['clone_material_and_bom', 'create_material'].some((candidate) =>
          isExplicitMutationRequest(req.userPrompt, candidate, req.history)
        ) &&
        !materialRequestPlanner.semanticMaterialMutationRequested(req, name, args)
      )
        return failure('当前提问未要求新增物料，未执行操作', 'MUTATION_INTENT_REQUIRED', {
          executed: false,
        });
      try {
        await DataScopeService.attachRequestScope(context);
        scopeAttached = true;
        if (name === 'clone_material_and_bom') {
          const hint = verifiedCloneReferenceHint(req, args);
          if (hint) context.cloneReferenceHint = hint;
        }
        const route = await resolveMaterialCreationRoute(name, args, context);
        const archiveWithinPermission =
          route.name === 'clone_material_and_bom' &&
          route.intent?.bomAction === 'auto' &&
          !PermissionUtils.hasAllPermissions(permissions, TOOLS.clone_material_and_bom.permissions);
        name = archiveWithinPermission ? 'create_material' : route.name;
        tool = TOOLS[name];
        args = plannedToolArguments(
          name,
          archiveWithinPermission ? route.archiveArgs : route.args,
          req
        );
        if (route.cloneReferenceHint) context.cloneReferenceHint = route.cloneReferenceHint;
      } catch (error) {
        const businessError = [400, 403, 404, 409].includes(error.statusCode);
        return failure(
          businessError ? error.message : '新增物料资料核对未完成，请重试',
          businessError ? error.code || 'VALIDATION_ERROR' : 'MATERIAL_REFERENCE_VERIFY_FAILED',
          { ...(businessError ? error.extra : {}), executed: false, transactionCommitted: false }
        );
      }
      if (!validateArguments(tool, args))
        return failure('物料建档参数不符合要求', 'VALIDATION_ERROR', { executed: false });
    }
    if (!PermissionUtils.hasAllPermissions(permissions, tool.permissions))
      return failure('当前账号没有该业务权限', 'FORBIDDEN');
    if (
      MUTATION_TOOLS.has(name) &&
      typeof req?.userPrompt === 'string' &&
      !isExplicitMutationRequest(req.userPrompt, name, req.history) &&
      !materialRequestPlanner.semanticMaterialMutationRequested(req, name, args)
    )
      return failure('当前提问未要求这项变更，未执行操作', 'MUTATION_INTENT_REQUIRED', {
        executed: false,
      });
    if (name === 'clone_material_and_bom') {
      const hint = verifiedCloneReferenceHint(req, args);
      if (hint && !context.cloneReferenceHint) context.cloneReferenceHint = hint;
    }
    if (!scopeAttached) await DataScopeService.attachRequestScope(context);
    try {
      if (req?.signal?.aborted) throw requestAbortError(req.signal.reason);
      const result = mapKeysToCamel(
        MUTATION_TOOLS.has(name)
          ? await mutationOperations.prepare(name, args, context)
          : await tool.execute(args, context)
      );
      if (result && typeof result === 'object') {
        if (result.data !== undefined) {
          const masked = await desensitizeDataForUser(result.data, user, 'view', permissions);
          if (masked !== undefined) result.data = masked;
        } else {
          await desensitizeDataForUser(result, user, 'view', permissions);
        }
      }
      if (originalTool !== name) normalizedMutationResults.set(result, { tool: name, args });
      if (MUTATION_TOOLS.has(name)) {
        try {
          logger.info('AI 业务工具执行完成', {
            requestId: req?.requestId,
            tool: name,
            userId: user.id,
            success: result.success,
            executed: result.executed === true,
            operationId: result.operationId,
            code: result.code,
            materialCode: result.data?.newMaterial?.code,
            newSpecs: result.data?.newMaterial?.specs,
            sourceMaterialCode: result.data?.sourceMaterial?.code,
            bomId: result.data?.bomId,
            approvalStatus: result.data?.approvalStatus,
          });
        } catch {
          // A logging failure must not hide a committed receipt or invite a
          // second creation for a business operation that already succeeded.
        }
      }
      if (!MUTATION_TOOLS.has(name) && JSON.stringify(result).length > MAX_RESULT_CHARS)
        return failure('结果过多，请缩小查询条件', 'RESULT_TOO_LARGE');
      if (!MUTATION_TOOLS.has(name)) await auditReadTool(name, args, result, context);
      return result;
    } catch (error) {
      if (req?.signal?.aborted)
        throw requestAbortError(req.signal.reason, {
          ...(error.operationId ? { operationId: error.operationId } : {}),
          ...(error.transactionCommitted !== undefined
            ? { transactionCommitted: error.transactionCommitted }
            : {}),
        });
      const selectingCloneReference =
        name === 'clone_material_and_bom' &&
        error.code === 'AMBIGUOUS_MATERIAL' &&
        error.transactionCommitted === false &&
        !error.operationId &&
        error.extra?.referenceSelection?.type === 'voltage_variant_draft';
      const logFailure = selectingCloneReference
        ? logger.info.bind(logger)
        : logger.error.bind(logger);
      logFailure(selectingCloneReference ? 'AI物料克隆正在核对参考候选' : 'AI 业务工具执行失败', {
        tool: name,
        userId: user.id,
        code: error.code || 'QUERY_FAILED',
        reason: error.message,
        ...(name === 'clone_material_and_bom' ? { newSpecs: args.newSpecs } : {}),
        ...(req.requestId ? { requestId: req.requestId } : {}),
        ...(error.operationId ? { operationId: error.operationId } : {}),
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
    const externallyAborted = () => controller.abort(requestAbortError(input.signal.reason));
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
      const envelope = await untilAborted(
        this.runWithinDeadline({ ...input, deadline, signal: controller.signal, progress }),
        controller.signal
      );
      if (
        progress.materialPlanningRequest &&
        progress.results.every(
          (entry) => !MUTATION_TOOLS.has(entry.tool) && !entry.result?.operationId
        )
      ) {
        const pending = materialRequestPlanner.pendingMaterialRequest(
          progress.materialPlanningRequest
        );
        if (pending) envelope.pendingMaterialRequest = pending;
        else delete envelope.pendingMaterialRequest;
      }
      return envelope;
    } catch (error) {
      if (
        (error?.code === 'AI_DEADLINE_EXCEEDED' || error?.code === 'ABORT_ERR') &&
        (progress.results.length || progress.activeMutation)
      ) {
        const pendingCalls = progress.calls.slice(progress.results.length);
        const active = progress.activeMutation;
        const results = [
          ...progress.results,
          ...(active
            ? [
                {
                  tool: active.tool,
                  args: active.args,
                  result: failure('操作结果暂未返回，请核对原操作结果', error.code, {
                    executed: false,
                    operationId: active.operationId,
                    transactionCommitted: null,
                    targetRoute: active.targetRoute,
                    targetName: active.targetName,
                  }),
                },
              ]
            : []),
          ...pendingCalls.slice(active ? 1 : 0).map((call) => ({
            tool: call.function.name,
            args: null,
            result: failure(
              error.code === 'ABORT_ERR'
                ? '本项处理已取消，未执行后续操作'
                : '本项处理已超时，请重新查询',
              error.code,
              {
                executed: false,
              }
            ),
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
    bomConversationContext = null,
    cloneCandidateContinuation = null,
    materialRequestContinuation = null,
    req,
    request,
    deadline,
    signal,
    progress,
    onMutationPrepared: notifyPrepared,
    requestId: callerRequestId,
  }) {
    const activeReq = req || request;
    const requestId = callerRequestId || activeReq?.requestId || randomUUID();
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
    const actualUserPrompt = userPrompt.trim();
    const continuedClone = isTrustedCloneCandidateContinuation(cloneCandidateContinuation, {
      userPrompt,
      history,
      userId: user.id,
    })
      ? cloneCandidateContinuation
      : null;
    if (continuedClone) userPrompt = continuedClone.businessPrompt;
    const creationConstraints = getMaterialCreationConstraints(userPrompt, history);
    const creationRequested =
      Boolean(continuedClone) ||
      isMaterialCreateCommand(userPrompt) ||
      (creationConstraints.length > 0 &&
        ['clone_material_and_bom', 'create_material'].some((name) =>
          isExplicitMutationRequest(userPrompt, name, history)
        ));
    const permissions = await PermissionService.getUserPermissions(user.id, true);
    if (signal.aborted) throw signal.reason;
    const requestedCreationTool = getMaterialCreationToolChoices(
      getMaterialCreationIntent(userPrompt, history)
    )[0];
    const requestedMutationNames = continuedClone
      ? ['clone_material_and_bom']
      : requestedMutations(userPrompt, history);
    const unsupportedBusinessChange =
      !requestedMutationNames.length && !creationRequested && isBusinessMutationCommand(userPrompt);
    const directPurchaseQuantity =
      /(?:不要|无需|無需|别|別|不)\s*(?:再)?\s*(?:按|计算|計算)\s*(?:库存|庫存)?\s*(?:缺口|缺料|不足|安全库存|安全庫存|最低库存|最低庫存)/u.test(
        userPrompt
      );
    const needsShortageCalculation =
      requestedMutationNames.includes('create_purchase_requisition') &&
      !directPurchaseQuantity &&
      /缺口|缺料|不足|不够|不夠|补足|補足|补齐|補齊|(?:补到|補到|补至|補至).{0,8}(?:安全库存|安全庫存|最低库存|最低庫存)/u.test(
        userPrompt
      );
    const needsInventoryRead =
      requestedMutationNames.includes('create_purchase_requisition') &&
      (needsShortageCalculation ||
        (/库存|庫存/u.test(userPrompt) && /先.{0,20}(?:查|看)/u.test(userPrompt)));
    const executionReq = {
      ...activeReq,
      user,
      signal,
      history,
      userPrompt: userPrompt.trim(),
      requestId,
      onMutationPrepared: (operation, connection) => {
        if (progress) progress.activeMutation = operation;
        return (notifyPrepared || activeReq.onMutationPrepared)?.(operation, connection);
      },
    };
    if (continuedClone) markTrustedCloneContinuation(executionReq);
    materialRequestPlanner.beginMaterialModelPlanning(executionReq, materialRequestContinuation);
    if (progress) progress.materialPlanningRequest = executionReq;
    const tools = Object.entries(TOOLS)
      .filter(
        ([name, tool]) =>
          PermissionUtils.hasAllPermissions(permissions, tool.permissions) &&
          (!tool.mutation ||
            (requestedMutationNames.includes(name) &&
              !(needsInventoryRead && name === 'create_purchase_requisition')))
      )
      .map(([name]) => toolDefinition(name));
    const messages = [
      {
        role: 'system',
        content:
          '你是ERP智能业务助手。业务事实通过当前账号授权的查询工具获取；用户明确要求变更时直接调用对应写工具完成操作，不增加额外确认步骤。以工具返回的真实执行结果回答，禁止编造成功。\n' +
          '普通问候、感谢、自我介绍和业务流程解释使用简洁自然回复；历史已创建的编码或BOM不代表当前用户要求再次写入。\n' +
          '用户要新增物料时先调用prepare_material_creation，用语义理解原话而不是要求固定句式。用户说开料号、做一款新型号、沿原型号加后缀、买来的零件或自己生产的物料，都按实际需求提取完整字段。通过该只读工具获取当前授权范围的真实候选后再执行建档。只询问流程、查询资料、取消、引用旧失败、感谢或已完成任务不准备新档案。\n' +
          '分类沿用参考表示继承参考的真实分类；沿用后明确给出的分类名称或编码仍是用户指定目标，保留该要求并核对真实分类，不能静默退回参考分类。分类含糊时只问分类，续答中的分类选择不替换原物料参考。\n' +
          `当前业务日期为${currentDateString()}。采购订单逾期可用query_purchase_orders的overdue=true筛选；asOfDate仅在用户指定核对截止日时填写，startDate/endDate表示下单日期，不能代替交期。根据statistics和overdueSummary核对全部范围，区分未交足、已交足待检验/入库、未设置交期，不能凭第一页判断有没有逾期。明确查看某张订单的物料明细时可按准确订单号查询并设includeItems=true。\n` +
          '查询库存时，用户明确提供完整物料编码则使用query_inventory_stock的materialCode参数，保留全部字符和前导零；keyword用于名称、型号或编码片段搜索。不要把编码前缀相同的其它物料合并到指定编码的库存。\n' +
          '物料和BOM写入必须指定唯一目标编码或完整型号；缺少目标或存在候选歧义时说明所缺信息，禁止猜测或选择全库最近记录。\n' +
          '新增物料统一支持成品、半成品、零部件、原材料和包装物。物料类型、采购/自制/外协来源、是否创建BOM分别处理，不能因为是自制就要求BOM，也不能因为没有BOM就猜成采购。明确只建档、零部件、原材料和包装物用create_material；明确复制BOM用clone_material_and_bom，零部件有自己的BOM时也可以复制。普通成品或半成品请求由后台核对真实参考，有可用BOM时复制草稿，无BOM时仍可建档并如实说明未创建BOM。新规格完整保留全部后缀。类型和分类仅使用用户明确字段或真实主数据，不推测分类ID、来源ID或编码。向已有BOM添加现有零件用add_bom_material，建立新零件编码用create_material；不能混淆这两项业务。无需补税率、负责人、生产组等非必填信息，不能只查询后宣称无法新增。\n' +
          '指定参考时使用原参考编码或完整型号；不得改用其它母件。新型号包含5M、3M、10M或米数时，后台按参考BOM的用量和基数、同系列可信资料推导线材用量。用户没有明确要求子件的绝对单台用量时省略customQuantity，不能把型号米数直接当作单台用量；明确指定子件绝对单台用量时才填写customMaterialKeyword和customQuantity。向用户解释实际参考母件、生成的编码和复制的BOM。\n' +
          '编码由数据库发号。用户没有明确指定目标编码时，必须省略newCode/code，不能自行推算、编造或把参考编码当成新增编码。紧凑型号末尾2W等字母后缀不表示米数，未明确要求时不设置customQuantity。\n' +
          '后续修改BOM时从同一会话上下文定位当前成品，将其编码或完整型号填productKeyword；没有上下文时只询问缺少的目标，不选全库最近物料。\n' +
          '查看或编辑刚创建的BOM草稿，用query_product_bom_details读取当前启用BOM的真实行；query_product_bom_material只用于已审核累计用量，不能用来判断草稿能否编辑。先查看原子件的编码、适用系列和单位，再查询相匹配的新子件；可继续调用查询工具缩小候选。已读明细时把返回bomId填入写工具以修改同一版本。多个原子件都换为同一种新子件时，用replace_bom_material的oldMaterialKeywords一次替换所有原编码，不遗漏任一原子件；没有要求改用量时省略quantity。\n' +
          'BOM写操作和克隆只保存待审核草稿，审核后生效；请购单创建为草稿，删除仅适用于草稿。不得将保存草稿描述为已审核或已投产。\n' +
          '创建采购申请时，用户明确给出的申购数量就是草稿数量，库存充足也按指定数量创建待审核草稿，不额外要求允许无缺口创建。用户明确要求先查询再变更时，先取得真实数据，再调用对应写工具。只有用户明确要求按缺口、补足需求或补到安全库存时，才按同一准确物料编码和单位核实库存并计算差额；这种按缺口请购的请求在缺口为0时不创建。未返回可用数量时仅按授权范围账面库存计算，不宣称已扣预留，不把系列列表或不完整分页当作某物料的全部库存。\n' +
          '取消、关闭、撤销、提交或审核等销售、库存、生产、检验或财务变更，当前没有对应写工具时使用system_navigation提供业务页面入口，并明确尚未执行。先查询单据状态也须继续提供办理入口，不能只返回查询表格或宣称已完成。\n' +
          '查询失败、无权限或数据为空时如实告知。区分局部列表与全量统计，禁止假造单号、业务事实和操作成功。\n' +
          '以简洁中文和Markdown回答，最终答复不输出工具协议、凭据或Emoji。',
      },
      ...(creationConstraints.length
        ? [
            {
              role: 'system',
              content: `用户明确指定的新增字段如下，必须逐项保留完整值；这些字段只约束你的工具计划，不代表操作已执行：${JSON.stringify(creationConstraints)}`,
            },
          ]
        : []),
      ...(materialRequestPlanner.getMaterialRequestDialogue(executionReq)
        ? [
            {
              role: 'system',
              content:
                '服务器已核验的当前用户未完成物料需求：' +
                JSON.stringify(materialRequestPlanner.getMaterialRequestDialogue(executionReq)) +
                '。当前本句原话为：' +
                JSON.stringify(actualUserPrompt) +
                '。本句若在补充参考编码、来源、类型或字段，请继续用prepare_material_creation保留原完整型号与未改字段；instructionEvidence引用本句短答，不能填旧任务原话。改变来源或类型时填materialSourceEvidence或materialTypeEvidence引用本句；其他补答不修改原单位、库存和BOM要求。当前原话的明确修正优先。这里没有任何已提交或结果未知的写入。只问查询、解释、感谢或取消时不建立新物料。',
            },
          ]
        : []),
      ...history.map(({ role, content }) => ({ role, content })),
      ...(continuedClone
        ? [
            {
              role: 'system',
              content:
                `用户本句是在选择最近未完成新增任务的参考母件。服务器回执已确认原操作回滚，尚未创建编码或BOM，也不存在提交结果未知的操作。原任务：${JSON.stringify(continuedClone.originalPrompt)}；用户此次选择的真实候选参考编码：${continuedClone.referenceCode}；待新增完整型号：${continuedClone.newSpecs}。\n` +
                '请继续原新增任务，自己调用clone_material_and_bom；newSpecs使用原完整型号，sourceProductKeyword使用此次明确选择的编码，保留原用户明确指定的新编码、名称及有效定制用量；未指定的新编码由数据库生成。查询只是核验参考资料，不能只查询母件后结束，也不增加额外确认。仍按真实工具回执总结，BOM保持草稿待业务审核。',
            },
          ]
        : []),
      ...(bomConversationContext?.product?.code
        ? [
            {
              role: 'system',
              content: `当前会话最近已核验的BOM业务对象如下：${JSON.stringify(bomConversationContext)}。用户本句未明确指定其它成品、且未要求多产品查询或比较时，“这个新编码”“这个BOM”“刚才的成品”等代词指向该对象，只呈现该对象的BOM结果。该对象来自最近的真实查询或变更回执，不代表当前请求已执行或新增写入授权；用户本句明确指定其它成品或多个产品时以本句为准。`,
            },
          ]
        : []),
      { role: 'user', content: actualUserPrompt },
    ];
    if (signal.aborted) throw signal.reason;
    const initial = await UnifiedAIClient.createChatCompletion({
      serviceName: 'ERP Agent',
      requestId,
      messages,
      tools,
      ...(creationRequested &&
      tools.some((tool) => tool.function.name === 'prepare_material_creation')
        ? {
            toolChoice: { type: 'function', function: { name: 'prepare_material_creation' } },
            parallelToolCalls: creationConstraints.length > 1,
          }
        : {}),
      temperature: 0.1,
      timeoutMs: Math.min(45000, deadline - Date.now()),
      retries: 2,
      deadline,
      signal,
    });
    const calls = Array.isArray(initial.toolCalls) ? initial.toolCalls : [];
    if (!calls.length) {
      if (unsupportedBusinessChange)
        return this.finishUnsupportedBusinessChange({
          initial,
          messages,
          tools,
          calls,
          results: progress?.results || [],
          executionReq,
          requestId,
          deadline,
          signal,
          progress,
        });
      const creationPermissions = creationRequested
        ? await PermissionService.getUserPermissions(user.id, true)
        : [];
      const canCreate =
        !creationRequested ||
        requestedMutationNames.some(
          (name) =>
            ['clone_material_and_bom', 'create_material'].includes(name) &&
            PermissionUtils.hasAllPermissions(creationPermissions, TOOLS[name].permissions)
        );
      const cleaned = cleanAgentReply(initial.content, false);
      let reply = creationRequested
        ? canCreate
          ? creationConstraints.length
            ? '尚未完成新增操作：模型未返回建档操作，未创建物料编码或BOM草稿。请重试本次请求。'
            : '尚未完成新增操作，请提供完整新型号；有指定参考时一并提供参考编码。'
          : '当前账号没有该新增操作所需的业务权限。'
        : cleaned;
      if (!creationRequested && requestedMutationNames.length) {
        const currentPermissions = await PermissionService.getUserPermissions(user.id, true);
        const authorized = requestedMutationNames.every((name) =>
          PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
        );
        reply = authorized
          ? `业务操作尚未完成。${cleaned && !hasUnverifiedBusinessWrite(cleaned) ? `\n\n${cleaned}` : '请重试本次请求。'}`
          : '当前账号没有本次操作所需的业务权限。';
      } else if (!creationRequested && hasUnverifiedToolFreeWrite(cleaned, history)) {
        reply = '本次尚未执行业务操作，未创建或提交单据。';
      }
      return {
        reply,
        toolUsed: null,
        ...(materialRequestPlanner.pendingMaterialRequest(executionReq)
          ? { pendingMaterialRequest: materialRequestPlanner.pendingMaterialRequest(executionReq) }
          : {}),
      };
    }
    if (
      requestedMutationNames.length &&
      requestedMutationNames.every((name) => BOM_EDIT_TOOLS.has(name)) &&
      !calls.some((call) => call.function.name === 'prepare_material_creation')
    ) {
      return this.runBomEditing({
        initial,
        messages,
        tools,
        executionReq,
        requestId,
        deadline,
        signal,
        progress,
      });
    }
    if (calls.length > MAX_TOOL_CALLS)
      return { reply: '本次查询涉及过多操作，请拆分为最多四项业务查询。', toolUsed: null };
    if (progress) progress.calls = calls;
    const results = progress?.results || [];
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
      let argumentFailure;
      try {
        args = plannedToolArguments(
          call.function.name,
          JSON.parse(call.function.arguments),
          executionReq
        );
      } catch (error) {
        args = null;
        if (error.code === 'MATERIAL_REQUEST_MISMATCH')
          argumentFailure = failure(error.message, error.code, { executed: false });
      }
      const result =
        argumentFailure ||
        (needsInventoryRead && call.function.name === 'create_purchase_requisition'
          ? failure(
              '库存核验尚未完成，未创建采购申请；请重试查询后按缺口创建的请求',
              'INVENTORY_READ_REQUIRED',
              { executed: false }
            )
          : await this.executeTool(call.function.name, args, executionReq));
      results.push(executionEntry(call.function.name, args, result));
      if (progress) progress.activeMutation = null;
    }
    if (
      calls.some((call) => call.function.name === 'prepare_material_creation') &&
      !results.some((entry) => MUTATION_TOOLS.has(entry.tool) || entry.result.operationId)
    )
      return this.continueSemanticMaterialCreation({
        initial,
        messages,
        calls,
        results,
        executionReq,
        requestId,
        deadline,
        signal,
        progress,
      });
    await recoverCloneReference({
      messages,
      calls,
      results,
      executionReq,
      requestId,
      deadline,
      signal,
      progress,
      executeTool: (name, args, request) => this.executeTool(name, args, request),
    });
    let execution = executionEnvelope(results);
    if (
      unsupportedBusinessChange &&
      !results.some(
        ({ tool, result }) =>
          MUTATION_TOOLS.has(tool) &&
          (result.executed === true || result.type === 'mutation_preview')
      )
    )
      return this.finishUnsupportedBusinessChange({
        initial,
        messages,
        tools,
        calls,
        results,
        executionReq,
        requestId,
        deadline,
        signal,
        progress,
      });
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
    // Summaries explain successful writes while the execution envelope keeps
    // their committed facts available when the model cannot finish.
    if (
      results.some(
        ({ tool, result }) =>
          MUTATION_TOOLS.has(tool) || result.type === 'mutation_preview' || result.operationId
      )
    ) {
      return {
        ...execution,
        reply: await this.summarizeCommittedBusinessResults({
          messages,
          calls,
          results,
          requestId,
          deadline,
          signal,
        }),
      };
    }
    if (
      creationRequested &&
      requestedMutationNames.length &&
      requestedMutationNames.every((name) =>
        ['clone_material_and_bom', 'create_material'].includes(name)
      ) &&
      calls.some((call) => call.function.name !== 'system_navigation')
    ) {
      return this.continueMaterialCreation({
        initial,
        messages,
        calls,
        results,
        executionReq,
        requestedMutationNames,
        requestedCreationTool,
        creationConstraints,
        requestId,
        deadline,
        signal,
        progress,
      });
    }
    // Explicit read-then-write requests get one bounded planning phase. Only
    // requested mutations are offered, and every execution rechecks permissions.
    if (
      requestedMutationNames.length &&
      calls.some(
        (call) =>
          !MUTATION_TOOLS.has(call.function.name) && call.function.name !== 'system_navigation'
      )
    ) {
      const incomplete = creationRequested
        ? '尚未完成新增操作，请重试新增请求。'
        : '后续业务操作尚未完成，请重试本次请求。';
      if (results.some(({ result }) => !result.success) || results.length >= MAX_TOOL_CALLS) {
        return { ...execution, reply: `${renderBusinessResultFallback(results)}\n\n${incomplete}` };
      }
      const currentPermissions = await PermissionService.getUserPermissions(user.id, true);
      if (signal.aborted) throw signal.reason;
      const alternativeCreation =
        requestedMutationNames.includes('clone_material_and_bom') &&
        requestedMutationNames.includes('create_material');
      const availableCreation = requestedMutationNames.some(
        (name) =>
          ['clone_material_and_bom', 'create_material'].includes(name) &&
          PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
      );
      const denied = requestedMutationNames
        .filter(
          (name) => !PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
        )
        .filter(
          (name) =>
            !(
              alternativeCreation &&
              availableCreation &&
              ['clone_material_and_bom', 'create_material'].includes(name)
            )
        );
      if (denied.length) {
        results.push(
          ...denied.map((name) => ({
            tool: name,
            args: null,
            result: failure('当前账号没有该业务操作所需的权限', 'FORBIDDEN', { executed: false }),
          }))
        );
        return { ...executionEnvelope(results), reply: renderBusinessResultFallback(results) };
      }
      let phaseMutationNames = alternativeCreation
        ? requestedMutationNames.filter((name) =>
            PermissionUtils.hasAllPermissions(currentPermissions, TOOLS[name].permissions)
          )
        : requestedMutationNames;
      let shortageFacts;
      if (needsShortageCalculation) {
        shortageFacts = await this.preparePurchaseShortage({
          userPrompt,
          calls,
          results,
          executionReq,
          deadline,
          signal,
          progress,
          reservedWrites: requestedMutationNames.length,
        });
        if (!shortageFacts.success || shortageFacts.shortageQuantity === 0) {
          phaseMutationNames = requestedMutationNames.filter(
            (name) => name !== 'create_purchase_requisition'
          );
          if (!shortageFacts.success) {
            calls.push({
              id: `purchase-stock-validation-${calls.length}`,
              type: 'function',
              function: { name: 'create_purchase_requisition', arguments: '{}' },
            });
            if (progress) progress.calls = calls;
            results.push({
              tool: 'create_purchase_requisition',
              args: null,
              result: { ...shortageFacts, executed: false },
            });
          }
        }
        execution = executionEnvelope(results);
        if (!phaseMutationNames.length)
          return { ...execution, reply: renderBusinessResultFallback(results) };
      }
      if (deadline - Date.now() <= 500 || signal.aborted) {
        return { ...execution, reply: `${renderBusinessResultFallback(results)}\n\n${incomplete}` };
      }
      let continuation;
      try {
        continuation = await UnifiedAIClient.createChatCompletion({
          serviceName: creationRequested
            ? 'ERP Agent material creation'
            : 'ERP Agent business planning',
          requestId,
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
                creationRequested && requestedCreationTool === 'clone_material_and_bom'
                  ? '当前用户要求新增型号及物料编码，查询只是资料核验。请继续调用建档工具，后台统一核对真实物料类型、来源与BOM。成品和半成品有可用参考BOM时复制草稿；零部件、原材料、包装物或无BOM参考也可独立建档，不要求必须采购。明确复制BOM的请求仍须实际复制；明确只建档则不复制。保留完整新型号与原参考，不猜来源或编码，只有真实必填信息缺失或歧义时才询问。'
                  : creationRequested
                    ? '用户明确新增物料档案。成品、半成品、零部件、原材料与包装物均支持建档，来源可以采购、自制或外协。请调用create_material并继承真实参考属性，保留完整规格、用户明确的类型和分类，不猜来源ID或编码，不增加额外确认。'
                    : needsShortageCalculation
                      ? '用户明确要求按缺口创建采购申请。根据已核实的准确物料编码、单位和库存差额调用本阶段的写工具；无缺口不创建，目标歧义或分页不完整不得猜测。保存请购草稿和删除指定草稿保留原业务审核规则，无须额外确认。若缺少真实业务信息，说明缺少的字段，禁止编造成功。'
                      : '用户明确要求查询后继续办理业务。根据以上真实结果和用户给出的字段，调用本阶段提供的写工具。创建采购申请时按用户指定的申购数量保存草稿，库存充足也办理，不计算库存差额，不要求允许无缺口创建或额外确认。保存请购草稿、删除指定草稿或修改BOM保留原业务审核规则。只有目标或必填业务字段确实不明确时才询问，禁止编造成功。',
            },
          ],
          tools: phaseMutationNames.map(toolDefinition),
          temperature: 0.1,
          timeoutMs: Math.min(45000, deadline - Date.now()),
          retries: 2,
          deadline,
          signal,
        });
      } catch (error) {
        if (signal.aborted && signal.reason?.code !== 'AI_DEADLINE_EXCEEDED') throw signal.reason;
        logger.warn('AI后续业务规划未完成', { requestId, code: error.code });
        return {
          ...execution,
          reply: `${renderBusinessResultFallback(results)}\n\n${incomplete}`,
        };
      }
      const nextCalls = Array.isArray(continuation.toolCalls) ? continuation.toolCalls : [];
      if (
        nextCalls.length > MAX_TOOL_CALLS - results.length ||
        nextCalls.some((call) => !phaseMutationNames.includes(call?.function?.name)) ||
        (needsShortageCalculation &&
          nextCalls.filter((call) => call?.function?.name === 'create_purchase_requisition')
            .length > 1)
      ) {
        return {
          ...execution,
          reply: `${renderBusinessResultFallback(results)}\n\n本次规划超出操作范围，后续操作未完成，请拆分请求。`,
        };
      }
      if (!nextCalls.length) {
        return {
          ...execution,
          reply: `${renderBusinessResultFallback(results)}\n\n${
            creationRequested
              ? creationConstraints.length
                ? '物料查询已完成，尚未完成新增操作：模型未返回建档操作，未创建物料编码或BOM草稿。请重试本次请求。'
                : '物料查询已完成，尚未完成新增操作。请提供完整新型号；有指定参考时一并提供参考编码。'
              : `本次未执行后续业务操作。${hasUnverifiedBusinessWrite(continuation.content) ? '' : cleanAgentReply(continuation.content)}`
          }`,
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
        let argumentFailure;
        try {
          args = plannedToolArguments(
            call.function.name,
            JSON.parse(call.function.arguments),
            executionReq
          );
        } catch (error) {
          args = null;
          if (error.code === 'MATERIAL_REQUEST_MISMATCH')
            argumentFailure = failure(error.message, error.code, { executed: false });
        }
        let result;
        if (argumentFailure) {
          result = argumentFailure;
        } else if (
          needsShortageCalculation &&
          call.function.name === 'create_purchase_requisition'
        ) {
          if (
            typeof args?.materialKeyword !== 'string' ||
            args.materialKeyword.trim() !== shortageFacts.materialCode
          ) {
            result = failure(
              '请购对象与已核实库存的完整物料编码不一致，未创建采购申请',
              'INVENTORY_TARGET_MISMATCH',
              { executed: false }
            );
          } else {
            const explicitRemark =
              /(?:备注|備註)\s*(?:为|為|是|[:：=])?\s*[“「『"]([^”」』"\n]{1,200})[”」』"]/u.exec(
                userPrompt
              )?.[1] ||
              /(?:备注|備註)\s*(?:为|為|是|[:：=])\s*([^，,。;；\n]{1,200})/u
                .exec(userPrompt)?.[1]
                ?.trim();
            args = {
              ...args,
              materialKeyword: shortageFacts.materialCode,
              quantity: shortageFacts.shortageQuantity,
              ...(args.remarks !== undefined || explicitRemark
                ? {
                    remarks:
                      explicitRemark ||
                      (typeof args.remarks === 'string' &&
                      args.remarks.trim() &&
                      userPrompt.includes(args.remarks.trim())
                        ? args.remarks
                        : `按核实需求${shortageFacts.requiredQuantity}${shortageFacts.unit}减查询库存${shortageFacts.stockQuantity}${shortageFacts.unit}，请购缺口${shortageFacts.shortageQuantity}${shortageFacts.unit}。`),
                  }
                : {}),
            };
            result = await this.executeTool(call.function.name, args, executionReq);
            if (result.success)
              result = { ...result, note: shortageFacts.note, inventoryShortage: shortageFacts };
          }
        } else {
          result = await this.executeTool(call.function.name, args, executionReq);
        }
        results.push(executionEntry(call.function.name, args, result));
        if (progress) progress.activeMutation = null;
      }
      const completedCalls = [...calls, ...nextCalls];
      await recoverCloneReference({
        messages,
        calls: completedCalls,
        results,
        executionReq,
        requestId,
        deadline,
        signal,
        progress,
        executeTool: (name, args, request) => this.executeTool(name, args, request),
      });
      return {
        ...executionEnvelope(results),
        reply: await this.summarizeCommittedBusinessResults({
          messages,
          calls: completedCalls,
          results,
          requestId,
          deadline,
          signal,
        }),
      };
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
          '【采购订单核对】：若工具返回statistics与overdueSummary，先回答截至核对日期有多少张逾期未完成订单，再区分未交足、已交足待检验/入库及缺少交期或有效明细的情况。统计是当前筛选和账号可见范围全量，表格只是当前页；不得把当前页条数当逾期总数，未设置交期不能描述为按期完成。\n' +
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
        requestId,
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
        requestId,
        code: summaryErr.code,
      });
    }

    let finalReply = cleanAgentReply(final?.content);
    if (
      !finalReply ||
      hasUnexpectedSummaryToolPlan(final) ||
      hasUnverifiedBusinessWrite(finalReply) ||
      results.some(({ result }) => !result.success)
    ) {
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
