import { normalizeMobileAiMutationDetails, normalizeMobileAiQueryDetails } from '@/utils/aiResultPresentation'
import { appendAiBusinessHandoff } from '@/utils/aiBusinessHandoff'

/**
 * aiConstants.js
 * @description 移动端 AI 智能中枢 (Kopilot) 集中常量配置
 * 统一管理快捷业务查询建议、MES 授权工具中文映射、跨端路由自适应映射、会话控制参数及安全兜底提示文案
 * 避免在组件与工具中重复硬编码，便于全厂业务模块的集中扩展与维护
 */

/**
 * 推荐快捷业务查询卡片列表（遵循工业清爽标准，纯净无 Emoji，配微型类型标签）
 */
export const AI_QUICK_PROMPTS = Object.freeze([
  { tag: '工单', text: '查询今日生产工单执行进度' },
  { tag: 'BOM', text: '检查物料 BOM 架构及齐套情况' },
  { tag: '库存', text: '检查当前车间原料库存与缺料预警' },
  { tag: '指引', text: '移动端扫码入库的操作流程说明' }
])

/**
 * MES 授权底层工具函数与中文业务标签字典映射（与后端 TOOLS 及 Web 端 100% 同步）
 */
export const AI_TOOL_LABELS = Object.freeze({
  prepare_material_creation: '物料需求与参考核对',
  // BOM 与基础数据核心
  query_product_bom_details: 'BOM原始明细查询',
  query_product_bom_material: 'BOM多级正向展开穿透',
  query_material_where_used: 'BOM逆向溯源反查母件',
  compare_product_boms: 'BOM架构两两深度比对',
  check_bom_stock_feasibility: 'BOM库存齐套可行性分析',
  query_product_cost_analysis: 'BOM物料成本查询',
  query_materials: '物料主数据档案检索',
  clone_material_and_bom: '智能克隆物料与全阶BOM树',
  replace_bom_material: 'BOM零部件替换',
  delete_bom_material: 'BOM零部件移除',
  update_bom_material_quantity: 'BOM子件用量精确改写',
  add_bom_material: 'BOM零部件新增',
  create_material: '物料主数据快速建档',

  // 生产与设备管理
  query_production_tasks: '生产工单查询',
  query_production_plans: '生产计划查询',
  query_production_reporting: '产线实时报工与良品率统计',
  query_equipment: '车间设备台账与状态检索',

  // 库存、采购与销售
  query_inventory_stock: '原料实时库存盘点',
  query_sales_orders: '销售订单跟踪',
  query_purchase_orders: '采购订单跟踪',
  query_purchase_requisitions: '采购申请穿透检索',
  query_purchase_receipts: '采购到货收料与结算追踪',
  create_purchase_requisition: '智能采购申请创建',
  delete_purchase_requisition: '采购申请安全作废/删除',

  // 质量与财务闭环
  query_quality_records: '来料质检与不良品追溯',
  query_quality_inspections: '质量检验综合明细判定',
  query_nonconforming_actions: '不合格品评审与处置闭环',
  query_finance_overview: '财务应收应付账款对账',

  // 系统导航与兼容别名
  system_navigation: '系统功能快速指引',
  query_bom_structure: '物料BOM架构检索',
  compare_bom_structures: 'BOM两两版本深度比对',
  query_material_inventory: '原料实时库存盘点'
})

export const AI_OPERATION_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
export const AI_CONFIRMATION_TOKEN_PATTERN = /^[a-f0-9]{64}$/i

/**
 * PC/后端标准路由向移动端真实路由的自适应映射表
 * 解决后端返回的 PC 路由（如 /production/task 单数形式）在移动端跳转时与移动端复数路由不一致的问题
 */
export const AI_MOBILE_ROUTE_ALIASES = Object.freeze({
  '/production/plan': '/production/plans',
  '/production/task': '/production/tasks',
  '/production/report': '/production/report/history',
  '/finance/ar': '/finance/ar/invoices',
  '/finance/ap': '/finance/ap/invoices',
  '/finance/cost': '/finance',
  '/quality/nonconforming': '/quality/nonconformance',
  '/equipment': '/equipment/list'
})

/**
 * 将后端或 Markdown 链接中的站内路径规范化为移动端合法路由路径
 * @param {string} rawPath
 * @returns {string}
 */
