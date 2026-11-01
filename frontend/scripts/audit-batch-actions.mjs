/**
 * Static batch-action wiring inventory. Run from the repository or frontend:
 *   node frontend/scripts/audit-batch-actions.mjs
 * Counts template component instances, including nested/shared components.
 * It does not execute dynamic actions or establish business/permission correctness.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse as parseSfc } from '@vue/compiler-sfc'
import { parse as parseTemplate } from '@vue/compiler-dom'

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const scanDirectories = ['src/views', 'src/components/common', 'src/components/ui']
const normalizeTag = tag => String(tag || '').replace(/-/g, '').toLowerCase()
const binding = (node, name) => {
  const prop = node.props?.find(item =>
    (item.type === 6 && item.name === name) ||
    (item.type === 7 && item.name === 'bind' && item.arg?.isStatic && item.arg.content === name))
  if (!prop) return null
  return { kind: prop.type === 6 ? 'attribute' : 'expression', value: prop.value?.content ?? prop.exp?.content ?? '' }
}
const hasSpread = node => node.props?.some(prop => prop.type === 7 && prop.name === 'bind' && !prop.arg)
const batchSlot = node => node.props?.find(prop =>
  prop.type === 7 && prop.name === 'slot' && prop.arg?.isStatic && prop.arg.content === 'batch-actions')
const listens = (node, event) => node.props?.some(prop =>
  prop.type === 7 && prop.name === 'on' && prop.arg?.isStatic && prop.arg.content === event)

export function inspectBatchWiring(source, file = 'anonymous.vue') {
  const result = { file, hasTemplate: false, businessTables: [], batchActionBars: [], batchActionSlots: [], errors: [] }
  const { descriptor, errors } = parseSfc(source, { filename: file })
  const recordError = (error, lineOffset = 0) => result.errors.push({
    file,
    line: error.loc?.start?.line ? error.loc.start.line + lineOffset : null,
    message: typeof error === 'string' ? error : error.message,
  })
  errors.forEach(error => recordError(error))
  const template = descriptor.template
  if (!template) return result
  result.hasTemplate = true
  if (template.src || (template.lang && template.lang !== 'html')) {
    result.errors.push({ file, line: template.loc.start.line, message: 'External/non-HTML template cannot be inventoried by this script' })
    return result
  }
  // compiler-dom handles void HTML elements and quoted arrows/comparisons.
  // Regular expressions can truncate a tag at the > in an event expression.
  const ast = parseTemplate(template.content, { onError: error => recordError(error, template.loc.start.line - 1) })
  const location = node => ({ file, line: node.loc.start.line + template.loc.start.line - 1, column: node.loc.start.column })
  const visit = (node, parent = null) => {
    if (node.type === 1) {
      const tag = normalizeTag(node.tag)
      if (batchSlot(node)) result.batchActionSlots.push({ ...location(node), owner: parent?.tag || node.tag })
      if (tag === 'businesstable') {
        const actions = binding(node, 'batch-actions')
        const customSlot = Boolean(batchSlot(node) || node.children?.some(child => child.type === 1 && batchSlot(child)))
        result.businessTables.push({
          ...location(node),
          title: binding(node, 'title'),
          actions,
          customSlot,
          dynamicSpread: Boolean(hasSpread(node)),
          emptyActionsExpression: actions?.kind === 'expression' && /^\[\s*\]$/.test(actions.value),
          declaration: customSlot ? 'custom-slot' : actions ? 'actions-binding' : hasSpread(node) ? 'dynamic-spread-unresolved' : 'none',
        })
      }
      if (tag === 'batchactionbar') result.batchActionBars.push({
        ...location(node),
        actions: binding(node, 'actions'),
        rows: binding(node, 'rows'),
        refresh: binding(node, 'refresh'),
        dynamicSpread: Boolean(hasSpread(node)),
        completeListener: Boolean(listens(node, 'complete')),
        busyChangeListener: Boolean(listens(node, 'busy-change')),
      })
    }
    for (const child of node.children || []) visit(child, node)
  }
  visit(ast)
  return result
}

const collectVueFiles = directory => {
  if (!fs.existsSync(directory)) return []
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(directory, entry.name)
    return entry.isDirectory() ? collectVueFiles(target) : entry.isFile() && entry.name.endsWith('.vue') ? [target] : []
  }).sort()
}

export function auditBatchActions(root = frontendRoot) {
  const missingDirectories = scanDirectories.filter(directory => !fs.existsSync(path.join(root, directory)))
  const files = scanDirectories.flatMap(directory => collectVueFiles(path.join(root, directory)))
    .map(file => inspectBatchWiring(fs.readFileSync(file, 'utf8'), path.relative(root, file).replace(/\\/g, '/')))
  const businessTables = files.flatMap(file => file.businessTables)
  const batchActionBars = files.flatMap(file => file.batchActionBars)
  const customBatchSlots = files.flatMap(file => file.batchActionSlots)
  const noDeclaredBatchActions = businessTables.filter(table => table.declaration === 'none')
  const unresolvedSpreadBindings = businessTables.filter(table => table.declaration === 'dynamic-spread-unresolved')
  const count = records => ({
    vueFiles: records.length,
    templateFiles: records.filter(file => file.hasTemplate).length,
    businessTableInstances: records.reduce((total, file) => total + file.businessTables.length, 0),
    tablesWithActionsBinding: records.reduce((total, file) => total + file.businessTables.filter(table => table.actions).length, 0),
    tablesWithCustomBatchSlot: records.reduce((total, file) => total + file.businessTables.filter(table => table.customSlot).length, 0),
    directBatchActionBarInstances: records.reduce((total, file) => total + file.batchActionBars.length, 0),
    customBatchSlotDeclarations: records.reduce((total, file) => total + file.batchActionSlots.length, 0),
    tablesWithoutDeclaredBatchActions: records.reduce((total, file) => total + file.businessTables.filter(table => table.declaration === 'none').length, 0),
    unresolvedSpreadBindings: records.reduce((total, file) => total + file.businessTables.filter(table => table.declaration === 'dynamic-spread-unresolved').length, 0),
  })
  return {
    generatedAt: new Date().toISOString(),
    kind: 'static-template-wiring-inventory',
    scope: {
      directories: scanDirectories,
      countedUnit: 'Vue template component instances, including nested/shared components; not routes or verified pages',
      limitations: [
        '动态 actions、权限、状态、execute/prepare 及 API 行为没有执行或验证。',
        '配置接线不代表动作非空、当前用户可用或业务语义正确；未接线也不直接代表缺陷。',
        'views 内含子组件；共享组件和其调用处分别计数，不能相加当作已覆盖页面数。',
        '仅识别 BusinessTable、BatchActionBar 及静态名 batch-actions 插槽；别名、动态组件和动态插槽名需人工复核。',
      ],
    },
    stats: count(files),
    byDirectory: Object.fromEntries(scanDirectories.map(directory => [directory, count(files.filter(file => file.file.startsWith(`${directory}/`)))])),
    businessTables,
    directBatchActionBars: batchActionBars,
    customBatchSlots,
    noDeclaredBatchActions,
    unresolvedSpreadBindings,
    staticallyEmptyActionsBindings: businessTables.filter(table => table.emptyActionsExpression),
    missingDirectories,
    parseErrors: files.flatMap(file => file.errors),
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const report = auditBatchActions()
  const output = path.join(frontendRoot, 'reports', 'audit-batch-actions-report.json')
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  console.log(JSON.stringify({ kind: report.kind, stats: report.stats, byDirectory: report.byDirectory, parseErrors: report.parseErrors, missingDirectories: report.missingDirectories, report: output }, null, 2))
  if (report.parseErrors.length || report.missingDirectories.length) process.exitCode = 1
}
