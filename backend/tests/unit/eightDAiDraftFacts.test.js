jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));

const AI = require('../../src/services/business/EightDAIService');
const directory = [
  { dept_name: '品质部', manager_name: '周敏', manager_id: 310 },
  { dept_name: '技术部', manager_name: '陈工', manager_id: 311 },
  { dept_name: '生产部', manager_name: '刘成', manager_id: 312 },
  { dept_name: '采购部', manager_name: '郑采', manager_id: 313 },
];
const input = {
  problemDescription: '客户于2026-10-21反馈KTC-50温控器5件输出不动作，批次及实测条件未提供。',
  materialName: 'KTC-50 温控器',
  quantityAffected: 5,
  teamDirectory: directory,
};
const draft = (extra = {}) => ({
  title: 'KTC-50温控器输出不动作纠正预防措施草稿',
  d1_team_leader: '周敏',
  d1_team_members: ['陈工', '刘成', '郑采'],
  d2_problem_description:
    '客户反馈仪表显示正常但报警灯响应，2026-10-01有100件不良品，发现人为电气工程师。',
  d2_defect_type: '输出异常',
  d2_occurrence_date: '2026-10-01',
  d3_containment_actions: ['建议隔离相关批次', '建议暂停可疑批次放行', '建议核实客户库存范围'],
  d4_root_cause: '候选原因包括输出回路接触问题，需实物检查后逐项验证。',
  d4_analysis_method: '5why',
  d4_contributing_factors: ['工装状态待复核', '检验条件待核实'],
  d5_corrective_actions: [
    '技术部按现行产品工艺规范制定验证方案',
    '生产部核对过程记录',
    '品质部复核放行标准',
  ],
  d5_target_date_days: 14,
  d6_verification_method: '待实施后依据现行产品验收规范开展连续三批验证，抽样方案需技术部核准。',
  d6_implementation_results: '已全部验证通过',
  d6_verification_result: 'pass',
  d7_preventive_actions: ['建议对同类产品进行横向排查'],
  d7_standardization: '建议核实并修订现行作业指导书、控制计划及FMEA。',
  // Captured real-model failure: a draft must never become an invented close-out report.
  d8_summary: '经跨部门联合调查，确认虚焊原因。公司已第一时间执行全检隔离并彻底消除了隐患。',
  d8_lessons_learned: '拟在验证实际根因后复盘技术移交和检验流程。',
  ...extra,
});
let completion;
beforeEach(() => {
  jest.clearAllMocks();
  completion = jest
    .spyOn(AI, 'callAI')
    .mockResolvedValue({
      content: JSON.stringify(draft()),
      usage: {},
      model: 'offline-draft-facts',
    });
});

test('D2 retains supplied problem facts and does not turn model guesses into observations', async () => {
  const result = await AI.generateFullReport(input);
  expect(result.data.d2_problem_description).toContain(input.problemDescription);
  expect(result.data.d2_problem_description).toContain('5 件');
  expect(result.data.d2_problem_description).not.toMatch(/2026-10-01|100件|报警灯响应|电气工程师/);
  expect(result.data.d2_occurrence_date).toBe('2026-10-21');
});

test('D8 uses actual draft status instead of model claims that investigation and actions are complete', async () => {
  const result = await AI.generateFullReport(input);
  expect(result.data.d8_summary).toContain(input.problemDescription);
  expect(result.data.d8_summary).toMatch(/待核实草稿/);
  expect(result.data.d8_summary).toMatch(/尚未实施/);
  expect(result.data.d8_summary).not.toMatch(/联合调查|确认虚焊|已第一时间执行|彻底消除/);
  expect(result.data).toMatchObject({
    d6_implementation_results: '',
    d6_verification_result: 'pending',
  });
});

test('root cause and contributing factors remain visibly unverified proposals', async () => {
  const result = await AI.generateFullReport(input);
  expect(result.data.d4_root_cause).toMatch(/^待核实假设/);
  expect(
    result.data.d4_contributing_factors.every((value) => value.startsWith('待核实因素：'))
  ).toBe(true);
  expect(result.warnings).toEqual(
    expect.arrayContaining([expect.stringContaining('根因'), expect.stringContaining('尚未实施')])
  );
  expect(result.data.d3_containment_actions).toEqual(draft().d3_containment_actions);
});

test.each([
  { d3_containment_actions: ['公司已第一时间执行全检隔离'] },
  { d4_root_cause: '经联合调查，确认驱动回路虚焊。' },
  { d5_corrective_actions: ['已经完成设备整改'] },
  { d7_preventive_actions: ['已通知所有客户并完成标准修订'] },
])(
  'invented completion in an operational section %j is rejected before form fill',
  async (extra) => {
    completion.mockResolvedValueOnce({
      content: JSON.stringify(draft(extra)),
      usage: {},
      model: 'offline-draft-facts',
    });
    await expect(AI.generateFullReport(input)).rejects.toMatchObject({
      errorCode: 'INVALID_AI_RESULT',
      httpStatus: 502,
    });
    expect(completion).toHaveBeenCalledTimes(1);
  }
);

