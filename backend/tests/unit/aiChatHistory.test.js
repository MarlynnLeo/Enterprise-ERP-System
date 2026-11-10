jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn(),
  getUserRolePermissions: jest.fn(),
  getUserPermissions: jest.fn(),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  loadUserDataScope: jest.fn(),
  assertRecordAccess: jest.fn(),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({ getPolicy: jest.fn() }));
jest.mock('../../src/services/ai/AIAgentService', () => ({
  run: jest.fn(),
  renderBusinessResultFallback: jest.requireActual('../../src/services/ai/AIAgentService')
    .renderBusinessResultFallback,
  TOOLS: {
    query_inventory_stock: { permissions: ['inventory:stock:view'] },
    clone_material_and_bom: { permissions: ['basedata:boms:create'] },
    add_bom_material: { permissions: ['basedata:boms:create'] },
    create_purchase_requisition: { permissions: ['purchase:requisitions:create'] },
  },
}));
jest.mock('../../src/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));

const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const { pool } = require('../../src/config/db');
const permissions = require('../../src/services/PermissionService');
const scopes = require('../../src/services/DataScopeService');
const guard = require('../../src/authorization/ScopeGuard');
const agent = require('../../src/services/ai/AIAgentService');
const History = require('../../src/services/ai/AIChatHistoryService');
const { payloadHash } = require('../../src/utils/operationIdentity');
const user = (id = 7) => ({ user: { id, tokenVersion: 1 } });
const uuid = (value) => `11111111-1111-4111-8111-${String(value).padStart(12, '0')}`;
const operationId = uuid(900);
let database;
let grantList;
let currentScope;
let queue;
let activeConnection;
let bomCandidateReads;

async function query(sql, parameters = []) {
  const values = [];
  let index = 0;
  const adapted = sql
    .replace(/INSERT IGNORE/g, 'INSERT OR IGNORE')
    .replace(/ON DUPLICATE KEY UPDATE generation = generation/g, 'ON CONFLICT(user_id) DO NOTHING')
    .replace(/ FOR UPDATE/g, '')
    .replace(/\?/g, () => {
      const value = parameters[index++];
      if (Array.isArray(value)) {
        values.push(...value);
        return value.map(() => '?').join(',');
      }
      values.push(value instanceof Date ? value.toISOString() : value);
      return '?';
    });
  const statement = database.prepare(adapted);
  if (/^\s*SELECT/i.test(adapted)) {
    const rows = statement.all(...values);
    if (sql.includes('JSON_SEARCH(payload_json')) bomCandidateReads.push(rows.map((row) => row.id));
    return [rows];
  }
  const result = statement.run(...values);
  return [{ affectedRows: Number(result.changes), insertId: Number(result.lastInsertRowid) }];
}

function release() {
  activeConnection = false;
  queue.shift()?.();
}

beforeEach(() => {
  jest.resetAllMocks();
  database = new DatabaseSync(':memory:');
  queue = [];
  activeConnection = false;
  bomCandidateReads = [];
  database.function('JSON_CONTAINS', (value, target) =>
    value && JSON.parse(value).includes(JSON.parse(target)) ? 1 : 0
  );
  // MySQL JSON_SEARCH searches exact escaped names on JSON path selectors.
  // SQLite supplies the real row filtering/order/cursor; only this JSON scalar
  // function is adapted for its object and array-wildcard paths.
  database.function('JSON_SEARCH', { varargs: true }, (value, mode, pattern, escape, ...paths) => {
    const document = value ? JSON.parse(value) : null;
    const needle = String(pattern).replace(/!(.)/g, '$1');
    const contains = (node) =>
      Array.isArray(node) ? node.some(contains) : typeof node === 'string' && node === needle;
    for (const path of paths) {
      let nodes = [document];
      for (const part of path.slice(2).split('.')) {
        const wildcard = part.endsWith('[*]');
        const key = wildcard ? part.slice(0, -3) : part;
        nodes = nodes.flatMap((node) => {
          const child = node && typeof node === 'object' ? node[key] : undefined;
          return wildcard ? (Array.isArray(child) ? child : []) : [child];
        });
      }
      if (nodes.some(contains)) return JSON.stringify(path);
    }
    return null;
  });
  database.exec(`
    CREATE TABLE ai_chat_timelines (user_id INTEGER PRIMARY KEY, generation INTEGER NOT NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE ai_chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER,
      generation INTEGER, role TEXT, client_message_id TEXT, request_hash TEXT, request_state TEXT,
      content TEXT, payload_json TEXT, operation_ids_json TEXT, authorization_hash TEXT,
      business_result INTEGER DEFAULT 0, failed INTEGER DEFAULT 0, source_hash TEXT,
      source_message_hash TEXT, client_time TEXT, created_at TEXT, updated_at TEXT,
      UNIQUE(user_id,client_message_id,role), UNIQUE(user_id,source_hash,source_message_hash));
    CREATE TABLE ai_operations (id TEXT PRIMARY KEY, user_id INTEGER, tool_name TEXT, scope_hash TEXT,
      status TEXT, response_json TEXT, preview_json TEXT, auth_version TEXT);
  `);
  pool.query.mockImplementation(query);
  pool.getConnection.mockImplementation(async () => {
    if (activeConnection) await new Promise((resolve) => queue.push(resolve));
    activeConnection = true;
    return {
      query,
      beginTransaction: async () => database.exec('BEGIN'),
      commit: async () => database.exec('COMMIT'),
      rollback: async () => database.exec('ROLLBACK'),
      release: async () => release(),
      destroy: async () => release(),
    };
  });
  grantList = ['inventory:stock:view', 'basedata:boms:create', 'purchase:requisitions:create'];
  currentScope = { type: 1, userId: 7, departmentId: 3, departmentIds: [], locationIds: [] };
  permissions.isAdmin.mockResolvedValue(false);
  permissions.getUserRolePermissions.mockImplementation(async () => grantList);
  scopes.loadUserDataScope.mockImplementation(async (id) => ({ ...currentScope, userId: id }));
  scopes.assertRecordAccess.mockResolvedValue(true);
  guard.getPolicy.mockReturnValue({ table: 'purchase_requisitions' });
  agent.run.mockResolvedValue({ reply: '这是已保存的回答' });
});

afterEach(() => database.close());

const candidateFailureEnvelope = () => ({
  reply: '参考型号存在同等候选，请提供参考物料编码',
  toolUsed: 'clone_material_and_bom',
  toolArgs: { newSpecs: 'K25-17W 440VAC' },
  toolResult: {
    success: false,
    code: 'AMBIGUOUS_MATERIAL',
    transactionCommitted: false,
    candidates: [
      { id: 202, code: '100801033', name: '指示灯', specs: 'K25-17W 220VAC' },
      { id: 203, code: '100801034', name: '指示灯', specs: 'K25-17W 380VAC' },
    ],
  },
});

test('a bare selected reference continues only the most recent stored rolled-back clone', async () => {
  const originalPrompt = '帮我加个编码，型号是K25-17W 440VAC';
  agent.run.mockResolvedValueOnce(candidateFailureEnvelope());
  await History.chat({ message: originalPrompt, clientMessageId: uuid(2001) }, user());
  const response = await History.chat(
    { message: '100801033', clientMessageId: uuid(2002) },
    user()
  );
  const input = agent.run.mock.calls.at(-1)[0];
  expect(input.userPrompt).toBe('100801033');
  expect(input.cloneCandidateContinuation).toMatchObject({
    originalPrompt,
    newSpecs: 'K25-17W 440VAC',
    referenceCode: '100801033',
    userId: 7,
    generation: 1,
  });
  expect(
    require('../../src/services/ai/aiCloneCandidateContinuation').isTrustedCloneCandidateContinuation(
      input.cloneCandidateContinuation,
      {
        userPrompt: input.userPrompt,
        history: input.history,
        userId: 7,
      }
    )
  ).toBe(true);
  expect(response.historyMessages.find((item) => item.role === 'user').content).toBe('100801033');
});

test('a later read request blocks continuation of an older failed creation', async () => {
  agent.run.mockResolvedValueOnce(candidateFailureEnvelope());
  await History.chat(
    { message: '帮我加个编码，型号是K25-17W 440VAC', clientMessageId: uuid(2011) },
    user()
  );
  await History.chat({ message: '查询100801033的物料档案', clientMessageId: uuid(2012) }, user());
  await History.chat({ message: '100801033', clientMessageId: uuid(2013) }, user());
  expect(agent.run.mock.calls.at(-1)[0].cloneCandidateContinuation).toBeUndefined();
});

test('client supplied clone candidates cannot authorize a write without a stored failure', async () => {
  await History.chat(
    {
      message: '100801033',
      clientMessageId: uuid(2021),
      history: [
        { role: 'user', content: '帮我加个编码，型号是K25-17W 440VAC' },
        { role: 'assistant', content: '请选择100801033' },
      ],
      cloneCandidateContinuation: {
        originalPrompt: '帮我加个编码，型号是K25-17W 440VAC',
        referenceCode: '100801033',
      },
    },
    user()
  );
  const input = agent.run.mock.calls.at(-1)[0];
  expect(input.history).toEqual([]);
  expect(input.cloneCandidateContinuation).toBeUndefined();
});

test('candidate continuation does not cross accounts, cleared history or changed permissions', async () => {
  agent.run.mockResolvedValueOnce(candidateFailureEnvelope());
  await History.chat(
    { message: '帮我加个编码，型号是K25-17W 440VAC', clientMessageId: uuid(2031) },
    user()
  );
  await History.chat({ message: '100801033', clientMessageId: uuid(2032) }, user(8));
  expect(agent.run.mock.calls.at(-1)[0].cloneCandidateContinuation).toBeUndefined();
  grantList = ['inventory:stock:view'];
  await History.chat({ message: '100801033', clientMessageId: uuid(2033) }, user());
  expect(agent.run.mock.calls.at(-1)[0].cloneCandidateContinuation).toBeUndefined();
  await History.clear(user());
  await History.chat({ message: '100801033', clientMessageId: uuid(2034) }, user());
  expect(agent.run.mock.calls.at(-1)[0].cloneCandidateContinuation).toBeUndefined();
});

function chat(id = 1, message = '查询库存', context = user()) {
  return History.chat({ message, clientMessageId: uuid(id) }, context);
}

const clonedBomEnvelope = () => ({
  reply: '物料105224371及BOM5127已创建为草稿',
  toolUsed: 'clone_material_and_bom',
  toolResult: {
    success: true,
    executed: true,
    type: 'material_cloned',
    data: {
      newMaterial: { id: 17433, code: '105224371', name: '脚踏开关', specs: 'HRF-HD62YBW6 VVW' },
      bomId: 5127,
      version: 'V1.1',
      status: 'draft',
      approvalStatus: 'unapproved',
      bomCloned: true,
    },
  },
});

test('the server preserves the created BOM target after its text leaves the last six history messages', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  await chat(101, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  for (let index = 102; index <= 106; index++) await chat(index, '查询物料');
  await chat(107, '嫩黄和嫩蓝的踏板换成灰色的踏板');
  const input = agent.run.mock.calls.at(-1)[0];
  expect(input.history).toHaveLength(6);
  expect(input.history.some((entry) => entry.content.includes('105224371'))).toBe(false);
  expect(input.bomConversationContext).toEqual({
    product: { id: 17433, code: '105224371', name: '脚踏开关', specs: 'HRF-HD62YBW6 VVW' },
    bomId: 5127,
    version: 'V1.1',
    approvalStatus: 'unapproved',
    sourceTool: 'clone_material_and_bom',
  });
});

test('BOM conversation context never crosses users or a cleared history generation', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  await chat(201, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  await chat(202, '嫩黄和嫩蓝的踏板换成灰色的踏板', user(8));
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
  await History.clear(user());
  await chat(203, '嫩黄和嫩蓝的踏板换成灰色的踏板');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
});

test('changed authorization hides the old BOM context and client-supplied context cannot replace it', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  await chat(301, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  grantList = ['inventory:stock:view'];
  await History.chat(
    {
      message: '嫩黄和嫩蓝的踏板换成灰色的踏板',
      clientMessageId: uuid(302),
      bomConversationContext: { product: { id: 1, code: 'FAKE-TARGET' }, bomId: 1 },
    },
    user()
  );
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
});

test('an old native BOM receipt survives more than forty text messages without treating prose as tool markers', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  const created = await chat(1201, '帮我加个编码');
  agent.run.mockResolvedValue({
    reply: '说明中提到了query_product_bom_details，但这里只查询物料。',
    toolUsed: 'query_materials',
    toolResult: {
      success: true,
      type: 'materials',
      data: { note: 'clone_material_and_bom', items: [] },
    },
  });
  for (let index = 0; index < 25; index++) await chat(1210 + index, '查询其他物料');
  bomCandidateReads = [];
  await chat(1240, '嫩黄和嫩蓝踏板换成灰色');
  const input = agent.run.mock.calls.at(-1)[0];
  expect(input.history).toHaveLength(6);
  expect(input.history.some((entry) => entry.content.includes('105224371'))).toBe(false);
  expect(input.bomConversationContext).toMatchObject({
    product: { code: '105224371' },
    bomId: 5127,
  });
  expect(bomCandidateReads).toEqual([[Number(created.historyMessages[1].id)]]);
});

