import fs from 'node:fs'
import path from 'node:path'
import { parse as parseTemplate } from '@vue/compiler-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import { ElForm } from 'element-plus/es/components/form/index'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { tableAutoSortPlugin } from '@/plugins/tableAutoSort'
import {
  parseDateTimestamp,
  parseNumericValue,
  readNestedProp,
  smartCompareTableValues
} from '@/utils/tableSort'

vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/message/style/css', () => ({}))
vi.mock('element-plus/es/components/table/style/css', () => ({}))
vi.mock('element-plus/es/components/form/style/css', () => ({}))

const wrappers = []
afterEach(() => {
  while (wrappers.length) {
    wrappers.pop().unmount()
  }
})

const getVisibleCodes = (wrapper, cellIndex) =>
  wrapper.findAll('.el-table__body tbody tr').map((tr) => {
    const cells = tr.findAll('td')
    return cells[cellIndex]?.text().trim()
  })

describe('tableSort comparator utilities', () => {
  test('parses numbers, decimals, currencies, and percentages while preserving leading-zero codes as strings', () => {
    expect(parseNumericValue(12.5)).toBe(12.5)
    expect(parseNumericValue('100.00')).toBe(100)
    expect(parseNumericValue('¥1,234.50')).toBe(1234.5)
    expect(parseNumericValue('-¥100.00')).toBe(-100)
    expect(parseNumericValue('+¥50')).toBe(50)
    expect(parseNumericValue('¥-25.5')).toBe(-25.5)
    expect(parseNumericValue('9.5%')).toBe(0.095)
    expect(parseNumericValue('-42.8')).toBe(-42.8)
    expect(parseNumericValue('0005')).toBeNull()
    expect(parseNumericValue('BOM-10')).toBeNull()
  })

  test('parses ISO and slash dates cleanly', () => {
    expect(parseDateTimestamp('2026-03-01')).toBeLessThan(parseDateTimestamp('2026-03-10'))
    expect(parseDateTimestamp('2026/02')).toBeLessThan(parseDateTimestamp('2026/03'))
    expect(parseDateTimestamp('2026-03-01 09:00:00')).toBeLessThan(
      parseDateTimestamp('2026-03-01 18:30:00')
    )
    expect(parseDateTimestamp('not-a-date')).toBeNull()
  })

  test('compares decimal strings numerically, handles nulls/empties, and compares Chinese natural strings', () => {
    expect(smartCompareTableValues('20.00', '100.00')).toBeLessThan(0)
    expect(smartCompareTableValues('¥1,200.00', '¥300.00')).toBeGreaterThan(0)
    expect(smartCompareTableValues('BOM-2', 'BOM-10')).toBeLessThan(0)
    expect(smartCompareTableValues('2026-01-02', '2026-01-10')).toBeLessThan(0)
    expect(smartCompareTableValues(null, '10')).toBeLessThan(0)
    expect(smartCompareTableValues('', 'abc')).toBeLessThan(0)
    expect(smartCompareTableValues(undefined, '')).toBe(0)
    expect(smartCompareTableValues(false, true)).toBeLessThan(0)
    expect(readNestedProp({ meta: { code: 'M01' } }, 'meta.code')).toBe('M01')
  })
})

