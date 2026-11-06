jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));

const AI = require('../../src/services/business/EightDAIService');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const fields = () => ({
  title: '外壳裂纹整改报告',
  d1_team_leader: '张三',
  d1_team_members: ['李四'],
  d2_problem_description: '客户发现外壳裂纹，影响数量与发生日期以客户反馈为准',
  d2_defect_type: '裂纹',
  d2_occurrence_date: '2026-11-05',
  d3_containment_actions: ['隔离该批产品', '暂停该批发货', '通知客户排查'],
  d4_root_cause: '工装磨损引发应力集中，点检标准缺少磨损量化复核，根因待现场验证',
  d4_analysis_method: '5why',
  d4_contributing_factors: ['工装磨损', '点检复核缺失'],
  d5_corrective_actions: ['更换工装并复核首件'],
  d5_target_date_days: 14,
  d6_verification_method: '整改后抽样检验并评估连续批次，待实施验证',
  d6_implementation_results: '模型虚构已完成100%验证',
  d6_verification_result: 'passed',
  d7_preventive_actions: ['同类工装横向排查'],
  d7_standardization: '修订工装点检标准',
  d8_summary: '按计划整改并跟踪验证，形成闭环',
  d8_lessons_learned: '定期复核工装磨损和点检记录',
});
const params = { problemDescription: '客户发现外壳存在裂纹，需要质量部门跟踪整改' };
let model;
beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(AI, '_getToday').mockReturnValue('2026-11-05');
  model = jest
    .spyOn(AI, 'callAI')
    .mockResolvedValue({ content: JSON.stringify(fields()), usage: {}, model: 'fixture-model' });
});

test.each([
  null,
  [],
  {},
  { d2_problem_description: params.problemDescription },
  { ...fields(), d3_containment_actions: [] },
  { ...fields(), d4_root_cause: ' ' },
  { ...fields(), d5_corrective_actions: [''] },
  { ...fields(), d6_verification_method: [] },
  { ...fields(), d7_preventive_actions: ['有效措施', 42] },
  { ...fields(), d8_summary: '' },
  { ...fields(), d1_team_members: ['张三', {}] },
  { ...fields(), title: [] },
  { ...fields(), d5_target_date_days: -14 },
])(
  'F5 empty or incomplete report %j is rejected instead of being successful through D2 fallback',
  async (data) => {
    model.mockResolvedValueOnce({
      content: JSON.stringify(data),
      usage: {},
      model: 'fixture-model',
    });
    await expect(AI.generateFullReport(params)).rejects.toMatchObject({
      errorCode: 'INVALID_AI_RESULT',
      httpStatus: 502,
    });
  }
);

test('F5 a complete validated draft keeps D6 pending and preserves the actual camelCase response contract', async () => {
  const result = await AI.generateFullReport(params);
  let body;
  ResponseHandler.success(
    {
      status() {
        return this;
      },
      json(value) {
        body = value;
      },
    },
    result
  );
  expect(result.success).toBe(true);
  expect(result.data).toMatchObject({
    d3_containment_actions: fields().d3_containment_actions,
    d4_root_cause: `待核实假设（须根据现场记录和实物逐项验证）：\n${fields().d4_root_cause}`,
    d5_corrective_actions: fields().d5_corrective_actions,
    d6_implementation_results: '',
    d6_verification_result: 'pending',
  });
  expect(result.data.d2_problem_description).toContain(params.problemDescription);
  expect(body.data.data).toMatchObject({
    d2ProblemDescription: result.data.d2_problem_description,
    d3ContainmentActions: fields().d3_containment_actions,
    d6ImplementationResults: '',
    d6VerificationResult: 'pending',
  });
  expect(Object.keys(body.data.data).some((key) => key.includes('_'))).toBe(false);
});

test('F5 camelCase model fields are normalized before report validation', async () => {
  const camel = {};
  for (const [key, value] of Object.entries(fields()))
    camel[key.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase())] = value;
  model.mockResolvedValueOnce({
    content: JSON.stringify(camel),
    usage: {},
    model: 'fixture-model',
  });
  const result = await AI.generateFullReport(params);
  expect(result.data.d4_root_cause).toBe(
    `待核实假设（须根据现场记录和实物逐项验证）：\n${fields().d4_root_cause}`
  );
});

test('F6 the supplied occurrence date wins over the generation date and a conflicting model date', async () => {
  const result = await AI.generateFullReport({ ...params, occurrenceDate: '2026-10-20' });
  expect(result.data.d2_occurrence_date).toBe('2026-10-20');
  expect(result.generated_at).toEqual(expect.any(String));
  expect(model.mock.calls[0][0]).toContain('问题发生日期：2026-10-20');
  expect(model.mock.calls[0][1]).toContain('【问题发生日期】2026-10-20');
  expect(model.mock.calls[0][0]).not.toContain('D2问题描述中所有日期必须使用');
});

test.each([
  '2026-10-20客户发现外壳裂纹',
  '2026年10月20日客户发现外壳裂纹',
  '2026/10/20客户发现外壳裂纹',
])(
  'F6 one unambiguous date in the problem description is a known fact: %s',
  async (description) => {
    const result = await AI.generateFullReport({ problemDescription: description });
    expect(result.data.d2_occurrence_date).toBe('2026-10-20');
  }
);

test('F6 unknown occurrence dates stay blank even when the model supplies today', async () => {
  const result = await AI.generateFullReport(params);
  expect(result.data.d2_occurrence_date).toBe('');
  expect(model.mock.calls[0][1]).toContain('未知，发生日期留空');
});

test('F6 multiple business dates are not guessed as an occurrence date', async () => {
  const result = await AI.generateFullReport({
    problemDescription: '2026-10-20生产，2026-10-28收到客户裂纹投诉',
  });
  expect(result.data.d2_occurrence_date).toBe('');
});

test.each(['2026-02-30', '2026-13-01', 'today', 0])(
  'F6 invalid supplied occurrence date %j fails before calling the model',
  async (date) => {
    await expect(AI.generateFullReport({ ...params, occurrenceDate: date })).rejects.toMatchObject({
      errorCode: 'VALIDATION_ERROR',
      httpStatus: 400,
    });
    expect(model).not.toHaveBeenCalled();
  }
);
