jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), query: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));
jest.mock('../../src/models/budget', () => ({
  BUDGET_STATUS_CODE: { DRAFT: 0, PENDING_APPROVAL: 1, APPROVED: 2 },
  getBudgetById: jest.fn(),
  isBudgetStatus: jest.fn((actual, expected) => actual === expected),
  updateBudgetStatus: jest.fn(),
}));
jest.mock('../../src/services/business/BudgetControlService', () => ({}));
jest.mock('../../src/services/business/BudgetAnalysisService', () => ({}));
jest.mock('../../src/services/business/EightDNcpLinkService', () => ({
  EightDNcpLinkService: {
    prepareUpdate: jest.fn(async () => ({ changed: false })),
    prepareCreate: jest.fn(),
    markCreated: jest.fn(),
    markCompleted: jest.fn(),
    closeLinkedNcp: jest.fn(),
  },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generate8DReportCode: jest.fn() },
}));
jest.mock('../../src/utils/userHelper', () => ({
  getCurrentUserName: jest.fn(async () => '审核员'),
}));
jest.mock('../../src/services/PermissionService', () => ({
  getUserPermissions: jest.fn(),
  isAdmin: jest.fn(async () => false),
}));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken(req, _res, next) {
    req.user = { id: 1, username: 'audit' };
    next();
  },
}));
jest.mock('../../src/middleware/rateLimiter', () => ({
  aiLimiter: jest.fn((_req, _res, next) => next()),
}));

