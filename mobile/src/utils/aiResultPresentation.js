const FIELD_LABELS = Object.freeze({
  id: 'ID', code: '编码', name: '名称', specs: '规格', status: '状态', type: '类型',
  materialId: '物料ID', materialCode: '物料编码', materialName: '物料名称', materialSpecs: '物料规格',
  productId: '产品ID', productCode: '产品编码', productName: '产品名称', productSpecs: '产品规格',
  product: '产品', productA: '产品A', productB: '产品B', material: '物料',
  unit: '单位', unitName: '单位', unitId: '单位ID', quantity: '数量', baseQuantity: '基数',
  quantityA: 'A用量', quantityB: 'B用量', difference: '用量差', available: '可用库存',
  required: '需求数量', shortage: '缺料数量', unitCost: '单位成本', subtotal: '小计',
  safetyStock: '安全库存', currentStock: '当前库存', stockQuantity: '库存数量',
  warehouseName: '仓库', locationName: '库位', batchNumber: '批次',
  totalItems: '明细总数', totalCount: '总数', productCount: '产品数', bomCount: 'BOM数',
  referenceCount: '引用处数', sameCount: '相同项数', differenceCount: '差异项数',
  shortageCount: '缺料项数', planQuantity: '计划套数', maxProducibleSets: '最大可产套数',
  knownMaterialCost: '已维护物料成本', missingPriceCount: '缺价项数', complete: '成本是否完整',
  hasMore: '还有更多记录', consensusNote: '候选共识说明', version: '版本', bomId: 'BOM ID',
  requisitionId: '采购申请ID', requisitionNumber: '采购申请单号', requisitionNo: '采购申请单号',
  orderNo: '订单号', orderNumber: '订单号', receiptNo: '收料单号', receiptNumber: '收料单号',
  taskId: '任务ID', taskNo: '任务号', taskNumber: '任务号', planNo: '计划号',
  reportNo: '报工单号', operator: '操作工', operatorName: '操作工',
  inspectionNo: '检验单号', inspectionType: '检验类型', inspectionResult: '检验结果',
  price: '单价', costPrice: '成本单价', materialType: '物料类型', drawingNo: '图号', colorCode: '色号', locationDetail: '库位明细',
  equipmentCode: '设备编号', equipmentName: '设备名称', model: '型号',
  location: '位置', responsiblePerson: '负责人', responsiblePersonName: '负责人',
  customerName: '客户', supplierName: '供应商', amount: '金额', totalAmount: '总金额',
  goodQuantity: '良品数', qualifiedQuantity: '合格数', defectiveQuantity: '不良数',
  approvalStatus: '审核状态', createdAt: '创建时间', updatedAt: '更新时间',
  bomStatus: 'BOM状态', isDraft: '是否草稿', unitQuantity: '单台用量', isCritical: '关键件', position: '位置',
  remarks: '说明', remark: '说明', note: '查询范围说明', hasBom: '已建BOM',
  category: '物料分类', productCategory: '产品分类', materialSource: '物料来源',
  codeRule: '编码规则', bomAction: 'BOM处理', bomCloned: '已复制BOM',
  clonedDetailsCount: 'BOM明细数', detailsCount: 'BOM明细数', itemsCount: 'BOM明细数',
  autoMatched: '自动匹配', parentId: '父级明细编号', level: '层级',
  refBomId: '引用BOM编号', hasSubBom: '引用子BOM',
  oldQuantity: '原单台用量', newQuantity: '新单台用量', finalQuantity: '最终单台用量',
  oldQty: '原单台用量', newQty: '调整后单台用量',
  inspectionMethod: '检验方式', supplier: '供应商', productionGroup: '生产组', manager: '负责人',
  unitQty: '单台用量',
  removedCount: '移除子级明细数', remainingCount: '剩余明细数', actionMode: '处理方式',
  draftDerived: '由已审核版本派生草稿',
  replacedCount: '替换原件数', mergedCount: '合并明细数', replacementQuantity: '替换单台用量',
  materialQty: 'BOM用量', previousBomId: '原引用BOM编号', previousVersion: '原引用版本',
  nextBomId: '新引用BOM编号', nextVersion: '新引用版本', description: '变更说明',
  total: '匹配总数', page: '当前页', pageSize: '每页条数', totalPages: '总页数',
  taskCode: '任务号', planNumber: '计划号', reportTime: '报工时间', reportDate: '报工日期',
  workHours: '工时', completedQuantity: '完成数量', reportQuantity: '报工数量', requester: '申请人',
  unitPrice: '单价', minStock: '最低库存', supplierId: '供应商编号', locationId: '库位编号',
  invoiceNo: '发票号', invoiceNumber: '发票号', balance: '余额', paidAmount: '已付金额',
  receivedAmount: '已收金额', remainingAmount: '剩余金额', orderDate: '订单日期', deliveryDate: '交付日期',
  dueDate: '到期日期', startDate: '开始日期', endDate: '结束日期', result: '检验结果',
  defectDescription: '缺陷说明', disposition: '处置方式', installationLocation: '安装位置',
  reservedQuantity: '预留数量', availableQuantity: '可用数量', receivedQuantity: '已收数量',
  inspectionDate: '检验日期', warehouseCode: '仓库编码', customerCode: '客户编码',
  supplierCode: '供应商编码', progress: '进度', pagination: '分页信息',
  actualHours: '工时', processName: '工序', sequence: '工序顺序', standardHours: '标准工时', plannedQuantity: '计划数量',
  planCode: '计划号', planName: '计划名称', requestDate: '申请日期', receiptDate: '收料日期',
  inspectionStatus: '检验状态', unqualifiedQuantity: '不合格数', sampleQuantity: '抽检数量',
  itemName: '物料名称', itemCode: '物料编码', itemSpecs: '物料规格', referenceNo: '关联单号',
  specification: '规格', balanceAmount: '余额', amountExcludingTax: '不含税金额', currencyCode: '币种', exchangeRate: '汇率',
  relatedOrderNo: '关联订单号', totalPrice: '明细金额', categoryName: '物料分类', maxStock: '最高库存',
  materials: '物料明细', statistics: '统计', pendingCount: '待处理数', draftCount: '草稿数',
  approvedCount: '已审核数', completedCount: '已完成数', submittedCount: '已提交数', cancelledCount: '已取消数', inspectedCount: '已检验数',
  invoiceDate: '发票日期', taxAmount: '税额', taxRate: '税率', terms: '付款条款', notes: '备注',
  sourceType: '来源类型', sourceId: '来源单据编号', relatedOrderId: '关联订单编号',
  voucherId: '凭证编号', voucherNumber: '凭证号', voucherWord: '凭证字', voucherEntryNumber: '凭证流水号', voucherDisplayNumber: '凭证显示号',
  createdBy: '创建人编号', updatedBy: '更新人编号', approvedBy: '审核人编号', approvedByName: '审核人', approvedAt: '审核时间',
  customerId: '客户编号', customerInvoiceNumber: '客户发票号', supplierInvoiceNumber: '供应商发票号',
  expectedDeliveryDate: '预计交付日期', contractCode: '合同号',
  overdueSummary: '逾期核对', asOfDate: '核对截止日', filteredToOverdue: '仅显示逾期订单',
  baseMatchCount: '基础筛选订单数', matchedCount: '匹配订单数', overdueCount: '逾期未完成订单数',
  pendingDeliveryOverdueCount: '逾期未交足订单数', receivedButOpenOverdueCount: '逾期已交足待处理订单数',
  unknownFulfillmentOverdueCount: '逾期交付情况待核对订单数', missingDeliveryDateCount: '未设置交期订单数',
  openMissingDeliveryDateCount: '未完成且缺交期订单数', assessmentStatus: '交期核对状态',
  criteria: '逾期判定', deliveryDatePolicy: '交期取值规则', statisticsScope: '统计范围',
  isOverdue: '是否逾期', overdueDays: '逾期天数', fulfillmentStage: '交付阶段',
  itemCount: '物料明细数', pendingDeliveryItemCount: '未交足明细数', invalidQuantityItemCount: '数量异常明细数'
})