describe('BusinessTable standalone auto-sort with real Element Plus', () => {
  const sampleRows = [
    { id: 1, code: 'BOM-10', name: '十号部件', amount: '20.00', updatedAt: '2026-03-02' },
    { id: 2, code: 'BOM-2', name: '二号部件', amount: '100.00', updatedAt: '2026-03-10' },
    { id: 3, code: 'BOM-1', name: '一号部件', amount: '5.50', updatedAt: '2026-03-01' }
  ]

  const mountBusinessTable = async (extraProps = {}, customColumns = null) => {
    const wrapper = mount(BusinessTable, {
      props: {
        title: '测试列表',
        data: sampleRows,
        rowKey: 'id',
        labelKey: 'code',
        ...extraProps
      },
      slots: {
        default: () =>
          customColumns || [
            h(ElTableColumn, { type: 'index', label: '序号', width: 55 }),
            h(ElTableColumn, { prop: 'code', label: '编码', width: 120 }),
            h(ElTableColumn, { prop: 'name', label: '名称', width: 120, sortable: false }),
            h(ElTableColumn, { prop: 'amount', label: '金额', width: 120 }),
            h(ElTableColumn, { prop: 'updatedAt', label: '日期', width: 120 }),
            h(ElTableColumn, { label: '无字段列', width: 100 }),
            h(ElTableColumn, { label: '操作', className: 'operation-column', width: 100 })
          ]
      }
    })
    wrappers.push(wrapper)
    await flushPromises()
    return wrapper
  }

  test('enables sorting on eligible prop columns, respects explicit :sortable="false", skips structural/operation/unpropped columns', async () => {
    const wrapper = await mountBusinessTable()
    const tableRef = wrapper.vm.tableRef
    const columns = tableRef.columns

    const byLabel = (label) => columns.find((col) => col.label === label)
    expect(columns.find((col) => col.type === 'selection').sortable).toBe(false)
    expect(byLabel('序号').sortable).toBe(false)
    expect(byLabel('无字段列').sortable).toBe(false)
    expect(byLabel('操作').sortable).toBe(false)
    expect(byLabel('名称').sortable).toBe(false)
    expect(byLabel('编码').sortable).toBe(true)
    expect(byLabel('金额').sortable).toBe(true)
    expect(byLabel('日期').sortable).toBe(true)

    // 验证表头真实渲染了 Element Plus ▲▼ 排序按钮 DOM（.caret-wrapper）
    const headerCells = wrapper.findAll('.el-table__header thead th')
    const headerByLabel = (label) => headerCells.find((th) => th.text().includes(label))
    expect(headerByLabel('编码').find('.caret-wrapper').exists()).toBe(true)
    expect(headerByLabel('编码').findAll('.caret-wrapper .sort-caret')).toHaveLength(2)
    expect(headerByLabel('金额').find('.caret-wrapper').exists()).toBe(true)
    expect(headerByLabel('日期').find('.caret-wrapper').exists()).toBe(true)
    expect(headerByLabel('序号').find('.caret-wrapper').exists()).toBe(false)
    expect(headerByLabel('名称').find('.caret-wrapper').exists()).toBe(false)
    expect(headerByLabel('无字段列').find('.caret-wrapper').exists()).toBe(false)
    expect(headerByLabel('操作').find('.caret-wrapper').exists()).toBe(false)

    // 点击“金额”列头升序：5.50 -> 20.00 -> 100.00（非字符串字典序）
    const amountHeader = headerByLabel('金额')
    await amountHeader.trigger('click')
    await nextTick()

    // selection(0), index(1), code(2), name(3), amount(4)
    expect(getVisibleCodes(wrapper, 2)).toEqual(['BOM-1', 'BOM-10', 'BOM-2'])

    // 再次点击降序：100.00 -> 20.00 -> 5.50
    await amountHeader.trigger('click')
    await nextTick()
    expect(getVisibleCodes(wrapper, 2)).toEqual(['BOM-2', 'BOM-10', 'BOM-1'])

    // 验证键盘上下导航遵循当前排序后的表格视图顺序
    await wrapper.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    expect(wrapper.vm.selectedRow?.code).toBe('BOM-2')
    await wrapper.trigger('keydown', { key: 'ArrowDown' })
    await nextTick()
    expect(wrapper.vm.selectedRow?.code).toBe('BOM-10')
  })

  test('disables auto sort when autoSort is false', async () => {
    const wrapper = await mountBusinessTable({ autoSort: false })
    const columns = wrapper.vm.tableRef.columns
    expect(columns.find((col) => col.label === '金额').sortable).toBe(false)
    expect(wrapper.findAll('.el-table__header thead th .caret-wrapper')).toHaveLength(0)
  })

  test('renders sort carets after skeleton loading transitions and supports sort-by getter columns', async () => {
    const wrapper = await mountBusinessTable(
      { loading: true, data: [] },
      [
        h(ElTableColumn, { prop: 'code', label: '编码', width: 120 }),
        h(ElTableColumn, { label: '文本金额', width: 120, sortBy: row => row.amount }),
        h(ElTableColumn, { label: '禁用计算列', width: 120, sortBy: row => row.amount, sortable: false })
      ]
    )
    await wrapper.setProps({ loading: false, data: sampleRows })
    await flushPromises()
    await nextTick()

    const headerCells = wrapper.findAll('.el-table__header thead th')
    const codeHeader = headerCells.find((th) => th.text().includes('编码'))
    const calcHeader = headerCells.find((th) => th.text().includes('文本金额'))
    const disabledCalcHeader = headerCells.find((th) => th.text().includes('禁用计算列'))
    expect(codeHeader.find('.caret-wrapper').exists()).toBe(true)
    expect(calcHeader.find('.caret-wrapper').exists()).toBe(true)
    expect(disabledCalcHeader.find('.caret-wrapper').exists()).toBe(false)

    // sortBy 返回字符串 "5.50" / "20.00" / "100.00" 时仍走智能数值比较而非字典序
    await calcHeader.trigger('click')
    await nextTick()
    expect(getVisibleCodes(wrapper, 1)).toEqual(['BOM-1', 'BOM-10', 'BOM-2'])
  })
})

