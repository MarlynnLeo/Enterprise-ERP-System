jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn(),
  getUserPermissions: jest.fn(),
}));
jest.mock('../../src/services/system/AuditLogService', () => ({
  log: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({
  createChatCompletion: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { pool } = require('../../src/config/db');
const PermissionService = require('../../src/services/PermissionService');
const AuditLogService = require('../../src/services/system/AuditLogService');
const UnifiedAIClient = require('../../src/services/ai/UnifiedAIClient');
const {
  ErpSqlGuard,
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
  AuditLogService.log.mockResolvedValue(true);
  PermissionService.getUserPermissions.mockResolvedValue([]);
});

describe('ErpSqlGuard (P0 & P1 SQL hardening)', () => {
  test('allows valid SELECT, COUNT(*), arithmetic *, WITH CTE, and SHOW CREATE while rejecting SELECT *, t.*, and writes', () => {
    expect(validateSafeQuery('SELECT id, code, name FROM materials WHERE status = 1')).toEqual({
      valid: true,
    });
    expect(validateSafeQuery('SELECT COUNT(*) AS total FROM sales_orders')).toEqual({
      valid: true,
    });
    expect(
      validateSafeQuery('SELECT id, quantity * 2 AS doubled_qty FROM production_plans LIMIT 10')
    ).toEqual({ valid: true });
    expect(
      validateSafeQuery('WITH s AS (SELECT id FROM sales_orders) SELECT id FROM s LIMIT 10')
    ).toEqual({ valid: true });
    expect(validateSafeQuery('SHOW CREATE TABLE materials')).toEqual({ valid: true });

    expect(validateSafeQuery('SELECT * FROM materials').valid).toBe(false);
    expect(validateSafeQuery('SELECT m.* FROM materials m').valid).toBe(false);
    expect(validateSafeQuery('SELECT id, * FROM materials').valid).toBe(false);
    expect(validateSafeQuery('DELETE FROM materials WHERE id = 1').valid).toBe(false);
    expect(validateSafeQuery('DROP TABLE materials').valid).toBe(false);
    expect(validateSafeQuery('SELECT id FROM materials; SELECT id FROM users').valid).toBe(false);
  });

  test('strips MySQL # comments, backticks, and blocks restricted tables, credential columns, and SLEEP()', () => {
    expect(validateSafeQuery('SELECT id FROM materials # trailing comment\n WHERE id = 1')).toEqual(
      { valid: true }
    );
    expect(validateSafeQuery('SELECT `password` FROM `users`', { isAdmin: true }).valid).toBe(
      false
    );
    expect(validateSafeQuery('SELECT id FROM `ai_operations`', { isAdmin: true }).valid).toBe(
      false
    );
    expect(validateSafeQuery('SELECT id FROM system_settings', { isAdmin: true }).valid).toBe(
      false
    );
    expect(validateSafeQuery('SELECT SLEEP(5) FROM materials').valid).toBe(false);
    expect(validateSafeQuery('SELECT id FROM materials FOR UPDATE').valid).toBe(false);
  });

  test('enforces non-admin table & price column isolation while allowing authorized price scopes', () => {
    const basicStaffCtx = {
      isAdmin: false,
      priceCapabilities: { all: false, sales: false, purchase: false, general: false },
    };
    const salesStaffCtx = {
      isAdmin: false,
      priceCapabilities: { all: false, sales: true, purchase: false, general: false },
    };
    const adminCtx = {
      isAdmin: true,
      priceCapabilities: { all: true, sales: true, purchase: true, general: true },
    };

    expect(validateSafeQuery('SELECT id, code, name FROM materials', basicStaffCtx)).toEqual({
      valid: true,
    });
    expect(validateSafeQuery('SELECT id, username FROM users', basicStaffCtx).valid).toBe(false);
    expect(validateSafeQuery('SELECT id, username FROM users', adminCtx)).toEqual({ valid: true });

    expect(validateSafeQuery('SELECT id, entry_no FROM gl_entries', basicStaffCtx).valid).toBe(
      false
    );
    expect(
      validateSafeQuery('SELECT SUM(total_amount) AS cnt FROM sales_orders', basicStaffCtx).valid
    ).toBe(false);

    // Sales price permission can query sales amount on sales_orders, but NOT purchase amounts/cost columns or GL tables
    expect(
      validateSafeQuery('SELECT SUM(total_amount) AS revenue FROM sales_orders', salesStaffCtx)
    ).toEqual({ valid: true });
    expect(
      validateSafeQuery('SELECT SUM(total_amount) AS spend FROM purchase_orders', salesStaffCtx)
        .valid
    ).toBe(false);
    expect(
      validateSafeQuery('SELECT id, purchase_price FROM materials', salesStaffCtx).valid
    ).toBe(false);
    expect(validateSafeQuery('SELECT id, entry_no FROM gl_entries', salesStaffCtx).valid).toBe(
      false
    );
  });

  test('appends LIMIT 50 and optional MAX_EXECUTION_TIME hint cleanly', () => {
    expect(prepareSafeQuerySql('SELECT id, name FROM materials;')).toBe(
      'SELECT id, name FROM materials LIMIT 50'
    );
    expect(prepareSafeQuerySql('SELECT id, name FROM materials LIMIT 10')).toBe(
      'SELECT id, name FROM materials LIMIT 10'
    );
    expect(
      prepareSafeQuerySql('SELECT id, name FROM materials LIMIT 10', { withTimeoutHint: true })
    ).toBe('SELECT /*+ MAX_EXECUTION_TIME(8000) */ id, name FROM materials LIMIT 10');
  });

  test('executeSafeQuery runs inside START TRANSACTION READ ONLY and releases connection', async () => {
    const mockConn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[]]) // START TRANSACTION READ ONLY
        .mockResolvedValueOnce([[{ id: 1, code: 'M1', unit_price: 99.5 }], [{ name: 'id' }, { name: 'code' }, { name: 'unit_price' }]])
        .mockResolvedValueOnce([[]]), // ROLLBACK
      release: jest.fn(),
    };
    const mockPool = { getConnection: jest.fn().mockResolvedValue(mockConn) };
    const basicStaffCtx = {
      isAdmin: false,
      priceCapabilities: { all: false, sales: false, purchase: false, general: false },
    };

    const res = await ErpSqlGuard.executeSafeQuery(
      'SELECT id, code FROM materials WHERE id = 1',
      mockPool,
      basicStaffCtx
    );
    expect(res.ok).toBe(true);
    expect(mockConn.query.mock.calls[0][0]).toBe('START TRANSACTION READ ONLY');
    expect(mockConn.query.mock.calls[1][0]).toContain('MAX_EXECUTION_TIME(8000)');
    expect(mockConn.query.mock.calls[2][0]).toBe('ROLLBACK');
    // Defense-in-depth desensitizer masks unexpected price keys in result rows
    expect(res.rows[0].unit_price).toBe('***');
    expect(mockConn.release).toHaveBeenCalledTimes(1);
  });

  test('validateWriteQuery blocks DDL, protected statutory/auth tables, missing WHERE, and WHERE 1=1 tautologies', () => {
    expect(validateWriteQuery('DROP TABLE materials').valid).toBe(false);
    expect(validateWriteQuery('TRUNCATE TABLE materials').valid).toBe(false);
    expect(validateWriteQuery('UPDATE materials SET status = 0').valid).toBe(false);
    expect(validateWriteQuery('DELETE FROM materials').valid).toBe(false);
    expect(validateWriteQuery('UPDATE materials SET status = 0 WHERE 1=1').valid).toBe(false);
    expect(
      validateWriteQuery('UPDATE materials SET status = 0 WHERE id = 1001 OR 1 = 1').valid
    ).toBe(false);
    expect(validateWriteQuery("UPDATE users SET role = 'admin' WHERE id = 2").valid).toBe(false);
    expect(validateWriteQuery('DELETE FROM audit_logs WHERE id = 1').valid).toBe(false);
    expect(validateWriteQuery("UPDATE gl_entries SET status = 'draft' WHERE id = 1").valid).toBe(
      false
    );
    expect(
      validateWriteQuery("INSERT INTO system_settings (`key`, value) VALUES ('k', 'v')").valid
    ).toBe(false);

    expect(validateWriteQuery('UPDATE materials SET status = 0 WHERE id = 1001')).toEqual({
      valid: true,
      operation: 'UPDATE',
      targetTable: 'materials',
    });
    expect(
      validateWriteQuery("INSERT INTO materials (code, name) VALUES ('M001', '测试物料')")
    ).toEqual({
      valid: true,
      operation: 'INSERT',
      targetTable: 'materials',
    });
  });

  test('executeWriteQuery rolls back transaction when affectedRows exceeds maxAffectedRows cap', async () => {
    const mockConn = {
      beginTransaction: jest.fn().mockResolvedValue(),
      query: jest.fn().mockResolvedValue([{ affectedRows: 250, changedRows: 250 }]),
      commit: jest.fn().mockResolvedValue(),
      rollback: jest.fn().mockResolvedValue(),
      release: jest.fn(),
    };
    const mockPool = { getConnection: jest.fn().mockResolvedValue(mockConn) };

    const res = await ErpSqlGuard.executeWriteQuery(
      "UPDATE materials SET remark = 'batch' WHERE category_id = 5",
      mockPool,
      { maxAffectedRows: 100 }
    );
    expect(res.ok).toBe(false);
    expect(res.rolledBack).toBe(true);
    expect(res.affectedRows).toBe(250);
    expect(mockConn.rollback).toHaveBeenCalledTimes(1);
    expect(mockConn.commit).not.toHaveBeenCalled();
    expect(mockConn.release).toHaveBeenCalledTimes(1);
  });
});

describe('KaconErpTools security boundaries & AuditLog integration', () => {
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
      targetTable: 'materials',
      status: 'pending',
      reason: '更新物料备注',
    });
    expect(result.pendingOperation.confirmationToken).toMatch(/^[a-f0-9]{48}$/);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toContain('INSERT INTO ai_operations');
  });

  test('confirmWriteSqlOperation validates admin + token + atomic claim and records AuditLogService entry', async () => {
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
              targetTable: 'materials',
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

    const receipt = await confirmWriteSqlOperation(
      opId,
      token,
      { user: { id: 1, username: 'admin' }, headers: { 'x-forwarded-for': '192.168.1.88' } },
      pool
    );
    expect(receipt).toMatchObject({
      operationId: opId,
      status: 'completed',
      operation: 'UPDATE',
      affectedRows: 1,
    });
    expect(AuditLogService.log).toHaveBeenCalledWith(
      expect.objectContaining({
        operator_id: 1,
        action: 'AI_SQL_UPDATE',
        module: 'AI_AGENT',
        target_table: 'materials',
        target_id: opId,
        ip_address: '192.168.1.88',
        response_status: 200,
      })
    );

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

describe('AIAgentService parallel read-only batching, loop breaker & streaming events', () => {
  test('executes read-only tool calls concurrently, emits onEvent lifecycle frames, and returns final answer', async () => {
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
          {
            id: 'call_2',
            type: 'function',
            function: {
              name: 'erp_describe_table',
              arguments: JSON.stringify({ tableName: 'sales_orders' }),
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        model: 'deepseek-v4.1-flash-1017',
        content: 'HRF-HD62YB MR 共成交 3 笔订单，合计数量 150 个，销售额 ¥18,500.00。',
        toolCalls: [],
      });

    const fakeExecuteTool = jest.fn().mockImplementation(async (name) => {
      if (name === 'erp_list_tables') {
        return {
          ok: true,
          tableCount: 2,
          tables: [
            { name: 'sales_orders', rows: 120, comment: '销售订单' },
            { name: 'sales_order_items', rows: 450, comment: '销售订单明细' },
          ],
        };
      }
      return {
        ok: true,
        table: 'sales_orders',
        columns: [{ field: 'id' }, { field: 'total_amount' }],
      };
    });

    const events = [];
    const result = await AIAgentService.chat({
      message: 'HRF-HD62YB MR 帮我看看销售和销售额',
      req: { user: { id: 1, username: 'admin', role: 'admin' } },
      executeToolImpl: fakeExecuteTool,
      onEvent: (evt) => events.push(evt),
    });

    expect(fakeExecuteTool).toHaveBeenCalledTimes(2);
    expect(result.model).toBe('deepseek-v4.1-flash-1017');
    expect(result.reply).toContain('¥18,500.00');
    expect(result.toolSteps).toHaveLength(2);
    expect(result.toolSteps[0]).toMatchObject({
      name: 'erp_list_tables',
      ok: true,
      summary: '匹配到 2 张表',
    });
    expect(result.toolSteps[1]).toMatchObject({
      name: 'erp_describe_table',
      ok: true,
      summary: 'sales_orders（2 个字段）',
    });
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['round_start', 'tool_start', 'tool_end', 'reply_chunk'])
    );
  });

  test('short-circuits identical repeated failing tool calls without calling executeTool a second time', async () => {
    const repeatedCall = {
      id: 'call_fail_1',
      type: 'function',
      function: {
        name: 'erp_execute_readonly_sql',
        arguments: JSON.stringify({ sql: 'SELECT bad_col FROM materials' }),
      },
    };
    UnifiedAIClient.createChatCompletion
      .mockResolvedValueOnce({
        model: 'deepseek-v4.1-flash-1017',
        content: '',
        toolCalls: [repeatedCall],
      })
      .mockResolvedValueOnce({
        model: 'deepseek-v4.1-flash-1017',
        content: '',
        toolCalls: [{ ...repeatedCall, id: 'call_fail_2' }],
      })
      .mockResolvedValueOnce({
        model: 'deepseek-v4.1-flash-1017',
        content: '已检测到字段不存在，改为提示用户。',
        toolCalls: [],
      });

    const fakeExecuteTool = jest.fn().mockResolvedValue({
      ok: false,
      error: "Unknown column 'bad_col' in 'field list'",
    });

    const result = await AIAgentService.chat({
      message: '测试重复报错拦截',
      req: { user: { id: 1, username: 'admin' } },
      executeToolImpl: fakeExecuteTool,
    });

    // Only executed against DB once; the second identical failing call was intercepted
    expect(fakeExecuteTool).toHaveBeenCalledTimes(1);
    expect(result.toolSteps).toHaveLength(2);
    expect(result.toolSteps[1].ok).toBe(false);
    expect(result.reply).toContain('字段不存在');
  });
});