export function resolveMobileAiRoute(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return ''
  const trimmed = rawPath.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || /[\\\u0000-\u001f]/.test(trimmed)) return ''
  const suffixIndex = trimmed.search(/[?#]/)
  const pathname = suffixIndex < 0 ? trimmed : trimmed.slice(0, suffixIndex)
  const suffix = suffixIndex < 0 ? '' : trimmed.slice(suffixIndex)
  const normalizedPathname = AI_MOBILE_ROUTE_ALIASES[pathname] || pathname
  return `${normalizedPathname}${suffix}`
}

const AI_TOOL_ROUTES = Object.freeze({
  query_product_bom_details: '/basedata/boms',
  query_product_bom_material: '/basedata/boms',
  query_material_where_used: '/basedata/boms',
  compare_product_boms: '/basedata/boms',
  check_bom_stock_feasibility: '/basedata/boms',
  query_product_cost_analysis: '/basedata/boms',
  clone_material_and_bom: '/basedata/boms',
  replace_bom_material: '/basedata/boms',
  delete_bom_material: '/basedata/boms',
  update_bom_material_quantity: '/basedata/boms',
  add_bom_material: '/basedata/boms',
  create_material: '/basedata/materials',
  query_materials: '/basedata/materials',
  query_production_tasks: '/production/tasks',
  query_production_plans: '/production/plans',
  query_production_reporting: '/production/report/history',
  query_equipment: '/equipment/list',
  query_inventory_stock: '/inventory/stock',
  query_sales_orders: '/sales/orders',
  query_purchase_orders: '/purchase/orders',
  query_purchase_requisitions: '/purchase/requisitions',
  query_purchase_receipts: '/purchase/receipts',
  create_purchase_requisition: '/purchase/requisitions',
  delete_purchase_requisition: '/purchase/requisitions',
  query_quality_records: '/quality/incoming',
  query_quality_inspections: '/quality/incoming',
  query_nonconforming_actions: '/quality/nonconformance',
  query_finance_overview: '/finance'
})

const AI_BOM_MUTATION_TYPES = Object.freeze({
  replace_bom_material: 'bom_material_replaced',
  delete_bom_material: 'bom_material_deleted',
  update_bom_material_quantity: 'bom_quantity_updated',
  add_bom_material: 'bom_material_added'
})

function receiptRoute(result, tool, args) {
  if (result?.mobileTargetRoute !== undefined) return resolveMobileAiRoute(result.mobileTargetRoute)
  if (result?.targetRoute !== undefined) return resolveMobileAiRoute(result.targetRoute)
  if (tool === 'query_quality_inspections') {
    return { incoming: '/quality/incoming', process: '/quality/process', final: '/quality/final' }[
      result?.inspectionType || args?.type || 'incoming'
    ] || '/quality/incoming'
  }
  return resolveMobileAiRoute(AI_TOOL_ROUTES[tool] || '')
}

export function isMobileAiOperationNotExecuted(result) {
  return result?.type === 'operation_not_executed' && result?.code === 'OPERATION_NOT_EXECUTED' &&
    result?.success === false && result?.executed === false && result?.requiresUserAction === false &&
    result?.transactionCommitted === false && typeof result?.operationId === 'string' &&
    AI_OPERATION_ID_PATTERN.test(result.operationId)
}

export function getMobileAiOperationFailure(error) {
  const payload = error?.response?.data || {}
  const result = payload.data?.toolResult ?? payload.toolResult ?? payload.data ?? payload
  if (isMobileAiOperationNotExecuted(result)) {
    return { terminal: true, code: result.code, state: getMobileAiReceiptState(result),
      message: result.message || '原操作未执行，已停止恢复。请重新发送新增或修改请求。' }
  }
  const code = payload.errorCode || payload.code || ''
  const status = error?.response?.status
  if (status === 404 || code === 'NOT_FOUND') {
    return { terminal: true, code: 'NOT_FOUND', state: { code: 'failed', label: '操作记录不可用' },
      message: '操作记录不存在或已不可用，已停止恢复。请重新生成并核对业务预览。' }
  }
  const messages = {
    OPERATION_EXPIRED: '预览已过期，未提交该变更。请重新生成并核对预览。',
    OPERATION_TARGET_CHANGED: '业务数据已发生变化，未提交该变更。请重新生成并核对预览。',
    OPERATION_CONFLICT: '操作状态已失效，已停止确认和恢复。请到业务页面核对现有记录。',
    OPERATION_SESSION_CHANGED: '该操作属于较早的登录，当前无法继续确认和恢复。请到业务页面核对现有记录。'
  }
  if (messages[code] && (status === 409 || status === undefined)) {
    return { terminal: true, code, state: { code: 'failed', label: '预览已失效' }, message: messages[code] }
  }
  return { terminal: false, code, message: payload.message || error?.message || '操作结果尚未确认，请核对原操作' }
}

export function getMobileAiReceiptState(result) {
  if (result?.type === 'operation_pending') return { code: 'processing', label: '处理中' }
  if (isMobileAiOperationNotExecuted(result)) return { code: 'failed', label: '未执行' }
  if (result?.operationId && result.success === false && result.transactionCommitted === null) {
    return { code: 'unknown', label: '执行结果待核实' }
  }
  if (result?.success === false) return { code: 'failed', label: '未完成' }
  if (result?.requiresConfirmation === true || result?.confirmationRequired === true ||
      ['mutation_preview', 'confirmation_required'].includes(result?.type) || result?.status === 'pending_confirmation') {
    return { code: 'pending', label: '待确认，尚未执行' }
  }
  if (result?.success === true && result.type === 'bom_details') {
    const data = result.data || {}
    if (data.bomStatus === 'draft' || data.approvalStatus === 'unapproved' || data.isDraft === true)
      return { code: 'draft', label: '查询完成 · 草稿未审核' }
    return { code: 'completed', label: data.bomStatus === 'approved' || data.approvalStatus === 'approved'
      ? '查询完成 · 已审核' : '查询完成' }
  }
  if (result?.executed === false || result?.type === 'navigation') {
    return { code: 'pending', label: result.type === 'navigation' ? '导航已就绪' : '待业务操作' }
  }
  if (result?.success === true && result?.executed === true) {
    const data = result.data || {}
    if (result.requiresUserAction === true || (result.status ?? data.status) === 'draft' ||
        ['unapproved', 'pending'].includes(result.approvalStatus ?? data.approvalStatus)) {
      return { code: 'draft', label: result.type === 'purchase_requisition_created' ? '已保存草稿，待提交' : '已保存草稿，待审核' }
    }
    return { code: 'completed', label: '已执行' }
  }
  if (result?.success === true) return { code: 'completed', label: '查询完成' }
  return { code: 'unknown', label: '结果待核实' }
}

const positiveId = value => (typeof value === 'number' ||
  (typeof value === 'string' && /^\d+$/.test(value.trim()))) &&
  Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null

const AI_PREVIEW_FIELDS = Object.freeze({
  productKeyword: '成品', sourceProductKeyword: '来源成品', referenceProductKeyword: '参考成品',
  materialKeyword: '物料', oldMaterialKeyword: '原物料', newMaterialKeyword: '替换物料',
  targetMaterialKeyword: '目标物料', customMaterialKeyword: '自定义物料',
  name: '物料名称', code: '物料编码', newCode: '新物料编码', newName: '新物料名称',
  materialCode: '物料编码', materialName: '物料名称', unitName: '单位', customQuantity: '定制用量',
  specs: '规格', newSpecs: '新规格', quantity: '数量', oldQuantity: '原用量',
  newQuantity: '新用量', finalQuantity: '最终用量', unit: '单位', detailsCount: 'BOM明细数',
  safetyStock: '安全库存', status: '状态', category: '物料分类', productCategory: '产品分类',
  materialSource: '物料来源', location: '仓库', codeRule: '编码规则', bomAction: 'BOM处理',
  requisitionNumber: '采购申请单号', remarks: '说明', remark: '说明'
})

const AI_PREVIEW_STATUSES = Object.freeze({
  active: '启用', inactive: '停用', draft: '草稿', unapproved: '未审核', approved: '已审核', pending: '待处理'
})

function previewFacts(result, args) {
  if (result?.type !== 'mutation_preview') return []
  const data = { ...args, ...result.data }
  const facts = Object.entries(AI_PREVIEW_FIELDS).filter(([key]) =>
    ['string', 'number'].includes(typeof data[key]) && String(data[key]).trim()
  ).map(([key, label]) => ({
    label,
    value: key === 'status' ? AI_PREVIEW_STATUSES[data[key]] || String(data[key]) : String(data[key])
  }))
  for (const [key, label] of [['product', '成品'], ['material', '物料'], ['oldMaterial', '原物料'],
    ['newMaterial', '新物料'], ['sourceMaterial', '来源物料'], ['addedMaterial', '添加物料'],
    ['removedMaterial', '移除物料'], ['referenceProduct', '参考成品']]) {
    const text = [data[key]?.code, data[key]?.name, data[key]?.specs].filter(Boolean).join(' · ')
    if (text) facts.push({ label, value: text })
  }
  const referenceMaterial = data.referenceMaterial
  const referenceText = [referenceMaterial?.code, referenceMaterial?.name, referenceMaterial?.specs,
    referenceMaterial?.unit].filter(value => ['string', 'number'].includes(typeof value) && String(value).trim()).join(' · ')
  if (referenceText) facts.push({ label: '参考物料（仅供建档参考）', value: referenceText })
  for (const [count, label] of [
    [data.removedCount, '移除子级明细数'],
    [data.removedMaterial?.removedCount, '移除明细数（含本行及子级）']
  ]) {
    if (Number.isSafeInteger(count) && count >= 0) facts.push({ label, value: String(count) })
  }
  if (Array.isArray(data.referenceChanges)) {
    for (const change of data.referenceChanges) {
      if (!change || typeof change !== 'object') continue
      const description = typeof change.description === 'string' ? change.description.trim() : ''
      const material = [change.materialCode, change.materialName].filter(Boolean).join(' · ') || '子件'
      const previous = positiveId(change.previousBomId) ? `BOM #${positiveId(change.previousBomId)}` : '无引用'
      const next = positiveId(change.nextBomId) ? `BOM #${positiveId(change.nextBomId)}` : '无引用'
      const version = ['string', 'number'].includes(typeof change.nextVersion) && String(change.nextVersion).trim()
        ? `（版本 ${change.nextVersion}）` : ''
      facts.push({ label: '子BOM引用变更', value: description || `${material}：${previous} → ${next}${version}` })
    }
  }
  return facts
}

function previewItems(result) {
  if (result?.type !== 'mutation_preview') return []
  const data = result.data || {}
  const items = [data.adjustments, data.items, data.previewItems].filter(Array.isArray).flat()
  return items.filter(item => item && typeof item === 'object').map(item => {
    const previous = item.oldQty ?? item.oldQuantity
    const next = item.newQty ?? item.newQuantity
    return {
      material: [item.materialCode ?? item.material_code ?? item.code ?? item.material?.code,
        item.materialName ?? item.material_name ?? item.name ?? item.material?.name,
        item.specs ?? item.materialSpecs ?? item.material_specs].filter(Boolean).join(' · '),
      quantity: next !== undefined ? `${previous ?? '—'} → ${next}` : String(item.quantity ?? ''),
      unit: (typeof item.unit === 'string' ? item.unit : item.unit?.name) || item.unitName || item.unit_name || ''
    }
  })
}

export function normalizeMobileAiReceipts(payload = {}) {
  const tools = String(payload.toolUsed || '').split(',').map(tool => tool.trim()).filter(Boolean)
  const items = Array.isArray(payload.toolResult) ? payload.toolResult.slice(0, 4)
    : payload.toolResult ? [{ tool: tools[0] || '', args: payload.toolArgs, result: payload.toolResult }]
      : tools.map(tool => ({ tool, result: null }))
  return items.map((item, index) => {
    const tool = typeof item?.tool === 'string' ? item.tool : tools[index] || ''
    const result = item?.result && typeof item.result === 'object' ? item.result : null
    const data = result?.data && !Array.isArray(result.data) ? result.data : {}
    const terminal = isMobileAiOperationNotExecuted(result)
    const state = getMobileAiReceiptState(result)
    const records = [
      { label: 'BOM ID', id: positiveId(data.bomId) },
      { label: '采购申请 ID', id: positiveId(data.requisitionId) },
      { label: '物料 ID', id: positiveId(data.materialId ?? data.newMaterial?.id ?? (tool === 'create_material' ? data.id : null)) },
      { label: '出库单 ID', id: positiveId(data.outboundId) },
      { label: '入库单 ID', id: positiveId(data.inboundId) }
    ].filter(record => record.id !== null)
    let targetRoute = receiptRoute(result, tool, item?.args)
    if (tool.startsWith('query_')) targetRoute = appendAiBusinessHandoff(targetRoute, item?.args || {}, result?.pagination || data.pagination || data)
    if (result?.success === true && result?.executed === true) {
      if (tool === 'create_material' && positiveId(data.id)) targetRoute = `/basedata/materials/${positiveId(data.id)}`
      if (tool === 'clone_material_and_bom' && positiveId(data.bomId)) targetRoute = `/basedata/boms/${positiveId(data.bomId)}`
      if (tool === 'create_purchase_requisition' && positiveId(data.requisitionId)) targetRoute = `/purchase/requisitions/${positiveId(data.requisitionId)}`
    }
    const bomQuery = result?.type === 'bom_details'
    const bomMutation = Object.hasOwn(AI_BOM_MUTATION_TYPES, tool)
    if (bomQuery || tool === 'query_product_bom_details' || bomMutation) {
      const savedBomId = positiveId(data.bomId)
      const completed = result?.success === true && ['completed', 'draft'].includes(state.code) &&
        !result.awaitingConfirmation && (bomQuery ? result.executed !== false
          : bomMutation && result.executed === true &&
            (!result.type || result.type === AI_BOM_MUTATION_TYPES[tool]))
      // Use the returned saved/read BOM, including a derived draft. An old
      // request pin or an unfinished result cannot select a different version.
      targetRoute = completed && savedBomId ? `/basedata/boms/${savedBomId}` : '/basedata/boms'
    }
    return {
      tool, args: item?.args || null, result,
      label: AI_TOOL_LABELS[tool] || tool || AI_CHAT_CONFIG.DEFAULT_TOOL_LABEL,
      state, records, targetRoute,
      previewFacts: previewFacts(result, item?.args),
      previewItems: previewItems(result),
      queryDetails: normalizeMobileAiQueryDetails(result, tool),
      mutationDetails: normalizeMobileAiMutationDetails(result, tool),
      operationId: typeof result?.operationId === 'string' && AI_OPERATION_ID_PATTERN.test(result.operationId) ? result.operationId : '',
      confirmationToken: !terminal && typeof result?.confirmationToken === 'string' && AI_CONFIRMATION_TOKEN_PATTERN.test(result.confirmationToken) ? result.confirmationToken : '',
      expiresAt: !terminal && typeof result?.expiresAt === 'string' ? result.expiresAt : '',
      targetName: result?.targetName || '业务页面',
      message: typeof result?.message === 'string' ? result.message : '',
      busy: false, error: '', terminal, outcomeUnknown: false
    }
  })
}

/**
 * AI 会话交互控制配置与界面常量
 */
export const AI_CHAT_CONFIG = Object.freeze({
  /** 覆盖后台 100 秒的推理和工具执行预算 */
  REQUEST_TIMEOUT_MS: 120000,
  /** 历史按页加载，模型上下文由服务器管理 */
  HISTORY_PAGE_SIZE: 60,
  /** 与后端输入边界一致 */
  MAX_MESSAGE_LENGTH: 8000,
  /** 输入框最小高度 (px) */
  TEXTAREA_MIN_HEIGHT: 38,
  /** 输入框自适应最大高度 (px) */
  TEXTAREA_MAX_HEIGHT: 100,
  /** 移动端弹窗视口高度百分比 */
  POPUP_HEIGHT: '90%',
  /** 工具调用未命中字典时的默认展示标签 */
  DEFAULT_TOOL_LABEL: '智能业务分析',
  /** 模型无回复时的友好兜底 */
  FALLBACK_REPLY: 'Kopilot 未返回具体回复内容。',
  /** 默认网络连接或超时提示文案 */
  DEFAULT_NETWORK_ERROR: '网络连接或 AI 智能体响应超时，请重试',
  /** Markdown 过滤后空文本兜底提示 */
  EMPTY_CONTENT_FALLBACK: '已直连 MES 服务完成数据查询，暂无可展示的文本内容。'
})
