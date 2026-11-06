jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generatePlanCode: jest.fn().mockResolvedValue('PP-CONFLICT') },
}));
jest.mock('../../src/services/business/MaterialCalculationService', () => ({
  resolveBomForProduct: jest.fn().mockResolvedValue({ bomId: 7, bomVersion: 'V1' }),
  calculateAndInsertMaterials: jest.fn(),
  calculateMaterialRequirementsWithStock: jest.fn(),
}));
jest.mock('../../src/repositories/TaskRepository', () => ({
  resolveProductionGroup: jest.fn().mockResolvedValue({ departmentId: 1 }),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  tryStampOwner: jest.fn((req) => ({ created_by: req.user.id })),
}));
jest.mock('../../src/utils/userHelper', () => ({ getCurrentUserName: jest.fn() }));

const db = require('../../src/config/db');
const material = require('../../src/services/business/MaterialCalculationService');
const controller = require('../../src/controllers/business/production/planController');
const { handleError } = require('../../src/controllers/business/production/shared/errorHandler');
const { mapDatabaseError } = require('../../src/constants/errorCodes');
const { safeParseId } = require('../../src/utils/safeParseId');
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

describe('production transaction conflicts are reported after rollback', () => {
  test.each(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'])(
    '%s rolls the whole plan back and returns a retryable 409 without automatic re-execution',
    async (code) => {
      const connection = {
        beginTransaction: jest.fn(),
        commit: jest.fn(),
        rollback: jest.fn(),
        release: jest.fn(),
        query: jest.fn(async (sql) => {
          if (sql.includes('SELECT id FROM materials')) return [[{ id: 40 }]];
          if (sql.includes('INSERT INTO production_plans')) return [{ insertId: 55 }];
          throw new Error(`Unexpected SQL: ${sql}`);
        }),
      };
      db.pool.getConnection.mockResolvedValueOnce(connection);
      material.calculateAndInsertMaterials.mockRejectedValueOnce(
        Object.assign(new Error('Deadlock found'), { code })
      );
      const res = response();
      await controller.createProductionPlan(
        { user: { id: 1 }, body: { productId: 40, quantity: 5, name: '生产计划' } },
        res
      );
      expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.release).toHaveBeenCalledTimes(1);
      expect(
        connection.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO production_plans'))
      ).toHaveLength(1);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json.mock.calls[0][0]).toMatchObject({
        success: false,
        code: 'TRANSACTION_CONFLICT',
        details: { retryable: true },
      });
    }
  );

  test('the conflict mapping does not turn unrelated database failures into retry prompts', () => {
    expect(mapDatabaseError({ code: 'ER_LOCK_DEADLOCK' })).toMatchObject({
      httpStatus: 409,
      retryable: true,
    });
    expect(mapDatabaseError({ code: 'ER_NO_SUCH_TABLE' })).toMatchObject({
      code: 'SYS002',
      httpStatus: 500,
    });
  });

  test('the production error path honors a structured invalid-id 400', () => {
    const res = response();
    let error;
    try {
      safeParseId('null', '生产任务ID');
    } catch (caught) {
      error = caught;
    }
    handleError(res, error);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].code).toBe('VALIDATION_ERROR');
  });
});
