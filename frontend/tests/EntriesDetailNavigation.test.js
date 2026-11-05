import { getExposedInstance } from './helpers/componentPublicInstance'
import { describe, it, expect, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { formatDocumentType } from '@/views/finance/gl/entries/voucherPresentation'
import Entries from '@/views/finance/gl/Entries.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import { financeApi } from '@/api'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'

// Mock dependencies for Entries.vue
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {}, params: {} }),
  useRouter: () => ({ push: vi.fn(), resolve: vi.fn(() => ({ href: '' })) })
}))

vi.mock('@/stores/finance', () => ({
  useFinanceStore: () => ({
    glConfig: {},
    loadSettings: vi.fn()
  })
}))

vi.mock('@/api', () => ({
  financeApi: {
    getEntries: vi.fn().mockResolvedValue({ data: { entries: [], pagination: { total: 0 } } }),
    getEntry: vi.fn().mockResolvedValue({ data: { id: 1, items: [] } }),
    getEntryItems: vi.fn().mockResolvedValue({ data: [] }),
    periods: { getList: vi.fn().mockResolvedValue({ data: [] }) }
  }
}))

vi.mock('@/services/printService', () => ({
  default: {
    generateByDefaultTemplate: vi.fn(),
    previewDocument: vi.fn()
  }
}))