const SECTION_LABELS = Object.freeze({
  items: '明细', rows: '查询记录', list: '查询记录', records: '查询记录', data: '查询记录',
  directParents: '直接引用明细', differences: 'BOM差异明细', shortages: '缺料明细',
  variants: '共识候选型号', receivables: '应收账款', payables: '应付账款', materials: '物料明细'
})

const PAGE_QUERY_TOOLS = new Set([
  'query_product_bom_details',
  'query_materials', 'query_inventory_stock', 'query_production_tasks', 'query_production_plans',
  'query_production_reporting', 'query_equipment', 'query_sales_orders', 'query_purchase_orders',
  'query_purchase_requisitions', 'query_purchase_receipts', 'query_quality_records',
  'query_quality_inspections', 'query_nonconforming_actions', 'query_finance_overview'
])

const camelKey = key => key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
const privateField = key => /^(confirmation_?token|access_?token|refresh_?token|password|secret|api_?key)$/i.test(key)
const BUSINESS_STATUSES = Object.freeze({ active: '启用', inactive: '停用', draft: '草稿', unapproved: '未审核',
  approved: '已审核', pending: '待处理', submitted: '待提交', confirmed: '已确认', in_progress: '进行中',
  in_production: '生产中', allocated: '已分配', completed: '已完成', cancelled: '已取消', deleted: '已删除',
  rejected: '已驳回', processing: '处理中', ready_to_ship: '待发货', shipped: '已发货', delivered: '已交付',
  normal: '正常', idle: '闲置', offline: '离线', maintenance: '保养中', repair: '维修中', scrapped: '报废',
  inspected: '已检验', preparing: '备料中', material_issued: '已发料', warehousing: '入库中', warehoused: '已入库', inspection: '检验中',
  received: '已收货', inspecting: '检验中', partial_received: '部分收货' })
const BUSINESS_VALUES = Object.freeze({ incoming: '来料检验', process: '过程检验', final: '成品检验',
  qualified: '合格', unqualified: '不合格', passed: '合格', failed: '不合格', rework: '返工', scrap: '报废', return: '退回' })
const DELIVERY_STAGES = Object.freeze({ pending_delivery: '未交足', received_but_open: '已交足，待检验/入库',
  no_items: '缺少明细，需核对', invalid_items: '数量异常，需核对', completed: '已完成', cancelled: '已取消' })
const DEADLINE_ASSESSMENTS = Object.freeze({ no_matching_orders: '无匹配订单',
  missing_delivery_dates: '部分订单缺交期，需核对', evaluated: '已核对' })
const collectionKeys = new Set(['items', 'list', 'rows', 'records', 'data', 'materials'])
const collectionValue = value => Array.isArray(value) ? value.map(collectionValue)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
    .filter(([key]) => !privateField(key)).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, collectionValue(item)])) : value
const sameCollection = (a, b) => JSON.stringify(collectionValue(a)) === JSON.stringify(collectionValue(b))
const collectionsFor = value => Object.entries(value).filter(([key, item], index, entries) =>
  !(Array.isArray(item) && collectionKeys.has(camelKey(key)) && entries.slice(0, index).some(([previous, candidate]) =>
    collectionKeys.has(camelKey(previous)) && Array.isArray(candidate) && sameCollection(item, candidate))))

function safeValue(value) {
  if (Array.isArray(value)) return value.map(safeValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !privateField(key))
      .map(([key, item]) => [key, safeValue(item)]))
  }
  return value
}

export function displayMobileAiValue(value) {
  if (value === null || value === undefined || value === '') return '—'
  if (value === true) return '是'
  if (value === false) return '否'
  return typeof value === 'object' ? JSON.stringify(safeValue(value)) : String(value)
}

