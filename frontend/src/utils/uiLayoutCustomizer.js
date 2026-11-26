import { Comment, Fragment, Text, cloneVNode, h } from 'vue'

const STRUCTURAL_COLUMN_TYPES = new Set(['selection', 'index', 'expand'])
const ALLOWED_SCOPE_REGEX = /[^\w:/.\-\u4e00-\u9fff()（）]/g

const normalizeName = (node) => {
  if (!node || typeof node !== 'object') return ''
  if (typeof node.type === 'string') return node.type
  return node.type?.name || node.type?.__name || ''
}

const isIgnorableVNode = (node) => {
  if (!node || typeof node !== 'object') return true
  if (node.type === Comment) return true
  if (node.type === Text && !String(node.children || '').trim()) return true
  return false
}

export const flattenVNodes = (nodes, out = []) => {
  if (!nodes) return out
  const list = Array.isArray(nodes) ? nodes : [nodes]
  for (const node of list) {
    if (!node || typeof node !== 'object') continue
    if (node.type === Fragment) {
      flattenVNodes(node.children, out)
      continue
    }
    if (isIgnorableVNode(node)) continue
    out.push(node)
  }
  return out
}

const isTableVNode = (node) => /^el-?table$/i.test(normalizeName(node))
const isTableColumnVNode = (node) => /^el-?table-?column$/i.test(normalizeName(node))
const isFormVNode = (node) => /^el-?form$/i.test(normalizeName(node))
const isFormItemVNode = (node) => /^el-?form-?item$/i.test(normalizeName(node))
const isDescriptionsVNode = (node) => /^el-?descriptions$/i.test(normalizeName(node))
const isDescriptionsItemVNode = (node) => /^el-?descriptions-?item$/i.test(normalizeName(node))
const isRowVNode = (node) => /^el-?row$/i.test(normalizeName(node))
const isColVNode = (node) => /^el-?col$/i.test(normalizeName(node))
const isSafeLayoutContainer = (node) => {
  if (typeof node?.type === 'string') {
    return /^(div|section|main|article|header|footer|aside|fieldset|span)$/i.test(node.type)
  }
  return /^el-?(tabs|tab-pane|card|collapse|collapse-item|scrollbar)$/i.test(normalizeName(node))
}

