const {
  deriveCloneCandidateContinuation,
  isTrustedCloneCandidateContinuation,
} = require('../../src/services/ai/aiCloneCandidateContinuation');
const {
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
} = require('../../src/services/ai/aiMaterialCreateIntent');

const MODEL = 'K25-17W 440VAC';
const REFERENCE = '100801033';
const PROMPT = `帮我加个编码，型号是${MODEL}`;
const CLIENT_MESSAGE_ID = '8257c987-0f9a-4e7d-851a-579b0a521263';
const NEXT_MESSAGE_ID = '5d6b6009-447f-42eb-9486-2ab4b523af7e';
const identity = { userId: 1, generation: 9 };

function failedClone() {
  return {
    tool: 'clone_material_and_bom',
    args: { newSpecs: MODEL },
    result: {
      success: false,
      code: 'AMBIGUOUS_MATERIAL',
      message: '参考型号存在同等候选，请提供参考物料编码',
      transactionCommitted: false,
      candidates: [
        { id: 1001, code: REFERENCE, name: '指示灯', specs: 'K25-17W 220VAC' },
        { id: 1002, code: '100801034', name: '指示灯', specs: 'K25-17W 380VAC' },
      ],
    },
  };
}

function serverPair() {
  const common = {
    ...identity,
    clientMessageId: CLIENT_MESSAGE_ID,
    requestState: 'completed',
    imported: false,
    restricted: false,
    failed: false,
    pending: false,
  };
  const entry = failedClone();
  return [
    { ...common, id: '77', role: 'user', content: PROMPT },
    {
      ...common,
      id: '78',
      role: 'assistant',
      content: entry.result.message,
      toolUsed: entry.tool,
      toolArgs: entry.args,
      toolResult: entry.result,
    },
  ];
}

const derive = (prompt = REFERENCE, messages = serverPair(), context = identity) =>
  deriveCloneCandidateContinuation(prompt, messages, context);
const plannerHistory = (prompt = PROMPT) => [
  { role: 'user', content: prompt },
  { role: 'assistant', content: '请选择参考物料编码' },
];

test.each([
  REFERENCE,
  `选${REFERENCE}`,
  `选择 ${REFERENCE}`,
  `就用 ${REFERENCE}`,
  `参考编码：${REFERENCE}`,
])('the latest rollback-safe legacy clone accepts the exact reference selection %s', (reply) => {
  const continuation = derive(reply);
  expect(continuation).toMatchObject({
    reply,
    originalPrompt: PROMPT,
    newSpecs: MODEL,
    referenceCode: REFERENCE,
    businessPrompt: `参考编码：${REFERENCE}`,
    sourceMessageId: '78',
    sourceClientMessageId: CLIENT_MESSAGE_ID,
    ...identity,
  });
  expect(Object.isFrozen(continuation)).toBe(true);
  expect(
    isTrustedCloneCandidateContinuation(continuation, {
      userPrompt: reply,
      userId: identity.userId,
      history: plannerHistory(),
    })
  ).toBe(true);
});

test('canonical matching keeps the user target instead of the model argument formatting', () => {
  const messages = serverPair();
  messages[1].toolArgs.newSpecs = ' K25-17W   440vac ';
  expect(derive(REFERENCE, messages)?.newSpecs).toBe(MODEL);
});

test('query-then-clone results preserve the one failed creation task', () => {
  const messages = serverPair();
  messages[1].toolUsed = 'query_materials, clone_material_and_bom';
  delete messages[1].toolArgs;
  messages[1].toolResult = [
    { tool: 'query_materials', args: { keyword: 'K25-17W' }, result: { success: true, data: [] } },
    failedClone(),
  ];
  expect(derive(REFERENCE, messages)?.referenceCode).toBe(REFERENCE);
});

test('original explicit name and new code survive reference selection', () => {
  const originalPrompt = `${PROMPT}，名称是目标指示灯，指定编码是TEST-NEW-440`;
  const messages = serverPair();
  messages[0].content = originalPrompt;
  const continuation = derive(REFERENCE, messages);
  expect(continuation?.originalPrompt).toBe(originalPrompt);
  const history = plannerHistory(originalPrompt);
  expect(getMaterialCreationConstraints(continuation.businessPrompt, history)).toEqual([
    {
      specs: MODEL,
      name: '目标指示灯',
      code: 'TEST-NEW-440',
      referenceMaterialKeyword: REFERENCE,
    },
  ]);
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'WRONG-MODEL',
        newName: '模型改名',
        newCode: 'MODEL-FAKE',
        sourceProductKeyword: 'WRONG',
      },
      continuation.businessPrompt,
      history
    )
  ).toMatchObject({
    newSpecs: MODEL,
    newName: '目标指示灯',
    newCode: 'TEST-NEW-440',
    sourceProductKeyword: REFERENCE,
  });
});

test('a model-generated new code does not become a user-specified field', () => {
  const messages = serverPair();
  messages[1].toolArgs.newCode = 'MODEL-FAKE';
  const continuation = derive(REFERENCE, messages);
  const args = preserveMaterialCreationArguments(
    'clone_material_and_bom',
    { newSpecs: MODEL, newCode: 'MODEL-FAKE' },
    continuation.businessPrompt,
    plannerHistory()
  );
  expect(args).toMatchObject({ newSpecs: MODEL, sourceProductKeyword: REFERENCE });
  expect(args).not.toHaveProperty('newCode');
});