const { pool } = require('../../src/config/db');
const budgetModel = require('../../src/models/budget');
const budgetController = require('../../src/controllers/business/finance/budgetController');
const eightD = require('../../src/controllers/business/quality/eightDReportController');
const PermissionService = require('../../src/services/PermissionService');
const { CodeGenerators } = require('../../src/utils/codeGenerator');
const express = require('express');
const request = require('supertest');
const routes = require('../../src/routes/business/eightDReportRoutes');
const app = express();
app.use(express.json());
app.use('/8d', routes);
const storedDraft = () => ({
  id: 1,
  report_no: '8D-AUDIT',
  title: '脚踏开关裂纹整改',
  status: 'draft',
  current_phase: 'draft',
  d1_team_leader: '张三',
  d1_team_members: '["李四"]',
  d2_problem_description: '客户反馈外壳裂纹，需要整改。',
  d3_containment_actions: '["隔离批次","暂停发货"]',
  d4_root_cause: '',
  d5_corrective_actions: '[]',
  d6_implementation_results: '',
  d6_verification_method: '',
  d6_verification_result: 'pending',
  d7_preventive_actions: '[]',
  d8_summary: '',
  phase1_approved_by: null,
  phase1_approved_at: null,
  phase2_approved_by: null,
  phase2_approved_at: null,
});
let committed;
let pending;
let connection;
let logFailure;
let logs;
const http = (body = {}) => {
  const req = { params: { id: String(committed.id) }, body, user: { id: 1 } };
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  res.json.mockImplementation((value) => {
    res.body = value;
    return res;
  });
  return { req, res };
};
const invoke = async (method, body = {}) => {
  const { req, res } = http(body);
  await eightD[method](req, res);
  return res;
};
const set = (extra) => {
  Object.assign(committed, extra);
  pending = structuredClone(committed);
};
const correction = {
  d4RootCause: '工装磨损，点检标准未落实量化复核。',
  d5CorrectiveActions: ['更换工装并复核首件'],
  d6ImplementationResults: '已完成三个批次的复核记录。',
  d6VerificationMethod: '复核尺寸和装配功能。',
  d6VerificationResult: 'pass',
  d7PreventiveActions: ['同类工装横向排查'],
};
beforeEach(() => {
  jest.clearAllMocks();
  committed = storedDraft();
  pending = structuredClone(committed);
  logs = [];
  logFailure = false;
  connection = {
    beginTransaction: jest.fn(async () => {
      pending = structuredClone(committed);
    }),
    commit: jest.fn(async () => {
      committed = structuredClone(pending);
    }),
    rollback: jest.fn(async () => {
      pending = structuredClone(committed);
    }),
    release: jest.fn(),
    query: jest.fn(async (sql, values = []) => {
      if (sql.startsWith('SELECT ')) return [[structuredClone(pending)]];
      if (sql.startsWith('INSERT INTO eight_d_logs')) {
        if (logFailure) throw new Error('fixture audit-log write failed');
        logs.push(values);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('INSERT INTO eight_d_reports')) {
        const columns = sql
          .match(/\((.*?)\) VALUES/)[1]
          .split(',')
          .map((column) => column.trim());
        pending = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
        pending.id = 123;
        return [{ insertId: 123, affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE eight_d_reports SET ')) {
        const assignments = sql
          .match(/SET ([\s\S]*?) WHERE/)[1]
          .split(',')
          .map((value) => value.trim());
        let index = 0;
        for (const assignment of assignments) {
          const [field, value] = assignment.split(' = ');
          pending[field] = value === '?' ? values[index++] : '2026-11-06 12:00:00';
        }
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected workflow fixture SQL: ${sql}`);
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
  CodeGenerators.generate8DReportCode.mockResolvedValue('8D-NEW-AUDIT');
  budgetModel.getBudgetById.mockResolvedValue({ status: 1 });
  budgetModel.updateBudgetStatus.mockResolvedValue(true);
});

test.each(['false', 'true', 0, 1, null, undefined, {}, []])(
  'budget approval %j requires an actual boolean before state changes',
  async (approved) => {
    const { req, res } = http({ approved });
    await budgetController.approveBudget(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.body.errorCode).toBe('VALIDATION_ERROR');
    expect(budgetModel.updateBudgetStatus).not.toHaveBeenCalled();
  }
);

test.each([true, false])(
  'budget boolean %j keeps the existing approved/rejected workflow',
  async (approved) => {
    const { req, res } = http({ approved });
    await budgetController.approveBudget(req, res);
    expect(res.body.success).toBe(true);
    expect(budgetModel.updateBudgetStatus).toHaveBeenCalledWith(
      '1',
      approved ? 2 : 0,
      expect.objectContaining({ approval_status: approved ? '已通过' : '已驳回' })
    );
  }
);

test.each(['false', 'true', 0, 1, null, undefined, {}, []])(
  '8D approval %j is rejected before mutation or review log',
  async (approved) => {
    set({ status: 'review', current_phase: 'd1_d3' });
    const res = await invoke('reviewReport', { approved });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(committed).toMatchObject({ status: 'review', current_phase: 'd1_d3' });
    expect(connection.commit).not.toHaveBeenCalled();
  }
);

test('8D update permission alone cannot approve, while its independent approve permission can', async () => {
  set({ status: 'review', current_phase: 'd1_d3' });
  PermissionService.getUserPermissions.mockResolvedValue(['quality:8d:update']);
  expect((await request(app).post('/8d/1/review').send({ approved: true })).status).toBe(403);
  expect(pool.getConnection).not.toHaveBeenCalled();
  PermissionService.getUserPermissions.mockResolvedValue(['quality:8d:approve']);
  const response = await request(app).post('/8d/1/review').send({ approved: true });
  expect(response.status).toBe(200);
  expect(committed.current_phase).toBe('d4_d7');
});

test('full 8D pass flow keeps both manual reviews, pending evidence, SoD separation and audit logs', async () => {
  const { getCurrentUserName } = require('../../src/utils/userHelper');
  getCurrentUserName.mockResolvedValueOnce('制单人');
  expect(
    (
      await invoke('createReport', {
        title: committed.title,
        d1TeamLeader: committed.d1_team_leader,
        d1TeamMembers: ['李四'],
        d2ProblemDescription: committed.d2_problem_description,
        d3ContainmentActions: ['隔离批次', '暂停发货'],
      })
    ).body.success
  ).toBe(true);
  expect(committed).toMatchObject({
    id: 123,
    status: 'draft',
    current_phase: 'draft',
    d6_verification_result: 'pending',
    created_by: '制单人',
  });
  getCurrentUserName.mockResolvedValueOnce('制单人');
  expect((await invoke('submitReview')).body.success).toBe(true);
  expect(committed).toMatchObject({ status: 'review', current_phase: 'd1_d3' });
  expect((await invoke('reviewReport', { approved: true })).body.success).toBe(true);
  expect(committed.current_phase).toBe('d4_d7');
  expect((await invoke('submitPhase2Review')).body.success).toBe(false);
  expect(
    (await invoke('updateReport', { ...correction, d6VerificationResult: 'pass' })).body.success
  ).toBe(true);
  expect((await invoke('submitPhase2Review')).body.success).toBe(true);
  expect((await invoke('reviewReport', { approved: true })).body.success).toBe(true);
  expect(committed.current_phase).toBe('d8');
  expect(
    (await invoke('updateReport', { d8Summary: '已完成原因分析与措施跟踪，继续监测质量。' })).body
      .success
  ).toBe(true);
  expect((await invoke('completeReport')).body.success).toBe(true);
  expect((await invoke('closeReport')).body.success).toBe(true);
  expect(committed).toMatchObject({
    status: 'closed',
    current_phase: 'closed',
    phase1_approved_by: '审核员',
    phase2_approved_by: '审核员',
  });
  expect(logs.map((values) => values[1])).toEqual([
    'create',
    'submit_review',
    'review_approve',
    'update',
    'submit_phase2_review',
    'review_approve',
    'update',
    'complete',
    'close',
  ]);
});

test.each(['mystery', 'draft', 'd8', 'completed'])(
  'review phase %s cannot bypass the two existing review stages',
  async (phase) => {
    set({ status: 'review', current_phase: phase });
    const res = await invoke('reviewReport', { approved: true });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(committed.status).toBe('review');
    expect(connection.commit).not.toHaveBeenCalled();
  }
);

test.each([
  { title: '  ' },
  { d1_team_leader: ' ' },
  { d2_problem_description: ' ' },
  { d3_containment_actions: [{}] },
  { d3_containment_actions: [42] },
  { d3_containment_actions: ['有效措施', ' '] },
])('initial review rejects empty text and invalid measure structure %j', async (values) => {
  set(values);
  const res = await invoke('submitReview');
  expect(res.status).toHaveBeenCalledWith(400);
  expect(committed.status).toBe('draft');
});

test.each(['unknown', 'passed', true, 42])(
  'D6 verification enum %j cannot be saved as a business fact',
  async (value) => {
    set({ status: 'in_progress', current_phase: 'd4_d7' });
    const res = await invoke('updateReport', { d6VerificationResult: value });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(committed.d6_verification_result).toBe('pending');
  }
);

test.each(['pending', 'unknown'])(
  'D6 verification %s cannot enter the second review',
  async (value) => {
    set({
      status: 'in_progress',
      current_phase: 'd4_d7',
      phase1_approved_by: '审核员',
      phase1_approved_at: '2026-11-05',
      d4_root_cause: correction.d4RootCause,
      d5_corrective_actions: JSON.stringify(correction.d5CorrectiveActions),
      d6_implementation_results: correction.d6ImplementationResults,
      d6_verification_method: correction.d6VerificationMethod,
      d6_verification_result: value,
      d7_preventive_actions: JSON.stringify(correction.d7PreventiveActions),
    });
    const res = await invoke('submitPhase2Review');
    expect(res.status).toHaveBeenCalledWith(400);
    expect(committed.status).toBe('in_progress');
  }
);

test('D6 fail verification result can be saved as draft progress but is blocked from entering close review', async () => {
  set({
    status: 'in_progress',
    current_phase: 'd4_d7',
    phase1_approved_by: '审核员',
    phase1_approved_at: '2026-11-05',
  });
  expect(
    (await invoke('updateReport', { ...correction, d6VerificationResult: 'fail' })).body.success
  ).toBe(true);
  const res = await invoke('submitPhase2Review');
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.body.success).toBe(false);
  expect(committed.status).toBe('in_progress');
});

test('8D review blocks self-approval by creator/initiator unless super admin', async () => {
  set({ status: 'review', current_phase: 'd1_d3', created_by: '审核员', initiated_by: '审核员' });
  const denied = await invoke('reviewReport', { approved: true });
  expect(denied.status).toHaveBeenCalledWith(403);
  expect(denied.body.errorCode).toBe('SEPARATION_OF_DUTIES');
  expect(committed.status).toBe('review');

  const { req, res } = http({ approved: true });
  req.userPermissions = ['*'];
  await eightD.reviewReport(req, res);
  expect(res.body.success).toBe(true);
  expect(committed.current_phase).toBe('d4_d7');
});

test('approved D1-D3 content stays protected while unchanged whole-form saves and D4-D7 editing remain valid', async () => {
  set({
    status: 'in_progress',
    current_phase: 'd4_d7',
    phase1_approved_by: '审核员',
    phase1_approved_at: '2026-11-05',
  });
  expect(
    (await invoke('updateReport', { d2ProblemDescription: '改动已审核问题事实' })).status
  ).toHaveBeenCalledWith(400);
  const res = await invoke('updateReport', {
    title: committed.title,
    d1TeamLeader: committed.d1_team_leader,
    d1TeamMembers: ['李四'],
    d2ProblemDescription: committed.d2_problem_description,
    d3ContainmentActions: ['隔离批次', '暂停发货'],
    ...correction,
  });
  expect(res.body.success).toBe(true);
  expect(committed.d4_root_cause).toBe(correction.d4RootCause);
});

test.each([
  { d4RootCause: '' },
  { d6VerificationResult: 'pending' },
  { d6ImplementationResults: '' },
])('approved D4-D7 mutation %j cannot retain a completed review', async (change) => {
  set({
    status: 'in_progress',
    current_phase: 'd8',
    phase2_approved_by: '审核员',
    phase2_approved_at: '2026-11-05',
    d4_root_cause: correction.d4RootCause,
    d6_verification_result: 'pass',
    d6_implementation_results: correction.d6ImplementationResults,
  });
  const res = await invoke('updateReport', change);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(committed.d4_root_cause).toBe(correction.d4RootCause);
  expect(committed.d6_verification_result).toBe('pass');
});

test('completion rechecks all prior chapters and cannot accept a D8-only invalid legacy record', async () => {
  set({ status: 'in_progress', current_phase: 'd8', d8_summary: '总结已有内容。' });
  const res = await invoke('completeReport');
  expect(res.status).toHaveBeenCalledWith(400);
  expect(committed.status).toBe('in_progress');
});

test.each(['updateReport', 'submitReview', 'reviewReport'])(
  'audit-log failure rolls back %s and never commits its state change',
  async (method) => {
    if (method === 'reviewReport') set({ status: 'review', current_phase: 'd1_d3' });
    const before = structuredClone(committed);
    logFailure = true;
    const res = await invoke(
      method,
      method === 'updateReport' ? { title: '修改报告标题' } : { approved: true }
    );
    expect(res.status).toHaveBeenCalledWith(500);
    expect(committed).toEqual(before);
    expect(connection.rollback).toHaveBeenCalled();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  }
);

test('empty optional dates become SQL NULL when a draft is edited', async () => {
  const res = await invoke('updateReport', {
    d2OccurrenceDate: '',
    d3EffectiveDate: '',
    d5TargetDate: '',
    targetCloseDate: '',
  });
  expect(res.body.success).toBe(true);
  expect(committed).toMatchObject({
    d2_occurrence_date: null,
    d3_effective_date: null,
    d5_target_date: null,
    target_close_date: null,
  });
});

test.each(['2026-02-30', '2026-13-01', 'today', 42])(
  'invalid optional occurrence date %j cannot reach a business write',
  async (value) => {
    const res = await invoke('updateReport', { d2OccurrenceDate: value });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(connection.commit).not.toHaveBeenCalled();
  }
);

test('problem descriptions starting with an ISO timestamp remain text rather than being converted to a Date', async () => {
  const description = '2026-10-20T08:00:00 客户反馈接触不良，需要调查';
  const res = await invoke('updateReport', { d2ProblemDescription: description });
  expect(res.body.success).toBe(true);
  expect(committed.d2_problem_description).toBe(description);
});

test('approved empty lists and attachments accept semantically unchanged whole-form saves', async () => {
  set({
    status: 'in_progress',
    current_phase: 'd4_d7',
    d1_team_members: null,
    d3_attachments: null,
    phase1_approved_by: '审核员',
    phase1_approved_at: '2026-11-05',
  });
  const res = await invoke('updateReport', { d1TeamMembers: [], d3Attachments: [], ...correction });
  expect(res.body.success).toBe(true);
});

test('8D creation generates its number using the same transaction and keeps its business review pending', async () => {
  const res = await invoke('createReport', {
    title: 'AI辅助质量整改草稿',
    d2OccurrenceDate: '2026-10-20',
  });
  expect(res.body.success).toBe(true);
  expect(CodeGenerators.generate8DReportCode).toHaveBeenCalledWith(connection);
  expect(committed).toMatchObject({
    id: 123,
    report_no: '8D-NEW-AUDIT',
    status: 'draft',
    current_phase: 'draft',
    d2_occurrence_date: '2026-10-20',
    d6_verification_result: 'pending',
  });
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('8D creation rolls back its new report when the required audit log fails', async () => {
  const before = structuredClone(committed);
  logFailure = true;
  const res = await invoke('createReport', { title: 'AI辅助质量整改草稿' });
  expect(res.status).toHaveBeenCalledWith(500);
  expect(committed).toEqual(before);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalled();
});
