'use strict';

jest.mock('../../src/config/db', () => ({
  pool: {
    getConnection: jest.fn(),
    execute: jest.fn(),
    query: jest.fn(),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const db = require('../../src/config/db');
const {
  fixedMeasurements,
  assertMeasurementVerdict,
} = require('../../src/utils/quality/inspectionEvidence');
const { consistencyRules } = require('../../src/services/business/DataConsistencyRules');
const SalaryService = require('../../src/services/business/hr/salaryService');
const FinanceIntegrationService = require('../../src/services/external/FinanceIntegrationService');
const financeModel = require('../../src/models/finance');
const GLService = require('../../src/services/finance/GLService');
const apModel = require('../../src/models/ap');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');

describe('Full audit closure regression fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('inspectionEvidence enforces out-of-tolerance actual_value even with existing measure_1 and preserves metadata-less numeric measures', () => {
    const dimItem = {
      id: 2,
      item_name: '尺寸',
      dimension_value: 10,
      tolerance_upper: 0.1,
      tolerance_lower: -0.1,
      measure_1: 10,
      actual_value: 20,
      result: 'passed',
    };
    expect(() => assertMeasurementVerdict(dimItem, false)).toThrow('超差');

    expect(fixedMeasurements({ measure1: '', measure2: ' ', measure3: 0, measure4: '10' })).toEqual([
      null,
      null,
      0,
      10,
      null,
      null,
    ]);
    expect(
      fixedMeasurements({
        standard: '表面无破损',
        type: 'visual',
        measure_1: '√',
      })
    ).toEqual([null, null, null, null, null, null]);
  });

  test('DataConsistencyRules folds inventory_valuation_adjustments and groups production reports per process', () => {
    const stockRule = consistencyRules.find((r) => r.id === 'inventory.stock_balances_match_ledger');
    expect(stockRule.sql).toContain('inventory_valuation_adjustments');
    expect(stockRule.sql).toContain('va.value_delta');

    const reportRule = consistencyRules.find(
      (r) => r.id === 'production.reports_not_over_task_quantity'
    );
    expect(reportRule.sql).toContain('GROUP BY t.id, r.process_id');
    expect(reportRule.sql).toContain('production_processes pp');
  });

  test('SalaryService.paySalary transitions approved salary to paid with balanced GL voucher and is idempotent', async () => {
    const conn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM hr_salary_records s')) {
          return [
            [
              {
                id: 88,
                employee_id: 12,
                employee_name: '张三',
                employee_department_id: 3,
                period: '2026-11',
                status: 'approved',
                gross_salary: 8000,
                net_salary: 6800,
                payment_gl_entry_id: null,
              },
            ],
          ];
        }
        if (sql.includes('FROM users')) return [[{ id: 1 }]];
        if (sql.includes('FROM gl_entries')) return [[]];
        if (sql.includes('UPDATE hr_salary_records')) return [{ affectedRows: 1 }];
        return [[]];
      }),
    };
    db.pool.getConnection.mockResolvedValueOnce(conn);
    jest.spyOn(FinanceIntegrationService, 'resolveAccountIds').mockResolvedValue({
      EMPLOYEE_PAYABLE: 2211,
      BANK_DEPOSIT: 1002,
      EMPLOYEE_DEDUCTION_PAYABLE: 224102,
    });
    jest.spyOn(GLService, 'getPeriodIdByDate').mockResolvedValue(11);
    const createEntrySpy = jest.spyOn(financeModel, 'createEntry').mockResolvedValue(901);

    const res = await SalaryService.paySalary(88, { userId: 1, paymentDate: '2026-11-20' });
    expect(res).toMatchObject({
      salaryId: 88,
      status: 'paid',
      paymentGlEntryId: 901,
      documentNumber: 'SALPAY-88',
      amount: 6800,
    });
    expect(createEntrySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        document_number: 'SALPAY-88',
        transaction_type: 'salary_payment',
        transaction_id: 88,
      }),
      expect.arrayContaining([
        expect.objectContaining({ account_id: 2211, debit_amount: 8000, credit_amount: 0 }),
        expect.objectContaining({ account_id: 1002, debit_amount: 0, credit_amount: 6800 }),
        expect.objectContaining({ account_id: 224102, debit_amount: 0, credit_amount: 1200 }),
      ]),
      conn
    );

    // Already paid -> idempotent skip
    const paidConn = {
      ...conn,
      execute: jest.fn(async () => [
        [{ id: 88, status: 'paid', payment_gl_entry_id: 901, net_salary: 6800 }],
      ]),
    };
    const resPaid = await SalaryService.paySalary(88, { userId: 1 }, paidConn);
    expect(resPaid).toMatchObject({ skipped: true, status: 'paid', paymentGlEntryId: 901 });

    // Draft -> rejected
    const draftConn = {
      ...conn,
      execute: jest.fn(async () => [[{ id: 88, status: 'draft', net_salary: 6800 }]]),
    };
    await expect(SalaryService.paySalary(88, { userId: 1 }, draftConn)).rejects.toThrow(
      '仅已确认（approved）状态的工资单允许执行发放'
    );
  });

  test('FinanceIntegrationService.generateAPInvoiceFromOutsourcedReceipt clears GR_IR into AP subledger', async () => {
    const conn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM outsourced_processing_receipts opr')) {
          return [
            [
              {
                id: 55,
                receipt_no: 'OPR261120001',
                processing_id: 10,
                supplier_id: 7,
                supplier_name: '华盛加工厂',
                receipt_date: '2026-11-20',
                operator: 'admin',
                status: 'completed',
              },
            ],
          ];
        }
        if (sql.includes('FROM outsourced_processing_receipt_items')) {
          return [
            [
              {
                id: 1,
                product_id: 201,
                product_code: 'P-001',
                product_name: '壳体',
                unit: '件',
                actual_quantity: 100,
                unit_price: 12.5,
              },
            ],
          ];
        }
        if (sql.includes('FROM users')) return [[{ id: 1 }]];
        return [{ affectedRows: 1 }];
      }),
    };
    jest
      .spyOn(FinanceIntegrationService, 'requireApprovedInventoryPosting')
      .mockResolvedValue({ id: 99 });
    jest
      .spyOn(FinanceIntegrationService, 'getOutsourcedReceiptCostAllocation')
      .mockResolvedValue({ processingFee: 1250, allocatedMaterialCost: 500, totalInventoryValue: 1750 });
    jest.spyOn(FinanceIntegrationService, 'findExistingInvoiceBySource').mockResolvedValue(null);
    jest.spyOn(FinanceIntegrationService, 'releaseStaleInactiveSource').mockResolvedValue();
    jest
      .spyOn(FinanceIntegrationService, 'resolveAccountIds')
      .mockResolvedValue({ ACCOUNTS_PAYABLE: 2202, GR_IR: 220201 });
    jest.spyOn(FinanceIntegrationService, 'loadConfigurations').mockResolvedValue();
    jest.spyOn(FinanceIntegrationService, 'generateInvoiceNumber').mockResolvedValue('AP261120001');
    jest.spyOn(FinanceIntegrationService, 'getCurrentPeriod').mockResolvedValue({ id: 11 });
    jest.spyOn(FinanceIntegrationService, 'resolvePartyPaymentTermDays').mockResolvedValue(30);
    const createInvSpy = jest.spyOn(apModel, 'createInvoice').mockResolvedValue(777);
    const linkSpy = jest.spyOn(DocumentLinkService, 'tryAutoLink').mockResolvedValue();

    const result = await FinanceIntegrationService.generateAPInvoiceFromOutsourcedReceipt(
      { id: 55 },
      1,
      { force: true, connection: conn }
    );
    expect(result).toMatchObject({
      invoiceId: 777,
      invoiceNumber: 'AP261120001',
      amount: 1250,
    });
    expect(createInvSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        supplier_id: 7,
        total_amount: 1250,
        source_type: 'outsourced_receipt',
        source_id: 55,
        gl_entry: expect.objectContaining({
          payable_account_id: 2202,
          purchase_cost_account_id: 220201,
        }),
      }),
      conn
    );
    expect(linkSpy).toHaveBeenCalled();
  });
});
