/* global jest, beforeEach, test, expect */
jest.mock('../../src/config/db', () => ({
  query: jest.fn(), pool: { getConnection: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/services/business/CostAccountingService', () => ({ calculateStandardCost: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/utils/userUtils', () => ({ resolveActorLabel: jest.fn().mockResolvedValue('财务甲'), getRequestActorLabel: jest.fn() }));
jest.mock('../../src/utils/softDelete', () => ({ softDelete: jest.fn() }));

const db = require('../../src/config/db');
const CostAccountingService = require('../../src/services/business/CostAccountingService');
const ActivityCostService = require('../../src/services/business/ActivityCostService');
const controller = require('../../src/controllers/business/finance/costCalculationController');
const { ResponseHandler } = require('../../src/utils/responseHandler');
let connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
beforeEach(() => {
  jest.clearAllMocks();
  connection = { beginTransaction: jest.fn(), execute: jest.fn().mockResolvedValue([{ affectedRows: 1 }]),
    commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
  db.pool.getConnection.mockResolvedValue(connection);
  db.query.mockImplementation(async sql => sql.includes('SELECT') ? { rows: [] } : { insertId: 51 });
  CostAccountingService.calculateStandardCost.mockImplementation(async (productId, quantity) => ({ productId, quantity,
    standardCost: { materialCost: quantity * 40.5, laborCost: quantity * 12, overheadCost: quantity * 5.5,
      totalCost: quantity * 58, unitCost: 58 }, details: {},
  }));
});

test.each([1, 3, '3', 0.5])('standard cost quantity %s persists component unit prices instead of batch totals', async quantity => {
  const res = response();
  await controller.calculateAndSaveStandardCost({ params: { productId: '501' }, body: { quantity } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(CostAccountingService.calculateStandardCost).toHaveBeenCalledWith(501, Number(quantity), { multiLevel: false });
  const inserts = connection.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO standard_costs'));
  expect(inserts.map(([, params]) => params)).toEqual([
    [501, 'material', 40.5, '财务甲'], [501, 'labor', 12, '财务甲'], [501, 'overhead', 5.5, '财务甲'],
  ]);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test.each([0, -1, null, '', 'invalid', Infinity, 10001])('invalid calculation quantity %s never calculates or changes stored costs', async quantity => {
  const res = response();
  await controller.calculateAndSaveStandardCost({ params: { productId: '501' }, body: { quantity } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(CostAccountingService.calculateStandardCost).not.toHaveBeenCalled();
  expect(db.pool.getConnection).not.toHaveBeenCalled();
});

test('read standard cost rejects malformed product IDs and quantity without pretending to calculate successfully', async () => {
  for (const [productId, quantity] of [['501x', 1], ['501', -1]]) {
    const res = response();
    await controller.getStandardCost({ params: { productId }, query: { quantity } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  }
  expect(CostAccountingService.calculateStandardCost).not.toHaveBeenCalled();
});

test('invalid computed amounts preserve the prior standard cost snapshot', async () => {
  CostAccountingService.calculateStandardCost.mockResolvedValueOnce({ standardCost: { materialCost: NaN } });
  const res = response();
  await controller.calculateAndSaveStandardCost({ params: { productId: 501 }, body: { quantity: 3 } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(db.pool.getConnection).not.toHaveBeenCalled();
});

test('a database insert failure rolls back snapshot replacement and releases the connection', async () => {
  connection.execute.mockRejectedValueOnce(new Error('database offline'));
  const res = response();
  await controller.calculateAndSaveStandardCost({ params: { productId: 501 }, body: { quantity: 3 } }, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test.each(['createActivity', 'updateActivity'])('ABC %s maps the HTTP camel form into nonzero persisted cost fields', async method => {
  const payload = { code: ' ACT-1 ', name: ' 机加工 ', description: '说明', costPool: 600.25,
    costDriverType: 'machine_hours', driverRate: 3.125, status: 0 };
  await (method === 'createActivity' ? ActivityCostService[method](payload) : ActivityCostService[method](11, payload));
  const mutation = db.query.mock.calls.find(([sql]) => !sql.includes('SELECT'));
  expect(mutation[1]).toEqual(['ACT-1', '机加工', '说明', 600.25, 'machine_hours', 3.125, 0, ...(method === 'updateActivity' ? [11] : [])]);
});

test('ABC legacy snake payload remains supported with zero cost pool and rate', async () => {
  await ActivityCostService.createActivity({ code: 'ACT-1', name: '工序', cost_pool: 0, cost_driver_type: 'units', driver_rate: 0 });
  expect(db.query.mock.calls[1][1]).toEqual(['ACT-1', '工序', '', 0, 'units', 0, 1]);
});

test.each([
  { code: ' ' }, { name: '' }, { costPool: -1 }, { driverRate: -1 }, { costPool: NaN },
  { driverRate: Infinity }, { costPool: null }, { driverRate: '' }, { costDriverType: 'unknown' }, { status: 3 },
])('ABC rejects invalid data before any database write: %o', async override => {
  await expect(ActivityCostService.createActivity({ code: 'ACT-1', name: '作业甲', costPool: 100,
    costDriverType: 'labor_hours', driverRate: 2, ...override })).rejects.toThrow();
  expect(db.query).not.toHaveBeenCalled();
});

test('ABC response serializer keeps persisted snake fields compatible with the form camel fields', () => {
  const res = response();
  ResponseHandler.success(res, { cost_pool: 600.25, cost_driver_type: 'machine_hours', driver_rate: 3.125 });
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { costPool: 600.25, costDriverType: 'machine_hours', driverRate: 3.125 } }));
});
