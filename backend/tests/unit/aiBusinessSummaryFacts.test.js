const {
  hasBusinessToolProtocol,
  hasConflictingBusinessSummary,
} = require('../../src/services/ai/aiBusinessExecutionFacts');

const cloneResults = [
  {
    tool: 'clone_material_and_bom',
    result: {
      success: true,
      executed: true,
      data: {
        newMaterial: { code: '105224368', specs: 'hrf-hd62yb2w' },
        sourceMaterial: { code: '105224001' },
        bomId: 5124,
        sourceBomId: 4642,
        status: 'draft',
        approvalStatus: 'unapproved',
        items: [{ materialCode: 'TEST_WIRE-01', subBomId: 4401 }],
      },
    },
  },
];

test.each([
  '已创建新编码 105224368，新 BOM 编号 5124 已保存为未审核草稿。',
  '物料编码 **105224368** 已创建，BOM ID：**5124** 尚未审核。',
  '新物料编码 [105224368](/basedata/materials)；新 BOM 编号 [5124](/basedata/boms)。',
  '已保存 BOM 草稿，业务审核后生效。',
  '来源母件 105224001 的 BOM 已审核，新 BOM 5124 未审核。',
  '参考 BOM 4642 已审核，复制的新 BOM 编号 5124 仍为草稿。',
  '历史编码 HISTORICAL-01 已创建，历史 BOM 编号 4000 已审核。新编码 105224368 已创建。',
  '已复制已审核的参考 BOM，新 BOM 保存为草稿。',
  '保留两个已审核的子 BOM 引用，新 BOM 5124 尚未审核。',
  '新 BOM 引用的子 BOM 已审核，新 BOM 本身仍待审核。',
  '子 BOM 编号 4401 已审核，新增 BOM 编号 5124 尚未审核。',
  '新 BOM 草稿不表示已审核。',
  '不得称新 BOM 已审核；实际仅保存草稿。',
  '新 BOM 业务审核后即可直接投产。',
  '來源母件的 BOM 已審核，新 BOM 尚未審核。',
  'New code 105224368 was created. Source BOM 4642 is approved; new BOM 5124 remains unapproved.',
  '已复制 BOM 45 条明细，保留完整数据。',
  '子件物料编码 TEST_WIRE-01 保留原用量。',
  '| 新物料编码 | 新 BOM 编号 | 状态 |\n| --- | --- | --- |\n| 105224368 | 5124 | 未审核草稿 |',
  '| 来源 BOM 编号 | 状态 |\n| --- | --- |\n| 4642 | 已审核 |\n\n新 BOM 5124 未审核。',
])('verified completion, source states and guidance remain natural: %s', (reply) => {
  expect(hasConflictingBusinessSummary(reply, cloneResults)).toBe(false);
});

test.each([
  '已创建新编码 FAKE-999，新 BOM 编号 5124 尚未审核。',
  '新编码 105224001 已创建。',
  '已创建编码 105224001，BOM 5124 已保存为草稿。',
  '物料编码 17430 已创建。',
  '新 BOM 编号 4642 已保存为草稿。',
  'BOM ID 99999 已保存。',
  '新 BOM 5124 已审核生效。',
  '新 BOM 5124 已审批通过。',
  '新 BOM 5124 已投产。',
  '新 BOM 5124 已生效。',
  '新 BOM 5124 可以直接投产。',
  '来源母件的 BOM 已审核，新 BOM 5124 已审核。',
  'Source BOM is approved; new BOM 5124 is approved.',
  '引用子 BOM 的新 BOM 5124 已审核。',
  '引用子 BOM 的新增 BOM 5124 已审核。',
  '已创建采购申请 PR-FAKE-999。',
  '| 新物料编码 | 新 BOM 编号 | 状态 |\n| --- | --- | --- |\n| FAKE-999 | 5124 | 未审核草稿 |',
  '| 新物料编码 | 新 BOM 编号 | 状态 |\n| --- | --- | --- |\n| 105224368 | 99999 | 未审核草稿 |',
  '| 新物料编码 | 新 BOM 编号 | 状态 |\n| --- | --- | --- |\n| 105224001 | 5124 | 未审核草稿 |',
])('explicit current identifiers and approval conflicts are rejected: %s', (reply) => {
  expect(hasConflictingBusinessSummary(reply, cloneResults)).toBe(true);
});