function fieldsFor(value, depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [{ label: '内容', value: displayMobileAiValue(value) }]
  }
  return collectionsFor(value).filter(([key]) => !privateField(key)).flatMap(([key, item]) => {
    const name = camelKey(key)
    const label = FIELD_LABELS[name] || SECTION_LABELS[name] || key
    if (depth < 3 && item && typeof item === 'object' && !Array.isArray(item)) {
      return fieldsFor(item, depth + 1).map(field => ({ ...field, label: `${label} · ${field.label}` }))
    }
    const shown = ['status', 'bomStatus', 'approvalStatus', 'inspectionStatus', 'taskStatus'].includes(name) ? BUSINESS_STATUSES[item] || item
      : ['result', 'inspectionType', 'disposition'].includes(name) ? BUSINESS_VALUES[item] || item
        : name === 'fulfillmentStage' ? DELIVERY_STAGES[item] || item
          : name === 'assessmentStatus' ? DEADLINE_ASSESSMENTS[item] || item : item
    const content = Array.isArray(item) && depth < 3
      ? item.map(row => fieldsFor(row, depth + 1).map(field => `${field.label}：${field.value}`).join('，')).join('\n')
      : displayMobileAiValue(shown)
    return [{ label, value: content }]
  })
}

const DOCUMENT_CODE_FIELDS = new Set(['requisitionNumber', 'requisitionNo', 'receiptNo', 'receiptNumber',
  'reportNo', 'orderNo', 'orderNumber', 'inspectionNo', 'invoiceNo', 'invoiceNumber', 'taskCode', 'taskNumber', 'taskNo', 'planCode', 'planNumber', 'planNo'])
const PRIMARY_CODE_FIELDS = Object.freeze({
  query_purchase_receipts: ['receiptNo', 'receiptNumber'], query_purchase_requisitions: ['requisitionNumber', 'requisitionNo'],
  query_purchase_orders: ['orderNo', 'orderNumber'], query_sales_orders: ['orderNo', 'orderNumber'],
  query_production_reporting: ['reportNo'], query_production_tasks: ['taskCode', 'taskNumber', 'taskNo', 'code'],
  query_production_plans: ['planCode', 'planNumber', 'planNo', 'code'], query_equipment: ['equipmentCode', 'code'],
  query_finance_overview: ['invoiceNumber', 'invoiceNo']
})
function identityFor(row, tool = '') {
  const record = canonicalFields(row)
  const keys = [...(PRIMARY_CODE_FIELDS[tool] || []), 'receiptNo', 'receiptNumber', 'reportNo', 'inspectionNo',
    'invoiceNo', 'invoiceNumber', 'orderNo', 'orderNumber', 'requisitionNumber', 'requisitionNo', 'taskCode', 'taskNumber', 'taskNo',
    'planCode', 'planNumber', 'planNo', 'equipmentCode', 'code', 'materialCode', 'productCode']
  const key = keys.find(key => typeof record[key] === 'string' && record[key].trim())
  const code = key ? record[key].trim() : ''
  const codeLabel = DOCUMENT_CODE_FIELDS.has(key) || (key === 'code' && ['query_production_tasks', 'query_production_plans'].includes(tool))
    ? '单号' : tool === 'query_equipment' || key === 'equipmentCode' ? '编号' : '编码'
  return { code, codeLabel }
}
const codeFor = (row, tool = '') => identityFor(row, tool).code

function candidateRows(result) {
  const rows = Array.isArray(result?.candidates) ? result.candidates
    : Array.isArray(result?.data?.candidates) ? result.data.candidates : []
  return rows.map((row, index) => ({ key: `${codeFor(row)}:${index}`, code: codeFor(row), fields: fieldsFor(row) }))
}

function purchaseOrderFacts(result, tool, data, allFacts) {
  const summary = data?.overdueSummary
  if (result.success !== true || result.executed === true ||
    !(result.type === 'purchase_orders' || (!result.type && tool === 'query_purchase_orders')) ||
    !summary || typeof summary !== 'object' || Array.isArray(summary)) {
    return { facts: allFacts, fullFacts: [], factGroups: [], fullFactGroups: [] }
  }
  const query = { key: 'query', title: '查询信息', fields: [] }
  const overdue = { key: 'overdue', title: '逾期概况', fields: [] }
  const statistics = { key: 'statistics', title: '其他统计', fields: [] }
  const rules = { key: 'rules', title: '判定规则', fields: [] }
  const source = (value, label, prefix = label) => ({ record: canonicalFields(value), label, prefix })
  const sources = {
    pagination: source(result.pagination, '分页信息', null),
    data: source(data, '查询结果', ''),
    dataPagination: source(data.pagination, '分页信息'),
    statistics: source(data.statistics, '统计'),
    summary: source(summary, '逾期核对')
  }
  const identity = fact => JSON.stringify([fact.label, fact.value])
  const consumed = new Set()
  const addField = (group, key, sourceNames) => {
    const values = new Set()
    for (const name of sourceNames) {
      const current = sources[name]
      const aliases = key === 'total' ? ['total', 'matchedCount'] : [key]
      for (const alias of aliases) {
        if (!Object.hasOwn(current.record, alias)) continue
        const raw = current.record[alias]
        if (raw !== null && !['string', 'number', 'boolean'].includes(typeof raw)) continue
        const value = fieldsFor({ [alias]: raw })[0].value
        if (current.prefix !== null) {
          consumed.add(identity({ label: [current.prefix, FIELD_LABELS[alias]].filter(Boolean).join(' · '), value }))
        }
        if (values.has(value)) continue
        const label = FIELD_LABELS[key]
        if (values.size === 0) group.fields.push({ label, value })
        else statistics.fields.push({ label: `${label}（${current.label}）`, value })
        values.add(value)
      }
    }
  }
  for (const key of ['asOfDate', 'filteredToOverdue', 'baseMatchCount']) {
    addField(query, key, ['summary', 'statistics', 'data'])
  }
  for (const key of ['total', 'page', 'pageSize', 'totalPages']) {
    addField(query, key, ['pagination', 'data', 'dataPagination', 'statistics', 'summary'])
  }
  for (const key of ['overdueCount', 'pendingDeliveryOverdueCount', 'receivedButOpenOverdueCount',
    'unknownFulfillmentOverdueCount', 'missingDeliveryDateCount', 'openMissingDeliveryDateCount']) {
    addField(overdue, key, ['statistics', 'summary', 'data'])
  }
  addField(overdue, 'assessmentStatus', ['summary', 'statistics', 'data'])
  for (const key of ['totalAmount', 'pendingCount', 'approvedCount', 'completedCount']) {
    addField(statistics, key, ['statistics', 'data', 'summary'])
  }
  for (const key of ['criteria', 'deliveryDatePolicy', 'statisticsScope']) {
    addField(rules, key, ['summary', 'data', 'statistics'])
  }
  // Consume only the exact source facts represented above; unrelated nested
  // values keep their paths rather than being deduplicated by their numbers.
  const remaining = new Map()
  for (const fact of allFacts) {
    if (consumed.has(identity(fact))) continue
    const prefix = fact.label.split(' · ').length === 2
      ? fact.label.match(/^(统计|逾期核对|分页信息) · /) : null
    const label = prefix ? fact.label.slice(prefix[0].length) : fact.label
    const values = remaining.get(label) || new Set()
    if (values.has(fact.value)) continue
    statistics.fields.push({ label: values.size ? `${label}（${prefix?.[1] || '查询结果'}）` : label, value: fact.value })
    values.add(fact.value)
    remaining.set(label, values)
  }
  return { facts: [], fullFacts: [],
    factGroups: [query, overdue].filter(group => group.fields.length),
    fullFactGroups: [statistics, rules].filter(group => group.fields.length) }
}

