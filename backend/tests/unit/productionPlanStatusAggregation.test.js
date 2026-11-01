jest.mock('../../src/config/db', () => ({ pool: {} }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn() } }));

const { syncPlanStatus } = require('../../src/services/business/TaskLifecycleService');

const baseStats = {
  total: 1, pending_count: 0, allocated_count: 0, material_issuing_count: 0,
  material_partial_issued_count: 0, preparing_count: 0, material_issued_count: 0,
  in_progress_count: 0, inspection_count: 0, warehousing_count: 0,
  completed_count: 0, cancelled_count: 0,
};

function connectionFor(stats, status = 'draft') {
  return { query: jest.fn()
    .mockResolvedValueOnce([[{ ...baseStats, ...stats }]])
    .mockResolvedValueOnce([[{ status }]])
    .mockResolvedValueOnce([{ affectedRows: 1 }]) };
}

describe('production plan status from child execution', () => {
  test('partial issue leaves draft and becomes preparing before any task has a full issue', async () => {
    const connection = connectionFor({ material_partial_issued_count: 1 });
    await expect(syncPlanStatus(11, connection)).resolves.toEqual({ updated: true, from: 'draft', to: 'preparing' });
    expect(connection.query).toHaveBeenLastCalledWith(
      'UPDATE production_plans SET status = ? WHERE id = ? AND deleted_at IS NULL',
      ['preparing', 11]
    );
  });

  test('an active partial issue keeps a plan open when another task completed', async () => {
    const connection = connectionFor({ total: 2, material_partial_issued_count: 1, completed_count: 1 }, 'completed');
    await expect(syncPlanStatus(11, connection)).resolves.toMatchObject({ updated: true, to: 'preparing' });
  });

  test('production already running retains priority over a partially issued task', async () => {
    const connection = connectionFor({ total: 2, material_partial_issued_count: 1, in_progress_count: 1 }, 'preparing');
    await expect(syncPlanStatus(11, connection)).resolves.toMatchObject({ updated: true, to: 'in_progress' });
  });
});