const sanitizeScopeSegment = (value, fallback = 'default') => {
  const cleaned = String(value || '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(ALLOWED_SCOPE_REGEX, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || fallback
}

export const normalizeDialogScopeTitle = (title) => {
  let base = String(title || '').trim()
  // 详情标题常见形如 "生产计划详情 - PLAN-2026-001"，剥离动态编号后缀确保所有记录共用一份布局配置
  base = base.replace(/\s+[-–—]\s+.+$/, '').trim()
  base = base.replace(/^(新建|新增|创建|编辑|修改|查看)\s*/, '')
  base = base.replace(/\s*(详情|明细)$/, '')
  return base.trim() || 'dialog'
}

export const buildScopeKey = ({ routePath, kind, title, preferenceKey, mode }) => {
  const safePath = sanitizeScopeSegment(routePath || '/global', 'global').replace(/^_+/, '')
  if (preferenceKey && String(preferenceKey).trim()) {
    const suffix = sanitizeScopeSegment(preferenceKey)
    return `${kind}:${safePath.startsWith('/') ? safePath : `/${safePath}`}:${suffix}`.slice(0, 180)
  }
  const normalizedTitle =
    kind === 'dialog'
      ? `${sanitizeScopeSegment(mode || 'modal', 'modal')}:${sanitizeScopeSegment(normalizeDialogScopeTitle(title), 'dialog')}`
      : sanitizeScopeSegment(title || 'default', 'default')
  const normalizedRoute = safePath.startsWith('/') ? safePath : `/${safePath}`
  return `${kind}:${normalizedRoute}:${normalizedTitle}`.slice(0, 180)
}

const getSlotChildren = (vnode, slotName = 'default') => {
  if (!vnode) return []
  const children = vnode.children
  if (Array.isArray(children)) return flattenVNodes(children)
  if (children && typeof children === 'object' && typeof children[slotName] === 'function') {
    const slotFn = children[slotName]
    // 绝不无参调用带作用域参数（如 #default="{ row }"）的插槽函数
    if (slotFn.length > 0) return []
    try {
      return flattenVNodes(slotFn())
    } catch {
      return []
    }
  }
  return []
}

const replaceDefaultSlot = (vnode, nextChildren, extraProps = {}) => {
  const cloned = cloneVNode(vnode, extraProps)
  const rawChildren = vnode.children
  if (Array.isArray(rawChildren)) {
    cloned.children = nextChildren
  } else if (rawChildren && typeof rawChildren === 'object') {
    cloned.children = {
      ...rawChildren,
      default: () => nextChildren,
    }
  } else {
    cloned.children = { default: () => nextChildren, _: 1 }
  }
  return cloned
}

const deduplicateKeys = (descriptors) => {
  const counts = new Map()
  return descriptors.map((item) => {
    const baseKey = item.rawKey
    const seenCount = (counts.get(baseKey) || 0) + 1
    counts.set(baseKey, seenCount)
    const key = seenCount === 1 ? baseKey : `${baseKey}~${seenCount}`
    return { ...item, key }
  })
}

const sortAndFilterByConfig = (items, sectionConfig) => {
  if (!Array.isArray(sectionConfig) || sectionConfig.length === 0) {
    return {
      orderedItems: items,
      visibleItems: items,
      hasCustomConfig: false,
    }
  }

  const configMap = new Map()
  sectionConfig.forEach((entry, index) => {
    if (!entry || !entry.key) return
    configMap.set(entry.key, {
      visible: Boolean(entry.visible),
      order: Number.isInteger(entry.order) ? entry.order : index,
    })
  })

  const orderedItems = items
    .map((item, defaultIndex) => {
      const saved = configMap.get(item.key)
      const visible = item.required ? true : saved ? saved.visible : true
      const order = saved ? saved.order : 100000 + defaultIndex
      return {
        ...item,
        visible,
        order,
        defaultIndex,
      }
    })
    .sort((a, b) => (a.order !== b.order ? a.order - b.order : a.defaultIndex - b.defaultIndex))

  let visibleItems = orderedItems.filter((item) => item.visible)
  if (visibleItems.length === 0 && orderedItems.length > 0) {
    // 兜底至少显示首项，避免异常配置导致空表格或空表单
    visibleItems = [orderedItems[0]]
  }

  return {
    orderedItems,
    visibleItems,
    hasCustomConfig: configMap.size > 0,
  }
}

export const extractTableColumnsMeta = (columnVNodes) => {
  const flat = flattenVNodes(columnVNodes)
  const startPinned = []
  const endPinned = []
  const rawCustomizable = []
  const passthrough = []

  flat.forEach((vnode, index) => {
    if (!isTableColumnVNode(vnode)) {
      passthrough.push({ vnode, index })
      return
    }
    const props = vnode.props || {}
    const colType = props.type
    const className = String(props.className || props['class-name'] || '')
    const isOp = className.split(/\s+/).includes('operation-column') || props.label === '操作'

    if (colType && STRUCTURAL_COLUMN_TYPES.has(colType)) {
      startPinned.push({ vnode, index })
      return
    }
    if (isOp) {
      endPinned.push({ vnode, index })
      return
    }

    const rawKey = String(
      props.columnKey || props['column-key'] || props.prop || props.label || ''
    ).trim()
    const label = String(props.label || props.prop || rawKey).trim()

    if (!rawKey) {
      passthrough.push({ vnode, index })
      return
    }

    rawCustomizable.push({
      rawKey,
      label: label || rawKey,
      required: false,
      vnode,
      index,
    })
  })

  return {
    startPinned,
    endPinned,
    passthrough,
    customizable: deduplicateKeys(rawCustomizable),
  }
}

export const applyTableColumnPreferences = (columnVNodes, sectionConfig) => {
  const { startPinned, endPinned, passthrough, customizable } = extractTableColumnsMeta(columnVNodes)
  const { orderedItems, visibleItems, hasCustomConfig } = sortAndFilterByConfig(
    customizable,
    sectionConfig
  )

  if (!hasCustomConfig) {
    return {
      vnodes: columnVNodes,
      meta: orderedItems,
      hasCustomConfig: false,
      layoutSignature: 'default',
    }
  }

  // 用户自定义列顺序后，移除普通数据列上可能遗留的 fixed="left"，否则列会被 Element Plus 强制吸左
  const preparedDataVNodes = visibleItems.map((item) => {
    const fixedProp = item.vnode.props?.fixed
    if (fixedProp) {
      return cloneVNode(item.vnode, { fixed: undefined, key: item.key })
    }
    return cloneVNode(item.vnode, { key: item.key })
  })

  const finalVNodes = [
    ...startPinned.map((entry) => entry.vnode),
    ...preparedDataVNodes,
    ...passthrough.map((entry) => entry.vnode),
    ...endPinned.map((entry) => entry.vnode),
  ]

  const layoutSignature = visibleItems.map((item) => item.key).join('|')

  return {
    vnodes: finalVNodes,
    meta: orderedItems,
    hasCustomConfig: true,
    layoutSignature,
  }
}

const isRuleRequired = (rules, prop) => {
  if (!rules || !prop) return false
  const ruleEntry = rules[prop]
  if (!ruleEntry) return false
  if (Array.isArray(ruleEntry)) {
    return ruleEntry.some((rule) => Boolean(rule && rule.required))
  }
  return Boolean(ruleEntry.required)
}

const extractFormStructure = (formVNode) => {
  const rules = formVNode.props?.rules || null
  const formChildren = getSlotChildren(formVNode, 'default')
  const rawFields = []
  const trailingOrNonFieldNodes = []
  let firstFieldInsertionIndex = -1
  let usesGridLayout = false

  formChildren.forEach((child, index) => {
    if (isFormItemVNode(child)) {
      if (firstFieldInsertionIndex < 0) firstFieldInsertionIndex = index
      const props = child.props || {}
      const prop = props.prop ? String(props.prop).trim() : ''
      const label = props.label ? String(props.label).trim() : ''
      const rawKey = prop || label
      if (!rawKey) {
        trailingOrNonFieldNodes.push({ vnode: child, index })
        return
      }
      const required =
        props.required === true ||
        props.required === '' ||
        isRuleRequired(rules, prop)
      rawFields.push({
        rawKey,
        label: label || prop,
        required,
        colSpan: 24,
        colProps: null,
        formItemVNode: child,
      })
      return
    }

    if (isRowVNode(child)) {
      const rowCols = getSlotChildren(child, 'default')
      const colFormItems = []
      let rowContainsOnlyFormCols = rowCols.length > 0

      for (const col of rowCols) {
        if (!isColVNode(col)) {
          rowContainsOnlyFormCols = false
          break
        }
        const colChildren = getSlotChildren(col, 'default')
        if (colChildren.length !== 1 || !isFormItemVNode(colChildren[0])) {
          rowContainsOnlyFormCols = false
          break
        }
        colFormItems.push({ col, formItem: colChildren[0] })
      }

      if (rowContainsOnlyFormCols && colFormItems.length > 0) {
        usesGridLayout = true
        if (firstFieldInsertionIndex < 0) firstFieldInsertionIndex = index
        const rowGutter = child.props?.gutter ?? 16
        for (const { col, formItem } of colFormItems) {
          const props = formItem.props || {}
          const prop = props.prop ? String(props.prop).trim() : ''
          const label = props.label ? String(props.label).trim() : ''
          const rawKey = prop || label
          const required =
            props.required === true ||
            props.required === '' ||
            isRuleRequired(rules, prop)
          if (!rawKey) continue
          rawFields.push({
            rawKey,
            label: label || prop,
            required,
            colSpan: col.props?.span ?? 12,
            colProps: col.props || {},
            rowGutter,
            formItemVNode: formItem,
          })
        }
        return
      }
    }

    trailingOrNonFieldNodes.push({ vnode: child, index })
  })

  return {
    fields: deduplicateKeys(rawFields),
    trailingOrNonFieldNodes,
    firstFieldInsertionIndex,
    usesGridLayout,
  }
}

const applyFormPreferences = (formVNode, sectionConfig) => {
  const { fields, trailingOrNonFieldNodes, firstFieldInsertionIndex, usesGridLayout } =
    extractFormStructure(formVNode)
  const { orderedItems, visibleItems, hasCustomConfig } = sortAndFilterByConfig(
    fields,
    sectionConfig
  )

  if (!hasCustomConfig || fields.length === 0) {
    return {
      vnode: formVNode,
      meta: orderedItems,
      hasCustomConfig: false,
    }
  }

  let fieldBlockNodes
  if (usesGridLayout) {
    const originalRowVNode = getSlotChildren(formVNode, 'default').find((c) => isRowVNode(c))
    const originalColVNode = originalRowVNode
      ? getSlotChildren(originalRowVNode, 'default').find((c) => isColVNode(c))
      : null
    const rowType = originalRowVNode?.type || 'el-row'
    const colType = originalColVNode?.type || 'el-col'
    const gutter = visibleItems[0]?.rowGutter ?? 16

    const renderedCols = visibleItems.map((item) => {
      const { span: _s, ...restColProps } = item.colProps || {}
      return h(
        colType,
        { ...restColProps, span: item.colSpan ?? 12, key: `col_${item.key}` },
        () => [cloneVNode(item.formItemVNode, { key: item.key })]
      )
    })

    fieldBlockNodes = [
      h(
        rowType,
        { gutter, class: 'ui-custom-form-row', key: 'custom_form_row' },
        () => renderedCols
      ),
    ]
  } else {
    fieldBlockNodes = visibleItems.map((item) => cloneVNode(item.formItemVNode, { key: item.key }))
  }

  const prefixNodes = trailingOrNonFieldNodes
    .filter((entry) => entry.index < firstFieldInsertionIndex)
    .map((entry) => entry.vnode)
  const suffixNodes = trailingOrNonFieldNodes
    .filter((entry) => entry.index >= firstFieldInsertionIndex)
    .map((entry) => entry.vnode)

  return {
    vnode: replaceDefaultSlot(formVNode, [...prefixNodes, ...fieldBlockNodes, ...suffixNodes]),
    meta: orderedItems,
    hasCustomConfig: true,
  }
}

const extractDescriptionsStructure = (descVNode) => {
  const children = getSlotChildren(descVNode, 'default')
  const rawItems = []
  const passthrough = []

  children.forEach((child, index) => {
    if (!isDescriptionsItemVNode(child)) {
      passthrough.push({ vnode: child, index })
      return
    }
    const props = child.props || {}
    const label = String(props.label || '').trim()
    const name = String(props.name || '').trim()
    const rawKey = name || label
    if (!rawKey) {
      passthrough.push({ vnode: child, index })
      return
    }
    rawItems.push({
      rawKey,
      label: label || name,
      required: false,
      vnode: child,
      index,
    })
  })

  return {
    items: deduplicateKeys(rawItems),
    passthrough,
  }
}

const applyDescriptionsPreferences = (descVNode, sectionConfig) => {
  const { items, passthrough } = extractDescriptionsStructure(descVNode)
  const { orderedItems, visibleItems, hasCustomConfig } = sortAndFilterByConfig(
    items,
    sectionConfig
  )

  if (!hasCustomConfig || items.length === 0) {
    return {
      vnode: descVNode,
      meta: orderedItems,
      hasCustomConfig: false,
    }
  }

  const nextChildren = [
    ...visibleItems.map((item) => cloneVNode(item.vnode, { key: item.key })),
    ...passthrough.map((entry) => entry.vnode),
  ]

  const descSignature = visibleItems.map((item) => item.key).join('|')

  return {
    vnode: replaceDefaultSlot(descVNode, nextChildren, { key: `custom_desc_${descSignature}` }),
    meta: orderedItems,
    hasCustomConfig: true,
  }
}

/**
 * 扫描并可选按用户偏好变换对话框内容中的表单、详情描述表和内嵌子表格。
 * 无个性化配置时保持原始 VNode 树原样返回，零性能/引用副作用。
 */
export const processDialogSlotVNodes = (rawNodes, preferenceConfig) => {
  const sectionConfigs = preferenceConfig?.sections || {}
  const sectionsMeta = []
  let tableCounter = 0
  let formCounter = 0
  let descCounter = 0
  let hasAnyChange = false

  const walkAndTransform = (nodes) => {
    const flat = flattenVNodes(nodes)
    return flat.map((node) => {
      if (isFormVNode(node)) {
        formCounter += 1
        const sectionId = formCounter === 1 ? 'form' : `form_${formCounter}`
        const { fields } = extractFormStructure(node)

        // 先递归处理表单内部可能嵌有的子表格（如生产计划的原材料需求表）
        let workingForm = node
        const formChildren = getSlotChildren(node, 'default')
        const hasNestedTable = formChildren.some((c) => isTableVNode(c))
        if (hasNestedTable) {
          const transformedChildren = walkAndTransform(formChildren)
          if (hasAnyChange) {
            workingForm = replaceDefaultSlot(node, transformedChildren)
          }
        }

        if (fields.length >= 2) {
          const applied = applyFormPreferences(workingForm, sectionConfigs[sectionId])
          sectionsMeta.push({
            id: sectionId,
            title: formCounter === 1 ? '表单字段' : `表单字段 ${formCounter}`,
            items: applied.meta.map(({ key, label, required, visible = true }) => ({
              key,
              label,
              required: Boolean(required),
              visible: Boolean(visible),
            })),
          })
          if (applied.hasCustomConfig) {
            hasAnyChange = true
            return applied.vnode
          }
        }
        return workingForm
      }

      if (isDescriptionsVNode(node)) {
        descCounter += 1
        const sectionId = descCounter === 1 ? 'descriptions' : `descriptions_${descCounter}`
        const { items } = extractDescriptionsStructure(node)
        if (items.length >= 2) {
          const applied = applyDescriptionsPreferences(node, sectionConfigs[sectionId])
          sectionsMeta.push({
            id: sectionId,
            title: descCounter === 1 ? '详情信息字段' : `详情信息字段 ${descCounter}`,
            items: applied.meta.map(({ key, label, required, visible = true }) => ({
              key,
              label,
              required: Boolean(required),
              visible: Boolean(visible),
            })),
          })
          if (applied.hasCustomConfig) {
            hasAnyChange = true
            return applied.vnode
          }
        }
        return node
      }

      if (isTableVNode(node)) {
        tableCounter += 1
        const sectionId = tableCounter === 1 ? 'table' : `table_${tableCounter}`
        const rawCols = getSlotChildren(node, 'default')
        const { customizable } = extractTableColumnsMeta(rawCols)
        if (customizable.length >= 2) {
          const applied = applyTableColumnPreferences(rawCols, sectionConfigs[sectionId])
          sectionsMeta.push({
            id: sectionId,
            title: tableCounter === 1 ? '明细表格列' : `明细表格列 ${tableCounter}`,
            items: applied.meta.map(({ key, label, required, visible = true }) => ({
              key,
              label,
              required: Boolean(required),
              visible: Boolean(visible),
            })),
          })
          if (applied.hasCustomConfig) {
            hasAnyChange = true
            return replaceDefaultSlot(node, applied.vnodes, {
              key: `custom_table_${sectionId}_${applied.layoutSignature}`,
            })
          }
        }
        return node
      }

      // 仅向安全白名单纯布局容器（div/section/el-tabs/el-card 等）下探，避免误触自定义/作用域插槽组件
      if (isSafeLayoutContainer(node)) {
        if (
          node.children &&
          typeof node.children === 'object' &&
          typeof node.children.default === 'function' &&
          node.children.default.length === 0
        ) {
          const innerBefore = getSlotChildren(node, 'default')
          const beforeChangeFlag = hasAnyChange
          hasAnyChange = false
          const innerAfter = walkAndTransform(innerBefore)
          const childChanged = hasAnyChange
          hasAnyChange = beforeChangeFlag || childChanged
          if (childChanged) {
            return replaceDefaultSlot(node, innerAfter)
          }
          return node
        }

        if (Array.isArray(node.children) && node.children.length > 0 && typeof node.type === 'string') {
          const beforeChangeFlag = hasAnyChange
          hasAnyChange = false
          const innerAfter = walkAndTransform(node.children)
          const childChanged = hasAnyChange
          hasAnyChange = beforeChangeFlag || childChanged
          if (childChanged) {
            const cloned = cloneVNode(node, undefined)
            cloned.children = innerAfter
            return cloned
          }
        }
      }

      return node
    })
  }

  const transformedNodes = walkAndTransform(rawNodes)
  return {
    vnodes: hasAnyChange ? transformedNodes : rawNodes,
    sectionsMeta,
    hasCustomConfig: hasAnyChange,
  }
}
