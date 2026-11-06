jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/business/EightDNcpLinkService', () => ({ EightDNcpLinkService: {} }));
jest.mock('../../src/utils/userHelper', () => ({
  getCurrentUserName: jest.fn(async () => '测试人员'),
}));

const AI = require('../../src/services/business/EightDAIService');
const controller = require('../../src/controllers/business/quality/eightDReportController');
const { pool } = require('../../src/config/db');
const { EventEmitter } = require('node:events');
const teamDirectory = [
  { dept_name: '品质部', manager_name: '张三', manager_id: 11 },
  { dept_name: '技术部', manager_name: '李四', manager_id: 12 },
  { dept_name: '生产部', manager_name: '王五', manager_id: 13 },
  { dept_name: '采购部', manager_name: '赵六', manager_id: 14 },
];
const draft = (extra = {}) => ({
  title: '质量问题纠正预防措施报告',
  d1_team_leader: '张三',
  d1_team_members: ['李四', '王五', '赵六'],
  d2_problem_description: '依据客户反馈追踪缺陷，发生日期、数量和原因保留业务事实。',
  d3_containment_actions: ['隔离受影响批次', '暂停该批发货', '通知客户排查'],
  d4_root_cause: '结合现场记录逐步验证潜在原因，避免将分析假设当作验证结果。',
  d4_analysis_method: '5why',
  d4_contributing_factors: ['工装磨损风险', '检验标准待复核'],
  d5_corrective_actions: ['技术部复核工装与参数'],
  d5_target_date_days: 14,
  d6_verification_method: '纠正措施实施后进行连续批次检验，待验证。',
  d6_implementation_results: '虚构100%完成证据',
  d6_verification_result: 'pass',
  d7_preventive_actions: ['对同类产品和工序展开排查'],
  d7_standardization: '修订检验与工装点检标准',
  d8_summary: '按计划整改并跟踪验证。',
  d8_lessons_learned: '将实际检验依据用于持续改进。',
  ...extra,
});
const params = { problemDescription: '客户反馈脚踏开关外壳破裂，请追踪质量整改。', teamDirectory };
let model;
beforeEach(() => {
  jest.clearAllMocks();
  model = jest
    .spyOn(AI, 'callAI')
    .mockResolvedValue({ content: JSON.stringify(draft()), usage: {}, model: 'offline' });
  jest.spyOn(AI, '_getToday').mockReturnValue('2026-11-06');
});

test.each([
  ['脚踏开关外壳裂纹', '2026-10-20'],
  ['温控器输出不动作', '2026-10-21'],
  ['按钮开关触点阻值异常', '2026-10-22'],
  ['行程开关尺寸超差', '2026-10-23'],
  ['成品印刷内容错误', '2026-10-24'],
  ['零部件镀层氧化', '2026-10-25'],
])(
  '%s draft uses the actual roster, occurrence fact and pending verification',
  async (problem, date) => {
    const result = await AI.generateFullReport({
      ...params,
      problemDescription: `客户反馈${problem}，请分析整改方案。`,
      occurrenceDate: date,
    });
    expect(result.data).toMatchObject({
      d1_team_leader: '张三',
      d1_team_members: ['李四', '王五', '赵六'],
      d2_occurrence_date: date,
      d6_implementation_results: '',
      d6_verification_result: 'pending',
    });
  }
);

test.each([{ d1_team_leader: '模型虚构张总' }, { d1_team_members: ['李四', '虚构品质主管'] }])(
  'unknown team person %j is rejected before filling a business report',
  async (extra) => {
    model.mockResolvedValueOnce({
      content: JSON.stringify(draft(extra)),
      usage: {},
      model: 'offline',
    });
    await expect(AI.generateFullReport(params)).rejects.toMatchObject({
      errorCode: 'INVALID_AI_RESULT',
      httpStatus: 502,
    });
  }
);

test('known team names are normalized and deduplicated without creating employees', async () => {
  model.mockResolvedValueOnce({
    content: JSON.stringify(
      draft({
        d1_team_leader: '张三（品质部）',
        d1_team_members: ['技术部负责人：李四', ' 王五 ', '李四', '张三'],
      })
    ),
    usage: {},
    model: 'offline',
  });
  const result = await AI.generateFullReport(params);
  expect(result.data.d1_team_leader).toBe('张三');
  expect(result.data.d1_team_members).toEqual(['李四', '王五']);
});