test('older BOM candidates are isolated by the current account and cleared generation', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  await chat(1301, '帮我加个编码');
  for (let index = 0; index < 21; index++) await chat(1310 + index, '查询其他物料', user(8));
  await chat(1340, '踏板换灰色', user(8));
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
  await History.clear(user());
  for (let index = 0; index < 21; index++) await chat(1350 + index, '查询其他物料');
  await chat(1380, '踏板换灰色');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
});

test('older native context is filtered by fresh permissions and verified imported receipts never select a new product', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  await chat(1401, '帮我加个编码');
  const imported = clonedBomEnvelope();
  imported.toolResult.operationId = operationId;
  imported.toolResult.data.newMaterial = {
    id: 17434,
    code: '105224372',
    name: '其他成品',
    specs: 'OTHER-MODEL',
  };
  imported.toolResult.data.bomId = 5128;
  addOperation(operationId, 7, imported);
  await History.import(user(), {
    sourceKey: 'verified-bom-import',
    messages: [],
    operationIds: [operationId],
  });
  const storedImport = database
    .prepare("SELECT payload_json FROM ai_chat_messages WHERE request_state='imported'")
    .get();
  expect(JSON.parse(storedImport.payload_json).toolResult.data.newMaterial.code).toBe('105224372');
  for (let index = 0; index < 21; index++) await chat(1410 + index, '查询其他物料');
  await chat(1440, '踏板换灰色');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toMatchObject({
    product: { code: '105224371' },
    bomId: 5127,
  });
  grantList = ['inventory:stock:view'];
  await History.chat(
    {
      message: '踏板换灰色',
      clientMessageId: uuid(1441),
      bomConversationContext: { product: { id: 17434, code: '105224372' }, bomId: 5128 },
    },
    user()
  );
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
});

test('a legitimate multiple-product observation blocks older targets and the candidate budget never guesses past invalid receipts', async () => {
  agent.run.mockResolvedValueOnce(clonedBomEnvelope());
  const created = await chat(1501, '帮我加个编码');
  const first = clonedBomEnvelope();
  const second = clonedBomEnvelope();
  second.toolResult.data.newMaterial = {
    id: 17434,
    code: '105224372',
    name: '其他成品',
    specs: 'OTHER-MODEL',
  };
  second.toolResult.data.bomId = 5128;
  agent.run.mockResolvedValueOnce({
    reply: '',
    toolResult: [
      { tool: 'clone_material_and_bom', result: first.toolResult },
      { tool: 'clone_material_and_bom', result: second.toolResult },
    ],
  });
  const multiple = await chat(1502, '同时新增两个成品');
  bomCandidateReads = [];
  await chat(1503, '踏板换灰色');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
  expect(bomCandidateReads).toHaveLength(0);
  for (let index = 0; index < 21; index++) await chat(1510 + index, '查询其他物料');
  bomCandidateReads = [];
  await chat(1540, '踏板换灰色');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
  expect(bomCandidateReads).toHaveLength(1);
  expect(bomCandidateReads[0]).toContain(Number(multiple.historyMessages[1].id));
  expect(bomCandidateReads[0]).toContain(Number(created.historyMessages[1].id));
  const incomplete = clonedBomEnvelope();
  incomplete.toolResult.executed = false;
  agent.run.mockResolvedValue(incomplete);
  for (let index = 0; index < 52; index++) await chat(1550 + index, '未完成的操作');
  bomCandidateReads = [];
  await chat(1610, '踏板换灰色');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toBeNull();
  expect(bomCandidateReads.map((ids) => ids.length)).toEqual([8, 8, 8, 8]);
  expect(bomCandidateReads.flat()).not.toContain(Number(created.historyMessages[1].id));
  expect(bomCandidateReads.flat()).not.toContain(Number(multiple.historyMessages[1].id));
});

function addOperation(
  id = operationId,
  ownerId = 7,
  response = {
    reply: '采购申请PR-91已创建为草稿',
    toolUsed: 'create_purchase_requisition',
    toolArgs: { materialKeyword: 'PART', quantity: 3 },
    toolResult: {
      operationId: id,
      success: true,
      executed: true,
      message: '采购申请PR-91已创建为草稿',
      data: { requisitionId: 91, requisitionNumber: 'PR-91' },
    },
  }
) {
  database
    .prepare(
      'INSERT INTO ai_operations (id,user_id,tool_name,scope_hash,status,response_json,auth_version) VALUES (?,?,?,?,?,?,?)'
    )
    .run(
      id,
      ownerId,
      response.toolUsed,
      payloadHash({ ...currentScope, userId: ownerId }),
      'completed',
      JSON.stringify(response),
      'old-login'
    );
  return response;
}