export function normalizeMobileAiQueryDetails(result, tool = '') {
  const candidates = candidateRows(result)
  const details = { facts: [], fullFacts: [], factGroups: [], fullFactGroups: [], sections: [], candidates, scope: '', candidatesScope: '' }
  if (candidates.length) {
    details.candidatesScope = result.hasMoreCandidates === true || result.candidatesComplete === false
      ? `已展示服务返回的 ${candidates.length} 个候选，仍可能有更多匹配；请按准确编码核对。`
      : `已展示服务返回的 ${candidates.length} 个候选，请选择准确编码后继续提问。`
  }
  if (!result || result.type === 'mutation_preview' || result.type === 'navigation' || result.executed === true || result.success !== true || savedBomReceipt(result, tool)) return details
  const editableBom = result.type === 'bom_details' || tool === 'query_product_bom_details'
  const materialQuery = tool === 'query_materials' || result.type === 'materials'
  const rawData = result.data
  const data = editableBom && rawData && !Array.isArray(rawData) && [0, 1, '0', '1'].includes(rawData.status)
    ? { ...rawData, status: Number(rawData.status) === 1 ? 'active' : 'inactive' } : rawData
  if (data === null || data === undefined) return details
  const walk = (value, path = []) => {
    if (Array.isArray(value)) {
      const bomRows = editableBom && camelKey(path.at(-1) || '') === 'items'
      const title = bomRows ? (data?.bomStatus === 'draft' || data?.approvalStatus === 'unapproved' || data?.isDraft === true
        ? '当前BOM草稿原始明细' : 'BOM原始明细')
        : path.filter(key => key !== 'data').map(key => SECTION_LABELS[camelKey(key)] || FIELD_LABELS[camelKey(key)] || key).join(' · ') || '查询明细'
      details.sections.push({ key: path.join('.') || 'rows', title,
        rows: value.map((row, index) => ({ key: `${codeFor(row, tool)}:${index}`, ...identityFor(row, tool),
          ...(materialQuery && !bomRows ? materialQueryPresentation(row) : {
            fields: bomRows ? mutationFields(bomDetailRow(row), [...bomFields, 'position', 'remark', 'isCritical'], 'bom_details') : fieldsFor(row)
          }) })) })
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of collectionsFor(value)) {
        if (privateField(key) || camelKey(key) === 'candidates') continue
        if (key === 'success' && ['receivables', 'payables'].includes(path.at(-1))) continue
        if (Array.isArray(item) || (item && typeof item === 'object' && ['data', 'receivables', 'payables'].includes(camelKey(key)))) walk(item, [...path, key])
        else details.facts.push(...fieldsFor({ [key]: item }).map(field => ({ ...field,
          label: [...path.filter(part => part !== 'data').map(part => SECTION_LABELS[camelKey(part)] || FIELD_LABELS[camelKey(part)] || part), field.label].join(' · ') })))
      }
    } else details.facts.push({ label: '内容', value: displayMobileAiValue(value) })
  }
  walk(data)
  Object.assign(details, purchaseOrderFacts(result, tool, data, details.facts))
  const rowCount = details.sections.reduce((count, section) => count + section.rows.length, 0)
  if (PAGE_QUERY_TOOLS.has(tool) || result.pagination) {
    const page = result.pagination?.page ?? result.pagination?.currentPage ?? data?.pagination?.page ?? data?.page ??
      data?.receivables?.pagination?.page ?? data?.payables?.pagination?.page ?? 1
    details.scope = `当前筛选的第 ${page} 页，已展示服务返回的 ${rowCount} 条记录；更多记录请到业务页面查看。`
  } else {
    const total = data?.totalItems ?? data?.differenceCount ?? data?.shortageCount ?? data?.referenceCount
    details.scope = `已展示服务返回的全部 ${rowCount} 条明细。`
    if ((Number.isSafeInteger(total) && total > rowCount) || data?.hasMore === true) {
      details.scope = `已展示服务返回的 ${rowCount} 条明细${Number.isSafeInteger(total) ? `，匹配总数 ${total}` : ''}；其余明细请到业务页面查看。`
    }
  }
  if (typeof result.note === 'string' && result.note.trim()) details.scope += ` ${result.note.trim()}`
  if (editableBom) details.scope += ' 单台用量 = BOM用量 ÷ 基数。'
  return details
}

const MUTATION_TITLES = Object.freeze({
  material_cloned: '物料与 BOM 保存结果',
  material_created: '物料建档结果',
  bom_quantity_updated: 'BOM用量保存结果',
  bom_material_replaced: 'BOM子件替换结果',
  bom_material_added: 'BOM子件新增结果',
  bom_material_deleted: 'BOM子件移除结果',
  purchase_requisition_created: '采购申请草稿保存结果', purchase_requisition_deleted: '采购申请删除结果'
})