test('standalone material creation cannot be summarized as also creating a BOM', () => {
  const results = [
    {
      tool: 'create_material',
      result: { success: true, executed: true, data: { code: 'PART-01', status: 1 } },
    },
  ];
  expect(hasConflictingBusinessSummary('新编码 PART-01 已创建。', results)).toBe(false);
  expect(
    hasConflictingBusinessSummary('新编码 PART-01 已创建，BOM 编号 999 已保存。', results)
  ).toBe(true);
});

test('a purchase draft permits its actual number and rejects fabricated numbers or approval', () => {
  const results = [
    {
      tool: 'create_purchase_requisition',
      result: {
        success: true,
        executed: true,
        data: { requisitionNumber: 'PR-TEST-01', status: 'draft' },
      },
    },
  ];
  expect(hasConflictingBusinessSummary('采购申请 PR-TEST-01 已创建为草稿。', results)).toBe(false);
  expect(hasConflictingBusinessSummary('申请单号 PR-FAKE-01 已创建。', results)).toBe(true);
  expect(hasConflictingBusinessSummary('采购申请 PR-TEST-01 已提交审核。', results)).toBe(true);
});

test.each([
  '<|DSML|invoke name="clone_material_and_bom">...</|DSML|invoke>',
  '<tool_call>{"name":"clone_material_and_bom"}</tool_call>',
  '{"tool":"clone_material_and_bom","args":{}}',
  '```json\n{"result":"done"}\n```',
])('business summary protocol is rejected before displaying it: %s', (reply) => {
  expect(hasBusinessToolProtocol(reply)).toBe(true);
});

test('natural Markdown is not mistaken for a tool protocol', () => {
  expect(hasBusinessToolProtocol('新编码 **105224368** 已创建，BOM 草稿待审核。')).toBe(false);
  expect(hasBusinessToolProtocol('| 编码 | 状态 |\n| --- | --- |\n| 105224368 | 草稿 |')).toBe(
    false
  );
  expect(hasBusinessToolProtocol('[查看新编码](/basedata/materials)：BOM 草稿待审核。')).toBe(
    false
  );
});

// Full configured-model reply captured in the 2026-11-06 4M diagnostic.
const configured4mSummary = [
  '已为您完成物料建档并复制生成BOM草稿，具体信息如下：',
  '',
  '### 物料档案',
  '- **物料编码**：`105224369`',
  '- **物料名称**：脚踏开关',
  '- **规格型号**：`HRF-HD62YB2-4M YYW`',
  '- **单位**：个',
  '',
  '### BOM 信息',
  '- **参考母件**：`105224014`（HRF-HD62YB2-4M）',
  '- **BOM 编号**：`5125`',
  '- **BOM 版本**：`V1.1`',
  '- **当前状态**：待审核草稿（`draft` / `unapproved`）',
  '- **子件明细**：共复制 47 项子件',
  '  - 主电缆线（`3006001090` 黑色橡胶电缆线）沿用参考母件推导用量，单台用量为 **4.2米**（基数 1，含 0.2 米领料余量）。',
  '',
  '> 注：当前 BOM 处于**待审核草稿**状态，需业务人员在系统审核通过后方可正式生效投产。',
].join('\n');
const configured4mResults = [
  {
    tool: 'clone_material_and_bom',
    result: {
      success: true,
      executed: true,
      type: 'material_cloned',
      data: {
        newMaterial: {
          code: '105224369',
          name: '脚踏开关',
          specs: 'HRF-HD62YB2-4M YYW',
          unit: '个',
        },
        sourceMaterial: { code: '105224014', name: '脚踏开关', specs: 'HRF-HD62YB2-4M' },
        sourceBomId: 4649,
        bomId: 5125,
        version: 'V1.1',
        status: 'draft',
        approvalStatus: 'unapproved',
        detailsCount: 47,
        items: [{ materialCode: '3006001090', quantity: 4.2, baseQuantity: 1, unit: '米' }],
        adjustmentNote: '沿用已审核参考BOM的0.2米领料余量',
      },
    },
  },
];

test('the full configured-model 4M reply preserves its future business review condition', () => {
  expect(hasBusinessToolProtocol(configured4mSummary)).toBe(false);
  expect(hasConflictingBusinessSummary(configured4mSummary, configured4mResults)).toBe(false);
});

test('the executed 4M material cannot be described as 10M in the captured summary', () => {
  const reply = configured4mSummary.replace(
    '- **规格型号**：`HRF-HD62YB2-4M YYW`',
    '- **规格型号**：`HRF-HD62YB2-10M YYW`'
  );
  expect(hasConflictingBusinessSummary(reply, configured4mResults)).toBe(true);
});

