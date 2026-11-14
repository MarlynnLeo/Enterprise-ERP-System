const { isDeepStrictEqual } = require('node:util');
const { desensitizeDataForUser } = require('../../../utils/desensitizer');
const { normalizeToolArguments } = require('../aiToolArguments');
const { preserveMaterialCreationArguments } = require('../aiMaterialCreateIntent');
const materialRequestPlanner = require('../AIMaterialRequestPlanner');
const { normalizeId } = require('../../../utils/safeParseId');

const normalizedMutationResults = new WeakMap();

const MAX_TOOL_CALLS = 4;

const MAX_READ_TOOL_CALLS = 8;

const MAX_READ_ROUNDS = 4;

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
    ? `../../../controllers/${modulePath}`
    : `../../../controllers/business/${modulePath}`;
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

module.exports = {
  normalizedMutationResults,
  MAX_TOOL_CALLS,
  MAX_READ_TOOL_CALLS,
  MAX_READ_ROUNDS,
  MAX_MATERIAL_TOOL_CALLS,
  MAX_MATERIAL_PLANNING_ROUNDS,
  MAX_SEMANTIC_MATERIAL_TOOL_CALLS,
  MATERIAL_CREATION_WRITE_BUDGET_MS,
  MAX_BOM_TOOL_CALLS,
  BOM_EDIT_TOOLS,
  MAX_RESULT_CHARS,
  textField,
  paginationFields,
  keywordFields,
  materialClassificationFields,
  dateFields,
  listFilterFields,
  failure,
  validationError,
  plannedToolArguments,
  getAuthenticatedUser,
  readController,
};