const MUTATION_TYPES = Object.freeze({
  clone_material_and_bom: 'material_cloned', create_material: 'material_created',
  update_bom_material_quantity: 'bom_quantity_updated', replace_bom_material: 'bom_material_replaced',
  add_bom_material: 'bom_material_added', delete_bom_material: 'bom_material_deleted',
  create_purchase_requisition: 'purchase_requisition_created', delete_purchase_requisition: 'purchase_requisition_deleted'
})

const MATERIAL_TYPE_LABELS = Object.freeze({
  finished_goods: '成品', finished_product: '成品', finished: '成品', product: '成品',
  semi_finished: '半成品', semi_finished_goods: '半成品', semi: '半成品',
  component: '零部件', part: '零部件', parts: '零部件', auxiliary: '零部件',
  raw_material: '原材料', raw_materials: '原材料', raw: '原材料',
  packaging: '包装物', package: '包装物', packing: '包装物',
})
const materialTypeLabel = value => {
  const type = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return Object.hasOwn(MATERIAL_TYPE_LABELS, type) ? MATERIAL_TYPE_LABELS[type] : ''
}
const newMaterialLabel = value => materialTypeLabel(value) ? `新增${materialTypeLabel(value)}` : '新物料'

const MUTATION_STATUSES = Object.freeze({
  ...BUSINESS_STATUSES
})

function savedBomReceipt(result, tool = '') {
  const type = result?.type || MUTATION_TYPES[tool]
  if (result?.success !== true || !Object.hasOwn(MUTATION_TITLES, type) || !type.startsWith('bom_')) return false
  if (result.requiresConfirmation || result.confirmationRequired || result.awaitingConfirmation ||
    result.status === 'pending_confirmation' || result.outcomeUnknown || result.outcome === 'unknown') return false
  if (result.executed === true) return true
  return result.executed === undefined && !result.operationId && !result.data?.operationId && !result.data?.operation_id
}

const canonicalFields = value => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).map(([key, item]) => [camelKey(key), item])) : {}
const presentScalar = value => value !== undefined && value !== null && value !== '' &&
  ['string', 'number', 'boolean'].includes(typeof value)
const identityFields = ['code', 'name', 'specs', 'unit', 'materialType', 'autoMatched']
const bomFields = ['materialCode', 'materialName', 'specs', 'materialQty', 'baseQuantity', 'unitQty', 'unit', 'level', 'parentId', 'hasSubBom', 'refBomId']
const materialQueryFields = ['code', 'name', 'specs', 'unit', 'status', 'materialType', 'category', 'productCategory',
  'materialSource', 'locationName', 'productionGroup', 'manager', 'inspectionMethod', 'supplier',
  'stockQuantity', 'safetyStock', 'minStock', 'maxStock', 'price', 'costPrice', 'taxRate',
  'hasBom', 'bomId', 'material', 'drawingNo', 'colorCode', 'locationDetail', 'remark']
const quantityFormat = new Intl.NumberFormat('zh-CN', { useGrouping: false, maximumSignificantDigits: 15 })
function materialQueryRow(value) {
  const row = canonicalFields(value)
  const name = (field, alias) => row[alias] ?? (typeof row[field] === 'object' ? row[field]?.name : row[field])
  const status = [0, 1, '0', '1'].includes(row.status) ? Number(row.status) === 1 ? 'active' : 'inactive' : row.status
  const hasBom = [0, 1, '0', '1'].includes(row.hasBom) ? Number(row.hasBom) === 1 : row.hasBom
  return { ...row, code: row.code ?? row.materialCode, name: row.name ?? row.materialName,
    specs: row.specs ?? row.materialSpecs ?? row.specification, status, hasBom,
    unit: name('unit', 'unitName'), category: name('category', 'categoryName'),
    productCategory: name('productCategory', 'productCategoryName'), materialSource: name('materialSource', 'materialSourceName'),
    locationName: name('location', 'locationName'), productionGroup: name('productionGroup', 'productionGroupName'),
    manager: name('manager', 'managerName'), inspectionMethod: name('inspectionMethod', 'inspectionMethodName'),
    supplier: name('supplier', 'supplierName') ?? row.supplierCode,
    stockQuantity: row.stockQuantity ?? row.currentStock,
    materialType: materialTypeLabel(row.materialType) || row.materialType }
}
const materialQueryMetadata = new Set(['id', 'materialId', 'productId', 'parentId', 'categoryId', 'productCategoryId',
  'unitId', 'materialSourceId', 'inspectionMethodId', 'supplierId', 'locationId', 'productionGroupId', 'managerId',
  'managerUsername', 'deletedAt', 'createdBy', 'updatedBy', 'pagination', 'hasMore', 'operationId', 'expiresAt', 'workbenchRevision'])
const materialQueryAliases = Object.freeze({ materialCode: 'code', materialName: 'name', materialSpecs: 'specs', specification: 'specs',
  unitName: 'unit', categoryName: 'category', productCategoryName: 'productCategory', materialSourceName: 'materialSource',
  location: 'locationName', productionGroupName: 'productionGroup', managerName: 'manager', inspectionMethodName: 'inspectionMethod',
  supplierName: 'supplier', supplierCode: 'supplier', currentStock: 'stockQuantity' })