test.each([
  '新编码 105224369 已创建，规格型号为 HRF-HD62YB2-10M YYW。',
  '物料编码：105224369\n规格型号：“HRF-HD62YB2-10M YYW”。',
  'New material code 105224369 was created; model: HRF-HD62YB2-10M YYW.',
  '| 编码 | 规格型号 |\n| --- | --- |\n| 105224369 | HRF-HD62YB2-10M YYW |',
  '| 来源型号 | 新编码 | 新型号 |\n| --- | --- | --- |\n| HRF-HD62YB2-4M | 105224369 | HRF-HD62YB2-10M YYW |',
])('only an explicit specification claim for the executed code is compared: %s', (reply) => {
  expect(hasConflictingBusinessSummary(reply, configured4mResults)).toBe(true);
});

test.each([
  '新编码 105224369 已创建，规格型号为 hrf-hd62yb2-4m   yyw。',
  'New material code 105224369 was created; model: HRF-HD62YB2-4M YYW.',
  '新编码 105224369 已创建，规格型号为 HRF-HD62YB2-4M YYW；参考模板型号为 HRF-HD62YB2-10M YYW。',
  '新编码 105224369 已创建。参考编码 105224014 的规格型号为 HRF-HD62YB2-10M。',
  '新编码 105224369 已创建。参考母件 105224014 的规格型号为 HRF-HD62YB2-10M。',
  '新编码 105224369 已创建。以后如果需要规格型号为 HRF-HD62YB2-10M YYW，应按业务流程另建型号。',
  '新编码 105224369 已创建，例如“规格型号为 HRF-HD62YB2-10M YYW”只是说明字段格式。',
  '新编码 105224369 的规格型号不是 HRF-HD62YB2-10M YYW。',
  '新编码 105224369 已创建。\n\n### 模板说明\n规格型号为 HRF-HD62YB2-10M YYW。',
  '### 模板说明\n物料编码：105224369\n规格型号为 HRF-HD62YB2-10M YYW。',
  '模板规格型号为 HRF-HD62YB2-10M YYW，只是参考说明。',
  '新编码 105224369 已创建。 Model description: 4M and 10M are available in the series.',
  '| 新编码 | 规格型号 | 模板型号 |\n| --- | --- | --- |\n| 105224369 | HRF-HD62YB2-4M YYW | HRF-HD62YB2-10M YYW |',
  '| 新编码 | 规格型号 |\n| --- | --- |\n| 105224369 | “HRF-HD62YB2-4M YYW” |',
  '| 参考编码 | 参考规格型号 |\n| --- | --- |\n| 105224369 | HRF-HD62YB2-10M YYW |',
  '| 新编码 | 型号说明 |\n| --- | --- |\n| 105224369 | 同系列有 4M 和 10M 型号 |',
])('accurate target specifications and template or hypothetical explanations remain: %s', (reply) => {
  expect(hasConflictingBusinessSummary(reply, configured4mResults)).toBe(false);
});

test('multiple created codes are compared to their own specifications', () => {
  const second = structuredClone(configured4mResults[0]);
  second.result.data.newMaterial.code = '105224370';
  second.result.data.newMaterial.specs = 'HRF-HD62YB2-10M YYW';
  const results = [...configured4mResults, second];
  const correct = '新编码 105224369，规格型号为 HRF-HD62YB2-4M YYW；新编码 105224370，规格型号为 HRF-HD62YB2-10M YYW。';
  expect(hasConflictingBusinessSummary(correct, results)).toBe(false);
  expect(
    hasConflictingBusinessSummary(correct.replace('为 HRF-HD62YB2-4M', '为 HRF-HD62YB2-10M'), results)
  ).toBe(true);
});

test('a standalone created material also uses its own receipt specifications', () => {
  const results = [{
    tool: 'create_material',
    result: { success: true, executed: true, data: { code: 'PART-01', specs: 'WIRE-4M' } },
  }];
  expect(hasConflictingBusinessSummary('新编码 PART-01，规格型号为 WIRE-4M。', results)).toBe(false);
  expect(hasConflictingBusinessSummary('新编码 PART-01，规格型号为 WIRE-10M。', results)).toBe(true);
});

test('a current approval lie is rejected even when later text mentions review afterwards', () => {
  const reply = `${configured4mSummary}\n\n当前 BOM 5125 已审核，审核通过后方可正式生效投产。`;
  expect(hasConflictingBusinessSummary(reply, configured4mResults)).toBe(true);
});
