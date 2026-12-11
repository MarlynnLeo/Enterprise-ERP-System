jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn(),
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({
  createChatCompletion: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const UnifiedAIClient = require('../../src/services/ai/UnifiedAIClient');
const {
  validateSafeQuery,
  validateWriteQuery,
  prepareSafeQuerySql,
} = require('../../src/services/ai/ErpSqlGuard');
const {
  executeTool,
  validateInternalApiPath,
  confirmWriteSqlOperation,
  cancelWriteSqlOperation,
} = require('../../src/services/ai/KaconErpTools');
const AIAgentService = require('../../src/services/ai/AIAgentService');

beforeEach(() => {
  jest.resetAllMocks();
});

describe('ErpSqlGuard', () => {
  test('allows valid SELECT, COUNT(*), WITH CTE, and SHOW CREATE while rejecting SELECT * and writes', () => {
    expect(validateSafeQuery('SELECT id, code, name FROM materials WHERE status = 1')).toEqual({
      valid: true,
    });
    expect(validateSafeQuery('SELECT COUNT(*) AS total FROM sales_orders')).toEqual({
      valid: true,
    });
    expect(
      validateSafeQuery('WITH s AS (SELECT id FROM sales_orders) SELECT id FROM s LIMIT 10')
    ).toEqual({ valid: true });
    expect(validateSafeQuery('SHOW CREATE TABLE materials')).toEqual({ valid: true });

    expect(validateSafeQuery('SELECT * FROM materials').valid).toBe(false);
    expect(validateSafeQuery('DELETE FROM materials WHERE id = 1').valid).toBe(false);
    expect(validateSafeQuery('DROP TABLE materials').valid).toBe(false);
    expect(validateSafeQuery('SELECT id FROM materials; SELECT id FROM users').valid).toBe(false);
  });

  test('appends LIMIT 50 only when top-level LIMIT is absent', () => {
    expect(prepareSafeQuerySql('SELECT id, name FROM materials;')).toBe(
      'SELECT id, name FROM materials LIMIT 50'
    );
    expect(prepareSafeQuerySql('SELECT id, name FROM materials LIMIT 10')).toBe(
      'SELECT id, name FROM materials LIMIT 10'
    );
  });

  test('validateWriteQuery forbids DDL and unguarded UPDATE/DELETE without top-level WHERE', () => {
    expect(validateWriteQuery('DROP TABLE materials').valid).toBe(false);
    expect(validateWriteQuery('TRUNCATE TABLE materials').valid).toBe(false);
    expect(validateWriteQuery('UPDATE materials SET status = 0').valid).toBe(false);
    expect(validateWriteQuery('DELETE FROM materials').valid).toBe(false);
    expect(
      validateWriteQuery('UPDATE materials SET status = 0 WHERE id = 1001')
    ).toEqual({ valid: true, operation: 'UPDATE' });
    expect(
      validateWriteQuery("INSERT INTO system_settings (`key`, value) VALUES ('k', 'v')")
    ).toEqual({ valid: true, operation: 'INSERT' });
  });
});

describe('KaconErpTools security boundaries', () => {
  test('validateInternalApiPath allows /api/* and blocks /api/ai-agent recursion or traversal', () => {
    expect(validateInternalApiPath('/api/base-data/materials')).toBe('/api/base-data/materials');
    expect(() => validateInternalApiPath('/api/ai-agent/chat')).toThrow();
    expect(() => validateInternalApiPath('https://evil.example/api/x')).toThrow();
    expect(() => validateInternalApiPath('/api/../etc/passwd')).toThrow();
  });

  test('erp_execute_write_sql rejects non-admin users', async () => {
    PermissionService.isAdmin.mockResolvedValue(false);
    const result = await executeTool(
      'erp_execute_write_sql',
      { sql: 'UPDATE materials SET remark = "x" WHERE id = 1', reason: '测试' },
      { req: { user: { id: 9, username: 'staff' } }, dbPool: pool }
    );
    expect(result.ok).toBe(false);
    expect(result.error).toContain('仅限管理员');
    expect(pool.query).not.toHaveBeenCalled();
  });

  test('erp_execute_write_sql creates a pending confirmation card for admin without executing immediately', async () => {
    PermissionService.isAdmin.mockResolvedValue(true);
    pool.query.mockResolvedValueOnce([{ affectedRows: 1 }]);
    const result = await executeTool(
      'erp_execute_write_sql',
      {
        sql: "UPDATE materials SET remark = '已核对' WHERE id = 101",
        reason: '更新物料备注',
        affectedSummary: '影响 1 条物料记录（id=101）',
      },
      { req: { user: { id: 1, username: 'admin' } }, dbPool: pool }
    );
    expect(result.ok).toBe(true);
    expect(result.pendingConfirmation).toBe(true);
    expect(result.pendingOperation).toMatchObject({
      operation: 'UPDATE',
      status: 'pending',
      reason: '更新物料备注',
    });
    expect(result.pendingOperation.confirmationToken).toMatch(/^[a-f0-9]{48}$/);
    // Only inserted into ai_operations, did not execute the UPDATE against materials
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toContain('INSERT INTO ai_operations');
  });

  test('confirmWriteSqlOperation validates admin + token + atomic claim before executing SQL', async () => {
    const opId = '11111111-1111-4111-8111-111111111111';
    const token = 'a'.repeat(48);
    PermissionService.isAdmin.mockResolvedValue(true);
    pool.query
      .mockResolvedValueOnce([
        [
          {
            id: opId,
            user_id: 1,
            tool_name: 'erp_execute_write_sql',
            args_json: JSON.stringify({
              sql: "UPDATE materials SET remark = 'ok' WHERE id = 101",
              operation: 'UPDATE',
              reason: '核对备注',
            }),
            confirmation_token: token,
            status: 'pending',
            expires_at: new Date(Date.now() + 60_000),
          },
        ],
      ])
      .mockResolvedValueOnce([{ affectedRows: 1 }]) // claim
      .mockResolvedValueOnce([{ affectedRows: 1, changedRows: 1 }]) // actual write SQL
      .mockResolvedValueOnce([{ affectedRows: 1 }]); // persist completed status

    const receipt = await confirmWriteSqlOperation(opId, token, { user: { id: 1 } }, pool);
    expect(receipt).toMatchObject({
      operationId: opId,
      status: 'completed',
      operation: 'UPDATE',
      affectedRows: 1,
    });

    // Reject wrong token
    pool.query.mockResolvedValueOnce([
      [
        {
          id: opId,
          user_id: 1,
          tool_name: 'erp_execute_write_sql',
          args_json: '{}',
          confirmation_token: token,
          status: 'pending',
          expires_at: new Date(Date.now() + 60_000),
        },
      ],
    ]);
    await expect(
      confirmWriteSqlOperation(opId, 'b'.repeat(48), { user: { id: 1 } }, pool)
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  test('cancelWriteSqlOperation transitions pending operation to cancelled', async () => {
    const opId = '22222222-2222-4222-8222-222222222222';
    pool.query
      .mockResolvedValueOnce([[{ id: opId, user_id: 1, status: 'pending' }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);
    const res = await cancelWriteSqlOperation(opId, { user: { id: 1 } }, pool);
    expect(res).toMatchObject({ operationId: opId, status: 'cancelled' });
  });
});

describe('AIAgentService multi-turn Tool-Calling loop', () => {
  test('executes tool calls in loop and returns structured toolSteps with final answer', async () => {
    UnifiedAIClient.createChatCompletion
      .mockResolvedValueOnce({
        model: 'deepseek-v4.1-flash-1017',
        content: '',
        toolCalls: [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: 'erp_list_tables',
              arguments: JSON.stringify({ keyword: 'sales' }),
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        model: 'deepseek-v4.1-flash-1017',
        content: 'HRF-HD62YB MR 共成交 3 笔订单，合计数量 150 个，销售额 ¥18,500.00。',
        toolCalls: [],
      });

    const fakeExecuteTool = jest.fn().mockResolvedValue({
      ok: true,
      tableCount: 2,
      tables: [
        { name: 'sales_orders', rows: 120, comment: '销售订单' },
        { name: 'sales_order_items', rows: 450, comment: '销售订单明细' },
      ],
    });

    const result = await AIAgentService.chat({
      message: 'HRF-HD62YB MR 帮我看看销售和销售额',
      req: { user: { id: 1, username: 'admin', role: 'admin' } },
      executeToolImpl: fakeExecuteTool,
    });

    expect(fakeExecuteTool).toHaveBeenCalledWith(
      'erp_list_tables',
      { keyword: 'sales' },
      expect.objectContaining({ req: expect.any(Object) })
    );
    expect(result.model).toBe('deepseek-v4.1-flash-1017');
    expect(result.reply).toContain('¥18,500.00');
    expect(result.toolSteps).toHaveLength(1);
    expect(result.toolSteps[0]).toMatchObject({
      name: 'erp_list_tables',
      ok: true,
      summary: '匹配到 2 张表',
    });
  });
});