function publicMaterialQueryValue(value) {
  if (Array.isArray(value)) return value.map(publicMaterialQueryValue)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !materialQueryMetadata.has(camelKey(key)) && !privateField(key))
      .map(([key, item]) => [key, publicMaterialQueryValue(item)]))
  }
  return value
}
function materialQueryPresentation(value) {
  const raw = canonicalFields(value)
  const record = materialQueryRow(value)
  const fields = materialQueryFields.flatMap(key => {
    if (record[key] === undefined) return []
    return presentScalar(record[key]) ? mutationFields(record, [key], 'materials')
      : fieldsFor({ [key]: publicMaterialQueryValue(record[key]) })
  })
  const transformed = new Set(['status', 'hasBom', 'materialType'])
  for (const [key, item] of Object.entries(raw)) {
    if (privateField(key) || materialQueryMetadata.has(key)) continue
    const target = materialQueryAliases[key] || key
    if (materialQueryFields.includes(target)) {
      if (item && typeof item === 'object' && !Array.isArray(item) && presentScalar(record[target])) {
        const remaining = publicMaterialQueryValue(item)
        if (displayMobileAiValue(remaining.name) === displayMobileAiValue(record[target])) delete remaining.name
        if (Object.keys(remaining).length) fields.push(...fieldsFor({ [target]: remaining }))
      } else if (item && typeof item === 'object' && (record[target] === undefined || record[target] === null)) {
        fields.push(...fieldsFor({ [target]: publicMaterialQueryValue(item) }))
      } else if (!transformed.has(key) && presentScalar(item) && presentScalar(record[target]) &&
        displayMobileAiValue(item) !== displayMobileAiValue(record[target])) {
        fields.push({ label: `${FIELD_LABELS[target] || target}（${materialQueryAliases[key] ? '返回别名' : '原始返回值'}）`, value: displayMobileAiValue(item) })
      }
      continue
    }
    fields.push(...fieldsFor({ [key]: publicMaterialQueryValue(item) }))
  }
  const summaryFields = ['编码', '名称', '规格', '单位', '状态', '库存数量'].map(label => fields.find(field => field.label === label)).filter(Boolean)
  const detailFields = fields.filter(field => !summaryFields.includes(field))
  const identity = [identityFor(value).code, record.name].filter(presentScalar).join(' · ')
  const copyText = [`物料档案${identity ? `：${identity}` : ''}`, ...fields.map(field =>
    `${field.label}：${String(field.value).replace(/\r\n?/g, '\n').replace(/\n/g, '\n  ')}`)].join('\n')
  return { fields, summaryFields, detailFields, copyText }
}
function bomDetailRow(value) {
  const row = canonicalFields(value)
  const quantity = Number(row.quantity)
  const base = Number(row.baseQuantity)
  const numeric = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== '' && Number.isFinite(Number(value))
  const canCalculate = numeric(row.quantity) && numeric(row.baseQuantity) && quantity >= 0 && base > 0 && Number.isFinite(quantity / base)
  return { ...row, materialQty: row.quantity, specs: row.specs ?? row.materialSpecs,
    unitQty: row.unitQuantity ?? row.unitQty ?? (canCalculate ? quantityFormat.format(quantity / base) : undefined),
    unit: typeof row.unit === 'string' ? row.unit : row.unit?.name ?? row.unitName }
}

function mutationFields(value, keys, type) {
  const record = canonicalFields(value)
  return keys.filter(key => presentScalar(record[key])).map(key => {
    let item = record[key]
    if (key === 'materialType') item = materialTypeLabel(item) || item
    if (['status', 'approvalStatus'].includes(key)) {
      item = type === 'material_created' && [0, 1, '0', '1'].includes(item)
        ? Number(item) === 1 ? '启用' : '停用' : MUTATION_STATUSES[item] || item
    }
    if (key === 'actionMode') item = (type === 'bom_material_replaced'
      ? { merged: '替换并合并同位置明细', replaced: '替换子物料' }
      : { merged: '合并已有子件用量', added: '新增子件', replaced: '替换子件' })[item] || item
    if (['hasSubBom', 'isCritical'].includes(key) && [0, 1, '0', '1'].includes(item)) item = Number(item) === 1
    const label = type === 'bom_material_replaced' && key === 'finalQuantity' ? '替换后合计单台用量'
      : { location: '仓库', bomId: 'BOM编号', version: 'BOM版本' }[key] || FIELD_LABELS[key] || key
    return { label, value: displayMobileAiValue(item) }
  })
}

function materialCreationForm(data) {
  const formGroups = []
  const first = (...values) => values.find(presentScalar)
  const materialRecord = value => {
    const row = canonicalFields(value)
    const name = key => first(typeof row[key] === 'object' ? row[key]?.name : row[key], row[key + 'Name'])
    return { ...row,
      code: first(row.code, row.materialCode), name: first(row.name, row.materialName),
      specs: first(row.specs, row.materialSpecs, row.specification), unit: name('unit'),
      category: name('category'), productCategory: name('productCategory'), materialSource: name('materialSource'),
      location: first(name('location'), row.warehouseName), inspectionMethod: name('inspectionMethod'),
      supplier: first(name('supplier'), row.supplierCode), productionGroup: name('productionGroup'), manager: name('manager') }
  }
  const group = (key, title, fields, record) => {
    if (fields.length) formGroups.push({ key, title, fields, ...(record ? { code: codeFor(record), codeLabel: '编码' } : {}) })
  }
  const identity = record => ['code', 'name', 'specs'].some(key => presentScalar(record[key]))
    ? ['code', 'name', 'specs', 'unit'].map(key => ({ label: FIELD_LABELS[key], value: displayMobileAiValue(record[key]) })) : []
  const record = materialRecord(data)
  group('basic', '基础资料', [...identity(record), ...mutationFields(record, ['materialType', 'safetyStock', 'status'], 'material_created')], record)
  group('classification', '分类与采购', mutationFields(record,
    ['category', 'productCategory', 'materialSource', 'location', 'inspectionMethod', 'supplier', 'productionGroup', 'manager'], 'material_created'))
  const reference = materialRecord(data.referenceMaterial)
  group('reference-material', '参考物料（仅供建档参考）',
    [...identity(reference), ...mutationFields(reference, ['autoMatched'], 'material_created')], reference)
  group('notes', '建档说明', mutationFields(record, ['codeRule', 'bomAction'], 'material_created')
    .map(field => ({ ...field, wide: true })))
  return { formGroups, detailGroups: [], formType: 'material', formLabel: '物料建档结果表单', detailsLabel: '更多物料明细' }
}

