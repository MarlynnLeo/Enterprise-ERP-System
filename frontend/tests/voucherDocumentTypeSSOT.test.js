import { describe, it, expect } from 'vitest'
import { formatDocumentType } from '@/views/finance/gl/entries/voucherPresentation'
import { buildJournalRows, journalCellValue, JOURNAL_COLUMNS } from '@/views/finance/gl/entries/journalGrid'

describe('总账业务类型 SSOT 架构治理测试', () => {
  it('formatDocumentType 正确将所有常见英文单据类型转为标准中文，且绝不返回裸英文', () => {
    expect(formatDocumentType('inventory_inbound')).toBe('入库单')
    expect(formatDocumentType('inventory_outbound')).toBe('出库单')
    expect(formatDocumentType('sales_outbound')).toBe('销售出库')
    expect(formatDocumentType('purchase_receipt')).toBe('采购收货')
    expect(formatDocumentType('outsourced_issue')).toBe('委外发料')
    expect(formatDocumentType('outsourced_receipt')).toBe('委外入库')
    expect(formatDocumentType('purchase_invoice')).toBe('采购发票')
    expect(formatDocumentType('sales_invoice')).toBe('销售发票')
    expect(formatDocumentType('sales_collection')).toBe('销售收款')
    expect(formatDocumentType('collection')).toBe('收款单')
    expect(formatDocumentType('转账凭证')).toBe('转账凭证')
  })

  it('formatDocumentType 优先使用后端下发的 documentTypeLabel 字段', () => {
    const entry = {
      documentType: 'inventory_inbound',
      documentTypeLabel: '入库单'
    }
    expect(formatDocumentType(entry.documentType, entry)).toBe('入库单')
  })

  it('formatDocumentType 正确支持对象格式的配置项', () => {
    expect(formatDocumentType({ label: '采购收货单', value: 'purchase_receipt' })).toBe('采购收货单')
  })

  it('buildJournalRows 输出的每一行分录中，documentType 必定已解析为中文，表格不露英文', () => {
    const rawEntries = [
      {
        id: 30,
        entryNumber: 'INV20260910001',
        voucherWord: '转',
        documentType: 'inventory_inbound',
        documentTypeLabel: '入库单',
        items: [{ id: 101, description: '原料入库', debitAmount: 1000 }]
      },
      {
        id: 31,
        entryNumber: 'INV20260911001',
        voucherWord: '转',
        documentType: 'inventory_outbound', // 假设老接口没有返回 documentTypeLabel
        items: [{ id: 102, description: '车间领料', creditAmount: 1000 }]
      },
      {
        id: 22,
        entryNumber: 'JE202608250016',
        voucherWord: '转',
        documentType: 'outsourced_issue',
        items: [{ id: 103, description: '委外加工发料', debitAmount: 2000 }]
      }
    ]

    const rows = buildJournalRows(rawEntries)
    expect(rows).toHaveLength(3)

    const docTypeColumn = JOURNAL_COLUMNS.find(c => c.prop === 'documentType')
    expect(docTypeColumn).toBeDefined()

    expect(journalCellValue(rows[0], docTypeColumn)).toBe('入库单')
    expect(journalCellValue(rows[1], docTypeColumn)).toBe('出库单')
    expect(journalCellValue(rows[2], docTypeColumn)).toBe('委外发料')

    // 绝对不存在任何下划线裸英文
    rows.forEach(row => {
      const val = journalCellValue(row, docTypeColumn)
      expect(val).not.toContain('inventory_inbound')
      expect(val).not.toContain('inventory_outbound')
      expect(val).not.toContain('outsourced_issue')
    })
  })
})