describe('tableAutoSortPlugin on raw ElTable', () => {
  const rows = [
    { id: 1, code: 'A10', amount: '20.00' },
    { id: 2, code: 'A2', amount: '100.00' }
  ]

  const mountPluginTable = async (tableProps = {}, columnsFn, { wrapInForm = false } = {}) => {
    const columns = columnsFn || (() => [
      h(ElTableColumn, { type: 'selection', width: 45 }),
      h(ElTableColumn, { prop: 'code', label: '编码' }),
      h(ElTableColumn, { prop: 'amount', label: '金额' }),
      h(ElTableColumn, { prop: 'id', label: '禁用列', sortable: false }),
      h(ElTableColumn, { label: '操作', className: 'operation-column' })
    ])
    const RootComp = defineComponent({
      setup() {
        return () => {
          const tableNode = h(ElTable, { data: rows, rowKey: 'id', ...tableProps }, { default: columns })
          return wrapInForm ? h(ElForm, {}, { default: () => [tableNode] }) : tableNode
        }
      }
    })
    const wrapper = mount(RootComp, {
      global: { plugins: [tableAutoSortPlugin] }
    })
    wrappers.push(wrapper)
    await flushPromises()
    return wrapper
  }

  const getPluginTable = (wrapper) => {
    const comp = wrapper.findComponent(ElTable)
    return comp.vm?.$.exposed || comp.vm
  }

  test('enables smart sorting on normal ElTable and sorts decimal strings numerically', async () => {
    const wrapper = await mountPluginTable()
    const table = getPluginTable(wrapper)
    const byLabel = (label) => table.columns.value.find((col) => col.label === label)

    expect(byLabel('编码').sortable).toBe(true)
    expect(byLabel('金额').sortable).toBe(true)
    expect(byLabel('禁用列').sortable).toBe(false)
    expect(byLabel('操作').sortable).toBe(false)

    const amountHeader = wrapper.findAll('.el-table__header thead th').find((th) => th.text().includes('金额'))
    await amountHeader.trigger('click')
    await nextTick()
    expect(getVisibleCodes(wrapper, 1)).toEqual(['A10', 'A2'])
  })

  test('keeps grouped parent column non-sortable while enabling leaf columns', async () => {
    const wrapper = await mountPluginTable({}, () => [
      h(ElTableColumn, { label: '本期发生额' }, {
        default: () => [
          h(ElTableColumn, { prop: 'code', label: '借方' }),
          h(ElTableColumn, { prop: 'amount', label: '贷方' })
        ]
      })
    ])
    const table = getPluginTable(wrapper)
    const topGroup = table.store.states.originColumns.value[0]
    expect(topGroup.sortable).toBe(false)
    expect(topGroup.children.every((child) => child.sortable === true)).toBe(true)
  })

  test('skips tables inside ElForm, tree-props tables, data-no-auto-sort tables, and custom @sort-change tables', async () => {
    const formWrapper = await mountPluginTable({}, null, { wrapInForm: true })
    const formTable = getPluginTable(formWrapper)
    expect(formTable.columns.value.find((c) => c.label === '金额').sortable).toBe(false)

    const treeWrapper = await mountPluginTable({ treeProps: { children: 'children' } })
    const treeTable = getPluginTable(treeWrapper)
    expect(treeTable.columns.value.find((c) => c.label === '金额').sortable).toBe(false)

    const optOutWrapper = await mountPluginTable({ 'data-no-auto-sort': '' })
    const optOutTable = getPluginTable(optOutWrapper)
    expect(optOutTable.columns.value.find((c) => c.label === '金额').sortable).toBe(false)

    const customSortWrapper = await mountPluginTable(
      { onSortChange: vi.fn() },
      () => [
        h(ElTableColumn, { prop: 'code', label: '编码', sortable: 'custom' }),
        h(ElTableColumn, { prop: 'amount', label: '金额' })
      ]
    )
    const customTable = getPluginTable(customSortWrapper)
    expect(customTable.columns.value.find((c) => c.label === '编码').sortable).toBe('custom')
    expect(customTable.columns.value.find((c) => c.label === '金额').sortable).toBe(false)
  })
})

