jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/services/business/BudgetControlService', () => ({
  generateBudgetNo: jest.fn(),
}));

const db = require('../../src/config/db');
const budgetModel = require('../../src/models/budget');
const budgetController = require('../../src/controllers/business/finance/budgetController');
const BudgetControlService = require('../../src/services/business/BudgetControlService');

const budget = {
  budget_no: 'BUD-BOUNDARY',
  budget_name: 'Annual budget',
  budget_year: 2026,
  budget_type: '年度预算',
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  total_amount: 0,
  created_by: 1,
};
const line = { account_id: 7, budget_amount: 100 };
const apiBudget = {
  budgetName: 'Annual budget',
  budgetYear: 2026,
  budgetType: '年度预算',
  startDate: '2026-01-01',
  endDate: '2026-12-31',
  totalAmount: 0,
};
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const bodyOf = (res) => res.json.mock.calls[0][0];

let connection;
let availableAccounts;
let availableDepartments;
let storedDetails;
const writes = () =>
  connection.execute.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/.test(sql));
const headerInsert = () => writes().find(([sql]) => sql.includes('INSERT INTO budgets'))[1];
const detailInserts = () =>
  writes()
    .filter(([sql]) => sql.includes('INSERT INTO budget_details'))
    .map(([, params]) => params);

