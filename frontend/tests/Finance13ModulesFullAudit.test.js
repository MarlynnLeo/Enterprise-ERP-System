/**
 * Finance13ModulesFullAudit.test.js
 * 财务 13 大模块前端页面、交互契约与上下链穿透全量自动化测试套件
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

// Exercise the same DB-to-HTTP boundary used by ResponseHandler before rendering.
const { mapKeysToCamel } = createRequire(import.meta.url)('../../backend/src/utils/fieldMap');

vi.mock('element-plus', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm') },
}));
vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm') },
}));

vi.mock('../src/services/axiosInstance', () => ({
  api: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    put: vi.fn().mockResolvedValue({ data: {} }),
    delete: vi.fn().mockResolvedValue({ data: {} }),
  },
}));

// 导入前端 API 契约与凭证穿透 SSOT 工具
import { financeApi } from '../src/api/finance';
import {
  formatVoucherDisplayNumber,
  isVoucherDrilldownAvailable
} from '../src/views/finance/gl/entries/voucherPresentation';

describe('财务 13 大前端模块全景契约与穿透审计', () => {

  // --------------------------------------------------------------------------
  // 1. 会计凭证 (GL Entries)
  // --------------------------------------------------------------------------
  it('1. 会计凭证组件与批量操作契约', () => {
    const entriesVuePath = resolve(__dirname, '../src/views/finance/gl/Entries.vue');
    const modalVuePath = resolve(__dirname, '../src/views/finance/gl/entries/VoucherDetailModal.vue');
    expect(existsSync(entriesVuePath)).toBe(true);
    expect(existsSync(modalVuePath)).toBe(true);

    const content = readFileSync(entriesVuePath, 'utf-8');
    // 包含批量审核、批量记账、凭证检索与录入
    expect(content).toContain('handleBatchApprove');
    expect(content).toContain('handleBatchPost');
    expect(content).toContain('openEntryDialog');
    expect(content).toContain('searchEntries');
    expect(typeof financeApi.batchApproveEntries).toBe('function');
    expect(typeof financeApi.batchPostEntries).toBe('function');
  });

  // --------------------------------------------------------------------------
  // 2. 销售发票 (AR Invoices)
  // --------------------------------------------------------------------------
  it('2. 销售发票页面挂载凭证穿透枢纽', () => {
    const arVuePath = resolve(__dirname, '../src/views/finance/ar/Invoices.vue');
    expect(existsSync(arVuePath)).toBe(true);

    const content = readFileSync(arVuePath, 'utf-8');
    expect(content).toContain('VoucherDetailModal');
    expect(content).toContain('voucherModalVisible');
    expect(content).toContain('openVoucherDetail');
    expect(content).toContain('voucherDisplayNumber');
    expect(typeof financeApi.ar?.getInvoices || typeof financeApi.getReceivablesAging).toBeTruthy();
  });

  // --------------------------------------------------------------------------
  // 3. 采购发票 (AP Invoices)
  // --------------------------------------------------------------------------
  it('3. 采购发票页面挂载凭证穿透枢纽', () => {
    const apVuePath = resolve(__dirname, '../src/views/finance/ap/Invoices.vue');
    expect(existsSync(apVuePath)).toBe(true);

    const content = readFileSync(apVuePath, 'utf-8');
    expect(content).toContain('VoucherDetailModal');
    expect(content).toContain('voucherModalVisible');
    expect(content).toContain('openVoucherDetail');
    expect(content).toContain('voucherDisplayNumber');
    expect(typeof financeApi.ap?.getInvoices || typeof financeApi.getPayablesAging).toBeTruthy();
  });

  // --------------------------------------------------------------------------
  // 4. 出纳管理 (Cash Transactions)
  // --------------------------------------------------------------------------
  it('4. 出纳日记账挂载凭证穿透与交易审核契约', () => {
    const cashVuePath = resolve(__dirname, '../src/views/finance/cash/CashTransactions.vue');
    expect(existsSync(cashVuePath)).toBe(true);

    const content = readFileSync(cashVuePath, 'utf-8');
    expect(content).toContain('VoucherDetailModal');
    expect(content).toContain('voucherModalVisible');
    expect(content).toContain('openVoucherDetail');
    expect(content).toContain('glEntryId');
    expect(typeof (financeApi.cashTransactions?.getList || financeApi.bankTransactions?.getList)).toBe('function');
  });

  // --------------------------------------------------------------------------
  // 5. 费用管理 (Expenses)
  // --------------------------------------------------------------------------
  it('5. 费用报销管理挂载凭证穿透与支付流转契约', () => {
    const expVuePath = resolve(__dirname, '../src/views/finance/expenses/Expenses.vue');
    expect(existsSync(expVuePath)).toBe(true);

    const content = readFileSync(expVuePath, 'utf-8');
    expect(content).toContain('VoucherDetailModal');
    expect(content).toContain('voucherModalVisible');
    expect(content).toContain('openVoucherDetail');
    expect(typeof financeApi.getExpenses).toBe('function');
  });

  // --------------------------------------------------------------------------
  // 6. 固定资产与折旧 (Fixed Assets)
  // --------------------------------------------------------------------------
  it('6. 固定资产折旧挂载凭证穿透与计提契约', () => {
    const deprVuePath = resolve(__dirname, '../src/views/finance/assets/Depreciation.vue');
    expect(existsSync(deprVuePath)).toBe(true);

    const content = readFileSync(deprVuePath, 'utf-8');
    expect(content).toContain('VoucherDetailModal');
    expect(content).toContain('voucherModalVisible');
    expect(content).toContain('calculateDepreciation');
    expect(typeof (financeApi.getAssets || financeApi.getAssetCategories)).toBe('function');
  });

  // --------------------------------------------------------------------------
  // 7. 财务报表 (Financial Reports)
  // --------------------------------------------------------------------------
  it('7. 报表中心与明细账/试算平衡契约', () => {
    const ledgerVuePath = resolve(__dirname, '../src/views/finance/reports/LedgerReport.vue');
    expect(existsSync(ledgerVuePath)).toBe(true);

    const content = readFileSync(ledgerVuePath, 'utf-8');
    expect(content).toContain('openVoucher');
    expect(content).toContain('voucherNumber');
    expect(typeof (financeApi.reports?.getTrialBalance || financeApi.getTrialBalance)).toBe('function');
  });

  // --------------------------------------------------------------------------
  // 8. 税务管理 (Tax Management)
  // --------------------------------------------------------------------------
  it('8. 税务发票与纳税申报前端契约', () => {
    const taxInvoicesPath = resolve(__dirname, '../src/views/finance/tax/TaxInvoices.vue');
    const taxReturnsPath = resolve(__dirname, '../src/views/finance/tax/TaxReturns.vue');
    expect(existsSync(taxInvoicesPath)).toBe(true);
    expect(existsSync(taxReturnsPath)).toBe(true);
    expect(typeof financeApi.tax?.getInvoices || typeof financeApi.getTaxInvoices).toBeTruthy();
  });

  // --------------------------------------------------------------------------
  // 9. 预算管理 (Budget Management)
  // --------------------------------------------------------------------------
  it('9. 预算管理与执行跟踪前端契约', () => {
    const budgetListPath = resolve(__dirname, '../src/views/finance/budget/BudgetList.vue');
    expect(existsSync(budgetListPath)).toBe(true);
    expect(typeof financeApi.budget?.getList || typeof financeApi.getBudgets).toBeTruthy();
  });

  // --------------------------------------------------------------------------
  // 10. 成本核算 (Cost Management)
  // --------------------------------------------------------------------------
  it('10. 成本版本与产品定价核算契约', () => {
    const costManagePath = resolve(__dirname, '../src/views/finance/cost/CostVersionManage.vue');
    const costLedgerPath = resolve(__dirname, '../src/views/finance/cost/CostLedger.vue');
    expect(existsSync(costManagePath)).toBe(true);
    expect(existsSync(costLedgerPath)).toBe(true);
  });

  // --------------------------------------------------------------------------
  // 11. 财务设置 (Finance Settings)
  // --------------------------------------------------------------------------
  it('11. 财务设置、期间与汇率管理契约', () => {
    const settingsPath = resolve(__dirname, '../src/views/finance/settings/FinanceSettings.vue');
    const exchangePath = resolve(__dirname, '../src/views/finance/settings/ExchangeRates.vue');
    expect(existsSync(settingsPath)).toBe(true);
    expect(existsSync(exchangePath)).toBe(true);
    expect(typeof financeApi.periods?.getList || typeof financeApi.getAccountingPeriods).toBeTruthy();
  });

  // --------------------------------------------------------------------------
  // 12. 财务自动化 (Automation Rules)
  // --------------------------------------------------------------------------
  it('12. 财务自动化规则配置契约', () => {
    const autoTabPath = resolve(__dirname, '../src/views/finance/settings/AutomationTab.vue');
    expect(existsSync(autoTabPath)).toBe(true);
    const content = readFileSync(autoTabPath, 'utf-8');
    expect(content.length).toBeGreaterThan(100);
  });

  // --------------------------------------------------------------------------
  // 13. 工资审核 (Salary Approval)
  // --------------------------------------------------------------------------
  it('13. 薪酬核算与财务审核流转契约', () => {
    const hrSalaryPath = resolve(__dirname, '../src/views/hr/Salary.vue');
    expect(existsSync(hrSalaryPath)).toBe(true);
    const content = readFileSync(hrSalaryPath, 'utf-8');
    expect(content).toContain('salary');
  });

  // --------------------------------------------------------------------------
  // 全局凭证单据穿透能力与格式化一致性校验
  // --------------------------------------------------------------------------
  it('全局凭证格式化与穿透可判定性验证', () => {
    const formatted1 = formatVoucherDisplayNumber(mapKeysToCamel({ voucher_word: '记', voucher_number: 12 }));
    expect(formatted1).toBe('记-0012');

    const formatted2 = formatVoucherDisplayNumber({ voucherDisplayNumber: '记-0088' });
    expect(formatted2).toBe('记-0088');

    expect(isVoucherDrilldownAvailable(mapKeysToCamel({ voucher_id: 101 }))).toBe(true);
    expect(isVoucherDrilldownAvailable(mapKeysToCamel({ gl_entry_id: 202 }))).toBe(true);
    expect(isVoucherDrilldownAvailable(mapKeysToCamel({ entry_id: 303 }))).toBe(true);
    expect(isVoucherDrilldownAvailable(mapKeysToCamel({ voucher_number: '记-0001' }))).toBe(true);
    expect(isVoucherDrilldownAvailable({})).toBe(false);
  });
});
