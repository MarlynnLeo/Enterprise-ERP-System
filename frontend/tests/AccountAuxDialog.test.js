import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, expect, test } from 'vitest'
import AccountAuxDialog from '@/views/finance/gl/entries/AccountAuxDialog.vue'

let wrapper

const ElDialogStub = defineComponent({
  name: 'ElDialogStub',
  props: { modelValue: Boolean },
  emits: ['update:modelValue'],
  template: '<div v-if="modelValue" class="el-dialog-stub"><slot name="header"/><slot/><slot name="footer"/></div>'
})

const ElTabsStub = defineComponent({
  name: 'ElTabsStub',
  template: '<div class="el-tabs-stub"><slot/></div>'
})

const ElTabPaneStub = defineComponent({
  name: 'ElTabPaneStub',
  props: { label: String, name: String },
  template: '<div class="el-tab-pane-stub"><span class="tab-label">{{ label }}</span><slot/></div>'
})

const ElButtonStub = defineComponent({
  name: 'ElButtonStub',
  emits: ['click'],
  template: '<button type="button" @click="$emit(\'click\')"><slot/></button>'
})

const mockItem = () => ({
  id: 101,
  lineNumber: 1,
  accountCode: '220202',
  accountName: '应付账款-人民币',
  description: '原材料采购入库',
  debitAmount: '1250.50',
  creditAmount: '0.00',
  departmentCode: '02',
  departmentName: '财务部',
  employeeCode: '1001',
  employeeName: '张三',
  customerCode: 'CUST-01',
  customerName: '浙江天正电气',
  supplierCode: 'VEND-01',
  supplierName: '乐清市申和达机械厂',
  costCenterCode: 'CC-01',
  costCenterName: '生产成本中心',
  currencyCode: 'USD',
  exchangeRate: 7.12345678,
  foreignAmount: 175.55,
  quantity: 10,
  unitName: '箱',
  unitPrice: 17.555,
  baseRoundingAdjustment: 0.02,
  settlementMethod: 'bank_transfer',
  invoiceNumber: 'FP2026102001',
  contractCode: 'HT-2026-009',
  contractName: '2026年度零部件采购协议',
  contractType: '物资采购合同',
  projectCode: 'PRJ-2026-01',
  projectName: 'MES二期自动化升级改造',
  projectCategory: '技术改造'
})

const mockEntry = () => ({
  id: 11,
  voucherWord: '付',
  voucherNumber: '000011',
  entryNumber: '付-000011',
  entryDate: '2026-09-04',
  documentNumber: 'PAY-090063',
  description: '采购付款总摘要'
})

const createWrapper = (props = {}) => {
  wrapper = mount(AccountAuxDialog, {
    props: {
      modelValue: true,
      item: mockItem(),
      entry: mockEntry(),
      lineIndex: 0,
      ...props
    },
    global: {
      stubs: {
        'el-dialog': ElDialogStub,
        'el-tabs': ElTabsStub,
        'el-tab-pane': ElTabPaneStub,
        'el-button': ElButtonStub,
      }
    }
  })
}

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

test('renders AccountAuxDialog with header and voucher line tag', () => {
  createWrapper()
  expect(wrapper.text()).toContain('科目辅助核算')
  expect(wrapper.text()).toContain('000011')
  expect(wrapper.text()).toContain('第 1 行')
})

test('renders six standard tabs from A3 system', () => {
  createWrapper()
  const tabLabels = ['部门个人', '币种数量', '辅助项核算', '票据单位', '合同信息', '项目']
  for (const label of tabLabels) {
    expect(wrapper.text()).toContain(label)
  }
})

test('displays department and employee info under dept_person tab', () => {
  createWrapper()
  expect(wrapper.text()).toContain('财务部')
  expect(wrapper.text()).toContain('张三')
})

test('displays customer, supplier and cost center under aux_items tab', () => {
  createWrapper()
  expect(wrapper.text()).toContain('浙江天正电气')
  expect(wrapper.text()).toContain('乐清市申和达机械厂')
  expect(wrapper.text()).toContain('生产成本中心')
})

test('displays invoice number and business doc number under bill_unit tab', () => {
  createWrapper()
  expect(wrapper.text()).toContain('FP2026102001')
  expect(wrapper.text()).toContain('PAY-090063')
})

test('emits update:modelValue when clicking close buttons', async () => {
  createWrapper()
  const button = wrapper.find('.aux-dialog-footer button')
  expect(button.exists()).toBe(true)
  await button.trigger('click')
  expect(wrapper.emitted('update:modelValue')).toBeTruthy()
  expect(wrapper.emitted('update:modelValue')[0]).toEqual([false])
})
