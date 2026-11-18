/* global beforeEach, describe, expect, jest, test */
'use strict';

jest.mock('../../src/config/db', () => ({
  pool: {
    query: jest.fn(),
    execute: jest.fn(),
    getConnection: jest.fn(),
  },
  getConnection: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/cache/CacheManager', () => ({
  get: jest.fn(),
  set: jest.fn(),
  delete: jest.fn(),
  deleteByPrefix: jest.fn(),
  clear: jest.fn(),
}));

const db = require('../../src/config/db');
const PeriodValidationService = require('../../src/services/business/PeriodValidationService');
const OverheadAllocationService = require('../../src/services/business/OverheadAllocationService');
const PaymentApprovalGuard = require('../../src/services/finance/PaymentApprovalGuard');
const ThreeWayMatchService = require('../../src/services/finance/ThreeWayMatchService');
const BudgetControlService = require('../../src/services/business/BudgetControlService');
const HrService = require('../../src/services/business/HrService');
const SalaryService = require('../../src/services/business/hr/salaryService');
const DingtalkSyncService = require('../../src/services/business/hr/dingtalkSyncService');
const EquipmentMonitoringService = require('../../src/services/business/EquipmentMonitoringService');
const equipmentController = require('../../src/controllers/business/production/equipmentController');
const EquipmentRecordLifecycleService = require('../../src/services/business/EquipmentRecordLifecycleService');
const VATReturnService = require('../../src/services/finance/VATReturnService');
const entriesModel = require('../../src/models/finance/entries');
const forwardMigration = require('../../migrations/20261118000100_align_finance_unique_indexes_and_decimal_precision');