test.each([
  '尚未经调查确认，候选原因须逐项验证。',
  '拟经后续检测确认是否符合现行标准。',
  '待经抽样复测确认后才能评估措施效果。',
  '未实施验证，不得宣称已经完成整改。',
  '验证计划尚未执行，不能写成“已验证通过”。',
  'The measures are not already implemented; verification remains pending.',
])('an explicit negation or planned verification is not a completed draft claim: %s', async (text) => {
  completion.mockResolvedValueOnce({ content: JSON.stringify(draft({ d6_verification_method: text })), usage: {}, model: 'draft-negation-regression' });
  const result = await AI.generateFullReport(input);
  expect(result.data.d6_verification_method).toBe(text);
  expect(result.data.d6_verification_result).toBe('pending');
});

test.each([
  '未经调查确认，已经完成整改。',
  '不得宣称已经完成整改。实际上已经完成设备改造。',
  '经实物检测验证，确认产品问题已排除。',
])('a negated phrase cannot hide a separate invented completed action: %s', async (text) => {
  completion.mockResolvedValueOnce({ content: JSON.stringify(draft({ d5_corrective_actions: [text] })), usage: {}, model: 'draft-negation-regression' });
  await expect(AI.generateFullReport(input)).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test.each(['将峰值焊接温度由235℃调整至245±3℃', '调整夹具间隙到0.5mm', '按1.5MPa设置压力'])(
  'unknown engineering setting %s cannot be inserted by the model',
  async (setting) => {
    completion.mockResolvedValueOnce({
      content: JSON.stringify(draft({ d5_corrective_actions: [setting] })),
      usage: {},
      model: 'offline-draft-facts',
    });
    await expect(AI.generateFullReport(input)).rejects.toMatchObject({
      errorCode: 'INVALID_AI_RESULT',
      httpStatus: 502,
    });
  }
);

test('explicitly supplied engineering settings remain available for a proposed check', async () => {
  completion.mockResolvedValueOnce({
    content: JSON.stringify(
      draft({ d5_corrective_actions: ['建议按现行235℃工艺上限复核记录，参数变更需技术核准。'] })
    ),
    usage: {},
    model: 'offline-draft-facts',
  });
  const result = await AI.generateFullReport({
    ...input,
    problemDescription: input.problemDescription + '现行工艺上限235°C。',
  });
  expect(result.data.d5_corrective_actions[0]).toContain('235℃');
});

test('invented controlled-document IDs are rejected while supplied IDs and public standards remain usable', async () => {
  completion.mockResolvedValueOnce({
    content: JSON.stringify(draft({ d7_standardization: '修订WI-TEC-SMT-045及CP-KTC50-001。' })),
    usage: {},
    model: 'offline-draft-facts',
  });
  await expect(AI.generateFullReport(input)).rejects.toMatchObject({
    errorCode: 'INVALID_AI_RESULT',
  });
  completion.mockResolvedValueOnce({
    content: JSON.stringify(
      draft({ d7_standardization: '建议复核原WI-TEC-SMT-045，并参考IPC-A-610检查已有验收标准。' })
    ),
    usage: {},
    model: 'offline-draft-facts',
  });
  const result = await AI.generateFullReport({
    ...input,
    problemDescription: input.problemDescription + '现行文件WI-TEC-SMT-045。',
  });
  expect(result.data.d7_standardization).toContain('WI-TEC-SMT-045');
  expect(result.data.d7_standardization).toContain('IPC-A-610');
});

test('a document prefix is not accepted as a supplied document identity', async () => {
  completion.mockResolvedValueOnce({
    content: JSON.stringify(draft({ d7_standardization: '建议修订WI-TEC-SMT-045。' })),
    usage: {},
    model: 'offline-draft-facts',
  });
  await expect(
    AI.generateFullReport({
      ...input,
      problemDescription: input.problemDescription + '现行文件WI-TEC-SMT-0450。',
    })
  ).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test('a supplied tolerance does not authorize an invented nominal setting', async () => {
  completion.mockResolvedValueOnce({
    content: JSON.stringify(draft({ d5_corrective_actions: ['建议调整到245±3℃。'] })),
    usage: {},
    model: 'offline-draft-facts',
  });
  await expect(
    AI.generateFullReport({
      ...input,
      problemDescription: input.problemDescription + '允许温度偏差3℃。',
    })
  ).rejects.toMatchObject({ errorCode: 'INVALID_AI_RESULT' });
});

test.each([0, '0', 20, '20'])(
  'known quantity %j is preserved and unknown date stays unknown',
  async (quantityAffected) => {
    const result = await AI.generateFullReport({
      ...input,
      quantityAffected,
      problemDescription: '客户反馈零部件镀层氧化，日期未知，批次尚待确认。',
    });
    expect(result.data.d2_problem_description).toContain(Number(quantityAffected) + ' 件');
    expect(result.data.d2_problem_description).not.toContain('2026-10-01');
    expect(result.data.d2_occurrence_date).toBe('');
  }
);

test('actual generation prompts identify the draft, unknown facts and engineering approvals', async () => {
  await AI.generateFullReport(input);
  const text = completion.mock.calls[0].slice(0, 2).join('\n');
  expect(text).toContain('待核实草稿');
  expect(text).toContain('待验证假设');
  expect(text).toContain('不得编造工艺参数');
  expect(text).not.toContain('此报告将直接呈送');
});
