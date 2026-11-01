import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { afterEach, expect, test } from 'vitest'
import EntryVoucherSheet from '@/views/finance/gl/entries/EntryVoucherSheet.vue'
import AccountAuxDialog from '@/views/finance/gl/entries/AccountAuxDialog.vue'

// 真实从数据库生成的新凭证 ID 37 数据模型
const realVoucherEntry = () => ({
  id: 37,
  entryNumber: 'JE202610210001',
  entryDate: '2026-10-21',
  voucherWord: '转',
  voucherNumber: '000001',
  documentNumber: 'DOC-20261021-002',
  attachmentCount: 2,
  description: '采购五金配件入库及挂账',
  isPosted: false,
  status: 'draft',
  createdBy: '王晓敏',
  approverName: '',
  totalDebit: 2600.00,
  totalCredit: 2600.00
})

const realVoucherItems = () => [
  {
    id: 81,
    lineNumber: 1,
    accountId: 4,
    accountCode: '1401',
    accountName: '材料采购',
    description: '采购五金弹簧入库',
    debitAmount: '2600.00',
    creditAmount: '0.00',
    currencyCode: 'CNY',
    exchangeRate: 1,
    quantity: 50,
    unitName: '件',
    unitPrice: 52.00,
    settlementMethod: 'bank_transfer',
    invoiceNumber: 'FP20261021008',
    supplierId: 5,
    supplierName: '乐清市申和达机械厂',
    costCenterName: '',
    departmentName: '',
    employeeName: '',
    projectName: ''
  },
  {
    id: 82,
    lineNumber: 2,
    accountId: 8,
    accountCode: '2202',
    accountName: '应付账款',
    description: '应付五金弹簧款',
    debitAmount: '0.00',
    creditAmount: '2600.00',
    currencyCode: 'CNY',
    exchangeRate: 1,
    quantity: null,
    unitName: null,
    unitPrice: null,
    settlementMethod: 'bank_transfer',
    invoiceNumber: 'FP20261021008',
    supplierId: 5,
    supplierName: '乐清市申和达机械厂',
    costCenterName: '',
    departmentName: '',
    employeeName: '',
    projectName: ''
  }
]

let sheetWrapper
let auxWrapper

const ElDialogStub = defineComponent({
  name: 'ElDialogStub',
  props: { modelValue: Boolean, customClass: String, width: [String, Number] },
  emits: ['update:modelValue'],
  template: '<div v-if="modelValue" :class="[\'el-dialog-stub\', customClass]" :style="{ width: width }"><slot name="header"/><slot/><slot name="footer"/></div>'
})

const ElTabsStub = defineComponent({
  name: 'ElTabsStub',
  template: '<div class="el-tabs-stub"><slot/></div>'
})

const ElTabPaneStub = defineComponent({
  name: 'ElTabPaneStub',
  props: { label: String, name: String },
  template: '<div class="el-tab-pane-stub" :data-tab="name"><span class="tab-label">{{ label }}</span><slot/></div>'
})

const ElButtonStub = defineComponent({
  name: 'ElButtonStub',
  emits: ['click'],
  template: '<button type="button" @click="$emit(\'click\')"><slot/></button>'
})

afterEach(() => {
  sheetWrapper?.unmount()
  sheetWrapper = null
  auxWrapper?.unmount()
  auxWrapper = null
})

test('前端凭证展示页：正确渲染凭证字号、记账日期、借贷分录与合计平衡', () => {
  sheetWrapper = mount(EntryVoucherSheet, {
    props: {
      entry: realVoucherEntry(),
      items: realVoucherItems()
    }
  })

  // 1. 凭证抬头验证
  const infoText = sheetWrapper.find('.voucher-info').text()
  expect(infoText).toContain('转账凭证')
  expect(infoText).toContain('000001')
  expect(infoText).toContain('2026-10-21')

  // 2. 单据号与总摘要
  const descText = sheetWrapper.find('.entry-description').text()
  expect(descText).toContain('采购五金配件入库及挂账')
  expect(descText).toContain('DOC-20261021-002')

  // 3. 分录明细行验证
  const rows = sheetWrapper.findAll('.voucher-lines tbody tr[data-line-index]')
  expect(rows).toHaveLength(2)

  // 第 1 行：1401 材料采购 借方 2,600.00
  const row1Cells = rows[0].findAll('td').map(c => c.text())
  expect(row1Cells[0]).toBe('1')
  expect(row1Cells[1]).toBe('采购五金弹簧入库')
  expect(row1Cells[2]).toContain('1401')
  expect(row1Cells[2]).toContain('材料采购')
  expect(row1Cells[3]).toBe('2,600.00')
  expect(row1Cells[4]).toBe('0.00')

  // 第 2 行：2202 应付账款 贷方 2,600.00
  const row2Cells = rows[1].findAll('td').map(c => c.text())
  expect(row2Cells[0]).toBe('2')
  expect(row2Cells[1]).toBe('应付五金弹簧款')
  expect(row2Cells[2]).toContain('2202')
  expect(row2Cells[2]).toContain('应付账款')
  expect(row2Cells[3]).toBe('0.00')
  expect(row2Cells[4]).toBe('2,600.00')

  // 4. 借贷合计平衡
  expect(sheetWrapper.find('[aria-label="借方合计"]').text()).toBe('2,600.00')
  expect(sheetWrapper.find('[aria-label="贷方合计"]').text()).toBe('2,600.00')
})

test('前端科目辅助核算弹窗：正确读取分录辅助项数据（币种数量、供应商、结算发票）且布局完整', async () => {
  auxWrapper = mount(AccountAuxDialog, {
    props: {
      modelValue: true,
      item: realVoucherItems()[0], // 第 1 行分录
      entry: realVoucherEntry(),
      lineIndex: 0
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

  // 1. 标题与分录行号标记
  expect(auxWrapper.find('.header-title').text()).toBe('科目辅助核算')
  expect(auxWrapper.find('.header-voucher-tag').text()).toContain('000001')
  expect(auxWrapper.find('.header-voucher-tag').text()).toContain('第 1 行')

  // 2. 六大 Tab 标签存在
  const allTabs = auxWrapper.findAll('.el-tab-pane-stub')
  expect(allTabs).toHaveLength(6)

  // 3. Tab 1: 币种数量字段展示
  const currencyTab = auxWrapper.find('[data-tab="currency_qty"]')
  expect(currencyTab.text()).toContain('CNY')
  expect(currencyTab.text()).toContain('人民币')
  expect(currencyTab.text()).toContain('50') // 数量
  expect(currencyTab.text()).toContain('件') // 单位
  expect(currencyTab.text()).toContain('52') // 单价

  // 4. Tab 3: 辅助项核算展示供应商
  const auxTab = auxWrapper.find('[data-tab="aux_items"]')
  expect(auxTab.text()).toContain('乐清市申和达机械厂')

  // 5. Tab 4: 票据单位展示结算方式与发票号
  const billTab = auxWrapper.find('[data-tab="bill_unit"]')
  expect(billTab.text()).toContain('银行转账')
  expect(billTab.text()).toContain('FP20261021008')

  // 6. 确定与退出按钮响应
  const buttons = auxWrapper.findAll('.aux-dialog-footer button')
  expect(buttons).toHaveLength(2)
  expect(buttons[0].text()).toBe('确 定')
  expect(buttons[1].text()).toBe('退 出')

  await buttons[0].trigger('click')
  expect(auxWrapper.emitted('update:modelValue')).toBeTruthy()
  expect(auxWrapper.emitted('update:modelValue')[0]).toEqual([false])
})
