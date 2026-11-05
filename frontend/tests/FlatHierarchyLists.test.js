import { getExposedInstance } from './helpers/componentPublicInstance'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import { ElCheckbox } from 'element-plus/es/components/checkbox/index'
import Accounts from '@/views/finance/gl/Accounts.vue'
import Departments from '@/views/system/Departments.vue'
import ProductCategories from '@/views/baseData/ProductCategories.vue'
import ExpenseCategories from '@/views/finance/expenses/ExpenseCategories.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  accounts: vi.fn(), departments: vi.fn(), users: vi.fn(), updateStatus: vi.fn(),
  productCategories: vi.fn(), categoryOptions: vi.fn(), categoryStats: vi.fn(),
  expenses: vi.fn(), updateExpense: vi.fn(), deleteExpense: vi.fn(), confirm: vi.fn()
}))
vi.mock('@/api', () => ({
  financeApi: { accounts: { getOptions: mocks.accounts }, getExpenseCategories: mocks.expenses, updateExpenseCategory: mocks.updateExpense, deleteExpenseCategory: mocks.deleteExpense },
  systemApi: { getDepartments: mocks.departments, getUsersList: mocks.users, updateDepartmentStatus: mocks.updateStatus }
}))
vi.mock('@/api/baseData', () => ({ baseDataApi: {
  getProductCategories: mocks.productCategories, getProductCategoryOptions: mocks.categoryOptions, getProductCategoryStats: mocks.categoryStats
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: vi.fn(), warning: vi.fn(), success: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const account = (id, accountCode, accountName, parentId = null) => ({
  id, accountCode, accountName, parentId, accountType: '资产', isDebit: true, isActive: true
})
const accountRows = () => [
  account(3, '10020101', '人民币账户', 2), account(2, '100201', '基本账户', 1),
  account(1, '1002', '银行存款'), account(4, '2001', '短期借款')
]
const departmentRows = () => [
  { id: 3, code: 'DEPT-3', name: '一车间', parent_id: 2, status: 1 },
  { id: 1, code: 'DEPT-1', name: '总部', parentId: null, hasChildren: true, status: 1 },
  { id: 2, code: 'DEPT-2', name: '生产部', parentId: '1', status: 1 },
  { id: 4, code: 'DEPT-4', name: '分公司', parentId: null, status: 1 }
]
const productRows = () => [
  { id: 1, name: '生产件', code: 'CAT-1', parentId: 0, level: 1, sort: 0, status: 1 },
  { id: 2, name: '零件', code: 'CAT-2', parentId: 1, parentName: '生产件', level: 2, sort: 1, status: 1 },
  { id: 3, name: '紧固件', code: 'CAT-3', parentId: 2, parentName: '零件', level: 3, sort: 2, status: 1 },
  { id: 4, name: '成品', code: 'CAT-4', parentId: 0, level: 1, sort: 3, status: 1 }
]
const expenseRows = () => [
  { id: 1, name: '办公费', code: 'OFFICE', parentId: null, status: 1, hasChildren: true, children: [
    { id: 2, name: '耗材', code: 'SUPPLIES', parentId: 1, status: 1, children: [
      { id: 3, name: '纸张', code: 'PAPER', status: 1 }
    ] }
  ] },
  { id: 4, name: '差旅费', code: 'TRAVEL', parentId: null, status: 1 }
]
let wrapper
beforeEach(() => {
  mocks.accounts.mockReset().mockImplementation(async () => ({ data: accountRows() }))
  mocks.departments.mockReset().mockImplementation(async () => ({ data: departmentRows() }))
  mocks.users.mockReset().mockResolvedValue({ data: [] })
  mocks.updateStatus.mockReset().mockResolvedValue({})
  mocks.productCategories.mockReset().mockImplementation(async params => {
    const rows = productRows().filter(row => (!params.name || row.name.includes(params.name)) && (!params.code || row.code.includes(params.code)))
    const start = (params.page - 1) * params.pageSize
    return { data: { list: rows.slice(start, start + params.pageSize), total: rows.length } }
  })
  mocks.categoryOptions.mockReset().mockImplementation(async () => ({ data: productRows() }))
  mocks.categoryStats.mockReset().mockResolvedValue({ data: { total: 4, parentCategories: 2, childCategories: 2, active: 4 } })
  mocks.expenses.mockReset().mockImplementation(async () => ({ data: expenseRows() }))
  mocks.updateExpense.mockReset().mockResolvedValue({})
  mocks.deleteExpense.mockReset().mockResolvedValue({})
  mocks.confirm.mockReset().mockResolvedValue(true)
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

const open = async Page => {
  wrapper = mount(Page, { global: {
    components: { ElTable, ElTableColumn, ElCheckbox, AppDialog, BusinessTable },
    directives: { loading() {}, permission() {} },
    stubs: {
      ...financeStubs, ElTable: false, ElTableColumn: false, AppDialog: false, ElSwitch: true, teleport: true,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' }
    }
  } })
  await flushPromises()
  return wrapper.getComponent(ElTable)
}
const bodyRows = () => wrapper.findAll('.el-table__body-wrapper tbody tr')
const bodyChecks = () => wrapper.findAll('.el-table__body-wrapper input[type="checkbox"]')
const pages = [
  { name: '会计科目', Page: Accounts, current: 'selectedAccount', list: 'accountList' },
  { name: '部门', Page: Departments, current: 'selectedDepartment', list: 'pagedDepartmentList' }
]

describe.each(pages)('$name flat main list', page => {
  test('shows all hierarchy levels in order without expansion controls and supports child selection', async () => {
    const table = await open(page.Page)
    expect(table.props('data').map(row => row.id)).toEqual([1, 2, 3, 4])
    expect(bodyRows()).toHaveLength(4)
    expect(table.props('data').map(row => row.level)).toEqual([0, 1, 2, 0])
    expect(table.props('data').every(row => !('children' in row) && !('hasChildren' in row))).toBe(true)
    expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
    expect(wrapper.findAll('button').some(button => /展开|收起|折叠/.test(button.text()))).toBe(false)
    expect(bodyRows()[2].find('[title]').attributes('title')).toContain(' / ')

    await bodyChecks()[1].setValue(true)
    await bodyChecks()[2].setValue(true)
    expect(getExposedInstance(table).getSelectionRows().map(row => row.id)).toEqual([2, 3])
    await wrapper.get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
    await vi.waitFor(() => expect(getExposedInstance(table).getSelectionRows().map(row => row.id).sort()).toEqual([1, 2, 3, 4]))
  })

  test('paginates child records, clears selections on a new page and counts every record', async () => {
    const table = await open(page.Page)
    wrapper.vm.handleSizeChange(2)
    await flushPromises()
    await bodyRows()[1].get('td:not(.el-table-column--selection)').trigger('click')
    await bodyChecks()[1].setValue(true)
    expect(wrapper.vm[page.current].id).toBe(2)

    wrapper.vm.handleCurrentChange(2)
    await flushPromises()
    expect(wrapper.vm[page.list].map(row => row.id)).toEqual([3, 4])
    expect(bodyRows()).toHaveLength(2)
    expect(wrapper.vm[page.current]).toBeNull()
    expect(getExposedInstance(table).getSelectionRows()).toEqual([])
    expect(wrapper.getComponent(financeStubs.ElPagination).props('total')).toBe(4)
  })
})

test('account leaf searches retain their parent context and the parent selector keeps its hierarchy', async () => {
  await open(Accounts)
  Object.assign(wrapper.vm.searchForm, { account_code: '10020101', account_name: '人民币', account_type: '资产' })
  await wrapper.vm.searchAccounts()
  await flushPromises()
  expect(wrapper.vm.accountList.map(row => row.id)).toEqual([1, 2, 3])
  expect(wrapper.vm.accountOptions[0].children[0].children[0].id).toBe(3)
  expect(wrapper.vm.accountList[2].fullPath).toBe('银行存款 / 基本账户 / 人民币账户')
  expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)

  await bodyRows()[2].get('td:not(.el-table-column--selection)').trigger('dblclick')
  await flushPromises()
  expect(wrapper.vm.accountForm.parentId).toBe(3)
  wrapper.vm.resetSearch()
  await flushPromises()
  expect(wrapper.vm.total).toBe(4)
})

test('department detail navigation reaches children and operates on the displayed department', async () => {
  await open(Departments)
  await bodyRows()[0].get('td:not(.el-table-column--selection)').trigger('dblclick')
  await flushPromises()
  wrapper.vm.detailNavigation.next()
  await flushPromises()
  expect(wrapper.vm.departmentForm.id).toBe(2)
  expect(wrapper.vm.selectedDepartment.id).toBe(2)
  expect(wrapper.vm.parentDepartmentName).toBe('总部 (DEPT-1)')
  wrapper.vm.detailNavigation.next()
  await flushPromises()
  expect(wrapper.vm.departmentForm.id).toBe(3)
  expect(wrapper.vm.parentDepartmentName).toBe('生产部 (DEPT-2)')
  await wrapper.vm.handleToggleStatus(wrapper.vm.detailDepartment)
  expect(mocks.updateStatus).toHaveBeenCalledExactlyOnceWith(3, { status: 0 })
})

test('department searches retain matching children even when their parent is absent from the result', async () => {
  await open(Departments)
  mocks.departments.mockResolvedValueOnce({ data: [departmentRows()[0]] })
  Object.assign(wrapper.vm.searchForm, { name: '车间', code: 'DEPT-3', status: 1 })
  await wrapper.vm.searchDepartments()
  await flushPromises()
  expect(mocks.departments).toHaveBeenLastCalledWith({ name: '车间', code: 'DEPT-3', status: 1 })
  expect(wrapper.vm.pagedDepartmentList.map(row => row.id)).toEqual([3])
  expect(bodyRows()).toHaveLength(1)
  expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
})

test('department cycles and self references remain reachable exactly once', async () => {
  mocks.departments.mockResolvedValueOnce({ data: [
    { id: 1, name: '甲', parentId: 2 }, { id: 2, name: '乙', parentId: 1 },
    { id: 3, name: '自引用', parentId: 3 }, { id: 4, name: '缺失父级', parentId: 99 }
  ] })
  const table = await open(Departments)
  expect(table.props('data').map(row => row.id).sort()).toEqual([1, 2, 3, 4])
  expect(bodyRows()).toHaveLength(4)
  expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
})

test('material categories show and select child records while retaining the hierarchical parent selector', async () => {
  const table = await open(ProductCategories)
  expect(mocks.productCategories.mock.calls[0][0]).not.toHaveProperty('tree')
  expect(table.props('data').map(row => row.id)).toEqual([1, 2, 3, 4])
  expect(bodyRows()).toHaveLength(4)
  expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
  expect(table.props('data').every(row => !('children' in row) && !('hasChildren' in row))).toBe(true)
  expect(bodyRows()[2].find('[title]').attributes('title')).toBe('零件 / 紧固件')
  await bodyChecks()[1].setValue(true)
  await bodyChecks()[2].setValue(true)
  expect(getExposedInstance(table).getSelectionRows().map(row => row.id)).toEqual([2, 3])
  wrapper.vm.handleEdit(table.props('data')[2])
  await flushPromises()
  expect(wrapper.vm.formData.parentId).toBe(2)
  expect(wrapper.vm.categoryOptions[0].children[0].children[0].id).toBe(3)
})

test('material category pagination and searches count child records and clear previous checkbox selection', async () => {
  const table = await open(ProductCategories)
  wrapper.vm.handleCategorySizeChange(2)
  await flushPromises()
  await bodyChecks()[1].setValue(true)
  wrapper.vm.handleCategoryPageChange(2)
  await flushPromises()
  expect(table.props('data').map(row => row.id)).toEqual([3, 4])
  expect(wrapper.vm.categoryPagination.total).toBe(4)
  expect(getExposedInstance(table).getSelectionRows()).toEqual([])
  expect(mocks.productCategories).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 2 }))
  Object.assign(wrapper.vm.searchForm, { name: '紧固', code: 'CAT-3', status: 1 })
  wrapper.vm.handleSearch()
  await flushPromises()
  expect(table.props('data').map(row => row.id)).toEqual([3])
  expect(wrapper.vm.categoryPagination.total).toBe(1)
  expect(mocks.productCategories.mock.lastCall[0]).not.toHaveProperty('tree')
})

test('expense categories expose every level and retain reactive status changes and root parent choices', async () => {
  const table = await open(ExpenseCategories)
  expect(table.props('data').map(row => row.id)).toEqual([1, 2, 3, 4])
  expect(table.props('data').map(row => row.level)).toEqual([0, 1, 2, 0])
  expect(table.props('data').every(row => !('children' in row) && !('hasChildren' in row))).toBe(true)
  expect(bodyRows()).toHaveLength(4)
  expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
  expect(bodyRows()[2].find('[title]').attributes('title')).toBe('办公费 / 耗材 / 纸张')
  await bodyChecks()[1].setValue(true)
  await bodyChecks()[2].setValue(true)
  expect(getExposedInstance(table).getSelectionRows().map(row => row.id)).toEqual([2, 3])
  const child = table.props('data')[2]
  await wrapper.vm.handleEdit(child)
  expect(wrapper.vm.categoryForm.parentId).toBe(2)
  expect(wrapper.vm.parentCategories.map(row => row.id)).toEqual([1, 4])
  child.status = 0
  expect(wrapper.vm.categoryStats.activeCount).toBe(3)
  mocks.updateExpense.mockRejectedValueOnce(new Error('状态更新失败'))
  await wrapper.vm.handleToggleStatus(child)
  expect(child.status).toBe(1)
  expect(wrapper.vm.categoryStats.activeCount).toBe(4)
  expect(mocks.updateExpense).toHaveBeenCalledExactlyOnceWith(3, { status: 0 })
})

test('flat expense parent records require deleting children first, while leaf deletion confirms the exact record', async () => {
  const table = await open(ExpenseCategories)
  await wrapper.vm.handleDelete(table.props('data')[0])
  expect(mocks.confirm).not.toHaveBeenCalled()
  expect(mocks.deleteExpense).not.toHaveBeenCalled()
  await wrapper.vm.handleDelete(table.props('data')[2])
  expect(mocks.confirm.mock.lastCall[0]).toContain('纸张')
  expect(mocks.deleteExpense).toHaveBeenCalledExactlyOnceWith(3)
  expect(wrapper.vm.categoryList).toHaveLength(4)
})
