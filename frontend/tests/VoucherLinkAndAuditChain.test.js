import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';
import VoucherDetailModal from '@/views/finance/gl/entries/VoucherDetailModal.vue';
import { financeApi } from '@/api/finance';

vi.mock('@/api/finance', () => ({
  financeApi: {
    getEntry: vi.fn(),
    getEntryItems: vi.fn(),
  },
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({
    push: vi.fn(),
  }),
}));

vi.mock('@/services/printService', () => ({
  default: {
    generateByDefaultTemplate: vi.fn().mockResolvedValue('<div>print mock</div>'),
    previewDocument: vi.fn().mockResolvedValue(true),
  },
}));

describe('A3 财务数据链：凭证穿透与关联链 (VoucherLinkAndAuditChain)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('VoucherDetailModal 正确获取凭证数据并渲染抬头与分录', async () => {
    const mockEntry = {
      id: 36,
      voucherWord: '转',
      voucherNumber: 26,
      entryNumber: 'JE202610170002',
      entryDate: '2026-10-17',
      postingDate: '2026-10-17',
      documentType: 'purchase_invoice',
      documentTypeLabel: '采购发票',
      isPosted: true,
      isReversed: false,
      items: [
        {
          id: 1,
          accountCode: '2202',
          accountName: '应付账款',
          debitAmount: '0.00',
          creditAmount: '1200.00',
          description: '采购货款',
        },
        {
          id: 2,
          accountCode: '1401',
          accountName: '材料采购',
          debitAmount: '1200.00',
          creditAmount: '0.00',
          description: '原材料入库',
        },
      ],
    };

    financeApi.getEntry.mockResolvedValueOnce({
      data: mockEntry,
    });

    const wrapper = mount(VoucherDetailModal, {
      props: {
        modelValue: true,
        voucherId: 36,
      },
      global: {
        stubs: {
          AppDialog: {
            props: ['modelValue', 'title'],
            template: '<div class="stub-app-dialog" v-if="modelValue"><div class="title">{{ title }}</div><slot /><slot name="footer" /></div>',
          },
          EntryVoucherSheet: {
            props: ['entry', 'items'],
            template: '<div class="stub-sheet"><span class="sheet-entry-no">{{ entry.entryNumber }}</span><span class="sheet-count">{{ items.length }}</span></div>',
          },
          'el-tag': {
            template: '<span class="el-tag"><slot /></span>',
          },
          'el-button': {
            template: '<button class="el-button" @click="$emit(\'click\')"><slot /></button>',
          },
          'el-alert': {
            template: '<div class="el-alert"><slot /></div>',
          },
        },
      },
    });

    await vi.waitFor(() => {
      expect(financeApi.getEntry).toHaveBeenCalledWith(36);
    });

    expect(wrapper.text()).toContain('JE202610170002');
    expect(wrapper.text()).toContain('已记账');
    expect(wrapper.text()).toContain('明细账簿');
    expect(wrapper.text()).toContain('打印凭证');
  });

  it('发票字段契约 (invoiceFieldMap.js) 正确导出 voucherDisplayNumber', async () => {
    const { toInvoiceApi } = await import('@/../../backend/src/utils/finance/invoiceFieldMap.js');
    const dbRow = {
      id: 1,
      invoice_number: 'AP261017001',
      voucher_id: 36,
      voucher_word: '转',
      voucher_number: 26,
      voucher_entry_number: 'JE202610170002',
      total_amount: 1200,
    };

    const apiObj = toInvoiceApi(dbRow, 'ap');
    expect(apiObj.voucherId).toBe(36);
    expect(apiObj.voucherWord).toBe('转');
    expect(apiObj.voucherNumber).toBe(26);
    expect(apiObj.voucherDisplayNumber).toBe('转-0026');
  });

  it('期末结转、固定资产折旧与费用报销完整引入 VoucherDetailModal 闭环', async () => {
    const fs = await import('fs');
    const path = await import('path');

    const checkFileContains = (relPath, snippet) => {
      const fullPath = path.resolve(__dirname, '../src', relPath);
      const content = fs.readFileSync(fullPath, 'utf8');
      expect(content).toContain(snippet);
    };

    // 1. 期末结账
    checkFileContains('views/finance/gl/PeriodClosing.vue', 'VoucherDetailModal');
    checkFileContains('views/finance/gl/PeriodClosing.vue', 'openVoucherDetail');

    // 2. 固定资产折旧
    checkFileContains('views/finance/assets/Depreciation.vue', 'VoucherDetailModal');
    checkFileContains('views/finance/assets/Depreciation.vue', 'submitDepreciation');

    // 3. 费用报销
    checkFileContains('views/finance/expenses/Expenses.vue', 'VoucherDetailModal');
    checkFileContains('views/finance/expenses/Expenses.vue', '记账凭证');

    // 4. 待结算中心
    checkFileContains('views/finance/components/SettlementDashboard.vue', 'VoucherDetailModal');

    // 5. 凭证列表批量审核
    checkFileContains('views/finance/gl/Entries.vue', 'handleBatchApprove');
  });
});