function addPendingOperation(automatic = true, ownerId = 7) {
  database
    .prepare(
      `INSERT INTO ai_operations
    (id, user_id, tool_name, scope_hash, status, preview_json, auth_version)
    VALUES (?, ?, ?, ?, 'pending', ?, 'old-login')`
    )
    .run(
      operationId,
      ownerId,
      'create_purchase_requisition',
      payloadHash({ ...currentScope, userId: ownerId }),
      JSON.stringify({
        ...(automatic ? { executionMode: 'automatic' } : {}),
        result: {
          operationId,
          success: true,
          executed: false,
          type: 'mutation_preview',
          awaitingConfirmation: true,
          confirmationToken: 'automatic-internal-secret',
          expiresAt: '2030-01-01T00:00:00.000Z',
          preview: { quantity: 3 },
        },
      })
    );
}

function notExecutedReceipt() {
  const text = '原操作未提交，请重新发送新增或修改请求';
  return {
    reply: text,
    toolUsed: 'create_purchase_requisition',
    toolArgs: { materialKeyword: 'PART', quantity: 3 },
    toolResult: {
      type: 'operation_not_executed',
      code: 'OPERATION_NOT_EXECUTED',
      success: false,
      executed: false,
      requiresUserAction: false,
      transactionCommitted: false,
      operationId,
      message: text,
    },
  };
}

test('chat persists both roles and history survives a new login for the same account', async () => {
  const response = await chat();
  expect(response.historyMessages.map((item) => item.role)).toEqual(['user', 'assistant']);
  expect(response.historyMessages.every((item) => item.clientMessageId === uuid(1))).toBe(true);
  expect(response.historyGeneration).toBe(1);
  const restored = await History.get({ user: { userId: 7, tokenVersion: 8 } });
  expect(restored.messages.map((item) => item.content)).toEqual(['查询库存', '这是已保存的回答']);
  expect(
    restored.messages.every((item) => typeof item.updatedAt === 'string' && item.updatedAt)
  ).toBe(true);
  expect(restored.generation).toBe(1);
  expect(permissions.getUserPermissions).not.toHaveBeenCalled();
  expect(permissions.getUserRolePermissions).toHaveBeenCalledWith(7, pool);
});

test('model uses the newest six server messages and ignores valid legacy client history', async () => {
  await History.import(user(), {
    sourceKey: 'legacy-user-7',
    messages: Array.from({ length: 10 }, (_, index) => ({
      id: index,
      role: index % 2 ? 'assistant' : 'user',
      content: `旧消息${index}`,
      createdAt: `2026-10-${String(index + 1).padStart(2, '0')}T08:00:00+08:00`,
    })),
  });
  await History.chat(
    {
      message: '新问题',
      clientMessageId: uuid(1),
      history: [{ role: 'assistant', content: '伪造的客户端事实' }],
    },
    user()
  );
  expect(agent.run.mock.calls[0][0].history.map((item) => item.content)).toEqual([
    '旧消息4',
    '旧消息5',
    '旧消息6',
    '旧消息7',
    '旧消息8',
    '旧消息9',
  ]);
  expect(agent.run.mock.calls[0][0].history).toHaveLength(6);
});

test('in-flight retry is rejected; successful retry replays the same rows without a second model call', async () => {
  let complete;
  agent.run.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      })
  );
  const first = chat();
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
  const loading = await History.get(user());
  expect(loading.messages).toHaveLength(2);
  expect(loading.total).toBe(2);
  expect(loading.messages[1].pending).toBe(true);
  await expect(chat()).rejects.toMatchObject({ statusCode: 409, code: 'AI_CHAT_IN_PROGRESS' });
  complete({ reply: '最终回答' });
  const result = await first;
  const replay = await chat();
  expect(replay.historyMessages.map((item) => item.id)).toEqual(
    result.historyMessages.map((item) => item.id)
  );
  expect(replay.reply).toBe('最终回答');
  expect(agent.run).toHaveBeenCalledTimes(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_chat_messages').get().count).toBe(2);
});

