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
  equipmentCode: '设备编号', equipmentName: '设备名称', model: '型号',
  location: '位置', responsiblePerson: '负责人', responsiblePersonName: '负责人',
  customerName: '客户', supplierName: '供应商', amount: '金额', totalAmount: '总金额',
  goodQuantity: '良品数', qualifiedQuantity: '合格数', defectiveQuantity: '不良数',
  approvalStatus: '审核状态', createdAt: '创建时间', updatedAt: '更新时间',
  remarks: '说明', remark: '说明', note: '查询范围说明', hasBom: '已建BOM'
})

const SECTION_LABELS = Object.freeze({
  items: '明细', rows: '查询记录', list: '查询记录', records: '查询记录', data: '查询记录',
  directParents: '直接引用明细', differences: 'BOM差异明细', shortages: '缺料明细',
  variants: '共识候选型号', receivables: '应收账款', payables: '应付账款'
})

const PAGE_QUERY_TOOLS = new Set([
  'query_materials', 'query_inventory_stock', 'query_production_tasks', 'query_production_plans',
  'query_production_reporting', 'query_equipment', 'query_sales_orders', 'query_purchase_orders',
  'query_purchase_requisitions', 'query_purchase_receipts', 'query_quality_records',
  'query_quality_inspections', 'query_nonconforming_actions', 'query_finance_overview'
])

const camelKey = key => key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
const privateField = key => /^(confirmation_?token|access_?token|refresh_?token|password|secret|api_?key)$/i.test(key)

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

function fieldsFor(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [{ label: '内容', value: displayMobileAiValue(value) }]
  }
  return Object.entries(value).filter(([key]) => !privateField(key)).map(([key, item]) => ({
    label: FIELD_LABELS[camelKey(key)] || key,
    value: displayMobileAiValue(item)
  }))
}

function codeFor(row) {
  const code = row?.code ?? row?.materialCode ?? row?.material_code ?? row?.productCode ?? row?.product_code
  return typeof code === 'string' && code.trim() ? code.trim() : ''
}

function candidateRows(result) {
  const rows = Array.isArray(result?.candidates) ? result.candidates
    : Array.isArray(result?.data?.candidates) ? result.data.candidates : []
  return rows.map((row, index) => ({ key: `${codeFor(row)}:${index}`, code: codeFor(row), fields: fieldsFor(row) }))
}

export function normalizeMobileAiQueryDetails(result, tool = '') {
  const candidates = candidateRows(result)
  const details = { facts: [], sections: [], candidates, scope: '', candidatesScope: '' }
  if (candidates.length) {
    details.candidatesScope = result.hasMoreCandidates === true || result.candidatesComplete === false
      ? `已展示服务返回的 ${candidates.length} 个候选，仍可能有更多匹配；请按准确编码核对。`
      : `已展示服务返回的 ${candidates.length} 个候选，请选择准确编码后继续提问。`
  }
  if (!result || result.type === 'mutation_preview' || result.type === 'navigation' || result.executed === true || result.success !== true) return details
  const data = result.data
  if (data === null || data === undefined) return details
  const walk = (value, path = []) => {
    if (Array.isArray(value)) {
      const title = path.filter(key => key !== 'data').map(key => SECTION_LABELS[camelKey(key)] || FIELD_LABELS[camelKey(key)] || key).join(' · ') || '查询明细'
      details.sections.push({ key: path.join('.') || 'rows', title,
        rows: value.map((row, index) => ({ key: `${codeFor(row)}:${index}`, code: codeFor(row), fields: fieldsFor(row) })) })
      return
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (privateField(key) || camelKey(key) === 'candidates') continue
        if (Array.isArray(item) || (item && typeof item === 'object' && ['data', 'receivables', 'payables'].includes(camelKey(key)))) walk(item, [...path, key])
        else details.facts.push({ label: [...path.filter(part => part !== 'data').map(part => SECTION_LABELS[camelKey(part)] || part), FIELD_LABELS[camelKey(key)] || key].join(' · '), value: displayMobileAiValue(item) })
      }
    } else details.facts.push({ label: '内容', value: displayMobileAiValue(value) })
  }
  walk(data)
  const rowCount = details.sections.reduce((count, section) => count + section.rows.length, 0)
  if (PAGE_QUERY_TOOLS.has(tool) || result.pagination) {
    const page = result.pagination?.page ?? result.pagination?.currentPage ?? 1
    details.scope = `当前筛选的第 ${page} 页，已展示服务返回的 ${rowCount} 条记录；更多记录请到业务页面查看。`
  } else {
    const total = data?.totalItems ?? data?.differenceCount ?? data?.shortageCount ?? data?.referenceCount
    details.scope = `已展示服务返回的全部 ${rowCount} 条明细。`
    if ((Number.isSafeInteger(total) && total > rowCount) || data?.hasMore === true) {
      details.scope = `已展示服务返回的 ${rowCount} 条明细${Number.isSafeInteger(total) ? `，匹配总数 ${total}` : ''}；其余明细请到业务页面查看。`
    }
  }
  if (typeof result.note === 'string' && result.note.trim()) details.scope += ` ${result.note.trim()}`
  return details
}
