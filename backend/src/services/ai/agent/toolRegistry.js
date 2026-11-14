const { logger } = require('../../../utils/logger');
const { PermissionUtils } = require('../../../utils/authUtils');
const mutations = require('../AIBusinessMutationService');
const AuditLogService = require('../../system/AuditLogService');
const { getRequestActorLabel } = require('../../../utils/userUtils');
const {
  queryBom,
  queryBomDetails,
  whereUsed,
  compareBoms,
  checkBomStock,
  productCost,
} = require('../AIBomAnalysisService');
const {
  getMaterialCreationIntent,
  getMaterialCreationToolChoices,
  isExplicitMutationRequest,
} = require('../aiMaterialCreateIntent');
const materialRequestPlanner = require('../AIMaterialRequestPlanner');
const { normalizeMaterialType } = require('../AIMaterialCreationPolicy');
const { isBusinessMutationCommand } = require('../aiBusinessExecutionFacts');
const {
  textField,
  paginationFields,
  keywordFields,
  materialClassificationFields,
  dateFields,
  listFilterFields,
  failure,
  readController,
} = require('./constantsAndSchemas');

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
    '查询物料主数据档案（编码、名称、规格型号、分类、单位、安全库存等）；可按物料类型与是否已有BOM筛选',
    'basedata:materials:view',
    'common/basedata/materialController',
    'getAllMaterials',
    (args) => {
      const materialType =
        args.materialType === undefined ? undefined : normalizeMaterialType(args.materialType);
      return {
        search: args.keyword || '',
        ...(materialType
          ? { materialType }
          : args.materialType
            ? { materialType: String(args.materialType).trim() }
            : {}),
        ...(typeof args.hasBom === 'boolean' ? { hasBom: args.hasBom } : {}),
      };
    },
    'materials_list',
    {
      materialType: {
        ...materialClassificationFields.materialType,
        description:
          '可选物料类型筛选：成品(finished_goods)、半成品(semi_finished)、零部件(component)、原材料(raw_material)或包装物(packaging)',
      },
      hasBom: {
        type: 'boolean',
        description: '是否仅筛选已有启用BOM的物料（true=已有启用BOM，false=暂无启用BOM）',
      },
    }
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

module.exports = {
  PAGES,
  navigation,
  readTool,
  productFields,
  TOOLS,
  validateArguments,
  MUTATION_LABELS,
  MUTATION_TOOLS,
  requestedMutations,
  toolDefinition,
  READ_AUDIT_TABLES,
  auditReadTool,
};
