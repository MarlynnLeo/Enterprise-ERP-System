const explicitlyDisabledColumns = new WeakSet()

const SPECIAL_COLUMN_CLASSES = new Set([
  'operation-column',
  'operation-column-header'
])

const STRICT_NUMERIC_REGEX = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/
const DATE_STRING_REGEX =
  /^\d{4}[-/]\d{1,2}(?:[-/]\d{1,2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?$/

const zhCollator =
  typeof Intl !== 'undefined' && typeof Intl.Collator === 'function'
    ? new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
    : null

/**
 * 标记单个 Element Plus 列配置对象显式禁用自动排序
 * @param {object} column
 */
export const markColumnSortDisabled = (column) => {
  if (column && typeof column === 'object') {
    explicitlyDisabledColumns.add(column)
  }
}

/**
 * 安全读取单层或点分嵌套字段
 * @param {object} row
 * @param {string} propPath
 * @returns {*}
 */
export const readNestedProp = (row, propPath) => {
  if (!row || typeof row !== 'object' || !propPath) return undefined
  if (Object.prototype.hasOwnProperty.call(row, propPath)) {
    return row[propPath]
  }
  const segments = String(propPath).split('.')
  let current = row
  for (const segment of segments) {
    if (current == null || typeof current !== 'object') return undefined
    current = current[segment]
  }
  return current
}

const isEmptyValue = (value) => {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  return false
}

/**
 * 识别数值与常见数值/货币/百分比字符串，避免把带前导零的编号误判为数字
 * @param {*} value
 * @returns {number | null}
 */
export const parseNumericValue = (value) => {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== 'string') return null

  let text = value.trim()
  if (!text) return null

  let isPercent = false
  if (text.endsWith('%')) {
    isPercent = true
    text = text.slice(0, -1).trim()
  }

  // 统一去除前置或符号后的常见货币前缀，以及千分位逗号
  text = text
    .replace(/^([+-])\s*[¥￥$€£]\s*/, '$1')
    .replace(/^[¥￥$€£]\s*/, '')
    .replace(/,/g, '')
    .trim()

  if (!STRICT_NUMERIC_REGEX.test(text)) return null

  const num = Number(text)
  if (!Number.isFinite(num)) return null
  return isPercent ? num / 100 : num
}

/**
 * 识别 Date 实例或常见 ISO / SQL 日期时间字符串并返回毫秒时间戳
 * @param {*} value
 * @returns {number | null}
 */
export const parseDateTimestamp = (value) => {
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isNaN(time) ? null : time
  }
  if (typeof value !== 'string') return null

  const text = value.trim()
  if (!DATE_STRING_REGEX.test(text)) return null

  const slashNormalized = text.replace(/\//g, '-')
  const normalized = /^\d{4}-\d{1,2}$/.test(slashNormalized)
    ? `${slashNormalized}-01T00:00:00`
    : slashNormalized.replace(/^(\d{4}-\d{1,2}-\d{1,2})\s+/, '$1T')

  const parsed = Date.parse(normalized)
  return Number.isNaN(parsed) ? null : parsed
}

/**
 * 通用单元格值比较函数：
 * 空值统一排在非空值之前（升序在首，降序有效值置顶、空值沉底）；
 * 布尔 -> 数值 -> 日期 -> 中文自然序（zh-CN + numeric）
 * @param {*} valA
 * @param {*} valB
 * @returns {number}
 */
export const smartCompareTableValues = (valA, valB) => {
  const emptyA = isEmptyValue(valA)
  const emptyB = isEmptyValue(valB)
  if (emptyA && emptyB) return 0
  if (emptyA) return -1
  if (emptyB) return 1

  if (typeof valA === 'boolean' && typeof valB === 'boolean') {
    return valA === valB ? 0 : valA ? 1 : -1
  }

  const numA = parseNumericValue(valA)
  const numB = parseNumericValue(valB)
  if (numA !== null && numB !== null) {
    return numA === numB ? 0 : numA < numB ? -1 : 1
  }

  const dateA = parseDateTimestamp(valA)
  const dateB = parseDateTimestamp(valB)
  if (dateA !== null && dateB !== null) {
    return dateA === dateB ? 0 : dateA < dateB ? -1 : 1
  }

  const strA = String(valA)
  const strB = String(valB)
  if (zhCollator) {
    return zhCollator.compare(strA, strB)
  }
  return strA.localeCompare(strB, 'zh-CN', { numeric: true, sensitivity: 'base' })
}

const resolveSortKeys = (row, column) => {
  const sortBy = column?.sortBy
  if (sortBy) {
    const entries = Array.isArray(sortBy) ? sortBy : [sortBy]
    return entries.map((entry) => (typeof entry === 'function' ? entry(row) : readNestedProp(row, entry)))
  }
  return [readNestedProp(row, column?.property)]
}

/**
 * 为列生成统一的智能 Element Plus `sortMethod`（同时兼容 `prop` 与 `sortBy`）
 * @param {object | string} columnOrProp
 * @returns {(rowA: object, rowB: object) => number}
 */
export const createSmartSortMethod = (columnOrProp) => {
  const column = typeof columnOrProp === 'string' ? { property: columnOrProp } : columnOrProp
  return (rowA, rowB) => {
    const keysA = resolveSortKeys(rowA, column)
    const keysB = resolveSortKeys(rowB, column)
    const len = Math.max(keysA.length, keysB.length)
    for (let i = 0; i < len; i++) {
      const cmp = smartCompareTableValues(keysA[i], keysB[i])
      if (cmp !== 0) return cmp
    }
    return 0
  }
}

const splitClassNames = (...inputs) => {
  const names = []
  for (const input of inputs) {
    if (!input) continue
    if (typeof input === 'string') {
      names.push(...input.split(/\s+/))
    } else if (Array.isArray(input)) {
      names.push(...splitClassNames(...input))
    } else if (typeof input === 'object') {
      for (const [key, enabled] of Object.entries(input)) {
        if (enabled) names.push(...key.split(/\s+/))
      }
    }
  }
  return names.filter(Boolean)
}

const hasOwnAttr = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key))