describe('Shard 5 audit closure: finance, cost, budget, HR, equipment & forward migration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('PeriodValidationService formats Date objects in local calendar without UTC day shift', async () => {
    jest.spyOn(PeriodValidationService, 'checkPeriodClosed').mockResolvedValueOnce({
      isClosed: false,
      message: null,
    });
    const yearSpy = jest
      .spyOn(PeriodValidationService, 'checkYearEndTransferred')
      .mockResolvedValueOnce({ isTransferred: false, year: 2026, message: null });

    const localMidnight = new Date(2026, 0, 1, 0, 15, 0);
    const res = await PeriodValidationService.validateFinanceEntry(1, localMidnight);

    expect(res.allowed).toBe(true);
    expect(yearSpy).toHaveBeenCalledWith(2026);
    yearSpy.mockRestore();
  });

  test('OverheadAllocationService converts percentage rates (>1) into ratio on cost bases', async () => {
    db.pool.execute.mockResolvedValueOnce([
      [
        {
          id: 9,
          name: '生产人工比例分摊',
          allocation_base: 'labor_cost',
          rate: '15.00',
          is_active: 1,
        },
      ],
    ]);

    const res = await OverheadAllocationService.calculateOverhead({
      laborCost: 1000,
      date: '2026-10-15',
    });

    expect(res.overhead).toBe(150);
  });

  test('PaymentApprovalGuard blocks split payments when cumulative AP invoice payments exceed threshold', async () => {
    const connection = {
      execute: jest.fn().mockResolvedValueOnce([
        [
          {
            id: 101,
            invoice_number: 'AP-2026-101',
            total_amount: '60000.00',
            paid_amount: '30000.00',
            currency_code: 'CNY',
            exchange_rate: 1,
            cumulative_paid_base: '30000.00',
          },
        ],
      ]),
    };

    await expect(
      PaymentApprovalGuard.assertPayable({
        amount: 25000,
        invoiceIds: [101],
        connection,
      })
    ).rejects.toMatchObject({
      code: 'PAYMENT_APPROVAL_REQUIRED',
      statusCode: 400,
    });
  });

  test('ThreeWayMatchService.confirm enforces segregation of duties and mandatory variance reason', async () => {
    const connection = {
      beginTransaction: jest.fn().mockResolvedValue(),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      execute: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(connection);

    connection.execute.mockResolvedValueOnce([
      [
        {
          id: 5,
          match_no: 'TWM-005',
          status: 'matched',
          match_result: 'within_tolerance',
          created_by: 12,
        },
      ],
    ]);
    await expect(ThreeWayMatchService.confirm(5, 12)).rejects.toThrow('制单人与确认人必须分离');
    expect(connection.rollback).toHaveBeenCalledTimes(1);

    connection.execute.mockResolvedValueOnce([
      [
        {
          id: 6,
          match_no: 'TWM-006',
          status: 'variance',
          match_result: 'over_tolerance',
          created_by: 11,
        },
      ],
    ]);
    await expect(
      ThreeWayMatchService.confirm(6, 12, {
        forceVariance: true,
        canForceVariance: true,
        varianceReason: '   ',
      })
    ).rejects.toThrow('原因');
  });

  test('BudgetControlService.reverseBudgetControl releases used_amount and logs negative execution', async () => {
    const budgetModel = require('../../src/models/budget');
    const detailSpy = jest
      .spyOn(budgetModel, 'updateBudgetDetailUsedAmount')
      .mockResolvedValueOnce(true);
    const execSpy = jest.spyOn(budgetModel, 'createBudgetExecution').mockResolvedValueOnce(99);

    const connection = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([
          [
            {
              id: 88,
              budget_detail_id: 41,
              budget_id: 9,
              execution_date: '2026-10-12',
              execution_amount: '1200.50',
              document_no: 'EXP-301',
            },
          ],
        ])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };

    const result = await BudgetControlService.reverseBudgetControl(
      {
        documentType: 'expense',
        documentId: 301,
        documentNo: 'EXP-301',
        userId: 7,
        description: '作废费用付款',
      },
      connection
    );

    expect(result).toEqual({ success: true, reversedCount: 1 });
    expect(detailSpy).toHaveBeenCalledWith(41, -1200.5, connection);
    expect(execSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        budget_id: 9,
        budget_detail_id: 41,
        execution_amount: -1200.5,
        document_type: 'expense_void',
      }),
      connection
    );
    detailSpy.mockRestore();
    execSpy.mockRestore();
  });

  test('HrService.getEmployees strips salary columns without salary permission, masks id_card, and applies department scope', async () => {
    const rawEmployee = {
      id: 1,
      employee_no: 'E001',
      name: '王五',
      id_card: '330106199208151234',
      department_id: 10,
      user_id: 99,
      base_salary: 8000,
      split_base_salary: 4000,
      position_allowance: 500,
      housing_allowance: 300,
      meal_allowance: 200,
      overtime_rate: 30,
    };

    db.pool.query
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[{ ...rawEmployee }]]);

    const restrictedRes = await HrService.getEmployees({
      page: 1,
      pageSize: 20,
      req: {
        user: { id: 50 },
        userPermissions: ['hr:employee:view'],
        authzScope: { type: 3, userId: 50, departmentIds: [10] },
      },
    });

    expect(db.pool.query.mock.calls[0][0]).toContain('e.department_id IN (?)');
    expect(restrictedRes.rows[0].id_card).toBe('3301**********1234');
    expect(restrictedRes.rows[0].base_salary).toBeUndefined();
    expect(restrictedRes.rows[0].split_base_salary).toBeUndefined();
    expect(restrictedRes.rows[0].position_allowance).toBeUndefined();
    expect(restrictedRes.rows[0].overtime_rate).toBeUndefined();

    db.pool.query
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[{ ...rawEmployee }]]);

    const authorizedRes = await HrService.getEmployees({
      page: 1,
      pageSize: 20,
      req: {
        user: { id: 1 },
        userPermissions: ['hr:employee:view', 'hr:salary:view'],
        authzScope: { type: 1, userId: 1, departmentIds: [] },
      },
    });

    expect(authorizedRes.rows[0].base_salary).toBe(8000);
    expect(authorizedRes.rows[0].id_card).toBe('3301**********1234');
  });

  test('HrService.assertAttendancePeriodWritable blocks closed GL periods and approved payroll periods', async () => {
    const executor = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[{ id: 3, period_name: '2026-08', is_closed: 1, is_locked: 0 }]]),
    };
    await expect(HrService.assertAttendancePeriodWritable('2026-08', executor)).rejects.toThrow(
      '关账或锁定'
    );

    executor.query
      .mockResolvedValueOnce([[{ id: 4, period_name: '2026-09', is_closed: 0, is_locked: 0 }]])
      .mockResolvedValueOnce([[{ approved_count: 2 }]]);
    await expect(HrService.assertAttendancePeriodWritable('2026-09', executor)).rejects.toThrow(
      '已审核确认的工资单'
    );
  });

  test('SalaryService maps A3 department expense accounts, enforces non-empty calculated_by SoD, and offsets pre-accrued production labor', async () => {
    expect(
      SalaryService.resolveSalaryDebitAccountMapping({
        dept_code: '1000501',
        parent_dept_code: '10005',
        dept_name: '注塑一车间',
      })
    ).toEqual({ key: 'PRODUCTION_COST', label: '生产成本', isProductionDirect: true });

    expect(
      SalaryService.resolveSalaryDebitAccountMapping({
        dept_code: '1000599',
        parent_dept_code: '10005',
        dept_name: '生产车间管理组',
      })
    ).toEqual({ key: 'MANUFACTURING_EXPENSE', label: '制造费用', isProductionDirect: false });

    expect(
      SalaryService.resolveSalaryDebitAccountMapping({
        dept_code: '10002',
        dept_name: '外贸销售部',
      })
    ).toEqual({ key: 'SALES_EXPENSE', label: '销售费用', isProductionDirect: false });

    const missingCalcConn = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([
          [
            {
              id: 15,
              employee_id: 9,
              gross_salary: 5000,
              calculated_by: null,
              status: 'draft',
            },
          ],
        ])
        .mockResolvedValueOnce([[{ id: 2 }]]),
    };
    await expect(SalaryService.confirmAndPostSalary(15, 2, missingCalcConn)).rejects.toThrow(
      '缺少核算人'
    );

    const offsetConn = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([
          [
            {
              accrued_labor: '5000.00',
              latest_entry_id: 301,
              latest_entry_number: 'GL-202610-0301',
            },
          ],
        ])
        .mockResolvedValueOnce([
          [
            {
              approved_prod_gross: '3000.00',
              posted_salary_credit: '0.00',
            },
          ],
        ]),
    };
    const offset = await SalaryService.resolveProductionLaborOffset(
      offsetConn,
      { id: 16, period: '2026-10' },
      3500,
      2211
    );
    expect(offset).toEqual({
      offsetAmount: 2000,
      netAmount: 1500,
      poolEntryId: 301,
      poolEntryNumber: 'GL-202610-0301',
    });
  });

  test('DingtalkSyncService preserves resigned employees instead of resetting employment_status to active', async () => {
    jest.spyOn(DingtalkSyncService, 'getAccessToken').mockResolvedValueOnce('mock_token');
    jest.spyOn(DingtalkSyncService, 'getAllDepartmentIds').mockResolvedValueOnce([1]);
    jest.spyOn(DingtalkSyncService, 'requestJSON').mockResolvedValueOnce({
      errcode: 0,
      result: { name: '总部', parent_id: 1 },
    });
    jest.spyOn(DingtalkSyncService, 'listUsersInDepartment').mockResolvedValueOnce([
      { userid: 'EMP_LEFT_01', name: '离职张三' },
      { userid: 'EMP_ACT_02', name: '在职李四' },
    ]);

    db.pool.query.mockResolvedValueOnce([[{ id: 1, name: '总部' }]]);
    const connection = {
      beginTransaction: jest.fn().mockResolvedValue(),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
      query: jest
        .fn()
        .mockResolvedValueOnce([[{ id: 10, employment_status: 'left' }]])
        .mockResolvedValueOnce([[{ id: 11, employment_status: 'active' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };
    db.pool.getConnection.mockResolvedValueOnce(connection);

    const syncRes = await DingtalkSyncService.syncAllUsersToDb();
    expect(syncRes).toEqual({ total: 2, newCount: 0, upCount: 1 });
    const updateCalls = connection.query.mock.calls.filter(([sql]) =>
      sql.includes('UPDATE hr_employees')
    );
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0][1]).toContain('EMP_ACT_02');
  });

  test('EquipmentMonitoringService queries canonical e.name/e.code aliases and importEquipment enforces 500-row cap', async () => {
    const alarmConn = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[{ total: 1 }]])
        .mockResolvedValueOnce([
          [{ id: 1, equipment_name: '立式加工中心', equipment_code: 'EQ-01' }],
        ]),
      release: jest.fn(),
    };
    db.getConnection.mockResolvedValueOnce(alarmConn);

    const alarms = await EquipmentMonitoringService.getEquipmentAlarms({ page: 1, pageSize: 10 });
    expect(alarms.total).toBe(1);
    const listSql = alarmConn.execute.mock.calls[1][0];
    expect(listSql).toContain('e.name AS equipment_name');
    expect(listSql).toContain('e.code AS equipment_code');
    expect(listSql).not.toContain('e.equipment_name');

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const oversizedList = Array.from({ length: 501 }, (_, i) => ({
      code: `EQ-${i}`,
      name: `设备${i}`,
    }));
    await equipmentController.importEquipment({ body: { equipments: oversizedList } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.pool.getConnection).not.toHaveBeenCalled();
  });

  test('Forward migration 20261118000100 idempotently adds missing unique index and widens tax_rate to DECIMAL(9, 6)', async () => {
    const executedSql = [];
    const knexMock = {
      raw: jest.fn(async (sql, bindings = []) => {
        executedSql.push({ sql, bindings });
        if (sql.includes('SELECT COLUMN_NAME') && sql.includes('information_schema.COLUMNS')) {
          const table = bindings[0];
          if (table === 'asset_depreciation') {
            return [[{ COLUMN_NAME: 'asset_id' }, { COLUMN_NAME: 'period_id' }]];
          }
          if (table === 'gl_periods') {
            return [[{ COLUMN_NAME: 'period_name' }, { COLUMN_NAME: 'fiscal_year' }]];
          }
          return [[]];
        }
        if (sql.includes('information_schema.STATISTICS')) {
          const table = bindings[0];
          if (table === 'asset_depreciation') {
            return [[{ INDEX_NAME: 'PRIMARY', SEQ_IN_INDEX: 1, COLUMN_NAME: 'id' }]];
          }
          if (table === 'gl_periods') {
            // Reversed column order in existing unique index should still be recognized as covered
            return [
              [
                { INDEX_NAME: 'uk_fiscal_period', SEQ_IN_INDEX: 1, COLUMN_NAME: 'fiscal_year' },
                { INDEX_NAME: 'uk_fiscal_period', SEQ_IN_INDEX: 2, COLUMN_NAME: 'period_name' },
              ],
            ];
          }
          return [[]];
        }
        if (sql.includes('HAVING COUNT(*) > 1')) {
          return [[]];
        }
        if (sql.includes('SELECT DATA_TYPE, NUMERIC_PRECISION')) {
          const [table, column] = bindings;
          if (table === 'purchase_receipt_items' && column === 'tax_rate') {
            return [
              [
                {
                  DATA_TYPE: 'decimal',
                  NUMERIC_PRECISION: 5,
                  NUMERIC_SCALE: 2,
                  IS_NULLABLE: 'YES',
                  COLUMN_DEFAULT: '13.00',
                  COLUMN_COMMENT: '税率(%)',
                  EXTRA: '',
                },
              ],
            ];
          }
          if (table === 'purchase_receipt_items' && column === 'price') {
            return [
              [
                {
                  DATA_TYPE: 'decimal',
                  NUMERIC_PRECISION: 18,
                  NUMERIC_SCALE: 4,
                  IS_NULLABLE: 'NO',
                  COLUMN_DEFAULT: '0.0000',
                  COLUMN_COMMENT: '单价',
                  EXTRA: '',
                },
              ],
            ];
          }
          return [[]];
        }
        return [[]];
      }),
    };

    await forwardMigration.up(knexMock);

    const alterStatements = executedSql
      .map((item) => item.sql)
      .filter((sql) => sql.startsWith('ALTER TABLE'));

    expect(alterStatements).toEqual([
      'ALTER TABLE `asset_depreciation` ADD UNIQUE INDEX `uk_asset_depreciation_asset_period` (`asset_id`, `period_id`)',
      "ALTER TABLE `purchase_receipt_items` MODIFY COLUMN `tax_rate` DECIMAL(9, 6) NULL DEFAULT 13.00 COMMENT '税率(%)'",
    ]);

    await expect(forwardMigration.down()).rejects.toThrow('Irreversible forward migration');
  });

  test('entries.batchApproveEntries delegates per-entry posting with SoD/period checks and aggregates partial failures', async () => {
    const postSpy = jest
      .spyOn(entriesModel, 'postEntry')
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('不能审核自己创建的凭证（职责分离原则）'));

    const summary = await entriesModel.batchApproveEntries([101, 102], 9);

    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(summary).toEqual({
      total: 2,
      successCount: 1,
      failedCount: 1,
      successList: [{ id: 101 }],
      failedList: [{ id: 102, reason: '不能审核自己创建的凭证（职责分离原则）' }],
    });
    postSpy.mockRestore();
  });

  test('VATReturnService.calculate includes certified negative red-letter input tax invoices in deduction query', async () => {
    const connection = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[]])
        .mockResolvedValueOnce([[{ sales_amount: '10000.00', sales_output_tax: '1300.00' }]])
        .mockResolvedValueOnce([[{ purchase_amount: '5000.00', purchase_input_tax: '650.00' }]])
        .mockResolvedValueOnce([[{ input_tax_deduction: '520.00' }]]),
    };

    const vatCalc = await VATReturnService.calculate(connection, '2026-10', {
      opening_input_credit: 0,
      opening_credit_note: '期初无留抵',
    });
    const deductionSql = connection.execute.mock.calls[3][0];
    expect(deductionSql).toContain("status = '已认证'");
    expect(deductionSql).toContain('tax_amount < 0');
    expect(vatCalc.tax_payable).toBe(780);
  });

  test('EquipmentRecordLifecycleService.syncEquipmentMasterStatus transitions normal <-> maintenance and normal <-> repair without reviving scrapped equipment', async () => {
    const connection = { query: jest.fn().mockResolvedValue([{ affectedRows: 1 }]) };

    await EquipmentRecordLifecycleService.syncEquipmentMasterStatus(
      connection,
      'maintenance',
      { id: 8, status: 'normal' },
      'in_progress',
      31
    );
    expect(connection.query.mock.calls[0][0]).toContain("SET status = 'maintenance'");

    await EquipmentRecordLifecycleService.syncEquipmentMasterStatus(
      connection,
      'maintenance',
      { id: 8, status: 'maintenance' },
      'completed',
      31
    );
    expect(connection.query.mock.calls[1][0]).toContain("SET status = 'normal'");

    await EquipmentRecordLifecycleService.syncEquipmentMasterStatus(
      connection,
      'failure',
      { id: 8, status: 'scrapped' },
      'resolved',
      32
    );
    expect(connection.query).toHaveBeenCalledTimes(2);
  });
});