describe('AIChatHistoryService multi-session management', () => {
  const AIChatHistoryService = require('../../src/services/ai/AIChatHistoryService');

  test('listSessions aggregates conversations by generation and attaches first-question titles', async () => {
    const mockDb = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // INSERT IGNORE timeline
        .mockResolvedValueOnce([[{ generation: 3 }]]) // SELECT generation
        .mockResolvedValueOnce([
          [
            {
              generation: 3,
              message_count: 4,
              started_at: '2026-12-12T01:00:00Z',
              updated_at: '2026-12-12T02:00:00Z',
              first_user_msg_id: 101,
            },
            {
              generation: 2,
              message_count: 2,
              started_at: '2026-12-11T01:00:00Z',
              updated_at: '2026-12-11T02:00:00Z',
              first_user_msg_id: 88,
            },
          ],
        ])
        .mockResolvedValueOnce([
          [
            { id: 101, title_preview: 'HRF-HD62YB MR 帮我看看销售和销售额' },
            { id: 88, title_preview: '查一下库存预警物料' },
          ],
        ]),
    };

    const res = await AIChatHistoryService.listSessions({ user: { id: 1 } }, {}, mockDb);
    expect(res.currentGeneration).toBe(3);
    expect(res.sessions).toHaveLength(2);
    expect(res.sessions[0]).toMatchObject({
      generation: 3,
      title: 'HRF-HD62YB MR 帮我看看销售和销售额',
      messageCount: 4,
      isDraft: false,
    });
    expect(res.sessions[1]).toMatchObject({
      generation: 2,
      title: '查一下库存预警物料',
      messageCount: 2,
    });
  });

  test('createSession increments generation when latest has messages and reuses empty draft idempotently', async () => {
    const mockDb = {
      query: jest
        .fn()
        // Call 1: latest generation (3) has messages -> allocate 4
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[{ generation: 3 }]])
        .mockResolvedValueOnce([[{ max_gen: 3 }]])
        .mockResolvedValueOnce([[{ id: 101 }]]) // existing message in gen 3
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // upsert timeline -> 4
        // Call 2: latest generation (4) is empty -> reuse 4
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[{ generation: 4 }]])
        .mockResolvedValueOnce([[{ max_gen: 3 }]])
        .mockResolvedValueOnce([[]]) // no messages in gen 4
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };

    const created = await AIChatHistoryService.createSession({ user: { id: 1 } }, mockDb);
    expect(created).toMatchObject({ generation: 4, isDraft: true, reusedEmpty: false });

    const reused = await AIChatHistoryService.createSession({ user: { id: 1 } }, mockDb);
    expect(reused).toMatchObject({ generation: 4, isDraft: true, reusedEmpty: true });
  });

  test('deleteSession removes user generation messages and converges timeline to latest remaining session', async () => {
    const mockDb = {
      query: jest
        .fn()
        // Delete active generation 4 while generation 3 still exists
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // INSERT IGNORE timeline
        .mockResolvedValueOnce([[{ generation: 4 }]]) // SELECT current generation
        .mockResolvedValueOnce([{ affectedRows: 6 }]) // DELETE FROM ai_chat_messages WHERE user_id=1 AND generation=4
        .mockResolvedValueOnce([[{ generation: 3 }]]) // latest remaining generation
        .mockResolvedValueOnce([[{ max_gen: 3 }]]) // max remaining generation
        .mockResolvedValueOnce([{ affectedRows: 1 }]) // UPDATE timeline -> 3
        // Delete last remaining generation 3 -> timeline advances to 4 without reusing 3
        .mockResolvedValueOnce([{ affectedRows: 1 }])
        .mockResolvedValueOnce([[{ generation: 3 }]])
        .mockResolvedValueOnce([{ affectedRows: 4 }])
        .mockResolvedValueOnce([[]]) // no remaining messages
        .mockResolvedValueOnce([[{ max_gen: 0 }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };

    const res1 = await AIChatHistoryService.deleteSession({ user: { id: 1 } }, '4', mockDb);
    expect(res1).toEqual({
      deletedGeneration: 4,
      deletedMessages: 6,
      currentGeneration: 3,
      activeGeneration: 3,
    });
    expect(mockDb.query.mock.calls[2][0]).toContain(
      'DELETE FROM ai_chat_messages WHERE user_id = ? AND generation = ?'
    );
    expect(mockDb.query.mock.calls[2][1]).toEqual([1, 4]);

    const res2 = await AIChatHistoryService.deleteSession({ user: { id: 1 } }, '3', mockDb);
    expect(res2).toEqual({
      deletedGeneration: 3,
      deletedMessages: 4,
      currentGeneration: 4,
      activeGeneration: 4,
    });
  });
});