test.each([
  '查询100801033',
  '100801033?',
  '100801033可以吗',
  '你好',
  '100801033,100801034',
  '100801035',
])('a query, unrelated reply or nonunique selection %s cannot resume a write', (reply) =>
  expect(derive(reply)).toBeNull()
);

test('a bare code without the immediately preceding failed server task remains a query', () => {
  expect(derive(REFERENCE, [])).toBeNull();
  expect(derive(REFERENCE, [serverPair()[1]])).toBeNull();
});

test.each([
  ['successful result', (result) => (result.success = true)],
  ['executed mutation', (result) => (result.executed = true)],
  ['unknown commit', (result) => (result.transactionCommitted = null)],
  ['missing rollback proof', (result) => delete result.transactionCommitted],
  ['committed transaction', (result) => (result.transactionCommitted = true)],
  ['operation identity', (result) => (result.operationId = '11111111-1111-4111-8111-111111111111')],
  ['another failure code', (result) => (result.code = 'VALIDATION_ERROR')],
])('a %s cannot grant a candidate continuation', (_label, mutate) => {
  const messages = serverPair();
  mutate(messages[1].toolResult);
  expect(derive(REFERENCE, messages)).toBeNull();
});

test.each([
  ['imported message', { imported: true }],
  ['hidden permission result', { restricted: true }],
  ['failed chat', { failed: true }],
  ['live pending chat', { pending: true }],
  ['pending request state', { requestState: 'pending' }],
  ['failed request state', { requestState: 'failed' }],
  ['imported request state', { requestState: 'imported' }],
])('an %s is not a trusted unresolved task', (_label, patch) => {
  const messages = serverPair();
  Object.assign(messages[1], patch);
  expect(derive(REFERENCE, messages)).toBeNull();
});

test.each([
  ['different source owner', (messages) => (messages[0].userId = 2)],
  ['different source generation', (messages) => (messages[1].generation = 10)],
  ['different request pairing', (messages) => (messages[1].clientMessageId = NEXT_MESSAGE_ID)],
])('a %s prevents inheritance from the server pair', (_label, mutate) => {
  const messages = serverPair();
  mutate(messages);
  expect(derive(REFERENCE, messages)).toBeNull();
});

test('a cleared generation or another account cannot use an older candidate result', () => {
  expect(derive(REFERENCE, serverPair(), { userId: 2, generation: 9 })).toBeNull();
  expect(derive(REFERENCE, serverPair(), { userId: 1, generation: 10 })).toBeNull();
});

test('a later query creates a barrier instead of searching for an older clone failure', () => {
  const messages = serverPair();
  messages.push(
    { ...messages[0], id: '79', clientMessageId: NEXT_MESSAGE_ID, content: '查询100801033' },
    {
      ...messages[1],
      id: '80',
      clientMessageId: NEXT_MESSAGE_ID,
      toolUsed: 'query_materials',
      toolArgs: { keyword: REFERENCE },
      toolResult: { success: true, data: [] },
    }
  );
  expect(derive(REFERENCE, messages)).toBeNull();
});

test.each([
  ['a query', '查询K25-17W'],
  ['a negated creation', `不要加编码，只查${MODEL}`],
  ['an older contextual command', '继续'],
  ['multiple new models', '帮我新增两个编码，型号是K25-17W 440VAC、K25-17R 440VAC'],
])('the source user turn describing %s cannot authorize a single clone', (_label, prompt) => {
  const messages = serverPair();
  messages[0].content = prompt;
  expect(derive(REFERENCE, messages)).toBeNull();
});

test('a model-selected target differing from the original request cannot be resumed', () => {
  const messages = serverPair();
  messages[1].toolArgs.newSpecs = 'K25-17R 440VAC';
  expect(derive(REFERENCE, messages)).toBeNull();
});

test('duplicate candidate identities cannot be used as a unique reference', () => {
  const messages = serverPair();
  messages[1].toolResult.candidates[1].code = REFERENCE;
  expect(derive(REFERENCE, messages)).toBeNull();
});

test.each([
  ['another clone attempt', failedClone()],
  [
    'a committed different mutation',
    { tool: 'create_material', args: {}, result: { success: true, executed: true } },
  ],
  [
    'a different mutation with an unknown commit',
    {
      tool: 'create_purchase_requisition',
      args: {},
      result: { success: false, transactionCommitted: null },
    },
  ],
])('a receipt also containing %s cannot grant a fresh clone', (_label, other) => {
  const messages = serverPair();
  messages[1].toolResult = [failedClone(), other];
  expect(derive(REFERENCE, messages)).toBeNull();
});

test('client copies and unrelated current inputs cannot impersonate a trusted continuation', () => {
  const continuation = derive();
  const current = { userPrompt: REFERENCE, userId: 1, history: plannerHistory() };
  expect(isTrustedCloneCandidateContinuation(continuation, current)).toBe(true);
  expect(isTrustedCloneCandidateContinuation({ ...continuation }, current)).toBe(false);
  expect(
    isTrustedCloneCandidateContinuation(JSON.parse(JSON.stringify(continuation)), current)
  ).toBe(false);
  expect(
    isTrustedCloneCandidateContinuation(continuation, { ...current, userPrompt: '100801034' })
  ).toBe(false);
  expect(isTrustedCloneCandidateContinuation(continuation, { ...current, userId: 2 })).toBe(false);
  expect(isTrustedCloneCandidateContinuation(continuation, { ...current, history: [] })).toBe(
    false
  );
  expect(
    isTrustedCloneCandidateContinuation(continuation, {
      ...current,
      history: [...plannerHistory(), { role: 'user', content: '查询库存' }],
    })
  ).toBe(false);
});