test('an empty authoritative directory keeps D1 unassigned and exposes a factual warning', async () => {
  const result = await AI.generateFullReport({ ...params, teamDirectory: [] });
  expect(result.data.d1_team_leader).toBe('');
  expect(result.data.d1_team_members).toEqual([]);
  expect(result.warnings).toEqual([
    expect.stringContaining('负责人名单'),
    expect.stringContaining('根因'),
    expect.stringContaining('尚未实施'),
  ]);
});

test('the existing string roster contract still validates real names', async () => {
  const { teamDirectory: _unused, ...input } = params;
  const result = await AI.generateFullReport({
    ...input,
    usersListStr: teamDirectory
      .map((person) => `${person.dept_name}负责人：${person.manager_name}`)
      .join('\n'),
  });
  expect(result.data.d1_team_leader).toBe('张三');
});

test('comment and trailing-comma repair preserves URLs, literal comment text and string punctuation', () => {
  const value =
    '{\n // model comment\n "url": "https://quality.example.test/report/123",\n "note": "do not remove /* text */ or // content,}",\n "items": ["https://example.test/a,b",],\n}';
  expect(AI.extractJSON(value)).toEqual({
    url: 'https://quality.example.test/report/123',
    note: 'do not remove /* text */ or // content,}',
    items: ['https://example.test/a,b'],
  });
});

test('malformed JSON fails with INVALID_AI_RESULT and does not log the original report payload', async () => {
  const { logger } = require('../../src/utils/logger');
  model.mockResolvedValueOnce({
    content: '{ "confidential": "customer-fact", "unfinished":',
    usage: {},
    model: 'offline',
  });
  await expect(AI.generateFullReport(params)).rejects.toMatchObject({
    errorCode: 'INVALID_AI_RESULT',
    httpStatus: 502,
  });
  expect(JSON.stringify(logger.error.mock.calls)).not.toContain('customer-fact');
});

test.each([-1, NaN, {}, 'abc'])(
  'invalid affected quantity %j fails before provider generation',
  async (quantityAffected) => {
    await expect(AI.generateFullReport({ ...params, quantityAffected })).rejects.toMatchObject({
      errorCode: 'VALIDATION_ERROR',
      httpStatus: 400,
    });
    expect(model).not.toHaveBeenCalled();
  }
);

test('AI controller forwards an authoritative active-employee directory', async () => {
  pool.query.mockResolvedValueOnce([teamDirectory]);
  const generation = jest
    .spyOn(AI, 'generateFullReport')
    .mockResolvedValueOnce({ success: true, data: draft() });
  const req = new EventEmitter();
  req.body = { problemDescription: params.problemDescription };
  req.headers = {};
  const res = new EventEmitter();
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  await controller.aiAnalyze(req, res);
  expect(pool.query.mock.calls[0][0]).toContain('u.id as manager_id');
  expect(pool.query.mock.calls[0][0]).toContain("COALESCE(u.employee_status, 'active') = 'active'");
  expect(generation).toHaveBeenCalledWith(
    expect.objectContaining({ teamDirectory }),
    expect.any(Object)
  );
});

test('actual roster SQL excludes disabled departments, disabled users, resigned staff and empty names', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE departments(id INTEGER, name TEXT, manager_id INTEGER, status INTEGER);
    CREATE TABLE users(id INTEGER, real_name TEXT, status INTEGER, employee_status TEXT);
    INSERT INTO departments VALUES(1,'品质部',11,1),(2,'技术部',12,1),(3,'生产部',13,1),(4,'采购部',14,1),(5,'仓储部',15,0);
    INSERT INTO users VALUES(11,'张三',1,'active'),(12,'李四',0,'active'),(13,'王五',1,'resigned'),(14,'  ',1,'active'),(15,'赵六',1,'active');
  `);
  pool.query.mockImplementationOnce(async (sql) => [fixture.prepare(sql).all()]);
  const generation = jest
    .spyOn(AI, 'generateFullReport')
    .mockResolvedValueOnce({ success: true, data: draft() });
  const req = new EventEmitter();
  req.body = { problemDescription: params.problemDescription };
  req.headers = {};
  const res = new EventEmitter();
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  try {
    await controller.aiAnalyze(req, res);
    expect(generation.mock.calls[0][0].teamDirectory).toEqual([
      { dept_name: '品质部', manager_id: 11, manager_name: '张三' },
    ]);
  } finally {
    fixture.close();
  }
});