function bomMutationForm(data, type) {
  const formGroups = [], detailGroups = []
  if (!type.startsWith('bom_')) return { formGroups, detailGroups }
  const first = (...values) => values.find(presentScalar)
  const newMaterial = canonicalFields(data.newMaterial)
  const replacementUnit = first(typeof newMaterial.unit === 'object' ? newMaterial.unit?.name : newMaterial.unit, newMaterial.unitName)
  const group = (target, key, title, fields, identity = {}) => {
    if (fields.length) target.push({ key, title, fields, ...identity })
  }
  const formMaterial = (key, title, value, quantity, quantityLabel = '单台用量') => {
    const row = canonicalFields(value)
    const record = { ...row,
      code: first(row.code, row.materialCode, row.productCode),
      name: first(row.name, row.materialName, row.productName),
      specs: first(row.specs, row.materialSpecs, row.productSpecs, row.specification),
      unit: first(typeof row.unit === 'object' ? row.unit?.name : row.unit, row.unitName) }
    if (!['code', 'name', 'specs'].some(field => presentScalar(record[field]))) return
    const fields = ['code', 'name', 'specs', 'unit'].map(field => ({
      label: FIELD_LABELS[field], value: displayMobileAiValue(record[field])
    }))
    if (presentScalar(quantity)) fields.push({ label: quantityLabel, value: displayMobileAiValue(quantity) })
    group(formGroups, key, title, fields, { code: codeFor(record), codeLabel: '编码' })
    const structural = mutationFields(row,
      ['level', 'baseQuantity', 'hasSubBom', 'refBomId', 'parentId', 'position', 'remark', 'isCritical'], type)
    if (presentScalar(row.replacementQuantity) &&
      (displayMobileAiValue(row.replacementQuantity) !== displayMobileAiValue(quantity) ||
        (presentScalar(replacementUnit) && displayMobileAiValue(replacementUnit) !== displayMobileAiValue(record.unit)))) {
      structural.push({ label: '本次新单台用量', value: displayMobileAiValue(row.replacementQuantity) })
      if (presentScalar(replacementUnit)) structural.push({ label: '替换后单位', value: displayMobileAiValue(replacementUnit) })
    }
    group(detailGroups, key + '-structure', title + '结构明细', structural)
  }
  const bom = mutationFields(data, ['bomId', 'version', 'status', 'approvalStatus'], type)
  const count = first(data.itemsCount, data.detailsCount, data.clonedDetailsCount)
  if (presentScalar(count)) bom.push({ label: '子件项数', value: displayMobileAiValue(count) })
  group(formGroups, 'bom', 'BOM信息', bom)
  formMaterial('product', '物料信息', data.product)
  const originals = Array.isArray(data.oldMaterials)
    ? data.oldMaterials.filter(row => row && typeof row === 'object' && !Array.isArray(row)) : []
  const sourceMaterials = originals.length ? originals : data.oldMaterial ? [data.oldMaterial] : []
  sourceMaterials.forEach((value, index) => {
    const row = canonicalFields(value)
    formMaterial('old-material-' + index,
      sourceMaterials.length > 1 ? `替换前物料 ${index + 1}` : '替换前物料', row,
      first(row.quantity, row.unitQuantity, row.unitQty), '原单台用量')
  })
  formMaterial('new-material', '替换后物料', data.newMaterial,
    first(data.finalQuantity, newMaterial.quantity, newMaterial.unitQuantity, newMaterial.unitQty),
    '替换后合计单台用量')
  const material = canonicalFields(data.material)
  formMaterial('material', '调整物料', data.material,
    first(material.quantity, material.unitQuantity, material.unitQty))
  const added = canonicalFields(data.addedMaterial)
  formMaterial('added-material', '新增子件', data.addedMaterial,
    first(data.finalQuantity, added.quantity, added.unitQuantity, added.unitQty))
  const removed = canonicalFields(data.removedMaterial)
  formMaterial('removed-material', '移除子件', data.removedMaterial, removed.quantity, '移除BOM用量')
  if (type === 'bom_quantity_updated' && !presentScalar(material.unit) && presentScalar(data.unit)) {
    const changed = formGroups.find(group => group.key === 'material')
    const unit = changed?.fields.find(field => field.label === '单位')
    if (unit) unit.value = displayMobileAiValue(data.unit)
  }
  const processing = mutationFields(data,
    ['actionMode', 'oldQuantity', 'newQuantity', 'replacedCount', 'mergedCount', 'removedCount', 'remainingCount', 'draftDerived'], type)
  if (!formGroups.some(group => ['new-material', 'added-material'].includes(group.key))) {
    processing.push(...mutationFields(data, ['finalQuantity'], type))
  }
  group(formGroups, 'processing', '处理结果', processing)
  const reference = canonicalFields(data.referenceProduct)
  const referenceFields = mutationFields({ ...reference,
    code: first(reference.code, reference.productCode), name: first(reference.name, reference.productName),
    specs: first(reference.specs, reference.productSpecs, reference.specification),
    unit: first(typeof reference.unit === 'object' ? reference.unit?.name : reference.unit, reference.unitName)
  }, identityFields, type)
  group(detailGroups, 'reference-product', '参考物料', referenceFields)
  return { formGroups, detailGroups }
}