describe('table sorting view source guards', () => {
  const readView = (rel) => fs.readFileSync(path.resolve('src/views', rel), 'utf8')

  test('accounting statements and mixed-row ledgers opt out of auto sorting', () => {
    for (const rel of [
      'finance/reports/BalanceSheet.vue',
      'finance/reports/IncomeStatement.vue',
      'finance/reports/LedgerReport.vue'
    ]) {
      expect(readView(rel)).toContain('data-no-auto-sort')
    }
  })

  test('SalesOrders no longer declares orphan sortable="custom" without @sort-change', () => {
    const salesOrders = readView('sales/SalesOrders.vue')
    expect(salesOrders).not.toContain('sortable="custom"')
  })

  test('no view declares redundant bare sortable attribute on el-table-column', () => {
    const walkViews = (dir, out = []) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walkViews(full, out)
        else if (entry.name.endsWith('.vue')) out.push(full)
      }
      return out
    }
    const offenders = []
    for (const file of walkViews(path.resolve('src/views'))) {
      const tpl = (fs.readFileSync(file, 'utf8').match(/<template>([\s\S]*)<\/template>/) || [])[1] || ''
      for (const colMatch of tpl.matchAll(/<el-table-column\b([^>]*)>/g)) {
        const attrs = colMatch[1]
        if (/\bsortable\b/.test(attrs) && !/sortable\s*=\s*['"]custom['"]/.test(attrs) && !/:sortable\s*=\s*['"]false['"]/.test(attrs)) {
          offenders.push(path.relative(path.resolve('src/views'), file).replace(/\\/g, '/'))
        }
      }
    }
    expect(offenders).toEqual([])
  })

  test('every inline-editable el-table with prop columns is inside el-form or opts out via data-no-auto-sort', () => {
    const walkViews = (dir, out = []) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walkViews(full, out)
        else if (entry.name.endsWith('.vue')) out.push(full)
      }
      return out
    }
    const hasEditableInput = (node) => {
      if (!node || node.type !== 1) return false
      if (/^el-(input|input-number|select|date-picker|switch|radio-group|checkbox|cascader|autocomplete|tree-select)$/.test(node.tag)) {
        if ((node.props || []).some((p) => p.name === 'model')) return true
      }
      return (node.children || []).some(hasEditableInput)
    }
    const offenders = []
    const visit = (node, ancestors, rel) => {
      if (!node || typeof node !== 'object') return
      if (node.type === 1 && node.tag === 'el-table') {
        const inForm = ancestors.some((a) => a.tag === 'el-form')
        const props = node.props || []
        const skipped = inForm || props.some((p) =>
          p.name === 'data-no-auto-sort' ||
          (p.name === 'on' && p.arg?.content === 'sort-change') ||
          (p.name === 'bind' && ['tree-props', 'treeProps', 'lazy'].includes(p.arg?.content)) ||
          ['tree-props', 'lazy'].includes(p.name)
        )
        const hasPropCol = (node.children || []).some((c) =>
          c.type === 1 &&
          c.tag === 'el-table-column' &&
          (c.props || []).some((p) => p.name === 'prop' || (p.name === 'bind' && p.arg?.content === 'prop'))
        )
        if (!skipped && hasPropCol && hasEditableInput(node)) {
          offenders.push(`${rel}:${node.loc.start.line}`)
        }
      }
      const nextAncestors = node.type === 1 ? [...ancestors, node] : ancestors
      for (const child of (node.children || [])) visit(child, nextAncestors, rel)
    }

    for (const file of walkViews(path.resolve('src/views'))) {
      const src = fs.readFileSync(file, 'utf8')
      const scriptIdx = src.indexOf('<script')
      const head = scriptIdx > 0 ? src.slice(0, scriptIdx) : src
      const tpl = (head.match(/<template>([\s\S]*)<\/template>/) || [])[1]
      if (!tpl) continue
      const rel = path.relative(path.resolve('src/views'), file).replace(/\\/g, '/')
      visit(parseTemplate(tpl), [], rel)
    }
    expect(offenders).toEqual([])
  })
})
