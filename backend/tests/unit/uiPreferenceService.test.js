jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));

const { pool } = require('../../src/config/db');
const UiPreferenceService = require('../../src/services/auth/UiPreferenceService');
const controller = require('../../src/controllers/auth/uiPreferenceController');

beforeEach(() => pool.execute.mockReset());

describe('UiPreferenceService & controller', () => {
  test('isolates reads strictly by authenticated userId', async () => {
    pool.execute.mockResolvedValueOnce([
      [
        {
          scope_key: 'table:/production/plan:生产计划管理',
          config_json: JSON.stringify({
            version: 1,
            sections: {
              columns: [
                { key: 'deliveryDate', visible: true, order: 0 },
                { key: 'code', visible: true, order: 1 },
              ],
            },
          }),
        },
      ],
    ]);

    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await controller.getUserUiPreferences({ user: { id: 12 }, query: {} }, res);

    expect(pool.execute).toHaveBeenCalledWith(
      expect.stringContaining('WHERE user_id = ?'),
      [12]
    );
    expect(res.json.mock.calls[0][0]).toMatchObject({
      success: true,
      data: {
        preferences: {
          'table:/production/plan:生产计划管理': {
            version: 1,
            sections: {
              columns: [
                { key: 'deliveryDate', visible: true, order: 0 },
                { key: 'code', visible: true, order: 1 },
              ],
            },
          },
        },
      },
    });
  });

  test('saves and re-indexes column preferences for the authenticated user only', async () => {
    pool.execute
      .mockResolvedValueOnce([[{ id: 8 }]])
      .mockResolvedValueOnce([[{ total: 2, hasScope: 1 }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }]);

    const saved = await UiPreferenceService.saveUserPreference(
      8,
      'table:/production/plan:生产计划管理',
      {
        version: 1,
        sections: {
          columns: [
            { key: 'code', visible: true, order: 5 },
            { key: 'deliveryDate', visible: true, order: 1 },
            { key: 'deliveryDate', visible: false, order: 9 },
          ],
        },
      }
    );

    expect(saved).toEqual({
      scopeKey: 'table:/production/plan:生产计划管理',
      config: {
        version: 1,
        sections: {
          columns: [
            { key: 'deliveryDate', visible: true, order: 0 },
            { key: 'code', visible: true, order: 1 },
          ],
        },
      },
    });
    expect(pool.execute.mock.calls[2][1][0]).toBe(8);
    expect(pool.execute.mock.calls[2][1][1]).toBe('table:/production/plan:生产计划管理');
  });

  test.each([
    ['', { sections: { columns: [{ key: 'a', visible: true, order: 0 }] } }],
    ['bad?scope=1', { sections: { columns: [{ key: 'a', visible: true, order: 0 }] } }],
    ['table:/production/plan:test', null],
    ['table:/production/plan:test', { sections: {} }],
    ['table:/production/plan:test', { sections: { columns: [{ key: 'a', visible: 'yes', order: 0 }] } }],
    ['table:/production/plan:test', { sections: { columns: [{ key: 'a', visible: true, order: -1 }] } }],
  ])('rejects invalid scopeKey or payload (%j) without writing DB', async (scopeKey, config) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await controller.saveUserUiPreference({ user: { id: 8 }, body: { scopeKey, config } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(pool.execute).not.toHaveBeenCalled();
  });

  test('returns 404 when user no longer exists on save', async () => {
    pool.execute.mockResolvedValueOnce([[]]);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await controller.saveUserUiPreference(
      {
        user: { id: 999 },
        body: {
          scopeKey: 'table:/production/plan:生产计划管理',
          config: { sections: { columns: [{ key: 'deliveryDate', visible: true, order: 0 }] } },
        },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(404);
  });

  test('reset deletes only the requesting user scopeKey', async () => {
    pool.execute.mockResolvedValueOnce([{ affectedRows: 1 }]);
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await controller.resetUserUiPreference(
      { user: { id: 15 }, query: { scopeKey: 'dialog:/production/plan:form:生产计划' } },
      res
    );
    expect(pool.execute).toHaveBeenCalledWith(
      'DELETE FROM user_ui_preferences WHERE user_id = ? AND scope_key = ?',
      [15, 'dialog:/production/plan:form:生产计划']
    );
    expect(res.json.mock.calls[0][0].data).toEqual({
      scopeKey: 'dialog:/production/plan:form:生产计划',
      config: null,
    });
  });
});
