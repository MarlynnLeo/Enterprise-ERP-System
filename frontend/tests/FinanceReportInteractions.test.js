import { getExposedInstance } from './helpers/componentPublicInstance'
import { writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElButton, ElCard, ElRow, ElCol, ElForm, ElFormItem, ElDatePicker, ElSelect, ElOption, ElCheckbox, ElTable, ElTableColumn, ElIcon, ElEmpty, ElAlert } from 'element-plus'
import PageHeader from '@/components/ui/PageHeader.vue'
import FinanceQueryCard from '@/components/common/FinanceQueryCard.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { permission } from '@/directives/permission'
import BalanceSheet from '@/views/finance/reports/BalanceSheet.vue'
import IncomeStatement from '@/views/finance/reports/IncomeStatement.vue'
import CashFlow from '@/views/finance/reports/CashFlow.vue'
import StandardCashFlow from '@/views/finance/reports/StandardCashFlow.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  reports: Object.fromEntries(['getBalanceSheet', 'getIncomeStatement', 'getCashFlow', 'getStandardCashFlow'].map(name => [name, vi.fn()])),
  message: { warning: vi.fn(), error: vi.fn(), success: vi.fn() },
  print: vi.fn(), preview: vi.fn(), company: vi.fn(), excel: vi.fn(), write: vi.fn(),
  workbooks: [], downloads: [],
}))
vi.mock('@/api', () => ({ financeApi: { reports: mocks.reports } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('@/services/printService', () => ({ default: { generateByDefaultTemplate: mocks.print, previewDocument: mocks.preview, getCompanyInfo: mocks.company } }))
vi.mock('@/utils/lazyVendors', () => ({ loadExcelJS: mocks.excel }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ permissions: ['finance:reports:view', 'finance:reports:standard-cash-flow:view'], permissionsLoaded: true, hasPermission: () => true, hasChildPermission: () => false }) }))