/** Saved BOM successes from historical conversations are formatted read-only. */
export function normalizeMobileAiMutationDetails(result, tool = '') {
  const details = { title: '', materials: [], facts: [], sections: [], formGroups: [], detailGroups: [], scope: '', warnings: [] }
  const type = result?.type || MUTATION_TYPES[tool]
  if (result?.success !== true || !Object.hasOwn(MUTATION_TITLES, type)) return details
  if (type.startsWith('bom_') ? !savedBomReceipt(result, tool) : result.executed !== true) return details
  if (type === 'material_created' && (result.requiresConfirmation || result.confirmationRequired || result.awaitingConfirmation ||
    result.status === 'pending_confirmation' || result.outcomeUnknown || result.outcome === 'unknown' || result.transactionCommitted === false)) return details
  const data = canonicalFields(result.data)
  details.title = MUTATION_TITLES[type]
  const created = type === 'material_created' ? data : canonicalFields(data.newMaterial)
  const createdType = materialTypeLabel(created.materialType)
  if (createdType && ['material_created', 'material_cloned'].includes(type))
    details.title = `${createdType}${type === 'material_created' ? '建档结果' : '与 BOM 保存结果'}`
  if (type.startsWith('purchase_requisition_')) {
    const code = codeFor(data)
    details.materials.push({ key: 'requisition', label: '采购申请', code,
      codeLabel: '单号', fields: mutationFields(data, ['requisitionNumber', 'status', 'requester', 'remarks'], type) })
    if (type === 'purchase_requisition_created' && Array.isArray(data.items)) {
      const rows = data.items.filter(row => row && typeof row === 'object' && !Array.isArray(row)).map((value, index) => {
        const row = canonicalFields(value)
        return { key: `${codeFor(row)}:${index}`, code: codeFor(row), fields: mutationFields({ ...row,
          specs: row.specs ?? row.materialSpecs, unit: typeof row.unit === 'string' ? row.unit : row.unit?.name ?? row.unitName },
        ['materialCode', 'materialName', 'specs', 'quantity', 'unit', 'unitPrice', 'supplierName'], type) }
      })
      details.sections.push({ key: 'items', title: '已保存的采购物料明细', rows })
      details.scope = `已展示返回的 ${rows.length} 条采购物料明细，请到采购申请页面核对并提交。`
    }
    return details
  }
  const addMaterial = (label, value) => {
    const record = canonicalFields(value)
    const quantityKey = type === 'bom_material_deleted' ? 'materialQty' : 'unitQty'
    const fields = mutationFields({ ...record, [quantityKey]: record.quantity }, [...identityFields, quantityKey], type)
    if (!fields.length) return
    details.materials.push({ key: label, label, code: codeFor(record), fields })
  }
  if (type === 'material_created') addMaterial(newMaterialLabel(created.materialType), data)
  else addMaterial(newMaterialLabel(created.materialType), data.newMaterial)
  addMaterial('产品', data.product)
  addMaterial('参考母件', data.referenceMother || data.sourceMaterial)
  addMaterial('参考物料（仅供建档参考）', data.referenceMaterial)
  addMaterial('参考物料', data.referenceProduct)
  const originals = Array.isArray(data.oldMaterials) ? data.oldMaterials : []
  originals.forEach((material, index) => addMaterial(`原物料 ${index + 1}`, material))
  for (const [key, label] of [['material', '物料'], ['oldMaterial', '原物料'], ['addedMaterial', '新增子件'], ['removedMaterial', '移除子件']]) {
    if (key === 'oldMaterial' && originals.length) continue
    addMaterial(label, data[key])
  }
  details.facts = mutationFields(data, [
    'bomId', 'version', 'status', 'approvalStatus', 'bomCloned',
    'category', 'productCategory', 'materialSource', 'location', 'safetyStock', 'codeRule', 'bomAction',
    'inspectionMethod', 'supplier', 'productionGroup', 'manager',
    'oldQuantity', 'newQuantity', 'finalQuantity', 'replacedCount', 'mergedCount', 'removedCount', 'remainingCount', 'actionMode'
  ], type)
  if (type !== 'material_created') details.facts.push(...mutationFields(data, ['unit'], type))
  const count = data.clonedDetailsCount ?? data.detailsCount ?? data.itemsCount
  if (presentScalar(count)) details.facts.push({ label: 'BOM明细数', value: displayMobileAiValue(count) })
  const addRows = (key, title, values, fields, mapRow = value => value) => {
    if (!Array.isArray(values) || !values.length) return
    const rows = values.filter(value => value && typeof value === 'object' && !Array.isArray(value))
      .map((value, index) => {
        const row = mapRow(canonicalFields(value))
        return { key: `${codeFor(row)}:${index}`, code: codeFor(row), fields: mutationFields(row, fields, type) }
      }).filter(row => row.fields.length)
    if (rows.length) details.sections.push({ key, title, rows })
  }
  addRows('items', '已保存的 BOM 明细', data.items, bomFields, bomDetailRow)
  addRows('replacementGroups', '替换后位置用量', data.replacementGroups,
    ['position', 'remark', 'isCritical', 'baseQuantity', 'unitQty', 'unit', 'level', 'mergedCount'], row => ({
      ...row, unitQty: row.quantity ?? row.unitQty
    }))
  addRows('adjustments', '克隆时用量调整', data.adjustments,
    ['materialCode', 'materialName', 'specs', 'oldQty', 'newQty', 'unit'], row => ({
      ...row, oldQty: row.oldQty ?? row.oldQuantity, newQty: row.newQty ?? row.newQuantity
    }))
  addRows('referenceChanges', '子BOM引用变更', data.referenceChanges,
    ['materialCode', 'materialName', 'previousBomId', 'previousVersion', 'nextBomId', 'nextVersion', 'description'])
  const returned = details.sections.find(section => section.key === 'items')?.rows.length
  if (returned !== undefined) {
    const total = Number(count)
    details.scope = Number.isSafeInteger(total) && total > returned
      ? `已展示返回的 ${returned} 条 BOM 明细，保存共 ${total} 条；完整明细请到 BOM 页面核对。`
      : `已展示返回的 ${returned} 条 BOM 明细。`
    details.scope += ' 单台用量 = BOM用量 ÷ 基数。'
  }
  for (const warnings of [result.warnings, data.warnings]) {
    if (Array.isArray(warnings)) details.warnings.push(...warnings.filter(value => typeof value === 'string' && value.trim()))
  }
  const dependencyMessage = data.bomDependencyReview?.message
  if (typeof dependencyMessage === 'string' && dependencyMessage.trim() &&
    !details.warnings.some(warning => warning.trim() === dependencyMessage.trim())) {
    details.warnings.push(dependencyMessage)
  }
  if (type === 'material_created' && typeof data.inspectionMethodWarning === 'string' && data.inspectionMethodWarning.trim()) {
    details.warnings.push(data.inspectionMethodWarning)
  }
  Object.assign(details, type === 'material_created' ? materialCreationForm(data) : bomMutationForm(data, type))
  return details
}