beforeEach(() => {
  jest.clearAllMocks();
  availableAccounts = [7, 8, 9];
  availableDepartments = [2, 3];
  storedDetails = [];
  connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(async (sql, params) => {
      if (sql.includes('FROM gl_accounts'))
        return [availableAccounts.filter((id) => params.includes(id)).map((id) => ({ id }))];
      if (sql.includes('FROM departments'))
        return [availableDepartments.filter((id) => params.includes(id)).map((id) => ({ id }))];
      if (sql.includes('FROM budget_details')) return [storedDetails];
      if (sql.includes('FROM budgets')) return [[{ id: 10, status: '草稿', created_by: 1 }]];
      if (sql.includes('INSERT INTO budgets')) return [{ insertId: 10 }];
      return [{ affectedRows: 1 }];
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  db.pool.execute.mockResolvedValue([
    [
      { id: 7, account_code: '6601' },
      { id: 8, account_code: '6602' },
    ],
  ]);
  BudgetControlService.generateBudgetNo.mockResolvedValue('BUD-BOUNDARY');
});

describe('budget numeric and date boundaries', () => {
  it.each(['7tail', true, [7], {}, 1.2, 0, -1, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects a malformed account ID %p before persisting either header or details',
    async (accountId) => {
      await expect(
        budgetModel.createBudget(budget, [{ ...line, account_id: accountId }])
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(writes()).toEqual([]);
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.release).toHaveBeenCalledTimes(1);
    }
  );

  it.each([false, '2tail', [2], {}, -2, 0])(
    'rejects invalid header and detail department IDs %p',
    async (departmentId) => {
      await expect(
        budgetModel.createBudget({ ...budget, department_id: departmentId }, [line])
      ).rejects.toMatchObject({ statusCode: 400 });
      await expect(
        budgetModel.createBudget(budget, [{ ...line, department_id: departmentId }])
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(writes()).toEqual([]);
    }
  );

  it.each([false, [1], '1tail'])('rejects malformed creator identity %p', async (createdBy) => {
    await expect(
      budgetModel.createBudget({ ...budget, created_by: createdBy }, [line])
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(writes()).toEqual([]);
  });

  it.each(['100tail', '', ' ', true, [100], {}, Infinity, NaN, -1, 0, '0.004', '10000000000000'])(
    'rejects invalid or unrepresentable detail amounts %p',
    async (amount) => {
      await expect(
        budgetModel.createBudget(budget, [{ ...line, budget_amount: amount }])
      ).rejects.toMatchObject({ httpStatus: 400 });
      expect(writes()).toEqual([]);
    }
  );

  it.each([
    '100tail',
    '',
    ' ',
    true,
    [100],
    {},
    null,
    undefined,
    Infinity,
    NaN,
    -0.001,
    '10000000000000',
  ])('rejects invalid header amounts %p when no details determine the total', async (amount) => {
    await expect(
      budgetModel.createBudget({ ...budget, total_amount: amount })
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(writes()).toEqual([]);
  });

  it.each([
    [0, 0],
    ['0', 0],
    ['1.005', 1.01],
  ])('preserves valid standalone total %p as %p', async (input, expected) => {
    await expect(budgetModel.createBudget({ ...budget, total_amount: input })).resolves.toBe(10);
    expect(headerInsert()[7]).toBe(expected);
    expect(detailInserts()).toEqual([]);
  });

  it('rounds every detail in decimal arithmetic and derives the authoritative total', async () => {
    await budgetModel.createBudget({ ...budget, total_amount: 'untrusted client total' }, [
      { account_id: '7', budget_amount: '1.005', warning_threshold: '1.005' },
      { account_id: 8, budget_amount: '2.005', warning_threshold: 0 },
    ]);
    expect(headerInsert()[7]).toBe(3.02);
    expect(detailInserts().map((params) => params.slice(1, 5))).toEqual([
      [7, null, 1.01, 1.01],
      [8, null, 2.01, 0],
    ]);
  });

  it('sums cents without a floating point carry', async () => {
    await budgetModel.createBudget(budget, [
      { account_id: 7, budget_amount: 952 },
      { account_id: 8, budget_amount: 0.06 },
      { account_id: 9, budget_amount: 0.03 },
    ]);
    expect(headerInsert()[7]).toBe(952.09);
  });

  it('rejects aggregate overflow even though each detail is individually representable', async () => {
    await expect(
      budgetModel.createBudget(budget, [
        { account_id: 7, budget_amount: '6000000000000' },
        { account_id: 8, budget_amount: '6000000000000' },
      ])
    ).rejects.toThrow('预算总额超出金额范围');
    expect(writes()).toEqual([]);
  });

  it.each(['80tail', '', ' ', true, [80], {}, -0.01, 100.001, Infinity])(
    'rejects malformed or out-of-range thresholds %p',
    async (threshold) => {
      await expect(
        budgetModel.createBudget(budget, [{ ...line, warning_threshold: threshold }])
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(writes()).toEqual([]);
    }
  );

  it.each([null, undefined])(
    'retains the default threshold for an omitted value %p',
    async (threshold) => {
      await budgetModel.createBudget(budget, [{ ...line, warning_threshold: threshold }]);
      expect(detailInserts()[0][4]).toBe(80);
    }
  );

  it.each([
    ['2026-02-30', '2026-12-31'],
    ['2026-01-01', '2026-02-29'],
    ['2026-12-31', '2026-01-01'],
    [true, '2026-12-31'],
  ])('rejects an invalid or reversed budget date range %p to %p', async (startDate, endDate) => {
    await expect(
      budgetModel.createBudget({ ...budget, start_date: startDate, end_date: endDate }, [line])
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(writes()).toEqual([]);
  });

  it('accepts a real leap-day date range', async () => {
    await budgetModel.createBudget(
      { ...budget, budget_year: 2028, start_date: '2028-02-29', end_date: '2028-03-01' },
      [line]
    );
    expect(headerInsert().slice(5, 7)).toEqual(['2028-02-29', '2028-03-01']);
  });

  it.each([true, '2026tail', 10000, -1, 2026.5])(
    'rejects malformed fiscal year %p',
    async (year) => {
      await expect(
        budgetModel.createBudget({ ...budget, budget_year: year }, [line])
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(writes()).toEqual([]);
    }
  );

  it('normalizes IDs before detecting duplicate account and department combinations', async () => {
    await expect(
      budgetModel.createBudget(budget, [
        { ...line, account_id: '07', department_id: '02' },
        { ...line, account_id: 7, department_id: 2 },
      ])
    ).rejects.toThrow('科目/部门重复');
    expect(writes()).toEqual([]);
  });

  it.each([null, {}, 'details', [null], [true], [[]]])(
    'rejects malformed detail collections %p',
    async (details) => {
      await expect(budgetModel.createBudget(budget, details)).rejects.toMatchObject({
        statusCode: 400,
      });
      expect(writes()).toEqual([]);
    }
  );
});

describe('budget reference and edit transactions', () => {
  it('checks unique active accounts and departments on the mutation connection and holds their shared locks through commit', async () => {
    await budgetModel.createBudget({ ...budget, department_id: '3' }, [
      { account_id: 8, budget_amount: 100, department_id: 2 },
      { account_id: 7, budget_amount: 100, department_id: 3 },
      { account_id: 8, budget_amount: 100 },
    ]);
    const references = connection.execute.mock.calls.slice(0, 2);
    expect(references[0][0]).toMatch(/gl_accounts.*is_active = 1[\s\S]*LOCK IN SHARE MODE/);
    expect(references[0][1]).toEqual([7, 8]);
    expect(references[1][0]).toMatch(/departments.*status = 1[\s\S]*LOCK IN SHARE MODE/);
    expect(references[1][1]).toEqual([2, 3]);
    expect(db.pool.execute).not.toHaveBeenCalled();
    expect(connection.beginTransaction.mock.invocationCallOrder[0]).toBeLessThan(
      connection.execute.mock.invocationCallOrder[0]
    );
    expect(connection.commit.mock.invocationCallOrder[0]).toBeGreaterThan(
      connection.execute.mock.invocationCallOrder.at(-1)
    );
  });

  it.each([7, 2147483648])(
    'rejects an unavailable or out-of-storage-range account %p before writing',
    async (accountId) => {
      availableAccounts = [];
      await expect(
        budgetModel.createBudget(budget, [{ ...line, account_id: accountId }])
      ).rejects.toThrow('会计科目不存在或已停用');
      expect(writes()).toEqual([]);
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.commit).not.toHaveBeenCalled();
    }
  );

  it('rejects a removed header or detail department before writing', async () => {
    availableDepartments = [];
    await expect(budgetModel.createBudget({ ...budget, department_id: 2 }, [line])).rejects.toThrow(
      '预算部门不存在或已停用'
    );
    await expect(budgetModel.createBudget(budget, [{ ...line, department_id: 3 }])).rejects.toThrow(
      '预算部门不存在或已停用'
    );
    expect(writes()).toEqual([]);
  });

  it('derives totals from preserved details when an update omits the detail collection', async () => {
    storedDetails = [
      { account_id: 7, department_id: null, budget_amount: '100.01' },
      { account_id: 8, department_id: 2, budget_amount: '20.06' },
    ];
    await budgetModel.updateBudget('10', { ...budget, total_amount: 9 });
    const update = writes().find(([sql]) => sql.includes('UPDATE budgets'));
    expect(update[1][6]).toBe(120.07);
    expect(writes().filter(([sql]) => !sql.includes('UPDATE budgets'))).toEqual([]);
    expect(connection.execute.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(connection.execute.mock.calls[1][0]).toContain('FROM budget_details');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  it('can explicitly replace all details with an empty collection and a valid zero total', async () => {
    await budgetModel.updateBudget(10, { ...budget, department_id: 2 }, []);
    expect(writes().find(([sql]) => sql.includes('UPDATE budgets'))[1][6]).toBe(0);
    expect(writes().filter(([sql]) => sql.includes('DELETE FROM budget_details'))).toHaveLength(1);
    expect(detailInserts()).toEqual([]);
  });

  it('rejects an edit after a preserved account was disabled without changing its total or details', async () => {
    storedDetails = [{ ...line, department_id: null }];
    availableAccounts = [];
    await expect(budgetModel.updateBudget(10, budget)).rejects.toThrow('会计科目不存在或已停用');
    expect(writes()).toEqual([]);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  it('rejects a malformed budget ID before acquiring a connection', async () => {
    await expect(budgetModel.updateBudget(true, budget, [])).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(db.pool.getConnection).not.toHaveBeenCalled();
  });
});

describe('HTTP and AI budget creation share the model boundary', () => {
  it.each([{}, null, 'details'])(
    'rejects a non-array HTTP create collection %p without silently creating an empty budget',
    async (details) => {
      const res = response();
      await budgetController.createBudget(
        { user: { id: 1 }, body: { budget: apiBudget, details } },
        res
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(bodyOf(res)).toMatchObject({ success: false, message: '预算明细必须为数组' });
      expect(db.pool.getConnection).not.toHaveBeenCalled();
    }
  );

  it.each([{}, null, 'details'])(
    'rejects a non-array HTTP edit collection %p instead of preserving old details',
    async (details) => {
      jest.spyOn(budgetModel, 'getBudgetById').mockResolvedValue({ id: 10, status: '草稿' });
      const res = response();
      await budgetController.updateBudget(
        { params: { id: '10' }, body: { budget: apiBudget, details } },
        res
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(bodyOf(res)).toMatchObject({ success: false, message: '预算明细必须为数组' });
      expect(db.pool.getConnection).not.toHaveBeenCalled();
    }
  );

  it('retains raw HTTP monetary and ID inputs until the model rejects them', async () => {
    const res = response();
    await budgetController.createBudget(
      {
        user: { id: 1 },
        body: {
          budget: apiBudget,
          details: [{ accountId: 7, budgetAmount: '100tail' }],
        },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(bodyOf(res)).toMatchObject({ success: false, message: '第1行预算金额必须为有效金额' });
    expect(writes()).toEqual([]);
  });

  it('does not discard an unknown AI recommendation or create a partial budget', async () => {
    const res = response();
    await budgetController.createBudgetFromAI(
      {
        user: { id: 1 },
        body: {
          budgetYear: 2026,
          recommendations: [
            { accountCode: '6601', recommendedBudget: 100 },
            { accountCode: 'missing', recommendedBudget: 200 },
          ],
        },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(bodyOf(res)).toMatchObject({
      success: false,
      message: '第2条预算建议会计科目不存在，请刷新后重新选择',
    });
    expect(BudgetControlService.generateBudgetNo).not.toHaveBeenCalled();
    expect(db.pool.getConnection).not.toHaveBeenCalled();
  });

  it.each(['100tail', true, [100]])(
    'returns a model validation error for malformed AI amount %p without truncating it',
    async (amount) => {
      const res = response();
      await budgetController.createBudgetFromAI(
        {
          user: { id: 1 },
          body: {
            budgetYear: 2026,
            recommendations: [{ accountCode: '6601', recommendedBudget: amount }],
          },
        },
        res
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(bodyOf(res)).toMatchObject({ success: false, message: '第1行预算金额必须为有效金额' });
      expect(writes()).toEqual([]);
    }
  );

  it('creates an AI draft using the same decimal detail and total rules', async () => {
    const res = response();
    await budgetController.createBudgetFromAI(
      {
        user: { id: 1 },
        body: {
          budgetYear: 2026,
          recommendations: [
            { accountCode: '6601', recommendedBudget: '1.005' },
            { accountCode: '6602', recommendedBudget: '2.005' },
          ],
        },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(bodyOf(res)).toMatchObject({ success: true, data: { id: 10 } });
    expect(headerInsert()[7]).toBe(3.02);
    expect(headerInsert()[8]).toBe('草稿');
    expect(detailInserts().map((params) => params[3])).toEqual([1.01, 2.01]);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  it('rejects an AI account disabled between code resolution and its transactional reference check', async () => {
    availableAccounts = [];
    const res = response();
    await budgetController.createBudgetFromAI(
      {
        user: { id: 1 },
        body: {
          budgetYear: 2026,
          recommendations: [{ accountCode: '6601', recommendedBudget: 100 }],
        },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(bodyOf(res)).toMatchObject({
      success: false,
      message: expect.stringContaining('会计科目不存在或已停用'),
    });
    expect(writes()).toEqual([]);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  it.each([{}, [null], [{ accountCode: true, recommendedBudget: 100 }]])(
    'rejects malformed AI recommendations %p with a business error',
    async (recommendations) => {
      const res = response();
      await budgetController.createBudgetFromAI(
        { user: { id: 1 }, body: { budgetYear: 2026, recommendations } },
        res
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(bodyOf(res)).toMatchObject({ success: false });
      expect(writes()).toEqual([]);
    }
  );
});

describe('budget financial reads retain exact cent totals', () => {
  it('returns an exact remaining amount in the list instead of a floating point tail', async () => {
    db.pool.execute.mockResolvedValueOnce([
      [{ id: 10, total_amount: '0.30', real_used_amount: '0.10' }],
    ]);
    await expect(budgetModel.getBudgets()).resolves.toEqual([
      {
        id: 10,
        total_amount: '0.30',
        real_used_amount: '0.10',
        used_amount: 0.1,
        remaining_amount: 0.2,
      },
    ]);
  });

  it('uses the same decimal cent rules for detail amounts and their header total', async () => {
    db.pool.execute
      .mockResolvedValueOnce([[{ id: 10, total_amount: '0.60' }]])
      .mockResolvedValueOnce([
        [
          { account_id: 7, budget_amount: '0.20', actual_amount: '0.10' },
          { account_id: 8, budget_amount: '0.40', actual_amount: '0.20' },
        ],
      ]);
    const result = await budgetModel.getBudgetById(10);
    expect(result).toMatchObject({ used_amount: 0.3, remaining_amount: 0.3 });
    expect(result.details.map((detail) => detail.remaining_amount)).toEqual([0.1, 0.2]);
  });

  it('reports exact execution variances and sums even when the cents expose binary arithmetic tails', async () => {
    db.pool.query
      .mockResolvedValueOnce([[{ id: 10, total_amount: '0.30' }]])
      .mockResolvedValueOnce([
        [
          { account_id: 7, budget_amount: '0.10', actual_amount_calc: '0.03' },
          { account_id: 8, budget_amount: '0.20', actual_amount_calc: '0.06' },
        ],
      ]);
    const result = await budgetModel.getBudgetAnalysis(10);
    expect(result.details.map((detail) => detail.variance)).toEqual([0.07, 0.14]);
    expect(result.details.map((detail) => detail.execution_rate)).toEqual([30, 30]);
    expect(result.summary).toEqual({
      total_budget: 0.3,
      total_actual: 0.09,
      total_variance: 0.21,
      total_execution_rate: 30,
    });
  });
});