class Workbook {
  constructor() {
    this.sheets = []
    this.xlsx = { writeBuffer: () => mocks.write(this) }
    mocks.workbooks.push(this)
  }
  addWorksheet(name) {
    const rows = [], styles = new Map()
    const rowStyle = number => {
      if (!styles.has(number)) styles.set(number, { getCell: () => ({}) })
      return styles.get(number)
    }
    const sheet = { name, rows, addRow(value) { rows.push(value); return rowStyle(rows.length) },
      getRow: rowStyle, mergeCells() {} }
    this.sheets.push(sheet)
    return sheet
  }
}
const excelModule = { Workbook }
const base = 123456.78
const amountText = value => Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const row = (unit, name = '货币资金') => ({ id: name, name, amount: base / unit, compareAmount: 100000 / unit, change: 23456.78 / unit, changePercent: 23.46 })
const fixtures = {
  balance: unit => ({ summary: { assetsTotal: base / unit, liabilitiesTotal: 23456.78 / unit, equityTotal: 100000 / unit, liabilitiesAndEquityTotal: base / unit },
    assets: { items: [row(unit)] }, liabilities: { items: [{ ...row(unit, '应付账款'), amount: 23456.78 / unit }] }, equity: { items: [{ ...row(unit, '实收资本'), amount: 100000 / unit }] } }),
  income: unit => [{ ...row(unit, '一、营业收入'), code: 'INCOME', children: [{ ...row(unit, '主营业务收入'), children: [row(unit, '三级收入明细')] }] },
    { ...row(unit, '三、净利润'), code: 'NET_INCOME' }],
  cash: unit => {
    const account = { id: 1, name: '库存现金', type: 'cash', lastMonthBalance: 0, currentMonthIncome: base / unit, currentMonthExpense: 0, currentMonthBalance: base / unit }
    return [account, { ...account, id: 2, name: '基本银行户', type: 'bank', currentMonthIncome: 0, currentMonthBalance: 0 }, { ...account, id: 'total', name: '合计', type: 'total' }]
  },
  standard: unit => ({ summary: { operatingCashFlow: base / unit, investingCashFlow: 0, financingCashFlow: 0, netCashIncrease: base / unit, endingCash: base / unit },
    items: [{ id: 'header', name: '经营活动', amount: null, isHeader: true }, { ...row(unit, '经营活动现金流量净额'), rowNum: 1, compareAmount: null }] }),
}
const cases = [
  { key: 'balance', component: BalanceSheet, method: 'getBalanceSheet', title: '资产负债表', printField: 'amount', period: 'report_date' },
  { key: 'income', component: IncomeStatement, method: 'getIncomeStatement', title: '利润表', printField: 'amount', period: 'report_period' },
  { key: 'cash', component: CashFlow, method: 'getCashFlow', title: '出纳月报表', printField: 'current_month_income', period: 'report_period' },
  { key: 'standard', component: StandardCashFlow, method: 'getStandardCashFlow', title: '现金流量表（间接法）', printField: 'amount', period: 'report_period' },
]
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const observations = []
let wrapper
const button = text => wrapper.findAll('button').find(item => item.text().trim() === text)
const reportHeader = () => wrapper.find('.report-header').exists() ? wrapper.get('.report-header').text() : wrapper.find('.report-title').text()
const prepareQuery = async (item, unit = 1000, month = '10') => {
  if (item.key === 'balance') await fillField(wrapper, '报表日期', `2026-${month}-20`)
  else if (item.key === 'cash') await fillField(wrapper, '报表年月', `2026-${month}`)
  else {
    await fillField(wrapper, '开始日期', `2026-${month}-01`)
    await fillField(wrapper, '结束日期', `2026-${month}-20`)
  }
  await fillField(wrapper, '单位', unit)
}
const open = async item => {
  wrapper = mount(item.component, { global: {
    stubs: { ...financeStubs,
      FinanceQueryCard: { props: ['loading'], emits: ['search', 'reset'], template: '<div><slot name="basic"/><slot name="advanced"/><button :disabled="loading" @click="$emit(\'search\')">查询</button><button @click="$emit(\'reset\')">重置</button></div>' },
      ElCheckbox: { props: ['modelValue'], emits: ['update:modelValue'], template: '<label><input type="checkbox" :checked="modelValue" @change="$emit(\'update:modelValue\', $event.target.checked)"/><slot/></label>' },
    }, directives: financeDirectives,
  } })
  await flushPromises()
  await clickButton(wrapper, '重置')
  await prepareQuery(item)
}
beforeEach(() => {
  wrapper = null
  mocks.workbooks.length = 0
  mocks.downloads.length = 0
  cases.forEach(item => mocks.reports[item.method].mockReset().mockImplementation(async params => ({ data: fixtures[item.key](params.unit) })))
  Object.values(mocks.message).forEach(fn => fn.mockReset())
  mocks.print.mockReset().mockResolvedValue('<html>report</html>')
  mocks.preview.mockReset()
  mocks.company.mockReset().mockResolvedValue({ company_name: '验收公司' })
  mocks.excel.mockReset().mockResolvedValue(excelModule)
  mocks.write.mockReset().mockResolvedValue(new Uint8Array([1]))
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:finance-report'), revokeObjectURL: vi.fn() }))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { mocks.downloads.push(this.download) })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => {
  observations.push({ test: expect.getState().currentTestName,
    buttons: wrapper?.findAll('button').map(item => ({ text: item.text(), disabled: item.element.disabled })) || [],
    requests: Object.fromEntries(cases.map(item => [item.method, mocks.reports[item.method].mock.calls.map(call => call[0])])),
    prints: mocks.print.mock.calls.map(call => ({ template: call[1], payload: call[2] })),
    sheets: mocks.workbooks.flatMap(book => book.sheets.map(sheet => ({ name: sheet.name, rows: sheet.rows }))),
    downloads: [...mocks.downloads], errors: mocks.message.error.mock.calls.map(call => call[0]),
  })
  wrapper?.unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})
afterAll(() => { if (process.env.FINANCE_REPORT_UAT_OUTPUT) writeFileSync(process.env.FINANCE_REPORT_UAT_OUTPUT, JSON.stringify(observations, null, 2)) })