const isExplicitlyDisabledSortable = (propsObj) => {
  if (!hasOwnAttr(propsObj, 'sortable')) return false
  const val = propsObj.sortable
  return val === false || val === 'false'
}

const isDataNoAutoSortEnabled = (propsObj) => {
  if (!hasOwnAttr(propsObj, 'data-no-auto-sort')) return false
  const val = propsObj['data-no-auto-sort']
  return val !== false && val !== 'false'
}

/**
 * 同步扫描已挂载 ElTable 实例的 subTree，将显式声明 `:sortable="false"` 的列注册到同一 WeakSet
 * @param {object} internalInstance
 */
export const syncDisabledColumnsFromSubTree = (internalInstance) => {
  const visited = new Set()
  const walkVNode = (vnode) => {
    if (!vnode || typeof vnode !== 'object' || visited.has(vnode)) return
    visited.add(vnode)

    const comp = vnode.component
    if (comp) {
      const compName = comp.type?.name || comp.type?.__name
      if (compName === 'ElTableColumn' && isExplicitlyDisabledSortable(comp.vnode?.props)) {
        markColumnSortDisabled(comp.columnConfig?.value)
      }
      if (comp.subTree) {
        walkVNode(comp.subTree)
      }
    }

    if (Array.isArray(vnode.children)) {
      for (const child of vnode.children) {
        walkVNode(child)
      }
    }
  }

  if (internalInstance?.subTree) {
    walkVNode(internalInstance.subTree)
  }
}

/**
 * 解析 Element Plus Table 的 Vue 内部组件实例（兼容 mixin this.$ 与 expose 的 tableRef）
 * @param {object} tableOrExposed
 * @returns {object | null}
 */
export const resolveTableInternalInstance = (tableOrExposed) => {
  if (!tableOrExposed || typeof tableOrExposed !== 'object') return null
  if (tableOrExposed.vnode) return tableOrExposed
  return tableOrExposed.context || tableOrExposed.layout?.table || tableOrExposed.$ || null
}

/**
 * 判断 Element Plus Table 实例是否适用自动客户端排序
 * @param {object} tableOrExposed
 * @returns {boolean}
 */
export const isTableAutoSortable = (tableOrExposed) => {
  const internalInstance = resolveTableInternalInstance(tableOrExposed)
  const store = tableOrExposed?.store || internalInstance?.store
  if (!store || typeof store.commit !== 'function') {
    return false
  }

  const vnodeProps = internalInstance?.vnode?.props || tableOrExposed?.vnode?.props || {}
  const componentProps = internalInstance?.props || tableOrExposed?.props || {}

  // 1. 唯一显式关闭契约：data-no-auto-sort
  if (isDataNoAutoSortEnabled(vnodeProps)) return false

  // 2. 树形表格跳过（Element Plus 默认会注入 treeProps 对象，需检查 vnode.props 是否显式传参）
  if (componentProps.lazy) return false
  if (hasOwnAttr(vnodeProps, 'treeProps') || hasOwnAttr(vnodeProps, 'tree-props')) {
    return false
  }

  // 3. 位于 <el-form> 内的明细表格跳过（避免排序打乱 $index 表单校验绑定）
  let parent = internalInstance?.parent
  while (parent) {
    const parentName = parent.type?.name || parent.type?.__name
    if (parentName === 'ElForm') {
      return false
    }
    parent = parent.parent
  }

  // 4. 已声明服务端 @sort-change 监听的表格不改写，防止非 custom 列误触服务端排序
  if (typeof vnodeProps.onSortChange === 'function') {
    return false
  }

  return true
}

/**
 * 判断单列是否应当自动增强排序
 * @param {object} column
 * @returns {boolean}
 */
export const isColumnAutoSortable = (column) => {
  if (!column || typeof column !== 'object') return false
  if (explicitlyDisabledColumns.has(column)) return false

  // 分组表头不参与直接排序
  if (column.isColumnGroup || (Array.isArray(column.children) && column.children.length > 0)) {
    return false
  }

  // 结构列跳过：selection / index / expand
  if (column.type && column.type !== 'default') {
    return false
  }

  // 操作列跳过
  const columnClasses = splitClassNames(column.className, column.labelClassName)
  if (columnClasses.some((cls) => SPECIAL_COLUMN_CLASSES.has(cls))) {
    return false
  }
  if (String(column.label || '').trim() === '操作') {
    return false
  }

  // 保留服务端自定义排序
  if (column.sortable === 'custom') {
    return false
  }

  // 至少具备字段属性或自定义排序依据之一
  return Boolean(column.property || column.sortBy || column.sortMethod)
}

/**
 * 为符合条件的列启用排序并注入智能默认排序方法
 * @param {object} column
 * @returns {boolean} 是否发生变更
 */
export const enhanceColumnForAutoSort = (column) => {
  if (!isColumnAutoSortable(column)) return false

  let changed = false
  if (!column.sortable) {
    column.sortable = true
    changed = true
  }

  if (column.sortable === true && !column.sortMethod && (column.property || column.sortBy)) {
    column.sortMethod = createSmartSortMethod(column)
    changed = true
  }

  return changed
}