describe('财务凭证明细导航 (useListDetailNavigation 机制对标 Materials.vue)', () => {
  it('formatDocumentType 能够将 inventory_inbound 等所有英文业务类型转化为标准中文', () => {
    expect(formatDocumentType('inventory_inbound')).toBe('入库单')
    expect(formatDocumentType('inventory_outbound')).toBe('出库单')
    expect(formatDocumentType('purchase_invoice')).toBe('采购发票')
    expect(formatDocumentType('sales_outbound')).toBe('销售出库')
    expect(formatDocumentType('outsourced_issue')).toBe('委外发料')
    expect(formatDocumentType('outsourced_receipt')).toBe('委外入库')
    expect(formatDocumentType('collection')).toBe('收款单')
    expect(formatDocumentType('payment')).toBe('付款单')
    expect(formatDocumentType('转账凭证')).toBe('转账凭证')
  })

  it('正确支持凭证列表上一条、下一条状态跟踪与边界禁用', () => {
    const mockEntries = ref([
      { id: 10, entryNumber: '转-000001', documentType: '转账凭证' },
      { id: 20, entryNumber: '收-000002', documentType: '收款凭证' },
      { id: 37, entryNumber: 'JE202610210001', documentType: '转账凭证' }
    ])

    const {
      currentIndex,
      previousItem,
      nextItem,
      hasPrevious,
      hasNext,
      setCurrentItem
    } = useListDetailNavigation(mockEntries)

    // 初始状态：未选中
    expect(currentIndex.value).toBe(-1)
    expect(hasPrevious.value).toBe(false)
    expect(hasNext.value).toBe(false)

    // 选中第 1 条凭证 (ID 10)
    setCurrentItem(mockEntries.value[0])
    expect(currentIndex.value).toBe(0)
    expect(hasPrevious.value).toBe(false) // 第一条凭证：上一条应禁用
    expect(hasNext.value).toBe(true)      // 允许切换下一条
    expect(nextItem.value?.id).toBe(20)

    // 切换到第 2 条凭证 (ID 20)
    setCurrentItem(nextItem.value)
    expect(currentIndex.value).toBe(1)
    expect(hasPrevious.value).toBe(true)  // 中间凭证：上一条可用
    expect(previousItem.value?.id).toBe(10)
    expect(hasNext.value).toBe(true)      // 下一条可用
    expect(nextItem.value?.id).toBe(37)

    // 切换到最后一条凭证 (ID 37)
    setCurrentItem(nextItem.value)
    expect(currentIndex.value).toBe(2)
    expect(hasPrevious.value).toBe(true)  // 上一条可用
    expect(previousItem.value?.id).toBe(20)
    expect(hasNext.value).toBe(false)     // 最后一条凭证：下一条应禁用
  })

  it('凭证明细只渲染一套导航，真实按钮与快捷键请求相邻凭证并保护加载状态', async () => {
    const entries = [101, 102, 103].map(id => ({
      id, entryNumber: '记-' + id, entryDate: '2026-10-21',
      totalDebit: 100, totalCredit: 100, items: []
    }))
    financeApi.getEntries.mockResolvedValue({ data: { entries, pagination: { total: 3 } } })
    financeApi.getEntry.mockImplementation(id => Promise.resolve({ data: {
      ...entries.find(entry => entry.id === id),
      items: [{ id: 1, accountId: 88, accountCode: '1002', accountName: '银行存款', debitAmount: 100 }]
    } }))
    const Table = defineComponent({
      props: ['data'], emits: ['row-click', 'row-dblclick'],
      setup: (props, { emit }) => () => h('div', props.data.map(row => h('div', {
        class: 'entry-row', 'data-entry': row.id,
        onDblclick: () => emit('row-dblclick', row)
      }, row.entryNumber)))
    })
    const wrapper = mount(Entries, {
      global: {
        stubs: {
          AppDialog,
          ElDialog: { props: ['modelValue'], template: '<section class="entry-dialog" v-if="modelValue"><slot name="header"/><slot/><slot name="footer"/></section>' },
          PageHeader: true, FinanceQueryCard: true, EmptyState: true,
          EntryVoucherSheet: true, EntryFormDialog: true,
          ElCard: { template: '<div><slot/></div>' },
          ElTable: Table, ElTableColumn: true,
          ElButton: { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' },
          ElPagination: true, ElAlert: true, ElDescriptions: true,
          ElDescriptionsItem: true, ElForm: true, ElFormItem: true,
          ElDatePicker: true, ElSelect: true, ElOption: true, ElInput: true,
          ElIcon: true, ElTag: true, ElLink: true
        },
        directives: { permission: () => {}, loading: () => {} }
      }
    })
    try {
      await flushPromises()
      await wrapper.get('[data-entry="101"]').trigger('dblclick')
      await flushPromises()
      const dialog = () => wrapper.get('.entry-dialog')
      const buttons = label => dialog().findAll('button').filter(button => button.text().trim() === label)
      expect(buttons('上一条')).toHaveLength(1)
      expect(buttons('下一条')).toHaveLength(1)
      expect(dialog().text()).toContain('第 1 / 3 条')
      expect(buttons('上一条')[0].element.disabled).toBe(true)
      expect(buttons('明细账簿')).toHaveLength(1)
      expect(buttons('打印凭证')).toHaveLength(1)
      expect(buttons('过账')).toHaveLength(1)
      expect(buttons('冲销')).toHaveLength(1)
      expect(buttons('删除')).toHaveLength(1)

      let resolveSecond
      financeApi.getEntry.mockImplementationOnce(() => new Promise(resolve => { resolveSecond = resolve }))
      await buttons('下一条')[0].trigger('click')
      expect(financeApi.getEntry.mock.calls).toEqual([[101], [102]])
      expect(buttons('上一条')[0].element.disabled).toBe(true)
      expect(buttons('下一条')[0].element.disabled).toBe(true)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' }))
      expect(financeApi.getEntry).toHaveBeenCalledTimes(2)
      resolveSecond({ data: { ...entries[1], items: [] } })
      await flushPromises()
      expect(dialog().text()).toContain('第 2 / 3 条')
      await buttons('下一条')[0].trigger('click')
      await flushPromises()
      expect(financeApi.getEntry).toHaveBeenLastCalledWith(103)
      expect(buttons('下一条')[0].element.disabled).toBe(true)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp' }))
      await flushPromises()
      expect(financeApi.getEntry).toHaveBeenLastCalledWith(102)
      expect(dialog().text()).toContain('第 2 / 3 条')
      expect(wrapper.vm.subLedgerTarget?.query?.accountId).toBe(88)
    } finally {
      wrapper.unmount()
    }
  })

  it('真实凭证表格单勾选同步当前凭证，多选和全选不会打开详情', async () => {
    const entries = [201, 202].map(id => ({
      id, entryNumber: '记-' + id, entryDate: '2026-10-21',
      totalDebit: 100, totalCredit: 100, items: []
    }))
    financeApi.getEntries.mockResolvedValue({ data: { entries, pagination: { total: 2 } } })
    financeApi.getEntry.mockImplementation(id => Promise.resolve({ data: entries.find(entry => entry.id === id) }))
    const wrapper = mount(Entries, {
      attachTo: document.body,
      global: {
        components: { ElTable, ElTableColumn },
        stubs: {
          AppDialog: { props: ['modelValue'], template: '<section class="entry-dialog" v-if="modelValue"><slot/></section>' },
          PageHeader: true, FinanceQueryCard: true, EmptyState: true,
          EntryVoucherSheet: true, EntryFormDialog: true,
          ElCard: { template: '<div><slot/></div>' },
          ElButton: { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' },
          ElPagination: true, ElAlert: true, ElDescriptions: true,
          ElDescriptionsItem: true, ElForm: true, ElFormItem: true,
          ElDatePicker: true, ElSelect: true, ElOption: true, ElInput: true,
          ElIcon: true, ElTag: true, ElLink: true
        },
        directives: { permission: () => {}, loading: () => {} }
      }
    })
    try {
      await flushPromises()
      const table = wrapper.getComponent(ElTable)
      const rows = () => wrapper.findAll('.el-table__body tbody tr')
      const cell = (index, column) => rows()[index].findAll('td')[column]

      await cell(0, 1).trigger('click')
      expect(wrapper.get('.journal-selection').text()).toContain('已选凭证：记-201')
      await cell(1, 0).get('input[type="checkbox"]').setValue(true)
      expect(getExposedInstance(table).getSelectionRows()).toHaveLength(1)
      expect(wrapper.get('.journal-selection').text()).toContain('已选凭证：记-202')
      const selectedRowKey = getExposedInstance(table).store.states.currentRow.value.rowKey

      await wrapper.get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
      await vi.waitFor(() => expect(getExposedInstance(table).getSelectionRows()).toHaveLength(2))
      await cell(1, 0).trigger('click')
      await cell(1, 0).trigger('dblclick')
      await cell(1, 0).get('input[type="checkbox"]').trigger('dblclick')
      await flushPromises()
      expect(getExposedInstance(table).store.states.currentRow.value.rowKey).toBe(selectedRowKey)
      expect(wrapper.get('.journal-selection').text()).toContain('已选凭证：记-202')
      expect(financeApi.getEntry).not.toHaveBeenCalled()
      expect(wrapper.find('.entry-dialog').exists()).toBe(false)

      await cell(1, 1).trigger('dblclick')
      await flushPromises()
      expect(financeApi.getEntry).toHaveBeenCalledExactlyOnceWith(202)
      expect(wrapper.find('.entry-dialog').exists()).toBe(true)
    } finally {
      wrapper.unmount()
    }
  })
})