describe.each(cases)('$title actual report controls', item => {
  test.each([1000, 10000])('uses server-scaled unit %i in the table, print payload and exported workbook', async unit => {
    await open(item)
    await prepareQuery(item, unit)
    await clickButton(wrapper, '生成报表')
    expect(mocks.reports[item.method]).toHaveBeenLastCalledWith(expect.objectContaining({ unit }))
    const expected = amountText(base / unit)
    expect(wrapper.get('.report-body').text()).toContain(expected)
    expect(reportHeader()).toContain(unit === 1000 ? '千元' : '万元')
    await clickButton(wrapper, '打印报表')
    const payload = mocks.print.mock.lastCall[2]
    expect(payload.unit_text).toBe(unit === 1000 ? '千元' : '万元')
    expect(payload.items.some(row => row[item.printField] === expected)).toBe(true)
    if (item.key === 'balance') expect(payload.total_liabilities_equity).toBe(expected)
    if (item.key === 'cash') expect(payload.account_count).toBe(2)
    expect(mocks.preview).toHaveBeenCalledOnce()
    await clickButton(wrapper, '导出Excel')
    const rows = mocks.workbooks.at(-1).sheets[0].rows
    expect(rows.flatMap(row => Array.isArray(row) ? row : Object.values(row)).some(value => value === expected || value === base / unit)).toBe(true)
    expect(JSON.stringify(rows)).toContain(unit === 1000 ? '千元' : '万元')
    expect(mocks.downloads).toHaveLength(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:finance-report')
  })

  test('editing filters keeps the visible report and its printed metadata tied to the generated query', async () => {
    await open(item)
    await clickButton(wrapper, '生成报表')
    const header = reportHeader(), body = wrapper.get('.report-body').text()
    await prepareQuery(item, 10000, '11')
    expect(reportHeader()).toBe(header)
    expect(wrapper.get('.report-body').text()).toBe(body)
    await clickButton(wrapper, '打印报表')
    expect(mocks.print.mock.lastCall[2].unit_text).toBe('千元')
    expect(mocks.print.mock.lastCall[2][item.period]).not.toContain('11')
  })

  test('reset and a newer request invalidate an older response; loading disables print and export', async () => {
    await open(item)
    const old = deferred(), newer = deferred()
    mocks.reports[item.method].mockImplementationOnce(() => old.promise).mockImplementationOnce(() => newer.promise)
    await clickButton(wrapper, '生成报表')
    expect(button('打印报表').element.disabled).toBe(true)
    expect(button('导出Excel').element.disabled).toBe(true)
    await clickButton(wrapper, '重置')
    await prepareQuery(item, 10000, '11')
    await clickButton(wrapper, '生成报表')
    newer.resolve({ data: fixtures[item.key](10000) })
    await flushPromises()
    const header = reportHeader(), body = wrapper.get('.report-body').text()
    old.resolve({ data: fixtures[item.key](1) })
    await flushPromises()
    expect(reportHeader()).toBe(header)
    expect(wrapper.get('.report-body').text()).toBe(body)
    expect(button('打印报表').element.disabled).toBe(false)
  })

  test('a failed generation removes the old report and actions, and retry restores the report', async () => {
    await open(item)
    await clickButton(wrapper, '生成报表')
    mocks.reports[item.method].mockRejectedValueOnce(new Error('连接中断'))
    await clickButton(wrapper, '生成报表')
    expect(wrapper.find('.report-body').exists()).toBe(false)
    expect(wrapper.find('.statistics-row').exists()).toBe(false)
    expect(button('打印报表').element.disabled).toBe(true)
    expect(button('导出Excel').element.disabled).toBe(true)
    expect(mocks.message.error).toHaveBeenCalledOnce()
    await clickButton(wrapper, '生成报表')
    expect(wrapper.get('.report-body').text()).toContain(amountText(base / 1000))
  })

  test('lazy export retains the clicked report after filters change and another report is generated', async () => {
    await open(item)
    await clickButton(wrapper, '生成报表')
    const lazy = deferred()
    mocks.excel.mockImplementationOnce(() => lazy.promise)
    await clickButton(wrapper, '导出Excel')
    expect(button('导出Excel').element.disabled).toBe(true)
    await clickButton(wrapper, '导出Excel')
    expect(mocks.excel).toHaveBeenCalledOnce()
    await prepareQuery(item, 10000, '11')
    await clickButton(wrapper, '生成报表')
    lazy.resolve(excelModule)
    await flushPromises()
    const rows = mocks.workbooks.at(-1).sheets[0].rows
    expect(JSON.stringify(rows)).toContain('千元')
    expect(JSON.stringify(rows)).not.toContain('万元')
    expect(rows.flatMap(row => Array.isArray(row) ? row : Object.values(row)).some(value => value === amountText(base / 1000) || value === base / 1000)).toBe(true)
    expect(mocks.downloads[0]).toContain('2026-10')
    expect(mocks.downloads[0]).not.toContain('2026-11')
    expect(reportHeader()).toContain('万元')
  })

  test('print failure and export failure unlock their buttons for a successful retry', async () => {
    await open(item)
    await clickButton(wrapper, '生成报表')
    mocks.print.mockRejectedValueOnce(new Error('模板不可用'))
    await clickButton(wrapper, '打印报表')
    expect(button('打印报表').element.disabled).toBe(false)
    await clickButton(wrapper, '打印报表')
    expect(mocks.preview).toHaveBeenCalledOnce()
    mocks.excel.mockRejectedValueOnce(new Error('导出组件不可用'))
    await clickButton(wrapper, '导出Excel')
    expect(button('导出Excel').element.disabled).toBe(false)
    await clickButton(wrapper, '导出Excel')
    expect(mocks.downloads).toHaveLength(1)
    expect(mocks.message.error).toHaveBeenCalledTimes(2)
  })

  test('unmount ignores a pending report and does not open a late print preview or export download', async () => {
    await open(item)
    await clickButton(wrapper, '生成报表')
    const print = deferred(), write = deferred(), report = deferred()
    mocks.print.mockImplementationOnce(() => print.promise)
    mocks.write.mockImplementationOnce(() => write.promise)
    mocks.reports[item.method].mockImplementationOnce(() => report.promise)
    await clickButton(wrapper, '打印报表')
    await clickButton(wrapper, '打印报表')
    expect(mocks.print).toHaveBeenCalledOnce()
    await clickButton(wrapper, '导出Excel')
    await clickButton(wrapper, '生成报表')
    const successCount = mocks.message.success.mock.calls.length
    wrapper.unmount()
    wrapper = null
    print.resolve('<html>late</html>')
    write.resolve(new Uint8Array([1]))
    report.resolve({ data: fixtures[item.key](1) })
    await flushPromises()
    expect(mocks.preview).not.toHaveBeenCalled()
    expect(mocks.downloads).toEqual([])
    expect(mocks.message.success).toHaveBeenCalledTimes(successCount)
  })
})

test('balance comparison columns and export rows use the accepted comparison date', async () => {
  const item = cases[0]
  await open(item)
  await fillField(wrapper, '比较日期', '2026-09-20')
  await clickButton(wrapper, '生成报表')
  await fillField(wrapper, '比较日期', '')
  expect(wrapper.findAll('[data-column="期初余额"]')).toHaveLength(2)
  await clickButton(wrapper, '导出Excel')
  expect(JSON.stringify(mocks.workbooks[0].sheets[0].rows)).toContain('2026-09-20')
})

test('income comparison columns, printed changes and nested export rows remain complete', async () => {
  await open(cases[1])
  await wrapper.get('input[type="checkbox"]').setValue(true)
  await fillField(wrapper, '比较开始日期', '2026-09-01')
  await fillField(wrapper, '比较结束日期', '2026-09-20')
  await clickButton(wrapper, '生成报表')
  await wrapper.get('input[type="checkbox"]').setValue(false)
  expect(wrapper.find('[data-column="变动"]').exists()).toBe(true)
  await clickButton(wrapper, '打印报表')
  expect(mocks.print.mock.lastCall[2].compare_period).toContain('2026年9月')
  expect(mocks.print.mock.lastCall[2].items[0].change_amount).toBe('23.46')
  await clickButton(wrapper, '导出Excel')
  expect(JSON.stringify(mocks.workbooks[0].sheets[0].rows)).toContain('三级收入明细')
})

test.each(cases.filter(item => ['balance', 'income'].includes(item.key)))('$title shows every nested line without tree controls and preserves checked, printed and exported amounts', async item => {
  const assets = [{ id: 'a0', name: '资产合计', amount: 91.25, children: [
    { id: 'a1', name: '货币资金分类', amount: 91.25, hasChildren: true, children: [
      { id: 'a2', name: '库存现金明细', amount: 31.25 },
    ] },
  ] }]
  const liabilities = [{ id: 'l0', name: '负债合计', amount: 20, children: [
    { id: 'l1', name: '应付账款明细', amount: 20 },
  ] }]
  const equity = [{ id: 'e0', name: '权益合计', amount: 71.25 }]
  const data = item.key === 'balance'
    ? { summary: { assetsTotal: 91.25, liabilitiesAndEquityTotal: 91.25 }, assets: { items: assets }, liabilities: { items: liabilities }, equity: { items: equity } }
    : fixtures.income(1)
  mocks.reports[item.method].mockResolvedValueOnce({ data })
  wrapper = mount(item.component, { attachTo: document.body, global: {
    components: { ElButton, ElCard, ElRow, ElCol, ElForm, ElFormItem, ElDatePicker, ElSelect, ElOption, ElCheckbox, ElTable, ElTableColumn, ElIcon, ElEmpty, ElAlert, PageHeader, FinanceQueryCard, EmptyState },
    directives: { loading: () => {}, permission },
  } })
  await clickButton(wrapper, '生成报表')
  const tables = wrapper.findAllComponents(ElTable)
  const expectedNames = item.key === 'balance'
    ? ['资产合计', '货币资金分类', '库存现金明细', '负债合计', '应付账款明细', '权益合计']
    : ['一、营业收入', '主营业务收入', '三级收入明细', '三、净利润']
  const expectedLevels = item.key === 'balance' ? [0, 1, 2, 0, 1, 0] : [0, 1, 2, 0]
  const rows = tables.flatMap(table => table.props('data'))
  expect(rows.map(row => row.name)).toEqual(expectedNames)
  expect(rows.map(row => row.level)).toEqual(expectedLevels)
  expect(rows.every(row => !('children' in row) && !('hasChildren' in row))).toBe(true)
  expect(wrapper.findAll('.el-table__body tbody tr')).toHaveLength(expectedNames.length)
  expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
  expect(wrapper.find('[style*="padding-left: 32px"]').exists()).toBe(true)
  if (item.key === 'balance') expect(rows.map(row => row.amount)).toEqual([91.25, 91.25, 31.25, 20, 20, 71.25])

  await tables[0].get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
  await vi.waitFor(() => expect(getExposedInstance(tables[0]).getSelectionRows()).toHaveLength(tables[0].props('data').length))
  await clickButton(wrapper, '打印报表')
  expect(mocks.print.mock.lastCall[2].items.map(row => row.name.trim())).toEqual(expectedNames)
  await clickButton(wrapper, '导出Excel')
  const exportNames = mocks.workbooks[0].sheets[0].rows
    .filter(row => Array.isArray(row) && expectedNames.includes(String(row[0]).trim()))
    .map(row => String(row[0]).trim())
  expect(exportNames).toEqual(expectedNames)
  if (item.key === 'balance') expect(mocks.print.mock.lastCall[2].total_assets).toBe('91.25')
})

test('cash statistics exclude the total row and show real zero amounts with the selected unit', async () => {
  await open(cases[2])
  await clickButton(wrapper, '生成报表')
  expect(wrapper.findAll('.stat-value').map(item => item.text())).toEqual(['123.46', '0.00', '123.46', '123.46', '2'])
  expect(wrapper.get('.cashier-table').text()).toContain('0.00')
  expect(wrapper.get('.statistics-row').text()).toContain('本月总收入（千元）')
})

test.each(cases.filter(item => ['cash', 'standard'].includes(item.key)))('$title multiselect preserves complete print/export data and clears after regeneration', async item => {
  wrapper = mount(item.component, { attachTo: document.body, global: {
    components: { ElButton, ElCard, ElRow, ElCol, ElForm, ElFormItem, ElDatePicker, ElSelect, ElOption, ElCheckbox, ElTable, ElTableColumn, ElIcon, ElEmpty, ElAlert, PageHeader, FinanceQueryCard, EmptyState },
    directives: { loading: () => {}, permission },
  } })
  await flushPromises()
  await clickButton(wrapper, '生成报表')
  const data = item.key === 'cash' ? fixtures.cash(1) : fixtures.standard(1).items
  const inputs = () => wrapper.findAll('tbody .native-table-selection-cell input')
  await inputs()[1].setValue(true)
  expect(wrapper.get('[role="status"]').text()).toBe('已选择 1 项')
  expect(wrapper.get('thead .el-checkbox__input').classes()).toContain('is-indeterminate')

  await clickButton(wrapper, '打印报表')
  expect(mocks.print.mock.lastCall[2].items.map(row => row.name)).toEqual(data.map(row => row.name))
  await clickButton(wrapper, '导出Excel')
  const exported = JSON.stringify(mocks.workbooks[0].sheets[0].rows)
  data.forEach(row => expect(exported).toContain(row.name))
  expect(exported).not.toContain('已选择')

  await wrapper.get('thead .native-table-selection-cell input').setValue(true)
  expect(inputs().every(input => input.element.checked)).toBe(true)
  await clickButton(wrapper, '生成报表')
  expect(wrapper.find('caption').exists()).toBe(false)
  expect(inputs().every(input => !input.element.checked)).toBe(true)
})

test('standard cash flow omits an absent comparison column and exports an actual comparison amount when present', async () => {
  await open(cases[3])
  await clickButton(wrapper, '生成报表')
  expect(wrapper.get('thead').text()).not.toContain('上期金额')
  const data = fixtures.standard(1000)
  data.items[1].compareAmount = 100
  mocks.reports.getStandardCashFlow.mockResolvedValueOnce({ data })
  await clickButton(wrapper, '生成报表')
  expect(wrapper.get('thead').text()).toContain('上期金额')
  await clickButton(wrapper, '导出Excel')
  expect(mocks.workbooks[0].sheets[0].rows).toContainEqual(expect.objectContaining({ compareAmount: 100 }))
})

test.each(cases.filter(item => item.key !== 'cash'))('$title rejects invalid or reversed report dates before requesting data', async item => {
  await open(item)
  const before = mocks.reports[item.method].mock.calls.length
  if (item.key === 'balance') await fillField(wrapper, '报表日期', '2026-02-30')
  else await fillField(wrapper, '开始日期', '2026-11-01')
  await clickButton(wrapper, '生成报表')
  expect(mocks.reports[item.method]).toHaveBeenCalledTimes(before)
  expect(mocks.message.warning).toHaveBeenCalledOnce()
})

test.each(cases)('$title rejects malformed response data and allows generating again', async item => {
  await open(item)
  mocks.reports[item.method].mockResolvedValueOnce({ data: { unexpected: [] } })
  await clickButton(wrapper, '生成报表')
  expect(wrapper.find('.report-body').exists()).toBe(false)
  expect(button('打印报表').element.disabled).toBe(true)
  expect(mocks.message.error).toHaveBeenCalledOnce()
  await clickButton(wrapper, '生成报表')
  expect(wrapper.find('.report-body').exists()).toBe(true)
})

describe.each(cases)('$title with real Element Plus controls', item => {
  test.each([1000, 10000])('selects unit %i and dates, queries, prints, exports and resets through the rendered controls', async unit => {
    wrapper = mount(item.component, { attachTo: document.body, global: {
      components: { ElButton, ElCard, ElRow, ElCol, ElForm, ElFormItem, ElDatePicker, ElSelect, ElOption, ElCheckbox, ElTable, ElTableColumn, ElIcon, ElEmpty, ElAlert, PageHeader, FinanceQueryCard, EmptyState },
      directives: { loading: () => {}, permission },
    } })
    await flushPromises()
    await clickButton(wrapper, '重置')
    const dates = item.key === 'balance' ? [['选择报表日期', '2026-10-20']]
      : item.key === 'cash' ? [['选择报表月份', '2026年10月']]
        : [['选择开始日期', '2026-10-01'], ['选择结束日期', '2026-10-20']]
    for (const [placeholder, value] of dates) {
      const input = wrapper.get(`input[placeholder="${placeholder}"]`)
      await input.setValue(value)
      await input.trigger('change')
      await input.trigger('blur')
      await flushPromises()
    }
    await clickButton(wrapper, '高级筛选')
    await wrapper.get('.el-select__wrapper').trigger('click')
    await flushPromises()
    const option = [...document.querySelectorAll('.el-select-dropdown__item')].find(element => element.textContent.trim() === (unit === 1000 ? '千元' : '万元'))
    expect(option).toBeDefined()
    option.click()
    await flushPromises()
    await clickButton(wrapper, '查询')
    expect(mocks.reports[item.method]).toHaveBeenLastCalledWith(expect.objectContaining({ unit }))
    if (item.key === 'balance') expect(mocks.reports[item.method].mock.lastCall[0].reportDate).toBe('2026-10-20')
    else expect(mocks.reports[item.method].mock.lastCall[0]).toEqual(expect.objectContaining({ startDate: '2026-10-01', endDate: item.key === 'cash' ? '2026-10-31' : '2026-10-20' }))
    const expected = amountText(base / unit)
    expect(wrapper.get('.report-body').text()).toContain(expected)
    expect(reportHeader()).toContain(unit === 1000 ? '千元' : '万元')
    await clickButton(wrapper, '打印报表')
    expect(mocks.print.mock.lastCall[2].items.some(row => row[item.printField] === expected)).toBe(true)
    await clickButton(wrapper, '导出Excel')
    expect(mocks.downloads).toHaveLength(1)
    await clickButton(wrapper, '重置')
    expect(wrapper.find('.report-body').exists()).toBe(false)
    expect(button('打印报表').element.disabled).toBe(true)
    expect(button('导出Excel').element.disabled).toBe(true)
    expect(button('打印报表').attributes('data-permission-denied')).toBeUndefined()
  })
})