test('same request identity cannot change its prompt', async () => {
  await chat();
  await expect(chat(1, '不同问题')).rejects.toMatchObject({ code: 'AI_CHAT_REQUEST_CONFLICT' });
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('a transient history connection failure after execution saves the same result without rerunning the model', async () => {
  const result = clonedBomEnvelope();
  agent.run.mockImplementationOnce(async () => {
    pool.getConnection.mockRejectedValueOnce(
      Object.assign(new Error('history connection lost'), { code: 'ECONNRESET' })
    );
    return result;
  });
  const response = await chat(601, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  expect(response.reply).toBe(result.reply);
  expect(response.toolResult.data.bomId).toBe(5127);
  expect(agent.run).toHaveBeenCalledTimes(1);
  const restored = await History.get(user());
  expect(restored.messages).toHaveLength(2);
  expect(restored.messages[1]).toMatchObject({
    content: result.reply,
    failed: false,
    pending: false,
    toolResult: { executed: true, data: { bomId: 5127 } },
  });
  const replay = await chat(601, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  expect(replay.historyMessages.map((item) => item.id)).toEqual(
    response.historyMessages.map((item) => item.id)
  );
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('a deadlock after the first history update rolls back and saves the original business receipt once', async () => {
  const result = clonedBomEnvelope();
  result.toolResult.operationId = operationId;
  const connectionFactory = pool.getConnection.getMockImplementation();
  const rolledBackStates = [];
  let injectedDeadlocks = 0;
  agent.run.mockImplementationOnce(async () => {
    addOperation(operationId, 7, result);
    pool.getConnection.mockImplementationOnce(async () => {
      const connection = await connectionFactory();
      return {
        ...connection,
        query: async (sql, parameters) => {
          if (/UPDATE ai_chat_messages SET request_state = \?, content = \?/i.test(sql)) {
            injectedDeadlocks += 1;
            expect(
              database
                .prepare('SELECT request_state FROM ai_chat_messages WHERE role = ?')
                .get('user').request_state
            ).toBe('completed');
            throw Object.assign(new Error('history write deadlock'), { code: 'ER_LOCK_DEADLOCK' });
          }
          return connection.query(sql, parameters);
        },
        rollback: async () => {
          await connection.rollback();
          rolledBackStates.push(
            database
              .prepare('SELECT request_state FROM ai_chat_messages ORDER BY id')
              .all()
              .map((row) => row.request_state)
          );
        },
      };
    });
    return result;
  });
  const response = await chat(602, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  expect(injectedDeadlocks).toBe(1);
  expect(rolledBackStates).toEqual([['pending', 'pending']]);
  expect(response.toolResult).toMatchObject({
    operationId,
    executed: true,
    data: { bomId: 5127 },
  });
  const restored = await History.get(user());
  expect(restored.messages).toHaveLength(2);
  expect(restored.messages[1]).toMatchObject({
    content: result.reply,
    pending: false,
    failed: false,
    toolResult: { operationId, executed: true, data: { bomId: 5127 } },
  });
  const replay = await chat(602, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  expect(replay.historyMessages.map((item) => item.id)).toEqual(
    response.historyMessages.map((item) => item.id)
  );
  expect(agent.run).toHaveBeenCalledTimes(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_chat_messages').get().count).toBe(2);
});

test('history save retry after another device clears keeps the new timeline and never revives the old business result', async () => {
  const result = clonedBomEnvelope();
  result.toolResult.operationId = operationId;
  const connectionFactory = pool.getConnection.getMockImplementation();
  const otherDevice = { user: { userId: 7, tokenVersion: 2 } };
  let newResponse;
  agent.run.mockImplementationOnce(async () => {
    addOperation(operationId, 7, result);
    pool.getConnection
      .mockRejectedValueOnce(
        Object.assign(new Error('history connection lost'), { code: 'ECONNRESET' })
      )
      .mockImplementationOnce(async () => {
        expect(await History.clear(otherDevice)).toEqual({ generation: 2 });
        newResponse = await chat(604, '另一端清空后的新问题', otherDevice);
        return connectionFactory();
      });
    return result;
  });
  await expect(chat(603, '帮我加个编码，型号是HRF-HD62YBW6 VVW')).rejects.toMatchObject({
    statusCode: 409,
    code: 'AI_HISTORY_CLEARED',
  });
  expect(newResponse.historyGeneration).toBe(2);
  const restored = await History.get(user());
  expect(restored.generation).toBe(2);
  expect(restored.messages.map((item) => item.content)).toEqual([
    '另一端清空后的新问题',
    '这是已保存的回答',
  ]);
  expect(restored.messages.map((item) => item.id)).toEqual(
    newResponse.historyMessages.map((item) => item.id)
  );
  expect(
    database
      .prepare(
        'SELECT request_state,content,payload_json,operation_ids_json FROM ai_chat_messages WHERE client_message_id = ? ORDER BY id'
      )
      .all(uuid(603))
  ).toEqual([
    { request_state: 'cleared', content: '', payload_json: null, operation_ids_json: null },
    { request_state: 'cleared', content: '', payload_json: null, operation_ids_json: null },
  ]);
  await expect(chat(603, '帮我加个编码，型号是HRF-HD62YBW6 VVW')).rejects.toMatchObject({
    code: 'AI_HISTORY_CLEARED',
  });
  expect(
    agent.run.mock.calls.filter(([input]) => input.userPrompt.includes('HRF-HD62YBW6'))
  ).toHaveLength(1);
  expect(agent.run).toHaveBeenCalledTimes(2);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(1);
});

async function prepareChatOperation(onMutationPrepared, id = operationId, ownerId = 7) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query(
      `INSERT INTO ai_operations
       (id, user_id, tool_name, scope_hash, status, preview_json, auth_version)
       VALUES (?, ?, 'clone_material_and_bom', ?, 'pending', ?, 'old-login')`,
      [
        id,
        ownerId,
        payloadHash({ ...currentScope, userId: ownerId }),
        JSON.stringify({
          executionMode: 'automatic',
          result: {
            operationId: id,
            success: true,
            executed: false,
            type: 'mutation_preview',
            confirmationToken: 'prepared-operation-secret',
          },
        }),
      ]
    );
    await onMutationPrepared(
      {
        operationId: id,
        tool: 'clone_material_and_bom',
        args: { newSpecs: 'HRF-HD62YBW6 VVW', confirmationToken: 'callback-argument-secret' },
        targetRoute: '/basedata/boms',
      },
      connection
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    await connection.release();
  }
}

function completeChatOperation(id = operationId, result = clonedBomEnvelope()) {
  result.toolResult.operationId = id;
  database
    .prepare("UPDATE ai_operations SET status = 'completed', response_json = ? WHERE id = ?")
    .run(JSON.stringify(result), id);
  return result;
}

function failFinalHistorySaves() {
  pool.getConnection
    .mockRejectedValueOnce(
      Object.assign(new Error('first final history save failed'), { code: 'ECONNRESET' })
    )
    .mockRejectedValueOnce(
      Object.assign(new Error('second final history save failed'), { code: 'ECONNRESET' })
    );
}

test('a prepared operation checkpoint restores a committed BOM after both final history saves fail without rerunning execution', async () => {
  let assistantId;
  const originalRequest = Object.assign(new EventEmitter(), user());
  agent.run.mockImplementationOnce(async ({ onMutationPrepared, req, request }) => {
    expect(req).toBe(originalRequest);
    expect(request).toBe(originalRequest);
    expect(typeof req.once).toBe('function');
    await prepareChatOperation(onMutationPrepared);
    const checkpoint = database
      .prepare("SELECT * FROM ai_chat_messages WHERE role = 'assistant'")
      .get();
    assistantId = String(checkpoint.id);
    expect(JSON.parse(checkpoint.operation_ids_json)).toEqual([operationId]);
    expect(checkpoint.payload_json).not.toMatch(
      /prepared-operation-secret|callback-argument-secret|confirmationToken|newSpecs/
    );
    const result = completeChatOperation();
    failFinalHistorySaves();
    return result;
  });
  await expect(
    chat(650, '帮我加个编码，型号是HRF-HD62YBW6 VVW', originalRequest)
  ).rejects.toMatchObject({ code: 'ECONNRESET' });
  const whileActive = await History.get(user());
  expect(whileActive.messages).toHaveLength(2);
  expect(whileActive.messages[1]).toMatchObject({
    id: assistantId,
    pending: true,
    failed: false,
    toolResult: [{ result: { operationId, executed: true, data: { bomId: 5127 } } }],
  });
  expect(whileActive.messages[1].content).toContain('105224371');
  await expect(chat(650, '帮我加个编码，型号是HRF-HD62YBW6 VVW')).rejects.toMatchObject({
    code: 'AI_CHAT_IN_PROGRESS',
  });
  database
    .prepare('UPDATE ai_chat_messages SET created_at = ?')
    .run(new Date(Date.now() - 181000).toISOString());
  const restored = await History.get(user());
  expect(restored.messages[1]).toMatchObject({
    id: assistantId,
    pending: false,
    failed: false,
    toolResult: [{ result: { operationId, executed: true, data: { bomId: 5127 } } }],
  });
  expect(restored.messages[1].content).toContain('105224371');
  const replay = await chat(650, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  expect(replay.historyMessages.map((item) => item.id)).toEqual(
    restored.messages.map((item) => item.id)
  );
  expect(replay.toolResult[0].result).toMatchObject({
    operationId,
    executed: true,
    data: { bomId: 5127 },
  });
  expect(agent.run).toHaveBeenCalledTimes(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_chat_messages').get().count).toBe(2);
  await chat(651, '嫩黄和嫩蓝的踏板换成灰色的踏板');
  expect(agent.run.mock.calls.at(-1)[0].bomConversationContext).toMatchObject({
    product: { code: '105224371' },
    bomId: 5127,
  });
});

test('opening history during automatic preparation keeps the pending operation identity private until its writer finishes', async () => {
  let finish;
  let prepared;
  const completion = new Promise((resolve) => {
    finish = resolve;
  });
  const preparation = new Promise((resolve) => {
    prepared = resolve;
  });
  agent.run.mockImplementationOnce(async ({ onMutationPrepared }) => {
    await prepareChatOperation(onMutationPrepared);
    prepared();
    await completion;
    return completeChatOperation();
  });
  const sending = chat(655, '帮我加个编码，型号是HRF-HD62YBW6 VVW');
  await preparation;
  try {
    const active = await History.get(user());
    expect(active.messages[1].pending).toBe(true);
    expect(JSON.stringify(active.messages)).not.toContain(operationId);
    expect(
      database.prepare('SELECT status FROM ai_operations WHERE id=?').get(operationId).status
    ).toBe('pending');
    const durable = database
      .prepare("SELECT operation_ids_json FROM ai_chat_messages WHERE role='assistant'")
      .get();
    expect(JSON.parse(durable.operation_ids_json)).toEqual([operationId]);
  } finally {
    finish();
    const completed = await sending;
    expect(completed.toolResult).toMatchObject({ operationId, success: true, executed: true });
  }
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('recovering one completed checkpoint never finalizes a mixed turn before its other operation has a terminal receipt', async () => {
  const secondOperationId = uuid(901);
  agent.run.mockImplementationOnce(async ({ onMutationPrepared }) => {
    await prepareChatOperation(onMutationPrepared);
    await prepareChatOperation(onMutationPrepared, secondOperationId);
    completeChatOperation();
    failFinalHistorySaves();
    return { reply: '部分操作已完成' };
  });
  await expect(chat(660, '同时新增两个成品')).rejects.toMatchObject({ code: 'ECONNRESET' });
  database
    .prepare('UPDATE ai_chat_messages SET created_at = ?')
    .run(new Date(Date.now() - 181000).toISOString());
  const partial = await History.get(user());
  const partialResults = partial.messages[1].toolResult.map((item) => item.result);
  expect(partialResults.find((item) => item.operationId === operationId)).toMatchObject({
    executed: true,
    data: { bomId: 5127 },
  });
  expect(partialResults.find((item) => item.operationId === secondOperationId)).toMatchObject({
    executed: false,
  });
  expect(
    database
      .prepare('SELECT request_state FROM ai_chat_messages ORDER BY id')
      .all()
      .every((row) => row.request_state !== 'completed')
  ).toBe(true);
  await expect(chat(660, '同时新增两个成品')).rejects.toMatchObject({
    code: 'AI_CHAT_INTERRUPTED',
  });
  const secondResult = clonedBomEnvelope();
  secondResult.reply = '物料105224372及BOM5128已创建为草稿';
  secondResult.toolResult.data.newMaterial.code = '105224372';
  secondResult.toolResult.data.newMaterial.id = 17434;
  secondResult.toolResult.data.newMaterial.specs = 'OTHER-MODEL';
  secondResult.toolResult.data.bomId = 5128;
  completeChatOperation(secondOperationId, secondResult);
  const restored = await History.get(user());
  expect(restored.messages[1]).toMatchObject({ pending: false, failed: false });
  expect(restored.messages[1].toolResult.map((item) => item.result.operationId)).toEqual([
    operationId,
    secondOperationId,
  ]);
  expect(restored.messages[1].toolResult.every((item) => item.result.executed === true)).toBe(true);
  expect(restored.messages[1].content).toContain('105224371');
  expect(restored.messages[1].content).toContain('105224372');
  const replay = await chat(660, '同时新增两个成品');
  expect(replay.historyMessages.map((item) => item.id)).toEqual(
    restored.messages.map((item) => item.id)
  );
  expect(agent.run).toHaveBeenCalledTimes(1);
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(2);
});

test('clearing before the prepared checkpoint rejects and rolls back the invisible operation identity', async () => {
  agent.run.mockImplementationOnce(async ({ onMutationPrepared }) => {
    await History.clear(user());
    await prepareChatOperation(onMutationPrepared);
    return clonedBomEnvelope();
  });
  await expect(chat(670, '帮我加个编码')).rejects.toMatchObject({
    statusCode: 409,
    code: 'AI_HISTORY_CLEARED',
  });
  expect(await History.get(user())).toMatchObject({ messages: [], generation: 2 });
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_operations').get().count).toBe(0);
  expect(
    database.prepare('SELECT content,payload_json,operation_ids_json FROM ai_chat_messages').all()
  ).toEqual([
    { content: '', payload_json: null, operation_ids_json: null },
    { content: '', payload_json: null, operation_ids_json: null },
  ]);
  await expect(chat(670, '帮我加个编码')).rejects.toMatchObject({ code: 'AI_HISTORY_CLEARED' });
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test.each(['account', 'permission', 'scope', 'foreign operation'])(
  'recovering a prepared checkpoint respects current %s isolation after final history save failure',
  async (change) => {
    agent.run.mockImplementationOnce(async ({ onMutationPrepared }) => {
      await prepareChatOperation(
        onMutationPrepared,
        operationId,
        change === 'foreign operation' ? 8 : 7
      );
      const result = completeChatOperation();
      failFinalHistorySaves();
      return result;
    });
    await expect(chat(680, '帮我加个编码')).rejects.toMatchObject({ code: 'ECONNRESET' });
    database
      .prepare('UPDATE ai_chat_messages SET created_at = ?')
      .run(new Date(Date.now() - 181000).toISOString());
    if (change === 'permission') grantList = [];
    if (change === 'scope') currentScope = { ...currentScope, departmentId: 4 };
    const restored = await History.get(change === 'account' ? user(8) : user());
    if (change === 'account') {
      expect(restored.messages).toEqual([]);
    } else {
      const assistant = restored.messages[1];
      expect(assistant.content).not.toContain('105224371');
      expect(JSON.stringify(assistant.toolResult || {})).not.toMatch(/5127|HRF-HD62YBW6/);
      if (change !== 'foreign operation') expect(assistant.restricted).toBe(true);
      expect(
        database
          .prepare("SELECT request_state FROM ai_chat_messages WHERE role = 'assistant'")
          .get().request_state
      ).not.toBe('completed');
    }
    expect(agent.run).toHaveBeenCalledTimes(1);
  }
);

test.each([undefined, null])(
  'legacy chat without a request UUID receives a server identity: %s',
  async (clientMessageId) => {
    const response = await History.chat({ message: '旧端提问', clientMessageId }, user());
    expect(response.clientMessageId).toMatch(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
    expect(
      response.historyMessages.every((item) => item.clientMessageId === response.clientMessageId)
    ).toBe(true);
    const replay = await History.chat(
      { message: '旧端提问', clientMessageId: response.clientMessageId },
      user()
    );
    expect(replay.reply).toBe(response.reply);
    expect(agent.run).toHaveBeenCalledTimes(1);
  }
);

test('GET expires interrupted pending after the grace period without losing the prompt or rerunning the model', async () => {
  let complete;
  agent.run.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      })
  );
  const first = chat();
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
  database
    .prepare('UPDATE ai_chat_messages SET created_at = ?')
    .run(new Date(Date.now() - 179000).toISOString());
  expect((await History.get(user())).messages[1]).toMatchObject({ pending: true, failed: false });
  database
    .prepare('UPDATE ai_chat_messages SET created_at = ?')
    .run(new Date(Date.now() - 181000).toISOString());
  const interrupted = await History.get(user());
  expect(interrupted.messages[0].content).toBe('查询库存');
  expect(interrupted.messages[1]).toMatchObject({ failed: true, pending: false });
  expect(interrupted.messages[1].content).toContain('处理已中断');
  await expect(chat()).rejects.toMatchObject({ statusCode: 409, code: 'AI_CHAT_INTERRUPTED' });
  expect(agent.run).toHaveBeenCalledTimes(1);
  // A genuine late response still belongs to this one execution and may replace
  // the unknown state; subsequent pending checks must preserve the completion.
  complete({ reply: '原执行的最终回答' });
  await first;
  expect((await History.get(user())).messages[1]).toMatchObject({
    content: '原执行的最终回答',
    failed: false,
    pending: false,
  });
});

test('replay commits interrupted pending before returning its terminal error', async () => {
  let complete;
  agent.run.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      })
  );
  const first = chat();
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
  database
    .prepare('UPDATE ai_chat_messages SET created_at = ?')
    .run(new Date(Date.now() - 181000).toISOString());
  await expect(chat()).rejects.toMatchObject({ code: 'AI_CHAT_INTERRUPTED' });
  expect(
    database.prepare("SELECT request_state FROM ai_chat_messages WHERE role = 'assistant'").get()
      .request_state
  ).toBe('failed');
  await expect(chat()).rejects.toMatchObject({ code: 'AI_CHAT_INTERRUPTED' });
  expect(agent.run).toHaveBeenCalledTimes(1);
  complete({ reply: '最终回答' });
  await first;
});

test('normal completed answers with old dates are never overwritten by pending expiry', async () => {
  const original = await chat();
  database.prepare('UPDATE ai_chat_messages SET created_at = ?').run('2026-01-01T00:00:00.000Z');
  const restored = await History.get(user());
  expect(restored.messages[1]).toMatchObject({
    content: original.reply,
    failed: false,
    pending: false,
  });
  expect((await chat()).reply).toBe(original.reply);
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('failed model call remains in history and does not rerun on the same identity', async () => {
  agent.run.mockRejectedValue(
    Object.assign(new Error('secret-key SELECT * FROM users'), { code: 'ECONNRESET' })
  );
  await expect(chat()).rejects.toMatchObject({ code: 'ECONNRESET' });
  const restored = await History.get(user());
  expect(restored.messages[1]).toMatchObject({ failed: true, pending: false });
  expect(restored.messages[1].content).not.toContain('secret-key');
  await expect(chat()).rejects.toMatchObject({ code: 'ECONNRESET' });
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('account ownership isolates history, identical client identities and clear', async () => {
  await chat(1, '账号7的提问');
  await chat(1, '账号8的提问', user(8));
  expect((await History.get(user())).messages[0].content).toBe('账号7的提问');
  expect((await History.get(user(8))).messages[0].content).toBe('账号8的提问');
  await History.clear(user());
  expect((await History.get(user())).messages).toEqual([]);
  expect((await History.get(user())).total).toBe(0);
  expect((await History.get(user(8))).messages).toHaveLength(2);
  expect((await History.get(user(8))).total).toBe(2);
});

test('clear advances generation and neither in-flight completion nor old UUID can resurrect history', async () => {
  let complete;
  agent.run.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      })
  );
  const first = chat();
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
  expect(await History.clear(user())).toEqual({ generation: 2 });
  complete({ reply: '不应复活的回答' });
  await expect(first).rejects.toMatchObject({ code: 'AI_HISTORY_CLEARED' });
  await expect(chat()).rejects.toMatchObject({ code: 'AI_HISTORY_CLEARED' });
  expect(await History.get(user())).toMatchObject({ messages: [], generation: 2 });
  expect(database.prepare('SELECT content,payload_json FROM ai_chat_messages').all()).toEqual([
    expect.objectContaining({ content: '', payload_json: null }),
    expect.objectContaining({ content: '', payload_json: null }),
  ]);
});

test('history pagination follows original timestamps and never includes another account cursor', async () => {
  await History.import(user(), {
    sourceKey: 'ordered-7',
    messages: [
      { id: 3, role: 'assistant', content: '第三条', createdAt: '2026-10-03T00:00:00Z' },
      { id: 1, role: 'user', content: '第一条', createdAt: '2026-10-01T00:00:00Z' },
      { id: 2, role: 'assistant', content: '第二条', createdAt: '2026-10-02T00:00:00Z' },
    ],
  });
  const page = await History.get(user(), { limit: '2' });
  expect(page.messages.map((item) => item.content)).toEqual(['第二条', '第三条']);
  expect(page.total).toBe(3);
  expect(page.hasMore).toBe(true);
  const older = await History.get(user(), { limit: 2, beforeId: page.nextCursor });
  expect(older.messages.map((item) => item.content)).toEqual(['第一条']);
  expect(older.total).toBe(3);
  expect(older.hasMore).toBe(false);
  expect((await History.get(user(8), { beforeId: page.nextCursor })).messages).toEqual([]);
  expect((await History.get(user(8), { beforeId: page.nextCursor })).total).toBe(0);
  expect(await History.get(user(), { beforeId: '99999999' })).toMatchObject({
    messages: [],
    total: 3,
    hasMore: false,
    nextCursor: null,
  });
});

test('total and latest cursor let an already loaded 30-message timeline cover 130 messages after another client adds 100', async () => {
  await History.import(user(), {
    sourceKey: 'first-client',
    messages: Array.from({ length: 30 }, (_, index) => ({
      id: index,
      role: index % 2 ? 'assistant' : 'user',
      content: `消息${index}`,
      createdAt: new Date(Date.UTC(2026, 9, 1) + index * 1000).toISOString(),
    })),
  });
  const first = await History.get(user(), { limit: 60 });
  expect(first).toMatchObject({ total: 30, hasMore: false, nextCursor: null });
  const loaded = new Map(first.messages.map((item) => [item.id, item]));
  await History.import(
    { user: { userId: 7, tokenVersion: 2 } },
    {
      sourceKey: 'second-client',
      messages: Array.from({ length: 100 }, (_, index) => ({
        id: index + 30,
        role: index % 2 ? 'assistant' : 'user',
        content: `消息${index + 30}`,
        createdAt: new Date(Date.UTC(2026, 10, 1) + index * 1000).toISOString(),
      })),
    }
  );
  const latest = await History.get(user(), { limit: 60 });
  expect(latest.total).toBe(130);
  expect(latest.messages).toHaveLength(60);
  latest.messages.forEach((item) => loaded.set(item.id, item));
  expect(loaded.size).toBe(90);
  let cursor = latest.nextCursor;
  while (loaded.size < latest.total) {
    expect(cursor).not.toBeNull();
    const older = await History.get(user(), { limit: 60, beforeId: cursor });
    expect(older.total).toBe(130);
    older.messages.forEach((item) => loaded.set(item.id, item));
    cursor = older.nextCursor;
  }
  const all = [...loaded.values()].sort(
    (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)
  );
  expect(all.map((item) => item.content)).toEqual(
    Array.from({ length: 130 }, (_, index) => `消息${index}`)
  );
});

test('legacy import is stable and cannot persist or trust caller-provided receipts or credentials', async () => {
  const input = {
    sourceKey: 'erp_ai_chat_history_7',
    messages: [
      { id: 'old-user', role: 'user', content: '旧提问', time: '08:35' },
      {
        id: 'old-assistant',
        role: 'assistant',
        content: '旧回答',
        toolUsed: 'create_purchase_requisition',
        toolResult: {
          success: true,
          executed: true,
          confirmationToken: 'legacy-secret',
          data: { requisitionNumber: 'FAKE-91' },
        },
      },
    ],
  };
  expect(await History.import(user(), input)).toEqual({ imported: 2, skipped: 0 });
  expect(await History.import(user(), input)).toEqual({ imported: 0, skipped: 2 });
  const restored = await History.get(user());
  expect(restored.messages[1].toolResult).toBeUndefined();
  expect(JSON.stringify(database.prepare('SELECT * FROM ai_chat_messages').all())).not.toContain(
    'legacy-secret'
  );
  expect(JSON.stringify(restored)).not.toContain('FAKE-91');
  expect(restored.messages[0].time).toBe('08:35');
});

test('cleared legacy identities are skipped instead of restoring deleted content', async () => {
  const input = { sourceKey: 'legacy', messages: [{ id: 'old', role: 'user', content: '旧提问' }] };
  await History.import(user(), input);
  await History.clear(user());
  expect(await History.import(user(), input)).toEqual({ imported: 0, skipped: 1 });
  expect((await History.get(user())).messages).toEqual([]);
});

test('verified completed operation import checks owner and current scope and strips stored credentials', async () => {
  const receipt = addOperation();
  receipt.toolResult.confirmationToken = 'server-old-token';
  database
    .prepare('UPDATE ai_operations SET response_json = ? WHERE id = ?')
    .run(JSON.stringify(receipt), operationId);
  expect(
    await History.import(user(8), {
      sourceKey: 'ops',
      messages: [{ role: 'user', content: '有效旧正文' }],
      operationIds: [operationId],
    })
  ).toEqual({ imported: 2, skipped: 0 });
  const foreign = await History.get(user(8));
  expect(foreign.messages[0].content).toBe('有效旧正文');
  expect(foreign.messages[1].content).toContain('无法核验');
  expect(foreign.messages[1].content).toContain(operationId);
  expect(foreign.messages[1].toolResult).toBeUndefined();
  expect(JSON.stringify(foreign)).not.toContain('PR-91');
  expect(
    await History.import(user(), { sourceKey: 'ops', messages: [], operationIds: [operationId] })
  ).toEqual({ imported: 1, skipped: 0 });
  const restored = await History.get(user());
  expect(restored.messages[0].toolResult.data.requisitionNumber).toBe('PR-91');
  expect(JSON.stringify(restored)).not.toContain('server-old-token');
});

test('temporary database errors still fail the entire legacy import before old content is acknowledged', async () => {
  pool.query.mockRejectedValueOnce(
    Object.assign(new Error('temporary database outage'), { code: 'ECONNRESET' })
  );
  await expect(
    History.import(user(), {
      sourceKey: 'legacy-outage',
      messages: [{ role: 'user', content: '不能丢弃的旧正文' }],
      operationIds: [operationId],
    })
  ).rejects.toMatchObject({ code: 'ECONNRESET' });
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_chat_messages').get().count).toBe(0);
});

test('pending history exposes only an operation identity, while fresh chat response may carry credentials', async () => {
  agent.run.mockResolvedValue({
    reply: '等待确认',
    toolUsed: 'add_bom_material',
    toolArgs: { productKeyword: 'PRODUCT', quantity: 731 },
    toolResult: {
      operationId,
      success: true,
      executed: false,
      awaitingConfirmation: true,
      type: 'mutation_preview',
      confirmationToken: 'fresh-secret',
      preview: { items: ['PART'] },
    },
  });
  const response = await chat();
  expect(response.historyMessages[1].toolResult.confirmationToken).toBe('fresh-secret');
  const restored = await History.get(user());
  expect(restored.messages[1].toolResult).toMatchObject({
    operationId,
    executed: false,
    awaitingConfirmation: true,
  });
  expect(restored.messages[1].toolResult.confirmationToken).toBeUndefined();
  expect(restored.messages[1].toolResult.preview).toBeUndefined();
  expect(restored.messages[1].toolArgs).toBeUndefined();
  expect(
    JSON.stringify(database.prepare('SELECT payload_json FROM ai_chat_messages').all())
  ).not.toContain('fresh-secret');
});

test('automatic pending import retains a recovery identity without reviving confirmation or executing the operation', async () => {
  addPendingOperation();
  const before = database.prepare('SELECT * FROM ai_operations WHERE id = ?').get(operationId);
  await History.import(user(), {
    sourceKey: 'automatic-pending',
    messages: [],
    operationIds: [operationId],
  });
  const restored = await History.get(user());
  expect(restored.messages).toHaveLength(1);
  expect(restored.messages[0].toolResult).toEqual({
    operationId,
    success: false,
    executed: false,
    requiresUserAction: false,
    transactionCommitted: null,
    type: 'operation_recovery',
    message: '原操作结果尚未核实，请核对原操作结果。',
  });
  expect(restored.messages[0].content).toContain('尚未核实');
  expect(restored.messages[0].toolArgs).toBeUndefined();
  expect(JSON.stringify(restored)).not.toMatch(
    /confirmation|awaiting|expiresAt|preview|internal-secret/
  );
  expect(database.prepare('SELECT * FROM ai_operations WHERE id = ?').get(operationId)).toEqual(
    before
  );
  expect(agent.run).not.toHaveBeenCalled();
});

test('legacy manual pending import keeps its existing preview compatibility', async () => {
  addPendingOperation(false);
  await History.import(user(), {
    sourceKey: 'manual-pending',
    messages: [],
    operationIds: [operationId],
  });
  const restored = await History.get(user());
  expect(restored.messages[0].toolResult).toMatchObject({
    operationId,
    executed: false,
    type: 'mutation_preview',
    awaitingConfirmation: true,
  });
  expect(JSON.stringify(restored)).not.toMatch(/confirmationToken|internal-secret|expiresAt/);
  expect(
    database.prepare('SELECT status FROM ai_operations WHERE id = ?').get(operationId).status
  ).toBe('pending');
  expect(agent.run).not.toHaveBeenCalled();
});

test('GET repairs a stored automatic preview into recovery without completing the pending operation', async () => {
  agent.run.mockResolvedValue({
    reply: '旧的待确认提示',
    toolUsed: 'create_purchase_requisition',
    toolArgs: { materialKeyword: 'PART', quantity: 3 },
    toolResult: {
      operationId,
      success: true,
      executed: false,
      type: 'mutation_preview',
      awaitingConfirmation: true,
      confirmationToken: 'stale-automatic-token',
      expiresAt: '2030-01-01T00:00:00.000Z',
      preview: { quantity: 3 },
    },
  });
  const first = await chat();
  addPendingOperation();
  const before = database.prepare('SELECT * FROM ai_operations WHERE id = ?').get(operationId);
  const restored = await History.get(user());
  expect(restored.messages[1].id).toBe(first.historyMessages[1].id);
  expect(restored.messages[1].toolResult).toMatchObject({
    operationId,
    type: 'operation_recovery',
    transactionCommitted: null,
  });
  expect(restored.messages[1].content).toContain('尚未核实');
  expect(restored.messages[1].toolArgs).toBeUndefined();
  const stored = database
    .prepare("SELECT payload_json FROM ai_chat_messages WHERE role = 'assistant'")
    .get();
  expect(JSON.stringify(restored)).not.toMatch(
    /confirmation|awaiting|expiresAt|preview|stale-automatic-token/
  );
  expect(stored.payload_json).not.toMatch(
    /confirmation|awaiting|expiresAt|preview|stale-automatic-token/
  );
  expect(database.prepare('SELECT * FROM ai_operations WHERE id = ?').get(operationId)).toEqual(
    before
  );
  expect(agent.run).toHaveBeenCalledTimes(1);
});

test('an automatic non-execution receipt updates the same row and the next model context truthfully', async () => {
  agent.run.mockResolvedValue({
    reply: '提交结果待核实',
    toolUsed: 'create_purchase_requisition',
    toolResult: { operationId, success: false, executed: false, transactionCommitted: null },
  });
  const first = await chat();
  const receipt = addOperation(operationId, 7, notExecutedReceipt());
  const projection = await History.updateOperation(operationId, receipt, user());
  expect(projection.messages).toHaveLength(1);
  expect(projection.messages[0].id).toBe(first.historyMessages[1].id);
  expect(projection.messages[0].toolResult).toEqual(receipt.toolResult);
  expect(projection.messages[0].content).toBe(receipt.reply);
  await History.updateOperation(operationId, receipt, user());
  expect((await History.get(user())).messages).toHaveLength(2);
  const stored = JSON.parse(
    database.prepare("SELECT payload_json FROM ai_chat_messages WHERE role = 'assistant'").get()
      .payload_json
  );
  expect(stored.toolResult).toEqual(receipt.toolResult);
  expect(JSON.stringify(stored)).not.toMatch(/awaitingConfirmation|confirmationToken|expiresAt/);
  agent.run.mockResolvedValue({ reply: '下一轮回答' });
  await chat(2, '刚才执行了吗？');
  const previousAnswer = agent.run.mock.calls[1][0].history.find(
    (item) => item.role === 'assistant'
  );
  expect(previousAnswer.content).toBe(receipt.reply);
  expect(previousAnswer.content).not.toContain('已创建');
});

test.each(['GET', 'UUID replay'])(
  'a durable non-execution receipt repairs history through %s without another execution',
  async (mode) => {
    agent.run.mockResolvedValue({
      reply: '旧操作结果暂未返回',
      toolUsed: 'create_purchase_requisition',
      toolResult: { operationId, success: false, executed: false, transactionCommitted: null },
    });
    const first = await chat();
    const receipt = addOperation(operationId, 7, notExecutedReceipt());
    const result = mode === 'GET' ? await History.get(user()) : await chat();
    const messages = result.messages || result.historyMessages;
    expect(messages[1].id).toBe(first.historyMessages[1].id);
    expect(messages[1].toolResult).toEqual(receipt.toolResult);
    expect(messages[1].content).toBe(receipt.reply);
    expect(agent.run).toHaveBeenCalledTimes(1);
    expect(database.prepare('SELECT COUNT(*) AS total FROM ai_chat_messages').get().total).toBe(2);
    const stored = database
      .prepare("SELECT content, payload_json FROM ai_chat_messages WHERE role = 'assistant'")
      .get();
    expect(stored.content).toBe(receipt.reply);
    expect(JSON.parse(stored.payload_json).toolResult).toEqual(receipt.toolResult);
  }
);

test('non-execution in a mixed turn preserves companion query facts and removes pending confirmation text', async () => {
  const queryResult = { success: true, data: [{ materialCode: 'PART-42', quantity: 42 }] };
  agent.run.mockResolvedValue({
    reply: '库存42；确认后保存草稿',
    toolUsed: 'query_inventory_stock, create_purchase_requisition',
    toolResult: [
      { tool: 'query_inventory_stock', args: { keyword: 'PART-42' }, result: queryResult },
      {
        tool: 'create_purchase_requisition',
        result: { operationId, success: false, executed: false, transactionCommitted: null },
      },
    ],
  });
  const first = await chat();
  const receipt = addOperation(operationId, 7, notExecutedReceipt());
  const projection = await History.updateOperation(operationId, receipt, user());
  expect(projection.messages[0].id).toBe(first.historyMessages[1].id);
  expect(projection.messages[0].toolResult[0].result).toEqual(queryResult);
  expect(projection.messages[0].toolResult[1].result).toEqual(receipt.toolResult);
  expect(projection.messages[0].content).toContain('PART-42');
  expect(projection.messages[0].content).toContain('原操作未提交');
  expect(projection.messages[0].content).not.toContain('确认后保存');
  const restored = await History.get(user());
  expect(restored.messages[1].toolResult[1].result.success).toBe(false);
});

test('withdrawn permissions or scope preserve rows but hide old business facts and exclude them from context', async () => {
  agent.run.mockResolvedValue({
    reply: '库存42',
    toolUsed: 'query_inventory_stock',
    toolResult: { success: true, data: { quantity: 42 } },
  });
  await chat();
  grantList = [];
  const denied = await History.get(user());
  expect(denied.messages).toHaveLength(2);
  expect(denied.messages[1].restricted).toBe(true);
  expect(denied.messages[1].content).not.toContain('42');
  expect(denied.messages[1].toolResult).toBeUndefined();
  agent.run.mockResolvedValue({ reply: '新回答' });
  await chat(2, '新问题');
  expect(agent.run.mock.calls[1][0].history.some((item) => item.content.includes('库存42'))).toBe(
    false
  );
  grantList = ['inventory:stock:view', 'basedata:boms:create', 'purchase:requisitions:create'];
  expect((await History.get(user())).messages[1].restricted).toBe(false);
  currentScope.departmentId = 9;
  expect((await History.get(user())).messages[1].restricted).toBe(true);
});

test('operation confirmation updates the same assistant row and next server context contains the final receipt', async () => {
  agent.run.mockResolvedValue({
    reply: '确认后才保存草稿',
    toolUsed: 'create_purchase_requisition',
    toolResult: {
      operationId,
      success: true,
      executed: false,
      type: 'mutation_preview',
      awaitingConfirmation: true,
    },
  });
  const first = await chat();
  const receipt = addOperation();
  await History.updateOperation(operationId, receipt, user());
  const restored = await History.get(user());
  expect(restored.messages[1].id).toBe(first.historyMessages[1].id);
  expect(restored.messages[1].content).toContain('PR-91');
  expect(restored.messages[1].toolResult.executed).toBe(true);
  await History.updateOperation(operationId, receipt, user());
  expect((await History.get(user())).messages).toHaveLength(2);
  agent.run.mockResolvedValue({ reply: '下轮回答' });
  await chat(2, '后续问题');
  expect(agent.run.mock.calls[1][0].history.some((item) => item.content.includes('PR-91'))).toBe(
    true
  );
});

test('GET repairs a committed operation when the history synchronization hook was unavailable', async () => {
  agent.run.mockResolvedValue({
    reply: '旧预览',
    toolUsed: 'create_purchase_requisition',
    toolResult: {
      operationId,
      success: true,
      executed: false,
      type: 'mutation_preview',
      awaitingConfirmation: true,
    },
  });
  await chat();
  addOperation();
  const restored = await History.get(user());
  expect(restored.messages[1].content).toContain('PR-91');
  expect(restored.messages[1].toolResult.executed).toBe(true);
  expect(
    database.prepare("SELECT content FROM ai_chat_messages WHERE role = 'assistant'").get().content
  ).toContain('PR-91');
});

test('chat UUID replay synchronizes the committed receipt without another model call or new rows', async () => {
  agent.run.mockResolvedValue({
    reply: '确认后才保存草稿',
    toolUsed: 'create_purchase_requisition',
    toolResult: {
      operationId,
      success: true,
      executed: false,
      type: 'mutation_preview',
      awaitingConfirmation: true,
      confirmationToken: 'preview-secret',
    },
  });
  const first = await chat();
  const receipt = addOperation();
  receipt.toolResult.confirmationToken = 'stored-secret';
  database
    .prepare('UPDATE ai_operations SET response_json = ? WHERE id = ?')
    .run(JSON.stringify(receipt), operationId);

  const replay = await chat();
  expect(agent.run).toHaveBeenCalledTimes(1);
  expect(replay.historyMessages.map((item) => item.id)).toEqual(
    first.historyMessages.map((item) => item.id)
  );
  expect(replay.reply).toContain('PR-91');
  expect(replay.toolResult).toMatchObject({ executed: true, operationId });
  expect(JSON.stringify(replay)).not.toMatch(/preview-secret|stored-secret|confirmationToken/);
  expect(database.prepare('SELECT COUNT(*) AS total FROM ai_chat_messages').get().total).toBe(2);
  expect(
    database.prepare("SELECT content FROM ai_chat_messages WHERE role = 'assistant'").get().content
  ).toContain('PR-91');
});

test.each(['permission', 'record access'])(
  'chat UUID replay applies current %s to the latest committed receipt',
  async (change) => {
    agent.run.mockResolvedValue({
      reply: '旧预览',
      toolUsed: 'create_purchase_requisition',
      toolResult: {
        operationId,
        success: true,
        executed: false,
        type: 'mutation_preview',
      },
    });
    await chat();
    addOperation();
    if (change === 'permission') grantList = [];
    else scopes.assertRecordAccess.mockResolvedValue(false);

    const replay = await chat();
    expect(agent.run).toHaveBeenCalledTimes(1);
    expect(replay.restricted).toBe(true);
    expect(replay.reply).not.toContain('PR-91');
    expect(replay.toolResult).toBeUndefined();
    expect(replay.historyMessages[1].restricted).toBe(true);
    expect(replay.historyMessages[1].toolResult).toBeUndefined();
  }
);

test('confirming one mixed-turn operation preserves query facts in the same row and the next model context', async () => {
  const queryResult = {
    success: true,
    data: [{ materialCode: 'PART-42', materialName: '电缆', quantity: 42, unitName: '米' }],
    note: '仅展示当前筛选下第一页，汇总范围以返回数据为准',
  };
  agent.run.mockResolvedValue({
    reply: 'PART-42 库存为 42 米。申购 3 米尚未执行，请确认。',
    toolUsed: 'query_inventory_stock, create_purchase_requisition',
    toolResult: [
      { tool: 'query_inventory_stock', args: { keyword: 'PART-42' }, result: queryResult },
      {
        tool: 'create_purchase_requisition',
        args: { materialKeyword: 'PART-42', quantity: 3 },
        result: {
          operationId,
          success: true,
          executed: false,
          type: 'mutation_preview',
          message: '申购 3 米尚未执行，请确认。',
        },
      },
    ],
  });
  const first = await chat();
  const projection = await History.updateOperation(operationId, addOperation(), user());
  expect(projection.generation).toBe(1);
  expect(projection.messages).toHaveLength(1);
  expect(projection.messages[0]).toMatchObject({
    id: first.historyMessages[1].id,
    clientMessageId: uuid(1),
    role: 'assistant',
    pending: false,
  });
  expect(projection.messages[0].content).toContain('| PART-42 | 电缆 | - | 42 | 米 |');
  expect(projection.messages[0].content).toContain('PR-91');
  const restored = await History.get(user());
  const assistant = restored.messages.find((item) => item.role === 'assistant');
  expect(assistant.id).toBe(first.historyMessages[1].id);
  expect(assistant.toolResult[0].result).toEqual(queryResult);
  expect(assistant.toolResult[1].result.executed).toBe(true);
  expect(assistant.content).toContain('| PART-42 | 电缆 | - | 42 | 米 |');
  expect(assistant.content).toContain('PR-91');
  expect(assistant.content).not.toContain('query_inventory_stock');
  expect(assistant.content).not.toContain('申购 3 米尚未执行');

  agent.run.mockResolvedValue({ reply: '后续回答' });
  await chat(2, '刚才的库存和申请结果是什么？');
  const nextHistory = agent.run.mock.calls[1][0].history;
  const priorAnswer = nextHistory.find((item) => item.role === 'assistant').content;
  expect(priorAnswer).toContain('| PART-42 | 电缆 | - | 42 | 米 |');
  expect(priorAnswer).toContain('PR-91');
});

test('mixed-turn receipt synchronization preserves a navigation message and destination', async () => {
  const navigation = {
    success: true,
    executed: false,
    type: 'navigation',
    message: '可以前往该业务页面查看',
    targetName: '库存查询',
    targetRoute: '/inventory/stock',
  };
  agent.run.mockResolvedValue({
    reply: '前往库存查询；采购申请待确认',
    toolUsed: 'system_navigation, create_purchase_requisition',
    toolResult: [
      { tool: 'system_navigation', args: { pageName: '库存查询' }, result: navigation },
      {
        tool: 'create_purchase_requisition',
        args: { materialKeyword: 'PART', quantity: 3 },
        result: { operationId, success: true, executed: false, type: 'mutation_preview' },
      },
    ],
  });
  await chat();
  await History.updateOperation(operationId, addOperation(), user());

  const assistant = (await History.get(user())).messages[1];
  expect(assistant.toolResult[0].result).toEqual(navigation);
  expect(assistant.content).toContain('可以前往该业务页面查看');
  expect(assistant.content).toContain('[前往库存查询](/inventory/stock)');
  expect(assistant.content).toContain('PR-91');
  expect(assistant.content).not.toContain('暂无');
});

test('an operation history projection cannot restore cleared messages and returns the current generation', async () => {
  agent.run.mockResolvedValue({
    reply: '待确认的采购申请',
    toolUsed: 'create_purchase_requisition',
    toolResult: { operationId, success: true, executed: false, type: 'mutation_preview' },
  });
  await chat();
  const receipt = addOperation();
  const cleared = await History.clear(user());
  const projection = await History.updateOperation(operationId, receipt, user());
  expect(projection).toEqual({ generation: cleared.generation, messages: [] });
  expect((await History.get(user())).messages).toEqual([]);
  expect(
    database.prepare("SELECT COUNT(*) AS total FROM ai_chat_messages WHERE content <> ''").get()
      .total
  ).toBe(0);
});

test('operation history projections hide content after an authorization change and isolate the current account', async () => {
  agent.run.mockResolvedValue({
    reply: '待确认的采购申请',
    toolUsed: 'create_purchase_requisition',
    toolResult: { operationId, success: true, executed: false, type: 'mutation_preview' },
  });
  const own = await chat();
  const other = await chat(1, '另一个账号的申请', user(8));
  const receipt = addOperation();
  grantList = [];

  const projection = await History.updateOperation(operationId, receipt, user());
  expect(projection.messages).toHaveLength(1);
  expect(projection.messages[0].id).toBe(own.historyMessages[1].id);
  expect(projection.messages[0].restricted).toBe(true);
  expect(projection.messages[0].content).not.toContain('PR-91');
  expect(projection.messages[0].toolResult).toBeUndefined();
  expect(
    database
      .prepare('SELECT content FROM ai_chat_messages WHERE id = ?')
      .get(other.historyMessages[1].id).content
  ).toBe('待确认的采购申请');
});

test('multi-tool final receipt replaces only its matching operation and strips nested credentials', async () => {
  agent.run.mockResolvedValue({
    reply: '两个预览',
    toolUsed: 'add_bom_material, create_purchase_requisition',
    toolResult: [
      {
        tool: 'add_bom_material',
        args: {},
        result: {
          operationId: uuid(800),
          success: true,
          executed: false,
          type: 'mutation_preview',
          awaitingConfirmation: true,
          confirmationToken: 'first-secret',
        },
      },
      {
        tool: 'create_purchase_requisition',
        args: {},
        result: {
          operationId,
          success: true,
          executed: false,
          type: 'mutation_preview',
          awaitingConfirmation: true,
          confirmation_token: 'second-secret',
        },
      },
    ],
  });
  await chat();
  const projection = await History.updateOperation(operationId, addOperation(), user());
  expect(projection.messages).toHaveLength(1);
  expect(projection.messages[0].toolResult[0].result).toMatchObject({
    operationId: uuid(800),
    type: 'mutation_preview',
    awaitingConfirmation: true,
    executed: false,
  });
  expect(projection.messages[0].toolResult[0].args).toBeUndefined();
  expect(projection.messages[0].toolResult[1].result.executed).toBe(true);
  expect(JSON.stringify(projection)).not.toMatch(/first-secret|second-secret|confirmationToken/);
  const restored = await History.get(user());
  expect(restored.messages[1].toolResult[0].result.executed).toBe(false);
  expect(restored.messages[1].toolResult[1].result.executed).toBe(true);
  expect(restored.messages[1].content).toContain('PR-91');
  expect(
    JSON.stringify(database.prepare('SELECT payload_json FROM ai_chat_messages').all())
  ).not.toMatch(/first-secret|second-secret/);
});

test.each([
  { message: 'x', clientMessageId: 'not-uuid' },
  { message: '', clientMessageId: uuid(1) },
  { message: 'x', clientMessageId: uuid(1), history: [{ role: 'system', content: 'x' }] },
])('invalid chat input is rejected before persistence or model call', async (input) => {
  await expect(History.chat(input, user())).rejects.toMatchObject({ statusCode: 400 });
  expect(pool.getConnection).not.toHaveBeenCalled();
  expect(agent.run).not.toHaveBeenCalled();
});

test('invalid import and missing account are rejected without storing any content', async () => {
  await expect(
    History.import(user(), { sourceKey: 'old', messages: [{ role: 'system', content: 'x' }] })
  ).rejects.toMatchObject({ statusCode: 400 });
  await expect(History.get({ user: { id: 'invalid' } })).rejects.toMatchObject({ statusCode: 401 });
  await expect(History.clear({})).rejects.toMatchObject({ statusCode: 401 });
  expect(database.prepare('SELECT COUNT(*) AS count FROM ai_chat_messages').get().count).toBe(0);
});
